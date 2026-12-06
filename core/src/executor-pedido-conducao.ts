import { bytesAnterioresDoBundle, commitProvaBundle, destinoDoBundle, prepararBundleDaThread,
  restaurarBytesDoBundle } from './ci';
import { lerLedger, registrar } from './ledger';
import {
  dadosDoResultadoDoPedido, FormaAutomaticaDoPedido, PedidoAbertoDeConducao, pedidosAbertosDeConducao,
} from './pedido-conducao';
import { ManifestoCarregado } from './manifest';
import { destinoAutomaticoDaFase, DestinoAutomaticoDaFase, OpcoesRun, ResultadoRun, rodarFase } from './phase';
import { comConducao, conducaoDaThread, ErroDeConducao, pedidoDeConducaoDoExecutor, PRAZO_DA_RESERVA_MS,
  tomarConducao, TomadaDeConducao } from './conducao';
import { Publicacao, publicarEntrega } from './ship-publicar';
import { dirThread, lerThread, pedidoDaThread } from './thread';
import { CanalDeConducao, EventoLedger, Fase, MotivoGate, OperacaoDeConducao, Thread } from './types';
import { commitReal, verificar, verifyRunSustentado } from './verify';
import { ErroDaFilaPesada } from './fila-pesada';
import { executarCommitMcpNoProcesso, PedidoCommitMcp, ResultadoCommitMcp } from './mcp-git';

export interface EfeitoDoPedido {
  ok: boolean;
  detalhe: string;
  motivo?: MotivoGate | null;
  provaEventId?: string | null;
  transitorio?: MotivoTransitorioDoPedido;
}

export type MotivoTransitorioDoPedido = MotivoGate | 'concurrency.limite' | 'fila-pesada.ocupada';

export interface OpcoesDoExecutorDePedido {
  origem: 'sessions.watch' | 'conducao.batida';
  /** Ponta atual da worktree, lida uma vez pelo chamador. */
  head: string;
  faseAtual: Fase;
  /** Próxima fase autorizada por passoDaThread; null mantém a forma Fase aberta. Ausente preserva o contrato legado. */
  faseElegivel?: Fase | null;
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

type ResultadoMinimoDoDespacho = Pick<ResultadoRun, 'bloqueado' | 'motivo' | 'erro' | 'sessionId' | 'idempotente'>;

export interface PortasDaFaseDoPedido {
  lerThread: (raiz: string, threadId: string) => Thread;
  lerPedido: typeof pedidoDaThread;
  escolherDestino: (carregado: ManifestoCarregado, thread: Thread, fase: Fase) => DestinoAutomaticoDaFase | null;
  despachar: (carregado: ManifestoCarregado, threadId: string, opcoes: OpcoesRun) => ResultadoMinimoDoDespacho;
  prova: (raiz: string, threadId: string, sessionId: string | null) => string | null;
}

export const canalDoPedido = (pedido: PedidoAbertoDeConducao): CanalDeConducao => {
  const host = String((pedido.evento.pedidoConducao as { host?: unknown } | undefined)?.host ?? 'mcp');
  return host === 'claude-code' || host === 'codex' || host === 'grok' ? host : 'mcp';
};

function transitorioDaExecucao(e: unknown): EfeitoDoPedido | null {
  if (e instanceof ErroDaFilaPesada) return { ok: false, detalhe: e.message, transitorio: e.recusa.motivo };
  if (e instanceof ErroDeConducao) return { ok: false, detalhe: e.message, transitorio: 'conducao.em-andamento' };
  return null;
}

/** Verify do pedido sob a tomada estreita pedido.executar e sem espera silenciosa pela fila. */
export function executarFormaVerify(carregado: ManifestoCarregado, pedido: PedidoAbertoDeConducao,
  executar: typeof verificar = verificar): EfeitoDoPedido {
  try {
    const resultado = executar(carregado, pedido.evento.thread, { operacao: 'pedido.executar',
      conducao: { canal: canalDoPedido(pedido), correlacao: pedido.eventId, filaPesada: { esperarMs: 0 } } });
    const prova = [...lerLedger(dirThread(carregado.raiz, pedido.evento.thread))].reverse()
      .find((e) => e.tipo === 'verify_run' && Date.parse(e.ts) > Date.parse(pedido.evento.ts) && e.commit === resultado.commit);
    return { ok: resultado.ok, motivo: resultado.ok ? null : resultado.motivos[0] ?? 'verify.failed',
      detalhe: resultado.ok ? 'verify concluído com verdade sustentada' : `verify reprovado: ${resultado.motivos.join(', ')}`,
      provaEventId: prova?.eventId ? String(prova.eventId) : null };
  } catch (e) { return transitorioDaExecucao(e) ?? { ok: false, motivo: 'runtime.unavailable', detalhe: (e as Error).message }; }
}

/**
 * O preparo do bundle é efeito intermediário. O pedido de CI só termina quando o
 * commit exclusivo do bundle aparece no ledger, conferido por provaNativaDoPedido.
 */
export interface PortasDaFormaCi {
  destino: typeof destinoDoBundle;
  head: typeof commitReal;
  preparar: typeof prepararBundleDaThread;
  commit: (raiz: string, pedido: PedidoCommitMcp) => ResultadoCommitMcp;
  lerEventos: (raiz: string, threadId: string) => EventoLedger[];
  bytesAnteriores: typeof bytesAnterioresDoBundle;
  restaurarBytes: typeof restaurarBytesDoBundle;
  sobTomada: typeof comConducao;
}

const portasPadraoDaFormaCi = (): PortasDaFormaCi => ({
  destino: destinoDoBundle,
  head: commitReal,
  preparar: prepararBundleDaThread,
  commit: (raiz, pedido) => executarCommitMcpNoProcesso(raiz, pedido),
  lerEventos: (raiz, threadId) => lerLedger(dirThread(raiz, threadId)),
  bytesAnteriores: bytesAnterioresDoBundle,
  restaurarBytes: restaurarBytesDoBundle,
  sobTomada: comConducao,
});

export function executarFormaCi(carregado: ManifestoCarregado, pedido: PedidoAbertoDeConducao,
  portas: Partial<PortasDaFormaCi> = {}): EfeitoDoPedido {
  try {
    const p = { ...portasPadraoDaFormaCi(), ...portas }, threadId = pedido.evento.thread;
    return p.sobTomada(carregado.raiz, threadId, pedidoDeConducaoDoExecutor({ canal: canalDoPedido(pedido),
      correlacao: pedido.eventId, identidade: null, prazoMs: PRAZO_DA_RESERVA_MS }), () => {
      const destino = p.destino(carregado, threadId), head = p.head(destino);
      const anteriores = p.bytesAnteriores(destino, threadId);
      try {
        const preparo = p.preparar(carregado, threadId, { mcp: { expectedHead: head } });
        const commit = p.commit(carregado.raiz, { threadId, expectedHead: head, paths: [preparo.arquivo],
          mensagem: `ci(${threadId}): bundle derivado` });
        if (!commit.ok || !commit.commit) throw new Error(commit.erro ?? 'mcp.git.operation.failed');
        const prova = [...p.lerEventos(carregado.raiz, threadId)].reverse().find((e) =>
          e.tipo === 'mcp_git_committed' && e.commit === commit.commit && commitProvaBundle(e, threadId, pedido.evento.ts));
        if (!prova?.eventId) throw new Error('ci.bundle.commit.proof-missing');
        return { ok: true, detalhe: 'bundle preparado e commitado pelo caminho guardado',
          provaEventId: String(prova.eventId) };
      } catch (e) {
        if (p.head(destino) === head) p.restaurarBytes(destino, threadId, anteriores);
        throw e;
      }
    });
  } catch (e) { return transitorioDaExecucao(e) ?? { ok: false, motivo: 'runtime.unavailable', detalhe: (e as Error).message }; }
}

export interface PortasDasFormasDoPedido {
  ci?: Partial<PortasDaFormaCi>;
  publicar?: Partial<PortasDaPublicacaoDoPedido>;
}

/** A forma fechada usada pela batida; nenhuma string do pedido chega a um shell. */
export function executarFormaDoPedido(carregado: ManifestoCarregado, forma: FormaAutomaticaDoPedido,
  pedido: PedidoAbertoDeConducao, portas: PortasDasFormasDoPedido = {}): EfeitoDoPedido {
  if (forma.forma === 'fase') return executarFormaDeFase(carregado, forma, pedido);
  if (forma.forma === 'verify') return executarFormaVerify(carregado, pedido);
  if (forma.forma === 'ci') return executarFormaCi(carregado, pedido, portas.ci);
  return executarFormaPublicar(carregado, pedido, portas.publicar);
}

const portasPadraoDaFase = (): PortasDaFaseDoPedido => ({
  lerThread,
  lerPedido: pedidoDaThread,
  escolherDestino: destinoAutomaticoDaFase,
  despachar: rodarFase,
  prova: (raiz, threadId, sessionId) => {
    const evento = [...lerLedger(dirThread(raiz, threadId))].reverse()
      .find((e) => e.tipo === 'phase_dispatch' && (!sessionId || e.sessionId === sessionId));
    return evento?.eventId ? String(evento.eventId) : null;
  },
});

/** Executa a forma Fase com o pedido imutável da thread e deixa o lease a cargo de `rodarFase`. */
export function executarFormaDeFase(carregado: ManifestoCarregado, forma: Extract<FormaAutomaticaDoPedido, { forma: 'fase' }>,
  pedido: PedidoAbertoDeConducao, portas: Partial<PortasDaFaseDoPedido> = {}): EfeitoDoPedido {
  const p = { ...portasPadraoDaFase(), ...portas };
  const thread = p.lerThread(carregado.raiz, pedido.evento.thread);
  const guardado = p.lerPedido(carregado.raiz, thread);
  if (!guardado) return { ok: false, motivo: 'policy.violation', detalhe: 'a thread não tem pedido guardado' };
  const destino = p.escolherDestino(carregado, thread, forma.fase);
  if (!destino) return { ok: false, motivo: 'runtime.autoconferencia',
    detalhe: 'o CHECK exige destino diferente do GO e nenhum fallback utilizável foi encontrado' };
  const resultado = p.despachar(carregado, thread.id, { fase: forma.fase, prompt: guardado.texto, ...destino,
    canal: canalDoPedido(pedido), correlacao: pedido.eventId, baselinePeloDespacho: false });
  if (resultado.bloqueado || !resultado.sessionId) {
    const motivo = resultado.motivo;
    if (motivo && ['concurrency.limite', 'baseline.pendente', 'conducao.em-andamento',
      'concurrency.lease-indeterminado'].includes(motivo)) {
      return { ok: false, transitorio: motivo as MotivoTransitorioDoPedido,
        detalhe: resultado.erro ?? `despacho aguardando (${motivo})` };
    }
    return { ok: false,
      motivo: motivo ? motivo as MotivoGate : 'runtime.unavailable',
      detalhe: resultado.erro ?? `despacho recusado (${motivo ?? 'sem sessão'})` };
  }
  return { ok: true, detalhe: resultado.idempotente ? 'o despacho já estava em andamento' : 'fase despachada',
    provaEventId: p.prova(carregado.raiz, thread.id, resultado.sessionId) };
}

export interface PortasDaPublicacaoDoPedido {
  conduzida: typeof conducaoDaThread;
  tomar: (raiz: string, threadId: string, pedido: Parameters<typeof tomarConducao>[2]) => TomadaDeConducao;
  publicar: (carregado: ManifestoCarregado, threadId: string, identidade: string) => Publicacao;
  prova: (raiz: string, threadId: string, depoisDe: string) => string | null;
}

const portasPadraoDaPublicacao = (): PortasDaPublicacaoDoPedido => ({
  conduzida: conducaoDaThread,
  tomar: tomarConducao,
  publicar: (carregado, threadId, identidade) => publicarEntrega(carregado, threadId, { identidadeDoExecutor: identidade }),
  prova: (raiz, threadId, depoisDe) => {
    const evento = [...lerLedger(dirThread(raiz, threadId))].reverse()
      .find((e) => e.tipo === 'ship_published' && Date.parse(e.ts) > Date.parse(depoisDe));
    return evento?.eventId ? String(evento.eventId) : null;
  },
});

/** Publica somente dentro da tomada `pedido.executar`; sessão ou reserva já presente permanece intacta. */
export function executarFormaPublicar(carregado: ManifestoCarregado, pedido: PedidoAbertoDeConducao,
  portas: Partial<PortasDaPublicacaoDoPedido> = {}): EfeitoDoPedido {
  const p = { ...portasPadraoDaPublicacao(), ...portas }, threadId = pedido.evento.thread;
  if (p.conduzida(carregado.raiz, threadId)) {
    return { ok: false, detalhe: 'a thread já tem condução viva', transitorio: 'conducao.em-andamento' };
  }
  const tomada = p.tomar(carregado.raiz, threadId, pedidoDeConducaoDoExecutor({ canal: canalDoPedido(pedido),
    correlacao: pedido.eventId, prazoMs: PRAZO_DA_RESERVA_MS }));
  if (!tomada.ok) return { ok: false, detalhe: 'a condução ficou ocupada', transitorio: 'conducao.em-andamento' };
  try {
    const publicacao = p.publicar(carregado, threadId, tomada.identidade);
    if (publicacao.acao === 'recusada') return { ok: false, motivo: publicacao.motivo ?? 'runtime.unavailable', detalhe: publicacao.detalhe };
    return { ok: true, detalhe: publicacao.detalhe,
      provaEventId: p.prova(carregado.raiz, threadId, pedido.evento.ts) };
  } finally { tomada.liberar(); }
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
    if (pedido.leitura.finalidade === 'externa') {
      return { estado: 'transitorio', pedido,
        motivo: pedido.motivo === 'concurrency.lease-indeterminado'
          ? 'concurrency.lease-indeterminado' : 'conducao.acao-necessaria' };
    }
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
  if (forma.forma === 'fase' && opcoes.faseElegivel === null) {
    return { estado: 'transitorio', pedido, motivo: 'conducao.em-andamento' };
  }
  const faseEsperada = opcoes.faseElegivel === undefined ? opcoes.faseAtual : opcoes.faseElegivel;
  if (forma.forma === 'fase' && forma.fase !== faseEsperada) {
    return { estado: 'resultado', pedido, resultado: gravar(dadosDoResultadoDoPedido(pedido, {
      estado: 'recusado', origem: opcoes.origem, operacao: 'phase.run', ok: false, motivo: 'policy.violation',
      detalhe: `a fase pedida ${forma.fase} diverge da fase atual ${opcoes.faseAtual}`,
    })) };
  }
  let efeito: EfeitoDoPedido;
  try { efeito = opcoes.executar(forma, pedido); }
  catch (e) { efeito = { ok: false, motivo: 'runtime.unavailable', detalhe: (e as Error).message }; }
  if (efeito.transitorio) return { estado: 'transitorio', pedido, motivo: efeito.transitorio };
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
