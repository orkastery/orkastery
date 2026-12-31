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
import { retratoDaMaquina } from '../src/fabrica-estado';
import { itemDaThread, itemParaLerOTime, reservasPorThread } from '../src/item-da-thread';
import { BRANCH_DE_RESERVAS, pegarItem } from '../src/roadmap-reservas';
import { DadosDoPedido, hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { enviarAoOrkmind } from '../src/team-transport';
import { caminhoThread, novaThread } from '../src/thread';
import { exec } from '../src/util';
import { commitar, projetoTemporario } from './apoio';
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

test('RM121F6A-LEITURA regra: o item da thread sai do campo ou da reserva, na fábrica e na leitura, e o do nome só na leitura', () => {
  const p = projetoTemporario('rm121-f6a-regra', true);
  try {
    for (const item of ['RM-121', 'RM-122', 'RM-123']) commitar(p.dir, `docs/roadmap/${item}-exemplo.md`, `# ${item}\n`, `roadmap: ${item}`);
    const criar = (nome: string, roadmap?: string) => novaThread(p.carregado, { nome, modo: 'auto', roadmap }).thread;
    // O nome das três cita a RM-123. Só a última não tem campo nem reserva.
    const comCampo = criar('campo da rm123', 'RM-121'), comReserva = criar('reserva da rm123'), soNome = criar('nome da rm123');
    const quem = { por: 'Pessoa de teste', maquina: 'maquina-de-teste' };
    pegarItem(p.dir, 'RM-122', { ...quem, thread: comReserva.id });
    // O remoto deixa de existir: daqui em diante, qualquer leitura pela rede falharia.
    exec('git', ['remote', 'set-url', 'origin', path.join(p.dir, 'remoto-que-nao-existe')], p.dir);

    const threads = [comCampo, comReserva, soNome];
    const estado = () => ({ threads: threads.map((t) => fs.readFileSync(caminhoThread(p.dir, t.id), 'utf8')),
      refs: exec('git', ['for-each-ref'], p.dir).stdout, remoto: exec('git', ['for-each-ref'], p.remoto as string).stdout });
    const antes = estado();
    assert.ok(antes.refs.includes(BRANCH_DE_RESERVAS) && antes.remoto.includes(BRANCH_DE_RESERVAS));

    const reservas = reservasPorThread(p.dir);
    assert.deepEqual([...reservas], [[comReserva.id, 'RM-122']]);
    assert.deepEqual(threads.map((t) => itemDaThread(t, reservas)), ['RM-121', 'RM-122', null]);
    assert.deepEqual(threads.map((t) => itemParaLerOTime(p.dir, t)), ['RM-121', 'RM-122', 'RM-123']);
    // O campo vale mais que a reserva.
    assert.equal(itemDaThread({ ...comReserva, roadmap: 'RM-121' }, reservas), 'RM-121');
    assert.equal(itemParaLerOTime(p.dir, { ...comReserva, roadmap: 'RM-121' }), 'RM-121');
    // As reservas são as do remoto pedido.
    assert.equal(itemParaLerOTime(p.dir, comReserva, 'outro'), 'RM-123');

    const retrato = retratoDaMaquina(p.carregado, quem);
    assert.deepEqual(threads.map((t) => retrato.threads.find((x) => x.id === t.id)?.roadmap), ['RM-121', 'RM-122', null]);

    // Cada nome que não cita um item tem, ao lado, o par que cita.
    const NOMES: [string, string | null][] = [
      ['rm121f6a', 'RM-121'], ['rm-121', 'RM-121'], ['RM-121 no GOAL', 'RM-121'], ['ork-Rm121', 'RM-121'], ['ork_rm121', 'RM-121'], ['(rm121)', 'RM-121'],
      ['leitura do time', null], ['rm 121', null], ['rm--121', null], ['r-m121', null],
      ['rm999', null], ['rm-999', null], ['rm999 e rm121', 'RM-121'], ['rm122 e rm121', 'RM-122'],
      ['rm12', null], ['rm1210', null], ['rm-1210', null], ['rm1210 e rm121', 'RM-121'],
      ['farm121', null], ['farm-121', null], ['\u00e9rm121', null], ['1rm121', null], ['farm121 e rm122', 'RM-122'],
    ];
    for (const [nome, item] of NOMES) assert.equal(itemParaLerOTime(p.dir, { ...soNome, nome }), item, nome);
    assert.deepEqual(estado(), antes);
  } finally { p.limpar(); }
});
