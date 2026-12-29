/**
 * RM-121 F4: o catálogo do time, que o builder usa para marcar uma memória. A referência é
 * `docs/referencia/contratos/catalogo-do-time-rm121.md`.
 *
 * `lerCatalogoDoTime` pede o catálogo à instância e espera a resposta: o pedido não passa pela fila, e uma falha não é
 * repetida sozinha. O último catálogo aceito fica na pasta do usuário, para marcar com a instância fora do ar.
 */
import { createHash, randomUUID } from 'node:crypto';
import { canonical } from './company-brain-contract';
import { OpcoesDaEntrega, guardarPerfil } from './team-delivery';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import { montarPedido } from './team-identity-contract';
import { lerChaveDaMaquina } from './team-identity-machine';
import { ItemDoCatalogo, validarCatalogoDeMemoria } from './team-memory-contract';
import { gravarNaPastaDoTime, lerDaPastaDoTime } from './team-queue';
import { enviarAoOrkmind } from './team-transport';

export const CONTRATO_DO_CATALOGO_GUARDADO = 'ork.time-catalogo/v1' as const;
/** O dobro da maior resposta aceita. */
const LIMITE_DO_CATALOGO_GUARDADO = 2 * 1024 * 1024;

/** `missing` é de quem precisa do catálogo e não o tem guardado nem consegue pedir: a marcação. */
export type MotivoDoCatalogoDoTime = 'memory.catalog.missing' | 'memory.catalog.tenant-mismatch';

/** `lidoEm` é a hora em que esta máquina recebeu os itens. */
export interface CatalogoDoTime { tenantId: string; timeId: string; lidoEm: string; itens: ItemDoCatalogo[] }

const recusar = (motivo: MotivoDoCatalogoDoTime): never => { throw new Error(motivo); };
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Os ids aceitam barra e dois-pontos, então o nome do arquivo sai do hash do par. */
const arquivoDoCatalogo = ({ tenantId, timeId }: DestinoDoTime): string =>
  `catalogo-${createHash('sha256').update(JSON.stringify([tenantId, timeId])).digest('hex').slice(0, 32)}.json`;

/** Os itens, quando todos são do contrato da F1 e do tenant do destino. */
function itensDoDestino(valores: readonly unknown[], { tenantId }: DestinoDoTime): ItemDoCatalogo[] {
  // Antes da F1, que chama de conflito a mistura de tenants. Item sem `tenant_id` em texto é inválido para ela.
  if (valores.some((v) => ehObjeto(v) && typeof v.tenant_id === 'string' && v.tenant_id !== tenantId)) {
    recusar('memory.catalog.tenant-mismatch');
  }
  return validarCatalogoDeMemoria(valores);
}

/**
 * Pede o catálogo à instância do destino e guarda o que ela devolveu, com o perfil. A recusa leva o motivo da
 * instância, do transporte ou da F1. Falha ou recusa não muda o catálogo nem o perfil guardados.
 */
export function lerCatalogoDoTime(destino: DestinoDoTime,
  opcoes: Pick<OpcoesDaEntrega, 'env' | 'relogio' | 'enviar'> = {}): CatalogoDoTime {
  const { env = process.env, relogio = () => new Date(), enviar = enviarAoOrkmind } = opcoes, { tenantId, timeId } = destino;
  const pedido = montarPedido({
    requestId: randomUUID(), tenantId, teamId: timeId, personId: personIdDaInscricao(destino.inscricaoId, env),
    maquina: lerChaveDaMaquina(env), hora: relogio(), operacao: 'catalog.read',
  });
  const resposta = enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env });
  if (resposta.tipo !== 'ok') throw new Error(resposta.motivo);
  const recebidoEm = relogio();
  const catalogo = { tenantId, timeId, lidoEm: recebidoEm.toISOString(), itens: itensDoDestino(resposta.catalogo!, destino) };
  // Sem recuo: com ele, uma resposta perto do limite passaria do que `catalogoGuardado` lê.
  // O perfil é gravado com o catálogo já num temporário: se um dos dois não pode ser escrito, nenhum muda.
  gravarNaPastaDoTime(arquivoDoCatalogo(destino), `${JSON.stringify({ contrato: CONTRATO_DO_CATALOGO_GUARDADO, ...catalogo })}\n`, env,
    () => guardarPerfil(destino, resposta.perfil!, recebidoEm, env));
  return catalogo;
}

/** O último catálogo aceito deste destino, sem usar a rede. Arquivo inseguro ou danificado vale como nenhum. */
export function catalogoGuardado(destino: DestinoDoTime, env: NodeJS.ProcessEnv = process.env): CatalogoDoTime | null {
  try {
    const v: unknown = JSON.parse(lerDaPastaDoTime(arquivoDoCatalogo(destino), LIMITE_DO_CATALOGO_GUARDADO, env) ?? 'null');
    if (!ehObjeto(v) || v.contrato !== CONTRATO_DO_CATALOGO_GUARDADO || v.tenantId !== destino.tenantId ||
      v.timeId !== destino.timeId || typeof v.lidoEm !== 'string' || new Date(v.lidoEm).toISOString() !== v.lidoEm ||
      !Array.isArray(v.itens)) return null;
    return { tenantId: v.tenantId, timeId: v.timeId, lidoEm: v.lidoEm, itens: itensDoDestino(v.itens, destino) };
  } catch { return null; }
}
