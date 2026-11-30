/**
 * RM-083 (F1): as fixtures da entrega que leva o estado pos-merge no PR. O projeto tem o padrao de docs, o item da
 * thread (RM-001) e o de outra thread (RM-002), commitados e publicados na `main`, e a worktree registrada da thread,
 * pelo mesmo caminho do `ork thread new` (`novaThread` e `garantirWorktree`). O CLI roda pelo `core/dist/index.js`, com
 * o locale pt-BR e sem publicar a fabrica. O commit gravado na pagina e lido pelo `lerYaml`, nunca por regex sobre o
 * texto: o SHA curto so de digitos sai entre aspas.
 */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commitar, envPtBr, projetoTemporario, ProjetoDeTeste } from './apoio';
import { iniciarDocs, separarFrontmatter, sincronizarDocs } from '../src/docs';
import { gravarThread, lerThread, novaThread } from '../src/thread';
import { garantirWorktree } from '../src/worktree';
import { lerYaml } from '../src/yaml';
import { exec } from '../src/util';

export const CLI = path.resolve(__dirname, '../../dist/index.js');
export const ITEM = 'docs/roadmap/RM-001-item.md';
export const OUTRO = 'docs/roadmap/RM-002-outro.md';
export const INDICE = 'docs/roadmap/README.md';
export const OUTRA_THREAD = 'ork-outra';
/** O `atualizado_em` das paginas na `main`, antes de qualquer escrita da thread. */
export const CRIADO_EM = '2026-11-20T10:00:00-03:00';

export function git(dir: string, ...args: string[]): string {
  const r = exec('git', args, dir);
  assert.equal(r.ok, true, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

export function ler(dir: string, arquivo: string): string {
  return fs.readFileSync(path.join(dir, arquivo), 'utf8');
}

/** Item do roadmap que o verificador aprova, com as tabelas do corpo vazias: o sincronizar as gera do frontmatter. */
export function pagina(id: string, thread: string, titulo: string): string {
  return `---
id: ${id}
tipo: roadmap
titulo: ${titulo}
categoria: melhoria
pai: null
features: []
owner: Equipe
atualizado_em: ${CRIADO_EM}
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Não iniciado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: null
    pr: null
sdlc:
  thread: ${thread}
  modo: "#Auto"
  fase: GOAL
  status: aberta
---

# ${id}: ${titulo}

> **Em uma frase:** fixture do estado pós-merge no PR de entrega.

<!-- ork-docs:relance:inicio -->
<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Problema:** a base pedia um PR de docs depois de cada merge.

## Escopo e validação

- **Incluído:** o estado pós-merge no PR.

## Plano e decisões

- **Prioridade:** alta.

## Estado com evidências

<!-- ork-docs:estado:inicio -->
<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI:** Equipe.
`;
}

export interface Entrega {
  p: ProjetoDeTeste;
  /** A thread que entrega a RM-001. */
  thread: string;
  /** A worktree registrada da thread. */
  wt: string;
  branch: string;
  /** O commit da `main` publicado antes da worktree. */
  base: string;
  limpar: () => void;
}

/**
 * O projeto da entrega: remoto bare, `ork docs init`, a thread com `roadmap: RM-001`, a RM-001 com `sdlc.thread` dela
 * e `codigo: Não iniciado`, a RM-002 de outra thread, tabelas e indices gerados, commit e push da `main` e a worktree
 * registrada da thread.
 */
export function projetoDaEntrega(nome: string): Entrega {
  const p = projetoTemporario(nome, true);
  try {
    iniciarDocs(p.dir);
    const { thread } = novaThread(p.carregado, { nome: 'entrega', modo: 'auto', roadmap: 'RM-001' });
    fs.writeFileSync(path.join(p.dir, ITEM), pagina('RM-001', thread.id, 'Item da entrega'));
    fs.writeFileSync(path.join(p.dir, OUTRO), pagina('RM-002', OUTRA_THREAD, 'Item de outra thread'));
    sincronizarDocs(p.dir, { escrever: true, agora: () => CRIADO_EM });
    git(p.dir, 'add', '--', 'orkastery.yaml', 'docs', '.markdownlint-cli2.jsonc');
    git(p.dir, 'commit', '-q', '-m', 'docs: o roadmap com dois itens');
    git(p.dir, 'push', '-q', 'origin', 'main');
    const base = git(p.dir, 'rev-parse', 'HEAD');
    const r = garantirWorktree(p.carregado, thread.id);
    assert.equal(r.ok, true, r.detalhe);
    const wt = lerThread(p.dir, thread.id).worktree as string;
    return { p, thread: thread.id, wt, branch: r.branch, base, limpar: p.limpar };
  } catch (e) {
    p.limpar();
    throw e;
  }
}

export interface Saida { status: number | null; stdout: string; stderr: string }

/** O CLI compilado no diretorio dado, em pt-BR, sem publicar a fabrica e sem despacho nem projeto fixado. */
export function ork(cwd: string, ...args: string[]): Saida {
  const env = envPtBr({ ...process.env, ORK_FABRICA_PUBLICAR: '0' });
  for (const k of ['ORK_PROJETO', 'ORK_PROJETO_EXPLICITO', 'ORK_DISPATCH_ID', 'ORK_DISPATCH_THREAD', 'ORK_CANAL']) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env, timeout: 120000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** O frontmatter da pagina, pelo leitor do nucleo. */
export function frontmatter(dir: string, arquivo = ITEM): any {
  const { bruto } = separarFrontmatter(ler(dir, arquivo));
  assert.ok(bruto, `${arquivo} sem frontmatter`);
  return lerYaml(bruto);
}

/** O estado do codigo e o commit da evidencia, como o frontmatter os guarda. */
export function codigoDoItem(dir: string, arquivo = ITEM): { codigo: string; commit: string | null } {
  const fm = frontmatter(dir, arquivo);
  const commit = fm.evidencias?.codigo?.commit;
  return { codigo: String(fm.estado?.codigo ?? ''), commit: commit === null || commit === undefined ? null : String(commit) };
}

/** A linha do item no indice do roadmap. */
export function linhaDoIndice(dir: string, id = 'RM-001'): string {
  const linha = ler(dir, INDICE).split('\n').find((l) => l.startsWith(`| [${id}](`));
  assert.ok(linha, `${id} fora do indice`);
  return linha;
}

/**
 * A candidata: um commit de codigo na branch da worktree, o escritor pelo CLI na worktree (`docs sincronizar
 * --escrever`, escopo padrao) e o commit da pagina e do indice. Devolve os dois commits.
 */
export function candidata(e: Entrega): { codigo: string; pagina: string } {
  const codigo = commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
  const r = ork(e.wt, 'docs', 'sincronizar', '--escrever');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  git(e.wt, 'add', '--', 'docs');
  git(e.wt, 'commit', '-q', '-m', `docs(${e.thread}): o estado pós-merge da RM-001`);
  return { codigo, pagina: git(e.wt, 'rev-parse', 'HEAD') };
}

/**
 * A base depois do merge: a thread em SHIP, como no fluxo real (o `ork ship` e a batida mesclam na fase SHIP), e o
 * `git merge --no-ff` da branch na `main` com o assunto `ship(<thread>): ...`, publicado. Devolve o commit do merge.
 */
export function mesclar(e: Entrega): string {
  gravarThread(e.p.dir, { ...lerThread(e.p.dir, e.thread), faseAtual: 'SHIP' });
  git(e.p.dir, 'merge', '-q', '--no-ff', e.branch, '-m', `ship(${e.thread}): a entrega`);
  git(e.p.dir, 'push', '-q', 'origin', 'main');
  return git(e.p.dir, 'rev-parse', 'HEAD');
}

/** O bundle minimo da thread, `.ork-ci/<thread>.json`, commitado na branch: e ele que diz ao CI qual thread o PR entrega. */
export function commitarBundle(e: Entrega): string {
  return commitar(e.wt, `.ork-ci/${e.thread}.json`, `${JSON.stringify({ thread: e.thread, branch: e.branch }, null, 2)}\n`,
    `ci(${e.thread}): bundle do gate`);
}

/** O merge sem o commit candidato: `git merge --squash` e um commit com o assunto `ship(<thread>): ...` na `main`, publicado. */
export function mesclarPorSquash(e: Entrega): string {
  git(e.p.dir, 'merge', '-q', '--squash', e.branch);
  git(e.p.dir, 'commit', '-q', '-m', `ship(${e.thread}): a entrega (#1)`);
  git(e.p.dir, 'push', '-q', 'origin', 'main');
  return git(e.p.dir, 'rev-parse', 'HEAD');
}

/** A copia da pagina: a pagina e o indice da branch levados a `main` por `git show`, num commit sem assunto de entrega. */
export function copiarPagina(e: Entrega): string {
  for (const arquivo of [ITEM, INDICE]) {
    const blob = exec('git', ['show', `${e.branch}:${arquivo}`], e.p.dir);
    assert.equal(blob.ok, true, blob.stderr);
    fs.writeFileSync(path.join(e.p.dir, arquivo), blob.stdout);
  }
  git(e.p.dir, 'add', '--', ITEM, INDICE);
  git(e.p.dir, 'commit', '-q', '-m', 'docs: a página da RM-001 copiada da branch');
  git(e.p.dir, 'push', '-q', 'origin', 'main');
  return git(e.p.dir, 'rev-parse', 'HEAD');
}

/** Um clone do remoto, so com a `main`: a branch da thread nunca foi publicada, como a branch apagada depois do PR. */
export function cloneDaBase(e: Entrega): { dir: string; limpar: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm083-clone-')));
  git(os.tmpdir(), 'clone', '-q', String(e.p.remoto), dir);
  git(dir, 'config', 'user.email', 'teste@exemplo.invalid');
  git(dir, 'config', 'user.name', 'Teste');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return { dir, limpar: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Checkout destacado fora da worktree da thread, num commit dado e sem registro de thread: o do CI e o da arvore
 * temporaria do #Noctum.
 */
export function checkoutFora(e: Entrega, commit: string): { dir: string; limpar: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm083-fora-')));
  git(e.p.dir, 'worktree', 'add', '-q', '--detach', dir, commit);
  return {
    dir,
    limpar: () => {
      exec('git', ['worktree', 'remove', '--force', dir], e.p.dir);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
