import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as fs from 'node:fs';
import {projetoTemporario} from './apoio';
import {novaThread,dirThread} from '../src/thread';
import {lerLedger} from '../src/ledger';
import {adicionarClaimMcp,escreverArtefatoMcp} from '../src/mcp-artifacts';
import {criarServidorMcp} from '../src/mcp-server';
import {EventoLedger} from '../src/types';
import {evidenciaDeTrabalhoDaSessao,headDaWorktree} from '../src/phase-result-evidence';
import {quemDecide,MOTIVOS_DO_ORQUESTRADOR} from '../src/hitl-classificacao';
import {MOTIVOS_DE_ESCALACAO_HUMANA} from '../src/hitl-gates';
import {REGRAS_DE_MOTIVO} from '../src/fluxo-do-item';
import {exec} from '../src/util';
import {aplicarGuardaDeTrabalhoCodex} from '../src/session-watcher';
import {LIMITE_LINHA_CODEX,ParserCodex,TerminalCodex} from '../src/adapters/codex-events';
import {aplicarGuardaDeTrabalhoClaude} from '../src/session-watcher-claude';
import {aplicarGuardaDeTrabalhoGrok} from '../src/session-watcher-grok';

const DESPACHO='11111111-2222-4333-8444-555555555111';
const INICIO='2026-12-04T12:00:00.000Z';

function evento(tipo:string,extra:Record<string,unknown>={},segundo=1):EventoLedger {
  return {tipo,thread:'ork-fixture',ts:`2026-12-04T12:00:${String(segundo).padStart(2,'0')}.000Z`,...extra};
}

function despacho():EventoLedger {
  return evento('phase_dispatch',{fase:'GO',sessionId:'sessao-fixture',
    identidade:{schema:'ork.dispatch-identity/v1',dispatchId:DESPACHO,threadId:'ork-fixture',role:'executor'}},0);
}

const SESSAO={sessionId:'sessao-fixture',fase:'GO',despachadaEm:INICIO} as const;

test('RM111-P01 terminal sem trabalho proprio recebe diagnostico vazio do despacho',()=>{
  const prova=evidenciaDeTrabalhoDaSessao([despacho(),evento('phase_dispatch_verified',{fase:'GO',
    sessionId:SESSAO.sessionId})],SESSAO);
  assert.equal(prova.trabalho,false);assert.deepEqual(prova.fontes,[]);
  assert.equal(prova.despacho.dispatchId,DESPACHO);
});

test('RM111-P08 cada classe de trabalho exige o vinculo correto e o intervalo estrito',()=>{
  const aceitos:EventoLedger[]=[
    evento('phase_artifact_written',{fase:'GO',despacho:DESPACHO,eventId:'artefato'}),
    evento('claim_added',{fase:'GO',despacho:DESPACHO,eventId:'claim'},2),
    evento('autonomous_decision',{fase:'GO',despacho:DESPACHO,eventId:'decisao'},3),
    evento('gate_blocked',{fase:'GO',despacho:DESPACHO,origem:'mcp.request_conduction',eventId:'pedido'},4),
    evento('verify_run',{fase:'GO',conducao:{identidade:DESPACHO},eventId:'verify'},5),
    evento('claim_added',{fase:'GO',sessionId:SESSAO.sessionId,origem:'fixture.sessao',eventId:'legado'},6),
  ];
  const rejeitados:EventoLedger[]=[
    {...evento('claim_added',{fase:'GO',despacho:'outro',eventId:'despacho-errado'},7)},
    {...evento('claim_added',{fase:'GO',sessionId:'outra',origem:'fixture.sessao',eventId:'sessao-errada'},8)},
    {...evento('claim_added',{fase:'GO',sessionId:SESSAO.sessionId,origem:'fixture.sessao',eventId:'igual'},0)},
    evento('phase_artifact_written',{fase:'GO',sessionId:SESSAO.sessionId,origem:'fixture.sessao',
      head:'a'.repeat(40),recibo:{sha256:'b'.repeat(64)},eventId:'adocao'},9),
    evento('autonomous_decision',{fase:'GO',eventId:'despachante'},10),
  ];
  const prova=evidenciaDeTrabalhoDaSessao([despacho(),...aceitos,...rejeitados],SESSAO);
  assert.equal(prova.trabalho,true);
  assert.deepEqual(prova.fontes.map(f=>f.eventId),['artefato','claim','decisao','pedido','verify','legado']);
});

test('RM111-P15 phase.no-work-evidence tem destino tipado de qualidade politica ou protocolo',()=>{
  assert.equal(REGRAS_DE_MOTIVO['phase.no-work-evidence'].destino,'qualidade_politica_ou_protocolo');
});

test('RM111-P18 phase.no-work-evidence volta a conducao e nao escala decisao humana',()=>{
  assert.equal(quemDecide('phase.no-work-evidence'),'orquestrador');
  assert.ok(MOTIVOS_DO_ORQUESTRADOR.includes('phase.no-work-evidence'));
  assert.equal((MOTIVOS_DE_ESCALACAO_HUMANA as readonly string[]).includes('phase.no-work-evidence'),false);
});

test('RM111-P37 commit posterior ao HEAD do despacho conta pelo Git sem evento no ledger',()=>{
  const p=projetoTemporario('rm111-p37');
  try {
    const antes=headDaWorktree(p.dir)!;
    fs.writeFileSync(`${p.dir}/trabalho-rm111.txt`,'fixture\n');
    assert.equal(exec('git',['add','trabalho-rm111.txt'],p.dir).ok,true);
    assert.equal(exec('git',['commit','-m','fixture rm111'],p.dir).ok,true);
    const prova=evidenciaDeTrabalhoDaSessao([despacho()],SESSAO,{cwd:p.dir,headNoDespacho:antes});
    assert.equal(prova.trabalho,true);assert.equal(prova.git.commits.length,1);
    assert.equal(prova.fontes.at(-1)?.fonte,'git_commit');
  } finally {p.limpar();}
});

function terminalCodex(classificacao:TerminalCodex['classificacao']='fase_concluida',
    motivo:TerminalCodex['motivo']=null,respostaFinal='Concluido.'):TerminalCodex {
  return {classificacao,motivo,turnId:'turn-fixture',turnIdOrigem:'explicito',timestamp:'2026-12-04T12:00:10.000Z',
    fonte:'rollout.task_complete',tokens:new ParserCodex().estado.tokens,duracaoMs:null,...(respostaFinal?{respostaFinal}:{})};
}

const TRABALHO=()=>evidenciaDeTrabalhoDaSessao([despacho(),evento('claim_added',{fase:'GO',despacho:DESPACHO})],SESSAO);
const SEM_TRABALHO=()=>evidenciaDeTrabalhoDaSessao([despacho()],SESSAO);

test('RM111-P03 trabalho proprio e resposta final recuperam somente a confirmacao nativa ausente',()=>{
  const r=aplicarGuardaDeTrabalhoCodex(terminalCodex(),TRABALHO(),{respostaFinalPersistida:true,
    confirmacaoAusente:'terminal nativo ausente na fonte do controller',confirmacaoRecuperavel:true});
  assert.equal(r.terminal.classificacao,'fase_concluida');assert.equal(r.recuperouConfirmacao,true);
});

test('RM111-P19 compacted longa nao invalida task_complete autenticado',()=>{
  const p=new ParserCodex();
  const linha=(e:unknown)=>JSON.stringify(e)+'\n';
  const compactada=linha({type:'compacted',conteudo:'x'.repeat(LIMITE_LINHA_CODEX+1)});
  const eventos=linha({type:'event_msg',payload:{type:'task_started',turn_id:'turn-fixture'}})+compactada+
    linha({type:'event_msg',payload:{type:'agent_message',message:'Concluido.'}})+
    linha({type:'event_msg',payload:{type:'task_complete',turn_id:'turn-fixture'}});
  const terminal=p.push(eventos).at(-1)!;
  assert.equal(p.estado.invalido,false);assert.equal(terminal.classificacao,'fase_concluida');
});

test('RM111-P13 claude-bg nao aceita go.sem-mudanca sem trabalho proprio',()=>{
  const resultado=aplicarGuardaDeTrabalhoClaude({terminal:true,classificacao:'fase_concluida',motivo:null,
    fonte:'GO sem mudanca',conclusaoNativa:true,stop:null},SEM_TRABALHO());
  assert.equal(resultado.classificacao,'gate_blocked');assert.equal(resultado.motivo,'phase.no-work-evidence');
});

test('RM111-P14 grok nao aceita end_turn e provaDoOrk sem trabalho proprio',()=>{
  const resultado=aplicarGuardaDeTrabalhoGrok({terminal:true,classificacao:'fase_concluida',motivo:null,
    fonte:'end_turn',conclusaoNativa:true,diagnostico:null},SEM_TRABALHO());
  assert.equal(resultado.classificacao,'gate_blocked');assert.equal(resultado.motivo,'phase.no-work-evidence');
});

const TABELA_CODEX=[
  ['observacao incompleta','runtime.unavailable',false,false],
  ['observacao invalida','runtime.unavailable',false,false],
  ['saida diferente de zero','runtime.unavailable',false,false],
  ['terminal nativo ausente',null,true,true],
  ['status failed','runtime.unavailable',false,false],
  ['status interrupted','runtime.unavailable',false,false],
  ['status desconhecido','runtime.unavailable',false,false],
  ['terminal de outra sessao','runtime.unavailable',false,false],
  ['controller com erro','runtime.unavailable',false,false],
  ['cwd divergente','runtime.unavailable',false,false],
  ['turno do estado divergente','runtime.unavailable',false,false],
  ['fora do rollout fixado','runtime.unavailable',false,false],
  ['turn id sem proveniencia','runtime.unavailable',false,false],
  ['turno observado divergente','runtime.unavailable',false,false],
  ['close ausente',null,true,true],
  ['terminal de sucesso sem resposta','runtime.unavailable',true,false],
  ['resposta final sem trabalho','phase.no-work-evidence',true,true],
  ['compacted com task complete',null,true,true],
  ['bloqueio explicito','conducao.acao-necessaria',false,true],
] as const;

for(const [nome,motivo,alegaSucesso,resposta] of TABELA_CODEX) test(`RM111-CODEX-TABELA ${nome}`,()=>{
  const explicito=motivo==='conducao.acao-necessaria';
  const entrada=terminalCodex(alegaSucesso?'fase_concluida':'gate_blocked',
    explicito?'conducao.acao-necessaria':alegaSucesso?null:'runtime.unavailable',resposta?'Concluido.':'');
  const semTrabalho=nome==='resposta final sem trabalho';
  const recuperavel=nome==='terminal nativo ausente'||nome==='close ausente';
  const r=aplicarGuardaDeTrabalhoCodex(entrada,semTrabalho?SEM_TRABALHO():TRABALHO(),{
    respostaFinalPersistida:resposta,confirmacaoAusente:recuperavel?nome:null,confirmacaoRecuperavel:recuperavel});
  assert.equal(r.terminal.motivo,motivo,nome);
  assert.equal(r.terminal.classificacao,motivo===null?'fase_concluida':'gate_blocked',nome);
});

test('RM111-P09 claim_added recebe a identidade autenticada do despacho',()=>{
  const p=projetoTemporario('rm111-p09');
  try {
    const t=novaThread(p.carregado,{nome:'claim do despacho',modo:'auto'}).thread;
    adicionarClaimMcp(p.dir,t.id,{arquivo:'README.md',alegacao:'fixture vinculada',verificar:['true']},DESPACHO);
    const evento=lerLedger(dirThread(p.dir,t.id)).filter(e=>e.tipo==='claim_added').at(-1)!;
    assert.equal(evento.despacho,DESPACHO);
  } finally {p.limpar();}
});

test('RM111-P10 phase_artifact_written leva fase, sha256 e despacho sem recibo de adocao',()=>{
  const p=projetoTemporario('rm111-p10');
  try {
    const t=novaThread(p.carregado,{nome:'artefato do despacho',modo:'auto'}).thread;
    const r=escreverArtefatoMcp(p.dir,t.id,'goal','# Objetivo ficticio\n',null,DESPACHO);
    const evento=lerLedger(dirThread(p.dir,t.id)).filter(e=>e.tipo==='phase_artifact_written').at(-1)!;
    assert.deepEqual([evento.fase,evento.sha256,evento.despacho],[t.faseAtual,r.sha256,DESPACHO]);
    assert.equal(evento.head,undefined);assert.equal(evento.recibo,undefined);
  } finally {p.limpar();}
});

test('RM111-P11 o servidor MCP entrega o dispatchId autenticado aos dois escritores',async()=>{
  const p=projetoTemporario('rm111-p11');
  const t=novaThread(p.carregado,{nome:'transporte autenticado',modo:'auto'}).thread;
  const server=criarServidorMcp({projeto:p.dir,host:'codex',threadId:t.id,dispatchId:DESPACHO,
    permissoesFilho:'worktree'});
  const client=new Client({name:'fixture-rm111',version:'1'});const [ct,st]=InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);await client.connect(ct);
    const artefato=await client.callTool({name:'ork_artifact_write',arguments:{threadId:t.id,tipo:'goal',
      conteudo:'# Objetivo transportado\n',expectedSha256:null}});
    const claim=await client.callTool({name:'ork_claim_add',arguments:{threadId:t.id,arquivo:'README.md',
      alegacao:'transporte vinculado',verificar:['true']}});
    assert.notEqual(artefato.isError,true);assert.notEqual(claim.isError,true);
    const eventos=lerLedger(dirThread(p.dir,t.id));
    assert.equal(eventos.filter(e=>e.tipo==='phase_artifact_written').at(-1)?.despacho,DESPACHO);
    assert.equal(eventos.filter(e=>e.tipo==='claim_added').at(-1)?.despacho,DESPACHO);
  } finally {await client.close();await server.close();p.limpar();}
});
