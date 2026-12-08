import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { projetoTemporario } from './apoio';
import { controllerSimulado, esperarCondicao } from './controller-simulado';
import { novaThread, gravarThread, dirThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { BLOCO_WATCH_BYTES, observarSessao } from '../src/session-watcher';
import { executarRetry, planejarRetry } from '../src/retry';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { identidadeDoProcesso, lerEstadoController, processoTerminou, IdentidadeProcesso,
  EstadoController } from '../src/adapters/codex-controller';

const BASE = Date.parse('2026-09-01T00:00:00.000Z');
const SID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const INSTANCIA = '11111111-2222-3333-4444-555555555555';
const linha = (e: unknown) => JSON.stringify(e) + '\n';

/** Processo proprio do teste, nascido no cwd que a fonte do controller tera de provar. */
function processoProprio(cwd: string): { identidade: IdentidadeProcesso; encerrar: () => void } {
  const filho = spawn(process.execPath, ['-e', 'setInterval(() => {}, 3600000)'], { cwd, stdio: 'ignore' });
  if (!filho.pid) throw new Error('fixture sem pid do processo proprio');
  const identidade = identidadeDoProcesso(filho.pid);
  return { identidade, encerrar: () => {
    try { if (JSON.stringify(identidadeDoProcesso(identidade.pid)) !== JSON.stringify(identidade)) return; }
    catch { return; }
    filho.kill('SIGKILL');
  } };
}

interface ReciboControllerIsolado {
  controlador: string;
  dir: string;
  estado: EstadoController;
}

function iniciarControllerIsolado(dir: string) {
  const recibo = path.join(path.dirname(dir), 'controller-isolado.json');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const roteiro = `
const fs=require('node:fs');
const {controllerSimulado}=require(process.argv[1]);
const sim=controllerSimulado(process.argv[2]);
try {
  const r=sim.dispatch({esperaMs:20000});
  if(!r.ok)throw new Error(r.erro||'despacho recusado');
  fs.writeFileSync(process.argv[3],JSON.stringify({controlador:r.controlador,dir:sim.dir,estado:sim.estado(r)}));
  sim.restaurar();
  process.exit(23);
} catch(e) {
  fs.writeFileSync(process.argv[3]+'.erro',String(e&&e.stack||e));
  process.exitCode=1;
}`;
  const filho = spawn(process.execPath, ['-e', roteiro, path.join(__dirname, 'controller-simulado.js'), dir, recibo],
    { env, stdio: ['ignore', 'ignore', 'pipe'] });
  if (!filho.pid) throw new Error('fixture isolada sem pid capturado');
  const identidade = identidadeDoProcesso(filho.pid);
  let stderr = '';
  filho.stderr?.on('data', b => { stderr += String(b); });
  return { filho, identidade, recibo, stderr: () => stderr };
}

function conferirOrdemDoClose(): void {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm118-ordem-close-'));
  const arquivo = path.join(raiz, 'ordem-close.cjs');
  fs.writeFileSync(arquivo, `
const { strict: assert } = require('node:assert');
const { EventEmitter, once } = require('node:events');
const { test } = require('node:test');
test('ordem do close', async () => {
  const filho = new EventEmitter();
  const recibo = new Promise(resolve => setImmediate(() => {
    filho.emit('close', 23, null);
    resolve();
  }));
  let fechou;
  if (process.env.ORK_RM118_ORDEM_CLOSE === 'nova') fechou = once(filho, 'close');
  await recibo;
  fechou ??= once(filho, 'close');
  assert.deepEqual(await fechou, [23, null]);
});
`);
  const rodar = (ordem: 'antiga' | 'nova') => {
    const env: NodeJS.ProcessEnv = { ...process.env, ORK_RM118_ORDEM_CLOSE: ordem };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath,
      ['--test', '--experimental-test-isolation=none', '--test-reporter=tap', arquivo],
      { encoding: 'utf8', env });
  };
  try {
    const antiga = rodar('antiga');
    assert.equal(antiga.status, 1, antiga.stdout + antiga.stderr);
    assert.match(antiga.stdout + antiga.stderr,
      /cancelledByParent|Promise resolution is still pending but the event loop has already resolved/);
    const nova = rodar('nova');
    assert.equal(nova.status, 0, nova.stdout + nova.stderr);
    assert.match(nova.stdout, /# cancelled 0/);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
}

async function lerReciboController(arquivo: string, tetoMs = 20_000): Promise<ReciboControllerIsolado> {
  const fim = Date.now() + tetoMs;
  while (!fs.existsSync(arquivo) && Date.now() < fim) {
    if (fs.existsSync(arquivo + '.erro')) throw new Error(fs.readFileSync(arquivo + '.erro', 'utf8'));
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  if (!fs.existsSync(arquivo)) throw new Error('controller isolado não publicou as identidades');
  return JSON.parse(fs.readFileSync(arquivo, 'utf8')) as ReciboControllerIsolado;
}

function identidadesDoRecibo(recibo: ReciboControllerIsolado): IdentidadeProcesso[] {
  return [recibo.estado.processoController, recibo.estado.processoRuntime]
    .filter((id): id is IdentidadeProcesso => id !== undefined);
}

async function esperarTerminoCapturado(ids: readonly IdentidadeProcesso[], tetoMs = 12_000): Promise<void> {
  const fim = Date.now() + tetoMs;
  while (ids.some(id => !processoTerminou(id)) && Date.now() < fim) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(ids.every(processoTerminou), true, 'somente as identidades capturadas da rodada devem terminar');
}

function guardiaoCapturado(ids: readonly IdentidadeProcesso[]): void {
  for (const id of ids) {
    if (processoTerminou(id)) continue;
    try { process.kill(id.pid, 'SIGTERM'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }
}

/** Controller governado sintético: mesma validação de fonte, estado sob controle do teste. */
function fixtureControlador(estadoExtra: Record<string, unknown>, rollout: string[], opcoes: {
  vivo?: boolean; registro?: (sessoes: string) => Record<string, unknown>; worktree?: boolean; semTrabalho?:boolean;
} = {}) {
  const p = projetoTemporario('watcher-controlador');
  const t = novaThread(p.carregado, { nome: 'watch', modo: 'auto', criarWorktree: opcoes.worktree }).thread;
  const cwd = t.worktree ?? p.dir;
  const despachadaEm = new Date(BASE + 1000).toISOString();
  const promptSha256 = createHash('sha256').update('prompt SIMULADO').digest('hex');
  t.sessoes.push({ sessionId: SID, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'codex',
    despachadaEm, promptPath: '', promptSha256, verificada: true });
  gravarThread(p.dir, t);
  const dir = dirThread(p.dir, t.id), sessoes = path.join(dir, 'sessoes');
  fs.mkdirSync(sessoes, { recursive: true, mode: 0o700 });
  const controlador = path.join(sessoes, 'controller-' + INSTANCIA);
  fs.mkdirSync(controlador, { mode: 0o700 });
  const roll = path.join(sessoes, 'rollout.jsonl');
  // O cwd do despacho so existe aqui: o session_meta do rollout precisa carrega-lo.
  fs.writeFileSync(roll, rollout.join('').split('__CWD__').join(cwd), { mode: 0o600 });
  fs.utimesSync(roll, (BASE + 1000) / 1000, (BASE + 1000) / 1000);
  // Controller nasce no diretorio de IPC; runtime, no cwd do despacho.
  const proprioControlador = processoProprio(controlador), proprioRuntime = processoProprio(cwd);
  const vivo = proprioControlador.identidade;
  const runtime = proprioRuntime.identidade;
  const identidade = opcoes.vivo === false ? { ...runtime, inicio: '0' } : runtime;
  const vinculo = { thread: t.id, fase: 'GO', promptSha256 };
  const escrever = (nome: string, valor: unknown) => fs.writeFileSync(path.join(controlador, nome), JSON.stringify(valor), { mode: 0o600 });
  escrever('launch.json', { contrato: 'ork.controller-launch/v1', instancia: INSTANCIA, vinculo, cwd,
    criadoEm: new Date(BASE).toISOString() });
  escrever('process-launch.json', { instancia: INSTANCIA, pid: vivo.pid, processoController: vivo });
  escrever('state.json', { instancia: INSTANCIA, vinculo, cwd, sessionId: SID, pid: vivo.pid,
    processoController: vivo, processoRuntime: identidade, rollout: roll, turno: 'turn-1', ...estadoExtra });
  registrar(dir, t.id, 'phase_dispatch', { ts:despachadaEm,fase:'GO',sessionId:SID,runtime:'codex' });
  registrar(dir, t.id, 'session_sensor_registered', { fase: 'GO', sessionId: SID, despachoEm: despachadaEm,
    controlador, cwd, ...opcoes.registro?.(sessoes) });
  if(!opcoes.semTrabalho) registrar(dir,t.id,'claim_added',{ts:new Date(BASE+1001).toISOString(),fase:'GO',sessionId:SID,
    fonte:'ork sessions event',claim:'fixture-work',arquivo:'fixture',alegacao:'trabalho sintetico'});
  return { ...p, t, cwd, dirEstado: dir, controlador, escrever, roll,
    run: (ms: number, extra: Record<string, unknown> = {}) =>
      observarSessao(p.carregado, SID, { agoraMs: BASE + ms, threadId: t.id, ...extra }),
    eventos: () => lerLedger(dir),
    limpar: () => { proprioControlador.encerrar(); proprioRuntime.encerrar(); p.limpar(); } };
}
const rolloutBase = [linha({ type: 'session_meta', payload: { id: SID, cwd: '__CWD__' } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 500).toISOString(), payload: { type: 'turn.started', turn_id: 'turn-1' } })];
const rolloutCompleto = [...rolloutBase,
  linha({ type: 'event_msg', timestamp: new Date(BASE + 600).toISOString(), payload: { type: 'item.completed', item: { type: 'agent_message', text: 'Concluido.' } } }),
  linha({ type: 'token_usage_record', payload: { turn_id: 'turn-1', turn_token_usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(), payload: { type: 'turn.completed', turn_id: 'turn-1', usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } })];
const fimTaskComplete = [
  linha({ type: 'event_msg', timestamp: new Date(BASE + 2500).toISOString(),
    payload: { type: 'item.completed', item: { type: 'agent_message', text: 'Concluído sem pergunta.' } } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 2600).toISOString(),
    payload: { type: 'task_complete', turn_id: 'turn-1', usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } }),
];
const fimTaskCompleteComCota = [
  linha({ type: 'event_msg', timestamp: new Date(BASE + 2500).toISOString(),
    payload: { type: 'task_complete', turn_id: 'turn-1',
      error: { message: 'Your workspace is out of credits.', codex_error_info: 'usage_limit_exceeded' } } }),
];
const terminalNativo = { metodo: 'turn/completed', threadId: SID, turnId: 'turn-1', status: 'completed' };

test('RM-075: task_complete do rollout fixado fecha Codex mesmo com SESSION_STATE_SPLIT', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase, { worktree: true });
  try {
    assert.equal(p.run(2000).concluido, false, 'a primeira leitura fixa a fonte autenticada');
    fs.appendFileSync(p.roll, fimTaskComplete.join(''));
    fs.utimesSync(p.roll, (BASE + 2600) / 1000, (BASE + 2600) / 1000);
    const local = path.join(p.cwd, '.orkastery', 'threads', p.t.id);
    fs.unlinkSync(local); fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'thread.json'), '{}\n');
    const fim = p.run(3000);
    assert.equal(fim.classificacao, 'fase_concluida');
    const resultado = p.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(resultado.fonte, 'rollout.task_complete'); assert.equal(resultado.fonteVencedora, 'rollout');
    assert.equal(resultado.ok, true); assert.equal(resultado.exitCode, null);
    assert.equal(resultado.exitCodeFonte, 'unavailable'); assert.equal(resultado.conclusaoNativa, true);
    assert.equal(p.eventos().some(e => e.tipo === 'gate_blocked' && e.motivo === 'runtime.unavailable'), false);
  } finally { p.limpar(); }
});

test('RMC47: task_complete autenticado conclui o turno mesmo com pedido aberto à condução', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    const despachadaEm = p.t.sessoes[0].despachadaEm!;
    registrar(p.dirEstado, p.t.id, 'gate_blocked', { fase: 'GO', sessionId: SID, despachoEm: despachadaEm,
      origem: 'mcp.request_conduction', motivo: 'conducao.acao-necessaria', comando: `ork verify ${p.t.id}`,
      detalhe: 'a sessão pediu verificação à condução', despacho: 'pedido-rmc47' });
    fs.appendFileSync(p.roll, fimTaskComplete.join(''));
    fs.utimesSync(p.roll, (BASE + 2600) / 1000, (BASE + 2600) / 1000);
    let efeitos = 0;
    assert.equal(p.run(3000, { executorDoPedido: () => { efeitos++;
      return { ok: true, detalhe: 'verify simulado pelo observador', provaEventId: 'verify-observador' }; } }).classificacao,
    'fase_concluida');
    const resultado = p.eventos().find(e => e.tipo === 'phase_result' && e.sensorResultId)!;
    assert.equal(resultado.ok, true);
    assert.equal(resultado.motivo, null);
    assert.equal(resultado.fonteVencedora, 'rollout');
    assert.equal((resultado.pedidoConducao as { estado?: string } | undefined)?.estado, 'aberto');
    const executado = p.eventos().find(e => e.tipo === 'phase_result' && e.pedidoEventId)!;
    assert.equal(efeitos, 1);
    assert.equal((executado.pedidoConducao as any).executor.origem, 'sessions.watch');
    assert.equal((executado.pedidoConducao as any).resultado.provaEventId, 'verify-observador');
  } finally { p.limpar(); }
});

test('RM-075: sem task_complete, pedido tipado à condução permanece condução.acao-necessaria', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase, { vivo: false });
  try {
    assert.equal(p.run(2000).concluido, false);
    const despachoEm = p.t.sessoes[0].despachadaEm!;
    registrar(p.dirEstado, p.t.id, 'gate_blocked', { fase: 'GO', sessionId: SID, despachoEm,
      origem: 'mcp.request_conduction', motivo: 'conducao.acao-necessaria', comando: 'comando da condução',
      detalhe: 'a sessão pediu uma ação que não pode executar', despacho: 'pedido-rm075' });
    assert.equal(p.run(601000).classificacao, 'gate_blocked');
    const resultado = p.eventos().filter(e => e.tipo === 'phase_result').at(-1)!;
    assert.equal(resultado.motivo, 'conducao.acao-necessaria');
    assert.equal(resultado.fonte, 'mcp.request_conduction: a sessão pediu uma ação que não pode executar');
    assert.equal(resultado.pedidoConducao && (resultado.pedidoConducao as { estado: string }).estado, 'aberto');
  } finally { p.limpar(); }
});

test('RM-075: retry recusa redespacho quando o rollout fixado já contém task_complete', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    fs.appendFileSync(p.roll, fimTaskComplete.join(''));
    fs.utimesSync(p.roll, (BASE + 2600) / 1000, (BASE + 2600) / 1000);
    const despachoEm = p.t.sessoes[0].despachadaEm!;
    registrar(p.dirEstado, p.t.id, 'gate_blocked', { fase: 'GO', sessionId: SID, despachoEm,
      runtime: 'codex', motivo: 'runtime.unavailable', classificacao: 'gate_blocked', origem: 'sessions.watch' });
    const plano = planejarRetry(p.carregado, p.t.id);
    assert.equal(plano.acao, 'sem-retry'); assert.equal(plano.motivo, null);
    assert.match(plano.razao, /task_complete/);
    const retry = executarRetry(p.carregado, p.t.id);
    assert.equal(retry.executada, false); assert.equal(retry.redespacho, null);
    assert.equal(p.eventos().some(e => e.tipo === 'retry_attempt'), false);
    const registrado = p.eventos().filter(e => e.tipo === 'retry_planned').at(-1)!;
    assert.match(String(registrado.razao), /task_complete/);
  } finally { p.limpar(); }
});

test('RM-075: task_complete com falha tipada preserva a política de recuperação do runtime', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    fs.appendFileSync(p.roll, fimTaskCompleteComCota.join(''));
    fs.utimesSync(p.roll, (BASE + 2600) / 1000, (BASE + 2600) / 1000);
    assert.equal(p.run(3000).classificacao, 'gate_blocked');
    const resultado = p.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(resultado.motivo, 'runtime.quota-exhausted');
    assert.equal(resultado.conclusaoNativa, false);
    const plano = planejarRetry(p.carregado, p.t.id);
    assert.equal(plano.motivo, 'runtime.quota-exhausted');
    assert.equal(plano.acao, 'reexecutar');
  } finally { p.limpar(); }
});

for (const [motivo, acao] of [['cost.violation', 'sem-retry'], ['policy.violation', 'escalar-humano'],
  ['ci.failed', 'escalar-humano']] as const) {
  test(`GO-FIX5: controller preserva ${motivo} no exit 1 sem retry automático`, () => {
    for (const terminal of [undefined, { ...terminalNativo, status: 'failed' }]) {
      const p = fixtureControlador({ estado: 'failed', terminal, erro: motivo,
        processoEncerrado: { em: new Date(BASE + 1500).toISOString(), code: 1, signal: null } },
      [...rolloutBase, linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(),
        payload: { type: 'turn.failed', turn_id: 'turn-1', reason: motivo } })], { vivo: false });
      try {
        assert.equal(p.run(2000).classificacao, 'gate_blocked');
        const result = p.eventos().find(e => e.tipo === 'phase_result')!;
        assert.equal(result.motivo, motivo);
        assert.equal(result.ok, false);
        assert.equal(result.exitCode, 1);
        assert.equal(result.fonteVencedora, 'rollout');
        const retry = executarRetry(p.carregado, p.t.id);
        assert.equal(retry.plano.acao, acao);
        assert.equal(retry.plano.automatica, false);
        assert.equal(retry.executada, false);
        assert.equal(retry.redespacho, null);
        assert.equal(p.eventos().some(e => e.tipo === 'retry_attempt'), false);
        p.run(3000);
        assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 1);
      } finally { p.limpar(); }
    }
  });
}

test('GO-FIX4: falhas operacionais sobrevivem ao close não zero e rate limit espera a janela', () => {
  for (const motivo of ['runtime.rate-limited', 'runtime.silencio', 'runtime.unavailable', 'tree.blocked', 'lease.busy']) {
    for (const terminal of [undefined, { ...terminalNativo, status: 'failed' }]) {
      const p = fixtureControlador({ estado: 'failed', terminal, erro: motivo,
        processoEncerrado: { em: new Date(BASE + 1500).toISOString(), code: 1, signal: null } },
      [...rolloutBase, linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(),
        payload: { type: 'turn.failed', turn_id: 'turn-1', reason: motivo } })], { vivo: false });
      try {
        assert.equal(p.run(2000).classificacao, 'gate_blocked');
        const result = p.eventos().find(e => e.tipo === 'phase_result')!;
        assert.equal(result.motivo, motivo);
        assert.equal(result.ok, false);
        assert.equal(result.exitCode, 1);
        assert.equal(result.fonteVencedora, 'rollout');
        if (motivo === 'runtime.rate-limited') assert.equal(planejarRetry(p.carregado, p.t.id).acao, 'esperar-janela');
        p.run(3000);
        assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 1);
      } finally { p.limpar(); }
    }
  }
});

test('I32: parecer negativo exige conclusão nativa do controller, sem aceitar turno incompleto', () => {
  const negativeRollout = [...rolloutBase, linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(),
    payload: { type: 'turn.completed', turn_id: 'turn-1', reason: 'claims.failed' } })];
  for (const terminal of [terminalNativo, undefined, { ...terminalNativo, status: 'failed' },
    { ...terminalNativo, status: 'interrupted' }, { ...terminalNativo, turnId: 'outro-turno' }]) {
    const p = fixtureControlador({ estado: 'completed', terminal,
      processoEncerrado: { em: new Date(BASE + 1500).toISOString(), code: 0, signal: null } }, negativeRollout, { vivo: false });
    try {
      assert.equal(p.run(2000).classificacao, 'gate_blocked');
      const result = p.eventos().find(e => e.tipo === 'phase_result')!;
      assert.equal(result.ok, false);
      assert.equal(result.motivo, terminal === terminalNativo ? 'claims.failed' : 'runtime.unavailable');
      assert.equal(result.fonteVencedora, terminal === terminalNativo ? 'rollout' : null);
    } finally { p.limpar(); }
  }
});

test('GO-FIX7: conclusão nativa é medida em bloqueio sem retry, independente da política que preserva o motivo', () => {
  for (const motivo of ['ci.failed', 'cost.violation', 'policy.violation', 'claims.failed']) {
    const semRetry = motivo !== 'claims.failed';
    for (const [terminal, code] of [[terminalNativo, 0], [undefined, 0], [{ ...terminalNativo, status: 'failed' }, 0],
      [{ ...terminalNativo, status: 'interrupted' }, 0], [{ ...terminalNativo, turnId: 'outro-turno' }, 0],
      [terminalNativo, 1]] as const) {
      const rollout = [...rolloutBase, linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(),
        payload: { type: 'turn.completed', turn_id: 'turn-1', reason: motivo } })];
      const p = fixtureControlador({ estado: 'completed', terminal,
        processoEncerrado: { em: new Date(BASE + 1500).toISOString(), code, signal: null } }, rollout, { vivo: false });
      const caso = JSON.stringify({ motivo, terminal: terminal ?? null, code });
      try {
        assert.equal(p.run(2000).classificacao, 'gate_blocked', caso);
        const result = p.eventos().find(e => e.tipo === 'phase_result')!;
        const correlacionado = terminal === terminalNativo && code === 0;
        assert.equal(result.motivo, semRetry || correlacionado ? motivo : 'runtime.unavailable', caso);
        assert.equal(result.conclusaoNativa, correlacionado, caso);
        if (correlacionado) assert.equal(result.conclusaoNativaAusente, null, caso);
        else assert.match(String(result.conclusaoNativaAusente), /terminal nativo|close real zero/, caso);
      } finally { p.limpar(); }
    }
  }
});

test('worker real sobre app-server falso dá close observado e um único phase_result após replay e concorrência', () => {
  const p = projetoTemporario('watcher-controller-real');
  const t = novaThread(p.carregado, { nome: 'watch', modo: 'auto' }).thread;
  const dir = dirThread(p.dir, t.id);
  const sim = controllerSimulado();
  try {
    const prompt = 'FINALIZAR-SIMULADO agora';
    const vinculo = { thread: t.id, fase: 'GO', promptSha256: createHash('sha256').update(prompt).digest('hex') };
    const r = sim.dispatch({ prompt, vinculo, cwd: p.dir, logDir: path.join(dir, 'sessoes'), esperaMs: 20000 });
    assert.equal(r.ok, true, r.erro);
    const despachadaEm = new Date().toISOString();
    t.sessoes.push({ sessionId: r.sessionId!, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'codex',
      despachadaEm, promptPath: '', promptSha256: vinculo.promptSha256, verificada: true });
    gravarThread(p.dir, t);
    registrar(dir,t.id,'phase_dispatch',{ts:despachadaEm,fase:'GO',sessionId:r.sessionId!,runtime:'codex'});
    registrar(dir, t.id, 'session_sensor_registered', { fase: 'GO', sessionId: r.sessionId!,
      despachoEm: despachadaEm, controlador: r.controlador!, cwd: p.dir });
    registrar(dir,t.id,'claim_added',{ts:new Date(Date.parse(despachadaEm)+1).toISOString(),fase:'GO',sessionId:r.sessionId!,fonte:'ork sessions event',
      claim:'fixture-work',arquivo:'fixture',alegacao:'trabalho sintetico'});
    esperarCondicao(() => !!lerEstadoController(r.controlador!).processoEncerrado, 20000);
    // Concorrência e replay: várias observações, nenhuma duplicação de resultado.
    const resultados = [0, 1, 2, 3].map(() => observarSessao(p.carregado, r.sessionId!));
    const eventos = lerLedger(dir);
    const resultado = eventos.find(e => e.tipo === 'phase_result')!;
    assert.equal(eventos.filter(e => e.tipo === 'phase_result').length, 1);
    assert.equal(resultados.some(x => x.concluido), true);
    assert.equal(resultado.classificacao, 'fase_concluida');
    assert.equal(resultado.exitCode, 0);
    assert.equal(resultado.exitCodeFonte, 'controller.close');
    assert.equal(resultado.duracaoFonte, 'controller.close');
    assert.equal(resultado.ok, true);
    assert.equal((resultado.tokens as any).disponivel, true);
    assert.equal(resultado.fonteVencedora, 'rollout');
    // Observar não responde nem retoma: nada foi enviado ao transporte nativo.
    assert.equal(fs.existsSync(path.join(sim.runtimeHome, 'recebido.jsonl')), false);
    console.log(JSON.stringify({ phaseResults: 1, exitCodeFonte: resultado.exitCodeFonte,
      bytesLidos: resultados.map(x => x.bytesLidos) }));
  } finally { sim.restaurar(); p.limpar(); fs.rmSync(sim.dir, { recursive: true, force: true }); }
});

test('RM118-SW: evidencia posterior ao despacho fecha o worker real uma unica vez', () => {
  const p = projetoTemporario('watcher-controller-rm118');
  const t = novaThread(p.carregado, { nome: 'watch-rm118', modo: 'auto' }).thread;
  const dir = dirThread(p.dir, t.id);
  const sim = controllerSimulado();
  try {
    const prompt = 'FINALIZAR-SIMULADO agora';
    const vinculo = { thread: t.id, fase: 'GO', promptSha256: createHash('sha256').update(prompt).digest('hex') };
    const r = sim.dispatch({ prompt, vinculo, cwd: p.dir, logDir: path.join(dir, 'sessoes'), esperaMs: 20000 });
    assert.equal(r.ok, true, r.erro);
    const relogioDoDespacho = Date.now();
    const despachadaEm = new Date(relogioDoDespacho).toISOString();
    const evidenciaEm = new Date(relogioDoDespacho + 1).toISOString();
    t.sessoes.push({ sessionId: r.sessionId!, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'codex',
      despachadaEm, promptPath: '', promptSha256: vinculo.promptSha256, verificada: true });
    gravarThread(p.dir, t);
    registrar(dir,t.id,'phase_dispatch',{ts:despachadaEm,fase:'GO',sessionId:r.sessionId!,runtime:'codex'});
    registrar(dir, t.id, 'session_sensor_registered', { fase: 'GO', sessionId: r.sessionId!,
      despachoEm: despachadaEm, controlador: r.controlador!, cwd: p.dir });
    registrar(dir,t.id,'claim_added',{ts:evidenciaEm,fase:'GO',sessionId:r.sessionId!,fonte:'ork sessions event',
      claim:'fixture-work',arquivo:'fixture',alegacao:'trabalho sintetico'});
    esperarCondicao(() => !!lerEstadoController(r.controlador!).processoEncerrado, 20000);
    const resultados = [0, 1, 2, 3].map(() => observarSessao(p.carregado, r.sessionId!));
    const eventos = lerLedger(dir);
    const phaseResults = eventos.filter(e => e.tipo === 'phase_result');
    assert.equal(phaseResults.length, 1);
    assert.equal(resultados.some(x => x.concluido), true);
    assert.equal(phaseResults[0].classificacao, 'fase_concluida');
    assert.equal(phaseResults[0].ok, true);
    assert.equal(phaseResults[0].exitCode, 0);
    assert.equal(phaseResults[0].exitCodeFonte, 'controller.close');
    assert.equal(phaseResults[0].duracaoFonte, 'controller.close');
    assert.equal((phaseResults[0].tokens as any).disponivel, true);
    assert.equal(phaseResults[0].fonteVencedora, 'rollout');
    assert.equal(fs.existsSync(path.join(sim.runtimeHome, 'recebido.jsonl')), false);
  } finally { sim.restaurar(); p.limpar(); fs.rmSync(sim.dir, { recursive: true, force: true }); }
});

test('CONTROLE-RM118-F2-ORFAO: o close nasce antes da leitura atrasada do recibo', () => {
  conferirOrdemDoClose();
});

test('RM118-F2-ORFAO: a fixture encerra worker e app-server depois da saída do processo de teste', async () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-verify-tmp-rm118-'));
  const dir = fs.mkdtempSync(path.join(raiz, 'ork-test-controller-'));
  const isolado = iniciarControllerIsolado(dir);
  const fechou = once(isolado.filho, 'close');
  let capturadas: IdentidadeProcesso[] = [];
  try {
    const recibo = await lerReciboController(isolado.recibo);
    capturadas = identidadesDoRecibo(recibo);
    assert.equal(capturadas.length, 2, 'worker e app-server têm identidade capturada nos spawns próprios');
    const [saida] = await fechou as [number | null, NodeJS.Signals | null];
    assert.equal(saida, 23, isolado.stderr());
    assert.equal(isolado.filho.signalCode, null, isolado.stderr());
    assert.equal(processoTerminou(isolado.identidade), true, 'o processo de teste saiu antes do fechamento normal');
    await esperarTerminoCapturado(capturadas);
    assert.equal(capturadas.some(id => !processoTerminou(id) && id.cwd.startsWith(dir)), false);

    const controle = controllerSimulado(fs.mkdtempSync(path.join(raiz, 'ork-test-controller-')));
    try {
      const despacho = controle.dispatch({ esperaMs: 20_000 });
      assert.equal(despacho.ok, true, despacho.erro);
      const estado = controle.estado(despacho);
      const ids = [estado.processoController, estado.processoRuntime]
        .filter((id): id is IdentidadeProcesso => id !== undefined);
      assert.equal(controle.encerrar(despacho).ok, true);
      await esperarTerminoCapturado(ids);
    } finally { controle.restaurar(); }
  } finally {
    guardiaoCapturado(capturadas);
    if (!processoTerminou(isolado.identidade)) {
      try { process.kill(isolado.identidade.pid, 'SIGKILL'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    }
    fs.rmSync(raiz, { recursive: true, force: true });
  }
});

test('espera requestUserInput autenticada e viva não termina, inclusive além de 600000 ms', () => {
  const p = fixtureControlador({ estado: 'blocked', bloqueio: JSON.stringify(['turn-1', 0, 'item-0', 'a'.repeat(64)]),
    perguntaNativa: { sha256: 'a'.repeat(64) } }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    assert.equal(p.run(700000).concluido, false);
    assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 0);
    assert.equal(p.eventos().filter(e => e.tipo === 'sessao_morta').length, 0);
    console.log(JSON.stringify({ esperaHumanaMs: 700000, resultados: 0 }));
  } finally { p.limpar(); }
});

test('completed sem close conserva null e não termina; exit 23 nunca passa', () => {
  const semClose = fixtureControlador({ estado: 'completed', terminal: terminalNativo }, rolloutCompleto);
  try {
    assert.equal(semClose.run(2000).concluido, false);
    assert.equal(semClose.eventos().filter(e => e.tipo === 'phase_result').length, 0);
  } finally { semClose.limpar(); }
  const naoZero = fixtureControlador({ estado: 'completed', terminal: terminalNativo,
    processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 23, signal: null } }, rolloutCompleto, { vivo: false });
  try {
    assert.equal(naoZero.run(2000).classificacao, 'gate_blocked');
    const r = naoZero.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(r.exitCode, 23);
    assert.equal(r.exitCodeFonte, 'controller.close');
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'runtime.unavailable');
    console.log(JSON.stringify({ semClose: null, exit23: r.classificacao }));
  } finally { naoZero.limpar(); }
});

test('crash com EOF parcial e turno divergente ficam tipados, sem afirmar conclusão', () => {
  const parcial = fixtureControlador({ estado: 'unavailable',
    processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 23, signal: null } },
    [...rolloutBase, '{"type":"event_msg","payload":{"type":"turn.compl'], { vivo: false });
  try {
    assert.equal(parcial.run(2000).classificacao, 'gate_blocked');
    const r = parcial.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(r.motivo, 'runtime.unavailable');
    assert.equal(r.fonteVencedora, null);
    assert.equal(r.exitCode, 23);
  } finally { parcial.limpar(); }
  const outroTurno = fixtureControlador({ estado: 'completed',
    terminal: { ...terminalNativo, turnId: 'turn-9' },
    processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 0, signal: null } }, rolloutCompleto, { vivo: false });
  try {
    assert.equal(outroTurno.run(2000).classificacao, 'gate_blocked');
    const r = outroTurno.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(r.motivo, 'runtime.unavailable');
    assert.equal(r.ok, false);
    console.log(JSON.stringify({ eofParcial: 'runtime.unavailable', turnoDivergente: 'runtime.unavailable' }));
  } finally { outroTurno.limpar(); }
  // RM-075: task_complete do rollout fixado é a prova alternativa ao estado do controller.
  const semIdProprio = fixtureControlador({ estado: 'completed', terminal: terminalNativo,
    processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 0, signal: null } },
    [linha({ type: 'session_meta', payload: { id: SID, cwd: '__CWD__' } }),
     linha({ type: 'event_msg', timestamp: new Date(BASE + 500).toISOString(), payload: { type: 'task_started' } }),
     linha({ type: 'event_msg', timestamp: new Date(BASE + 600).toISOString(), payload: { type: 'item.completed', item: { type: 'agent_message', text: 'Concluido.' } } }),
     linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(), payload: { type: 'task_complete', usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } })],
    { vivo: false });
  try {
    assert.equal(semIdProprio.run(2000).classificacao, 'fase_concluida');
    const r = semIdProprio.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(r.ok, true);
    assert.equal(r.motivo, null);
    assert.equal(r.fonte, 'rollout.task_complete');
    assert.equal(r.conclusaoNativa, true);
    assert.equal(r.exitCodeFonte, 'controller.close');
    console.log(JSON.stringify({ turnoSintetizado: r.classificacao, terminal: r.fonte }));
  } finally { semIdProprio.limpar(); }
});

test('silêncio de 600000 ms não é reiniciado por poll nem por restart do observador', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase, { vivo: false });
  try {
    for (const ms of [2000, 100000, 300000, 599999]) assert.equal(p.run(ms).concluido, false, String(ms));
    const fim = p.run(601000);
    assert.equal(fim.concluido, true);
    const r = p.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(r.classificacao, 'gate_blocked');
    assert.equal(r.motivo, 'runtime.unavailable');
    assert.equal(r.exitCode, null);
    assert.equal(r.exitCodeFonte, 'unavailable');
    assert.equal(p.run(900000).concluido, true);
    assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 1);
    console.log(JSON.stringify({ fronteiraMs: 600000, resultados: 1, exitCodeFonte: r.exitCodeFonte }));
  } finally { p.limpar(); }
});

test('fonte divergente do vínculo não fornece resultado e fica tipada no ledger', () => {
  const p = fixtureControlador({ estado: 'working' }, rolloutBase, { registro: () => ({ cwd: '/outro' }) });
  try {
    assert.throws(() => p.run(2000), /cwd do launch divergente/);
    assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 0);
    const erro = p.eventos().find(e => e.tipo === 'session_watcher_error')!;
    assert.equal(erro.motivo, 'runtime.unavailable');
  } finally { p.limpar(); }
  const semTerminal = fixtureControlador({ estado: 'completed',
    processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 0, signal: null } }, rolloutCompleto,
    { vivo: false, registro: () => ({ cwd: '/outro' }) });
  try {
    assert.throws(() => semTerminal.run(2000), /cwd do launch divergente/);
    assert.equal(semTerminal.eventos().filter(e => e.tipo === 'phase_result').length, 0);
  } finally { semTerminal.limpar(); }
  const mistura = fixtureControlador({ estado: 'working' }, rolloutBase, { registro: sessoes => ({ logPath: path.join(sessoes, 'fixture.codex.jsonl') }) });
  try {
    assert.throws(() => mistura.run(2000), /mistura controller e log supervisionado/);
    assert.equal(mistura.eventos().filter(e => e.tipo === 'phase_result').length, 0);
    console.log(JSON.stringify({ fonteDivergente: 0, misturaDeVariantes: 0 }));
  } finally { mistura.limpar(); }
});

const rolloutComTurno = (id: string) => [linha({ type: 'session_meta', payload: { id: SID, cwd: '__CWD__' } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 500).toISOString(), payload: { type: 'turn.started', turn_id: id } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 600).toISOString(), payload: { type: 'item.completed', item: { type: 'agent_message', text: 'Concluido.' } } }),
  linha({ type: 'token_usage_record', payload: { turn_id: id, turn_token_usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(), payload: { type: 'turn.completed', turn_id: id, usage: { input_tokens: 20, cached_input_tokens: 10, output_tokens: 4 } } })];
const rolloutSemProveniencia = [linha({ type: 'session_meta', payload: { id: SID, cwd: '__CWD__' } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 500).toISOString(), payload: { type: 'task_started' } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 600).toISOString(),
    payload: { type: 'item.completed', item: { type: 'agent_message', text: 'Concluido.' } } }),
  linha({ type: 'event_msg', timestamp: new Date(BASE + 700).toISOString(), payload: { type: 'turn.completed' } })];
const close0 = { processoEncerrado: { em: new Date(BASE + 800).toISOString(), code: 0, signal: null } };

test('sucesso do controller exige terminal nativo completed, correlação provada e close zero', () => {
  const p = fixtureControlador({ estado: 'completed', terminal: terminalNativo, ...close0 }, rolloutCompleto, { vivo: false });
  try {
    // Replay e concorrência sobre o mesmo despacho: exatamente um phase_result.
    const resultados = [0, 1, 2].map(() => p.run(2000));
    assert.equal(resultados.every(x => x.concluido), true);
    const eventos = p.eventos().filter(e => e.tipo === 'phase_result');
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0].classificacao, 'fase_concluida');
    assert.equal(eventos[0].ok, true);
    assert.equal(eventos[0].exitCode, 0);
    assert.equal(eventos[0].exitCodeFonte, 'controller.close');
    assert.equal(eventos[0].fonteVencedora, 'rollout');
    assert.equal(eventos[0].turnId, 'turn-1');
    console.log(JSON.stringify({ sucessoNativo: eventos[0].classificacao, phaseResults: eventos.length }));
  } finally { p.limpar(); }
});

test('RM-111: terminal Codex completo sem trabalho proprio recebe phase.no-work-evidence',()=>{
  const p=fixtureControlador({estado:'completed',terminal:terminalNativo,...close0},rolloutCompleto,
    {vivo:false,semTrabalho:true});
  try {
    assert.equal(p.run(2000).classificacao,'gate_blocked');
    const r=p.eventos().find(e=>e.tipo==='phase_result')!;
    assert.equal(r.motivo,'phase.no-work-evidence');assert.equal(r.ok,false);
    assert.equal((r.trabalhoDaSessao as {trabalho?:unknown}).trabalho,false);
  } finally {p.limpar();}
});

test('cada lacuna da prova nativa falha, exceto terminal ausente com trabalho e resposta final', () => {
  const casos: [string, Record<string, unknown>, string[], RegExp][] = [
    ['failed com close zero', { estado: 'completed', terminal: { ...terminalNativo, status: 'failed' }, ...close0 },
      rolloutCompleto, /status failed/],
    ['interrupted com close zero', { estado: 'completed', terminal: { ...terminalNativo, status: 'interrupted' }, ...close0 },
      rolloutCompleto, /status interrupted/],
    ['status desconhecido', { estado: 'completed', terminal: { ...terminalNativo, status: 'quase-pronto' }, ...close0 },
      rolloutCompleto, /status desconhecido/],
    ['terminal nativo ausente', { estado: 'completed', ...close0 }, rolloutCompleto, /terminal nativo ausente/],
    ['terminal nativo ausente com erro', { estado: 'completed', erro: 'falha de transporte', ...close0 },
      rolloutCompleto, /erro ou limitacao tipada/],
    ['terminal nativo ausente com limitação', { estado: 'completed',
      limitacao: { motivo: 'runtime.unavailable', codigo: 'quota', metodo: 'turn/create' }, ...close0 },
      rolloutCompleto, /erro ou limitacao tipada/],
    ['terminal nativo ausente com turno divergente', { estado: 'completed', turno: 'turn-9', ...close0 },
      rolloutCompleto, /turno do estado divergente do terminal observado/],
    ['terminal nativo ausente com turno nulo', { estado: 'completed', turno: null, ...close0 },
      rolloutCompleto, /turno do estado ausente/],
    ['terminal nativo ausente com id gerado', { estado: 'completed', turno: 'stream-1', ...close0 },
      rolloutSemProveniencia, /sem proveniencia explicita/],
    ['turno do estado divergente', { estado: 'completed', turno: 'turn-9', terminal: terminalNativo, ...close0 },
      rolloutCompleto, /turno do estado divergente/],
    ['estado com erro', { estado: 'completed', terminal: terminalNativo, erro: 'falha de transporte', ...close0 },
      rolloutCompleto, /erro ou limitacao tipada/],
    ['estado com limitação', { estado: 'completed', terminal: terminalNativo,
      limitacao: { motivo: 'runtime.unavailable', codigo: 'quota', metodo: 'turn/create' }, ...close0 },
      rolloutCompleto, /erro ou limitacao tipada/],
    ['id explícito stream-999 contra turn-1', { estado: 'completed', terminal: terminalNativo, ...close0 },
      rolloutComTurno('stream-999'), /turno observado divergente/],
  ];
  for (const [nome, estado, rollout, motivo] of casos) {
    const p = fixtureControlador(estado, rollout, { vivo: false });
    try {
      const recuperada = nome === 'terminal nativo ausente';
      assert.equal(p.run(2000).classificacao, recuperada ? 'fase_concluida' : 'gate_blocked', nome);
      const r = p.eventos().find(e => e.tipo === 'phase_result')!;
      assert.equal(r.classificacao, recuperada ? 'fase_concluida' : 'gate_blocked', nome);
      assert.equal(r.ok, recuperada, nome);
      assert.equal(r.motivo, recuperada ? null : 'runtime.unavailable', nome);
      if (!recuperada) assert.match(String(r.fonte), motivo, nome);
      assert.equal(r.fonteVencedora, recuperada ? 'rollout' : null, nome);
      assert.equal(r.confirmacaoRecuperada, recuperada, nome);
      assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 1, nome);
    } finally { p.limpar(); }
  }
  console.log(JSON.stringify({ lacunasRecusadas: casos.length }));
});

test('terminal nativo ausente não recupera terminal vencedor fora do rollout fixado', () => {
  const p = fixtureControlador({ estado: 'running' }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    const sensores = path.join(p.dirEstado, 'sensores');
    const cursorPath = path.join(sensores, fs.readdirSync(sensores)[0], 'cursor.json');
    const cursor = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
    const rollout = cursor.fontes.rollout;
    cursor.fontes.stream = { ...rollout, file: path.join(p.dirEstado, 'stream-legado.jsonl'),
      parser: { ...rollout.parser, turnoAberto: false, turnos: 1 },
      terminal: { classificacao: 'fase_concluida', motivo: null, turnId: 'turn-1', turnIdOrigem: 'explicito',
        timestamp: new Date(BASE + 900).toISOString(), numeroTurno: 1, timestampFonte: 'evento',
        fonte: 'stream.turn.completed', tokens: rollout.parser.tokens, duracaoMs: null, respostaFinal: 'Concluido.' } };
    fs.writeFileSync(cursorPath, JSON.stringify(cursor));
    fs.appendFileSync(p.roll, rolloutCompleto.slice(rolloutBase.length).join(''));
    const estadoPath = path.join(p.controlador, 'state.json');
    const estado = JSON.parse(fs.readFileSync(estadoPath, 'utf8'));
    p.escrever('state.json', { ...estado, estado: 'completed', ...close0 });
    assert.equal(p.run(3000).classificacao, 'gate_blocked');
    const resultado = p.eventos().find(e => e.tipo === 'phase_result')!;
    assert.equal(resultado.motivo, 'runtime.unavailable');
    assert.match(String(resultado.conclusaoNativaAusente), /fora do rollout fixado/);
    assert.equal(resultado.confirmacaoRecuperada, false);
  } finally { p.limpar(); }
});

test('linha compacted acima do bloco é descartada até a quebra pelo observador', () => {
  const compactada = linha({ type: 'compacted', timestamp: new Date(BASE + 550).toISOString(),
    payload: { message: 'x'.repeat(BLOCO_WATCH_BYTES + 1024) } });
  assert.ok(Buffer.byteLength(compactada) > BLOCO_WATCH_BYTES);
  const p = fixtureControlador({ estado: 'completed', terminal: terminalNativo, ...close0 },
    [...rolloutBase, compactada, ...rolloutCompleto.slice(rolloutBase.length)], { vivo: false });
  try {
    let resultado;
    for (let volta = 1; volta <= 8 && !resultado; volta++) {
      p.run(2000 + volta * 1000);
      resultado = p.eventos().find(e => e.tipo === 'phase_result');
    }
    assert.equal(resultado?.classificacao, 'fase_concluida');
    assert.equal(resultado?.motivo, null);
    assert.equal(resultado?.ok, true);
  } finally { p.limpar(); }
});


test('TC4: controller sem close recupera terminal completed com trabalho e resposta final', () => {
  for (const vivo of [true, false]) {
    const p = fixtureControlador({ estado: 'completed', terminal: terminalNativo }, rolloutCompleto, { vivo });
    try {
      assert.equal(p.run(2000).concluido, false);
      assert.equal(p.run(600999).concluido, false);
      assert.equal(p.run(601000).classificacao, 'fase_concluida');
      const r = p.eventos().find(e => e.tipo === 'phase_result')!;
      assert.equal(r.motivo, null);
      assert.equal(r.exitCode, null); assert.equal(r.ok, true);
      assert.equal(r.fonteVencedora, 'rollout');
      assert.equal(r.confirmacaoRecuperada, true);
      assert.equal(p.run(701000).concluido, true);
      assert.equal(p.eventos().filter(e => e.tipo === 'phase_result').length, 1);
    } finally { p.limpar(); }
  }
});

test('TC4: ruido nao renova prazo persistido entre polls do controller vivo', () => {
  const p = fixtureControlador({ estado: 'running' }, rolloutBase);
  try {
    assert.equal(p.run(2000).concluido, false);
    for (const ms of [200000, 400000, 600999]) {
      fs.appendFileSync(p.roll, linha({ type: 'desconhecido', timestamp: new Date(BASE + ms).toISOString() }));
      fs.utimesSync(p.roll, (BASE + ms) / 1000, (BASE + ms) / 1000);
      assert.equal(p.run(ms).concluido, false);
    }
    assert.equal(p.run(601000).classificacao, 'gate_blocked');
    assert.equal(p.eventos().find(e => e.tipo === 'phase_result')?.motivo, 'runtime.unavailable');
    assert.equal(p.eventos().filter(e => e.tipo === 'runtime_heartbeat').length, 1);
  } finally { p.limpar(); }
});

test('TC4: progresso reconhecido persiste e HITL suspende apenas enquanto autenticado', () => {
  const p = fixtureControlador({ estado: 'running' }, rolloutBase);
  try {
    p.run(2000);
    fs.appendFileSync(p.roll, linha({ type: 'event_msg', timestamp: new Date(BASE + 100000).toISOString(),
      payload: { type: 'agent_message', message: 'Trabalhando', turn_id: 'turn-1' } }));
    fs.utimesSync(p.roll, (BASE + 100000) / 1000, (BASE + 100000) / 1000);
    p.run(100000);
    const statePath = path.join(p.controlador, 'state.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    p.escrever('state.json', { ...state, estado: 'blocked',
      bloqueio: JSON.stringify(['turn-1', 0, 'item-0', 'a'.repeat(64)]), perguntaNativa: { sha256: 'a'.repeat(64) } });
    assert.equal(p.run(200000).concluido, false);
    assert.equal(p.run(900000).concluido, false);
    p.escrever('state.json', state);
    assert.equal(p.run(1000000).concluido, false);
    assert.equal(p.run(1499999).concluido, false);
    assert.equal(p.run(1500000).classificacao, 'gate_blocked');
  } finally { p.limpar(); }
});


for (const troca of ['inode', 'symlink', 'fifo', 'append'] as const) {
  test(`CK11: abertura consumidora confere descritor após snapshot (${troca})`, () => {
    const f = fixtureControlador({ estado: 'completed', terminal: terminalNativo,
      processoEncerrado: { em: new Date(BASE + 1500).toISOString(), code: 0, signal: null } }, rolloutBase);
    const nativoFs: typeof fs = require('node:fs');
    const abrir = nativoFs.openSync;
    let aberturas = 0, injetado = false;
    const inoOriginal = fs.statSync(f.roll).ino;
    const fifoPreparado = f.roll + '.fifo';
    if (troca === 'fifo') execFileSync('mkfifo', ['-m', '600', fifoPreparado]);
    try {
      nativoFs.openSync = ((file: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
        // Registro e snapshot já abriram descritores conferidos; a terceira é o cursor consumidor.
        // A prova task_complete integral só roda no caminho excepcional de snapshot perdido.
        if (file === f.roll && ++aberturas === 3) {
          injetado = true;
          const substituto = f.roll + '.substituto';
          if (troca === 'append') {
            fs.appendFileSync(f.roll, rolloutCompleto.slice(rolloutBase.length).join(''));
          } else {
            fs.writeFileSync(substituto, rolloutCompleto.join('').split('__CWD__').join(f.dir), { mode: 0o600 });
            fs.renameSync(f.roll, f.roll + '.original');
            if (troca === 'inode') fs.renameSync(substituto, f.roll);
            else if (troca === 'symlink') fs.symlinkSync(substituto, f.roll);
            else fs.renameSync(fifoPreparado, f.roll);
          }
        }
        return abrir(file, flags, mode);
      }) as typeof fs.openSync;
      if (troca === 'append') {
        assert.equal(f.run(2000).classificacao, 'fase_concluida');
        assert.equal(fs.statSync(f.roll).ino, inoOriginal);
        assert.equal(f.eventos().filter(e => e.tipo === 'phase_result' && e.ok === true).length, 1);
      } else {
        assert.throws(() => f.run(2000), /runtime.unavailable|ELOOP/);
        assert.equal(f.eventos().filter(e => e.tipo === 'phase_result').length, 0);
      }
      assert.equal(injetado, true, 'a troca deve ocorrer depois do sensor e antes da leitura consumidora');
    } finally { nativoFs.openSync = abrir; f.limpar(); }
  });
}
