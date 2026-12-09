import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  criarRodadaDeSaida,
  executarNaRodada,
  lerCaudaDaSaida,
  percorrerLinhasDaSaida,
} from '../src/executor-do-verify';
import { MAX_BUFFER_EXEC_LEGADO } from '../src/util';
import {
  executar,
  julgarResultadoDoVerify,
  rodadaDaBaseline,
  rodadaDoVerify,
  verificar,
} from '../src/verify';
import type { Claim, Manifesto, ResultadoDeComando } from '../src/types';
import { rodarEmParalelo } from '../src/check-paralelo';
import { executarComandosDoReverify } from '../src/fix';
import { criarProjecaoReplayCi, executorReplayDaRodada, reexecutarProjecaoReplayCi } from '../src/ci-recibo-basico';
import { rodarBundle, type BundleCi } from '../src/ci';
import type { ManifestoCarregado } from '../src/manifest';
import { criarExecutorSandbox } from '../src/verify-sandbox';
import { opcoesDoSandboxMcpVerify } from '../src/mcp-verify';
import { opcoesDaRodadaMcpShip } from '../src/mcp-ship';
import { opcoesDoVerifyDoShip } from '../src/ship';
import { opcoesDoSandboxClaimsConferir } from '../src/claims-conferir';
import { executorDaProvaLocal } from '../src/claims';
import { executorDoAuditrun } from '../src/auditrun';
import { novaThread } from '../src/thread';
import { projetoTemporario } from './apoio';

function projeto(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f1-'));
  fs.mkdirSync(path.join(dir, '.orkastery'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('RM080-F1-CONTRATO 1: referência e modos ficam privados', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'execucao');
  const execucao = rodada.reservar();
  fs.writeSync(execucao.stdoutFd, 'inicio\nfim\n');
  fs.writeSync(execucao.stderrFd, 'erro\n');
  execucao.concluir();
  assert.deepEqual(execucao.saida, { referencia: 'thread/rodada/execucao' });
  assert.equal(fs.statSync(path.dirname(execucao.stdout)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(execucao.stdout).mode & 0o777, 0o600);
  assert.equal(fs.statSync(execucao.stderr).mode & 0o777, 0o600);
  assert.equal(lerCaudaDaSaida(rodada, execucao.saida.referencia, 'stdout', 4), 'fim\n');
});

test('RM080-F1-CONTRATO 2: os dois fluxos completos não mudam o veredito por volume', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'volume');
  const tamanho = MAX_BUFFER_EXEC_LEGADO + 4096;
  const roteiro = `const n=Number(process.argv[1]); process.stdout.write('ABERTURA\\n'); ` +
    `for(let i=0;i<n;i+=65536)process.stdout.write('x'.repeat(Math.min(65536,n-i))); ` +
    `process.stdout.write('\\nFECHO\\n'); process.stderr.write('ERRO-ABERTURA\\nERRO-FECHO\\n')`;
  const resultado = executarNaRodada(rodada, process.execPath, ['-e', roteiro, String(tamanho)]);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.code, 0);
  const dir = path.join(rodada.raiz, ...resultado.saida.referencia.split('/'));
  assert.ok(fs.statSync(path.join(dir, 'stdout.log')).size > MAX_BUFFER_EXEC_LEGADO);
  const fd = fs.openSync(path.join(dir, 'stdout.log'), 'r');
  const inicio = Buffer.alloc(8);
  try { fs.readSync(fd, inicio, 0, inicio.length, 0); } finally { fs.closeSync(fd); }
  assert.equal(inicio.toString('utf8'), 'ABERTURA');
  assert.match(lerCaudaDaSaida(rodada, resultado.saida.referencia, 'stdout'), /FECHO/);
  assert.match(lerCaudaDaSaida(rodada, resultado.saida.referencia, 'stderr'), /ERRO-ABERTURA[\s\S]*ERRO-FECHO/);
  const vermelho = criarRodadaDeSaida(raiz, 'thread', 'vermelha', () => 'falha');
  const falha = executarNaRodada(vermelho, process.execPath, ['-e', 'process.exit(7)']);
  assert.equal(falha.ok, false);
  assert.equal(falha.code, 7);
});

test('RM080-F1-CONTRATO 3: leitura incremental encontra linhas fora da cauda', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'linhas');
  const execucao = rodada.reservar();
  fs.writeSync(execucao.stdoutFd, `not ok 1 - falha inicial\n${'x'.repeat(256 * 1024)}\nfim\n`);
  execucao.concluir();
  const linhas: string[] = [];
  percorrerLinhasDaSaida(rodada, execucao.saida.referencia, (linha) => linhas.push(linha));
  assert.equal(linhas[0], 'not ok 1 - falha inicial');
  assert.equal(linhas.at(-1), 'fim');
});

test('RM080-F1-MUTANTES 1: catálogo declara o mutante inicial', () => {
  const catalogo = JSON.parse(fs.readFileSync(path.join(__dirname, '../../test/mutantes/rm080-f1.json'), 'utf8')) as {
    contrato: string; mutantes: Array<{ id: string }>;
  };
  assert.equal(catalogo.contrato, 'ork.mutantes/v1');
  assert.deepEqual(catalogo.mutantes.map((m) => m.id),
    ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12', 'M13', 'M14', 'M15', 'M16', 'M17', 'M18', 'M19',
      'M20', 'M21']);
});

function comandoNode(arquivo: string): string {
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(arquivo)}`;
}

function executarRota(t: TestContext, nome: string, corpo = "process.stdout.write('rota-ok\\n')"): {
  resultado: ResultadoDeComando; rodada: ReturnType<typeof criarRodadaDeSaida>;
} {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'rota.cjs');
  fs.writeFileSync(roteiro, corpo);
  let id = 0;
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rotas', () => `e${++id}`);
  return { resultado: executar(nome, comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, rodada), rodada };
}

for (const [rotulo, nome] of [
  ['Classic', 'build'],
  ['preparo', 'preparo'],
  ['claims', 'C1.1'],
] as const) {
  test(`RM080-F1-ROTA: ${rotulo}`, (t) => {
    const { resultado } = executarRota(t, nome);
    assert.equal(resultado.ok, true);
    assert.match(resultado.saida?.referencia ?? '', /^thread\/rotas\/e1$/);
    assert.equal(resultado.resumo, 'rota-ok');
  });
}

test('RM080-F1-ROTA: baseline', (t) => {
  const raiz = projeto(t);
  const recebida = criarRodadaDeSaida(raiz, 'thread', 'baseline', () => 'e1');
  assert.equal(rodadaDaBaseline(raiz, 'thread', recebida), recebida);
  const roteiro = path.join(raiz, 'baseline.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('baseline-ok\\n')");
  const resultado = executar('baseline', comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, recebida);
  assert.match(resultado.saida?.referencia ?? '', /^thread\/baseline\/e1$/);
});

test('RM080-F1-ROTA: reteste Agile', (t) => {
  const raiz = projeto(t);
  let id = 0;
  const recebida = criarRodadaDeSaida(raiz, 'thread', 'reteste', () => `e${++id}`);
  const roteiro = path.join(raiz, 'reteste.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('reteste-ok\\n')");
  const primeiro = executar('test', comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, recebida);
  const segundo = executar('test:reteste', comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, recebida);
  assert.notEqual(primeiro.saida?.referencia, segundo.saida?.referencia);
  assert.ok([primeiro, segundo].every((r) => r.saida?.referencia.startsWith('thread/reteste/')));
});

test('RM080-F1-ROTA: claims com relatorio', (t) => {
  const { resultado } = executarRota(t, 'C2.1', "process.stderr.write('relatorio-ok\\n')");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.resumo, 'relatorio-ok');
});

test('RM080-F1-ROTA: Agile', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'agile.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('agile-inicio\\nagile-fim\\n');process.stderr.write('agile-erro\\n')");
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'agile', () => 'e1');
  const [resultado] = rodarEmParalelo([
    { nome: 'test:agile', comando: comandoNode(roteiro), cwd: raiz, prazoMs: 120_000 },
  ], process.env, { rodada });
  assert.equal(resultado.ok, true);
  assert.deepEqual(resultado.saida, { referencia: 'thread/agile/e1' });
  assert.match(resultado.stdout, /agile-inicio[\s\S]*agile-fim/);
  assert.equal(resultado.stderr, 'agile-erro\n');
  const linhas: string[] = [];
  percorrerLinhasDaSaida(rodada, resultado.saida!.referencia, (linha) => linhas.push(linha));
  assert.deepEqual(linhas, ['agile-inicio', 'agile-fim', 'agile-erro']);
});

/** Janela sintética estável para acionar o reteste protegido sem depender da máquina. */
function procStatComSteal(pct: number): () => string {
  let n = 0;
  return () => {
    n++;
    return `cpu  1000 0 500 ${2_000_000 + n * (100 - pct)} 0 0 0 ${n * pct} 0 0\n`;
  };
}

test('RM080-F1-ROTA: Agile pelo verificar conserva saída do grupo e do reteste', () => {
  const p = projetoTemporario('rm080-f1-agile-real');
  try {
    const relatorio = path.join(p.dir, 'reports', 'grupo.xml');
    const roteiro = path.join(p.dir, 'grupo.cjs');
    const roteiroDoScan = path.join(p.dir, 'scan.cjs');
    fs.mkdirSync(path.dirname(relatorio), { recursive: true });
    fs.writeFileSync(roteiro, `const fs=require('node:fs');
const relatorio=process.argv[2], parcial=process.argv.length>3;
fs.writeFileSync(relatorio, '<testsuite><testcase classname="runner" name="mede tempo">' +
  (parcial ? '' : '<failure/>') + '</testcase></testsuite>');
let n=${MAX_BUFFER_EXEC_LEGADO + 4096};
while(n>0){const bloco='x'.repeat(Math.min(65536,n));process.stdout.write(bloco);n-=bloco.length}
process.stdout.write('\\nFIM-GRUPO\\n');
if(!parcial)process.exitCode=1;
`);
    fs.writeFileSync(roteiroDoScan, "process.stdout.write('scan-ok\\n')");
    const comando = `${comandoNode(roteiro)} ${JSON.stringify(relatorio)}`;
    p.carregado.manifesto.verify = { build: 'true', test: 'true', preparo: 'true', security_scan: comandoNode(roteiroDoScan) };
    p.carregado.manifesto.check = { mode: 'agile', agile: {
      produto: ['README.md'],
      test: { grupo: comando },
      junit: { grupo: 'reports/grupo.xml' },
      filtro: { grupo: `${comando} {testes}` },
      relogio: { grupo: { nome: ['tempo$'] } },
    } };
    const thread = novaThread(p.carregado, { nome: 'grupo real', modo: 'auto' }).thread.id;
    const resultado = verificar(p.carregado, thread, {
      lerProcStat: procStatComSteal(75),
      medicaoCpuAgendador: { carga1: 0, stealPct: 75 },
    });
    const grupo = resultado.comandos.find((c) => c.nome === 'test')!;
    const lane = grupo.lanes?.find((l) => l.lane === 'grupo')!;
    const scan = resultado.comandos.find((c) => c.nome === 'security_scan')!;
    assert.equal(scan.code, 0);
    assert.match(scan.saida?.referencia ?? '', new RegExp(`^${thread}/`));
    assert.equal(lane.code, 1, 'o volume não muda o código da primeira passagem');
    assert.match(lane.saida?.referencia ?? '', new RegExp(`^${thread}/`));
    assert.deepEqual(lane.retesteDeRelogio?.testes, ['runner :: mede tempo']);
    assert.equal(lane.retesteDeRelogio?.estado, 'passou');
    assert.equal(lane.retesteDeRelogio?.code, 0, 'o volume não muda o código do reteste');
    assert.match(lane.retesteDeRelogio?.saida?.referencia ?? '', new RegExp(`^${thread}/`));
    assert.notEqual(lane.saida?.referencia, lane.retesteDeRelogio?.saida?.referencia);
    const stdout = (referencia: string): string => path.join(p.dir, '.orkastery', 'private', 'verify-saidas',
      ...referencia.split('/'), 'stdout.log');
    assert.ok(fs.statSync(stdout(lane.saida!.referencia)).size > MAX_BUFFER_EXEC_LEGADO);
    assert.ok(fs.statSync(stdout(lane.retesteDeRelogio!.saida!.referencia)).size > MAX_BUFFER_EXEC_LEGADO);
  } finally { p.limpar(); }
});

test('RM080-F1-ROTA: GO-FIX', (t) => {
  const raiz = projeto(t);
  let id = 0;
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'gofix', () => `e${++id}`);
  const roteiro = path.join(raiz, 'gofix.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('gofix-ok\\n')");
  const resultados = executarComandosDoReverify('FX1', [comandoNode(roteiro), comandoNode(roteiro)], raiz, rodada);
  assert.equal(resultados.length, 2);
  assert.ok(resultados.every((r) => r.ok && r.saida?.referencia.startsWith('thread/gofix/')));
  assert.notEqual(resultados[0].saida?.referencia, resultados[1].saida?.referencia);
});

test('RM080-F1-ROTA: CI replay', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'replay.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('replay-ok\\n')");
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'replay', () => 'e1');
  const resultado = executorReplayDaRodada(rodada)({ nome: 'test', comando: comandoNode(roteiro), cwd: raiz,
    prazoMs: 120_000, ambiente: process.env });
  assert.equal(resultado.ok, true);
  assert.deepEqual(resultado.saida, { referencia: 'thread/replay/e1' });
});

test('RM080-F1-ROTA: CI replay sem estado local', (t) => {
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f1-checkout-'));
  const casa = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f1-replay-'));
  t.after(() => {
    fs.rmSync(checkout, { recursive: true, force: true });
    fs.rmSync(casa, { recursive: true, force: true });
  });
  const thread = 'ork-rm080f1replay';
  const comando = (nome: string) => comandoNode(path.join(checkout, `${nome}.cjs`));
  fs.writeFileSync(path.join(checkout, 'claim.cjs'),
    "process.stdout.write('claim-inicio\\nclaim-fim\\n');process.stderr.write('claim-erro\\n')");
  fs.writeFileSync(path.join(checkout, 'command.cjs'),
    "process.stdout.write('command-inicio\\ncommand-fim\\n');process.stderr.write('command-erro\\n')");
  const claim: Claim = { id: 'C1', thread, fase: 'GO', arquivo: 'core/src/ci-recibo-basico.ts',
    alegacao: 'o replay guarda a saída fora do checkout', negativa: false,
    verificar: [comando('claim')], criadoEm: '2026-12-09T00:00:00.000Z', estado: 'pendente' };
  const entrada = criarProjecaoReplayCi({ thread, claims: [claim], check: 'agile', baseline: null,
    commands: [{ name: 'build', command: comando('command') }] });
  const replay = reexecutarProjecaoReplayCi(entrada, {
    raiz: checkout,
    manifesto: { verify: { timeout_ms: 120_000, timeout_ms_por_comando: {} } } as unknown as Manifesto,
    head: 'a'.repeat(40),
    casaEfemera: casa,
    identidadeProduto: () => 'produto-estavel',
    hermeticidade: () => null,
  });
  assert.equal(replay.ok, true);
  assert.equal(fs.existsSync(path.join(checkout, '.orkastery')), false);
  const referencias = [replay.claims[0]?.execucoes[0]?.saida?.referencia, replay.commands[0]?.saida?.referencia];
  assert.ok(referencias.every((referencia) => typeof referencia === 'string'));
  const saidas = referencias.map((referencia) => {
    if (!referencia) throw new Error('o replay não devolveu a referência da saída');
    return path.join(casa, ...referencia.split('/'));
  });
  assert.ok(saidas.every((saida) => path.relative(checkout, saida).startsWith('..')));
  assert.equal(fs.readFileSync(path.join(saidas[0], 'stdout.log'), 'utf8'), 'claim-inicio\nclaim-fim\n');
  assert.equal(fs.readFileSync(path.join(saidas[0], 'stderr.log'), 'utf8'), 'claim-erro\n');
  assert.equal(fs.readFileSync(path.join(saidas[1], 'stdout.log'), 'utf8'), 'command-inicio\ncommand-fim\n');
  assert.equal(fs.readFileSync(path.join(saidas[1], 'stderr.log'), 'utf8'), 'command-erro\n');
  assert.equal(fs.statSync(casa).mode & 0o777, 0o700);
  assert.ok(saidas.every((saida) => (fs.statSync(path.join(saida, 'stdout.log')).mode & 0o777) === 0o600));
});

function carregadoDoCi(raiz: string): ManifestoCarregado {
  return { raiz, caminho: path.join(raiz, 'orkastery.yaml'), legado: false, bytes: 0, erros: [], avisos: [], manifesto: {
    verify: { timeout_ms: 120_000, timeout_ms_por_comando: {} }, worktree: { base_branch: 'main' },
  } } as unknown as ManifestoCarregado;
}

function bundleDoCi(thread: string, comando: string): BundleCi {
  return { schema: 'ork.ci-bundle/v1', thread, base: 'main', claims: [], commands: [{ name: 'test', command: comando }] };
}

test('RM080-F1-ROTA: CI sem politica com bundle', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'bundle.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('bundle-ok\\n')");
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'bundle', () => 'e1');
  const resultado = rodarBundle(carregadoDoCi(raiz), bundleDoCi('thread', comandoNode(roteiro)), 'a'.repeat(40), rodada);
  assert.equal(resultado.ok, true);
  assert.deepEqual(resultado.commands[0].saida, { referencia: 'thread/bundle/e1' });
});

test('RM080-F1-ROTA: CI sem politica sem thread', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'sem-thread.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('sem-thread-ok\\n')");
  const rodada = criarRodadaDeSaida(raiz, 'ci-sem-thread', 'branch', () => 'e1');
  const resultado = rodarBundle(carregadoDoCi(raiz), bundleDoCi('', comandoNode(roteiro)), 'b'.repeat(40), rodada);
  assert.equal(resultado.thread, '');
  assert.deepEqual(resultado.commands[0].saida, { referencia: 'ci-sem-thread/branch/e1' });
});

test('RM080-F1-ROTA: sandbox', (t) => {
  const raiz = projeto(t);
  const wt = path.join(raiz, 'wt'); fs.mkdirSync(wt);
  const bin = path.join(raiz, 'codex-fixture'); fs.writeFileSync(bin, '', { mode: 0o700 });
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'sandbox', () => 'e1');
  const executor = criarExecutorSandbox({ worktree: wt, binarioSandbox: bin,
    shellDoVerify: { caminho: '/bin/bash', versao: 'teste' }, rodada,
    executarSupervisor: (entrada) => {
      assert.notEqual(entrada.stdoutFd, undefined);
      assert.notEqual(entrada.stderrFd, undefined);
      fs.writeSync(entrada.stdoutFd!, 'SANDBOX-INICIO\n');
      let restante = 1024 * 1024 + 4096;
      const bloco = Buffer.alloc(64 * 1024, 'x');
      while (restante > 0) restante -= fs.writeSync(entrada.stdoutFd!, bloco, 0, Math.min(bloco.length, restante));
      fs.writeSync(entrada.stdoutFd!, '\nSANDBOX-FIM\n');
      fs.writeSync(entrada.stderrFd!, 'SANDBOX-ERRO\n');
      return { status: 0, stdout: JSON.stringify({ code: 0, stdout: '', stderr: '', failure: null,
        cleanupComplete: true }), stderr: '' };
    } });
  try {
    const resultado = executor.executar('sandbox', 'true', wt);
    assert.equal(resultado.ok, true);
    assert.deepEqual(resultado.saida, { referencia: 'thread/sandbox/e1' });
    assert.match((resultado as unknown as { stdout: string }).stdout, /SANDBOX-FIM/);
    const dir = path.join(rodada.raiz, ...resultado.saida!.referencia.split('/'));
    assert.ok(fs.statSync(path.join(dir, 'stdout.log')).size > 1024 * 1024);
    let primeira = '', ultima = '';
    percorrerLinhasDaSaida(rodada, resultado.saida!.referencia, (linha) => {
      if (!primeira) primeira = linha;
      ultima = linha;
    });
    assert.equal(primeira, 'SANDBOX-INICIO');
    assert.equal(ultima, 'SANDBOX-ERRO');
  } finally { executor.fechar(); }
});

test('RM080-F1-ROTA: MCP verify', (t) => {
  const raiz = projeto(t);
  const wt = path.join(raiz, 'wt'); fs.mkdirSync(wt);
  const bin = path.join(raiz, 'codex-fixture'); fs.writeFileSync(bin, '', { mode: 0o700 });
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'mcp-verify', () => 'e1');
  const opcoes = opcoesDoSandboxMcpVerify(wt, 120_000, rodada);
  assert.equal(opcoes.rodada, rodada);
  const executor = criarExecutorSandbox({ ...opcoes, binarioSandbox: bin,
    shellDoVerify: { caminho: '/bin/bash', versao: 'teste' },
    executarSupervisor: (entrada) => {
      fs.writeSync(entrada.stdoutFd!, 'mcp-verify-ok\n');
      return { status: 0, stdout: JSON.stringify({ code: 0, stdout: '', stderr: '', failure: null,
        cleanupComplete: true }), stderr: '' };
    } });
  try {
    const resultado = executor.executar('mcp.verify', 'true', wt);
    assert.deepEqual(resultado.saida, { referencia: 'thread/mcp-verify/e1' });
  } finally { executor.fechar(); }
});

test('RM080-F1-ROTA: MCP SHIP', (t) => {
  const raiz = projeto(t);
  const wt = path.join(raiz, 'wt'); fs.mkdirSync(wt);
  const bin = path.join(raiz, 'codex-fixture'); fs.writeFileSync(bin, '', { mode: 0o700 });
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'mcp-ship', () => 'e1');
  const executor = criarExecutorSandbox({ worktree: wt, binarioSandbox: bin,
    shellDoVerify: { caminho: '/bin/bash', versao: 'teste' }, rodada,
    executarSupervisor: (entrada) => {
      fs.writeSync(entrada.stdoutFd!, 'mcp-ship-ok\n');
      return { status: 0, stdout: JSON.stringify({ code: 0, stdout: '', stderr: '', failure: null,
        cleanupComplete: true }), stderr: '' };
    } });
  try {
    const opcoes = opcoesDaRodadaMcpShip(executor.executar, rodada);
    assert.equal(opcoes.rodadaVerify, rodada);
    assert.equal(opcoes.executorVerify, executor.executar);
    assert.deepEqual(opcoesDoVerifyDoShip(opcoes), { executor: executor.executar, rodada });
    const resultado = opcoes.executorVerify('mcp.ship', 'true', wt);
    assert.deepEqual(resultado.saida, { referencia: 'thread/mcp-ship/e1' });
  } finally { executor.fechar(); }
});

test('RM080-F1-ROTA: claims conferir', (t) => {
  const raiz = projeto(t);
  const wt = path.join(raiz, 'wt'); fs.mkdirSync(wt);
  const bin = path.join(raiz, 'codex-fixture'); fs.writeFileSync(bin, '', { mode: 0o700 });
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'conferir', () => 'e1');
  const opcoes = opcoesDoSandboxClaimsConferir(wt, 120_000, rodada);
  assert.equal(opcoes.rodada, rodada);
  const executor = criarExecutorSandbox({ ...opcoes, binarioSandbox: bin,
    shellDoVerify: { caminho: '/bin/bash', versao: 'teste' },
    executarSupervisor: (entrada) => {
      fs.writeSync(entrada.stdoutFd!, 'conferir-ok\n');
      return { status: 0, stdout: JSON.stringify({ code: 0, stdout: '', stderr: '', failure: null,
        cleanupComplete: true }), stderr: '' };
    } });
  try {
    const resultado = executor.executar('claims.conferir', 'true', wt);
    assert.deepEqual(resultado.saida, { referencia: 'thread/conferir/e1' });
  } finally { executor.fechar(); }
});

test('RM080-F1-ROTA: claim add', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'claim-add.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('claim-add-ok\\n')");
  const resultado = executorDaProvaLocal(raiz, 'thread')('claim C1', comandoNode(roteiro), raiz, 120_000);
  assert.equal(resultado.ok, true);
  assert.match(resultado.saida?.referencia ?? '', /^thread\//);
  assert.equal(resultado.resumo, 'claim-add-ok');
});

test('RM080-F1-ROTA: auditrun', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'auditrun.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('auditrun-ok\\n')");
  const rodada = criarRodadaDeSaida(raiz, 'auditrun', 'reexecucao', () => 'e1');
  const resultado = executorDoAuditrun(rodada)('A1.1', comandoNode(roteiro), raiz);
  assert.equal(resultado.ok, true);
  assert.deepEqual(resultado.saida, { referencia: 'auditrun/reexecucao/e1' });
  assert.equal(resultado.resumo, 'auditrun-ok');
});

test('RM080-F1-ANALISE: not ok no inicio', (t) => {
  const corpo = `process.stdout.write('not ok 1 - falha inicial\\n');` +
    `let n=${MAX_BUFFER_EXEC_LEGADO + 4096}; while(n>0){const p='x'.repeat(Math.min(65536,n));process.stdout.write(p);n-=p.length}` +
    `;process.stdout.write('\\ncauda final\\n');process.exitCode=1`;
  const { resultado } = executarRota(t, 'test', corpo);
  assert.equal(resultado.ok, false);
  assert.deepEqual(resultado.testeQueCaiu, ['falha inicial']);
  assert.deepEqual(resultado.falhasDeTeste, [{ nome: 'falha inicial', relogio: false }]);
  assert.equal(resultado.relogioSobSteal, undefined);
  assert.doesNotMatch(resultado.trecho ?? '', /falha inicial/);
  const julgamento = julgarResultadoDoVerify({ claims: [], comandos: [resultado], baseline: null });
  assert.equal(julgamento.ok, false);
  assert.deepEqual(julgamento.motivos, ['verify.failed']);
});

test('RM080-F1-CAMINHOS: uma rodada liga as rotas centrais', (t) => {
  const raiz = projeto(t);
  let id = 0;
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'matriz', () => `e${++id}`);
  assert.equal(rodadaDoVerify(raiz, 'thread', rodada), rodada);
  const roteiro = path.join(raiz, 'matriz.cjs');
  fs.writeFileSync(roteiro, "process.stdout.write('ok\\n')");
  const resultados = ['classic', 'preparo', 'claim', 'baseline', 'reteste', 'relatorio']
    .map((nome) => executar(nome, comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, rodada));
  assert.equal(new Set(resultados.map((r) => r.saida?.referencia)).size, resultados.length);
  assert.ok(resultados.every((r) => r.saida?.referencia.startsWith('thread/matriz/')));
});

test('RM080-F1-SAIDAS: volume não muda código nem perde os marcadores', (t) => {
  const corpo = `process.stdout.write('MARCADOR-INICIAL\\n');` +
    `let n=${MAX_BUFFER_EXEC_LEGADO + 4096}; while(n>0){const p='x'.repeat(Math.min(65536,n));process.stdout.write(p);n-=p.length}` +
    `;process.stdout.write('\\nMARCADOR-FINAL\\n')`;
  const { resultado, rodada } = executarRota(t, 'volume', corpo);
  assert.equal(resultado.code, 0);
  let primeiro = '', ultimo = '';
  percorrerLinhasDaSaida(rodada, resultado.saida!.referencia, (linha) => {
    if (!primeiro) primeiro = linha;
    ultimo = linha;
  });
  assert.equal(primeiro, 'MARCADOR-INICIAL');
  assert.equal(ultimo, 'MARCADOR-FINAL');
});

test('RM080-F1-VEREDITOS: referência é o único acréscimo semântico', (t) => {
  const raiz = projeto(t);
  const roteiro = path.join(raiz, 'veredito.cjs');
  fs.writeFileSync(roteiro, "process.stderr.write('falhou\\n');process.exitCode=7");
  const legado = executar('x', comandoNode(roteiro), raiz);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'veredito', () => 'e1');
  const novo = executar('x', comandoNode(roteiro), raiz, 120_000, undefined, undefined, undefined, {}, rodada);
  for (const campo of ['ok', 'code', 'causa', 'executado'] as const)
    assert.deepEqual(novo[campo], legado[campo], campo);
  assert.equal(novo.resumo, 'falhou');
  assert.equal(novo.trecho, 'falhou');
  assert.deepEqual(novo.saida, { referencia: 'thread/veredito/e1' });
});

test('RM080-F1-DOCS: a F1 e seu limite temporário estão documentados', () => {
  const raiz = path.resolve(__dirname, '../..');
  const pagina = fs.readFileSync(path.join(raiz, '../docs/roadmap/RM-080-saida-completa-e-causa-tipada-no-verify.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(raiz, '../CHANGELOG.md'), 'utf8');
  const indiceRoadmap = fs.readFileSync(path.join(raiz, '../docs/roadmap/README.md'), 'utf8');
  const indiceGeral = fs.readFileSync(path.join(raiz, '../docs/README.md'), 'utf8');
  assert.match(pagina, /### F1, executor e saída únicos/);
  assert.match(pagina, /\.orkastery\/private\/verify-saidas\/<thread>\/<rodada>\/<execucao>\//);
  assert.match(pagina, /ainda não recebe a redação, a impressão de integridade nem a retenção finais/);
  assert.match(changelog, /Executor e saída únicos no verify \(RM-080 F1, alvo 0\.6\.25\)/);
  assert.match(indiceRoadmap, /RM-080-saida-completa-e-causa-tipada-no-verify\.md/);
  assert.match(indiceGeral, /\[Roadmap\]\(roadmap\/README\.md\)/);
});
