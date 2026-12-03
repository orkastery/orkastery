import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dirTemporario } from './apoio';
import { arquivosDoNode, ArquivosTelemetria, exportarLedger, exportarRegistros, lerLoteIncremental, resolverDestinoOtlp,
  analisarHeadersOtlp, MAXIMO_DA_REQUISICAO, MAXIMO_DA_RESPOSTA, sanitizarEndpoint,
  transporteHttp } from '../src/telemetria-exportador';
import { redigirRepresentacoesDeSegredo, redigirSegredos } from '../src/policies';
import { prepararPrompt } from '../src/telemetria-prompt';

const dirs = new Set<string>();
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });
function fixture(linhas: string[]) {
  const dir = dirTemporario('telemetria-exportador'); dirs.add(dir);
  const ledger = path.join(dir, 'ledger.jsonl'), cursor = path.join(dir, 'cursor.json'), lock = path.join(dir, 'lock');
  fs.writeFileSync(ledger, linhas.join('\n') + '\n');
  const contagem = { ler: 0, lerJson: 0, escrever: 0, lock: 0 };
  const arquivos: ArquivosTelemetria = { ...arquivosDoNode,
    ler(...args) { contagem.ler += 1; return arquivosDoNode.ler(...args); },
    lerJson(...args) { contagem.lerJson += 1; return arquivosDoNode.lerJson(...args); },
    escreverJsonAtomico(...args) { contagem.escrever += 1; return arquivosDoNode.escreverJsonAtomico(...args); },
    adquirirLock(...args) { contagem.lock += 1; return arquivosDoNode.adquirirLock(...args); },
  };
  return { dir, ledger, cursor, lock, arquivos, contagem };
}
const ctx = { serviceVersion: 'teste', instrumentacaoVersion: 'teste', pseudonimo: 'anonimo',
  repositoryHash: '0123456789abcdef',
  redigir: (texto: string) => ({ ok: true, texto }), observadoEmNano: () => 99n };
const linha = (tipo: string, id?: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  ts: '2026-11-10T12:00:00.000Z', thread: 'ork-teste', tipo, ...(id ? { eventId: id } : {}), ...extra,
});
const env = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.test/base', OTEL_EXPORTER_OTLP_HEADERS: 'x-token=abc%20123' };

test('endpoint específico vence; base preserva path e headers de logs vencem', () => {
  assert.equal(resolverDestinoOtlp(env).endpoint, 'http://collector.test/base/v1/logs');
  const d = resolverDestinoOtlp({ ...env, OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'https://logs.test/custom',
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: 'authorization=Bearer%20teste' });
  assert.equal(d.endpoint, 'https://logs.test/custom');
  assert.deepEqual(d.headers, { authorization: 'Bearer teste' });
  assert.equal(sanitizarEndpoint('https://user:pass@logs.test/a?q=segredo#x'), 'https://logs.test/a');
});

test('header inválido é recusado sem ecoar o valor', () => {
  const segredo = 'valor-que-nao-sai';
  assert.throws(() => analisarHeadersOtlp(`authorization=${segredo}\nquebra`), (e: Error) => {
    assert.equal(e.message.includes(segredo), false); return /formato inválido/.test(e.message);
  });
});

test('leitura incremental deriva UID estável e bloqueia antes da linha corrompida', () => {
  const f = fixture([linha('thread_created'), '{quebrado', linha('phase_dispatch', 'depois')]);
  const id = f.arquivos.identidade(f.ledger);
  const cursor = { contrato: 'ork.telemetria-cursor/v1' as const, ledger: { dev: id.dev, ino: id.ino },
    proximoOffset: 0, proximaSequencia: 1, ultimoUidConfirmado: null, terminal: null };
  const a = lerLoteIncremental({ arquivo: f.ledger, thread: 'ork-teste', cursor, contexto: ctx, arquivos: f.arquivos });
  const b = lerLoteIncremental({ arquivo: f.ledger, thread: 'ork-teste', cursor, contexto: ctx, arquivos: f.arquivos });
  assert.equal(a.registros.length, 1);
  assert.equal(a.uids[0], b.uids[0]);
  assert.deepEqual(a.bloqueio?.motivo, 'corrompida');
  assert.equal(JSON.stringify(a).includes('quebrado'), false);
});

test('sucesso avança cursor; queda depois do POST reenvia os mesmos UIDs', async () => {
  const f = fixture([linha('thread_created', 'e1'), linha('phase_dispatch', 'e2')]);
  const vistos: string[][] = [];
  const transporte = async (p: { body: string }) => { vistos.push(JSON.parse(p.body).resourceLogs[0].scopeLogs[0]
    .logRecords.map((r: { attributes: Array<{ key: string; value: { stringValue?: string } }> }) =>
      r.attributes.find(a => a.key === 'log.record.uid')?.value.stringValue)); return { status: 200, body: '' }; };
  await assert.rejects(exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte, depoisDoEnvio: () => { throw new Error('queda'); } }), /queda/);
  assert.equal(fs.existsSync(f.cursor), false);
  const r = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte });
  assert.equal(r.estado, 'enviado');
  assert.deepEqual(vistos[0], vistos[1]);
  const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
  assert.equal(cursor.ultimoUidConfirmado, 'e2');
});

const registroDerivado = {
  timeUnixNano: '1', observadoEmNano: '1', observedTimeUnixNano: '1', severityNumber: 9 as const,
  severityText: 'INFO' as const, body: { stringValue: 'teste' }, attributes: [], eventName: 'orkastery.teste',
};

test('RM108 C1: respostas 200 sem rejeição fazem dois envios e nunca gravam terminal parcial neutro', async () => {
  const corpos = [
    '', '{}', JSON.stringify({ resourceLogs: [] }), JSON.stringify({ partialSuccess: null }),
    JSON.stringify({ partialSuccess: {} }), JSON.stringify({ partialSuccess: { rejectedLogRecords: '0' } }),
    JSON.stringify({ partialSuccess: { rejectedLogRecords: '-0' } }),
  ];
  for (const body of corpos) {
    const f = fixture([linha('thread_created', 'e1')]); let posts = 0;
    const enviar = () => exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte: async () => {
        posts += 1; return { status: 200, body };
      } });
    const primeiro = await enviar();
    fs.appendFileSync(f.ledger, linha('phase_dispatch', 'e2') + '\n');
    const segundo = await enviar();
    assert.deepEqual([primeiro.estado, segundo.estado], ['enviado', 'enviado'], body);
    assert.equal(posts, 2, body);
    assert.equal(JSON.parse(fs.readFileSync(f.cursor, 'utf8')).terminal, null, body);
  }
});

test('RM108 C2: contador ausente ou zero com aviso avança o cursor e também cobre registros derivados', async () => {
  for (const rejeitados of [undefined, '0', '-0']) {
    const f = fixture([linha('thread_created', 'e1')]); let posts = 0;
    const body = JSON.stringify({ partialSuccess: {
      ...(rejeitados === undefined ? {} : { rejectedLogRecords: rejeitados }), errorMessage: 'aviso seguro' } });
    const enviar = () => exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte: async () => {
        posts += 1; return { status: 200, body };
      } });
    const primeiro = await enviar();
    fs.appendFileSync(f.ledger, linha('phase_dispatch', 'e2') + '\n');
    const segundo = await enviar();
    assert.deepEqual(primeiro.aviso, { mensagem: 'aviso seguro' });
    assert.deepEqual(segundo.aviso, { mensagem: 'aviso seguro' });
    assert.equal(posts, 2);
    const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
    assert.equal(cursor.terminal, null);
    assert.equal(cursor.ultimoUidConfirmado, 'e2');
  }
  const registros = await exportarRegistros({ registros: [registroDerivado], contexto: ctx, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { rejectedLogRecords: '0', errorMessage: 'aviso seguro' } }) }) });
  assert.equal(registros.estado, 'enviado');
  assert.deepEqual(registros.aviso, { mensagem: 'aviso seguro' });
});

test('RM108 C3: aviso é redigido, fica em uma linha e corta somente em ponto de código', async () => {
  const segredo = 'sk-' + 'A'.repeat(32);
  const entradasDaRedacao: string[] = [];
  const contextoComRedacao = { ...ctx, redigir: (texto: string) => {
    entradasDaRedacao.push(texto);
    return redigirRepresentacoesDeSegredo(texto);
  } };
  const controles = `\u001b[2J\nlinha\u202e token ${segredo}`;
  const seguro = await exportarRegistros({ registros: [registroDerivado], contexto: contextoComRedacao, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { errorMessage: controles } }) }) });
  assert.deepEqual(seguro.aviso, { mensagem: '[2J linha token [segredo omitido]' });
  assert.equal(JSON.stringify(seguro).includes(segredo), false);

  const larguraZero = String.fromCharCode(0x200b);
  const segredoContiguo = 'sk-' + 'B'.repeat(32);
  const segredoPartido = 'sk-' + 'B'.repeat(16) + larguraZero + 'B'.repeat(16);
  const avisoPartido = await exportarRegistros({ registros: [registroDerivado], contexto: contextoComRedacao, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { errorMessage: `token ${segredoPartido}` } }) }) });
  assert.deepEqual(avisoPartido.aviso, { mensagem: 'token [segredo omitido]' });
  assert.equal(JSON.stringify(avisoPartido).includes(segredoContiguo), false);
  assert.equal(JSON.stringify(avisoPartido).includes(segredoPartido), false);

  const terminalPartido = await exportarRegistros({ registros: [registroDerivado], contexto: contextoComRedacao, env,
    transporte: async () => ({ status: 200, body: JSON.stringify({ partialSuccess: {
      rejectedLogRecords: '1', errorMessage: `token ${segredoPartido}` } }) }) });
  assert.equal(terminalPartido.rejeicao?.mensagem, 'token [segredo omitido]');
  assert.equal(JSON.stringify(terminalPartido).includes(segredoContiguo), false);
  assert.equal(JSON.stringify(terminalPartido).includes(segredoPartido), false);

  const segredoComFronteiraPartida = 'sk-' + 'C'.repeat(32);
  const mensagemComFronteiraPartida =
    'token palavra' + String.fromCharCode(0x200b) + segredoComFronteiraPartida;
  const contextoComCatalogoDaCli = { ...ctx, redigir: (texto: string) =>
    ({ ok: true, texto: redigirSegredos(texto).texto }) };
  const avisoComFronteiraPartida = await exportarRegistros({ registros: [registroDerivado],
    contexto: contextoComCatalogoDaCli, env,
    transporte: async () => ({ status: 200, body: JSON.stringify({ partialSuccess: {
      errorMessage: mensagemComFronteiraPartida } }) }) });
  assert.deepEqual(avisoComFronteiraPartida.aviso, { mensagem: 'token palavra[segredo omitido]' });
  assert.equal(JSON.stringify(avisoComFronteiraPartida).includes(segredoComFronteiraPartida), false);
  const terminalComFronteiraPartida = await exportarRegistros({ registros: [registroDerivado],
    contexto: contextoComCatalogoDaCli, env,
    transporte: async () => ({ status: 200, body: JSON.stringify({ partialSuccess: {
      rejectedLogRecords: '1', errorMessage: mensagemComFronteiraPartida } }) }) });
  assert.equal(terminalComFronteiraPartida.rejeicao?.mensagem, 'token palavra[segredo omitido]');
  assert.equal(JSON.stringify(terminalComFronteiraPartida).includes(segredoComFronteiraPartida), false);

  const somenteInvisiveis = await exportarRegistros({ registros: [registroDerivado], contexto: ctx, env,
    transporte: async () => ({ status: 200, body: JSON.stringify({ partialSuccess: {
      errorMessage: String.fromCharCode(0x1b, 0x200b) } }) }) });
  assert.equal(somenteInvisiveis.aviso, undefined);

  const longo = 'a'.repeat(511) + '🔐' + 'fim';
  const limitado = await exportarRegistros({ registros: [registroDerivado], contexto: ctx, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { errorMessage: longo } }) }) });
  assert.equal('mensagem' in limitado.aviso!, true);
  const mensagem = (limitado.aviso as { mensagem: string }).mensagem;
  assert.equal(Array.from(mensagem).length, 512);
  assert.equal(mensagem.endsWith('🔐'), true);
  assert.equal(mensagem.includes('�'), false);

  const contextoQueRecusaSegundaRedacao = () => {
    let chamadas = 0;
    return { ...ctx, redigir: (texto: string) => {
      chamadas += 1;
      return chamadas === 1 ? { ok: true, texto } : { ok: false, erro: 'privado' };
    } };
  };
  const avisoRecusadoNaSegunda = await exportarRegistros({ registros: [registroDerivado],
    contexto: contextoQueRecusaSegundaRedacao(), env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { errorMessage: 'texto externo' } }) }) });
  assert.equal(avisoRecusadoNaSegunda.estado, 'enviado');
  assert.deepEqual(avisoRecusadoNaSegunda.aviso, { recusado: true });
  assert.equal(JSON.stringify(avisoRecusadoNaSegunda).includes('texto externo'), false);
  const terminalRecusadoNaSegunda = await exportarRegistros({ registros: [registroDerivado],
    contexto: contextoQueRecusaSegundaRedacao(), env,
    transporte: async () => ({ status: 200, body: JSON.stringify({ partialSuccess: {
      rejectedLogRecords: '1', errorMessage: 'texto externo' } }) }) });
  assert.equal(terminalRecusadoNaSegunda.rejeicao?.mensagem, 'mensagem recusada pela privacidade');
  assert.equal(JSON.stringify(terminalRecusadoNaSegunda).includes('texto externo'), false);

  const recusado = await exportarRegistros({ registros: [registroDerivado],
    contexto: { ...ctx, redigir: () => ({ ok: false, erro: 'privado' }) }, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { errorMessage: 'texto externo' } }) }) });
  assert.deepEqual(recusado.aviso, { recusado: true });
  assert.equal(JSON.stringify(recusado).includes('texto externo'), false);
  assert.equal(entradasDaRedacao[1].includes(segredo), false);
});

test('RM108 C6: rejeição real permanece terminal no ledger e nos registros derivados', async () => {
  const f = fixture([linha('thread_created', 'e1')]); let posts = 0;
  const segredo = 'sk-' + 'C'.repeat(32);
  const contextoComRedacao = { ...ctx,
    redigir: (texto: string) => redigirRepresentacoesDeSegredo(texto) };
  const transporte = async () => { posts += 1; return { status: 200,
    body: JSON.stringify({ partialSuccess: { rejectedLogRecords: '1', errorMessage: `rejeitado ${segredo}` } }) }; };
  const primeiro = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: contextoComRedacao, arquivos: f.arquivos, env, transporte });
  const segundo = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: contextoComRedacao, arquivos: f.arquivos, env, transporte });
  assert.deepEqual([primeiro.estado, segundo.estado], ['rejeitado', 'rejeitado']);
  assert.equal(primeiro.rejeicao?.tipo, 'parcial');
  assert.equal(primeiro.rejeicao?.mensagem, 'rejeitado [segredo omitido]');
  assert.equal(JSON.stringify(primeiro).includes(segredo), false);
  const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
  assert.equal(cursor.terminal.mensagem, 'rejeitado [segredo omitido]');
  assert.equal(JSON.stringify(cursor).includes(segredo), false);
  assert.equal(posts, 1);
  const derivados = await exportarRegistros({ registros: [registroDerivado], contexto: contextoComRedacao, env, transporte });
  assert.equal(derivados.estado, 'rejeitado');
  assert.equal(derivados.rejeicao?.tipo, 'parcial');
  assert.equal(JSON.stringify(derivados).includes(segredo), false);
});

test('RM108 C7: protocolo inválido e status não 200 continuam terminais sem segundo POST', async () => {
  const contadorBruto = 'authorization=Bearer ' + 'segredo';
  const invalidos: unknown[] = [
    { rejectedLogRecords: contadorBruto, errorMessage: 'externo' },
    { rejectedLogRecords: '9223372036854775808' }, { rejectedLogRecords: '-1' },
    { rejectedLogRecords: 0 }, 'texto', [], 1, true,
  ];
  for (const partialSuccess of invalidos) {
    const f = fixture([linha('thread_created', 'e1')]); let posts = 0;
    const transporte = async () => { posts += 1; return { status: 200,
      body: JSON.stringify({ partialSuccess }) }; };
    const primeiro = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte });
    const segundo = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte });
    assert.equal(primeiro.rejeicao?.tipo, 'protocolo');
    assert.equal(segundo.rejeicao?.tipo, 'protocolo');
    assert.equal('rejectedLogRecords' in primeiro.rejeicao!, false);
    const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
    assert.equal('rejectedLogRecords' in cursor.terminal, false);
    assert.equal(posts, 1, JSON.stringify(partialSuccess));
    assert.equal(JSON.stringify(primeiro).includes('externo'), false);
    if (typeof partialSuccess === 'object' && partialSuccess !== null && !Array.isArray(partialSuccess) &&
        (partialSuccess as { rejectedLogRecords?: unknown }).rejectedLogRecords === contadorBruto) {
      assert.equal(JSON.stringify(primeiro).includes(contadorBruto), false);
    }
  }
  const derivados = await exportarRegistros({ registros: [registroDerivado], contexto: ctx, env,
    transporte: async () => ({ status: 200,
      body: JSON.stringify({ partialSuccess: { rejectedLogRecords: 0 } }) }) });
  assert.equal(derivados.rejeicao?.tipo, 'protocolo');

  const f = fixture([linha('thread_created', 'status')]); let posts = 0;
  const transporte = async () => { posts += 1; return { status: 400, body: 'externo' }; };
  await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte });
  const segundo = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte });
  assert.equal(segundo.rejeicao?.tipo, 'nao-retentavel');
  assert.equal(posts, 1);
});

test('RM108 C8: cursor parcial legado retoma no offset e é substituído por cursor confirmado', async () => {
  for (const rejectedLogRecords of [undefined, '0', '-0']) {
    const f = fixture([linha('thread_created', 'anterior'), linha('phase_dispatch', 'novo')]);
    const id = f.arquivos.identidade(f.ledger);
    const proximoOffset = Buffer.byteLength(linha('thread_created', 'anterior') + '\n');
    fs.writeFileSync(f.cursor, JSON.stringify({ contrato: 'ork.telemetria-cursor/v1',
      ledger: { dev: id.dev, ino: id.ino }, proximoOffset, proximaSequencia: 2,
      ultimoUidConfirmado: 'anterior', terminal: { contrato: 'ork.telemetria-rejeicao/v1',
        tipo: 'parcial', status: 200, ...(rejectedLogRecords === undefined ? {} : { rejectedLogRecords }) } }));
    let posts = 0;
    const resultado = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte: async () => {
        posts += 1; return { status: 200, body: '{}' };
      } });
    assert.equal(resultado.estado, 'enviado');
    assert.deepEqual(resultado.uids, ['novo']);
    assert.equal(posts, 1);
    const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
    assert.equal(cursor.terminal, null);
    assert.equal(cursor.proximoOffset, fs.statSync(f.ledger).size);
    assert.equal(cursor.ultimoUidConfirmado, 'novo');
  }
});

test('400 não repete; respostas retentáveis e falha de conexão repetem uma vez e preservam pendência', async () => {
  const a = fixture([linha('thread_created', 'a')]); let chamadas400 = 0;
  const r400 = await exportarLedger({ arquivoLedger: a.ledger, arquivoCursor: a.cursor, arquivoLock: a.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: a.arquivos, env, transporte: async () => { chamadas400 += 1; return { status: 400, body: 'segredo externo' }; } });
  assert.equal(r400.estado, 'rejeitado'); assert.equal(chamadas400, 1);
  assert.equal(JSON.stringify(r400).includes('segredo externo'), false);

  for (const status of [429, 502, 503, 504]) {
    const b = fixture([linha('thread_created', `b-${status}`)]); let chamadas = 0;
    const resposta = await exportarLedger({ arquivoLedger: b.ledger, arquivoCursor: b.cursor, arquivoLock: b.lock,
      thread: 'ork-teste', contexto: ctx, arquivos: b.arquivos, env, dormir: async () => {}, transporte: async () => {
        chamadas += 1; return { status, body: '', headers: { 'retry-after': '1' } };
      } });
    assert.equal(resposta.estado, 'pendente'); assert.equal(chamadas, 2); assert.equal(fs.existsSync(b.cursor), false);
  }

  const c = fixture([linha('thread_created', 'c')]); let conexoes = 0;
  const rc = await exportarLedger({ arquivoLedger: c.ledger, arquivoCursor: c.cursor, arquivoLock: c.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: c.arquivos, env, transporte: async () => { conexoes += 1; throw new Error('fora'); } });
  assert.equal(rc.estado, 'pendente'); assert.equal(conexoes, 2);
});

test('retry compartilha o orçamento total e usa Retry-After ou backoff com jitter sem espera real', async () => {
  const a = fixture([linha('thread_created', 'a')]);
  let agora = 0; const esperasA: number[] = [], prazosA: number[] = [];
  const rA = await exportarLedger({ arquivoLedger: a.ledger, arquivoCursor: a.cursor, arquivoLock: a.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: a.arquivos,
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.test', OTEL_EXPORTER_OTLP_TIMEOUT: '100' },
    agoraMs: () => agora, dormir: async (ms) => { esperasA.push(ms); agora += ms; },
    transporte: async (pedido) => { prazosA.push(pedido.timeoutMs); return { status: 429, body: '', headers: { 'retry-after': '0.04' } }; } });
  assert.equal(rA.estado, 'pendente');
  assert.deepEqual(prazosA, [100, 60]);
  assert.deepEqual(esperasA, [40]);

  const b = fixture([linha('thread_created', 'b')]);
  agora = 0; const esperasB: number[] = [], prazosB: number[] = [];
  await exportarLedger({ arquivoLedger: b.ledger, arquivoCursor: b.cursor, arquivoLock: b.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: b.arquivos,
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.test', OTEL_EXPORTER_OTLP_TIMEOUT: '1000' },
    agoraMs: () => agora, aleatorio: () => 0.5, dormir: async (ms) => { esperasB.push(ms); agora += ms; },
    transporte: async (pedido) => { prazosB.push(pedido.timeoutMs); throw new Error('fora'); } });
  assert.deepEqual(prazosB, [1000, 900]);
  assert.deepEqual(esperasB, [100]);

  const c = fixture([linha('thread_created', 'c')]); let chamadasC = 0;
  await exportarLedger({ arquivoLedger: c.ledger, arquivoCursor: c.cursor, arquivoLock: c.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: c.arquivos,
    env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.test', OTEL_EXPORTER_OTLP_TIMEOUT: '100' },
    agoraMs: () => 0, dormir: async () => { throw new Error('não cabe no orçamento'); },
    transporte: async () => { chamadasC += 1; return { status: 503, body: '', headers: { 'retry-after': '1' } }; } });
  assert.equal(chamadasC, 1);
});

test('dry-run ignora cursor, começa no zero ou no offset informado e não usa transporte nem lock', async () => {
  const f = fixture([linha('thread_created', 'e1'), linha('phase_dispatch', 'e2')]); let chamadas = 0;
  fs.writeFileSync(f.cursor, JSON.stringify({ segredo: 'cursor que não pode ser lido' }));
  const r = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, dryRun: true,
    env: { OTEL_EXPORTER_OTLP_HEADERS: 'invalido-e-segredo' }, transporte: async () => { chamadas += 1; return { status: 200, body: '' }; } });
  assert.equal(r.estado, 'dry-run'); assert.equal(chamadas, 0);
  assert.deepEqual(r.uids, ['e1', 'e2']);
  const offset = Buffer.byteLength(linha('thread_created', 'e1') + '\n');
  const doOffset = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, dryRun: true, dryRunOffset: offset });
  assert.deepEqual(doOffset.uids, ['e2']);
  assert.deepEqual({ lerJson: f.contagem.lerJson, escrever: f.contagem.escrever, lock: f.contagem.lock },
    { lerJson: 0, escrever: 0, lock: 0 });
});

test('dry-run e envio produzem o mesmo payload inteiro com relógio e entradas iguais', async () => {
  const f = fixture([linha('thread_created', 'e1'), linha('phase_dispatch', 'e2', { runtime: 'codex' })]);
  const previa = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, dryRun: true });
  let corpo = '';
  const envio = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte: async (pedido) => {
      corpo = pedido.body; return { status: 200, body: '' };
    } });
  assert.equal(previa.estado, 'dry-run');
  assert.equal(envio.estado, 'enviado');
  assert.deepEqual(previa.payload, JSON.parse(corpo));
});

test('dry-run e envio têm payload inteiro igual para phase_prompt_recorded e arquivo carimbado', async () => {
  const f = fixture([]);
  const raizPrompts = path.join(f.dir, 'prompts');
  fs.mkdirSync(raizPrompts);
  const segredo = 'sk-' + 'P'.repeat(32);
  const privado = 'CLIENTE_SIMULADO';
  const texto = `permitido ${segredo} ${privado} final`;
  const arquivo = path.join(raizPrompts, 'go.md');
  fs.writeFileSync(arquivo, texto);
  const sha = createHash('sha256').update(texto).digest('hex');
  fs.writeFileSync(f.ledger, linha('phase_prompt_recorded', 'prompt-real', {
    promptPath: path.relative(f.dir, arquivo), promptSha256: sha, model: 'gpt-exemplo',
  }) + '\n');
  const contexto = { ...ctx, prepararPrompt: (evento: Record<string, unknown>) => prepararPrompt({
    raizProjeto: f.dir, raizPrompts, promptPath: evento.promptPath, promptSha256: evento.promptSha256,
    redigirPrivado: (entrada) => ({ ok: true, texto: entrada.replaceAll(privado, '[dado omitido]') }),
  }) };

  fs.writeFileSync(f.cursor, JSON.stringify({ segredo: 'cursor inválido que não deve ser lido' }));
  let transportes = 0;
  const previa = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, dryRun: true,
    env: { OTEL_EXPORTER_OTLP_HEADERS: 'cabeçalho-inválido' },
    transporte: async () => { transportes += 1; return { status: 200, body: '' }; } });
  assert.equal(previa.estado, 'dry-run');
  assert.equal(transportes, 0);
  assert.deepEqual({ lerJson: f.contagem.lerJson, escrever: f.contagem.escrever, lock: f.contagem.lock },
    { lerJson: 0, escrever: 0, lock: 0 });

  fs.rmSync(f.cursor);
  let corpo = '';
  const envio = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, transporte: async (pedido) => {
      corpo = pedido.body; return { status: 200, body: '' };
    } });
  assert.equal(envio.estado, 'enviado');
  assert.deepEqual(previa.payload, JSON.parse(corpo));
  const payload = JSON.stringify(previa.payload);
  assert.match(payload, /\[segredo omitido\]/u);
  assert.match(payload, /\[dado omitido\]/u);
  assert.equal(payload.includes(segredo), false);
  assert.equal(payload.includes(privado), false);
});

test('lacuna confirmada avança e permite exportar o evento válido seguinte', async () => {
  const f = fixture([
    linha('phase_prompt_recorded', 'lacuna', { promptPath: 'ausente.md', promptSha256: '0'.repeat(64) }),
    linha('phase_dispatch', 'depois', { runtime: 'codex' }),
  ]);
  const contexto = { ...ctx, prepararPrompt: () => ({ estado: 'lacuna' as const, motivo: 'file_missing' as const }) };
  let chamadas = 0;
  const pendente = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, dormir: async () => {}, transporte: async () => {
      chamadas += 1; return { status: 503, body: '' };
    } });
  assert.equal(pendente.estado, 'pendente');
  assert.equal(chamadas, 2);
  assert.equal(fs.existsSync(f.cursor), false, 'a lacuna não avança sem confirmação');

  let nomes: string[] = [];
  const enviado = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, transporte: async (pedido) => {
      nomes = JSON.parse(pedido.body).resourceLogs[0].scopeLogs[0].logRecords.map((r: { eventName: string }) => r.eventName);
      return { status: 200, body: '' };
    } });
  assert.equal(enviado.estado, 'enviado');
  assert.deepEqual(nomes, ['gen_ai.client.inference.operation.details', 'orkastery.ledger.phase_dispatch']);
  const cursor = JSON.parse(fs.readFileSync(f.cursor, 'utf8'));
  assert.equal(cursor.ultimoUidConfirmado, 'depois');
});

test('falha transitória ou da remoção bloqueia antes do evento e não chama transporte', async () => {
  for (const motivo of ['prompt_io_transient', 'prompt_redaction_failed'] as const) {
    const f = fixture([linha('phase_prompt_recorded', motivo)]);
    let transportes = 0;
    const r = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
      thread: 'ork-teste', contexto: { ...ctx, prepararPrompt: () => ({ estado: 'bloqueio' as const, motivo }) },
      arquivos: f.arquivos, env, transporte: async () => { transportes += 1; return { status: 200, body: '' }; } });
    assert.equal(r.estado, 'bloqueado');
    assert.equal(r.bloqueio?.motivo, motivo);
    assert.equal(transportes, 0);
    assert.equal(fs.existsSync(f.cursor), false);
  }
});

test('registro vizinho fecha o lote e o prompt que cabe sozinho segue inteiro', async () => {
  const prompt = 'p'.repeat(500_000);
  const f = fixture([
    linha('autonomous_decision', 'antes', { decisao: 'x'.repeat(700_000) }),
    linha('phase_prompt_recorded', 'prompt', { promptPath: 'prompts/go.md', promptSha256: '0'.repeat(64) }),
  ]);
  const contexto = { ...ctx, prepararPrompt: () => ({
    estado: 'conteudo' as const,
    texto: prompt,
    tamanhoOriginal: Buffer.byteLength(prompt),
    tamanhoExportado: Buffer.byteLength(prompt),
    versaoDaRemocao: 'ork.telemetria-redacao/v1' as const,
  }) };
  const corpos: string[] = [];
  const enviar = () => exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, transporte: async (pedido) => {
      corpos.push(pedido.body); return { status: 200, body: '' };
    } });
  const primeiro = await enviar();
  const segundo = await enviar();
  assert.equal(primeiro.estado, 'enviado');
  assert.equal(segundo.estado, 'enviado');
  const registrosPrimeiro = JSON.parse(corpos[0]).resourceLogs[0].scopeLogs[0].logRecords;
  assert.equal(registrosPrimeiro.length, 1);
  assert.equal(registrosPrimeiro[0].eventName, 'orkastery.ledger.autonomous_decision');

  const registrosSegundo = JSON.parse(corpos[1]).resourceLogs[0].scopeLogs[0].logRecords;
  assert.equal(registrosSegundo.length, 1);
  const atributos = Object.fromEntries(registrosSegundo[0].attributes.map(
    (item: { key: string; value: unknown }) => [item.key, item.value]));
  const mensagens = (atributos['gen_ai.input.messages'] as { arrayValue: { values: Array<{
    kvlistValue: { values: Array<{ key: string; value: unknown }> }
  }> } }).arrayValue.values;
  const partes = mensagens[0].kvlistValue.values.find((item) => item.key === 'parts')!.value as {
    arrayValue: { values: Array<{ kvlistValue: { values: Array<{ key: string; value: { stringValue: string } }> } }> }
  };
  const texto = partes.arrayValue.values[0].kvlistValue.values.find((item) => item.key === 'content')!
    .value.stringValue;
  assert.equal(texto, prompt);
  assert.equal(atributos['orkastery.prompt.truncated'], undefined);
});

test('remove segredo sintético que atravessaria a fronteira candidata antes do corte', () => {
  const f = fixture([linha('phase_prompt_recorded', 'prompt', {
    promptPath: 'prompts/go.md', promptSha256: '0'.repeat(64),
  })]);
  const id = f.arquivos.identidade(f.ledger);
  const cursor = { contrato: 'ork.telemetria-cursor/v1' as const, ledger: { dev: id.dev, ino: id.ino },
    proximoOffset: 0, proximaSequencia: 1, ultimoUidConfirmado: null, terminal: null };
  const conteudo = (registro: { attributes: Array<{ key: string; value: unknown }> }): string => {
    const atributos = Object.fromEntries(registro.attributes.map((item) => [item.key, item.value]));
    const mensagens = (atributos['gen_ai.input.messages'] as { arrayValue: { values: Array<{
      kvlistValue: { values: Array<{ key: string; value: unknown }> }
    }> } }).arrayValue.values;
    const partes = mensagens[0].kvlistValue.values.find((item) => item.key === 'parts')!.value as {
      arrayValue: { values: Array<{ kvlistValue: { values: Array<{
        key: string; value: { stringValue: string }
      }> } }> }
    };
    return partes.arrayValue.values[0].kvlistValue.values.find((item) => item.key === 'content')!
      .value.stringValue;
  };
  const ler = (texto: string) => lerLoteIncremental({
    arquivo: f.ledger, thread: 'ork-teste', cursor, arquivos: f.arquivos, maxBytes: 4096,
    contexto: { ...ctx, prepararPrompt: () => {
      const removido = redigirRepresentacoesDeSegredo(texto);
      if (!removido.ok) return { estado: 'bloqueio' as const, motivo: 'prompt_redaction_failed' as const };
      return { estado: 'conteudo' as const, texto: removido.texto,
        tamanhoOriginal: Buffer.byteLength(texto), tamanhoExportado: Buffer.byteLength(removido.texto),
        versaoDaRemocao: 'ork.telemetria-redacao/v1' as const };
    } },
  });

  const tamanhoDaFronteira = conteudo(ler('a'.repeat(8000)).registros[0]).length;
  const marcador = 'sk-' + 'Q'.repeat(32);
  const inicioDoMarcador = tamanhoDaFronteira - 7;
  const original = 'a'.repeat(inicioDoMarcador) + marcador +
    'b'.repeat(8000 - inicioDoMarcador - marcador.length);
  const lote = ler(original);
  const exportado = conteudo(lote.registros[0]);
  assert.ok(inicioDoMarcador < tamanhoDaFronteira &&
    tamanhoDaFronteira < inicioDoMarcador + marcador.length,
  'o marcador sintético atravessa a fronteira candidata medida sem remoção');
  assert.equal(exportado.includes('[segredo omitido]'), true, 'a remoção antecede o corte');
  assert.equal(exportado.includes(marcador), false);
  assert.equal(JSON.stringify(lote).includes(marcador), false);
});

test('corta depois da remoção em ponto de código, limita o pedido e não relê nem reprocessa o prompt', async () => {
  const f = fixture([]);
  const raizPrompts = path.join(f.dir, 'prompts');
  fs.mkdirSync(raizPrompts);
  const segredo = 'sk-' + 'Z'.repeat(32);
  const texto = 'a'.repeat(900_000) + segredo + '🔐'.repeat(100_000);
  const arquivo = path.join(raizPrompts, 'go.md');
  fs.writeFileSync(arquivo, texto);
  const sha = createHash('sha256').update(texto).digest('hex');
  fs.writeFileSync(f.ledger, [linha('phase_prompt_recorded', 'prompt', {
    promptPath: path.relative(f.dir, arquivo), promptSha256: sha, model: 'gpt-exemplo' }),
  linha('phase_dispatch', 'depois')].join('\n') + '\n');
  let preparacoes = 0, serializacoes = 0, corpo = '';
  const contexto = { ...ctx, prepararPrompt: (evento: Record<string, unknown>) => {
    preparacoes += 1;
    return prepararPrompt({ raizProjeto: f.dir, raizPrompts, promptPath: evento.promptPath,
      promptSha256: evento.promptSha256, redigirPrivado: (entrada) => ({ ok: true, texto: entrada }) });
  } };
  const serializarPayload = (payload: unknown) => { serializacoes += 1; return JSON.stringify(payload); };
  const r = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, serializarPayload, transporte: async (pedido) => {
      corpo = pedido.body; return { status: 200, body: '' };
    } });
  assert.equal(r.estado, 'enviado');
  assert.equal(preparacoes, 1);
  assert.ok(serializacoes <= Math.ceil(Math.log2(texto.length + 1)) + 5, String(serializacoes));
  assert.ok(Buffer.byteLength(corpo) <= MAXIMO_DA_REQUISICAO);
  assert.equal(corpo.includes(segredo), false);
  assert.equal(corpo.includes('[segredo omitido]'), true);
  const registros = JSON.parse(corpo).resourceLogs[0].scopeLogs[0].logRecords as Array<{
    eventName: string; attributes: Array<{ key: string; value: { boolValue?: boolean; intValue?: string;
      arrayValue?: { values: Array<{ kvlistValue: { values: Array<{ key: string; value: unknown }> } }> } } }> }>;
  const prompt = registros.find((registro) => registro.eventName === 'gen_ai.client.inference.operation.details')!;
  const mapa = Object.fromEntries(prompt.attributes.map((item) => [item.key, item.value]));
  assert.deepEqual(mapa['orkastery.prompt.truncated'], { boolValue: true });
  assert.ok(Number((mapa['orkastery.prompt.size.exported'] as { intValue: string }).intValue) < Buffer.byteLength(texto));
  assert.equal(corpo.includes('�'), false);

  let segundo = '';
  const proximo = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto, arquivos: f.arquivos, env, transporte: async (pedido) => {
      segundo = pedido.body; return { status: 200, body: '' };
    } });
  assert.equal(proximo.estado, 'enviado');
  assert.equal(segundo.includes('orkastery.ledger.phase_dispatch'), true, 'registro vizinho fica para o lote seguinte');
});

test('transporte limita o stream durante a leitura e fixa application/json contra override configurado', async () => {
  const fetchOriginal = global.fetch;
  let textChamado = false, headersObservados: HeadersInit | undefined;
  try {
    const resposta = new Response(Buffer.alloc(MAXIMO_DA_RESPOSTA + 4096, 0x78), { status: 200 });
    resposta.text = async () => { textChamado = true; return 'não deve materializar'; };
    global.fetch = (async (_url, init) => { headersObservados = init?.headers; return resposta; }) as typeof fetch;
    const r = await transporteHttp({ endpoint: 'https://collector.test/v1/logs',
      headers: { 'Content-Type': 'text/plain' }, body: '{}', timeoutMs: 1000 });
    assert.equal(textChamado, false);
    assert.equal(Buffer.byteLength(r.body), MAXIMO_DA_RESPOSTA + 1);
    assert.equal(new Headers(headersObservados).get('content-type'), 'application/json');
  } finally { global.fetch = fetchOriginal; }
});

test('lock concorrente sai ocupado sem transporte ou cursor', async () => {
  const f = fixture([linha('thread_created', 'e1')]);
  fs.writeFileSync(f.lock, JSON.stringify({ pid: process.pid, token: 'outro', expiraEm: Date.now() + 60_000 }));
  let chamadas = 0;
  const r = await exportarLedger({ arquivoLedger: f.ledger, arquivoCursor: f.cursor, arquivoLock: f.lock,
    thread: 'ork-teste', contexto: ctx, arquivos: f.arquivos, env, transporte: async () => { chamadas += 1; return { status: 200, body: '' }; } });
  assert.equal(r.estado, 'ocupado'); assert.equal(chamadas, 0); assert.equal(fs.existsSync(f.cursor), false);
  assert.equal(f.contagem.ler, 0, 'execução concorrente não abre o ledger');
});
