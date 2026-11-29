/**
 * RM-083 (F1, C1): na worktree registrada da thread, o `ork docs sincronizar --escrever` grava no item dela o estado que
 * vale depois do merge: `Mesclado` com o HEAD da branch como candidato, a fase e o status da entrega, a relance, a
 * tabela de estado e a linha do indice. A segunda rodada nao muda nada, a branch refeita troca o candidato, sem commit
 * em `base..HEAD` fica o estado de hoje, e o item de outra thread nunca recebe o estado. Os campos de pessoa e o PR
 * ficam como estavam. Os nomes comecam por "RM-083 F1 C1:", para os mutantes.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { commitar } from './apoio';
import { gravarThread, lerThread } from '../src/thread';
import {
  candidata, codigoDoItem, CRIADO_EM, frontmatter, git, ITEM, ler, linhaDoIndice, ork, OUTRO, projetoDaEntrega,
} from './rm083-f1-apoio';

interface Mudanca { id: string; campo: string; de: string; para: string; fonte: string }
interface SaidaDoSync { mudancas: Mudanca[]; indices: string[]; escopo: string[] | null }

/** O commit da evidencia e o SHA dado, abreviado como o git o mostra. */
const eh = (sha: string, commit: string | null): boolean => commit !== null && commit.length >= 7 && sha.startsWith(commit);

function sincronizar(dir: string, ...args: string[]): SaidaDoSync {
  const r = ork(dir, 'docs', 'sincronizar', '--escrever', '--json', ...args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout) as SaidaDoSync;
}

test('RM-083 F1 C1: na worktree da thread, o escritor grava o estado pós-merge com o HEAD como candidato, as tabelas e o índice', () => {
  const e = projetoDaEntrega('rm083-c1-escrita');
  try {
    const antes = frontmatter(e.wt);
    const codigo = commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
    const r = sincronizar(e.wt);
    assert.deepEqual(r.escopo, ['RM-001']);

    const fm = frontmatter(e.wt);
    const { commit } = codigoDoItem(e.wt);
    assert.equal(fm.estado.codigo, 'Mesclado');
    assert.ok(eh(codigo, commit), `o candidato ${commit} não é o HEAD ${codigo}`);
    assert.equal(fm.sdlc.fase, 'SHIP', 'o ciclo da thread tem SHIP');
    assert.equal(fm.sdlc.status, 'aberta');
    assert.notEqual(fm.atualizado_em, CRIADO_EM);
    // Os campos de pessoa, o PR e o vínculo ficam como estavam.
    for (const dim of ['ciclo', 'documentacao', 'testes', 'deploy', 'exposicao', 'habilitacao']) {
      assert.equal(fm.estado[dim], antes.estado[dim], dim);
    }
    assert.equal(fm.evidencias.codigo.pr, null);
    assert.deepEqual([fm.sdlc.thread, fm.sdlc.modo], [e.thread, '#Auto']);

    // As mudanças da escrita pós-merge levam a fonte do catálogo, em pt-BR no --json.
    const fonte = `estado pós-merge da thread ${e.thread}, candidato em main..HEAD`;
    assert.deepEqual(r.mudancas.filter((m) => m.fonte === fonte).map((m) => m.campo),
      ['estado.codigo', 'evidencias.codigo.commit', 'sdlc.fase']);

    // A relance, a tabela "Estado com evidências" e a linha do índice saem do frontmatter novo.
    const texto = ler(e.wt, ITEM);
    const data = String(fm.atualizado_em).slice(0, 10);
    assert.ok(texto.includes('\n| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |\n'), texto);
    assert.ok(texto.includes(`\n| Código | Mesclado | commit \`${commit}\` | ${data} | Equipe |\n`), texto);
    assert.deepEqual(r.indices, ['docs/roadmap/README.md']);
    assert.equal(linhaDoIndice(e.wt),
      `| [RM-001](RM-001-item.md) | Item da entrega | Em desenvolvimento | Mesclado | Em execução | Não implantado | ${data} |`);
    assert.deepEqual(git(e.wt, 'diff', '--name-only').split('\n').sort(), ['docs/roadmap/README.md', ITEM]);
  } finally { e.limpar(); }
});

test('RM-083 F1 C1: depois do commit da página a segunda rodada não muda nada, e a branch refeita troca o candidato', () => {
  const e = projetoDaEntrega('rm083-c1-idempotente');
  try {
    const c = candidata(e);
    assert.ok(eh(c.codigo, codigoDoItem(e.wt).commit));
    assert.deepEqual(sincronizar(e.wt), { mudancas: [], indices: [], escopo: ['RM-001'] });
    assert.equal(git(e.wt, 'status', '--porcelain'), '');

    // A branch refeita: um commit só sobre a base, com o código e a página; o candidato antigo saiu de base..HEAD.
    git(e.wt, 'reset', '-q', '--soft', e.base);
    git(e.wt, 'commit', '-q', '-m', 'feat: a entrega refeita');
    const refeita = git(e.wt, 'rev-parse', 'HEAD');
    const troca = sincronizar(e.wt).mudancas.find((m) => m.campo === 'evidencias.codigo.commit');
    assert.ok(troca && eh(c.codigo, troca.de) && eh(refeita, troca.para), JSON.stringify(troca));
    assert.ok(eh(refeita, codigoDoItem(e.wt).commit));
  } finally { e.limpar(); }
});

test('RM-083 F1 C1: sem commit em base..HEAD, a escrita fica com o estado de hoje', () => {
  const e = projetoDaEntrega('rm083-c1-sem-commit');
  try {
    const r = sincronizar(e.wt);
    assert.deepEqual(codigoDoItem(e.wt), { codigo: 'Branch criada', commit: null });
    assert.equal(frontmatter(e.wt).sdlc.fase, 'GOAL');
    assert.ok(!r.mudancas.some((m) => m.fonte.includes('pós-merge')), JSON.stringify(r.mudancas));
  } finally { e.limpar(); }
});

test('RM-083 F1 C1: com o ciclo sem SHIP, a escrita grava a fase atual da thread', () => {
  const e = projetoDaEntrega('rm083-c1-sem-ship');
  try {
    gravarThread(e.p.dir, { ...lerThread(e.p.dir, e.thread), fases: ['GOAL', 'PLAN', 'GO'], faseAtual: 'GO' });
    candidata(e);
    assert.equal(codigoDoItem(e.wt).codigo, 'Mesclado');
    assert.equal(frontmatter(e.wt).sdlc.fase, 'GO');
  } finally { e.limpar(); }
});

test('RM-083 F1 C1: com --so e com --todos o item da thread recebe o estado, e o item de outra thread não', () => {
  const e = projetoDaEntrega('rm083-c1-escopo');
  try {
    commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
    assert.deepEqual(sincronizar(e.wt, '--so', 'RM-001').escopo, ['RM-001']);
    assert.equal(codigoDoItem(e.wt).codigo, 'Mesclado');

    git(e.wt, 'checkout', '-q', 'HEAD', '--', 'docs');
    assert.equal(codigoDoItem(e.wt).codigo, 'Não iniciado');
    assert.equal(sincronizar(e.wt, '--todos').escopo, null);
    assert.equal(codigoDoItem(e.wt).codigo, 'Mesclado');
    assert.deepEqual(codigoDoItem(e.wt, OUTRO), { codigo: 'Não iniciado', commit: null });
    assert.equal(frontmatter(e.wt, OUTRO).sdlc.fase, 'GOAL');
  } finally { e.limpar(); }
});
