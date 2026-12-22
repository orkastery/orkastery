import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { identidadeProcesso } from '../src/adapters/codex-runner';
import { abrirTemporarioSupervisionado } from '../src/temporarios';
import { dirTemporario } from './apoio';

/** Troca só a plataforma. O `/proc` do Linux continua legível durante a execução. */
function comPlataforma<T>(plataforma: NodeJS.Platform, executar: () => T): T {
  const descritor = Object.getOwnPropertyDescriptor(process, 'platform');
  assert.ok(descritor);
  Object.defineProperty(process, 'platform', { ...descritor, value: plataforma });
  try { return executar(); }
  finally { Object.defineProperty(process, 'platform', descritor); }
}

test('RM129-TEMP: no darwin com identidade disponível, o temporário fica em modo local e não inicia o reaper', () => {
  const raiz = dirTemporario('rm129-temp-darwin');
  try {
    comPlataforma('darwin', () => {
      // Sem identidade disponível, o modo local viria da falta dela, e o caso não provaria a regra da plataforma.
      assert.ok(identidadeProcesso(process.pid), 'o caso exige identidade disponível');
      let reapers = 0;
      const temporario = abrirTemporarioSupervisionado({
        prefixo: 'ork-rm129-', raiz, iniciarReaper: () => { reapers++; },
      });
      assert.equal(temporario.supervisionado, false);
      assert.equal(reapers, 0);
      assert.deepEqual(fs.readdirSync(raiz), [path.basename(temporario.caminho)]);
      temporario.fechar();
      assert.deepEqual(fs.readdirSync(raiz), []);
    });
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});

test('RM129-PRESERVA: no Linux, o temporário continua supervisionado e inicia o reaper', () => {
  const raiz = dirTemporario('rm129-temp-linux');
  try {
    const registros: string[] = [];
    const temporario = abrirTemporarioSupervisionado({
      prefixo: 'ork-rm129-', raiz, iniciarReaper: registro => { registros.push(registro); },
    });
    assert.equal(temporario.supervisionado, true);
    assert.equal(registros.length, 1);
    const registro = JSON.parse(fs.readFileSync(registros[0]!, 'utf8')) as { proprietario: unknown };
    assert.deepEqual(registro.proprietario, identidadeProcesso(process.pid));
    temporario.fechar();
    assert.deepEqual(fs.readdirSync(raiz), []);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});
