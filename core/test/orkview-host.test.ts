import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { criarServidorMcp } from '../src/mcp-server';
import { CANAIS_DE_CONDUCAO, validarCanal } from '../src/conducao';
import { projetoTemporario } from './apoio';

test('criarServidorMcp aceita host orkview', async () => {
  const p=projetoTemporario('orkview-host');
  const server=criarServidorMcp({projeto:p.dir,host:'orkview'});
  const client=new Client({name:'fixture-orkview',version:'1'},{capabilities:{}});
  const [ct,st]=InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);await client.connect(ct);
    const nomes=(await client.listTools()).tools.map(t=>t.name);
    for(const n of ['ork_thread_status','ork_phase_list','ork_hitl_pending','ork_claims_list','ork_artifact_read'])
      assert.ok(nomes.includes(n),`falta ${n}`);
    assert.ok(!nomes.includes('ork_session_outbox'));
    assert.ok(!nomes.includes('ork_session_inbox'));
    assert.ok(!nomes.some(n=>n.startsWith('ork_noctum_')));
  } finally {await client.close();await server.close();p.limpar();}
});

test('orkview recusa --thread e --dispatch', () => {
  const p=projetoTemporario('orkview-thread');
  try {
    assert.throws(()=>criarServidorMcp({projeto:p.dir,host:'orkview',threadId:'x'}),
      (e:Error)=>e.message.startsWith('mcp.host.orkview-sem-thread'));
    assert.throws(()=>criarServidorMcp({projeto:p.dir,host:'orkview',dispatchId:'a'.repeat(36)}),
      (e:Error)=>e.message.startsWith('mcp.host.orkview-sem-thread'));
  } finally {p.limpar();}
});

test('validarCanal aceita orkview', () => {
  assert.equal(validarCanal('orkview'),'orkview');
  assert.equal(CANAIS_DE_CONDUCAO.orkview.origem,'cliente MCP local do dono (orkview)');
});

test('CLI mcp install recusa orkview', () => {
  const p=projetoTemporario('orkview-install');
  try {
    const r=spawnSync(process.execPath,[path.resolve(__dirname,'../../dist/index.js'),'mcp','install','--project',p.dir,'--host','orkview','--dry-run'],{encoding:'utf8'});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/ork mcp serve\|install/);
  } finally {p.limpar();}
});
