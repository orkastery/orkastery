/**
 * RM-121 F6a: a leitura das obrigatórias do time. A referência é `docs/referencia/contratos/leitura-do-time-rm121.md`.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID, sign } from 'node:crypto';
import { encerrarController } from '../src/adapters/codex-controller';
import { canonical, digest } from '../src/company-brain-contract';
import { retratoDaMaquina } from '../src/fabrica-estado';
import { comLockHitl } from '../src/hitl-gates';
import { main } from '../src/index';
import { itemDaThread, itemParaLerOTime, reservasPorThread } from '../src/item-da-thread';
import { lerLedger } from '../src/ledger';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { preflightCiDoProjeto, preflightDoProjeto } from '../src/rede-empresa-preflight';
import { projetoNaInscricao, ProjetosDaInscricao } from '../src/rede-empresa-projeto';
import { BRANCH_DE_RESERVAS, pegarItem } from '../src/roadmap-reservas';
import { definirLimiteDoPerfil } from '../src/runtime-profiles';
import * as sessoesContas from '../src/sessoes-contas';
import { ARQUIVO_DOS_DESTINOS, gravarDestino } from '../src/team-destination';
import {
  DadosDoPedido, RECUSAS_DO_PEDIDO, chavePublicaDaMaquina, conferirPedido, hashDoPedido, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { ARQUIVO_DA_CHAVE, lerChaveDaMaquina, trocarChaveDaMaquina } from '../src/team-identity-machine';
import { OpcoesDaLeitura, leituraGuardada, lerObrigatoriasDoTime, situacaoDosTimes } from '../src/team-list';
import { listarFila } from '../src/team-queue';
import { PedidoLido, documentoDoPr } from '../src/team-review-contract';
import { enviarAoOrkmind } from '../src/team-transport';
import { caminhoThread, dirThread, lerThread, novaThread } from '../src/thread';
import type { Manifesto, Modo } from '../src/types';
import { exec } from '../src/util';
import { ajustarManifesto, commitar, dirTemporario, projetoTemporario, runtimePorConta } from './apoio';
import { AUTOR, CasaDaLeitura, DA_CASA, DO_PROJETO, ITEM, TimeDeTeste, comCasaDaLeitura } from './apoio-leitura-do-time';
import { comCasaDaMarcacao, foto } from './apoio-marcacao-ao-time';
import { criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { controllerSimulado } from './controller-simulado';
import { aprovarSimulado, comCredencialSimulada } from './hitl-simulado';

const DOIS = ['outro-time', 'time-exemplo'];
const titulos = (memorias: readonly PedidoLido[]): string[] => memorias.map((m) => m.request.payload.title);
const chamadasDe = ({ times }: CasaDaLeitura): number[] => times.map((t) => t.orkmind.chamadas().length);
/** O arquivo do resultado, pela regra da página do catálogo: hash do par tenant e time. */
const arquivoGuardado = ({ time }: CasaDaLeitura, { destino: { tenantId, timeId } }: TimeDeTeste): string =>
  path.join(time, `leitura-${digest([tenantId, timeId]).slice(0, 32)}.json`);
const lerJson = (arquivo: string): Record<string, unknown> => JSON.parse(fs.readFileSync(arquivo, 'utf8'));
const PEDIDO = 'Faça o que o item pede.';
const INICIO_DO_BLOCO = '===== REGRAS OBRIGATÓRIAS DO TIME: INÍCIO =====';
/** O GOAL pelo despacho do produto. Roda dentro de `noProcesso`. */
const goal = ({ projeto }: CasaDaLeitura, id: string, opcoes: Partial<OpcoesRun> = {}): ResultadoRun =>
  comCredencialSimulada(() => rodarFase(projeto.carregado, id, { fase: 'GOAL', prompt: PEDIDO, ...opcoes }));
/** Uma thread nova do projeto. As sessões do teste ficam abertas, então o limite de threads sobe. */
const novaNoProjeto = ({ projeto: { carregado } }: CasaDaLeitura, nome: string, roadmap?: string, modo: Modo = 'auto'): string => {
  carregado.manifesto.concurrency.max_parallel_threads = 99;
  return novaThread(carregado, { nome, modo, ...(roadmap ? { roadmap } : {}) }).thread.id;
};
const eventos = ({ projeto }: CasaDaLeitura, id: string, tipo: string) => lerLedger(dirThread(projeto.dir, id)).filter((e) => e.tipo === tipo);
const textoDoPrompt = (r: ResultadoRun): string => fs.readFileSync(r.promptPath, 'utf8');
const vezes = (texto: string, parte: string): number => texto.split(parte).length - 1;
/** O envio do produto, com a lista que a instância devolveu trocada antes de o `ork` a conferir. */
const trocandoALista = (trocar: (items: PedidoLido[]) => PedidoLido[], total = (n: number) => n): typeof enviarAoOrkmind => (...args) => {
  const r = enviarAoOrkmind(...args);
  return r.tipo === 'ok' && r.memorias ? { ...r, memorias: { total: total(r.memorias.total), items: trocar(r.memorias.items) } } : r;
};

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

test('RM121F6A-LEITURA canal: cada time recebe um memory.list assinado no orkmind dele, e o orkmind do projeto e a fila não recebem nada', () => comCasaDaLeitura((casa) => {
  const { env, times, projeto, maquina, relogio } = casa, [outro, exemplo] = times;
  // A memória local do projeto usa outro orkmind, no manifesto e no PATH.
  const pastaLocal = path.join(casa.pasta, 'local');
  fs.mkdirSync(pastaLocal);
  const local = criarOrkmindDeTeste(pastaLocal), { manifesto } = projeto.carregado;
  const comLocal: Manifesto = { ...manifesto, memory: { ...manifesto.memory, mode: 'orkmind', cli: local.caminho } };
  const doOrk = { ...env, PATH: `${pastaLocal}:${env.PATH}` };

  // A ordem junta os times: da aprovação mais nova para a mais antiga e, no mesmo segundo, pelo hash do pedido.
  const antiga = casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'antiga' });
  const doOutro = casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'do outro' });
  const nova = casa.aprovar(exemplo, '2026-12-30T12:00:00Z', { title: 'nova' });
  const juntas = [outro, exemplo, outro, exemplo].map((t, i) => casa.aprovar(t, '2026-12-30T10:30:00Z', { title: `junta ${i}` }));
  juntas.sort((a, b) => (hashDoPedido(a.request) < hashDoPedido(b.request) ? -1 : 1));
  // Só as obrigatórias são pedidas.
  casa.aprovar(exemplo, '2026-12-30T13:00:00Z', { title: 'importante', importance: 'important' });

  const lida = casa.ler({ manifesto: comLocal, env: doOrk });
  assert.deepEqual(lida.memorias, [nova, doOutro, ...juntas, antiga]);
  assert.deepEqual([lida.entraram, lida.faltas, lida.guardada, lida.lidaEm], [lida.memorias, [], true, relogio().toISOString()]);
  assert.deepEqual(lida.times, [outro, exemplo].map(({ destino: { tenantId, timeId } }, i) =>
    ({ tenantId, timeId, motivo: null, total: [3, 4][i], naoConferem: 0, comSegredo: 0 })));

  for (const { orkmind, destino, conexao } of times) {
    const [chamada, ...outras] = orkmind.chamadas(), [bytes] = orkmind.entradas();
    assert.deepEqual([outras, chamada.argv, chamada.env.ORKMIND_TEAM_DATABASE_URL], [[], ['team-memory', 'request'], conexao]);
    const pedido = conferirPedido(JSON.parse(bytes.toString('utf8')), chavePublicaDaMaquina(maquina.chave));
    assert.deepEqual([pedido.operation, pedido.payload, pedido.tenant_id, pedido.team_id, pedido.person_id, pedido.machine_id],
      ['memory.list', { importance: ['mandatory'] }, destino.tenantId, destino.timeId, DA_CASA, maquina.machineId]);
    assert.equal(bytes.toString('utf8'), canonical(pedido));
  }
  assert.deepEqual([local.chamadas(), listarFila(env)], [[], []]);
  assert.deepEqual(times.map((t) => t.orkmind.estado().requests.length), [3, 5]);

  // Sem `env`, valem a casa e o PATH deste processo.
  casa.noProcesso(() => assert.deepEqual(
    titulos(lerObrigatoriasDoTime({ raiz: projeto.dir, manifesto, lingua: 'pt-BR' }).memorias), titulos(lida.memorias)));
  assert.deepEqual(chamadasDe(casa), [2, 2]);
}, DOIS));

test('RM121F6A-LEITURA motivos: cada falta local e cada recusa da instância dá o motivo dela e nenhuma memória, e a falta local não chama o orkmind', async () => {
  const LOCAIS: [string, string | null, (casa: CasaDaLeitura, time: TimeDeTeste) => void][] = [
    ['nada falta', null, () => {}],
    ['inscrição que não existe', 'memory.identity.enrollment-missing', ({ env }, { destino }) => gravarDestino({ ...destino, inscricaoId: 'nao-existe' }, env)],
    ['inscrição revogada', 'memory.identity.enrollment-missing', (casa, time) => casa.mudarInscricao(time, { estado: 'revogada' })],
    ['inscrição pendente', 'memory.identity.enrollment-missing', (casa, time) => casa.mudarInscricao(time, { estado: 'pendente' })],
    ['arquivo das inscrições danificado', 'memory.identity.enrollment-missing', ({ env }) =>
      fs.writeFileSync(path.join(env.ORK_USUARIO_DIR!, 'rede-empresa.json'), '{')],
    ['conta de outro host', 'memory.identity.host-mismatch', (casa, time) =>
      casa.mudarInscricao(time, { maestroRef: { forja: 'github', host: 'github.exemplo.invalid', accountId: 42 } })],
    ['conta de outra forja', 'memory.identity.host-mismatch', (casa, time) =>
      casa.mudarInscricao(time, { maestroRef: { forja: 'gitlab', host: 'github.com', accountId: 42 } })],
    ['sem a chave', 'memory.identity.key-missing', ({ time }) => fs.rmSync(path.join(time, ARQUIVO_DA_CHAVE))],
    ['chave com permissão aberta', 'memory.identity.key-invalid', ({ time }) => fs.chmodSync(path.join(time, ARQUIVO_DA_CHAVE), 0o644)],
    ['chave danificada', 'memory.identity.key-invalid', ({ time }) => fs.writeFileSync(path.join(time, ARQUIVO_DA_CHAVE), 'x')],
  ];
  for (const [nome, motivo, estragar] of LOCAIS) await comCasaDaLeitura((casa) => {
    const { env, times: [time], projeto } = casa, { tenantId, timeId } = time.destino;
    casa.aprovar(time, '2026-12-30T10:00:00Z');
    estragar(casa, time);
    const situacoes = situacaoDosTimes({ raiz: projeto.dir, manifesto: projeto.carregado.manifesto }, env);
    assert.deepEqual(situacoes.map((s) => [s.destino.timeId, s.noProjeto, s.motivo]), [[timeId, true, motivo]], nome);
    assert.deepEqual(chamadasDe(casa), [0], nome);
    const lida = casa.ler(), leu = motivo === null ? 1 : 0;
    assert.deepEqual(lida.times, [{ tenantId, timeId, motivo, total: leu, naoConferem: 0, comSegredo: 0 }], nome);
    assert.deepEqual([lida.memorias.length, lida.faltas, chamadasDe(casa)], [leu, [], [leu]], nome);
  });

  // O que não é do projeto não vira falta: a leitura não fala no time nem grava nada.
  const FORA: [string, (casa: CasaDaLeitura, time: TimeDeTeste) => void, number][] = [
    ['a inscrição não inclui o projeto', (casa, time) => casa.mudarInscricao(time, { projetos: [{ ...DO_PROJETO, caminho: 'time/outro' }] }), 1],
    ['nem inclui, nem está ativa', (casa, time) => casa.mudarInscricao(time, { projetos: [{ ...DO_PROJETO, caminho: 'time/outro' }], estado: 'revogada' }), 1],
    ['o projeto não tem origin', ({ projeto }) => { exec('git', ['remote', 'remove', 'origin'], projeto.dir); }, 1],
    ['nenhum time configurado', ({ env }) => fs.rmSync(path.join(env.ORK_USUARIO_DIR!, ARQUIVO_DOS_DESTINOS)), 0],
  ];
  for (const [nome, mudar, configurados] of FORA) await comCasaDaLeitura((casa) => {
    const { env, time: pastaDoTime, times: [time], projeto } = casa;
    casa.aprovar(time, '2026-12-30T10:00:00Z');
    mudar(casa, time);
    const antes = foto(pastaDoTime), lida = casa.ler();
    assert.deepEqual([lida.memorias, lida.times, lida.faltas, lida.guardada, chamadasDe(casa)], [[], [], [], true, [0]], nome);
    assert.deepEqual(foto(pastaDoTime), antes, nome);
    assert.deepEqual(situacaoDosTimes({ raiz: projeto.dir, manifesto: projeto.carregado.manifesto }, env).map((s) => [s.noProjeto, s.motivo]),
      Array(configurados).fill([false, null]), nome);
  });

  await comCasaDaLeitura((casa) => {
    const { env, times, projeto } = casa, [outro, exemplo] = times;
    casa.aprovar(outro, '2026-12-30T10:00:00Z', { title: 'do outro' });
    casa.aprovar(exemplo, '2026-12-30T11:00:00Z', { title: 'do exemplo' });
    const motivos = () => { const l = casa.ler(); return [titulos(l.memorias), l.times.map((t) => [t.motivo, t.total])]; };
    assert.deepEqual(motivos(), [['do exemplo', 'do outro'], [[null, 1], [null, 1]]]);

    // Cada recusa da página, as de versão antiga e uma que o `ork` não conhece. O outro time continua entrando.
    const recusas = new Set([...RECUSAS_DO_PEDIDO.map((r) => r.motivo.replace('*', 'unavailable')), 'memory.instance.undeclared', 'memory.motivo.novo']);
    assert.ok(recusas.size > 15);
    for (const motivo of recusas) {
      exemplo.orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
      assert.deepEqual(motivos(), [['do outro'], [[null, 1], [motivo, 0]]], motivo);
    }
    // Falhas do transporte e da conexão. Sem a conexão, o orkmind não é chamado.
    const conexao = path.join(env.ORK_USUARIO_DIR!, 'segredos', exemplo.destino.segredo), chamadas = chamadasDe(casa);
    exemplo.orkmind.reagir({ padrao: { faz: 'responde', texto: 'nada\n', codigo: 0 } });
    assert.deepEqual(motivos(), [['do outro'], [[null, 1], ['memory.transport.invalid', 0]]]);
    fs.renameSync(conexao, `${conexao}.fora`);
    assert.deepEqual(motivos(), [['do outro'], [[null, 1], ['memory.configuration.missing', 0]]]);
    assert.deepEqual(chamadasDe(casa), [chamadas[0] + 2, chamadas[1] + 1]);
    fs.renameSync(`${conexao}.fora`, conexao);
    exemplo.orkmind.reagir({ padrao: { faz: 'atende' } });
    fs.renameSync(exemplo.destino.orkmind, `${exemplo.destino.orkmind}.fora`);
    assert.deepEqual(motivos(), [['do outro'], [[null, 1], ['memory.transport.unavailable', 0]]]);
    fs.renameSync(`${exemplo.destino.orkmind}.fora`, exemplo.destino.orkmind);

    // Um erro que o `ork` não previu não mostra a mensagem dele.
    const comErro: typeof enviarAoOrkmind = (bytes, destino, opcoes) => {
      if (destino.timeId === outro.destino.timeId) throw new Error(`EIO: memory.x em ${casa.pasta}`);
      return enviarAoOrkmind(bytes, destino, opcoes);
    };
    const imprevista = casa.ler({ enviar: comErro });
    assert.deepEqual([titulos(imprevista.memorias), imprevista.times.map((t) => t.motivo)], [['do exemplo'], ['memory.list.unexpected', null]]);
    assert.ok(!JSON.stringify(imprevista).includes(casa.pasta));

    // A recusa que sai do estado da instância: a chave nova não está cadastrada nela.
    trocarChaveDaMaquina(env);
    assert.deepEqual(motivos(), [[], [['memory.identity.machine-unknown', 0], ['memory.identity.machine-unknown', 0]]]);

    // O arquivo de destinos danificado é uma falta só, sem time.
    const antes = chamadasDe(casa);
    fs.writeFileSync(path.join(env.ORK_USUARIO_DIR!, ARQUIVO_DOS_DESTINOS), '{');
    const lida = casa.ler();
    assert.deepEqual([lida.memorias, lida.times, lida.faltas, chamadasDe(casa)], [[], [], ['memory.destination.invalid'], antes]);
    assert.throws(() => situacaoDosTimes({ raiz: projeto.dir, manifesto: projeto.carregado.manifesto }, env), /^Error: memory\.destination\.invalid$/);
  }, DOIS);
});

test('RM121F6A-LEITURA conferida: a memória com um campo que não confere fica fora sozinha, e as outras da resposta entram', () => comCasaDaLeitura((casa) => {
  const { times: [time], maquina } = casa, publicKey = chavePublicaDaMaquina(maquina.chave);
  const primeira = casa.aprovar(time, '2026-12-30T12:00:00Z', { title: 'primeira' });
  const alvo = casa.aprovar(time, '2026-12-30T11:00:00Z', { title: 'alvo' }, DA_CASA);
  const ultima = casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'última' }, AUTOR);

  type Request = PedidoLido['request'];
  const comPayload = (campos: Partial<Request['payload']>): PedidoLido =>
    ({ ...alvo, request: { ...alvo.request, payload: { ...alvo.request.payload, ...campos } } as Request });
  /** O pedido mudado e assinado de novo pela máquina do autor, com a evidência do documento novo. Só o campo mudado não confere. */
  const assinada = (mudancas: Partial<Request>): PedidoLido => {
    const { signature: _, ...resto } = { ...alvo.request, ...mudancas };
    const request = { ...resto, signature: sign(null, Buffer.from(textoAssinado(resto), 'utf8'), maquina.chave).toString('base64') } as Request;
    const evidence = { ...alvo.decision!.evidence!, sha256: digest(documentoDoPr(request.payload, hashDoPedido(request))) };
    return { ...alvo, request, decision: { ...alvo.decision!, evidence } };
  };
  const { payload } = alvo.request, decisao = alvo.decision!;

  // Cada linha muda um campo do alvo. As três primeiras são os pares que passam.
  const LINHAS: [string, PedidoLido, boolean][] = [
    ['sem mudança', alvo, true],
    ['assinada de novo, igual', assinada({}), true],
    ['outro texto, assinado e com a evidência dele', assinada({ payload: { ...payload, content: 'Outro texto.' } } as Partial<Request>), true],
    ['conteúdo', comPayload({ content: 'Outro texto.' }), false],
    ['título', comPayload({ title: 'Outro título' }), false],
    ['contexto', comPayload({ context: { kind: 'system', id: 'sistema-exemplo' } }), false],
    ['assinatura', { ...alvo, request: { ...alvo.request, signature: primeira.request.signature } }, false],
    ['chave de outra máquina', { ...alvo, public_key: primeira.public_key }, false],
    ['machine_id de outra máquina, com a assinatura desta', assinada({ machine_id: primeira.request.machine_id,
      payload: { ...payload, author: { ...payload.author, machine_id: primeira.request.machine_id } } } as Partial<Request>), false],
    ['tenant', assinada({ tenant_id: 'outra-empresa', payload: { ...payload, tenant_id: 'outra-empresa' } } as Partial<Request>), false],
    ['time', assinada({ team_id: 'outro-time', payload: { ...payload, team_id: 'outro-time' } } as Partial<Request>), false],
    ['importância que não foi pedida', assinada({ payload: { ...payload, importance: 'important' } } as Partial<Request>), false],
    ['importância que não foi pedida, sem evidência',
      { ...assinada({ payload: { ...payload, importance: 'low' } } as Partial<Request>), decision: { ...decisao, evidence: null } }, false],
    ['evidência de outro documento', { ...alvo, decision: { ...decisao, evidence: primeira.decision!.evidence } }, false],
    ['sem a evidência', { ...alvo, decision: { ...decisao, evidence: null } }, false],
    ['outro texto, assinado e com a evidência antiga',
      { ...assinada({ payload: { ...payload, content: 'Outro texto.' } } as Partial<Request>), decision: decisao }, false],
    ['só o estado', { ...alvo, status: 'refused' }, false],
    ['aguardando', { ...alvo, status: 'pending', decision: null }, false],
    ['recusada', { ...alvo, status: 'refused', decision: { ...decisao, reason: 'Não vale mais.', evidence: null } }, false],
  ];
  assert.equal(alvo.public_key, publicKey);
  for (const [nome, item, entra] of LINHAS) {
    const lida = casa.ler({ enviar: trocandoALista((items) => {
      assert.deepEqual(items, [primeira, alvo, ultima]);
      return [primeira, item, ultima];
    }) });
    assert.deepEqual(lida.memorias, entra ? [primeira, item, ultima] : [primeira, ultima], nome);
    assert.deepEqual(lida.times.map((t) => [t.motivo, t.total, t.naoConferem, t.comSegredo]), [[null, 3, entra ? 0 : 1, 0]], nome);
  }
}));

test('RM121F6A-LEITURA prazo: cada time tem até 15 segundos e todos juntos até 30, e quem não responde ou fica sem tempo não impede os outros', () => comCasaDaLeitura((casa) => {
  const nomes = casa.times.map((t) => t.destino.timeId);
  casa.times.forEach((t, i) => casa.aprovar(t, `2026-12-30T10:00:0${9 - i}Z`, { title: nomes[i] }));
  /** Uma leitura em que cada time demora o que a linha diz. `null` é o time que não responde: gasta o prazo inteiro dele. */
  const ler = (demoras: (number | null)[]) => {
    const prazos: number[] = [];
    const lida = casa.ler({ enviar: (bytes, destino, opcoes) => {
      const demora = demoras[prazos.length], prazo = opcoes!.prazoMs!;
      prazos.push(prazo);
      casa.andar(demora ?? prazo);
      return demora === null ? { tipo: 'falha', motivo: 'memory.transport.timeout' } : enviarAoOrkmind(bytes, destino, { ...opcoes, prazoMs: 60_000 });
    } });
    return { prazos, lidos: titulos(lida.memorias), semTempo: lida.times.filter((t) => t.motivo === 'memory.transport.timeout').map((t) => t.timeId),
      motivos: lida.times.filter((t) => t.motivo !== null).length };
  };
  const [a, b, c, d] = nomes;
  assert.deepEqual(ler([0, 0, 0, 0]), { prazos: [15_000, 15_000, 15_000, 15_000], lidos: nomes, semTempo: [], motivos: 0 });
  // O time que não responde não impede os seguintes, e o que sobra dos 30 segundos é o prazo do próximo.
  assert.deepEqual(ler([null, 1_000, 2_000, 0]), { prazos: [15_000, 15_000, 14_000, 12_000], lidos: [b, c, d], semTempo: [a], motivos: 1 });
  assert.deepEqual(ler([14_000, 15_000, null, 0]), { prazos: [15_000, 15_000, 1_000], lidos: [a, b], semTempo: [c, d], motivos: 2 });
  assert.deepEqual(ler([14_999, 15_000, 0, 1]), { prazos: [15_000, 15_000, 1, 1], lidos: nomes, semTempo: [], motivos: 0 });
  // Sem tempo nenhum, o time não é chamado.
  assert.deepEqual(ler([null, null, 0, 0]), { prazos: [15_000, 15_000], lidos: [], semTempo: nomes, motivos: 4 });

  // O prazo chega ao processo: com pouco tempo restante, o orkmind que não responde é encerrado pelo transporte.
  casa.times[1].orkmind.reagir({ padrao: { faz: 'cala' } });
  let enviados = 0;
  const lida = casa.ler({ enviar: (bytes, destino, opcoes) => {
    enviados += 1;
    if (enviados === 1) { casa.andar(29_700); return enviarAoOrkmind(bytes, destino, { ...opcoes, prazoMs: 60_000 }); }
    if (enviados === 2) return enviarAoOrkmind(bytes, destino, opcoes);
    return enviarAoOrkmind(bytes, destino, { ...opcoes, prazoMs: 60_000 });
  } });
  assert.deepEqual([titulos(lida.memorias), lida.times.map((t) => t.motivo)], [[a, c, d], [null, 'memory.transport.timeout', null, null]]);
}, ['time-a', 'time-b', 'time-c', 'time-d']));

test('RM121F6A-LEITURA guardado: o resultado de cada time fica em 0600, com hora, quantidades e motivo, e sem título, conteúdo nem pessoa', async () => {
  // Três memórias de 15.000 caracteres em dois times. A mais antiga, a única do segundo time, passa dos 40.000.
  await comCasaDaLeitura((casa) => {
    const { env, times } = casa, [outro, exemplo] = times, lidaEm = '2026-12-31T12:00:00.000Z', content = 'x'.repeat(15_000);
    casa.aprovar(outro, '2026-12-30T12:00:00Z', { content });
    casa.aprovar(outro, '2026-12-30T11:00:00Z', { content });
    casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { content });
    const umask = process.umask(0);
    let lida;
    try { lida = casa.ler(); } finally { process.umask(umask); }
    assert.deepEqual([lida.memorias.length, lida.entraram.length, lida.guardada, lida.lidaEm], [3, 2, true, lidaEm]);
    const esperados = [
      { contrato: 'ork.time-leitura/v1', tenantId: 'empresa-exemplo', timeId: 'outro-time', lidaEm, motivo: null, total: 2, entraram: 2, naoCouberam: 0, naoConferem: 0, comSegredo: 0 },
      { contrato: 'ork.time-leitura/v1', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', lidaEm, motivo: null, total: 1, entraram: 0, naoCouberam: 1, naoConferem: 0, comSegredo: 0 },
    ];
    times.forEach((t, i) => {
      const arquivo = arquivoGuardado(casa, t), { contrato: _, ...resultado } = esperados[i];
      assert.deepEqual([lerJson(arquivo), fs.statSync(arquivo).mode & 0o7777], [esperados[i], 0o600]);
      assert.deepEqual(leituraGuardada(t.destino, env), resultado);
    });
  }, DOIS);

  await comCasaDaLeitura((casa) => {
    const { env, times: [time] } = casa, { destino } = time, arquivo = arquivoGuardado(casa, time);
    const guardada = () => {
      const g = leituraGuardada(destino, env);
      return g && [g.motivo, g.total, g.entraram, g.naoCouberam, g.naoConferem, g.comSegredo];
    };
    assert.equal(guardada(), null);

    // Uma boa, uma que não confere, uma com segredo só no texto cru e uma com segredo só no texto escrito no bloco.
    const valor = 'v4l0r'.repeat(4), nome = ['sen', 'ha'].join('');
    const boa = casa.aprovar(time, '2026-12-30T12:00:00Z', { title: 'A que vale', content: 'Texto que ninguém grava.' });
    casa.aprovar(time, '2026-12-30T11:00:00Z', { title: 'trocada' });
    casa.aprovar(time, '2026-12-30T10:00:00Z', { content: `${nome}:\n"${valor}"` });
    casa.aprovar(time, '2026-12-30T09:30:00Z', { content: `${nome}: "${valor.slice(0, 10)}\u00a0${valor.slice(10)}"` });
    const trocada = trocandoALista((items) => items.map((m) => (m.request.payload.title === 'trocada'
      ? { ...m, request: { ...m.request, payload: { ...m.request.payload, title: 'adulterada' } } } as PedidoLido : m)), (n) => n + 2);
    const lida = casa.ler({ enviar: trocada });
    assert.deepEqual([lida.memorias, lida.entraram], [[boa], [boa]]);
    assert.deepEqual(guardada(), [null, 6, 1, 2, 1, 2]);
    // Nada além do que o contrato diz. O tenant e o time já estão no arquivo de destinos.
    assert.deepEqual(Object.keys(lerJson(arquivo)),
      ['contrato', 'tenantId', 'timeId', 'lidaEm', 'motivo', 'total', 'entraram', 'naoCouberam', 'naoConferem', 'comSegredo']);
    const texto = fs.readFileSync(arquivo, 'utf8');
    for (const privado of ['A que vale', 'Texto que ninguém', 'adulterada', valor.slice(0, 10), DA_CASA, AUTOR, hashDoPedido(boa.request), time.conexao]) {
      assert.ok(!texto.includes(privado), privado);
    }

    // A falha troca o resultado, com os números em 0. A leitura seguinte que dá certo o troca de novo.
    casa.andar(60_000);
    time.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
    casa.ler();
    assert.deepEqual([guardada(), leituraGuardada(destino, env)!.lidaEm], [['memory.access.forbidden', 0, 0, 0, 0, 0], '2026-12-31T12:01:00.000Z']);
    time.orkmind.reagir({ padrao: { faz: 'atende' } });
    casa.ler();
    assert.deepEqual(guardada(), [null, 4, 2, 0, 0, 2]);

    // Danificado, inseguro ou de outro time: vale como leitura que não aconteceu.
    const bom = fs.readFileSync(arquivo, 'utf8'), v = JSON.parse(bom) as Record<string, unknown>;
    const ESTRAGADOS: [string, unknown][] = [
      ['contrato', { ...v, contrato: 'ork.time-leitura/v2' }], ['outro time', { ...v, timeId: 'outro-time' }], ['outro tenant', { ...v, tenantId: 'outra' }],
      ['campo a mais', { ...v, titulo: 'x' }], ['campo a menos', (({ total: _, ...r }) => r)(v)], ['hora', { ...v, lidaEm: '31/12/2026' }],
      ['soma', { ...v, entraram: 3 }], ['negativo', { ...v, entraram: 5, naoCouberam: -1 }], ['texto no número', { ...v, total: '4' }],
      ['motivo com números', { ...v, motivo: 'memory.access.forbidden' }], ['motivo fora da forma', { ...v, motivo: 'texto livre', total: 0, entraram: 0, comSegredo: 0 }],
      ['nulo', null], ['lista', [v]],
    ];
    for (const [nomeDoCaso, estragado] of ESTRAGADOS) {
      fs.writeFileSync(arquivo, JSON.stringify(estragado));
      assert.equal(guardada(), null, nomeDoCaso);
    }
    for (const estragado of ['', '{', bom.slice(0, -5), `${bom.trimEnd()}${' '.repeat(5_000)}`]) {
      fs.writeFileSync(arquivo, estragado);
      assert.equal(guardada(), null, estragado.slice(0, 20));
    }
    fs.writeFileSync(arquivo, bom);
    assert.deepEqual(guardada(), [null, 4, 2, 0, 0, 2]);
    fs.chmodSync(arquivo, 0o644);
    assert.equal(guardada(), null);
    // A leitura seguinte troca o arquivo inseguro.
    casa.ler();
    assert.deepEqual([guardada(), fs.statSync(arquivo).mode & 0o7777], [[null, 4, 2, 0, 0, 2], 0o600]);
  });

  // Uma pasta com o nome do arquivo impede a troca. As memórias entram, o outro time é gravado, e a leitura diz que falhou.
  await comCasaDaLeitura((casa) => {
    const { env, times } = casa, [outro, exemplo] = times;
    casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'do outro' });
    casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'do exemplo' });
    fs.mkdirSync(path.join(arquivoGuardado(casa, outro), 'dentro'), { recursive: true });
    const lida = casa.ler();
    assert.deepEqual([titulos(lida.entraram), lida.times.map((t) => t.motivo), lida.guardada], [['do outro', 'do exemplo'], [null, null], false]);
    assert.deepEqual([leituraGuardada(outro.destino, env), leituraGuardada(exemplo.destino, env)?.entraram], [null, 1]);
    assert.ok(!fs.readdirSync(casa.time).some((n) => n.endsWith('.tmp')));
  }, DOIS);
});

test('RM121F6A-LEITURA trava: a leitura acontece fora da trava da thread e uma vez por despacho, também quando ele grava a baseline ou espera a vez', () => comCasaDaLeitura((casa) => {
  const { projeto, times: [time] } = casa, { carregado } = projeto;
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'a primeira' });

  casa.noProcesso(() => {
    // Durante a leitura, a trava não existe e uma resposta do dono é aceita. O GOAL de #Classic é o que pausa.
    // Um erro dentro de `lerTime` viraria motivo, então o que ela vê é conferido depois.
    const id = novaNoProjeto(casa, 'fora da trava', ITEM, 'classic'), trava = path.join(dirThread(projeto.dir, id), '.hitl.lock');
    const travada: boolean[] = [];
    const r = goal(casa, id, { lerTime: (o) => {
      travada.push(fs.existsSync(trava));
      aprovarSimulado(projeto.dir, id, 'GOAL');
      return casa.ler(o);
    } });
    assert.deepEqual([r.bloqueado, travada], [false, [false]], r.erro);
    assert.deepEqual(eventos(casa, id, 'human_gate').filter((e) => e.source === 'human').map((e) => e.estado), ['aprovado']);
    assert.ok(textoDoPrompt(r).includes('│ Título: a primeira'));
    // O par: com a trava tomada, a mesma resposta é recusada.
    comLockHitl(projeto.dir, id, () => assert.throws(() => aprovarSimulado(projeto.dir, id, 'GOAL'), /ocupado/));

    // Quem espera a vez tenta de novo com a mesma leitura. A vez é tomada durante a leitura, por outro pedido da thread.
    const disputada = novaNoProjeto(casa, 'espera a vez', ITEM);
    let leituras = 0, outro: ResultadoRun | undefined;
    const antes = chamadasDe(casa)[0];
    const semVez = goal(casa, disputada, { esperarMs: 1_500, lerTime: (o) => {
      leituras += 1;
      outro = goal(casa, disputada, { fase: 'PLAN', prompt: 'Outro pedido.' });
      return casa.ler(o);
    } });
    assert.equal(outro?.bloqueado, false, outro?.erro);
    assert.deepEqual([semVez.motivo, leituras, chamadasDe(casa)[0]], ['conducao.em-andamento', 1, antes + 1]);
    assert.equal(eventos(casa, disputada, 'conducao_recusada').length, 2, 'o pedido foi tentado duas vezes');
  });

  // Com a baseline gravada pelo despacho, o prompt é montado duas vezes, e a leitura é uma só.
  carregado.manifesto.verify.build = 'node -e "process.exit(0)"';
  carregado.manifesto.verify.test = 'node -e "process.exit(0)"';
  carregado.manifesto.runtime.sandbox = 'workspace-write';
  casa.noProcesso(() => {
    const codex = controllerSimulado(), id = novaNoProjeto(casa, 'com baseline', ITEM), dir = dirThread(projeto.dir, id);
    try {
      let leituras = 0;
      const r = goal(casa, id, { runtime: 'codex', model: 'modelo-SIMULADO', prompt: `${PEDIDO} FINALIZAR-SIMULADO`, lerTime: (o) => {
        leituras += 1;
        const lida = casa.ler(o);
        // Uma segunda leitura traria esta também.
        casa.aprovar(time, '2026-12-30T11:00:00Z', { title: 'a segunda' });
        return lida;
      } });
      assert.equal(r.bloqueado, false, r.erro);
      assert.equal(leituras, 1);
      const tipos = lerLedger(dir).map((e) => e.tipo), posicao = (tipo: string) => tipos.indexOf(tipo);
      assert.ok(posicao('baseline_recorded') >= 0 && posicao('baseline_recorded') < posicao('phase_dispatch'));
      const prompt = textoDoPrompt(r);
      assert.deepEqual([vezes(prompt, INICIO_DO_BLOCO), prompt.includes('│ Título: a primeira'), prompt.includes('a segunda')], [1, true, false]);
      assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.promptSha256, e.obrigatorias]), [[r.promptSha256, 1]]);
      assert.deepEqual(eventos(casa, id, 'phase_dispatch').map((e) => e.promptSha256), [r.promptSha256]);
      assert.deepEqual(titulos(casa.ler().memorias), ['a segunda', 'a primeira']);
    } finally {
      for (const e of lerLedger(dir)) {
        if (e.tipo !== 'phase_dispatch' || typeof e.controlador !== 'string') continue;
        try {
          const { vinculo, instancia } = JSON.parse(fs.readFileSync(path.join(e.controlador, 'launch.json'), 'utf8'));
          encerrarController(e.controlador, vinculo, instancia, 8000);
        } catch { /* a sessão simulada já terminou */ }
      }
      codex.restaurar();
      fs.rmSync(codex.dir, { recursive: true, force: true });
    }
  });
}));

test('RM121F6A-LEITURA vaga: quem espera a vaga da conta monta o prompt a cada tentativa, lê o time uma vez e grava um evento só, com o sha do despacho', () => comCasaDaLeitura((casa) => {
  const { projeto: { dir }, times: [time], thread: { id } } = casa;
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'A regra do time' });
  casa.noProcesso(() => {
    const claude = runtimePorConta('rm121-f6a-vaga');
    // A conta tem uma vaga, ocupada nas duas primeiras consultas e livre na terceira.
    let consultas = 0;
    const fonte = mock.method(sessoesContas, 'leiturasDosPerfis', (_raiz: string, _runtime: string, { ids = [] }: { ids?: string[] } = {}) => {
      consultas += 1;
      return new Map(ids.map((perfil) => [perfil, { perfil, vivas: consultas <= 2 ? ['sessao-de-outra-thread'] : [], completa: true, fontes: [] }]));
    });
    try {
      claude.conta(dir, 'com-limite');
      definirLimiteDoPerfil(dir, 'com-limite', 1);
      const antes = chamadasDe(casa)[0], r = goal(casa, id, { runtime: 'claude-bg', esperarMs: 60_000 });
      assert.equal(r.bloqueado, false, r.erro);
      assert.ok(r.sessionId);
      const quantos = (tipo: string): number => eventos(casa, id, tipo).length;
      assert.deepEqual([quantos('slot_refused'), quantos('phase_prompt_recorded'), quantos('phase_dispatch'), chamadasDe(casa)[0] - antes], [2, 3, 1, 1]);
      assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.promptSha256, e.obrigatorias]), [[r.promptSha256, 1]]);
      assert.deepEqual(eventos(casa, id, 'phase_dispatch').map((e) => e.promptSha256), [r.promptSha256]);
      assert.equal(vezes(textoDoPrompt(r), INICIO_DO_BLOCO), 1);
    } finally { fonte.mock.restore(); claude.restaurar(); }
  });
}));

test('RM121F6A-LEITURA repetido: o mesmo pedido com a sessão aberta devolve a sessão e, se a resposta do time mudou, recebe conducao.em-andamento', () => comCasaDaLeitura((casa) => {
  const { times: [time], thread: { id } } = casa;
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'a primeira' });
  casa.noProcesso((runtime) => {
    const primeiro = goal(casa, id);
    assert.equal(primeiro.bloqueado, false, primeiro.erro);
    assert.ok(primeiro.sessionId);

    // A resposta do time é a mesma: a sessão aberta atende.
    const igual = goal(casa, id);
    assert.deepEqual([igual.bloqueado, igual.idempotente, igual.sessionId, igual.promptSha256], [false, true, primeiro.sessionId, primeiro.promptSha256]);

    // Com outra memória aprovada, o texto é outro, e a sessão aberta não o recebeu.
    casa.aprovar(time, '2026-12-30T11:00:00Z', { title: 'a segunda' });
    const mudou = goal(casa, id);
    assert.deepEqual([mudou.bloqueado, mudou.motivo, mudou.sessionId], [true, 'conducao.em-andamento', null]);
    assert.notEqual(mudou.promptSha256, primeiro.promptSha256);
    assert.equal(mudou.conducao?.sessao, primeiro.sessionId);

    assert.deepEqual([runtime.chamadas().length, chamadasDe(casa)], [1, [3]], 'três leituras e uma sessão');
    assert.deepEqual(['phase_dispatch', 'despacho_idempotente', 'conducao_recusada', 'memory_team_read'].map((tipo) => eventos(casa, id, tipo).length), [1, 1, 1, 1]);
  });
}));

/** O que a leitura pelo item não pode mudar: as reservas locais e as do remoto. */
const reservasDe = ({ projeto }: CasaDaLeitura): string[] =>
  [projeto.dir, projeto.remoto!].map((dir) => exec('git', ['for-each-ref'], dir).stdout);

/** O ensaio e o despacho de um GOAL, com a conferência de que a reserva, o item e `thread.json` ficam como estavam. */
function recebe(casa: CasaDaLeitura, id: string): boolean {
  const { projeto } = casa, arquivo = caminhoThread(projeto.dir, id), antes = chamadasDe(casa)[0];
  const reservas = reservasDe(casa), thread = fs.readFileSync(arquivo, 'utf8');
  const ensaio = goal(casa, id, { dryRun: true });
  assert.deepEqual([ensaio.bloqueado, fs.readFileSync(arquivo, 'utf8')], [false, thread], ensaio.erro);
  const r = goal(casa, id);
  assert.equal(r.bloqueado, false, r.erro);
  assert.deepEqual([lerThread(projeto.dir, id).roadmap, reservasDe(casa)], [(JSON.parse(thread) as { roadmap?: string }).roadmap, reservas]);
  const prompt = textoDoPrompt(r), recebeu = prompt.includes('│ Título: A regra do time');
  assert.equal(textoDoPrompt(ensaio), prompt);
  assert.deepEqual([vezes(prompt, INICIO_DO_BLOCO), eventos(casa, id, 'memory_team_read').length, chamadasDe(casa)[0] - antes], recebeu ? [1, 1, 2] : [0, 0, 0]);
  return recebeu;
}

test('RM121F6A-LEITURA item: recebem as obrigatórias a thread criada com --roadmap e a que um item reservado aponta, e a thread e a reserva não mudam', () => comCasaDaLeitura((casa) => {
  const { projeto, thread, times: [time] } = casa;
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'A regra do time' });
  commitar(projeto.dir, 'docs/roadmap/RM-122-exemplo.md', '# RM-122\n', 'roadmap: RM-122');
  const ligada = novaNoProjeto(casa, 'ligada depois'), solta = novaNoProjeto(casa, 'sem item');

  casa.noProcesso(() => {
    assert.equal(recebe(casa, thread.id), true, 'com --roadmap');
    assert.equal(recebe(casa, solta), false, 'sem item');
    assert.equal(goal(casa, ligada, { dryRun: true }).obrigatoriasDoTime, undefined, 'antes da reserva');

    // A reserva é gravada no remoto de teste. A leitura usa só a cópia local dela.
    const origem = exec('git', ['remote', 'get-url', 'origin'], projeto.dir).stdout.trim();
    exec('git', ['remote', 'set-url', 'origin', projeto.remoto!], projeto.dir);
    pegarItem(projeto.dir, 'RM-122', { por: 'Pessoa de teste', maquina: 'maquina-de-teste', thread: ligada });
    exec('git', ['remote', 'set-url', 'origin', origem], projeto.dir);
    assert.equal(recebe(casa, ligada), true, 'pela reserva');
    assert.deepEqual([...reservasPorThread(projeto.dir)], [[ligada, 'RM-122']]);
    assert.deepEqual([thread.id, ligada].map((id) => lerThread(projeto.dir, id).roadmap ?? null), [ITEM, null]);
  });
}));

test('RM121F6A-LEITURA nome: recebe as obrigatórias a thread cujo nome cita um item que existe, com ou sem hífen, e ela não passa a ser do item', () => comCasaDaLeitura((casa) => {
  casa.aprovar(casa.times[0], '2026-12-30T10:00:00Z', { title: 'A regra do time' });
  const NOMES: [string, boolean][] = [
    ['rm121f6a', true], ['leitura da RM-121', true], ['rm999 e rm121', true],
    ['rm999', false], ['rm-1210', false], ['farm121', false], ['rm 121', false],
  ];
  casa.noProcesso(() => {
    for (const [nome, esperado] of NOMES) {
      const id = novaNoProjeto(casa, nome);
      assert.equal(recebe(casa, id), esperado, nome);
      assert.equal(lerThread(casa.projeto.dir, id).roadmap ?? null, null, nome);
    }
    assert.equal(reservasPorThread(casa.projeto.dir).size, 0);
  });
}));

test('RM121F6A-LEITURA identidade: pessoa ou máquina recusada pela instância e falta local de identidade não param o GOAL, que diz o motivo e sai sem memória', async () => {
  type Preparar = (casa: CasaDaLeitura, time: TimeDeTeste) => void;
  /** Muda o que a instância sabe da pessoa da casa. */
  const naInstancia = (mudar: (estado: ReturnType<TimeDeTeste['orkmind']['estado']>) => void): Preparar => (_, { orkmind }) => {
    const estado = orkmind.estado();
    mudar(estado);
    orkmind.gravarEstado(estado);
  };
  const recusa = (motivo: string): Preparar => (_, { orkmind }) => orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
  const daCasa = <T extends { person_id: string }>(lista: T[]): T => lista.find((v) => v.person_id === DA_CASA)!;
  const chave = ({ time }: CasaDaLeitura): string => path.join(time, ARQUIVO_DA_CHAVE);

  // O motivo, o que muda e quantas vezes o orkmind é chamado.
  const CASOS: [string, string | null, Preparar, number][] = [
    ['nada muda', null, () => {}, 1],
    ['pessoa desconhecida', 'memory.identity.person-unknown', naInstancia((e) => {
      e.members = e.members.filter((v) => v.person_id !== DA_CASA);
      e.machines = e.machines.filter((v) => v.person_id !== DA_CASA);
    }), 1],
    ['pessoa sem vínculo ativo', 'memory.access.forbidden', naInstancia((e) => { daCasa(e.members).active = false; }), 1],
    ['máquina desconhecida', 'memory.identity.machine-unknown', naInstancia((e) => { daCasa(e.machines).machine_id = `ed25519:${'0'.repeat(64)}`; }), 1],
    ['máquina revogada', 'memory.identity.machine-revoked', naInstancia((e) => { daCasa(e.machines).revoked = true; }), 1],
    ['chave de outra máquina', 'memory.identity.signature-invalid', naInstancia((e) => {
      daCasa(e.machines).public_key = e.machines.find((v) => v.person_id === AUTOR)!.public_key;
    }), 1],
    ...['person-missing', 'machine-missing', 'signature-missing', 'person-mismatch'].map((m): [string, string, Preparar, number] =>
      [m, `memory.identity.${m}`, recusa(`memory.identity.${m}`), 1]),
    ['sem a inscrição', 'memory.identity.enrollment-missing', ({ env }, { destino }) => gravarDestino({ ...destino, inscricaoId: 'nao-existe' }, env), 0],
    ['inscrição revogada', 'memory.identity.enrollment-missing', (casa, time) => casa.mudarInscricao(time, { estado: 'revogada' }), 0],
    ['conta de outro host', 'memory.identity.host-mismatch', (casa, time) =>
      casa.mudarInscricao(time, { maestroRef: { forja: 'github', host: 'github.exemplo.invalid', accountId: 42 } }), 0],
    ['sem a chave', 'memory.identity.key-missing', (casa) => fs.rmSync(chave(casa)), 0],
    ['chave com permissão aberta', 'memory.identity.key-invalid', (casa) => fs.chmodSync(chave(casa), 0o644), 0],
  ];
  for (const [nome, motivo, preparar, chamadas] of CASOS) await comCasaDaLeitura((casa) => {
    const { times: [time], thread: { id } } = casa;
    casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'A regra do time', content: 'O texto da regra.' });
    preparar(casa, time);
    casa.noProcesso((runtime) => {
      const r = goal(casa, id), prompt = textoDoPrompt(r), entrou = motivo === null;
      assert.deepEqual([r.bloqueado, !!r.sessionId, runtime.chamadas().length, chamadasDe(casa)], [false, true, 1, [chamadas]], `${nome}: ${r.erro}`);
      assert.deepEqual([prompt.includes('A regra do time'), prompt.includes('O texto da regra.'), vezes(prompt, INICIO_DO_BLOCO)], [entrou, entrou, 1], nome);
      assert.equal(prompt.includes('As regras obrigatórias de 1 time não foram lidas'), !entrou, nome);
      const motivos = entrou ? [] : [{ motivo, times: 1 }];
      if (!entrou) assert.equal(vezes(prompt, `(${motivo})`), 1, nome);
      assert.deepEqual([r.obrigatoriasDoTime?.obrigatorias, r.obrigatoriasDoTime?.motivos], [entrou ? 1 : 0, motivos], nome);
      assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.obrigatorias, e.motivos]), [[entrou ? 1 : 0, motivos]], nome);
    });
  });
});

test('RM121F6A-LEITURA regravado: com memória fora pelos 96 KiB, o prompt, o evento e o resultado guardado dizem as mesmas quantidades', () => comCasaDaLeitura((casa) => {
  const { env, times: [time] } = casa, lidaEm = '2026-12-31T12:00:00.000Z', arquivo = arquivoGuardado(casa, time);
  // 5.000 letras acentuadas são 5.000 caracteres e 10.000 bytes.
  for (const hora of [10, 11, 12, 13]) casa.aprovar(time, `2026-12-30T${hora}:00:00Z`, { content: 'é'.repeat(5_000) });
  // Os dois primeiros limites aceitam as quatro, e é isso que a leitura guarda.
  assert.equal(casa.ler().entraram.length, 4);
  const guardado = () => { const g = leituraGuardada(time.destino, env); return g && [g.lidaEm, g.motivo, g.total, g.entraram, g.naoCouberam]; };
  assert.deepEqual(guardado(), [lidaEm, null, 4, 4, 0]);

  casa.noProcesso(() => {
    const PEDIDOS: [string, string, number][] = [['longo', 'x'.repeat(64 * 1024), 2], ['curto', PEDIDO, 4]];
    for (const [nome, prompt, entram] of PEDIDOS) for (const dryRun of [true, false]) {
      const caso = `${nome}${dryRun ? ', no ensaio' : ''}`, id = novaNoProjeto(casa, `${nome} ${dryRun}`, ITEM), fora = 4 - entram;
      fs.rmSync(arquivo);
      const r = goal(casa, id, { prompt, dryRun, lerTime: (o) => casa.ler(o) }), texto = textoDoPrompt(r);
      assert.equal(r.bloqueado, false, r.erro);
      assert.ok(Buffer.byteLength(texto) <= 98_304, caso);
      assert.deepEqual([...texto.matchAll(/^Regra obrigatória \d de (\d)$/gm)].map((m) => Number(m[1])), Array(entram).fill(entram), caso);
      const naoCouberam = [...texto.matchAll(/^(\d) regras obrigatórias do time não couberam neste texto/gm)].map((m) => Number(m[1]));
      assert.deepEqual(naoCouberam, fora ? [fora] : [], caso);
      assert.deepEqual([r.obrigatoriasDoTime?.obrigatorias, r.obrigatoriasDoTime?.naoCouberam, r.obrigatoriasDoTime?.guardada], [entram, fora, true], caso);
      // A hora é a da leitura, e não a da segunda gravação.
      assert.deepEqual(guardado(), [lidaEm, null, 4, entram, fora], caso);
      assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.obrigatorias, e.naoCouberam, (e.hashes as string[]).length]),
        dryRun ? [] : [[entram, fora, entram]], caso);
    }
  });
}));

test('RM121F6A-LEITURA imprevisto: um erro que o ork não previu vira memory.list.unexpected, sem a mensagem, e o GOAL sai com o que os outros times deram', () => comCasaDaLeitura((casa) => {
  const { env, projeto, times } = casa, [outro, exemplo] = times, segredo = `/caminho/${randomUUID()}`, MOTIVO = 'memory.list.unexpected';
  casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'do outro' });
  casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'do exemplo' });
  const falhar = (): never => { throw new Error(`EIO: i/o error, open '${segredo}'`); };
  const semOPrimeiro = (o: OpcoesDaLeitura) => casa.ler({ ...o, enviar: (bytes, destino, opcoes) =>
    (destino.timeId === outro.destino.timeId ? falhar() : enviarAoOrkmind(bytes, destino, opcoes)) });

  casa.noProcesso((runtime) => {
    // O que o caso muda, os títulos que entram e a falta: quantos times foram pedidos e quantos têm o motivo.
    const CASOS: [string, OpcoesRun['lerTime'], string[], number, number][] = [
      ['um time', semOPrimeiro, ['do exemplo'], 2, 1],
      ['a leitura inteira', falhar, [], 0, 0],
    ];
    for (const [nome, lerTime, entram, lidos, comMotivo] of CASOS) {
      const id = novaNoProjeto(casa, nome, ITEM), antes = runtime.chamadas().length, r = goal(casa, id, { lerTime });
      assert.deepEqual([r.bloqueado, !!r.sessionId, runtime.chamadas().length], [false, true, antes + 1], `${nome}: ${r.erro}`);
      const prompt = textoDoPrompt(r);
      assert.deepEqual([...prompt.matchAll(/^│ Título: (.*)$/gm)].map((m) => m[1]), entram, nome);
      assert.deepEqual([vezes(prompt, INICIO_DO_BLOCO), vezes(prompt, `(${MOTIVO})`)], [1, 1], nome);
      assert.ok(prompt.includes(`${comMotivo ? 'As regras obrigatórias de 1 time' : 'As regras obrigatórias do time'} não foram lidas (${MOTIVO})`), nome);
      const motivos = [{ motivo: MOTIVO, times: comMotivo }], dito = [lidos, entram.length, motivos], doDespacho = r.obrigatoriasDoTime!;
      assert.deepEqual([doDespacho.times, doDespacho.obrigatorias, doDespacho.motivos], dito, nome);
      assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.times, e.obrigatorias, e.motivos]), [dito], nome);
      // A mensagem do sistema não sai em lugar nenhum.
      const ledger = fs.readFileSync(path.join(dirThread(projeto.dir, id), 'ledger.jsonl'), 'utf8');
      for (const texto of [prompt, JSON.stringify(r), ledger, fs.readFileSync(arquivoGuardado(casa, outro), 'utf8')]) {
        assert.ok(!texto.includes(segredo) && !texto.includes('EIO'), nome);
      }
      // A leitura que falhou inteira não guarda nada, então fica a anterior.
      assert.deepEqual(times.map((t) => { const g = leituraGuardada(t.destino, env)!; return [g.motivo, g.total, g.entraram]; }), [[MOTIVO, 0, 0], [null, 1, 1]], nome);
    }
  });
}, DOIS));

/** O `ork` de verdade, neste processo e em português. Roda dentro de `noProcesso`. Devolve o código e o que saiu, também no erro. */
function orkAqui({ projeto }: CasaDaLeitura, ...args: string[]): { codigo: number; saida: string } {
  const cwd = process.cwd(), antes = process.env.LC_ALL, linhas: string[] = [];
  const guardar = (texto: unknown = ''): void => { linhas.push(String(texto)); };
  const saidas = [mock.method(console, 'log', guardar), mock.method(console, 'error', guardar)];
  try {
    process.chdir(projeto.dir);
    process.env.LC_ALL = 'pt_BR.UTF-8';
    return { codigo: comCredencialSimulada(() => main(args)), saida: linhas.join('\n') };
  } finally {
    process.chdir(cwd);
    if (antes === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = antes;
    for (const saida of saidas) saida.mock.restore();
  }
}

test('RM121F6A-LEITURA projeto: o GOAL lê só os times cuja inscrição inclui o projeto, na ordem da página, e o status diz quais estão fora', () => comCasaDaLeitura((casa) => {
  const { times } = casa, [outro, exemplo, fora] = times, DE_FORA = [{ ...DO_PROJETO, caminho: 'time/outro' }];
  casa.mudarInscricao(fora, { projetos: DE_FORA });
  // As dos dois times se misturam pela hora da aprovação. A mais nova de todas é do time que está fora.
  casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'antiga do exemplo' });
  casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'do outro' });
  casa.aprovar(exemplo, '2026-12-30T12:00:00Z', { title: 'nova do exemplo' });
  casa.aprovar(fora, '2026-12-30T13:00:00Z', { title: 'de fora' });
  const noPrompt = (r: ResultadoRun): string[] => [...textoDoPrompt(r).matchAll(/^│ Título: (.*)$/gm)].map((m) => m[1]);
  const situacao = (): [string, boolean, boolean][] => {
    const r = orkAqui(casa, 'memory', 'status', '--json');
    assert.equal(r.codigo, 0, r.saida);
    const { time } = JSON.parse(r.saida) as { time: { times: { timeId: string; noProjeto: boolean; ultimaLeitura: unknown }[] } };
    return time.times.map((t) => [t.timeId, t.noProjeto, t.ultimaLeitura !== null]);
  };
  const ditos = (): number[] => {
    const { saida } = orkAqui(casa, 'memory', 'status');
    return ['inclui este projeto', 'não inclui este projeto, e o GOAL daqui não lê este time'].map((frase) => vezes(saida, `a inscrição do time ${frase}`));
  };

  casa.noProcesso(() => {
    const r = goal(casa, casa.thread.id);
    assert.equal(r.bloqueado, false, r.erro);
    assert.deepEqual([noPrompt(r), chamadasDe(casa)], [['nova do exemplo', 'do outro', 'antiga do exemplo'], [1, 1, 0]]);
    assert.deepEqual([r.obrigatoriasDoTime?.times, r.obrigatoriasDoTime?.obrigatorias, r.obrigatoriasDoTime?.motivos], [2, 3, []]);
    assert.deepEqual(eventos(casa, casa.thread.id, 'memory_team_read').map((e) => [e.times, e.obrigatorias]), [[2, 3]]);
    assert.deepEqual([situacao(), ditos()], [[['outro-time', true, true], ['time-exemplo', true, true], ['um-de-fora', false, false]], [2, 1]]);

    // Fora de todas as inscrições, o GOAL não fala no time, e nada é lido, nem com `--sondar`.
    for (const time of [outro, exemplo]) casa.mudarInscricao(time, { projetos: DE_FORA });
    const id = novaNoProjeto(casa, 'fora de todas', ITEM), semTime = goal(casa, id);
    assert.equal(semTime.bloqueado, false, semTime.erro);
    assert.deepEqual([vezes(textoDoPrompt(semTime), INICIO_DO_BLOCO), semTime.obrigatoriasDoTime, eventos(casa, id, 'memory_team_read')], [0, undefined, []]);
    assert.equal(orkAqui(casa, 'memory', 'status', '--sondar').codigo, 0);
    assert.deepEqual([chamadasDe(casa), situacao().map((t) => t[1]), ditos()], [[1, 1, 0], [false, false, false], [0, 3]]);
  });
}, [...DOIS, 'um-de-fora']));

test('RM121F6A-LEITURA segredo: a conexão e a senha não saem em lugar nenhum, com a leitura aceita, recusada, com falha ou com uma resposta que as repete', () => comCasaDaLeitura((casa) => {
  const { env, projeto, times: [time] } = casa, { orkmind, conexao } = time, senha = decodeURIComponent(new URL(conexao).password);
  assert.ok(senha.length > 20 && conexao.includes(senha));
  const usuario = env.ORK_USUARIO_DIR!, segredos = path.join(usuario, 'segredos');
  /** O texto de todo arquivo da pasta, menos os da pasta dos segredos. */
  const arquivos = (pasta: string): [string, string][] => fs.readdirSync(pasta, { withFileTypes: true }).flatMap((e): [string, string][] => {
    const caminho = path.join(pasta, e.name);
    if (e.isDirectory()) return caminho === segredos ? [] : arquivos(caminho);
    return e.isFile() ? [[caminho, fs.readFileSync(caminho, 'utf8')]] : [];
  });
  const recusada = (motivo: string): string => `${JSON.stringify({ schema: 'orkmind.team-memory-operation/v1', state: 'refused', error: motivo })}\n`;
  const responde = (texto: string, codigo: number, erro?: string) => () => orkmind.reagir({ padrao: { faz: 'responde', texto, codigo, erro } });
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'A regra do time' });
  ajustarManifesto(projeto, /max_parallel_threads: \d+/, 'max_parallel_threads: 99');
  const certo = orkmind.estado();
  /** Uma memória aprovada que repete o trecho no conteúdo. O resto da resposta está certo. */
  const naMemoria = (trecho: string) => () => { casa.aprovar(time, '2026-12-30T11:00:00Z', { title: 'Repete', content: `Use ${trecho} aqui.` }); };

  // O que a instância faz, o motivo e quantas regras entram.
  const CASOS: [string, string | null, number, () => void][] = [
    ['aceita', null, 1, () => {}],
    ['recusada', 'memory.access.forbidden', 0, () => orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } })],
    ['falha com a conexão no erro padrão', 'memory.transport.invalid', 0, responde(`falhou: ${conexao}\n`, 1, `falhou: ${conexao}\n`)],
    ['conexão no motivo', 'memory.transport.secret', 0, responde(recusada(`memory.instance.unavailable ${conexao}`), 1)],
    ['senha no motivo', 'memory.transport.secret', 0, responde(recusada(`memory.instance.unavailable ${senha}`), 1)],
    ['conexão numa memória', 'memory.transport.secret', 0, naMemoria(conexao)],
    ['senha numa memória', 'memory.transport.secret', 0, naMemoria(senha)],
    ['a mesma memória sem o trecho', null, 2, naMemoria('nada')],
  ];
  casa.noProcesso((runtime) => {
    for (const [nome, motivo, entram, preparar] of CASOS) {
      orkmind.gravarEstado(certo);
      orkmind.reagir({ padrao: { faz: 'atende' } });
      preparar();
      const id = novaNoProjeto(casa, nome, ITEM), r = goal(casa, id), prompt = textoDoPrompt(r);
      assert.equal(r.bloqueado, false, `${nome}: ${r.erro}`);
      const motivos = motivo === null ? [] : [{ motivo, times: 1 }];
      assert.deepEqual([r.obrigatoriasDoTime?.obrigatorias, r.obrigatoriasDoTime?.motivos], [entram, motivos], nome);
      assert.equal(prompt.includes('│ Título: A regra do time'), entram > 0, nome);

      const outra = novaNoProjeto(casa, `${nome}, no ensaio`, ITEM), comandos = [['phase', 'run', outra, 'GOAL', '--prompt', PEDIDO, '--dry-run'], ['memory', 'status', '--sondar'], ['memory', 'status', '--sondar', '--json'],
        ['memory', 'status'], ['memory', 'status', '--json'], ['doctor', '--json']];
      const saidas = comandos.map((args): [string, string] => [args.join(' '), orkAqui(casa, ...args).saida]);
      // Cada saída chegou ao time: sem isso, a busca passaria com a saída vazia.
      for (const [comando, saida] of saidas) {
        if (motivo !== null) assert.ok(saida.includes(motivo), `${nome}: ${comando}`);
        else if (comando.startsWith('memory')) assert.ok(saida.includes('time-exemplo'), `${nome}: ${comando}`);
      }
      const lugares: [string, string][] = [...saidas, ['prompt', prompt], ['resultado', JSON.stringify(r)], ['runtime', JSON.stringify(runtime.chamadas())],
        ['argumentos', JSON.stringify(orkmind.chamadas().map((c) => c.argv))], ['entradas', orkmind.entradas().join('\n')],
        ...arquivos(path.join(projeto.dir, '.orkastery')), ...arquivos(usuario)];
      for (const [onde, texto] of lugares) assert.ok(!texto.includes(conexao) && !texto.includes(senha), `${nome}: ${onde}`);
      assert.ok(lugares.some(([onde]) => onde.endsWith('ledger.jsonl')) && lugares.some(([onde]) => path.basename(onde).startsWith('leitura-')));
    }
    // O processo do orkmind recebe a conexão, e só pelo ambiente.
    assert.ok(orkmind.chamadas().every((c) => c.env.ORKMIND_TEAM_DATABASE_URL === conexao));
  });
}));
