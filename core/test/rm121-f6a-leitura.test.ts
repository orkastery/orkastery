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
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { preflightCiDoProjeto, preflightDoProjeto } from '../src/rede-empresa-preflight';
import { projetoNaInscricao, ProjetosDaInscricao } from '../src/rede-empresa-projeto';
import { BRANCH_DE_RESERVAS, pegarItem } from '../src/roadmap-reservas';
import { DadosDoPedido, hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { enviarAoOrkmind } from '../src/team-transport';
import { caminhoThread, novaThread } from '../src/thread';
import type { Manifesto } from '../src/types';
import { exec } from '../src/util';
import { commitar, dirTemporario, projetoTemporario } from './apoio';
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

test('RM121F6A-LEITURA inscricao: a inscrição inclui o projeto pelo remoto, pela forja do manifesto ou pelo espelho, e não outro projeto', () => {
  const ref = (caminho: string, host = 'github.com', forja: 'github' | 'gitlab' = 'github') => ({ forja, host, caminho });
  const espelho = (de: string, para: string) => ({ projectKey: de, canonico: para });
  const inscrita = (projetos: ProjetosDaInscricao['projetos'], ...espelhos: { projectKey: string; canonico: string }[]): ProjetosDaInscricao =>
    ({ projetos, ...(espelhos.length ? { politicaCache: { espelhos } } : {}) });
  const web = (caminho: string, host = 'github.com') => `https:${'//'}${host}/${caminho}.git`;
  const scp = (caminho: string, host = 'github.com') => ['git', `${host}:${caminho}.git`].join('@');
  const ssh = (caminho: string, host = 'github.com') => `ssh:${'//'}${['git', `${host}/${caminho}.git`].join('@')}`;

  const PROPRIO = 'git.exemplo.invalid';
  const PROJETO = 'github:github.com/time/projeto', COPIA = `gitlab:${PROPRIO}/copia/projeto`, OUTRO = 'github:github.com/time/outro';
  const direta = inscrita([ref('time/projeto')]);
  const propria = inscrita([ref('time/projeto', PROPRIO, 'gitlab')]);
  const gitlab: Manifesto['forja'] = { tipo: 'gitlab' };

  type Linha = [string, ProjetosDaInscricao, string, Manifesto['forja'], boolean];
  const LINHAS: Linha[] = [
    ['HTTPS', direta, web('time/projeto'), undefined, true],
    ['HTTPS sem .git', direta, web('time/projeto').slice(0, -4), undefined, true],
    ['SSH curto', direta, scp('time/projeto'), undefined, true],
    ['SSH com protocolo', direta, ssh('time/projeto'), undefined, true],
    ['caixa diferente no remoto', direta, web('Time/PROJETO', 'GitHub.com'), undefined, true],
    ['caixa diferente na inscrição', inscrita([ref('Time/Projeto')]), scp('time/projeto'), undefined, true],
    ['outro projeto em HTTPS', direta, web('time/outro'), undefined, false],
    ['outro projeto em SSH', direta, scp('time/outro'), undefined, false],
    ['começo igual', direta, web('time/projeto-novo'), undefined, false],
    ['outro dono', direta, web('outro/projeto'), undefined, false],
    ['outra forja conhecida', direta, web('time/projeto', 'gitlab.com'), undefined, false],
    ['o segundo da lista', inscrita([ref('time/outro'), ref('time/projeto')]), web('time/projeto'), undefined, true],
    ['nenhum na lista', inscrita([]), web('time/projeto'), undefined, false],
    // O tipo de um host próprio só vem do manifesto.
    ['host próprio com a forja do manifesto', propria, web('time/projeto', PROPRIO), gitlab, true],
    ['host próprio em SSH com a forja do manifesto', propria, scp('time/projeto', PROPRIO), gitlab, true],
    ['host próprio sem a forja', propria, web('time/projeto', PROPRIO), undefined, false],
    ['host próprio com outra forja', propria, web('time/projeto', PROPRIO), { tipo: 'github' }, false],
    // O espelho vale nos dois sentidos.
    ['remoto no espelho', inscrita([ref('time/projeto')], espelho(COPIA, PROJETO)), web('copia/projeto', PROPRIO), gitlab, true],
    ['inscrição no espelho', inscrita([ref('copia/projeto', PROPRIO, 'gitlab')], espelho(COPIA, PROJETO)), web('time/projeto'), undefined, true],
    ['sem o espelho', direta, web('copia/projeto', PROPRIO), gitlab, false],
    ['espelho de outro projeto', inscrita([ref('time/projeto')], espelho(COPIA, OUTRO)), web('copia/projeto', PROPRIO), gitlab, false],
    // Com dois destinos não dá para saber qual é o projeto, então ele vale como diferente. Os outros da lista seguem.
    ['espelho ambíguo no remoto', inscrita([ref('time/projeto')], espelho(COPIA, PROJETO), espelho(COPIA, OUTRO)), web('copia/projeto', PROPRIO), gitlab, false],
    ['espelho ambíguo na inscrição', inscrita([ref('copia/projeto', PROPRIO, 'gitlab')], espelho(COPIA, PROJETO), espelho(COPIA, OUTRO)),
      web('time/projeto'), undefined, false],
    ['espelho ambíguo em outro da lista', inscrita([ref('copia/projeto', PROPRIO, 'gitlab'), ref('time/projeto')], espelho(COPIA, PROJETO), espelho(COPIA, OUTRO)),
      web('time/projeto'), undefined, true],
    ['remoto que não é endereço', direta, 'time/projeto', undefined, false],
  ];
  for (const [nome, inscricao, remoto, forja, esperado] of LINHAS) assert.equal(projetoNaInscricao(inscricao, remoto, forja), esperado, nome);

  // As duas funções do preflight dão a mesma resposta, com o remoto e a forja do projeto. Nenhuma chega à rede.
  const p = projetoTemporario('rm121-f6a-inscricao', true), casa = dirTemporario('rm121-f6a-inscricao-casa');
  try {
    const env: NodeJS.ProcessEnv = { ORK_USUARIO_DIR: casa };
    /** Cada função achou a inscrição do projeto? */
    const acharam = (inscricao: ProjetosDaInscricao, remoto: string, forja: Manifesto['forja'], estado: 'ativa' | 'revogada' = 'ativa') => {
      exec('git', ['remote', 'set-url', 'origin', remoto], p.dir);
      gravarAdesaoRedeEmpresa({ inscricaoId: 'inscricao-a', empresa: ref('time/rede'), rede: ref('time/rede'),
        maestroRef: { forja: 'github', host: 'github.com', accountId: 42 }, loginAtual: 'pessoa', politicaVersao: 'v2',
        projetos: [...inscricao.projetos], estado, ultimaPublicacao: null, pendencia: null,
        politicaCache: { versao: 'v2', nivel: 'avisar', reciboVersao: 'v2', conferidaEm: '2026-12-31T12:00:00.000Z',
          espelhos: [...(inscricao.politicaCache?.espelhos ?? [])] } }, env);
      const manifesto: Manifesto = { ...p.carregado.manifesto, forja };
      return [preflightDoProjeto(p.dir, manifesto, env) !== null, preflightCiDoProjeto(p.dir, manifesto, env, true) !== null];
    };
    for (const [nome, inscricao, remoto, forja, esperado] of LINHAS) {
      if (inscricao.projetos.length) assert.deepEqual(acharam(inscricao, remoto, forja), [esperado, esperado], `preflight: ${nome}`);
    }
    assert.deepEqual(acharam(direta, web('time/projeto'), undefined, 'revogada'), [false, false]);
  } finally { p.limpar(); fs.rmSync(casa, { recursive: true, force: true }); }
});
