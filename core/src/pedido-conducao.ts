/**
 * Pedido estreito da sessao de fase para a conducao. A sessao nao executa o comando,
 * nao aprova gate e nao assume o dono: ela apenas registra por que parou e o passo exato.
 */
import { registrarGateBloqueado } from './gates';
import { lerLedger } from './ledger';
import { dirThread, lerThread } from './thread';
import { EventoLedger, Fase, MotivoGate, OperacaoDeConducao } from './types';

export const MOTIVOS_DE_PEDIDO_A_CONDUCAO = [
  'concurrency.lease-indeterminado',
  'conducao.acao-necessaria',
] as const satisfies readonly MotivoGate[];

export type MotivoDoPedidoAConducao = typeof MOTIVOS_DE_PEDIDO_A_CONDUCAO[number];

export interface EntradaDoPedidoAConducao {
  despacho: string;
  motivo: MotivoDoPedidoAConducao;
  detalhe: string;
  comando: string;
  host: 'claude-code' | 'codex' | 'grok' | 'orkview';
}

export type FormaAutomaticaDoPedido =
  | { forma: 'fase'; fase: Extract<Fase, 'PLAN' | 'GO' | 'CHECK'>; operacao: 'phase.run' }
  | { forma: 'verify'; operacao: 'pedido.executar' }
  | { forma: 'ci'; operacao: 'pedido.executar' }
  | { forma: 'publicar'; operacao: 'pedido.executar' };

export type LeituraDoComandoDeConducao =
  | { aceita: true; pedido: FormaAutomaticaDoPedido }
  | { aceita: false; finalidade: 'externa'; detalhe: string }
  | { aceita: false; finalidade: 'recusada'; motivo: 'policy.violation'; detalhe: string };

const ACOES_DO_CONDUTOR = new Set([
  'claims retirar',
  'lease acquire',
  'lease release',
  'roadmap pegar',
  'worktree audit',
  'worktree ensure',
  'worktree sync',
  'gate request',
  'fix open',
  'fix reverify',
  'conducao atualizar',
]);

const finalidadeExterna = (detalhe: string): LeituraDoComandoDeConducao =>
  ({ aceita: false, finalidade: 'externa', detalhe });

/**
 * A gramática automática é deliberadamente menor que a gramática do CLI. O texto nunca
 * chega a um shell: só estas quatro formas exatas viram uma operação do núcleo.
 */
export function lerComandoDeConducao(comando: string, threadId: string): LeituraDoComandoDeConducao {
  const partes = comando.split(' ');
  const recusar = (detalhe: string): LeituraDoComandoDeConducao =>
    ({ aceita: false, finalidade: 'recusada', motivo: 'policy.violation', detalhe });
  if (partes.length === 5 && partes[0] === 'ork' && partes[1] === 'phase' && partes[2] === 'run' &&
      partes[3] === threadId && ['PLAN', 'GO', 'CHECK'].includes(partes[4])) {
    return { aceita: true, pedido: { forma: 'fase', fase: partes[4] as Extract<Fase, 'PLAN' | 'GO' | 'CHECK'>,
      operacao: 'phase.run' } };
  }
  if (partes.length === 3 && partes[0] === 'ork' && partes[1] === 'verify' && partes[2] === threadId) {
    return { aceita: true, pedido: { forma: 'verify', operacao: 'pedido.executar' } };
  }
  if (partes.length === 4 && partes[0] === 'ork' && partes[1] === 'ci' && partes[2] === 'prepare' && partes[3] === threadId) {
    return { aceita: true, pedido: { forma: 'ci', operacao: 'pedido.executar' } };
  }
  if (partes.length === 4 && partes[0] === 'ork' && partes[1] === 'ship' && partes[2] === 'publicar' && partes[3] === threadId) {
    return { aceita: true, pedido: { forma: 'publicar', operacao: 'pedido.executar' } };
  }
  if (partes[0] !== 'ork') return recusar('o comando não começa com ork');
  if (partes.includes('SHIP') || partes.includes('MASTER') || partes[1] === 'ship' && partes[2] !== 'publicar') {
    return recusar('SHIP, MASTER, merge, tag e release não são formas automáticas');
  }
  if (partes.some((p) => p.startsWith('ork-') && p !== threadId)) return recusar('o pedido aponta para outra thread');
  if (ACOES_DO_CONDUTOR.has(partes.slice(1, 3).join(' ')) && partes.includes(threadId)) {
    return finalidadeExterna('a ação pertence à condução externa');
  }
  if (partes.some((p) => p.startsWith('-'))) return recusar('a forma automática não aceita opções');
  return recusar('o comando não corresponde a uma forma automática exata');
}

/** Lease indeterminado e ações conhecidas do condutor nunca viram recusa terminal do executor. */
export function lerEventoDeConducao(evento: EventoLedger, threadId: string): LeituraDoComandoDeConducao {
  if (evento.motivo === 'concurrency.lease-indeterminado') {
    return finalidadeExterna('o lease indeterminado precisa ser resolvido pela condução externa');
  }
  return lerComandoDeConducao(texto(evento.comando), threadId);
}

export interface PedidoAbertoDeConducao {
  evento: EventoLedger;
  eventId: string;
  comando: string;
  despacho: string;
  fase: Fase;
  sessionId: string;
  motivo: MotivoDoPedidoAConducao;
  leitura: LeituraDoComandoDeConducao;
}

const texto = (valor: unknown): string => typeof valor === 'string' ? valor : '';

export function resultadoDoPedido(eventos: readonly EventoLedger[], pedidoEventId: string): EventoLedger | null {
  return [...eventos].reverse().find((e) => e.tipo === 'phase_result' && e.pedidoEventId === pedidoEventId &&
    (e.pedidoConducao as { executor?: { tipo?: unknown } } | undefined)?.executor?.tipo === 'nucleo') ?? null;
}

/** Primeiro pedido ainda sem resultado, na ordem append-only do ledger. */
export function pedidosAbertosDeConducao(eventos: readonly EventoLedger[], threadId: string,
  despacho?: string): PedidoAbertoDeConducao[] {
  const pedidos: PedidoAbertoDeConducao[] = [];
  const despachosInterrompidos = new Set<string>();
  for (const evento of eventos) {
    if (evento.tipo !== 'gate_blocked' || evento.thread !== threadId || evento.origem !== 'mcp.request_conduction' ||
        !MOTIVOS_DE_PEDIDO_A_CONDUCAO.includes(evento.motivo as MotivoDoPedidoAConducao)) continue;
    const eventId = texto(evento.eventId), comando = texto(evento.comando), doDespacho = texto(evento.despacho);
    if (!eventId || !comando || !doDespacho || despacho && doDespacho !== despacho || despachosInterrompidos.has(doDespacho)) continue;
    const resultado = resultadoDoPedido(eventos, eventId);
    if (resultado) {
      const efetivo = (resultado.pedidoConducao as { resultado?: { ok?: unknown } } | undefined)?.resultado;
      if (efetivo?.ok !== true) despachosInterrompidos.add(doDespacho);
      continue;
    }
    pedidos.push({ evento, eventId, comando, despacho: doDespacho, fase: texto(evento.fase) as Fase,
      sessionId: texto(evento.sessionId), motivo: evento.motivo as MotivoDoPedidoAConducao,
      leitura: lerEventoDeConducao(evento, threadId) });
  }
  return pedidos;
}

export interface ResultadoDoPedidoDeConducao {
  pedidoEventId: string;
  sessionId: string;
  fase: Fase;
  pedidoConducao: {
    contrato: 'ork.pedido-conducao/v1';
    estado: 'executado' | 'falhou' | 'recusado';
    executor: { tipo: 'nucleo'; origem: 'sessions.watch' | 'conducao.batida'; operacao: OperacaoDeConducao };
    resultado: { ok: boolean; transitorio: boolean; motivo: MotivoGate | null; detalhe: string; provaEventId: string | null };
  };
}

/** D15 mora só no phase_result; o evento nativo entra apenas por provaEventId. */
export function dadosDoResultadoDoPedido(pedido: PedidoAbertoDeConducao, entrada: {
  estado: 'executado' | 'falhou' | 'recusado'; origem: 'sessions.watch' | 'conducao.batida';
  operacao: OperacaoDeConducao; ok: boolean; motivo?: MotivoGate | null; detalhe: string; provaEventId?: string | null;
}): ResultadoDoPedidoDeConducao {
  return {
    pedidoEventId: pedido.eventId, sessionId: pedido.sessionId, fase: pedido.fase,
    pedidoConducao: { contrato: 'ork.pedido-conducao/v1', estado: entrada.estado,
      executor: { tipo: 'nucleo', origem: entrada.origem, operacao: entrada.operacao },
      resultado: { ok: entrada.ok, transitorio: false, motivo: entrada.motivo ?? null,
        detalhe: entrada.detalhe.slice(0, 400), provaEventId: entrada.provaEventId ?? null } },
  };
}

function comandoSeguro(comando: string): boolean {
  return comando.length <= 1000 && /^ork [^\s]/u.test(comando) && !/[\p{Cc}\p{Cf};|&<>`$\\()]/u.test(comando) &&
    !/\s{2,}/.test(comando) && comando.trim() === comando;
}

/** Registra uma vez, sempre correlacionado ao despacho que originou o servidor MCP filho. */
export function registrarPedidoAConducao(raiz: string, threadId: string, entrada: EntradaDoPedidoAConducao) {
  if (!MOTIVOS_DE_PEDIDO_A_CONDUCAO.includes(entrada.motivo)) throw Error('conducao.request.reason.invalid');
  if (!comandoSeguro(entrada.comando)) {
    throw Error('conducao.request.command.invalid: informe um comando ork de uma linha, sem operadores de shell');
  }
  const thread = lerThread(raiz, threadId), dir = dirThread(raiz, threadId), eventos = lerLedger(dir);
  const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' &&
    (e.identidade as { dispatchId?: unknown } | undefined)?.dispatchId === entrada.despacho).at(-1);
  if (!despacho || despacho.thread !== threadId || typeof despacho.sessionId !== 'string' || typeof despacho.fase !== 'string') {
    throw Error('conducao.request.dispatch.invalid: o servidor nao corresponde a um despacho provado desta thread');
  }
  const sessao = thread.sessoes.find(s => s.sessionId === despacho.sessionId && s.fase === despacho.fase);
  if (!sessao) throw Error('conducao.request.session.invalid: o despacho nao esta vinculado a sessao ativa da thread');
  const existente = eventos.filter(e => e.tipo === 'gate_blocked' && e.origem === 'mcp.request_conduction' &&
    e.despacho === entrada.despacho && e.motivo === entrada.motivo && e.comando === entrada.comando).at(-1);
  if (existente) return { ok: true, criado: false, eventId: existente.eventId, motivo: entrada.motivo,
    comando: entrada.comando, fase: despacho.fase, sessionId: despacho.sessionId, despacho: entrada.despacho };
  const evento = registrarGateBloqueado(dir, threadId, {
    gate: 'phase.dispatch', motivo: entrada.motivo, modo: thread.modo,
    detalhe: entrada.detalhe, correcao: entrada.comando,
    evidencia: `despacho ${entrada.despacho} da sessao ${despacho.sessionId}`,
    fase: despacho.fase, sessionId: despacho.sessionId, despachoEm: sessao.despachadaEm,
    despacho: entrada.despacho, comando: entrada.comando, origem: 'mcp.request_conduction',
    pedidoConducao: { contrato: 'ork.pedido-conducao/v1', host: entrada.host, estado: 'aberto' },
  });
  return { ok: true, criado: true, eventId: evento.eventId, motivo: entrada.motivo,
    comando: entrada.comando, fase: despacho.fase, sessionId: despacho.sessionId, despacho: entrada.despacho };
}
