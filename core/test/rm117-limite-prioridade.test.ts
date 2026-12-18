/**
 * RM-117: limite de sessoes vivas por perfil e prioridade entre threads (issue #326, item 5).
 *
 * Prova hermetica (C8): registro de perfis num projeto temporario, registro compartilhado de contas na pasta isolada
 * do `apoio` (`ORK_CONTAS_DIR`), sessoes e adaptadores falsos e relogio fixo. Nenhum caso le perfil, projeto ou sessao
 * reais da maquina nem abre runtime.
 */
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { projetoTemporario, ProjetoDeTeste, runtimePorConta } from './apoio';
import {
  adicionarPerfil, CONTRATO_PERFIS, definirLimiteDoPerfil, lerPerfis, LIMITE_SESSOES_MAXIMO, POLITICA_PADRAO,
  proximoPerfilPorCarga, StoreDePerfis, validarStore, vagaDoPerfil, aplicarLimitesCompartilhados, chaveDaConta, perfilDeDespacho,
  lerPerfisComContas, lerLimitesCompartilhados, ARQUIVO_LIMITES, CONTRATO_LIMITES, RegistroDeLimitesInvalido,
} from '../src/runtime-profiles';
import { ConsultaDeContas, leiturasDosPerfis } from '../src/sessoes-contas';
import { lerLedger, TIPO_PRIORIDADE_ALTERADA } from '../src/ledger';
import { alterarPrioridade, dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { prioridadeDaThread } from '../src/types';
import { main } from '../src/index';
import * as sessoesContasModulo from '../src/sessoes-contas';
import { spawn } from 'node:child_process';
import {
  admitirNoPerfil, compararNaFilaDoPerfil, CONTRATO_ADMISSAO, EntradaNaFilaDoPerfil, EstadoDaAdmissao, lerEstadoDaAdmissao,
  liberarReserva, marcarReservaIncerta, ocupacaoDaConta, PedidoDeAdmissao, reconciliarAdmissao, ReservaDePerfil,
  sairDaFilaDoPerfil, threadAbertaNoDisco, vincularReserva,
} from '../src/perfil-admissao';
import { politicaDoMotivo, redespachar } from '../src/retry';
import { MOTIVOS_DO_ORQUESTRADOR, quemDecide } from '../src/hitl-classificacao';
import { MOTIVOS_DE_ESCALACAO_HUMANA } from '../src/hitl-gates';
import { comporPulse } from '../src/pulse';
import { montarMonitor } from '../src/orquestracao';
import { varrerSessoes } from '../src/hitl';
import { conferirTabelaDeMotivos, REGRAS_DE_MOTIVO } from '../src/fluxo-do-item';
import { registrar } from '../src/ledger';
import { createHash } from 'node:crypto';
import { esperaPorPerfil } from '../src/board';
import { PerfilDeDespacho } from '../src/runtime-profiles';
import { exigirManifesto } from '../src/manifest';
import { rodarFase } from '../src/phase';
import { msg } from '../src/locale';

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

// ---------------------------------------------------------------------------
// T3: CLI bilingue de contas e threads.
// ---------------------------------------------------------------------------

type SaidaDoCli = { status: number; stdout: string; stderr: string; leituras: number };

/** Roda o CLI no processo, no diretorio do projeto, com o locale pedido e a leitura de sessoes falsa. */
function cli(raiz: string, args: string[], opcoes: { lang?: string; completa?: boolean; vivas?: string[] } = {}): SaidaDoCli {
  const cwd = process.cwd();
  const antes = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_MESSAGES: process.env.LC_MESSAGES };
  let stdout = '', stderr = '', status = 1;
  process.chdir(raiz);
  process.env.LANG = opcoes.lang ?? 'C.UTF-8';
  delete process.env.LC_ALL; delete process.env.LC_MESSAGES;
  const log = mock.method(console, 'log', (...partes: unknown[]) => { stdout += `${partes.join(' ')}\n`; });
  const erro = mock.method(console, 'error', (...partes: unknown[]) => { stderr += `${partes.join(' ')}\n`; });
  const leitura = mock.method(sessoesContasModulo, 'leiturasDosPerfis', (_raiz: string, _rt: string, o: { ids?: string[] } = {}) =>
    new Map((o.ids ?? []).map(id => [id, { perfil: id, vivas: opcoes.vivas ?? [], completa: opcoes.completa ?? true, fontes: [] }])));
  try { status = main(args); }
  finally {
    const leituras = leitura.mock.callCount();
    for (const m of [leitura, erro, log]) m.mock.restore();
    process.chdir(cwd);
    for (const [k, v] of Object.entries(antes)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    (cli as unknown as { ultimas: number }).ultimas = leituras;
  }
  return { status, stdout, stderr, leituras: (cli as unknown as { ultimas: number }).ultimas };
}

test('RM117-P06 caso 1: accounts limite configura, mostra e retira o limite em pt-BR, com recusa de uso', () => {
  const p = projetoTemporario('rm117-p06-limite');
  try {
    contaNoProjeto(p.dir, 'alpha');
    const semLimite = cli(p.dir, ['accounts', 'limite', 'alpha']);
    assert.equal(semLimite.status, 0, semLimite.stderr);
    assert.equal(semLimite.stdout, 'Perfil alpha: sem limite de sessoes vivas.\n');
    assert.equal(semLimite.leituras, 0, 'sem limite, nenhuma fonte de sessoes e consultada');
    const definido = cli(p.dir, ['accounts', 'limite', 'alpha', '2']);
    assert.equal(definido.status, 0, definido.stderr);
    assert.match(definido.stdout, /^Perfil alpha: limite de 2 sessao\(oes\) viva\(s\) nesta maquina\./);
    assert.match(definido.stdout, /concurrency\.profile-limit/);
    assert.equal(lerPerfis(p.dir).perfis[0].limiteSessoesVivas, 2);
    const visto = cli(p.dir, ['accounts', 'limite', 'alpha'], { vivas: ['s-1'] });
    assert.equal(visto.stdout, 'Perfil alpha: limite de 2 sessao(oes) viva(s).\n  ocupadas agora: 1 de 2.\n');
    const parcial = cli(p.dir, ['accounts', 'limite', 'alpha'], { completa: false });
    assert.match(parcial.stdout, /inventario inconclusivo: a ocupacao do perfil e desconhecida/);
    for (const ruim of ['0', '65', 'dois', '-1']) {
      const r = cli(p.dir, ['accounts', 'limite', 'alpha', ruim]);
      assert.equal(r.status, 2, `valor ${ruim}`);
      assert.match(r.stderr, /^limite invalido: /);
    }
    assert.equal(cli(p.dir, ['accounts', 'limite']).status, 2);
    assert.equal(cli(p.dir, ['accounts', 'limite', 'ausente', '2']).status, 1);
    const retirado = cli(p.dir, ['accounts', 'limite', 'alpha', 'nenhum']);
    assert.equal(retirado.stdout, 'Perfil alpha: sem limite de sessoes vivas; o rodizio por carga segue como antes.\n');
    assert.equal(lerPerfis(p.dir).perfis[0].limiteSessoesVivas, undefined);
  } finally { p.limpar(); }
});

test('RM117-P06 caso 2: accounts limite em ingles e JSON aditivo do registro e da ocupacao', () => {
  const p = projetoTemporario('rm117-p06-json');
  try {
    contaNoProjeto(p.dir, 'beta');
    const antes = JSON.parse(cli(p.dir, ['accounts', 'list', '--json']).stdout) as { perfis: Record<string, unknown>[] };
    const en = cli(p.dir, ['accounts', 'limite', 'beta', '3'], { lang: 'en_US.UTF-8' });
    assert.match(en.stdout, /^Profile beta: limit of 3 live session\(s\) on this machine\./);
    const depois = JSON.parse(cli(p.dir, ['accounts', 'list', '--json']).stdout) as { perfis: Record<string, unknown>[] };
    assert.deepEqual(Object.keys(depois.perfis[0]).filter(k => !Object.keys(antes.perfis[0]).includes(k)), ['limiteSessoesVivas']);
    assert.deepEqual({ ...depois.perfis[0], limiteSessoesVivas: undefined }, { ...antes.perfis[0], limiteSessoesVivas: undefined });
    const json = JSON.parse(cli(p.dir, ['accounts', 'limite', 'beta', '--json'], { vivas: ['s-1', 's-2'] }).stdout);
    assert.deepEqual(json, { perfil: 'beta', runtime: 'codex', limiteSessoesVivas: 3, ocupacao: { estado: 'conhecida', vivas: 2 } });
    const parcial = JSON.parse(cli(p.dir, ['accounts', 'limite', 'beta', '--json'], { completa: false }).stdout);
    assert.deepEqual(parcial.ocupacao, { estado: 'inconclusiva', vivas: null }, 'inconclusivo nunca vira zero no JSON');
    const enParcial = cli(p.dir, ['accounts', 'limite', 'beta'], { lang: 'en_US.UTF-8', completa: false });
    assert.equal(enParcial.stdout, 'Profile beta: limit of 3 live session(s).\n  inconclusive inventory: the profile occupancy ' +
      'is unknown, and a limited dispatch waits for the source to answer.\n');
    const retirado = JSON.parse(cli(p.dir, ['accounts', 'limite', 'beta', 'none', '--json']).stdout);
    assert.deepEqual(retirado, { perfil: 'beta', runtime: 'codex', limiteSessoesVivas: null, anterior: 3 });
    assert.match(cli(p.dir, ['accounts', 'limite', 'beta', 'x'], { lang: 'en_US.UTF-8' }).stderr, /^invalid limit: x; /);
  } finally { p.limpar(); }
});

test('RM117-P10 caso 1: o teto e um so por conta entre projetos; o compartilhado mais novo vence e a falha nao aplica', () => {
  // A reproducao do B2 do CHECK rodada 1: projeto B com local 5 e compartilhado 2 admite so 2.
  const dirConta = fs.mkdtempSync(path.join(os.tmpdir(), 'rm117-p10-conta-'));
  const a = projetoTemporario('rm117-p10-a'), b = projetoTemporario('rm117-p10-b');
  try {
    const conta = path.join(dirConta, 'mesma-conta'); fs.mkdirSync(conta, { mode: 0o700 });
    const local = (id: string, limite: number) => ({ ...perfilLegado(id), codexHome: conta, limiteSessoesVivas: limite }) as never;
    const chave = chaveDaConta(perfilDeDespacho(local('a', 2)));
    const efetivo = (id: string, limite: number) => aplicarLimitesCompartilhados({ contrato: CONTRATO_PERFIS,
      perfis: [local(id, limite)] }, new Map([[chave, 2]])).perfis[0].limiteSessoesVivas;
    assert.deepEqual([efetivo('a', 2), efetivo('b', 5)], [2, 2], 'o local antigo 5 nao vence o compartilhado 2');
    const despachoB = perfilDeDespacho(local('b', 5));
    const admissoes = [0, 1, 2, 3, 4].map(i => admitirNoPerfil(pedido(despachoB, `p10-t${i}`, { limite: efetivo('b', 5)!,
      projeto: '/projeto-ficticio-b' })).admitido);
    assert.deepEqual(admissoes, [true, true, false, false, false]);
    // Pelo registro real dos dois projetos: B grava 5, depois A grava 2; a terceira reserva cai nos dois.
    adicionarPerfil(a.dir, { id: 'conta-a', runtime: 'codex', dir: conta }, AGORA);
    adicionarPerfil(b.dir, { id: 'conta-b', runtime: 'codex', dir: conta }, AGORA);
    definirLimiteDoPerfil(b.dir, 'conta-b', 5);
    definirLimiteDoPerfil(a.dir, 'conta-a', 2);
    assert.equal(lerPerfis(b.dir).perfis[0].limiteSessoesVivas, 5, 'o store local de B ficou com o valor antigo');
    const tetos = () => [lerPerfisComContas(a.dir).perfis[0].limiteSessoesVivas, lerPerfisComContas(b.dir).perfis[0].limiteSessoesVivas];
    assert.deepEqual(tetos(), [2, 2], 'a gravacao mais nova vale nos dois projetos');
    for (const [raiz, id] of [[a.dir, 'conta-a'], [b.dir, 'conta-b']] as const) {
      const perfil = perfilDeDespacho(lerPerfisComContas(raiz).perfis[0]);
      const limite = lerPerfisComContas(raiz).perfis[0].limiteSessoesVivas!;
      const r = ['x1', 'x2', 'x3'].map(t => admitirNoPerfil(pedido(perfil, `${id}-${t}`, { limite, projeto: raiz })).admitido);
      assert.deepEqual(r.slice(2), [false], `a terceira reserva cai em ${id}`);
    }
    definirLimiteDoPerfil(a.dir, 'conta-a', null);
    assert.deepEqual(tetos(), [undefined, undefined], 'a retirada tambem chega ao outro projeto');
    // Falha ao publicar no compartilhado: recusa tipada, nada aplicado e o comando nao diz que aplicou.
    const original = process.env.ORK_CONTAS_DIR;
    const bloqueio = path.join(dirConta, 'nao-e-pasta'); fs.writeFileSync(bloqueio, '');
    process.env.ORK_CONTAS_DIR = bloqueio;
    let saida: SaidaDoCli;
    try { saida = cli(b.dir, ['accounts', 'limite', 'conta-b', '3']); }
    finally { process.env.ORK_CONTAS_DIR = original; }
    assert.equal(saida.status, 1);
    assert.match(saida.stderr, /^runtime\.profiles\.invalid: o limite do perfil conta-b nao chegou ao registro compartilhado/);
    assert.equal(saida.stdout, '', 'nenhuma mensagem de limite aplicado');
    assert.equal(lerPerfis(b.dir).perfis[0].limiteSessoesVivas, 5, 'o store do projeto nao mudou');
    assert.throws(() => { process.env.ORK_CONTAS_DIR = bloqueio; try { definirLimiteDoPerfil(b.dir, 'conta-b', 3); }
      finally { process.env.ORK_CONTAS_DIR = original; } }, /runtime\.profiles\.invalid: o limite do perfil conta-b/);
    assert.deepEqual(tetos(), [undefined, undefined]);
  } finally { a.limpar(); b.limpar(); fs.rmSync(dirConta, { recursive: true, force: true }); }
});

test('RM117-P10 caso 2: registro compartilhado invalido falha fechado, sem admissao nem regravacao; ausente vale o local', () => {
  // A reproducao do B3 do CHECK rodada 2: local antigo 5, compartilhado 2, registro corrompido. Antes, cinco admissoes.
  const original = process.env.ORK_CONTAS_DIR;
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rm117-p10-invalido-')));
  const casa = path.join(base, 'private');
  process.env.ORK_CONTAS_DIR = casa;
  const a = projetoTemporario('rm117-p10-inv-a'), b = projetoTemporario('rm117-p10-inv-b');
  const claude = runtimePorConta('rm117-p10-invalido');
  const fonte = fonteFalsa(() => []);
  try {
    const conta = path.join(base, 'mesma-conta'), outra = path.join(base, 'outra-conta');
    for (const d of [conta, outra]) fs.mkdirSync(d, { mode: 0o700 });
    adicionarPerfil(a.dir, { id: 'conta-a', runtime: 'codex', dir: conta }, AGORA);
    adicionarPerfil(b.dir, { id: 'conta-b', runtime: 'codex', dir: conta }, AGORA);
    adicionarPerfil(a.dir, { id: 'outra', runtime: 'codex', dir: outra }, AGORA);
    definirLimiteDoPerfil(b.dir, 'conta-b', 5);
    definirLimiteDoPerfil(a.dir, 'conta-a', 2);
    definirLimiteDoPerfil(a.dir, 'outra', 3);
    manifestoComCarga(b);
    claude.conta(b.dir, 'claude-b');
    definirLimiteDoPerfil(b.dir, 'claude-b', 2);
    const registro = path.join(casa, ARQUIVO_LIMITES);
    const valido = fs.readFileSync(registro);
    const entradas = Object.fromEntries(lerLimitesCompartilhados());
    assert.equal(Object.keys(entradas).length, 3, 'tres contas no registro compartilhado');
    const tetos = () => [lerPerfisComContas(a.dir).perfis.find(p => p.id === 'conta-a')!.limiteSessoesVivas,
      lerPerfisComContas(b.dir).perfis.find(p => p.id === 'conta-b')!.limiteSessoesVivas];
    assert.deepEqual(tetos(), [2, 2]);
    const invalido = /^runtime\.profiles\.invalid: o registro compartilhado de limites \S+ existe e esta invalido/;
    const chave = chaveDaConta(perfilDeDespacho(lerPerfis(b.dir).perfis[0]));
    const variantes: [string, () => void][] = [
      ['json invalido', () => fs.writeFileSync(registro, '{invalido\n')],
      ['modo 0644', () => fs.chmodSync(registro, 0o644)],
      ['contrato errado', () => fs.writeFileSync(registro, JSON.stringify({ contrato: 'outro/v1', limites: entradas }))],
      ['entrada fora do contrato', () => fs.writeFileSync(registro, JSON.stringify({ contrato: CONTRATO_LIMITES,
        limites: { ...entradas, [chave]: 0 } }))],
    ];
    for (const [nome, corromper] of variantes) {
      corromper();
      const bytes = fs.readFileSync(registro), modo = fs.statSync(registro).mode & 0o777;
      assert.throws(() => lerLimitesCompartilhados(), (e: unknown) => e instanceof RegistroDeLimitesInvalido &&
        invalido.test((e as Error).message), `${nome}: a leitura recusa tipada`);
      // As cinco tentativas do projeto B pelo limite que o despacho enxerga: nenhuma passa.
      const admissoes = [0, 1, 2, 3, 4].map((i) => {
        try {
          const perfil = lerPerfisComContas(b.dir).perfis.find(p => p.id === 'conta-b')!;
          return admitirNoPerfil(pedido(perfilDeDespacho(perfil), `p10-inv-t${i}`, { limite: perfil.limiteSessoesVivas!,
            projeto: '/projeto-ficticio-b' })).admitido;
        } catch (e) {
          assert.match((e as Error).message, invalido, nome);
          return false;
        }
      });
      assert.deepEqual(admissoes, [false, false, false, false, false], `${nome}: nenhuma admissao acima do teto`);
      // Nenhuma gravacao parte do registro invalido: o CLI e a funcao recusam e o arquivo fica byte a byte.
      const saida = cli(b.dir, ['accounts', 'limite', 'conta-b', '3']);
      assert.equal(saida.status, 1, nome);
      assert.match(saida.stderr, invalido, nome);
      assert.match(saida.stderr, /Corrija o arquivo, ou apague-o e grave de novo o limite de cada conta com ork accounts limite\n$/);
      assert.equal(saida.stdout, '', `${nome}: nenhuma mensagem de limite aplicado`);
      assert.throws(() => definirLimiteDoPerfil(a.dir, 'conta-a', 4), RegistroDeLimitesInvalido, nome);
      assert.deepEqual([fs.readFileSync(registro).equals(bytes), fs.statSync(registro).mode & 0o777], [true, modo],
        `${nome}: o registro nao foi regravado`);
      assert.deepEqual([lerPerfis(a.dir).perfis[0].limiteSessoesVivas, lerPerfis(b.dir).perfis[0].limiteSessoesVivas], [2, 5],
        `${nome}: nenhum store local mudou`);
      fs.writeFileSync(registro, valido); fs.chmodSync(registro, 0o600);
    }
    assert.equal(lerEstadoDaAdmissao().reservas.length, 0, 'nenhuma reserva nasceu com o registro invalido');
    // Pelo despacho real: recusa tipada, nenhum adaptador e nenhuma reserva.
    fs.writeFileSync(registro, '{invalido\n');
    const { thread } = novaThread(b.carregado, { nome: 'registro-invalido', modo: 'auto' });
    const r = rodarFase(b.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg' });
    assert.equal(r.bloqueado, true);
    assert.equal(r.sessionId, null);
    assert.match(r.erro ?? '', /runtime\.profiles\.invalid: o registro compartilhado de limites \S+ existe e esta invalido/);
    assert.equal(despachosDe(b, thread.id).length, 0, 'nenhuma sessao aberta');
    assert.equal(lerEstadoDaAdmissao().reservas.length, 0);
    assert.ok(fs.readFileSync(registro, 'utf8') === '{invalido\n', 'o despacho nao regravou o registro');
    // Corrigido, o registro volta com todas as entradas; ausente, cada projeto segue com o proprio store.
    fs.writeFileSync(registro, valido);
    assert.deepEqual(Object.fromEntries(lerLimitesCompartilhados()), entradas, 'nenhuma entrada perdida');
    assert.deepEqual(tetos(), [2, 2]);
    fs.rmSync(registro);
    assert.equal(lerLimitesCompartilhados().size, 0);
    assert.deepEqual(tetos(), [2, 5], 'sem registro, vale o local de cada projeto');
  } finally {
    process.env.ORK_CONTAS_DIR = original;
    fonte.restaurar(); claude.restaurar(); a.limpar(); b.limpar();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('RM117-P06 caso 3: thread new aceita --prioridade, recusa valor invalido e o status JSON leva o campo', () => {
  const p = projetoTemporario('rm117-p06-new');
  try {
    const ruim = cli(p.dir, ['thread', 'new', 'ruim', '--modo', 'auto', '--prioridade', 'urgente', '--sem-worktree']);
    assert.equal(ruim.status, 2);
    assert.equal(ruim.stderr, 'prioridade invalida: urgente; use alta, normal ou baixa\n');
    assert.equal(fs.existsSync(path.join(p.dir, '.orkastery', 'threads')) &&
      fs.readdirSync(path.join(p.dir, '.orkastery', 'threads')).some(n => n.includes('ruim')), false, 'nada criado');
    const ruimEn = cli(p.dir, ['thread', 'new', 'ruim', '--modo', 'auto', '--prioridade', 'x', '--sem-worktree'], { lang: 'en_US.UTF-8' });
    assert.equal(ruimEn.stderr, 'invalid priority: x; use alta, normal or baixa\n');
    const criada = cli(p.dir, ['thread', 'new', 'urgente', '--modo', 'auto', '--prioridade', 'alta', '--sem-worktree']);
    assert.equal(criada.status, 0, criada.stderr);
    assert.match(criada.stdout, /\nprioridade: alta \(fila de vaga do perfil\)\n/);
    const id = /thread\.id=(\S+)/.exec(criada.stdout)![1];
    const status = JSON.parse(cli(p.dir, ['thread', 'status', id, '--json']).stdout) as { prioridade?: string };
    assert.equal(status.prioridade, 'alta');
    const semPedido = cli(p.dir, ['thread', 'new', 'comum', '--modo', 'auto', '--sem-worktree']);
    const idComum = /thread\.id=(\S+)/.exec(semPedido.stdout)![1];
    assert.doesNotMatch(semPedido.stdout, /prioridade:/, 'sem pedido, a saida de criacao continua a de antes');
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(cli(p.dir, ['thread', 'status', idComum, '--json']).stdout), 'prioridade'), false);
  } finally { p.limpar(); }
});

test('RM117-P06 caso 4: thread prioridade mostra e altera, grava o evento e tem paridade pt-BR e ingles', () => {
  const p = projetoTemporario('rm117-p06-alterar');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'fila', modo: 'auto' });
    assert.equal(cli(p.dir, ['thread', 'prioridade', thread.id]).stdout,
      `Thread ${thread.id}: prioridade normal (padrao: a thread nao tem prioridade gravada).\n`);
    assert.equal(cli(p.dir, ['thread', 'prioridade', thread.id], { lang: 'en_US.UTF-8' }).stdout,
      `Thread ${thread.id}: priority normal (default: the thread has no stored priority).\n`);
    const alterada = cli(p.dir, ['thread', 'prioridade', thread.id, 'baixa']);
    assert.equal(alterada.stdout, `Thread ${thread.id}: prioridade normal -> baixa. Evento thread_priority_changed gravado no ledger.\n`);
    const en = cli(p.dir, ['thread', 'prioridade', thread.id, 'alta'], { lang: 'en_US.UTF-8' });
    assert.equal(en.stdout, `Thread ${thread.id}: priority baixa -> alta. Event thread_priority_changed written to the ledger.\n`);
    const eventos = lerLedger(dirThread(p.dir, thread.id)).filter(e => e.tipo === 'thread_priority_changed');
    assert.deepEqual(eventos.map(e => [e.de, e.para]), [['normal', 'baixa'], ['baixa', 'alta']]);
    assert.ok(eventos.every(e => typeof e.origem === 'string' && String(e.origem).startsWith('cli:') && typeof e.em === 'string'));
    const json = JSON.parse(cli(p.dir, ['thread', 'prioridade', thread.id, 'alta', '--json']).stdout);
    assert.deepEqual(json, { thread: thread.id, prioridade: 'alta', explicita: true, anterior: 'alta', alterada: false });
    assert.equal(cli(p.dir, ['thread', 'prioridade', thread.id, 'urgente']).status, 2);
    assert.equal(cli(p.dir, ['thread', 'prioridade']).stderr, 'uso: ork thread prioridade <thread-id> [alta|normal|baixa] [--json]\n');
    assert.equal(lerLedger(dirThread(p.dir, thread.id)).filter(e => e.tipo === 'thread_priority_changed').length, 2);
  } finally { p.limpar(); }
});

// ---------------------------------------------------------------------------
// T5: reserva atomica e ordem global de espera.
// ---------------------------------------------------------------------------

const MIN = 60_000;

/** Um perfil falso por caso: a chave da conta e o caminho real de uma pasta temporaria propria. */
function perfilFalso(nome: string): PerfilDeDespacho {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rm117-conta-${nome}-`));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return { id: nome, runtime: 'codex', codexHome: dir };
}

function pedido(perfil: PerfilDeDespacho, thread: string, extra: Partial<PedidoDeAdmissao> = {}): PedidoDeAdmissao {
  return { perfil, limite: 2, projeto: '/projeto-ficticio-a', thread, fase: 'GO', prioridade: 'normal',
    leitura: { vivas: [], completa: true }, esperar: false, staleMin: 30, agoraMs: AGORA_MS, ...extra };
}

const reservasDe = (perfil: PerfilDeDespacho): ReservaDePerfil[] =>
  lerEstadoDaAdmissao().reservas.filter(r => r.perfil === perfil.id);
const filaDe = (perfil: PerfilDeDespacho): EntradaNaFilaDoPerfil[] =>
  lerEstadoDaAdmissao().fila.filter(e => e.perfil === perfil.id);

test('RM117-P01 caso 1: com limite 2, cinco threads de dois projetos nunca passam de duas vagas', () => {
  const perfil = perfilFalso('p01-limite');
  const threads = ['t1', 't2', 't3', 't4', 't5'];
  const r = threads.map((t, i) => admitirNoPerfil(pedido(perfil, t, { projeto: i % 2 ? '/projeto-ficticio-b' : '/projeto-ficticio-a' })));
  assert.deepEqual(r.map(x => x.admitido), [true, true, false, false, false]);
  for (const x of r.slice(2)) {
    assert.equal(x.admitido, false);
    if (!x.admitido) {
      assert.equal(x.motivo, 'concurrency.profile-limit');
      assert.equal(x.ocupadas, 2);
      assert.equal(x.naFila, false);
    }
  }
  assert.equal(reservasDe(perfil).length, 2);
  assert.equal(filaDe(perfil).length, 0, 'recusa imediata nao deixa entrada');
  // A sessao vinculada que a fonte ja mostra conta uma vez: a terceira continua sem vaga.
  const primeira = r[0].admitido ? r[0].reserva! : null;
  vincularReserva(primeira!.id, 'sessao-1', AGORA_MS);
  const ainda = admitirNoPerfil(pedido(perfil, 't3', { leitura: { vivas: ['sessao-1'], completa: true } }));
  assert.equal(ainda.admitido, false);
  // Uma sessao viva de fora do ork tambem ocupa: duas vivas e nenhuma reserva pendente ainda enchem o perfil.
  const segunda = r[1].admitido ? r[1].reserva! : null;
  liberarReserva(segunda!.id);
  const comExterna = admitirNoPerfil(pedido(perfil, 't3', { leitura: { vivas: ['sessao-1', 'externa'], completa: true } }));
  assert.equal(comExterna.admitido, false, 'sessao viva sem reserva conta');
  const livre = admitirNoPerfil(pedido(perfil, 't3', { leitura: { vivas: ['sessao-1'], completa: true } }));
  assert.equal(livre.admitido, true, 'liberada a segunda, a terceira entra');
  assert.equal(reservasDe(perfil).length, 2);
});

test('RM117-P01 caso 2: cinco processos concorrentes no mesmo perfil admitem exatamente dois', async () => {
  const perfil = perfilFalso('p01-concorrencia');
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'rm117-barreira-'));
  try {
    const modulo = path.resolve(__dirname, '../src/perfil-admissao.js');
    const roteiro = `
      const fs = require('node:fs'), path = require('node:path');
      const m = require(${JSON.stringify(modulo)});
      const [pasta, thread, projeto] = process.argv.slice(1);
      const espera = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(path.join(pasta, 'largar'))) Atomics.wait(espera, 0, 0, 2);
      const r = m.admitirNoPerfil({ perfil: ${JSON.stringify(perfil)}, limite: 2, projeto, thread, fase: 'GO',
        prioridade: 'normal', leitura: { vivas: [], completa: true }, esperar: false, staleMin: 30 });
      fs.writeFileSync(path.join(pasta, thread), JSON.stringify({ admitido: r.admitido }));
      while (!fs.existsSync(path.join(pasta, 'fim'))) Atomics.wait(espera, 0, 0, 5);`;
    const filhos = ['c1', 'c2', 'c3', 'c4', 'c5'].map((t, i) => {
      const filho = spawn(process.execPath, ['-e', roteiro, pasta, t, `/projeto-ficticio-${i % 3}`],
        { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env } });
      let erro = '';
      filho.stderr.on('data', (d) => { erro += String(d); });
      return { t, filho, fim: new Promise<number>((ok) => filho.on('close', (c) => { if (c) console.error(erro); ok(c ?? 1); })) };
    });
    fs.writeFileSync(path.join(pasta, 'largar'), '');
    const prazo = Date.now() + 60_000;
    while (filhos.some(f => !fs.existsSync(path.join(pasta, f.t))) && Date.now() < prazo) await new Promise(ok => setTimeout(ok, 20));
    const resultados = filhos.map(f => JSON.parse(fs.readFileSync(path.join(pasta, f.t), 'utf8')) as { admitido: boolean });
    assert.equal(resultados.filter(r => r.admitido).length, 2, 'a trava da conta serializa as cinco admissoes');
    assert.equal(reservasDe(perfil).length, 2);
    fs.writeFileSync(path.join(pasta, 'fim'), '');
    assert.deepEqual(await Promise.all(filhos.map(f => f.fim)), [0, 0, 0, 0, 0]);
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

test('RM117-P01 caso 3: sucesso vincula, falha conclusiva libera e lancamento incerto segue contando', () => {
  const perfil = perfilFalso('p01-ciclo');
  const um = admitirNoPerfil(pedido(perfil, 'ciclo-1', { limite: 1 }));
  assert.ok(um.admitido && um.reserva);
  marcarReservaIncerta(um.reserva!.id, AGORA_MS);
  assert.equal(reservasDe(perfil)[0].estado, 'incerta');
  assert.equal(admitirNoPerfil(pedido(perfil, 'ciclo-2', { limite: 1 })).admitido, false, 'incerto ocupa a vaga');
  vincularReserva(um.reserva!.id, 'sessao-ciclo', AGORA_MS);
  assert.deepEqual([reservasDe(perfil)[0].estado, reservasDe(perfil)[0].sessionId], ['vinculada', 'sessao-ciclo'],
    'a sessao confirmada depois do lancamento incerto vincula a reserva');
  liberarReserva(um.reserva!.id);
  const dois = admitirNoPerfil(pedido(perfil, 'ciclo-2', { limite: 1 }));
  assert.ok(dois.admitido && dois.reserva, 'falha conclusiva devolve a vaga');
  vincularReserva(dois.reserva!.id, 'sessao-dois', AGORA_MS);
  assert.deepEqual([reservasDe(perfil)[0].estado, reservasDe(perfil)[0].sessionId], ['vinculada', 'sessao-dois']);
  assert.equal(admitirNoPerfil(pedido(perfil, 'ciclo-3', { limite: 1, leitura: { vivas: ['sessao-dois'], completa: true } })).admitido,
    false, 'sessao vinculada e listada ocupa uma vaga');
  assert.equal(admitirNoPerfil(pedido(perfil, 'ciclo-3', { limite: 2, leitura: { vivas: ['sessao-dois'], completa: true } })).admitido,
    true, 'e ocupa so uma');
});

test('RM117-P01 caso 4: reserva pendente sem dono vivo sai pela reconciliacao sob a trava', () => {
  const perfil = perfilFalso('p01-dono');
  const morto = 2 ** 30 + 7;
  const vivo = (pid: number) => pid !== morto;
  assert.equal(admitirNoPerfil(pedido(perfil, 'dono-1', { limite: 1, pid: morto, pidVivo: () => true })).admitido, true);
  assert.equal(admitirNoPerfil(pedido(perfil, 'dono-2', { limite: 1, pidVivo: () => true })).admitido, false,
    'com o dono vivo a reserva segura a vaga');
  const depois = admitirNoPerfil(pedido(perfil, 'dono-2', { limite: 1, pidVivo: vivo }));
  assert.equal(depois.admitido, true, 'o dono morto devolve a vaga');
  assert.deepEqual(reservasDe(perfil).map(r => r.thread), ['dono-2']);
  assert.equal(admitirNoPerfil(pedido(perfil, 'dono-3', { limite: 1, esperar: true, pid: morto, pidVivo: () => true })).admitido, false);
  assert.equal(filaDe(perfil).length, 1);
  admitirNoPerfil(pedido(perfil, 'dono-4', { limite: 1, pidVivo: vivo }));
  assert.deepEqual(filaDe(perfil).map(e => e.thread), [], 'a espera de processo morto tambem sai');
});

test('RM117-P01 caso 5: thread fechada sai da fila e devolve a reserva', () => {
  const perfil = perfilFalso('p01-fechada');
  const p = projetoTemporario('rm117-p01-fechada');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'fechada', modo: 'auto' });
    assert.equal(threadAbertaNoDisco(p.dir, thread.id), true);
    assert.equal(threadAbertaNoDisco(p.dir, 'ork-inexistente'), true, 'sem prova, a saida fica com o prazo');
    assert.equal(admitirNoPerfil(pedido(perfil, thread.id, { projeto: p.dir, limite: 1 })).admitido, true);
    assert.equal(admitirNoPerfil(pedido(perfil, 'espera-1', { limite: 1, esperar: true })).admitido, false);
    assert.equal(admitirNoPerfil(pedido(perfil, 'espera-fechada', { projeto: p.dir, limite: 1, esperar: true })).admitido, false);
    assert.equal(filaDe(perfil).length, 2);
    const t = lerThread(p.dir, thread.id); t.status = 'fechada'; gravarThread(p.dir, t);
    assert.equal(threadAbertaNoDisco(p.dir, thread.id), false);
    const aberta = (projeto: string, id: string) => id !== 'espera-fechada' && threadAbertaNoDisco(projeto, id);
    const r = admitirNoPerfil(pedido(perfil, 'espera-1', { limite: 1, esperar: true, threadAberta: aberta }));
    assert.equal(r.admitido, true, 'a reserva da thread fechada saiu e a primeira da fila entrou');
    assert.deepEqual(filaDe(perfil).map(e => e.thread), [], 'a entrada da thread fechada tambem saiu');
  } finally { p.limpar(); }
});

test('RM117-P01 caso 6: reserva e espera abandonadas saem por concurrency.stale_after_min', () => {
  const perfil = perfilFalso('p01-prazo');
  const um = admitirNoPerfil(pedido(perfil, 'prazo-1', { limite: 1 }));
  assert.ok(um.admitido && um.reserva);
  marcarReservaIncerta(um.reserva!.id, AGORA_MS);
  assert.equal(admitirNoPerfil(pedido(perfil, 'prazo-2', { limite: 1, esperar: true })).admitido, false);
  const dentro = admitirNoPerfil(pedido(perfil, 'prazo-3', { limite: 1, agoraMs: AGORA_MS + 29 * MIN }));
  assert.equal(dentro.admitido, false, 'dentro da janela a incerta conta e a espera de prazo-2 vale');
  if (!dentro.admitido) assert.equal(dentro.aFrente, 1);
  const depois = admitirNoPerfil(pedido(perfil, 'prazo-3', { limite: 1, agoraMs: AGORA_MS + 31 * MIN }));
  assert.equal(depois.admitido, true, 'passada a janela, a incerta e a espera sem renovar saem');
  assert.deepEqual(filaDe(perfil), []);
  assert.deepEqual(reservasDe(perfil).map(r => r.thread), ['prazo-3']);
});

test('RM117-P09 caso 1: sessao vinculada ausente da leitura completa libera a vaga na hora; leitura incompleta conserva', () => {
  // A reproducao do B1 do CHECK rodada 1: vinte rodadas, nenhuma pode reter a vaga da sessao morta.
  let retidas = 0;
  for (let i = 0; i < 20; i++) {
    const estado: EstadoDaAdmissao = { contrato: CONTRATO_ADMISSAO, fila: [], reservas: [{ id: 'r', chave: 'conta', perfil: 'p',
      projeto: '/p', thread: 't', fase: 'GO', pid: 1, criadaEm: '2026-12-08T00:00:00.000Z', estado: 'vinculada',
      sessionId: 'sessao-morta', desde: '2026-12-08T00:00:00.000Z' }] };
    reconciliarAdmissao(estado, { agoraMs: Date.parse('2026-12-08T00:00:01.000Z'), staleMin: 30, pidVivo: () => false,
      threadAberta: () => true });
    if (ocupacaoDaConta(estado, 'conta', []) === 1) retidas++;
  }
  assert.equal(retidas, 0, 'sessao ausente da fonte completa nao segura vaga');
  // O mesmo pela admissao sob a trava, bem antes de concurrency.stale_after_min.
  const perfil = perfilFalso('p09-morta');
  const um = admitirNoPerfil(pedido(perfil, 'morta-1', { limite: 1 }));
  assert.ok(um.admitido && um.reserva);
  vincularReserva(um.reserva!.id, 'sessao-morta', AGORA_MS);
  const incompleta = admitirNoPerfil(pedido(perfil, 'morta-2', { limite: 1, agoraMs: AGORA_MS + MIN,
    leitura: { vivas: [], completa: false } }));
  assert.equal(incompleta.admitido, false, 'leitura incompleta nunca admite');
  assert.deepEqual(reservasDe(perfil).map(r => [r.thread, r.estado]), [['morta-1', 'vinculada']],
    'leitura incompleta conserva a reserva vinculada');
  assert.equal(admitirNoPerfil(pedido(perfil, 'morta-2', { limite: 1, agoraMs: AGORA_MS + MIN,
    leitura: { vivas: ['sessao-morta'], completa: true } })).admitido, false, 'a sessao listada segue ocupando');
  const livre = admitirNoPerfil(pedido(perfil, 'morta-2', { limite: 1, agoraMs: AGORA_MS + MIN }));
  assert.equal(livre.admitido, true, 'a leitura completa sem a sessao devolve a vaga antes do prazo');
  assert.deepEqual(reservasDe(perfil).map(r => [r.thread, r.estado]), [['morta-2', 'pendente']],
    'a reserva da sessao morta saiu do estado');
});

test('RM117-P02 caso 2: a ordem unica e alta, normal, baixa, depois a entrada mais antiga, depois o id', () => {
  const e = (thread: string, prioridade: string, entradaEm: string): EntradaNaFilaDoPerfil => ({ chave: 'k', perfil: 'p',
    projeto: '/p', thread, prioridade: prioridade as never, entradaEm, vistaEm: entradaEm, pid: 1 });
  const fila = [e('b-baixa', 'baixa', '2026-12-08T10:00:00.000Z'), e('n-nova', 'normal', '2026-12-08T11:00:00.000Z'),
    e('a-alta', 'alta', '2026-12-08T12:00:00.000Z'), e('n-velha', 'normal', '2026-12-08T09:00:00.000Z'),
    e('n-empate-b', 'normal', '2026-12-08T10:30:00.000Z'), e('n-empate-a', 'normal', '2026-12-08T10:30:00.000Z'),
    e('legado', undefined as never, '2026-12-08T10:15:00.000Z')];
  assert.deepEqual([...fila].sort(compararNaFilaDoPerfil).map(x => x.thread),
    ['a-alta', 'n-velha', 'legado', 'n-empate-a', 'n-empate-b', 'n-nova', 'b-baixa']);
});

test('RM117-P02 caso 3: a vaga liberada vai a quem esta a frente na fila, entre projetos', () => {
  const perfil = perfilFalso('p02-fila');
  const ocupado = { vivas: ['externa'], completa: true };
  const esperar = (thread: string, prioridade: 'alta' | 'normal' | 'baixa', minutos: number, projeto: string) =>
    admitirNoPerfil(pedido(perfil, thread, { limite: 1, esperar: true, prioridade, projeto, leitura: ocupado,
      agoraMs: AGORA_MS + minutos * MIN }));
  const b = esperar('q-baixa', 'baixa', 0, '/projeto-ficticio-a');
  const n = esperar('q-normal', 'normal', 1, '/projeto-ficticio-b');
  const a = esperar('q-alta', 'alta', 2, '/projeto-ficticio-c');
  assert.ok(!b.admitido && !n.admitido && !a.admitido);
  if (!a.admitido) assert.equal(a.posicao, 1, 'alta passa a frente de quem chegou antes');
  assert.deepEqual(esperaPorPerfil().filter(x => x.perfil === perfil.id).map(x => [x.posicao, x.thread]),
    [[1, 'q-alta'], [2, 'q-normal'], [3, 'q-baixa']]);
  const livre = { vivas: [], completa: true };
  const tentativa = (thread: string, prioridade: 'alta' | 'normal' | 'baixa', projeto: string) =>
    admitirNoPerfil(pedido(perfil, thread, { limite: 1, esperar: true, prioridade, projeto, leitura: livre,
      agoraMs: AGORA_MS + 3 * MIN }));
  assert.equal(tentativa('q-baixa', 'baixa', '/projeto-ficticio-a').admitido, false, 'a baixa nao toma a vaga da alta');
  assert.equal(tentativa('q-normal', 'normal', '/projeto-ficticio-b').admitido, false);
  assert.equal(tentativa('q-alta', 'alta', '/projeto-ficticio-c').admitido, true);
  assert.deepEqual(esperaPorPerfil().filter(x => x.perfil === perfil.id).map(x => x.thread), ['q-normal', 'q-baixa'],
    'a antiguidade de quem espera nao muda com as tentativas');
});

// ---------------------------------------------------------------------------
// T6: rodizio, recusa e espera no despacho principal.
// ---------------------------------------------------------------------------

const PROMPT = 'RM-117: despacho com limite de sessoes por perfil';

function manifestoComCarga(p: ProjetoDeTeste): void {
  fs.appendFileSync(path.join(p.dir, 'orkastery.yaml'), '\nconcurrency:\n  max_parallel_threads: 4\nruntime_profiles:\n  distribuir: carga\n');
  p.carregado = exigirManifesto(p.dir);
}

/** A fonte de sessoes falsa do despacho: `ocupadas(perfil, chamada)` diz as sessoes vivas de cada perfil limitado. */
function fonteFalsa(ocupadas: (perfil: string, chamada: number) => string[]): { restaurar: () => void; chamadas: () => number } {
  let n = 0;
  const m = mock.method(sessoesContasModulo, 'leiturasDosPerfis', (_raiz: string, _rt: string, o: { ids?: string[] } = {}) => {
    n++;
    return new Map((o.ids ?? []).map(id => [id, { perfil: id, vivas: ocupadas(id, n), completa: true, fontes: [] }]));
  });
  return { restaurar: () => m.mock.restore(), chamadas: () => n };
}

const despachosDe = (p: ProjetoDeTeste, thread: string) =>
  lerLedger(dirThread(p.dir, thread)).filter(e => e.tipo === 'phase_dispatch');
const recusasDe = (p: ProjetoDeTeste, thread: string) =>
  lerLedger(dirThread(p.dir, thread)).filter(e => e.tipo === 'slot_refused' && e.motivo === 'concurrency.profile-limit');

test('RM117-P03 caso 1: perfil no limite fica fora do rodizio por carga, sem conferir login nem abrir sessao', () => {
  const p = projetoTemporario('rm117-p03-rodizio');
  const claude = runtimePorConta('rm117-p03-rodizio');
  const fonte = fonteFalsa((id) => id === 'cheio' ? ['viva-1'] : []);
  try {
    manifestoComCarga(p);
    const dirCheio = claude.conta(p.dir, 'cheio');
    claude.conta(p.dir, 'livre');
    definirLimiteDoPerfil(p.dir, 'cheio', 1);
    const { thread } = novaThread(p.carregado, { nome: 'rodizio', modo: 'auto' });
    const r = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg' });
    assert.equal(r.bloqueado, false, r.erro);
    assert.deepEqual(despachosDe(p, thread.id).map(e => (e.perfil as { id: string }).id), ['livre']);
    assert.deepEqual(claude.envs().filter(l => l.endsWith(dirCheio)).map(l => l.split(' ')[0]).filter(c => c !== 'agents'), [],
      'o perfil cheio so foi listado pela carga: nem login conferido nem despacho');
    assert.equal(recusasDe(p, thread.id).length, 0, 'havia alternativa: nada recusado');
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

test('RM117-P03 caso 2: sem alternativa, a recusa e tipada no ledger e a desistencia sem espera nao deixa entrada', () => {
  const p = projetoTemporario('rm117-p03-recusa');
  const claude = runtimePorConta('rm117-p03-recusa');
  const fonte = fonteFalsa(() => ['viva-1', 'viva-2']);
  try {
    manifestoComCarga(p);
    claude.conta(p.dir, 'unico');
    definirLimiteDoPerfil(p.dir, 'unico', 2);
    const { thread } = novaThread(p.carregado, { nome: 'recusa', modo: 'auto' });
    const r = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg' });
    assert.equal(r.bloqueado, true);
    assert.equal(r.motivo, 'concurrency.profile-limit');
    assert.equal(r.sessionId, null);
    assert.match(r.erro ?? '', /^concurrency\.profile-limit: o perfil unico tem 2 de 2 vaga\(s\) ocupada\(s\); espere a vez com --esperar/);
    assert.equal(despachosDe(p, thread.id).length, 0, 'nenhuma sessao aberta');
    const [recusa] = recusasDe(p, thread.id);
    assert.deepEqual({ perfil: recusa.perfil, limite: recusa.limite, ocupadas: recusa.ocupadas, naFila: recusa.naFila },
      { perfil: 'unico', limite: 2, ocupadas: 2, naFila: false });
    assert.equal(lerEstadoDaAdmissao().fila.some(e => e.thread === thread.id), false);
    assert.equal(lerEstadoDaAdmissao().reservas.some(e => e.thread === thread.id), false);
    const pedido = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg', perfil: 'unico' });
    assert.equal(pedido.motivo, 'concurrency.profile-limit', 'o perfil pedido tambem passa pela admissao');
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

test('RM117-P03 caso 3: com --esperar a thread entra na fila, recebe a vaga quando ela abre e vincula a sessao', () => {
  const p = projetoTemporario('rm117-p03-espera');
  const claude = runtimePorConta('rm117-p03-espera');
  const filaDurante: string[][] = [];
  let threadId = '';
  const fonte = fonteFalsa((_id, n) => {
    if (n >= 2) filaDurante.push(lerEstadoDaAdmissao().fila.filter(e => e.thread === threadId).map(e => e.prioridade));
    return n <= 2 ? ['viva-1'] : [];
  });
  try {
    manifestoComCarga(p);
    claude.conta(p.dir, 'espera');
    definirLimiteDoPerfil(p.dir, 'espera', 1);
    const { thread } = novaThread(p.carregado, { nome: 'espera', modo: 'auto', prioridade: 'baixa' });
    threadId = thread.id;
    const r = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg', esperarMs: 30_000 });
    assert.equal(r.bloqueado, false, r.erro);
    assert.ok(r.sessionId);
    assert.deepEqual(filaDurante[0], ['baixa'], 'enquanto espera, a thread esta na fila da conta com a prioridade dela');
    const reserva = lerEstadoDaAdmissao().reservas.find(x => x.thread === thread.id)!;
    assert.deepEqual([reserva.estado, reserva.sessionId], ['vinculada', r.sessionId]);
    assert.equal(lerEstadoDaAdmissao().fila.some(e => e.thread === thread.id), false, 'admitida, sai da fila');
    assert.equal(recusasDe(p, thread.id).length >= 1, true, 'a espera registrou a recusa tipada antes da vaga');
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

test('RM117-P03 caso 4: quem esta a frente na fila fica com a vaga; a desistencia apos o prazo tira a entrada', () => {
  const p = projetoTemporario('rm117-p03-frente');
  const claude = runtimePorConta('rm117-p03-frente');
  const fonte = fonteFalsa(() => []);
  try {
    manifestoComCarga(p);
    const dir = claude.conta(p.dir, 'frente');
    definirLimiteDoPerfil(p.dir, 'frente', 1);
    const alta = admitirNoPerfil({ perfil: { id: 'frente', runtime: 'claude-bg', configDir: dir }, limite: 1,
      projeto: '/outro-projeto-ficticio', thread: 'ork-outra-alta', fase: 'GO', prioridade: 'alta',
      leitura: { vivas: ['viva-externa'], completa: true }, esperar: true, staleMin: 30 });
    assert.equal(alta.admitido, false);
    const { thread } = novaThread(p.carregado, { nome: 'frente', modo: 'auto' });
    const r = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: PROMPT, runtime: 'claude-bg', esperarMs: 2500 });
    assert.equal(r.motivo, 'concurrency.profile-limit');
    assert.match(r.erro ?? '', /tem 0 de 1 vaga\(s\) ocupada\(s\) e 1 thread\(s\) a frente na fila/);
    assert.equal(despachosDe(p, thread.id).length, 0);
    assert.ok(recusasDe(p, thread.id).every(e => e.aFrente === 1 && e.naFila === true && e.posicao === 2));
    assert.deepEqual(lerEstadoDaAdmissao().fila.filter(e => e.perfil === 'frente').map(e => e.thread), ['ork-outra-alta'],
      'a desistencia tira so a entrada desta thread');
    const en = msg('en').phase, pt = msg('pt-BR').phase;
    assert.equal(en.perfilSemVaga('frente', 0, 1, 1), 'concurrency.profile-limit: profile frente has 0 of 1 slot(s) in use and 1 thread(s) ahead in the queue');
    assert.equal(pt.perfilSemVaga('frente', null, 1, 0),
      'concurrency.profile-limit: o perfil frente tem limite 1 e o inventario de sessoes nao concluiu; inventario inconclusivo nunca vale vaga');
    assert.match(en.perfilSemVagaCorrecao(thread.id, 'frente'), /^wait for the turn with --esperar <min> .*ork accounts limite frente <n> changes the limit; ork thread prioridade \S+ alta changes the turn$/);
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

// ---------------------------------------------------------------------------
// T8: retomada, recuperacao e perfil explicito pela mesma admissao.
// ---------------------------------------------------------------------------

/** O prompt ja gravado que a retomada devolve ao runtime, com o sha256 que o ledger guardaria. */
function promptGravado(p: ProjetoDeTeste, thread: string): { caminho: string; sha: string } {
  const caminho = path.join(dirThread(p.dir, thread), 'prompts', 'rm117-retomada.md');
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, PROMPT);
  return { caminho, sha: createHash('sha256').update(PROMPT).digest('hex') };
}

/** As chamadas do `claude` do perfil que nao sao a listagem de sessoes: login conferido ou despacho. */
const chamadasDoPerfil = (claude: ReturnType<typeof runtimePorConta>, dirConta: string): string[] =>
  claude.envs().filter(l => l.endsWith(dirConta)).map(l => l.split(' ')[0]).filter(c => c !== 'agents');

test('RM117-P05 caso 1: retomada e recuperacao sem vaga nao chamam o adaptador; com a vaga, a reserva vincula a sessao', () => {
  const p = projetoTemporario('rm117-p05-retomada');
  const claude = runtimePorConta('rm117-p05-retomada');
  let cheio = true;
  const fonte = fonteFalsa(() => cheio ? ['viva-1'] : []);
  try {
    manifestoComCarga(p);
    const dirConta = claude.conta(p.dir, 'unico');
    definirLimiteDoPerfil(p.dir, 'unico', 1);
    const { thread } = novaThread(p.carregado, { nome: 'retomada', modo: 'auto' });
    const { caminho, sha } = promptGravado(p, thread.id);
    for (const [origem, checkpoint] of [['retry', false], ['retry.retomada', true], ['retry.recuperacao', false]] as const) {
      const r = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
        { runtime: 'claude-bg', origem, checkpoint });
      assert.equal(r.ok, false, origem);
      assert.equal(r.motivo, 'concurrency.profile-limit', origem);
      assert.equal(r.sessionId, null, origem);
      assert.match(r.detalhe, /^concurrency\.profile-limit: o perfil unico tem 1 de 1 vaga\(s\) ocupada\(s\); espere a vez com --esperar/);
    }
    assert.deepEqual(chamadasDoPerfil(claude, dirConta), [], 'sem vaga, nem login conferido nem despacho');
    assert.equal(despachosDe(p, thread.id).length, 0, 'nenhuma sessao aberta pela retomada');
    const recusas = recusasDe(p, thread.id);
    assert.deepEqual(recusas.map(e => [e.origem, e.perfil, e.limite, e.ocupadas]),
      [['retry', 'unico', 1, 1], ['retry.retomada', 'unico', 1, 1], ['retry.recuperacao', 'unico', 1, 1]]);
    assert.deepEqual(recusas.filter(e => e.origem !== 'retry.retomada').map(e => e.promptSha256), [sha, sha],
      'o prompt gravado espera a vez com o mesmo sha256');
    assert.equal(lerEstadoDaAdmissao().reservas.some(x => x.thread === thread.id), false, 'a recusa nao deixa reserva');
    cheio = false;
    const r = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha, { runtime: 'claude-bg' });
    assert.equal(r.ok, true, r.detalhe);
    assert.ok(r.sessionId);
    const reserva = lerEstadoDaAdmissao().reservas.find(x => x.thread === thread.id)!;
    assert.deepEqual([reserva.perfil, reserva.estado, reserva.sessionId], ['unico', 'vinculada', r.sessionId]);
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

test('RM117-P05 caso 2: o retry entra na mesma ordem de espera das threads comuns', () => {
  const p = projetoTemporario('rm117-p05-ordem');
  const claude = runtimePorConta('rm117-p05-ordem');
  const fonte = fonteFalsa(() => []);
  try {
    manifestoComCarga(p);
    const dir = claude.conta(p.dir, 'ordem');
    definirLimiteDoPerfil(p.dir, 'ordem', 1);
    const alta = admitirNoPerfil({ perfil: { id: 'ordem', runtime: 'claude-bg', configDir: dir }, limite: 1,
      projeto: '/outro-projeto-ficticio', thread: 'ork-outra-alta', fase: 'GO', prioridade: 'alta',
      leitura: { vivas: ['viva-externa'], completa: true }, esperar: true, staleMin: 30 });
    assert.equal(alta.admitido, false);
    const { thread } = novaThread(p.carregado, { nome: 'ordem', modo: 'auto', prioridade: 'baixa' });
    const { caminho, sha } = promptGravado(p, thread.id);
    const r = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
      { runtime: 'claude-bg', origem: 'retry', esperar: true });
    assert.equal(r.motivo, 'concurrency.profile-limit', 'a vaga livre e de quem esta a frente na fila');
    assert.match(r.detalhe, /tem 0 de 1 vaga\(s\) ocupada\(s\) e 1 thread\(s\) a frente na fila/);
    assert.equal(despachosDe(p, thread.id).length, 0);
    const [recusa] = recusasDe(p, thread.id);
    assert.deepEqual([recusa.aFrente, recusa.naFila, recusa.posicao], [1, true, 2]);
    assert.deepEqual(lerEstadoDaAdmissao().fila.filter(e => e.perfil === 'ordem').map(e => [e.thread, e.prioridade]),
      [['ork-outra-alta', 'alta'], [thread.id, 'baixa']], 'o retry espera na fila comum, atras da prioridade alta');
    sairDaFilaDoPerfil('/outro-projeto-ficticio', 'ork-outra-alta');
    const vez = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
      { runtime: 'claude-bg', origem: 'retry', esperar: true });
    assert.equal(vez.ok, true, vez.detalhe);
    assert.equal(lerEstadoDaAdmissao().fila.some(e => e.thread === thread.id), false, 'admitido, o retry sai da fila');
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

test('RM117-P05 caso 3: o perfil explicito do degrau outro-perfil atravessa a admissao comum e nunca chega ao adaptador cheio', () => {
  const p = projetoTemporario('rm117-p05-escada');
  const claude = runtimePorConta('rm117-p05-escada');
  const fonte = fonteFalsa((id) => id === 'cheio' ? ['viva-1'] : []);
  try {
    manifestoComCarga(p);
    const dirCheio = claude.conta(p.dir, 'cheio');
    claude.conta(p.dir, 'livre');
    definirLimiteDoPerfil(p.dir, 'cheio', 1);
    const { thread } = novaThread(p.carregado, { nome: 'escada', modo: 'auto' });
    const { caminho, sha } = promptGravado(p, thread.id);
    // O destino que runtime-escada.ts entrega ao retry: runtime e perfil explicitos, pelo mesmo `redespachar`.
    const r = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
      { runtime: 'claude-bg', perfil: 'cheio', origem: 'retry.escada' });
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'concurrency.profile-limit', 'o perfil explicito nao contorna a admissao');
    assert.equal(despachosDe(p, thread.id).length, 0);
    assert.equal(chamadasDoPerfil(claude, dirCheio).some(c => c !== 'auth'), false, 'o perfil cheio nunca recebe despacho');
    assert.equal(lerEstadoDaAdmissao().reservas.some(x => x.thread === thread.id), false);
    const pedido = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
      { runtime: 'claude-bg', perfil: 'cheio', perfilPedido: { id: 'cheio', runtime: 'claude-bg' }, origem: 'retry' });
    assert.equal(pedido.motivo, 'concurrency.profile-limit', 'o perfil pedido pelo dono tambem');
    assert.deepEqual(recusasDe(p, thread.id).map(e => [e.origem, e.perfil, (e.perfilPedido as { id?: string } | undefined)?.id ?? null]),
      [['retry.escada', 'cheio', null], ['retry', 'cheio', 'cheio']]);
    const livre = redespachar(p.carregado, lerThread(p.dir, thread.id), 'GOAL', caminho, sha,
      { runtime: 'claude-bg', perfil: 'livre', origem: 'retry.escada' });
    assert.equal(livre.ok, true, livre.detalhe);
    assert.deepEqual(despachosDe(p, thread.id).map(e => (e.perfil as { id: string }).id), ['livre']);
  } finally { fonte.restaurar(); claude.restaurar(); p.limpar(); }
});

// ---------------------------------------------------------------------------
// T9: a espera pela vaga do perfil e do orquestrador, nunca do dono.
// ---------------------------------------------------------------------------

test('RM117-HITL caso 1: concurrency.profile-limit e do orquestrador, com espera automatica e fora da escalacao humana', () => {
  assert.equal(quemDecide('concurrency.profile-limit'), 'orquestrador');
  assert.equal(MOTIVOS_DO_ORQUESTRADOR.includes('concurrency.profile-limit'), true);
  assert.equal((MOTIVOS_DE_ESCALACAO_HUMANA as readonly string[]).includes('concurrency.profile-limit'), false);
  const politica = politicaDoMotivo('concurrency.profile-limit');
  assert.deepEqual([politica.acao, politica.automatica], ['esperar-janela', true]);
  assert.equal(quemDecide('motivo.sem-classificacao'), 'dono', 'o padrao continua o dono');
});

test('RM117-HITL caso 2: o pulse poe a espera pela vaga do perfil na faixa automatica, e nunca na fila do dono', () => {
  const p = projetoTemporario('rm117-hitl-pulse');
  try {
    const comum = novaThread(p.carregado, { nome: 'comum', modo: 'auto' }).thread;
    const adotada = novaThread(p.carregado, { nome: 'adotada', modo: 'auto' }).thread;
    adotada.origem = 'adocao';
    gravarThread(p.dir, adotada);
    for (const t of [comum, adotada]) {
      registrar(dirThread(p.dir, t.id), t.id, 'gate_blocked', { gate: 'phase.dispatch', fase: 'GO',
        motivo: 'concurrency.profile-limit', detalhe: 'concurrency.profile-limit: o perfil unico tem 1 de 1 vaga(s) ocupada(s)' });
    }
    const quando = '2026-12-08T12:00:00Z';
    const monitor = montarMonitor(p.carregado, { agora: quando });
    const radar = varrerSessoes({ raiz: p.dir, semLogs: true, agora: quando, consulta: { ok: true, sessoes: [], detalhe: '' } });
    const pulse = comporPulse(p.carregado, { radar, monitor, batch: [], orfas: [] });
    const doMotivo = (itens: { motivo: string; thread: string | null }[]) =>
      itens.filter(i => i.motivo === 'concurrency.profile-limit').map(i => i.thread);
    assert.deepEqual(doMotivo(pulse.precisaDeHumanoAgora), [], 'o dono nao e chamado a decidir a vaga do perfil');
    assert.deepEqual(doMotivo(pulse.acoesAutomaticas), [comum.id], 'a thread comum espera na faixa automatica');
  } finally { p.limpar(); }
});

// ---------------------------------------------------------------------------
// T11: README e referencia bilingue com o mesmo contrato.
// ---------------------------------------------------------------------------

const RAIZ_DO_REPO = path.resolve(__dirname, '../../..');
const lerDoRepo = (rel: string): string => fs.readFileSync(path.join(RAIZ_DO_REPO, rel), 'utf8');

/** Os trechos normativos que cada README e a referencia do mesmo idioma dizem com as mesmas palavras. */
const CONTRATO_PAREADO: ReadonlyArray<{ readme: string; referencia: string; trechos: readonly string[] }> = [
  { readme: 'README.md', referencia: 'docs/referencia/cli.en.md', trechos: [
    'ork accounts limite <id>', 'ork thread prioridade <thread-id>', '`concurrency.profile-limit`', '`thread_priority_changed`',
    'A profile without a cap keeps the rotation by load unchanged',
    'An inconclusive session inventory never counts as a free slot',
    'with `--esperar` the thread waits in the account queue',
    'The queue order is `alta`, `normal`, `baixa`, then the oldest entry, then the thread id',
    'The cap is separate from `max_parallel_threads` and from the heavy queue',
  ] },
  { readme: 'README.pt-BR.md', referencia: 'docs/referencia/cli.md', trechos: [
    'ork accounts limite <id>', 'ork thread prioridade <thread-id>', '`concurrency.profile-limit`', '`thread_priority_changed`',
    'Perfil sem limite mantém o rodízio por carga igual',
    'Inventário de sessões inconclusivo nunca vale vaga livre',
    'com `--esperar`, a thread espera na fila da conta',
    'A ordem da fila é `alta`, `normal`, `baixa`, depois a entrada mais antiga, depois o id da thread',
    'O limite é separado de `max_parallel_threads` e da fila pesada',
  ] },
];

test('RM117-P07 caso 1: cada README diz o mesmo contrato que a referencia do seu idioma, sem prometer publicacao', () => {
  for (const { readme, referencia, trechos } of CONTRATO_PAREADO) {
    const doReadme = lerDoRepo(readme), daReferencia = lerDoRepo(referencia);
    for (const trecho of trechos) {
      assert.ok(doReadme.includes(trecho), `${readme}: ${trecho}`);
      assert.ok(daReferencia.includes(trecho), `${referencia}: ${trecho}`);
    }
    const daRm117 = (texto: string) => texto.split('\n').filter(l => l.includes('RM-117')).join('\n');
    for (const texto of [daRm117(doReadme), daRm117(daReferencia)]) {
      assert.doesNotMatch(texto, /\b0\.6\.2[3-9]\b|publicad[ao] em|released in|shipped in/i, 'sem prometer publicacao');
    }
  }
  const refEn = lerDoRepo('docs/referencia/cli.en.md'), refPt = lerDoRepo('docs/referencia/cli.md');
  for (const campo of ['limiteSessoesVivas', 'ocupacao', 'conhecida', 'inconclusiva', 'nao-consultada', 'explicita', 'anterior', 'alterada']) {
    assert.ok(refEn.includes(campo) && refPt.includes(campo), `campo JSON ${campo} nas duas referencias`);
  }
});

// ---------------------------------------------------------------------------
// T12: guias, pagina RM-117 e indice do roadmap.
// ---------------------------------------------------------------------------

const PAGINA_RM117 = 'docs/roadmap/RM-117-limite-de-sessoes-por-perfil-e-prioridade-de-threads.md';

test('RM117-P07 caso 2: os guias explicam a capacidade por perfil e a mesma vaga para despacho, retomada e recuperacao', () => {
  const modos = lerDoRepo('docs/guias/modos.md');
  for (const trecho of ['Capacidade por perfil (RM-117)', '`ork accounts limite <id> <1-64>`',
    'Perfil sem limite mantém o rodízio por carga igual', '`concurrency.profile-limit` e nenhum adaptador é chamado',
    'Inventário de sessões\ninconclusivo nunca vale vaga livre',
    'O limite é separado de\n`max_parallel_threads`, que conta threads do projeto, e da fila pesada do verify, que segue igual'])
    assert.ok(modos.includes(trecho), `modos.md: ${trecho}`);
  const conducao = lerDoRepo('docs/guias/conducao-pela-sentinela.md');
  for (const trecho of ['### A vaga do perfil (RM-117)',
    'despacho, retomada e recuperação aguardam a mesma vaga por prioridade e antiguidade',
    '`alta`, `normal`, `baixa`, depois a entrada mais antiga, depois o id da thread',
    'grava `slot_refused` e nunca vira pergunta ao dono', 'nem com o perfil explícito do degrau outro-perfil'])
    assert.ok(conducao.includes(trecho), `conducao-pela-sentinela.md: ${trecho}`);
});

test('RM117-P07 caso 3: a pagina RM-117 liga RM-056 e RM-076, e o indice tem uma unica entrada para ela', () => {
  const pagina = lerDoRepo(PAGINA_RM117);
  assert.match(pagina, /^id: RM-117$/m);
  assert.match(pagina, /^titulo: Limite de sessões por perfil e prioridade entre threads$/m);
  assert.match(pagina, /^  thread: ork-issue326ite5$/m);
  assert.match(pagina, /a RM-056 dá o rodízio por carga que a admissão preserva; a RM-076 dá a fila pesada, que segue separada/);
  if (/^  deploy: Não implantado$/m.test(pagina)) {
    assert.match(pagina, /Este estado não afirma publicação ou implantação\./);
  } else {
    assert.match(pagina, /^  deploy: Produção$/m);
    assert.match(pagina, /saiu na 0\.6\.23/);
    assert.doesNotMatch(pagina, /Este estado não afirma publicação ou implantação\./);
  }
  const indice = lerDoRepo('docs/roadmap/README.md');
  const linhas = indice.split('\n').filter(l => l.includes('[RM-117]'));
  assert.equal(linhas.length, 1, 'uma unica entrada no indice');
  assert.ok(linhas[0].includes(`(${path.basename(PAGINA_RM117)})`), 'a entrada liga a pagina');
  assert.match(linhas[0], /\| Limite de sessões por perfil e prioridade entre threads \|/);
});

// ---------------------------------------------------------------------------
// T13: CHANGELOG, destino no fluxo do item e retratos que acompanham a Torre.
// ---------------------------------------------------------------------------

test('RM117-P07 caso 4: a candidata RM-117 fica em Nao publicado ou na versao 0.6.23', () => {
  const changelog = lerDoRepo('CHANGELOG.md');
  const secao = (cabecalho: string): string => {
    const inicio = changelog.indexOf(cabecalho);
    if (inicio < 0) return '';
    const proxima = changelog.indexOf('\n## ', inicio + cabecalho.length);
    return changelog.slice(inicio, proxima < 0 ? changelog.length : proxima);
  };
  const itensRm117 = (texto: string): string[] => texto.split('\n')
    .filter(l => l.startsWith('- ') && l.includes('RM-117'));
  const itensNaoPublicados = itensRm117(secao('## Não publicado'));
  const itensDa0623 = itensRm117(secao('## [0.6.23] - 2026-12-08'));
  const todosOsItens = itensRm117(changelog);
  const antesDoFecho = itensNaoPublicados.length === 1 && itensDa0623.length === 0;
  const depoisDoFecho = itensNaoPublicados.length === 0 && itensDa0623.length === 1;
  assert.ok(antesDoFecho || depoisDoFecho,
    'um unico item da RM-117 fica em Nao publicado antes do fecho ou na 0.6.23 depois dele');
  assert.equal(todosOsItens.length, 1, 'a RM-117 nao aparece simultaneamente, duplicada ou em outra versao');
  const item = (antesDoFecho ? itensNaoPublicados : itensDa0623)[0];
  assert.match(item, /\(RM-117, alvo 0\.6\.24\)/);
  for (const trecho of ['`ork accounts limite <id> <1-64>`', '`ork thread new --prioridade`', '`ork thread prioridade`',
    'Perfil sem limite mantém o rodízio por carga', '`concurrency.profile-limit`', 'o JSON só recebe campos aditivos'])
    assert.ok(item.includes(trecho), trecho);
  assert.doesNotMatch(item, /RM-111|lançad[ao]|foi entregue|publicad[ao] em|implantad[ao] em/i);
});

test('RM117-FLUXO caso 1: concurrency.profile-limit tem destino no fluxo do item e a tabela fica completa', () => {
  assert.deepEqual(REGRAS_DE_MOTIVO['concurrency.profile-limit'], { destino: 'motivo_nao_ratificado' });
  assert.doesNotThrow(() => conferirTabelaDeMotivos());
});

test('RM117-RET caso 1: o recibo F3b guarda o sha256 da frase da Torre que o adaptador instala', () => {
  const frases = path.join(RAIZ_DO_REPO, 'adapters/claude-code/mods/ork-torre/hooks/frases.ts');
  const conteudo = fs.readFileSync(frases);
  assert.ok(conteudo.toString('utf8').includes("'concurrency.profile-limit': 'o perfil está no limite e a thread espera a vaga'"));
  const sha = createHash('sha256').update(conteudo).digest('hex').slice(0, 16);
  const f3b = JSON.parse(lerDoRepo('core/test/fixtures/locale-f3b-pt-BR.json')) as Record<string, string>;
  assert.ok(f3b['cli adapter: recibo do claude-code'].split('\n').includes(`mods/ork-torre/hooks/frases.ts sha:${sha}`),
    'a entrada do recibo do claude-code acompanha o frases.ts atual');
});
