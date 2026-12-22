/**
 * I-53 (RM-037, P6): o lint do comando de claim.
 *
 * A claim C48 foi para o bundle rodando a suite inteira do npm e derrubou 33m57s de CI no runner
 * hospedado. O conhecimento existia; faltava a regra no lugar certo. Ela mora aqui, pura e sem
 * disco, e e lida em dois pontos com severidades diferentes (D14 do PLAN da I-37):
 *
 *   regra                        `claims add`   `ci prepare`
 *   (a) suite inteira do npm     avisa          RECUSA (so em claim nascida sob a regra)
 *   (b1) SHA intermediario       avisa          avisa
 *   (b2) contagem de commits     avisa          avisa
 *
 * Toda claim nova nasce com `lint` (vazio quando nada casou) e `regrasDoLint` (o conjunto avaliado).
 * A marca `regrasDoLint` separa a claim nascida sob uma regra da claim antiga: a antiga so recebe
 * aviso, porque corrigir claim de thread alheia e mexer em estado de quem nao pediu (D16). Nada de
 * data de corte no codigo.
 */

import { AchadoDoLint, RegraDoLint } from './types';
import { msg, textoDoCatalogo } from './locale';

export type { AchadoDoLint, RegraDoLint };

/**
 * A correcao que vai ao `claims.jsonl` com o achado: dado gravado, sempre em pt-BR. Fatia 2 do ensaio da 0.5.0 (P6): ela
 * vale para qualquer projeto. RM-061 (F3b): o texto mora no catalogo (`claims.correcoesDoLint`), e a impressao do
 * `claims add` a mostra no locale do comando, pela regra.
 */
const CORRECAO: Record<Exclude<RegraDoLint, 'ref-local-do-ramo-base'>, string> = {
  'suite-inteira': msg('pt-BR').claims.correcoesDoLint['suite-inteira'],
  'sha-intermediario': msg('pt-BR').claims.correcoesDoLint['sha-intermediario'],
  'contagem-de-commits': msg('pt-BR').claims.correcoesDoLint['contagem-de-commits'],
  'binario-rg': msg('pt-BR').claims.correcoesDoLint['binario-rg'],
  'ork-fora-do-path': msg('pt-BR').claims.correcoesDoLint['ork-fora-do-path'],
  'estado-local': msg('pt-BR').claims.correcoesDoLint['estado-local'],
  'aspas-escapadas': msg('pt-BR').claims.correcoesDoLint['aspas-escapadas'],
  'contexto-artificial': msg('pt-BR').claims.correcoesDoLint['contexto-artificial'],
  'artefato-de-fechamento': msg('pt-BR').claims.correcoesDoLint['artefato-de-fechamento'],
};

/** RM-079 F2 (D7): a marca persistida na claim enumera o conjunto realmente avaliado. */
export const REGRAS_DO_LINT_DE_CLAIM: readonly RegraDoLint[] = [
  'suite-inteira', 'sha-intermediario', 'contagem-de-commits', 'binario-rg', 'ork-fora-do-path',
  'estado-local', 'aspas-escapadas', 'contexto-artificial', 'artefato-de-fechamento',
  'ref-local-do-ramo-base',
];

/** RM-037: estes achados tornam uma claim nova inexequivel no checkout do runner. */
export const REGRAS_FATAIS_DE_CLAIM = new Set<RegraDoLint>([
  'binario-rg', 'ork-fora-do-path', 'estado-local', 'aspas-escapadas', 'ref-local-do-ramo-base',
]);

export function regraFatalDeClaim(regra: RegraDoLint): boolean {
  return REGRAS_FATAIS_DE_CLAIM.has(regra);
}

/**
 * (a) `npm [--prefix <dir>] [run] test` sem subcomando (`test:ci` nao casa) e sem arquivos
 * nomeados depois de `--` (o comando que nomeia `.test.ts`/`.js` depois de `--` e focado).
 */
const SUITE_INTEIRA = /\bnpm\s+(?:(?:--prefix|-C)\s+\S+\s+)?(?:run\s+|run-script\s+)?test(?![\w:.-])(?!\s+--\s+\S*\.test\.(?:ts|js|mjs|cjs|tsx)\b)/;

/** (b1) Hash de 7 a 40 hex com letra e digito, em comando que cita `git`. */
const HASH = /\b[0-9a-f]{7,40}\b/g;
const SO_ANCESTRALIDADE = /merge-base\s+--is-ancestor\s+\S+\s+\S+/g;

/** (b2) Contagem de commits comparada a um numero. */
const CONTAGEM = /rev-list\s+(?:[^|;&]*\s)?--count\b|\bgit\s+log\b[^|;&]*\|\s*wc\s+-l\b/;
const COMPARACAO = /-(?:eq|ne|gt|lt|ge|le)\s+['"]?\d|[^=!<>]==?\s*['"]?\d|grep\s+-(?:q?x|xq)\s+['"]?\d/;

/** RM-079: execucao isolada que reconstrói contexto do produto dentro da propria claim. */
const NODE_EVAL = /\bnode\b[^;&|]*(?:\s-e\b|\s--eval\b)/;
const PARSER_DE_AST = /\b(?:@babel\/parser|acorn|esprima|recast|ts-morph|typescript)\b|\b(?:createSourceFile|parseExpression|parseScript|parseModule)\s*\(/;
const EXECUCAO_ARTIFICIAL = /\brunIn(?:Context|NewContext|ThisContext)\s*\(|\bnew\s+Function\s*\(/;

/** Artefatos produzidos pelo proprio fechamento nao podem ser a fonte circular da claim. */
const ARTEFATO_DE_FECHAMENTO = /(?:^|[\s"'=])((?:\.\/)?\.ork-ci\/[\w./-]+\.json|(?:\.\/)?docs\/check\.md|(?:\.\/)?pr-body\.md|(?:\.\/)?(?:POSTMORTEM|MASTER)\.(?:json|md))(?=$|[\s"'])/;

/** Executavel em posicao de comando, no inicio ou depois de um operador do shell. */
function executavelDireto(comando: string, nome: string): RegExpExecArray | null {
  return new RegExp(`(?:^|&&|\\|\\||[;|(])\\s*(?:command\\s+|env\\s+)?(${nome})(?=\\s|$)`).exec(comando);
}

interface TokenDoShell { valor: string; substituicoes: string[] }

/** Le o corpo de `$(...)` sem executar, preservando aninhamento e aspas internas. */
function lerSubstituicao(comando: string, inicio: number): { corpo: string; fim: number } | null {
  let profundidade = 1, aspas: string | null = null;
  for (let i = inicio; i < comando.length; i++) {
    const c = comando[i];
    if (aspas) {
      if (c === aspas) aspas = null;
      else if (c === '\\' && aspas === '"') i++;
      continue;
    }
    if (c === '"' || c === "'") { aspas = c; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '(') profundidade++;
    else if (c === ')' && --profundidade === 0) return { corpo: comando.slice(inicio, i), fim: i };
  }
  return null;
}

/** Lexer pequeno: separa argumentos e operadores e conserva quais substituicoes o shell executa. */
function segmentosDoComando(comando: string): TokenDoShell[][] {
  const segmentos: TokenDoShell[][] = [];
  let atual: TokenDoShell[] = [], token = '', substituicoes: string[] = [], aspas: string | null = null;
  const fecharToken = () => {
    if (token) atual.push({ valor: token, substituicoes });
    token = '';
    substituicoes = [];
  };
  const fecharSegmento = () => { fecharToken(); if (atual.length) { segmentos.push(atual); atual = []; } };
  for (let i = 0; i < comando.length; i++) {
    const c = comando[i];
    if (aspas) {
      if (c === aspas) aspas = null;
      else if (c === '$' && comando[i + 1] === '(' && aspas === '"') {
        const lida = lerSubstituicao(comando, i + 2);
        if (lida) { token += `$(${lida.corpo})`; substituicoes.push(lida.corpo); i = lida.fim; }
        else token += c;
      }
      else if (c === '\\' && aspas === '"' && i + 1 < comando.length) token += comando[++i];
      else token += c;
      continue;
    }
    if (c === '"' || c === "'") { aspas = c; continue; }
    if (c === '$' && comando[i + 1] === '(') {
      const lida = lerSubstituicao(comando, i + 2);
      if (lida) { token += `$(${lida.corpo})`; substituicoes.push(lida.corpo); i = lida.fim; continue; }
    }
    if (/\s/.test(c)) { fecharToken(); continue; }
    if (';&|()'.includes(c)) { fecharSegmento(); continue; }
    if (c === '\\' && i + 1 < comando.length) token += comando[++i];
    else token += c;
  }
  fecharSegmento();
  return segmentos;
}

function indiceDoExecutavel(tokens: readonly TokenDoShell[]): number {
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i].valor) || tokens[i].valor === 'env' || tokens[i].valor === 'command')) i++;
  return i;
}

function executavelDoSegmento(tokens: readonly TokenDoShell[]): string | null {
  const token = tokens[indiceDoExecutavel(tokens)]?.valor;
  return token ? token.split('/').at(-1) ?? null : null;
}

/** Forma original mantida como unidade mutável M3: cobre a ref exata e intervalos. */
function refLocalDoRamoBasica(token: string, ramoBase: string): boolean {
  return token === ramoBase || token.startsWith(`${ramoBase}..`) || token.endsWith(`..${ramoBase}`);
}

function refLocalDoRamo(token: string, ramoBase: string): boolean {
  return refLocalDoRamoBasica(token, ramoBase)
    || [`${ramoBase}~`, `${ramoBase}^`, `${ramoBase}:`, `${ramoBase}@{`].some((prefixo) => token.startsWith(prefixo));
}

const SUBCOMANDOS_GIT_COM_REF = new Set([
  'diff', 'log', 'show', 'rev-list', 'merge-base', 'rev-parse', 'cat-file', 'ls-tree', 'diff-tree',
  'archive', 'describe', 'name-rev', 'shortlog', 'format-patch', 'range-diff', 'cherry', 'merge-tree',
  'show-ref', 'verify-commit', 'verify-tag',
]);
const SHELLS_COM_COMANDO = new Set(['sh', 'bash', 'dash', 'ksh', 'zsh']);

/** Segmentos cujo Git e executado, sem reanalisar texto citado por outro programa. */
function segmentosGitExecutados(segmento: readonly TokenDoShell[]): readonly TokenDoShell[][] {
  if (executavelDoSegmento(segmento) === 'git') return [segmento as TokenDoShell[]];
  return [];
}

/** Ref local do ramo-base em opcao de produto ou em argumento de um comando Git. */
function refLocalDoRamoBase(comando: string, ramoBase: string): string | null {
  for (const segmento of segmentosDoComando(comando)) {
    // O texto procurado e dado do grep, mesmo quando parece um comando ou uma opcao.
    const executavel = executavelDoSegmento(segmento);
    if (['grep', 'egrep', 'fgrep'].includes(executavel ?? '')) continue;
    for (let i = 0; i < segmento.length; i++) {
      const token = segmento[i].valor;
      if (token === '--base' && segmento[i + 1]?.valor === ramoBase || token === `--base=${ramoBase}`) return ramoBase;
    }
    if (SHELLS_COM_COMANDO.has(executavel ?? '')) {
      const inicio = indiceDoExecutavel(segmento) + 1;
      const flag = segmento.findIndex((token, i) => i >= inicio && /^-[A-Za-z]*c[A-Za-z]*$/.test(token.valor));
      const ref = flag >= 0 && segmento[flag + 1]
        ? refLocalDoRamoBase(segmento[flag + 1].valor, ramoBase) : null;
      if (ref) return ref;
    }
    for (const token of segmento) {
      for (const substituicao of token.substituicoes) {
        const ref = refLocalDoRamoBase(substituicao, ramoBase);
        if (ref) return ref;
      }
    }
    for (const tokens of segmentosGitExecutados(segmento)) {
      let sub = indiceDoExecutavel(tokens) + 1;
      while (sub < tokens.length && tokens[sub].valor.startsWith('-')) {
        sub += tokens[sub].valor === '-C' || tokens[sub].valor === '--git-dir' || tokens[sub].valor === '--work-tree' ? 2 : 1;
      }
      if (!SUBCOMANDOS_GIT_COM_REF.has(tokens[sub]?.valor ?? '')) continue;
      const separador = tokens.findIndex((token, i) => i > sub && token.valor === '--');
      const argumentos = tokens.slice(sub + 1, separador < 0 ? undefined : separador);
      const ref = argumentos.map((token) => token.valor).find((token) => refLocalDoRamo(token, ramoBase));
      if (ref) return ref;
    }
  }
  return null;
}

/**
 * RM-125 (issue #374): `SUITE_INTEIRA` olha texto, e o texto casa tambem quando e so dado, como o padrao de um `grep`.
 * O leitor abaixo monta a estrutura do comando do shell, e a analise so retira o achado quando nenhum programa executa o
 * texto. O que ela nao entende continua acusado.
 */
interface PalavraDoShell {
  valor: string;
  citada: boolean;
  /** Onde comeca o valor em `nome=valor`, ou -1. */
  valorEm: number;
  /** Corpos de `$(...)`, crase, `<(...)` e `>(...)`. */
  substituicoes: ListaDoShell[];
  /** Texto alternativo de `${nome:-texto}`. */
  alternativas: string[];
}
interface EtapaDoShell {
  palavras: PalavraDoShell[];
  /** Lista interna de grupo, subshell, `if` e laco. */
  corpo: ListaDoShell | null;
  /** Redirecionamentos de entrada. */
  entradas: PalavraDoShell[];
  /** Redirecionamentos de saida. */
  saidas: PalavraDoShell[];
  gravaArquivo: boolean;
}
/** Pipelines em ordem; cada um e a lista das suas etapas. */
type ListaDoShell = EtapaDoShell[][];

/** O comando que o leitor nao entende por inteiro. */
class ComandoInconclusivo extends Error {}

const NIVEL_MAXIMO = 8;
const REDIRECIONAMENTO = /(?:\d+(?=[<>]))?(&>>|&>|<<<|<<-?|<>|<&|<(?!\()|>>|>\||>&|>(?!\())/y;
const FIM_DO_BLOCO: Readonly<Record<string, string>> = { if: 'fi', while: 'done', until: 'done', for: 'done', select: 'done', '{': '}' };
const MEIO_DO_BLOCO = new Set(['then', 'else', 'elif', 'do']);
const SAIDA_SEM_ARQUIVO = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

function novaPalavra(): PalavraDoShell {
  return { valor: '', citada: false, valorEm: -1, substituicoes: [], alternativas: [] };
}

class LeitorDoShell {
  private pos = 0;

  constructor(private readonly texto: string) {}

  /** Le ate `fim`: `)`, uma palavra reservada ou, com null, o fim do texto. */
  lista(fim: string | null, nivel: number): ListaDoShell {
    if (nivel > NIVEL_MAXIMO) throw new ComandoInconclusivo();
    const lista: ListaDoShell = [];
    let etapas: EtapaDoShell[] = [], depoisDoPipe = false;
    const fechar = () => { if (etapas.length) lista.push(etapas); etapas = []; depoisDoPipe = false; };
    for (;;) {
      this.pularEspacos();
      const c = this.texto[this.pos], seguinte = this.texto[this.pos + 1];
      if (c === undefined || c === ')') {
        if (fim !== (c ?? null)) throw new ComandoInconclusivo();
        this.pos++;
        fechar();
        return lista;
      }
      if (c === '\n' && depoisDoPipe) { this.pos++; continue; }
      if (c === '\n' || c === ';') { this.pos++; fechar(); continue; }
      if (c === '&' && seguinte !== '>') { this.pos += seguinte === '&' ? 2 : 1; fechar(); continue; }
      if (c === '|') {
        this.pos += seguinte === '|' || seguinte === '&' ? 2 : 1;
        if (seguinte === '|') fechar();
        else depoisDoPipe = true;
        continue;
      }
      if (!depoisDoPipe) fechar();
      const etapa = this.etapa(fim, nivel);
      if (!etapa) { fechar(); return lista; }
      etapas.push(etapa);
      depoisDoPipe = false;
    }
  }

  /** Um comando simples ou um bloco, com os redirecionamentos dele; null quando a palavra lida fecha o bloco de fora. */
  private etapa(fim: string | null, nivel: number, palavras: PalavraDoShell[] = []): EtapaDoShell | null {
    const etapa: EtapaDoShell = { palavras, corpo: null, entradas: [], saidas: [], gravaArquivo: false };
    for (;;) {
      this.pularEspacos();
      if (this.redirecionamento(etapa, nivel)) continue;
      const c = this.texto[this.pos];
      if (c === undefined || '\n;|&)'.includes(c) || etapa.corpo) return etapa;
      if (c === '(') {
        if (palavras.length) throw new ComandoInconclusivo();
        this.pos++;
        etapa.corpo = this.lista(')', nivel + 1);
        continue;
      }
      const palavra = this.palavra(nivel);
      if (palavras.length || palavra.citada) { palavras.push(palavra); continue; }
      const { valor } = palavra;
      if (valor === '!') continue;
      if (valor === fim) return null;
      if (MEIO_DO_BLOCO.has(valor) && (fim === 'fi' || fim === 'done')) continue;
      if (MEIO_DO_BLOCO.has(valor) || ['fi', 'done', '}', 'case', 'esac', 'function'].includes(valor)) throw new ComandoInconclusivo();
      if (Object.hasOwn(FIM_DO_BLOCO, valor)) {
        // O cabecalho do laco guarda os valores numa variavel: entra como um comando proprio.
        const cabecalho = valor === 'for' || valor === 'select' ? this.etapa(null, nivel, [palavra]) : null;
        etapa.corpo = this.lista(FIM_DO_BLOCO[valor], nivel + 1);
        if (cabecalho) etapa.corpo.unshift([cabecalho]);
        continue;
      }
      palavras.push(palavra);
      if (valor === '[[') this.condicao(palavras, nivel);
    }
  }

  /** Dentro de `[[ ]]`, os operadores do shell sao palavras. */
  private condicao(palavras: PalavraDoShell[], nivel: number): void {
    for (;;) {
      while (/\s/.test(this.texto[this.pos] ?? '')) this.pos++;
      const c = this.texto[this.pos];
      if (c === undefined) throw new ComandoInconclusivo();
      const substituicao = (c === '<' || c === '>') && this.texto[this.pos + 1] === '(';
      if ('()<>;&|'.includes(c) && !substituicao) { palavras.push({ ...novaPalavra(), valor: c }); this.pos++; continue; }
      const palavra = this.palavra(nivel);
      palavras.push(palavra);
      if (palavra.valor === ']]' && !palavra.citada) return;
    }
  }

  private pularEspacos(): void {
    for (;;) {
      const c = this.texto[this.pos];
      if (c === '#') { while (this.pos < this.texto.length && this.texto[this.pos] !== '\n') this.pos++; return; }
      if (c === '\\' && this.texto[this.pos + 1] === '\n') this.pos += 2;
      else if (c !== undefined && c !== '\n' && /\s/.test(c)) this.pos++;
      else return;
    }
  }

  private redirecionamento(etapa: EtapaDoShell, nivel: number): boolean {
    REDIRECIONAMENTO.lastIndex = this.pos;
    const operador = REDIRECIONAMENTO.exec(this.texto)?.[1];
    if (!operador) return false;
    // O documento embutido tem outra gramatica.
    if (operador === '<<' || operador === '<<-') throw new ComandoInconclusivo();
    this.pos = REDIRECIONAMENTO.lastIndex;
    this.pularEspacos();
    const inicio = this.pos, alvo = this.palavra(nivel);
    if (this.pos === inicio) throw new ComandoInconclusivo();
    if (!operador.includes('>')) { etapa.entradas.push(alvo); return true; }
    etapa.saidas.push(alvo);
    const descritor = operador.endsWith('&') && /^(?:\d+-?|-)$/.test(alvo.valor);
    if (!descritor && !SAIDA_SEM_ARQUIVO.has(alvo.valor)) etapa.gravaArquivo = true;
    return true;
  }

  private palavra(nivel: number): PalavraDoShell {
    const p = novaPalavra();
    for (;;) {
      const c = this.texto[this.pos], seguinte = this.texto[this.pos + 1];
      if (c === undefined || /\s/.test(c) || ';&|()'.includes(c)) return p;
      if (c === '<' || c === '>') {
        if (seguinte !== '(') return p;
        this.pos += 2;
        this.substituicao(p, this.lista(')', nivel + 1));
      } else if (c === '=' && p.valorEm < 0 && !p.citada && /^[\w-]+\+?$/.test(p.valor)) {
        p.valor += c;
        p.valorEm = p.valor.length;
        this.pos++;
      } else this.trecho(p, nivel, false);
    }
  }

  /** Le um caractere, uma citacao ou uma expansao, dentro ou fora de aspas duplas. */
  private trecho(p: PalavraDoShell, nivel: number, emAspas: boolean): void {
    const c = this.texto[this.pos], seguinte = this.texto[this.pos + 1];
    if (c === undefined) throw new ComandoInconclusivo();
    if (c === '\\' && seguinte !== undefined) {
      this.pos += 2;
      if (seguinte === '\n') return;
      p.citada = true;
      p.valor += emAspas && !'$`"\\'.includes(seguinte) ? c + seguinte : seguinte;
    } else if (c === '"' && !emAspas) {
      this.pos++;
      p.citada = true;
      while (this.texto[this.pos] !== '"') this.trecho(p, nivel, true);
      this.pos++;
    } else if (c === "'" && !emAspas) {
      const fim = this.texto.indexOf("'", this.pos + 1);
      if (fim < 0) throw new ComandoInconclusivo();
      p.citada = true;
      p.valor += this.texto.slice(this.pos + 1, fim);
      this.pos = fim + 1;
    } else if (c === '$' && seguinte === "'" && !emAspas) this.citacaoAnsi(p);
    else if (c === '$' && seguinte === '"' && !emAspas) this.pos++;
    else if (c === '$' && seguinte === '(') {
      this.pos += 2;
      this.substituicao(p, this.lista(')', nivel + 1));
    } else if (c === '$' && seguinte === '{') this.expansao(p, nivel + 1, emAspas);
    else if (c === '`') this.crase(p, nivel, emAspas);
    else { p.valor += c; this.pos++; }
  }

  private substituicao(p: PalavraDoShell, lista: ListaDoShell): void {
    p.substituicoes.push(lista);
    p.valor += '$()';
  }

  private crase(p: PalavraDoShell, nivel: number, emAspas: boolean): void {
    let corpo = '';
    for (this.pos++; this.texto[this.pos] !== '`'; this.pos++) {
      const c = this.texto[this.pos], seguinte = this.texto[this.pos + 1];
      if (c === undefined) throw new ComandoInconclusivo();
      if (c === '\\' && seguinte !== undefined && ('$`\\'.includes(seguinte) || emAspas && seguinte === '"')) {
        corpo += seguinte;
        this.pos++;
      } else corpo += c;
    }
    this.pos++;
    this.substituicao(p, new LeitorDoShell(corpo).lista(null, nivel + 1));
  }

  /** `$'...'`: so as fugas que mudam a separacao das palavras. */
  private citacaoAnsi(p: PalavraDoShell): void {
    p.citada = true;
    for (this.pos += 2; this.texto[this.pos] !== "'"; this.pos++) {
      const c = this.texto[this.pos];
      if (c === undefined) throw new ComandoInconclusivo();
      if (c !== '\\') { p.valor += c; continue; }
      const fuga = this.texto[++this.pos] ?? '';
      p.valor += fuga === 'n' ? '\n' : fuga === 't' ? '\t' : `'"\\`.includes(fuga) ? fuga : c + fuga;
    }
    this.pos++;
  }

  private expansao(p: PalavraDoShell, nivel: number, emAspas: boolean): void {
    if (nivel > NIVEL_MAXIMO) throw new ComandoInconclusivo();
    const interior = novaPalavra();
    this.pos += 2;
    while (this.texto[this.pos] !== '}') this.trecho(interior, nivel, emAspas);
    this.pos++;
    p.substituicoes.push(...interior.substituicoes);
    p.alternativas.push(interior.valor.replace(/^[^:=+?-]*:?[=+?-]/, ''), ...interior.alternativas);
    p.valor += '${}';
  }
}

/** Programas cujos argumentos sao dados: nenhum deles executa o texto que recebe. */
const PROGRAMAS_DE_TEXTO = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'jq', 'echo', 'printf', 'test', '[', '[[', 'cat', 'wc', 'head', 'tail', 'cut', 'tr',
]);

/** Programas que executam o comando dos proprios argumentos, com as opcoes que exigem valor na palavra seguinte. */
const PREFIXOS_DE_COMANDO = new Map<string, ReadonlySet<string>>([
  ['env', new Set(['-u', '--unset', '-C', '--chdir'])],
  ['command', new Set()],
  ['builtin', new Set()],
  ['exec', new Set(['-a'])],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['timeout', new Set(['-k', '--kill-after', '-s', '--signal'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['nohup', new Set()],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '--close-from'])],
  ['xargs', new Set(['-I', '-n', '--max-args', '-P', '--max-procs', '-L', '-d', '--delimiter', '-s', '--max-chars',
    '-a', '--arg-file', '-E'])],
  ['git', new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])],
]);

const ATRIBUICAO = /^[A-Za-z_]\w*\+?=/;

/** O programa do comando simples, depois de atribuicoes e prefixos, e a posicao dele. */
function programaDaEtapa(palavras: readonly PalavraDoShell[]): { nome: string; indice: number } {
  let i = 0;
  while (i < palavras.length) {
    const { valor, substituicoes } = palavras[i];
    if (ATRIBUICAO.test(valor)) { i++; continue; }
    const nome = substituicoes.length ? '' : valor.split('/').at(-1) ?? '';
    const exigemValor = PREFIXOS_DE_COMANDO.get(nome);
    if (!exigemValor) return { nome, indice: i };
    i++;
    while (palavras[i]?.valor.startsWith('-')) {
      const opcao = palavras[i].valor;
      i += exigemValor.has(opcao) ? 2 : 1;
      if (opcao === '--') break;
    }
    if (nome === 'timeout') i++;
    if (nome === 'git') return { nome: palavras[i]?.valor === 'grep' ? 'grep' : nome, indice: i };
  }
  return { nome: '', indice: i };
}

function etapaSoDeTexto(etapa: EtapaDoShell): boolean {
  if (etapa.corpo) return etapa.corpo.every((etapas) => etapas.every(etapaSoDeTexto));
  return PROGRAMAS_DE_TEXTO.has(programaDaEtapa(etapa.palavras).nome);
}

/** Marca de criacao de processo no codigo de um interpretador. */
const CRIA_PROCESSO = /exec|spawn|system|popen|subprocess|fork|child_process|`/i;
const OPCOES_COM_VALOR_DO_INTERPRETADOR = new Set(['-r', '--require', '--import', '-C', '--conditions', '-W', '-X']);

/** A posicao do codigo de `node -e` e de `python -c`, ou -1. */
function indiceDoCodigo(palavras: readonly PalavraDoShell[]): number {
  const { nome, indice } = programaDaEtapa(palavras);
  const opcoes = nome === 'node' ? ['-e', '--eval', '-p', '--print', '-pe'] : /^python[\d.]*$/.test(nome) ? ['-c'] : [];
  for (let i = indice + 1; opcoes.length && palavras[i]?.valor.startsWith('-'); i++) {
    if (opcoes.includes(palavras[i].valor)) return i + 1;
    if (OPCOES_COM_VALOR_DO_INTERPRETADOR.has(palavras[i].valor)) i++;
  }
  return -1;
}

/** Palavras que um programa pode executar: a chamada direta e cada argumento com espaco lido como comando. */
function palavrasExecutamSuite(
  palavras: readonly PalavraDoShell[], codigo: number, saidaSegue: boolean, nivel: number,
): boolean {
  // O espaco de dentro de uma palavra nao separa argumentos.
  if (SUITE_INTEIRA.test(palavras.map((p) => p.valor.replace(/\s/g, '"')).join(' '))) return true;
  return palavras.some((p, i) => {
    if (substituicaoExecutaSuite(p, true, nivel)) return true;
    if (p.alternativas.some((texto) => textoExecutaSuite(texto, saidaSegue, nivel + 1))) return true;
    if (i === codigo) return (saidaSegue || CRIA_PROCESSO.test(p.valor)) && SUITE_INTEIRA.test(p.valor);
    const argumento = p.valorEm < 0 ? p.valor : p.valor.slice(p.valorEm);
    return textoExecutaSuite(argumento, saidaSegue, nivel + 1);
  });
}

function substituicaoExecutaSuite(p: PalavraDoShell, saidaSegue: boolean, nivel: number): boolean {
  return p.substituicoes.some((lista) => listaExecutaSuite(lista, saidaSegue, nivel + 1));
}

/** `saidaSegue`: a saida desta etapa chega a quem pode executa-la, ou fica guardada para depois. */
function etapaExecutaSuite(etapa: EtapaDoShell, saidaSegue: boolean, nivel: number): boolean {
  const { palavras, corpo, entradas } = etapa;
  if (etapa.saidas.some((p) => substituicaoExecutaSuite(p, true, nivel))) return true;
  if (corpo) {
    if (listaExecutaSuite(corpo, saidaSegue, nivel + 1)) return true;
    return etapaSoDeTexto(etapa)
      ? entradas.some((p) => substituicaoExecutaSuite(p, saidaSegue, nivel))
      : palavrasExecutamSuite(entradas, -1, saidaSegue, nivel);
  }
  const { nome, indice } = programaDaEtapa(palavras);
  // `exec > arquivo` muda a saida de tudo o que vem depois.
  if (!nome && etapa.gravaArquivo && palavras.some((p) => p.valor === 'exec')) throw new ComandoInconclusivo();
  if (!PROGRAMAS_DE_TEXTO.has(nome)) {
    return palavrasExecutamSuite([...palavras, ...entradas], indiceDoCodigo(palavras), saidaSegue, nivel);
  }
  const dados = [...palavras.slice(indice + 1), ...entradas];
  const segue = saidaSegue || nome === 'printf' && (dados[0]?.valor.startsWith('-v') ?? false);
  if (segue && SUITE_INTEIRA.test(dados.flatMap((p) => [p.valor, ...p.alternativas]).join(' '))) return true;
  return dados.some((p) => substituicaoExecutaSuite(p, segue, nivel))
    || palavrasExecutamSuite(palavras.slice(0, indice), -1, saidaSegue, nivel);
}

function listaExecutaSuite(lista: ListaDoShell, saidaSegue: boolean, nivel: number): boolean {
  return lista.some((etapas) => {
    let haExecutorDepois = false, vaiParaArquivo = false;
    for (const etapa of [...etapas].reverse()) {
      vaiParaArquivo = vaiParaArquivo || etapa.gravaArquivo;
      if (etapaExecutaSuite(etapa, saidaSegue || haExecutorDepois || vaiParaArquivo, nivel)) return true;
      haExecutorDepois = haExecutorDepois || !etapaSoDeTexto(etapa);
    }
    return false;
  });
}

function textoExecutaSuite(texto: string, saidaSegue: boolean, nivel: number): boolean {
  return SUITE_INTEIRA.test(texto) && listaExecutaSuite(new LeitorDoShell(texto).lista(null, nivel), saidaSegue, nivel);
}

/** A regra (a): o comando executa a suite, ou a analise nao consegue dizer que nao executa. */
function comandoExecutaSuite(comando: string): boolean {
  try {
    return textoExecutaSuite(comando, false, 0);
  } catch {
    return true;
  }
}

export function analisarComando(comando: string, ramoBase?: string): AchadoDoLint[] {
  const achados: AchadoDoLint[] = [];
  const rg = executavelDireto(comando, 'rg');
  if (rg) achados.push({ regra: 'binario-rg', trecho: rg[1], correcao: CORRECAO['binario-rg'] });

  const ork = executavelDireto(comando, 'ork');
  if (ork) achados.push({ regra: 'ork-fora-do-path', trecho: ork[1], correcao: CORRECAO['ork-fora-do-path'] });

  const estado = /(?:^|[\s"'=])((?:\.\/)?\.orkastery(?:[\\/][^\s"']*)?)/.exec(comando);
  if (estado) achados.push({ regra: 'estado-local', trecho: estado[1], correcao: CORRECAO['estado-local'] });

  const aspas = /\\x(?:22|27)/i.exec(comando);
  if (aspas) achados.push({ regra: 'aspas-escapadas', trecho: aspas[0], correcao: CORRECAO['aspas-escapadas'] });

  const artificial = EXECUCAO_ARTIFICIAL.exec(comando)
    ?? (NODE_EVAL.test(comando) ? PARSER_DE_AST.exec(comando) : null);
  if (artificial) achados.push({
    regra: 'contexto-artificial', trecho: artificial[0].trim(), correcao: CORRECAO['contexto-artificial'],
  });

  const fechamento = ARTEFATO_DE_FECHAMENTO.exec(comando);
  if (fechamento) achados.push({
    regra: 'artefato-de-fechamento', trecho: fechamento[1], correcao: CORRECAO['artefato-de-fechamento'],
  });

  const refLocal = ramoBase ? refLocalDoRamoBase(comando, ramoBase) : null;
  if (refLocal && ramoBase) achados.push({
    regra: 'ref-local-do-ramo-base', trecho: refLocal, ramoBase,
    correcao: msg('pt-BR').claims.correcaoRefLocalDoRamoBase(ramoBase),
  });

  const suite = SUITE_INTEIRA.exec(comando);
  if (suite && comandoExecutaSuite(comando)) achados.push({ regra: 'suite-inteira', trecho: suite[0].trim(), correcao: CORRECAO['suite-inteira'] });

  if (/\bgit\b/.test(comando)) {
    const semAncestralidade = comando.replace(SO_ANCESTRALIDADE, ' ');
    const hash = [...semAncestralidade.matchAll(HASH)].map((m) => m[0]).find((t) => /\d/.test(t) && /[a-f]/.test(t));
    if (hash) achados.push({ regra: 'sha-intermediario', trecho: hash, correcao: CORRECAO['sha-intermediario'] });
  }

  const contagem = CONTAGEM.exec(comando);
  if (contagem && COMPARACAO.test(comando)) {
    achados.push({ regra: 'contagem-de-commits', trecho: contagem[0].trim(), correcao: CORRECAO['contagem-de-commits'] });
  }
  return achados;
}

/** O lint de todos os comandos de uma claim, na ordem. */
export function analisarComandos(comandos: readonly string[], ramoBase?: string): AchadoDoLint[] {
  return comandos.flatMap((comando) => analisarComando(comando, ramoBase));
}

/** Uma linha por achado, para o terminal e para o ledger. */
export function linhaDoLintDeClaim(claimId: string, a: AchadoDoLint): string {
  // RM-061 (F3b): nome e correcao pela regra, no locale ativo. F3d (GO-FIX 1): o montador fica registrado, e o `ci prepare`,
  // que grava a linha no ledger no escopo pt-BR, a remonta no locale do comando ao imprimir.
  return textoDoCatalogo((m) => m.claims.linhaDoLint(claimId, m.claims.nomesDoLint[a.regra] ?? a.regra, a.trecho,
    a.regra === 'ref-local-do-ramo-base' && a.ramoBase
      ? m.claims.correcaoRefLocalDoRamoBase(a.ramoBase) : m.claims.correcoesDoLint[a.regra] ?? a.correcao));
}
