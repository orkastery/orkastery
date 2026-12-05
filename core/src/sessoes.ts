/**
 * `ork sessions`: observabilidade real das sessoes despachadas.
 *
 * A fonte da verdade e o runtime (`claude agents --json`), nunca o `thread.json`.
 * O `ork` cruza as duas visoes e denuncia divergencia em vez de repetir o self-report.
 */

import * as adapter from './adapters/claude-bg';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { inventariarSessoes, InventarioDeSessoes } from './sessoes-inventario';
import { lerPerfis, PerfilDeDespacho, perfilDeDespacho } from './runtime-profiles';
import { tabela } from './util';
import { raizDoEstado } from './estado-thread';
import { lerLedger, registrar } from './ledger';
import { dirThread, lerThread } from './thread';
import { msg } from './locale';
import type { ManifestoCarregado } from './manifest';
import { orientarSessao, type IdentidadeNativaDaSessao, type OrientacaoDaSessao } from './sessao-orientacao';
import { comLockDeSessao, exigirSessaoDespachada, resolverSessao } from './session-events';
import { controleNativo, type ControleSessao, type IdentidadeSessao } from './hitl-sessions';
import { conducaoDaThread, protegerParadaEntreCanais } from './conducao';
import type { CanalDeConducao, EventoLedger } from './types';

export function textoDoInventario(r: InventarioDeSessoes): string {
  const m = msg().operacao.restante.sessions.inventario;
  const linhas = [
    m.abertura(r.escopo.global, r.escopo.usuario, r.escopo.historico),
    m.fontes(r.fontes.map(f => `${f.origem} (${f.ausente ? m.fonteEstado.ausente : f.ok ? m.fonteEstado.ok : m.fonteEstado.falha})`).join('; ')),
    m.resumo(r.total, r.semThread, r.ambiguas, r.fantasmas, r.ok),
  ];
  // RM-056 (D4): a coluna PERFIL e o id do perfil (`processo` sem perfil), nunca o diretorio da conta.
  if (r.sessoes.length) linhas.push(tabela([...m.colunas],
    r.sessoes.map(s => [s.sessionId, s.runtime, s.perfil ?? m.processo,
      `${s.state ?? s.status ?? m.desconhecido}${s.fantasma ? ` (${m.fantasma})` : ''}`,
      s.vinculos.map(v => `${v.thread}/${v.fase}`).join(', ') || m.fora])));
  if (r.fantasmas > 0) linhas.push(m.explicacaoFantasma);
  for (const f of r.fontes.filter(f => !f.ok)) linhas.push(m.falha(f.detalhe));
  // Fatia 2 do ensaio da 0.5.0 (P1): a fonte ausente nao e falha, mas diz o que falta e como ter.
  for (const f of r.fontes.filter(f => f.ausente)) linhas.push(m.ausente(f.detalhe, f.correcao ?? null));
  return linhas.join('\n');
}

export function tabelaDeSessoes(raiz: string, todas = false): string {
  return textoDoInventario(inventariarSessoes(raiz, { todas }));
}

/** Ponto único usado pelos quatro adapters; não cria thread, sessão, gate ou bloqueio. */
export function orientacaoDaSessao(carregado: ManifestoCarregado,
  identidade: IdentidadeNativaDaSessao): OrientacaoDaSessao {
  return orientarSessao(carregado, identidade);
}

/**
 * RM-037 (defeitosdeco D-2): a sessao pelo id curto, id completo ou nome, procurada no ambiente do
 * processo e em cada perfil claude-bg do projeto (inclusive desativado, que ainda pode ter sessao
 * viva). So uma conta pode responder; duas viram recusa, nenhuma mantem a mensagem de antes.
 */
type LocalizacaoDaSessao = { achada: adapter.SessaoNaConta } |
  { texto: string; codigo: number; motivo: 'ausente' | 'ambigua' | 'falha' };

function localizarSessao(chave: string, raiz?: string | null): LocalizacaoDaSessao {
  const m = msg().operacao.restante.sessions.localizar;
  let perfis: PerfilDeDespacho[] = [];
  const falhas: string[] = [];
  if (raiz) {
    try { perfis = lerPerfis(raiz).perfis.filter(p => p.runtime === 'claude-bg').map(perfilDeDespacho); }
    catch (e) { falhas.push(`perfis: ${(e as Error).message}`); }
  }
  const r = adapter.acharSessaoNasContas(chave, perfis);
  falhas.push(...r.falhas);
  if (r.achadas.length === 1) return { achada: r.achadas[0] };
  if (r.achadas.length > 1) {
    const contas = r.achadas.map(a => `${a.perfil?.id ?? 'processo'} (${a.sessao.sessionId})`).join(', ');
    return { texto: m.ambigua(chave, contas), codigo: 1, motivo: 'ambigua' };
  }
  return { texto: m.ausente(chave, [...falhas, ...r.ausencias].join('; ')), codigo: 1,
    motivo: falhas.length ? 'falha' : 'ausente' };
}

/** Logs de uma sessao pelo id curto, id completo ou nome, lidos na conta onde ela esta. */
export function logsDaSessao(chave: string, linhas: number, raiz?: string | null): { texto: string; codigo: number } {
  const l = localizarSessao(chave, raiz);
  if (!('achada' in l)) return l;
  const { sessao, ambiente } = l.achada;
  const r = adapter.logsDaSessao(sessao.id ?? sessao.sessionId.slice(0, 8), linhas, ambiente);
  return { texto: r.texto, codigo: r.ok ? 0 : 1 };
}

export interface OpcoesDaParada {
  por?: string;
  motivo?: string;
  canal?: CanalDeConducao;
}

interface IntencaoDeParada {
  contrato: 'ork.session-stop-intent/v1';
  thread: string;
  fase: string;
  sessionId: string;
  despachoEm: string;
  origem: 'sessions.stop';
  por: string;
  canal: CanalDeConducao;
  motivo: string;
  criadoEm: string;
}

const UUID_COMPLETO = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TERMINAIS_CODEX = ['stopped', 'done', 'completed', 'exited', 'failed'];

function arquivoDaIntencao(dir: string, sessionId: string, despachoEm: string): string {
  const chave = createHash('sha256').update(`${sessionId}|${despachoEm}`).digest('hex');
  return path.join(dir, 'sessoes', `stop-intent-${chave}.json`);
}

/** O watcher usa a intencao privada durante a janela entre `turn/interrupt` e `sessao_morta`. */
export function paradaPedida(dir: string, eventos: readonly EventoLedger[], sessionId: string,
  despachoEm: string): IntencaoDeParada | null {
  const final = eventos.find(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop' &&
    e.sessionId === sessionId && e.despachoEm === despachoEm);
  if (final) return { contrato: 'ork.session-stop-intent/v1', thread: String(final.thread), fase: String(final.fase),
    sessionId, despachoEm, origem: 'sessions.stop', por: String(final.por), canal: final.canal as CanalDeConducao,
    motivo: String(final.motivo), criadoEm: final.ts };
  const arquivo = arquivoDaIntencao(dir, sessionId, despachoEm);
  try {
    const lida = JSON.parse(fs.readFileSync(arquivo, 'utf8')) as IntencaoDeParada;
    return lida.contrato === 'ork.session-stop-intent/v1' && lida.sessionId === sessionId &&
      lida.despachoEm === despachoEm && lida.origem === 'sessions.stop' ? lida : null;
  } catch { return null; }
}

const mesmaSessao = (a: IdentidadeSessao, b: IdentidadeSessao): boolean =>
  a.sessionId === b.sessionId && a.runtime === b.runtime && a.cwd === b.cwd &&
  a.instancia === b.instancia && a.estado === b.estado && a.turno === b.turno && a.bloqueio === b.bloqueio;

export interface DependenciasDaParada {
  /** Fronteira de teste: a CLI de produto nunca fornece outro controle. */
  controleCodex?: ControleSessao;
}

function pararCodex(chave: string, raiz: string, opcoes: OpcoesDaParada,
  dependencias: DependenciasDaParada): { texto: string; codigo: number } | null {
  const m = msg().operacao.restante.sessions.stopCodex;
  let resolvida: ReturnType<typeof resolverSessao>;
  try { resolvida = resolverSessao(raiz, chave); }
  catch (e) {
    if ((e as Error).message.includes('sessão desconhecida;')) return null;
    return { texto: m.invalida(m.detalhes.vinculoNaoResolvido), codigo: 1 };
  }
  const sessao = exigirSessaoDespachada(resolvida.sessao, chave);
  if (sessao.runtime !== 'codex' || !sessao.verificada || !sessao.controlador) {
    return { texto: m.invalida(m.detalhes.despachoNaoVerificado), codigo: 1 };
  }
  const por = opcoes.por?.trim() ?? '', motivo = opcoes.motivo?.trim() ?? '';
  if (!por || !motivo) return { texto: m.uso, codigo: 2 };
  const canal = opcoes.canal ?? 'cli';
  const thread = resolvida.thread, dir = dirThread(raiz, thread.id), eventos = lerLedger(dir);
  const cwd = path.resolve(thread.worktree ?? raiz);
  const despachos = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === chave &&
    e.runtime === 'codex' && e.fase === sessao.fase && e.promptSha256 === sessao.promptSha256 &&
    e.controlador === sessao.controlador && typeof e.cwd === 'string' && path.resolve(String(e.cwd)) === cwd);
  if (despachos.length !== 1 || !eventos.some(e => e.tipo === 'phase_dispatch_verified' &&
      e.sessionId === chave && e.encontrada === true)) {
    return { texto: m.invalida(m.detalhes.vinculoNaoComprovado), codigo: 1 };
  }
  const despacho = despachos[0], despachoEm = sessao.despachadaEm;
  const protecao = protegerParadaEntreCanais(raiz, thread.id, canal);
  if (!protecao.ok) {
    return { texto: m.invalida(m.detalhes.conducaoOcupada(protecao.anterior?.canal ?? null, canal)), codigo: 3 };
  }
  let controle;
  try { controle = dependencias.controleCodex ?? controleNativo('codex', raiz, thread.id, chave); }
  catch { protecao.liberar(); return { texto: m.invalida(m.detalhes.controllerIndisponivel), codigo: 1 }; }
  const observar = (): IdentidadeSessao | null => {
    const r = controle.consultar();
    if (!r.ok) throw new Error(m.detalhes.consultaFalhou);
    const achadas = r.sessoes.filter(s => s.sessionId === chave);
    if (achadas.length !== 1) throw new Error(m.detalhes.identidadeUnica);
    return achadas[0];
  };
  try {
    const antes = observar()!;
    if (TERMINAIS_CODEX.includes(antes.estado)) return { texto: m.invalida(m.detalhes.jaEncerrada), codigo: 1 };
    if (antes.runtime !== 'codex' || path.resolve(antes.cwd) !== cwd || !antes.instancia || !antes.turno) {
      return { texto: m.invalida(m.detalhes.identidadeDivergente), codigo: 1 };
    }
    const revalidada = observar()!;
    if (!mesmaSessao(antes, revalidada)) return { texto: m.invalida(m.detalhes.identidadeMudou), codigo: 1 };
    const anterior = protecao.anterior;
    const intencao: IntencaoDeParada = { contrato: 'ork.session-stop-intent/v1', thread: thread.id,
      fase: sessao.fase, sessionId: chave, despachoEm, origem: 'sessions.stop', por, canal, motivo,
      criadoEm: new Date().toISOString() };
    const arquivo = arquivoDaIntencao(dir, chave, despachoEm);
    comLockDeSessao(dir, () => {
      fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
      fs.writeFileSync(arquivo, JSON.stringify(intencao), { flag: 'wx', mode: 0o600 });
    });
    let parou = false;
    try { parou = controle.parar(revalidada); }
    finally { if (!parou) fs.rmSync(arquivo, { force: true }); }
    if (!parou) return { texto: m.invalida(m.detalhes.interrupcaoNaoConfirmada), codigo: 1 };
    const depois = observar()!;
    if (depois.estado !== 'stopped' || depois.instancia !== antes.instancia ||
        path.resolve(depois.cwd) !== cwd || depois.runtime !== 'codex') {
      fs.rmSync(arquivo, { force: true });
      return { texto: m.invalida(m.detalhes.paradaNaoConfirmada), codigo: 1 };
    }
    comLockDeSessao(dir, () => {
      const atuais = lerLedger(dir);
      if (!atuais.some(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop' &&
          e.sessionId === chave && e.despachoEm === despachoEm)) {
        registrar(dir, thread.id, 'sessao_morta', { fase: sessao.fase, sessionId: chave, despachoEm,
          runtime: 'codex', por, canal, motivo, mecanismo: 'codex.controller/turn/interrupt',
          prova: { anterior: antes.estado, posterior: depois.estado, instancia: antes.instancia,
            cwdConfirmado: true, turnoConfirmado: true },
          anterior: anterior ? { canal: anterior.canal, sessao: anterior.sessao, fase: anterior.fase,
            desde: anterior.desde, operacao: anterior.operacao } : null,
          despacho: { fase: despacho.fase, promptSha256: despacho.promptSha256 }, origem: 'sessions.stop' });
      }
      fs.rmSync(arquivo, { force: true });
    });
    const aviso = protecao.protegida && anterior && anterior.canal !== canal &&
      conducaoDaThread(raiz, thread.id) === null ? `\n${m.outroCanal(anterior.canal, canal)}` : '';
    return { texto: m.parada(chave) + aviso, codigo: 0 };
  } catch (e) {
    const detalhe = Object.values(m.detalhes).includes((e as Error).message as never)
      ? (e as Error).message : m.detalhes.controllerIndisponivel;
    return { texto: m.invalida(detalhe), codigo: 1 };
  } finally { protecao.liberar(); }
}

/** Para claude-bg pelo caminho existente; só depois de ausência limpa tenta um UUID Codex vinculado. */
export function pararSessao(chave: string, raiz?: string | null, opcoes: OpcoesDaParada = {},
  dependencias: DependenciasDaParada = {}): { texto: string; codigo: number } {
  const l = localizarSessao(chave, raiz);
  if (!('achada' in l)) {
    if (l.motivo === 'ausente' && raiz && UUID_COMPLETO.test(chave))
      return pararCodex(chave, raiz, opcoes, dependencias) ?? { texto: l.texto, codigo: l.codigo };
    return { texto: l.texto, codigo: l.codigo };
  }
  const { sessao, perfil, ambiente } = l.achada;
  const canonica = raiz ? raizDoEstado(raiz) : null;
  const vinculos = canonica ? inventariarSessoes(canonica, { global: true, todas: true }).sessoes
    .find((s) => s.runtime === 'claude-bg' && s.sessionId === sessao.sessionId && s.perfil === (perfil?.id ?? null))?.vinculos ?? [] : [];
  const r = adapter.pararAchada(sessao, ambiente);
  if (r.ok && canonica) {
    for (const v of vinculos.filter((v) => v.raiz === canonica)) {
      const dir = dirThread(canonica, v.thread);
      if (lerLedger(dir).some((e) => e.tipo === 'sessao_morta' && e.sessionId === sessao.sessionId && e.origem === 'sessions.stop')) continue;
      registrar(dir, v.thread, 'sessao_morta', {
        fase: v.fase, sessionId: sessao.sessionId, runtime: 'claude-bg', ...(perfil ? { perfilId: perfil.id } : {}),
        origem: 'sessions.stop', estadoNoRuntime: sessao.state ?? sessao.status ?? null,
        evidencia: 'o runtime confirmou a parada pedida pelo comando sessions stop',
        razao: 'parada deliberada não é retomada automática',
      });
    }
  }
  return { texto: r.texto || msg().operacao.restante.sessions.localizar.parada(sessao.sessionId, perfil?.id ?? null), codigo: r.ok ? 0 : 1 };
}

/** Comando de attach (precisa de TTY, entao o CLI imprime em vez de executar). */
export function comandoDeAttach(chave: string, raiz?: string | null): { texto: string; codigo: number } {
  const l = localizarSessao(chave, raiz);
  if (!('achada' in l)) return l;
  const { sessao, perfil, configDir } = l.achada;
  return { texto: adapter.comandoAttach(sessao.sessionId, perfil ? configDir : null), codigo: 0 };
}

/** RM-056 (D6): o que `ork sessions limpar-fantasmas` fez (ou faria, no ensaio) com cada fantasma. */
export interface FantasmaTratado {
  sessionId: string;
  perfil: string | null;
  thread: string | null;
  fase: string | null;
  /** `solto`: `sessao_morta` gravado; `ja-solto`: o ledger ja encerrava a sessao; `sem-thread`: nada a soltar no ork;
   *  `outro-projeto`: o vinculo e de outro projeto, que solta pelo proprio `ork`. */
  acao: 'solto' | 'ja-solto' | 'sem-thread' | 'outro-projeto';
}

const ENCERRAM_A_SESSAO = ['phase_result', 'sessao_morta', 'session_superseded'];

/**
 * RM-056 (D6): solta o vinculo do `ork` com cada sessao fantasma (sem pid e sem processo) deste
 * projeto, gravando `sessao_morta` no ledger da thread: e o evento que libera a conducao
 * (`fimDaSessao`) e a vaga. Nunca chama o runtime: o registro no `claude agents` fica onde esta.
 */
export function limparFantasmas(raiz: string,
  opcoes: { dryRun?: boolean; agora?: string; thread?: string; origem?: string;
    /** RM-063 (F5): o inventario ja lido (a varredura le uma vez as fantasmas e as sessoes vivas). */
    inventario?: InventarioDeSessoes;
    /** RM-063 (F5): so estas sessoes (a varredura solta so as fantasmas que ela ja viu velhas). */
    sessoes?: readonly string[] } = {}):
  { ok: boolean; dryRun: boolean; itens: FantasmaTratado[]; falhas: string[] } {
  const canonica = raizDoEstado(raiz);
  const inv = opcoes.inventario ?? inventariarSessoes(canonica, { global: true });
  const itens: FantasmaTratado[] = [];
  for (const s of inv.sessoes.filter(x => x.fantasma && (!opcoes.sessoes || opcoes.sessoes.includes(x.sessionId)))) {
    // Fechamento (RM-056, ao fechar): so os vinculos da thread que fecha; o resto fica como estava.
    const vinculos = opcoes.thread ? s.vinculos.filter(v => v.thread === opcoes.thread && v.raiz === canonica) : s.vinculos;
    if (opcoes.thread && vinculos.length === 0) continue;
    if (vinculos.length === 0) { itens.push({ sessionId: s.sessionId, perfil: s.perfil, thread: null, fase: null, acao: 'sem-thread' }); continue; }
    for (const v of vinculos) {
      const base = { sessionId: s.sessionId, perfil: s.perfil, thread: v.thread, fase: v.fase };
      if (v.raiz !== canonica) { itens.push({ ...base, acao: 'outro-projeto' }); continue; }
      const dir = dirThread(canonica, v.thread);
      if (lerLedger(dir).some(e => ENCERRAM_A_SESSAO.includes(e.tipo) && e.sessionId === s.sessionId)) {
        itens.push({ ...base, acao: 'ja-solto' }); continue;
      }
      if (!opcoes.dryRun) registrar(dir, v.thread, 'sessao_morta', {
        fase: v.fase, sessionId: s.sessionId, runtime: s.runtime, ...(s.perfil ? { perfilId: s.perfil } : {}),
        origem: opcoes.origem ?? 'sessions.limpar-fantasmas', estadoNoRuntime: s.state ?? s.status ?? null,
        evidencia: 'claude agents lista a sessao sem pid ou com pid sem processo (fantasma, RM-056 D5)',
        razao: 'solta o vinculo do ork (conducao e vaga) sem tocar no runtime: claude stop e claude rm nao acham o job',
      });
      itens.push({ ...base, acao: 'solto' });
    }
  }
  return { ok: inv.ok, dryRun: opcoes.dryRun === true, itens, falhas: inv.fontes.filter(f => !f.ok).map(f => `${f.origem}: ${f.detalhe}`) };
}

/**
 * RM-056 (ao fechar): as sessoes registradas na thread que o ledger dela ainda nao encerra. E o filtro
 * barato do fechamento: so com alguma delas o `liberarAoFechar` consulta o inventario (o `claude agents`
 * de cada conta). Sessao sem fim pode estar viva; quem decide se e fantasma e o inventario.
 */
export function sessoesSemFim(raiz: string, threadId: string): string[] {
  const canonica = raizDoEstado(raiz);
  const t = lerThread(canonica, threadId);
  const eventos = lerLedger(dirThread(canonica, threadId));
  const encerradas = new Set(eventos.filter(e => ENCERRAM_A_SESSAO.includes(e.tipo)).map(e => String(e.sessionId ?? '')));
  const ids = (Array.isArray(t.sessoes) ? t.sessoes : []).map(s => s?.sessionId).filter((id): id is string => typeof id === 'string');
  return [...new Set(ids)].filter(id => !encerradas.has(id));
}

export function textoDaLimpeza(r: ReturnType<typeof limparFantasmas>): string {
  const m = msg().operacao.restante.sessions.limpeza;
  if (r.itens.length === 0) return m.nenhuma(!r.ok) + r.falhas.map(f => `\n${m.falha(f)}`).join('');
  const verbo: Record<FantasmaTratado['acao'], string> = {
    solto: r.dryRun ? m.acoes.soltaria : m.acoes.solto,
    'ja-solto': m.acoes.jaSolto, 'sem-thread': m.acoes.semThread,
    'outro-projeto': m.acoes.outroProjeto,
  };
  return [
    m.abertura(r.dryRun),
    tabela([...m.colunas], r.itens.map(i => [i.sessionId, i.perfil ?? m.processo,
      i.thread ? `${i.thread}/${i.fase}` : '-', verbo[i.acao]])),
    ...r.falhas.map(f => m.falha(f)),
  ].join('\n');
}
