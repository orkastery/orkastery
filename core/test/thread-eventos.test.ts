/**
 * `ork thread new --json` e `ork thread eventos --json`: quem chama o ork por processo (um painel, um script) recebe o
 * id criado e o ledger inteiro, sem comparar listagens nem cortar em 20 eventos.
 */

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ajustarManifesto, commitar, projetoTemporario } from './apoio';

const CLI = path.resolve(__dirname, '../src/index.js');
function ork(cwd: string, args: string[]): { stdout: string; saida: string; codigo: number } {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return { stdout, saida: stdout, codigo: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { stdout: err.stdout ?? '', saida: (err.stdout ?? '') + (err.stderr ?? ''), codigo: err.status ?? 1 };
  }
}

test('thread new --json devolve o id', () => {
  const p = projetoTemporario('thread-nova-json');
  try {
    const r = ork(p.dir, ['thread', 'new', 'pedido de teste', '--modo', 'classic', '--sem-worktree', '--json']);
    assert.equal(r.codigo, 0, r.saida);
    const j = JSON.parse(r.stdout);
    assert.equal(j.contrato, 'ork.thread-nova/v1');
    assert.ok(String(j.id).startsWith(p.carregado.manifesto.project.abbrev), j.id);
    assert.equal(j.modo, 'classic');
    assert.ok(j.blocos.length >= 1);
    assert.deepEqual(Object.keys(j.blocos[0]).sort(), ['fases', 'pausa', 'pausaSobre', 'slugFases'].sort());
    assert.ok(Array.isArray(j.fases) && typeof j.slug === 'string');
    assert.equal(j.worktree, null);
    assert.equal(j.simulacao, undefined);
    const status = JSON.parse(ork(p.dir, ['thread', 'status', j.id, '--json']).stdout);
    assert.deepEqual(j.blocos, status.blocos);
  } finally { p.limpar(); }
});

test('thread new --dry-run --json nao grava', () => {
  const p = projetoTemporario('thread-nova-json-dry');
  try {
    const r = ork(p.dir, ['thread', 'new', 'pedido de teste', '--modo', 'classic', '--sem-worktree', '--dry-run', '--json']);
    assert.equal(r.codigo, 0, r.saida);
    const j = JSON.parse(r.stdout);
    assert.equal(j.simulacao, true);
    assert.equal(j.contrato, 'ork.thread-nova/v1');
    assert.equal(fs.existsSync(path.join(p.dir, '.orkastery', 'threads', j.id)), false);
  } finally { p.limpar(); }
});

test('thread eventos --json devolve o ledger', () => {
  const p = projetoTemporario('thread-eventos-json');
  try {
    const id = JSON.parse(ork(p.dir, ['thread', 'new', 'pedido de teste', '--modo', 'classic', '--sem-worktree', '--json']).stdout).id;
    const r = ork(p.dir, ['thread', 'eventos', id, '--json']);
    assert.equal(r.codigo, 0, r.saida);
    const j = JSON.parse(r.stdout);
    assert.equal(j.contrato, 'ork.thread-eventos/v1');
    assert.equal(j.thread, id);
    assert.equal(j.eventos[0].tipo, 'thread_created');
    const falta = ork(p.dir, ['thread', 'eventos', 'nao-existe', '--json']);
    assert.notEqual(falta.codigo, 0);
  } finally { p.limpar(); }
});

test('thread eventos sem --json sai 2', () => {
  const p = projetoTemporario('thread-eventos-sem-json');
  try {
    const id = JSON.parse(ork(p.dir, ['thread', 'new', 'pedido de teste', '--modo', 'classic', '--sem-worktree', '--json']).stdout).id;
    const r = ork(p.dir, ['thread', 'eventos', id]);
    assert.equal(r.codigo, 2);
    assert.match(r.saida, /ork thread eventos/);
  } finally { p.limpar(); }
});

test('thread new --json com preparo de dependencias que falha: stdout e JSON valido e o stderr traz o aviso', () => {
  const p = projetoTemporario('thread-nova-json-deps');
  try {
    const falha = 'echo sem-rede >&2; exit 3';
    ajustarManifesto(p, /^( {2}por_thread: .*)$/m, `$1\n  dependencias: "${falha}"`);
    commitar(p.dir, 'orkastery.yaml', fs.readFileSync(path.join(p.dir, 'orkastery.yaml'), 'utf8'), 'manifesto com o preparo');
    const r = spawnSync(process.execPath, [CLI, 'thread', 'new', 'x', '--modo', 'fast', '--worktree', 'auto', '--json'],
      { cwd: p.dir, encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.contrato, 'ork.thread-nova/v1');
    assert.match(r.stderr, /worktree\.dependencias/);
    assert.ok(r.stderr.includes(falha), r.stderr);
  } finally { p.limpar(); }
});
