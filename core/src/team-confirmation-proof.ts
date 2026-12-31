/**
 * RM-121 F4: a prova de que uma pessoa confirmou uma memória depois da prévia.
 *
 * A prova vale uma vez, só no processo que a emitiu, e só para o registro, o tenant, o time, a operação e o destino do PR
 * confirmados. Ela não vai para o disco: nenhum arquivo escrito à mão a substitui. Quem emite é a confirmação, e quem
 * consome é a função que põe a memória na fila.
 */
import { canonical } from './company-brain-contract';
import type { DestinoDoPr, PedidoDeMemoria } from './team-queue';

export type MotivoDaProva = 'memory.confirmation.required';

/** O que a pessoa confirmou. `registroSha256` é o SHA-256 do JSON canônico do registro. */
export interface MemoriaConfirmada {
  registroSha256: string; tenantId: string; timeId: string;
  /** Sem ela, `memory.submit`. */
  operacao?: PedidoDeMemoria['operation'];
  /** O PR que a prévia mostrou. Sem ele, nenhum. */
  pr?: DestinoDoPr | null;
}

declare const marca: unique symbol;
/** Um objeto vazio: o que ele prova fica só no mapa deste módulo. */
export interface ProvaDaConfirmacao { readonly [marca]: true }

/** O destino do PR vira texto aqui, para que uma mudança no objeto depois da resposta não mude o que foi confirmado. */
const completar = ({ registroSha256, tenantId, timeId, operacao = 'memory.submit', pr = null }: MemoriaConfirmada) =>
  ({ registroSha256, tenantId, timeId, operacao, pr: canonical(pr) });

const provas = new WeakMap<object, ReturnType<typeof completar>>();
const recusar = (motivo: MotivoDaProva): never => { throw new Error(motivo); };

/** Só a confirmação chama, depois da resposta da pessoa. */
export function emitirProva(memoria: MemoriaConfirmada): ProvaDaConfirmacao {
  const prova = Object.freeze({}) as ProvaDaConfirmacao;
  provas.set(prova, completar(memoria));
  return prova;
}

/** Tira a prova do mapa antes de conferir: a que foi recusada também não vale de novo. */
export function consumirProva(prova: unknown, memoria: MemoriaConfirmada): void {
  const confirmada = provas.get(prova as object);
  provas.delete(prova as object);
  if (!confirmada) return recusar('memory.confirmation.required');
  if (confirmada.registroSha256 !== memoria.registroSha256) recusar('memory.confirmation.required');
  if (confirmada.tenantId !== memoria.tenantId || confirmada.timeId !== memoria.timeId) recusar('memory.confirmation.required');
  const { operacao, pr } = completar(memoria);
  if (confirmada.operacao !== operacao) recusar('memory.confirmation.required');
  if (confirmada.pr !== pr) recusar('memory.confirmation.required');
}
