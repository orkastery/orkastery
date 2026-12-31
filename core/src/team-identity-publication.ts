/**
 * RM-121 F3: a publicação da declaração da máquina num comentário de issue do repositório privado da rede.
 *
 * É uma escrita na forja em nome do builder. Por isso ela nunca sai de sessão despachada, exige terminal e só acontece
 * depois que o builder vê o que vai ser publicado e digita a confirmação. A escrita é uma só: sem resposta clara da
 * forja, a recusa pede para olhar a issue, porque repetir poderia deixar dois comentários.
 */
import * as fs from 'node:fs';
import * as tty from 'node:tty';
import { canonical } from './company-brain-contract';
import { OpcoesDaApi, chamadorDaApi } from './forja/api';
import type { ChamadorDaApi } from './forja/api';
import type { CodigoDeErroDaForja, Resultado } from './forja/contrato';
import { ambienteReduzido, rodarCli } from './forja/executor';
import { adaptadorDaForja, exigirCapacidade } from './forja/registro';
import { adesaoRedeEmpresa } from './rede-empresa-config';
import type { ReferenciaDaForja } from './rede-empresa-contrato';
import { lerRedeColetiva } from './rede-empresa-forja';
import { normalizarProjeto } from './rede-empresa-projeto';
import { sessaoDespachada } from './runtime-ambiente';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import type { DeclaracaoDaMaquina } from './team-identity-contract';
import { declararMaquina } from './team-identity-machine';

export type MotivoDaPublicacao =
  | 'memory.publication.dispatched-session'
  | 'memory.publication.terminal-required'
  | 'memory.publication.unconfirmed'
  | 'memory.publication.account-mismatch'
  | 'memory.publication.issue-missing'
  | 'memory.publication.uncertain'
  | 'memory.registration.repository-public';

/** O que o builder digita para publicar, igual nas duas línguas. */
export const CONFIRMACAO_DA_PUBLICACAO = 'publicar';

const recusar = (motivo: MotivoDaPublicacao | CodigoDeErroDaForja): never => { throw new Error(motivo); };

export interface TerminalDoBuilder {
  interativo: boolean;
  /** Mostra o texto e devolve a linha digitada, ou `null` quando não há resposta. */
  perguntar(texto: string): string | null;
}

/** Cabe o motivo de uma recusa (F5): 500 caracteres de quatro bytes. O terminal do Linux aceita até 4.095 bytes por linha. */
const LIMITE_DA_LINHA = 4096;

function lerLinha(): string | null {
  const bytes = Buffer.alloc(LIMITE_DA_LINHA);
  let lidos = 0;
  try {
    while (lidos < bytes.length && !bytes.subarray(0, lidos).includes(10)) {
      const n = fs.readSync(0, bytes, lidos, bytes.length - lidos, null);
      if (n === 0) return null;
      lidos += n;
    }
  } catch { return null; }
  const fim = bytes.subarray(0, lidos).indexOf(10);
  return fim < 0 ? null : bytes.toString('utf8', 0, fim);
}

/** A pergunta sai na saída de erro, porque a saída padrão é a da declaração. */
export const terminalDoProcesso = (): TerminalDoBuilder => ({
  // `process.stdin.isTTY` abriria a entrada em modo sem espera, e a leitura falharia.
  interativo: tty.isatty(0) && tty.isatty(2),
  perguntar(texto) {
    fs.writeSync(2, texto);
    return lerLinha();
  },
});

/** O que o builder precisa ver antes de confirmar. */
export interface PreviaDaPublicacao {
  forja: ReferenciaDaForja['forja'];
  host: string;
  repositorio: string;
  issue: number;
  conta: { id: number; login: string };
  /** O comentário inteiro, como vai ser publicado. */
  corpo: string;
}

export interface PedidoDePublicacao {
  destino: DestinoDoTime;
  issue: number;
  hora: Date;
  novaChave?: boolean;
  /** O texto da pergunta, na língua do builder. */
  textoDaPergunta: (previa: PreviaDaPublicacao) => string;
}

/** O PR da memória obrigatória usa esta função, `valorDe` e `SEM_RESPOSTA_CLARA` do mesmo jeito. */
export function apiDaForja(rede: ReferenciaDaForja, env: NodeJS.ProcessEnv, opcoes: OpcoesDaApi): ChamadorDaApi {
  const [host, porta] = rede.host.split(':');
  return chamadorDaApi({ tipo: rede.forja, host, porta: porta ? Number(porta) : null, caminhoBase: '', ca: null },
    { rodar: (c) => rodarCli({ ...c, base: ambienteReduzido(env) }), ...opcoes });
}

export function valorDe<T>(r: Resultado<T>): T {
  if (r.ok) return r.valor;
  return recusar(r.erro.detalhe === 'rede-empresa.repositorio-publico' ? 'memory.registration.repository-public' : r.erro.codigo);
}

/** Com estes erros não se sabe se a forja gravou o que foi pedido. Os outros são recusa dela, ou a CLI nem falou com ela. */
export const SEM_RESPOSTA_CLARA: ReadonlySet<CodigoDeErroDaForja> = new Set(['forja.indisponivel', 'forja.resposta-invalida', 'forja.incompleto']);

const campo = (v: unknown, nome: string): unknown =>
  (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[nome] : undefined);

/** O GitHub responde 404 quando a issue não existe e 410 quando ela foi apagada ou as issues do repositório estão desligadas. */
const SEM_ISSUE: ReadonlySet<CodigoDeErroDaForja> = new Set(['forja.nao-achei', 'forja.pedido-recusado']);

function exigirIssue(rede: ReferenciaDaForja, issue: number, api: ChamadorDaApi): void {
  const github = rede.forja === 'github';
  const r = api({ metodo: 'GET', caminho: github ? `repos/${rede.caminho}/issues/${issue}` : `projects/${encodeURIComponent(rede.caminho)}/issues/${issue}` });
  if (!r.ok) recusar(SEM_ISSUE.has(r.erro.codigo) ? 'memory.publication.issue-missing' : r.erro.codigo);
  // Uma issue transferida responde com o número que tem no outro repositório.
  else if (campo(r.valor.corpo, github ? 'number' : 'iid') !== issue) recusar('memory.publication.issue-missing');
}

/** Escreve o comentário uma vez e devolve o endereço dele, na forma que `cadastro --comentario` lê. */
function escreverComentario(previa: PreviaDaPublicacao, api: ChamadorDaApi): string {
  const { forja, host, repositorio, issue, conta, corpo } = previa;
  const github = forja === 'github';
  const r = api({
    metodo: 'POST', corpo: { body: corpo },
    caminho: github ? `repos/${repositorio}/issues/${issue}/comments` : `projects/${encodeURIComponent(repositorio)}/issues/${issue}/notes`,
  });
  if (!r.ok) return recusar(SEM_RESPOSTA_CLARA.has(r.erro.codigo) ? 'memory.publication.uncertain' : r.erro.codigo);
  const feito = r.valor.corpo, id = campo(feito, 'id');
  // Outro corpo ou outra conta na resposta também pede para olhar a issue: o cadastro recusaria esse comentário.
  if (!Number.isSafeInteger(id) || Number(id) <= 0 || campo(feito, 'body') !== corpo ||
    campo(campo(feito, github ? 'user' : 'author'), 'id') !== conta.id) return recusar('memory.publication.uncertain');
  return github ? `https://${host}/${repositorio}/issues/${issue}#issuecomment-${id}` : `https://${host}/${repositorio}/-/issues/${issue}#note_${id}`;
}

/**
 * Publica a declaração desta máquina na issue pedida. A chave só é criada ou trocada depois das conferências na forja,
 * e a confirmação da troca é de quem chama.
 */
export function publicarDeclaracao(pedido: PedidoDePublicacao, env: NodeJS.ProcessEnv = process.env,
  opcoes: OpcoesDaApi & { terminal?: TerminalDoBuilder } = {}): { url: string; declaracao: DeclaracaoDaMaquina } {
  const { terminal = terminalDoProcesso(), ...daApi } = opcoes;
  if (sessaoDespachada(env)) recusar('memory.publication.dispatched-session');
  if (!terminal.interativo) recusar('memory.publication.terminal-required');
  const { destino, issue } = pedido;
  // O número entra no endereço da API.
  if (!Number.isSafeInteger(issue) || issue <= 0) recusar('forja.pedido-recusado');

  const personId = personIdDaInscricao(destino.inscricaoId, env);
  const rede = normalizarProjeto(adesaoRedeEmpresa(destino.inscricaoId, env)!.empresa).referencia;
  const api = apiDaForja(rede, env, daApi);
  const corte = rede.caminho.lastIndexOf('/');
  const repositorio = valorDe(lerRedeColetiva({ tipo: rede.forja }, api, rede.caminho.slice(0, corte), rede.caminho.slice(corte + 1)));
  if (!repositorio) recusar('forja.nao-achei');
  const conta = valorDe(exigirCapacidade(adaptadorDaForja(rede.forja), 'contaAtual')({ api }));
  if (`${rede.forja}:${rede.host}/${conta.accountId}` !== personId) recusar('memory.publication.account-mismatch');
  exigirIssue(rede, issue, api);

  const declaracao = declararMaquina(destino, { hora: pedido.hora, novaChave: pedido.novaChave }, env);
  const previa: PreviaDaPublicacao = {
    forja: rede.forja, host: rede.host, repositorio: rede.caminho, issue,
    conta: { id: conta.accountId, login: conta.login }, corpo: canonical(declaracao),
  };
  const resposta = terminal.perguntar(pedido.textoDaPergunta(previa));
  if (resposta?.trim() !== CONFIRMACAO_DA_PUBLICACAO) recusar('memory.publication.unconfirmed');
  return { url: escreverComentario(previa, api), declaracao };
}
