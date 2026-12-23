/** D6: observador restrito a uma sessão, cursor canônico e resultados idempotentes. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { acharRollout, casaDoCodex } from './adapters/codex';
import { perfilDoRegistro } from './runtime-profiles';
import { EstadoParserCodex, falhaDeContaDoErroCodex, linhaLongaEhCompacted, ParserCodex, TerminalCodex,
  LIMITE_LINHA_CODEX } from './adapters/codex-events';
import { estadoProcesso, gravarAtomico, identidadeProcesso, IdentidadeProcesso, mesmaIdentidadeDeProcesso, ProcessoCodex,
  ReciboCodex } from './adapters/codex-runner';
import { dirThread, lerThread } from './thread';
import { resolverSessao, exigirSessaoDespachada, comLockDeSessao } from './session-events';
import { lerLedger, registrar, registrarSeExiste, threadPresente } from './ledger';
import { exigirManifesto, ManifestoCarregado } from './manifest';
import { escritaAlheia, FonteController, lerSnapshotController, motivoDaFonteRecusada, MOTIVO_PASTA_ALHEIA, MOTIVO_ROLLOUT_ALHEIO,
  registrarFonteController, SnapshotController } from './adapters/codex-controller-sensor';
import { politicaDoMotivo } from './retry';
import { marcarContaDaFalha } from './ratelimit';
import { EventoLedger, SinalDeFalhaDeConta } from './types';
import { ConsultaAgentesNativos } from './adapters/claude-bg';
import { encerrarClaudeProvada, garantirFonteClaude, INTERVALO_WATCH_CLAUDE_MS, observarClaudeSobLock, THREAD_REMOVIDA, validarFonteClaude } from './session-watcher-claude';
import {EvidenciaDeTrabalhoDaSessao,evidenciaDeTrabalhoDaSessao,eventosDoIntervalo} from './phase-result-evidence';
import { observarGrokSobLock, validarFonteGrok } from './session-watcher-grok';
import { reconciliarContaEsgotada } from './conta-esgotada';
import { caminhoDoTrabalho, gravarRespostaFinalDaSessao } from './trabalho-thread';
import { MOTIVOS_DE_PEDIDO_A_CONDUCAO, MotivoDoPedidoAConducao } from './pedido-conducao';
import { FimPeloController, situacaoDaSessaoCodex, TaskCompleteFixado, taskCompleteFixadoDaFonte,
  taskCompleteFixadoDaSessao } from './codex-task-complete';
import type { EfeitoDoPedido } from './executor-pedido-conducao';
import type { FormaAutomaticaDoPedido, PedidoAbertoDeConducao } from './pedido-conducao';
import { paradaPedida } from './sessoes';

interface PedidoDaConducao {
  motivo: MotivoDoPedidoAConducao;
  comando: string;
  detalhe: string;
  despacho: string;
}

/** O gate estreito da própria sessão vence diagnósticos genéricos do watcher. */
function pedidoDaConducao(eventos: EventoLedger[], sessionId: string, despachoEm: string): PedidoDaConducao | null {
  const evento = eventos.filter(e => e.tipo === 'gate_blocked' && e.origem === 'mcp.request_conduction' &&
    e.sessionId === sessionId && e.despachoEm === despachoEm && typeof e.motivo === 'string' &&
    MOTIVOS_DE_PEDIDO_A_CONDUCAO.includes(e.motivo as MotivoDoPedidoAConducao) &&
    typeof e.comando === 'string' && typeof e.despacho === 'string').at(-1);
  return evento ? { motivo: evento.motivo as MotivoDoPedidoAConducao, comando: evento.comando as string,
    detalhe: typeof evento.detalhe === 'string' ? evento.detalhe : 'sessão solicitou ação da condução',
    despacho: evento.despacho as string } : null;
}

/** Falhas operacionais e bloqueios sem retry automático não alegam conclusão do produto. */
function bloqueioPreservado(terminal: TerminalCodex): boolean {
  return terminal.classificacao === 'gate_blocked' && terminal.motivo !== null &&
    (politicaDoMotivo(terminal.motivo)?.automatica === false ||
      ['runtime.rate-limited', 'runtime.unavailable', 'runtime.silencio', 'tree.blocked', 'lease.busy'].includes(terminal.motivo) ||
      // I-33 (D12): falha da conta com erro estruturado do runtime tambem nao alega conclusao.
      (!!terminal.falhaDeConta && terminal.motivo === terminal.falhaDeConta.motivo));
}

export interface ContextoDaGuardaCodex {
  respostaFinalPersistida:boolean;
  confirmacaoAusente:string|null;
  confirmacaoRecuperavel:boolean;
}

/** A guarda nao suplanta falha anterior. Ela classifica somente um terminal que ainda alega sucesso. */
export function aplicarGuardaDeTrabalhoCodex(terminal:TerminalCodex,trabalho:EvidenciaDeTrabalhoDaSessao,
    contexto:ContextoDaGuardaCodex):{terminal:TerminalCodex;recuperouConfirmacao:boolean} {
  if(terminal.classificacao!=='fase_concluida') return {terminal,recuperouConfirmacao:false};
  if(contexto.confirmacaoAusente && !contexto.confirmacaoRecuperavel) return {terminal:{...terminal,
    classificacao:'gate_blocked',motivo:'runtime.unavailable'},recuperouConfirmacao:false};
  if(!trabalho.trabalho) return {terminal:{...terminal,classificacao:'gate_blocked',
    motivo:'phase.no-work-evidence'},recuperouConfirmacao:false};
  if(!contexto.respostaFinalPersistida) return {terminal:{...terminal,classificacao:'gate_blocked',
    motivo:'runtime.unavailable'},recuperouConfirmacao:false};
  return {terminal,recuperouConfirmacao:contexto.confirmacaoAusente!==null};
}

/**
 * I-33 (D12): falha da CONTA no caminho terminal do turno codex. Duas fontes do proprio runtime,
 * nunca texto do agente: o `task_complete.error` do rollout (valido e com o turno fechado) e o erro
 * nativo do `turn/completed` `failed` gravado pelo controller. O incidente de 18/09 tinha as duas.
 */
function falhaDeContaDoTerminal(terminal: TerminalCodex | undefined, rolloutConfiavel: boolean,
    snapshot: SnapshotController | null, agoraMs: number): { falha: SinalDeFalhaDeConta; fonte: string } | null {
  if (rolloutConfiavel && terminal?.falhaDeConta) return { falha: terminal.falhaDeConta, fonte: `${terminal.fonte}.error` };
  const nativo = snapshot?.terminalNativo;
  if (nativo?.status !== 'failed' || !nativo.erro) return null;
  const falha = falhaDeContaDoErroCodex(nativo.erro, agoraMs);
  return falha ? { falha, fonte: 'controller.turn/completed.error' } : null;
}

/**
 * Portao I04 do transporte do controller. Enumera o que falta para o sucesso ser prova,
 * nunca o contrario: devolve `null` so quando terminal nativo `completed`, estado sem erro
 * nem limitacao, correlacao de thread, cwd e turno e `close` real zero estao todos
 * demonstrados. Prefixo de texto nao e proveniencia: id de origem gerada nao vincula turno.
 */
function semProvaNativa(snapshot: SnapshotController, terminal: TerminalCodex, fonteVencedora: string | undefined,
    fechamento: { exitCode: number | null; signal: string | null; erro: string | null } | null,
    sessionId: string, cwd: string): string | null {
  const nativo = snapshot.terminalNativo;
  if (!nativo) {
    if (snapshot.erro || snapshot.limitacao) return 'estado do controller com erro ou limitacao tipada';
    if (snapshot.fonte.cwd !== cwd) return 'cwd da fonte divergente do despacho';
    if (snapshot.turno === null) return 'turno do estado ausente';
    if (snapshot.turno !== terminal.turnId) return 'turno do estado divergente do terminal observado';
    if (fonteVencedora !== 'rollout') return 'terminal observado fora do rollout fixado';
    if (terminal.turnIdOrigem !== 'explicito') return 'id de turno sem proveniencia explicita e sem vinculacao alternativa provada';
    return 'terminal nativo ausente na fonte do controller';
  }
  if (nativo.status !== 'completed') {
    const conhecido = nativo.status === 'failed' || nativo.status === 'interrupted';
    return `terminal nativo com status ${conhecido ? nativo.status : 'desconhecido'}`;
  }
  if (nativo.threadId !== sessionId) return 'terminal nativo de outra thread';
  if (snapshot.erro || snapshot.limitacao) return 'estado do controller com erro ou limitacao tipada';
  if (snapshot.fonte.cwd !== cwd) return 'cwd da fonte divergente do despacho';
  if (snapshot.turno !== nativo.turnId) return 'turno do estado divergente do terminal nativo';
  if (fonteVencedora !== 'rollout') return 'terminal observado fora do rollout fixado';
  if (terminal.turnIdOrigem !== 'explicito') return 'id de turno sem proveniencia explicita e sem vinculacao alternativa provada';
  if (terminal.turnId !== nativo.turnId) return 'turno observado divergente do terminal nativo';
  if (!fechamento || fechamento.exitCode !== 0 || fechamento.signal || fechamento.erro) return 'close real zero do controller ausente';
  return null;
}

function confirmacaoRecuperavel(prova:string|null,fechamento:{exitCode:number|null;signal:string|null;erro:string|null}|null,
    snapshot:SnapshotController|null):boolean {
  if(prova==='terminal nativo ausente na fonte do controller' || prova==='terminal nativo do controller ausente')
    return fechamento?.exitCode===0 && !fechamento.signal && !fechamento.erro;
  if(prova==='close real zero do controller ausente') return snapshot?.terminalNativo?.status==='completed';
  return false;
}

export const LIMITE_MORTE_MS = 600000;
export const INTERVALO_WATCH_MS = 1000;
export const MAX_ESPERA_ERRO_WATCH_MS = 30000;
export const MAX_FALHAS_WATCH = 12;
export const BLOCO_WATCH_BYTES = LIMITE_LINHA_CODEX + 65536;
interface FonteCursor {
  file: string; ino: number; tamanho: number; offset: number;
  parser: EstadoParserCodex; terminal: TerminalCodex | null;
  parcial?: boolean; descartandoCompacted?: boolean;
}
interface Cursor {
  schema: 'ork.session-cursor/v1'; sessionId: string; despachoEm: string;
  crescimentoEm: number; progressoEm?: number; esperaDesde?: number; heartbeatEm: number; fontes: Record<string, FonteCursor>;
}
/**
 * Variantes exclusivas: log supervisionado (histórica), controller do despacho, nativa claude-bg (I-34) ou o stream
 * supervisionado do grok (RM-067, `grok: 'streaming-json'`, com os mesmos sufixos do log supervisionado).
 */
interface RegistroSensor { logPath?: string; processoPath?: string; reciboPath?: string; controlador?: string; cwd?: string;
  nativo?: string; artefato?: { arquivo: string; sha256: string | null }; grok?: string; grokHome?: string; head?: string | null }
function lerJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  if (fs.statSync(file).size > 65536) throw new Error('metadado de sensor excessivo');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

interface DonoDoLock { identidade: IdentidadeProcesso | null; token: string; pid?: number }
/** Sem identidade, só o PID gravado inexistente prova a ausência. Dono antigo, sem identidade e sem PID, não prova nada. */
function donoAusente(dono: DonoDoLock): boolean {
  if (dono.identidade) return estadoProcesso(dono.identidade) === 'ausente';
  if (!Number.isSafeInteger(dono.pid) || dono.pid! <= 0) return false;
  try { process.kill(dono.pid!, 0); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/**
 * Sob o mutex de recovery: `true` quando o lock ficou livre (dono morto, lock sem dono vencido, ou
 * dono vivo que soltou o lock no meio da leitura) e `false` quando o dono segue vivo.
 */
function lockLiberado(lock: string, owner: string): boolean {
  try {
    const atual = lerJson<DonoDoLock>(owner);
    if (atual ? !donoAusente(atual) : Date.now() - fs.statSync(lock).mtimeMs < 60000) return false;
    if (atual) fs.unlinkSync(owner);
    fs.rmdirSync(lock);
    return true;
  } catch (e) {
    // O dono vivo pode soltar o lock entre o EEXIST e esta leitura: sumir aqui quer dizer lock livre, não falha.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw e;
  }
}

/** Recovery serializado: quem perde o mutex não remove lock recém-adquirido. */
function comLockWatcher<T>(dir: string, action: () => T): T | null {
  const lock = path.join(dir, 'watch.lock'), recover = path.join(dir, 'recover.lock');
  const identidade = identidadeProcesso(process.pid);
  const dono: DonoDoLock = { identidade, token: randomUUID(), ...(identidade ? {} : { pid: process.pid }) };
  const owner = path.join(lock, 'owner.json');
  const criar = () => { fs.mkdirSync(lock); gravarAtomico(owner, dono); };
  try { criar(); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    try { fs.mkdirSync(recover); } catch { return null; }
    try {
      if (!lockLiberado(lock, owner)) return null;
      try { criar(); } catch (erro) { if ((erro as NodeJS.ErrnoException).code === 'EEXIST') return null; throw erro; }
    } finally { fs.rmdirSync(recover); }
  }
  try { return action(); }
  finally {
    if (lerJson<{ token: string }>(owner)?.token === dono.token) { fs.unlinkSync(owner); fs.rmdirSync(lock); }
  }
}

/**
 * `agoraMs` só vem quando o relógio é injetado. Sem ele, a referência de "evento do futuro" é o
 * relógio depois da leitura: a linha que o runtime anexou durante a observação não é futura, e
 * descartá-la perdia o terminal do turno.
 */
function lerFonte(file: string, anterior: FonteCursor | undefined, agoraMs: number | undefined, sessionId: string, fixada?: FonteController): {
  cursor: FonteCursor; cresceu: boolean; quando: number; bytes: number; temMais: boolean;
} {
  const fd = fs.openSync(file, fixada
    ? fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK : 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (fixada) {
      // A validação anterior do sensor não autentica um pathname reaberto depois.
      // Os bytes precisam vir do próprio descritor vinculado à identidade fixada.
      const pai = fs.statSync(path.dirname(file));
      if (file !== fixada.rollout || !stat.isFile() || stat.ino !== fixada.rolloutIno ||
          stat.dev !== fixada.rolloutDev || stat.uid !== fixada.uid || escritaAlheia(stat.mode, path.dirname(file), fixada.uid) ||
          fs.realpathSync(file) !== file || !pai.isDirectory() || pai.uid !== fixada.uid ||
          escritaAlheia(pai.mode, path.dirname(file), fixada.uid)) {
        throw new Error('runtime.unavailable: descritor consumidor de rollout divergente da fonte fixada');
      }
    }
    const mesmo = anterior?.file === file && anterior.ino === stat.ino && stat.size >= anterior.offset;
    const parser = new ParserCodex(mesmo ? anterior.parser : undefined);
    // Corrupção já observada continua relevante depois de truncamento/rotação.
    parser.estado.invalido ||= anterior?.parser.invalido ?? false;
    let offset = mesmo ? anterior.offset : 0;
    const buffer = Buffer.alloc(Math.min(BLOCO_WATCH_BYTES, stat.size - offset));
    const n = fs.readSync(fd, buffer, 0, buffer.length, offset);
    const agora = agoraMs ?? Date.now();
    let inicio = 0;
    let descartandoCompacted = mesmo && anterior?.descartandoCompacted === true;
    if (descartandoCompacted) {
      const quebra = buffer.subarray(0, n).indexOf(10);
      if (quebra < 0) {
        offset += n;
        return { cursor: { file, ino: stat.ino, tamanho: stat.size, offset, parser: parser.estado,
          terminal: mesmo ? anterior.terminal : null, parcial: false, descartandoCompacted: true },
          cresceu: false, quando: Math.min(agora, stat.mtimeMs), bytes: n, temMais: stat.size > offset };
      }
      inicio = quebra + 1;
      offset += inicio;
      descartandoCompacted = false;
    }
    const trecho = buffer.subarray(inicio, n);
    const fim = trecho.lastIndexOf(10);
    let terminal = mesmo ? anterior.terminal : null;
    if (fim >= 0) {
      for (const linha of trecho.subarray(0, fim + 1).toString('utf8').split('\n')) {
        let e;
        try { e = JSON.parse(linha); } catch { continue; }
        if ((e?.type === 'thread.started' && e.thread_id !== sessionId) ||
            (e?.type === 'session_meta' && e.payload?.id !== sessionId)) throw new Error('log/rollout pertence a outra sessão');
      }
      for (const t of parser.push(trecho.subarray(0, fim + 1), agora)) terminal = t;
      offset += fim + 1;
    } else if (trecho.length >= LIMITE_LINHA_CODEX) {
      // O observador descarta `compacted` ate a quebra seguinte sem carregar a linha inteira.
      // Qualquer outra linha excessiva continua invalidando a fonte e liberando o cursor.
      descartandoCompacted = linhaLongaEhCompacted(trecho);
      if (!descartandoCompacted) parser.estado.invalido = true;
      offset += trecho.length;
    }
    if (parser.estado.turnoAberto || (terminal?.numeroTurno ?? 0) < parser.estado.turnos) terminal = null;
    const parcial = n < BLOCO_WATCH_BYTES && stat.size > offset;
    return { cursor: { file, ino: stat.ino, tamanho: stat.size, offset, parser: parser.estado, terminal, parcial,
      ...(descartandoCompacted ? { descartandoCompacted: true } : {}) },
      cresceu: parser.eventosValidos > 0,
      quando: Math.min(agora, stat.mtimeMs), bytes: n, temMais: stat.size > offset };
  } finally { fs.closeSync(fd); }
}

function conferirRegistro(dir: string, registro: RegistroSensor): void {
  // A variante nativa não declara arquivo: a fonte é o `claude agents` e o cwd do despacho.
  if (registro.nativo !== undefined) {
    if (registro.logPath || registro.processoPath || registro.reciboPath || registro.controlador)
      throw new Error('registro de sensor mistura fonte nativa e arquivo');
    return;
  }
  const esperado = path.join(dir, 'sessoes') + path.sep;
  for (const file of [registro.logPath, registro.processoPath, registro.reciboPath, registro.controlador].filter(Boolean) as string[]) {
    if (!path.resolve(file).startsWith(esperado) ||
        (fs.existsSync(file) && !fs.realpathSync(file).startsWith(esperado))) throw new Error('fonte de sensor fora do diretório canônico de sessões');
  }
  // A variante do controller dispensa logPath; a histórica continua exigindo o log e seus sufixos.
  if (registro.controlador) {
    if (registro.logPath || registro.processoPath || registro.reciboPath) throw new Error('registro de sensor mistura controller e log supervisionado');
    return;
  }
  if (!registro.logPath) throw new Error('registro de sensor sem fonte declarada');
  if ((registro.processoPath && registro.processoPath !== registro.logPath + '.process.json') ||
      (registro.reciboPath && registro.reciboPath !== registro.logPath + '.exit.json')) throw new Error('recibo não corresponde ao log registrado');
}

/**
 * GO-FIX 3 (achado 1): apaga os cursores da pasta de sensores e as pastas que a observação
 * criou, da mais funda para a raiz. Pasta que já sumiu, ou que ganhou entrada alheia, fica
 * com o dono da remoção.
 */
function desfazerNaThreadRemovida(pasta: string, criadas: readonly string[]): void {
  for (const cursor of ['cursor.json', 'cursor-claude.json', 'cursor-grok.json']) {
    try { fs.rmSync(path.join(pasta, cursor), { force: true }); } catch { /* pasta já removida */ }
  }
  for (const nivel of [...criadas].reverse()) {
    try { fs.rmdirSync(nivel); } catch { /* já removida ou não vazia */ }
  }
}

export interface ResultadoWatcher { sessionId: string; thread: string; concluido: boolean; ocupado?: boolean; bytesLidos: number; classificacao?: string;
  /** I-34: observação claude-bg inconclusiva além do limite; o laço para sem gate. */
  encerrado?: boolean; espera?: string }

export interface ResultadoReconciliacaoWatcher {
  thread: string;
  sessionId: string | null;
  estado: 'ignorada' | 'acompanhada' | 'concluida' | 'parada';
  detalhe: string;
}
interface OpcoesObservacao {
  agoraMs?: number; rollout?: string | null;
  /** Vínculo já resolvido pelo dispatcher, reconferido em cada leitura. */
  threadId?: string;
  /** I-34: consulta nativa injetável em teste, como `rollout` no Codex. */
  consultaClaude?: () => ConsultaAgentesNativos;
  /** RM-075: tela final injetável para a matriz claude-bg. */
  telaClaude?: () => { ok: boolean; texto: string };
  /** RM-075: prova pré-lida que autoriza atravessar somente o SESSION_STATE_SPLIT deste despacho. */
  taskCompleteFixado?: TaskCompleteFixado;
  /** RM-131 (R5): a batida não encerra por silêncio a sessão Codex cujo controller ou runtime continua vivo. */
  preservarViva?: boolean;
  /** Porta interna de teste; a produção usa a forma central real. */
  executorDoPedido?: (forma: FormaAutomaticaDoPedido, pedido: PedidoAbertoDeConducao) => EfeitoDoPedido;
}

/** D4: depois do resultado da sessão, o observador usa a mesma função central da batida. */
function executarPedidoAposObservacao(carregado: ManifestoCarregado, threadId: string,
  opcoes: OpcoesObservacao): void {
  const thread = lerThread(carregado.raiz, threadId);
  const bloco = thread.blocos?.find((b) => b.fases.includes(thread.faseAtual));
  if (thread.modo !== 'auto' || bloco?.pausa !== false) return;
  // Lazy para não fechar o ciclo phase -> session-watcher -> executor -> phase na inicialização.
  const executor = require('./executor-pedido-conducao') as typeof import('./executor-pedido-conducao');
  const verify = require('./verify') as typeof import('./verify');
  executor.executarPedidoDaThread(carregado.raiz, threadId, {
    origem: 'sessions.watch', head: verify.commitReal(thread.worktree ?? carregado.raiz), faseElegivel: null,
    executar: opcoes.executorDoPedido ?? ((forma, pedido) => executor.executarFormaDoPedido(carregado, forma, pedido)),
  });
}

/** Diagnóstico fechado: mensagens de E/S e JSON podem conter caminhos e segredos. */
function diagnosticoWatcher(e: unknown): { erro: string; transitorio: boolean; categoria: string; code: string | null; construtor: string } {
  const erro = e as NodeJS.ErrnoException;
  const code = ['ENOENT', 'EAGAIN', 'EBUSY', 'EINTR', 'EACCES', 'EPERM', 'EIO', 'ENOSPC', 'SESSION_STATE_SPLIT']
    .includes(erro?.code ?? '') ? erro.code! : null;
  const nome = e instanceof Error ? e.constructor.name : '';
  const construtor = ['Error', 'SyntaxError', 'TypeError', 'RangeError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError']
    .includes(nome) ? nome : 'desconhecido';
  const base = { code, construtor };
  const mensagem = erro?.message ?? '';
  if (mensagem === 'prazo de observação esgotado') return { ...base, categoria: 'observacao.prazo',
    erro: 'nenhuma observação bem-sucedida dentro do orçamento de espera', transitorio: false };
  // Só motivos literais do núcleo saem no diagnóstico: nenhum conteúdo de metadado.
  const motivos = ['sessão do controller divergente', 'instância do controller divergente',
    'vínculo thread/fase/prompt do controller divergente', 'cwd do controller divergente',
    'identidade do controller divergente da registrada', 'identidade do runtime divergente da registrada',
    'rollout do controller ausente', 'rollout do controller divergente do registrado',
    'rollout do controller rotacionado sem vínculo provado com a fonte fixada',
    'descritor consumidor de rollout divergente da fonte fixada'];
  const permissao = [MOTIVO_PASTA_ALHEIA, MOTIVO_ROLLOUT_ALHEIO].find(m => mensagem === `runtime.unavailable: ${m}`);
  // RM-131 (R2): a permissão do rollout tem correção certa, e o diagnóstico diz a causa no lugar do texto genérico.
  if (permissao) return { ...base, categoria: mensagem, erro: permissao, transitorio: false };
  const metadado = /^runtime\.unavailable: metadado (state\.json|launch\.json|process-launch\.json) de controller (inválido|ausente)$/.test(mensagem);
  const categoria = metadado || motivos.some(m => mensagem === `runtime.unavailable: ${m}`) ? mensagem
    : mensagem === 'controlador registrado divergente do despacho' ? 'controller.registro-divergente'
    : mensagem === 'despacho do controller sem cwd registrado' ? 'controller.cwd-ausente'
    : mensagem.startsWith('runtime.unavailable:') ? 'runtime.unavailable: motivo não categorizado'
    : code ? `io.${code}` : construtor;
  if (code === 'SESSION_STATE_SPLIT') return { ...base, categoria: 'estado.dividido',
    erro: 'estado canônico temporariamente sem vínculo; auditoria será repetida', transitorio: true };
  if (['ENOENT', 'EAGAIN', 'EBUSY', 'EINTR'].includes(erro?.code ?? ''))
    return { ...base, categoria, erro: `leitura temporariamente indisponível (${erro.code})`, transitorio: true };
  if (mensagem === 'runtime.unavailable: rollout do controller ausente' ||
      mensagem === 'runtime.unavailable: rollout do controller sem session_meta conferível')
    return { ...base, categoria, erro: 'fonte do runtime ainda não está pronta', transitorio: true };
  if (e instanceof SyntaxError || /^JSON invalido em /.test(erro?.message ?? '') ||
      metadado)
    return { ...base, categoria: metadado ? categoria : 'json.invalido', erro: 'metadado JSON indisponível ou incompleto', transitorio: true };
  if (/^(ingestão ocupada|creation\.busy:)/.test(erro?.message ?? ''))
    return { ...base, categoria: 'observacao.ocupada', erro: 'observação ocupada; nova tentativa agendada', transitorio: true };
  return { ...base, categoria, erro: 'falha permanente na observação; confira vínculo e fonte do sensor', transitorio: false };
}

/**
 * RM-131 (R2): causa e correção do `session_watcher_error` do despacho. O motivo é o texto literal do sensor, sem caminho nem
 * conteúdo lido; erro que não saiu dele mantém o texto genérico.
 */
export function recusaDaFonteNoDespacho(e: unknown): { erro: string; correcao?: string } {
  const motivo = motivoDaFonteRecusada(e);
  if (motivo === null) return { erro: 'fonte ou prontidao do watcher invalida' };
  return { erro: motivo, correcao: [MOTIVO_PASTA_ALHEIA, MOTIVO_ROLLOUT_ALHEIO].includes(motivo)
    ? 'rode `chmod go-w` na pasta do rollout e no arquivo dele; escrita só de grupo também é aceita com o CODEX_HOME em 0700'
    : 'rode `ork doctor` e confira a sessão com `ork thread status`; a próxima batida lê a fonte de novo' };
}
const errosRegistrados = new WeakSet<object>();
interface SerieErroWatcher {
  falhasConsecutivas: number;
  etapa: 'inicial' | 'final';
  encerramento?: 'recuperado' | 'tentativas' | 'prazo' | 'permanente';
}
function registrarErroWatcher(raiz: string, threadId: string, sessionId: string, e: unknown, serie?: SerieErroWatcher): boolean {
  if (!serie && e && typeof e === 'object' && errosRegistrados.has(e)) return true;
  const dados = diagnosticoWatcher(e);
  if (dados.categoria === 'observacao.ocupada') return true;
  const registrado = registrarSeExiste(dirThread(raiz, threadId), threadId, 'session_watcher_error', {
    sessionId, motivo: 'runtime.unavailable', ...dados, ...serie,
    transitorio: dados.transitorio && (!serie?.encerramento || serie.encerramento === 'recuperado'), origem: 'sessions.watch',
  });
  if (registrado && e && typeof e === 'object') errosRegistrados.add(e);
  return registrado !== null;
}

/** Falhar ao diagnosticar não troca o erro observado nem interrompe o retry transitório. */
function tentarRegistrarErroWatcher(...args: Parameters<typeof registrarErroWatcher>): boolean {
  try { return registrarErroWatcher(...args); } catch { return false; }
}

function observarSemDiagnostico(carregado: ManifestoCarregado, sessionId: string, opcoes: OpcoesObservacao): ResultadoWatcher {
  return observarSessaoResolvida(carregado, sessionId, resolverSessao(carregado.raiz, sessionId, opcoes.threadId), opcoes);
}

export function observarSessao(carregado: ManifestoCarregado, sessionId: string, opcoes: OpcoesObservacao = {}): ResultadoWatcher {
  let threadId = opcoes.threadId;
  try {
    const resolvida = resolverSessao(carregado.raiz, sessionId, threadId);
    // Recusa de entrada sem despacho não é falha de um watcher ancorado.
    threadId = resolvida.sessao.origem !== 'adocao' && resolvida.sessao.despachadaEm
      ? resolvida.thread.id : undefined;
    return observarSessaoResolvida(carregado, sessionId, resolvida, opcoes);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'SESSION_STATE_SPLIT' && threadId) {
      const thread = lerThread(carregado.raiz, threadId);
      const registrada = thread.sessoes.find(s => s.sessionId === sessionId);
      if (registrada) {
        const sessao = exigirSessaoDespachada(registrada, sessionId);
        const prova = taskCompleteFixadoDaSessao(carregado.raiz, thread, sessao,
          lerLedger(dirThread(carregado.raiz, threadId)), opcoes.agoraMs ?? Date.now());
        if (prova) return observarSessaoResolvida(carregado, sessionId, { thread, sessao },
          { ...opcoes, taskCompleteFixado: prova });
      }
    }
    if (threadId) tentarRegistrarErroWatcher(carregado.raiz, threadId, sessionId, e);
    throw e;
  }
}

type SessaoObservada = Pick<ReturnType<typeof exigirSessaoDespachada>, 'sessionId' | 'despachadaEm'>;
const doDespacho = (e: EventoLedger, sessao: SessaoObservada): boolean =>
  e.sessionId === sessao.sessionId && e.despachoEm === sessao.despachadaEm;

/** O último observador iniciado para este despacho continua vivo pela identidade do processo. */
export function observadorVivo(eventos: readonly EventoLedger[], sessao: SessaoObservada): boolean {
  const iniciado = eventos.filter(e => e.tipo === 'session_watcher_started' && doDespacho(e, sessao)).at(-1);
  const identidade = iniciado?.identidade as IdentidadeProcesso | undefined;
  return !!identidade && iniciado?.pid === identidade.pid && estadoProcesso(identidade) === 'vivo';
}

/** RM-131 (R2): com a fonte recusada no despacho, o HEAD do GO ficou no erro dele, e não no registro da fonte. */
function headDoDespacho(eventos: readonly EventoLedger[], sessao: SessaoObservada): string | null {
  const guardado = eventos.filter(e => ['session_sensor_registered', 'session_watcher_error'].includes(e.tipo) &&
    doDespacho(e, sessao) && typeof e.head === 'string').at(-1)?.head;
  return typeof guardado === 'string' ? guardado : null;
}

/**
 * RM-131 (R7): grava o fim da sessão Codex sem observador, provado pelo estado do controller. A conclusão exige trabalho
 * vinculado ao despacho; o pedido tipado da sessão à condução prevalece; resultado que já existe é devolvido como está. O
 * controller não é o rollout, então o resultado nunca declara conclusão nativa. Não chamar com `comLockDeSessao` já tomada.
 */
export function gravarFimPeloController(raiz: string, threadId: string, sessao: ReturnType<typeof exigirSessaoDespachada>,
    fim: FimPeloController, origem: string): EventoLedger | null {
  const dir = dirThread(raiz, threadId), sessionId = sessao.sessionId;
  return comLockDeSessao(dir, () => {
    const atuais = lerLedger(dir);
    const pronto = atuais.find(e => e.tipo === 'phase_result' && e.sessionId === sessionId &&
      (e.despachoEm === undefined || e.despachoEm === sessao.despachadaEm));
    if (pronto) return pronto;
    if (paradaPedida(dir, atuais, sessionId, sessao.despachadaEm)) return null;
    const pedido = pedidoDaConducao(atuais, sessionId, sessao.despachadaEm);
    const trabalho = evidenciaDeTrabalhoDaSessao(atuais, sessao, { cwd: fim.fonte.cwd, headNoDespacho: headDoDespacho(atuais, sessao) });
    const motivo = pedido?.motivo ?? (trabalho.trabalho ? null : 'phase.no-work-evidence');
    const classificacao = motivo === null ? 'fase_concluida' : 'gate_blocked';
    let perfil: ReturnType<typeof perfilDoRegistro> = null;
    try { perfil = perfilDoRegistro(atuais, sessao); } catch { /* perfil inválido não impede registrar o fim provado */ }
    const dados = { fase: sessao.fase, sessionId, despachoEm: sessao.despachadaEm,
      sensorResultId: `codex:${createHash('sha256').update(sessionId + '|' + sessao.despachadaEm).digest('hex')}`,
      classificacao, motivo, runtime: 'codex',
      fonte: pedido ? `mcp.request_conduction: ${pedido.detalhe}` : 'controller: turno completed e processo encerrado com saída 0',
      fonteVencedora: null, turnId: fim.terminalNativo.turnId, exitCode: fim.fechamento.exitCode, exitCodeFonte: fim.fechamento.fonte,
      signal: fim.fechamento.signal, duracaoMs: fim.fechamento.duracaoMs, duracaoFonte: fim.fechamento.fonte,
      ok: motivo === null, conclusaoNativa: false, conclusaoNativaAusente: 'sem observador do rollout',
      estado: motivo === null ? 'concluida' : 'bloqueada', observadoEm: fim.fechamento.em, gate: 'phase.dispatch', origem,
      trabalhoDaSessao: trabalho, ...(perfil ? { perfil } : {}),
      ...(pedido ? { detalhe: pedido.detalhe, correcao: pedido.comando, comando: pedido.comando,
        pedidoConducao: { contrato: 'ork.pedido-conducao/v1', despacho: pedido.despacho, estado: 'aberto' } } : {}) };
    registrar(dir, threadId, classificacao, dados);
    return registrar(dir, threadId, 'phase_result', dados);
  });
}

/** O que o chamador de `encerrarFaseProvada` já tem, e as leituras do runtime injetáveis em teste. */
export interface OpcoesDoEncerramento extends Pick<OpcoesObservacao, 'agoraMs' | 'consultaClaude' | 'telaClaude'> {
  /** O ledger que o chamador acabou de ler: com ele, o encerramento sem prova não lê o ledger de novo. */
  eventos?: readonly EventoLedger[];
}

/**
 * RM-131 (R13): grava o fim da sessão que terminou a fase e ficou sem resultado. `true` quando o resultado dela está no
 * ledger, gravado agora ou antes. Sem prova do fim, nada é gravado. Não chamar com `comLockDeSessao` já tomada.
 */
export function encerrarFaseProvada(raiz: string, threadId: string, sessionId: string, opcoes: OpcoesDoEncerramento = {}): boolean {
  const thread = lerThread(raiz, threadId), dir = dirThread(raiz, threadId);
  const registrada = thread.sessoes.filter(s => s.sessionId === sessionId).at(-1);
  if (!registrada || registrada.origem === 'adocao' || typeof registrada.despachadaEm !== 'string') return false;
  const sessao = exigirSessaoDespachada(registrada, sessionId);
  const eventos = opcoes.eventos ?? lerLedger(dir);
  if (eventos.some(e => e.tipo === 'phase_result' && e.sessionId === sessionId &&
      (e.despachoEm === undefined || e.despachoEm === sessao.despachadaEm))) return true;
  if (paradaPedida(dir, eventos, sessionId, sessao.despachadaEm)) return false;
  if (sessao.runtime === 'codex') {
    // O observador vivo lê o rollout, que diz mais que o controller: o fim é dele.
    if (observadorVivo(eventos, sessao)) return false;
    const situacao = situacaoDaSessaoCodex(raiz, thread, sessao, eventos);
    return situacao.estado === 'concluida' && gravarFimPeloController(raiz, threadId, sessao, situacao.fim, 'sessions.watch') !== null;
  }
  if (sessao.runtime !== 'claude-bg') return false;
  const chave = createHash('sha256').update(sessionId + '|' + sessao.despachadaEm).digest('hex');
  return encerrarClaudeProvada({ raiz, thread, sessao, dir, chave, eventos, agoraMs: opcoes.agoraMs ?? Date.now(),
    consulta: opcoes.consultaClaude, tela: opcoes.telaClaude })?.concluido === true;
}

/**
 * RM-064 T9: a batida não depende do processo watcher ter nascido. Para a última sessão
 * despachada e verificada, recompõe a fonte do próprio despacho, observa o runtime diretamente
 * e, depois do mesmo limite do watcher, registra uma parada tipada que o retry consegue tratar.
 */
export function reconciliarSessaoSemWatcher(carregado: ManifestoCarregado, threadId: string,
  agoraMs = Date.now()): ResultadoReconciliacaoWatcher {
  const thread = lerThread(carregado.raiz, threadId);
  const sessao = thread.sessoes.at(-1);
  const ignorada = (detalhe: string): ResultadoReconciliacaoWatcher => ({ thread: threadId,
    sessionId: sessao?.sessionId ?? null, estado: 'ignorada', detalhe });
  if (thread.status === 'fechada' || !sessao || sessao.verificada !== true ||
      !['codex', 'claude-bg', 'grok'].includes(sessao.runtime) || typeof sessao.despachadaEm !== 'string')
    return ignorada('sem sessão despachada e verificada que o watcher possa reconciliar');
  const dir = dirThread(carregado.raiz, threadId);
  let eventos = lerLedger(dir);
  if (paradaPedida(dir, eventos, sessao.sessionId, sessao.despachadaEm))
    return { thread: threadId, sessionId: sessao.sessionId, estado: 'parada', detalhe: 'parada pedida por sessions.stop' };
  if (eventos.some(e => e.tipo === 'phase_result' && e.sessionId === sessao.sessionId &&
      (e.despachoEm === undefined || e.despachoEm === sessao.despachadaEm)))
    return ignorada('sessão já possui phase_result');
  if (observadorVivo(eventos, exigirSessaoDespachada(sessao, sessao.sessionId)))
    return ignorada('watcher verificado continua vivo');

  try {
    const registro = eventos.filter(e => e.tipo === 'session_sensor_registered' && e.sessionId === sessao.sessionId &&
      e.despachoEm === sessao.despachadaEm).at(-1);
    if (!registro && sessao.runtime === 'claude-bg') {
      garantirFonteClaude(carregado.raiz, thread, exigirSessaoDespachada(sessao, sessao.sessionId));
    } else if (!registro && sessao.runtime === 'codex') {
      const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessao.sessionId).at(-1);
      const controlador = (despacho?.controlador ?? sessao.controlador) as string | undefined;
      const cwd = despacho?.cwd as string | undefined;
      if (controlador && cwd) {
        const fonte = { controlador, cwd };
        validarRegistroWatcher(carregado.raiz, sessao.sessionId, fonte);
        comLockDeSessao(dir, () => {
          const atuais = lerLedger(dir);
          if (!atuais.some(e => e.tipo === 'session_sensor_registered' && e.sessionId === sessao.sessionId &&
              e.despachoEm === sessao.despachadaEm)) {
            const head = headDoDespacho(atuais, exigirSessaoDespachada(sessao, sessao.sessionId));
            registrar(dir, threadId, 'session_sensor_registered', { fase: sessao.fase, sessionId: sessao.sessionId,
              despachoEm: sessao.despachadaEm, ...fonte, origem: 'conducao.batida', ...(head ? { head } : {}),
              ...(despacho?.perfil ? { perfil: despacho.perfil } : {}) });
          }
        });
      }
    }
    const observado = observarSessao(carregado, sessao.sessionId, { threadId, agoraMs, preservarViva: true });
    if (!observado.ocupado) {
      const observadoEm = new Date(agoraMs).toISOString();
      comLockDeSessao(dir, () => {
        const atuais = lerLedger(dir);
        if (!atuais.some(e => e.tipo === 'session_watcher_observed' && e.sessionId === sessao.sessionId &&
            e.despachoEm === sessao.despachadaEm && e.ts === observadoEm)) {
          registrar(dir, threadId, 'session_watcher_observed', { ts: observadoEm, fase: sessao.fase,
            sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm, origem: 'conducao.batida' });
        }
      });
    }
    if (observado.concluido) return { thread: threadId, sessionId: sessao.sessionId,
      estado: 'concluida', detalhe: `runtime observado: ${observado.classificacao ?? 'terminal'}` };
    return { thread: threadId, sessionId: sessao.sessionId, estado: 'acompanhada',
      detalhe: observado.ocupado ? 'observação ocupada; nova batida repetirá' : 'runtime ainda sem terminal' };
  } catch (erro) {
    eventos = lerLedger(dir);
    if (paradaPedida(dir, eventos, sessao.sessionId, sessao.despachadaEm))
      return { thread: threadId, sessionId: sessao.sessionId, estado: 'parada', detalhe: 'parada pedida por sessions.stop' };
    // `observarSessao` diagnostica sua própria falha; a recomposição estrutural passa pelo mesmo
    // recibo. Só depois do limite a batida transforma a ausência persistente em parada.
    tentarRegistrarErroWatcher(carregado.raiz, threadId, sessao.sessionId, erro);
    eventos = lerLedger(dir);
    const despachada = exigirSessaoDespachada(sessao, sessao.sessionId);
    // RM-131 (R5): sem a fonte, o estado do controller diz se a sessão vive ou se já terminou, antes de contar o prazo.
    const situacao = situacaoDaSessaoCodex(carregado.raiz, thread, despachada, eventos);
    if (situacao.estado === 'viva') return { thread: threadId, sessionId: sessao.sessionId,
      estado: 'acompanhada', detalhe: 'fonte indisponível; o processo da sessão continua vivo' };
    if (situacao.estado === 'concluida') {
      const fim = gravarFimPeloController(carregado.raiz, threadId, despachada, situacao.fim, 'conducao.batida');
      return { thread: threadId, sessionId: sessao.sessionId, estado: fim?.classificacao === 'fase_concluida' ? 'concluida' : 'parada',
        detalhe: fim ? `fim pelo controller: ${String(fim.motivo ?? fim.classificacao)}` : 'parada pedida por sessions.stop' };
    }
    const doIntervalo = eventosDoIntervalo(eventos, despachada);
    const uteis = doIntervalo.filter(e =>
      ['runtime_heartbeat', 'runtime_event', 'runtime_stop', 'runtime_subagent_stop', 'commit',
        'mcp_git_committed', 'sessao_bloqueada', 'sessao_destravada'].includes(e.tipo));
    const observacoesBoas = doIntervalo.filter(e => e.sessionId === sessao.sessionId &&
      (e.tipo === 'session_watcher_observed' || e.tipo === 'session_watcher_error' && e.encerramento === 'recuperado'));
    const ultimaObservacao = Math.max(Date.parse(sessao.despachadaEm),
      ...[...uteis, ...observacoesBoas].map(e => Date.parse(e.ts)).filter(Number.isFinite));
    const errosDaSerie = doIntervalo.filter(e => e.tipo === 'session_watcher_error' && e.sessionId === sessao.sessionId &&
      e.encerramento !== 'recuperado').map(e => Date.parse(e.ts)).filter(ts => Number.isFinite(ts) && ts >= ultimaObservacao);
    const primeiroErro = errosDaSerie.length > 0 ? Math.min(...errosDaSerie) : Number.NEGATIVE_INFINITY;
    const ultimoUtil = Math.max(ultimaObservacao, primeiroErro);
    if (agoraMs - ultimoUtil < LIMITE_MORTE_MS) return { thread: threadId, sessionId: sessao.sessionId,
      estado: 'acompanhada', detalhe: 'fonte ainda indisponível dentro do limite de estabilidade' };
    const sessionId = sessao.sessionId;
    const chave = createHash('sha256').update(sessionId + '|' + sessao.despachadaEm).digest('hex');
    const sensorResultId = `codex:${chave}`;
    comLockDeSessao(dir, () => {
      const atuais = lerLedger(dir);
      if (atuais.some(e => e.tipo === 'phase_result' && e.sessionId === sessao.sessionId &&
          e.despachoEm === sessao.despachadaEm)) return;
      const pedido = pedidoDaConducao(atuais, sessao.sessionId, sessao.despachadaEm);
      const dados = { fase: sessao.fase, sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm,
        sensorResultId, classificacao: 'gate_blocked', motivo: pedido?.motivo ?? 'runtime.unavailable', runtime: sessao.runtime,
        fonte: pedido ? 'mcp.request_conduction: parada intencional tipada pela sessão'
          : 'conducao.batida: sessão verificada sem watcher e sem evento útil', fonteVencedora: null,
        ok: false, conclusaoNativa: false, conclusaoNativaAusente: 'watcher ausente e fonte indisponível além do limite',
        estado: 'bloqueada', observadoEm: new Date(agoraMs).toISOString(), gate: 'phase.dispatch',
        origem: 'conducao.batida', morteLatenciaMs: agoraMs - ultimoUtil,
        ...(pedido ? { detalhe: pedido.detalhe, correcao: pedido.comando, comando: pedido.comando,
          pedidoConducao: { contrato: 'ork.pedido-conducao/v1', despacho: pedido.despacho, estado: 'aberto' } } : {}) };
      if (!pedido) registrar(dir, threadId, 'sessao_morta', dados);
      registrar(dir, threadId, 'gate_blocked', dados);
      registrar(dir, threadId, 'phase_result', dados);
    });
    return { thread: threadId, sessionId: sessao.sessionId, estado: 'parada',
      detalhe: pedidoDaConducao(lerLedger(dir), sessao.sessionId, sessao.despachadaEm)
        ? 'sessão parou com pedido tipado para a condução'
        : 'sessão verificada sem watcher e sem evento útil além do limite' };
  }
}

function observarSessaoResolvida(carregado: ManifestoCarregado, sessionId: string,
  { thread, sessao: registrada }: ReturnType<typeof resolverSessao>, opcoes: OpcoesObservacao): ResultadoWatcher {
  const sessao = exigirSessaoDespachada(registrada, sessionId);
  if (sessao.runtime !== 'codex' && sessao.runtime !== 'claude-bg' && sessao.runtime !== 'grok')
    throw new Error('watch requer sessão Codex ou claude-bg ou grok registrada');
  const now = opcoes.agoraMs ?? Date.now();
  if (!Number.isFinite(now)) throw new Error('relógio inválido');
  const dir = dirThread(carregado.raiz, thread.id);
  const chave = createHash('sha256').update(sessionId + '|' + sessao.despachadaEm).digest('hex');
  const base: ResultadoWatcher = { sessionId, thread: thread.id, concluido: false, bytesLidos: 0 };
  const pasta = path.join(dir, 'sensores', chave);
  // Processo destacado não recria a thread de um projeto apagado: a pasta de sensores nasce
  // sem `recursive`, só dentro de uma thread presente, e a ausência encerra a observação.
  const removida: ResultadoWatcher = { ...base, encerrado: true, espera: THREAD_REMOVIDA };
  // GO-FIX 3 (achado 1): a thread pode sumir entre a checagem e a criação. O que esta observação
  // criou ou gravou numa thread que sumiu é desfeito, para um `rm -rf` concorrente não esbarrar
  // em `sensores/` recriado nem deixar cursor órfão.
  const criadas: string[] = [];
  const desfazer = (): ResultadoWatcher => { desfazerNaThreadRemovida(pasta, criadas); return removida; };
  try {
    if (!threadPresente(dir)) return removida;
    for (const nivel of [path.dirname(pasta), pasta]) {
      try { fs.mkdirSync(nivel); criadas.push(nivel); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    }
    if (!threadPresente(dir)) return desfazer();
    if (sessao.runtime === 'claude-bg') {
      const r = comLockWatcher(pasta, () => observarClaudeSobLock({ raiz: carregado.raiz,
        thread, sessao, dir, pasta, chave, agoraMs: now, limiteMs: LIMITE_MORTE_MS, consulta: opcoes.consultaClaude,
        tela: opcoes.telaClaude, carregado })) ?? { ...base, ocupado: true };
      return threadPresente(dir) ? r : desfazer();
    }
    // RM-067 (F2): o grok tem observador próprio (stream, recibo do supervisor e pasta da sessão), no mesmo lock.
    if (sessao.runtime === 'grok') {
      const r = comLockWatcher(pasta, () => observarGrokSobLock({ raiz: carregado.raiz, thread, sessao, dir, pasta, chave,
        agoraMs: now, limiteMs: LIMITE_MORTE_MS, relogioReal: opcoes.agoraMs === undefined })) ?? { ...base, ocupado: true };
      return threadPresente(dir) ? r : desfazer();
    }
    let contaParaReconciliar: { perfil: NonNullable<ReturnType<typeof perfilDoRegistro>>; falha: SinalDeFalhaDeConta;
      esgotadoAte: string; erroEm: string } | null = null;
    const observado: ResultadoWatcher | null = comLockWatcher(pasta, () => {
    const eventos = lerLedger(dir), resultadoId = `codex:${chave}`;
    if (paradaPedida(dir, eventos, sessionId, sessao.despachadaEm))
      return { ...base, concluido: true, classificacao: 'parada_pedida' };
    const pronto = eventos.find(e => e.tipo === 'phase_result' && e.sensorResultId === resultadoId);
    if (pronto) return { ...base, concluido: true, classificacao: String(pronto.classificacao) };
    const registro = eventos.filter(e => e.tipo === 'session_sensor_registered' &&
      e.sessionId === sessionId && e.despachoEm === sessao.despachadaEm).at(-1) as (RegistroSensor & object) | undefined;
    if (registro) conferirRegistro(dir, registro);
    // I-33 (D4): o rollout mora no CODEX_HOME do perfil que despachou, nunca no do processo.
    const perfil = perfilDoRegistro(eventos, sessao);
    // Fonte do controller validada ANTES de ler rollout ou escrever cursor.
    let fonteControlador: FonteController | null = null, snapshot: SnapshotController | null = null;
    let taskCompleteFixado = opcoes.taskCompleteFixado ?? null;
    let cwdDespacho: string | undefined;
    if (registro?.controlador) {
      const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessionId).at(-1);
      if (despacho?.controlador !== undefined && despacho.controlador !== registro.controlador) throw new Error('controlador registrado divergente do despacho');
      const cwd = (despacho?.cwd ?? registro.cwd) as string | undefined;
      if (!cwd) throw new Error('despacho do controller sem cwd registrado');
      cwdDespacho = cwd;
      fonteControlador = registrarFonteController(registro.controlador, {
        dirSessoes: path.join(dir, 'sessoes'), sessionId, cwd, despachoEm: sessao.despachadaEm, agoraMs: now,
        fixacao: path.join(dir, 'sessoes', `watcher-source-${chave}.json`),
        vinculo: { thread: thread.id, fase: sessao.fase, promptSha256: sessao.promptSha256 } });
      // Relógio injetado vale como está; o real é lido pelo sensor depois do state.json.
      try { snapshot = lerSnapshotController(fonteControlador, opcoes.agoraMs === undefined ? {} : { agoraMs: now }); }
      catch (e) {
        // A varredura integral e excepcional: no fluxo saudável o cursor incremental
        // reconhece task_complete sem reler todo o rollout a cada polling.
        taskCompleteFixado ??= taskCompleteFixadoDaFonte(fonteControlador, now);
        if (!taskCompleteFixado) throw e;
      }
    }
    const file = path.join(pasta, 'cursor.json');
    const cursor = lerJson<Cursor>(file) ?? { schema: 'ork.session-cursor/v1', sessionId,
      despachoEm: sessao.despachadaEm, crescimentoEm: Date.parse(sessao.despachadaEm), heartbeatEm: 0, fontes: {} };
    if (cursor.schema !== 'ork.session-cursor/v1' || cursor.sessionId !== sessionId || cursor.despachoEm !== sessao.despachadaEm) throw new Error('cursor de outra sessão/despacho');
    // Cursor anterior media bytes, nao progresso: migracao conservadora desde o despacho.
    cursor.progressoEm ??= Date.parse(sessao.despachadaEm);
    // Transporte do controller não admite descoberta nem override de rollout.
    const fontes = { stream: registro?.logPath, rollout: fonteControlador ? fonteControlador.rollout
      : opcoes.rollout === undefined ? acharRollout(sessionId, 3, casaDoCodex(perfil)) : opcoes.rollout };
    let bytesLidos = 0, temMais = false, cresceu = false;
    for (const [nome, fonte] of Object.entries(fontes)) {
      if (!fonte || !fs.existsSync(fonte)) continue;
      let leitura;
      try { leitura = lerFonte(fonte, cursor.fontes[nome], opcoes.agoraMs === undefined ? undefined : now, sessionId, nome === 'rollout' ? fonteControlador ?? undefined : undefined); }
      catch (e) {
        if (nome !== 'rollout' || (e as Error).message !== 'log/rollout pertence a outra sessão') throw e;
        delete cursor.fontes[nome];
        if (!eventos.some(e => e.tipo === 'session_watcher_source_rejected' && e.sessionId === sessionId)) {
          registrar(dir, thread.id, 'session_watcher_source_rejected', { sessionId, despachoEm: sessao.despachadaEm,
            fase: sessao.fase, fonte: nome, motivo: 'identidade de sessão divergente' });
        }
        continue;
      }
      cursor.fontes[nome] = leitura.cursor; bytesLidos += leitura.bytes; temMais ||= leitura.temMais;
      if (leitura.cresceu) { cresceu = true; cursor.crescimentoEm = Math.max(cursor.crescimentoEm, leitura.quando);
        cursor.progressoEm = Math.max(cursor.progressoEm, leitura.quando); }
    }
    // Commit MCP é produção do núcleo, mesmo quando app-server não avança o rollout.
    // Só renova inatividade com ambos os processos vivos, dentro deste despacho e
    // sem terminal/erro nativo. Não substitui terminal, close ou prova de conclusão.
    let progressoMcpEventId: unknown;
    if (snapshot?.estadoController === 'vivo' && snapshot.estadoRuntime === 'vivo' &&
        ['working', 'running'].includes(snapshot.estado) && !snapshot.fechamento &&
        !snapshot.terminalNativo && !snapshot.erro && !snapshot.limitacao) {
      for (const e of eventosDoIntervalo(eventos, sessao)) {
        const quando = Date.parse(e.ts);
        if (e.tipo !== 'mcp_git_committed' || e.thread !== thread.id || e.origem !== 'mcp.git' ||
            e.estadoAuditado !== true || typeof e.commit !== 'string' || !/^[a-f0-9]{40}$/.test(e.commit) ||
            (e.sessionId !== undefined && e.sessionId !== sessionId) ||
            (e.despachoEm !== undefined && e.despachoEm !== sessao.despachadaEm) ||
            quando > now || quando <= cursor.progressoEm) continue;
        cresceu = true;
        cursor.crescimentoEm = Math.max(cursor.crescimentoEm, quando);
        cursor.progressoEm = quando;
        progressoMcpEventId = e.eventId;
      }
    }
    // Erro de metadados posterior não obriga a reler o mesmo backlog no restart.
    gravarAtomico(file, cursor);
    const processo = registro?.processoPath ? lerJson<ProcessoCodex>(registro.processoPath) : null;
    const recibo = registro?.reciboPath ? lerJson<ReciboCodex>(registro.reciboPath) : null;
    if (recibo && (!processo || recibo.schema !== 'ork.codex-process/v1' || recibo.iniciadoEm !== processo.iniciadoEm ||
        JSON.stringify(recibo.filho) !== JSON.stringify(processo.filho) ||
        !Number.isFinite(Date.parse(recibo.terminadoEm)) || Date.parse(recibo.terminadoEm) > now ||
        !Number.isFinite(recibo.duracaoMs) || recibo.duracaoMs < 0 ||
        (recibo.exitCode !== null && (!Number.isInteger(recibo.exitCode) || recibo.exitCode < 0)) ||
        (recibo.signal !== null && typeof recibo.signal !== 'string'))) throw new Error('recibo de processo inválido');
    // Fechamento normalizado: recibo do supervisor OU close real do controller, nunca ambos.
    const fechamento = snapshot?.fechamento
      ? { exitCode: snapshot.fechamento.exitCode, signal: snapshot.fechamento.signal,
          duracaoMs: snapshot.fechamento.duracaoMs, erro: null as string | null, fonte: 'controller.close' }
      : recibo ? { exitCode: recibo.exitCode, signal: recibo.signal, duracaoMs: recibo.duracaoMs,
          erro: recibo.erro, fonte: 'supervisor.close' } : null;
    const supervisionado = !!registro?.processoPath || !!snapshot;
    // Espera nativa autenticada e viva não é silêncio: não conta prazo nem termina o turno.
    const esperaHumana = snapshot?.esperaHumana ?? false;
    const estado = fechamento ? 'ausente' : snapshot ? snapshot.estadoRuntime : estadoProcesso(processo?.filho ?? null);
    const terminais = Object.entries(cursor.fontes).filter(([, f]) => f.terminal)
      .map(([nome, f]) => ({ nome, terminal: f.terminal! }));
    const ordem = { gate_blocked: 0, 'human.pending': 1, fase_concluida: 2 };
    terminais.sort((a, b) => {
      const x = a.terminal, y = b.terminal;
      // Observação de leitura não é timestamp do evento. Contagem só desempata
      // fontes sem timestamps comparáveis; severidade vale no mesmo turno.
      const tempo = x.timestampFonte === 'evento' && y.timestampFonte === 'evento'
        ? Date.parse(y.timestamp) - Date.parse(x.timestamp) : 0;
      return tempo || (y.numeroTurno ?? 0) - (x.numeroTurno ?? 0) ||
        ordem[x.classificacao] - ordem[y.classificacao] || a.nome.localeCompare(b.nome);
    });
    const taskCompleteDoCursor = fonteControlador ? terminais.find(({ nome, terminal: atual }) =>
      nome === 'rollout' && atual.fonte === 'rollout.task_complete')?.terminal : undefined;
    let terminal: TerminalCodex | undefined = taskCompleteFixado?.terminal ?? taskCompleteDoCursor ?? terminais[0]?.terminal;
    const taskCompleteAutenticado = terminal !== undefined &&
      (terminal === taskCompleteFixado?.terminal || terminal === taskCompleteDoCursor);
    const fontesAtuais = Object.values(cursor.fontes);
    const aberto = fontesAtuais.some(f => {
      if (!f.parser.turnoAberto) return false;
      if (!terminal) return true;
      if (f.parser.turnoIniciadoEm && terminal.timestampFonte === 'evento') {
        return Date.parse(f.parser.turnoIniciadoEm) > Date.parse(terminal.timestamp);
      }
      // Um terminal confirmado cobre a fonte atrasada ainda aberta no mesmo turno.
      return f.parser.turnos > (terminal.numeroTurno ?? 0);
    });
    const parcial = fontesAtuais.some(f => f.parcial);
    const backlog = fontesAtuais.some(f => f.tamanho > f.offset && !f.parcial);
    // Suspensao medida entre observacoes autenticadas; persiste no cursor para restart.
    if (esperaHumana) cursor.esperaDesde ??= now;
    else if (cursor.esperaDesde !== undefined) {
      cursor.progressoEm += Math.max(0, now - Math.max(cursor.esperaDesde, cursor.progressoEm));
      delete cursor.esperaDesde;
    }
    const estavel = !esperaHumana && now - cursor.progressoEm >= LIMITE_MORTE_MS;
    const semCloseNoLimite = supervisionado && !fechamento && estavel;
    const invalido = fontesAtuais.some(f => f.parser.invalido);
    // Conclusão nativa é medida em todo terminal, independente da política de retry:
    // bloqueio sem retry preserva o motivo, mas não prova que o turno do runtime terminou.
    const provaNativa = taskCompleteAutenticado ? null : snapshot && terminal
      ? semProvaNativa(snapshot, terminal, terminais[0]?.nome, fechamento, sessionId, cwdDespacho as string)
      : 'terminal nativo do controller ausente';
    // Parecer negativo também exige conclusão nativa inteira: texto claims.failed de
    // turno interrompido não pode virar rejeição autenticada de um objetivo.
    const semProva = !taskCompleteAutenticado && snapshot && terminal && terminal.classificacao !== 'human.pending' && !bloqueioPreservado(terminal)
      ? provaNativa : null;
    const descorrelacionado = !!semProva;
    const observacaoInvalida = !taskCompleteAutenticado && (invalido || aberto || descorrelacionado);
    const incompleto = !taskCompleteAutenticado && (semCloseNoLimite && (!!terminal || estado !== 'ausente' || aberto || parcial || invalido) || !backlog && (((parcial || aberto || invalido || descorrelacionado || !terminal) && !!fechamento) ||
      (estavel && (parcial || (aberto && estado === 'ausente') ||
        (supervisionado && estado === 'desconhecido')))));
    const morte = estado === 'ausente' && estavel && !temMais;
    // Fechamento supervisionado precisa existir antes de associar o código de saída ao turno.
    const vivaSemTerminal = opcoes.preservarViva === true && !!snapshot && !terminal && !snapshot.terminalNativo && !fechamento &&
      (snapshot.estadoController === 'vivo' || snapshot.estadoRuntime === 'vivo');
    const podeTerminar = taskCompleteAutenticado || !esperaHumana && !vivaSemTerminal && (incompleto || (!temMais && !aberto &&
      ((terminal && (fechamento || !supervisionado)) || morte)));
    const conta = falhaDeContaDoTerminal(terminal, taskCompleteAutenticado || !invalido && !aberto, snapshot, now);
    gravarAtomico(file, cursor);
    return comLockDeSessao(dir, () => {
      const atuais = lerLedger(dir);
      if (paradaPedida(dir, atuais, sessionId, sessao.despachadaEm))
        return { ...base, bytesLidos, concluido: true, classificacao: 'parada_pedida' };
      if (cresceu && cursor.crescimentoEm > cursor.heartbeatEm) {
        const heartbeatId = `${resultadoId}:heartbeat:${cursor.crescimentoEm}`;
        if (!atuais.some(e => e.sensorEventId === heartbeatId)) registrar(dir, thread.id, 'runtime_heartbeat', {
          ts: new Date(cursor.crescimentoEm).toISOString(), fase: sessao.fase, sessionId, despachoEm: sessao.despachadaEm,
          sensorEventId: heartbeatId, fonte: progressoMcpEventId ? 'mcp_git_committed do despacho' : 'progresso reconhecido do stream/rollout',
          ...(progressoMcpEventId ? { mcpEventId: progressoMcpEventId } : {}), bytesLidos,
        });
        cursor.heartbeatEm = cursor.crescimentoEm; gravarAtomico(file, cursor);
      }
      if (!podeTerminar) return { ...base, bytesLidos };
      const pedido = pedidoDaConducao(atuais, sessionId, sessao.despachadaEm);
      const semTerminal = !terminal;
      const terminalObservado=terminal;
      // A resposta fica persistida antes da decisao que pode recuperar a falta de confirmacao nativa.
      const respostaFinal = terminalObservado?.respostaFinal
        ? gravarRespostaFinalDaSessao(carregado.raiz, thread.id, sessionId, terminalObservado.respostaFinal) : null;
      const trabalho=evidenciaDeTrabalhoDaSessao(atuais,sessao,{cwd:cwdDespacho??registro?.cwd??null,
        headNoDespacho:registro?.head??null});
      const recuperavel=confirmacaoRecuperavel(provaNativa,fechamento,snapshot);
      // Fato registrado para a autoridade de revisão: `null` só com terminal nativo correlacionado.
      const conclusaoNativa = incompleto || observacaoInvalida
        ? provaNativa ?? 'observação incompleta ou inválida' : provaNativa;
      if (incompleto || observacaoInvalida) terminal = { classificacao: 'gate_blocked', motivo: 'runtime.unavailable',
        timestamp: new Date(now).toISOString(), turnId: null, fonte: semProva ?? 'observação incompleta ou inválida',
        tokens: new ParserCodex().estado.tokens, duracaoMs: null };
      if (!terminal) terminal = { classificacao: 'gate_blocked', motivo: 'runtime.silencio',
        timestamp: new Date(now).toISOString(), turnId: null, fonte: 'processo ausente e arquivos estáveis',
        tokens: new ParserCodex().estado.tokens, duracaoMs: null };
      if (pedido && !taskCompleteAutenticado && (terminal.classificacao === 'fase_concluida' ||
          terminal.classificacao === 'gate_blocked' && ['runtime.unavailable', 'runtime.silencio'].includes(terminal.motivo ?? ''))) {
        terminal = { ...terminal, classificacao: 'gate_blocked', motivo: pedido.motivo,
          fonte: `mcp.request_conduction: ${pedido.detalhe}` };
      }
      if (!taskCompleteAutenticado && fechamento && (fechamento.exitCode !== 0 || fechamento.signal || fechamento.erro) &&
          terminal.classificacao !== 'human.pending' && !bloqueioPreservado(terminal)) {
        terminal = { ...terminal, classificacao: 'gate_blocked', motivo: 'runtime.unavailable' };
      }
      // I-33 (D12): o turno terminou pela CONTA (cota, credito ou login), dito pelo proprio runtime.
      // É bloqueio, nunca conclusão; o retry deriva checkpoint quando já houve produção.
      if (conta) terminal = { ...terminal, classificacao: 'gate_blocked', motivo: conta.falha.motivo, falhaDeConta: conta.falha,
        fonte: `${conta.fonte}: ${conta.falha.motivo} (${conta.falha.trecho})` };
      const saidaFalhou=!!fechamento && (fechamento.exitCode!==0 || !!fechamento.signal || !!fechamento.erro);
      const soFaltaConfirmacao=terminalObservado?.classificacao==='fase_concluida' && recuperavel && !pedido && !conta &&
        !invalido && !aberto && !parcial && estado!=='desconhecido' && !saidaFalhou;
      const guardada=aplicarGuardaDeTrabalhoCodex(soFaltaConfirmacao?terminalObservado:terminal,trabalho,{
        respostaFinalPersistida:respostaFinal!==null,
        confirmacaoAusente:terminalObservado?.classificacao==='fase_concluida'?provaNativa:null,
        confirmacaoRecuperavel:soFaltaConfirmacao || provaNativa===null});
      terminal=guardada.terminal;
      const taskCompleteBloqueado = taskCompleteAutenticado && terminal.classificacao !== 'fase_concluida';
      const dados = { fase: sessao.fase, sessionId, despachoEm: sessao.despachadaEm, sensorResultId: resultadoId,
        classificacao: terminal.classificacao, motivo: terminal.motivo, runtime: 'codex', fonte: terminal.fonte,
        fonteVencedora: pedido && !taskCompleteAutenticado ? null : taskCompleteAutenticado ? 'rollout'
          : guardada.recuperouConfirmacao ? terminais[0]?.nome ?? null
          : incompleto || invalido || aberto || descorrelacionado ? null : terminais[0]?.nome ?? null,
        turnId: terminal.turnId, numeroTurno: terminal.numeroTurno ?? null,
        tokens: terminal.tokens, exitCode: fechamento?.exitCode ?? null, exitCodeFonte: fechamento?.fonte ?? 'unavailable',
        signal: fechamento?.signal ?? null, duracaoMs: fechamento?.duracaoMs ?? terminal.duracaoMs,
        duracaoFonte: fechamento?.fonte ?? (terminal.duracaoMs === null ? 'unavailable' : terminal.fonte),
        ok: terminal.classificacao === 'fase_concluida' &&
          (taskCompleteAutenticado || fechamento?.exitCode === 0 || guardada.recuperouConfirmacao),
        conclusaoNativa: conclusaoNativa === null && !taskCompleteBloqueado,
        conclusaoNativaAusente: taskCompleteBloqueado
          ? 'task_complete encerrou o turno com resultado bloqueado' : conclusaoNativa,
        estado: terminal.classificacao === 'fase_concluida' ? 'concluida' : 'bloqueada',
        observadoEm: terminal.timestamp, gate: 'phase.dispatch', origem: 'sessions.watch',
        trabalhoDaSessao: trabalho, confirmacaoRecuperada: guardada.recuperouConfirmacao,
        morteLatenciaMs: morte ? now - cursor.progressoEm! : null, ...(perfil ? { perfil } : {}),
        ...(pedido ? { detalhe: pedido.detalhe, correcao: pedido.comando, comando: pedido.comando,
          pedidoConducao: { contrato: 'ork.pedido-conducao/v1', despacho: pedido.despacho, estado: 'aberto' } } : {}),
        ...(respostaFinal ? { respostaFinal: { arquivo: caminhoDoTrabalho(thread.id) + respostaFinal.arquivo,
          sha256: respostaFinal.sha256, bytes: respostaFinal.bytes, truncada: respostaFinal.truncada } } : {}),
        ...(conta ? { falhaDeConta: { motivo: conta.falha.motivo, resetEm: conta.falha.resetEm, fonte: conta.falha.fonte,
          trecho: conta.falha.trecho } } : {}) };
      const tipo = semTerminal && morte && !incompleto && !conta && !pedido ? 'sessao_morta' : terminal.classificacao;
      // I-33 (D12): o perfil sai do rodizio na primeira gravacao do resultado, onde a evidencia esta.
      if (conta && perfil && !atuais.some(e => e.tipo === 'phase_result' && e.sensorResultId === resultadoId)) {
        try {
          const marcado = marcarContaDaFalha(carregado, perfil, conta.falha, now);
          if (marcado?.esgotadoAte) contaParaReconciliar = { perfil, falha: conta.falha,
            esgotadoAte: marcado.esgotadoAte, erroEm: terminal.timestamp };
        }
        catch { /* store ocupado ou invalido: o retry marca de novo pelo gate tipado */ }
      }
      if (!atuais.some(e => e.tipo === tipo && e.sensorResultId === resultadoId)) registrar(dir, thread.id, tipo, dados);
      if (terminal.classificacao !== 'fase_concluida' && tipo !== 'gate_blocked' &&
          !atuais.some(e => e.tipo === 'gate_blocked' && e.sensorResultId === resultadoId)) registrar(dir, thread.id, 'gate_blocked', dados);
      if (!atuais.some(e => e.tipo === 'phase_result' && e.sensorResultId === resultadoId)) registrar(dir, thread.id, 'phase_result', dados);
      return { ...base, bytesLidos, concluido: true, classificacao: terminal.classificacao };
    });
    });
    const episodio = contaParaReconciliar as { perfil: NonNullable<ReturnType<typeof perfilDoRegistro>>;
      falha: SinalDeFalhaDeConta; esgotadoAte: string; erroEm: string } | null;
    if (episodio) reconciliarContaEsgotada({ raiz: carregado.raiz, agoraMs: now, ...episodio });
    if (observado?.classificacao === 'fase_concluida') executarPedidoAposObservacao(carregado, thread.id, opcoes);
    return observado ?? { ...base, ocupado: true };
  }
  catch (e) {
    // Thread apagada no meio da observação: encerra sem erro, sem recriar a pasta e sem resíduo.
    if (!threadPresente(dir)) return desfazer();
    throw e;
  }
}

/** Valida vínculo, variante e perfil sem exigir que o runtime já tenha publicado seus metadados. */
export function validarRegistroWatcher(raiz: string, sessionId: string, fonte?: RegistroSensor): {
  thread: ReturnType<typeof resolverSessao>['thread']; sessao: ReturnType<typeof exigirSessaoDespachada>;
  dir: string; eventos: ReturnType<typeof lerLedger>; registro: RegistroSensor;
} {
  const { thread, sessao: registrada } = resolverSessao(raiz, sessionId);
  const sessao = exigirSessaoDespachada(registrada, sessionId);
  const dir = dirThread(raiz, thread.id);
  const eventos = lerLedger(dir);
  const registro = fonte ?? eventos.filter(e => e.tipo === 'session_sensor_registered' &&
    e.sessionId === sessionId && e.despachoEm === sessao.despachadaEm).at(-1) as RegistroSensor | undefined;
  if (!registro) throw new Error('fonte de sensor ausente');
  conferirRegistro(dir, registro);
  // I-33 (D4): perfil invalido ou divergente do despacho reprova antes de observar pela conta errada.
  perfilDoRegistro([...eventos, ...(fonte ? [{ tipo: 'session_sensor_registered', sessionId,
    despachoEm: sessao.despachadaEm, ...fonte }] : [])], sessao);
  if (registro.nativo !== undefined && sessao.runtime !== 'claude-bg')
    throw new Error('fonte nativa claude-agents em sessão de outro runtime');
  if (registro.controlador && sessao.runtime !== 'codex')
    throw new Error('fonte do controller Codex em sessão de outro runtime');
  if (registro.grok !== undefined && sessao.runtime !== 'grok')
    throw new Error('fonte do grok em sessão de outro runtime');
  if (sessao.runtime === 'grok' && registro.grok === undefined)
    throw new Error('sessão grok sem a fonte do grok');
  return { thread, sessao, dir, eventos, registro };
}

/** Validação profunda feita pelo laço: prontidão eventual nunca impede o registro do vínculo. */
export function validarFonteWatcher(raiz: string, sessionId: string, fonte?: RegistroSensor): void {
  const { thread, sessao, dir, eventos, registro } = validarRegistroWatcher(raiz, sessionId, fonte);
  if (registro.nativo !== undefined) {
    validarFonteClaude(eventos, sessionId, registro as Parameters<typeof validarFonteClaude>[2]);
    return;
  }
  if (registro.grok !== undefined) {
    validarFonteGrok(eventos, sessionId, registro as Parameters<typeof validarFonteGrok>[2], dir);
    return;
  }
  if (registro.controlador) {
    const despacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessionId).at(-1);
    if (despacho?.controlador !== undefined && despacho.controlador !== registro.controlador)
      throw new Error('controlador registrado divergente do despacho');
    const cwd = (despacho?.cwd ?? registro.cwd) as string | undefined;
    if (!cwd) throw new Error('despacho do controller sem cwd registrado');
    const chave = createHash('sha256').update(sessionId + '|' + sessao.despachadaEm).digest('hex');
    const fixada = registrarFonteController(registro.controlador, { dirSessoes: path.join(dir, 'sessoes'),
      fixacao: path.join(dir, 'sessoes', `watcher-source-${chave}.json`),
      sessionId, cwd, despachoEm: sessao.despachadaEm,
      vinculo: { thread: thread.id, fase: sessao.fase, promptSha256: sessao.promptSha256 } });
    lerSnapshotController(fixada);
  }
}

/**
 * No despacho, fixa a fonte que já está pronta e recusa corrupção permanente antes de
 * registrar ou iniciar o watcher. A publicação ainda incompleta do controller é deixada
 * para o laço do watcher, que repete a mesma validação profunda com prazo e diagnóstico.
 */
export function prepararFonteWatcher(raiz: string, sessionId: string, fonte?: RegistroSensor): void {
  try { validarFonteWatcher(raiz, sessionId, fonte); }
  catch (e) {
    if (!diagnosticoWatcher(e).transitorio) throw e;
  }
}

type SinalDoApertoWatcher = 'pendente' | 'confirmado' | 'invalido';
interface OpcoesDoApertoWatcher {
  agora?: () => number;
  pausar?: (ms: number) => void | Promise<void>;
  estado?: (identidade: IdentidadeProcesso) => ReturnType<typeof estadoProcesso>;
  tetoMs?: number;
}
class ErroDoApertoWatcher extends Error {
  constructor(message: string, readonly encerrarOutro: boolean) { super(message); }
}
/** O sistema não informa a identidade deste processo: não há watcher a confirmar, e o aviso já está no ledger. */
export class ErroWatcherIndisponivel extends Error {
  constructor() {
    super('runtime.unavailable: watcher de sessão sem identidade de processo; rode `ork doctor`');
    this.name = 'ErroWatcherIndisponivel';
  }
}
const TETO_ABSOLUTO_APERTO_WATCHER_MS = 60000;
/** No macOS, cada consulta de estado é um processo `ps`: 250 ms entre elas dão no máximo 240 consultas no teto de 60 s. */
const INTERVALO_ESTADO_NO_DARWIN_MS = 250;
const ESPERA_DO_AVISO_MS = 5000;
const PAUSA_APERTO_WATCHER = new Int32Array(new SharedArrayBuffer(4));

function conferirTetoDoAperto(tetoMs: number): void {
  if (!Number.isFinite(tetoMs) || tetoMs <= 0) throw new Error('teto invalido para o aperto de mao do watcher');
}

/** `true` quando o outro processo saiu. A primeira consulta é imediata; no Linux, cada pausa tem a sua. */
function vigiaDeSaida(identidade: IdentidadeProcesso, estado: NonNullable<OpcoesDoApertoWatcher['estado']>,
    agora: () => number): () => boolean {
  let ultima: number | null = null;
  return () => {
    const instante = agora();
    if (process.platform === 'darwin' && ultima !== null && instante - ultima < INTERVALO_ESTADO_NO_DARWIN_MS) return false;
    ultima = instante;
    return estado(identidade) === 'ausente';
  };
}

/** Lado do dispatcher: lentidao nao encerra um watcher cuja identidade continua viva. */
export function esperarProntidaoWatcher(lerSinal: () => SinalDoApertoWatcher, identidade: IdentidadeProcesso,
    opcoes: OpcoesDoApertoWatcher = {}): void {
  const agora = opcoes.agora ?? Date.now;
  const saiu = vigiaDeSaida(identidade, opcoes.estado ?? estadoProcesso, agora);
  const pausar = opcoes.pausar ?? ((ms: number) => { Atomics.wait(PAUSA_APERTO_WATCHER, 0, 0, ms); });
  const tetoProntidaoMs = opcoes.tetoMs ?? TETO_ABSOLUTO_APERTO_WATCHER_MS;
  conferirTetoDoAperto(tetoProntidaoMs);
  const inicio = agora();
  for (;;) {
    if (agora() - inicio >= tetoProntidaoMs)
      throw new ErroDoApertoWatcher('watcher sem prontidao confirmada', true);
    const sinal = lerSinal();
    if (sinal === 'confirmado') return;
    if (sinal === 'invalido') throw new ErroDoApertoWatcher('watcher com prontidao invalida', true);
    if (saiu())
      throw new ErroDoApertoWatcher('watcher sem prontidao confirmada', false);
    const restante = tetoProntidaoMs - (agora() - inicio);
    pausar(Math.min(10, Math.max(1, restante)));
  }
}

/** Lado do watcher: o ack continua pendente somente enquanto o pai capturado na partida nao saiu. */
export async function esperarConfirmacaoDoPaiWatcher(lerSinal: () => SinalDoApertoWatcher,
    identidadePai: IdentidadeProcesso, opcoes: OpcoesDoApertoWatcher = {}): Promise<void> {
  const agora = opcoes.agora ?? Date.now;
  const saiu = vigiaDeSaida(identidadePai, opcoes.estado ?? estadoProcesso, agora);
  const pausar = opcoes.pausar ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const tetoConfirmacaoMs = opcoes.tetoMs ?? TETO_ABSOLUTO_APERTO_WATCHER_MS;
  conferirTetoDoAperto(tetoConfirmacaoMs);
  const inicio = agora();
  for (;;) {
    if (agora() - inicio >= tetoConfirmacaoMs)
      throw new ErroDoApertoWatcher('watcher sem confirmacao do pai', false);
    const sinal = lerSinal();
    if (sinal === 'confirmado') return;
    if (sinal === 'invalido' || saiu())
      throw new ErroDoApertoWatcher('watcher sem confirmacao do pai', false);
    const restante = tetoConfirmacaoMs - (agora() - inicio);
    await pausar(Math.min(10, Math.max(1, restante)));
  }
}

/** Um aviso por despacho, sem `session_watcher_error`: a falta de identidade é da máquina, não uma falha do watcher. */
function avisarWatcherIndisponivel(dir: string, threadId: string, sessao: ReturnType<typeof exigirSessaoDespachada>): void {
  comLockDeSessao(dir, () => {
    if (lerLedger(dir).some(e => e.tipo === 'session_watcher_unavailable' && e.sessionId === sessao.sessionId &&
        e.despachoEm === sessao.despachadaEm)) return;
    registrar(dir, threadId, 'session_watcher_unavailable', { fase: sessao.fase, sessionId: sessao.sessionId,
      despachoEm: sessao.despachadaEm, motivo: 'runtime.unavailable', causa: 'identidade-de-processo',
      origem: 'sessions.watch', detalhe: 'identidade do processo indisponível; o despacho segue sem o watcher',
      correcao: 'ork doctor' });
  }, Date.now() + ESPERA_DO_AVISO_MS);
}

export function iniciarWatcher(raiz: string, sessionId: string): number {
  const { thread, sessao: registrada } = resolverSessao(raiz, sessionId);
  const sessao = exigirSessaoDespachada(registrada, sessionId);
  const dir = dirThread(raiz, thread.id);
  // I-34: sessão claude-bg despachada antes do registro nativo ganha a fonte derivada do despacho.
  if (sessao.runtime === 'claude-bg') garantirFonteClaude(raiz, thread, sessao);
  validarRegistroWatcher(raiz, sessionId);
  const anterior = lerLedger(dir).filter(e => e.tipo === 'session_watcher_started' &&
    e.sessionId === sessionId && e.despachoEm === sessao.despachadaEm).at(-1);
  const identidadeAnterior = anterior?.identidade as IdentidadeProcesso | undefined;
  if (identidadeAnterior && anterior?.pid === identidadeAnterior.pid && estadoProcesso(identidadeAnterior) === 'vivo')
    return identidadeAnterior.pid;
  if (process.platform !== 'linux' && !identidadeProcesso(process.pid)) {
    avisarWatcherIndisponivel(dir, thread.id, sessao);
    throw new ErroWatcherIndisponivel();
  }
  const token = randomUUID();
  const readyPath = path.join(dir, `watcher-${sessionId}-${token}.ready.json`);
  const ackPath = readyPath + '.ack';
  const err = fs.openSync(path.join(dir, `watcher-${sessionId}.stderr`), 'a', 0o600);
  let child;
  try { child = spawn(process.execPath, [__filename, '--run', raiz, sessionId, readyPath, token, thread.id], {
    cwd: raiz, detached: true, stdio: ['ignore', 'ignore', err],
  }); } finally { fs.closeSync(err); }
  let erroRegistrado = false;
  const falha = () => {
    if (erroRegistrado) return;
    erroRegistrado = true;
    registrar(dir, thread.id, 'session_watcher_error', { sessionId, despachoEm: sessao.despachadaEm,
      fase: sessao.fase, motivo: 'runtime.unavailable', erro: 'falha ao confirmar prontidao do watcher',
      origem: 'sessions.watch' });
  };
  child.on('error', falha);
  child.unref();
  const identidade = child.pid ? identidadeProcesso(child.pid) : null;
  try {
    if (!identidade) throw new Error('watcher sem identidade de processo');
    esperarProntidaoWatcher(() => {
      if (!fs.existsSync(readyPath)) return 'pendente';
      let ready: { token: string; sessionId: string; despachoEm: string; identidade: IdentidadeProcesso } | null;
      try { ready = lerJson(readyPath); } catch { return 'invalido'; }
      return ready && ready.token === token && ready.sessionId === sessionId && ready.despachoEm === sessao.despachadaEm &&
        mesmaIdentidadeDeProcesso(ready.identidade, identidade) && estadoProcesso(identidade) === 'vivo'
        ? 'confirmado' : 'invalido';
    }, identidade);
    registrar(dir, thread.id, 'session_watcher_started', { fase: sessao.fase, sessionId,
      despachoEm: sessao.despachadaEm, pid: identidade.pid, identidade, readyPath, token });
    gravarAtomico(ackPath, { token });
    return identidade.pid;
  } catch (e) {
    falha();
    // Lentidao dentro do teto nao encerra o filho; so teto ou prontidao invalida autorizam o sinal.
    if (e instanceof ErroDoApertoWatcher && e.encerrarOutro && identidade && estadoProcesso(identidade) === 'vivo')
      child.kill('SIGTERM');
    throw e;
  }
}
async function acompanhar(): Promise<void> {
  const carregado = exigirManifesto(process.argv[3]), sessionId = process.argv[4];
  const threadId = process.argv[7] ?? resolverSessao(carregado.raiz, sessionId).thread.id;
  try {
    const readyPath = process.argv[5], token = process.argv[6];
    if (readyPath && token) {
      const identidadePai = identidadeProcesso(process.ppid);
      if (!identidadePai) throw new Error('watcher sem confirmacao do pai');
      validarRegistroWatcher(carregado.raiz, sessionId);
      const sessao = exigirSessaoDespachada(resolverSessao(carregado.raiz, sessionId, threadId).sessao, sessionId);
      const identidade = identidadeProcesso(process.pid);
      if (!identidade) throw new Error('watcher sem identidade propria');
      gravarAtomico(readyPath, { token, sessionId, despachoEm: sessao.despachadaEm, identidade });
      await esperarConfirmacaoDoPaiWatcher(() => {
        if (!threadPresente(dirThread(carregado.raiz, threadId))) return 'invalido';
        const ackPath = readyPath + '.ack';
        if (!fs.existsSync(ackPath)) return 'pendente';
        let ack: { token: string } | null;
        try { ack = lerJson(ackPath); } catch { return 'invalido'; }
        return ack?.token === token ? 'confirmado' : 'invalido';
      }, identidadePai);
    }
    await acompanharSessao(carregado, sessionId, { threadId });
  } catch (e) {
    tentarRegistrarErroWatcher(carregado.raiz, threadId, sessionId, e);
    throw e;
  }
}

/** Mesmo laço do processo destacado, com relógio, espera e leituras do runtime injetáveis para regressões. */
export async function acompanharSessao(carregado: ManifestoCarregado, sessionId: string, opcoes: {
  threadId: string; agora?: () => number; esperar?: (ms: number) => Promise<void>;
} & Pick<OpcoesObservacao, 'consultaClaude' | 'telaClaude'>): Promise<void> {
  const dir = dirThread(carregado.raiz, opcoes.threadId);
  const esperar = opcoes.esperar ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const agora = opcoes.agora ?? Date.now;
  let falhas = 0, tentativas = 0, esperas = 0, ultimaObservacao = agora(), ultimoErro: unknown;
  for (;;) {
    // Projeto ou thread apagados encerram o laço em silêncio: nada a observar nem a recriar.
    if (!threadPresente(dir)) return;
    let atual: ReturnType<typeof lerThread> | undefined;
    try {
      atual = lerThread(carregado.raiz, opcoes.threadId);
      if (atual.status !== 'aberta') return;
      const leituras = { agoraMs: opcoes.agora?.(), consultaClaude: opcoes.consultaClaude, telaClaude: opcoes.telaClaude };
      if (atual.sessoes.at(-1)?.sessionId !== sessionId) {
        // RM-131 (R13): outra sessão foi despachada. O fim já provado desta é gravado uma vez, e o observador sai.
        encerrarFaseProvada(carregado.raiz, opcoes.threadId, sessionId, leituras);
        return;
      }
      // O laço agrega sua série de erros; a API de observação avulsa diagnostica separadamente.
      const r = observarSemDiagnostico(carregado, sessionId, { threadId: opcoes.threadId, ...leituras });
      if (r.ocupado) throw new Error('ingestão ocupada; tente novamente');
      if (!r.ocupado) {
        if (falhas) tentarRegistrarErroWatcher(carregado.raiz, opcoes.threadId, sessionId, ultimoErro,
          { falhasConsecutivas: falhas, etapa: 'final', encerramento: 'recuperado' });
        falhas = 0; tentativas = 0; esperas = 0;
        ultimaObservacao = agora();
      }
      if (r.concluido || r.encerrado) return;
    } catch (e) {
      if (!threadPresente(dir)) return;
      esperas++;
      const dados = diagnosticoWatcher(e), ocupado = dados.categoria === 'observacao.ocupada';
      const expirou = agora() - ultimaObservacao >= LIMITE_MORTE_MS;
      // Contenção não é erro. Estado dividido exige nova auditoria; ambos consomem
      // só tempo, sem antecipar os 600 s pelo teto das outras falhas.
      if (!ocupado || expirou) {
        if (ocupado) e = new Error('prazo de observação esgotado');
        falhas++;
        if (!ocupado && dados.categoria !== 'estado.dividido') tentativas++;
        ultimoErro = e;
        const encerramento = ocupado ? 'prazo' : !dados.transitorio ? 'permanente'
          : expirou ? 'prazo' : tentativas >= MAX_FALHAS_WATCH ? 'tentativas' : undefined;
        if (falhas === 1 || encerramento) tentarRegistrarErroWatcher(carregado.raiz, opcoes.threadId, sessionId, e,
          { falhasConsecutivas: falhas, etapa: encerramento ? 'final' : 'inicial', ...(encerramento ? { encerramento } : {}) });
        if (encerramento) throw e;
      }
    }
    await esperar(esperas ? Math.min(MAX_ESPERA_ERRO_WATCH_MS, INTERVALO_WATCH_MS * 2 ** Math.min(esperas - 1, 5),
      Math.max(1, LIMITE_MORTE_MS - (agora() - ultimaObservacao)))
      : atual?.sessoes.at(-1)?.runtime === 'claude-bg' ? INTERVALO_WATCH_CLAUDE_MS : INTERVALO_WATCH_MS);
  }
}
if (require.main === module && process.argv[2] === '--run') acompanhar().catch(e => {
  // O dispatcher fornece o vínculo antes do spawn: até falha ao carregar o manifesto
  // precisa de diagnóstico. Sem ledger acessível, o stderr não promete um recibo inexistente.
  let registroIndisponivel = !process.argv[7];
  if (process.argv[7]) {
    try { registroIndisponivel = !registrarErroWatcher(process.argv[3], process.argv[7], process.argv[4], e); }
    catch { registroIndisponivel = true; }
  }
  process.stderr.write(registroIndisponivel
    ? 'ork watcher: observação interrompida; não foi possível registrar session_watcher_error.\n'
    : 'ork watcher: observação interrompida; confira session_watcher_error e estado canônico.\n');
  process.exitCode = 1;
});
