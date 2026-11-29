/**
 * RM-063: os estados do PR que impedem uma oferta de merge no resumo periódico.
 * O retrato da batida é local e curto; esta leitura não consulta a forja nem o runtime.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ParadoNoCondutor } from './parado-no-condutor';
import { raizDoEstado } from './estado-thread';

const ARQUIVO = 'conducao-batida.json';
const CONTRATO = 'ork.conducao-batida/v1';
const VALIDADE_MS = 45 * 60 * 1000;

export const MOTIVOS_DE_MERGE_INAPTO = ['pr-rascunho', 'checks-vermelhos', 'checks-pendentes', 'check-pendente',
  'sem-checks-obrigatorios', 'estado-desconhecido', 'merge-sem-prova'] as const;

export function ehMergeInapto(motivo: unknown): boolean {
  return typeof motivo === 'string' && (MOTIVOS_DE_MERGE_INAPTO as readonly string[]).includes(motivo);
}

/** Bloqueios válidos da última batida, já no formato da seção do condutor. */
export function bloqueiosDeMergeDaUltimaBatida(raiz: string, quando: string): ParadoNoCondutor[] {
  let bruto: unknown;
  try { bruto = JSON.parse(fs.readFileSync(path.join(raizDoEstado(raiz), '.orkastery', 'monitor', ARQUIVO), 'utf8')); }
  catch { return []; }
  if (!bruto || typeof bruto !== 'object') return [];
  const retrato = bruto as Record<string, unknown>;
  if (retrato.contrato !== CONTRATO || typeof retrato.consultadoEm !== 'string' || !Array.isArray(retrato.pendentes)) return [];
  const consultadoEm = Date.parse(retrato.consultadoEm), agora = Date.parse(quando);
  if (!Number.isFinite(consultadoEm) || !Number.isFinite(agora) || agora - consultadoEm > VALIDADE_MS) return [];
  const saida: ParadoNoCondutor[] = [];
  for (const valor of retrato.pendentes) {
    if (!valor || typeof valor !== 'object') continue;
    const item = valor as Record<string, unknown>;
    if (item.acao !== 'merge' || !ehMergeInapto(item.motivo) || typeof item.thread !== 'string' ||
        typeof item.detalhe !== 'string' || typeof item.evidencia !== 'string') continue;
    const desdeEm = typeof item.desdeEm === 'string' && Number.isFinite(Date.parse(item.desdeEm)) ? item.desdeEm : retrato.consultadoEm;
    saida.push({ thread: item.thread, caso: 'merge-bloqueado', desdeEm,
      paradoHaMin: Math.max(0, Math.floor((agora - Date.parse(desdeEm)) / 60000)), proximoPasso: item.detalhe,
      evidencia: [item.evidencia], branch: null, pr: Number.isSafeInteger(item.pr) ? item.pr as number : null,
      sessionId: null, prLidoEm: null });
  }
  return saida;
}
