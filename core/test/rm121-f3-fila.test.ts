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
import { InjecaoDoAcessoRelativo, operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { canonical } from '../src/company-brain-contract';
import type { DestinoDoTime } from '../src/team-destination';
import {
  LIMITE_DO_PEDIDO_EM_BYTES, PedidoIdentificado, chavePublicaDaMaquina, hashDoPedido, machineIdDaChavePublica, montarPedido,
} from '../src/team-identity-contract';
import {
  EstadoDoItem, PedidoDeMemoria, gravarEstado, gravarPedido, lerItem, limparFila, listarFila, removerItem,
} from '../src/team-queue';
import { OpcoesDoTransporte, enviarAoOrkmind } from '../src/team-transport';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';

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
  proximaTentativaEm: '2026-12-28T12:12:00.000Z', incerta: true, esperaBuilder: false, ...mudancas,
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
  ]) {
    fs.writeFileSync(doEstado, conteudo);
    const item = lerItem(um.request_id, env);
    assert.deepEqual(item?.pedido, um, nome);
    assert.deepEqual(item?.estado, { tentativas: 0, ultimoMotivo: null, ultimaTentativaEm: null, proximaTentativaEm: null,
      incerta: true, esperaBuilder: false }, nome);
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
