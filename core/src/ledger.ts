/**
 * Ledger de eventos JSONL por thread (`.orkastery/threads/<id>/ledger.jsonl`).
 *
 * O ledger e append-only: e a rastreabilidade da conducao. Toda decisao autonoma
 * (modo sem pausa) precisa estar aqui com quem decidiu, evidencia e razao.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventoLedger } from './types';
import { agora } from './util';
import { randomUUID } from 'node:crypto';
import { durableAppend } from './company-brain-journal';
import { ErroDoCatalogo } from './locale';
import { avisosDeArtefatoForaDoEstado, TIPO_AVISO_ARTEFATO_FORA_DO_ESTADO } from './phase-artifact-warning';

/**
 * RM-117 (D10): a alteracao de prioridade da thread. Fica fora de `TIPOS_DE_EVENTO` porque o catalogo exaustivo dos fatos
 * do item (`fluxo-do-item.ts`) classifica so os eventos do ciclo; a prioridade muda a vez na fila, nao o ciclo.
 */
export const TIPO_PRIORIDADE_ALTERADA = 'thread_priority_changed';

/** RM-117 (D10): grava a alteracao com o valor anterior, o novo, a origem e o instante. */
export function registrarPrioridadeAlterada(dirThread: string, threadId: string,
  dados: { de: string; para: string; origem: string; em: string }): EventoLedger {
  if (!dados.de || !dados.para || !dados.origem || !Number.isFinite(Date.parse(dados.em)))
    throw new Error('ledger.prioridade.incompleta: a alteracao de prioridade exige de, para, origem e instante');
  return registrar(dirThread, threadId, TIPO_PRIORIDADE_ALTERADA, { ...dados });
}

/** Tipos de evento do ledger. B0 abriu a lista; o B1 acrescenta os seus. */
export const TIPOS_DE_EVENTO = {
  // Bloco B0
  threadCriada: 'thread_created',
  worktreeCriada: 'worktree_created',
  faseDespachada: 'phase_dispatch',
  despachoVerificado: 'phase_dispatch_verified',
  despachoFalhou: 'phase_dispatch_failed',
  // RM-063 (F3): o prompt foi ao disco e ao ledger, com o sha256, ANTES do adaptador. O despacho que morre
  // depois (contexto do runtime, adaptador que lanca, processo morto) deixa o que o `ork retry run`
  // redespacha sem pedir o texto. Escritor: `phase.ts` (`rodarFaseSobLock`).
  promptGravado: 'phase_prompt_recorded',
  decisaoAutonoma: 'autonomous_decision',
  pausaHumana: 'human_gate',
  // Bloco B1: verdade, leases, ship e handoff
  gateBloqueado: 'gate_blocked',
  gateLiberado: 'gate_passed',
  claimRegistrada: 'claim_added',
  baselineGravada: 'baseline_recorded',
  verificacao: 'verify_run',
  leaseAdquirido: 'lease_acquired',
  leaseLiberado: 'lease_released',
  shipIniciado: 'ship_started',
  shipConcluido: 'ship_done',
  shipBloqueado: 'ship_blocked',
  // Security scan: a loop category was not scanned for the candidate SHA and a human authorized the delivery anyway.
  entregaSemScanAutorizada: 'ship_unscanned_authorized',
  // RM-059 (F7, T7.1): o `ork ship publicar` publicou a branch ou abriu o PR, com a prova do `ls-remote`.
  shipPublicado: 'ship_published',
  /**
   * I-43 (D3): a entrega foi revertida na base depois do ship.
   *
   * Ele ja existia na allowlist do ciclo (`company-brain-source.ts`) e tinha ZERO
   * escritor no nucleo: o insumo de MAIOR peso do indice de qualidade nao era
   * gravado por ninguem. Quem o escreve e `ship.ts`, que e quem sabe de merge e de
   * base, e so quando o git prova a reversao.
   */
  rollbackConcluido: 'rollback_done',
  /**
   * I-43 (D3): a entrega foi aceita porque ninguem reclamou, e isso ficou REGISTRADO.
   *
   * Aceitacao por default nao pode ser silencio. O evento carrega o indice, os
   * insumos que o produziram e quem decidiu, para o dono conseguir ver depois o que
   * passou sem ele olhar. Nota humana posterior sobrescreve o score; este evento
   * permanece, porque o ledger e append-only.
   */
  aceitePorOmissao: 'aceite_por_omissao',
  gateDeTokens: 'token_gate',
  handoffExportado: 'handoff_exported',
  handoffRecuperado: 'handoff_recalled',
  // Bloco B2: worktree gerenciada, fila de leases, escalonador e MASTER/score
  worktreeGarantida: 'worktree_ensured',
  /** RM-037 (defeito 2 de 19 e 20/10/2026): o preparo de `worktree.dependencias` na worktree nova. */
  worktreeDependencias: 'worktree_dependencias',
  /**
   * RM-037 (CHECK 3 da ork-rm037defeit2): o preparo que a criacao adiou (o passo do arco abre a thread sob a trava de
   * despacho); a baseline e o verify o rodam antes do primeiro comando.
   */
  worktreeDependenciasPendentes: 'worktree_dependencias_pendentes',
  worktreeSincronizada: 'worktree_synced',
  worktreeAuditada: 'worktree_audited',
  worktreeLiberada: 'worktree_released',
  leaseEnfileirado: 'lease_queued',
  // RM-037 (rm037noite, defeito 2): a entrada da fila que saiu porque a thread fechou.
  leaseDesenfileirado: 'lease_dequeued',
  // RM-037 (rm037noite, defeito 3): a reserva do roadmap que a thread fechada soltou (ou reapontou),
  // e a que ficou para depois porque nao deu para soltar agora.
  reservaLiberada: 'roadmap_reserva_liberada',
  reservaPendente: 'roadmap_reserva_pendente',
  // A parte do fechamento que falhou (E/S), com o erro; o fechamento segue valendo.
  solturaFalhou: 'soltura_ao_fechar_falhou',
  postmortemGravado: 'postmortem_recorded',
  masterConcluido: 'master_done',
  // RM-048 (item 8): o pedido de nota ao dono, com codigo curto; a nota volta pelo ingresso.
  notaPedida: 'master_nota_pedida',
  scoreProposto: 'score_proposto',
  masterMigrado: 'master_migrated',
  threadFechadaAdmin: 'thread_closed_admin',
  artefatoEntregue: 'artifact_delivered',
  // Bloco B5: auditores periodicos (rodada, achados, propostas e board de divida)
  auditoriaDespachada: 'audit_dispatch',
  auditoriaBloqueada: 'audit_blocked',
  auditoriaVerificada: 'audit_verified',
  achadoRegistrado: 'finding_added',
  propostaGravada: 'proposal_recorded',
  relatorioGerado: 'audit_report',
  achadoVirouThread: 'finding_to_thread',
  // Extensao do B5: varredura deterministica da superficie de ataque de rede (SP8..SP12)
  superficieVarrida: 'attack_surface_scanned',
  // Bloco B6: camada OrkMind (memoria semantica opcional)
  memoriaGravada: 'memory_written',
  memoriaInjetada: 'memory_injected',
  memoriaDegradada: 'memory_degraded',
  timeLido: 'memory_team_read',
  recallResolvido: 'recall_resolved',
  // Bloco B3: autonomia (retry tipado, fila de rate limit, GO-FIX/CHECK-REVERIFY)
  retryPlanejado: 'retry_planned',
  retryTentado: 'retry_attempt',
  retryEscalado: 'retry_escalated',
  rateLimitDetectado: 'rate_limit_detected',
  rateLimitEnfileirado: 'rate_limit_queued',
  rateLimitRetomado: 'rate_limit_resumed',
  // I-33 (D5): troca de perfil ou de runtime depois de falha da conta (quem, de qual para
  // qual, evidencia e razao). Faz parte do catalogo, nao de literal solto.
  perfilRotacionado: 'runtime_profile_rotated',
  // RM-037 (fatia 5): a cota que o observador viu na transcricao com a sessao viva; o perfil saiu do rodizio
  // ali, ate a hora dita na mensagem, e nao so no fecho da fase.
  cotaVistaNaTranscricao: 'runtime_quota_detected',
  fixAberto: 'go_fix_opened',
  fixDespachado: 'go_fix_dispatched',
  reverifyConcluido: 'check_reverify',
  // Feature #setup: customizacao de runtime/modelo/esforco por bloco de cada modo
  setupConfigurado: 'setup_configured',
  onboardingRegistrado: 'onboarding_recorded',
  // Correcao do escalonador: vaga devolvida por thread sem procura ativa (`ork board reap`)
  vagaLiberada: 'slot_released',
  // RM-037 (rm037defeito, defeito 3): o `phase run` recusou o despacho por falta de vaga no projeto.
  vagaRecusada: 'slot_refused',
  // I-07: estimativa humana no PLAN para comparacao economica posterior.
  estimativaPlano: 'plan_estimate',
  // I-42 (D5): ciclo sem CHECK que nao achou teste nem comando honesto declara a ausencia de
  // prova, com os caminhos e o motivo. Ausencia registrada, nunca silenciosa.
  provaAusente: 'prova_ausente',
  // I-53 (RM-037, P6): o `ci prepare` avisou ou recusou comando de claim pelo lint.
  lintDeClaim: 'claim_lint',
  // I-55 (RM-008): a mesma falha em 3+ threads fechadas virou proposta de policy (so proposta).
  politicaProposta: 'policy_proposta',
  // RM-008 (fatia 3): policy em warn que disparou num gate. Registra e segue; nunca bloqueia.
  politicaAviso: 'policy_warn',
  // I-36 (RM-036): conducao multicanal. O segundo pedido recusado, o despacho repetido que nao abriu
  // sessao nova, a liberacao com prova (fim da sessao ou dono morto), o handoff e a renovacao do prazo.
  conducaoRecusada: 'conducao_recusada',
  despachoIdempotente: 'despacho_idempotente',
  conducaoLiberada: 'conducao_liberada',
  conducaoOrfaLiberada: 'conducao_orfa_liberada',
  conducaoAssumida: 'conducao_assumida',
  // RM-037 (rm037defeito, A-1 do CHECK 3): o despacho recusado antes da sessao devolveu o lease que a tomada consumiu.
  conducaoDevolvida: 'conducao_devolvida',
  conducaoRenovada: 'conducao_renovada',
  // RM-063 (F1): a batida da varredura instalada ou removida no crontab desta maquina, pelo
  // `ork fabrica batida`. Mora no ledger da maquina (`~/.orkastery/ledger.jsonl`, thread `maquina`):
  // o crontab e do usuario na maquina, nao de uma thread. Escritor: `fabrica-batida.ts`.
  batidaInstalada: 'batida_instalada',
  batidaRemovida: 'batida_removida',
  // RM-063 (F4): um degrau da escada de recuperacao do runtime (reerguer o daemon, o fallback do bloco, outro
  // perfil), feito, pulado ou falho, com o destino e o mesmo sha256 do prompt. Escritor: `runtime-escada.ts`.
  recuperacaoDoRuntime: 'runtime_recuperacao',
  // RM-063 (F5): uma acao da varredura (limpar sessao fantasma, registrar a entrega de PR mesclado, MASTER por omissao),
  // feita ou recusada, com a autorizacao duravel do dono que a permitiu. Escritor: `varredura-acoes.ts`.
  acaoDaVarredura: 'varredura_acao',
  // RM-063 (F6): o dono foi avisado de que a maquina esta ociosa (vaga livre e item reservado para ela sem ninguem
  // trabalhando), uma linha por episodio, no ledger do projeto. Escritor: a varredura (`pulse-delivery.ts`).
  maquinaOciosaAvisada: 'maquina_ociosa_avisada',
  // RM-063 (F7): o dono gravou a autorizacao duravel desta maquina (`ork conducao autorizar`), no ledger do projeto, com
  // quem autorizou, ate quando, o que pode e a que ela substituiu. Escritor: `autorizacao-duravel.ts`.
  autorizacaoConcedida: 'autorizacao_concedida',
  // RM-059 (F6, T6.4): a Sentinela do Condutor ligou ou desligou nesta maquina (ledger do projeto, so na troca).
  sentinelaLigada: 'sentinela_ligada',
  sentinelaDesligada: 'sentinela_desligada',
  // RM-059 (F9, T9.1): a resposta de sessao `claude-bg` pelo Mensageiro de Sessoes (`entrega-por-mod.ts`), sem o
  // texto, so o sha256 do corpo. Na fila: o `enviar` do controle por mod, no servidor do dono que recebeu a resposta.
  // Enviada: a `ork_session_outbox` com o resultado do `$.session.send`. Reservada: a `ork_session_inbox` do servidor
  // preso ao despacho, quando a conferencia no receptor passa. O `session_answered` sai da reconciliacao de sempre.
  entregaNaFila: 'session_delivery_queued',
  entregaEnviada: 'session_delivery_sent',
  entregaReservada: 'session_delivery_reserved',
  /** RM-089 F6: a porta gerida entregou o recibo e o par foi validado antes deste append. */
  notificacaoDeExcecao: 'exception_notification_recorded',
  /** RM-079 F2: cópia não versionada de GOAL/PLAN/CHECK deixada na raiz da worktree. */
  artefatoDeFaseForaDoEstado: TIPO_AVISO_ARTEFATO_FORA_DO_ESTADO,
} as const;

function eventosDeArtefatoSolto(dir: string, threadId: string, dados: Record<string, unknown>): EventoLedger[] {
  if ((dados.pedidoConducao as { executor?: { tipo?: unknown } } | undefined)?.executor?.tipo === 'nucleo') return [];
  if (dados.classificacao !== undefined && dados.classificacao !== 'fase_concluida') return [];
  return avisosDeArtefatoForaDoEstado(dir).map((aviso) => ({ ts: agora(), thread: threadId, ...aviso,
    fase: dados.fase, origem: 'phase_result', eventId: randomUUID() } as EventoLedger));
}

/**
 * I-41 (GO-FIX 1, B4 e D11): o rastro tipado da decisao autonoma.
 *
 * O cabecalho deste arquivo sempre disse que "toda decisao autonoma precisa estar aqui com quem
 * decidiu, evidencia e razao", e o registro nunca conferiu: 849 eventos com 215 chaves distintas,
 * oito nomes para "quem decidiu" e 45% sem os tres campos (M6 do PLAN). A partir daqui o registro
 * recusa `autonomous_decision` sem `quemDecidiu`, `evidencia` e `razao`, com esses nomes. Evento
 * antigo continua legivel (a leitura normaliza os nomes historicos em `decisao-autonoma.ts`) e
 * nenhuma linha e reescrita: a exigencia vale para a escrita nova, como v1 e v2 no contrato HITL.
 */
export function exigirRastroDeDecisaoAutonoma(dados: Record<string, unknown>): void {
  for (const campo of ['quemDecidiu', 'evidencia', 'razao']) {
    const v = dados[campo];
    if (typeof v !== 'string' || !v.trim() || v.length > 1000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(v)) {
      // RM-061 F3c: a recusa sai do catalogo, na lingua de quem a le; o pt-BR e o de sempre.
      throw new ErroDoCatalogo((m) => m.decisao.rastroObrigatorio(campo));
    }
  }
}

/** Caminho do ledger de uma thread. */
export function caminhoLedger(dirThread: string): string {
  return path.join(dirThread, 'ledger.jsonl');
}

/** Anexa um evento ao ledger da thread e devolve o evento gravado. */
export function registrar(
  dirThread: string,
  threadId: string,
  tipo: string,
  dados: Record<string, unknown> = {}
): EventoLedger {
  if (tipo === TIPOS_DE_EVENTO.decisaoAutonoma) exigirRastroDeDecisaoAutonoma(dados);
  fs.mkdirSync(dirThread, { recursive: true });
  if (tipo === 'phase_result') {
    for (const aviso of eventosDeArtefatoSolto(dirThread, threadId, dados)) durableAppend(caminhoLedger(dirThread), aviso);
  }
  const evento: EventoLedger = { ts: agora(), thread: threadId, tipo, ...dados, eventId: randomUUID() };
  durableAppend(caminhoLedger(dirThread), evento);
  return evento;
}

export interface MetadadosDoNovoEvento {
  eventId: string;
  ts: string;
  thread: string;
  tipo: string;
}

export interface DependenciasDoRegistroComMetadados {
  agora?: () => string;
  uuid?: () => string;
  append?: (arquivo: string, evento: EventoLedger) => void;
}

/**
 * Reserva `eventId` e `ts` antes de montar os dados que os referenciam, mas só expõe o evento
 * depois do append durável. A fábrica não consegue sobrescrever os metadados do ledger.
 */
export function registrarComMetadados(
  dirThread: string,
  threadId: string,
  tipo: string,
  montar: (metadados: MetadadosDoNovoEvento) => Record<string, unknown>,
  dependencias: DependenciasDoRegistroComMetadados = {},
): EventoLedger {
  const metadados: MetadadosDoNovoEvento = {
    eventId: (dependencias.uuid ?? randomUUID)(),
    ts: (dependencias.agora ?? agora)(),
    thread: threadId,
    tipo,
  };
  const dados = montar({ ...metadados });
  if (tipo === TIPOS_DE_EVENTO.decisaoAutonoma) exigirRastroDeDecisaoAutonoma(dados);
  fs.mkdirSync(dirThread, { recursive: true });
  const evento: EventoLedger = { ...dados, ...metadados };
  (dependencias.append ?? durableAppend)(caminhoLedger(dirThread), evento);
  return evento;
}

/** A thread ainda existe em disco? `thread.json` e ledger presentes; nada é criado aqui. */
export function threadPresente(dirThread: string): boolean {
  return fs.existsSync(path.join(dirThread, 'thread.json')) && fs.existsSync(caminhoLedger(dirThread));
}

/**
 * Variante do `registrar` para processos destacados (watcher): anexa só a um ledger que já
 * existe, sem criar pasta nem arquivo (`O_APPEND` sem `O_CREAT`). Thread apagada devolve
 * `null` em vez de renascer com um ledger de um evento só.
 */
export function registrarSeExiste(
  dirThread: string,
  threadId: string,
  tipo: string,
  dados: Record<string, unknown> = {}
): EventoLedger | null {
  if (tipo === TIPOS_DE_EVENTO.decisaoAutonoma) exigirRastroDeDecisaoAutonoma(dados);
  if (!fs.existsSync(path.join(dirThread, 'thread.json'))) return null;
  let fd: number;
  try { fd = fs.openSync(caminhoLedger(dirThread), fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const evento: EventoLedger = { ts: agora(), thread: threadId, tipo, ...dados, eventId: randomUUID() };
  try {
    if (tipo === 'phase_result') {
      for (const aviso of eventosDeArtefatoSolto(dirThread, threadId, dados)) fs.writeFileSync(fd, JSON.stringify(aviso) + '\n');
    }
    fs.writeFileSync(fd, JSON.stringify(evento) + '\n'); fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  return evento;
}

/**
 * Fatia 2 do ensaio da 0.5.0 (P2): o evento que um `--dry-run` grava (`dryRun: true`) e ensaio, nao
 * estado. O ledger o guarda como rastro; board, escalonador, monitor (o pulse) e maestro o descartam.
 * O ensaio do ship gravava `gate_blocked human.pending` e a thread aparecia pausada sem ninguem pedir.
 */
export function ehEnsaio(e: EventoLedger): boolean {
  return e.dryRun === true;
}

/** Le o ledger inteiro. Linha corrompida vira evento `ledger_corrupted` em vez de quebrar a leitura. */
export function lerLedger(dirThread: string): EventoLedger[] {
  const caminho = caminhoLedger(dirThread);
  if (!fs.existsSync(caminho)) return [];
  const linhas = fs.readFileSync(caminho, 'utf8').split('\n').filter((l) => l.trim() !== '');
  return linhas.map((linha, i) => {
    try {
      return JSON.parse(linha) as EventoLedger;
    } catch {
      return {
        ts: '',
        thread: '',
        tipo: 'ledger_corrupted',
        linha: i + 1,
        conteudo: linha.slice(0, 200),
      } as EventoLedger;
    }
  });
}
