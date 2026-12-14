/** RM-127: o bundle e a pista usam o manifesto e o HEAD da mesma arvore. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, commitar, isolarConfiguracaoGlobalDoGit } from './apoio';
import { adicionarClaim, lerClaims } from '../src/claims';
import { comandosDoBundle, prepararBundleDaThread } from '../src/ci';
import { executarFormaCi } from '../src/executor-pedido-conducao';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { chaveDoReciboDeProva, impressaoDosComandos } from '../src/recibo-prova';
import { manifestoDaBranch } from '../src/manifest';
import { executarPreparoMcpNoProcesso } from '../src/mcp-ci';
import { conferirBundle } from '../src/ship-publicar';
import { branchDaWorktree } from '../src/worktree';
import { pedidosAbertosDeConducao } from '../src/pedido-conducao';
import { exec } from '../src/util';
import type { EventoLedger } from '../src/types';

isolarConfiguracaoGlobalDoGit('rm127-bundle-manifesto-head');

test('T1: CLI, worker MCP e executor usam os comandos do manifesto versionado no HEAD', async (t) => {
  const p = projetoTemporario('rm127-manifesto-head');
  try {
    const manifesto = path.join(p.dir, 'orkastery.yaml');
    const original = fs.readFileSync(manifesto, 'utf8');
    commitar(p.dir, 'orkastery.yaml', original, 'test: versionar manifesto base');
    const thread = novaThread(p.carregado, { nome: 'manifesto do HEAD', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, thread);
    const wt = thread.worktree!;
    const comBuild = original.replace(/^verify:\n/m, 'verify:\n  build: "node -e \\\"process.exit(0)\\\""\n');
    assert.notEqual(comBuild, original);
    const head = commitar(wt, 'orkastery.yaml', comBuild, 'test: manifesto da branch');
    adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'claim da fixture RM-127', fase: 'GO',
      verificar: ['node -e "process.exit(0)"'] });
    const claims = lerClaims(p.dir, thread.id).filter((claim) => claim.estado !== 'retirada');
    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: head, recibo: chaveDoReciboDeProva(p.dir, thread.id, head), veredito: 'verdade sustentada', parcial: false,
      check: { modo: 'agile', origem: 'manifesto' }, claims: claims.map((claim) => ({ id: claim.id,
        verificarSha256: impressaoDosComandos(claim.verificar), verificado: true, motivo: null })),
    });

    const esperados = comandosDoBundle(manifestoDaBranch(p.carregado, head));
    assert.ok(esperados.some((comando) => comando.name === 'build'));

    const cli = prepararBundleDaThread(p.carregado, thread.id);
    assert.deepEqual(JSON.parse(fs.readFileSync(cli.caminho, 'utf8')).commands, esperados);

    const gitMcp = require('../src/mcp-git') as typeof import('../src/mcp-git');
    t.mock.method(gitMcp, 'perfilGitMcp', () => 'perfil-passivo-da-fixture');
    t.mock.method(gitMcp, 'gitPassivoMcp', () => branchDaWorktree(thread));
    const mcp = executarPreparoMcpNoProcesso(p.dir, { threadId: thread.id, expectedHead: head });
    assert.equal(mcp.ok, true, mcp.ok ? '' : mcp.erro);
    assert.deepEqual(JSON.parse(fs.readFileSync(cli.caminho, 'utf8')).commands, esperados);

    const pedidoEvento: EventoLedger = { ts: new Date().toISOString(), thread: thread.id, tipo: 'gate_blocked',
      eventId: 'pedido-rm127-ci', fase: 'GO', origem: 'mcp.request_conduction', motivo: 'conducao.acao-necessaria',
      despacho: 'despacho-rm127-ci', sessionId: 'sessao-rm127-ci', comando: `ork ci prepare ${thread.id}` };
    const pedido = pedidosAbertosDeConducao([pedidoEvento], thread.id)[0];
    const eventos: EventoLedger[] = [];
    const executor = executarFormaCi(p.carregado, pedido, {
      destino: () => wt,
      head: () => head,
      sobTomada: ((_raiz: string, _thread: string, _pedido: unknown, executar: () => unknown) => executar()) as never,
      commit: ((_raiz: string, entrada: { paths: string[] }) => {
        eventos.push({ ts: new Date().toISOString(), thread: thread.id, tipo: 'mcp_git_committed',
          eventId: 'commit-rm127-ci', commit: 'b'.repeat(40), paths: entrada.paths });
        return { ok: true, commit: 'b'.repeat(40), erro: null, estadoAuditado: true };
      }) as never,
      lerEventos: () => eventos,
    });
    assert.equal(executor.ok, true, executor.detalhe);
    assert.deepEqual(JSON.parse(fs.readFileSync(cli.caminho, 'utf8')).commands, esperados);

    const bytes = fs.readFileSync(cli.caminho, 'utf8');
    const bundleHead = commitar(wt, cli.arquivo, bytes, `ci(${thread.id}): bundle da fixture`);
    const conferido = conferirBundle(p.dir, thread, branchDaWorktree(thread), bundleHead, esperados);
    assert.equal(conferido.estado, 'feita', conferido.texto);
    assert.ok(lerLedger(dirThread(p.dir, thread.id)).some((evento) => evento.tipo === 'ci_bundle_prepared'));
    assert.equal(exec('/usr/bin/git', ['status', '--porcelain'], wt).stdout, '');
  } finally { p.limpar(); }
});
