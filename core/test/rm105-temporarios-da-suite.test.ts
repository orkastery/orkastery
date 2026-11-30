import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import { TemporariosDoTeste } from './apoio';

test('RM-105 teste com falha remove temporarios', () => {
  const temporarios = new TemporariosDoTeste();
  const caminho = temporarios.abrir('ork-test-rm105-falha-');
  assert.throws(() => {
    try { throw new Error('falha da fixture'); }
    finally { temporarios.fechar(); }
  }, /falha da fixture/);
  assert.equal(fs.existsSync(caminho), false);
});

test('RM-105 rodada da suite fecha forja bin e saida', () => {
  const temporarios = new TemporariosDoTeste();
  const bin = temporarios.abrir('forja-bin-');
  const saida = temporarios.abrir('forja-saida-');
  fs.writeFileSync(`${saida}/caso.json`, '{}');
  temporarios.fechar();
  assert.equal(fs.existsSync(bin), false);
  assert.equal(fs.existsSync(saida), false);
});
