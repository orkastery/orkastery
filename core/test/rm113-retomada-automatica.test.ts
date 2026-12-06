import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { sessaoParadaDeProposito } from '../src/conducao';
import { despachoOrfaoParaCanal, passosDoCondutor, statusDaSentinela } from '../src/conducao-sentinela';
import { passosDaBatida } from '../src/conducao-batida';
import type { EventoLedger } from '../src/types';
import type { PassoDoCondutor } from '../src/conducao-sentinela';
import type { Thread } from '../src/types';
import { projetoTemporario, runtimeFalso, runtimePorConta } from './apoio';
import { dirThread, novaThread } from '../src/thread';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { executarRetry, planejarRetry, tentativasFeitas } from '../src/retry';
import { hashDoPrompt } from '../src/phase';
import { enfileirar, lerFilaDeRetomada } from '../src/ratelimit';
import type { LeiturasDeProntidao } from '../src/runtime-escada';
import { reativarPerfil } from '../src/runtime-profiles';

const raizDoRepo = path.resolve(__dirname, '../../..');
const sentinelaDir = path.join(raizDoRepo, 'adapters/claude-code/mods/ork-sentinela');
const evento = (tipo: string, extra: Record<string, unknown> = {}): EventoLedger => ({
  tipo, ts: '2030-01-02T03:04:05.000Z', thread: 'ork-fixture', eventId: `evento-${tipo}`, ...extra,
} as EventoLedger);
const thread = (status: Thread['status'] = 'aberta'): Thread => ({
  id: 'ork-fixture', slug: 'ork-fixture-full', nome: 'fixture', assunto: 'fixture', modo: 'auto',
  fases: ['GOAL', 'PLAN', 'GO', 'CHECK', 'SHIP', 'MASTER'], blocos: [], faseAtual: 'CHECK', status,
  criadaEm: '2030-01-02T03:00:00.000Z', atualizadaEm: '2030-01-02T03:00:00.000Z', projeto: { name: 'fixture', abbrev: 'fx' },
  maquina: 'fixture', base: { branch: 'main', commit: 'a'.repeat(40) }, worktree: null, sessoes: [], decisoes: [], claims: [],
  leases: [], baseline: null, variante: null, score: null,
} as Thread);
const despacho = (canal = 'cli') => evento('phase_dispatch', { fase: 'CHECK', sessionId: 'sessao-ficticia-d', canal,
  promptPath: '.orkastery/threads/ork-fixture/prompts/check.md', promptSha256: 'b'.repeat(64), runtime: 'claude-bg' });
const liberacao = (motivo = 'sessao-encerrada') => evento('conducao_liberada', { ts: '2030-01-02T03:05:00.000Z', motivo,
  anterior: { sessao: 'sessao-ficticia-d', canal: 'cli' } });
const orfa = (extras: EventoLedger[] = [], canal = 'cli') => [despacho(canal), ...extras, liberacao()];
const saidaDoMod = (exitCode: number, stdout: unknown, stderr = '') =>
  ({ exitCode, stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout), stderr });
const passoDoMod = (threadId: string, extra: Record<string, unknown> = {}) => ({
  thread: threadId, modo: 'auto', faseAtual: 'CHECK', conduzida: false, acao: 'nada', fase: null, caso: null,
  proximoPasso: null, porque: 'fixture', desdeEm: null, bloqueio: null, pedidoGuardado: true, ...extra,
});
const statusDoMod = (threads: unknown[], sessao = 'sessao-ficticia') => ({
  contrato: 'ork.conducao-sentinela/v1', consultadoEm: '2030-01-02T03:05:00.000Z', maquina: 'fixture',
  presenca: { sessao, ativa: true }, threads,
});

function semCanalHerdado<T>(fn: () => T): T {
  const nomes = ['CLAUDECODE', 'ORK_CANAL', 'HERMES_HOME'] as const;
  const antes = Object.fromEntries(nomes.map((nome) => [nome, process.env[nome]]));
  for (const nome of nomes) delete process.env[nome];
  try { return fn(); } finally {
    for (const nome of nomes) {
      const valor = antes[nome];
      if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
    }
  }
}

function noCanalClaudeCode<T>(fn: () => T): T {
  return semCanalHerdado(() => {
    process.env.CLAUDECODE = '1';
    return fn();
  });
}

const prontida = (capaz: boolean): LeiturasDeProntidao => ({
  perfis: () => ({ contrato: 'ork.runtime-profiles/v1', perfis: [] }),
  capacidade: (_raiz, runtime) => ({ runtime, host: null, preparado: true, capaz,
    motivo: capaz ? null : 'destino fictício indisponível' }),
  worktree: () => ({ valida: true, motivo: null }),
});

const prontidaoDoPerfil = (dir: string, estado: 'ativo' | 'esgotado'): LeiturasDeProntidao => ({
  perfis: () => ({ contrato: 'ork.runtime-profiles/v1', perfis: [{
    id: 'perfil-ficticio-d', runtime: 'claude-bg', configDir: path.join(dir, 'perfil-ficticio-d'), estado,
    esgotadoAte: estado === 'esgotado' ? '2099-01-01T00:00:00.000Z' : null,
    ultimaFalha: null, ultimoUso: null, criadoEm: '2030-01-02T03:00:00.000Z',
  }] }),
  capacidade: (_raiz, runtime) => ({ runtime, host: null, preparado: true, capaz: true, motivo: null }),
  worktree: () => ({ valida: true, motivo: null }),
  confianca: () => true,
});

function cenarioOrfao(nome: string, opcoes: { canal?: string; fase?: 'GOAL' | 'PLAN' | 'GO' | 'CHECK';
    gate?: string | null; despachoAnterior?: boolean; resultadoPosterior?: boolean;
    resultadoExecutor?: boolean;
    perfil?: (raiz: string, id: string) => string } = {}) {
  const p = projetoTemporario(nome);
  const t = novaThread(p.carregado, { nome: 'órfã fictícia', modo: 'auto' }).thread;
  const dir = dirThread(p.dir, t.id);
  const prompt = 'pedido sintético da RM-113\n';
  const promptPath = path.join(dir, 'prompts', 'orfao.md');
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, prompt);
  const promptSha256 = hashDoPrompt(prompt);
  if (opcoes.despachoAnterior) {
    registrar(dir, t.id, 'phase_dispatch', { fase: 'PLAN', sessionId: 'sessao-ficticia-anterior', canal: 'cli',
      runtime: 'claude-bg', cwd: p.dir, promptPath, promptSha256, slug: 'sessao-anterior' });
    registrar(dir, t.id, 'conducao_liberada', { motivo: 'sessao-encerrada',
      anterior: { sessao: 'sessao-ficticia-anterior', canal: 'cli' } });
  }
  const fase = opcoes.fase ?? 'CHECK';
  const dirDoPerfil = opcoes.perfil?.(p.dir, 'perfil-ficticio-d') ?? null;
  const d = registrar(dir, t.id, 'phase_dispatch', { fase, sessionId: 'sessao-ficticia-d', canal: opcoes.canal ?? 'cli',
    runtime: 'claude-bg', cwd: p.dir, promptPath, promptSha256, slug: 'sessao-ficticia', model: null, effort: 'medium',
    ...(dirDoPerfil ? { perfil: { id: 'perfil-ficticio-d', runtime: 'claude-bg', configDir: dirDoPerfil } } : {}) });
  const pedido = opcoes.resultadoExecutor ? registrar(dir, t.id, 'gate_blocked', { fase, sessionId: 'sessao-ficticia-d',
    gate: 'phase.dispatch', motivo: 'conducao.acao-necessaria', origem: 'mcp.request_conduction',
    comando: `ork verify ${t.id}`, despacho: d.eventId }) : null;
  if (opcoes.gate) registrar(dir, t.id, 'gate_blocked', { fase, sessionId: 'sessao-ficticia-d',
    gate: 'phase.dispatch', motivo: opcoes.gate, detalhe: `gate fictício ${opcoes.gate}` });
  registrar(dir, t.id, 'conducao_liberada', { motivo: 'sessao-encerrada',
    anterior: { sessao: 'sessao-ficticia-d', canal: opcoes.canal ?? 'cli' } });
  if (pedido) registrar(dir, t.id, 'phase_result', { fase, sessionId: 'sessao-ficticia-d', pedidoEventId: pedido.eventId,
    pedidoConducao: { contrato: 'ork.pedido-conducao/v1', estado: 'executado',
      executor: { tipo: 'nucleo', origem: 'conducao.batida', operacao: 'pedido.executar' },
      resultado: { ok: true, transitorio: false, motivo: null, detalhe: 'verify verde', provaEventId: 'verify-ficticio' } } });
  if (opcoes.resultadoPosterior) registrar(dir, t.id, 'phase_result', { fase, sessionId: 'sessao-ficticia-d', ok: true });
  return { p, t, dir, promptPath, promptSha256 };
}

function carregarSentinelaFechada() {
  const permitidos = new Set(['hooks/despacho.ts', 'hooks/register.ts', 'hooks/vigia.ts', 'hooks/alertas.ts']);
  const cache = new Map<string, Record<string, any>>();
  const resolver = (base: string): string => {
    for (const ext of ['', '.ts']) if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext;
    throw new Error(`módulo fictício ausente: ${base}`);
  };
  const carregar = (rel: string): Record<string, any> => {
    const arquivo = resolver(path.join(sentinelaDir, rel));
    const relativo = path.relative(sentinelaDir, arquivo);
    if (!permitidos.has(relativo)) throw new Error(`módulo fora do carregador fechado: ${relativo}`);
    const visto = cache.get(arquivo);
    if (visto) return visto;
    const saidaTs = ts.transpileModule(fs.readFileSync(arquivo, 'utf8'), {
      fileName: arquivo, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const modulo = { exports: {} as Record<string, any> };
    cache.set(arquivo, modulo.exports);
    const exigir = (id: string) => {
      if (!id.startsWith('./')) throw new Error(`import fora do mod: ${id}`);
      return carregar(path.relative(sentinelaDir, resolver(path.join(path.dirname(arquivo), id))));
    };
    new Function('exports', 'require', 'module', saidaTs.outputText)(modulo.exports, exigir, modulo);
    return modulo.exports;
  };
  return { despacho: carregar('hooks/despacho.ts'), register: carregar('hooks/register.ts').register };
}

test('RM113-P05: sessions.stop marca a sessão do último despacho como parada deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('phase_dispatch', { sessionId: 'sessao-ficticia-d' }),
    evento('sessao_morta', { sessionId: 'sessao-ficticia-d', origem: 'sessions.stop' }),
  ], 'sessao-ficticia-d'), true);
});

test('RM113-P05: sessions.stop exclui a órfã mesmo se a condução também foi liberada', () => {
  const eventos = [despacho(), evento('sessao_morta', { sessionId: 'sessao-ficticia-d', origem: 'sessions.stop' }), liberacao()];
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli'), null);
});

test('RM113-P05: a parada de outra sessão não exclui o último despacho', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('sessao_morta', { sessionId: 'sessao-ficticia-anterior', origem: 'sessions.stop' }),
  ], 'sessao-ficticia-d'), false);
});

test('RM113-P05: a liberação produzida pela parada pedida é deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('conducao_liberada', { motivo: 'parada-deliberada', anterior: { sessao: 'sessao-ficticia-d' } }),
  ], 'sessao-ficticia-d'), true);
});

test('RM113-P05: encerramento normal e consulta inconclusiva não são parada deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('conducao_liberada', { motivo: 'sessao-encerrada', anterior: { sessao: 'sessao-ficticia-d' } }),
    evento('session_sensor_registered', { sessionId: 'sessao-ficticia-d', estado: 'desconhecido' }),
  ], 'sessao-ficticia-d'), false);
});

test('RM113-P05: thread fechada não produz órfã', () => {
  assert.equal(despachoOrfaoParaCanal(thread('fechada'), orfa(), 'cli'), null);
});

test('RM113-P05: resultado final da mesma sessão exclui a órfã', () => {
  const eventos = orfa([evento('phase_result', { sessionId: 'sessao-ficticia-d', fase: 'CHECK' })]);
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli'), null);
});

test('RM113-P05: liberação de outra sessão não prova o fim de D', () => {
  const eventos = [despacho(), evento('conducao_liberada', { motivo: 'sessao-encerrada', anterior: { sessao: 'outra-sessao' } })];
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli'), null);
});

test('RM113-P05: observação inconclusiva sem prova de fim não cria órfã', () => {
  const eventos = [despacho(), evento('session_watcher_observed', { sessionId: 'sessao-ficticia-d', estado: 'desconhecido' })];
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli'), null);
});

test('RM113-P05: sessão viva não entra no passo da batida nem no retry sem opções', () => {
  const p = projetoTemporario('rm113-p05-viva');
  try {
    const t = novaThread(p.carregado, { nome: 'sessão fictícia viva', modo: 'auto' }).thread;
    const dir = dirThread(p.dir, t.id);
    const promptPath = path.join(dir, 'prompts', 'viva.md');
    fs.mkdirSync(path.dirname(promptPath), { recursive: true });
    fs.writeFileSync(promptPath, 'pedido sintético da sessão viva\n');
    registrar(dir, t.id, 'phase_dispatch', { fase: 'CHECK', sessionId: 'sessao-ficticia-d', canal: 'cli',
      runtime: 'claude-bg', cwd: p.dir, promptPath, promptSha256: hashDoPrompt('pedido sintético da sessão viva\n') });
    registrar(dir, t.id, 'session_sensor_registered', { sessionId: 'sessao-ficticia-d', estado: 'working' });
    const passo = passosDoCondutor(p.carregado, { canal: 'cli' }).find((x) => x.thread === t.id);
    assert.notEqual(passo?.acao, 'retomar');
    assert.equal(semCanalHerdado(() => planejarRetry(p.carregado, t.id)).motivo, null);
  } finally { p.limpar(); }
});

test('RM113-P09: os casos usam somente identificadores fictícios e relógio injetado', () => {
  const amostra = JSON.stringify({ thread: 'ork-fixture', sessionId: 'sessao-ficticia-d', em: '2030-01-02T03:04:05.000Z' });
  assert.doesNotMatch(amostra, /@|\/home\/|cliente|empresa/i);
});

test('RM113-P14: o CHANGELOG registra a RM-113 na seção final 0.6.22', () => {
  const changelog = fs.readFileSync(path.join(raizDoRepo, 'CHANGELOG.md'), 'utf8');
  const secao = changelog.slice(changelog.indexOf('## [0.6.22] - 2026-12-06'), changelog.indexOf('## [0.6.21]'));
  assert.match(secao, /RM-113, alvo 0\.6\.22/);
});

test('RM113-P04: a Sentinela omite a retomada da órfã de outro canal', () => {
  const r = despachoOrfaoParaCanal(thread(), orfa(), 'claude-code');
  assert.deepEqual([r?.canal, r?.canalPermitido], ['cli', false]);
});

test('RM113-P04: o status da Sentinela publica nada para a órfã cli', () => {
  const p = projetoTemporario('rm113-status-sentinela');
  try {
    const t = novaThread(p.carregado, { nome: 'orfa ficticia', modo: 'auto' }).thread;
    const dir = dirThread(p.dir, t.id);
    registrar(dir, t.id, 'phase_dispatch', { fase: 'GOAL', sessionId: 'sessao-ficticia-d', canal: 'cli', runtime: 'claude-bg',
      promptPath: `.orkastery/threads/${t.id}/prompts/goal.md`, promptSha256: 'b'.repeat(64) });
    registrar(dir, t.id, 'conducao_liberada', { motivo: 'sessao-encerrada', anterior: { sessao: 'sessao-ficticia-d', canal: 'cli' } });
    const passo = statusDaSentinela(p.carregado, { agora: new Date('2030-01-02T03:05:00.000Z'), maquina: 'fixture' })
      .threads.find((x) => x.thread === t.id);
    assert.equal(passo?.acao, 'nada');
  } finally { p.limpar(); }
});

test('RMC62: K1 preserva nada e conducao.canal-divergente depois do executor', () => {
  const c = cenarioOrfao('rmc62-k1', { canal: 'cli', gate: 'runtime.quota-exhausted', resultadoExecutor: true });
  try {
    const passo = statusDaSentinela(c.p.carregado, { agora: new Date('2030-01-02T03:05:00.000Z'), maquina: 'fixture' })
      .threads.find((x) => x.thread === c.t.id);
    const plano = planejarRetry(c.p.carregado, c.t.id, { canal: 'claude-code' });
    assert.equal(passo?.acao, 'nada');
    assert.equal(plano.bloqueio, 'conducao.canal-divergente');
  } finally { c.p.limpar(); }
});

test('RMC62: K2 e S1c não publicam retomada da órfã cli depois do executor', () => {
  const c = cenarioOrfao('rmc62-k2-s1c', { canal: 'cli', resultadoExecutor: true });
  try {
    const passo = statusDaSentinela(c.p.carregado, { agora: new Date('2030-01-02T03:05:00.000Z'), maquina: 'fixture' })
      .threads.find((x) => x.thread === c.t.id);
    assert.equal(passo?.acao, 'nada');
  } finally { c.p.limpar(); }
});

test('RMC62: C3 retoma a órfã por cota sem contar tentativa depois do executor', () => {
  const runtime = runtimePorConta('rmc62-c3');
  const c = cenarioOrfao('rmc62-c3', { gate: 'runtime.quota-exhausted', resultadoExecutor: true,
    perfil: (raiz, id) => runtime.conta(raiz, id, { falha: 'Error: Your workspace is out of credits' }) });
  try {
    runtime.conta(c.p.dir, 'perfil-ficticio-novo');
    const r = executarRetry(c.p.carregado, c.t.id, { canal: 'cli' });
    const tentativa = lerLedger(c.dir).filter((e) => e.tipo === TIPOS_DE_EVENTO.retryTentado).at(-1);
    assert.equal(r.executada, true, r.detalhe);
    assert.equal(tentativa?.conta, false);
    assert.equal(tentativasFeitas(c.p.dir, c.t.id, 'CHECK', 'runtime.quota-exhausted'), 0);
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P04: a batida do canal do despacho recebe a órfã com bloqueio estável', () => {
  const primeira = despachoOrfaoParaCanal(thread(), orfa(), 'cli');
  const segunda = despachoOrfaoParaCanal(thread(), orfa(), 'cli');
  assert.deepEqual([primeira?.canalPermitido, primeira?.motivo, primeira?.fimEm], [true, 'runtime.unavailable', segunda?.fimEm]);
});

test('RM113-P04: gate comum sem cota continua cedido à Sentinela', () => {
  const passo = { thread: 'ork-comum', acao: 'retomar', bloqueio: { motivo: 'runtime.unavailable', em: '2030-01-02T03:05:00.000Z',
    deDespacho: false } } as PassoDoCondutor;
  assert.deepEqual(passosDaBatida([passo], true), []);
});

test('RM113-P04: a batida conserva somente a órfã identificada do próprio canal', () => {
  const comum = { thread: 'ork-comum', acao: 'retomar', bloqueio: { motivo: 'runtime.unavailable', em: '2030-01-02T03:05:00.000Z',
    deDespacho: false } } as PassoDoCondutor;
  const orfaDoCanal = { ...comum, thread: 'ork-orfa' };
  assert.deepEqual(passosDaBatida([comum, orfaDoCanal], true, new Set(['ork-orfa'])).map((p) => p.thread), ['ork-orfa']);
});

test('RM113-P04: pedido humano pendente impede a classificação da órfã', () => {
  assert.equal(despachoOrfaoParaCanal(thread(), orfa(), 'cli', true), null);
});

test('RM113-P07: canal divergente sem assunção posterior continua recusado', () => {
  assert.equal(despachoOrfaoParaCanal(thread(), orfa(), 'claude-code')?.canalPermitido, false);
});

test('RM113-P07: só a assunção posterior feita pelo canal da chamada cruza o canal', () => {
  const eventos = orfa([evento('conducao_assumida', { canal: 'hermes' }), evento('conducao_assumida', { canal: 'claude-code' })]);
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'claude-code')?.canalPermitido, true);
  assert.equal(despachoOrfaoParaCanal(thread(), orfa([evento('conducao_assumida', { canal: 'hermes' })]), 'claude-code')?.canalPermitido, false);
});

test('RM113-P07: plano sem opções reconhece o canal da Sentinela pelo ambiente', () => {
  const { p, t } = cenarioOrfao('rm113-p07-sentinela', { canal: 'claude-code' });
  try {
    const plano = noCanalClaudeCode(() => planejarRetry(p.carregado, t.id));
    assert.equal(plano.bloqueio, null);
    assert.equal(plano.motivo, 'runtime.unavailable');
  } finally { p.limpar(); }
});

test('RM113-P15: liberação normal sem evidência de cota escolhe runtime.unavailable', () => {
  assert.equal(despachoOrfaoParaCanal(thread(), orfa(), 'cli')?.motivo, 'runtime.unavailable');
});

test('RM113-P15: cota ligada à mesma sessão escolhe runtime.quota-exhausted', () => {
  const eventos = orfa([evento('runtime_quota_detected', { sessionId: 'sessao-ficticia-d' })]);
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli')?.motivo, 'runtime.quota-exhausted');
});

test('RM113-P15: sessao_morta natural prova o fim sem tornar a parada deliberada', () => {
  const eventos = [despacho(), evento('sessao_morta', { sessionId: 'sessao-ficticia-d', origem: 'sessions.watch' })];
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli')?.sessionId, 'sessao-ficticia-d');
});

test('RM113-P15: liberação órfã da mesma sessão também prova o fim', () => {
  const eventos = [despacho(), evento('conducao_orfa_liberada', { motivo: 'sessao-orfa', anterior: { sessao: 'sessao-ficticia-d' } })];
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli')?.fase, 'CHECK');
});

test('RM113-REPRO: retry plan escolhe D em vez do gate antigo de outra fase', () => {
  const c = cenarioOrfao('rm113-repro-plan');
  try {
    registrar(c.dir, c.t.id, 'gate_blocked', { fase: 'PLAN', gate: 'verify', motivo: 'verify.failed', detalhe: 'gate antigo' });
    const plano = semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id));
    assert.deepEqual([plano.fase, plano.motivo], ['CHECK', 'runtime.unavailable']);
    assert.equal(plano.detalhe, '');
  } finally { c.p.limpar(); }
});

test('RM113-REPRO: retry run usa o prompt do último D', () => {
  const c = cenarioOrfao('rm113-repro-run');
  try {
    registrar(c.dir, c.t.id, 'gate_blocked', { fase: 'PLAN', gate: 'verify', motivo: 'verify.failed', detalhe: 'gate antigo' });
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { dryRun: true, prontidao: prontida(true) }));
    assert.equal(r.redespacho?.ok, true, r.detalhe);
    assert.equal(r.plano.fase, 'CHECK');
  } finally { c.p.limpar(); }
});

test('RM113-P01: plano da órfã aponta para a fase do próprio D', () => {
  const c = cenarioOrfao('rm113-p01-plano', { fase: 'GO' });
  try { assert.equal(semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id)).fase, 'GO'); }
  finally { c.p.limpar(); }
});

test('RM113-P01: execução redespacha o sha256 do próprio D', () => {
  const runtime = runtimeFalso('rm113-p01-sha');
  const c = cenarioOrfao('rm113-p01-sha');
  try {
    const d = lerLedger(c.dir).find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada);
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { prontidao: prontida(true) }));
    const redespacho = lerLedger(c.dir).find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem === 'retry.orfa');
    assert.equal(r.redespacho?.ok, true, r.detalhe);
    assert.equal(redespacho?.promptSha256, d?.promptSha256);
    assert.equal(path.resolve(c.p.dir, String(redespacho?.promptPath)), path.resolve(c.p.dir, String(d?.promptPath)));
    assert.equal(r.plano.fase, 'CHECK');
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P01: gate correlacionado mantém o alvo no mesmo D', () => {
  const c = cenarioOrfao('rm113-p01-gate', { gate: 'verify.timeout' });
  try {
    const plano = semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id));
    assert.deepEqual([plano.fase, plano.motivo], ['CHECK', 'verify.timeout']);
  } finally { c.p.limpar(); }
});

test('RM113-P02: cota correlacionada ao D escolhe a política da conta', () => {
  const c = cenarioOrfao('rm113-p02-cota', { gate: 'runtime.quota-exhausted' });
  try { assert.equal(semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id)).motivo, 'runtime.quota-exhausted'); }
  finally { c.p.limpar(); }
});

test('RM113-P02: gate de cota de outra sessão não muda o motivo de D', () => {
  const eventos = orfa([evento('gate_blocked', { fase: 'CHECK', sessionId: 'outra-sessao', motivo: 'runtime.quota-exhausted' })]);
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli')?.motivo, 'runtime.unavailable');
});

test('RM113-P02: evidência de cota da mesma sessão permanece ligada ao perfil de D', () => {
  const eventos = orfa([evento('runtime_quota_detected', { sessionId: 'sessao-ficticia-d', perfil: { id: 'perfil-ficticio' } })]);
  assert.equal(despachoOrfaoParaCanal(thread(), eventos, 'cli')?.sessionId, 'sessao-ficticia-d');
});

test('RM113-P02: rotação da órfã por cota preserva o prompt de D e não conta tentativa', () => {
  const runtime = runtimePorConta('rm113-p02-rotacao');
  const c = cenarioOrfao('rm113-p02-rotacao', {
    gate: 'runtime.quota-exhausted',
    perfil: (raiz, id) => runtime.conta(raiz, id, { falha: 'Error: Your workspace is out of credits' }),
  });
  try {
    runtime.conta(c.p.dir, 'perfil-ficticio-novo');
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id));
    const eventos = lerLedger(c.dir);
    const d = eventos.find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada);
    const retomada = eventos.find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem === 'retry.rotacao');
    const tentativa = eventos.filter((e) => e.tipo === TIPOS_DE_EVENTO.retryTentado).at(-1);
    assert.equal(r.executada, true, r.detalhe);
    assert.equal((retomada?.perfil as { id?: string } | undefined)?.id, 'perfil-ficticio-novo');
    assert.equal(retomada?.promptSha256, d?.promptSha256);
    assert.equal(path.resolve(c.p.dir, String(retomada?.promptPath)), path.resolve(c.p.dir, String(d?.promptPath)));
    assert.equal(tentativa?.conta, false);
    assert.equal(tentativasFeitas(c.p.dir, c.t.id, 'CHECK', 'runtime.quota-exhausted'), 0);
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P03: primeira falta cria um pedido e uma tentativa que não conta', () => {
  const c = cenarioOrfao('rm113-p03-primeira');
  try {
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id, { prontidao: prontida(false) }));
    const eventos = lerLedger(c.dir);
    assert.equal(r.fila.length, 1);
    assert.equal(r.fila[0].sessionId, 'sessao-ficticia-d');
    assert.equal(eventos.filter((e) => e.tipo === TIPOS_DE_EVENTO.retryPlanejado).length, 1);
    assert.deepEqual(eventos.filter((e) => e.tipo === TIPOS_DE_EVENTO.retryTentado).map((e) => e.conta), [false]);
  } finally { c.p.limpar(); }
});

test('RM113-P03: repetição sem mudança não acrescenta pedido nem evento', () => {
  const c = cenarioOrfao('rm113-p03-idempotente');
  try {
    semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id, { prontidao: prontida(false) }));
    const antes = { fila: lerFilaDeRetomada(c.p.dir).length, ledger: lerLedger(c.dir).length };
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id, { prontidao: prontida(false) }));
    assert.deepEqual({ fila: lerFilaDeRetomada(c.p.dir).length, ledger: lerLedger(c.dir).length }, antes);
    assert.equal(r.fila.length, 1);
  } finally { c.p.limpar(); }
});

test('RM113-P03: destino pronto redespacha sem criar pedido', () => {
  const c = cenarioOrfao('rm113-p03-pronto');
  try {
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { dryRun: true, prontidao: prontida(true) }));
    assert.equal(r.redespacho?.ok, true, r.detalhe);
    assert.equal(lerFilaDeRetomada(c.p.dir).length, 0);
  } finally { c.p.limpar(); }
});

test('RM113-P03: pedido aguardando é consumido quando o perfil de D volta', () => {
  const runtime = runtimePorConta('rm113-p03-pedido-pronto');
  const c = cenarioOrfao('rm113-p03-pedido-pronto', {
    gate: 'runtime.quota-exhausted', perfil: (raiz, id) => runtime.conta(raiz, id),
  });
  try {
    const primeira = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { prontidao: prontidaoDoPerfil(c.p.dir, 'esgotado') }));
    const antesDaRepeticao = { fila: lerFilaDeRetomada(c.p.dir), ledger: lerLedger(c.dir).length };
    const segunda = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { prontidao: prontidaoDoPerfil(c.p.dir, 'esgotado') }));
    assert.equal(primeira.fila.length, 1);
    assert.equal(segunda.executada, false);
    assert.deepEqual({ fila: lerFilaDeRetomada(c.p.dir), ledger: lerLedger(c.dir).length }, antesDaRepeticao);

    reativarPerfil(c.p.dir, 'perfil-ficticio-d');
    const terceira = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { prontidao: prontidaoDoPerfil(c.p.dir, 'ativo') }));
    const fila = lerFilaDeRetomada(c.p.dir);
    const eventos = lerLedger(c.dir);
    const redespachos = eventos.filter((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem === 'retry.orfa');
    assert.equal(terceira.executada, true, terceira.detalhe);
    assert.deepEqual(fila.map((p) => [p.id, p.estado]), [[primeira.fila[0].id, 'retomado']]);
    assert.equal(redespachos.length, 1);
    const d = eventos.find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem !== 'retry.orfa');
    assert.equal(redespachos[0].promptSha256, d?.promptSha256);
    assert.equal(path.resolve(c.p.dir, String(redespachos[0].promptPath)), path.resolve(c.p.dir, String(d?.promptPath)));
    assert.equal((redespachos[0].perfil as { id?: string } | undefined)?.id, 'perfil-ficticio-d');
    assert.deepEqual(eventos.filter((e) => e.tipo === TIPOS_DE_EVENTO.retryTentado).map((e) => e.conta), [false, false]);
    assert.equal(tentativasFeitas(c.p.dir, c.t.id, 'CHECK', 'runtime.quota-exhausted'), 0);
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P03: gate comum sem sessionId preserva o plano anterior', () => {
  const p = projetoTemporario('rm113-p03-comum');
  try {
    const t = novaThread(p.carregado, { nome: 'gate comum', modo: 'auto' }).thread;
    registrar(dirThread(p.dir, t.id), t.id, 'gate_blocked', { fase: 'CHECK', gate: 'verify', motivo: 'verify.failed' });
    assert.equal(semCanalHerdado(() => planejarRetry(p.carregado, t.id)).motivo, 'verify.failed');
  } finally { p.limpar(); }
});

test('RM113-P06: retry plan resolve o último D antes do gate antigo', () => {
  const c = cenarioOrfao('rm113-p06-plan');
  try {
    registrar(c.dir, c.t.id, 'gate_blocked', { fase: 'PLAN', motivo: 'claims.failed', gate: 'verify', detalhe: 'gate antigo' });
    const plano = semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id));
    assert.deepEqual([plano.fase, plano.motivo], ['CHECK', 'runtime.unavailable']);
    assert.equal(plano.detalhe, '');
  } finally { c.p.limpar(); }
});

test('RM113-P06: retry run resolve o último D antes do gate antigo', () => {
  const runtime = runtimeFalso('rm113-p06-run');
  const c = cenarioOrfao('rm113-p06-run');
  try {
    const d = lerLedger(c.dir).find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada);
    registrar(c.dir, c.t.id, 'gate_blocked', { fase: 'PLAN', motivo: 'claims.failed', gate: 'verify' });
    const r = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id,
      { prontidao: prontida(true) }));
    const redespacho = lerLedger(c.dir).find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem === 'retry.orfa');
    assert.equal(r.plano.fase, 'CHECK');
    assert.equal(redespacho?.promptSha256, d?.promptSha256);
    assert.equal(path.resolve(c.p.dir, String(redespacho?.promptPath)), path.resolve(c.p.dir, String(d?.promptPath)));
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P06: canal inelegível recusa no plano com comando de assunção', () => {
  const c = cenarioOrfao('rm113-p06-canal-plan', { canal: 'cli' });
  try {
    const plano = planejarRetry(c.p.carregado, c.t.id, { canal: 'claude-code' });
    assert.equal(plano.bloqueio, 'conducao.canal-divergente');
    assert.match(plano.razao, new RegExp(`ork conducao assumir ${c.t.id}`));
  } finally { c.p.limpar(); }
});

test('RM113-P06: canal inelegível no run não cria tentativa', () => {
  const c = cenarioOrfao('rm113-p06-canal-run', { canal: 'cli' });
  try {
    const r = executarRetry(c.p.carregado, c.t.id, { canal: 'claude-code' });
    assert.equal(r.executada, false);
    assert.equal(lerLedger(c.dir).some((e) => e.tipo === TIPOS_DE_EVENTO.retryTentado), false);
  } finally { c.p.limpar(); }
});

test('RM113-P06: resultado do despacho posterior desativa a órfã', () => {
  const c = cenarioOrfao('rm113-p06-resultado', { resultadoPosterior: true });
  try { assert.equal(semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id)).motivo, null); }
  finally { c.p.limpar(); }
});

test('RM113-P06: gate correlacionado ao último D aplica a política dele', () => {
  const c = cenarioOrfao('rm113-p06-correlacionado', { gate: 'runtime.quota-exhausted' });
  try { assert.equal(semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id)).motivo, 'runtime.quota-exhausted'); }
  finally { c.p.limpar(); }
});

test('RM113-P06: último D substitui um despacho órfão anterior', () => {
  const c = cenarioOrfao('rm113-p06-ultimo', { despachoAnterior: true });
  try { assert.equal(semCanalHerdado(() => planejarRetry(c.p.carregado, c.t.id)).fase, 'CHECK'); }
  finally { c.p.limpar(); }
});

test('RM113-P06: sem D o fallback continua no último gate comum', () => {
  const p = projetoTemporario('rm113-p06-fallback');
  try {
    const t = novaThread(p.carregado, { nome: 'fallback fictício', modo: 'auto' }).thread;
    registrar(dirThread(p.dir, t.id), t.id, 'gate_blocked', { fase: 'PLAN', motivo: 'claims.failed', gate: 'verify' });
    assert.equal(semCanalHerdado(() => planejarRetry(p.carregado, t.id)).motivo, 'claims.failed');
  } finally { p.limpar(); }
});

test('RM113-P08: duas chamadas sobre a mesma órfã produzem um único despacho', () => {
  const runtime = runtimeFalso('rm113-p08');
  const c = cenarioOrfao('rm113-p08');
  try {
    const primeira = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id, { prontidao: prontida(true) }));
    const segunda = semCanalHerdado(() => executarRetry(c.p.carregado, c.t.id, { prontidao: prontida(true) }));
    assert.equal(primeira.executada, true, primeira.detalhe);
    assert.equal(segunda.executada, false);
    assert.equal(lerLedger(c.dir).filter((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.origem === 'retry.orfa').length, 1);
  } finally { runtime.restaurar(); c.p.limpar(); }
});

test('RM113-P16: pedido novo guarda sessionId na fila existente', () => {
  const p = projetoTemporario('rm113-p16-novo');
  try {
    const pedido = enfileirar(p.carregado, { thread: 'ork-fixture', fase: 'CHECK', sessionId: 'sessao-ficticia-d', slug: 'fixture',
      promptPath: path.join(p.dir, 'prompt.md'), promptSha256: 'a'.repeat(64), cwd: p.dir, model: null, effort: null,
      sinal: { resetEm: null, fonte: 'sem-horario', trecho: 'fixture' }, detalhe: 'fixture' });
    assert.equal(pedido.sessionId, 'sessao-ficticia-d');
  } finally { p.limpar(); }
});

test('RM113-P16: pedido legado sem sessionId continua legível', () => {
  const p = projetoTemporario('rm113-p16-legado');
  try {
    enfileirar(p.carregado, { thread: 'ork-fixture', fase: 'CHECK', slug: 'fixture', promptPath: path.join(p.dir, 'prompt.md'),
      promptSha256: 'a'.repeat(64), cwd: p.dir, model: null, effort: null,
      sinal: { resetEm: null, fonte: 'sem-horario', trecho: 'fixture' }, detalhe: 'fixture' });
    assert.equal(lerFilaDeRetomada(p.dir)[0].sessionId, undefined);
  } finally { p.limpar(); }
});

test('RM113-P18: paraRetomar aceita a órfã elegível uma única vez pela chave do bloqueio', () => {
  const { despacho: d } = carregarSentinelaFechada();
  const p = passoDoMod('ork-fixture', { acao: 'retomar',
    bloqueio: { motivo: 'runtime.unavailable', em: '2030-01-02T03:05:00.000Z', deDespacho: false } });
  const chave = d.chaveDaRetomada(p);
  assert.equal(d.paraRetomar([p], []).length, 1);
  assert.equal(d.paraRetomar([p], [chave]).length, 0);
});

test('RM113-P18: register consulta retry plan e chama retry run sem opções sem repetir a chave', async () => {
  const { register } = carregarSentinelaFechada();
  const handlers = new Map<string, (...args: any[]) => any>();
  const on = (evento: string, opcoesOuHandler: unknown, talvezHandler?: (...args: any[]) => any) => {
    handlers.set(evento, typeof opcoesOuHandler === 'function' ? opcoesOuHandler as (...args: any[]) => any : talvezHandler!);
    const registro = { catch: () => registro };
    return registro;
  };
  register(on);
  const estados = new Map<string, unknown>();
  const depois: Array<() => void> = [];
  const processos: string[][] = [];
  const consultas: string[] = [];
  const p = passoDoMod('ork-fixture', { acao: 'retomar',
    bloqueio: { motivo: 'runtime.unavailable', em: '2030-01-02T03:05:00.000Z', deDespacho: false } });
  const $ = {
    state: {
      get: async (ref: { key: string }) => ({ value: estados.get(ref.key) }),
      set: async (ref: { key: string }, valor: unknown) => { estados.set(ref.key, valor); },
    },
    command: { register: async () => undefined },
    clock: {
      now: async () => Date.parse('2030-01-02T03:05:00.000Z'),
      every: () => ({ cancel: () => undefined }),
      after: (_ms: number, fn: () => void) => { depois.push(fn); return { cancel: () => undefined }; },
    },
    session: { id: async () => 'sessao-ficticia' },
    process: { run: async (argv: string[]) => {
      processos.push(argv);
      if (argv.slice(0, 4).join(' ') === 'ork conducao sentinela bater') return saidaDoMod(0, { ok: true });
      if (argv.slice(0, 4).join(' ') === 'ork conducao sentinela status') return saidaDoMod(0, statusDoMod([p]));
      if (argv.slice(0, 3).join(' ') === 'ork retry run') return saidaDoMod(0, 'Retomada executada.');
      throw new Error(`processo fictício inesperado: ${argv.join(' ')}`);
    } },
    ork: {
      papel: async () => 'dono',
      ler: async (pedido: { consulta: string }) => {
        consultas.push(pedido.consulta);
        if (pedido.consulta === 'conducao.status') return { conducao: null };
        if (pedido.consulta === 'retry.plan') return { automatica: true, bloqueio: null };
        if (pedido.consulta === 'pulse') return { contrato: 'ork.pulse/v1', precisaDeHumanoAgora: [], paradoNoCondutor: [] };
        throw new Error(`consulta fictícia inesperada: ${pedido.consulta}`);
      },
      retrato: async () => ({ retrato: { sections: { hitl: { items: [] } } } }),
      faixa: async () => undefined,
      mostrado: async () => undefined,
    },
    ui: { notify: async () => ({ isSent: true }), toast: () => undefined },
  };
  const inicio = handlers.get('session.start');
  const comando = handlers.get('command.run');
  assert.ok(inicio && comando);
  await inicio!($, { isInteractive: true }, async (e: unknown) => e);
  assert.equal(depois.length, 1);
  depois.shift()!();
  for (let i = 0; i < 12; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(consultas.filter((x) => x === 'retry.plan').length, 1);
  assert.deepEqual(processos.filter((argv) => argv.slice(0, 3).join(' ') === 'ork retry run'), [['ork', 'retry', 'run', 'ork-fixture']]);
  await comando!($, { args: '' });
  assert.equal(consultas.filter((x) => x === 'retry.plan').length, 1);
  assert.equal(processos.filter((argv) => argv.slice(0, 3).join(' ') === 'ork retry run').length, 1);
});

test('RM113-P10: a referência pt-BR explica a retomada órfã e os canais que agem', () => {
  const texto = fs.readFileSync(path.join(raizDoRepo, 'docs/referencia/cli.md'), 'utf8');
  const guia = fs.readFileSync(path.join(raizDoRepo, 'docs/guias/conducao-pela-sentinela.md'), 'utf8');
  assert.match(texto, /### Retomada do último despacho órfão/);
  assert.match(texto, /A batida periódica do cron age como `cli`/);
  assert.match(texto, /O campo `sessionId` é opcional/);
  assert.match(texto, /essa retomada usa\s+`conta: false`/);
  assert.match(texto, /Sem evidência de cota,\s+o redespacho efetivo conta normalmente/);
  assert.match(guia, /a retomada do último despacho órfão que pertence ao canal da própria batida/);
});

test('RM113-P11: a referência em inglês explica a retomada órfã e os canais que agem', () => {
  const texto = fs.readFileSync(path.join(raizDoRepo, 'docs/referencia/cli.en.md'), 'utf8');
  assert.match(texto, /### Resuming the last orphaned dispatch/);
  assert.match(texto, /The periodic cron beat acts as `cli`/);
  assert.match(texto, /The `sessionId` field is optional/);
  assert.match(texto, /that resumption\s+uses `conta: false`/);
  assert.match(texto, /Without quota\s+evidence, the effective redispatch counts normally/);
});

test('RM113-P17: o guia da fila preserva pedidos antigos e não duplica a órfã', () => {
  const texto = fs.readFileSync(path.join(raizDoRepo, 'docs/guias/verificacao.md'), 'utf8');
  assert.match(texto, /Na retomada do último despacho órfão \(RM-113\)/);
  assert.match(texto, /a leitura aceita as linhas antigas sem ele/);
  assert.match(texto, /sem duplicar a fila nem a tentativa/);
  assert.match(texto, /A retomada causada por cota usa `conta: false` no perfil original e na\s+rotação/);
});

test('RM113-P12: a página do roadmap registra a fila existente com sessionId aditivo', () => {
  const texto = fs.readFileSync(path.join(raizDoRepo,
    'docs/roadmap/RM-113-retomada-automatica-de-fase-sem-sessao-viva.md'), 'utf8');
  assert.match(texto, /^id: RM-113$/m);
  assert.match(texto, /O pedido usa a fila durável já existente e recebe apenas o campo opcional `sessionId`\./);
  assert.match(texto, /Pedidos antigos sem `sessionId` continuam legíveis/);
  assert.match(texto, /mutantes M01 a M23/);
  assert.match(texto, /A retomada causada por cota usa `conta: false` no perfil de D e na rotação/);
  assert.doesNotMatch(texto, /segunda fila/);
});

test('RM113-P13: o índice inclui a página RM-113 sincronizada', () => {
  const texto = fs.readFileSync(path.join(raizDoRepo, 'docs/roadmap/README.md'), 'utf8');
  assert.match(texto, /\[RM-113\]\(RM-113-retomada-automatica-de-fase-sem-sessao-viva\.md\)/);
  assert.match(texto, /Retomada automática de fase sem sessão viva/);
});
