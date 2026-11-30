import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import { TemporariosDoTeste } from './apoio';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { esperarEventoAssincrono } from './espera-evento';
import { dirTemporario } from './apoio';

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

test('RM-105 suite interrompida remove temporarios', async () => {
  const raiz = dirTemporario('rm105-suite-interrompida');
  try {
    const pronto = path.join(raiz, 'consumidor-pronto');
    const modulo = path.resolve(__dirname, '../../scripts/temporarios.cjs');
    const roteiros = require(modulo) as {
      abrirTemporario: (prefixo: string, raiz: string) => { caminho: string; fechar: () => void };
      executarControlado: (comando: string, argumentos: string[], opcoes: object) => Promise<{ code: number; erro: Error | null }>;
    };
    const casa = roteiros.abrirTemporario('ork-casa-', raiz);
    const execucao = roteiros.executarControlado(process.execPath, ['-e',
      `const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(pronto)},"ok");` +
      'process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)'], { stdio: 'ignore', env: process.env });
    await esperarEventoAssincrono(() => fs.existsSync(pronto) || null, 'evento do consumidor');
    process.emit('SIGTERM', 'SIGTERM');
    const fim = await execucao;
    casa.fechar();
    assert.equal(fim.code, 143);
    assert.equal(fim.erro, null);
    assert.equal(fs.existsSync(casa.caminho), false);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});

test('RM-105 rodada da suite nao deixa prefixos', async () => {
  const raiz = dirTemporario('rm105-suite-prefixos');
  try {
    const aquisicoes = path.join(raiz, 'aquisicoes.jsonl');
    const observacao = path.join(raiz, 'observacao.json');
    const preload = path.join(raiz, 'observar-fechamento.cjs');
    fs.writeFileSync(preload, `
const fs = require('node:fs');
process.once('beforeExit', () => {
  const eventos = fs.readFileSync(${JSON.stringify(aquisicoes)}, 'utf8').trim().split('\\n').map(JSON.parse);
  const casa = eventos.find((evento) => evento.contrato === 'ork.temporarios-evento/v1' && evento.tipo === 'ork-casa-');
  fs.writeFileSync(${JSON.stringify(observacao)}, JSON.stringify({ caminho: casa?.caminho, existe: fs.existsSync(casa?.caminho ?? '') }));
});
`);
    const roteiro = path.resolve(__dirname, '../../scripts/casa-temporaria.cjs');
    const filho = spawn(process.execPath, ['-r', preload, roteiro, process.execPath, '-e', 'process.exit(0)'], {
      env: { ...process.env, TMPDIR: raiz, ORKASTERY_HOME: '', ORK_TEMPORARIOS_EVENTO: aquisicoes },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let terminal: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    filho.once('close', (code, signal) => { terminal = { code, signal }; });
    const fim = await esperarEventoAssincrono(() => terminal, 'término da rodada');
    assert.equal(fim.code, 0);
    const eventos = fs.readFileSync(aquisicoes, 'utf8').trim().split('\n').map((linha) =>
      JSON.parse(linha) as { contrato: string; tipo: string; caminho: string });
    const casa = eventos.find((evento) => evento.contrato === 'ork.temporarios-evento/v1' && evento.tipo === 'ork-casa-');
    assert.ok(casa);
    assert.equal(path.dirname(casa.caminho), fs.realpathSync(raiz));
    assert.deepEqual(JSON.parse(fs.readFileSync(observacao, 'utf8')), { caminho: casa.caminho, existe: false });
    assert.equal(fs.existsSync(casa.caminho), false);
    assert.deepEqual(fs.readdirSync(raiz).filter(nome => /^(ork-casa-|ork-lanes-|forja-bin-|forja-saida-)/.test(nome)), []);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});
