/**
 * RM-121 F5: a forja falsa dos testes do PR da memória obrigatória, com Git de verdade.
 *
 * Numa pasta do teste ficam dois repositórios, o coletivo e o pessoal, os dois com commits na `main`. A CLI falsa responde
 * nas formas do `gh` e do `glab` e guarda os PRs em arquivo, então outro processo pode reabrir a mesma forja. Ela recusa um
 * PR sem história em comum com o destino, como a forja real. O merge é do teste, porque o `ork` não faz merge.
 *
 * Nada aqui importa o módulo do PR, para não repetir um erro dele.
 */
import './apoio';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { ChamadaDaCli, SaidaDaCli } from '../src/forja/executor';
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { http, ok } from './forja-cli-falsa';

// O produto roda o Git com o ambiente do processo. A configuração de quem roda o teste não pode mudar o resultado, e a de
// sistema, que `./apoio` prepara, continua valendo.
process.env.GIT_CONFIG_GLOBAL = os.devNull;

export type TipoDaForja = 'github' | 'gitlab';
export type Metodo = 'merge' | 'squash';
/** O que a forja pode deixar de fazer: dizer a conta, ler o repositório, procurar, ler um PR e abrir. */
export type Etapa = 'conta' | 'repositorio' | 'busca' | 'leitura' | 'abertura';
/** Um status HTTP de recusa, nenhuma resposta, ou o pedido feito com a resposta perdida. */
export type Reacao = number | 'cala' | 'faz-e-cala';

export interface PrFalso {
  numero: number; repositorio: string; titulo: string; corpo: string; origem: string; destino: string; head: string;
  estado: 'aberto' | 'mesclado' | 'fechado';
  /** O que o PR mostrava quando foi aberto. */
  arquivos: string[];
  commit: string | null; metodo: Metodo | null; mescladoPor: number | null;
}
interface Estado { tipo: TipoDaForja; conta: number; publico: boolean; reacoes: Partial<Record<Etapa, Reacao>>; prs: PrFalso[] }

export const HOSTS: Record<TipoDaForja, string> = { github: 'github.com', gitlab: 'gitlab.com' };
export const COLETIVO = 'empresa-exemplo/rede', PESSOAL = 'pessoa-exemplo/rede';
export const CONTA = 42;
const DESTINO = 'ork/memoria-do-time';
const IDENTIDADE = { GIT_AUTHOR_NAME: 'Forja', GIT_AUTHOR_EMAIL: 'forja@exemplo.invalid', GIT_COMMITTER_NAME: 'Forja', GIT_COMMITTER_EMAIL: 'forja@exemplo.invalid' };

function rodarGit(repo: string, args: string[], entrada?: string, indice?: string): { codigo: number | null; saida: string; erro: string } {
  const env = { ...process.env, ...IDENTIDADE, LC_ALL: 'C', ...(indice ? { GIT_INDEX_FILE: indice } : {}) };
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', input: entrada, env, timeout: 60_000 });
  return { codigo: r.status, saida: (r.stdout ?? '').trim(), erro: r.stderr ?? '' };
}
/** O Git direto num repositório da forja. */
export function gitDaForja(repo: string, args: string[], entrada?: string, indice?: string): string {
  const r = rodarGit(repo, args, entrada, indice);
  if (r.codigo !== 0) throw new Error(`git ${args.join(' ')}: ${r.erro}`);
  return r.saida;
}
export const pontaDe = (repo: string, branch: string): string | null => rodarGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).saida || null;
export const branchesDe = (repo: string): string[] => gitDaForja(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean);

/** Um commit em cima da ponta da branch, com um arquivo a mais. Sem a branch, ela nasce sem pai. */
export function commitarNaForja(repo: string, branch: string, arquivo: string, conteudo: string): string {
  const pai = pontaDe(repo, branch), blob = gitDaForja(repo, ['hash-object', '-w', '--stdin'], conteudo);
  const indice = path.join(repo, `indice-${process.pid}`), noIndice = (...args: string[]): string => gitDaForja(repo, args, undefined, indice);
  try {
    noIndice('read-tree', pai ?? '--empty');
    noIndice('update-index', '--add', '--cacheinfo', `100644,${blob},${arquivo}`);
    const commit = gitDaForja(repo, ['commit-tree', noIndice('write-tree'), ...(pai ? ['-p', pai] : []), '-m', `grava ${arquivo}`]);
    gitDaForja(repo, ['update-ref', `refs/heads/${branch}`, commit]);
    return commit;
  } finally { fs.rmSync(indice, { force: true }); }
}

export interface ForjaDeTeste {
  coletivo: string; pessoal: string;
  /** As opções que o produto recebe para falar com esta forja. */
  opcoes: { rodar: (c: ChamadaDaCli) => SaidaDaCli; logins: Map<string, boolean>; urlDoGit: (caminho: string) => string };
  prs(): PrFalso[];
  /** Cada chamada à CLI, como `POST repos/.../pulls` ou `pr list`. */
  chamadas(): string[];
  reagir(etapa: Etapa, reacao: Reacao | null): void;
  mudar(mudancas: Partial<Pick<Estado, 'conta' | 'publico'>>): void;
  /** Recusa o push nesta branch do coletivo. `antes` são comandos do shell que rodam no repositório antes da recusa. */
  recusarBranch(branch: string | null, antes?: string): void;
  mesclar(numero: number, metodo: Metodo, conta?: number): string;
  fechar(numero: number): void;
}

const arquivoDoEstado = (pasta: string): string => path.join(pasta, 'forja', 'estado.json');

/** Cria os dois repositórios e grava a inscrição do teste, com o coletivo em `empresa` e o pessoal em `rede`. */
export function criarForjaDeTeste(pasta: string, tipo: TipoDaForja, env: NodeJS.ProcessEnv): ForjaDeTeste {
  const estado: Estado = { tipo, conta: CONTA, publico: false, reacoes: {}, prs: [] };
  fs.mkdirSync(path.join(pasta, 'forja'), { recursive: true });
  fs.writeFileSync(arquivoDoEstado(pasta), JSON.stringify(estado));
  const forja = abrirForjaDeTeste(pasta);
  for (const repo of [forja.coletivo, forja.pessoal]) {
    fs.mkdirSync(repo, { recursive: true });
    gitDaForja(repo, ['init', '--quiet', '--bare', '--initial-branch=main']);
    for (const n of [1, 2]) commitarNaForja(repo, 'main', 'publicacao.json', `${n}\n`);
  }
  const host = HOSTS[tipo], empresa = { forja: tipo, host, caminho: COLETIVO };
  gravarAdesaoRedeEmpresa({
    inscricaoId: 'inscricao-exemplo', empresa, rede: { ...empresa, caminho: PESSOAL }, maestroRef: { forja: tipo, host, accountId: CONTA },
    loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [empresa], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
  }, env);
  return forja;
}

/** A forja que `criarForjaDeTeste` deixou nesta pasta, neste ou em outro processo. */
export function abrirForjaDeTeste(pasta: string): ForjaDeTeste {
  const raiz = path.join(pasta, 'forja'), registro = path.join(raiz, 'chamadas.log');
  const urlDoGit = (caminho: string): string => path.join(raiz, `${caminho.replaceAll('/', '--')}.git`);
  const ler = (): Estado => JSON.parse(fs.readFileSync(arquivoDoEstado(pasta), 'utf8')) as Estado;
  const mudar = <T>(executar: (e: Estado) => T): T => {
    const estado = ler(), r = executar(estado);
    fs.writeFileSync(arquivoDoEstado(pasta), JSON.stringify(estado));
    return r;
  };
  const coletivo = urlDoGit(COLETIVO), pessoal = urlDoGit(PESSOAL);
  const prDe = (estado: Estado, numero: number): PrFalso => {
    const pr = estado.prs.find((p) => p.numero === numero);
    if (!pr) throw new Error(`a forja não tem o PR ${numero}`);
    return pr;
  };
  return {
    coletivo, pessoal, prs: () => ler().prs,
    opcoes: { logins: new Map(), urlDoGit, rodar: (c) => {
      const [chamada, etapa, atender] = interpretar(c, mudar, urlDoGit);
      fs.appendFileSync(registro, `${chamada}\n`);
      const reacao = etapa && ler().reacoes[etapa];
      if (reacao === undefined || reacao === null) return atender();
      if (typeof reacao === 'number') {
        return c.args[0] === 'pr' ? { status: 1, stdout: '', stderr: `HTTP ${reacao}: recusado` } : http(reacao, { message: 'recusado' });
      }
      if (reacao === 'faz-e-cala') atender();
      return { status: null, stdout: '', stderr: '', sinal: 'SIGTERM', erro: 'ETIMEDOUT' };
    } },
    chamadas: () => (fs.existsSync(registro) ? fs.readFileSync(registro, 'utf8').split('\n').filter(Boolean) : []),
    reagir: (etapa, reacao) => mudar((e) => { if (reacao === null) delete e.reacoes[etapa]; else e.reacoes[etapa] = reacao; }),
    mudar: (mudancas) => mudar((e) => { Object.assign(e, mudancas); }),
    recusarBranch: (branch, antes = '') => {
      const gancho = path.join(coletivo, 'hooks', 'update');
      fs.rmSync(gancho, { force: true });
      if (branch === null) return;
      fs.mkdirSync(path.dirname(gancho), { recursive: true });
      fs.writeFileSync(gancho, `#!/bin/sh\n[ "$1" = "refs/heads/${branch}" ] || exit 0\n${antes}\nexit 1\n`, { mode: 0o755 });
    },
    mesclar: (numero, metodo, conta = CONTA) => mudar((e) => {
      const pr = prDe(e, numero), repo = urlDoGit(pr.repositorio);
      if (pr.estado !== 'aberto') throw new Error(`o PR ${numero} não está aberto`);
      const base = pontaDe(repo, pr.destino)!, head = pontaDe(repo, pr.origem)!;
      // Sai diferente de 0 com conflito ou sem história em comum.
      const arvore = gitDaForja(repo, ['merge-tree', '--write-tree', base, head]);
      const pais = metodo === 'merge' ? ['-p', base, '-p', head] : ['-p', base];
      const commit = gitDaForja(repo, ['commit-tree', arvore, ...pais, '-m', `mescla o PR ${numero}`]);
      gitDaForja(repo, ['update-ref', `refs/heads/${pr.destino}`, commit, base]);
      Object.assign(pr, { estado: 'mesclado', commit, metodo, mescladoPor: conta, head });
      return commit;
    }),
    fechar: (numero) => mudar((e) => { prDe(e, numero).estado = 'fechado'; }),
  };
}

/* ---------------------------------------------------------------- CLI falsa */

type Mudar = <T>(executar: (e: Estado) => T) => T;
type Valor = Record<string, unknown>;
const CRIADO = '2026-12-28T12:00:00Z', MESCLADO = '2026-12-28T13:00:00Z';

/** O PR como a API do GitHub ou a do GitLab o mostra. */
function naApi(tipo: TipoDaForja, pr: PrFalso): Valor {
  const mesclado = pr.estado === 'mesclado', autor = pr.mescladoPor === null ? null : { id: pr.mescladoPor };
  if (tipo === 'github') return {
    number: pr.numero, state: pr.estado === 'aberto' ? 'open' : 'closed', title: pr.titulo, body: pr.corpo, draft: false,
    html_url: `https://${HOSTS.github}/${pr.repositorio}/pull/${pr.numero}`, merged: mesclado, merge_commit_sha: pr.commit, merged_by: autor,
    base: { ref: pr.destino }, head: { ref: pr.origem, sha: pr.head },
  };
  return {
    iid: pr.numero, state: { aberto: 'opened', mesclado: 'merged', fechado: 'closed' }[pr.estado], title: pr.titulo, description: pr.corpo,
    web_url: `https://${HOSTS.gitlab}/${pr.repositorio}/-/merge_requests/${pr.numero}`, sha: pr.head, draft: false,
    source_branch: pr.origem, target_branch: pr.destino, source_project_id: 7, target_project_id: 7,
    created_at: CRIADO, merged_at: mesclado ? MESCLADO : null, merge_user: autor, has_conflicts: false, detailed_merge_status: 'mergeable',
    merge_commit_sha: pr.metodo === 'merge' ? pr.commit : null, squash_commit_sha: pr.metodo === 'squash' ? pr.commit : null,
  };
}

/** O PR nos campos do `gh pr list --json`. */
const naLista = (pr: PrFalso): Valor => ({
  number: pr.numero, state: { aberto: 'OPEN', mesclado: 'MERGED', fechado: 'CLOSED' }[pr.estado], headRefName: pr.origem, headRefOid: pr.head,
  baseRefName: pr.destino, isDraft: false, isCrossRepository: false, url: `https://${HOSTS.github}/${pr.repositorio}/pull/${pr.numero}`,
  createdAt: CRIADO, mergedAt: pr.estado === 'mesclado' ? MESCLADO : null, mergeable: 'MERGEABLE',
});

function abrir(mudar: Mudar, repo: string, repositorio: string, corpo: Valor): SaidaDaCli {
  return mudar((estado) => {
    const github = estado.tipo === 'github';
    const texto = (nome: string): string => String(corpo[nome] ?? '');
    const origem = texto(github ? 'head' : 'source_branch'), destino = texto(github ? 'base' : 'target_branch');
    const recusado = (motivo: string, status = 422): SaidaDaCli => http(status, { message: motivo });
    const head = pontaDe(repo, origem), base = pontaDe(repo, destino);
    if (!head || !base) return recusado('a branch não existe');
    if (rodarGit(repo, ['merge-base', base, head]).codigo !== 0) return recusado('as duas branches não têm história em comum');
    const arquivos = gitDaForja(repo, ['diff', '--name-only', `${base}...${head}`]).split('\n').filter(Boolean);
    if (arquivos.length === 0) return recusado('não há commit entre as duas branches');
    if (estado.prs.some((p) => p.repositorio === repositorio && p.estado === 'aberto' && p.origem === origem && p.destino === destino)) {
      return recusado('já existe um PR aberto', github ? 422 : 409);
    }
    const pr: PrFalso = {
      numero: estado.prs.length + 1, repositorio, titulo: texto('title'), corpo: texto(github ? 'body' : 'description'), origem, destino,
      head, estado: 'aberto', arquivos, commit: null, metodo: null, mescladoPor: null,
    };
    estado.prs.push(pr);
    return http(201, naApi(estado.tipo, pr));
  });
}

/** A chamada para o registro, a etapa que o teste pode mudar e a resposta. */
function interpretar(c: ChamadaDaCli, mudar: Mudar, urlDoGit: (caminho: string) => string): [string, Etapa | null, () => SaidaDaCli] {
  const { args } = c, opcao = (nome: string): string => args.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3) ?? '';
  const ler = mudar;
  if (args[0] === 'auth') return ['auth status', null, () => ok('')];
  if (args[0] === 'pr' && args[1] === 'list') {
    const repositorio = opcao('repo').replace(`${HOSTS.github}/`, '');
    return ['pr list', 'busca', () => ok(JSON.stringify(ler((e) => e.prs
      .filter((p) => p.repositorio === repositorio && p.origem === opcao('head')).map(naLista))))];
  }
  const metodo = args[args.indexOf('--method') + 1], caminho = args.find((a) => /^(?:user$|repos\/|projects\/)/.test(a));
  if (args[0] !== 'api' || !caminho) throw new Error(`chamada que a forja falsa não conhece: ${args.join(' ')}`);
  const chamada = `${metodo} ${caminho}`;
  if (caminho === 'user') return [chamada, 'conta', () => ler((e) => http(200, { id: e.conta, login: 'login-exemplo', username: 'login-exemplo' }))];

  const [semConsulta, consulta = ''] = caminho.split('?');
  const partes = semConsulta.split('/'), github = partes[0] === 'repos';
  const repositorio = github ? decodeURIComponent(`${partes[1]}/${partes[2]}`) : decodeURIComponent(partes[1]);
  const [recurso, numero] = partes.slice(github ? 3 : 2), repo = urlDoGit(repositorio);
  if (recurso === undefined) return [chamada, 'repositorio', () => ler((e) => {
    if (!fs.existsSync(repo)) return http(404, { message: 'não achei' });
    const url = `https://${HOSTS[e.tipo]}/${repositorio}.git`, visibility = e.publico ? 'public' : 'private';
    return http(200, github ? { full_name: repositorio, clone_url: url, visibility } : { path_with_namespace: repositorio, http_url_to_repo: url, visibility });
  })];
  if (metodo === 'POST') return [chamada, 'abertura', () => abrir(mudar, repo, repositorio, JSON.parse(c.entrada ?? '{}') as Valor)];
  if (numero !== undefined) return [chamada, 'leitura', () => ler((e) => {
    const pr = e.prs.find((p) => p.repositorio === repositorio && p.numero === Number(numero));
    return pr ? http(200, naApi(e.tipo, pr)) : http(404, { message: 'não achei' });
  })];
  const origem = new URLSearchParams(consulta).get('source_branch');
  return [chamada, 'busca', () => ler((e) => http(200, e.prs.filter((p) => p.repositorio === repositorio && p.origem === origem).map((p) => naApi(e.tipo, p))))];
}

/** Cria a branch de destino no lugar de outra pessoa. */
export const criarDestinoPorOutraPessoa = (forja: ForjaDeTeste): string => commitarNaForja(forja.coletivo, DESTINO, 'LEIA.md', 'de outra pessoa\n');
