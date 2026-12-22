/**
 * RM-128 (issue #365): o despacho `claude-bg` libera as ferramentas MCP que os mods de papel `fase` chamam. A chamada
 * `$.mcp.call` de um mod passa pela permissão comum do Claude Code, e na sessão de fase não há quem a responda.
 * Catálogo real deste repositório, sem rede e sem `claude` (a versão vai no pedido).
 *
 * Os símbolos novos são lidos pelo namespace do módulo, com o tipo declarado aqui: o arquivo compila também contra o
 * código de antes e cai por asserção.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { projetoTemporario } from './apoio';
import { exigirCatalogo } from '../src/catalogo';
import { instalarAdaptador } from '../src/hosts';
import { instalarMcp } from '../src/mcp-install';
import { novaThread } from '../src/thread';
import { contextoDoProjeto, lerDeclaracaoDeMod, ModDeFase } from '../src/runtime-context';
import * as claudeBg from '../src/adapters/claude-bg';

const RAIZ = exigirCatalogo(path.resolve(__dirname, '../../..'));
const MODS = path.join(RAIZ, 'adapters', 'claude-code', 'mods');
const VERSAO = '2.1.296 (Claude Code)';
const DO_DESPACHO = { ORK_DISPATCH_ID: '00000000-0000-4000-8000-000000000000', ORK_DISPATCH_THREAD: 'ork-x', ORK_CANAL: 'cli' };

interface PorPapel { dono: readonly string[]; fase: readonly string[] }
interface SimbolosNovos {
  FERRAMENTAS_MCP_DOS_MODS?: Record<string, PorPapel>;
  ferramentasMcpDosMods?: (mods: readonly ModDeFase[], env: Record<string, string> | undefined) => string[];
}
const novos = claudeBg as unknown as SimbolosNovos;

const comPrefixo = (nomes: string[]) => nomes.map((n) => `mcp__orkastery__ork_${n}`);
type Perfil = 'interactive' | 'worktree';

// A lista de antes, escrita aqui de propósito: lida do código em prova, ela acompanharia qualquer mudança.
const CONSULTAS = comPrefixo(['thread_status', 'phase_list', 'hitl_pending', 'observe', 'artifact_read', 'claims_list', 'verify_status']);
const DO_PLAN = [...CONSULTAS, ...comPrefixo(['artifact_write', 'decision_record'])];
const DA_WORKTREE = [...CONSULTAS, ...comPrefixo(['git_status', 'artifact_write', 'claim_add', 'claim_withdraw', 'decision_record',
  'request_conduction', 'git_commit', 'ci_prepare', 'verify', 'ship'])];
function listaDeAntes(perfil: Perfil, plano: boolean, worktree: string): string[] {
  if (plano) return DO_PLAN;
  return perfil === 'worktree' ? [...DA_WORKTREE, `Edit(/${worktree}/**)`] : CONSULTAS;
}

/** Projeto temporário com o adaptador do catálogo real, no perfil pedido, e uma thread com worktree. */
function preparar(nome: string, perfil: Perfil) {
  const p = projetoTemporario(nome);
  try {
    instalarAdaptador('claude-code', { projeto: p.dir, catalogo: RAIZ, orkBin: 'ork' });
    instalarMcp({ projeto: p.dir, host: 'claude-code', permissoesFilho: perfil });
    const t = novaThread(p.carregado, { nome: 'mods', modo: 'auto', criarWorktree: true }).thread;
    const contexto = contextoDoProjeto(p.dir, 'claude-bg', t.worktree!, t.id)!;
    const permitidas = (plano: boolean, ambienteExtra: Record<string, string> | undefined, versaoClaude: string | null = VERSAO) => {
      const args = claudeBg.montarComando({ cwd: t.worktree!, nome: 'fase', prompt: 'pedido', contextoRuntime: contexto, versaoClaude,
        ambienteExtra, colaboracao: plano ? 'plan' : 'default' });
      return args[args.indexOf('--allowedTools') + 1].split(',');
    };
    return { p, worktree: t.worktree!, permitidas };
  } catch (e) { p.limpar(); throw e; }
}

/** As chamadas `<algo>.mcp.call(servidor, ferramenta, ...)` dos `hooks/` do mod, com constante do próprio mod resolvida. */
function chamadasDoMod(mod: string): string[] {
  const dir = path.join(MODS, mod, 'hooks');
  const fontes = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((n) => /\.tsx?$/.test(n)).sort().map((n) => {
    const arquivo = path.join(dir, n);
    return ts.createSourceFile(arquivo, fs.readFileSync(arquivo, 'utf8'), ts.ScriptTarget.ES2022, true,
      n.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  });
  const visitar = (no: ts.Node, cada: (n: ts.Node) => void): void => { cada(no); ts.forEachChild(no, (f) => visitar(f, cada)); };
  const literal = (e: ts.Expression | undefined) => (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null);
  // Só `const` de topo com texto literal; o mesmo nome com dois valores no mod fica sem resolução.
  const constantes = new Map<string, string | null>();
  for (const fonte of fontes) for (const s of fonte.statements) {
    if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const d of s.declarationList.declarations) {
      const valor = literal(d.initializer);
      if (!ts.isIdentifier(d.name) || valor === null) continue;
      const anterior = constantes.get(d.name.text);
      constantes.set(d.name.text, anterior === undefined || anterior === valor ? valor : null);
    }
  }
  const resolver = (e: ts.Expression | undefined) => literal(e) ?? (e && ts.isIdentifier(e) ? constantes.get(e.text) ?? null : null);
  const ferramentas = new Set<string>();
  for (const fonte of fontes) visitar(fonte, (n) => {
    if (!ts.isPropertyAccessExpression(n) || n.name.text !== 'call') return;
    if (!ts.isPropertyAccessExpression(n.expression) || n.expression.name.text !== 'mcp') return;
    const onde = `${mod}/${path.basename(fonte.fileName)}:${fonte.getLineAndCharacterOfPosition(n.getStart(fonte)).line + 1}`;
    assert.ok(ts.isCallExpression(n.parent) && n.parent.expression === n, `${onde}: mcp.call fora de uma chamada direta`);
    const [servidor, ferramenta] = n.parent.arguments;
    assert.equal(resolver(servidor), 'orkastery', `${onde}: servidor MCP`);
    const nome = resolver(ferramenta);
    assert.ok(nome, `${onde}: a AST não resolve o nome da ferramenta`);
    ferramentas.add(nome!);
  });
  return [...ferramentas].sort();
}

test('RM128-LISTA a lista do núcleo é igual às chamadas MCP dos mods de papel fase, nos dois sentidos', () => {
  const lista = novos.FERRAMENTAS_MCP_DOS_MODS;
  assert.ok(lista, 'o núcleo exporta FERRAMENTAS_MCP_DOS_MODS');
  const deFase = fs.readdirSync(MODS).filter((mod) => {
    const declaracao = path.join(MODS, mod, 'orkastery-mod.json');
    return fs.existsSync(declaracao) && lerDeclaracaoDeMod(fs.readFileSync(declaracao, 'utf8')).papeis.includes('fase');
  }).sort();
  assert.ok(deFase.length > 0, 'o catálogo tem mods de papel fase');
  assert.deepEqual(Object.keys(lista!).sort(), deFase);
  for (const mod of deFase) {
    const doMod: PorPapel = lista![mod];
    assert.deepEqual([...new Set([...doMod.dono, ...doMod.fase])].sort(), chamadasDoMod(mod), mod);
  }
});

for (const perfil of ['interactive', 'worktree'] as const) for (const plano of [false, true]) {
  test(`RM128-DESPACHO ${perfil} ${plano ? 'com' : 'sem'} PLAN: a lista de antes mais ork_maestro e ork_session_inbox`, () => {
    const f = preparar(`rm128-${perfil}-${plano ? 'plan' : 'go'}`, perfil);
    try {
      const permitidas = f.permitidas(plano, DO_DESPACHO);
      assert.deepEqual(permitidas, [...listaDeAntes(perfil, plano, f.worktree), ...comPrefixo(['maestro', 'session_inbox'])]);
      assert.equal(new Set(permitidas).size, permitidas.length, 'sem repetição');
      for (const proibida of comPrefixo(['session_outbox', 'request_decision', 'gate_request']))
        assert.ok(!permitidas.includes(proibida), proibida);
    } finally { f.p.limpar(); }
  });
}

/** Nos dois perfis, com e sem PLAN, a lista sai como antes da RM-128. */
function confereListaDeAntes(nome: string, ambiente: Record<string, string> | undefined, versao: string | null = VERSAO): void {
  for (const perfil of ['interactive', 'worktree'] as const) {
    const f = preparar(`${nome}-${perfil}`, perfil);
    try {
      for (const plano of [false, true])
        assert.deepEqual(f.permitidas(plano, ambiente, versao), listaDeAntes(perfil, plano, f.worktree), `${perfil}, PLAN ${plano}`);
    } finally { f.p.limpar(); }
  }
}

test('RM128-NEGATIVO sem ambiente: o despacho sem env extra leva a lista de antes', () => {
  confereListaDeAntes('rm128-sem-env', undefined);
});

test('RM128-NEGATIVO sem id: o env sem ORK_DISPATCH_ID leva a lista de antes', () => {
  confereListaDeAntes('rm128-sem-id', { ORK_DISPATCH_THREAD: 'ork-x', ORK_CANAL: 'cli' });
});

test('RM128-NEGATIVO id em branco: o ORK_DISPATCH_ID só com espaços leva a lista de antes', () => {
  confereListaDeAntes('rm128-id-branco', { ...DO_DESPACHO, ORK_DISPATCH_ID: '  ' });
});

test('RM128-NEGATIVO versão antiga: o Claude Code abaixo da API de mods leva a lista de antes', () => {
  confereListaDeAntes('rm128-antiga', DO_DESPACHO, '2.1.286 (Claude Code)');
});

test('RM128-NEGATIVO versão ilegível: a versão que não se lê leva a lista de antes', () => {
  confereListaDeAntes('rm128-ilegivel', DO_DESPACHO, null);
  confereListaDeAntes('rm128-sem-numero', DO_DESPACHO, 'claude');
});

test('RM128-NEGATIVO mod fora da sessão: só os mods presentes dão grant, e mod desconhecido não dá nenhum', () => {
  const ferramentas = novos.ferramentasMcpDosMods;
  assert.ok(ferramentas, 'o núcleo exporta ferramentasMcpDosMods');
  const mod = (nome: string): ModDeFase => ({ nome, dir: `/x/${nome}`, claudeCodeMinimo: '2.1.287', dependencias: [] });
  assert.deepEqual(ferramentas!([mod('ork-ponte')], DO_DESPACHO), comPrefixo(['maestro']));
  for (const nome of ['ork-desconhecido', 'constructor']) assert.deepEqual(ferramentas!([mod(nome)], DO_DESPACHO), [], nome);
  assert.deepEqual(ferramentas!([], DO_DESPACHO), []);
});
