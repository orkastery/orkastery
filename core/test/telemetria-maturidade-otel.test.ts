import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { mapearEventoDoLedger, mapearResultadoDaMaturidade, mapearResultadoDoFluxo,
  montarExportLogsServiceRequest, OtlpAnyValue } from '../src/telemetria';
import { calcularMaturidade, EventoAnalitico } from '../src/telemetria-maturidade';
import { CONTRATO_SDLC_ANALYTICS as C } from '../src/telemetria-maturidade-registro';
import { derivarFluxoDoItem } from '../src/fluxo-do-item';
import { hashDoRepositorio, normalizarOrigemDoRepositorio } from '../src/telemetria-cli';
import type { EventoLedger } from '../src/types';

const contexto = { serviceVersion: 'teste', instrumentacaoVersion: 'teste', pseudonimo: 'hash-estavel',
  repositoryHash: '0123456789abcdef',
  serviceNamespace: 'time-da-politica', redigir: (texto: string) => ({ ok: true, texto }),
  observadoEmNano: () => 1n };

function attrs(registro: { attributes: Array<{ key: string; value: OtlpAnyValue }> }): Record<string, OtlpAnyValue> {
  return Object.fromEntries(registro.attributes.map((item) => [item.key, item.value]));
}

function evento(tipo: string, extras: Record<string, unknown> = {}): EventoLedger {
  return { tipo, ts: '2026-11-10T12:00:00.000Z', thread: 'ork-a', eventId: `uid-${tipo}`, ...extras };
}

function numeroOtlp(valor: OtlpAnyValue | undefined): number | null {
  if (!valor) return null;
  if ('intValue' in valor) return Number(valor.intValue);
  if ('doubleValue' in valor) return valor.doubleValue;
  return null;
}

function textoOtlp(valor: OtlpAnyValue | undefined): string | null {
  return valor && 'stringValue' in valor ? valor.stringValue : null;
}

function allowlistDeRecursoDoModelo(arquivo: string): Set<string> {
  const raiz = path.resolve(__dirname, '../../..');
  const linhas = fs.readFileSync(path.join(raiz, 'templates/telemetria', arquivo), 'utf8').split('\n');
  const inicio = linhas.findIndex((linha) => linha.trim() === 'transform/sanitize:');
  const fim = linhas.findIndex((linha, indice) => indice > inicio && linha.trim() === 'filter/dora:');
  const comando = linhas.slice(inicio, fim).find((linha) => linha.includes('keep_keys(resource.attributes'));
  assert.ok(comando, `${arquivo}: allowlist de recurso ausente`);
  const abre = comando.indexOf('['), fecha = comando.lastIndexOf(']');
  return new Set(JSON.parse(comando.slice(abre, fecha + 1)) as string[]);
}

function allowlistDeLogDoModelo(arquivo: string): Set<string> {
  const raiz = path.resolve(__dirname, '../../..');
  const linhas = fs.readFileSync(path.join(raiz, 'templates/telemetria', arquivo), 'utf8').split('\n');
  const comando = linhas.find((linha) => linha.includes('keep_keys(log.attributes'));
  assert.ok(comando, `${arquivo}: allowlist de log ausente`);
  const abre = comando.indexOf('['), fecha = comando.lastIndexOf(']');
  return new Set(JSON.parse(comando.slice(abre, fecha + 1)) as string[]);
}

test('RM109 C7: normaliza origins reservados e usa a raiz de estado numa worktree ligada', async (t) => {
  await t.test('RM7: confere a identidade estável do repositório', () => {
    const origens = [
      'https://conta:credencial@EXAMPLE.com:443/grupo/repositorio.git/',
      'ssh://git@example.com:22/grupo/repositorio.git',
      'git@example.com:grupo/repositorio.git',
    ];
    assert.deepEqual(origens.map(normalizarOrigemDoRepositorio), [
      'example.com/grupo/repositorio', 'example.com/grupo/repositorio', 'example.com/grupo/repositorio',
    ]);
    assert.equal(new Set(origens.map((origem) => hashDoRepositorio('/nao-consultada', () => origem))).size, 1);
    const origensDistintas = [
      'https://example.com:8443/grupo/repositorio.git',
      'https://example.com:9443/grupo/repositorio.git',
      'ssh://git@example.com:2222/grupo/repositorio.git',
    ];
    assert.deepEqual(origensDistintas.map(normalizarOrigemDoRepositorio), [
      'example.com:8443/grupo/repositorio',
      'example.com:9443/grupo/repositorio',
      'example.com:2222/grupo/repositorio',
    ]);
    assert.equal(new Set(origensDistintas.map((origem) =>
      hashDoRepositorio('/nao-consultada', () => origem))).size, origensDistintas.length);

    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm109-worktree-'));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const principal = path.join(base, 'principal'), worktree = path.join(base, 'worktree');
    const registro = path.join(principal, '.git', 'worktrees', 'thread');
    fs.mkdirSync(registro, { recursive: true });
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(registro, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${registro}\n`);
    const fallback = hashDoRepositorio(principal, () => null);
    assert.equal(fallback, hashDoRepositorio(worktree, () => null));
    assert.match(fallback, /^[0-9a-f]{16}$/);
    const origensLocais = [path.join(base, 'repositorio.git'),
      pathToFileURL(path.join(base, 'repositorio.git')).href, '../repositorio.git'];
    assert.deepEqual(origensLocais.map(normalizarOrigemDoRepositorio), [null, null, null]);
    assert.equal(origensLocais.every((origem) => hashDoRepositorio(principal, () => origem) === fallback), true);
  });
});

test('RM109 C8: maturidade e fluxo levam o hash ao atributo e ao UID', async (t) => {
  await t.test('RM8: confere atributo e UID dos dois registros', () => {
    const janela = { desde: '2026-11-01T00:00:00.000Z', ate: '2026-11-02T00:00:00.000Z' };
    const origens = ['https://example.com/grupo/repositorio-a.git',
      'https://example.com/grupo/repositorio-b.git'];
    const contextos = origens.map((origem) => ({ ...contexto,
      repositoryHash: hashDoRepositorio('/nao-consultada', () => origem) }));
    assert.notEqual(contextos[0].repositoryHash, contextos[1].repositoryHash);
    const maturidade = mapearResultadoDaMaturidade(calcularMaturidade([], janela), contextos[0]);
    const fluxo = mapearResultadoDoFluxo(derivarFluxoDoItem({ item: 'RM-109',
      janela: { inicio: janela.desde, fim: janela.ate }, fontes: [] }), contextos[0]);
    for (const registro of [...maturidade, fluxo]) {
      const atributos = attrs(registro);
      assert.deepEqual(atributos[C.atributos.repositoryHash], { stringValue: contextos[0].repositoryHash });
      assert.equal(textoOtlp(atributos[C.atributos.uid])?.includes(contextos[0].repositoryHash), true);
    }
    const outraMaturidade = mapearResultadoDaMaturidade(calcularMaturidade([], janela), contextos[1]);
    const outroFluxo = mapearResultadoDoFluxo(derivarFluxoDoItem({ item: 'RM-109',
      janela: { inicio: janela.desde, fim: janela.ate }, fontes: [] }), contextos[1]);
    const uids = (registros: Array<typeof fluxo>) => registros.map((registro) =>
      textoOtlp(attrs(registro)[C.atributos.uid]));
    assert.notDeepEqual(uids(maturidade), uids(outraMaturidade));
    assert.notDeepEqual(uids([fluxo]), uids([outroFluxo]));
    for (const arquivo of ['collector-loki.yaml', 'collector-otlp.yaml']) {
      assert.equal(allowlistDeLogDoModelo(arquivo).has(C.atributos.repositoryHash), true, arquivo);
    }
    assert.equal(origens.every((origem) => origem.includes('example.com')), true);
    assert.equal(JSON.stringify([...maturidade, fluxo, ...outraMaturidade, outroFluxo])
      .includes('example.com'), false);
  });
});

test('fato analítico preserva UID e pseudônimo com atributos oficiais de CI e VCS', () => {
  const registro = mapearEventoDoLedger(evento('verify_run', { commit: 'abc', veredito: 'verdade sustentada', parcial: false,
    receiptPolicyVersion: 'v1', recibo: { contrato: 'ork.recibo-prova/v1', head: 'abc' } }), contexto).registro!;
  const a = attrs(registro);
  assert.deepEqual(a[C.atributos.uid], { stringValue: 'uid-verify_run' });
  assert.deepEqual(a[C.atributos.userHash], { stringValue: 'hash-estavel' });
  assert.deepEqual(a['cicd.pipeline.result'], { stringValue: 'verdade sustentada' });
  assert.deepEqual(a['vcs.ref.head.revision'], { stringValue: 'abc' });
});

test('time entra somente pelo recurso da política e payload não o sobrescreve', () => {
  const registro = mapearEventoDoLedger(evento('ship_done', {
    'service.namespace': 'time-forjado', 'user.hash': 'pessoa-forjada', pushVerificado: true }), contexto).registro!;
  const payload = montarExportLogsServiceRequest([registro], contexto);
  const recurso = Object.fromEntries(payload.resourceLogs[0].resource.attributes.map((item) => [item.key, item.value]));
  assert.deepEqual(recurso[C.atributos.serviceNamespace], { stringValue: 'time-da-politica' });
  assert.deepEqual(attrs(registro)[C.atributos.userHash], { stringValue: 'hash-estavel' });
  assert.equal(JSON.stringify(payload).includes('time-forjado'), false);
  assert.equal(JSON.stringify(payload).includes('pessoa-forjada'), false);
});

test('ausência de time é lacuna explícita sem identidade paralela', () => {
  const semTime = { ...contexto, serviceNamespace: undefined };
  const registro = mapearEventoDoLedger(evento('thread_created', { modo: '#Auto' }), semTime).registro!;
  const payload = montarExportLogsServiceRequest([registro], semTime);
  const recurso = Object.fromEntries(payload.resourceLogs[0].resource.attributes.map((item) => [item.key, item.value]));
  assert.deepEqual(recurso[C.atributos.serviceNamespace], { stringValue: C.valores.teamSourceMissing });
  const serializado = JSON.stringify(payload);
  assert.equal(serializado.includes('orkastery.maestro.id'), false);
  assert.equal(serializado.includes('orkastery.team.id'), false);
  assert.equal(serializado.includes('orkastery.team.id'), false);
});

test('rodada usa o atributo oficial de pipeline sem copiar correções livres', () => {
  const registro = mapearEventoDoLedger(evento('go_fix_opened', { rodada: 1,
    correcoes: [{ id: 'B1', detalhe: 'não exportar' }] }), contexto).registro!;
  assert.deepEqual(attrs(registro)['cicd.pipeline.run.id'], { stringValue: '1' });
  assert.equal(JSON.stringify(registro).includes('não exportar'), false);
  assert.equal(JSON.stringify(registro).includes('B1'), false);
});

test('A2 projeta o resultado calculado de cada indicador e janela no schema OTLP', () => {
  const janela = { desde: '2026-11-01T00:00:00.000Z', ate: '2026-12-01T00:00:00.000Z' };
  const fatos: EventoAnalitico[] = [
    { tipo: 'thread_created', ts: '2026-11-10T12:00:00.000Z', thread: 'ork-a',
      eventId: 'thread-a', modo: '#Auto' },
    { tipo: 'autonomous_decision', ts: '2026-11-10T12:01:00.000Z', thread: 'ork-a', fase: 'GO',
      eventId: 'decision-a', pedido: { id: 'd1' }, quemDecidiu: 'sessão', evidencia: 'medição', razao: 'critério' },
  ];
  const resultado = calcularMaturidade(fatos, janela);
  const registros = mapearResultadoDaMaturidade(resultado, contexto);
  const chavesEmitidas = new Set(registros.flatMap((registro) => registro.attributes.map((atributo) => atributo.key)));
  assert.deepEqual(chavesEmitidas, new Set([C.atributos.uid, C.atributos.userHash,
    C.atributos.repositoryHash, C.atributos.threadId,
    'orkastery.phase.name',
    ...Object.values(C.atributosResultado)]));
  assert.equal(new Set(registros.map((registro) => textoOtlp(attrs(registro)[C.atributosResultado.indicadorId])))
    .size, resultado.indicadores.length);
  for (const indicador of resultado.indicadores) {
    const doIndicador = registros.filter((registro) => {
      const valor = attrs(registro)[C.atributosResultado.indicadorId];
      return textoOtlp(valor) === indicador.id;
    });
    assert.equal(doIndicador.length > 0, true, indicador.id);
    for (const registro of doIndicador) {
      const a = attrs(registro);
      assert.equal(registro.eventName, C.eventos.resultado);
      assert.deepEqual(a[C.atributos.userHash], { stringValue: contexto.pseudonimo });
      assert.deepEqual(a[C.atributosResultado.formulaId], { stringValue: indicador.id });
      assert.deepEqual(a[C.atributosResultado.formulaVersao], { stringValue: indicador.versao });
      assert.deepEqual(a[C.atributosResultado.janelaInicio], { stringValue: janela.desde });
      assert.deepEqual(a[C.atributosResultado.janelaFim], { stringValue: janela.ate });
      assert.equal(numeroOtlp(a[C.atributosResultado.numerador])! >= 0, true);
      assert.equal(numeroOtlp(a[C.atributosResultado.denominador])! >= 0, true);
      assert.equal(numeroOtlp(a[C.atributosResultado.coberturaConfirmados]), indicador.cobertura.confirmados);
      assert.equal(numeroOtlp(a[C.atributosResultado.coberturaTotal]), indicador.cobertura.total);
      assert.equal(numeroOtlp(a[C.atributosResultado.lacunas]),
        Object.values(indicador.id === 'agent.decisions_questions_reversals'
          ? indicador.agrupamentos[0].lacunas : indicador.lacunas)
          .reduce((total, quantidade) => total + quantidade, 0));
      if (indicador.id === 'agent.decisions_questions_reversals') {
        assert.deepEqual(a[C.atributos.threadId], { stringValue: 'ork-a' });
        assert.deepEqual(a['orkastery.phase.name'], { stringValue: 'GO' });
      } else {
        assert.equal(a[C.atributos.threadId], undefined);
        assert.equal(a['orkastery.phase.name'], undefined);
      }
    }
  }
  const payload = montarExportLogsServiceRequest(registros, contexto);
  const recurso = Object.fromEntries(payload.resourceLogs[0].resource.attributes.map((item) => [item.key, item.value]));
  assert.deepEqual(recurso[C.atributos.serviceNamespace], { stringValue: contexto.serviceNamespace });
});

test('B5 remove os treze nomes públicos não autorizados da projeção e dos modelos', () => {
  const nomes = [
    ['team', 'source', 'state'], ['receipt', 'contract'], ['receipt', 'verdict'], ['receipt', 'partial'],
    ['receipt', 'head'], ['receipt', 'policy', 'version'], ['push', 'verified'], ['go_fix', 'round'],
    ['finding', 'id'], ['decision', 'reverts'], ['policy', 'name'], ['policy', 'reason'], ['policy', 'writer'],
  ].map((partes) => `orkastery.${partes.join('.')}`);
  const registros = [
    mapearEventoDoLedger(evento('verify_run', { veredito: 'verdade sustentada', parcial: false,
      receiptPolicyVersion: 'v1', recibo: { contrato: 'ork.recibo-prova/v1', head: 'abc' } }), contexto).registro!,
    mapearEventoDoLedger(evento('go_fix_opened', { rodada: 1, correcoes: [{ id: 'B1' }] }), contexto).registro!,
    mapearEventoDoLedger(evento('ship_unscanned_authorized', { por: 'dono', categorias: ['sast'], sha: 'abc' }), contexto).registro!,
  ];
  const raiz = path.resolve(__dirname, '../../..');
  const superficie = [JSON.stringify(C), JSON.stringify(montarExportLogsServiceRequest(registros, contexto)),
    fs.readFileSync(path.join(raiz, 'templates/telemetria/collector-loki.yaml'), 'utf8'),
    fs.readFileSync(path.join(raiz, 'templates/telemetria/collector-otlp.yaml'), 'utf8')].join('\n');
  for (const nome of nomes) assert.equal(superficie.includes(nome), false, nome);
});

for (const arquivo of ['collector-loki.yaml', 'collector-otlp.yaml']) {
  test(`B3 ${arquivo} preserva o time da política ponta a ponta`, () => {
    const registro = mapearEventoDoLedger(evento('ship_done', {
      'service.namespace': 'time-forjado', 'user.hash': 'pessoa-forjada', pushVerificado: true }), contexto).registro!;
    const payload = montarExportLogsServiceRequest([registro], contexto);
    const permitidos = allowlistDeRecursoDoModelo(arquivo);
    const recursoDepoisDoCollector = Object.fromEntries(payload.resourceLogs[0].resource.attributes
      .filter((item) => permitidos.has(item.key)).map((item) => [item.key, item.value]));
    assert.deepEqual(recursoDepoisDoCollector[C.atributos.serviceNamespace], { stringValue: 'time-da-politica' });
    assert.equal(JSON.stringify(recursoDepoisDoCollector).includes('time-forjado'), false);
    assert.equal(JSON.stringify(payload).includes('pessoa-forjada'), false);
  });
}
