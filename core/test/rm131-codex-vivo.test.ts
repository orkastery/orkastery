/** RM-131: a condução reconhece a fonte e a vida da sessão Codex. Controller do produto, runtime simulado. */
import { strict as assert } from 'node:assert';
import { test, mock } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commitar, projetoTemporario } from './apoio';
import { controllerSimulado, esperarCondicao } from './controller-simulado';
import { novaThread, gravarThread, dirThread, lerThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { rodarFase } from '../src/phase';
import { LIMITE_MORTE_MS, reconciliarSessaoSemWatcher } from '../src/session-watcher';
import { encerrarController, EstadoController, lerEstadoController, processoTerminou } from '../src/adapters/codex-controller';
import { estadoProcesso, IdentidadeProcesso } from '../src/adapters/codex-runner';
import { conducaoDaThread } from '../src/conducao';
import { executarRetry, planejarRetry } from '../src/retry';
import { EventoLedger } from '../src/types';

const PROMPT = 'FINALIZAR-SIMULADO: fatia governada do teste';
/** Os textos de recusa do sensor, escritos aqui por extenso: a causa que o ledger mostra não pode mudar sem o teste saber. */
const RECUSA_DA_PASTA = 'diretório do rollout do controller com permissão alheia';
const RECUSA_DO_ARQUIVO = 'rollout do controller com permissão de escrita alheia';
const PASTA_DO_DIA = path.join('sessions', '2026', '12', '22');

/**
 * O runtime simulado grava o rollout na pasta do dia, com os modos pedidos, como o Codex iniciado com outro umask. A troca é
 * no texto do runtime falso deste teste; o trecho que ela procura precisa existir, senão o caso reprova.
 */
function rolloutNaPastaDoDia(home: string, bin: string, modos: { pasta: number; arquivo: number }): void {
  const trocar = (texto: string, de: string, para: string): string => {
    assert.equal(texto.split(de).length, 2, `runtime simulado sem o trecho ${de}`);
    return texto.split(de).join(para);
  };
  let texto = fs.readFileSync(bin, 'utf8');
  texto = trocar(texto, "process.env.CODEX_HOME+'/rollout.jsonl'",
    `process.env.CODEX_HOME+${JSON.stringify(`/${PASTA_DO_DIA}/rollout-`)}+sid+'.jsonl'`);
  texto = trocar(texto, "if(cenario==='stop-codex')fs.mkdirSync(process.env.CODEX_HOME+'/sessions',{recursive:true});",
    `{const pasta=require('path').dirname(roll);fs.mkdirSync(pasta,{recursive:true});fs.chmodSync(pasta,${modos.pasta});` +
    `fs.writeFileSync(roll,'');fs.chmodSync(roll,${modos.arquivo});}`);
  fs.writeFileSync(bin, texto);
  assert.equal(fs.statSync(home).mode & 0o777, 0o700, 'o CODEX_HOME do teste precisa ser privado');
}

/** O turno só termina com a evidência da sessão no ledger: nenhum caso depende da velocidade da máquina. */
const COM_EVIDENCIA: Parameters<typeof controllerSimulado>[1] = { esperarEvidencia: { limiteMs: 60_000 } };

function cenario(nome: string, modos: { pasta: number; arquivo: number }, simulado = COM_EVIDENCIA) {
  const p = projetoTemporario('rm131-' + nome);
  const f = controllerSimulado(p.dir, simulado);
  rolloutNaPastaDoDia(f.runtimeHome, path.join(p.dir, 'fake-bin', 'codex'), modos);
  const t = novaThread(p.carregado, { nome: 'codex vivo', modo: 'auto' }).thread;
  t.faseAtual = 'GO'; gravarThread(p.dir, t);
  const dir = dirThread(p.dir, t.id);
  const eventos = (): EventoLedger[] => lerLedger(dir);
  const trabalhar = (sessionId: string): void => { registrar(dir, t.id, 'claim_added', { claim: 'fixture-work', fase: 'GO',
    sessionId, fonte: 'ork sessions event', arquivo: 'fixture', alegacao: 'trabalho sintetico' }); };
  return {
    p, f, t, eventos,
    dosErros: () => eventos().filter(e => e.tipo === 'session_watcher_error'),
    despachar: () => {
      const r = rodarFase(p.carregado, t.id, { fase: 'GO', runtime: 'codex', model: 'modelo-SIMULADO', prompt: PROMPT });
      assert.ok(r.sessionId, 'despacho sem sessão');
      const rollout = path.join(f.runtimeHome, PASTA_DO_DIA, `rollout-${r.sessionId}.jsonl`);
      assert.equal(fs.statSync(path.dirname(rollout)).mode & 0o777, modos.pasta, 'modo da pasta do rollout');
      assert.equal(fs.statSync(rollout).mode & 0o777, modos.arquivo, 'modo do rollout');
      return r.sessionId!;
    },
    trabalhar,
    limpar: () => {
      const sessao = lerThread(p.dir, t.id).sessoes.at(-1), controlador = sessao?.controlador;
      if (sessao && controlador) {
        // Com a evidência, o turno simulado termina sozinho, e o encerramento não espera o prazo.
        trabalhar(sessao.sessionId);
        const launch = JSON.parse(fs.readFileSync(path.join(controlador, 'launch.json'), 'utf8'));
        try { encerrarController(controlador, launch.vinculo, launch.instancia, 8000); } catch { /* já terminal */ }
      }
      f.restaurar(); p.limpar();
    },
  };
}

/** Recusa no despacho: um erro da fonte, nenhum sensor e nenhum observador. */
function conferirRecusa(c: ReturnType<typeof cenario>, sessionId: string): EventoLedger {
  const tipos = c.eventos().map(e => e.tipo);
  assert.equal(tipos.includes('session_sensor_registered'), false, 'a fonte recusada não registra sensor');
  assert.equal(tipos.includes('session_watcher_started'), false, 'a fonte recusada não inicia observador');
  const erros = c.dosErros();
  assert.equal(erros.length, 1);
  assert.equal(erros[0].sessionId, sessionId);
  assert.equal(erros[0].origem, 'phase.dispatch');
  assert.equal(erros[0].motivo, 'runtime.unavailable');
  return erros[0];
}

test('RM131-FONTE privada: pasta do dia 0775 e rollout 0664 dentro de CODEX_HOME 0700 são aceitos', () => {
  const c = cenario('privada', { pasta: 0o775, arquivo: 0o664 });
  try {
    const sessionId = c.despachar();
    const registro = c.eventos().find(e => e.tipo === 'session_sensor_registered');
    assert.ok(registro, 'registro de sensor ausente: ' + JSON.stringify(c.dosErros().map(e => e.erro)));
    assert.equal(registro.sessionId, sessionId);
    assert.ok(c.eventos().some(e => e.tipo === 'session_watcher_started' && e.sessionId === sessionId), 'observador ausente');
    c.trabalhar(sessionId);
    esperarCondicao(() => c.eventos().some(e => e.tipo === 'phase_result'), 40000);
    const resultados = c.eventos().filter(e => e.tipo === 'phase_result');
    assert.equal(resultados.length, 1);
    assert.equal(resultados[0].sessionId, sessionId);
    assert.equal(resultados[0].classificacao, 'fase_concluida');
    assert.deepEqual(c.dosErros(), []);
  } finally { c.limpar(); }
});

test('RM131-FONTE exposta: a mesma escrita de grupo sem pasta privada acima é recusada', () => {
  const c = cenario('exposta', { pasta: 0o775, arquivo: 0o664 });
  // As pastas acima do rollout respondem 0755: o diretório temporário do teste é privado e não pode decidir o caso.
  const fsReal = require('node:fs') as typeof fs;
  const original = fsReal.lstatSync;
  const acima = new Set<string>();
  for (let atual = path.dirname(path.join(c.f.runtimeHome, PASTA_DO_DIA)); ; atual = path.dirname(atual)) {
    acima.add(atual);
    if (atual === path.dirname(atual)) break;
  }
  const lstat = mock.method(fsReal, 'lstatSync', (alvo: fs.PathLike, ...resto: unknown[]) => {
    const st = (original as (...args: unknown[]) => fs.Stats)(alvo, ...resto);
    if (st && acima.has(String(alvo)) && st.isDirectory()) st.mode = (st.mode & ~0o777) | 0o755;
    return st;
  });
  try {
    const erro = conferirRecusa(c, c.despachar());
    assert.ok(lstat.mock.callCount() > 0);
    // A base também recusa este caso, com o texto genérico: a causa é conferida em `motivo`.
    assert.ok(typeof erro.erro === 'string' && erro.erro);
  } finally { lstat.mock.restore(); c.limpar(); }
});

/** Escrita de outros: na pasta do rollout e, com a pasta fechada, no arquivo. */
const ABERTAS = [[{ pasta: 0o777, arquivo: 0o664 }, RECUSA_DA_PASTA], [{ pasta: 0o755, arquivo: 0o666 }, RECUSA_DO_ARQUIVO]] as const;

test('RM131-FONTE aberta: escrita para todos na pasta ou no arquivo é recusada, mesmo dentro de CODEX_HOME 0700', () => {
  for (const [modos] of ABERTAS) {
    const c = cenario('aberta', modos);
    try { conferirRecusa(c, c.despachar()); } finally { c.limpar(); }
  }
});

test('RM131-FONTE motivo: o erro diz a causa e a correção, sem caminho, e a batida grava a mesma causa', () => {
  for (const [modos, causa] of ABERTAS) {
    const c = cenario('motivo', modos);
    try {
      const sessionId = c.despachar();
      const erro = conferirRecusa(c, sessionId);
      assert.equal(erro.erro, causa);
      assert.match(String(erro.correcao), /chmod go-w/);
      assert.match(String(erro.correcao), /CODEX_HOME em 0700/);
      // No GO, o erro guarda o HEAD do despacho: sem sensor registrado, é ele que sustenta a prova por commit.
      assert.match(String(erro.head), /^[a-f0-9]{40}$/);
      assert.equal(reconciliarSessaoSemWatcher(c.p.carregado, c.t.id).estado, 'acompanhada');
      const daBatida = c.dosErros().at(-1)!;
      assert.equal(c.dosErros().length, 2);
      assert.equal(daBatida.origem, 'sessions.watch');
      assert.equal(daBatida.erro, causa);
      assert.equal(daBatida.transitorio, false);
      for (const e of [erro, daBatida]) for (const texto of [e.erro, e.correcao ?? '', e.categoria ?? ''])
        assert.doesNotMatch(String(texto), /(?:^|[\s'"`(])\/[^\s]/, 'caminho absoluto no diagnóstico');
    } finally { c.limpar(); }
  }
});

const ENTRADA_DA_BATIDA = path.resolve(__dirname, '../../dist/pulse-delivery.js');

/** Arquivos e pastas com o modo de cada um, sem seguir link. */
function modosAbaixoDe(dir: string): Map<string, number> {
  const modos = new Map<string, number>();
  for (const nome of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const alvo = path.join(dir, nome), st = fs.lstatSync(alvo, { throwIfNoEntry: false });
    if (st?.isFile() || st?.isDirectory()) modos.set(alvo, st.mode & 0o777);
  }
  return modos;
}

/**
 * Uma batida como a do cron: `pulse-delivery.js` em processo próprio, com o umask do pai pedido. O `claude` falso anota o
 * umask que recebeu e o pid de quem o chamou. O CLI endurece o próprio umask, então só conta a chamada feita pela batida.
 */
function baterComUmask(nome: string, doPai: string) {
  const p = projetoTemporario('rm131-umask-' + nome);
  try {
    novaThread(p.carregado, { nome: 'umask', modo: 'auto' });
    const bin = path.join(p.dir, 'bin-falso'), anotado = path.join(p.dir, 'umask-do-runtime.txt');
    const casas = Object.fromEntries(['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'ORKASTERY_HOME', 'ORK_USUARIO_DIR']
      .map((v) => [v, path.join(p.dir, 'casas', v)]));
    for (const dir of [bin, ...Object.values(casas)]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "$PPID $(umask)" >> '${anotado}'\n` +
      'if [ "$1" = agents ]; then echo "[]"; exit 0; fi\nexit 1\n', { mode: 0o755 });
    const antes = modosAbaixoDe(p.dir);
    const r = spawnSync('/bin/sh', ['-c', `umask ${doPai}; exec "$0" "$@"`, process.execPath, ENTRADA_DA_BATIDA, p.dir], {
      cwd: p.dir, encoding: 'utf8', timeout: 120_000,
      env: { ...casas, LANG: 'C.UTF-8', PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        ORK_FABRICA_PUBLICAR: '0', ORK_REDE_PUBLICAR: '0', ORK_REDE_LER: '0' } });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const daBatida = fs.readFileSync(anotado, 'utf8').trim().split('\n').map((l) => l.split(' '))
      .filter(([pai]) => Number(pai) === r.pid).map(([, umask]) => Number.parseInt(umask, 8));
    const novos = [...modosAbaixoDe(p.dir)].filter(([alvo]) => !antes.has(alvo) && alvo !== anotado);
    return { daBatida, novos: novos.map(([alvo, modo]) => ({ alvo: path.relative(p.dir, alvo), modo })) };
  } finally { p.limpar(); }
}

/** O runtime chamado pela batida recebeu só `umask`, e nenhum arquivo ou pasta que ela criou tem os bits negados. */
function conferirUmask(r: ReturnType<typeof baterComUmask>, umask: number): void {
  assert.ok(r.daBatida.length > 0, 'a batida não consultou o runtime falso');
  assert.deepEqual([...new Set(r.daBatida)], [umask]);
  assert.ok(r.novos.some((n) => n.alvo === path.join('.orkastery', 'monitor', 'hitl.log')), 'a batida não gravou o registro dela');
  assert.deepEqual(r.novos.filter((n) => (n.modo & umask) !== 0), []);
}

test('RM131-UMASK batida: com o processo pai em 0002, o runtime e os arquivos da batida nascem em 0022', () => {
  conferirUmask(baterComUmask('batida', '0002'), 0o022);
});

test('RM131-UMASK restrito: com o processo pai em 0077, a batida continua em 0077', () => {
  conferirUmask(baterComUmask('restrito', '0077'), 0o077);
});

/** Fonte recusada no despacho: a sessão roda sem sensor e sem observador, e só o controller diz o que houve com ela. */
const FONTE_RECUSADA = { pasta: 0o777, arquivo: 0o664 };
type Cenario = ReturnType<typeof cenario>;
const estadoDo = (c: Cenario): EstadoController => lerEstadoController(lerThread(c.p.dir, c.t.id).sessoes.at(-1)!.controlador!);
const bater = (c: Cenario, depoisMs = 0) => reconciliarSessaoSemWatcher(c.p.carregado, c.t.id, Date.now() + depoisMs);
const contar = (c: Cenario, ...tipos: string[]): number => c.eventos().filter(e => tipos.includes(e.tipo)).length;
const DEPOIS_DO_LIMITE = LIMITE_MORTE_MS + 60_000;

function esperarFechamento(c: Cenario, codigo: number): void {
  esperarCondicao(() => estadoDo(c).processoEncerrado !== undefined, 20_000);
  assert.equal(estadoDo(c).terminal?.status, 'completed');
  assert.equal(estadoDo(c).processoEncerrado?.code, codigo);
}

/** Os três eventos que a versão anterior gravava para a sessão sem observador depois do limite. */
function morteDaVersaoAnterior(c: Cenario, sessionId: string): void {
  const dados = { fase: 'GO', sessionId, despachoEm: lerThread(c.p.dir, c.t.id).sessoes.at(-1)!.despachadaEm, runtime: 'codex',
    classificacao: 'gate_blocked', motivo: 'runtime.unavailable', gate: 'phase.dispatch', origem: 'conducao.batida' };
  for (const tipo of ['sessao_morta', 'gate_blocked', 'phase_result']) registrar(dirThread(c.p.dir, c.t.id), c.t.id, tipo, dados);
}

/** O resultado único da sessão, que o controller provou e o rollout não. */
function resultadoUnico(c: Cenario, sessionId: string, origem = 'conducao.batida'): EventoLedger {
  const resultados = c.eventos().filter(e => e.tipo === 'phase_result');
  assert.equal(resultados.length, 1);
  assert.equal(resultados[0].sessionId, sessionId);
  assert.equal(resultados[0].origem, origem);
  assert.equal(resultados[0].conclusaoNativa, false);
  return resultados[0];
}

test('RM131-VIDA viva: com o processo vivo, a batida não grava morte nem resultado, e o retry não é automático', () => {
  const c = cenario('viva', FONTE_RECUSADA);
  try {
    const sessionId = c.despachar();
    for (const depoisMs of [0, DEPOIS_DO_LIMITE]) {
      assert.equal(bater(c, depoisMs).estado, 'acompanhada');
      assert.equal(contar(c, 'sessao_morta', 'gate_blocked', 'phase_result'), 0);
      assert.equal(planejarRetry(c.p.carregado, c.t.id).automatica, false);
      assert.equal(conducaoDaThread(c.p.dir, c.t.id)?.sessao, sessionId, 'a reserva continua com a sessão');
    }
    morteDaVersaoAnterior(c, sessionId);
    const plano = planejarRetry(c.p.carregado, c.t.id);
    assert.equal(plano.motivo, 'runtime.unavailable');
    assert.equal(plano.automatica, false);
    assert.ok(plano.razao.includes(`ork sessions stop ${sessionId.slice(0, 8)}`), plano.razao);
    assert.equal(estadoDo(c).processoEncerrado, undefined, 'o turno precisa continuar aberto até aqui');
  } finally { c.limpar(); }

  // Com a fonte aceita e o observador morto, o silêncio do rollout também não encerra a sessão viva.
  const legivel = cenario('viva-legivel', { pasta: 0o755, arquivo: 0o644 });
  try {
    legivel.despachar();
    const identidade = legivel.eventos().find(e => e.tipo === 'session_watcher_started')!.identidade as IdentidadeProcesso;
    process.kill(identidade.pid, 'SIGKILL');
    esperarCondicao(() => estadoProcesso(identidade) === 'ausente');
    assert.equal(bater(legivel, DEPOIS_DO_LIMITE).estado, 'acompanhada');
    assert.equal(contar(legivel, 'sessao_morta', 'gate_blocked', 'phase_result'), 0);
    assert.equal(estadoDo(legivel).processoEncerrado, undefined, 'o turno precisa continuar aberto até aqui');
  } finally { legivel.limpar(); }
});

test('RM131-VIDA morta: sem processo e sem terminal, a morte sai depois do limite e o retry é automático', () => {
  const c = cenario('morta', FONTE_RECUSADA);
  try {
    c.despachar();
    const { processoController, processoRuntime } = estadoDo(c);
    // O controller sai primeiro: ele não chega a registrar o fechamento do runtime.
    for (const processo of [processoController!, processoRuntime!]) {
      try { process.kill(processo.pid, 'SIGKILL'); } catch { /* o runtime sai sozinho sem o controller */ }
      esperarCondicao(() => processoTerminou(processo));
    }
    assert.deepEqual([estadoDo(c).terminal, estadoDo(c).processoEncerrado], [undefined, undefined]);
    assert.equal(bater(c).estado, 'acompanhada');
    assert.equal(contar(c, 'sessao_morta', 'phase_result'), 0, 'antes do limite não há morte');
    assert.equal(bater(c, DEPOIS_DO_LIMITE).estado, 'parada');
    assert.equal(contar(c, 'sessao_morta'), 1);
    assert.equal(c.eventos().find(e => e.tipo === 'phase_result')?.motivo, 'runtime.unavailable');
    assert.equal(planejarRetry(c.p.carregado, c.t.id).automatica, true);
  } finally { c.limpar(); }
});

test('RM131-VIDA concluida: turno completed com saída 0 e um commit conclui a fase, sem retry', () => {
  const c = cenario('concluida', FONTE_RECUSADA, {});
  try {
    const sessionId = c.despachar();
    esperarFechamento(c, 0);
    commitar(c.p.dir, 'produto.txt', 'fatia\n', 'commit da sessão pelo shell');
    assert.equal(bater(c).estado, 'concluida');
    const resultado = resultadoUnico(c, sessionId);
    assert.deepEqual([resultado.classificacao, resultado.motivo, resultado.ok], ['fase_concluida', null, true]);
    assert.equal(resultado.conclusaoNativaAusente, 'sem observador do rollout');
    const trabalho = resultado.trabalhoDaSessao as { fontes: Array<{ fonte: string }> };
    assert.deepEqual(trabalho.fontes.map(f => f.fonte), ['git_commit'], 'o commit é a única evidência');
    assert.equal(bater(c, DEPOIS_DO_LIMITE).estado, 'ignorada');
    assert.equal(contar(c, 'sessao_morta', 'gate_blocked'), 0);
    assert.equal(planejarRetry(c.p.carregado, c.t.id).acao, 'sem-retry');
    // A morte que a versão anterior gravou para esta mesma sessão também não a redespacha.
    morteDaVersaoAnterior(c, sessionId);
    const plano = planejarRetry(c.p.carregado, c.t.id);
    assert.deepEqual([plano.acao, plano.automatica], ['sem-retry', false]);
    assert.equal(executarRetry(c.p.carregado, c.t.id).executada, false);
    assert.equal(contar(c, 'phase_dispatch'), 1);
    assert.notEqual(c.despachar(), sessionId, 'o próximo despacho é aceito');
  } finally { c.limpar(); }
});

test('RM131-VIDA proximo: sem batida e sem observador, o próximo despacho grava uma vez o fim da fase terminada e segue', () => {
  const c = cenario('proximo', FONTE_RECUSADA, {});
  try {
    const sessionId = c.despachar();
    esperarFechamento(c, 0);
    commitar(c.p.dir, 'produto.txt', 'fatia\n', 'commit da sessão pelo shell');
    assert.equal(contar(c, 'phase_result', 'session_watcher_started'), 0);
    const seguinte = c.despachar();
    assert.notEqual(seguinte, sessionId);
    const resultado = resultadoUnico(c, sessionId, 'sessions.watch');
    assert.deepEqual([resultado.classificacao, resultado.motivo, resultado.ok], ['fase_concluida', null, true]);
    const eventos = c.eventos();
    const novo = eventos.findIndex(e => e.tipo === 'phase_dispatch' && e.sessionId === seguinte);
    assert.ok(eventos.indexOf(eventos.find(e => e.tipo === 'phase_result')!) < novo, 'o fim entra antes do novo despacho');
    const liberada = eventos.filter(e => e.tipo === 'conducao_liberada' || e.tipo === 'conducao_orfa_liberada');
    assert.deepEqual(liberada.map(e => e.motivo), ['sessao-encerrada']);
    assert.match(String(liberada[0].prova), /^ledger: phase_result/);
    assert.equal(contar(c, 'sessao_morta', 'gate_blocked', 'conducao_assumida'), 0);
    assert.equal(conducaoDaThread(c.p.dir, c.t.id)?.sessao, seguinte, 'a reserva é da sessão nova');
  } finally { c.limpar(); }
});

test('RM131-VIDA falha: turno completed com saída 23 não conclui a fase, mesmo com trabalho gravado', () => {
  const c = cenario('falha', FONTE_RECUSADA, { ...COM_EVIDENCIA, cenario: 'exit-nao-zero' });
  try {
    const sessionId = c.despachar();
    c.trabalhar(sessionId);
    esperarFechamento(c, 23);
    assert.equal(bater(c).estado, 'acompanhada');
    assert.equal(contar(c, 'phase_result'), 0);
    assert.equal(bater(c, DEPOIS_DO_LIMITE).estado, 'parada');
    const resultado = resultadoUnico(c, sessionId);
    assert.deepEqual([resultado.classificacao, resultado.motivo], ['gate_blocked', 'runtime.unavailable']);
  } finally { c.limpar(); }
});

test('RM131-VIDA semtrabalho: turno completed sem trabalho vinculado não conclui nem repete a fase', () => {
  for (const pedido of [false, true]) {
    const c = cenario('semtrabalho', FONTE_RECUSADA, {});
    try {
      const sessionId = c.despachar();
      esperarFechamento(c, 0);
      // O pedido tipado da própria sessão à condução vence a leitura do controller.
      if (pedido) registrar(dirThread(c.p.dir, c.t.id), c.t.id, 'gate_blocked', { fase: 'GO', sessionId,
        despachoEm: lerThread(c.p.dir, c.t.id).sessoes.at(-1)!.despachadaEm, origem: 'mcp.request_conduction',
        motivo: 'conducao.acao-necessaria', comando: `ork verify ${c.t.id}`, despacho: 'despacho-simulado', detalhe: 'verify' });
      assert.equal(bater(c).estado, 'parada');
      const resultado = resultadoUnico(c, sessionId), motivo = pedido ? 'conducao.acao-necessaria' : 'phase.no-work-evidence';
      assert.deepEqual([resultado.classificacao, resultado.motivo, resultado.ok], ['gate_blocked', motivo, false]);
      if (!pedido) assert.equal(planejarRetry(c.p.carregado, c.t.id).automatica, false);
      assert.equal(contar(c, 'sessao_morta', 'fase_concluida'), 0);
    } finally { c.limpar(); }
  }
});
