/** RM-119: portabilidade dos adaptadores e do perfil Git do MCP. */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { instalarAdaptador } from '../src/hosts';
import { capacidadeDoRuntimeNoProjeto } from '../src/runtime-context';
import { checarRuntimeClaude } from '../src/doctor';
import { comLocale } from '../src/locale';
import { instalarMcp } from '../src/mcp-install';
import { dirTemporario, projetoTemporario } from './apoio';

const CATALOGO = path.resolve(__dirname, '../../..');
const ORK_CONTROLADO = path.join(CATALOGO, 'core', 'dist', 'index.js');

function projetoComTypeModule(nome: string): string {
  const projeto = dirTemporario(`rm119-${nome}`);
  fs.writeFileSync(path.join(projeto, 'package.json'), '{"type":"module"}\n');
  return projeto;
}

function instalar(host: 'claude-code' | 'codex', projeto: string) {
  return instalarAdaptador(host, { projeto, catalogo: CATALOGO, orkBin: ORK_CONTROLADO });
}

function executarHook(arquivo: string, projeto: string, entrada = '', env: NodeJS.ProcessEnv = {}) {
  const stdin = path.join(projeto, `entrada-${path.basename(arquivo)}-${Date.now()}-${Math.random()}.json`);
  fs.writeFileSync(stdin, entrada);
  const fd = fs.openSync(stdin, 'r');
  try {
    return spawnSync(process.execPath, [arquivo], {
      cwd: projeto,
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(stdin);
  }
}

test('RM119-INSTALL: instalacao e reinstalacao criam a fronteira CommonJS e atualizam o recibo', () => {
  const projeto = projetoComTypeModule('install');
  try {
    const primeira = instalar('claude-code', projeto);
    assert.equal(primeira.ok, true);
    const raiz = path.join(projeto, '.claude', 'plugins', 'orkastery');
    const fronteira = path.join(raiz, 'package.json');
    const recibo = path.join(raiz, 'INSTALADO.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(fronteira, 'utf8')), { type: 'commonjs' });
    const antigo = JSON.parse(fs.readFileSync(recibo, 'utf8')) as {
      arquivos: Array<{ arquivo: string; sha256: string }>;
    };
    antigo.arquivos = antigo.arquivos.filter((arquivo) => arquivo.arquivo !== 'package.json');
    fs.writeFileSync(recibo, JSON.stringify(antigo, null, 2) + '\n');
    fs.unlinkSync(fronteira);

    const reparada = instalar('claude-code', projeto);
    assert.equal(reparada.ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(fronteira, 'utf8')), { type: 'commonjs' });
    const atualizado = JSON.parse(fs.readFileSync(recibo, 'utf8')) as {
      arquivos: Array<{ arquivo: string; sha256: string }>;
    };
    assert.match(atualizado.arquivos.find((arquivo) => arquivo.arquivo === 'package.json')?.sha256 ?? '',
      /^[0-9a-f]{64}$/);
  } finally { fs.rmSync(projeto, { recursive: true, force: true }); }
});

test('RM119-HOOKS: hooks instalados executam sob raiz type module e Stop permanece observacional', () => {
  const projeto = projetoComTypeModule('hooks');
  try {
    instalar('claude-code', projeto);
    const hooks = path.join(projeto, '.claude', 'plugins', 'orkastery', 'hooks');
    for (const nome of ['ork-sensor.js', 'ork-guard.js', 'ork-resposta.js', 'ork-sessao.js']) {
      const resultado = executarHook(path.join(hooks, nome), projeto);
      assert.equal(resultado.status, 0, `${nome}: ${resultado.stderr}`);
      assert.doesNotMatch(resultado.stderr, /(?:require|module) is not defined/);
    }

    const captura = path.join(projeto, 'stop.json');
    const cli = path.join(projeto, 'cli-controlado.cjs');
    fs.writeFileSync(cli, `#!/usr/bin/env node\nconst fs=require('node:fs');` +
      `fs.writeFileSync(process.env.RM119_CAPTURA,JSON.stringify({args:process.argv.slice(2)}));\n`);
    fs.chmodSync(cli, 0o755);
    const stop = executarHook(path.join(hooks, 'ork-sensor.js'), projeto, JSON.stringify({
      hook_event_name: 'Stop', session_id: 'sessao-controlada', cwd: projeto,
      background_tasks: [], session_crons: [],
    }), { ORK_SENSOR_CLI: cli, RM119_CAPTURA: captura });
    assert.equal(stop.status, 0, stop.stderr);
    const evento = JSON.parse(fs.readFileSync(captura, 'utf8')) as { args: string[] };
    assert.deepEqual(evento.args.slice(0, 5), ['sessions', 'event', '--tipo', 'stop', '--sessao']);
    assert.equal(evento.args[5], 'sessao-controlada');
    assert.equal(stop.stdout, '', 'o sensor observa; o nucleo produz phase_result');
  } finally { fs.rmSync(projeto, { recursive: true, force: true }); }
});

test('RM119-CODEX: Codex instala a fronteira em hooks sem sobrescrever package.json alheio', () => {
  const projeto = projetoComTypeModule('codex');
  const divergente = projetoComTypeModule('codex-divergente');
  try {
    const instalada = instalar('codex', projeto);
    assert.equal(instalada.ok, true);
    const hooks = path.join(projeto, '.codex', 'hooks');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(hooks, 'package.json'), 'utf8')), { type: 'commonjs' });
    const executado = executarHook(path.join(hooks, 'ork-sessao.js'), projeto);
    assert.equal(executado.status, 0, executado.stderr);

    const hooksAlheios = path.join(divergente, '.codex', 'hooks');
    fs.mkdirSync(hooksAlheios, { recursive: true });
    fs.writeFileSync(path.join(hooksAlheios, 'package.json'), '{"type":"module","private":true}\n');
    const barrada = instalar('codex', divergente);
    assert.equal(barrada.ok, false);
    assert.ok(barrada.precisamDeDecisao.some((arquivo) => arquivo.relativo === '.codex/hooks/package.json'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(hooksAlheios, 'package.json'), 'utf8')),
      { type: 'module', private: true });
  } finally {
    fs.rmSync(projeto, { recursive: true, force: true });
    fs.rmSync(divergente, { recursive: true, force: true });
  }
});

function atualizarArquivoInstalado(raiz: string, relativo: string, conteudo: string | null): void {
  const reciboPath = path.join(raiz, 'INSTALADO.json');
  const recibo = JSON.parse(fs.readFileSync(reciboPath, 'utf8')) as {
    arquivos: Array<{ arquivo: string; sha256: string; bytes: number }>;
  };
  const arquivo = recibo.arquivos.find((item) => item.arquivo === relativo);
  assert.ok(arquivo, relativo);
  const destino = path.join(raiz, relativo);
  if (conteudo === null) {
    recibo.arquivos = recibo.arquivos.filter((item) => item !== arquivo);
    fs.unlinkSync(destino);
  } else {
    fs.writeFileSync(destino, conteudo);
    arquivo.sha256 = createHash('sha256').update(conteudo).digest('hex');
    arquivo.bytes = Buffer.byteLength(conteudo);
  }
  fs.writeFileSync(reciboPath, JSON.stringify(recibo, null, 2) + '\n');
}

test('RM119-DOCTOR: tipo efetivo e fronteira observavel governam doctor, escada e retry sem executar hook', () => {
  const p = projetoTemporario('rm119-doctor');
  try {
    fs.writeFileSync(path.join(p.dir, 'package.json'), '{"type":"module"}\n');
    instalarMcp({ projeto: p.dir, host: 'claude-code' });
    instalar('claude-code', p.dir);
    const plugin = path.join(p.dir, '.claude', 'plugins', 'orkastery');

    atualizarArquivoInstalado(plugin, 'hooks/ork-sensor.js', 'throw new Error("hook nao deve executar");\n');
    assert.equal(capacidadeDoRuntimeNoProjeto(p.dir, 'claude-bg').capaz, true);
    assert.equal(fs.existsSync(path.join(p.dir, 'hook-executado')), false);

    atualizarArquivoInstalado(plugin, 'package.json', '{"type":"module"}\n');
    const incompatível = capacidadeDoRuntimeNoProjeto(p.dir, 'claude-bg');
    assert.equal(incompatível.capaz, false);
    assert.match(String(incompatível.motivo), /fronteira CommonJS dos hooks ausente, invalida ou incompativel/);
    assert.match(String(incompatível.motivo), /destino relativo \.claude\/plugins\/orkastery/);
    assert.match(String(incompatível.motivo), /ork adapter install claude-code$/);
    const doctor = checarRuntimeClaude(p.carregado, '/opt/bin/claude', '2.1.0');
    assert.equal(doctor.nivel, 'fail');
    assert.equal(doctor.correcao, 'ork adapter install claude-code');
    const ingles = comLocale('en', () => checarRuntimeClaude(p.carregado, '/opt/bin/claude', '2.1.0'));
    assert.match(ingles.detalhe, /CommonJS boundary is missing, invalid, or incompatible/);

    atualizarArquivoInstalado(plugin, 'package.json', '{invalido');
    assert.equal(capacidadeDoRuntimeNoProjeto(p.dir, 'claude-bg').capaz, false);

    atualizarArquivoInstalado(plugin, 'package.json', null);
    fs.unlinkSync(path.join(p.dir, 'package.json'));
    const semFronteira = capacidadeDoRuntimeNoProjeto(p.dir, 'claude-bg');
    assert.equal(semFronteira.capaz, false);
    assert.match(String(semFronteira.motivo), /ork adapter install claude-code$/);
  } finally { p.limpar(); }
});

test('RM119-GUIDES adaptador: guias explicam fronteira, diagnostico, reparo e selecao', () => {
  const pt = fs.readFileSync(path.join(CATALOGO, 'adapters', 'claude-code', 'README.md'), 'utf8');
  const en = fs.readFileSync(path.join(CATALOGO, 'core', 'assets', 'adapters-en', 'claude-code',
    'README.md'), 'utf8');
  for (const trecho of ['type: commonjs', 'ork adapter install claude-code', 'ork doctor',
    'escada automatica', 'retry']) assert.match(pt, new RegExp(trecho));
  for (const trecho of ['type: commonjs', 'ork adapter install claude-code', 'ork doctor',
    'automatic staircase', 'retry']) assert.match(en, new RegExp(trecho));
});

test('RM119-GUIDES cli: referencias explicam diagnostico, correcao e selecao de destino', () => {
  const pt = fs.readFileSync(path.join(CATALOGO, 'docs', 'referencia', 'cli.md'), 'utf8');
  const en = fs.readFileSync(path.join(CATALOGO, 'docs', 'referencia', 'cli.en.md'), 'utf8');
  for (const trecho of ['ork doctor', 'fronteira CommonJS', 'ork adapter install claude-code',
    'seleção automática', 'escada automática', 'retry']) {
    assert.match(pt, new RegExp(trecho.replace(/ /g, '\\s+')));
  }
  for (const trecho of ['ork doctor', 'CommonJS boundary', 'ork adapter install claude-code',
    'automatic dispatch selection', 'automatic staircase', 'recovery retry']) {
    assert.match(en, new RegExp(trecho.replace(/ /g, '\\s+')));
  }
});

test('RM119-PUBLIC: pagina, indice e changelog registram o contrato sem anunciar publicacao', () => {
  const relativo = 'RM-119-adaptadores-e-git-mcp-compativeis-com-configuracoes-do-projeto.md';
  const pagina = fs.readFileSync(path.join(CATALOGO, 'docs', 'roadmap', relativo), 'utf8');
  const indice = fs.readFileSync(path.join(CATALOGO, 'docs', 'roadmap', 'README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(CATALOGO, 'CHANGELOG.md'), 'utf8');
  assert.match(pagina,
    /^# RM-119: Adaptadores e Git do MCP compatíveis com configurações do projeto$/m);
  assert.equal(indice.split(`[RM-119](${relativo})`).length - 1, 1);
  const naoPublicado = changelog.split('## Não publicado')[1]?.split(/^## \[/m)[0] ?? '';
  for (const trecho of ['fronteiras CommonJS', 'doctor', 'escada', 'retry', 'gh-resolved',
    'glab-resolved-head', 'status, commit, SHIP, preparo de CI e consulta de experiência',
    'subchaves ativas']) assert.match(naoPublicado, new RegExp(trecho));
  assert.doesNotMatch(naoPublicado, /publicad[ao]|lançad[ao]|disponível em/iu);
});

test('RM119-MUTANTES: especificacao cobre C1 a C26 com alvos unicos de produto ou documento', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(CATALOGO, 'core', 'test', 'mutantes',
    'rm119-adapter-git-portability.json'), 'utf8')) as {
    contrato: string;
    mutantes: Array<{ id: string; claims: string[]; modulo?: string; arquivo?: string;
      conteudo?: string; de: string; para: string; teste: string; nome: string }>;
  };
  assert.equal(spec.contrato, 'ork.mutantes/v1');
  assert.deepEqual(spec.mutantes.map((mutante) => mutante.id),
    Array.from({ length: 11 }, (_, indice) => `M${String(indice + 1).padStart(2, '0')}`));
  const modulos = new Set(['hosts', 'runtime-context', 'mcp-git', 'locale']);
  for (const mutante of spec.mutantes) {
    const alvos = [mutante.modulo, mutante.arquivo, mutante.conteudo].filter(Boolean);
    assert.equal(alvos.length, 1, `${mutante.id}: um alvo`);
    assert.notEqual(mutante.de, mutante.para, `${mutante.id}: troca efetiva`);
    assert.match(mutante.teste, /^[a-z0-9][a-z0-9-]+$/);
    assert.ok(mutante.nome.startsWith('^RM119-'), `${mutante.id}: caso RM119 publico`);
    if (mutante.modulo) {
      assert.ok(modulos.has(mutante.modulo), `${mutante.id}: modulo de produto`);
      for (const relativo of [`core/dist/${mutante.modulo}.js`,
        `core/dist-test/src/${mutante.modulo}.js`]) {
        const texto = fs.readFileSync(path.join(CATALOGO, relativo), 'utf8');
        assert.equal(texto.split(mutante.de).length - 1, 1, `${mutante.id}: ${relativo}`);
      }
    } else {
      const relativo = mutante.arquivo ?? mutante.conteudo!;
      assert.ok(relativo === 'CHANGELOG.md' || relativo.startsWith('docs/') ||
        relativo === 'adapters/claude-code/hooks/ork-sensor.js', `${mutante.id}: alvo permitido`);
      const texto = fs.readFileSync(path.join(CATALOGO, relativo), 'utf8');
      assert.equal(texto.split(mutante.de).length - 1, 1, `${mutante.id}: ${relativo}`);
    }
  }
  const cobertas = new Set(spec.mutantes.flatMap((mutante) => mutante.claims));
  assert.deepEqual([...cobertas].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))),
    Array.from({ length: 26 }, (_, indice) => `C${indice + 1}`));
  for (const mutante of spec.mutantes.slice(0, 10)) assert.ok(mutante.claims.includes('C20'));
  for (const mutante of spec.mutantes) assert.ok(mutante.claims.includes('C26'));
});
