/**
 * RM-121 F4: as candidatas a memória do time, lidas do que a thread já gravou. Nenhum caso fala com forja, banco ou
 * `orkmind` reais, nem usa a casa do usuário.
 */
import { TestContext, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { iniciarSupervisor } from '../src/adapters/codex-runner';
import { registrarDecisao } from '../src/decisao-autonoma';
import { caminhoLedger, lerLedger, registrar } from '../src/ledger';
import { Locale, comLocale } from '../src/locale';
import { aceitarPorOmissao, registrarMaster } from '../src/master';
import { criarServidorMcp } from '../src/mcp-server';
import { Pulse, montarPulse, textoDoPulse } from '../src/pulse';
import { observarSessao } from '../src/session-watcher';
import {
  Candidata, OpcoesDasCandidatas, apagarMemoria, avisoDeCandidatas, dispensarCandidata, exigirProjeto, fonteDaCandidata, lerCandidatas,
} from '../src/team-candidates';
import { confirmarNoTerminal } from '../src/team-confirmation';
import { criarRascunho } from '../src/team-draft';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import type { DecisaoDaThread, Fase } from '../src/types';
import { ProjetoDeTeste, projetoTemporario } from './apoio';
import { CasaDaMarcacao, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

const DIA_MS = 24 * 60 * 60_000;

/** Decisões, fins de fase e notas gravados pelas funções do produto, na data real. */
function threadDeTeste(p: ProjetoDeTeste, nome: string) {
  const { thread } = novaThread(p.carregado, { nome, modo: 'auto' }), id = thread.id, dir = dirThread(p.dir, id);
  const mudar = (mudanca: (t: ReturnType<typeof lerThread>) => void): void => {
    const t = lerThread(p.dir, id);
    mudanca(t);
    gravarThread(p.dir, t);
  };
  return {
    id, dir,
    /** Registra uma decisão na fase atual e devolve o id do pedido. */
    decidir: (decidido: string, reverte?: string): string => registrarDecisao(p.dir, id, {
      decidido, porque: 'o porquê', comoMudar: 'como mudar', custoDeReverter: { agora: 'pouco', depois: 'pouco' },
      criterio: { tipo: 'manifesto', referencia: 'project.name' }, quemDecidiu: 'sessão de teste', evidencia: 'medição do teste',
      ...(reverte ? { reverte } : {}) }).pedido.id,
    fechar: (decisao: Partial<DecisaoDaThread>): void => mudar((t) => t.decisoes.push({ id: 'D1', texto: 'Decisão fechada', locked: true,
      decididaEm: new Date().toISOString(), decididaPor: 'pessoa', ...decisao })),
    fim: (fase: Fase, classificacao = 'fase_concluida') => registrar(dir, id, 'phase_result', { fase, classificacao, ok: classificacao === 'fase_concluida' }),
    irPara: (fase: Fase): void => mudar((t) => { t.faseAtual = fase; }),
    /** O MASTER só fecha a thread que foi entregue. */
    entregar: () => registrar(dir, id, 'ship_done', { mergeSha: 'a'.repeat(40), pushVerificado: true }),
    nota: (justificativa: string) => registrarMaster(p.dir, id, { score: 4, justificativa, classes: ['processo'], por: 'pessoa-exemplo' }),
  };
}

/** Roda o caso com a casa da marcação e um projeto à parte. */
const comProjeto = (nome: string, executar: (casa: CasaDaMarcacao, p: ProjetoDeTeste) => void | Promise<void>): Promise<void> => comCasaDaMarcacao(async (casa) => {
  const p = projetoTemporario(`rm121f4-${nome}`);
  try { await executar(casa, p); } finally { p.limpar(); }
});
/** O `ork pulse` e o servidor MCP leem a pasta do usuário do ambiente do processo. */
function comPastaDoUsuario<T>(dir: string, executar: () => T): T {
  const anterior = process.env.ORK_USUARIO_DIR;
  const voltar = (): void => { if (anterior === undefined) delete process.env.ORK_USUARIO_DIR; else process.env.ORK_USUARIO_DIR = anterior; };
  process.env.ORK_USUARIO_DIR = dir;
  let feito: T;
  try { feito = executar(); } catch (e) { voltar(); throw e; }
  if (feito instanceof Promise) return feito.finally(voltar) as T;
  voltar();
  return feito;
}
const resumo = (candidatas: Candidata[]) => candidatas.map((c) => [c.tipo, c.fase, c.referencia, c.titulo]);

test('RM121F4-CANDIDATAS fontes: entram decisão registrada, decisão fechada e nota de uma pessoa, depois do fim da fase', () => comProjeto('fontes', ({ env }, p) => {
  const aberta = threadDeTeste(p, 'aberta'), ler = (mais: OpcoesDasCandidatas = {}) => lerCandidatas(p.dir, { env, ...mais });
  aberta.fechar({ id: 'D1', texto: 'Fechada no GOAL\nCom a segunda linha' });
  aberta.fechar({ id: 'D2', texto: 'Ainda aberta', locked: false });
  const primeira = aberta.decidir('Primeira decisão'), desfeita = aberta.decidir('Decisão desfeita');
  const contraria = aberta.decidir('Decisão contrária', desfeita);
  registrar(aberta.dir, aberta.id, 'autonomous_decision', { fase: 'GOAL', decisao: 'Evento sem o pedido informado', quemDecidiu: 'a', evidencia: 'b', razao: 'c' });

  // Nada antes do fim: nem com a fase bloqueada, nem com um ensaio, nem com o fim de outra fase para a registrada.
  aberta.fim('GOAL', 'gate_blocked');
  registrar(aberta.dir, aberta.id, 'phase_result', { fase: 'GOAL', classificacao: 'fase_concluida', dryRun: true });
  assert.deepEqual(ler(), []);
  aberta.fim('PLAN');
  const fechada = ['decisao-fechada', 'PLAN', 'D1', 'Fechada no GOAL'];
  assert.deepEqual(resumo(ler()), [fechada]);
  aberta.fim('GOAL');
  const doGoal = [['decisao', 'GOAL', primeira, 'Primeira decisão'], ['decisao', 'GOAL', contraria, 'Decisão contrária']];
  assert.deepEqual(resumo(ler()), [...doGoal, fechada]);
  // Decisão depois do fim da fase espera o próximo.
  const tardia = aberta.decidir('Decisão tardia');
  assert.deepEqual(resumo(ler()), [...doGoal, fechada]);

  // O texto inteiro e as datas da fonte. O id sai do projeto, da thread, do tipo e da referência.
  const [c, , daFechada] = ler(), eventos = lerLedger(aberta.dir);
  const idDe = (...partes: string[]) => createHash('sha256').update(JSON.stringify(['orkastery', aberta.id, ...partes])).digest('hex').slice(0, 12);
  assert.deepEqual(c, { id: idDe('decisao', primeira), tipo: 'decisao', thread: aberta.id, fase: 'GOAL', referencia: primeira,
    em: eventos.find((e) => (e.pedido as { id?: string } | undefined)?.id === primeira)!.ts, desde: eventos.filter((e) => e.tipo === 'phase_result' && e.fase === 'GOAL').at(-1)!.ts,
    titulo: 'Primeira decisão', conteudo: 'Primeira decisão\n\nPor quê: o porquê\nComo mudar: como mudar' });
  assert.deepEqual([daFechada.id, daFechada.conteudo], [idDe('decisao-fechada', 'D1'), 'Fechada no GOAL\nCom a segunda linha']);

  // Thread fechada por uma pessoa: o fechamento vale como fim de todas as fases, e a justificativa é a lição.
  const comNota = threadDeTeste(p, 'comnota');
  comNota.irPara('GO');
  const doGo = comNota.decidir('Decisão do GO'), revertida = comNota.decidir('Outra desfeita'), volta = comNota.decidir('Volta atrás', revertida);
  comNota.fechar({ id: 'D1', texto: 'Fechada sem fim de fase' });
  comNota.entregar();
  assert.deepEqual(ler({ thread: comNota.id }), []);
  comNota.nota('Testar a queda antes');
  assert.deepEqual(resumo(ler({ thread: comNota.id })), [['decisao', 'GO', doGo, 'Decisão do GO'], ['decisao', 'GO', volta, 'Volta atrás'],
    ['decisao-fechada', 'MASTER', 'D1', 'Fechada sem fim de fase'], ['licao', 'MASTER', 'MASTER', 'Testar a queda antes']]);

  // Nota aceita por omissão: a decisão entra, porque a thread fechou, e a justificativa não.
  const porOmissao = threadDeTeste(p, 'omissao'), daOmissao = porOmissao.decidir('Decisão da omissão');
  porOmissao.entregar();
  aceitarPorOmissao(p.dir, porOmissao.id);
  assert.equal(lerThread(p.dir, porOmissao.id).score?.regime, 'omissao');
  assert.deepEqual(resumo(ler({ thread: porOmissao.id })), [['decisao', 'GOAL', daOmissao, 'Decisão da omissão']]);

  // Sem a thread, todas elas, e a fase filtra.
  assert.equal(ler().length, 8);
  assert.deepEqual(ler({ fase: 'GO' }).map((x) => x.referencia), [doGo, volta]);
  assert.deepEqual(ler({ thread: aberta.id, fase: 'GO' }), []);

  // A janela de 7 dias conta do fim da fase. Com a thread, a data não importa.
  const em = (dias: number) => ({ relogio: () => new Date(Date.now() + dias * DIA_MS) });
  assert.equal(ler(em(6)).length, 8);
  assert.deepEqual(ler(em(8)), []);
  assert.equal(ler({ ...em(8), thread: aberta.id }).length, 3);
  const recuar = (dir: string, quais: (e: Record<string, any>) => boolean): string => {
    const velha = new Date(Date.now() - 30 * DIA_MS).toISOString();
    fs.writeFileSync(caminhoLedger(dir), lerLedger(dir).map((e) => `${JSON.stringify(quais(e) ? { ...e, ts: velha } : e)}\n`).join(''));
    return velha;
  };
  const velha = recuar(aberta.dir, (e) => e.pedido?.id === primeira);
  assert.ok(ler().some((x) => x.referencia === primeira && x.em === velha));
  // A fase que terminou há 30 dias fica fora, mesmo com o ledger mudado hoje.
  const antiga = threadDeTeste(p, 'antiga'), doMes = antiga.decidir('Decisão do mês passado');
  antiga.fim('GOAL');
  assert.equal(ler().length, 9);
  recuar(antiga.dir, () => true);
  assert.equal(ler().length, 8);
  assert.deepEqual(ler({ thread: antiga.id }).map((x) => x.referencia), [doMes]);

  // O ledger parado há mais de 7 dias não é lido: ilegível, ele só atrapalha quem o pede.
  const parada = threadDeTeste(p, 'parada'), ledger = caminhoLedger(parada.dir);
  fs.rmSync(ledger);
  fs.mkdirSync(ledger);
  assert.throws(() => ler(), /EISDIR/);
  const ha8Dias = new Date(Date.now() - 8 * DIA_MS);
  fs.utimesSync(ledger, ha8Dias, ha8Dias);
  assert.equal(ler().length, 8);
  assert.throws(() => ler({ thread: parada.id }), /EISDIR/);
  fs.rmSync(ledger, { recursive: true });

  aberta.fim('GOAL');
  assert.ok(ler().some((x) => x.referencia === tardia));
  assert.throws(() => exigirProjeto(null), recusa('memory.candidate.project-missing'));
  assert.equal(exigirProjeto(p.dir), p.dir);
}));

test('RM121F4-CANDIDATAS dispensada: a dispensada, a que virou rascunho, a enviada e a do rascunho apagado não voltam', () => comProjeto('dispensada', (casa, p) => {
  const { env, relogio, time } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo();
  const t = threadDeTeste(p, 'dispensa');
  const [dispensada, marcada, enviada, apagada, resta] = ['Dispensada', 'Marcada', 'Enviada', 'Apagada', 'Resta'].map((d) => t.decidir(d));
  t.fim('GOAL');
  const lidas = lerCandidatas(p.dir, { env }), idDe = (referencia: string) => lidas.find((c) => c.referencia === referencia)!.id;
  const restantes = () => lerCandidatas(p.dir, { env }).map((c) => c.referencia);
  assert.deepEqual(restantes(), [dispensada, marcada, enviada, apagada, resta]);

  assert.equal(dispensarCandidata(p.dir, idDe(dispensada), opcoes).referencia, dispensada);
  assert.deepEqual(restantes(), [marcada, enviada, apagada, resta]);
  const arquivo = path.join(time, 'candidatas.json'), em = '2026-12-28T12:00:00.000Z';
  const guardadas = () => JSON.parse(fs.readFileSync(arquivo, 'utf8')) as unknown;
  assert.deepEqual(guardadas(), { contrato: 'ork.time-candidatas/v1', dispensadas: [{ id: idDe(dispensada), em }] });
  assert.equal(fs.statSync(arquivo).mode & 0o777, 0o600);
  for (const id of [idDe(dispensada), '0'.repeat(12)]) assert.throws(() => dispensarCandidata(p.dir, id, opcoes), recusa('memory.candidate.missing'));

  const marcar = (referencia: string) =>
    criarRascunho(marcacao({ titulo: undefined, conteudo: undefined }), opcoes, fonteDaCandidata(p.dir, idDe(referencia), env)).id;
  marcar(marcada);
  assert.deepEqual(restantes(), [enviada, apagada, resta]);
  // A mesma candidata não vira dois rascunhos.
  assert.throws(() => marcar(marcada), recusa('memory.draft.source-missing'));

  const aEnviar = marcar(enviada);
  const lote = confirmarNoTerminal([aEnviar], { ...opcoes, terminal: { interativo: true, perguntar: () => 'enviar' } });
  assert.deepEqual(lote.memorias.map((m) => m.estado), ['enviada']);
  assert.deepEqual(restantes(), [apagada, resta]);

  casa.andar(1000);
  const aApagar = marcar(apagada);
  assert.equal(apagarMemoria(aApagar, opcoes)?.origem.candidata, idDe(apagada));
  assert.ok(!fs.existsSync(path.join(casa.rascunhos, `${aApagar}.json`)));
  assert.deepEqual(restantes(), [resta]);
  // O rascunho de texto novo não tem candidata para dispensar.
  apagarMemoria(criarRascunho(marcacao(), opcoes).id, opcoes);
  assert.deepEqual(guardadas(), { contrato: 'ork.time-candidatas/v1',
    dispensadas: [{ id: idDe(dispensada), em }, { id: idDe(apagada), em: '2026-12-28T12:00:01.000Z' }] });

  // Um fim de fase novo não traz nenhuma de volta. Sem a lista das dispensadas, só elas voltam.
  t.fim('GOAL');
  assert.deepEqual(restantes(), [resta]);
  fs.writeFileSync(arquivo, '{');
  assert.deepEqual(restantes(), [dispensada, apagada, resta]);

  // Dispensar também funciona antes de haver a pasta do usuário.
  const nova = { ...env, ORK_USUARIO_DIR: path.join(casa.pasta, 'nova') };
  dispensarCandidata(p.dir, idDe(resta), { ...opcoes, env: nova });
  assert.ok(!lerCandidatas(p.dir, { env: nova }).some((c) => c.referencia === resta));
}));

/** Termina um GO de verdade, com o supervisor e o observador do produto, e devolve os eventos que ele gravou. */
function terminarFase(p: ProjetoDeTeste, nome: string): { id: string; eventos: Record<string, unknown>[] } {
  const t = threadDeTeste(p, nome), sessionId = `sessao-${nome}`, despachadaEm = new Date(Date.now() - 1000).toISOString();
  const thread = lerThread(p.dir, t.id);
  thread.faseAtual = 'GO';
  thread.sessoes.push({ sessionId, runtime: 'codex', slug: thread.slug, fase: 'GO', bloco: 'GO', despachadaEm, promptPath: '', promptSha256: '', verificada: true });
  gravarThread(p.dir, thread);
  t.decidir('Decisão do GO');
  registrar(t.dir, t.id, 'phase_dispatch', { ts: despachadaEm, fase: 'GO', sessionId, runtime: 'codex' });
  registrar(t.dir, t.id, 'claim_added', { fase: 'GO', sessionId, fonte: 'ork sessions event', claim: 'C1', arquivo: 'a', alegacao: 'trabalho da sessão' });
  const log = path.join(t.dir, 'sessoes', `${sessionId}.jsonl`);
  const protocolo = [{ type: 'thread.started', thread_id: sessionId }, { type: 'turn.started' },
    { type: 'turn.completed', last_agent_message: 'Concluído.', usage: { input_tokens: 10, output_tokens: 2 } }].map((e) => `${JSON.stringify(e)}\n`).join('');
  const processo = iniciarSupervisor([process.execPath, '-e', 'process.stdout.write(process.argv[1])', protocolo], p.dir, log, process.env);
  for (const limite = Date.now() + 60_000; !fs.existsSync(processo.reciboPath);) {
    assert.ok(Date.now() < limite, 'o supervisor não gravou o recibo');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  registrar(t.dir, t.id, 'session_sensor_registered', { sessionId, despachoEm: despachadaEm, logPath: log, ...processo });
  const antes = lerLedger(t.dir).length;
  assert.equal(observarSessao(p.carregado, sessionId, { rollout: null }).classificacao, 'fase_concluida');
  return { id: t.id, eventos: lerLedger(t.dir).slice(antes) as unknown as Record<string, unknown>[] };
}

test('RM121F4-CANDIDATAS semescrita: ler não muda nenhum arquivo, e o fim da fase grava os mesmos eventos com e sem destino de time', () => comProjeto('semescrita', (casa, p) => {
  const { env, pasta } = casa;
  const semDestino = { ...env, ORK_USUARIO_DIR: path.join(pasta, 'sem-destino') };
  const terminar = (nome: string, dir: string) => comPastaDoUsuario(dir, () => terminarFase(p, nome));
  const com = terminar('comdestino', env.ORK_USUARIO_DIR!), sem = terminar('semdestino', semDestino.ORK_USUARIO_DIR);
  const forma = (eventos: Record<string, unknown>[]) => eventos.map((e) => [e.tipo, Object.keys(e).sort().join()]);
  assert.ok(com.eventos.some((e) => e.tipo === 'phase_result'));
  assert.deepEqual(forma(com.eventos), forma(sem.eventos));
  // Nem o texto nem o id da candidata entram no ledger pelo fim da fase.
  assert.ok(!JSON.stringify(com.eventos).includes('Decisão do GO'));

  casa.guardarCatalogo();
  const threads = path.dirname(dirThread(p.dir, com.id)), antes = [foto(threads), foto(pasta)];
  const lidas = lerCandidatas(p.dir, { env });
  assert.deepEqual(lidas.map((c) => c.thread), [com.id, sem.id].sort());
  assert.equal(lerCandidatas(p.dir, { env, thread: com.id }).length, 1);
  fonteDaCandidata(p.dir, lidas[0].id, env);
  assert.deepEqual(avisoDeCandidatas(p.dir, { env }), { quantas: 2, threads: 2, comando: 'ork memory time candidatas' });
  assert.deepEqual(avisoDeCandidatas(p.dir, { env, thread: com.id }), { quantas: 1, threads: 1, comando: `ork memory time candidatas ${com.id}` });
  assert.equal(avisoDeCandidatas(p.dir, { env, thread: com.id, fase: 'PLAN' }), null);
  // Sem destino, o aviso não lê nada. Com destino, a mesma leitura é feita e a falha dela aparece.
  const ler = () => { throw new Error('leitura das candidatas'); };
  assert.equal(avisoDeCandidatas(p.dir, { env: semDestino, ler }), null);
  assert.throws(() => avisoDeCandidatas(p.dir, { env, ler }), /leitura das candidatas/);
  // A pasta do usuário que não existe não é criada, e as candidatas saem do mesmo jeito.
  assert.deepEqual(lerCandidatas(p.dir, { env: semDestino }).map((c) => c.id), lidas.map((c) => c.id));
  assert.deepEqual([foto(threads), foto(pasta)], antes);
}));

/* ------------------------------------------------------------------ aviso */

const LINGUAS: readonly Locale[] = ['pt-BR', 'en'];

interface Saidas {
  /** O objeto e o texto do `--json`, e o texto do `ork pulse` em português e em inglês. */
  pulse: Pulse; json: string; textos: string[];
  /** A resposta de `ork_observe` para a thread, lida e como chegou. */
  observe: Record<string, unknown>; bruto: string;
}

/** As duas saídas que levam o aviso, com a pasta do usuário dada. O runtime e a forja não são consultados. */
const lerSaidas = (p: ProjetoDeTeste, usuario: string, thread: string, quando = new Date().toISOString()): Promise<Saidas> =>
  comPastaDoUsuario(usuario, async () => {
    const pulse = montarPulse(p.carregado, { quando, semForja: true, consulta: { ok: true, sessoes: [], detalhe: '' } });
    const textos = LINGUAS.map((locale) => comLocale(locale, () => textoDoPulse(pulse)));
    const server = criarServidorMcp({ projeto: p.dir, host: 'claude-code' }), client = new Client({ name: 'cliente-de-teste', version: '1' });
    const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
    await server.connect(doServidor);
    await client.connect(doCliente);
    try {
      const r = await client.callTool({ name: 'ork_observe', arguments: { threadId: thread } }), [{ text }] = r.content as { text: string }[];
      assert.ok(!r.isError, text);
      return { pulse, json: JSON.stringify(pulse, null, 2), textos, observe: JSON.parse(text) as Record<string, unknown>, bruto: text };
    } finally { await client.close(); await server.close(); }
  });

/** As linhas do aviso, nas duas línguas. */
const linhasDoAviso = ({ textos }: Saidas): string[] => textos.flatMap((t) => t.split('\n').filter((l) => /memory time|mem[óo]ria do time|team memory/i.test(l)));

function conferirSemAviso(saidas: Saidas, nome: string): void {
  assert.deepEqual(['candidatasDoTime' in saidas.pulse, 'candidatasDoTime' in saidas.observe, linhasDoAviso(saidas)], [false, false, []], nome);
  assert.ok(![saidas.json, saidas.bruto, ...saidas.textos].some((t) => t.includes('candidatas')), nome);
}

/** Troca a leitura das candidatas nas duas saídas. A conferência do destino continua sendo a do produto. */
function trocarLeitura(t: TestContext, ler: typeof lerCandidatas) {
  const modulo = require('../src/team-candidates') as { avisoDeCandidatas: typeof avisoDeCandidatas }, original = modulo.avisoDeCandidatas;
  return t.mock.method(modulo, 'avisoDeCandidatas', (raiz: string, opcoes: OpcoesDasCandidatas = {}) => original(raiz, { ...opcoes, ler })).mock;
}

test('RM121F4-CANDIDATAS fim: o aviso só sai depois do fim da fase, no ork pulse e no ork_observe, com a contagem e o comando', (t) => comProjeto('fim', async ({ env }, p) => {
  const usuario = env.ORK_USUARIO_DIR!, titulo = 'Título que o aviso não leva', primeira = threadDeTeste(p, 'primeira');
  const ler = (quando?: string) => lerSaidas(p, usuario, primeira.id, quando);
  primeira.decidir(titulo);
  conferirSemAviso(await ler(), 'sem phase_result');
  primeira.fim('GOAL', 'gate_blocked');
  conferirSemAviso(await ler(), 'com a fase bloqueada');
  primeira.fim('GOAL');

  const comando = 'ork memory time candidatas', daThread = { quantas: 1, comando: `${comando} ${primeira.id}` };
  const uma = await ler();
  assert.deepEqual(uma.pulse.candidatasDoTime, { quantas: 1, threads: 1, comando });
  assert.deepEqual(uma.observe.candidatasDoTime, daThread);
  assert.deepEqual(linhasDoAviso(uma), [`Candidatas a memória do time: 1, em 1 thread. Para ver: ${comando}`,
    `Team memory candidates: 1, in 1 thread. To see them: ${comando}`]);
  // A decisão está no ledger e no `--json` como antes da F4. O texto e a observação não têm o título dela.
  assert.ok(uma.json.includes(titulo));
  for (const texto of [...uma.textos, uma.bruto]) assert.ok(!texto.includes(titulo), texto);

  // O pulse conta o projeto, e a observação só a thread pedida.
  const segunda = threadDeTeste(p, 'segunda');
  for (const decidido of ['Outra decisão', 'Mais uma']) segunda.decidir(decidido);
  segunda.fim('GOAL');
  const duas = await ler();
  assert.deepEqual([duas.pulse.candidatasDoTime, duas.observe.candidatasDoTime], [{ quantas: 3, threads: 2, comando }, daThread]);
  assert.deepEqual(linhasDoAviso(duas), [`Candidatas a memória do time: 3, em 2 threads. Para ver: ${comando}`,
    `Team memory candidates: 3, in 2 threads. To see them: ${comando}`]);

  // A janela de 7 dias do pulse conta da data da consulta. A da thread pedida não tem janela.
  const depois = await ler(new Date(Date.now() + 8 * DIA_MS).toISOString());
  assert.deepEqual([depois.pulse.candidatasDoTime, linhasDoAviso(depois), depois.observe.candidatasDoTime], [undefined, [], daThread]);

  // O ledger que fica ilegível na leitura das candidatas vira diagnóstico, e as duas saídas continuam.
  const ledger = caminhoLedger(primeira.dir), guardado = `${ledger}.guardado`;
  const leitura = trocarLeitura(t, (...args) => {
    fs.renameSync(ledger, guardado);
    fs.mkdirSync(ledger);
    try { return lerCandidatas(...args); } finally { fs.rmdirSync(ledger); fs.renameSync(guardado, ledger); }
  });
  const quando = new Date().toISOString(), ilegivel = await ler(quando);
  assert.equal(leitura.callCount(), 2);
  leitura.restore();
  const legivel = await ler(quando), falha = 'candidatas.indisponiveis: EISDIR: illegal operation on a directory, read';
  assert.equal(ilegivel.pulse.runtime.detalhe, falha);
  assert.deepEqual(ilegivel.textos.map((x) => x.split('\n').filter((l) => l.includes(falha)).length), [1, 1]);
  const { candidatasDoTime: doPulse, ...pulse } = legivel.pulse, { candidatasDoTime: daObservacao, ...observe } = legivel.observe;
  assert.ok(doPulse && daObservacao);
  assert.deepEqual([ilegivel.pulse, ilegivel.observe], [{ ...pulse, runtime: { ...pulse.runtime, detalhe: falha } }, observe]);
}));

test('RM121F4-CANDIDATAS semdestino: sem destino de time, as duas saídas não têm o aviso nem leem as candidatas', (t) => comProjeto('semdestino', async ({ env, pasta }, p) => {
  const thread = threadDeTeste(p, 'candidata'), quando = new Date(Date.now() + 1000).toISOString();
  thread.decidir('Decisão da thread');
  thread.fim('GOAL');
  const semDestino = () => lerSaidas(p, path.join(pasta, 'sem-destino'), thread.id, quando);
  const comDestino = () => lerSaidas(p, env.ORK_USUARIO_DIR!, thread.id, quando);
  const normal = await semDestino();
  conferirSemAviso(normal, 'sem destino');
  const leitura = trocarLeitura(t, () => { throw new Error('leitura das candidatas'); });
  const trocada = await semDestino();
  assert.deepEqual([trocada.json, trocada.textos, trocada.bruto], [normal.json, normal.textos, normal.bruto]);
  // Com destino, a mesma troca vira diagnóstico no pulse e omite o campo na observação.
  const comFalha = await comDestino();
  assert.equal(leitura.callCount(), 4);
  assert.equal(comFalha.pulse.runtime.detalhe, 'candidatas.indisponiveis: leitura das candidatas');
  assert.deepEqual([comFalha.pulse.candidatasDoTime, comFalha.bruto], [undefined, normal.bruto]);
  leitura.restore();
  // O par que passa: com destino, o aviso é a única diferença.
  const { pulse, observe } = await comDestino(), { candidatasDoTime: doPulse, ...restoDoPulse } = pulse, { candidatasDoTime: daObservacao, ...restoDaObservacao } = observe;
  assert.deepEqual([doPulse?.quantas, (daObservacao as { quantas: number }).quantas], [1, 1]);
  assert.deepEqual([restoDoPulse, restoDaObservacao], [normal.pulse, normal.observe]);
}));
