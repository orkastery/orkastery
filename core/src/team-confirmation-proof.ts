/**
 * RM-121 F4: a prova de que uma pessoa confirmou uma memória depois da prévia.
 *
 * A prova vale uma vez, só no processo que a emitiu, e só para o registro, o tenant e o time confirmados. Ela não vai
 * para o disco: nenhum arquivo escrito à mão a substitui. Quem emite é a confirmação, e quem consome é a função que põe
 * a memória na fila.
 */

export type MotivoDaProva = 'memory.confirmation.required';

/** O que a pessoa confirmou. `registroSha256` é o SHA-256 do JSON canônico do registro. */
export interface MemoriaConfirmada { registroSha256: string; tenantId: string; timeId: string }

declare const marca: unique symbol;
/** Um objeto vazio: o que ele prova fica só no mapa deste módulo. */
export interface ProvaDaConfirmacao { readonly [marca]: true }

const provas = new WeakMap<object, MemoriaConfirmada>();
const recusar = (motivo: MotivoDaProva): never => { throw new Error(motivo); };

/** Só a confirmação chama, depois da resposta da pessoa. */
export function emitirProva({ registroSha256, tenantId, timeId }: MemoriaConfirmada): ProvaDaConfirmacao {
  const prova = Object.freeze({}) as ProvaDaConfirmacao;
  provas.set(prova, { registroSha256, tenantId, timeId });
  return prova;
}

/** Tira a prova do mapa antes de conferir: a que foi recusada também não vale de novo. */
export function consumirProva(prova: unknown, memoria: MemoriaConfirmada): void {
  const confirmada = provas.get(prova as object);
  provas.delete(prova as object);
  if (!confirmada) return recusar('memory.confirmation.required');
  if (confirmada.registroSha256 !== memoria.registroSha256) recusar('memory.confirmation.required');
  if (confirmada.tenantId !== memoria.tenantId || confirmada.timeId !== memoria.timeId) recusar('memory.confirmation.required');
}
