/**
 * Proprietário interno de diretórios temporários.
 *
 * A intenção fica registrada antes da criação. O caminho só é removido depois
 * de o diagnóstico do chamador ser persistido, de todos os consumidores terem
 * terminado e de a identidade do diretório ainda ser a adquirida.
 */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { estadoProcesso, IdentidadeProcesso, identidadeProcesso } from './adapters/codex-runner';

interface IdentidadeDeDiretorio { dev: number; ino: number; uid: number }

interface RegistroDeTemporario {
  schema: 'ork.temporario-supervisionado/v1';
  caminho: string;
  proprietario: IdentidadeProcesso;
  consumidores: IdentidadeProcesso[];
  identidade: IdentidadeDeDiretorio | null;
}

export interface OpcoesDeTemporario {
  prefixo: string;
  raiz?: string;
  proprietario?: IdentidadeProcesso | null;
  /** Injeções restritas aos testes da primitiva. */
  identidadeDoProcesso?: (pid: number) => IdentidadeProcesso | null;
  criar?: (caminho: string) => void;
  iniciarReaper?: (registro: string) => void;
}

/** A supervisão e o reaper só valem no Linux. Fora dele o temporário fica em modo local, mesmo com identidade disponível. */
function identidadeDoProprietario(pid: number): IdentidadeProcesso | null {
  return process.platform === 'linux' ? identidadeProcesso(pid) : null;
}

function nomeSeguro(prefixo: string): string {
  if (!/^[a-z0-9][a-z0-9-]*-$/.test(prefixo)) throw new Error('prefixo temporário inválido');
  return `${prefixo}${randomUUID()}`;
}

function identidadeDoDiretorio(caminho: string): IdentidadeDeDiretorio | null {
  const stat = fs.lstatSync(caminho, { throwIfNoEntry: false });
  return stat && stat.isDirectory() && !stat.isSymbolicLink()
    ? { dev: stat.dev, ino: stat.ino, uid: stat.uid }
    : null;
}

function mesmaIdentidade(caminho: string, esperada: IdentidadeDeDiretorio): boolean {
  const atual = identidadeDoDiretorio(caminho);
  return !!atual && atual.dev === esperada.dev && atual.ino === esperada.ino && atual.uid === esperada.uid;
}

function gravarRegistro(arquivo: string, valor: RegistroDeTemporario): void {
  const temporario = `${arquivo}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporario, JSON.stringify(valor) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporario, arquivo);
}

function iniciarReaperPadrao(registro: string): void {
  const programa = 'require(process.argv[1]).executarReaper(process.argv[2])';
  const filho = spawn(process.execPath, ['-e', programa, __filename, registro], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  filho.on('error', () => { /* o registro permanece como diagnóstico de aquisição incompleta */ });
  filho.unref();
}

function removerSeProprio(registro: string, estado: RegistroDeTemporario): boolean {
  if (!estado.identidade) return false;
  if (!mesmaIdentidade(estado.caminho, estado.identidade)) return false;
  fs.rmSync(estado.caminho, { recursive: true, force: false });
  fs.rmSync(registro, { force: true });
  return true;
}

export class TemporarioSupervisionado {
  readonly caminho: string;
  readonly supervisionado: boolean;
  private encerrado = false;
  private readonly registro: string | null;
  private estado: RegistroDeTemporario | null;
  private identidade: IdentidadeDeDiretorio | null = null;
  private consumidoresLocais = 0;

  constructor(opcoes: OpcoesDeTemporario) {
    const raiz = fs.realpathSync(opcoes.raiz ?? os.tmpdir());
    const raizStat = fs.lstatSync(raiz);
    if (!raizStat.isDirectory() || raizStat.isSymbolicLink()) throw new Error('raiz temporária inválida');
    const proprietario = opcoes.proprietario === undefined
      ? (opcoes.identidadeDoProcesso ?? identidadeDoProprietario)(process.pid)
      : opcoes.proprietario;
    this.supervisionado = proprietario !== null;
    const nome = nomeSeguro(opcoes.prefixo);
    this.caminho = path.join(raiz, nome);
    this.registro = proprietario ? path.join(raiz, `.ork-temporario-${randomUUID()}.json`) : null;
    this.estado = proprietario ? { schema: 'ork.temporario-supervisionado/v1', caminho: this.caminho,
      proprietario, consumidores: [], identidade: null } : null;
    if (this.registro && this.estado)
      fs.writeFileSync(this.registro, JSON.stringify(this.estado) + '\n', { flag: 'wx', mode: 0o600 });
    try {
      if (this.registro) (opcoes.iniciarReaper ?? iniciarReaperPadrao)(this.registro);
      (opcoes.criar ?? ((caminho) => fs.mkdirSync(caminho, { mode: 0o700 })))(this.caminho);
      const identidade = identidadeDoDiretorio(this.caminho);
      if (!identidade) throw new Error('aquisição temporária não criou diretório próprio');
      this.identidade = identidade;
      if (this.registro && this.estado) {
        this.estado.identidade = identidade;
        gravarRegistro(this.registro, this.estado);
      }
    } catch (erro) {
      const identidade = identidadeDoDiretorio(this.caminho);
      if (identidade) fs.rmSync(this.caminho, { recursive: true, force: false });
      if (this.registro) fs.rmSync(this.registro, { force: true });
      throw erro;
    }
  }

  associarConsumidor(consumidor: IdentidadeProcesso | null): void {
    if (this.encerrado) throw new Error('temporário já encerrado');
    if (!this.registro || !this.estado) { this.consumidoresLocais++; return; }
    if (!consumidor || estadoProcesso(consumidor) !== 'vivo') throw new Error('consumidor não está vivo');
    if (!this.estado.consumidores.some((item) => item.pid === consumidor.pid && item.inicio === consumidor.inicio && item.boot === consumidor.boot)) {
      this.estado.consumidores.push(consumidor);
      gravarRegistro(this.registro, this.estado);
    }
  }

  /** Confirma a saída real e retira o consumidor do registro que o reaper observa. */
  confirmarConsumidorEncerrado(consumidor: IdentidadeProcesso | null): void {
    if (!this.registro || !this.estado) {
      if (this.consumidoresLocais <= 0) throw new Error('consumidor local sem associação');
      this.consumidoresLocais--;
      return;
    }
    if (!consumidor || estadoProcesso(consumidor) !== 'ausente') throw new Error('consumidor sem prova de término');
    this.estado.consumidores = this.estado.consumidores.filter((item) =>
      !(item.pid === consumidor.pid && item.inicio === consumidor.inicio && item.boot === consumidor.boot));
    gravarRegistro(this.registro, this.estado);
  }

  fechar(persistirDiagnostico: () => void = () => {}): void {
    if (this.encerrado) return;
    persistirDiagnostico();
    if (!this.registro || !this.estado) {
      if (this.consumidoresLocais > 0)
        throw new Error('cleanup incompleto: consumidor local sem prova de término; temporário preservado');
      if (!this.identidade || !mesmaIdentidade(this.caminho, this.identidade))
        throw new Error('cleanup incompleto: caminho substituído; temporário preservado');
      fs.rmSync(this.caminho, { recursive: true, force: false });
      this.encerrado = true;
      return;
    }
    const pendentes = this.estado.consumidores.filter((item) => estadoProcesso(item) !== 'ausente');
    if (pendentes.length) throw new Error('cleanup incompleto: consumidor sem prova de término; temporário preservado');
    if (!this.estado.identidade || !mesmaIdentidade(this.caminho, this.estado.identidade))
      throw new Error('cleanup incompleto: caminho substituído; temporário preservado');
    if (!removerSeProprio(this.registro, this.estado))
      throw new Error('cleanup incompleto: identidade não conferida; temporário preservado');
    this.encerrado = true;
  }
}

export function abrirTemporarioSupervisionado(opcoes: OpcoesDeTemporario): TemporarioSupervisionado {
  return new TemporarioSupervisionado(opcoes);
}

export function executarReaper(registro: string): void {
  if (!path.isAbsolute(registro)) return;
  const pausa = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    let estado: RegistroDeTemporario;
    try { estado = JSON.parse(fs.readFileSync(registro, 'utf8')) as RegistroDeTemporario; }
    catch { return; }
    if (estado.schema !== 'ork.temporario-supervisionado/v1') return;
    if (estadoProcesso(estado.proprietario) === 'ausente' &&
        estado.consumidores.every((item) => estadoProcesso(item) === 'ausente')) {
      const atual = fs.lstatSync(estado.caminho, { throwIfNoEntry: false });
      if (!atual) {
        fs.rmSync(registro, { force: true });
        return;
      }
      if (!estado.identidade || !atual.isDirectory() || atual.isSymbolicLink() ||
          atual.dev !== estado.identidade.dev || atual.ino !== estado.identidade.ino ||
          atual.uid !== estado.identidade.uid) return;
      removerSeProprio(registro, estado);
      return;
    }
    Atomics.wait(pausa, 0, 0, 25);
  }
}

if (require.main === module && process.argv[2] === '--reap') executarReaper(process.argv[3] ?? '');
