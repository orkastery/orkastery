/**
 * RM-083 (F1, C4): o PR fechado sem merge nao muda a base. A `main` segue byte a byte e aprovada; o sincronizar com
 * `--escrever` fora da worktree da thread (na raiz e num checkout destacado de um commit da branch, como o do CI) nao
 * grava `Mesclado` nem o commit da branch; o `ork ship registrar-pr` responde `sem-merge`, sem `ship_done`. Os nomes
 * comecam por "RM-083 F1 C4:", para os mutantes.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { registrarEntregaPorPr } from '../src/entrega-pr';
import { lerLedger } from '../src/ledger';
import { dirThread } from '../src/thread';
import { candidata, checkoutFora, codigoDoItem, git, INDICE, ITEM, ler, ork, projetoDaEntrega } from './rm083-f1-apoio';

const pontaDoRemoto = (dir: string): string => git(dir, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0];

test('RM-083 F1 C4: PR fechado sem merge deixa a base como estava, e fora da worktree nada grava o estado de entrega', () => {
  const e = projetoDaEntrega('rm083-c4-fechado');
  try {
    const antes = { main: git(e.p.dir, 'rev-parse', 'main'), remoto: pontaDoRemoto(e.p.dir), item: ler(e.p.dir, ITEM),
      indice: ler(e.p.dir, INDICE) };
    const c = candidata(e);
    assert.equal(codigoDoItem(e.wt).codigo, 'Mesclado', 'a candidata leva o estado pós-merge');

    // O PR fecha sem merge: nada chega à main, local ou remota, e ela segue aprovada.
    assert.equal(git(e.p.dir, 'rev-parse', 'main'), antes.main);
    assert.equal(pontaDoRemoto(e.p.dir), antes.remoto);
    assert.equal(ler(e.p.dir, ITEM), antes.item);
    assert.equal(ler(e.p.dir, INDICE), antes.indice);
    const v = ork(e.p.dir, 'docs', 'verificar', '--json');
    assert.equal(v.status, 0, v.stdout + v.stderr);
    assert.equal((JSON.parse(v.stdout) as { erros: number }).erros, 0);

    // Na raiz, o sincronizar grava só os fatos da base.
    const raiz = ork(e.p.dir, 'docs', 'sincronizar', '--escrever', '--json');
    assert.equal(raiz.status, 0, raiz.stderr);
    const naRaiz = codigoDoItem(e.p.dir);
    assert.notEqual(naRaiz.codigo, 'Mesclado');
    assert.equal(naRaiz.commit, null);

    // Num checkout destacado do commit de código, anterior à escrita e sem registro de thread (o do CI), também.
    const fora = checkoutFora(e, c.codigo);
    try {
      assert.deepEqual(codigoDoItem(fora.dir), { codigo: 'Não iniciado', commit: null });
      const r = ork(fora.dir, 'docs', 'sincronizar', '--escrever', '--json');
      assert.equal(r.status, 0, r.stderr);
      assert.equal((JSON.parse(r.stdout) as { escopo: string[] | null }).escopo, null, 'fora da worktree registrada, todo item');
      const noCheckout = codigoDoItem(fora.dir);
      assert.notEqual(noCheckout.codigo, 'Mesclado');
      assert.equal(noCheckout.commit, null);
    } finally { fora.limpar(); }

    // O registrar-pr não acha merge e não grava ship_done.
    const registro = registrarEntregaPorPr(e.p.carregado, e.thread, { publicar: false });
    assert.equal(registro.acao, 'sem-merge', registro.motivo);
    assert.equal(lerLedger(dirThread(e.p.dir, e.thread)).filter((ev) => ev.tipo === 'ship_done').length, 0);
  } finally { e.limpar(); }
});
