/** RM-109: seleção, cursor e exclusão mútua do envio diário de maturidade. */
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { raizDoEstado } from './estado-thread';
import { ContextoDoMapeamento, mapearResultadoDaMaturidade,
  montarExportLogsServiceRequest, OtlpLogRecord } from './telemetria';
import { calcularMaturidadeLocal, eventosDaMaturidade } from './telemetria-maturidade-cli';
import type { EventoAnalitico, JanelaAnalitica } from './telemetria-maturidade';
import { arquivosDoNode, ArquivosTelemetria, CONTRATO_REJEICAO_TELEMETRIA,
  exportarRegistros, MAXIMO_DA_REQUISICAO, ResultadoDaExportacao, VALIDADE_DO_LOCK_MS } from './telemetria-exportador';

export const CONTRATO_CURSOR_MATURIDADE = 'ork.telemetria-maturidade-cursor/v1' as const;

export interface CursorDaMaturidade {
  contrato: typeof CONTRATO_CURSOR_MATURIDADE;
  ultimoAteAceito: string;
}

export interface ResultadoDiarioDaMaturidade {
  window: JanelaAnalitica;
  result: ResultadoDaExportacao;
}

export interface OpcoesDoEnvioDeMaturidade {
  raiz: string;
  contexto: ContextoDoMapeamento;
  env?: NodeJS.ProcessEnv;
  dryRun?: boolean;
  agoraMs?: () => number;
  eventos?: (raiz: string) => EventoAnalitico[];
  arquivos?: ArquivosTelemetria;
  exportar?: typeof exportarRegistros;
  serializarPayload?: (payload: ReturnType<typeof montarExportLogsServiceRequest>) => string;
}

const DIA_MS = 24 * 60 * 60 * 1000;

function meiaNoiteUtc(instante: number): number {
  const d = new Date(instante);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function janelaComFim(fim: number): JanelaAnalitica {
  return { desde: new Date(fim - DIA_MS).toISOString(), ate: new Date(fim).toISOString() };
}

function instanteDeMeiaNoite(valor: unknown): number | null {
  if (typeof valor !== 'string') return null;
  const instante = Date.parse(valor);
  return Number.isFinite(instante) && meiaNoiteUtc(instante) === instante ? instante : null;
}

function lerCursor(valor: unknown): CursorDaMaturidade | null {
  if (valor === null) return null;
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
    throw new Error('telemetria.maturidade.cursor: formato inválido');
  }
  const cursor = valor as Partial<CursorDaMaturidade>;
  if (cursor.contrato !== CONTRATO_CURSOR_MATURIDADE || instanteDeMeiaNoite(cursor.ultimoAteAceito) === null) {
    throw new Error('telemetria.maturidade.cursor: formato inválido');
  }
  return cursor as CursorDaMaturidade;
}

export function caminhosDoEstadoDaMaturidade(raiz: string, repositoryHash: string) {
  if (!/^[0-9a-f]{16}$/.test(repositoryHash)) throw new Error('telemetria.maturidade: hash inválido');
  const base = path.join(raizDoEstado(raiz), '.orkastery', 'private', 'telemetria', 'maturidade');
  return { cursor: path.join(base, `${repositoryHash}.json`), lock: path.join(base, `${repositoryHash}.lock`) };
}

export function janelasFechadasDaMaturidade(agoraMs: number, cursor: CursorDaMaturidade | null,
  dryRun = false): JanelaAnalitica[] {
  const fim = meiaNoiteUtc(agoraMs);
  if (dryRun || cursor === null) return [janelaComFim(fim)];
  const ultimo = instanteDeMeiaNoite(cursor.ultimoAteAceito)!;
  const janelas: JanelaAnalitica[] = [];
  for (let ate = ultimo + DIA_MS; ate <= fim; ate += DIA_MS) janelas.push(janelaComFim(ate));
  return janelas;
}

function uid(registro: OtlpLogRecord): string | null {
  const valor = registro.attributes.find((item) => item.key === 'log.record.uid')?.value;
  return valor && 'stringValue' in valor ? valor.stringValue : null;
}

function rejeicaoLocal(registros: readonly OtlpLogRecord[]): ResultadoDaExportacao {
  return { estado: 'rejeitado', registros: registros.length, uids: registros.flatMap((r) => uid(r) ?? []),
    rejeicao: { contrato: CONTRATO_REJEICAO_TELEMETRIA, tipo: 'protocolo', status: null,
      mensagem: 'payload de maturidade excede o limite local' } };
}

/** Processa cada dia em um POST próprio e confirma o cursor somente depois da aceitação. */
export async function enviarMaturidadeDiaria(opcoes: OpcoesDoEnvioDeMaturidade): Promise<ResultadoDiarioDaMaturidade[]> {
  const io = opcoes.arquivos ?? arquivosDoNode;
  const exportar = opcoes.exportar ?? exportarRegistros;
  const agoraMs = opcoes.agoraMs ?? Date.now;
  const caminhos = caminhosDoEstadoDaMaturidade(opcoes.raiz, opcoes.contexto.repositoryHash);
  if (opcoes.dryRun) return processar(janelasFechadasDaMaturidade(agoraMs(), null, true));

  const token = randomUUID();
  const dono = { pid: process.pid, token, expiraEm: agoraMs() + VALIDADE_DO_LOCK_MS };
  if (!io.adquirirLock(caminhos.lock, dono, agoraMs())) {
    return [{ window: janelasFechadasDaMaturidade(agoraMs(), null)[0],
      result: { estado: 'ocupado', registros: 0, uids: [] } }];
  }
  try {
    const cursor = lerCursor(io.lerJson(caminhos.cursor));
    return await processar(janelasFechadasDaMaturidade(agoraMs(), cursor));
  } finally {
    io.liberarLock(caminhos.lock, token);
  }

  async function processar(janelas: JanelaAnalitica[]): Promise<ResultadoDiarioDaMaturidade[]> {
    const saida: ResultadoDiarioDaMaturidade[] = [];
    const eventos = janelas.length > 0 ? (opcoes.eventos ?? eventosDaMaturidade)(opcoes.raiz) : [];
    for (const window of janelas) {
      const calculado = calcularMaturidadeLocal(opcoes.raiz, window, () => eventos);
      const registros = mapearResultadoDaMaturidade(calculado, opcoes.contexto);
      const payload = montarExportLogsServiceRequest(registros, opcoes.contexto);
      const serializado = (opcoes.serializarPayload ?? JSON.stringify)(payload);
      const result = Buffer.byteLength(serializado) > MAXIMO_DA_REQUISICAO
        ? rejeicaoLocal(registros)
        : await exportar({ registros, contexto: opcoes.contexto, env: opcoes.env,
          dryRun: opcoes.dryRun === true, serializarPayload: opcoes.serializarPayload });
      saida.push({ window, result });
      if (opcoes.dryRun) continue;
      if (result.estado !== 'enviado') break;
      io.escreverJsonAtomico(caminhos.cursor,
        { contrato: CONTRATO_CURSOR_MATURIDADE, ultimoAteAceito: window.ate } satisfies CursorDaMaturidade);
    }
    return saida;
  }
}
