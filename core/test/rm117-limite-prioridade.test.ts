/**
 * RM-117: limite de sessoes vivas por perfil e prioridade entre threads (issue #326, item 5).
 *
 * Prova hermetica (C8): registro de perfis num projeto temporario, registro compartilhado de contas na pasta isolada
 * do `apoio` (`ORK_CONTAS_DIR`), sessoes e adaptadores falsos e relogio fixo. Nenhum caso le perfil, projeto ou sessao
 * reais da maquina nem abre runtime.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { projetoTemporario } from './apoio';
import {
  adicionarPerfil, CONTRATO_PERFIS, definirLimiteDoPerfil, lerPerfis, LIMITE_SESSOES_MAXIMO, POLITICA_PADRAO,
  proximoPerfilPorCarga, StoreDePerfis, validarStore, vagaDoPerfil,
} from '../src/runtime-profiles';
import { ConsultaDeContas, leiturasDosPerfis } from '../src/sessoes-contas';
import { lerLedger, TIPO_PRIORIDADE_ALTERADA } from '../src/ledger';
import { alterarPrioridade, dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { prioridadeDaThread } from '../src/types';

const AGORA = '2026-12-08T12:00:00.000Z';
const AGORA_MS = Date.parse(AGORA);

function perfilLegado(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, runtime: 'codex', codexHome: `/contas-ficticias/${id}`, estado: 'ativo', esgotadoAte: null,
    ultimaFalha: null, ultimoUso: null, criadoEm: '2026-10-01T00:00:00.000Z', ...extra };
}

/** Consulta falsa: cada conta devolve as sessoes e as fontes do roteiro, sem tocar runtime nenhum. */
function consultaFalsa(roteiro: Record<string, { vivas: string[]; ok: boolean }>, chamadas: string[] = []): ConsultaDeContas {
  return ((_raiz, opcoes = {}) => {
    const conta = opcoes.contas![0];
    const id = conta.perfil!.id;
    chamadas.push(id);
    const r = roteiro[id] ?? { vivas: [], ok: true };
    return {
      contas: opcoes.contas!,
      fontes: [{ origem: `fixture (perfil ${id})`, ok: r.ok, detalhe: r.ok ? '' : 'fonte inconclusiva da fixture' }],
      sessoes: r.vivas.map((sessionId) => ({ sessionId, cwd: '/projeto-ficticio', state: 'working', runtime: conta.runtime,
        perfil: id, perfilEstado: 'ativo' as const, fantasma: false, viva: true })),
    };
  }) as ConsultaDeContas;
}

function contaNoProjeto(raiz: string, id: string): string {
  const dir = path.join(raiz, 'contas', id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  adicionarPerfil(raiz, { id, runtime: 'codex', dir }, AGORA);
  return dir;
}

// ---------------------------------------------------------------------------
// T1: contrato do limite e fonte conclusiva de sessoes.
// ---------------------------------------------------------------------------

test('RM117-P04 caso 1: registro legado sem limite continua legivel e sai igual, sem campo novo', () => {
  const legado = { contrato: CONTRATO_PERFIS, perfis: [perfilLegado('legado-a'), perfilLegado('legado-b')] };
  const lido = validarStore(JSON.parse(JSON.stringify(legado)));
  assert.deepEqual(JSON.parse(JSON.stringify(lido)), legado, 'o JSON do registro legado nao ganha campo');
  assert.ok(lido.perfis.every(p => !Object.prototype.hasOwnProperty.call(p, 'limiteSessoesVivas')));
  const comLimite = validarStore({ contrato: CONTRATO_PERFIS, perfis: [perfilLegado('limitado', { limiteSessoesVivas: 2 })] });
  assert.equal(comLimite.perfis[0].limiteSessoesVivas, 2);
  assert.deepEqual(Object.keys(comLimite.perfis[0]).filter(k => !Object.keys(perfilLegado('x')).includes(k)), ['limiteSessoesVivas'],
    'o limite e o unico campo aditivo');
});

test('RM117-P04 caso 2: perfil sem limite preserva o rodizio por carga anterior', () => {
  const store = validarStore({ contrato: CONTRATO_PERFIS, perfis: [
    perfilLegado('carga-a', { ultimoUso: '2026-10-01T05:00:00.000Z' }), perfilLegado('carga-b')] });
  const politica = { ...POLITICA_PADRAO, distribuir: 'carga' as const };
  const carga = new Map([['carga-a', 7], ['carga-b', 9]]);
  assert.equal(proximoPerfilPorCarga(store, 'codex', politica, carga, { agoraMs: AGORA_MS })?.id, 'carga-a',
    'menor carga vence, mesmo com muitas sessoes vivas, quando nenhum perfil tem limite');
  for (const p of store.perfis) assert.equal(vagaDoPerfil(p, { ocupadas: 99, completa: true }), 'sem-limite');
});

test('RM117-P04 caso 3: limite fora do contrato e recusado no registro e na gravacao', () => {
  for (const ruim of [0, -1, 1.5, '2', null, LIMITE_SESSOES_MAXIMO + 1]) {
    assert.throws(() => validarStore({ contrato: CONTRATO_PERFIS, perfis: [perfilLegado('ruim', { limiteSessoesVivas: ruim })] }),
      /runtime\.profiles\.invalid/, `valor ${String(ruim)} recusado`);
  }
  const p = projetoTemporario('rm117-p04-gravacao');
  try {
    contaNoProjeto(p.dir, 'gravado');
    assert.throws(() => definirLimiteDoPerfil(p.dir, 'gravado', 0), /runtime\.profiles\.invalid/);
    assert.equal(definirLimiteDoPerfil(p.dir, 'gravado', 2).limiteSessoesVivas, 2);
    assert.equal(lerPerfis(p.dir).perfis[0].limiteSessoesVivas, 2);
    definirLimiteDoPerfil(p.dir, 'gravado', null);
    assert.equal(Object.prototype.hasOwnProperty.call(lerPerfis(p.dir).perfis[0], 'limiteSessoesVivas'), false,
      'retirar o limite devolve o registro legado');
  } finally { p.limpar(); }
});

test('RM117-P04 caso 4: fonte inconclusiva sem limite preserva o comportamento anterior', () => {
  const semLimite = perfilLegado('sem-limite') as { limiteSessoesVivas?: number };
  assert.equal(vagaDoPerfil(semLimite, { ocupadas: 0, completa: false }), 'sem-limite');
  assert.equal(vagaDoPerfil(semLimite, null), 'sem-limite');
  assert.equal(vagaDoPerfil({ limiteSessoesVivas: 2 }, { ocupadas: 1, completa: true }), 'livre');
  assert.equal(vagaDoPerfil({ limiteSessoesVivas: 2 }, { ocupadas: 2, completa: true }), 'cheio');
});

test('RM117-P08 caso 1: leitura hermetica; fonte inconclusiva nunca vale zero e recusa perfil com limite', () => {
  const isolada = process.env.ORK_CONTAS_DIR ?? '';
  assert.ok(isolada.startsWith(fs.realpathSync(os.tmpdir())) || isolada.startsWith(os.tmpdir()),
    'o registro compartilhado de contas e a pasta isolada do teste');
  const p = projetoTemporario('rm117-p08');
  try {
    contaNoProjeto(p.dir, 'conclusiva');
    contaNoProjeto(p.dir, 'parcial');
    definirLimiteDoPerfil(p.dir, 'parcial', 2);
    const chamadas: string[] = [];
    const leituras = leiturasDosPerfis(p.dir, 'codex', { agoraMs: AGORA_MS,
      consultar: consultaFalsa({ conclusiva: { vivas: ['s-1', 's-2', 's-1'], ok: true }, parcial: { vivas: [], ok: false } }, chamadas) });
    assert.deepEqual(chamadas.sort(), ['conclusiva', 'parcial'], 'so a consulta falsa foi chamada, conta por conta');
    assert.deepEqual(leituras.get('conclusiva'), { perfil: 'conclusiva', vivas: ['s-1', 's-2'], completa: true,
      fontes: [{ origem: 'fixture (perfil conclusiva)', ok: true, detalhe: '' }] });
    const parcial = leituras.get('parcial')!;
    assert.equal(parcial.completa, false, 'a fonte que falhou fica com o perfil dela');
    const store: StoreDePerfis = lerPerfis(p.dir);
    const limitado = store.perfis.find(x => x.id === 'parcial')!;
    assert.equal(vagaDoPerfil(limitado, { ocupadas: parcial.vivas.length, completa: parcial.completa }), 'inconclusivo',
      'lista vazia de fonte que falhou nao e carga zero');
    const so = leiturasDosPerfis(p.dir, 'codex', { ids: ['parcial'], consultar: consultaFalsa({}) });
    assert.deepEqual([...so.keys()], ['parcial'], 'a leitura se restringe aos perfis pedidos');
  } finally { p.limpar(); }
});

// ---------------------------------------------------------------------------
// T2: persistencia e evento da prioridade.
// ---------------------------------------------------------------------------

test('RM117-P02 caso 1: thread legada sem prioridade vale normal e o thread.json nao e reescrito na leitura', () => {
  const p = projetoTemporario('rm117-p02-legado');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'legada', modo: 'auto' });
    const bruto = JSON.parse(fs.readFileSync(path.join(dirThread(p.dir, thread.id), 'thread.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(Object.prototype.hasOwnProperty.call(bruto, 'prioridade'), false, 'thread sem pedido nasce sem o campo');
    assert.equal(prioridadeDaThread(lerThread(p.dir, thread.id)), 'normal');
    assert.equal(prioridadeDaThread({ prioridade: 'urgente' }), 'normal', 'valor fora do contrato vale normal');
    assert.equal(prioridadeDaThread({}), 'normal');
    assert.equal(lerLedger(dirThread(p.dir, thread.id)).some(e => e.tipo === TIPO_PRIORIDADE_ALTERADA), false);
  } finally { p.limpar(); }
});

test('RM117-T02 caso 1: a criacao persiste a prioridade pedida e recusa valor fora do contrato', () => {
  const p = projetoTemporario('rm117-t02-criacao');
  try {
    const alta = novaThread(p.carregado, { nome: 'alta', modo: 'auto', prioridade: 'alta' }).thread;
    assert.equal(lerThread(p.dir, alta.id).prioridade, 'alta');
    const baixa = novaThread(p.carregado, { nome: 'baixa', modo: 'auto', prioridade: 'baixa' }).thread;
    assert.equal(prioridadeDaThread(lerThread(p.dir, baixa.id)), 'baixa');
    assert.throws(() => novaThread(p.carregado, { nome: 'ruim', modo: 'auto', prioridade: 'urgente' as never }),
      /thread\.prioridade\.invalida/);
  } finally { p.limpar(); }
});

test('RM117-T02 caso 2: a alteracao grava o valor novo e thread_priority_changed sem reescrever o historico', () => {
  const p = projetoTemporario('rm117-t02-alteracao');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'alterada', modo: 'auto' });
    const dir = dirThread(p.dir, thread.id);
    const antes = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8');
    const r = alterarPrioridade(p.dir, thread.id, 'alta', 'cli', AGORA);
    assert.deepEqual({ de: r.de, para: r.para, alterada: r.alterada }, { de: 'normal', para: 'alta', alterada: true });
    assert.equal(lerThread(p.dir, thread.id).prioridade, 'alta');
    const depois = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8');
    assert.ok(depois.startsWith(antes), 'o ledger so cresce');
    const eventos = lerLedger(dir).filter(e => e.tipo === TIPO_PRIORIDADE_ALTERADA);
    assert.equal(eventos.length, 1);
    assert.equal(TIPO_PRIORIDADE_ALTERADA, 'thread_priority_changed');
    assert.deepEqual({ de: eventos[0].de, para: eventos[0].para, origem: eventos[0].origem, em: eventos[0].em },
      { de: 'normal', para: 'alta', origem: 'cli', em: AGORA });
    assert.equal(alterarPrioridade(p.dir, thread.id, 'alta', 'cli', AGORA).alterada, false, 'o mesmo valor nao grava');
    assert.throws(() => alterarPrioridade(p.dir, thread.id, 'maxima', 'cli'), /thread\.prioridade\.invalida/);
    assert.equal(lerLedger(dir).filter(e => e.tipo === TIPO_PRIORIDADE_ALTERADA).length, 1);
    const t = lerThread(p.dir, thread.id); delete t.prioridade; gravarThread(p.dir, t);
    assert.equal(alterarPrioridade(p.dir, thread.id, 'normal', 'cli', AGORA).alterada, true,
      'tornar explicito o normal da thread legada grava o campo e o evento');
  } finally { p.limpar(); }
});
