/**
 * RM-121 F5: os textos das telas da revisão da memória do time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Hash, tenant, time, `person_id` e o que está no registro são dados e saem iguais nas duas línguas. Os nomes dos campos do
 * registro e das importâncias são os de `locale-marcacao-ao-time.ts`, e os motivos, os de `locale-envio-ao-time.ts`.
 */
import { Locale, localeAtivo } from './locale';
import type { EstadoDoPedido, PedidoComMemoria } from './team-review-contract';

const ESTADOS_PT: Record<EstadoDoPedido, string> = { pending: 'aguardando', approved: 'valendo', refused: 'recusada' };
const ENVIOS_PT: Record<PedidoComMemoria['operation'], string> = { 'memory.submit': 'para a revisão', 'memory.write': 'gravação direta' };

const PT = {
  estados: ESTADOS_PT,
  /** Os pedidos que aguardam uma decisão. */
  lista: {
    aguardam: (n: number, time: string, tenant: string) =>
      `${n} ${n === 1 ? 'pedido aguarda' : 'pedidos aguardam'} a revisão do time ${time}, no tenant ${tenant}`,
    vazia: (time: string, tenant: string) => `Nenhum pedido aguarda a revisão do time ${time}, no tenant ${tenant}.`,
    soOsPrimeiros: (n: number) => `A lista mostra os ${n} mais antigos.`,
    recebido: (quando: string) => `recebido em ${quando}`,
    autor: (personId: string) => `de ${personId}`,
    importancia: (nome: string) => `importância ${nome}`,
    comoLer: 'Para ler um pedido e decidir, rode `ork memory time revisar <request_hash>`.',
  },
  /** Um pedido lido da instância, já conferido. */
  pedido: {
    titulo: (requestHash: string) => `Pedido ${requestHash}`,
    confere: 'O hash, a assinatura e a máquina deste pedido conferem.',
    campos: {
      recebido: 'recebido em', envio: 'envio', estado: 'estado', quem: 'decidido por', quando: 'decidido em', motivo: 'motivo',
      merge: 'PR do merge', commit: 'commit', quemFezOMerge: 'merge feito por',
    },
    envios: ENVIOS_PT,
    foiAssinado: (contrato: string) => `Foi assinado, no contrato ${contrato}:`,
  },
};

export type TextosDaRevisao = typeof PT;

const EN: TextosDaRevisao = {
  estados: { pending: 'waiting', approved: 'valid', refused: 'refused' },
  lista: {
    aguardam: (n, time, tenant) => `${n} ${n === 1 ? 'request waits' : 'requests wait'} for the review of team ${time}, in tenant ${tenant}`,
    vazia: (time, tenant) => `No request waits for the review of team ${time}, in tenant ${tenant}.`,
    soOsPrimeiros: (n) => `The list shows the ${n} oldest ones.`,
    recebido: (quando) => `received on ${quando}`,
    autor: (personId) => `from ${personId}`,
    importancia: (nome) => `importance ${nome}`,
    comoLer: 'To read a request and decide, run `ork memory time revisar <request_hash>`.',
  },
  pedido: {
    titulo: (requestHash) => `Request ${requestHash}`,
    confere: 'The hash, the signature and the machine of this request match.',
    campos: {
      recebido: 'received on', envio: 'submission', estado: 'state', quem: 'decided by', quando: 'decided on', motivo: 'reason',
      merge: 'merged PR', commit: 'commit', quemFezOMerge: 'merged by',
    },
    envios: { 'memory.submit': 'for review', 'memory.write': 'direct write' },
    foiAssinado: (contrato) => `Was signed, under contract ${contrato}:`,
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDaRevisao>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDaRevisao = (locale: Locale = localeAtivo()): TextosDaRevisao => TEXTOS[locale];
