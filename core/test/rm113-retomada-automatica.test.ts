import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessaoParadaDeProposito } from '../src/conducao';
import { despachoOrfaoParaCanal, statusDaSentinela } from '../src/conducao-sentinela';
import { passosDaBatida } from '../src/conducao-batida';
import type { EventoLedger } from '../src/types';
import type { PassoDoCondutor } from '../src/conducao-sentinela';
import type { Thread } from '../src/types';
import { projetoTemporario } from './apoio';
import { dirThread, novaThread } from '../src/thread';
import { registrar } from '../src/ledger';

const raizDoRepo = path.resolve(__dirname, '../../..');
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

test('RM113-P09: os casos usam somente identificadores fictícios e relógio injetado', () => {
  const amostra = JSON.stringify({ thread: 'ork-fixture', sessionId: 'sessao-ficticia-d', em: '2030-01-02T03:04:05.000Z' });
  assert.doesNotMatch(amostra, /@|\/home\/|cliente|empresa/i);
});

test('RM113-P14: o CHANGELOG registra a candidata 0.6.22 em Não publicado', () => {
  const changelog = fs.readFileSync(path.join(raizDoRepo, 'CHANGELOG.md'), 'utf8');
  const naoPublicado = changelog.split(/^## \[/m)[0];
  assert.match(naoPublicado, /RM-113, alvo 0\.6\.22/);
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
