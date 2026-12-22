/** RM-130: Git do MCP sem teto fixo de saída nem de nomes. Git real em fixtures locais, sem rede. */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { novaThread, gravarThread } from '../src/thread';
import { adicionarClaim } from '../src/claims';
import { comoOGitSaiu, commitMcp, estadoGitMcp, gitPassivoMcp, LIMITE_DE_SAIDA_DO_GIT, PedidoCommitMcp, recusaDoGit } from '../src/mcp-git';

isolarConfiguracaoGlobalDoGit('rm130-git');

const TETO_ANTIGO = 256 * 1024;
const NOMES_ANTIGOS = 4096;
/** Literal, para o caso cobrar o valor declarado sem depender da constante do produto. */
const LIMITE_ESPERADO = 64 * 1024 * 1024;
const ARQUIVO = 'produto.txt';

interface Fixture {
  raiz: string; wt: string; id: string; pedido: PedidoCommitMcp;
  git: (args: string[], input?: string | Buffer) => string;
  /** Preenche o índice com um só blob, sem criar arquivo no disco. */
  indexar: (nomes: string[], gitlink?: string) => void;
  /** Tamanho real, em bytes, da primeira leitura do inventário. */
  bytesDoIndice: () => number;
}

async function fixture(fn: (f: Fixture) => void | Promise<void>): Promise<void> {
  const p = projetoTemporario('rm130-git');
  try {
    const t = novaThread(p.carregado, { nome: 'indice grande', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, t);
    const wt = t.worktree!;
    const git = (args: string[], input?: string | Buffer): string => {
      const r = spawnSync('/usr/bin/git', args, { cwd: wt, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
      assert.equal(r.status, 0, `git ${args[0]}: ${r.stderr || r.error?.message}`);
      return r.stdout;
    };
    fs.writeFileSync(path.join(wt, ARQUIVO), 'conteudo autorizado\n');
    adicionarClaim(p.dir, t.id, { arquivo: ARQUIVO, alegacao: 'fixture de commit delimitado', fase: 'PLAN',
      verificar: ['node -e "process.exit(0)"'] });
    const head = git(['rev-parse', 'HEAD']).trim();
    await fn({ raiz: p.dir, wt, id: t.id, git,
      pedido: { threadId: t.id, expectedHead: head, paths: [ARQUIVO], mensagem: 'commit da fixture' },
      indexar: (nomes, gitlink) => {
        const blob = git(['hash-object', '-w', '--stdin'], 'x\n').trim();
        git(['update-index', '-z', '--index-info'], nomes.map((n) => `100644 ${blob}\t${n}\0`).join('') +
          (gitlink ? `160000 ${head}\t${gitlink}\0` : ''));
      },
      bytesDoIndice: () => Buffer.byteLength(git(['ls-files', '--stage', '-z'])) });
  } finally { p.limpar(); }
}

const numerados = (total: number, prefixo: string): string[] =>
  Array.from({ length: total }, (_, i) => prefixo + String(i).padStart(5, '0'));
const NOMES_LONGOS = numerados(1500, `pasta/${'n'.repeat(170)}`);
const NOMES_CURTOS = numerados(4200, 'n');

test('RM130-STATUS: consulta devolve os HEADs reais com inventario acima de 256 KiB', () => fixture((f) => {
  f.indexar(NOMES_LONGOS);
  assert.ok(f.bytesDoIndice() > TETO_ANTIGO, 'a fixture precisa passar do teto antigo');
  const r = estadoGitMcp(f.raiz, f.id);
  assert.equal(r.source.head, f.git(['rev-parse', 'HEAD']).trim());
  assert.equal(r.destination.head, f.git(['rev-parse', `refs/heads/${r.destination.branch}`]).trim());
}));

test('RM130-COMMIT: worker real commita so o caminho pedido com inventario acima de 256 KiB', () => fixture(async (f) => {
  f.indexar(NOMES_LONGOS);
  f.git(['commit', '-q', '-m', 'indice grande']);
  assert.ok(f.bytesDoIndice() > TETO_ANTIGO, 'a fixture precisa passar do teto antigo');
  const pai = f.git(['rev-parse', 'HEAD']).trim();
  const r = await commitMcp(f.raiz, { ...f.pedido, expectedHead: pai });
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(r.estadoAuditado, true);
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), r.commit);
  assert.equal(f.git(['rev-parse', 'HEAD^']).trim(), pai);
  assert.deepEqual(f.git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', r.commit!]).split('\0').filter(Boolean),
    [ARQUIVO]);
}));

test('RM130-NOMES aceita: mais de 4096 arquivos com inventario abaixo de 256 KiB', () => fixture((f) => {
  f.indexar(NOMES_CURTOS);
  assert.ok(f.bytesDoIndice() < TETO_ANTIGO, 'o caso precisa isolar a contagem de nomes do teto de saida');
  assert.equal(estadoGitMcp(f.raiz, f.id).source.head, f.pedido.expectedHead);
}));

test('RM130-NOMES gitlink: gitlink depois de 4096 nomes continua recusado', () => fixture((f) => {
  f.indexar(NOMES_CURTOS, 'zzz-submodulo');
  const nomes = f.git(['ls-files', '-z']).split('\0').filter(Boolean);
  assert.ok(nomes.length > NOMES_ANTIGOS);
  assert.equal(nomes.at(-1), 'zzz-submodulo');
  assert.throws(() => estadoGitMcp(f.raiz, f.id), { message: 'mcp.git.execution-profile.unsupported: gitlinks' });
}));

test('RM130-NOMES filtro: filtro efetivo so no ultimo de mais de 4096 nomes continua recusado', () => fixture((f) => {
  f.indexar([...NOMES_CURTOS, 'zzz-filtrado']);
  fs.writeFileSync(path.join(f.wt, '.gitattributes'), 'zzz-filtrado filter=fixture\n');
  const nomes = f.git(['ls-files', '-z']).split('\0').filter(Boolean);
  assert.ok(nomes.length > NOMES_ANTIGOS);
  assert.equal(nomes.at(-1), 'zzz-filtrado');
  assert.throws(() => estadoGitMcp(f.raiz, f.id),
    { message: 'mcp.git.execution-profile.unsupported: filtro efetivo preservado' });
}));

test('RM130-MEMORIA limite: 64 MiB passam e um byte a mais recusa sem expor a saida', () => fixture((f) => {
  const marca = 'CONTEUDO-RESERVADO';
  const gravar = (bytes: number): string => {
    const conteudo = Buffer.alloc(bytes, 'x');
    conteudo.write(marca);
    return f.git(['hash-object', '-w', '--stdin'], conteudo).trim();
  };
  assert.equal(gitPassivoMcp(f.wt, ['cat-file', 'blob', gravar(LIMITE_ESPERADO)]).length, LIMITE_ESPERADO);
  const acima = gravar(LIMITE_ESPERADO + 1);
  assert.throws(() => gitPassivoMcp(f.wt, ['cat-file', 'blob', acima]), (e: Error) => {
    assert.match(e.message, /^mcp\.git\.output\.limit: git cat-file .*64 MiB/);
    for (const vedado of ['ENOBUFS', 'SIGKILL', marca, acima]) assert.equal(e.message.includes(vedado), false, vedado);
    return true;
  });
  assert.equal(LIMITE_DE_SAIDA_DO_GIT, LIMITE_ESPERADO);
}));

test('RM130-MEMORIA status: inventario acima de 64 MiB recusa e nunca vira lista parcial', () => fixture((f) => {
  // O gitlink no fim fica alem do corte: aceitar a saida parcial esconderia a recusa dele.
  f.indexar(numerados(17000, 'n'.repeat(4000)), 'zzz-submodulo');
  assert.ok(f.bytesDoIndice() > LIMITE_ESPERADO, 'a fixture precisa passar do limite');
  assert.throws(() => estadoGitMcp(f.raiz, f.id), /^Error: mcp\.git\.output\.limit: git ls-files .*64 MiB/);
}));

test('RM130-MEMORIA prazo: so ENOBUFS vira output.limit; prazo e demais falhas seguem em command.failed', () => {
  const erro = (code: string): Error => Object.assign(new Error(`spawnSync ${code}`), { code });
  const prazo = { status: null, signal: 'SIGKILL' as const, error: erro('ETIMEDOUT') };
  assert.equal(recusaDoGit('ls-files', prazo), 'command.failed: git ls-files interrompido por SIGKILL (ETIMEDOUT)');
  for (const r of [prazo, { status: null, error: erro('ENOENT') }, { status: 128 }])
    assert.equal(recusaDoGit('config', r), `command.failed: git config ${comoOGitSaiu(r)}`);
  for (const signal of ['SIGKILL' as const, null]) {
    const mensagem = recusaDoGit('ls-files', { status: signal ? null : 0, signal, error: erro('ENOBUFS') });
    assert.match(mensagem, /^output\.limit: git ls-files .*64 MiB/);
    assert.doesNotMatch(mensagem, /ENOBUFS|SIGKILL/);
  }
});

test('RM130-ARTEFATO: docs/ da raiz nao versiona check.md, goal.md nem plan.md', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const artefatos = ['docs/check.md', 'docs/goal.md', 'docs/plan.md'];
  const listar = (...opcoes: string[]): string[] => {
    const r = spawnSync('/usr/bin/git', ['ls-files', '-z', ...opcoes, '--', ...artefatos], { cwd: raiz, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ls-files: ${r.stderr || r.error?.message}`);
    return r.stdout.split('\0').filter(Boolean);
  };
  // Remocao ainda nao commitada conta como remocao: o caso vale antes e depois do commit dela.
  const apagados = new Set(listar('--deleted'));
  assert.deepEqual(listar().filter((arquivo) => !apagados.has(arquivo)), []);
});
