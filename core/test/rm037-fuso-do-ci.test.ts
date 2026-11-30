/**
 * RM-037 (ork-rm037fusoaut, C1 e C4): o verify local roda os comandos no fuso do CI.
 *
 * O CI roda os testes em UTC, e o verify local entregava ao comando o fuso da maquina: um teste que so passava nesse fuso
 * saia verde no verify local e vermelho no CI. Aqui quem chama o verify fica em America/Sao_Paulo (o `process.env.TZ`
 * deste processo, devolvido no fim de cada caso), e um arquivo de teste de fixture depende do fuso do processo: com um
 * instante fixo, a data local e 29 em America/Sao_Paulo e 30 em UTC. Ele passa rodado direto no fuso de quem chama e
 * reprova em UTC. Pelo verify, sem executor injetado, ele reprova pelo nome no `verify.test` do Classic, numa claim da
 * rodada, na baseline e na lane do Agile, que passa pelo `core/scripts/test-lanes.cjs` ate o `node --test`, como no CI.
 * O processo de quem chama segue no fuso dele: `process.env.TZ` e o fuso que o `Intl` resolve sao os mesmos depois da
 * rodada. Nenhum caso le o relogio real nem depende do fuso do processo que roda a suite. Os nomes comecam por "FC".
 */
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { adicionarClaim } from '../src/claims';
import { carregarManifesto } from '../src/manifest';
import { novaThread } from '../src/thread';
import type { ResultadoDeComando } from '../src/types';
import { ambienteDoVerify, executar, FUSO_DO_CI, gravarBaseline, verificar } from '../src/verify';
import { ajustarManifesto, commitar, projetoTemporario, type ProjetoDeTeste } from './apoio';

const FUSO_DE_QUEM_CHAMA = 'America/Sao_Paulo';
/** 22h30 de 29/11/2026 no fuso de quem chama e 1h30 de 30/11/2026 em UTC. */
const INSTANTE = '2026-11-30T01:30:00Z';
const NOME_DA_FIXTURE = 'FIXTURE1: a data local do instante fixo segue o fuso do processo';
const ARQUIVO_DA_FIXTURE = 'core/dist-test/test/fuso.test.js';
const FIXTURE = "'use strict';\nconst { test } = require('node:test');\nconst assert = require('node:assert');\n" +
  `test(${JSON.stringify(NOME_DA_FIXTURE)}, () => { assert.equal(new Date(${JSON.stringify(INSTANTE)}).getDate(), 29); });\n`;
const CORE = path.resolve(__dirname, '../..');
/** Sem `/proc/stat`, o steal da maquina nao entra no veredito da rodada. */
const SEM_PROC_STAT = (): null => null;

/** A pasta de apoio de um caso: casa, casa do `ork`, cache e casa do Codex proprias, fora da maquina de quem roda. */
function apoioDoCaso(nome: string): string {
  const apoio = fs.mkdtempSync(path.join(os.tmpdir(), `ork-${nome}-`));
  for (const pasta of ['home', 'ork-home', 'cache', 'codex-home']) fs.mkdirSync(path.join(apoio, pasta));
  return apoio;
}

/**
 * Roda `corpo` como quem chama o verify: ambiente minimo e isolado, no fuso de quem chama, sem o contexto do runner que
 * roda esta suite. O ambiente original volta no fim, com o fuso dele.
 */
function comoQuemChama<T>(apoio: string, extra: NodeJS.ProcessEnv, corpo: () => T): T {
  const antes = { ...process.env };
  for (const nome of Object.keys(process.env)) delete process.env[nome];
  Object.assign(process.env, {
    HOME: path.join(apoio, 'home'), LANG: 'C.UTF-8', LOGNAME: 'pessoa', USER: 'pessoa', SHELL: '/usr/bin/bash',
    // O PATH minimo leva a pasta do node que roda o teste: fora desta maquina, node e npm nao moram em /usr/bin.
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    ORKASTERY_HOME: path.join(apoio, 'ork-home'), XDG_CACHE_HOME: path.join(apoio, 'cache'),
    CODEX_HOME: path.join(apoio, 'codex-home'), TZ: FUSO_DE_QUEM_CHAMA, ...extra,
  });
  try {
    return corpo();
  } finally {
    for (const nome of Object.keys(process.env)) delete process.env[nome];
    Object.assign(process.env, antes);
  }
}

/** O processo de quem chama segue no fuso dele, pelo ambiente, pelo `Intl` e pela data local do instante. */
function processoNoFusoDeQuemChama(onde: string): void {
  assert.equal(process.env.TZ, FUSO_DE_QUEM_CHAMA, `${onde}: process.env.TZ mudou`);
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, FUSO_DE_QUEM_CHAMA, `${onde}: o Intl mudou de fuso`);
  assert.equal(new Date(INSTANTE).getDate(), 29, `${onde}: a data local do processo mudou`);
}

/** O comando reprovou, e o nome do teste da fixture esta entre os que cairam. */
function caiuPeloNome(r: Pick<ResultadoDeComando, 'ok' | 'testeQueCaiu'> | undefined, onde: string): void {
  assert.ok(r, `${onde}: sem resultado`);
  assert.equal(r.ok, false, `${onde}: passou no fuso de quem chama (${JSON.stringify(r)})`);
  assert.ok(r.testeQueCaiu?.includes(NOME_DA_FIXTURE), `${onde}: sem o nome do teste (${JSON.stringify(r)})`);
}

/**
 * O projeto de fixture: a fixture versionada, o `verify.test` que a roda, o preparo e o Agile com a lane hermetica do
 * nucleo (`npm --prefix <core> run test:hermetica`), que le os testes da fixture por `ORK_LANES_DIR`.
 */
function projetoDaFixture(nome: string): ProjetoDeTeste {
  const p = projetoTemporario(nome);
  commitar(p.dir, ARQUIVO_DA_FIXTURE, FIXTURE, 'fixture do fuso');
  ajustarManifesto(p, '  # build: nao detectado', '  build: "echo passo-a"');
  ajustarManifesto(p, '  # test: nao detectado',
    `  test: "node --test ${ARQUIVO_DA_FIXTURE}"\n  preparo: "echo passo-a && echo passo-b"`);
  fs.appendFileSync(path.join(p.dir, 'orkastery.yaml'), '\ncheck:\n  mode: agile\n  agile:\n    produto:\n      - "README.md"\n' +
    `    test:\n      hermetica: "npm --prefix ${CORE} run test:hermetica"\n`);
  p.carregado = carregarManifesto(p.dir)!;
  assert.deepEqual(p.carregado.erros, []);
  return p;
}

test('FC1: o executar entrega TZ=UTC ao comando e não escreve o fuso no processo de quem chama', () => {
  const apoio = apoioDoCaso('rm037-fc1');
  try {
    comoQuemChama(apoio, {}, () => {
      assert.equal(FUSO_DO_CI, 'UTC');
      const base = { TZ: FUSO_DE_QUEM_CHAMA, OUTRA: 'mantida' };
      const ambiente = ambienteDoVerify(base);
      assert.equal(ambiente.TZ, FUSO_DO_CI, 'o fuso do CI vence o herdado');
      assert.equal(ambiente.OUTRA, 'mantida');
      assert.deepEqual(base, { TZ: FUSO_DE_QUEM_CHAMA, OUTRA: 'mantida' }, 'a base de quem chama não muda');
      assert.equal(ambienteDoVerify().TZ, FUSO_DO_CI);
      const r = executar('fuso', 'printf "%s|" "$TZ"; date +%Z', apoio, 10_000);
      assert.equal(r.ok, true, r.resumo);
      assert.equal(r.resumo, 'UTC|UTC');
      // D5: o comando que declara o proprio fuso roda nele, porque a atribuicao vence o ambiente no `bash -c`.
      const declarado = executar('fuso-declarado',
        `TZ=${FUSO_DE_QUEM_CHAMA} node -e 'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)'`, apoio, 10_000);
      assert.equal(declarado.ok, true, declarado.resumo);
      assert.equal(declarado.resumo, FUSO_DE_QUEM_CHAMA);
      processoNoFusoDeQuemChama('depois do executar');
    });
  } finally {
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('FC2: a fixture depende do fuso do processo: passa rodada direto no fuso de quem chama e reprova em UTC', () => {
  const apoio = apoioDoCaso('rm037-fc2');
  try {
    const arquivo = path.join(apoio, 'fuso.test.js');
    fs.writeFileSync(arquivo, FIXTURE, 'utf8');
    const rodarDireto = (fuso: string) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', arquivo],
      { cwd: apoio, encoding: 'utf8', env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, LANG: 'C.UTF-8', TZ: fuso } });
    const noFusoDeQuemChama = rodarDireto(FUSO_DE_QUEM_CHAMA);
    assert.equal(noFusoDeQuemChama.status, 0, noFusoDeQuemChama.stdout + noFusoDeQuemChama.stderr);
    assert.match(noFusoDeQuemChama.stdout, /^ok 1 - FIXTURE1:/m);
    const emUtc = rodarDireto(FUSO_DO_CI);
    assert.equal(emUtc.status, 1, emUtc.stdout + emUtc.stderr);
    assert.match(emUtc.stdout, /^not ok 1 - FIXTURE1:/m);
  } finally {
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('FC3: no Classic, o verify.test, a claim da rodada e a baseline reprovam pelo nome o teste que só passa no fuso da máquina', () => {
  const p = projetoDaFixture('rm037-fc3');
  const apoio = apoioDoCaso('rm037-fc3');
  try {
    comoQuemChama(apoio, {}, () => {
      const { thread: t } = novaThread(p.carregado, { nome: 'fuso do ci no classic', modo: 'auto' });
      adicionarClaim(p.dir, t.id, { arquivo: 'core/src/fuso.ts', alegacao: 'a fixture passa no verify',
        verificar: [`node --test ${ARQUIVO_DA_FIXTURE}`], semProvaLocal: true });
      const r = verificar(p.carregado, t.id, { check: 'classic', lerProcStat: SEM_PROC_STAT });
      assert.equal(r.ok, false, JSON.stringify(r.motivos));
      caiuPeloNome(r.comandos.find((c) => c.nome === 'test'), 'verify.test do Classic');
      const claim = r.claims.find((c) => c.claim.id === 'C1');
      assert.equal(claim?.verificado, false, JSON.stringify(claim));
      caiuPeloNome(claim?.execucoes[0], 'claim da rodada no Classic');
      processoNoFusoDeQuemChama('depois do verify no Classic');
      const baseline = gravarBaseline(p.carregado, t.id, undefined, {}, 'cli', SEM_PROC_STAT, 'classic');
      caiuPeloNome(baseline.comandos.find((c) => c.nome === 'test'), 'baseline');
      processoNoFusoDeQuemChama('depois da baseline');
    });
  } finally {
    p.limpar();
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('FC4: no Agile, a lane pelo test-lanes.cjs e a claim reprovam pelo nome o teste que só passa no fuso da máquina', () => {
  const p = projetoDaFixture('rm037-fc4');
  const apoio = apoioDoCaso('rm037-fc4');
  try {
    comoQuemChama(apoio, { ORK_LANES_DIR: path.join(p.dir, path.dirname(ARQUIVO_DA_FIXTURE)), ORK_LANES_INTEGRACAO: '' }, () => {
      const { thread: t } = novaThread(p.carregado, { nome: 'fuso do ci no agile', modo: 'auto' });
      adicionarClaim(p.dir, t.id, { arquivo: 'core/src/fuso.ts', alegacao: 'a fixture passa no verify',
        verificar: [`node --test ${ARQUIVO_DA_FIXTURE}`], semProvaLocal: true });
      // Medicao injetada: a carga da maquina nao decide o plano de CPU do grupo.
      const r = verificar(p.carregado, t.id, { lerProcStat: SEM_PROC_STAT, medicaoCpuAgendador: { carga1: 0, stealPct: 0 } });
      assert.equal(r.ok, false, JSON.stringify(r.motivos));
      const teste = r.comandos.find((c) => c.nome === 'test');
      const lane = teste?.lanes?.find((l) => l.lane === 'hermetica');
      assert.ok(lane, `sem a lane hermetica: ${JSON.stringify(teste)}`);
      assert.equal(lane.comando, `npm --prefix ${CORE} run test:hermetica`, 'a lane passa pelo test-lanes.cjs do nucleo');
      caiuPeloNome(lane, 'lane hermetica do Agile');
      caiuPeloNome(teste, 'test das lanes');
      const claim = r.claims.find((c) => c.claim.id === 'C1');
      assert.equal(claim?.verificado, false, JSON.stringify(claim));
      caiuPeloNome(claim?.execucoes[0], 'claim da rodada no Agile');
      processoNoFusoDeQuemChama('depois do verify no Agile');
    });
  } finally {
    p.limpar();
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('FC5: a rodada do verify e a baseline deixam process.env.TZ e o fuso do Intl como quem chamou os deixou', () => {
  const p = projetoTemporario('rm037-fc5');
  const apoio = apoioDoCaso('rm037-fc5');
  try {
    ajustarManifesto(p, '  # test: nao detectado', '  test: "date +%Z"');
    comoQuemChama(apoio, {}, () => {
      const { thread: t } = novaThread(p.carregado, { nome: 'fuso do processo', modo: 'auto' });
      processoNoFusoDeQuemChama('antes da rodada');
      const r = verificar(p.carregado, t.id, { check: 'classic', lerProcStat: SEM_PROC_STAT });
      assert.equal(r.comandos.find((c) => c.nome === 'test')?.resumo, 'UTC', JSON.stringify(r.comandos));
      processoNoFusoDeQuemChama('depois do verify');
      const baseline = gravarBaseline(p.carregado, t.id, undefined, {}, 'cli', SEM_PROC_STAT, 'classic');
      assert.equal(baseline.comandos.find((c) => c.nome === 'test')?.resumo, 'UTC', JSON.stringify(baseline.comandos));
      processoNoFusoDeQuemChama('depois da baseline');
    });
  } finally {
    p.limpar();
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});
