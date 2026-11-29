/** RM-101: preparo seguro do bundle e modo MCP. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { adicionarClaim, lerClaims } from '../src/claims';
import { prepararBundleCi, prepararBundleDaThread } from '../src/ci';
import { chaveDoReciboDeProva, impressaoDosComandos } from '../src/recibo-prova';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { exec } from '../src/util';
import type { ManifestoCarregado } from '../src/manifest';

isolarConfiguracaoGlobalDoGit('rm101-ci-prepare-mcp');

interface Fixture {
  raiz: string;
  carregado: ManifestoCarregado;
  wt: string;
  id: string;
  head: string;
  nome: string;
  rodada: () => void;
}

async function comFixture(fn: (f: Fixture) => Promise<void>): Promise<void> {
  const p = projetoTemporario('rm101-ci-prepare-mcp');
  try {
    const thread = novaThread(p.carregado, { nome: 'ci prepare MCP', modo: 'auto', criarWorktree: true }).thread;
    gravarThread(p.dir, thread);
    const wt = thread.worktree!;
    const head = exec('/usr/bin/git', ['rev-parse', 'HEAD'], wt).stdout.trim();
    adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'claim da fixture', fase: 'GO', verificar: ['true'] });
    const rodada = () => {
      const claims = lerClaims(p.dir, thread.id).filter((c) => c.estado !== 'retirada');
      registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
        commit: head, recibo: chaveDoReciboDeProva(p.dir, thread.id, head), veredito: 'verdade sustentada', parcial: false,
        check: { modo: 'agile', origem: 'manifesto' }, claims: claims.map((c) => ({ id: c.id,
          verificarSha256: impressaoDosComandos(c.verificar), verificado: true, motivo: null })),
      });
    };
    await fn({ raiz: p.dir, carregado: p.carregado, wt, id: thread.id, head, nome: `${thread.id}.json`, rodada });
  } finally { p.limpar(); }
}

test('P6: escrita recusa pasta do bundle como link sem gravar fora', async () => comFixture(async (f) => {
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm101-fora-'));
  try {
    fs.symlinkSync(fora, path.join(f.wt, '.ork-ci'));
    assert.throws(() => prepararBundleCi(f.carregado, f.id), /ci\.bundle\.caminho-inseguro/);
    assert.equal(fs.existsSync(path.join(fora, f.nome)), false);
  } finally { fs.rmSync(fora, { recursive: true, force: true }); }
}));

test('P6: escrita recusa bundle anterior como link ou com mais de um vinculo', async () => comFixture(async (f) => {
  const dir = path.join(f.wt, '.ork-ci');
  fs.mkdirSync(dir);
  const bundle = path.join(dir, f.nome);
  const alvo = path.join(f.wt, 'alvo-bundle.json');
  fs.writeFileSync(alvo, 'intacto\n');
  fs.symlinkSync(alvo, bundle);
  assert.throws(() => prepararBundleCi(f.carregado, f.id), /ci\.bundle\.caminho-inseguro/);
  assert.equal(fs.readFileSync(alvo, 'utf8'), 'intacto\n');
  fs.unlinkSync(bundle);
  fs.writeFileSync(bundle, 'anterior\n');
  fs.linkSync(bundle, path.join(dir, 'segundo-vinculo.json'));
  assert.throws(() => prepararBundleCi(f.carregado, f.id), /ci\.bundle\.caminho-inseguro/);
  assert.equal(fs.readFileSync(bundle, 'utf8'), 'anterior\n');
}));

test('P6: escrita por descritor recusa troca concorrente da pasta sem fuga', async () => comFixture(async (f) => {
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm101-corrida-'));
  try {
    assert.throws(() => prepararBundleDaThread(f.carregado, f.id, { antesDoRename: () => {
      fs.renameSync(path.join(f.wt, '.ork-ci'), path.join(f.wt, '.ork-ci-segura'));
      fs.symlinkSync(fora, path.join(f.wt, '.ork-ci'));
    } }), /ci\.bundle\.caminho-inseguro/);
    assert.equal(fs.existsSync(path.join(fora, f.nome)), false);
    assert.equal(fs.existsSync(path.join(f.wt, '.ork-ci-segura', f.nome)), false);
  } finally { fs.rmSync(fora, { recursive: true, force: true }); }
}));

test('P6: recusa no modo MCP acontece antes de arquivo e evento', async () => comFixture(async (f) => {
  assert.throws(() => prepararBundleDaThread(f.carregado, f.id, { mcp: { expectedHead: f.head } }),
    /ci\.rodada\.ausente/);
  assert.equal(fs.existsSync(path.join(f.wt, '.ork-ci')), false);
  assert.equal(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'claim_lint' || e.tipo === 'ci_bundle_prepared'), false);
  f.rodada();
  assert.throws(() => prepararBundleDaThread(f.carregado, f.id, { mcp: { expectedHead: 'a'.repeat(40) } }),
    /ci\.bundle\.head-divergente/);
  assert.equal(fs.existsSync(path.join(f.wt, '.ork-ci')), false);
}));
