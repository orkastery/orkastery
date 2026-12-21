// RM-121 F6a: instância do Time falsa para os testes da leitura. Imprime a porta e responde pelo token do bearer.
import http from 'node:http';
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const corpus = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const registro = corpus.cases.find(c => c.name === 'complete record').value;
const obrigatoria = (id) => ({ ...registro, id, importance: 'mandatory' });

function resposta(token) {
  const r = { schema: 'orkmind.team-memory-list/v1', tenant_id: 'synthetic', team_id: 'team-example',
    catalog: corpus.catalog, records: [obrigatoria('mem-a')] };
  if (token === 'tok-sujo') r.records.push({ ...registro, id: 'mem-b', importance: 'critical' }, { ...obrigatoria('mem-c'), extra: true });
  if (token === 'tok-outro-time') r.team_id = 'outro';
  if (token === 'tok-60') r.records = Array.from({ length: 60 }, (_, i) => obrigatoria(`mem-${String(i).padStart(2, '0')}`));
  // resposta acima do buffer do pipe (~64 KB): a ponte tem de entregar a linha inteira antes de sair
  if (token === 'tok-grande') r.records = Array.from({ length: 20 }, (_, i) => ({ ...obrigatoria(`mem-g${i}`), content: 'x'.repeat(10_000) }));
  return r;
}

http.createServer((req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) { res.writeHead(401); res.end(); return; }
  if (token === 'tok-fora') { res.writeHead(403); res.end(); return; }
  if (token === 'tok-503') { res.writeHead(503); res.end(); return; }
  if (token === 'tok-lento') return; // aceita a conexão e nunca responde
  const server = new McpServer({ name: 'time-falso', version: '1.0.0' });
  // contrato público do orkmind: team_id é obrigatório e a instância recusa outro time
  server.registerTool('orkmind_team_memory_list',
    { inputSchema: { team_id: z.string(), importance: z.array(z.string()).optional() } },
    async ({ team_id }) => team_id === 'team-example'
      ? { content: [{ type: 'text', text: JSON.stringify(resposta(token)) }] }
      : { isError: true, content: [{ type: 'text', text: 'memory.query.team-mismatch' }] });
  const transporte = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transporte.close(); server.close(); });
  let corpo = '';
  req.on('data', c => { corpo += c; });
  req.on('end', async () => {
    await server.connect(transporte);
    await transporte.handleRequest(req, res, corpo ? JSON.parse(corpo) : undefined);
  });
}).listen(0, '127.0.0.1', function () { process.stdout.write(`${this.address().port}\n`); });
