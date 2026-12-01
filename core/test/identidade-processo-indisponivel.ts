/**
 * Simula uma plataforma sem identidade de processo para as provas da RM-105.
 * Carregado por NODE_OPTIONS, afeta somente processos com a variável de teste explícita.
 */
import fs = require('node:fs');

if (process.env.ORK_TESTE_IDENTIDADE_PROCESSO_INDISPONIVEL === '1') {
  const original = fs.readFileSync as (...args: unknown[]) => unknown;
  (fs as { readFileSync: unknown }).readFileSync = (arquivo: unknown, ...resto: unknown[]) => {
    if (String(arquivo) === '/proc' || String(arquivo).startsWith('/proc/'))
      throw Object.assign(new Error(`ENOENT: identidade indisponível, open '${String(arquivo)}'`), { code: 'ENOENT' });
    return original(arquivo, ...resto);
  };
}

export {};
