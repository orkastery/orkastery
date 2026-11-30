import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { abrirTemporarioSupervisionado } from '../src/temporarios';
import { dirTemporario } from './apoio';
import { identidadeProcesso } from '../src/adapters/codex-runner';
import { spawn } from 'node:child_process';
import { esperarEventoAssincrono } from './espera-evento';
import { RoundGuard } from '../src/security-scan/guard';
import { checkout } from '../src/security-scan/run';

function fixture(nome: string) {
  const raiz = dirTemporario(`rm105-${nome}`);
  return { raiz, limpar: () => fs.rmSync(raiz, { recursive: true, force: true }) };
}

test('RM-105 proprietario persiste diagnostico antes de remover', () => {
  const f = fixture('diagnostico');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const sentinela = path.join(temporario.caminho, 'sentinela');
    fs.writeFileSync(sentinela, 'presente');
    let observou = false;
    temporario.fechar(() => { observou = fs.readFileSync(sentinela, 'utf8') === 'presente'; });
    assert.equal(observou, true);
    assert.equal(fs.existsSync(temporario.caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 proprietario desfaz criacao parcial quando a aquisicao falha', () => {
  const f = fixture('aquisicao');
  try {
    assert.throws(() => abrirTemporarioSupervisionado({
      prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {},
      criar: (caminho) => { fs.mkdirSync(caminho); throw new Error('falha injetada'); },
    }), /falha injetada/);
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally { f.limpar(); }
});

test('RM-105 proprietario nao segue link', () => {
  const f = fixture('link');
  try {
    const fora = path.join(f.raiz, 'fora');
    fs.mkdirSync(fora);
    const sentinela = path.join(fora, 'sentinela');
    fs.writeFileSync(sentinela, 'preservar');
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const original = `${temporario.caminho}-original`;
    fs.renameSync(temporario.caminho, original);
    fs.symlinkSync(fora, temporario.caminho);
    assert.throws(() => temporario.fechar(), /caminho substituído/);
    assert.equal(fs.readFileSync(sentinela, 'utf8'), 'preservar');
    fs.unlinkSync(temporario.caminho);
    fs.rmSync(original, { recursive: true, force: true });
  } finally { f.limpar(); }
});

test('RM-105 verify concluido remove temporarios', () => {
  const f = fixture('verify-concluido');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const caminho = temporario.caminho;
    temporario.fechar();
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 verify com falha remove temporarios', () => {
  const f = fixture('verify-falha');
  let caminho = '';
  try {
    try {
      const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
      caminho = temporario.caminho;
      try { throw new Error('falha da rodada'); } finally { temporario.fechar(); }
    } catch (erro) { assert.match(String(erro), /falha da rodada/); }
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 diagnostico persiste no estado da thread', () => {
  const f = fixture('verify-diagnostico');
  try {
    const estado = path.join(f.raiz, 'verify-run.json');
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const caminho = temporario.caminho;
    temporario.fechar(() => fs.writeFileSync(estado, JSON.stringify({ recurso: path.basename(caminho), estado: 'fechado' })));
    assert.deepEqual(JSON.parse(fs.readFileSync(estado, 'utf8')), { recurso: path.basename(caminho), estado: 'fechado' });
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 verify sem prova de fechamento nao sai verde', () => {
  const f = fixture('verify-sem-prova');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const vivo = identidadeProcesso(process.pid);
    assert.ok(vivo);
    temporario.associarConsumidor(vivo);
    assert.throws(() => temporario.fechar(), /consumidor sem prova de término/);
    assert.equal(fs.existsSync(temporario.caminho), true);
    fs.rmSync(temporario.caminho, { recursive: true, force: true });
  } finally { f.limpar(); }
});

async function provarInterrupcao(prefixo: string, nome: string): Promise<void> {
  const f = fixture(nome);
  let terminal = false;
  try {
    const filho = spawn(process.execPath, ['-e', 'require("node:fs").writeSync(1, "adquirir\\n"); setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let saida = '', erro = '';
    filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte: string) => { saida += parte; });
    filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte: string) => { erro += parte; });
    filho.once('close', () => { terminal = true; });
    await esperarEventoAssincrono(() => saida.includes('\n') || null,
      'aquisição do temporário', { falhaTerminal: () => terminal ? erro || 'processo terminou sem publicar aquisição' : null });
    const proprietario = filho.pid ? identidadeProcesso(filho.pid) : null;
    assert.ok(proprietario);
    const temporario = abrirTemporarioSupervisionado({ prefixo, raiz: f.raiz, proprietario });
    const caminho = temporario.caminho;
    const nomeDoRegistro = fs.readdirSync(f.raiz).find((item) => /^\.ork-temporario-.+\.json$/.test(item));
    assert.ok(nomeDoRegistro);
    const registro = path.join(f.raiz, nomeDoRegistro);
    assert.equal(fs.existsSync(caminho), true);
    filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => terminal || null, 'término do produtor');
    await esperarEventoAssincrono(() => !fs.existsSync(registro) || null, 'fechamento do registro pelo reaper');
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
}

test('RM-105 verify interrompido remove temporarios', async () => {
  await provarInterrupcao('ork-verify-tmp-', 'verify-interrompido');
});

test('RM-105 baseline interrompida remove temporarios', async () => {
  await provarInterrupcao('ork-verify-tmp-', 'baseline-interrompida');
});

test('RM-105 security scan concluido remove temporarios', () => {
  const f = fixture('scan-concluido');
  try {
    const guard = new RoundGuard(f.raiz);
    const saida = guard.criarSaida();
    fs.writeFileSync(path.join(saida, 'resultado'), 'normalizado');
    guard.close();
    assert.equal(fs.existsSync(saida), false);
    assert.equal(fs.readdirSync(f.raiz).length, 0);
  } finally { f.limpar(); }
});

test('RM-105 security scan com falha remove temporarios', () => {
  const f = fixture('scan-falha');
  try {
    const guard = new RoundGuard(f.raiz);
    let arvore = '';
    try {
      assert.throws(() => { arvore = checkout(f.raiz, 'referencia-ausente', guard); }, /worktree-failed/);
    } finally { guard.close(); }
    assert.equal(arvore, '');
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally { f.limpar(); }
});

test('RM-105 security scan interrompido remove temporarios', async () => {
  const f = fixture('scan-interrompido');
  let terminal = false;
  try {
    const modulo = path.resolve(__dirname, '../src/security-scan/guard.js');
    const programa = `const fs=require("node:fs"),path=require("node:path"),{RoundGuard}=require(${JSON.stringify(modulo)});` +
      `const g=new RoundGuard(${JSON.stringify(f.raiz)}),s=fs.mkdtempSync(path.join(${JSON.stringify(f.raiz)},"ork-security-scan-out-"));` +
      `g.add("outDirs",s);` +
      `fs.writeSync(1,JSON.stringify({guard:g.dir,saida:s})+"\\n");setInterval(()=>{},1000);`;
    const filho = spawn(process.execPath, ['-e', programa], { stdio: ['ignore', 'pipe', 'pipe'] });
    let saida = '', erro = '';
    filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte: string) => { saida += parte; });
    filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte: string) => { erro += parte; });
    filho.once('close', () => { terminal = true; });
    const evento = await esperarEventoAssincrono(() => saida.includes('\n') ? JSON.parse(saida.trim()) as { guard: string; saida: string } : null,
      'aquisição do scan', { falhaTerminal: () => terminal ? erro || 'scan terminou sem publicar aquisição' : null });
    filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => terminal || null, 'término do scan');
    await esperarEventoAssincrono(() => !fs.existsSync(evento.guard) || null, 'fechamento do guard pelo reaper');
    assert.equal(fs.existsSync(evento.saida), false);
  } finally { f.limpar(); }
});
