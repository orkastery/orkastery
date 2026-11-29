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
import { ambienteDoWorkerCi, executarPreparoMcpNoProcesso, lerResultadoDoWorkerCi, mapearFalhaDoPreparo } from '../src/mcp-ci';
import { CONSULTAS_MCP, MUTACOES_WORKTREE } from '../src/adapters/claude-bg';
import { politicasFilhoCodex, TOOLS_FILHO_CODEX } from '../src/mcp-install';
import { PROMPTS_EN, PROMPTS_PT_BR } from '../src/locale-prompts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { criarServidorMcp } from '../src/mcp-server';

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
  adicionarClaim(f.raiz, f.id, { arquivo: 'README.md', alegacao: 'claim com aviso de lint', fase: 'GO',
    verificar: ['node -e "console.log(\'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\')"'] });
  assert.throws(() => prepararBundleDaThread(f.carregado, f.id, { mcp: { expectedHead: f.head } }),
    /ci\.rodada\.ausente/);
  assert.equal(fs.existsSync(path.join(f.wt, '.ork-ci')), false);
  assert.equal(lerLedger(dirThread(f.raiz, f.id)).some((e) => e.tipo === 'claim_lint' || e.tipo === 'ci_bundle_prepared'), false);
  f.rodada();
  assert.throws(() => prepararBundleDaThread(f.carregado, f.id, { mcp: { expectedHead: 'a'.repeat(40) } }),
    /ci\.bundle\.head-divergente/);
  assert.equal(fs.existsSync(path.join(f.wt, '.ork-ci')), false);
}));

test('P6: equivalencia usa os mesmos bytes e acrescenta origem e vinculo ao recibo', async () => comFixture(async (f) => {
  const server = criarServidorMcp({ projeto: f.raiz, host: 'codex', threadId: f.id });
  const client = new Client({ name: 'rm101-registro', version: '1' }, { capabilities: {} });
  const [cliente, servidor] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(servidor); await client.connect(cliente);
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'ork_ci_prepare'));
  } finally { await client.close(); await server.close(); }
  f.rodada();
  const arquivoCli = prepararBundleCi(f.carregado, f.id);
  const bytesCli = fs.readFileSync(arquivoCli);
  const r = executarPreparoMcpNoProcesso(f.raiz, { threadId: f.id, expectedHead: f.head });
  assert.equal(r.ok, true, r.ok ? '' : r.erro);
  if (!r.ok) return;
  assert.equal(r.contrato, 'ork.ci-prepare-mcp/v1');
  assert.deepEqual(fs.readFileSync(path.join(f.wt, r.arquivo)), bytesCli);
  const evento = lerLedger(dirThread(f.raiz, f.id)).filter((e) => e.tipo === 'ci_bundle_prepared').at(-1)!;
  assert.equal(evento.origem, 'mcp.ci');
  assert.equal(evento.sha256, r.sha256);
}));

test('P6: recusa valida pedido e saída do worker sem forma completa', async () => comFixture(async (f) => {
  const pedido = executarPreparoMcpNoProcesso(f.raiz, { threadId: f.id, expectedHead: 'curto' } as never);
  assert.deepEqual(pedido, { contrato: 'ork.ci-prepare-mcp/v1', ok: false, erro: 'mcp.ci.request.invalid' });
  const worker = lerResultadoDoWorkerCi('{"ok":true}');
  assert.deepEqual(worker, { contrato: 'ork.ci-prepare-mcp/v1', ok: false, erro: 'mcp.ci.worker.incomplete' });
}));

test('P6: worker limpa ambiente Git e preserva as fontes da lista privada', () => {
  const env = ambienteDoWorkerCi({ HOME: '/tmp/casa-rm101', GIT_DIR: '/tmp/git-hostil',
    ORK_TERMOS_PRIVADOS: '/tmp/termos-rm101', ORK_USUARIO_DIR: '/tmp/usuario-rm101',
    ORKASTERY_HOME: '/tmp/estado-rm101' });
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.ORK_TERMOS_PRIVADOS, '/tmp/termos-rm101');
  assert.equal(env.ORK_USUARIO_DIR, '/tmp/usuario-rm101');
  assert.equal(env.ORKASTERY_HOME, '/tmp/estado-rm101');
});

test('P6: recusa mapeia lint e dado privado para os códigos públicos', () => {
  assert.equal(mapearFalhaDoPreparo(Error('claims.lint: recusa')).erro, 'mcp.ci.lint.refused');
  assert.equal(mapearFalhaDoPreparo(Error('privado.achado: termo 1')).erro, 'mcp.ci.privado.achado');
  assert.equal(mapearFalhaDoPreparo(Error('mcp.git.session.invalid')).erro, 'mcp.ci.session.invalid');
});

test('P6: perfil worktree concede o preparo, sem ampliar o perfil interactive', () => {
  assert.ok(MUTACOES_WORKTREE.includes('mcp__orkastery__ork_ci_prepare'));
  assert.equal(CONSULTAS_MCP.includes('mcp__orkastery__ork_ci_prepare' as never), false);
  assert.ok(TOOLS_FILHO_CODEX.includes('ork_ci_prepare'));
  assert.equal((politicasFilhoCodex({}).tools.ork_ci_prepare as { approval_mode: string }).approval_mode, 'approve');
});

test('P6: fecho do GO prioriza a ferramenta e preserva a alternativa do CLI', () => {
  for (const texto of [PROMPTS_PT_BR.fechoDoGo('ork-rm101'), PROMPTS_EN.fechoDoGo('ork-rm101')]) {
    assert.match(texto, /`ork_ci_prepare`.*`source\.head`.*`ork_git_status`/s);
    assert.match(texto, /`ork ci prepare ork-rm101`/);
    assert.match(texto, /`ci\(ork-rm101\): bundle \.\.\.`/);
  }
});
