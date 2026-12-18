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
import { chaveDoReciboDeProva, claimsSha256DasAtivas, impressaoDosComandos } from '../src/recibo-prova';
import { manifestoDaBranch } from '../src/manifest';
import { executarPreparoMcpNoProcesso } from '../src/mcp-ci';
import { executarCommitMcpNoProcesso } from '../src/mcp-git';
import { conferirBundle } from '../src/ship-publicar';
import { branchDaWorktree } from '../src/worktree';
import { pedidosAbertosDeConducao } from '../src/pedido-conducao';
import { exec } from '../src/util';
import { rodadaValeParaHead, rodadaVigente } from '../src/ci-bundle-derivacao';
import type { Claim, EventoLedger } from '../src/types';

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

test('T2: a porta pura preserva o verifyRun ancestral e vincula a derivação ao HEAD atual', () => {
  const claim = { id: 'C1', estado: 'pendente', verificar: ['true'] } as unknown as Claim;
  const claims = [claim];
  const commit = 'a'.repeat(40), head = 'b'.repeat(40);
  const rodada: EventoLedger = { ts: new Date().toISOString(), thread: 'ork-fixture', tipo: 'verify_run',
    eventId: 'verify-rm127-puro', commit, veredito: 'verdade sustentada', parcial: false,
    recibo: { claimsSha256: claimsSha256DasAtivas(claims) },
    claims: [{ id: claim.id, verificarSha256: impressaoDosComandos(claim.verificar) }] };
  const aceita = rodadaVigente({ thread: 'ork-fixture', eventos: [rodada], claims,
    repositorio: '/repositorio-nao-consultado', head, valeParaHead: () => true });
  assert.equal(aceita.ok, true);
  assert.deepEqual(aceita.ok && aceita.derivacao, { contrato: 'ork.ci-bundle-derivacao/v1', thread: 'ork-fixture',
    head, verifyRun: rodada.eventId, claimsSha256: claimsSha256DasAtivas(claims) });
  const recusa = rodadaVigente({ thread: 'ork-fixture', eventos: [rodada], claims,
    repositorio: '/repositorio-nao-consultado', head, valeParaHead: () => false });
  assert.deepEqual(recusa, { ok: false, causa: 'head', commit });
});

test('T2: a regra Git aceita só blobs regulares sob .ork-ci e compara caminhos crus', () => {
  const p = projetoTemporario('rm127-regra-head');
  const merges = projetoTemporario('rm127-regra-merge');
  try {
    const git = (raiz: string, args: string[]): string => {
      const resultado = exec('/usr/bin/git', args, raiz);
      assert.equal(resultado.ok, true, resultado.stderr);
      return resultado.stdout.trim();
    };
    const base = git(p.dir, ['rev-parse', 'HEAD']);
    assert.equal(rodadaValeParaHead(p.dir, base, base), true);
    const bundle = commitar(p.dir, '.ork-ci/fixture.json', '{}\n', 'test: bundle regular');
    assert.equal(rodadaValeParaHead(p.dir, base, bundle), true);
    const produto = commitar(p.dir, 'core/produto.ts', 'export const produto = true;\n', 'test: produto');
    assert.equal(rodadaValeParaHead(p.dir, bundle, produto), false);
    const espaco = commitar(p.dir, ' .ork-ci/fora.js', 'fora\n', 'test: espaco inicial');
    assert.equal(rodadaValeParaHead(p.dir, produto, espaco), false);

    const antesDoLink = espaco;
    fs.symlinkSync('../README.md', path.join(p.dir, '.ork-ci', 'link'));
    git(p.dir, ['add', '--', '.ork-ci/link']);
    git(p.dir, ['commit', '-m', 'test: symlink no bundle']);
    const link = git(p.dir, ['rev-parse', 'HEAD']);
    assert.equal(rodadaValeParaHead(p.dir, antesDoLink, link), false);

    const antesDoGitlink = link;
    git(p.dir, ['update-index', '--add', '--cacheinfo', `160000,${base},.ork-ci/sub`]);
    git(p.dir, ['commit', '-m', 'test: gitlink no bundle']);
    const gitlink = git(p.dir, ['rev-parse', 'HEAD']);
    assert.equal(rodadaValeParaHead(p.dir, antesDoGitlink, gitlink), false);

    git(p.dir, ['checkout', '-q', '-b', 'fora-da-linha', base]);
    const outro = commitar(p.dir, '.ork-ci/outro.json', '{}\n', 'test: outra linha');
    git(p.dir, ['checkout', '-q', 'main']);
    assert.equal(rodadaValeParaHead(p.dir, outro, produto), false);

    const baseMerge = git(merges.dir, ['rev-parse', 'HEAD']);
    git(merges.dir, ['checkout', '-q', '-b', 'lado', baseMerge]);
    commitar(merges.dir, 'core/lado.ts', 'export const lado = true;\n', 'test: produto lateral');
    git(merges.dir, ['checkout', '-q', 'main']);
    git(merges.dir, ['merge', '-q', '-s', 'ours', '--no-ff', '-m', 'test: merge com arvore igual', 'lado']);
    const mergeIgual = git(merges.dir, ['rev-parse', 'HEAD']);
    assert.equal(rodadaValeParaHead(merges.dir, baseMerge, mergeIgual), true);
    git(merges.dir, ['checkout', '-q', '-b', 'merge-com-produto', baseMerge]);
    git(merges.dir, ['merge', '-q', '--no-ff', '-m', 'test: merge com produto', 'lado']);
    const mergeProduto = git(merges.dir, ['rev-parse', 'HEAD']);
    assert.equal(rodadaValeParaHead(merges.dir, baseMerge, mergeProduto), false);
  } finally {
    p.limpar();
    merges.limpar();
  }
});

function gitDaFixture(raiz: string, args: string[]): string {
  const resultado = exec('/usr/bin/git', args, raiz);
  assert.equal(resultado.ok, true, resultado.stderr);
  return resultado.stdout.trim();
}

test('A1: gitlink de produto com ignore = all no .gitmodules é recusado', () => {
  const p = projetoTemporario('rm127-gitlink-ignorado');
  try {
    const primeiro = gitDaFixture(p.dir, ['rev-parse', 'HEAD']);
    const segundo = commitar(p.dir, '.gitmodules',
      '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ./vendor-lib\n\tignore = all\n', 'test: submodulo ignorado');
    gitDaFixture(p.dir, ['update-index', '--add', '--cacheinfo', `160000,${primeiro},vendor/lib`]);
    gitDaFixture(p.dir, ['commit', '-m', 'test: gitlink de produto']);
    const verificado = gitDaFixture(p.dir, ['rev-parse', 'HEAD']);
    gitDaFixture(p.dir, ['update-index', '--cacheinfo', `160000,${segundo},vendor/lib`]);
    gitDaFixture(p.dir, ['commit', '-m', 'test: sobe o gitlink de produto']);
    const head = gitDaFixture(p.dir, ['rev-parse', 'HEAD']);

    // Controle: a configuração da fixture esconde mesmo a mudança de um diff comum.
    assert.equal(gitDaFixture(p.dir, ['diff', '--raw', verificado, head, '--']), '');
    assert.match(gitDaFixture(p.dir, ['diff-tree', '-r', '--ignore-submodules=none', verificado, head]), /\tvendor\/lib$/);
    assert.equal(rodadaValeParaHead(p.dir, verificado, head), false);
  } finally { p.limpar(); }
});

test('A1: diff.relative numa subpasta não esconde arquivo mudado fora dela', () => {
  const p = projetoTemporario('rm127-diff-relativo');
  try {
    const verificado = commitar(p.dir, 'projeto/README.md', '# subprojeto\n', 'test: projeto na subpasta');
    const head = commitar(p.dir, 'core/fora.ts', 'export const fora = true;\n', 'test: produto fora da subpasta');
    gitDaFixture(p.dir, ['config', 'diff.relative', 'true']);
    const subpasta = path.join(p.dir, 'projeto');

    // Controle: a partir da subpasta, um diff comum não mostra o arquivo de fora.
    assert.equal(gitDaFixture(subpasta, ['diff', '--raw', verificado, head, '--']), '');
    assert.equal(rodadaValeParaHead(subpasta, verificado, head), false);
  } finally { p.limpar(); }
});

test('A2: commits de linhas diferentes que só diferem em .ork-ci são recusados pela ancestralidade', () => {
  const p = projetoTemporario('rm127-linhas-diferentes');
  try {
    const base = gitDaFixture(p.dir, ['rev-parse', 'HEAD']);
    gitDaFixture(p.dir, ['checkout', '-q', '-b', 'linha-a', base]);
    const linhaA = commitar(p.dir, '.ork-ci/fixture.json', '{"linha":"a"}\n', 'test: bundle da linha a');
    gitDaFixture(p.dir, ['checkout', '-q', '-b', 'linha-b', base]);
    const linhaB = commitar(p.dir, '.ork-ci/fixture.json', '{"linha":"b"}\n', 'test: bundle da linha b');

    // Controle: o diff sozinho seria aceito (um blob regular, modificado, sob .ork-ci/).
    assert.match(gitDaFixture(p.dir, ['diff', '--raw', linhaA, linhaB, '--']),
      /^:100644 100644 [0-9a-f]+ [0-9a-f]+ M\t\.ork-ci\/fixture\.json$/);
    assert.equal(rodadaValeParaHead(p.dir, base, linhaB), true);
    assert.equal(rodadaValeParaHead(p.dir, linhaA, linhaB), false);
    assert.equal(rodadaValeParaHead(p.dir, linhaB, linhaA), false);
  } finally { p.limpar(); }
});

test('T2: preparo MCP e commit guardado reutilizam verify ancestral e ligam o bundle ao HEAD atual', async (t) => {
  const p = projetoTemporario('rm127-preparo-ancestral');
  try {
    const thread = novaThread(p.carregado, { nome: 'verify ancestral', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, thread);
    const wt = thread.worktree!;
    adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'claim da fixture ancestral', fase: 'GO',
      verificar: ['node -e "process.exit(0)"'] });
    const commitVerificado = exec('/usr/bin/git', ['rev-parse', 'HEAD'], wt).stdout.trim();
    const claims = lerClaims(p.dir, thread.id).filter((claim) => claim.estado !== 'retirada');
    const verify = registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitVerificado, recibo: chaveDoReciboDeProva(p.dir, thread.id, commitVerificado),
      veredito: 'verdade sustentada', parcial: false, check: { modo: 'agile', origem: 'manifesto' },
      claims: claims.map((claim) => ({ id: claim.id, verificarSha256: impressaoDosComandos(claim.verificar),
        verificado: true, motivo: null })),
    });
    const headAtual = commitar(wt, '.ork-ci/nota.txt', 'nota\n', `ci(${thread.id}): nota da fixture`);

    const gitMcp = require('../src/mcp-git') as typeof import('../src/mcp-git');
    t.mock.method(gitMcp, 'perfilGitMcp', () => 'perfil-passivo-da-fixture');
    t.mock.method(gitMcp, 'gitPassivoMcp', () => branchDaWorktree(thread));
    const preparo = executarPreparoMcpNoProcesso(p.dir, { threadId: thread.id, expectedHead: headAtual });
    assert.equal(preparo.ok, true, preparo.ok ? '' : preparo.erro);
    assert.equal(preparo.ok && preparo.derivacao.head, headAtual);
    assert.equal(preparo.ok && preparo.derivacao.verifyRun, verify.eventId);

    const arquivo = `.ork-ci/${thread.id}.json`;
    const commit = executarCommitMcpNoProcesso(p.dir, { threadId: thread.id, expectedHead: headAtual, paths: [arquivo],
      mensagem: `ci(${thread.id}): bundle da fixture` });
    assert.equal(commit.ok, true, commit.erro ?? '');
    assert.equal(commit.artefatosDerivados?.[0]?.head, headAtual);
    assert.equal(commit.artefatosDerivados?.[0]?.verifyRun, verify.eventId);
  } finally { p.limpar(); }
});
