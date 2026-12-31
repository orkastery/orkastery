/**
 * RM-121 F5: a revisão da memória do time, no contrato `orkmind.team-identity/v1`. A referência é
 * `docs/referencia/contratos/revisao-do-time-rm121.md`.
 *
 * Este módulo escolhe a operação do envio, monta o documento do PR e a evidência do merge e confere a lista e o pedido
 * que a instância devolve. Ele não fala com a forja nem com o `orkmind`, e o contrato de identidade não o importa.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { digest, matchesSchema } from './company-brain-contract';
import {
  EvidenciaDoMerge, OperacaoDoPedido, PedidoIdentificado, conferirPedido, hashDoPedido, machineIdDaChavePublica,
} from './team-identity-contract';
import type { Importancia, ReferenciaDoCatalogo, RegistroDeMemoria, TagDeCamada } from './team-memory-contract';

export const SCHEMA_DO_DOCUMENTO_DO_PR = 'orkmind.team-memory-mandatory/v1';
/** Quantos pedidos `review.list` devolve, no máximo. */
export const LIMITE_DA_LISTA = 50;
/** A branch do repositório da rede que recebe o PR de toda memória obrigatória. */
export const BRANCH_DAS_MEMORIAS = 'ork/memoria-do-time';

/** O pedido que leva uma memória: para a revisão ou direto para o time. */
export type PedidoComMemoria = Extract<PedidoIdentificado, { operation: 'memory.submit' | 'memory.write' }>;

/** Arquiteto e Liderança gravam direto o que não é obrigatório. O resto vai para a revisão. */
export function operacaoDoRegistro(registro: Pick<RegistroDeMemoria, 'importance' | 'author'>): PedidoComMemoria['operation'] {
  const { importance, author: { profile } } = registro;
  const gravaDireto = profile === 'architect' || profile === 'leadership';
  return gravaDireto && importance !== 'mandatory' ? 'memory.write' : 'memory.submit';
}

/** O que o PR mostra de uma memória obrigatória. Conteúdo, autor, `id` e `request_id` ficam de fora. */
export interface DocumentoDoPr {
  schema: typeof SCHEMA_DO_DOCUMENTO_DO_PR; tenant_id: string; team_id: string; title: string; importance: Importancia;
  context: ReferenciaDoCatalogo; layer_tags: TagDeCamada[]; request_hash: string;
}

const referencia = ({ kind, id }: ReferenciaDoCatalogo): ReferenciaDoCatalogo => ({ kind, id });

/** O documento do PR, com os campos na ordem da referência. `requestHash` é o do pedido `memory.submit`. */
export function documentoDoPr(registro: RegistroDeMemoria, requestHash: string): DocumentoDoPr {
  return {
    schema: SCHEMA_DO_DOCUMENTO_DO_PR, tenant_id: registro.tenant_id, team_id: registro.team_id, title: registro.title,
    importance: registro.importance, context: referencia(registro.context),
    layer_tags: registro.layer_tags.map(({ layer, context }) => ({ layer, context: referencia(context) })),
    request_hash: requestHash,
  };
}

/** Os bytes do arquivo do PR, em UTF-8. */
export const textoDoDocumento = (documento: DocumentoDoPr): string => `${JSON.stringify(documento, null, 2)}\n`;
export const branchDoPr = (requestHash: string): string => `ork/memoria-obrigatoria-${requestHash.slice(0, 16)}`;
export const arquivoDoPr = (requestHash: string): string => `memorias/${requestHash}.json`;

/** A evidência que `review.approve` leva. `caminho` é o do repositório da rede, e `contaId`, a conta que fez o merge. */
export function evidenciaDoMerge(merge: {
  forja: 'github' | 'gitlab'; host: string; caminho: string; id: number; commit: string; contaId: number; documento: DocumentoDoPr;
}): EvidenciaDoMerge {
  const { forja, host, caminho, id, commit, contaId, documento } = merge;
  return {
    forge: forja, host, id,
    endpoint: forja === 'github' ? `repos/${caminho}/pulls/${id}` : `projects/${encodeURIComponent(caminho)}/merge_requests/${id}`,
    commit, merged_by: `${forja}:${host}/${contaId}`, sha256: digest(documento),
  };
}

export type EstadoDoPedido = 'pending' | 'approved' | 'refused';
export interface DecisaoDoPedido { person_id: string; decided_at: string; reason: string | null; evidence: EvidenciaDoMerge | null }
export interface ItemDaRevisao {
  request_hash: string; received_at: string; status: EstadoDoPedido; person_id: string; title: string; importance: Importancia;
  context: ReferenciaDoCatalogo; layer_tags: TagDeCamada[]; decision: DecisaoDoPedido | null;
}
export interface ListaDaRevisao { total: number; items: ItemDaRevisao[] }
export interface PedidoLido {
  received_at: string; status: EstadoDoPedido; decision: DecisaoDoPedido | null; request: PedidoComMemoria; public_key: string;
}

type Valor = Record<string, any>;
const schemas = path.resolve(__dirname, __dirname.endsWith(`${path.sep}src`) ? '../../schemas' : '../schemas');
const definicoes = (nome: string): Valor => JSON.parse(fs.readFileSync(path.join(schemas, nome), 'utf8')).$defs;
const identidade = definicoes('team-identity.schema.json'), memoria = definicoes('team-memory.schema.json');
const { person_id, created_at: data } = identidade.IdentityCheck.properties;
const { title, importance, context, layer_tags } = memoria.Record.properties;
const { request_hash, reason } = identidade.ReviewRefuse.properties.payload.properties;
const { evidence } = identidade.ReviewApprove.properties.payload.properties;

const objeto = (properties: Valor): Valor => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
const nulo = { type: 'null' };
/** Os três campos que o item da lista e o pedido lido têm em comum, por estado. */
const situacao = (status: EstadoDoPedido, decision: Valor) => ({ received_at: data, status: { type: 'string', const: status }, decision });
const SITUACOES = [
  situacao('pending', nulo),
  situacao('approved', objeto({ person_id, decided_at: data, reason: nulo, evidence })),
  situacao('refused', objeto({ person_id, decided_at: data, reason, evidence: nulo })),
];
/** As respostas de leitura, com as definições dos dois schemas publicados. */
const RESPOSTAS: Valor = { $defs: {
  ...memoria, ...identidade,
  Item: { anyOf: SITUACOES.map((s) => objeto({ ...s, request_hash, person_id, title, importance, context, layer_tags })) },
  Lista: objeto({
    total: { type: 'integer', minimum: 0 }, items: { type: 'array', maxItems: LIMITE_DA_LISTA, items: { $ref: '#/$defs/Item' } },
  }),
  Lido: { anyOf: SITUACOES.map((s) => objeto({
    ...s, public_key: identidade.Machine.properties.public_key,
    request: { anyOf: ['MemorySubmit', 'MemoryWrite'].map((nome) => ({ $ref: `#/$defs/${nome}` })) },
  })) },
} };
const confere = (nome: 'Lista' | 'Lido', v: unknown): boolean => matchesSchema(RESPOSTAS, v, { $ref: `#/$defs/${nome}` });

/** O padrão do schema aceita dia e hora que não existem. */
const dataExiste = (v: string): boolean => {
  const instante = new Date(v);
  return Number.isFinite(instante.getTime()) && instante.toISOString().slice(0, 19) === v.slice(0, 19);
};
const datasExistem = ({ received_at, decision }: Pick<ItemDaRevisao, 'received_at' | 'decision'>): boolean =>
  dataExiste(received_at) && (decision === null || dataExiste(decision.decided_at));

/**
 * `total` e `items` de `review.list`, ou `null` quando algo está fora da forma. A lista também precisa ser a pedida:
 * `team` só tem pedidos que aguardam, e `own`, só os de `personId`.
 */
export function conferirLista(valor: unknown, pedida: { scope: 'team' | 'own'; personId: string }): ListaDaRevisao | null {
  if (!confere('Lista', valor)) return null;
  const lista = structuredClone(valor) as ListaDaRevisao, { total, items } = lista;
  const daPedida = (item: ItemDaRevisao): boolean =>
    pedida.scope === 'team' ? item.status === 'pending' : item.person_id === pedida.personId;
  return total >= items.length && new Set(items.map((i) => i.request_hash)).size === items.length &&
    items.every((i) => datasExistem(i) && daPedida(i)) ? lista : null;
}

/** Os campos de `review.read`, ou `null` quando algo está fora da forma. Quem o assinou é conferido em `pedidoLidoConfere`. */
export function conferirFormaDoPedidoLido(valor: unknown): PedidoLido | null {
  if (!confere('Lido', valor)) return null;
  const lido = structuredClone(valor) as PedidoLido;
  return datasExistem(lido) && matchesSchema(RESPOSTAS, lido.request.payload, { $ref: '#/$defs/Record' }) ? lido : null;
}

/** O que `result` pode dizer em cada operação da revisão. */
const RESULTADOS: Partial<Record<OperacaoDoPedido, readonly string[]>> = {
  'review.list': ['listado'],
  'review.read': ['lido'],
  'review.approve': ['aprovado', 'igual'],
  'review.refuse': ['recusado', 'igual'],
  'memory.write': ['gravado', 'igual'],
  'profile.change': ['atualizado', 'igual'],
};

/** O que o aceite traz além do `result`: a lista em `review.list`, o pedido em `review.read` e nada nas que gravam. */
export interface ConteudoDaResposta { lista?: ListaDaRevisao; lido?: PedidoLido }

/** A operação é da revisão, e a resposta dela passa por `conferirResposta`. */
export const ehDaRevisao = (pedido: PedidoIdentificado): boolean => Object.hasOwn(RESULTADOS, pedido.operation);

/**
 * O aceite de uma operação da revisão, ou `null` quando ele está fora da forma. `campos` são os da resposta sem os cinco
 * que toda resposta tem, e um campo que a página não define a recusa inteira.
 */
export function conferirResposta(pedido: PedidoIdentificado, resultado: string, campos: Valor): ConteudoDaResposta | null {
  if (!RESULTADOS[pedido.operation]?.includes(resultado)) return null;
  if (pedido.operation === 'review.list') {
    const lista = conferirLista(campos, { scope: pedido.payload.scope, personId: pedido.person_id });
    return lista && { lista };
  }
  if (pedido.operation === 'review.read') {
    const lido = conferirFormaDoPedidoLido(campos);
    return lido && { lido };
  }
  return Object.keys(campos).length === 0 ? {} : null;
}

const assinadoPelaMaquina = ({ request, public_key }: PedidoLido): boolean => {
  try { conferirPedido(request, public_key); } catch { return false; }
  return true;
};

/** O pedido lido é o que foi pedido, deste time, e foi assinado pela máquina da chave que veio com ele. */
export function pedidoLidoConfere(lido: PedidoLido, pedido: { requestHash: string; tenantId: string; teamId: string }): boolean {
  const { request, public_key } = lido;
  if (hashDoPedido(request) !== pedido.requestHash) return false;
  if (request.tenant_id !== pedido.tenantId || request.team_id !== pedido.teamId) return false;
  if (machineIdDaChavePublica(public_key) !== request.machine_id) return false;
  return assinadoPelaMaquina(lido);
}
