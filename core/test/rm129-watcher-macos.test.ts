import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as childProcess from 'node:child_process';
import { estadoProcesso, identidadeProcesso } from '../src/adapters/codex-runner';
import { abrirTemporarioSupervisionado } from '../src/temporarios';
import { dirTemporario } from './apoio';

/** Troca só a plataforma. O `/proc` do Linux continua legível durante a execução. */
function comPlataforma<T>(plataforma: NodeJS.Platform, executar: () => T): T {
  const descritor = Object.getOwnPropertyDescriptor(process, 'platform');
  assert.ok(descritor);
  Object.defineProperty(process, 'platform', { ...descritor, value: plataforma });
  try { return executar(); }
  finally { Object.defineProperty(process, 'platform', descritor); }
}

/** O `sysctl` do macOS não existe no Linux. Os módulos do núcleo leem `spawnSync` do mesmo objeto a cada chamada. */
function comSysctlSimulado<T>(executar: () => T): T {
  const modulo = require('node:child_process') as { spawnSync: unknown };
  const original = modulo.spawnSync as (...a: unknown[]) => unknown;
  modulo.spawnSync = (...a: unknown[]) => a[0] === '/usr/sbin/sysctl'
    ? { status: 0, stdout: '{ sec = 1766000000, usec = 1 } Wed Dec 17 19:33:20 2025\n', stderr: '' }
    : original(...a);
  try { return executar(); } finally { modulo.spawnSync = original; }
}

/**
 * O `darwin` simulado: `/proc` recusado, `sysctl` simulado e o `/bin/ps` real, com as chamadas anotadas em `chamadas`.
 * `sim.ps` troca a resposta do `ps` e `sim.boot` a do `sysctl` (`null` recusa). O watcher lançado carrega a mesma
 * simulação pelo arquivo de `ORK_RM129_SIMULACAO`, e `lancados` conta os lançamentos.
 */
const SIMULACAO_DO_DARWIN = `
  const assert = require('node:assert').strict, fs = require('node:fs'), cp = require('node:child_process');
  const plataforma = (value) => Object.defineProperty(process, 'platform', { value, configurable: true });
  plataforma('darwin');
  for (const nome of ['readFileSync', 'openSync', 'readdirSync', 'statSync', 'lstatSync']) {
    const original = fs[nome];
    fs[nome] = (alvo, ...resto) => {
      if (process.platform === 'darwin' && typeof alvo === 'string' && /^[/]proc([/]|$)/.test(alvo))
        throw Object.assign(new Error('ENOENT: /proc recusado'), { code: 'ENOENT' });
      return original(alvo, ...resto);
    };
  }
  const chamadas = [], sim = { boot: process.env.ORK_RM129_SEM_BOOT ? null : 1766000000, ps: null, lancados: 0 };
  const spawnReal = cp.spawn;
  cp.spawn = (exe, args, ...resto) => {
    if (!Array.isArray(args) || !String(args[0]).endsWith('session-watcher.js')) return spawnReal(exe, args, ...resto);
    sim.lancados++;
    return spawnReal(exe, ['--require', process.env.ORK_RM129_SIMULACAO, ...args], ...resto);
  };
  const spawnSyncReal = cp.spawnSync;
  cp.spawnSync = (exe, args, opcoes) => {
    if (exe !== '/bin/ps' && exe !== '/usr/sbin/sysctl') return spawnSyncReal(exe, args, opcoes);
    chamadas.push({ exe, args, TZ: opcoes?.env?.TZ, LC_ALL: opcoes?.env?.LC_ALL, LANG: opcoes?.env?.LANG });
    if (exe === '/bin/ps') {
      const real = spawnSyncReal(exe, args, opcoes);
      return sim.ps ? sim.ps(real) : real;
    }
    assert.deepEqual(args, ['-n', 'kern.boottime']);
    return sim.boot === null ? { status: 1, stdout: '', stderr: 'recusado' }
      : { status: 0, stdout: '{ sec = ' + sim.boot + ', usec = 1 } Wed Dec 17 19:33:20 2025\\n', stderr: '' };
  };
  const consultas = (exe) => chamadas.filter((c) => c.exe === exe).length;
  const consultasDe = (pid) => chamadas.filter((c) => c.exe === '/bin/ps' && c.args.includes(String(pid))).length;
`;

/** Preparo do processo próprio de cada caso: a simulação e o que os casos usam. */
const PREPARO_DO_DARWIN = `${SIMULACAO_DO_DARWIN}
  const [caminhoDoRunner, caminhoDaTrava, caminhoDoGrok] = process.argv.slice(1);
  const runner = require(caminhoDoRunner);
  const abrirFilho = () => {
    const filho = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    process.once('exit', () => { try { filho.kill('SIGKILL'); } catch {} });
    return filho;
  };
  /** A identidade válida vem antes da condição de cada caso: sem ela, a recusa da base passaria por acerto. */
  const identidadeValida = (pid) => {
    const id = runner.identidadeProcesso(pid);
    assert.ok(id, 'a identidade do processo vivo deve existir');
    assert.deepEqual(Object.keys(id).sort(), ['boot', 'inicio', 'pid']);
    assert.equal(id.pid, pid);
    assert.ok(id.inicio && id.boot);
    assert.equal(runner.estadoProcesso(id), 'vivo');
    return id;
  };
  const encerrar = (filho) => new Promise((resolve) => { filho.once('close', resolve); filho.kill('SIGKILL'); });
`;

function noDarwin(corpo: string, prazoMs = 30000): void {
  const pasta = dirTemporario('rm129-simulacao');
  const simulacao = path.join(pasta, 'darwin.cjs');
  try {
    fs.writeFileSync(simulacao, SIMULACAO_DO_DARWIN);
    const r = childProcess.spawnSync(process.execPath, ['-e', `${PREPARO_DO_DARWIN}
      (async () => { ${corpo} })().then(() => { fs.writeFileSync(1, 'ok'); process.exit(0); },
        (erro) => { console.error(erro); process.exit(1); });`,
    require.resolve('../src/adapters/codex-runner'), require.resolve('../src/trava-portatil'), require.resolve('../src/adapters/grok-mcp')],
    { encoding: 'utf8', timeout: prazoMs, killSignal: 'SIGKILL',
      env: { ...process.env, TZ: 'America/Sao_Paulo', ORK_RM129_SIMULACAO: simulacao } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'ok');
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

/** Projeto, thread e runtime falso dentro do processo simulado, para os casos do watcher. */
const APOIO_DO_WATCHER = `
  const path = require('node:path'), { createHash } = require('node:crypto');
  const src = (nome) => require(path.join(path.dirname(caminhoDoRunner), '..', nome));
  const apoio = require(path.join(path.dirname(caminhoDoRunner), '../../test/apoio'));
  const watcher = src('session-watcher'), { novaThread, dirThread, gravarThread, lerThread } = src('thread');
  const { lerLedger, registrar } = src('ledger');
  const SID = '0193c4a2-7b1e-7c3d-9f00-1234567890ab';
  const pausar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const projeto = () => {
    const runtime = apoio.runtimeFalso('rm129'), p = apoio.projetoTemporario('rm129');
    process.once('exit', () => { p.limpar(); runtime.restaurar(); });
    const t = novaThread(p.carregado, { nome: 'rm129', modo: 'auto' }).thread, dir = dirThread(p.dir, t.id);
    return { runtime, p, t, dir, dos: (tipo) => lerLedger(dir).filter((e) => e.tipo === tipo),
      despachar: () => src('phase').rodarFase(p.carregado, t.id, { fase: 'PLAN', runtime: 'claude-bg', prompt: 'Fatia SIMULADA' }) };
  };
  /** Sessão registrada à mão, sem despacho: nenhum watcher disputa o lock com o caso. */
  const sessaoRegistrada = (runtime, fonte = {}) => {
    const c = projeto(), despachadaEm = new Date().toISOString();
    c.t.sessoes.push({ sessionId: SID, slug: c.t.slug, fase: 'PLAN', bloco: 'PLAN', runtime, despachadaEm,
      promptPath: '', promptSha256: '', verificada: true });
    gravarThread(c.p.dir, c.t);
    registrar(c.dir, c.t.id, 'phase_dispatch', { ts: despachadaEm, fase: 'PLAN', sessionId: SID, runtime, cwd: c.p.dir });
    const base = path.join(c.dir, 'sessoes', SID + '.' + runtime + '.jsonl');
    if (runtime === 'claude-bg') {
      fs.writeFileSync(path.join(c.runtime.dir, 'sessao'), SID);
      fs.writeFileSync(path.join(c.runtime.dir, 'cwd'), c.p.dir);
    } else {
      fs.mkdirSync(path.dirname(base), { recursive: true });
      fs.writeFileSync(base, '');
      registrar(c.dir, c.t.id, 'session_sensor_registered', { fase: 'PLAN', sessionId: SID, despachoEm: despachadaEm,
        logPath: base, processoPath: base + '.process.json', reciboPath: base + '.exit.json', cwd: c.p.dir, ...fonte });
    }
    const pasta = path.join(c.dir, 'sensores', createHash('sha256').update(SID + '|' + despachadaEm).digest('hex'));
    const lock = path.join(pasta, 'watch.lock'), dono = path.join(lock, 'owner.json');
    return { ...c, dono,
      processos: (filho, supervisor) => fs.writeFileSync(base + '.process.json', JSON.stringify({
        schema: 'ork.codex-process/v1', iniciadoEm: despachadaEm, supervisor, filho })),
      travar: (valor) => { fs.mkdirSync(lock, { recursive: true }); fs.writeFileSync(dono, JSON.stringify(valor)); },
      soltar: () => fs.rmSync(lock, { recursive: true, force: true }),
      observar: (aoConsultar = () => {}) => watcher.observarSessao(c.p.carregado, SID, { consultaClaude: () => {
        aoConsultar();
        return { ok: true, consultadoEm: new Date().toISOString(), registros: [
          { id: SID.slice(0, 8), sessionId: SID, cwd: c.p.dir, kind: 'background', state: 'working', status: 'busy', pid: process.pid }] };
      } }) };
  };
  /** Dez voltas do laço real, sem espera entre elas. Devolve as consultas de \`ps\` por PID. */
  const dezVoltas = async (c) => {
    chamadas.length = 0;
    const fim = new Error('dez voltas');
    let voltas = 0;
    await assert.rejects(watcher.acompanharSessao(c.p.carregado, SID, { threadId: c.t.id,
      esperar: async () => { if (++voltas === 10) throw fim; } }), (e) => { if (e !== fim) console.error(e); return e === fim; });
    assert.deepEqual(c.dos('session_watcher_error'), []);
    assert.deepEqual(c.dos('phase_result'), []);
    return (pid) => consultasDe(pid);
  };
  /** Uma espera do aperto de mão com relógio injetado: instantes das consultas de estado e leituras do sinal. */
  const medirEspera = async (esperar, saiEm = Infinity, confirmaEm = Infinity) => {
    let agora = 0, sinais = 0, erro = null;
    const consultas = [];
    try {
      await esperar(() => { sinais++; return agora >= confirmaEm ? 'confirmado' : 'pendente'; },
        { pid: 1234, inicio: '5678', boot: 'boot-SIMULADO' }, { agora: () => agora, pausar: (ms) => { agora += ms; },
          estado: () => { consultas.push(agora); return agora >= saiEm ? 'ausente' : 'vivo'; } });
    } catch (e) { erro = e; }
    return { consultas, sinais, erro, fim: agora };
  };
  const conferirEsperaNoDarwin = async (esperar, mensagem) => {
    const teto = await medirEspera(esperar);
    assert.match(teto.erro.message, mensagem);
    assert.equal(teto.fim, 60000);
    assert.equal(teto.sinais, 6000);
    assert.equal(teto.consultas[0], 0);
    assert.ok(teto.consultas.length > 1 && teto.consultas.length <= 240, teto.consultas.length + ' consultas');
    teto.consultas.slice(1).forEach((quando, i) => assert.ok(quando - teto.consultas[i] >= 250));
    const saida = await medirEspera(esperar, 1003);
    assert.match(saida.erro.message, mensagem);
    assert.ok(saida.fim >= 1003 && saida.fim <= 1253, 'saida percebida em ' + saida.fim);
    const confirmada = await medirEspera(esperar, Infinity, 1015);
    assert.equal(confirmada.erro, null);
    assert.equal(confirmada.fim, 1020);
  };
`;
const comWatcher = (corpo: string): void => noDarwin(APOIO_DO_WATCHER + corpo, 120000);

test('RM129-TEMP: no darwin com identidade disponível, o temporário fica em modo local e não inicia o reaper', () => {
  const raiz = dirTemporario('rm129-temp-darwin');
  try {
    comSysctlSimulado(() => comPlataforma('darwin', () => {
      // Sem identidade disponível, o modo local viria da falta dela, e o caso não provaria a regra da plataforma.
      assert.ok(identidadeProcesso(process.pid), 'o caso exige identidade disponível');
      let reapers = 0;
      const temporario = abrirTemporarioSupervisionado({
        prefixo: 'ork-rm129-', raiz, iniciarReaper: () => { reapers++; },
      });
      assert.equal(temporario.supervisionado, false);
      assert.equal(reapers, 0);
      assert.deepEqual(fs.readdirSync(raiz), [path.basename(temporario.caminho)]);
      temporario.fechar();
      assert.deepEqual(fs.readdirSync(raiz), []);
    }));
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});

test('RM129-PRESERVA: no Linux, o temporário continua supervisionado e inicia o reaper', () => {
  const raiz = dirTemporario('rm129-temp-linux');
  try {
    const registros: string[] = [];
    const temporario = abrirTemporarioSupervisionado({
      prefixo: 'ork-rm129-', raiz, iniciarReaper: registro => { registros.push(registro); },
    });
    assert.equal(temporario.supervisionado, true);
    assert.equal(registros.length, 1);
    const registro = JSON.parse(fs.readFileSync(registros[0]!, 'utf8')) as { proprietario: unknown };
    assert.deepEqual(registro.proprietario, identidadeProcesso(process.pid));
    temporario.fechar();
    assert.deepEqual(fs.readdirSync(raiz), []);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});

test('RM129-PRESERVA: no Linux, a identidade e o estado do processo mantêm formato e respostas', async () => {
  const campos = (pid: number) => {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  };
  const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const propria = identidadeProcesso(process.pid);
  assert.deepEqual(propria, { pid: process.pid, inicio: campos(process.pid)[19], boot });
  assert.equal(estadoProcesso(propria), 'vivo');
  assert.equal(estadoProcesso({ ...propria!, inicio: '1' }), 'ausente');
  assert.equal(estadoProcesso({ ...propria!, boot: 'outro' }), 'ausente');
  assert.equal(estadoProcesso(null), 'desconhecido');
  assert.equal(identidadeProcesso(0), null);
  const filho = childProcess.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const encerrado = new Promise(resolve => filho.once('close', resolve));
  try {
    const id = identidadeProcesso(filho.pid!);
    assert.equal(estadoProcesso(id), 'vivo');
    // Sem voltar ao laço de eventos, o Node não recolhe o filho, e ele fica zumbi.
    filho.kill('SIGKILL');
    const prazo = Date.now() + 5000;
    while (campos(filho.pid!)[0] !== 'Z' && Date.now() < prazo) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    assert.equal(campos(filho.pid!)[0], 'Z');
    assert.equal(estadoProcesso(id), 'ausente');
    await encerrado;
    assert.equal(identidadeProcesso(filho.pid!), null);
    assert.equal(estadoProcesso(id), 'ausente');
  } finally { filho.kill('SIGKILL'); }
});

test('RM129-IDENT: no darwin, o processo vivo tem PID, início e boot, e o estado é vivo', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  assert.equal(id.boot, '1766000000');
  assert.notEqual(identidadeValida(process.pid).pid, id.pid);
`));

test('RM129-IDENT: no darwin, PID inexistente vale ausente', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  await encerrar(filho);
  assert.equal(runner.estadoProcesso(id), 'ausente');
  assert.equal(runner.identidadeProcesso(filho.pid), null);
`));

test('RM129-IDENT: no darwin, PID reutilizado por outro processo vale ausente', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  sim.ps = (real) => ({ ...real, stdout: 'S    Mon Jan  5 03:04:05 2026\\n' });
  assert.equal(runner.identidadeProcesso(filho.pid).inicio, 'Mon Jan 5 03:04:05 2026');
  assert.equal(runner.estadoProcesso(id), 'ausente');
`));

test('RM129-IDENT: no darwin, zumbi com o mesmo início vale ausente', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  // Sem voltar ao laço de eventos, o Node não recolhe o filho, e ele fica zumbi.
  filho.kill('SIGKILL');
  const estadoNoPs = () => spawnSyncReal('/bin/ps', ['-p', String(filho.pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
  const prazo = Date.now() + 5000;
  while (!estadoNoPs().startsWith('Z') && Date.now() < prazo) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  assert.match(estadoNoPs(), /^Z/);
  assert.equal(runner.identidadeProcesso(filho.pid).inicio, id.inicio);
  assert.equal(runner.estadoProcesso(id), 'ausente');
  // O zumbi sem início na resposta também é ausência provada.
  sim.ps = (real) => ({ ...real, stdout: 'Z\\n' });
  assert.equal(runner.estadoProcesso(id), 'ausente');
`));

test('RM129-IDENT: no darwin, boot diferente com o PID vivo vale desconhecido, e pai e filho comparam PID e início', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  const outroBoot = { ...id, boot: '1766000001' };
  assert.equal(runner.estadoProcesso(outroBoot), 'desconhecido');
  assert.equal(runner.estadoProcesso({ ...outroBoot, inicio: 'Mon Jan 5 03:04:05 2026' }), 'desconhecido');
  assert.equal(typeof runner.mesmaIdentidadeDeProcesso, 'function');
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, outroBoot), true);
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, { ...id, inicio: 'Mon Jan 5 03:04:05 2026' }), false);
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, { ...id, pid: id.pid + 1 }), false);
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, null), false);
  plataforma('linux');
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, outroBoot), false);
  assert.equal(runner.mesmaIdentidadeDeProcesso(id, { ...id }), true);
`));

test('RM129-IDENT: no darwin, identidade gravada no formato do Linux com o PID vivo vale desconhecido', () => noDarwin(`
  const filho = abrirFilho();
  identidadeValida(filho.pid);
  const doLinux = { pid: filho.pid, inicio: '123456', boot: '00000000-0000-4000-8000-000000000001' };
  assert.equal(runner.estadoProcesso(doLinux), 'desconhecido');
  await encerrar(filho);
  assert.equal(runner.estadoProcesso(doLinux), 'ausente');
`));

test('RM129-IDENT: no darwin, leitura recusada não prova nada, e a falha não fica guardada', () => noDarwin(`
  const filho = abrirFilho();
  sim.boot = null;
  assert.equal(runner.identidadeProcesso(filho.pid), null);
  assert.equal(runner.identidadeProcesso(process.pid), null);
  sim.boot = 1766000000;
  sim.ps = () => ({ status: 1, stdout: '', stderr: 'recusado' });
  assert.equal(runner.identidadeProcesso(process.pid), null);
  sim.ps = null;
  identidadeValida(process.pid);
  const id = identidadeValida(filho.pid);
  for (const recusa of [{ status: 1, stdout: '', stderr: 'recusado' }, { status: 0, stdout: '', stderr: '' },
    { status: null, stdout: '', stderr: '', error: new Error('ETIMEDOUT') }]) {
    sim.ps = () => recusa;
    assert.equal(runner.identidadeProcesso(filho.pid), null);
    assert.equal(runner.estadoProcesso(id), 'desconhecido');
  }
`));

test('RM129-IDENT: no darwin, o boot e a identidade própria são lidos uma vez, e a de outro PID é lida sempre', () => noDarwin(`
  const filho = abrirFilho();
  const propria = identidadeValida(process.pid);
  const antes = consultasDe(process.pid);
  assert.ok(antes >= 1);
  runner.identidadeProcesso(process.pid).inicio = 'alterado por quem chamou';
  assert.deepEqual(runner.identidadeProcesso(process.pid), propria);
  assert.equal(consultasDe(process.pid), antes);
  runner.identidadeProcesso(filho.pid);
  runner.identidadeProcesso(filho.pid);
  assert.equal(consultasDe(filho.pid), 2);
  runner.estadoProcesso(runner.identidadeProcesso(filho.pid));
  assert.equal(consultasDe(filho.pid), 4);
  assert.equal(consultas('/usr/sbin/sysctl'), 1);
`));

test('RM129-TRAVA-LEITURA: no darwin, a trava e o watcher fazem a mesma leitura de ps e obtêm o mesmo início', () => noDarwin(`
  const filho = abrirFilho();
  const id = identidadeValida(filho.pid);
  chamadas.length = 0;
  const daTrava = require(caminhoDaTrava).identidadeDoProcesso(filho.pid);
  const doWatcher = runner.identidadeProcesso(filho.pid);
  const leituras = chamadas.filter((c) => c.exe === '/bin/ps');
  assert.equal(leituras.length, 2);
  assert.deepEqual(leituras[0], leituras[1]);
  assert.deepEqual([leituras[0].TZ, leituras[0].LC_ALL, leituras[0].LANG], ['UTC0', 'C', 'C']);
  assert.equal(daTrava, 'ps:' + doWatcher.inicio);
  assert.equal(doWatcher.inicio, id.inicio);
`));

test('RM129-TRAVA-FORMATO: no darwin, a trava mantém ps: seguido do início em UTC', () => noDarwin(`
  const filho = abrirFilho();
  const identidade = require(caminhoDaTrava).identidadeDoProcesso(filho.pid);
  const partes = /^ps:([A-Z][a-z]{2} [A-Z][a-z]{2} \\d{1,2} \\d{2}:\\d{2}:\\d{2} \\d{4})$/.exec(identidade);
  assert.ok(partes, String(identidade));
  assert.ok(Math.abs(Date.parse(partes[1] + ' UTC') - Date.now()) < 120000, identidade);
`));

test('RM129-GROK: no darwin, o servidor MCP do ork para o grok é recusado com motivo próprio e sem processo', () => {
  const raiz = dirTemporario('rm129-grok-darwin');
  try {
    noDarwin(`
      let lancados = 0;
      cp.spawn = () => { lancados++; return { pid: undefined, on() {}, unref() {} }; };
      const pasta = ${JSON.stringify(path.join(raiz, 'sessoes'))};
      let erro = null;
      try {
        require(caminhoDoGrok).iniciarServidorDoGrok({ projeto: '/', threadId: 'ork-fixture', dispatchId: 'fixture',
          permissoesFilho: 'interactive', transporteShip: 'indisponivel', ferramentas: [], conferirProcesso: true,
          logPath: pasta + '/fixture.grok.jsonl' }, ${JSON.stringify(raiz)}, {}, 1000);
      } catch (e) { erro = e; }
      assert.match(String(erro?.message), /^runtime[.]unavailable: /);
      assert.equal(lancados, 0);
      assert.match(erro.message, /macOS/);
      assert.equal(fs.existsSync(pasta), false);
    `);
  } finally { fs.rmSync(raiz, { recursive: true, force: true }); }
});

test('RM129-DEGRADA: no darwin com identidade disponível, o despacho confirma o watcher e não grava erro', () => comWatcher(`
  const c = projeto(), r = c.despachar();
  assert.equal(r.bloqueado, false, r.erro);
  const iniciados = c.dos('session_watcher_started');
  assert.equal(iniciados.length, 1);
  assert.equal(iniciados[0].sessionId, r.sessionId);
  assert.equal(iniciados[0].identidade.boot, '1766000000');
  assert.equal(sim.lancados, 1);
  // O erro do processo filho chega depois do despacho. A primeira observação dele grava o cursor.
  const observou = () => fs.existsSync(path.join(c.dir, 'sensores')) && fs.readdirSync(path.join(c.dir, 'sensores'))
    .some((chave) => fs.existsSync(path.join(c.dir, 'sensores', chave, 'cursor-claude.json')));
  const prazo = Date.now() + 60000;
  while (!observou() && Date.now() < prazo) await pausar(50);
  assert.ok(observou(), 'o watcher confirmado precisa observar a sessao');
  assert.equal(runner.estadoProcesso(iniciados[0].identidade), 'vivo');
  assert.deepEqual(c.dos('session_watcher_error'), []);
  assert.deepEqual(c.dos('session_watcher_unavailable'), []);
`));

test('RM129-DEGRADA: no darwin sem identidade, o despacho grava um aviso e não lança o watcher', () => comWatcher(`
  sim.boot = null;
  const c = projeto(), r = c.despachar();
  assert.equal(r.bloqueado, false, r.erro);
  assert.equal(sim.lancados, 0);
  assert.deepEqual(fs.readdirSync(c.dir).filter((nome) => nome.startsWith('watcher-')), []);
  const avisos = c.dos('session_watcher_unavailable');
  assert.equal(avisos.length, 1);
  const { fase, sessionId, despachoEm, motivo, causa, origem, detalhe, correcao } = avisos[0];
  assert.deepEqual({ fase, sessionId, despachoEm, motivo, causa, origem, correcao }, { fase: 'PLAN', sessionId: r.sessionId,
    despachoEm: lerThread(c.p.dir, c.t.id).sessoes.at(-1).despachadaEm, motivo: 'runtime.unavailable',
    causa: 'identidade-de-processo', origem: 'sessions.watch', correcao: 'ork doctor' });
  assert.match(detalhe, /identidade do processo/);
  assert.deepEqual(c.dos('session_watcher_error'), []);
  assert.deepEqual(c.dos('session_watcher_started'), []);
`));

test('RM129-DEGRADA: no darwin sem identidade, repetir não duplica o aviso, e um novo despacho grava outro', () => comWatcher(`
  sim.boot = null;
  const c = projeto(), r = c.despachar();
  assert.throws(() => watcher.iniciarWatcher(c.p.dir, r.sessionId), /ork doctor/);
  const cli = spawnSyncReal(process.execPath, ['--require', process.env.ORK_RM129_SIMULACAO,
    path.join(path.dirname(caminhoDoRunner), '../index.js'), 'sessions', 'watch', '--thread', c.t.id],
  { cwd: c.p.dir, encoding: 'utf8', timeout: 60000, env: { ...apoio.envPtBr(), ORK_RM129_SEM_BOOT: '1' } });
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /ork doctor/);
  assert.equal(c.dos('session_watcher_unavailable').length, 1);
  const prompt = path.join(c.dir, 'prompt-rm129.md');
  fs.writeFileSync(prompt, 'Fatia SIMULADA');
  c.runtime.proximaSessao(SID);
  // A primeira sessão termina: sem isso, a condução ainda em curso recusa o novo despacho.
  registrar(c.dir, c.t.id, 'phase_result', { fase: 'PLAN', sessionId: r.sessionId, classificacao: 'gate_blocked',
    despachoEm: lerThread(c.p.dir, c.t.id).sessoes.at(-1).despachadaEm, motivo: 'runtime.unavailable' });
  const novo = src('retry').redespachar(c.p.carregado, lerThread(c.p.dir, c.t.id), 'PLAN', prompt,
    createHash('sha256').update('Fatia SIMULADA').digest('hex'), { runtime: 'claude-bg' });
  assert.equal(novo.sessionId, SID, JSON.stringify(novo));
  assert.deepEqual(c.dos('session_watcher_unavailable').map((e) => e.sessionId), [r.sessionId, SID]);
  assert.deepEqual(c.dos('session_watcher_error'), []);
  assert.equal(sim.lancados, 0);
`));

test('RM129-DESPACHO: no darwin sem identidade, o despacho segue sem erro de origem phase.dispatch', () => comWatcher(`
  sim.boot = null;
  const c = projeto(), r = c.despachar();
  assert.equal(r.bloqueado, false, r.erro);
  assert.ok(r.sessionId);
  assert.equal(lerThread(c.p.dir, c.t.id).sessoes.at(-1).sessionId, r.sessionId);
  assert.equal(c.dos('session_sensor_registered').length, 1);
  assert.deepEqual(c.dos('session_watcher_error').filter((e) => e.origem === 'phase.dispatch'), []);
`));

test('RM129-PRESERVA: outra falha do watcher no despacho continua como session_watcher_error', () => comWatcher(`
  for (const nome of ['darwin', 'linux']) {
    plataforma(nome);
    const c = projeto(), lancar = cp.spawn;
    let tentativas = 0;
    cp.spawn = (exe, args, ...resto) => {
      if (!Array.isArray(args) || !String(args[0]).endsWith('session-watcher.js')) return lancar(exe, args, ...resto);
      tentativas++;
      return { pid: undefined, on() {}, unref() {} };
    };
    try {
      const r = c.despachar();
      assert.equal(r.bloqueado, false, r.erro);
      assert.equal(tentativas, 1);
      assert.equal(c.dos('session_watcher_error').filter((e) => e.origem === 'phase.dispatch').length, 1, nome);
      assert.deepEqual(c.dos('session_watcher_unavailable'), []);
    } finally { cp.spawn = lancar; }
  }
`));

test('RM129-LOCK: watch.lock adquirido sem identidade grava o PID do dono', () => comWatcher(`
  sim.boot = null;
  const c = sessaoRegistrada('claude-bg');
  let dono = null;
  assert.equal(c.observar(() => { dono = JSON.parse(fs.readFileSync(c.dono, 'utf8')); }).ocupado, undefined);
  assert.equal(dono.identidade, null);
  assert.equal(dono.pid, process.pid);
  assert.equal(fs.existsSync(c.dono), false);
  // Com identidade, o formato do dono não muda.
  sim.boot = 1766000000;
  c.observar(() => { dono = JSON.parse(fs.readFileSync(c.dono, 'utf8')); });
  assert.deepEqual(Object.keys(dono), ['identidade', 'token']);
  assert.equal(dono.identidade.pid, process.pid);
`));

test('RM129-LOCK: watch.lock sem identidade é liberado quando o PID gravado não existe', () => comWatcher(`
  sim.boot = null;
  const filho = abrirFilho();
  await encerrar(filho);
  const c = sessaoRegistrada('claude-bg');
  c.travar({ identidade: null, token: 'antigo', pid: filho.pid });
  let consultou = false;
  assert.equal(c.observar(() => { consultou = true; }).ocupado, undefined);
  assert.equal(consultou, true);
  assert.equal(fs.existsSync(c.dono), false);
`));

test('RM129-PRESERVA: watch.lock de PID vivo é mantido, com ou sem identidade', () => comWatcher(`
  for (const nome of ['darwin', 'linux']) {
    plataforma(nome);
    const filho = abrirFilho(), c = sessaoRegistrada('claude-bg');
    for (const identidade of [null, runner.identidadeProcesso(filho.pid)]) {
      const dono = { identidade, token: 'vivo', pid: filho.pid };
      c.travar(dono);
      assert.equal(c.observar(() => assert.fail('o lock e de outro processo')).ocupado, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(c.dono, 'utf8')), dono);
      c.soltar();
    }
  }
`));

test('RM129-PRESERVA: watch.lock antigo, sem identidade e sem PID, é mantido', () => comWatcher(`
  for (const nome of ['darwin', 'linux']) {
    plataforma(nome);
    const c = sessaoRegistrada('claude-bg'), dono = { identidade: null, token: 'antigo' };
    c.travar(dono);
    fs.utimesSync(path.dirname(c.dono), 1, 1);
    assert.equal(c.observar(() => assert.fail('o lock e de outro processo')).ocupado, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(c.dono, 'utf8')), dono);
  }
`));

test('RM129-PRESERVA: no Linux, o aperto de mão consulta o estado a cada pausa', () => comWatcher(`
  plataforma('linux');
  for (const esperar of [watcher.esperarProntidaoWatcher, watcher.esperarConfirmacaoDoPaiWatcher]) {
    const teto = await medirEspera(esperar);
    assert.equal(teto.sinais, 6000);
    assert.equal(teto.consultas.length, 6000);
    assert.equal((await medirEspera(esperar, 1003)).fim, 1010);
  }
`));

test('RM129-CUSTO: no darwin, a espera do pai consulta o estado no máximo a cada 250 ms', () => comWatcher(`
  await conferirEsperaNoDarwin(watcher.esperarProntidaoWatcher, /watcher sem prontidao confirmada/);
`));

test('RM129-CUSTO: no darwin, a espera do filho consulta o estado no máximo a cada 250 ms', () => comWatcher(`
  await conferirEsperaNoDarwin(watcher.esperarConfirmacaoDoPaiWatcher, /watcher sem confirmacao do pai/);
`));

test('RM129-CUSTO: no darwin, dez voltas do laço com codex consultam o processo observado uma vez por volta', () => comWatcher(`
  const c = sessaoRegistrada('codex'), filho = abrirFilho(), supervisor = abrirFilho();
  c.processos(runner.identidadeProcesso(filho.pid), runner.identidadeProcesso(supervisor.pid));
  const de = await dezVoltas(c);
  assert.ok(de(filho.pid) >= 1 && de(filho.pid) <= 10, de(filho.pid) + ' consultas do codex');
  assert.ok(de(supervisor.pid) <= 10);
  assert.equal(de(process.pid), 1);
`));

test('RM129-CUSTO: no darwin, dez voltas do laço com claude-bg fazem no máximo onze consultas do processo nativo', () => comWatcher(`
  const c = sessaoRegistrada('claude-bg'), filho = abrirFilho();
  c.runtime.pidDaSessao(filho.pid);
  const de = await dezVoltas(c);
  assert.ok(de(filho.pid) >= 1 && de(filho.pid) <= 11, de(filho.pid) + ' consultas do claude-bg');
  assert.equal(de(process.pid), 1);
`));

test('RM129-CUSTO: no darwin, dez voltas do laço com grok consultam cada processo observado uma vez por volta', () => comWatcher(`
  const casa = path.join(apoio.dirTemporario('rm129-grok-casa'), 'casa');
  process.once('exit', () => fs.rmSync(path.dirname(casa), { recursive: true, force: true }));
  fs.mkdirSync(casa);
  const c = sessaoRegistrada('grok', { grok: 'streaming-json', grokHome: casa, artefato: { arquivo: 'docs/plan.md', sha256: null } });
  const filho = abrirFilho(), supervisor = abrirFilho();
  c.processos(runner.identidadeProcesso(filho.pid), runner.identidadeProcesso(supervisor.pid));
  const de = await dezVoltas(c);
  for (const pid of [filho.pid, supervisor.pid]) assert.ok(de(pid) >= 1 && de(pid) <= 10, de(pid) + ' consultas do grok');
  assert.equal(de(process.pid), 1);
`));

/** O `ork doctor` de um projeto novo, sem consultar o login nem o crontab da máquina. */
const APOIO_DO_DOCTOR = `
  const NOME = 'watcher de sessão', doctor = src('doctor');
  const checks = (c) => doctor.checar(c.p.dir, [], () => ({ ok: false, motivo: 'crontab SIMULADO' }),
    () => ({ ok: true, detalhe: 'login SIMULADO' }));
  const doWatcher = (c) => {
    const achados = checks(c).filter((k) => k.nome === NOME);
    assert.equal(achados.length, 1, achados.length + ' checks do watcher');
    return achados[0];
  };
`;

test('RM129-DOCTOR: no darwin com a identidade do próprio processo, o check do watcher sai ok', () => comWatcher(`${APOIO_DO_DOCTOR}
  const check = doWatcher(projeto());
  assert.equal(check.nivel, 'ok');
  assert.equal(check.correcao, undefined);
  assert.ok(check.detalhe);
`));

test('RM129-DOCTOR: no darwin sem prova da identidade, o check do watcher sai warn com correção, nunca fail', () => comWatcher(`${APOIO_DO_DOCTOR}
  const c = projeto();
  const conferirAviso = () => {
    const check = doWatcher(c);
    assert.equal(check.nivel, 'warn');
    assert.match(check.detalhe, /session_watcher_unavailable/);
    assert.match(check.correcao, /ork doctor/);
  };
  sim.boot = null;
  conferirAviso();
  // A identidade existe, mas a leitura do estado não prova que o processo está vivo.
  sim.boot = 1766000000;
  assert.equal(doWatcher(c).nivel, 'ok');
  sim.ps = () => ({ status: 1, stdout: '', stderr: 'recusado' });
  conferirAviso();
`));

test('RM129-IDIOMA: o check do watcher tem nome, detalhe e correção nos dois idiomas, sem prometer o controller do Codex', () => comWatcher(`${APOIO_DO_DOCTOR}
  const { comLocale, nomeDoCheck } = src('locale');
  const c = projeto();
  const ler = (idioma) => comLocale(idioma, () => {
    const check = doWatcher(c);
    return { nome: nomeDoCheck(check.nome), detalhe: check.detalhe, correcao: check.correcao, texto: doctor.relatorio([check]) };
  });
  const ok = { pt: ler('pt-BR'), en: ler('en') };
  sim.ps = () => ({ status: 1, stdout: '', stderr: 'recusado' });
  const aviso = { pt: ler('pt-BR'), en: ler('en') };
  for (const { pt, en } of [ok, aviso]) {
    assert.equal(pt.nome, 'watcher de sessão');
    assert.equal(en.nome, 'session watcher');
    assert.notEqual(pt.detalhe, en.detalhe);
    assert.match(pt.detalhe, /nao cobre o controller do Codex/);
    assert.match(en.detalhe, /does not cover the Codex controller/);
    for (const lido of [pt, en]) assert.ok(lido.texto.includes(lido.nome) && lido.texto.includes(lido.detalhe));
  }
  assert.match(aviso.pt.detalhe, /o despacho segue sem o watcher/);
  assert.match(aviso.en.detalhe, /dispatch continues without the watcher/);
  assert.notEqual(aviso.pt.correcao, aviso.en.correcao);
  for (const lido of [aviso.pt, aviso.en]) assert.ok(lido.texto.includes(lido.correcao));
`));

test('RM129-PRESERVA: no Linux, o doctor não mostra o check do watcher', () => comWatcher(`${APOIO_DO_DOCTOR}
  plataforma('linux');
  const nomes = checks(projeto()).map((k) => k.nome);
  assert.ok(nomes.includes('trava portátil'));
  assert.equal(nomes.includes(NOME), false);
`));
