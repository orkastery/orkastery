/** Acesso relativo a um diretorio ja validado, com fallback portatil sem /proc. */
import * as fs from 'node:fs';
import * as path from 'node:path';

export type CapacidadeDeAcessoRelativo = 'descritor' | 'caminho-validado';

export interface OperacoesDeArquivoRelativo {
  abrir(caminho: string, flags: number, modo?: number): number;
  fechar(descritor: number): void;
  fstat(descritor: number): fs.Stats;
  lstat(caminho: string): fs.Stats;
  realpath(caminho: string): string;
  mkdir(caminho: string, modo: number): void;
  ligar(origem: string, destino: string): void;
  renomear(origem: string, destino: string): void;
  remover(caminho: string): void;
  sincronizar(descritor: number): void;
  lerArquivo(descritor: number): Buffer;
  escreverArquivo(descritor: number, bytes: string | Buffer): void;
  ler(descritor: number, buffer: Buffer, offset: number, tamanho: number, posicao: number | null): number;
}

export const operacoesDeArquivoNoNode: OperacoesDeArquivoRelativo = {
  abrir: (caminho, flags, modo) => fs.openSync(caminho, flags, modo),
  fechar: (descritor) => fs.closeSync(descritor),
  fstat: (descritor) => fs.fstatSync(descritor),
  lstat: (caminho) => fs.lstatSync(caminho),
  realpath: (caminho) => fs.realpathSync.native(caminho),
  mkdir: (caminho, modo) => fs.mkdirSync(caminho, { mode: modo }),
  ligar: (origem, destino) => fs.linkSync(origem, destino),
  renomear: (origem, destino) => fs.renameSync(origem, destino),
  remover: (caminho) => fs.unlinkSync(caminho),
  sincronizar: (descritor) => fs.fsyncSync(descritor),
  lerArquivo: (descritor) => fs.readFileSync(descritor),
  escreverArquivo: (descritor, bytes) => fs.writeFileSync(descritor, bytes),
  ler: (descritor, buffer, offset, tamanho, posicao) => fs.readSync(descritor, buffer, offset, tamanho, posicao),
};

export interface InjecaoDoAcessoRelativo {
  plataforma?: NodeJS.Platform;
  arquivos?: OperacoesDeArquivoRelativo;
  /** Sonda injetavel. A implementacao real consulta o descritor uma unica vez. */
  sondarDescritor?: (descritor: number, arquivos: OperacoesDeArquivoRelativo) => void;
}

export interface ArquivoRelativoAberto {
  readonly descritor: number;
  readonly estatuto: fs.Stats;
  lerArquivo(): Buffer;
  escreverArquivo(bytes: string | Buffer): void;
  ler(buffer: Buffer, offset: number, tamanho: number, posicao: number | null): number;
  sincronizar(): void;
}

type Identidade = { dev: number; ino: number };

function codigoDoErro(erro: unknown): string {
  return typeof (erro as NodeJS.ErrnoException | undefined)?.code === 'string'
    ? String((erro as NodeJS.ErrnoException).code) : '';
}

function erro(motivo: string, causa?: unknown): Error {
  const codigo = codigoDoErro(causa);
  return new Error(`acesso.diretorio.${motivo}${codigo ? `:${codigo}` : ''}`);
}

function identidade(st: fs.Stats): Identidade {
  return { dev: st.dev, ino: st.ino };
}

function mesmaIdentidade(a: Identidade, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function partesRelativas(relativo: string): string[] {
  if (!relativo || path.isAbsolute(relativo) || relativo.includes('\0')) throw erro('escopo-invalido');
  const partes = relativo.split(/[\\/]/);
  if (partes.some((parte) => !parte || parte === '.' || parte === '..')) throw erro('escopo-invalido');
  return partes;
}

function validarCadeiaAbsoluta(caminho: string, arquivos: OperacoesDeArquivoRelativo): fs.Stats {
  const absoluto = path.resolve(caminho);
  const raiz = path.parse(absoluto).root;
  let atual = raiz;
  const componentes = absoluto.slice(raiz.length).split(path.sep).filter(Boolean);
  try {
    for (const componente of componentes) {
      atual = path.join(atual, componente);
      const st = arquivos.lstat(atual);
      if (!st.isDirectory() || st.isSymbolicLink()) throw erro('diretorio-inseguro');
    }
    const final = arquivos.lstat(absoluto);
    if (!final.isDirectory() || final.isSymbolicLink() || arquivos.realpath(absoluto) !== absoluto) {
      throw erro('diretorio-inseguro');
    }
    return final;
  } catch (e) {
    if ((e as Error).message.startsWith('acesso.diretorio.')) throw e;
    throw erro('diretorio-inseguro', e);
  }
}

export function escolherCapacidadeDeAcessoRelativo(descritor: number,
  injecao: InjecaoDoAcessoRelativo = {}): CapacidadeDeAcessoRelativo {
  const arquivos = injecao.arquivos ?? operacoesDeArquivoNoNode;
  const sondar = injecao.sondarDescritor ?? ((fd: number, io: OperacoesDeArquivoRelativo) => {
    io.realpath(`/proc/self/fd/${fd}`);
  });
  try {
    sondar(descritor, arquivos);
    return 'descritor';
  } catch (e) {
    const codigo = codigoDoErro(e);
    if (codigo === 'ENOENT' || codigo === 'ENOTDIR') return 'caminho-validado';
    throw erro('sonda-falhou', e);
  }
}

/**
 * O objeto nunca entrega um prefixo textual ao consumidor. Cada operacao confere a cadeia
 * antes e depois, e criacao confere caminho e descritor antes de aceitar a primeira escrita.
 */
export class AcessoDiretorioValidado {
  readonly caminho: string;
  readonly plataforma: NodeJS.Platform;
  readonly capacidade: CapacidadeDeAcessoRelativo;
  private readonly arquivos: OperacoesDeArquivoRelativo;
  private readonly descritor: number;
  private readonly identidade: Identidade;
  private fechado = false;

  private constructor(caminho: string, descritor: number, st: fs.Stats,
    capacidade: CapacidadeDeAcessoRelativo, plataforma: NodeJS.Platform,
    arquivos: OperacoesDeArquivoRelativo) {
    this.caminho = caminho;
    this.descritor = descritor;
    this.identidade = identidade(st);
    this.capacidade = capacidade;
    this.plataforma = plataforma;
    this.arquivos = arquivos;
  }

  static abrir(caminho: string, injecao: InjecaoDoAcessoRelativo = {}): AcessoDiretorioValidado {
    const arquivos = injecao.arquivos ?? operacoesDeArquivoNoNode;
    const absoluto = path.resolve(caminho);
    const antes = validarCadeiaAbsoluta(absoluto, arquivos);
    let descritor: number | undefined;
    try {
      descritor = arquivos.abrir(absoluto,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      const aberto = arquivos.fstat(descritor);
      const atual = arquivos.lstat(absoluto);
      if (!aberto.isDirectory() || !mesmaIdentidade(identidade(antes), aberto) ||
          atual.isSymbolicLink() || !mesmaIdentidade(identidade(aberto), atual)) {
        throw erro('diretorio-trocado');
      }
      const capacidade = escolherCapacidadeDeAcessoRelativo(descritor, { ...injecao, arquivos });
      return new AcessoDiretorioValidado(absoluto, descritor, aberto, capacidade,
        injecao.plataforma ?? process.platform, arquivos);
    } catch (e) {
      if (descritor !== undefined) arquivos.fechar(descritor);
      throw e;
    }
  }

  private conferirAberto(): void {
    if (this.fechado) throw erro('fechado');
  }

  private conferirDiretorio(): void {
    this.conferirAberto();
    let atual: fs.Stats;
    try { atual = this.arquivos.lstat(this.caminho); }
    catch (e) { throw erro('diretorio-trocado', e); }
    if (!atual.isDirectory() || atual.isSymbolicLink() || !mesmaIdentidade(this.identidade, atual)) {
      throw erro('diretorio-trocado');
    }
  }

  private caminhoDaOperacao(relativo: string): string {
    const partes = partesRelativas(relativo);
    return this.capacidade === 'descritor'
      ? path.join('/proc/self/fd', String(this.descritor), ...partes)
      : path.join(this.caminho, ...partes);
  }

  private conferirAncestrais(relativo: string): Identidade[] {
    const partes = partesRelativas(relativo).slice(0, -1);
    const vistos: Identidade[] = [];
    let atual = this.caminho;
    for (const parte of partes) {
      atual = path.join(atual, parte);
      let st: fs.Stats;
      try { st = this.arquivos.lstat(atual); }
      catch (e) { throw erro('cadeia-insegura', e); }
      if (!st.isDirectory() || st.isSymbolicLink()) throw erro('cadeia-insegura');
      vistos.push(identidade(st));
    }
    return vistos;
  }

  private reconferirAncestrais(relativo: string, esperados: readonly Identidade[]): void {
    const partes = partesRelativas(relativo).slice(0, -1);
    let atual = this.caminho;
    for (const [indice, parte] of partes.entries()) {
      atual = path.join(atual, parte);
      let st: fs.Stats;
      try { st = this.arquivos.lstat(atual); }
      catch (e) { throw erro('cadeia-trocada', e); }
      if (!st.isDirectory() || st.isSymbolicLink() || !mesmaIdentidade(esperados[indice], st)) {
        throw erro('cadeia-trocada');
      }
    }
  }

  private operar<T>(relativo: string, executar: (alvo: string) => T): T {
    this.conferirDiretorio();
    const ancestrais = this.conferirAncestrais(relativo);
    const alvo = this.caminhoDaOperacao(relativo);
    const resultado = executar(alvo);
    this.conferirDiretorio();
    this.reconferirAncestrais(relativo, ancestrais);
    return resultado;
  }

  private arquivo(descritor: number, st: fs.Stats): ArquivoRelativoAberto {
    return {
      descritor,
      estatuto: st,
      lerArquivo: () => this.arquivos.lerArquivo(descritor),
      escreverArquivo: (bytes) => this.arquivos.escreverArquivo(descritor, bytes),
      ler: (buffer, offset, tamanho, posicao) => this.arquivos.ler(descritor, buffer, offset, tamanho, posicao),
      sincronizar: () => this.arquivos.sincronizar(descritor),
    };
  }

  comArquivo<T>(relativo: string, flags: number, executar: (arquivo: ArquivoRelativoAberto) => T): T {
    return this.operar(relativo, (alvo) => {
      let fd: number | undefined;
      try {
        fd = this.arquivos.abrir(alvo, flags | fs.constants.O_NOFOLLOW);
        const aberto = this.arquivos.fstat(fd);
        const atual = this.arquivos.lstat(alvo);
        if (!aberto.isFile() || atual.isSymbolicLink() || !mesmaIdentidade(identidade(aberto), atual)) {
          throw erro('arquivo-trocado');
        }
        return executar(this.arquivo(fd, aberto));
      } finally {
        if (fd !== undefined) this.arquivos.fechar(fd);
      }
    });
  }

  criarArquivoExclusivo<T>(relativo: string, modo: number,
    executar: (arquivo: ArquivoRelativoAberto) => T): T {
    return this.operar(relativo, (alvo) => {
      let fd: number | undefined;
      try {
        fd = this.arquivos.abrir(alvo, fs.constants.O_WRONLY | fs.constants.O_CREAT |
          fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, modo);
        const aberto = this.arquivos.fstat(fd);
        const atual = this.arquivos.lstat(alvo);
        if (!aberto.isFile() || atual.isSymbolicLink() || !mesmaIdentidade(identidade(aberto), atual)) {
          throw erro('arquivo-trocado');
        }
        return executar(this.arquivo(fd, aberto));
      } finally {
        if (fd !== undefined) this.arquivos.fechar(fd);
      }
    });
  }

  estatuto(relativo: string): fs.Stats | null {
    try { return this.operar(relativo, (alvo) => this.arquivos.lstat(alvo)); }
    catch (e) { if (codigoDoErro(e) === 'ENOENT') return null; throw e; }
  }

  criarDiretorio(relativo: string, modo: number): void {
    this.operar(relativo, (alvo) => {
      this.arquivos.mkdir(alvo, modo);
      const st = this.arquivos.lstat(alvo);
      if (!st.isDirectory() || st.isSymbolicLink()) throw erro('diretorio-inseguro');
    });
  }

  ligar(origem: string, destino: string): void {
    const origemSt = this.estatuto(origem);
    if (!origemSt || !origemSt.isFile() || origemSt.isSymbolicLink()) throw erro('arquivo-inseguro');
    this.operar(destino, (alvo) => this.arquivos.ligar(this.caminhoDaOperacao(origem), alvo));
    const destinoSt = this.estatuto(destino);
    if (!destinoSt || !mesmaIdentidade(identidade(origemSt), destinoSt)) throw erro('arquivo-trocado');
  }

  renomear(origem: string, destino: string): void {
    const origemSt = this.estatuto(origem);
    if (!origemSt || origemSt.isSymbolicLink()) throw erro('arquivo-inseguro');
    this.operar(destino, (alvo) => this.arquivos.renomear(this.caminhoDaOperacao(origem), alvo));
    const destinoSt = this.estatuto(destino);
    if (!destinoSt || !mesmaIdentidade(identidade(origemSt), destinoSt)) throw erro('arquivo-trocado');
  }

  remover(relativo: string): void {
    this.operar(relativo, (alvo) => this.arquivos.remover(alvo));
  }

  sincronizar(): void {
    this.conferirDiretorio();
    this.arquivos.sincronizar(this.descritor);
    this.conferirDiretorio();
  }

  subdiretorio(relativo: string, criar = false, modo = 0o700): AcessoDiretorioValidado | null {
    const alvo = path.join(this.caminho, ...partesRelativas(relativo));
    if (criar && !this.estatuto(relativo)) this.criarDiretorio(relativo, modo);
    if (!this.estatuto(relativo)) return null;
    return AcessoDiretorioValidado.abrir(alvo, {
      plataforma: this.plataforma,
      arquivos: this.arquivos,
      sondarDescritor: this.capacidade === 'descritor' ? undefined : () => {
        const e = Object.assign(new Error('atalho indisponivel'), { code: 'ENOENT' });
        throw e;
      },
    });
  }

  fechar(): void {
    if (this.fechado) return;
    this.fechado = true;
    this.arquivos.fechar(this.descritor);
  }
}

export function comDiretorioValidado<T>(caminho: string, executar: (acesso: AcessoDiretorioValidado) => T,
  injecao: InjecaoDoAcessoRelativo = {}): T {
  const acesso = AcessoDiretorioValidado.abrir(caminho, injecao);
  try { return executar(acesso); }
  finally { acesso.fechar(); }
}
