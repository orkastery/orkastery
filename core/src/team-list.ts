/**
 * RM-121 F6a: lê as memórias obrigatórias de cada time do projeto, por `memory.list`. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`.
 *
 * Cada time recebe um pedido, um depois do outro, no `orkmind` do destino dele. O pedido não passa pela fila, e uma falha
 * não é repetida. O que falta num time vira motivo e não impede os outros. O resultado de cada time fica na pasta do
 * usuário, só com a hora, as quantidades e o motivo.
 *
 * Este módulo não decide em qual fase, modo ou item a leitura acontece.
 */
import { createHash, randomUUID } from 'node:crypto';
import { canonical } from './company-brain-contract';
import type { Locale } from './locale';
import { procurarSegredos } from './policies';
import { remotoDoProjeto } from './projeto-alvo';
import { AdesaoRedeEmpresa, adesaoRedeEmpresa } from './rede-empresa-config';
import { projetoNaInscricao } from './rede-empresa-projeto';
import { DestinoDoTime, lerDestinos, personIdDaInscricao } from './team-destination';
import { hashDoPedido, montarPedido } from './team-identity-contract';
import { MaquinaDoTime, lerChaveDaMaquina } from './team-identity-machine';
import { LeituraDoTime, TimeLido, memoriaConfere } from './team-list-contract';
import { aplicarLimites, escreverMemoria } from './team-prompt';
import { gravarNaPastaDoTime, lerDaPastaDoTime } from './team-queue';
import type { PedidoLido } from './team-review-contract';
import { PRAZO_DO_ORKMIND_MS, enviarAoOrkmind } from './team-transport';
import type { Manifesto } from './types';

/** Quanto a leitura de todos os times pode demorar. Cada time tem, no máximo, `PRAZO_DO_ORKMIND_MS`. */
export const PRAZO_DA_LEITURA_MS = 30_000;
export const CONTRATO_DA_LEITURA_GUARDADA = 'ork.time-leitura/v1' as const;
const LIMITE_DA_LEITURA_GUARDADA = 4 * 1024;

/** `unexpected` é o erro que o `ork` não previu. A mensagem dele nunca é mostrada, porque pode ter caminho ou conexão. */
export type MotivoDaLeitura = 'memory.list.item-mismatch' | 'memory.list.item-secret' | 'memory.list.unexpected';

const MOTIVO = /^memory\.[a-z0-9.-]{1,190}$/;
/** O motivo tipado do erro ou, sem um, o do erro que não foi previsto. */
function motivoDoErro(e: unknown): string {
  const imprevisto: MotivoDaLeitura = 'memory.list.unexpected';
  return e instanceof Error && MOTIVO.test(e.message) ? e.message : imprevisto;
}

type Projeto = { raiz: string; manifesto: Pick<Manifesto, 'forja'> };

/** A inscrição do destino inclui o projeto? A que não existe, ou não pode ser lida, vale como sim: é uma falta a dizer. */
function incluiOProjeto({ inscricaoId }: DestinoDoTime, remoto: string, forja: Manifesto['forja'], env: NodeJS.ProcessEnv): boolean {
  let adesao: AdesaoRedeEmpresa | null;
  try { adesao = adesaoRedeEmpresa(inscricaoId, env); } catch { return true; }
  return adesao === null || projetoNaInscricao(adesao, remoto, forja);
}

/** Todos os destinos, na ordem em que são lidos. Sem o remoto `origin`, o projeto não está em nenhuma inscrição. */
function destinosDoProjeto({ raiz, manifesto }: Projeto, env: NodeJS.ProcessEnv): { destino: DestinoDoTime; noProjeto: boolean }[] {
  const destinos = lerDestinos(env);
  const remoto = destinos.length > 0 ? remotoDoProjeto(raiz, 'origin') : null;
  return destinos.map((destino) => ({ destino, noProjeto: remoto !== null && incluiOProjeto(destino, remoto, manifesto.forja, env) }));
}

/** Quem pede, pela inscrição e pela chave desta máquina. A falta de uma delas é um erro com motivo. */
const identidadeNoTime = ({ inscricaoId }: DestinoDoTime, env: NodeJS.ProcessEnv): { personId: string; maquina: MaquinaDoTime } =>
  ({ personId: personIdDaInscricao(inscricaoId, env), maquina: lerChaveDaMaquina(env) });

export interface SituacaoDoTime {
  destino: DestinoDoTime;
  /** A inscrição inclui o projeto. A que não existe mais também conta, com o motivo. */
  noProjeto: boolean;
  /** O que falta nesta máquina para ler o time. Fora do projeto, sempre nulo. */
  motivo: string | null;
}

/** A situação de cada time configurado, sem chamar o `orkmind`. O arquivo de destinos danificado é erro, com o motivo dele. */
export function situacaoDosTimes(projeto: Projeto, env: NodeJS.ProcessEnv = process.env): SituacaoDoTime[] {
  return destinosDoProjeto(projeto, env).map(({ destino, noProjeto }) => {
    if (!noProjeto) return { destino, noProjeto, motivo: null };
    try { identidadeNoTime(destino, env); return { destino, noProjeto, motivo: null }; }
    catch (e) { return { destino, noProjeto, motivo: motivoDoErro(e) }; }
  });
}

/**
 * O segredo é procurado no texto como veio e no texto como sai no bloco, porque um não substitui o outro: a marca separa
 * o nome do valor que está na linha seguinte, e um espaço invisível só vira código no bloco.
 */
function temSegredo(memoria: PedidoLido, lingua: Locale): boolean {
  const { title, content } = memoria.request.payload;
  if ([title, content].some((texto) => procurarSegredos(texto).length > 0)) return true;
  return procurarSegredos(escreverMemoria(memoria, lingua)).length > 0;
}

/** Da aprovação mais nova para a mais antiga. No mesmo segundo, pelo hash do pedido, que é a ordem da instância. */
function naOrdem(memorias: PedidoLido[]): PedidoLido[] {
  const chaves = new Map(memorias.map((m) => [m, { em: m.decision!.decided_at, hash: hashDoPedido(m.request) }]));
  return [...memorias].sort((a, b) => {
    const da = chaves.get(a)!, db = chaves.get(b)!;
    if (da.em !== db.em) return da.em > db.em ? -1 : 1;
    return da.hash < db.hash ? -1 : 1;
  });
}

export interface OpcoesDaLeitura extends Projeto {
  /** A língua do prompt, que é a do texto do bloco. */
  lingua: Locale;
  env?: NodeJS.ProcessEnv;
  relogio?: () => Date;
  enviar?: typeof enviarAoOrkmind;
}

export interface LeituraFeita extends LeituraDoTime {
  /** Quando a leitura terminou, em ISO. É a hora do resultado guardado. */
  lidaEm: string;
  /** As que cabem nas 50 memórias e nos 40.000 caracteres. O limite do prompt inteiro é de quem o monta. */
  entraram: PedidoLido[];
  /** O resultado de todos os times foi gravado. Quando não foi, o `ork memory status` pode mostrar uma leitura anterior. */
  guardada: boolean;
}

/**
 * Lê as obrigatórias dos times do projeto e guarda o resultado de cada um. Nunca lança: o que falta sai em `times`, com o
 * motivo, ou em `faltas`, quando não é de um time.
 */
export function lerObrigatoriasDoTime(opcoes: OpcoesDaLeitura): LeituraFeita {
  const { lingua, env = process.env, relogio = () => new Date(), enviar = enviarAoOrkmind } = opcoes;
  const memorias: PedidoLido[] = [], times: TimeLido[] = [], faltas: string[] = [];
  const comecou = relogio().getTime();

  const lerUmTime = (destino: DestinoDoTime): { aceitas: PedidoLido[]; time: TimeLido } => {
    const { tenantId, timeId } = destino, importancias = ['mandatory'] as const;
    const pedido = montarPedido({
      requestId: randomUUID(), tenantId, teamId: timeId, ...identidadeNoTime(destino, env), hora: relogio(),
      operacao: 'memory.list', payload: { importance: [...importancias] },
    });
    const restam = PRAZO_DA_LEITURA_MS - (relogio().getTime() - comecou);
    // Para o `spawnSync`, prazo zero é prazo nenhum.
    if (restam <= 0) throw new Error('memory.transport.timeout');
    const resposta = enviar(Buffer.from(canonical(pedido), 'utf8'), destino, { env, prazoMs: Math.min(PRAZO_DO_ORKMIND_MS, restam) });
    if (resposta.tipo !== 'ok') throw new Error(resposta.motivo);
    const { total, items } = resposta.memorias!;
    const conferidas = items.filter((memoria) => memoriaConfere(memoria, { tenantId, teamId: timeId, importancias }));
    const aceitas = conferidas.filter((memoria) => !temSegredo(memoria, lingua));
    return { aceitas, time: { tenantId, timeId, motivo: null, total,
      naoConferem: items.length - conferidas.length, comSegredo: conferidas.length - aceitas.length } };
  };

  try {
    for (const { destino, noProjeto } of destinosDoProjeto(opcoes, env)) {
      if (!noProjeto) continue;
      try {
        const { aceitas, time } = lerUmTime(destino);
        memorias.push(...aceitas);
        times.push(time);
      } catch (e) {
        const { tenantId, timeId } = destino;
        times.push({ tenantId, timeId, motivo: motivoDoErro(e), total: 0, naoConferem: 0, comSegredo: 0 });
      }
    }
  } catch (e) { faltas.push(motivoDoErro(e)); }

  const leitura = { memorias: naOrdem(memorias), times, faltas }, lidaEm = relogio().toISOString();
  const entraram = aplicarLimites(leitura.memorias, lingua);
  return { ...leitura, lidaEm, entraram, guardada: guardarLeitura(leitura, entraram, lidaEm, env) };
}

/** O resultado da última leitura de um time. Os números são 0 quando ela falhou e, sem falha, os quatro últimos somam `total`. */
export interface LeituraGuardada {
  tenantId: string; timeId: string; lidaEm: string; motivo: string | null;
  total: number; entraram: number; naoCouberam: number; naoConferem: number; comSegredo: number;
}

/** Os ids aceitam barra e dois-pontos, então o nome do arquivo sai do hash do par, como o do catálogo. */
const arquivoDaLeitura = ({ tenantId, timeId }: Pick<DestinoDoTime, 'tenantId' | 'timeId'>): string =>
  `leitura-${createHash('sha256').update(JSON.stringify([tenantId, timeId])).digest('hex').slice(0, 32)}.json`;

/**
 * Grava o resultado de cada time lido. `entraram` são as memórias que ficaram depois dos limites, e quem monta o prompt
 * chama de novo quando ele deixa mais alguma fora. Uma falha num time não impede os outros, e a volta diz se tudo foi gravado.
 */
export function guardarLeitura({ times }: LeituraDoTime, entraram: readonly PedidoLido[], lidaEm: string,
  env: NodeJS.ProcessEnv = process.env): boolean {
  let gravou = true;
  for (const { tenantId, timeId, motivo, total, naoConferem, comSegredo } of times) {
    const doTime = entraram.filter(({ request }) => request.tenant_id === tenantId && request.team_id === timeId).length;
    const resultado: LeituraGuardada = { tenantId, timeId, lidaEm, motivo, total, entraram: doTime,
      naoCouberam: total - doTime - naoConferem - comSegredo, naoConferem, comSegredo };
    try { gravarNaPastaDoTime(arquivoDaLeitura(resultado), `${JSON.stringify({ contrato: CONTRATO_DA_LEITURA_GUARDADA, ...resultado })}\n`, env); }
    catch { gravou = false; }
  }
  return gravou;
}

const CAMPOS_GUARDADOS = ['contrato', 'tenantId', 'timeId', 'lidaEm', 'motivo', 'total', 'entraram', 'naoCouberam', 'naoConferem', 'comSegredo'];
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const ehHora = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

function ehLeituraGuardada(v: unknown): v is LeituraGuardada {
  if (!ehObjeto(v) || Object.keys(v).sort().join() !== [...CAMPOS_GUARDADOS].sort().join()) return false;
  const { total, entraram, naoCouberam, naoConferem, comSegredo, motivo } = v;
  const partes = [entraram, naoCouberam, naoConferem, comSegredo] as number[];
  if (![total, ...partes].every((n) => Number.isSafeInteger(n) && (n as number) >= 0)) return false;
  if (motivo !== null && !(typeof motivo === 'string' && MOTIVO.test(motivo) && total === 0)) return false;
  return v.contrato === CONTRATO_DA_LEITURA_GUARDADA && ehHora(v.lidaEm) && partes.reduce((a, b) => a + b, 0) === total;
}

/** A última leitura deste time, sem chamar o `orkmind`. Arquivo inseguro, danificado ou de outro time vale como nenhuma. */
export function leituraGuardada(destino: Pick<DestinoDoTime, 'tenantId' | 'timeId'>, env: NodeJS.ProcessEnv = process.env): LeituraGuardada | null {
  try {
    const v: unknown = JSON.parse(lerDaPastaDoTime(arquivoDaLeitura(destino), LIMITE_DA_LEITURA_GUARDADA, env) ?? 'null');
    if (!ehLeituraGuardada(v) || v.tenantId !== destino.tenantId || v.timeId !== destino.timeId) return null;
    const { tenantId, timeId, lidaEm, motivo, total, entraram, naoCouberam, naoConferem, comSegredo } = v;
    return { tenantId, timeId, lidaEm, motivo, total, entraram, naoCouberam, naoConferem, comSegredo };
  } catch { return null; }
}
