/**
 * RM-131: o fim do turno da sessão claude-bg. A fase usada é o PLAN, com o artefato gravado 10 s depois do despacho.
 *
 * O hook PostToolUse roda também para a ferramenta que um mod chama, e o heartbeat dela chega depois do Stop com o
 * turno já encerrado. O id dessa chamada começa por `toolu_plugin_`; o das chamadas do modelo, não.
 *
 * Sem o Stop, o fim do turno vem da transcrição. As linhas daqui têm a forma que o Claude Code 2.1 grava, com texto, ids
 * e conta inventados. O runtime e a tela são simulados: nenhum caso chama o `claude`.
 */
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ConsultaAgentesNativos, RegistroAgenteClaude } from '../src/adapters/claude-bg';
import { conducaoDaThread, nomeDaConducao } from '../src/conducao';
import { regravarLease } from '../src/leases';
import { lerLedger, registrar } from '../src/ledger';
import { nomeDaMaquina } from '../src/maquina';
import { criarServidorMcp } from '../src/mcp-server';
import { fimDoTurno } from '../src/parado-no-condutor';
import { ingerirEvento } from '../src/session-events';
import { acompanharSessao, LIMITE_MORTE_MS, observarSessao } from '../src/session-watcher';
import { fonteClaudeDoDespacho, OCIOSA_DEPOIS_DO_STOP_MS } from '../src/session-watcher-claude';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import * as util from '../src/util';
import { projetoTemporario } from './apoio';

const SID = '11111111-2222-3333-4444-555555555555';
/** A sessão despachada depois, que supera a primeira. */
const SID_NOVA = '99999999-2222-3333-4444-555555555555';
const INICIO = Date.parse('2026-09-01T00:00:00.000Z');
const hora = (seg: number) => new Date(INICIO + seg * 1000).toISOString();
/** O relógio de quem ingere: sempre depois de todos os eventos do caso. */
const INGESTAO = INICIO + 24 * 3600000;
const OCIOSA = OCIOSA_DEPOIS_DO_STOP_MS / 1000;
const LIMITE = LIMITE_MORTE_MS / 1000;
type Tela = () => { ok: boolean; texto: string };
const SEM_PERGUNTA: Tela = () => ({ ok: true, texto: 'O plano foi gravado.' });
const COM_PERGUNTA: Tela = () => ({ ok: true, texto: 'Você confirma o plano?' });
const ociosa: Partial<RegistroAgenteClaude> = { state: 'working', status: 'idle', pid: process.pid };
const DE_MOD = { tool_use_id: 'toolu_plugin_0c0e000000000000' };
const DO_MODELO = { tool_use_id: 'toolu_01AbCdEfGhIjKlMnOpQrStUv' };

type Linha = Record<string, unknown>;
const linha = (seg: number, dados: Linha): Linha => ({ isSidechain: false, sessionId: SID, timestamp: hora(seg), ...dados });
const prompt = (seg: number, texto = 'Siga a fase.') => linha(seg, { type: 'user', message: { role: 'user', content: texto } });
const resposta = (seg: number, stop = 'end_turn', content: Linha[] = [{ type: 'text', text: 'Plano gravado.' }]) =>
  linha(seg, { type: 'assistant', message: { role: 'assistant', stop_reason: stop, content } });
const duracao = (seg: number) => linha(seg, { type: 'system', subtype: 'turn_duration', durationMs: 1000 });
/** Registros que o Claude Code grava depois do fim do turno e que não são conversa. */
const rodape: Linha[] = [{ type: 'last-prompt', sessionId: SID }, { type: 'mode', mode: 'normal', sessionId: SID }];
const fim = (seg: number) => [resposta(seg - 0.5), duracao(seg), ...rodape];
const uso = (seg: number, id: string, name: string, input: Linha = {}) => resposta(seg, 'tool_use', [{ type: 'tool_use', id, name, input }]);
const retorno = (seg: number, id: string, toolUseResult: unknown, erro = false) => linha(seg, { type: 'user', toolUseResult,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...(erro ? { is_error: true } : {}) }] } });
const fila = (seg: number, operation: string, content?: string) =>
  ({ type: 'queue-operation', operation, timestamp: hora(seg), sessionId: SID, ...(content === undefined ? {} : { content }) });
/** O aviso de tarefa: com `<status>` ela terminou; sem ele, é só um evento dela. */
const aviso = (tarefa: string, status?: string) => `<task-notification>\n<task-id>${tarefa}</task-id>\n` +
  `${status ? `<status>${status}</status>\n` : ''}<summary>tarefa</summary>\n${status ? '' : '<event><status>completed</status></event>\n'}</task-notification>`;
/** O aviso entra na fila e é absorvido pelo turno em andamento. */
const avisado = (seg: number, tarefa: string, status?: string) =>
  [fila(seg, 'enqueue', aviso(tarefa, status)), fila(seg, 'remove', aviso(tarefa, status))];

/** A sessão de PLAN despachada no instante 0, com o observador lendo o runtime simulado. */
function fixture({ comArtefato = true, modo = 'auto' as 'auto' | 'classic' } = {}) {
  const p = projetoTemporario('rm131-fim-de-turno');
  const t = novaThread(p.carregado, { nome: 'fim de turno', modo }).thread;
  t.sessoes.push({ sessionId: SID, slug: t.slug, fase: 'PLAN', bloco: 'PLAN', runtime: 'claude-bg', despachadaEm: hora(0),
    promptPath: '', promptSha256: '', verificada: true });
  t.faseAtual = 'PLAN';
  gravarThread(p.dir, t);
  const dir = dirThread(p.dir, t.id);
  const conta = path.join(p.dir, 'conta-simulada');
  fs.mkdirSync(conta, { mode: 0o700 });
  registrar(dir, t.id, 'phase_dispatch', { ts: hora(0), fase: 'PLAN', sessionId: SID, runtime: 'claude-bg', cwd: p.dir,
    perfil: { id: 'simulado', runtime: 'claude-bg', configDir: conta } });
  registrar(dir, t.id, 'session_sensor_registered', { fase: 'PLAN', sessionId: SID, despachoEm: hora(0),
    ...fonteClaudeDoDespacho(p.dir, t.id, 'PLAN', p.dir) });
  const gravarArtefato = () => {
    const plano = path.join(dir, 'docs', 'plan.md');
    fs.mkdirSync(path.dirname(plano), { recursive: true });
    fs.writeFileSync(plano, '# plano\n');
    fs.utimesSync(plano, new Date(hora(10)), new Date(hora(10)));
    registrar(dir, t.id, 'phase_artifact_written', { ts: hora(10), fase: 'PLAN', sessionId: SID, fonte: 'ork sessions event',
      arquivo: 'docs/plan.md', sha256: 'a'.repeat(64) });
  };
  if (comArtefato) gravarArtefato();
  const transcricao = path.join(conta, 'projects', p.dir.replace(/[^a-zA-Z0-9-]/g, '-'), `${SID}.jsonl`);
  const ledger = () => lerLedger(dir);
  const consulta = (seg: number, registro: Partial<RegistroAgenteClaude> | null) => (): ConsultaAgentesNativos => ({ ok: true,
    registros: registro ? [{ sessionId: SID, cwd: p.dir, ...registro }] : [], detalhe: '', consultadoEm: hora(seg) });
  const evento = (tipo: string, seg: number, extra: Record<string, unknown>) => {
    const r = ingerirEvento(p.dir, SID, tipo, JSON.stringify({ observedAt: hora(seg), eventId: `${tipo}-${seg}`, ...extra }), INGESTAO);
    assert.ok('gravado' in r && r.gravado, `${tipo} em ${seg} s não entrou no ledger`);
  };
  return {
    ...p, threadId: t.id, ledger, gravarArtefato, transcricao,
    /** Acrescenta linhas à transcrição da sessão, no diretório da conta simulada. */
    transcrever: (...linhas: Linha[]) => {
      fs.mkdirSync(path.dirname(transcricao), { recursive: true });
      fs.appendFileSync(transcricao, linhas.map((l) => JSON.stringify(l) + '\n').join(''));
    },
    destravar: (seg: number) => registrar(dir, t.id, 'sessao_destravada', { ts: hora(seg), fase: 'PLAN', sessionId: SID }),
    permissao: (seg: number) => evento('permission_request', seg, {}),
    /** O Stop limpo do Claude Code: nenhuma tarefa em segundo plano, nenhum despertar. */
    stop: (seg: number) => evento('stop', seg, { backgroundTasks: 0, sessionCrons: 0 }),
    parar: (seg: number, contagens: Record<string, unknown>) => evento('stop', seg, contagens),
    ferramenta: (seg: number, chamada: Record<string, unknown>) => evento('heartbeat', seg, chamada),
    /** `null`: a sessão não está na lista do runtime. */
    observar: (seg: number, registro: Partial<RegistroAgenteClaude> | null, telaClaude = SEM_PERGUNTA) =>
      observarSessao(p.carregado, SID, { agoraMs: INICIO + seg * 1000, telaClaude, consultaClaude: consulta(seg, registro) }),
    /** Outra sessão é despachada: ela passa a ser a última da thread, com a fase e a reserva. */
    superar: (seg: number) => {
      const atual = lerThread(p.dir, t.id);
      atual.sessoes.push({ sessionId: SID_NOVA, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'claude-bg', despachadaEm: hora(seg),
        promptPath: '', promptSha256: '', verificada: true });
      atual.faseAtual = 'GO';
      gravarThread(p.dir, atual);
      registrar(dir, t.id, 'phase_dispatch', { ts: hora(seg), fase: 'GO', sessionId: SID_NOVA, runtime: 'claude-bg', cwd: p.dir });
      regravarLease(p.dir, { nome: nomeDaConducao(t.id), thread: t.id, motivo: 'fase GO', pid: process.pid,
        adquiridoEm: hora(seg), expiraEm: new Date(Date.now() + 3600000).toISOString(),
        conducao: { contrato: 'ork.conducao/v1', canal: 'cli', correlacao: null, operacao: 'phase.run', fase: 'GO', promptSha256: null,
          identidade: '00000000-0000-4000-8000-000000000000',
          dono: { tipo: 'sessao', sessionId: SID_NOVA, runtime: 'claude-bg', perfil: null, maquina: nomeDaMaquina() } } });
    },
    /** O laço do observador da primeira sessão. Devolve quantas vezes o runtime foi consultado. */
    acompanhar: async (seg: number, registro: Partial<RegistroAgenteClaude> | null, telaClaude = SEM_PERGUNTA) => {
      let consultas = 0;
      await acompanharSessao(p.carregado, SID, { threadId: t.id, agora: () => INICIO + seg * 1000, telaClaude,
        esperar: async () => { throw new Error('o observador da sessão superada não espera outra volta'); },
        consultaClaude: () => { consultas++; return consulta(seg, registro)(); } });
      return consultas;
    },
    /** O que pertence à sessão nova e o observador da superada não pode mudar. */
    daSessaoNova: () => ({ thread: lerThread(p.dir, t.id), conducao: conducaoDaThread(p.dir, t.id) }),
    pararDeProposito: (seg: number) => registrar(dir, t.id, 'sessao_morta', { ts: hora(seg), fase: 'PLAN', sessionId: SID,
      despachoEm: hora(0), origem: 'sessions.stop', por: 'teste', canal: 'cli', motivo: 'parada pedida' }),
    resultados: () => ledger().filter((e) => e.tipo === 'phase_result'),
    turno: () => {
      const eventos = ledger();
      return fimDoTurno(eventos, eventos.find((e) => e.tipo === 'phase_dispatch')!, 'auto');
    },
  };
}

test('RM131-MOD ociosa: chamada de mod depois do Stop não retoma o turno, e a sessão ociosa conclui no prazo', () => {
  const f = fixture();
  try {
    f.stop(20); f.ferramenta(41, DE_MOD);
    assert.equal(f.observar(45, ociosa).concluido, false, 'a primeira leitura ociosa só começa a contagem');
    assert.equal(f.observar(45 + OCIOSA - 1, ociosa).concluido, false, 'o prazo não encurta');
    // A chamada de mod no meio da espera também não recomeça a contagem.
    f.ferramenta(45 + OCIOSA - 1, DE_MOD);
    assert.equal(f.observar(45 + OCIOSA, ociosa).classificacao, 'fase_concluida');
    const resultados = f.resultados();
    assert.equal(resultados.length, 1);
    assert.equal((resultados[0].stop as { ts: string }).ts, hora(20), 'o resultado vem do Stop, e não da chamada de mod');
  } finally { f.limpar(); }
});

test('RM131-MOD parada: a sessão parada de fora depois da chamada de mod conclui pela prova', () => {
  const f = fixture();
  try {
    f.stop(20); f.ferramenta(41, DE_MOD);
    assert.equal(f.observar(45, ociosa).concluido, false);
    assert.equal(f.observar(100, { state: 'stopped' }).classificacao, 'fase_concluida');
    assert.equal(f.resultados().length, 1);
  } finally { f.limpar(); }
});

test('RM131-MOD modelo: chamada do modelo, sem id ou de id desconhecido depois do Stop retoma o turno; um Stop novo encerra', () => {
  for (const [nome, chamada] of [['modelo', DO_MODELO], ['sem id', {}], ['id desconhecido', { tool_use_id: 'plugin_toolu_1' }]] as const) {
    const f = fixture();
    try {
      f.stop(20); f.ferramenta(41, chamada);
      // A chamada de mod que vem depois não apaga a retomada.
      f.ferramenta(43, DE_MOD);
      assert.equal(f.observar(45, ociosa).concluido, false, nome);
      assert.equal(f.observar(3645, ociosa).concluido, false, `${nome}: uma hora ociosa`);
      assert.equal(f.resultados().length, 0, nome);
      f.stop(3700);
      assert.equal(f.observar(3710, ociosa).concluido, false, nome);
      assert.equal(f.observar(3710 + OCIOSA, ociosa).classificacao, 'fase_concluida', nome);
    } finally { f.limpar(); }
  }
});

test('RM131-MOD condutor: chamada de mod depois do phase_result não esconde o fim do turno; chamada do modelo retoma', () => {
  const f = fixture();
  try {
    f.stop(20);
    assert.equal(f.observar(30, { state: 'stopped' }).classificacao, 'fase_concluida');
    const fim = f.turno();
    assert.equal(fim?.tipo, 'concluida');
    // O phase_result leva o relógio da máquina; a ordem do ledger é a que decide a retomada.
    f.ferramenta(41, DE_MOD);
    assert.deepEqual(f.turno(), fim, 'a chamada de mod não muda o fim do turno');
    f.ferramenta(60, DO_MODELO);
    assert.equal(f.turno(), null, 'a chamada do modelo retoma o turno');
  } finally { f.limpar(); }
});

test('RM131-SUPERADA comfim: a sessão superada antes do prazo de ociosidade recebe um só fase_concluida, e a nova não muda', async () => {
  type Caso = [string, Partial<RegistroAgenteClaude> | null, (f: ReturnType<typeof fixture>) => void, ('auto' | 'classic')?];
  const casos: Caso[] = [
    ['Stop limpo, ociosa', ociosa, (f) => f.stop(20)],
    ['Stop limpo e chamada de mod', ociosa, (f) => { f.stop(20); f.ferramenta(41, DE_MOD); }],
    ['fim de turno na transcrição', ociosa, (f) => f.transcrever(prompt(1), ...fim(20))],
    ['Stop limpo, fora da lista do runtime', null, (f) => f.stop(20)],
    ['Stop limpo, blocked sem pergunta', { state: 'blocked' }, (f) => f.stop(20)],
    // A pausa do fim do bloco já ficou para trás quando a outra sessão foi despachada.
    ['bloco com pausa', ociosa, (f) => f.stop(20), 'classic'],
  ];
  for (const [nome, registro, preparar, modo] of casos) {
    const f = fixture({ modo });
    try {
      preparar(f);
      assert.equal(f.observar(45, ociosa).concluido, false, `${nome}: antes do prazo de ociosidade`);
      f.superar(60);
      const antes = f.daSessaoNova();
      assert.equal(antes.conducao?.sessao, SID_NOVA, nome);
      assert.equal(await f.acompanhar(65, registro), 1, nome);
      assert.equal(await f.acompanhar(70, registro), 0, `${nome}: com o resultado gravado, o runtime não é consultado`);
      const [resultado, ...resto] = f.resultados();
      assert.equal(resto.length, 0, nome);
      assert.deepEqual([resultado?.sessionId, resultado?.fase, resultado?.classificacao, resultado?.motivo],
        [SID, 'PLAN', 'fase_concluida', null], nome);
      assert.equal(f.ledger().filter((e) => e.tipo === 'fase_concluida').length, 1, nome);
      assert.equal(f.ledger().some((e) => ['gate_blocked', 'session_watcher_error'].includes(e.tipo)), false, nome);
      assert.deepEqual(f.daSessaoNova(), antes, `${nome}: fase, reserva e sessão nova`);
    } finally { f.limpar(); }
  }
});

test('RM131-SUPERADA semfim: a sessão superada sem fim de turno ou sem prova da fase não ganha resultado', async () => {
  type Caso = [string, number, (f: ReturnType<typeof fixture>) => void, Partial<RegistroAgenteClaude>?, Tela?];
  /** O número é quantas consultas ao runtime cabem: nenhuma sem o fim do turno e a prova da fase. */
  const casos: Caso[] = [
    ['sem Stop', 0, (f) => f.gravarArtefato()],
    ['Stop com tarefa pendente', 0, (f) => { f.gravarArtefato(); f.parar(20, { backgroundTasks: 1, sessionCrons: 0 }); }],
    ['prompt depois do Stop', 0, (f) => { f.gravarArtefato(); f.stop(20); f.transcrever(prompt(1), ...fim(20), prompt(25)); }],
    ['chamada do modelo depois do Stop', 0, (f) => { f.gravarArtefato(); f.stop(20); f.ferramenta(41, DO_MODELO); }],
    ['sem artefato', 0, (f) => f.stop(20)],
    ['parada pedida', 0, (f) => { f.gravarArtefato(); f.stop(20); f.pararDeProposito(50); }],
    ['ocupada no runtime', 1, (f) => { f.gravarArtefato(); f.stop(20); }, { state: 'working', status: 'busy', pid: process.pid }],
    ['falha no runtime', 1, (f) => { f.gravarArtefato(); f.stop(20); }, { state: 'failed' }],
    ['pergunta na tela', 1, (f) => { f.gravarArtefato(); f.stop(20); }, ociosa, COM_PERGUNTA],
  ];
  for (const [nome, consultas, preparar, registro, tela] of casos) {
    const f = fixture({ comArtefato: false });
    try {
      preparar(f); f.superar(60);
      const antes = f.daSessaoNova();
      const feitas = await f.acompanhar(65, registro ?? ociosa, tela);
      assert.ok(feitas <= consultas, `${nome}: ${feitas} consulta(s) ao runtime`);
      assert.equal(f.resultados().length, 0, nome);
      assert.equal(f.ledger().some((e) => ['fase_concluida', 'gate_blocked', 'session_watcher_error'].includes(e.tipo)), false, nome);
      assert.deepEqual(f.daSessaoNova(), antes, nome);
    } finally { f.limpar(); }
  }
});

test('RM131-SEMSTOP done: done sem Stop conclui pela prova depois do limite, com a transcrição encerrada ou sem transcrição', () => {
  for (const comTranscricao of [true, false]) {
    const f = fixture();
    try {
      if (comTranscricao) f.transcrever(prompt(1), ...fim(20));
      assert.equal(f.observar(30, { state: 'done' }).concluido, false);
      assert.equal(f.observar(30 + LIMITE - 1, { state: 'done' }).concluido, false, 'o limite não encurta');
      assert.equal(f.observar(30 + LIMITE, { state: 'done' }).classificacao, 'fase_concluida', `transcrição: ${comTranscricao}`);
      const [resultado, ...resto] = f.resultados();
      assert.equal(resto.length, 0);
      assert.deepEqual([resultado.stop, resultado.conclusaoNativa], [null, true]);
    } finally { f.limpar(); }
  }
  const aberto = fixture();
  try {
    aberto.transcrever(prompt(1), ...fim(20), prompt(25));
    aberto.observar(30, { state: 'done' });
    const r = aberto.observar(30 + LIMITE, { state: 'done' });
    assert.deepEqual([r.concluido, r.encerrado], [false, true], 'a transcrição com turno aberto desmente o done');
    assert.equal(aberto.ledger().filter((e) => e.tipo === 'session_watcher_error').length, 1);
    assert.equal(aberto.ledger().some((e) => e.tipo === 'gate_blocked'), false);
  } finally { aberto.limpar(); }
});

test('RM131-SEMSTOP ociosa: working/idle com fim de turno na transcrição conclui no prazo, sem levar o texto dela ao ledger', () => {
  const f = fixture();
  try {
    f.transcrever(prompt(1, 'TEXTO-DA-CONVERSA'), resposta(19, 'end_turn', [{ type: 'text', text: 'TEXTO-DA-CONVERSA' }]), duracao(20), ...rodape);
    assert.equal(f.observar(30, ociosa).concluido, false);
    assert.equal(f.observar(30 + OCIOSA - 1, ociosa).concluido, false, 'o prazo não encurta');
    assert.equal(f.observar(30 + OCIOSA, ociosa).classificacao, 'fase_concluida');
    const [resultado, ...resto] = f.resultados();
    assert.equal(resto.length, 0);
    assert.equal(resultado.stop, null);
    assert.deepEqual(resultado.fimDoTurno, { fonte: 'transcricao', em: hora(20) });
    assert.equal(JSON.stringify(f.ledger()).includes('TEXTO-DA-CONVERSA'), false);
  } finally { f.limpar(); }
});

test('RM131-SEMSTOP parada: stopped, e processo morto em duas leituras, concluem com fim de turno na transcrição', () => {
  const parada = fixture();
  try {
    parada.transcrever(prompt(1), ...fim(20));
    assert.equal(parada.observar(30, { state: 'stopped' }).classificacao, 'fase_concluida');
    assert.equal(parada.resultados().length, 1);
  } finally { parada.limpar(); }
  const morta = fixture();
  try {
    morta.transcrever(prompt(1), ...fim(20));
    assert.equal(morta.observar(30, { state: 'working' }).concluido, false, 'uma leitura só não prova a morte');
    assert.equal(morta.observar(40, { state: 'working' }).classificacao, 'fase_concluida');
  } finally { morta.limpar(); }
  // No modo com pausa ao fim do bloco, a fase provada para na pausa prevista, e não em falha do runtime.
  const pausada = fixture({ modo: 'classic' });
  try {
    pausada.transcrever(prompt(1), ...fim(20));
    assert.equal(pausada.observar(30, { state: 'stopped' }).classificacao, 'gate_blocked');
    assert.deepEqual(pausada.resultados().map((e) => e.motivo), ['human.pending']);
  } finally { pausada.limpar(); }
});

test('RM131-SEMSTOP observe: na sessão parada sem Stop, o ork_observe lê o mesmo resultado que o observador grava', async () => {
  for (const [encerrado, esperado] of [[false, 'gate_blocked:runtime.unavailable'], [true, 'fase_concluida']] as const) {
    const f = fixture();
    const original = util.exec;
    const stub = mock.method(util, 'exec', (...args: Parameters<typeof util.exec>) => args[0] !== 'claude' ? original(...args)
      : { ok: true, code: 0, stderr: '', stdout: JSON.stringify([{ sessionId: SID, cwd: f.dir, state: 'stopped' }]) });
    const servidor = criarServidorMcp({ projeto: f.dir, host: 'codex' }), cliente = new Client({ name: 'cliente-simulado', version: '1' });
    try {
      const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
      await servidor.connect(doServidor); await cliente.connect(doCliente);
      const turno = async () => {
        const r = await cliente.callTool({ name: 'ork_observe', arguments: { threadId: f.threadId } });
        const texto = (r.content as { text: string }[]).map((c) => c.text).join('');
        assert.notEqual(r.isError, true, texto);
        return JSON.parse(texto).nativas[0].turno;
      };
      f.transcrever(prompt(1), ...(encerrado ? fim(20) : [uso(15, 'toolu_1', 'Bash')]));
      assert.equal((await turno()).classificacaoDoWatcher, esperado);
      assert.equal(f.resultados().length, 0, 'a leitura não grava resultado');
      f.observar(30, { state: 'stopped' });
      const [resultado] = f.resultados();
      assert.equal(resultado.classificacao === 'fase_concluida' ? 'fase_concluida' : `gate_blocked:${String(resultado.motivo)}`, esperado);
      assert.equal((await turno()).conclusaoDeFase, esperado);
    } finally { stub.mock.restore(); await cliente.close(); await servidor.close(); f.limpar(); }
  }
});

test('RM131-SEMSTOP releitura: a transcrição só é relida quando muda e, com o turno aberto, só o fim dela é lido', () => {
  // Carregado aqui: sem o módulo, só este caso reprova.
  const { turnoDaTranscricao, TRECHO_DA_TRANSCRICAO } = require('../src/fim-de-turno-claude') as typeof import('../src/fim-de-turno-claude');
  const f = fixture();
  const fsReal = require('node:fs') as typeof fs, original = fsReal.readSync;
  let trechos: number[] = [];
  const espia = mock.method(fsReal, 'readSync', ((...args: Parameters<typeof fs.readSync>) => {
    const lidos = original(...args); trechos.push(lidos); return lidos;
  }) as typeof fs.readSync);
  /** Três consultas ao mesmo arquivo: o turno lido e o tamanho de cada trecho. */
  const consultar = () => {
    trechos = [];
    const turnos = [1, 2, 3].map(() => turnoDaTranscricao(f.transcricao, hora(0)));
    assert.deepEqual(turnos[1], turnos[0]); assert.deepEqual(turnos[2], turnos[0]);
    return { encerradoEm: turnos[0]?.encerradoEm, trechos, tamanho: fs.statSync(f.transcricao).size };
  };
  try {
    f.transcrever(prompt(1));
    let r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos], [null, [r.tamanho]], 'arquivo menor que o trecho, turno aberto: uma leitura');
    f.transcrever(...fim(5));
    r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos], [hora(5), [r.tamanho]], 'arquivo menor que o trecho, encerrado: a mesma leitura serve');
    f.transcrever(prompt(6), ...Array.from({ length: 300 }, () => resposta(7, 'tool_use', [{ type: 'text', text: 'x'.repeat(1000) }])));
    r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos], [null, [TRECHO_DA_TRANSCRICAO]], 'turno aberto: só o fim');
    f.transcrever(...fim(20));
    r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos], [hora(20), [TRECHO_DA_TRANSCRICAO, r.tamanho]], 'turno encerrado: uma leitura inteira');
    f.transcrever(prompt(21, 'x'.repeat(100 * 1024)));
    r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos], [null, [TRECHO_DA_TRANSCRICAO, 2 * TRECHO_DA_TRANSCRICAO]],
      'última linha maior que o trecho: a leitura dobra, sem ler o arquivo inteiro');
    f.transcrever(...fim(30));
    r = consultar();
    assert.deepEqual([r.encerradoEm, r.trechos.filter((n) => n === r.tamanho).length], [hora(30), 1], 'fim de turno novo: uma leitura inteira a mais');
    // Linha ainda sem a quebra, link e arquivo ausente não provam nada.
    fs.appendFileSync(f.transcricao, JSON.stringify(prompt(31)).slice(0, 40));
    assert.equal(turnoDaTranscricao(f.transcricao, hora(0))?.encerradoEm, null);
    fs.symlinkSync(f.transcricao, `${f.transcricao}.link`);
    assert.equal(turnoDaTranscricao(`${f.transcricao}.link`, hora(0)), null);
    assert.equal(turnoDaTranscricao(`${f.transcricao}.ausente`, hora(0)), null);
  } finally { espia.mock.restore(); f.limpar(); }
});

test('RM131-SEMSTOP tela: a tela só é lida com a prova pronta e, com pergunta, uma vez por mudança; turno novo recomeça o prazo', () => {
  const f = fixture({ comArtefato: false });
  let leituras = 0, atual = COM_PERGUNTA;
  const tela: Tela = () => { leituras++; return atual(); };
  try {
    f.transcrever(prompt(1), ...fim(20));
    f.observar(30, ociosa, tela);
    assert.equal(f.observar(30 + OCIOSA, ociosa, tela).concluido, false);
    assert.equal(leituras, 0, 'sem a prova da fase, a tela não é lida');
    f.gravarArtefato();
    for (const seg of [335, 340, 345]) assert.equal(f.observar(seg, ociosa, tela).concluido, false, 'a pergunta na tela segura a fase');
    assert.equal(leituras, 1, 'com pergunta, uma leitura em três consultas');
    f.transcrever(prompt(350), ...fim(360));
    atual = SEM_PERGUNTA;
    assert.equal(f.observar(365, ociosa, tela).concluido, false, 'o prazo recomeça no fim do turno novo');
    assert.equal(f.observar(360 + OCIOSA - 1, ociosa, tela).concluido, false);
    assert.equal(f.observar(360 + OCIOSA, ociosa, tela).classificacao, 'fase_concluida');
    assert.equal(leituras, 2);
  } finally { f.limpar(); }
});

test('RM131-SEMSTOP semprova: sem o artefato da fase, done e fim de turno na transcrição não concluem', () => {
  for (const registro of [{ state: 'done' }, ociosa]) {
    const f = fixture({ comArtefato: false });
    try {
      f.transcrever(prompt(1), ...fim(20));
      for (const seg of [30, 30 + OCIOSA, 30 + LIMITE, 3630]) assert.equal(f.observar(seg, registro).concluido, false);
      assert.equal(f.resultados().length, 0);
      assert.equal(f.ledger().some((e) => e.tipo === 'gate_blocked'), false);
    } finally { f.limpar(); }
  }
});

test('RM131-AUSENTE comstop: sessão fora da lista do runtime conclui no limite com o Stop limpo ou o fim de turno na transcrição', () => {
  for (const prova of ['stop', 'transcricao'] as const) {
    const f = fixture();
    try {
      if (prova === 'stop') f.stop(20); else f.transcrever(prompt(1), ...fim(20));
      assert.equal(f.observar(30, null).concluido, false);
      assert.equal(f.observar(30 + LIMITE - 1, null).concluido, false, 'o limite não encurta');
      assert.equal(f.observar(30 + LIMITE, null).classificacao, 'fase_concluida', prova);
      assert.equal(f.resultados().length, 1);
    } finally { f.limpar(); }
  }
});

test('RM131-AUSENTE semstop: fora da lista, sem prova do fim do turno, continua em runtime.unavailable', () => {
  const casos: [string, (f: ReturnType<typeof fixture>) => void][] = [
    ['sem transcrição', () => {}],
    ['turno aberto', (f) => f.transcrever(prompt(1), uso(15, 'toolu_1', 'Bash'))],
    ['prompt depois do Stop', (f) => { f.stop(20); f.transcrever(prompt(1), ...fim(20.5), prompt(25)); }],
    ['Stop com tarefa pendente', (f) => f.parar(20, { backgroundTasks: 1, sessionCrons: 0 })],
  ];
  for (const [nome, preparar] of casos) {
    const f = fixture();
    try {
      preparar(f);
      f.observar(30, null);
      assert.equal(f.observar(30 + LIMITE, null).classificacao, 'gate_blocked', nome);
      assert.deepEqual(f.resultados().map((e) => e.motivo), ['runtime.unavailable'], nome);
    } finally { f.limpar(); }
  }
});

/** A sessão ociosa com esta transcrição conclui depois do prazo? Sem conclusão, também não pode haver gate. */
function concluiOciosa(linhas: Linha[], preparar: (f: ReturnType<typeof fixture>) => void = () => {}, tela = SEM_PERGUNTA): boolean {
  const f = fixture();
  try {
    f.transcrever(...linhas); preparar(f);
    f.observar(1000, ociosa, tela);
    const { concluido, classificacao } = f.observar(1000 + OCIOSA, ociosa, tela);
    assert.equal(f.resultados().length, concluido ? 1 : 0);
    assert.equal(f.ledger().some((e) => e.tipo === 'gate_blocked'), false);
    if (concluido) assert.equal(classificacao, 'fase_concluida');
    return concluido;
  } finally { f.limpar(); }
}

test('RM131-PENDENTE despertar: despertar agendado na transcrição mantém a espera', () => {
  const com = (nome: string, input: Linha) => [prompt(1), uso(5, 'toolu_1', nome, input), retorno(6, 'toolu_1', {}), ...fim(20)];
  assert.equal(concluiOciosa(com('CronCreate', { cron: '*/5 * * * *' })), false, 'CronCreate');
  assert.equal(concluiOciosa(com('ScheduleWakeup', { delaySeconds: 1200 })), false, 'ScheduleWakeup');
  assert.equal(concluiOciosa(com('CronList', {})), true, 'CronList não agenda');
  assert.equal(concluiOciosa(com('ScheduleWakeup', { stop: true })), true, 'stop: true não agenda');
});

test('RM131-PENDENTE tarefa: tarefa em segundo plano sem aviso de término, ou mensagem na fila, mantém a espera', () => {
  const abertas: [string, Linha][] = [
    ['Bash', { stdout: '', backgroundTaskId: 'tarefa1' }],
    ['Agent', { isAsync: true, status: 'async_launched', agentId: 'tarefa1' }],
    ['SendMessage', { success: true, resumedAgentId: 'tarefa1' }],
    ['Monitor', { taskId: 'tarefa1', timeoutMs: 60000, persistent: false }],
  ];
  for (const [nome, resultado] of abertas) {
    const abrir = [prompt(1), uso(5, 'toolu_1', nome), retorno(6, 'toolu_1', resultado)];
    assert.equal(concluiOciosa([...abrir, ...fim(20)]), false, `${nome} sem aviso`);
    assert.equal(concluiOciosa([...abrir, ...avisado(10, 'tarefa1'), ...fim(20)]), false, `${nome} com evento, sem término`);
    assert.equal(concluiOciosa([...abrir, ...avisado(10, 'outra', 'completed'), ...fim(20)]), false, `${nome} com o término de outra tarefa`);
    for (const status of ['completed', 'failed', 'killed'])
      assert.equal(concluiOciosa([...abrir, ...avisado(10, 'tarefa1', status), ...fim(20)]), true, `${nome} ${status}`);
    // O runtime não manda aviso com `<status>` da tarefa que o TaskStop encerrou.
    const parar = (erro: boolean) => [uso(10, 'toolu_2', 'TaskStop', { task_id: 'tarefa1' }),
      retorno(11, 'toolu_2', { message: 'ok', task_id: 'tarefa1', task_type: 'local_bash' }, erro)];
    assert.equal(concluiOciosa([...abrir, ...parar(false), ...fim(20)]), true, `${nome} encerrada por TaskStop`);
    assert.equal(concluiOciosa([...abrir, ...parar(true), ...fim(20)]), false, `${nome} com TaskStop recusado`);
  }
  const filas: [string, Linha[], boolean][] = [
    ['prompt na fila', [fila(15, 'enqueue')], false],
    ['prompt absorvido pelo turno', [fila(15, 'enqueue'), fila(16, 'remove', 'texto do prompt')], true],
    ['prompt que virou turno', [fila(15, 'enqueue'), fila(16, 'dequeue')], true],
    ['término na fila, que ainda abre turno', [fila(15, 'enqueue', aviso('tarefa1', 'completed'))], false],
    ['aviso de mod, sem task-id', [fila(15, 'enqueue', '<task-notification>\naviso de mod\n</task-notification>')], true],
  ];
  for (const [nome, linhas, esperado] of filas) assert.equal(concluiOciosa([prompt(1), ...linhas, ...fim(20)]), esperado, nome);
});

test('RM131-PENDENTE pergunta: pergunta na tela, permissão sem resposta ou AskUserQuestion aberta mantém a espera', () => {
  const encerrado = [prompt(1), ...fim(20)];
  assert.equal(concluiOciosa(encerrado, undefined, COM_PERGUNTA), false, 'pergunta na tela');
  assert.equal(concluiOciosa(encerrado, (f) => f.permissao(15)), false, 'permissão sem resposta');
  assert.equal(concluiOciosa(encerrado, (f) => { f.permissao(15); f.destravar(16); }), true, 'permissão respondida');
  const pergunta = [prompt(1), uso(5, 'toolu_1', 'AskUserQuestion')];
  assert.equal(concluiOciosa(pergunta), false, 'AskUserQuestion aberta');
  assert.equal(concluiOciosa([...pergunta, retorno(6, 'toolu_1', {}), ...fim(20)]), true, 'AskUserQuestion respondida');
});

test('RM131-PENDENTE turno: turno aberto, interrompido ou retomado mantém a espera', () => {
  const encerrado = [prompt(1), ...fim(20)];
  assert.equal(concluiOciosa(encerrado), true, 'encerrado');
  const abertos: [string, Linha[]][] = [
    ['prompt depois do fim', [...encerrado, prompt(25)]],
    ['end_turn sem turn_duration', [prompt(1), resposta(19)]],
    ['interrompido no meio da ferramenta', [prompt(1), uso(15, 'toolu_1', 'Bash'), duracao(20)]],
    ['outro stop_reason', [prompt(1), resposta(19, 'max_tokens'), duracao(20)]],
    ['fim anterior ao despacho', [prompt(-20), ...fim(-10)]],
  ];
  for (const [nome, linhas] of abertos) assert.equal(concluiOciosa(linhas), false, nome);
  assert.equal(concluiOciosa(encerrado, (f) => f.ferramenta(25, DO_MODELO)), false, 'chamada do modelo depois do fim');
  assert.equal(concluiOciosa(encerrado, (f) => f.ferramenta(15, DO_MODELO)), true, 'chamada do modelo antes do fim');
  assert.equal(concluiOciosa(encerrado, (f) => f.ferramenta(25, DE_MOD)), true, 'chamada de mod depois do fim');
  // Subagente grava linhas próprias; elas não abrem o turno do agente principal.
  assert.equal(concluiOciosa([...encerrado, { ...prompt(25), isSidechain: true }]), true, 'linha de subagente');
  // A atividade que chega entre a leitura e a gravação adia a decisão.
  const f = fixture();
  try {
    f.transcrever(...encerrado);
    f.observar(1000, ociosa);
    const chegou: Tela = () => { f.ferramenta(1290, DO_MODELO); return SEM_PERGUNTA(); };
    assert.equal(f.observar(1000 + OCIOSA, ociosa, chegou).concluido, false);
    assert.equal(f.resultados().length, 0);
  } finally { f.limpar(); }
});
