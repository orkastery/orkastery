/**
 * Gates tipados (bloco B1).
 *
 * O gate do B0 era por FASE e por MODO: decidia se o bloco pausa para o humano.
 * O gate do B1 acrescenta o MOTIVO TIPADO da reprovacao: `claims.failed`,
 * `policy.violation`, `verify.regression` e companhia, sempre do catalogo,
 * nunca por contagem de bytes ou grep no artefato.
 *
 * Regra central que atravessa o espectro de modos: o modo afrouxa a PAUSA, nunca a
 * VERIFICACAO. Por isso todo motivo tipado deste catalogo reprova em qualquer modo,
 * inclusive `#Auto`; o que o modo decide e apenas se a AUTORIZACAO espera o humano.
 */

import { EventoLedger, Fase, ModoLegado, MotivoGate, Thread } from './types';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from './ledger';
import { MODOS } from './modos';
import { dirThread, pausaNaThread } from './thread';
import { textoDoCatalogo } from './locale';
import { validarEvidenciaDoIngresso } from './hitl-ingress-receipt';
import { validarEvidenciaLocal } from './hitl-local-receipt';
import { alvoDoPedido, ehContratoDePedido, motivoDoPedido, PedidoHitlQualquer } from './hitl-contract';
import { PULSE_PT_BR } from './locale-pulse';

/** Onde um gate acontece. Uma policy declara em quais gates ela vale. */
/** RM-008 (B8): `claims.add` so avalia policy em warn; nenhum gate bloqueia o registro de claim. */
export type PontoDeGate = 'phase.dispatch' | 'verify' | 'ship' | 'claims.add' | 'claims.retirar' | 'ci.prepare';

/** O que cada motivo tipado significa, em uma linha, para a saida do CLI. */
// RM-061 (F2b): a fonte e o catalogo pt-BR (`locale-pulse.ts`), com o ingles ao lado; o texto nao muda.
export const DESCRICAO_DO_MOTIVO: Readonly<Record<MotivoGate, string>> = PULSE_PT_BR.motivos;

/**
 * Motivos que reprovam em QUALQUER modo, inclusive `#Auto`.
 *
 * Sao todos os motivos de verificacao e de policy: o modo nunca afrouxa verificacao.
 * `human.pending` e a excecao de natureza: nao e reprovacao de verdade, e espera de
 * autorizacao, e por isso existe so nos modos que pausam.
 */
export function reprovaEmTodoModo(motivo: MotivoGate): boolean {
  return motivo !== 'human.pending';
}

/** Motivos que bloqueiam a entrega. `claims.unverifiable` avisa, mas nao bloqueia. */
export function bloqueia(motivo: MotivoGate): boolean {
  return motivo !== 'claims.unverifiable';
}

export interface DadosDeGate {
  gate: PontoDeGate;
  motivo: MotivoGate;
  detalhe: string;
  /** Leitor: thread aposentada tambem reprova gate, e a tag dela sai no ledger. */
  modo: ModoLegado;
  /** Comando, arquivo ou hash que comprova a decisao. */
  evidencia?: string;
  correcao?: string;
  [extra: string]: unknown;
}

/** Registra a reprovacao tipada no ledger da thread. */
export function registrarGateBloqueado(
  dirDaThread: string,
  threadId: string,
  dados: DadosDeGate
): EventoLedger {
  return registrar(dirDaThread, threadId, TIPOS_DE_EVENTO.gateBloqueado, {
    ...dados,
    tag: MODOS[dados.modo].tag,
    significado: DESCRICAO_DO_MOTIVO[dados.motivo],
    reprovaEmTodoModo: reprovaEmTodoModo(dados.motivo),
  });
}

/** Registra a liberacao do gate, com quem autorizou e com que evidencia. */
export function registrarGateLiberado(
  dirDaThread: string,
  threadId: string,
  dados: {
    gate: PontoDeGate;
    /** Leitor: idem `DadosDeGate`. */
    modo: ModoLegado;
    autorizadoPor: string;
    evidencia: string;
    [extra: string]: unknown;
  }
): EventoLedger {
  return registrar(dirDaThread, threadId, TIPOS_DE_EVENTO.gateLiberado, {
    ...dados,
    tag: MODOS[dados.modo].tag,
  });
}

/** Linha de saida do CLI para um motivo tipado. */
export function descreverMotivo(motivo: MotivoGate, detalhe: string): string {
  return `motivo tipado: ${motivo} (${DESCRICAO_DO_MOTIVO[motivo]})\n  detalhe: ${detalhe}`;
}

/**
 * `ork gate approve`, APOSENTADO: aprovacao sem pedido e recusada. A pausa se libera pela
 * resposta ao `ork gate request`, que chega pelo ingresso humano autenticado.
 *
 * Antes da aposentadoria, era o que tornava verificavel a "autorizacao antecipada de push"
 * do `#Classic`: ela virava um evento no ledger com quem autorizou e quando, em vez de
 * memoria de conversa.
 */
export function aprovarGateHumano(
  _raiz: string,
  _threadId: string,
  _sobre: string,
  _por: string,
  _observacao?: string
): EventoLedger {
  throw new Error('aprovação cega aposentada: use ork gate request e responda ao pedido pelo ingresso humano autenticado');
}

/**
 * FX2: a FORMA do evento. Sozinha ela nunca autorizou nada de verdade.
 *
 * Esta era a checagem inteira: campos presentes e `recibo` com cara de sha256. Quem
 * conseguisse escrever uma linha no `ledger.jsonl` fabricava uma aprovacao humana que
 * `retry` e `ship` aceitavam, porque nenhum dos dois reconferia o MAC do ingresso. A forma
 * continua valendo como primeiro filtro barato; ela so nao decide mais.
 */
function formaDeAprovacao(e: EventoLedger): boolean {
  return e.tipo === TIPOS_DE_EVENTO.pausaHumana && e.estado === 'aprovado' &&
    // I-41 (T4c): as duas versoes do pedido, por lista fechada. Um `human_gate` copia o contrato
    // do pedido que respondeu; recusar v2 aqui faria a aprovacao do dono parar de valer para
    // `retry` e `ship` no dia em que o nucleo passasse a emitir v2. Contrato fora da lista
    // continua recusado, e a prova do recibo, que e quem de fato autoriza, nao muda.
    ehContratoDePedido(e.contrato) && typeof e.pedidoId === 'string' && typeof e.recibo === 'string' &&
    ((e.origem === 'telegram' || e.origem === 'native') && typeof e.mensagem === 'string' ||
      e.origem === 'mcp-local' && e.proveniencia === 'ork.mcp-elicitation/v1' && e.source === 'human' &&
      ['mcp-local:codex', 'mcp-local:claude-code', 'mcp-local:orkview'].includes(String(e.autorizadoPor)) &&
      typeof e.conexao === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(e.conexao) &&
      typeof e.solicitacao === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(e.solicitacao) &&
      /^[a-f0-9]{64}$/.test(e.recibo));
}

/**
 * FX2: a PROVA do evento, reconferida no momento em que ela autoriza.
 *
 * Cada canal ja sabia revalidar o proprio recibo durável; ninguem chamava essas funcoes no
 * caminho de `retry` e `ship`. Aqui elas passam a ser chamadas, e o custo e o certo: uma
 * aprovacao com `recibo` adulterado no ledger deixa de autorizar, mesmo com a forma
 * perfeita. As duas funcoes ja recusam por si so evento sem arquivo, sem MAC, com bytes
 * trocados no disco ou com canal trocado no ledger.
 */
export function aprovacaoHumanaProvada(raiz: string, threadId: string, e: EventoLedger): boolean {
  return formaDeAprovacao(e) && reciboHumanoConfere(raiz, threadId, e);
}

/**
 * K3.1: a mesma prova, para qualquer veredito do gate. O dossiê de decisão mostra a resposta do
 * dono só quando o recibo do ingresso confere; aprovar ou recusar não muda o que se reconfere.
 */
export function reciboHumanoConfere(raiz: string, threadId: string, e: EventoLedger): boolean {
  if (e.tipo !== TIPOS_DE_EVENTO.pausaHumana) return false;
  if (e.origem === 'telegram' || e.origem === 'native') return validarEvidenciaDoIngresso(raiz, threadId, e);
  return validarEvidenciaLocal(raiz, threadId, e);
}

/** Aprovacoes humanas ja registradas no ledger da thread, para os gates consultarem. */
export function aprovacoesHumanas(raiz: string, threadId: string): EventoLedger[] {
  return lerLedger(dirThread(raiz, threadId)).filter((e) => aprovacaoHumanaProvada(raiz, threadId, e));
}

export interface EstadoDaRatificacaoPublica {
  pedido: EventoLedger | null;
  aprovacao: EventoLedger | null;
}

export function evidenciaDaRatificacaoPublica(pedidoId: string, sobre: string): string {
  return `pedido HITL ${pedidoId}; alvo ${sobre}`;
}

export function ratificacaoPublicaNosEventos(eventos: readonly EventoLedger[], sobre: string,
  provada: (evento: EventoLedger) => boolean): EstadoDaRatificacaoPublica {
  const pedido = [...eventos].reverse().find((e) => {
    if (e.tipo !== 'hitl_requested') return false;
    const alvo = alvoDoPedido(e.pedido as PedidoHitlQualquer);
    return alvo?.tipo === 'gate' && alvo.sobre === sobre;
  }) ?? null;
  if (!pedido) return { pedido: null, aprovacao: null };
  const pedidoId = String((pedido.pedido as PedidoHitlQualquer).id);
  const aprovacao = [...eventos].reverse().find((e) => e.tipo === 'human_gate' && e.pedidoId === pedidoId &&
    e.sobre === sobre && e.estado === 'aprovado' && provada(e)) ?? null;
  return { pedido, aprovacao };
}

/** Ratificação só existe com pedido nominal e resposta aprovada cujo recibo ainda confere. */
export function ratificacaoPublica(raiz: string, threadId: string, sobre: string): EstadoDaRatificacaoPublica {
  const eventos = lerLedger(dirThread(raiz, threadId));
  return ratificacaoPublicaNosEventos(eventos, sobre, (e) => aprovacaoHumanaProvada(raiz, threadId, e));
}

// ---------------------------------------------------------------------------
// RM-120 (D2, D6, D13): a recomendacao de saida tem um domicilio so, junto da autoridade dos gates.
//
// Monitor, pulse, board, retry plan, retry, fix e doctor recomendavam `ork gate request <thread>` por conta
// propria, e o nucleo recusava esse comando fora da pausa prevista (#Auto, escalacao sem motivo). Aqui mora a
// regra: cada estado devolve so o comando que o nucleo aceita nele, com o texto do catalogo.
// ---------------------------------------------------------------------------

/** Os cinco estados em que o nucleo recomenda uma saida ao dono. */
export type EstadoDaSaida =
  /** A ultima fase de bloco com pausa no modo da thread: o pedido `human.pending`. */
  | 'pausa-prevista'
  /** `retry_escalated` registrado na fase: o pedido com `--motivo retry.max_tentativas`. */
  | 'retry-escalado'
  /** Falha com retry ainda disponivel: o `ork retry run`. */
  | 'retry-pendente'
  /** `human.pending` em fase que nao fecha bloco com pausa: redespachar ou encerrar, nunca gate. */
  | 'sem-pausa'
  /** Impedimento que so o dono resolve no terminal: o comando dele e depois o `ork retry run`. */
  | 'impedimento';

export interface SaidaAceita {
  estado: EstadoDaSaida;
  /** O comando que o nucleo aceita no estado; e o que o `comandoResposta` leva. */
  comando: string;
  /** A recomendacao para a pessoa, do catalogo, com o comando dentro. */
  texto: string;
}

/** O comando do pedido humano que o nucleo aceita no estado (`ork gate request`), ou null fora dos dois estados de gate. */
export function comandoDoPedido(threadId: string, estado: EstadoDaSaida): string | null {
  if (estado === 'pausa-prevista') return `ork gate request ${threadId}`;
  if (estado === 'retry-escalado') return `ork gate request ${threadId} --motivo retry.max_tentativas`;
  return null;
}

/** A saida aceita no estado: o comando e o texto. Somente leitura. */
export function saidaAceita(estado: EstadoDaSaida, threadId: string,
  extra: { fase?: string | null; comandoDoImpedimento?: string } = {}): SaidaAceita {
  const pedido = comandoDoPedido(threadId, estado);
  const retry = `ork retry run ${threadId}`;
  if (estado === 'pausa-prevista' || estado === 'retry-escalado') {
    const comando = pedido as string;
    return { estado, comando, texto: textoDoCatalogo((m) => estado === 'pausa-prevista'
      ? m.pulse.saida.pausaPrevista(comando) : m.pulse.saida.retryEscalado(comando)) };
  }
  if (estado === 'retry-pendente') {
    return { estado, comando: retry, texto: textoDoCatalogo((m) => m.pulse.saida.retryPendente(retry)) };
  }
  if (estado === 'impedimento') {
    const doDono = extra.comandoDoImpedimento ?? retry;
    return { estado, comando: retry, texto: textoDoCatalogo((m) => m.pulse.saida.impedimento(doDono, retry)) };
  }
  const redespacho = `ork phase run ${threadId} ${extra.fase ?? '<fase>'} --prompt "<pedido da fase>"`;
  const fechar = `ork thread close ${threadId}`;
  return { estado, comando: redespacho, texto: textoDoCatalogo((m) => m.pulse.saida.semPausa(redespacho, fechar)) };
}

/**
 * RM-120 (D3): o indice da autorizacao mais recente da nova janela de retry desta fase e motivo, ou -1.
 *
 * Vale so o `human_gate` aprovado, com `sobre` `escalacao:retry.max_tentativas`, cujo pedido o nucleo abriu com o
 * motivo `retry.max_tentativas` e cujo recibo confere. O motivo da janela e o do `retry_escalated` mais recente da
 * mesma fase antes do pedido: aprovar a escalacao de outro motivo ou de outra fase nao abre esta janela.
 *
 * GO-FIX 1 (A2): uma passada indexa o primeiro pedido de cada id com o motivo escalado vigente na fase naquele ponto;
 * a volta pelas respostas so consulta o indice, sem refazer busca e filtro por candidato.
 */
export function autorizacaoDaNovaJanela(raiz: string, threadId: string, eventos: readonly EventoLedger[], fase: Fase,
  motivo: MotivoGate): number {
  const pedidos = new Map<string, { indice: number; deRetry: boolean; escalado: unknown }>();
  let escalado: unknown;
  eventos.forEach((e, i) => {
    if (e.tipo === TIPOS_DE_EVENTO.retryEscalado && e.fase === fase) { escalado = e.motivo; return; }
    if (e.tipo !== 'hitl_requested') return;
    const pedido = e.pedido as PedidoHitlQualquer | undefined;
    if (typeof pedido?.id !== 'string' || pedidos.has(pedido.id)) return;
    pedidos.set(pedido.id, { indice: i, deRetry: motivoDoPedido(pedido) === 'retry.max_tentativas', escalado });
  });
  for (let i = eventos.length - 1; i >= 0; i--) {
    const e = eventos[i];
    if (e.tipo !== 'human_gate' || e.estado !== 'aprovado' || e.fase !== fase) continue;
    if (e.sobre !== 'escalacao:retry.max_tentativas' || typeof e.pedidoId !== 'string') continue;
    const pedido = pedidos.get(e.pedidoId);
    if (!pedido || pedido.indice >= i || !pedido.deRetry || pedido.escalado !== motivo) continue;
    if (!aprovacaoHumanaProvada(raiz, threadId, e)) continue;
    return i;
  }
  return -1;
}

/**
 * GO-FIX 1 (B1, A1): o predicado unico da escalacao de retry ativa. Ativa e o `retry_escalated` da fase e do motivo
 * registrado depois da autorizacao provada mais recente da nova janela desse mesmo motivo
 * (`autorizacaoDaNovaJanela`): a escalacao ja autorizada, ou a de outro motivo, nao e a ativa. Sem motivo, vale
 * qualquer motivo escalado na fase cuja janela ainda espera a autorizacao. Somente leitura.
 */
export function escalacaoAtiva(raiz: string, threadId: string, eventos: readonly EventoLedger[], fase: Fase,
  motivo?: MotivoGate): boolean {
  const escalados = (m?: unknown) => eventos.flatMap((e, i) =>
    e.tipo === TIPOS_DE_EVENTO.retryEscalado && e.fase === fase && (m === undefined || e.motivo === m) ? [i] : []);
  const motivos = motivo ? [motivo]
    : [...new Set(escalados().map((i) => eventos[i].motivo))].filter((m): m is MotivoGate => typeof m === 'string');
  return motivos.some((m) => {
    const desde = autorizacaoDaNovaJanela(raiz, threadId, eventos, fase, m);
    return escalados(m).some((i) => i > desde);
  });
}

/**
 * O estado de uma espera `human.pending` na fase, pelos fatos do ledger: a escalacao ativa vence (`escalacaoAtiva`),
 * depois a pausa prevista do modo; o resto e `human.pending` sem pausa. O impedimento do dono e o retry pendente sao
 * decididos por quem os conhece (o evento do impedimento e o plano do retry). Somente leitura.
 */
export function estadoDaEspera(raiz: string, thread: Thread, eventos: readonly EventoLedger[],
  fase: Fase | null): EstadoDaSaida {
  if (fase && escalacaoAtiva(raiz, thread.id, eventos, fase)) return 'retry-escalado';
  let pausa = false;
  try { pausa = !!fase && pausaNaThread(thread, fase); } catch { pausa = false; }
  return pausa ? 'pausa-prevista' : 'sem-pausa';
}
