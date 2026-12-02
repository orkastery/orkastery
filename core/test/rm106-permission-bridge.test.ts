import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { consumirAtestadoLocal, descartarAtestadoLocal, hashPedidoLocal, registrarAtestadoLocal } from '../src/hitl-local-atestado';
import type { AtestacaoLocal } from '../src/hitl-local-receipt';
import { reservarIngressoLocalSessao, validarEvidenciaLocalSessao } from '../src/hitl-local-receipt';
import { registrarPedidoHitl } from '../src/hitl-gates';
import type { PedidoHitl, PedidoHitlQualquer } from '../src/hitl-contract';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { projetoTemporario } from './apoio';
import { ingerirEvento, ResultadoPermissionRequest } from '../src/session-events';
import { confirmarRespostaDePermissao, responderSessaoLocal } from '../src/hitl-sessions';
import { redigirSegredos } from '../src/hitl';
import { criarServidorMcp } from '../src/mcp-server';

const atestado = (): AtestacaoLocal => ({
  raiz: '/fixture', thread: 'rm106', pedidoId: 'pedido-1', contexto: 'contexto-1',
  pedidoSha256: 'a'.repeat(64), host: 'codex', connectionId: 'conexao-1',
  requestId: 'solicitacao-1', opcao: 'permitir', recebidoEm: '2026-12-01T00:00:00.000Z',
  alvo: 'session',
});

test('RM-106 C5: atestado do diálogo é de uso único e ligado ao pedido', () => {
  const token = Object.freeze({});
  registrarAtestadoLocal(token, atestado());
  assert.equal(consumirAtestadoLocal(token, '/fixture', 'rm106', 'pedido-1').opcao, 'permitir');
  assert.throws(() => consumirAtestadoLocal(token, '/fixture', 'rm106', 'pedido-1'), /atestado-invalido/);
});

test('RM-106 C6: solicitante não fabrica o recibo de autoria do servidor do dono', () => {
  const emitidoPelaSolicitante = Object.freeze({});
  assert.throws(() => consumirAtestadoLocal(emitidoPelaSolicitante, '/fixture', 'rm106', 'pedido-1'), /atestado-invalido/);
  descartarAtestadoLocal(emitidoPelaSolicitante);
});

const AGORA=new Date().toISOString();
function ponte(nome:string){
  const p=projetoTemporario(nome),t=novaThread(p.carregado,{nome,modo:'auto'}).thread;
  const sessionId='11111111-2222-4333-8444-555555555555',dispatchId='22222222-3333-4444-8555-666666666666';
  t.sessoes.push({sessionId,slug:t.slug,fase:t.faseAtual,bloco:'GO',runtime:'claude-bg',
    despachadaEm:new Date(Date.parse(AGORA)-1000).toISOString(),promptPath:'',promptSha256:'',verificada:true});
  gravarThread(p.dir,t);const dir=dirThread(p.dir,t.id);
  registrar(dir,t.id,'phase_dispatch',{fase:t.faseAtual,sessionId,runtime:'claude-bg',
    identidade:{schema:'ork.dispatch-identity/v1',dispatchId,threadId:t.id,role:'executor'}});
  return {...p,t,estado:dir,sessionId,dispatchId};
}

function responderNoMeio(f:ReturnType<typeof ponte>,opcao:string){
  let vezes=0;
  return (_:{arquivo:string;pedidoId:string;sessionId:string;ateMs:number})=>{
    if(vezes++)throw new Error('espera repetida sem necessidade');
    const evento=lerLedger(f.estado).find(e=>e.tipo==='hitl_requested' && (e.pedido as PedidoHitlQualquer).id===_.pedidoId)!;
    const pedido=evento.pedido as PedidoHitlQualquer,connectionId='conexao-rm106';
    const requestId=randomUUID(),pedidoSha256=hashPedidoLocal(pedido);
    registrar(f.estado,f.t.id,'hitl_channel_selected',{pedidoId:pedido.id,canal:'codex',transporte:'mcp-local',
      connectionId,requestId,contexto:evento.contexto,pedidoSha256,reserva:'ork.hitl-dialogue/v1'});
    const token=Object.freeze({});
    registrarAtestadoLocal(token,{raiz:f.dir,thread:f.t.id,
      pedidoId:pedido.id,contexto:String(evento.contexto),pedidoSha256,host:'codex',connectionId,requestId,
      opcao,recebidoEm:new Date().toISOString(),alvo:'session'});
    responderSessaoLocal(f.dir,f.t.id,pedido.id,token);
  };
}

const CODIGO_RECEPTOR = String.raw`
const [src,raiz,sessionId,threadId,dispatchId,eventId]=process.argv.slice(1);
const {ingerirEvento}=require(src+'/session-events.js');
const payload={observedAt:new Date().toISOString(),eventId,tool_name:'Bash',command:'true',
  description:'sonda',permission_mode:'default',sensor_timeout_ms:3700000};
try{const r=ingerirEvento(raiz,sessionId,'permission_request',JSON.stringify(payload),Date.now(),
  {dispatchId,dispatchThread:threadId});require('node:fs').writeFileSync(1,JSON.stringify(r));}
catch(e){require('node:fs').writeFileSync(2,String(e.message));process.exitCode=1;}`;
const CODIGO_DIALOGO = String.raw`
const [src,raiz,threadId,pedidoId,opcao,conexao]=process.argv.slice(1);
const {criarIngressoLocal}=require(src+'/hitl-local.js');
const ingresso=criarIngressoLocal(raiz,{host:'codex',connectionId:conexao},async()=>
  ({action:'accept',content:{opcao}}));
ingresso.solicitar(threadId,pedidoId).then(r=>require('node:fs').writeFileSync(1,JSON.stringify(r)),
  e=>{require('node:fs').writeFileSync(2,String(e.message));process.exitCode=1;});`;

function saidaDoFilho(filho:ReturnType<typeof spawn>):Promise<{codigo:number|null;stdout:string;stderr:string}>{
  let stdout='',stderr='';
  filho.stdout!.on('data',d=>{stdout+=d;});filho.stderr!.on('data',d=>{stderr+=d;});
  return new Promise((resolve,reject)=>{
    const limite=setTimeout(()=>{stderr+='prazo do filho excedido';filho.kill('SIGTERM');},5000);
    filho.once('error',e=>{clearTimeout(limite);reject(e);});
    filho.once('close',codigo=>{clearTimeout(limite);resolve({codigo,stdout,stderr});});
  });
}

function jsonDoFilho(saida:{codigo:number|null;stdout:string;stderr:string},papel:string):Record<string,unknown>{
  assert.equal(saida.codigo,0,`${papel}: ${saida.stderr||'processo sem erro escrito'}`);
  assert.notEqual(saida.stdout.trim(),'',
    `${papel}: processo encerrou sem o recibo JSON; stderr=${saida.stderr||'vazio'}`);
  return JSON.parse(saida.stdout) as Record<string,unknown>;
}

function aguardarPedido(estado:string,anteriores:Set<string>):Promise<PedidoHitlQualquer>{
  const arquivo=path.join(estado,'ledger.jsonl');
  const ler=()=>lerLedger(estado).filter(e=>e.tipo==='hitl_requested')
    .map(e=>e.pedido as PedidoHitlQualquer).find(p=>!anteriores.has(p.id));
  const existente=ler();if(existente)return Promise.resolve(existente);
  return new Promise((resolve,reject)=>{
    const limite=setTimeout(()=>{watcher.close();reject(new Error('pedido da rodada não abriu'));},5000);
    const watcher=fs.watch(arquivo,()=>{try{const pedido=ler();if(pedido){clearTimeout(limite);watcher.close();resolve(pedido);}}
      catch(e){clearTimeout(limite);watcher.close();reject(e);}});
    watcher.once('error',e=>{clearTimeout(limite);reject(e);});
  });
}

test('RM-106 A55 R1: diálogo e receptor disputam a trava sem perder allow ou deny', {timeout:30000}, async()=>{
  const f=ponte('rm106-r1-trava');
  const filhos:Array<ReturnType<typeof spawn>>=[];
  try{
    const src=path.resolve(__dirname,'../src');
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    for(const [indice,opcao,esperado] of [['0','b','allow'],['1','a','deny'],['2','b','allow'],['3','a','deny']] as const){
      const eventId=`r1-${indice}`;
      const anteriores=new Set(lerLedger(f.estado).filter(e=>e.tipo==='hitl_requested')
        .map(e=>(e.pedido as PedidoHitlQualquer).id));
      const receptor=spawn(process.execPath,['-e',CODIGO_RECEPTOR,src,f.dir,f.sessionId,f.t.id,f.dispatchId,eventId],
        {stdio:['ignore','pipe','pipe'],env});
      filhos.push(receptor);
      const respostaDoReceptor=saidaDoFilho(receptor);
      const pedido=await Promise.race([aguardarPedido(f.estado,anteriores),respostaDoReceptor.then(saida=>{
        throw new Error(`receptor encerrou antes do pedido: ${saida.stderr||saida.stdout}`);
      })]);
      const dialogo=spawn(process.execPath,['-e',CODIGO_DIALOGO,src,f.dir,f.t.id,pedido.id,opcao,`conexao-r1-${indice}`],
        {stdio:['ignore','pipe','pipe'],env});
      filhos.push(dialogo);
      const respondido=await saidaDoFilho(dialogo);
      const recebido=await respostaDoReceptor;
      assert.equal(jsonDoFilho(recebido,'receptor').behavior,esperado);
      assert.equal(jsonDoFilho(respondido,'diálogo').estado,'aguardando-receptor');
    }
  }finally{for(const filho of filhos)if(filho.exitCode===null)filho.kill('SIGKILL');f.limpar();}
});

test('RM-106 T4: resposta no meio da espera confirma ingresso e libera somente a chamada correlacionada',()=>{
  const f=ponte('rm106-permission-wait');
  try{
    const segredo='ghp_'+ 'A'.repeat(24), comando='x'.repeat(170)+' '+segredo;
    const payload={observedAt:AGORA,eventId:'permission-1',tool_name:'Bash',path:f.dir,
      command:comando,description:'publicar artefato',permission_mode:'default',sensor_timeout_ms:3_700_000};
    const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify(payload),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,
      agora:()=>Date.parse(AGORA),aguardarEvento:responderNoMeio(f,'b')}) as ResultadoPermissionRequest;
    assert.equal(r.behavior,'allow');assert.equal(r.interrupt,false);
    const eventos=lerLedger(f.estado),pedido=eventos.find(e=>e.tipo==='hitl_requested')!.pedido as PedidoHitlQualquer;
    assert.equal(pedido.contrato,'ork.hitl/v2');
    assert.equal(JSON.stringify(pedido).includes(segredo),false);
    const hash=createHash('sha256').update(redigirSegredos(comando)).digest('hex');
    assert.equal(JSON.stringify(pedido).includes(hash),true,'hash cobre o comando inteiro depois da redação');
    const envio=eventos.findIndex(e=>e.tipo==='session_answer_sending'),resposta=eventos.findIndex(e=>e.tipo==='session_answered');
    assert.ok(envio>=0 && resposta>envio,'o recibo de entrega nasce depois do ingresso autenticado');
    assert.equal(validarEvidenciaLocalSessao(f.dir,f.t.id,eventos[resposta]),true);
  }finally{f.limpar();}
});

test('RM-106 T4: dois eventos abrem pedidos próprios e modo automático nunca produz allow',()=>{
  const f=ponte('rm106-permission-two');
  try{
    for(const [eventId,opcao] of [['permission-a','a'],['permission-b','b']] as const){
      const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId,
        tool_name:'Edit',path:'/tmp/fixture',permission_mode:'acceptEdits',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
        dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
        aguardarEvento:responderNoMeio(f,opcao)}) as ResultadoPermissionRequest;
      assert.equal(r.behavior,'deny');
    }
    const pedidos=lerLedger(f.estado).filter(e=>e.tipo==='hitl_requested').map(e=>(e.pedido as PedidoHitlQualquer).id);
    assert.equal(new Set(pedidos).size,2);
  }finally{f.limpar();}
});

test('RM-106 A56: negar e interromper nunca viram allow no modo default',()=>{
  const f=ponte('rm106-permission-deny');
  try{
    for(const [eventId,opcao,interrupt] of [['permission-deny','a',false],['permission-stop','c',true]] as const){
      const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId,
        tool_name:'Bash',command:'true',description:'sonda',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
        dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
        aguardarEvento:responderNoMeio(f,opcao)}) as ResultadoPermissionRequest;
      assert.equal(r.behavior,'deny');assert.equal(r.interrupt,interrupt);
    }
  }finally{f.limpar();}
});

test('RM-106 A56: expiração durante a espera, sessão seguida e receptor ausente fecham com deny',()=>{
  const casos=['prazo-expirado','sessao-seguiu','receptor-ausente'] as const;
  for(const motivoEsperado of casos){
    const f=ponte(`rm106-close-${motivoEsperado}`);
    try{
      let agora=Date.parse(AGORA),chamadas=0;
      const deps={dispatchId:f.dispatchId,dispatchThread:f.t.id,
        receptorPid:motivoEsperado==='receptor-ausente'?2_147_483_647:process.pid,
        agora:()=>agora,aguardarEvento:({pedidoId}:{pedidoId:string})=>{
          chamadas++;
          const solicitado=lerLedger(f.estado).find(e=>e.tipo==='hitl_requested' &&
            (e.pedido as PedidoHitlQualquer).id===pedidoId)!;
          const pedido=solicitado.pedido as PedidoHitlQualquer;
          if(!('prazo' in pedido))throw new Error('fixture sem prazo');
          if(motivoEsperado==='prazo-expirado')agora=Date.parse(pedido.prazo);
          if(motivoEsperado==='sessao-seguiu')registrar(f.estado,f.t.id,'runtime_stop',{
            ts:new Date(agora+1).toISOString(),sessionId:f.sessionId,sensorEventId:'evento-seguinte'});
        }};
      const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,
        eventId:`close-${motivoEsperado}`,tool_name:'Bash',command:'true',description:'sonda',
        permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),deps) as ResultadoPermissionRequest;
      assert.equal(r.behavior,'deny');assert.equal(r.interrupt,false);assert.equal(r.motivo,motivoEsperado);
      assert.equal(chamadas,motivoEsperado==='receptor-ausente'?0:1);
      const fechado=lerLedger(f.estado).find(e=>e.tipo==='session_permission_closed');
      assert.equal(fechado?.motivo,motivoEsperado);assert.equal(fechado?.estado,'negado');
    }finally{f.limpar();}
  }
});

test('RM-106 A56: resposta de outro pedido não decide o pedido seguinte sem resposta',()=>{
  const f=ponte('rm106-permission-correlacao');
  try{
    const primeiro=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'first',
      tool_name:'Bash',command:'true',description:'primeiro',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
      aguardarEvento:responderNoMeio(f,'b')}) as ResultadoPermissionRequest;
    assert.equal(primeiro.behavior,'allow');
    let agora=Date.parse(AGORA);
    const segundo=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'second',
      tool_name:'Bash',command:'true',description:'segundo',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>agora,
      aguardarEvento:({pedidoId})=>{
        const e=lerLedger(f.estado).find(x=>x.tipo==='hitl_requested' && (x.pedido as PedidoHitlQualquer).id===pedidoId)!;
        const pedido=e.pedido as PedidoHitlQualquer;if(!('prazo' in pedido))throw new Error('fixture sem prazo');
        agora=Date.parse(pedido.prazo);
      }}) as ResultadoPermissionRequest;
    assert.equal(segundo.behavior,'deny');assert.equal(segundo.motivo,'prazo-expirado');
    assert.notEqual(segundo.pedidoId,primeiro.pedidoId);
  }finally{f.limpar();}
});

test('RM-106 A56: Write sem caminho ou descrição declara ausências sem fabricar contexto',()=>{
  const f=ponte('rm106-permission-absent');
  try{
    const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'absent',
      tool_name:'Write',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
      aguardarEvento:responderNoMeio(f,'a')}) as ResultadoPermissionRequest;
    assert.equal(r.behavior,'deny');
    const pedido=lerLedger(f.estado).find(e=>e.tipo==='hitl_requested')!.pedido as PedidoHitlQualquer;
    if(!('corpo' in pedido))throw new Error('fixture sem corpo');
    assert.ok(pedido.corpo.includes('Caminho: ausente'));assert.ok(pedido.corpo.includes('Motivo: ausente'));
    assert.equal(pedido.corpo.includes('Caminho: /'),false);assert.equal(pedido.corpo.includes('Motivo: Write'),false);
  }finally{f.limpar();}
});

test('RM-106 T4: despacho vencido nega sem abrir espera real',()=>{
  const f=ponte('rm106-permission-expired');
  try{
    const t=f.t,s=t.sessoes[0];if(s.origem==='adocao')throw new Error('fixture adotada');
    s.despachadaEm=new Date(Date.parse(AGORA)-24*60*60*1000).toISOString();gravarThread(f.dir,t);
    let esperou=false;
    const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'expired',
      tool_name:'Bash',command:'true',description:'teste',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
      aguardarEvento:()=>{esperou=true;}}) as ResultadoPermissionRequest;
    assert.equal(r.behavior,'deny');assert.equal(r.motivo,'prazo-expirado');assert.equal(esperou,false);
    const eventos=lerLedger(f.estado),fechado=eventos.find(e=>e.tipo==='session_permission_closed');
    assert.equal(fechado?.motivo,'prazo-expirado');assert.equal(fechado?.estado,'negado');
    assert.ok(eventos.some(e=>e.tipo==='sessao_bloqueada'),'o episódio vencido permanece visível no histórico');
  }finally{f.limpar();}
});

test('RM-106 A63: atalho de resposta anterior reconfere o recibo local',()=>{
  const f=ponte('rm106-permission-receipt');
  try{
    const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'receipt',
      tool_name:'Bash',command:'true',description:'sonda',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA),
      aguardarEvento:responderNoMeio(f,'b')}) as ResultadoPermissionRequest;
    assert.equal(r.behavior,'allow');
    const resposta=lerLedger(f.estado).find(e=>e.tipo==='session_answered')!;
    assert.equal(validarEvidenciaLocalSessao(f.dir,f.t.id,resposta),true);
    fs.unlinkSync(path.join(f.dir,String(resposta.evidencia)));
    assert.throws(()=>confirmarRespostaDePermissao(f.dir,f.t.id,String(resposta.pedidoId)),/evidencia-invalida/);
  }finally{f.limpar();}
});

test('RM-106 T5: prazo insuficiente devolve lacuna tipada sem abrir pedido',()=>{
  const f=ponte('rm106-permission-timeout');
  try{
    const r=ingerirEvento(f.dir,f.sessionId,'permission_request',JSON.stringify({observedAt:AGORA,eventId:'timeout',
      tool_name:'Bash',command:'true',description:'teste',permission_mode:'default',sensor_timeout_ms:1000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id,receptorPid:process.pid,agora:()=>Date.parse(AGORA)}) as ResultadoPermissionRequest;
    assert.equal(r.reconhecido,true);assert.equal(r.disponivel,false);
    assert.equal(r.motivo,'permission-request.prazo-nao-cabe');
    assert.equal(lerLedger(f.estado).some(e=>e.tipo==='hitl_requested'),false);
  }finally{f.limpar();}
});

test('RM-106 T6: sessão de colega fora da thread fica indisponível e passiva',()=>{
  const f=ponte('rm106-permission-colleague');
  try{
    const r=ingerirEvento(f.dir,'colega-nao-registrado','permission_request',JSON.stringify({observedAt:AGORA,eventId:'colleague',
      tool_name:'Bash',command:'true',permission_mode:'default',sensor_timeout_ms:3_700_000}),Date.parse(AGORA),{
      dispatchId:f.dispatchId,dispatchThread:f.t.id}) as ResultadoPermissionRequest;
    assert.equal(r.reconhecido,false);assert.equal(r.disponivel,false);
    assert.equal(r.motivo,'permission-request.fora-do-recorte');
    assert.equal(lerLedger(f.estado).some(e=>e.tipo==='hitl_requested'),false);
  }finally{f.limpar();}
});

test('RM-106 A45: pedido registrado pela porta única preserva instância e bloqueio', () => {
  const p = projetoTemporario('rm106-vinculo');
  try {
    const t = novaThread(p.carregado, { nome: 'vinculo rm106', modo: 'auto' }).thread;
    const pedido: PedidoHitl = { contrato:'ork.hitl/v1', id:'pedido-rm106', thread:t.id,
      fase:t.faseAtual, modo:t.modo, alvo:{tipo:'session',sessionId:'sessao-1',runtime:'claude-bg'},
      motivo:'hitl.pergunta', pergunta:'Permitir?', opcoes:[{numero:1,texto:'Negar',acao:'recusar'}],
      recomendacao:'Negar', criadoEm:'2026-12-01T00:00:00.000Z', prazo:'2026-12-01T01:00:00.000Z',
      acaoPadraoAoExpirar:'esperar', respostaAceita:{tipo:'opcao',maxCaracteres:8}, profundidade:'resumo' };
    const sessao={sessionId:'sessao-1',runtime:'claude-bg',instancia:'instancia-1',bloqueio:'pedido-rm106'};
    registrarPedidoHitl(p.dir,pedido,{sessao});
    const evento=lerLedger(dirThread(p.dir,t.id)).find(e=>e.tipo==='hitl_requested')!;
    assert.deepEqual(evento.sessao,sessao);
    assert.throws(()=>registrarPedidoHitl(p.dir,pedido,{sessao:{...sessao,bloqueio:''}}),/vinculo-invalido/);
  } finally {p.limpar();}
});

test('RM-106 C5: ingresso local usa ork.hitl-ingress/v1 sem persistir a resposta', () => {
  const p=projetoTemporario('rm106-ingresso');
  try {
    const t=novaThread(p.carregado,{nome:'ingresso rm106',modo:'auto'}).thread;
    const dados={...atestado(),raiz:p.dir,thread:t.id};
    const r=reservarIngressoLocalSessao(dados);
    const bruto=fs.readFileSync(path.join(dirThread(p.dir,t.id),'hitl-ingress-local',path.basename(r.arquivo)),'utf8');
    assert.equal(JSON.parse(bruto).dados.contrato,'ork.hitl-ingress/v1');
    assert.equal(bruto.includes(dados.opcao),false);
  } finally {p.limpar();}
});

test('RM-106 C6 M7: servidor MCP despachado não apresenta o diálogo do dono', async()=>{
  const p=projetoTemporario('rm106-mcp-despachado');
  const t=novaThread(p.carregado,{nome:'mcp despachado',modo:'auto'}).thread;
  const pedido:PedidoHitl={contrato:'ork.hitl/v1',id:'pedido-mcp-rm106',thread:t.id,fase:t.faseAtual,modo:t.modo,
    alvo:{tipo:'session',sessionId:'sessao-mcp',runtime:'claude-bg'},motivo:'hitl.pergunta',pergunta:'Permitir?',
    opcoes:[{numero:1,texto:'Negar',acao:'recusar'}],recomendacao:'Negar',criadoEm:new Date().toISOString(),
    prazo:new Date(Date.now()+60_000).toISOString(),acaoPadraoAoExpirar:'esperar',
    respostaAceita:{tipo:'opcao',maxCaracteres:8},profundidade:'resumo'};
  registrarPedidoHitl(p.dir,pedido,{sessao:{sessionId:'sessao-mcp',runtime:'claude-bg',
    instancia:'despacho-mcp',bloqueio:pedido.id}});
  const server=criarServidorMcp({projeto:p.dir,host:'codex',marcasDespacho:{dispatchId:'despacho-mcp'}});
  const client=new Client({name:'rm106-m7',version:'1'},{capabilities:{elicitation:{form:{}}}});
  const [ct,st]=InMemoryTransport.createLinkedPair();
  try{
    await server.connect(st);await client.connect(ct);
    client.setRequestHandler(ElicitRequestSchema,async()=>({action:'cancel' as const}));
    const result=await client.callTool({name:'ork_request_decision',arguments:{threadId:t.id,pedidoId:pedido.id}});
    const content=result.content as Array<{type:string;text?:string}>;
    const texto=content.filter(x=>x.type==='text').map(x=>x.text??'').join('');
    assert.equal(result.isError,true);assert.match(texto,/mcp\.hitl\.dispatched-server/);
  }finally{await client.close();await server.close();p.limpar();}
});

test('RM-106 A57: página registra origem, futuros, modos e limite do smoke',()=>{
  const pagina=fs.readFileSync(path.resolve(__dirname,
    '../../../docs/roadmap/RM-106-aprovacao-sem-terminal-e-fila-unica-de-pendencias.md'),'utf8');
  for(const trecho of ['issues/329','issue #326','RM-063','RM-055','RM-064','RM-033',
    'Somente `default` admite allow','auto mode','smoke real fica fora desta entrega'])
    assert.ok(pagina.includes(trecho),`página RM-106 sem ${trecho}`);
});
