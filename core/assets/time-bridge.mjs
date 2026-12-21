// RM-121 F6a: ponte da leitura da instância do Time. Roda como processo filho do `ork` (o despacho da fase é
// síncrono). Lê { url, team_id, importance } do stdin e o token SÓ de ORK_TIME_TOKEN; escreve uma linha JSON:
// { ok: true, resposta } ou { ok: false, motivo }. Nunca escreve o token nem o corpo de erro do servidor.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const sair = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); process.exit(0); };
const MOTIVO_HTTP = { 401: 'time.nao-autenticado', 403: 'time.proibido', 503: 'time.indisponivel' };

function motivoDoErro(e) {
  const status = e instanceof StreamableHTTPError ? e.code : Number(/HTTP (\d{3})/.exec(String(e?.message))?.[1]);
  if (MOTIVO_HTTP[status]) return MOTIVO_HTTP[status];
  const causa = String(e?.cause?.code || e?.code || '');
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET|EAI_AGAIN/.test(causa) || e instanceof TypeError) return 'time.indisponivel';
  return 'time.falha';
}

let entrada = '';
process.stdin.on('data', (c) => { entrada += c; });
process.stdin.on('end', async () => {
  let pedido;
  try { pedido = JSON.parse(entrada); } catch { sair({ ok: false, motivo: 'time.falha' }); }
  const token = process.env.ORK_TIME_TOKEN || '';
  const transporte = new StreamableHTTPClientTransport(new URL(pedido.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const cliente = new Client({ name: 'ork-time', version: '1.0.0' });
  try {
    await cliente.connect(transporte);
    const r = await cliente.callTool({ name: 'orkmind_team_memory_list', arguments: { importance: pedido.importance } });
    if (r.isError) sair({ ok: false, motivo: 'time.falha' });
    const texto = (r.content || []).find((c) => c.type === 'text')?.text;
    let resposta;
    try { resposta = JSON.parse(texto); } catch { sair({ ok: false, motivo: 'time.resposta-invalida' }); }
    sair({ ok: true, resposta });
  } catch (e) {
    sair({ ok: false, motivo: motivoDoErro(e) });
  }
});
