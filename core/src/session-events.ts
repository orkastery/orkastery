/** D3: o runtime observa; identidade e envelope pertencem ao ork. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { dirThread, lerThread, listarIds } from './thread';
import { auditarEstado } from './estado-thread';
import { lerLedger, registrar } from './ledger';
import { SessaoDaThread, Thread } from './types';
import { conducaoDaThread, PRAZO_DE_SESSAO_PADRAO_MS } from './conducao';
import { comLockHitl, registrarPedidoHitl } from './hitl-gates';
import { AlternativaHitlV2, CONTRATO_HITL_V2, PerguntaAoDono,
  profundidadeDoModo } from './hitl-contract';
import { gerarCodigo } from './pulse-consentimento';
import { redigirSegredos } from './hitl';
import { confirmarRespostaDePermissao, MARGEM_DE_ABERTURA_DA_PERMISSAO_MS,
  PRAZO_PADRAO_DO_PEDIDO_DE_SESSAO_MS } from './hitl-sessions';
export { MARGEM_DE_ABERTURA_DA_PERMISSAO_MS, PRAZO_PADRAO_DO_PEDIDO_DE_SESSAO_MS } from './hitl-sessions';
import { exigirModoVivo } from './modos';

export const LIMITE_EVENTO_BYTES = 16384;
export const LIMITE_PERMISSION_REQUEST_BYTES = 1024 * 1024;
export const TIPOS_SENSOR = ['permission_prompt', 'permission_request', 'notification',
  'stop', 'subagent_stop', 'commit', 'heartbeat', 'resumed'] as const;
export type TipoSensor = typeof TIPOS_SENSOR[number];
export interface PayloadSensor {
  observedAt?: string;
  eventId?: string;
  notificationType?: string;
  commit?: string;
  /** RM-064 T1: o hook envia somente o motivo tipado; a fala bruta nunca entra no ledger. */
  accountFailure?: 'runtime.quota-exhausted';
  /**
   * RM-037 (CHECK 3 da ork-rm037defeit2): só no `stop`, as contagens que o hook tira de `background_tasks` (Bash, subagente,
   * monitor ou tarefa MCP em curso) e `session_crons` (despertar do `CronCreate`, do `ScheduleWakeup` ou do `/loop`) da
   * entrada do Stop do Claude Code. Ausentes quando o runtime não as manda.
   */
  backgroundTasks?: number;
  sessionCrons?: number;
  /** RM-106: projeção mínima do PermissionRequest. O conteúdo de Write/Edit nunca entra. */
  tool_name?: string;
  path?: string;
  command?: string;
  description?: string;
  permission_mode?: string;
  sensor_timeout_ms?: number;
  /** Identidade da chamada, projetada somente no PermissionRequest e no PostToolUse correspondente. */
  agent_id?: string;
  tool_use_id?: string;
}

/** As contagens de trabalho pendente que o Stop aceita, cada uma um inteiro de 0 a `LIMITE_CONTAGEM_DO_STOP`. */
const CONTAGENS_DO_STOP = ['backgroundTasks', 'sessionCrons'];
const LIMITE_CONTAGEM_DO_STOP = 10000;

/** Sessão com despacho provado: é nesse instante que os sensores se ancoram. */
export type SessaoDespachada = SessaoDaThread & { despachadaEm: string };

/**
 * A adoção governa a identidade de uma sessão que já estava rodando e, por decisão da
 * higiene de runtimes, não inventa data de despacho nem prompt executado. O sensor ancora
 * no instante do despacho o dedupe do evento, o cursor por fonte e a recusa de evento
 * anterior ao início, então a sessão adotada é recusada com correção acionável em vez de
 * receber uma âncora fabricada a partir da adoção.
 */
export function exigirSessaoDespachada(sessao: SessaoDaThread, sessionId: string): SessaoDespachada {
  if (sessao.origem === 'adocao' || typeof sessao.despachadaEm !== 'string') {
    throw new Error(`sessão ${sessionId} foi adotada, não despachada; os sensores exigem o instante do ` +
      'despacho: despache a fase com ork phase run para observá-la');
  }
  return sessao as SessaoDespachada;
}

export function resolverSessao(raiz: string, sessionId: string, threadId?: string): { thread: Thread; sessao: SessaoDaThread } {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId)) throw new Error('sessionId inválido');
  // Um watcher já vinculado não depende da leitura de threads alheias a cada poll.
  // O vínculo explícito continua exigindo uma única sessão e o estado canônico.
  const achadas = (threadId === undefined ? listarIds(raiz) : [threadId]).flatMap(id => {
    const thread = lerThread(raiz, id);
    return thread.sessoes.filter(s => s.sessionId === sessionId).map(sessao => ({ thread, sessao }));
  });
  if (achadas.length !== 1) throw new Error(`sessão ${achadas.length ? 'ambígua' : 'desconhecida'}; confira ork thread status`);
  const achada = achadas[0];
  if (achada.thread.worktree) {
    const estado = auditarEstado(raiz, achada.thread.id, achada.thread.worktree);
    // comEstadoParaGit materializa o estado local durante commit/rebase. Não leia essa
    // cópia: o watcher pode repetir a auditoria, com seu orçamento finito de falhas.
    if (estado.nivel !== 'ok') throw Object.assign(new Error(estado.detalhe), { code: 'SESSION_STATE_SPLIT' });
  }
  return achada;
}

function validarPayload(bruto: string, tipo: TipoSensor, agoraMs: number): PayloadSensor {
  const limite=tipo==='permission_request'?LIMITE_PERMISSION_REQUEST_BYTES:LIMITE_EVENTO_BYTES;
  if (Buffer.byteLength(bruto)>limite) throw new Error(`payload excede ${limite} bytes`);
  const p: unknown = JSON.parse(bruto.trim() || '{}');
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('payload deve ser objeto JSON');
  const campos = ['observedAt', 'eventId', 'notificationType', 'commit', 'accountFailure'];
  const camposDaPermissao=['tool_name','path','command','description','permission_mode'];
  const camposDaChamada=['agent_id','tool_use_id'];
  for (const [k, v] of Object.entries(p)) {
    const valido = CONTAGENS_DO_STOP.includes(k)
      ? Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= LIMITE_CONTAGEM_DO_STOP
      : k==='sensor_timeout_ms' ? tipo==='permission_request' && Number.isSafeInteger(v) && Number(v)>0
      : camposDaPermissao.includes(k) ? tipo==='permission_request' && typeof v==='string'
      : camposDaChamada.includes(k) ? ['permission_request','heartbeat','commit'].includes(tipo) && typeof v==='string'
      : campos.includes(k) && typeof v === 'string';
    if (!valido) throw new Error(`campo de payload inválido: ${k}`);
  }
  if (tipo !== 'stop' && CONTAGENS_DO_STOP.some((k) => k in p)) throw new Error('contagem de trabalho pendente só vale no stop');
  const payload = p as PayloadSensor;
  if (payload.observedAt !== undefined && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(payload.observedAt) ||
      !Number.isFinite(Date.parse(payload.observedAt)) || new Date(payload.observedAt).toISOString() !== payload.observedAt ||
      Date.parse(payload.observedAt) > agoraMs)) throw new Error('observedAt inválido ou futuro');
  if (payload.eventId !== undefined && !/^[a-zA-Z0-9._:-]{1,160}$/.test(payload.eventId)) throw new Error('eventId inválido');
  for(const campo of camposDaChamada){
    const valor=payload[campo as 'agent_id'|'tool_use_id'];
    if(valor!==undefined && (valor.length===0 || valor.length>256 || /[\r\n]/.test(valor)))
      throw new Error(`${campo} inválido`);
  }
  if (payload.notificationType !== undefined && !['permission_prompt', 'idle_prompt', 'auth_success', 'elicitation_dialog'].includes(payload.notificationType)) {
    throw new Error('notificationType inválido');
  }
  if (payload.accountFailure !== undefined &&
      (payload.accountFailure !== 'runtime.quota-exhausted' || !['notification', 'stop'].includes(tipo))) {
    throw new Error('accountFailure inválido');
  }
  if ((tipo === 'commit' && !payload.commit) || (payload.commit !== undefined &&
      (tipo !== 'commit' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(payload.commit)))) throw new Error('commit exige SHA completo');
  if (tipo==='permission_request') {
    if (payload.tool_name!==undefined && (!/^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/.test(payload.tool_name)))
      throw new Error('tool_name inválido');
    if (payload.path!==undefined && (payload.path.length>4096 || /[\r\n]/.test(payload.path))) throw new Error('path inválido');
    if (payload.description!==undefined && (payload.description.length>4096 || /[\r\n]/.test(payload.description)))
      throw new Error('description inválida');
    if (payload.permission_mode!==undefined && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(payload.permission_mode))
      throw new Error('permission_mode inválido');
  }
  return payload;
}

/** Mesmo lock do carimbo HITL: pulse e hook não criam dois episódios concorrentes. */
function aguardarLockDeSessao(lock:string,ateMs:number):void{
  const restante=ateMs-Date.now();if(restante<=0)return;
  const area=new Int32Array(new SharedArrayBuffer(4));
  const codigo=`const {workerData}=require('node:worker_threads');const fs=require('node:fs'),path=require('node:path');
const a=new Int32Array(workerData.area);let w;const avisar=()=>{Atomics.store(a,0,1);Atomics.notify(a,0);try{w.close()}catch{}};
const livre=()=>!fs.existsSync(workerData.lock);try{if(livre())avisar();else{w=fs.watch(path.dirname(workerData.lock),()=>{if(livre())avisar();});if(livre())avisar();}}catch{avisar();}`;
  const worker=new Worker(codigo,{eval:true,workerData:{lock,area:area.buffer}});worker.unref();
  try{if(Atomics.load(area,0)===0)Atomics.wait(area,0,0,restante);}finally{void worker.terminate();}
}

export function comLockDeSessao<T>(dir: string, executar: () => T, ateMs?:number): T {
  const lock = path.join(dir, 'ledger.jsonl.hitl-lock');
  const dono = path.join(lock, 'pid');
  for(;;){
    try { fs.mkdirSync(lock); break; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = fs.existsSync(dono) ? Number(fs.readFileSync(dono, 'utf8')) : null;
      let ocupada=false;
      if (pid !== null) {
        if (!Number.isInteger(pid) || pid <= 0) throw new Error('lock de sessão inválido');
        try { process.kill(pid, 0); ocupada=true; }
        catch (erro) { if ((erro as NodeJS.ErrnoException).code !== 'ESRCH') throw erro; }
      } else ocupada=Date.now()-fs.statSync(lock).mtimeMs<60000;
      if(ocupada){
        if(ateMs!==undefined && Date.now()<ateMs){aguardarLockDeSessao(lock,ateMs);continue;}
        throw new Error('ingestão ocupada; tente novamente');
      }
      fs.rmSync(dono, { force: true });fs.rmdirSync(lock);
    }
  }
  fs.writeFileSync(dono, String(process.pid), { flag: 'wx', mode: 0o600 });
  try { return executar(); }
  finally {
    if (fs.readFileSync(dono, 'utf8') === String(process.pid)) {
      fs.unlinkSync(dono);
      fs.rmdirSync(lock);
    }
  }
}

export interface DependenciasPermissionRequest {
  dispatchId?: string;
  dispatchThread?: string;
  receptorPid?: number;
  agora?: () => number;
  aguardarEvento?: (entrada: { arquivo: string; pedidoId: string; sessionId: string; ateMs: number;
    referencia: { size: number; mtimeMs: number } }) => void;
}

export interface ResultadoPermissionRequest {
  contrato: 'ork.permission-decision/v1';
  reconhecido: boolean;
  disponivel: boolean;
  sessionId: string;
  pedidoId?: string;
  behavior?: 'allow'|'deny';
  interrupt?: boolean;
  motivo?: string;
}

const sha=(texto:string)=>createHash('sha256').update(texto).digest('hex');
const linha=(texto:string)=>Array.from(redigirSegredos(texto).replace(/[\p{Cc}\s]+/gu,' ').trim()).slice(0,180).join('');

function identidadeDoDespacho(eventos: ReturnType<typeof lerLedger>, sessionId: string,
  dispatchId: string, threadId: string): boolean {
  const e=eventos.filter(x=>x.tipo==='phase_dispatch' && x.sessionId===sessionId).at(-1);
  const identidade=e?.identidade as { dispatchId?:unknown; threadId?:unknown }|undefined;
  return identidade?.dispatchId===dispatchId && identidade.threadId===threadId;
}

function prazoDaPermissao(raiz:string, thread:Thread, sessao:SessaoDespachada, agoraMs:number): number {
  const padrao=agoraMs+PRAZO_PADRAO_DO_PEDIDO_DE_SESSAO_MS;
  const conducao=conducaoDaThread(raiz,thread.id,{agora:new Date(agoraMs)});
  const fim=conducao?.sessao===sessao.sessionId ? Date.parse(conducao.expiraEm)
    : Date.parse(sessao.despachadaEm)+PRAZO_DE_SESSAO_PADRAO_MS;
  return Number.isFinite(fim)?Math.min(padrao,fim):padrao;
}

function alternativasDaPermissao(permiteAllow:boolean): AlternativaHitlV2[] {
  return [
    { letra:'a',texto:'Negar esta chamada',acao:'recusar',consequencia:'a ferramenta não executa nesta chamada',
      recomendada:true,porque:'falha fechada preserva a decisão do dono' },
    permiteAllow
      ? { letra:'b',texto:'Permitir somente esta chamada',acao:'aprovar',consequencia:'só esta chamada recebe allow' }
      : { letra:'b',texto:'Esperar até o prazo',acao:'esperar',consequencia:'o prazo termina com a negação recomendada' },
    { letra:'c',texto:'Negar e interromper a sessão',acao:'recusar',consequencia:'a chamada é negada e a sessão é interrompida' },
  ];
}

function registrarBloqueioDaPermissao(dir:string, thread:Thread, sessao:SessaoDespachada,
  payload:PayloadSensor,eventId:string,observedAt:string,agoraMs:number,ateMs:number): void {
  comLockDeSessao(dir,()=>{
    const eventos=lerLedger(dir);
    if (eventos.some(e=>e.sensorEventId===eventId)) return;
    registrar(dir,thread.id,'sessao_bloqueada',{ ts:observedAt,fase:sessao.fase,sessionId:sessao.sessionId,
      runtime:sessao.runtime,despachoEm:sessao.despachadaEm,fonte:'ork sessions event',sensor:'permission_request',
      sensorEventId:eventId,recebidoEm:new Date(agoraMs).toISOString(),tipoDeHitl:'permissao',pergunta:null,
      estadoRuntime:'blocked',permissionMode:payload.permission_mode,
      ...(payload.agent_id?{agentId:payload.agent_id}:{}),...(payload.tool_use_id?{toolUseId:payload.tool_use_id}:{}) });
  },ateMs);
}

function abrirPedidoDePermissao(raiz:string,thread:Thread,sessao:SessaoDespachada,payload:PayloadSensor,
  eventId:string,dispatchId:string,receptorPid:number,agoraMs:number): PerguntaAoDono {
  const dir=dirThread(raiz,thread.id), existente=lerLedger(dir).find(e=>e.tipo==='hitl_requested' &&
    (e.pedido as {id?:unknown}|undefined)?.id===`permission-${eventId.slice(0,48)}`);
  if (existente) return existente.pedido as PerguntaAoDono;
  const criadoEm=new Date(agoraMs).toISOString(), fim=prazoDaPermissao(raiz,thread,sessao,agoraMs);
  const comando=redigirSegredos(payload.command??''), comandoHash=sha(comando), permiteAllow=payload.permission_mode==='default';
  const codigos=lerLedger(dir).flatMap(e=>{
    const codigo=(e.pedido as {codigo?:unknown}|undefined)?.codigo;
    return typeof codigo==='string'?[codigo]:[];
  });
  const pedido:PerguntaAoDono={ contrato:CONTRATO_HITL_V2,classe:'pergunta',
    id:`permission-${eventId.slice(0,48)}`,thread:thread.id,fase:sessao.fase,modo:exigirModoVivo(thread.modo),
    criadoEm,profundidade:profundidadeDoModo(thread.modo),
    alvo:{tipo:'session',sessionId:sessao.sessionId,runtime:sessao.runtime},motivo:'hitl.permissao',
    pergunta:`Permitir ${linha(payload.tool_name??'ferramenta')} nesta chamada?`,
    alternativas:alternativasDaPermissao(permiteAllow),
    corpo:[`Ferramenta: ${linha(payload.tool_name??'ausente')}`,
      `Caminho: ${linha(payload.path??'ausente')}`,
      `Comando redigido: ${linha(comando||'ausente')}`,
      `Comando sha256: ${comandoHash}`,
      `Motivo: ${linha(payload.tool_name==='Bash'?(payload.description??'ausente'):'ausente')}`,
      `permission_mode: ${linha(payload.permission_mode??'ausente')}`,
      `Allow nesta chamada: ${permiteAllow?'disponível':'indisponível neste modo'}`],
    tipoDeResposta:'objetiva',irreversivel:false,codigo:gerarCodigo(codigos),
    prazo:new Date(fim).toISOString(),acaoPadraoAoExpirar:'seguir-recomendada',
    respostaAceita:{tipo:'opcao',maxCaracteres:1} };
  return registrarPedidoHitl(raiz,pedido,{sessao:{sessionId:sessao.sessionId,runtime:sessao.runtime,
    instancia:dispatchId,bloqueio:pedido.id,ponte:'permission_request',sensorEventId:eventId,
    receptorPid,permissionMode:payload.permission_mode,
    ...(payload.agent_id?{agentId:payload.agent_id}:{}),...(payload.tool_use_id?{toolUseId:payload.tool_use_id}:{})}}) as PerguntaAoDono;
}

/** Espera por notificação do arquivo. Não sonda em intervalo fixo. */
function aguardarMudancaDoLedger(entrada:{arquivo:string;pedidoId:string;sessionId:string;ateMs:number;
  referencia:{size:number;mtimeMs:number}}):void {
  const restante=entrada.ateMs-Date.now();
  if(restante<=0)return;
  const area=new Int32Array(new SharedArrayBuffer(4));
  const codigo=`const {workerData}=require('node:worker_threads');const fs=require('node:fs');
const a=new Int32Array(workerData.area);let w;const avisar=()=>{Atomics.store(a,0,2);Atomics.notify(a,0);try{w.close()}catch{}};
try{w=fs.watch(workerData.arquivo,avisar);const s=fs.statSync(workerData.arquivo);
Atomics.store(a,0,s.size!==workerData.size||s.mtimeMs!==workerData.mtime?2:1);Atomics.notify(a,0);}catch{avisar();}`;
  const worker=new Worker(codigo,{eval:true,workerData:{arquivo:entrada.arquivo,
    size:entrada.referencia.size,mtime:entrada.referencia.mtimeMs,area:area.buffer}});
  worker.unref();
  try {
    if(Atomics.load(area,0)===0)Atomics.wait(area,0,0,Math.min(restante,5000));
    const sobra=entrada.ateMs-Date.now();
    if(Atomics.load(area,0)===1 && sobra>0)Atomics.wait(area,0,1,sobra);
  } finally { void worker.terminate(); }
}

function sessaoSeguiu(eventos:ReturnType<typeof lerLedger>,sessionId:string,eventId:string,criadoEm:string,
  chamada:{agentId?:string;toolUseId?:string}):boolean {
  return eventos.some(e=>{
    if(e.sessionId!==sessionId || e.sensorEventId===eventId || Date.parse(e.ts)<Date.parse(criadoEm))return false;
    if(e.tipo==='runtime_stop')return !(typeof chamada.agentId==='string' && Number(e.backgroundTasks)>0);
    if(['phase_result','sessao_morta'].includes(e.tipo))return true;
    return typeof chamada.toolUseId==='string' && e.toolUseId===chamada.toolUseId &&
      (chamada.agentId===undefined?e.agentId===undefined:e.agentId===chamada.agentId) &&
      ['sessao_destravada','runtime_event','commit'].includes(e.tipo);
  });
}

function fecharPedidoDePermissao(raiz:string,dir:string,threadId:string,pedidoId:string,sessionId:string,
  motivo:'prazo-expirado'|'sessao-seguiu'|'receptor-ausente',esperarMs=0):boolean {
  return comLockHitl(raiz,threadId,()=>{
    const eventos=lerLedger(dir);
    if(eventos.some(e=>e.tipo==='session_answered' && e.pedidoId===pedidoId))return false;
    if(eventos.some(e=>e.tipo==='session_permission_closed' && e.pedidoId===pedidoId))return true;
    if(eventos.some(e=>e.tipo==='session_answer_sending' && e.pedidoId===pedidoId))return false;
    registrar(dir,threadId,'session_permission_closed',{pedidoId,sessionId,estado:'negado',motivo});
    return true;
  },esperarMs);
}

function esperarPermissao(raiz:string,thread:Thread,sessao:SessaoDespachada,pedido:PerguntaAoDono,
  eventId:string,chamada:{agentId?:string;toolUseId?:string},deps:DependenciasPermissionRequest):ResultadoPermissionRequest {
  const dir=dirThread(raiz,thread.id),arquivo=path.join(dir,'ledger.jsonl'),agora=deps.agora??Date.now;
  const aguardar=deps.aguardarEvento??aguardarMudancaDoLedger;
  for(;;){
    const stat=fs.statSync(arquivo),referencia={size:stat.size,mtimeMs:stat.mtimeMs};
    const resposta=confirmarRespostaDePermissao(raiz,thread.id,pedido.id);
    if(resposta)return {contrato:'ork.permission-decision/v1',reconhecido:true,disponivel:true,
      sessionId:sessao.sessionId,pedidoId:pedido.id,behavior:resposta.decisao,interrupt:resposta.interrupt};
    const eventos=lerLedger(dir),atual=agora();
    const seguiu=sessaoSeguiu(eventos,sessao.sessionId,eventId,pedido.criadoEm,chamada);
    const receptor=deps.receptorPid??process.pid;
    const motivo=atual>=Date.parse(pedido.prazo)?'prazo-expirado':seguiu?'sessao-seguiu':
      (()=>{try{process.kill(receptor,0);return null;}catch{return 'receptor-ausente' as const;}})();
    const esperarMs=Math.max(0,Date.parse(pedido.prazo)+MARGEM_DE_ABERTURA_DA_PERMISSAO_MS-Date.now());
    if(motivo && fecharPedidoDePermissao(raiz,dir,thread.id,pedido.id,sessao.sessionId,motivo,esperarMs))
      return {contrato:'ork.permission-decision/v1',reconhecido:true,disponivel:true,
        sessionId:sessao.sessionId,pedidoId:pedido.id,behavior:'deny',interrupt:false,motivo};
    aguardar({arquivo,pedidoId:pedido.id,sessionId:sessao.sessionId,ateMs:Date.parse(pedido.prazo),referencia});
  }
}

export interface ResultadoEventoObservacional { gravado:boolean; thread:string; tipo:string; observedAt:string }
type TipoObservacional=Exclude<TipoSensor,'permission_request'>;
export function ingerirEvento(raiz:string,sessionId:string,tipoBruto:TipoObservacional,bruto?:string,
  agoraMs?:number,deps?:DependenciasPermissionRequest):ResultadoEventoObservacional;
export function ingerirEvento(raiz:string,sessionId:string,tipoBruto:'permission_request',bruto?:string,
  agoraMs?:number,deps?:DependenciasPermissionRequest):ResultadoEventoObservacional|ResultadoPermissionRequest;
export function ingerirEvento(raiz:string,sessionId:string,tipoBruto:string,bruto?:string,
  agoraMs?:number,deps?:DependenciasPermissionRequest):ResultadoEventoObservacional|ResultadoPermissionRequest;
export function ingerirEvento(raiz: string, sessionId: string, tipoBruto: string, bruto = '{}', agoraMs = Date.now(),
  deps:DependenciasPermissionRequest={}): ResultadoEventoObservacional|ResultadoPermissionRequest {
  if (!(TIPOS_SENSOR as readonly string[]).includes(tipoBruto)) throw new Error(`tipo inválido; use ${TIPOS_SENSOR.join(', ')}`);
  const tipo = tipoBruto as TipoSensor;
  const payload = validarPayload(bruto, tipo, agoraMs);
  const dispatchId=deps.dispatchId??process.env.ORK_DISPATCH_ID;
  const dispatchThread=deps.dispatchThread??process.env.ORK_DISPATCH_THREAD;
  let resolvida:ReturnType<typeof resolverSessao>;
  try { resolvida=resolverSessao(raiz,sessionId); }
  catch(e){
    if(tipo==='permission_request' && typeof dispatchId==='string' && typeof dispatchThread==='string' &&
        (e as Error).message.includes('sessão desconhecida')){
      return {contrato:'ork.permission-decision/v1',reconhecido:false,disponivel:false,
        sessionId,motivo:'permission-request.fora-do-recorte'};
    }
    throw e;
  }
  const { thread, sessao: registrada } = resolvida;
  const sessao = exigirSessaoDespachada(registrada, sessionId);
  const observedAt = payload.observedAt ?? new Date(agoraMs).toISOString();
  if (Date.parse(observedAt) < Date.parse(sessao.despachadaEm)) throw new Error('evento anterior ao despacho');
  const dir = dirThread(raiz, thread.id);
  const bloqueio = tipo === 'permission_prompt' || tipo === 'permission_request' ||
    (tipo === 'notification' && payload.notificationType === 'permission_prompt');
  const retomada = tipo === 'resumed' || tipo === 'heartbeat' || tipo === 'commit';
  const eventoTipo = bloqueio ? 'sessao_bloqueada' : tipo === 'stop' ? 'runtime_stop' :
    tipo === 'subagent_stop' ? 'runtime_subagent_stop' : tipo === 'commit' ? 'commit' : 'runtime_event';
  const identidade = payload.eventId ?? payload.commit ?? { ...payload, observedAt };
  const eventId = createHash('sha256').update(JSON.stringify([sessionId, sessao.despachadaEm, tipo, identidade])).digest('hex');
  if(tipo==='permission_request'){
    const eventos=lerLedger(dir);
    if(typeof dispatchId==='string' && identidadeDoDespacho(eventos,sessionId,dispatchId,thread.id) &&
        (dispatchThread===undefined || dispatchThread===thread.id)){
      if(!payload.tool_name || !payload.permission_mode || !payload.sensor_timeout_ms){
        return {contrato:'ork.permission-decision/v1',reconhecido:true,disponivel:false,
          sessionId,motivo:'permission-request.projecao-ausente'};
      }
      const fim=prazoDaPermissao(raiz,thread,sessao,agoraMs);
      if(fim<=agoraMs){
        const pedidoId=`permission-${eventId.slice(0,48)}`;
        registrarBloqueioDaPermissao(dir,thread,sessao,payload,eventId,observedAt,agoraMs,
          agoraMs+MARGEM_DE_ABERTURA_DA_PERMISSAO_MS);
        fecharPedidoDePermissao(raiz,dir,thread.id,pedidoId,sessionId,'prazo-expirado',
          MARGEM_DE_ABERTURA_DA_PERMISSAO_MS);
        return {contrato:'ork.permission-decision/v1',reconhecido:true,disponivel:true,
          sessionId,pedidoId,behavior:'deny',interrupt:false,motivo:'prazo-expirado'};
      }
      if(payload.sensor_timeout_ms<=fim-agoraMs+MARGEM_DE_ABERTURA_DA_PERMISSAO_MS){
        return {contrato:'ork.permission-decision/v1',reconhecido:true,disponivel:false,
          sessionId,motivo:'permission-request.prazo-nao-cabe'};
      }
      registrarBloqueioDaPermissao(dir,thread,sessao,payload,eventId,observedAt,agoraMs,
        fim+MARGEM_DE_ABERTURA_DA_PERMISSAO_MS);
      const pedido=abrirPedidoDePermissao(raiz,thread,sessao,payload,eventId,dispatchId,
        deps.receptorPid??process.pid,agoraMs);
      return esperarPermissao(raiz,thread,sessao,pedido,eventId,
        {agentId:payload.agent_id,toolUseId:payload.tool_use_id},deps);
    }
  }
  return comLockDeSessao(dir, () => {
    const eventos = lerLedger(dir);
    if (eventos.some(e => e.sensorEventId === eventId)) return { gravado: false, thread: thread.id, tipo: eventoTipo, observedAt };
    const ultimo = eventos.filter(e => e.sessionId === sessionId &&
      ['sessao_bloqueada', 'sessao_destravada'].includes(e.tipo)).at(-1);
    if (bloqueio && (ultimo?.tipo === 'sessao_bloqueada' || (ultimo && Date.parse(ultimo.ts) >= Date.parse(observedAt)))) {
      return { gravado: false, thread: thread.id, tipo: eventoTipo, observedAt: ultimo.ts };
    }
    const dados = { ts: observedAt, fase: sessao.fase, sessionId, runtime: sessao.runtime,
      despachoEm: sessao.despachadaEm, fonte: 'ork sessions event', sensor: tipo, sensorEventId: eventId,
      recebidoEm: new Date(agoraMs).toISOString(), ...(payload.commit ? { commit: payload.commit } : {}),
      ...(payload.agent_id?{agentId:payload.agent_id}:{}),...(payload.tool_use_id?{toolUseId:payload.tool_use_id}:{}),
      // I-34: a notificação de ociosidade depois do Stop não é atividade; sem o tipo gravado,
      // o observador claude-bg não teria como distingui-la e trataria o Stop como superado.
      ...(tipo === 'notification' && payload.notificationType ? { notificationType: payload.notificationType } : {}),
      // RM-037 (CHECK 3 da ork-rm037defeit2): sem as contagens gravadas, o observador não toma a ociosidade por fim do turno.
      ...(payload.backgroundTasks !== undefined ? { backgroundTasks: payload.backgroundTasks } : {}),
      ...(payload.sessionCrons !== undefined ? { sessionCrons: payload.sessionCrons } : {}),
      ...(payload.accountFailure ? { motivo: payload.accountFailure,
        falhaDeConta: { motivo: payload.accountFailure, resetEm: null, fonte: 'hook', trecho: 'sinal tipado do hook' } } : {}),
      ...(bloqueio ? { tipoDeHitl: 'permissao', pergunta: null, estadoRuntime: 'blocked' } : {}) };
    if (retomada && ultimo?.tipo === 'sessao_bloqueada' && Date.parse(observedAt) > Date.parse(ultimo.ts)) {
      registrar(dir, thread.id, 'sessao_destravada', { ...dados, sensorEventId: eventId + ':resume' });
    }
    registrar(dir, thread.id, eventoTipo, dados);
    return { gravado: true, thread: thread.id, tipo: eventoTipo, observedAt };
  });
}

/** Leitura limitada antes do JSON.parse, inclusive quando stdin é pipe. */
export function lerPayloadSensor(fd = 0, limite=LIMITE_EVENTO_BYTES): string {
  const buffer = Buffer.alloc(limite + 1);
  let total = 0;
  while (total <= limite) {
    const n = fs.readSync(fd, buffer, total, buffer.length - total, null);
    if (!n) return buffer.subarray(0, total).toString('utf8');
    total += n;
    if (total > limite) throw new Error(`payload excede ${limite} bytes`);
  }
  throw new Error(`payload excede ${limite} bytes`);
}
