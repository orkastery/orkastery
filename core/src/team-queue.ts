/**
 * RM-121 F3: a fila em disco dos envios de memória ao time.
 *
 * Cada pedido assinado fica em `time/fila/<request_id>.json`, na pasta do usuário do `ork`, e os bytes dele não mudam
 * depois de gravados. O que muda a cada tentativa fica em `time/estado/<request_id>.json`. O pedido só ganha o nome
 * final quando já está inteiro no disco, sem trava: quem envia não espera uma entrega em curso.
 *
 * `refazer` troca um pedido por outro. O estado do antigo guarda o `request_id` do substituto antes de ele existir, então
 * uma queda no meio deixa na fila um dos dois, e nunca os dois.
 *
 * O destino do PR de uma memória obrigatória (RM-121 F5) fica em `time/pr/<request_id>.json`, gravado antes do pedido: uma
 * queda não deixa a memória sem PR. O mesmo arquivo guarda quando a instância recebeu a memória.
 *
 * Os arquivos de `time/rascunhos/` (RM-121 F4) usam a mesma gravação. O que eles dizem é de `team-draft.ts`.
 *
 * Este módulo grava, lê, lista, remove e limpa. Ele não chama o `orkmind` e não decide quando enviar. Quem muda o
 * estado, remove, limpa ou termina uma troca segura a trava da entrega.
 */
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { AcessoDiretorioValidado, InjecaoDoAcessoRelativo, comDiretorioValidado } from './acesso-diretorio-validado';
import { canonical } from './company-brain-contract';
import { pastaDoUsuario } from './maquina';
import { LIMITE_DO_PEDIDO_EM_BYTES, PedidoIdentificado, conferirFormaDoPedido } from './team-identity-contract';
import { PASTA_DO_TIME } from './team-identity-machine';
import type { PedidoComMemoria } from './team-review-contract';

export const PASTA_DA_FILA = 'fila';
export const PASTA_DO_ESTADO = 'estado';
export const PASTA_DOS_RASCUNHOS = 'rascunhos';
export const PASTA_DOS_PRS = 'pr';
export const ARQUIVO_DO_LOG = 'fila.log';
export const CONTRATO_DO_ESTADO = 'ork.time-fila-estado/v1' as const;
export const CONTRATO_DO_PR = 'ork.time-pr/v1' as const;
/** Um temporário, ou um destino de PR sem pedido, mais velho que isto é de um processo que caiu. */
export const IDADE_DO_TEMPORARIO_MS = 10 * 60_000;
const LIMITE_DO_ESTADO = 16 * 1024;
/** Um conteúdo de 20.000 caracteres, cada um escrito com seis bytes no JSON, ocupa menos da metade. */
const LIMITE_DO_RASCUNHO = 256 * 1024;
const LIMITE_DO_MOTIVO = 200;
const SEM_HARD_LINK: ReadonlySet<string | undefined> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
/** O `request_id` do contrato: UUID v4 em minúsculas. */
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A fila só guarda memórias, para a revisão ou direto para o time. As outras operações esperam a resposta na hora. */
export type PedidoDeMemoria = PedidoComMemoria;

/** Onde o PR de uma memória obrigatória é aberto, e com qual conta. `repositorio` é o caminho na forja. */
export interface DestinoDoPr { forja: 'github' | 'gitlab'; host: string; repositorio: string; contaId: number }
/** `recebidoEm` é nulo até a instância aceitar a memória. Depois disso, só falta o PR. */
export interface DestinoGuardado extends DestinoDoPr { recebidoEm: string | null }

export type MotivoDaFila =
  | 'memory.queue.too-large'
  | 'memory.queue.insecure'
  | 'memory.queue.item-missing'
  | 'memory.queue.item-unreadable';

export interface EstadoDoItem {
  tentativas: number;
  ultimoMotivo: string | null;
  ultimaTentativaEm: string | null;
  /** Nulo quando o item já pode ser enviado. */
  proximaTentativaEm: string | null;
  /** A instância pode ter gravado o pedido sem que a resposta chegasse. */
  incerta: boolean;
  esperaBuilder: boolean;
  /** O `request_id` do pedido que substitui este. A troca só vale quando esse pedido está na fila. */
  substituto: string | null;
}

/** `estado` nulo é item nunca tentado. */
export interface ItemLegivel { requestId: string; pedido: PedidoDeMemoria; bytes: Buffer; estado: EstadoDoItem | null }
export interface ItemIlegivel { requestId: string; pedido: null; motivo: 'memory.queue.item-unreadable'; estado: EstadoDoItem | null }
export type ItemDaFila = ItemLegivel | ItemIlegivel;

/** Estado que não se consegue ler: vencido e incerto, porque reenviar os mesmos bytes é sempre seguro. */
const ESTADO_PERDIDO: Readonly<EstadoDoItem> = {
  tentativas: 0, ultimoMotivo: null, ultimaTentativaEm: null, proximaTentativaEm: null, incerta: true, esperaBuilder: false,
  substituto: null,
};

const recusar = (motivo: MotivoDaFila): never => { throw new Error(motivo); };
const codigoDe = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const ehDeMemoria = (pedido: PedidoIdentificado): pedido is PedidoDeMemoria =>
  pedido.operation === 'memory.submit' || pedido.operation === 'memory.write';

/** O nome do arquivo de um item. Só um `request_id` do contrato vira nome, então nada sai da pasta. */
const nomeDoItem = (requestId: string): string =>
  REQUEST_ID.test(requestId) ? `${requestId}.json` : recusar('memory.queue.item-missing');
const nomeDoTemporario = (nome: string): string => `.${nome}.${randomUUID()}.tmp`;
const ehTemporario = (nome: string): boolean => nome.startsWith('.') && nome.endsWith('.tmp');

/** Os `request_id` com arquivo nesta pasta. */
const idsDaPasta = (pasta: AcessoDiretorioValidado): string[] => fs.readdirSync(pasta.caminho)
  .filter((nome) => nome.endsWith('.json')).map((nome) => nome.slice(0, -'.json'.length)).filter((id) => REQUEST_ID.test(id));

/** Abre uma pasta que só o usuário acessa. Sem ela, `null`, ou a cria quando `criar`. */
function abrirPasta(mae: AcessoDiretorioValidado, nome: string, criar: boolean): AcessoDiretorioValidado | null {
  if (criar) {
    try { mae.criarDiretorio(nome, 0o700); mae.sincronizar(); }
    catch (e) { if (codigoDe(e) !== 'EEXIST') throw e; }
  }
  const st = mae.estatuto(nome);
  if (!st) return null;
  // O bit setgid pode vir da pasta de cima e não abre acesso.
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700) recusar('memory.queue.insecure');
  return mae.subdiretorio(nome);
}

type Pastas = Record<'time' | 'fila' | 'estado' | 'pr', AcessoDiretorioValidado | null>;

/**
 * Abre a pasta do time, as duas da fila e a dos PRs. Só `criar` cria alguma coisa, e a dos PRs só nasce com `criarPr`. Na
 * leitura, a que não existe vem nula.
 */
function comPastas<T>(env: NodeJS.ProcessEnv, injecao: InjecaoDoAcessoRelativo, criar: boolean,
  executar: (pastas: Pastas) => T, criarPr = false): T {
  const casa = pastaDoUsuario(env);
  if (criar) fs.mkdirSync(casa, { recursive: true, mode: 0o700 });
  else if (!fs.existsSync(casa)) return executar({ time: null, fila: null, estado: null, pr: null });
  try {
    // O caminho real aceita uma casa atrás de link simbólico; as pastas de dentro não podem ser um.
    return comDiretorioValidado(fs.realpathSync(casa), (usuario) => {
      const abertas: AcessoDiretorioValidado[] = [];
      const abrir = (mae: AcessoDiretorioValidado, nome: string, criarEsta = criar) => {
        const pasta = abrirPasta(mae, nome, criarEsta);
        if (pasta) abertas.push(pasta);
        return pasta;
      };
      try {
        const time = abrir(usuario, PASTA_DO_TIME);
        return executar({
          time, fila: time && abrir(time, PASTA_DA_FILA), estado: time && abrir(time, PASTA_DO_ESTADO),
          pr: time && abrir(time, PASTA_DOS_PRS, criarPr),
        });
      } finally { for (const pasta of abertas) pasta.fechar(); }
    }, injecao);
  } catch (e) {
    // Pasta trocada por link simbólico, ou por outra durante o uso.
    if (e instanceof Error && e.message.startsWith('acesso.diretorio.')) return recusar('memory.queue.insecure');
    throw e;
  }
}

/**
 * Grava os bytes inteiros num temporário em 0600, com fsync, e só então `instalar` lhe dá o nome final. Uma queda em
 * qualquer ponto deixa o arquivo final como estava ou completo.
 */
function gravarInteiro(pasta: AcessoDiretorioValidado, nome: string, bytes: string | Buffer,
  instalar: (temporario: string) => void): void {
  const temporario = nomeDoTemporario(nome);
  let criado = false;
  try {
    pasta.criarArquivoExclusivo(temporario, 0o600, (arquivo) => {
      criado = true;
      arquivo.escreverArquivo(bytes);
      arquivo.sincronizar();
    });
    instalar(temporario);
  } finally {
    if (criado && pasta.estatuto(temporario)) pasta.remover(temporario);
  }
  pasta.sincronizar();
}

/** Os bytes de um arquivo da fila. Link simbólico, outro dono, outro modo ou tamanho acima do limite é erro. */
const lerArquivoDaFila = (pasta: AcessoDiretorioValidado, nome: string, limite: number): Buffer =>
  // Sem `O_NONBLOCK`, abrir um FIFO com este nome pararia o processo.
  pasta.comArquivo(nome, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK, (arquivo) => {
    const st = arquivo.estatuto;
    // A contagem de hard links fica de fora: uma queda antes de remover o temporário deixa dois.
    if (st.uid !== process.getuid?.() || (st.mode & 0o7777) !== 0o600 || st.size > limite) recusar('memory.queue.item-unreadable');
    return arquivo.lerArquivo();
  });

/** O pedido destes bytes, só quando eles são o JSON canônico de um envio de memória com este `request_id`. */
function pedidoDosBytes(bytes: Buffer, requestId: string): PedidoDeMemoria {
  const pedido = conferirFormaDoPedido(JSON.parse(bytes.toString('utf8')));
  if (!ehDeMemoria(pedido) || pedido.request_id !== requestId ||
    !Buffer.from(canonical(pedido), 'utf8').equals(bytes)) return recusar('memory.queue.item-unreadable');
  return pedido;
}

const ehData = (v: unknown): boolean => v === null ||
  (typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v);
const ehMotivo = (v: unknown): boolean => v === null ||
  (typeof v === 'string' && v.length > 0 && v.length <= LIMITE_DO_MOTIVO && !/\p{Cc}/u.test(v));

function ehEstado(v: unknown): v is EstadoDoItem {
  return ehObjeto(v) &&
    Object.keys(v).sort().join() === Object.keys(ESTADO_PERDIDO).sort().join() &&
    Number.isSafeInteger(v.tentativas) && (v.tentativas as number) >= 0 && ehMotivo(v.ultimoMotivo) &&
    ehData(v.ultimaTentativaEm) && ehData(v.proximaTentativaEm) &&
    typeof v.incerta === 'boolean' && typeof v.esperaBuilder === 'boolean' &&
    (v.substituto === null || (typeof v.substituto === 'string' && REQUEST_ID.test(v.substituto)));
}

function lerEstado(pasta: AcessoDiretorioValidado | null, requestId: string): EstadoDoItem | null {
  if (!pasta) return null;
  try {
    const { contrato, ...estado } = JSON.parse(lerArquivoDaFila(pasta, nomeDoItem(requestId), LIMITE_DO_ESTADO).toString('utf8'));
    return contrato === CONTRATO_DO_ESTADO && ehEstado(estado) ? estado : { ...ESTADO_PERDIDO };
  } catch (e) {
    return codigoDe(e) === 'ENOENT' ? null : { ...ESTADO_PERDIDO };
  }
}

function lerDasPastas({ fila, estado }: Pastas, requestId: string): ItemDaFila | null {
  if (!fila) return null;
  try {
    const bytes = lerArquivoDaFila(fila, nomeDoItem(requestId), LIMITE_DO_PEDIDO_EM_BYTES);
    return { requestId, pedido: pedidoDosBytes(bytes, requestId), bytes, estado: lerEstado(estado, requestId) };
  } catch (e) {
    if (codigoDe(e) === 'ENOENT') return null;
    return { requestId, pedido: null, motivo: 'memory.queue.item-unreadable', estado: lerEstado(estado, requestId) };
  }
}

/** Os bytes que vão para a fila. Recusa forma errada e tamanho acima do limite, sem gravar nada. */
export function bytesDoPedido(pedido: PedidoIdentificado): Buffer {
  const conferido = conferirFormaDoPedido(pedido);
  if (!ehDeMemoria(conferido)) throw new Error('memory.identity.operation-unsupported');
  const bytes = Buffer.from(canonical(pedido), 'utf8');
  if (bytes.length > LIMITE_DO_PEDIDO_EM_BYTES) recusar('memory.queue.too-large');
  pedidoDosBytes(bytes, conferido.request_id);
  return bytes;
}

/** Põe na fila um pedido já assinado. Quando volta, o pedido está inteiro no disco. */
export function gravarPedido(pedido: PedidoIdentificado, env: NodeJS.ProcessEnv = process.env,
  injecao: InjecaoDoAcessoRelativo = {}): void {
  const bytes = bytesDoPedido(pedido);
  const nome = nomeDoItem(pedido.request_id);
  comPastas(env, injecao, true, ({ fila }) => gravarInteiro(fila!, nome, bytes, (temporario) => {
    try { fila!.ligar(temporario, nome); }
    catch (e) {
      if (!SEM_HARD_LINK.has(codigoDe(e))) throw e;
      // Sem hard link, `rename` trocaria um item com o mesmo nome; o `request_id` é um UUID novo.
      if (fila!.estatuto(nome)) throw Object.assign(new Error('EEXIST: pedido já na fila'), { code: 'EEXIST' });
      fila!.renomear(temporario, nome);
    }
  }));
}

/** Troca o estado do item, com fsync. Os bytes do pedido não são tocados. */
export function gravarEstado(requestId: string, estado: EstadoDoItem, env: NodeJS.ProcessEnv = process.env,
  injecao: InjecaoDoAcessoRelativo = {}): void {
  const nome = nomeDoItem(requestId);
  if (!ehEstado(estado)) recusar('memory.queue.item-unreadable');
  const bytes = canonical({ contrato: CONTRATO_DO_ESTADO, ...estado });
  comPastas(env, injecao, true, (pastas) =>
    gravarInteiro(pastas.estado!, nome, bytes, (temporario) => pastas.estado!.renomear(temporario, nome)));
}

function ehDestinoGuardado(v: unknown): v is DestinoGuardado {
  const ehTexto = (x: unknown): boolean => typeof x === 'string' && x.trim() !== '' && !/\p{Cc}/u.test(x);
  return ehObjeto(v) && Object.keys(v).sort().join() === 'contaId,forja,host,recebidoEm,repositorio' &&
    (v.forja === 'github' || v.forja === 'gitlab') && ehTexto(v.host) && ehTexto(v.repositorio) &&
    Number.isSafeInteger(v.contaId) && (v.contaId as number) > 0 && ehData(v.recebidoEm);
}

/** Troca o destino do PR deste item, inteiro e em 0600. */
export function gravarDestinoDoPr(requestId: string, destino: DestinoGuardado, env: NodeJS.ProcessEnv = process.env,
  injecao: InjecaoDoAcessoRelativo = {}): void {
  const nome = nomeDoItem(requestId), bytes = canonical({ contrato: CONTRATO_DO_PR, ...destino });
  comPastas(env, injecao, true, ({ pr }) => gravarInteiro(pr!, nome, bytes, (temporario) => pr!.renomear(temporario, nome)), true);
}

/**
 * O destino do PR deste item, ou `null` quando ele não tem PR. `ilegivel` é arquivo danificado, com outro dono ou com
 * outro modo: não dá para saber se há PR nem se a instância já tem a memória.
 */
export function lerDestinoDoPr(requestId: string, env: NodeJS.ProcessEnv = process.env): DestinoGuardado | 'ilegivel' | null {
  if (!REQUEST_ID.test(requestId)) return null;
  return comPastas(env, {}, false, ({ pr }) => {
    if (!pr) return null;
    try {
      const { contrato, ...destino } = JSON.parse(lerArquivoDaFila(pr, nomeDoItem(requestId), LIMITE_DO_ESTADO).toString('utf8'));
      return contrato === CONTRATO_DO_PR && ehDestinoGuardado(destino) ? destino : 'ilegivel';
    } catch (e) { return codigoDe(e) === 'ENOENT' ? null : 'ilegivel'; }
  });
}

/** Um item da fila, ou `null` quando ele não está nela. Um item já substituído ainda é lido aqui. */
export function lerItem(requestId: string, env: NodeJS.ProcessEnv = process.env): ItemDaFila | null {
  return REQUEST_ID.test(requestId) ? comPastas(env, {}, false, (pastas) => lerDasPastas(pastas, requestId)) : null;
}

/**
 * Os itens da fila, do mais antigo ao mais novo, com os ilegíveis no fim e sem os já substituídos. Só lê: não cria
 * pasta, não limpa e não termina troca.
 */
export function listarFila(env: NodeJS.ProcessEnv = process.env): ItemDaFila[] {
  const chave = (item: ItemDaFila) => `${item.pedido ? `0${item.pedido.created_at}` : '1'} ${item.requestId}`;
  const itens = comPastas(env, {}, false, (pastas) => (pastas.fila ? idsDaPasta(pastas.fila) : [])
    // Um item entregue entre a listagem e a leitura já não está na fila.
    .flatMap((requestId) => lerDasPastas(pastas, requestId) ?? []));
  const legiveis = new Set(itens.flatMap((item) => item.pedido ? item.requestId : []));
  return itens.filter((item) => !item.estado?.substituto || !legiveis.has(item.estado.substituto))
    .sort((a, b) => (chave(a) < chave(b) ? -1 : 1));
}

/** Diz se já houve fila nesta máquina. Não cria nada. */
export const temFila = (env: NodeJS.ProcessEnv = process.env): boolean =>
  comPastas(env, {}, false, ({ fila }) => fila !== null);

function removerSeExistir(pasta: AcessoDiretorioValidado | null, nome: string): boolean {
  if (!pasta) return false;
  try { pasta.remover(nome); }
  catch (e) { if (codigoDe(e) === 'ENOENT') return false; throw e; }
  pasta.sincronizar();
  return true;
}

/**
 * Tira o item da fila, legível ou não, e diz se ele estava nela. O pedido sai primeiro: na ordem contrária, uma queda
 * entre os dois devolveria o item à fila como nunca tentado. O destino do PR sai por último.
 */
export function removerItem(requestId: string, env: NodeJS.ProcessEnv = process.env,
  injecao: InjecaoDoAcessoRelativo = {}): boolean {
  const nome = nomeDoItem(requestId);
  return comPastas(env, injecao, false, ({ fila, estado, pr }) => {
    const estava = removerSeExistir(fila, nome);
    removerSeExistir(estado, nome);
    removerSeExistir(pr, nome);
    return estava;
  });
}

/**
 * Termina a troca que uma queda interrompeu: quando o substituto está inteiro na fila, o antigo sai. Devolve o
 * substituto de cada antigo. Sem o substituto na fila, o antigo continua valendo.
 */
export function terminarTrocas(env: NodeJS.ProcessEnv = process.env, injecao: InjecaoDoAcessoRelativo = {}): Map<string, string> {
  // Parte dos estados, e não dos pedidos: a queda pode ter vindo depois de o pedido antigo sair.
  const trocas = comPastas(env, injecao, false, (pastas) => (pastas.estado ? idsDaPasta(pastas.estado) : [])
    .flatMap((antigo): [string, string][] => {
      const substituto = lerEstado(pastas.estado, antigo)?.substituto;
      return substituto && lerDasPastas(pastas, substituto)?.pedido ? [[antigo, substituto]] : [];
    }));
  for (const [antigo] of trocas) removerItem(antigo, env, injecao);
  return new Map(trocas);
}

const ehVelho = ({ mtimeMs }: fs.Stats, agora: Date): boolean => agora.getTime() - mtimeMs > IDADE_DO_TEMPORARIO_MS;

/** Apaga desta pasta os temporários de processos que caíram. */
function apagarTemporariosVelhos(pasta: AcessoDiretorioValidado, agora: Date): void {
  for (const nome of fs.readdirSync(pasta.caminho).filter(ehTemporario)) {
    const st = pasta.estatuto(nome);
    if (st && ehVelho(st, agora)) removerSeExistir(pasta, nome);
  }
}

/**
 * Apaga o que uma queda deixou: temporário com mais de 10 minutos, estado sem pedido e destino de PR sem pedido há mais de
 * 10 minutos. O destino recente pode ser de uma confirmação que ainda vai gravar o pedido. Nenhum pedido é apagado.
 */
export function limparFila(agora: Date, env: NodeJS.ProcessEnv = process.env): void {
  comPastas(env, {}, false, ({ fila, estado, pr }) => {
    for (const pasta of [fila, estado, pr]) if (pasta) apagarTemporariosVelhos(pasta, agora);
    const semPedido = (pasta: AcessoDiretorioValidado | null): string[] =>
      (pasta ? idsDaPasta(pasta) : []).map(nomeDoItem).filter((nome) => !fila?.estatuto(nome));
    for (const nome of semPedido(estado)) removerSeExistir(estado, nome);
    for (const nome of semPedido(pr)) {
      const st = pr!.estatuto(nome);
      if (st && ehVelho(st, agora)) removerSeExistir(pr, nome);
    }
  });
}

/**
 * Troca um arquivo da pasta do time, inteiro e em 0600. `antes` roda com o texto novo já no disco, num temporário, e um
 * erro dele deixa o arquivo como estava.
 */
export function gravarNaPastaDoTime(nome: string, texto: string, env: NodeJS.ProcessEnv = process.env, antes?: () => void): void {
  comPastas(env, {}, true, ({ time }) => gravarInteiro(time!, nome, texto, (temporario) => {
    antes?.();
    time!.renomear(temporario, nome);
  }));
}

/** O texto de um arquivo da pasta do time, ou `null` sem ele. Inseguro ou acima do limite é erro. */
export function lerDaPastaDoTime(nome: string, limite: number, env: NodeJS.ProcessEnv = process.env): string | null {
  return comPastas(env, {}, false, ({ time }) => {
    try { return time && lerArquivoDaFila(time, nome, limite).toString('utf8'); }
    catch (e) { if (codigoDe(e) === 'ENOENT') return null; throw e; }
  });
}

/** Abre a pasta dos rascunhos. Só `criar` a cria; sem ela, `null`. */
function comPastaDosRascunhos<T>(env: NodeJS.ProcessEnv, injecao: InjecaoDoAcessoRelativo, criar: boolean,
  executar: (pasta: AcessoDiretorioValidado) => T): T | null {
  return comPastas(env, injecao, criar, ({ time }) => {
    const pasta = time && abrirPasta(time, PASTA_DOS_RASCUNHOS, criar);
    if (!pasta) return null;
    try { return executar(pasta); } finally { pasta.fechar(); }
  });
}

/**
 * Troca o arquivo de um rascunho, inteiro e em 0600. Antes, apaga os temporários velhos da pasta, porque eles podem ter
 * título e conteúdo.
 */
export function gravarArquivoDoRascunho(id: string, texto: string, agora: Date, env: NodeJS.ProcessEnv = process.env,
  injecao: InjecaoDoAcessoRelativo = {}): void {
  const nome = nomeDoItem(id);
  comPastaDosRascunhos(env, injecao, true, (pasta) => {
    apagarTemporariosVelhos(pasta, agora);
    gravarInteiro(pasta, nome, texto, (temporario) => pasta.renomear(temporario, nome));
  });
}

/** O texto do arquivo de um rascunho, ou `null` sem ele. Inseguro ou acima do limite é erro. */
export function lerArquivoDoRascunho(id: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!REQUEST_ID.test(id)) return null;
  return comPastaDosRascunhos(env, {}, false, (pasta) => {
    try { return lerArquivoDaFila(pasta, nomeDoItem(id), LIMITE_DO_RASCUNHO).toString('utf8'); }
    catch (e) { if (codigoDe(e) === 'ENOENT') return null; throw e; }
  });
}

/** Os ids com arquivo na pasta dos rascunhos. */
export const idsDosRascunhos = (env: NodeJS.ProcessEnv = process.env): string[] =>
  comPastaDosRascunhos(env, {}, false, idsDaPasta) ?? [];

/** Apaga o arquivo de um rascunho, legível ou não, e diz se ele existia. */
export const removerArquivoDoRascunho = (id: string, env: NodeJS.ProcessEnv = process.env): boolean =>
  comPastaDosRascunhos(env, {}, false, (pasta) => removerSeExistir(pasta, nomeDoItem(id))) ?? false;

/** Uma linha JSON a mais no log da fila. Quem chama não põe nela título, conteúdo nem conexão. */
export function acrescentarNoLog(registro: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): void {
  const linha = `${JSON.stringify(registro)}\n`;
  comPastas(env, {}, true, ({ time }) => {
    try { time!.criarArquivoExclusivo(ARQUIVO_DO_LOG, 0o600, () => undefined); }
    catch (e) { if (codigoDe(e) !== 'EEXIST') throw e; }
    time!.comArquivo(ARQUIVO_DO_LOG, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NONBLOCK, (arquivo) => {
      const st = arquivo.estatuto;
      if (st.uid !== process.getuid?.() || (st.mode & 0o7777) !== 0o600) recusar('memory.queue.insecure');
      arquivo.escreverArquivo(linha);
    });
  });
}
