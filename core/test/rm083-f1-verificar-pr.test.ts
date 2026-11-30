/**
 * RM-083 (F1, C2): com `--pr`, o `ork docs verificar` conhece as threads que o PR entrega (os bundles `.ork-ci/<thread>.json`
 * acrescentados ou mudados em `base...HEAD`, mais a thread da worktree registrada) e aceita o estado pos-merge do item
 * delas com o aviso `docs.estado.prospectivo`. Reprova com `docs.paridade.prospectivo` o item da thread entregue sem o
 * estado e o estado em item que o PR nao entrega (sem `sdlc.thread` ou de outra thread), e com `docs.paridade.indice` a
 * linha do indice que diverge. Sem thread entregue conhecida, o estado so avisa. Os nomes comecam por "RM-083 F1 C2:".
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { commitar } from './apoio';
import { exec } from '../src/util';
import {
  candidata, checkoutFora, codigoDoItem, commitarBundle, Entrega, git, INDICE, ler, ork, OUTRO, projetoDaEntrega,
} from './rm083-f1-apoio';

interface Achado { arquivo: string; id?: string; regra: string; gravidade: 'erro' | 'aviso'; mensagem: string; correcao?: string }

function verificarPr(dir: string, codigoEsperado: number): Achado[] {
  const r = ork(dir, 'docs', 'verificar', '--pr', '--json');
  assert.equal(r.status, codigoEsperado, r.stdout + r.stderr);
  return (JSON.parse(r.stdout) as { achados: Achado[] }).achados.filter((a) => a.regra.startsWith('docs.paridade.')
    || a.regra.startsWith('docs.estado.'));
}

const resumo = (achados: Achado[]) => achados.map((a) => [a.gravidade, a.regra, a.id ?? a.arquivo]);

/** Leva o estado pos-merge da RM-001 a RM-002, a mao, num commit da branch. */
function estadoNaRm002(e: Entrega, thread: string | null): string {
  const { commit } = codigoDoItem(e.wt);
  assert.ok(commit);
  const outro = ler(e.wt, OUTRO).replace('  codigo: Não iniciado', '  codigo: Mesclado')
    .replace(/^ {4}commit: null$/m, `    commit: "${commit}"`)
    .replace(/^ {2}thread: .*$/m, `  thread: ${thread ?? 'null'}`);
  commitar(e.wt, OUTRO, outro, 'docs: o estado pós-merge na RM-002, a mão');
  assert.equal(ork(e.wt, 'docs', 'sincronizar', '--escrever', '--todos').status, 0);
  git(e.wt, 'add', '--', 'docs');
  git(e.wt, 'commit', '-q', '-m', 'docs: tabelas e índice da RM-002');
  return commit;
}

test('RM-083 F1 C2: o estado do item da thread entregue sai como aviso e o --pr sai 0, pela worktree e pelo bundle', () => {
  const e = projetoDaEntrega('rm083-c2-aceita');
  try {
    candidata(e);
    // Pela worktree registrada, antes do bundle.
    assert.deepEqual(resumo(verificarPr(e.wt, 0)), [['aviso', 'docs.estado.prospectivo', 'RM-001']]);
    // Pelo bundle, num checkout destacado fora da worktree, como o do CI.
    const head = commitarBundle(e);
    const fora = checkoutFora(e, head);
    try {
      const achados = verificarPr(fora.dir, 0);
      assert.deepEqual(resumo(achados), [['aviso', 'docs.estado.prospectivo', 'RM-001']]);
      assert.match(achados[0].mensagem, /^estado de candidata: o commit [0-9a-f]{7,} está em main\.\.HEAD, e o Mesclado só vale quando ele entrar na main$/);
      assert.equal(achados[0].correcao, 'mescle o PR na main com commit de merge, sem squash nem rebase');
    } finally { fora.limpar(); }
  } finally { e.limpar(); }
});

test('RM-083 F1 C2: o item da thread entregue sem o estado pós-merge sai 2, pela worktree e pelo bundle', () => {
  const e = projetoDaEntrega('rm083-c2-ausente');
  try {
    commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
    const esperado = [['erro', 'docs.paridade.prospectivo', 'RM-001']];
    const naWorktree = verificarPr(e.wt, 2);
    assert.deepEqual(resumo(naWorktree), esperado);
    assert.equal(naWorktree[0].mensagem, `o PR entrega a thread ${e.thread}, e o item não traz o estado pós-merge `
      + '(estado.codigo Mesclado com um commit de main..HEAD)');
    assert.equal(naWorktree[0].correcao, `rode ork docs sincronizar --escrever na worktree da thread ${e.thread}, `
      + 'commite a página e o índice e rode o verify de novo');
    const fora = checkoutFora(e, commitarBundle(e));
    try {
      assert.deepEqual(resumo(verificarPr(fora.dir, 2)), esperado);
    } finally { fora.limpar(); }
  } finally { e.limpar(); }
});

test('RM-083 F1 C2: o estado pós-merge em item de thread que o PR não entrega sai 2', () => {
  const e = projetoDaEntrega('rm083-c2-alheio');
  try {
    candidata(e);
    const commit = estadoNaRm002(e, 'ork-outra');
    const achados = verificarPr(e.wt, 2);
    assert.deepEqual(resumo(achados), [['aviso', 'docs.estado.prospectivo', 'RM-001'], ['erro', 'docs.paridade.prospectivo', 'RM-002']]);
    assert.equal(achados[1].mensagem, `estado pós-merge com o commit ${commit} de main..HEAD em item que o PR não entrega (sdlc.thread: ork-outra)`);
    assert.equal(achados[1].correcao, 'devolva estado.codigo e evidencias.codigo.commit ao que a main diz: '
      + 'o estado pós-merge só vale no item da thread que o PR entrega');
  } finally { e.limpar(); }
});

test('RM-083 F1 C2: o estado pós-merge em item sem sdlc.thread sai 2', () => {
  const e = projetoDaEntrega('rm083-c2-sem-thread');
  try {
    candidata(e);
    estadoNaRm002(e, null);
    const achados = verificarPr(e.wt, 2);
    assert.deepEqual(resumo(achados), [['aviso', 'docs.estado.prospectivo', 'RM-001'], ['erro', 'docs.paridade.prospectivo', 'RM-002']]);
    assert.match(achados[1].mensagem, /\(sdlc\.thread: vazio\)$/);
  } finally { e.limpar(); }
});

test('RM-083 F1 C2: a linha do índice que diverge do frontmatter pós-merge sai 2 com docs.paridade.indice', () => {
  const e = projetoDaEntrega('rm083-c2-indice');
  try {
    candidata(e);
    // A linha volta ao estado de antes da escrita, como num índice que ficou para trás.
    const antes = exec('git', ['show', `${e.base}:${INDICE}`], e.wt);
    assert.equal(antes.ok, true, antes.stderr);
    fs.writeFileSync(path.join(e.wt, INDICE), antes.stdout);
    const achados = verificarPr(e.wt, 2);
    assert.deepEqual(resumo(achados), [['aviso', 'docs.estado.prospectivo', 'RM-001'], ['erro', 'docs.paridade.indice', INDICE]]);
  } finally { e.limpar(); }
});

test('RM-083 F1 C2: sem thread entregue conhecida, o estado pós-merge só avisa, em qualquer item', () => {
  const e = projetoDaEntrega('rm083-c2-sem-entregue');
  try {
    candidata(e);
    estadoNaRm002(e, 'ork-outra');
    // Checkout fora da worktree, sem bundle: o PR não diz que thread entrega.
    const fora = checkoutFora(e, git(e.wt, 'rev-parse', 'HEAD'));
    try {
      assert.deepEqual(resumo(verificarPr(fora.dir, 0)),
        [['aviso', 'docs.estado.prospectivo', 'RM-001'], ['aviso', 'docs.estado.prospectivo', 'RM-002']]);
    } finally { fora.limpar(); }
  } finally { e.limpar(); }
});
