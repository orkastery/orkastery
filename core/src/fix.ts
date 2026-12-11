/**
 * GO-FIX e CHECK-REVERIFY automatizados (bloco B3).
 *
 * O melhor sub-loop do metodo era, ate aqui, manual: o CHECK reprovava, um humano lia o
 * relatorio, escrevia a spec da correcao, mandava de volta ao GO e depois lembrava de
 * reexecutar o CHECK inteiro. O B3 transforma esse ciclo em codigo, sem afrouxar nada:
 *
 *   - A spec do GO-FIX nasce do resultado REAL do `ork verify`, nao de prosa. Cada
 *     correcao carrega o motivo tipado que a originou, o alvo exato (claim, comando ou
 *     artefato), o comando que a julga e a saida real que provou a reprovacao.
 *   - A classificacao A/B segue a regra do metodo (DoD 10, skill `check-quality`):
 *     tipo A e uma linha ou equivalente e reexecuta so o que foi afetado; tipo B devolve
 *     a tarefa ao GO, e o CHECK seguinte e reexecucao COMPLETA. Rodada com um unico tipo
 *     B RECUSA reverify parcial, porque "parcial depois de tipo B nao e CHECK".
 *   - O veredito e POR CORRECAO, alem do veredito final da rodada.
 *
 * Onde o humano continua entrando: no LIMITE DE ESCALACAO. Estouradas as tentativas do
 * manifesto, a rodada sai `BLOQUEADO` e sobe para o humano, pausando QUALQUER modo,
 * inclusive `#Auto`. Ate esse limite, `#Maestro` e `#Auto` atravessam sozinhos.
 *
 * Este modulo nao reimplementa verificacao: quem diz a verdade continua sendo o
 * `ork verify` do B1, reexecutado no HEAD real.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { registrarGateBloqueado, saidaAceita } from './gates';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from './ledger';
import { ManifestoCarregado } from './manifest';
import { blocoDaThread, dirThread, lerThread } from './thread';
import {
  Correcao,
  MotivoGate,
  ResultadoDeComando,
  RodadaDeFix,
  Thread,
  TipoDeCorrecao,
} from './types';
import { agora, anexarJsonl, lerJsonl, proximoIdSequencial, shaCurto, tabela } from './util';
import { commitReal, ConducaoDoVerify, cwdDaThread, executar, ResultadoVerify, verificar } from './verify';
import { canalDoProcesso, comConducao, identidadeDoAmbiente, prazoDaVerificacao } from './conducao';
import { msg } from './locale';
import { redigirSegredos } from './hitl';
import { criarRodadaDeSaida, RodadaDeSaidaDoVerify } from './executor-do-verify';

export interface AchadoEstruturadoDoCheck {
  id: string;
  severidade: 'bloqueador' | 'aviso' | 'sugestao';
  arquivo: string;
  linha: number;
  descricao: string;
  reproduzir?: string;
}

export interface ParecerParaFix {
  veredito: string | null;
  sha256: string | null;
  achados: AchadoEstruturadoDoCheck[];
}

const LIMITE_DO_PARECER = 128 * 1024;

function vereditoBilíngue(texto: string): string {
  const linhasDeVeredito: string[] = [];
  const malformadas: string[] = [];
  const achados = new Set<string>();
  const mapa: Record<string, string> = {
    passou: 'PASSOU', reprovou: 'REPROVOU', 'precisa de mudanca': 'PRECISA DE MUDANCA', bloqueado: 'BLOQUEADO',
    passed: 'PASSOU', failed: 'REPROVOU', 'needs changes': 'PRECISA DE MUDANCA', blocked: 'BLOQUEADO',
  };
  for (const [i, linha] of texto.split(/\r?\n/).entries()) {
    const rotulo = /^[#>*_`\s-]*(?:veredito|verdict)[*_`\s]*:[*_`\s]*(.*?)\s*$/iu.exec(linha);
    if (!rotulo) continue;
    const listada = `${i + 1}: ${redigirSegredos(linha)}`;
    linhasDeVeredito.push(listada);
    const valor = rotulo[1].replace(/[*_`]+$/g, '').replace(/[.!]$/g, '').trim()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const canonico = mapa[valor];
    if (canonico) achados.add(canonico); else malformadas.push(listada);
  }
  if (linhasDeVeredito.length === 0) throw new Error('fix.check.veredito-ausente: docs/check.md');
  if (malformadas.length > 0 || achados.size !== 1) {
    throw new Error(`fix.check.veredito-malformado: ${[...malformadas, ...linhasDeVeredito].join(' | ')}`);
  }
  return [...achados][0];
}

/** RM-079: le somente docs/check.md e extrai achados sem claim no contrato bilíngue do CHECK. */
export function lerParecerParaFix(raiz: string, threadId: string): ParecerParaFix {
  const arquivo = path.join(dirThread(raiz, threadId), 'docs', 'check.md');
  let fd: number;
  try { fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('fix.check.ausente: docs/check.md');
    }
    throw new Error('fix.check.unsafe');
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > LIMITE_DO_PARECER) throw new Error('fix.check.unsafe');
    const bytes = fs.readFileSync(fd);
    if (bytes.length > LIMITE_DO_PARECER) throw new Error('fix.check.too-large');
    const texto = bytes.toString('utf8');
    const linhas = texto.split(/\r?\n/);
    const achados: AchadoEstruturadoDoCheck[] = [];
    const linhasMalformadas: string[] = [];
    const vistos = new Set<string>();
    const regra = /^\s*-\s+(A\d+)\s+\[(bloqueador|aviso|sugestao|blocker|warning|suggestion)\]\s+([A-Za-z0-9_./-]+):(\d+)\s+-\s+(.+?)\s*$/i;
    const severidade = (valor: string): AchadoEstruturadoDoCheck['severidade'] =>
      ({ blocker: 'bloqueador', warning: 'aviso', suggestion: 'sugestao' }[valor.toLowerCase()] as AchadoEstruturadoDoCheck['severidade'] | undefined)
      ?? valor.toLowerCase() as AchadoEstruturadoDoCheck['severidade'];
    for (let i = 0; i < linhas.length; i++) {
      const m = regra.exec(linhas[i]);
      if (!m) {
        if (/^\s*-\s+A\d+\b/i.test(linhas[i])) linhasMalformadas.push(`${i + 1}: ${redigirSegredos(linhas[i])}`);
        continue;
      }
      if (vistos.has(m[1])) throw new Error(`fix.check.finding.duplicado: ${m[1]}`);
      const relativo = path.posix.normalize(m[3]);
      if (relativo.startsWith('../') || relativo === '..' || path.posix.isAbsolute(relativo) || relativo.includes('\\')) {
        throw new Error(`fix.check.finding.path: ${m[3]}`);
      }
      if (Number(m[4]) < 1) throw new Error(`fix.check.finding.line: ${m[4]}`);
      const proxima = linhas[i + 1] ?? '';
      const reproducao = /^\s*(?:reproduzir|reproduce)\s*:\s*`([^`]+)`\s*$/i.exec(proxima);
      achados.push({ id: m[1], severidade: severidade(m[2]), arquivo: relativo, linha: Number(m[4]),
        descricao: redigirSegredos(m[5]), ...(reproducao ? { reproduzir: redigirSegredos(reproducao[1]) } : {}) });
      vistos.add(m[1]);
    }
    if (linhasMalformadas.length > 0) {
      throw new Error(`fix.check.finding.malformado: ${linhasMalformadas.join(' | ')}`);
    }
    return { veredito: vereditoBilíngue(texto), sha256: createHash('sha256').update(bytes).digest('hex'), achados };
  } finally { fs.closeSync(fd); }
}

/** Veredito de UMA correcao no CHECK-REVERIFY. */
export interface VereditoDeCorrecao {
  correcao: Correcao;
  aprovada: boolean;
  execucoes: ResultadoDeComando[];
  detalhe: string;
}

/** Resultado completo do CHECK-REVERIFY de uma rodada. */
export interface ResultadoDoReverify {
  thread: string;
  rodada: number;
  /** `completa` sempre que houver tipo B; `parcial` so quando a rodada inteira e tipo A. */
  cobertura: 'completa' | 'parcial';
  vereditos: VereditoDeCorrecao[];
  /** O `ork verify` completo, quando a cobertura exigiu. */
  verify: ResultadoVerify | null;
  veredito: 'PASSOU' | 'PRECISA DE MUDANCA' | 'BLOQUEADO';
  rodadas: number;
  limite: number;
  /** True quando o veredito subiu para o humano (pausa qualquer modo). */
  escalado: boolean;
  motivos: MotivoGate[];
  razao: string;
}

/** Armazem append-only das correcoes da thread. */
export function caminhoDosFixes(raiz: string, threadId: string): string {
  return path.join(dirThread(raiz, threadId), 'fixes.jsonl');
}

/** Todas as correcoes ja registradas na thread (a ultima gravacao de um id vence). */
export function lerCorrecoes(raiz: string, threadId: string): Correcao[] {
  return lerJsonl<Correcao>(caminhoDosFixes(raiz, threadId));
}

/** Correcoes de uma rodada especifica. */
export function correcoesDaRodada(raiz: string, threadId: string, rodada: number): Correcao[] {
  return lerCorrecoes(raiz, threadId).filter((c) => c.rodada === rodada);
}

/** Numero da ultima rodada de GO-FIX aberta na thread (0 quando nao houve nenhuma). */
export function ultimaRodada(raiz: string, threadId: string): number {
  return lerCorrecoes(raiz, threadId).reduce((max, c) => Math.max(max, c.rodada), 0);
}

/**
 * A classificacao A/B derivada do MOTIVO TIPADO, nao de julgamento de tamanho.
 *
 * O nucleo nao sabe medir "uma linha ou equivalente", entao ele nao finge saber: o
 * padrao e o CONSERVADOR (tipo B, devolve ao GO e exige reexecucao completa). O unico
 * caso que nasce tipo A e a alegacao sem comando de verificacao, em que a correcao E
 * literalmente anexar o comando (`ork claims verificar`), sem tocar em codigo.
 */
export function tipoDoMotivo(motivo: MotivoGate | 'check.finding'): TipoDeCorrecao {
  return motivo === 'claims.unverifiable' ? 'A' : 'B';
}

/**
 * Deriva as correcoes dirigidas do resultado REAL do `ork verify`.
 *
 * Uma correcao por item reprovado, nunca uma correcao guarda-chuva: "o CHECK reprovou"
 * nao e spec, e o GO-FIX precisa saber exatamente o que consertar e o que sera
 * reexecutado para julga-lo.
 */
export function derivarCorrecoes(
  thread: Thread,
  rodada: number,
  resultado: ResultadoVerify,
  idsUsados: string[]
): Correcao[] {
  const correcoes: Correcao[] = [];
  const ids = [...idsUsados];
  const proximo = (): string => {
    const id = proximoIdSequencial(ids, 'FX');
    ids.push(id);
    return id;
  };
  const nascer = (
    origem: MotivoGate,
    alvo: string,
    spec: string,
    verificar: string[],
    evidencia: string
  ): void => {
    correcoes.push({
      id: proximo(),
      thread: thread.id,
      rodada,
      tipo: tipoDoMotivo(origem),
      origem,
      alvo,
      spec,
      verificar,
      evidencia,
      estado: 'aberta',
      vereditoEm: null,
      detalheDoVeredito: '',
      commitQueFechou: null,
      criadaEm: agora(),
    });
  };

  for (const c of resultado.claims) {
    if (c.verificado || c.motivo === null) continue;
    const falhou = c.execucoes.find((e) => !e.ok);
    if (c.motivo === 'claims.unverifiable') {
      nascer(
        c.motivo,
        `claim ${c.claim.id}`,
        `A alegacao ${c.claim.id} sobre ${c.claim.arquivo} ("${c.claim.alegacao}") nao tem comando ` +
          'de verificacao. Anexe o comando que a comprova no HEAD real, ou retire a alegacao com ' +
          `motivo: ork claims verificar ${thread.id} ${c.claim.id} --comando "<comando>"`,
        [],
        c.detalhe
      );
      continue;
    }
    nascer(
      c.motivo,
      `claim ${c.claim.id}`,
      `A alegacao ${c.claim.id} sobre ${c.claim.arquivo} ("${c.claim.alegacao}") REPROVOU na ` +
        `reexecucao no HEAD real. ${c.detalhe}. Corrija o artefato ate o comando passar, ou ` +
        'retire a alegacao com motivo. Nao edite o comando para faze-lo passar.',
      c.claim.verificar,
      falhou ? `${falhou.comando} saiu com codigo ${falhou.code}:\n${falhou.resumo}` : c.detalhe
    );
  }

  for (const cmd of resultado.regressoes) {
    if (cmd.nome === 'security_scan' && resultado.motivos.includes('security.scan-unscanned')) continue;
    nascer(
      'verify.regression',
      `comando ${cmd.nome}`,
      `REGRESSAO: "${cmd.comando}" passava na baseline gravada antes do GO (commit ` +
        `${resultado.baseline ? shaCurto(resultado.baseline.commit) : 'desconhecido'}) e falha agora. Este defeito ` +
        'e desta thread, nao divida pre-existente. Corrija ate o comando voltar a passar.',
      [cmd.comando],
      `codigo ${cmd.code}:\n${cmd.resumo}`
    );
  }

  for (const cmd of resultado.falhasSemBaseline) {
    if (cmd.nome === 'security_scan' && resultado.motivos.includes('security.scan-unscanned')) continue;
    nascer(
      'verify.failed',
      `comando ${cmd.nome}`,
      `"${cmd.comando}" falha e NAO ha baseline para separar regressao de divida pre-existente. ` +
        'Corrija a falha, ou grave a baseline antes do GO com `ork verify <thread> --baseline` ' +
        'para que a proxima rodada saiba de quem e a culpa.',
      [cmd.comando],
      `codigo ${cmd.code}:\n${cmd.resumo}`
    );
  }

  return correcoes;
}

/** Achados sem claim entram na mesma rodada, mas so um novo parecer PASSOU consegue fecha-los. */
export function derivarCorrecoesDoParecer(thread: Thread, rodada: number, parecer: ParecerParaFix,
  idsUsados: string[]): Correcao[] {
  const ids = [...idsUsados];
  return parecer.achados.map((achado) => {
    const id = proximoIdSequencial(ids, 'FX');
    ids.push(id);
    return {
      id, thread: thread.id, rodada, tipo: 'B', origem: 'check.finding',
      alvo: `${achado.arquivo}:${achado.linha}`,
      spec: `${achado.id} [${achado.severidade}]: ${achado.descricao}. Corrija o artefato indicado; ` +
        'o fechamento exige um novo parecer independente com veredito PASSOU.',
      verificar: [],
      evidencia: [achado.reproduzir ? `reproduzir: ${achado.reproduzir}` : '',
        `parecer sha256 ${parecer.sha256 ?? 'ausente'}`].filter(Boolean).join('\n'),
      estado: 'aberta' as const, vereditoEm: null, detalheDoVeredito: '', commitQueFechou: null,
      achado: { id: achado.id, severidade: achado.severidade, arquivo: achado.arquivo, linha: achado.linha,
        ...(achado.reproduzir ? { reproduzir: achado.reproduzir } : {}) },
      parecerSha256: parecer.sha256 ?? undefined,
      criadaEm: agora(),
    };
  });
}

/** A spec EXATA que vai no prompt do GO-FIX. Sai dos dados, nunca de prosa livre. */
export function specDoGoFix(thread: Thread, rodada: number, correcoes: Correcao[]): string {
  const temTipoB = correcoes.some((c) => c.tipo === 'B');
  const linhas: string[] = [];
  linhas.push(`GO-FIX da thread ${thread.id}, rodada ${rodada}.`);
  linhas.push('');
  linhas.push(
    'O CHECK reprovou. Abaixo esta a spec EXATA de cada correcao, derivada do resultado real ' +
      'de `ork verify` no HEAD, com o comando que vai julgar cada uma no CHECK-REVERIFY.'
  );
  linhas.push('');
  for (const c of correcoes) {
    linhas.push(`${c.id} (tipo ${c.tipo}, motivo tipado ${c.origem}) alvo: ${c.alvo}`);
    linhas.push(`  o que fazer: ${c.spec}`);
    linhas.push(
      `  como sera julgado: ${c.verificar.length > 0 ? c.verificar.join(' && ') : '(sem comando proprio: o verify completo julga)'}`
    );
    linhas.push('  evidencia da reprovacao:');
    for (const l of c.evidencia.split('\n').slice(-6)) linhas.push(`    | ${l}`);
    linhas.push('');
  }
  linhas.push('Regras desta rodada:');
  linhas.push('- Corrija o ARTEFATO. Editar o comando de verificacao para faze-lo passar e fraude de gate.');
  linhas.push('- Um commit atomico por correcao, citando o id da correcao na mensagem.');
  linhas.push(
    temTipoB
      ? '- Ha correcao tipo B nesta rodada: o CHECK seguinte e reexecucao COMPLETA, nunca parcial.'
      : '- Rodada so de tipo A: o CHECK seguinte reexecuta as verificacoes afetadas.'
  );
  linhas.push('- Nao ha pausa humana dentro deste sub-loop; o veredito final e que sobe.');
  return linhas.join('\n');
}

export interface OpcoesAbrirRodada {
  /** Nao roda os comandos do manifesto, so as claims (verificacao rapida). */
  soClaims?: boolean;
  /** I-36 (T5): canal, identidade e espera da conducao da rodada. */
  conducao?: ConducaoDoVerify;
}

/**
 * I-36 (T5): o GO-FIX e o CHECK-REVERIFY executam na worktree, entao seguram a conducao da thread
 * do comeco ao fim. O `verificar` de dentro reentra no mesmo processo.
 */
function sobConducao<T>(carregado: ManifestoCarregado, threadId: string, operacao: 'fix.open' | 'fix.reverify',
  conducao: ConducaoDoVerify, executar: () => T): T {
  return comConducao(carregado.raiz, threadId, {
    canal: conducao.canal ?? canalDoProcesso(),
    correlacao: conducao.correlacao ?? null,
    operacao,
    identidade: conducao.identidade ?? identidadeDoAmbiente(threadId, process.env, carregado.raiz),
    prazoMs: prazoDaVerificacao(carregado.manifesto.verify.timeout_ms ?? 10 * 60 * 1000, 8),
    esperarMs: conducao.esperarMs,
  }, executar);
}

/**
 * Abre a rodada de GO-FIX a partir de um CHECK reprovado.
 *
 * A verdade vem do `ork verify` reexecutado agora: a rodada nao acredita em relatorio de
 * CHECK nenhum, nem no do proprio agente que acabou de rodar.
 */
export function abrirRodada(
  carregado: ManifestoCarregado,
  threadId: string,
  opcoes: OpcoesAbrirRodada = {}
): RodadaDeFix {
  return sobConducao(carregado, threadId, 'fix.open', opcoes.conducao ?? {}, () => abrirRodadaSobConducao(carregado, threadId, opcoes));
}

function abrirRodadaSobConducao(
  carregado: ManifestoCarregado,
  threadId: string,
  opcoes: OpcoesAbrirRodada
): RodadaDeFix {
  const { raiz } = carregado;
  const thread = lerThread(raiz, threadId);
  // RM-058 N2 (A1 da rodada 2 do CHECK): a espera da fila pesada que o `--esperar` do CLI pediu.
  const resultado = verificar(carregado, threadId, { soClaims: opcoes.soClaims, conducao: { filaPesada: opcoes.conducao?.filaPesada } });
  const rodada = ultimaRodada(raiz, threadId) + 1;
  const parecer = lerParecerParaFix(raiz, threadId);
  const parecerNegativo = parecer.veredito !== 'PASSOU';

  if (resultado.ok && resultado.motivos.length === 0 && !parecerNegativo) {
    return {
      thread: threadId,
      rodada: rodada - 1,
      veredito: 'PASSOU',
      correcoes: [],
      temTipoB: false,
      spec: '',
      motivos: [],
      abertaEm: agora(),
    };
  }

  const idsUsados = lerCorrecoes(raiz, threadId).map((c) => c.id);
  if (parecerNegativo && parecer.achados.length === 0 && resultado.ok) {
    throw new Error('fix.check.findings: parecer negativo sem achado estruturado; use A<n> [severidade] caminho:linha - descricao');
  }
  const doVerify = derivarCorrecoes(thread, rodada, resultado, idsUsados);
  const correcoes = [...doVerify, ...(parecerNegativo ? derivarCorrecoesDoParecer(thread, rodada, parecer,
    [...idsUsados, ...doVerify.map((c) => c.id)]) : [])];
  for (const c of correcoes) anexarJsonl(caminhoDosFixes(raiz, threadId), c);

  const temTipoB = correcoes.some((c) => c.tipo === 'B');
  const spec = specDoGoFix(thread, rodada, correcoes);
  registrar(dirThread(raiz, threadId), threadId, TIPOS_DE_EVENTO.fixAberto, {
    fase: 'CHECK',
    rodada,
    veredito: 'PRECISA DE MUDANCA',
    correcoes: correcoes.map((c) => ({ id: c.id, tipo: c.tipo, origem: c.origem, alvo: c.alvo })),
    temTipoB,
    motivos: resultado.motivos,
    commit: resultado.commit,
    evidencia: `ork verify reexecutado no HEAD ${resultado.commit} em ${resultado.cwd}`,
    parecer: parecer.sha256 ? { sha256: parecer.sha256, veredito: parecer.veredito, achados: parecer.achados.map((a) => a.id) } : null,
    reexecucaoCompletaObrigatoria: temTipoB,
  });

  return {
    thread: threadId,
    rodada,
    veredito: 'PRECISA DE MUDANCA',
    correcoes,
    temTipoB,
    spec,
    motivos: resultado.motivos,
    abertaEm: agora(),
  };
}

/** Regrava uma correcao com o veredito do reverify. */
function carimbar(raiz: string, correcao: Correcao, aprovada: boolean, detalhe: string, commit: string | null): Correcao {
  const atualizada: Correcao = {
    ...correcao,
    estado: aprovada ? 'aprovada' : 'reprovada',
    vereditoEm: agora(),
    detalheDoVeredito: detalhe,
    commitQueFechou: aprovada ? (correcao.commitQueFechou ?? commit) : null,
  };
  anexarJsonl(caminhoDosFixes(raiz, correcao.thread), atualizada);
  return atualizada;
}

export interface OpcoesReverify {
  /** Rodada a rever. Padrao: a ultima aberta. */
  rodada?: number;
  /**
   * Pedido explicito de reexecucao PARCIAL (so os comandos das correcoes).
   * Recusado quando a rodada tem correcao tipo B: parcial depois de tipo B nao e CHECK.
   */
  parcial?: boolean;
  /** I-36 (T5): canal, identidade e espera da conducao do CHECK-REVERIFY. */
  conducao?: ConducaoDoVerify;
}

/** O comando próprio e o verify completo do CHECK-REVERIFY compartilham esta rodada. */
export function executarComandosDoReverify(id: string, comandos: readonly string[], cwd: string,
  rodada: RodadaDeSaidaDoVerify): ResultadoDeComando[] {
  return comandos.map((cmd, i) => executar(`${id}.${i + 1}`, cmd, cwd,
    undefined, undefined, undefined, undefined, {}, rodada));
}

/**
 * CHECK-REVERIFY: veredito POR CORRECAO mais o veredito final da rodada.
 *
 * A cobertura nao e escolha de gosto. Rodada com tipo B e sempre `completa`; pedir
 * `--parcial` nela LANCA, em vez de degradar em silencio para uma verificacao mais
 * frouxa do que o metodo manda.
 */
export function reverificar(
  carregado: ManifestoCarregado,
  threadId: string,
  opcoes: OpcoesReverify = {}
): ResultadoDoReverify {
  return sobConducao(carregado, threadId, 'fix.reverify', opcoes.conducao ?? {}, () => reverificarSobConducao(carregado, threadId, opcoes));
}

function reverificarSobConducao(
  carregado: ManifestoCarregado,
  threadId: string,
  opcoes: OpcoesReverify
): ResultadoDoReverify {
  const { raiz, manifesto } = carregado;
  const thread = lerThread(raiz, threadId);
  const rodada = opcoes.rodada ?? ultimaRodada(raiz, threadId);
  if (rodada === 0) {
    throw new Error(
      `a thread ${threadId} nao tem rodada de GO-FIX aberta (abra com: ork fix open ${threadId})`
    );
  }
  const correcoes = correcoesDaRodada(raiz, threadId, rodada);
  if (correcoes.length === 0) {
    throw new Error(`rodada ${rodada} nao existe na thread ${threadId}`);
  }
  const temTipoB = correcoes.some((c) => c.tipo === 'B');
  if (opcoes.parcial && temTipoB) {
    throw new Error(
      `a rodada ${rodada} tem correcao tipo B (${correcoes
        .filter((c) => c.tipo === 'B')
        .map((c) => c.id)
        .join(', ')}): o CHECK seguinte e reexecucao COMPLETA. ` +
        'Parcial depois de tipo B nao e CHECK (DoD 10).'
    );
  }
  const cobertura: 'completa' | 'parcial' = opcoes.parcial && !temTipoB ? 'parcial' : 'completa';
  const cwd = cwdDaThread(raiz, thread);
  const rodadaDaSaida = criarRodadaDeSaida(raiz, threadId);

  const vereditos: VereditoDeCorrecao[] = correcoes.map((c) => {
    if (c.verificar.length === 0) {
      // Sem comando proprio a correcao nao se julga sozinha: quem decide e o verify
      // completo. Chamar isso de "aprovada" seria self-report com outro nome.
      return {
        correcao: c,
        aprovada: false,
        execucoes: [],
        detalhe: 'sem comando proprio de verificacao: o veredito depende do verify completo',
      };
    }
    const execucoes = executarComandosDoReverify(c.id, c.verificar, cwd, rodadaDaSaida);
    const falhou = execucoes.find((e) => !e.ok);
    return {
      correcao: c,
      aprovada: !falhou,
      execucoes,
      detalhe: falhou
        ? `"${redigirSegredos(falhou.comando)}" ainda sai com codigo ${falhou.code}`
        : `${execucoes.length} comando(s) reexecutado(s) com sucesso no HEAD real`,
    };
  });

  const verify = cobertura === 'completa' ? verificar(carregado, threadId, {
    conducao: { filaPesada: opcoes.conducao?.filaPesada }, rodada: rodadaDaSaida,
  }) : null;
  const parecer = lerParecerParaFix(raiz, threadId);

  for (const v of vereditos) {
    // Correcao sem comando proprio herda o veredito do verify completo, e so quando ele
    // roda: sem ele, ela continua aberta em vez de virar aprovada por conveniencia.
    const eAchado = v.correcao.origem === 'check.finding';
    const checkNovoPassou = eAchado && parecer.veredito === 'PASSOU' && parecer.sha256 !== v.correcao.parecerSha256;
    const aprovada = eAchado ? Boolean(verify?.ok && checkNovoPassou)
      : v.correcao.verificar.length === 0 ? (verify?.ok ?? false) : v.aprovada;
    v.aprovada = aprovada;
    if (eAchado) v.detalhe = checkNovoPassou
      ? 'novo parecer independente PASSOU e o verify completo ficou verde'
      : 'aguarda novo parecer independente com veredito PASSOU';
    v.correcao = carimbar(raiz, v.correcao, aprovada, v.detalhe,
      aprovada ? (verify?.commit ?? commitReal(cwd)) : null);
  }

  const rodadas = rodada;
  const limite = manifesto.retry.max_tentativas;
  const todasAprovadas = vereditos.every((v) => v.aprovada);
  const verifyOk = verify === null ? true : verify.ok;
  const motivos: MotivoGate[] = verify ? verify.motivos : [];

  let veredito: ResultadoDoReverify['veredito'];
  let escalado = false;
  let razao: string;
  if (todasAprovadas && verifyOk) {
    veredito = 'PASSOU';
    razao =
      `${vereditos.length} correcao(oes) aprovada(s) por comando reexecutado no HEAD real` +
      (verify ? `, com o verify completo verde no commit ${shaCurto(verify.commit)}` : '');
  } else if (rodadas >= limite) {
    veredito = 'BLOQUEADO';
    escalado = true;
    razao =
      `limite de escalacao atingido: ${rodadas} rodada(s) de GO-FIX para o limite de ${limite} ` +
      'do manifesto. Escalacao tipada pausa QUALQUER modo, inclusive #Auto.';
  } else {
    veredito = 'PRECISA DE MUDANCA';
    razao =
      `${vereditos.filter((v) => !v.aprovada).length} correcao(oes) ainda reprovada(s); ` +
      `rodada ${rodadas} de ${limite} antes da escalacao.`;
  }

  const dir = dirThread(raiz, threadId);
  registrar(dir, threadId, TIPOS_DE_EVENTO.reverifyConcluido, {
    fase: 'CHECK',
    rodada,
    cobertura,
    veredito,
    modo: thread.modo,
    bloco: blocoDaThread(thread, 'CHECK').fases.join('-'),
    vereditos: vereditos.map((v) => ({
      correcao: v.correcao.id,
      tipo: v.correcao.tipo,
      origem: v.correcao.origem,
      aprovada: v.aprovada,
      detalhe: v.detalhe,
    })),
    verify: verify ? { commit: verify.commit, ok: verify.ok, motivos: verify.motivos } : null,
    escalado,
    razao,
    evidencia: 'comandos reexecutados no HEAD real, um veredito por correcao',
  });

  if (escalado) {
    registrarGateBloqueado(dir, threadId, {
      gate: 'verify',
      motivo: 'human.pending',
      modo: thread.modo,
      detalhe: razao,
      evidencia: `rodada ${rodada} de GO-FIX/CHECK-REVERIFY na thread ${threadId}`,
      // RM-120 (D2): o retry_escalated gravado logo abaixo faz deste o pedido da escalacao, com o motivo explicito.
      correcao: saidaAceita('retry-escalado', threadId).comando,
      rodada,
      limite,
      pausaQualquerModo: true,
    });
    registrar(dir, threadId, TIPOS_DE_EVENTO.retryEscalado, {
      fase: 'CHECK',
      motivo: 'human.pending',
      origem: 'check.reverify',
      rodada,
      limite,
      modo: thread.modo,
      razao,
    });
  }

  return {
    thread: threadId,
    rodada,
    cobertura,
    vereditos,
    verify,
    veredito,
    rodadas,
    limite,
    escalado,
    motivos,
    razao,
  };
}

/** Quantas rodadas de GO-FIX a thread ja gastou (para o limite de escalacao). */
export function rodadasGastas(raiz: string, threadId: string): number {
  return lerLedger(dirThread(raiz, threadId)).filter((e) => e.tipo === TIPOS_DE_EVENTO.fixAberto)
    .length;
}

export interface StatusDaRodadaDeFix {
  thread: string;
  rodada: number;
  estado: 'sem-rodada' | 'aberta' | 'concluida';
  achados: Array<{ correcao: string; achado: string | null; origem: Correcao['origem']; arquivo: string | null;
    linha: number | null; estado: Correcao['estado']; commitQueFechou: string | null }>;
  faltam: string[];
}

export function statusDaRodada(raiz: string, threadId: string, rodada = ultimaRodada(raiz, threadId)): StatusDaRodadaDeFix {
  lerThread(raiz, threadId);
  if (rodada === 0) return { thread: threadId, rodada: 0, estado: 'sem-rodada', achados: [], faltam: [] };
  const correcoes = correcoesDaRodada(raiz, threadId, rodada);
  if (correcoes.length === 0) throw new Error(`rodada ${rodada} nao existe na thread ${threadId}`);
  const achados = correcoes.map((c) => ({ correcao: c.id, achado: c.achado?.id ?? null, origem: c.origem,
    arquivo: c.achado?.arquivo ?? null, linha: c.achado?.linha ?? null, estado: c.estado,
    commitQueFechou: c.commitQueFechou ?? null }));
  const faltam = achados.filter((a) => a.estado !== 'aprovada').map((a) => a.correcao);
  return { thread: threadId, rodada, estado: faltam.length ? 'aberta' : 'concluida', achados, faltam };
}

/** Texto de `ork fix open`. */
export function textoDaRodada(r: RodadaDeFix): string {
  const m = msg().operacao.restante.fix;
  if (r.correcoes.length === 0) {
    return m.semCorrecoes(r.thread);
  }
  const linhas: string[] = [];
  linhas.push(m.aberto(r.thread, r.rodada));
  linhas.push(m.veredito(m.vereditos[r.veredito] ?? r.veredito));
  linhas.push(m.motivos(r.motivos.join(', ')));
  linhas.push(m.reexecucao(r.temTipoB));
  linhas.push('');
  linhas.push(
    tabela(
      [...m.colunas],
      r.correcoes.map((c) => [
        c.id,
        c.tipo,
        c.origem,
        c.alvo,
        c.verificar.join(' && ') || m.verifyCompleto,
      ])
    )
  );
  linhas.push('');
  linhas.push(m.spec);
  linhas.push('');
  for (const l of r.spec.split('\n')) linhas.push(`  ${l}`);
  return linhas.join('\n');
}

/** Texto de `ork fix reverify`. */
export function textoDoReverify(r: ResultadoDoReverify): string {
  const m = msg().operacao.restante.fix;
  const linhas: string[] = [];
  linhas.push(m.reverify(r.thread, r.rodada));
  linhas.push(m.cobertura(m.coberturas[r.cobertura] ?? r.cobertura));
  linhas.push(m.rodadas(r.rodadas, r.limite));
  linhas.push('');
  linhas.push(m.porCorrecao);
  for (const v of r.vereditos) {
    linhas.push(m.correcao(v.correcao.id, v.correcao.tipo, v.aprovada, v.correcao.alvo));
    linhas.push(m.origem(v.correcao.origem));
    linhas.push(`      ${v.detalhe}`);
    for (const e of v.execucoes) {
      linhas.push(m.execucao(e.ok, e.comando));
    }
  }
  if (r.verify) {
    linhas.push('');
    linhas.push(m.verify(shaCurto(r.verify.commit), r.verify.ok, r.verify.motivos.join(', ')));
  }
  linhas.push('');
  linhas.push(m.final(m.vereditos[r.veredito] ?? r.veredito));
  linhas.push(`  ${r.razao}`);
  if (r.escalado) {
    linhas.push(m.escalado);
  }
  return linhas.join('\n');
}
