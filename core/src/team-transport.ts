/**
 * RM-121 F3: entrega um pedido assinado ao `orkmind` e lê a resposta.
 *
 * O `orkmind` recebe os bytes do pedido na entrada padrão e a conexão só pelo ambiente, com o proxy e os certificados da
 * empresa quando o `ork` os tem. A resposta vale quando é uma linha de JSON no formato da referência, com o código de
 * saída certo. O que não chega a ser resposta da instância sai como `falha`, com um motivo `memory.transport.*`. Nenhum
 * motivo leva texto do processo filho.
 *
 * Este módulo não lê nem muda a fila, e não decide quando tentar de novo.
 */
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import { PREFIXO_DO_ARQUIVO_DA_DSN, contemFragmentoDaDsn, resolverDsn } from './dsn-da-memoria';
import type { DestinoDoTime } from './team-destination';
import { OperacaoDoPedido, conferirFormaDoPedido, hashDoPedido } from './team-identity-contract';
import { MemoriasDoTime, conferirRespostaDaLista } from './team-list-contract';
import { ConteudoDaResposta, conferirResposta, ehDaRevisao } from './team-review-contract';

export const SCHEMA_DA_RESPOSTA = 'orkmind.team-memory-operation/v1';
/** Quanto o `ork` espera a resposta antes de encerrar o processo. */
export const PRAZO_DO_ORKMIND_MS = 15_000;
const LIMITE_DA_RESPOSTA = 64 * 1024;
/** O limite das respostas de leitura, com a quebra de linha incluída na conta. */
export const LIMITE_DA_RESPOSTA_DO_CATALOGO = 1_048_576;
/** Só estas operações passam de `LIMITE_DA_RESPOSTA`. */
const LIMITES_MAIORES: Partial<Record<OperacaoDoPedido, number>> = {
  'catalog.read': LIMITE_DA_RESPOSTA_DO_CATALOGO,
  'review.list': LIMITE_DA_RESPOSTA_DO_CATALOGO,
  'review.read': LIMITE_DA_RESPOSTA_DO_CATALOGO,
  'memory.list': LIMITE_DA_RESPOSTA_DO_CATALOGO,
};
/** As únicas variáveis do ambiente do `ork`, além do `PATH`, que o `orkmind` recebe. Cada uma só vai quando existe. */
const REDE_DA_EMPRESA = ['HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'] as const;
const redeDaEmpresa = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(REDE_DA_EMPRESA.filter((nome) => env[nome] !== undefined).map((nome) => [nome, env[nome]]));
const CAMPOS_DE_TODA_RESPOSTA = ['schema', 'state', 'result', 'request_id', 'request_hash'];
const MOTIVO_DA_INSTANCIA = /^memory\.[a-z0-9.-]{1,190}$/;
const PERFIL = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * `unavailable`: o processo não abriu, então o pedido não chegou. Nos outros, ele pode ter chegado: `timeout` é o
 * prazo, `invalid` é sinal ou saída fora do formato, `mismatch` é o aceite de outro pedido e `secret` é resposta com
 * trecho da conexão.
 */
export type MotivoDoTransporte =
  | 'memory.transport.unavailable'
  | 'memory.transport.timeout'
  | 'memory.transport.invalid'
  | 'memory.transport.mismatch'
  | 'memory.transport.secret';

export type RespostaDoOrkmind =
  /**
   * A instância aceitou este pedido. `perfil` só vem em `identity.check` e em `catalog.read`, e `catalogo`, só na
   * segunda. Os itens dele ainda não foram conferidos. `lista` só vem em `review.list`, e `lido`, só em `review.read`,
   * com a forma já conferida. O hash e a assinatura do pedido lido são de `pedidoLidoConfere`. `memorias` só vem em
   * `memory.list`, também com a forma já conferida, e cada uma ainda passa por `memoriaConfere`.
   */
  | { tipo: 'ok'; resultado: string; perfil: string | null; catalogo?: unknown[]; memorias?: MemoriasDoTime } & ConteudoDaResposta
  /** Recusa da instância, ou `memory.configuration.missing` quando a conexão não pôde ser lida aqui. */
  | { tipo: 'recusa'; motivo: string }
  | { tipo: 'falha'; motivo: MotivoDoTransporte };

export interface OpcoesDoTransporte {
  env?: NodeJS.ProcessEnv;
  prazoMs?: number;
  executar?: typeof spawnSync;
}

const falha = (motivo: MotivoDoTransporte): RespostaDoOrkmind => ({ tipo: 'falha', motivo });
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** O JSON da saída, que é uma linha só em UTF-8. Fora disso, `undefined`. */
function linhaDeJson(saida: Buffer): unknown {
  try {
    const linha = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(saida).replace(/\r?\n$/, '');
    return /[\r\n]/.test(linha) ? undefined : JSON.parse(linha);
  } catch { return undefined; }
}

/** Envia os bytes do pedido ao `orkmind` do destino e espera a resposta. */
export function enviarAoOrkmind(bytes: Buffer, destino: DestinoDoTime, opcoes: OpcoesDoTransporte = {}): RespostaDoOrkmind {
  const { env = process.env, prazoMs = PRAZO_DO_ORKMIND_MS, executar = spawnSync } = opcoes;
  const pedido = conferirFormaDoPedido(JSON.parse(bytes.toString('utf8')));
  const { dsn } = resolverDsn({ database_url_file: PREFIXO_DO_ARQUIVO_DA_DSN + destino.segredo }, { env });
  if (!dsn) return { tipo: 'recusa', motivo: 'memory.configuration.missing' };

  // SIGKILL porque o `spawnSync` só volta quando o processo termina, e SIGTERM pode ser ignorado. O stderr é
  // descartado porque pode trazer a conexão.
  const r = executar(destino.orkmind, ['team-memory', 'request'], {
    cwd: (env.HOME ?? '').trim() || os.homedir(), input: bytes, stdio: ['pipe', 'pipe', 'ignore'], shell: false,
    timeout: prazoMs, killSignal: 'SIGKILL',
    maxBuffer: LIMITES_MAIORES[pedido.operation] ?? LIMITE_DA_RESPOSTA,
    env: { PATH: env.PATH ?? '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1',
      ORKMIND_TEAM_DATABASE_URL: dsn, ORKMIND_TEAM_TENANT: destino.tenantId, ...redeDaEmpresa(env) },
  });
  if (!r.pid) return falha('memory.transport.unavailable');
  const erro = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (erro === 'ETIMEDOUT') return falha('memory.transport.timeout');
  // EPIPE é o `orkmind` que respondeu sem ler a entrada toda: a resposta dele continua valendo.
  if ((r.error && erro !== 'EPIPE') || r.signal) return falha('memory.transport.invalid');

  const resposta = linhaDeJson(r.stdout);
  if (contemFragmentoDaDsn(resposta, dsn)) return falha('memory.transport.secret');
  if (!ehObjeto(resposta) || resposta.schema !== SCHEMA_DA_RESPOSTA) return falha('memory.transport.invalid');
  if (resposta.state === 'refused' && r.status === 1) {
    return typeof resposta.error === 'string' && MOTIVO_DA_INSTANCIA.test(resposta.error)
      ? { tipo: 'recusa', motivo: resposta.error } : falha('memory.transport.invalid');
  }
  if (resposta.state !== 'ok' || r.status !== 0 || typeof resposta.result !== 'string' || !resposta.result) {
    return falha('memory.transport.invalid');
  }
  // Antes da comparação com o pedido: na lista, `request_id` ou `request_hash` que falta é erro de forma.
  const memorias = pedido.operation === 'memory.list' ? conferirRespostaDaLista(resposta) : undefined;
  if (memorias === null) return falha('memory.transport.invalid');
  if (resposta.request_id !== pedido.request_id || resposta.request_hash !== hashDoPedido(pedido)) {
    return falha('memory.transport.mismatch');
  }
  if (memorias) return { tipo: 'ok', resultado: resposta.result, perfil: null, memorias };
  if (pedido.operation === 'memory.submit') return { tipo: 'ok', resultado: resposta.result, perfil: null };
  if (ehDaRevisao(pedido)) {
    const campos = Object.fromEntries(Object.entries(resposta).filter(([nome]) => !CAMPOS_DE_TODA_RESPOSTA.includes(nome)));
    const conteudo = conferirResposta(pedido, resposta.result, campos);
    return conteudo ? { tipo: 'ok', resultado: resposta.result, perfil: null, ...conteudo } : falha('memory.transport.invalid');
  }
  if (typeof resposta.profile !== 'string' || !PERFIL.test(resposta.profile)) return falha('memory.transport.invalid');
  const aceite = { tipo: 'ok' as const, resultado: resposta.result, perfil: resposta.profile };
  if (pedido.operation === 'identity.check') return aceite;
  return resposta.result === 'lido' && Array.isArray(resposta.catalog)
    ? { ...aceite, catalogo: resposta.catalog } : falha('memory.transport.invalid');
}
