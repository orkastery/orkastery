/**
 * RM-121 F6a: o estado da instância do Time no `ork memory status --json` e no `ork doctor`. Sem o bloco
 * `memory.team`, nada muda; com ele, a falha é aviso (nunca erro) e o valor do token não aparece.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checarTime } from '../src/doctor';
import { exigirManifesto } from '../src/manifest';
import { estadoDoTime, type LeituraDoTime } from '../src/memoria-do-time';
import type { Manifesto } from '../src/types';
import { projetoTemporario } from './apoio';

const ORK = path.resolve(__dirname, '../../dist/index.js');
const TOKEN = 'valor-do-token-que-nao-pode-aparecer';
const BLOCO = '  team:\n    url: "https://time.example/mcp"\n    token_env: "ORK_TIME_EXEMPLO"\n    team_id: "time-exemplo"\n';
const comBloco = { memory: { team: { url: 'https://time.example/mcp', token_env: 'ORK_TIME_EXEMPLO', team_id: 'time-exemplo', timeout_ms: 3000 } } } as unknown as Manifesto;
const leitura = (l: Partial<LeituraDoTime>): LeituraDoTime => ({ estado: 'ok', motivo: null, tenantId: 'unifique',
  teamId: 'time-exemplo', registros: [], descartados: 0, latenciaMs: 10, ...l });

function statusJson(dir: string, env: NodeJS.ProcessEnv = {}): Record<string, unknown> {
  const saida = execFileSync(process.execPath, [ORK, 'memory', 'status', '--json'], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: '', ...env } });
  return JSON.parse(saida);
}

test('RM121-F6a: estadoDoTime resume a leitura sem o conteúdo', () => {
  assert.equal(estadoDoTime({ memory: {} } as unknown as Manifesto, {}), undefined);
  const r = estadoDoTime(comBloco, {}, () => leitura({ descartados: 1, registros: [{} as never, {} as never] }));
  assert.deepEqual(r, { configurado: true, alcancavel: true, obrigatorias: 2, descartados: 1, motivo: null });
  const f = estadoDoTime(comBloco, {}, () => leitura({ estado: 'falha', motivo: 'time.proibido' }));
  assert.deepEqual(f, { configurado: true, alcancavel: false, obrigatorias: 0, descartados: 0, motivo: 'time.proibido' });
});

test('RM121-F6a: memory status --json sem o bloco não ganha a chave time', (t) => {
  const p = projetoTemporario('time-status-sem-bloco');
  t.after(p.limpar);
  assert.ok(!('time' in statusJson(p.dir)));
});

test('RM121-F6a: memory status --json com o bloco mostra o estado e nunca o token', (t) => {
  const p = projetoTemporario('time-status-com-bloco');
  t.after(p.limpar);
  const yaml = path.join(p.dir, 'orkastery.yaml');
  fs.writeFileSync(yaml, fs.readFileSync(yaml, 'utf8').replace(/^memory:\n/m, `memory:\n${BLOCO}`));
  const sem = statusJson(p.dir);
  assert.deepEqual(sem.time, { configurado: true, alcancavel: false, obrigatorias: 0, descartados: 0, motivo: 'time.sem-token' });
  const com = statusJson(p.dir, { ORK_TIME_EXEMPLO: TOKEN });
  assert.equal((com.time as { motivo: string }).motivo, 'time.host-nao-autorizado');
  assert.ok(!JSON.stringify(com).includes(TOKEN));
});

test('RM121-F6a: doctor avisa a falha do Time sem o token e fica quieto sem o bloco', (t) => {
  const p = projetoTemporario('time-doctor');
  t.after(p.limpar);
  assert.equal(checarTime(exigirManifesto(p.dir), {}, () => leitura({})), null);
  const carregado = { ...exigirManifesto(p.dir), manifesto: { ...exigirManifesto(p.dir).manifesto, memory: { ...exigirManifesto(p.dir).manifesto.memory, team: comBloco.memory.team } } };
  const aviso = checarTime(carregado, { ORK_TIME_EXEMPLO: TOKEN }, () => leitura({ estado: 'falha', motivo: 'time.indisponivel' }));
  assert.equal(aviso?.nivel, 'warn');
  assert.ok(aviso?.detalhe.includes('time.indisponivel'));
  assert.ok(!JSON.stringify(aviso).includes(TOKEN));
  const ok = checarTime(carregado, {}, () => leitura({ registros: [{} as never] }));
  assert.equal(ok?.nivel, 'ok');
  assert.ok(ok?.detalhe.includes('1'));
});
