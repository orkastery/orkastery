/**
 * RM-121 F5: a revisão da memória do time por Arquiteto e Liderança. A referência é
 * `docs/referencia/contratos/revisao-do-time-rm121.md`.
 *
 * Este módulo lê da instância os pedidos que aguardam e um pedido inteiro, confere o que leu e escreve o texto que a pessoa
 * vê. O pedido que não confere é recusado antes de qualquer texto. Os pedidos à instância não passam pela fila, e nada do
 * que foi lido é gravado em disco. O texto sai na língua ativa.
 *
 * Quem decide é uma pessoa, com a palavra digitada num terminal, fora de sessão despachada. Nenhuma opção, variável ou
 * arquivo substitui a resposta. A decisão cita o hash do pedido que a pessoa leu e é enviada uma vez só: quando a resposta
 * se perde, o `ork` lê o pedido de novo e mostra o estado.
 *
 * A obrigatória só é aprovada com o merge do PR dela, lido na forja. O merge feito com a conta de quem revisa já é a
 * aprovação dessa pessoa, e o de outra conta pede a palavra.
 *
 * O autor acompanha os próprios pedidos sem precisar de terminal. A troca de perfil pede a palavra, como a decisão, e nunca
 * é repetida sozinha.
 */
import { randomUUID } from 'node:crypto';
import { canonical } from './company-brain-contract';
import { formatarDataHoraRotulada } from './horario';
import { textosDaMarcacao } from './locale-marcacao-ao-time';
import { textosDaRevisao } from './locale-revisao-ao-time';
import { sessaoDespachada } from './runtime-ambiente';
import { emUmaLinha } from './saida-segura';
import type { OpcoesDaEntrega } from './team-delivery';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import { EvidenciaDoMerge, PayloadDoPedido, efeitoDaRecusa, hashDoPedido, montarPedido } from './team-identity-contract';
import { lerChaveDaMaquina } from './team-identity-machine';
import { TerminalDoBuilder, terminalDoProcesso } from './team-identity-publication';
import { MergeDaMemoria, PrDaMemoria, lerMergeDaMemoria } from './team-mandatory-pr';
import type { PerfilDoTime } from './team-memory-contract';
import { Folha, folha, limiteDaTela, linhasDoRegistro } from './team-preview';
import { EstadoDoPedido, ItemDaRevisao, ListaDaRevisao, PedidoLido, pedidoLidoConfere } from './team-review-contract';
import { RespostaDoOrkmind, enviarAoOrkmind } from './team-transport';

/** Os motivos das decisões tomadas no terminal. */
export type MotivoDaDecisao =
  | 'memory.decision.dispatched-session'
  | 'memory.decision.terminal-required'
  | 'memory.decision.unconfirmed'
  | 'memory.decision.reason-missing'
  | 'memory.decision.request-altered'
  | 'memory.decision.merge-missing'
  | 'memory.decision.merge-mismatch'
  | 'memory.decision.uncertain'
  | 'memory.decision.profile-uncertain';

/** O que a pessoa digita para decidir, igual nas duas línguas. */
export const PALAVRA_APROVAR = 'aprovar';
export const PALAVRA_RECUSAR = 'recusar';
export const PALAVRA_TROCAR = 'trocar';
const LIMITE_DO_MOTIVO = 500;

const recusar = (motivo: MotivoDaDecisao): never => { throw new Error(motivo); };

export type OpcoesDaRevisao = Pick<OpcoesDaEntrega, 'env' | 'relogio' | 'enviar'>;

/** O que só vale para quem decide no terminal. */
export type OpcoesDaDecisao = OpcoesDaRevisao & Pick<OpcoesDaEntrega, 'forja'> & {
  terminal?: TerminalDoBuilder;
  /** Colunas da tela. Sem ela, as do terminal deste processo. */
  largura?: number;
};

type OperacaoCom<O extends keyof PayloadDoPedido> = { [N in O]: { operacao: N; payload: PayloadDoPedido[N] } }[O];
type Leitura = OperacaoCom<'review.list' | 'review.read'>;
type Decisao = OperacaoCom<'review.approve' | 'review.refuse'>;
type Troca = OperacaoCom<'profile.change'>;

/** Assina o pedido, envia uma vez e devolve a resposta. */
function perguntarAInstancia(operacao: Leitura | Decisao | Troca, destino: DestinoDoTime, opcoes: OpcoesDaRevisao): RespostaDoOrkmind {
  const { env = process.env, relogio = () => new Date(), enviar = enviarAoOrkmind } = opcoes;
  const pedido = montarPedido({
    ...operacao, requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, hora: relogio(),
    personId: personIdDaInscricao(destino.inscricaoId, env), maquina: lerChaveDaMaquina(env),
  });
  return enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env });
}

/** O aceite de uma leitura. A recusa e a falta de resposta saem como `Error` com o motivo. */
function pedir(leitura: Leitura, destino: DestinoDoTime, opcoes: OpcoesDaRevisao): Extract<RespostaDoOrkmind, { tipo: 'ok' }> {
  const resposta = perguntarAInstancia(leitura, destino, opcoes);
  if (resposta.tipo !== 'ok') throw new Error(resposta.motivo);
  return resposta;
}

/** Até 50 pedidos do time que aguardam uma decisão, do mais antigo para o mais novo, e quantos existem. */
export const lerPedidosQueAguardam = (destino: DestinoDoTime, opcoes: OpcoesDaRevisao = {}): ListaDaRevisao =>
  pedir({ operacao: 'review.list', payload: { scope: 'team' } }, destino, opcoes).lista!;

/** Um pedido lido que confere. `requestHash` é o que o `ork` calculou dele, e é o que uma decisão cita. */
export interface PedidoConferido extends PedidoLido { requestHash: string }

/** Lê um pedido inteiro. Se o hash, a assinatura ou a máquina não confere, recusa, e ninguém decide sobre ele. */
export function lerPedidoDaRevisao(destino: DestinoDoTime, requestHash: string, opcoes: OpcoesDaRevisao = {}): PedidoConferido {
  const lido = pedir({ operacao: 'review.read', payload: { request_hash: requestHash } }, destino, opcoes).lido!;
  if (!pedidoLidoConfere(lido, { requestHash, tenantId: destino.tenantId, teamId: destino.timeId })) recusar('memory.decision.request-altered');
  return { ...lido, requestHash: hashDoPedido(lido.request) };
}

/* --------------------------------------------------------------- decisão */

/** Uma sessão despachada não lê memória que ainda não vale, nem decide sobre ela. */
function recusarDespachada({ env = process.env }: OpcoesDaRevisao): void {
  if (sessaoDespachada(env)) recusar('memory.decision.dispatched-session');
}

/** Só uma pessoa, num terminal e fora de sessão despachada, revisa ou troca perfil. Roda antes de falar com a instância. */
function exigirPessoa(opcoes: OpcoesDaDecisao): TerminalDoBuilder {
  recusarDespachada(opcoes);
  const { terminal = terminalDoProcesso() } = opcoes;
  if (!terminal.interativo) recusar('memory.decision.terminal-required');
  return terminal;
}

/** Os pedidos que aguardam, para quem está no terminal. */
export function listarNoTerminal(destino: DestinoDoTime, opcoes: OpcoesDaDecisao = {}): ListaDaRevisao {
  exigirPessoa(opcoes);
  return lerPedidosQueAguardam(destino, opcoes);
}

/** O PR que a recusa deixa aberto na forja, ou `nao-lido` quando não deu para ver se há um. */
export type PrAberto = PrDaMemoria | 'nao-lido';

/** Como o pedido ficou. `pedido` é o que o `ork` leu por último, e não vem quando a instância aceitou a decisão. */
export type PedidoRevisado = {
  requestHash: string;
  /** Só na obrigatória recusada, quando há o que fechar ou conferir na forja. */
  prAberto?: PrAberto;
} & (
  /** `mergeProprio`: a aprovação saiu sem pergunta, porque o merge é da conta de quem revisa. */
  | { situacao: 'decidido'; estado: Exclude<EstadoDoPedido, 'pending'>; mergeProprio?: true }
  /** Já estava decidido quando foi lido: ninguém respondeu nada. */
  | { situacao: 'ja-decidido'; estado: EstadoDoPedido; pedido: PedidoConferido }
  /** A decisão foi enviada, e não se sabe se este `ork` a gravou. O estado é o da leitura seguinte. */
  | { situacao: 'resposta-perdida'; estado: EstadoDoPedido; pedido: PedidoConferido }
);

/** Pede o motivo da recusa. Sem motivo, ou com um maior que o do contrato, nada é enviado. */
function perguntarMotivo(terminal: TerminalDoBuilder, tela: number): string {
  const { linhas, escrever } = folha(tela);
  escrever(textosDaRevisao().pergunta.motivo(LIMITE_DO_MOTIVO));
  const motivo = terminal.perguntar(`${linhas.join('\n')}\n> `)?.trim() ?? '';
  if (motivo === '' || [...motivo].length > LIMITE_DO_MOTIVO) recusar('memory.decision.reason-missing');
  return motivo;
}

/** O que a forja diz de uma obrigatória. Com a leitura que falhou, a aprovação não sai, e a recusa continua disponível. */
type NaForja = Extract<MergeDaMemoria, { evidencia: object }> | { evidencia: null; motivo: string; aberto: PrAberto | null };

function lerNaForja({ request }: PedidoConferido, { inscricaoId }: DestinoDoTime, { env, forja }: OpcoesDaDecisao): NaForja {
  try {
    return lerMergeDaMemoria({ pedido: request, inscricaoId }, { ...forja, env });
  } catch (e) {
    const { message: motivo } = e as Error;
    if (!/^(?:forja|memory)\.[a-z.-]+$/.test(motivo)) throw e;
    return { evidencia: null, motivo, aberto: 'nao-lido' };
  }
}

/** O merge de outra conta, ou por que não há evidência e qual PR a recusa não fecha. */
function escreverMerge(naForja: NaForja, daFolha: Folha): void {
  const t = textosDaRevisao().merge, { escrever } = daFolha;
  if (naForja.evidencia) {
    escrever(t.deOutraConta);
    return escreverEvidencia(naForja.evidencia, daFolha);
  }
  const { motivo, aberto } = naForja;
  if (aberto === 'nao-lido') return escrever(t.naoLido(motivo));
  escrever(motivo === 'memory.decision.merge-mismatch' ? t.naoServe : t.semMerge);
  if (aberto) escrever(t.aberto(aberto.numero, aberto.url));
}

/** Mostra o pedido inteiro e espera a palavra. Outra resposta, linha vazia ou fim da entrada não decidem. */
function perguntarDecisao(pedido: PedidoConferido, naForja: NaForja | null, terminal: TerminalDoBuilder, opcoes: OpcoesDaDecisao): Decisao {
  const { largura = process.stderr.columns, relogio = () => new Date() } = opcoes;
  const { pergunta } = textosDaRevisao(), tela = limiteDaTela(largura), daFolha = folha(tela), { linhas, escrever } = daFolha;
  if (naForja) {
    escreverMerge(naForja, daFolha);
    linhas.push('');
  }
  // Sem a evidência do merge, a instância não aprova uma obrigatória.
  const evidence = naForja?.evidencia ?? null, podeAprovar = naForja === null || evidence !== null;
  escrever(podeAprovar ? pergunta.decidir(PALAVRA_APROVAR, PALAVRA_RECUSAR) : pergunta.soRecusar(PALAVRA_RECUSAR));
  const palavra = terminal.perguntar(`${textoDoPedido(pedido, { largura, agora: relogio() })}\n\n${linhas.join('\n')}\n> `)?.trim();
  const request_hash = pedido.requestHash;
  if (palavra === PALAVRA_RECUSAR) return { operacao: 'review.refuse', payload: { request_hash, reason: perguntarMotivo(terminal, tela) } };
  if (palavra !== PALAVRA_APROVAR) recusar('memory.decision.unconfirmed');
  if (naForja?.evidencia === null) throw new Error(naForja.motivo);
  return { operacao: 'review.approve', payload: { request_hash, evidence } };
}

/**
 * A decisão pode ter sido gravada mesmo sem o aceite. A instância usa `memory.instance.*` até para o erro do fim da
 * transação, e um motivo que o `ork` não conhece também não diz se ela gravou. `memory.instance.undeclared` é a exceção:
 * a operação ainda não existe nela, e só o operador resolve.
 */
const semCerteza = (resposta: Exclude<RespostaDoOrkmind, { tipo: 'ok' }>, { operacao }: Decisao | Troca): boolean => (resposta.tipo === 'falha'
  ? resposta.motivo !== 'memory.transport.unavailable' : efeitoDaRecusa(resposta.motivo, operacao).marca === 'fica');

/**
 * Lê um pedido, mostra-o no terminal, pergunta e envia a decisão. A recusa da instância sai como `Error` com o motivo dela.
 * Sem a certeza de que a decisão foi gravada, só a leitura é feita de novo.
 */
export function revisarNoTerminal(destino: DestinoDoTime, requestHash: string, opcoes: OpcoesDaDecisao = {}): PedidoRevisado {
  const terminal = exigirPessoa(opcoes), lido = lerPedidoDaRevisao(destino, requestHash, opcoes);
  if (lido.status !== 'pending') return { requestHash, situacao: 'ja-decidido', estado: lido.status, pedido: lido };
  const naForja = lido.request.payload.importance === 'mandatory' ? lerNaForja(lido, destino, opcoes) : null, evidence = naForja?.evidencia;
  const mergeProprio = evidence?.merged_by === personIdDaInscricao(destino.inscricaoId, opcoes.env);
  const decisao: Decisao = evidence && mergeProprio ? { operacao: 'review.approve', payload: { request_hash: lido.requestHash, evidence } }
    : perguntarDecisao(lido, naForja, terminal, opcoes);
  const resposta = perguntarAInstancia(decisao, destino, opcoes);
  const aberto = naForja?.evidencia === null ? naForja.aberto : null, daRecusa = aberto === null ? {} : { prAberto: aberto };
  if (resposta.tipo === 'ok') {
    return decisao.operacao === 'review.refuse' ? { requestHash, situacao: 'decidido', estado: 'refused', ...daRecusa }
      : { requestHash, situacao: 'decidido', estado: 'approved', ...(mergeProprio ? { mergeProprio } : {}) };
  }
  if (!semCerteza(resposta, decisao)) throw new Error(resposta.motivo);
  let depois: PedidoConferido;
  try { depois = lerPedidoDaRevisao(destino, requestHash, opcoes); } catch { return recusar('memory.decision.uncertain'); }
  return { requestHash, situacao: 'resposta-perdida', estado: depois.status, pedido: depois, ...(depois.status === 'refused' ? daRecusa : {}) };
}

/* ------------------------------------------------------ autor e perfil */

/** Até 50 pedidos da própria pessoa no time, em qualquer estado, do mais novo para o mais antigo. Não precisa de terminal. */
export function lerMeusPedidos(destino: DestinoDoTime, opcoes: OpcoesDaRevisao = {}): ListaDaRevisao {
  recusarDespachada(opcoes);
  return pedir({ operacao: 'review.list', payload: { scope: 'own' } }, destino, opcoes).lista!;
}

/** Quem muda de perfil no time do destino, e o perfil novo. */
export interface TrocaDePerfil { personId: string; perfil: PerfilDoTime }

/**
 * Mostra a troca no terminal, pede a palavra e envia o pedido uma vez só. Volta quando a instância aceitou, e a recusa dela
 * sai como `Error` com o motivo. Sem a certeza de que o perfil mudou, o motivo diz isso, e a pessoa decide se repete.
 */
export function trocarPerfilNoTerminal(destino: DestinoDoTime, { personId, perfil }: TrocaDePerfil, opcoes: OpcoesDaDecisao = {}): void {
  const terminal = exigirPessoa(opcoes), { largura = process.stderr.columns } = opcoes;
  const t = textosDaRevisao().perfil, { linhas, escrever, campo } = folha(limiteDaTela(largura));
  escrever(t.titulo);
  campo(t.campos.pessoa, personId);
  campo(t.campos.time, t.timeNoTenant(destino.timeId, destino.tenantId));
  campo(t.campos.perfil, textosDaMarcacao().previa.perfis[perfil]);
  linhas.push('');
  escrever(t.pergunta(PALAVRA_TROCAR));
  const palavra = terminal.perguntar(`${linhas.join('\n')}\n> `)?.trim();
  if (palavra !== PALAVRA_TROCAR) recusar('memory.decision.unconfirmed');
  const troca: Troca = { operacao: 'profile.change', payload: { person_id: personId, profile: perfil } };
  const resposta = perguntarAInstancia(troca, destino, opcoes);
  if (resposta.tipo === 'ok') return;
  if (semCerteza(resposta, troca)) recusar('memory.decision.profile-uncertain');
  throw new Error(resposta.motivo);
}

/* ---------------------------------------------------------------- textos */

/** Como o texto aparece: as colunas da tela e a hora de agora, que decide se a data leva o ano. */
interface Tela { largura?: number; agora?: Date }

/** O hash, os dados e o título de um pedido numa lista. O título vem de fora e fica numa linha só. */
const linhasDoItem = (item: ItemDaRevisao, dados: readonly string[]): string[] =>
  [`  ${item.request_hash}`, `    ${dados.join(', ')}`, `    ${textosDaMarcacao().previa.campos.titulo}: ${emUmaLinha(item.title)}`];

/** A lista dos pedidos que aguardam. */
export function textoDosQueAguardam({ total, items }: ListaDaRevisao, destino: DestinoDoTime, agora?: Date): string {
  const t = textosDaRevisao().lista, { importancias } = textosDaMarcacao().previa, { tenantId, timeId } = destino;
  if (items.length === 0) return t.vazia(timeId, tenantId);
  return [
    t.aguardam(total, timeId, tenantId), ...(total > items.length ? [t.soOsPrimeiros(items.length)] : []),
    ...items.flatMap((item) => linhasDoItem(item, [
      t.recebido(formatarDataHoraRotulada(item.received_at, { agora })), t.autor(item.person_id), t.importancia(importancias[item.importance]),
    ])),
    t.comoLer,
  ].join('\n');
}

/** Os pedidos da própria pessoa, com o estado de cada um e o motivo dos recusados, que também fica numa linha só. */
export function textoDosMeusPedidos({ total, items }: ListaDaRevisao, destino: DestinoDoTime, agora?: Date): string {
  const { lista, meus: t, estados, pedido: { campos } } = textosDaRevisao(), { importancias } = textosDaMarcacao().previa;
  const { tenantId, timeId } = destino;
  if (items.length === 0) return t.vazia(timeId, tenantId);
  return [
    t.enviados(total, timeId, tenantId), ...(total > items.length ? [t.soOsUltimos(items.length)] : []),
    ...items.flatMap((item) => {
      const reason = item.decision?.reason ?? null;
      return [
        ...linhasDoItem(item, [lista.recebido(formatarDataHoraRotulada(item.received_at, { agora })), lista.importancia(importancias[item.importance])]),
        `    ${campos.estado}: ${estados[item.status]}`, ...(reason === null ? [] : [`    ${campos.motivo}: ${emUmaLinha(reason)}`]),
      ];
    }),
  ].join('\n');
}

/** A troca que a instância aceitou. Sem quebra de linha no fim. */
export function textoDoPerfilTrocado({ personId, perfil }: TrocaDePerfil, { timeId, tenantId }: DestinoDoTime, { largura }: Tela = {}): string {
  const t = textosDaRevisao().perfil, { linhas, escrever } = folha(limiteDaTela(largura));
  escrever(t.trocado(personId, textosDaMarcacao().previa.perfis[perfil], t.timeNoTenant(timeId, tenantId)));
  escrever(t.comoUsar);
  return linhas.join('\n');
}

function escreverEvidencia({ host, endpoint, commit, merged_by }: EvidenciaDoMerge, { campo }: Folha): void {
  const { campos } = textosDaRevisao().pedido;
  campo(campos.merge, `${host}, ${endpoint}`);
  campo(campos.commit, commit);
  campo(campos.quemFezOMerge, merged_by);
}

/** O hash, o estado e a decisão, quando há. */
function escreverSituacao(pedido: PedidoConferido, daFolha: Folha, agora?: Date): void {
  const { escrever, campo } = daFolha;
  const { estados, pedido: t } = textosDaRevisao(), { campos } = t, { request, decision } = pedido;
  const data = (em: string): string => formatarDataHoraRotulada(em, { agora });

  escrever(t.titulo(pedido.requestHash));
  campo(campos.recebido, data(pedido.received_at));
  campo(campos.envio, t.envios[request.operation]);
  campo(campos.estado, estados[pedido.status]);
  if (decision) {
    const { reason, evidence } = decision;
    campo(campos.quem, decision.person_id);
    campo(campos.quando, data(decision.decided_at));
    if (reason !== null) campo(campos.motivo, reason);
    if (evidence) escreverEvidencia(evidence, daFolha);
  }
}

/** O pedido conferido, com a decisão, quando há, e o registro inteiro, como na prévia. Sem quebra de linha no fim. */
export function textoDoPedido(pedido: PedidoConferido, { largura, agora }: Tela = {}): string {
  const t = textosDaRevisao().pedido, limite = limiteDaTela(largura), daFolha = folha(limite), { linhas, escrever } = daFolha;
  const { payload } = pedido.request;
  escreverSituacao(pedido, daFolha, agora);
  escrever(t.confere);

  linhas.push('');
  escrever(t.foiAssinado(payload.schema));
  // Só os ids: o catálogo guardado nesta máquina pode não ser o que o autor usou.
  const doRegistro = linhasDoRegistro(payload, [], limite);
  linhas.push(...doRegistro.linhas);
  if (doRegistro.invisiveis > 0) {
    linhas.push('');
    escrever(textosDaMarcacao().previa.invisiveis(doRegistro.invisiveis));
  }
  return linhas.join('\n');
}

/** O que aconteceu com o pedido, para quem estava no terminal. Sem quebra de linha no fim. */
export function textoDoRevisado(revisado: PedidoRevisado, tela: Tela = {}): string {
  const t = textosDaRevisao().resultado, daFolha = folha(limiteDaTela(tela.largura)), { linhas, escrever } = daFolha;
  const doPr = (): void => {
    const { prAberto } = revisado;
    if (prAberto) escrever(prAberto === 'nao-lido' ? t.prNaoLido : t.prAberto(prAberto.numero, prAberto.url));
  };
  if (revisado.situacao === 'decidido') {
    linhas.push(t.decidido[revisado.estado]);
    if (revisado.mergeProprio) escrever(t.mergeProprio);
    doPr();
    return linhas.join('\n');
  }
  if (revisado.situacao === 'ja-decidido') {
    escrever(t.jaDecidido);
    return `${textoDoPedido(revisado.pedido, tela)}\n\n${linhas.join('\n')}`;
  }
  escrever(t.perdida);
  escreverSituacao(revisado.pedido, daFolha, tela.agora);
  if (revisado.estado === 'pending') escrever(t.semDecisao);
  doPr();
  return linhas.join('\n');
}
