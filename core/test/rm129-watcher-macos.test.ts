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
 * Preparo do processo próprio de cada caso no `darwin` simulado: `/proc` recusado, `sysctl` simulado e o `/bin/ps` real,
 * com as chamadas anotadas em `chamadas`. `sim.ps` troca a resposta do `ps` e `sim.boot` a do `sysctl` (`null` recusa).
 */
const PREPARO_DO_DARWIN = `
  const assert = require('node:assert').strict, fs = require('node:fs'), cp = require('node:child_process');
  const plataforma = (value) => Object.defineProperty(process, 'platform', { value, configurable: true });
  plataforma('darwin');
  for (const nome of ['readFileSync', 'openSync', 'readdirSync', 'statSync', 'lstatSync']) {
    const original = fs[nome];
    fs[nome] = (alvo, ...resto) => {
      if (typeof alvo === 'string' && /^[/]proc([/]|$)/.test(alvo))
        throw Object.assign(new Error('ENOENT: /proc recusado'), { code: 'ENOENT' });
      return original(alvo, ...resto);
    };
  }
  const chamadas = [], sim = { boot: 1766000000, ps: null };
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

function noDarwin(corpo: string): void {
  const r = childProcess.spawnSync(process.execPath, ['-e', `${PREPARO_DO_DARWIN}
    (async () => { ${corpo} })().then(() => { fs.writeFileSync(1, 'ok'); process.exit(0); },
      (erro) => { console.error(erro); process.exit(1); });`,
  require.resolve('../src/adapters/codex-runner'), require.resolve('../src/trava-portatil'), require.resolve('../src/adapters/grok-mcp')],
  { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', env: { ...process.env, TZ: 'America/Sao_Paulo' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'ok');
}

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
