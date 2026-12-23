/**
 * RM-121 F6a: leitura das memórias obrigatórias da instância do Time, para o GOAL de thread ligada a item do roadmap
 * (decisão 11 da RM-121). Até a revisão por PR (F5), o conteúdo entra no prompt como dado externo, não como regra.
 *
 * Só lê se o host da URL estiver em ORK_TIME_HOSTS (definida pelo dev, não pelo repositório) e se o token estiver
 * numa variável dedicada ORK_TIME_<NOME> (o manifesto não aceita outro nome).
 *
 * O despacho da fase é síncrono (`phase.ts`), como a ponte do OrkMind local: a leitura de rede roda num processo
 * filho (`assets/time-bridge.mjs`, com o SDK de MCP) e termina no `timeout_ms`; `phase.ts` faz a leitura uma vez
 * por despacho, antes de tomar o lock da thread. O token vai ao filho só pelo ambiente (`ORK_TIME_TOKEN`), nunca
 * por argumento, e não volta em nenhum campo do resultado. Toda falha vira um
 * motivo tipado e a fase segue sem as memórias do Time; registro fora do contrato da F1 é descartado e contado.
 */
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { RegistroDeMemoria, validarCatalogoDeMemoria, validarRegistroDeMemoria } from './team-memory-contract';
import type { ConfigDoTime, Fase, Manifesto, Thread } from './types';

export type MotivoDoTime =
  | 'time.sem-token' | 'time.host-nao-autorizado' | 'time.nao-autenticado' | 'time.proibido' | 'time.indisponivel'
  | 'time.tempo-esgotado' | 'time.resposta-invalida' | 'time.falha';

export interface LeituraDoTime {
  estado: 'desligado' | 'ok' | 'falha';
  motivo: MotivoDoTime | null;
  tenantId: string | null;
  teamId: string | null;
  registros: RegistroDeMemoria[];
  descartados: number;
  latenciaMs: number;
}

const PONTE = path.resolve(__dirname, __dirname.endsWith(`${path.sep}src`) ? '../../assets/time-bridge.mjs' : '../assets/time-bridge.mjs');
const MOTIVOS: readonly string[] = ['time.sem-token', 'time.host-nao-autorizado', 'time.nao-autenticado', 'time.proibido', 'time.indisponivel',
  'time.tempo-esgotado', 'time.resposta-invalida', 'time.falha'];

const vazia = (estado: LeituraDoTime['estado'], motivo: MotivoDoTime | null, latenciaMs = 0): LeituraDoTime =>
  ({ estado, motivo, tenantId: null, teamId: null, registros: [], descartados: 0, latenciaMs });

/**
 * O host da URL do manifesto (que vem do repositório) precisa estar em ORK_TIME_HOSTS, lista que o próprio dev define
 * no ambiente dele: assim um repositório não manda o token do dev para um host que ele não escolheu.
 */
export function hostAutorizado(url: string, env: NodeJS.ProcessEnv): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  const lista = (env.ORK_TIME_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  return lista.includes(host);
}

/** Proxy e CA da empresa: sem eles, numa rede corporativa a leitura daria sempre `time.indisponivel`. */
const REDE_DA_EMPRESA = ['HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY'] as const;

/**
 * O processo da ponte: o token só no ambiente, que leva além dele PATH, HOME e as variáveis de rede da empresa;
 * nenhum outro valor do ambiente do dev. O `fetch` nativo do Node só segue o HTTPS_PROXY com NODE_USE_ENV_PROXY=1
 * (Node 22.21+ e 24.5+): com proxy declarado e sem escolha explícita do dev, a ponte o recebe ligado.
 */
export function comandoDaPonte(time: ConfigDoTime, token: string, env: NodeJS.ProcessEnv = process.env, ponte = PONTE) {
  const ambiente: Record<string, string> = { PATH: env.PATH ?? '', HOME: env.HOME ?? '', ORK_TIME_TOKEN: token };
  for (const nome of REDE_DA_EMPRESA) {
    const valor = env[nome];
    if (valor) ambiente[nome] = valor;
  }
  if ((ambiente.HTTPS_PROXY || ambiente.https_proxy) && !ambiente.NODE_USE_ENV_PROXY) ambiente.NODE_USE_ENV_PROXY = '1';
  return {
    comando: process.execPath,
    args: [ponte],
    input: JSON.stringify({ url: time.url, team_id: time.team_id, importance: ['mandatory'] }),
    env: ambiente,
  };
}

export function lerObrigatoriasDoTime(manifesto: Pick<Manifesto, 'memory'>, env: NodeJS.ProcessEnv,
  opcoes: { ponte?: string } = {}): LeituraDoTime {
  const time = manifesto.memory?.team;
  if (!time) return vazia('desligado', null);
  const token = (env[time.token_env] ?? '').trim();
  if (!token) return vazia('falha', 'time.sem-token');
  if (!hostAutorizado(time.url, env)) return vazia('falha', 'time.host-nao-autorizado');
  const c = comandoDaPonte(time, token, env, opcoes.ponte);
  const inicio = Date.now();
  const r = spawnSync(c.comando, c.args, { input: c.input, env: c.env, timeout: time.timeout_ms, encoding: 'utf8',
    killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
  const latenciaMs = Date.now() - inicio;
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.signal) return vazia('falha', 'time.tempo-esgotado', latenciaMs);
  let saida: { ok?: boolean; motivo?: string; resposta?: Record<string, unknown> };
  try { saida = JSON.parse(String(r.stdout).trim().split('\n').pop() ?? ''); } catch { return vazia('falha', 'time.falha', latenciaMs); }
  if (!saida.ok) {
    const motivo = MOTIVOS.includes(String(saida.motivo)) ? saida.motivo as MotivoDoTime : 'time.falha';
    return vazia('falha', motivo, latenciaMs);
  }
  const resposta = saida.resposta ?? {};
  if (resposta.schema !== 'orkmind.team-memory-list/v1' || resposta.team_id !== time.team_id ||
      typeof resposta.tenant_id !== 'string' || !Array.isArray(resposta.records)) {
    return vazia('falha', 'time.resposta-invalida', latenciaMs);
  }
  let catalogo;
  try { catalogo = validarCatalogoDeMemoria(resposta.catalog as unknown[]); } catch { return vazia('falha', 'time.resposta-invalida', latenciaMs); }
  const registros: RegistroDeMemoria[] = [];
  let descartados = 0;
  for (const bruto of resposta.records as unknown[]) {
    try {
      const reg = validarRegistroDeMemoria(bruto, catalogo);
      if (reg.importance === 'mandatory' && reg.team_id === time.team_id) registros.push(reg); else descartados += 1;
    } catch { descartados += 1; }
  }
  return { estado: 'ok', motivo: null, tenantId: resposta.tenant_id, teamId: time.team_id, registros, descartados, latenciaMs };
}

/**
 * Decide se a fase lê o Time: só o GOAL de thread ligada a item do roadmap (`--roadmap RM-NNN`), fora do #Fast e
 * com `memory.team` declarado (decisão 11 da RM-121; o PLAN entra quando a página for atualizada). Fora disso não
 * há leitura nenhuma (e o prompt fica idêntico ao de antes da F6a).
 */
export function leituraDoTimeParaFase(manifesto: Pick<Manifesto, 'memory'>, thread: Pick<Thread, 'modo' | 'roadmap'>, fase: Fase,
  env: NodeJS.ProcessEnv, ler: typeof lerObrigatoriasDoTime = lerObrigatoriasDoTime): LeituraDoTime | undefined {
  if (!manifesto.memory?.team || fase !== 'GOAL' || !thread.roadmap || thread.modo === 'fast') return undefined;
  return ler(manifesto, env);
}

/** RM-121 F6a: o estado do Time para `ork memory status --json` e o doctor, sem conteúdo nem token. */
export interface EstadoDoTime {
  configurado: true;
  alcancavel: boolean;
  obrigatorias: number;
  descartados: number;
  motivo: MotivoDoTime | null;
}

export function estadoDoTime(manifesto: Pick<Manifesto, 'memory'>, env: NodeJS.ProcessEnv,
  ler: typeof lerObrigatoriasDoTime = lerObrigatoriasDoTime): EstadoDoTime | undefined {
  if (!manifesto.memory?.team) return undefined;
  const r = ler(manifesto, env);
  return { configurado: true, alcancavel: r.estado === 'ok', obrigatorias: r.registros.length, descartados: r.descartados,
    motivo: r.motivo };
}
