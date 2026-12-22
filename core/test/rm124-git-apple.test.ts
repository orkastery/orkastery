import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { novaThread, gravarThread } from '../src/thread';
import { adicionarClaim } from '../src/claims';
import { exec } from '../src/util';
import { ambienteGitMcp, commitMcp, estadoGitMcp, estadoGitMcpEmTeste, identidadeDoWorkerMcp,
  PedidoCommitMcp } from '../src/mcp-git';

isolarConfiguracaoGlobalDoGit('rm124-git-apple');

const CONFIGURACAO_EMBUTIDA_APPLE =
  'unknown\0credential.helper\nosxkeychain\0unknown\0init.defaultbranch\nmain\0';

test('RM-124 ambiente darwin omite o sistema sem herdar GIT_* nas demais plataformas', () => {
  const entrada = { HOME: '/fixture', USER: 'teste', GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG_GLOBAL: '/fora',
    GIT_DIR: '/fora', GIT_SSH_COMMAND: 'NAO_EXECUTAR' };
  const darwin = ambienteGitMcp(entrada, 'darwin');
  assert.equal(darwin.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(darwin.GIT_CONFIG_GLOBAL, undefined);
  assert.deepEqual(Object.keys(ambienteGitMcp(entrada, 'linux')).filter(chave => chave.startsWith('GIT_')), []);
});

test('RM-124 referência pública mantém paridade em PT-BR e inglês', () => {
  const raiz = path.resolve(__dirname, '..', '..', '..');
  const pt = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.md'), 'utf8');
  const en = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.en.md'), 'utf8');
  assert.match(pt, /macOS[\s\S]*GIT_CONFIG_NOSYSTEM=1[\s\S]*configuração global[\s\S]*helper de credencial[\s\S]*ork_git_status[\s\S]*ork_git_commit[\s\S]*ChildProcess/);
  assert.match(en, /macOS[\s\S]*GIT_CONFIG_NOSYSTEM=1[\s\S]*global configuration[\s\S]*credential helper[\s\S]*ork_git_status[\s\S]*ork_git_commit[\s\S]*ChildProcess/);
});

test('RM-124 roadmap e changelog registram escopo sem antecipar a prova real', () => {
  const raiz = path.resolve(__dirname, '..', '..', '..');
  const roadmap = fs.readFileSync(path.join(raiz, 'docs/roadmap/RM-124-git-da-apple-no-mcp.md'), 'utf8');
  const indice = fs.readFileSync(path.join(raiz, 'docs/roadmap/README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(raiz, 'CHANGELOG.md'), 'utf8');
  const versao = changelog.slice(changelog.indexOf('## [0.6.27] - 2026-12-21'), changelog.indexOf('## [0.6.26]'));
  assert.match(roadmap, /issue #373[\s\S]*somente em `darwin`[\s\S]*job `portabilidade-macos` prova o Git real no PR[\s\S]*registra a evidência depois do merge/);
  assert.match(roadmap, /Sem `\/proc`[\s\S]*ciclo de vida do `ChildProcess`[\s\S]*`\/proc\/<pid>\/stat` no Linux/);
  assert.match(roadmap, /entrou na `main` pelo PR #377 e saiu na 0\.6\.27/);
  assert.match(roadmap, /nenhum resultado real em macOS é declarado/);
  assert.match(indice, /RM-124-git-da-apple-no-mcp\.md[\s\S]*(?:Branch criada|Mesclado)[\s\S]*Não implantado/);
  assert.match(versao, /Git da Apple no MCP \(RM-124\)[\s\S]*ork_git_status[\s\S]*ork_git_commit[\s\S]*Git fixo do sistema[\s\S]*GIT_\*/);
  assert.doesNotMatch([roadmap, versao].join('\n'), /\/Users\/|\/home\/|arm64|Apple Git-[0-9]+/);
});

async function fixture(fn: (f: { raiz: string; id: string; pedido: PedidoCommitMcp }) => Promise<void>) {
  const p = projetoTemporario('rm124-git-apple');
  try {
    const t = novaThread(p.carregado, { nome: 'RM-124 Git Apple', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, t);
    const wt = t.worktree!;
    const git = (args: string[]) => {
      const r = exec('/usr/bin/git', args, wt);
      assert.equal(r.ok, true, r.stderr);
      return r.stdout;
    };
    const arquivo = 'rm124.txt';
    fs.writeFileSync(path.join(wt, arquivo), 'configuracao isolada\n');
    adicionarClaim(p.dir, t.id, { arquivo, alegacao: 'fixture RM-124', fase: 'GO',
      verificar: ['node -e "process.exit(0)"'] });
    await fn({ raiz: p.dir, id: t.id, pedido: { threadId: t.id, expectedHead: git(['rev-parse', 'HEAD']).trim(),
      paths: [arquivo], mensagem: 'teste: RM-124 Git Apple' } });
  } finally { p.limpar(); }
}

test('RM-124 reproduz unknown sem NOSYSTEM', async () => fixture(async f => {
  assert.throws(() => estadoGitMcpEmTeste(f.raiz, f.id,
    { plataforma: 'linux', configuracaoEmbutida: CONFIGURACAO_EMBUTIDA_APPLE }),
  /mcp\.git\.execution-profile\.unsupported: configuracao preservada \(inventario inconclusivo\)/);
}));

test('RM-124 configuração embutida e ausência de proc permitem status e commit em darwin', async () => fixture(async f => {
  const cenario = { plataforma: 'darwin' as const, configuracaoEmbutida: CONFIGURACAO_EMBUTIDA_APPLE };
  assert.equal(estadoGitMcpEmTeste(f.raiz, f.id, cenario).source.head, f.pedido.expectedHead);
  const resultado = await commitMcp(f.raiz, f.pedido, undefined, undefined,
    { depoisDoAdd: () => undefined, procIndisponivel: true, ...cenario });
  assert.equal(resultado.ok, true, resultado.erro ?? '');
}));

test('RM-124 caminho portátil recusa worker que já saiu ou recebeu sinal', () => {
  const vivo = { pid: process.pid, exitCode: null, signalCode: null };
  assert.equal(identidadeDoWorkerMcp(vivo, true), `child:${process.pid}`);
  assert.equal(identidadeDoWorkerMcp({ ...vivo, exitCode: 0 }, true), undefined);
  assert.equal(identidadeDoWorkerMcp({ ...vivo, signalCode: 'SIGTERM' }, true), undefined);
});

test('RM-124 Linux mantém starttime e só força caminho portátil pela porta de teste', {
  skip: process.platform !== 'linux' || !fs.existsSync(`/proc/${process.pid}/stat`),
}, () => {
  const vivo = { pid: process.pid, exitCode: null, signalCode: null };
  assert.match(identidadeDoWorkerMcp(vivo) ?? '', new RegExp(`^proc:${process.pid}:[0-9]+$`));
  assert.equal(identidadeDoWorkerMcp(vivo, true), `child:${process.pid}`);
});

test('RM-124 macOS real via MCP', { skip: process.platform !== 'darwin' }, async () => fixture(async f => {
  assert.equal(estadoGitMcp(f.raiz, f.id).source.head, f.pedido.expectedHead);
  const resultado = await commitMcp(f.raiz, f.pedido);
  assert.equal(resultado.ok, true, resultado.erro ?? '');
}));
