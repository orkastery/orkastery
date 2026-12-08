import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AcessoDiretorioValidado, operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { projetoTemporario, ProjetoDeTeste } from './apoio';
import { dirThread, novaThread } from '../src/thread';
import { registrar, lerLedger } from '../src/ledger';
import { abrirPedidoGate } from '../src/hitl-gates';
import { criarIngressoLocal } from '../src/hitl-local';
import { escreverArtefatoMcp, lerArtefatoMcp } from '../src/mcp-artifacts';
import { criarServidorMcp } from '../src/mcp-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createHash } from 'node:crypto';
import { prepararPrompt } from '../src/telemetria-prompt';
import { prepararRelatorioJUnit, lerRelatorioJUnit } from '../src/junit';
import { provarAcessoLocal } from '../src/hitl-local-receipt';
import { ofertaDeCanais } from '../src/hitl-canais';
import { ofertaDoPedido } from '../src/hitl-presentation';
import { checarCanalLocal } from '../src/doctor';
import { comLocale } from '../src/locale';
import { sondasDeAmbiente } from '../src/preflight';

function temporario(nome: string): { raiz: string; limpar(): void } {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), `ork-rm116-${nome}-`));
  return { raiz, limpar: () => fs.rmSync(raiz, { recursive: true, force: true }) };
}

function semAtalho(codigo: 'ENOENT' | 'ENOTDIR' = 'ENOENT'): () => never {
  return () => { throw Object.assign(new Error('atalho ausente'), { code: codigo }); };
}

async function semProc<T>(executar: () => Promise<T> | T): Promise<T> {
  const realpath = fs.realpathSync as typeof fs.realpathSync & { native: typeof fs.realpathSync.native };
  const original = realpath.native;
  realpath.native = ((alvo: fs.PathLike, opcoes?: unknown) => {
    if (typeof alvo === 'string' && alvo.startsWith('/proc/self/fd/')) {
      throw Object.assign(new Error('proc ausente'), { code: 'ENOENT' });
    }
    return original(alvo, opcoes as never);
  }) as typeof fs.realpathSync.native;
  try { return await executar(); }
  finally { realpath.native = original; }
}

function pedido(p: ProjetoDeTeste, nome: string) {
  const t = novaThread(p.carregado, { nome, modo: 'classic' }).thread;
  registrar(dirThread(p.dir, t.id), t.id, 'phase_result', { fase: 'GOAL', evidencia: 'fixture SIMULADA' });
  return { t, q: abrirPedidoGate(p.dir, t.id) };
}

test('RM116-PORT: usa o atalho por descritor quando a capacidade existe', () => {
  const s = temporario('descritor');
  try {
    fs.writeFileSync(path.join(s.raiz, 'prova'), 'linux');
    let sondas = 0;
    const acesso = AcessoDiretorioValidado.abrir(s.raiz, {
      plataforma: 'linux',
      sondarDescritor: (fd, io) => { sondas++; io.realpath(`/proc/self/fd/${fd}`); },
    });
    try {
      assert.equal(acesso.capacidade, 'descritor');
      assert.equal(acesso.plataforma, 'linux');
      assert.equal(acesso.comArquivo('prova', fs.constants.O_RDONLY, (arquivo) => arquivo.lerArquivo().toString()), 'linux');
      assert.equal(sondas, 1);
    } finally { acesso.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: sem proc usa o caminho validado e conserva a identidade', () => {
  const s = temporario('fallback');
  try {
    fs.writeFileSync(path.join(s.raiz, 'prova'), 'portatil');
    const acesso = AcessoDiretorioValidado.abrir(s.raiz, {
      plataforma: 'darwin', sondarDescritor: semAtalho('ENOENT'),
    });
    try {
      assert.equal(acesso.capacidade, 'caminho-validado');
      assert.equal(acesso.plataforma, 'darwin');
      assert.equal(acesso.comArquivo('prova', fs.constants.O_RDONLY, (arquivo) => arquivo.lerArquivo().toString()), 'portatil');
    } finally { acesso.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: recusa link e troca do arquivo depois da abertura', () => {
  const s = temporario('troca');
  try {
    fs.writeFileSync(path.join(s.raiz, 'original'), 'antes');
    fs.symlinkSync('original', path.join(s.raiz, 'link'));
    const acessoLink = AcessoDiretorioValidado.abrir(s.raiz, { sondarDescritor: semAtalho() });
    try { assert.throws(() => acessoLink.comArquivo('link', fs.constants.O_RDONLY, () => undefined)); }
    finally { acessoLink.fechar(); }

    let trocou = false;
    const arquivos = { ...operacoesDeArquivoNoNode,
      abrir(caminho: string, flags: number, modo?: number): number {
        const fd = operacoesDeArquivoNoNode.abrir(caminho, flags, modo);
        if (!trocou && caminho.endsWith(`${path.sep}original`)) {
          trocou = true;
          fs.renameSync(caminho, `${caminho}.aberto`);
          fs.writeFileSync(caminho, 'depois');
        }
        return fd;
      },
    };
    const acessoTroca = AcessoDiretorioValidado.abrir(s.raiz, { arquivos, sondarDescritor: semAtalho() });
    try {
      assert.throws(() => acessoTroca.comArquivo('original', fs.constants.O_RDONLY,
        (arquivo) => arquivo.lerArquivo()), /acesso\.diretorio\.arquivo-trocado/);
    } finally { acessoTroca.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: somente ausencia ou tipo de proc autorizam o fallback', () => {
  const s = temporario('falha-fechada');
  try {
    for (const codigo of ['ELOOP', 'EACCES', 'EMFILE'] as const) {
      assert.throws(() => AcessoDiretorioValidado.abrir(s.raiz, {
        sondarDescritor: () => { throw Object.assign(new Error('sonda recusada'), { code: codigo }); },
      }), new RegExp(`acesso\\.diretorio\\.sonda-falhou:${codigo}`));
    }
    for (const codigo of ['ENOENT', 'ENOTDIR'] as const) {
      const acesso = AcessoDiretorioValidado.abrir(s.raiz, { sondarDescritor: semAtalho(codigo) });
      try { assert.equal(acesso.capacidade, 'caminho-validado'); }
      finally { acesso.fechar(); }
    }
  } finally { s.limpar(); }
});

test('RM116-HITL: sem proc grava, rele e recusa bytes divergentes antes do gate', async () => {
  const p = projetoTemporario('rm116-hitl-fallback');
  try {
    const { t, q } = pedido(p, 'gate portatil');
    await semProc(async () => {
      const ingresso = criarIngressoLocal(p.dir, { host: 'claude-code', connectionId: 'conexao-SIMULADA' },
        async () => ({ action: 'accept', content: { opcao: '1' } }));
      await ingresso.solicitar(t.id, q.id);
    });
    const eventos = lerLedger(dirThread(p.dir, t.id));
    const gate = eventos.find(e => e.tipo === 'human_gate');
    assert.equal(gate?.estado, 'aprovado');
    assert.equal(gate?.autorizadoPor, 'mcp-local:claude-code');
    assert.equal(eventos.filter(e => e.tipo === 'human_gate').length, 1);
    assert.equal(fs.readdirSync(path.join(dirThread(p.dir, t.id), 'hitl-ingress-local')).length, 1);
  } finally { p.limpar(); }

  const divergente = projetoTemporario('rm116-hitl-releitura');
  const moduloFs = require('node:fs') as { readFileSync: typeof fs.readFileSync };
  const original = moduloFs.readFileSync;
  try {
    const { t, q } = pedido(divergente, 'gate com divergencia');
    moduloFs.readFileSync = ((alvo: fs.PathOrFileDescriptor, opcoes?: unknown) => {
      const lido = original(alvo, opcoes as never);
      if (Buffer.isBuffer(lido) && lido.subarray(0, 9).toString() === '{"dados":') return Buffer.concat([lido, Buffer.from('\n')]);
      return lido;
    }) as typeof fs.readFileSync;
    const ingresso = criarIngressoLocal(divergente.dir,
      { host: 'claude-code', connectionId: 'conexao-bytes-SIMULADA' },
      async () => ({ action: 'accept', content: { opcao: '1' } }));
    await assert.rejects(() => ingresso.solicitar(t.id, q.id), /hitl\.local\.evidencia-invalida/);
    assert.equal(lerLedger(dirThread(divergente.dir, t.id)).some(e => e.tipo === 'human_gate'), false);
  } finally {
    moduloFs.readFileSync = original;
    divergente.limpar();
  }
});

test('RM116-HITL: troca da pasta por link nao grava recibo nem resposta', async () => {
  const p = projetoTemporario('rm116-hitl-link');
  try {
    const { t, q } = pedido(p, 'gate com link');
    const privada = path.join(p.dir, '.orkastery', 'private');
    const fora = path.join(p.dir, 'cofre-SIMULADO');
    fs.mkdirSync(fora, { mode: 0o700 });
    fs.symlinkSync(fora, privada);
    const ingresso = criarIngressoLocal(p.dir, { host: 'claude-code', connectionId: 'conexao-link-SIMULADA' },
      async () => ({ action: 'accept', content: { opcao: '1' } }));
    await assert.rejects(() => ingresso.solicitar(t.id, q.id));
    assert.equal(lerLedger(dirThread(p.dir, t.id)).some(e => e.tipo === 'human_gate'), false);
    assert.equal(fs.existsSync(path.join(dirThread(p.dir, t.id), 'hitl-ingress-local')), false);
  } finally { p.limpar(); }
});

test('RM116-CONSUMERS: recibo local usa o acesso comum no fallback', async () => {
  const p = projetoTemporario('rm116-consumer-recibo');
  try {
    const { t, q } = pedido(p, 'consumidor recibo');
    await semProc(async () => {
      const ingresso = criarIngressoLocal(p.dir, { host: 'codex', connectionId: 'conexao-consumer-SIMULADA' },
        async () => ({ action: 'accept', content: { opcao: '1' } }));
      await ingresso.solicitar(t.id, q.id);
    });
    assert.equal(lerLedger(dirThread(p.dir, t.id)).filter(e => e.tipo === 'human_gate').length, 1);
  } finally { p.limpar(); }
});

test('RM116-CONSUMERS: documento MCP cria e rele docs sem proc', async () => {
  const p = projetoTemporario('rm116-consumer-artifact');
  try {
    const t = novaThread(p.carregado, { nome: 'artefato portatil', modo: 'classic' }).thread;
    await semProc(() => {
      const gravado = escreverArtefatoMcp(p.dir, t.id, 'goal', '# objetivo portatil\n', null);
      assert.equal(gravado.reciboOficial, false);
      const lido = lerArtefatoMcp(p.dir, t.id, 'goal');
      assert.equal(lido.conteudo, '# objetivo portatil\n');
      assert.match(lido.sha256 ?? '', /^[a-f0-9]{64}$/);
    });
  } finally { p.limpar(); }
});

test('RM116-HITL: ork_request_decision atravessa a elicitation MCP e grava uma resposta', async () => {
  const p = projetoTemporario('rm116-hitl-mcp');
  const { t, q } = pedido(p, 'gate pela ferramenta');
  const server = criarServidorMcp({ projeto: p.dir, host: 'claude-code' });
  const client = new Client({ name: 'cliente-SIMULADO-rm116', version: '1' }, { capabilities: { elicitation: { form: {} } } });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    client.setRequestHandler(ElicitRequestSchema, async (requisicao) => {
      const esquema = (requisicao.params as unknown as { requestedSchema: {
        properties?: { opcao?: { oneOf?: Array<{ const?: unknown }> } } } }).requestedSchema;
      const opcao = String(esquema.properties?.opcao?.oneOf?.[0]?.const ?? '');
      return { action: 'accept' as const, content: { opcao } };
    });
    await server.connect(st); await client.connect(ct);
    await semProc(async () => {
      const resposta = await client.callTool({ name: 'ork_request_decision', arguments: { threadId: t.id, pedidoId: q.id } });
      assert.notEqual(resposta.isError, true, JSON.stringify(resposta.content));
    });
    assert.equal(lerLedger(dirThread(p.dir, t.id)).filter(e => e.tipo === 'human_gate').length, 1);
  } finally {
    await client.close(); await server.close(); p.limpar();
  }
});

test('RM116-CONSUMERS: telemetria le prompt carimbado sem proc pelo acesso comum', async () => {
  const s = temporario('consumer-prompt');
  try {
    const prompts = path.join(s.raiz, '.orkastery', 'threads', 'ork-teste', 'prompts');
    fs.mkdirSync(prompts, { recursive: true });
    const texto = 'prompt portatil sem dado privado';
    const arquivo = path.join(prompts, 'go.md');
    fs.writeFileSync(arquivo, texto);
    const resultado = await semProc(() => prepararPrompt({ raizProjeto: s.raiz, raizPrompts: prompts,
      promptPath: path.relative(s.raiz, arquivo), promptSha256: createHash('sha256').update(texto).digest('hex'),
      redigirPrivado: (valor) => ({ ok: true, texto: valor }) }));
    assert.equal(resultado.estado, 'conteudo');
    if (resultado.estado === 'conteudo') assert.equal(resultado.texto, texto);
  } finally { s.limpar(); }
});

test('RM116-CONSUMERS: JUnit remove e le o relatorio sem proc pelo acesso comum', async () => {
  const s = temporario('consumer-junit');
  try {
    const resultado = await semProc(() => {
      const preparado = prepararRelatorioJUnit(s.raiz, 'resultado.xml');
      fs.writeFileSync(path.join(s.raiz, 'resultado.xml'),
        '<testsuite tests="1" failures="0"><testcase name="portatil" time="0.001"/></testsuite>');
      return lerRelatorioJUnit(preparado);
    });
    assert.equal(resultado.evidencia.estado, 'lido');
    assert.equal(resultado.relatorio?.testes, 1);
    assert.equal(fs.existsSync(path.join(s.raiz, 'resultado.xml')), false);
  } finally { s.limpar(); }
});

test('RM116-CHANNEL: prova local limpa o temporario no sucesso e nas falhas', () => {
  const p = projetoTemporario('rm116-prova-local');
  try {
    const privada = path.join(p.dir, '.orkastery', 'private');
    fs.mkdirSync(privada, { mode: 0o700 });
    const antes = fs.readdirSync(privada).sort();
    assert.deepEqual(provarAcessoLocal(p.dir), { ok: true });
    assert.deepEqual(fs.readdirSync(privada).sort(), antes);

    const falhaEscrita = { ...operacoesDeArquivoNoNode,
      escreverArquivo() { throw Object.assign(new Error('falha simulada'), { code: 'EIO' }); } };
    assert.deepEqual(provarAcessoLocal(p.dir, { arquivos: falhaEscrita }),
      { ok: false, codigo: 'hitl.canal.prova-local-falhou' });
    assert.deepEqual(fs.readdirSync(privada).sort(), antes);

    const bytesTrocados = { ...operacoesDeArquivoNoNode,
      lerArquivo(fd: number) { const b = operacoesDeArquivoNoNode.lerArquivo(fd); return Buffer.concat([b, Buffer.from('x')]); } };
    assert.deepEqual(provarAcessoLocal(p.dir, { arquivos: bytesTrocados }),
      { ok: false, codigo: 'hitl.canal.prova-local-falhou' });
    assert.deepEqual(fs.readdirSync(privada).sort(), antes);
    assert.equal(fs.existsSync(path.join(dirThread(p.dir, 'inexistente'), 'hitl-ingress-local')), false);
  } finally { p.limpar(); }
});

test('RM116-DOCTOR-PRIVATE: prova usa a pasta privada existente sem mudar as sondas de ambiente', () => {
  const p = projetoTemporario('rm116-doctor-private-existente');
  try {
    const privada = path.join(p.dir, '.orkastery', 'private');
    fs.mkdirSync(privada, { mode: 0o700 });
    const antes = sondasDeAmbiente(p.dir, 0o022);
    assert.deepEqual(provarAcessoLocal(p.dir), { ok: true });
    assert.deepEqual(sondasDeAmbiente(p.dir, 0o022), antes);
  } finally { p.limpar(); }
});

test('RM116-DOCTOR-PRIVATE: pasta privada ausente mantem o canal disponivel sem prova nem criacao', () => {
  const p = projetoTemporario('rm116-doctor-private-ausente');
  try {
    const privada = path.join(p.dir, '.orkastery', 'private');
    assert.equal(fs.existsSync(privada), false);
    const antes = sondasDeAmbiente(p.dir, 0o022);
    assert.deepEqual(provarAcessoLocal(p.dir), { ok: true, executada: false });
    assert.equal(fs.existsSync(privada), false);
    assert.deepEqual(sondasDeAmbiente(p.dir, 0o022), antes);

    fs.writeFileSync(privada, 'nao e diretorio');
    assert.deepEqual(provarAcessoLocal(p.dir),
      { ok: false, codigo: 'hitl.canal.prova-local-falhou' });
    fs.unlinkSync(privada);

    fs.mkdirSync(privada, { mode: 0o755 });
    fs.chmodSync(privada, 0o755);
    assert.deepEqual(provarAcessoLocal(p.dir),
      { ok: false, codigo: 'hitl.canal.prova-local-falhou' });
    fs.rmSync(privada, { recursive: true });

    const destino = path.join(p.dir, 'privada-invalida-SIMULADA');
    fs.mkdirSync(destino, { mode: 0o700 });
    fs.symlinkSync(destino, privada);
    assert.deepEqual(provarAcessoLocal(p.dir),
      { ok: false, codigo: 'hitl.canal.prova-local-falhou' });
  } finally { p.limpar(); }
});

test('RM116-CHANNEL: claude-code exige prova e codex conserva a regra de conexao', () => {
  const semProva = ofertaDeCanais({ conexoesMcp: ['claude-code', 'codex'] });
  assert.deepEqual(semProva.slice(0, 2).map(o => [o.canal, o.estado, o.motivo]), [
    ['claude-code', 'indisponivel', 'hitl.canal.prova-local-falhou'],
    ['codex', 'disponivel', ''],
  ]);
  const comProva = ofertaDeCanais({ conexoesMcp: ['claude-code', 'codex'], provaLocal: { 'claude-code': true } });
  assert.deepEqual(comProva.slice(0, 2).map(o => [o.canal, o.estado]), [
    ['claude-code', 'disponivel'], ['codex', 'disponivel'],
  ]);
});

test('RM116-CHANNEL: oferta do pedido transporta codigo, detalhe e correcao da prova', () => {
  const p = projetoTemporario('rm116-oferta-pedido');
  try {
    const { q } = pedido(p, 'oferta com prova');
    const falha = ofertaDoPedido(q, ['claude-code'], undefined, { 'claude-code': false })
      .find(o => o.canal === 'claude-code')!;
    assert.equal(falha.estado, 'indisponivel');
    assert.equal(falha.motivo, 'hitl.canal.prova-local-falhou');
    assert.match(falha.detalhe ?? '', /escrita e leitura/);
    assert.match(falha.correcao ?? '', /hermes/);
    const falhaEn = comLocale('en', () => ofertaDoPedido(q, ['claude-code'], undefined,
      { 'claude-code': false }).find(o => o.canal === 'claude-code')!);
    assert.match(falhaEn.detalhe ?? '', /write and read/);
    assert.match(falhaEn.correcao ?? '', /hermes/);
    assert.equal(ofertaDoPedido(q, ['claude-code'], undefined, { 'claude-code': true })
      .find(o => o.canal === 'claude-code')?.estado, 'disponivel');
  } finally { p.limpar(); }
});

test('RM116-CHANNEL: ork_hitl_pending publica a falha da prova local no JSON', async () => {
  const p = projetoTemporario('rm116-pending-prova');
  const { t } = pedido(p, 'pending sem prova');
  const privada = path.join(p.dir, '.orkastery', 'private');
  const fora = path.join(p.dir, 'privada-SIMULADA');
  fs.mkdirSync(fora, { mode: 0o700 });
  if (fs.existsSync(privada)) fs.rmSync(privada, { recursive: true, force: true });
  fs.symlinkSync(fora, privada);
  const server = criarServidorMcp({ projeto: p.dir, host: 'claude-code' });
  const client = new Client({ name: 'cliente-SIMULADO-pending-rm116', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st); await client.connect(ct);
    const resposta = await client.callTool({ name: 'ork_hitl_pending', arguments: { threadId: t.id } });
    assert.notEqual(resposta.isError, true, JSON.stringify(resposta.content));
    const texto = (resposta.content as Array<{ type: string; text?: string }>)[0]?.text ?? '{}';
    const json = JSON.parse(texto) as { pendencias: Array<{ canais: Array<{
      canal: string; estado: string; motivo: string; detalhe?: string; correcao?: string }> }> };
    const canal = json.pendencias[0].canais.find(o => o.canal === 'claude-code')!;
    assert.equal(canal.estado, 'indisponivel');
    assert.equal(canal.motivo, 'hitl.canal.prova-local-falhou');
    assert.match(canal.detalhe ?? '', /escrita e leitura/);
    assert.match(canal.correcao ?? '', /hermes/);
  } finally {
    await client.close(); await server.close(); p.limpar();
  }
});

test('RM116-CHANNEL: doctor usa o mesmo codigo e explicita quando nao mede', () => {
  const p = projetoTemporario('rm116-doctor-canal');
  try {
    let chamadas = 0;
    const falha = checarCanalLocal(p.dir, (raiz) => {
      chamadas += 1;
      assert.equal(raiz, p.dir);
      return { ok: false, codigo: 'hitl.canal.prova-local-falhou' };
    });
    assert.ok(falha);
    assert.equal(chamadas, 1);
    assert.equal(falha.nivel, 'warn');
    assert.match(falha.detalhe, /^hitl\.canal\.prova-local-falhou:/);
    assert.match(falha.correcao ?? '', /hermes/);
    const falhaEn = comLocale('en', () => checarCanalLocal(p.dir,
      () => ({ ok: false, codigo: 'hitl.canal.prova-local-falhou' })));
    assert.ok(falhaEn);
    assert.match(falhaEn.detalhe, /write and read/);
    assert.match(falhaEn.correcao ?? '', /hermes/);

    const ok = checarCanalLocal(p.dir, () => ({ ok: true }));
    assert.ok(ok);
    assert.equal(ok.nivel, 'ok');
    const fora = checarCanalLocal(null, () => { throw new Error('nao deve sondar'); });
    assert.ok(fora);
    assert.equal(fora.nivel, 'warn');
    assert.match(fora.detalhe, /nao medido/);
  } finally { p.limpar(); }
});

test('RM116-DOCS: narrativa publica declara prova local portatil nos dez caminhos', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const esperados = new Map<string, string>([
    ['README.md', 'Local approval on macOS:'],
    ['README.pt-BR.md', 'Aprovação local no macOS:'],
    ['docs/roadmap/RM-096-nucleo-portatil-no-macos.md',
      '[RM-116](RM-116-aprovacao-local-do-claude-code-no-macos.md)'],
    ['docs/comecar/quickstart.md', 'hitl.canal.prova-local-falhou'],
    ['CHANGELOG.md', 'Aprovação local do Claude Code no macOS'],
    ['docs/referencia/cli.md', 'O check "canal local"'],
    ['docs/referencia/cli.en.md', 'The "local channel" check'],
    ['docs/guias/sincronismo-hitl.md', 'Desde a RM-116'],
    ['docs/roadmap/RM-116-aprovacao-local-do-claude-code-no-macos.md', 'id: RM-116'],
    ['docs/roadmap/README.md', '[RM-116](RM-116-aprovacao-local-do-claude-code-no-macos.md)'],
  ]);
  assert.equal(esperados.size, 10);
  for (const [arquivo, trecho] of esperados) {
    const conteudo = fs.readFileSync(path.join(raiz, arquivo), 'utf8');
    assert.ok(conteudo.includes(trecho), `${arquivo} declara ${trecho}`);
  }
});
