import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  dadosDoResultadoDoPedido, lerComandoDeConducao, pedidosAbertosDeConducao, resultadoDoPedido,
} from '../src/pedido-conducao';
import { EventoLedger, Thread } from '../src/types';
import { executarFormaDeFase, executarFormaDoPedido, executarFormaPublicar, executarPrimeiroPedido,
  provaNativaDoPedido } from '../src/executor-pedido-conducao';
import { verifyRunSustentado } from '../src/verify';
import { escolherDestinoAutomaticoDaFase } from '../src/phase';
import { pedidoDeConducaoDaFase, pedidoDeConducaoDoExecutor } from '../src/conducao';
import { THREAD_EN, THREAD_PT_BR } from '../src/locale-thread';
import { tomadaVivaDoExecutor } from '../src/ship-publicar';
import { evidenciaDaRatificacaoPublica, ratificacaoPublicaNosEventos } from '../src/gates';
import { abrirRatificacaoDoContratoPublico, ALVO_RATIFICACAO_D15_D16, assinaturaDaResposta, prepararPedidoGate,
  responderGate, sinalizarEscopoRatificacaoDoContratoPublico } from '../src/hitl-gates';
import { fimDoTurno } from '../src/parado-no-condutor';
import { baterSentinela, passoDaThread } from '../src/conducao-sentinela';
import { podeExecutarPedidoAutomatico } from '../src/conducao-batida';
import { commitar, projetoTemporario, shaDaBranch } from './apoio';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { planejarRetry } from '../src/retry';
import { montarPulse } from '../src/pulse';
import { montarMonitor } from '../src/orquestracao';
import { politicasFilhoCodex, TOOLS_DONO_CODEX, TOOLS_FILHO_CODEX } from '../src/mcp-install';
import { CONDUCAO_EN, CONDUCAO_PT_BR } from '../src/locale-conducao';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { entregaCarregaD15D16, ship } from '../src/ship';
import { registrarEntregaPorPr } from '../src/entrega-pr';
import { exec } from '../src/util';
import { branchDaWorktree } from '../src/worktree';
import { CHAVE_SIMULADA, comCredencialSimulada } from './hitl-simulado';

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

test('RMC29: forma Fase elegível executa uma vez e fecha o pedido', () => {
  const p = { ...pedido, comando: `ork phase run ${THREAD} CHECK` };
  let efeitos = 0;
  const r = executarPrimeiroPedido([p], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    faseElegivel: 'CHECK', executar: () => { efeitos++; return { ok: true, detalhe: 'CHECK despachado' }; } });
  assert.deepEqual([r.estado, efeitos], ['resultado', 1]);
});

test('RMC43: forma Fase inelegível permanece aberta sem efeito', () => {
  const p = { ...pedido, comando: `ork phase run ${THREAD} CHECK` };
  let efeitos = 0;
  const r = executarPrimeiroPedido([p], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    faseElegivel: null, executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
  assert.deepEqual([r.estado, efeitos, r.estado === 'transitorio' && r.motivo], ['transitorio', 0, 'conducao.em-andamento']);
});

test('RMC44: pedido externo, lease indeterminado e resultado sem sucesso param fila e fase posterior', () => {
  const fasePosterior = evento('gate_blocked', { ...pedido, eventId: 'pedido-2',
    comando: `ork phase run ${THREAD} CHECK` }, 3);
  const externo = evento('gate_blocked', { ...pedido, eventId: 'pedido-externo',
    comando: `ork claims retirar ${THREAD} C20 --motivo-tipo substituicao --substituida-por C26` }, 1);
  const lease = evento('gate_blocked', { ...pedido, eventId: 'pedido-lease', motivo: 'concurrency.lease-indeterminado',
    comando: `ork lease acquire path:core/src/x.ts --thread ${THREAD}` }, 1);
  let efeitos = 0, resultados = 0;
  for (const primeiro of [externo, lease]) {
    const eventos = [despachoDoPasso, primeiro, fasePosterior];
    const r = executarPrimeiroPedido(eventos, THREAD, { origem: 'conducao.batida', head: HEAD_DO_PASSO,
      faseAtual: 'GO', faseElegivel: 'CHECK', executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; },
      registrarResultado: () => { resultados++; throw Error('não deveria registrar'); } });
    assert.deepEqual([r.estado, r.estado === 'transitorio' && r.motivo],
      ['transitorio', primeiro === lease ? 'concurrency.lease-indeterminado' : 'conducao.acao-necessaria']);
    const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), eventos, true);
    assert.deepEqual([passo.acao, passo.proximoPasso], ['avisar', primeiro.comando]);
  }
  const falhou = dadosDoResultadoDoPedido(pedidosAbertosDeConducao([pedido], THREAD)[0], {
    estado: 'falhou', origem: 'conducao.batida', operacao: 'pedido.executar', ok: false,
    motivo: 'verify.failed', detalhe: 'verificação reprovada',
  });
  const recusavel = evento('gate_blocked', { ...pedido, eventId: 'pedido-recusado', comando: `ork ship ${THREAD}` }, 1);
  const recusado = executarPrimeiroPedido([recusavel], THREAD, { origem: 'conducao.batida', head: HEAD_DO_PASSO,
    faseAtual: 'GO', executar: () => { throw Error('não deveria'); } });
  assert.equal(recusado.estado, 'resultado');
  const resultadoRecusado = recusado.estado === 'resultado' ? recusado.resultado as EventoLedger : null;
  for (const eventos of [[pedido, evento('phase_result', falhou as any, 2), fasePosterior],
    [recusavel, evento('phase_result', resultadoRecusado as any, 2), fasePosterior]]) {
    const r = executarPrimeiroPedido(eventos, THREAD, { origem: 'conducao.batida', head: HEAD_DO_PASSO,
      faseAtual: 'GO', faseElegivel: 'CHECK', executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
    assert.equal(r.estado, 'sem-pedido');
  }
  assert.deepEqual([efeitos, resultados], [0, 0]);
});

const threadPorModo = (modo: Thread['modo'], pausa: boolean) => ({ ...threadDaFase({ modo }), faseAtual: 'GO',
  blocos: [{ fases: ['GO', 'CHECK'], pausa, pausaSobre: '', slugFases: 'go-check' }] }) as Thread;

test('RMC35: somente Auto executa pedido automaticamente', () => {
  assert.equal(podeExecutarPedidoAutomatico(threadPorModo('auto', false)), true);
  for (const modo of ['maestro', 'fast', 'classic'] as const) {
    assert.equal(podeExecutarPedidoAutomatico(threadPorModo(modo, false)), false);
  }
});

test('RMC36: pausa do bloco impede execução automática mesmo em Auto', () => {
  assert.equal(podeExecutarPedidoAutomatico(threadPorModo('auto', true)), false);
});

test('RMC37: sessão filha não herda despacho, gate nem ação do dono', () => {
  const politica = politicasFilhoCodex({
    enabled_tools: [...TOOLS_FILHO_CODEX, ...TOOLS_DONO_CODEX],
    tools: {
      ork_phase_run: { approval_mode: 'auto' },
      ork_request_decision: { approval_mode: 'prompt' },
      ork_thread_new: { approval_mode: 'writes' },
    },
  });
  const tools = politica.tools as Record<string, unknown>;
  const habilitadas = politica.enabled_tools as string[];
  for (const nome of TOOLS_DONO_CODEX) {
    assert.equal((TOOLS_FILHO_CODEX as readonly string[]).includes(nome), false);
    assert.equal(nome in tools, false);
    assert.equal(habilitadas.includes(nome), false);
  }
  for (const nome of TOOLS_FILHO_CODEX) assert.ok(nome in tools);
});

test('RMC38: catálogos descrevem pedido, resultado e barreira sem estado inventado', () => {
  for (const catalogo of [CONDUCAO_PT_BR, CONDUCAO_EN]) {
    const textos = [catalogo.pedido.aberto(THREAD, `ork verify ${THREAD}`),
      catalogo.pedido.resultado('executado', null, 'verify verde'),
      catalogo.pedido.resultado('recusado', 'policy.violation', 'forma proibida'),
      catalogo.pedido.barreira(`ork verify ${THREAD}`, pedido.ts)];
    assert.equal(textos.some(texto => texto.includes('undefined')), false);
    assert.ok(textos.every(texto => texto.length > 30));
  }
});

test('RMC39: retratos registram o pedido, seus resultados e a barreira', () => {
  const f3d = fs.readFileSync(path.resolve(__dirname, '../../test/fixtures/locale-f3d-pt-BR.json'), 'utf8');
  for (const nome of ['conducao: pedido aberto', 'conducao: resultado executado',
    'conducao: resultado recusado', 'conducao: barreira sem sucesso']) assert.match(f3d, new RegExp(nome));
  const f2b = fs.readFileSync(path.resolve(__dirname, '../../test/fixtures/locale-f2b-pt-BR.json'), 'utf8');
  assert.match(f2b, /conducao\.acao-necessaria/);
  assert.doesNotMatch(f2b, /conducao\.acao-necessaria[^\n]*undefined/);
});

test('RMC52: duas recusas por condução viva não gravam resultado nem executam efeito', () => {
  let efeitos = 0, resultados = 0;
  const opcoes = { origem: 'conducao.batida' as const, head: 'a'.repeat(40), faseAtual: 'GO' as const,
    transitorio: () => 'conducao.em-andamento' as const,
    executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; },
    registrarResultado: () => { resultados++; throw Error('não deveria registrar'); } };
  const primeira = executarPrimeiroPedido([pedido], THREAD, opcoes);
  const segunda = executarPrimeiroPedido([pedido], THREAD, opcoes);
  assert.deepEqual([[primeira.estado, segunda.estado], efeitos, resultados], [['transitorio', 'transitorio'], 0, 0]);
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

test('RMC46: rota de produção commita só o bundle, prova o HEAD e chega ao PR; falha restaura bytes', () => {
  const ci = { ...pedido, eventId: 'pedido-ci-46', comando: `ork ci prepare ${THREAD}` };
  const publicar = evento('gate_blocked', { ...pedido, eventId: 'pedido-publicar-46',
    comando: `ork ship publicar ${THREAD}` }, 5);
  const preparoSemCommit = evento('ci_bundle_prepared', { eventId: 'preparo-ci-46',
    arquivo: `.ork-ci/${THREAD}.json` }, 2);
  const pedidoCi = pedidosAbertosDeConducao([ci], THREAD)[0];
  assert.equal(provaNativaDoPedido([ci, preparoSemCommit], pedidoCi,
    { forma: 'ci', operacao: 'pedido.executar' }, 'a'.repeat(40)), null);
  const eventos: EventoLedger[] = [ci];
  const headAntes = 'a'.repeat(40), headDepois = 'b'.repeat(40);
  let head = headAntes, sobTomada = false, preparouSobre = '', pr = false;
  const portas = {
    ci: {
      destino: () => '/worktree-simulada', head: () => head,
      bytesAnteriores: () => null, restaurarBytes: () => undefined,
      sobTomada: ((_raiz: string, _thread: string, _pedido: unknown, executar: () => unknown) => {
        sobTomada = true; try { return executar(); } finally { sobTomada = false; }
      }) as any,
      preparar: ((_carregado: unknown, _thread: string, opcoes: { mcp?: { expectedHead: string } }) => {
        assert.equal(sobTomada, true); preparouSobre = opcoes.mcp?.expectedHead ?? '';
        return { arquivo: `.ork-ci/${THREAD}.json` };
      }) as any,
      commit: ((_raiz: string, entrada: { expectedHead: string; paths: string[] }) => {
        assert.equal(sobTomada, true); assert.equal(entrada.expectedHead, headAntes);
        assert.deepEqual(entrada.paths, [`.ork-ci/${THREAD}.json`]); head = headDepois;
        eventos.push(evento('mcp_git_committed', { eventId: 'commit-ci-46', commit: headDepois,
          paths: [`.ork-ci/${THREAD}.json`] }, 3));
        return { ok: true, commit: headDepois, erro: null, estadoAuditado: true };
      }) as any,
      lerEventos: () => eventos,
    },
    publicar: {
      conduzida: () => null,
      tomar: () => ({ ok: true, reentrada: false, identidade: 'executor-46', renovar: () => undefined,
        converterEmSessao: () => undefined, liberar: () => undefined, devolver: () => undefined,
        sucessaoAindaVale: () => true }),
      publicar: () => { pr = true; return { acao: 'publicou', detalhe: 'PR simulado aberto' } as never; },
      prova: () => 'pr-46',
    },
  };
  const executarRota = (lista: EventoLedger[]) => executarPrimeiroPedido(lista, THREAD, {
    origem: 'conducao.batida', head, faseAtual: 'GO',
    executar: (forma, aberto) => executarFormaDoPedido(carregadoMinimo, forma, aberto, portas as any),
  });
  const resultadoCi = executarRota(eventos);
  assert.equal(resultadoCi.estado, 'resultado');
  assert.equal(preparouSobre, headAntes);
  assert.equal(resultadoCi.estado === 'resultado' && (resultadoCi.resultado as any).pedidoConducao.resultado.provaEventId,
    'commit-ci-46');
  eventos.push(evento('phase_result', resultadoCi.estado === 'resultado' ? resultadoCi.resultado as any : {}, 4), publicar);
  const resultadoPr = executarRota(eventos);
  assert.deepEqual([resultadoPr.estado, pr, head], ['resultado', true, headDepois]);

  let bytes = 'anteriores', restaurados = false;
  const falha = executarFormaDoPedido(carregadoMinimo, { forma: 'ci', operacao: 'pedido.executar' },
    pedidosAbertosDeConducao([{ ...ci, eventId: 'pedido-ci-falha' }], THREAD)[0], { ci: {
      destino: () => '/worktree-simulada', head: () => headAntes,
      bytesAnteriores: () => Buffer.from(bytes),
      restaurarBytes: (_destino, _thread, anteriores) => { restaurados = true; bytes = anteriores?.toString('utf8') ?? ''; },
      sobTomada: ((_raiz: string, _thread: string, _pedido: unknown, executar: () => unknown) => executar()) as any,
      preparar: (() => { bytes = 'novos'; return { arquivo: `.ork-ci/${THREAD}.json` }; }) as any,
      commit: (() => ({ ok: false, commit: null, erro: 'mcp.git.command.failed', estadoAuditado: true })) as any,
      lerEventos: () => [],
    } });
  assert.deepEqual([falha.ok, restaurados, bytes], [false, true, 'anteriores']);
});

test('RMC56: resultado do executor não leva classificação de sessão', () => {
  const r = executar([pedido]);
  assert.equal(r.estado, 'resultado');
  assert.equal('classificacao' in (r.estado === 'resultado' ? r.resultado : {}), false);
  const p = projetoTemporario('rmc56-aviso');
  try {
    const thread = novaThread(p.carregado, { nome: 'resultado do executor', modo: 'auto', worktree: p.dir }).thread;
    fs.mkdirSync(path.join(p.dir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(p.dir, 'docs/goal.md'), '# cópia fora do estado\n');
    registrar(dirThread(p.dir, thread.id), thread.id, 'phase_result', r.estado === 'resultado' ? r.resultado as any : {});
    assert.equal(lerLedger(dirThread(p.dir, thread.id)).some(e => e.tipo === 'phase_artifact_outside_state'), false);
  } finally { p.limpar(); }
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

const threadDaFase = (extra: Partial<Thread> = {}) => ({ id: THREAD, modo: 'auto', sessoes: [], ...extra }) as Thread;
const formaFase = (fase: 'PLAN' | 'GO' | 'CHECK') => ({ forma: 'fase' as const, fase, operacao: 'phase.run' as const });
const carregadoMinimo = { raiz: '/estado-de-teste' } as never;
const portasDaFase = (thread: Thread, observar: (fase: string, prompt: string, runtime: string) => void = () => undefined) => ({
  lerThread: () => thread,
  lerPedido: () => ({ texto: 'pedido guardado', sha256: 'b'.repeat(64) }),
  escolherDestino: () => ({ runtime: 'codex', model: 'modelo', effort: 'high' }),
  despachar: (_carregado: any, _thread: string, opcoes: any) => {
    observar(opcoes.fase, opcoes.prompt, opcoes.runtime);
    return { bloqueado: false, motivo: null, sessionId: 'sessao-nova' };
  },
  prova: () => 'despacho-novo',
});

test('RMC13: a forma de fase usa o pedido guardado sem reconstruir comando', () => {
  let visto: string[] = [];
  const efeito = executarFormaDeFase(carregadoMinimo, formaFase('PLAN'), pedidosAbertosDeConducao([
    { ...pedido, comando: `ork phase run ${THREAD} PLAN` },
  ], THREAD)[0], portasDaFase(threadDaFase(), (fase, prompt, runtime) => { visto = [fase, prompt, runtime]; }));
  assert.deepEqual(visto, ['PLAN', 'pedido guardado', 'codex']);
  assert.deepEqual([efeito.ok, efeito.provaEventId], [true, 'despacho-novo']);
});

test('RMC14: CHECK comum conserva o destino configurado do bloco', () => {
  const principal = { runtime: 'claude-bg', model: 'modelo-a', effort: 'high' };
  assert.equal(escolherDestinoAutomaticoDaFase(threadDaFase(), 'CHECK', principal, [], () => false), principal);
});

test('RMC15: CHECK cruzado escolhe o primeiro fallback utilizável que não executou GO', () => {
  const thread = threadDaFase({ exigeRuntimeDiferente: true,
    sessoes: [{ fase: 'GO', runtime: 'claude-bg' } as never] });
  const principal = { runtime: 'claude-bg', model: 'modelo-a', effort: 'high' };
  const fallback = [{ runtime: 'codex', model: 'modelo-b', effort: 'high' },
    { runtime: 'grok', model: 'modelo-c', effort: 'high' }];
  assert.equal(escolherDestinoAutomaticoDaFase(thread, 'CHECK', principal, fallback, (d) => d.runtime === 'grok'), fallback[1]);
});

for (const [numero, fase] of [[16, 'PLAN'], [17, 'GO'], [18, 'CHECK']] as const) {
  test(`RMC${numero}: a fase ${fase} chega intacta ao despacho`, () => {
    let recebida = '';
    const p = { ...pedido, comando: `ork phase run ${THREAD} ${fase}` };
    const efeito = executarFormaDeFase(carregadoMinimo, formaFase(fase), pedidosAbertosDeConducao([p], THREAD)[0],
      portasDaFase(threadDaFase(), (f) => { recebida = f; }));
    assert.equal(recebida, fase); assert.equal(efeito.ok, true);
  });
}

test('RMC19: CHECK cruzado sem fallback utilizável é recusado sem despacho', () => {
  const thread = threadDaFase({ exigeRuntimeDiferente: true, sessoes: [{ fase: 'GO', runtime: 'claude-bg' } as never] });
  const portas = { ...portasDaFase(thread), escolherDestino: () => null,
    despachar: () => { throw Error('não deveria despachar'); } };
  const p = { ...pedido, comando: `ork phase run ${THREAD} CHECK` };
  const efeito = executarFormaDeFase(carregadoMinimo, formaFase('CHECK'), pedidosAbertosDeConducao([p], THREAD)[0], portas);
  assert.deepEqual([efeito.ok, efeito.motivo], [false, 'runtime.autoconferencia']);
});

test('RMC23: recusa do despacho vira falha tipada do pedido', () => {
  const portas = { ...portasDaFase(threadDaFase()), despachar: () =>
    ({ bloqueado: true, motivo: 'policy.violation' as const, sessionId: null, erro: 'policy recusou' }) };
  const p = { ...pedido, comando: `ork phase run ${THREAD} GO` };
  const efeito = executarFormaDeFase(carregadoMinimo, formaFase('GO'), pedidosAbertosDeConducao([p], THREAD)[0], portas);
  assert.deepEqual([efeito.ok, efeito.motivo, efeito.detalhe], [false, 'policy.violation', 'policy recusou']);
});

test('RMC49: Fase conserva operação, fase e prompt; o executor genérico não os inventa', () => {
  const base = { canal: 'codex' as const, correlacao: 'pedido-1', identidade: 'identidade-1', prazoMs: 1000 };
  const fase = pedidoDeConducaoDaFase({ ...base, fase: 'GO', promptSha256: 'a'.repeat(64) });
  const generico = pedidoDeConducaoDoExecutor(base);
  assert.deepEqual([fase.operacao, fase.fase, fase.promptSha256], ['phase.run', 'GO', 'a'.repeat(64)]);
  assert.deepEqual([generico.operacao, generico.fase, generico.promptSha256], ['pedido.executar', null, null]);
});

test('RMC55: pedido.executar tem nome nos dois idiomas e nas superfícies do lease', () => {
  assert.equal(THREAD_PT_BR.operacoes['pedido.executar'], 'execução de pedido da condução');
  assert.equal(THREAD_EN.operacoes['pedido.executar'], 'conduction request execution');
});

const pedidoDePublicacao = () => pedidosAbertosDeConducao([
  { ...pedido, comando: `ork ship publicar ${THREAD}` },
], THREAD)[0];

test('RMC20: publicação toma pedido.executar e libera a tomada ao terminar', () => {
  let liberou = false, identidadeVista = '';
  const efeito = executarFormaPublicar(carregadoMinimo, pedidoDePublicacao(), {
    conduzida: () => null,
    tomar: (_raiz, _thread, _pedidoDoLease) => ({ ok: true, reentrada: false, identidade: 'executor-1',
      renovar: () => undefined, converterEmSessao: () => undefined, liberar: () => { liberou = true; },
      devolver: () => undefined, sucessaoAindaVale: () => true }),
    publicar: (_carregado, _thread, identidade) => { identidadeVista = identidade;
      return { acao: 'publicou', detalhe: 'PR aberto' } as never; },
    prova: () => 'publicacao-1',
  });
  assert.deepEqual([efeito.ok, efeito.provaEventId, identidadeVista, liberou], [true, 'publicacao-1', 'executor-1', true]);
});

test('RMC24: a forma publicar fecha o pedido com operação pedido.executar', () => {
  const p = { ...pedido, comando: `ork ship publicar ${THREAD}` };
  const r = executarPrimeiroPedido([p], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: (_forma, aberto) => executarFormaPublicar(carregadoMinimo, aberto, {
      conduzida: () => null,
      tomar: () => ({ ok: true, reentrada: false, identidade: 'executor-2', renovar: () => undefined,
        converterEmSessao: () => undefined, liberar: () => undefined, devolver: () => undefined, sucessaoAindaVale: () => true }),
      publicar: () => ({ acao: 'ja-publicada', detalhe: 'PR existente' }) as never,
      prova: () => null,
    }) });
  assert.equal(r.estado, 'resultado');
  assert.equal(r.estado === 'resultado' && (r.resultado as any).pedidoConducao.executor.operacao, 'pedido.executar');
});

test('RMC27: publicação nativa posterior é reconciliada sem repetir efeito', () => {
  const p = { ...pedido, comando: `ork ship publicar ${THREAD}` };
  const publicada = evento('ship_published', { eventId: 'publicacao-nativa' }, 2);
  let efeitos = 0;
  const r = executarPrimeiroPedido([p, publicada], THREAD, { origem: 'conducao.batida', head: 'a'.repeat(40), faseAtual: 'GO',
    executar: () => { efeitos++; return { ok: true, detalhe: 'não deveria' }; } });
  assert.equal(r.estado, 'resultado'); assert.equal(efeitos, 0);
  assert.equal(r.estado === 'resultado' && (r.resultado as any).pedidoConducao.resultado.provaEventId, 'publicacao-nativa');
});

test('RMC50: publicação aceita processo executor e recusa sessão com a mesma identidade', () => {
  const processo: any = { identidade: 'executor-3', operacao: 'pedido.executar', dono: { tipo: 'processo', pid: 55 } };
  const sessao: any = { ...processo, dono: { tipo: 'sessao', sessionId: 'executor-3' } };
  assert.equal(tomadaVivaDoExecutor(processo as never, 'executor-3', 55), true);
  assert.equal(tomadaVivaDoExecutor(sessao as never, 'executor-3', 55), false);
});

test('RMC53: ratificação exige recibo provado e o gate liga a evidência ao pedido', () => {
  const solicitado = evento('hitl_requested', { pedido: { classe: 'pergunta', id: 'ratificacao-1',
    alvo: { tipo: 'gate', sobre: ALVO_RATIFICACAO_D15_D16 } } }, 1);
  const aprovado = evento('human_gate', { pedidoId: 'ratificacao-1', sobre: ALVO_RATIFICACAO_D15_D16,
    estado: 'aprovado', autorizadoPor: 'dono' }, 2);
  assert.equal(ratificacaoPublicaNosEventos([solicitado, aprovado], ALVO_RATIFICACAO_D15_D16, () => false).aprovacao, null);
  assert.equal(ratificacaoPublicaNosEventos([solicitado, aprovado], ALVO_RATIFICACAO_D15_D16, () => true).aprovacao, aprovado);
  assert.equal(evidenciaDaRatificacaoPublica('ratificacao-1', ALVO_RATIFICACAO_D15_D16),
    'pedido HITL ratificacao-1; alvo contrato-publico:D15,D16');

  const projeto = projetoTemporario('rmc53-ship-real', true);
  try {
    const entrega = (nome: string) => {
      const thread = novaThread(projeto.carregado, { nome, modo: 'auto', criarWorktree: true }).thread;
      commitar(thread.worktree!, 'entrega.md', `# ${nome}\n`, `feat: ${nome}`);
      return thread;
    };
    const semPedido = entrega('escopo sem pedido');
    sinalizarEscopoRatificacaoDoContratoPublico(projeto.dir, semPedido.id);
    const mainAntes = shaDaBranch(projeto.dir, 'main');
    const ausente = ship(projeto.carregado, semPedido.id, { para: 'main' });
    assert.deepEqual([ausente.ok, ausente.motivo, shaDaBranch(projeto.dir, 'main')], [false, 'human.pending', mainAntes]);
    assert.match(ausente.detalhe, /pedido nominal ausente/);

    const esperando = entrega('ratificação esperando');
    const pedidoEsperando = abrirRatificacaoDoContratoPublico(projeto.dir, esperando.id);
    const espera = ship(projeto.carregado, esperando.id, { para: 'main' });
    assert.equal(espera.motivo, 'human.pending'); assert.match(espera.detalhe, new RegExp(pedidoEsperando.id));

    const recusada = entrega('ratificação recusada');
    const pedidoRecusado = abrirRatificacaoDoContratoPublico(projeto.dir, recusada.id);
    comCredencialSimulada(() => {
      const base = { resposta: 'b', origem: 'telegram' as const, por: 'telegram:42',
        mensagem: `telegram:-7:${randomUUID()}`, recebidoEm: new Date().toISOString() };
      responderGate(projeto.dir, recusada.id, pedidoRecusado.id,
        { ...base, prova: assinaturaDaResposta(recusada.id, pedidoRecusado.id, base, CHAVE_SIMULADA) });
    });
    assert.equal(ship(projeto.carregado, recusada.id, { para: 'main' }).motivo, 'human.pending');

    const rota = entrega('rota de ratificação');
    commitar(rota.worktree!, 'core/src/types.ts', "export type Operacao = 'pedido.executar';\n", 'feat: contrato pedido.executar');
    const abertoPeloShip = ship(projeto.carregado, rota.id, { para: 'main' });
    assert.equal(abertoPeloShip.motivo, 'human.pending');
    assert.ok(lerLedger(dirThread(projeto.dir, rota.id)).some((e) => e.tipo === 'hitl_requested' &&
      (e.pedido as any)?.alvo?.sobre === ALVO_RATIFICACAO_D15_D16));
  } finally { projeto.limpar(); }

  const expiracao = projetoTemporario('rmc53-ratificacao-expirada');
  try {
    const thread = novaThread(expiracao.carregado, { nome: 'ratificação renovada', modo: 'auto' }).thread;
    const primeiro = abrirRatificacaoDoContratoPublico(expiracao.dir, thread.id, '2026-12-05T10:00:00.000Z');
    const renovado = abrirRatificacaoDoContratoPublico(expiracao.dir, thread.id, '2026-12-05T12:00:00.000Z');
    assert.notEqual(renovado.id, primeiro.id, 'pedido vencido sem resposta abre outro no mesmo contexto');
  } finally { expiracao.limpar(); }

  const prepararPrDoContrato = (p: ReturnType<typeof projetoTemporario>, nome: string) => {
    const thread = novaThread(p.carregado, { nome, modo: 'auto', criarWorktree: true }).thread;
    const branch = branchDaWorktree(thread);
    const baseAntes = shaDaBranch(p.dir, 'main');
    commitar(thread.worktree!, 'core/src/types.ts', "export type Operacao = 'pedido.executar';\n", 'feat: contrato pedido.executar');
    const head = shaDaBranch(p.dir, branch);
    assert.equal(entregaCarregaD15D16(p.dir, baseAntes, head), true, 'o head do PR introduz pedido.executar');
    const merge = exec('git', ['merge', '--no-ff', '-q', '-m', `ship(${thread.id}): contrato público`, branch], p.dir);
    assert.equal(merge.ok, true, merge.stderr);
    const push = exec('git', ['push', '-q', 'origin', 'main'], p.dir);
    assert.equal(push.ok, true, push.stderr);
    return thread;
  };
  const responder = (raiz: string, thread: string, pedidoId: string, resposta: 'a' | 'b') => comCredencialSimulada(() => {
    const base = { resposta, origem: 'telegram' as const, por: 'telegram:42',
      mensagem: `telegram:-7:${randomUUID()}`, recebidoEm: new Date().toISOString() };
    return responderGate(raiz, thread, pedidoId, { ...base,
      prova: assinaturaDaResposta(thread, pedidoId, base, CHAVE_SIMULADA) });
  });

  const prRecusado = projetoTemporario('rmc53-pr-recusado', true);
  try {
    const thread = prepararPrDoContrato(prRecusado, 'registro por PR recusado');
    const ausencia = registrarEntregaPorPr(prRecusado.carregado, thread.id, { publicar: false });
    assert.deepEqual([ausencia.acao, ausencia.codigo], ['recusada', 'human.pending']);
    const eventos = () => lerLedger(dirThread(prRecusado.dir, thread.id));
    const pedidos = () => eventos().filter((e) => e.tipo === 'hitl_requested' &&
      (e.pedido as any)?.alvo?.sobre === ALVO_RATIFICACAO_D15_D16);
    assert.equal(pedidos().length, 1, 'ausência abre o pedido nominal');
    assert.equal(registrarEntregaPorPr(prRecusado.carregado, thread.id, { publicar: false }).codigo, 'human.pending');
    assert.equal(pedidos().length, 1, 'espera reaproveita o pedido aberto');
    responder(prRecusado.dir, thread.id, String((pedidos()[0].pedido as any).id), 'b');
    assert.equal(registrarEntregaPorPr(prRecusado.carregado, thread.id, { publicar: false }).codigo, 'human.pending');
    assert.equal(eventos().some((e) => e.tipo === 'ship_done'), false, 'recusa não grava ship_done');

    const outra = novaThread(prRecusado.carregado, { nome: 'reescrita fora do escopo', modo: 'auto', criarWorktree: true }).thread;
    commitar(outra.worktree!, 'core/src/types.ts', "export type Operacao = 'pedido.executar' | 'novo.valor';\n", 'feat: outro valor');
    assert.equal(entregaCarregaD15D16(prRecusado.dir, shaDaBranch(prRecusado.dir, 'main'),
      shaDaBranch(prRecusado.dir, branchDaWorktree(outra))), false, 'reescrever valor já presente não reabre D15 e D16');
  } finally { prRecusado.limpar(); }

  const prAprovado = projetoTemporario('rmc53-pr-aprovado', true);
  try {
    const thread = prepararPrDoContrato(prAprovado, 'registro por PR aprovado');
    assert.equal(registrarEntregaPorPr(prAprovado.carregado, thread.id, { publicar: false }).codigo, 'human.pending');
    const eventos = () => lerLedger(dirThread(prAprovado.dir, thread.id));
    const pedido = eventos().find((e) => e.tipo === 'hitl_requested' &&
      (e.pedido as any)?.alvo?.sobre === ALVO_RATIFICACAO_D15_D16)!;
    const pedidoId = String((pedido.pedido as any).id);
    const registro = comCredencialSimulada(() => {
      const base = { resposta: 'a', origem: 'telegram' as const, por: 'telegram:42',
        mensagem: `telegram:-7:${randomUUID()}`, recebidoEm: new Date().toISOString() };
      responderGate(prAprovado.dir, thread.id, pedidoId, { ...base,
        prova: assinaturaDaResposta(thread.id, pedidoId, base, CHAVE_SIMULADA) });
      return registrarEntregaPorPr(prAprovado.carregado, thread.id, { publicar: false });
    });
    assert.equal(registro.acao, 'registrou', registro.motivo);
    const evidencia = evidenciaDaRatificacaoPublica(pedidoId, ALVO_RATIFICACAO_D15_D16);
    assert.ok(eventos().some((e) => e.tipo === 'gate_passed' && e.evidencia === evidencia));
    assert.equal(eventos().filter((e) => e.tipo === 'ship_done').length, 1);
  } finally { prAprovado.limpar(); }
});

const HEAD_DO_PASSO = 'c'.repeat(40);
const despachoDoPasso = evento('phase_dispatch', { eventId: 'despacho-passo', fase: 'GO', sessionId: 'sessao-1',
  pausaAoFim: false }, 0);
const threadDoPasso = { id: THREAD, modo: 'auto', status: 'aberta', faseAtual: 'GO',
  fases: ['GO', 'CHECK'], sessoes: [] } as unknown as Thread;
const estadoDoPasso = (concluido: boolean) => ({ thread: THREAD, branch: 'ork-fixture', head: HEAD_DO_PASSO,
  comProduto: true, publicada: false, pr: null, prLidoEm: null, prNaoLido: null, conduzidaAgora: false,
  donoDaConducao: null, espera: concluido ? { thread: THREAD, fase: 'GO', sessionId: 'sessao-1',
    fimDoTurnoEm: evento('fim', {}, 8).ts, tipo: 'concluida', comProva: true } : null,
  parado: null, resumo: null }) as never;
const pedidoDoPasso = (id: string, comando: string, segundo: number) => evento('gate_blocked', { eventId: id,
  origem: 'mcp.request_conduction', motivo: 'conducao.acao-necessaria', comando, despacho: 'despacho-passo',
  fase: 'GO', sessionId: 'sessao-1' }, segundo);
const resultadoDoPasso = (id: string, ok: boolean, segundo: number) => evento('phase_result', { eventId: `resultado-${id}`,
  pedidoEventId: id, sessionId: 'sessao-1', fase: 'GO', pedidoConducao: { executor: { tipo: 'nucleo' },
    resultado: { ok, motivo: ok ? null : 'verify.failed', detalhe: ok ? 'executado' : 'verificação reprovada' } } }, segundo);

test('RMC28: forma Fase fica elegível depois da conclusão autenticada', () => {
  const fase = pedidoDoPasso('pedido-fase-28', `ork phase run ${THREAD} CHECK`, 1);
  const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, fase], true);
  assert.deepEqual([passo.acao, passo.fase], ['despachar', 'CHECK']);
});

test('RMC30: resultado efetivo com sucesso comprova pedido anterior', () => {
  const verify = pedidoDoPasso('pedido-verify-30', `ork verify ${THREAD}`, 1);
  const resultado = resultadoDoPasso('pedido-verify-30', true, 2);
  const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, resultado], true);
  assert.deepEqual([passo.acao, passo.fase], ['despachar', 'CHECK']);
});

const pedidoRealDeConducao = (raiz: string, thread: string, comando: string, fase = 'GO') =>
  registrar(dirThread(raiz, thread), thread, 'gate_blocked', { fase, gate: 'phase.dispatch',
    motivo: 'conducao.acao-necessaria', detalhe: 'efeito externo pendente', correcao: comando, comando,
    origem: 'mcp.request_conduction', despacho: 'despacho-rmc', sessionId: 'sessao-rmc' });
const resultadoRealDoPedido = (raiz: string, thread: string, pedidoEventId: string, ok: boolean,
  motivo: string | null = null, detalhe = 'efeito reconciliado', fase = 'GO') =>
  registrar(dirThread(raiz, thread), thread, 'phase_result', { fase, sessionId: 'sessao-rmc', pedidoEventId,
    pedidoConducao: { contrato: 'ork.pedido-conducao/v1', estado: ok ? 'executado' : 'falhou',
      executor: { tipo: 'nucleo', origem: 'conducao.batida', operacao: 'pedido.executar' },
      resultado: { ok, transitorio: false, motivo, detalhe, provaEventId: null } } });

test('RMC31: retry resolve o resultado pelo pedido original', (t) => {
  const p = projetoTemporario('rmc31-retry');
  t.after(p.limpar);
  const thread = novaThread(p.carregado, { nome: 'retry correlacionado', modo: 'auto' }).thread;
  const pedido = pedidoRealDeConducao(p.dir, thread.id, `ork verify ${thread.id}`);
  assert.equal(planejarRetry(p.carregado, thread.id).motivo, 'conducao.acao-necessaria');
  resultadoRealDoPedido(p.dir, thread.id, String(pedido.eventId), false, 'verify.failed', 'verificação reprovada');
  assert.equal(planejarRetry(p.carregado, thread.id).motivo, 'verify.failed');
  resultadoRealDoPedido(p.dir, thread.id, String(pedido.eventId), true);
  assert.equal(planejarRetry(p.carregado, thread.id).motivo, null);
});

test('RMC32: pulse não passa pedido que já recebeu resultado terminal', (t) => {
  const p = projetoTemporario('rmc32-pulse');
  t.after(p.limpar);
  const thread = novaThread(p.carregado, { nome: 'pulse correlacionado', modo: 'auto' }).thread;
  const pedido = pedidoRealDeConducao(p.dir, thread.id, `ork verify ${thread.id}`);
  const ler = () => montarPulse(p.carregado, { semForja: true,
    consulta: { ok: true, sessoes: [], detalhe: '' } });
  assert.ok(ler().acoesAutomaticas.some(i => i.thread === thread.id && i.motivo === 'conducao.acao-necessaria'));
  resultadoRealDoPedido(p.dir, thread.id, String(pedido.eventId), true);
  assert.equal(ler().acoesAutomaticas.some(i => i.thread === thread.id && i.motivo === 'conducao.acao-necessaria'), false);
});

test('RMC33: monitor troca pedido terminal falho pelo motivo tipado do resultado', (t) => {
  const p = projetoTemporario('rmc33-monitor');
  t.after(p.limpar);
  const thread = novaThread(p.carregado, { nome: 'monitor correlacionado', modo: 'auto' }).thread;
  const pedido = pedidoRealDeConducao(p.dir, thread.id, `ork verify ${thread.id}`);
  assert.ok(montarMonitor(p.carregado, { semRuntime: true }).linhas.find(l => l.thread === thread.id)?.paradas
    .some(x => x.motivo === 'conducao.acao-necessaria'));
  resultadoRealDoPedido(p.dir, thread.id, String(pedido.eventId), false, 'verify.failed', 'verificação reprovada');
  const parada = montarMonitor(p.carregado, { semRuntime: true }).linhas.find(l => l.thread === thread.id)?.paradas[0];
  assert.deepEqual([parada?.motivo, parada?.detalhe], ['verify.failed', 'verificação reprovada']);
});

test('RMC34: resultado do executor não se apresenta como conclusão da sessão no HITL', (t) => {
  const p = projetoTemporario('rmc34-hitl');
  t.after(p.limpar);
  const thread = novaThread(p.carregado, { nome: 'HITL correlacionado', modo: 'classic' }).thread;
  thread.faseAtual = 'PLAN';
  thread.blocos = [{ fases: ['GOAL', 'PLAN'], pausa: true, pausaSobre: 'plano', slugFases: 'f12' },
    { fases: ['GO'], pausa: true, pausaSobre: 'implementação', slugFases: 'go' },
    { fases: ['CHECK', 'SHIP', 'MASTER'], pausa: false, pausaSobre: '', slugFases: 'f456' }];
  gravarThread(p.dir, thread);
  const dir = dirThread(p.dir, thread.id);
  registrar(dir, thread.id, 'phase_dispatch', { fase: 'PLAN', sessionId: 'sessao-rmc', runtime: 'codex' });
  const pedido = pedidoRealDeConducao(p.dir, thread.id, `ork verify ${thread.id}`, 'PLAN');
  resultadoRealDoPedido(p.dir, thread.id, String(pedido.eventId), true, null, 'efeito reconciliado', 'PLAN');
  assert.throws(() => prepararPedidoGate(p.dir, thread.id), /conclusão da fase precisa estar registrada/);
  registrar(dir, thread.id, 'phase_result', { fase: 'PLAN', sessionId: 'sessao-rmc', classificacao: 'fase_concluida', ok: true });
  assert.ok('novo' in prepararPedidoGate(p.dir, thread.id));
});

test('RMC42: resultado efetivo sem sucesso mantém a barreira visível', () => {
  const verify = pedidoDoPasso('pedido-verify-42', `ork verify ${THREAD}`, 1);
  const resultado = resultadoDoPasso('pedido-verify-42', false, 2);
  const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, resultado], true);
  assert.deepEqual([passo.acao, passo.fase, passo.proximoPasso, passo.desdeEm],
    ['avisar', null, `ork verify ${THREAD}`, verify.ts]);
});

test('RMC47: phase_result autenticado da sessão conclui turno que deixou pedido aberto', () => {
  const verify = pedidoDoPasso('pedido-verify-47', `ork verify ${THREAD}`, 1);
  const sessao = evento('phase_result', { fase: 'GO', sessionId: 'sessao-1', classificacao: 'fase_concluida',
    estado: 'concluida', ok: true, pedidoConducao: { contrato: 'ork.pedido-conducao/v1', estado: 'aberto' } }, 2);
  const fim = fimDoTurno([despachoDoPasso, verify, sessao], despachoDoPasso, 'auto');
  assert.deepEqual([fim?.tipo, fim?.comProva], ['concluida', true]);
});

test('RMC48: resultado tardio do executor não conclui o turno de novo despacho', () => {
  const resultado = resultadoDoPasso('pedido-antigo', true, 3);
  const novo = evento('phase_dispatch', { eventId: 'despacho-novo', fase: 'CHECK', sessionId: 'sessao-2',
    pausaAoFim: false }, 2);
  assert.equal(fimDoTurno([despachoDoPasso, novo, resultado], novo, 'auto'), null);
});

test('RMC54: Sentinela segura pedido e verify vermelho, e libera CHECK depois da prova verde', (t) => {
  const projeto = projetoTemporario('rmc54-sentinela');
  t.after(() => projeto.limpar());
  assert.equal(baterSentinela(projeto.dir, { sessao: 'sentinela-rmc54' }).presenca.ativa, true);
  const verify = pedidoDoPasso('pedido-verify-54', `ork verify ${THREAD}`, 1);
  const vermelho = evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'reprovado', parcial: false }, 2);
  const fase = pedidoDoPasso('pedido-fase-54', `ork phase run ${THREAD} CHECK`, 3);
  const segurou = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, vermelho, fase], true);
  assert.deepEqual([segurou.acao, segurou.proximoPasso], ['avisar', `ork verify ${THREAD}`]);
  const verde = evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'verdade sustentada', parcial: false }, 4);
  const liberou = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, vermelho, fase, verde], true);
  assert.deepEqual([liberou.acao, liberou.fase], ['despachar', 'CHECK']);
});

test('RMC57: forma Fase é transitória antes do fim autenticado e elegível depois', () => {
  const fase = pedidoDoPasso('pedido-fase-57', `ork phase run ${THREAD} CHECK`, 1);
  const antes = passoDaThread(threadDoPasso, estadoDoPasso(false), [despachoDoPasso, fase], true);
  assert.deepEqual([antes.acao, antes.proximoPasso, antes.desdeEm], ['avisar', fase.comando, fase.ts]);
  const depois = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, fase], true);
  assert.deepEqual([depois.acao, depois.fase], ['despachar', 'CHECK']);
});

test('RMC58: forma Fase considera somente pedidos anteriores no mesmo despacho', () => {
  const fase = pedidoDoPasso('pedido-fase-58', `ork phase run ${THREAD} CHECK`, 1);
  const verifyPosterior = pedidoDoPasso('pedido-verify-58', `ork verify ${THREAD}`, 2);
  const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, fase, verifyPosterior], true);
  assert.deepEqual([passo.acao, passo.fase], ['despachar', 'CHECK']);
});

test('RMC59: verify externo exige instante, HEAD, veredito e parcial reais', () => {
  const verify = pedidoDoPasso('pedido-verify-59', `ork verify ${THREAD}`, 2);
  const invalidos = [
    evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'verdade sustentada', parcial: false }, 1),
    evento('verify_run', { commit: 'd'.repeat(40), veredito: 'verdade sustentada', parcial: false }, 3),
    evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'reprovado', parcial: false }, 3),
    evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'verdade sustentada', parcial: true }, 3),
  ];
  for (const invalido of invalidos) {
    const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, invalido], true);
    assert.deepEqual([passo.acao, passo.proximoPasso, passo.desdeEm], ['avisar', verify.comando, verify.ts]);
  }
  const verde = evento('verify_run', { commit: HEAD_DO_PASSO, veredito: 'verdade sustentada', parcial: false }, 3);
  const passo = passoDaThread(threadDoPasso, estadoDoPasso(true), [despachoDoPasso, verify, verde], true);
  assert.deepEqual([passo.acao, passo.fase], ['despachar', 'CHECK']);
});
