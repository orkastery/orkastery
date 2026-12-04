#!/usr/bin/env node
/**
 * RM-067 (ork-grokbuild, D16): confere os casos de um arquivo de teste pelo TAP do `node --test`, só com `node`.
 *
 * O runner do CI não tem `rg`, e as claims da thread usam só `grep`, `node` e `npm`. Contar os casos pelo nome dá à
 * claim a guarda que o código de saída do `node --test` sozinho não dá: com `--test-name-pattern` que não casa nada, ou
 * com o caso pulado, ele sai 0.
 *
 *   node core/scripts/conferir-casos.cjs <arquivo.test.js> <prefixo> <minimo> [padrao do nome]
 *
 * Sai 0 quando pelo menos <minimo> casos com o nome começando por `<prefixo><numero>:` ou pelo identificador público
 * completo `<prefixo>` passaram, nenhum caiu e nenhum foi pulado; 1 no resto; 2 com o uso errado. Um arquivo por
 * chamada: com dois, o TAP do node relata só o primeiro.
 * O `NODE_TEST_CONTEXT` herdado sai do ambiente do filho: sob o `npm test`, ele tira o TAP do `node --test` de dentro.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function uso(motivo) {
  process.stderr.write(`conferir-casos: ${motivo}\n` +
    'uso: node core/scripts/conferir-casos.cjs <arquivo.test.js> <prefixo> <minimo> [padrao do nome]\n');
  process.exit(2);
}

function aceitaIsolamentoDeTeste(versaoNode) {
  const [maior, menor] = versaoNode.split('.').map(Number);
  return maior > 22 || (maior === 22 && menor >= 8);
}

const [arquivo, prefixo, minimoBruto, padrao] = process.argv.slice(2);
if (!arquivo || !prefixo || !minimoBruto) uso('faltam argumentos');
const PREFIXO_LEGADO = /^[A-Z]{1,6}$/;
const ID_PUBLICO = /^[A-Z][A-Z0-9]{1,15}(?:-[A-Z][A-Z0-9]{0,15})+$/;
if (!PREFIXO_LEGADO.test(prefixo) && !ID_PUBLICO.test(prefixo))
  uso(`prefixo invalido: ${prefixo} (use letras maiusculas ou um id como RM111-P02)`);
if (!/^[1-9][0-9]{0,3}$/.test(minimoBruto)) uso(`minimo invalido: ${minimoBruto} (inteiro de 1 a 9999)`);
let arquivoComum = false;
try { arquivoComum = fs.statSync(arquivo).isFile(); } catch { arquivoComum = false; }
if (!arquivoComum) uso(`arquivo de teste ausente: ${arquivo}`);
const minimo = Number(minimoBruto);

const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const pastaDoTap = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-conferir-casos-'));
const destinoDoTap = path.join(pastaDoTap, 'resultado.tap');
// A opcao expoe cada caso no TAP a partir do Node 22.8.0; versoes anteriores a recusam antes de iniciar o teste.
const aceitaIsolamento = aceitaIsolamentoDeTeste(process.versions.node);
const args = ['--test', ...(aceitaIsolamento ? ['--experimental-test-isolation=none'] : []), '--test-reporter=tap',
  `--test-reporter-destination=${destinoDoTap}`,
  ...(padrao ? [`--test-name-pattern=${padrao}`] : []), arquivo];
let r;
let tap = '';
try {
  r = spawnSync(process.execPath, args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  tap = fs.existsSync(destinoDoTap) ? fs.readFileSync(destinoDoTap, 'utf8') : '';
} finally {
  fs.rmSync(pastaDoTap, { recursive: true, force: true });
}
// No Node 20, o caso que o `--test-name-pattern` deixa de fora sai como `ok N - nome # SKIP test name does not match
// pattern`; no 22 ele nem sai. Fora do filtro não é caso rodado: não passa nem conta como pulado.
const linhas = tap.split('\n')
  .filter((l) => !(padrao && /# SKIP test name does not match pattern\s*$/.test(l)));
const prefixoEscapado = prefixo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inicioDoNome = PREFIXO_LEGADO.test(prefixo)
  ? `${prefixoEscapado}\\d+:`
  : `${prefixoEscapado}(?:\\s|:)`;
const passou = new RegExp(`^\\s*ok \\d+ - ${inicioDoNome}`);
const passaram = linhas.filter((l) => passou.test(l)).length;
const cairam = linhas.filter((l) => /^\s*not ok \d+/.test(l));
const pulados = linhas.filter((l) => /^\s*(?:not )?ok \d+ .*# (?:SKIP|TODO)\b/i.test(l)).length;
const saida = r.status === 0 ? '' : `, node --test saiu ${r.status ?? r.signal ?? r.error?.message ?? 'sem codigo'}`;
const ok = r.status === 0 && passaram >= minimo && cairam.length === 0 && pulados === 0;
process.stdout.write(`${arquivo}: ${passaram} caso(s) ${prefixo} passaram (minimo ${minimo}), ${cairam.length} caindo, ` +
  `${pulados} pulado(s)${saida}: ${ok ? 'ok' : 'REPROVADO'}\n`);
if (cairam.length) process.stdout.write(`${cairam.slice(0, 20).join('\n')}\n`);
process.exit(ok ? 0 : 1);
