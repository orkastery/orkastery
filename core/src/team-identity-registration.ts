/**
 * RM-121 F3: o cadastro da máquina, montado pelo `ork` do operador a partir do comentário que publicou a declaração.
 *
 * O cadastro só existe quando as quatro condições da referência valem: o comentário está no repositório privado da
 * rede em que o operador está inscrito, foi escrito pela conta do `person_id`, nunca foi editado e traz só o JSON
 * canônico da declaração, com a assinatura certa. O endereço da evidência sai da inscrição, e não da URL recebida.
 * Este módulo só lê a forja. O tenant quem confere é o OrkMind.
 */
import { canonical, digest } from './company-brain-contract';
import { OpcoesDaApi, PRAZO_DA_API_MS, chamadorDaApi } from './forja/api';
import type { ChamadorDaApi } from './forja/api';
import type { CodigoDeErroDaForja } from './forja/contrato';
import { ambienteReduzido, rodarCli } from './forja/executor';
import { ArtefatoAtestado, portaDeAtestacaoDaApi } from './rede-empresa-atestacao';
import { lerConfigRedeEmpresa } from './rede-empresa-config';
import type { ReferenciaDaForja } from './rede-empresa-contrato';
import { lerRedeColetiva } from './rede-empresa-forja';
import { normalizarProjeto } from './rede-empresa-projeto';
import { CadastroDaMaquina, DeclaracaoDaMaquina, SCHEMA_DO_CADASTRO, conferirCadastro, conferirDeclaracao } from './team-identity-contract';

export type MotivoDoCadastro =
  | 'memory.registration.repository-mismatch'
  | 'memory.registration.repository-public'
  | 'memory.registration.comment-missing'
  | 'memory.registration.comment-edited'
  | 'memory.registration.author-mismatch'
  | 'memory.registration.body-invalid'
  | 'memory.registration.signature-invalid'
  | 'memory.identity.enrollment-missing';

/** Falha da forja que não diz nada sobre o comentário, como falta de login, sai com o código dela. */
const recusar = (motivo: MotivoDoCadastro | CodigoDeErroDaForja): never => { throw new Error(motivo); };

export interface ComentarioDaForja { projectKey: string; issue: number; id: number }

const FORMAS_DA_URL = [
  { forja: 'github', caminho: /^\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]*)$/, ancora: /^#issuecomment-([1-9][0-9]*)$/ },
  // O GitLab mostra a mesma issue nos dois endereços.
  { forja: 'gitlab', caminho: /^\/(.+)\/-\/(?:issues|work_items)\/([1-9][0-9]*)$/, ancora: /^#note_([1-9][0-9]*)$/ },
] as const;

/** A URL que a forja dá ao comentário de uma issue. Em outra forma, `null`. */
export function lerUrlDoComentario(texto: string): ComentarioDaForja | null {
  try {
    const url = new URL(texto);
    if (url.protocol !== 'https:' || url.username || url.password || url.search) return null;
    for (const forma of FORMAS_DA_URL) {
      const caminho = forma.caminho.exec(url.pathname), ancora = forma.ancora.exec(url.hash);
      if (!caminho || !ancora) continue;
      const { projectKey, referencia } = normalizarProjeto({ forja: forma.forja, host: url.host, caminho: caminho[1] });
      const issue = Number(caminho[2]), id = Number(ancora[1]);
      // `normalizarProjeto` ignora a porta em `github.com`, e uma URL com outra porta não é a da forja.
      return referencia.host === url.host && Number.isSafeInteger(issue) && Number.isSafeInteger(id)
        ? { projectKey, issue, id } : null;
    }
  } catch { /* não é URL, ou o caminho não é de um repositório */ }
  return null;
}

/** O repositório da rede, pela inscrição ativa do operador. Sem `inscricaoId`, vale a que tiver o repositório da URL. */
function repositorioDaInscricao(comentario: ComentarioDaForja | null, inscricaoId: string | undefined,
  env: NodeJS.ProcessEnv): ReferenciaDaForja {
  let redes: ReturnType<typeof normalizarProjeto>[];
  try {
    redes = lerConfigRedeEmpresa(env).inscricoes
      .filter((i) => i.estado === 'ativa' && (inscricaoId === undefined || i.inscricaoId === inscricaoId))
      .map((i) => normalizarProjeto(i.empresa));
  } catch { return recusar('memory.identity.enrollment-missing'); }
  if (redes.length === 0) recusar('memory.identity.enrollment-missing');
  return redes.find((r) => r.projectKey === comentario?.projectKey)?.referencia ?? recusar('memory.registration.repository-mismatch');
}

function apiDaForja(rede: ReferenciaDaForja, env: NodeJS.ProcessEnv, opcoes: OpcoesDaApi): ChamadorDaApi {
  const [host, porta] = rede.host.split(':');
  return chamadorDaApi({ tipo: rede.forja, host, porta: porta ? Number(porta) : null, caminhoBase: '', ca: null },
    { rodar: (c) => rodarCli({ ...c, base: ambienteReduzido(env) }), ...opcoes });
}

function exigirPrivado(rede: ReferenciaDaForja, api: ChamadorDaApi): void {
  const corte = rede.caminho.lastIndexOf('/');
  const r = lerRedeColetiva({ tipo: rede.forja }, api, rede.caminho.slice(0, corte), rede.caminho.slice(corte + 1));
  if (!r.ok) recusar(r.erro.detalhe === 'rede-empresa.repositorio-publico' ? 'memory.registration.repository-public' : r.erro.codigo);
  else if (!r.valor) recusar('memory.registration.comment-missing');
}

function lerComentario(rede: ReferenciaDaForja, id: number, endpoint: string, api: ChamadorDaApi): ArtefatoAtestado {
  let erro: CodigoDeErroDaForja | null = null;
  const porta = portaDeAtestacaoDaApi(rede, (pedido) => {
    const r = api(pedido);
    if (!r.ok) erro = r.erro.codigo;
    return r;
  });
  // A porta devolve o comentário sem comparar o hash: aqui ele só é conhecido depois da leitura.
  const artefato = porta.ler({ forja: rede.forja, id, endpoint, sha256: '' }, PRAZO_DA_API_MS);
  if (artefato?.id === id) return artefato;
  return recusar(erro === null || erro === 'forja.nao-achei' ? 'memory.registration.comment-missing' : erro);
}

/** O corpo inteiro precisa ser o JSON canônico: espaço, quebra de linha ou texto a mais é recusado. */
function declaracaoDoCorpo(corpo: string): DeclaracaoDaMaquina {
  let declaracao: DeclaracaoDaMaquina;
  try { declaracao = conferirDeclaracao(JSON.parse(corpo)); }
  catch (e) {
    return recusar((e as Error).message === 'memory.identity.signature-invalid'
      ? 'memory.registration.signature-invalid' : 'memory.registration.body-invalid');
  }
  return canonical(declaracao) === corpo ? declaracao : recusar('memory.registration.body-invalid');
}

/** Confere o comentário na forja e devolve o cadastro que o operador entrega ao `orkmind team-memory add-machine`. */
export function cadastrarMaquina(pedido: { comentario: string; inscricaoId?: string }, env: NodeJS.ProcessEnv = process.env,
  opcoes: OpcoesDaApi = {}): CadastroDaMaquina {
  const comentario = lerUrlDoComentario(pedido.comentario);
  const rede = repositorioDaInscricao(comentario, pedido.inscricaoId, env);
  const { id, issue } = comentario!;
  const endpoint = rede.forja === 'github' ? `repos/${rede.caminho}/issues/comments/${id}`
    : `projects/${encodeURIComponent(rede.caminho)}/issues/${issue}/notes/${id}`;

  const api = apiDaForja(rede, env, opcoes);
  exigirPrivado(rede, api);
  const artefato = lerComentario(rede, id, endpoint, api);
  if (artefato.updatedAt !== artefato.createdAt) recusar('memory.registration.comment-edited');
  const machine = declaracaoDoCorpo(artefato.body);
  if (machine.person_id !== `${rede.forja}:${rede.host}/${artefato.authorId}`) recusar('memory.registration.author-mismatch');
  return conferirCadastro({
    schema: SCHEMA_DO_CADASTRO, machine,
    evidence: { forge: rede.forja, host: rede.host, id, endpoint, sha256: digest(machine) },
  });
}
