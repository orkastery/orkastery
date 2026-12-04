import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {projetoTemporario} from './apoio';
import {novaThread,dirThread} from '../src/thread';
import {lerLedger} from '../src/ledger';
import {adicionarClaimMcp,escreverArtefatoMcp} from '../src/mcp-artifacts';
import {criarServidorMcp} from '../src/mcp-server';

const DESPACHO='11111111-2222-4333-8444-555555555111';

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
