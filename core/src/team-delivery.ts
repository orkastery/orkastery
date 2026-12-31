/**
 * RM-121 F3: quando a fila do time é enviada, e o que cada resposta faz com o item.
 *
 * Uma trava deixa um entregador por vez. Na rodada, cada item é tentado uma vez, os que já falharam vão por último, e
 * um destino fora do ar para na segunda falha seguida. Antes de abrir o `orkmind`, o item é marcado como entrega
 * incerta: se o processo cair no meio, ninguém assina de novo um pedido que a instância pode ter guardado.
 *
 * Uma obrigatória com PR (F5) só sai da fila quando o PR existe. A instância vem primeiro: sem o aceite dela, a forja não é
 * chamada. Depois do aceite, só o PR é tentado, e o que acontece com ele não diz nada da instância.
 *
 * `enfileirarMemoria` é a função que a confirmação (F4) chama. Sem a prova de que uma pessoa confirmou, ela não grava.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { InjecaoDoAcessoRelativo } from './acesso-diretorio-validado';
import { canonical, digest } from './company-brain-contract';
import type { CodigoDeErroDaForja } from './forja/contrato';
import { pastaDoUsuario } from './maquina';
import { ProvaDaConfirmacao, consumirProva } from './team-confirmation-proof';
import { DestinoDoTime, escolherDestino, personIdDaInscricao } from './team-destination';
import { EfeitoDaRecusa, RECUSA_DESCONHECIDA, efeitoDaRecusa, hashDoPedido, montarPedido } from './team-identity-contract';
import { PASTA_DO_TIME, lerChaveDaMaquina } from './team-identity-machine';
import { SEM_RESPOSTA_CLARA } from './team-identity-publication';
import { MotivoDoPr, OpcoesDoPr, PRAZO_DO_PR_MS, abrirPrDaMemoria } from './team-mandatory-pr';
import type { PerfilDoTime, RegistroDeMemoria } from './team-memory-contract';
import {
  DestinoDoPr, DestinoGuardado, EstadoDoItem, ItemDaFila, ItemLegivel, PedidoDeMemoria, acrescentarNoLog, bytesDoPedido,
  gravarDestinoDoPr, gravarEstado, gravarNaPastaDoTime, gravarPedido, lerDaPastaDoTime, lerDestinoDoPr, lerItem, limparFila, listarFila,
  removerItem, temFila, terminarTrocas,
} from './team-queue';
import { operacaoDoRegistro } from './team-review-contract';
import { MotivoDoTransporte, enviarAoOrkmind } from './team-transport';
import { ErroDaTravaPortatil, adquirirTravaPortatil, comTravaPortatil } from './trava-portatil';

export const ARQUIVO_DOS_PERFIS = 'perfis.json';
export const CONTRATO_DOS_PERFIS = 'ork.time-perfis/v1' as const;
/** `ORK_FILA_DO_TIME=0` desliga só o início automático da entrega. */
export const VARIAVEL_DA_FILA = 'ORK_FILA_DO_TIME';
const PRIMEIRA_ESPERA_MS = 60_000;
export const ESPERA_MAXIMA_MS = 6 * 60 * 60_000;
/**
 * O PR é aberto com a trava. Por isso, as duas esperas cobrem a abertura de um PR com todos os prazos da forja e do Git
 * esgotados e, além dela, os prazos do transporte: dois para quem entrega e um para os outros comandos.
 */
const ESPERA_DA_RODADA_MS = 40_000 + PRAZO_DO_PR_MS;
const ESPERA_DO_COMANDO_MS = 20_000 + PRAZO_DO_PR_MS;
const FALHAS_SEGUIDAS = 2;
const LIMITE_DOS_PERFIS = 1024 * 1024;

export type MotivoDaEntrega =
  | 'memory.queue.busy'
  | 'memory.queue.insecure'
  | 'memory.queue.item-missing'
  | 'memory.queue.item-unreadable'
  | 'memory.queue.item-uncertain'
  | 'memory.queue.item-not-refused'
  | 'memory.identity.profile-missing';

export interface OpcoesDaEntrega {
  env?: NodeJS.ProcessEnv;
  relogio?: () => Date;
  enviar?: typeof enviarAoOrkmind;
  /** Quanto esperar a trava. Sem ele, `ESPERA_DA_RODADA_MS` na rodada e `ESPERA_DO_COMANDO_MS` nos outros comandos. */
  esperarTravaMs?: number;
  injecao?: InjecaoDoAcessoRelativo;
  /** Como falar com a forja, para abrir o PR da obrigatória. */
  forja?: Omit<OpcoesDoPr, 'env'>;
}
export interface OpcoesDoInicio {
  env?: NodeJS.ProcessEnv;
  relogio?: () => Date;
  /** O `index.js` do `ork`. */
  cli?: string;
}

/**
 * O que aconteceu com um item. `motivo` nulo é entrega confirmada, e o item saiu da fila. Nesse caso, `resultado` nulo diz
 * que a instância já tinha a memória e que só o PR foi aberto agora.
 */
export interface Tentativa {
  requestId: string; motivo: string | null; resultado: string | null; estado: EstadoDoItem | null;
  /** A instância já tem a memória, e o PR ainda não foi aberto. Nos outros casos, o campo não existe. */
  faltaPr?: true;
}
export interface Rodada {
  /** Outro processo estava entregando durante toda a espera. Nada foi feito. */
  ocupada: boolean;
  tentativas: Tentativa[];
  /** Itens que cabiam nesta rodada e ficaram sem envio porque ela parou antes. */
  semEnvio: number;
}

type AcaoDoLog = 'entregar' | 'reenviar' | 'refazer' | 'descartar' | 'conferir';

const recusar = (motivo: MotivoDaEntrega | MotivoDoPr): never => { throw new Error(motivo); };
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** R15 para o que não é resposta da instância. O destino que falta é daqui mesmo: nenhum processo é aberto. */
const PROCESSO_NAO_ABRIU: EfeitoDaRecusa = { fila: 'tenta-de-novo', marca: 'volta', rodada: 'termina' };
const RESPOSTA_PERDIDA: EfeitoDaRecusa = { fila: 'tenta-de-novo', marca: 'fica', rodada: 'conta' };
const efeitoDaFalha = (motivo: MotivoDoTransporte): EfeitoDaRecusa =>
  motivo === 'memory.transport.unavailable' ? PROCESSO_NAO_ABRIU : RESPOSTA_PERDIDA;

/** Sem ler o destino do PR, não dá para saber se a instância já tem a memória. Nada é enviado. */
const DESTINO_ILEGIVEL: EfeitoDaRecusa = { fila: 'espera-o-builder', marca: 'fica', rodada: 'segue' };
/** Só estes motivos do PR são tentados de novo sozinhos. A instância já aceitou, então a entrega não é incerta. */
const efeitoDoPr = (motivo: string): EfeitoDaRecusa => ({
  fila: /^(?:forja\.|memory\.destination\.|memory\.mandatory\.(?:uncertain|branch-refused)$)/.test(motivo) ? 'tenta-de-novo' : 'espera-o-builder',
  marca: 'sai', rodada: 'segue',
});

/** 1 minuto depois da primeira falha, dobrando até 6 horas. */
export const esperaDepoisDe = (tentativas: number): number =>
  Math.min(PRIMEIRA_ESPERA_MS * 2 ** (Math.max(tentativas, 1) - 1), ESPERA_MAXIMA_MS);

/** O item pode ser enviado agora, sem comando do builder. */
export function estaVencido({ estado }: ItemDaFila, agora: Date): boolean {
  if (!estado) return true;
  if (estado.esperaBuilder) return false;
  if (!estado.proximaTentativaEm) return true;
  const falta = Date.parse(estado.proximaTentativaEm) - agora.getTime();
  // Mais que a espera máxima só acontece com relógio atrasado, que adiaria o item sem limite.
  return falta <= 0 || falta > ESPERA_MAXIMA_MS;
}

/** O log ajuda a entender a fila; uma falha nele não muda a entrega. */
function registrar(acao: AcaoDoLog, item: { requestId: string; pedido: object | null }, motivo: string | null,
  o: { env: NodeJS.ProcessEnv; relogio: () => Date }, mais: { resultado?: string; substituto?: string; pr?: number } = {}): void {
  try {
    acrescentarNoLog({ em: o.relogio().toISOString(), acao, requestId: item.requestId,
      requestHash: item.pedido && hashDoPedido(item.pedido), motivo, ...mais }, o.env);
  } catch { /* o log é informativo */ }
}

type Contexto = Required<Omit<OpcoesDaEntrega, 'esperarTravaMs'>> & Pick<OpcoesDaEntrega, 'esperarTravaMs'>;
const contexto = (o: OpcoesDaEntrega): Contexto => ({
  env: o.env ?? process.env, relogio: o.relogio ?? (() => new Date()), enviar: o.enviar ?? enviarAoOrkmind,
  injecao: o.injecao ?? {}, forja: o.forja ?? {}, esperarTravaMs: o.esperarTravaMs,
});

/** Roda com a trava da entrega, depois de terminar a troca que uma queda interrompeu. Trava ocupada devolve `null`. */
function comTravaDaEntrega<T>(o: Contexto, esperaPadraoMs: number, executar: (trocas: Map<string, string>) => T): T | null {
  const alvo = path.join(fs.realpathSync(pastaDoUsuario(o.env)), PASTA_DO_TIME, 'entrega');
  let trava;
  try { trava = adquirirTravaPortatil(alvo, 'fila do time', { esperarMs: o.esperarTravaMs ?? esperaPadraoMs }); }
  catch (e) {
    if (e instanceof ErroDaTravaPortatil && e.codigo === 'trava.portatil.insegura') return recusar('memory.queue.insecure');
    throw e;
  }
  if (!trava) return null;
  try { return executar(terminarTrocas(o.env, o.injecao)); } finally { trava.liberar(); }
}

/** Um comando sobre a fila: sem fila não há item, e trava ocupada é recusa. */
function comando<T>(o: Contexto, executar: (trocas: Map<string, string>) => T): T {
  if (!temFila(o.env)) recusar('memory.queue.item-missing');
  const feito = comTravaDaEntrega(o, ESPERA_DO_COMANDO_MS, (trocas) => ({ valor: executar(trocas) }));
  return feito ? feito.valor : recusar('memory.queue.busy');
}

const itemOuRecusa = (requestId: string, env: NodeJS.ProcessEnv): ItemDaFila =>
  lerItem(requestId, env) ?? recusar('memory.queue.item-missing');
const legivelOuRecusa = (item: ItemDaFila): ItemLegivel => item.pedido ? item : recusar('memory.queue.item-unreadable');

const destinoDoItem = ({ pedido }: ItemLegivel, env: NodeJS.ProcessEnv): DestinoDoTime =>
  escolherDestino({ tenantId: pedido.tenant_id, timeId: pedido.team_id }, env);

/** O que se sabe do recebimento de um item: `faltaPr` é certeza de que a instância o tem, e `incerta` é dúvida. */
export function recebimentoDoItem({ requestId, estado }: ItemDaFila, env: NodeJS.ProcessEnv = process.env): { incerta: boolean; faltaPr?: true } {
  const pr = lerDestinoDoPr(requestId, env);
  if (pr === 'ilegivel') return { incerta: true };
  return pr?.recebidoEm ? { incerta: false, faltaPr: true } : { incerta: estado?.incerta ?? false };
}

const repositorioDe = ({ forja, host, repositorio }: DestinoDoPr): string => JSON.stringify([forja, host, repositorio]);

/**
 * Abre o PR, ou acha o que já existe, e devolve o número dele ou o motivo da falha. `semForja` tem os repositórios cuja
 * forja não respondeu nesta rodada: neles, a forja não é chamada de novo.
 */
function tentarPr(item: ItemLegivel, { recebidoEm: _, ...destino }: DestinoGuardado, o: Contexto, semForja: Set<string>): number | string {
  const repositorio = repositorioDe(destino);
  if (semForja.has(repositorio)) return 'forja.indisponivel';
  try {
    const { inscricaoId } = destinoDoItem(item, o.env);
    return abrirPrDaMemoria({ pedido: item.pedido, destino, inscricaoId }, { ...o.forja, env: o.env }).numero;
  } catch (e) {
    // Um erro sem motivo tipado também é incerto. Se ele subisse, os outros envios da rodada não sairiam.
    const { message } = e as Error, motivo = /^(?:forja|memory)\.[a-z.-]+$/.test(message) ? message : 'memory.mandatory.uncertain';
    if (motivo === 'memory.mandatory.uncertain' || SEM_RESPOSTA_CLARA.has(motivo as CodigoDeErroDaForja)) semForja.add(repositorio);
    return motivo;
  }
}

/**
 * Envia os bytes do item uma vez, aplica a resposta e abre o PR da obrigatória que a instância já tem. `rodada` nula diz que
 * a instância não foi chamada. Quem chama segura a trava.
 */
function tentar(item: ItemLegivel, acao: 'entregar' | 'reenviar', o: Contexto, semForja: Set<string>):
  { tentativa: Tentativa; rodada: EfeitoDaRecusa['rodada'] | null } {
  const { requestId, estado: anterior } = item;
  const tentativas = (anterior?.tentativas ?? 0) + 1;
  const inicio = o.relogio();
  const proxima = () => new Date(o.relogio().getTime() + esperaDepoisDe(tentativas)).toISOString();
  const marcado: EstadoDoItem = {
    tentativas, ultimoMotivo: anterior?.ultimoMotivo ?? null, ultimaTentativaEm: inicio.toISOString(),
    proximaTentativaEm: proxima(), incerta: true, esperaBuilder: false, substituto: anterior?.substituto ?? null,
  };
  const falhou = (motivo: string, efeito: EfeitoDaRecusa) => {
    const esperaBuilder = efeito.fila === 'espera-o-builder';
    const estado: EstadoDoItem = {
      ...marcado, ultimoMotivo: motivo, esperaBuilder, proximaTentativaEm: esperaBuilder ? null : proxima(),
      incerta: efeito.marca === 'fica' || (efeito.marca === 'volta' && (anterior?.incerta ?? false)),
    };
    gravarEstado(requestId, estado, o.env, o.injecao);
    if (acao === 'reenviar' || motivo !== anterior?.ultimoMotivo) registrar(acao, item, motivo, o);
    return { tentativa: { requestId, motivo, resultado: null, estado }, rodada: efeito.rodada };
  };

  /** Com a memória já na instância, o item só sai da fila quando o PR existe. */
  const terminarComPr = (pr: DestinoGuardado, resultado: string | null): Tentativa => {
    const feito = tentarPr(item, pr, o, semForja);
    if (typeof feito === 'string') return { ...falhou(feito, efeitoDoPr(feito)).tentativa, faltaPr: true };
    removerItem(requestId, o.env, o.injecao);
    registrar(acao, item, null, o, { pr: feito });
    return { requestId, motivo: null, resultado, estado: null };
  };

  const pr = lerDestinoDoPr(requestId, o.env);
  if (pr === 'ilegivel') return { ...falhou('memory.mandatory.destination-unreadable', DESTINO_ILEGIVEL), rodada: null };
  if (pr?.recebidoEm) return { tentativa: terminarComPr(pr, null), rodada: null };

  let destino: DestinoDoTime;
  try { destino = destinoDoItem(item, o.env); }
  catch (e) { return falhou((e as Error).message, PROCESSO_NAO_ABRIU); }
  gravarEstado(requestId, marcado, o.env, o.injecao);
  const resposta = o.enviar(item.bytes, destino, { env: o.env });
  if (resposta.tipo === 'falha') return falhou(resposta.motivo, efeitoDaFalha(resposta.motivo));
  if (resposta.tipo === 'recusa') return falhou(resposta.motivo, efeitoDaRecusa(resposta.motivo, item.pedido.operation));
  if (pr) gravarDestinoDoPr(requestId, { ...pr, recebidoEm: o.relogio().toISOString() }, o.env, o.injecao);
  else removerItem(requestId, o.env, o.injecao);
  registrar(acao, item, null, o, { resultado: resposta.resultado });
  const recebida: Tentativa = { requestId, motivo: null, resultado: resposta.resultado, estado: null };
  return { tentativa: pr ? terminarComPr(pr, resposta.resultado) : recebida, rodada: 'segue' };
}

const destinoDe = ({ pedido }: ItemLegivel): string => JSON.stringify([pedido.tenant_id, pedido.team_id]);

/** Os nunca tentados primeiro, do mais antigo ao mais novo; depois, o que está há mais tempo sem tentativa. */
const vezDoItem = ({ pedido, requestId, estado }: ItemLegivel): string =>
  [estado ? '1' : '0', estado?.ultimaTentativaEm ?? '', pedido.created_at, requestId].join(' ');

/** Uma rodada de entrega, com a trava. `todos` inclui o que espera o builder ou a próxima tentativa. */
function rodar(acao: 'entregar' | 'reenviar', todos: boolean, o: Contexto): Rodada {
  limparFila(o.relogio(), o.env);
  const tentados = new Set<string>(), parados = new Set<string>(), seguidas = new Map<string, number>(), semForja = new Set<string>();
  const tentativas: Tentativa[] = [];
  // A fila é relida a cada item: um envio que chega durante a rodada entra nela.
  const naVez = (): ItemLegivel[] => listarFila(o.env)
    .filter((item): item is ItemLegivel => item.pedido !== null && !tentados.has(item.requestId) && (todos || estaVencido(item, o.relogio())))
    .sort((a, b) => (vezDoItem(a) < vezDoItem(b) ? -1 : 1));
  // O que só espera o PR depende da forja, e o resto, da instância.
  const podeIr = (item: ItemLegivel): boolean => {
    const pr = lerDestinoDoPr(item.requestId, o.env);
    return pr !== null && pr !== 'ilegivel' && pr.recebidoEm ? !semForja.has(repositorioDe(pr)) : !parados.has(destinoDe(item));
  };
  for (;;) {
    const item = naVez().find(podeIr);
    if (!item) return { ocupada: false, tentativas, semEnvio: naVez().length };
    tentados.add(item.requestId);
    const destino = destinoDe(item), { tentativa, rodada } = tentar(item, acao, o, semForja);
    tentativas.push(tentativa);
    if (rodada === null) continue;
    const falhas = rodada === 'conta' ? (seguidas.get(destino) ?? 0) + 1 : 0;
    seguidas.set(destino, falhas);
    if (rodada === 'termina' || falhas >= FALHAS_SEGUIDAS) parados.add(destino);
    // A instância aceitou: o que esperava por ela neste destino pode ir agora. Quem só espera o PR continua esperando.
    if (tentativa.motivo === null || tentativa.faltaPr) {
      for (const outro of listarFila(o.env)) {
        if (!outro.pedido || !outro.estado || outro.estado.esperaBuilder || destinoDe(outro) !== destino ||
          tentados.has(outro.requestId) || estaVencido(outro, o.relogio()) || recebimentoDoItem(outro, o.env).faltaPr) continue;
        gravarEstado(outro.requestId, { ...outro.estado, proximaTentativaEm: null }, o.env, o.injecao);
      }
    }
  }
}

/** Entrega os itens vencidos. Com outro entregador trabalhando durante toda a espera, não faz nada. */
export function entregarFila(opcoes: OpcoesDaEntrega = {}): Rodada {
  const o = contexto(opcoes);
  if (!temFila(o.env)) return { ocupada: false, tentativas: [], semEnvio: 0 };
  return comTravaDaEntrega(o, ESPERA_DA_RODADA_MS, () => rodar('entregar', false, o)) ??
    { ocupada: true, tentativas: [], semEnvio: 0 };
}

/** Envia agora os mesmos bytes de um item, mesmo que ele espere o builder ou a próxima tentativa. */
export function reenviarItem(requestId: string, opcoes: OpcoesDaEntrega = {}): Tentativa {
  const o = contexto(opcoes);
  return comando(o, () => tentar(legivelOuRecusa(itemOuRecusa(requestId, o.env)), 'reenviar', o, new Set()).tentativa);
}

/** Envia agora todos os itens, na ordem e com a parada da rodada. */
export function reenviarTodos(opcoes: OpcoesDaEntrega = {}): Rodada {
  const o = contexto(opcoes);
  if (!temFila(o.env)) return { ocupada: false, tentativas: [], semEnvio: 0 };
  return comando(o, () => rodar('reenviar', true, o));
}

/**
 * Tira o item da fila, legível ou não. `incerta` diz que a instância pode já ter o pedido, e `faltaPr`, que ela tem e que a
 * memória fica sem PR.
 */
export function descartarItem(requestId: string, opcoes: OpcoesDaEntrega = {}): { requestId: string; incerta: boolean; faltaPr?: true } {
  const o = contexto(opcoes);
  return comando(o, () => {
    const item = itemOuRecusa(requestId, o.env), recebimento = recebimentoDoItem(item, o.env);
    removerItem(requestId, o.env, o.injecao);
    registrar('descartar', item, item.estado?.ultimoMotivo ?? null, o);
    return { requestId, ...recebimento };
  });
}

/**
 * O catálogo que o próprio registro cita. A F1 já conferiu o registro com o catálogo do time quando ele entrou na
 * fila, e quem confere de novo é a instância.
 */
const catalogoCitado = (r: RegistroDeMemoria): object[] => {
  const citados = [r.context, ...r.layer_tags.map((tag) => tag.context), { kind: 'team', id: r.team_id }];
  return [...new Map(citados.map(({ kind, id }) => [JSON.stringify([kind, id]),
    { schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: r.tenant_id, id, kind, title: id }])).values()];
};

export interface Enfileirado { requestId: string; requestHash: string; entregaIniciada: boolean }

/**
 * Troca um item recusado por outro pedido, com a data, a chave e o perfil de agora. Item incerto é recusado, porque a
 * instância pode já ter a memória, e o que só espera o PR também, porque ela já tem. Repetir depois de uma queda usa o mesmo
 * substituto, e o PR da obrigatória é o que a pessoa confirmou.
 *
 * Uma gravação direta de quem não pode mais gravar assim vira envio para a revisão. O contrário não acontece: a pessoa
 * confirmou que a memória passaria pela revisão.
 */
export function refazerItem(requestId: string, opcoes: OpcoesDaEntrega & OpcoesDoInicio = {}): Enfileirado {
  const o = contexto(opcoes);
  const novo = comando(o, (trocas) => {
    const trocado = trocas.get(requestId);
    if (trocado) return legivelOuRecusa(itemOuRecusa(trocado, o.env)).pedido;
    const item = legivelOuRecusa(itemOuRecusa(requestId, o.env));
    const { pedido: antigo, estado } = item, pr = lerDestinoDoPr(requestId, o.env);
    if (pr === 'ilegivel') return recusar('memory.mandatory.destination-unreadable');
    if (pr?.recebidoEm) return recusar('memory.queue.item-not-refused');
    if (estado?.incerta) recusar('memory.queue.item-uncertain');
    // Motivo desconhecido sempre deixa a marca, então aqui só falta separar o que não veio da instância.
    if (!estado?.ultimoMotivo || efeitoDaRecusa(estado.ultimoMotivo) === RECUSA_DESCONHECIDA) return recusar('memory.queue.item-not-refused');
    // Um substituto anotado que está na fila e não terminou a troca está ilegível.
    if (estado.substituto && lerItem(estado.substituto, o.env)) recusar('memory.queue.item-unreadable');

    const destino = destinoDoItem(item, o.env);
    const perfil = perfilGuardado(destino, o.env) ?? recusar('memory.identity.profile-missing');
    const personId = personIdDaInscricao(destino.inscricaoId, o.env), maquina = lerChaveDaMaquina(o.env);
    const substituto = estado.substituto ?? randomUUID();
    const registro = { ...antigo.payload, author: { person_id: personId, machine_id: maquina.machineId, profile: perfil as PerfilDoTime } };
    const operacao = antigo.operation === 'memory.write' ? operacaoDoRegistro(registro) : 'memory.submit';
    const pedido = montarPedido({
      requestId: substituto, tenantId: destino.tenantId, teamId: destino.timeId, personId, maquina, hora: o.relogio(),
      operacao, registro, catalogo: catalogoCitado(antigo.payload),
    });
    bytesDoPedido(pedido);
    // A ordem importa: o antigo aponta o substituto antes de ele existir, e só sai depois de ele estar no disco.
    gravarEstado(requestId, { ...estado, substituto }, o.env, o.injecao);
    if (pr) gravarDestinoDoPr(substituto, pr, o.env, o.injecao);
    gravarPedido(pedido, o.env, o.injecao);
    removerItem(requestId, o.env, o.injecao);
    registrar('refazer', item, estado.ultimoMotivo, o, { substituto });
    return pedido;
  });
  return { requestId: novo.request_id, requestHash: hashDoPedido(novo), entregaIniciada: iniciarEntrega(opcoes) };
}

/** Os perfis guardados. Arquivo inseguro ou fora do formato vale como nenhum: `conferir` o grava de novo. */
function lerPerfis(env: NodeJS.ProcessEnv): Record<string, unknown>[] {
  try {
    const v: unknown = JSON.parse(lerDaPastaDoTime(ARQUIVO_DOS_PERFIS, LIMITE_DOS_PERFIS, env) ?? 'null');
    return ehObjeto(v) && v.contrato === CONTRATO_DOS_PERFIS && Array.isArray(v.perfis) ? v.perfis.filter(ehObjeto) : [];
  } catch { return []; }
}
const perfilDoDestino = (d: DestinoDoTime) => (p: Record<string, unknown>): boolean => p.tenantId === d.tenantId && p.timeId === d.timeId;

/** O último perfil que a instância deste destino devolveu, ou `null`. */
export function perfilGuardado(destino: DestinoDoTime, env: NodeJS.ProcessEnv = process.env): string | null {
  const perfil = lerPerfis(env).find(perfilDoDestino(destino))?.perfil;
  return typeof perfil === 'string' ? perfil : null;
}

/** Troca o perfil deste destino pelo que a instância acabou de devolver. */
export function guardarPerfil(destino: DestinoDoTime, perfil: string, conferidoEm: Date,
  env: NodeJS.ProcessEnv = process.env): void {
  comTravaPortatil(path.join(fs.realpathSync(pastaDoUsuario(env)), PASTA_DO_TIME, ARQUIVO_DOS_PERFIS), 'perfis do time', () => {
    const perfis = [...lerPerfis(env).filter((p) => !perfilDoDestino(destino)(p)),
      { tenantId: destino.tenantId, timeId: destino.timeId, perfil, conferidoEm: conferidoEm.toISOString() }];
    gravarNaPastaDoTime(ARQUIVO_DOS_PERFIS, `${JSON.stringify({ contrato: CONTRATO_DOS_PERFIS, perfis }, null, 2)}\n`, env);
  });
}

export interface IdentidadeConferida { tenantId: string; timeId: string; personId: string; machineId: string; perfil: string }

/** Pergunta à instância quem ela reconhece, espera a resposta e guarda o perfil. Não passa pela fila. */
export function conferirIdentidade(destino: DestinoDoTime, opcoes: OpcoesDaEntrega = {}): IdentidadeConferida {
  const o = contexto(opcoes), { tenantId, timeId } = destino;
  const personId = personIdDaInscricao(destino.inscricaoId, o.env), maquina = lerChaveDaMaquina(o.env);
  const pedido = montarPedido({ requestId: randomUUID(), tenantId, teamId: timeId, personId, maquina, hora: o.relogio(), operacao: 'identity.check' });
  const resposta = o.enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env: o.env });
  const motivo = resposta.tipo === 'ok' ? null : resposta.motivo;
  registrar('conferir', { requestId: pedido.request_id, pedido }, motivo, o);
  if (resposta.tipo !== 'ok') throw new Error(resposta.motivo);
  const perfil = resposta.perfil!;
  guardarPerfil(destino, perfil, o.relogio(), o.env);
  return { tenantId, timeId, personId, machineId: maquina.machineId, perfil };
}

/**
 * Abre a entrega em outro processo, sem esperar. Só abre com item vencido, e nunca com `ORK_FILA_DO_TIME=0`. Devolve
 * se o processo abriu; o que não sair agora sai na próxima batida.
 */
export function iniciarEntrega(opcoes: OpcoesDoInicio = {}): boolean {
  const { env = process.env, relogio = () => new Date(), cli = path.join(__dirname, 'index.js') } = opcoes;
  if (env[VARIAVEL_DA_FILA] === '0' || !fs.existsSync(cli)) return false;
  try {
    if (!listarFila(env).some((item) => item.pedido && estaVencido(item, relogio()))) return false;
    const filho = spawn(process.execPath, [cli, 'memory', 'time', 'entregar', '--silencioso'],
      { cwd: pastaDoUsuario(env), detached: true, stdio: 'ignore', env });
    // Sem ouvinte, a falha ao abrir derrubaria quem enfileirou.
    filho.on('error', () => undefined);
    filho.unref();
    return filho.pid !== undefined;
  } catch { return false; }
}

export interface MemoriaParaAFila {
  registro: unknown; catalogo: readonly unknown[]; destino: DestinoDoTime;
  /** Guardados por quem confirma antes de chamar: repetir depois de uma queda leva os mesmos bytes. */
  requestId: string; criadoEm: string;
  /** O que a prévia mostrou. Sem ela, `memory.submit`. */
  operacao?: PedidoDeMemoria['operation'];
  /** O PR da obrigatória que a prévia mostrou. Sem ele, nenhum. */
  pr?: DestinoDoPr | null;
  prova: ProvaDaConfirmacao;
}

/**
 * Põe uma memória na fila do time. A prova da confirmação deste registro, para este destino, com esta operação e este PR,
 * é consumida antes de tudo. O registro passa pela F1 com o catálogo recebido, e autor, time ou tenant diferente do
 * destino é recusado antes de assinar. Não espera a instância. Num lote, `iniciar: false` deixa quem chama abrir uma
 * entrega só no fim, com `iniciarEntrega`.
 *
 * O destino do PR é gravado antes do pedido. Repetir uma obrigatória que já está na fila só completa o destino que falta.
 */
export function enfileirarMemoria(memoria: MemoriaParaAFila, opcoes: OpcoesDoInicio & { iniciar?: boolean } = {}): Enfileirado {
  const { env = process.env, iniciar = true } = opcoes, { destino, requestId, criadoEm, operacao = 'memory.submit', pr = null, prova } = memoria;
  const registroSha256 = digest(memoria.registro ?? null);
  consumirProva(prova, { registroSha256, tenantId: destino.tenantId, timeId: destino.timeId, operacao, pr });
  const pedido = montarPedido({
    requestId, tenantId: destino.tenantId, teamId: destino.timeId, hora: new Date(criadoEm),
    personId: personIdDaInscricao(destino.inscricaoId, env), maquina: lerChaveDaMaquina(env),
    operacao, registro: memoria.registro, catalogo: memoria.catalogo,
  });
  const requestHash = hashDoPedido(pedido), naFila = pr && lerItem(requestId, env);
  const repetido = !!naFila?.pedido && hashDoPedido(naFila.pedido) === requestHash;
  // Outro pedido com este `request_id` mantém o destino dele, e `gravarPedido` recusa.
  if (pr && (repetido ? lerDestinoDoPr(requestId, env) === null : !naFila)) gravarDestinoDoPr(requestId, { ...pr, recebidoEm: null }, env);
  if (!repetido) gravarPedido(pedido, env);
  return { requestId, requestHash, entregaIniciada: iniciar && iniciarEntrega(opcoes) };
}
