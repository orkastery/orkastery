import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ErroSandboxVerifyIndisponivel, exigirSandboxDoVerifyMcp, falhaDaExecucao } from '../src/mcp-verify-async';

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

test('issue 366: o worker MCP recusa plataforma sem sandbox com motivo tipado', () => {
  assert.doesNotThrow(() => exigirSandboxDoVerifyMcp('linux'));
  let erro: unknown;
  try { exigirSandboxDoVerifyMcp('darwin'); }
  catch (e) { erro = e; }
  assert.ok(erro instanceof ErroSandboxVerifyIndisponivel);
  assert.deepEqual(falhaDaExecucao(erro), {
    motivo: 'verify.sandbox-indisponivel',
    detalhe: 'executor VERIFY sandbox disponível somente em Linux',
  });
});

test('issue 366: a prova instalada usa ork_verify no macOS e preserva o verify pelo CLI', () => {
  const script = fs.readFileSync(path.join(raiz, 'core/scripts/provar-macos-instalado.cjs'), 'utf8');
  assert.match(script, /\['verify', threadId, '--so-claims'\]/);
  assert.match(script, /name: 'ork_verify'/);
  assert.match(script, /name: 'ork_verify_status'/);
  assert.match(script, /verify\.sandbox-indisponivel/);
  assert.ok(script.indexOf("['verify', threadId, '--so-claims']") < script.indexOf('await provarRecusaVerifyMcp'));
});
