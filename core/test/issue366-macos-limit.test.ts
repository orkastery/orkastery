import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { adicionarClaim } from '../src/claims';
import { dirThread, novaThread } from '../src/thread';
import { executarFormaVerify } from '../src/executor-pedido-conducao';
import { lerLedger, registrar } from '../src/ledger';
import { pedidosAbertosDeConducao } from '../src/pedido-conducao';
import * as verifySandbox from '../src/verify-sandbox';
import { dirTemporario, projetoTemporario } from './apoio';

const raiz = path.resolve(__dirname, '..', '..', '..');

test('issue 366: os README declaram o limite macOS e o caminho CLI sem prometer fallback', () => {
  const en = fs.readFileSync(path.join(raiz, 'README.md'), 'utf8');
  const pt = fs.readFileSync(path.join(raiz, 'README.pt-BR.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(raiz, 'CHANGELOG.md'), 'utf8');
  const versao = changelog.slice(changelog.indexOf('## [0.6.27] - 2026-12-21'), changelog.indexOf('## [0.6.26]'));
  for (const [idioma, texto] of [['en', en], ['pt-BR', pt]] as const) {
    assert.match(texto, /#Noctum[^\n]+macOS/, idioma);
    assert.doesNotMatch(texto, /executor confinado[^\n]+`ork_verify`|confined executor[^\n]+`ork_verify`/, idioma);
    assert.match(texto, /`ork_ship`/, idioma);
    assert.match(texto, /`ork claims conferir`/, idioma);
    assert.match(texto, /`ork ship <thread> --para <base>`/, idioma);
    assert.match(texto, /`ork verify <thread>`/, idioma);
    assert.match(texto, /`ork_request_conduction`/, idioma);
    assert.match(texto, /`ork ship publicar <thread>`/, idioma);
  }
  assert.match(en, /Confined operations do not fall back to unconfined execution/);
  assert.match(pt, /Operações confinadas não recorrem a execução sem confinamento/);
  assert.match(versao, /Limites no macOS visíveis \(RM-123\)/);
});

test('issue 366: ork_verify conclui com darwin simulado no servidor MCP e no worker', async () => {
  const projeto = projetoTemporario('issue366-mcp-darwin');
  const apoio = dirTemporario('issue366-preload-darwin');
  try {
    const { thread } = novaThread(projeto.carregado, { nome: 'verify no macOS', modo: 'auto', criarWorktree: true });
    adicionarClaim(projeto.dir, thread.id, { arquivo: 'README.md', alegacao: 'o README existe',
      verificar: ['test -f README.md'], semProvaLocal: true });
    const preload = path.join(apoio, 'darwin.cjs');
    // O supervisor antigo fazia vinte leituras antes de gravar o PID, enquanto o worker fazia uma.
    // A espera por leitura torna essa assimetria determinística no Linux sem mudar o caso macOS: /proc continua ausente.
    fs.writeFileSync(preload, `'use strict';\n` +
      `const fs = require('node:fs');\n` +
      `const original = fs.readFileSync;\n` +
      `fs.readFileSync = (arquivo, ...resto) => {\n` +
      `  if (String(arquivo) === '/proc' || String(arquivo).startsWith('/proc/')) {\n` +
      `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);\n` +
      `    const erro = new Error('proc indisponivel'); erro.code = 'ENOENT'; throw erro;\n` +
      `  }\n` +
      `  return original(arquivo, ...resto);\n` +
      `};\n` +
      `Object.defineProperty(process, 'platform', { value: 'darwin' });\n`);
    const harness = path.join(apoio, 'mcp-harness.cjs');
    const recibo = path.join(apoio, 'resultado.json');
    const servidor = path.resolve(__dirname, '../src/mcp-server.js');
    const cliente = require.resolve('@modelcontextprotocol/sdk/client/index.js');
    const transporte = require.resolve('@modelcontextprotocol/sdk/inMemory.js');
    fs.writeFileSync(harness, `'use strict';\n` +
      `const { Client } = require(${JSON.stringify(cliente)});\n` +
      `const { InMemoryTransport } = require(${JSON.stringify(transporte)});\n` +
      `const { criarServidorMcp } = require(${JSON.stringify(servidor)});\n` +
      `const dados = (r) => JSON.parse((r.content || []).filter((x) => x.type === 'text').map((x) => x.text).join(''));\n` +
      `async function main() {\n` +
      `  const server = criarServidorMcp({ projeto: process.argv[2], host: 'codex' });\n` +
      `  const client = new Client({ name: 'issue366-darwin', version: '1' });\n` +
      `  const [ct, st] = InMemoryTransport.createLinkedPair();\n` +
      `  try {\n` +
      `    await server.connect(st); await client.connect(ct);\n` +
      `    const inicio = dados(await client.callTool({ name: 'ork_verify', arguments: { threadId: process.argv[3] } }));\n` +
      `    const prazo = Date.now() + 30000; let estado = inicio;\n` +
      `    while (estado.estado !== 'concluido' && estado.estado !== 'falhou') {\n` +
      `      if (Date.now() >= prazo) throw Error('prazo da sonda hermética');\n` +
      `      await new Promise((resolve) => setTimeout(resolve, 50));\n` +
      `      estado = dados(await client.callTool({ name: 'ork_verify_status', arguments: { threadId: process.argv[3], rodadaId: inicio.rodadaId } }));\n` +
      `    }\n` +
      `    if (estado.estado !== 'concluido') throw Error('ork_verify não concluiu: ' + estado.estado + '/' + (estado.falha?.motivo || 'sem motivo'));\n` +
      `    require('node:fs').writeFileSync(process.argv[4], JSON.stringify({ estado: estado.estado, plataforma: process.platform }));\n` +
      `  } finally { await client.close(); await server.close(); }\n` +
      `}\nmain().catch((e) => { require('node:fs').writeFileSync(process.argv[4], JSON.stringify({ erro: e.stack || e.message })); process.exitCode = 1; });\n`);
    const ambiente = { PATH: process.env.PATH ?? '', HOME: apoio, NO_COLOR: '1', NODE_OPTIONS: `--require=${preload}` };
    const codigo = await new Promise<number | null>((resolve, reject) => {
      const filho = spawn(process.execPath, [harness, projeto.dir, thread.id, recibo], {
        cwd: projeto.dir, env: ambiente, stdio: 'ignore',
      });
      const prazo = setTimeout(() => { filho.kill('SIGTERM'); reject(Error('prazo da sonda hermética')); }, 40_000);
      filho.once('error', (erro) => { clearTimeout(prazo); reject(erro); });
      filho.once('exit', (code) => { clearTimeout(prazo); resolve(code); });
    });
    const resultado = JSON.parse(fs.readFileSync(recibo, 'utf8')) as { estado?: string; plataforma?: string; erro?: string };
    assert.equal(codigo, 0, resultado.erro);
    assert.deepEqual(resultado, { estado: 'concluido', plataforma: 'darwin' });
  } finally {
    projeto.limpar();
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('issue 366: a prova instalada valida o erro real de claims conferir com darwin simulado', async () => {
  const projeto = projetoTemporario('issue366-claims-darwin');
  const apoio = dirTemporario('issue366-claims-preload');
  try {
    const { thread } = novaThread(projeto.carregado, { nome: 'claims no macOS', modo: 'auto', criarWorktree: true });
    adicionarClaim(projeto.dir, thread.id, { arquivo: 'README.md', alegacao: 'o README existe',
      verificar: ['test -f README.md'], semProvaLocal: true });
    const preload = path.join(apoio, 'darwin.cjs');
    fs.writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'darwin' });\n");
    const entrada = path.resolve(__dirname, '../src/index.js');
    const harness = path.join(apoio, 'claims-harness.cjs');
    const recibo = path.join(apoio, 'resultado.json');
    fs.writeFileSync(harness, `'use strict';\n` +
      `const fs = require('node:fs');\n` +
      `const { main } = require(${JSON.stringify(entrada)});\n` +
      `const { provarRecusaClaimsConferir } = require(${JSON.stringify(path.join(raiz, 'core/scripts/provar-macos-instalado.cjs'))});\n` +
      `let stdout = '', stderr = ''; const log = console.log, error = console.error;\n` +
      `console.log = (...args) => { stdout += args.join(' ') + '\\n'; };\n` +
      `console.error = (...args) => { stderr += args.join(' ') + '\\n'; };\n` +
      `let codigo; try { codigo = main(['claims', 'conferir', process.argv[2], '--claims', 'C1', '--json']); }\n` +
      `finally { console.log = log; console.error = error; }\n` +
      `try {\n` +
      `  const prova = provarRecusaClaimsConferir(() => ({ codigo, stdout, stderr }), process.argv[2], process.cwd());\n` +
      `  fs.writeFileSync(process.argv[3], JSON.stringify({ prova, codigo, stdout, stderr, plataforma: process.platform }));\n` +
      `} catch (e) { fs.writeFileSync(process.argv[3], JSON.stringify({ erro: e.stack || e.message, codigo, stdout, stderr })); process.exitCode = 1; }\n`);
    const codigo = await new Promise<number | null>((resolve, reject) => {
      const filho = spawn(process.execPath, [harness, thread.id, recibo], {
        cwd: thread.worktree!, env: { ...process.env, NODE_OPTIONS: `--require=${preload}` }, stdio: 'ignore',
      });
      const prazo = setTimeout(() => { filho.kill('SIGTERM'); reject(Error('prazo da prova de claims conferir')); }, 30_000);
      filho.once('error', (erro) => { clearTimeout(prazo); reject(erro); });
      filho.once('exit', (code) => { clearTimeout(prazo); resolve(code); });
    });
    const resultado = JSON.parse(fs.readFileSync(recibo, 'utf8')) as {
      prova?: string; codigo?: number; stdout?: string; stderr?: string; plataforma?: string; erro?: string;
    };
    assert.equal(codigo, 0, resultado.erro ?? resultado.stderr);
    assert.equal(resultado.prova, 'recusa-tipada');
    assert.equal(resultado.plataforma, 'darwin');
    const dados = JSON.parse(resultado.stdout ?? '') as { erro?: string; motivo?: string };
    assert.match(dados.erro ?? '', /^claims\.conferir\.sandbox-indisponivel:/);
    assert.equal(dados.motivo, undefined);
  } finally {
    projeto.limpar();
    fs.rmSync(apoio, { recursive: true, force: true });
  }
});

test('issue 366: pedido Auto de verify conclui em darwin sem abrir o executor confinado', () => {
  const projeto = projetoTemporario('issue366-pedido-darwin');
  const criarSandbox = mock.method(verifySandbox, 'criarExecutorSandbox', () => {
    throw Error('o pedido de verify nao deve abrir criarExecutorSandbox');
  });
  const plataforma = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    const { thread } = novaThread(projeto.carregado, { nome: 'pedido verify no macOS', modo: 'auto', criarWorktree: true });
    adicionarClaim(projeto.dir, thread.id, { arquivo: 'README.md', alegacao: 'o README existe',
      verificar: ['test -f README.md'], semProvaLocal: true });
    registrar(dirThread(projeto.dir, thread.id), thread.id, 'gate_blocked', {
      fase: 'GO', gate: 'phase.dispatch', motivo: 'conducao.acao-necessaria', detalhe: 'fixture macOS',
      correcao: `ork verify ${thread.id}`, comando: `ork verify ${thread.id}`, origem: 'mcp.request_conduction',
      despacho: 'despacho-issue366', sessionId: 'sessao-issue366',
      pedidoConducao: { contrato: 'ork.pedido-conducao/v1', host: 'codex', estado: 'aberto' },
    });
    const pedido = pedidosAbertosDeConducao(lerLedger(dirThread(projeto.dir, thread.id)), thread.id)[0];
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const efeito = executarFormaVerify(projeto.carregado, pedido);
    const prova = lerLedger(dirThread(projeto.dir, thread.id)).find((evento) =>
      evento.tipo === 'verify_run' && evento.eventId === efeito.provaEventId);
    assert.equal(efeito.ok, true);
    assert.equal(prova?.veredito, 'verdade sustentada');
    assert.equal(criarSandbox.mock.callCount(), 0);
  } finally {
    Object.defineProperty(process, 'platform', plataforma);
    criarSandbox.mock.restore();
    projeto.limpar();
  }
});

test('issue 366: a prova instalada conclui ork_verify, recusa claims conferir e preserva o verify pelo CLI', () => {
  const script = fs.readFileSync(path.join(raiz, 'core/scripts/provar-macos-instalado.cjs'), 'utf8');
  assert.match(script, /\['verify', threadId, '--so-claims'\]/);
  assert.match(script, /name: 'ork_verify'/);
  assert.match(script, /name: 'ork_verify_status'/);
  assert.match(script, /estado\.estado !== 'concluido'/);
  assert.match(script, /\['claims', 'conferir', threadId/);
  assert.match(script, /claims\.conferir\.sandbox-indisponivel/);
  assert.ok(script.indexOf("['verify', threadId, '--so-claims']") < script.indexOf('await provarVerifyMcp'));
});
