import {EventoLedger} from './types';
import {SessaoDespachada} from './session-events';
import {exec} from './util';

export const SHA_COMMIT=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Fim do despacho: o proximo phase_dispatch de outra sessao, ou infinito. */
export function fimDoIntervalo(eventos:readonly EventoLedger[],
    sessao:Pick<SessaoDespachada,'sessionId'|'despachadaEm'>):number {
  const inicio=Date.parse(sessao.despachadaEm);
  const proximo=eventos.find(e=>e.tipo==='phase_dispatch' && e.sessionId!==sessao.sessionId && Date.parse(e.ts)>inicio);
  return proximo?Date.parse(proximo.ts):Infinity;
}

/** Eventos posteriores ao despacho e anteriores ao proximo despacho da thread. */
export function eventosDoIntervalo(eventos:readonly EventoLedger[],
    sessao:Pick<SessaoDespachada,'sessionId'|'despachadaEm'>):EventoLedger[] {
  const inicio=Date.parse(sessao.despachadaEm);
  if(!Number.isFinite(inicio)) return [];
  const fim=fimDoIntervalo(eventos,sessao);
  return eventos.filter(e=>Date.parse(e.ts)>=inicio && Date.parse(e.ts)<fim);
}

/** HEAD da worktree lido pelo nucleo; null quando o cwd nao tem Git legivel. */
export function headDaWorktree(cwd:string):string|null {
  const r=exec('git',['rev-parse','--verify','HEAD^{commit}'],cwd,30000);
  const sha=r.stdout.trim();
  return r.ok && SHA_COMMIT.test(sha)?sha:null;
}

/** O commit existe, pertence ao HEAD atual e nao estava no HEAD do despacho. */
export function commitConferido(cwd:string,sha:string,headNoDespacho:string):boolean {
  const git=(...args:string[])=>exec('git',args,cwd,30000);
  if(!git('cat-file','-e',`${sha}^{commit}`).ok) return false;
  if(!git('merge-base','--is-ancestor',sha,'HEAD').ok) return false;
  return git('merge-base','--is-ancestor',sha,headNoDespacho).code===1;
}
