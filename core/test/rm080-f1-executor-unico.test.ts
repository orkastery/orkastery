import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  criarRodadaDeSaida,
  executarNaRodada,
  lerCaudaDaSaida,
  percorrerLinhasDaSaida,
} from '../src/executor-do-verify';
import { MAX_BUFFER_EXEC_LEGADO } from '../src/util';

function projeto(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm080-f1-'));
  fs.mkdirSync(path.join(dir, '.orkastery'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('RM080-F1-CONTRATO 1: referência e modos ficam privados', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'execucao');
  const execucao = rodada.reservar();
  fs.writeSync(execucao.stdoutFd, 'inicio\nfim\n');
  fs.writeSync(execucao.stderrFd, 'erro\n');
  execucao.concluir();
  assert.deepEqual(execucao.saida, { referencia: 'thread/rodada/execucao' });
  assert.equal(fs.statSync(path.dirname(execucao.stdout)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(execucao.stdout).mode & 0o777, 0o600);
  assert.equal(fs.statSync(execucao.stderr).mode & 0o777, 0o600);
  assert.equal(lerCaudaDaSaida(rodada, execucao.saida.referencia, 'stdout', 4), 'fim\n');
});

test('RM080-F1-CONTRATO 2: os dois fluxos completos não mudam o veredito por volume', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'volume');
  const tamanho = MAX_BUFFER_EXEC_LEGADO + 4096;
  const roteiro = `const n=Number(process.argv[1]); process.stdout.write('ABERTURA\\n'); ` +
    `for(let i=0;i<n;i+=65536)process.stdout.write('x'.repeat(Math.min(65536,n-i))); ` +
    `process.stdout.write('\\nFECHO\\n'); process.stderr.write('ERRO-ABERTURA\\nERRO-FECHO\\n')`;
  const resultado = executarNaRodada(rodada, process.execPath, ['-e', roteiro, String(tamanho)]);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.code, 0);
  const dir = path.join(rodada.raiz, ...resultado.saida.referencia.split('/'));
  assert.ok(fs.statSync(path.join(dir, 'stdout.log')).size > MAX_BUFFER_EXEC_LEGADO);
  const fd = fs.openSync(path.join(dir, 'stdout.log'), 'r');
  const inicio = Buffer.alloc(8);
  try { fs.readSync(fd, inicio, 0, inicio.length, 0); } finally { fs.closeSync(fd); }
  assert.equal(inicio.toString('utf8'), 'ABERTURA');
  assert.match(lerCaudaDaSaida(rodada, resultado.saida.referencia, 'stdout'), /FECHO/);
  assert.match(lerCaudaDaSaida(rodada, resultado.saida.referencia, 'stderr'), /ERRO-ABERTURA[\s\S]*ERRO-FECHO/);
  const vermelho = criarRodadaDeSaida(raiz, 'thread', 'vermelha', () => 'falha');
  const falha = executarNaRodada(vermelho, process.execPath, ['-e', 'process.exit(7)']);
  assert.equal(falha.ok, false);
  assert.equal(falha.code, 7);
});

test('RM080-F1-CONTRATO 3: leitura incremental encontra linhas fora da cauda', (t) => {
  const raiz = projeto(t);
  const rodada = criarRodadaDeSaida(raiz, 'thread', 'rodada', () => 'linhas');
  const execucao = rodada.reservar();
  fs.writeSync(execucao.stdoutFd, `not ok 1 - falha inicial\n${'x'.repeat(256 * 1024)}\nfim\n`);
  execucao.concluir();
  const linhas: string[] = [];
  percorrerLinhasDaSaida(rodada, execucao.saida.referencia, (linha) => linhas.push(linha));
  assert.equal(linhas[0], 'not ok 1 - falha inicial');
  assert.equal(linhas.at(-1), 'fim');
});

test('RM080-F1-MUTANTES 1: catálogo declara o mutante inicial', () => {
  const catalogo = JSON.parse(fs.readFileSync(path.join(__dirname, '../../test/mutantes/rm080-f1.json'), 'utf8')) as {
    contrato: string; mutantes: Array<{ id: string }>;
  };
  assert.equal(catalogo.contrato, 'ork.mutantes/v1');
  assert.deepEqual(catalogo.mutantes.map((m) => m.id), ['M1']);
});
