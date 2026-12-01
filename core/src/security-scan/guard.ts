/**
 * Cleanup of a scan round that dies on a signal, and the process-group launcher of native tools.
 *
 * Why not SIGTERM/SIGINT handlers in the round: `runScan` is synchronous (spawnSync), and a JS signal handler only runs
 * on the event loop. Measured on Node 22: with a SIGTERM handler installed, a SIGTERM sent while spawnSync waits is
 * swallowed (the handler never runs, the process does not exit and the child keeps its full timeout). Without a
 * handler the process dies at once with 128+signal (the conventional code `ork verify`'s timeout(1) expects), but
 * skips every `finally`. So the round keeps the default signal behaviour and the cleanup lives in a REAPER: a detached
 * process (its own session, out of the group timeout(1) signals) started with the round, that watches the round's pid.
 * The round records in a state file what must not outlive it (worktrees, raw output dirs, the current container, the
 * group of the current native tool); when the round ends normally it cleans up itself and removes the state, and the
 * reaper exits; when the round's pid disappears first, the reaper does the cleanup.
 *
 * Native tools run through the LAUNCHER mode of this file: the tool starts as the leader of its own process group, and
 * the launcher kills the whole group on the timeout, on a signal to itself, and when the tool exits (no `sh` wrapper
 * grandchild survives). It writes the group id next to the reaper state so the reaper can kill it too.
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { abrirTemporarioSupervisionado, executarReaper, TemporarioSupervisionado } from '../temporarios';

interface GuardState {
  mainRoot: string;
  worktrees: string[];
  outDirs: string[];
  containers: string[];
  registros: Record<string, string>;
}
type GuardCollection = 'worktrees' | 'outDirs' | 'containers';

const STATE = 'state.json';
const POLL_MS = 200;
const PAUSA_DE_GRUPO = new Int32Array(new SharedArrayBuffer(4));

/**
 * No Linux, sinal zero ainda encontra um líder morto que o próprio chamador precisa recolher. Enquanto close bloqueia
 * o laço de eventos esse líder fica em Z, portanto a ausência de consumidores vivos precisa vir dos membros do grupo,
 * não apenas de kill(0). null deixa plataformas sem /proc usarem a sonda portátil abaixo.
 */
function grupoAtivoNoProc(pgid: number): boolean | null {
  let entradas: string[];
  try { entradas = fs.readdirSync('/proc'); } catch { return null; }
  let encontrou = false;
  for (const entrada of entradas) {
    if (!/^\d+$/.test(entrada)) continue;
    let stat: string;
    try { stat = fs.readFileSync(path.join('/proc', entrada, 'stat'), 'utf8'); }
    catch { continue; } // o processo pode terminar entre readdir e readFile
    const fimDoNome = stat.lastIndexOf(') ');
    if (fimDoNome < 0) continue;
    const campos = stat.slice(fimDoNome + 2).trim().split(/\s+/);
    if (Number(campos[2]) !== pgid) continue;
    encontrou = true;
    if (campos[0] !== 'Z' && campos[0] !== 'X') return true;
  }
  return encontrou ? false : null;
}

function grupoExiste(pgid: number): boolean {
  const ativoNoProc = grupoAtivoNoProc(pgid);
  if (ativoNoProc !== null) return ativoNoProc;
  try { process.kill(-pgid, 0); return true; }
  catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ESRCH') return false;
    if ((erro as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw erro;
  }
}

/** SIGKILL inicia o encerramento; ausência ou somente membros terminais, e não um prazo, confirma o término. */
function encerrarGrupo(pgid: number): void {
  try { process.kill(-pgid, 'SIGKILL'); }
  catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ESRCH') return;
    if ((erro as NodeJS.ErrnoException).code === 'EPERM') return;
    throw erro;
  }
  while (grupoExiste(pgid)) Atomics.wait(PAUSA_DE_GRUPO, 0, 0, POLL_MS);
}

/** Parent side: the state file the reaper reads, kept current by the round. */
export class RoundGuard {
  readonly dir: string;
  private readonly state: GuardState;
  private readonly temporarioDoGuard: TemporarioSupervisionado;
  private readonly temporarios = new Map<string, TemporarioSupervisionado>();

  constructor(mainRoot: string) {
    let registroDoGuard = '';
    this.temporarioDoGuard = abrirTemporarioSupervisionado({
      prefixo: 'ork-security-scan-guard-',
      raiz: os.tmpdir(),
      // O reaper da rodada precisa ler state.json antes de o diretório do guard sumir.
      // Ele próprio conclui o registro supervisionado depois de limpar os consumidores.
      iniciarReaper: registro => { registroDoGuard = registro; },
    });
    this.dir = fs.realpathSync(this.temporarioDoGuard.caminho);
    this.state = { mainRoot, worktrees: [], outDirs: [], containers: [], registros: {} };
    this.save();
    const reaper = spawn(process.execPath, [__filename, 'reap', this.dir, String(process.pid), registroDoGuard],
      { detached: true, stdio: 'ignore', env: process.env });
    reaper.unref();
  }

  private save(): void {
    const tmp = path.join(this.dir, `${STATE}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(tmp, path.join(this.dir, STATE));
  }

  add(kind: GuardCollection, value: string): void { this.state[kind].push(value); this.save(); }
  remove(kind: GuardCollection, value: string): void {
    const temporario = this.temporarios.get(value);
    if (temporario) { temporario.fechar(); this.temporarios.delete(value); }
    delete this.state.registros[value];
    this.state[kind] = this.state[kind].filter(v => v !== value); this.save();
  }
  /** Aquisição registrada antes de a saída bruta existir. */
  criarSaida(prefixo = 'ork-security-scan-out-'): string {
    let registro = '';
    const temporario = abrirTemporarioSupervisionado({
      prefixo, raiz: os.tmpdir(), iniciarReaper: valor => { registro = valor; },
    });
    this.temporarios.set(temporario.caminho, temporario);
    this.state.registros[temporario.caminho] = registro;
    this.add('outDirs', temporario.caminho);
    return temporario.caminho;
  }
  /** Aquisição registrada antes de o Git materializar a árvore destacada. */
  criarCaminhoDeWorktree(prefixo = 'ork-security-scan-tree-'): string {
    let registro = '';
    const temporario = abrirTemporarioSupervisionado({
      prefixo, raiz: os.tmpdir(), iniciarReaper: valor => { registro = valor; },
    });
    const tree = path.join(temporario.caminho, 'tree');
    this.temporarios.set(tree, temporario);
    this.state.registros[tree] = registro;
    this.add('worktrees', tree);
    return tree;
  }
  /** File where the launcher of a native tool writes its process group id. */
  pgidFile(): string { return path.join(this.dir, `native-${process.hrtime.bigint()}.pgid`); }

  /** The round ended (normally or by an exception): everything is cleaned here, and the reaper exits on its own. */
  close(): void {
    for (const name of this.state.containers) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30000 });
    for (const f of fs.existsSync(this.dir) ? fs.readdirSync(this.dir).filter(n => n.endsWith('.pgid')) : []) {
      const pgid = Number(fs.readFileSync(path.join(this.dir, f), 'utf8'));
      if (pgid > 1) encerrarGrupo(pgid);
    }
    let removeFailed = false;
    for (const wt of this.state.worktrees) {
      if (!git(this.state.mainRoot, ['worktree', 'remove', '--force', wt])) removeFailed = true;
      const temporario = this.temporarios.get(wt);
      if (temporario) { temporario.fechar(); this.temporarios.delete(wt); delete this.state.registros[wt]; }
      else fs.rmSync(path.dirname(wt), { recursive: true, force: true });
    }
    if (removeFailed) git(this.state.mainRoot, ['worktree', 'prune']);
    for (const out of this.state.outDirs) {
      const temporario = this.temporarios.get(out);
      if (temporario) { temporario.fechar(); this.temporarios.delete(out); delete this.state.registros[out]; }
      else fs.rmSync(out, { recursive: true, force: true });
    }
    this.temporarioDoGuard.fechar();
  }
}

function git(cwd: string, args: string[]): boolean {
  const r = spawnSync('git', args, { cwd, stdio: 'ignore', timeout: 60000 });
  return !r.error && r.status === 0;
}

function cleanup(dir: string, state: GuardState, registroDoGuard: string): void {
  for (const name of state.containers) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30000 });
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith('.pgid')) : []) {
    const pgid = Number(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (pgid > 1) encerrarGrupo(pgid);
  }
  let removeFailed = false;
  for (const wt of state.worktrees) {
    if (!git(state.mainRoot, ['worktree', 'remove', '--force', wt])) removeFailed = true;
    const registro = state.registros?.[wt];
    if (registro) executarReaper(registro);
    else fs.rmSync(path.dirname(wt), { recursive: true, force: true });
  }
  // Prune only what a failed remove left registered: a blanket prune would also drop other sessions' stale entries.
  if (removeFailed) git(state.mainRoot, ['worktree', 'prune']);
  for (const out of state.outDirs) {
    const registro = state.registros?.[out];
    if (registro) executarReaper(registro);
    else fs.rmSync(out, { recursive: true, force: true });
  }
  if (registroDoGuard) executarReaper(registroDoGuard);
  else fs.rmSync(dir, { recursive: true, force: true });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

function reap(dir: string, pid: number, registroDoGuard: string): void {
  const timer = setInterval(() => {
    const file = path.join(dir, STATE);
    if (!fs.existsSync(file)) { clearInterval(timer); return; } // the round cleaned up itself
    if (alive(pid)) return;
    clearInterval(timer);
    let state: GuardState;
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')) as GuardState; } catch { return; }
    cleanup(dir, state, registroDoGuard);
  }, POLL_MS);
}

/** Exit code of the launcher when it killed the tool on its timeout (the parent reads it with the marker file). */
export const LAUNCH_TIMEOUT_SUFFIX = '.timeout';

function launch(pgidFile: string, timeoutMs: number, bin: string, args: string[]): void {
  const child = spawn(bin, args, { detached: true, stdio: 'inherit' });
  const kill = (): void => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  child.on('error', e => { process.stderr.write(`${(e as Error).message}\n`); process.exit(127); });
  if (child.pid) fs.writeFileSync(pgidFile, String(child.pid));
  const timer = Number.isFinite(timeoutMs)
    ? setTimeout(() => { fs.writeFileSync(`${pgidFile}${LAUNCH_TIMEOUT_SUFFIX}`, ''); kill(); }, timeoutMs)
    : undefined;
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(s, () => { kill(); process.exit(128 + (os.constants.signals[s] ?? 15)); });
  }
  child.on('exit', (code, signal) => {
    if (timer) clearTimeout(timer);
    kill(); // background processes the tool left in its group
    fs.rmSync(pgidFile, { force: true });
    process.exit(code ?? 128 + (signal ? os.constants.signals[signal] ?? 9 : 9));
  });
}

/** argv for the launcher of one native tool run. */
export function launcherArgs(pgidFile: string, timeoutMs: number, bin: string, args: string[]): string[] {
  return [__filename, 'launch', pgidFile, String(timeoutMs), bin, ...args];
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'reap') reap(args[0], Number(args[1]), args[2]);
  else if (mode === 'launch') launch(args[0], Number(args[1]), args[2], args.slice(3));
}
