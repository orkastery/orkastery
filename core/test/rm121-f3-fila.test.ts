/**
 * RM-121 F3: a fila de envios ao time. Nenhum caso fala com banco ou `orkmind` reais, nem usa a casa do usuário.
 * Processo filho roda por `node -e` sobre o módulo compilado.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { InjecaoDoAcessoRelativo, operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { canonical, digest } from '../src/company-brain-contract';
import { criarServidorMcp } from '../src/mcp-server';
import { gravarConfigDaRede } from '../src/rede-adesao';
import { AdesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { ACOES_DO_TIME, executarCliDoTime } from '../src/team-cli';
import { emitirProva } from '../src/team-confirmation-proof';
import {
  OpcoesDaEntrega, conferirIdentidade, descartarItem, enfileirarMemoria, entregarFila, perfilGuardado, reenviarItem, reenviarTodos,
  refazerItem,
} from '../src/team-delivery';
import { DestinoDoTime, gravarDestino } from '../src/team-destination';
import {
  LIMITE_DO_PEDIDO_EM_BYTES, PedidoIdentificado, RECUSAS_DO_PEDIDO, chavePublicaDaMaquina, hashDoPedido, machineIdDaChavePublica, montarPedido,
} from '../src/team-identity-contract';
import { criarChaveDaMaquina, trocarChaveDaMaquina } from '../src/team-identity-machine';
import {
  EstadoDoItem, IDADE_DO_TEMPORARIO_MS, PedidoDeMemoria, gravarEstado, gravarPedido, lerItem, limparFila, listarFila, removerItem,
} from '../src/team-queue';
import { OpcoesDoTransporte, RespostaDoOrkmind, enviarAoOrkmind } from '../src/team-transport';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import { noPath } from '../src/util';
import { projetoTemporario } from './apoio';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { api, cliFalsa, http, login, ok } from './forja-cli-falsa';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const corpus = JSON.parse(fs.readFileSync(path.join(raiz, 'core/test/fixtures/team-identity-v1.json'), 'utf8')) as { examples: Valor };
const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const jaExiste = (e: unknown) => (e as NodeJS.ErrnoException).code === 'EEXIST';

const catalogo = [['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'], ['team', 'time-exemplo']]
  .map(([kind, id]) => ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: 'empresa-exemplo', id, kind, title: id }));
const { privateKey: chave } = generateKeyPairSync('ed25519');
const maquina = { machineId: machineIdDaChavePublica(chavePublicaDaMaquina(chave)), chave };

/** Um envio de memória assinado, com `request_id` novo. */
function envio(minuto = 10): PedidoDeMemoria {
  const personId = 'github:github.com/42';
  const pedido = montarPedido({
    requestId: randomUUID(), tenantId: 'empresa-exemplo', teamId: 'time-exemplo', personId, maquina,
    hora: new Date(Date.UTC(2026, 11, 28, 12, minuto)), operacao: 'memory.submit', catalogo,
    registro: { ...corpus.examples.memory_submit.payload, author: { person_id: personId, machine_id: maquina.machineId, profile: 'builder' } },
  });
  assert.equal(pedido.operation, 'memory.submit');
  return pedido as PedidoDeMemoria;
}

const comEstado = (mudancas: Partial<EstadoDoItem> = {}): EstadoDoItem => ({
  tentativas: 1, ultimoMotivo: 'memory.instance.unavailable', ultimaTentativaEm: '2026-12-28T12:11:00.000Z',
  proximaTentativaEm: '2026-12-28T12:12:00.000Z', incerta: true, esperaBuilder: false, substituto: null, ...mudancas,
});

/** Pasta do usuário só deste caso, removida no fim. */
interface Casa { env: NodeJS.ProcessEnv; pasta: string; time: string; fila: string; estado: string }
async function comCasa(executar: (casa: Casa) => void | Promise<void>): Promise<void> {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f3-')));
  const time = path.join(pasta, 'time');
  try { await executar({ env: { ORK_USUARIO_DIR: pasta }, pasta, time, fila: path.join(time, 'fila'), estado: path.join(time, 'estado') }); }
  finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

const idsDe = (env: NodeJS.ProcessEnv) => listarFila(env).map((item) => item.requestId);
const arquivoDe = (pasta: string, pedido: PedidoDeMemoria) => path.join(pasta, `${pedido.request_id}.json`);
const semHardLink: InjecaoDoAcessoRelativo = {
  arquivos: { ...operacoesDeArquivoNoNode, ligar: () => { throw Object.assign(new Error('sem hard link'), { code: 'EPERM' }); } },
};

/** Nome, tipo, modo, inode, data e conteúdo de tudo o que há na pasta. */
const foto = (pasta: string): unknown[] => fs.readdirSync(pasta).sort().flatMap((nome) => {
  const caminho = path.join(pasta, nome), st = fs.lstatSync(caminho);
  const conteudo = st.isFile() ? fs.readFileSync(caminho).toString('base64') : st.isSymbolicLink() ? fs.readlinkSync(caminho) : '';
  return [[caminho, st.mode, st.ino, st.mtimeMs, conteudo], ...(st.isDirectory() ? foto(caminho) : [])];
});

test('RM121F3-FILA queda: SIGKILL antes do fsync ou do nome final não deixa pedido, e depois dele o pedido está inteiro', () => comCasa(({ env, fila }) => {
  // O disco do filho encerra o próprio processo no ponto pedido. As pastas já existem: o primeiro fsync é o do pedido.
  const roteiro = `
    const { gravarPedido } = require(process.argv[1]);
    const { operacoesDeArquivoNoNode: disco } = require(process.argv[2]);
    const [, , , ponto, pedido, pasta] = process.argv;
    const cair = () => process.kill(process.pid, 'SIGKILL');
    const semLink = ponto.endsWith('rename');
    const arquivos = { ...disco,
      sincronizar: (fd) => { if (ponto === 'antes do fsync') cair(); disco.sincronizar(fd); },
      ligar: (de, para) => {
        if (semLink) throw Object.assign(new Error('sem hard link'), { code: 'EPERM' });
        if (ponto === 'antes do link') cair();
        disco.ligar(de, para);
        if (ponto === 'depois do link') cair();
      },
      renomear: (de, para) => {
        if (ponto === 'antes do rename') cair();
        disco.renomear(de, para);
        if (ponto === 'depois do rename') cair();
      } };
    gravarPedido(JSON.parse(pedido), { ORK_USUARIO_DIR: pasta }, { arquivos });
    process.stdout.write('gravou');`;
  const gravarNoFilho = (ponto: string, pedido: PedidoDeMemoria) => spawnSync(process.execPath, ['-e', roteiro,
    require.resolve('../src/team-queue'), require.resolve('../src/acesso-diretorio-validado'), ponto, JSON.stringify(pedido), env.ORK_USUARIO_DIR!],
  { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGTERM' });

  const anteriores = [envio(1), envio(2)];
  for (const pedido of anteriores) gravarPedido(pedido, env);
  const inteiros = () => {
    for (const pedido of anteriores) assert.deepEqual(fs.readFileSync(arquivoDe(fila, pedido), 'utf8'), canonical(pedido));
    assert.deepEqual(idsDe(env), anteriores.map((p) => p.request_id));
    assert.ok(listarFila(env).every((item) => item.pedido));
  };

  for (const ponto of ['antes do fsync', 'antes do link', 'antes do rename']) {
    const pedido = envio(3);
    const r = gravarNoFilho(ponto, pedido);
    assert.equal(r.signal, 'SIGKILL', `${ponto}: ${r.stderr}`);
    // O filho caiu com o temporário já escrito: foi mesmo no meio da gravação.
    assert.ok(fs.readdirSync(fila).some((n) => n.startsWith(`.${pedido.request_id}`) && n.endsWith('.tmp')), ponto);
    assert.ok(!fs.existsSync(arquivoDe(fila, pedido)), ponto);
    assert.equal(lerItem(pedido.request_id, env), null, ponto);
    inteiros();
  }
  for (const [i, ponto] of ['depois do link', 'depois do rename', 'nenhum'].entries()) {
    const pedido = envio(4 + i);
    const r = gravarNoFilho(ponto, pedido);
    if (ponto === 'nenhum') assert.equal(r.stdout, 'gravou', r.stderr);
    else assert.equal(r.signal, 'SIGKILL', `${ponto}: ${r.stderr}`);
    anteriores.push(pedido);
    inteiros();
  }
}));

test('RM121F3-FILA concorrente: dois processos gravando ao mesmo tempo deixam todos os pedidos legíveis e nenhum temporário', () => comCasa(async ({ env, pasta, fila }) => {
  const rodadas = 25;
  const roteiro = `
    const fs = require('node:fs'), path = require('node:path');
    const { gravarPedido, listarFila } = require(process.argv[1]);
    const [, , pasta, eu, outro] = process.argv;
    const pedidos = JSON.parse(fs.readFileSync(path.join(pasta, eu + '.json'), 'utf8'));
    const env = { ORK_USUARIO_DIR: path.join(pasta, 'casa') };
    let ilegiveis = 0;
    pedidos.forEach((pedido, i) => {
      // Os dois só começam a rodada quando ambos chegaram nela.
      fs.writeFileSync(path.join(pasta, eu + i), '');
      while (!fs.existsSync(path.join(pasta, outro + i)));
      gravarPedido(pedido, env);
      const itens = listarFila(env);
      ilegiveis += itens.filter((item) => !item.pedido).length;
      if (!itens.some((item) => item.requestId === pedido.request_id)) throw new Error('sumiu');
    });
    process.stdout.write(String(ilegiveis));`;
  const lotes = { a: Array.from({ length: rodadas }, () => envio()), b: Array.from({ length: rodadas }, () => envio()) };
  const processo = (eu: 'a' | 'b', outro: string) => new Promise<string>((resolver, rejeitar) => {
    const filho = spawn(process.execPath, ['-e', roteiro, require.resolve('../src/team-queue'), pasta, eu, outro],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' });
    let saida = '', erro = '';
    filho.stdout.on('data', (d) => { saida += d; });
    filho.stderr.on('data', (d) => { erro += d; });
    filho.on('error', rejeitar);
    filho.on('close', (codigo) => codigo === 0 ? resolver(saida) : rejeitar(new Error(`saiu ${codigo}: ${erro}`)));
  });
  for (const [nome, lote] of Object.entries(lotes)) fs.writeFileSync(path.join(pasta, `${nome}.json`), JSON.stringify(lote));
  assert.deepEqual(await Promise.all([processo('a', 'b'), processo('b', 'a')]), ['0', '0']);

  const daCasa = path.join(pasta, 'casa', 'time', 'fila');
  const todos = [...lotes.a, ...lotes.b];
  assert.deepEqual(fs.readdirSync(daCasa).sort(), todos.map((p) => `${p.request_id}.json`).sort());
  for (const pedido of todos) assert.equal(fs.readFileSync(arquivoDe(daCasa, pedido), 'utf8'), canonical(pedido));
  assert.equal(listarFila({ ORK_USUARIO_DIR: path.join(pasta, 'casa') }).filter((item) => item.pedido).length, todos.length);

  // O mesmo `request_id` não troca o que já está na fila, com e sem hard link.
  const pedido = envio();
  gravarPedido(pedido, env);
  const outro = { ...pedido, created_at: '2026-12-28T13:00:00Z' };
  for (const injecao of [{}, semHardLink]) assert.throws(() => gravarPedido(outro, env, injecao), jaExiste);
  assert.deepEqual(fs.readdirSync(fila), [`${pedido.request_id}.json`]);
  assert.equal(fs.readFileSync(arquivoDe(fila, pedido), 'utf8'), canonical(pedido));
}));

test('RM121F3-FILA ilegivel: o item continua no disco, aparece na lista depois dos legíveis e só sai por remoção', () => comCasa(({ env, fila, estado }) => {
  const [um, dois] = [envio(1), envio(2)];
  gravarPedido(dois, env);
  gravarPedido(um, env);
  const texto = canonical(um);
  const escrever = (conteudo: string | Buffer, modo = 0o600) => (caminho: string) => {
    fs.writeFileSync(caminho, conteudo);
    fs.chmodSync(caminho, modo);
  };
  const comId = (mudancas: Valor) => (caminho: string) =>
    escrever(canonical({ ...um, request_id: path.basename(caminho, '.json'), ...mudancas }))(caminho);
  const { identity_check: check } = corpus.examples;
  const casos: [string, (caminho: string) => void][] = [
    ['vazio', escrever('')], ['cortado', escrever(texto.slice(0, -20))], ['não é JSON', escrever('{')], ['nulo', escrever('null')],
    ['request_id de outro item', escrever(texto)], ['campo a mais', comId({ extra: 'x' })],
    ['espaço a mais', (caminho) => escrever(`${canonical({ ...um, request_id: path.basename(caminho, '.json') })}\n`)(caminho)],
    ['UTF-8 quebrado', (caminho) => {
      const certo = canonical({ ...um, request_id: path.basename(caminho, '.json'), payload: { x: '#' } });
      escrever(Buffer.concat(certo.split('#').flatMap((t, i) => i ? [Buffer.from([0xff]), Buffer.from(t)] : [Buffer.from(t)])))(caminho);
    }],
    ['identity.check', (caminho) => escrever(canonical({ ...check, request_id: path.basename(caminho, '.json') }))(caminho)],
    ['acima do limite', comId({ payload: { x: 'a'.repeat(LIMITE_DO_PEDIDO_EM_BYTES) } })],
    ['modo aberto', (caminho) => { comId({})(caminho); fs.chmodSync(caminho, 0o644); }],
    ['link simbólico', (caminho) => fs.symlinkSync(arquivoDe(fila, um), caminho)],
    ['FIFO', (caminho) => assert.equal(spawnSync('mkfifo', ['-m', '600', caminho]).status, 0)],
  ];
  for (const [nome, estragar] of casos) {
    const requestId = randomUUID(), caminho = path.join(fila, `${requestId}.json`);
    estragar(caminho);
    const antes = fs.lstatSync(caminho);
    const lista = listarFila(env);
    assert.deepEqual(lista.map((item) => item.requestId), [um.request_id, dois.request_id, requestId], nome);
    assert.deepEqual(lista[2], { requestId, pedido: null, motivo: 'memory.queue.item-unreadable', estado: null }, nome);
    assert.deepEqual(lista.slice(0, 2).map((item) => item.pedido), [um, dois], nome);
    limparFila(new Date(Date.now() + 24 * 60 * 60_000), env);
    assert.equal(fs.lstatSync(caminho).ino, antes.ino, nome);
    assert.equal(removerItem(requestId, env), true, nome);
    assert.deepEqual(idsDe(env), [um.request_id, dois.request_id], nome);
  }
  // O par que passa: o mesmo desvio de `comId`, sem defeito, é um item legível.
  const certo = randomUUID();
  comId({})(path.join(fila, `${certo}.json`));
  assert.equal(lerItem(certo, env)?.pedido?.request_id, certo);
  removerItem(certo, env);

  // Estado ilegível não esconde o pedido: ele conta como vencido e incerto.
  gravarEstado(um.request_id, comEstado({ esperaBuilder: true }), env);
  const doEstado = arquivoDe(estado, um), bom = JSON.parse(fs.readFileSync(doEstado, 'utf8')) as Valor;
  assert.deepEqual(lerItem(um.request_id, env)?.estado, comEstado({ esperaBuilder: true }));
  for (const [nome, conteudo] of [
    ['cortado', '{"contrato"'], ['nulo', 'null'], ['outra versão', JSON.stringify({ ...bom, contrato: 'ork.time-fila-estado/v2' })],
    ['campo a mais', JSON.stringify({ ...bom, extra: 1 })], ['tentativas negativas', JSON.stringify({ ...bom, tentativas: -1 })],
    ['data solta', JSON.stringify({ ...bom, proximaTentativaEm: 'amanhã' })], ['marca em texto', JSON.stringify({ ...bom, incerta: 'não' })],
    ['substituto que não é request_id', JSON.stringify({ ...bom, substituto: '../maquina' })],
  ]) {
    fs.writeFileSync(doEstado, conteudo);
    const item = lerItem(um.request_id, env);
    assert.deepEqual(item?.pedido, um, nome);
    assert.deepEqual(item?.estado, { tentativas: 0, ultimoMotivo: null, ultimaTentativaEm: null, proximaTentativaEm: null,
      incerta: true, esperaBuilder: false, substituto: null }, nome);
  }
}));

test('RM121F3-FILA tamanho: 262.144 bytes entram; um byte a mais é recusado e nada é gravado', () => comCasa(({ env, pasta, fila }) => {
  // O texto tem caractere de mais de um byte: a conta é em UTF-8, não em caracteres.
  const comTamanho = (bytes: number): PedidoDeMemoria => {
    const base = envio();
    const com = (x: string) => ({ ...base, payload: { ...base.payload, content: `ção 🙂 ${x}` } }) as PedidoDeMemoria;
    const pedido = com('a'.repeat(bytes - Buffer.byteLength(canonical(com('')))));
    assert.equal(Buffer.byteLength(canonical(pedido)), bytes);
    assert.ok(canonical(pedido).length < bytes);
    return pedido;
  };
  assert.throws(() => gravarPedido(comTamanho(262_145), env), recusa('memory.queue.too-large'));
  assert.deepEqual(fs.readdirSync(pasta), []);

  const noLimite = comTamanho(262_144);
  gravarPedido(noLimite, env);
  assert.equal(fs.statSync(arquivoDe(fila, noLimite)).size, 262_144);
  assert.deepEqual(lerItem(noLimite.request_id, env)?.pedido, noLimite);
  assert.throws(() => gravarPedido(comTamanho(262_145), env), recusa('memory.queue.too-large'));
  assert.deepEqual(fs.readdirSync(fila), [`${noLimite.request_id}.json`]);

  // Forma errada e `identity.check`, que não é memória, também não entram.
  const { signature: _, ...semAssinatura } = envio();
  assert.throws(() => gravarPedido(semAssinatura as PedidoDeMemoria, env), recusa('memory.identity.signature-missing'));
  assert.throws(() => gravarPedido(corpus.examples.identity_check, env), recusa('memory.identity.operation-unsupported'));
  assert.equal(fs.readdirSync(fila).length, 1);
}));

test('RM121F3-FILA imutavel: tentativas, motivo e datas mudam em outro arquivo, e os bytes do pedido são os mesmos', () => comCasa(({ env, fila, estado }) => {
  const pedido = envio();
  gravarPedido(pedido, env);
  const antes = foto(fila);
  const item = lerItem(pedido.request_id, env);
  assert.equal(item?.estado, null);
  assert.equal(item?.pedido && item.bytes.toString('utf8'), canonical(pedido));

  for (let tentativas = 1; tentativas <= 5; tentativas++) {
    const novo = comEstado({
      tentativas, ultimoMotivo: tentativas % 2 ? 'memory.instance.unavailable' : 'memory.identity.machine-unknown',
      ultimaTentativaEm: `2026-12-28T12:1${tentativas}:00.000Z`, proximaTentativaEm: tentativas === 5 ? null : `2026-12-28T13:1${tentativas}:00.000Z`,
      incerta: tentativas % 2 === 1, esperaBuilder: tentativas === 5,
    });
    gravarEstado(pedido.request_id, novo, env);
    const lido = lerItem(pedido.request_id, env);
    assert.deepEqual(lido?.estado, novo);
    assert.equal(lido?.pedido && lido.bytes.toString('utf8'), canonical(pedido));
    assert.deepEqual(foto(fila), antes);
    assert.deepEqual(fs.readdirSync(estado), [`${pedido.request_id}.json`]);
  }
  // Um estado que a leitura não aceitaria não troca o que está gravado.
  assert.throws(() => gravarEstado(pedido.request_id, comEstado({ ultimoMotivo: 'a\nb' }), env), recusa('memory.queue.item-unreadable'));
  assert.equal(lerItem(pedido.request_id, env)?.estado?.tentativas, 5);
}));

test('RM121F3-FILA guarda: arquivos em 0600 e pastas em 0700; pasta aberta ou trocada por link é recusada; ler não cria nada', () => comCasa(({ env, pasta, time, fila, estado }) => {
  assert.deepEqual(listarFila(env), []);
  assert.equal(lerItem(randomUUID(), env), null);
  assert.equal(removerItem(randomUUID(), env), false);
  limparFila(new Date(), env);
  assert.deepEqual(fs.readdirSync(pasta), []);
  assert.deepEqual(listarFila({ ORK_USUARIO_DIR: path.join(pasta, 'nao-existe') }), []);

  const pedido = envio();
  const umask = process.umask(0);
  try { gravarPedido(pedido, env); gravarEstado(pedido.request_id, comEstado(), env); } finally { process.umask(umask); }
  for (const p of [time, fila, estado]) assert.equal(fs.statSync(p).mode & 0o777, 0o700, p);
  for (const p of [fila, estado]) assert.equal(fs.statSync(arquivoDe(p, pedido)).mode & 0o7777, 0o600, p);
  const leitura = foto(pasta);
  assert.deepEqual(idsDe(env), [pedido.request_id]);
  assert.deepEqual(foto(pasta), leitura);

  const insegura = recusa('memory.queue.insecure');
  const todas = [() => listarFila(env), () => gravarPedido(envio(), env), () => removerItem(pedido.request_id, env), () => limparFila(new Date(), env)];
  for (const p of [time, fila, estado]) {
    fs.chmodSync(p, 0o750);
    for (const acao of todas) assert.throws(acao, insegura, p);
    fs.chmodSync(p, 0o700);
    fs.renameSync(p, `${pasta}/outra`);
    fs.symlinkSync(`${pasta}/outra`, p);
    for (const acao of todas) assert.throws(acao, insegura, p);
    fs.unlinkSync(p);
    fs.renameSync(`${pasta}/outra`, p);
  }
  assert.deepEqual(idsDe(env), [pedido.request_id]);

  // Só um `request_id` do contrato vira nome de arquivo.
  for (const nome of ['../maquina', '..', '', 'X', pedido.request_id.toUpperCase()]) {
    assert.throws(() => removerItem(nome, env), recusa('memory.queue.item-missing'), nome);
    assert.throws(() => gravarEstado(nome, comEstado(), env), recusa('memory.queue.item-missing'), nome);
    assert.equal(lerItem(nome, env), null, nome);
  }
}));

test('RM121F3-FILA remocao: o pedido sai antes do estado, e a limpeza só apaga temporário velho e estado sem pedido', () => comCasa(({ env, fila, estado }) => {
  const [sai, fica] = [envio(1), envio(2)];
  for (const pedido of [sai, fica]) { gravarPedido(pedido, env); gravarEstado(pedido.request_id, comEstado(), env); }
  const passos: string[] = [];
  const nomes = new Map([[fs.statSync(fila).ino, 'fila'], [fs.statSync(estado).ino, 'estado']]);
  const arquivos = { ...operacoesDeArquivoNoNode,
    remover: (c: string) => { passos.push(`remove de ${nomes.get(fs.statSync(path.dirname(c)).ino)}`); operacoesDeArquivoNoNode.remover(c); },
    sincronizar: (fd: number) => { passos.push(`fsync de ${nomes.get(fs.fstatSync(fd).ino)}`); operacoesDeArquivoNoNode.sincronizar(fd); } };
  assert.equal(removerItem(sai.request_id, env, { arquivos }), true);
  assert.deepEqual(passos, ['remove de fila', 'fsync de fila', 'remove de estado', 'fsync de estado']);
  assert.equal(removerItem(sai.request_id, env), false);
  assert.deepEqual(idsDe(env), [fica.request_id]);

  // O que uma queda entre os dois passos deixa: estado sem pedido, que não aparece na lista.
  const orfao = path.join(estado, `${sai.request_id}.json`);
  gravarEstado(sai.request_id, comEstado(), env);
  assert.deepEqual(idsDe(env), [fica.request_id]);
  const agora = new Date('2026-12-28T15:00:00Z');
  const comIdade = (pasta: string, minutos: number) => {
    const caminho = path.join(pasta, `.${randomUUID()}.json.${randomUUID()}.tmp`);
    fs.writeFileSync(caminho, 'x', { mode: 0o600 });
    const data = new Date(agora.getTime() - minutos * 60_000);
    fs.utimesSync(caminho, data, data);
    return caminho;
  };
  const velhos = [comIdade(fila, 11), comIdade(estado, 11)], novos = [comIdade(fila, 9), comIdade(estado, 9)];
  limparFila(agora, env);
  assert.deepEqual([orfao, ...velhos].filter((c) => fs.existsSync(c)), []);
  assert.deepEqual(novos.filter((c) => fs.existsSync(c)), novos);
  assert.deepEqual(lerItem(fica.request_id, env)?.estado, comEstado());
  assert.deepEqual(idsDe(env), [fica.request_id]);
}));

/** O que o `spawnSync` recebeu e devolveu numa chamada do transporte. */
interface Aberto { opcoes: Valor; r: ReturnType<typeof spawnSync> }
interface Time {
  env: NodeJS.ProcessEnv; pasta: string; orkmind: OrkmindDeTeste; destino: DestinoDoTime;
  conexao: string; senha: string; segredo: string; abertos: Aberto[];
  enviar(pedido: PedidoIdentificado, opcoes?: OpcoesDoTransporte): ReturnType<typeof enviarAoOrkmind>;
}

/** Uma casa com o arquivo de conexão, o destino e o `orkmind` de teste. A conexão é montada na execução. */
const comTime = (executar: (time: Time) => void) => comCasa(({ pasta }) => {
  const senha = `s-${randomUUID()}`, conexao = `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time`;
  const env = { HOME: pasta, PATH: process.env.PATH };
  const segredo = path.join(pasta, '.orkastery', 'segredos', 'time-exemplo');
  fs.mkdirSync(path.dirname(segredo), { recursive: true, mode: 0o700 });
  fs.writeFileSync(segredo, `${conexao}\n`, { mode: 0o600 });
  const orkmind = criarOrkmindDeTeste(pasta), abertos: Aberto[] = [];
  const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
  const espiar = ((programa: string, args: string[], opcoes: Valor) => {
    const r = spawnSync(programa, args, opcoes);
    abertos.push({ opcoes, r });
    return r;
  }) as typeof spawnSync;
  executar({ env, pasta, orkmind, destino, conexao, senha, segredo, abertos,
    enviar: (pedido, opcoes = {}) => enviarAoOrkmind(Buffer.from(canonical(pedido)), destino, { env, executar: espiar, ...opcoes }) });
});

const respostaDe = (mudancas: Valor): string => `${JSON.stringify({ schema: 'orkmind.team-memory-operation/v1', ...mudancas })}\n`;
const aceiteDe = (pedido: PedidoIdentificado, mudancas: Valor = {}): string =>
  respostaDe({ state: 'ok', result: 'recebido', request_id: pedido.request_id, request_hash: hashDoPedido(pedido), ...mudancas });
const falhaDe = (motivo: string) => ({ tipo: 'falha', motivo: `memory.transport.${motivo}` });
const recebido = { tipo: 'ok', resultado: 'recebido', perfil: null };

test('RM121F3-TRANSPORTE ambiente: o orkmind recebe a conexão só nas duas variáveis, e os bytes do pedido na entrada', () => comTime(({ env, pasta, orkmind, conexao, senha, segredo, abertos, enviar }) => {
  const pedido = envio(), deFora = { ...env, SEGREDO_DE_FORA: 'x', ORKMIND_DATABASE_URL: 'outra', NODE_OPTIONS: '--no-warnings', LANG: 'C' };
  assert.deepEqual(enviar(pedido, { env: deFora }), recebido);
  const [chamada] = orkmind.chamadas();
  assert.deepEqual(chamada.env, { PATH: env.PATH, PYTHONDONTWRITEBYTECODE: '1', ORKMIND_TEAM_DATABASE_URL: conexao, ORKMIND_TEAM_TENANT: 'empresa-exemplo' });
  assert.deepEqual(chamada.argv, ['team-memory', 'request']);
  assert.equal(chamada.cwd, pasta);
  assert.deepEqual(orkmind.entradas(), [Buffer.from(canonical(pedido))]);
  assert.ok(!orkmind.entradas()[0].includes(senha));
  assert.equal(abertos[0].opcoes.shell, false);

  // O reenvio é o mesmo pedido, e a instância continua com um só.
  assert.deepEqual(enviar(pedido), { ...recebido, resultado: 'igual' });
  assert.deepEqual(orkmind.guardados(), { [pedido.request_id]: hashDoPedido(pedido) });

  // Sem a conexão nada é aberto: arquivo aberto a outros, vazio ou ausente.
  const antes = orkmind.chamadas().length, semConexao = { tipo: 'recusa', motivo: 'memory.configuration.missing' };
  fs.chmodSync(segredo, 0o644);
  assert.deepEqual(enviar(pedido), semConexao);
  fs.chmodSync(segredo, 0o600);
  assert.equal(enviar(pedido).tipo, 'ok');
  fs.writeFileSync(segredo, '');
  assert.deepEqual(enviar(pedido), semConexao);
  fs.unlinkSync(segredo);
  assert.deepEqual(enviar(pedido), semConexao);
  assert.equal(orkmind.chamadas().length, antes + 1);
}));

test('RM121F3-TRANSPORTE prazo: o orkmind que não termina é encerrado no prazo, mesmo ignorando SIGTERM', () => comTime(({ orkmind, abertos, enviar }) => {
  const pedido = envio();
  orkmind.reagir({ padrao: { faz: 'cala' } });
  // O prazo cresce até o processo chegar ao ponto em que já ignora SIGTERM: máquina lenta não muda o resultado.
  for (let prazoMs = 1_000; !orkmind.calados().length; prazoMs *= 2) {
    assert.ok(prazoMs <= 64_000, 'o orkmind de teste não chegou a ler o pedido');
    assert.deepEqual(enviar(pedido, { prazoMs }), falhaDe('timeout'));
  }
  const [pid] = orkmind.calados(), { r } = abertos[abertos.length - 1];
  assert.equal(r.pid, pid);
  assert.equal(r.signal, 'SIGKILL');
  assert.throws(() => process.kill(pid, 0), (e: unknown) => (e as NodeJS.ErrnoException).code === 'ESRCH');
  assert.deepEqual(orkmind.guardados(), {});

  // O par que passa: o mesmo pedido, com o prazo do contrato.
  orkmind.reagir({ padrao: { faz: 'atende' } });
  assert.deepEqual(enviar(pedido), recebido);
  assert.equal(abertos[abertos.length - 1].opcoes.timeout, 15_000);
}));

test('RM121F3-TRANSPORTE semler: a resposta completa de quem não lê a entrada vale, apesar do EPIPE', () => comTime(({ orkmind, abertos, enviar }) => {
  // Maior que o buffer da entrada: quem envia ainda está escrevendo quando o processo termina.
  const base = envio(), pedido = { ...base, payload: { ...base.payload, content: 'a'.repeat(1024 * 1024) } } as PedidoDeMemoria;
  const semLer = (texto: string, codigo: number) => {
    orkmind.reagir({ padrao: { faz: 'responde', texto, codigo, semLer: true } });
    const resposta = enviar(pedido);
    const { r } = abertos[abertos.length - 1];
    assert.equal((r.error as NodeJS.ErrnoException | undefined)?.code, 'EPIPE');
    return resposta;
  };
  assert.deepEqual(semLer(aceiteDe(pedido), 0), recebido);
  assert.deepEqual(semLer(respostaDe({ state: 'refused', error: 'memory.instance.unavailable' }), 1),
    { tipo: 'recusa', motivo: 'memory.instance.unavailable' });
  // O EPIPE não faz valer uma resposta que não valeria sem ele.
  assert.deepEqual(semLer('', 0), falhaDe('invalid'));
  assert.deepEqual(semLer(aceiteDe(pedido), 1), falhaDe('invalid'));
  assert.deepEqual(orkmind.entradas(), []);
}));

test('RM121F3-TRANSPORTE segredo: resposta com trecho da conexão é recusada, e o trecho não sai nem é gravado', () => comTime(({ pasta, orkmind, conexao, senha, abertos, enviar }) => {
  const pedido = envio();
  const responde = (texto: string, codigo: number, erro?: string) => orkmind.reagir({ padrao: { faz: 'responde', texto, codigo, erro } });
  const casos: [string, (trecho: string) => string, number][] = [
    ['no motivo', (x) => respostaDe({ state: 'refused', error: `memory.instance.unavailable ${x}` }), 1],
    ['no resultado', (x) => aceiteDe(pedido, { result: x }), 0],
    ['em campo a mais', (x) => aceiteDe(pedido, { detalhe: [{ mais: `erro em ${x}` }] }), 0],
    ['em nome de campo', (x) => aceiteDe(pedido, { [x]: true }), 0],
    ['com escape do JSON', (x) => aceiteDe(pedido, { detalhe: '#' }).replace('#', [...x].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')), 0],
  ];
  for (const [nome, montar, codigo] of casos) {
    for (const trecho of [conexao, senha]) {
      responde(montar(trecho), codigo);
      const antes = foto(path.join(pasta, '.orkastery'));
      const resposta = enviar(pedido);
      assert.deepEqual(resposta, falhaDe('secret'), nome);
      assert.deepEqual(foto(path.join(pasta, '.orkastery')), antes, nome);
    }
    // O par que passa: a mesma resposta, sem o trecho, não é acusada.
    if (nome !== 'no motivo') { responde(montar('nada'), codigo); assert.equal(enviar(pedido).tipo, 'ok', nome); }
  }
  // Saída que não é JSON não tem o que conferir: sai só o motivo. O stderr nem chega ao `ork`.
  responde(`falhou: ${conexao}\n`, 1, `falhou: ${conexao}\n`);
  assert.deepEqual(enviar(pedido), falhaDe('invalid'));
  responde(aceiteDe(pedido), 0, `aviso: ${conexao}\n`);
  assert.deepEqual(enviar(pedido), recebido);
  assert.equal(abertos[abertos.length - 1].r.stderr, null);
}));

test('RM121F3-TRANSPORTE formato: só vale uma linha de JSON do contrato, com o código de saída certo e deste pedido', () => comTime(({ env, pasta, orkmind, destino, enviar }) => {
  const pedido = envio(), outro = envio(11), aceite = aceiteDe(pedido);
  const recusada = (motivo: unknown) => respostaDe({ state: 'refused', error: motivo });
  const casos: [string, string, number, object][] = [
    ['aceite', aceite, 0, recebido],
    ['aceite sem a quebra de linha', aceite.trimEnd(), 0, recebido],
    ['resultado que o ork não conhece', aceiteDe(pedido, { result: 'agendado' }), 0, { ...recebido, resultado: 'agendado' }],
    ['recusa', recusada('memory.identity.machine-unknown'), 1, { tipo: 'recusa', motivo: 'memory.identity.machine-unknown' }],
    ['recusa que o ork não conhece', recusada('memory.novo.motivo'), 1, { tipo: 'recusa', motivo: 'memory.novo.motivo' }],
    ['aceite com código 1', aceite, 1, falhaDe('invalid')],
    ['recusa com código 0', recusada('memory.identity.machine-unknown'), 0, falhaDe('invalid')],
    ['recusa com código 2', recusada('memory.identity.machine-unknown'), 2, falhaDe('invalid')],
    ['vazia', '', 0, falhaDe('invalid')],
    ['texto', 'ok\n', 0, falhaDe('invalid')],
    ['nula', 'null\n', 0, falhaDe('invalid')],
    ['lista', `[${aceite.trimEnd()}]\n`, 0, falhaDe('invalid')],
    ['duas linhas', aceite + aceite, 0, falhaDe('invalid')],
    ['JSON em várias linhas', `${JSON.stringify(JSON.parse(aceite), null, 2)}\n`, 0, falhaDe('invalid')],
    ['cortada', aceite.slice(0, -10), 0, falhaDe('invalid')],
    ['outro contrato', aceiteDe(pedido, { schema: 'orkmind.team-memory-operation/v2' }), 0, falhaDe('invalid')],
    ['outro estado', aceiteDe(pedido, { state: 'empty' }), 0, falhaDe('invalid')],
    ['aceite sem resultado', aceiteDe(pedido, { result: undefined }), 0, falhaDe('invalid')],
    ['recusa sem motivo', recusada(undefined), 1, falhaDe('invalid')],
    ['motivo com texto livre', recusada('memory.instance.unavailable: caiu'), 1, falhaDe('invalid')],
    ['motivo de outro contrato', recusada('brain.tenant.mismatch'), 1, falhaDe('invalid')],
    ['acima do limite', aceiteDe(pedido, { extra: 'a'.repeat(64 * 1024) }), 0, falhaDe('invalid')],
    ['aceite de outro pedido', aceiteDe(outro), 0, falhaDe('mismatch')],
    ['outro request_id', aceiteDe(pedido, { request_id: outro.request_id }), 0, falhaDe('mismatch')],
    ['outro hash', aceiteDe(pedido, { request_hash: hashDoPedido(outro) }), 0, falhaDe('mismatch')],
    ['sem hash', aceiteDe(pedido, { request_hash: undefined }), 0, falhaDe('mismatch')],
  ];
  for (const [nome, texto, codigo, esperado] of casos) {
    orkmind.reagir({ padrao: { faz: 'responde', texto, codigo } });
    assert.deepEqual(enviar(pedido), esperado, nome);
  }

  // `identity.check` precisa do perfil, e a recusa pode ser só de um pedido ou de uma máquina.
  const conferir = montarPedido({ requestId: randomUUID(), tenantId: 'empresa-exemplo', teamId: 'time-exemplo',
    personId: 'github:github.com/42', maquina, hora: new Date('2026-12-28T12:00:00Z'), operacao: 'identity.check' });
  orkmind.reagir({ padrao: { faz: 'atende' }, porPedido: { [outro.request_id]: { faz: 'recusa', motivo: 'memory.access.forbidden' } } });
  assert.deepEqual(enviar(conferir), { tipo: 'ok', resultado: 'identificado', perfil: 'builder' });
  assert.deepEqual(enviar(outro), { tipo: 'recusa', motivo: 'memory.access.forbidden' });
  assert.deepEqual(enviar(pedido), recebido);
  assert.deepEqual(Object.keys(orkmind.guardados()), [pedido.request_id]);
  for (const profile of [undefined, '', 'Perfil livre\n']) {
    orkmind.reagir({ padrao: { faz: 'responde', texto: aceiteDe(conferir, { result: 'identificado', profile }), codigo: 0 } });
    assert.deepEqual(enviar(conferir), falhaDe('invalid'), String(profile));
  }
  orkmind.reagir({ padrao: { faz: 'atende' }, porMaquina: { [maquina.machineId]: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } } });
  assert.deepEqual(enviar(pedido), { tipo: 'recusa', motivo: 'memory.identity.machine-revoked' });

  // Programa que sumiu ou não pode ser executado: o processo não abriu.
  const abrir = (programa: string) => enviarAoOrkmind(Buffer.from(canonical(pedido)), { ...destino, orkmind: programa }, { env });
  assert.deepEqual(abrir(path.join(pasta, 'nao-existe')), falhaDe('unavailable'));
  fs.chmodSync(orkmind.caminho, 0o644);
  assert.deepEqual(abrir(orkmind.caminho), falhaDe('unavailable'));
  // Processo encerrado por sinal antes de responder: ele abriu, então o pedido pode ter chegado.
  const morre = path.join(pasta, 'morre');
  fs.writeFileSync(morre, '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
  assert.deepEqual(abrir(morre), falhaDe('invalid'));
}));

const MINUTO = 60_000;
const semResposta = (motivo: string) => ({ tipo: 'recusa' as const, motivo });
const foraDoAr = { faz: 'recusa' as const, motivo: 'memory.instance.unavailable' };
const atende = { faz: 'atende' as const };

/** Uma casa completa: inscrição ativa, chave, conexão, destino e `orkmind` de teste. O relógio só anda quando o caso manda. */
interface Entrega {
  env: NodeJS.ProcessEnv; pasta: string; time: string; orkmind: OrkmindDeTeste; destino: DestinoDoTime; conexao: string;
  andar(ms: number): void;
  agora(): Date;
  opcoes: OpcoesDaEntrega;
  /** Enfileira pela função da F4 e devolve o que ficou no disco. Cada pedido é um segundo mais novo que o anterior. */
  enfileirar(quantos: number, destino?: DestinoDoTime): PedidoDeMemoria[];
  /** Enfileira um pedido assinado com outra chave, como o de antes de uma troca. */
  enfileirarDe(chaveAntiga: typeof maquina, quantos: number): PedidoDeMemoria[];
  ids(): string[];
  estado(pedido: PedidoDeMemoria): EstadoDoItem | null | undefined;
}

const comEntrega = (executar: (entrega: Entrega) => void | Promise<void>) => comCasa(async ({ pasta }) => {
  const usuario = path.join(pasta, '.orkastery'), senha = `s-${randomUUID()}`;
  const conexao = `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time`;
  // Sem o início automático, só o próprio caso entrega.
  const env = { HOME: pasta, PATH: process.env.PATH, ORK_USUARIO_DIR: usuario, ORK_FILA_DO_TIME: '0' };
  fs.mkdirSync(path.join(usuario, 'segredos'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(usuario, 'segredos', 'time-exemplo'), `${conexao}\n`, { mode: 0o600 });
  const rede = { forja: 'github' as const, host: 'github.com', caminho: 'empresa-exemplo/rede' };
  const adesao: AdesaoRedeEmpresa = {
    inscricaoId: 'inscricao-exemplo', empresa: rede, rede, maestroRef: { forja: 'github', host: 'github.com', accountId: 42 },
    loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [rede], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
  };
  gravarAdesaoRedeEmpresa(adesao, env);
  criarChaveDaMaquina(env);
  const orkmind = criarOrkmindDeTeste(pasta);
  const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
  gravarDestino(destino, env);
  let agora = Date.UTC(2026, 11, 28, 12), numero = 0;
  const relogio = () => new Date(agora);
  const registroDe = (timeId: string, machineId: string) => ({ ...corpus.examples.memory_submit.payload, id: `memoria-${++numero}`, team_id: timeId,
    author: { person_id: 'github:github.com/42', machine_id: machineId, profile: 'builder' } });
  const lido = (requestId: string) => lerItem(requestId, env)!.pedido!;
  await executar({ env, pasta, time: path.join(usuario, 'time'), orkmind, destino, conexao, agora: relogio, opcoes: { env, relogio },
    andar: (ms) => { agora += ms; },
    enfileirar: (quantos, para = destino) => Array.from({ length: quantos }, () => {
      agora += 1000;
      const itens = [...catalogo, { ...catalogo[2], id: 'outro-time' }];
      const registro = registroDe(para.timeId, criarChaveDaMaquina(env).machineId);
      const prova = emitirProva({ registroSha256: digest(registro), tenantId: para.tenantId, timeId: para.timeId });
      const r = enfileirarMemoria({ registro, catalogo: itens, destino: para, requestId: randomUUID(), criadoEm: relogio().toISOString(), prova },
        { env, relogio });
      const pedido = lido(r.requestId);
      assert.deepEqual(r, { requestId: pedido.request_id, requestHash: hashDoPedido(pedido), entregaIniciada: false });
      return pedido;
    }),
    enfileirarDe: (antiga, quantos) => Array.from({ length: quantos }, () => {
      agora += 1000;
      const pedido = montarPedido({ requestId: randomUUID(), tenantId: 'empresa-exemplo', teamId: 'time-exemplo', personId: 'github:github.com/42',
        maquina: antiga, hora: relogio(), operacao: 'memory.submit', catalogo, registro: registroDe('time-exemplo', antiga.machineId) });
      gravarPedido(pedido, env);
      return pedido as PedidoDeMemoria;
    }),
    ids: () => idsDe(env), estado: (pedido) => lerItem(pedido.request_id, env)?.estado });
});

const idsDosPedidos = (pedidos: PedidoDeMemoria[]) => pedidos.map((p) => p.request_id);
const guardou = (orkmind: OrkmindDeTeste) => Object.keys(orkmind.guardados()).sort();

test('RM121F3-FILA foradoar: com a instância fora do ar, o pedido fica em disco com motivo e próxima tentativa', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: foraDoAr });
  const [pedido] = e.enfileirar(1);
  assert.equal(e.orkmind.chamadas().length, 0);
  assert.equal(e.estado(pedido), null);
  const arquivo = arquivoDe(path.join(e.time, 'fila'), pedido), bytes = fs.readFileSync(arquivo);
  const esperado = comEstado({ tentativas: 1, ultimaTentativaEm: e.agora().toISOString(),
    proximaTentativaEm: new Date(e.agora().getTime() + MINUTO).toISOString() });
  assert.deepEqual(entregarFila(e.opcoes), { ocupada: false, semEnvio: 0,
    tentativas: [{ requestId: pedido.request_id, motivo: 'memory.instance.unavailable', resultado: null, estado: esperado }] });
  assert.deepEqual(e.estado(pedido), esperado);
  assert.deepEqual(fs.readFileSync(arquivo), bytes);

  // Antes da hora nada é aberto. Com o programa fora do lugar, o pedido também continua.
  assert.deepEqual(entregarFila(e.opcoes), { ocupada: false, tentativas: [], semEnvio: 0 });
  assert.equal(e.orkmind.chamadas().length, 1);
  e.andar(MINUTO);
  fs.renameSync(e.orkmind.caminho, `${e.orkmind.caminho}-fora`);
  assert.equal(entregarFila(e.opcoes).tentativas[0].motivo, 'memory.transport.unavailable');
  assert.deepEqual(fs.readFileSync(arquivo), bytes);
  assert.equal(e.estado(pedido)?.tentativas, 2);

  // O par que passa: a instância volta e o mesmo pedido sai.
  fs.renameSync(`${e.orkmind.caminho}-fora`, e.orkmind.caminho);
  e.orkmind.reagir({ padrao: atende });
  e.andar(2 * MINUTO);
  assert.equal(entregarFila(e.opcoes).tentativas[0].resultado, 'recebido');
  assert.deepEqual(e.ids(), []);
  assert.deepEqual(fs.readdirSync(path.join(e.time, 'estado')), []);
}));

/** R15, escrita aqui de novo para não copiar a tabela do código: motivo, espera o builder, marca e processos com três itens. */
const EFEITOS: [ordem: number | null, motivo: string, esperaBuilder: boolean, marca: 'fica' | 'volta' | 'sai', processos: 1 | 2 | 3][] = [
  [1, 'memory.identity.request-invalid', true, 'volta', 3], [2, 'memory.identity.person-missing', true, 'volta', 3],
  [3, 'memory.identity.machine-missing', true, 'volta', 3], [4, 'memory.identity.signature-missing', true, 'volta', 3],
  [5, 'memory.identity.operation-unsupported', true, 'volta', 3], [6, 'memory.identity.request-invalid', true, 'volta', 3],
  [7, 'memory.configuration.missing', false, 'volta', 1], [7, 'memory.instance.unavailable', false, 'fica', 2],
  [8, 'memory.instance.tenant-mismatch', false, 'volta', 1], [9, 'memory.identity.person-unknown', false, 'volta', 1],
  [10, 'memory.identity.person-mismatch', true, 'volta', 3], [11, 'memory.identity.machine-unknown', false, 'volta', 3],
  [12, 'memory.identity.machine-revoked', true, 'volta', 3], [13, 'memory.identity.signature-invalid', true, 'volta', 3],
  [14, 'memory.access.forbidden', false, 'volta', 1], [15, 'memory.identity.request-conflict', true, 'sai', 3],
  [16, 'memory.record.context-not-in-catalog', true, 'sai', 3], [17, 'memory.identity.author-mismatch', true, 'sai', 3],
  [18, 'memory.identity.profile-mismatch', true, 'sai', 3], [null, 'memory.query.invalid', false, 'volta', 1],
  [null, 'memory.transport.unavailable', false, 'volta', 1], [null, 'memory.transport.timeout', false, 'fica', 2],
  [null, 'memory.transport.invalid', false, 'fica', 2], [null, 'memory.transport.mismatch', false, 'fica', 2],
  [null, 'memory.transport.secret', false, 'fica', 2],
];

test('RM121F3-FILA recusas: cada motivo segue a referência no item, na marca de entrega incerta e na rodada', () => comEntrega((e) => {
  // A coluna "Fila" da página, por ordem.
  const pagina = fs.readFileSync(path.join(raiz, 'docs/referencia/contratos/identidade-do-time-rm121.md'), 'utf8');
  const daPagina = [...pagina.split('\n## Recusas do pedido\n')[1].split('\n## ')[0].matchAll(/^\| ([0-9]+) \| (.+?) \|.*\| (.+?) \|$/gm)]
    .map(([, ordem, motivos, fila]) => ({ ordem: Number(ordem), motivos, fila }));
  assert.equal(daPagina.length, 18);
  for (const { ordem, motivos, fila } of daPagina) {
    const desta = EFEITOS.filter(([o]) => o === ordem);
    assert.ok(desta.length > 0, String(ordem));
    for (const [, motivo, esperaBuilder] of desta) {
      assert.ok(motivos.includes(motivo) || motivos.includes(`${motivo.split('.').slice(0, 2).join('.')}.*`), motivo);
      assert.equal(fila, esperaBuilder ? 'espera o builder' : 'tenta de novo', motivo);
    }
  }
  assert.deepEqual(EFEITOS.flatMap(([o]) => o ?? []), RECUSAS_DO_PEDIDO.flatMap((r) => r.ordem ?? []));

  for (const [, motivo, esperaBuilder, marca, processos] of EFEITOS) {
    for (const antes of [false, true]) {
      const pedidos = e.enfileirar(3), abertos: string[] = [];
      for (const p of pedidos) gravarEstado(p.request_id, comEstado({ incerta: antes, proximaTentativaEm: null }), e.env);
      const enviar = ((bytes: Buffer) => {
        const id = JSON.parse(bytes.toString('utf8')).request_id as string;
        // A marca já está no disco quando o processo é aberto.
        assert.equal(lerItem(id, e.env)?.estado?.incerta, true, motivo);
        abertos.push(id);
        return { tipo: motivo.startsWith('memory.transport.') ? 'falha' : 'recusa', motivo } as RespostaDoOrkmind;
      }) as typeof enviarAoOrkmind;
      const { tentativas, semEnvio } = entregarFila({ ...e.opcoes, enviar });
      assert.deepEqual(abertos, idsDosPedidos(pedidos).slice(0, processos), motivo);
      assert.equal(semEnvio, 3 - processos, motivo);
      assert.equal(e.ids().length, 3, motivo);
      const estado = e.estado(pedidos[0]);
      assert.deepEqual(tentativas[0].estado, estado, motivo);
      assert.deepEqual(estado, { tentativas: 2, ultimoMotivo: motivo, ultimaTentativaEm: e.agora().toISOString(), esperaBuilder, substituto: null,
        proximaTentativaEm: esperaBuilder ? null : new Date(e.agora().getTime() + 2 * MINUTO).toISOString(),
        incerta: marca === 'fica' || (marca === 'volta' && antes) }, `${motivo}, antes ${antes}`);
      for (const p of pedidos) removerItem(p.request_id, e.env);
    }
  }
}));

test('RM121F3-FILA desconhecido: motivo que o ork não conhece espera o builder, sem nova tentativa', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.novo.motivo' } });
  const [pedido] = e.enfileirar(1);
  entregarFila(e.opcoes);
  const estado = e.estado(pedido);
  assert.deepEqual([estado?.ultimoMotivo, estado?.esperaBuilder, estado?.proximaTentativaEm, estado?.incerta], ['memory.novo.motivo', true, null, true]);
  e.orkmind.reagir({ padrao: atende });
  e.andar(30 * 24 * 60 * MINUTO);
  assert.deepEqual(entregarFila(e.opcoes).tentativas, []);
  // Nem a entrega de outro item o torna vencido.
  const [outro] = e.enfileirar(1);
  assert.deepEqual(entregarFila(e.opcoes).tentativas.map((t) => t.requestId), [outro.request_id]);
  assert.deepEqual(e.ids(), [pedido.request_id]);
  assert.equal(e.orkmind.chamadas().length, 2);
  // O comando do builder envia os mesmos bytes.
  assert.equal(reenviarItem(pedido.request_id, e.opcoes).resultado, 'recebido');
  assert.deepEqual(e.orkmind.entradas()[2], Buffer.from(canonical(pedido)));
  assert.deepEqual(e.ids(), []);
}));

test('RM121F3-REENVIO volta: cada pedido chega uma vez, com os mesmos bytes e o mesmo request_id', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: foraDoAr });
  const pedidos = e.enfileirar(4), bytes = pedidos.map((p) => fs.readFileSync(arquivoDe(path.join(e.time, 'fila'), p)));
  entregarFila(e.opcoes);
  const antes = e.orkmind.entradas().length;
  assert.deepEqual(e.ids(), idsDosPedidos(pedidos));
  e.orkmind.reagir({ padrao: atende });
  e.andar(MINUTO);
  const { tentativas, semEnvio } = entregarFila(e.opcoes);
  assert.deepEqual([tentativas.map((t) => t.resultado), semEnvio], [Array(4).fill('recebido'), 0]);
  const ordem = (lista: Buffer[]) => lista.map((b) => b.toString('base64')).sort();
  assert.deepEqual(ordem(e.orkmind.entradas().slice(antes)), ordem(bytes));
  assert.deepEqual(e.orkmind.guardados(), Object.fromEntries(pedidos.map((p) => [p.request_id, hashDoPedido(p)])));
  assert.deepEqual(e.ids(), []);
  assert.deepEqual(entregarFila(e.opcoes).tentativas, []);
}));

test('RM121F3-REENVIO respostaperdida: o reenvio recebe igual, e a instância continua com um pedido só', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: { faz: 'guarda-e-cai' } });
  const [pedido] = e.enfileirar(1);
  assert.equal(entregarFila(e.opcoes).tentativas[0].motivo, 'memory.transport.invalid');
  assert.equal(e.estado(pedido)?.incerta, true);
  assert.deepEqual(guardou(e.orkmind), [pedido.request_id]);
  e.orkmind.reagir({ padrao: atende });
  e.andar(MINUTO);
  assert.equal(entregarFila(e.opcoes).tentativas[0].resultado, 'igual');
  assert.deepEqual(e.orkmind.guardados(), { [pedido.request_id]: hashDoPedido(pedido) });
  assert.deepEqual(e.ids(), []);
}));

test('RM121F3-REENVIO outropedido: aceite com outro request_id ou outro hash não tira o item da fila', () => comEntrega((e) => {
  const [pedido] = e.enfileirar(1), outro = envio();
  for (const mudancas of [{ request_id: outro.request_id }, { request_hash: hashDoPedido(outro) }]) {
    e.orkmind.reagir({ padrao: { faz: 'responde', texto: aceiteDe(pedido, mudancas), codigo: 0 } });
    assert.equal(reenviarItem(pedido.request_id, e.opcoes).motivo, 'memory.transport.mismatch');
    assert.deepEqual(e.ids(), [pedido.request_id]);
    assert.equal(e.estado(pedido)?.incerta, true);
  }
  e.orkmind.reagir({ padrao: { faz: 'responde', texto: aceiteDe(pedido), codigo: 0 } });
  assert.equal(reenviarItem(pedido.request_id, e.opcoes).motivo, null);
  assert.deepEqual(e.ids(), []);
}));

test('RM121F3-ENTREGA espera: 1 minuto dobrando até 6 horas, sem desistir; relógio atrasado não adia além disso', () => comEntrega((e) => {
  const [pedido] = e.enfileirar(1);
  let abertos = 0;
  const enviar = (() => { abertos++; return semResposta('memory.instance.unavailable'); }) as typeof enviarAoOrkmind;
  const entregar = () => entregarFila({ ...e.opcoes, enviar });
  for (const [i, minutos] of [1, 2, 4, 8, 16, 32, 64, 128, 256, 360, 360, 360].entries()) {
    entregar();
    assert.equal(abertos, i + 1);
    assert.equal(Date.parse(e.estado(pedido)!.proximaTentativaEm!) - e.agora().getTime(), minutos * MINUTO, String(i));
    e.andar(minutos * MINUTO - 1);
    entregar();
    assert.equal(abertos, i + 1, 'um milissegundo antes da hora');
    e.andar(1);
  }
  entregar();
  assert.equal(abertos, 13);
  // O relógio voltou: a próxima tentativa parece longe demais, e o item é enviado.
  e.andar(-1);
  entregar();
  assert.equal(abertos, 14);
  // Exatamente 6 horas ainda é a espera normal.
  entregar();
  assert.equal(abertos, 14);
  assert.equal(e.estado(pedido)?.tentativas, 14);
}));

test('RM121F3-ENTREGA incerta: a marca já está em disco quando o processo cai no meio, e só sai com prova', () => comEntrega(async (e) => {
  e.orkmind.reagir({ padrao: { faz: 'cala' } });
  const [pedido] = e.enfileirar(1);
  const filho = spawn(process.execPath, ['-e', `require(process.argv[1]).entregarFila({ env: JSON.parse(process.argv[2]) })`,
    require.resolve('../src/team-delivery'), JSON.stringify(e.env)], { stdio: 'ignore' });
  const fim = new Promise<string | null>((resolver) => { filho.on('close', (_, sinal) => resolver(sinal)); });
  try {
    for (const limite = Date.now() + 60_000; !e.orkmind.calados().length;) {
      assert.ok(Date.now() < limite && filho.exitCode === null, 'o orkmind de teste não chegou a ler o pedido');
      await new Promise((resolver) => { setTimeout(resolver, 20); });
    }
    filho.kill('SIGKILL');
    assert.equal(await fim, 'SIGKILL');
  } finally {
    filho.kill('SIGKILL');
    for (const pid of e.orkmind.calados()) try { process.kill(pid, 'SIGKILL'); } catch { /* já terminou no prazo */ }
  }
  const caiu = e.estado(pedido);
  assert.deepEqual([caiu?.tentativas, caiu?.incerta, caiu?.esperaBuilder, caiu?.ultimoMotivo], [1, true, false, null]);

  // Com a marca, refazer é recusado, mesmo depois de uma recusa que não prova nada sobre o envio anterior.
  const { fila, estado } = { fila: path.join(e.time, 'fila'), estado: path.join(e.time, 'estado') };
  const recusado = (motivo: string) => {
    e.orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
    assert.equal(reenviarItem(pedido.request_id, e.opcoes).motivo, motivo);
    return e.estado(pedido)?.incerta;
  };
  for (const motivo of [null, 'memory.identity.machine-revoked', 'memory.instance.unavailable']) {
    if (motivo) assert.equal(recusado(motivo), true, motivo);
    const antes = [foto(fila), foto(estado)];
    assert.throws(() => refazerItem(pedido.request_id, e.opcoes), recusa('memory.queue.item-uncertain'), String(motivo));
    assert.deepEqual([foto(fila), foto(estado)], antes);
  }
  // A ordem 15 em diante prova que nada foi gravado antes, e a marca sai.
  assert.equal(recusado('memory.identity.profile-mismatch'), false);
}));

test('RM121F3-ENTREGA refazer: item recusado sai com outro request_id, a data, a chave e o perfil atuais', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: atende, porMaquina: { [criarChaveDaMaquina(e.env).machineId]: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } } });
  const [pedido, nunca] = e.enfileirar(2);
  const semMudar = (requestId: string, motivo: string) => {
    const antes = [foto(path.join(e.time, 'fila')), foto(path.join(e.time, 'estado'))];
    assert.throws(() => refazerItem(requestId, e.opcoes), recusa(motivo), motivo);
    assert.deepEqual([foto(path.join(e.time, 'fila')), foto(path.join(e.time, 'estado'))], antes, motivo);
  };
  semMudar(randomUUID(), 'memory.queue.item-missing');
  semMudar(nunca.request_id, 'memory.queue.item-not-refused');
  for (const motivo of ['memory.transport.unavailable', 'memory.destination.missing']) {
    gravarEstado(nunca.request_id, comEstado({ ultimoMotivo: motivo, incerta: false }), e.env);
    semMudar(nunca.request_id, 'memory.queue.item-not-refused');
  }
  removerItem(nunca.request_id, e.env);
  assert.equal(entregarFila(e.opcoes).tentativas[0].motivo, 'memory.identity.machine-revoked');

  // Sem perfil guardado, quem refaz não sabe o que assinar.
  semMudar(pedido.request_id, 'memory.identity.profile-missing');
  const nova = trocarChaveDaMaquina(e.env);
  e.orkmind.reagir({ padrao: atende, perfil: 'maintainer' });
  assert.deepEqual(conferirIdentidade(e.destino, e.opcoes), { tenantId: 'empresa-exemplo', timeId: 'time-exemplo',
    personId: 'github:github.com/42', machineId: nova.machineId, perfil: 'maintainer' });
  assert.equal(perfilGuardado(e.destino, e.env), 'maintainer');
  assert.equal(perfilGuardado({ ...e.destino, timeId: 'outro-time' }, e.env), null);
  assert.equal(fs.statSync(path.join(e.time, 'perfis.json')).mode & 0o7777, 0o600);
  // Recusa na conferência não troca o perfil guardado.
  e.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
  assert.throws(() => conferirIdentidade(e.destino, e.opcoes), recusa('memory.access.forbidden'));
  assert.equal(perfilGuardado(e.destino, e.env), 'maintainer');

  e.andar(60 * MINUTO);
  const r = refazerItem(pedido.request_id, e.opcoes);
  assert.notEqual(r.requestId, pedido.request_id);
  assert.deepEqual(e.ids(), [r.requestId]);
  const item = lerItem(r.requestId, e.env)!;
  assert.equal(item.estado, null);
  assert.deepEqual({ ...item.pedido!, signature: '' }, { ...pedido, signature: '', request_id: r.requestId, machine_id: nova.machineId,
    created_at: '2026-12-28T13:00:02Z', payload: { ...pedido.payload,
      author: { person_id: 'github:github.com/42', machine_id: nova.machineId, profile: 'maintainer' } } });
  assert.equal(r.requestHash, hashDoPedido(item.pedido!));
  semMudar(pedido.request_id, 'memory.queue.item-missing');

  e.orkmind.reagir({ padrao: atende });
  assert.equal(entregarFila(e.opcoes).tentativas[0].resultado, 'recebido');
  assert.deepEqual(e.orkmind.guardados(), { [r.requestId]: r.requestHash });
}));

test('RM121F3-ENTREGA refazerqueda: em qualquer ponto da troca a fila tem um pedido só, e a instância recebe a memória uma vez', async () => {
  const roteiro = `
    const { refazerItem } = require(process.argv[1]);
    const { operacoesDeArquivoNoNode: disco } = require(process.argv[2]);
    const fs = require('node:fs'), path = require('node:path');
    const [, , , ponto, id, env, estado] = process.argv;
    const cair = (quando) => { if (ponto === quando) process.kill(process.pid, 'SIGKILL'); };
    const doEstado = fs.statSync(estado).ino;
    const arquivos = { ...disco,
      renomear: (de, para) => { cair('antes da anotação'); disco.renomear(de, para); cair('depois da anotação'); },
      ligar: (de, para) => { cair('antes do pedido novo'); disco.ligar(de, para); cair('depois do pedido novo'); },
      remover: (c) => {
        const antigo = path.basename(c) === id + '.json';
        const noEstado = antigo && fs.statSync(path.dirname(c)).ino === doEstado;
        if (antigo && !noEstado) cair('antes de tirar o antigo');
        disco.remover(c);
        if (antigo) cair(noEstado ? 'depois de tirar o estado' : 'depois de tirar o antigo');
      } };
    process.stdout.write(refazerItem(id, { env: JSON.parse(env), injecao: { arquivos } }).requestId);`;
  const pontos = ['antes da anotação', 'depois da anotação', 'antes do pedido novo', 'depois do pedido novo', 'antes de tirar o antigo',
    'depois de tirar o antigo', 'depois de tirar o estado', 'nenhum'];
  // Nestes pontos o arquivo novo já foi escrito, e o temporário dele ainda não saiu.
  const comTemporario = ['antes da anotação', 'antes do pedido novo', 'depois do pedido novo'];
  for (const [i, ponto] of pontos.entries()) {
    const jaTemOutro = i >= pontos.indexOf('depois do pedido novo'), jaSaiu = i >= pontos.indexOf('depois de tirar o estado');
    for (const depois of ['repetir', 'reenviar tudo']) {
      await comEntrega((e) => {
        const onde = `${ponto}, ${depois}`;
        const [pedido] = e.enfileirar(1);
        e.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } });
        entregarFila(e.opcoes);
        // Daqui em diante a instância aceita os dois: se ambos fossem enviados, ela guardaria a memória duas vezes.
        e.orkmind.reagir({ padrao: atende });
        conferirIdentidade(e.destino, e.opcoes);
        const r = spawnSync(process.execPath, ['-e', roteiro, require.resolve('../src/team-delivery'), require.resolve('../src/acesso-diretorio-validado'),
          ponto, pedido.request_id, JSON.stringify(e.env), path.join(e.time, 'estado')], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGTERM' });
        if (ponto === 'nenhum') assert.equal(r.status, 0, r.stderr);
        else assert.equal(r.signal, 'SIGKILL', `${onde}: ${r.stderr}`);
        const noDisco = () => ['fila', 'estado'].flatMap((p) => fs.readdirSync(path.join(e.time, p)).map((nome) => path.join(e.time, p, nome)));
        const temporarios = noDisco().filter((c) => c.endsWith('.tmp'));
        assert.equal(temporarios.length, comTemporario.includes(ponto) ? 1 : 0, onde);
        // A limpeza compara a data do arquivo com o relógio do caso, que é fixo: sem isto, o resultado mudaria com a hora da máquina.
        for (const c of temporarios) fs.utimesSync(c, e.agora(), e.agora());

        const [naFila, ...mais] = e.ids();
        assert.deepEqual(mais, [], onde);
        assert.equal(naFila !== pedido.request_id, jaTemOutro, onde);
        const anotado = e.estado(pedido)?.substituto ?? null;
        if (depois === 'repetir') {
          if (jaSaiu) assert.throws(() => refazerItem(pedido.request_id, e.opcoes), recusa('memory.queue.item-missing'), onde);
          else {
            const { requestId } = refazerItem(pedido.request_id, e.opcoes);
            if (jaTemOutro) assert.equal(requestId, naFila, onde);
            if (anotado) assert.equal(requestId, anotado, onde);
            assert.deepEqual(e.ids(), [requestId], onde);
          }
          assert.throws(() => refazerItem(pedido.request_id, e.opcoes), recusa('memory.queue.item-missing'), onde);
        }
        const [ultimo] = e.ids();
        assert.deepEqual(reenviarTodos(e.opcoes).tentativas.map((t) => [t.requestId, t.resultado]), [[ultimo, 'recebido']], onde);
        assert.deepEqual(guardou(e.orkmind), [ultimo], onde);
        assert.deepEqual(e.ids(), [], onde);
        // O temporário recente fica, porque pode ser de um processo que ainda grava. Passado o prazo, a rodada seguinte o apaga.
        assert.deepEqual(noDisco(), temporarios, onde);
        e.andar(IDADE_DO_TEMPORARIO_MS + 1000);
        entregarFila(e.opcoes);
        assert.deepEqual(noDisco(), [], onde);
      });
    }
  }
});

test('RM121F3-ENTREGA recusado: item que sempre falha não segura os envios novos, e cada item é tentado uma vez', async () => {
  const recusaDaMaquina = { faz: 'recusa' as const, motivo: 'memory.identity.machine-unknown' };
  const arranjos: [nome: string, quantos: number, reacao: typeof foraDoAr, jaFalhou: boolean][] = [
    ['um da ordem 11 na frente do lote', 1, recusaDaMaquina, false], ['três da ordem 11 na frente do lote', 3, recusaDaMaquina, false],
    ['um da ordem 11 que já falhou', 1, recusaDaMaquina, true], ['três da ordem 11 que já falharam', 3, recusaDaMaquina, true],
    ['um fora do ar na frente do lote', 1, foraDoAr, false], ['um fora do ar que já falhou', 1, foraDoAr, true],
    ['dois fora do ar que já falharam', 2, foraDoAr, true],
  ];
  for (const [nome, quantos, reacao, jaFalhou] of arranjos) {
    await comEntrega((e) => {
      const ruins = e.enfileirarDe(maquina, quantos);
      e.orkmind.reagir({ padrao: atende, porMaquina: { [maquina.machineId]: reacao } });
      if (jaFalhou) { entregarFila(e.opcoes); e.andar(MINUTO); }
      const antes = e.orkmind.chamadas().length, novos = e.enfileirar(5);
      const { tentativas, semEnvio } = entregarFila(e.opcoes);
      assert.deepEqual(guardou(e.orkmind), idsDosPedidos(novos).sort(), nome);
      assert.deepEqual(e.ids(), idsDosPedidos(ruins), nome);
      // Um processo por item, e nenhum item duas vezes.
      assert.equal(e.orkmind.chamadas().length - antes, quantos + 5, nome);
      assert.deepEqual(tentativas.map((t) => t.requestId), idsDosPedidos(jaFalhou ? [...novos, ...ruins] : [...ruins, ...novos]), nome);
      assert.equal(semEnvio, 0, nome);
      assert.ok(ruins.every((p) => e.estado(p)?.tentativas === (jaFalhou ? 2 : 1)), nome);
    });
  }
});

test('RM121F3-ENTREGA liberado: depois de uma entrega, o envio que esperava a próxima tentativa fica gravado como vencido', () => comEntrega((e) => {
  e.orkmind.reagir({ padrao: foraDoAr });
  // Cada um é tentado logo depois de criado, então o último tem a tentativa mais recente e fica no fim da rodada.
  const [ruim1, ruim2, emEspera] = [1, 2, 3].map(() => { const [p] = e.enfileirar(1); reenviarItem(p.request_id, e.opcoes); return p; });
  const antes = e.estado(emEspera)!;
  assert.ok(Date.parse(antes.proximaTentativaEm!) > e.agora().getTime());
  const [novo] = e.enfileirar(1);
  e.orkmind.reagir({ padrao: atende, porPedido: { [ruim1.request_id]: foraDoAr, [ruim2.request_id]: foraDoAr } });

  // A entrega do novo libera os outros, e as duas falhas seguidas param a rodada antes do que esperava.
  const { tentativas, semEnvio } = entregarFila(e.opcoes);
  assert.deepEqual([tentativas.map((t) => t.requestId), semEnvio], [idsDosPedidos([novo, ruim1, ruim2]), 1]);
  assert.deepEqual(e.estado(emEspera), { ...antes, proximaTentativaEm: null });
  assert.ok([ruim1, ruim2].every((p) => Date.parse(e.estado(p)!.proximaTentativaEm!) > e.agora().getTime()));

  // Outra rodada, sem o relógio andar, começa por ele.
  const [primeira] = entregarFila(e.opcoes).tentativas;
  assert.deepEqual([primeira.requestId, primeira.resultado], [emEspera.request_id, 'recebido']);
}));

test('RM121F3-ENTREGA limite: fora do ar, a rodada abre dois processos e para; recusa do destino, um só; na volta, todos saem', () => comEntrega((e) => {
  const abre = (reacao: { faz: 'recusa'; motivo: string }, processos: number) => {
    const pedidos = e.enfileirar(5), antes = e.orkmind.chamadas().length;
    e.orkmind.reagir({ padrao: reacao });
    const { tentativas, semEnvio } = entregarFila(e.opcoes);
    assert.deepEqual([tentativas.length, semEnvio, e.orkmind.chamadas().length - antes], [processos, 5 - processos, processos], reacao.motivo);
    assert.deepEqual(e.ids(), idsDosPedidos(pedidos));
    // Sem o relógio andar: a primeira entrega libera os que esperavam a próxima tentativa.
    e.orkmind.reagir({ padrao: atende });
    assert.equal(entregarFila(e.opcoes).tentativas.length, 5);
    assert.deepEqual(e.ids(), []);
  };
  abre(foraDoAr, 2);
  abre({ faz: 'recusa', motivo: 'memory.access.forbidden' }, 1);

  // Só falhas seguidas contam, e a parada de um destino não para o outro.
  const outro = { ...e.destino, timeId: 'outro-time' };
  gravarDestino(outro, e.env);
  const [a, b, c, d] = e.enfileirar(4), [f, g, h] = e.enfileirar(3, outro);
  e.orkmind.reagir({ padrao: atende, porPedido: { [a.request_id]: foraDoAr, [c.request_id]: foraDoAr, [f.request_id]: foraDoAr, [g.request_id]: foraDoAr } });
  assert.equal(entregarFila(e.opcoes).semEnvio, 1);
  assert.deepEqual(e.ids().sort(), idsDosPedidos([a, c, f, g, h]).sort());
  assert.ok([b, d].every((p) => guardou(e.orkmind).includes(p.request_id)));
}));

test('RM121F3-ENTREGA comandos: trava ocupada, item ausente ou ilegível, descarte, destino que falta e log sem conteúdo', () => comEntrega((e) => {
  assert.deepEqual([entregarFila(e.opcoes), reenviarTodos(e.opcoes)], Array(2).fill({ ocupada: false, tentativas: [], semEnvio: 0 }));
  assert.throws(() => descartarItem(randomUUID(), e.opcoes), recusa('memory.queue.item-missing'));
  assert.deepEqual(fs.readdirSync(e.time), ['maquina.key']);

  const [pedido, segundo] = e.enfileirar(2), jaVale = { ...e.opcoes, esperarTravaMs: 0 };
  const trava = adquirirTravaPortatil(path.join(e.time, 'entrega'), 'outro entregador')!;
  assert.deepEqual(entregarFila(jaVale), { ocupada: true, tentativas: [], semEnvio: 0 });
  for (const acao of [() => reenviarItem(pedido.request_id, jaVale), () => reenviarTodos(jaVale), () => refazerItem(pedido.request_id, jaVale),
    () => descartarItem(pedido.request_id, jaVale)]) assert.throws(acao, recusa('memory.queue.busy'));
  // Quem envia não espera a trava.
  const [terceiro] = e.enfileirar(1);
  trava.liberar();
  assert.equal(e.orkmind.chamadas().length, 0);
  assert.equal(e.ids().length, 3);

  const ilegivel = randomUUID();
  fs.writeFileSync(path.join(e.time, 'fila', `${ilegivel}.json`), '{', { mode: 0o600 });
  for (const acao of [reenviarItem, refazerItem]) {
    assert.throws(() => acao(ilegivel, e.opcoes), recusa('memory.queue.item-unreadable'));
    assert.throws(() => acao(randomUUID(), e.opcoes), recusa('memory.queue.item-missing'));
  }
  // O ilegível não impede a entrega dos outros, e só sai por descarte.
  assert.equal(reenviarItem(segundo.request_id, e.opcoes).resultado, 'recebido');
  e.orkmind.reagir({ padrao: { faz: 'guarda-e-cai' } });
  assert.equal(reenviarItem(terceiro.request_id, e.opcoes).motivo, 'memory.transport.invalid');
  assert.deepEqual(descartarItem(terceiro.request_id, e.opcoes), { requestId: terceiro.request_id, incerta: true });
  assert.deepEqual(descartarItem(ilegivel, e.opcoes), { requestId: ilegivel, incerta: false });

  // Sem o destino, nenhum processo é aberto e o item tenta de novo.
  const destinos = path.join(e.env.ORK_USUARIO_DIR!, 'time-destinos.json'), chamadas = e.orkmind.chamadas().length;
  fs.renameSync(destinos, `${destinos}-fora`);
  assert.equal(entregarFila(e.opcoes).tentativas[0].motivo, 'memory.destination.missing');
  assert.deepEqual([e.estado(pedido)?.incerta, e.estado(pedido)?.esperaBuilder], [false, false]);
  assert.equal(e.orkmind.chamadas().length, chamadas);
  fs.renameSync(`${destinos}-fora`, destinos);
  e.orkmind.reagir({ padrao: atende });
  assert.equal(reenviarTodos(e.opcoes).tentativas[0].resultado, 'recebido');

  const log = fs.readFileSync(path.join(e.time, 'fila.log'), 'utf8'), linhas = log.trimEnd().split('\n').map((l) => JSON.parse(l) as Valor);
  assert.deepEqual(linhas.map((l) => [l.acao, l.requestId, l.motivo]), [
    ['reenviar', segundo.request_id, null], ['reenviar', terceiro.request_id, 'memory.transport.invalid'],
    ['descartar', terceiro.request_id, 'memory.transport.invalid'], ['descartar', ilegivel, null],
    ['entregar', pedido.request_id, 'memory.destination.missing'], ['reenviar', pedido.request_id, null],
  ]);
  assert.equal(linhas[0].requestHash, hashDoPedido(segundo));
  for (const texto of [pedido.payload.title, pedido.payload.content, e.conexao, 'login-exemplo']) assert.ok(!log.includes(texto));
  assert.equal(fs.statSync(path.join(e.time, 'fila.log')).mode & 0o7777, 0o600);
}));

/** O ambiente de quem envia, sem o desligamento que os outros casos usam. */
const comInicio = ({ env: { ORK_FILA_DO_TIME: _, ...ligado } }: Entrega): NodeJS.ProcessEnv => ligado;

/** Espera outro processo chegar a um ponto. O limite só evita que o caso fique preso. */
async function esperarQue(pronto: () => boolean, falta: string): Promise<void> {
  for (const limite = Date.now() + 60_000; !pronto();) {
    assert.ok(Date.now() < limite, falta);
    await new Promise((resolver) => { setTimeout(resolver, 20); });
  }
}
/** Quem entrega larga a trava depois da última gravação. */
const esperarEntregador = (e: Entrega) => adquirirTravaPortatil(path.join(e.time, 'entrega'), 'fim do caso', { esperarMs: 60_000 })!.liberar();

test('RM121F3-FILA semespera: o envio volta com o pedido no disco enquanto o orkmind ainda está parado', () => comEntrega(async (e) => {
  e.orkmind.reagir({ padrao: { faz: 'cala' } });
  const enviar = (id: string, iniciar?: boolean) => {
    const registro = { ...corpus.examples.memory_submit.payload, id,
      author: { person_id: 'github:github.com/42', machine_id: criarChaveDaMaquina(e.env).machineId, profile: 'builder' } };
    const prova = emitirProva({ registroSha256: digest(registro), tenantId: e.destino.tenantId, timeId: e.destino.timeId });
    return enfileirarMemoria({ registro, catalogo, destino: e.destino, requestId: randomUUID(), criadoEm: e.agora().toISOString(), prova },
      { env: comInicio(e), relogio: e.agora, iniciar });
  };
  const r = enviar('memoria-a');
  assert.equal(r.entregaIniciada, true);
  assert.deepEqual(e.ids(), [r.requestId]);
  try {
    await esperarQue(() => e.orkmind.calados().length > 0, 'o orkmind de teste não chegou a ler o pedido');
    // Se o envio esperasse a entrega, este processo já teria sido encerrado no prazo do transporte.
    const [pid] = e.orkmind.calados();
    assert.doesNotThrow(() => process.kill(pid, 0), 'o orkmind terminou antes de o envio voltar');
    assert.deepEqual(e.orkmind.chamadas().map((c) => c.pid), [pid]);
    assert.deepEqual(e.orkmind.entradas(), [fs.readFileSync(path.join(e.time, 'fila', `${r.requestId}.json`))]);
    // No lote, quem chama abre uma entrega só no fim.
    assert.equal(enviar('memoria-b', false).entregaIniciada, false);
    assert.equal(e.ids().length, 2);
  } finally {
    e.orkmind.reagir({ padrao: atende });
    for (const pid of e.orkmind.calados()) try { process.kill(pid, 'SIGKILL'); } catch { /* já terminou no prazo */ }
    esperarEntregador(e);
  }
  // A mesma rodada levou o segundo, e o primeiro ficou com a marca.
  assert.deepEqual(e.ids(), [r.requestId]);
  assert.deepEqual([lerItem(r.requestId, e.env)?.estado?.tentativas, lerItem(r.requestId, e.env)?.estado?.incerta], [1, true]);
}));

/** O que uma batida respondeu, as entregas que ela abriu e o que ela registrou sobre a rede da pessoa. */
interface Batida { resposta: Valor; abertas: Valor[]; rede: Valor[] }

/** Batidas como as do cron: `pulse-delivery.js` em processo próprio, sem CLI de forja no PATH. */
async function comBatida(executar: (e: Entrega, bater: (env?: NodeJS.ProcessEnv) => Batida) => Promise<void>): Promise<void> {
  const projeto = projetoTemporario('rm121f3-batida');
  try {
    await comEntrega(async (e) => {
      const usuario = e.env.ORK_USUARIO_DIR!, ferramentas = path.join(e.pasta, 'ferramentas');
      fs.mkdirSync(ferramentas);
      fs.symlinkSync(noPath('git')!, path.join(ferramentas, 'git'));
      const antes = process.env.ORK_USUARIO_DIR;
      process.env.ORK_USUARIO_DIR = usuario;
      try { gravarConfigDaRede({ membro: true, forja: 'github', host: 'github.com', dono: 'pessoa', repositorio: 'rede' }); }
      finally { if (antes === undefined) delete process.env.ORK_USUARIO_DIR; else process.env.ORK_USUARIO_DIR = antes; }

      const abertas = path.join(e.pasta, 'abertas.jsonl'), espiao = path.join(e.pasta, 'espiao.cjs');
      const varredura = path.join(projeto.dir, '.orkastery', 'monitor', 'hitl.log');
      const [redeLog, vezDaRede] = ['rede.log', 'tentativa.json'].map((nome) => path.join(usuario, 'rede', nome));
      // Vale só no processo da batida: anota cada entrega que ela abre e se a varredura e a rede já tinham acontecido.
      fs.writeFileSync(espiao, `
        const processos = require('node:child_process'), fs = require('node:fs');
        const [abertas, varredura, rede] = ${JSON.stringify([abertas, varredura, redeLog])};
        for (const nome of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
          const original = processos[nome];
          processos[nome] = function (programa, args, opcoes) {
            if ([programa].concat(args).join(' ').includes(' entregar')) fs.appendFileSync(abertas, JSON.stringify({ nome, args: args.slice(1),
              separado: opcoes.detached, saida: opcoes.stdio, varreu: fs.existsSync(varredura), publicou: fs.existsSync(rede) }) + '\\n');
            return original.apply(this, arguments);
          };
        }`);
      const linhas = (arquivo: string): Valor[] =>
        fs.existsSync(arquivo) ? fs.readFileSync(arquivo, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Valor) : [];
      await executar(e, (env = comInicio(e)) => {
        for (const arquivo of [abertas, varredura, redeLog, vezDaRede]) fs.rmSync(arquivo, { force: true });
        const r = spawnSync(process.execPath, ['--require', espiao, require.resolve('../src/pulse-delivery'), projeto.dir], {
          cwd: projeto.dir, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL',
          env: { ...env, PATH: ferramentas, ORK_BINARIOS_EXTRA: '', ORK_MAQUINA: 'maquina-cron' },
        });
        assert.ok(r.stdout.startsWith('{'), `a batida não respondeu: ${r.stdout}${r.stderr}`);
        return { resposta: { ...JSON.parse(r.stdout), saiu: r.status }, abertas: linhas(abertas), rede: linhas(redeLog).map(({ ts: _, ...l }) => l) };
      });
    });
  } finally { projeto.limpar(); }
}

/** A única entrega que a batida pode abrir: em processo separado, depois da varredura e antes da rede. */
const ENTREGA_DA_BATIDA = { nome: 'spawn', args: ['memory', 'time', 'entregar', '--silencioso'], separado: true, saida: 'ignore', varreu: true, publicou: false };
const daqui = (minutos: number) => new Date(Date.now() + minutos * MINUTO).toISOString();

test('RM121F3-BATIDA vencido: a batida entrega em processo separado, e uma fila com defeito não muda o resto dela', () => comBatida(async (e, bater) => {
  const semFila = bater();
  assert.deepEqual([semFila.abertas, semFila.rede.map((l) => [l.origem, l.acao])], [[], [['pulse', 'falhou']]]);

  const [nunca, falhou, espera] = e.enfileirar(3), bytes = [nunca, falhou].map((p) => canonical(p)).sort();
  gravarEstado(falhou.request_id, comEstado({ proximaTentativaEm: daqui(-1) }), e.env);
  gravarEstado(espera.request_id, comEstado({ proximaTentativaEm: null, esperaBuilder: true }), e.env);
  // Pasta que o ork recusa ler: a varredura e a rede seguem iguais.
  const fila = path.join(e.time, 'fila');
  fs.chmodSync(fila, 0o755);
  assert.throws(() => listarFila(e.env), recusa('memory.queue.insecure'));
  assert.deepEqual(bater(), semFila);
  fs.chmodSync(fila, 0o700);
  assert.equal(e.orkmind.chamadas().length, 0);

  assert.deepEqual(bater(), { ...semFila, abertas: [ENTREGA_DA_BATIDA] });
  await esperarQue(() => e.ids().length === 1, 'a entrega da batida não terminou');
  esperarEntregador(e);
  assert.deepEqual(e.ids(), [espera.request_id]);
  assert.deepEqual(guardou(e.orkmind), idsDosPedidos([nunca, falhou]).sort());
  assert.deepEqual(e.orkmind.entradas().map(String).sort(), bytes);
}));

test('RM121F3-BATIDA nadavencido: fila vazia, item na espera, à espera do builder ou ilegível não abrem processo', () => comBatida(async (e, bater) => {
  assert.deepEqual(bater().abertas, []);
  assert.ok(!fs.existsSync(path.join(e.time, 'fila')));

  const [espera, builder] = e.enfileirar(2);
  gravarEstado(espera.request_id, comEstado({ proximaTentativaEm: daqui(60) }), e.env);
  gravarEstado(builder.request_id, comEstado({ proximaTentativaEm: null, esperaBuilder: true }), e.env);
  fs.writeFileSync(path.join(e.time, 'fila', `${randomUUID()}.json`), '{', { mode: 0o600 });
  const antes = foto(e.time);
  assert.deepEqual(bater().abertas, []);
  assert.deepEqual(foto(e.time), antes);
  assert.equal(e.orkmind.chamadas().length, 0);

  // O par que passa: a hora do primeiro chega.
  gravarEstado(espera.request_id, comEstado({ proximaTentativaEm: daqui(-1) }), e.env);
  assert.deepEqual(bater().abertas, [ENTREGA_DA_BATIDA]);
  await esperarQue(() => guardou(e.orkmind).length === 1 && e.ids().length === 2, 'a entrega da batida não terminou');
  esperarEntregador(e);
  assert.deepEqual(guardou(e.orkmind), [espera.request_id]);
}));

test('RM121F3-BATIDA desligada: com ORK_FILA_DO_TIME=0 nem o envio nem a batida abrem processo, e entregar continua funcionando', () => comBatida(async (e, bater) => {
  // `enfileirar` já confere que o envio não abriu a entrega.
  const [pedido] = e.enfileirar(1);
  assert.equal(e.env.ORK_FILA_DO_TIME, '0');
  assert.deepEqual(bater(e.env).abertas, []);
  assert.deepEqual([e.ids(), e.orkmind.chamadas().length], [[pedido.request_id], 0]);

  const r = spawnSync(process.execPath, [require.resolve('../src/index'), 'memory', 'time', 'entregar', '--json'],
    { cwd: e.pasta, env: e.env, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).tentativas.map((t: Valor) => [t.requestId, t.resultado]), [[pedido.request_id, 'recebido']]);
  assert.deepEqual(e.ids(), []);

  // O par que passa: a mesma batida, sem o desligamento.
  e.enfileirar(1);
  assert.deepEqual(bater().abertas, [ENTREGA_DA_BATIDA]);
  await esperarQue(() => e.ids().length === 0, 'a entrega da batida não terminou');
  esperarEntregador(e);
}));

test('RM121F3-PRIVADO semcomando: nenhuma das nove ações da F3 nem ferramenta MCP de fora da F4 cria pedido numa fila vazia', async () => {
  const repositorio = 'repos/empresa-exemplo/rede', conta = { id: 42, login: 'login-exemplo' };
  const url = 'https://github.com/empresa-exemplo/rede/issues/5#issuecomment-1001';
  for (const comPasta of [false, true]) {
    await comEntrega((e) => {
      const fila = path.join(e.time, 'fila');
      if (comPasta) { const [p] = e.enfileirar(1); removerItem(p.request_id, e.env); }
      let corpo = '';
      const comentario = () => http(200, { id: 1001, body: corpo, user: conta, created_at: '2026-12-28T12:00:00Z', updated_at: '2026-12-28T12:00:00Z' });
      const { rodar } = cliFalsa([
        { quando: login, responde: ok('') }, { quando: api('user'), responde: http(200, conta) },
        { quando: api(repositorio), responde: http(200, { full_name: 'empresa-exemplo/rede', clone_url: 'https://github.com/empresa-exemplo/rede.git', visibility: 'private' }) },
        { quando: api(`${repositorio}/issues/5`), responde: http(200, { number: 5 }) },
        { quando: api(`${repositorio}/issues/5/comments`), responde: (c) => { corpo = JSON.parse(c.entrada!).body; return comentario(); } },
        { quando: api(`${repositorio}/issues/comments/1001`), responde: comentario },
      ]);
      const terminal = { interativo: true, perguntar: () => 'publicar' };
      const id = randomUUID(), semItem = 'memory.queue.item-missing';
      const acoes: [acao: string, posicionais: string[], opcoes: Record<string, string | boolean>, motivo?: string][] = [
        ['configurar', [], { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo', segredo: 'time-exemplo', orkmind: e.orkmind.caminho }],
        ['declarar', [], {}], ['declarar', [], { issue: '5' }], ['cadastro', [], { comentario: url }], ['conferir', [], {}], ['fila', [], {}],
        ['reenviar', [], { todos: true }], ['reenviar', [id], {}, semItem], ['refazer', [id], {}, semItem],
        ['descartar', [id], { confirmar: true }, semItem], ['entregar', [], {}],
      ];
      const daF3 = ['cadastro', 'conferir', 'configurar', 'declarar', 'descartar', 'entregar', 'fila', 'reenviar', 'refazer'];
      assert.deepEqual([...new Set(acoes.map(([acao]) => acao))].sort(), daF3);
      assert.deepEqual(daF3.filter((acao) => !(ACOES_DO_TIME as readonly string[]).includes(acao)), []);
      for (const [acao, posicionais, opcoes, motivo] of acoes) {
        const r = executarCliDoTime(acao, posicionais, { ...opcoes, json: true }, 'pt-BR', comInicio(e),
          { relogio: e.agora, terminal, forja: { rodar, logins: new Map() } });
        // Cada ação chega ao fim: uma recusa antes da hora não provaria nada.
        assert.deepEqual([r.codigo, JSON.parse(r.stdout).motivo], motivo ? [1, motivo] : [0, undefined], `${acao}: ${r.stdout}`);
        assert.deepEqual(fs.existsSync(fila) ? fs.readdirSync(fila) : [], [], acao);
      }
      assert.deepEqual(e.orkmind.entradas().map((b) => JSON.parse(String(b)).operation), ['identity.check']);
      // O par: com um pedido na fila, a mesma leitura o vê.
      const [pedido] = e.enfileirar(1);
      assert.deepEqual(fs.readdirSync(fila), [`${pedido.request_id}.json`]);
    });
  }

  // Só o módulo da entrega usa quem grava pedido, e só o da confirmação pode usar a função que põe memória na fila.
  const fontes = (fs.readdirSync(path.join(raiz, 'core/src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  const quemImporta = (funcao: string, modulo: string) => fontes.filter((f) =>
    new RegExp(`import [^;]*\\b${funcao}\\b[^;]*/${modulo}'`).test(fs.readFileSync(path.join(raiz, 'core/src', f), 'utf8')));
  assert.deepEqual(quemImporta('gravarPedido', 'team-queue'), ['team-delivery.ts']);
  assert.deepEqual(quemImporta('enfileirarMemoria', 'team-delivery').filter((f) => f !== 'team-confirmation.ts'), []);
  const projeto = projetoTemporario('rm121f3-mcp');
  const servidor = criarServidorMcp({ projeto: projeto.dir, host: 'claude-code' }), cliente = new Client({ name: 'rm121f3', version: '1' });
  try {
    const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
    await servidor.connect(doServidor);
    await cliente.connect(doCliente);
    const { tools } = await cliente.listTools();
    assert.ok(tools.some((t) => t.name === 'ork_brain_status'));
    // As da F4 criam rascunho e pedem a confirmação; os casos delas ficam nos testes da F4.
    for (const t of tools.filter(({ name }) => !name.startsWith('ork_team_memory_'))) assert.doesNotMatch(JSON.stringify(t), /memory[ ._]time|memory\.submit|time-destinos|fila do time|enfileirarMemoria/i, t.name);
  } finally { await cliente.close(); await servidor.close(); projeto.limpar(); }
});
