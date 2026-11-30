/**
 * RM-063: a aptidão de uma oferta de merge, compartilhada pela batida e pelo resumo periódico.
 * O CI obrigatório prova o HEAD atual; o CHECK prova o candidato de produto que revisou.
 */
import { EventoLedger } from './types';
import { exec } from './util';

const SHA = /^[0-9a-f]{40}$/;

export interface PrParaOferta {
  numero: number;
  branch: string;
  head: string;
  base: string;
  rascunho: boolean;
  mergeable: string;
  estado: string;
}

export interface CheckObrigatorioParaOferta { nome: string; bucket: string }

export interface ContextoDaOferta {
  raiz: string;
  thread: string;
  remoto: string;
}

export type AvaliacaoDaOferta = { estado: 'pronto' } | { estado: 'atualizar' } |
  { estado: 'espera'; motivo: 'checks-pendentes' | 'estado-desconhecido'; detalhe: string } |
  { estado: 'dono'; motivo: 'pr-rascunho' | 'checks-vermelhos' | 'sem-checks-obrigatorios' | 'pr-bloqueado' |
    'pr-instavel' | 'check-pendente'; detalhe: string };

type CheckPendente = { estado: 'dono'; motivo: 'check-pendente'; detalhe: string };

/** Primeiro o CI e o rascunho; só um candidato apto pode pedir atualização da base. */
export function avaliarPr(pr: PrParaOferta, checks: readonly CheckObrigatorioParaOferta[]): AvaliacaoDaOferta {
  if (pr.rascunho || pr.estado === 'DRAFT') return { estado: 'dono', motivo: 'pr-rascunho', detalhe: `o PR #${pr.numero} está em rascunho` };
  const vermelhos = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel');
  if (vermelhos.length) {
    return { estado: 'dono', motivo: 'checks-vermelhos', detalhe: `check obrigatório vermelho: ${vermelhos.map((c) => c.nome).join(', ').slice(0, 200)}` };
  }
  const pendentes = checks.filter((c) => c.bucket === 'pending' || !['pass', 'skipping'].includes(c.bucket));
  if (pendentes.length) {
    return { estado: 'espera', motivo: 'checks-pendentes', detalhe: `${pendentes.length} de ${checks.length} check(s) obrigatório(s) pendente(s)` };
  }
  if (!checks.length) {
    const ciNaoRodou = pr.mergeable === 'CONFLICTING' || pr.estado === 'DIRTY';
    return { estado: 'dono', motivo: 'sem-checks-obrigatorios', detalhe: ciNaoRodou
      ? `o CI obrigatório não rodou para o PR #${pr.numero}`
      : 'a base não exige check obrigatório verde para este PR' };
  }
  if (pr.mergeable === 'CONFLICTING' || pr.estado === 'DIRTY' || pr.estado === 'BEHIND') return { estado: 'atualizar' };
  if (pr.estado === 'CLEAN' || pr.estado === 'HAS_HOOKS') return { estado: 'pronto' };
  if (pr.estado === 'BLOCKED') return { estado: 'dono', motivo: 'pr-bloqueado', detalhe: 'o GitHub bloqueia o merge com os checks obrigatórios verdes' };
  if (pr.estado === 'UNSTABLE') return { estado: 'dono', motivo: 'pr-instavel', detalhe: 'há check não obrigatório vermelho' };
  return { estado: 'espera', motivo: 'estado-desconhecido', detalhe: `o GitHub ainda não calculou o estado do merge (${pr.estado})` };
}

const git = (raiz: string, args: string[]) => exec('git', args, raiz, 30000, { ...process.env, GIT_NO_LAZY_FETCH: '1' });

function linhas(saida: string): string[] {
  return saida.split('\n').map((x) => x.trim()).filter(Boolean);
}

/** Um merge produzido pelo atualizador: a segunda ponta pertence à base e a resolução não altera produto. */
function mergeDaBaseSemProduto(contexto: ContextoDaOferta, pr: PrParaOferta, commit: string, pais: string[]): boolean {
  if (pais.length !== 2) return false;
  const refs = [`refs/remotes/${contexto.remoto}/${pr.base}`, `refs/heads/${pr.base}`]
    .filter((ref) => git(contexto.raiz, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).ok);
  if (!refs.some((ref) => git(contexto.raiz, ['merge-base', '--is-ancestor', pais[1], ref]).ok)) return false;
  const assunto = git(contexto.raiz, ['show', '-s', '--format=%s', commit]);
  if (!assunto.ok || !assunto.stdout.trim().startsWith(`Merge da ${contexto.remoto}/${pr.base} na ${pr.branch}`)) return false;
  const resolucao = git(contexto.raiz, ['show', '--remerge-diff', '--format=', '--name-only', '--no-renames', commit]);
  return resolucao.ok && linhas(resolucao.stdout).every((arquivo) => arquivo === 'CHANGELOG.md');
}

/** Depois do candidato revisado, só entram o bundle da própria thread e merges validados da base. */
function descendenciaInocua(contexto: ContextoDaOferta, pr: PrParaOferta, revisado: string): boolean {
  if (!git(contexto.raiz, ['merge-base', '--is-ancestor', revisado, pr.head]).ok) return false;
  const lista = git(contexto.raiz, ['rev-list', '--first-parent', '--reverse', `${revisado}..${pr.head}`]);
  if (!lista.ok) return false;
  let anterior = revisado;
  for (const commit of linhas(lista.stdout)) {
    const registro = git(contexto.raiz, ['rev-list', '--parents', '-n', '1', commit]);
    if (!registro.ok) return false;
    const partes = registro.stdout.trim().split(/\s+/), pais = partes.slice(1);
    if (partes[0] !== commit || pais[0] !== anterior) return false;
    if (pais.length === 1) {
      const diff = git(contexto.raiz, ['diff', '--name-only', '--no-renames', anterior, commit]);
      const arquivos = diff.ok ? linhas(diff.stdout) : [];
      if (arquivos.length !== 1 || arquivos[0] !== `.ork-ci/${contexto.thread}.json`) return false;
    } else if (!mergeDaBaseSemProduto(contexto, pr, commit, pais)) return false;
    anterior = commit;
  }
  return anterior === pr.head;
}

function resultadoOficial(eventos: readonly EventoLedger[]): { resultado: EventoLedger; indice: number } | null {
  for (let i = eventos.length - 1; i >= 0; i--) {
    const e = eventos[i];
    if (e.tipo === 'phase_result' && e.fase === 'CHECK' && e.origem === 'sessions.watch' &&
        typeof e.sensorResultId === 'string' && e.sensorResultId) return { resultado: e, indice: i };
  }
  return null;
}

function despachoDoCheck(eventos: readonly EventoLedger[], resultado: EventoLedger, indice: number): number | null {
  for (let i = indice - 1; i >= 0; i--) {
    const e = eventos[i];
    if (e.tipo === 'phase_dispatch' && e.fase === 'CHECK' && e.sessionId === resultado.sessionId) return i;
  }
  return null;
}

/** O CHECK de produto nasce de GO ou GO-FIX; GOAL e PLAN no meio invalidam a revisão. */
function checkSegueCodigo(eventos: readonly EventoLedger[], indiceDoDespacho: number): boolean {
  for (let i = indiceDoDespacho - 1; i >= 0; i--) {
    const e = eventos[i];
    if (e.tipo === 'go_fix_opened' || e.tipo === 'go_fix_dispatched') return true;
    if (e.tipo !== 'phase_dispatch') continue;
    if (e.fase === 'GO' || e.fase === 'GO-FIX') return true;
    if (e.fase === 'GOAL' || e.fase === 'PLAN') return false;
  }
  return false;
}

/** Liga o CHECK de GO ao SHA revisado, preso ao despacho da própria sessão. */
export function avaliarCheckDaOferta(pr: PrParaOferta, eventos: readonly EventoLedger[], contexto?: ContextoDaOferta):
  { ok: true; revisado: string } | { ok: false; avaliacao: CheckPendente } {
  const oficial = resultadoOficial(eventos);
  const falha = (detalhe: string) => ({ ok: false as const,
    avaliacao: { estado: 'dono' as const, motivo: 'check-pendente' as const, detalhe } });
  if (!oficial) return falha(`o CHECK oficial ainda não aprovou o HEAD ${pr.head.slice(0, 8)}`);
  const { resultado, indice } = oficial;
  const prova = (resultado.provaOrk ?? {}) as { ok?: unknown; veredito?: unknown; verify?: { commit?: unknown } | null };
  const veredito = typeof prova.veredito === 'string' ? prova.veredito : null;
  if (resultado.classificacao !== 'fase_concluida' || resultado.ok !== true || prova.ok !== true || veredito !== 'PASSOU') {
    return falha(veredito ? `o CHECK concluiu ${veredito} para o PR #${pr.numero}` : `o CHECK oficial não aprovou o PR #${pr.numero}`);
  }
  const doResultado = typeof prova.verify?.commit === 'string' && SHA.test(prova.verify.commit) ? prova.verify.commit : null;
  const indiceDoDespacho = despachoDoCheck(eventos, resultado, indice);
  if (!checkSegueCodigo(eventos, indiceDoDespacho ?? indice)) {
    return falha(`o CHECK aprovado não veio depois de GO ou GO-FIX para o PR #${pr.numero}`);
  }
  if (!doResultado && indiceDoDespacho === null) {
    return falha(`o CHECK aprovado não registra o despacho que fixa o HEAD revisado do PR #${pr.numero}`);
  }
  const anterior = eventos.slice(0, indiceDoDespacho ?? indice).filter((e) => e.tipo === 'verify_run').at(-1);
  const doLedger = anterior?.veredito === 'verdade sustentada' && anterior.parcial !== true &&
    typeof anterior.commit === 'string' && SHA.test(anterior.commit) ? anterior.commit : null;
  const revisado = doResultado ?? doLedger;
  if (!revisado) return falha(`o CHECK aprovado não registra o HEAD revisado do PR #${pr.numero}`);
  if (revisado === pr.head || contexto && descendenciaInocua(contexto, pr, revisado)) return { ok: true, revisado };
  return falha(`o CHECK aprovou outro HEAD (${revisado.slice(0, 8)}); o PR #${pr.numero} está em ${pr.head.slice(0, 8)}`);
}

/** Oferta ou atualização somente depois de CI apto e CHECK ligado ao candidato. */
export function avaliarOfertaDeMerge(pr: PrParaOferta, checks: readonly CheckObrigatorioParaOferta[], eventos: readonly EventoLedger[],
  contexto?: ContextoDaOferta): AvaliacaoDaOferta {
  const estado = avaliarPr(pr, checks);
  if (estado.estado !== 'pronto' && estado.estado !== 'atualizar') return estado;
  const check = avaliarCheckDaOferta(pr, eventos, contexto);
  return check.ok ? estado : check.avaliacao;
}
