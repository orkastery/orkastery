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
import { aprovacaoHumanaProvada, comandoDoPedido, escalacaoAtiva, EstadoDaSaida, estadoDaEspera, saidaAceita } from '../src/gates';
import { PerguntaAoDono, vereditoDoGate } from '../src/hitl-contract';
import { CONSEQUENCIA_DA_ACAO } from '../src/hitl-lote';
import { RETRY_PT_BR } from '../src/locale-retry';
import { abrirPedidoGate, assinaturaDaResposta, prepararPedidoGate, responderGate } from '../src/hitl-gates';
import { comLocale, msg } from '../src/locale';
import { lerLedger, registrar } from '../src/ledger';
import { criarServidorMcp } from '../src/mcp-server';
import { definicaoDoModo } from '../src/modos';
import { ehAprovacaoDaPausa } from '../src/ocupacao';
import { montarMonitor } from '../src/orquestracao';
import { planejar } from '../src/board';
import { montarPulse } from '../src/pulse';
import { pendenciaDoDono } from '../src/parado-no-condutor';
import { executarRetry, planejarRetry } from '../src/retry';
import { pausaSemAprovacaoNoDespacho, rodarFase } from '../src/phase';
import { caminhoThread, dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { EventoLedger, Fase, Modo, MotivoGate, Thread } from '../src/types';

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
    // A autorizacao da nova janela e aprovacao provada, de fase PLAN, e mesmo assim nao fecha a pausa.
    const daJanela = eventos(c, t.id).filter((e) => e.tipo === 'human_gate' && e.sobre === 'escalacao:retry.max_tentativas').at(-1);
    assert.equal(daJanela?.estado, 'aprovado');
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

/** Thread na fase, com a conclusao registrada e a espera `human.pending` gravada como o observador grava. */
function esperaNaFase(c: Cenario, nome: string, modo: Modo, fase: Fase, escalada = false): Thread {
  const t = thread(c, nome, modo);
  const atual = lerThread(c.p.dir, t.id); atual.faseAtual = fase; gravarThread(c.p.dir, atual);
  const dir = dirThread(c.p.dir, t.id);
  registrar(dir, t.id, 'phase_result', { fase, evidencia: 'fixture SIMULADA' });
  registrar(dir, t.id, 'gate_blocked', { gate: 'phase.dispatch', motivo: 'human.pending', fase, modo,
    detalhe: 'fixture SIMULADA', correcao: `ork gate request ${t.id}`, ...(escalada ? { pausaQualquerModo: true } : {}) });
  if (escalada) {
    registrar(dir, t.id, 'retry_escalated', { fase, motivo: 'phase.no-work-evidence', origem: 'retry.run',
      tentativas: 3, limite: 3, modo, razao: 'fixture SIMULADA' });
  }
  return lerThread(c.p.dir, t.id);
}

/** As tentativas automaticas ja feitas, no limite do manifesto, como o `ork retry run` as grava. */
function tentativasNoLimite(c: Cenario, id: string, fase: Fase, motivo: string): void {
  const limite = c.p.carregado.manifesto.retry.max_tentativas;
  for (let i = 0; i < limite; i++) {
    registrar(dirThread(c.p.dir, id), id, 'retry_attempt', { fase, motivo, ok: false, detalhe: 'fixture SIMULADA' });
  }
}

/** O nucleo aceita o pedido do comando? `ork gate request <thread> [--motivo m]` vira o motivo do pedido. */
function nucleoAceitaGate(c: Cenario, id: string, comando: string): boolean {
  const motivo = /--motivo (\S+)/.exec(comando)?.[1] ?? 'human.pending';
  try { prepararPedidoGate(c.p.dir, id, motivo); return true; } catch { return false; }
}

/** As tres superficies do monitor: a correcao da parada, a vaga do board e o `comandoResposta` do pulse. */
function superficies(c: Cenario, id: string): { monitor: string[]; board: string[]; pulse: string[] } {
  const linha = montarMonitor(c.p.carregado, { semRuntime: true }).linhas.find((l) => l.thread === id);
  const board = planejar(c.p.carregado, { estados: null }).vagas.filter((v) => v.thread === id && v.motivo === 'human.pending');
  const pulse = montarPulse(c.p.carregado, { semRuntime: true, registrar: false }).precisaDeHumanoAgora
    .filter((i) => i.thread === id && i.motivo === 'human.pending');
  return { monitor: (linha?.pausas ?? []).map((p) => p.correcao), board: board.map((v) => v.correcao),
    pulse: pulse.map((i) => i.comandoResposta) };
}

/** Nenhuma superficie recomenda `ork gate request` que o nucleo recusaria; todas trazem o comando da regra. */
function assertSuperficies(c: Cenario, id: string, comando: string): void {
  const s = superficies(c, id);
  for (const [nome, lista] of Object.entries(s)) {
    assert.ok(lista.length > 0, `${nome}: a espera aparece`);
    assert.ok(lista.every((x) => x === comando), `${nome}: ${JSON.stringify(lista)} deveria ser ${comando}`);
  }
  if (comando.startsWith('ork gate request')) assert.equal(nucleoAceitaGate(c, id, comando), true);
}

test('RM120-COMANDO: a pausa prevista recomenda o ork gate request que o núcleo aceita', () => {
  const c = cenario('cmd-pausa');
  try {
    const t = esperaNaFase(c, 'pausa', 'classic', 'PLAN');
    const estado = estadoDaEspera(c.p.dir, t, eventos(c, t.id), 'PLAN');
    assert.equal(estado, 'pausa-prevista');
    const saida = saidaAceita(estado, t.id);
    assert.equal(saida.comando, `ork gate request ${t.id}`);
    assert.ok(saida.texto.includes(saida.comando));
    assert.equal(nucleoAceitaGate(c, t.id, saida.comando), true);
  } finally { c.limpar(); }
});

test('RM120-COMANDO: o retry escalado recomenda o pedido com --motivo retry.max_tentativas', () => {
  const c = cenario('cmd-escalado');
  try {
    const t = esperaNaFase(c, 'escalado', 'auto', 'GO', true);
    const estado = estadoDaEspera(c.p.dir, t, eventos(c, t.id), 'GO');
    assert.equal(estado, 'retry-escalado');
    const saida = saidaAceita(estado, t.id);
    assert.equal(saida.comando, `ork gate request ${t.id} --motivo retry.max_tentativas`);
    assert.equal(nucleoAceitaGate(c, t.id, saida.comando), true);
    // O comando sem motivo, que as superficies ensinavam, e recusado no #Auto.
    assert.equal(nucleoAceitaGate(c, t.id, `ork gate request ${t.id}`), false);
    assertSuperficies(c, t.id, saida.comando);
    // O doctor, diante da fila escalada, ensina o mesmo pedido com o motivo, nas duas linguas.
    for (const locale of ['pt-BR', 'en'] as const) {
      const correcao = comLocale(locale, () => msg().doctor.filaEscaladoCorrecao);
      assert.ok(correcao.includes(String(comandoDoPedido('<thread>', 'retry-escalado'))), `${locale}: ${correcao}`);
    }
  } finally { c.limpar(); }
});

test('RM120-COMANDO: o retry ainda não escalado recomenda ork retry run, e o gate da escalação é recusado', () => {
  const c = cenario('cmd-pendente');
  try {
    const t = thread(c, 'pendente', 'auto');
    const atual = lerThread(c.p.dir, t.id); atual.faseAtual = 'GO'; gravarThread(c.p.dir, atual);
    registrar(dirThread(c.p.dir, t.id), t.id, 'gate_blocked', { gate: 'phase.result', motivo: 'phase.no-work-evidence', fase: 'GO',
      modo: 'auto', detalhe: 'fixture SIMULADA' });
    const saida = saidaAceita('retry-pendente', t.id);
    assert.equal(saida.comando, `ork retry run ${t.id}`);
    assert.equal(saida.comando.startsWith('ork gate request'), false);
    assert.equal(nucleoAceitaGate(c, t.id, `ork gate request ${t.id} --motivo retry.max_tentativas`), false,
      'sem retry_escalated, o pedido da escalacao e recusado');
    // No limite, antes de o retry registrar a escalacao, o plano ensina o retry, nao o pedido que seria recusado.
    tentativasNoLimite(c, t.id, 'GO', 'claims.failed');
    const plano = planejarRetry(c.p.carregado, t.id, { motivo: 'claims.failed', fase: 'GO' });
    assert.equal(plano.bloqueio, 'escalacao.limite');
    assert.ok(plano.razao.endsWith(`proximo passo aceito: ork retry run ${t.id}`), plano.razao);
    // O retry no limite grava o gate e o retry_escalated, e a correcao gravada e o pedido que o nucleo aceita.
    executarRetry(c.p.carregado, t.id, { motivo: 'claims.failed', fase: 'GO' });
    const gate = eventos(c, t.id).filter((e) => e.tipo === 'gate_blocked' && e.origem === 'retry.run').at(-1);
    assert.equal(gate?.correcao, `ork gate request ${t.id} --motivo retry.max_tentativas`);
    assert.equal(nucleoAceitaGate(c, t.id, String(gate?.correcao)), true);
    const depois = planejarRetry(c.p.carregado, t.id, { motivo: 'claims.failed', fase: 'GO' });
    assert.ok(depois.razao.endsWith(`proximo passo aceito: ork gate request ${t.id} --motivo retry.max_tentativas`), depois.razao);
    assertSuperficies(c, t.id, `ork gate request ${t.id} --motivo retry.max_tentativas`);
  } finally { c.limpar(); }
});

test('RM120-COMANDO: human.pending sem pausa não ensina gate recusado', () => {
  const c = cenario('cmd-sem-pausa');
  try {
    const t = esperaNaFase(c, 'sem pausa', 'auto', 'GO');
    const estado = estadoDaEspera(c.p.dir, t, eventos(c, t.id), 'GO');
    assert.equal(estado, 'sem-pausa');
    const saida = saidaAceita(estado, t.id, { fase: 'GO' });
    assert.equal(saida.comando.startsWith('ork gate request'), false);
    assert.equal(saida.comando, `ork phase run ${t.id} GO --prompt "<pedido da fase>"`);
    assert.ok(saida.texto.includes(`ork thread close ${t.id}`));
    assert.equal(nucleoAceitaGate(c, t.id, `ork gate request ${t.id}`), false, 'o gate sem pausa e recusado');
    assertSuperficies(c, t.id, saida.comando);
  } finally { c.limpar(); }
});

test('RM120-COMANDO: a espera nova sem pausa depois da escalação autorizada recomenda o redespacho da fase', () => {
  const c = cenario('cmd-apos-janela');
  try {
    const t = esperaNaFase(c, 'apos janela', 'auto', 'GO');
    const lerEstado = () => estadoDaEspera(c.p.dir, lerThread(c.p.dir, t.id), eventos(c, t.id), 'GO');
    escalarNoLimite(c, t.id, 'GO', 'claims.failed');
    assert.equal(comCredencialSimulada(lerEstado), 'retry-escalado');
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    // Outro motivo chega ao limite na nova janela, sem escalacao propria: a acao seguinte e o retry, nao o pedido.
    tentativasNoLimite(c, t.id, 'GO', 'verify.failed');
    const plano = planoDe(c, t.id, 'GO', 'verify.failed');
    assert.ok(plano.razao.endsWith(`proximo passo aceito: ork retry run ${t.id}`), plano.razao);
    // A espera nova, gravada como o observador grava, fica fora de pausa no #Auto: redespachar a fase.
    const dir = dirThread(c.p.dir, t.id);
    registrar(dir, t.id, 'phase_result', { fase: 'GO', evidencia: 'fixture SIMULADA' });
    registrar(dir, t.id, 'gate_blocked', { gate: 'phase.dispatch', motivo: 'human.pending', fase: 'GO', modo: 'auto',
      detalhe: 'fixture SIMULADA', correcao: `ork gate request ${t.id}` });
    const redespacho = `ork phase run ${t.id} GO --prompt "<pedido da fase>"`;
    const estado = comCredencialSimulada(lerEstado);
    assert.equal(estado, 'sem-pausa');
    assert.equal(saidaAceita(estado, t.id, { fase: 'GO' }).comando, redespacho);
    comCredencialSimulada(() => assertSuperficies(c, t.id, redespacho));
    assert.equal(nucleoAceitaGate(c, t.id, `ork gate request ${t.id}`), false, 'o gate sem pausa e recusado');
    // Sem a credencial do ingresso, o recibo da autorizacao nao confere e a escalacao continua a ativa.
    assert.equal(lerEstado(), 'retry-escalado');
  } finally { c.limpar(); }
});

test('RM120-COMANDO: o impedimento do dono devolve o comando dele e o ork retry run', () => {
  const c = cenario('cmd-impedimento');
  try {
    const t = thread(c, 'impedimento', 'auto');
    const saida = saidaAceita('impedimento', t.id, { comandoDoImpedimento: '`cd <worktree> && claude`' });
    assert.equal(saida.comando, `ork retry run ${t.id}`);
    assert.ok(saida.texto.includes('cd <worktree> && claude'));
    assert.ok(saida.texto.includes(`ork retry run ${t.id}`));
  } finally { c.limpar(); }
});

test('RM120-COMANDO: os cinco estados têm a mesma recomendação em pt-BR e inglês', () => {
  // RM-120 (D14): a politica de human.pending so ensina o gate sem motivo na pausa prevista, nas duas linguas.
  for (const locale of ['pt-BR', 'en'] as const) {
    const correcao = comLocale(locale, () => msg().retry.politica['human.pending'].correcao);
    for (const comando of ['ork gate request <thread>', 'ork phase run <thread> <fase>', 'ork thread close <thread>']) {
      assert.ok(correcao.includes(comando), `${locale}: ${correcao}`);
    }
  }
  const estados: EstadoDaSaida[] = ['pausa-prevista', 'retry-escalado', 'retry-pendente', 'sem-pausa', 'impedimento'];
  const extra = { fase: 'GO', comandoDoImpedimento: '`cd <worktree> && claude`' };
  for (const estado of estados) {
    const pt = comLocale('pt-BR', () => saidaAceita(estado, 'ork-t', extra));
    const en = comLocale('en', () => saidaAceita(estado, 'ork-t', extra));
    assert.equal(pt.comando, en.comando, `${estado}: o comando nao depende do idioma`);
    assert.notEqual(pt.texto, en.texto, `${estado}: o texto e traduzido`);
    for (const texto of [pt.texto, en.texto]) {
      assert.ok(texto.includes(pt.comando), `${estado}: o texto traz o comando`);
      assert.equal(texto.includes(String.fromCharCode(0x2014)), false, `${estado}: sem travessao`);
    }
    if (pt.comando.startsWith('ork gate request')) assert.equal(comandoDoPedido('ork-t', estado), pt.comando);
    else assert.equal(comandoDoPedido('ork-t', estado), null);
  }
});

/** Escalacao de retry.max_tentativas registrada na fase, com o pedido aberto pelo nucleo. */
function pedidoDaEscalacao(c: Cenario, nome: string, modo: Modo, fase: Fase) {
  const t = esperaNaFase(c, nome, modo, fase, true);
  const pedido = comCredencialSimulada(() => abrirPedidoGate(c.p.dir, t.id, 'retry.max_tentativas'));
  return { t, pedido: pedido as PerguntaAoDono };
}

function vereditos(c: Cenario, id: string): EventoLedger[] {
  return eventos(c, id).filter((e) => e.tipo === 'human_gate');
}

test('RM120-JANELA: o pedido de retry.max_tentativas recomenda autorizar nova rodada com a ação aprovar', () => {
  const c = cenario('janela-pedido');
  try {
    const { pedido } = pedidoDaEscalacao(c, 'pedido', 'auto', 'GO');
    assert.equal(pedido.motivo, 'retry.max_tentativas');
    assert.deepEqual(pedido.alvo, { tipo: 'gate', sobre: 'escalacao:retry.max_tentativas' }, 'o sobre da escalacao fica separado do pausaSobre');
    const [a, b, cc] = pedido.alternativas;
    assert.deepEqual([a.texto, a.acao, a.recomendada], ['Autorizar nova rodada', 'aprovar', true]);
    assert.deepEqual([b.texto, b.acao, b.recomendada], ['Solicitar revisão', 'recusar', undefined]);
    assert.deepEqual([cc.texto, cc.acao, cc.recomendada], ['Continuar esperando', 'esperar', undefined]);
    assert.match(a.consequencia, /nova janela de tentativas nesta fase e motivo/);
    assert.match(b.consequencia, /retry segue parado/);
    assert.match(cc.consequencia, /retry segue parado/);
    assert.match(String(a.porque), /só para esta fase e este motivo/);
    // As consequencias novas moram so neste pedido: o catalogo generico das acoes nao muda.
    assert.equal(CONSEQUENCIA_DA_ACAO.aprovar, 'a fase segue e o bloco avança');
    // O ingles do catalogo tem as mesmas tres alternativas.
    const en = comLocale('en', () => msg().retry.novaJanela);
    assert.deepEqual([en.autorizar, en.revisar, en.esperar], ['Authorize a new round', 'Request review', 'Keep waiting']);
  } finally { c.limpar(); }
});

test('RM120-JANELA: a resposta autenticada aprova só retry.max_tentativas, e revisão e espera não liberam', () => {
  const c = cenario('janela-veredito');
  try {
    const aprova = pedidoDaEscalacao(c, 'aprova', 'auto', 'GO');
    assert.equal(responderSimulado(c, aprova.t.id, aprova.pedido.id, 'a').estado, 'aprovado');
    const aprovado = vereditos(c, aprova.t.id).at(-1)!;
    assert.deepEqual([aprovado.fase, aprovado.sobre, aprovado.estado], ['GO', 'escalacao:retry.max_tentativas', 'aprovado']);
    assert.equal(comCredencialSimulada(() => aprovacaoHumanaProvada(c.p.dir, aprova.t.id, aprovado)), true, 'o recibo confere');
    const revisa = pedidoDaEscalacao(c, 'revisa', 'auto', 'GO');
    assert.equal(responderSimulado(c, revisa.t.id, revisa.pedido.id, 'b').estado, 'recusado');
    const espera = pedidoDaEscalacao(c, 'espera', 'auto', 'GO');
    assert.equal(responderSimulado(c, espera.t.id, espera.pedido.id, 'c').estado, 'aguardando');
    // Aprovar em outro motivo de escalacao continua sem aprovar nada.
    const outro = { ...aprova.pedido, motivo: 'policy.violation', alvo: { tipo: 'gate' as const, sobre: 'escalacao:policy.violation' } };
    assert.equal(vereditoDoGate(outro, { numero: 1, texto: 'x', acao: 'aprovar' }).estado, 'aguardando');
  } finally { c.limpar(); }
});

/** O retry no limite, como o `ork retry run` o faz: grava o gate e o `retry_escalated` da fase e do motivo. */
function escalarNoLimite(c: Cenario, id: string, fase: Fase, motivo: MotivoGate): void {
  tentativasNoLimite(c, id, fase, motivo);
  const r = executarRetry(c.p.carregado, id, { motivo, fase });
  assert.equal(r.plano.bloqueio, 'escalacao.limite');
  assert.equal(eventos(c, id).filter((e) => e.tipo === 'retry_escalated').at(-1)?.motivo, motivo);
}

/** O pedido da escalacao pela regra central, respondido pelo ingresso SIMULADO com a alternativa dada. */
function responderEscalacao(c: Cenario, id: string, letra: string): string {
  const comando = saidaAceita('retry-escalado', id).comando!;
  assert.equal(nucleoAceitaGate(c, id, comando), true, `o nucleo aceita ${comando}`);
  const pedido = comCredencialSimulada(() => abrirPedidoGate(c.p.dir, id, 'retry.max_tentativas'));
  return responderSimulado(c, id, pedido.id, letra).estado;
}

function planoDe(c: Cenario, id: string, fase: Fase, motivo: MotivoGate) {
  return comCredencialSimulada(() => planejarRetry(c.p.carregado, id, { motivo, fase }));
}

test('RM120-JANELA: a autorização provada abre nova janela na mesma fase e motivo, que volta a escalar no limite', () => {
  const c = cenario('janela-contagem');
  try {
    const t = esperaNaFase(c, 'contagem', 'auto', 'GO');
    const limite = c.p.carregado.manifesto.retry.max_tentativas;
    escalarNoLimite(c, t.id, 'GO', 'claims.failed');
    assert.equal(planoDe(c, t.id, 'GO', 'claims.failed').tentativas, limite);
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    // A nova janela: a contagem recomeca, o plano volta a ser automatico e o limite continua o do manifesto.
    const novo = planoDe(c, t.id, 'GO', 'claims.failed');
    assert.deepEqual([novo.tentativas, novo.limite, novo.bloqueio], [0, limite, null]);
    // Cada tentativa da nova janela conta, e no limite o plano volta a escalar, ensinando o retry antes do gate.
    registrar(dirThread(c.p.dir, t.id), t.id, 'retry_attempt', { fase: 'GO', motivo: 'claims.failed', ok: false });
    assert.equal(planoDe(c, t.id, 'GO', 'claims.failed').tentativas, 1);
    escalarNoLimite(c, t.id, 'GO', 'claims.failed');
    const deNovo = planoDe(c, t.id, 'GO', 'claims.failed');
    assert.deepEqual([deNovo.bloqueio, deNovo.tentativas >= limite], ['escalacao.limite', true]);
    assert.ok(deNovo.razao.endsWith(`ork gate request ${t.id} --motivo retry.max_tentativas`), deNovo.razao);
    // A segunda escalacao pede outra autorizacao, e so ela abre a janela seguinte.
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    assert.equal(planoDe(c, t.id, 'GO', 'claims.failed').tentativas, 0);
  } finally { c.limpar(); }
});

test('RM120-JANELA: autorização de outro motivo, outra fase, sem prova ou recusada não abre a janela', () => {
  const c = cenario('janela-ignora');
  try {
    const t = esperaNaFase(c, 'ignora', 'auto', 'GO');
    const limite = c.p.carregado.manifesto.retry.max_tentativas;
    tentativasNoLimite(c, t.id, 'GO', 'verify.failed');
    // Outro motivo: a autorizacao da escalacao de claims.failed nao zera verify.failed.
    escalarNoLimite(c, t.id, 'GO', 'claims.failed');
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    assert.equal(planoDe(c, t.id, 'GO', 'claims.failed').tentativas, 0);
    assert.equal(planoDe(c, t.id, 'GO', 'verify.failed').tentativas, limite);
    // Outra fase: a autorizacao do GO nao zera o CHECK.
    tentativasNoLimite(c, t.id, 'CHECK', 'claims.failed');
    assert.equal(planoDe(c, t.id, 'CHECK', 'claims.failed').tentativas, limite);
    // Revisao e espera nao abrem janela.
    const r = esperaNaFase(c, 'revisa', 'auto', 'GO');
    escalarNoLimite(c, r.id, 'GO', 'claims.failed');
    assert.equal(responderEscalacao(c, r.id, 'b'), 'recusado');
    assert.equal(planoDe(c, r.id, 'GO', 'claims.failed').tentativas, limite);
    // Sem prova: o mesmo human_gate gravado literal, sem recibo, nao abre janela; nem a aprovacao sem a credencial.
    const s = esperaNaFase(c, 'semprova', 'auto', 'GO');
    escalarNoLimite(c, s.id, 'GO', 'claims.failed');
    const pedido = comCredencialSimulada(() => abrirPedidoGate(c.p.dir, s.id, 'retry.max_tentativas'));
    registrar(dirThread(c.p.dir, s.id), s.id, 'human_gate', { estado: 'aprovado', fase: 'GO', pedidoId: pedido.id,
      sobre: 'escalacao:retry.max_tentativas', origem: 'telegram', autorizadoPor: 'telegram:42' });
    assert.equal(planoDe(c, s.id, 'GO', 'claims.failed').tentativas, limite);
    // Aprovacao de pedido que o nucleo nao abriu, com o mesmo sobre, tambem nao vale.
    registrar(dirThread(c.p.dir, s.id), s.id, 'human_gate', { estado: 'aprovado', fase: 'GO', pedidoId: 'pedido-inexistente',
      sobre: 'escalacao:retry.max_tentativas', origem: 'telegram', autorizadoPor: 'telegram:42' });
    assert.equal(planoDe(c, s.id, 'GO', 'claims.failed').tentativas, limite);
    // A aprovacao provada, lida sem a credencial do ingresso, tambem nao abre janela.
    const a = esperaNaFase(c, 'semchave', 'auto', 'GO');
    escalarNoLimite(c, a.id, 'GO', 'claims.failed');
    assert.equal(responderEscalacao(c, a.id, 'a'), 'aprovado');
    assert.equal(planejarRetry(c.p.carregado, a.id, { motivo: 'claims.failed', fase: 'GO' }).tentativas, limite);
  } finally { c.limpar(); }
});

test('RM120-JANELA: dois motivos na mesma fase seguem cada um a própria escalação, contagem e ação seguinte', () => {
  const c = cenario('janela-dois-motivos');
  try {
    const t = esperaNaFase(c, 'dois motivos', 'auto', 'GO');
    const limite = c.p.carregado.manifesto.retry.max_tentativas;
    const pedido = `proximo passo aceito: ork gate request ${t.id} --motivo retry.max_tentativas`;
    const retry = `proximo passo aceito: ork retry run ${t.id}`;
    const ativa = (motivo?: MotivoGate) => comCredencialSimulada(() => escalacaoAtiva(c.p.dir, t.id, eventos(c, t.id), 'GO', motivo));
    // verify.failed no limite sem escalacao; claims.failed escalado. Cada um ensina a propria acao seguinte.
    tentativasNoLimite(c, t.id, 'GO', 'verify.failed');
    escalarNoLimite(c, t.id, 'GO', 'claims.failed');
    const claimsEscalado = planoDe(c, t.id, 'GO', 'claims.failed');
    assert.deepEqual([claimsEscalado.tentativas, claimsEscalado.bloqueio], [limite, 'escalacao.limite']);
    assert.ok(claimsEscalado.razao.endsWith(pedido), claimsEscalado.razao);
    const verifyPendente = planoDe(c, t.id, 'GO', 'verify.failed');
    assert.deepEqual([verifyPendente.tentativas, verifyPendente.bloqueio], [limite, 'escalacao.limite']);
    assert.ok(verifyPendente.razao.endsWith(retry), verifyPendente.razao);
    assert.deepEqual([ativa('claims.failed'), ativa('verify.failed'), ativa()], [true, false, true]);
    // So claims.failed autorizado: a janela dele recomeca; verify.failed continua no limite e ensina o retry.
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    const claimsLivre = planoDe(c, t.id, 'GO', 'claims.failed');
    assert.deepEqual([claimsLivre.tentativas, claimsLivre.bloqueio], [0, null]);
    const verifyDepois = planoDe(c, t.id, 'GO', 'verify.failed');
    assert.deepEqual([verifyDepois.tentativas, verifyDepois.bloqueio], [limite, 'escalacao.limite']);
    assert.ok(verifyDepois.razao.endsWith(retry), verifyDepois.razao);
    assert.deepEqual([ativa('claims.failed'), ativa('verify.failed'), ativa()], [false, false, false]);
    // O retry de verify.failed escala o proprio motivo; so entao o pedido vira a acao seguinte dele.
    const r = executarRetry(c.p.carregado, t.id, { motivo: 'verify.failed', fase: 'GO' });
    assert.equal(r.plano.bloqueio, 'escalacao.limite');
    assert.ok(planoDe(c, t.id, 'GO', 'verify.failed').razao.endsWith(pedido));
    assert.deepEqual([ativa('claims.failed'), ativa('verify.failed')], [false, true]);
    // A autorizacao seguinte abre a janela de verify.failed e nao mexe na de claims.failed.
    assert.equal(responderEscalacao(c, t.id, 'a'), 'aprovado');
    const verifyLivre = planoDe(c, t.id, 'GO', 'verify.failed');
    assert.deepEqual([verifyLivre.tentativas, verifyLivre.bloqueio], [0, null]);
    assert.equal(planoDe(c, t.id, 'GO', 'claims.failed').tentativas, 0);
    assert.equal(ativa(), false);
  } finally { c.limpar(); }
});

const RAIZ_DO_REPOSITORIO = path.resolve(__dirname, '../../..');
const doRepositorio = (caminho: string) => fs.readFileSync(path.join(RAIZ_DO_REPOSITORIO, caminho), 'utf8');
const PAGINA_RM120 = 'docs/roadmap/RM-120-pausa-humana-no-despacho-e-nova-janela-de-retry.md';
/** Os comandos que a regra central devolve, com o identificador generico da documentacao. */
const COMANDOS_DA_REGRA = [
  comandoDoPedido('<thread>', 'pausa-prevista'),
  comandoDoPedido('<thread>', 'retry-escalado'),
  'ork retry run <thread>',
  'ork phase run <thread> <fase>',
  'ork thread close <thread>',
] as string[];

/** O trecho de uma secao do CHANGELOG, ate a proxima secao de versao. */
function secaoDoChangelog(titulo: string): string {
  const changelog = doRepositorio('CHANGELOG.md');
  const inicio = changelog.indexOf(titulo);
  assert.ok(inicio >= 0, `CHANGELOG sem ${titulo}`);
  const fim = changelog.indexOf('\n## ', inicio + titulo.length);
  return changelog.slice(inicio, fim < 0 ? changelog.length : fim);
}

test('RM120-DOCS: página RM-120, índice, frente 0, CHANGELOG e guia de modos descrevem o mesmo contrato', () => {
  const pagina = doRepositorio(PAGINA_RM120);
  assert.match(pagina, /^id: RM-120$/m);
  assert.match(pagina, /^  thread: ork-issue357paus$/m);
  for (const relacao of ['RM-048-hitl-humano-no-centro.md', 'RM-057-hitl-por-alternativas.md']) {
    assert.ok(pagina.includes(`](${relacao})`), `a pagina liga ${relacao}`);
    assert.ok(fs.existsSync(path.join(RAIZ_DO_REPOSITORIO, 'docs/roadmap', relacao)), `${relacao} existe`);
  }
  assert.match(pagina, /PR #371/);
  assert.ok(pagina.includes('saiu na 0.6.26'));
  for (const comando of COMANDOS_DA_REGRA) assert.ok(pagina.includes(comando), `a pagina ensina ${comando}`);
  assert.match(pagina, /Autorizar nova rodada/);
  const indice = doRepositorio('docs/roadmap/README.md');
  const link = '[RM-120](RM-120-pausa-humana-no-despacho-e-nova-janela-de-retry.md)';
  const frente0 = indice.split('\n').find((l) => l.startsWith('| 0 | Issues de usuários')) ?? '';
  assert.ok(frente0.includes(link), 'a frente 0 traz a RM-120');
  const itens = indice.slice(indice.indexOf('<!-- ork-docs:indice:inicio -->'), indice.indexOf('<!-- ork-docs:indice:fim -->'));
  assert.equal(itens.split('\n').filter((l) => l.startsWith(`| ${link} |`)).length, 1, 'uma linha da RM-120 no indice');
  // A versão registra a pausa em Alterado e a nova janela, sem afirmar publicação no texto dos itens.
  const versao = secaoDoChangelog('## [0.6.26] - 2026-12-11');
  const grupo = (nome: string) => {
    const i = versao.indexOf(`### ${nome}\n`);
    const fim = versao.indexOf('\n### ', i + 1);
    return i < 0 ? '' : versao.slice(i, fim < 0 ? versao.length : fim);
  };
  assert.match(grupo('Alterado'), /^- \*\*Pausa humana vale no despacho \(RM-120/m);
  assert.match(grupo('Adicionado'), /^- \*\*Nova janela de retry autorizada pelo dono \(RM-120/m);
  assert.doesNotMatch(versao.split('\n').filter((l) => l.includes('RM-120')).join('\n'), /lançad[ao]|publicad[ao] no npm/i);
  // O guia de modos separa as tres esperas, cada uma com o comando aceito.
  const modos = doRepositorio('docs/guias/modos.md');
  const secao = modos.slice(modos.indexOf('### Pausa prevista, escalação de retry e nova janela (RM-120)'));
  assert.ok(secao.length > 0 && modos.includes('### Pausa prevista, escalação de retry e nova janela (RM-120)'));
  for (const comando of COMANDOS_DA_REGRA) assert.ok(secao.includes(comando), `o guia de modos ensina ${comando}`);
  assert.match(secao, /nova janela/);
});

/** A secao de um guia, do titulo ate o proximo titulo do mesmo nivel. */
function secaoDoGuia(caminho: string, titulo: string): string {
  const texto = doRepositorio(caminho);
  const inicio = texto.indexOf(`${titulo}\n`);
  assert.ok(inicio >= 0, `${caminho} sem ${titulo}`);
  const nivel = titulo.slice(0, titulo.indexOf(' ') + 1);
  const fim = texto.indexOf(`\n${nivel}`, inicio + titulo.length);
  return texto.slice(inicio, fim < 0 ? texto.length : fim);
}

test('RM120-DOCS: os guias de HITL e de verificação descrevem alternativas, veredito, escopo e contagem', () => {
  const hitl = secaoDoGuia('docs/guias/sincronismo-hitl.md', '## N. Pausa no despacho e nova janela de retry (RM-120, 11/12/2026)');
  const janela = RETRY_PT_BR.novaJanela;
  for (const alternativa of [janela.autorizar, janela.revisar, janela.esperar]) {
    assert.ok(hitl.includes(`"${alternativa}"`), `o guia HITL traz a alternativa ${alternativa}`);
  }
  assert.match(hitl, /ação `aprovar`, a recomendada/);
  assert.match(hitl, /`escalacao:retry\.max_tentativas`/);
  assert.match(hitl, /só para a fase e o motivo/);
  for (const comando of COMANDOS_DA_REGRA) assert.ok(hitl.includes(comando), `o guia HITL ensina ${comando}`);
  const verificacao = secaoDoGuia('docs/guias/verificacao.md', '### Nova janela depois da escalação (RM-120)');
  assert.match(verificacao, /\*\*desde a autorização mais recente\*\* da mesma fase e do mesmo motivo/);
  assert.match(verificacao, /mesmo limite do manifesto/);
  assert.match(verificacao, /escalação acontece de\s+novo/);
  for (const comando of [COMANDOS_DA_REGRA[1], COMANDOS_DA_REGRA[2]]) {
    assert.ok(verificacao.includes(comando), `o guia de verificacao ensina ${comando}`);
  }
});

test('RM120-DOCS: a referência do CLI ensina os comandos aceitos em pt-BR e inglês, com paridade', () => {
  const linha = (caminho: string, inicio: string) => {
    const achadas = doRepositorio(caminho).split('\n').filter((l) => l.startsWith(inicio));
    assert.equal(achadas.length, 1, `${caminho}: uma linha ${inicio}`);
    return achadas[0];
  };
  for (const [caminho, autorizar] of [['docs/referencia/cli.md', RETRY_PT_BR.novaJanela.autorizar],
    ['docs/referencia/cli.en.md', comLocale('en', () => msg().retry.novaJanela.autorizar)]] as const) {
    const gate = linha(caminho, '| `ork gate request <thread> [--motivo M]` |');
    for (const comando of [COMANDOS_DA_REGRA[1], COMANDOS_DA_REGRA[3], COMANDOS_DA_REGRA[4]]) {
      assert.ok(gate.includes(comando), `${caminho}: gate request ensina ${comando}`);
    }
    assert.ok(gate.includes(`"${autorizar}"`), `${caminho}: a alternativa recomendada no idioma da pagina`);
    const plano = linha(caminho, '| `ork retry plan <thread> [--motivo M] [--fase F]` |');
    for (const comando of [COMANDOS_DA_REGRA[1], COMANDOS_DA_REGRA[2]]) {
      assert.ok(plano.includes(comando), `${caminho}: retry plan ensina ${comando}`);
    }
    const despacho = linha(caminho, '| `ork phase run <thread> <FASE> --prompt "<texto>"` |');
    assert.ok(despacho.includes(`\`human.pending\``) && despacho.includes(`\`${COMANDOS_DA_REGRA[0]}\``) &&
      despacho.includes('`ork_phase_run`'), `${caminho}: o portao do despacho`);
    // Toda linha das duas referencias que cita a RM-120 existe nas duas, na mesma ordem.
    assert.equal(doRepositorio(caminho).split('\n').filter((l) => l.includes('(RM-120)')).length, 3, `${caminho}: tres linhas RM-120`);
  }
  const ordem = (caminho: string) => doRepositorio(caminho).split('\n').filter((l) => l.includes('(RM-120)'))
    .map((l) => l.slice(0, l.indexOf(' |', 2)));
  assert.deepEqual(ordem('docs/referencia/cli.md'), ordem('docs/referencia/cli.en.md'));
});
