import { commitProvaBundle } from './ci';
import { lerLedger, registrar } from './ledger';
import {
  dadosDoResultadoDoPedido, FormaAutomaticaDoPedido, PedidoAbertoDeConducao, pedidosAbertosDeConducao,
} from './pedido-conducao';
import { dirThread, lerThread } from './thread';
import { EventoLedger, Fase, MotivoGate, OperacaoDeConducao } from './types';
import { verifyRunSustentado } from './verify';

export interface EfeitoDoPedido {
  ok: boolean;
  detalhe: string;
  motivo?: MotivoGate | null;
  provaEventId?: string | null;
}

export type MotivoTransitorioDoPedido = MotivoGate | 'concurrency.limite' | 'fila-pesada.ocupada';

export interface OpcoesDoExecutorDePedido {
  origem: 'sessions.watch' | 'conducao.batida';
  /** Ponta atual da worktree, lida uma vez pelo chamador. */
  head: string;
  faseAtual: Fase;
  /** Barreiras transitórias não escrevem phase_result. */
  transitorio?: () => MotivoTransitorioDoPedido | null;
  executar: (forma: FormaAutomaticaDoPedido, pedido: PedidoAbertoDeConducao) => EfeitoDoPedido;
  registrarResultado?: (dados: ReturnType<typeof dadosDoResultadoDoPedido>) => EventoLedger;
}

export type ResultadoDaExecucaoDoPedido =
  | { estado: 'sem-pedido' }
  | { estado: 'transitorio'; pedido: PedidoAbertoDeConducao; motivo: MotivoTransitorioDoPedido }
  | { estado: 'resultado'; pedido: PedidoAbertoDeConducao; resultado: EventoLedger | ReturnType<typeof dadosDoResultadoDoPedido> };

const depois = (evento: EventoLedger, pedido: PedidoAbertoDeConducao): boolean =>
  Date.parse(evento.ts) > Date.parse(pedido.evento.ts);

/** Efeito nativo já gravado ganha antes da regra de fase divergente e nunca é repetido. */
export function provaNativaDoPedido(eventos: readonly EventoLedger[], pedido: PedidoAbertoDeConducao,
  forma: FormaAutomaticaDoPedido, head: string): EventoLedger | null {
  const candidatos = eventos.filter((evento) => depois(evento, pedido));
  if (forma.forma === 'fase') {
    return candidatos.find((e) => e.tipo === 'phase_dispatch' && e.thread === pedido.evento.thread && e.fase === forma.fase) ?? null;
  }
  if (forma.forma === 'verify') return candidatos.find((e) => verifyRunSustentado(e, { depoisDe: pedido.evento.ts, commit: head })) ?? null;
  if (forma.forma === 'ci') return candidatos.find((e) => commitProvaBundle(e, pedido.evento.thread, pedido.evento.ts)) ?? null;
  return candidatos.find((e) => e.tipo === 'ship_published') ?? null;
}

function operacao(forma: FormaAutomaticaDoPedido): OperacaoDeConducao {
  return forma.forma === 'fase' ? 'phase.run' : 'pedido.executar';
}

/**
 * Consome no máximo o primeiro pedido aberto. A função é síncrona por desenho da batida;
 * efeitos demorados continuam sob os contratos de condução e fila que o chamador fornece.
 */
export function executarPrimeiroPedido(eventos: readonly EventoLedger[], threadId: string,
  opcoes: OpcoesDoExecutorDePedido): ResultadoDaExecucaoDoPedido {
  const pedido = pedidosAbertosDeConducao(eventos, threadId)[0];
  if (!pedido) return { estado: 'sem-pedido' };
  const gravar = (dados: ReturnType<typeof dadosDoResultadoDoPedido>) => opcoes.registrarResultado?.(dados) ?? dados;
  if (!pedido.leitura.aceita) {
    return { estado: 'resultado', pedido, resultado: gravar(dadosDoResultadoDoPedido(pedido, {
      estado: 'recusado', origem: opcoes.origem, operacao: 'pedido.executar', ok: false,
      motivo: pedido.leitura.motivo, detalhe: pedido.leitura.detalhe,
    })) };
  }
  const forma = pedido.leitura.pedido;
  const prova = provaNativaDoPedido(eventos, pedido, forma, opcoes.head);
  if (prova) {
    return { estado: 'resultado', pedido, resultado: gravar(dadosDoResultadoDoPedido(pedido, {
      estado: 'executado', origem: opcoes.origem, operacao: operacao(forma), ok: true,
      detalhe: 'efeito nativo reconciliado', provaEventId: String(prova.eventId ?? '') || null,
    })) };
  }
  const transitorio = opcoes.transitorio?.() ?? null;
  if (transitorio) return { estado: 'transitorio', pedido, motivo: transitorio };
  if (forma.forma === 'fase' && forma.fase !== opcoes.faseAtual) {
    return { estado: 'resultado', pedido, resultado: gravar(dadosDoResultadoDoPedido(pedido, {
      estado: 'recusado', origem: opcoes.origem, operacao: 'phase.run', ok: false, motivo: 'policy.violation',
      detalhe: `a fase pedida ${forma.fase} diverge da fase atual ${opcoes.faseAtual}`,
    })) };
  }
  let efeito: EfeitoDoPedido;
  try { efeito = opcoes.executar(forma, pedido); }
  catch (e) { efeito = { ok: false, motivo: 'runtime.unavailable', detalhe: (e as Error).message }; }
  return { estado: 'resultado', pedido, resultado: gravar(dadosDoResultadoDoPedido(pedido, {
    estado: efeito.ok ? 'executado' : 'falhou', origem: opcoes.origem, operacao: operacao(forma), ok: efeito.ok,
    motivo: efeito.ok ? null : efeito.motivo ?? 'runtime.unavailable', detalhe: efeito.detalhe,
    provaEventId: efeito.provaEventId ?? null,
  })) };
}

/** Adaptador do estado canônico, usado pela batida e pelo observador. */
export function executarPedidoDaThread(raiz: string, threadId: string,
  opcoes: Omit<OpcoesDoExecutorDePedido, 'faseAtual' | 'registrarResultado'>): ResultadoDaExecucaoDoPedido {
  const thread = lerThread(raiz, threadId), dir = dirThread(raiz, threadId), eventos = lerLedger(dir);
  return executarPrimeiroPedido(eventos, threadId, { ...opcoes, faseAtual: thread.faseAtual,
    registrarResultado: (dados) => registrar(dir, threadId, 'phase_result', dados as unknown as Record<string, unknown>) });
}
