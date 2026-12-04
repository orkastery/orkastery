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

export type FonteDeTrabalhoDaSessao = 'phase_artifact_written'|'claim_added'|'autonomous_decision'|
  'request_conduction'|'verify_run'|'evento_legado'|'git_commit';

export interface EvidenciaDeTrabalhoDaSessao {
  trabalho: boolean;
  despacho: { eventId: string|null; dispatchId: string|null; sessionId: string; fase: string; ts: string|null };
  fontes: Array<{ fonte: FonteDeTrabalhoDaSessao; eventId?: string; tipo?: string; commit?: string }>;
  git: { headNoDespacho: string|null; headObservado: string|null; commits: string[] };
}

const TIPOS_COM_DESPACHO = new Set(['phase_artifact_written','claim_added','autonomous_decision']);
const TIPOS_LEGADOS_DA_SESSAO = new Set(['phase_artifact_written','claim_added','autonomous_decision','commit']);

function texto(v:unknown):string|null {
  return typeof v==='string' && v.trim() ? v : null;
}

function identidadeDoVerify(e:EventoLedger):string|null {
  const conducao=e.conducao;
  return conducao && typeof conducao==='object' && !Array.isArray(conducao)
    ? texto((conducao as {identidade?:unknown}).identidade) : null;
}

function origemDaSessao(e:EventoLedger):boolean {
  return e.fonte==='ork sessions event' || e.origem==='fixture.sessao';
}

/** Commits ancestrais do HEAD atual que ainda nao existiam no HEAD lido antes do despacho. */
export function commitsDepoisDoDespacho(cwd:string,headNoDespacho:string):{head:string|null;commits:string[]} {
  if(!SHA_COMMIT.test(headNoDespacho)) return {head:null,commits:[]};
  const head=headDaWorktree(cwd);
  if(!head || head===headNoDespacho) return {head,commits:[]};
  const ancestral=exec('git',['merge-base','--is-ancestor',headNoDespacho,head],cwd,30000);
  if(!ancestral.ok) return {head,commits:[]};
  const lista=exec('git',['rev-list','--reverse','--ancestry-path',`${headNoDespacho}..${head}`],cwd,30000);
  if(!lista.ok) return {head,commits:[]};
  return {head,commits:lista.stdout.split(/\r?\n/).filter(sha=>SHA_COMMIT.test(sha))};
}

/**
 * Trabalho proprio do despacho. A identidade nativa vence o legado; a compatibilidade por sessao
 * exige tipo, origem, thread, fase e carimbo, e nunca aceita sensores ou o proprio terminal.
 */
export function evidenciaDeTrabalhoDaSessao(eventos:readonly EventoLedger[],
    sessao:Pick<SessaoDespachada,'sessionId'|'fase'|'despachadaEm'>,
    opcoes:{cwd?:string|null;headNoDespacho?:string|null}={}):EvidenciaDeTrabalhoDaSessao {
  const despacho=[...eventos].reverse().find(e=>e.tipo==='phase_dispatch' && e.sessionId===sessao.sessionId &&
    e.fase===sessao.fase);
  const identidade=despacho?.identidade;
  const identidadeTipada=identidade && typeof identidade==='object' && !Array.isArray(identidade)
    ? identidade as {dispatchId?:unknown;threadId?:unknown} : null;
  const dispatchId=identidadeTipada && identidadeTipada.threadId===despacho?.thread
    ? texto(identidadeTipada.dispatchId) : null;
  const inicio=despacho?Date.parse(despacho.ts):NaN;
  const fim=Number.isFinite(inicio) ? eventos.reduce((menor,e)=>e.tipo==='phase_dispatch' &&
    Date.parse(e.ts)>inicio ? Math.min(menor,Date.parse(e.ts)) : menor,Infinity) : -Infinity;
  const thread=texto(despacho?.thread);
  const fontes:EvidenciaDeTrabalhoDaSessao['fontes']=[];
  const vistos=new Set<string>();
  const adicionar=(fonte:FonteDeTrabalhoDaSessao,e:EventoLedger):void=>{
    const eventId=texto(e.eventId)??undefined, carimbo=Date.parse(e.ts), chave=`${fonte}:${eventId??carimbo}:${e.tipo}`;
    if(vistos.has(chave)) return;vistos.add(chave);
    fontes.push({fonte,...(eventId?{eventId}:{}),...(fonte==='evento_legado'?{tipo:e.tipo}:{})});
  };
  if(despacho && Number.isFinite(inicio)) for(const e of eventos) {
    const em=Date.parse(e.ts);
    if(!Number.isFinite(em) || em<=inicio || em>=fim || e.thread!==thread || e.fase!==sessao.fase) continue;
    if(dispatchId && TIPOS_COM_DESPACHO.has(e.tipo) && e.despacho===dispatchId) adicionar(e.tipo as FonteDeTrabalhoDaSessao,e);
    else if(dispatchId && e.tipo==='gate_blocked' && e.origem==='mcp.request_conduction' && e.despacho===dispatchId)
      adicionar('request_conduction',e);
    else if(dispatchId && e.tipo==='verify_run' && identidadeDoVerify(e)===dispatchId) adicionar('verify_run',e);
    else if(TIPOS_LEGADOS_DA_SESSAO.has(e.tipo) && e.sessionId===sessao.sessionId && origemDaSessao(e) &&
        !(e.tipo==='phase_artifact_written' && (e.head!==undefined || e.recibo!==undefined))) adicionar('evento_legado',e);
  }
  const headNoDespacho=texto(opcoes.headNoDespacho), cwd=texto(opcoes.cwd);
  const git=despacho && Number.isFinite(inicio) && sessao.fase==='GO' && cwd && headNoDespacho
    ? commitsDepoisDoDespacho(cwd,headNoDespacho) : {head:null,commits:[]};
  for(const commit of git.commits) fontes.push({fonte:'git_commit',commit});
  return {trabalho:fontes.length>0,
    despacho:{eventId:texto(despacho?.eventId),dispatchId,sessionId:sessao.sessionId,fase:sessao.fase,
      ts:despacho?.ts??null}, fontes,
    git:{headNoDespacho,headObservado:git.head,commits:git.commits}};
}
