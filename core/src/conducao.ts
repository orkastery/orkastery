/**
 * I-36 (RM-036): conducao multicanal do Maestro no nucleo.
 *
 * Existe UM Maestro, o dono, e varios canais por onde ele conduz a mesma fabrica: o Claude Code,
 * o Hermes, o OpenClaw, o Codex, o MCP e o CLI. Um pedido vindo de outro canal e o mesmo dono
 * chegando por outra porta, e nunca um intruso a ser derrubado. O que o nucleo garante e que dois
 * pedidos nunca EXECUTEM juntos na mesma worktree: em 19/09/2026 duas sessoes de canais diferentes
 * rodaram build e teste ao mesmo tempo na worktree da mesma thread, o `verify` gravou `code: -1`
 * como reprovacao, e o unico jeito de destravar foi matar a sessao do outro canal.
 *
 * O recurso e o lease `exec:<thread>`, no estado canonico do projeto (D1). Quem conduz fica nele:
 * canal, sessao ou processo, fase, desde quando e o sha do prompt. O segundo pedido e recusado na
 * hora com `conducao.em-andamento` e as tres acoes (esperar, acompanhar, assumir), com `--esperar`
 * como opcao (D2, decisao do dono em 27/09/2026). Vida se prova pelo kernel ou pelo runtime, nunca
 * por PID ou prazo sozinhos (D7): liberar pelo prazo o que ainda roda e exatamente o incidente.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { estadoProcesso, identidadeProcesso, IdentidadeProcesso } from './adapters/codex-runner';
import { conducaoDoLease, quemConduz, linhaDeConducao, NOME_DA_OPERACAO } from './conducao-texto';

export { conducaoDoLease } from './conducao-texto';
import { caminhoLease, expirado, lerLease, regravarLease } from './leases';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from './ledger';
import { nomeDaMaquina } from './maquina';
import { dirThread, lerThread } from './thread';
import { formatarDataHoraRotulada } from './horario';
import { msg } from './locale';
import { exec, agora } from './util';
import { diretorioDaThread } from './procedencia';
import { ENV_IDENTIDADE_DE_DESPACHO, ENV_THREAD_DO_DESPACHO } from './runtime-ambiente';
import { AMBIENTE_SEM_PROJETO_HERDADO } from './projeto-alvo';
import {
  CanalDeConducao, ConducaoAtual, DadosDaConducao, DonoDaConducao, EventoLedger, Fase, Lease, OperacaoDeConducao,
} from './types';
import { adquirirTravaPortatil } from './trava-portatil';

// ---------------------------------------------------------------------------
// Canais (D5, D6): registro fechado, declarado pela borda.
// ---------------------------------------------------------------------------

/** O registro fechado de canais: de onde o pedido chega e como a borda o declara. */
export const CANAIS_DE_CONDUCAO: Readonly<Record<CanalDeConducao, { origem: string; declaracao: string }>> = {
  'claude-code': {
    origem: 'sessao interativa do Claude Code',
    declaracao: 'servidor MCP iniciado com --host claude-code; no CLI, a variavel CLAUDECODE=1 que o proprio Claude Code exporta',
  },
  hermes: {
    origem: 'assistente Hermes',
    declaracao: 'HERMES_HOME, definido pelo servico do gateway, ou --canal hermes nos binarios do adaptador',
  },
  openclaw: {
    origem: 'plugin OpenClaw',
    declaracao: 'ORK_CANAL=openclaw no ambiente que o adaptador monta para cada chamada do ork',
  },
  codex: {
    origem: 'sessao do Codex',
    declaracao: 'servidor MCP iniciado com --host codex',
  },
  // RM-067 (F4b, G5): o servidor do grok so serve a sessao filha; o canal e o do host dele, como no codex.
  grok: {
    origem: 'sessao filha do Grok Build',
    declaracao: 'servidor MCP iniciado com --host grok, so na sessao filha vinculada a thread',
  },
  // orkview e um cliente MCP local do dono; nao e host de agente, so conduz como o dono.
  orkview: {
    origem: 'cliente MCP local do dono (orkview)',
    declaracao: 'servidor MCP iniciado com --host orkview; no CLI, --canal orkview',
  },
  mcp: {
    origem: 'cliente MCP sem host homologado',
    declaracao: 'reservado: o servidor MCP atual exige host homologado e declara o canal dele',
  },
  cli: {
    origem: 'terminal, ork chamado direto',
    declaracao: 'padrao de quem nao declara canal',
  },
};

/** Codigo tipado da recusa de canal fora do registro. */
export const ERRO_CANAL_DESCONHECIDO = 'conducao.canal-desconhecido';

// ---------------------------------------------------------------------------
// RM-059 (F6, T6.4; DD5 do plano dos mods): a conducao pela Sentinela do Condutor. A presenca e o passo
// do condutor moram em `conducao-sentinela.ts`; as constantes ficam aqui, para quem so conhece a conducao.
// ---------------------------------------------------------------------------

/** O contrato do `ork conducao sentinela status --json`. */
export const CONTRATO_DA_SENTINELA = 'ork.conducao-sentinela/v1';
/** A Sentinela roda na sessao do dono no Claude Code: e o canal dela, sempre. */
export const CANAL_DA_SENTINELA: CanalDeConducao = 'claude-code';
/** A presenca vale ate 3 min depois da ultima batida; vencida, o condutor externo volta a conduzir. */
export const PRAZO_DA_PRESENCA_MS = 3 * 60 * 1000;
/** A Sentinela bate a cada 60 s: tres batidas perdidas e a presenca vence. */
export const BATIDA_DA_SENTINELA_MS = 60 * 1000;

/** Canal fora do registro e recusado com motivo tipado, nunca adivinhado (T9). */
export function validarCanal(bruto: string): CanalDeConducao {
  const canal = bruto.trim();
  if (!Object.hasOwn(CANAIS_DE_CONDUCAO, canal)) {
    throw new Error(`${ERRO_CANAL_DESCONHECIDO}: "${bruto}" nao e um canal de conducao homologado ` +
      `(${Object.keys(CANAIS_DE_CONDUCAO).join(', ')})`);
  }
  return canal as CanalDeConducao;
}

/** Variavel com que um host ou adaptador declara o proprio canal. */
export const ENV_CANAL = 'ORK_CANAL';

/**
 * O canal deste processo (D6): `--canal`, depois `ORK_CANAL`, depois o que o proprio host exporta
 * (`CLAUDECODE=1` do Claude Code, `HERMES_HOME` do gateway do Hermes), e por fim `cli`. O canal
 * descreve a porta e nao concede autoridade: nenhum gate e nenhuma permissao dependem dele.
 */
export function canalDoProcesso(explicito?: string | null, ambiente: NodeJS.ProcessEnv = process.env): CanalDeConducao {
  if (typeof explicito === 'string' && explicito.trim() !== '') return validarCanal(explicito);
  const declarado = (ambiente[ENV_CANAL] ?? '').trim();
  if (declarado) return validarCanal(declarado);
  if (ambiente.CLAUDECODE === '1') return 'claude-code';
  if ((ambiente.HERMES_HOME ?? '').trim()) return 'hermes';
  return 'cli';
}

// ---------------------------------------------------------------------------
// Identidade de despacho (D4): a reentrada da sessao que ja conduz.
// ---------------------------------------------------------------------------

/** Identidade do despacho no ambiente da sessao filha, para as chamadas do CLI de dentro dela. */
export { ENV_IDENTIDADE_DE_DESPACHO, ENV_THREAD_DO_DESPACHO };

/**
 * O que o despacho poe no ambiente da sessao filha: identidade, thread e canal de origem. RM-052
 * (fatia 2, D2): tambem neutraliza o projeto-alvo de quem despachou, porque a sessao roda dentro do
 * projeto (a worktree da thread) e le o projeto pelo proprio cwd; o modo host do gateway nao a segue.
 */
export function ambienteDaConducao(identidade: string, threadId: string, canal: CanalDeConducao): Record<string, string> {
  return { [ENV_IDENTIDADE_DE_DESPACHO]: identidade, [ENV_THREAD_DO_DESPACHO]: threadId, [ENV_CANAL]: canal,
    ...AMBIENTE_SEM_PROJETO_HERDADO };
}

/** Variavel que o Claude Code poe em cada sessao, com o UUID dela; nao vem do daemon. */
export const ENV_SESSAO_CLAUDE = 'CLAUDE_CODE_SESSION_ID';

/**
 * A identidade de despacho deste processo, quando ela e desta thread.
 *
 * RM-037 (defeitosdeco D-4): dentro de uma sessao Claude Code, o ambiente pode trazer o par de OUTRO
 * despacho (o daemon do `claude --bg` guardava o do primeiro despacho da conta e o passava as sessoes
 * reserva). Com `raiz`, a sessao se reconhece pelo ledger: vale o ultimo `phase_dispatch` desta thread
 * com o `sessionId` dela. O par do ambiente so vale se bater com esse despacho; par que aponta para um
 * despacho claude-bg de outra sessao e recusado, para nunca reentrar a conducao de quem nao e. Fora de
 * sessao Claude, ou com despacho codex (processo proprio por despacho), vale o ambiente, como antes.
 */
export function identidadeDoAmbiente(threadId: string, ambiente: NodeJS.ProcessEnv = process.env, raiz?: string): string | null {
  const id = (ambiente[ENV_IDENTIDADE_DE_DESPACHO] ?? '').trim();
  const thread = (ambiente[ENV_THREAD_DO_DESPACHO] ?? '').trim();
  const doAmbiente = /^[a-f0-9-]{36}$/.test(id) && thread === threadId ? id : null;
  const sessao = (ambiente[ENV_SESSAO_CLAUDE] ?? '').trim();
  if (!raiz || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessao)) return doAmbiente;
  let eventos: ReturnType<typeof lerLedger>;
  try { eventos = lerLedger(dirThread(raiz, threadId)); } catch { return doAmbiente; }
  const despachoId = (e: Record<string, unknown>) => (e.identidade as { dispatchId?: unknown } | undefined)?.dispatchId;
  const despachos = eventos.filter(e => e.tipo === TIPOS_DE_EVENTO.faseDespachada);
  const doPar = doAmbiente ? despachos.filter(e => despachoId(e) === doAmbiente).at(-1) : undefined;
  // GO-FIX (R2 do CHECK): o codex despachado de dentro de uma sessao Claude herda o
  // CLAUDE_CODE_SESSION_ID dela, mas o par do ambiente e do proprio processo codex, por despacho.
  if (doPar?.runtime === 'codex') return doAmbiente;
  const daSessao = despachos.filter(e => e.sessionId === sessao && typeof despachoId(e) === 'string').at(-1);
  if (daSessao) return String(despachoId(daSessao));
  if (!doAmbiente) return null;
  if (doPar && (doPar.runtime ?? 'claude-bg') === 'claude-bg' && typeof doPar.sessionId === 'string' && doPar.sessionId !== sessao) return null;
  return doAmbiente;
}

// ---------------------------------------------------------------------------
// Prazos (D3): derivados do teto real da operacao; metadado, nunca prova.
// ---------------------------------------------------------------------------

/** Folga sobre o teto: o `timeout(1)` ainda da 15 s de `--kill-after` depois do prazo. */
export const MARGEM_DO_PRAZO_MS = 60_000;
/** Sessao despachada sem limite de duracao no setup do bloco. */
export const PRAZO_DE_SESSAO_PADRAO_MS = 12 * 60 * 60 * 1000;
/** Reserva de quem assumiu a conducao: curta, porque nao e execucao. */
export const PRAZO_DA_RESERVA_MS = 15 * 60 * 1000;
/** Espera padrao de `--esperar` sem valor. */
export const ESPERA_PADRAO_MS = 30 * 60 * 1000;

/** O prazo do lease de uma verificacao: o teto de cada comando vezes quantos rodam, com folga. */
export function prazoDaVerificacao(prazoPorComandoMs: number, comandos: number): number {
  return prazoPorComandoMs * Math.max(1, comandos) + MARGEM_DO_PRAZO_MS;
}

// ---------------------------------------------------------------------------
// Leitura unica (T2, D9).
// ---------------------------------------------------------------------------

/** Nome canonico do lease de execucao da thread. */
export function nomeDaConducao(threadId: string): string {
  return `exec:${threadId}`;
}

/** Estados em que o runtime ja deu a sessao por encerrada. */
const TERMINAIS = ['done', 'completed', 'exited', 'stopped', 'failed'];

/** Os eventos que sao contabilidade do proprio ork, e nao sinal de que a sessao voltou a trabalhar. */
const SO_DA_CONTABILIDADE = /^(conducao_|retry_|session_watcher_|despacho_idempotente$|varredura_acao$)/;

/**
 * RM-063 (fatia 3, achado c): o observador viu a sessao num estado terminal do runtime (`done`, `failed`, `stopped`) e
 * encerrou sem inferir a conclusao da fase (`session_watcher_error` com `estadoNativo`). A fase pode nao estar provada,
 * mas a sessao nao executa mais nada: o lease dela cai. Vale o ultimo desses vistos, se nenhum evento da mesma sessao
 * depois dele mostra trabalho (a sessao retomada por alguem).
 */
function terminalVistoPeloObservador(eventos: readonly EventoLedger[], sessionId: string, desde: number): EventoLedger | null {
  let visto: EventoLedger | null = null;
  for (const e of eventos) {
    if (e.sessionId !== sessionId || Date.parse(e.ts) < desde) continue;
    if (e.tipo === 'session_watcher_error' && typeof e.estadoNativo === 'string' && TERMINAIS.includes(e.estadoNativo)) visto = e;
    else if (visto && !SO_DA_CONTABILIDADE.test(e.tipo)) visto = null;
  }
  return visto;
}

/**
 * O evento que prova que a sessao dona do lease acabou: o resultado da fase dela (a prova da I-34
 * que o observador grava), a morte registrada, a superacao, o estado terminal que o observador viu
 * no runtime (RM-063), ou a thread fechada. So conta evento posterior ao inicio da conducao.
 */
export function fimDaSessao(eventos: readonly EventoLedger[], lease: Lease): EventoLedger | null {
  const dono = lease.conducao?.dono;
  if (!dono || dono.tipo !== 'sessao') return null;
  const desde = Date.parse(lease.adquiridoEm);
  return eventos.find((e) => Date.parse(e.ts) >= desde && (
    (['phase_result', 'sessao_morta', 'session_superseded'].includes(e.tipo) && e.sessionId === dono.sessionId) ||
    ['thread_closed_admin', 'master_done'].includes(e.tipo))) ?? terminalVistoPeloObservador(eventos, dono.sessionId, desde);
}

export type VidaDoDono = 'vivo' | 'morto' | 'desconhecido';

/**
 * A leitura pura, para quem so tem os dados (o snapshot do Maestro le por um leitor confinado).
 * Sessao encerrada no ledger e reserva vencida saem da leitura; processo sem prova de vida so sai
 * quando a prova de processo diz `morto`.
 */
export function conducaoDosDados(lease: Lease | null, eventos: readonly EventoLedger[],
  opcoes: { agora?: Date; vidaDoProcesso?: VidaDoDono } = {}): ConducaoAtual | null {
  if (!lease) return null;
  const atual = conducaoDoLease(lease);
  if (!atual) return null;
  if (atual.dono.tipo === 'reserva') return expirado(lease, opcoes.agora) ? null : atual;
  if (atual.dono.tipo === 'processo') return opcoes.vidaDoProcesso === 'morto' ? null : atual;
  return fimDaSessao(eventos, lease) ? null : atual;
}

/**
 * "Quem conduz agora" (T2): a UNICA fonte. Thread status, board, monitor, pulse e os hosts leem
 * daqui, e nenhuma superficie recalcula. Nao escreve nada: liberar e trabalho de quem toma.
 */
export function conducaoDaThread(raiz: string, threadId: string, opcoes: { agora?: Date } = {}): ConducaoAtual | null {
  const lease = lerLease(raiz, nomeDaConducao(threadId));
  if (!lease?.conducao) return null;
  const vida = lease.conducao.dono.tipo === 'processo' ? vidaDoProcesso(raiz, threadId, lease) : undefined;
  let eventos: EventoLedger[] = [];
  try { eventos = lease.conducao.dono.tipo === 'sessao' ? lerLedger(dirThread(raiz, threadId)) : []; }
  catch { /* ledger ilegivel nao prova fim de sessao */ }
  let fechada = false;
  try { fechada = lerThread(raiz, threadId).status === 'fechada'; } catch { /* thread ilegivel segue como esta */ }
  if (fechada && lease.conducao.dono.tipo !== 'processo') return null;
  return conducaoDosDados(lease, eventos, { agora: opcoes.agora, vidaDoProcesso: vida });
}

// ---------------------------------------------------------------------------
// Exclusao do kernel (D7).
// ---------------------------------------------------------------------------

const FLOCK = '/usr/bin/flock';
const pausa = new Int32Array(new SharedArrayBuffer(4));

/** Espera sincrona sem ocupar CPU. */
export function dormir(ms: number): void {
  if (ms > 0) Atomics.wait(pausa, 0, 0, Math.ceil(ms));
}

/** Arquivo da trava de kernel da thread: nunca apagado, como o lock HITL. */
function caminhoDaTrava(raiz: string, threadId: string): string {
  return path.join(dirThread(raiz, threadId), '.conducao.lock');
}

function kernelDisponivel(): boolean {
  return process.platform === 'linux' && fs.existsSync(FLOCK);
}

interface TravaDaConducao { liberar(): void }

/**
 * Tenta a trava exclusiva do kernel. O `flock` ajudante tranca a descricao de arquivo que este
 * processo segura; ao sair, a trava continua do processo, e morre com ele. Devolve o descritor, ou
 * null quando outro processo vivo segura a trava.
 */
function tentarTrava(raiz: string, threadId: string): TravaDaConducao | null {
  const arquivo = caminhoDaTrava(raiz, threadId);
  if (process.platform === 'darwin') {
    const trava = adquirirTravaPortatil(arquivo, `conducao:${threadId}`, { esperarMs: 0 });
    return trava ? { liberar: () => trava.liberar() } : null;
  }
  if (!kernelDisponivel()) throw new Error(process.platform === 'linux'
    ? 'runtime.unavailable: condução sem /usr/bin/flock em linux'
    : `runtime.unavailable: condução sem mecanismo de trava em ${process.platform}`);
  const fd = fs.openSync(arquivo,
    fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  const r = spawnSync(FLOCK, ['--exclusive', '--nonblock', '3'],
    { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 5000 });
  if (r.status === 0 && !r.error) return { liberar: () => fs.closeSync(fd) };
  fs.closeSync(fd);
  return null;
}

export type ProtecaoDaParadaEntreCanais =
  { ok: true; anterior: ConducaoAtual | null; protegida: boolean; liberar(): void } |
  { ok: false; anterior: ConducaoAtual | null };

/**
 * Serializa a parada pedida por outro canal com a mesma trava usada pelo handoff. A trava fica
 * retida ate o chamador registrar o fim, sem criar reserva nem trocar o dono da conducao.
 */
export function protegerParadaEntreCanais(raiz: string, threadId: string,
  canal: CanalDeConducao): ProtecaoDaParadaEntreCanais {
  const anterior = conducaoDaThread(raiz, threadId);
  if (!anterior || anterior.canal === canal) {
    return { ok: true, anterior, protegida: false, liberar: () => undefined };
  }
  const trava = tentarTrava(raiz, threadId);
  if (trava === null) return { ok: false, anterior };
  const atual = conducaoDaThread(raiz, threadId);
  if (!atual || atual.canal === canal) {
    trava.liberar();
    return { ok: true, anterior: atual, protegida: false, liberar: () => undefined };
  }
  return { ok: true, anterior: atual, protegida: true, liberar: () => trava.liberar() };
}

/**
 * Prova de vida de um dono processo. No Linux, a trava do kernel: se ela esta livre, o dono nao
 * existe mais (morreu, ou a maquina reiniciou). Fora do Linux, sem kernel lock, vale a identidade do
 * processo (pid e instante de inicio), ou `desconhecido`.
 */
export function vidaDoProcesso(raiz: string, threadId: string, lease: Lease): VidaDoDono {
  const dono = lease.conducao?.dono;
  if (!dono || dono.tipo !== 'processo') return 'desconhecido';
  if (dono.maquina !== nomeDaMaquina()) return 'desconhecido';
  if (!kernelDisponivel() && process.platform !== 'darwin') {
    try { process.kill(dono.pid, 0); } catch { return 'morto'; }
    const atual = identidadeProcesso(dono.pid);
    return atual && atual.inicio === dono.inicio ? 'vivo' : 'desconhecido';
  }
  let trava: TravaDaConducao | null = null;
  try { trava = tentarTrava(raiz, threadId); } catch { return 'desconhecido'; }
  if (trava === null) return 'vivo';
  trava.liberar();
  return 'morto';
}

// ---------------------------------------------------------------------------
// Tomada, reentrada, renovacao, conversao e liberacao.
// ---------------------------------------------------------------------------

/** O que o pedido de conducao declara. */
export interface PedidoDeConducao {
  canal: CanalDeConducao;
  correlacao?: string | null;
  operacao: OperacaoDeConducao;
  fase?: Fase | null;
  promptSha256?: string | null;
  /** Identidade de despacho: prova a reentrada da sessao que ja conduz (D4). */
  identidade?: string | null;
  prazoMs: number;
  /** Consultar o runtime para provar fim de sessao (default: sim). */
  consultarRuntime?: boolean;
  /** Testes: a consulta do runtime, no lugar do controle nativo. */
  consultarSessao?: ConsultaDeSessao;
}

type BaseDoPedidoDoExecutor = Pick<PedidoDeConducao, 'canal' | 'correlacao' | 'identidade' | 'prazoMs'>;

/** A forma Fase conserva no lease a operação, a fase e a identidade do prompt despachado. */
export function pedidoDeConducaoDaFase(base: BaseDoPedidoDoExecutor & { fase: Fase; promptSha256: string }): PedidoDeConducao {
  return { ...base, operacao: 'phase.run', fase: base.fase, promptSha256: base.promptSha256 };
}

/** Operações sem fase usam a tomada estreita do executor, sem fingir fase ou prompt. */
export function pedidoDeConducaoDoExecutor(base: BaseDoPedidoDoExecutor): PedidoDeConducao {
  return { ...base, operacao: 'pedido.executar', fase: null, promptSha256: null };
}

/**
 * Resposta de uma consulta ao runtime sobre UMA sessao. `naConta`: a consulta foi feita na conta da sessao (a do perfil
 * dela); so assim a ausencia na lista prova que ela acabou.
 */
export type ConsultaDeSessao = (dono: Extract<DonoDaConducao, { tipo: 'sessao' }>, raiz: string, threadId: string) =>
  { ok: boolean; estado: string | null; detalhe: string; naConta?: boolean };

export interface ConducaoTomada {
  ok: true;
  reentrada: boolean;
  identidade: string;
  /** Renova o prazo quando o que falta nao cobre o proximo comando (D3). */
  renovar(prazoDoProximoMs: number, agoraMs?: number): void;
  /** A conducao passa a ser da sessao despachada (T7): o lease sobrevive ao processo. */
  converterEmSessao(dados: { sessionId: string; runtime: string; perfil: string | null; prazoMs: number }): void;
  liberar(): void;
  /**
   * RM-037 (rm037defeito, A-1 do CHECK 3): toda saida que nao virou sessao (sem vaga, sem baseline, falha de
   * contexto, de perfil ou do adapter, rate limit) devolve o lease que a tomada consumiu: a reserva do mesmo
   * canal ou a sessao `blocked` sucedida. Sem isso a reserva do dono sumia, e a sessao bloqueada, se
   * respondida, voltava a rodar sem lease. Sem lease consumido, e o mesmo que `liberar`.
   */
  devolver(): void;
  /**
   * RM-037 (R5-B1 do CHECK 5): a sucessao que a tomada fez ainda vale? A tomada retida para a baseline decide
   * a sucessao da sessao `blocked` e so despacha a sucessora minutos depois, com o lock HITL livre no meio: o
   * dono pode ter respondido a sessao antiga. Chamado sob o lock HITL, antes de tocar a worktree, pergunta ao
   * runtime de novo. Sem sessao sucedida, vale.
   */
  sucessaoAindaVale(): boolean;
}

export interface ConducaoOcupada {
  ok: false;
  /** Mesma fase e mesmo prompt de quem conduz: o pedido ja esta sendo atendido (T14). */
  idempotente: boolean;
  atual: ConducaoAtual | null;
}

export type TomadaDeConducao = ConducaoTomada | ConducaoOcupada;

interface EmCurso { identidade: string; profundidade: number; lease: Lease; trava: TravaDaConducao; convertida: boolean; substituido?: Lease;
  /** A consulta ao runtime do pedido que tomou (os testes injetam); sem ela, o controle nativo. */
  consultarSessao?: ConsultaDeSessao;
  /** O descritor ja foi fechado: fechar de novo poderia fechar outro arquivo que reusou o numero. */
  encerrada?: boolean }

/** Fecha a tomada uma vez so (RM-037, CHECK 4): liberar e devolver podem ser chamados mais de uma vez. */
function encerrar(k: string, estado: EmCurso): void {
  if (estado.encerrada) return;
  estado.encerrada = true;
  if (emCurso.get(k) === estado) emCurso.delete(k);
  try { estado.trava.liberar(); } catch { /* ja liberada */ }
}
/** Conducoes que ESTE processo segura, pela chave canonica: a reentrada no mesmo processo. */
const emCurso = new Map<string, EmCurso>();

function chave(raiz: string, threadId: string): string {
  return `${caminhoLease(raiz, nomeDaConducao(threadId))}`;
}

/**
 * RM-063 (fatia 3, achado c): a consulta do claude-bg na conta do perfil da sessao (`CLAUDE_CONFIG_DIR` dele). A conta do
 * processo nao lista a sessao de outro perfil, e a ausencia la nao prova nada; na conta dela, prova. `null` quando o
 * perfil nao esta mais no store desta maquina (vale a consulta de sempre).
 */
function consultaNaContaDoPerfil(dono: Extract<DonoDaConducao, { tipo: 'sessao' }>, raiz: string):
  { ok: boolean; estado: string | null; detalhe: string; naConta: true } | null {
  if (dono.runtime !== 'claude-bg' || !dono.perfil) return null;
  // Carregados na hora, como o controle nativo: a leitura da conducao nao puxa o adapter inteiro.
  const { lerPerfis, perfilDeDespacho } = require('./runtime-profiles') as typeof import('./runtime-profiles');
  const { ambienteDoPerfil, consultarSessoes } = require('./adapters/claude-bg') as typeof import('./adapters/claude-bg');
  let perfil: ReturnType<typeof perfilDeDespacho> | null = null;
  try {
    const p = lerPerfis(raiz).perfis.find((x) => x.id === dono.perfil && x.runtime === 'claude-bg');
    perfil = p ? perfilDeDespacho(p) : null;
  } catch { return null; }
  if (!perfil?.configDir) return null;
  const r = consultarSessoes(undefined, true, ambienteDoPerfil(perfil));
  if (!r.ok) return { ok: false, estado: null, detalhe: `o runtime nao respondeu a consulta na conta do perfil ${dono.perfil}`, naConta: true };
  const achada = r.sessoes.find((x) => x.sessionId === dono.sessionId);
  const estado = achada ? String(achada.state ?? achada.status ?? '') : null;
  return { ok: true, estado, detalhe: achada ? `estado ${estado} na conta do perfil ${dono.perfil}` : `sessao ausente da conta do perfil ${dono.perfil}`,
    naConta: true };
}

/** A consulta padrao: o controle nativo do runtime (claude-bg ou o controller do codex). */
const consultaNativa: ConsultaDeSessao = (dono, raiz, threadId) => {
  try {
    const naConta = consultaNaContaDoPerfil(dono, raiz);
    if (naConta) return naConta;
    // Carregado na hora: o modulo de sessoes puxa o HITL inteiro, que nao pertence a leitura.
    const { controleNativo } = require('./hitl-sessions') as typeof import('./hitl-sessions');
    const r = controleNativo(dono.runtime, raiz, threadId, dono.sessionId).consultar();
    if (!r.ok) return { ok: false, estado: null, detalhe: 'o runtime nao respondeu a consulta' };
    const achadas = r.sessoes.filter((s) => s.sessionId === dono.sessionId);
    return { ok: true, estado: achadas[0]?.estado ?? null, detalhe: achadas.length ? `estado ${achadas[0].estado}` : 'sessao ausente',
      naConta: !dono.perfil };
  } catch (e) { return { ok: false, estado: null, detalhe: (e as Error).message }; }
};

/**
 * RM-131 (R15): grava o fim da fase que a sessao dona ja terminou, com a prova dela, antes de perguntar ao runtime se ela
 * vive. Recebe os eventos ja lidos: sem prova, o ledger nao e lido de novo. O que falha aqui (ingestao ocupada, fonte
 * ilegivel) nao prova nada, e a reserva fica. Quem chama nao pode estar com `comLockDeSessao`, que nao e reentrante.
 */
function encerrarFaseDaReserva(raiz: string, threadId: string, sessionId: string, eventos: readonly EventoLedger[]): boolean {
  try {
    // Carregado na hora: a leitura da conducao nao puxa o observador.
    const { encerrarFaseProvada } = require('./session-watcher') as typeof import('./session-watcher');
    return encerrarFaseProvada(raiz, threadId, sessionId, { eventos });
  } catch { return false; }
}

/**
 * A sessao dona acabou? Nesta ordem: o fim no ledger (a prova da I-34, barata), a thread fechada, a fase terminada que
 * ainda nao tem resultado (RM-131, R15) e, se pedido, o runtime.
 * Sessao ausente so prova fim quando a consulta foi feita na conta dela (sem perfil, a do processo).
 * O estado visto no runtime volta junto: sessao `blocked` espera alguem e nao executa nada.
 */
function situacaoDaSessao(raiz: string, threadId: string, lease: Lease, pedido: Pick<PedidoDeConducao, 'consultarRuntime' | 'consultarSessao'>):
  { fim: { motivo: 'sessao-encerrada' | 'sessao-orfa'; prova: string; provaEm?: string } | null; estadoNoRuntime: string | null } {
  let estadoNoRuntime: string | null = null;
  const fim = provaDeFimDaSessao(raiz, threadId, lease, pedido, (estado) => { estadoNoRuntime = estado; });
  return { fim, estadoNoRuntime };
}

function provaDeFimDaSessao(raiz: string, threadId: string, lease: Lease, pedido: Pick<PedidoDeConducao, 'consultarRuntime' | 'consultarSessao'>,
  anotarEstado: (estado: string | null) => void = () => undefined):
  { motivo: 'sessao-encerrada' | 'sessao-orfa'; prova: string; provaEm?: string } | null {
  const dono = lease.conducao?.dono;
  if (!dono || dono.tipo !== 'sessao') return null;
  const ler = (): EventoLedger[] => { try { return lerLedger(dirThread(raiz, threadId)); } catch { return []; /* sem ledger, so o runtime prova */ } };
  const noLedger = (eventos: readonly EventoLedger[]): { motivo: 'sessao-encerrada'; prova: string; provaEm: string } | null => {
    const fim = fimDaSessao(eventos, lease);
    return fim ? { motivo: 'sessao-encerrada', prova: `ledger: ${fim.tipo}${fim.eventId ? ` ${String(fim.eventId)}` : ''}`, provaEm: fim.ts } : null;
  };
  const eventos = ler(), encerrada = noLedger(eventos);
  if (encerrada) return encerrada;
  try { if (lerThread(raiz, threadId).status === 'fechada') return { motivo: 'sessao-encerrada', prova: 'thread fechada' }; }
  catch { /* thread ilegivel nao prova nada */ }
  // Vale tambem sem `consultarRuntime`: o runtime so e consultado aqui quando o ledger ou a transcricao ja mostram o fim.
  if (encerrarFaseDaReserva(raiz, threadId, dono.sessionId, eventos)) {
    const gravada = noLedger(ler());
    if (gravada) return gravada;
  }
  if (pedido.consultarRuntime === false) return null;
  const r = (pedido.consultarSessao ?? consultaNativa)(dono, raiz, threadId);
  if (!r.ok) return null;
  anotarEstado(r.estado);
  if (r.estado && TERMINAIS.includes(r.estado)) return { motivo: 'sessao-orfa', prova: `runtime ${dono.runtime}: ${r.detalhe}` };
  // A ausencia so prova o fim quando a consulta foi feita na conta da sessao: sem perfil, a do processo; com perfil, a
  // dele (RM-063, fatia 3, achado c).
  if (r.estado === null && (!dono.perfil || r.naConta === true)) return { motivo: 'sessao-orfa', prova: `runtime ${dono.runtime}: ${r.detalhe}` };
  return null;
}

function dadosDoPedido(pedido: PedidoDeConducao, identidade: string, dono: DonoDaConducao): DadosDaConducao {
  return {
    contrato: 'ork.conducao/v1',
    canal: pedido.canal,
    correlacao: pedido.correlacao ?? null,
    operacao: pedido.operacao,
    fase: pedido.fase ?? null,
    promptSha256: pedido.promptSha256 ?? null,
    identidade,
    dono,
  };
}

function donoProcesso(): DonoDaConducao {
  const id = process.platform === 'linux' ? identidadeProcesso(process.pid) : null;
  return { tipo: 'processo', pid: process.pid, inicio: id?.inicio ?? '', bootId: id?.boot ?? '', maquina: nomeDaMaquina() };
}

/** Grava a liberacao com a prova e apaga o lease (quem chama segura a trava do kernel). */
function liberarComProva(raiz: string, threadId: string, lease: Lease, tipo: string, dados: Record<string, unknown>): void {
  try { fs.unlinkSync(caminhoLease(raiz, lease.nome)); } catch { /* ja saiu */ }
  const anterior = conducaoDoLease(lease);
  registrar(dirThread(raiz, threadId), threadId, tipo, {
    lease: lease.nome,
    anterior: anterior ? { canal: anterior.canal, sessao: anterior.sessao, fase: anterior.fase, desde: anterior.desde,
      operacao: anterior.operacao, dono: anterior.dono, promptSha256: anterior.promptSha256 } : null,
    ...dados,
  });
}

/** RM-113: uma parada pedida nunca vira candidata a retomada automática. */
export function sessaoParadaDeProposito(eventos: readonly EventoLedger[], sessionId: string, depoisDe = -1): boolean {
  return eventos.some((e, i) => i > depoisDe && (
    (e.tipo === 'sessao_morta' && e.sessionId === sessionId && e.origem === 'sessions.stop') ||
    ((e.tipo === TIPOS_DE_EVENTO.conducaoLiberada || e.tipo === TIPOS_DE_EVENTO.conducaoOrfaLiberada) &&
      e.motivo === 'parada-deliberada' &&
      ((e.anterior as { sessao?: unknown } | null | undefined)?.sessao === sessionId || e.sessionId === sessionId))
  ));
}

/**
 * Com a trava do kernel na mao: o lease que estiver ai ainda vale? Dono processo nao vale (a trava
 * estava livre, entao ele morreu). Dono sessao vale ate a prova de fim. Reserva vale no prazo, e para
 * o mesmo canal vira a conducao dele.
 */
function avaliarComTrava(raiz: string, threadId: string, pedido: PedidoDeConducao,
  opcoes: { usarReserva: boolean } = { usarReserva: true }, saida: { substituido?: Lease } = {}): ConducaoOcupada | null {
  const lease = lerLease(raiz, nomeDaConducao(threadId));
  if (!lease) return null;
  const atual = conducaoDoLease(lease);
  if (!atual) {
    liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoOrfaLiberada,
      { motivo: 'lease-invalido', prova: 'lease exec sem dados de conducao validos' });
    return null;
  }
  if (atual.dono.tipo === 'processo') {
    const d = atual.dono;
    // Sem kernel lock (fora do Linux), segurar a "trava" nao prova nada: vale a identidade do processo.
    if (!kernelDisponivel() && vidaDoProcesso(raiz, threadId, lease) !== 'morto') return { ok: false, idempotente: false, atual };
    liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoOrfaLiberada, {
      motivo: 'processo-morto',
      prova: kernelDisponivel()
        ? `trava do kernel livre: o processo ${d.pid} (boot ${d.bootId.slice(0, 8) || '?'}) nao a segura mais`
        : `processo ${d.pid} ausente`,
    });
    return null;
  }
  if (atual.dono.tipo === 'reserva') {
    if (expirado(lease)) {
      liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoLiberada,
        { motivo: 'reserva-vencida', prova: `reserva de ${atual.dono.por} venceu em ${formatarDataHoraRotulada(lease.expiraEm)}` });
      return null;
    }
    if (opcoes.usarReserva && atual.canal === pedido.canal) {
      saida.substituido = lease;
      liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoLiberada,
        { motivo: 'reserva-usada', prova: `pedido do mesmo canal ${pedido.canal} de quem assumiu` });
      return null;
    }
    return { ok: false, idempotente: false, atual };
  }
  const { fim, estadoNoRuntime } = situacaoDaSessao(raiz, threadId, lease, pedido);
  if (fim) {
    liberarComProva(raiz, threadId, lease, fim.motivo === 'sessao-encerrada'
      ? TIPOS_DE_EVENTO.conducaoLiberada : TIPOS_DE_EVENTO.conducaoOrfaLiberada, fim);
    return null;
  }
  const despacho = pedido.operacao === 'phase.run' || pedido.operacao === 'retry.run';
  const mesmaFase = atual.fase === (pedido.fase ?? null);
  const mesmoPedido = despacho && mesmaFase && !!pedido.promptSha256 && atual.promptSha256 === pedido.promptSha256;
  // A sucessora (fluxo de superacao das sessoes HITL): a sessao `blocked` espera alguem e nao executa;
  // o despacho seguinte da MESMA fase a sucede, e a superacao a encerra pelo controle do runtime.
  if (despacho && mesmaFase && !mesmoPedido && estadoNoRuntime === 'blocked') {
    saida.substituido = lease;
    liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoLiberada, {
      motivo: 'sessao-bloqueada-sucedida',
      prova: `runtime ${atual.dono.tipo === 'sessao' ? atual.dono.runtime : '?'}: estado blocked; o despacho seguinte da fase ${atual.fase} a sucede`,
    });
    return null;
  }
  return { ok: false, idempotente: mesmoPedido, atual };
}

/**
 * Toma a conducao da thread para esta operacao, ou diz quem a segura.
 *
 * Reentra quando este mesmo processo ja conduz, ou quando a identidade de despacho do pedido e a de
 * quem conduz (a sessao de CHECK que roda `ork verify` dentro da propria fase, R3). Sem reentrada, a
 * trava do kernel serializa a decisao e o lease registra quem conduz.
 */
export function tomarConducao(raiz: string, threadId: string, pedido: PedidoDeConducao): TomadaDeConducao {
  const k = chave(raiz, threadId);
  const propria = emCurso.get(k);
  if (propria && !propria.convertida) {
    propria.profundidade++;
    // R5-S2 do CHECK 5: a reentrada renova o lease de quem a segura (a baseline dentro da tomada retida).
    return reentrada(propria.identidade, () => { propria.profundidade--; },
      (prazo, agoraMs = Date.now()) => renovar(raiz, threadId, propria, prazo, agoraMs));
  }
  const existente = lerLease(raiz, nomeDaConducao(threadId));
  if (pedido.identidade && existente?.conducao?.identidade === pedido.identidade) {
    return reentrada(pedido.identidade, () => undefined);
  }
  let trava: TravaDaConducao | null = null;
  for (let tentativa = 0; tentativa < 3 && trava === null; tentativa++) {
    trava = tentarTrava(raiz, threadId);
    if (trava === null) dormir(150);
  }
  if (trava === null) {
    // Um processo vivo segura a trava: ou conduz, ou esta gravando o lease agora mesmo.
    let atual: ConducaoAtual | null = null;
    for (let i = 0; i < 5 && !atual; i++) {
      const lease = lerLease(raiz, nomeDaConducao(threadId));
      atual = lease ? conducaoDoLease(lease) : null;
      if (!atual) dormir(200);
    }
    return { ok: false, idempotente: false, atual };
  }
  try {
    const saida: { substituido?: Lease } = {};
    const ocupada = avaliarComTrava(raiz, threadId, pedido, undefined, saida);
    if (ocupada) { trava.liberar(); return ocupada; }
    const identidade = pedido.identidade ?? randomUUID();
    const lease: Lease = {
      nome: nomeDaConducao(threadId),
      thread: threadId,
      motivo: `${NOME_DA_OPERACAO[pedido.operacao]} pelo canal ${pedido.canal}`,
      pid: process.pid,
      adquiridoEm: agora(),
      expiraEm: new Date(Date.now() + pedido.prazoMs).toISOString(),
      conducao: dadosDoPedido(pedido, identidade, donoProcesso()),
    };
    regravarLease(raiz, lease);
    const estado: EmCurso = { identidade, profundidade: 0, lease, trava, convertida: false, ...(saida.substituido ? { substituido: saida.substituido } : {}),
      ...(pedido.consultarSessao ? { consultarSessao: pedido.consultarSessao } : {}) };
    emCurso.set(k, estado);
    return {
      ok: true,
      reentrada: false,
      identidade,
      renovar: (prazoDoProximoMs, agoraMs = Date.now()) => renovar(raiz, threadId, estado, prazoDoProximoMs, agoraMs),
      converterEmSessao: (dados) => converter(raiz, k, estado, dados),
      liberar: () => liberarPropria(raiz, k, estado),
      devolver: () => devolverPropria(raiz, threadId, k, estado),
      sucessaoAindaVale: () => sucessaoAindaVale(raiz, threadId, estado),
    };
  } catch (e) {
    try { trava.liberar(); } catch { /* ja liberada */ }
    throw e;
  }
}

function reentrada(identidade: string, sair: () => void,
  renovarExterno: (prazoDoProximoMs: number, agoraMs?: number) => void = () => undefined): ConducaoTomada {
  let saiu = false;
  return {
    ok: true, reentrada: true, identidade,
    renovar: renovarExterno,
    converterEmSessao: () => undefined,
    liberar: () => { if (!saiu) { saiu = true; sair(); } },
    devolver: () => { if (!saiu) { saiu = true; sair(); } },
    sucessaoAindaVale: () => true,
  };
}

/** Ver `ConducaoTomada.sucessaoAindaVale`. Sessao sucedida que voltou a trabalhar derruba a sucessao. */
function sucessaoAindaVale(raiz: string, threadId: string, estado: EmCurso): boolean {
  // S2 do CHECK 6: tomada ja encerrada nao converte mais em sessao; despachar com ela deixaria a sessao sem lease.
  if (estado.encerrada) return false;
  const dono = estado.substituido?.conducao?.dono;
  if (!dono || dono.tipo !== 'sessao' || estado.convertida) return true;
  const r = (estado.consultarSessao ?? consultaNativa)(dono, raiz, threadId);
  // Sem resposta do runtime nao ha prova de que ela segue parada: a sucessao nao vale.
  if (!r.ok) return false;
  // S1 do CHECK 6: a sessao que sumiu do runtime, sem perfil (ou da conta do perfil dela), acabou; a mesma prova de
  // `provaDeFimDaSessao`.
  if (r.estado === null) return !dono.perfil || r.naConta === true;
  return r.estado === 'blocked' || TERMINAIS.includes(r.estado);
}

function renovar(raiz: string, threadId: string, estado: EmCurso, prazoDoProximoMs: number, agoraMs: number): void {
  if (estado.convertida || estado.encerrada) return;
  const falta = Date.parse(estado.lease.expiraEm) - agoraMs;
  if (falta >= prazoDoProximoMs + MARGEM_DO_PRAZO_MS) return;
  const c = estado.lease.conducao!;
  const renovacoes = (c.renovacoes ?? 0) + 1;
  estado.lease = { ...estado.lease, expiraEm: new Date(agoraMs + prazoDoProximoMs + MARGEM_DO_PRAZO_MS).toISOString(),
    conducao: { ...c, renovacoes, renovadoEm: new Date(agoraMs).toISOString() } };
  regravarLease(raiz, estado.lease);
  registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.conducaoRenovada, {
    lease: estado.lease.nome, operacao: c.operacao, canal: c.canal, expiraEm: estado.lease.expiraEm, renovacoes,
    razao: 'o prazo que faltava nao cobria o proximo comando: renovado com a operacao viva',
  });
}

function converter(raiz: string, k: string, estado: EmCurso,
  dados: { sessionId: string; runtime: string; perfil: string | null; prazoMs: number }): void {
  if (estado.convertida || estado.encerrada) return;
  const c = estado.lease.conducao!;
  estado.lease = {
    ...estado.lease,
    expiraEm: new Date(Date.now() + dados.prazoMs).toISOString(),
    conducao: { ...c, dono: { tipo: 'sessao', sessionId: dados.sessionId, runtime: dados.runtime, perfil: dados.perfil,
      maquina: nomeDaMaquina() } },
  };
  regravarLease(raiz, estado.lease);
  estado.convertida = true;
  encerrar(k, estado);
}

function devolverPropria(raiz: string, threadId: string, k: string, estado: EmCurso): void {
  const anterior = estado.substituido;
  if (estado.convertida || estado.encerrada || estado.profundidade > 0 || !anterior) { liberarPropria(raiz, k, estado); return; }
  const atual = lerLease(raiz, estado.lease.nome);
  // So devolve por cima do proprio lease: outro dono que tenha chegado depois nunca e sobrescrito.
  if (atual?.conducao?.identidade === estado.identidade && atual.conducao.dono.tipo === 'processo') {
    regravarLease(raiz, anterior);
    const devolvida = conducaoDoLease(anterior);
    registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.conducaoDevolvida, {
      lease: anterior.nome,
      devolvida: devolvida ? { canal: devolvida.canal, sessao: devolvida.sessao, fase: devolvida.fase, desde: devolvida.desde,
        operacao: devolvida.operacao, dono: devolvida.dono } : null,
      razao: 'o pedido foi recusado antes de virar sessao: o lease que a tomada consumiu volta a quem o tinha',
    });
  }
  encerrar(k, estado);
}

function liberarPropria(raiz: string, k: string, estado: EmCurso): void {
  if (estado.convertida || estado.encerrada) return;
  if (estado.profundidade > 0) { estado.profundidade--; return; }
  const atual = lerLease(raiz, estado.lease.nome);
  if (atual?.conducao?.identidade === estado.identidade && atual.conducao.dono.tipo === 'processo') {
    try { fs.unlinkSync(caminhoLease(raiz, estado.lease.nome)); } catch { /* ja saiu */ }
  }
  encerrar(k, estado);
}

/**
 * Registra a conducao da sessao de um despacho que nao tomou o lease antes (chamada direta de
 * `concluirDespacho`). So grava quando nao ha conducao nenhuma: nunca escreve por cima de outra.
 */
export function registrarConducaoDaSessao(raiz: string, threadId: string, pedido: PedidoDeConducao,
  sessao: { sessionId: string; runtime: string; perfil: string | null }): boolean {
  const t = tomarConducao(raiz, threadId, { ...pedido, consultarRuntime: false });
  if (!t.ok) return false;
  if (t.reentrada) { t.liberar(); return false; }
  t.converterEmSessao({ ...sessao, prazoMs: pedido.prazoMs });
  return true;
}

// ---------------------------------------------------------------------------
// A resposta util ao segundo pedido (T12, D2).
// ---------------------------------------------------------------------------

export interface AcaoDaRecusa { acao: 'esperar' | 'acompanhar' | 'assumir'; comando: string; explicacao: string }

export interface RecusaDeConducao {
  contrato: 'ork.conducao-recusa/v1';
  motivo: 'conducao.em-andamento';
  thread: string;
  /** Quem conduz. Null so no instante em que outro processo ainda grava o lease. */
  conducao: (ConducaoAtual & { desdeLocal: string; linha: string }) | null;
  pedido: { canal: CanalDeConducao; operacao: OperacaoDeConducao; fase: Fase | null; promptSha256: string | null };
  acoes: AcaoDaRecusa[];
  texto: string;
}

/** O comando exato de repetir o pedido esperando a vez. */
export function comandoDeEsperar(threadId: string, pedido: Pick<PedidoDeConducao, 'operacao' | 'fase'>): string {
  switch (pedido.operacao) {
    case 'phase.run': return `ork phase run ${threadId} ${pedido.fase ?? '<FASE>'} --prompt "<o mesmo pedido>" --esperar 30`;
    case 'retry.run': return `ork retry run ${threadId} --esperar 30`;
    case 'baseline': return `ork verify ${threadId} --baseline --esperar 30`;
    case 'fix.open': return `ork fix open ${threadId} --esperar 30`;
    case 'fix.reverify': return `ork fix reverify ${threadId} --esperar 30`;
    case 'branch.atualizar': return `ork conducao atualizar ${threadId} --esperar 30`;
    default: return `ork verify ${threadId} --esperar 30`;
  }
}

/** Como acompanhar quem conduz: o status da conducao e, se for sessao, os logs dela. */
function comandoDeAcompanhar(threadId: string, atual: ConducaoAtual | null): string {
  const base = `ork conducao status ${threadId}`;
  return atual?.sessao ? `${base} && ork sessions logs ${atual.sessao.slice(0, 8)}` : base;
}

/**
 * A recusa, em estrutura e em texto. O dono pediu que ela explique sempre, para um humano, o que
 * aconteceu e o que fazer: o texto sai daqui e de lugar nenhum mais, e o JSON e a mesma estrutura.
 */
export function recusaDeConducao(threadId: string, atual: ConducaoAtual | null, pedido: PedidoDeConducao,
  opcoes: { agora?: string } = {}): RecusaDeConducao {
  const m = msg().conducao.recusa;
  const conducao = atual
    ? { ...atual, desdeLocal: formatarDataHoraRotulada(atual.desde, opcoes), linha: linhaDeConducao(atual, opcoes) }
    : null;
  const acoes: AcaoDaRecusa[] = [
    { acao: 'esperar', comando: comandoDeEsperar(threadId, pedido), explicacao: m.esperar },
    { acao: 'acompanhar', comando: comandoDeAcompanhar(threadId, atual), explicacao: m.acompanhar },
    { acao: 'assumir', comando: m.comandoAssumir(threadId),
      explicacao: m.assumir },
  ];
  const linhas = [
    m.titulo(threadId),
  ];
  if (conducao) {
    linhas.push(m.quem(conducao.canal, quemConduz(conducao), conducao.fase ?? '-', conducao.desdeLocal));
    if (conducao.promptSha256) linhas.push(m.prompt(conducao.promptSha256.slice(0, 12)));
  } else {
    linhas.push(m.entrando);
  }
  linhas.push(m.pedido(msg().thread.operacoes[pedido.operacao], pedido.fase ?? null, pedido.canal));
  linhas.push(m.opcoes);
  acoes.forEach((a, i) => { linhas.push(m.passo(i + 1, a.explicacao)); linhas.push(`     ${a.comando}`); });
  return {
    contrato: 'ork.conducao-recusa/v1',
    motivo: 'conducao.em-andamento',
    thread: threadId,
    conducao,
    pedido: { canal: pedido.canal, operacao: pedido.operacao, fase: pedido.fase ?? null, promptSha256: pedido.promptSha256 ?? null },
    acoes,
    texto: linhas.join('\n'),
  };
}

/**
 * O pedido repetido (T14): a mesma fase com o mesmo prompt de quem ja conduz. Nada foi despachado,
 * e o texto diz onde acompanhar a sessao que ja atende o pedido.
 */
export function textoDoPedidoRepetido(threadId: string, atual: ConducaoAtual, opcoes: { agora?: string } = {}): string {
  // RM-061 (F2a): texto de impressao (o despacho nao o grava), no locale do comando.
  const m = msg().phase;
  return [
    m.repetido(atual.fase ?? '-', threadId, (atual.promptSha256 ?? '').slice(0, 12), formatarDataHoraRotulada(atual.desde, opcoes)),
    `  ${linhaDeConducao(atual, opcoes)}`,
    m.acompanhar(comandoDeAcompanhar(threadId, atual)),
  ].join('\n');
}

/** A recusa tipada como erro, para quem nao tem um resultado estruturado onde devolve-la. */
export class ErroDeConducao extends Error {
  readonly recusa: RecusaDeConducao;
  constructor(recusa: RecusaDeConducao) {
    super(`conducao.em-andamento: ${recusa.texto}`);
    this.name = 'ErroDeConducao';
    this.recusa = recusa;
  }
}

/** Grava a recusa no ledger: o segundo pedido deixa rastro, que era o que faltava em 19/09. */
export function registrarRecusa(raiz: string, recusa: RecusaDeConducao): void {
  try {
    registrar(dirThread(raiz, recusa.thread), recusa.thread, TIPOS_DE_EVENTO.conducaoRecusada, {
      motivo: recusa.motivo,
      pedido: recusa.pedido,
      conducao: recusa.conducao ? { canal: recusa.conducao.canal, sessao: recusa.conducao.sessao, fase: recusa.conducao.fase,
        desde: recusa.conducao.desde, operacao: recusa.conducao.operacao, promptSha256: recusa.conducao.promptSha256 } : null,
    });
  } catch { /* a recusa ao pedido vale mesmo sem o registro */ }
}

/**
 * Roda a operacao de processo sob a conducao da thread (T4, T5). Sem a conducao, nada executa: a
 * recusa sai como `ErroDeConducao`. Com `esperarMs`, espera a vez por sondagem ate o prazo.
 */
export function comConducao<T>(raiz: string, threadId: string, pedido: PedidoDeConducao & { esperarMs?: number },
  executar: (conducao: ConducaoTomada) => T): T {
  const prazo = pedido.esperarMs && pedido.esperarMs > 0 ? Date.now() + pedido.esperarMs : null;
  for (;;) {
    const t = tomarConducao(raiz, threadId, pedido);
    if (t.ok) {
      try { return executar(t); }
      finally { t.liberar(); }
    }
    if (!prazo || Date.now() >= prazo) {
      const recusa = recusaDeConducao(threadId, t.atual, pedido);
      registrarRecusa(raiz, recusa);
      throw new ErroDeConducao(recusa);
    }
    dormir(Math.min(2000, prazo - Date.now()));
  }
}

/** Espera, sem tomar nada, ate nao haver conducao ou acabar o prazo. Devolve se liberou. */
export function esperarConducaoLivre(raiz: string, threadId: string, esperarMs: number): boolean {
  const prazo = Date.now() + esperarMs;
  for (;;) {
    if (!conducaoDaThread(raiz, threadId)) return true;
    if (Date.now() >= prazo) return false;
    dormir(Math.min(2000, prazo - Date.now()));
  }
}

// ---------------------------------------------------------------------------
// Recuperacao de orfa (T16) e handoff (T15).
// ---------------------------------------------------------------------------

/**
 * Libera a conducao que nao tem mais dono vivo, com a prova (D7). A liberacao em si nao conclui fase: so apaga o lease e
 * registra. RM-131 (R15): antes dela, a fase que a sessao terminou com prova ganha o `phase_result` pelo mesmo gravador do
 * observador (`encerrarFaseProvada`); sem a prova da fase, nenhum resultado e gravado.
 */
export function liberarSeOrfa(raiz: string, threadId: string,
  opcoes: Pick<PedidoDeConducao, 'consultarRuntime' | 'consultarSessao'> = {}): { liberada: boolean; detalhe: string } {
  const antes = lerLease(raiz, nomeDaConducao(threadId));
  if (!antes) return { liberada: false, detalhe: 'nenhuma conducao registrada' };
  const trava = tentarTrava(raiz, threadId);
  if (trava === null) return { liberada: false, detalhe: 'um processo vivo segura a conducao' };
  try {
    const ocupada = avaliarComTrava(raiz, threadId, { canal: 'cli', operacao: 'verify', prazoMs: 0, ...opcoes }, { usarReserva: false });
    return ocupada ? { liberada: false, detalhe: 'a conducao tem dono vivo' } : { liberada: true, detalhe: 'conducao sem dono liberada, com prova no ledger' };
  } finally { trava.liberar(); }
}

export interface ResultadoDoHandoff {
  ok: boolean;
  thread: string;
  anterior: ConducaoAtual | null;
  mecanismo: string;
  detalhe: string;
}

/** O estado da worktree no handoff: o que ficou alterado, para quem assume saber. */
function estadoDaWorktree(raiz: string, threadId: string): { head: string | null; alterados: string[] } {
  try {
    const t = lerThread(raiz, threadId);
    // RM-047 (P2): o git do handoff so roda na worktree registrada.
    const dir = diretorioDaThread(raiz, t);
    const head = exec('git', ['rev-parse', 'HEAD'], dir);
    const st = exec('git', ['status', '--porcelain'], dir);
    return { head: head.ok ? head.stdout.trim() : null, alterados: st.ok ? st.stdout.split('\n').filter(Boolean).slice(0, 40) : [] };
  } catch { return { head: null, alterados: [] }; }
}

/**
 * O controle que encerra a sessao: consultar e parar pelo mecanismo homologado do runtime (D8), na conta do perfil em
 * que ela foi despachada (RM-131, R16).
 */
export type ControleDoHandoff = (runtime: string, raiz: string, threadId: string, sessionId: string, perfil: string | null) => {
  consultar(): { ok: boolean; sessoes: { sessionId: string; estado: string }[] };
  parar(s: { sessionId: string; estado: string }): boolean;
};

const controleNativoDoHandoff: ControleDoHandoff = (runtime, raiz, threadId, sessionId, perfil) => {
  const { controleNativo } = require('./hitl-sessions') as typeof import('./hitl-sessions');
  const ctl = controleNativo(runtime, raiz, threadId, sessionId, perfil);
  return {
    consultar: () => ctl.consultar(),
    parar: (s) => ctl.parar(s as Parameters<typeof ctl.parar>[0]),
  };
};

/**
 * A fonte fixada pelo sensor contém a identidade capturada no spawn, não um PID descoberto.
 * Todos os watchers, o controller e o runtime precisam estar ausentes por identidade.
 * Quem chama segura a trava da condução; nenhum prazo ou heartbeat autoriza esta soltura.
 */
function morteLocalDoCodex(raiz: string, threadId: string, lease: Lease): Record<string, unknown> | null {
  const dono = lease.conducao?.dono;
  if (dono?.tipo !== 'sessao' || dono.runtime !== 'codex' || dono.maquina !== nomeDaMaquina()) return null;
  try {
    const t = lerThread(raiz, threadId), sessao = t.sessoes.at(-1);
    if (!sessao || sessao.sessionId !== dono.sessionId || sessao.runtime !== 'codex' || !sessao.despachadaEm ||
        sessao.fase !== lease.conducao?.fase || sessao.promptSha256 !== lease.conducao?.promptSha256) return null;
    const dir = dirThread(raiz, threadId), eventos = lerLedger(dir);
    if (fimDaSessao(eventos, lease)) return null;
    const mesmo = (e: EventoLedger) => e.sessionId === dono.sessionId && e.despachoEm === sessao.despachadaEm;
    const watchers = eventos.filter(e => e.tipo === 'session_watcher_started' && mesmo(e));
    if (!watchers.length || watchers.some(watcher => {
      const identidade = watcher.identidade as IdentidadeProcesso | undefined;
      return !identidade || watcher.pid !== identidade.pid || estadoProcesso(identidade) !== 'ausente';
    })) return null;
    const registro = eventos.filter(e => e.tipo === 'session_sensor_registered' && mesmo(e)).at(-1);
    const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === dono.sessionId).at(-1);
    if (!registro || typeof registro.controlador !== 'string' || typeof registro.cwd !== 'string' ||
        registro.logPath || registro.processoPath || registro.reciboPath || registro.nativo ||
        despacho?.controlador !== registro.controlador || despacho.cwd !== registro.cwd ||
        (sessao.controlador && sessao.controlador !== registro.controlador)) return null;
    const chave = createHash('sha256').update(dono.sessionId + '|' + sessao.despachadaEm).digest('hex');
    const fixacao = path.join(dir, 'sessoes', `watcher-source-${chave}.json`);
    // Recuperação não cria uma fonte nova nem depende do state.json mutável de um controller morto.
    if (!fs.existsSync(fixacao)) return null;
    const { registrarFonteController } = require('./adapters/codex-controller-sensor') as typeof import('./adapters/codex-controller-sensor');
    const fonte = registrarFonteController(registro.controlador, { dirSessoes: path.join(dir, 'sessoes'), fixacao,
      sessionId: dono.sessionId, cwd: registro.cwd, despachoEm: sessao.despachadaEm,
      vinculo: { thread: threadId, fase: sessao.fase, promptSha256: sessao.promptSha256 } });
    const controller = fonte.processoController;
    if (!controller || estadoProcesso({ pid: controller.pid, inicio: controller.inicio, boot: controller.bootId }) !== 'ausente') return null;
    const runtime = fonte.processoRuntime;
    if (!runtime || estadoProcesso({ pid: runtime.pid, inicio: runtime.inicio, boot: runtime.bootId }) !== 'ausente') return null;
    // O watcher pode ter gravado o terminal e saído durante a prova dos processos.
    if (fimDaSessao(lerLedger(dir), lease)) return null;
    return { sessionId: dono.sessionId, despachoEm: sessao.despachadaEm, fase: sessao.fase, runtime: 'codex',
      origem: 'conducao.assumir', motivo: 'watchers-controlador-e-runtime-ausentes',
      prova: { fonte: 'session_sensor_registered+controller-source-pin+/proc',
        registroEventId: registro.eventId,
        watchers: watchers.map(w => ({ eventId: w.eventId, identidade: w.identidade, estado: 'ausente' })),
        controlador: { pid: controller.pid, inicio: controller.inicio, boot: controller.bootId, uid: controller.uid },
        runtime: { pid: runtime.pid, inicio: runtime.inicio, boot: runtime.bootId, uid: runtime.uid },
        estadoControlador: 'ausente', estadoRuntime: 'ausente' } };
  } catch { return null; } // Fonte ilegível, divergente ou identidade desconhecida nunca prova morte.
}

/**
 * `ork conducao assumir` (T15): encerra a conducao atual pelo mecanismo suportado do runtime, toma
 * uma reserva curta para o canal de quem assumiu e registra quem, de qual canal e por que. Processo
 * local vivo nao e encerrado por sinal (D8): o handoff recusa e diz como esperar.
 */
export function assumirConducao(raiz: string, threadId: string,
  opcoes: { por: string; motivo: string; canal: CanalDeConducao; controle?: ControleDoHandoff; consultarSessao?: ConsultaDeSessao }): ResultadoDoHandoff {
  const por = opcoes.por.trim(), motivo = opcoes.motivo.trim();
  if (!por) throw new Error('conducao.assumir: informe --por <quem assume>');
  if (!motivo) throw new Error('conducao.assumir: informe --motivo; handoff sem razao registrada e o mesmo kill de antes, com outro nome');
  const dir = dirThread(raiz, threadId);
  lerThread(raiz, threadId);
  // A prova local vem antes de qualquer consulta ao runtime; ledger ainda libera sessões terminadas.
  liberarSeOrfa(raiz, threadId, { consultarRuntime: false });
  const trava = tentarTrava(raiz, threadId);
  if (trava === null) {
    const atual = conducaoDaThread(raiz, threadId);
    return { ok: false, thread: threadId, anterior: atual, mecanismo: 'nenhum',
      detalhe: `a conducao atual e um processo local vivo (${atual ? quemConduz(atual) : 'gravando o lease'}), que termina sozinho. ` +
        `O handoff nao envia sinal ao processo: espere com ${atual ? comandoDeEsperar(threadId, { operacao: atual.operacao, fase: atual.fase }) : '--esperar'}, ` +
        'ou encerre-o no canal de onde ele saiu.' };
  }
  try {
    const lease = lerLease(raiz, nomeDaConducao(threadId));
    const anterior = lease ? conducaoDoLease(lease) : null;
    let mecanismo = 'nenhum: nao havia conducao em andamento';
    let prova = 'lease exec ausente';
    let paradaDeliberada = false;
    if (lease && anterior?.dono.tipo === 'sessao') {
      const dono = anterior.dono;
      const morte = morteLocalDoCodex(raiz, threadId, lease);
      if (morte) {
        registrar(dir, threadId, 'sessao_morta', morte);
        mecanismo = 'recuperação local: watchers, controlador e runtime ausentes por identidade';
        prova = 'ledger: sessao_morta com identidades capturadas e ausência conferida no kernel';
      } else {
        const ctl = (opcoes.controle ?? controleNativoDoHandoff)(dono.runtime, raiz, threadId, dono.sessionId, dono.perfil);
        const antes = ctl.consultar();
        if (!antes.ok) {
          return { ok: false, thread: threadId, anterior, mecanismo: 'nenhum',
            detalhe: 'runtime.unavailable: nao consegui consultar a sessao no runtime; nada foi encerrado e a conducao segue com ela' };
        }
        const s = antes.sessoes.find((x) => x.sessionId === dono.sessionId);
        if (s && !TERMINAIS.includes(s.estado)) {
          if (!ctl.parar(s)) {
            return { ok: false, thread: threadId, anterior, mecanismo: `parar ${dono.runtime}`,
              detalhe: `runtime.unavailable: o runtime ${dono.runtime} nao confirmou o encerramento; a conducao segue com a sessao ${dono.sessionId.slice(0, 8)}` };
          }
          paradaDeliberada = true;
          const depois = ctl.consultar();
          const ainda = depois.ok ? depois.sessoes.find((x) => x.sessionId === dono.sessionId) : s;
          if (!depois.ok || (ainda && !TERMINAIS.includes(ainda.estado))) {
            return { ok: false, thread: threadId, anterior, mecanismo: `parar ${dono.runtime}`,
              detalhe: 'runtime.unavailable: a consulta depois do encerramento nao confirma a sessao parada; o lease foi mantido' };
          }
          mecanismo = `parar pelo runtime ${dono.runtime} (controle homologado)`;
          prova = `runtime: ${s.estado} -> ${ainda?.estado ?? 'ausente'}`;
        } else {
          mecanismo = 'nenhum: a sessao ja tinha terminado';
          prova = `runtime: ${s?.estado ?? 'sessao ausente'}`;
        }
      }
    } else if (lease && anterior?.dono.tipo === 'reserva') {
      mecanismo = `reserva de ${anterior.dono.por} substituida`;
      prova = `reserva do canal ${anterior.canal}`;
    }
    if (lease && paradaDeliberada) {
      liberarComProva(raiz, threadId, lease, TIPOS_DE_EVENTO.conducaoLiberada, {
        motivo: 'parada-deliberada', prova,
      });
    } else if (lease) { try { fs.unlinkSync(caminhoLease(raiz, lease.nome)); } catch { /* ja saiu */ } }
    const reserva: Lease = {
      nome: nomeDaConducao(threadId), thread: threadId, motivo: `reserva de ${por} ao assumir: ${motivo}`, pid: process.pid,
      adquiridoEm: agora(), expiraEm: new Date(Date.now() + PRAZO_DA_RESERVA_MS).toISOString(),
      conducao: { contrato: 'ork.conducao/v1', canal: opcoes.canal, correlacao: null, operacao: 'handoff', fase: null,
        promptSha256: null, identidade: randomUUID(), dono: { tipo: 'reserva', por, maquina: nomeDaMaquina() } },
    };
    regravarLease(raiz, reserva);
    registrar(dir, threadId, TIPOS_DE_EVENTO.conducaoAssumida, {
      por, canal: opcoes.canal, motivo, mecanismo, prova,
      anterior: anterior ? { canal: anterior.canal, sessao: anterior.sessao, fase: anterior.fase, desde: anterior.desde,
        operacao: anterior.operacao, promptSha256: anterior.promptSha256 } : null,
      reservaAte: reserva.expiraEm,
      worktree: estadoDaWorktree(raiz, threadId),
    });
    return { ok: true, thread: threadId, anterior, mecanismo,
      detalhe: msg().conducao.cli.detalheAssumida(por, opcoes.canal, formatarDataHoraRotulada(reserva.expiraEm)) };
  } finally { trava.liberar(); }
}

/** Texto de `ork conducao status`. */
export function textoDoStatusDaConducao(threadId: string, atual: ConducaoAtual | null): string {
  const m = msg().conducao.status;
  if (!atual) return m.livre(threadId);
  const linhas = [m.titulo(threadId, linhaDeConducao(atual))];
  if (atual.promptSha256) linhas.push(m.prompt(atual.promptSha256.slice(0, 12)));
  linhas.push(m.prazo(formatarDataHoraRotulada(atual.expiraEm)));
  if (atual.sessao) linhas.push(m.acompanhar(atual.sessao.slice(0, 8)));
  linhas.push(m.assumir(threadId));
  return linhas.join('\n');
}
