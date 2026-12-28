/**
 * RM-131: a sessão que terminou a fase não segura o próximo despacho nem o retry. O GOAL sai pelo despacho do núcleo, com o
 * runtime simulado, e o próximo despacho é o de PLAN, sem `ork conducao assumir`. As linhas da transcrição têm a forma que o
 * Claude Code 2.1 grava, com texto, ids e conta inventados.
 */
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assumirConducao, conducaoDaThread, registrarConducaoDaSessao, tomarConducao } from '../src/conducao';
import { lerLedger, registrar } from '../src/ledger';
import { rodarFase } from '../src/phase';
import { ingerirEvento } from '../src/session-events';
import { dirThread, lerThread, novaThread } from '../src/thread';
import { sessaoVivaNaThread } from '../src/vida-da-thread';
import { dirTemporario, projetoTemporario, runtimeFalso, runtimePorConta } from './apoio';

const SID_NOVA = '99999999-2222-3333-4444-555555555555';
const DE_MOD = { tool_use_id: 'toolu_plugin_0c0e000000000000' };
const DO_MODELO = { tool_use_id: 'toolu_01AbCdEfGhIjKlMnOpQrStUv' };
const SEM_PENDENCIA = { backgroundTasks: 0, sessionCrons: 0 };
type Linha = Record<string, unknown>;

/** O GOAL despachado pelo núcleo, com o goal.md gravado pela sessão. A sessão fica `working/idle`, aberta no prompt. */
function fixture(nome: string) {
  const p = projetoTemporario('rm131-reserva-' + nome), runtime = runtimeFalso('rm131-reserva-' + nome);
  const conta = dirTemporario('rm131-conta-' + nome), contaAnterior = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = conta;
  const id = novaThread(p.carregado, { nome: 'reserva ' + nome, modo: 'auto' }).thread.id;
  const dir = dirThread(p.dir, id), SID = runtime.sessionId;
  runtime.estadoDaSessao('working'); runtime.statusDaSessao('idle'); runtime.telaDaSessao('O objetivo foi gravado.');
  const goal = rodarFase(p.carregado, id, { fase: 'GOAL', prompt: 'defina o objetivo', canal: 'cli' });
  assert.equal(goal.sessionId, SID, goal.erro);
  // Cada passo tem o seu instante, sempre depois do anterior e do despacho.
  let ultimo = Math.max(Date.now(), Date.parse(String(lerThread(p.dir, id).sessoes[0].despachadaEm)));
  const instante = () => { ultimo = Math.max(ultimo + 1, Date.now()); return new Date(ultimo).toISOString(); };
  const em = instante(), arquivo = path.join(dir, 'docs', 'goal.md');
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, '# objetivo\n');
  fs.utimesSync(arquivo, new Date(em), new Date(em));
  registrar(dir, id, 'phase_artifact_written', { ts: em, fase: 'GOAL', sessionId: SID, fonte: 'ork sessions event',
    arquivo: 'docs/goal.md', sha256: 'a'.repeat(64) });
  const cwd = lerLedger(dir).find((e) => e.tipo === 'phase_dispatch')!.cwd as string;
  const transcricao = path.join(conta, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'), `${SID}.jsonl`);
  const transcrever = (...linhas: Linha[]) => {
    fs.mkdirSync(path.dirname(transcricao), { recursive: true });
    fs.appendFileSync(transcricao, linhas.map((l) => JSON.stringify({ isSidechain: false, sessionId: SID, timestamp: instante(), ...l }) + '\n').join(''));
  };
  const resposta = (stop: string, content: Linha[]): Linha => ({ type: 'assistant', message: { role: 'assistant', stop_reason: stop, content } });
  const evento = (tipo: string, extra: Record<string, unknown>) => {
    const observedAt = instante();
    const r = ingerirEvento(p.dir, SID, tipo, JSON.stringify({ observedAt, eventId: `${tipo}-${observedAt}`, ...extra }), Date.parse(observedAt));
    assert.ok('gravado' in r && r.gravado, `${tipo} não entrou no ledger`);
  };
  const eventos = () => lerLedger(dir);
  const proximo = () => rodarFase(p.carregado, id, { fase: 'PLAN', prompt: 'escreva o plano', canal: 'cli' });
  return {
    p, id, SID, runtime, transcricao, eventos, transcrever,
    prompt: (texto = 'Siga a fase.') => transcrever({ type: 'user', message: { role: 'user', content: texto } }),
    encerrarTurno: () => transcrever(resposta('end_turn', [{ type: 'text', text: 'Objetivo gravado.' }]),
      { type: 'system', subtype: 'turn_duration', durationMs: 1000 }),
    usar: (name: string, input: Linha = {}) => transcrever(resposta('tool_use', [{ type: 'tool_use', id: 'toolu_01', name, input }]),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'ok' }] } }),
    stop: (contagens: Record<string, unknown> = SEM_PENDENCIA) => evento('stop', contagens),
    ferramenta: (chamada: Record<string, unknown>) => evento('heartbeat', chamada),
    /** O próximo despacho é recusado, a reserva continua com a sessão e nenhum resultado é gravado. */
    recusado: (caso: string) => {
      const r = proximo();
      assert.deepEqual([r.bloqueado, r.motivo], [true, 'conducao.em-andamento'], caso);
      assert.equal(conducaoDaThread(p.dir, id)?.sessao, SID, `${caso}: a reserva continua com a sessão`);
      assert.equal(eventos().some((e) => e.tipo === 'phase_result'), false, `${caso}: nenhum resultado`);
      assert.equal(runtime.chamadas().length, 1, `${caso}: nada chegou ao runtime`);
    },
    /** O próximo despacho é aceito, com o resultado anterior gravado uma vez e antes dele. */
    aceito: (caso: string) => {
      runtime.proximaSessao(SID_NOVA);
      const r = proximo();
      assert.deepEqual([r.bloqueado, r.sessionId], [false, SID_NOVA], `${caso}: ${r.erro ?? ''}`);
      const lidos = eventos(), resultados = lidos.filter((e) => e.tipo === 'phase_result');
      assert.deepEqual(resultados.map((e) => [e.sessionId, e.fase, e.classificacao]), [[SID, 'GOAL', 'fase_concluida']], caso);
      const novo = lidos.findIndex((e) => e.tipo === 'phase_dispatch' && e.sessionId === SID_NOVA);
      assert.ok(lidos.indexOf(resultados[0]) < novo, `${caso}: o resultado entra antes do novo despacho`);
      const liberadas = lidos.filter((e) => e.tipo === 'conducao_liberada' || e.tipo === 'conducao_orfa_liberada');
      assert.deepEqual(liberadas.map((e) => e.motivo), ['sessao-encerrada'], caso);
      assert.match(String(liberadas[0].prova), /^ledger: phase_result/, caso);
      assert.equal(lidos.some((e) => e.tipo === 'conducao_assumida'), false, `${caso}: sem assumir`);
      assert.equal(conducaoDaThread(p.dir, id)?.sessao, SID_NOVA, `${caso}: a reserva é da sessão nova`);
      return resultados[0];
    },
    limpar: () => {
      if (contaAnterior === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = contaAnterior;
      runtime.restaurar(); p.limpar(); fs.rmSync(conta, { recursive: true, force: true });
    },
  };
}
type Fixture = ReturnType<typeof fixture>;
function comFixture(nome: string, executar: (f: Fixture) => void): void {
  const f = fixture(nome);
  try { executar(f); } finally { f.limpar(); }
}

test('RM131-RESERVA comstop: com o Stop limpo e o artefato, o próximo despacho grava o fim da fase e é aceito', () => {
  comFixture('comstop', (f) => {
    f.stop();
    // A chamada de mod depois do Stop não retoma o turno.
    f.ferramenta(DE_MOD);
    assert.ok(f.aceito('stop limpo').stop, 'o resultado vem do Stop');
  });
});

test('RM131-RESERVA semstop: sem o Stop, o fim de turno na transcrição basta para o próximo despacho', () => {
  comFixture('semstop', (f) => {
    f.prompt(); f.encerrarTurno();
    const resultado = f.aceito('fim de turno na transcrição');
    assert.equal(resultado.stop, null);
    assert.equal((resultado.fimDoTurno as { fonte: string }).fonte, 'transcricao');
  });
});

test('RM131-RESERVA trabalhando: sem prova do fim ou com o runtime ocupado, o despacho é recusado; ociosa, é aceito', () => {
  comFixture('trabalhando', (f) => {
    f.recusado('sem Stop e sem transcrição');
    f.prompt();
    f.recusado('turno aberto na transcrição');
    f.encerrarTurno(); f.stop(); f.prompt('Mais um ajuste.');
    f.recusado('prompt depois do Stop');
    f.encerrarTurno(); f.stop(); f.runtime.statusDaSessao('busy');
    f.recusado('runtime busy');
    f.runtime.statusDaSessao('idle');
    f.aceito('ociosa');
  });
});

test('RM131-RESERVA pendente: despertar ou tarefa pendente mantém a reserva; com o Stop limpo, o despacho é aceito', () => {
  comFixture('pendente', (f) => {
    f.prompt(); f.usar('CronCreate'); f.encerrarTurno();
    f.recusado('despertar na transcrição');
    f.stop({ backgroundTasks: 1, sessionCrons: 0 });
    f.recusado('tarefa no Stop');
    f.stop({ backgroundTasks: 0, sessionCrons: 1 });
    f.recusado('despertar no Stop');
    f.stop();
    f.aceito('Stop limpo');
  });
});

test('RM131-RESERVA leitura: com o turno aberto, cada tentativa lê o ledger uma vez e só o fim da transcrição', () => {
  comFixture('leitura', (f) => {
    for (let i = 0; i < 200; i++) f.prompt('x'.repeat(1000));
    const tamanho = fs.statSync(f.transcricao).size, ledger = path.join(dirThread(f.p.dir, f.id), 'ledger.jsonl');
    const fsReal = require('node:fs') as typeof fs, lerArquivo = fsReal.readFileSync, lerTrecho = fsReal.readSync;
    let doLedger = 0, trechos: number[] = [];
    const espias = [
      mock.method(fsReal, 'readFileSync', ((...args: Parameters<typeof fs.readFileSync>) => {
        if (String(args[0]) === ledger) doLedger++;
        assert.notEqual(String(args[0]), f.transcricao, 'a transcrição não é lida por inteiro');
        return lerArquivo(...args);
      }) as typeof fs.readFileSync),
      mock.method(fsReal, 'readSync', ((...args: Parameters<typeof fs.readSync>) => {
        const lidos = lerTrecho(...args); trechos.push(lidos); return lidos;
      }) as typeof fs.readSync),
    ];
    let todos: number[] = [];
    try {
      for (let vez = 1; vez <= 3; vez++) {
        doLedger = 0; trechos = [];
        // A transcrição muda entre uma tentativa e outra, como numa sessão que trabalha.
        fs.utimesSync(f.transcricao, new Date(), new Date(Date.now() + vez * 1000));
        const t = tomarConducao(f.p.dir, f.id, { canal: 'cli', operacao: 'phase.run', fase: 'PLAN', promptSha256: 'b'.repeat(64),
          prazoMs: 60_000, consultarSessao: () => ({ ok: true, estado: 'working', detalhe: 'estado working' }) });
        assert.equal(t.ok, false);
        assert.equal(doLedger, 1, `tentativa ${vez}: uma leitura do ledger`);
        todos = [...todos, ...trechos];
      }
    } finally { for (const espia of espias) espia.mock.restore(); }
    assert.ok(todos.length >= 3, 'cada tentativa lê o fim da transcrição');
    assert.ok(todos.every((n) => n < tamanho), `nenhuma leitura inteira: ${todos.join(', ')} de ${tamanho}`);
    f.encerrarTurno();
    f.aceito('turno encerrado');
  });
});

/** GO com a sessão viva na conta do perfil `conta-b`, que não é a do processo. O `stop` só a encerra com `parar` ligado. */
function comSessaoDoPerfil(nome: string, cadastrado: boolean, executar: (f: {
  chamadas: () => string[]; conta: string; parar: (ligado: boolean) => void;
  assumir: () => ReturnType<typeof assumirConducao>; dono: () => string | undefined; assumidas: () => Record<string, unknown>[];
}) => void): void {
  const p = projetoTemporario('rm131-assumir-' + nome), rt = runtimePorConta('rm131-assumir-' + nome);
  try {
    const id = novaThread(p.carregado, { nome: 'assumir ' + nome, modo: 'auto' }).thread.id, SID = SID_NOVA;
    // Fora do cadastro, a conta existe e a sessão vive nela, mas o ork não sabe qual é.
    const conta = cadastrado ? rt.conta(p.dir, 'conta-b') : path.join(p.dir, 'contas', 'conta-b');
    assert.equal(registrarConducaoDaSessao(p.dir, id, { canal: 'claude-code', operacao: 'phase.run', fase: 'GO',
      promptSha256: 'b'.repeat(64), prazoMs: 3600_000 }, { sessionId: SID, runtime: 'claude-bg', perfil: 'conta-b' }), true);
    for (const [arquivo, valor] of [['sessao', SID], ['conta', conta], ['cwd', p.dir]]) fs.writeFileSync(path.join(rt.dir, arquivo), valor);
    // O stub de apoio aceita o `stop` só na conta da sessão e não muda o estado dela; este muda, quando `parar` está ligado.
    const stub = path.join(rt.dir, 'claude');
    fs.renameSync(stub, path.join(rt.dir, 'claude-base'));
    fs.writeFileSync(stub, ['#!/bin/sh', '"$ORK_CONTA_STUB_DIR/claude-base" "$@" || exit $?',
      `if [ "$1" = stop ] && [ "$2" = "${SID}" ] && [ -f "$ORK_CONTA_STUB_DIR/parar" ]; then printf stopped > "$ORK_CONTA_STUB_DIR/state"; fi`,
      'exit 0', ''].join('\n'), { mode: 0o755 });
    executar({
      conta,
      chamadas: () => rt.envs().filter((l) => /^(agents|stop) /.test(l)),
      parar: (ligado) => { if (ligado) fs.writeFileSync(path.join(rt.dir, 'parar'), ''); else fs.rmSync(path.join(rt.dir, 'parar'), { force: true }); },
      assumir: () => assumirConducao(p.dir, id, { por: 'condutor-simulado', motivo: 'continuar a condução', canal: 'cli' }),
      dono: () => { const c = conducaoDaThread(p.dir, id); return c?.dono.tipo === 'sessao' ? c.dono.sessionId : c?.dono.tipo; },
      assumidas: () => lerLedger(dirThread(p.dir, id)).filter((e) => /^conducao_(assumida|liberada|orfa_liberada)$/.test(e.tipo)),
    });
  } finally { rt.restaurar(); p.limpar(); }
}

test('RM131-ASSUMIR perfil: assumir consulta, para e confere a sessão na conta do perfil dela', () => {
  comSessaoDoPerfil('perfil', true, (f) => {
    f.parar(true);
    const r = f.assumir();
    assert.equal(r.ok, true, r.detalhe);
    assert.deepEqual(f.chamadas(), [`agents ${f.conta}`, `stop ${f.conta}`, `agents ${f.conta}`]);
    assert.equal(f.dono(), 'reserva', 'a vez é de quem assumiu');
    const assumida = f.assumidas().at(-1)!;
    assert.deepEqual([assumida.tipo, assumida.prova], ['conducao_assumida', 'runtime: working -> stopped']);
  });
});

test('RM131-ASSUMIR viva: sem parada confirmada ou com o perfil fora do cadastro, a reserva continua com a sessão', () => {
  const recusado = (f: Parameters<Parameters<typeof comSessaoDoPerfil>[2]>[0], detalhe: RegExp) => {
    const r = f.assumir();
    assert.equal(r.ok, false, 'assumiu com a sessão viva');
    assert.match(r.detalhe, detalhe);
    assert.equal(f.dono(), SID_NOVA, 'a reserva continua com a sessão');
    assert.deepEqual(f.assumidas(), [], 'nada foi liberado nem assumido');
  };
  comSessaoDoPerfil('viva', true, (f) => {
    recusado(f, /nao confirma a sessao parada/);
    assert.deepEqual(f.chamadas(), [`agents ${f.conta}`, `stop ${f.conta}`, `agents ${f.conta}`]);
  });
  comSessaoDoPerfil('fora-do-cadastro', false, (f) => {
    f.parar(true);
    recusado(f, /nao consegui consultar a sessao/);
    assert.deepEqual(f.chamadas(), [], 'a conta do processo não é consultada');
  });
});

/** A resposta da consulta do retry, com a sessão vista por duas contas. O ledger é lido no máximo uma vez. */
function vivaPara(f: Fixture, state: string, status: string): string | null {
  const vista = { sessionId: f.SID, state, status, pid: process.pid, cwd: f.p.dir, runtime: 'claude-bg' as const, fantasma: false, viva: true };
  const consulta = () => ({ contas: [], fontes: [{ origem: 'claude agents --json (conta do processo)', ok: true, detalhe: '' }],
    sessoes: [{ ...vista, perfil: null }, { ...vista, perfil: 'simulado' }] });
  const ledger = path.join(dirThread(f.p.dir, f.id), 'ledger.jsonl'), thread = lerThread(f.p.dir, f.id);
  const fsReal = require('node:fs') as typeof fs, lerArquivo = fsReal.readFileSync;
  let leituras = 0;
  const espia = mock.method(fsReal, 'readFileSync', ((...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === ledger) leituras++;
    return lerArquivo(...args);
  }) as typeof fs.readFileSync);
  try {
    const r = sessaoVivaNaThread(f.p.dir, thread, [f.SID], consulta);
    assert.equal(r.respondeu, true);
    assert.ok(leituras <= 1, `o ledger foi lido ${leituras} vezes`);
    return r.sessionId;
  } finally { espia.mock.restore(); }
}
const concluir = (f: Fixture, extra: Record<string, unknown> = {}) => registrar(dirThread(f.p.dir, f.id), f.id, 'phase_result',
  { fase: 'GOAL', sessionId: f.SID, classificacao: 'fase_concluida', ok: true, ...extra });

test('RM131-RETRY terminada: a sessão ociosa com o resultado da fase não impede o retry, com ou sem chamada de mod depois', () => {
  comFixture('terminada', (f) => {
    concluir(f);
    assert.equal(vivaPara(f, 'working', 'idle'), null);
    f.ferramenta(DE_MOD);
    assert.equal(vivaPara(f, 'working', 'idle'), null, 'chamada de mod não é trabalho');
  });
});

test('RM131-RETRY ocupada: sem resultado, busy, blocked ou chamada do modelo depois dele, a sessão impede o retry', () => {
  comFixture('ocupada', (f) => {
    assert.equal(vivaPara(f, 'working', 'idle'), f.SID, 'sem resultado');
    concluir(f, { pedidoConducao: { executor: { tipo: 'nucleo' } } });
    assert.equal(vivaPara(f, 'working', 'idle'), f.SID, 'o resultado do executor de pedido não é o fim da sessão');
    concluir(f);
    assert.equal(vivaPara(f, 'working', 'busy'), f.SID, 'busy');
    assert.equal(vivaPara(f, 'blocked', 'idle'), f.SID, 'blocked');
    f.ferramenta(DO_MODELO);
    assert.equal(vivaPara(f, 'working', 'idle'), f.SID, 'chamada do modelo depois do resultado');
  });
});
