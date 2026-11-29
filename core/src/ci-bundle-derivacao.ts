/** Contrato leve da origem local do bundle, sem importar diretamente o runner ou o grafo do MCP. */
import { claimsSha256DasAtivas, impressaoDosComandos } from './recibo-prova';
import type { Claim, EventoLedger } from './types';

export const CONTRATO_DERIVACAO_BUNDLE_CI = 'ork.ci-bundle-derivacao/v1' as const;

export interface DerivacaoDoBundleCi {
  contrato: typeof CONTRATO_DERIVACAO_BUNDLE_CI;
  thread: string;
  head: string;
  verifyRun: string;
  claimsSha256: string;
}

export type CausaDaRodadaVigente = 'ausente' | 'reprovada' | 'parcial' | 'sem-recibo' | 'head' | 'claims';

export type ResultadoDaRodadaVigente =
  | { ok: true; derivacao: DerivacaoDoBundleCi }
  | { ok: false; causa: CausaDaRodadaVigente; commit: string | null };

interface EntradaDaRodadaVigente {
  thread: string;
  eventos: readonly EventoLedger[];
  claims: readonly Claim[];
  head: string;
}

/** A lista executada precisa cobrir exatamente as claims ativas e os comandos atuais. */
export function listaExecutadaCobreAsClaims(rodada: EventoLedger, claims: readonly Claim[]): boolean {
  if (!Array.isArray(rodada.claims)) return false;
  const ativas = claims.filter((claim) => claim.estado !== 'retirada');
  const porId = new Map(ativas.map((claim) => [claim.id, claim]));
  const executadas = rodada.claims as Array<Record<string, unknown>>;
  if (executadas.length !== porId.size) return false;
  const ids = new Set<string>();
  for (const executada of executadas) {
    if (typeof executada.id !== 'string' || ids.has(executada.id)) return false;
    ids.add(executada.id);
    const claim = porId.get(executada.id);
    if (!claim || executada.verificarSha256 !== impressaoDosComandos(claim.verificar)) return false;
  }
  return ids.size === porId.size;
}

/** O recibo e a lista executada precisam representar as mesmas claims ativas de agora. */
export function coberturaDasClaims(rodada: EventoLedger, claims: readonly Claim[]): boolean {
  const recibo = rodada.recibo as Record<string, unknown> | undefined;
  return recibo?.claimsSha256 === claimsSha256DasAtivas(claims) && listaExecutadaCobreAsClaims(rodada, claims);
}

/** Uma unica regra decide se a ultima rodada ainda pode originar o bundle derivado. */
export function rodadaVigente(entrada: EntradaDaRodadaVigente): ResultadoDaRodadaVigente {
  const ultimo = entrada.eventos.filter((evento) => evento.tipo === 'verify_run').at(-1);
  if (!ultimo) return { ok: false, causa: 'ausente', commit: null };
  const commit = typeof ultimo.commit === 'string' ? ultimo.commit : null;
  if (ultimo.veredito !== 'verdade sustentada') return { ok: false, causa: 'reprovada', commit };
  if (ultimo.parcial === true) return { ok: false, causa: 'parcial', commit };
  const recibo = ultimo.recibo as Record<string, unknown> | undefined;
  if (!commit || !/^[a-f0-9]{40}$/.test(commit) || typeof ultimo.eventId !== 'string' || !ultimo.eventId ||
      typeof recibo?.claimsSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(recibo.claimsSha256)) {
    return { ok: false, causa: 'sem-recibo', commit };
  }
  if (commit !== entrada.head) return { ok: false, causa: 'head', commit };
  if (!coberturaDasClaims(ultimo, entrada.claims)) return { ok: false, causa: 'claims', commit };
  return { ok: true, derivacao: { contrato: CONTRATO_DERIVACAO_BUNDLE_CI, thread: entrada.thread,
    head: commit, verifyRun: ultimo.eventId, claimsSha256: recibo.claimsSha256 } };
}
