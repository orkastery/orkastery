/**
 * RM-121 F3: o `orkmind` de teste. É um executável à parte, que faz o papel de `orkmind team-memory request`.
 *
 * O transporte só passa quatro variáveis ao processo, então os caminhos ficam escritos no próprio executável. Ele
 * registra cada chamada, guarda a entrada sem mudar um byte e responde como a instância.
 *
 * RM-121 F5: depois de `gravarEstado`, quem atende é a instância de `apoio-instancia-do-time.ts`, com o estado num
 * arquivo da pasta do teste. Sem isso, as respostas são as da F3 e da F4.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { hashDoPedido } from '../src/team-identity-contract';
import { EstadoDaInstancia, responderPelaInstancia } from './apoio-instancia-do-time';

/** O que o `orkmind` de teste faz com um pedido. */
export type Reacao =
  /** `recebido` na primeira vez, `igual` no reenvio e recusa quando o mesmo `request_id` chega com outro hash. Com estado, a instância. */
  | { faz: 'atende' }
  | { faz: 'recusa'; motivo: string }
  /** Guarda como `atende` e termina sem responder: a resposta se perdeu depois da gravação. */
  | { faz: 'guarda-e-cai' }
  /** Guarda como `atende` e nunca responde, como `cala`. */
  | { faz: 'guarda-e-cala' }
  /** Guarda como `atende` e escreve `texto` no lugar da resposta. */
  | { faz: 'guarda-e-responde'; texto: string; codigo: number }
  /** Lê o pedido, ignora SIGTERM e nunca responde. */
  | { faz: 'cala' }
  /** Escreve `texto` como está. Com `semLer`, responde sem abrir a entrada. */
  | { faz: 'responde'; texto: string; codigo: number; semLer?: boolean; erro?: string };

/** A reação de um pedido vem do `request_id`; sem ela, da operação; sem ela, da máquina; sem ela, do padrão. */
export interface Comportamento {
  padrao: Reacao; porPedido?: Record<string, Reacao>; porOperacao?: Record<string, Reacao>; porMaquina?: Record<string, Reacao>;
  /** O perfil do vínculo, que `identity.check` e `catalog.read` devolvem. Sem ele, `builder`. */
  perfil?: string;
  /** Os itens que `catalog.read` devolve. Sem eles, lista vazia. */
  catalogo?: unknown[];
}

export interface Chamada { pid: number; argv: string[]; cwd: string; env: Record<string, string> }

export interface OrkmindDeTeste {
  /** O executável, para o campo `orkmind` do destino. */
  caminho: string;
  reagir(comportamento: Comportamento): void;
  /** Uma por processo aberto, na ordem. */
  chamadas(): Chamada[];
  /** Os bytes de cada entrada lida, na ordem. */
  entradas(): Buffer[];
  /** O pid de cada processo que leu o pedido e não respondeu, já com o SIGTERM ignorado. */
  calados(): number[];
  /** O que a instância guardou: o hash de cada pedido, por `request_id`. */
  guardados(): Record<string, string>;
  /** Passa a atender por esta instância, ou troca o que ela guarda. */
  gravarEstado(estado: EstadoDaInstancia): void;
  /** O que a instância de `gravarEstado` guarda agora. */
  estado(): EstadoDaInstancia;
}

const arquivoDoEstado = (daInstancia: string): string => path.join(daInstancia, 'estado.json');
const lerEstado = (daInstancia: string): EstadoDaInstancia => JSON.parse(fs.readFileSync(arquivoDoEstado(daInstancia), 'utf8'));
/** Troca o arquivo de uma vez, para que ninguém leia um estado pela metade. */
function gravarEstado(daInstancia: string, estado: EstadoDaInstancia): void {
  const novo = `${arquivoDoEstado(daInstancia)}.${process.pid}`;
  fs.writeFileSync(novo, JSON.stringify(estado));
  fs.renameSync(novo, arquivoDoEstado(daInstancia));
}

/** Um processo por vez lê e muda o estado, como na transação da instância. */
function comEstadoTravado<T>(daInstancia: string, executar: () => T): T {
  const trava = `${arquivoDoEstado(daInstancia)}.trava`;
  for (const limite = Date.now() + 10_000; ;) {
    try { fs.mkdirSync(trava); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > limite) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return executar(); } finally { fs.rmdirSync(trava); }
}

const linhas = <T>(arquivo: string): T[] =>
  fs.existsSync(arquivo) ? fs.readFileSync(arquivo, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : [];

/** Cria o executável e a pasta da instância dentro de `pasta`. Sem outra ordem, ele atende. */
export function criarOrkmindDeTeste(pasta: string): OrkmindDeTeste {
  const daInstancia = path.join(pasta, 'instancia');
  for (const p of ['entradas', 'guardados']) fs.mkdirSync(path.join(daInstancia, p), { recursive: true });
  const caminho = path.join(pasta, 'orkmind');
  fs.writeFileSync(caminho, `#!${process.execPath}\nrequire(${JSON.stringify(__filename)}).atender(${JSON.stringify(daInstancia)});\n`, { mode: 0o755 });
  const reagir = (comportamento: Comportamento) =>
    fs.writeFileSync(path.join(daInstancia, 'comportamento.json'), JSON.stringify(comportamento));
  reagir({ padrao: { faz: 'atende' } });
  return {
    caminho, reagir,
    chamadas: () => linhas<Chamada>(path.join(daInstancia, 'chamadas.jsonl')),
    entradas: () => {
      const p = path.join(daInstancia, 'entradas');
      return fs.readdirSync(p).sort().map((nome) => fs.readFileSync(path.join(p, nome)));
    },
    calados: () => linhas<number>(path.join(daInstancia, 'calados.jsonl')),
    guardados: () => {
      const p = path.join(daInstancia, 'guardados');
      return Object.fromEntries(fs.readdirSync(p).sort().map((id) => [id, fs.readFileSync(path.join(p, id), 'utf8')]));
    },
    gravarEstado: (estado) => comEstadoTravado(daInstancia, () => gravarEstado(daInstancia, estado)),
    estado: () => lerEstado(daInstancia),
  };
}

function responder(resposta: object, codigo: number): never {
  fs.writeSync(1, `${JSON.stringify({ schema: 'orkmind.team-memory-operation/v1', ...resposta })}\n`);
  process.exit(codigo);
}

function guardarEntrada(pasta: string, bytes: Buffer): void {
  for (let n = fs.readdirSync(pasta).length; ; n++) {
    try { return fs.writeFileSync(path.join(pasta, String(n).padStart(6, '0')), bytes, { flag: 'wx' }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
}

/** O processo do `orkmind` de teste. Só o executável de `criarOrkmindDeTeste` chama. */
export function atender(pasta: string): void {
  fs.appendFileSync(path.join(pasta, 'chamadas.jsonl'),
    `${JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(), env: process.env })}\n`);
  const { padrao, porPedido = {}, porOperacao = {}, porMaquina = {}, perfil = 'builder', catalogo = [] } =
    JSON.parse(fs.readFileSync(path.join(pasta, 'comportamento.json'), 'utf8')) as Comportamento;
  const escrever = (r: { texto: string; codigo: number; erro?: string }): never => {
    if (r.erro) fs.writeSync(2, r.erro);
    // `writeSync` pode escrever só uma parte de um texto grande.
    fs.writeFileSync(1, r.texto);
    process.exit(r.codigo);
  };
  // Sem ler a entrada não há como saber de quem é o pedido, então só o padrão pode pedir isso.
  if (padrao.faz === 'responde' && padrao.semLer) escrever(padrao);

  const bytes = fs.readFileSync(0);
  guardarEntrada(path.join(pasta, 'entradas'), bytes);
  const pedido = JSON.parse(bytes.toString('utf8')) as { request_id: string; machine_id: string; operation: string };
  const reacao = porPedido[pedido.request_id] ?? porOperacao[pedido.operation] ?? porMaquina[pedido.machine_id] ?? padrao;
  if (reacao.faz === 'responde') escrever(reacao);
  if (reacao.faz === 'recusa') responder({ state: 'refused', error: reacao.motivo }, 1);
  const calar = (): void => {
    process.on('SIGTERM', () => {});
    fs.appendFileSync(path.join(pasta, 'calados.jsonl'), `${process.pid}\n`);
    setInterval(() => {}, 60_000);
  };
  if (reacao.faz === 'cala') return calar();
  /** Com o pedido já guardado, a resposta que se perde. `true` quando o processo fica calado. */
  const perderAResposta = (): boolean => {
    if (reacao.faz === 'guarda-e-cai') process.exit(1);
    if (reacao.faz === 'guarda-e-responde') escrever(reacao);
    if (reacao.faz !== 'guarda-e-cala') return false;
    calar();
    return true;
  };

  if (fs.existsSync(arquivoDoEstado(pasta))) {
    const { resposta, codigo } = comEstadoTravado(pasta, () => {
      const r = responderPelaInstancia(lerEstado(pasta), pedido, new Date());
      gravarEstado(pasta, r.estado);
      return r;
    });
    if (perderAResposta()) return;
    // `writeFileSync` escreve tudo: a lista e o pedido podem passar do que o `pipe` aceita de uma vez.
    fs.writeFileSync(1, `${JSON.stringify(resposta)}\n`);
    process.exit(codigo);
  }

  const aceito = { state: 'ok', request_id: pedido.request_id, request_hash: hashDoPedido(pedido) };
  if (pedido.operation === 'identity.check') responder({ ...aceito, result: 'identificado', profile: perfil }, 0);
  if (pedido.operation === 'catalog.read') responder({ ...aceito, result: 'lido', profile: perfil, catalog: catalogo }, 0);
  const guardado = path.join(pasta, 'guardados', pedido.request_id);
  try { fs.writeFileSync(guardado, aceito.request_hash, { flag: 'wx' }); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    if (fs.readFileSync(guardado, 'utf8') === aceito.request_hash) responder({ ...aceito, result: 'igual' }, 0);
    responder({ state: 'refused', error: 'memory.identity.request-conflict' }, 1);
  }
  if (perderAResposta()) return;
  responder({ ...aceito, result: 'recebido' }, 0);
}
