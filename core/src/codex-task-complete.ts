/** RM-075: prova somente leitura de `task_complete` no rollout já fixado pelo controller. RM-131: vida e fim pelo estado do controller. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { consumirRolloutControllerFixado, EsperadoController, FonteController, lerControllerSemRollout,
  lerFonteControllerFixada, SnapshotSemRollout } from './adapters/codex-controller-sensor';
import { ParserCodex, TerminalCodex } from './adapters/codex-events';
import { dirThread } from './thread';
import { EventoLedger, Thread } from './types';
import { SessaoDespachada } from './session-events';

export interface TaskCompleteFixado {
  terminal: TerminalCodex;
  fonte: FonteController;
}

const BLOCO = 256 * 1024;
const chaveDaFonte = (sessionId: string, despachoEm: string): string =>
  createHash('sha256').update(sessionId + '|' + despachoEm).digest('hex');

/** O parser percorre o descritor autenticado inteiro; linha parcial ou corrupção não prova terminal. */
export function taskCompleteFixadoDaFonte(fonte: FonteController, agoraMs = Date.now()): TaskCompleteFixado | null {
  return consumirRolloutControllerFixado(fonte, (fd, tamanho) => {
    const parser = new ParserCodex();
    let terminal: TerminalCodex | null = null;
    for (let offset = 0; offset < tamanho;) {
      const buffer = Buffer.alloc(Math.min(BLOCO, tamanho - offset));
      const lidos = fs.readSync(fd, buffer, 0, buffer.length, offset);
      if (lidos <= 0) break;
      for (const atual of parser.push(buffer.subarray(0, lidos), agoraMs)) terminal = atual;
      offset += lidos;
    }
    if (parser.estado.invalido || parser.bytesPendentes > 0 || parser.estado.turnoAberto ||
        terminal?.fonte !== 'rollout.task_complete' ||
        (terminal.numeroTurno ?? 0) < parser.estado.turnos) return null;
    return { terminal, fonte };
  });
}

/** O controller e os vínculos registrados no despacho desta sessão. Sem controller ou cwd, `null`; registro divergente é erro. */
function esperadoDoDespacho(raiz: string, thread: Thread, sessao: SessaoDespachada, eventos: readonly EventoLedger[],
    agoraMs?: number): { registro: EventoLedger | undefined; controlador: string; esperado: EsperadoController } | null {
  const registro = eventos.filter(e => e.tipo === 'session_sensor_registered' &&
    e.sessionId === sessao.sessionId && e.despachoEm === sessao.despachadaEm).at(-1);
  const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessao.sessionId).at(-1);
  if (registro?.controlador !== undefined && despacho?.controlador !== undefined && despacho.controlador !== registro.controlador)
    throw new Error('controlador registrado divergente do despacho');
  const controlador = registro?.controlador ?? despacho?.controlador ?? sessao.controlador;
  const cwd = (despacho?.cwd ?? registro?.cwd) as string | undefined;
  if (typeof controlador !== 'string' || !cwd) return null;
  const dirSessoes = path.join(dirThread(raiz, thread.id), 'sessoes');
  const chave = chaveDaFonte(sessao.sessionId, sessao.despachadaEm);
  return { registro, controlador, esperado: {
    dirSessoes, sessionId: sessao.sessionId, cwd, despachoEm: sessao.despachadaEm, agoraMs,
    fixacao: path.join(dirSessoes, `watcher-source-${chave}.json`),
    vinculo: { thread: thread.id, fase: sessao.fase, promptSha256: sessao.promptSha256 },
  } };
}

/**
 * Resolve somente a fixação correspondente ao despacho. Sem pin autenticado, controller ou cwd,
 * devolve `null`: nunca descobre outro rollout para fabricar a prova.
 */
export function taskCompleteFixadoDaSessao(raiz: string, thread: Thread, sessao: SessaoDespachada,
    eventos: readonly EventoLedger[], agoraMs = Date.now()): TaskCompleteFixado | null {
  if (sessao.runtime !== 'codex') return null;
  const alvo = esperadoDoDespacho(raiz, thread, sessao, eventos, agoraMs);
  // Só a fonte registrada tem fixação: o controller lido do despacho não basta para esta prova.
  if (typeof alvo?.registro?.controlador !== 'string') return null;
  const fonte = lerFonteControllerFixada(alvo.esperado.fixacao!, alvo.esperado);
  return fonte ? taskCompleteFixadoDaFonte(fonte, agoraMs) : null;
}

/** Fim da sessão provado pelo controller: turno `completed` e processo fechado com saída 0. */
export type FimPeloController = SnapshotSemRollout & {
  terminalNativo: NonNullable<SnapshotSemRollout['terminalNativo']>; fechamento: NonNullable<SnapshotSemRollout['fechamento']>;
};
export type SituacaoDaSessaoCodex = { estado: 'viva' | 'indefinida' } | { estado: 'concluida'; fim: FimPeloController };

function terminouBem(s: SnapshotSemRollout): s is FimPeloController {
  return s.terminalNativo?.status === 'completed' && s.turno === s.terminalNativo.turnId &&
    s.fechamento !== null && s.fechamento.exitCode === 0 && !s.fechamento.signal && !s.erro && !s.limitacao;
}

/**
 * RM-131 (R4): vida e fim da sessão pelos metadados do controller do despacho, sem o rollout e sem gravar nada. `viva`: turno
 * sem fechamento e controller ou runtime vivo pela identidade do processo. Tudo o que não autentica é `indefinida`, e quem
 * chama mantém a regra anterior. O relógio é sempre o real: o fechamento pode ser gravado depois que a batida começou.
 */
export function situacaoDaSessaoCodex(raiz: string, thread: Thread, sessao: SessaoDespachada,
    eventos: readonly EventoLedger[]): SituacaoDaSessaoCodex {
  if (sessao.runtime !== 'codex') return { estado: 'indefinida' };
  try {
    const alvo = esperadoDoDespacho(raiz, thread, sessao, eventos);
    if (!alvo) return { estado: 'indefinida' };
    const s = lerControllerSemRollout(alvo.controlador, alvo.esperado);
    if (terminouBem(s)) return { estado: 'concluida', fim: s };
    return { estado: !s.fechamento && (s.estadoController === 'vivo' || s.estadoRuntime === 'vivo') ? 'viva' : 'indefinida' };
  } catch { return { estado: 'indefinida' }; }
}
