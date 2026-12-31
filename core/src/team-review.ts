/**
 * RM-121 F5: a revisão da memória do time por Arquiteto e Liderança. A referência é
 * `docs/referencia/contratos/revisao-do-time-rm121.md`.
 *
 * Este módulo lê da instância os pedidos que aguardam e um pedido inteiro, confere o que leu e escreve o texto que a pessoa
 * vê. O pedido que não confere é recusado antes de qualquer texto. Os pedidos à instância não passam pela fila, e nada do
 * que foi lido é gravado em disco. O texto sai na língua ativa.
 *
 * Quem decide é uma pessoa, com a palavra digitada num terminal, fora de sessão despachada. Nenhuma opção, variável ou
 * arquivo substitui a resposta. A decisão cita o hash do pedido que a pessoa leu e é enviada uma vez só: quando a resposta
 * se perde, o `ork` lê o pedido de novo e mostra o estado.
 */
import { randomUUID } from 'node:crypto';
import { canonical } from './company-brain-contract';
import { formatarDataHoraRotulada } from './horario';
import { textosDaMarcacao } from './locale-marcacao-ao-time';
import { textosDaRevisao } from './locale-revisao-ao-time';
import { sessaoDespachada } from './runtime-ambiente';
import { emUmaLinha } from './saida-segura';
import type { OpcoesDaEntrega } from './team-delivery';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import { PayloadDoPedido, efeitoDaRecusa, hashDoPedido, montarPedido } from './team-identity-contract';
import { lerChaveDaMaquina } from './team-identity-machine';
import { TerminalDoBuilder, terminalDoProcesso } from './team-identity-publication';
import { Folha, folha, limiteDaTela, linhasDoRegistro } from './team-preview';
import { EstadoDoPedido, ListaDaRevisao, PedidoLido, pedidoLidoConfere } from './team-review-contract';
import { RespostaDoOrkmind, enviarAoOrkmind } from './team-transport';

/** Os motivos das decisões tomadas no terminal. */
export type MotivoDaDecisao =
  | 'memory.decision.dispatched-session'
  | 'memory.decision.terminal-required'
  | 'memory.decision.unconfirmed'
  | 'memory.decision.reason-missing'
  | 'memory.decision.request-altered'
  | 'memory.decision.merge-missing'
  | 'memory.decision.merge-mismatch'
  | 'memory.decision.uncertain'
  | 'memory.decision.profile-uncertain';

/** O que a pessoa digita para decidir, igual nas duas línguas. */
export const PALAVRA_APROVAR = 'aprovar';
export const PALAVRA_RECUSAR = 'recusar';
const LIMITE_DO_MOTIVO = 500;

const recusar = (motivo: MotivoDaDecisao): never => { throw new Error(motivo); };

export type OpcoesDaRevisao = Pick<OpcoesDaEntrega, 'env' | 'relogio' | 'enviar'>;

/** O que só vale para quem decide no terminal. */
export type OpcoesDaDecisao = OpcoesDaRevisao & {
  terminal?: TerminalDoBuilder;
  /** Colunas da tela. Sem ela, as do terminal deste processo. */
  largura?: number;
};

type OperacaoCom<O extends keyof PayloadDoPedido> = { [N in O]: { operacao: N; payload: PayloadDoPedido[N] } }[O];
type Leitura = OperacaoCom<'review.list' | 'review.read'>;
type Decisao = OperacaoCom<'review.approve' | 'review.refuse'>;

/** Assina o pedido, envia uma vez e devolve a resposta. */
function perguntarAInstancia(operacao: Leitura | Decisao, destino: DestinoDoTime, opcoes: OpcoesDaRevisao): RespostaDoOrkmind {
  const { env = process.env, relogio = () => new Date(), enviar = enviarAoOrkmind } = opcoes;
  const pedido = montarPedido({
    ...operacao, requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, hora: relogio(),
    personId: personIdDaInscricao(destino.inscricaoId, env), maquina: lerChaveDaMaquina(env),
  });
  return enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env });
}

/** O aceite de uma leitura. A recusa e a falta de resposta saem como `Error` com o motivo. */
function pedir(leitura: Leitura, destino: DestinoDoTime, opcoes: OpcoesDaRevisao): Extract<RespostaDoOrkmind, { tipo: 'ok' }> {
  const resposta = perguntarAInstancia(leitura, destino, opcoes);
  if (resposta.tipo !== 'ok') throw new Error(resposta.motivo);
  return resposta;
}

/** Até 50 pedidos do time que aguardam uma decisão, do mais antigo para o mais novo, e quantos existem. */
export const lerPedidosQueAguardam = (destino: DestinoDoTime, opcoes: OpcoesDaRevisao = {}): ListaDaRevisao =>
  pedir({ operacao: 'review.list', payload: { scope: 'team' } }, destino, opcoes).lista!;

/** Um pedido lido que confere. `requestHash` é o que o `ork` calculou dele, e é o que uma decisão cita. */
export interface PedidoConferido extends PedidoLido { requestHash: string }

/** Lê um pedido inteiro. Se o hash, a assinatura ou a máquina não confere, recusa, e ninguém decide sobre ele. */
export function lerPedidoDaRevisao(destino: DestinoDoTime, requestHash: string, opcoes: OpcoesDaRevisao = {}): PedidoConferido {
  const lido = pedir({ operacao: 'review.read', payload: { request_hash: requestHash } }, destino, opcoes).lido!;
  if (!pedidoLidoConfere(lido, { requestHash, tenantId: destino.tenantId, teamId: destino.timeId })) recusar('memory.decision.request-altered');
  return { ...lido, requestHash: hashDoPedido(lido.request) };
}

/* --------------------------------------------------------------- decisão */

/** Só uma pessoa, num terminal e fora de sessão despachada, vê ou decide o que aguarda. Roda antes de falar com a instância. */
function exigirPessoa({ env = process.env, terminal = terminalDoProcesso() }: OpcoesDaDecisao): TerminalDoBuilder {
  if (sessaoDespachada(env)) recusar('memory.decision.dispatched-session');
  if (!terminal.interativo) recusar('memory.decision.terminal-required');
  return terminal;
}

/** Os pedidos que aguardam, para quem está no terminal. */
export function listarNoTerminal(destino: DestinoDoTime, opcoes: OpcoesDaDecisao = {}): ListaDaRevisao {
  exigirPessoa(opcoes);
  return lerPedidosQueAguardam(destino, opcoes);
}

/** Como o pedido ficou. `pedido` é o que o `ork` leu por último, e não vem quando a instância aceitou a decisão. */
export type PedidoRevisado = { requestHash: string } & (
  | { situacao: 'decidido'; estado: Exclude<EstadoDoPedido, 'pending'> }
  /** Já estava decidido quando foi lido: ninguém respondeu nada. */
  | { situacao: 'ja-decidido'; estado: EstadoDoPedido; pedido: PedidoConferido }
  /** A decisão foi enviada, e não se sabe se este `ork` a gravou. O estado é o da leitura seguinte. */
  | { situacao: 'resposta-perdida'; estado: EstadoDoPedido; pedido: PedidoConferido }
);

/** Pede o motivo da recusa. Sem motivo, ou com um maior que o do contrato, nada é enviado. */
function perguntarMotivo(terminal: TerminalDoBuilder, tela: number): string {
  const { linhas, escrever } = folha(tela);
  escrever(textosDaRevisao().pergunta.motivo(LIMITE_DO_MOTIVO));
  const motivo = terminal.perguntar(`${linhas.join('\n')}\n> `)?.trim() ?? '';
  if (motivo === '' || [...motivo].length > LIMITE_DO_MOTIVO) recusar('memory.decision.reason-missing');
  return motivo;
}

/** Mostra o pedido inteiro e espera a palavra. Outra resposta, linha vazia ou fim da entrada não decidem. */
function perguntarDecisao(pedido: PedidoConferido, terminal: TerminalDoBuilder, opcoes: OpcoesDaDecisao): Decisao {
  const { largura = process.stderr.columns, relogio = () => new Date() } = opcoes;
  const { pergunta } = textosDaRevisao(), tela = limiteDaTela(largura), { linhas, escrever } = folha(tela);
  // Sem a evidência do merge, a instância não aprova uma obrigatória.
  const podeAprovar = pedido.request.payload.importance !== 'mandatory';
  escrever(podeAprovar ? pergunta.decidir(PALAVRA_APROVAR, PALAVRA_RECUSAR) : pergunta.soRecusar(PALAVRA_RECUSAR));
  const palavra = terminal.perguntar(`${textoDoPedido(pedido, { largura, agora: relogio() })}\n\n${linhas.join('\n')}\n> `)?.trim();
  const request_hash = pedido.requestHash;
  if (palavra === PALAVRA_RECUSAR) return { operacao: 'review.refuse', payload: { request_hash, reason: perguntarMotivo(terminal, tela) } };
  if (!podeAprovar || palavra !== PALAVRA_APROVAR) recusar('memory.decision.unconfirmed');
  return { operacao: 'review.approve', payload: { request_hash, evidence: null } };
}

/**
 * A decisão pode ter sido gravada mesmo sem o aceite. A instância usa `memory.instance.*` até para o erro do fim da
 * transação, e um motivo que o `ork` não conhece também não diz se ela gravou.
 */
const semCerteza = (resposta: Exclude<RespostaDoOrkmind, { tipo: 'ok' }>): boolean => (resposta.tipo === 'falha'
  ? resposta.motivo !== 'memory.transport.unavailable' : efeitoDaRecusa(resposta.motivo).marca === 'fica');

/**
 * Lê um pedido, mostra-o no terminal, pergunta e envia a decisão. A recusa da instância sai como `Error` com o motivo dela.
 * Sem a certeza de que a decisão foi gravada, só a leitura é feita de novo.
 */
export function revisarNoTerminal(destino: DestinoDoTime, requestHash: string, opcoes: OpcoesDaDecisao = {}): PedidoRevisado {
  const terminal = exigirPessoa(opcoes), lido = lerPedidoDaRevisao(destino, requestHash, opcoes);
  if (lido.status !== 'pending') return { requestHash, situacao: 'ja-decidido', estado: lido.status, pedido: lido };
  const decisao = perguntarDecisao(lido, terminal, opcoes);
  const resposta = perguntarAInstancia(decisao, destino, opcoes);
  if (resposta.tipo === 'ok') return { requestHash, situacao: 'decidido', estado: decisao.operacao === 'review.approve' ? 'approved' : 'refused' };
  if (!semCerteza(resposta)) throw new Error(resposta.motivo);
  let depois: PedidoConferido;
  try { depois = lerPedidoDaRevisao(destino, requestHash, opcoes); } catch { return recusar('memory.decision.uncertain'); }
  return { requestHash, situacao: 'resposta-perdida', estado: depois.status, pedido: depois };
}

/* ---------------------------------------------------------------- textos */

/** Como o texto aparece: as colunas da tela e a hora de agora, que decide se a data leva o ano. */
interface Tela { largura?: number; agora?: Date }

/** A lista dos pedidos que aguardam. O título vem de fora e fica numa linha só. */
export function textoDosQueAguardam({ total, items }: ListaDaRevisao, destino: DestinoDoTime, agora?: Date): string {
  const t = textosDaRevisao().lista, { importancias, campos } = textosDaMarcacao().previa, { tenantId, timeId } = destino;
  if (items.length === 0) return t.vazia(timeId, tenantId);
  return [
    t.aguardam(total, timeId, tenantId), ...(total > items.length ? [t.soOsPrimeiros(items.length)] : []),
    ...items.flatMap((item) => [
      `  ${item.request_hash}`,
      `    ${[t.recebido(formatarDataHoraRotulada(item.received_at, { agora })), t.autor(item.person_id), t.importancia(importancias[item.importance])].join(', ')}`,
      `    ${campos.titulo}: ${emUmaLinha(item.title)}`,
    ]),
    t.comoLer,
  ].join('\n');
}

/** O hash, o estado e a decisão, quando há. */
function escreverSituacao(pedido: PedidoConferido, { escrever, campo }: Folha, agora?: Date): void {
  const { estados, pedido: t } = textosDaRevisao(), { campos } = t, { request, decision } = pedido;
  const data = (em: string): string => formatarDataHoraRotulada(em, { agora });

  escrever(t.titulo(pedido.requestHash));
  campo(campos.recebido, data(pedido.received_at));
  campo(campos.envio, t.envios[request.operation]);
  campo(campos.estado, estados[pedido.status]);
  if (decision) {
    const { reason, evidence } = decision;
    campo(campos.quem, decision.person_id);
    campo(campos.quando, data(decision.decided_at));
    if (reason !== null) campo(campos.motivo, reason);
    if (evidence) {
      campo(campos.merge, `${evidence.host}, ${evidence.endpoint}`);
      campo(campos.commit, evidence.commit);
      campo(campos.quemFezOMerge, evidence.merged_by);
    }
  }
}

/** O pedido conferido, com a decisão, quando há, e o registro inteiro, como na prévia. Sem quebra de linha no fim. */
export function textoDoPedido(pedido: PedidoConferido, { largura, agora }: Tela = {}): string {
  const t = textosDaRevisao().pedido, limite = limiteDaTela(largura), daFolha = folha(limite), { linhas, escrever } = daFolha;
  const { payload } = pedido.request;
  escreverSituacao(pedido, daFolha, agora);
  escrever(t.confere);

  linhas.push('');
  escrever(t.foiAssinado(payload.schema));
  // Só os ids: o catálogo guardado nesta máquina pode não ser o que o autor usou.
  const doRegistro = linhasDoRegistro(payload, [], limite);
  linhas.push(...doRegistro.linhas);
  if (doRegistro.invisiveis > 0) {
    linhas.push('');
    escrever(textosDaMarcacao().previa.invisiveis(doRegistro.invisiveis));
  }
  return linhas.join('\n');
}

/** O que aconteceu com o pedido, para quem estava no terminal. Sem quebra de linha no fim. */
export function textoDoRevisado(revisado: PedidoRevisado, tela: Tela = {}): string {
  const t = textosDaRevisao().resultado;
  if (revisado.situacao === 'decidido') return t.decidido[revisado.estado];
  const daFolha = folha(limiteDaTela(tela.largura)), { linhas, escrever } = daFolha;
  if (revisado.situacao === 'ja-decidido') {
    escrever(t.jaDecidido);
    return `${textoDoPedido(revisado.pedido, tela)}\n\n${linhas.join('\n')}`;
  }
  escrever(t.perdida);
  escreverSituacao(revisado.pedido, daFolha, tela.agora);
  if (revisado.estado === 'pending') escrever(t.semDecisao);
  return linhas.join('\n');
}
