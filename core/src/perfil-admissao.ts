/**
 * RM-117 (D11, D12, D21): admissao de despacho num perfil de conta com limite de sessoes vivas.
 *
 * O limite e da CONTA, nao do projeto: tres projetos desta maquina que despacham pelo mesmo diretorio de perfil disputam
 * as mesmas vagas. Por isso o estado da admissao mora no registro privado compartilhado das contas
 * (`pastaDasContas()`, o mesmo de `contas.json`), em `admissao-perfis.json`, e toda leitura e gravacao acontece sob a
 * trava portatil desse arquivo (`comLockDoStore`, mkdir atomico com dono e quebra do dono morto). A chave e a da conta
 * (`chaveDaConta`): runtime mais o caminho real do diretorio do perfil.
 *
 * Ocupa vaga, sob a trava: cada sessao viva que a fonte da conta mostrou (`leiturasDosPerfis`) e cada reserva pendente
 * ou incerta. A reserva vinculada conta pela sessao dela: se a sessao aparece na fonte, conta uma vez; se a leitura
 * completa da fonte nao a mostra, a sessao morreu e a reserva sai na hora, sem esperar `concurrency.stale_after_min`
 * (GO-FIX 1, B1). Leitura incompleta nunca admite, e a reserva vinculada fica ate a leitura concluir ou o prazo vencer.
 *
 * A reserva nasce antes do adaptador. Sucesso vincula o `sessionId`; falha conclusiva antes da sessao libera; lancamento
 * incerto fica contado ate a reconciliacao. Sai da conta, sob a trava (D21): a reserva pendente cujo processo dono
 * morreu, a reserva ou entrada da fila de thread fechada, e o que passou de `concurrency.stale_after_min` sem renovar.
 *
 * Sem vaga, a thread entra uma vez na fila da conta. A ordem (D12) e unica: prioridade alta, normal e baixa, depois a
 * entrada mais antiga, depois o id da thread. Quem pede com espera mantem a entrada e a renova a cada tentativa; a
 * recusa imediata nao deixa entrada residual. Nenhum segredo nem caminho de perfil vai ao arquivo: so a chave da conta,
 * que ja e a do registro compartilhado.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  chaveDaConta, comLockDoStore, garantirPastaDasContas, gravarArquivoPrivado, pastaDasContas, PerfilDeDespacho, validarPasta,
} from './runtime-profiles';
import { pidVivo } from './sessoes-contas';
import { MOTIVO_LIMITE_DO_PERFIL, MotivoDeCapacidadeDoPerfil, PRIORIDADE_PADRAO, PrioridadeDaThread, prioridadeValida } from './types';

export const CONTRATO_ADMISSAO = 'ork.admissao-perfis/v1';
export const ARQUIVO_ADMISSAO = 'admissao-perfis.json';
const LIMITE_ADMISSAO_BYTES = 512 * 1024;

export type EstadoDaReserva = 'pendente' | 'vinculada' | 'incerta';

export interface ReservaDePerfil {
  id: string;
  chave: string;
  perfil: string;
  projeto: string;
  thread: string;
  fase: string;
  /** Processo que reservou: enquanto pendente, a reserva vive com ele. */
  pid: number;
  criadaEm: string;
  estado: EstadoDaReserva;
  sessionId: string | null;
  /** Instante do vinculo ou da marca de incerteza: a janela de `stale_after_min` conta daqui. */
  desde: string;
}

export interface EntradaNaFilaDoPerfil {
  chave: string;
  perfil: string;
  projeto: string;
  thread: string;
  prioridade: PrioridadeDaThread;
  /** Primeira entrada: a antiguidade da D12 nunca muda enquanto a espera vive. */
  entradaEm: string;
  /** Ultima renovacao de quem espera: sem renovar por `stale_after_min`, a entrada sai. */
  vistaEm: string;
  pid: number;
}

export interface EstadoDaAdmissao { contrato: typeof CONTRATO_ADMISSAO; reservas: ReservaDePerfil[]; fila: EntradaNaFilaDoPerfil[] }

const PESO_DA_PRIORIDADE: Readonly<Record<PrioridadeDaThread, number>> = { alta: 0, normal: 1, baixa: 2 };

/** D12: a ordem unica da fila de vaga do perfil. Prioridade ausente ou invalida vale normal. */
export function compararNaFilaDoPerfil(a: Pick<EntradaNaFilaDoPerfil, 'prioridade' | 'entradaEm' | 'thread' | 'projeto'>,
  b: Pick<EntradaNaFilaDoPerfil, 'prioridade' | 'entradaEm' | 'thread' | 'projeto'>): number {
  const peso = (p: unknown) => PESO_DA_PRIORIDADE[prioridadeValida(p) ? p : PRIORIDADE_PADRAO];
  return peso(a.prioridade) - peso(b.prioridade) || a.entradaEm.localeCompare(b.entradaEm) ||
    a.thread.localeCompare(b.thread) || a.projeto.localeCompare(b.projeto);
}

function estadoVazio(): EstadoDaAdmissao { return { contrato: CONTRATO_ADMISSAO, reservas: [], fila: [] }; }

const texto = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096;
const instante = (v: unknown): v is string => texto(v) && Number.isFinite(Date.parse(v));
const pidValido = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function validarReserva(v: unknown): ReservaDePerfil | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || !texto(o.id) || !texto(o.chave) || !texto(o.perfil) || !texto(o.projeto) ||
      !texto(o.thread) || !texto(o.fase) || !pidValido(o.pid) || !instante(o.criadaEm) || !instante(o.desde) ||
      !['pendente', 'vinculada', 'incerta'].includes(String(o.estado)) || !(o.sessionId === null || texto(o.sessionId))) return null;
  return { id: o.id, chave: o.chave, perfil: o.perfil, projeto: o.projeto, thread: o.thread, fase: o.fase, pid: o.pid,
    criadaEm: o.criadaEm, estado: o.estado as EstadoDaReserva, sessionId: o.sessionId as string | null, desde: o.desde };
}

function validarEntrada(v: unknown): EntradaNaFilaDoPerfil | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || !texto(o.chave) || !texto(o.perfil) || !texto(o.projeto) || !texto(o.thread) ||
      !prioridadeValida(o.prioridade) || !instante(o.entradaEm) || !instante(o.vistaEm) || !pidValido(o.pid)) return null;
  return { chave: o.chave, perfil: o.perfil, projeto: o.projeto, thread: o.thread, prioridade: o.prioridade,
    entradaEm: o.entradaEm, vistaEm: o.vistaEm, pid: o.pid };
}

/**
 * Le o estado da admissao. Ausente vale vazio. Registro ilegivel tambem vale vazio para leitura; a proxima gravacao sob
 * a trava o substitui por um registro valido (item malformado nunca vira vaga a mais: ele so deixa de existir).
 */
export function lerEstadoDaAdmissao(): EstadoDaAdmissao {
  const pasta = pastaDasContas();
  try {
    const pastaSt = validarPasta(pasta);
    const fd = fs.openSync(path.join(pasta, ARQUIVO_ADMISSAO), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd), atual = fs.lstatSync(pasta);
      if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 || st.size > LIMITE_ADMISSAO_BYTES ||
          atual.dev !== pastaSt.dev || atual.ino !== pastaSt.ino) return estadoVazio();
      const bruto = JSON.parse(fs.readFileSync(fd, 'utf8')) as Record<string, unknown>;
      if (bruto?.contrato !== CONTRATO_ADMISSAO || !Array.isArray(bruto.reservas) || !Array.isArray(bruto.fila)) return estadoVazio();
      return { contrato: CONTRATO_ADMISSAO,
        reservas: bruto.reservas.map(validarReserva).filter((r): r is ReservaDePerfil => r !== null),
        fila: bruto.fila.map(validarEntrada).filter((e): e is EntradaNaFilaDoPerfil => e !== null) };
    } finally { fs.closeSync(fd); }
  } catch {
    return estadoVazio();
  }
}

/** Leitura, mutacao e gravacao do estado sob a trava da admissao. */
function comEstado<T>(mutar: (estado: EstadoDaAdmissao) => T): T {
  const { pasta, st } = garantirPastaDasContas();
  return comLockDoStore(pasta, () => {
    const estado = lerEstadoDaAdmissao();
    const r = mutar(estado);
    gravarArquivoPrivado(pasta, st, ARQUIVO_ADMISSAO, JSON.stringify(estado, null, 2) + '\n');
    return r;
  }, ARQUIVO_ADMISSAO);
}

/** O que a reconciliacao consulta do mundo; os testes injetam relogio, vida de processo e estado de thread falsos. */
export interface ProvasDaReconciliacao {
  agoraMs: number;
  staleMin: number;
  pidVivo?: (pid: number) => boolean;
  /** A thread do projeto continua aberta? Sem prova (erro ao ler), vale aberta: a saida fica com o prazo. */
  threadAberta?: (projeto: string, thread: string) => boolean;
}

/** Thread fechada pelo `thread.json` do projeto; leitura que falha vale aberta. */
export function threadAbertaNoDisco(projeto: string, thread: string): boolean {
  try {
    const bruto = JSON.parse(fs.readFileSync(path.join(projeto, '.orkastery', 'threads', thread, 'thread.json'), 'utf8')) as
      { status?: unknown };
    return bruto.status !== 'fechada';
  } catch { return true; }
}

/**
 * D21: tira do estado a reserva e a entrada abandonadas. Pendente sai quando o processo dono morreu; vinculada e incerta
 * saem depois de `stale_after_min` desde o vinculo ou a marca (a sessao vinculada viva continua contando pela fonte da
 * conta); qualquer uma sai com a thread fechada. A entrada da fila sai com o processo que espera morto, sem renovar por
 * `stale_after_min`, ou com a thread fechada. Devolve quantos itens sairam.
 */
export function reconciliarAdmissao(estado: EstadoDaAdmissao, provas: ProvasDaReconciliacao): number {
  const vivo = provas.pidVivo ?? pidVivo;
  const aberta = provas.threadAberta ?? threadAbertaNoDisco;
  const janelaMs = Math.max(1, provas.staleMin) * 60_000;
  const antes = estado.reservas.length + estado.fila.length;
  estado.reservas = estado.reservas.filter((r) => {
    if (!aberta(r.projeto, r.thread)) return false;
    if (r.estado === 'pendente') return vivo(r.pid) && provas.agoraMs - Date.parse(r.criadaEm) <= janelaMs;
    return provas.agoraMs - Date.parse(r.desde) <= janelaMs;
  });
  estado.fila = estado.fila.filter((e) => vivo(e.pid) && aberta(e.projeto, e.thread) &&
    provas.agoraMs - Date.parse(e.vistaEm) <= janelaMs);
  return antes - (estado.reservas.length + estado.fila.length);
}

/**
 * Vagas ocupadas na conta diante de uma leitura COMPLETA da fonte: as sessoes vivas dela, mais as reservas que ainda nao
 * tem sessao (pendente e incerta). A reserva vinculada nao soma por si: a sessao dela ou esta em `vivas` (e ja contou uma
 * vez) ou morreu, e a vaga e livre (GO-FIX 1, B1).
 */
export function ocupacaoDaConta(estado: EstadoDaAdmissao, chave: string, vivas: readonly string[]): number {
  const daConta = estado.reservas.filter((r) => r.chave === chave);
  const sessoes = new Set<string>(vivas);
  const semSessao = daConta.filter((r) => r.estado !== 'vinculada' || !r.sessionId).length;
  return sessoes.size + semSessao;
}

export interface PedidoDeAdmissao {
  perfil: PerfilDeDespacho;
  /** Limite efetivo do perfil; `null` e sem limite, e nada muda. */
  limite: number | null;
  /** Raiz do projeto que despacha. */
  projeto: string;
  thread: string;
  fase: string;
  prioridade: PrioridadeDaThread;
  /** A leitura da fonte da conta (`leiturasDosPerfis`); `null` ou incompleta e inventario inconclusivo. */
  leitura: { vivas: readonly string[]; completa: boolean } | null;
  /** Com espera, a recusa mantem (ou cria) a entrada na fila; sem ela, nenhuma entrada fica. */
  esperar: boolean;
  staleMin: number;
  agoraMs?: number;
  pid?: number;
  pidVivo?: (pid: number) => boolean;
  threadAberta?: (projeto: string, thread: string) => boolean;
}

export type ResultadoDaAdmissao =
  | { admitido: true; reserva: ReservaDePerfil | null }
  | { admitido: false; motivo: MotivoDeCapacidadeDoPerfil; perfil: string; limite: number; ocupadas: number | null;
      inconclusivo: boolean; naFila: boolean; posicao: number | null; aFrente: number; detalhe: string };

/**
 * GO-FIX 1 (B1): diante de uma leitura completa da conta, a reserva vinculada cuja sessao a fonte nao mostra sai do
 * estado: a sessao morreu e a vaga volta na hora. Devolve quantas sairam.
 */
export function liberarVinculadasAusentes(estado: EstadoDaAdmissao, chave: string, vivas: readonly string[]): number {
  const mostradas = new Set<string>(vivas);
  const antes = estado.reservas.length;
  estado.reservas = estado.reservas.filter((r) => !(r.chave === chave && r.estado === 'vinculada' && r.sessionId !== null &&
    !mostradas.has(r.sessionId)));
  return antes - estado.reservas.length;
}

/**
 * D11, D12: a admissao atomica. Sem limite, admite sem tocar o estado (o comportamento de antes). Com limite, sob a
 * trava: reconcilia, conta a ocupacao e so admite quando ha vaga E nenhuma entrada mais bem colocada da fila desta conta
 * ficaria sem ela. Admitido, a reserva pendente nasce e a entrada da propria thread sai da fila.
 */
export function admitirNoPerfil(pedido: PedidoDeAdmissao): ResultadoDaAdmissao {
  if (pedido.limite === null) return { admitido: true, reserva: null };
  const limite = pedido.limite;
  const agoraMs = pedido.agoraMs ?? Date.now();
  const agoraIso = new Date(agoraMs).toISOString();
  const pid = pedido.pid ?? process.pid;
  const chave = chaveDaConta(pedido.perfil);
  return comEstado((estado) => {
    reconciliarAdmissao(estado, { agoraMs, staleMin: pedido.staleMin, pidVivo: pedido.pidVivo, threadAberta: pedido.threadAberta });
    const inconclusivo = !pedido.leitura || !pedido.leitura.completa;
    if (!inconclusivo) liberarVinculadasAusentes(estado, chave, pedido.leitura!.vivas);
    // Uma tentativa anterior da mesma thread, pendente no mesmo processo, e substituida por esta.
    estado.reservas = estado.reservas.filter((r) => !(r.chave === chave && r.projeto === pedido.projeto &&
      r.thread === pedido.thread && r.estado === 'pendente' && r.pid === pid));
    const mesma = (e: EntradaNaFilaDoPerfil) => e.chave === chave && e.projeto === pedido.projeto && e.thread === pedido.thread;
    const existente = estado.fila.find(mesma);
    const minha: EntradaNaFilaDoPerfil = { chave, perfil: pedido.perfil.id, projeto: pedido.projeto, thread: pedido.thread,
      prioridade: pedido.prioridade, entradaEm: existente?.entradaEm ?? agoraIso, vistaEm: agoraIso, pid };
    const aFrente = estado.fila.filter((e) => e.chave === chave && !mesma(e) && compararNaFilaDoPerfil(e, minha) < 0).length;
    const ocupadas = inconclusivo ? null : ocupacaoDaConta(estado, chave, pedido.leitura!.vivas);
    if (ocupadas !== null && ocupadas + aFrente < limite) {
      const reserva: ReservaDePerfil = { id: randomUUID(), chave, perfil: pedido.perfil.id, projeto: pedido.projeto,
        thread: pedido.thread, fase: pedido.fase, pid, criadaEm: agoraIso, estado: 'pendente', sessionId: null, desde: agoraIso };
      estado.reservas.push(reserva);
      estado.fila = estado.fila.filter((e) => !mesma(e));
      return { admitido: true, reserva };
    }
    estado.fila = estado.fila.filter((e) => !mesma(e));
    if (pedido.esperar) estado.fila.push(minha);
    const daConta = estado.fila.filter((e) => e.chave === chave).sort(compararNaFilaDoPerfil);
    const posicao = pedido.esperar ? daConta.findIndex(mesma) + 1 : null;
    const detalhe = inconclusivo
      ? `${MOTIVO_LIMITE_DO_PERFIL}: a fonte de sessoes do perfil ${pedido.perfil.id} nao concluiu; com limite ${limite}, inventario inconclusivo nunca vale vaga`
      : `${MOTIVO_LIMITE_DO_PERFIL}: o perfil ${pedido.perfil.id} tem ${ocupadas} de ${limite} vaga(s) ocupada(s)` +
        (aFrente > 0 ? ` e ${aFrente} thread(s) a frente na fila` : '');
    return { admitido: false, motivo: MOTIVO_LIMITE_DO_PERFIL, perfil: pedido.perfil.id, limite, ocupadas, inconclusivo,
      naFila: pedido.esperar, posicao, aFrente, detalhe };
  });
}

/** Sucesso do despacho: a reserva passa a apontar a sessao. A janela de `stale_after_min` recomeca aqui. */
export function vincularReserva(id: string, sessionId: string, agoraMs = Date.now()): void {
  comEstado((estado) => {
    const r = estado.reservas.find((x) => x.id === id);
    if (r) { r.estado = 'vinculada'; r.sessionId = sessionId; r.desde = new Date(agoraMs).toISOString(); }
  });
}

/** Falha conclusiva antes da sessao: a vaga volta na hora. */
export function liberarReserva(id: string): void {
  comEstado((estado) => { estado.reservas = estado.reservas.filter((x) => x.id !== id); });
}

/** Lancamento incerto: a reserva segue contando ate a fonte mostrar a sessao ou o prazo vencer. */
export function marcarReservaIncerta(id: string, agoraMs = Date.now()): void {
  comEstado((estado) => {
    const r = estado.reservas.find((x) => x.id === id);
    if (r && r.estado === 'pendente') { r.estado = 'incerta'; r.desde = new Date(agoraMs).toISOString(); }
  });
}

/** Quem desiste da espera sai da fila: nenhuma entrada residual depois do prazo. */
export function sairDaFilaDoPerfil(projeto: string, thread: string): void {
  if (!lerEstadoDaAdmissao().fila.some((e) => e.projeto === projeto && e.thread === thread)) return;
  comEstado((estado) => { estado.fila = estado.fila.filter((e) => !(e.projeto === projeto && e.thread === thread)); });
}

/** A fila de cada conta, na ordem da D12, para quem apresenta a espera (o board). Somente leitura. */
export function filasDosPerfis(estado: EstadoDaAdmissao = lerEstadoDaAdmissao()): Map<string, EntradaNaFilaDoPerfil[]> {
  const filas = new Map<string, EntradaNaFilaDoPerfil[]>();
  for (const e of estado.fila) filas.set(e.chave, [...(filas.get(e.chave) ?? []), e]);
  for (const lista of filas.values()) lista.sort(compararNaFilaDoPerfil);
  return filas;
}
