import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  dadosDoResultadoDoPedido, lerComandoDeConducao, pedidosAbertosDeConducao, resultadoDoPedido,
} from '../src/pedido-conducao';
import { EventoLedger } from '../src/types';

const THREAD = 'ork-fixture';
const evento = (tipo: string, extra: Record<string, unknown> = {}, segundo = 0): EventoLedger => ({
  ts: `2026-12-05T12:00:${String(segundo).padStart(2, '0')}.000Z`, thread: THREAD, tipo, ...extra,
});

test('RMC1: aceita somente as fases automáticas exatas', () => {
  for (const fase of ['PLAN', 'GO', 'CHECK'] as const) {
    assert.deepEqual(lerComandoDeConducao(`ork phase run ${THREAD} ${fase}`, THREAD),
      { aceita: true, pedido: { forma: 'fase', fase, operacao: 'phase.run' } });
  }
});

test('RMC2: recusa SHIP e MASTER', () => {
  for (const fase of ['SHIP', 'MASTER']) assert.equal(lerComandoDeConducao(`ork phase run ${THREAD} ${fase}`, THREAD).aceita, false);
});

test('RMC3: recusa opções na forma automática', () => {
  assert.equal(lerComandoDeConducao(`ork verify ${THREAD} --esperar`, THREAD).aceita, false);
});

test('RMC4: recusa outra thread', () => {
  assert.equal(lerComandoDeConducao('ork verify ork-outra', THREAD).aceita, false);
});

test('RMC5: recusa ship genérico, merge, tag e release', () => {
  for (const comando of [`ork ship ${THREAD}`, `ork ship merge ${THREAD}`, `ork tag ${THREAD}`, `ork release ${THREAD}`]) {
    assert.equal(lerComandoDeConducao(comando, THREAD).aceita, false);
  }
});

test('RMC6: aceita verify, preparo de CI e publicação nas formas exatas', () => {
  assert.equal(lerComandoDeConducao(`ork verify ${THREAD}`, THREAD).aceita, true);
  assert.equal(lerComandoDeConducao(`ork ci prepare ${THREAD}`, THREAD).aceita, true);
  assert.equal(lerComandoDeConducao(`ork ship publicar ${THREAD}`, THREAD).aceita, true);
});

const pedido = evento('gate_blocked', { eventId: 'pedido-1', origem: 'mcp.request_conduction', motivo: 'conducao.acao-necessaria',
  comando: `ork verify ${THREAD}`, despacho: 'despacho-1', fase: 'GO', sessionId: 'sessao-1' }, 1);

test('RMC7: phase_result correlaciona pelo pedidoEventId', () => {
  const lido = pedidosAbertosDeConducao([pedido], THREAD)[0];
  const dados = dadosDoResultadoDoPedido(lido, { estado: 'executado', origem: 'conducao.batida', operacao: 'pedido.executar',
    ok: true, detalhe: 'verify verde', provaEventId: 'verify-1' });
  assert.equal(dados.pedidoEventId, 'pedido-1');
  assert.equal(dados.sessionId, 'sessao-1');
});

test('RMC8: resultado leva executor, estado, motivo, transitoriedade e prova', () => {
  const lido = pedidosAbertosDeConducao([pedido], THREAD)[0];
  const dados = dadosDoResultadoDoPedido(lido, { estado: 'falhou', origem: 'sessions.watch', operacao: 'pedido.executar',
    ok: false, motivo: 'verify.failed', detalhe: 'vermelho', provaEventId: 'verify-2' });
  assert.deepEqual(dados.pedidoConducao.resultado,
    { ok: false, transitorio: false, motivo: 'verify.failed', detalhe: 'vermelho', provaEventId: 'verify-2' });
  assert.equal(dados.pedidoConducao.executor.tipo, 'nucleo');
});

test('RMC9: pedido fica aberto até phase_result terminal do executor', () => {
  const resultado = evento('phase_result', { pedidoEventId: 'pedido-1', pedidoConducao: { executor: { tipo: 'nucleo' } } }, 2);
  assert.equal(pedidosAbertosDeConducao([pedido], THREAD).length, 1);
  assert.equal(pedidosAbertosDeConducao([pedido, resultado], THREAD).length, 0);
  assert.equal(resultadoDoPedido([pedido, resultado], 'pedido-1'), resultado);
});

test('RMC41: comandos aproximados não entram na gramática', () => {
  for (const comando of [`ork  verify ${THREAD}`, `ork ci prepare ${THREAD} extra`, `ork phase run ${THREAD} GO `,
    `ork phase run ${THREAD} GO --prompt texto`, `ork phase run ${THREAD} GO --esperar`]) {
    assert.equal(lerComandoDeConducao(comando, THREAD).aceita, false);
  }
});

test('RMC45: falha permanente preserva motivo tipado no resultado', () => {
  const lido = pedidosAbertosDeConducao([pedido], THREAD)[0];
  const dados = dadosDoResultadoDoPedido(lido, { estado: 'recusado', origem: 'conducao.batida', operacao: 'pedido.executar',
    ok: false, motivo: 'policy.violation', detalhe: 'forma proibida' });
  assert.equal(dados.pedidoConducao.estado, 'recusado');
  assert.equal(dados.pedidoConducao.resultado.motivo, 'policy.violation');
});

test('RMC51: D15 existe somente no phase_result e eventos nativos entram por provaEventId', () => {
  const lido = pedidosAbertosDeConducao([pedido], THREAD)[0];
  const dados = dadosDoResultadoDoPedido(lido, { estado: 'executado', origem: 'conducao.batida', operacao: 'pedido.executar',
    ok: true, detalhe: 'feito', provaEventId: 'evento-nativo' });
  assert.equal(dados.pedidoConducao.resultado.provaEventId, 'evento-nativo');
  assert.equal('pedidoEventId' in (dados.pedidoConducao.resultado as object), false);
});
