import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { abrirTemporarioSupervisionado } from '../src/temporarios';
import { dirTemporario } from './apoio';

function fixture(nome: string) {
  const raiz = dirTemporario(`rm105-${nome}`);
  return { raiz, limpar: () => fs.rmSync(raiz, { recursive: true, force: true }) };
}

test('RM-105 proprietario persiste diagnostico antes de remover', () => {
  const f = fixture('diagnostico');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const sentinela = path.join(temporario.caminho, 'sentinela');
    fs.writeFileSync(sentinela, 'presente');
    let observou = false;
    temporario.fechar(() => { observou = fs.readFileSync(sentinela, 'utf8') === 'presente'; });
    assert.equal(observou, true);
    assert.equal(fs.existsSync(temporario.caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 proprietario desfaz criacao parcial quando a aquisicao falha', () => {
  const f = fixture('aquisicao');
  try {
    assert.throws(() => abrirTemporarioSupervisionado({
      prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {},
      criar: (caminho) => { fs.mkdirSync(caminho); throw new Error('falha injetada'); },
    }), /falha injetada/);
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally { f.limpar(); }
});

test('RM-105 proprietario nao segue link', () => {
  const f = fixture('link');
  try {
    const fora = path.join(f.raiz, 'fora');
    fs.mkdirSync(fora);
    const sentinela = path.join(fora, 'sentinela');
    fs.writeFileSync(sentinela, 'preservar');
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const original = `${temporario.caminho}-original`;
    fs.renameSync(temporario.caminho, original);
    fs.symlinkSync(fora, temporario.caminho);
    assert.throws(() => temporario.fechar(), /caminho substituído/);
    assert.equal(fs.readFileSync(sentinela, 'utf8'), 'preservar');
    fs.unlinkSync(temporario.caminho);
    fs.rmSync(original, { recursive: true, force: true });
  } finally { f.limpar(); }
});
