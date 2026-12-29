/**
 * RM-121 F4: a confirmação de uma memória do time, da prévia até a fila.
 *
 * Só a palavra digitada por uma pessoa, depois da prévia, aprova. Nenhuma opção, variável ou arquivo substitui a
 * resposta. Depois dela, tudo é lido de novo, e o que vai para a fila é o registro que a prévia mostrou.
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
  OpcoesDaMarcacao, Rascunho, RecusaDaMarcacao, ReciboDaConfirmacao, comTravaDosRascunhos, guardarEnvio, lerRascunho,
  montarRegistro, trocarPeloRecibo,
} from './team-draft';
import { lerChaveDaMaquina } from './team-identity-machine';
import { TerminalDoBuilder, terminalDoProcesso } from './team-identity-publication';
import type { ItemDoCatalogo, RegistroDeMemoria } from './team-memory-contract';
import { DadosDaPrevia, RESPOSTA_ENVIAR, RESPOSTA_TIRAR, textoDaPrevia } from './team-preview';
import { lerDaPastaDoTime } from './team-queue';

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

/** O que aconteceu com a memória. A tirada continua rascunho, e o `requestId` dela é nulo. */
export interface MemoriaRespondida { id: string; estado: 'enviada' | 'tirada'; requestId: string | null; entregaIniciada: boolean }

const recusar = (motivo: MotivoDaConfirmacao | 'memory.draft.uncertain'): never => { throw new Error(motivo); };
const mensagemDe = (e: unknown): string => (e instanceof Error ? e.message : '');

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

function montarMemoria(rascunho: Rascunho, destino: DestinoDoTime, itens: readonly ItemDoCatalogo[], env: NodeJS.ProcessEnv): MemoriaLida {
  const registro = montarRegistro(rascunho, destino, itens, env), registroSha256 = digest(registro);
  // O pedido guardado só pode ser repetido com o mesmo registro.
  if (rascunho.envio && rascunho.envio.registroSha256 !== registroSha256) recusar('memory.draft.uncertain');
  return { rascunho, destino, registro, registroSha256 };
}

/** Lê tudo de novo depois da resposta e recusa o que não for igual ao que a prévia mostrou. */
function relerMemoria(mostrada: MemoriaLida, itens: readonly ItemDoCatalogo[], env: NodeJS.ProcessEnv): MemoriaLida {
  let atual: MemoriaLida;
  try {
    const rascunho = lerRascunho(mostrada.rascunho.id, env);
    atual = montarMemoria(rascunho, escolherDestino(rascunho, env), itens, env);
  } catch (e) {
    const causa = mensagemDe(e);
    // Outra confirmação enviou esta memória enquanto a pessoa respondia.
    if (causa === 'memory.draft.sent' || !causa.startsWith('memory.')) throw e;
    throw new RecusaDaMarcacao('memory.confirmation.changed', { causa });
  }
  if (atual.registroSha256 !== mostrada.registroSha256 || digest(atual.destino) !== digest(mostrada.destino)) recusar('memory.confirmation.changed');
  return atual;
}

/* ------------------------------------------------------------------- envio */

/**
 * Põe na fila a memória aprovada e deixa o recibo no lugar do rascunho. O pedido é guardado no rascunho antes de entrar
 * na fila. Só quem acabou de receber a resposta da pessoa chama.
 */
function enviarAprovada(mostrada: MemoriaLida, itens: readonly ItemDoCatalogo[], rota: ReciboDaConfirmacao['rota'],
  opcoes: OpcoesDaConfirmacao): string {
  const { env = process.env, relogio = () => new Date() } = opcoes;
  return comTravaDosRascunhos(opcoes, () => {
    const { rascunho, destino, registro, registroSha256 } = relerMemoria(mostrada, itens, env);
    const agora = relogio(), { id, origem } = rascunho, { tenantId, timeId } = destino;
    const envio = rascunho.envio ?? { requestId: randomUUID(), criadoEm: agora.toISOString(), registroSha256 };
    guardarEnvio(rascunho, envio, opcoes, agora);
    const { requestId, criadoEm } = envio, prova = emitirProva({ registroSha256, tenantId, timeId });
    const { requestHash } = enfileirarMemoria({ registro, catalogo: itens, destino, requestId, criadoEm, prova }, { env, iniciar: false });
    trocarPeloRecibo(id, { requestId, requestHash, registroSha256, destinos: [{ tenantId, timeId }], rota,
      confirmadoEm: agora.toISOString(), origem }, opcoes, agora);
    return requestId;
  });
}

/* ---------------------------------------------------------------- terminal */

/**
 * Mostra a prévia de uma memória no terminal, espera a palavra e, com `enviar`, põe a memória na fila. Com `tirar`, ela
 * continua rascunho. Qualquer outra resposta é recusada, e nada muda.
 */
export function confirmarNoTerminal(id: string, opcoes: OpcoesDaConfirmacao = {}): MemoriaRespondida {
  const { env = process.env, relogio = () => new Date(), terminal = terminalDoProcesso() } = opcoes;
  if (sessaoDespachada(env)) recusar('memory.confirmation.dispatched-session');
  if (!terminal.interativo) recusar('memory.confirmation.terminal-required');
  const rascunho = lerRascunho(id, env), destino = escolherDestino(rascunho, env);
  const { itens, guardados } = catalogoDaPrevia(destino, opcoes);
  const mostrada = montarMemoria(rascunho, destino, itens, env);
  const previa = textoDaPrevia({
    registro: mostrada.registro, destinos: [destino], catalogo: itens, guardados, pergunta: 'terminal', agora: relogio(),
    lista: opcoes.lista ?? lerListaLocal(null, null, env), largura: opcoes.largura ?? process.stderr.columns,
  });
  const resposta = terminal.perguntar(`${previa}\n> `)?.trim();
  if (resposta === RESPOSTA_TIRAR) return { id, estado: 'tirada', requestId: null, entregaIniciada: false };
  if (resposta !== RESPOSTA_ENVIAR) recusar('memory.confirmation.unconfirmed');
  const requestId = enviarAprovada(mostrada, itens, 'terminal', opcoes);
  return { id, estado: 'enviada', requestId, entregaIniciada: iniciarEntrega(opcoes) };
}
