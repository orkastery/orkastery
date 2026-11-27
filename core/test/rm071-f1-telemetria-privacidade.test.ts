import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { ConsultaDoFluxo, derivarFluxoDoItem, ResultadoDoFluxo } from '../src/fluxo-do-item';
import { mapearResultadoDoFluxo, montarExportLogsServiceRequest, OtlpAnyValue } from '../src/telemetria';
import { comandoTelemetria, janelaDaUltimaSemanaEncerrada } from '../src/telemetria-cli';
import { exportarRegistros } from '../src/telemetria-exportador';
import { CONTRATO_SDLC_ANALYTICS as C } from '../src/telemetria-maturidade-registro';
import { FUSO_DE_BRASILIA } from '../src/horario';
import { EventoLedger } from '../src/types';

const contexto = {
  serviceVersion: 'teste', instrumentacaoVersion: 'teste', pseudonimo: 'hash-estavel',
  serviceNamespace: 'namespace-da-politica', redigir: (texto: string) => ({ ok: true, texto }),
  observadoEmNano: () => 1n,
};

function attrs(registro: { attributes: Array<{ key: string; value: OtlpAnyValue }> }): Record<string, OtlpAnyValue> {
  return Object.fromEntries(registro.attributes.map((atributo) => [atributo.key, atributo.value]));
}

function inteiro(valor: OtlpAnyValue | undefined): number | null {
  return valor && 'intValue' in valor ? Number(valor.intValue) : null;
}

function resultadoComSentinela(): ResultadoDoFluxo {
  const eventos: EventoLedger[] = [
    { tipo: 'gate_blocked', ts: '2026-11-23T10:00:00.000Z', thread: 'ork-fluxo', eventId: 'cota-abre',
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: 'nao-publicar-maquina',
      conta: 'nao-publicar-conta', cwd: 'nao-publicar-diretorio' },
    { tipo: 'phase_dispatch', ts: '2026-11-23T10:30:00.000Z', thread: 'ork-fluxo',
      eventId: 'cota-fecha', fase: 'CHECK' },
  ];
  const derivado = derivarFluxoDoItem({
    item: 'RM-FLUXO',
    janela: { inicio: '2026-11-23T09:00:00.000Z', fim: '2026-11-23T12:00:00.000Z' },
    fontes: [{ thread: 'ork-fluxo', eventos }],
  });
  return Object.assign({ ...derivado, totalMs: 987_654_321 }, {
    maquina: 'nao-publicar-maquina', conta: 'nao-publicar-conta', cwd: 'nao-publicar-diretorio',
  });
}

test('RM-071 F1: a projeção preserva o total sentinela sem recalcular segmentos', () => {
  const resultado = resultadoComSentinela();
  const registro = mapearResultadoDoFluxo(resultado, contexto);
  const atributos = attrs(registro);
  assert.equal(resultado.segmentos.reduce((soma, segmento) => soma + segmento.duracaoMs, 0) === resultado.totalMs, false);
  assert.equal(inteiro(atributos[C.atributosFluxo.totalMs]), resultado.totalMs);
  assert.equal(registro.eventName, C.eventos.resultado);
  assert.deepEqual(atributos[C.atributosFluxo.item], { stringValue: resultado.item });
  assert.deepEqual(atributos[C.atributos.userHash], { stringValue: contexto.pseudonimo });
});

test('RM-071 F1: a projeção usa allowlist e não publica campos operacionais', () => {
  const resultado = resultadoComSentinela();
  const registro = mapearResultadoDoFluxo(resultado, contexto);
  const chaves = new Set<string>(registro.attributes.map((atributo) => atributo.key));
  assert.deepEqual(chaves, new Set([C.atributos.uid, C.atributos.userHash, ...Object.values(C.atributosFluxo)]));
  assert.equal(registro.attributes.some((atributo) => atributo.key === C.atributos.threadId), false);
  const payload = montarExportLogsServiceRequest([registro], contexto);
  const serializado = JSON.stringify(payload);
  for (const proibido of ['nao-publicar-maquina', 'nao-publicar-conta', 'nao-publicar-diretorio', 'ork-fluxo']) {
    assert.equal(serializado.includes(proibido), false, proibido);
  }
});

test('RM-071 F1: o contrato mantém atributos de resultado e separa atributos de fluxo', () => {
  assert.deepEqual(C.atributosResultado, {
    indicadorId: 'orkastery.sdlc.analytics.indicator.id',
    indicadorVersao: 'orkastery.sdlc.analytics.indicator.version',
    formulaId: 'orkastery.sdlc.analytics.formula.id',
    formulaVersao: 'orkastery.sdlc.analytics.formula.version',
    formulaOperador: 'orkastery.sdlc.analytics.formula.operator',
    serieId: 'orkastery.sdlc.analytics.series.id',
    serieBucket: 'orkastery.sdlc.analytics.series.bucket',
    janelaInicio: 'orkastery.sdlc.analytics.window.start',
    janelaFim: 'orkastery.sdlc.analytics.window.end',
    numerador: 'orkastery.sdlc.analytics.result.numerator',
    denominador: 'orkastery.sdlc.analytics.result.denominator',
    coberturaConfirmados: 'orkastery.sdlc.analytics.result.coverage.confirmed',
    coberturaTotal: 'orkastery.sdlc.analytics.result.coverage.total',
    coberturaRazao: 'orkastery.sdlc.analytics.result.coverage.ratio',
    lacunas: 'orkastery.sdlc.analytics.result.gaps',
  });
  assert.equal(new Set(Object.values(C.atributosFluxo)).size, Object.keys(C.atributosFluxo).length);
  assert.equal(Object.values(C.atributosFluxo).some((atributo) =>
    (Object.values(C.atributosResultado) as readonly string[]).includes(atributo)), false);
});

test('RM-071 F1: dois envios na mesma semana usam a última semana encerrada e preservam UID e valores', async () => {
  const agora = Date.parse('2026-11-27T15:00:00.000Z');
  const janela = janelaDaUltimaSemanaEncerrada(agora, FUSO_DE_BRASILIA);
  assert.deepEqual(janela,
    { inicio: '2026-11-16T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' });
  const consultas: typeof janela[] = [], enviados: ReturnType<typeof mapearResultadoDoFluxo>[][] = [];
  const resultado = resultadoComSentinela();
  const dependencias = {
    resolverAtivacao: () => ({ ligada: true, origem: 'builder' as const,
      motivo: 'ativada', pseudonimo: contexto.pseudonimo }),
    fontes: () => [],
    contexto: () => contexto,
    agoraMs: () => agora,
    consultarFluxo: (_raiz: string, opcoes?: { janela?: typeof janela }): ConsultaDoFluxo => {
      consultas.push(opcoes!.janela!);
      return { contrato: 'ork.consulta-fluxo/v1', versao: 1, janela: opcoes!.janela!,
        itens: [{ ...resultado, janela: opcoes!.janela! }], lacunasGlobais: [] };
    },
    exportarFluxo: async (opcoes: Parameters<typeof exportarRegistros>[0]) => {
      enviados.push([...opcoes.registros]);
      return exportarRegistros(opcoes);
    },
  };
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    const resposta = await comandoTelemetria({ raiz: '/projeto', subcomando: 'enviar', dryRun: true,
      json: true, escrever: () => {}, dependencias });
    assert.equal(resposta.codigo, 0);
    const fluxo = resposta.resposta.flow as { records: number; payload: ReturnType<typeof montarExportLogsServiceRequest> };
    assert.equal(fluxo.records, 1);
    assert.equal(fluxo.payload.resourceLogs[0].scopeLogs[0].logRecords.length, 1);
  }
  assert.deepEqual(consultas, [janela, janela]);
  assert.deepEqual(enviados[0][0].attributes, enviados[1][0].attributes);
  assert.equal(enviados[0][0].eventName, C.eventos.resultado);
});

test('RM-071 F1: os dois modelos aceitam o resultado sem thread e preservam atributosFluxo', () => {
  const raiz = path.resolve(__dirname, '../../..');
  for (const arquivo of ['collector-otlp.yaml', 'collector-loki.yaml']) {
    const yaml = fs.readFileSync(path.join(raiz, 'templates', 'telemetria', arquivo), 'utf8');
    assert.match(yaml,
      /log\.event_name != "orkastery\.sdlc\.analytics\.result\.v1" and log\.attributes\["orkastery\.thread\.id"\] == nil/);
    const linha = yaml.split('\n').find((item) => item.includes('keep_keys(log.attributes'))!;
    const permitidos = new Set(JSON.parse(linha.slice(linha.indexOf('['), linha.lastIndexOf(']') + 1)) as string[]);
    for (const atributo of [C.atributos.uid, C.atributos.userHash, ...Object.values(C.atributosFluxo)]) {
      assert.equal(permitidos.has(atributo), true, `${arquivo}: ${atributo}`);
    }
  }
});
