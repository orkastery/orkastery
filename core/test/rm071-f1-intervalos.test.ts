import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { IntervaloConfirmado, JanelaDoFluxo, MotivoDeEspera, segmentarIntervalos } from '../src/fluxo-do-item';

const JANELA: JanelaDoFluxo = { inicio: '2026-11-23T10:00:00.000Z', fim: '2026-11-23T11:00:00.000Z' };

function intervalo(id: string, motivo: MotivoDeEspera, inicio: string, fim: string,
  eventId = id, abertura = inicio): IntervaloConfirmado {
  return { id, unidade: id, thread: 'ork-fixture', motivo, abertura, inicio, fim, fonte: 'fixture', eventId };
}

test('RM-071 F1: a janela semiaberta recorta os intervalos e não inclui o limite final', () => {
  const segmentos = segmentarIntervalos([
    intervalo('cruza', 'dono', '2026-11-23T09:30:00.000Z', '2026-11-23T11:30:00.000Z'),
    intervalo('no-fim', 'cota', JANELA.fim, '2026-11-23T11:10:00.000Z'),
  ], JANELA);
  assert.deepEqual(segmentos, [{ inicio: JANELA.inicio, fim: JANELA.fim, duracaoMs: 3_600_000,
    motivoPrimario: 'dono', intervaloPrimario: 'cruza', motivos: [], intervalos: ['cruza'] }]);
});

test('RM-071 F1: a união segmenta a sobreposição uma vez e aplica a prioridade fechada', () => {
  const intervalos = [
    intervalo('dono', 'dono', '2026-11-23T09:50:00.000Z', '2026-11-23T10:20:00.000Z'),
    intervalo('cota', 'cota', '2026-11-23T10:10:00.000Z', '2026-11-23T10:40:00.000Z'),
    intervalo('vaga', 'vaga pesada', '2026-11-23T10:10:00.000Z', '2026-11-23T10:30:00.000Z'),
    intervalo('ci', 'CI', '2026-11-23T10:50:00.000Z', '2026-11-23T11:00:00.000Z'),
    intervalo('maquina', 'máquina fora', '2026-11-23T10:50:00.000Z', '2026-11-23T11:10:00.000Z'),
  ];
  const segmentos = segmentarIntervalos(intervalos, JANELA);
  assert.equal(segmentos.reduce((soma, s) => soma + s.duracaoMs, 0), 3_000_000);
  assert.equal(segmentos.find((s) => s.inicio === '2026-11-23T10:10:00.000Z')?.motivoPrimario, 'dono');
  assert.equal(segmentos.find((s) => s.inicio === '2026-11-23T10:20:00.000Z')?.motivoPrimario, 'cota');
  assert.equal(segmentos.find((s) => s.inicio === '2026-11-23T10:50:00.000Z')?.motivoPrimario, 'CI');
  assert.deepEqual(segmentos.find((s) => s.inicio === '2026-11-23T10:10:00.000Z')?.motivos,
    ['cota', 'vaga pesada']);
});

test('RM-071 F1: a ordem fechada decide apenas aberturas no mesmo instante', () => {
  const segmentos = segmentarIntervalos([
    intervalo('cota', 'cota', JANELA.inicio, '2026-11-23T10:30:00.000Z'),
    intervalo('dono', 'dono', JANELA.inicio, '2026-11-23T10:30:00.000Z'),
  ], JANELA);
  assert.equal(segmentos[0].motivoPrimario, 'dono');
  assert.deepEqual(segmentos[0].motivos, ['cota']);
});

test('RM-071 F1: o primário usa a abertura real ao dividir a mesma espera em janelas', () => {
  const janelaLonga = { inicio: '2026-11-23T09:00:00.000Z', fim: '2026-11-23T11:00:00.000Z' };
  const primeira = { inicio: janelaLonga.inicio, fim: '2026-11-23T10:00:00.000Z' };
  const segunda = { inicio: primeira.fim, fim: janelaLonga.fim };
  const aberturaCota = '2026-11-23T09:00:00.000Z';
  const aberturaDono = '2026-11-23T09:30:00.000Z';
  const longos = [
    intervalo('cota', 'cota', aberturaCota, '2026-11-23T10:50:00.000Z'),
    intervalo('dono', 'dono', aberturaDono, '2026-11-23T10:40:00.000Z'),
  ];
  const recortados = (janela: JanelaDoFluxo) => [
    intervalo('cota', 'cota', janela.inicio, '2026-11-23T10:50:00.000Z', 'cota', aberturaCota),
    intervalo('dono', 'dono', janela.inicio > aberturaDono ? janela.inicio : aberturaDono,
      '2026-11-23T10:40:00.000Z', 'dono', aberturaDono),
  ];
  const total = (segmentos: ReturnType<typeof segmentarIntervalos>, motivo: MotivoDeEspera) =>
    segmentos.filter((segmento) => segmento.motivoPrimario === motivo)
      .reduce((soma, segmento) => soma + segmento.duracaoMs, 0);
  const longa = segmentarIntervalos(longos, janelaLonga);
  const partidas = [...segmentarIntervalos(recortados(primeira), primeira),
    ...segmentarIntervalos(recortados(segunda), segunda)];
  assert.equal(total(longa, 'cota'), total(partidas, 'cota'));
  assert.equal(total(longa, 'dono'), total(partidas, 'dono'));
});

test('RM-071 F1: a chave estável decide o empate e a permutação preserva a saída', () => {
  const a = intervalo('intervalo-z', 'cota', '2026-11-23T10:00:00.000Z', '2026-11-23T10:20:00.000Z', 'evento-b');
  const b = intervalo('intervalo-a', 'cota', '2026-11-23T10:00:00.000Z', '2026-11-23T10:20:00.000Z', 'evento-a');
  const primeira = segmentarIntervalos([a, b], JANELA);
  const segunda = segmentarIntervalos([b, a], JANELA);
  assert.deepEqual(primeira, segunda);
  assert.equal(primeira[0].intervaloPrimario, 'intervalo-a');
});
