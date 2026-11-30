#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { abrirTemporario, executarControlado } = require('./temporarios.cjs');

// I-53 (D17): a lista unica mora em src/integracoes-locais.ts, que o `test:ci` compila antes
// deste script. Integracoes exigem recursos deliberadamente ausentes no GitHub Hosted Runner; a
// lista e exata: arquivo novo entra no CI automaticamente e nome removido reprova.
const { TESTES_DE_INTEGRACAO_LOCAL: LOCAL_INTEGRATION } = require('../dist/integracoes-locais.js');

const dir = path.resolve(__dirname, '../dist-test/test');
const found = fs.readdirSync(dir).filter((name) => name.endsWith('.test.js')).sort();
for (const name of LOCAL_INTEGRATION) {
  if (!found.includes(name)) throw new Error(`exclusão de CI obsoleta: ${name}`);
}
const hermetic = found.filter((name) => !LOCAL_INTEGRATION.has(name)).map((name) => path.join(dir, name));
if (hermetic.length < 100) throw new Error(`suíte hermética pequena demais: ${hermetic.length} arquivos`);
process.stderr.write(`CI hermético: ${hermetic.length} arquivos; ${LOCAL_INTEGRATION.size} integrações locais explicitamente separadas\n`);
// RM-037: nenhum teste com o skip tipado pula no CI. Com a variavel ligada, um teste que usasse o skip
// tipado de test/ambiente-de-teste.ts roda e reprova pela falta real, em vez de sumir do CI.
const env = { ...process.env, ORK_TESTE_EXIGE_AMBIENTE: '1' };
// RM-063 (fatia 3, achado b): a suite nunca escreve no `~/.orkastery` de quem a roda: a casa do ork e temporaria.
let casa = null;
if (!env.ORKASTERY_HOME) { casa = abrirTemporario('ork-casa-'); env.ORKASTERY_HOME = casa.caminho; }
executarControlado(process.execPath, ['--test', ...hermetic], { stdio: 'inherit', env }).then((result) => {
  try { casa?.fechar(); } catch (erro) { process.stderr.write(`test-ci: ${erro.message}\n`); process.exitCode = 1; return; }
  process.exitCode = result.erro ? 1 : result.code;
});
