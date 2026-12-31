/**
 * RM-121 F4: a confirmação de memórias do time, da prévia até a fila.
 *
 * Só a palavra digitada no terminal, ou escolhida no diálogo do host, aprova, e sempre depois da prévia. Nenhuma opção,
 * variável, arquivo ou argumento de ferramenta substitui a resposta. Cada memória do lote tem a própria prévia e a própria
 * resposta, e nada entra na fila antes da última. Depois dela, tudo é lido de novo, e o que vai para a fila são os
 * registros que as prévias mostraram.
 *
 * A obrigatória abre um PR no repositório da rede (F5). A prévia mostra o repositório e a conta, a prova os cobre, e dado
 * privado num campo do PR recusa o lote antes da primeira pergunta.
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
import { textosDaMarcacao } from './locale-marcacao-ao-time';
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
import { dadosPrivadosNoPr, destinoDoPr } from './team-mandatory-pr';
import type { ItemDoCatalogo, RegistroDeMemoria } from './team-memory-contract';
import { DadosDaPrevia, RESPOSTA_ENVIAR, RESPOSTA_TIRAR, textoDaPrevia } from './team-preview';
import { DestinoDoPr, PedidoDeMemoria, lerDaPastaDoTime, lerItem } from './team-queue';
import { operacaoDoRegistro } from './team-review-contract';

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
  /** Colunas da tela. Sem ela, as do terminal deste processo ou, no diálogo, as 80 da prévia. */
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
export function perfilConferidoEm({ tenantId, timeId }: DestinoDoTime, env: NodeJS.ProcessEnv): string | undefined {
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

/** Uma memória como está agora, com o registro que seria assinado e, na obrigatória, onde o PR dela será aberto. */
interface MemoriaLida { rascunho: Rascunho; destino: DestinoDoTime; registro: RegistroDeMemoria; registroSha256: string; pr: DestinoDoPr | null }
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
  const pr = registro.importance === 'mandatory' ? destinoDoPr(destino.inscricaoId, env) : null;
  return { rascunho, destino, registro, registroSha256, pr };
}

/** O PR mostra os campos dele a quem lê o repositório da rede. Dado privado ou segredo em qualquer um recusa a memória. */
function conferirCamposDoPr({ registro, pr }: MemoriaLida, lista: ListaLocal): void {
  const achados = pr ? dadosPrivadosNoPr(registro, lista) : [];
  if (achados.length > 0) {
    throw new RecusaDaMarcacao('memory.mandatory.private-data', { causa: achados.map(({ campo, tipo }) => `${campo}: ${tipo}`).join(', ') });
  }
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
  if (digest(atual.pr) !== digest(mostrada.pr)) recusar('memory.confirmation.changed');
  return atual;
}

/**
 * Lê as memórias do lote e confere todas antes da primeira pergunta. O catálogo é pedido uma vez por destino. Id
 * repetido vale uma vez.
 */
function lerLote(quais: MemoriasDoLote, opcoes: OpcoesDaConfirmacao): MemoriaMostrada[] {
  const { env = process.env, lista = lerListaLocal(null, null, env) } = opcoes;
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
    return daMemoria(rascunho.id, () => {
      const memoria = montarMemoria(rascunho, destino, catalogo.itens, env);
      conferirCamposDoPr(memoria, lista);
      return { ...memoria, catalogo };
    });
  });
}

/* ------------------------------------------------------------------- envio */

/** Põe uma memória na fila e devolve o hash do pedido. O que uma queda já deixou na fila conta como enviado. */
function porNaFila({ destino, registro, registroSha256, pr }: MemoriaLida, envio: EnvioDoRascunho, itens: readonly ItemDoCatalogo[],
  env: NodeJS.ProcessEnv): string {
  const naFila = pedidoNaFila(envio, registroSha256, env);
  // A obrigatória segue mesmo assim: `enfileirarMemoria` não repete o pedido e completa o destino do PR que falta.
  if (naFila && !pr) return hashDoPedido(naFila);
  const { requestId, criadoEm } = envio, { tenantId, timeId } = destino;
  const operacao = operacaoDoRegistro(registro), prova = emitirProva({ registroSha256, tenantId, timeId, operacao, pr });
  return enfileirarMemoria({ registro, catalogo: itens, destino, requestId, criadoEm, operacao, pr, prova }, { env, iniciar: false }).requestHash;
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

/** A prévia da memória número `i` do lote, com a pergunta. */
function previaDoLote(lote: readonly MemoriaMostrada[], i: number, pergunta: 'terminal' | 'dialogo', opcoes: OpcoesDaConfirmacao): string {
  const { env = process.env, relogio = () => new Date(), lista = lerListaLocal(null, null, env), largura } = opcoes;
  const { registro, destino, catalogo, pr } = lote[i], total = lote.length;
  return textoDaPrevia({
    registro, destinos: [destino], catalogo: catalogo.itens, guardados: catalogo.guardados,
    posicao: total > 1 ? { atual: i + 1, total } : undefined, pergunta, agora: relogio(), lista, largura, pr,
  });
}

/* ---------------------------------------------------------------- terminal */

/**
 * Mostra no terminal a prévia de cada memória e espera a palavra. `enviar` aprova e `tirar` deixa a memória fora. Outra
 * resposta para o lote, e nenhuma memória é enviada, nem as já aprovadas.
 */
export function confirmarNoTerminal(quais: MemoriasDoLote, opcoes: OpcoesDaConfirmacao = {}): LoteRespondido {
  const { env = process.env, terminal = terminalDoProcesso() } = opcoes;
  if (sessaoDespachada(env)) recusar('memory.confirmation.dispatched-session');
  if (!terminal.interativo) recusar('memory.confirmation.terminal-required');
  const lote = lerLote(quais, opcoes), daTela = { ...opcoes, largura: opcoes.largura ?? process.stderr.columns };
  const aprovadas: MemoriaMostrada[] = [];
  for (const [i, memoria] of lote.entries()) {
    const resposta = terminal.perguntar(`${previaDoLote(lote, i, 'terminal', daTela)}\n> `)?.trim();
    if (resposta === RESPOSTA_TIRAR) continue;
    if (resposta !== RESPOSTA_ENVIAR) recusar('memory.confirmation.unconfirmed');
    aprovadas.push(memoria);
  }
  return fecharLote(lote, aprovadas, 'terminal', opcoes);
}

/* ----------------------------------------------------------------- diálogo */

/** Quanto cada diálogo espera pela pessoa. */
export const PRAZO_DO_DIALOGO_MS = 300_000;

/** O formulário de uma memória: a prévia inteira e as duas respostas, sem valor padrão. */
export interface FormularioDaConfirmacao {
  mensagem: string;
  esquema: {
    type: 'object';
    properties: { resposta: { type: 'string'; title: string; oneOf: { const: string; title: string }[] } };
    required: ['resposta'];
  };
}
export interface RespostaDoFormulario { action: 'accept' | 'decline' | 'cancel'; content?: unknown }

/** O host que abre os diálogos. Vem do servidor MCP, nunca dos argumentos de uma ferramenta. */
export interface DialogoDoHost {
  abrir(formulario: FormularioDaConfirmacao, signal: AbortSignal): Promise<RespostaDoFormulario>;
  /** Recusa a prévia que o host pode não mostrar inteira. Roda para todas antes do primeiro diálogo. */
  conferir(previa: string, id: string): void;
  /** O sinal da chamada: abortado quando o host a cancela ou fecha a conexão. */
  signal: AbortSignal;
}

const formularioDe = (mensagem: string): FormularioDaConfirmacao => ({ mensagem, esquema: {
  type: 'object',
  properties: { resposta: { type: 'string', title: textosDaMarcacao().dialogo.campo,
    oneOf: [RESPOSTA_TIRAR, RESPOSTA_ENVIAR].map((palavra) => ({ const: palavra, title: palavra })) } },
  required: ['resposta'],
} });

/** A palavra escolhida num formulário aceito e no formato certo, ou `null`. */
function palavraEscolhida({ action, content }: RespostaDoFormulario): string | null {
  if (action !== 'accept' || !content || typeof content !== 'object' || Object.keys(content).join() !== 'resposta') return null;
  const { resposta } = content as { resposta: unknown };
  return resposta === RESPOSTA_ENVIAR || resposta === RESPOSTA_TIRAR ? resposta : null;
}

/** Abre um diálogo e espera a palavra. Recusa, prazo vencido, chamada cancelada e erro do host dão `null`. */
async function perguntarNoDialogo(formulario: FormularioDaConfirmacao, { abrir, signal }: DialogoDoHost): Promise<string | null> {
  const controle = new AbortController(), cancelar = (): void => controle.abort();
  const cancelado = new Promise<null>((resolver) => { controle.signal.addEventListener('abort', () => resolver(null), { once: true }); });
  signal.addEventListener('abort', cancelar, { once: true });
  const prazo = setTimeout(cancelar, PRAZO_DO_DIALOGO_MS);
  try {
    const resposta = await Promise.race([abrir(formulario, controle.signal), cancelado]);
    return resposta && palavraEscolhida(resposta);
  } catch {
    // A conexão fechou ou o host devolveu algo fora do formato: ninguém confirmou.
    return null;
  } finally {
    clearTimeout(prazo);
    signal.removeEventListener('abort', cancelar);
  }
}

/**
 * Mostra a prévia de cada memória num diálogo do host e espera a escolha, com as mesmas regras do terminal. Se a pessoa
 * recusa ou cancela, se o prazo vence ou se o host cancela a chamada, o lote para, e nenhuma memória é enviada. O
 * cancelamento vale até a última resposta: a gravação na fila, depois que começa, vai até o fim.
 */
export async function confirmarNoDialogo(quais: readonly string[], dialogo: DialogoDoHost,
  opcoes: OpcoesDaConfirmacao = {}): Promise<LoteRespondido> {
  const { signal } = dialogo;
  if (sessaoDespachada(opcoes.env ?? process.env)) recusar('memory.confirmation.dispatched-session');
  const lote = lerLote(quais, opcoes);
  // Todo texto é montado antes da primeira espera. Depois dela, a língua ativa não é mais a de quem chamou.
  const formularios = lote.map((_, i) => formularioDe(previaDoLote(lote, i, 'dialogo', opcoes)));
  for (const [i, { mensagem }] of formularios.entries()) dialogo.conferir(mensagem, lote[i].rascunho.id);
  const aprovadas: MemoriaMostrada[] = [];
  for (const [i, memoria] of lote.entries()) {
    if (signal.aborted) recusar('memory.confirmation.unconfirmed');
    const resposta = await perguntarNoDialogo(formularios[i], dialogo);
    if (resposta === null) recusar('memory.confirmation.unconfirmed');
    if (resposta === RESPOSTA_ENVIAR) aprovadas.push(memoria);
  }
  if (signal.aborted) recusar('memory.confirmation.unconfirmed');
  return fecharLote(lote, aprovadas, 'dialogo', opcoes);
}
