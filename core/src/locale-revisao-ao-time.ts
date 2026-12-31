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

const DECIDIDO_PT: Record<Exclude<EstadoDoPedido, 'pending'>, string> = {
  approved: 'Memória aprovada. Ela já vale para o time.',
  refused: 'Memória recusada. Ela não vale para o time, e o autor pode ler o motivo.',
};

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
  /** As perguntas da decisão. As palavras são as mesmas nas duas línguas. */
  pergunta: {
    decidir: (aprovar: string, recusar: string) => `Digite \`${aprovar}\` para a memória valer para o time ou \`${recusar}\` para ela não valer. ` +
      'Qualquer outra resposta não decide nada.',
    soRecusar: (recusar: string) => 'Esta memória é obrigatória e só pode ser aprovada depois do merge do PR dela. ' +
      `Digite \`${recusar}\` para ela não valer. Qualquer outra resposta não decide nada.`,
    motivo: (limite: number) => `Escreva numa linha o motivo da recusa, de 1 a ${limite} caracteres. O autor da memória o lê.`,
  },
  /** O que aconteceu com o pedido. */
  resultado: {
    decidido: DECIDIDO_PT,
    jaDecidido: 'Este pedido já foi decidido, e a decisão é final.',
    perdida: 'A instância não confirmou a decisão. O `ork` leu o pedido de novo, sem enviar outra decisão.',
    semDecisao: 'Até esta leitura, nenhuma decisão foi gravada. Para decidir, rode o comando de novo.',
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
  pergunta: {
    decidir: (aprovar, recusar) => `Type \`${aprovar}\` to make the memory valid for the team or \`${recusar}\` to refuse it. ` +
      'Any other answer decides nothing.',
    soRecusar: (recusar) => 'This memory is mandatory and can only be approved after its PR is merged. ' +
      `Type \`${recusar}\` to refuse it. Any other answer decides nothing.`,
    motivo: (limite) => `Write the reason for the refusal in one line, from 1 to ${limite} characters. The author of the memory reads it.`,
  },
  resultado: {
    decidido: {
      approved: 'Memory approved. It is now valid for the team.',
      refused: 'Memory refused. It is not valid for the team, and the author can read the reason.',
    },
    jaDecidido: 'This request was already decided, and the decision is final.',
    perdida: 'The instance did not confirm the decision. `ork` read the request again, without sending another decision.',
    semDecisao: 'Up to this reading, no decision was recorded. To decide, run the command again.',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDaRevisao>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDaRevisao = (locale: Locale = localeAtivo()): TextosDaRevisao => TEXTOS[locale];
