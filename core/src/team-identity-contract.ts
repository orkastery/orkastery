/**
 * RM-121 F3: quem envia uma memória à instância do Time e de qual máquina, no contrato
 * `orkmind.team-identity/v1`. A referência é `docs/referencia/contratos/identidade-do-time-rm121.md`. A operação
 * `catalog.read`, da F4, está em `docs/referencia/contratos/catalogo-do-time-rm121.md`, as seis da F5, em
 * `docs/referencia/contratos/revisao-do-time-rm121.md`, e `memory.list`, da F6a, em
 * `docs/referencia/contratos/leitura-do-time-rm121.md`.
 *
 * Este módulo confere forma, assinatura e evidência, monta o pedido e guarda as tabelas das recusas.
 * Ele não lê a chave do disco, não fala com a forja e não chama o `orkmind`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KeyObject, createHash, createPublicKey, sign, verify } from 'node:crypto';
import { canonical, digest, matchesSchema } from './company-brain-contract';
import { Importancia, PerfilDoTime, RegistroDeMemoria, validarRegistroDeMemoria } from './team-memory-contract';

export const CONTRATO_DE_IDENTIDADE = 'orkmind.team-identity/v1';
export const SCHEMA_DA_DECLARACAO = 'orkmind.team-identity-machine/v1';
export const SCHEMA_DO_CADASTRO = 'orkmind.team-identity-registration/v1';
export const SCHEMA_DO_PEDIDO = 'orkmind.team-identity-request/v1';
export const OPERACOES_DO_PEDIDO = [
  'identity.check', 'memory.submit', 'catalog.read',
  'review.list', 'review.read', 'review.approve', 'review.refuse', 'memory.write', 'profile.change',
  'memory.list',
] as const;
/** Tamanho máximo do pedido em UTF-8, na entrada do `orkmind`. */
export const LIMITE_DO_PEDIDO_EM_BYTES = 262_144;

export type OperacaoDoPedido = typeof OPERACOES_DO_PEDIDO[number];

export interface DeclaracaoDaMaquina {
  schema: typeof SCHEMA_DA_DECLARACAO; tenant_id: string; person_id: string; machine_id: string;
  public_key: string; issued_at: string; signature: string;
}
export interface EvidenciaDoCadastro {
  forge: 'github' | 'gitlab'; host: string; id: number; endpoint: string; sha256: string;
}
export interface CadastroDaMaquina {
  schema: typeof SCHEMA_DO_CADASTRO; machine: DeclaracaoDaMaquina; evidence: EvidenciaDoCadastro;
}
interface CabecalhoDoPedido {
  schema: typeof SCHEMA_DO_PEDIDO; request_id: string; tenant_id: string; team_id: string;
  person_id: string; machine_id: string; created_at: string; signature: string;
}
/** O merge do PR de uma memória obrigatória, lido na forja por quem a aprova. */
export interface EvidenciaDoMerge {
  forge: 'github' | 'gitlab'; host: string; id: number; endpoint: string; commit: string; merged_by: string; sha256: string;
}
/** O `payload` de cada operação. */
export interface PayloadDoPedido {
  'identity.check': null;
  'catalog.read': null;
  'memory.submit': RegistroDeMemoria;
  'memory.write': RegistroDeMemoria;
  'review.list': { scope: 'team' | 'own' };
  'review.read': { request_hash: string };
  'review.approve': { request_hash: string; evidence: EvidenciaDoMerge | null };
  'review.refuse': { request_hash: string; reason: string };
  'profile.change': { person_id: string; profile: PerfilDoTime };
  'memory.list': { importance: Importancia[] };
}
export type PedidoIdentificado = CabecalhoDoPedido &
  { [O in OperacaoDoPedido]: { operation: O; payload: PayloadDoPedido[O] } }[OperacaoDoPedido];

/** Motivos que dependem só do documento. Os que dependem da instância estão nas duas tabelas de recusas. */
export type MotivoDaIdentidade =
  | 'memory.identity.request-invalid'
  | 'memory.identity.person-missing'
  | 'memory.identity.machine-missing'
  | 'memory.identity.signature-missing'
  | 'memory.identity.operation-unsupported'
  | 'memory.identity.signature-invalid'
  | 'memory.identity.author-mismatch'
  | 'memory.identity.registration-invalid'
  | 'memory.identity.evidence-mismatch'
  | 'memory.identity.text-invalid'
  | 'memory.identity.key-invalid';

type Valor = Record<string, any>;
const arquivo = path.resolve(__dirname, __dirname.endsWith(`${path.sep}src`) ? '../../schemas/team-identity.schema.json' : '../schemas/team-identity.schema.json');
const schema = JSON.parse(fs.readFileSync(arquivo, 'utf8'));

const recusar = (motivo: MotivoDaIdentidade): never => { throw new Error(motivo); };
const ehObjeto = (v: unknown): v is Valor => v !== null && typeof v === 'object' && !Array.isArray(v);
const ausente = (v: Valor, chave: string) => !Object.hasOwn(v, chave) || v[chave] === null || v[chave] === '';
const confere = (def: string, v: unknown) => matchesSchema(schema, v, { $ref: `#/$defs/${def}` });

/** A definição do schema que cada operação usa. */
const FORMA_DO_PEDIDO: Record<OperacaoDoPedido, string> = {
  'identity.check': 'IdentityCheck', 'memory.submit': 'MemorySubmit', 'catalog.read': 'CatalogRead',
  'review.list': 'ReviewList', 'review.read': 'ReviewRead', 'review.approve': 'ReviewApprove', 'review.refuse': 'ReviewRefuse',
  'memory.write': 'MemoryWrite', 'profile.change': 'ProfileChange',
  'memory.list': 'MemoryList',
};

/** U+0000 ou surrogate sem par, que o PostgreSQL recusa em `jsonb`. Com `u`, o par completo não casa. */
const TEXTO_PROIBIDO = /[\0\p{Surrogate}]/u;
const textoPermitido = (v: unknown): boolean => typeof v === 'string' ? !TEXTO_PROIBIDO.test(v)
  : Array.isArray(v) ? v.every(textoPermitido)
  : !ehObjeto(v) || Object.entries(v).every(([chave, valor]) => !TEXTO_PROIBIDO.test(chave) && textoPermitido(valor));

/** O padrão do schema aceita 16 dígitos; o id da conta vai só até o maior inteiro seguro. */
const contaValida = (personId: string): boolean => Number.isSafeInteger(Number(personId.slice(personId.lastIndexOf('/') + 1)));

const semAssinatura = (documento: object): Valor => {
  const { signature: _, ...resto } = documento as Valor;
  return resto;
};

/** O texto que a máquina assina: o nome do contrato, uma quebra de linha e o JSON canônico sem `signature`. */
export const textoAssinado = (documento: object): string => `${CONTRATO_DE_IDENTIDADE}\n${canonical(semAssinatura(documento))}`;

/** `request_hash`: SHA-256 do JSON canônico do pedido sem `signature` e sem a linha do contrato. */
export const hashDoPedido = (pedido: object): string => digest(semAssinatura(pedido));

/** `ed25519:` e o SHA-256 dos 44 bytes do SPKI DER, a partir do `public_key` em base64. */
export const machineIdDaChavePublica = (publicKey: string): string =>
  `ed25519:${createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex')}`;

/** `public_key` da chave privada. Só Ed25519 é aceita. */
export function chavePublicaDaMaquina(chave: KeyObject): string {
  if (chave.type !== 'private' || chave.asymmetricKeyType !== 'ed25519') recusar('memory.identity.key-invalid');
  return createPublicKey(chave).export({ format: 'der', type: 'spki' }).toString('base64');
}

function assinar<T extends object>(documento: T, chave: KeyObject): T & { signature: string } {
  return { ...documento, signature: sign(null, Buffer.from(textoAssinado(documento), 'utf8'), chave).toString('base64') };
}

function assinaturaConfere(documento: { signature: string }, publicKey: string): boolean {
  try {
    const chave = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return chave.asymmetricKeyType === 'ed25519' &&
      verify(null, Buffer.from(textoAssinado(documento), 'utf8'), chave, Buffer.from(documento.signature, 'base64'));
  } catch { return false; }
}

/** AAAA-MM-DDThh:mm:ssZ. Data inválida não vira texto, e a forma do documento a recusa. */
const dataDoContrato = (hora: Date): string => Number.isFinite(hora.getTime()) ? hora.toISOString().replace(/\.[0-9]{3}Z$/, 'Z') : '';

const formaDaDeclaracao = (v: unknown): boolean => confere('Machine', v) && textoPermitido(v) &&
  contaValida((v as DeclaracaoDaMaquina).person_id) &&
  machineIdDaChavePublica((v as DeclaracaoDaMaquina).public_key) === (v as DeclaracaoDaMaquina).machine_id;

/** Forma, `machine_id` da chave e assinatura da declaração. */
export function conferirDeclaracao(valor: unknown): DeclaracaoDaMaquina {
  if (!formaDaDeclaracao(valor)) recusar('memory.identity.registration-invalid');
  const declaracao = structuredClone(valor) as DeclaracaoDaMaquina;
  if (!assinaturaConfere(declaracao, declaracao.public_key)) recusar('memory.identity.signature-invalid');
  return declaracao;
}

/** Monta e assina a declaração da máquina. */
export function montarDeclaracao(dados: { tenantId: string; personId: string; chave: KeyObject; hora: Date }): DeclaracaoDaMaquina {
  const publicKey = chavePublicaDaMaquina(dados.chave);
  const documento = {
    schema: SCHEMA_DA_DECLARACAO, tenant_id: dados.tenantId, person_id: dados.personId,
    machine_id: machineIdDaChavePublica(publicKey), public_key: publicKey, issued_at: dataDoContrato(dados.hora),
  } as const;
  if (!textoPermitido(documento)) recusar('memory.identity.text-invalid');
  return conferirDeclaracao(assinar(documento, dados.chave));
}

/** As regras do cadastro que dependem só do documento: ordens 1, 5 e 6 da referência. */
export function conferirCadastro(valor: unknown): CadastroDaMaquina {
  if (!confere('Registration', valor) || !textoPermitido(valor)) recusar('memory.identity.registration-invalid');
  const cadastro = structuredClone(valor) as CadastroDaMaquina;
  const { evidence } = cadastro;
  const declaracao = conferirDeclaracao(cadastro.machine);
  const comentario = evidence.forge === 'github' ? /^repos\/.+\/comments\/([0-9]+)$/ : /^projects\/.+\/notes\/([0-9]+)$/;
  if (!declaracao.person_id.startsWith(`${evidence.forge}:${evidence.host}/`) ||
    comentario.exec(evidence.endpoint)?.[1] !== String(evidence.id) ||
    evidence.sha256 !== digest(declaracao)) recusar('memory.identity.evidence-mismatch');
  return cadastro;
}

/** O que o schema não diz do `payload`: motivo que não é só espaço, contas até o maior inteiro seguro e importância sem repetir. */
function payloadConfere(pedido: PedidoIdentificado): boolean {
  switch (pedido.operation) {
    case 'review.refuse': return pedido.payload.reason.trim() !== '';
    case 'review.approve': return pedido.payload.evidence === null || contaValida(pedido.payload.evidence.merged_by);
    case 'profile.change': return contaValida(pedido.payload.person_id);
    case 'memory.list': return new Set(pedido.payload.importance).size === pedido.payload.importance.length;
    default: return true;
  }
}

/**
 * Ordens 1 a 6 da referência. A falta de pessoa, máquina ou assinatura vem antes do resto da forma,
 * para que a recusa diga o que falta. O `payload` é conferido inteiro, menos o registro de memória, que é da F1.
 */
export function conferirFormaDoPedido(valor: unknown): PedidoIdentificado {
  if (!ehObjeto(valor) || valor.schema !== SCHEMA_DO_PEDIDO) return recusar('memory.identity.request-invalid');
  if (ausente(valor, 'person_id')) recusar('memory.identity.person-missing');
  if (ausente(valor, 'machine_id')) recusar('memory.identity.machine-missing');
  if (ausente(valor, 'signature')) recusar('memory.identity.signature-missing');
  if (typeof valor.operation !== 'string') return recusar('memory.identity.request-invalid');
  if (!(OPERACOES_DO_PEDIDO as readonly string[]).includes(valor.operation)) recusar('memory.identity.operation-unsupported');
  if (!confere(FORMA_DO_PEDIDO[valor.operation as OperacaoDoPedido], valor) ||
    !textoPermitido(valor) || !contaValida(valor.person_id) ||
    !payloadConfere(valor as PedidoIdentificado)) recusar('memory.identity.request-invalid');
  return structuredClone(valor) as PedidoIdentificado;
}

const autorConfere = (pedido: PedidoIdentificado): boolean => {
  if (pedido.operation !== 'memory.submit' && pedido.operation !== 'memory.write') return true;
  const registro: Valor = pedido.payload;
  return registro.tenant_id === pedido.tenant_id && registro.team_id === pedido.team_id &&
    registro.author?.person_id === pedido.person_id && registro.author?.machine_id === pedido.machine_id;
};

/**
 * Forma, assinatura (ordem 13) e autor (ordem 17, ou 21 em `memory.write`). `publicKey` é a chave cadastrada da máquina.
 * O registro não passa pela F1 aqui, porque ela precisa do catálogo da instância.
 */
export function conferirPedido(valor: unknown, publicKey: string): PedidoIdentificado {
  const pedido = conferirFormaDoPedido(valor);
  if (!assinaturaConfere(pedido, publicKey)) recusar('memory.identity.signature-invalid');
  if (!autorConfere(pedido)) recusar('memory.identity.author-mismatch');
  return pedido;
}

/** As operações em que quem chama entrega o `payload` pronto. */
type OperacaoComPayload = 'review.list' | 'review.read' | 'review.approve' | 'review.refuse' | 'profile.change' | 'memory.list';

export type DadosDoPedido = {
  requestId: string; tenantId: string; teamId: string; personId: string; hora: Date;
  maquina: { machineId: string; chave: KeyObject };
} & (
  | { operacao: 'identity.check' | 'catalog.read' }
  | { operacao: 'memory.submit' | 'memory.write'; registro: unknown; catalogo: readonly unknown[] }
  | { [O in OperacaoComPayload]: { operacao: O; payload: PayloadDoPedido[O] } }[OperacaoComPayload]
);

/** Monta e assina um pedido. Toda recusa acontece antes da assinatura. */
export function montarPedido(dados: DadosDoPedido): PedidoIdentificado {
  const { maquina } = dados;
  const publicKey = chavePublicaDaMaquina(maquina.chave);
  if (machineIdDaChavePublica(publicKey) !== maquina.machineId) recusar('memory.identity.key-invalid');
  const documento = {
    schema: SCHEMA_DO_PEDIDO, request_id: dados.requestId, tenant_id: dados.tenantId, team_id: dados.teamId,
    person_id: dados.personId, machine_id: maquina.machineId, operation: dados.operacao,
    created_at: dataDoContrato(dados.hora),
    payload: 'registro' in dados ? dados.registro : 'payload' in dados ? dados.payload : null,
  };
  if (!textoPermitido(documento)) recusar('memory.identity.text-invalid');
  if ('registro' in dados) documento.payload = validarRegistroDeMemoria(dados.registro, dados.catalogo);
  // A forma e o autor são conferidos com uma assinatura de tamanho certo, sem usar a chave.
  const conferido = conferirFormaDoPedido({ ...documento, signature: Buffer.alloc(64).toString('base64') });
  if (!autorConfere(conferido)) recusar('memory.identity.author-mismatch');
  return assinar(semAssinatura(conferido), maquina.chave) as unknown as PedidoIdentificado;
}

/** O que a fila faz com o item: reenvia sozinha, ou só depois de um comando do builder. */
export type AcaoDaFila = 'tenta-de-novo' | 'espera-o-builder';
/** A marca de entrega incerta: fica, volta ao valor anterior à tentativa, ou sai. */
export type EfeitoNaMarca = 'fica' | 'volta' | 'sai';
/** A rodada do destino: segue, termina, ou conta a falha e termina na segunda seguida. */
export type EfeitoNaRodada = 'segue' | 'termina' | 'conta';
export interface EfeitoDaRecusa { fila: AcaoDaFila; marca: EfeitoNaMarca; rodada: EfeitoNaRodada }
/** `ordem` é a da referência, e `null` é o motivo que ela cita fora da tabela. `.*` no fim vale para a família. */
export interface RecusaDoPedido extends EfeitoDaRecusa { ordem: number | null; motivo: string }

const recusa = (ordem: number | null, motivo: string, fila: AcaoDaFila, marca: EfeitoNaMarca, rodada: EfeitoNaRodada): RecusaDoPedido =>
  ({ ordem, motivo, fila, marca, rodada });

/** As recusas do pedido, na ordem da referência. */
export const RECUSAS_DO_PEDIDO: readonly RecusaDoPedido[] = [
  recusa(1, 'memory.identity.request-invalid', 'espera-o-builder', 'volta', 'segue'),
  recusa(2, 'memory.identity.person-missing', 'espera-o-builder', 'volta', 'segue'),
  recusa(3, 'memory.identity.machine-missing', 'espera-o-builder', 'volta', 'segue'),
  recusa(4, 'memory.identity.signature-missing', 'espera-o-builder', 'volta', 'segue'),
  recusa(5, 'memory.identity.operation-unsupported', 'espera-o-builder', 'volta', 'segue'),
  recusa(6, 'memory.identity.request-invalid', 'espera-o-builder', 'volta', 'segue'),
  recusa(7, 'memory.configuration.missing', 'tenta-de-novo', 'volta', 'termina'),
  // O OrkMind usa `memory.instance.unavailable` para qualquer erro do banco, até o do fim da transação.
  recusa(7, 'memory.instance.*', 'tenta-de-novo', 'fica', 'conta'),
  recusa(8, 'memory.instance.tenant-mismatch', 'tenta-de-novo', 'volta', 'termina'),
  recusa(9, 'memory.identity.person-unknown', 'tenta-de-novo', 'volta', 'termina'),
  recusa(10, 'memory.identity.person-mismatch', 'espera-o-builder', 'volta', 'segue'),
  recusa(11, 'memory.identity.machine-unknown', 'tenta-de-novo', 'volta', 'segue'),
  recusa(12, 'memory.identity.machine-revoked', 'espera-o-builder', 'volta', 'segue'),
  recusa(13, 'memory.identity.signature-invalid', 'espera-o-builder', 'volta', 'segue'),
  recusa(14, 'memory.access.forbidden', 'tenta-de-novo', 'volta', 'termina'),
  // Da ordem 15 em diante, a recusa prova que nenhum envio anterior deste pedido foi gravado.
  recusa(15, 'memory.identity.request-conflict', 'espera-o-builder', 'sai', 'segue'),
  recusa(16, 'memory.record.*', 'espera-o-builder', 'sai', 'segue'),
  recusa(17, 'memory.identity.author-mismatch', 'espera-o-builder', 'sai', 'segue'),
  recusa(18, 'memory.identity.profile-mismatch', 'espera-o-builder', 'sai', 'segue'),
  // Resposta do `orkmind` que ainda não tem o comando `request`.
  recusa(null, 'memory.query.invalid', 'tenta-de-novo', 'volta', 'termina'),
];

/** As recusas das operações da revisão, na ordem de `revisao-do-time-rm121.md`. As 14 primeiras são as da tabela acima. */
export const RECUSAS_DA_REVISAO: readonly RecusaDoPedido[] = [
  recusa(15, 'memory.identity.request-conflict', 'espera-o-builder', 'sai', 'segue'),
  recusa(16, 'memory.access.profile-forbidden', 'espera-o-builder', 'sai', 'segue'),
  recusa(17, 'memory.review.request-unknown', 'espera-o-builder', 'sai', 'segue'),
  recusa(18, 'memory.review.already-decided', 'espera-o-builder', 'sai', 'segue'),
  recusa(19, 'memory.review.request-invalid', 'espera-o-builder', 'sai', 'segue'),
  recusa(20, 'memory.record.*', 'espera-o-builder', 'sai', 'segue'),
  recusa(21, 'memory.identity.author-mismatch', 'espera-o-builder', 'sai', 'segue'),
  recusa(22, 'memory.identity.profile-mismatch', 'espera-o-builder', 'sai', 'segue'),
  recusa(23, 'memory.review.record-exists', 'espera-o-builder', 'sai', 'segue'),
  recusa(24, 'memory.review.merge-required', 'espera-o-builder', 'sai', 'segue'),
  recusa(25, 'memory.review.evidence-mismatch', 'espera-o-builder', 'sai', 'segue'),
  recusa(26, 'memory.member.unknown', 'espera-o-builder', 'sai', 'segue'),
];

/**
 * `memory.instance.undeclared` numa das seis operações da revisão: a instância responde, mas foi declarada por uma versão
 * sem elas. Os envios para a revisão continuam entrando, então isto não conta como falha dela. Nada foi gravado.
 */
const REVISAO_NAO_DECLARADA: EfeitoDaRecusa = { fila: 'tenta-de-novo', marca: 'volta', rodada: 'segue' };

/** Motivo que o `ork` não conhece: espera o builder, e a entrega continua incerta. */
export const RECUSA_DESCONHECIDA: EfeitoDaRecusa = { fila: 'espera-o-builder', marca: 'fica', rodada: 'segue' };

/** O efeito de uma recusa da instância a um pedido desta operação. O motivo exato vale antes da família. */
export function efeitoDaRecusa(motivo: string, operacao?: OperacaoDoPedido): EfeitoDaRecusa {
  if (operacao !== undefined && operacao !== 'memory.submit' && motivo === 'memory.instance.undeclared') return REVISAO_NAO_DECLARADA;
  const recusas = [...RECUSAS_DO_PEDIDO, ...RECUSAS_DA_REVISAO];
  return recusas.find(r => r.motivo === motivo) ??
    recusas.find(r => r.motivo.endsWith('.*') && motivo.startsWith(r.motivo.slice(0, -1))) ??
    RECUSA_DESCONHECIDA;
}
