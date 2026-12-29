/**
 * RM-121 F4: as candidatas a memória do time e o texto que elas sugerem.
 *
 * Uma candidata é o que o `ork` já gravou na thread: decisão registrada, decisão fechada ou a justificativa de uma nota
 * dada por uma pessoa. A decisão só aparece depois do fim da fase. Nada é gravado quando a fase termina, e ler as
 * candidatas não grava nada.
 *
 * O texto sai de `ledger.jsonl`, `thread.json` e `handoff.json`, que existem com a memória local em `files` e em
 * `orkmind`. O OrkMind local não é lido. Na pasta do usuário só fica o id de cada candidata dispensada, com a data.
 */
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { caminhoHandoff } from './handoff';
import type { DecisaoInformada } from './hitl-contract';
import { TIPOS_DE_EVENTO, caminhoLedger, ehEnsaio, lerLedger } from './ledger';
import { textosDaMarcacao } from './locale-marcacao-ao-time';
import { pastaDoUsuario } from './maquina';
import { notaHumanaRegistrada } from './master';
import { JANELA_DAS_DECISOES_MS } from './pulse';
import { lerDestinos } from './team-destination';
import {
  FonteDoRascunho, OpcoesDaMarcacao, OrigemDoRascunho, Rascunho, RecusaDaMarcacao, apagarRascunho, comTravaDosRascunhos,
  listarRascunhos,
} from './team-draft';
import { gravarNaPastaDoTime, lerDaPastaDoTime } from './team-queue';
import { dirThread, lerThread, listarIds } from './thread';
import { FASES, Fase, Handoff, ItemInline } from './types';
import { lerJson } from './util';

export const ARQUIVO_DAS_CANDIDATAS = 'candidatas.json';
export const CONTRATO_DAS_CANDIDATAS = 'ork.time-candidatas/v1' as const;
const LIMITE_DAS_CANDIDATAS = 2 * 1024 * 1024;
const LIMITE_DO_TITULO = 160;
const RETICENCIAS = '...';

export type MotivoDaCandidata = 'memory.candidate.missing' | 'memory.candidate.project-missing';

export interface Candidata {
  /** Os 12 primeiros dígitos do SHA-256 de projeto, thread, tipo e referência. */
  id: string;
  tipo: Extract<OrigemDoRascunho['tipo'], 'decisao' | 'decisao-fechada' | 'licao'>;
  thread: string; fase: Fase;
  /** O id do pedido, o id da decisão fechada ou a fase `MASTER`. */
  referencia: string;
  /** Quando a decisão foi tomada ou a nota foi dada. */
  em: string;
  /** Quando ela virou candidata. É a data que a janela confere. */
  desde: string;
  titulo: string; conteudo: string;
}

export interface OpcoesDasCandidatas {
  env?: NodeJS.ProcessEnv; relogio?: () => Date;
  /** Com ela, todas as candidatas da thread. Sem ela, as dos últimos 7 dias em todas as threads. */
  thread?: string;
  fase?: Fase;
}

const recusar = (motivo: MotivoDaCandidata): never => { throw new Error(motivo); };
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A raiz do projeto, para o comando que não funciona fora de um. */
export const exigirProjeto = (raiz: string | null): string => raiz ?? recusar('memory.candidate.project-missing');

/* ------------------------------------------------------------------ texto */

/** A primeira linha do texto. Acima do limite do contrato, é cortada num espaço e termina em reticências. */
function tituloSugerido(texto: string): string {
  const linha = texto.trim().split(/\r?\n/, 1)[0].trim(), caracteres = [...linha];
  if (caracteres.length <= LIMITE_DO_TITULO) return linha;
  const cabem = LIMITE_DO_TITULO - RETICENCIAS.length;
  // Um caractere a mais diz se a última palavra terminou no limite.
  const corte = caracteres.slice(0, cabem + 1).join('').search(/\s\S*$/);
  return `${corte > 0 ? linha.slice(0, corte).trimEnd() : caracteres.slice(0, cabem).join('')}${RETICENCIAS}`;
}

/* ---------------------------------------------------------------- leitura */

/** Quando o ledger mudou pela última vez, em milissegundos. Sem ledger, zero. */
const ledgerMudouEm = (raiz: string, thread: string): number =>
  fs.statSync(caminhoLedger(dirThread(raiz, thread)), { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Todas as candidatas de uma thread, por fase e data, com as dispensadas e as já usadas. */
function candidatasDaThread(raiz: string, id: string): Candidata[] {
  const thread = lerThread(raiz, id), eventos = lerLedger(dirThread(raiz, id)).filter((e) => !ehEnsaio(e));
  // A thread fechada vale como fim de todas as fases.
  const fechadaEm = thread.status === 'fechada'
    ? thread.score?.avaliadoEm ?? thread.fechamentoAdmin?.fechadoEm ?? thread.atualizadaEm : undefined;
  const fins = eventos.flatMap((e, ordem) => e.tipo === 'phase_result' && e.classificacao === 'fase_concluida'
    ? [{ ordem, fase: e.fase as Fase, em: e.ts }] : []);
  const revertidas = new Set(eventos.map((e) => e.reverte));
  const candidatas: Candidata[] = [];
  const incluir = (c: Omit<Candidata, 'id' | 'thread' | 'titulo'>, titulo: string): void => {
    const partes = [thread.projeto.name, thread.id, c.tipo, c.referencia];
    candidatas.push({ id: createHash('sha256').update(JSON.stringify(partes)).digest('hex').slice(0, 12), thread: thread.id, ...c,
      titulo: tituloSugerido(titulo) });
  };

  eventos.forEach((e, ordem) => {
    const pedido = e.pedido as DecisaoInformada | undefined;
    if (e.tipo !== TIPOS_DE_EVENTO.decisaoAutonoma || pedido?.classe !== 'decidido') return;
    const desde = fins.find((fim) => fim.ordem > ordem && fim.fase === pedido.fase)?.em ?? fechadaEm;
    if (!desde || revertidas.has(pedido.id)) return;
    const { decidido, porque, comoMudar } = pedido;
    incluir({ tipo: 'decisao', fase: pedido.fase, referencia: pedido.id, em: e.ts, desde,
      conteudo: textosDaMarcacao().conteudoDaDecisao(decidido, porque, comoMudar) }, decidido);
  });
  for (const decisao of thread.decisoes ?? []) {
    if (!decisao?.locked) continue;
    // A decisão fechada não diz a fase dela: vale a primeira que terminou depois.
    const fim = fins.find(({ em }) => Date.parse(em) >= Date.parse(decisao.decididaEm)), desde = fim?.em ?? fechadaEm;
    if (!desde) continue;
    incluir({ tipo: 'decisao-fechada', fase: fim?.fase ?? thread.faseAtual, referencia: decisao.id, em: decisao.decididaEm, desde,
      conteudo: decisao.texto }, decisao.texto);
  }
  if (thread.score && notaHumanaRegistrada(thread)) {
    const { justificativa, avaliadoEm } = thread.score;
    incluir({ tipo: 'licao', fase: 'MASTER', referencia: 'MASTER', em: avaliadoEm, desde: avaliadoEm, conteudo: justificativa }, justificativa);
  }
  return candidatas.sort((a, b) => FASES.indexOf(a.fase) - FASES.indexOf(b.fase) || Date.parse(a.em) - Date.parse(b.em));
}

interface Dispensada { id: string; em: string }

/** As dispensadas. Arquivo que falta, inseguro ou danificado vale como nenhuma. */
function lerDispensadas(env: NodeJS.ProcessEnv): Dispensada[] {
  try {
    const v: unknown = JSON.parse(lerDaPastaDoTime(ARQUIVO_DAS_CANDIDATAS, LIMITE_DAS_CANDIDATAS, env) ?? 'null');
    if (!ehObjeto(v) || v.contrato !== CONTRATO_DAS_CANDIDATAS || !Array.isArray(v.dispensadas)) return [];
    return v.dispensadas.filter((d): d is Dispensada => ehObjeto(d) && typeof d.id === 'string' && typeof d.em === 'string');
  } catch { return []; }
}

/** Os ids que não voltam: os dispensados e os que já são rascunho ou recibo. */
const idsForaDaLista = (env: NodeJS.ProcessEnv): Set<string | null | undefined> => new Set([
  ...lerDispensadas(env).map(({ id }) => id),
  ...listarRascunhos(env).map(({ rascunho, recibo }) => (rascunho ?? recibo)?.origem.candidata),
]);

/**
 * As candidatas, por thread, fase e data. Sem a thread, o ledger que não mudou nos últimos 7 dias não é lido, porque o
 * fim da fase e o da thread são gravados nele.
 */
export function lerCandidatas(raiz: string, opcoes: OpcoesDasCandidatas = {}): Candidata[] {
  const { env = process.env, relogio = () => new Date(), thread, fase } = opcoes;
  const fora = idsForaDaLista(env), inicio = relogio().getTime() - JANELA_DAS_DECISOES_MS;
  const lidas = thread !== undefined ? candidatasDaThread(raiz, thread)
    : listarIds(raiz).filter((id) => ledgerMudouEm(raiz, id) >= inicio).flatMap((id) => candidatasDaThread(raiz, id))
      .filter(({ desde }) => Date.parse(desde) >= inicio);
  return lidas.filter((c) => !fora.has(c.id) && (fase === undefined || c.fase === fase));
}

/** A candidata com este id, de qualquer data. O id não diz a thread, então as que mudaram por último são lidas antes. */
function acharCandidata(raiz: string, id: string, env: NodeJS.ProcessEnv): Candidata | undefined {
  if (idsForaDaLista(env).has(id)) return undefined;
  const threads = listarIds(raiz).map((thread) => ({ thread, em: ledgerMudouEm(raiz, thread) })).sort((a, b) => b.em - a.em);
  for (const { thread } of threads) {
    const achada = candidatasDaThread(raiz, thread).find((c) => c.id === id);
    if (achada) return achada;
  }
  return undefined;
}

/* ----------------------------------------------------------------- fontes */

/** O texto e a origem que uma candidata dá ao rascunho. */
export function fonteDaCandidata(raiz: string, id: string, env: NodeJS.ProcessEnv = process.env): FonteDoRascunho {
  const achada = acharCandidata(raiz, id, env);
  if (!achada) throw new RecusaDaMarcacao('memory.draft.source-missing', { causa: 'candidata' });
  const { tipo, thread, referencia, titulo, conteudo } = achada;
  return { origem: { tipo, thread, referencia, candidata: id }, titulo, conteudo };
}

/** Os itens que o último handoff da thread leva inteiros. */
function itensDoHandoff(raiz: string, thread: string): ItemInline[] {
  const caminho = caminhoHandoff(raiz, thread);
  try {
    return lerJson<Handoff>(caminho).inline.filter((i) => [i?.id, i?.titulo, i?.conteudo].every((v) => typeof v === 'string'));
  } catch { throw new RecusaDaMarcacao('memory.draft.source-missing', { causa: 'handoff' }); }
}

/** O texto e a origem que um item de handoff dá ao rascunho. Sem `item`, o handoff precisa ter um só. */
export function fonteDoHandoff(raiz: string, thread: string, item?: string): FonteDoRascunho {
  const itens = itensDoHandoff(raiz, thread);
  if (item === undefined && itens.length > 1) {
    throw new RecusaDaMarcacao('memory.draft.source-ambiguous', { itens: itens.map(({ id, titulo }) => ({ id, titulo })) });
  }
  const escolhido = item === undefined ? itens[0] : itens.find(({ id }) => id === item);
  if (!escolhido) throw new RecusaDaMarcacao('memory.draft.source-missing', { causa: 'item' });
  return { origem: { tipo: 'handoff', thread, referencia: escolhido.id, candidata: null },
    titulo: tituloSugerido(escolhido.titulo), conteudo: escolhido.conteudo };
}

/* --------------------------------------------------------------- dispensa */

/** Guarda só o id e a data. Quem chama segura a trava dos rascunhos. */
function gravarDispensa(id: string, { env = process.env, relogio = () => new Date() }: OpcoesDaMarcacao): void {
  const dispensadas = lerDispensadas(env);
  if (dispensadas.some((d) => d.id === id)) return;
  const conteudo = { contrato: CONTRATO_DAS_CANDIDATAS, dispensadas: [...dispensadas, { id, em: relogio().toISOString() }] };
  gravarNaPastaDoTime(ARQUIVO_DAS_CANDIDATAS, `${JSON.stringify(conteudo, null, 2)}\n`, env);
}

/** Tira a candidata da lista, e ela não volta. */
export function dispensarCandidata(raiz: string, id: string, opcoes: OpcoesDaMarcacao = {}): Candidata {
  const { env = process.env } = opcoes;
  const candidata = acharCandidata(raiz, id, env) ?? recusar('memory.candidate.missing');
  // A trava fica na pasta do usuário, que pode ainda não existir.
  fs.mkdirSync(pastaDoUsuario(env), { recursive: true, mode: 0o700 });
  comTravaDosRascunhos(opcoes, () => gravarDispensa(id, opcoes));
  return candidata;
}

/** Apaga o rascunho e dispensa a candidata dele. Devolve o mesmo que `apagarRascunho`. */
export const apagarMemoria = (id: string, opcoes: OpcoesDaMarcacao = {}): Rascunho | null =>
  apagarRascunho(id, opcoes, (rascunho) => {
    if (rascunho?.origem.candidata) gravarDispensa(rascunho.origem.candidata, opcoes);
  });

/* ------------------------------------------------------------------ aviso */

/** Só a contagem e o comando que lista. O título fica fora. */
export interface AvisoDeCandidatas { quantas: number; threads: number; comando: string }

/** O aviso de que há candidatas. Sem destino de time, nada é lido. Sem destino ou sem candidata, `null`. */
export function avisoDeCandidatas(raiz: string,
  opcoes: OpcoesDasCandidatas & { ler?: typeof lerCandidatas } = {}): AvisoDeCandidatas | null {
  const { env = process.env, thread, ler = lerCandidatas } = opcoes;
  if (lerDestinos(env).length === 0) return null;
  const candidatas = ler(raiz, opcoes);
  if (candidatas.length === 0) return null;
  return { quantas: candidatas.length, threads: new Set(candidatas.map((c) => c.thread)).size,
    comando: ['ork memory time candidatas', ...(thread === undefined ? [] : [thread])].join(' ') };
}
