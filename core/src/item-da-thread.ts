/**
 * RM-121 F6a: de qual item do roadmap é uma thread, sem rede e sem gravar nada.
 *
 * A fábrica e a leitura do time usam a mesma regra: o campo `roadmap` e, sem ele, a reserva local que aponta para a
 * thread. O item citado no nome só vale para ler o time. Ele não associa a thread ao item nem cria reserva.
 */
import { exigirItem, reservasLocais } from './roadmap-reservas';
import type { Thread } from './types';

/** `rm`, com ou sem hífen, e três dígitos, sem letra ou dígito colado antes nem dígito depois. */
const ITEM_NO_NOME = /(?<![\p{L}\p{Nd}])rm-?(\d{3})(?!\p{Nd})/giu;

/** O item da reserva local de cada thread. Quem pergunta por várias threads lê uma vez só. */
export function reservasPorThread(raiz: string, remoto?: string): Map<string, string> {
  return new Map(reservasLocais(raiz, remoto).filter((r) => r.thread).map((r) => [r.thread as string, r.item]));
}

/** O item da thread pelo campo ou pela reserva local. */
export function itemDaThread(thread: Pick<Thread, 'id' | 'roadmap'>, reservas: ReadonlyMap<string, string>): string | null {
  return thread.roadmap ?? reservas.get(thread.id) ?? null;
}

function existeNoRoadmap(raiz: string, item: string): boolean {
  try { exigirItem(raiz, item); return true; } catch { return false; }
}

/** O item da thread para ler o time: a regra acima e, sem campo nem reserva, o primeiro item citado no nome que existe. */
export function itemParaLerOTime(raiz: string, thread: Pick<Thread, 'id' | 'roadmap' | 'nome'>, remoto?: string): string | null {
  const daThread = itemDaThread(thread, reservasPorThread(raiz, remoto));
  if (daThread !== null) return daThread;
  const citados = [...thread.nome.matchAll(ITEM_NO_NOME)].map(([, numero]) => `RM-${numero}`);
  return citados.find((item) => existeNoRoadmap(raiz, item)) ?? null;
}
