import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { transporteHttp } from '../src/telemetria-exportador';
import { envPtBr, projetoTemporario } from './apoio';
import { relogioFixo } from './locale-apoio';

test('receptor HTTP local recebe OTLP JSON em /v1/logs', async () => {
  let recebido = '', rota = '', contentType = '';
  const servidor = http.createServer((req, res) => {
    rota = req.url ?? ''; contentType = String(req.headers['content-type'] ?? '');
    req.setEncoding('utf8'); req.on('data', (c) => { recebido += c; });
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  });
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  try {
    const endereco = servidor.address(); assert.ok(endereco && typeof endereco === 'object');
    const resposta = await transporteHttp({ endpoint: `http://127.0.0.1:${endereco.port}/v1/logs`, headers: {},
      body: JSON.stringify({ resourceLogs: [] }), timeoutMs: 2_000 });
    assert.equal(resposta.status, 200); assert.equal(rota, '/v1/logs');
    assert.equal(contentType, 'application/json'); assert.deepEqual(JSON.parse(recebido), { resourceLogs: [] });
  } finally { await new Promise<void>((resolve, reject) => servidor.close((e) => e ? reject(e) : resolve())); }
});

test('RM108 C10: RM109 C9: dois envios reais preservam o segundo ledger e enviam maturidade uma vez', async (t) => {
  const projeto = projetoTemporario('telemetria-rm108-integracao');
  t.after(() => projeto.limpar());
  const posts: string[] = [];
  const servidor = http.createServer((req, res) => {
    let corpo = '';
    req.setEncoding('utf8');
    req.on('data', (parte) => { corpo += parte; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/logs') posts.push(corpo);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ partialSuccess: {} }));
    });
  });
  await new Promise<void>((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => servidor.close((e) => e ? reject(e) : resolve())));
  const endereco = servidor.address();
  assert.ok(endereco && typeof endereco === 'object');

  const cli = path.resolve(__dirname, '../../dist/index.js');
  const herdado = envPtBr();
  const fechado = Object.fromEntries(Object.entries(herdado).filter(([nome]) => !nome.startsWith('OTEL_')));
  const env = { ...fechado, ...relogioFixo('2026-11-12T12:00:00.000Z'),
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${endereco.port}` };
  assert.deepEqual(Object.keys(env).filter((nome) => nome.startsWith('OTEL_')),
    ['OTEL_EXPORTER_OTLP_ENDPOINT']);
  const executar = (args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const filho = spawn(process.execPath, [cli, ...args], { cwd: projeto.dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte) => { stdout += parte; });
    filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte) => { stderr += parte; });
    filho.on('error', reject);
    filho.on('close', (status) => resolve({ status, stdout, stderr }));
  });

  const ativada = await executar(['telemetria', 'ligar', '--json']);
  assert.equal(ativada.status, 0, ativada.stderr);
  const thread = path.join(projeto.dir, '.orkastery', 'threads', 'ork-rm108-teste');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(thread, 'thread.json'), '{"id":"ork-rm108-teste"}\n');
  const ledger = path.join(thread, 'ledger.jsonl');
  const evento = (id: string) => JSON.stringify({ ts: '2026-11-10T12:00:00.000Z',
    thread: 'ork-rm108-teste', tipo: 'thread_created', eventId: id }) + '\n';
  fs.writeFileSync(ledger, evento('e1'));

  const primeiro = await executar(['telemetria', 'enviar', '--json']);
  const postsDoPrimeiro = posts.length;
  fs.appendFileSync(ledger, evento('e2'));
  const segundo = await executar(['telemetria', 'enviar', '--json']);
  assert.equal(primeiro.status, 0, primeiro.stderr);
  assert.equal(segundo.status, 0, segundo.stderr);
  const resultado = (saida: string) => (JSON.parse(saida).results as Array<Record<string, unknown>>)
    .find((item) => item.thread === 'ork-rm108-teste');
  assert.equal(resultado(primeiro.stdout)?.state, 'enviado');
  assert.equal(resultado(segundo.stdout)?.state, 'enviado');
  const respostaPrimeira = JSON.parse(primeiro.stdout) as { maturity: Array<{ state: string }> };
  const respostaSegunda = JSON.parse(segundo.stdout) as { maturity: Array<{ state: string }> };
  assert.deepEqual(respostaPrimeira.maturity.map((item) => item.state), ['enviado']);
  assert.deepEqual(respostaSegunda.maturity, []);
  assert.equal(postsDoPrimeiro, 2, 'primeiro envio: ledger e último dia fechado');
  assert.equal(posts.length, 3, 'segundo envio: somente o ledger novo');

  const registros = posts.flatMap((corpo) => {
    const payload = JSON.parse(corpo) as { resourceLogs: Array<{ scopeLogs: Array<{
      logRecords: Array<{ eventName: string; attributes: Array<{ key: string; value: { stringValue?: string } }> }>
    }> }> };
    return payload.resourceLogs.flatMap((recurso) => recurso.scopeLogs.flatMap((scope) => scope.logRecords));
  });
  const deLedger = registros.filter((registro) => registro.eventName.startsWith('orkastery.ledger.'));
  const deMaturidade = registros.filter((registro) => registro.attributes.some((atributo) =>
    atributo.key === 'orkastery.sdlc.analytics.indicator.id'));
  assert.equal(deLedger.length >= 2, true);
  assert.equal(deMaturidade.length > 0, true);
  const hashes = new Set(deMaturidade.flatMap((registro) => registro.attributes
    .filter((atributo) => atributo.key === 'orkastery.repository.hash')
    .map((atributo) => atributo.value.stringValue)));
  assert.equal(hashes.size, 1);
  assert.match([...hashes][0] ?? '', /^[0-9a-f]{16}$/);
  assert.equal(posts.some((corpo) => corpo.includes(projeto.dir)), false);
});
