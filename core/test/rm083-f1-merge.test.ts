/**
 * RM-083 (F1, C3): depois do merge com commit de merge do PR que leva o estado pos-merge, a base passa sem PR de
 * sincronizacao. O `docs verificar` na base sai 0; o sincronizar fora da worktree nao propoe mudanca, antes e depois do
 * `ork ship registrar-pr` (o merge lido do git e, depois, do ledger), porque mantem o candidato que entrou pelo merge
 * da thread; e o `registrar-pr` grava `ship_done` com `docsPendentes` vazio. A pagina antiga, com o proprio merge como
 * evidencia, segue identica, e a evidencia anterior ao merge da lugar a ele, como antes. Os nomes comecam por
 * "RM-083 F1 C3:", para os mutantes.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { commitar } from './apoio';
import { registrarEntregaPorPr } from '../src/entrega-pr';
import { lerLedger } from '../src/ledger';
import { dirThread } from '../src/thread';
import { candidata, codigoDoItem, git, ITEM, ler, mesclar, ork, projetoDaEntrega } from './rm083-f1-apoio';

interface SaidaDoSync { mudancas: { id: string; campo: string; de: string; para: string; fonte: string }[]; indices: string[]; escopo: string[] | null }

/** O que o sincronizar proporia na base, sem gravar. */
function proposta(dir: string): SaidaDoSync {
  const r = ork(dir, 'docs', 'sincronizar', '--json');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(r.stdout) as SaidaDoSync;
}

function errosNaBase(dir: string): number {
  const r = ork(dir, 'docs', 'verificar', '--json');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return (JSON.parse(r.stdout) as { erros: number }).erros;
}

test('RM-083 F1 C3: depois do merge a base passa, e o sincronizar fora da worktree não propõe mudança antes nem depois do registrar-pr', () => {
  const e = projetoDaEntrega('rm083-c3-merge');
  try {
    const c = candidata(e);
    const candidato = codigoDoItem(e.wt).commit;
    assert.ok(candidato && c.codigo.startsWith(candidato));
    const merge = mesclar(e);
    // A base recebeu a página e o índice como o PR os levou.
    assert.deepEqual(codigoDoItem(e.p.dir), { codigo: 'Mesclado', commit: candidato });
    assert.equal(errosNaBase(e.p.dir), 0);
    // O merge lido do git: o candidato entrou por ele e fica.
    assert.deepEqual(proposta(e.p.dir), { mudancas: [], indices: [], escopo: null });

    const registro = registrarEntregaPorPr(e.p.carregado, e.thread, { publicar: false });
    assert.equal(registro.acao, 'registrou', registro.motivo);
    assert.equal(registro.mergeSha, merge);
    assert.deepEqual(registro.docsPendentes, []);
    assert.equal(lerLedger(dirThread(e.p.dir, e.thread)).filter((ev) => ev.tipo === 'ship_done' && ev.mergeSha === merge).length, 1);
    // Depois do registro, o merge vem do ledger, e a base segue sem nada a propor.
    assert.deepEqual(proposta(e.p.dir), { mudancas: [], indices: [], escopo: null });
    assert.equal(errosNaBase(e.p.dir), 0);
  } finally { e.limpar(); }
});

test('RM-083 F1 C3: a página antiga, com o próprio merge como evidência, segue idêntica, e a evidência anterior ao merge dá lugar a ele', () => {
  const e = projetoDaEntrega('rm083-c3-antiga');
  try {
    // A entrega de antes da F1: o PR não leva o estado, e o PR de docs grava o merge como evidência.
    commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
    const merge = mesclar(e);
    const curto = merge.slice(0, 7);
    const docs = ork(e.p.dir, 'docs', 'sincronizar', '--escrever', '--so', 'RM-001');
    assert.equal(docs.status, 0, docs.stdout + docs.stderr);
    assert.deepEqual(codigoDoItem(e.p.dir), { codigo: 'Mesclado', commit: curto });
    git(e.p.dir, 'add', '--', 'docs');
    git(e.p.dir, 'commit', '-q', '-m', 'docs: sincroniza a RM-001 depois do merge');
    const antiga = ler(e.p.dir, ITEM);
    assert.deepEqual(proposta(e.p.dir), { mudancas: [], indices: [], escopo: null });
    assert.equal(ler(e.p.dir, ITEM), antiga);

    // A evidência anterior ao merge (o ponto de partida da branch, ancestral de <merge>^1) não entrou por ele: dá lugar ao merge.
    const partida = e.base.slice(0, 7);
    fs.writeFileSync(path.join(e.p.dir, ITEM), antiga.replace(/^ {4}commit: .*$/m, `    commit: "${partida}"`));
    assert.equal(codigoDoItem(e.p.dir).commit, partida);
    const troca = proposta(e.p.dir).mudancas.filter((m) => m.campo === 'evidencias.codigo.commit');
    assert.deepEqual(troca.map((m) => [m.id, m.de, m.para]), [['RM-001', partida, curto]]);
  } finally { e.limpar(); }
});
