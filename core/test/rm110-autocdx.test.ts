import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  dadosDoResultadoDoPedido, lerComandoDeConducao, pedidosAbertosDeConducao, resultadoDoPedido,
} from '../src/pedido-conducao';
import { EventoLedger } from '../src/types';
import { executarPrimeiroPedido, provaNativaDoPedido } from '../src/executor-pedido-conducao';
import { verifyRunSustentado } from '../src/verify';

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

const executar = (eventos: EventoLedger[], extra: Partial<Parameters<typeof executarPrimeiroPedido>[2]> = {}) =>
  executarPrimeiroPedido(eventos, THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: () => ({ ok: true, detalhe: 'efeito', provaEventId: 'prova-nova' }), ...extra });

test('RMC10: limite paralelo preserva o pedido aberto sem resultado', () => {
  const r = executar([pedido], { transitorio: () => 'concurrency.limite' });
  assert.deepEqual([r.estado, r.estado === 'transitorio' && r.motivo], ['transitorio', 'concurrency.limite']);
});

test('RMC11: fila pesada preserva o pedido aberto sem resultado', () => {
  assert.equal(executar([pedido], { transitorio: () => 'fila-pesada.ocupada' }).estado, 'transitorio');
});

test('RMC12: outra condução preserva o pedido aberto sem resultado', () => {
  assert.equal(executar([pedido], { transitorio: () => 'conducao.em-andamento' }).estado, 'transitorio');
});

test('RMC21: replay de pedido com resultado não repete efeito', () => {
  let efeitos = 0;
  const terminal = evento('phase_result', { pedidoEventId: 'pedido-1', pedidoConducao: { executor: { tipo: 'nucleo' } } }, 2);
  const r = executarPrimeiroPedido([pedido, terminal], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
  assert.equal(r.estado, 'sem-pedido'); assert.equal(efeitos, 0);
});

test('RMC22: verify só é provado pelos campos reais no HEAD atual', () => {
  const verde = evento('verify_run', { eventId: 'verify-verde', commit: 'a'.repeat(40),
    veredito: 'verdade sustentada', parcial: false }, 2);
  assert.equal(verifyRunSustentado(verde, { depoisDe: pedido.ts, commit: 'a'.repeat(40) }), true);
  assert.equal(verifyRunSustentado({ ...verde, parcial: true }, { depoisDe: pedido.ts, commit: 'a'.repeat(40) }), false);
});

test('RMC25: efeito nativo reconciliado completa sem repetir', () => {
  const p = { ...pedido, comando: `ork phase run ${THREAD} GO` };
  const aberto = pedidosAbertosDeConducao([p], THREAD)[0];
  const despacho = evento('phase_dispatch', { eventId: 'despacho-nativo', fase: 'GO' }, 2);
  assert.equal(provaNativaDoPedido([p, despacho], aberto, aberto.leitura.aceita ? aberto.leitura.pedido : null as never, 'a'.repeat(40)), despacho);
  let efeitos = 0;
  const r = executarPrimeiroPedido([p, despacho], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'CHECK',
    executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
  assert.equal(r.estado, 'resultado'); assert.equal(efeitos, 0);
});

test('RMC26: falha de efeito vira resultado terminal e não deixa exceção escapar', () => {
  const r = executarPrimeiroPedido([pedido], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: () => { throw Error('falha simulada'); } });
  assert.equal(r.estado, 'resultado');
  assert.equal(r.estado === 'resultado' && (r.resultado as any).pedidoConducao.estado, 'falhou');
});

test('RMC46: CI só reconcilia o commit exclusivo do bundle', () => {
  const p = { ...pedido, comando: `ork ci prepare ${THREAD}` };
  const aberto = pedidosAbertosDeConducao([p], THREAD)[0];
  const preparo = evento('ci_bundle_prepared', { eventId: 'preparo' }, 2);
  const commit = evento('mcp_git_committed', { eventId: 'commit', paths: [`.ork-ci/${THREAD}.json`] }, 3);
  assert.equal(provaNativaDoPedido([p, preparo], aberto, aberto.leitura.aceita ? aberto.leitura.pedido : null as never, 'a'.repeat(40)), null);
  assert.equal(provaNativaDoPedido([p, preparo, commit], aberto, aberto.leitura.aceita ? aberto.leitura.pedido : null as never, 'a'.repeat(40)), commit);
});

test('RMC56: resultado do executor não leva classificação de sessão', () => {
  const r = executar([pedido]);
  assert.equal(r.estado, 'resultado');
  assert.equal('classificacao' in (r.estado === 'resultado' ? r.resultado : {}), false);
});

test('RMC60: phase_dispatch nativo é reconciliado antes da divergência', () => {
  const p = { ...pedido, comando: `ork phase run ${THREAD} CHECK` };
  const despacho = evento('phase_dispatch', { eventId: 'despacho-check', fase: 'CHECK' }, 2);
  let efeitos = 0;
  const r = executarPrimeiroPedido([p, despacho], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
  assert.equal(r.estado, 'resultado'); assert.equal(efeitos, 0);
  assert.equal((r.estado === 'resultado' && (r.resultado as any).pedidoConducao.resultado.provaEventId), 'despacho-check');
});
