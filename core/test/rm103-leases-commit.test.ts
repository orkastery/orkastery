/** RM-103: leases de caminho compatíveis com o commit da própria thread. */
import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import * as claimsDoNucleo from '../src/claims';
import { adicionarClaim, lerClaims } from '../src/claims';
import { prepararBundleCi } from '../src/ci';
import {
  executarCommitMcpNoProcesso, PRAZO_DO_LEASE_DO_COMMIT_MS, situacaoDoLeaseNoCommit,
  type PedidoCommitMcp, type ResultadoCommitMcp,
} from '../src/mcp-git';
import type { ManifestoCarregado } from '../src/manifest';
import { chaveDoReciboDeProva, impressaoDosComandos } from '../src/recibo-prova';
import { adquirir, adquirirRegiao, caminhoLease, lerLease, regravarLease } from '../src/leases';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { exec } from '../src/util';
import type { Lease } from '../src/types';

isolarConfiguracaoGlobalDoGit('rm103-leases-commit');

const AGORA = '2020-01-01T12:00:00.000Z';
const ANTES = '2020-01-01T11:59:59.999Z';
const DEPOIS = '2020-01-01T12:00:00.001Z';
const ANTIGO = '2020-01-01T11:00:00.000Z';
/** O fim da janela do lease temporário do commit tomado em AGORA, e o instante anterior a ele. */
const COBRE = new Date(Date.parse(AGORA) + PRAZO_DO_LEASE_DO_COMMIT_MS).toISOString();
const CURTA = new Date(Date.parse(AGORA) + PRAZO_DO_LEASE_DO_COMMIT_MS - 1).toISOString();
const ARQUIVO = 'docs/rm103-fixture.md';

interface Fixture {
  raiz: string;
  carregado: ManifestoCarregado;
  wt: string;
  id: string;
  head: string;
  pedido: PedidoCommitMcp;
  git(args: string[]): string;
  lease(nome: string, thread: string, expiraEm: string): Lease;
}

function comFixture(fn: (f: Fixture) => void): void {
  const p = projetoTemporario('rm103-leases-commit');
  try {
    const thread = novaThread(p.carregado, { nome: 'leases do commit', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, thread);
    const wt = thread.worktree!;
    const git = (args: string[]): string => {
      const r = exec('/usr/bin/git', args, wt);
      assert.equal(r.ok, true, r.stderr);
      return r.stdout;
    };
    fs.mkdirSync(path.join(wt, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(wt, ARQUIVO), 'conteudo RM-103\n');
    adicionarClaim(p.dir, thread.id, { arquivo: ARQUIVO, alegacao: 'fixture RM-103', fase: 'GO', verificar: ['true'] });
    const head = git(['rev-parse', 'HEAD']).trim();
    const lease = (nome: string, dona: string, expiraEm: string): Lease => {
      const adquirido = adquirirRegiao(p.dir, nome, { thread: dona, motivo: 'reserva anterior', agora:new Date(AGORA) });
      assert.equal(adquirido.ok, true, adquirido.detalhe);
      const atual = lerLease(p.dir, nome)!;
      regravarLease(p.dir, { ...atual, expiraEm });
      return lerLease(p.dir, nome)!;
    };
    fn({ raiz: p.dir, carregado: p.carregado, wt, id: thread.id, head, git, lease,
      pedido: { threadId: thread.id, expectedHead: head, paths: [ARQUIVO], mensagem: 'fixture RM-103' } });
  } finally {
    p.limpar();
  }
}

function leaseDe(thread: string, expiraEm: string): Lease {
  return { nome: `path:${ARQUIVO}`, thread, motivo: 'reserva anterior', pid: 1, adquiridoEm: ANTES, expiraEm };
}

interface OutraThread { id: string; wt: string; head: string; pedido: PedidoCommitMcp }

/** Outra thread aberta, com worktree própria e o mesmo caminho pronto para commit. */
function outraThreadQueCommita(f: Fixture): OutraThread {
  const thread = novaThread(f.carregado, { nome: 'outra thread que commita', modo: 'auto', criarWorktree: true }).thread;
  gravarThread(f.raiz, thread);
  const wt = thread.worktree!;
  fs.mkdirSync(path.join(wt, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(wt, ARQUIVO), 'conteudo da outra thread\n');
  adicionarClaim(f.raiz, thread.id, { arquivo: ARQUIVO, alegacao: 'fixture RM-103', fase: 'GO', verificar: ['true'] });
  const head = exec('/usr/bin/git', ['rev-parse', 'HEAD'], wt).stdout.trim();
  return { id: thread.id, wt, head,
    pedido: { threadId: thread.id, expectedHead: head, paths: [ARQUIVO], mensagem: 'fixture RM-103 da outra thread' } };
}

function headDe(wt: string): string {
  return exec('/usr/bin/git', ['rev-parse', 'HEAD'], wt).stdout.trim();
}

/**
 * B1 do CHECK: intercala o commit da outra thread dentro do commit da dona, sem relógio real nem espera.
 * A segunda conferência de claims da dona roda depois do laço de leases e antes do `git add`, o trecho em
 * que a escrita precisa estar coberta; a outra thread commita ali com o próprio instante de referência.
 */
function commitsIntercalados(t: TestContext, f: Fixture, outra: OutraThread, instanteDaOutra: string):
  { dona: ResultadoCommitMcp; outra: ResultadoCommitMcp | null } {
  const original = claimsDoNucleo.lerClaims;
  let conferenciasDaDona = 0;
  let daOutra: ResultadoCommitMcp | null = null;
  t.mock.method(claimsDoNucleo, 'lerClaims', (raiz: string, threadId: string) => {
    if (threadId === f.id && ++conferenciasDaDona === 2) {
      daOutra = executarCommitMcpNoProcesso(f.raiz, outra.pedido, undefined, new Date(instanteDaOutra));
    }
    return original(raiz, threadId);
  });
  const dona = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  return { dona, outra: daOutra };
}

test('lease path vale até o instante anterior ao prazo e vence no próprio prazo', () => {
  const lease = leaseDe('ork-outra', AGORA);
  assert.equal(situacaoDoLeaseNoCommit(lease, lease.nome, 'ork-atual', new Date(ANTES)), 'ocupado');
  assert.equal(situacaoDoLeaseNoCommit(lease, lease.nome, 'ork-atual', new Date(AGORA)), 'vencido');
});

test('posse própria só substitui o lease temporário quando cobre o prazo do commit', () => {
  const referencia = new Date(AGORA);
  assert.equal(situacaoDoLeaseNoCommit(leaseDe('ork-atual', COBRE), `path:${ARQUIVO}`, 'ork-atual', referencia), 'proprio');
  assert.equal(situacaoDoLeaseNoCommit(leaseDe('ork-atual', CURTA), `path:${ARQUIVO}`, 'ork-atual', referencia), 'proprio-curto');
  assert.equal(situacaoDoLeaseNoCommit(leaseDe('ork-outra', CURTA), `path:${ARQUIVO}`, 'ork-atual', referencia), 'ocupado');
});

test('lease path vencido não barra a aquisição temporária do commit', () => comFixture((f) => {
  const outra = novaThread(f.carregado, { nome: 'outra thread', modo: 'auto' }).thread;
  gravarThread(f.raiz, outra);
  f.lease(`path:${ARQUIVO}`, outra.id, ANTES);
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(lerLease(f.raiz, `path:${ARQUIVO}`), null);
}));

test('lease path ativo da própria thread que cobre o prazo permite o commit e permanece com a dona', () => comFixture((f) => {
  const antes = f.lease(`path:${ARQUIVO}`, f.id, COBRE);
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, true, r.erro ?? '');
  assert.deepEqual(lerLease(f.raiz, `path:${ARQUIVO}`), antes);
}));

test('lease path ativo de outra thread recusa o commit com causa tipada', () => comFixture((f) => {
  const outra = novaThread(f.carregado, { nome: 'outra thread', modo: 'auto' }).thread;
  gravarThread(f.raiz, outra);
  const antes = f.lease(`path:${ARQUIVO}`, outra.id, DEPOIS);
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, false);
  assert.equal(r.erro, 'mcp.git.lease.busy');
  assert.deepEqual(lerLease(f.raiz, `path:${ARQUIVO}`), antes);
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.head);
}));

test('corrida: sem posse prévia, o lease temporário da dona recusa a outra thread dentro do commit', (t) => comFixture((f) => {
  const outra = outraThreadQueCommita(f);
  const r = commitsIntercalados(t, f, outra, CURTA);
  assert.equal(r.dona.ok, true, r.dona.erro ?? '');
  assert.equal(r.outra?.erro, 'mcp.git.lease.busy');
  assert.equal(headDe(outra.wt), outra.head);
  assert.equal(lerLease(f.raiz, `path:${ARQUIVO}`), null);
}));

test('corrida: posse própria que cobre o prazo do commit recusa a outra thread e fica com a dona', (t) => comFixture((f) => {
  const outra = outraThreadQueCommita(f);
  const posse = f.lease(`path:${ARQUIVO}`, f.id, COBRE);
  const r = commitsIntercalados(t, f, outra, CURTA);
  assert.equal(r.dona.ok, true, r.dona.erro ?? '');
  assert.equal(r.outra?.erro, 'mcp.git.lease.busy');
  assert.equal(headDe(outra.wt), outra.head);
  assert.deepEqual(lerLease(f.raiz, `path:${ARQUIVO}`), posse);
}));

test('corrida: posse própria que vence antes do prazo do commit recusa a dona e a outra thread não commita junto', (t) => comFixture((f) => {
  const outra = outraThreadQueCommita(f);
  const posse = f.lease(`path:${ARQUIVO}`, f.id, CURTA);
  const r = commitsIntercalados(t, f, outra, COBRE);
  assert.equal(r.outra, null, 'a outra thread não commita o mesmo caminho dentro do commit da dona');
  assert.equal(r.dona.ok, false);
  assert.match(String(r.dona.erro),
    /^mcp\.git\.lease\.busy: o lease path:docs\/rm103-fixture\.md desta thread vence antes do prazo do commit/);
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.head);
  assert.deepEqual(lerLease(f.raiz, `path:${ARQUIVO}`), posse);
  // Fora do commit da dona e depois do prazo da posse, a outra thread retoma o vencido e commita sozinha.
  const depois = executarCommitMcpNoProcesso(f.raiz, outra.pedido, undefined, new Date(COBRE));
  assert.equal(depois.ok, true, depois.erro ?? '');
}));

test('guarda: posse exata própria com glob ativo de outra thread recusa o commit e preserva os dois leases', () => comFixture((f) => {
  const outra = novaThread(f.carregado, { nome: 'outra thread', modo: 'auto' }).thread;
  gravarThread(f.raiz, outra);
  const posse = f.lease(`path:${ARQUIVO}`, f.id, COBRE);
  const glob: Lease = { nome: 'path:docs/**', thread: outra.id, motivo: 'reserva da outra thread', pid: 1,
    adquiridoEm: ANTES, expiraEm: COBRE };
  regravarLease(f.raiz, glob);
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, false);
  assert.equal(r.erro, 'mcp.git.lease.busy');
  assert.deepEqual(lerLease(f.raiz, `path:${ARQUIVO}`), posse);
  assert.deepEqual(lerLease(f.raiz, 'path:docs/**'), glob);
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.head);
}));

test('fonte temporal: adquirir julga a validade pelo instante injetado, não pelo relógio real', () => {
  const p = projetoTemporario('rm103-fonte-temporal');
  try {
    // Vencido para o relógio real, ainda ativo no instante injetado: só a fonte explícita recusa.
    const alheio = leaseDe('ork-outra', DEPOIS);
    regravarLease(p.dir, alheio);
    const r = adquirir(p.dir, alheio.nome, { thread: 'ork-atual', motivo: 'fonte temporal', agora: new Date(AGORA) });
    assert.equal(r.ok, false);
    assert.deepEqual(r.ocupadoPor, alheio);
    assert.deepEqual(lerLease(p.dir, alheio.nome), alheio);
  } finally {
    p.limpar();
  }
});

test('fonte temporal: adquirirRegiao julga a colisão de glob pelo instante injetado', () => {
  const p = projetoTemporario('rm103-fonte-temporal');
  try {
    const glob: Lease = { ...leaseDe('ork-outra', DEPOIS), nome: 'path:docs/**' };
    regravarLease(p.dir, glob);
    const r = adquirirRegiao(p.dir, `path:${ARQUIVO}`, { thread: 'ork-atual', motivo: 'fonte temporal', agora: new Date(AGORA) });
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'lease.busy');
    assert.deepEqual(r.colidiuCom, glob);
    assert.equal(lerLease(p.dir, `path:${ARQUIVO}`), null);
  } finally {
    p.limpar();
  }
});

test('corrompido: arquivo path corrompido sem escrita recente é retomado pelo commit, e o recente recusa', () => comFixture((f) => {
  const caminho = caminhoLease(f.raiz, `path:${ARQUIVO}`);
  fs.mkdirSync(path.dirname(caminho), { recursive: true });
  fs.writeFileSync(caminho, '{corrompido');
  // Escrito há um instante: o criador pode estar entre a criação exclusiva e a escrita do JSON.
  fs.utimesSync(caminho, new Date(ANTES), new Date(ANTES));
  const recente = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(recente.erro, 'mcp.git.lease.busy');
  assert.equal(fs.readFileSync(caminho, 'utf8'), '{corrompido');
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.head);
  // Antigo para o instante do commit: o arquivo não prova posse e sai pela retomada normal, como no ork lease acquire.
  fs.utimesSync(caminho, new Date(ANTIGO), new Date(ANTIGO));
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(fs.existsSync(caminho), false);
}));

test('bundle de CI usa a mesma compatibilidade com lease path da própria thread', () => comFixture((f) => {
  fs.unlinkSync(path.join(f.wt, ARQUIVO));
  const rodada = registrar(dirThread(f.raiz, f.id), f.id, TIPOS_DE_EVENTO.verificacao, {
    commit: f.head,
    recibo: chaveDoReciboDeProva(f.raiz, f.id, f.head),
    claims: lerClaims(f.raiz, f.id).filter((c) => c.estado !== 'retirada').map((c) => ({
      id: c.id, verificarSha256: impressaoDosComandos(c.verificar), verificado: true, motivo: null,
    })),
    veredito: 'verdade sustentada',
    parcial: false,
    check: { modo: 'agile', origem: 'manifesto' },
  });
  const bundleAbsoluto = prepararBundleCi(f.carregado, f.id);
  const bundle = path.relative(f.wt, bundleAbsoluto).replaceAll(path.sep, '/');
  const antes = f.lease(`path:${bundle}`, f.id, COBRE);
  const r = executarCommitMcpNoProcesso(f.raiz, {
    threadId: f.id, expectedHead: f.head, paths: [bundle], mensagem: 'fixture bundle RM-103',
  }, undefined, new Date(AGORA));
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(r.artefatosDerivados?.[0]?.verifyRun, rodada.eventId);
  assert.deepEqual(lerLease(f.raiz, `path:${bundle}`), antes);
  assert.ok(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'mcp_git_committed' && e.commit === r.commit));
}));

test('orientação do PLAN deixa o lease path para o ork_git_commit', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const texto = fs.readFileSync(path.join(raiz, 'adapters/claude-code/commands/plan.md'), 'utf8');
  assert.doesNotMatch(texto, /ork lease acquire\b[^\n]*path:/);
  assert.match(texto, /O PLAN nao adquire o lease `path:`/);
  assert.match(texto, /O `ork_git_commit` toma esse lease/);
});

test('índice das skills roteia o PLAN como a skill, sem ork lease acquire', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const indice = fs.readFileSync(path.join(raiz, 'skills/README.md'), 'utf8');
  const linha = indice.split('\n').find((l) => l.includes('(phases/plan-specification/SKILL.md)'));
  assert.ok(linha, 'a linha da plan-specification no índice das skills');
  assert.doesNotMatch(linha, /ork lease acquire/);
  assert.match(linha, /`ork phase run <t> PLAN`/);
});
