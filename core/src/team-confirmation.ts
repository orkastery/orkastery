/**
 * RM-121 F4: a confirmação de memórias do time, da prévia até a fila.
 *
 * Só a palavra digitada por uma pessoa, depois da prévia, aprova. Nenhuma opção, variável ou arquivo substitui a
 * resposta. Cada memória do lote tem a própria prévia e a própria resposta, e nada entra na fila antes da última. Depois
 * dela, tudo é lido de novo, e o que vai para a fila são os registros que as prévias mostraram.
 *
 * O pedido de cada memória aprovada é guardado no rascunho antes de o primeiro entrar na fila. Depois de uma queda, uma
 * nova confirmação leva os mesmos bytes, e o que já estava na fila não entra de novo.
 *
 * Este é o único módulo que emite a prova da confirmação e que chama `enfileirarMemoria`. O passo que envia não é
 * exportado.
 */
import { randomUUID } from 'node:crypto';
import { digest } from './company-brain-contract';
import { ListaLocal, lerListaLocal } from './dado-privado';
import { sessaoDespachada } from './runtime-ambiente';
import { catalogoGuardado, lerCatalogoDoTime } from './team-catalog';
import { emitirProva } from './team-confirmation-proof';
import { ARQUIVO_DOS_PERFIS, OpcoesDoInicio, enfileirarMemoria, iniciarEntrega } from './team-delivery';
import { DestinoDoTime, escolherDestino, personIdDaInscricao } from './team-destination';
import {
  EnvioDoRascunho, OpcoesDaMarcacao, Rascunho, RecusaDaMarcacao, ReciboDaConfirmacao, comTravaDosRascunhos, guardarEnvio,
  lerRascunho, listarRascunhos, montarRegistro, trocarPeloRecibo,
} from './team-draft';
import { hashDoPedido } from './team-identity-contract';
import { lerChaveDaMaquina } from './team-identity-machine';
import { TerminalDoBuilder, terminalDoProcesso } from './team-identity-publication';
import type { ItemDoCatalogo, RegistroDeMemoria } from './team-memory-contract';
import { DadosDaPrevia, RESPOSTA_ENVIAR, RESPOSTA_TIRAR, textoDaPrevia } from './team-preview';
import { PedidoDeMemoria, lerDaPastaDoTime, lerItem } from './team-queue';

const LIMITE_DOS_PERFIS = 1024 * 1024;

export type MotivoDaConfirmacao =
  | 'memory.confirmation.dispatched-session'
  | 'memory.confirmation.terminal-required'
  | 'memory.confirmation.unconfirmed'
  | 'memory.confirmation.changed'
  | 'memory.confirmation.busy'
  | 'memory.confirmation.form-unavailable'
  | 'memory.confirmation.dialog-limit';

export type OpcoesDaConfirmacao = OpcoesDaMarcacao & Pick<OpcoesDoInicio, 'cli'> & {
  terminal?: TerminalDoBuilder;
  /** Os termos privados do projeto e do usuário. Sem ela, vale a lista da pasta do usuário. */
  lista?: ListaLocal;
  /** Colunas da tela. Sem ela, as do terminal deste processo. */
  largura?: number;
};

/** As memórias a confirmar, na ordem dada, ou todos os rascunhos, do mais antigo ao mais novo. */
export type MemoriasDoLote = readonly string[] | 'todos';

/**
 * A enviada está na fila. A tirada continua rascunho. A pendente foi aprovada, mas a gravação parou antes dela: ela
 * continua rascunho, e confirmar de novo leva o mesmo pedido. Só a enviada tem `requestId`.
 */
export interface MemoriaRespondida { id: string; estado: 'enviada' | 'tirada' | 'pendente'; requestId: string | null }

export interface LoteRespondido {
  memorias: MemoriaRespondida[];
  /** O erro que parou a gravação no meio do lote. Nulo quando toda memória aprovada entrou na fila. */
  falha: Error | null;
  entregaIniciada: boolean;
}

const recusar = (motivo: MotivoDaConfirmacao | 'memory.draft.uncertain'): never => { throw new Error(motivo); };
const mensagemDe = (e: unknown): string => (e instanceof Error ? e.message : '');

/** Num lote, a recusa diz de qual memória ela é. */
function daMemoria<T>(id: string, executar: () => T): T {
  try { return executar(); }
  catch (e) {
    if (!mensagemDe(e).startsWith('memory.')) throw e;
    throw new RecusaDaMarcacao(mensagemDe(e), { ...(e instanceof RecusaDaMarcacao ? e.detalhes : {}), memoria: id });
  }
}

/* ----------------------------------------------------------------- leitura */

/** Quando a instância devolveu o perfil guardado deste destino. */
function perfilConferidoEm({ tenantId, timeId }: DestinoDoTime, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const { perfis } = JSON.parse(lerDaPastaDoTime(ARQUIVO_DOS_PERFIS, LIMITE_DOS_PERFIS, env)!) as { perfis: Record<string, string>[] };
    return new Date(perfis.find((p) => p.tenantId === tenantId && p.timeId === timeId)!.conferidoEm).toISOString();
  } catch { return undefined; }
}

interface CatalogoDaPrevia { itens: readonly ItemDoCatalogo[]; guardados: NonNullable<DadosDaPrevia['guardados']> }

/** O catálogo que a instância tem agora. Se o pedido falha, o guardado, com as datas que a prévia mostra. */
function catalogoDaPrevia(destino: DestinoDoTime, opcoes: OpcoesDaConfirmacao): CatalogoDaPrevia {
  const { env = process.env } = opcoes;
  // Sem inscrição ou sem chave, a recusa é a delas, e não a do catálogo.
  personIdDaInscricao(destino.inscricaoId, env);
  lerChaveDaMaquina(env);
  try { return { itens: lerCatalogoDoTime(destino, opcoes).itens, guardados: {} }; }
  catch (e) {
    const causa = mensagemDe(e);
    if (!causa.startsWith('memory.')) throw e;
    const guardado = catalogoGuardado(destino, env);
    if (!guardado) throw new RecusaDaMarcacao('memory.catalog.missing', { causa });
    return { itens: guardado.itens, guardados: { catalogo: guardado.lidoEm, perfil: perfilConferidoEm(destino, env) } };
  }
}

/** Uma memória como está agora, com o registro que seria assinado. */
interface MemoriaLida { rascunho: Rascunho; destino: DestinoDoTime; registro: RegistroDeMemoria; registroSha256: string }
/** A memória que a prévia mostra, com o catálogo usado nela. */
interface MemoriaMostrada extends MemoriaLida { catalogo: CatalogoDaPrevia }

/** O pedido deste rascunho que já está na fila, porque uma confirmação caiu depois de gravá-lo. */
function pedidoNaFila({ requestId }: EnvioDoRascunho, registroSha256: string, env: NodeJS.ProcessEnv): PedidoDeMemoria | null {
  const item = lerItem(requestId, env);
  if (!item) return null;
  const { pedido } = item;
  return pedido && digest(pedido.payload) === registroSha256 ? pedido : recusar('memory.draft.uncertain');
}

function montarMemoria(rascunho: Rascunho, destino: DestinoDoTime, itens: readonly ItemDoCatalogo[], env: NodeJS.ProcessEnv): MemoriaLida {
  const registro = montarRegistro(rascunho, destino, itens, env), registroSha256 = digest(registro);
  // O pedido guardado só pode ser repetido com o mesmo registro.
  if (rascunho.envio && rascunho.envio.registroSha256 !== registroSha256) recusar('memory.draft.uncertain');
  if (rascunho.envio) pedidoNaFila(rascunho.envio, registroSha256, env);
  return { rascunho, destino, registro, registroSha256 };
}

/** Lê tudo de novo depois da resposta e recusa o que não for igual ao que a prévia mostrou. */
function relerMemoria(mostrada: MemoriaMostrada, env: NodeJS.ProcessEnv): MemoriaLida {
  let atual: MemoriaLida;
  try {
    const rascunho = lerRascunho(mostrada.rascunho.id, env);
    atual = montarMemoria(rascunho, escolherDestino(rascunho, env), mostrada.catalogo.itens, env);
  } catch (e) {
    const causa = mensagemDe(e);
    // Outra confirmação enviou esta memória enquanto a pessoa respondia.
    if (causa === 'memory.draft.sent' || !causa.startsWith('memory.')) throw e;
    throw new RecusaDaMarcacao('memory.confirmation.changed', { causa });
  }
  if (atual.registroSha256 !== mostrada.registroSha256 || digest(atual.destino) !== digest(mostrada.destino)) recusar('memory.confirmation.changed');
  return atual;
}

/**
 * Lê as memórias do lote e confere todas antes da primeira pergunta. O catálogo é pedido uma vez por destino. Id
 * repetido vale uma vez.
 */
function lerLote(quais: MemoriasDoLote, opcoes: OpcoesDaConfirmacao): MemoriaMostrada[] {
  const { env = process.env } = opcoes;
  const ids = quais === 'todos' ? listarRascunhos(env).filter((item) => !item.recibo).map((item) => item.id) : [...new Set(quais)];
  const lidas = ids.map((id) => daMemoria(id, () => {
    const rascunho = lerRascunho(id, env);
    return { rascunho, destino: escolherDestino(rascunho, env) };
  }));
  const catalogos = new Map<string, CatalogoDaPrevia>();
  for (const { destino } of lidas) {
    if (!catalogos.has(digest(destino))) catalogos.set(digest(destino), catalogoDaPrevia(destino, opcoes));
  }
  return lidas.map(({ rascunho, destino }) => {
    const catalogo = catalogos.get(digest(destino))!;
    return { ...daMemoria(rascunho.id, () => montarMemoria(rascunho, destino, catalogo.itens, env)), catalogo };
  });
}

/* ------------------------------------------------------------------- envio */

/** Põe uma memória na fila e devolve o hash do pedido. O que uma queda já deixou na fila conta como enviado. */
function porNaFila({ destino, registro, registroSha256 }: MemoriaLida, envio: EnvioDoRascunho, itens: readonly ItemDoCatalogo[],
  env: NodeJS.ProcessEnv): string {
  const naFila = pedidoNaFila(envio, registroSha256, env);
  if (naFila) return hashDoPedido(naFila);
  const { requestId, criadoEm } = envio, { tenantId, timeId } = destino;
  const prova = emitirProva({ registroSha256, tenantId, timeId });
  return enfileirarMemoria({ registro, catalogo: itens, destino, requestId, criadoEm, prova }, { env, iniciar: false }).requestHash;
}

/**
 * Envia as aprovadas depois da última resposta. Com a trava, relê todas, guarda o pedido de cada uma no rascunho e só
 * então põe uma por uma na fila, com o recibo no lugar do rascunho. A entrega abre uma vez, já sem a trava. Só quem
 * acabou de receber as respostas da pessoa chama.
 */
function fecharLote(lote: readonly MemoriaMostrada[], aprovadas: readonly MemoriaMostrada[], rota: ReciboDaConfirmacao['rota'],
  opcoes: OpcoesDaConfirmacao): LoteRespondido {
  const { env = process.env, relogio = () => new Date() } = opcoes;
  const enviadas = new Map<string, string>();
  let falha: Error | null = null;
  if (aprovadas.length > 0) comTravaDosRascunhos(opcoes, () => {
    // Uma diferença em qualquer memória recusa o lote inteiro, antes da primeira gravação.
    const relidas = aprovadas.map((mostrada) => ({
      itens: mostrada.catalogo.itens, ...daMemoria(mostrada.rascunho.id, () => relerMemoria(mostrada, env)),
    }));
    const agora = relogio(), criadoEm = agora.toISOString();
    const prontas = relidas.map((memoria) => ({ ...memoria,
      envio: memoria.rascunho.envio ?? { requestId: randomUUID(), criadoEm, registroSha256: memoria.registroSha256 } }));
    for (const { rascunho, envio } of prontas) guardarEnvio(rascunho, envio, opcoes, agora);
    try {
      for (const { envio, itens, ...memoria } of prontas) {
        const { id, origem } = memoria.rascunho, { tenantId, timeId } = memoria.destino;
        const requestHash = porNaFila(memoria, envio, itens, env);
        enviadas.set(id, envio.requestId);
        trocarPeloRecibo(id, { requestId: envio.requestId, requestHash, registroSha256: memoria.registroSha256,
          destinos: [{ tenantId, timeId }], rota, confirmadoEm: criadoEm, origem }, opcoes, agora);
      }
    } catch (e) {
      // Parte do lote pode já estar na fila: quem chama precisa saber o que entrou.
      falha = e instanceof Error ? e : new Error(String(e));
    }
  });
  const memorias = lote.map((mostrada): MemoriaRespondida => {
    const { id } = mostrada.rascunho, requestId = enviadas.get(id) ?? null;
    return { id, estado: requestId ? 'enviada' : aprovadas.includes(mostrada) ? 'pendente' : 'tirada', requestId };
  });
  return { memorias, falha, entregaIniciada: enviadas.size > 0 && iniciarEntrega(opcoes) };
}

/* ---------------------------------------------------------------- terminal */

/**
 * Mostra no terminal a prévia de cada memória e espera a palavra. `enviar` aprova e `tirar` deixa a memória fora. Outra
 * resposta para o lote, e nenhuma memória é enviada, nem as já aprovadas.
 */
export function confirmarNoTerminal(quais: MemoriasDoLote, opcoes: OpcoesDaConfirmacao = {}): LoteRespondido {
  const { env = process.env, relogio = () => new Date(), terminal = terminalDoProcesso() } = opcoes;
  if (sessaoDespachada(env)) recusar('memory.confirmation.dispatched-session');
  if (!terminal.interativo) recusar('memory.confirmation.terminal-required');
  const lote = lerLote(quais, opcoes), total = lote.length;
  const lista = opcoes.lista ?? lerListaLocal(null, null, env), largura = opcoes.largura ?? process.stderr.columns;
  const aprovadas: MemoriaMostrada[] = [];
  for (const [i, memoria] of lote.entries()) {
    const previa = textoDaPrevia({
      registro: memoria.registro, destinos: [memoria.destino], catalogo: memoria.catalogo.itens, guardados: memoria.catalogo.guardados,
      posicao: total > 1 ? { atual: i + 1, total } : undefined, pergunta: 'terminal', agora: relogio(), lista, largura,
    });
    const resposta = terminal.perguntar(`${previa}\n> `)?.trim();
    if (resposta === RESPOSTA_TIRAR) continue;
    if (resposta !== RESPOSTA_ENVIAR) recusar('memory.confirmation.unconfirmed');
    aprovadas.push(memoria);
  }
  return fecharLote(lote, aprovadas, 'terminal', opcoes);
}
