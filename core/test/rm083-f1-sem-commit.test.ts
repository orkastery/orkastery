/**
 * RM-083 (F1, C5): o estado pos-merge que chega a base sem o commit candidato reprova o push da base em
 * `docs.paridade.git`, com a mensagem do caso: o merge por squash cita o merge da thread na base, tambem no clone em que a
 * branch apagada levou o commit; a copia da pagina, sem merge, sai com a mensagem de hoje. Na base o estado prospectivo
 * nunca e aceito; na branch, sem `--pr`, ele sai como aviso de candidata, nunca como item mesclado. Com `--pr`, o PR de
 * outra frente so avisa a divergencia da base, como o `docs.paridade.merge`. Os nomes comecam por "RM-083 F1 C5:".
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { commitar } from './apoio';
import { candidata, cloneDaBase, codigoDoItem, copiarPagina, git, mesclarPorSquash, ork, projetoDaEntrega } from './rm083-f1-apoio';

interface Achado { id?: string; regra: string; gravidade: 'erro' | 'aviso'; mensagem: string; correcao?: string }

function verificar(dir: string, codigoEsperado: number, ...args: string[]): Achado[] {
  const r = ork(dir, 'docs', 'verificar', '--json', ...args);
  assert.equal(r.status, codigoEsperado, r.stdout + r.stderr);
  return (JSON.parse(r.stdout) as { achados: Achado[] }).achados.filter((a) => a.id === 'RM-001');
}

const regras = (achados: Achado[]) => achados.map((a) => [a.gravidade, a.regra]);

test('RM-083 F1 C5: o merge por squash leva o estado sem o commit, e a base sai 2 com a mensagem que cita o merge da thread', () => {
  const e = projetoDaEntrega('rm083-c5-squash');
  try {
    candidata(e);
    const { commit } = codigoDoItem(e.wt);
    const squash = mesclarPorSquash(e).slice(0, 7);
    const esperado = {
      mensagem: `o commit ${commit} não está na main, e a thread ${e.thread} entrou nela pelo merge ${squash}: `
        + 'o estado chegou sem o commit candidato (squash, rebase ou cópia da página)',
      correcao: 'abra um PR de docs sobre a main atualizada com ork docs sincronizar --escrever --so RM-001, que grava o merge como evidência',
    };
    const naBase = verificar(e.p.dir, 2);
    assert.deepEqual(regras(naBase), [['erro', 'docs.paridade.git']]);
    assert.deepEqual({ mensagem: naBase[0].mensagem, correcao: naBase[0].correcao }, esperado);

    // No clone do CI, sem a branch apagada, o commit nem existe: a mensagem e a correção são as mesmas.
    const clone = cloneDaBase(e);
    try {
      assert.deepEqual(codigoDoItem(clone.dir), { codigo: 'Mesclado', commit });
      const noClone = verificar(clone.dir, 2);
      assert.deepEqual(regras(noClone), [['erro', 'docs.paridade.git']]);
      assert.deepEqual({ mensagem: noClone[0].mensagem, correcao: noClone[0].correcao }, esperado);

      // O PR de outra frente, aberto sobre essa base: a divergência é da base, e no PR só avisa.
      git(clone.dir, 'checkout', '-q', '-b', 'outra/frente');
      commitar(clone.dir, 'src/outra.txt', 'outra frente\n', 'feat: outra frente');
      const noPr = verificar(clone.dir, 0, '--pr');
      assert.deepEqual(regras(noPr), [['aviso', 'docs.paridade.git']]);
      assert.equal(noPr[0].mensagem, `${esperado.mensagem} (no PR, aviso: o push da main reprova)`);
    } finally { clone.limpar(); }
  } finally { e.limpar(); }
});

test('RM-083 F1 C5: a cópia da página sem merge sai 2 com a mensagem de hoje, e na base o estado prospectivo nunca é aceito', () => {
  const e = projetoDaEntrega('rm083-c5-copia');
  try {
    candidata(e);
    const { commit } = codigoDoItem(e.wt);
    copiarPagina(e);
    assert.deepEqual(codigoDoItem(e.p.dir), { codigo: 'Mesclado', commit });
    for (const args of [[], ['--pr']]) {
      const achados = verificar(e.p.dir, 2, ...args);
      assert.deepEqual(regras(achados), [['erro', 'docs.paridade.git']], args.join(' '));
      assert.equal(achados[0].mensagem, `o commit ${commit} não está na main: o merge não aconteceu`);
      assert.ok(!achados.some((a) => a.regra === 'docs.estado.prospectivo'));
    }
  } finally { e.limpar(); }
});

test('RM-083 F1 C5: na branch, sem --pr, o estado pós-merge sai como aviso de candidata, nunca como item mesclado', () => {
  const e = projetoDaEntrega('rm083-c5-branch');
  try {
    candidata(e);
    const { commit } = codigoDoItem(e.wt);
    const achados = verificar(e.wt, 0);
    assert.deepEqual(regras(achados), [['aviso', 'docs.estado.prospectivo']]);
    assert.equal(achados[0].mensagem, `estado de candidata: o commit ${commit} está em main..HEAD, e o Mesclado só vale quando ele entrar na main`);
  } finally { e.limpar(); }
});
