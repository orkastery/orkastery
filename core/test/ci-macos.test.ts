import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const prova = require('../../scripts/provar-macos-instalado.cjs') as {
  classificarSecurityScan: (relatorio: unknown, codigo: number) => { estado: string; ferramentas: string[] };
  conferirChecksDoDoctor?: (checks: object[], plataforma?: string) => void;
};

const contagens = { new: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
  existing: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
  dismissed: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } };
const relatorio = (tools: object[], findings: object[] = []) => ({ schema: 'ork.security-scan/v1', base: 'base', head: 'head',
  generatedAt: new Date(0).toISOString(), stacks: ['js'], tools, excluded: [], findings });
const ferramenta = (name: string, category: string, state: string, reason?: string) =>
  ({ name, category, version: '1', executor: state === 'ran' ? 'docker' : null, state, ...(reason ? { reason } : {}), counts: contagens });

test('jobs Linux e macOS percorrem o quickstart instalado e publicação exige a prova macOS', () => {
  const raiz = path.resolve(__dirname, '..', '..', '..');
  const workflow = fs.readFileSync(path.join(raiz, '.github/workflows/ci.yml'), 'utf8');
  const publicar = fs.readFileSync(path.join(raiz, '.github/workflows/publicar.yml'), 'utf8');
  const manifesto = fs.readFileSync(path.join(raiz, 'orkastery.yaml'), 'utf8');
  const script = fs.readFileSync(path.join(raiz, 'core/scripts/provar-macos-instalado.cjs'), 'utf8');
  const testeRm124 = fs.readFileSync(path.join(raiz, 'core/test/rm124-git-apple.test.ts'), 'utf8');
  assert.match(workflow, /portabilidade-macos:[\s\S]*runs-on: macos-latest/);
  assert.match(workflow, /portabilidade-macos:[\s\S]*node-version: '24'/);
  assert.match(workflow, /portabilidade-macos:[\s\S]*provar ork_git_status e ork_git_commit com o Git do sistema[\s\S]*RM-124 macOS real via MCP/);
  const casoRm124 = workflow.match(/--test-name-pattern="([^"]+)" core\/dist-test\/test\/rm124-git-apple\.test\.js/)?.[1];
  assert.ok(casoRm124, 'o workflow declara o caso focado da RM-124');
  assert.ok(testeRm124.includes(`test('${casoRm124}'`), 'o caso usado pelo workflow existe na fonte da suíte');
  assert.match(workflow, /portabilidade-linux:[\s\S]*runs-on: ubuntu-latest/);
  assert.equal(workflow.match(/node core\/scripts\/provar-macos-instalado\.cjs/g)?.length, 2);
  assert.match(script, /npm', \['pack'/);
  assert.match(script, /npm', \['install', '-g', '--prefix'/);
  assert.match(script, /fixtureDoProjeto/);
  assert.match(script, /package-lock\.json/);
  assert.match(script, /binDoPrefixo/);
  assert.match(script, /HOME: home/);
  assert.match(script, /resolverNoPath\('ork', ambiente\)/);
  assert.match(script, /\['demo'\]/);
  assert.match(script, /'thread', 'new'/);
  assert.match(script, /'doctor', '--json'/);
  assert.match(script, /'claims', 'add'/);
  assert.match(script, /'verify', threadId/);
  assert.match(script, /name: 'ork_verify'/);
  assert.match(script, /name: 'ork_verify_status'/);
  assert.match(script, /estado\.estado !== 'concluido'/);
  assert.match(script, /'claims', 'conferir'/);
  assert.match(script, /claims\.conferir\.sandbox-indisponivel/);
  assert.match(script, /process\.platform === 'darwin'/);
  assert.match(script, /mcpVerify/);
  assert.match(script, /claimsConferir/);
  assert.match(script, /'security-scan', '--json'/);
  assert.match(script, /ORK_SECURITY_SCAN_REQUIRED: '1'/);
  assert.ok(script.indexOf("executar('npm', ['test']") < script.indexOf("executarComSaida('ork', ['security-scan'"));
  assert.doesNotMatch(script, /--sem-worktree|dist', 'verify\.js'/);
  assert.doesNotMatch(script, /node core\/dist\/index\.js/);
  assert.match(publicar, /provar-portabilidade-macos:[\s\S]*runs-on: macos-latest[\s\S]*provar-macos-instalado\.cjs/);
  assert.match(publicar, /provar-portabilidade-macos:[\s\S]*package-manager-cache: false/);
  assert.match(publicar, /needs: \[provar-grafo, provar-portabilidade-macos\]/);
  assert.doesNotMatch(workflow, /portabilidade-(?:macos|linux):[\s\S]*?continue-on-error:\s*true/);
  assert.doesNotMatch(publicar, /provar-portabilidade-macos:[\s\S]*?continue-on-error:\s*true/);
  assert.match(manifesto, /- "pacote instalado e quickstart no Linux"/);
  assert.match(manifesto, /- "pacote instalado e quickstart no macOS"/);
});

test('classificação do scan aceita cobertura real ou falta de contêiner, sem verde vazio', () => {
  const coberto = relatorio([
    ferramenta('gitleaks', 'secret', 'ran'), ferramenta('semgrep', 'sast', 'ran'),
    ferramenta('npm-audit', 'dependency', 'ran'), ferramenta('trivy-config', 'iac', 'ran'), ferramenta('zizmor', 'workflow', 'ran'),
  ]);
  assert.equal(prova.classificarSecurityScan(coberto, 0).estado, 'coberto');
  const semRuntime = relatorio([
    ferramenta('gitleaks', 'secret', 'unavailable', 'docker-missing'),
    ferramenta('semgrep', 'sast', 'unavailable', 'docker-daemon-down'),
  ]);
  assert.equal(prova.classificarSecurityScan(semRuntime, 1).estado, 'nao-coberto-sem-runtime-de-container');
  assert.throws(() => prova.classificarSecurityScan(semRuntime, 0), /saiu verde/);
  assert.throws(() => prova.classificarSecurityScan({ schema: 'ork.security-scan/v1', tools: [] }, 1), /relatório/);
  assert.throws(() => prova.classificarSecurityScan(relatorio([
    ferramenta('gitleaks', 'secret', 'ran'), ferramenta('semgrep', 'sast', 'unavailable', 'docker-missing'),
  ], [{ status: 'new', loop: true }]), 1), /achado novo no laço/);
  assert.throws(() => prova.classificarSecurityScan(relatorio([
    ferramenta('gitleaks', 'secret', 'failed', 'exit-127: comando não encontrado'),
  ]), 1), /não cobriu gitleaks/);
  const comDispensa = relatorio([
    ferramenta('gitleaks', 'secret', 'ran'),
    ferramenta('zizmor', 'workflow', 'unavailable', 'unsupported-ci'),
  ]);
  assert.equal(prova.classificarSecurityScan(comDispensa, 0).estado, 'coberto');
});

test('RM129-CI: o job do macOS roda o caso real do watcher, sem continue-on-error, e o arquivo e o caso existem', () => {
  const raiz = path.resolve(__dirname, '..', '..', '..');
  const workflow = fs.readFileSync(path.join(raiz, '.github/workflows/ci.yml'), 'utf8');
  // O job vai do nome dele até a próxima linha com o mesmo recuo ou menor. Assim, um passo de outro job não conta.
  const job = /^ {2}portabilidade-macos:\n((?: {3,}.*\n|\n)*)/m.exec(workflow)?.[1];
  assert.ok(job, 'o job portabilidade-macos existe');
  assert.match(job, /^ {4}runs-on: macos-latest$/m);
  assert.doesNotMatch(job, /continue-on-error/);
  const passos = job.split(/^ {6}- /m).slice(1).filter((passo) => passo.includes('rm129'));
  assert.equal(passos.length, 1, 'um só passo da RM-129 no job');
  assert.doesNotMatch(passos[0]!, /^ {8}if:/m);
  const comando = /^ {8}run: npm --prefix core run build:test && node --test --test-name-pattern="([^"]+)" core\/dist-test\/test\/(\S+)\.test\.js$/m
    .exec(passos[0]!);
  assert.ok(comando, 'o passo compila os testes e roda o caso focado');
  const [, caso, arquivo] = comando;
  const fonte = path.join(raiz, 'core/test', `${arquivo}.test.ts`);
  assert.ok(fs.existsSync(fonte), `${arquivo}.test.ts existe`);
  // O node --test sai 0 quando o filtro não acha caso nenhum.
  assert.ok(fs.readFileSync(fonte, 'utf8').includes(`test('${caso}', { skip: process.platform !== 'darwin' }`),
    'o caso filtrado existe e só é pulado fora do macOS');
});

test('RM129-PROVA: a prova instalada exige o watcher de sessão em ok no macOS e não o exige no Linux', () => {
  const conferir = prova.conferirChecksDoDoctor;
  assert.equal(typeof conferir, 'function', 'a prova instalada confere os checks do doctor');
  const comuns = [{ nome: 'trava portátil', nivel: 'ok' }, { nome: 'shell do verify', nivel: 'warn' }];
  const comWatcher = (nivel: string) => [...comuns, { nome: 'watcher de sessão', nivel, detalhe: 'SIMULADO' }];
  assert.doesNotThrow(() => conferir!(comWatcher('ok'), 'darwin'));
  for (const checks of [comuns, comWatcher('warn'), comWatcher('fail')])
    assert.throws(() => conferir!(checks, 'darwin'), /watcher de sessão/);
  assert.doesNotThrow(() => conferir!(comuns, 'linux'));
  // Os checks comuns continuam exigidos nas duas plataformas.
  for (const plataforma of ['darwin', 'linux']) {
    assert.throws(() => conferir!(comWatcher('ok').slice(1), plataforma), /trava portátil/);
    assert.throws(() => conferir!([comWatcher('ok')[0]!, { nome: 'shell do verify', nivel: 'fail' }, comWatcher('ok')[2]!], plataforma),
      /shell do verify/);
  }
  const script = fs.readFileSync(path.resolve(__dirname, '../../scripts/provar-macos-instalado.cjs'), 'utf8');
  assert.match(script, /executarComSaida\('ork', \['doctor', '--json'\], projeto\)[\s\S]*\n {4}conferirChecksDoDoctor\(checks\);\n/);
});
