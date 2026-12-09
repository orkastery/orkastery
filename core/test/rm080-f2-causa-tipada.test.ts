import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { causaDoEncerramento } from '../src/executor-do-verify';
import { criarProjecaoReplayCi, reexecutarProjecaoReplayCi } from '../src/ci-recibo-basico';
import { julgarResultadoDoVerify, linhasDaBaseline, resultadoDoProcesso, vereditoDaBaseline } from '../src/verify';
import type { Claim, Manifesto, ResultadoDeComando } from '../src/types';
import { criarExecutorSandbox, type ResultadoSandbox } from '../src/verify-sandbox';
import { causaDaConferenciaConfinada } from '../src/claims-conferir';
import { efeitoDecisorioDaCausa, testDasLanes } from '../src/check-agil';

const manifesto = { verify: { timeout_ms: 5_000, timeout_ms_por_comando: {} } } as unknown as Manifesto;

function resultadoDoDesfecho(opcoes: { code: number; error?: string }): ResultadoDeComando {
  return resultadoDoProcesso('build', 'comando-fixture', {
    ok: opcoes.code === 0,
    code: opcoes.code,
    stdout: '',
    stderr: opcoes.error ?? '',
    ...(opcoes.error ? { error: opcoes.error } : {}),
  }, false, 1, 5_000);
}

function entradaDoReplay() {
  const claim: Claim = {
    id: 'C1', thread: 'ork-rm080f2causa', fase: 'GO', arquivo: 'core/src/verify.ts',
    alegacao: 'fixture causal', negativa: false, verificar: ['comando-fixture'],
    criadoEm: '2026-12-09T00:00:00.000Z', estado: 'pendente',
  };
  return criarProjecaoReplayCi({
    thread: claim.thread,
    claims: [claim],
    check: 'agile',
    baseline: {
      commit: 'a'.repeat(40),
      comandos: [{ nome: 'build', comando: 'comando-fixture', ok: true, code: 0, resumo: '', causa: 'exit', executado: true }],
      check: { modo: 'agile' },
    },
    commands: [{ name: 'build', command: 'comando-fixture' }],
  });
}

function degradacaoDoReplay(resultado: ResultadoDeComando): string | undefined {
  return reexecutarProjecaoReplayCi(entradaDoReplay(), {
    raiz: '/checkout-sintetico', manifesto, head: 'b'.repeat(40),
    casaEfemera: '/tmp/ork-rm080-f2-replay', identidadeProduto: () => 'produto-estavel',
    hermeticidade: () => null,
    executor: ({ nome, comando }) => ({ ...resultado, nome, comando }),
  }).degradacao;
}

test('RM080-F2-CAUSA 1: saida-normal recebe exit', () => {
  assert.equal(causaDoEncerramento({ code: 7, signal: null, comGrupo: false, duracaoMs: 1, tetoMs: 5_000 }), 'exit');
});

test('RM080-F2-CAUSA 2: nao-encontrado conserva ENOENT sem processo', () => {
  const resultado = resultadoDoDesfecho({ code: -1, error: 'ENOENT' });
  assert.equal(resultado.causa, 'nao-encontrado');
  assert.equal(resultado.executado, false);
});

test('RM080-F2-CAUSA 3: nao-encontrado conserva codigo 127 do shell', () => {
  const resultado = resultadoDoDesfecho({ code: 127 });
  assert.equal(resultado.causa, 'nao-encontrado');
  assert.equal(resultado.executado, true);
});

test('RM080-F2-CAUSA 4: infraestrutura nomeia falha interna estruturada', () => {
  assert.equal(causaDoEncerramento({
    code: -1, signal: null, error: 'falha interna', comGrupo: false, duracaoMs: 1, tetoMs: 5_000,
    falhaDeInfraestrutura: true,
  }), 'infraestrutura');
  assert.equal(causaDoEncerramento({
    code: -1, signal: null, error: 'ENOENT', comGrupo: false, duracaoMs: 1, tetoMs: 5_000,
    falhaDeInfraestrutura: true,
  }), 'nao-encontrado');
});

test('RM080-F2-CAUSA 5: sinal cobre marca explícita e código do grupo', () => {
  const base = { code: -1, signal: 'SIGTERM', comGrupo: false, duracaoMs: 1, tetoMs: 5_000 };
  assert.equal(causaDoEncerramento(base), 'sinal');
  assert.equal(causaDoEncerramento({ ...base, code: 143, signal: null, comGrupo: true }), 'sinal');
});

test('RM080-F2-VEREDITO 7: sinal mantém falha comum e não vira prazo', () => {
  const resultado = resultadoDoProcesso('build', 'fixture', {
    ok: false, code: 143, stdout: '', stderr: '', signal: null,
  }, true, 1, 5_000);
  const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
  assert.equal(resultado.causa, 'sinal');
  assert.deepEqual(julgamento.estouros, []);
  assert.deepEqual(julgamento.motivos, ['verify.failed']);
});

test('RM080-F2-CAUSA 6: prazo-executor usa desfecho e não apenas o código', () => {
  const base = { signal: null, comGrupo: true, duracaoMs: 5_000, tetoMs: 5_000 };
  assert.equal(causaDoEncerramento({ ...base, code: 124 }), 'timeout');
  assert.equal(causaDoEncerramento({ ...base, code: 124, duracaoMs: 1 }), 'exit');
  assert.equal(causaDoEncerramento({ ...base, code: -1, comGrupo: false, error: 'ETIMEDOUT' }), 'timeout');
});

test('RM080-F2-VEREDITO 8: prazo-executor mantém verify.timeout sem falha comum', () => {
  const resultado = resultadoDoProcesso('build', 'fixture', {
    ok: false, code: -1, stdout: '', stderr: '', error: 'ETIMEDOUT',
  }, false, 5_000, 5_000);
  const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
  assert.equal(resultado.causa, 'timeout');
  assert.deepEqual(julgamento.estouros, [resultado]);
  assert.deepEqual(julgamento.motivos, ['verify.timeout']);
});

function resultadoDoSandbox(cause: 'limite-saida' | 'timeout', failure: string): ResultadoSandbox {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f2-sandbox-'));
  const executor = criarExecutorSandbox({
    worktree, binarioSandbox: '/usr/bin/true', shellDoVerify: { caminho: '/bin/bash', versao: '5.3.0' },
    executarSupervisor: () => ({ status: 0, stderr: '', stdout: JSON.stringify({
      code: -1, stdout: 'diagnostico-stdout', stderr: 'diagnostico-stderr', failure, cause, cleanupComplete: true,
    }) }),
  });
  try { return executor.executar('sandbox', 'fixture', worktree) as ResultadoSandbox; }
  finally { executor.fechar(); fs.rmSync(worktree, { recursive: true, force: true }); }
}

test('RM080-F2-CAUSA 7: limite-saida vem da marca estruturada do sandbox', () => {
  const resultado = resultadoDoSandbox('limite-saida', 'limite de saída excedido');
  assert.equal(resultado.causa, 'limite-saida');
  assert.match(resultado.stderr, /diagnostico-stderr[\s\S]*limite de saída excedido/);
});

test('RM080-F2-VEREDITO 9: limite-saida mantém falha comum', () => {
  const resultado = resultadoDoSandbox('limite-saida', 'limite de saída excedido');
  const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
  assert.deepEqual(julgamento.estouros, []);
  assert.deepEqual(julgamento.motivos, ['verify.failed']);
});

test('RM080-F2-CAUSA 8: prazo-sandbox é transportado sem inferência textual', () => {
  const resultado = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada');
  assert.equal(resultado.causaDoSandbox, 'timeout');
  assert.equal(resultado.causa, undefined);
  assert.equal(causaDaConferenciaConfinada(resultado), 'timeout');
});

test('RM080-F2-VEREDITO 10: prazo-sandbox preserva a matriz das rotas confinadas', () => {
  const bruto = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada');
  const falhaComum = () => julgarResultadoDoVerify({ claims: [], comandos: [bruto], baseline: null });
  assert.deepEqual(falhaComum().motivos, ['verify.failed'], 'MCP verify');
  assert.deepEqual(falhaComum().motivos, ['verify.failed'], 'verify do SHIP');

  const timeout = { ...bruto, causa: causaDaConferenciaConfinada(bruto) };
  assert.equal(efeitoDecisorioDaCausa(timeout.causa), 'prazo', 'claims conferir e prova local');
  const agile = testDasLanes([{ lane: 'fixture', resultado: timeout }]);
  assert.equal(agile.causa, 'timeout');
  assert.deepEqual(julgarResultadoDoVerify({ claims: [], comandos: [agile], baseline: null }).motivos, ['verify.timeout']);
  assert.equal(degradacaoDoReplay(timeout), 'prazo-excedido');
});

for (const [rotulo, resultado] of [
  ['ENOENT', resultadoDoDesfecho({ code: -1, error: 'ENOENT' })],
  ['codigo 127', resultadoDoDesfecho({ code: 127 })],
] as const) {
  test(`RM080-F2-VEREDITO ${rotulo === 'ENOENT' ? 1 : 2}: nao-encontrado ${rotulo} não vira dívida da baseline`, () => {
    assert.equal(vereditoDaBaseline(resultado), 'sem-veredito');
  });

  test(`RM080-F2-VEREDITO ${rotulo === 'ENOENT' ? 3 : 4}: nao-encontrado ${rotulo} mantém comando não iniciado no replay`, () => {
    assert.equal(degradacaoDoReplay(resultado), 'comando-nao-iniciado');
  });

  test(`RM080-F2-VEREDITO ${rotulo === 'ENOENT' ? 5 : 6}: nao-encontrado ${rotulo} mantém NAO EXECUTOU no texto`, () => {
    const texto = linhasDaBaseline({
      commit: 'a'.repeat(40), gravadaEm: '2026-12-09T00:00:00.000Z', comandos: [resultado],
    }, 'ork-rm080f2causa').join('\n');
    assert.match(texto, /NAO EXECUTOU/);
  });
}
