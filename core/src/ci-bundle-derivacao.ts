/** Contrato leve da origem local do bundle, sem importar diretamente o runner ou o grafo do MCP. */
import { claimsSha256DasAtivas, impressaoDosComandos } from './recibo-prova';
import type { Claim, EventoLedger } from './types';
import { exec } from './util';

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
  repositorio: string;
  head: string;
  /** Porta pura para testar a decisão sem fabricar SHAs no repositório real. */
  valeParaHead?: ValidadorDaRodadaParaHead;
}

export type ValidadorDaRodadaParaHead = (repositorio: string, commit: string, head: string) => boolean;

/**
 * Os dois commits têm a mesma árvore de produto quando o verificado é ancestral e o diff até o
 * HEAD contém somente blobs regulares, não executáveis, sob `.ork-ci/`. A saída crua com NUL
 * preserva espaços iniciais e não transforma um caminho externo numa exceção. As opções explícitas
 * vencem `diff.ignoreSubmodules`, o `ignore` do `.gitmodules` e `diff.relative`, que esconderiam produto.
 */
export const rodadaValeParaHead: ValidadorDaRodadaParaHead = (repositorio, commit, head) => {
  if (commit === head) return true;
  const ancestral = exec('git', ['merge-base', '--is-ancestor', commit, head], repositorio, 60000,
    { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' });
  if (!ancestral.ok) return false;
  const diff = exec('git', ['diff', '--raw', '-z', '--no-renames', '--ignore-submodules=none', '--no-relative',
    commit, head, '--'], repositorio, 60000,
    { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' });
  if (!diff.ok) return false;
  const partes = diff.stdout.split('\0');
  if (partes.at(-1) === '') partes.pop();
  if (partes.length % 2 !== 0) return false;
  for (let i = 0; i < partes.length; i += 2) {
    const cabecalho = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])$/.exec(partes[i]);
    const caminho = partes[i + 1];
    if (!cabecalho || cabecalho[2] !== '100644' || !caminho.startsWith('.ork-ci/')) return false;
  }
  return true;
};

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
  const valeParaHead = entrada.valeParaHead ?? rodadaValeParaHead;
  if (!valeParaHead(entrada.repositorio, commit, entrada.head)) return { ok: false, causa: 'head', commit };
  if (!coberturaDasClaims(ultimo, entrada.claims)) return { ok: false, causa: 'claims', commit };
  return { ok: true, derivacao: { contrato: CONTRATO_DERIVACAO_BUNDLE_CI, thread: entrada.thread,
    head: entrada.head, verifyRun: ultimo.eventId, claimsSha256: recibo.claimsSha256 } };
}
