/**
 * Politica de OCUPACAO DE VAGA por estado real (correcao do escalonador, 09/2026).
 *
 * O incidente que este arquivo corrige: o escalonador contava "em andamento" pela
 * EXISTENCIA da thread aberta, e nao por haver um agente executando de fato. Threads
 * orfas presas ha dias em gates nao-finalizaveis seguravam as vagas de
 * `concurrency.max_parallel_threads` para sempre (em producao: em_andamento=0 e 15
 * threads em `concurrency.limite`, porque 3 orfas ocupavam as 3 vagas sem rodar nada).
 *
 * A regra que mora aqui, e SO aqui (domicilio unico, consumido por `board.ts` e
 * `orquestracao.ts`): uma thread tem PROCURA ATIVA quando a sessao do seu ultimo
 * despacho esta `working` no runtime, ou quando houve atividade recente no ledger de
 * uma thread ja despachada (fase em execucao entre eventos). Pausa humana aberta,
 * impedimento nao-transitorio aberto e stale (sem rodar ha mais que
 * `concurrency.stale_after_min`) NAO ocupam vaga: a vaga volta para quem esta pronto.
 *
 * Tudo e DERIVADO de `thread.json`, `ledger.jsonl` e da lista de sessoes do runtime:
 * avaliar ocupacao nao grava nada, e por isso e deterministico e seguro de rodar em
 * laco. O registro verificavel da devolucao de vaga e o `ork board reap`, que grava
 * `slot_released` no ledger da thread devolvida.
 */

import { ehEnsaio, TIPOS_DE_EVENTO } from './ledger';
import { ehEsperaDoDono, ehImpedimentoDoDono } from './impedimento';
import { BlocoDeLoop, estadoDeTrabalho, EventoLedger, Fase, MotivoGate, Thread } from './types';
import { ehRegistroDeAdocao } from './sessoes-adopt';

/** Estado que o `ork phase run` grava quando o bloco despachado pausa ao fim. */
export const PAUSA_PREVISTA = 'prevista ao fim do bloco';

/**
 * Eventos que destravam uma reprovacao de gate.
 *
 * `phase_dispatch` entra pela porta da frente: o `ork phase run` grava `gate_blocked`
 * ANTES de despachar e aborta o despacho, entao um `phase_dispatch` posterior so existe
 * se aquele bloqueio deixou de valer.
 */
export const EVENTOS_QUE_DESTRAVAM: readonly string[] = [
  TIPOS_DE_EVENTO.gateLiberado,
  TIPOS_DE_EVENTO.faseDespachada,
  TIPOS_DE_EVENTO.leaseAdquirido,
  TIPOS_DE_EVENTO.rateLimitRetomado,
  TIPOS_DE_EVENTO.shipConcluido,
  TIPOS_DE_EVENTO.masterConcluido,
];

/** O evento e uma autorizacao humana ja registrada (resposta ao `ork gate request`)? */
export function ehAprovacaoHumana(e: EventoLedger): boolean {
  return e.tipo === TIPOS_DE_EVENTO.pausaHumana && e.estado === 'aprovado';
}

/**
 * RM-120 (D9): a aprovacao humana que fecha a pausa PROGRAMADA de um bloco. Ela casa a fase final do
 * bloco e o `sobre` igual ao `pausaSobre` dele; a aprovacao de escalacao (`sobre` com `escalacao:`)
 * nunca fecha pausa programada, nem quando a escalacao cai na mesma fase. So a forma: quem autoriza
 * (o portao do despacho) confere tambem a prova do recibo por `aprovacaoHumanaProvada`.
 */
export function ehAprovacaoDaPausa(e: EventoLedger, bloco: Pick<BlocoDeLoop, 'fases' | 'pausa' | 'pausaSobre'>): boolean {
  return ehAprovacaoHumana(e) && bloco.pausa && e.fase === bloco.fases[bloco.fases.length - 1] &&
    typeof e.sobre === 'string' && !e.sobre.startsWith('escalacao:') && e.sobre === bloco.pausaSobre;
}

/** O evento e a pausa PREVISTA gravada no despacho do ultimo bloco? */
export function ehPausaPrevista(e: EventoLedger): boolean {
  return e.tipo === TIPOS_DE_EVENTO.pausaHumana && e.estado === PAUSA_PREVISTA;
}

/** Auto depende do bloco; demais modos conservam o fallback durável após avanço de fase. */
export function faseTemPausaPrevista(thread: Thread): boolean {
  return thread.modo !== 'auto' || thread.blocos.some(b => b.pausa && b.fases.includes(thread.faseAtual));
}

/** Como o `ork` classifica a thread para fins de vaga do escalonador. */
export type ClasseDeOcupacao =
  /** Sessao working ou fase em execucao: e isto que ocupa vaga. */
  | 'ativa'
  /** Pausa humana aberta (gate previsto, escalada ou sessao bloqueada em HITL). */
  | 'pausa-humana'
  /** Gate tipado reprovado sem evento que destrave (claims.failed, verify.failed...). */
  | 'impedida'
  /** Despachada, sem atividade ha mais que o stale timeout e sessao nao-working. */
  | 'stale'
  /** Pronta para rodar: nunca travou; recebe vaga por FIFO quando houver. */
  | 'ociosa';

export interface OpcoesDeOcupacao {
  /** Instante da avaliacao (os testes fixam; o CLI usa o relogio). */
  agora: string;
  /** Mapa sessionId -> state do runtime; null quando o runtime nao foi consultado. */
  estados: Map<string, string> | null;
  /** `concurrency.stale_after_min` do manifesto. */
  staleMin: number;
}

export interface OcupacaoDaThread {
  classe: ClasseDeOcupacao;
  /** A thread conta contra `concurrency.max_parallel_threads` agora? */
  ocupaVaga: boolean;
  /** Motivo tipado quando a thread nao ocupa nem esta pronta; null nas demais. */
  motivo: MotivoGate | 'vaga.stale' | null;
  detalhe: string;
  /** Evidencia verificavel: evento do ledger ou estado de sessao do runtime. */
  evidencia: string;
  /** Na pausa humana por escalada, a correcao gravada no gate; ausente nas demais. */
  correcao?: string;
  /** Sessao do ultimo despacho, quando existe. */
  sessionId: string | null;
  /** State bruto da sessao no runtime; null quando nao consultado ou sem sessao. */
  sessaoEstado: string | null;
}

/** sessionId do ultimo despacho: o ledger primeiro, o `thread.json` como reserva. */
function ultimaSessao(thread: Thread, eventos: EventoLedger[]): string | null {
  for (let i = eventos.length - 1; i >= 0; i--) {
    const s = eventos[i].sessionId;
    if (typeof s === 'string' && s !== '') return s;
  }
  const registrada = thread.sessoes[thread.sessoes.length - 1];
  return registrada && registrada.sessionId ? registrada.sessionId : null;
}

/**
 * Carimbo do ultimo sinal de vida: o evento mais novo do ledger que seja TRABALHO da
 * thread. `slot_released` fica de fora: e contabilidade do escalonador, e se contasse
 * como atividade a thread stale rejuvenesceria no exato momento em que e expulsa. O
 * `slot_refused` (RM-037) tambem: despacho recusado por vaga nao e trabalho.
 */
function ultimaAtividadeEm(eventos: EventoLedger[]): string | null {
  for (let i = eventos.length - 1; i >= 0; i--) {
    const t = eventos[i].tipo;
    if (t !== TIPOS_DE_EVENTO.vagaLiberada && t !== TIPOS_DE_EVENTO.vagaRecusada) return eventos[i].ts;
  }
  return null;
}

/**
 * RM-037 (rm037defeito, defeito 3; achado N1 da rodada 2 do CHECK): a sessao com conducao VIVA que mesmo
 * assim nao ocupa vaga do despacho. Sao tres: a parada (sem trabalho no ledger ha mais que `staleMin`,
 * o mesmo teto do escalonador) e a que escalou para o humano depois de comecar (`gate_blocked`
 * `human.pending` sem destravamento, ou sessao bloqueada no runtime), e a que o pulse declarou em silencio
 * (`runtime.silencio`). A pausa PREVISTA ao fim do bloco nao entra: ela e gravada no proprio
 * despacho e a sessao roda ate o fim do bloco. O impedimento de verify tambem nao: a sessao corrige e
 * verifica de novo. RM-058 N2 (D8): a quarta e a sessao com o turno encerrado pelo ledger (`turno-encerrado`), passada
 * a carencia.
 * Somente leitura.
 */
export function sessaoLivreDaVaga(doLedger: EventoLedger[], desde: string, agora: string, staleMin: number,
  /** A-3 do CHECK 4: o bloqueio no runtime e por sessao; o de outra sessao (a sucedida) nao libera esta. */
  sessionId?: string):
  'stale' | 'human.pending' | 'runtime.silencio' | 'turno-encerrado' | null {
  // Fatia 2 do ensaio da 0.5.0 (P2): evento de `--dry-run` nao e atividade nem parada.
  const eventos = doLedger.filter((e) => !ehEnsaio(e));
  const ultima = ultimaAtividadeEm(eventos);
  if (ultima !== null && minutos(ultima, agora) >= staleMin) return 'stale';
  const inicio = Date.parse(desde);
  const depois = eventos.filter((e) => Date.parse(e.ts) >= inicio);
  // A-2 e S-7 do CHECK 3: o silencio que o pulse declarou (`runtime.silencio`) e a sessao bloqueada no runtime
  // esperando o dono tambem nao executam; os dois saem da conta ate o evento que os resolve.
  for (let i = depois.length - 1; i >= 0; i--) {
    const e = depois[i];
    if (e.tipo !== TIPOS_DE_EVENTO.gateBloqueado || (e.motivo !== 'human.pending' && e.motivo !== 'runtime.silencio')) continue;
    const resolvida = depois.slice(i + 1).some((p) => EVENTOS_QUE_DESTRAVAM.includes(p.tipo) || ehAprovacaoHumana(p));
    if (!resolvida) return e.motivo as 'human.pending' | 'runtime.silencio';
  }
  const bloqueio = depois.filter((e) => (e.tipo === 'sessao_bloqueada' || e.tipo === 'sessao_destravada') &&
    (!sessionId || e.sessionId === sessionId)).at(-1);
  if (bloqueio?.tipo === 'sessao_bloqueada') return 'human.pending';
  if (sessionId && turnoEncerrado(eventos, sessionId, desde, agora)) return 'turno-encerrado';
  return null;
}

/**
 * RM-058 N2 (A8 do CHECK da ork-rm058n2): a carencia do turno encerrado. O Stop do Claude Code dispara a cada fim de
 * turno, e a sessao que espera uma tarefa em segundo plano volta sozinha quando ela acaba; nesse intervalo a vaga
 * continua dela. Sem atividade da sessao por toda a carencia, o turno acabou de vez e a vaga sai.
 */
export const CARENCIA_DO_TURNO_ENCERRADO_MIN = 15;

/**
 * RM-058 N2 (D8 da ork-rm058n2): a sessao cujo turno o ledger prova encerrado (o Stop correlacionado e nenhuma
 * atividade dela depois, ha pelo menos `CARENCIA_DO_TURNO_ENCERRADO_MIN`) nao trabalha mais, mesmo com o lease de pe:
 * e a mesma leitura do pulse (P7). Em 12/10/2026 o `runtime_stop` sem `phase_result` (sessao parada com `claude stop`
 * antes do resultado) prendia a vaga ate a thread fechar. A sessao que volta a trabalhar tem atividade depois do Stop
 * e volta a ocupar.
 */
function turnoEncerrado(eventos: EventoLedger[], sessionId: string, desde: string, agora: string): boolean {
  const despacho = [...eventos].reverse().find((e) => e.tipo === TIPOS_DE_EVENTO.faseDespachada && e.sessionId === sessionId);
  if (!despacho) return false;
  // Carregado na hora: `parado-no-condutor` importa este modulo, e o import no topo fecharia um ciclo de modulos.
  const { fimDoTurno } = require('./parado-no-condutor') as typeof import('./parado-no-condutor');
  const fim = fimDoTurno(eventos, despacho);
  return !!fim && fim.tipo !== 'outro' && fim.sessionId === sessionId && Date.parse(fim.em) >= Date.parse(desde) &&
    minutos(fim.em, agora) >= CARENCIA_DO_TURNO_ENCERRADO_MIN;
}

/** A thread tem pausa humana ABERTA? Mesmas tres fontes do monitor, resumidas. */
function pausaHumanaAberta(
  thread: Thread,
  eventos: EventoLedger[]
): { desdeEm: string; evidencia: string; correcao?: string } | null {
  if (thread.status === 'pausada' && faseTemPausaPrevista(thread)) {
    return { desdeEm: thread.atualizadaEm, evidencia: 'thread.json (status: pausada)' };
  }
  const indiceDaFase = (fase: unknown): number =>
    typeof fase === 'string' ? thread.fases.indexOf(fase as Fase) : -1;
  for (let i = 0; i < eventos.length; i++) {
    const e = eventos[i];
    const prevista = ehPausaPrevista(e);
    // RM-055: o impedimento do despacho que so o dono resolve tambem e pausa humana: nao ocupa vaga.
    const escalada = ehEsperaDoDono(e, TIPOS_DE_EVENTO.gateBloqueado);
    if (!prevista && !escalada) continue;
    // RM-120 (D9): na pausa prevista, so a aprovacao correlacionada ao bloco (fase final e `pausaSobre`) ou o
    // MASTER concluido resolvem. O `phase_dispatch` posterior deixou de valer como autorizacao: o portao do
    // despacho recusa o bloco seguinte sem a aprovacao, e o despacho que exista sem ela nao fecha a pausa.
    const bloco = prevista && indiceDaFase(e.fase) >= 0 ? thread.blocos.find((b) => b.fases.includes(e.fase as Fase)) : undefined;
    // Como na fonte 1 do monitor: a previsao antiga nao cria pausa que o modo corrente nao tem.
    if (bloco && (!bloco.pausa || bloco.fases[bloco.fases.length - 1] !== e.fase)) continue;
    const resolvida = eventos.slice(i + 1).some((p) => {
      if (p.tipo === TIPOS_DE_EVENTO.masterConcluido) return true;
      if (prevista) return bloco ? ehAprovacaoDaPausa(p, bloco) : ehAprovacaoHumana(p);
      return ehAprovacaoHumana(p) || EVENTOS_QUE_DESTRAVAM.includes(p.tipo);
    });
    if (resolvida) continue;
    // Ensaio de 03/10/2026 (RM-049): a escalada traz a correcao gravada no gate (no impedimento do dono,
    // o comando dele e o `ork retry run`); o board a mostra, em vez de um `ork gate request` que o
    // modo sem pausa prevista recusa.
    const correcao = escalada && typeof e.correcao === 'string' && e.correcao !== '' ? e.correcao : undefined;
    return {
      desdeEm: e.ts,
      evidencia: prevista
        ? `ledger ${TIPOS_DE_EVENTO.pausaHumana} (${PAUSA_PREVISTA}) em ${e.ts}`
        : `ledger ${TIPOS_DE_EVENTO.gateBloqueado} (${String(e.motivo)}) em ${e.ts}`,
      ...(correcao ? { correcao } : {}),
    };
  }
  return null;
}

/** Gate tipado reprovado sem destravamento: o impedimento nao-transitorio aberto. */
function impedimentoAberto(
  eventos: EventoLedger[]
): { motivo: MotivoGate; desdeEm: string; evidencia: string } | null {
  for (let i = eventos.length - 1; i >= 0; i--) {
    const e = eventos[i];
    if (e.tipo !== TIPOS_DE_EVENTO.gateBloqueado && e.tipo !== 'phase_wait') continue;
    if (typeof e.motivo !== 'string') continue;
    const motivo = e.motivo as MotivoGate;
    // `human.pending` ja e pausa humana; `claims.unverifiable` avisa mas nao bloqueia.
    if (motivo === 'human.pending' || motivo === 'claims.unverifiable' || ehImpedimentoDoDono(motivo)) continue;
    const resolvido = eventos
      .slice(i + 1)
      .some((p) => EVENTOS_QUE_DESTRAVAM.includes(p.tipo) || ehAprovacaoHumana(p));
    if (resolvido) continue;
    return {
      motivo,
      desdeEm: e.ts,
      evidencia: `ledger ${e.tipo} (${motivo}) em ${e.ts}`,
    };
  }
  return null;
}

/** Minutos inteiros entre dois carimbos ISO (nunca negativo). */
function minutos(desdeEm: string, ateEm: string): number {
  const inicio = Date.parse(desdeEm);
  const fim = Date.parse(ateEm);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim)) return 0;
  return Math.max(0, Math.floor((fim - inicio) / 60000));
}

/**
 * Avalia a PROCURA ATIVA de uma thread, na ordem que decide a vaga:
 *
 *   1. sessao `working` no runtime ocupa vaga, mesmo com pausa prevista no ledger --
 *      a pausa so chega quando a sessao terminar (licao do incidente de 05/09/2026);
 *   2. sessao `blocked` e pausa humana JA chegada (HITL no runtime): nao ocupa;
 *   3. pausa humana aberta nao ocupa: esperar humano nao e executar;
 *   4. impedimento nao-transitorio aberto nao ocupa;
 *   5. despachada e parada ha mais que `staleMin` vira `stale` e devolve a vaga;
 *   6. o resto esta `ociosa`: pronta (inclusive entre fases, com a sessao do bloco
 *      anterior terminada ou o runtime nao consultado), e entra por FIFO quando
 *      houver vaga -- e ai conta contra o limite, como sempre contou.
 */
export function avaliarOcupacao(
  thread: Thread,
  doLedger: EventoLedger[],
  opcoes: OpcoesDeOcupacao
): OcupacaoDaThread {
  // Fatia 2 do ensaio da 0.5.0 (P2): o ensaio do ship (`dryRun: true`) nao pausa a thread no board.
  const eventos = doLedger.filter((e) => !ehEnsaio(e));
  const sessionId = ultimaSessao(thread, eventos);
  const sessaoEstado =
    opcoes.estados === null || sessionId === null
      ? null
      : opcoes.estados.get(sessionId) ?? null;
  const base = { sessionId, sessaoEstado };

  if (thread.status === 'fechada') {
    return {
      ...base,
      classe: 'ociosa',
      ocupaVaga: false,
      motivo: null,
      detalhe: 'thread fechada nao disputa vaga',
      evidencia: 'thread.json (status: fechada)',
    };
  }

  const registro = ehRegistroDeAdocao(thread);
  // RM-063 (fatia 3, achado a): `busy` e `running` tambem sao a sessao trabalhando.
  if (!registro && (estadoDeTrabalho(sessaoEstado) || (sessaoEstado === '' && sessionId !== null))) {
    return {
      ...base,
      classe: 'ativa',
      ocupaVaga: true,
      motivo: null,
      detalhe: `sessao ${String(sessionId).slice(0, 8)} trabalhando no runtime`,
      evidencia: `claude agents --json (sessao ${String(sessionId).slice(0, 8)} state=working)`,
    };
  }

  if (sessaoEstado === 'blocked') {
    return {
      ...base,
      classe: 'pausa-humana',
      ocupaVaga: false,
      motivo: 'human.pending',
      detalhe:
        `sessao ${String(sessionId).slice(0, 8)} BLOQUEADA no runtime esperando acao humana: ` +
        'esperar humano nao ocupa vaga da maquina',
      evidencia: `claude agents --json (sessao ${String(sessionId).slice(0, 8)} state=blocked)`,
    };
  }

  const pausa = pausaHumanaAberta(thread, eventos);
  if (pausa) {
    return {
      ...base,
      classe: 'pausa-humana',
      ocupaVaga: false,
      motivo: 'human.pending',
      detalhe:
        `pausa humana aberta ha ${minutos(pausa.desdeEm, opcoes.agora)} min: ` +
        'esperar veredito humano nao ocupa vaga da maquina',
      evidencia: pausa.evidencia,
      ...(pausa.correcao ? { correcao: pausa.correcao } : {}),
    };
  }

  if (registro) return { ...base, classe: 'ociosa', ocupaVaga: false, motivo: null,
    detalhe: 'registro de adoção não disputa vaga de trabalho',
    evidencia: 'thread.json: origem de adoção, sem sessão despachada' };

  const impedimento = impedimentoAberto(eventos);
  if (impedimento) {
    return {
      ...base,
      classe: 'impedida',
      ocupaVaga: false,
      motivo: impedimento.motivo,
      detalhe:
        `gate ${impedimento.motivo} aberto ha ${minutos(impedimento.desdeEm, opcoes.agora)} min ` +
        'sem evento que destrave: impedimento nao-transitorio nao ocupa vaga',
      evidencia: impedimento.evidencia,
    };
  }

  const foiDespachada = sessionId !== null;
  const atividadeEm = ultimaAtividadeEm(eventos);
  if (foiDespachada && atividadeEm !== null) {
    const paradaHaMin = minutos(atividadeEm, opcoes.agora);
    if (paradaHaMin >= opcoes.staleMin) {
      return {
        ...base,
        classe: 'stale',
        ocupaVaga: false,
        motivo: 'vaga.stale',
        detalhe:
          `despachada e sem atividade ha ${paradaHaMin} min (limite ${opcoes.staleMin} min, ` +
          'concurrency.stale_after_min) com sessao nao-working: a vaga foi devolvida',
        evidencia:
          `ledger parado desde ${atividadeEm}` +
          (sessaoEstado !== null
            ? `; sessao ${String(sessionId).slice(0, 8)} state=${sessaoEstado}`
            : opcoes.estados !== null
              ? `; sessao ${String(sessionId).slice(0, 8)} fora da lista do runtime`
              : '; runtime nao consultado'),
      };
    }
    // Sessao nao-working (ou runtime nao consultado) com atividade recente: a thread
    // esta entre fases, pronta para o proximo despacho. Ela disputa vaga por FIFO,
    // nao por posse -- e continua contando contra o limite quando recebe a vaga.
  }

  return {
    ...base,
    classe: 'ociosa',
    ocupaVaga: false,
    motivo: null,
    detalhe: foiDespachada
      ? 'pronta para o proximo despacho: a sessao do bloco anterior terminou'
      : 'pronta para rodar: sem despacho ativo, sem pausa e sem impedimento',
    evidencia: !foiDespachada
      ? 'thread.json + ledger sem despacho em aberto'
      : opcoes.estados !== null
        ? `sessao ${String(sessionId).slice(0, 8)} nao-working na lista do runtime`
        : `sessao ${String(sessionId).slice(0, 8)} com runtime nao consultado`,
  };
}
