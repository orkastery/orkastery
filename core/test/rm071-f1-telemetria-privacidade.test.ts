import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { derivarFluxoDoItem, ResultadoDoFluxo } from '../src/fluxo-do-item';
import { mapearResultadoDoFluxo, montarExportLogsServiceRequest, OtlpAnyValue } from '../src/telemetria';
import { CONTRATO_SDLC_ANALYTICS as C } from '../src/telemetria-maturidade-registro';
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
