import { comLockHitl } from './hitl-gates';
import { ContextoRuntime, contextoDoProjeto, IdentidadeDeDespacho, novaIdentidadeDeDespacho } from './runtime-context';
/**
 * `ork phase run|list`: despacho de fase pelo runtime adapter e leitura do ledger.
 *
 * O prompt e montado pelo `ork` (nomenclatura das fases + modo de conducao + contexto da
 * thread + pedido do builder), gravado com hash sha256 no diretorio da thread e so entao
 * despachado. Depois do despacho o `ork` RE-VERIFICA no runtime que a sessao existe:
 * self-report de despacho nao vale como evidencia.
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { esperarVaga, vagaDoDespacho, VagaRecusada } from './board';
import { ConducaoDoVerify, gravarBaseline } from './verify';
import { ErroWatcherIndisponivel, iniciarWatcher, prepararFonteWatcher, recusaDaFonteNoDespacho } from './session-watcher';
import { fonteClaudeDoDespacho } from './session-watcher-claude';
import {headDaWorktree} from './phase-result-evidence';
import { baseDoArtefato, fonteGrokDoDespacho } from './session-watcher-grok';
import { ManifestoCarregado, exigirManifesto } from './manifest';
import { grafoLigado } from './mcp-grafo';
import { PedidoDeDespacho, ResultadoDeDespacho, resolverRuntime, runtimeConhecido } from './runtimes';
import { alvosDaOrdemDeFallback, configDoBloco, fallbackDoBloco, lerSetup, limitesDoBloco } from './setup';
import { DestinoDoDegrau, prontidaoDoDestino } from './runtime-escada';
import { definicaoDoModo } from './modos';
import { aprovacaoHumanaProvada, registrarGateBloqueado } from './gates';
import { ehAprovacaoDaPausa } from './ocupacao';
import { avaliarPolicies, avisos, bloqueantes, motivoDominante, ViolacaoDePolicy } from './policies';
import { enfileirar, marcarContaDaFalha } from './ratelimit';
import { registrarImpedimentoDoDono } from './impedimento';
import { conferirAuth as authClaude } from './adapters/claude-bg';
import { conferirAuth as authCodex } from './adapters/codex';
import { casaDoGrok, conferirAuth as authGrok } from './adapters/grok';
import { abrirMemoria, injecaoDaFase, Memoria } from './memoria';
import { idiomaDoTemplate, pedidoComDicaDoGrafo, renderizar, templateDaFase } from './prompts';
import { montarSlug, parseSlug, proximaRotacao } from './slug';
import { ErroDoCatalogo, linguaDeclaradaDoDono, localeAtivo, Locale, msg, textoDoCatalogo } from './locale';
import { PROMPTS_EN, PROMPTS_PT_BR } from './locale-prompts';
import { blocoDaThread, dirThread, gravarThread, lerThread, pausaNaThread } from './thread';
import {
  CanalDeConducao,
  ConducaoAtual,
  ConfigDeBloco,
  Fase,
  FASES,
  InjecaoDeMemoria,
  MOTIVO_LIMITE_DO_PERFIL,
  MotivoDeCapacidadeDoPerfil,
  MotivoGate,
  prioridadeDaThread,
  PedidoDeRetomada,
  SessaoDaThread,
  SinalDeFalhaDeConta,
  BlocoDeLoop,
  Thread,
} from './types';
import { agora, gravar, tabela } from './util';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from './ledger';
import { raizDoEstado, vincularEstado } from './estado-thread';
import { formatarDataHora, legendaDoFuso, localizarTexto } from './horario';
import {
  diretorioDoPerfil, lerPerfisComContas, marcarFalhaDePerfil, StoreDePerfis, perfilDeDespacho, PerfilDeDespacho, perfilDisponivel, perfisDoRuntime, POLITICA_PADRAO,
  PoliticaDeRotacao, politicaDeRotacao, proximoPerfilDisponivel, proximoPerfilPorCarga, registrarConferenciaInconclusiva,
  registrarUsoDePerfil, runtimeComPerfil, perfisSemVaga,
} from './runtime-profiles';
import { leiturasDosPerfis, sessoesVivasPorPerfil } from './sessoes-contas';
import { admitirNoPerfil, liberarReserva, marcarReservaIncerta, ReservaDePerfil, sairDaFilaDoPerfil, threadAbertaNoDisco,
  vincularReserva } from './perfil-admissao';
import { nomeDaMaquina } from './maquina';
import { caminhoDoTrabalho, garantirDiretorioDoTrabalho } from './trabalho-thread';
import { diretorioDaThread } from './procedencia';
import { comandoDeConfirmacao, posturaAfrouxada, recusaDePostura } from './postura-local';
import { resolverTelemetriaDoRuntime } from './telemetria-runtime';
import { publicarEmSegundoPlano } from './fabrica-publicar';
import { itemParaLerOTime } from './item-da-thread';
import { lerDestinos, personIdDaInscricao } from './team-destination';
import { hashDoPedido } from './team-identity-contract';
import { guardarLeitura, LeituraFeita, lerObrigatoriasDoTime, MotivoDaLeitura, OpcoesDaLeitura } from './team-list';
import type { LeituraDoTime } from './team-list-contract';
import { juntarBloco, PromptComOTime, retirarBloco } from './team-prompt';
import {
  ambienteDaConducao, canalDoProcesso, ConducaoOcupada, ConducaoTomada, conducaoDaThread, dormir, ErroDeConducao, esperarConducaoLivre,
  MARGEM_DO_PRAZO_MS, PedidoDeConducao, PRAZO_DE_SESSAO_PADRAO_MS, recusaDeConducao, RecusaDeConducao, registrarConducaoDaSessao,
  registrarRecusa, tomarConducao, pedidoDeConducaoDaFase,
} from './conducao';

/** I-33 (D4): a sessao da thread guarda o perfil que despachou; ausente, o ambiente do processo. */
export type SessaoComPerfil = SessaoDaThread & { perfil?: PerfilDeDespacho };

export interface EscolhaDePerfil {
  perfil: PerfilDeDespacho | null;
  /** Quantos perfis do runtime existem no store (0: despacho pelo ambiente do processo, P8). */
  configurados: number;
  /** Perfis existem, mas nenhum pode receber este despacho agora. */
  erro?: string;
  /** Motivo tipado do `erro`: cota esgotada, auth ausente, indisponivel ou perfil sem vaga (com o detalhe em `semVaga`). */
  motivo?: MotivoGate;
  /** RM-117 (D11): a reserva da vaga no perfil limitado, criada antes do adaptador; `null` sem limite. */
  reserva?: ReservaDePerfil | null;
  /** RM-117 (D12): a recusa por limite do perfil, com a ocupacao e a fila, para o ledger e o texto. */
  semVaga?: { perfil: string; limite: number; ocupadas: number | null; aFrente: number; naFila: boolean; posicao: number | null };
}

/**
 * I-33 (D2, D4, D14): o perfil do despacho. Sem perfis do runtime no store, nenhum (P8). Com
 * perfis, o pedido explicito ou o perfil da vez na ordem do store pela politica de rotacao do
 * manifesto (sem ela, a padrao da D16); perfil esgotado, sem auth, pago ou desativado nunca
 * recebe despacho.
 */
export function escolherPerfil(raiz: string, runtime: string,
  opcoes: { perfil?: string; excluir?: readonly string[]; agoraMs?: number; politica?: PoliticaDeRotacao;
    /** RM-056 (D3): sessoes vivas por perfil, com `distribuir: carga`. */
    carga?: ReadonlyMap<string, number> } = {}): EscolhaDePerfil {
  // I-49: o despacho enxerga o estado que as outras fabricas viram na mesma conta.
  const store = lerPerfisComContas(raiz, opcoes.agoraMs);
  const doRuntime = perfisDoRuntime(store, runtime);
  if (opcoes.perfil !== undefined) return perfilPedido(store, runtime, opcoes.perfil, opcoes.agoraMs);
  if (doRuntime.length === 0) return { perfil: null, configurados: 0 };
  const politica = opcoes.politica ?? POLITICA_PADRAO;
  const proximo = politica.distribuir === 'carga' && opcoes.carga
    ? proximoPerfilPorCarga(store, runtime, politica, opcoes.carga, opcoes)
    : proximoPerfilDisponivel(store, runtime, politica, opcoes);
  if (proximo) return { perfil: perfilDeDespacho(proximo), configurados: doRuntime.length };
  const agoraMs = opcoes.agoraMs ?? Date.now();
  // Motivo do bloqueio pelo estado dos perfis: com algum esgotado ha prazo (fila); so sem-auth, login;
  // so provider pago (D13), custo: `cost.violation` nunca recebe retry automatico.
  const motivo: MotivoGate = doRuntime.some(p => p.estado === 'esgotado' && p.esgotadoAte !== null && Date.parse(p.esgotadoAte) > agoraMs)
    ? 'runtime.quota-exhausted' : doRuntime.some(p => p.estado === 'sem-auth') ? 'runtime.auth-missing'
    : doRuntime.some(p => p.estado === 'provider-pago') ? 'cost.violation' : 'runtime.unavailable';
  return { perfil: null, configurados: doRuntime.length, motivo,
    erro: `nenhum perfil disponivel do runtime ${runtime} (${doRuntime.map(p => `${p.id}: ${p.estado}`).join(', ')})` };
}

/**
 * RM-056 (D1): o perfil PEDIDO (`--perfil`), validado contra o store. Recusa com motivo tipado e nunca
 * troca de perfil: inexistente ou de outro runtime e `runtime.profile-invalid`; esgotado, a cota; sem
 * login (ou de provider pago), o motivo do estado. Funcao propria, para o despacho da RM-055 rebasar limpo.
 */
export function perfilPedido(store: StoreDePerfis, runtime: string, id: string, agoraMs = Date.now()): EscolhaDePerfil {
  const doRuntime = perfisDoRuntime(store, runtime);
  const pedido = doRuntime.find(p => p.id === id);
  if (!pedido) {
    const outro = store.perfis.find(p => p.id === id);
    return { perfil: null, configurados: doRuntime.length, motivo: 'runtime.profile-invalid',
      erro: outro ? `perfil "${id}" e do runtime ${outro.runtime}, nao do ${runtime}`
        : `perfil "${id}" nao existe no store (${doRuntime.length ? `perfis do ${runtime}: ${doRuntime.map(p => p.id).join(', ')}` : `nenhum perfil do ${runtime}`})` };
  }
  if (perfilDisponivel(pedido, agoraMs)) return { perfil: perfilDeDespacho(pedido), configurados: doRuntime.length };
  const motivo: MotivoGate = pedido.estado === 'esgotado' ? 'runtime.quota-exhausted' : pedido.estado === 'sem-auth'
    ? 'runtime.auth-missing' : pedido.estado === 'provider-pago' ? 'cost.violation' : 'runtime.profile-invalid';
  return { perfil: null, configurados: doRuntime.length, motivo,
    erro: `perfil "${pedido.id}" esta ${pedido.estado}${pedido.esgotadoAte ? ` ate ${pedido.esgotadoAte}` : ''}` };
}

/**
 * RM-056 (D3): a carga dos perfis do runtime, so quando o manifesto pede `distribuir: carga` e o
 * dono nao pediu um perfil. Consulta falha vale carga desconhecida (zero): decide o desempate.
 */
function cargaDoDespacho(carregado: ManifestoCarregado, runtime: string, politica: PoliticaDeRotacao,
  pedido: string | undefined): ReadonlyMap<string, number> | undefined {
  if (politica.distribuir !== 'carga' || pedido !== undefined || !runtimeComPerfil(runtime)) return undefined;
  try { return sessoesVivasPorPerfil(carregado.raiz, runtime, carregado.manifesto.concurrency.stale_after_min); }
  catch { return new Map(); }
}

/**
 * I-33 (D7, D13): preflight de auth antes do despacho. O perfil escolhido tem o login conferido
 * pelo proprio CLI com o env dele; reprovado, vira `sem-auth` no store (ou `provider-pago`, quando
 * o login e por API key, helper, Console ou nuvem), a troca vai ao ledger (`runtime_profile_rotated`)
 * e o proximo perfil do mesmo runtime e conferido. Perfil sem login de assinatura nunca recebe
 * despacho. Sem perfil (ambiente do processo) ou em ensaio, nada e conferido.
 */
export function perfilParaDespacho(carregado: ManifestoCarregado, thread: Thread, fase: Fase, runtime: string,
  opcoes: { perfil?: string; excluir?: readonly string[]; dryRun?: boolean; origem: string;
    /** RM-117: com `--esperar`, a recusa por limite do perfil mantem a thread na fila da conta. */
    esperar?: boolean }): EscolhaDePerfil {
  const { raiz } = carregado;
  const excluir = [...(opcoes.excluir ?? [])];
  const politica = politicaDeRotacao(carregado.manifesto);
  const carga = cargaDoDespacho(carregado, runtime, politica, opcoes.perfil);
  // RM-117 (D12, D20): perfil limitado e cheio (ou com inventario inconclusivo) sai do rodizio automatico antes da
  // escolha. Sem nenhum perfil limitado no runtime, nada e consultado e a escolha e a de antes.
  // Com `--esperar`, nenhum perfil sai antes: cada candidato passa pela admissao, que poe a thread na fila da conta.
  const semVaga = opcoes.perfil === undefined && opcoes.esperar !== true ? perfisSemVagaDoRuntime(carregado, runtime) : [];
  excluir.push(...semVaga);
  let recusaDoPerfil: EscolhaDePerfil | null = null;
  for (;;) {
    const escolha = escolherPerfil(raiz, runtime, { perfil: opcoes.perfil, excluir, politica, carga });
    if (escolha.erro && opcoes.perfil === undefined && (recusaDoPerfil || semVaga.length > 0)) {
      return recusaDoPerfil ?? recusaSemVaga(carregado, runtime, semVaga, escolha.configurados);
    }
    if (escolha.erro || !escolha.perfil || opcoes.dryRun) return escolha;
    // RM-067 (F3): o grok nao tem conferencia de login sem ler a credencial; o despacho prova o login (semConferencia).
    const auth = runtime === 'claude-bg' ? authClaude(escolha.perfil) : runtime === 'codex' ? authCodex(escolha.perfil)
      : runtime === 'grok' ? authGrok(escolha.perfil) : { ok: false, detalhe: `runtime ${runtime} sem conferencia de login` };
    if (auth.ok) {
      // RM-117 (D11, D22): a vaga do perfil, pela mesma admissao, tambem para o perfil pedido (--perfil) ou escolhido
      // pela escada: perfil cheio nunca recebe o adaptador.
      const admissao = admitirDespacho(carregado, thread, fase, escolha, opcoes.esperar === true);
      if (admissao.erro === undefined) return admissao;
      if (opcoes.perfil !== undefined) return admissao;
      recusaDoPerfil = admissao;
      excluir.push(escolha.perfil.id);
      continue;
    }
    let motivo: MotivoGate, razao: string;
    if (auth.transitorio) {
      // A14: conferencia inconclusiva nao marca sem-auth: o perfil fica fora so deste despacho.
      registrarConferenciaInconclusiva(raiz, escolha.perfil.id, auth.detalhe);
      motivo = 'runtime.unavailable';
      razao = 'a conferencia de login nao concluiu (A14): o perfil fica fora so deste despacho e e conferido de novo no proximo';
    } else if (auth.pago) {
      // D13: login valido, mas cobrado por token. O perfil sai do rodizio com estado proprio e nunca despacha.
      marcarFalhaDePerfil(raiz, escolha.perfil.id, { estado: 'provider-pago', esgotadoAte: null, motivo: 'cost.violation', detalhe: auth.detalhe });
      motivo = 'cost.violation';
      razao = 'o preflight achou login por provider pago (D13): perfil de API key, helper, Console ou nuvem nunca recebe despacho';
    } else {
      const falha: SinalDeFalhaDeConta = { motivo: 'runtime.auth-missing', resetEm: null, fonte: 'sem-horario', trecho: auth.detalhe };
      marcarContaDaFalha(carregado, escolha.perfil, falha);
      motivo = falha.motivo;
      razao = 'o preflight de auth reprovou o perfil antes do despacho (D7): perfil sem login nunca recebe despacho';
    }
    excluir.push(escolha.perfil.id);
    const proximo = opcoes.perfil === undefined ? escolherPerfil(raiz, runtime, { excluir, politica, carga }).perfil : null;
    registrar(dirThread(raiz, thread.id), thread.id, TIPOS_DE_EVENTO.perfilRotacionado, {
      fase, motivo, origem: `${opcoes.origem}.preflight`,
      de: { runtime, perfil: escolha.perfil.id }, para: proximo ? { runtime, perfil: proximo.id } : null,
      evidencia: auth.detalhe, razao,
      autorizadoPor: 'politica de rotacao da I-33 (D5, D7, D13), igual em todos os modos',
    });
    if (opcoes.perfil !== undefined) return { perfil: null, configurados: escolha.configurados, motivo,
      erro: `perfil "${opcoes.perfil}" ${auth.transitorio ? 'com conferencia de login inconclusiva' : auth.pago ? 'autenticado por provider pago' : 'sem login conferido'}: ${auth.detalhe}` };
  }
}

/** RM-117: o limite efetivo do perfil escolhido (o do projeto, ou o que outro projeto gravou para a conta). */
function limiteDoPerfil(raiz: string, perfil: PerfilDeDespacho): number | null {
  return lerPerfisComContas(raiz).perfis.find((p) => p.id === perfil.id && p.runtime === perfil.runtime)?.limiteSessoesVivas ?? null;
}

/** RM-117 (D12, D20): os perfis limitados do runtime sem vaga pela leitura da fonte, antes da escolha. */
function perfisSemVagaDoRuntime(carregado: ManifestoCarregado, runtime: string): string[] {
  if (!runtimeComPerfil(runtime)) return [];
  const limitados = perfisDoRuntime(lerPerfisComContas(carregado.raiz), runtime).filter((p) => p.limiteSessoesVivas !== undefined);
  if (limitados.length === 0) return [];
  const leituras = leiturasDosPerfis(carregado.raiz, runtime, { ids: limitados.map((p) => p.id),
    staleMin: carregado.manifesto.concurrency.stale_after_min });
  return perfisSemVaga(limitados, leituras);
}

/** RM-117: a recusa quando todos os perfis com vaga possivel estao no limite, antes de qualquer reserva. */
function recusaSemVaga(carregado: ManifestoCarregado, runtime: string, semVaga: readonly string[],
  configurados: number): EscolhaDePerfil {
  const perfil = semVaga[0];
  const limite = perfisDoRuntime(lerPerfisComContas(carregado.raiz), runtime).find((p) => p.id === perfil)?.limiteSessoesVivas ?? 0;
  const leitura = runtimeComPerfil(runtime) ? leiturasDosPerfis(carregado.raiz, runtime, { ids: [perfil],
    staleMin: carregado.manifesto.concurrency.stale_after_min }).get(perfil) : undefined;
  const ocupadas = leitura?.completa ? leitura.vivas.length : null;
  return { perfil: null, configurados, motivo: MOTIVO_LIMITE_DO_PERFIL,
    semVaga: { perfil, limite, ocupadas, aFrente: 0, naFila: false, posicao: null },
    erro: textoDoCatalogo((m) => m.phase.perfilSemVaga(perfil, ocupadas, limite, 0)) };
}

/**
 * RM-117 (D11): a admissao do perfil escolhido, sob a trava da conta. Sem limite devolve a escolha como veio. Admitida, a
 * escolha leva a reserva, e a thread sai das filas de outros perfis em que esperava. Recusada, o erro tipado.
 */
function admitirDespacho(carregado: ManifestoCarregado, thread: Thread, fase: Fase, escolha: EscolhaDePerfil,
  esperar: boolean): EscolhaDePerfil {
  const perfil = escolha.perfil!;
  const limite = limiteDoPerfil(carregado.raiz, perfil);
  if (limite === null) return { ...escolha, reserva: null };
  const projeto = raizDoEstado(carregado.raiz);
  const leitura = runtimeComPerfil(perfil.runtime) ? leiturasDosPerfis(carregado.raiz, perfil.runtime, { ids: [perfil.id],
    staleMin: carregado.manifesto.concurrency.stale_after_min }).get(perfil.id) ?? null : null;
  const r = admitirNoPerfil({ perfil, limite, projeto, thread: thread.id, fase, prioridade: prioridadeDaThread(thread),
    leitura, esperar, staleMin: carregado.manifesto.concurrency.stale_after_min, threadAberta: threadAbertaNoDisco });
  if (r.admitido) {
    sairDaFilaDoPerfil(projeto, thread.id);
    return { ...escolha, reserva: r.reserva };
  }
  return { perfil: null, configurados: escolha.configurados, motivo: MOTIVO_LIMITE_DO_PERFIL,
    semVaga: { perfil: r.perfil, limite: r.limite, ocupadas: r.ocupadas, aFrente: r.aFrente, naFila: r.naFila, posicao: r.posicao },
    erro: textoDoCatalogo((m) => m.phase.perfilSemVaga(r.perfil, r.ocupadas, r.limite, r.aFrente)) };
}

/**
 * O CHECK desta thread pode rodar neste runtime? (I-43, D4, viga a)
 *
 * A regra: quem VALIDA nao pode ser quem EXECUTOU. Ela vinha do Objective Envelope,
 * onde valia so na criacao e para tres threads que nunca rodaram nada; aqui ela passa
 * a valer no despacho de qualquer thread que a exija.
 *
 * Compara o runtime do CHECK com os runtimes das sessoes de GO JA REGISTRADAS em
 * `thread.sessoes`, que ja carregam `runtime` e ja aparecem em `ork thread status`.
 * Nenhum dado novo precisa ser coletado: o que faltava era a regra, nao o dado.
 *
 * Sem sessao de GO registrada nao ha o que cruzar, e o despacho passa: inventar
 * impedimento sobre um GO que nao aconteceu seria barrar por suposicao.
 */
export function runtimeCruzadoParaDespacho(
  thread: Thread,
  fase: Fase,
  runtime: string
): string | null {
  if (thread.exigeRuntimeDiferente !== true || fase !== 'CHECK') return null;
  const doGo = [...new Set(thread.sessoes.filter((s) => s.fase === 'GO').map((s) => s.runtime))];
  if (doGo.length === 0) return null;
  if (!doGo.includes(runtime)) return null;
  return `runtime.autoconferencia: o CHECK precisa de runtime diferente do GO, e "${runtime}" `
    + `foi o runtime do GO desta thread (${doGo.join(', ')}). `
    + `Despache o CHECK em outro runtime, ou tire a exigencia da thread.`;
}

/**
 * I-43 (T11): o ramo do Objective Envelope saiu daqui.
 *
 * Ele era a UNICA consulta do produto ao envelope, e dependia de `thread.creationOrigin`.
 * A medida: das 137 threads do projeto, ZERO tinham `creationOrigin`. O ramo nunca
 * disparou para thread nenhuma, e a "unica pausa planejada do #Maestro" nao bloqueava
 * o despacho nem das tres threads que o proprio envelope criou.
 *
 * O que ele PRETENDIA garantir (que ninguem despacha sem validacao combinada) continua
 * garantido, e agora de verdade, por `runtimeCruzadoParaDespacho` logo acima e pelos
 * criterios de pronto executaveis que `ork verify` cobra.
 */
export function estadoParaDespacho(raiz: string, thread: Thread, dryRun = false): string | null {
  if (!thread.worktree) return null;
  try {
    // RM-047 (P2): a worktree do thread.json so vale registrada no git e com o estado local.
    diretorioDaThread(raiz, thread);
    vincularEstado(raiz, thread.id, thread.worktree, dryRun);
    return null;
  } catch(e) { return (e as Error).message; }
}

/** O que cada fase canonica entrega. Vai no cabecalho do prompt de toda sessao. */
export const CONTRATO_DAS_FASES: Readonly<Record<Fase, string>> = {
  ...PROMPTS_PT_BR.contratoDasFases,
};

/**
 * RM-037 (ork-rm037esperas, D3): a regra das esperas, uma linha so, a mesma no prompt de toda fase e na skill e nos
 * guias que o adaptador instala (`core/test/rm037-esperas.test.ts` confere os arquivos). Em 12/10/2026, sessoes de
 * fase esperaram para sempre por verify ou suite mandados para segundo plano com `&`, cujo processo morreu com a
 * chamada, e por lacos de espera com `pgrep -f` que acham a si mesmos, porque o proprio laco traz o texto procurado.
 */
export const REGRA_DAS_ESPERAS = PROMPTS_PT_BR.regraDasEsperas;

/** As regras de evidencia que valem em toda fase, em todo modo. */
export const REGRAS_DE_EVIDENCIA: readonly string[] = [
  ...PROMPTS_PT_BR.regrasDeEvidencia,
  // RM-058 N2 (D13 da ork-rm058n2): tres sessoes de 12/10/2026 mandaram verify ou suite para segundo plano com `&`,
  // perderam o processo e esperaram para sempre. RM-037 (ork-rm037esperas, D3): a linha da N2 virou a regra das
  // esperas, que tambem traz a execucao em segundo plano do host e a espera por `pgrep -f`.
  REGRA_DAS_ESPERAS,
];

/**
 * RM-016: o rito de saída do GO pertence ao prompt canônico, não a um adaptador. Assim Claude Code
 * e Codex recebem os mesmos artefatos obrigatórios antes de a sessão encerrar. RM-061 F3c: o texto
 * vem do catálogo dos prompts, e o prompt inglês leva o mesmo rito.
 */
export function fechoDoGo(threadId: string, locale: Locale = localeAtivo()): string {
  return (locale === 'en' ? PROMPTS_EN : PROMPTS_PT_BR).fechoDoGo(threadId);
}

/**
 * I-42 (D11): as fases que o cabecalho do prompt descreve.
 *
 * Regra por desenho de bloco, nunca por nome de modo: quando o ciclo e um bloco so e esse bloco
 * nao percorre as seis fases, o prompt descreve so as fases dele. As outras cinco linhas seriam
 * cerimonia de um ciclo que a sessao nao vai percorrer. Bloco unico com as seis fases e ciclo de
 * varios blocos continuam com as seis linhas, byte a byte.
 */
export function fasesDoCicloNoPrompt(thread: Pick<Thread, 'blocos'>): readonly Fase[] {
  const [unico, ...resto] = thread.blocos;
  if (unico && resto.length === 0 && unico.fases.length < FASES.length) {
    return FASES.filter((f) => unico.fases.includes(f));
  }
  return FASES;
}

/**
 * Os valores que o template de fase recebe.
 *
 * Tudo que o prompt diz sai daqui, e nada e calculado dentro do template: template e dado,
 * decisao e codigo. E o que permite um projeto reescrever o texto do prompt em
 * `prompts/fase-padrao.md` sem poder mudar o que o `ork` considera verdade.
 */
export function valoresDoPrompt(
  thread: Thread,
  fase: Fase,
  pedido: string,
  memoriaInjetada = '',
  locale: Locale = localeAtivo()
): Record<string, string> {
  const mp = locale === 'en' ? PROMPTS_EN : PROMPTS_PT_BR;
  const def = definicaoDoModo(thread.modo);
  const bloco = blocoDaThread(thread, fase);
  const pausa = pausaNaThread(thread, fase);
  return {
    fase,
    thread: thread.id,
    bloco: bloco.fases.join('-'),
    nome: thread.nome,
    ciclo_canonico: fasesDoCicloNoPrompt(thread).map(
      (f) => `${bloco.fases.includes(f) ? '>' : ' '} ${mp.contratoDasFases[f]}`
    ).join('\n'),
    tag: def.tag,
    blocos: thread.blocos.map((b) => b.fases.join('-')).join(' / '),
    pausas: String(thread.blocos.filter((b) => b.pausa).length),
    linha_variante: thread.variante ? mp.variante(thread.variante) : '',
    regra_de_pausa: pausa
      ? mp.pausa(mp.pausaSobre(bloco.pausaSobre))
      : mp.semPausa,
    invariantes: mp.invariantes.map((i) => `- ${i}`).join('\n'),
    slug: thread.slug,
    projeto_nome: thread.projeto.name,
    projeto_abbrev: thread.projeto.abbrev,
    base_branch: thread.base.branch,
    base_commit: thread.base.commit,
    diretorio: thread.worktree ?? mp.raizDoProjeto,
    trabalho: caminhoDoTrabalho(thread.id),
    pedido: pedido.trim(),
    fecho_go: bloco.fases.includes('GO') ? mp.fechoDoGo(thread.id) : '',
    // Bloco B6: o bloco de memoria injetada deterministicamente. Vazio em toda thread sem
    // decisao fechada e sem OrkMind, e ai a linha da variavel some do prompt: o texto fica
    // byte a byte igual ao que o B4 ja despachava.
    memoria_injetada: memoriaInjetada,
    regras_de_evidencia: [...mp.regrasDeEvidencia, mp.regraDasEsperas].map((r) => `- ${r}`).join('\n'),
  };
}

/**
 * Monta o prompt da fase renderizando o template versionado (bloco B4).
 *
 * Sem `raiz`, ou sem `prompts/` no projeto, vale o template embutido do `ork`. Com um
 * `prompts/fase-padrao.md` (ou `prompts/fase-goal.md` e companhia) versionado no repositorio,
 * vale o do projeto, e `ork prompt lint` e quem garante que ele nao perdeu o contrato.
 */
export function montarPrompt(
  thread: Thread,
  fase: Fase,
  pedido: string,
  raiz?: string,
  memoriaInjetada = '',
  locale: Locale = localeAtivo()
): string {
  // RM-061 F3c: os valores falam a lingua do template escolhido; o do projeto sem par `.en` sai inteiro em pt-BR.
  const template = templateDaFase(fase, raiz, locale);
  return renderizar(template, valoresDoPrompt(thread, fase, pedido, memoriaInjetada, idiomaDoTemplate(template)));
}

/**
 * A lingua do prompt despachado. RM-061 F3c: o prompt e dado (arquivo com sha256 no ledger). Segue a lingua declarada do
 * dono (`owner.language`), nunca o locale de quem despacha: sem ela, pt-BR, com qualquer LANG (contrato da F2a).
 */
function linguaDoPrompt({ raiz, manifesto }: ManifestoCarregado, fase: Fase): Locale {
  return idiomaDoTemplate(templateDaFase(fase, raiz, linguaDeclaradaDoDono(manifesto.owner?.language)));
}

/**
 * Monta o prompt da fase JA com a memoria injetada (bloco B6).
 *
 * Separado de `montarPrompt` de proposito: quem so quer renderizar um template (o
 * `ork prompt render --exemplo`, o lint) nao precisa abrir memoria nenhuma, e quem
 * despacha uma fase de verdade precisa. Em regime `files` a injecao continua acontecendo,
 * com as decisoes fechadas lidas do `thread.json`: a garantia nao depende do OrkMind.
 *
 * RM-121 F6a: com `doTime`, as regras obrigatorias entram no fim, depois de o template ser escrito, e o texto de uma memoria
 * nunca e lido como template. O bloco que ja vem no pedido, de um prompt anterior, sai em toda fase.
 */
export function montarPromptComMemoria(
  carregado: ManifestoCarregado,
  thread: Thread,
  fase: Fase,
  pedido: string,
  memoria: Memoria,
  doTime?: LeituraDoTime
): { prompt: string; injecao: InjecaoDeMemoria; time: PromptComOTime | null; comBloco: boolean } {
  // A dica do grafo fala a lingua do template que conduz a fase, como os valores.
  const locale = linguaDoPrompt(carregado, fase);
  const injecao = injecaoDaFase(carregado, memoria, thread, fase, locale);
  // Mesma raiz usada pelo MCP e runtime-context; o manifesto da WT nao habilita a dica.
  const ligado = grafoLigado(exigirManifesto(raizDoEstado(carregado.raiz)).manifesto);
  // Com um comeco ou um fim sem o par, o pedido fica como veio.
  const semBloco = retirarBloco(pedido) ?? pedido;
  const prompt = montarPrompt(thread, fase, pedidoComDicaDoGrafo(semBloco, thread.id, ligado, locale), carregado.raiz, injecao.texto, locale);
  const time = doTime ? juntarBloco(prompt, doTime, locale) : null;
  return { prompt: time?.prompt ?? prompt, injecao, time, comBloco: time !== null && time.prompt !== prompt };
}

/**
 * RM-121 F6a: o arquivo do prompt com as regras do time so pode ser lido pela conta que rodou o `ork`. Ele e criado em
 * 0600 com outro nome e renomeado, entao o texto nunca fica num arquivo que ja existia com permissao maior.
 */
function gravarSoParaAConta(destino: string, texto: string): void {
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  const temporario = `${destino}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporario, texto, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temporario, destino);
  } finally { fs.rmSync(temporario, { force: true }); }
}

/** sha256 do prompt, o mesmo hash gravado no `thread.json` e no ledger. */
export function hashDoPrompt(prompt: string): string {
  return createHash('sha256').update(prompt, 'utf8').digest('hex');
}

function schemaDeClaimsDoPacote(): Record<string, unknown> {
  const candidatos = [
    path.join(__dirname, '..', 'schemas', 'claims.schema.json'),
    path.join(__dirname, '..', '..', 'schemas', 'claims.schema.json'),
  ];
  const arquivo = candidatos.find(c => fs.existsSync(c));
  if (!arquivo) throw new Error('runtime.unavailable: schema de claims nao encontrado no pacote');
  return JSON.parse(fs.readFileSync(arquivo, 'utf8')) as Record<string, unknown>;
}

/**
 * RM-037 (rm037defeito, defeito 2): o modo da sessao sai do BLOCO, nao da fase de entrada. O modo plano
 * (codex em `collaborationMode: plan`; claude-bg sem Edit/Write e com MCP so de consulta) e o review
 * nativo do codex (`review/start`) valem para a sessao inteira. Aplicados pela fase de entrada, o PLAN
 * redespachado de um bloco GOAL..MASTER abria a sessao em modo plano e ela nao podia seguir para o GO
 * (rollout 01a0ed23, 29/09/2026), e o CHECK de entrada no codex so revisava, sem SHIP nem MASTER. Os
 * dois modos ficam para o bloco que termina na propria fase de entrada. Domicilio unico: `ork phase run`
 * e o redespacho do `ork retry` leem daqui.
 */
export function modoDaSessaoDoBloco(thread: Thread, fase: Fase): { plano: boolean; revisaoNativa: boolean } {
  const bloco = blocoDaThread(thread, fase);
  const terminaNaEntrada = bloco.fases[bloco.fases.length - 1] === fase;
  return { plano: fase === 'PLAN' && terminaNaEntrada, revisaoNativa: fase === 'CHECK' && terminaNaEntrada };
}

/** Slug da sessao que conduz esta fase, rotacionando quando o slug ja foi usado na thread. */
export function slugDaSessao(thread: Thread, fase: Fase): string {
  const bloco = blocoDaThread(thread, fase);
  const base = montarSlug(thread.projeto.abbrev, thread.assunto, bloco.slugFases);
  const usados = thread.sessoes.map((s) => s.slug);
  if (!usados.includes(base)) return base;
  return proximaRotacao(base, usados);
}

/**
 * Runtime, modelo e esforco EFETIVAMENTE usados num despacho, resolvidos numa funcao so.
 *
 * Precedencia (decisao D4 da thread ork-homologarcod): opcao explicita do CLI > setup do
 * bloco (feature #setup, `.orkastery/setup.json`) > runtime do manifesto.
 *
 * Regra do esforco: quem informa SO o modelo esta pedindo o despacho mais capaz que
 * existe, entao o esforco assume `high` em vez de herdar o do setup ou do manifesto.
 * Quem informa o esforco manda. Resolver isso aqui, e nao no ponto de chamada, e o que
 * permite gravar o trio no ledger como FATO: o mesmo valor que foi para o runtime
 * adapter e o que fica carimbado no evento.
 */
export function resolverDespacho(
  manifesto: ManifestoCarregado['manifesto'],
  opcoes: { model?: string; effort?: string; runtime?: string },
  doBloco?: ConfigDeBloco | null
): { runtime: string; model: string; effort: string } {
  const origem = doBloco?.runtime ?? manifesto.runtime.adapter;
  const runtime = opcoes.runtime ?? origem;
  if (runtimeConhecido(runtime) && runtime !== origem && !opcoes.model?.trim())
    throw new ErroDoCatalogo((m) => m.phase.modeloAoTrocarRuntime(origem, runtime));
  const model = opcoes.model ?? doBloco?.model ?? manifesto.runtime.model;
  if (!model.trim())
    throw new ErroDoCatalogo((m) => m.phase.modeloPendente(runtime));
  const effort =
    opcoes.effort ??
    (opcoes.model !== undefined ? 'high' : doBloco?.effort ?? manifesto.runtime.effort);
  return { runtime, model, effort };
}

export interface DestinoAutomaticoDaFase {
  runtime: string;
  model: string;
  effort: string;
}

/**
 * CHECK comum fica no destino do bloco. Quando a thread exige validação cruzada e esse destino executou GO,
 * percorre a ordem declarada e escolhe o primeiro destino utilizável que também não executou GO.
 */
export function escolherDestinoAutomaticoDaFase(thread: Thread, fase: Fase, principal: DestinoAutomaticoDaFase,
  fallback: readonly DestinoAutomaticoDaFase[], utilizavel: (destino: DestinoAutomaticoDaFase) => boolean = () => true):
  DestinoAutomaticoDaFase | null {
  if (fase !== 'CHECK' || thread.exigeRuntimeDiferente !== true) return principal;
  const runtimesDoGo = new Set(thread.sessoes.filter((s) => s.fase === 'GO').map((s) => s.runtime));
  if (!runtimesDoGo.has(principal.runtime)) return principal;
  return fallback.find((destino) => !runtimesDoGo.has(destino.runtime) && utilizavel(destino)) ?? null;
}

/** Fotografia do setup usada pelo executor de pedidos, sem alterar a configuração guardada do bloco. */
export function destinoAutomaticoDaFase(carregado: ManifestoCarregado, thread: Thread, fase: Fase):
  DestinoAutomaticoDaFase | null {
  const setup = lerSetup(carregado.raiz);
  const doBloco = configDoBloco(setup, thread.modo, fase);
  const principal = {
    runtime: doBloco?.runtime ?? carregado.manifesto.runtime.adapter,
    model: doBloco?.model ?? carregado.manifesto.runtime.model,
    effort: doBloco?.effort ?? carregado.manifesto.runtime.effort,
  };
  const fallback = alvosDaOrdemDeFallback(fallbackDoBloco(setup, thread.modo, fase), principal.runtime)
    .map((destino) => ({ runtime: destino.runtime, model: destino.model, effort: destino.effort ?? principal.effort }));
  return escolherDestinoAutomaticoDaFase(thread, fase, principal, fallback, (destino) => {
    const candidato: DestinoDoDegrau = { ...destino, perfil: null };
    return prontidaoDoDestino(carregado.raiz, thread, candidato).pronto;
  });
}

/**
 * Contexto de UM despacho de fase, comum ao caminho normal e a retomada do bloco B3.
 *
 * Existe para que a retomada por rate limit nao reimplemente o registro no ledger nem a
 * gravacao da sessao no `thread.json`. Regra de negocio duplicada e regra de negocio que
 * diverge: a fase retomada precisa entrar na thread exatamente como a fase original.
 */
export interface ContextoDeDespacho {
  identidade?: IdentidadeDeDespacho;
  raiz: string;
  thread: Thread;
  fase: Fase;
  slug: string;
  /** Caminho ABSOLUTO do prompt em disco. */
  promptPath: string;
  promptSha256: string;
  /** RM-064 T3: origem imutável quando o prompt executado é um checkpoint derivado. */
  promptOriginal?: { path: string; sha256: string };
  runtime: string;
  cwd: string;
  /** Modelo EFETIVAMENTE despachado (ja resolvido contra o manifesto). Vai ao ledger. */
  model: string;
  /** Esforco EFETIVAMENTE despachado (ja resolvido contra o manifesto). Vai ao ledger. */
  effort: string;
  /** Quem pediu o despacho: `phase.run` ou `retry.rate-limit` (bloco B3). */
  origem: string;
  /** I-33 (D4): perfil de conta do despacho; vai ao ledger e ao registro da sessao. */
  perfil?: PerfilDeDespacho;
  /** Perfil que o dono pediu com `--perfil`; distinto do destino calculado pelo rodizio. */
  perfilPedido?: { id: string; runtime: string };
  /** RM-111: HEAD da worktree lido antes do despacho do GO em qualquer runtime observado. */
  headNoDespacho?: string | null;
  /** RM-067 (D8): base do artefato da fase lida ANTES do despacho do grok; `null` quando a fase nao entrega artefato. */
  artefatoNoDespacho?: { arquivo: string; sha256: string | null } | null;
  /** I-36 (T10): canal de origem do despacho e a conversa/mensagem que o originou. */
  canal?: CanalDeConducao;
  correlacao?: string | null;
  /** I-36 (T7): a conducao tomada para este despacho; vira a da sessao quando ela existe. */
  conducao?: ConducaoTomada;
  /** I-36 (D3): prazo do lease da sessao, derivado do limite de duracao do bloco. */
  prazoDaSessaoMs?: number;
}

/** O comando com prompt e decoração OTEL mascarados: o ledger não guarda texto nem configuração efêmera. */
function comandoMascarado(comando: string[], sha: string): string[] {
  return comando.map((c, i) => {
    if (i === 2) return `<prompt:${sha.slice(0, 8)}>`;
    if (c.startsWith('otel.') || (comando[i - 1] === '--settings' &&
        (c === '<settings-efemeros-privados>' || c.includes('/ork-telemetria-')))) {
      return '<telemetria:redigida>';
    }
    return c;
  });
}

/** Os campos que todo evento de despacho carrega, no caminho normal e na retomada. */
export function dadosDoDespacho(ctx: ContextoDeDespacho, comando: string[]): Record<string, unknown> {
  return {
    fase: ctx.fase,
    slug: ctx.slug,
    modo: ctx.thread.modo,
    bloco: blocoDaThread(ctx.thread, ctx.fase).fases.join('-'),
    pausaAoFim: pausaNaThread(ctx.thread, ctx.fase),
    runtime: ctx.runtime,
    // Fato verificavel: o modelo e o esforco reais do despacho ficam no proprio evento,
    // e nao no relato do agente. `ork phase list` le daqui.
    model: ctx.model,
    effort: ctx.effort,
    cwd: ctx.cwd,
    promptPath: path.relative(ctx.raiz, ctx.promptPath),
    promptSha256: ctx.promptSha256,
    ...(ctx.promptOriginal ? { promptOriginalPath: path.relative(ctx.raiz, ctx.promptOriginal.path),
      promptOriginalSha256: ctx.promptOriginal.sha256 } : {}),
    origem: ctx.origem,
    // I-36 (T10): a porta por onde o dono chegou. `runtime` e o motor; `canal` e a porta.
    ...(ctx.canal ? { canal: ctx.canal } : {}),
    ...(ctx.correlacao ? { correlacao: ctx.correlacao } : {}),
    ...(ctx.identidade ? { identidade: ctx.identidade } : {}),
    // I-33 (D4): so identidade e diretorio do perfil; o store guarda o resto e nada e segredo.
    ...(ctx.perfil ? { perfil: ctx.perfil } : {}),
    ...(ctx.perfilPedido ? { perfilPedido: ctx.perfilPedido } : {}),
    comando: comandoMascarado(comando, ctx.promptSha256),
  };
}

/**
 * Fecha um despacho BEM SUCEDIDO: ledger, decisao autonoma ou pausa prevista, e a
 * sessao gravada no `thread.json`. Usada pelo `ork phase run` e pela retomada do B3.
 */
export function concluirDespacho(
  ctx: ContextoDeDespacho,
  sessionId: string,
  verificada: boolean,
  comando: string[],
  fonteVerificacao?: string,
  controlador?: string,
  /** Variante histórica do supervisor; a variante do controller não tem log próprio. */
  sensores?: { logPath?: string; processoPath?: string; reciboPath?: string }
): SessaoDaThread {
  const dir = dirThread(ctx.raiz, ctx.thread.id);
  const comum = dadosDoDespacho(ctx, comando);
  const bloco = blocoDaThread(ctx.thread, ctx.fase);
  const pausaAoFim = pausaNaThread(ctx.thread, ctx.fase);

  // I-51 (RM-047): a maquina que despachou. So o evento de conducao; os de HITL nao mudam.
  registrar(dir, ctx.thread.id, TIPOS_DE_EVENTO.faseDespachada, { ...comum, sessionId, ...(controlador ? { controlador } : {}),
    maquina: nomeDaMaquina() });
  registrar(dir, ctx.thread.id, TIPOS_DE_EVENTO.despachoVerificado, {
    fase: ctx.fase,
    slug: ctx.slug,
    sessionId,
    // A fonte e do runtime que despachou: e ela que diz ONDE conferir a sessao depois.
    fonte: fonteVerificacao ?? resolverRuntime(ctx.runtime).fonteVerificacao,
    encontrada: verificada,
  });
  if (!pausaAoFim) {
    const tag = definicaoDoModo(ctx.thread.modo).tag;
    registrar(dir, ctx.thread.id, TIPOS_DE_EVENTO.decisaoAutonoma, {
      fase: ctx.fase,
      slug: ctx.slug,
      sessionId,
      decisao: `bloco ${bloco.fases.join('-')} segue sem pausa humana`,
      // I-41 (GO-FIX 1, D11): o rastro tipado. `autorizadoPor` fica pelo que ja o lia.
      quemDecidiu: `o builder, pela #TAG ${tag} no pedido`,
      autorizadoPor: `#TAG ${tag} no pedido do builder`,
      evidencia: `prompt sha256 ${ctx.promptSha256}`,
      razao: `o modo ${tag} não prevê pausa humana ao fim do bloco ${bloco.fases.join('-')}`,
    });
  } else {
    registrar(dir, ctx.thread.id, TIPOS_DE_EVENTO.pausaHumana, {
      fase: ctx.fase,
      slug: ctx.slug,
      sessionId,
      previstaSobre: bloco.pausaSobre,
      estado: 'prevista ao fim do bloco',
    });
  }

  const sessao: SessaoComPerfil = {
    ...(controlador ? { controlador } : {}),
    slug: ctx.slug,
    fase: ctx.fase,
    bloco: bloco.fases.join('-'),
    sessionId,
    runtime: ctx.runtime,
    despachadaEm: agora(),
    promptPath: path.relative(ctx.raiz, ctx.promptPath),
    promptSha256: ctx.promptSha256,
    verificada,
    ...(ctx.perfil ? { perfil: ctx.perfil } : {}),
    ...(ctx.canal ? { canal: ctx.canal } : {}),
    ...(ctx.correlacao ? { correlacao: ctx.correlacao } : {}),
  };
  ctx.thread.sessoes.push(sessao);
  // `ultimoUso` e informativo: store indisponivel nao desfaz um despacho ja provado.
  if (ctx.perfil) { try { registrarUsoDePerfil(ctx.raiz, ctx.perfil.id, sessao.despachadaEm); } catch { /* informativo */ } }
  ctx.thread.faseAtual = ctx.fase;
  gravarThread(ctx.raiz, ctx.thread);
  // I-36 (T7): a conducao deixa de ser do ato de despachar e passa a ser da janela da sessao.
  vincularConducaoDaSessao(ctx, sessionId);
  // I-51 (RM-047): as outras maquinas veem a fase nova; so com a fabrica compartilhada.
  publicarEmSegundoPlano(ctx.raiz);
  if (ctx.runtime === 'codex' || ctx.runtime === 'claude-bg' || ctx.runtime === 'grok') registrarObservacao(ctx, sessao, dir, controlador, sensores);
  return sessao;
}

/**
 * I-36 (T7): o lease de execucao sobrevive ao `ork phase run`, porque quem executa e a sessao. Ele
 * so sai quando a fase termina (a prova da I-34 no ledger) ou com prova de abandono (D7).
 */
function vincularConducaoDaSessao(ctx: ContextoDeDespacho, sessionId: string): void {
  const sessao = { sessionId, runtime: ctx.runtime, perfil: ctx.perfil?.id ?? null };
  const prazoMs = ctx.prazoDaSessaoMs ?? PRAZO_DE_SESSAO_PADRAO_MS;
  if (ctx.conducao) { ctx.conducao.converterEmSessao({ ...sessao, prazoMs }); return; }
  try {
    registrarConducaoDaSessao(ctx.raiz, ctx.thread.id, { canal: ctx.canal ?? 'cli', correlacao: ctx.correlacao ?? null,
      operacao: ctx.origem.startsWith('retry') ? 'retry.run' : 'phase.run', fase: ctx.fase, promptSha256: ctx.promptSha256,
      identidade: ctx.identidade?.dispatchId ?? null, prazoMs }, sessao);
  } catch { /* a conducao protege a worktree; um despacho ja provado nao se desfaz por falta dela */ }
}

/** I-36: o prazo do lease de uma sessao do bloco: o limite de duracao dele, ou o padrao. */
export function prazoDaSessao(limites: { duracaoMs: number } | null): number {
  return limites?.duracaoMs ? limites.duracaoMs + MARGEM_DO_PRAZO_MS : PRAZO_DE_SESSAO_PADRAO_MS;
}

/**
 * D4: registro da fonte e arranque do observador no ponto comum a `phase` e `retry`.
 * Sem CLI manual e sem segundo runtime: quem despacha e prova a sessao inicia a observacao.
 */
function registrarObservacao(ctx: ContextoDeDespacho, sessao: SessaoDaThread, dir: string,
  controlador?: string, sensores?: { logPath?: string; processoPath?: string; reciboPath?: string }): void {
  const mesmoDespacho = (e: Record<string, unknown>) => e.sessionId === sessao.sessionId && e.despachoEm === sessao.despachadaEm;
  // I-33 (N1): o GO codex registra o HEAD do despacho, como a fonte claude-bg; ele revela commit pelo shell no checkpoint.
  // RM-131 (R2): com a fonte recusada, quem o guarda é o erro do despacho, e a prova por commit não se perde.
  const head = ctx.runtime === 'codex' && ctx.fase === 'GO' ? { head: ctx.headNoDespacho ?? null } : {};
  try {
    // I-34: claude-bg observa pela fonte nativa; no PLAN o registro guarda o sha de base do artefato.
    // RM-067 (F2, D8): o grok observa o stream e os recibos do supervisor; o HEAD do GO vem de antes do despacho.
    // RM-067 (F3): a pasta da sessao mora na casa do perfil do despacho; sem perfil, na do processo.
    const fonte = ctx.runtime === 'grok' ? (sensores?.logPath && sensores.processoPath && sensores.reciboPath
      ? fonteGrokDoDespacho(ctx.raiz, ctx.thread.id, ctx.fase, ctx.cwd,
        { logPath: sensores.logPath, processoPath: sensores.processoPath, reciboPath: sensores.reciboPath },
        ctx.perfil ? diretorioDoPerfil(ctx.perfil) : casaDoGrok(),
        { head: ctx.headNoDespacho, ...(ctx.artefatoNoDespacho !== undefined ? { artefato: ctx.artefatoNoDespacho } : {}) })
      : null)
      : ctx.runtime === 'claude-bg' ? fonteClaudeDoDespacho(ctx.raiz, ctx.thread.id, ctx.fase, ctx.cwd,ctx.headNoDespacho)
      : sensores?.logPath ? { logPath: sensores.logPath, processoPath: sensores.processoPath, reciboPath: sensores.reciboPath, ...head }
      : controlador ? { controlador, cwd: ctx.cwd, ...head } : null;
    if (!fonte) return;
    prepararFonteWatcher(ctx.raiz, sessao.sessionId, fonte);
    const eventos = lerLedger(dir);
    if (!eventos.some(e => e.tipo === 'session_sensor_registered' && mesmoDespacho(e))) {
      registrar(dir, ctx.thread.id, 'session_sensor_registered', { fase: ctx.fase,
        sessionId: sessao.sessionId, despachoEm: sessao.despachadaEm, ...fonte, ...(ctx.perfil ? { perfil: ctx.perfil } : {}) });
    }
    // A primitiva verifica identidade/prontidao e ignora registros antigos sem prova.
    iniciarWatcher(ctx.raiz, sessao.sessionId);
  } catch (e) {
    // O watcher já gravou o aviso deste despacho.
    if (e instanceof ErroWatcherIndisponivel) return;
    registrar(dir, ctx.thread.id, 'session_watcher_error', { fase: ctx.fase, sessionId: sessao.sessionId,
      despachoEm: sessao.despachadaEm, motivo: 'runtime.unavailable', ...recusaDaFonteNoDespacho(e),
      origem: 'phase.dispatch', ...(controlador ? { controlador } : {}), ...head });
  }
}

export interface OpcoesRun {
  fase: Fase;
  prompt: string;
  /** Runtime explicito (`claude-bg` | `codex`); sem ele vale o setup do bloco, depois o manifesto. */
  runtime?: string;
  model?: string;
  effort?: string;
  dryRun?: boolean;
  /** Memoria ja aberta (testes e chamadas em lote). Sem ela, o `ork` abre a do manifesto. */
  memoria?: Memoria;
  /** I-33: perfil explicito do store; sem ele, o primeiro disponivel do runtime. */
  perfil?: string;
  /** I-36 (D6): canal de origem; sem ele, o que a borda declarou (`canalDoProcesso`). */
  canal?: CanalDeConducao;
  /** I-36 (T10): conversa ou mensagem que originou o pedido. */
  correlacao?: string;
  /** I-36 (D2): espera a vez ate este prazo em vez de recusar na hora. */
  esperarMs?: number;
  /**
   * RM-058 N2 (A1 da rodada 2 do CHECK): a espera da baseline do despacho na fila de recursos pesados, com o aviso de
   * quem espera; sem ela, o `esperarMs` e depois o padrao curto do verify.
   */
  filaPesada?: ConducaoDoVerify['filaPesada'];
  /**
   * RM-037 (defeito 1, achado A3 do CHECK): `false` no MCP, que executa confinado e com prazo. O despacho
   * que precisaria da baseline recusa com `baseline.pendente` e o comando do CLI, em vez de rodar a suite.
   */
  baselinePeloDespacho?: boolean;
  /** RM-121 F6a: a leitura das obrigatorias do time. So os testes trocam; o CLI e o MCP usam a do produto. */
  lerTime?: (opcoes: OpcoesDaLeitura) => LeituraFeita;
}

/** RM-121 F6a: o que veio dos times neste despacho, so em quantidades e motivos. O detalhe por time fica no `ork memory status`. */
export interface ObrigatoriasNoDespacho {
  /** Quantos times do projeto foram lidos ou tiveram uma falta. */
  times: number;
  /** Quantas obrigatorias estao no prompt e, delas, quantas foram enviadas por outra pessoa. */
  obrigatorias: number; deOutraPessoa: number;
  naoCouberam: number; naoConferem: number; comSegredo: number;
  /** O que faltou, com quantos times. Zero e a falta que nao e de um time, como o arquivo de destinos danificado. */
  motivos: { motivo: string; times: number }[];
  /** O resultado de cada time foi gravado. Sem isso, o `ork memory status` pode mostrar uma leitura anterior. */
  guardada: boolean;
}

export interface ResultadoRun {
  controlador?: string;
  thread: Thread;
  slug: string;
  promptPath: string;
  promptSha256: string;
  comando: string[];
  sessionId: string | null;
  verificada: boolean;
  pausaAoFim: boolean;
  dryRun: boolean;
  /** Runtime, modelo e esforco EFETIVAMENTE usados (o mesmo trio carimbado no ledger). */
  runtime: string;
  model: string;
  effort: string;
  /** Gate tipado reprovou antes do despacho (bloco B1). */
  bloqueado: boolean;
  /** RM-037 (defeito 3): `concurrency.limite` e a recusa do portao de vaga do projeto. */
  motivo: MotivoGate | 'concurrency.limite' | MotivoDeCapacidadeDoPerfil | 'baseline.pendente' | null;
  violacoes: ViolacaoDePolicy[];
  /** Bloco B3: pedido criado na fila duravel quando o despacho morreu por rate limit. */
  naFila?: PedidoDeRetomada | null;
  erro?: string;
  /** Correcao especifica de uma recusa anterior ao despacho, quando o gate a conhece. */
  correcao?: string;
  /** I-36 (T14): mesma fase e mesmo prompt de quem ja conduz: nenhuma sessao nova foi aberta. */
  idempotente?: boolean;
  /** I-36: quem conduz, quando o pedido foi recusado ou atendido pela sessao em andamento. */
  conducao?: ConducaoAtual;
  /** I-36 (T12): a recusa tipada, com as tres acoes e o texto para o humano. */
  recusa?: RecusaDeConducao;
  /** RM-037 (defeito 3): a recusa por vaga, com quem ocupa e a correcao. */
  vaga?: VagaRecusada;
  /** RM-121 F6a: so no GOAL que leu um time ou teve uma falta. */
  obrigatoriasDoTime?: ObrigatoriasNoDespacho;
}

/**
 * RM-037 (rm037defeito, defeito 1): o despacho precisa gravar a baseline antes de soltar o bloco? O codex
 * roda em sandbox que so grava a worktree; o estado canonico fica fora dela, e `ork verify --baseline`
 * de dentro da sessao morre em EROFS (rollouts 01a0ecff e 01a0ed16, 29/09/2026). A sessao parava antes
 * do GO, porque a skill exige a baseline antes da primeira linha. Vale para o despacho real do codex
 * com sandbox que nao grava o estado, num bloco que tem GO a partir da entrada, sem baseline gravada.
 */
export function baselineDoDespachoNecessaria(carregado: ManifestoCarregado, threadId: string, opcoes: OpcoesRun): boolean {
  if (opcoes.dryRun) return false;
  const { raiz, manifesto } = carregado;
  const thread = lerThread(raiz, threadId);
  if (thread.status === 'fechada') return false;
  // Pedido que nem resolve o trio (runtime trocado sem modelo) recebe a recusa do proprio despacho.
  let runtime: string;
  try { runtime = resolverDespacho(manifesto, opcoes, configDoBloco(lerSetup(raiz), thread.modo, opcoes.fase)).runtime; }
  catch { return false; }
  if (runtime !== 'codex' || manifesto.runtime.sandbox === 'danger-full-access') return false;
  const bloco = blocoDaThread(thread, opcoes.fase);
  if (!bloco.fases.slice(bloco.fases.indexOf(opcoes.fase)).includes('GO')) return false;
  return !lerLedger(dirThread(raiz, thread.id)).some((e) => e.tipo === TIPOS_DE_EVENTO.baselineGravada);
}

/**
 * Grava a baseline do despacho quando ela e necessaria, pela mesma `gravarBaseline` do CLI e fora do lock
 * HITL. O despacho (`ork phase run`, e o redespacho do `ork retry` quando o fallback leva ao codex) chega
 * aqui depois de passar por todos os portoes e RETENDO a conducao que tomou (B-1 e A-1r do CHECK 4): a
 * baseline roda como reentrada dessa mesma conducao, sem `conducao_recusada` e sem soltar a reserva do dono
 * ou a sessao bloqueada que a tomada sucedeu. A segunda passada do despacho usa a tomada retida.
 */
export function garantirBaselineDoDespacho(carregado: ManifestoCarregado, threadId: string, opcoes: OpcoesRun,
  identidade?: string): void {
  if (!baselineDoDespachoNecessaria(carregado, threadId, opcoes)) return;
  try {
    gravarBaseline(carregado, threadId, undefined,
      { canal: opcoes.canal ?? canalDoProcesso(), correlacao: opcoes.correlacao ?? null, ...(identidade ? { identidade } : {}),
        filaPesada: { esperarMs: opcoes.esperarMs, ...opcoes.filaPesada } }, 'phase.run');
  } catch (e) { if (!(e instanceof ErroDeConducao)) throw e; }
}

/** A leitura do time que este despacho usa em todas as passadas, com o que ja saiu dela. */
interface TimeNoDespacho {
  leitura: LeituraFeita;
  /** As quantidades do ultimo prompt montado. */
  resumo?: ObrigatoriasNoDespacho;
  /** O sha256 do ultimo prompt com evento no ledger: a espera pela vaga repete a passada, e o evento e um so. */
  registradoEm?: string;
}

/**
 * RM-121 F6a: le as obrigatorias do time para o GOAL de uma thread de item, fora de #Fast e com pelo menos um time
 * configurado. No resto, `null`, sem chamar o `orkmind`. Roda fora da trava da thread, que recusaria uma resposta do dono
 * enquanto um time nao responde. O despacho que a pausa humana vai recusar nao le.
 *
 * Nenhum erro da leitura para o GOAL. O que ela nao previu vira motivo, sem a mensagem, que pode ter caminho ou conexao.
 */
function lerTimeParaODespacho(carregado: ManifestoCarregado, threadId: string, opcoes: OpcoesRun): TimeNoDespacho | null {
  if (opcoes.fase !== 'GOAL') return null;
  const { raiz, manifesto } = carregado, thread = lerThread(raiz, threadId);
  if (thread.modo === 'fast' || !temTimeConfigurado()) return null;
  if (pausaSemAprovacaoNoDespacho(raiz, thread, opcoes.fase)) return null;
  const lingua = linguaDoPrompt(carregado, opcoes.fase);
  try {
    if (itemParaLerOTime(raiz, thread) === null) return null;
    return { leitura: (opcoes.lerTime ?? lerObrigatoriasDoTime)({ raiz, manifesto, lingua }) };
  } catch {
    const imprevisto: MotivoDaLeitura = 'memory.list.unexpected';
    return { leitura: { memorias: [], times: [], faltas: [imprevisto], lidaEm: agora(), entraram: [], guardada: true } };
  }
}

/** O arquivo de destinos danificado conta como configurado: a falta dele e dita no GOAL. */
function temTimeConfigurado(): boolean {
  try { return lerDestinos().length > 0; } catch { return true; }
}

/** Quem usa esta maquina, em cada inscricao dos times. A que nao da para ler fica fora. */
function pessoasDestaMaquina(): Set<string> {
  const pessoas = new Set<string>();
  try {
    for (const { inscricaoId } of lerDestinos()) {
      try { pessoas.add(personIdDaInscricao(inscricaoId)); } catch { /* sem a inscricao, nenhuma memoria deste time entrou */ }
    }
  } catch { /* o arquivo de destinos danificado ja saiu como falta */ }
  return pessoas;
}

/** As quantidades do prompt montado, ja com os tres limites. Sem time lido e sem falta, nada a dizer. */
function resumirOTime({ times, faltas, guardada }: LeituraFeita, { entraram, naoCouberam }: PromptComOTime): ObrigatoriasNoDespacho | undefined {
  if (times.length + faltas.length === 0) return undefined;
  const motivos = new Map(faltas.map((motivo) => [motivo, 0]));
  for (const { motivo } of times) if (motivo !== null) motivos.set(motivo, (motivos.get(motivo) ?? 0) + 1);
  const eu = entraram.length > 0 ? pessoasDestaMaquina() : new Set<string>();
  return {
    times: times.length, obrigatorias: entraram.length, deOutraPessoa: entraram.filter(({ request }) => !eu.has(request.person_id)).length,
    naoCouberam, naoConferem: times.reduce((n, time) => n + time.naoConferem, 0), comSegredo: times.reduce((n, time) => n + time.comSegredo, 0),
    motivos: [...motivos].map(([motivo, n]) => ({ motivo, times: n })), guardada,
  };
}

/**
 * Despacha a fase pelo runtime adapter e registra tudo no ledger da thread. As obrigatorias do time sao lidas uma vez,
 * depois da espera da vez e antes da primeira trava, e valem para todas as passadas.
 */
export function rodarFase(carregado: ManifestoCarregado, threadId: string, opcoes: OpcoesRun): ResultadoRun {
  const rodar = (retida?: ConducaoTomada): ResultadoRunRetido => opcoes.dryRun ? rodarFaseSobLock(carregado, threadId, opcoes, time) :
    comLockHitl(carregado.raiz, threadId, () => rodarFaseSobLock(carregado, threadId, opcoes, time, retida));
  // I-36 (D2): `--esperar` espera a vez FORA do lock HITL (que serializa respostas do dono) e so
  // depois repete o pedido. Sem ele, a recusa sai na hora.
  // RM-037 (defeito 3): a vaga do projeto espera do mesmo jeito, fora do lock, antes de repetir.
  const prazo = opcoes.esperarMs && opcoes.esperarMs > 0 && !opcoes.dryRun ? Date.now() + opcoes.esperarMs : null;
  let time: TimeNoDespacho | null = null;
  for (let primeira = true; ; primeira = false) {
    if (prazo) {
      esperarConducaoLivre(carregado.raiz, threadId, Math.max(0, prazo - Date.now()));
      esperarVaga(carregado, threadId, Math.max(0, prazo - Date.now()));
    }
    if (primeira) time = lerTimeParaODespacho(carregado, threadId, opcoes);
    let r: ResultadoRunRetido = rodar();
    // RM-037 (defeito 1; N3 e G2 do CHECK 2, B-1 e A-1r do CHECK 4): o despacho so pede a baseline depois de
    // passar por todos os portoes, retendo a conducao que tomou (orfa liberada, sucessao feita, reserva
    // usada). Ela e gravada aqui, fora do lock HITL (que e nao bloqueante e recusaria respostas do dono por
    // minutos), como reentrada da tomada retida, e o despacho repete uma vez com ela. No MCP, que nao roda a
    // suite, a pendencia volta como esta e a tomada ja foi devolvida.
    const retida = r.retida;
    if (retida) {
      delete r.retida;
      // A segunda passada converte a tomada em sessao ou a devolve; devolver de novo e inocuo, e o `finally`
      // cobre tambem a excecao (lock HITL ocupado, por exemplo: R5-A1 do CHECK 5).
      try {
        garantirBaselineDoDespacho(carregado, threadId, opcoes, retida.identidade);
        r = rodar(retida);
      } finally { retida.devolver(); }
    }
    const esperavel = r.motivo === 'conducao.em-andamento' || r.motivo === 'concurrency.limite' ||
      r.motivo === MOTIVO_LIMITE_DO_PERFIL;
    if (!esperavel || !prazo || Date.now() >= prazo) {
      // RM-117: quem desiste da espera pelo perfil sai da fila da conta; nenhuma entrada fica para tras.
      if (r.motivo === MOTIVO_LIMITE_DO_PERFIL && prazo && !opcoes.dryRun) sairDaFilaDoPerfil(raizDoEstado(carregado.raiz), threadId);
      return time?.resumo ? { ...r, obrigatoriasDoTime: time.resumo } : r;
    }
    // S-5 do CHECK 3: a vaga pode ter sido tomada entre a espera e a tomada; espera um pouco antes de repetir.
    // RM-117: a vaga do perfil tambem; a entrada da thread na fila da conta e renovada a cada tentativa.
    if (r.motivo === 'concurrency.limite' || r.motivo === MOTIVO_LIMITE_DO_PERFIL) dormir(Math.min(2000, Math.max(0, prazo - Date.now())));
  }
}

/**
 * RM-120 (D1, D9, D12, D19): o primeiro bloco pausado ANTERIOR ao bloco da fase alvo sem aprovacao humana
 * provada da pausa, ou null. Le `thread.blocos`, entao vale para variante de ciclo e para modo aposentado;
 * o salto de bloco tambem e conferido, porque todo bloco pausado anterior precisa da sua aprovacao. A
 * aprovacao precisa casar a fase final e o `pausaSobre` do bloco (`ehAprovacaoDaPausa`) e ter o recibo
 * reconferido (`aprovacaoHumanaProvada`); a de `escalacao:*` e a sem prova nao fecham a pausa. Somente leitura.
 */
export function pausaSemAprovacaoNoDespacho(raiz: string, thread: Thread, fase: Fase): BlocoDeLoop | null {
  const alvo = thread.blocos.findIndex((b) => b.fases.includes(fase));
  const pausados = alvo > 0 ? thread.blocos.slice(0, alvo).filter((b) => b.pausa) : [];
  if (pausados.length === 0) return null;
  const eventos = lerLedger(dirThread(raiz, thread.id));
  return pausados.find((b) => !eventos.some((e) => ehAprovacaoDaPausa(e, b) &&
    aprovacaoHumanaProvada(raiz, thread.id, e))) ?? null;
}

/** RM-120: a recusa tipada `human.pending` do portao, sem prompt, sem sessao e sem nada gravado. */
function recusaDaPausa(thread: Thread, fase: Fase, bloco: BlocoDeLoop, opcoes: OpcoesRun): ResultadoRunRetido {
  const ultima = bloco.fases[bloco.fases.length - 1];
  const erro = `human.pending: o bloco ${bloco.fases.join('-')} pausa ao fim de ${ultima} sobre ${bloco.pausaSobre}` +
    ` e ainda nao tem aprovacao humana; ${fase} so e despachada depois dela, e nada foi gravado`;
  return { thread, slug: '', promptPath: '', promptSha256: '', comando: [], sessionId: null, verificada: false,
    pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
    runtime: opcoes.runtime ?? '', model: opcoes.model ?? '', effort: opcoes.effort ?? '',
    bloqueado: true, motivo: 'human.pending', violacoes: [], erro, correcao: `ork gate request ${thread.id}` };
}

/** A primeira passada que parou para a baseline devolve a tomada retida junto (interno ao `rodarFase`). */
type ResultadoRunRetido = ResultadoRun & { retida?: ConducaoTomada };

function rodarFaseSobLock(
  carregado: ManifestoCarregado,
  threadId: string,
  opcoes: OpcoesRun,
  time: TimeNoDespacho | null,
  /**
   * A tomada que a primeira passada reteve para a baseline (CHECK 4). Com ela, esta e a repeticao: nao toma a
   * conducao de novo e nao grava de novo os avisos da primeira passada (S-1 do CHECK 3).
   */
  tomadaPrevia?: ConducaoTomada
): ResultadoRunRetido {
  const segundaPassada = tomadaPrevia !== undefined;
  const { raiz, manifesto } = carregado;
  const thread = lerThread(raiz, threadId);
  const fase = opcoes.fase;
  const dir = dirThread(raiz, thread.id);
  // RM-120 (D1, D9, D12): o portao do bloco seguinte vem antes de qualquer escrita, inclusive do
  // diretorio de trabalho. Sem `gate_blocked`: a recusa e o retorno, como na `baseline.pendente`.
  const semAprovacao = pausaSemAprovacaoNoDespacho(raiz, thread, fase);
  if (semAprovacao) return recusaDaPausa(thread, fase, semAprovacao, opcoes);
  if (!opcoes.dryRun) garantirDiretorioDoTrabalho(raiz, thread.id);
  const slug = slugDaSessao(thread, fase);
  // Resolve UMA vez o trio runtime/modelo/esforco: o mesmo objeto vai ao runtime adapter,
  // ao ledger e a resposta do CLI. Resolver duas vezes e o caminho curto para o ledger
  // dizer um modelo e o runtime receber outro. O setup do bloco (feature #setup) entra
  // aqui: cada bloco de cada modo pode abrir a sessao com runtime/modelo/esforco proprios.
  const setup = lerSetup(raiz);
  const doBloco = configDoBloco(setup, thread.modo, fase);
  const { runtime, model, effort } = resolverDespacho(manifesto, opcoes, doBloco);
  const limites = limitesDoBloco(manifesto, setup, thread.modo, fase);
  const rt = resolverRuntime(runtime);
  // Bloco B6: a memoria entra ANTES do hash. O prompt que o ledger carimba e o mesmo que
  // o agente recebe, memoria injetada inclusa.
  const memoria = opcoes.memoria ?? abrirMemoria(carregado);
  const { prompt, injecao, time: noPrompt, comBloco } = montarPromptComMemoria(carregado, thread, fase, opcoes.prompt, memoria, time?.leitura);
  const sha = hashDoPrompt(prompt);
  if (time && noPrompt) time.resumo = resumirOTime(time.leitura, noPrompt);
  const promptPath = path.join(dir, 'prompts', `${slug}-${fase.toLowerCase()}-${sha.slice(0, 8)}.md`);

  // Gate tipado do bloco B1: as policies do manifesto valem ANTES do despacho, em
  // qualquer modo. Prompt reprovado nem chega a ser gravado em disco: gravar um prompt
  // com credencial e criar um segundo vazamento no proprio repositorio.
  // RM-008 (fatia 3): as licoes que viraram policy recebem os fatos da thread, calculados aqui.
  const blocoDespachado = blocoDaThread(thread, fase);
  const violacoes = avaliarPolicies(manifesto, {
    gate: 'phase.dispatch', prompt, threadId: thread.id, modo: thread.modo, fase,
    bloco: thread.blocos.indexOf(blocoDespachado) + 1,
    blocoComGo: blocoDespachado.fases.includes('GO'),
    // RM-037 (defeito 1): a baseline que o proprio despacho vai gravar conta como existente. O ensaio conta a
    // que o despacho real gravaria (S2 do CHECK final), para nao mandar rodar a baseline que o CLI ja grava.
    temBaseline: lerLedger(dir).some((e) => e.tipo === TIPOS_DE_EVENTO.baselineGravada) ||
      (opcoes.baselinePeloDespacho !== false && baselineDoDespachoNecessaria(carregado, thread.id, { ...opcoes, dryRun: false })),
    fallbackDoBloco: fallbackDoBloco(setup, thread.modo, fase),
  });
  const bloqueiam = bloqueantes(violacoes);
  // Warn registra e segue: o aviso vai ao ledger (fora do ensaio) e o despacho continua.
  if (!opcoes.dryRun && !segundaPassada) {
    for (const v of avisos(violacoes)) {
      registrar(dir, thread.id, TIPOS_DE_EVENTO.politicaAviso, { gate: 'phase.dispatch', fase, slug,
        policy: v.policy, detalhe: v.detalhe, correcao: v.correcao, modo: thread.modo });
    }
  }
  if (bloqueiam.length > 0) {
    const detalhe = bloqueiam.map((v) => `${v.policy}: ${v.detalhe}`).join('; ');
    // Bloco B3: violacao de CUSTO sai tipada como tal. E o que permite a politica de
    // retry recusar reexecucao automatica dela sem reabrir o nome da policy aqui.
    const motivoDoLote = motivoDominante(bloqueiam);
    registrarGateBloqueado(dir, thread.id, {
      gate: 'phase.dispatch',
      motivo: motivoDoLote,
      modo: thread.modo,
      detalhe,
      correcao: bloqueiam.map((v) => v.correcao).join('; '),
      fase,
      slug,
      evidencia: `prompt sha256 ${sha} (nao gravado em disco)`,
    });
    return {
      thread,
      slug,
      promptPath,
      promptSha256: sha,
      comando: [],
      sessionId: null,
      verificada: false,
      pausaAoFim: pausaNaThread(thread, fase),
      dryRun: opcoes.dryRun === true,
      runtime,
      model,
      effort,
      bloqueado: true,
      motivo: motivoDoLote,
      violacoes,
      erro: detalhe,
    };
  }
  // I-43 (D4, viga a): a validacao por runtime diferente e cobrada no MESMO portao
  // por onde todo despacho ja passa. Trocar um portao por outro no mesmo lugar e a
  // mudanca que o CHECK consegue conferir lendo um diff.
  const erroDeRuntime = runtimeCruzadoParaDespacho(thread, fase, runtime);
  if (erroDeRuntime) {
    registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'runtime.autoconferencia',
      modo: thread.modo, detalhe: erroDeRuntime, fase, slug,
      correcao: `ork phase run ${thread.id} CHECK --runtime <outro> --prompt "<pedido>"` });
    return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
      verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
      runtime, model, effort, bloqueado: true, motivo: 'runtime.autoconferencia', violacoes, erro: erroDeRuntime };
  }
  // RM-047 (P1): sandbox afrouxado pelo manifesto so despacha com a confirmacao local desta maquina.
  const erroDePostura = recusaDePostura(raiz, manifesto, runtime);
  if (erroDePostura) {
    const postura = posturaAfrouxada(manifesto) ?? '';
    if (!opcoes.dryRun) registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'policy.violation',
      modo: thread.modo, detalhe: erroDePostura, correcao: comandoDeConfirmacao(postura), fase, slug });
    return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
      verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
      runtime, model, effort, bloqueado: true, motivo: 'policy.violation', violacoes, erro: erroDePostura };
  }
  const erroDeEstado = estadoParaDespacho(raiz, thread, opcoes.dryRun);
  if (erroDeEstado) {
    registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'tree.blocked',
      modo: thread.modo, detalhe: erroDeEstado, correcao: `ork worktree sync ${thread.id}`, fase, slug });
    return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
      verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
      runtime, model, effort, bloqueado: true, motivo: 'tree.blocked', violacoes, erro: erroDeEstado };
  }
  // I-36 (T7, T14): validado o pedido, a conducao da thread, antes de tocar a worktree. A mesma fase com o
  // mesmo prompt de quem conduz devolve a sessao em andamento sem chamar o adapter; outro pedido recebe a recusa.
  // Na repeticao, a identidade e a da tomada retida: a sessao reentra pela identidade gravada no lease (D4).
  const identidade = tomadaPrevia ? { ...novaIdentidadeDeDespacho(thread.id, fase), dispatchId: tomadaPrevia.identidade }
    : novaIdentidadeDeDespacho(thread.id, fase);
  const canal = opcoes.canal ?? canalDoProcesso();
  const pedidoDeConducao: PedidoDeConducao = pedidoDeConducaoDaFase({ canal, correlacao: opcoes.correlacao ?? null, fase,
    promptSha256: sha, identidade: identidade.dispatchId, prazoMs: prazoDaSessao(limites) });
  const ocupadaPor = (ocupada: ConducaoOcupada, gravarNoLedger: boolean): ResultadoRun => {
    const base = { thread, slug, promptPath, promptSha256: sha, comando: [] as string[], verificada: false,
      pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true, runtime, model, effort, violacoes: [] as ViolacaoDePolicy[] };
    const atual = ocupada.atual;
    if (ocupada.idempotente && atual) {
      if (gravarNoLedger) registrar(dir, thread.id, TIPOS_DE_EVENTO.despachoIdempotente, { fase, promptSha256: sha, canal,
        sessionId: atual.sessao, conducao: { canal: atual.canal, desde: atual.desde },
        razao: 'mesma fase e mesmo prompt de quem ja conduz: a sessao em andamento atende o pedido, sem sessao nova e sem cota' });
      return { ...base, sessionId: atual.sessao, bloqueado: false, motivo: null, idempotente: true, conducao: atual };
    }
    const recusa = recusaDeConducao(thread.id, atual, pedidoDeConducao);
    if (gravarNoLedger) registrarRecusa(raiz, recusa);
    return { ...base, sessionId: null, bloqueado: true, motivo: 'conducao.em-andamento', erro: recusa.texto, recusa,
      ...(atual ? { conducao: atual } : {}) };
  };
  // RM-037 (defeito 3): o limite de sessoes do projeto vale no despacho, nao so no board. A recusa nao abre
  // sessao nem toca a worktree; o `slot_refused` e a prova, fora da conta de atividade da thread.
  const recusaPorVaga = (semVaga: VagaRecusada): ResultadoRun => {
    if (!opcoes.dryRun) {
      registrar(dir, thread.id, TIPOS_DE_EVENTO.vagaRecusada, { gate: 'phase.dispatch', motivo: 'concurrency.limite', fase, slug,
        limite: semVaga.limite, ocupam: semVaga.ocupam, detalhe: semVaga.detalhe, correcao: semVaga.correcao,
        evidencia: 'conducao exec:<thread> de sessao viva nas outras threads do projeto' });
    }
    return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
      verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
      runtime, model, effort, bloqueado: true, motivo: 'concurrency.limite', violacoes, erro: `${semVaga.detalhe}; ${semVaga.correcao}`,
      vaga: semVaga };
  };
  let conducao: ConducaoTomada | null = null;
  // RM-117 (D11): a reserva da vaga no perfil limitado. Sem sessao, o `finally` a libera; adaptador que lanca deixa o
  // lancamento incerto contado; sessao aberta (mesmo com erro depois do id) vincula a reserva.
  let reservaDoPerfil: ReservaDePerfil | null = null;
  let desfechoDaReserva = 'liberar' as 'liberar' | 'incerta' | 'vinculada';
  if (opcoes.dryRun) {
    // O ensaio nao toma nada, mas diz a verdade: com conducao em andamento, o despacho real seria recusado.
    const atual = conducaoDaThread(raiz, thread.id);
    if (atual) return ocupadaPor({ ok: false, idempotente: atual.fase === fase && atual.promptSha256 === sha, atual }, false);
    const semVaga = vagaDoDespacho(carregado, thread.id);
    if (semVaga) return recusaPorVaga(semVaga);
  } else if (tomadaPrevia) {
    // R5-B1 do CHECK 5: entre a sucessao da sessao blocked (1a passada) e aqui, a suite rodou com o lock HITL
    // livre. Sob o lock de novo, o runtime confirma que a sucedida continua parada; se o dono a respondeu,
    // ela recebe o lease de volta e este pedido espera a vez.
    if (!tomadaPrevia.sucessaoAindaVale()) {
      tomadaPrevia.devolver();
      return ocupadaPor({ ok: false, idempotente: false, atual: conducaoDaThread(raiz, thread.id) }, true);
    }
    conducao = tomadaPrevia;
  } else {
    const tomada = tomarConducao(raiz, thread.id, pedidoDeConducao);
    if (!tomada.ok) return ocupadaPor(tomada, true);
    conducao = tomada;
  }
  try {
    if (conducao) {
      // A vaga e a baseline sao conferidas COM a conducao tomada (N2, N3 do CHECK 2): a tomada consulta o
      // runtime, libera a orfa e faz a sucessao, e nenhum desses caminhos pode furar o limite nem soltar o
      // codex sem baseline. Quem recusa antes da sessao DEVOLVE o que a tomada consumiu (A-1 do CHECK 3),
      // pelo `finally`.
      const semVaga = vagaDoDespacho(carregado, thread.id, undefined, conducaoDaThread(raiz, thread.id)?.desde);
      if (semVaga) return recusaPorVaga(semVaga);
      if (baselineDoDespachoNecessaria(carregado, thread.id, opcoes)) {
        const erro = `baseline.pendente: o bloco com GO no ${runtime} precisa da baseline antes do despacho` +
          (opcoes.baselinePeloDespacho === false ? ', e o MCP nao roda a suite' : ', e ela nao foi gravada') +
          `; rode ork verify ${thread.id} --baseline pelo CLI e repita o despacho`;
        const pendente: ResultadoRunRetido = { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
          verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: false,
          runtime, model, effort, bloqueado: true, motivo: 'baseline.pendente', violacoes, erro };
        // Na primeira passada do CLI e do retry, a tomada fica retida para a baseline (o `finally` nao a solta).
        if (opcoes.baselinePeloDespacho !== false && !segundaPassada) { pendente.retida = conducao; conducao = null; }
        return pendente;
      }
    }
    const cwd = diretorioDaThread(raiz, thread);
    // O pedido explicito precisa sobreviver mesmo quando o despacho para antes de escolher ou abrir a conta.
    // `perfil` continua sendo o destino efetivo; misturar os dois quebraria a rotacao por falha da propria conta.
    const perfilPedido = opcoes.perfil !== undefined ? { id: opcoes.perfil, runtime } : undefined;
    // RM-063 (F3): o prompt vai ao disco e ao ledger, com o sha256, ANTES do contexto do runtime e do adaptador. No
    // incidente de 12/10/2026 a fase morreu no despacho e o `ork retry run` saiu com "nao ha despacho falho registrado
    // em GO com prompt gravado"; daqui em diante, toda tentativa deixa o prompt que o retry redespacha sem pedir o texto.
    if (comBloco) gravarSoParaAConta(promptPath, prompt);
    else gravar(promptPath, prompt);
    const promptNoLedger = { promptPath: path.relative(raiz, promptPath), promptSha256: sha };
    if (!opcoes.dryRun) {
      registrar(dir, thread.id, TIPOS_DE_EVENTO.promptGravado, { fase, slug, modo: thread.modo, runtime, model, effort, cwd,
        ...promptNoLedger, origem: 'phase.run', canal, ...(opcoes.correlacao ? { correlacao: opcoes.correlacao } : {}), identidade,
        ...(perfilPedido ? { perfilPedido } : {}) });
    }
    if (time?.resumo && noPrompt) {
      const { leitura, resumo } = time;
      // O limite do prompt inteiro deixou mais alguma fora: o resultado guardado passa a ter os numeros do prompt.
      if (noPrompt.entraram.length < leitura.entraram.length) resumo.guardada = guardarLeitura(leitura, noPrompt.entraram, leitura.lidaEm);
      if (!opcoes.dryRun && time.registradoEm !== sha) {
        const { guardada: _, ...quantidades } = resumo;
        registrar(dir, thread.id, TIPOS_DE_EVENTO.timeLido, { fase, slug, promptSha256: sha, ...quantidades,
          hashes: noPrompt.entraram.map(({ request }) => hashDoPedido(request)) });
        time.registradoEm = sha;
      }
    }
    const correcaoDoRetry = textoDoCatalogo((m) => m.phase.retryMesmoPrompt(thread.id, sha.slice(0, 12)));
    let contextoRuntime: ContextoRuntime | undefined;
    try { contextoRuntime = contextoDoProjeto(raiz, runtime, cwd, thread.id); }
    catch (e) {
      const detalhe = (e as Error).message;
      const erro = e instanceof ErroDoCatalogo
        ? textoDoCatalogo((m) => `runtime.unavailable: ${e.montar(m)}`)
        : `runtime.unavailable: ${detalhe}`;
      const host = runtime === 'claude-bg' ? 'claude-code' : runtime === 'codex' ? 'codex' : null;
      const correcao = detalhe.startsWith('runtime.context.installation:') && host
        ? textoDoCatalogo((m) => m.phase.repararAdaptador(host, thread.id, sha.slice(0, 12))) : correcaoDoRetry;
      registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'runtime.unavailable',
        modo: thread.modo, detalhe: erro, fase, slug, ...(opcoes.dryRun ? {} : { ...promptNoLedger, correcao }),
        ...(perfilPedido ? { perfilPedido } : {}) });
      return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
        verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
        runtime, model, effort, bloqueado: true, motivo: 'runtime.unavailable', violacoes, erro, correcao };
    }
    if (contextoRuntime) contextoRuntime.identidade = identidade;
    // I-33 (D2, D4, D7): o perfil sai do store com o login conferido. Sem perfil disponivel, o
    // despacho nao sai pela conta errada: o prompt ja gravado fica registrado para a rotacao do
    // retry (outro runtime da ordem de fallback, ou a fila), com o motivo tipado.
    let escolha: EscolhaDePerfil;
    try { escolha = perfilParaDespacho(carregado, thread, fase, runtime, { perfil: opcoes.perfil, dryRun: opcoes.dryRun, origem: 'phase.run',
      esperar: (opcoes.esperarMs ?? 0) > 0 }); }
    catch (e) { escolha = { perfil: null, configurados: 0, erro: (e as Error).message }; }
    reservaDoPerfil = escolha.reserva ?? null;
    if (escolha.semVaga) {
      // RM-117 (D12): perfil no limite e sem alternativa. Nada roda e nada e cobrado: o `slot_refused` tipado e a prova,
      // fora da conta de atividade da thread, e o prompt ja gravado fica para a vez na fila.
      const semVaga = escolha.semVaga;
      const correcao = textoDoCatalogo((m) => m.phase.perfilSemVagaCorrecao(thread.id, semVaga.perfil));
      if (!opcoes.dryRun) {
        registrar(dir, thread.id, TIPOS_DE_EVENTO.vagaRecusada, { gate: 'phase.dispatch', motivo: MOTIVO_LIMITE_DO_PERFIL, fase, slug,
          runtime, perfil: semVaga.perfil, limite: semVaga.limite, ocupadas: semVaga.ocupadas, aFrente: semVaga.aFrente,
          naFila: semVaga.naFila, posicao: semVaga.posicao, detalhe: escolha.erro, correcao, ...promptNoLedger,
          evidencia: 'sessoes vivas da conta pela fonte do accounts check --detalhe e reservas sob a trava da conta' });
      }
      return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
        verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
        runtime, model, effort, bloqueado: true, motivo: MOTIVO_LIMITE_DO_PERFIL, violacoes,
        erro: `${escolha.erro}; ${correcao}`, correcao };
    }
    if (escolha.erro) {
      const motivo = escolha.motivo ?? 'runtime.unavailable';
      const erro = perfilPedido
        ? textoDoCatalogo((m) => m.retry.perfilPedidoRecusado(perfilPedido.id, perfilPedido.runtime, motivo, escolha.erro!))
        : `${motivo}: ${escolha.erro}`;
      if (!opcoes.dryRun) {
        const semPerfil: ContextoDeDespacho = { identidade, raiz, thread, fase, slug, promptPath, promptSha256: sha, runtime, cwd, model, effort,
          origem: 'phase.run', canal, correlacao: opcoes.correlacao ?? null, ...(perfilPedido ? { perfilPedido } : {}) };
        registrar(dir, thread.id, TIPOS_DE_EVENTO.despachoFalhou, { ...dadosDoDespacho(semPerfil, []), erro });
        registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo, modo: thread.modo, detalhe: erro,
          correcao: perfilPedido
            ? textoDoCatalogo((m) => m.retry.correcaoDoPerfilPedido(perfilPedido.id, perfilPedido.runtime, motivo, thread.id))
            : motivo === 'cost.violation'
              ? 'refaca o login do perfil pela assinatura (claude auth login --claudeai ou codex login com ChatGPT) e rode ork accounts check; perfil de provider pago nunca despacha'
              : 'ork accounts list mostra o estado de cada perfil; ork retry run segue pela ordem de fallback ou pela fila',
          fase, slug, runtime, origem: 'phase.run', ...promptNoLedger, ...(perfilPedido ? { perfilPedido } : {}) });
      }
      return { thread, slug, promptPath, promptSha256: sha, comando: [], sessionId: null,
        verificada: false, pausaAoFim: pausaNaThread(thread, fase), dryRun: opcoes.dryRun === true,
        runtime, model, effort, bloqueado: true, motivo, violacoes, erro };
    }
    const perfil = escolha.perfil ?? undefined;

    // A injecao e evidencia: o ledger diz quantos itens entraram, de que colecao e de onde,
    // para que "o prompt tinha a decisao D2" seja verificavel depois sem reler o prompt.
    if (injecao.itens.length > 0) {
      registrar(dir, thread.id, TIPOS_DE_EVENTO.memoriaInjetada, {
        fase,
        slug,
        regime: injecao.regime,
        decisoes: injecao.decisoes,
        licoes: injecao.licoes,
        regras: injecao.regras,
        itens: injecao.itens.map((i) => `${i.id}:${i.colecao}:${i.location}`),
        promptSha256: sha,
      });
    }
    if (memoria.estado.motivo && memoria.estado.pedido === 'orkmind') {
      registrar(dir, thread.id, TIPOS_DE_EVENTO.memoriaDegradada, {
        fase,
        slug,
        pedido: memoria.estado.pedido,
        efetivo: memoria.estado.efetivo,
        motivo: memoria.estado.motivo,
        detalhe: memoria.estado.detalhe,
        correcao: memoria.estado.correcao,
      });
    }

    const pausaAoFim = pausaNaThread(thread, fase);
    const modoDaSessao = modoDaSessaoDoBloco(thread, fase);
    const claimsSchema = fase === 'GO' && runtime === 'codex'
      ? schemaDeClaimsDoPacote()
      : undefined;
    // I-33 (N1): lido antes de a sessao existir; depois dela, um commit rapido ja estaria no HEAD. RM-067: o grok tambem.
    const headNoDespacho = fase === 'GO' && ['codex','claude-bg','grok'].includes(runtime) && !opcoes.dryRun
      ? headDaWorktree(cwd) : undefined;
    // RM-067 (D8): a base do artefato do grok tambem sai antes do despacho, que espera a pasta da sessao.
    const artefatoNoDespacho = runtime === 'grok' && !opcoes.dryRun ? baseDoArtefato(raiz, thread.id, fase) : undefined;
    const telemetria = resolverTelemetriaDoRuntime(runtime, {
      thread: thread.id,
      fase,
      dispatchId: identidade.dispatchId,
    });
    const pedidoAoRuntime: PedidoDeDespacho = {
      prompt,
      nome: slug,
      cwd,
      model,
      effort,
      dryRun: opcoes.dryRun,
      sandbox: manifesto.runtime.sandbox,
      logDir: path.join(dir, 'sessoes'),
      vinculo: { thread: thread.id, fase, promptSha256: sha },
      contextoRuntime,
      ...(perfil ? { perfil } : {}),
      ...(modoDaSessao.plano ? { colaboracao: 'plan' as const } : {}),
      ...(claimsSchema ? { outputSchema: claimsSchema } : {}),
      // `thread.base.branch` vira a branch fonte quando a thread ganha worktree
      // (`ork/<slug>`). O review nativo precisa comparar essa fonte com a base de
      // integração do projeto; usar a própria fonte produz um diff vazio.
      ...(modoDaSessao.revisaoNativa && runtime === 'codex' ? { reviewBaseBranch: manifesto.worktree.base_branch } : {}),
      ...(limites ? { duracaoMaximaMs: limites.duracaoMs } : {}),
      // I-36 (D4): a sessao filha herda a identidade do despacho e o canal; e assim que ela reentra.
      ambienteExtra: ambienteDaConducao(identidade.dispatchId, thread.id, canal),
      ...(telemetria ? { telemetria } : {}),
    };
    const ctx: ContextoDeDespacho = {
      identidade,
      canal,
      correlacao: opcoes.correlacao ?? null,
      ...(conducao ? { conducao } : {}),
      prazoDaSessaoMs: pedidoDeConducao.prazoMs,
      raiz,
      thread,
      fase,
      slug,
      promptPath,
      promptSha256: sha,
      runtime,
      cwd,
      model,
      effort,
      origem: 'phase.run',
      ...(perfil ? { perfil } : {}),
      ...(perfilPedido ? { perfilPedido } : {}),
      ...(headNoDespacho !== undefined ? { headNoDespacho } : {}),
      ...(artefatoNoDespacho !== undefined ? { artefatoNoDespacho } : {}),
    };
    let resultado: ResultadoDeDespacho;
    try { resultado = rt.despachar(pedidoAoRuntime); }
    catch (e) {
      desfechoDaReserva = 'incerta';
      // RM-063 (F3): o adaptador que lanca (o daemon do runtime fora do ar) deixa no ledger a falha do despacho com o
      // prompt e o sha256, e o gate tipado que o `ork retry run` le; o erro segue para quem chamou, como antes.
      if (!opcoes.dryRun) {
        const erro = `runtime.unavailable: o runtime adapter lancou no despacho: ${(e as Error).message}`;
        registrar(dir, thread.id, TIPOS_DE_EVENTO.despachoFalhou, { ...dadosDoDespacho(ctx, []), erro });
        registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'runtime.unavailable', modo: thread.modo,
          detalhe: erro, correcao: correcaoDoRetry, fase, slug, runtime, origem: 'phase.run', ...promptNoLedger,
          ...(perfilPedido ? { perfilPedido } : {}),
          evidencia: 'excecao real do runtime adapter no despacho, nao relato do agente' });
      }
      throw e;
    }
    const comum = dadosDoDespacho(ctx, resultado.comando);
    if (reservaDoPerfil && resultado.sessionId) {
      desfechoDaReserva = 'vinculada';
      try { vincularReserva(reservaDoPerfil.id, resultado.sessionId); } catch { /* a reserva pendente segue contando pelo dono */ }
    }

    if (opcoes.dryRun) {
      return {
        thread,
        slug,
        promptPath,
        promptSha256: sha,
        comando: resultado.comando,
        sessionId: null,
        verificada: false,
        pausaAoFim,
        dryRun: true,
        // O ensaio NAO toca no ledger (a garantia do B0 continua de pe), mas devolve o
        // par resolvido: e assim que o `--dry-run` mostra o modelo que seria despachado.
        runtime,
        model,
        effort,
        bloqueado: false,
        motivo: null,
        violacoes,
      };
    }

    if (!resultado.ok || !resultado.sessionId) {
      const erro = resultado.erro ?? 'sem sessionId na saida do runtime';
      // RM-063 (F3, GO-FIX): o `claude --bg` que sai com erro, ou estoura o prazo, depois de dizer o id deixa a sessao
      // aberta; o id vai a falha e ao gate, para o retry conferir que ela morreu antes de redespachar.
      const daSessao = resultado.sessionId ? { sessionId: resultado.sessionId } : {};
      registrar(dir, thread.id, TIPOS_DE_EVENTO.despachoFalhou, {
        ...comum,
        controlador: resultado.controlador,
        erro,
        stderr: resultado.stderr.slice(0, 500),
        ...daSessao,
      });

      // I-33 (D1, D5): a CONTA recusou o despacho. Nada rodou, entao nada foi produzido: o perfil
      // sai do rodizio e o gate tipado fica para a rotacao do retry, que redespacha o mesmo prompt.
      const falha = resultado.falhaDeConta ?? null;
      if (falha) {
        try { marcarContaDaFalha(carregado, perfil, falha); } catch { /* o gate abaixo continua registrando a falha */ }
        registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: falha.motivo, modo: thread.modo, detalhe: erro,
          correcao: 'ork retry run rotaciona para o proximo perfil, para o runtime de fallback ou para a fila', fase, slug,
          runtime, origem: 'phase.run', falhaDeConta: falha, ...(perfil ? { perfil } : {}),
          ...(perfilPedido ? { perfilPedido } : {}),
          evidencia: 'saida real do runtime adapter no despacho, nao relato do agente' });
        return { thread, slug, promptPath, promptSha256: sha, comando: resultado.comando, controlador: resultado.controlador,
          sessionId: null, verificada: false, pausaAoFim, dryRun: false, runtime, model, effort, bloqueado: false,
          motivo: falha.motivo, violacoes, naFila: null, erro };
      }

      // Bloco B3: rate limit nao e falha seca. A fase morreu com HORA de volta, entao ela
      // vira pedido na fila duravel em vez de virar tarefa da memoria de alguem. O prompt
      // ja esta gravado em disco com o sha256 acima, e e ele que sera redespachado.
      const sinal = resultado.rateLimit ?? null;
      if (sinal) {
        registrar(dir, thread.id, TIPOS_DE_EVENTO.rateLimitDetectado, {
          fase,
          slug,
          fonte: sinal.fonte,
          resetEm: sinal.resetEm,
          trecho: sinal.trecho,
          evidencia: 'stderr real do runtime adapter, nao relato do agente',
        });
        const pedido = enfileirar(carregado, {
          thread: thread.id,
          fase,
          slug,
          promptPath,
          promptSha256: sha,
          cwd,
          model,
          effort,
          sinal,
          detalhe: erro,
          // RM-058 N4 (D17 da ork-rm058n4): o pedido do despacho do arco é do vigia do arco, e o `ork retry resume` não o retoma.
          ...(opcoes.correlacao ? { correlacao: opcoes.correlacao } : {}),
          // RM-067 (GO-FIX 1, A1): o pedido do grok volta pelo grok, com o modelo dele; o dos outros runtimes segue como antes.
          ...(runtime === 'grok' ? { runtime } : {}),
          ...(perfilPedido ? { runtime, perfil: perfilPedido.id, perfilPedido } : {}),
        });
        registrar(dir, thread.id, TIPOS_DE_EVENTO.rateLimitEnfileirado, {
          fase,
          slug,
          pedido: pedido.id,
          liberaEm: pedido.liberaEm,
          janelaEstimada: pedido.janelaEstimada,
          fonte: sinal.fonte,
          promptSha256: sha,
          correcao: `ork retry resume (ou aguarde ate ${pedido.liberaEm})`,
        });
        return {
          thread,
          slug,
          promptPath,
          promptSha256: sha,
          comando: resultado.comando,
          controlador: resultado.controlador,
          sessionId: null,
          verificada: false,
          pausaAoFim,
          dryRun: false,
          runtime,
          model,
          effort,
          bloqueado: false,
          motivo: 'runtime.rate-limited',
          violacoes,
          naFila: pedido,
          erro,
        };
      }

      // RM-055: o que so o dono resolve no terminal vira a pausa dele, com o comando exato e o que o ork
      // faz depois. O prompt ja esta gravado com o sha256 acima, e e ele que o retry re-despacha.
      const impedimento = registrarImpedimentoDoDono(dir, thread, { fase, slug, runtime, cwd, origem: 'phase.run',
        promptPath, promptSha256: sha, perfil, saida: `${resultado.stderr}\n${erro}` });
      if (impedimento) {
        return { thread, slug, promptPath, promptSha256: sha, comando: resultado.comando, controlador: resultado.controlador,
          sessionId: null, verificada: false, pausaAoFim, dryRun: false, runtime, model, effort, bloqueado: false,
          motivo: impedimento.motivo, violacoes, naFila: null, erro: `${impedimento.motivo}: ${impedimento.trecho}` };
      }

      // RM-063 (F3): a falha seca do adaptador vira gate tipado, com o prompt e o sha256. Antes so o `phase_dispatch_failed`
      // a registrava: o `ork retry plan` nao a via e a fase ficava parada sem ninguem saber.
      registrarGateBloqueado(dir, thread.id, { gate: 'phase.dispatch', motivo: 'runtime.unavailable', modo: thread.modo,
        detalhe: erro, correcao: correcaoDoRetry, fase, slug, runtime, origem: 'phase.run', ...promptNoLedger, ...daSessao,
        ...(perfilPedido ? { perfilPedido } : {}),
        evidencia: 'saida real do runtime adapter no despacho, nao relato do agente' });
      return {
        thread,
        slug,
        promptPath,
        promptSha256: sha,
        comando: resultado.comando,
          controlador: resultado.controlador,
        sessionId: null,
        verificada: false,
        pausaAoFim,
        dryRun: false,
        runtime,
        model,
        effort,
        bloqueado: false,
        motivo: 'runtime.unavailable',
        violacoes,
        naFila: null,
        erro,
      };
    }

    concluirDespacho(ctx, resultado.sessionId, resultado.verificada, resultado.comando, rt.fonteVerificacao,
      resultado.controlador, { logPath: resultado.logPath, processoPath: resultado.processoPath, reciboPath: resultado.reciboPath });

    return {
      thread,
      slug,
      promptPath,
      promptSha256: sha,
      comando: resultado.comando,
      sessionId: resultado.sessionId,
      controlador: resultado.controlador,
      verificada: resultado.verificada,
      pausaAoFim,
      dryRun: false,
      runtime,
      model,
      effort,
      bloqueado: false,
      motivo: null,
      violacoes,
    };
  } finally {
    // Despacho que nao virou sessao devolve a conducao, com o que a tomada consumiu (reserva do canal, sessao
    // blocked sucedida); o que virou ja a entregou a sessao, e devolver entao nao faz nada.
    conducao?.devolver();
    if (reservaDoPerfil && desfechoDaReserva !== 'vinculada') {
      try {
        if (desfechoDaReserva === 'incerta') marcarReservaIncerta(reservaDoPerfil.id); else liberarReserva(reservaDoPerfil.id);
      } catch { /* a reserva pendente sai pela reconciliacao do dono morto */ }
    }
  }
}

/** Tabela de `ork phase list`: o historico do ledger da thread. */
export function tabelaDoLedger(raiz: string, threadId: string): string {
  // Thread inexistente e erro, nao ledger vazio: o CLI precisa reprovar o id errado.
  lerThread(raiz, threadId);
  const eventos = lerLedger(dirThread(raiz, threadId));
  // RM-061 (F2a): a moldura e os rotulos vem do catalogo; o valor de cada evento (decisao, estado,
  // erro, detalhe) e dado do ledger e sai como foi gravado.
  const m = msg().phase;
  if (eventos.length === 0) {
    return m.ledgerVazio(threadId);
  }
  const linhas = eventos.map((e) => {
    const detalhe: string[] = [];
    if (e.fase) detalhe.push(String(e.fase));
    if (e.slug) detalhe.push(String(e.slug));
    if (e.sessionId) detalhe.push(m.sessao(String(e.sessionId).slice(0, 8)));
    if (e.decisao) detalhe.push(String(e.decisao));
    if (e.previstaSobre) detalhe.push(m.pausaSobre(msg().thread.pausaSobre(String(e.previstaSobre))));
    if (e.encontrada !== undefined) detalhe.push(m.noRuntime(!!e.encontrada));
    // Fato verificavel do despacho: o par modelo/esforco real, lido do proprio evento.
    if (e.model) detalhe.push(m.modelo(String(e.model), String(e.effort ?? '-')));
    // Eventos do bloco B1: motivo tipado, veredito e as provas do ship.
    if (e.motivo) detalhe.push(m.motivo(String(e.motivo)));
    if (e.claim) detalhe.push(`claim ${String(e.claim)}`);
    if (e.veredito) detalhe.push(m.veredito(String(e.veredito)));
    if (e.fonte && e.ocupacao !== undefined) {
      detalhe.push(m.ocupacao(e.ocupacao === null ? null : String(e.ocupacao), String(e.fonte)));
    }
    if (e.slugSugerido) detalhe.push(m.proximoSlug(String(e.slugSugerido)));
    if (e.lease) detalhe.push(`lease ${String(e.lease)}`);
    // Eventos do bloco B3: acao de retry, playbook da retomada e rodada de GO-FIX.
    if (e.acao) detalhe.push(m.acao(String(e.acao)));
    if (e.playbook) detalhe.push(`playbook ${String(e.playbook)}`);
    // Ensaio de 03/10/2026 (RM-049): na decisao autonoma o pedido e o objeto `ork.hitl/v2`, e a tabela
    // mostrava "pedido [object Object]"; do objeto sai o id curto.
    if (typeof e.pedido === 'string' && e.pedido !== '') detalhe.push(m.pedido(e.pedido));
    else if (e.pedido && typeof e.pedido === 'object' && typeof (e.pedido as { id?: unknown }).id === 'string') {
      detalhe.push(m.pedido((e.pedido as { id: string }).id.slice(0, 8)));
    }
    if (e.rodada !== undefined) detalhe.push(m.rodada(String(e.rodada)));
    if (e.cobertura) detalhe.push(m.cobertura(String(e.cobertura)));
    if (e.liberaEm) detalhe.push(m.liberaEm(formatarDataHora(String(e.liberaEm))));
    if (e.tentativa !== undefined && e.limite !== undefined) {
      detalhe.push(m.tentativa(String(e.tentativa), String(e.limite)));
    }
    if (e.mergeSha) detalhe.push(`merge ${String(e.mergeSha).slice(0, 8)}`);
    if (e.shaRemoto) detalhe.push(m.remoto(String(e.shaRemoto).slice(0, 8)));
    if (e.pushVerificado !== undefined) detalhe.push(m.pushProvado(!!e.pushVerificado));
    if (e.autorizadoPor) detalhe.push(m.autorizadoPor(String(e.autorizadoPor)));
    if (e.sobre) detalhe.push(m.sobre(String(e.sobre)));
    if (e.estado) detalhe.push(String(e.estado));
    if (typeof e.de === 'string' && typeof e.para === 'string') {
      detalhe.push(`${e.de} -> ${e.para}`);
    }
    if (e.dryRun === true) detalhe.push(m.ensaio);
    if (e.tipo === TIPOS_DE_EVENTO.worktreeCriada && e.dir) {
      detalhe.push(m.worktreeEm(String(e.branch), String(e.dir)));
    }
    if (e.inline !== undefined) {
      detalhe.push(m.triagem(String(e.inline), String(e.pointers), String(e.summaries)));
    }
    if (e.location) detalhe.push(m.ponteiro(String(e.location)));
    if (e.erro) detalhe.push(m.erro(String(e.erro)));
    if (e.detalhe && !e.decisao) detalhe.push(localizarTexto(String(e.detalhe)).slice(0, 90));
    if (e.modo && !e.fase) detalhe.push(m.modo(String(e.modo)));
    return [formatarDataHora(e.ts, { segundos: true }), e.tipo, detalhe.join(' | ')];
  });
  return `${tabela([...m.colunas], linhas)}\n${legendaDoFuso()}`;
}

/** Slug legivel por humano de uma sessao (usado nas mensagens do CLI). */
export function descreverSlug(slug: string): string {
  const p = parseSlug(slug);
  return p ? msg().thread.slug(p.produto, p.assunto, p.fases, p.rotacao) : slug;
}
