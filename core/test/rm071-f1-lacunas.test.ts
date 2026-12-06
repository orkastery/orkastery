import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { derivarFluxoDoItem, REGRAS_DE_MOTIVO, REGRAS_DE_TIPO_CANONICO } from '../src/fluxo-do-item';
import { DESCRICAO_DO_MOTIVO } from '../src/gates';
import { TIPOS_DE_EVENTO } from '../src/ledger';
import { EventoLedger } from '../src/types';

const FIXTURE = path.resolve(__dirname, '../../test/fixtures/rm071-f1.jsonl');
const JANELA = { inicio: '2026-11-23T09:00:00.000Z', fim: '2026-11-23T16:00:00.000Z' };

function fixture(): EventoLedger[] {
  return fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean).map((linha, indice) => {
    try { return JSON.parse(linha) as EventoLedger; }
    catch { return { ts: '', thread: '', tipo: 'ledger_corrupted', linha: indice + 1, conteudo: linha }; }
  });
}

function derivar(eventos = fixture()) {
  return derivarFluxoDoItem({ item: 'RM-FIXTURE', janela: JANELA,
    fontes: [{ thread: 'ork-fixture-a', eventos }] });
}

test('RM-071 F1: o catálogo de gates e o catálogo canônico têm destino total', () => {
  assert.deepEqual(Object.keys(REGRAS_DE_MOTIVO).sort(), Object.keys(DESCRICAO_DO_MOTIVO).sort());
  assert.deepEqual(Object.keys(REGRAS_DE_TIPO_CANONICO).sort(), Object.values(TIPOS_DE_EVENTO).sort());
});

test('RM-071 F1: a fixture deriva pares reais sem converter lacuna em duração zero', () => {
  const resultado = derivar();
  assert.equal(resultado.intervalos.some((x) => x.motivo === 'dono'), true);
  assert.equal(resultado.intervalos.some((x) => x.motivo === 'vaga pesada'), true);
  assert.equal(resultado.fatosSemIntervalo.some((x) => x.motivo === 'vaga pesada'), true);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'vaga_pesada_baseline_sem_fonte'), true);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'ci_transicao_incompleta'), true);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'maquina_historico_incompleto'), true);
  assert.equal(resultado.cobertura.porMotivo.CI.estado, 'desconhecida');
  assert.equal(resultado.cobertura.porMotivo['máquina fora'].estado, 'desconhecida');
});

test('RM-071 F1: uma espera consolidada é a unidade da cota e cada trecho sem prova é lacuna', () => {
  const resultado = derivar();
  assert.equal(resultado.cobertura.porMotivo.cota.estado, 'calculada');
  assert.equal(resultado.cobertura.porMotivo.cota.usados! < resultado.cobertura.porMotivo.cota.elegiveis!, true);
  assert.equal(resultado.lacunas.filter((x) => x.codigo === 'cota_pos_limite_sem_prova').length >= 1, true);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'duplicata_cota_consolidada'), true);
  const provaPosterior = resultado.intervalos.find((x) => x.eventId === 'quota-a');
  assert.equal(provaPosterior?.fim, '2026-11-23T10:40:00.000Z');
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'cota_pos_limite_sem_prova' &&
    x.inicio === '2026-11-23T10:40:00.000Z'), true);
});

test('RM-071 F1: sem-horário não transforma esgotadoAte em limite', () => {
  const resultado = derivar();
  const intervalo = resultado.intervalos.find((x) => x.eventId === 'quota-sem-horario');
  assert.equal(intervalo?.inicio, '2026-11-23T11:00:00.000Z');
  assert.equal(intervalo?.fim, '2026-11-23T11:20:00.000Z');
});

test('RM-071 F1: limites persistidos, anteriores e estimados preservam a prova declarada', () => {
  const resultado = derivar();
  assert.equal(resultado.intervalos.find((x) => x.eventId === 'quota-reset')?.fim,
    '2026-11-23T09:30:00.000Z');
  assert.equal(resultado.intervalos.some((x) => x.eventId === 'quota-limite-anterior'), false);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'cota_pos_limite_sem_prova' &&
    x.inicio === '2026-11-23T09:45:00.000Z'), true);
  assert.equal(resultado.intervalos.find((x) => x.eventId === 'quota-estimada')?.fim,
    '2026-11-23T10:19:00.000Z');
});

test('RM-071 F1: esperouAte final substitui o limite inicial da fila', () => {
  const resultado = derivar();
  const intervalo = resultado.intervalos.find((x) => x.eventId === 'queue-open');
  assert.equal(intervalo?.inicio, '2026-11-23T12:00:00.000Z');
  assert.equal(intervalo?.fim, '2026-11-23T12:20:00.000Z');
  assert.equal(resultado.exclusoes.some((x) => x.tipoOriginal === 'retry_attempt' &&
    x.codigo === 'evento_canonico_sem_semantica_de_espera'), true);
});

test('RM-071 F1: ensaio, duplicata legada e tipo fora do catálogo recebem exclusão explícita', () => {
  const resultado = derivar();
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'ensaio_sem_efeito_operacional'), true);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'duplicata_legada_consolidada'), true);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'tipo_fora_catalogo_sem_contrato_de_espera'), true);
  assert.equal(resultado.lacunas.filter((x) => x.codigo === 'motivo_nao_ratificado').length >= 4, true);
  assert.equal(resultado.lacunas.some((x) => x.id.includes('reason-null') &&
    x.codigo === 'motivo_nao_ratificado'), true);
  assert.equal(resultado.lacunas.some((x) => x.id.includes('reason-outside') &&
    x.codigo === 'motivo_nao_ratificado'), true);
  assert.equal(resultado.lacunas.filter((x) => x.id.includes('legacy-no-position') &&
    x.codigo === 'motivo_nao_ratificado').length, 2);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'duplicata_gate_consolidada' &&
    x.tipoOriginal === 'ship_blocked'), true);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'gate_de_qualidade_politica_ou_protocolo' &&
    x.tipoOriginal === 'ship_blocked'), true);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'duplicata_cota_consolidada' &&
    x.tipoOriginal === 'gate_blocked'), true);
});

test('RM-071 F1: resultado do executor é fato correlacionado e não uma nova espera', () => {
  const eventos = fixture();
  eventos.push({ ts: '2026-11-23T15:00:00.000Z', thread: 'ork-fixture-a', tipo: 'phase_result',
    pedidoEventId: 'pedido-fixture', pedidoConducao: { executor: { tipo: 'nucleo' } } });
  const resultado = derivar(eventos);
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'resultado_de_pedido_correlacionado'), true);
  assert.equal(resultado.lacunas.some((x) => x.tipoOriginal === 'phase_result'), false);
});

test('RM-071 F1: fecho de dono correlacionado pela sessão é consumido em ordem temporal', () => {
  const resultado = derivar();
  assert.equal(resultado.exclusoes.some((x) => x.codigo === 'fecho_dono_consumido' &&
    x.tipoOriginal === 'sessao_destravada'), true);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'fecho_dono_sem_abertura' &&
    x.id.includes('session-close')), false);
  assert.equal(resultado.lacunas.some((x) => x.codigo === 'fecho_dono_sem_abertura' &&
    x.id.includes('session-orphan')), true);
});

test('RM-071 F1: lacuna sem motivo participa somente da cobertura total', () => {
  const resultado = derivar();
  assert.equal(resultado.cobertura.lacunasSemMotivo > 0, true);
  const elegiveisPorMotivo = ['dono', 'cota', 'vaga pesada']
    .reduce((soma, motivo) => soma + Number(resultado.cobertura.porMotivo[motivo as 'dono'].elegiveis), 0);
  assert.equal(resultado.cobertura.total.elegiveis,
    elegiveisPorMotivo + resultado.cobertura.lacunasSemMotivo);
});

test('RM-071 F1: linha ilegível vira lacuna global sem copiar conteúdo ou campos operacionais', () => {
  const serializado = JSON.stringify(derivar());
  assert.equal(serializado.includes('ledger_corrompido_sem_classificacao'), true);
  for (const proibido of ['isso-nao-e-json', 'segredo-maquina', 'segredo-diretorio', 'segredo-perfil', 'segredo-conta',
    'texto-privado-nao-publicar']) {
    assert.equal(serializado.includes(proibido), false, proibido);
  }
});

test('RM-071 F1: fato exatamente no fim da janela fica fora da saída inteira', () => {
  const evento: EventoLedger = { ts: JANELA.fim, thread: 'ork-fixture-a', tipo: 'gate_blocked',
    eventId: 'no-fim', motivo: 'lease.busy' };
  const resultado = derivar([evento]);
  assert.equal(resultado.intervalos.length, 0);
  assert.equal(resultado.exclusoes.length, 0);
  assert.deepEqual(resultado.lacunas.map((x) => x.codigo),
    ['cobertura_denominador_desconhecido', 'cobertura_denominador_desconhecido']);
  assert.equal(resultado.cobertura.total.estado, 'sem_fatos_elegiveis');
});

test('RM-071 F1: a ordem de leitura não altera o resultado', () => {
  const eventos = fixture();
  assert.deepEqual(derivar(eventos), derivar([...eventos].reverse()));
});
