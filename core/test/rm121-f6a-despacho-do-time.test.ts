/**
 * RM-121 F6a: a leitura de rede do Time roda FORA do lock da thread e uma vez por despacho.
 *
 * Com até 15 s de `timeout_ms`, a leitura dentro do lock HITL seguraria respostas do dono e outros pedidos da
 * thread. O espião confere, no momento da leitura, que o `.hitl.lock` da thread não existe.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LeituraDoTime } from '../src/memoria-do-time';
import { rodarFase } from '../src/phase';
import { dirThread, novaThread } from '../src/thread';
import type { ConfigDoTime } from '../src/types';
import { projetoTemporario, runtimeFalso } from './apoio';

const root = path.resolve(__dirname, '../../..');
const corpus = JSON.parse(fs.readFileSync(path.join(root, 'core/test/fixtures/team-memory-v1.json'), 'utf8'));
const base = corpus.cases.find((c: { name: string }) => c.name === 'complete record').value;
const TEAM: ConfigDoTime = { url: 'https://time.example/mcp', token_env: 'ORK_TIME_EXEMPLO', team_id: 'team-example', timeout_ms: 3000 };

test('RM121-F6a: a leitura do Time roda fora do lock da thread, uma vez por despacho', (t) => {
  const p = projetoTemporario('time-despacho');
  const runtime = runtimeFalso('time-despacho');
  t.after(() => { runtime.restaurar(); p.limpar(); });
  const carregado = { ...p.carregado, manifesto: { ...p.carregado.manifesto, memory: { ...p.carregado.manifesto.memory, team: TEAM } } };
  const { thread } = novaThread(carregado, { nome: 'despacho-time', modo: 'classic', roadmap: 'RM-121' } as Parameters<typeof novaThread>[1]);
  const lock = path.join(dirThread(p.dir, thread.id), '.hitl.lock');
  const lockNaLeitura: boolean[] = [];
  const lerTime = (): LeituraDoTime => {
    lockNaLeitura.push(fs.existsSync(lock));
    return { estado: 'ok', motivo: null, tenantId: 'synthetic', teamId: 'team-example', descartados: 0, latenciaMs: 1,
      registros: [{ ...base, id: 'mem-01', importance: 'mandatory', title: 'Regra do time', content: 'Conteúdo do time.' }] };
  };
  const r = rodarFase(carregado, thread.id, { fase: 'GOAL', prompt: 'defina o objetivo', lerTime });
  assert.equal(r.bloqueado ?? false, false, r.erro ?? '');
  assert.deepEqual(lockNaLeitura, [false], 'uma leitura, sem o lock da thread');
  assert.ok(fs.readFileSync(r.promptPath, 'utf8').includes('orkmind-time://team-example/mem-01'));
});
