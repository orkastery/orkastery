import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { causaDoEncerramento } from '../src/executor-do-verify';
import { criarProjecaoReplayCi, reexecutarProjecaoReplayCi } from '../src/ci-recibo-basico';
import * as verifyModulo from '../src/verify';
import { comandoNoLedger, executar, julgarResultadoDoVerify, linhasDaBaseline, resultadoComSteal, resultadoDoAuxiliarParalelo,
  resultadoDoProcesso, resultadoVerifyRedigido, verificarClaim, vereditoDaBaseline, type ExecutorVerify,
  type ResultadoVerify } from '../src/verify';
import { adicionarClaim } from '../src/claims';
import { consultarVerifyMcp, executarVerifyMcpWorker, iniciarVerifyMcp } from '../src/mcp-verify-async';
import { ship } from '../src/ship';
import { dirThread, novaThread } from '../src/thread';
import { commitar, projetoTemporario } from './apoio';
import type { Claim, Manifesto, ResultadoDeComando } from '../src/types';
import { criarExecutorSandbox, type OpcoesExecutorSandbox, type ResultadoSandbox } from '../src/verify-sandbox';
import { opcoesDoSandboxClaimsConferir } from '../src/claims-conferir';
import { opcoesDoSandboxMcpVerify } from '../src/mcp-verify';
import { opcoesDoSandboxMcpShip } from '../src/mcp-ship';
import { criarRodadaDeSaida } from '../src/executor-do-verify';
import { efeitoDecisorioDoResultado, testDasLanes } from '../src/check-agil';
import { comLocale } from '../src/locale';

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

type RotaConfinada = 'mcp-verify' | 'ship' | 'claims-conferir';

/** As opções exatas que cada rota passa ao sandbox, sem a rodada da saída integral (a F1 já prova a rodada). */
function opcoesDaRota(rota: RotaConfinada | undefined): Partial<OpcoesExecutorSandbox> {
  if (!rota) return {};
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f2-rota-'));
  try {
    fs.mkdirSync(path.join(raiz, '.orkastery'));
    const rodada = criarRodadaDeSaida(raiz, 'ork-rm080f2causa', rota, () => 'e1');
    const opcoes = rota === 'mcp-verify' ? opcoesDoSandboxMcpVerify(raiz, 5_000, rodada)
      : rota === 'ship' ? opcoesDoSandboxMcpShip(raiz, 5_000, rodada)
        : opcoesDoSandboxClaimsConferir(raiz, 5_000, rodada);
    const { worktree: _worktree, timeoutMs: _timeoutMs, rodada: _rodada, ...daRota } = opcoes;
    return daRota;
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
}

/** O produtor real, com o supervisor injetado: a resposta estruturada é a dada, e a rota passa as opções dela. */
function resultadoDoSandbox(cause: 'limite-saida' | 'timeout' | 'infraestrutura' | null, failure: string,
  extra: { rota?: RotaConfinada } = {}): ResultadoSandbox {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f2-sandbox-'));
  const executor = criarExecutorSandbox({
    worktree, binarioSandbox: '/usr/bin/true', shellDoVerify: { caminho: '/bin/bash', versao: '5.3.0' },
    ...opcoesDaRota(extra.rota),
    executarSupervisor: () => ({ status: 0, stderr: '', stdout: JSON.stringify({
      code: -1, stdout: 'diagnostico-stdout', stderr: 'diagnostico-stderr', failure, cause, cleanupComplete: true,
    }) }),
  });
  try { return executor.executar('sandbox', 'fixture', worktree) as ResultadoSandbox; }
  finally { executor.fechar(); fs.rmSync(worktree, { recursive: true, force: true }); }
}

/** A projeção do ledger: o comando como `comandoNoLedger` o grava, serializado como JSON. As outras fronteiras têm prova própria. */
function projecaoDoLedger(r: ResultadoDeComando): Record<string, unknown> {
  return JSON.parse(JSON.stringify(comandoNoLedger(r))) as Record<string, unknown>;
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

test('RM080-F2-CAUSA 8: prazo-sandbox leva a causa pública timeout sem inferência textual', () => {
  for (const rota of [undefined, 'mcp-verify', 'ship', 'claims-conferir'] as const) {
    const resultado = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada', { rota });
    assert.equal(resultado.causa, 'timeout', rota ?? 'sem rota');
    assert.equal(projecaoDoLedger(resultado).causa, 'timeout', rota ?? 'sem rota');
    assert.equal('causaDoSandbox' in resultado, false, rota ?? 'sem rota');
  }
});

test('RM080-F2-VEREDITO 10: prazo-sandbox preserva a matriz das rotas confinadas', () => {
  for (const rota of ['mcp-verify', 'ship'] as const) {
    const resultado = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada', { rota });
    assert.equal(resultado.causa, 'timeout', rota);
    const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
    assert.deepEqual(julgamento.motivos, ['verify.failed'], rota);
    assert.deepEqual(julgamento.estouros, [], rota);
    const claim = verificarClaim(claimDaRota, process.cwd(), () => ({ ...resultado, executado: true }));
    assert.equal(claim.motivo, 'claims.failed', rota);
    assert.equal(projecaoDoLedger(claim.execucoes[0]).causa, 'timeout', rota);
    const agile = testDasLanes([{ lane: 'fixture', resultado }]);
    assert.equal(agile.causa, 'timeout', rota);
    assert.deepEqual(julgarResultadoDoVerify({ claims: [], comandos: [agile], baseline: null }).motivos, ['verify.failed'], rota);
  }

  const timeout = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada', { rota: 'claims-conferir' });
  assert.equal(timeout.causa, 'timeout');
  assert.equal(efeitoDecisorioDoResultado(timeout), 'prazo', 'claims conferir e prova local');
  const claim = verificarClaim(claimDaRota, process.cwd(), () => ({ ...timeout, executado: true }));
  assert.equal(claim.motivo, 'verify.timeout');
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

test('RM080-F2-VEREDITO 11: saida-normal mantém falha comum e dívida da baseline', () => {
  const resultado = resultadoDoProcesso('build', 'fixture', {
    ok: false, code: 1, stdout: '', stderr: 'timeout do sandbox ETIMEDOUT', signal: null,
  }, true, 1, 5_000);
  assert.equal(resultado.causa, 'exit');
  assert.equal(resultado.executado, true);
  assert.equal(vereditoDaBaseline(resultado), 'ja-falhava');
  assert.deepEqual(julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null }).motivos, ['verify.failed']);
});

test('RM080-F2-VEREDITO 12: infraestrutura mantém o julgamento da saída sem marca', () => {
  const resultado = resultadoDoProcesso('build', 'fixture', {
    ok: false, code: -1, stdout: '', stderr: '', signal: null, error: 'falha interna', falhaDeInfraestrutura: true,
  }, false, 1, 5_000);
  const semMarca = { ...resultado, causa: 'exit' as const };
  assert.equal(resultado.causa, 'infraestrutura');
  assert.equal(resultado.code, -1);
  assert.equal(vereditoDaBaseline(resultado), vereditoDaBaseline(semMarca));
  const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
  assert.deepEqual(julgamento.motivos, julgarResultadoDoVerify({ claims: [], comandos: [semMarca], baseline: null }).motivos);
  assert.deepEqual(julgamento.motivos, ['verify.failed']);
  assert.deepEqual(julgamento.estouros, []);
});

const claimDaRota: Claim = {
  id: 'C1', thread: 'ork-rm080f2causa', fase: 'GO', arquivo: 'core/src/verify.ts',
  alegacao: 'fixture de rota', negativa: false, verificar: ['fixture'],
  criadoEm: '2026-12-09T00:00:00.000Z', estado: 'pendente',
};

test('RM080-F2-ROTAS 1: executor direto conserva a causa do processo sem ler o texto', () => {
  const resultado = executar('direto', 'fixture', process.cwd(), 10_000, undefined, undefined,
    { caminho: '/bin/bash', versao: '5.3.0' }, {
      existe: () => false,
      executar: () => ({ ok: false, code: -1, stdout: 'timeout do sandbox', stderr: 'ETIMEDOUT', signal: 'SIGKILL' }),
    });
  assert.equal(resultado.causa, 'sinal');
  const claim = verificarClaim(claimDaRota, process.cwd(), () => ({ ...resultado, executado: true }));
  assert.equal(claim.execucoes[0].causa, 'sinal');
  assert.equal(comandoNoLedger(claim.execucoes[0]).causa, 'sinal');
});

test('RM080-F2-ROTAS 2: sandbox conserva a causa na claim e no ledger', () => {
  const resultado = resultadoDoSandbox('limite-saida', 'limite de saída excedido');
  const claim = verificarClaim(claimDaRota, process.cwd(), () => ({ ...resultado, executado: true }));
  assert.equal(claim.verificado, false);
  assert.equal(claim.execucoes[0].causa, 'limite-saida');
  assert.equal(comandoNoLedger(claim.execucoes[0]).causa, 'limite-saida');
});

test('RM080-F2-ROTAS 3: Agile com lanes conserva a causa de cada lane', () => {
  const lane = (causa: ResultadoDeComando['causa'], code: number, ok = false): ResultadoDeComando => ({
    nome: 'test', comando: `lane-${causa}`, ok, code, resumo: '', causa, executado: true, duracaoMs: 1, prazoMs: 5_000,
  });
  const agregado = testDasLanes([
    { lane: 'a', resultado: lane('exit', 0, true) },
    { lane: 'b', resultado: lane('sinal', 143) },
    { lane: 'c', resultado: lane('limite-saida', -1) },
  ]);
  assert.deepEqual(agregado.lanes?.map((l) => l.causa), ['exit', 'sinal', 'limite-saida']);
  assert.equal(agregado.causa, 'limite-saida');
  const noLedger = comandoNoLedger(agregado) as { causa?: string; lanes?: Array<{ causa?: string }> };
  assert.equal(noLedger.causa, 'limite-saida');
  assert.deepEqual(noLedger.lanes?.map((l) => l.causa), ['exit', 'sinal', 'limite-saida']);
  assert.deepEqual(julgarResultadoDoVerify({ claims: [], comandos: [agregado], baseline: null }).motivos, ['verify.failed']);
});

test('RM080-F2-ROTAS 4: reteste decide pela causa estruturada do novo processo', () => {
  const caido: ResultadoDeComando = {
    nome: 'test', comando: 'fixture', ok: false, code: 1, resumo: '', causa: 'exit', executado: true,
    falhasDeTeste: [{ nome: 'caso de relogio', relogio: true }],
  };
  const reteste = (causa: ResultadoDeComando['causa'], code: number): ResultadoDeComando => ({
    nome: 'test', comando: 'fixture filtrado', ok: false, code, resumo: 'timeout do sandbox', causa, executado: true,
  });
  const porPrazo = resultadoComSteal(caido, 99, new Set(), () => reteste('timeout', -1));
  assert.equal(porPrazo.causa, 'exit');
  assert.equal(porPrazo.retesteDeRelogio?.estado, 'sem-veredito');
  const porSinal = resultadoComSteal(caido, 99, new Set(), () => reteste('sinal', 143));
  assert.equal(porSinal.causa, 'exit');
  assert.equal(porSinal.retesteDeRelogio?.estado, 'reprovou');
});

test('RM080-F2-ROTAS 5: auxiliar paralelo sem resultado recebe infraestrutura e fica sem veredito', () => {
  const processo = (extra: Record<string, unknown>) => ({
    nome: 'test', ok: false, code: -1, signal: null, error: 'auxiliar saiu 1', stdout: '', stderr: '',
    duracaoMs: 0, comGrupo: true, semResultado: true, ...extra,
  });
  const semResultado = resultadoDoAuxiliarParalelo('test', 'fixture', processo({}), 5_000);
  assert.equal(semResultado.causa, 'infraestrutura');
  assert.equal(semResultado.executado, false);
  assert.equal(vereditoDaBaseline(semResultado), 'sem-veredito');
  const antes = { ...semResultado, causa: 'exit' as const };
  assert.deepEqual(julgarResultadoDoVerify({ claims: [], comandos: [semResultado], baseline: null }).motivos,
    julgarResultadoDoVerify({ claims: [], comandos: [antes], baseline: null }).motivos);
  const morto = resultadoDoAuxiliarParalelo('test', 'fixture', processo({ signal: 'SIGKILL' }), 5_000);
  assert.equal(morto.causa, 'infraestrutura');
  assert.equal(morto.executado, false);
  const porPrazo = resultadoDoAuxiliarParalelo('test', 'fixture', processo({ comGrupo: false, error: 'ETIMEDOUT' }), 5_000);
  assert.equal(porPrazo.causa, 'timeout');
  const ausente = resultadoDoAuxiliarParalelo('test', 'fixture', processo({ error: 'ENOENT' }), 5_000);
  assert.equal(ausente.causa, 'nao-encontrado');
  const comResultado = resultadoDoAuxiliarParalelo('test', 'fixture', processo({ semResultado: false, code: 1, error: undefined }), 5_000);
  assert.equal(comResultado.causa, 'exit');
  assert.equal(comResultado.executado, true);
});

const ERRO_BRUTO = 'erro-bruto-do-processo-rm080';
const causasApresentadas = (): ResultadoDeComando[] => ([
  ['exit', 1], ['sinal', 143], ['timeout', -1], ['limite-saida', -1], ['infraestrutura', -1], ['nao-encontrado', 127],
] as const).map(([causa, code]) => ({
  nome: causa, comando: `fixture-${causa}`, ok: false, code, resumo: ERRO_BRUTO, trecho: ERRO_BRUTO, causa,
  executado: true, prazoMs: 5_000, duracaoMs: 5_000,
}));
const textoDaBaseline = () => linhasDaBaseline({
  commit: 'a'.repeat(40), gravadaEm: '2026-12-09T00:00:00.000Z', comandos: causasApresentadas(),
}, 'ork-rm080f2causa').join('\n');

test('RM080-F2-APRESENTACAO 1: pt-BR descreve cada causa pelo catálogo', () => {
  const texto = comLocale('pt-BR', textoDaBaseline);
  for (const esperado of [/ja falhava \(codigo 1\)/, /MORTO POR SINAL \(codigo 143\)/, /ESTOUROU O PRAZO/,
    /LIMITE DE SAIDA EXCEDIDO \(codigo -1\)/, /FALHA DE INFRAESTRUTURA DO ORK \(codigo -1\)/,
    /NAO EXECUTOU \(comando nao encontrado, codigo 127\)/]) assert.match(texto, esperado);
  assert.doesNotMatch(texto, new RegExp(ERRO_BRUTO));
});

test('RM080-F2-APRESENTACAO 2: inglês descreve cada causa pelo catálogo', () => {
  const texto = comLocale('en', textoDaBaseline);
  for (const esperado of [/already failing \(exit 1\)/, /KILLED BY SIGNAL \(exit 143\)/, /TIMED OUT/,
    /OUTPUT LIMIT EXCEEDED \(exit -1\)/, /ORK INFRASTRUCTURE FAILURE \(exit -1\)/,
    /DID NOT RUN \(command not found, exit 127\)/]) assert.match(texto, esperado);
  assert.doesNotMatch(texto, /LIMITE DE SAIDA|FALHA DE INFRAESTRUTURA/);
});

test('RM080-F2-APRESENTACAO 3: JSON conserva o código tipado e não usa o erro bruto como causa', () => {
  for (const locale of ['pt-BR', 'en'] as const) {
    const gravados = comLocale(locale, () => causasApresentadas().map((c) =>
      JSON.parse(JSON.stringify(comandoNoLedger(c))) as { causa?: string }));
    assert.deepEqual(gravados.map((g) => g.causa),
      ['exit', 'sinal', 'timeout', 'limite-saida', 'infraestrutura', 'nao-encontrado'], locale);
  }
  const doSandbox = resultadoDoSandbox('limite-saida', ERRO_BRUTO);
  assert.equal(doSandbox.causa, 'limite-saida');
  assert.match(doSandbox.stderr, new RegExp(ERRO_BRUTO));
  assert.equal(comandoNoLedger(doSandbox).causa, 'limite-saida');
});

test('RM080-F2-DOCS 1: guia, changelog e indice documentam a causa tipada da F2', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const ler = (relativo: string) => fs.readFileSync(path.join(raiz, relativo), 'utf8');
  const pagina = ler('docs/roadmap/RM-080-saida-completa-e-causa-tipada-no-verify.md');
  const guia = ler('docs/guias/verificacao.md');
  const changelog = ler('CHANGELOG.md');
  const indice = ler('docs/roadmap/README.md');
  assert.match(pagina, /### F2, causa tipada/);
  for (const codigo of ['exit', 'nao-encontrado', 'sinal', 'timeout', 'limite-saida', 'infraestrutura'])
    assert.match(pagina, new RegExp('\\| `' + codigo + '` \\|'), codigo);
  assert.match(pagina, /ENOENT e 127 continuam em `nao-encontrado`/);
  assert.match(pagina, /`ork claims conferir` mantém `verify\.timeout`/);
  assert.match(guia, /\| `causa` \| `exit`, `timeout`, `nao-encontrado`, `sinal`, `limite-saida` ou `infraestrutura` \(RM-080 F2\) \|/);
  assert.match(guia, /`infraestrutura` é a falha do ork, do executor ou do supervisor depois de iniciada a rota, e não\s+absorve comando ausente/);
  const inicioVersao0625 = changelog.indexOf('## [0.6.25] - 2026-12-09');
  const versao0625 = changelog.slice(inicioVersao0625, changelog.indexOf('\n## [', inicioVersao0625 + 1));
  assert.match(versao0625, /Causa tipada no verify \(RM-080 F2, alvo 0\.6\.25\)/);
  const linha = indice.split('\n').find((l) => l.startsWith('| [RM-080](RM-080-saida-completa-e-causa-tipada-no-verify.md) |'));
  assert.ok(linha, 'linha da RM-080 no indice');
  const atualizadoEm = /^atualizado_em: (\d{4}-\d{2}-\d{2})T/m.exec(pagina);
  assert.ok(atualizadoEm, 'atualizado_em da pagina');
  const data = atualizadoEm![1];
  assert.ok(data >= '2026-12-09', `atualizado_em ${data} a partir de 2026-12-09`);
  assert.ok(linha!.endsWith(`| ${data} |`), `a linha do indice termina com a data ${data}`);
});

test('RM080-F2-FIX 1: falha do supervisor leva a causa pública infraestrutura', () => {
  for (const rota of [undefined, 'mcp-verify', 'ship', 'claims-conferir'] as const) {
    const resultado = resultadoDoSandbox('infraestrutura', 'sandbox indisponível: falha sintética', { rota });
    assert.equal(resultado.causa, 'infraestrutura', rota ?? 'sem rota');
    assert.equal(resultado.ok, false);
    assert.equal(resultado.code, -1);
    assert.match(resultado.stderr, /sandbox indisponível: falha sintética/);
    assert.equal(projecaoDoLedger(resultado).causa, 'infraestrutura', rota ?? 'sem rota');
    assert.equal('efeitoDaRota' in resultado, false, rota ?? 'sem rota');
  }
});

/**
 * O supervisor real, sem injeção: o binário do executor é um roteiro desta prova. Vazio, o lançamento falha com erro de
 * formato; com `sleep`, o prazo do supervisor vence. As duas versões do supervisor (com e sem a rodada da F1) rodam.
 */
function resultadoDoSupervisorReal(binario: 'vazio' | 'lento', comRodada: boolean): ResultadoSandbox {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f2-real-'));
  const worktree = path.join(raiz, 'wt');
  fs.mkdirSync(worktree);
  fs.mkdirSync(path.join(raiz, '.orkastery'));
  const bin = path.join(raiz, 'executor-fixture');
  fs.writeFileSync(bin, binario === 'vazio' ? '' : '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 });
  const executor = criarExecutorSandbox({
    worktree, binarioSandbox: bin, shellDoVerify: { caminho: '/bin/bash', versao: '5.3.0' }, timeoutMs: 100,
    ...(comRodada ? { rodada: criarRodadaDeSaida(raiz, 'ork-rm080f2causa', 'real', () => 'e1') } : {}),
  });
  // A24 do CHECK 2: a falha de `executar` aparece como ela mesma, e a limpeza do isolamento é provada pelo `fechar`, que
  // recusa consumidor sem encerramento comprovado.
  let resultado: ResultadoSandbox | undefined;
  let erro: unknown;
  try { resultado = executor.executar('sandbox', 'fixture', worktree) as ResultadoSandbox; } catch (e) { erro = e; }
  try {
    assert.equal(erro, undefined, `executar caiu: ${String(erro)}`);
    assert.doesNotThrow(() => executor.fechar(), 'limpeza comprovada do supervisor real');
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
  assert.doesNotMatch(resultado!.stderr, /não encerrou no prazo/, 'nenhum descendente ficou para trás');
  return resultado!;
}

test('RM080-F2-FIX 2: supervisor real dá infraestrutura à falha de lançamento e timeout ao prazo', () => {
  for (const comRodada of [false, true]) {
    const rotulo = comRodada ? 'com rodada' : 'sem rodada';
    const lancamento = resultadoDoSupervisorReal('vazio', comRodada);
    assert.equal(lancamento.ok, false, rotulo);
    assert.equal(lancamento.code, -1, rotulo);
    assert.match(lancamento.stderr, /sandbox indisponível:/, rotulo);
    assert.equal(lancamento.causa, 'infraestrutura', rotulo);
    assert.equal(projecaoDoLedger(lancamento).causa, 'infraestrutura', rotulo);
    const prazo = resultadoDoSupervisorReal('lento', comRodada);
    assert.equal(prazo.ok, false, rotulo);
    assert.equal(prazo.code, -1, rotulo);
    assert.match(prazo.stderr, /timeout do sandbox/, rotulo);
    assert.equal(prazo.causa, 'timeout', rotulo);
    assert.equal(projecaoDoLedger(prazo).causa, 'timeout', rotulo);
  }
});

test('RM080-F2-FIX 3: infraestrutura do sandbox mantém o julgamento em todas as rotas', () => {
  for (const rota of ['mcp-verify', 'ship', 'claims-conferir'] as const) {
    const resultado = resultadoDoSandbox('infraestrutura', 'sandbox indisponível: falha sintética', { rota });
    const semMarca: ResultadoDeComando = { ...resultado };
    delete semMarca.causa;
    const julgar = (r: ResultadoDeComando) => julgarResultadoDoVerify({ claims: [], comandos: [r], baseline: null });
    assert.deepEqual(julgar(resultado).motivos, julgar(semMarca).motivos, rota);
    assert.deepEqual(julgar(resultado).motivos, ['verify.failed'], rota);
    assert.equal(vereditoDaBaseline(resultado), vereditoDaBaseline(semMarca), rota);
    const claim = verificarClaim(claimDaRota, process.cwd(), () => ({ ...resultado, executado: true }));
    assert.equal(claim.motivo, 'claims.failed', rota);
  }
});

/** Prazo do sandbox como cada rota o produz: causa pública `timeout` e o contexto interno da rota. */
function prazoConfinadoDaRota(rota: 'mcp-verify' | 'ship'): { executor: ExecutorVerify; amostra: ResultadoSandbox } {
  const amostra = resultadoDoSandbox('timeout', 'diagnostico sem frase reservada', { rota });
  assert.equal(amostra.efeitoDaRota, 'falha-comum', 'a fixture leva o contexto interno da rota');
  return { amostra, executor: (nome, comando) => ({ ...amostra, nome, comando }) };
}

/** Toda ocorrência de `causa` no JSON, e a garantia de que o contexto interno não está em parte alguma. */
function semContextoDaRota(rotulo: string, publico: unknown): string[] {
  const json = JSON.stringify(publico);
  assert.equal(json.includes('efeitoDaRota'), false, `${rotulo}: efeitoDaRota vazou`);
  assert.equal(json.includes('falha-comum'), false, `${rotulo}: o efeito da rota vazou`);
  return [...json.matchAll(/"causa":"([a-z-]+)"/g)].map((m) => m[1]);
}

test('RM080-F2-FIX 4: o contexto da rota nunca vai ao ledger nem à projeção do verify', () => {
  const { amostra } = prazoConfinadoDaRota('mcp-verify');
  const agregado = testDasLanes([{ lane: 'fixture', resultado: amostra }]);
  assert.equal(agregado.efeitoDaRota, 'falha-comum');
  assert.deepEqual(semContextoDaRota('ledger comando', comandoNoLedger(amostra)), ['timeout']);
  // O agregado leva a causa dele e a da lane.
  assert.deepEqual(semContextoDaRota('ledger agregado', comandoNoLedger(agregado)), ['timeout', 'timeout']);
  const execucao = { ...amostra, nome: 'claim', executado: true };
  const bruto = {
    thread: 'ork-rm080f2causa', commit: 'a'.repeat(40), cwd: '/fixture', comparacoes: [], motivos: ['verify.failed'],
    ok: false, parcial: false, duracaoMs: 1, agile: null,
    claims: [{ claim: claimDaRota, verificado: false, motivo: 'claims.failed', detalhe: 'fixture', execucoes: [execucao] }],
    comandos: [amostra, agregado],
    baseline: { commit: 'b'.repeat(40), gravadaEm: '2026-12-09T00:00:00.000Z', comandos: [amostra] },
    regressoes: [amostra], preExistentes: [amostra], falhasSemBaseline: [amostra], estouros: [amostra],
    preparo: { resultado: amostra, identidade: 'i', identidadeFinal: 'i', produtoAlterado: false },
  } as unknown as ResultadoVerify;
  const publico = resultadoVerifyRedigido(bruto);
  // Nove cópias do comando nas listas do verify, mais a lane do agregado.
  assert.deepEqual(semContextoDaRota('resultadoVerifyRedigido', publico), Array(10).fill('timeout'));
  // A decisão continua no resultado executável, que a projeção nunca muta.
  assert.equal(bruto.comandos[0].efeitoDaRota, 'falha-comum');
  assert.equal(bruto.claims[0].execucoes[0].efeitoDaRota, 'falha-comum');
});

test('RM080-F2-FIX 5: resposta do supervisor com falha sem causa, ou causa sem falha, nunca vira resultado', () => {
  for (const [failure, cause] of [['sandbox indisponível: falha sintética', null], [null, 'timeout']] as const) {
    const rotulo = `failure=${String(failure)} cause=${String(cause)}`;
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f2-contrato-'));
    let isolamento = '';
    const executor = criarExecutorSandbox({
      worktree, binarioSandbox: '/usr/bin/true', shellDoVerify: { caminho: '/bin/bash', versao: '5.3.0' },
      ...opcoesDaRota('mcp-verify'),
      executarSupervisor: (entrada) => {
        isolamento = path.dirname(path.dirname(entrada.env.HOME));
        return { status: 0, stderr: '', stdout: JSON.stringify({
          code: -1, stdout: '', stderr: '', failure, cause, cleanupComplete: true }) };
      },
    });
    try {
      let resultado: ResultadoSandbox | undefined;
      assert.throws(() => { resultado = executor.executar('sandbox', 'fixture', worktree) as ResultadoSandbox; },
        /cleanup incompleto/, rotulo);
      assert.equal(resultado, undefined, rotulo);
      assert.throws(() => executor.executar('sandbox', 'fixture', worktree), /cleanup incompleto/, rotulo);
    } finally {
      try { executor.fechar(); } catch { /* falha fechada preserva o isolamento; a fixture o remove abaixo */ }
      fs.rmSync(worktree, { recursive: true, force: true });
      if (path.basename(isolamento).startsWith('ork-verify-config-')) fs.rmSync(isolamento, { recursive: true, force: true });
    }
  }
});

function projetoDaRota(nome: string) {
  const p = projetoTemporario('rm080-f2-' + nome, true);
  const thread = novaThread(p.carregado, { nome, modo: 'auto', criarWorktree: true }).thread;
  commitar(thread.worktree!, 'produto.md', 'produto\n', 'produto');
  adicionarClaim(p.dir, thread.id, { arquivo: 'produto.md', alegacao: 'fixture de rota', verificar: ['true'] });
  return { p, thread };
}

test('RM080-F2-FIX 6: o estado terminal do MCP verify assíncrono não leva o contexto da rota', (t) => {
  const { executor } = prazoConfinadoDaRota('mcp-verify');
  const original = verifyModulo.verificar;
  const brutos: ResultadoVerify[] = [];
  t.mock.method(verifyModulo, 'verificar', ((carregado, threadId, opcoes) => {
    const r = original(carregado, threadId, { ...opcoes, executor });
    brutos.push(r);
    return r;
  }) as typeof verifyModulo.verificar);
  const { p, thread } = projetoDaRota('mcp-async');
  try {
    const credencial = 'credencial-rm080-worker';
    const vivo = { credencialDoWorker: () => credencial,
      lancar: () => ({ processo: { pid: process.pid, inicio: null }, liberar: () => undefined, cancelar: () => undefined }),
      processoVivo: () => true };
    const rodada = iniciarVerifyMcp(p.dir, thread.id, { host: 'codex', despacho: null }, vivo);
    const terminal = executarVerifyMcpWorker(p.dir, thread.id, rodada.rodadaId, credencial);
    assert.equal(terminal.estado, 'concluido', JSON.stringify(terminal.falha));
    assert.equal(brutos.length, 1);
    assert.ok(JSON.stringify(brutos[0]).includes('"efeitoDaRota":"falha-comum"'), 'o resultado executável tem o contexto');
    const consultado = consultarVerifyMcp(p.dir, thread.id, rodada.rodadaId, vivo);
    const emDisco = fs.readFileSync(path.join(dirThread(p.dir, thread.id), 'verify-mcp', `${rodada.rodadaId}.json`), 'utf8');
    for (const [rotulo, publico] of [['worker', terminal], ['consulta', consultado], ['disco', JSON.parse(emDisco)]] as const) {
      const causas = semContextoDaRota(`MCP ${rotulo}`, publico);
      assert.ok(causas.length > 0 && causas.every((c) => c === 'timeout'), `${rotulo}: ${causas.join(',')}`);
    }
  } finally { p.limpar(); }
});

test('RM080-F2-FIX 7: a verificação anexada ao SHIP não leva o contexto da rota', (t) => {
  const { executor } = prazoConfinadoDaRota('ship');
  const original = verifyModulo.verificar;
  const brutos: ResultadoVerify[] = [];
  t.mock.method(verifyModulo, 'verificar', ((carregado, threadId, opcoes) => {
    const r = original(carregado, threadId, opcoes);
    brutos.push(r);
    return r;
  }) as typeof verifyModulo.verificar);
  const { p, thread } = projetoDaRota('ship');
  try {
    const r = ship(p.carregado, thread.id, { para: 'main', dryRun: true, executorVerify: executor });
    assert.ok(r.verificacao, 'o SHIP anexou a verificação');
    assert.equal(r.verificacao!.ok, false);
    assert.equal(brutos.length, 1);
    assert.ok(JSON.stringify(brutos[0]).includes('"efeitoDaRota":"falha-comum"'), 'o resultado executável tem o contexto');
    const causas = semContextoDaRota('SHIP', r.verificacao);
    assert.ok(causas.length > 0 && causas.every((c) => c === 'timeout'), causas.join(','));
    assert.deepEqual(semContextoDaRota('SHIP inteiro', JSON.parse(JSON.stringify(r))), causas);
  } finally { p.limpar(); }
});
