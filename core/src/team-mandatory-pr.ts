/**
 * RM-121 F5: o PR de uma memória obrigatória no repositório da rede da empresa. A referência é
 * `docs/referencia/contratos/revisao-do-time-rm121.md`.
 *
 * O PR mostra só os campos do documento. Ele vai para `ork/memoria-do-time`, e nunca para a `main`, porque um merge commit
 * nela deixaria inconclusiva a história que a RM-089 lê antes de cada publicação. Cada chamada procura o PR antes de criar
 * qualquer coisa, então repetir depois de uma resposta perdida não abre outro.
 *
 * Quem revisa lê aqui o merge desse PR, com o documento no commit que ele deixou, e recebe a evidência da aprovação. O `ork`
 * não faz o merge.
 *
 * Este módulo não guarda a fila e não decide quando tentar. Toda recusa é um `Error` com o motivo.
 */
import * as os from 'node:os';
import { buscarBranch, git, gravarNaBranch } from './branch-de-estado';
import { canonical } from './company-brain-contract';
import { ListaLocal, varrerTexto } from './dado-privado';
import type { ExecutorGitHub } from './entrega-pr';
import { ChamadorDaApi, ESPERA_MAXIMA_DO_LIMITE_MS, OpcoesDaApi, PRAZO_DA_API_MS } from './forja/api';
import type { CodigoDeErroDaForja, PedidoMesclado, RepositorioPrivadoNaForja } from './forja/contrato';
import { ambienteReduzido, rodarCli } from './forja/executor';
import { pedidoMescladoGithub, pedidosDaBranchGithub } from './forja/github/pedidos';
import { pedidoMescladoGitlab, pedidosDaBranchGitlab, projetoNaApi } from './forja/gitlab/pedidos';
import { adaptadorDaForja, exigirCapacidade } from './forja/registro';
import type { ExecutorDoGh, PrDaForja } from './parado-no-condutor';
import { procurarSegredos } from './policies';
import { prepararCache } from './rede';
import { adesaoRedeEmpresa } from './rede-empresa-config';
import { lerRedeColetiva } from './rede-empresa-forja';
import { normalizarProjeto } from './rede-empresa-projeto';
import { comGitIsolado, forjaPorNome } from './rede-forja';
import { personIdDaInscricao } from './team-destination';
import { EvidenciaDoMerge, hashDoPedido } from './team-identity-contract';
import { MotivoDaPublicacao, SEM_RESPOSTA_CLARA, apiDaForja, valorDe } from './team-identity-publication';
import type { RegistroDeMemoria } from './team-memory-contract';
import type { DestinoDoPr } from './team-queue';
import {
  BRANCH_DAS_MEMORIAS, DocumentoDoPr, PedidoComMemoria, arquivoDoPr, branchDoPr, documentoDoPr, evidenciaDoMerge, textoDoDocumento,
} from './team-review-contract';

export type MotivoDoPr =
  | 'memory.mandatory.private-data'
  | 'memory.mandatory.repository-changed'
  | 'memory.mandatory.branch-conflict'
  | 'memory.mandatory.branch-refused'
  | 'memory.mandatory.uncertain'
  | 'memory.mandatory.destination-unreadable';

const recusar = (motivo: MotivoDoPr | MotivoDaPublicacao | CodigoDeErroDaForja): never => { throw new Error(motivo); };

export interface OpcoesDoPr extends OpcoesDaApi {
  env?: NodeJS.ProcessEnv;
  /** Onde o Git acha o repositório deste caminho, no lugar da URL que a forja devolve. Só os testes usam. */
  urlDoGit?: (caminho: string) => string;
}

export interface PrDaMemoria { numero: number; url: string | null }

/**
 * O repositório coletivo da inscrição e a conta dela, sem usar a rede. É o campo `empresa`: o `rede` é o repositório
 * da própria pessoa.
 */
export function destinoDoPr(inscricaoId: string, env: NodeJS.ProcessEnv = process.env): DestinoDoPr {
  // Recusa a inscrição que não está ativa ou que é de outro host.
  personIdDaInscricao(inscricaoId, env);
  const { empresa, maestroRef } = adesaoRedeEmpresa(inscricaoId, env)!;
  const { forja, host, caminho } = normalizarProjeto(empresa).referencia;
  return { forja, host, repositorio: caminho, contaId: maestroRef.accountId };
}

/** Um campo do PR com dado privado ou segredo, e o tipo dele. O valor nunca entra aqui. */
export interface DadoPrivadoNoPr { campo: 'tenant_id' | 'team_id' | 'title' | 'context' | 'layer_tags'; tipo: string }

/**
 * O dado privado e o segredo reconhecidos nos campos de texto do documento. O título e o corpo do PR só repetem esses
 * campos, o hash e texto fixo. As exceções do repositório não valem: elas não autorizam mandar o dado para a forja.
 *
 * O padrão de nome de máquina só vale no título. Os outros campos são ids do cadastro do time, e o de um sistema pode
 * terminar em `-desktop`. Para recusar neles o nome de uma máquina, ele entra na lista local, que vale em todos.
 */
export function dadosPrivadosNoPr(registro: RegistroDeMemoria, lista: ListaLocal): DadoPrivadoNoPr[] {
  const contexto = { raiz: '', excecoes: { presente: false, emailsPermitidos: [], excecoes: [] }, lista };
  const campos: [DadoPrivadoNoPr['campo'], string][] = [
    ['tenant_id', registro.tenant_id],
    ['team_id', registro.team_id],
    ['title', registro.title],
    ['context', registro.context.id],
    ...registro.layer_tags.map(({ context }): ['layer_tags', string] => ['layer_tags', context.id]),
  ];
  const achados = campos.flatMap(([campo, texto]) => [
    ...varrerTexto(contexto, campo, texto).achados.filter(({ padrao }) => campo === 'title' || padrao !== 'hostname')
      .map(({ padrao }) => ({ campo, tipo: padrao as string })),
    ...procurarSegredos(texto).map(({ nome }) => ({ campo, tipo: nome })),
  ]);
  // Cada campo e tipo conta uma vez.
  return [...new Map(achados.map((achado) => [canonical(achado), achado])).values()];
}

/* ---------------------------------------------------------------- forja */

const PRAZO_DA_BUSCA_MS = PRAZO_DA_API_MS;
/** O de cada `fetch` e de cada `push`. */
const PRAZO_DO_GIT_MS = 60_000;
/**
 * O máximo que abrir um PR espera pela rede, com todos os prazos esgotados. Na forja: o login, a conta, o repositório, a
 * busca e a abertura, e as três leituras repetidas depois da espera do limite de uso. No Git: em cada uma das duas branches,
 * a leitura, o push e a leitura depois do push recusado. O Git que não usa a rede leva milissegundos e fica fora da soma.
 */
export const PRAZO_DO_PR_MS = 5 * PRAZO_DA_API_MS + 3 * (ESPERA_MAXIMA_DO_LIMITE_MS + PRAZO_DA_API_MS) + 6 * PRAZO_DO_GIT_MS;
const TETO_DA_BUSCA = 16 * 1024 * 1024;

interface ForjaDoPr { destino: DestinoDoPr; api: ChamadorDaApi; gh: ExecutorDoGh }

function conectar(destino: DestinoDoPr, { env = process.env, ...daApi }: OpcoesDoPr): ForjaDoPr {
  const rodar = daApi.rodar ?? ((c) => rodarCli({ ...c, base: ambienteReduzido(env) }));
  const gh: ExecutorDoGh = (args, prazoMs) => {
    const r = rodar({
      cmd: 'gh', args, prazoMs, maxBuffer: TETO_DA_BUSCA, cwd: os.tmpdir(),
      acrescentar: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }, apagar: ['GH_HOST', 'GH_REPO', 'GH_FORCE_TTY'],
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const { forja, host, repositorio: caminho } = destino;
  return { destino, api: apiDaForja({ forja, host, caminho }, env, { ...daApi, rodar }), gh };
}

/** O repositório lido na forja, já conferido: é privado, e a conta conectada é a do destino. */
function conferirNaForja({ destino, api }: ForjaDoPr): RepositorioPrivadoNaForja {
  const { forja, repositorio, contaId } = destino, corte = repositorio.lastIndexOf('/');
  const conta = valorDe(exigirCapacidade(adaptadorDaForja(forja), 'contaAtual')({ api }));
  if (conta.accountId !== contaId) recusar('memory.publication.account-mismatch');
  return valorDe(lerRedeColetiva({ tipo: forja }, api, repositorio.slice(0, corte), repositorio.slice(corte + 1))) ?? recusar('forja.nao-achei');
}

/** Os PRs desta branch em qualquer estado, do mais novo para o mais velho. Uma busca que falhou nunca vira lista vazia. */
function procurarPrs({ destino, api, gh }: ForjaDoPr, branch: string): PrDaForja[] {
  const { forja, host, repositorio } = destino;
  const pedido = { repositorio, base: BRANCH_DAS_MEMORIAS, branch, prazoMs: PRAZO_DA_BUSCA_MS };
  const { prs, erro } = forja === 'github' ? pedidosDaBranchGithub({ ...pedido, host, executor: gh }) : pedidosDaBranchGitlab({ ...pedido, api });
  if (erro === null) return prs;
  // No GitLab, o erro começa pelo código. No GitHub, ele é o texto do `gh`.
  const codigo = forja === 'gitlab' ? /^forja\.[a-z-]+(?=: )/.exec(erro)?.[0] : undefined;
  return recusar((codigo as CodigoDeErroDaForja | undefined) ?? 'forja.indisponivel');
}

/** Um PR lido inteiro. A leitura que falhou sai com o código da forja, e nunca como PR sem merge. */
function lerPr({ destino, api }: ForjaDoPr, numero: number): PedidoMesclado {
  let falha: CodigoDeErroDaForja = 'forja.indisponivel';
  const ler: ChamadorDaApi = (pedido) => {
    const r = api(pedido);
    if (!r.ok) falha = r.erro.codigo;
    return r;
  };
  const executor: ExecutorGitHub = (caminho) => {
    const r = ler({ metodo: 'GET', caminho });
    return r.ok ? { ok: true, stdout: JSON.stringify(r.valor.corpo), stderr: '', code: 0 } : { ok: false, stdout: '', stderr: '', code: 1 };
  };
  const pedido = { repo: destino.repositorio, numero };
  return (destino.forja === 'github' ? pedidoMescladoGithub({ ...pedido, executor }) : pedidoMescladoGitlab({ ...pedido, api: ler })) ?? recusar(falha);
}

const campo = (v: unknown, nome: string): unknown => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[nome] : undefined);

/** O título e o corpo saem nas duas línguas: quem envia não sabe a de quem vai ler. */
function textoDoPr(documento: DocumentoDoPr): { titulo: string; corpo: string } {
  const { team_id: time, request_hash: hash } = documento;
  const comando = ['```bash', `ork memory time revisar ${hash}`, '```'];
  return {
    titulo: `Memória obrigatória / Mandatory memory: ${time} (${hash.slice(0, 16)})`,
    corpo: [
      `Uma memória obrigatória do time \`${time}\` espera aprovação. O conteúdo dela não está neste PR.`,
      'Antes do merge, quem é Arquiteto ou Liderança do time lê o conteúdo com:', '', ...comando, '',
      'A memória só passa a valer quando essa pessoa roda o mesmo comando depois do merge.', '',
      '---', '',
      `A mandatory memory of team \`${time}\` is waiting for approval. Its content is not in this PR.`,
      'Before the merge, an Architect or a Lead of the team reads the content with:', '', ...comando, '',
      'The memory only takes effect when that person runs the same command after the merge.', '',
      '---', '',
      '```json', textoDoDocumento(documento).trimEnd(), '```', '',
    ].join('\n'),
  };
}

/** Abre o PR com um pedido só. Sem resposta clara, a próxima chamada começa pela busca. */
function abrirPr({ destino, api }: ForjaDoPr, branch: string, documento: DocumentoDoPr): PrDaMemoria {
  const github = destino.forja === 'github', { titulo, corpo } = textoDoPr(documento);
  const r = api({
    metodo: 'POST', caminho: github ? `repos/${destino.repositorio}/pulls` : `${projetoNaApi(destino.repositorio)}/merge_requests`,
    corpo: github ? { title: titulo, body: corpo, head: branch, base: BRANCH_DAS_MEMORIAS }
      : { title: titulo, description: corpo, source_branch: branch, target_branch: BRANCH_DAS_MEMORIAS },
  });
  if (!r.ok) return recusar(SEM_RESPOSTA_CLARA.has(r.erro.codigo) ? 'memory.mandatory.uncertain' : r.erro.codigo);
  const numero = campo(r.valor.corpo, github ? 'number' : 'iid'), url = campo(r.valor.corpo, github ? 'html_url' : 'web_url');
  if (!Number.isSafeInteger(numero) || Number(numero) <= 0) return recusar('memory.mandatory.uncertain');
  return { numero: Number(numero), url: typeof url === 'string' && /^https:\/\/\S+$/.test(url) ? url : null };
}

/* ---------------------------------------------------------------- branches */

const PREFIXO = 'time-pr', REMOTO = 'origin';
/** O autor dos commits da rede. Todos os maestros da empresa leem o repositório, e o nome de quem usa a máquina não vai para ele. */
const AUTOR = { nome: 'Orkastery Network', email: 'network@users.noreply.invalid' };
const LEIA_ME = `# Memórias obrigatórias / Mandatory memories

O \`ork\` abre nesta branch os PRs das memórias obrigatórias dos times. Cada arquivo de \`memorias/\` mostra o tenant, o
time, o título, a importância, o contexto, as tags e o hash do envio de uma memória, sem o conteúdo.

\`ork\` opens the PRs of the teams' mandatory memories against this branch. Each file in \`memorias/\` shows the tenant,
team, title, importance, context, tags and submission hash of one memory, without its content.
`;

/** A ponta da branch no repositório agora, ou `null` quando ela não existe. A cópia antiga da máquina não serve. */
function lerPonta(cache: string, branch: string): string | null {
  const { ponta, atualizado } = buscarBranch(cache, REMOTO, branch, PREFIXO, PRAZO_DO_GIT_MS);
  return atualizado ? ponta : recusar('memory.mandatory.uncertain');
}

/**
 * Cria a branch com um commit em cima de `pai` e devolve a ponta dela. Se o push falha, a branch é lida mais uma vez: a que
 * apareceu no meio serve, e quem chamou confere o que há nela.
 */
function criarBranch(cache: string, branch: string, pai: string | null, arquivo: { caminho: string; conteudo: string }, mensagem: string): string {
  let commit: string | false;
  try {
    commit = gravarNaBranch(cache, REMOTO, branch, pai, [arquivo], mensagem, PREFIXO, { timeoutMs: PRAZO_DO_GIT_MS }, AUTOR);
  } catch (e) {
    // Sem permissão ou sem rede, o push lança este erro. Os outros são do Git desta máquina.
    if (!(e as Error).message.startsWith(`${PREFIXO}.sem-remoto`)) throw e;
    commit = false;
  }
  return commit || (lerPonta(cache, branch) ?? recusar('memory.mandatory.branch-refused'));
}

/** O arquivo da memória neste commit tem o mesmo documento. */
function temDocumento(cache: string, commit: string, documento: DocumentoDoPr): boolean {
  const lido = git(cache, ['show', `${commit}:${arquivoDoPr(documento.request_hash)}`]);
  if (!lido.ok) return false;
  try { return canonical(JSON.parse(lido.stdout)) === canonical(documento); } catch { return false; }
}

/**
 * Deixa prontas a branch de destino e a do PR. A do PR parte da ponta da de destino, também quando outra pessoa a criou:
 * assim o PR mostra só o arquivo da memória, e o merge entra com qualquer método.
 */
function prepararBranches(cache: string, documento: DocumentoDoPr): void {
  const hash = documento.request_hash, branch = branchDoPr(hash);
  const base = lerPonta(cache, BRANCH_DAS_MEMORIAS) ?? criarBranch(cache, BRANCH_DAS_MEMORIAS, null,
    { caminho: 'README.md', conteudo: LEIA_ME }, 'Memórias obrigatórias / Mandatory memories');
  const ponta = lerPonta(cache, branch) ?? criarBranch(cache, branch, base,
    { caminho: arquivoDoPr(hash), conteudo: textoDoDocumento(documento) }, `Memória obrigatória / Mandatory memory (${hash.slice(0, 16)})`);
  if (!temDocumento(cache, ponta, documento)) recusar('memory.mandatory.branch-conflict');
}

/** Roda o Git no cache do repositório da rede. O que falha sem motivo próprio é incerto: a branch pode ter sido criada. */
function comCache<T>({ destino }: ForjaDoPr, repositorio: RepositorioPrivadoNaForja, { env = process.env, urlDoGit }: OpcoesDoPr,
  executar: (cache: string) => T): T {
  const { forja, host, repositorio: caminho } = destino, corte = caminho.lastIndexOf('/');
  const casa = { forja, host, dono: caminho.slice(0, corte), repositorio: caminho.slice(corte + 1), origem: 'opcao' as const };
  const helper = forjaPorNome(forja, { env }, host)?.helperDeCredencial() ?? null;
  try {
    const cache = prepararCache(casa, urlDoGit?.(caminho) ?? repositorio.urlHttps, helper, 'ork-network', env);
    return comGitIsolado(() => executar(cache));
  } catch (e) {
    if ((e as Error).message.startsWith('memory.mandatory.')) throw e;
    return recusar('memory.mandatory.uncertain');
  }
}

/* ---------------------------------------------------------------- entrega */

/**
 * Abre o PR desta memória, ou devolve o que já existe, também o fechado: quem o fechou decidiu, e o `ork` não reabre.
 * `destino` é o que a pessoa viu na prévia. Se a inscrição, a conta ou o repositório mudou, nada é escrito na forja.
 */
export function abrirPrDaMemoria({ pedido, destino, inscricaoId }: { pedido: PedidoComMemoria; destino: DestinoDoPr; inscricaoId: string },
  opcoes: OpcoesDoPr = {}): PrDaMemoria {
  const { forja, host, repositorio } = destinoDoPr(inscricaoId, opcoes.env);
  if (forja !== destino.forja || host !== destino.host || repositorio !== destino.repositorio) recusar('memory.mandatory.repository-changed');
  const conexao = conectar(destino, opcoes), naForja = conferirNaForja(conexao);

  const documento = documentoDoPr(pedido.payload, hashDoPedido(pedido)), branch = branchDoPr(documento.request_hash);
  const [existente] = procurarPrs(conexao, branch);
  if (existente) return { numero: existente.numero, url: existente.url };
  comCache(conexao, naForja, opcoes, (cache) => prepararBranches(cache, documento));
  return abrirPr(conexao, branch, documento);
}

/* ---------------------------------------------------------------- revisão */

/** O que a forja mostra de uma obrigatória. Sem a evidência, ela não pode ser aprovada, e `aberto` é o PR que a recusa não fecha. */
export type MergeDaMemoria =
  | { evidencia: EvidenciaDoMerge }
  | { evidencia: null; motivo: 'memory.decision.merge-missing' | 'memory.decision.merge-mismatch'; aberto: PrDaMemoria | null };

/** O documento deste PR está no commit que o merge deixou na branch de destino. Sem conseguir ler o commit, ninguém sabe. */
function documentoNoMerge(conexao: ForjaDoPr, naForja: RepositorioPrivadoNaForja, opcoes: OpcoesDoPr, commit: string, documento: DocumentoDoPr): boolean {
  try {
    return comCache(conexao, naForja, opcoes, (cache) => {
      const ponta = lerPonta(cache, BRANCH_DAS_MEMORIAS);
      if (ponta === null || !git(cache, ['merge-base', '--is-ancestor', commit, ponta]).ok) recusar('memory.mandatory.uncertain');
      return temDocumento(cache, commit, documento);
    });
  } catch { return recusar('forja.indisponivel'); }
}

/**
 * Lê na forja o merge do PR deste pedido, no repositório coletivo da inscrição de quem revisa. Só há evidência com as duas
 * branches certas, a conta de quem fez o merge e o mesmo documento no commit. Uma leitura que falhou sai como `Error`.
 */
export function lerMergeDaMemoria({ pedido, inscricaoId }: { pedido: PedidoComMemoria; inscricaoId: string }, opcoes: OpcoesDoPr = {}): MergeDaMemoria {
  const destino = destinoDoPr(inscricaoId, opcoes.env), conexao = conectar(destino, opcoes), naForja = conferirNaForja(conexao);
  const documento = documentoDoPr(pedido.payload, hashDoPedido(pedido)), branch = branchDoPr(documento.request_hash);
  const prs = procurarPrs(conexao, branch), aberto = prs.find((pr) => pr.estado === 'aberto');
  const semEvidencia = (motivo: 'memory.decision.merge-missing' | 'memory.decision.merge-mismatch'): MergeDaMemoria =>
    ({ evidencia: null, motivo, aberto: aberto ? { numero: aberto.numero, url: aberto.url } : null });

  const mesclado = prs.find((pr) => pr.estado === 'mesclado');
  if (!mesclado) return semEvidencia('memory.decision.merge-missing');
  // A conta e o commit só vêm no PR lido inteiro, e a conta é nula quando ele não tem merge.
  const { branch: origem, base, mergeSha: commit, mescladoPorId: contaId } = lerPr(conexao, mesclado.numero);
  if (origem !== branch || base !== BRANCH_DAS_MEMORIAS) return semEvidencia('memory.decision.merge-mismatch');
  if (commit === null || contaId === null) return semEvidencia('memory.decision.merge-mismatch');
  if (!documentoNoMerge(conexao, naForja, opcoes, commit, documento)) return semEvidencia('memory.decision.merge-mismatch');
  const { forja, host, repositorio: caminho } = destino;
  return { evidencia: evidenciaDoMerge({ forja, host, caminho, id: mesclado.numero, commit, contaId, documento }) };
}
