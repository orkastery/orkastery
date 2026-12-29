/**
 * RM-121 F4: por onde uma memória do time pode sair desta máquina, e os comandos da marcação. Nenhum caso fala com
 * `orkmind` real, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { digest } from '../src/company-brain-contract';
import { registrarDecisao } from '../src/decisao-autonoma';
import { caminhoLedger, registrar } from '../src/ledger';
import { Locale, localeAtivo } from '../src/locale';
import { exigirManifesto } from '../src/manifest';
import { criarServidorMcp } from '../src/mcp-server';
import { montarPulse } from '../src/pulse';
import { varrerPulse } from '../src/pulse-delivery';
import { AcaoDoTime, DependenciasCliDoTime, SaidaCliDoTime, executarCliDoTime } from '../src/team-cli';
import { confirmarNoTerminal } from '../src/team-confirmation';
import { ProvaDaConfirmacao, emitirProva } from '../src/team-confirmation-proof';
import { enfileirarMemoria } from '../src/team-delivery';
import { gravarDestino } from '../src/team-destination';
import { criarRascunho, listarRascunhos, montarRegistro } from '../src/team-draft';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { listarFila } from '../src/team-queue';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { ProjetoDeTeste, projetoTemporario } from './apoio';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, itemDoCatalogo, marcacao, recusa } from './apoio-marcacao-ao-time';
import { EN, PT, cenario, orkEm } from './locale-apoio';

const FONTES = path.resolve(__dirname, '../../src');

test('RM121F4-SAIDA unica: um módulo só põe memória na fila, e sem a prova da confirmação a chamada é recusada', () => comCasaDaMarcacao((casa) => {
  const { env, time, destino } = casa;
  // O nome da função, em qualquer uso: um `import *` ou um `require` também aparecem.
  const fontes = (fs.readdirSync(FONTES, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  const quemCita = (funcao: string): string[] => fontes.filter((f) =>
    new RegExp(`\\b${funcao}\\b`).test(fs.readFileSync(path.join(FONTES, f), 'utf8'))).sort();
  assert.deepEqual(quemCita('enfileirarMemoria'), ['team-confirmation.ts', 'team-delivery.ts']);
  assert.deepEqual(quemCita('emitirProva'), ['team-confirmation-proof.ts', 'team-confirmation.ts']);

  casa.guardarCatalogo();
  const criadoEm = casa.relogio().toISOString(), itens = CATALOGO as ItemDoCatalogo[];
  const registro = montarRegistro({ ...marcacao(), id: randomUUID() }, destino, itens, env);
  const outro = montarRegistro({ ...marcacao({ titulo: 'Outro título' }), id: registro.id }, destino, itens, env);
  const provaDe = (r: object, mais: { tenantId?: string; timeId?: string } = {}): ProvaDaConfirmacao =>
    emitirProva({ registroSha256: digest(r), tenantId: destino.tenantId, timeId: destino.timeId, ...mais });
  const enfileirar = (prova: unknown, r: object = registro) => enfileirarMemoria(
    { registro: r, catalogo: itens, destino, requestId: randomUUID(), criadoEm, prova: prova as ProvaDaConfirmacao }, { env });
  const recusada = (nome: string, prova: unknown, r?: object): void => {
    const antes = foto(time);
    assert.throws(() => enfileirar(prova, r), recusa('memory.confirmation.required'), nome);
    assert.deepEqual(foto(time), antes, nome);
  };
  for (const prova of [undefined, null, true, 'enviar', {}, { registroSha256: digest(registro), tenantId: destino.tenantId, timeId: destino.timeId }]) {
    recusada(`sem prova: ${JSON.stringify(prova)}`, prova);
  }
  const deOutro = provaDe(outro);
  recusada('de outro registro', deOutro);
  recusada('a recusada não vale depois', deOutro, outro);
  recusada('de outro time', provaDe(registro, { timeId: 'outro-time' }));
  recusada('de outro tenant', provaDe(registro, { tenantId: 'outra-empresa' }));

  // O par que passa: a prova deste registro, uma vez.
  const prova = provaDe(registro), { requestId } = enfileirar(prova);
  assert.deepEqual(listarFila(env).map((i) => [i.requestId, digest(i.pedido!.payload)]), [[requestId, digest(registro)]]);
  recusada('já usada', prova);
  recusada('já usada, com outro registro', prova, outro);
}));

test('RM121F4-SAIDA lote: de três memórias com uma tirada, chegam dois pedidos à instância, e nenhum antes da última resposta', () => comCasaDaMarcacao(async (casa) => {
  const { env, orkmind, relogio } = casa;
  casa.guardarCatalogo();
  const [a, b, c] = ['Primeira', 'Segunda', 'Terceira'].map((titulo) => criarRascunho(marcacao({ titulo }), { env, relogio }));
  const pedidos = () => orkmind.entradas().map((bytes) => JSON.parse(String(bytes)) as { operation: string; payload: { id: string } });
  const envios = () => pedidos().filter((p) => p.operation === 'memory.submit').map((p) => p.payload.id);
  // O papel do `ork` que a entrega abre: registra a abertura, entrega a fila e avisa quando termina.
  const cli = path.join(casa.pasta, 'ork.js'), aberturas = path.join(casa.pasta, 'aberturas'), fim = path.join(casa.pasta, 'fim');
  fs.writeFileSync(cli, `const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(aberturas)}, process.argv.slice(2).join(' ') + '\\n');
    require(${JSON.stringify(require.resolve('../src/team-delivery'))}).entregarFila();
    fs.writeFileSync(${JSON.stringify(fim)}, '');`);
  const { ORK_FILA_DO_TIME: _, ...comEntrega } = env;
  const respostas = ['enviar', 'tirar', 'enviar'];
  const terminal = { interativo: true, perguntar: () => {
    assert.deepEqual([envios(), listarFila(env), fs.existsSync(aberturas)], [[], [], false]);
    return respostas.shift()!;
  } };
  const lote = confirmarNoTerminal([a.id, b.id, c.id], { env: comEntrega, relogio, cli, terminal });
  assert.deepEqual([respostas.length, lote.falha, lote.entregaIniciada], [0, null, true]);
  assert.deepEqual(lote.memorias.map((m) => m.estado), ['enviada', 'tirada', 'enviada']);
  for (const limite = Date.now() + 60_000; !fs.existsSync(fim);) {
    assert.ok(Date.now() < limite, 'a entrega não terminou');
    await new Promise((resolver) => { setTimeout(resolver, 20); });
  }
  // Uma entrega só, com um pedido por memória aprovada.
  assert.equal(fs.readFileSync(aberturas, 'utf8'), 'memory time entregar --silencioso\n');
  assert.deepEqual(envios().sort(), [a.id, c.id].sort());
  assert.deepEqual(Object.keys(orkmind.guardados()), lote.memorias.flatMap((m) => m.requestId ?? []).sort());
  assert.deepEqual(listarFila(env), []);
  assert.deepEqual(listarRascunhos(env).filter((r) => r.rascunho).map((r) => r.id), [b.id]);
}));

/* --------------------------------------------------------------- comandos */

type Opcoes = Record<string, string | boolean>;
type Valor = Record<string, any>;
const TITULO = 'Título de teste da memória', CONTEUDO = 'Conteúdo de teste da memória.\nCom duas linhas.';
/** As opções de `marcar` que o catálogo do apoio aceita, com os nomes que o builder digita. */
const MARCAR: Opcoes = { titulo: TITULO, conteudo: CONTEUDO, importancia: 'Obrigatória', contexto: 'sistema:sistema-exemplo',
  tags: 'arquitetura=plataforma:plataforma-exemplo, fábrica=component:componente-exemplo' };
const LINGUAS: readonly Locale[] = ['pt-BR', 'en'];

const comando = ({ env, relogio }: CasaDaMarcacao, mais: DependenciasCliDoTime = {}) =>
  (acao: string, posicionais: string[] = [], opcoes: Opcoes = {}, locale: Locale = 'pt-BR'): SaidaCliDoTime =>
    executarCliDoTime(acao, posicionais, opcoes, locale, env, { relogio, ...mais });

/** Cria uma thread que terminou o GOAL com esta decisão registrada, e devolve o id. */
function threadComDecisao(carregado: ProjetoDeTeste['carregado'], nome: string, decidido: string): string {
  const { id } = novaThread(carregado, { nome, modo: 'auto' }).thread;
  registrarDecisao(carregado.raiz, id, { decidido, porque: 'o porquê', comoMudar: 'como mudar', custoDeReverter: { agora: 'pouco', depois: 'pouco' },
    criterio: { tipo: 'manifesto', referencia: 'project.name' }, quemDecidiu: 'sessão de teste', evidencia: 'medição do teste' });
  registrar(dirThread(carregado.raiz, id), id, 'phase_result', { fase: 'GOAL', classificacao: 'fase_concluida', ok: true });
  return id;
}

/** Um projeto com uma thread que terminou o GOAL com uma decisão registrada. */
function comDecisao(nome: string, executar: (p: ProjetoDeTeste, thread: string, dir: string) => void): void {
  const p = projetoTemporario(`rm121f4-${nome}`);
  try {
    const id = threadComDecisao(p.carregado, nome, TITULO);
    executar(p, id, dirThread(p.dir, id));
  } finally { p.limpar(); }
}

/** Confere que, até agora, a fila está vazia e a instância só recebeu pedidos de catálogo, sem nenhum destes textos. */
function conferirQueNadaSaiu({ env, orkmind }: CasaDaMarcacao, textos: readonly string[]): void {
  assert.deepEqual(listarFila(env), []);
  const entradas = orkmind.entradas().map(String);
  assert.ok(entradas.length > 0 && entradas.every((e) => JSON.parse(e).operation === 'catalog.read'));
  for (const texto of textos) assert.ok(!entradas.some((e) => e.includes(texto)), texto);
}

/** Confere que a fila só tem o registro da prévia e que a instância recebe um pedido só, com ele. */
function conferirEntrega({ env, orkmind }: CasaDaMarcacao, registro: Valor, rodar: ReturnType<typeof comando>): void {
  const [item, ...outros] = listarFila(env);
  assert.deepEqual([outros, item.pedido!.operation, item.pedido!.payload], [[], 'memory.submit', registro]);
  assert.equal(rodar('entregar').codigo, 0);
  const envios = orkmind.entradas().map((b) => JSON.parse(String(b)) as Valor).filter((p) => p.operation !== 'catalog.read');
  assert.deepEqual(envios.map((p) => [p.request_id, p.operation, p.payload]), [[item.requestId, 'memory.submit', registro]]);
  assert.deepEqual(listarFila(env), []);
}

/** Confere que nada saiu até a resposta e que, depois dela, a instância recebe só o registro da prévia. */
function confirmarEEntregar(casa: CasaDaMarcacao, id: string, textos: readonly string[], mais: DependenciasCliDoTime = {}): void {
  const rodar = comando(casa, mais), nadaSaiu = () => conferirQueNadaSaiu(casa, [id, ...textos]);
  const { registro } = JSON.parse(rodar('previa', [id], { json: true }).stdout) as Valor;
  nadaSaiu();
  const perguntas: string[] = [];
  const terminal = { interativo: true, perguntar: (texto: string) => { perguntas.push(texto); nadaSaiu(); return 'enviar'; } };
  const feito = comando(casa, { ...mais, terminal })('confirmar', [id]);
  assert.equal(feito.codigo, 0, feito.stderr);
  assert.equal(perguntas.length, 1);
  for (const texto of [id, ...textos]) assert.ok(perguntas[0].includes(texto), texto);
  assert.match(feito.stdout, new RegExp(`^Na fila: ${id} \\(envio [0-9a-f-]{36}\\)\\.\n`));
  conferirEntrega(casa, registro, rodar);
}

test('RM121F4-SAIDA terminal: do comando à instância, nada sai antes da resposta, e depois sai o registro da prévia', () => comCasaDaMarcacao((casa) => {
  const { env, orkmind } = casa, rodar = comando(casa);
  orkmind.reagir({ padrao: { faz: 'atende' }, catalogo: CATALOGO });
  // Sem catálogo guardado, `marcar` o pede uma vez.
  const marcada = JSON.parse(rodar('marcar', [], { ...MARCAR, json: true }).stdout) as Valor, { id } = marcada.rascunho;
  assert.deepEqual([marcada.rascunho.estado, marcada.rascunho.importancia, marcada.rascunho.contexto, marcada.rascunho.tags],
    ['rascunho', 'mandatory', { kind: 'system', id: 'sistema-exemplo' }, [
      { layer: 'architecture', context: { kind: 'platform', id: 'plataforma-exemplo' } },
      { layer: 'factory', context: { kind: 'component', id: 'componente-exemplo' } }]]);

  // A prévia sai na saída padrão, com tudo o que será assinado e as datas do que estava guardado.
  const previa = rodar('previa', [id]);
  assert.deepEqual([previa.codigo, previa.stderr], [0, '']);
  for (const texto of [id, TITULO, ...CONTEUDO.split('\n'), 'O catálogo é o guardado nesta máquina', 'O perfil é o guardado nesta máquina']) {
    assert.ok(previa.stdout.includes(texto), texto);
  }
  // Outra resposta para o lote: nada na fila, e o rascunho fica igual.
  const antes = foto(casa.rascunhos);
  const parado = comando(casa, { terminal: { interativo: true, perguntar: () => 'sim' } })('confirmar', [id]);
  assert.deepEqual([parado.codigo, parado.stdout, parado.stderr.split(':')[0]], [1, '', 'memory.confirmation.unconfirmed']);
  assert.deepEqual([listarFila(env), foto(casa.rascunhos)], [[], antes]);
  confirmarEEntregar(casa, id, [TITULO, ...CONTEUDO.split('\n')]);
  assert.match(rodar('rascunhos').stdout, new RegExp(`^1 memória\n  ${id}  enviada, time time-exemplo .*\n$`));

  // O conteúdo de um arquivo chega inteiro, e o rascunho muda só no que foi dado.
  const arquivo = path.join(casa.pasta, 'conteudo.md');
  fs.writeFileSync(arquivo, CONTEUDO);
  const { conteudo: _, ...semConteudo } = MARCAR;
  const outra = JSON.parse(rodar('marcar', [], { ...semConteudo, arquivo, json: true }).stdout).rascunho as Valor;
  const mudada = JSON.parse(rodar('marcar', [], { rascunho: outra.id, importancia: 'low', json: true }).stdout).rascunho as Valor;
  assert.deepEqual(mudada, { ...outra, importancia: 'low' });
  assert.equal(JSON.parse(rodar('previa', [outra.id], { json: true }).stdout).registro.content, CONTEUDO);
  const todos = comando(casa, { terminal: { interativo: true, perguntar: () => 'tirar' } })('confirmar', [], { todos: true });
  assert.deepEqual([todos.codigo, todos.stdout], [0, `Fora do envio: ${outra.id}. Ela continua rascunho.\n`]);
}));

/** Roda com estas variáveis no ambiente do processo, que é de onde o servidor MCP e o `ork pulse` leem a pasta do usuário. */
async function comAmbiente<T>(env: NodeJS.ProcessEnv, executar: () => T | Promise<T>): Promise<T> {
  const mudar = (de: NodeJS.ProcessEnv): void => {
    for (const [nome, valor] of Object.entries(de)) if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
  };
  const anterior = Object.fromEntries(Object.keys(env).map((nome) => [nome, process.env[nome]]));
  mudar(env);
  try { return await executar(); } finally { mudar(anterior); }
}

test('RM121F4-SAIDA mcp: das ferramentas do servidor do dono à instância, nada sai antes da resposta do diálogo', () => comCasaDaMarcacao(async (casa) => {
  casa.orkmind.reagir({ padrao: { faz: 'atende' }, catalogo: CATALOGO });
  const p = projetoTemporario('rm121f4-mcp'), textos = [TITULO, ...CONTEUDO.split('\n')];
  // O servidor usa o relógio da máquina, então a prévia e a entrega usam o mesmo.
  const rodar = comando(casa, { relogio: () => new Date() });
  try {
    // Quem roda os testes pode ser uma sessão despachada. A marca dela não é a do caso.
    await comAmbiente({ ...casa.env, ORK_DISPATCH_ID: undefined, ORK_DISPATCH_THREAD: undefined }, async () => {
      const client = new Client({ name: 'cliente-de-teste', version: '1' }, { capabilities: { elicitation: { form: {} } } });
      const dialogos: string[] = [], respostas = ['tirar', 'enviar'];
      let id = '';
      client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
        conferirQueNadaSaiu(casa, [id, ...textos]);
        dialogos.push(params.message);
        return { action: 'accept', content: { resposta: respostas[dialogos.length - 1] } };
      });
      const server = criarServidorMcp({ projeto: p.dir, host: 'claude-code' });
      const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
      await server.connect(doServidor);
      await client.connect(doCliente);
      try {
        const chamar = async (name: string, args: Valor): Promise<Valor> => {
          const [{ text }] = (await client.callTool({ name, arguments: args })).content as { text: string }[];
          return JSON.parse(text) as Valor;
        };
        // Sem catálogo guardado, a ferramenta o pede à instância.
        const { titulo: _, conteudo: __, ...campos } = marcacao();
        const rascunho = await chamar('ork_team_memory_draft', { titulo: TITULO, conteudo: CONTEUDO, ...campos });
        assert.deepEqual([rascunho.ok, rascunho.estado], [true, 'rascunho'], JSON.stringify(rascunho));
        id = rascunho.id;
        conferirQueNadaSaiu(casa, [id, ...textos]);
        const { registro } = JSON.parse(rodar('previa', [id], { json: true }).stdout) as Valor;
        const confirmar = async () => (await chamar('ork_team_memory_confirm', { rascunhoIds: [id] })).memorias.map((m: Valor) => m.estado);
        assert.deepEqual(await confirmar(), ['tirada']);
        conferirQueNadaSaiu(casa, [id, ...textos]);
        assert.deepEqual(await confirmar(), ['enviada']);
        assert.equal(dialogos.length, 2);
        for (const mensagem of dialogos) for (const texto of [id, ...textos]) assert.ok(mensagem.includes(texto), texto);
        conferirEntrega(casa, registro, rodar);
      } finally { await client.close(); await server.close(); }
    });
  } finally { p.limpar(); }
}));

test('RM121F4-SAIDA candidata: a decisão da thread vira memória, e nada sai antes da resposta', () => comCasaDaMarcacao((casa) => comDecisao('candidata', (p, thread, dir) => {
  casa.guardarCatalogo();
  const projeto = { pastaDoProjeto: p.dir }, rodar = comando(casa, projeto);
  const json = (...args: Parameters<typeof rodar>): Valor => JSON.parse(rodar(args[0], args[1], { ...args[2], json: true }).stdout);
  const [candidata, ...outras] = json('candidatas').candidatas;
  assert.deepEqual([outras, candidata.thread, candidata.titulo], [[], thread, TITULO]);
  assert.equal(json('candidatas', [thread], { fase: 'goal' }).candidatas.length, 1);
  assert.deepEqual(json('candidatas', [thread], { fase: 'PLAN' }).candidatas, []);
  const { titulo: _, conteudo: __, ...semTexto } = MARCAR;
  const { rascunho } = json('marcar', [], { ...semTexto, candidata: candidata.id });
  assert.deepEqual(rascunho.origem, { tipo: 'decisao', thread, referencia: candidata.referencia, candidata: candidata.id });
  assert.deepEqual(json('candidatas').candidatas, []);
  confirmarEEntregar(casa, rascunho.id, [TITULO, 'Por quê: o porquê', 'Como mudar: como mudar'], projeto);

  // Um item de handoff também vira rascunho. Com dois, o comando pede qual, um por linha.
  fs.writeFileSync(path.join(dir, 'handoff.json'), JSON.stringify({ inline: [
    { id: 'item-1', titulo: 'Primeiro\x1b[2K\r\nitem', conteudo: 'Um' }, { id: 'item-2', titulo: 'Segundo item', conteudo: 'Dois' }] }));
  const ambiguo = rodar('marcar', [], { ...semTexto, handoff: thread });
  assert.deepEqual([ambiguo.codigo, ambiguo.stdout], [1, '']);
  assert.match(ambiguo.stderr, /^memory\.draft\.source-ambiguous: .+\nItens do handoff:\n {2}item-1 {2}Primeiro\[2K {2}item\n {2}item-2 {2}Segundo item\nAção: .*--item/);
  assert.equal(json('marcar', [], { ...semTexto, handoff: thread, item: 'item-2' }).rascunho.titulo, 'Segundo item');

  // Dispensar e apagar tiram a candidata da lista.
  const semThread = rodar('marcar', [], { ...semTexto, handoff: '../fora' });
  assert.match(semThread.stderr, /^memory\.draft\.source-missing: .+\(thread\)\n/);
  registrar(dir, thread, 'autonomous_decision', { fase: 'GOAL', decisao: 'sem pedido', quemDecidiu: 'a', evidencia: 'b', razao: 'c' });
  const aberta = lerThread(p.dir, thread);
  for (const id of ['D1', 'D2']) aberta.decisoes.push({ id, texto: `Decisão ${id}`, locked: true, decididaEm: aberta.criadaEm, decididaPor: 'pessoa' });
  gravarThread(p.dir, aberta);
  const [d1, d2] = json('candidatas').candidatas as Valor[];
  assert.match(rodar('candidatas', [], { dispensar: d1.id }).stdout, new RegExp(`^Dispensada: ${d1.id}\\.`));
  const daD2 = json('marcar', [], { ...semTexto, candidata: d2.id }).rascunho.id;
  assert.equal(rodar('apagar', [daD2], { confirmar: true }).stdout, `Apagado: ${daD2}.\nA candidata deste rascunho não volta à lista.\n`);
  assert.deepEqual(json('candidatas').candidatas, []);
})));

test('RM121F4-CLI uso: argumento a mais, opção sem valor e marca com valor saem 2 nas sete ações, sem mudar nada', () => comCasaDaMarcacao((casa) => comDecisao('uso', (p, thread) => {
  casa.guardarCatalogo();
  const { pasta, env, orkmind } = casa, { id } = criarRascunho(marcacao(), { env, relogio: casa.relogio });
  const terminal = { interativo: true, perguntar: (): string => { throw new Error('o uso errado não pergunta'); } };
  const rodar = comando(casa, { pastaDoProjeto: p.dir, terminal });
  const arquivo = (nome: string, conteudo: string | Buffer): string => { fs.writeFileSync(path.join(pasta, nome), conteudo); return path.join(pasta, nome); };
  const { conteudo: _, ...semConteudo } = MARCAR, tags = (texto: string): Opcoes => ({ ...MARCAR, tags: texto });
  const errados: [AcaoDoTime, string[], Opcoes, causa?: string][] = [
    ['catalogo', ['sobra'], {}], ['catalogo', [], { tenant: true }], ['catalogo', [], { time: ' ' }], ['catalogo', [], { guardado: 'sim' }],
    ['marcar', ['sobra'], MARCAR], ['marcar', [], { ...MARCAR, enviar: true }], ['marcar', [], { ...MARCAR, confirmar: true }],
    ...['titulo', 'conteudo', 'arquivo', 'importancia', 'contexto', 'tags', 'tenant', 'time', 'candidata', 'handoff', 'item', 'rascunho']
      .map((opcao): [AcaoDoTime, string[], Opcoes] => ['marcar', [], { ...MARCAR, [opcao]: true }]),
    ['marcar', [], { ...MARCAR, arquivo: arquivo('certo.md', CONTEUDO) }], ['marcar', [], { ...MARCAR, candidata: 'a', handoff: thread }], ['marcar', [], { ...MARCAR, item: 'a' }],
    ...[path.join(pasta, 'falta'), pasta, arquivo('grande.md', 'a'.repeat(80_001)), arquivo('latin1.md', Buffer.from([0x61, 0xe9, 0x62]))]
      .map((caminho): [AcaoDoTime, string[], Opcoes, string] => ['marcar', [], { ...semConteudo, arquivo: caminho }, '--arquivo']),
    ...['sistema', 'sistema:', 'outro:sistema-exemplo', ':sistema-exemplo', 'toString:x']
      .map((contexto): [AcaoDoTime, string[], Opcoes, string] => ['marcar', [], { ...MARCAR, contexto }, '--contexto']),
    ...['outra=sistema:sistema-exemplo', 'fabrica=sistema', 'fabrica=outro:a', 'fabrica=sistema:sistema-exemplo,', 'constructor']
      .map((texto): [AcaoDoTime, string[], Opcoes, string] => ['marcar', [], tags(texto), '--tags']),
    ['candidatas', [thread, 'sobra'], {}], ['candidatas', [], { fase: true }], ['candidatas', [], { dispensar: true }],
    ['candidatas', [], { fase: 'FIM' }, '--fase'], ['candidatas', ['ork-outra'], {}, 'thread'], ['candidatas', ['../fora'], {}, 'thread'],
    ['rascunhos', ['sobra'], {}], ['rascunhos', [], { todos: true }],
    ['previa', [], {}], ['previa', [id, id], {}], ['previa', [id], { confirmar: true }],
    ['confirmar', [], {}], ['confirmar', [id], { todos: true }], ['confirmar', [], { todos: id }], ['confirmar', [id], { enviar: true }],
    ['confirmar', [id], { resposta: 'enviar' }], ['confirmar', [id], { confirmar: true }],
    // `apagar --confirmar <id>`: o leitor de argumentos junta os dois, e isso não é uma confirmação.
    ['apagar', [], { confirmar: id }], ['apagar', [id], { confirmar: 'true' }], ['apagar', [], { confirmar: true }], ['apagar', [id], {}], ['apagar', [id, id], { confirmar: true }],
  ];
  assert.deepEqual([...new Set(errados.map(([acao]) => acao))], ['catalogo', 'marcar', 'candidatas', 'rascunhos', 'previa', 'confirmar', 'apagar']);
  const chamadas = orkmind.chamadas().length, antes = foto(pasta);
  for (const [acao, posicionais, opcoes, causa] of errados) {
    const nome = JSON.stringify([acao, posicionais, opcoes]).slice(0, 300), r = rodar(acao, posicionais, opcoes);
    assert.deepEqual([r.codigo, r.stdout], [2, ''], `${nome}\n${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^memory\\.usage\\.invalid: [^\n]+${causa ? ` \\(${causa}\\)` : ''}\\n(?:Aviso: .+\\n)*Ação: .+\\nuso: ork memory time ${acao} .+\\n$`), nome);
    const emJson = JSON.parse(rodar(acao, posicionais, { ...opcoes, json: true }).stdout) as Valor;
    assert.deepEqual([emJson.ok, emJson.motivo, emJson.causa], [false, 'memory.usage.invalid', causa], nome);
  }
  assert.match(rodar('apagar', [id]).stderr, /\nAviso: nada foi apagado; repita com `--confirmar`/);
  assert.deepEqual(foto(pasta), antes);
  assert.equal(orkmind.chamadas().length, chamadas);

  // Os pares certos, com o maior arquivo aceito em bytes e a camada sem contexto, que a F1 recusa com o motivo dela.
  const maior = arquivo('maior.md', '\u{1f600}'.repeat(20_000));
  assert.equal(rodar('marcar', [], { ...semConteudo, arquivo: maior }).codigo, 0);
  assert.match(rodar('marcar', [], tags('fabrica')).stderr, /^memory\.record\.layer-tag-context-missing: .+\nAção: .*--tags/);
  assert.equal(rodar('candidatas', [thread], { fase: 'GOAL' }).codigo, 0);
  assert.equal(rodar('apagar', [id], { confirmar: true }).codigo, 0);
  // Fora de um projeto, só quem lê as threads recusa.
  const fora = comando(casa, { pastaDoProjeto: pasta });
  assert.deepEqual([fora('rascunhos').codigo, fora('catalogo', [], { guardado: true }).codigo, fora('marcar', [], MARCAR).codigo], [0, 0, 0]);
  for (const r of [fora('candidatas'), fora('marcar', [], { ...MARCAR, candidata: 'a' }), fora('marcar', [], { ...MARCAR, handoff: 'a' })]) {
    assert.deepEqual([r.codigo, r.stderr.split(':')[0]], [1, 'memory.candidate.project-missing']);
  }
})));

test('RM121F4-CLI json: um resultado e uma recusa de cada ação são iguais nas duas línguas, e as listas saem com uma linha por item', () => comCasaDaMarcacao((casa) => comDecisao('json', (p, thread) => {
  const { env, pasta, orkmind } = casa, resposta = { valor: 'enviar' }, perguntas: string[] = [];
  const terminal = { interativo: true, perguntar: (texto: string) => { perguntas.push(texto); return resposta.valor; } };
  const rodar = comando(casa, { pastaDoProjeto: p.dir, terminal });
  /** O inglês roda numa cópia da pasta, para partir do mesmo estado. Só os UUID novos podem mudar. */
  const nasDuas = (acao: AcaoDoTime, posicionais: string[] = [], opcoes: Opcoes = {}): Valor => {
    const usuario = path.join(pasta, 'copia');
    fs.cpSync(env.ORK_USUARIO_DIR!, usuario, { recursive: true });
    // A cópia cria as pastas com o modo do processo, e as do time precisam ser só do dono.
    for (const nome of ['', ...fs.readdirSync(usuario, { recursive: true }) as string[]]) {
      if (fs.statSync(path.join(usuario, nome)).isDirectory()) fs.chmodSync(path.join(usuario, nome), 0o700);
    }
    const conhecidos = fs.existsSync(casa.rascunhos) ? fs.readdirSync(casa.rascunhos).join() : '';
    const en = comando({ ...casa, env: { ...env, ORK_USUARIO_DIR: usuario } }, { pastaDoProjeto: p.dir, terminal })(acao, posicionais, { ...opcoes, json: true }, 'en');
    fs.rmSync(usuario, { recursive: true });
    const pt = rodar(acao, posicionais, { ...opcoes, json: true });
    const semNovos = (r: SaidaCliDoTime) => ({ ...r, stdout: r.stdout.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => (conhecidos.includes(id) ? id : 'novo')) });
    assert.deepEqual(semNovos(en), semNovos(pt), acao);
    const { contrato, operacao, ...dados } = JSON.parse(pt.stdout) as Valor;
    assert.deepEqual([contrato, operacao, dados.ok, pt.stderr], ['ork.time-cli/v1', acao, pt.codigo === 0, '']);
    return { codigo: pt.codigo, ...dados };
  };
  const recusado = (motivo: string, mais: Valor = {}) => ({ codigo: 1, ok: false, motivo, ...mais });
  const semMemoria = (v: Valor): void => { for (const texto of [TITULO, ...CONTEUDO.split('\n')]) assert.ok(!JSON.stringify(v).includes(texto)); };

  assert.deepEqual(nasDuas('catalogo', [], { guardado: true }), recusado('memory.catalog.missing'));
  orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.query.invalid' } });
  assert.deepEqual(nasDuas('marcar', [], MARCAR), recusado('memory.catalog.missing', { causa: 'memory.query.invalid' }));
  orkmind.reagir({ padrao: { faz: 'atende' }, catalogo: CATALOGO });
  const lidoEm = casa.relogio().toISOString(), destino = { tenantId: 'empresa-exemplo', timeId: 'time-exemplo' };
  const doCatalogo = { codigo: 0, ok: true, catalogo: { ...destino, lidoEm, itens: CATALOGO.map(({ kind, id, title }) => ({ kind, id, title })) } };
  assert.deepEqual([nasDuas('catalogo'), nasDuas('catalogo', [], { guardado: true })], [doCatalogo, doCatalogo]);

  const { rascunho } = nasDuas('marcar', [], MARCAR), { id } = rascunho;
  assert.deepEqual(Object.keys(rascunho), ['id', 'estado', 'tenantId', 'timeId', 'titulo', 'importancia', 'contexto', 'tags', 'origem', 'criadoEm', 'mudadoEm', 'requestId']);
  assert.deepEqual(nasDuas('marcar', [], { ...MARCAR, importancia: 'urgente' }), recusado('memory.record.importance-invalid'));
  const segredo = ['gh', 'p_', 'a1B2'.repeat(9)].join('');
  assert.deepEqual(nasDuas('marcar', [], { ...MARCAR, conteudo: `linha\n${segredo}` }),
    recusado('memory.draft.secret', { segredos: [{ campo: 'content', tipo: 'token do GitHub', linha: 2 }] }));
  const emTexto = rodar('marcar', [], { ...MARCAR, conteudo: `linha\n${segredo}` });
  assert.match(emTexto.stderr, /^memory\.draft\.secret: .+\n {2}conteúdo, linha 2: token do GitHub\nAção: /);
  assert.ok(!emTexto.stderr.includes(segredo));

  const { candidatas: [candidata] } = nasDuas('candidatas');
  assert.deepEqual([candidata.thread, candidata.titulo, 'conteudo' in candidata], [thread, TITULO, false]);
  assert.equal(nasDuas('marcar', [], { ...MARCAR, candidata: candidata.id }).rascunho.origem.candidata, candidata.id);
  assert.deepEqual(nasDuas('candidatas', [], { dispensar: candidata.id }), recusado('memory.candidate.missing'));

  const falta = randomUUID();
  assert.equal(nasDuas('previa', [id]).registro.content, CONTEUDO);
  assert.deepEqual(nasDuas('previa', [falta]), recusado('memory.draft.missing'));
  // Em texto, a prévia sai na língua do comando, e a língua ativa volta.
  const [pt, en] = LINGUAS.map((locale) => rodar('previa', [id], {}, locale).stdout);
  assert.match(pt, /^Vai para a instância do time time-exemplo.*\n[^]*O catálogo é o guardado nesta máquina/);
  assert.match(en, /^Goes to the instance of team time-exemplo.*\n[^]*The catalog is the one saved on this machine/);
  assert.equal(localeAtivo(), 'pt-BR');

  const naoLida = randomUUID();
  fs.writeFileSync(path.join(casa.rascunhos, `${naoLida}.json`), '{', { mode: 0o600 });
  const { itens } = nasDuas('rascunhos');
  assert.deepEqual(itens.map((i: Valor) => i.estado), ['rascunho', 'rascunho', 'ilegivel']);
  assert.deepEqual(Object.keys(itens[2]).sort(), Object.keys(itens[0]).sort());

  assert.deepEqual(nasDuas('confirmar', [id, falta]), recusado('memory.draft.missing', { memoria: falta }));
  resposta.valor = 'outra';
  assert.deepEqual(nasDuas('confirmar', [id]), recusado('memory.confirmation.unconfirmed'));
  resposta.valor = 'enviar';
  perguntas.length = 0;
  const confirmado = nasDuas('confirmar', [id]);
  assert.deepEqual([confirmado.codigo, confirmado.entregaIniciada, confirmado.memorias.map((x: Valor) => [x.id, x.estado])], [0, false, [[id, 'enviada']]]);
  semMemoria(confirmado);
  assert.deepEqual(perguntas.map((x) => x.split(' ')[0]), ['Goes', 'Vai']);
  assert.deepEqual(nasDuas('previa', [id]), recusado('memory.draft.sent'));
  const recibo = nasDuas('rascunhos').itens.find((i: Valor) => i.id === id);
  assert.deepEqual([recibo.estado, recibo.titulo, recibo.requestId], ['enviada', null, confirmado.memorias[0].requestId]);

  assert.deepEqual(nasDuas('apagar', [id], { confirmar: true }), recusado('memory.draft.sent'));
  assert.deepEqual(nasDuas('apagar', [naoLida], { confirmar: true }), { codigo: 0, ok: true, id: naoLida, incerta: true, candidata: null });

  // Título com ESC, CR e quebra de linha: nas listas em texto, uma linha por item e nenhum desses caracteres.
  const sujo = 'Nome\x1b[2K\r\nda linha';
  casa.guardarCatalogo('builder', [...CATALOGO, { ...itemDoCatalogo('system', 'sujo'), title: sujo }]);
  assert.equal(rodar('marcar', [], { ...MARCAR, titulo: sujo }).codigo, 0);
  const aberta = lerThread(p.dir, thread);
  aberta.decisoes.push({ id: 'D1', texto: `Nome\x1b[2K\rda linha\noutra`, locked: true, decididaEm: aberta.criadaEm, decididaPor: 'pessoa' });
  gravarThread(p.dir, aberta);
  for (const [acao, opcoes, quantos] of [['catalogo', { guardado: true }, 5], ['rascunhos', {}, 3], ['candidatas', {}, 1]] as [AcaoDoTime, Opcoes, number][]) {
    for (const locale of LINGUAS) {
      const { stdout } = rodar(acao, [], opcoes, locale), linhas = stdout.split('\n');
      assert.deepEqual([linhas.length, linhas.at(-1)], [quantos + 2, ''], `${acao}: ${stdout}`);
      assert.ok(linhas.some((l) => /Nome\[2K +da linha$/.test(l)), stdout);
      assert.ok(!/[\x1b\r]/.test(stdout), acao);
    }
    assert.ok(!/[\x1b\r]/.test(rodar(acao, [], { ...opcoes, json: true }).stdout), acao);
  }

  // Num lote que para no meio, a resposta diz o que entrou e o que falta, com e sem motivo tipado.
  const criarDois = () => [1, 2].map((n) => { casa.andar(1000); return criarRascunho(marcacao({ titulo: `Lote ${n}` }), { env, relogio: casa.relogio }).id; });
  const comTroca = (renomear: (de: string, para: string) => void) =>
    comando(casa, { pastaDoProjeto: p.dir, terminal, injecao: { arquivos: { ...operacoesDeArquivoNoNode, renomear } } });
  const dois = criarDois(), antes = listarFila(env).length;
  let trocas = 0;
  const cheio = Object.assign(new Error('ENOSPC: disco cheio'), { code: 'ENOSPC' });
  const renomear = (de: string, para: string): void => {
    trocas += 1;
    // Dois pedidos guardados e um recibo: a quarta troca é o recibo do segundo.
    if (trocas === 4) throw cheio;
    operacoesDeArquivoNoNode.renomear(de, para);
  };
  const interrompido = comTroca(renomear)('confirmar', dois);
  assert.equal(interrompido.codigo, 1);
  assert.match(interrompido.stderr, /^Aviso: a gravação parou no meio do lote: ENOSPC: disco cheio\n$/);
  assert.match(interrompido.stdout, new RegExp(`^Na fila: ${dois[0]} .*\\n.*${dois[1]}`));
  assert.equal(listarFila(env).length, antes + 2);
  // O pedido do segundo ficou na fila, e confirmar de novo não o repete.
  assert.equal(rodar('confirmar', [dois[1]]).codigo, 0);
  assert.equal(listarFila(env).length, antes + 2);
  const outros = criarDois(), fila = path.join(casa.time, 'fila');
  trocas = 0;
  // Com o recibo da primeira no lugar, a pasta da fila passa a ser recusada.
  const recusada = comTroca((de, para) => { operacoesDeArquivoNoNode.renomear(de, para); if (++trocas === 3) fs.chmodSync(fila, 0o755); })('confirmar', outros, { json: true });
  fs.chmodSync(fila, 0o700);
  const { motivo, memorias } = JSON.parse(recusada.stdout) as Valor;
  assert.deepEqual([recusada.codigo, motivo, memorias.map((x: Valor) => [x.id, x.estado])],
    [1, 'memory.queue.insecure', [[outros[0], 'enviada'], [outros[1], 'pendente']]]);

  // O texto que diz qual opção corrigir é só da marcação. Num item da fila, o mesmo motivo continua com o texto da F3.
  assert.match(rodar('marcar', [], { ...MARCAR, contexto: 'sistema:falta' }).stderr, /^memory\.record\.context-not-in-catalog: .+\nAção: .*--contexto/);
  const [{ requestId }] = listarFila(env);
  for (const doItem of ['memory.record.context-not-in-catalog', 'memory.catalog.missing', 'memory.catalog.invalid']) {
    orkmind.reagir({ padrao: { faz: 'recusa', motivo: doItem } });
    assert.match(rodar('reenviar', [requestId]).stderr, new RegExp(`^${doItem.replaceAll('.', '\\.')}: a instância recusou o pedido\nAção: o envio `));
  }

  gravarDestino({ ...casa.destino, timeId: 'outro-time' }, env);
  assert.deepEqual(nasDuas('catalogo', [], { guardado: true }), recusado('memory.destination.ambiguous'));
})));

test('RM121F4-PRIVADO semrastro: o título e o conteúdo não saem em ledger, log, fila, pulse, resumo, doctor nem recibo', () => comCasaDaMarcacao(async (casa) => {
  const { env, orkmind, time } = casa, c = cenario('rm121f4-semrastro');
  try {
    casa.guardarCatalogo();
    // A decisão da thread faz o aviso, o resumo ao dono e o ledger terem o que dizer.
    const carregado = exigirManifesto(c.dir), thread = threadComDecisao(carregado, 'semrastro', 'Decisão que não é a memória');
    const ledger = caminhoLedger(dirThread(c.dir, thread)), ledgerAntes = fs.readFileSync(ledger, 'utf8');
    const [titulo, ...linhas] = ['titulo', 'primeira', 'segunda'].map((nome) => `${nome}-${randomUUID()}`), textos = [titulo, ...linhas];
    const achados = (texto: string): string[] => textos.filter((t) => texto.includes(t));
    const rodar = comando(casa, { terminal: { interativo: true, perguntar: () => 'enviar' } });

    /** Confere que a saída tem `contem`, para a busca não passar numa saída vazia, e que não tem a memória. */
    const semTexto = (nome: string, saida: string, contem: string): void => {
      assert.ok(saida.includes(contem), `${nome}: ${saida}`);
      assert.deepEqual(achados(saida), [], nome);
    };
    const procurar = async (quando: string, naFila: string, noDoctor: string): Promise<void> => {
      for (const [lingua, vazia] of [[PT, 'Fila vazia.'], [EN, 'The queue is empty.']] as const) {
        const cli = (contem: string, ...args: string[]): void => {
          const { stdout, stderr } = orkEm(c, c.dir, { ...lingua, ORK_USUARIO_DIR: env.ORK_USUARIO_DIR!, ORK_FILA_DO_TIME: '0' }, false, ...args);
          semTexto(`${quando}: ${args.join(' ')}`, stdout + stderr, contem);
        };
        cli('ork memory time candidatas', 'pulse');
        cli('candidatasDoTime', 'pulse', '--json');
        cli(noDoctor, 'doctor');
        cli(noDoctor, 'doctor', '--json');
        cli(naFila, 'memory', 'time', 'fila', '--json');
        cli(naFila === '[]' ? vazia : naFila, 'memory', 'time', 'fila');
      }
      // O resumo ao dono, como a varredura do pulse o monta. A pasta nova faz a decisão ser novidade nas duas vezes.
      const mensagens: string[] = [], estadoDir = path.join(casa.pasta, `resumo-${quando}`);
      await comAmbiente({ ORK_USUARIO_DIR: env.ORK_USUARIO_DIR }, () => varrerPulse({ raiz: c.dir, estadoDir,
        consultar: () => montarPulse(carregado, { semForja: true, consulta: { ok: true, sessoes: [], detalhe: '' } }),
        enviar: (mensagem) => { mensagens.push(mensagem); return true; } }));
      assert.equal(mensagens.length, 1);
      semTexto(`${quando}: resumo ao dono`, mensagens[0], 'Decisão que não é a memória');
      semTexto(`${quando}: ledger`, fs.readFileSync(ledger, 'utf8'), thread);
      assert.equal(fs.readFileSync(ledger, 'utf8'), ledgerAntes, quando);
    };

    const { id } = JSON.parse(rodar('marcar', [], { ...MARCAR, titulo, conteudo: linhas.join('\n'), json: true }).stdout).rascunho as Valor;
    const arquivo = path.join(casa.rascunhos, `${id}.json`), log = path.join(time, 'fila.log');
    await procurar('marcada', '[]', 'time-exemplo');
    // A mesma busca acha o texto no rascunho.
    assert.deepEqual([achados(fs.readFileSync(arquivo, 'utf8')), fs.existsSync(log)], [textos, false]);

    const confirmada = rodar('confirmar', [id], { json: true });
    assert.equal(confirmada.codigo, 0, confirmada.stdout);
    const [{ requestId }] = listarFila(env);
    semTexto('confirmar --json', confirmada.stdout, requestId);
    // A recusa da instância deixa a memória na fila e escreve no log.
    orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } });
    rodar('entregar');
    await procurar('confirmada', requestId, 'memory.identity.machine-revoked');
    semTexto('log', fs.readFileSync(log, 'utf8'), requestId);
    semTexto('recibo', fs.readFileSync(arquivo, 'utf8'), requestId);
    semTexto('estado', fs.readFileSync(path.join(time, 'estado', `${requestId}.json`), 'utf8'), 'memory.identity.machine-revoked');
    // A mesma busca acha o texto no item da fila.
    assert.deepEqual(achados(fs.readFileSync(path.join(time, 'fila', `${requestId}.json`), 'utf8')), textos);
  } finally { c.limpar(); }
}));
