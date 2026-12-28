/**
 * RM-131 (R9): o fim do turno lido na transcrição da sessão claude-bg, para quando o Stop não chegou ao ledger.
 *
 * O Claude Code grava `end_turn` na última mensagem do agente e, em seguida, `system/turn_duration`. Só esse par, depois
 * do despacho e sem conversa depois dele, é fim de turno: turno interrompido, erro de API e ferramenta em andamento não
 * trazem o par. O que ainda pode acordar a sessão vira pendência, e a regra é conservadora: na dúvida, há pendência.
 *
 * Nenhum texto da conversa sai deste módulo: só instantes, a versão do arquivo e uma pendência de texto fixo.
 */
import * as fs from 'node:fs';

/** Primeiro trecho lido, no fim do arquivo. Dobra enquanto não trouxer inteira a última linha de conversa. */
export const TRECHO_DA_TRANSCRICAO = 64 * 1024;
const LIMITE_DA_TRANSCRICAO = 64 * 1024 * 1024;

export interface TurnoDaTranscricao {
  /** Instante do fim do turno, posterior ao despacho; `null` com o turno aberto. */
  encerradoEm: string | null;
  /** O que ainda pode acordar a sessão, em texto fixo; `null` sem pendência ou com o turno aberto. */
  pendencia: string | null;
  /** Instante da última linha de conversa (prompt, resultado de ferramenta ou resposta do agente). */
  conversaEm: string | null;
  /** Caminho, inode, tamanho e mtime: muda quando a transcrição muda. */
  versao: string;
}

type Registro = Record<string, unknown>;
interface UltimaLeitura { despachadaEm: string; versao: string; turno: TurnoDaTranscricao | null }
const ultimasLeituras = new Map<string, UltimaLeitura>();

const objeto = (v: unknown): Registro | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Registro : null;
const texto = (v: unknown): string | null => typeof v === 'string' && v !== '' ? v : null;
const instante = (e: Registro | undefined): string | null => {
  const ms = Date.parse(texto(e?.timestamp) ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const conversa = (e: Registro): boolean => e.isSidechain !== true && (e.type === 'user' || e.type === 'assistant');
function ultimo(lista: readonly Registro[], serve: (e: Registro) => boolean): number {
  let i = lista.length - 1;
  while (i >= 0 && !serve(lista[i])) i--;
  return i;
}
const fimDeTurno = (e: Registro): boolean => e.isSidechain !== true && e.type === 'system' && e.subtype === 'turn_duration';

function lerTrecho(fd: number, inicio: number, fim: number): string {
  const bytes = Buffer.alloc(fim - inicio);
  let lidos = 0;
  while (lidos < bytes.length) {
    const n = fs.readSync(fd, bytes, lidos, bytes.length - lidos, inicio + lidos);
    if (n === 0) break;
    lidos += n;
  }
  return bytes.toString('utf8', 0, lidos);
}

function registros(trecho: string): Registro[] {
  const lista: Registro[] = [];
  for (const linha of trecho.split('\n')) {
    if (linha === '') continue;
    try { const e = objeto(JSON.parse(linha)); if (e) lista.push(e); } catch { /* linha ilegível não é conversa nem fim de turno */ }
  }
  return lista;
}

/** O bloco de cada notificação de tarefa. O resumo, o evento e o resultado são texto livre e ficam fora. */
function* notificacoes(conteudo: unknown): Generator<{ tarefa: string | null; terminou: boolean }> {
  if (typeof conteudo !== 'string' || !conteudo.trimStart().startsWith('<task-notification>')) return;
  for (const bloco of conteudo.split('<task-notification>').slice(1)) {
    const cabecalho = bloco.split(/<(?:summary|event|note|result)>/, 1)[0];
    yield { tarefa: /<task-id>([^<]+)<\/task-id>/.exec(cabecalho)?.[1].trim() ?? null, terminou: /<status>[^<]+<\/status>/.test(cabecalho) };
  }
}

/** A tarefa que um resultado de ferramenta deixou rodando em segundo plano: Bash, Monitor, agente novo ou retomado. */
function tarefaAberta(resultado: Registro): string | null {
  const lancada = resultado.isAsync === true || /_launched$/.test(texto(resultado.status) ?? '');
  const monitor = resultado.timeoutMs !== undefined || resultado.persistent !== undefined;
  return texto(resultado.backgroundTaskId) ?? texto(resultado.resumedAgentId) ??
    (lancada ? texto(resultado.agentId) ?? texto(resultado.taskId) : monitor ? texto(resultado.taskId) : null);
}

function pendenciaDos(lista: readonly Registro[]): string | null {
  const tarefas = new Set<string>();
  /** Chamadas de TaskStop: a confirmação dela encerra a tarefa, e o runtime não manda aviso com `<status>`. */
  const paradas = new Set<string>();
  const fila: (string | null)[] = [];
  let despertar = false;
  const avisos = (conteudo: unknown): void => {
    for (const n of notificacoes(conteudo)) if (n.tarefa && n.terminou) tarefas.delete(n.tarefa);
  };
  for (const e of lista) {
    if (e.isSidechain === true) continue;
    const conteudo = objeto(e.message)?.content;
    if (e.type === 'assistant' && Array.isArray(conteudo)) {
      for (const parte of conteudo) {
        const p = objeto(parte);
        if (p?.type !== 'tool_use') continue;
        if (p.name === 'TaskStop' && texto(p.id)) paradas.add(p.id as string);
        if (p.name === 'CronCreate' || (p.name === 'ScheduleWakeup' && objeto(p.input)?.stop !== true)) despertar = true;
      }
    } else if (e.type === 'user') {
      const resultado = objeto(e.toolUseResult) ?? {}, aberta = tarefaAberta(resultado), parada = texto(resultado.task_id);
      if (aberta) tarefas.add(aberta);
      const confirmada = Array.isArray(conteudo) && conteudo.some((parte) => {
        const p = objeto(parte);
        return p?.type === 'tool_result' && p.is_error !== true && paradas.has(String(p.tool_use_id));
      });
      if (parada && confirmada) tarefas.delete(parada);
      avisos(conteudo);
    } else if (e.type === 'attachment') {
      avisos(objeto(e.attachment)?.prompt);
    } else if (e.type === 'queue-operation') {
      const mensagem = texto(e.content);
      if (e.operation === 'enqueue') {
        avisos(mensagem);
        // O aviso sem `<task-id>` vem dos mods: fica na fila sem abrir turno.
        const lidas = [...notificacoes(mensagem)];
        if (!lidas.length || lidas.some((n) => n.tarefa)) fila.push(mensagem);
      } else if (e.operation === 'dequeue') {
        fila.shift();
      } else if (e.operation === 'remove') {
        // O prompt entra na fila sem o texto e sai com ele.
        const igual = fila.indexOf(mensagem), indice = igual >= 0 || [...notificacoes(mensagem)].length ? igual : fila.indexOf(null);
        if (indice >= 0) fila.splice(indice, 1);
      }
    }
  }
  if (tarefas.size) return 'tarefa em segundo plano sem aviso de término';
  if (despertar) return 'despertar agendado';
  return fila.length ? 'mensagem na fila' : null;
}

function lerTurno(fd: number, tamanho: number, despachadaEm: string, versao: string): TurnoDaTranscricao {
  const aberto = (conversaEm: string | null): TurnoDaTranscricao => ({ encerradoEm: null, pendencia: null, conversaEm, versao });
  let inicio = tamanho, lista: Registro[] = [], ultima = -1;
  for (let trecho = TRECHO_DA_TRANSCRICAO; ultima < 0 && inicio > 0; trecho *= 2) {
    inicio = Math.max(0, tamanho - trecho);
    const lido = lerTrecho(fd, inicio, tamanho);
    // Sem a quebra no fim, a última linha ainda está sendo escrita: não há fim de turno a afirmar.
    if (!lido.endsWith('\n')) return aberto(null);
    lista = registros(inicio > 0 ? lido.slice(lido.indexOf('\n') + 1) : lido);
    ultima = ultimo(lista, (e) => conversa(e) || fimDeTurno(e));
  }
  if (ultima < 0) return aberto(null);
  if (conversa(lista[ultima])) return aberto(instante(lista[ultima]));
  if (inicio > 0) {
    lista = registros(lerTrecho(fd, 0, tamanho));
    ultima = ultimo(lista, fimDeTurno);
  }
  const resposta = lista[ultimo(lista.slice(0, ultima), conversa)] as Registro | undefined, encerradoEm = instante(lista[ultima]);
  const fechou = resposta?.type === 'assistant' && objeto(resposta.message)?.stop_reason === 'end_turn';
  if (!fechou || encerradoEm === null || !(Date.parse(encerradoEm) > Date.parse(despachadaEm))) return aberto(instante(resposta));
  return { encerradoEm, pendencia: pendenciaDos(lista), conversaEm: instante(resposta), versao };
}

/**
 * O turno na transcrição, ou `null` quando ela não é legível: ausente, link, arquivo não regular ou acima do teto. Com o
 * turno aberto só o fim do arquivo é lido; sem mudança no arquivo, vale a leitura anterior.
 */
export function turnoDaTranscricao(arquivo: string | null, despachadaEm: string): TurnoDaTranscricao | null {
  if (!arquivo) return null;
  let fd: number;
  // O_NONBLOCK: um FIFO no lugar da transcrição não trava o observador no open.
  try { fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > LIMITE_DA_TRANSCRICAO) return null;
    const versao = [arquivo, st.ino, st.size, st.mtimeMs].join(':');
    const anterior = ultimasLeituras.get(arquivo);
    if (anterior && anterior.despachadaEm === despachadaEm && anterior.versao === versao) return anterior.turno;
    const turno = lerTurno(fd, st.size, despachadaEm, versao);
    ultimasLeituras.set(arquivo, { despachadaEm, versao, turno });
    return turno;
  } catch { return null; } finally { fs.closeSync(fd); }
}
