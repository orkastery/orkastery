/**
 * RM-121 F4: o rascunho de uma memória do time, antes de o builder confirmar.
 *
 * O rascunho fica em `time/rascunhos/<id>.json`, na pasta do usuário, e guarda só o que o builder escolheu. Pessoa,
 * máquina e perfil são lidos a cada conferência. `criarRascunho` e `mudarRascunho` montam o registro inteiro e o conferem
 * antes de gravar: uma recusa não grava nada. O texto pode vir de uma fonte da thread, que `team-candidates.ts` lê e
 * entrega como dados.
 *
 * Depois do envio, o recibo da confirmação fica no lugar do rascunho, no mesmo arquivo, sem título nem conteúdo.
 *
 * Nada aqui põe memória na fila, e nenhum campo do arquivo vale como confirmação.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pastaDoUsuario } from './maquina';
import { procurarSegredos } from './policies';
import { catalogoGuardado, lerCatalogoDoTime } from './team-catalog';
import { OpcoesDaEntrega, perfilGuardado } from './team-delivery';
import { DestinoDoTime, escolherDestino, personIdDaInscricao } from './team-destination';
import { PASTA_DO_TIME, lerChaveDaMaquina } from './team-identity-machine';
import {
  CAMADAS, IMPORTANCIAS, Importancia, ItemDoCatalogo, ReferenciaDoCatalogo, RegistroDeMemoria, TIPOS_DO_CATALOGO, TagDeCamada,
  validarRegistroDeMemoria,
} from './team-memory-contract';
import { gravarArquivoDoRascunho, idsDosRascunhos, lerArquivoDoRascunho, removerArquivoDoRascunho } from './team-queue';
import { ErroDaTravaPortatil, adquirirTravaPortatil } from './trava-portatil';

export const CONTRATO_DO_RASCUNHO = 'ork.time-rascunho/v1' as const;
export const CONTRATO_DO_RECIBO = 'ork.time-confirmacao/v1' as const;
/** Por onde a pessoa respondeu. */
export const ROTAS_DA_CONFIRMACAO = ['terminal', 'dialogo'] as const;
export const TIPOS_DE_ORIGEM = ['texto', 'decisao', 'decisao-fechada', 'licao', 'handoff'] as const;
const ESPERA_DA_TRAVA_MS = 20_000;

export type MotivoDoRascunho =
  | 'memory.draft.missing'
  | 'memory.draft.unreadable'
  | 'memory.draft.secret'
  | 'memory.draft.source-missing'
  | 'memory.draft.source-ambiguous'
  | 'memory.draft.uncertain'
  | 'memory.draft.sent';

/** De onde veio o texto. Em `texto`, os outros campos são nulos. */
export interface OrigemDoRascunho {
  tipo: typeof TIPOS_DE_ORIGEM[number]; thread: string | null; referencia: string | null; candidata: string | null;
}
/** O texto sugerido por uma decisão, uma lição ou um handoff. O que o builder escreve troca a sugestão. */
export interface FonteDoRascunho { origem: OrigemDoRascunho; titulo: string; conteudo: string }
/** O pedido guardado antes de entrar na fila, para que a repetição depois de uma queda leve os mesmos bytes. */
export interface EnvioDoRascunho { requestId: string; criadoEm: string; registroSha256: string }

export interface Rascunho {
  /** É também o `id` do registro. */
  id: string;
  criadoEm: string; mudadoEm: string; tenantId: string; timeId: string;
  titulo: string; conteudo: string; importancia: Importancia; contexto: ReferenciaDoCatalogo; tags: TagDeCamada[];
  origem: OrigemDoRascunho; envio: EnvioDoRascunho | null;
}

/** O registro do que foi confirmado e posto na fila. O id da memória é o nome do arquivo. */
export interface ReciboDaConfirmacao {
  requestId: string; requestHash: string; registroSha256: string;
  destinos: Pick<DestinoDoTime, 'tenantId' | 'timeId'>[];
  rota: typeof ROTAS_DA_CONFIRMACAO[number]; confirmadoEm: string; origem: OrigemDoRascunho;
}

/** O que o builder escolhe. Os valores chegam sem conferência, e o contrato da F1 diz qual está errado ou falta. */
export interface CamposDaMarcacao {
  tenantId?: string; timeId?: string; titulo?: unknown; conteudo?: unknown; importancia?: unknown; contexto?: unknown; tags?: unknown;
}

export type OpcoesDaMarcacao = Pick<OpcoesDaEntrega, 'env' | 'relogio' | 'enviar' | 'esperarTravaMs' | 'injecao'>;

type CampoDeTexto = 'title' | 'content';
/** Onde está o segredo e de que tipo é. O valor nunca entra aqui. */
export interface SegredoNoTexto { campo: CampoDeTexto; tipo: string; linha: number }

/** Um item de handoff que pode ser escolhido. */
export interface ItemDaFonte { id: string; titulo: string }

/**
 * Recusa que diz mais que o motivo: `causa` é o campo errado, o que falta ou o motivo da falha de baixo; `memoria`, o id
 * num lote; e `itens`, os que o handoff tem.
 */
export class RecusaDaMarcacao extends Error {
  constructor(motivo: string,
    readonly detalhes: { causa?: string; segredos?: SegredoNoTexto[]; memoria?: string; itens?: ItemDaFonte[] }) { super(motivo); }
}

type MotivoUsadoAqui = MotivoDoRascunho | 'memory.confirmation.busy' | 'memory.queue.insecure' | 'memory.identity.profile-missing';
const recusar = (motivo: MotivoUsadoAqui): never => { throw new Error(motivo); };
const mensagemDe = (e: unknown): string => (e instanceof Error ? e.message : '');
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const comEstasChaves = (v: unknown, chaves: readonly string[]): v is Record<string, unknown> =>
  ehObjeto(v) && Object.keys(v).sort().join() === [...chaves].sort().join();
const umDe = (valores: readonly string[], v: unknown): boolean => typeof v === 'string' && valores.includes(v);
const textoOuNulo = (v: unknown): boolean => v === null || (typeof v === 'string' && v !== '');
const ehData = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

/** U+0000 ou surrogate sem par. O contrato da identidade os recusa ao assinar, e o segundo nem chegaria inteiro ao disco. */
const TEXTO_PROIBIDO = /[\0\p{Surrogate}]/u;

/* ------------------------------------------------------------ conferência */

/** O campo de texto que a F1 recusa, quando o resto do registro está certo. */
function textoRecusado(registro: Record<string, unknown>, itens: readonly ItemDoCatalogo[]): CampoDeTexto | undefined {
  const passa = (textos: Partial<Record<CampoDeTexto, unknown>>): boolean => {
    try { validarRegistroDeMemoria({ ...registro, title: 'x', content: 'x', ...textos }, itens); return true; }
    catch { return false; }
  };
  return passa({}) ? (['title', 'content'] as const).find((campo) => !passa({ [campo]: registro[campo] })) : undefined;
}

/**
 * O registro que seria assinado agora, com a pessoa, a máquina e o perfil deste momento. Recusa segredo, texto que não
 * pode ser assinado e tudo o que a F1 recusa.
 */
export function montarRegistro(rascunho: CamposDaMarcacao & { id: string }, destino: DestinoDoTime,
  itens: readonly ItemDoCatalogo[], env: NodeJS.ProcessEnv = process.env): RegistroDeMemoria {
  const registro = {
    schema: 'orkmind.team-memory-record/v1', tenant_id: destino.tenantId, id: rascunho.id, title: rascunho.titulo,
    content: rascunho.conteudo, layer_tags: rascunho.tags, team_id: destino.timeId,
    // A F1 diz que o campo falta quando ele é nulo, e não quando é `undefined`.
    importance: rascunho.importancia ?? null, context: rascunho.contexto ?? null,
    author: {
      person_id: personIdDaInscricao(destino.inscricaoId, env), machine_id: lerChaveDaMaquina(env).machineId,
      profile: perfilGuardado(destino, env) ?? recusar('memory.identity.profile-missing'),
    },
  };
  const segredos: SegredoNoTexto[] = [];
  for (const campo of ['title', 'content'] as const) {
    const texto = registro[campo];
    if (typeof texto !== 'string') continue;
    segredos.push(...procurarSegredos(texto).map(({ nome, linha }) => ({ campo, tipo: nome, linha })));
    if (TEXTO_PROIBIDO.test(texto)) throw new RecusaDaMarcacao('memory.identity.text-invalid', { causa: campo });
  }
  if (segredos.length > 0) throw new RecusaDaMarcacao('memory.draft.secret', { segredos });
  try { return validarRegistroDeMemoria(registro, itens); }
  catch (e) {
    const causa = mensagemDe(e) === 'memory.record.invalid' ? textoRecusado(registro, itens) : undefined;
    throw causa ? new RecusaDaMarcacao('memory.record.invalid', { causa }) : e;
  }
}

/** O catálogo guardado. A instância só é chamada quando falta um. */
function catalogoParaMarcar(destino: DestinoDoTime, opcoes: OpcoesDaMarcacao): ItemDoCatalogo[] {
  const { env = process.env } = opcoes, guardado = catalogoGuardado(destino, env);
  if (guardado) return guardado.itens;
  // Sem inscrição ou sem chave, a recusa é a delas, e não a do catálogo.
  personIdDaInscricao(destino.inscricaoId, env);
  lerChaveDaMaquina(env);
  try { return lerCatalogoDoTime(destino, opcoes).itens; }
  catch (e) {
    const causa = mensagemDe(e);
    throw causa.startsWith('memory.') ? new RecusaDaMarcacao('memory.catalog.missing', { causa }) : e;
  }
}

/** Confere tudo e devolve os campos como o contrato os aceitou. */
function conferir(rascunho: CamposDaMarcacao & { id: string }, opcoes: OpcoesDaMarcacao) {
  const { env = process.env } = opcoes;
  const destino = escolherDestino({ tenantId: rascunho.tenantId, timeId: rascunho.timeId }, env);
  const registro = montarRegistro(rascunho, destino, catalogoParaMarcar(destino, opcoes), env);
  return { tenantId: registro.tenant_id, timeId: registro.team_id, titulo: registro.title, conteudo: registro.content,
    importancia: registro.importance, contexto: registro.context, tags: registro.layer_tags };
}

/* ---------------------------------------------------------------- arquivo */

const ehReferencia = (v: unknown): boolean =>
  comEstasChaves(v, ['kind', 'id']) && umDe(TIPOS_DO_CATALOGO, v.kind) && typeof v.id === 'string';
const ehTag = (v: unknown): boolean => comEstasChaves(v, ['layer', 'context']) && umDe(CAMADAS, v.layer) && ehReferencia(v.context);
const ehOrigem = (v: unknown): boolean => comEstasChaves(v, ['tipo', 'thread', 'referencia', 'candidata']) &&
  umDe(TIPOS_DE_ORIGEM, v.tipo) && [v.thread, v.referencia, v.candidata].every(v.tipo === 'texto' ? (c) => c === null : textoOuNulo);
const ehSha256 = (v: unknown): boolean => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const ehEnvio = (v: unknown): boolean => v === null || (comEstasChaves(v, ['requestId', 'criadoEm', 'registroSha256']) &&
  typeof v.requestId === 'string' && ehData(v.criadoEm) && ehSha256(v.registroSha256));
const ehDestinoDoRecibo = (v: unknown): boolean =>
  comEstasChaves(v, ['tenantId', 'timeId']) && typeof v.tenantId === 'string' && typeof v.timeId === 'string';

const CHAVES_DO_RASCUNHO = ['id', 'criadoEm', 'mudadoEm', 'tenantId', 'timeId', 'titulo', 'conteudo', 'importancia', 'contexto',
  'tags', 'origem', 'envio'];

const CHAVES_DO_RECIBO = ['requestId', 'requestHash', 'registroSha256', 'destinos', 'rota', 'confirmadoEm', 'origem'];

const ehRecibo = (v: unknown): boolean => comEstasChaves(v, CHAVES_DO_RECIBO) && typeof v.requestId === 'string' &&
  ehSha256(v.requestHash) && ehSha256(v.registroSha256) && Array.isArray(v.destinos) && v.destinos.length > 0 &&
  v.destinos.every(ehDestinoDoRecibo) && umDe(ROTAS_DA_CONFIRMACAO, v.rota) && ehData(v.confirmadoEm) && ehOrigem(v.origem);

/** O que há no arquivo: o rascunho ou, depois do envio, o recibo. */
type ConteudoDoArquivo = { rascunho: Rascunho; recibo?: undefined } | { rascunho?: undefined; recibo: ReciboDaConfirmacao };

/** Só a forma. As regras da F1 são conferidas quando o registro é montado. */
function conteudoDoTexto(texto: string, id: string): ConteudoDoArquivo {
  const { contrato, ...v } = JSON.parse(texto) as Record<string, unknown>;
  if (contrato === CONTRATO_DO_RECIBO && ehRecibo(v)) return { recibo: v as unknown as ReciboDaConfirmacao };
  if (contrato !== CONTRATO_DO_RASCUNHO || !comEstasChaves(v, CHAVES_DO_RASCUNHO) || v.id !== id || !ehData(v.criadoEm) ||
    !ehData(v.mudadoEm) || ![v.tenantId, v.timeId, v.titulo, v.conteudo].every((c) => typeof c === 'string') ||
    !umDe(IMPORTANCIAS, v.importancia) || !ehReferencia(v.contexto) || !Array.isArray(v.tags) || !v.tags.every(ehTag) ||
    !ehOrigem(v.origem) || !ehEnvio(v.envio)) return recusar('memory.draft.unreadable');
  return { rascunho: v as unknown as Rascunho };
}

/** O arquivo com este id. Sem ele, `missing`; danificado, com outro dono ou com outro modo, `unreadable`. */
function lerConteudo(id: string, env: NodeJS.ProcessEnv): ConteudoDoArquivo {
  let conteudo: ConteudoDoArquivo | null;
  try {
    const texto = lerArquivoDoRascunho(id, env);
    conteudo = texto === null ? null : conteudoDoTexto(texto, id);
  } catch (e) {
    // A pasta insegura não é um defeito deste rascunho.
    return recusar(mensagemDe(e) === 'memory.queue.insecure' ? 'memory.queue.insecure' : 'memory.draft.unreadable');
  }
  return conteudo ?? recusar('memory.draft.missing');
}

/** O rascunho com este id. A memória que já virou recibo é recusada com `sent`. */
export const lerRascunho = (id: string, env: NodeJS.ProcessEnv = process.env): Rascunho =>
  lerConteudo(id, env).rascunho ?? recusar('memory.draft.sent');

/** O rascunho, ou `null` quando ele não pode ser lido. O que não existe continua recusado. */
function lerSeLegivel(id: string, env: NodeJS.ProcessEnv): Rascunho | null {
  try { return lerRascunho(id, env); }
  catch (e) { if (mensagemDe(e) === 'memory.draft.unreadable') return null; throw e; }
}

/** `rascunho` nulo é memória já enviada, com o `recibo`, ou arquivo que não pode ser lido, sem ele. */
export interface ItemDosRascunhos { id: string; rascunho: Rascunho | null; recibo?: ReciboDaConfirmacao }

/** Os rascunhos e os recibos, do mais antigo ao mais novo, com os ilegíveis no fim. */
export function listarRascunhos(env: NodeJS.ProcessEnv = process.env): ItemDosRascunhos[] {
  const chave = ({ id, rascunho, recibo }: ItemDosRascunhos): string => {
    const em = rascunho?.criadoEm ?? recibo?.confirmadoEm;
    return [em ? 0 : 1, em, id].join(' ');
  };
  return idsDosRascunhos(env).flatMap((id): ItemDosRascunhos[] => {
    try {
      const { rascunho, recibo } = lerConteudo(id, env);
      return [recibo ? { id, rascunho: null, recibo } : { id, rascunho }];
    } catch (e) {
      // Apagado entre a listagem e a leitura.
      if (mensagemDe(e) === 'memory.draft.missing') return [];
      if (mensagemDe(e) === 'memory.draft.unreadable') return [{ id, rascunho: null }];
      throw e;
    }
  }).sort((a, b) => (chave(a) < chave(b) ? -1 : 1));
}

function gravar(rascunho: Rascunho, { env = process.env, injecao }: OpcoesDaMarcacao, agora: Date): Rascunho {
  const texto = `${JSON.stringify({ contrato: CONTRATO_DO_RASCUNHO, ...rascunho }, null, 2)}\n`;
  gravarArquivoDoRascunho(rascunho.id, texto, agora, env, injecao);
  return rascunho;
}

/** Mudar, apagar e enviar usam esta trava, para que uma mudança não se perca no meio de um envio. */
export function comTravaDosRascunhos<T>(opcoes: OpcoesDaMarcacao, executar: () => T): T {
  const { env = process.env, esperarTravaMs = ESPERA_DA_TRAVA_MS } = opcoes;
  const alvo = path.join(fs.realpathSync(pastaDoUsuario(env)), PASTA_DO_TIME, 'confirmacao');
  let trava;
  try { trava = adquirirTravaPortatil(alvo, 'rascunhos do time', { esperarMs: esperarTravaMs }); }
  catch (e) {
    if (e instanceof ErroDaTravaPortatil && e.codigo === 'trava.portatil.insegura') return recusar('memory.queue.insecure');
    throw e;
  }
  if (!trava) return recusar('memory.confirmation.busy');
  try { return executar(); } finally { trava.liberar(); }
}

/* ------------------------------------------------------------------ ações */

const ORIGEM_DE_TEXTO: OrigemDoRascunho = { tipo: 'texto', thread: null, referencia: null, candidata: null };

/** A sugestão da fonte, com os campos que o builder deu por cima. */
const camposDados = (campos: CamposDaMarcacao, fonte?: FonteDoRascunho): CamposDaMarcacao => ({
  ...(fonte ? { titulo: fonte.titulo, conteudo: fonte.conteudo } : {}),
  ...Object.fromEntries(Object.entries(campos).filter(([, valor]) => valor !== undefined)),
});

/** Confere a memória e a grava como rascunho. Sem `fonte`, o texto é novo. Não envia. */
export function criarRascunho(campos: CamposDaMarcacao, opcoes: OpcoesDaMarcacao = {}, fonte?: FonteDoRascunho): Rascunho {
  const id = randomUUID(), conferidos = conferir({ ...camposDados(campos, fonte), id }, opcoes);
  const agora = (opcoes.relogio ?? (() => new Date()))(), em = agora.toISOString();
  return gravar({ id, criadoEm: em, mudadoEm: em, ...conferidos, origem: fonte?.origem ?? ORIGEM_DE_TEXTO, envio: null }, opcoes, agora);
}

/**
 * Troca só os campos dados e confere tudo de novo. Com `fonte`, troca também o texto e a origem. Rascunho que já foi
 * confirmado uma vez não muda.
 */
export function mudarRascunho(id: string, campos: CamposDaMarcacao, opcoes: OpcoesDaMarcacao = {}, fonte?: FonteDoRascunho): Rascunho {
  const { env = process.env, relogio = () => new Date() } = opcoes;
  const dados = camposDados(campos, fonte);
  const mudado = (): Rascunho => {
    const atual = lerRascunho(id, env);
    if (atual.envio) recusar('memory.draft.uncertain');
    return { ...atual, ...conferir({ ...atual, ...dados, id }, opcoes), origem: fonte?.origem ?? atual.origem };
  };
  // A primeira conferência pode esperar a instância. A segunda, já com a trava, lê o que está gravado agora.
  mudado();
  return comTravaDosRascunhos(opcoes, () => {
    const agora = relogio();
    return gravar({ ...mudado(), mudadoEm: agora.toISOString() }, opcoes, agora);
  });
}

/**
 * Apaga o rascunho, legível ou não, e devolve o que ele tinha, ou `null` quando não podia ser lido. Com `envio`
 * preenchido, a memória pode já ter saído. `antes` roda com a trava e com o rascunho ainda no disco.
 */
export function apagarRascunho(id: string, opcoes: OpcoesDaMarcacao = {}, antes?: (rascunho: Rascunho | null) => void): Rascunho | null {
  const { env = process.env } = opcoes;
  // Sem o rascunho, a recusa sai antes de a trava criar a pasta dela.
  lerSeLegivel(id, env);
  return comTravaDosRascunhos(opcoes, () => {
    const rascunho = lerSeLegivel(id, env);
    antes?.(rascunho);
    removerArquivoDoRascunho(id, env);
    return rascunho;
  });
}

/** Guarda o pedido no rascunho antes de ele entrar na fila. Quem chama segura a trava. */
export const guardarEnvio = (rascunho: Rascunho, envio: EnvioDoRascunho, opcoes: OpcoesDaMarcacao, agora: Date): Rascunho =>
  gravar({ ...rascunho, envio }, opcoes, agora);

/** Põe o recibo no lugar do rascunho, numa troca só. Quem chama segura a trava e já pôs a memória na fila. */
export function trocarPeloRecibo(id: string, recibo: ReciboDaConfirmacao, { env = process.env, injecao }: OpcoesDaMarcacao,
  agora: Date): void {
  gravarArquivoDoRascunho(id, `${JSON.stringify({ contrato: CONTRATO_DO_RECIBO, ...recibo }, null, 2)}\n`, agora, env, injecao);
}
