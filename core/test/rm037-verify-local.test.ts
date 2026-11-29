/** RM-037, acréscimo de 27/11/2026: o verify local usa a mesma forma do Markdown do CI. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { comandosDoManifesto } from '../src/verify';
import { exigirManifesto } from '../src/manifest';

const RAIZ = path.resolve(__dirname, '../../..');
const MARKDOWNLINT = 'core/node_modules/.bin/markdownlint-cli2';

test('RM037 M1: MD022 reprova a mesma execução do markdownlint no verify local e no CI', async () => {
  const manifesto = exigirManifesto(RAIZ).manifesto;
  const local = comandosDoManifesto(manifesto).find((comando) => comando.nome === 'typecheck');
  assert.equal(local?.comando, MARKDOWNLINT);

  const ci = fs.readFileSync(path.join(RAIZ, '.github/workflows/ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('\n  documentacao:'), ci.indexOf('\n  nucleo:'));
  assert.match(job, /- name: forma do Markdown\n\s+run: core\/node_modules\/\.bin\/markdownlint-cli2/);

  const mutante = { ...manifesto, verify: { ...manifesto.verify, typecheck: undefined } };
  assert.equal(comandosDoManifesto(mutante).some((comando) => comando.comando === MARKDOWNLINT), false,
    'o mutante sem markdownlint deixa o erro fora do verify local');

  // O pacote publica a declaração em .d.mts, que o moduleResolution legado do teste não encontra.
  // @ts-expect-error a API existe no export oficial markdownlint/sync e é carregada pelo Node.
  const { lint } = await import('markdownlint/sync');
  const [erro] = lint({ strings: { 'md022.md': '# Título\n## Sem linha em branco\n' } })['md022.md'];
  assert.ok(erro.ruleNames.includes('MD022'));
});
