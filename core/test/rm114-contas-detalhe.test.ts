import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { main } from '../src/index';
import * as inventarioModulo from '../src/sessoes-inventario';
import * as claude from '../src/adapters/claude-bg';
import * as codex from '../src/adapters/codex';
import * as grok from '../src/adapters/grok';
import { projetoTemporario } from './apoio';
import { adicionarPerfil, lerPerfis, marcarFalhaDePerfil, publicarEstadoDaConta } from '../src/runtime-profiles';
import { InventarioDeSessoes } from '../src/sessoes-inventario';

const RAIZ = path.resolve(__dirname, '../../..');
const CLI_COMPILADA = path.resolve(__dirname, '../src/index.js');
const CHANGELOG = fs.readFileSync(path.join(RAIZ, 'CHANGELOG.md'), 'utf8');
const README_EN = fs.readFileSync(path.join(RAIZ, 'README.md'), 'utf8');
const README_PT = fs.readFileSync(path.join(RAIZ, 'README.pt-BR.md'), 'utf8');
const REF_EN = fs.readFileSync(path.join(RAIZ, 'docs/referencia/cli.en.md'), 'utf8');
const REF_PT = fs.readFileSync(path.join(RAIZ, 'docs/referencia/cli.md'), 'utf8');
const ROADMAP = fs.readFileSync(path.join(RAIZ, 'docs/roadmap/RM-114-visibilidade-das-contas-por-perfil.md'), 'utf8');
const MUTANTES = JSON.parse(fs.readFileSync(path.join(RAIZ, 'core/test/mutantes/rm114-contas-detalhe.json'), 'utf8')) as {
  contrato: string; mutantes: Array<{ id: string; claim: string; modulo?: string; conteudo?: string; de: string;
    para: string; teste: string; nome: string }> };
const SESSAO_A = '11111111-1111-4111-8111-111111111111';
const SESSAO_B = '22222222-2222-4222-8222-222222222222';
const SESSAO_CODEX = '33333333-3333-4333-8333-333333333333';
const SESSAO_ABORTADA = '44444444-4444-4444-8444-444444444444';
const THREAD_A = 'ork-rm114-alpha-a';
const THREAD_B = 'ork-rm114-alpha-b';
const THREAD_CODEX = 'ork-rm114-beta';
const VOLTA_STORE = '2099-02-03T04:05:06.000Z';
const VOLTA_AUTH = '2099-01-02T03:04:05.000Z';
const VOLTA_COMPARTILHADA = '2099-03-04T05:06:07.000Z';

type Saida = { status: number; stdout: string; stderr: string; inventarios: number };

const p = projetoTemporario('rm114-contas-detalhe');
const contaAlpha = path.join(p.dir, 'contas', 'alpha');
const contaVazia = path.join(p.dir, 'contas', 'vazia');
const contaBeta = path.join(p.dir, 'contas', 'beta');
for (const dir of [contaAlpha, contaVazia, contaBeta]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
adicionarPerfil(p.dir, { id: 'alpha', runtime: 'claude-bg', dir: contaAlpha });
adicionarPerfil(p.dir, { id: 'vazia', runtime: 'claude-bg', dir: contaVazia });
adicionarPerfil(p.dir, { id: 'beta', runtime: 'codex', dir: contaBeta });
marcarFalhaDePerfil(p.dir, 'alpha', { estado: 'esgotado', esgotadoAte: VOLTA_STORE,
  motivo: 'runtime.quota-exhausted', detalhe: 'limite semanal' });
const vaziaLocal = lerPerfis(p.dir).perfis.find(x => x.id === 'vazia')!;
publicarEstadoDaConta({ ...vaziaLocal, estado: 'esgotado', esgotadoAte: VOLTA_COMPARTILHADA,
  ultimaFalha: { motivo: 'runtime.quota-exhausted', em: '2026-12-05T10:00:00.000Z', detalhe: 'limite semanal' } },
path.join(p.dir, 'outro-projeto'));

const vinculo = (thread: string) => ({ raiz: p.dir, thread, fase: 'GO', origem: path.join(p.dir, thread, 'thread.json') });
const inventario: InventarioDeSessoes = {
  ok: true,
  escopo: { usuario: 'fixture', global: true, historico: false, raiz: p.dir },
  fontes: [{ origem: 'fixture', ok: true, detalhe: '' }],
  sessoes: [
    { sessionId: SESSAO_B, cwd: p.dir, state: 'working', runtime: 'claude-bg', perfil: 'alpha',
      fantasma: false, viva: true, vinculos: [vinculo(THREAD_B)] },
    { sessionId: SESSAO_A, cwd: p.dir, state: 'working', runtime: 'claude-bg', perfil: 'alpha',
      fantasma: false, viva: true, vinculos: [vinculo(THREAD_A)] },
    { sessionId: SESSAO_CODEX, cwd: p.dir, state: 'working', runtime: 'codex', perfil: 'beta',
      fantasma: false, viva: true, vinculos: [vinculo(THREAD_CODEX)] },
    { sessionId: SESSAO_ABORTADA, cwd: p.dir, state: 'completed', runtime: 'codex', perfil: 'beta',
      fantasma: false, viva: false, vinculos: [vinculo('ork-rm114-abortada')] },
  ],
  total: 4,
  semThread: 0,
  ambiguas: 0,
  fantasmas: 0,
};

function ambiente(nome: 'LANG' | 'LC_ALL' | 'LC_MESSAGES' | 'TZ', valor: string | undefined): void {
  if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
}

function executar(args: string[], opcoes: { lang?: string; tz?: string; authFalha?: boolean;
  inventario?: InventarioDeSessoes } = {}): Saida {
  const cwd = process.cwd();
  const antes = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_MESSAGES: process.env.LC_MESSAGES, TZ: process.env.TZ };
  let stdout = '', stderr = '', status = 1, inventarios = 0;
  process.chdir(p.dir);
  ambiente('LANG', opcoes.lang ?? 'C.UTF-8');
  ambiente('LC_ALL', undefined);
  ambiente('LC_MESSAGES', undefined);
  ambiente('TZ', opcoes.tz);
  const log = mock.method(console, 'log', (...partes: unknown[]) => { stdout += `${partes.join(' ')}\n`; });
  const erro = mock.method(console, 'error', (...partes: unknown[]) => { stderr += `${partes.join(' ')}\n`; });
  const fonte = mock.method(inventarioModulo, 'inventariarSessoes', () => opcoes.inventario ?? inventario);
  const authClaude = mock.method(claude, 'conferirAuth', (perfil: { id: string }) => opcoes.authFalha
    ? { ok: false, detalhe: 'claude auth status: loggedIn false' }
    : perfil.id === 'vazia' ? { ok: true, detalhe: 'claude auth status: loggedIn (claude.ai)' }
    : { ok: true, detalhe: 'claude auth status: loggedIn (claude.ai)', cota: {
      usada: 1, limite: 10, restante: 9, unidade: null, resetEm: VOLTA_AUTH, fonte: 'runtime' as const } });
  const authCodex = mock.method(codex, 'conferirAuth', () => ({ ok: true, detalhe: 'codex login status: Logged in using ChatGPT' }));
  const authGrok = mock.method(grok, 'conferirAuth', () => ({ ok: true, semConferencia: true,
    detalhe: 'o grok nao documenta conferencia de login; o despacho prova o login' }));
  try {
    status = main(args);
    inventarios = fonte.mock.callCount();
  } finally {
    for (const m of [authGrok, authCodex, authClaude, fonte, erro, log]) m.mock.restore();
    process.chdir(cwd);
    ambiente('LANG', antes.LANG); ambiente('LC_ALL', antes.LC_ALL);
    ambiente('LC_MESSAGES', antes.LC_MESSAGES); ambiente('TZ', antes.TZ);
  }
  return { status, stdout, stderr, inventarios };
}

const semDetalhe = executar(['accounts', 'check']);
const detalhePt = executar(['accounts', 'check', '--detalhe']);
const detalheEn = executar(['accounts', 'check', '--detalhe'], { lang: 'en_US.UTF-8' });
const jsonUtc = executar(['accounts', 'check', '--detalhe', '--json'], { tz: 'UTC' });
const jsonTokyo = executar(['accounts', 'check', '--detalhe', '--json'], { tz: 'Asia/Tokyo' });
const perfilAusente = executar(['accounts', 'check', 'ausente', '--detalhe', '--json']);
const posicaoExtra = executar(['accounts', 'check', 'alpha', 'extra', '--detalhe', '--json']);
const authFalhou = executar(['accounts', 'check', 'alpha', '--detalhe', '--json'], { authFalha: true });
const inventarioParcial: InventarioDeSessoes = { ...inventario, ok: false,
  fontes: [{ origem: 'fixture', ok: false, detalhe: 'fonte parcial' }] };
const detalheParcial = executar(['accounts', 'check', '--detalhe'], { inventario: inventarioParcial });
const jsonParcialSaida = executar(['accounts', 'check', '--detalhe', '--json'],
  { tz: 'UTC', inventario: inventarioParcial });
const ajudaPt = executar(['help']);
const ajudaEn = executar(['help'], { lang: 'en_US.UTF-8' });

const json = JSON.parse(jsonUtc.stdout) as { perfis: Array<{ perfil: string;
  sessoesVivas: { estado: string; itens: Array<{ sessao: string; threads: string[] }> };
  horarioDeEsgotamento: { estado: string; valor: string | null };
  horarioDeVolta: { estado: string; valor: string | null } }> };
const jsonJst = JSON.parse(jsonTokyo.stdout) as typeof json;
const jsonParcial = JSON.parse(jsonParcialSaida.stdout) as typeof json;

process.once('exit', () => p.limpar());

test('RM114-DETAIL caso 1: a saida sem detalhe preserva a fonte local e a tabela', () => {
  assert.equal(semDetalhe.status, 0, semDetalhe.stderr);
  assert.equal(detalhePt.status, 0, detalhePt.stderr);
  const linhaVazia = semDetalhe.stdout.split('\n').find(l => l.startsWith('vazia ('));
  assert.equal(linhaVazia, 'vazia (claude-bg): login de assinatura conferido; limite: nenhum limite observado; ' +
    'cota: nao exposta pelo runtime; roda agora: nada; volta: sem prazo medido');
  const linhaVaziaDetalhada = detalhePt.stdout.split('\n').find(l => l.startsWith('vazia (')) ?? '';
  assert.match(linhaVaziaDetalhada, /limite: semanal/);
  assert.doesNotMatch(linhaVaziaDetalhada, /volta: sem prazo medido/);
  const tabela = (s: string) => s.slice(s.indexOf('\n\n') + 2);
  assert.equal(tabela(detalhePt.stdout), tabela(semDetalhe.stdout));
});

test('RM114-DETAIL caso 2: o texto usa prefixo da sessao e lista somente threads vinculadas', () => {
  assert.match(detalhePt.stdout, new RegExp(`sessao ${SESSAO_A.slice(0, 8)}\\n +threads: ${THREAD_A}`));
  assert.match(detalhePt.stdout, new RegExp(`sessao ${SESSAO_B.slice(0, 8)}\\n +threads: ${THREAD_B}`));
  assert.match(detalhePt.stdout, new RegExp(`sessao ${SESSAO_CODEX.slice(0, 8)}\\n +threads: ${THREAD_CODEX}`));
  assert.doesNotMatch(detalhePt.stdout, new RegExp(SESSAO_A));
});

test('RM114-DETAIL caso 3: perfil vazio so afirma ausencia com inventario conclusivo', () => {
  assert.match(detalhePt.stdout, /vazia \(claude-bg\):[^\n]+\n  sessoes vivas: inventario conclusivo\n    nenhuma sessao viva/);
});

test('RM114-DETAIL caso 4: turn_aborted nao aparece entre as sessoes vivas', () => {
  assert.doesNotMatch(detalhePt.stdout, new RegExp(SESSAO_ABORTADA.slice(0, 8)));
  assert.equal(json.perfis.flatMap(x => x.sessoesVivas.itens).some(x => x.sessao === SESSAO_ABORTADA), false);
  assert.match(fs.readFileSync(path.join(RAIZ, 'core/src/adapters/codex.ts'), 'utf8'), /turn_aborted/);
});

test('RM114-JSON caso 1: o sucesso produz um unico documento aditivo valido', () => {
  assert.equal(jsonUtc.status, 0, jsonUtc.stderr);
  assert.equal(jsonUtc.stderr, '');
  assert.deepEqual(json.perfis.map(x => x.perfil), ['alpha', 'beta', 'vazia']);
  assert.deepEqual(json.perfis[0].horarioDeEsgotamento, { estado: 'desconhecido', valor: null });
});

test('RM114-JSON caso 2: ids completos ordenam as sessoes e threads sao unicas e lexicas', () => {
  const alpha = json.perfis.find(x => x.perfil === 'alpha')!;
  assert.deepEqual(alpha.sessoesVivas.itens.map(x => x.sessao), [SESSAO_A, SESSAO_B]);
  assert.deepEqual(alpha.sessoesVivas.itens.map(x => x.threads), [[THREAD_A], [THREAD_B]]);
  assert.equal(alpha.sessoesVivas.estado, 'conclusivo');
});

test('RM114-LOCALE caso 1: o detalhe pt-BR separa horarios e usa desconhecido', () => {
  assert.match(detalhePt.stdout, /horario de esgotamento: desconhecido/);
  assert.match(detalhePt.stdout, /horario de volta:/);
});

test('RM114-LOCALE caso 2: o detalhe ingles preserva o mesmo contrato e usa unknown', () => {
  assert.match(detalheEn.stdout, /live sessions: conclusive inventory/);
  assert.match(detalheEn.stdout, /exhaustion time: unknown/);
  assert.match(detalheEn.stdout, /return time:/);
});

test('RM114-ISOLATION caso 1: o caso usa projeto, perfis, inventario, adaptadores e relogio falsos', () => {
  assert.ok(CLI_COMPILADA.endsWith('core/dist-test/src/index.js'));
  assert.equal(jsonUtc.inventarios, 1);
  assert.deepEqual(inventario.fontes, [{ origem: 'fixture', ok: true, detalhe: '' }]);
});

test('RM114-ISOLATION caso 2: cada execucao do detalhe le o inventario uma unica vez', () => {
  for (const saida of [detalhePt, detalheEn, jsonUtc, jsonTokyo, authFalhou]) assert.equal(saida.inventarios, 1);
});

test('RM114-SHARED: o horario usa a visao compartilhada posterior a autenticacao antes da cota do adaptador', () => {
  const alpha = json.perfis.find(x => x.perfil === 'alpha')!;
  assert.equal(alpha.horarioDeVolta.estado, 'conhecido');
  assert.equal(alpha.horarioDeVolta.valor, '2099-02-03T04:05:06Z');
  assert.notEqual(alpha.horarioDeVolta.valor, VOLTA_AUTH);
  const vazia = json.perfis.find(x => x.perfil === 'vazia')!;
  assert.equal(vazia.horarioDeVolta.valor, '2099-03-04T05:06:07Z');
});

test('RM114-PARTIAL caso 1: texto inconclusivo preserva itens conhecidos sem afirmar ausencia', () => {
  assert.equal(detalheParcial.status, 0, detalheParcial.stderr);
  assert.match(detalheParcial.stdout, /sessoes vivas: inventario inconclusivo/);
  assert.match(detalheParcial.stdout, new RegExp(`sessao ${SESSAO_A.slice(0, 8)}`));
  assert.doesNotMatch(detalheParcial.stdout, /nenhuma sessao viva/);
});

test('RM114-PARTIAL caso 2: JSON inconclusivo preserva itens conhecidos e marca todos os perfis', () => {
  assert.equal(jsonParcialSaida.status, 0, jsonParcialSaida.stderr);
  assert.equal(jsonParcial.perfis.every(x => x.sessoesVivas.estado === 'inconclusivo'), true);
  assert.equal(jsonParcial.perfis.find(x => x.perfil === 'alpha')!.sessoesVivas.itens[0].sessao, SESSAO_A);
});

test('RM114-ERROR caso 1: perfil inexistente com JSON sai 1 no stderr e deixa stdout vazio', () => {
  assert.equal(perfilAusente.status, 1);
  assert.equal(perfilAusente.stdout, '');
  assert.match(perfilAusente.stderr, /perfil ativo .* nao existe/);
});

test('RM114-ERROR caso 2: posicao extra com detalhe sai 2 sem documento JSON', () => {
  assert.equal(posicaoExtra.status, 2);
  assert.equal(posicaoExtra.stdout, '');
  assert.match(posicaoExtra.stderr, /uso: ork accounts check/);
});

test('RM114-ERROR caso 3: falha de autenticacao preserva saida 1 e nao produz documento JSON', () => {
  assert.equal(authFalhou.status, 1);
  assert.equal(authFalhou.stdout, '');
  assert.match(authFalhou.stderr, /sem login/);
});

test('RM114-TZ: o mesmo instante usa ISO com o fuso local', () => {
  const utc = json.perfis.find(x => x.perfil === 'alpha')!.horarioDeVolta.valor;
  const jst = jsonJst.perfis.find(x => x.perfil === 'alpha')!.horarioDeVolta.valor;
  assert.equal(utc, '2099-02-03T04:05:06Z');
  assert.equal(jst, '2099-02-03T13:05:06+09:00');
  assert.equal(Date.parse(utc!), Date.parse(jst!));
});

test('RM114-CHANGELOG: Nao publicado registra alvo e limitacao sem afirmar entrega', () => {
  const linha = CHANGELOG.split('\n').find(l => l.includes('RM-114, alvo 0.6.22')) ?? '';
  assert.match(linha, /ork accounts check --detalhe/);
  assert.match(linha, /horário de esgotamento não é informado/);
  assert.doesNotMatch(linha, /foi entregue|inclui a visibilidade/);
});

test('RM114-HELP: a ajuda documenta as duas flags no comando existente', () => {
  for (const ajuda of [ajudaPt, ajudaEn]) {
    assert.equal(ajuda.status, 0, ajuda.stderr);
    assert.match(ajuda.stdout, /accounts check \[<id>\] \[--detalhe\] \[--json\]/);
    assert.equal((ajuda.stdout.match(/accounts check \[<id>\]/g) ?? []).length, 1);
  }
});

test('RM114-DOC-EN: the English guide teaches detail and JSON without changing credential safety', () => {
  for (const flag of ['--detalhe', '--json']) assert.match(README_EN, new RegExp(flag));
  assert.match(ajudaEn.stdout, /accounts check \[<id>\] \[--detalhe\] \[--json\]/);
  assert.match(README_EN, /live session/);
  assert.match(README_EN, /linked threads/);
  assert.match(README_EN, /detail block and JSON expose no credentials or transcripts/);
  assert.match(README_EN, /final table keeps each profile's runtime directory/);
});

test('RM114-DOC-PT: o guia pt-BR ensina o mesmo contrato de detalhe e JSON', () => {
  for (const flag of ['--detalhe', '--json']) assert.match(README_PT, new RegExp(flag));
  assert.match(ajudaPt.stdout, /accounts check \[<id>\] \[--detalhe\] \[--json\]/);
  assert.match(README_PT, /sessão viva/);
  assert.match(README_PT, /threads vinculadas/);
  assert.match(README_PT, /bloco de detalhe e o JSON não expõem credenciais nem transcrições/);
  assert.match(README_PT, /tabela final mantém o diretório de runtime de cada perfil/);
});

test('RM114-REF-EN: the English reference covers options, completeness, times and errors', () => {
  for (const trecho of ['--detalhe', '--json', 'live sessions', 'linked threads', 'partial inventory',
    'exhaustion time stays unknown', 'return time', 'exit 1', 'exits 2', 'text on stderr', 'empty stdout'])
    assert.ok(REF_EN.includes(trecho), trecho);
  assert.match(REF_EN, /detail block and JSON include no credential or transcript/);
  assert.match(REF_EN, /final table keeps each profile's runtime directory/);
});

test('RM114-REF-PT: a referencia pt-BR preserva o contrato equivalente', () => {
  for (const trecho of ['--detalhe', '--json', 'sessões vivas', 'threads vinculadas',
    'inventário parcial é dito como inconclusivo e nunca transforma lista vazia em ausência',
    'horário de esgotamento permanece desconhecido', 'horário de volta', 'saída 1', 'sai 2', 'stderr', 'stdout fica vazio'])
    assert.ok(REF_PT.includes(trecho), trecho);
  assert.match(REF_PT, /bloco de detalhe e o JSON não incluem credencial nem transcrição/);
  assert.match(REF_PT, /tabela final mantém o diretório de runtime de cada perfil/);
});

test('RM114-ROADMAP caso 1: a pagina registra alvo, thread e estado prospectivo', () => {
  for (const trecho of ['id: RM-114', 'titulo: Visibilidade das contas por perfil', 'thread: ork-issue326ite3',
    'modo: "#Auto"', 'codigo: Mesclado', 'commit: b66fe452b5cfc45118adcf773fef856b3008d678', 'alvo 0.6.22'])
    assert.ok(ROADMAP.includes(trecho), trecho);
  assert.match(ROADMAP, /não afirma publicação, deploy ou entrada na `main`/);
});

test('RM114-ROADMAP caso 2: a pagina explicita a limitacao do horario de esgotamento', () => {
  assert.match(ROADMAP, /Na versão 0\.6\.22, o horário de esgotamento permanece desconhecido/);
  for (const secao of ['Problema e resultado', 'Escopo e validação', 'Plano e decisões', 'Estado com evidências',
    'Responsabilidades e histórico']) assert.match(ROADMAP, new RegExp(`## ${secao}`));
});

test('RM114-INDEX: o indice contem uma unica entrada ligada a pagina RM-114', () => {
  const indice = fs.readFileSync(path.join(RAIZ, 'docs/roadmap/README.md'), 'utf8');
  const linhas = indice.split('\n').filter(l => l.includes('[RM-114]'));
  assert.equal(linhas.length, 1);
  assert.match(linhas[0], /RM-114-visibilidade-das-contas-por-perfil\.md/);
});

test('RM114-MUTANTES: a especificacao cobre M01 a M13 e as claims permanentes', () => {
  assert.equal(MUTANTES.contrato, 'ork.mutantes/v1');
  assert.deepEqual(MUTANTES.mutantes.map(m => m.id), Array.from({ length: 16 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`));
  assert.deepEqual(MUTANTES.mutantes.map(m => m.claim),
    ['C1', 'C3', 'C4', 'C5', 'C6', 'C7', 'C10', 'C17', 'C18', 'C13', 'C14', 'C15', 'C16', 'C20', 'C20', 'C20']);
  for (const m of MUTANTES.mutantes) {
    assert.equal(m.teste === 'rm114-contas-detalhe' || (m.id === 'M10' && m.teste === 'locale-f2a-snapshot'), true, m.id);
    assert.match(m.nome, /^\^/);
    assert.notEqual(m.de, m.para);
    const alvos = m.conteudo ? [path.join(RAIZ, m.conteudo)] : [
      path.join(RAIZ, 'core/dist', `${m.modulo}.js`), path.join(RAIZ, 'core/dist-test/src', `${m.modulo}.js`)];
    for (const alvo of alvos) assert.equal(fs.readFileSync(alvo, 'utf8').split(m.de).length - 1, 1, `${m.id}: ${alvo}`);
  }
});
