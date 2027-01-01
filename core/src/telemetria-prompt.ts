/** RM-090 F2: leitura do prompt carimbado e remoção local antes do mapeamento OTLP. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { redigirRepresentacoesDeSegredo } from './policies';
import { AcessoDiretorioValidado, ArquivoRelativoAberto, operacoesDeArquivoNoNode,
  OperacoesDeArquivoRelativo } from './acesso-diretorio-validado';
import { retirarBloco } from './team-prompt';

export const MAXIMO_DO_PROMPT_TELEMETRIA = 4 * 1024 * 1024;
export const VERSAO_DA_REMOCAO_DO_PROMPT = 'ork.telemetria-redacao/v1' as const;
/** RM-121 F6a: a linha que fica no lugar das regras obrigatórias do time, que não saem da máquina. */
export const LINHA_NO_LUGAR_DO_TIME = '[regras obrigatórias do time omitidas]';

export type MotivoDaLacunaDoPrompt = 'metadata_missing' | 'file_missing' | 'unsafe_path' |
  'invalid_type' | 'too_large' | 'invalid_encoding' | 'hash_mismatch' | 'team_block_unseparated';
export type MotivoRetentavelDoPrompt = 'prompt_io_transient' | 'prompt_redaction_failed';

export type ResultadoDoPrompt =
  | { estado: 'conteudo'; texto: string; tamanhoOriginal: number; tamanhoExportado: number;
      versaoDaRemocao: typeof VERSAO_DA_REMOCAO_DO_PROMPT }
  | { estado: 'lacuna'; motivo: MotivoDaLacunaDoPrompt }
  | { estado: 'bloqueio'; motivo: MotivoRetentavelDoPrompt };

export interface RedacaoPrivadaDoPrompt { ok: boolean; texto?: string; erro?: string }
export type RedatorPrivadoDoPrompt = (texto: string) => RedacaoPrivadaDoPrompt;

export interface ArquivosDoPrompt {
  realpath(caminho: string): string;
  realpathDoDescritor(fd: number): string;
  lstat(caminho: string): fs.Stats;
  abrir(caminho: string, flags: number): number;
  fstat(fd: number): fs.Stats;
  ler(fd: number, buffer: Buffer, offset: number, tamanho: number, posicao: number): number;
  fechar(fd: number): void;
}

export const arquivosDoPromptNoNode: ArquivosDoPrompt = {
  realpath: (caminho) => fs.realpathSync.native(caminho),
  // O caminho do descritor prende a contenção ao objeto que foi realmente aberto, não ao nome
  // que pode ser trocado entre lstat e open. Sem /proc, a preparação recusa de forma segura.
  realpathDoDescritor: (fd) => fs.realpathSync.native(`/proc/self/fd/${fd}`),
  lstat: (caminho) => fs.lstatSync(caminho),
  abrir: (caminho, flags) => fs.openSync(caminho, flags),
  fstat: (fd) => fs.fstatSync(fd),
  ler: (fd, buffer, offset, tamanho, posicao) => fs.readSync(fd, buffer, offset, tamanho, posicao),
  fechar: (fd) => fs.closeSync(fd),
};

function contido(raiz: string, candidato: string): boolean {
  const relativo = path.relative(raiz, candidato);
  return relativo === '' || (!relativo.startsWith(`..${path.sep}`) && relativo !== '..' && !path.isAbsolute(relativo));
}

function codigoDoErro(erro: unknown): string {
  return typeof (erro as NodeJS.ErrnoException | undefined)?.code === 'string'
    ? String((erro as NodeJS.ErrnoException).code) : '';
}

function falhaDeArquivo(erro: unknown): ResultadoDoPrompt {
  const codigo = codigoDoErro(erro);
  if (codigo === 'ENOENT') return { estado: 'lacuna', motivo: 'file_missing' };
  if (codigo === 'ELOOP' || codigo === 'ENOTDIR') return { estado: 'lacuna', motivo: 'unsafe_path' };
  if ((erro as Error | undefined)?.message?.startsWith('acesso.diretorio.')) {
    return { estado: 'lacuna', motivo: 'unsafe_path' };
  }
  return { estado: 'bloqueio', motivo: 'prompt_io_transient' };
}

function ancestraisSemLink(raiz: string, arquivo: string, io: ArquivosDoPrompt): ResultadoDoPrompt | null {
  const relativo = path.relative(raiz, arquivo);
  const partes = relativo.split(path.sep).filter(Boolean);
  let atual = raiz;
  try {
    const st = io.lstat(atual);
    if (st.isSymbolicLink() || !st.isDirectory()) return { estado: 'lacuna', motivo: 'unsafe_path' };
  } catch (erro) { return falhaDeArquivo(erro); }
  for (const parte of partes.slice(0, -1)) {
    atual = path.join(atual, parte);
    try {
      const st = io.lstat(atual);
      if (st.isSymbolicLink() || !st.isDirectory()) return { estado: 'lacuna', motivo: 'unsafe_path' };
    } catch (erro) { return falhaDeArquivo(erro); }
  }
  return null;
}

function lerAteOTeto(arquivo: ArquivoRelativoAberto, teto: number): Buffer {
  const buffer = Buffer.alloc(teto + 1);
  let total = 0;
  while (total < buffer.length) {
    const lidos = arquivo.ler(buffer, total, buffer.length - total, total);
    if (lidos === 0) break;
    total += lidos;
  }
  return buffer.subarray(0, total);
}

function operacoesDoPrompt(io: ArquivosDoPrompt): OperacoesDeArquivoRelativo {
  return { ...operacoesDeArquivoNoNode,
    realpath: (caminho) => io.realpath(caminho),
    lstat: (caminho) => io.lstat(caminho),
    abrir: (caminho, flags, modo) => flags & fs.constants.O_DIRECTORY
      ? operacoesDeArquivoNoNode.abrir(caminho, flags, modo) : io.abrir(caminho, flags),
    fstat: (descritor) => io.fstat(descritor),
    fechar: (descritor) => io.fechar(descritor),
    ler: (descritor, buffer, offset, tamanho, posicao) => io.ler(descritor, buffer, offset, tamanho, posicao ?? 0),
  };
}

function decodificarUtf8(bytes: Buffer): string | null {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
}

export interface EntradaDoPrompt {
  raizProjeto: string;
  raizPrompts: string;
  promptPath?: unknown;
  promptSha256?: unknown;
  redigirPrivado: RedatorPrivadoDoPrompt;
  arquivos?: ArquivosDoPrompt;
  teto?: number;
}

/**
 * Toda decisão sobre tipo, limite, bytes e hash vem do mesmo descritor. O retorno contém somente
 * conteúdo já removido ou enums seguros; caminho, hash, termo e valor encontrado nunca saem daqui.
 */
export function prepararPrompt(entrada: EntradaDoPrompt): ResultadoDoPrompt {
  if (typeof entrada.promptPath !== 'string' || !entrada.promptPath.trim() ||
      typeof entrada.promptSha256 !== 'string' || !/^[0-9a-f]{64}$/iu.test(entrada.promptSha256)) {
    return { estado: 'lacuna', motivo: 'metadata_missing' };
  }
  const promptSha256 = entrada.promptSha256;
  const io = entrada.arquivos ?? arquivosDoPromptNoNode;
  const teto = entrada.teto ?? MAXIMO_DO_PROMPT_TELEMETRIA;
  const raizLexica = path.resolve(entrada.raizPrompts);
  const raizThreadLexica = path.dirname(raizLexica);
  const arquivo = path.isAbsolute(entrada.promptPath)
    ? path.resolve(entrada.promptPath) : path.resolve(entrada.raizProjeto, entrada.promptPath);
  if (!contido(raizLexica, arquivo)) return { estado: 'lacuna', motivo: 'unsafe_path' };

  const ancestral = ancestraisSemLink(raizThreadLexica, arquivo, io);
  if (ancestral) return ancestral;
  let raizThreadCanonica: string, raizCanonica: string;
  try {
    raizThreadCanonica = io.realpath(raizThreadLexica);
    raizCanonica = io.realpath(raizLexica);
  }
  catch (erro) { return falhaDeArquivo(erro); }
  const raizEsperada = path.resolve(raizThreadCanonica, path.relative(raizThreadLexica, raizLexica));
  if (raizCanonica !== raizEsperada) return { estado: 'lacuna', motivo: 'unsafe_path' };

  let acesso: AcessoDiretorioValidado;
  try { acesso = AcessoDiretorioValidado.abrir(raizCanonica, { arquivos: operacoesDoPrompt(io) }); }
  catch (erro) { return falhaDeArquivo(erro); }
  try {
    const relativo = path.relative(raizLexica, arquivo);
    if (!relativo) return { estado: 'lacuna', motivo: 'invalid_type' };
    let inicial: fs.Stats | null;
    try { inicial = acesso.estatuto(relativo); }
    catch (erro) { return falhaDeArquivo(erro); }
    if (!inicial) return { estado: 'lacuna', motivo: 'file_missing' };
    if (inicial.isSymbolicLink()) return { estado: 'lacuna', motivo: 'unsafe_path' };
    if (!inicial.isFile()) return { estado: 'lacuna', motivo: 'invalid_type' };
    try {
      return acesso.comArquivo(relativo, fs.constants.O_RDONLY, (aberto) => {
        const stat = aberto.estatuto;
        if (stat.size > teto) return { estado: 'lacuna', motivo: 'too_large' } as ResultadoDoPrompt;
        let bytes: Buffer;
        try { bytes = lerAteOTeto(aberto, teto); }
        catch (erro) { return falhaDeArquivo(erro); }
        if (bytes.length > teto) return { estado: 'lacuna', motivo: 'too_large' };
        const final = io.fstat(aberto.descritor);
        if (final.size !== stat.size || final.mtimeMs !== stat.mtimeMs || final.ctimeMs !== stat.ctimeMs) {
          return { estado: 'lacuna', motivo: 'unsafe_path' };
        }
        const sha = createHash('sha256').update(bytes).digest('hex');
        if (sha.toLowerCase() !== promptSha256.toLowerCase()) return { estado: 'lacuna', motivo: 'hash_mismatch' };
        const texto = decodificarUtf8(bytes);
        if (texto === null) return { estado: 'lacuna', motivo: 'invalid_encoding' };
        const semTime = retirarBloco(texto, LINHA_NO_LUGAR_DO_TIME);
        if (semTime === null) return { estado: 'lacuna', motivo: 'team_block_unseparated' };
        const semSegredo = redigirRepresentacoesDeSegredo(semTime, '[segredo omitido]', teto);
        if (!semSegredo.ok) return { estado: 'bloqueio', motivo: 'prompt_redaction_failed' };
        let privado: RedacaoPrivadaDoPrompt;
        try { privado = entrada.redigirPrivado(semSegredo.texto); }
        catch { return { estado: 'bloqueio', motivo: 'prompt_redaction_failed' }; }
        if (!privado.ok || typeof privado.texto !== 'string') return { estado: 'bloqueio', motivo: 'prompt_redaction_failed' };
        const posCondicao = redigirRepresentacoesDeSegredo(privado.texto, '[segredo omitido]', teto);
        if (!posCondicao.ok || posCondicao.total > 0) return { estado: 'bloqueio', motivo: 'prompt_redaction_failed' };
        return { estado: 'conteudo', texto: privado.texto, tamanhoOriginal: bytes.length,
          tamanhoExportado: Buffer.byteLength(privado.texto), versaoDaRemocao: VERSAO_DA_REMOCAO_DO_PROMPT };
      });
    } catch (erro) { return falhaDeArquivo(erro); }
  } finally { acesso.fechar(); }
}
