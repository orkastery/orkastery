import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const raiz = path.resolve(__dirname, '..', '..', '..');

test('issue 366: os README declaram o limite macOS e o caminho CLI sem prometer fallback', () => {
  const en = fs.readFileSync(path.join(raiz, 'README.md'), 'utf8');
  const pt = fs.readFileSync(path.join(raiz, 'README.pt-BR.md'), 'utf8');
  for (const [idioma, texto] of [['en', en], ['pt-BR', pt]] as const) {
    assert.match(texto, /#Noctum[^\n]+macOS/, idioma);
    assert.match(texto, /`ork_verify`/, idioma);
    assert.match(texto, /`ork_ship`/, idioma);
    assert.match(texto, /`ork claims conferir`/, idioma);
    assert.match(texto, /`ork verify <thread>`/, idioma);
  }
  assert.match(en, /do not fall back to unconfined execution/);
  assert.match(pt, /não recorrem a execução sem confinamento/);
});
