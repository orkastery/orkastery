import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { adicionarClaim } from '../src/claims';
import { novaThread } from '../src/thread';
import { dirTemporario, projetoTemporario } from './apoio';

const raiz = path.resolve(__dirname, '..', '..', '..');

test('issue 366: os README declaram o limite macOS e o caminho CLI sem prometer fallback', () => {
  const en = fs.readFileSync(path.join(raiz, 'README.md'), 'utf8');
  const pt = fs.readFileSync(path.join(raiz, 'README.pt-BR.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(raiz, 'CHANGELOG.md'), 'utf8');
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
  assert.match(changelog, /## Não publicado[\s\S]+Limites no macOS visíveis \(RM-123\)/);
});

test('issue 366: ork_verify conclui com darwin simulado no servidor MCP e no worker', async () => {
  const projeto = projetoTemporario('issue366-mcp-darwin');
  const apoio = dirTemporario('issue366-preload-darwin');
  try {
    const { thread } = novaThread(projeto.carregado, { nome: 'verify no macOS', modo: 'auto', criarWorktree: true });
    adicionarClaim(projeto.dir, thread.id, { arquivo: 'README.md', alegacao: 'o README existe',
      verificar: ['test -f README.md'], semProvaLocal: true });
    const preload = path.join(apoio, 'darwin.cjs');
    fs.writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'darwin' });\n");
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
