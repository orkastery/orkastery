/** RM-037, acréscimo de 27/11/2026: o verify local usa a mesma forma do Markdown do CI. */
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { codigoDeSaidaDoChangelog, comandosDoManifesto } from '../src/verify';
import { exigirManifesto } from '../src/manifest';
import { checarChangelog, resolverBaseAtual } from '../src/changelog-check';
import { verificarDocs } from '../src/docs';
import { dirTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { exec } from '../src/util';

const RAIZ = path.resolve(__dirname, '../../..');
const MARKDOWNLINT = 'core/node_modules/.bin/markdownlint-cli2';

isolarConfiguracaoGlobalDoGit('rm037-verify-local');

test('RM037 M1: MD022 reprova a mesma execução do markdownlint no verify local e no CI', async () => {
  const manifesto = exigirManifesto(RAIZ).manifesto;
  const local = comandosDoManifesto(manifesto).find((comando) => comando.nome === 'typecheck');
  assert.equal(local?.comando, MARKDOWNLINT);

  const ci = fs.readFileSync(path.join(RAIZ, '.github/workflows/ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('\n  documentacao:'), ci.indexOf('\n  nucleo:'));
  assert.match(job, /- name: forma do Markdown\n\s+run: core\/node_modules\/\.bin\/markdownlint-cli2/);

  const mutante = { ...manifesto, verify: { ...manifesto.verify, typecheck: undefined } };
  assert.equal(comandosDoManifesto(mutante).some((comando) => comando.comando === MARKDOWNLINT), false,
    'o mutante sem markdownlint deixa o erro fora do verify local');

  // O pacote publica a declaração em .d.mts, que o moduleResolution legado do teste não encontra.
  const { lint } = createRequire(__filename)('markdownlint/sync') as {
    lint(opcoes: { strings: Record<string, string> }): Record<string, Array<{ ruleNames: string[] }>>;
  };
  const [erro] = lint({ strings: { 'md022.md': '# Título\n## Sem linha em branco\n' } })['md022.md'];
  assert.ok(erro.ruleNames.includes('MD022'));
});

function git(dir: string, ...args: string[]): string {
  const resultado = exec('git', args, dir);
  assert.equal(resultado.ok, true, `git ${args.join(' ')}: ${resultado.stderr}`);
  return resultado.stdout.trim();
}

function repoComMainLocalAtrasada(linhaRemota = false):
  { raiz: string; remoto: string; local: string; atual: string; limpar: () => void } {
  const raiz = dirTemporario('rm037-base-atual-raiz');
  const remoto = dirTemporario('rm037-base-atual-origin');
  const publicador = dirTemporario('rm037-base-atual-publicador');
  git(raiz, 'init', '-q', '-b', 'main');
  git(raiz, 'config', 'user.email', 'teste@orkastery.local');
  git(raiz, 'config', 'user.name', 'Teste Orkastery');
  fs.mkdirSync(path.join(raiz, 'core', 'src'), { recursive: true });
  fs.writeFileSync(path.join(raiz, 'core', 'src', 'modulo.ts'), 'export const valor = 1;\n');
  fs.writeFileSync(path.join(raiz, 'CHANGELOG.md'), '# Changelog\n\n## Não publicado\n\n### Corrigido\n\n## [0.1.0]\n');
  git(raiz, 'add', '-A');
  git(raiz, 'commit', '-q', '-m', 'base');
  git(raiz, 'tag', 'v0.1.0');
  const local = git(raiz, 'rev-parse', 'HEAD');

  git(remoto, 'init', '--bare', '-q', '-b', 'main');
  git(raiz, 'remote', 'add', 'origin', remoto);
  git(raiz, 'push', '-q', '-u', 'origin', 'main');
  git(publicador, 'clone', '-q', remoto, '.');
  git(publicador, 'config', 'user.email', 'teste@orkastery.local');
  git(publicador, 'config', 'user.name', 'Teste Orkastery');
  fs.writeFileSync(path.join(publicador, 'core', 'src', 'modulo.ts'), 'export const valor = 2;\n');
  if (linhaRemota) fs.writeFileSync(path.join(publicador, 'CHANGELOG.md'),
    '# Changelog\n\n## Não publicado\n\n### Corrigido\n\n- **Outra entrega:** linha própria.\n\n## [0.1.0]\n');
  git(publicador, 'add', '-A');
  git(publicador, 'commit', '-q', '-m', 'mudança já incorporada');
  git(publicador, 'push', '-q', 'origin', 'main');
  const atual = git(publicador, 'rev-parse', 'HEAD');

  git(raiz, 'fetch', '-q', 'origin', 'main');
  git(raiz, 'checkout', '-q', '-b', 'ork/candidata', 'origin/main');
  return { raiz, remoto, local, atual, limpar: () => {
    fs.rmSync(raiz, { recursive: true, force: true });
    fs.rmSync(remoto, { recursive: true, force: true });
    fs.rmSync(publicador, { recursive: true, force: true });
  } };
}

test('RM037 M2: base atual evita falso positivo e a main local atrasada sem remoto recebe causa tipada', () => {
  const f = repoComMainLocalAtrasada();
  try {
    assert.equal(git(f.raiz, 'rev-parse', 'main'), f.local);
    const base = resolverBaseAtual(f.raiz, 'main');
    assert.equal(base.ref, 'refs/remotes/origin/main');
    assert.equal(git(f.raiz, 'rev-parse', base.ref!), f.atual, 'os dois consumidores recebem a ponta remota atual');

    const certo = checarChangelog(f.raiz, { base: 'main', head: 'HEAD' });
    assert.equal(certo.ok, true, certo.detalhe);
    const mutante = checarChangelog(f.raiz, { base: 'refs/heads/main', head: 'HEAD' });
    assert.equal(mutante.motivo, 'changelog.linha-ausente', 'comparar com a main local atrasada cria falso positivo');
    const docsCertos = verificarDocs(f.raiz, { baseBranch: 'main', pr: true });
    assert.equal(docsCertos.achados.some((achado) => achado.gravidade === 'erro'), false,
      'docs verificar também compara o caso bom com a ponta remota');

    git(f.raiz, 'remote', 'set-url', 'origin', path.join(f.raiz, 'remoto-ausente'));
    const recusado = checarChangelog(f.raiz, { base: 'main', head: 'HEAD' });
    assert.equal(recusado.motivo, 'changelog.base-remota-indisponivel');
    const docs = verificarDocs(f.raiz, { baseBranch: 'main', pr: true });
    assert.ok(docs.achados.some((achado) => achado.regra === 'docs.git.base-remota-indisponivel' && achado.gravidade === 'erro'));
    const script = spawnSync(process.execPath,
      [path.resolve(__dirname, '../../scripts/checar-changelog.cjs'), '--base', 'main', f.raiz], { encoding: 'utf8' });
    assert.equal(script.status, 2, script.stderr);
    assert.equal(codigoDeSaidaDoChangelog(false, recusado.motivo), 2,
      'o verify e o adaptador mapeiam a indisponibilidade remota para a mesma saída');
  } finally { f.limpar(); }
});

test('RM037 M3: base atual evita falso negativo nos dois consumidores e prefere a descendente conhecida', () => {
  const f = repoComMainLocalAtrasada(true);
  try {
    fs.writeFileSync(path.join(f.raiz, 'core', 'src', 'modulo.ts'), 'export const valor = 3;\n');
    git(f.raiz, 'add', '-A');
    git(f.raiz, 'commit', '-q', '-m', 'mudança candidata sem linha');

    const certo = checarChangelog(f.raiz, { base: 'main', head: 'HEAD' });
    assert.equal(certo.motivo, 'changelog.linha-ausente');
    const mutante = checarChangelog(f.raiz, { base: 'refs/heads/main', head: 'HEAD' });
    assert.equal(mutante.ok, true, 'a linha da entrega remota esconderia a falta da candidata contra a main local');
    const docs = verificarDocs(f.raiz, { baseBranch: 'main', pr: true });
    assert.ok(docs.achados.some((achado) => achado.regra === 'changelog.linha-ausente' && achado.gravidade === 'erro'));

    git(f.raiz, 'remote', 'set-url', 'origin', path.join(f.raiz, 'remoto-ausente'));
    assert.equal(resolverBaseAtual(f.raiz, 'main').motivo, 'base.remota-indisponivel');
    git(f.raiz, 'branch', '-f', 'main', 'HEAD');
    assert.equal(resolverBaseAtual(f.raiz, 'main').ref, 'refs/heads/main',
      'sem fetch, a descendente local conhecida vence a referência remota mais antiga');
  } finally { f.limpar(); }
});
