import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { adaptadorDaForja, exigirCapacidade } from '../src/forja/registro';

const FIX = path.resolve(__dirname, '../../test/fixtures/forja/github/2026-10');
const corpo = (caso: string) => JSON.stringify(JSON.parse(fs.readFileSync(path.join(FIX, `${caso}.json`), 'utf8')).corpo);
const gravado = (mapa: Record<string, string>) => (caminho: string) => {
  const caso = Object.keys(mapa).find((k) => caminho.includes(k));
  return caso ? { ok: true, code: 0, stdout: corpo(mapa[caso]), stderr: '' } : { ok: false, code: 1, stdout: '', stderr: 'sem resposta' };
};

test('pedidoMesclado do GitHub lê o PR gravado na forma neutra', () => {
  const gh = adaptadorDaForja('github');
  const pr = exigirCapacidade(gh, 'pedidoMesclado')({ repo: 'orkastery/orkastery', numero: 164, executor: gravado({ '/pulls/164': 'pr' }) });
  assert.ok(pr);
  assert.equal(pr!.mesclado, true);
  assert.match(pr!.mergeSha ?? '', /^[0-9a-f]{40}$/);
  assert.match(pr!.headSha ?? '', /^[0-9a-f]{40}$/);
  assert.equal(pr!.base, 'main');
});

test('RM121F5-FORJA github: o PR mesclado traz a conta que fez o merge, e o PR aberto traz nulo', () => {
  const ler = (pr: unknown) => {
    const lido = exigirCapacidade(adaptadorDaForja('github'), 'pedidoMesclado')({ repo: 'o/r', numero: 164,
      executor: () => ({ ok: true, code: 0, stdout: JSON.stringify(pr), stderr: '' }) });
    assert.ok(lido);
    return lido.mescladoPorId;
  };
  // Derivados do PR gravado: so mudam o estado e a conta do merge.
  const pr = JSON.parse(corpo('pr')) as { merged: boolean; merged_by: { id: number } };
  assert.equal(pr.merged, true);
  assert.ok(Number.isSafeInteger(pr.merged_by.id) && pr.merged_by.id > 0);
  assert.equal(ler(pr), pr.merged_by.id);
  assert.equal(ler({ ...pr, merged_by: { id: 42 } }), 42);
  assert.equal(ler({ ...pr, merged_by: null }), null);
  for (const id of [0, -1, 1.5, '42', null, 2 ** 53]) assert.equal(ler({ ...pr, merged_by: { id } }), null, String(id));
  assert.equal(ler({ ...pr, state: 'open', merged: false, merged_by: null }), null);
  // O PR que nao foi mesclado nunca traz conta, mesmo que a resposta tenha uma.
  assert.equal(ler({ ...pr, state: 'open', merged: false }), null);
});

test('consulta que falha vira null, nunca PR vazio', () => {
  const pr = exigirCapacidade(adaptadorDaForja('github'), 'pedidoMesclado')({ repo: 'o/r', numero: 1, executor: gravado({}) });
  assert.equal(pr, null);
});
