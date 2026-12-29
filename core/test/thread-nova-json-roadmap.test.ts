/**
 * `ork thread new --json`: o que o texto conta sobre a reserva do item, a cobertura coletiva e o assunto encurtado
 * chega também a quem lê o JSON (um painel, um script).
 */

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { listarReservas } from '../src/roadmap-reservas';
import { exec } from '../src/util';
import { commitar, dirTemporario, envPtBr, projetoTemporario } from './apoio';

const CLI = path.resolve(__dirname, '../src/index.js');

function ork(dir: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [CLI, 'thread', 'new', ...args, '--modo', 'auto', '--sem-worktree', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 120000, env: envPtBr({ ...process.env, ...env }) });
}

/** Projeto com o RM-001 publicado no remoto, e uma casa do ork vazia para a máquina do teste. */
function projetoComItem(nome: string) {
  const p = projetoTemporario(nome, true);
  commitar(p.dir, 'docs/roadmap/RM-001-primeiro.md', '# RM-001\n', 'roadmap: RM-001');
  exec('git', ['push', '-q', 'origin', 'main'], p.dir);
  const casa = dirTemporario(`${nome}-casa`);
  return { ...p, casa, env: { ORKASTERY_HOME: casa, ORK_USUARIO_DIR: '', ORK_MAQUINA: 'pc-a' },
    limpar: () => { p.limpar(); fs.rmSync(casa, { recursive: true, force: true }); } };
}

test('com --roadmap, o JSON traz a reserva gravada, ja apontando para a thread', () => {
  const p = projetoComItem('thread-nova-json-reserva');
  try {
    const r = ork(p.dir, ['contrato', '--roadmap', 'rm-001'], p.env);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.reserva.contrato, 'ork.roadmap-reserva/v1');
    assert.deepEqual([j.reserva.item, j.reserva.maquina, j.reserva.thread], ['RM-001', 'pc-a', j.id]);
    assert.deepEqual(j.reserva, listarReservas(p.dir).reservas[0]);
    assert.equal('coberturaColetiva' in j, false, 'sem inscricao na rede coletiva nao ha cobertura a contar');
  } finally { p.limpar(); }
});

test('sem --roadmap, ou no --dry-run que nao reserva, o JSON nao traz reserva', () => {
  const p = projetoComItem('thread-nova-json-sem-reserva');
  try {
    for (const args of [['contrato'], ['contrato', '--roadmap', 'RM-001', '--dry-run']]) {
      const r = ork(p.dir, args, p.env);
      assert.equal(r.status, 0, r.stderr);
      const j = JSON.parse(r.stdout);
      assert.deepEqual(['reserva' in j, 'coberturaColetiva' in j], [false, false], args.join(' '));
    }
    assert.deepEqual(listarReservas(p.dir).reservas, []);
  } finally { p.limpar(); }
});

test('com inscricao na rede coletiva, o JSON traz a cobertura que o texto mostraria', () => {
  const p = projetoComItem('thread-nova-json-cobertura');
  const ref = (caminho: string) => ({ forja: 'github' as const, host: 'github.com', caminho });
  try {
    gravarAdesaoRedeEmpresa({ inscricaoId: 'inscricao-a', empresa: ref('time/rede'), rede: ref('pessoa/rede'),
      maestroRef: { forja: 'github', host: 'github.com', accountId: 41 }, loginAtual: 'login', politicaVersao: 'v2',
      projetos: [ref('time/projeto')], estado: 'ativa', ultimaPublicacao: null, pendencia: null }, { ORKASTERY_HOME: p.casa });
    // O remoto se apresenta como github.com, e o ssh falso leva o git ao bare local: nada sai da máquina.
    const ssh = path.join(p.casa, 'ssh-falso.sh');
    fs.writeFileSync(ssh, `#!/bin/sh\nfor c; do :; done\nexec \${c%% *} '${p.remoto}'\n`, { mode: 0o755 });
    exec('git', ['remote', 'set-url', 'origin', 'git@github.com:time/projeto.git'], p.dir);
    const r = ork(p.dir, ['contrato', '--roadmap', 'RM-001'], { ...p.env, GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple' });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual(j.coberturaColetiva, { nivel: 'observar', estado: 'nao-conferida', permite: true,
      codigo: 'rede-empresa.cobertura-aviso', reciboVersao: null, auditavel: true });
    assert.equal(j.reserva.item, 'RM-001');
  } finally { p.limpar(); }
});

test('o assunto encurtado avisa no stderr, e o stdout continua so com o JSON', () => {
  const p = projetoComItem('thread-nova-json-encurtado');
  try {
    const curta = ork(p.dir, ['Árvore, visão!'], p.env);
    assert.equal(curta.status, 0, curta.stderr);
    assert.doesNotMatch(curta.stderr, /foi encurtado pelo limite/);
    const longa = ork(p.dir, ['cadernosverde'], p.env);
    assert.equal(longa.status, 0, longa.stderr);
    assert.equal(JSON.parse(longa.stdout).contrato, 'ork.thread-nova/v1');
    assert.match(longa.stderr, /Aviso: o assunto da thread foi encurtado pelo limite; o assunto efetivo e "cadernosverd"\./);
    const ensaio = ork(p.dir, ['cadernosverde', '--dry-run'], p.env);
    assert.doesNotMatch(ensaio.stderr, /foi encurtado pelo limite/, 'como no texto, o ensaio nao avisa');
  } finally { p.limpar(); }
});
