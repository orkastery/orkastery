/**
 * RM-079, acréscimo de 29/11/2026 (C5 da ork-rm079retiaut): na mesma thread, a `ork_claim_withdraw` devolve a recusa sem
 * substituta e a `verify-head` com `isError: true` e o mesmo objeto que o `--json` do CLI imprime para a mesma claim,
 * com o mesmo pedido; a claim segue ativa. O objeto nasce em pt-BR mesmo com outro locale ativo no processo (D8 do
 * PLAN). Depois do `verify_run` no HEAD com a substituta verde, a retirada pelo MCP sai sem `isError`, com
 * `estado: 'retirada'` e a projeção da claim sem a lista `verificar`.
 */

import { strict as assert } from 'node:assert';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ativarLocale } from '../src/locale';
import { criarServidorMcp } from '../src/mcp-server';
import { impressaoDosComandos } from '../src/verify';
import {
  cenarioDaRetirada, CREDENCIAL_GENERICA, LANG_PT, MARCADOR_DO_MOTIVO, MARCADOR_DO_VERIFICAR, MOTIVO_DA_RECUSA, retirar,
} from './rm079-recusa-apoio';

const cenario = cenarioDaRetirada('rm079-recusa-mcp');
after(() => cenario.limpar());

interface Resposta { isError?: boolean; content: Array<{ type: string; text: string }> }

const texto = (r: Resposta): string => r.content.map((c) => c.text).join('');

test('RM-079 recusa C5: a ork_claim_withdraw devolve as recusas com isError e o mesmo objeto do --json do CLI', async () => {
  const thread = cenario.novaThread('mcp');
  const claim = cenario.claimARetirar(thread, 'mcp');
  const substituta = cenario.novaSubstituta(thread);
  const server = criarServidorMcp({ projeto: cenario.dir, host: 'claude-code' });
  const client = new Client({ name: 'rm079-recusa-mcp', version: '1' }, { capabilities: {} });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);
    await client.connect(ct);
    const withdraw = async (args: Record<string, unknown>): Promise<Resposta> =>
      await client.callTool({ name: 'ork_claim_withdraw', arguments: { threadId: thread, claimId: claim.id, ...args } }) as Resposta;
    const semSubstituta = ['--motivo-tipo', 'erro', '--motivo', MOTIVO_DA_RECUSA, '--json'];
    const verifyHead = ['--motivo-tipo', 'substituicao', '--substituida-por', substituta.id, '--motivo', MOTIVO_DA_RECUSA, '--json'];

    // Sem substituta: o CLI abre o pedido, e o MCP, chamado com o ingles ativo no processo, reaproveita o mesmo.
    const cliSem = retirar(cenario, LANG_PT, thread, claim.id, ...semSubstituta);
    assert.equal(cliSem.status, 1, cliSem.stderr);
    let mcpSem: Resposta;
    ativarLocale('en');
    try {
      mcpSem = await withdraw({ motivoTipo: 'erro', motivo: MOTIVO_DA_RECUSA });
    } finally { ativarLocale(undefined); }
    assert.equal(mcpSem.isError, true, 'a recusa sem substituta volta como erro');
    const objetoSem = JSON.parse(texto(mcpSem)) as Record<string, unknown>;
    assert.deepEqual(objetoSem, JSON.parse(cliSem.stdout), 'o mesmo objeto do --json do CLI');
    assert.equal(objetoSem.motivo, 'claims.retirada-sem-substituta');
    assert.equal(objetoSem.pedidoId, cenario.pedidoDoLedger(thread));
    assert.equal(objetoSem.detalhe, 'retirada tipada sem claim substituta verde');

    // Substituta sem verify no HEAD: o mesmo objeto nos dois transportes.
    const cliHead = retirar(cenario, LANG_PT, thread, claim.id, ...verifyHead);
    assert.equal(cliHead.status, 1, cliHead.stderr);
    const mcpHead = await withdraw({ motivoTipo: 'substituicao', substituidaPor: substituta.id, motivo: MOTIVO_DA_RECUSA });
    assert.equal(mcpHead.isError, true, 'a recusa verify-head volta como erro');
    const objetoHead = JSON.parse(texto(mcpHead)) as Record<string, unknown>;
    assert.deepEqual(objetoHead, JSON.parse(cliHead.stdout));
    assert.equal(objetoHead.motivo, 'claims.substituta.verify-head');
    assert.equal(objetoHead.verificarSha256, impressaoDosComandos(claim.verificar));

    for (const r of [mcpSem, mcpHead]) {
      for (const dado of [...claim.verificar, MARCADOR_DO_VERIFICAR, CREDENCIAL_GENERICA, MARCADOR_DO_MOTIVO, 'segredo@']) {
        assert.equal(texto(r).includes(dado), false, `a resposta da recusa trouxe "${dado}"`);
      }
    }
    assert.notEqual(cenario.estado(thread, claim.id), 'retirada', 'a claim continua ativa');

    // Com a substituta verde no ultimo verify_run do HEAD, a retirada pelo MCP segue como antes.
    cenario.verifyRunNoHead(thread, [[substituta, true]]);
    const aceita = await withdraw({ motivoTipo: 'substituicao', substituidaPor: substituta.id, motivo: 'troca pela substituta verde' });
    assert.notEqual(aceita.isError, true, texto(aceita));
    const objetoAceita = JSON.parse(texto(aceita)) as { estado: string; claim: Record<string, unknown> };
    assert.equal(objetoAceita.estado, 'retirada');
    assert.equal(objetoAceita.claim.id, claim.id);
    assert.equal(objetoAceita.claim.verificarSha256, impressaoDosComandos(claim.verificar));
    assert.equal('verificar' in objetoAceita.claim, false);
    assert.equal(cenario.estado(thread, claim.id), 'retirada');
  } finally {
    await client.close();
    await server.close();
  }
});
