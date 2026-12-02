import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  ConsultaDoFluxo, consultarFluxoDosItens, derivarFluxoDoItem, JanelaDoFluxo, ResultadoDoFluxo,
} from '../src/fluxo-do-item';
import { mapearResultadoDoFluxo, montarExportLogsServiceRequest, OtlpAnyValue } from '../src/telemetria';
import { comandoTelemetria, janelaDaUltimaSemanaEncerrada } from '../src/telemetria-cli';
import { exportarRegistros } from '../src/telemetria-exportador';
import { CONTRATO_SDLC_ANALYTICS as C } from '../src/telemetria-maturidade-registro';
import { definirFusoDoDono, FUSO_DE_BRASILIA, fusoDoSistema } from '../src/horario';
import { EventoLedger } from '../src/types';

const contexto = {
  serviceVersion: 'teste', instrumentacaoVersion: 'teste', pseudonimo: 'hash-estavel',
  repositoryHash: '0123456789abcdef',
  serviceNamespace: 'namespace-da-politica', redigir: (texto: string) => ({ ok: true, texto }),
  observadoEmNano: () => 1n,
};

function attrs(registro: { attributes: Array<{ key: string; value: OtlpAnyValue }> }): Record<string, OtlpAnyValue> {
  return Object.fromEntries(registro.attributes.map((atributo) => [atributo.key, atributo.value]));
}

function inteiro(valor: OtlpAnyValue | undefined): number | null {
  return valor && 'intValue' in valor ? Number(valor.intValue) : null;
}

function cadeia(valor: OtlpAnyValue | undefined): string | null {
  return valor && 'stringValue' in valor ? valor.stringValue : null;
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
  assert.equal(atributos[C.atributosFluxo.ciMs], undefined);
  assert.equal(atributos[C.atributosFluxo.maquinaForaMs], undefined);
  assert.equal(cadeia(atributos[C.atributosFluxo.coberturaCiEstado]), 'desconhecida');
  assert.equal(cadeia(atributos[C.atributosFluxo.coberturaMaquinaForaEstado]), 'desconhecida');
  assert.equal(cadeia(atributos[C.atributosFluxo.coberturaMotivosDesconhecidos]),
    JSON.stringify(['CI', 'máquina fora']));
});

test('RM-071 F1: a projeção usa allowlist e não publica campos operacionais', () => {
  const resultado = resultadoComSentinela();
  const registro = mapearResultadoDoFluxo(resultado, contexto);
  const chaves = new Set<string>(registro.attributes.map((atributo) => atributo.key));
  const omitidas: readonly string[] = [C.atributosFluxo.ciMs, C.atributosFluxo.maquinaForaMs];
  const esperadas = Object.values(C.atributosFluxo).filter((atributo) => !omitidas.includes(atributo));
  assert.deepEqual(chaves, new Set([C.atributos.uid, C.atributos.userHash,
    C.atributos.repositoryHash, ...esperadas]));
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

test('RM-071 F1: dois envios na mesma semana usam a última semana encerrada e preservam UID e valores', async (t) => {
  // GO-FIX do CI: o envio lê o fuso por fusoDoDono(); sem o fuso fixo aqui, o teste herdava o fuso da máquina.
  definirFusoDoDono(FUSO_DE_BRASILIA);
  t.after(() => definirFusoDoDono(undefined));
  const agoras = [Date.parse('2026-11-24T15:00:00.000Z'), Date.parse('2026-11-27T15:00:00.000Z')];
  const janela = janelaDaUltimaSemanaEncerrada(agoras[0], FUSO_DE_BRASILIA);
  assert.deepEqual(janela,
    { inicio: '2026-11-16T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' });
  const consultas: typeof janela[] = [], enviados: ReturnType<typeof mapearResultadoDoFluxo>[][] = [];
  const resultado = resultadoComSentinela();
  const dependencias = {
    resolverAtivacao: () => ({ ligada: true, origem: 'builder' as const,
      motivo: 'ativada', pseudonimo: contexto.pseudonimo }),
    fontes: () => [],
    contexto: () => contexto,
    agoraMs: () => agoras.shift()!,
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

/** Domingo 22/11/2026 às 22:00 de Brasília: em UTC e em Tóquio já é segunda-feira 23/11, e a semana virou. */
const DOMINGO_A_NOITE = Date.parse('2026-11-23T01:00:00.000Z');

/** Troca o TZ do processo; sem valor, apaga a variável, como o processo estava sem ela. */
function trocarTzDoProcesso(tz: string | undefined): void {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
}

// GO-FIX do CI da F1: a condução roda em -03 e o CI em UTC, e só o CI viu um teste que dependia do fuso da máquina.
// Este teste troca o TZ do processo, e a claim ainda roda o arquivo com TZ=UTC e com TZ=Asia/Tokyo. Com o dono em
// Brasília, a janela do envio e a da consulta sem janela explícita, que o `ork roadmap fluxo` usa, não mudam.
test('RM-071 F1: a janela da semana segue o fuso do dono em qualquer fuso do processo', async (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-fuso-'));
  const tzDoProcesso = process.env.TZ;
  definirFusoDoDono(FUSO_DE_BRASILIA);
  t.after(() => {
    trocarTzDoProcesso(tzDoProcesso);
    definirFusoDoDono(undefined);
    fs.rmSync(raiz, { recursive: true, force: true });
  });
  const corrente = { inicio: '2026-11-16T03:00:00.000Z', fim: '2026-11-23T01:00:00.000Z' };
  const encerrada = { inicio: '2026-11-09T03:00:00.000Z', fim: '2026-11-16T03:00:00.000Z' };
  for (const tz of ['UTC', 'Asia/Tokyo', FUSO_DE_BRASILIA]) {
    trocarTzDoProcesso(tz);
    assert.equal(fusoDoSistema(), tz, 'o processo está no fuso pedido');
    assert.deepEqual(consultarFluxoDosItens(raiz, { agora: DOMINGO_A_NOITE }).janela, corrente, tz);
    const consultas: JanelaDoFluxo[] = [];
    const resposta = await comandoTelemetria({ raiz, subcomando: 'enviar', dryRun: true, json: true, escrever: () => {},
      dependencias: {
        resolverAtivacao: () => ({ ligada: true, origem: 'builder' as const,
          motivo: 'ativada', pseudonimo: contexto.pseudonimo }),
        fontes: () => [],
        contexto: () => contexto,
        agoraMs: () => DOMINGO_A_NOITE,
        consultarFluxo: (_raiz: string, opcoes?: { janela?: JanelaDoFluxo }): ConsultaDoFluxo => {
          consultas.push(opcoes!.janela!);
          return { contrato: 'ork.consulta-fluxo/v1', versao: 1, janela: opcoes!.janela!, itens: [], lacunasGlobais: [] };
        },
      } });
    assert.equal(resposta.codigo, 0, tz);
    assert.deepEqual(consultas, [encerrada], tz);
    assert.deepEqual((resposta.resposta.flow as { window: JanelaDoFluxo }).window, encerrada, tz);
  }
});

test('RM-071 F1: os dois modelos aceitam o resultado sem thread e preservam atributosFluxo', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const registro = mapearResultadoDoFluxo(resultadoComSentinela(), contexto);
  const atributos = attrs(registro);
  const payload = montarExportLogsServiceRequest([registro], contexto);
  const recurso = attrs(payload.resourceLogs[0].resource);
  const escopo = payload.resourceLogs[0].scopeLogs[0].scope;
  const rejeicoes = [
    ([C.eventos.deployment, C.eventos.incident] as readonly string[]).includes(registro.eventName),
    cadeia(recurso['service.name']) !== 'orkastery',
    escopo.name !== 'orkastery.telemetria',
    atributos[C.atributos.uid] === undefined,
    registro.eventName !== C.eventos.resultado && atributos[C.atributos.threadId] === undefined,
    (/^orkastery\.ledger\.phase_/.test(registro.eventName) ||
      registro.eventName === 'gen_ai.client.inference.operation.details') &&
      atributos['orkastery.phase.name'] === undefined,
    cadeia(atributos['orkastery.prompt.content.state']) === 'gap' &&
      atributos['orkastery.prompt.gap.reason'] === undefined,
    cadeia(atributos['orkastery.prompt.content.state']) === 'gap' &&
      atributos['gen_ai.input.messages'] !== undefined,
    registro.eventName === 'gen_ai.client.inference.operation.details' &&
      atributos['gen_ai.input.messages'] === undefined &&
      cadeia(atributos['orkastery.prompt.content.state']) !== 'gap',
  ];
  assert.deepEqual(rejeicoes, Array(rejeicoes.length).fill(false));
  for (const arquivo of ['collector-otlp.yaml', 'collector-loki.yaml']) {
    const yaml = fs.readFileSync(path.join(raiz, 'templates', 'telemetria', arquivo), 'utf8');
    const linhas = yaml.split('\n');
    const inicio = linhas.findIndex((linha) => linha.trim() === 'log_conditions:');
    const condicoes = linhas.slice(inicio + 1).filter((linha) => /^\s+- '/.test(linha))
      .slice(0, 9).map((linha) => linha.trim().slice(3, -1));
    assert.deepEqual(condicoes, [
      'log.event_name == "orkastery.sdlc.deployment.v1" or log.event_name == "orkastery.sdlc.incident.v1"',
      'resource.attributes["service.name"] != "orkastery"',
      'scope.name != "orkastery.telemetria"',
      'log.attributes["log.record.uid"] == nil',
      'log.event_name != "orkastery.sdlc.analytics.result.v1" and log.attributes["orkastery.thread.id"] == nil',
      '(IsMatch(log.event_name, "^orkastery\\\\.ledger\\\\.phase_") or log.event_name == "gen_ai.client.inference.operation.details") and log.attributes["orkastery.phase.name"] == nil',
      'log.attributes["orkastery.prompt.content.state"] == "gap" and log.attributes["orkastery.prompt.gap.reason"] == nil',
      'log.attributes["orkastery.prompt.content.state"] == "gap" and log.attributes["gen_ai.input.messages"] != nil',
      'log.event_name == "gen_ai.client.inference.operation.details" and log.attributes["gen_ai.input.messages"] == nil and log.attributes["orkastery.prompt.content.state"] != "gap"',
    ], arquivo);
    const linha = linhas.find((item) => item.includes('keep_keys(log.attributes'))!;
    const permitidos = new Set(JSON.parse(linha.slice(linha.indexOf('['), linha.lastIndexOf(']') + 1)) as string[]);
    for (const atributo of [C.atributos.uid, C.atributos.userHash, ...Object.values(C.atributosFluxo)]) {
      assert.equal(permitidos.has(atributo), true, `${arquivo}: ${atributo}`);
    }
  }
});
