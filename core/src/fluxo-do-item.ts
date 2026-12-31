/**
 * RM-071 F1: derivacao pura da espera por motivo.
 *
 * A leitura de disco fica no adaptador. Este modulo recebe fatos persistidos, uma
 * janela explicita e o item ja resolvido. A mesma entrada sempre produz a mesma
 * saida, independentemente da ordem em que os fatos foram lidos.
 */
import { DESCRICAO_DO_MOTIVO } from './gates';
import { esperasDeHitl } from './hitl-tempo-parado';
import { duracaoCurta, formatarDataHora, fusoDoDono, instanteNoFuso, legendaDoFuso, partesLocais } from './horario';
import { ehEnsaio, TIPOS_DE_EVENTO } from './ledger';
import { msg } from './locale';
import { dirThread, lerThread, listarIds } from './thread';
import { lerLedger } from './ledger';
import { EventoLedger, MotivoGate, Thread } from './types';

export const MOTIVOS_DE_ESPERA = ['dono', 'cota', 'vaga pesada', 'CI', 'máquina fora'] as const;
export type MotivoDeEspera = typeof MOTIVOS_DE_ESPERA[number];

export interface JanelaDoFluxo { inicio: string; fim: string }

export interface FonteDoFluxo {
  thread: string;
  eventos: readonly EventoLedger[];
  vinculo?: string;
}

export interface EntradaDoFluxo {
  item: string;
  janela: JanelaDoFluxo;
  fontes: readonly FonteDoFluxo[];
}

export interface IntervaloConfirmado {
  id: string;
  unidade: string;
  thread: string;
  motivo: MotivoDeEspera;
  abertura: string;
  inicio: string;
  fim: string;
  fonte: string;
  eventId: string | null;
}

export interface FatoSemIntervalo {
  id: string;
  unidade: string;
  thread: string;
  motivo: MotivoDeEspera;
  em: string;
  fonte: string;
}

export interface LacunaDoFluxo {
  id: string;
  codigo: string;
  motivo: MotivoDeEspera | null;
  thread: string;
  fonte: string;
  inicio: string | null;
  fim: string | null;
  tipoOriginal: string | null;
}

export interface ExclusaoDoFluxo {
  id: string;
  codigo: string;
  thread: string;
  fonte: string;
  tipoOriginal: string;
  categoria: CategoriaDoFato;
  quantidade: number;
}

export interface SegmentoDoFluxo {
  inicio: string;
  fim: string;
  duracaoMs: number;
  motivoPrimario: MotivoDeEspera;
  intervaloPrimario: string;
  motivos: MotivoDeEspera[];
  intervalos: string[];
}

export type EstadoDaCobertura = 'calculada' | 'sem_fatos_elegiveis' | 'desconhecida';
export interface CoberturaDoMotivo {
  estado: EstadoDaCobertura;
  elegiveis: number | null;
  usados: number | null;
  razao: number | null;
}

export interface CoberturaDoFluxo {
  porMotivo: Record<MotivoDeEspera, CoberturaDoMotivo>;
  total: CoberturaDoMotivo;
  motivosDesconhecidos: MotivoDeEspera[];
  lacunasSemMotivo: number;
}

export interface ResultadoDoFluxo {
  contrato: 'ork.fluxo-do-item/v1';
  versao: 1;
  item: string;
  janela: JanelaDoFluxo;
  totalMs: number;
  porMotivoMs: Record<MotivoDeEspera, number>;
  segmentos: SegmentoDoFluxo[];
  intervalos: IntervaloConfirmado[];
  fatosSemIntervalo: FatoSemIntervalo[];
  lacunas: LacunaDoFluxo[];
  exclusoes: ExclusaoDoFluxo[];
  cobertura: CoberturaDoFluxo;
  threads: string[];
  vinculos: Array<{ thread: string; fonte: string }>;
  funcoes: Record<'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8', 'indisponível'>;
}

export interface ConsultaDoFluxo {
  contrato: 'ork.consulta-fluxo/v1';
  versao: 1;
  janela: JanelaDoFluxo;
  itens: ResultadoDoFluxo[];
  lacunasGlobais: LacunaDoFluxo[];
}

export interface OpcoesDaConsultaDoFluxo {
  agora?: string | number | Date;
  fuso?: string;
  janela?: JanelaDoFluxo;
}

export type DestinoDaRegra = 'cota' | 'dono' | 'ci_incompleta' | 'maquina_incompleta'
  | 'motivo_nao_ratificado' | 'qualidade_politica_ou_protocolo';
export interface RegraDeFato { destino: DestinoDaRegra }

/** A tabela e total sobre MotivoGate; um motivo novo quebra o build ate receber destino. */
export const REGRAS_DE_MOTIVO: Readonly<Record<MotivoGate, RegraDeFato>> = Object.freeze({
  'artifact.missing': { destino: 'qualidade_politica_ou_protocolo' },
  'phase.no-work-evidence': { destino: 'qualidade_politica_ou_protocolo' },
  'claims.failed': { destino: 'qualidade_politica_ou_protocolo' },
  'claims.unverifiable': { destino: 'qualidade_politica_ou_protocolo' },
  'claims.retirada-sem-substituta': { destino: 'qualidade_politica_ou_protocolo' },
  'policy.violation': { destino: 'qualidade_politica_ou_protocolo' },
  'runtime.autoconferencia': { destino: 'qualidade_politica_ou_protocolo' },
  'verify.regression': { destino: 'qualidade_politica_ou_protocolo' },
  'verify.failed': { destino: 'qualidade_politica_ou_protocolo' },
  'security.scan-unscanned': { destino: 'qualidade_politica_ou_protocolo' },
  'verify.timeout': { destino: 'qualidade_politica_ou_protocolo' },
  'verify.sem-veredito': { destino: 'qualidade_politica_ou_protocolo' },
  'ci.failed': { destino: 'ci_incompleta' },
  'runtime.unavailable': { destino: 'maquina_incompleta' },
  'runtime.silencio': { destino: 'maquina_incompleta' },
  'runtime.rate-limited': { destino: 'cota' },
  'runtime.quota-exhausted': { destino: 'cota' },
  'runtime.auth-missing': { destino: 'motivo_nao_ratificado' },
  'runtime.model-unavailable': { destino: 'motivo_nao_ratificado' },
  'runtime.profile-invalid': { destino: 'motivo_nao_ratificado' },
  'runtime.workspace-untrusted': { destino: 'dono' },
  'runtime.consent-pending': { destino: 'dono' },
  'cost.violation': { destino: 'qualidade_politica_ou_protocolo' },
  'tree.blocked': { destino: 'motivo_nao_ratificado' },
  'lease.busy': { destino: 'motivo_nao_ratificado' },
  'lease.resume-unavailable': { destino: 'motivo_nao_ratificado' },
  'concurrency.lease-indeterminado': { destino: 'motivo_nao_ratificado' },
  'concurrency.profile-limit': { destino: 'motivo_nao_ratificado' },
  'conducao.em-andamento': { destino: 'motivo_nao_ratificado' },
  'conducao.acao-necessaria': { destino: 'motivo_nao_ratificado' },
  'hitl.formato': { destino: 'qualidade_politica_ou_protocolo' },
  'human.pending': { destino: 'dono' },
});

type TipoCanonico = typeof TIPOS_DE_EVENTO[keyof typeof TIPOS_DE_EVENTO];
export type CategoriaDoFato = 'ciclo' | 'evidência' | 'publicação' | 'telemetria';

/*
 * Esta lista parece repetitiva de proposito. Ela e a prova estatica de que cada
 * valor do catalogo tem destino. Object.values sozinho aceitaria um tipo novo sem
 * obrigar quem alterou o ledger a pensar na semantica de espera.
 */
const TIPOS_CANONICOS_CLASSIFICADOS = [
  TIPOS_DE_EVENTO.threadCriada,
  TIPOS_DE_EVENTO.worktreeCriada,
  TIPOS_DE_EVENTO.faseDespachada,
  TIPOS_DE_EVENTO.despachoVerificado,
  TIPOS_DE_EVENTO.despachoFalhou,
  TIPOS_DE_EVENTO.promptGravado,
  TIPOS_DE_EVENTO.decisaoAutonoma,
  TIPOS_DE_EVENTO.pausaHumana,
  TIPOS_DE_EVENTO.gateBloqueado,
  TIPOS_DE_EVENTO.gateLiberado,
  TIPOS_DE_EVENTO.claimRegistrada,
  TIPOS_DE_EVENTO.baselineGravada,
  TIPOS_DE_EVENTO.verificacao,
  TIPOS_DE_EVENTO.leaseAdquirido,
  TIPOS_DE_EVENTO.leaseLiberado,
  TIPOS_DE_EVENTO.shipIniciado,
  TIPOS_DE_EVENTO.shipConcluido,
  TIPOS_DE_EVENTO.shipBloqueado,
  TIPOS_DE_EVENTO.entregaSemScanAutorizada,
  TIPOS_DE_EVENTO.shipPublicado,
  TIPOS_DE_EVENTO.rollbackConcluido,
  TIPOS_DE_EVENTO.aceitePorOmissao,
  TIPOS_DE_EVENTO.gateDeTokens,
  TIPOS_DE_EVENTO.handoffExportado,
  TIPOS_DE_EVENTO.handoffRecuperado,
  TIPOS_DE_EVENTO.worktreeGarantida,
  TIPOS_DE_EVENTO.worktreeDependencias,
  TIPOS_DE_EVENTO.worktreeDependenciasPendentes,
  TIPOS_DE_EVENTO.worktreeSincronizada,
  TIPOS_DE_EVENTO.worktreeAuditada,
  TIPOS_DE_EVENTO.worktreeLiberada,
  TIPOS_DE_EVENTO.leaseEnfileirado,
  TIPOS_DE_EVENTO.leaseDesenfileirado,
  TIPOS_DE_EVENTO.reservaLiberada,
  TIPOS_DE_EVENTO.reservaPendente,
  TIPOS_DE_EVENTO.solturaFalhou,
  TIPOS_DE_EVENTO.postmortemGravado,
  TIPOS_DE_EVENTO.masterConcluido,
  TIPOS_DE_EVENTO.notaPedida,
  TIPOS_DE_EVENTO.scoreProposto,
  TIPOS_DE_EVENTO.masterMigrado,
  TIPOS_DE_EVENTO.threadFechadaAdmin,
  TIPOS_DE_EVENTO.artefatoEntregue,
  TIPOS_DE_EVENTO.auditoriaDespachada,
  TIPOS_DE_EVENTO.auditoriaBloqueada,
  TIPOS_DE_EVENTO.auditoriaVerificada,
  TIPOS_DE_EVENTO.achadoRegistrado,
  TIPOS_DE_EVENTO.propostaGravada,
  TIPOS_DE_EVENTO.relatorioGerado,
  TIPOS_DE_EVENTO.achadoVirouThread,
  TIPOS_DE_EVENTO.superficieVarrida,
  TIPOS_DE_EVENTO.memoriaGravada,
  TIPOS_DE_EVENTO.memoriaInjetada,
  TIPOS_DE_EVENTO.memoriaDegradada,
  TIPOS_DE_EVENTO.timeLido,
  TIPOS_DE_EVENTO.recallResolvido,
  TIPOS_DE_EVENTO.retryPlanejado,
  TIPOS_DE_EVENTO.retryTentado,
  TIPOS_DE_EVENTO.retryEscalado,
  TIPOS_DE_EVENTO.rateLimitDetectado,
  TIPOS_DE_EVENTO.rateLimitEnfileirado,
  TIPOS_DE_EVENTO.rateLimitRetomado,
  TIPOS_DE_EVENTO.perfilRotacionado,
  TIPOS_DE_EVENTO.cotaVistaNaTranscricao,
  TIPOS_DE_EVENTO.fixAberto,
  TIPOS_DE_EVENTO.fixDespachado,
  TIPOS_DE_EVENTO.reverifyConcluido,
  TIPOS_DE_EVENTO.setupConfigurado,
  TIPOS_DE_EVENTO.onboardingRegistrado,
  TIPOS_DE_EVENTO.vagaLiberada,
  TIPOS_DE_EVENTO.vagaRecusada,
  TIPOS_DE_EVENTO.estimativaPlano,
  TIPOS_DE_EVENTO.provaAusente,
  TIPOS_DE_EVENTO.lintDeClaim,
  TIPOS_DE_EVENTO.politicaProposta,
  TIPOS_DE_EVENTO.politicaAviso,
  TIPOS_DE_EVENTO.conducaoRecusada,
  TIPOS_DE_EVENTO.despachoIdempotente,
  TIPOS_DE_EVENTO.conducaoLiberada,
  TIPOS_DE_EVENTO.conducaoOrfaLiberada,
  TIPOS_DE_EVENTO.conducaoAssumida,
  TIPOS_DE_EVENTO.conducaoDevolvida,
  TIPOS_DE_EVENTO.conducaoRenovada,
  TIPOS_DE_EVENTO.batidaInstalada,
  TIPOS_DE_EVENTO.batidaRemovida,
  TIPOS_DE_EVENTO.recuperacaoDoRuntime,
  TIPOS_DE_EVENTO.acaoDaVarredura,
  TIPOS_DE_EVENTO.maquinaOciosaAvisada,
  TIPOS_DE_EVENTO.autorizacaoConcedida,
  TIPOS_DE_EVENTO.sentinelaLigada,
  TIPOS_DE_EVENTO.sentinelaDesligada,
  TIPOS_DE_EVENTO.entregaNaFila,
  TIPOS_DE_EVENTO.entregaEnviada,
  TIPOS_DE_EVENTO.entregaReservada,
  TIPOS_DE_EVENTO.notificacaoDeExcecao,
  TIPOS_DE_EVENTO.artefatoDeFaseForaDoEstado,
] as const satisfies readonly TipoCanonico[];

type TipoCanonicoSemClassificacao = Exclude<TipoCanonico, typeof TIPOS_CANONICOS_CLASSIFICADOS[number]>;
const CATALOGO_CANONICO_EXAUSTIVO: TipoCanonicoSemClassificacao extends never ? true : never = true;
void CATALOGO_CANONICO_EXAUSTIVO;

function categoriaCanonica(tipo: TipoCanonico): CategoriaDoFato {
  if (/ship|rollback|artifact_delivered|master|aceite_por_omissao/.test(tipo)) return 'publicação';
  if (/verify|claim|baseline|audit|finding|prova|lint/.test(tipo)) return 'evidência';
  if (/memory|telemetria/.test(tipo)) return 'telemetria';
  return 'ciclo';
}

export const REGRAS_DE_TIPO_CANONICO: Readonly<Record<TipoCanonico, CategoriaDoFato>> = Object.freeze(
  Object.fromEntries(TIPOS_CANONICOS_CLASSIFICADOS.map((tipo) => [tipo, categoriaCanonica(tipo)])) as
    Record<TipoCanonico, CategoriaDoFato>,
);

const PRIORIDADE: Readonly<Record<MotivoDeEspera, number>> = {
  dono: 0, cota: 1, 'vaga pesada': 2, CI: 3, 'máquina fora': 4,
};
const MOTIVOS_COM_DENOMINADOR = new Set<MotivoDeEspera>(['dono', 'cota', 'vaga pesada']);
const FECHOS_DA_THREAD = new Set(['master_done', 'thread_closed_admin']);
const TIPOS_EXPLICITOS = new Set([
  'hitl_requested', 'session_answered', 'sessao_bloqueada', 'sessao_destravada',
  'runtime_account_exhausted', 'sessao_morta', 'phase_wait',
]);

function objeto(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function texto(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function numero(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function instante(v: unknown): number | null {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

function iso(ms: number): string { return new Date(ms).toISOString(); }

function chaveEstavel(e: EventoLedger): string {
  const id = texto(e.eventId);
  if (id) return id;
  const campos = ['tipo', 'thread', 'ts', 'fase', 'sessionId', 'despachoEm', 'pedidoId', 'pedido', 'motivo',
    'estado', 'quotaEpisodeId', 'posicaoNaFila', 'posicao', 'lease', 'nome'];
  const partes = campos.map((campo) => {
    const valor = e[campo];
    if (campo !== 'pedido' || !objeto(valor)) return [campo, valor];
    return [campo, texto(objeto(valor)?.id)];
  }).filter(([, valor]) => valor !== undefined && valor !== null);
  return JSON.stringify(partes);
}

function compararEventos(a: EventoLedger, b: EventoLedger): number {
  return (instante(a.ts) ?? Number.POSITIVE_INFINITY) - (instante(b.ts) ?? Number.POSITIVE_INFINITY) ||
    chaveEstavel(a).localeCompare(chaveEstavel(b));
}

function naJanela(ms: number | null, inicio: number, fim: number): boolean {
  return ms !== null && ms >= inicio && ms < fim;
}

function sobrepoe(inicio: number, fim: number, janelaInicio: number, janelaFim: number): boolean {
  return Math.max(inicio, janelaInicio) < Math.min(fim, janelaFim);
}

function conferirEntrada(entrada: EntradaDoFluxo): { inicio: number; fim: number } {
  const inicio = instante(entrada.janela.inicio), fim = instante(entrada.janela.fim);
  if (inicio === null || fim === null || fim < inicio) throw new Error('fluxo-do-item: janela inválida');
  if (!entrada.item.trim()) throw new Error('fluxo-do-item: item ausente');
  return { inicio, fim };
}

/** A comparacao runtime mata a retirada de uma entrada mesmo no JavaScript ja compilado. */
export function conferirTabelaDeMotivos(): void {
  const regras = Object.keys(REGRAS_DE_MOTIVO).sort();
  const catalogo = Object.keys(DESCRICAO_DO_MOTIVO).sort();
  if (JSON.stringify(regras) !== JSON.stringify(catalogo)) {
    throw new Error('fluxo-do-item: tabela de MotivoGate incompleta');
  }
}

function motivoValido(v: unknown): v is MotivoGate {
  return typeof v === 'string' && Object.hasOwn(REGRAS_DE_MOTIVO, v);
}

function campoAninhado(e: EventoLedger, campo: string, subcampo: string): unknown {
  return objeto(e[campo])?.[subcampo];
}

function posicaoDaFila(e: EventoLedger): string | null {
  const v = e.posicaoNaFila ?? e.posicao ?? campoAninhado(e, 'resultado', 'posicaoNaFila');
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

function regiaoDaFila(e: EventoLedger): string | null {
  const v = e.lease ?? e.nome ?? campoAninhado(e, 'resultado', 'nome');
  return texto(v);
}

function parLegado(a: EventoLedger, b: EventoLedger): boolean {
  const posicao = posicaoDaFila(a);
  if (!posicao || posicao !== posicaoDaFila(b) || texto(a.fase) !== texto(b.fase) || a.thread !== b.thread) return false;
  if (a.ts === b.ts) return true;
  const sinal = texto(a.bloqueador) ?? texto(a.evidencia);
  return regiaoDaFila(a) !== null && regiaoDaFila(a) === regiaoDaFila(b) && sinal !== null &&
    sinal === (texto(b.bloqueador) ?? texto(b.evidencia));
}

interface IntervaloNumerico { inicio: number; fim: number }

function unirIntervalos(intervalos: readonly IntervaloNumerico[]): IntervaloNumerico[] {
  const ordenados = intervalos.filter((x) => x.fim > x.inicio).map((x) => ({ ...x }))
    .sort((a, b) => a.inicio - b.inicio || a.fim - b.fim);
  const unidos: IntervaloNumerico[] = [];
  for (const atual of ordenados) {
    const ultimo = unidos.at(-1);
    if (!ultimo || atual.inicio > ultimo.fim) unidos.push(atual);
    else ultimo.fim = Math.max(ultimo.fim, atual.fim);
  }
  return unidos;
}

function trechosSemProva(inicio: number, fim: number, provas: readonly IntervaloNumerico[]): IntervaloNumerico[] {
  const faltas: IntervaloNumerico[] = [];
  let cursor = inicio;
  for (const prova of unirIntervalos(provas)) {
    if (prova.inicio > cursor) faltas.push({ inicio: cursor, fim: Math.min(prova.inicio, fim) });
    cursor = Math.max(cursor, prova.fim);
  }
  if (cursor < fim) faltas.push({ inicio: cursor, fim });
  return faltas.filter((x) => x.fim > x.inicio);
}

interface Destinos {
  intervalos: IntervaloConfirmado[];
  fatosSemIntervalo: FatoSemIntervalo[];
  lacunas: LacunaDoFluxo[];
  exclusoes: ExclusaoDoFluxo[];
}

function idDoDestino(prefixo: string, thread: string, chave: string, sufixo = ''): string {
  return [prefixo, thread, chave, sufixo].filter(Boolean).join(':');
}

function adicionarIntervalo(destinos: Destinos, dados: Omit<IntervaloConfirmado, 'abertura' | 'inicio' | 'fim'>,
  inicio: number, fim: number, janelaInicio: number, janelaFim: number): void {
  const a = Math.max(inicio, janelaInicio), b = Math.min(fim, janelaFim);
  if (b <= a) return;
  destinos.intervalos.push({ ...dados, abertura: iso(inicio), inicio: iso(a), fim: iso(b) });
}

function adicionarLacuna(destinos: Destinos, dados: Omit<LacunaDoFluxo, 'inicio' | 'fim'>,
  inicio: number | null, fim: number | null, janelaInicio: number, janelaFim: number): void {
  if (inicio === null || fim === null) {
    destinos.lacunas.push({ ...dados, inicio: null, fim: null });
    return;
  }
  const a = Math.max(inicio, janelaInicio), b = Math.min(fim, janelaFim);
  if (b <= a) return;
  destinos.lacunas.push({ ...dados, inicio: iso(a), fim: iso(b) });
}

function adicionarLacunaPontual(destinos: Destinos, evento: EventoLedger, codigo: string,
  motivo: MotivoDeEspera | null, inicio: number, fim: number, tipoOriginal: string | null = null): void {
  const em = instante(evento.ts);
  if (!naJanela(em, inicio, fim)) return;
  destinos.lacunas.push({ id: idDoDestino('lacuna', evento.thread, chaveEstavel(evento), codigo), codigo, motivo,
    thread: evento.thread, fonte: `ledger:${evento.tipo}`, inicio: evento.ts, fim: evento.ts, tipoOriginal });
}

function adicionarExclusao(destinos: Destinos, evento: EventoLedger, codigo: string,
  categoria: CategoriaDoFato, inicio: number, fim: number): void {
  if (!naJanela(instante(evento.ts), inicio, fim)) return;
  destinos.exclusoes.push({ id: idDoDestino('exclusao', evento.thread, chaveEstavel(evento), codigo), codigo,
    thread: evento.thread, fonte: `ledger:${evento.tipo}`, tipoOriginal: evento.tipo, categoria, quantidade: 1 });
}

interface LimiteDoBloqueio { limite: number | null; invalido: boolean }

function limiteDoBloqueio(e: EventoLedger): LimiteDoBloqueio {
  const falha = objeto(e.falhaDeConta), semHorario = falha?.fonte === 'sem-horario';
  const candidatos: unknown[] = [];
  if (!semHorario) candidatos.push(e.esgotadoAte);
  if (e.janelaEstimada !== true) candidatos.push(e.liberaEm);
  if (!semHorario) candidatos.push(falha?.resetEm);
  const presentes = candidatos.filter((v) => v !== undefined && v !== null);
  const validos = presentes.map(instante).filter((v): v is number => v !== null);
  return { limite: validos.length ? Math.min(...validos) : null, invalido: presentes.length !== validos.length };
}

function primeiroFecho(eventos: readonly EventoLedger[], depoisDe: number, fimDaJanela: number): number {
  const fecho = eventos.find((e) => {
    const t = instante(e.ts);
    return t !== null && t >= depoisDe && (e.tipo === 'phase_dispatch' || FECHOS_DA_THREAD.has(e.tipo));
  });
  return instante(fecho?.ts) ?? fimDaJanela;
}

function processarCotaDaConta(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  janelaInicio: number, janelaFim: number): void {
  const bloqueios = eventos.filter((e) => e.tipo === 'gate_blocked' && e.motivo === 'runtime.quota-exhausted');
  const grupos = new Map<string, EventoLedger[]>();
  for (const e of bloqueios) {
    consumidos.add(e);
    const t = instante(e.ts);
    if (t === null || !texto(e.fase)) {
      adicionarLacunaPontual(destinos, e, 'cota_correlacao_ausente', 'cota', janelaInicio, janelaFim);
      continue;
    }
    const completa = texto(e.sessionId) && texto(e.despachoEm);
    const fecho = primeiroFecho(eventos, t, janelaFim);
    const chave = completa
      ? JSON.stringify(['completa', e.thread, String(e.fase), String(e.sessionId), String(e.despachoEm)])
      : `fecho:${e.thread}:${String(e.fase)}:${iso(fecho)}`;
    const atual = grupos.get(chave) ?? [];
    atual.push(e); grupos.set(chave, atual);
  }
  for (const [chave, fatos] of [...grupos].sort(([a], [b]) => a.localeCompare(b))) {
    fatos.sort(compararEventos);
    const abertura = instante(fatos[0].ts)!;
    const fecho = primeiroFecho(eventos, abertura, janelaFim);
    const provas: IntervaloNumerico[] = [];
    for (const [indice, fato] of fatos.entries()) {
      const limite = limiteDoBloqueio(fato);
      if (limite.invalido) adicionarLacunaPontual(destinos, fato, 'cota_limite_invalido', 'cota', janelaInicio, janelaFim);
      const ate = Math.min(fecho, limite.limite ?? fecho);
      if (ate > abertura) provas.push({ inicio: Math.max(abertura, instante(fato.ts)!), fim: ate });
      if (indice > 0) adicionarExclusao(destinos, fato, 'duplicata_cota_consolidada', 'ciclo', janelaInicio, janelaFim);
    }
    const unidas = unirIntervalos(provas);
    for (const [indice, prova] of unidas.entries()) {
      adicionarIntervalo(destinos, { id: idDoDestino('intervalo', fatos[0].thread, chave, String(indice)),
        unidade: `cota:${chave}`, thread: fatos[0].thread, motivo: 'cota', fonte: 'ledger:gate_blocked',
        eventId: texto(fatos[0].eventId) }, prova.inicio, prova.fim, janelaInicio, janelaFim);
    }
    for (const [indice, falta] of trechosSemProva(abertura, fecho, unidas).entries()) {
      adicionarLacuna(destinos, { id: idDoDestino('lacuna', fatos[0].thread, chave, `sem-prova-${indice}`),
        codigo: 'cota_pos_limite_sem_prova', motivo: 'cota', thread: fatos[0].thread,
        fonte: 'ledger:gate_blocked', tipoOriginal: null }, falta.inicio, falta.fim, janelaInicio, janelaFim);
    }
  }

  for (const e of eventos.filter((x) => x.tipo === 'runtime_account_exhausted')) {
    consumidos.add(e);
    const episodio = texto(e.quotaEpisodeId);
    const gemeo = episodio && bloqueios.some((b) => b.quotaEpisodeId === episodio);
    if (gemeo) adicionarExclusao(destinos, e, 'duplicata_cota_consolidada', 'ciclo', janelaInicio, janelaFim);
    else adicionarLacunaPontual(destinos, e, 'cota_correlacao_ausente', 'cota', janelaInicio, janelaFim);
  }
}

function limiteDaFila(abertura: EventoLedger, fecho: EventoLedger | undefined): LimiteDoBloqueio {
  const final = fecho && fecho.janelaEstimada !== true ? fecho.esperouAte : undefined;
  const inicial = abertura.janelaEstimada !== true ? abertura.liberaEm : undefined;
  const escolhido = final ?? inicial;
  if (escolhido === undefined || escolhido === null) return { limite: null, invalido: false };
  const lido = instante(escolhido);
  return { limite: lido, invalido: lido === null };
}

function processarFilaDeCota(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  janelaInicio: number, janelaFim: number): void {
  const filas = eventos.filter((e) => e.tipo === 'rate_limit_queued').sort(compararEventos);
  const retomadas = eventos.filter((e) => e.tipo === 'rate_limit_resumed').sort(compararEventos);
  for (const abertura of filas) {
    consumidos.add(abertura);
    const pedido = texto(abertura.pedido), inicio = instante(abertura.ts);
    if (!pedido || inicio === null) {
      adicionarLacunaPontual(destinos, abertura, 'cota_correlacao_ausente', 'cota', janelaInicio, janelaFim);
      continue;
    }
    const fecho = retomadas.find((e) => e.pedido === pedido && (instante(e.ts) ?? -Infinity) >= inicio);
    if (fecho) consumidos.add(fecho);
    for (const gate of eventos.filter((e) => e.tipo === 'gate_blocked' && e.motivo === 'runtime.rate-limited' &&
      texto(e.pedido) === pedido && (instante(e.ts) ?? -Infinity) >= inicio &&
      (instante(e.ts) ?? Infinity) <= (instante(fecho?.ts) ?? janelaFim))) {
      consumidos.add(gate);
      adicionarExclusao(destinos, gate, 'duplicata_cota_consolidada', 'ciclo', janelaInicio, janelaFim);
    }
    const fimOperacional = fecho ? instante(fecho.ts)! : primeiroFecho(eventos, inicio, janelaFim);
    const limite = limiteDaFila(abertura, fecho);
    if (limite.invalido) adicionarLacunaPontual(destinos, fecho ?? abertura, 'cota_limite_invalido', 'cota', janelaInicio, janelaFim);
    const fimDaProva = Math.min(fimOperacional, limite.limite ?? fimOperacional);
    const unidade = `cota:fila:${abertura.thread}:${pedido}`;
    if (fimDaProva > inicio) adicionarIntervalo(destinos, {
      id: idDoDestino('intervalo', abertura.thread, pedido), unidade, thread: abertura.thread, motivo: 'cota',
      fonte: 'ledger:rate_limit_queued', eventId: texto(abertura.eventId),
    }, inicio, fimDaProva, janelaInicio, janelaFim);
    if (fimDaProva < fimOperacional) adicionarLacuna(destinos, {
      id: idDoDestino('lacuna', abertura.thread, pedido, 'sem-prova'), codigo: 'cota_pos_limite_sem_prova',
      motivo: 'cota', thread: abertura.thread, fonte: 'ledger:rate_limit_queued', tipoOriginal: null,
    }, Math.max(inicio, fimDaProva), fimOperacional, janelaInicio, janelaFim);
  }
}

function processarDono(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  janelaInicio: number, janelaFim: number): void {
  const esperas = esperasDeHitl(eventos[0]?.thread ?? '', eventos);
  const pedidos = new Set(esperas.map((e) => e.pedidoId));
  const aberturasPorSessao = eventos.filter((e) => (e.tipo === 'sessao_bloqueada' ||
    e.tipo === 'human_gate' && e.estado === 'prevista ao fim do bloco') && texto(e.sessionId) && instante(e.ts) !== null);
  for (const espera of esperas) {
    const abertura = eventos.find((e) => e.tipo === 'hitl_requested' && objeto(e.pedido)?.id === espera.pedidoId);
    if (!abertura) continue;
    consumidos.add(abertura);
    const fim = espera.fimMs ?? janelaFim;
    const unidade = `dono:${espera.thread}:${espera.pedidoId}`;
    if (fim > espera.inicioMs) adicionarIntervalo(destinos, {
      id: idDoDestino('intervalo', espera.thread, espera.pedidoId), unidade, thread: espera.thread, motivo: 'dono',
      fonte: 'ledger:hitl_requested', eventId: texto(abertura.eventId),
    }, espera.inicioMs, fim, janelaInicio, janelaFim);
    else if (naJanela(espera.inicioMs, janelaInicio, janelaFim)) destinos.fatosSemIntervalo.push({
      id: idDoDestino('fato-zero', espera.thread, espera.pedidoId), unidade, thread: espera.thread, motivo: 'dono',
      em: iso(espera.inicioMs), fonte: 'ledger:hitl_requested',
    });
  }
  for (const e of eventos) {
    if (e.tipo === 'hitl_requested') {
      if (consumidos.has(e)) continue;
      consumidos.add(e);
      const pedido = objeto(e.pedido);
      if (pedido?.contrato === 'ork.hitl/v2' && pedido.classe === 'decidido') {
        adicionarExclusao(destinos, e, 'decisao_sem_espera', 'ciclo', janelaInicio, janelaFim);
      } else adicionarLacunaPontual(destinos, e, 'dono_sem_par', 'dono', janelaInicio, janelaFim);
      continue;
    }
    if (e.tipo === 'gate_blocked' && ['human.pending', 'runtime.workspace-untrusted', 'runtime.consent-pending'].includes(String(e.motivo))) {
      consumidos.add(e);
      if (texto(e.pedidoId) && pedidos.has(String(e.pedidoId))) {
        adicionarExclusao(destinos, e, 'duplicata_dono_consolidada', 'ciclo', janelaInicio, janelaFim);
      } else adicionarLacunaPontual(destinos, e, 'dono_sem_par', 'dono', janelaInicio, janelaFim);
      continue;
    }
    if (['session_answered', 'sessao_destravada'].includes(e.tipo) || e.tipo === 'human_gate' &&
      ['aprovado', 'recusado', 'aguardando'].includes(String(e.estado))) {
      consumidos.add(e);
      const fechamento = instante(e.ts);
      const sessao = texto(e.sessionId);
      const correlacionado = Boolean(texto(e.pedidoId) && pedidos.has(String(e.pedidoId)) || sessao &&
        fechamento !== null && aberturasPorSessao.some((abertura) => texto(abertura.sessionId) === sessao &&
          instante(abertura.ts)! <= fechamento));
      if (correlacionado) adicionarExclusao(destinos, e, 'fecho_dono_consumido', 'ciclo', janelaInicio, janelaFim);
      else adicionarLacunaPontual(destinos, e, 'fecho_dono_sem_abertura', 'dono', janelaInicio, janelaFim);
      continue;
    }
    if (e.tipo === 'sessao_bloqueada' || e.tipo === 'human_gate' && e.estado === 'prevista ao fim do bloco') {
      consumidos.add(e);
      adicionarLacunaPontual(destinos, e, 'dono_sem_par', 'dono', janelaInicio, janelaFim);
    } else if (e.tipo === 'human_gate') {
      consumidos.add(e);
      adicionarLacunaPontual(destinos, e, 'human_gate_estado_sem_contrato', 'dono', janelaInicio, janelaFim);
    }
  }
}

function processarFilaPesada(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  janelaInicio: number, janelaFim: number): void {
  for (const e of eventos.filter((x) => x.tipo === 'verify_run' || x.tipo === 'baseline_recorded')) {
    consumidos.add(e);
    const fila = objeto(e.filaPesada);
    if (!fila) {
      adicionarLacunaPontual(destinos, e, e.tipo === 'baseline_recorded'
        ? 'vaga_pesada_baseline_sem_fonte' : 'vaga_pesada_verify_sem_fonte', 'vaga pesada', janelaInicio, janelaFim);
      continue;
    }
    const situacao = texto(fila.situacao), espera = numero(fila.esperouMs), em = instante(e.ts);
    const unidade = `vaga:${e.thread}:${chaveEstavel(e)}`;
    if (em === null || espera === null || espera < 0) {
      adicionarLacunaPontual(destinos, e, 'vaga_pesada_fonte_invalida', 'vaga pesada', janelaInicio, janelaFim);
      continue;
    }
    if (espera === 0 && ['adquirida', 'reentrada', 'desligada', 'sem-kernel'].includes(String(situacao))) {
      if (naJanela(em, janelaInicio, janelaFim)) destinos.fatosSemIntervalo.push({
        id: idDoDestino('fato-zero', e.thread, chaveEstavel(e)), unidade, thread: e.thread, motivo: 'vaga pesada',
        em: e.ts, fonte: `ledger:${e.tipo}`,
      });
      continue;
    }
    const duracao = numero(e.duracaoMs);
    if (situacao !== 'adquirida' || espera <= 0 || duracao === null || duracao < 0) {
      adicionarLacunaPontual(destinos, e, 'vaga_pesada_fonte_invalida', 'vaga pesada', janelaInicio, janelaFim);
      continue;
    }
    adicionarIntervalo(destinos, { id: idDoDestino('intervalo', e.thread, chaveEstavel(e)), unidade,
      thread: e.thread, motivo: 'vaga pesada', fonte: `ledger:${e.tipo}`, eventId: texto(e.eventId),
    }, em - duracao - espera, em - duracao, janelaInicio, janelaFim);
  }
}

function processarDuplicatasLegadas(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  janelaInicio: number, janelaFim: number): void {
  const waits = eventos.filter((e) => e.tipo === 'phase_wait');
  const leases = eventos.filter((e) => e.tipo === 'lease_queued');
  for (const wait of waits) {
    const lease = leases.find((e) => !consumidos.has(e) && parLegado(wait, e));
    if (!lease) continue;
    consumidos.add(lease);
    adicionarExclusao(destinos, lease, 'duplicata_legada_consolidada', 'ciclo', janelaInicio, janelaFim);
  }
}

function processarGate(evento: EventoLedger, destinos: Destinos, inicio: number, fim: number): void {
  if (!motivoValido(evento.motivo)) {
    adicionarLacunaPontual(destinos, evento, 'motivo_nao_ratificado', null, inicio, fim, texto(evento.motivo));
    return;
  }
  const regra = REGRAS_DE_MOTIVO[evento.motivo];
  if (regra.destino === 'qualidade_politica_ou_protocolo') {
    adicionarExclusao(destinos, evento, 'gate_de_qualidade_politica_ou_protocolo', 'evidência', inicio, fim);
  } else if (regra.destino === 'ci_incompleta') {
    adicionarLacunaPontual(destinos, evento, 'ci_transicao_incompleta', 'CI', inicio, fim);
  } else if (regra.destino === 'maquina_incompleta') {
    adicionarLacunaPontual(destinos, evento, 'maquina_historico_incompleto', 'máquina fora', inicio, fim);
  } else if (regra.destino === 'motivo_nao_ratificado') {
    adicionarLacunaPontual(destinos, evento, 'motivo_nao_ratificado', null, inicio, fim, String(evento.motivo));
  } else if (regra.destino === 'dono') {
    adicionarLacunaPontual(destinos, evento, 'dono_sem_par', 'dono', inicio, fim);
  } else {
    adicionarLacunaPontual(destinos, evento, 'cota_correlacao_ausente', 'cota', inicio, fim);
  }
}

function processarRestante(eventos: readonly EventoLedger[], consumidos: Set<EventoLedger>, destinos: Destinos,
  inicio: number, fim: number): void {
  const gates = eventos.filter((e) => e.tipo === 'gate_blocked');
  for (const e of eventos) {
    if (consumidos.has(e)) continue;
    if (e.tipo === 'phase_result' &&
        (e.pedidoConducao as { executor?: { tipo?: unknown } } | undefined)?.executor?.tipo === 'nucleo') {
      adicionarExclusao(destinos, e, 'resultado_de_pedido_correlacionado', 'ciclo', inicio, fim);
      continue;
    }
    if (e.tipo === 'ledger_corrupted') {
      consumidos.add(e);
      destinos.lacunas.push({ id: idDoDestino('lacuna', e.thread || 'global', String(e.linha ?? chaveEstavel(e))),
        codigo: 'ledger_corrompido_sem_classificacao', motivo: null, thread: e.thread,
        fonte: 'ledger:ledger_corrupted', inicio: null, fim: null, tipoOriginal: 'ledger_corrupted' });
      continue;
    }
    if (ehEnsaio(e)) {
      consumidos.add(e); adicionarExclusao(destinos, e, 'ensaio_sem_efeito_operacional', 'ciclo', inicio, fim); continue;
    }
    if (e.tipo === 'ship_blocked') {
      consumidos.add(e);
      const gemeo = gates.some((g) => {
        const tentativa = texto(e.tentativa), gateEventId = texto(e.gateEventId);
        return g.motivo === e.motivo && (tentativa !== null && texto(g.tentativa) === tentativa ||
          gateEventId !== null && texto(g.eventId) === gateEventId);
      });
      if (gemeo) adicionarExclusao(destinos, e, 'duplicata_gate_consolidada', 'ciclo', inicio, fim);
      else processarGate(e, destinos, inicio, fim);
      continue;
    }
    if (['gate_blocked', 'slot_refused', 'phase_wait', 'lease_queued'].includes(e.tipo)) {
      consumidos.add(e); processarGate(e, destinos, inicio, fim); continue;
    }
    if (e.tipo === 'runtime_quota_detected') {
      consumidos.add(e); adicionarExclusao(destinos, e, 'deteccao_sem_bloqueio', 'ciclo', inicio, fim); continue;
    }
    const vizinhos: Record<string, string> = {
      retry_planned: 'plano_ou_escalacao_sem_nova_espera', retry_escalated: 'plano_ou_escalacao_sem_nova_espera',
      lease_acquired: 'fecho_lease_sem_nova_espera', lease_dequeued: 'fecho_fila_sem_nova_espera',
      conducao_recusada: 'resultado_instantaneo_sem_intervalo', phase_dispatch_failed: 'resultado_instantaneo_sem_intervalo',
      sessao_morta: 'terminal_sessao_sem_nova_espera',
    };
    if (vizinhos[e.tipo]) {
      consumidos.add(e); adicionarExclusao(destinos, e, vizinhos[e.tipo], 'ciclo', inicio, fim); continue;
    }
    if (Object.hasOwn(REGRAS_DE_TIPO_CANONICO, e.tipo)) {
      consumidos.add(e); adicionarExclusao(destinos, e, 'evento_canonico_sem_semantica_de_espera',
        REGRAS_DE_TIPO_CANONICO[e.tipo as TipoCanonico], inicio, fim); continue;
    }
    if (TIPOS_EXPLICITOS.has(e.tipo)) {
      consumidos.add(e); adicionarExclusao(destinos, e, 'evento_explicito_sem_nova_espera', 'ciclo', inicio, fim); continue;
    }
    consumidos.add(e); adicionarExclusao(destinos, e, 'tipo_fora_catalogo_sem_contrato_de_espera', 'ciclo', inicio, fim);
  }
}

function ordenarDestinos(destinos: Destinos): void {
  destinos.intervalos.sort((a, b) => a.inicio.localeCompare(b.inicio) || a.fim.localeCompare(b.fim) || a.id.localeCompare(b.id));
  destinos.fatosSemIntervalo.sort((a, b) => a.em.localeCompare(b.em) || a.id.localeCompare(b.id));
  destinos.lacunas.sort((a, b) => (a.inicio ?? '').localeCompare(b.inicio ?? '') || a.id.localeCompare(b.id));
  const agrupadas = new Map<string, ExclusaoDoFluxo>();
  for (const exclusao of destinos.exclusoes) {
    const chave = JSON.stringify([exclusao.thread, exclusao.codigo, exclusao.fonte,
      exclusao.tipoOriginal, exclusao.categoria]);
    const atual = agrupadas.get(chave);
    if (atual) atual.quantidade += exclusao.quantidade;
    else agrupadas.set(chave, { ...exclusao,
      id: idDoDestino('exclusao', exclusao.thread, exclusao.tipoOriginal, exclusao.codigo) });
  }
  destinos.exclusoes = [...agrupadas.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Segmenta intervalos normalizados sem contar sobreposicao duas vezes. */
export function segmentarIntervalos(intervalos: readonly IntervaloConfirmado[], janela: JanelaDoFluxo): SegmentoDoFluxo[] {
  const inicio = instante(janela.inicio), fim = instante(janela.fim);
  if (inicio === null || fim === null || fim < inicio) throw new Error('fluxo-do-item: janela inválida');
  const validos = intervalos.map((intervalo) => ({ intervalo, abertura: instante(intervalo.abertura),
    inicio: instante(intervalo.inicio), fim: instante(intervalo.fim) }))
    .filter((x): x is { intervalo: IntervaloConfirmado; abertura: number; inicio: number; fim: number } =>
      x.abertura !== null && x.inicio !== null && x.fim !== null && x.fim > x.inicio &&
      sobrepoe(x.inicio, x.fim, inicio, fim));
  const limites = [...new Set(validos.flatMap((x) => [Math.max(inicio, x.inicio), Math.min(fim, x.fim)]))].sort((a, b) => a - b);
  const segmentos: SegmentoDoFluxo[] = [];
  for (let i = 0; i < limites.length - 1; i++) {
    const a = limites[i], b = limites[i + 1];
    const ativos = validos.filter((x) => x.inicio <= a && x.fim >= b).sort((x, y) =>
      x.abertura - y.abertura || PRIORIDADE[x.intervalo.motivo] - PRIORIDADE[y.intervalo.motivo] ||
      (x.intervalo.eventId ?? x.intervalo.id).localeCompare(y.intervalo.eventId ?? y.intervalo.id));
    if (!ativos.length || b <= a) continue;
    const primario = ativos[0].intervalo.motivo;
    const motivos = [...new Set(ativos.map((x) => x.intervalo.motivo).filter((motivo) => motivo !== primario))]
      .sort((x, y) => PRIORIDADE[x] - PRIORIDADE[y]);
    segmentos.push({ inicio: iso(a), fim: iso(b), duracaoMs: b - a, motivoPrimario: ativos[0].intervalo.motivo,
      intervaloPrimario: ativos[0].intervalo.id,
      motivos, intervalos: ativos.map((x) => x.intervalo.id).sort() });
  }
  return segmentos;
}

function cobertura(destinos: Destinos): CoberturaDoFluxo {
  const porMotivo = {} as Record<MotivoDeEspera, CoberturaDoMotivo>;
  let elegiveisTotal = 0, usadosTotal = 0;
  for (const motivo of MOTIVOS_DE_ESPERA) {
    if (!MOTIVOS_COM_DENOMINADOR.has(motivo)) {
      porMotivo[motivo] = { estado: 'desconhecida', elegiveis: null, usados: null, razao: null };
      continue;
    }
    const unidades = new Set(destinos.intervalos.filter((x) => x.motivo === motivo).map((x) => x.unidade));
    for (const fato of destinos.fatosSemIntervalo.filter((x) => x.motivo === motivo)) unidades.add(fato.unidade);
    const lacunas = destinos.lacunas.filter((x) => x.motivo === motivo).length;
    const usados = unidades.size, elegiveis = usados + lacunas;
    porMotivo[motivo] = elegiveis === 0
      ? { estado: 'sem_fatos_elegiveis', elegiveis: 0, usados: 0, razao: null }
      : { estado: 'calculada', elegiveis, usados, razao: usados / elegiveis };
    elegiveisTotal += elegiveis; usadosTotal += usados;
  }
  const semMotivo = destinos.lacunas.filter((x) => x.motivo === null && x.inicio !== null &&
    !['ledger_corrompido_sem_classificacao', 'thread_sem_item', 'reserva_sem_item', 'item_divergente'].includes(x.codigo)).length;
  elegiveisTotal += semMotivo;
  return {
    porMotivo,
    total: elegiveisTotal === 0
      ? { estado: 'sem_fatos_elegiveis', elegiveis: 0, usados: 0, razao: null }
      : { estado: 'calculada', elegiveis: elegiveisTotal, usados: usadosTotal, razao: usadosTotal / elegiveisTotal },
    motivosDesconhecidos: ['CI', 'máquina fora'], lacunasSemMotivo: semMotivo,
  };
}

/** Funcao pura principal da F1. */
export function derivarFluxoDoItem(entrada: EntradaDoFluxo): ResultadoDoFluxo {
  conferirTabelaDeMotivos();
  const { inicio, fim } = conferirEntrada(entrada);
  const destinos: Destinos = { intervalos: [], fatosSemIntervalo: [], lacunas: [], exclusoes: [] };
  const threads = [...new Set(entrada.fontes.map((f) => f.thread))].sort();
  const vinculos = entrada.fontes.map((fonte) => ({ thread: fonte.thread,
    fonte: fonte.vinculo ?? 'entrada:direta' })).sort((a, b) => a.thread.localeCompare(b.thread));
  for (const fonte of [...entrada.fontes].sort((a, b) => a.thread.localeCompare(b.thread))) {
    const eventos = fonte.eventos.map((e) => e.thread ? e : { ...e, thread: fonte.thread }).sort(compararEventos);
    const consumidos = new Set<EventoLedger>();
    for (const e of eventos.filter(ehEnsaio)) {
      consumidos.add(e); adicionarExclusao(destinos, e, 'ensaio_sem_efeito_operacional', 'ciclo', inicio, fim);
    }
    processarDono(eventos.filter((e) => !consumidos.has(e)), consumidos, destinos, inicio, fim);
    processarCotaDaConta(eventos.filter((e) => !consumidos.has(e)), consumidos, destinos, inicio, fim);
    processarFilaDeCota(eventos.filter((e) => !consumidos.has(e)), consumidos, destinos, inicio, fim);
    processarFilaPesada(eventos.filter((e) => !consumidos.has(e)), consumidos, destinos, inicio, fim);
    processarDuplicatasLegadas(eventos.filter((e) => !consumidos.has(e)), consumidos, destinos, inicio, fim);
    processarRestante(eventos, consumidos, destinos, inicio, fim);
  }
  for (const motivo of ['CI', 'máquina fora'] as const) {
    destinos.lacunas.push({ id: `lacuna:cobertura:${motivo}`, codigo: 'cobertura_denominador_desconhecido',
      motivo, thread: '', fonte: 'contrato:ork.fluxo-do-item/v1', inicio: null, fim: null, tipoOriginal: null });
  }
  ordenarDestinos(destinos);
  const segmentos = segmentarIntervalos(destinos.intervalos, entrada.janela);
  const porMotivoMs = Object.fromEntries(MOTIVOS_DE_ESPERA.map((motivo) => [motivo,
    segmentos.filter((s) => s.motivoPrimario === motivo).reduce((soma, s) => soma + s.duracaoMs, 0)])) as
      Record<MotivoDeEspera, number>;
  return {
    contrato: 'ork.fluxo-do-item/v1', versao: 1, item: entrada.item, janela: { ...entrada.janela },
    totalMs: segmentos.reduce((soma, segmento) => soma + segmento.duracaoMs, 0), porMotivoMs, segmentos,
    ...destinos, cobertura: cobertura(destinos), threads, vinculos,
    funcoes: { F2: 'indisponível', F3: 'indisponível', F4: 'indisponível', F5: 'indisponível',
      F6: 'indisponível', F7: 'indisponível', F8: 'indisponível' },
  };
}

const TIPOS_DE_ABERTURA_OU_FECHO = new Set([
  'hitl_requested', 'human_gate', 'session_answered', 'sessao_bloqueada', 'sessao_destravada',
  'gate_blocked', 'slot_refused', 'rate_limit_queued', 'rate_limit_resumed', 'verify_run',
  'baseline_recorded', 'phase_wait', 'lease_queued', 'ship_blocked', 'runtime_account_exhausted',
]);
const TIPOS_DE_RESERVA = new Set(['roadmap_reserva_liberada', 'roadmap_reserva_pendente']);

function milissegundos(agora: string | number | Date | undefined): number {
  const valor = agora === undefined ? Date.now() : agora instanceof Date ? agora.getTime()
    : typeof agora === 'number' ? agora : Date.parse(agora);
  if (!Number.isFinite(valor)) throw new Error('fluxo-do-item: relógio inválido');
  return valor;
}

/** A semana corrente começa na segunda-feira à meia-noite no fuso do dono. */
export function janelaDaSemanaCorrente(opcoes: OpcoesDaConsultaDoFluxo = {}): JanelaDoFluxo {
  const fim = milissegundos(opcoes.agora);
  const fuso = opcoes.fuso ?? fusoDoDono().fuso;
  const local = partesLocais(fim, fuso);
  const diaLocal = new Date(Date.UTC(Number(local.ano), Number(local.mes) - 1, Number(local.dia)));
  const distanciaDaSegunda = (diaLocal.getUTCDay() + 6) % 7;
  diaLocal.setUTCDate(diaLocal.getUTCDate() - distanciaDaSegunda);
  const inicio = instanteNoFuso(diaLocal.getUTCFullYear(), diaLocal.getUTCMonth() + 1,
    diaLocal.getUTCDate(), 0, 0, fuso);
  if (!Number.isFinite(inicio) || inicio > fim) throw new Error('fluxo-do-item: janela semanal inválida');
  return { inicio: iso(inicio), fim: iso(fim) };
}

function fatoDeAberturaOuFechoNaJanela(eventos: readonly EventoLedger[], janela: JanelaDoFluxo): EventoLedger | null {
  const inicio = instante(janela.inicio)!, fim = instante(janela.fim)!;
  return eventos.filter((evento) => !ehEnsaio(evento) && TIPOS_DE_ABERTURA_OU_FECHO.has(evento.tipo) &&
    naJanela(instante(evento.ts), inicio, fim)).sort(compararEventos)[0] ?? null;
}

type CodigoDeVinculo = 'thread_sem_item' | 'reserva_sem_item' | 'item_divergente';
interface VinculoDoFluxo { item: string | null; lacuna: CodigoDeVinculo | null; fonte: string }

function resolverVinculo(thread: Pick<Thread, 'roadmap'>, eventos: readonly EventoLedger[]): VinculoDoFluxo {
  const reservas = eventos.filter((evento) => TIPOS_DE_RESERVA.has(evento.tipo));
  const itens = [...new Set(reservas.map((evento) => texto(evento.item)).filter((item): item is string => item !== null))].sort();
  const roadmap = texto(thread.roadmap);
  if (roadmap) {
    if (itens.some((item) => item !== roadmap)) {
      return { item: null, lacuna: 'item_divergente', fonte: 'thread:roadmap+ledger:reserva' };
    }
    return { item: roadmap, lacuna: null, fonte: 'thread:roadmap' };
  }
  if (reservas.some((evento) => texto(evento.item) === null)) {
    return { item: null, lacuna: 'reserva_sem_item', fonte: 'ledger:reserva' };
  }
  if (itens.length > 1) return { item: null, lacuna: 'item_divergente', fonte: 'ledger:reserva' };
  if (itens.length === 1) return { item: itens[0], lacuna: null, fonte: 'ledger:reserva' };
  return { item: null, lacuna: 'thread_sem_item', fonte: 'thread:roadmap' };
}

function lacunaGlobal(thread: string, codigo: CodigoDeVinculo, fonte: string, fato: EventoLedger): LacunaDoFluxo {
  return {
    id: `lacuna:${thread}:${codigo}`,
    codigo,
    motivo: null,
    thread,
    fonte,
    inicio: fato.ts,
    fim: fato.ts,
    tipoOriginal: fato.tipo,
  };
}

function lacunaGlobalDeLedger(thread: string, fato: EventoLedger): LacunaDoFluxo {
  return {
    id: `lacuna:${thread}:ledger-corrompido:${String(fato.linha ?? 'sem-linha')}`,
    codigo: 'ledger_corrompido_sem_classificacao', motivo: null, thread,
    fonte: 'ledger:ledger_corrupted', inicio: null, fim: null, tipoOriginal: 'ledger_corrupted',
  };
}

/**
 * Adaptador de leitura da F1. A ponta atual das reservas não participa: o vínculo vem
 * de thread.json e, como fallback, dos eventos duráveis no ledger da própria thread.
 */
export function consultarFluxoDosItens(raiz: string, opcoes: OpcoesDaConsultaDoFluxo = {}): ConsultaDoFluxo {
  const janela = opcoes.janela ? { ...opcoes.janela } : janelaDaSemanaCorrente(opcoes);
  const inicio = instante(janela.inicio), fim = instante(janela.fim);
  if (inicio === null || fim === null || fim < inicio) throw new Error('fluxo-do-item: janela inválida');
  const porItem = new Map<string, FonteDoFluxo[]>();
  const lacunasGlobais: LacunaDoFluxo[] = [];
  for (const id of listarIds(raiz)) {
    const thread = lerThread(raiz, id);
    const lidos = lerLedger(dirThread(raiz, id));
    const corrompidos = lidos.filter((evento) => evento.tipo === 'ledger_corrupted');
    for (const evento of corrompidos) lacunasGlobais.push(lacunaGlobalDeLedger(id, evento));
    const eventos = lidos.filter((evento) => evento.tipo !== 'ledger_corrupted');
    const vinculo = resolverVinculo(thread, eventos);
    if (vinculo.item) {
      const fontes = porItem.get(vinculo.item) ?? [];
      fontes.push({ thread: id, eventos, vinculo: vinculo.fonte });
      porItem.set(vinculo.item, fontes);
      continue;
    }
    const fato = fatoDeAberturaOuFechoNaJanela(eventos, janela);
    if (vinculo.lacuna && fato) lacunasGlobais.push(lacunaGlobal(id, vinculo.lacuna, vinculo.fonte, fato));
  }
  const itens = [...porItem].sort(([a], [b]) => a.localeCompare(b))
    .map(([item, fontes]) => derivarFluxoDoItem({ item, janela, fontes }));
  lacunasGlobais.sort((a, b) => a.codigo.localeCompare(b.codigo) || a.thread.localeCompare(b.thread));
  return { contrato: 'ork.consulta-fluxo/v1', versao: 1, janela, itens, lacunasGlobais };
}

/** JSON e texto recebem exatamente o mesmo objeto derivado. */
export function representarConsultaDoFluxoJson(consulta: ConsultaDoFluxo): string {
  return JSON.stringify(consulta, null, 2);
}

/**
 * O texto é função só da consulta, do fuso do dono e do locale: o ano das datas é omitido pelo instante da consulta
 * (o fim da janela), nunca pelo relógio de quem imprime (B2 do CHECK do GO da F1).
 */
export function representarConsultaDoFluxoTexto(consulta: ConsultaDoFluxo): string {
  const l = msg().roadmap.fluxo;
  const fuso = fusoDoDono().fuso;
  const horario = (valor: string) => formatarDataHora(valor, { fuso, agora: consulta.janela.fim });
  const duracao = (ms: number) => duracaoCurta(Math.ceil(ms / 60_000));
  const linhas = [l.titulo, l.janela(horario(consulta.janela.inicio), horario(consulta.janela.fim)),
    legendaDoFuso(fuso, consulta.janela.fim)];
  if (!consulta.itens.length) linhas.push(l.semItens);
  for (const item of consulta.itens) {
    linhas.push('', l.item(item.item), l.total(duracao(item.totalMs)));
    for (const motivo of MOTIVOS_DE_ESPERA) {
      const valor = item.cobertura.porMotivo[motivo].estado === 'desconhecida'
        ? l.semDenominador : duracao(item.porMotivoMs[motivo]);
      linhas.push(l.motivo(motivo, valor));
    }
    for (const segmento of item.segmentos) {
      linhas.push(l.segmento(horario(segmento.inicio), horario(segmento.fim), duracao(segmento.duracaoMs),
        segmento.motivoPrimario, segmento.motivos.join(', ') || l.semConcorrentes));
    }
    for (const motivo of MOTIVOS_DE_ESPERA) {
      const coberturaDoMotivo = item.cobertura.porMotivo[motivo];
      linhas.push(l.cobertura(motivo, coberturaDoMotivo.estado, coberturaDoMotivo.usados,
        coberturaDoMotivo.elegiveis));
    }
    // S3 do CHECK do GO: a linha da lacuna traz o motivo, quando há, como o JSON.
    for (const lacuna of item.lacunas) linhas.push(l.lacuna(lacuna.codigo, lacuna.fonte, lacuna.motivo));
    linhas.push(l.threads(item.threads.join(', ')));
    for (const vinculo of item.vinculos) linhas.push(l.vinculo(vinculo.thread, vinculo.fonte));
    linhas.push(l.indisponiveis(Object.entries(item.funcoes).map(([funcao, estado]) => `${funcao}: ${estado}`).join(', ')));
  }
  if (consulta.lacunasGlobais.length) {
    linhas.push('', l.lacunasGlobais);
    for (const lacuna of consulta.lacunasGlobais) linhas.push(l.lacuna(lacuna.codigo, lacuna.fonte, lacuna.motivo));
  }
  return linhas.join('\n');
}
