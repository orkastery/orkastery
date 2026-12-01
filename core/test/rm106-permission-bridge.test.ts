import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { consumirAtestadoLocal, descartarAtestadoLocal, hashPedidoLocal, registrarAtestadoLocal } from '../src/hitl-local-atestado';
import type { AtestacaoLocal } from '../src/hitl-local-receipt';
import { reservarIngressoLocalSessao, validarEvidenciaLocalSessao } from '../src/hitl-local-receipt';
import { registrarPedidoHitl } from '../src/hitl-gates';
import type { PedidoHitl, PedidoHitlQualquer } from '../src/hitl-contract';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { projetoTemporario } from './apoio';
import { ingerirEvento, ResultadoPermissionRequest } from '../src/session-events';
import { responderSessaoLocal } from '../src/hitl-sessions';
import { redigirSegredos } from '../src/hitl';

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
