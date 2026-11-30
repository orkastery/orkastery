#!/usr/bin/env node
/**
 * RM-063 (fatia 3, achado b): roda um comando com a casa do ork (`ORKASTERY_HOME`) numa pasta temporaria.
 *
 * Provas e testes que rodam o `ork` registraram projetos de `/tmp` e da pasta dos jobs do Claude Code no
 * `~/.orkastery/projetos.json` real de quem rodou a suite. O `npm test` passa por aqui: a suite inteira, inclusive o
 * arquivo de teste que nao importa `test/apoio.ts`, grava o registro de projetos, a maquina, a rede e o registro das
 * sessoes numa casa que some no fim. Quem ja exporta `ORKASTERY_HOME` escolheu a propria casa e e respeitado.
 *
 *   node scripts/casa-temporaria.cjs <comando> [argumentos...]
 */
'use strict';

const { abrirTemporario, executarControlado } = require('./temporarios.cjs');

const [comando, ...argumentos] = process.argv.slice(2);
if (!comando) {
  process.stderr.write('uso: node scripts/casa-temporaria.cjs <comando> [argumentos...]\n');
  process.exit(2);
}
const env = { ...process.env };
let casa = null;
if (!(env.ORKASTERY_HOME || '').trim()) {
  casa = abrirTemporario('ork-casa-');
  env.ORKASTERY_HOME = casa.caminho;
}
executarControlado(comando, argumentos, { stdio: 'inherit', env }).then((r) => {
  try { casa?.fechar(); } catch (erro) {
    process.stderr.write(`casa-temporaria: ${erro.message}\n`);
    process.exitCode = 1;
    return;
  }
  if (r.erro) process.stderr.write(`casa-temporaria: ${r.erro.message}\n`);
  process.exitCode = r.erro ? 1 : r.code;
}, (erro) => {
  try { casa?.fechar(); } catch { /* a falha do fechamento já impede sucesso */ }
  process.stderr.write(`casa-temporaria: ${erro.message}\n`);
  process.exitCode = 1;
});
