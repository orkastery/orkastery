/**
 * RM-120: a pausa humana vale no despacho, e toda recomendação de saída é aceita pelo núcleo.
 *
 * Todo caso roda em repositório temporário, com runtime falso e ingresso SIMULADO. Nenhum caso
 * consulta perfil, adaptador ou estado operacional real. Os nomes seguem `RM120-<GRUPO>: <descrição>`,
 * contados por `core/scripts/conferir-casos.cjs`.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { projetoTemporario, ProjetoDeTeste, runtimeFalso } from './apoio';
import { aprovarSimulado, CHAVE_SIMULADA, comCredencialSimulada } from './hitl-simulado';
import { cliNoProcesso } from './cli-in-processo';
import { abrirPedidoGate, assinaturaDaResposta, responderGate } from '../src/hitl-gates';
import { lerLedger, registrar } from '../src/ledger';
import { criarServidorMcp } from '../src/mcp-server';
import { definicaoDoModo } from '../src/modos';
import { ehAprovacaoDaPausa } from '../src/ocupacao';
import { montarMonitor } from '../src/orquestracao';
import { pendenciaDoDono } from '../src/parado-no-condutor';
import { pausaSemAprovacaoNoDespacho, rodarFase } from '../src/phase';
import { caminhoThread, dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { EventoLedger, Fase, Modo, Thread } from '../src/types';

type Cenario = { p: ProjetoDeTeste; limpar: () => void };

/** Projeto temporario com o runtime falso no PATH; nada real e lido. */
function cenario(nome: string): Cenario {
  const p = projetoTemporario(`rm120-${nome}`);
  const runtime = runtimeFalso(`rm120-${nome}`);
  return { p, limpar: () => { runtime.restaurar(); p.limpar(); } };
}

function thread(c: Cenario, nome: string, modo: Modo, variante?: 'goal-plan'): Thread {
  return novaThread(c.p.carregado, { nome, modo, ...(variante ? { variante } : {}) }).thread;
}

function eventos(c: Cenario, id: string): EventoLedger[] {
  return lerLedger(dirThread(c.p.dir, id));
}

/** O despacho como o CLI e o MCP o fazem, com a credencial SIMULADA que o portao reconfere. */
function despachar(c: Cenario, id: string, fase: Fase, dryRun = true) {
  return comCredencialSimulada(() => rodarFase(c.p.carregado, id, { fase, prompt: `pedido SIMULADO ${fase}`, dryRun }));
}

/** A recusa do portao: tipada, com a correcao aceita e sem nada gravado. */
function assertRecusaSemEscrita(c: Cenario, id: string, fase: Fase, blocoEsperado: string): void {
  const antesLedger = eventos(c, id).length;
  const antesThread = fs.readFileSync(caminhoThread(c.p.dir, id), 'utf8');
  const trabalho = path.join(dirThread(c.p.dir, id), 'trabalho');
  const trabalhoAntes = fs.existsSync(trabalho);
  const r = despachar(c, id, fase, false);
  assert.equal(r.bloqueado, true, `${fase} precisa ser recusada`);
  assert.equal(r.motivo, 'human.pending');
  assert.equal(r.correcao, `ork gate request ${id}`);
  assert.equal(r.sessionId, null);
  assert.match(String(r.erro), new RegExp(`o bloco ${blocoEsperado} pausa`));
  assert.equal(eventos(c, id).length, antesLedger, 'a recusa nao grava evento, nem gate_blocked');
  assert.equal(fs.readFileSync(caminhoThread(c.p.dir, id), 'utf8'), antesThread, 'a recusa nao grava a thread');
  assert.equal(fs.existsSync(trabalho), trabalhoAntes, 'a recusa nao cria o diretorio de trabalho');
}

/** Responde um pedido aberto pelo ingresso SIMULADO, como o `aprovarSimulado` faz para a pausa. */
function responderSimulado(c: Cenario, id: string, pedidoId: string, resposta: string) {
  return comCredencialSimulada(() => {
    const r = { resposta, origem: 'telegram' as const, por: 'telegram:42',
      mensagem: `telegram:-7:${randomUUID()}`, recebidoEm: new Date().toISOString() };
    return responderGate(c.p.dir, id, pedidoId, { ...r, prova: assinaturaDaResposta(id, pedidoId, r, CHAVE_SIMULADA) });
  });
}

/** Escalacao de retry.max_tentativas na fase, com o pedido aberto e a autorizacao SIMULADA respondida. */
function autorizarEscalacao(c: Cenario, id: string, fase: Fase): void {
  const t = lerThread(c.p.dir, id); t.faseAtual = fase; gravarThread(c.p.dir, t);
  registrar(dirThread(c.p.dir, id), id, 'retry_escalated', { fase, motivo: 'phase.no-work-evidence',
    origem: 'retry.run', tentativas: 3, limite: 3, modo: t.modo, razao: 'fixture SIMULADA' });
  const pedido = comCredencialSimulada(() => abrirPedidoGate(c.p.dir, id, 'retry.max_tentativas'));
  responderSimulado(c, id, pedido.id, 'a');
}

function pausasNoMonitor(c: Cenario, id: string) {
  return montarMonitor(c.p.carregado, { semRuntime: true }).linhas.find((l) => l.thread === id)?.pausas ?? [];
}

test('RM120-DESPACHO: #Classic recusa o PLAN sem a aprovação do GOAL antes de qualquer escrita e aceita depois dela', () => {
  const c = cenario('classic');
  try {
    const t = thread(c, 'classic', 'classic');
    assertRecusaSemEscrita(c, t.id, 'PLAN', 'GOAL');
    aprovarSimulado(c.p.dir, t.id, 'GOAL');
    const aceito = despachar(c, t.id, 'PLAN', false);
    assert.equal(aceito.bloqueado, false, aceito.erro);
    assert.ok(aceito.sessionId, 'com a aprovacao correlacionada, o mesmo despacho abre a sessao');
    assert.equal(fs.existsSync(path.join(dirThread(c.p.dir, t.id), 'trabalho')), true, 'o despacho aceito cria o trabalho');
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: #Maestro recusa o GO sem a aprovação das premissas, igual no CLI e no MCP', async () => {
  const c = cenario('maestro');
  try {
    const t = thread(c, 'maestro', 'maestro');
    assertRecusaSemEscrita(c, t.id, 'GO', 'GOAL-PLAN');
    // CLI e MCP convergem em `rodarFase`: a mesma recusa, sem portao paralelo.
    const antes = eventos(c, t.id).length;
    const cli = cliNoProcesso({ cwd: c.p.dir, env: { ...process.env }, args: ['phase', 'run', t.id, 'GO', '--prompt', 'pedido SIMULADO'] });
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.match(cli.stderr, /human\.pending/);
    assert.ok(cli.stderr.includes(`ork gate request ${t.id}`), cli.stderr);
    assert.equal(/gate_blocked/.test(cli.stdout + cli.stderr), false, 'o CLI nao anuncia gate_blocked que nao foi gravado');
    const servidor = criarServidorMcp({ projeto: c.p.dir, host: 'codex' });
    const cliente = new Client({ name: 'fixture-MCP-SIMULADA', version: '1' }, { capabilities: {} });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
      await servidor.connect(st); await cliente.connect(ct);
      const r = await cliente.callTool({ name: 'ork_phase_run', arguments: { threadId: t.id, fase: 'GO', prompt: 'pedido SIMULADO' } });
      const corpo = JSON.parse((r.content as Array<{ type: string; text: string }>).map((x) => x.text).join(''));
      assert.equal(corpo.bloqueado, true);
      assert.equal(corpo.motivo, 'human.pending');
      assert.equal(corpo.correcao, `ork gate request ${t.id}`);
    } finally { await cliente.close(); await servidor.close(); }
    assert.equal(eventos(c, t.id).length, antes, 'nem o CLI nem o MCP gravam a recusa');
    aprovarSimulado(c.p.dir, t.id, 'PLAN');
    const aceito = despachar(c, t.id, 'GO');
    assert.equal(aceito.bloqueado, false, aceito.erro);
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: o salto de bloco exige a aprovação de cada bloco pausado anterior', () => {
  const c = cenario('salto');
  try {
    const t = thread(c, 'salto', 'classic');
    aprovarSimulado(c.p.dir, t.id, 'GOAL');
    // O GOAL aprovado nao basta para pular o PLAN: GO e CHECK esperam a pausa do PLAN.
    assertRecusaSemEscrita(c, t.id, 'GO', 'PLAN');
    assertRecusaSemEscrita(c, t.id, 'CHECK', 'PLAN');
    aprovarSimulado(c.p.dir, t.id, 'PLAN');
    assert.equal(despachar(c, t.id, 'GO').bloqueado, false);
    // O bloco SHIP-MASTER vem depois do GO-CHECK, que tambem pausa.
    assertRecusaSemEscrita(c, t.id, 'SHIP', 'GO-CHECK');
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: só a aprovação da fase final com o pausaSobre do bloco fecha a pausa', () => {
  const c = cenario('correlacao');
  try {
    const t = thread(c, 'correlacao', 'maestro');
    const bloco = t.blocos[0];
    const base = { tipo: 'human_gate', estado: 'aprovado', ts: new Date().toISOString(), thread: t.id } as EventoLedger;
    assert.equal(ehAprovacaoDaPausa({ ...base, fase: 'PLAN', sobre: 'premissas' }, bloco), true);
    assert.equal(ehAprovacaoDaPausa({ ...base, fase: 'GOAL', sobre: 'premissas' }, bloco), false, 'outra fase');
    assert.equal(ehAprovacaoDaPausa({ ...base, fase: 'PLAN', sobre: 'plano' }, bloco), false, 'outro sobre');
    assert.equal(ehAprovacaoDaPausa({ ...base, fase: 'PLAN' }, bloco), false, 'sem sobre');
    assert.equal(ehAprovacaoDaPausa({ ...base, fase: 'PLAN', sobre: 'premissas', estado: 'recusado' }, bloco), false);
    // No #Classic, a aprovacao provada do GOAL (fase GOAL, sobre objetivo) nao vale para o bloco do PLAN.
    const classic = thread(c, 'correlacao classic', 'classic');
    aprovarSimulado(c.p.dir, classic.id, 'GOAL');
    const pendente = comCredencialSimulada(() => pausaSemAprovacaoNoDespacho(c.p.dir, lerThread(c.p.dir, classic.id), 'GO'));
    assert.deepEqual(pendente?.fases, ['PLAN']);
    assert.equal(pendente?.pausaSobre, 'plano');
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: a aprovação de escalacao:retry.max_tentativas não libera o monitor nem o portão', () => {
  const c = cenario('escalacao');
  try {
    const t = thread(c, 'escalacao', 'maestro');
    // O PLAN fecha o bloco que pausa: a pausa prevista fica no ledger.
    assert.equal(despachar(c, t.id, 'PLAN', false).bloqueado, false);
    autorizarEscalacao(c, t.id, 'PLAN');
    // A mesma forma, gravada literal, para o monitor (que le so a forma): fase certa, sobre de escalacao.
    registrar(dirThread(c.p.dir, t.id), t.id, 'human_gate', { fase: 'PLAN', sobre: 'escalacao:retry.max_tentativas',
      estado: 'aprovado', pedidoId: 'pedido-SIMULADO' });
    const pausas = pausasNoMonitor(c, t.id);
    assert.equal(pausas.length, 1, 'a pausa prevista continua aberta');
    assert.equal(pausas[0].pausaSobre, 'premissas');
    assertRecusaSemEscrita(c, t.id, 'GO', 'GOAL-PLAN');
    // O condutor tambem nao devolve o passo: a vez continua do dono ate a aprovacao da pausa.
    const quando = new Date().toISOString();
    assert.equal(pendenciaDoDono(lerThread(c.p.dir, t.id), eventos(c, t.id), quando), 'pausa prevista ao fim do bloco');
    aprovarSimulado(c.p.dir, t.id, 'PLAN');
    assert.notEqual(pendenciaDoDono(lerThread(c.p.dir, t.id), eventos(c, t.id), quando), 'pausa prevista ao fim do bloco',
      'a aprovacao correlacionada devolve o passo');
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: human_gate aprovado sem recibo válido não libera o despacho', () => {
  const c = cenario('sem-recibo');
  try {
    const t = thread(c, 'sem recibo', 'maestro');
    // Forma certa, sem recibo nem prova: fabricado no ledger, nao autoriza.
    registrar(dirThread(c.p.dir, t.id), t.id, 'human_gate', { fase: 'PLAN', sobre: 'premissas', estado: 'aprovado',
      pedidoId: 'pedido-SIMULADO', origem: 'telegram', mensagem: 'telegram:-7:SIMULADA', recibo: 'SIMULADO' });
    assertRecusaSemEscrita(c, t.id, 'GO', 'GOAL-PLAN');
    // A aprovacao de verdade, sem a credencial no ambiente: o recibo nao se reconfere e o portao recusa.
    aprovarSimulado(c.p.dir, t.id, 'PLAN');
    const semCredencial = rodarFase(c.p.carregado, t.id, { fase: 'GO', prompt: 'pedido SIMULADO', dryRun: true });
    assert.equal(semCredencial.bloqueado, true);
    assert.equal(semCredencial.motivo, 'human.pending');
    assert.equal(despachar(c, t.id, 'GO').bloqueado, false, 'com o recibo reconferido, o despacho passa');
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: #Auto e #Fast não ganham pausa nova', () => {
  const c = cenario('sem-pausa');
  try {
    const auto = thread(c, 'auto', 'auto');
    for (const fase of ['GO', 'CHECK', 'SHIP', 'MASTER'] as const) {
      assert.equal(pausaSemAprovacaoNoDespacho(c.p.dir, lerThread(c.p.dir, auto.id), fase), null);
    }
    const r = rodarFase(c.p.carregado, auto.id, { fase: 'GO', prompt: 'pedido SIMULADO', dryRun: true });
    assert.equal(r.bloqueado, false, r.erro);
    const fast = thread(c, 'fast', 'fast');
    const f = rodarFase(c.p.carregado, fast.id, { fase: 'GO', prompt: 'pedido SIMULADO', dryRun: true });
    assert.equal(f.bloqueado, false, f.erro);
    assert.equal(eventos(c, auto.id).some((e) => e.tipo === 'gate_blocked'), false);
  } finally { c.limpar(); }
});

test('RM120-DESPACHO: variante de ciclo e modo aposentado são lidos por thread.blocos', () => {
  const c = cenario('blocos');
  try {
    // `goal-plan` funde GOAL e PLAN do #Classic num bloco que pausa sobre premissas.
    const variante = thread(c, 'variante', 'classic', 'goal-plan');
    assert.equal(variante.blocos[0].fases.join('-'), 'GOAL-PLAN');
    assertRecusaSemEscrita(c, variante.id, 'GO', 'GOAL-PLAN');
    aprovarSimulado(c.p.dir, variante.id, 'PLAN');
    assert.equal(despachar(c, variante.id, 'GO').bloqueado, false);
    // Thread historica em modo aposentado: os blocos gravados nela valem para o portao.
    const antiga = thread(c, 'antiga', 'classic');
    const t = lerThread(c.p.dir, antiga.id);
    (t as { modo: string }).modo = 'look';
    t.blocos = definicaoDoModo('look').blocos.map((b) => ({ ...b }));
    gravarThread(c.p.dir, t);
    const pendente = pausaSemAprovacaoNoDespacho(c.p.dir, lerThread(c.p.dir, antiga.id), 'PLAN');
    assert.deepEqual(pendente?.fases, ['GOAL']);
    assert.equal(pendente?.pausaSobre, 'objetivo');
    assertRecusaSemEscrita(c, antiga.id, 'PLAN', 'GOAL');
  } finally { c.limpar(); }
});
