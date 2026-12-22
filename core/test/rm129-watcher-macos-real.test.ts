import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { estadoProcesso, identidadeProcesso } from '../src/adapters/codex-runner';
import { adquirirTravaPortatil, donosDaTravaPortatil, identidadeDoProcesso } from '../src/trava-portatil';
import { dirThread, novaThread } from '../src/thread';
import { lerLedger } from '../src/ledger';
import { rodarFase } from '../src/phase';
import { dirTemporario, projetoTemporario, runtimeFalso } from './apoio';
import { esperarCondicao } from './controller-simulado';

/** O `ps` e o `sysctl` do próprio macOS, sem simulação. A suíte simulada fica em `rm129-watcher-macos.test.ts`. */
test('RM-129 macOS real do watcher', { skip: process.platform !== 'darwin' }, async (t) => {
  await t.test('identidade própria', () => {
    const propria = identidadeProcesso(process.pid);
    assert.ok(propria, 'o macOS precisa informar a identidade do próprio processo');
    assert.equal(propria.pid, process.pid);
    assert.match(propria.boot, /^\d+$/);
    assert.match(propria.inicio, /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/);
    const inicioEsperado = Date.now() - process.uptime() * 1000;
    assert.ok(Math.abs(Date.parse(`${propria.inicio} UTC`) - inicioEsperado) < 60000, propria.inicio);
    assert.equal(estadoProcesso(propria), 'vivo');
  });

  await t.test('filho vivo, zumbi e depois ausente', async () => {
    const filho = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const encerrado = new Promise((resolve) => filho.once('close', resolve));
    try {
      const id = identidadeProcesso(filho.pid!);
      assert.ok(id, 'o filho vivo precisa de identidade');
      assert.equal(id.pid, filho.pid);
      assert.equal(estadoProcesso(id), 'vivo');
      // Sem voltar ao laço de eventos, o Node não recolhe o filho, e ele fica zumbi.
      filho.kill('SIGKILL');
      esperarCondicao(() => spawnSync('/bin/ps', ['-p', String(filho.pid), '-o', 'stat='], { encoding: 'utf8' })
        .stdout.trim().startsWith('Z'));
      assert.equal(estadoProcesso(id), 'ausente');
      await encerrado;
      assert.equal(identidadeProcesso(filho.pid!), null);
      assert.equal(estadoProcesso(id), 'ausente');
    } finally { filho.kill('SIGKILL'); }
  });

  await t.test('dono da trava', () => {
    const raiz = dirTemporario('rm129-trava-real'), alvo = path.join(raiz, 'alvo');
    try {
      const propria = identidadeProcesso(process.pid);
      assert.ok(propria);
      const trava = adquirirTravaPortatil(alvo, 'rm129', { esperarMs: 0 });
      assert.ok(trava, 'a trava livre precisa ser adquirida');
      assert.deepEqual(donosDaTravaPortatil(alvo).map((dono) => dono.pid), [process.pid]);
      const [candidato] = fs.readdirSync(`${alvo}.ork-lock`);
      const gravado = JSON.parse(fs.readFileSync(path.join(`${alvo}.ork-lock`, candidato!), 'utf8')) as { identidade: string };
      assert.equal(gravado.identidade, `ps:${propria.inicio}`);
      assert.equal(identidadeDoProcesso(process.pid), gravado.identidade);
      trava.liberar();
      assert.deepEqual(donosDaTravaPortatil(alvo), []);
    } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
  });

  await t.test('despacho claude-bg com o runtime falso confirma o watcher', () => {
    const runtime = runtimeFalso('rm129-real'), p = projetoTemporario('rm129-real');
    try {
      const thread = novaThread(p.carregado, { nome: 'rm129 real', modo: 'auto' }).thread, dir = dirThread(p.dir, thread.id);
      const dos = (tipo: string) => lerLedger(dir).filter((e) => e.tipo === tipo);
      const r = rodarFase(p.carregado, thread.id, { fase: 'PLAN', runtime: 'claude-bg', prompt: 'Fatia SIMULADA' });
      assert.equal(r.bloqueado, false, r.erro);
      const iniciados = dos('session_watcher_started');
      assert.equal(iniciados.length, 1, JSON.stringify([...dos('session_watcher_error'), ...dos('session_watcher_unavailable')]));
      assert.equal(iniciados[0]!.sessionId, r.sessionId);
      // O erro do processo filho chega depois do despacho. A primeira observação dele grava o cursor.
      const sensores = path.join(dir, 'sensores');
      esperarCondicao(() => fs.existsSync(sensores) && fs.readdirSync(sensores)
        .some((chave) => fs.existsSync(path.join(sensores, chave, 'cursor-claude.json'))), 60000);
      assert.equal(estadoProcesso(iniciados[0]!.identidade as Parameters<typeof estadoProcesso>[0]), 'vivo');
      assert.deepEqual(dos('session_watcher_error'), []);
      assert.deepEqual(dos('session_watcher_unavailable'), []);
    } finally { p.limpar(); runtime.restaurar(); }
  });
});
