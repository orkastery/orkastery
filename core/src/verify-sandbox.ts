/** VERIFY interno sob sandbox Codex local, sem modelo e sem fallback não confinado.
 * Contrato de escrita/rede, não de confidencialidade de leitura do filesystem.
 * API síncrona: timeout rígido; não promete cancelamento reativo por AbortSignal.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { CausaDoComando, EfeitoDecisorioDaCausa, ResultadoDeComando } from './types';
import { ExecutorVerify, FUSO_DO_CI, TIMEOUT_VERIFY_MS } from './verify';
import { exigirShellDoVerify } from './shell-do-verify';
import type { ShellDoVerify } from './types';
import { abrirTemporarioSupervisionado } from './temporarios';
import { lerCaudaDaSaida, RodadaDeSaidaDoVerify } from './executor-do-verify';

const MAX_OUTPUT = 1024 * 1024;

export function argumentosDoExecutorSandbox(estado: object, shell: ShellDoVerify, comando: string): string[] {
  return ['sandbox', '--sandbox-state-json', JSON.stringify(estado), '--sandbox-state-disable-network',
    shell.caminho, '-c', comando];
}
/** Supervisor Linux fixo: subreaper recolhe também daemons/setsid.
 * Nunca executa código de claim fora do sandbox. Python é infraestrutura local, sem pacotes. */
const SUPERVISOR = String.raw`
import ctypes, errno, json, os, selectors, signal, subprocess, sys, time
p = json.load(sys.stdin)
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(36, 1, 0, 0, 0) != 0:
    raise OSError(ctypes.get_errno(), 'PR_SET_CHILD_SUBREAPER falhou')
state = {'failure': None, 'cause': None}
def infra(failure):
    state['failure'] = failure
    if state['cause'] is None: state['cause'] = 'infraestrutura'
def interrupted(_sig, _frame): infra('supervisor interrompido')
signal.signal(signal.SIGTERM, interrupted)
def cleanup():
    deadline = time.monotonic() + 3
    while True:
        with open('/proc/self/task/' + str(os.getpid()) + '/children') as f:
            children = [int(x) for x in f.read().split()]
        # Filhos vivos ou zombies ainda não reaped: seus PIDs não podem ser reutilizados.
        for pid in children:
            try: os.kill(pid, signal.SIGKILL)
            except ProcessLookupError: pass
        try:
            while True:
                pid, _status = os.waitpid(-1, os.WNOHANG)
                if pid == 0: break
        except ChildProcessError: return True
        if time.monotonic() >= deadline: return False
        time.sleep(.005)
stdout = bytearray(); stderr = bytearray(); code = -1
try:
    child = subprocess.Popen([p['bin'], *p['args']], cwd=p['cwd'], env=p['env'],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    selector = selectors.DefaultSelector()
    selector.register(child.stdout, selectors.EVENT_READ, stdout)
    selector.register(child.stderr, selectors.EVENT_READ, stderr)
    deadline = time.monotonic() + p['timeoutMs']/1000
    while True:
        if state['failure']: break
        if time.monotonic() >= deadline:
            state['failure'] = 'timeout do sandbox'; state['cause'] = 'timeout'; break
        if child.poll() is not None and not selector.get_map():
            code = child.returncode; break
        for key, _ in selector.select(.025):
            data = os.read(key.fileobj.fileno(), 65536)
            if not data: selector.unregister(key.fileobj); continue
            if len(stdout)+len(stderr)+len(data) > p['maxOutput']:
                state['failure'] = 'limite de saída excedido'; state['cause'] = 'limite-saida'; break
            key.data.extend(data)
except Exception as e: infra('sandbox indisponível: ' + str(e))
finally:
    cleanup_complete = cleanup()
    if not cleanup_complete: infra('descendente do sandbox não encerrou no prazo')
print(json.dumps({'code': -1 if state['failure'] else code,
    'stdout': stdout.decode(errors='replace'), 'stderr': stderr.decode(errors='replace'), 'failure': state['failure'],
    'cause': state['cause'], 'cleanupComplete': cleanup_complete}))
`;

/** Mesmo supervisor e mesma limpeza, com os dois fluxos já ligados aos descritores da rodada. */
const SUPERVISOR_COM_RODADA = String.raw`
import ctypes, json, os, signal, subprocess, sys, time
p = json.load(sys.stdin)
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(36, 1, 0, 0, 0) != 0:
    raise OSError(ctypes.get_errno(), 'PR_SET_CHILD_SUBREAPER falhou')
state = {'failure': None, 'cause': None}
def infra(failure):
    state['failure'] = failure
    if state['cause'] is None: state['cause'] = 'infraestrutura'
def interrupted(_sig, _frame): infra('supervisor interrompido')
signal.signal(signal.SIGTERM, interrupted)
def cleanup():
    deadline = time.monotonic() + 3
    while True:
        with open('/proc/self/task/' + str(os.getpid()) + '/children') as f:
            children = [int(x) for x in f.read().split()]
        for pid in children:
            try: os.kill(pid, signal.SIGKILL)
            except ProcessLookupError: pass
        try:
            while True:
                pid, _status = os.waitpid(-1, os.WNOHANG)
                if pid == 0: break
        except ChildProcessError: return True
        if time.monotonic() >= deadline: return False
        time.sleep(.005)
code = -1
try:
    child = subprocess.Popen([p['bin'], *p['args']], cwd=p['cwd'], env=p['env'],
        stdin=subprocess.DEVNULL, stdout=p['stdoutFd'], stderr=p['stderrFd'], start_new_session=True)
    deadline = time.monotonic() + p['timeoutMs']/1000
    while True:
        if state['failure']: break
        if time.monotonic() >= deadline:
            state['failure'] = 'timeout do sandbox'; state['cause'] = 'timeout'; break
        code = child.poll()
        if code is not None: break
        time.sleep(.025)
except Exception as e: infra('sandbox indisponível: ' + str(e))
finally:
    cleanup_complete = cleanup()
    if not cleanup_complete: infra('descendente do sandbox não encerrou no prazo')
print(json.dumps({'code': -1 if state['failure'] else code,
    'stdout': '', 'stderr': '', 'failure': state['failure'], 'cause': state['cause'], 'cleanupComplete': cleanup_complete}))
`;

export interface OpcoesExecutorSandbox {
  worktree: string;
  /** Somente configuração interna. Nunca argumentos de ferramenta. */
  timeoutMs?: number;
  /** Injeções determinísticas de teste; a produção mede o shell e executa o supervisor local. */
  shellDoVerify?: ShellDoVerify | null;
  /** Binário do executor injetado somente por testes; produção usa o caminho fixo da instalação. */
  binarioSandbox?: string;
  /** RM-080 F1: descritores da saída integral, reservados fora do sandbox. */
  rodada?: RodadaDeSaidaDoVerify;
  /**
   * RM-080 F2 (D4, GO-FIX 1): contexto da rota que consome o prazo confinado. O MCP verify e o verify do SHIP julgam o
   * prazo do sandbox como falha comum; a conferência de claims o julga como prazo. A causa pública sai igual nas três.
   */
  efeitoDoPrazoNaRota?: EfeitoDecisorioDaCausa;
  executarSupervisor?: (entrada: { bin: string; args: string[]; cwd: string; env: Record<string, string>;
    timeoutMs: number; maxOutput: number; stdoutFd?: number; stderrFd?: number }) =>
      { status: number | null; stdout: string; stderr: string; error?: Error };
}
export interface ResultadoSandbox extends ResultadoDeComando {
  stdout: string;
  stderr: string;
  executor: 'codex-sandbox';
}

/** Somente WT e leaf scratch privado são graváveis; configuração e parent continuam readonly. */
function estadoSandbox(worktree: string, scratch: string): object {
  const entries: object[] = [
    { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
    { path: { type: 'path', path: worktree }, access: 'write' },
    { path: { type: 'path', path: scratch }, access: 'write' },
  ];
  // Metadados/configuração de host e estado canônico não pertencem ao comando testado.
  for (const nome of ['.git', '.orkastery', '.codex', '.claude', '.agents']) {
    const alvo = path.join(worktree, nome);
    entries.push({ path: { type: 'path', path: alvo }, access: 'read' });
  }
  return {
    permissionProfile: { type: 'managed', file_system: { type: 'restricted', entries }, network: 'restricted' },
    sandboxCwd: pathToFileURL(worktree).href,
    useLegacyLandlock: false,
  };
}

/**
 * RM-080 F2 (A20 do CHECK 1): todo desfecho marcado pelo supervisor leva a causa pública. O efeito da rota sobre o prazo
 * vai num campo interno separado, e a causa nunca é omitida para preservar julgamento.
 */
function causaDoDesfecho(causa: CausaDoComando | null, efeitoDoPrazoNaRota?: EfeitoDecisorioDaCausa):
    Pick<ResultadoDeComando, 'causa' | 'efeitoDaRota'> {
  if (!causa) return {};
  return causa === 'timeout' && efeitoDoPrazoNaRota ? { causa, efeitoDaRota: efeitoDoPrazoNaRota } : { causa };
}

export function criarExecutorSandbox(opcoes: OpcoesExecutorSandbox): { executar: ExecutorVerify; fechar: () => void } {
  if (process.platform !== 'linux') throw new Error('executor VERIFY sandbox disponível somente em Linux');
  if (!path.isAbsolute(opcoes.worktree)) throw new Error('worktree deve ser absoluta');
  const worktree = fs.realpathSync(opcoes.worktree);
  if (!fs.statSync(worktree).isDirectory() || worktree === path.parse(worktree).root) throw new Error('worktree inválida');
  const original = fs.statSync(worktree);
  const timeoutMs = opcoes.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > TIMEOUT_VERIFY_MS) throw new Error('timeout sandbox fora do limite');
  // Binário local aprovado da instalação; a injeção existe só na API interna de teste e nunca vem da claim ou de tool args.
  const binInformado = opcoes.binarioSandbox ?? '/usr/bin/codex';
  if (!path.isAbsolute(binInformado)) throw new Error('binário do executor sandbox deve ser absoluto');
  const bin = fs.realpathSync(binInformado);
  const binStat = fs.statSync(bin);
  if (!binStat.isFile() || (binStat.mode & 0o111) === 0) throw new Error('binário do executor sandbox não é executável');
  const shell = exigirShellDoVerify(opcoes.shellDoVerify);
  const temporarioDoIsolamento = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-config-', raiz: os.tmpdir() });
  const isolamento = temporarioDoIsolamento.caminho;
  if (fs.realpathSync(isolamento) === worktree || fs.realpathSync(isolamento).startsWith(worktree + path.sep)) {
    temporarioDoIsolamento.fechar();throw Error('scratch VERIFY deve ficar fora da worktree');
  }
  const isolamentoStat=fs.lstatSync(isolamento);
  const identidadeIgual=(file:string,original:fs.Stats):boolean=>{
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    return !!st && st.isDirectory() && !st.isSymbolicLink() && st.dev===original.dev && st.ino===original.ino && st.uid===original.uid;
  };
  const codexHome = path.join(isolamento, 'codex');
  fs.mkdirSync(codexHome);
  fs.writeFileSync(path.join(codexHome, 'config.toml'), '');
  let fechado = false, consumidoresEncerrados = true, erroCleanup = '';
  const fechar = () => {
    if (fechado) {if(erroCleanup)throw Error(erroCleanup);return;}
    if(erroCleanup)throw Error(erroCleanup);
    if(!consumidoresEncerrados)throw Error('cleanup incompleto: consumidores não comprovadamente encerrados; isolamento preservado: '+isolamento);
    if(!identidadeIgual(isolamento,isolamentoStat))throw Error('cleanup incompleto: isolamento substituído; preservado');
    fechado = true;
    temporarioDoIsolamento.fechar();
  };
  const executar: ExecutorVerify = (nome, comando, cwd): ResultadoSandbox => {
    if (fechado) throw new Error('executor sandbox fechado');
    if(erroCleanup || !consumidoresEncerrados)throw Error(erroCleanup || 'cleanup incompleto: consumidor pendente');
    const atual = fs.statSync(worktree);
    const atualBin = fs.statSync(bin);
    if (fs.realpathSync(cwd) !== worktree || atual.dev !== original.dev || atual.ino !== original.ino ||
        atualBin.dev !== binStat.dev || atualBin.ino !== binStat.ino) throw new Error('escopo/binário do executor sandbox mudou');
    if(!identidadeIgual(isolamento,isolamentoStat))throw Error('isolamento sandbox mudou');
    const temporarioDoScratch = abrirTemporarioSupervisionado({ prefixo: 'scratch-', raiz: isolamento, iniciarReaper: () => {} });
    const scratch = temporarioDoScratch.caminho;
    const scratchStat=fs.lstatSync(scratch);
    const criados:Array<{file:string;stat:fs.Stats}>=[];
    const home = path.join(scratch, 'home');
    const tmp = path.join(scratch, 'tmp');
    fs.mkdirSync(home); fs.mkdirSync(tmp);
    try {
      // Diretórios vazios não aparecem no Git. Não criar arquivos sintéticos nem esconder untracked.
      for(const nome of ['.git','.orkastery','.codex','.claude','.agents']) {
        const file=path.join(worktree,nome);let st=fs.lstatSync(file,{throwIfNoEntry:false});
        if(!st) {
          fs.mkdirSync(file,{mode:0o700});st=fs.lstatSync(file);
          criados.push({file,stat:st});
        }
        if(st.isSymbolicLink() || !(st.isDirectory() || (nome==='.git' && st.isFile() && st.nlink===1)))
          throw Error('metadado protegido inesperado; objeto preservado: '+nome);
      }
      for(const item of criados)if(!identidadeIgual(item.file,item.stat))throw Error('metadado temporário mudou antes do lançamento');
      // RM-037 (D3 da ork-rm037fusoaut): o comando confinado roda no fuso do CI, como o do verify, qualquer que seja o
      // fuso da máquina; nenhuma outra variável de quem chama entra no ambiente fechado.
      const env = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, CODEX_HOME: codexHome,
        TMPDIR: tmp, TMP: tmp, TEMP: tmp, LANG: 'C.UTF-8', CI: '1', TZ: FUSO_DO_CI,
        XDG_CACHE_HOME: path.join(home, '.cache'), npm_config_cache: path.join(home, '.npm') };
      const args = argumentosDoExecutorSandbox(estadoSandbox(worktree, scratch), shell, comando);
      consumidoresEncerrados=false;
      /**
       * RM-080 F2 (A24 do CHECK 2): o pedido chega ao supervisor por um arquivo privado do isolamento, aberto como stdin e
       * removido antes do lançamento. A escrita num pipe pelo `input` do `spawnSync` pode ser recusada pelo ambiente
       * confinado de quem chama; o supervisor então esperava o fim do stdin até o prazo e a limpeza ficava sem prova.
       */
      const executarSupervisorReal = (programa: string, pedido: string, fdsDaRodada: number[]) => {
        const arquivo = path.join(isolamento, `pedido-${randomUUID()}.json`);
        fs.writeFileSync(arquivo, pedido, { flag: 'wx', mode: 0o600 });
        let fdDoPedido: number;
        try { fdDoPedido = fs.openSync(arquivo, 'r'); } finally { fs.unlinkSync(arquivo); }
        try {
          return spawnSync('/usr/bin/python3', ['-c', programa], {
            cwd: isolamento, env, encoding: 'utf8', maxBuffer: 4 * MAX_OUTPUT,
            timeout: timeoutMs + 5_000, killSignal: 'SIGTERM',
            stdio: [fdDoPedido, 'pipe', 'pipe', ...fdsDaRodada],
          });
        } finally { fs.closeSync(fdDoPedido); }
      };
      const reserva = opcoes.rodada ? opcoes.rodada.reservar() : null;
      const entrada = { bin, args, cwd: worktree, env, timeoutMs, maxOutput: MAX_OUTPUT,
        ...(reserva ? { stdoutFd: reserva.stdoutFd, stderrFd: reserva.stderrFd } : {}) };
      let r: { status: number | null; stdout: string; stderr: string; error?: Error };
      try {
        r = opcoes.executarSupervisor ? opcoes.executarSupervisor(entrada)
          : executarSupervisorReal(reserva ? SUPERVISOR_COM_RODADA : SUPERVISOR,
            JSON.stringify(reserva ? { ...entrada, stdoutFd: 3, stderrFd: 4 } : entrada),
            reserva ? [reserva.stdoutFd, reserva.stderrFd] : []);
      } finally { reserva?.concluir(); }
      let resultado: { code: number; stdout: string; stderr: string; failure: string | null;
        cause: CausaDoComando | null; cleanupComplete:boolean };
      try {
        if (r.error || r.status !== 0) throw new Error(r.error?.message ?? `supervisor saiu ${r.status}`);
        const v: unknown = JSON.parse(r.stdout);
        if (!v || typeof v !== 'object') throw new Error('resposta inválida');
        const x = v as Record<string, unknown>;
        const cause = x.cause === undefined ? null : x.cause;
        if (!Number.isInteger(x.code) || typeof x.stdout !== 'string' || typeof x.stderr !== 'string' ||
            !(x.failure === null || typeof x.failure === 'string') ||
            !(cause === null || cause === 'limite-saida' || cause === 'timeout' || cause === 'infraestrutura') ||
            typeof x.cleanupComplete!=='boolean') throw new Error('resposta inválida');
        // RM-080 F2 (A24 do CHECK 2): falha própria do supervisor sempre traz a causa, e causa sem falha não existe. A
        // resposta fora desse contrato fecha como qualquer resposta inválida, sem resultado com falha e causa nula.
        if ((x.failure === null) !== (cause === null)) throw new Error('resposta inválida: falha e causa divergem');
        resultado = { ...(x as Omit<typeof resultado, 'cause'>), cause };
        consumidoresEncerrados=resultado.cleanupComplete;
      } catch (e) {
        resultado = { code: -1, stdout: '', stderr: r.stderr ?? '', failure: `falha fechada do sandbox: ${String(e)}`,
          cause: 'infraestrutura', cleanupComplete:false };
      }
      const stdout = reserva ? lerCaudaDaSaida(opcoes.rodada!, reserva.saida.referencia, 'stdout') : resultado.stdout;
      const stderrDoComando = reserva ? lerCaudaDaSaida(opcoes.rodada!, reserva.saida.referencia, 'stderr') : resultado.stderr;
      const stderr = stderrDoComando + (resultado.failure ? '\n' + resultado.failure : '');
      const resumo = (stdout + '\n' + stderr).trim().split('\n').slice(-10).join('\n').slice(-800);
      return { nome, comando, ok: resultado.code === 0 && !resultado.failure, code: resultado.code,
        resumo, stdout, stderr, executor: 'codex-sandbox', shell,
        ...causaDoDesfecho(resultado.cause, opcoes.efeitoDoPrazoNaRota),
        ...(reserva ? { saida: reserva.saida } : {}) };
    } finally {
      if(!consumidoresEncerrados) {
        erroCleanup='cleanup incompleto: consumidores não comprovadamente encerrados; temporários preservados: '+isolamento;
      } else {
        const erros:string[]=[];
        for(const item of criados.reverse()) {
          try {
            if(!identidadeIgual(item.file,item.stat))throw Error('identidade mudou');
            // rmdir é a checagem atômica de vazio. Nunca recursive/force nos paths da WT.
            fs.rmdirSync(item.file);
          } catch {erros.push(path.basename(item.file));}
        }
        try {
          if(!identidadeIgual(isolamento,isolamentoStat) || !identidadeIgual(scratch,scratchStat))throw Error('scratch mudou');
          temporarioDoScratch.fechar();
        } catch {erros.push('scratch');}
        if(erros.length)erroCleanup='cleanup incompleto: objetos substituídos ou não vazios preservados: '+erros.join(', ')+'; isolamento preservado: '+isolamento;
      }
      if(erroCleanup)throw Error(erroCleanup);
    }
  };
  return { executar, fechar };
}
