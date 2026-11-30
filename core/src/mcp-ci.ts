/** Preparo estreito do bundle no worker do servidor MCP. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { exigirManifesto } from './manifest';
import { blocoDaThread, dirThread, lerThread } from './thread';
import { validarArquivosEstadoMcp } from './mcp-artifacts';
import { raizDoEstado } from './estado-thread';
import { branchDaWorktree } from './worktree';
import { prepararBundleDaThread } from './ci';
import { comLocale } from './locale';
import { ambienteGitMcp, caminhoFisicoGitMcp, gitPassivoMcp, HOOKS_INERTES_DO_COMMIT,
  perfilGitMcp, vinculoDoDespacho } from './mcp-git';

export const CONTRATO_CI_PREPARE_MCP = 'ork.ci-prepare-mcp/v1' as const;
export interface PedidoCiPrepareMcp { threadId: string; expectedHead: string }
export interface ResultadoCiPrepareMcpOk {
  contrato: typeof CONTRATO_CI_PREPARE_MCP;
  ok: true;
  threadId: string;
  arquivo: string;
  sha256: string;
  derivacao: NonNullable<ReturnType<typeof prepararBundleDaThread>['derivacao']>;
  eventId: string;
  avisos: string[];
}
export interface ResultadoCiPrepareMcpFalha {
  contrato: typeof CONTRATO_CI_PREPARE_MCP;
  ok: false;
  erro: string;
}
export type ResultadoCiPrepareMcp = ResultadoCiPrepareMcpOk | ResultadoCiPrepareMcpFalha;

const LIMITE = 262144;
const PRAZO = 120000;
export const HOOKS_DO_PREPARO = { inertes: HOOKS_INERTES_DO_COMMIT,
  correcao: 'o preparo pelo MCP o executaria; prepare com ork ci prepare no shell da worktree' };

function falha(codigo:string):never { throw Error(codigo.startsWith('mcp.ci.')?codigo:`mcp.ci.${codigo}`); }
function validar(p:PedidoCiPrepareMcp):void {
  if(!p || typeof p!=='object' || Object.keys(p).sort().join(',')!=='expectedHead,threadId' ||
      typeof p.threadId!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(p.threadId) ||
      typeof p.expectedHead!=='string' || !/^[a-f0-9]{40}$/.test(p.expectedHead))falha('request.invalid');
}

/** A2: dado privado usa a mesma lista do processo servidor, sem transportar variavel Git, SSH ou GPG. */
export function ambienteDoWorkerCi(env:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv {
  const limpo=ambienteGitMcp(env);
  for(const nome of ['ORK_TERMOS_PRIVADOS','ORK_USUARIO_DIR','ORKASTERY_HOME'])
    if(env[nome]!==undefined)limpo[nome]=env[nome];
  return limpo;
}

export function mapearFalhaDoPreparo(e:unknown):ResultadoCiPrepareMcpFalha {
  const mensagem=String((e as Error).message||'');
  const codigo=mensagem.split(':',1)[0];
  let erro:string;
  if(['ci.rodada.ausente','ci.rodada.reprovada','ci.rodada.parcial','ci.rodada.sem-recibo'].includes(codigo))
    erro=`mcp.ci.verify.invalid: ${codigo.slice('ci.rodada.'.length)}`;
  else if(['ci.rodada.head','ci.bundle.head-divergente'].includes(codigo))erro='mcp.ci.head.stale';
  else if(codigo==='ci.rodada.claims')erro='mcp.ci.claims.stale';
  else if(codigo==='ci.bundle.caminho-inseguro')erro='mcp.ci.path.unsafe';
  else if(codigo==='claims.lint')erro='mcp.ci.lint.refused';
  else if(codigo==='privado.achado')erro='mcp.ci.privado.achado';
  else if(codigo==='mcp.git.session.invalid')erro='mcp.ci.session.invalid';
  else if(codigo==='ci.bundle.worktree-ausente' || /^mcp\.git\.(?:path|scope|worktree|thread)\./.test(codigo))
    erro='mcp.ci.thread.invalid';
  else if(/^mcp\.git\.(?:execution-profile|metadata)\./.test(codigo))
    erro=`mcp.ci.execution-profile.unsupported: ${codigo}`;
  else if(codigo.startsWith('mcp.ci.'))erro=mensagem;
  else erro=`mcp.ci.operation.failed: ${codigo||'erro'}`;
  return {contrato:CONTRATO_CI_PREPARE_MCP,ok:false,erro};
}

export function executarPreparoMcpNoProcesso(raiz:string,p:PedidoCiPrepareMcp,dispatchId?:string):ResultadoCiPrepareMcp {
  try {
    validar(p);
    if(!path.isAbsolute(raiz) || fs.realpathSync(raiz)!==raiz || exigirManifesto(raiz).raiz!==raiz)falha('thread.invalid');
    caminhoFisicoGitMcp(raiz,dirThread(raiz,p.threadId));
    validarArquivosEstadoMcp(raiz,p.threadId);
    const t=lerThread(raiz,p.threadId),wt=t.worktree;
    if(!wt || t.status==='fechada' || !blocoDaThread(t,t.faseAtual).fases.includes('GO') || wt===raiz || !fs.existsSync(wt))
      falha('thread.invalid');
    caminhoFisicoGitMcp(raiz,wt);
    const marcador=path.join(wt,'.git');
    caminhoFisicoGitMcp(wt,marcador,true);
    const match=/^gitdir: (.+)\s*$/.exec(fs.readFileSync(marcador,'utf8'));
    if(!match)falha('thread.invalid');
    const comum=path.join(raiz,'.git'),gitdir=path.resolve(wt,match[1].trim());
    caminhoFisicoGitMcp(comum,gitdir);
    if(raizDoEstado(wt)!==raiz)falha('thread.invalid');
    const bundle=`.ork-ci/${t.id}.json`;
    const perfil=perfilGitMcp(wt,comum,gitdir,t.id,[bundle],HOOKS_DO_PREPARO);
    if(gitPassivoMcp(wt,['symbolic-ref','--quiet','--short','HEAD']).trim()!==branchDaWorktree(t))falha('thread.invalid');
    const vinculo=vinculoDoDespacho(raiz,t,dispatchId);
    const avisos:string[]=[];
    const resultado=comLocale('pt-BR',()=>prepararBundleDaThread(exigirManifesto(raiz),t.id,{
      mcp:{expectedHead:p.expectedHead,vinculo},aoAvisar:(linha)=>avisos.push(linha),aoInformar:(linha)=>avisos.push(linha),
      antesDeEscrever:()=>{
        if(perfilGitMcp(wt,comum,gitdir,t.id,[bundle],HOOKS_DO_PREPARO)!==perfil)
          falha('execution-profile.unsupported');
      },
    }));
    if(!resultado.derivacao || !resultado.eventId)falha('worker.incomplete');
    return {contrato:CONTRATO_CI_PREPARE_MCP,ok:true,threadId:t.id,arquivo:resultado.arquivo,
      sha256:resultado.sha256,derivacao:resultado.derivacao,eventId:resultado.eventId,avisos};
  } catch(e) {return mapearFalhaDoPreparo(e);}
}

export function lerResultadoDoWorkerCi(stdout:string):ResultadoCiPrepareMcp {
  try {
    const r=JSON.parse(stdout) as Record<string,unknown>;
    if(r.contrato!==CONTRATO_CI_PREPARE_MCP || typeof r.ok!=='boolean')throw Error();
    if(r.ok===false && typeof r.erro==='string' && r.erro.startsWith('mcp.ci.'))return r as unknown as ResultadoCiPrepareMcp;
    if(r.ok===true && typeof r.threadId==='string' && typeof r.arquivo==='string' &&
        typeof r.sha256==='string' && /^[a-f0-9]{64}$/.test(r.sha256) && typeof r.eventId==='string' &&
        Array.isArray(r.avisos) && r.avisos.every(x=>typeof x==='string') && r.derivacao && typeof r.derivacao==='object')
      return r as unknown as ResultadoCiPrepareMcp;
  } catch { /* abaixo */ }
  return {contrato:CONTRATO_CI_PREPARE_MCP,ok:false,erro:'mcp.ci.worker.incomplete'};
}

export async function prepararBundleMcp(raiz:string,pedido:PedidoCiPrepareMcp,signal?:AbortSignal,dispatchId?:string):
  Promise<ResultadoCiPrepareMcp> {
  validar(pedido);
  if(signal?.aborted)return {contrato:CONTRATO_CI_PREPARE_MCP,ok:false,erro:'mcp.ci.cancelled'};
  return new Promise(resolve=>{
    const child=spawn(process.execPath,[__filename,'--worker'],{env:ambienteDoWorkerCi(),detached:true,stdio:['pipe','pipe','pipe']});
    let stdout='',erro=false,fechou=false,inicio:string|undefined;
    const identidade=()=>{try{const st=fs.readFileSync(`/proc/${child.pid}/stat`,'utf8');return st.slice(st.lastIndexOf(')')+2).split(' ')[19];}catch{return undefined;}};
    const terminar=()=>{erro=true;if(!fechou&&inicio&&identidade()===inicio)try{process.kill(-child.pid!,'SIGKILL');}catch{}};
    child.once('spawn',()=>{inicio=identidade();if(!inicio){erro=true;child.stdin.end();return;}
      child.stdin.end(JSON.stringify({raiz,pedido,dispatchId}));});
    child.stdin.on('error',()=>{erro=true;});child.on('error',()=>{erro=true;});child.stderr.on('data',()=>{erro=true;});
    child.stdout.on('data',(b:Buffer)=>{if(Buffer.byteLength(stdout)+b.length>LIMITE)terminar();else stdout+=b.toString();});
    signal?.addEventListener('abort',terminar,{once:true});const timer=setTimeout(terminar,PRAZO);
    child.on('close',(code,signalExit)=>{fechou=true;if(code!==0||signalExit)erro=true;clearTimeout(timer);
      signal?.removeEventListener('abort',terminar);
      resolve(erro?{contrato:CONTRATO_CI_PREPARE_MCP,ok:false,erro:'mcp.ci.worker.incomplete'}:lerResultadoDoWorkerCi(stdout));
    });
  });
}

if(require.main===module&&process.argv[2]==='--worker') {
  try {const raw=fs.readFileSync(0,'utf8');if(Buffer.byteLength(raw)>LIMITE)falha('request.invalid');
    const p=JSON.parse(raw) as {raiz:string;pedido:PedidoCiPrepareMcp;dispatchId?:string};
    process.stdout.write(JSON.stringify(executarPreparoMcpNoProcesso(p.raiz,p.pedido,p.dispatchId)));
  } catch {process.stdout.write(JSON.stringify({contrato:CONTRATO_CI_PREPARE_MCP,ok:false,erro:'mcp.ci.worker.invalid'}));}
}
