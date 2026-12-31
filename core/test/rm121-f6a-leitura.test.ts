/**
 * RM-121 F6a: a leitura das obrigatórias do time. A referência é `docs/referencia/contratos/leitura-do-time-rm121.md`.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonical } from '../src/company-brain-contract';
import { DadosDoPedido, hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { enviarAoOrkmind } from '../src/team-transport';
import { comCasaDaMarcacao } from './apoio-marcacao-ao-time';

test('RM121F6A-LEITURA rede: o orkmind recebe o proxy e os certificados da empresa só quando existem, e nenhuma outra variável', () => comCasaDaMarcacao((casa) => {
  const { env, pasta, orkmind, destino, relogio } = casa;
  const conexao = fs.readFileSync(path.join(pasta, '.orkastery', 'segredos', destino.segredo), 'utf8').trim();
  // O ambiente do processo na F3, inteiro.
  const daF3 = { PATH: env.PATH, PYTHONDONTWRITEBYTECODE: '1', ORKMIND_TEAM_DATABASE_URL: conexao, ORKMIND_TEAM_TENANT: destino.tenantId };
  const proxy = `http:${'//'}proxy.invalid:3128`;
  const REDE = { HTTPS_PROXY: proxy, NO_PROXY: 'localhost,.exemplo.invalid', NODE_EXTRA_CA_CERTS: path.join(pasta, 'empresa.pem') };
  /** Do `ork`, e que nunca passam. */
  const deFora = {
    HTTP_PROXY: proxy, ALL_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, all_proxy: proxy, no_proxy: 'localhost',
    NODE_USE_ENV_PROXY: '1', SSL_CERT_FILE: REDE.NODE_EXTRA_CA_CERTS, LANG: 'C', SEGREDO_DE_FORA: 'x',
  };

  const dados = { tenantId: destino.tenantId, teamId: destino.timeId, personId: 'github:github.com/42', maquina: lerChaveDaMaquina(env), hora: relogio() };
  /** O ambiente que o processo recebeu numa leitura feita com `doOrk` no ambiente do `ork`. */
  const recebido = (doOrk: NodeJS.ProcessEnv): Record<string, string> => {
    const pedido = montarPedido({ ...dados, requestId: randomUUID(), operacao: 'memory.list', payload: { importance: ['mandatory'] } } as DadosDoPedido);
    const aceite = { schema: 'orkmind.team-memory-operation/v1', state: 'ok', result: 'listado', request_id: pedido.request_id,
      request_hash: hashDoPedido(pedido), total: 0, items: [] };
    orkmind.reagir({ padrao: { faz: 'responde', texto: `${JSON.stringify(aceite)}\n`, codigo: 0 } });
    const antes = orkmind.chamadas().length;
    assert.deepEqual(enviarAoOrkmind(Buffer.from(canonical(pedido)), destino, { env: { ...env, ...doOrk } }),
      { tipo: 'ok', resultado: 'listado', perfil: null, memorias: { total: 0, items: [] } });
    const chamadas = orkmind.chamadas();
    assert.equal(chamadas.length, antes + 1);
    return chamadas[antes].env;
  };

  assert.deepEqual(recebido({}), daF3);
  assert.deepEqual(recebido(deFora), daF3);
  for (const [nome, valor] of Object.entries(REDE)) {
    assert.deepEqual(recebido({ [nome]: valor }), { ...daF3, [nome]: valor }, nome);
    assert.deepEqual(recebido({ ...deFora, [nome]: valor }), { ...daF3, [nome]: valor }, `${nome}, com as de fora`);
  }
  assert.deepEqual(recebido(REDE), { ...daF3, ...REDE });
  assert.deepEqual(recebido({ ...deFora, ...REDE }), { ...daF3, ...REDE });
}));
