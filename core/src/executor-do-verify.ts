/** Saída privada e integral de uma rodada do verify. */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { raizDoEstado } from './estado-thread';
import type { ResultadoExec } from './util';
import type { CausaDoComando } from './types';

const ID_SEGURO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARQUIVO_STDOUT = 'stdout.log';
const ARQUIVO_STDERR = 'stderr.log';

export interface ReferenciaDeSaida {
  referencia: string;
}

export interface ExecucaoDaRodada {
  saida: ReferenciaDeSaida;
  stdout: string;
  stderr: string;
  stdoutFd: number;
  stderrFd: number;
  concluir(): void;
}

export interface RodadaDeSaidaDoVerify {
  raiz: string;
  threadId: string;
  rodadaId: string;
  reservar(): ExecucaoDaRodada;
}

export interface OpcoesDoProcessoDaRodada {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ProcessoDaRodada extends ResultadoExec {
  saida: ReferenciaDeSaida;
}

/** Por que o processo terminou, derivado somente do desfecho estruturado do executor. */
export function causaDoEncerramento(r: { code: number; signal: string | null; error?: string; comGrupo: boolean;
  duracaoMs: number; tetoMs: number; falhaDeInfraestrutura?: boolean }): CausaDoComando {
  const prazoDoExecutor = (r.comGrupo && (r.code === 124 || r.code === 137) && r.duracaoMs >= r.tetoMs - 1000)
    || (!r.comGrupo && r.error === 'ETIMEDOUT');
  if (prazoDoExecutor) return 'timeout';
  if (r.error === 'ENOENT' || r.code === 127) return 'nao-encontrado';
  if (r.falhaDeInfraestrutura) return 'infraestrutura';
  const encerradoPorSinal = !!r.signal || (r.comGrupo && r.code > 128 && r.code < 160);
  if (encerradoPorSinal) return 'sinal';
  return 'exit';
}

function exigirId(valor: string, campo: string): string {
  if (!ID_SEGURO.test(valor)) throw new Error(`${campo} inválido para a saída do verify`);
  return valor;
}

function criarDiretorioPrivado(destino: string): void {
  const existente = fs.lstatSync(destino, { throwIfNoEntry: false });
  if (existente) {
    if (!existente.isDirectory() || existente.isSymbolicLink())
      throw new Error(`saída do verify recusada: ${destino} não é diretório privado regular`);
    fs.chmodSync(destino, 0o700);
    return;
  }
  fs.mkdirSync(destino, { mode: 0o700 });
}

function raizPrivada(raizProjeto: string): string {
  const principal = raizDoEstado(raizProjeto);
  const orkastery = path.join(principal, '.orkastery');
  if (!fs.existsSync(orkastery)) fs.mkdirSync(orkastery, { mode: 0o700 });
  const privada = path.join(orkastery, 'private');
  criarDiretorioPrivado(privada);
  const saidas = path.join(privada, 'verify-saidas');
  criarDiretorioPrivado(saidas);
  return saidas;
}

function abrirArquivoPrivado(destino: string): number {
  return fs.openSync(destino,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
    0o600);
}

/** Cria a fronteira única da rodada. Nenhum caminho é transportado por variável global ou de ambiente. */
export function criarRodadaDeSaida(raizProjeto: string, threadId: string,
  rodadaId: string = randomUUID(), proximaExecucao: () => string = randomUUID): RodadaDeSaidaDoVerify {
  return criarRodadaNaRaiz(raizPrivada(raizProjeto), threadId, rodadaId, proximaExecucao);
}

/** Cria a rodada numa pasta privada informada, sem consultar ou criar estado local do projeto. */
export function criarRodadaDeSaidaEm(raizInformada: string, threadId: string,
  rodadaId: string = randomUUID(), proximaExecucao: () => string = randomUUID): RodadaDeSaidaDoVerify {
  const raiz = path.resolve(raizInformada);
  criarDiretorioPrivado(raiz);
  return criarRodadaNaRaiz(raiz, threadId, rodadaId, proximaExecucao);
}

function criarRodadaNaRaiz(raiz: string, threadId: string, rodadaId: string,
  proximaExecucao: () => string): RodadaDeSaidaDoVerify {
  const thread = exigirId(threadId, 'threadId');
  const rodada = exigirId(rodadaId, 'rodadaId');
  const dirThread = path.join(raiz, thread);
  criarDiretorioPrivado(dirThread);
  const dirRodada = path.join(dirThread, rodada);
  criarDiretorioPrivado(dirRodada);
  return {
    raiz,
    threadId: thread,
    rodadaId: rodada,
    reservar(): ExecucaoDaRodada {
      const execucao = exigirId(proximaExecucao(), 'execucaoId');
      const dirExecucao = path.join(dirRodada, execucao);
      if (fs.lstatSync(dirExecucao, { throwIfNoEntry: false }))
        throw new Error('execução duplicada na saída do verify');
      criarDiretorioPrivado(dirExecucao);
      const stdout = path.join(dirExecucao, ARQUIVO_STDOUT);
      const stderr = path.join(dirExecucao, ARQUIVO_STDERR);
      const stdoutFd = abrirArquivoPrivado(stdout);
      let stderrFd: number;
      try { stderrFd = abrirArquivoPrivado(stderr); }
      catch (erro) { fs.closeSync(stdoutFd); throw erro; }
      let aberta = true;
      return {
        saida: { referencia: path.posix.join(thread, rodada, execucao) },
        stdout,
        stderr,
        stdoutFd,
        stderrFd,
        concluir() {
          if (!aberta) return;
          aberta = false;
          fs.closeSync(stdoutFd);
          fs.closeSync(stderrFd);
        },
      };
    },
  };
}

/** Lança um processo com stdout e stderr ligados diretamente aos arquivos privados da rodada. */
export function executarNaRodada(rodada: RodadaDeSaidaDoVerify, cmd: string, args: string[],
  opcoes: OpcoesDoProcessoDaRodada = {}): ProcessoDaRodada {
  const execucao = rodada.reservar();
  try {
    const processo = spawnSync(cmd, args, {
      cwd: opcoes.cwd,
      timeout: opcoes.timeoutMs,
      env: opcoes.env,
      stdio: ['ignore', execucao.stdoutFd, execucao.stderrFd],
    });
    const code = processo.status ?? -1;
    const error = processo.error
      ? (processo.error as NodeJS.ErrnoException).code ?? processo.error.message
      : undefined;
    return {
      ok: code === 0,
      code,
      stdout: '',
      stderr: '',
      signal: processo.signal ?? null,
      ...(error ? { error } : {}),
      saida: execucao.saida,
    };
  } finally {
    execucao.concluir();
  }
}

function caminhoDaReferencia(rodada: RodadaDeSaidaDoVerify, referencia: string, arquivo: string): string {
  const normal = path.posix.normalize(referencia);
  if (normal !== referencia || path.posix.isAbsolute(normal) || normal.split('/').some((parte) => !ID_SEGURO.test(parte)))
    throw new Error('referência de saída inválida');
  const absoluto = path.resolve(rodada.raiz, ...normal.split('/'), arquivo);
  const relativo = path.relative(rodada.raiz, absoluto);
  if (relativo.startsWith('..') || path.isAbsolute(relativo)) throw new Error('referência de saída fora da raiz privada');
  const info = fs.lstatSync(absoluto);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('arquivo de saída inválido');
  return absoluto;
}

/** Lê somente a cauda de um fluxo, sem materializar o arquivo integral. */
export function lerCaudaDaSaida(rodada: RodadaDeSaidaDoVerify, referencia: string,
  fluxo: 'stdout' | 'stderr', maximoDeBytes = 64 * 1024): string {
  const arquivo = caminhoDaReferencia(rodada, referencia, fluxo === 'stdout' ? ARQUIVO_STDOUT : ARQUIVO_STDERR);
  const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const tamanho = fs.fstatSync(fd).size;
    const inicio = Math.max(0, tamanho - maximoDeBytes);
    const buffer = Buffer.alloc(tamanho - inicio);
    fs.readSync(fd, buffer, 0, buffer.length, inicio);
    return buffer.toString('utf8');
  } finally { fs.closeSync(fd); }
}

/** Percorre os dois arquivos completos em fluxo e entrega uma linha por vez. */
export function percorrerLinhasDaSaida(rodada: RodadaDeSaidaDoVerify, referencia: string,
  visitar: (linha: string, fluxo: 'stdout' | 'stderr') => void): void {
  for (const fluxo of ['stdout', 'stderr'] as const) {
    const arquivo = caminhoDaReferencia(rodada, referencia, fluxo === 'stdout' ? ARQUIVO_STDOUT : ARQUIVO_STDERR);
    const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.alloc(64 * 1024);
      let resto = '';
      for (;;) {
        const lidos = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (lidos === 0) break;
        const partes = (resto + buffer.subarray(0, lidos).toString('utf8')).split('\n');
        resto = partes.pop() ?? '';
        for (const linha of partes) visitar(linha, fluxo);
      }
      if (resto) visitar(resto, fluxo);
    } finally { fs.closeSync(fd); }
  }
}
