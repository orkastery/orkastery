/** RM-103: leases de caminho compatíveis com o commit da própria thread. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { adicionarClaim } from '../src/claims';
import { prepararBundleCi } from '../src/ci';
import { executarCommitMcpNoProcesso, situacaoDoLeaseNoCommit, type PedidoCommitMcp } from '../src/mcp-git';
import type { ManifestoCarregado } from '../src/manifest';
import { chaveDoReciboDeProva } from '../src/recibo-prova';
import { adquirirRegiao, lerLease, regravarLease } from '../src/leases';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { exec } from '../src/util';
import type { Lease } from '../src/types';

isolarConfiguracaoGlobalDoGit('rm103-leases-commit');

const AGORA = '2020-01-01T12:00:00.000Z';
const ANTES = '2020-01-01T11:59:59.999Z';
const DEPOIS = '2020-01-01T12:00:00.001Z';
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

test('lease path vale até o instante anterior ao prazo e vence no próprio prazo', () => {
  const lease = leaseDe('ork-outra', AGORA);
  assert.equal(situacaoDoLeaseNoCommit(lease, lease.nome, 'ork-atual', new Date(ANTES)), 'ocupado');
  assert.equal(situacaoDoLeaseNoCommit(lease, lease.nome, 'ork-atual', new Date(AGORA)), 'vencido');
});

test('lease path vencido não barra a aquisição temporária do commit', () => comFixture((f) => {
  const outra = novaThread(f.carregado, { nome: 'outra thread', modo: 'auto' }).thread;
  gravarThread(f.raiz, outra);
  f.lease(`path:${ARQUIVO}`, outra.id, ANTES);
  const r = executarCommitMcpNoProcesso(f.raiz, f.pedido, undefined, new Date(AGORA));
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(lerLease(f.raiz, `path:${ARQUIVO}`), null);
}));

test('lease path ativo da própria thread permite o commit e permanece com a dona', () => comFixture((f) => {
  const antes = f.lease(`path:${ARQUIVO}`, f.id, DEPOIS);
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

test('bundle de CI usa a mesma compatibilidade com lease path da própria thread', () => comFixture((f) => {
  fs.unlinkSync(path.join(f.wt, ARQUIVO));
  const rodada = registrar(dirThread(f.raiz, f.id), f.id, TIPOS_DE_EVENTO.verificacao, {
    commit: f.head,
    recibo: chaveDoReciboDeProva(f.raiz, f.id, f.head),
    veredito: 'verdade sustentada',
    parcial: false,
    check: { modo: 'agile', origem: 'manifesto' },
  });
  const bundleAbsoluto = prepararBundleCi(f.carregado, f.id);
  const bundle = path.relative(f.wt, bundleAbsoluto).replaceAll(path.sep, '/');
  const antes = f.lease(`path:${bundle}`, f.id, DEPOIS);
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
  assert.doesNotMatch(texto, /ork lease acquire\s+["']?path:/);
  assert.match(texto, /O PLAN nao adquire o lease `path:`/);
  assert.match(texto, /O `ork_git_commit` toma esse lease/);
});
