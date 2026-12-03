/** RM-107: ids de thread, saida efetiva e diagnostico do adaptador. */
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, test } from 'node:test';
import * as os from 'node:os';
import { arquivoDoBundle, prepararBundleCi } from '../src/ci';
import { criarProjecaoReplayCi, validarProjecaoReplayCi } from '../src/ci-recibo-basico';
import { verificarDocs } from '../src/docs';
import { novaThread } from '../src/thread';
import { normalizarAssuntoComDiagnostico, validarIdDaThread } from '../src/slug';
import { ativarLocale, comLocale } from '../src/locale';
import { main } from '../src/index';
import { commitar, projetoTemporario as criarProjetoTemporario } from './apoio';
import { carimbarAchado } from '../src/divida';
import { registrarAchadoDaRodada, rodarAuditoria } from '../src/auditrun';
import { capacidadeDoRuntimeNoProjeto } from '../src/runtime-context';
import { checarRuntimeClaude } from '../src/doctor';
import { instalarMcp } from '../src/mcp-install';
import { rodarFase } from '../src/phase';
import { dirThread } from '../src/thread';
import { lerLedger } from '../src/ledger';
import { gravarSetup, setupPadrao } from '../src/setup';
import { Cenario } from './locale-apoio';
import { dadoDoLedger } from './locale-f2b-apoio';
import { normalizarExportDoHandoff } from './locale-f3d-casos-correcao';
import { dirTemp, limparTudo } from './locale-f3d-apoio';

const AMBIENTE_ANTERIOR = Object.fromEntries(['HOME', 'ORKASTERY_HOME', 'TMPDIR'].map((chave) => [chave, process.env[chave]]));
const RAIZ_HERMETICA = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm107-hermetico-'));
for (const chave of ['HOME', 'ORKASTERY_HOME', 'TMPDIR'] as const) {
  const dir = path.join(RAIZ_HERMETICA, chave.toLowerCase());
  fs.mkdirSync(dir);
  process.env[chave] = dir;
}
const PROJETOS_TEMPORARIOS: string[] = [];
function projetoTemporario(nome: string) {
  const projeto = criarProjetoTemporario(nome);
  PROJETOS_TEMPORARIOS.push(fs.realpathSync(projeto.dir));
  return projeto;
}
after(() => {
  for (const [chave, valor] of Object.entries(AMBIENTE_ANTERIOR)) {
    if (valor === undefined) delete process.env[chave]; else process.env[chave] = valor;
  }
  fs.rmSync(RAIZ_HERMETICA, { recursive: true, force: true });
});

function executarMain(dir: string, args: string[], locale: 'pt-BR' | 'en' = 'pt-BR'):
  { status: number; stdout: string; stderr: string } {
  const cwd = process.cwd(), log = console.log, error = console.error;
  let stdout = '', stderr = '';
  try {
    process.chdir(dir);
    ativarLocale(locale);
    console.log = (...partes: unknown[]) => { stdout += partes.map(String).join(' ') + '\n'; };
    console.error = (...partes: unknown[]) => { stderr += partes.map(String).join(' ') + '\n'; };
    return { status: main(args), stdout, stderr };
  } finally {
    console.log = log;
    console.error = error;
    ativarLocale(undefined);
    process.chdir(cwd);
  }
}

test('CI1: bundle aceita prefixo estrutural e o preparo confere manifesto e thread persistida', () => {
  assert.equal(arquivoDoBundle('prj-fatia'), 'prj-fatia.json');
  const p = projetoTemporario('rm107-ci1');
  try {
    p.carregado.manifesto.project.abbrev = 'prj';
    const thread = novaThread(p.carregado, { nome: 'fatia', modo: 'auto' }).thread;
    assert.equal(path.basename(prepararBundleCi(p.carregado, thread.id)), 'prj-fatia.json');
    p.carregado.manifesto.project.abbrev = 'alt';
    assert.throws(() => prepararBundleCi(p.carregado, thread.id),
      /nao pertence ao projeto: esperado prefixo project\.abbrev=alt/);
  } finally { p.limpar(); }
});

test('CI2: replay aceita projecao com prefixo estrutural diferente', () => {
  const projecao = criarProjecaoReplayCi({
    thread: 'prj-fatia', claims: [], check: 'agile', baseline: null, commands: [],
  });
  assert.deepEqual(validarProjecaoReplayCi(projecao), { ok: true, projecao });
});

test('CI3: ids invalidos informam a regra estrutural sem mudar o inicio da recusa do bundle', () => {
  const casos = new Map([
    ['../fora', 'caractere fora'], ['prj.fatia', 'caractere fora'], ['prj fatia', 'caractere fora'],
    ['-prj', 'hifen na borda'], ['prj-', 'hifen na borda'], ['prj--fatia', 'hifens consecutivos'],
    ['sozinho', 'falta o segundo segmento'],
  ]);
  for (const [id, regra] of casos) {
    const validacao = validarIdDaThread(id);
    assert.equal(validacao.ok, false, id);
    if (!validacao.ok) assert.match(validacao.erro, new RegExp(regra), id);
  }
  assert.throws(() => arquivoDoBundle('../fora'),
    /ci\.bundle: "\.\.\/fora" nao e id de thread: caractere fora/);
  assert.equal(arquivoDoBundle('ork-rm089f6fixture'), 'ork-rm089f6fixture.json');
  const invalida = criarProjecaoReplayCi({ thread: 'prj-fatia', claims: [], check: 'agile', baseline: null, commands: [] });
  const adulterada = { ...invalida, thread: 'sozinho' };
  const detalhe = validarIdDaThread('sozinho');
  assert.equal(detalhe.ok, false);
  assert.deepEqual(validarProjecaoReplayCi(adulterada), {
    ok: false, causa: 'invalida', detalhe: detalhe.ok ? '' : detalhe.erro,
  });
});

test('CI4: docs reconhece bundle versionado por id estrutural sem prefixo fixo', () => {
  const p = projetoTemporario('rm107-ci4');
  try {
    const modelo = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/_modelo-item.md'), 'utf8')
      .replaceAll('RM-000', 'RM-997')
      .replace('titulo: <Resultado pretendido>', 'titulo: Item sintetico')
      .replace('owner: <nome>', 'owner: Conducao do roadmap')
      .replace('  thread: null', '  thread: prj-fatia')
      .replace('  modo: null', '  modo: auto');
    commitar(p.dir, 'docs/roadmap/RM-997-item-sintetico.md', modelo, 'docs: item sintetico');
    const branch = require('../src/util').exec('git', ['checkout', '-q', '-b', 'ork/prj-fatia-full'], p.dir);
    assert.equal(branch.ok, true, branch.stderr);
    commitar(p.dir, '.ork-ci/prj-fatia.json', '{}\n', 'ci: bundle sintetico');
    const achados = verificarDocs(p.dir, { pr: true, baseBranch: 'main' }).achados;
    assert.ok(achados.some((a) => a.id === 'RM-997' && a.regra === 'docs.paridade.prospectivo'),
      'o bundle estrutural marca a thread como entregue pela candidata');
  } finally { p.limpar(); }
});

test('ID1: criacao persistida avisa somente quando o limite encurta o assunto', () => {
  assert.deepEqual(normalizarAssuntoComDiagnostico('Árvore, visão!'), { assunto: 'arvorevisao', encurtado: false });
  assert.deepEqual(normalizarAssuntoComDiagnostico('cadernosverde'), { assunto: 'cadernosverd', encurtado: true });
  const p = projetoTemporario('rm107-id1');
  try {
    const curta = executarMain(p.dir, ['thread', 'new', 'Árvore, visão!', '--modo', 'auto', '--sem-worktree']);
    assert.equal(curta.status, 0, curta.stderr);
    assert.doesNotMatch(curta.stderr, /foi encurtado pelo limite/);
    const longa = executarMain(p.dir, ['thread', 'new', 'cadernosverde', '--modo', 'auto', '--sem-worktree']);
    assert.equal(longa.status, 0, longa.stderr);
    assert.match(longa.stderr, /Aviso: o assunto da thread foi encurtado pelo limite; o assunto efetivo e "cadernosverd"\./);
  } finally { p.limpar(); }
});

test('ID4: criacao em ingles localiza o aviso de encurtamento', () => {
  const p = projetoTemporario('rm107-id4');
  try {
    const localeAnterior = process.env.LC_ALL;
    process.env.LC_ALL = 'en';
    let longa: ReturnType<typeof executarMain>;
    try { longa = executarMain(p.dir, ['thread', 'new', 'cadernosverde', '--modo', 'auto', '--sem-worktree'], 'en'); }
    finally {
      if (localeAnterior === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = localeAnterior;
    }
    assert.equal(longa.status, 0, longa.stderr);
    assert.match(longa.stderr,
      /Warning: the thread subject was shortened by the limit; the effective subject is "cadernosverd"\./);
  } finally { p.limpar(); }
});

test('ID2: criacao comum imprime o id final da colisao como ultima linha', () => {
  const p = projetoTemporario('rm107-id2');
  try {
    const primeira = executarMain(p.dir, ['thread', 'new', 'fluxoluz1', '--modo', 'auto', '--sem-worktree']);
    assert.equal(primeira.status, 0, primeira.stderr);
    assert.match(primeira.stdout, /\nthread\.id=ork-fluxoluz1\n$/);
    const colisao = executarMain(p.dir, ['thread', 'new', 'fluxoluz1', '--modo', 'auto', '--sem-worktree']);
    assert.equal(colisao.status, 0, colisao.stderr);
    assert.match(colisao.stdout, /\nthread\.id=ork-fluxoluz12\n$/);
    const ensaio = executarMain(p.dir, ['thread', 'new', 'ensaio', '--modo', 'auto', '--dry-run']);
    assert.equal(ensaio.status, 0, ensaio.stderr);
    assert.doesNotMatch(ensaio.stdout, /thread\.id=/);
  } finally { p.limpar(); }
});

test('ID3: --from-finding leva aviso de encurtamento e id efetivo a ultima linha', () => {
  const p = projetoTemporario('rm107-id3');
  try {
    const rodada = rodarAuditoria(p.carregado, 'reuse', { quando: new Date(2026, 8, 3, 2, 30), dryRun: true });
    const achado = registrarAchadoDaRodada(p.carregado, rodada.id, {
      regra: 'RU1', severidade: 'maior', titulo: 'utilitario duplicado para processamento sintetico',
      arquivo: 'README.md:1', alegacao: 'o arquivo sintetico existe', verificar: ['test -f README.md'],
      impacto: 'duas fontes sinteticas', fix: 'manter uma fonte', irreversivel: 'nenhum', estimativa: '1h',
    });
    carimbarAchado(p.dir, achado, { claim: { ...achado.claim, estado: 'verificado' } });
    const criada = executarMain(p.dir, ['thread', 'new', '--from-finding', achado.id, '--modo', 'auto', '--sem-worktree']);
    assert.equal(criada.status, 0, criada.stderr);
    assert.match(criada.stderr, /Aviso: o assunto da thread foi encurtado pelo limite/);
    assert.match(criada.stdout, /\nthread\.id=ork-utilitariodu\n$/);
  } finally { p.limpar(); }
});

test('AD1: capacidade do claude-code informa codigo, destino relativo e reparo do host', () => {
  const p = projetoTemporario('rm107-ad1');
  try {
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    const capacidade = capacidadeDoRuntimeNoProjeto(p.dir, 'claude-bg');
    assert.equal(capacidade.capaz, false);
    assert.match(String(capacidade.motivo), /^runtime\.context\.installation:/);
    assert.match(String(capacidade.motivo), /destino relativo \.claude\/plugins\/orkastery/);
    assert.match(String(capacidade.motivo), /ork adapter install claude-code$/);
    assert.equal(String(capacidade.motivo).includes(p.dir), false);
  } finally { p.limpar(); }
});

test('AD2: doctor reprova a instalacao tipada e preserva projeto legado', () => {
  const preparado = projetoTemporario('rm107-ad2-preparado');
  const legado = projetoTemporario('rm107-ad2-legado');
  try {
    instalarMcp({ projeto: preparado.dir, host: 'claude-code' });
    const check = checarRuntimeClaude(preparado.carregado, '/opt/bin/claude', '2.1.0');
    assert.equal(check.nivel, 'fail');
    assert.match(check.detalhe, /runtime\.context\.installation:/);
    assert.match(check.detalhe, /\.claude\/plugins\/orkastery/);
    assert.equal(check.correcao, 'ork adapter install claude-code');
    assert.deepEqual(capacidadeDoRuntimeNoProjeto(legado.dir, 'claude-bg'),
      { runtime: 'claude-bg', host: null, preparado: false, capaz: true, motivo: null });
    assert.equal(checarRuntimeClaude(legado.carregado, '/opt/bin/claude', '2.1.0').nivel, 'ok');
  } finally { preparado.limpar(); legado.limpar(); }
});

test('AD5: moldura inglesa preserva causa, caminho relativo e comando', () => {
  const p = projetoTemporario('rm107-ad5');
  try {
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    const check = comLocale('en', () => checarRuntimeClaude(p.carregado, '/opt/bin/claude', '2.1.0'));
    assert.match(check.detalhe,
      /^claude-bg has no usable adapter: runtime\.context\.installation: install\/check the runtime adapter in this project/);
    assert.match(check.detalhe, /relative target \.claude\/plugins\/orkastery/);
    assert.match(check.detalhe, /repair with ork adapter install claude-code/);
  } finally { p.limpar(); }
});

test('AD7: doctor avisa com detalhe e reparo quando nenhum bloco usa o claude-bg', () => {
  const p = projetoTemporario('rm107-ad7');
  try {
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    p.carregado.manifesto.conduction.allowed_modes = ['auto'];
    const setup = setupPadrao();
    setup.modos.auto.blocos[0] = { runtime: 'codex', model: 'gpt-5.5', effort: 'high' };
    gravarSetup(p.dir, setup);
    const check = checarRuntimeClaude(p.carregado, '/opt/bin/claude', '2.1.0');
    assert.equal(check.nivel, 'warn');
    assert.match(check.detalhe, /runtime\.context\.installation:/);
    assert.match(check.detalhe, /\.claude\/plugins\/orkastery/);
    assert.equal(check.correcao, 'ork adapter install claude-code');
  } finally { p.limpar(); }
});

test('AD6: capacidade do codex aponta somente o destino e o reparo do codex', () => {
  const p = projetoTemporario('rm107-ad6');
  try {
    instalarMcp({ projeto: p.dir, host: 'codex' });
    const capacidade = capacidadeDoRuntimeNoProjeto(p.dir, 'codex');
    assert.equal(capacidade.capaz, false);
    assert.match(String(capacidade.motivo), /^runtime\.context\.installation:/);
    assert.match(String(capacidade.motivo), /destino relativo \.agents\/skills\/orkastery/);
    assert.match(String(capacidade.motivo), /ork adapter install codex$/);
    assert.equal(String(capacidade.motivo).includes(p.dir), false);
  } finally { p.limpar(); }
});

test('AD3: phase run preserva o detalhe e grava no gate o reparo antes do retry', () => {
  const p = projetoTemporario('rm107-ad3');
  try {
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    const thread = novaThread(p.carregado, { nome: 'ad3', modo: 'auto' }).thread;
    const resultado = rodarFase(p.carregado, thread.id, { fase: 'GOAL', prompt: 'objetivo sintetico' });
    assert.equal(resultado.bloqueado, true);
    assert.match(String(resultado.erro), /^runtime\.unavailable: runtime\.context\.installation:/);
    assert.match(String(resultado.erro), /\.claude\/plugins\/orkastery/);
    assert.match(String(resultado.correcao), new RegExp(`^ork adapter install claude-code; depois, ork retry run ${thread.id} `));
    const gate = lerLedger(dirThread(p.dir, thread.id)).filter((e) => e.tipo === 'gate_blocked').at(-1);
    assert.equal(gate?.correcao, resultado.correcao);
    assert.equal(gate?.promptSha256, resultado.promptSha256);
  } finally { p.limpar(); }
});

test('AD4: terminal localizado mostra causa, caminho e reparo sem mudar o inicio da recusa', () => {
  const p = projetoTemporario('rm107-ad4');
  try {
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    const pt = novaThread(p.carregado, { nome: 'ad4pt', modo: 'auto' }).thread;
    const saidaPt = executarMain(p.dir, ['phase', 'run', pt.id, 'GOAL', '--prompt', 'objetivo sintetico']);
    assert.equal(saidaPt.status, 1);
    assert.match(saidaPt.stderr, /^Despacho BLOQUEADO pelo gate tipado: runtime\.unavailable\n/);
    assert.match(saidaPt.stderr, /  detalhe: runtime\.unavailable: runtime\.context\.installation:.*\.claude\/plugins\/orkastery/);
    assert.match(saidaPt.stderr, new RegExp(`  correcao: ork adapter install claude-code; depois, ork retry run ${pt.id} `));
    assert.doesNotMatch(saidaPt.stderr, /o prompt nao foi gravado em disco/);

    const en = novaThread(p.carregado, { nome: 'ad4en', modo: 'auto' }).thread;
    const localeAnterior = process.env.LC_ALL;
    process.env.LC_ALL = 'en';
    let saidaEn: ReturnType<typeof executarMain>;
    try { saidaEn = executarMain(p.dir, ['phase', 'run', en.id, 'GOAL', '--prompt', 'synthetic objective'], 'en'); }
    finally {
      if (localeAnterior === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = localeAnterior;
    }
    assert.equal(saidaEn.status, 1);
    assert.match(saidaEn.stderr, /^Dispatch BLOCKED by the typed gate: runtime\.unavailable\n/);
    assert.match(saidaEn.stderr,
      /  detail: runtime\.unavailable: runtime\.context\.installation: install\/check the runtime adapter in this project/);
    assert.match(saidaEn.stderr, /relative target \.claude\/plugins\/orkastery; repair with ork adapter install claude-code/);
    assert.match(saidaEn.stderr,
      new RegExp(`  fix: ork adapter install claude-code; then, ork retry run ${en.id} redispatches the same prompt`));
    assert.doesNotMatch(saidaEn.stderr, /the prompt was not written to disk/);
  } finally { p.limpar(); }
});

test('REF1: referencias publicam a linha final, o aviso e o id aceito pelo phase run', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const pt = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.md'), 'utf8');
  const en = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.en.md'), 'utf8');
  for (const [idioma, texto, aviso] of [
    ['pt-BR', pt, 'avisa em stderr'],
    ['en', en, 'warns on stderr'],
  ] as const) {
    assert.match(texto, /thread\.id=<id>/, idioma);
    assert.ok(texto.includes(aviso), `${idioma}: aviso de encurtamento`);
    assert.match(texto, /--from-finding <ID>` \|[^\n]+thread\.id=<id>/, idioma);
    assert.match(texto, /thread\.id=<id>[^\n]+`ork phase run`/, idioma);
  }
});

function secao(texto: string, titulo: string): string {
  const inicio = texto.indexOf(titulo);
  assert.notEqual(inicio, -1, titulo);
  const fim = texto.indexOf('\n### ', inicio + titulo.length);
  return texto.slice(inicio, fim === -1 ? texto.length : fim);
}

test('DOC1: pagina RM-107 aparece no indice com o estado do frontmatter', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const pagina = fs.readFileSync(path.join(raiz, 'docs/roadmap/RM-107-ids-de-thread-e-diagnostico-do-adaptador.md'), 'utf8');
  const indice = fs.readFileSync(path.join(raiz, 'docs/roadmap/README.md'), 'utf8');
  assert.match(pagina, /^owner: Condução do roadmap$/m);
  assert.match(pagina, /^# RM-107: IDs de thread e diagnóstico do adaptador$/m);
  const frontmatter = pagina.slice(4, pagina.indexOf('\n---', 4)).split(/\r?\n/);
  const valor = (prefixo: string) => frontmatter.find((linha) => linha.startsWith(prefixo))?.slice(prefixo.length);
  const esperada = `| [${valor('id: ')}](RM-107-ids-de-thread-e-diagnostico-do-adaptador.md) | ` +
    `${valor('titulo: ')} | ${valor('  ciclo: ')} | ${valor('  codigo: ')} | ${valor('  testes: ')} | ` +
    `${valor('  deploy: ')} | ${valor('atualizado_em: ')?.slice(0, 10)} |`;
  assert.deepEqual(indice.split(/\r?\n/).filter((linha) => linha.startsWith('| [RM-107](')), [esperada]);
});

test('DOC2: pagina RM-107 usa somente os numeros dos dois relatos e dos PRs da entrega e da versão', () => {
  const pagina = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/RM-107-ids-de-thread-e-diagnostico-do-adaptador.md'), 'utf8');
  assert.deepEqual([...new Set([...pagina.matchAll(/#(\d+)/g)].map((m) => m[1]).filter((id) => id !== '107'))].sort(), ['326', '328', '332', '334']);
  const autoria = pagina
    .replace(/<!-- ork-docs:relance:inicio -->[\s\S]*?<!-- ork-docs:relance:fim -->/, '')
    .replace(/<!-- ork-docs:estado:inicio -->[\s\S]*?<!-- ork-docs:estado:fim -->/, '');
  assert.equal(autoria.includes('—'), false);
});

test('DOC3: pagina RM-107 separa SHIP pelo Codex como futuro ligado a RM-063 e RM-093', () => {
  const pagina = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/RM-107-ids-de-thread-e-diagnostico-do-adaptador.md'), 'utf8');
  const futuro = secao(pagina, '### Item futuro: SHIP pelo Codex');
  assert.match(futuro, /proposta futura, sem implementação ou habilitação/);
  assert.match(futuro, /item 2 do relato #328/);
  assert.match(futuro, /\[RM-063\]\(RM-063-fabrica-que-nao-para\.md\)/);
  assert.match(futuro, /\[RM-093\]\(RM-093-acao-do-dono-executada-pela-fabrica\.md\)/);
});

test('DOC4: RM-063 liga o SHIP futuro a RM-107 e RM-093 sem declarar implementação', () => {
  const pagina = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/RM-063-fabrica-que-nao-para.md'), 'utf8');
  const futuro = secao(pagina, '### Item futuro relacionado: SHIP pelo Codex');
  assert.match(futuro, /permanece futuro e sem implementação/);
  assert.match(futuro, /\[RM-107\]\(RM-107-ids-de-thread-e-diagnostico-do-adaptador\.md\)/);
  assert.match(futuro, /\[RM-093\]\(RM-093-acao-do-dono-executada-pela-fabrica\.md\)/);
  assert.equal(futuro.includes('—'), false);
});

test('DOC5: RM-093 liga o SHIP futuro a RM-107 e RM-063 sem declarar implementação', () => {
  const pagina = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/RM-093-acao-do-dono-executada-pela-fabrica.md'), 'utf8');
  const futuro = secao(pagina, '### Item futuro relacionado: SHIP pelo Codex');
  assert.match(futuro, /permanece futuro e sem implementação/);
  assert.match(futuro, /\[RM-107\]\(RM-107-ids-de-thread-e-diagnostico-do-adaptador\.md\)/);
  assert.match(futuro, /\[RM-063\]\(RM-063-fabrica-que-nao-para\.md\)/);
  assert.equal(futuro.includes('—'), false);
});

test('HER1: suite usa ambiente e projetos temporarios sem o adaptador da worktree', () => {
  const raizReal = fs.realpathSync(path.resolve(__dirname, '../../..'));
  const controle = projetoTemporario('rm107-her1');
  try {
    for (const chave of ['HOME', 'ORKASTERY_HOME', 'TMPDIR'] as const) {
      assert.ok(fs.realpathSync(process.env[chave]!).startsWith(RAIZ_HERMETICA + path.sep), chave);
    }
    assert.ok(PROJETOS_TEMPORARIOS.length >= 1, 'o controle criou projeto isolado');
    assert.ok(PROJETOS_TEMPORARIOS.every((dir) => dir.startsWith(fs.realpathSync(process.env.TMPDIR!) + path.sep)));
    assert.ok(PROJETOS_TEMPORARIOS.every((dir) => dir !== raizReal));
    assert.equal(PROJETOS_TEMPORARIOS.some((dir) => dir.startsWith(path.join(raizReal, '.claude')) ||
      dir.startsWith(path.join(raizReal, '.agents'))), false);
    const fonte = fs.readFileSync(path.resolve(__dirname, '../../../core/test/rm107-prefixo-id-adaptador.test.ts'), 'utf8');
    assert.equal((fonte.match(/criarProjetoTemporario\(/g) ?? []).length, 1,
      'todos os cenarios passam pelo wrapper temporario');
  } finally {
    controle.limpar();
  }
});

test('TMP1: normalizadores retiram a pasta com UUID antes de trocar hexadecimais', () => {
  const raiz = path.join(process.env.TMPDIR!, 'ork-verify-tmp-123e4567-e89b-12d3-a456-426614174000');
  const repo = path.join(raiz, 'cenario');
  const thread = 'loc-uuid';
  const ledger = path.join(repo, '.orkastery', 'threads', thread, 'ledger.jsonl');
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  fs.writeFileSync(ledger, JSON.stringify({ tipo: 'teste', evidencia: `${repo}/Historico` }) + '\n');

  const dado = dadoDoLedger({ dir: repo } as Cenario, thread, ['teste']) as Array<{ evidencia: string }>;
  assert.equal(dado[0]?.evidencia, '<dir>/Historico');

  const tmpdirAnterior = process.env.TMPDIR;
  process.env.TMPDIR = raiz;
  try {
    const pasta = dirTemp('uuid', '<REPO>');
    assert.equal(normalizarExportDoHandoff(`Historico: ${pasta}/abcdef123456`), 'Historico: <REPO>/<SHA12>');
  } finally {
    process.env.TMPDIR = tmpdirAnterior;
    limparTudo();
  }
});

test('CHG1: a secao da 0.6.18 registra a RM-107 sem declarar entrega no texto do item', () => {
  const changelog = fs.readFileSync(path.resolve(__dirname, '../../../CHANGELOG.md'), 'utf8');
  const inicio = changelog.indexOf('## [0.6.18]');
  const secao = inicio < 0 ? '' : changelog.slice(inicio, changelog.indexOf('\n## [', inicio + 1));
  const linha = secao.split('\n').find((l) => l.startsWith('- ') && l.includes('RM-107')) ?? '';
  assert.match(linha, /^\- \*\*IDs de thread e diagnóstico do adaptador \(RM-107, alvo 0\.6\.18; issues #328 e #326\):\*\*/);
  assert.equal(/publicad|mesclad|deploy|tag criada/i.test(linha), false);
  assert.equal(linha.includes('—'), false);
  assert.match(linha, /assuntoEncurtado/);
});
