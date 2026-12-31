/**
 * RM-121 F5: a revisão da memória do time por Arquiteto e Liderança. A referência é
 * `docs/referencia/contratos/revisao-do-time-rm121.md`.
 *
 * Este módulo lê da instância os pedidos que aguardam e um pedido inteiro, confere o que leu e escreve o texto que a pessoa
 * vê. O pedido que não confere é recusado antes de qualquer texto. Os pedidos à instância não passam pela fila, e nada do
 * que foi lido é gravado em disco. O texto sai na língua ativa.
 */
import { randomUUID } from 'node:crypto';
import { canonical } from './company-brain-contract';
import { formatarDataHoraRotulada } from './horario';
import { textosDaMarcacao } from './locale-marcacao-ao-time';
import { textosDaRevisao } from './locale-revisao-ao-time';
import { emUmaLinha } from './saida-segura';
import type { OpcoesDaEntrega } from './team-delivery';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import { PayloadDoPedido, hashDoPedido, montarPedido } from './team-identity-contract';
import { lerChaveDaMaquina } from './team-identity-machine';
import { folha, limiteDaTela, linhasDoRegistro } from './team-preview';
import { ListaDaRevisao, PedidoLido, pedidoLidoConfere } from './team-review-contract';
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

const recusar = (motivo: MotivoDaDecisao): never => { throw new Error(motivo); };

export type OpcoesDaRevisao = Pick<OpcoesDaEntrega, 'env' | 'relogio' | 'enviar'>;

type OperacaoDeLeitura = 'review.list' | 'review.read';
type Leitura = { [O in OperacaoDeLeitura]: { operacao: O; payload: PayloadDoPedido[O] } }[OperacaoDeLeitura];

/** Assina o pedido, espera a resposta e devolve o aceite. A recusa e a falta de resposta saem como `Error` com o motivo. */
function pedir(leitura: Leitura, destino: DestinoDoTime, opcoes: OpcoesDaRevisao): Extract<RespostaDoOrkmind, { tipo: 'ok' }> {
  const { env = process.env, relogio = () => new Date(), enviar = enviarAoOrkmind } = opcoes;
  const pedido = montarPedido({
    ...leitura, requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, hora: relogio(),
    personId: personIdDaInscricao(destino.inscricaoId, env), maquina: lerChaveDaMaquina(env),
  });
  const resposta = enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env });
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

/* ---------------------------------------------------------------- textos */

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

/** O pedido conferido, com a decisão, quando há, e o registro inteiro, como na prévia. Sem quebra de linha no fim. */
export function textoDoPedido(pedido: PedidoConferido, { largura, agora }: { largura?: number; agora?: Date } = {}): string {
  const { estados, pedido: t } = textosDaRevisao(), { campos } = t, { request, decision } = pedido;
  const limite = limiteDaTela(largura), { linhas, escrever, campo } = folha(limite);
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
  escrever(t.confere);

  linhas.push('');
  escrever(t.foiAssinado(request.payload.schema));
  // Só os ids: o catálogo guardado nesta máquina pode não ser o que o autor usou.
  const doRegistro = linhasDoRegistro(request.payload, [], limite);
  linhas.push(...doRegistro.linhas);
  if (doRegistro.invisiveis > 0) {
    linhas.push('');
    escrever(textosDaMarcacao().previa.invisiveis(doRegistro.invisiveis));
  }
  return linhas.join('\n');
}
