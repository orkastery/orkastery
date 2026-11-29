/**
 * RM-037 (ork-rm037fusoaut, C2 e C5): o executor confinado roda o comando no fuso do CI.
 *
 * O `criarExecutorSandbox` roda o `ork claims conferir` e o verify do SHIP pelo MCP num ambiente fechado. Sem a chave
 * `TZ`, o comando confinado caia no fuso do sistema e julgaria as claims no fuso da maquina, diferente do verify. Aqui o
 * binario e o supervisor sao os injetados pela API interna de teste: o supervisor simula um sistema em America/Sao_Paulo
 * (o fuso fica por baixo do ambiente recebido) e roda o comando com o ambiente fechado que recebeu, como o binario
 * confinado roda `<shell> -c <comando>`. Quem chama tambem fica em America/Sao_Paulo e traz uma variavel sentinela, que
 * nao pode entrar no ambiente fechado. Nenhum caso le o relogio real nem depende do fuso do processo que roda a suite.
 * Os nomes comecam por "FCC".
 */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FUSO_DO_CI } from '../src/verify';
import { criarExecutorSandbox, type ResultadoSandbox } from '../src/verify-sandbox';

const FUSO_DO_SISTEMA = 'America/Sao_Paulo';
const SENTINELA = 'ORK_RM037_SENTINELA_DE_QUEM_CHAMA';
/** As chaves do ambiente fechado: as de antes da RM-037 e o fuso do CI, nenhuma de quem chama. */
const CHAVES_DO_AMBIENTE_FECHADO = ['CI', 'CODEX_HOME', 'HOME', 'LANG', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'TZ',
  'XDG_CACHE_HOME', 'npm_config_cache'];

interface Observado { env: Record<string, string>; stdout: string }

/** Roda `comando` pelo executor confinado, com quem chama e o sistema simulado no mesmo fuso, e devolve o que viu. */
function rodarConfinado(comando: string): Observado {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm037-confinado-'));
  const worktree = path.join(base, 'wt');
  fs.mkdirSync(worktree);
  const antes = { TZ: process.env.TZ, sentinela: process.env[SENTINELA] };
  process.env.TZ = FUSO_DO_SISTEMA;
  process.env[SENTINELA] = 'nao-pode-entrar';
  let recebido: Record<string, string> | null = null;
  try {
    const executor = criarExecutorSandbox({ worktree, binarioSandbox: '/usr/bin/true',
      shellDoVerify: { caminho: '/bin/bash', versao: '5.2.0' },
      executarSupervisor: (entrada) => {
        recebido = entrada.env;
        const [shell, opcao, texto] = entrada.args.slice(-3);
        const r = spawnSync(shell, [opcao, texto], { cwd: entrada.cwd, encoding: 'utf8',
          env: { TZ: FUSO_DO_SISTEMA, ...entrada.env } });
        return { status: 0, stdout: JSON.stringify({ code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr,
          failure: null, cleanupComplete: true }), stderr: '' };
      } });
    let stdout = '';
    try {
      const r = executor.executar('fuso', comando, worktree) as ResultadoSandbox;
      assert.equal(r.ok, true, r.resumo);
      stdout = r.stdout;
    } finally {
      executor.fechar();
    }
    assert.equal(process.env.TZ, FUSO_DO_SISTEMA, 'o processo de quem chama segue no fuso dele');
    assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, FUSO_DO_SISTEMA, 'o Intl de quem chama segue no fuso dele');
    assert.ok(recebido, 'o supervisor não recebeu o ambiente fechado');
    return { env: recebido, stdout };
  } finally {
    if (antes.TZ === undefined) delete process.env.TZ; else process.env.TZ = antes.TZ;
    if (antes.sentinela === undefined) delete process.env[SENTINELA]; else process.env[SENTINELA] = antes.sentinela;
    fs.rmSync(base, { recursive: true, force: true });
  }
}

test('FCC1: o ambiente fechado leva TZ=UTC e só as chaves de antes; a sentinela de quem chama não entra', () => {
  const { env } = rodarConfinado('true');
  assert.equal(env.TZ, FUSO_DO_CI);
  assert.equal(SENTINELA in env, false, 'variável de quem chama entrou no ambiente fechado');
  assert.deepEqual(Object.keys(env).sort(), [...CHAVES_DO_AMBIENTE_FECHADO].sort());
});

test('FCC2: o comando lançado com o ambiente fechado vê UTC pelo ambiente, pelo date e pelo fuso que o runtime resolve', () => {
  const node = JSON.stringify(process.execPath);
  const { stdout } = rodarConfinado(
    `printf '%s|' "$TZ"; date +%Z; ${node} -e 'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)'`);
  assert.equal(stdout, 'UTC|UTC\nUTC');
});
