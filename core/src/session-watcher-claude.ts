/**
 * I-34: conclusão de sessões claude-bg. O turno termina pelo Stop ingerido dos hooks do plugin,
 * correlacionado ao despacho; o `done` do `claude agents --json --all` é a leitura que o Claude
 * Code faz do texto final do agente (D12), então é condição necessária e nunca suficiente: a
 * fase só conclui com prova gravada pelo próprio `ork` no intervalo do despacho. Silêncio, Stop
 * isolado e encerramento externo não provam conclusão; lacuna vira motivo tipado já existente.
 * O lock, a pasta de sensores e o processo destacado continuam no `session-watcher`; este
 * módulo não o importa, para não criar ciclo.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ambienteDoPerfil, consultarAgentesNativos, ConsultaAgentesNativos, logsDaSessao, parseFalhaDeConta, RegistroAgenteClaude } from './adapters/claude-bg';
import { mensagemFinalPedeHumano } from './adapters/codex-events';
import { TurnoDaTranscricao, turnoDaTranscricao } from './fim-de-turno-claude';
import { ManifestoCarregado } from './manifest';
import { marcarContaDaFalha, prazoDaCotaVista } from './ratelimit';
import { diretorioEfetivo, PerfilDeDespacho, perfilDoRegistro } from './runtime-profiles';
import { estadoProcesso, gravarAtomico, identidadeProcesso, IdentidadeProcesso } from './adapters/codex-runner';
import { comLockDeSessao, SessaoDespachada } from './session-events';
import { lerLedger, registrarSeExiste, threadPresente, TIPOS_DE_EVENTO } from './ledger';
import { dirThread, pausaNaThread } from './thread';
import { EventoLedger, MotivoGate, SinalDeFalhaDeConta, Thread } from './types';
import { exec } from './util';
import { cwdLocalOuNulo, diretorioDaThread, exigirCwdLocal } from './procedencia';
import { redigirSegredos } from './hitl';
import { reconciliarContaEsgotada } from './conta-esgotada';
import {commitConferido,EvidenciaDeTrabalhoDaSessao,evidenciaDeTrabalhoDaSessao,eventosDoIntervalo,
  fimDoIntervalo,headDaWorktree,SHA_COMMIT} from './phase-result-evidence';

export {commitConferido,eventosDoIntervalo,fimDoIntervalo,headDaWorktree} from './phase-result-evidence';

/** Uma consulta nativa custa cerca de 0,3 s; cinco segundos mantém o custo abaixo de 10%. */
export const INTERVALO_WATCH_CLAUDE_MS = 5000;
/**
 * RM-037 (defeitos de 19 e 20/10/2026, defeito 4): quanto a sessão fica ociosa no prompt (`working` com `status: idle`)
 * depois do Stop correlacionado até o observador tomar o turno por encerrado. O Claude Code mantém `working` a sessão cuja
 * resposta final ele lê como "ainda há passo" e só a encerra (`done`) depois de 60 min ociosa (`bg retire <id>:
 * idle-prompt, idle 60m` no log do daemon, medido em 20/10/2026), e nesse tempo a sessão segurava a condução. O `status`
 * ocioso não basta (CHECK 3 da ork-rm037defeit2, medido no Claude Code 2.1.304): com só um despertar agendado a sessão
 * aparece `idle` e volta a escrever quando ele dispara. Só conta a ociosidade depois do Stop que disse zero tarefa em
 * segundo plano e zero despertar (`trabalhoPendenteDoStop`).
 */
export const OCIOSA_DEPOIS_DO_STOP_MS = 5 * 60 * 1000;
const LIMITE_EVIDENCIA_BYTES = 4096;
/** D15 (5): teto dos textos nativos (`state`, `status`, `id`, `kind`) e do erro do diagnóstico. */
const LIMITE_TEXTO_NATIVO = 64;
const LIMITE_ERRO_DIAGNOSTICO = 512;
const LIMITE_PLANO_BYTES = 1024 * 1024;
const ARQUIVO_PLANO = 'docs/plan.md';
/** D12: artefato de cada fase que entrega documento; sem ele o PLAN mantém `artifact.missing` (D2). */
export const ARTEFATO_DA_FASE: Readonly<Partial<Record<string, string>>> =
  { GOAL: 'docs/goal.md', PLAN: ARQUIVO_PLANO, CHECK: 'docs/check.md' };
/** Motivo de encerramento quando a thread some do disco durante a observação (achado 1). */
export const THREAD_REMOVIDA = 'thread removida do disco; observação encerrada sem recriar a pasta';

/** Variante nativa do `session_sensor_registered`: nenhuma fonte em arquivo, só o cwd do despacho. */
export interface FonteClaude {
  nativo: 'claude-agents';
  cwd: string;
  /** GOAL, PLAN e CHECK: sha do artefato da fase no instante do registro (D12). */
  artefato?: { arquivo: string; sha256: string | null };
  /** GO: HEAD da worktree no instante do registro (D16); `null` quando o cwd não tem git legível. */
  head?: string | null;
  origem?: string;
}

export interface CursorClaude {
  schema: 'ork.session-cursor-claude/v1'; sessionId: string; despachoEm: string;
  ausenteDesde?: number; doneDesde?: number; mortoDesde?: number; desconhecidoDesde?: number; consultaFalhaDesde?: number;
  /** RM-037 (defeitosdeco D-1): primeira leitura de `blocked` vivo depois do Stop correlacionado. */
  bloqueadoDesde?: number;
  /** RM-037 (defeito 4 de 19 e 20/10/2026): primeira leitura de `working`/`idle` vivo depois do Stop correlacionado. */
  ociosaDesde?: number;
  /** RM-037 (fatia 5): tamanho da transcricao na ultima leitura da cota ao vivo; sem mudanca, nada a reler. */
  transcricaoBytes?: number;
  pid?: number; identidade?: IdentidadeProcesso | null;
}

export type ClassificacaoClaude =
  /** `inconclusivo`: passou o limite sem prova para concluir nem para bloquear; o observador encerra sem gate. */
  | { terminal: false; espera: string; stop: EventoLedger | null; inconclusivo?: boolean }
  | { terminal: true; classificacao: 'fase_concluida' | 'gate_blocked'; motivo: MotivoGate | null;
      fonte: string; conclusaoNativa: boolean; stop: EventoLedger | null;
      /** RM-075: resultado da leitura autenticada da mensagem final. */
      perguntaReal?: boolean;
      /** A decisão veio do Stop correlacionado: reconferida sob o lock antes de gravar. */
      dependeDoStop?: boolean;
      /** RM-131: a decisão veio do fim de turno da transcrição, neste instante (`null`: `done` sem transcrição legível). */
      fimDoTurnoEm?: string | null;
      /** D18: por que o turno encerrado não virou conclusão (falta de prova, ou `failed` depois do Stop). */
      diagnostico?: string };
type TerminalClaude = Extract<ClassificacaoClaude, { terminal: true }>;

export function aplicarGuardaDeTrabalhoClaude(c:TerminalClaude,trabalho:EvidenciaDeTrabalhoDaSessao):TerminalClaude {
  return c.classificacao==='fase_concluida' && !trabalho.trabalho
    ? {...c,classificacao:'gate_blocked',motivo:'phase.no-work-evidence',
      fonte:'terminal nativo sem trabalho proprio vinculado ao despacho'} : c;
}

export interface EntradaClassificacao {
  sessao: Pick<SessaoDespachada, 'sessionId' | 'fase' | 'despachadaEm'>;
  eventos: readonly EventoLedger[];
  consulta: ConsultaAgentesNativos;
  registro: RegistroAgenteClaude | null;
  cursor: CursorClaude;
  agoraMs: number;
  /** Prazo de estabilidade para ausência, `done` sem Stop e estado desconhecido. */
  limiteMs: number;
  pausaAoFim: boolean;
  /** D12: prova do lado do `ork`, avaliada só quando os sinais nativos já dizem que o turno terminou. */
  prova: () => ProvaOrk;
  /** Prova de vida do processo nativo; `ausente` só com evidência de morte. */
  processo: (pid: number | undefined, cursor: CursorClaude) => 'vivo' | 'ausente';
  /** A tela final só é lida quando os demais sinais já tornam o turno candidato a terminal. */
  perguntaReal?: () => boolean;
  /** RM-131 (R9): o turno na transcrição da sessão; `null` quando ela não é legível. */
  turno?: () => TurnoDaTranscricao | null;
}

const SHA256 = /^[a-f0-9]{64}$/;

/**
 * D15 (5): texto vindo do `claude agents` ou derivado dele entra no ledger sem caracteres de
 * controle e com teto em caracteres, sem partir par substituto. Não string ou vazio vira `null`.
 * A classificação continua comparando o valor exato; isto vale só para o que é gravado.
 */
export function normalizarNativo(v: unknown, limite = LIMITE_TEXTO_NATIVO): string | null {
  if (typeof v !== 'string') return null;
  const limpo = Array.from(v.replace(/\p{Cc}/gu, '').trim()).slice(0, limite).join('');
  return limpo === '' ? null : limpo;
}

/** D12: prova do lado do `ork` no intervalo do despacho. `done` nativo é necessário, nunca suficiente. */
export interface ProvaOrk {
  ok: boolean;
  /** Diagnóstico curto: o que provou ou o que faltou. */
  fonte: string;
  /** RM-075: falta de prova é artefato ausente, nunca pergunta humana inventada. */
  motivo?: 'artifact.missing';
  veredito?: string | null;
  verify?: { eventId: string; commit: string; ts: string } | null;
  /** GO (D16): SHAs conferidos no git da worktree; `recusados`, os registrados que não conferiram. */
  commits?: string[];
  recusados?: string[];
  worktreeLimpa?: boolean;
  /** RM-075: resultado tipado para GO que não alterou HEAD nem árvore. */
  resultado?: 'go.sem-mudanca';
  evento?: { tipo: string; eventId: string; ts: string };
}

/** Prefixo do `tool_use_id` da ferramenta chamada por mod. O id das chamadas do modelo não começa assim. */
const PREFIXO_DA_CHAMADA_DE_MOD = 'toolu_plugin_';

/**
 * Sinal do runtime que chega sem o agente trabalhar: a notificação de ociosidade e, na RM-131, a ferramenta chamada
 * por um mod, que o hook grava como heartbeat mesmo com o turno encerrado. Só o prefixo do mod entra na regra:
 * heartbeat sem id ou com id desconhecido continua sendo atividade.
 */
export function sinalSemTurno(e: EventoLedger): boolean {
  if (e.tipo !== 'runtime_event') return false;
  if (e.sensor === 'notification') return e.notificationType === 'idle_prompt';
  return e.sensor === 'heartbeat' && typeof e.toolUseId === 'string' && e.toolUseId.startsWith(PREFIXO_DA_CHAMADA_DE_MOD);
}

/**
 * Atividade que supera um Stop. O sinal sem turno (`sinalSemTurno`) não é atividade, e o SubagentStop
 * também não: ele marca o fim de um subagente (medido na sessão b8fa6f86 da i32, 2 s depois do
 * Stop). Se o agente principal retomar, vêm heartbeats e o estado nativo deixa de ser `done`.
 */
export function atividade(e: EventoLedger): boolean {
  if (e.tipo === 'runtime_event') return !sinalSemTurno(e);
  return ['commit', 'sessao_bloqueada', 'runtime_stop'].includes(e.tipo);
}

/** Último Stop do despacho, emitido pelos hooks, sem atividade posterior. */
export function stopCorrelacionado(eventos: readonly EventoLedger[],
    sessao: Pick<SessaoDespachada, 'sessionId' | 'fase' | 'despachadaEm'>): EventoLedger | null {
  const inicio = Date.parse(sessao.despachadaEm);
  if (!Number.isFinite(inicio)) return null;
  const correlacionados = eventos.filter(e => e.sessionId === sessao.sessionId && e.despachoEm === sessao.despachadaEm &&
    e.fase === sessao.fase && e.runtime === 'claude-bg' && Number.isFinite(Date.parse(e.ts)) && Date.parse(e.ts) >= inicio);
  let ultimo = -1;
  correlacionados.forEach((e, i) => {
    if (e.tipo === 'runtime_stop' && e.sensor === 'stop' && e.fonte === 'ork sessions event' &&
        typeof e.sensorEventId === 'string' && SHA256.test(e.sensorEventId)) ultimo = i;
  });
  if (ultimo < 0 || correlacionados.slice(ultimo + 1).some(atividade)) return null;
  return correlacionados[ultimo];
}

/**
 * RM-037 (CHECK 3 da ork-rm037defeit2): o trabalho que o Stop disse que ainda vai acordar a sessão, ou `null` quando ele
 * gravou as duas contagens (`backgroundTasks` e `sessionCrons`, da entrada do hook) e as duas são zero. No Claude Code
 * 2.1.304 o `status` fica `shell` com Bash em segundo plano e `idle` com despertar agendado (`CronCreate`,
 * `ScheduleWakeup`, `/loop`) ou tarefa MCP. O Stop sem as contagens (hook ou runtime de antes) não prova que nada vai
 * voltar: a sessão segue esperando, como antes desta regra, o `done` do runtime.
 */
export function trabalhoPendenteDoStop(stop: EventoLedger): string | null {
  const { backgroundTasks: tarefas, sessionCrons: despertares } = stop;
  if (tarefas === 0 && despertares === 0) return null;
  if (typeof tarefas !== 'number' || typeof despertares !== 'number') {
    return 'o Stop não disse se há tarefa em segundo plano ou despertar agendado (sem background_tasks e session_crons)';
  }
  return `o Stop registrou ${tarefas} tarefa(s) em segundo plano e ${despertares} despertar(es) agendado(s)`;
}

/**
 * O último entre bloqueio, destravamento e Stop da sessão, depois do despacho, é bloqueio?
 * O Stop resolve o bloqueio anterior: o turno só termina depois que o prompt de permissão
 * foi respondido (aprovado ou negado), e o estado nativo `done` confirma que não há espera.
 */
export function bloqueioPendente(eventos: readonly EventoLedger[],
    sessao: Pick<SessaoDespachada, 'sessionId' | 'despachadaEm'>): boolean {
  const inicio = Date.parse(sessao.despachadaEm);
  const ultimo = eventos.filter(e => e.sessionId === sessao.sessionId &&
    ['sessao_bloqueada', 'sessao_destravada', 'runtime_stop'].includes(e.tipo) && !(Date.parse(e.ts) < inicio)).at(-1);
  return ultimo?.tipo === 'sessao_bloqueada';
}

/** RM-131 (R10 e R11): o fim de turno provado, com o Stop que o prova ou, sem ele, o instante lido na transcrição. */
export type FimDeTurnoClaude = { provado: true; em: string; stop: EventoLedger | null } | { provado: false; falta: string };

/**
 * RM-131 (R10 e R11): o turno terminou? O Stop limpo prova sozinho, sem exigir a transcrição, a não ser que ela mostre
 * conversa depois dele: aí esse Stop é de um turno anterior. Sem Stop que valha, só a transcrição prova, sem pendência
 * e sem atividade posterior no ledger.
 */
export function fimDeTurnoProvado(eventos: readonly EventoLedger[],
    sessao: Pick<SessaoDespachada, 'sessionId' | 'fase' | 'despachadaEm'>, turno: () => TurnoDaTranscricao | null): FimDeTurnoClaude {
  const falta = (texto: string): FimDeTurnoClaude => ({ provado: false, falta: texto });
  if (bloqueioPendente(eventos, sessao)) return falta('pedido de permissão sem resposta');
  const t = turno(), stop = stopCorrelacionado(eventos, sessao);
  if (stop && !(t?.conversaEm && Date.parse(t.conversaEm) > Date.parse(stop.ts))) {
    const pendente = trabalhoPendenteDoStop(stop);
    return pendente === null ? { provado: true, em: stop.ts, stop } : falta(pendente);
  }
  if (!t) return falta('sem Stop correlacionado e sem transcrição legível');
  if (t.encerradoEm === null) return falta('turno aberto na transcrição');
  if (t.pendencia !== null) return falta(`${t.pendencia} na transcrição`);
  const fim = Date.parse(t.encerradoEm);
  if (eventos.some((e) => e.sessionId === sessao.sessionId && atividade(e) && Date.parse(e.ts) > fim))
    return falta('atividade no ledger depois do fim do turno');
  return { provado: true, em: t.encerradoEm, stop: null };
}

/** A versão da transcrição em que a tela trouxe uma pergunta, por sessão. */
const telasComPergunta = new Map<string, string>();

/**
 * RM-131 (R10): a tela tem pergunta ao humano? Com pergunta nela, a tela só volta a ser lida quando a transcrição muda:
 * a resposta do humano entra na transcrição antes de o turno seguir.
 */
export function telaPergunta(sessionId: string, turno: TurnoDaTranscricao | null, ler: () => boolean): boolean {
  if (turno && telasComPergunta.get(sessionId) === turno.versao) return true;
  const pergunta = ler();
  if (pergunta && turno) telasComPergunta.set(sessionId, turno.versao); else telasComPergunta.delete(sessionId);
  return pergunta;
}

/**
 * D2: tabela de classificação. Pura sobre as entradas, exceto o cursor, que carrega os
 * instantes de primeira observação entre chamadas. Sem cursor persistido (leitura única do
 * MCP), os prazos nunca vencem e só as classificações imediatas aparecem.
 */
export function classificarSessaoClaude(e: EntradaClassificacao): ClassificacaoClaude {
  const { cursor, agoraMs: agora } = e;
  const stop = stopCorrelacionado(e.eventos, e.sessao);
  const espera = (motivo: string): ClassificacaoClaude => ({ terminal: false, espera: motivo, stop });
  const bloqueio = (fonte: string, motivo: MotivoGate = 'runtime.unavailable', conclusaoNativa = false): TerminalClaude =>
    ({ terminal: true, classificacao: 'gate_blocked', motivo, fonte, conclusaoNativa, stop });
  // D12: o `done` classifica o texto final do agente; a fase só conclui com a prova do `ork`.
  const concluir = (sinal: string, conclusaoNativa: boolean): ClassificacaoClaude => {
    // RM-075: indisponibilidade da tela não fabrica espera humana. Só uma pergunta
    // efetivamente lida pode produzir human.pending.
    const perguntaReal = e.perguntaReal?.() ?? false;
    if (perguntaReal) return { ...bloqueio(`${sinal}; a mensagem final pergunta ao humano`, 'human.pending', conclusaoNativa),
      perguntaReal, dependeDoStop: true, diagnostico: 'a mensagem final pede uma resposta humana' };
    const prova = e.prova();
    const c: TerminalClaude = !prova.ok
      ? { ...bloqueio(`${sinal}; sem prova do ork: ${prova.fonte}`, prova.motivo ?? 'human.pending', conclusaoNativa),
          diagnostico: `sem prova do ork: ${prova.fonte}` }
      : e.pausaAoFim ? bloqueio(`${sinal}; ${prova.fonte}; pausa prevista ao fim do bloco`, 'human.pending', conclusaoNativa)
      : { terminal: true, classificacao: 'fase_concluida', motivo: null, fonte: `${sinal}; ${prova.fonte}`, conclusaoNativa, stop };
    return { ...c, perguntaReal, dependeDoStop: true };
  };
  const turno = e.turno ?? (() => null);
  /**
   * RM-131 (R10): conclui sem depender do Stop, nesta ordem: fim do turno, prova da fase e tela. O que faltar devolve
   * `null`, e vale a regra do estado: este caminho nunca cria gate por falta de prova nem por pergunta.
   */
  const concluirProvado = (sinal: string, fim: FimDeTurnoClaude): TerminalClaude | null => {
    if (!fim.provado) return null;
    const prova = e.prova();
    if (!prova.ok || telaPergunta(e.sessao.sessionId, turno(), () => e.perguntaReal?.() ?? false)) return null;
    const fonte = `${sinal}; ${prova.fonte}`, conclusaoNativa = e.registro?.state === 'done';
    const c: TerminalClaude = e.pausaAoFim ? bloqueio(`${fonte}; pausa prevista ao fim do bloco`, 'human.pending', conclusaoNativa)
      : { terminal: true, classificacao: 'fase_concluida', motivo: null, fonte, conclusaoNativa, stop };
    return { ...c, stop: fim.stop, perguntaReal: false,
      ...(fim.stop ? { dependeDoStop: true } : { fimDoTurnoEm: turno()?.encerradoEm ?? null }) };
  };
  const fimDoTurno = (): FimDeTurnoClaude => fimDeTurnoProvado(e.eventos, e.sessao, turno);
  const venceu = (desde: number) => agora - desde >= e.limiteMs;
  // Sem prova para concluir nem para bloquear: `runtime.unavailable` reexecutaria o mesmo prompt
  // sobre uma fase que pode ter terminado. O observador encerra sem gate e o radar de liveness
  // decide com o humano (`done` não é terminal de retry automático).
  const inconclusivo = (motivo: string, desde: number): ClassificacaoClaude => venceu(desde)
    ? { terminal: false, espera: `${motivo} além do limite de estabilidade; conclusão não inferida`, stop, inconclusivo: true }
    : espera(motivo);
  if (!e.consulta.ok) {
    cursor.consultaFalhaDesde ??= agora;
    return inconclusivo(`consulta nativa indisponível: ${e.consulta.detalhe}`, cursor.consultaFalhaDesde);
  }
  delete cursor.consultaFalhaDesde;
  const r = e.registro;
  if (!r) {
    cursor.ausenteDesde ??= agora;
    if (!venceu(cursor.ausenteDesde)) return espera('sessão ausente da consulta nativa');
    return concluirProvado('turno encerrado e sessão ausente do claude agents além do limite de estabilidade', fimDoTurno()) ??
      bloqueio('sessão ausente do claude agents além do limite de estabilidade');
  }
  delete cursor.ausenteDesde;
  // Sinônimos que o `ork_observe` já tratava como trabalho.
  const estado = r.state === 'running' || r.state === 'busy' ? 'working' : r.state;
  if (estado !== 'done') delete cursor.doneDesde;
  if (estado !== 'working' && estado !== 'blocked') delete cursor.mortoDesde;
  if (estado !== 'blocked') delete cursor.bloqueadoDesde;
  if (estado !== 'working') delete cursor.ociosaDesde;
  if (['done', 'failed', 'stopped', 'working', 'blocked'].includes(estado ?? '')) delete cursor.desconhecidoDesde;
  switch (estado) {
    case 'done': {
      const pendente = bloqueioPendente(e.eventos, e.sessao);
      if (stop && !pendente) return concluir('terminal nativo done com Stop correlacionado', true);
      const falta = stop ? 'terminal nativo done com sessao_bloqueada pendente' : 'terminal nativo done sem Stop correlacionado';
      cursor.doneDesde ??= agora;
      // RM-131: o `done` já é o fim do turno pelo runtime. A transcrição ilegível não o desmente; a que mostra turno aberto,
      // pendência ou atividade posterior, sim.
      if (!pendente && venceu(cursor.doneDesde)) {
        const fim: FimDeTurnoClaude = turno() ? fimDoTurno() : { provado: true, em: new Date(cursor.doneDesde).toISOString(), stop: null };
        const c = concluirProvado('terminal nativo done sem Stop correlacionado, além do limite de estabilidade', fim);
        if (c) return c;
      }
      return inconclusivo(falta, cursor.doneDesde);
    }
    // D17: depois de um Stop correlacionado, nem `failed` nem `stopped` reexecutam a fase, que pode
    // ter terminado sobre a worktree já alterada. `stopped` segue a prova, como o processo morto
    // (D13); `failed` não conclui nem reexecuta: o humano decide. Sem Stop, falha de execução.
    case 'failed':
      if (stop) return { ...bloqueio('terminal nativo failed depois de Stop correlacionado; a sessão falhou depois de ' +
        'encerrar o turno e o humano decide', 'human.pending'), dependeDoStop: true,
        diagnostico: 'a sessão falhou (failed) depois de encerrar o turno; conclusão não provada' };
      return bloqueio('terminal nativo failed sem Stop correlacionado');
    case 'stopped':
      if (stop) return concluir('Stop correlacionado e sessão encerrada externamente (stopped) sem done', false);
      return concluirProvado('fim de turno na transcrição e sessão encerrada externamente (stopped) sem done', fimDoTurno()) ??
        bloqueio('sessão encerrada externamente (stopped) sem terminal done nem Stop correlacionado');
    case 'working':
    case 'blocked': {
      if (e.processo(r.pid, cursor) === 'ausente') {
        cursor.mortoDesde ??= agora;
        if (agora - cursor.mortoDesde < INTERVALO_WATCH_CLAUDE_MS) return espera('processo sem prova de vida; aguardando a segunda observação');
        // D13: turno encerrado pelo Stop e processo morto não é falha de infraestrutura. Reexecutar
        // redespacharia uma fase que pode ter terminado sobre a worktree já alterada: vale a prova (D12).
        if (stop) return concluir(`Stop correlacionado e processo encerrado sem done (estado ${estado})`, false);
        return concluirProvado(`fim de turno na transcrição e processo encerrado sem done (estado ${estado})`, fimDoTurno()) ??
          bloqueio(`processo da sessão morreu sem terminal nativo nem Stop correlacionado (estado ${estado})`);
      }
      delete cursor.mortoDesde;
      // D-1: a segunda leitura, com pelo menos um intervalo do observador, separa o `blocked` estável
      // de um instante de transição logo depois do Stop. `status` ocupado ainda é trabalho.
      const ocupado = ['busy', 'running', 'working'].includes(r.status ?? '');
      if (estado === 'blocked' && stop && !bloqueioPendente(e.eventos, e.sessao) && !ocupado) {
        cursor.bloqueadoDesde ??= agora;
        if (agora - cursor.bloqueadoDesde < INTERVALO_WATCH_CLAUDE_MS)
          return espera('turno encerrado pelo Stop com a sessão à espera humana (blocked); aguardando a segunda observação');
        return concluir('Stop correlacionado e sessão blocked sem pergunta de permissão pendente', false);
      }
      delete cursor.bloqueadoDesde;
      // RM-037 (defeito 4 de 19 e 20/10/2026): turno encerrado pelo Stop e a sessão ociosa no prompt (`status: idle`). O
      // runtime só a encerra depois de 60 min; passado `OCIOSA_DEPOIS_DO_STOP_MS` sem atividade, vale a prova do `ork`, como
      // no `done`, mas só depois do Stop que disse zero tarefa em segundo plano e zero despertar agendado (CHECK 3): o
      // despertar deixa a sessão `idle` até disparar. O prazo conta da primeira leitura ociosa e nunca de antes do Stop: a
      // sessão que voltou e parou de novo recomeça a contagem.
      if (estado === 'working' && r.status === 'idle' && stop && !bloqueioPendente(e.eventos, e.sessao)) {
        const pendente = trabalhoPendenteDoStop(stop);
        if (pendente !== null) {
          delete cursor.ociosaDesde;
          return espera(`turno encerrado pelo Stop com a sessão ociosa no prompt (working/idle), mas ${pendente}; ` +
            'a ociosidade não encerra o turno');
        }
        cursor.ociosaDesde ??= agora;
        const desde = Math.max(cursor.ociosaDesde, Date.parse(stop.ts) || 0);
        if (agora - desde < OCIOSA_DEPOIS_DO_STOP_MS) {
          return espera('turno encerrado pelo Stop com a sessão ociosa no prompt (working/idle); aguardando o prazo da ociosidade');
        }
        return concluir(`Stop correlacionado e sessão ociosa no prompt (working/idle) por ${OCIOSA_DEPOIS_DO_STOP_MS / 60000} min, ` +
          'sem tarefa em segundo plano nem despertar agendado no Stop', false);
      }
      // RM-131 (R10): ociosa sem Stop. A transcrição só é lida depois do prazo contado da primeira leitura ociosa, e o prazo
      // recomeça no fim de um turno novo.
      if (estado === 'working' && r.status === 'idle' && !stop) {
        cursor.ociosaDesde ??= agora;
        if (agora - cursor.ociosaDesde < OCIOSA_DEPOIS_DO_STOP_MS) return espera('sessão trabalhando');
        const fim = fimDoTurno();
        if (fim.provado && agora - Date.parse(fim.em) < OCIOSA_DEPOIS_DO_STOP_MS)
          return espera('fim de turno na transcrição com a sessão ociosa no prompt (working/idle); aguardando o prazo da ociosidade');
        return concluirProvado(`fim de turno na transcrição e sessão ociosa no prompt (working/idle) por ${OCIOSA_DEPOIS_DO_STOP_MS / 60000} min`, fim) ??
          espera('sessão trabalhando');
      }
      delete cursor.ociosaDesde;
      return espera(estado === 'blocked' ? 'sessão bloqueada à espera humana' : 'sessão trabalhando');
    }
    default:
      cursor.desconhecidoDesde ??= agora;
      return inconclusivo(`estado nativo desconhecido (${normalizarNativo(estado) ?? 'ausente'})`, cursor.desconhecidoDesde);
  }
}

const LIMITE_CAUDA_TRANSCRICAO = 65536;

/**
 * I-33 (N4): o texto de um erro de API da transcricao e o codigo do erro e o texto que o Claude Code
 * mostrou (`message.content[].text`), com segredos redigidos. Os metadados do `message` (id, modelo,
 * `stop_*`, uso) ficam fora: sem eles, o trecho gravado no ledger e a frase que classificou.
 */
function textoDoErroDeApi(e: Record<string, unknown>): string {
  const m = e.message as { content?: unknown } | string | null | undefined;
  const conteudo = typeof m === 'string' ? m : m && typeof m === 'object' ? m.content : undefined;
  const textos = typeof conteudo === 'string' ? [conteudo] : Array.isArray(conteudo)
    ? conteudo.map(c => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : ''))
    : [];
  const codigo = typeof e.error === 'string' ? e.error : '';
  return redigirSegredos([codigo, textos.filter(Boolean).join(' ')].filter(Boolean).join(': ')).slice(0, 4096);
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A transcricao da sessao no diretorio do perfil (ou no implicito, sem perfil); `null` com sessao que nao e uuid.
 * RM-059 (F9): o Mensageiro de Sessoes (`entrega-por-mod.ts`) acha nela o turno em que a sessao parou.
 */
export function arquivoDaTranscricao(perfil: PerfilDeDespacho | null, cwd: string, sessionId: string): string | null {
  if (!UUID.test(sessionId)) return null;
  return path.join(diretorioEfetivo('claude-bg', perfil), 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9-]/g, '-'),
    `${sessionId}.jsonl`);
}

/** RM-037 (fatia 5): o ultimo erro de API da transcricao, com o instante e o uuid da linha quando ela os traz. */
export interface ErroDeApiDaTranscricao { texto: string; em: string | null; uuid: string | null }

/**
 * I-33 (D11b): o erro de API que o proprio Claude Code gravou na transcricao da sessao. So entram linhas marcadas
 * como erro de API (`isApiErrorMessage` ou campo `error`): texto do agente nunca vira motivo. Leitura limitada da
 * cauda, sem seguir link; ausencia de transcricao e ausencia de evidencia. Vale o ULTIMO erro de API (N3), o que
 * encerrou a sessao. RM-037 (fatia 5): com ele vem o instante da linha, que e a ancora da hora dita.
 */
export function ultimoErroDeApi(perfil: PerfilDeDespacho | null, cwd: string, sessionId: string): ErroDeApiDaTranscricao | null {
  const arquivo = arquivoDaTranscricao(perfil, cwd, sessionId);
  if (!arquivo) return null;
  let fd: number;
  // O_NONBLOCK: um FIFO no lugar da transcricao nao trava o observador no open (sugestao da rodada 1 do CHECK).
  try { fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  let cauda: string;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    const n = Math.min(st.size, LIMITE_CAUDA_TRANSCRICAO), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, st.size - n);
    cauda = buf.toString('utf8');
  } finally { fs.closeSync(fd); }
  let ultimo: ErroDeApiDaTranscricao | null = null;
  for (const linha of cauda.split('\n')) {
    let e: Record<string, unknown>;
    try { e = JSON.parse(linha); } catch { continue; }
    if (!e || typeof e !== 'object' || (e.isApiErrorMessage !== true && e.error === undefined)) continue;
    const ms = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
    ultimo = { texto: textoDoErroDeApi(e), em: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
      uuid: typeof e.uuid === 'string' && UUID.test(e.uuid) ? e.uuid.toLowerCase() : null };
  }
  return ultimo;
}

/**
 * I-33 (D11b): falha de conta registrada pelo Claude Code na transcricao da sessao. O codigo `rate_limit` do
 * Claude Code cobre tanto o limite do plano quanto o 429 transitorio ("Request rejected (429)", "not your usage
 * limit"): quem separa e o criterio unico da D16 (`naturezaDoLimite`), pela frase. I-33 (N3): o criterio roda
 * sobre o erro que encerrou a sessao, nunca sobre os anteriores juntos. RM-037 (fatia 5): a hora dita e ancorada
 * no instante da mensagem; sem instante na linha, no relogio de quem le, como antes.
 */
export function falhaDeContaDaTranscricao(perfil: PerfilDeDespacho | null, cwd: string, sessionId: string,
  agoraMs = Date.now()): SinalDeFalhaDeConta | null {
  return falhaDoErro(ultimoErroDeApi(perfil, cwd, sessionId), agoraMs);
}

function falhaDoErro(erro: ErroDeApiDaTranscricao | null, agoraMs: number): SinalDeFalhaDeConta | null {
  return erro ? parseFalhaDeConta(erro.texto, erro.em ? Date.parse(erro.em) : agoraMs) : null;
}

/**
 * RM-037 (fatia 5): a cota vista com a sessao viva. Em 02/10/2026 as sessoes de uma conta pararam as 06:00Z no
 * limite de gasto ("your session limit resets 4:40am (<fuso>)"), sem Stop e com o processo vivo por mais uma
 * hora; o perfil so saiu do rodizio as 07:15Z, quando o processo morreu, e o redespacho das 06:14Z caiu na mesma
 * conta. Aqui, a cada volta com a transcricao maior que na anterior, o ultimo erro de API depois do despacho passa
 * pelo criterio unico da D16; esgotamento com prazo futuro marca o perfil ate a hora dita (ou a janela padrao
 * contada da mensagem) e grava `runtime_quota_detected` uma vez por erro. A fase nao fecha e a conducao nao muda:
 * a sessao continua viva, e o fecho segue o caminho de sempre, sem marcar de novo o mesmo erro.
 */
interface CotaAoVivo { falha: SinalDeFalhaDeConta; esgotadoAte: string; erroEm: string }

function cotaAoVivo(ctx: ContextoObservacaoClaude, perfil: PerfilDeDespacho | null, cwd: string, cursor: CursorClaude,
    erroDaTranscricao: () => ErroDeApiDaTranscricao | null, gravar: (tipo: string, dados: Record<string, unknown>) => void): CotaAoVivo | null {
  const { sessao, dir } = ctx;
  const arquivo = arquivoDaTranscricao(perfil, cwd, sessao.sessionId);
  let tamanho: number;
  try {
    const st = arquivo ? fs.lstatSync(arquivo) : null;
    // Link, FIFO ou diretorio no lugar da transcricao nao e transcricao: nada a ler.
    tamanho = st?.isFile() ? st.size : NaN;
  } catch { return null; }
  if (!Number.isFinite(tamanho) || cursor.transcricaoBytes === tamanho) return null;
  cursor.transcricaoBytes = tamanho;
  const erro = erroDaTranscricao();
  const erroMs = erro?.em ? Date.parse(erro.em) : NaN;
  // Linha sem instante, ou de antes deste despacho (sessao retomada), nao prova que a cota e deste turno.
  if (!erro || !Number.isFinite(erroMs) || erroMs < Date.parse(sessao.despachadaEm)) return null;
  const falha = falhaDoErro(erro, ctx.agoraMs);
  if (falha?.motivo !== 'runtime.quota-exhausted' || !ctx.carregado) return null;
  const esgotadoAte = prazoDaCotaVista(ctx.carregado.manifesto, falha, erroMs, ctx.agoraMs);
  if (!esgotadoAte) return null;
  // A chave do erro: o uuid da linha ou, sem ele, o instante e o trecho (dado de maquina, nunca texto).
  const sensorEventId = createHash('sha256')
    .update(JSON.stringify([sessao.sessionId, sessao.despachadaEm, erro.uuid ?? [erro.em, falha.trecho]])).digest('hex');
  comLockDeSessao(dir, () => {
    if (lerLedger(dir).some(e => e.tipo === TIPOS_DE_EVENTO.cotaVistaNaTranscricao && e.sensorEventId === sensorEventId)) return;
    if (perfil) {
      try { marcarContaDaFalha(ctx.carregado!, perfil, falha, ctx.agoraMs, esgotadoAte); }
      catch {
        // Store ocupado ou invalido: a proxima volta le a transcricao de novo e tenta outra vez.
        delete cursor.transcricaoBytes;
        return;
      }
    }
    gravar(TIPOS_DE_EVENTO.cotaVistaNaTranscricao, { fase: sessao.fase, sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm,
      runtime: 'claude-bg', sensorEventId, motivo: falha.motivo, erroEm: erro.em, resetEm: falha.resetEm, fonteDoPrazo: falha.fonte,
      // O trecho ja vem redigido e numa linha; sem controle, como no store de perfis.
      esgotadoAte, trecho: falha.trecho.replace(/\p{Cc}/gu, ' '), perfil: perfil ? { id: perfil.id, runtime: perfil.runtime } : null,
      perfilMarcado: !!perfil, origem: 'sessions.watch' });
  });
  return { falha, esgotadoAte, erroEm: erro.em! };
}

/**
 * I-33 (D11): precedencia entre a prova da I-34 e a falha de conta. Com Stop correlacionado vale
 * a prova (a); sem Stop, `runtime.unavailable` cede ao motivo mais especifico quando a
 * transcricao traz a evidencia (b). Nenhum outro motivo e reclassificado.
 */
export function comFalhaDeConta(c: ClassificacaoClaude, evidencia: () => SinalDeFalhaDeConta | null):
    { c: ClassificacaoClaude; falha: SinalDeFalhaDeConta | null } {
  if (!c.terminal || c.stop || c.dependeDoStop || c.classificacao !== 'gate_blocked' || c.motivo !== 'runtime.unavailable')
    return { c, falha: null };
  const falha = evidencia();
  if (!falha) return { c, falha: null };
  return { c: { ...c, motivo: falha.motivo, fonte: `${c.fonte}; ${falha.motivo} na transcricao do perfil: ${falha.trecho}` }, falha };
}

/** Prova de vida pela identidade fixada na primeira observação do pid. */
export function processoNativo(pid: number | undefined, cursor: CursorClaude): 'vivo' | 'ausente' {
  if (pid === undefined) return 'ausente';
  if (cursor.pid !== pid || !cursor.identidade) { cursor.pid = pid; cursor.identidade = identidadeProcesso(pid); }
  if (cursor.identidade) return estadoProcesso(cursor.identidade) === 'ausente' ? 'ausente' : 'vivo';
  try { process.kill(pid, 0); return 'vivo'; }
  catch (erro) { return (erro as NodeJS.ErrnoException).code === 'ESRCH' ? 'ausente' : 'vivo'; }
}

/**
 * sha, mtime e texto de um artefato da thread, lido sem seguir link simbólico. Link, diretório,
 * arquivo vazio ou grande demais não são saída de fase: devolvem `invalido` em vez de lançar,
 * para o observador e o `ork_observe` classificarem a falta de prova sem morrer.
 */
export function estadoDoArtefato(raiz: string, threadId: string, arquivo: string):
    { sha256: string | null; mtimeMs: number | null; texto: string | null; invalido?: boolean } {
  const file = path.join(dirThread(raiz, threadId), arquivo);
  const vazio = { sha256: null, mtimeMs: null, texto: null };
  let fd: number;
  // RM-037 (fatia 5, sugestao da rodada 2 do CHECK): O_NONBLOCK, como na transcricao, para um FIFO no lugar do
  // artefato nao travar o observador no open; o `isFile` abaixo o recusa.
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (erro) { return (erro as NodeJS.ErrnoException).code === 'ENOENT' ? vazio : { ...vazio, invalido: true }; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size === 0 || stat.size > LIMITE_PLANO_BYTES) return { ...vazio, invalido: true };
    const bytes = Buffer.alloc(stat.size);
    fs.readSync(fd, bytes, 0, stat.size, 0);
    return { sha256: createHash('sha256').update(bytes).digest('hex'), mtimeMs: stat.mtimeMs, texto: bytes.toString('utf8') };
  } finally { fs.closeSync(fd); }
}

/**
 * Saída do artefato da fase (GOAL, PLAN, CHECK): sha diferente da base registrada no despacho;
 * sem base (fonte retroativa), arquivo com mtime não anterior ao despacho. D16 (nota P3): o
 * intervalo tem fim, e arquivo com mtime no próximo despacho ou depois é da sessão seguinte.
 * Outras fases: `null`.
 */
export function saidaDoArtefato(raiz: string, threadId: string, sessao: Pick<SessaoDespachada, 'sessionId' | 'fase' | 'despachadaEm'>,
    fonte: Pick<FonteClaude, 'artefato'> | undefined, eventos: readonly EventoLedger[]):
    { arquivo: string; produzido: boolean; sha256: string | null; sha256Base: string | null; texto: string | null } | null {
  const arquivo = ARTEFATO_DA_FASE[sessao.fase];
  if (!arquivo) return null;
  const atual = estadoDoArtefato(raiz, threadId, arquivo);
  const base = fonte?.artefato?.arquivo === arquivo ? fonte.artefato : undefined;
  const noIntervalo = atual.mtimeMs !== null && atual.mtimeMs < fimDoIntervalo(eventos, sessao);
  const produzido = atual.sha256 === null || !noIntervalo ? false : base ? atual.sha256 !== base.sha256
    : atual.mtimeMs !== null && atual.mtimeMs >= Date.parse(sessao.despachadaEm);
  return { arquivo, produzido, sha256: atual.sha256, sha256Base: base?.sha256 ?? null, texto: atual.texto };
}

/** Exatamente um veredito legível numa linha `Veredito: ...`, incluindo a reprovação curta do prompt de CHECK. */
export function vereditoDoParecer(texto: string): string | null {
  const achados = new Set<string>();
  for (const linha of texto.split('\n')) {
    const m = /^[#>*_`\s-]*veredito[*_`\s]*:[*_`\s]*(passou|reprovou|precisa de mudan[cç]a|bloqueado)(?![\p{L}\p{N}])/iu.exec(linha);
    if (m) achados.add(m[1].toUpperCase().replace('Ç', 'C'));
  }
  return achados.size === 1 ? [...achados][0] : null;
}

/**
 * D12: prova do lado do `ork` no intervalo do despacho, por fase. GOAL e PLAN: artefato gravado;
 * GO: commit conferido no git da worktree (D16) e worktree limpa; CHECK: parecer gravado com
 * exatamente um veredito legível (guarda também o último `verify_run`); MASTER:
 * `score_proposto`; SHIP: `ship_done`. Leitura de disco e do git, sem gravar nada.
 */
export function provaDoOrk(raiz: string, threadId: string, sessao: Pick<SessaoDespachada, 'sessionId' | 'fase' | 'despachadaEm'>,
    eventos: readonly EventoLedger[], fonte: Partial<Pick<FonteClaude, 'artefato' | 'cwd' | 'head'>> | undefined): ProvaOrk {
  const intervalo = eventosDoIntervalo(eventos, sessao);
  const falta = (texto: string, extra: Partial<ProvaOrk> = {}): ProvaOrk =>
    ({ ok: false, fonte: texto, ...extra });
  const saida = saidaDoArtefato(raiz, threadId, sessao, fonte, eventos);
  if (saida) {
    if (!saida.produzido) return falta(`${saida.arquivo} não foi gravado no intervalo do despacho`,
      { motivo: 'artifact.missing' });
    if (sessao.fase !== 'CHECK') return { ok: true, fonte: `${saida.arquivo} gravado no intervalo do despacho` };
    const v = intervalo.filter(e => e.tipo === 'verify_run' && typeof e.commit === 'string').at(-1);
    const verify = v ? { eventId: String(v.eventId), commit: String(v.commit), ts: v.ts } : null;
    const veredito = saida.texto === null ? null : vereditoDoParecer(saida.texto);
    if (!veredito) return falta(`${saida.arquivo} gravado sem exatamente um veredito legível`,
      { motivo: 'artifact.missing', veredito: null, verify });
    return { ok: true, fonte: `${saida.arquivo} gravado com veredito ${veredito}`, veredito, verify };
  }
  if (sessao.fase === 'GO') {
    // D16: SHA registrado não é prova até ser conferido no git; o sensor `commit` só vale da sessão.
    const registrados = [...new Set(intervalo.filter(e => (e.tipo === 'mcp_git_committed' ||
      (e.tipo === 'commit' && e.sessionId === sessao.sessionId)) &&
      typeof e.commit === 'string' && SHA_COMMIT.test(e.commit)).map(e => String(e.commit)))].slice(-20);
    const cwd = fonte?.cwd, headNoDespacho = fonte?.head;
    if (!registrados.length) {
      if (!cwd || typeof headNoDespacho !== 'string')
        return falta('HEAD da worktree no despacho não registrado; GO sem mudança não conferível', { commits: [] });
      if (cwdLocalOuNulo(raiz, threadId, cwd, 'ledger') === null)
        return falta('cwd do despacho fora das worktrees registradas; GO sem mudança não conferível', { commits: [] });
      if (headDaWorktree(cwd) !== headNoDespacho)
        return falta('HEAD da worktree mudou sem commit registrado pelo núcleo', { commits: [], worktreeLimpa: false });
      const status = exec('git', ['status', '--porcelain'], cwd, 30000);
      if (!status.ok) return falta('git status da worktree do despacho falhou', { commits: [], worktreeLimpa: false });
      if (status.stdout.trim() !== '') return falta('worktree com alterações não commitadas', { commits: [], worktreeLimpa: false });
      return { ok: true, fonte: 'GO sem mudança: nenhum commit, HEAD igual ao despacho e worktree limpa',
        commits: [], worktreeLimpa: true, resultado: 'go.sem-mudanca' };
    }
    if (!cwd || typeof headNoDespacho !== 'string')
      return falta('HEAD da worktree no despacho não registrado; commit não conferível', { commits: [], recusados: registrados });
    // RM-047 (P2): o git da prova só roda na worktree registrada; o cwd vem do ledger.
    if (cwdLocalOuNulo(raiz, threadId, cwd, 'ledger') === null)
      return falta('cwd do despacho fora das worktrees registradas no git; commit não conferível', { commits: [], recusados: registrados });
    const commits = registrados.filter(sha => commitConferido(cwd, sha, headNoDespacho));
    const recusados = registrados.filter(sha => !commits.includes(sha));
    if (!commits.length) return falta(`nenhum commit conferido no git da worktree: ${registrados.length} SHA(s) registrado(s) ` +
      'inexistente(s), fora do HEAD atual ou já no HEAD do despacho', { commits, recusados });
    const status = exec('git', ['status', '--porcelain'], cwd, 30000);
    if (!status.ok) return falta('git status da worktree do despacho falhou', { commits, recusados, worktreeLimpa: false });
    if (status.stdout.trim() !== '') return falta('worktree com alterações não commitadas', { commits, recusados, worktreeLimpa: false });
    return { ok: true, fonte: `${commits.length} commit(s) conferido(s) no git da worktree depois do HEAD do despacho e worktree limpa`,
      commits, recusados, worktreeLimpa: true };
  }
  const exigido = sessao.fase === 'MASTER' ? 'score_proposto' : sessao.fase === 'SHIP' ? 'ship_done' : null;
  if (!exigido) return falta(`fase ${sessao.fase} sem prova do ork definida`);
  const evento = intervalo.filter(e => e.tipo === exigido).at(-1);
  if (!evento) return falta(`nenhum ${exigido} registrado no intervalo do despacho`);
  return { ok: true, fonte: `${exigido} registrado no intervalo do despacho`,
    evento: { tipo: exigido, eventId: String(evento.eventId), ts: evento.ts } };
}

/** Último registro de fonte nativa do despacho, se houver. Leitura pura do ledger. */
export function fonteRegistrada(eventos: readonly EventoLedger[],
    sessao: Pick<SessaoDespachada, 'sessionId' | 'despachadaEm'>): FonteClaude | undefined {
  const r = eventos.filter(e => e.tipo === 'session_sensor_registered' && e.sessionId === sessao.sessionId &&
    e.despachoEm === sessao.despachadaEm).at(-1);
  return r?.nativo === 'claude-agents' ? r as unknown as FonteClaude : undefined;
}

/**
 * D4: a fonte registrada no despacho. GOAL, PLAN e CHECK guardam o sha de base do artefato (D12);
 * o GO guarda o HEAD da worktree (D16), lido no mesmo instante do `despachoEm`.
 */
export function fonteClaudeDoDespacho(raiz: string, threadId: string, fase: string, cwd: string,
    headNoDespacho?:string|null): FonteClaude {
  if (!path.isAbsolute(cwd)) throw new Error('despacho claude-bg sem cwd absoluto');
  const arquivo = ARTEFATO_DA_FASE[fase];
  return { nativo: 'claude-agents', cwd,
    ...(arquivo ? { artefato: { arquivo, sha256: estadoDoArtefato(raiz, threadId, arquivo).sha256 } } : {}),
    ...(fase === 'GO' ? { head: headNoDespacho===undefined?headDaWorktree(cwd):headNoDespacho } : {}) };
}

function ultimoRegistro(eventos: readonly EventoLedger[], sessao: SessaoDespachada): (FonteClaude & EventoLedger) | undefined {
  return eventos.filter(e => e.tipo === 'session_sensor_registered' && e.sessionId === sessao.sessionId &&
    e.despachoEm === sessao.despachadaEm).at(-1) as (FonteClaude & EventoLedger) | undefined;
}

/** Confere a variante nativa contra o despacho; usada também pela validação do watcher. */
export function validarFonteClaude(eventos: readonly EventoLedger[], sessionId: string, registro: Partial<FonteClaude>): void {
  if (registro.nativo !== 'claude-agents' || typeof registro.cwd !== 'string' || !path.isAbsolute(registro.cwd))
    throw new Error('registro de sensor nativo claude-agents inválido');
  const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessionId).at(-1);
  if (registro.artefato !== undefined && (!Object.values(ARTEFATO_DA_FASE).includes(registro.artefato.arquivo) ||
      (typeof despacho?.fase === 'string' && ARTEFATO_DA_FASE[despacho.fase] !== registro.artefato.arquivo) ||
      (registro.artefato.sha256 !== null && !SHA256.test(String(registro.artefato.sha256)))))
    throw new Error('base de artefato do registro nativo inválida');
  if (registro.head !== undefined && ((registro.head !== null && !SHA_COMMIT.test(String(registro.head))) ||
      (typeof despacho?.fase === 'string' && despacho.fase !== 'GO')))
    throw new Error('HEAD de despacho do registro nativo inválido');
  if (despacho?.cwd !== undefined && despacho.cwd !== registro.cwd) throw new Error('cwd registrado divergente do despacho');
}

/**
 * D4 retroativa: sessão despachada antes da I-34 não tem registro. A fonte é derivável do
 * `phase_dispatch` e não é segredo; sem base de artefato, a prova do PLAN passa a ser o mtime.
 */
export function garantirFonteClaude(raiz: string, thread: Thread, sessao: SessaoDespachada): FonteClaude {
  const dir = dirThread(raiz, thread.id);
  const existente = ultimoRegistro(lerLedger(dir), sessao);
  if (existente) return existente;
  // Ledger apagado não ganha registro retroativo: o watcher destacado não recria a thread.
  if (!threadPresente(dir)) throw new Error(THREAD_REMOVIDA);
  return comLockDeSessao(dir, () => {
    const eventos = lerLedger(dir), atual = ultimoRegistro(eventos, sessao);
    if (atual) return atual;
    const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessao.sessionId).at(-1);
    // RM-047 (P2): o cwd do ledger ou do thread.json so vale como worktree registrada no git.
    const cwd = typeof despacho?.cwd === 'string' ? exigirCwdLocal(raiz, thread.id, despacho.cwd, 'ledger')
      : diretorioDaThread(raiz, thread);
    const fonte: FonteClaude = { nativo: 'claude-agents', cwd, origem: 'sessions.watch' };
    validarFonteClaude(eventos, sessao.sessionId, fonte);
    if (!registrarSeExiste(dir, thread.id, 'session_sensor_registered', { fase: sessao.fase, sessionId: sessao.sessionId,
      despachoEm: sessao.despachadaEm, ...fonte })) throw new Error(THREAD_REMOVIDA);
    return fonte;
  });
}

/**
 * Evidência limitada: só campos do schema. O `name` vira hash, porque sessão despachada sem
 * `--name` recebe o começo do prompt como nome (medido em 19/09/2026 com 1438 caracteres).
 */
function evidenciaDoRegistro(r: RegistroAgenteClaude | null): Record<string, unknown> | null {
  if (!r) return null;
  const { sessionId, cwd, pid, startedAt } = r;
  const [id, kind, state, status] = [r.id, r.kind, r.state, r.status].map(v => normalizarNativo(v) ?? undefined);
  const base = { id, sessionId, cwd, kind, state, status, pid, startedAt,
    nameSha256: r.name === undefined ? undefined : createHash('sha256').update(r.name).digest('hex') };
  return Buffer.byteLength(JSON.stringify(base)) > LIMITE_EVIDENCIA_BYTES ? { sessionId, state, status, pid } : base;
}

export interface ContextoObservacaoClaude {
  raiz: string; thread: Thread; sessao: SessaoDespachada; dir: string; pasta: string; chave: string;
  agoraMs: number; limiteMs: number; consulta?: () => ConsultaAgentesNativos;
  /** I-33 (D12): com o manifesto, a falha de conta marca o perfil (janela padrao quando sem horario). */
  carregado?: ManifestoCarregado;
  /** Tela injetável para os testes da matriz RM-075. */
  tela?: () => { ok: boolean; texto: string };
}
export interface ResultadoObservacaoClaude {
  sessionId: string; thread: string; concluido: boolean; bytesLidos: number; classificacao?: string; espera?: string;
  /** Observação inconclusiva além do limite: o processo destacado para, sem gate nem `phase_result`. */
  encerrado?: boolean;
}

const idDoResultado = (chave: string): string => `claude-bg:${chave}`;

/** Todas as gravações do observador anexam só a ledger existente (achado 1). */
const gravadorDaThread = (dir: string, threadId: string) => (tipo: string, dados: Record<string, unknown>): void => {
  if (!registrarSeExiste(dir, threadId, tipo, dados)) throw new Error(THREAD_REMOVIDA);
};

/** Corpo da observação claude-bg, chamado pelo `session-watcher` já dentro do lock do watcher. */
export function observarClaudeSobLock(ctx: ContextoObservacaoClaude): ResultadoObservacaoClaude {
  const { raiz, thread, sessao, dir } = ctx;
  const base: ResultadoObservacaoClaude = { sessionId: sessao.sessionId, thread: thread.id, concluido: false, bytesLidos: 0 };
  const resultadoId = idDoResultado(ctx.chave);
  const pronto = lerLedger(dir).find(e => e.tipo === 'phase_result' && e.sensorResultId === resultadoId);
  if (pronto) return { ...base, concluido: true, classificacao: String(pronto.classificacao) };
  const fonte = garantirFonteClaude(raiz, thread, sessao);
  const gravar = gravadorDaThread(dir, thread.id);
  const eventos = lerLedger(dir);
  validarFonteClaude(eventos, sessao.sessionId, fonte);
  const arquivoCursor = path.join(ctx.pasta, 'cursor-claude.json');
  let cursor: CursorClaude = { schema: 'ork.session-cursor-claude/v1', sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm };
  if (fs.existsSync(arquivoCursor)) {
    if (fs.statSync(arquivoCursor).size > 65536) throw new Error('metadado de sensor excessivo');
    const lido = JSON.parse(fs.readFileSync(arquivoCursor, 'utf8')) as CursorClaude;
    if (lido.schema !== cursor.schema || lido.sessionId !== sessao.sessionId || lido.despachoEm !== sessao.despachadaEm)
      throw new Error('cursor de outra sessão/despacho');
    cursor = lido;
  }
  // I-33 (D4): o registro nativo e da conta que despachou; perfil invalido lanca, nunca cai para o env do processo.
  const perfil = perfilDoRegistro(eventos, sessao);
  const consulta = (ctx.consulta ?? (() => consultarAgentesNativos(ctx.agoraMs, ambienteDoPerfil(perfil))))();
  const registro = consulta.ok ? consulta.registros.find(s => s.sessionId === sessao.sessionId && s.cwd === fonte.cwd) ?? null : null;
  const artefato = saidaDoArtefato(raiz, thread.id, sessao, fonte, eventos);
  let prova: ProvaOrk | undefined;
  // RM-037 (fatia 5): o ultimo erro de API da transcricao, lido no maximo uma vez por volta, serve a cota ao vivo
  // e ao fecho.
  let erroLido: ErroDeApiDaTranscricao | null | undefined;
  const erroDaTranscricao = () => erroLido !== undefined ? erroLido : (erroLido = ultimoErroDeApi(perfil, fonte.cwd, sessao.sessionId));
  const turno = () => turnoDaTranscricao(arquivoDaTranscricao(perfil, fonte.cwd, sessao.sessionId), sessao.despachadaEm);
  let perguntaLida: boolean | undefined;
  const perguntaReal = (): boolean => {
    if (perguntaLida !== undefined) return perguntaLida;
    const tela = (ctx.tela ?? (() => logsDaSessao(registro?.id ?? sessao.sessionId.slice(0, 8), 60, ambienteDoPerfil(perfil))))();
    perguntaLida = tela.ok && mensagemFinalPedeHumano(tela.texto);
    return perguntaLida;
  };
  const { c, falha } = comFalhaDeConta(classificarSessaoClaude({ sessao, eventos, consulta, registro, cursor, agoraMs: ctx.agoraMs,
    limiteMs: ctx.limiteMs, pausaAoFim: pausaNaThread(thread, sessao.fase),
    prova: () => prova ??= provaDoOrk(raiz, thread.id, sessao, eventos, fonte), processo: processoNativo, perguntaReal, turno }),
    () => falhaDoErro(erroDaTranscricao(), ctx.agoraMs));
  gravarAtomico(arquivoCursor, cursor);
  // GO-FIX 3 (achado 1): cursor gravado numa thread que sumiu durante a consulta é desfeito aqui;
  // as pastas criadas pela observação, pelo `session-watcher`.
  if (!threadPresente(dir)) { fs.rmSync(arquivoCursor, { force: true }); throw new Error(THREAD_REMOVIDA); }
  if (!c.terminal) {
    const lidos = cursor.transcricaoBytes;
    const cota = cotaAoVivo(ctx, perfil, fonte.cwd, cursor, erroDaTranscricao, gravar);
    if (cursor.transcricaoBytes !== lidos) gravarAtomico(arquivoCursor, cursor);
    if (cota && perfil && ctx.carregado) {
      reconciliarContaEsgotada({ raiz, perfil, falha: cota.falha, esgotadoAte: cota.esgotadoAte,
        erroEm: cota.erroEm, agoraMs: ctx.agoraMs });
      const terminal = lerLedger(dir).find(e => e.tipo === 'phase_result' && e.sessionId === sessao.sessionId &&
        e.motivo === 'runtime.quota-exhausted');
      if (terminal) return { ...base, concluido: true, classificacao: 'gate_blocked' };
    }
  }
  if (!c.terminal && c.inconclusivo) return comLockDeSessao(dir, () => {
    const diagnosticoId = `${resultadoId}:inconclusivo`;
    if (!lerLedger(dir).some(e => e.sensorEventId === diagnosticoId)) gravar('session_watcher_error', {
      fase: sessao.fase, sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm, sensorEventId: diagnosticoId,
      motivo: 'runtime.unavailable', erro: normalizarNativo(c.espera, LIMITE_ERRO_DIAGNOSTICO), origem: 'sessions.watch',
      runtime: 'claude-bg', estadoNativo: normalizarNativo(registro?.state), evidencia: { fonte: 'claude agents --json --all', consultadoEm: consulta.consultadoEm,
        registro: evidenciaDoRegistro(registro) } });
    return { ...base, espera: c.espera, encerrado: true };
  });
  if (!c.terminal) return { ...base, espera: c.espera };
  return gravarFim({ ...ctx, eventos, fonte, perfil, consulta, registro, artefato, prova, falha, erroEm: erroLido?.em ?? null, turno }, c);
}

/** O que a observação leu e a gravação do fim reconfere ou registra. */
export interface LeituraDoFimClaude extends Pick<ContextoObservacaoClaude, 'raiz' | 'thread' | 'sessao' | 'dir' | 'chave' | 'agoraMs' | 'carregado'> {
  eventos: readonly EventoLedger[]; fonte: FonteClaude; perfil: PerfilDeDespacho | null;
  consulta: ConsultaAgentesNativos; registro: RegistroAgenteClaude | null;
  artefato: ReturnType<typeof saidaDoArtefato>; prova?: ProvaOrk;
  falha: SinalDeFalhaDeConta | null; erroEm: string | null; turno: () => TurnoDaTranscricao | null;
}

/**
 * RM-131 (R12): a única gravação do resultado de sessão claude-bg. Toma a trava de sessão, que não é reentrante: quem
 * chama não pode já estar com ela. Devolve o resultado que já existir e desiste quando houve atividade depois da leitura.
 */
export function gravarFim(l: LeituraDoFimClaude, c: TerminalClaude): ResultadoObservacaoClaude {
  const { thread, sessao, dir, fonte, perfil, consulta, registro, artefato, prova, falha, turno } = l;
  const base: ResultadoObservacaoClaude = { sessionId: sessao.sessionId, thread: thread.id, concluido: false, bytesLidos: 0 };
  const adiar = { ...base, espera: 'atividade ingerida durante a observação; reavaliar na próxima volta' };
  const resultadoId = idDoResultado(l.chave);
  const gravar = gravadorDaThread(dir, thread.id);
  return comLockDeSessao(dir, () => {
    const atuais = lerLedger(dir);
    const pronto = atuais.find((e) => e.tipo === 'phase_result' && e.sensorResultId === resultadoId);
    if (pronto) return { ...base, concluido: true, classificacao: String(pronto.classificacao) };
    // A decisão que depende do Stop é reconferida sobre o ledger atual, sob o lock de ingestão.
    // Heartbeat ou bloqueio ingerido depois da primeira leitura adia a decisão para a próxima volta.
    if (c.dependeDoStop && (!stopCorrelacionado(atuais, sessao) || bloqueioPendente(atuais, sessao)))
      return adiar;
    // RM-131 (R12): sem o Stop, qualquer atividade ingerida depois da leitura, ou turno novo na transcrição, adia.
    if (c.fimDoTurnoEm !== undefined && ((turno()?.encerradoEm ?? null) !== c.fimDoTurnoEm || bloqueioPendente(atuais, sessao) ||
        atuais.slice(l.eventos.length).some((e) => e.sessionId === sessao.sessionId && atividade(e)))) return adiar;
    const trabalho=evidenciaDeTrabalhoDaSessao(atuais,sessao,{cwd:fonte.cwd,headNoDespacho:fonte.head??null});
    const resultado=aplicarGuardaDeTrabalhoClaude(c,trabalho);
    const observadoEm = new Date(l.agoraMs).toISOString();
    const dados = { fase: sessao.fase, sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm, sensorResultId: resultadoId,
      classificacao: resultado.classificacao, motivo: resultado.motivo, runtime: 'claude-bg', fonte: resultado.fonte,
      estadoNativo: normalizarNativo(registro?.state), statusNativo: normalizarNativo(registro?.status), pidNativo: registro?.pid ?? null,
      exitCode: null, exitCodeFonte: 'unavailable', signal: null, duracaoMs: null, duracaoFonte: 'unavailable',
      ok: resultado.classificacao === 'fase_concluida', estado: resultado.classificacao === 'fase_concluida' ? 'concluida' : 'bloqueada',
      ...(resultado.fimDoTurnoEm ? { fimDoTurno: { fonte: 'transcricao', em: resultado.fimDoTurnoEm } } : {}),
      stop: resultado.stop ? { ts: resultado.stop.ts, sensorEventId: resultado.stop.sensorEventId } : null,
      evidencia: { fonte: 'claude agents --json --all', consultadoEm: consulta.consultadoEm, registro: evidenciaDoRegistro(registro) },
      ...(artefato ? { artefato: { arquivo: artefato.arquivo, sha256Base: artefato.sha256Base, sha256Atual: artefato.sha256 } } : {}),
      ...(prova ? { provaOrk: prova } : {}),
      ...(prova?.resultado ? { resultado: prova.resultado } : {}),
      ...(resultado.perguntaReal !== undefined ? { perguntaReal: resultado.perguntaReal } : {}),
      conclusaoNativa: resultado.conclusaoNativa, conclusaoNativaAusente: resultado.conclusaoNativa ? null : resultado.fonte,
      ...(perfil ? { perfil } : {}),
      ...(falha ? { falhaDeConta: { motivo: falha.motivo, resetEm: falha.resetEm, fonte: falha.fonte, trecho: falha.trecho } } : {}),
      // D18: o diagnóstico vai ao pedido HITL (`ork gate request`) e, como `detalhe` do
      // `gate_blocked`, ao `ork monitor` e ao `ork pulse`.
      diagnostico: resultado.diagnostico ?? null, ...(resultado.diagnostico ? { detalhe: resultado.diagnostico } : {}),
      trabalhoDaSessao:trabalho, observadoEm, gate: 'phase.dispatch', origem: 'sessions.watch' };
    if (!atuais.some(e => e.tipo === resultado.classificacao && e.sensorResultId === resultadoId)) gravar(resultado.classificacao, dados);
    // I-33 (D12): o perfil sai do rodizio na primeira gravacao do resultado, onde a evidencia esta. RM-037 (fatia 5):
    // o erro que a cota ao vivo ja marcou nao marca de novo; depois do prazo dito, marcar de novo tiraria do
    // rodizio uma conta que ja voltou.
    const jaVista = !!l.erroEm && atuais.some(e => e.tipo === TIPOS_DE_EVENTO.cotaVistaNaTranscricao &&
      e.sessionId === sessao.sessionId && e.despachoEm === sessao.despachadaEm && e.erroEm === l.erroEm);
    if (falha && perfil && l.carregado && !jaVista) {
      try { marcarContaDaFalha(l.carregado, perfil, falha, l.agoraMs); }
      catch { /* store ocupado ou invalido: o retry marca de novo pelo gate tipado */ }
    }
    gravar('phase_result', dados);
    return { ...base, concluido: true, classificacao: resultado.classificacao };
  });
}

/** RM-131 (R13): o registro do runtime mostra a sessão fora do turno? Só vale depois do fim de turno provado. */
function foraDoTurno(r: RegistroAgenteClaude | null, stop: EventoLedger | null): boolean {
  if (!r || r.state === 'done' || r.state === 'stopped') return true;
  if (r.state === 'working' || r.state === 'running') return r.status === 'idle';
  // `blocked` pode ser só a leitura que o runtime faz do texto final; vale com o Stop, e a tela confere a pergunta.
  return r.state === 'blocked' && stop !== null && !['busy', 'running', 'working'].includes(r.status ?? '');
}

/**
 * RM-131 (R12 e R13): grava o fim da sessão que terminou a fase sem o observador ter concluído, porque outra sessão foi
 * despachada ou vai ser. A ordem é fim do turno, prova da fase, runtime e tela: com o turno aberto, nada além dos eventos
 * recebidos e do fim da transcrição é lido. O que faltar devolve `null`, sem gravar nada e sem criar gate.
 */
export function encerrarClaudeProvada(ctx: Omit<ContextoObservacaoClaude, 'pasta' | 'limiteMs'> & { eventos: readonly EventoLedger[] }):
    ResultadoObservacaoClaude | null {
  const { raiz, thread, sessao, eventos } = ctx;
  const fonte = fonteRegistrada(eventos, sessao) ?? garantirFonteClaude(raiz, thread, sessao);
  validarFonteClaude(eventos, sessao.sessionId, fonte);
  const perfil = perfilDoRegistro(eventos, sessao);
  const turno = () => turnoDaTranscricao(arquivoDaTranscricao(perfil, fonte.cwd, sessao.sessionId), sessao.despachadaEm);
  const fim = fimDeTurnoProvado(eventos, sessao, turno);
  if (!fim.provado) return null;
  const prova = provaDoOrk(raiz, thread.id, sessao, eventos, fonte);
  // Sem trabalho vinculado ao despacho, `gravarFim` gravaria um bloqueio.
  if (!prova.ok || !evidenciaDeTrabalhoDaSessao(eventos, sessao, { cwd: fonte.cwd, headNoDespacho: fonte.head ?? null }).trabalho) return null;
  const consulta = (ctx.consulta ?? (() => consultarAgentesNativos(ctx.agoraMs, ambienteDoPerfil(perfil))))();
  if (!consulta.ok) return null;
  const registro = consulta.registros.find((s) => s.sessionId === sessao.sessionId) ?? null;
  if (!foraDoTurno(registro, fim.stop)) return null;
  const pergunta = telaPergunta(sessao.sessionId, turno(), () => {
    const tela = (ctx.tela ?? (() => logsDaSessao(registro?.id ?? sessao.sessionId.slice(0, 8), 60, ambienteDoPerfil(perfil))))();
    return tela.ok && mensagemFinalPedeHumano(tela.texto);
  });
  if (pergunta) return null;
  // Outra sessão já despachada quer dizer que a pausa do fim do bloco ficou para trás.
  const naPausa = thread.sessoes.at(-1)?.sessionId === sessao.sessionId && pausaNaThread(thread, sessao.fase);
  const sinal = fim.stop ? 'Stop correlacionado' : 'fim de turno na transcrição';
  return gravarFim({ ...ctx, fonte, perfil, consulta, registro, artefato: saidaDoArtefato(raiz, thread.id, sessao, fonte, eventos),
    prova, falha: null, erroEm: null, turno }, {
    terminal: true, classificacao: naPausa ? 'gate_blocked' : 'fase_concluida', motivo: naPausa ? 'human.pending' : null,
    fonte: `${sinal} e sessão fora do turno no runtime (${normalizarNativo(registro?.state) ?? 'ausente'}); ${prova.fonte}` +
      (naPausa ? '; pausa prevista ao fim do bloco' : ''),
    conclusaoNativa: registro?.state === 'done', stop: fim.stop, perguntaReal: false,
    ...(fim.stop ? { dependeDoStop: true } : { fimDoTurnoEm: fim.em }) });
}
