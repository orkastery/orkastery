/**
 * RM-121 F1: o registro de memória compartilhável por time, no contrato `orkmind.team-memory/v1`.
 *
 * O OrkMind é dono da memória e da ontologia; o `ork` consome o schema em `core/schemas/` e valida
 * antes de enviar, como no Company Brain. A recusa sai com motivo tipado `memory.record.*`, para que
 * a marcação (F4) diga ao builder qual campo falta: importância, contexto do catálogo ou tag de camada.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { BrainEntity, matchesSchema } from './company-brain-contract';

export const PERFIS_DO_TIME = ['reader', 'builder', 'maintainer', 'architect', 'leadership'] as const;
/** Decisão 2 do dono: quatro importâncias; não existe `critical`, `mandatory` abriga o crítico. */
export const IMPORTANCIAS = ['low', 'medium', 'important', 'mandatory'] as const;
export const CAMADAS = ['architecture', 'engineering', 'factory'] as const;
export const TIPOS_DO_CATALOGO = ['system', 'platform', 'component', 'environment', 'team'] as const;

export type PerfilDoTime = typeof PERFIS_DO_TIME[number];
export type Importancia = typeof IMPORTANCIAS[number];
export type Camada = typeof CAMADAS[number];
export type TipoDoCatalogo = typeof TIPOS_DO_CATALOGO[number];

export interface ReferenciaDoCatalogo { kind: TipoDoCatalogo; id: string }
export interface ItemDoCatalogo {
  schema: 'orkmind.team-memory-catalog-item/v1'; tenant_id: string; id: string; kind: TipoDoCatalogo; title: string;
}
export interface TagDeCamada { layer: Camada; context: ReferenciaDoCatalogo }
export interface RegistroDeMemoria {
  schema: 'orkmind.team-memory-record/v1'; tenant_id: string; id: string; title: string; content: string;
  importance: Importancia; context: ReferenciaDoCatalogo; layer_tags: TagDeCamada[]; team_id: string;
  author: { person_id: string; machine_id: string; profile: PerfilDoTime };
}

export type MotivoDoRegistro =
  | 'memory.record.invalid'
  | 'memory.record.importance-missing'
  | 'memory.record.importance-invalid'
  | 'memory.record.context-missing'
  | 'memory.record.context-not-in-catalog'
  | 'memory.record.layer-tag-missing'
  | 'memory.record.layer-tag-context-missing'
  | 'memory.record.layer-tag-context-not-in-catalog'
  | 'memory.record.layer-tag-duplicate'
  | 'memory.record.author-profile-invalid'
  | 'memory.record.author-cannot-write'
  | 'memory.record.team-not-in-catalog'
  | 'memory.record.tenant-mismatch';
export type MotivoDoCatalogo = 'memory.catalog.invalid' | 'memory.catalog.conflict';

type Valor = Record<string, any>;
const arquivo = path.resolve(__dirname, __dirname.endsWith(`${path.sep}src`) ? '../../schemas/team-memory.schema.json' : '../schemas/team-memory.schema.json');
const schema = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
export const HASH_DO_CONTRATO = createHash('sha256').update(fs.readFileSync(arquivo)).digest('hex');

const recusar = (motivo: MotivoDoRegistro | MotivoDoCatalogo): never => { throw new Error(motivo); };
const ehObjeto = (v: unknown): v is Valor => v !== null && typeof v === 'object' && !Array.isArray(v);
const ausente = (v: Valor, chave: string) => !Object.hasOwn(v, chave) || v[chave] === null || v[chave] === '';
const confere = (def: string, v: unknown) => matchesSchema(schema, v, { $ref: `#/$defs/${def}` });
const chave = (r: ReferenciaDoCatalogo) => `${r.kind}\u0000${r.id}`;

/** O catálogo do time: itens do contrato, um só tenant, sem par tipo e id repetido. */
export function validarCatalogoDeMemoria(valores: readonly unknown[]): ItemDoCatalogo[] {
  if (!Array.isArray(valores) || valores.some(v => !confere('CatalogItem', v))) recusar('memory.catalog.invalid');
  const itens = JSON.parse(JSON.stringify(valores)) as ItemDoCatalogo[];
  if (new Set(itens.map(chave)).size !== itens.length || new Set(itens.map(i => i.tenant_id)).size > 1) recusar('memory.catalog.conflict');
  return itens;
}

/** RM-018: o Sistema/Produto do catálogo é o `prod` do Brain, com o mesmo id e o mesmo tenant. */
export function catalogoDoBrain(entidades: readonly BrainEntity[]): ItemDoCatalogo[] {
  return entidades.filter(e => e.kind === 'prod').map(e => ({
    schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: e.tenant_id, id: e.id, kind: 'system', title: e.title,
  }));
}

/**
 * Valida o registro contra o schema e o catálogo. Os campos do critério de saída da F1 são
 * conferidos antes do schema, para que a recusa diga qual falta, e não só que o registro é inválido.
 */
export function validarRegistroDeMemoria(valor: unknown, catalogo: readonly unknown[]): RegistroDeMemoria {
  const itens = validarCatalogoDeMemoria(catalogo);
  if (!ehObjeto(valor)) return recusar('memory.record.invalid');
  if (ausente(valor, 'importance')) recusar('memory.record.importance-missing');
  if (!(IMPORTANCIAS as readonly unknown[]).includes(valor.importance)) recusar('memory.record.importance-invalid');
  if (ausente(valor, 'context')) recusar('memory.record.context-missing');
  if (!Array.isArray(valor.layer_tags) || valor.layer_tags.length === 0) recusar('memory.record.layer-tag-missing');
  if (valor.layer_tags.some((t: unknown) => !ehObjeto(t) || ausente(t, 'context'))) recusar('memory.record.layer-tag-context-missing');
  if (ehObjeto(valor.author) && Object.hasOwn(valor.author, 'profile') &&
    !(PERFIS_DO_TIME as readonly unknown[]).includes(valor.author.profile)) recusar('memory.record.author-profile-invalid');
  if (!confere('Record', valor) || valor.title.trim() === '' || valor.content.trim() === '') recusar('memory.record.invalid');
  const registro = JSON.parse(JSON.stringify(valor)) as RegistroDeMemoria;
  // Leitor só lê: não grava nem submete memória ao time.
  if (registro.author.profile === 'reader') recusar('memory.record.author-cannot-write');
  if (itens.some(i => i.tenant_id !== registro.tenant_id)) recusar('memory.record.tenant-mismatch');
  const doCatalogo = new Set(itens.map(chave));
  if (!doCatalogo.has(chave(registro.context))) recusar('memory.record.context-not-in-catalog');
  if (registro.layer_tags.some(t => !doCatalogo.has(chave(t.context)))) recusar('memory.record.layer-tag-context-not-in-catalog');
  if (new Set(registro.layer_tags.map(t => `${t.layer}\u0000${chave(t.context)}`)).size !== registro.layer_tags.length) {
    recusar('memory.record.layer-tag-duplicate');
  }
  if (!doCatalogo.has(chave({ kind: 'team', id: registro.team_id }))) recusar('memory.record.team-not-in-catalog');
  return registro;
}
