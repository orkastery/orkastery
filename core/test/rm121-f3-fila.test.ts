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
import { LIMITE_DO_PEDIDO_EM_BYTES, chavePublicaDaMaquina, machineIdDaChavePublica, montarPedido } from '../src/team-identity-contract';
import {
  EstadoDoItem, PedidoDeMemoria, gravarEstado, gravarPedido, lerItem, limparFila, listarFila, removerItem,
} from '../src/team-queue';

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
