/** RM-119: portabilidade dos adaptadores e do perfil Git do MCP. */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { instalarAdaptador } from '../src/hosts';
import { dirTemporario } from './apoio';

const CATALOGO = path.resolve(__dirname, '../../..');
const ORK_CONTROLADO = path.join(CATALOGO, 'core', 'dist', 'index.js');

function projetoComTypeModule(nome: string): string {
  const projeto = dirTemporario(`rm119-${nome}`);
  fs.writeFileSync(path.join(projeto, 'package.json'), '{"type":"module"}\n');
  return projeto;
}

function instalar(host: 'claude-code' | 'codex', projeto: string) {
  return instalarAdaptador(host, { projeto, catalogo: CATALOGO, orkBin: ORK_CONTROLADO });
}

function executarHook(arquivo: string, projeto: string, entrada = '', env: NodeJS.ProcessEnv = {}) {
  const stdin = path.join(projeto, `entrada-${path.basename(arquivo)}-${Date.now()}-${Math.random()}.json`);
  fs.writeFileSync(stdin, entrada);
  const fd = fs.openSync(stdin, 'r');
  try {
    return spawnSync(process.execPath, [arquivo], {
      cwd: projeto,
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(stdin);
  }
}

test('RM119-INSTALL: instalacao e reinstalacao criam a fronteira CommonJS e atualizam o recibo', () => {
  const projeto = projetoComTypeModule('install');
  try {
    const primeira = instalar('claude-code', projeto);
    assert.equal(primeira.ok, true);
    const raiz = path.join(projeto, '.claude', 'plugins', 'orkastery');
    const fronteira = path.join(raiz, 'package.json');
    const recibo = path.join(raiz, 'INSTALADO.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(fronteira, 'utf8')), { type: 'commonjs' });
    const antigo = JSON.parse(fs.readFileSync(recibo, 'utf8')) as {
      arquivos: Array<{ arquivo: string; sha256: string }>;
    };
    antigo.arquivos = antigo.arquivos.filter((arquivo) => arquivo.arquivo !== 'package.json');
    fs.writeFileSync(recibo, JSON.stringify(antigo, null, 2) + '\n');
    fs.unlinkSync(fronteira);

    const reparada = instalar('claude-code', projeto);
    assert.equal(reparada.ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(fronteira, 'utf8')), { type: 'commonjs' });
    const atualizado = JSON.parse(fs.readFileSync(recibo, 'utf8')) as {
      arquivos: Array<{ arquivo: string; sha256: string }>;
    };
    assert.match(atualizado.arquivos.find((arquivo) => arquivo.arquivo === 'package.json')?.sha256 ?? '',
      /^[0-9a-f]{64}$/);
  } finally { fs.rmSync(projeto, { recursive: true, force: true }); }
});

test('RM119-HOOKS: hooks instalados executam sob raiz type module e Stop permanece observacional', () => {
  const projeto = projetoComTypeModule('hooks');
  try {
    instalar('claude-code', projeto);
    const hooks = path.join(projeto, '.claude', 'plugins', 'orkastery', 'hooks');
    for (const nome of ['ork-sensor.js', 'ork-guard.js', 'ork-resposta.js', 'ork-sessao.js']) {
      const resultado = executarHook(path.join(hooks, nome), projeto);
      assert.equal(resultado.status, 0, `${nome}: ${resultado.stderr}`);
      assert.doesNotMatch(resultado.stderr, /(?:require|module) is not defined/);
    }

    const captura = path.join(projeto, 'stop.json');
    const cli = path.join(projeto, 'cli-controlado.cjs');
    fs.writeFileSync(cli, `#!/usr/bin/env node\nconst fs=require('node:fs');` +
      `fs.writeFileSync(process.env.RM119_CAPTURA,JSON.stringify({args:process.argv.slice(2)}));\n`);
    fs.chmodSync(cli, 0o755);
    const stop = executarHook(path.join(hooks, 'ork-sensor.js'), projeto, JSON.stringify({
      hook_event_name: 'Stop', session_id: 'sessao-controlada', cwd: projeto,
      background_tasks: [], session_crons: [],
    }), { ORK_SENSOR_CLI: cli, RM119_CAPTURA: captura });
    assert.equal(stop.status, 0, stop.stderr);
    const evento = JSON.parse(fs.readFileSync(captura, 'utf8')) as { args: string[] };
    assert.deepEqual(evento.args.slice(0, 5), ['sessions', 'event', '--tipo', 'stop', '--sessao']);
    assert.equal(evento.args[5], 'sessao-controlada');
    assert.equal(stop.stdout, '', 'o sensor observa; o nucleo produz phase_result');
  } finally { fs.rmSync(projeto, { recursive: true, force: true }); }
});

test('RM119-CODEX: Codex instala a fronteira em hooks sem sobrescrever package.json alheio', () => {
  const projeto = projetoComTypeModule('codex');
  const divergente = projetoComTypeModule('codex-divergente');
  try {
    const instalada = instalar('codex', projeto);
    assert.equal(instalada.ok, true);
    const hooks = path.join(projeto, '.codex', 'hooks');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(hooks, 'package.json'), 'utf8')), { type: 'commonjs' });
    const executado = executarHook(path.join(hooks, 'ork-sessao.js'), projeto);
    assert.equal(executado.status, 0, executado.stderr);

    const hooksAlheios = path.join(divergente, '.codex', 'hooks');
    fs.mkdirSync(hooksAlheios, { recursive: true });
    fs.writeFileSync(path.join(hooksAlheios, 'package.json'), '{"type":"module","private":true}\n');
    const barrada = instalar('codex', divergente);
    assert.equal(barrada.ok, false);
    assert.ok(barrada.precisamDeDecisao.some((arquivo) => arquivo.relativo === '.codex/hooks/package.json'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(hooksAlheios, 'package.json'), 'utf8')),
      { type: 'module', private: true });
  } finally {
    fs.rmSync(projeto, { recursive: true, force: true });
    fs.rmSync(divergente, { recursive: true, force: true });
  }
});
