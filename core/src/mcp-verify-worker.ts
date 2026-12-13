/** Processo destacado do verify MCP. Toda autoridade vem do estado criado pelo servidor. */
import * as fs from 'node:fs';
import { executarVerifyMcpWorker } from './mcp-verify-async';

if (require.main === module) {
  const [raiz, threadId, rodadaId, ...resto] = process.argv.slice(2);
  if (!raiz || !threadId || !rodadaId || resto.length) process.exitCode = 2;
  else {
    try {
      const credencial = fs.readFileSync(0, 'utf8');
      executarVerifyMcpWorker(raiz, threadId, rodadaId, credencial);
    }
    catch { process.exitCode = 1; }
  }
}
