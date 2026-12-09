/**
 * Claims: o protocolo de alegacoes verificaveis (bloco B1).
 *
 * Uma fase nao "diz" que algo funciona: ela registra uma CLAIM com o comando que a
 * comprova, e o `ork verify` reexecuta esse comando no HEAD real. Self-report nao vale
 * como evidencia em nenhum modo de conducao.
 *
 * O caso EvoJ6 (alegacao negativa falsa que passou batido) e tratado aqui na origem:
 * alegacao negativa ou absoluta ("nenhum", "zero", "sempre", "nunca") SEM comando de
 * verificacao reprova no gate, porque nao existe como comprova-la depois.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from './ledger';
import { carregarManifesto } from './manifest';
import { efeitoDecisorioDaCausa } from './check-agil';
import { cicloSemCheck, validarProvaSemCheck } from './prova-minima';
import { dirThread, gravarThread, lerThread } from './thread';
import { Claim, DependenciaExternaDaClaim, Fase, ResultadoDeComando } from './types';
import { avaliarPolicies, avisos, policyDeProvaLocal, ViolacaoDePolicy } from './policies';
import { commitReal, cwdDaThread, executar, impressaoDosComandos, TIMEOUT_VERIFY_MS } from './verify';
import { agora, anexarJsonl, lerJsonl, proximoIdSequencial, tabela } from './util';
import { analisarComandos, linhaDoLintDeClaim, regraFatalDeClaim, REGRAS_DO_LINT_DE_CLAIM } from './claim-lint';
import { ErroDoCatalogo, Montador, msg } from './locale';
import { registrarGateBloqueado } from './gates';
import { redigirSegredos } from './hitl';
import { criarRodadaDeSaida } from './executor-do-verify';

/** Caminho do `claims.jsonl` da thread (append-only, como o ledger). */
export function caminhoClaims(raiz: string, threadId: string): string {
  return path.join(dirThread(raiz, threadId), 'claims.jsonl');
}

/** Le as claims da thread (armazem JSONL: a ultima gravacao de um id vence). */
export function lerClaims(raiz: string, threadId: string): Claim[] {
  return lerJsonl<Claim>(caminhoClaims(raiz, threadId));
}

/** Proximo id sequencial (`C1`, `C2`, ...) dentro da thread. */
export function proximoIdDeClaim(claims: Claim[]): string {
  return proximoIdSequencial(claims.map((c) => c.id), 'C');
}

/** Palavras que tornam uma alegacao negativa ou absoluta, portanto nao auditavel a olho. */
const TERMOS_ABSOLUTOS = [
  'nenhum',
  'nenhuma',
  'nunca',
  'sempre',
  'zero',
  'todos',
  'todas',
  'nao ha',
  'nao existe',
  'nao resta',
  'sem nenhum',
  '100%',
  'totalmente',
  'completamente',
];

/** A alegacao e negativa/absoluta (exige comando de verificacao)? */
export function ehAlegacaoNegativa(texto: string): boolean {
  const normalizado = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return TERMOS_ABSOLUTOS.some((t) => normalizado.includes(t));
}

/**
 * Monta a claim a partir dos dados brutos, SEM tocar em disco.
 *
 * E aqui que mora a regra de construcao de uma alegacao: quem e negativa/absoluta, e que
 * uma alegacao sem comando ja nasce `nao-verificavel`. A funcao e pura de proposito: o
 * auditor periodico do bloco B5 registra achados com esta MESMA regra, sem reimplementa-la
 * e sem afrouxa-la (o auditor tambem nao tem direito a self-report).
 */
export function montarClaim(entrada: {
  id: string;
  /** Dono da alegacao: a thread, ou a rodada de auditoria que a produziu. */
  dono: string;
  fase: Fase | null;
  arquivo: string;
  alegacao: string;
  verificar?: string[];
  dependenciasExternas?: DependenciaExternaDaClaim[];
  /** I-43: `nucleo.doneWhen` quando a claim veio de um criterio de pronto da thread. */
  origem?: Claim['origem'];
  /** Ramo-base vindo do manifesto do projeto; ausente em montagens puras sem projeto. */
  ramoBase?: string;
}): Claim {
  const verificar = (entrada.verificar ?? []).filter((c) => c.trim() !== '');
  const dependenciasExternas = [...new Set(entrada.dependenciasExternas ?? [])].sort();
  if (dependenciasExternas.some((d) => d !== 'rede' && d !== 'relogio')) {
    throw new Error('claim.dependencia-externa-invalida: use rede ou relogio');
  }
  return {
    id: entrada.id,
    thread: entrada.dono,
    fase: entrada.fase,
    arquivo: entrada.arquivo,
    alegacao: entrada.alegacao.trim(),
    negativa: ehAlegacaoNegativa(entrada.alegacao),
    verificar,
    ...(dependenciasExternas.length ? { dependenciasExternas } : {}),
    criadoEm: agora(),
    estado: verificar.length > 0 ? 'pendente' : 'nao-verificavel',
    ...(entrada.origem ? { origem: entrada.origem } : {}),
    // I-53 (RM-037, P6): a mesma regra para CLI, MCP, cenarios e auditor, porque todos passam aqui.
    lint: analisarComandos(verificar, entrada.ramoBase),
    // RM-079 F2 (D7): achado vazio nao informa quais regras foram avaliadas; a marca explicita informa.
    regrasDoLint: [...REGRAS_DO_LINT_DE_CLAIM],
  };
}

/** Grava uma claim no `claims.jsonl` (append-only). */
export function gravarClaim(raiz: string, claim: Claim): void {
  anexarJsonl(caminhoClaims(raiz, claim.thread), claim);
}

export interface OpcoesDeClaim {
  arquivo: string;
  alegacao: string;
  /** Comandos que reexecutam a alegacao. Vazio deixa a claim nao verificavel. */
  verificar?: string[];
  /** RM-078: rede/relogio tornam o recibo dependente de nova execucao depois de GO sem mudanca. */
  dependenciasExternas?: DependenciaExternaDaClaim[];
  fase?: Fase | null;
  /** I-43: `nucleo.doneWhen` quando o nucleo registra um criterio de pronto. */
  origem?: Claim['origem'];
  /** RM-008 (B8): executor da conferencia local (o do verify; injetavel no teste). */
  executarProva?: (nome: string, comando: string, cwd: string, prazoMs: number) => ResultadoDeComando;
  /**
   * Suspeitas da revisao de 03/10: o registro pelo MCP (`ork_claim_add`, "Nao executa comandos") nunca
   * roda o texto da claim; a prova dele e o `ork_verify`, no sandbox.
   */
  semProvaLocal?: boolean;
  /** RM-111: identidade autenticada do despacho que registrou a claim pelo MCP. */
  despacho?: string | null;
}

/** A claim registrada e, com a policy de prova local declarada, os avisos dela (fora do claims.jsonl). */
export type ClaimRegistrada = Claim & { avisosDePolicy?: ViolacaoDePolicy[] };

/** I-42 (D5): a suite inteira do manifesto, que um ciclo sem CHECK nao roda como prova. */
function comandoDeTesteDoManifesto(raiz: string): string | undefined {
  return carregarManifesto(raiz)?.manifesto.verify.test;
}

/** `ork claims add`: registra a alegacao e a lista no `thread.json` e no ledger. */
export function adicionarClaim(raiz: string, threadId: string, opcoes: OpcoesDeClaim): ClaimRegistrada {
  const thread = lerThread(raiz, threadId);
  const ramoBase = carregarManifesto(raiz)?.manifesto.worktree.base_branch;
  if (cicloSemCheck(thread)) validarProvaSemCheck(opcoes.verificar ?? [], comandoDeTesteDoManifesto(raiz));
  const existentes = lerClaims(raiz, threadId);
  const claim = montarClaim({
    id: proximoIdDeClaim(existentes),
    dono: threadId,
    fase: opcoes.fase ?? thread.faseAtual,
    arquivo: opcoes.arquivo,
    alegacao: opcoes.alegacao,
    verificar: opcoes.verificar,
    dependenciasExternas: opcoes.dependenciasExternas,
    origem: opcoes.origem,
    ramoBase,
  });
  const recusas = (claim.lint ?? []).filter((a) => regraFatalDeClaim(a.regra));
  if (recusas.length > 0) {
    throw new ErroDoCatalogo((m) => m.claims.lintRecusado(
      recusas.map((a) => `claims.lint.${a.regra}: ${linhaDoLintDeClaim(claim.id, a)}`).join('\n  ')));
  }
  const negativa = claim.negativa;
  const verificar = claim.verificar;
  gravarClaim(raiz, claim);

  thread.claims = [...new Set([...(thread.claims ?? []), claim.id])];
  gravarThread(raiz, thread);

  registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.claimRegistrada, {
    claim: claim.id,
    fase: claim.fase,
    arquivo: claim.arquivo,
    alegacao: claim.alegacao,
    negativa,
    verificar,
    ...(claim.dependenciasExternas?.length ? { dependenciasExternas: claim.dependenciasExternas } : {}),
    estado: claim.estado,
    ...(claim.lint?.length ? { lint: claim.lint.map((a) => a.regra) } : {}),
    ...(opcoes.despacho ? { despacho: opcoes.despacho } : {}),
  });
  const avisosDePolicy = opcoes.semProvaLocal ? [] : conferirProvaLocal(raiz, thread, claim, opcoes.executarProva ?? executar);
  return avisosDePolicy.length ? { ...claim, avisosDePolicy } : claim;
}

/**
 * RM-008 (B8): com `claim_sem_prova_local` (ou `claims_failed`) declarada, o registro roda o comando da
 * claim uma vez, na worktree da thread e no prazo do verify. A claim ja entrou: reprovacao ou estouro
 * so gravam `policy_warn` no ledger e voltam como aviso. Sem a policy, nada roda.
 */
function conferirProvaLocal(raiz: string, thread: ReturnType<typeof lerThread>, claim: Claim,
  executarProva: NonNullable<OpcoesDeClaim['executarProva']>): ViolacaoDePolicy[] {
  const carregado = carregarManifesto(raiz);
  if (!carregado || claim.verificar.length === 0 || !policyDeProvaLocal(carregado.manifesto)) return [];
  const executor = executarProva === executar
    ? executorDaProvaLocal(raiz, thread.id)
    : executarProva;
  const prazoMs = carregado.manifesto.verify.timeout_ms ?? TIMEOUT_VERIFY_MS;
  // RM-047 (P2): worktree apagada nao passa pela procedencia, porque nada roda nela; vira o aviso abaixo.
  const apagada = thread.worktree && !fs.existsSync(thread.worktree) ? thread.worktree : undefined;
  const cwd = apagada ?? cwdDaThread(raiz, thread);
  let reprovada: { comando: string; code: number; estourou: boolean; semDiretorio?: string } | undefined;
  // Suspeitas da revisao de 03/10: sem a worktree (apagada), nada roda e o aviso diz por que, sem culpar a claim.
  if (!fs.existsSync(cwd)) reprovada = { comando: claim.verificar[0], code: -1, estourou: false, semDiretorio: cwd };
  for (const comando of reprovada ? [] : claim.verificar) {
    const r = executor(`claim ${claim.id}`, comando, cwd, prazoMs);
    if (!r.ok) { reprovada = { comando, code: r.code, estourou: efeitoDecisorioDaCausa(r.causa) === 'prazo' }; break; }
  }
  if (!reprovada) return [];
  const violacoes = avisos(avaliarPolicies(carregado.manifesto, {
    gate: 'claims.add', threadId: thread.id, modo: thread.modo, fase: claim.fase ?? undefined,
    provaLocalReprovada: { claim: claim.id, ...reprovada, prazoMs },
  }));
  for (const v of violacoes) {
    registrar(dirThread(raiz, thread.id), thread.id, TIPOS_DE_EVENTO.politicaAviso, { gate: 'claims.add', claim: claim.id,
      fase: claim.fase, policy: v.policy, motivo: v.motivo, detalhe: v.detalhe, correcao: v.correcao, modo: thread.modo });
  }
  return violacoes;
}

/** A prova local abre a própria rodada apenas quando a policy realmente executará comandos. */
export function executorDaProvaLocal(raiz: string, threadId: string): NonNullable<OpcoesDeClaim['executarProva']> {
  const rodada = criarRodadaDeSaida(raiz, threadId);
  return (nome, comando, cwd, prazoMs) =>
    executar(nome, comando, cwd, prazoMs, undefined, undefined, undefined, {}, rodada);
}

/** Prefixo do arquivo das claims de criterio, para o veredito dizer de onde veio. */
export const ARQUIVO_DONEWHEN = 'thread.json#doneWhen';

/**
 * Registra os criterios de pronto da thread como CLAIMS do nucleo (I-43, D4, viga b).
 *
 * E o que torna `doneWhen` executavel sem criar uma segunda maquina de rodar comando.
 * A alternativa rejeitada em D4 era um executor proprio em `donewhen.ts`, que
 * duplicaria timeout, captura de saida, codigo de retorno e registro de evidencia,
 * tudo ja resolvido em claims e verify. Duas maquinas de executar comando divergem, e
 * a divergencia aparece como criterio que passa num lugar e falha no outro.
 *
 * A claim carrega o TEXTO do criterio na alegacao, e e por isso que o veredito do
 * `ork verify` o nomeia sem precisar de nenhum campo extra: quando ela reprova, o
 * relatorio ja diz qual criterio falhou.
 *
 * IDEMPOTENTE: registrar de novo nao duplica claim. `ork verify` roda em toda fase, e
 * uma claim por criterio POR RODADA transformaria a lista num acumulador.
 */
export function registrarCriteriosDePronto(raiz: string, threadId: string): Claim[] {
  const thread = lerThread(raiz, threadId);
  const criterios = thread.doneWhen ?? [];
  if (criterios.length === 0) return [];

  const existentes = lerClaims(raiz, threadId);
  const novas: Claim[] = [];
  for (const { criterio, comando } of criterios) {
    const alegacao = `criterio de pronto: ${criterio.trim()}`;
    const ja = existentes.find((c) => c.origem === 'nucleo.doneWhen' && c.alegacao === alegacao);
    if (ja) continue;
    novas.push(adicionarClaim(raiz, threadId, {
      arquivo: ARQUIVO_DONEWHEN,
      alegacao,
      verificar: [comando],
      origem: 'nucleo.doneWhen',
    }));
  }
  return novas;
}

/** Acha a claim pelo id, com erro acionavel quando ela nao existe. */
export function exigirClaim(raiz: string, threadId: string, claimId: string): Claim {
  const claim = lerClaims(raiz, threadId).find((c) => c.id === claimId);
  if (!claim) {
    throw new ErroDoCatalogo((m) => m.claims.naoExiste(claimId, threadId));
  }
  return claim;
}

/**
 * Anexa um comando de verificacao a uma claim ja registrada.
 *
 * E o caminho de correcao da alegacao negativa sem comando: em vez de apagar a alegacao
 * do historico, o autor declara COMO ela se comprova, e o append mais novo passa a valer.
 */
export function anexarComando(
  raiz: string,
  threadId: string,
  claimId: string,
  comando: string
): Claim {
  const claim = exigirClaim(raiz, threadId, claimId);
  const ramoBase = carregarManifesto(raiz)?.manifesto.worktree.base_branch;
  if (cicloSemCheck(lerThread(raiz, threadId))) {
    validarProvaSemCheck([...claim.verificar, comando], comandoDeTesteDoManifesto(raiz));
  }
  const atualizada: Claim = {
    ...claim,
    verificar: [...claim.verificar, comando],
    estado: 'pendente',
    // I-53/RM-079: claim marcada refaz o lint; a antiga continua sem a marca (so aviso).
    ...(claim.regrasDoLint ? { lint: analisarComandos([...claim.verificar, comando], ramoBase) } : {}),
  };
  gravarClaim(raiz, atualizada);
  registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.claimRegistrada, {
    claim: claimId,
    alteracao: 'comando de verificacao anexado',
    verificar: atualizada.verificar,
    estado: atualizada.estado,
  });
  return atualizada;
}

/**
 * Retira uma claim, com motivo obrigatorio.
 *
 * O `claims.jsonl` e append-only: a alegacao errada continua no historico, com a retirada
 * registrada em cima. `ork verify` para de exigir prova dela, e o ledger guarda o porque.
 */
export interface AutorDaRetirada {
  tipo: 'sessao' | 'dono';
  id: string;
}

export type MotivoTipoDaRetirada = 'substituicao' | 'obsoleta' | 'erro';

export type ResultadoDaRetiradaTipada =
  | { estado: 'retirada'; claim: Claim; tipada: true; autor: AutorDaRetirada; substituidaPor: string }
  | { estado: 'pendente-do-dono'; claim: Claim; tipada: true; autor: AutorDaRetirada;
      motivo: 'claims.retirada-sem-substituta' };

/** RM-079 (acréscimo de 29/11/2026): as cinco recusas tipadas da retirada. Ficam fora de `MotivoGate`. */
export type MotivoDaRecusaDaRetirada =
  | 'claims.retirada-sem-substituta'
  | 'claims.substituta.inativa'
  | 'claims.substituta.verify-head'
  | 'claims.substituta.nao-verificada'
  | 'claims.substituta.alterada-depois-do-verify';

/**
 * O objeto da recusa: o `--json` de `ork claims retirar` e a resposta da `ork_claim_withdraw`, em pt-BR nas duas
 * linguas. Sem autor, motivo digitado, alegacao nem os comandos `verificar`: so a impressao deles.
 */
export interface RecusaDaRetirada {
  ok: false;
  motivo: MotivoDaRecusaDaRetirada;
  thread: string;
  /** A claim que continua ativa. */
  claim: string;
  verificarSha256: string;
  substituidaPor: string | null;
  /** O pedido aberto ao dono, so na recusa sem substituta. */
  pedidoId: string | null;
  detalhe: string;
  correcao: string;
}

/**
 * A recusa tipada da retirada (D8 do PLAN da ork-rm079retiaut). O objeto nasce em pt-BR, qualquer que seja o locale
 * ativo; a mensagem (`<motivo>: <detalhe>; <correcao>`) e o bloco de texto saem no locale ativo, pelo catalogo.
 */
export class ErroDaRetirada extends ErroDoCatalogo {
  readonly recusa: RecusaDaRetirada;
  private readonly detalhe: Montador;
  private readonly correcao: Montador;

  constructor(dados: Omit<RecusaDaRetirada, 'ok' | 'detalhe' | 'correcao'>, detalhe: Montador, correcao: Montador) {
    super((m) => `${dados.motivo}: ${detalhe(m)}; ${correcao(m)}`);
    this.detalhe = detalhe;
    this.correcao = correcao;
    const pt = msg('pt-BR');
    this.recusa = { ok: false, motivo: dados.motivo, thread: dados.thread, claim: dados.claim,
      verificarSha256: dados.verificarSha256, substituidaPor: dados.substituidaPor, pedidoId: dados.pedidoId,
      detalhe: detalhe(pt), correcao: correcao(pt) };
  }

  /** O bloco da recusa no locale ativo, que o CLI imprime no stderr. */
  texto(): string {
    const m = msg();
    return m.claims.recusaDaRetirada({ motivo: this.recusa.motivo, claim: this.recusa.claim, detalhe: this.detalhe(m),
      pedido: this.recusa.pedidoId, correcao: this.correcao(m) });
  }
}

/** A recusa sem substituta, com o pedido ja aberto ao dono; a correcao e a da politica de retry. */
export function recusaSemSubstituta(threadId: string, claim: Claim, pedidoId: string): ErroDaRetirada {
  return new ErroDaRetirada({ motivo: 'claims.retirada-sem-substituta', thread: threadId, claim: claim.id,
    verificarSha256: impressaoDosComandos(claim.verificar), substituidaPor: null, pedidoId },
  (m) => m.claims.detalheSemSubstituta, (m) => m.retry.politica['claims.retirada-sem-substituta'].correcao);
}

const AUTOR_LEGADO: AutorDaRetirada = { tipo: 'sessao', id: 'api:legada' };

function retirarERegistrar(raiz: string, threadId: string, claim: Claim, motivo: string,
  autor: AutorDaRetirada, tipada: boolean, motivoTipo?: MotivoTipoDaRetirada, substituidaPor?: string): Claim {
  if (claim.estado === 'retirada') throw new Error(`claim "${claim.id}" ja foi retirada`);
  const motivoSeguro = redigirSegredos(motivo);
  const atualizada: Claim = { ...claim, estado: 'retirada', motivoDaRetirada: motivoSeguro };
  gravarClaim(raiz, atualizada);
  registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.claimRegistrada, {
    claim: claim.id,
    alteracao: 'claim retirada',
    alegacao: claim.alegacao,
    motivoDaRetirada: motivoSeguro,
    estado: 'retirada',
    tipada,
    autor,
    ...(motivoTipo ? { motivoTipo } : {}),
    ...(substituidaPor ? { substituidaPor } : {}),
  });
  return atualizada;
}

export function retirarClaim(
  raiz: string,
  threadId: string,
  claimId: string,
  motivo: string,
  autor: AutorDaRetirada = AUTOR_LEGADO
): Claim {
  const claim = exigirClaim(raiz, threadId, claimId);
  return retirarERegistrar(raiz, threadId, claim, motivo, autor, false);
}

/** RM-079: troca tipada de regra; sem substituta, preserva a claim e escala ao dono. */
export function retirarClaimTipada(raiz: string, threadId: string, claimId: string, opcoes: {
  motivoTipo: MotivoTipoDaRetirada;
  substituidaPor?: string;
  motivo: string;
  autor: AutorDaRetirada;
}): ResultadoDaRetiradaTipada {
  if (!['substituicao', 'obsoleta', 'erro'].includes(opcoes.motivoTipo)) {
    throw new Error(`motivo-tipo invalido: ${opcoes.motivoTipo}`);
  }
  if (!opcoes.motivo.trim()) throw new Error('o motivo da retirada e obrigatorio');
  const claim = exigirClaim(raiz, threadId, claimId);
  if (claim.estado === 'retirada') throw new Error(`claim "${claim.id}" ja foi retirada`);

  if (opcoes.substituidaPor) {
    // RM-079 (acréscimo de 29/11/2026): as quatro recusas da substituta saem tipadas, com o detalhe e a correcao do
    // catalogo; a `inativa` pede outra substituta, porque repetir o verify nao reativa a claim retirada.
    const substituidaPor = opcoes.substituidaPor;
    const recusar = (motivo: MotivoDaRecusaDaRetirada, detalhe: Montador, correcao: Montador): ErroDaRetirada =>
      new ErroDaRetirada({ motivo, thread: threadId, claim: claim.id,
        verificarSha256: impressaoDosComandos(claim.verificar), substituidaPor, pedidoId: null }, detalhe, correcao);
    const repetirVerify: Montador = (m) => m.claims.correcaoRepetirVerify(threadId);
    if (opcoes.substituidaPor === claimId) throw new Error('a claim substituta precisa ser diferente da retirada');
    const substituta = exigirClaim(raiz, threadId, opcoes.substituidaPor);
    if (substituta.estado === 'retirada') {
      throw recusar('claims.substituta.inativa', (m) => m.claims.detalheSubstitutaInativa(substituta.id),
        (m) => m.claims.correcaoSubstitutaInativa);
    }
    const rodada = lerLedger(dirThread(raiz, threadId)).filter((e) => e.tipo === TIPOS_DE_EVENTO.verificacao).at(-1);
    const headAtual = commitReal(cwdDaThread(raiz, lerThread(raiz, threadId)));
    if (rodada?.commit !== headAtual) {
      const daRodada = rodada?.commit ?? null;
      const commitDaRodada = daRodada === null ? null : String(daRodada);
      throw recusar('claims.substituta.verify-head', (m) => m.claims.detalheVerifyHead(commitDaRodada, headAtual),
        repetirVerify);
    }
    const prova = Array.isArray(rodada?.claims)
      ? (rodada.claims as Array<Record<string, unknown>>).find((c) => c.id === substituta.id)
      : undefined;
    if (prova?.verificado !== true) {
      throw recusar('claims.substituta.nao-verificada', (m) => m.claims.detalheNaoVerificada(substituta.id),
        repetirVerify);
    }
    if (typeof prova.verificarSha256 !== 'string'
        || prova.verificarSha256 !== impressaoDosComandos(substituta.verificar)) {
      throw recusar('claims.substituta.alterada-depois-do-verify',
        (m) => m.claims.detalheAlteradaDepoisDoVerify(substituta.id), repetirVerify);
    }
    const retirada = retirarERegistrar(raiz, threadId, claim, opcoes.motivo, opcoes.autor, true,
      opcoes.motivoTipo, substituta.id);
    return { estado: 'retirada', claim: retirada, tipada: true, autor: opcoes.autor, substituidaPor: substituta.id };
  }

  const thread = lerThread(raiz, threadId);
  registrarGateBloqueado(dirThread(raiz, threadId), threadId, {
    gate: 'claims.retirar',
    motivo: 'claims.retirada-sem-substituta',
    modo: thread.modo,
    fase: thread.faseAtual,
    detalhe: `${claim.id}: ${opcoes.motivoTipo}; ${redigirSegredos(opcoes.motivo.trim())}`,
    evidencia: `claim ativa ${claim.id}`,
    correcao: 'o dono decide pelo pedido tipado ou uma substituta verde e informada',
    claim: claim.id,
    autor: opcoes.autor,
  });
  return { estado: 'pendente-do-dono', claim, tipada: true, autor: opcoes.autor,
    motivo: 'claims.retirada-sem-substituta' };
}

/** Regrava a claim com o estado carimbado pelo `ork verify` (o append mais novo vence). */
export function carimbarEstado(raiz: string, claim: Claim, estado: Claim['estado']): Claim {
  const atualizada: Claim = { ...claim, estado };
  gravarClaim(raiz, atualizada);
  return atualizada;
}

/** Tabela de `ork claims list`. */
export function tabelaDeClaims(raiz: string, threadId: string): string {
  const claims = lerClaims(raiz, threadId);
  // RM-061 (F3b): o texto pelo catalogo; o estado (dado do `claims.jsonl`) so se traduz aqui, pelo id.
  const m = msg().claims;
  if (claims.length === 0) return m.listaVazia(threadId);
  const linhas = claims.map((c) => [
    c.id,
    c.fase ?? '-',
    m.estado(c.estado),
    c.negativa ? m.sim : m.nao,
    c.arquivo,
    c.verificar.join(' && ') || m.semComando,
    c.alegacao,
  ]);
  return tabela([...m.colunas], linhas);
}
