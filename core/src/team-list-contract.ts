/**
 * RM-121 F6a: a leitura das memórias aprovadas de um time, por `memory.list`, no contrato `orkmind.team-identity/v1`. A
 * referência é `docs/referencia/contratos/leitura-do-time-rm121.md`.
 *
 * Este módulo confere a forma da resposta e, depois, cada memória dela. A forma errada descarta a resposta inteira, e a
 * memória que não confere fica fora sozinha. Ele também tem o tipo da leitura e acha os endereços que uma memória cita.
 * Ele não fala com o `orkmind`, e os contratos que ele usa não o importam.
 */
import { digest } from './company-brain-contract';
import { hashDoPedido } from './team-identity-contract';
import type { Importancia } from './team-memory-contract';
import { PedidoLido, conferirFormaDoPedidoLido, documentoDoPr, pedidoLidoConfere } from './team-review-contract';

/** Quantas memórias `memory.list` devolve, no máximo. */
export const LIMITE_DE_MEMORIAS = 50;

/** `total` conta também as memórias que não couberam na resposta. */
export interface MemoriasDoTime { total: number; items: PedidoLido[] }

const CAMPOS_DA_RESPOSTA = ['schema', 'state', 'result', 'request_id', 'request_hash', 'total', 'items'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const casa = (padrao: RegExp, v: unknown): boolean => typeof v === 'string' && padrao.test(v);

/**
 * `total` e `items` do aceite de `memory.list`, ou `null` quando algo está fora da forma. Quem chama já conferiu `schema`
 * e `state`, e confere depois se o aceite é do pedido enviado. Os três estados da F5 são válidos aqui.
 */
export function conferirRespostaDaLista(resposta: Record<string, unknown>): MemoriasDoTime | null {
  const { result, request_id, request_hash, total, items } = resposta;
  if (Object.keys(resposta).some((nome) => !CAMPOS_DA_RESPOSTA.includes(nome))) return null;
  if (result !== 'listado' || !casa(UUID, request_id) || !casa(SHA256, request_hash)) return null;
  if (!Number.isSafeInteger(total) || !Array.isArray(items)) return null;
  if (items.length > LIMITE_DE_MEMORIAS) return null;
  if ((total as number) < items.length) return null;
  const lidas = items.map((item) => conferirFormaDoPedidoLido(item)).filter((lido) => lido !== null);
  if (lidas.length !== items.length) return null;
  if (new Set(lidas.map(({ request }) => hashDoPedido(request))).size !== lidas.length) return null;
  return { total: total as number, items: lidas };
}

/** A evidência do merge cita o documento do PR, que cita o hash do pedido e, por ele, o conteúdo. */
function evidenciaConfere({ request, decision }: PedidoLido): boolean {
  return decision?.evidence?.sha256 === digest(documentoDoPr(request.payload, hashDoPedido(request)));
}

/**
 * A memória foi aprovada, é do time e de uma das importâncias pedidas, e foi assinada pela máquina da chave que veio com
 * ela. Na obrigatória, a evidência é a do documento do PR dela. A forja não é lida de novo.
 */
export function memoriaConfere(memoria: PedidoLido,
  pedido: { tenantId: string; teamId: string; importancias: readonly Importancia[] }): boolean {
  const { request, status } = memoria, { tenantId, teamId, importancias } = pedido;
  if (status !== 'approved') return false;
  if (!importancias.includes(request.payload.importance)) return false;
  if (!pedidoLidoConfere(memoria, { requestHash: hashDoPedido(request), tenantId, teamId })) return false;
  if (request.payload.importance === 'mandatory' && !evidenciaConfere(memoria)) return false;
  return true;
}

/** O que um time respondeu numa leitura. Quando ela falhou, `motivo` diz por quê, e os números são 0. */
export interface TimeLido {
  tenantId: string; timeId: string; motivo: string | null;
  /** Quantas obrigatórias a instância diz que o time tem, inclusive as que não vieram. */
  total: number;
  /** Quantas ficaram fora por não conferir e por ter um segredo. */
  naoConferem: number; comSegredo: number;
}

/** A leitura das obrigatórias de todos os times do projeto num despacho. */
export interface LeituraDoTime {
  /** As aceitas, antes dos limites do prompt: da aprovação mais nova para a mais antiga e, no mesmo segundo, pelo hash. */
  memorias: PedidoLido[];
  times: TimeLido[];
  /** Motivos que não são de um time só, como o arquivo de destinos danificado. */
  faltas: string[];
}

const LINHA_DA_DOCUMENTACAO = /^(?:Documentação|Documentacao|Documentation):/;
const ENDERECO = /https?:\/\/[^\s<>"`]+/gi;
const SO_O_ESQUEMA = /^https?:\/\/$/i;

/** O endereço sem a pontuação da frase em volta dele. O parêntese final fica quando o endereço abriu um. */
function semPontuacao(endereco: string): string {
  const sobra = endereco.includes('(') ? '.,;:!?\'*]}' : '.,;:!?\'*]})';
  let fim = endereco.length;
  while (sobra.includes(endereco[fim - 1])) fim--;
  return endereco.slice(0, fim);
}

/**
 * Os endereços da documentação que o conteúdo cita, sem repetir: os das linhas que começam pelo rótulo ou, sem nenhum
 * nelas, os do resto do texto.
 */
export function enderecosDaDocumentacao(conteudo: string): string[] {
  const linhas = conteudo.split(/[\r\n\u2028\u2029]/);
  const enderecos = (textos: string[]): string[] =>
    [...new Set(textos.flatMap((texto) => texto.match(ENDERECO) ?? []).map(semPontuacao))].filter((e) => !SO_O_ESQUEMA.test(e));
  const daDocumentacao = enderecos(linhas.filter((linha) => LINHA_DA_DOCUMENTACAO.test(linha)));
  if (daDocumentacao.length > 0) return daDocumentacao;
  return enderecos(linhas);
}
