/** RM-101: pendencias de 27/11 no preparo e no commit do bundle. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { adicionarClaim, anexarComando, lerClaims, retirarClaimTipada } from '../src/claims';
import { prepararBundleCi } from '../src/ci';
import { commitMcp, lerResultadoDoWorkerCommit, type PedidoCommitMcp } from '../src/mcp-git';
import { chaveDoReciboDeProva, claimsSha256DasAtivas, impressaoDosComandos } from '../src/recibo-prova';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar, TIPOS_DE_EVENTO, type MetadadosDoNovoEvento } from '../src/ledger';
import { exec } from '../src/util';
import type { ManifestoCarregado } from '../src/manifest';
import type { EventoLedger } from '../src/types';

isolarConfiguracaoGlobalDoGit('rm101-pendencias');

interface Fixture {
  raiz: string;
  carregado: ManifestoCarregado;
  wt: string;
  id: string;
  head: string;
  bundle: string;
  pedido: PedidoCommitMcp;
  claim: (alegacao: string, comandos?: string[]) => ReturnType<typeof adicionarClaim>;
  verify: (executadas?: string[]) => EventoLedger & MetadadosDoNovoEvento;
  preparar: () => string;
  prepararComoAntes: () => string;
  git: (args: string[]) => string;
}

async function comFixture(fn: (f: Fixture) => Promise<void>): Promise<void> {
  const p = projetoTemporario('rm101-pendencias');
  try {
    const thread = novaThread(p.carregado, { nome: 'pendencias RM-101', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, thread);
    const wt = thread.worktree!;
    const git = (args: string[]) => {
      const r = exec('/usr/bin/git', args, wt);
      assert.equal(r.ok, true, r.stderr);
      return r.stdout;
    };
    const head = git(['rev-parse', 'HEAD']).trim();
    const bundle = `.ork-ci/${thread.id}.json`;
    const claim = (alegacao: string, comandos = ['node -e "process.exit(0)"']) =>
      adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao, fase: 'GO', verificar: comandos });
    const verify = (executadas?: string[]) => {
      const claims = lerClaims(p.dir, thread.id).filter((c) => c.estado !== 'retirada');
      return registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
        commit: head,
        recibo: chaveDoReciboDeProva(p.dir, thread.id, head),
        veredito: 'verdade sustentada',
        parcial: false,
        check: { modo: 'agile', origem: 'manifesto' },
        claims: claims.filter((c) => !executadas || executadas.includes(c.id)).map((c) => ({
          id: c.id, verificarSha256: impressaoDosComandos(c.verificar), verificado: true, motivo: null,
        })),
      }) as EventoLedger & MetadadosDoNovoEvento;
    };
    const prepararComoAntes = () => {
      const rodada = lerLedger(dirThread(p.dir, thread.id)).filter((e) => e.tipo === TIPOS_DE_EVENTO.verificacao).at(-1)!;
      const claimsSha256 = (rodada.recibo as { claimsSha256: string }).claimsSha256;
      const derivacao = { contrato: 'ork.ci-bundle-derivacao/v1', thread: thread.id, head: rodada.commit,
        verifyRun: rodada.eventId, claimsSha256 };
      const texto = JSON.stringify({ schema: 'ork.ci-bundle/v1', thread: thread.id, branch: thread.base.branch,
        base: 'main', claims: lerClaims(p.dir, thread.id), commands: [], derivacao }, null, 2) + '\n';
      const arquivo = path.join(wt, bundle);
      fs.mkdirSync(path.dirname(arquivo), { recursive: true });
      fs.writeFileSync(arquivo, texto);
      registrar(dirThread(p.dir, thread.id), thread.id, 'ci_bundle_prepared', { arquivo: bundle, ...derivacao,
        sha256: createHash('sha256').update(texto).digest('hex') });
      return arquivo;
    };
    await fn({ raiz: p.dir, carregado: p.carregado, wt, id: thread.id, head, bundle,
      pedido: { threadId: thread.id, expectedHead: head, paths: [bundle], mensagem: 'ci: bundle RM-101' },
      claim, verify, preparar: () => prepararBundleCi(p.carregado, thread.id), prepararComoAntes, git });
  } finally {
    p.limpar();
  }
}

function semEfeito(f: Fixture): void {
  assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.head);
  assert.equal(f.git(['diff', '--cached', '--name-only']).trim(), '');
}

test('P1: retirada tipada depois do verify invalida o bundle ate nova rodada verde', async () => comFixture(async (f) => {
  const antiga = f.claim('regra anterior');
  const substituta = f.claim('regra substituta');
  f.verify();
  f.preparar();
  const retirada = retirarClaimTipada(f.raiz, f.id, antiga.id, {
    motivoTipo: 'substituicao', substituidaPor: substituta.id, motivo: 'regra substituida',
    autor: { tipo: 'sessao', id: 'dispatch-rm101' },
  });
  assert.equal(retirada.estado, 'retirada');
  const recusado = await commitMcp(f.raiz, f.pedido);
  assert.equal(recusado.erro, 'mcp.git.bundle.claims.stale');
  semEfeito(f);

  f.verify();
  f.preparar();
  const aceito = await commitMcp(f.raiz, f.pedido);
  assert.equal(aceito.ok, true, aceito.erro ?? '');
}));

test('P2: recibo, lista executada e comandos atuais precisam cobrir as claims ativas', async () => comFixture(async (f) => {
  const primeira = f.claim('claim com mais de um comando', ['true', 'node -e "process.exit(0)"']);
  const rodada = f.verify();
  const esperado = claimsSha256DasAtivas(lerClaims(f.raiz, f.id));
  assert.equal((rodada.recibo as { claimsSha256: string }).claimsSha256, esperado);
  f.preparar();
  anexarComando(f.raiz, f.id, primeira.id, 'node -e "process.exit(0)"');
  const comandoMudou = await commitMcp(f.raiz, f.pedido);
  assert.equal(comandoMudou.erro, 'mcp.git.bundle.claims.stale');
  semEfeito(f);
}));

test('P2: claim ativa ausente da lista executada invalida o bundle', async () => comFixture(async (f) => {
  const primeira = f.claim('claim executada');
  const segunda = f.claim('claim fora da lista executada');
  f.verify([primeira.id]);
  f.prepararComoAntes();
  const r = await commitMcp(f.raiz, f.pedido);
  assert.equal(r.erro, 'mcp.git.bundle.claims.stale');
  assert.ok(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'ci_bundle_prepared'));
  assert.notEqual(primeira.id, segunda.id);
  semEfeito(f);
}));

test('P1: preparo sem rodada grava bundle sem derivacao nem recibo de preparo', async () => comFixture(async (f) => {
  f.claim('claim sem rodada');
  const arquivo = f.preparar();
  const bundle = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  assert.equal(bundle.derivacao, undefined);
  assert.equal(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'ci_bundle_prepared'), false);
}));

test('P2: preparo nao deriva quando a lista executada nao cobre as claims ativas', async () => comFixture(async (f) => {
  const primeira = f.claim('claim executada');
  f.claim('claim nao executada');
  f.verify([primeira.id]);
  const arquivo = f.preparar();
  const bundle = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  assert.equal(bundle.derivacao, undefined);
  assert.equal(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'ci_bundle_prepared'), false);
}));

test('P1: rodada de outro HEAD continua recusada antes da derivacao', async () => comFixture(async (f) => {
  f.claim('claim da rodada');
  const rodada = registrar(dirThread(f.raiz, f.id), f.id, TIPOS_DE_EVENTO.verificacao, {
    commit: 'a'.repeat(40), recibo: chaveDoReciboDeProva(f.raiz, f.id, 'a'.repeat(40)),
    veredito: 'verdade sustentada', parcial: false, check: { modo: 'agile', origem: 'manifesto' },
    claims: lerClaims(f.raiz, f.id).map((c) => ({ id: c.id,
      verificarSha256: impressaoDosComandos(c.verificar), verificado: true, motivo: null })),
  });
  fs.mkdirSync(path.join(f.wt, '.ork-ci'), { recursive: true });
  fs.writeFileSync(path.join(f.wt, f.bundle), JSON.stringify({ schema: 'ork.ci-bundle/v1', thread: f.id,
    derivacao: { contrato: 'ork.ci-bundle-derivacao/v1', thread: f.id, head: 'a'.repeat(40),
      verifyRun: rodada.eventId, claimsSha256: (rodada.recibo as { claimsSha256: string }).claimsSha256 } }) + '\n');
  const r = await commitMcp(f.raiz, f.pedido);
  assert.equal(r.erro, 'mcp.git.bundle.head.stale');
  semEfeito(f);
}));

test('P3: leitor do worker exige SHA efetivo em toda resposta de sucesso', () => {
  for (const commit of [null, 'a'.repeat(39)]) {
    const r = lerResultadoDoWorkerCommit(JSON.stringify({ ok: true, commit, erro: null, estadoAuditado: true }));
    assert.equal(r.ok, false);
    assert.match(r.erro, /^mcp\.git\.worker\.incomplete/);
  }
  const falha = lerResultadoDoWorkerCommit(JSON.stringify({ ok: false, commit: null,
    erro: 'mcp.git.bundle.changed', estadoAuditado: true }));
  assert.equal(falha.ok, false);
  assert.equal(falha.erro, 'mcp.git.bundle.changed');
});
