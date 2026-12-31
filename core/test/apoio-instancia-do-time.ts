/**
 * RM-121 F5 e F6a: a instância do Time de teste. Ela aplica as regras de três páginas de `docs/referencia/contratos/`, na
 * ordem, sobre um estado em memória: `identidade-do-time-rm121.md`, `revisao-do-time-rm121.md` e, para `memory.list`,
 * `leitura-do-time-rm121.md`.
 *
 * O login é sempre o da pessoa do pedido, então a recusa 10 não acontece. As da regra 7 vêm de uma `Reacao` do `orkmind`
 * de teste. Este módulo não importa `team-review-contract.ts` nem `team-list-contract.ts`, para não repetir um erro do
 * produto.
 */
import { createPublicKey, verify } from 'node:crypto';
import { canonical, digest } from '../src/company-brain-contract';
import { conferirFormaDoPedido, hashDoPedido, textoAssinado } from '../src/team-identity-contract';
import { validarRegistroDeMemoria } from '../src/team-memory-contract';

type Valor = Record<string, any>;

export interface VinculoDoTime { team_id: string; person_id: string; profile: string; active: boolean }
export interface MaquinaCadastrada { person_id: string; machine_id: string; public_key: string; revoked: boolean }
/** `request_hash` é o que a instância calculou ao receber. Um teste pode mudar `request` depois. */
export interface PedidoGuardado { request_hash: string; received_at: string; request: Valor }
/** `request_hash` é o do pedido de memória decidido. */
export interface DecisaoGuardada {
  request_hash: string; person_id: string; decided_at: string; reason: string | null; evidence: Valor | null;
}
/** `request_hash` é o do pedido que virou a memória, ou `null` quando o operador a gravou direto no banco. */
export interface MemoriaDoTime { request_hash: string | null; record: Valor }

/** Tudo o que a instância guarda, nos nomes do corpus comum. As listas estão na ordem de chegada. */
export interface EstadoDaInstancia {
  tenant_id: string; catalog: unknown[]; members: VinculoDoTime[]; machines: MaquinaCadastrada[];
  /** Os pedidos das operações que gravam: os de memória, as decisões e as trocas de perfil. */
  requests: PedidoGuardado[];
  decisions: DecisaoGuardada[];
  /** As memórias que valem. */
  memories: MemoriaDoTime[];
}

const REVISORES = ['architect', 'leadership'];
/** Regra 16. `review.list` depende também do `scope`. */
const PERFIS_DA_OPERACAO: Record<string, readonly string[]> = {
  'review.list': REVISORES,
  'review.approve': REVISORES,
  'review.refuse': REVISORES,
  'memory.write': REVISORES,
  'profile.change': ['leadership'],
};
/** Os limites de `memory.list`: quantas memórias, e o tamanho da linha com a quebra do fim. */
const LIMITE_DE_MEMORIAS = 50, LIMITE_DA_LINHA = 1_048_576;
const GRAVAM = ['memory.submit', 'memory.write', 'review.approve', 'review.refuse', 'profile.change'];

/** O que o `orkmind` escreve quando aceita um pedido. */
const aceitar = (pedido: Valor, { result, ...campos }: Valor): Valor => ({
  schema: 'orkmind.team-memory-operation/v1', state: 'ok', result, request_id: pedido.request_id, request_hash: hashDoPedido(pedido), ...campos,
});

const recusar = (motivo: string): never => { throw new Error(motivo); };

const assinaturaConfere = (pedido: Valor, publicKey: string): boolean => verify(null, Buffer.from(textoAssinado(pedido), 'utf8'),
  createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(pedido.signature, 'base64'));

const chaveDe = (e: EstadoDaInstancia, pedido: Valor): MaquinaCadastrada | undefined =>
  e.machines.find((m) => m.person_id === pedido.person_id && m.machine_id === pedido.machine_id);

/** `status` e `decision` de um pedido de memória, como as respostas mostram. */
function situacao(e: EstadoDaInstancia, { request_hash }: PedidoGuardado): { status: string; decision: Valor | null } {
  const decisao = e.decisions.find((d) => d.request_hash === request_hash);
  if (!decisao) return { status: 'pending', decision: null };
  const { person_id, decided_at, reason, evidence } = decisao;
  return { status: reason === null ? 'approved' : 'refused', decision: { person_id, decided_at, reason, evidence } };
}

function itemDaLista(e: EstadoDaInstancia, guardado: PedidoGuardado): Valor {
  const { status, decision } = situacao(e, guardado);
  const { title, importance, context, layer_tags } = guardado.request.payload;
  return {
    request_hash: guardado.request_hash, received_at: guardado.received_at, status, person_id: guardado.request.person_id,
    title, importance, context, layer_tags, decision,
  };
}

function evidenciaConfere(evidence: Valor, quem: string, { request_hash, request: { payload } }: PedidoGuardado): boolean {
  const conta = `${evidence.forge}:${evidence.host}/`;
  const endpoint = evidence.forge === 'github' ? /^repos\/[^/]+\/[^/]+\/pulls\/([0-9]+)$/ : /^projects\/[^/]+\/merge_requests\/([0-9]+)$/;
  const documento = {
    schema: 'orkmind.team-memory-mandatory/v1', tenant_id: payload.tenant_id, team_id: payload.team_id, title: payload.title,
    importance: payload.importance, context: payload.context, layer_tags: payload.layer_tags, request_hash,
  };
  return payload.importance === 'mandatory' && quem.startsWith(conta) && evidence.merged_by.startsWith(conta) &&
    endpoint.exec(evidence.endpoint)?.[1] === String(evidence.id) && evidence.sha256 === digest(documento);
}

/**
 * O aceite de `memory.list`. Entra o pedido de memória aprovado cujo registro está, igual, entre as memórias que valem. O
 * operador pode ter gravado direto o registro de um pedido que aguarda ou foi recusado, e esse não entra. `deMemoria` são
 * os pedidos de memória do time.
 */
function listarMemorias(e: EstadoDaInstancia, pedido: Valor, deMemoria: PedidoGuardado[]): Valor {
  const vale = ({ request_hash, request }: PedidoGuardado): boolean => e.memories.some((m) =>
    (m.request_hash === null || m.request_hash === request_hash) && canonical(m.record) === canonical(request.payload));
  const aprovadas = deMemoria.filter((g) => pedido.payload.importance.includes(g.request.payload.importance) && vale(g))
    .map((g) => ({ ...g, ...situacao(e, g) })).filter((g) => g.status === 'approved');
  aprovadas.sort((a, b) => {
    if (a.decision!.decided_at !== b.decision!.decided_at) return a.decision!.decided_at > b.decision!.decided_at ? -1 : 1;
    return a.request_hash < b.request_hash ? -1 : 1;
  });
  const items = aprovadas.slice(0, LIMITE_DE_MEMORIAS).map(({ received_at, status, decision, request }) =>
    ({ received_at, status, decision, request, public_key: chaveDe(e, request)!.public_key }));
  const lista = { result: 'listado', total: aprovadas.length, items };
  while (Buffer.byteLength(`${JSON.stringify(aceitar(pedido, lista))}\n`) > LIMITE_DA_LINHA) items.pop();
  return lista;
}

/** Aplica um pedido em `e` e devolve os campos do aceite, sem os que toda resposta tem. A recusa sai antes de gravar. */
function aplicar(e: EstadoDaInstancia, valor: unknown, hora: string): Valor {
  const pedido: Valor = conferirFormaDoPedido(valor);
  const { person_id, team_id, operation, payload } = pedido;
  if (pedido.tenant_id !== e.tenant_id) recusar('memory.instance.tenant-mismatch');
  if (![...e.members, ...e.machines].some((v) => v.person_id === person_id)) recusar('memory.identity.person-unknown');
  const maquina = chaveDe(e, pedido) ?? recusar('memory.identity.machine-unknown');
  if (maquina.revoked) recusar('memory.identity.machine-revoked');
  if (!assinaturaConfere(pedido, maquina.public_key)) recusar('memory.identity.signature-invalid');
  const vinculoDe = (pessoa: string) => e.members.find((v) => v.active && v.team_id === team_id && v.person_id === pessoa);
  const { profile } = vinculoDe(person_id) ?? recusar('memory.access.forbidden');
  if (operation === 'identity.check') return { result: 'identificado', profile };
  if (operation === 'catalog.read') return { result: 'lido', profile, catalog: e.catalog };

  // 15: antes do perfil, para que uma mudança posterior não recuse o que já foi gravado.
  const request_hash = hashDoPedido(pedido);
  const anterior = GRAVAM.includes(operation) && e.requests.find((g) => g.request.request_id === pedido.request_id);
  if (anterior) return anterior.request_hash === request_hash ? { result: 'igual' } : recusar('memory.identity.request-conflict');
  // 16
  const perfis = operation === 'review.list' && payload.scope === 'own' ? undefined : PERFIS_DA_OPERACAO[operation];
  if (perfis && !perfis.includes(profile)) recusar('memory.access.profile-forbidden');

  const deMemoria = e.requests.filter(({ request }) => request.team_id === team_id && ['memory.submit', 'memory.write'].includes(request.operation));
  if (operation === 'memory.list') return listarMemorias(e, pedido, deMemoria);
  if (operation === 'review.list') {
    const pedidos = deMemoria.filter((g) => payload.scope === 'own' ? g.request.person_id === person_id : situacao(e, g).status === 'pending');
    pedidos.sort((a, b) => a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : 0);
    if (payload.scope === 'own') pedidos.reverse();
    return { result: 'listado', total: pedidos.length, items: pedidos.slice(0, 50).map((g) => itemDaLista(e, g)) };
  }

  const novo: PedidoGuardado = { request_hash, received_at: hora, request: pedido };
  const guardar = (): void => { e.requests.push(novo); };
  const decidir = (alvo: PedidoGuardado, reason: string | null, evidence: Valor | null): void => {
    e.decisions.push({ request_hash: alvo.request_hash, person_id, decided_at: hora, reason, evidence });
    if (reason === null) e.memories.push({ request_hash: alvo.request_hash, record: alvo.request.payload });
  };
  if (operation === 'profile.change') {
    // 26
    const vinculo = vinculoDe(payload.person_id) ?? recusar('memory.member.unknown');
    vinculo.profile = payload.profile;
    guardar();
    return { result: 'atualizado' };
  }

  const jaExiste = (registro: Valor): boolean => e.memories.some((m) => m.record.id === registro.id);
  if (operation === 'memory.submit' || operation === 'memory.write') {
    // 20 a 22, que em `memory.submit` são as 16 a 18.
    validarRegistroDeMemoria(payload, e.catalog);
    if (payload.tenant_id !== pedido.tenant_id || payload.team_id !== team_id || payload.author.person_id !== person_id ||
      payload.author.machine_id !== pedido.machine_id) recusar('memory.identity.author-mismatch');
    if (payload.author.profile !== profile) recusar('memory.identity.profile-mismatch');
    if (operation === 'memory.submit') { guardar(); return { result: 'recebido' }; }
    // 23 e 24
    if (jaExiste(payload)) recusar('memory.review.record-exists');
    if (payload.importance === 'mandatory') recusar('memory.review.merge-required');
    guardar();
    decidir(novo, null, null);
    return { result: 'gravado' };
  }

  // 17
  const alvo = deMemoria.find((g) => g.request_hash === payload.request_hash && (REVISORES.includes(profile) || g.request.person_id === person_id)) ??
    recusar('memory.review.request-unknown');
  const { status, decision } = situacao(e, alvo);
  const { public_key } = chaveDe(e, alvo.request) ?? recusar('memory.identity.machine-unknown');
  if (operation === 'review.read') return { result: 'lido', received_at: alvo.received_at, status, decision, request: alvo.request, public_key };
  // 18
  if (status !== 'pending') recusar('memory.review.already-decided');
  if (operation === 'review.refuse') {
    guardar();
    decidir(alvo, payload.reason, null);
    return { result: 'recusado' };
  }
  // 19, 20, 23, 24 e 25
  if (hashDoPedido(alvo.request) !== alvo.request_hash || !assinaturaConfere(alvo.request, public_key)) recusar('memory.review.request-invalid');
  const registro = alvo.request.payload, { evidence } = payload;
  validarRegistroDeMemoria(registro, e.catalog);
  if (jaExiste(registro)) recusar('memory.review.record-exists');
  if (registro.importance === 'mandatory' && evidence === null) recusar('memory.review.merge-required');
  if (evidence !== null && !evidenciaConfere(evidence, person_id, alvo)) recusar('memory.review.evidence-mismatch');
  guardar();
  decidir(alvo, null, evidence);
  return { result: 'aprovado' };
}

export interface RespostaDaInstancia {
  /** A linha de JSON e o código de saída do `orkmind`. */
  resposta: Valor; codigo: 0 | 1;
  /** O estado depois do pedido. O que foi recebido não muda. */
  estado: EstadoDaInstancia;
}

/** Responde a um pedido em `agora`, que é o relógio da instância. */
export function responderPelaInstancia(estado: EstadoDaInstancia, pedido: unknown, agora: Date): RespostaDaInstancia {
  const depois = structuredClone(estado);
  try {
    const campos = aplicar(depois, pedido, agora.toISOString().replace(/\.[0-9]{3}Z$/, 'Z'));
    return { resposta: aceitar(pedido as Valor, campos), codigo: 0, estado: depois };
  } catch (e) {
    const motivo = (e as Error).message;
    if (!motivo.startsWith('memory.')) throw e;
    return { resposta: { schema: 'orkmind.team-memory-operation/v1', state: 'refused', error: motivo }, codigo: 1, estado: structuredClone(estado) };
  }
}
