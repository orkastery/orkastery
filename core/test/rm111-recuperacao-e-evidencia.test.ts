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
