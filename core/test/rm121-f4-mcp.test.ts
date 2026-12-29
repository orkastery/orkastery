/**
 * RM-121 F4: as ferramentas MCP da memória do time e a confirmação pelo diálogo do host. O cliente é do SDK e responde os
 * diálogos. O servidor é um de teste, só com as três ferramentas, ou o do dono, que o `ork mcp serve` abre.
 * Nenhum caso fala com `orkmind` real, nem usa a casa do usuário.
 */
import './sem-aviso-mocktimers';
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, CallToolResult, ElicitRequestSchema, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { digest } from '../src/company-brain-contract';
import { lerListaLocal } from '../src/dado-privado';
import { definirFusoDoDono } from '../src/horario';
import { registrar } from '../src/ledger';
import { Locale, comLocale, localeAtivo } from '../src/locale';
import { textosDoEnvio } from '../src/locale-envio-ao-time';
import { textosDaMarcacao } from '../src/locale-marcacao-ao-time';
import { ManifestoCarregado, exigirManifesto } from '../src/manifest';
import { OpcoesServidorMcp, criarServidorMcp } from '../src/mcp-server';
import {
  FERRAMENTAS_DA_MEMORIA_DO_TIME, LINHAS_DO_DIALOGO, OpcoesDaMemoriaDoTimeNoMcp, registrarFerramentasDaMemoriaDoTime,
} from '../src/mcp-team-memory';
import { PRAZO_DO_DIALOGO_MS } from '../src/team-confirmation';
import { gravarDestino } from '../src/team-destination';
import { criarRascunho, listarRascunhos, lerRascunho, montarRegistro } from '../src/team-draft';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { DadosDaPrevia, textoDaPrevia } from '../src/team-preview';
import { listarFila } from '../src/team-queue';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { ProjetoDeTeste, projetoTemporario } from './apoio';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, itemDoCatalogo, marcacao } from './apoio-marcacao-ao-time';

type Valor = Record<string, any>;
/** Um diálogo como chegou ao cliente. `sinal` é abortado quando o servidor o cancela. */
interface Dialogo { mensagem: string; esquema: Valor; sinal: AbortSignal }
/** O que o cliente responde ao diálogo de número `i`, contado do zero. */
type Responder = (dialogo: Dialogo, i: number) => ElicitResult | Promise<ElicitResult>;
const escolher = (resposta: string): ElicitResult => ({ action: 'accept', content: { resposta } });

interface Ligacao {
  client: Client;
  dialogos: Dialogo[];
  /** O fim de cada chamada no servidor: a resposta de uma chamada cancelada não chega ao cliente. */
  fins: Promise<unknown>[];
  chamar(nome: string, args?: Valor, opcoes?: { signal?: AbortSignal; timeout?: number }): Promise<Valor>;
}
interface Conexao extends Ligacao {
  /** O sinal que cada diálogo recebeu do `ork`. */
  sinais: AbortSignal[];
  fins: Promise<Valor>[];
}
interface Ajustes {
  responder?: Responder; formulario?: boolean; lingua?: string; despachado?: boolean; raiz?: string; env?: NodeJS.ProcessEnv;
  opcoes?: OpcoesDaMemoriaDoTimeNoMcp['opcoes'];
}
const lerResposta = (r: CallToolResult): Valor => {
  const [{ text }] = r.content as { text: string }[], valor = JSON.parse(text) as Valor;
  assert.equal(r.isError === true, valor.ok !== true, text);
  return valor;
};

/** Liga ao servidor um cliente que responde os diálogos, e fecha os dois no fim. */
async function ligar(server: Server, { responder = () => assert.fail('diálogo a mais'), formulario = true }: Ajustes,
  executar: (ligacao: Omit<Ligacao, 'fins'>) => Promise<void>): Promise<void> {
  const client = new Client({ name: 'cliente-de-teste', version: '1' }, { capabilities: formulario ? { elicitation: { form: {} } } : {} });
  const dialogos: Dialogo[] = [];
  if (formulario) client.setRequestHandler(ElicitRequestSchema, ({ params }, { signal: sinal }) => {
    const { message: mensagem, requestedSchema: esquema } = params as unknown as { message: string; requestedSchema: Valor };
    const dialogo = { mensagem, esquema, sinal };
    return responder(dialogo, dialogos.push(dialogo) - 1);
  });
  const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
  await server.connect(doServidor);
  await client.connect(doCliente);
  try {
    await executar({ client, dialogos,
      chamar: async (name, args = {}, opcoes) => lerResposta(await client.callTool({ name, arguments: args }, undefined, opcoes) as CallToolResult) });
  } finally { await client.close(); await server.close(); }
}

/** Um servidor do SDK só com as três ferramentas, registradas como o servidor do dono registra as dele. */
async function comConexao(casa: CasaDaMarcacao, ajustes: Ajustes, executar: (conexao: Conexao) => Promise<void>): Promise<void> {
  const { lingua = 'pt-BR', despachado, env = casa.env } = ajustes;
  const server = new Server({ name: 'servidor-de-teste', version: '1' }, { capabilities: { tools: {} } });
  const ferramentas = new Map<string, (raw: unknown, extra: { signal: AbortSignal }) => Promise<CallToolResult>>();
  const sinais: AbortSignal[] = [], fins: Promise<Valor>[] = [];
  const { raiz = path.join(casa.pasta, 'projeto') } = ajustes;
  fs.mkdirSync(raiz, { recursive: true });
  registrarFerramentasDaMemoriaDoTime((nome, { inputSchema }, rodar) => {
    const entrada = inputSchema.extend({ projeto: z.string().optional() });
    ferramentas.set(nome, async (raw, extra) => {
      const { projeto: _, ...args } = entrada.parse(raw);
      return rodar(args as z.infer<typeof inputSchema>, extra);
    });
  }, {
    carregar: () => ({ raiz, manifesto: { owner: { language: lingua } } }) as unknown as ManifestoCarregado,
    elicitar: async (formularioPedido, signal) => {
      sinais.push(signal);
      // Um prazo maior que o do `ork`, para o que vence ser o dele.
      return server.elicitInput({ mode: 'form', message: formularioPedido.mensagem, requestedSchema: formularioPedido.esquema },
        { signal, timeout: 10 * PRAZO_DO_DIALOGO_MS });
    },
    temFormulario: () => Boolean(server.getClientCapabilities()?.elicitation?.form),
    despachado, opcoes: { env, relogio: casa.relogio, ...ajustes.opcoes },
  });
  assert.deepEqual([...ferramentas.keys()], [...FERRAMENTAS_DA_MEMORIA_DO_TIME]);
  server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) => {
    const fim = ferramentas.get(params.name)!(params.arguments ?? {}, extra);
    fins.push(fim.then(lerResposta, (e: Error) => ({ erro: e })));
    return fim;
  });
  await ligar(server, ajustes, (ligacao) => executar({ ...ligacao, sinais, fins }));
}

/** O servidor do dono, como o `ork mcp serve` o monta, num projeto de teste. A casa do caso vale no ambiente do processo. */
async function comServidorDoDono(casa: CasaDaMarcacao, ajustes: Pick<Ajustes, 'responder' | 'formulario' | 'lingua'> &
  { servidor?: (p: ProjetoDeTeste) => Partial<OpcoesServidorMcp> }, executar: (ligacao: Ligacao) => Promise<void>): Promise<void> {
  const p = projetoTemporario('rm121f4-dono');
  const anterior: NodeJS.ProcessEnv = {};
  try {
    if (ajustes.lingua) {
      const manifesto = path.join(p.dir, 'orkastery.yaml'), texto = fs.readFileSync(manifesto, 'utf8');
      fs.writeFileSync(manifesto, texto.replace(/^owner:$/m, `owner:\n  language: ${ajustes.lingua}`));
      assert.equal(exigirManifesto(p.dir).manifesto.owner?.language, ajustes.lingua);
    }
    const opcoes = ajustes.servidor?.(p);
    // Quem roda os testes pode ser uma sessão despachada. A marca dela não é a do caso.
    for (const [nome, valor] of Object.entries({ ...casa.env, ORK_DISPATCH_ID: undefined, ORK_DISPATCH_THREAD: undefined })) {
      anterior[nome] = process.env[nome];
      if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
    }
    const fins: Promise<void>[] = [];
    let terminar = (): void => undefined;
    const server = criarServidorMcp({ projeto: p.dir, host: 'claude-code', ...opcoes, emCurso: (delta) => {
      if (delta === 1) fins.push(new Promise((resolver) => { terminar = resolver; })); else terminar();
    } });
    await ligar(server, ajustes, (ligacao) => executar({ ...ligacao, fins }));
  } finally {
    for (const [nome, valor] of Object.entries(anterior)) if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
    p.limpar();
  }
}

const criar = (casa: CasaDaMarcacao, titulo = 'Usar a fila em disco', conteudo = 'A fila guarda o pedido.'): string =>
  criarRascunho(marcacao({ titulo, conteudo }), { env: casa.env, relogio: casa.relogio }).id;
/** Os ids das memórias na fila, em ordem alfabética. */
const naFila = ({ env }: CasaDaMarcacao): string[] => listarFila(env).map((item) => (item.pedido!.payload as { id: string }).id).sort();
const confirmar = 'ork_team_memory_confirm';

test('RM121F4-MCP dialogo: a memória só entra na fila depois de enviar, num diálogo com a prévia inteira', () => comCasaDaMarcacao(async (casa) => {
  const { env, relogio } = casa;
  casa.guardarCatalogo();
  let id = '';
  const respostas = ['tirar', 'enviar'];
  const responder: Responder = ({ mensagem }, i) => {
    assert.deepEqual(naFila(casa), []);
    assert.equal(lerRascunho(id, env).envio, null);
    const registro = montarRegistro(lerRascunho(id, env), casa.destino, CATALOGO as ItemDoCatalogo[], env);
    assert.equal(mensagem, textoDaPrevia({ registro, destinos: [casa.destino], catalogo: CATALOGO as ItemDoCatalogo[],
      lista: lerListaLocal(null, null, env), pergunta: 'dialogo', largura: 80 }));
    return escolher(respostas[i]);
  };
  await comConexao(casa, { responder }, async ({ chamar, dialogos }) => {
    const { titulo, conteudo, importancia, contexto, tags } = marcacao();
    const feito = await chamar('ork_team_memory_draft', { titulo, conteudo, importancia, contexto, tags });
    id = feito.id;
    assert.deepEqual([feito.estado, feito.titulo, naFila(casa)], ['rascunho', titulo, []]);
    assert.ok(feito.previa.includes(`  id: ${id}\n`));

    assert.deepEqual(await chamar(confirmar, { rascunhoIds: [id] }),
      { ok: true, memorias: [{ id, estado: 'tirada', requestId: null }], entregaIniciada: false });
    assert.deepEqual(naFila(casa), []);
    casa.andar(1500);
    // O id repetido vale uma vez.
    const { memorias: [memoria, ...outras] } = await chamar(confirmar, { rascunhoIds: [id, id] });
    assert.deepEqual([memoria.id, memoria.estado, outras], [id, 'enviada', []]);
    assert.equal(dialogos.length, 2);
    // `tirar` vem primeiro, e nenhuma das duas é o valor padrão.
    assert.deepEqual(dialogos[0].esquema, { type: 'object', properties: { resposta: { type: 'string', title: 'O que fazer com esta memória',
      oneOf: [{ const: 'tirar', title: 'tirar' }, { const: 'enviar', title: 'enviar' }] } }, required: ['resposta'] });
    const [item] = listarFila(env), [{ recibo }] = listarRascunhos(env);
    assert.deepEqual([item.requestId, naFila(casa)], [memoria.requestId, [id]]);
    assert.deepEqual([recibo!.rota, recibo!.requestId, recibo!.registroSha256, recibo!.confirmadoEm],
      ['dialogo', memoria.requestId, digest(item.pedido!.payload), relogio().toISOString()]);
    // Já enviada: a recusa vem antes de outro diálogo.
    const denovo = await chamar(confirmar, { rascunhoIds: [id] });
    assert.deepEqual([denovo.motivo, denovo.memoria, dialogos.length], ['memory.draft.sent', id, 2]);
  });
}));

test('RM121F4-MCP listas: catálogo, rascunhos e candidatas saem com busca, limite e total, sem o conteúdo', () => comCasaDaMarcacao(async (casa) => {
  await comConexao(casa, {}, async ({ chamar }) => {
    const listar = (lista: string, mais: Valor = {}) => chamar('ork_team_memory_list', { lista, ...mais });
    assert.equal((await listar('catalogo')).motivo, 'memory.catalog.missing');
    casa.orkmind.reagir({ padrao: { faz: 'atende' }, perfil: 'builder', catalogo: [...CATALOGO, { ...itemDoCatalogo('system', 'outro'), title: 'Emissão\u001b[2K' }] });
    const pedidos = () => casa.orkmind.entradas().length;
    const lido = await listar('catalogo', { atualizar: true });
    assert.deepEqual([lido.total, lido.itens.length, lido.catalogoLidoEm, pedidos()], [5, 5, casa.relogio().toISOString(), 1]);
    assert.deepEqual(lido.itens[0], { kind: 'system', id: 'sistema-exemplo', title: 'Nome de sistema-exemplo' });
    const limitado = await listar('catalogo', { busca: 'NOME DE', limite: 1 });
    assert.deepEqual([limitado.total, limitado.itens.length], [4, 1]);
    assert.deepEqual((await listar('catalogo', { busca: 'emissao' })).itens.map((i: Valor) => i.id), ['outro']);
    assert.equal(pedidos(), 1, 'sem atualizar, a instância não é chamada');

    const id = criar(casa, 'Título do girassol', 'Conteúdo da orquídea');
    const { itens: [item, ...resto], total } = await listar('rascunhos', { busca: 'girassol' });
    assert.deepEqual([item.id, item.estado, item.titulo, item.requestId, resto, total], [id, 'rascunho', 'Título do girassol', null, [], 1]);
    assert.ok(!JSON.stringify(item).includes('orquídea'));
    assert.deepEqual(await listar('rascunhos', { busca: 'nada disso' }), { ok: true, total: 0, itens: [] });
    fs.writeFileSync(path.join(casa.rascunhos, `${id}.json`), '{');
    assert.equal((await listar('rascunhos')).itens[0].estado, 'ilegivel');

    assert.deepEqual(await listar('candidatas'), { ok: true, total: 0, itens: [] });
    for (const [mais, causa] of [[{ lista: 'rascunhos', atualizar: true }, 'atualizar'], [{ lista: 'catalogo', threadId: 'x' }, 'threadId'],
      [{ lista: 'candidatas', threadId: 'nao-existe' }, 'threadId']] as [Valor, string][]) {
      const recusada = await listar(mais.lista, mais);
      assert.deepEqual([recusada.motivo, recusada.causa], ['memory.usage.invalid', causa]);
    }
  });
}));

test('RM121F4-MCP destinos: com dois destinos, a lista e o rascunho pedem tenantId e timeId, e o catálogo sai do destino escolhido', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const outro = { ...casa.destino, timeId: 'outro-time' };
  gravarDestino(outro, casa.env);
  casa.orkmind.reagir({ padrao: { faz: 'atende' }, perfil: 'builder', catalogo: [itemDoCatalogo('team', 'outro-time')] });
  for (const lingua of ['pt-BR', 'en'] as const) {
    await comConexao(casa, { lingua }, async ({ chamar }) => {
      const { titulo, conteudo, importancia, contexto, tags } = marcacao();
      for (const [nome, args] of [['ork_team_memory_list', { lista: 'catalogo' }], ['ork_team_memory_list', { lista: 'catalogo', tenantId: 'empresa-exemplo' }],
        ['ork_team_memory_draft', { titulo, conteudo, importancia, contexto, tags }]] as [string, Valor][]) {
        const { motivo, mensagem, acao } = await chamar(nome, args);
        assert.deepEqual([motivo, mensagem], ['memory.destination.ambiguous', textosDoEnvio(lingua).motivos['memory.destination.ambiguous'].mensagem]);
        assert.ok(acao.includes('`tenantId`') && acao.includes('`timeId`') && !acao.includes('--'), acao);
      }
    });
  }
  await comConexao(casa, {}, async ({ chamar }) => {
    const ids = async (mais: Valor): Promise<string[]> => (await chamar('ork_team_memory_list', { lista: 'catalogo', ...mais })).itens.map((i: Valor) => i.id);
    assert.deepEqual(await ids({ timeId: 'time-exemplo' }), CATALOGO.map((i) => i.id));
    assert.deepEqual(await ids({ tenantId: 'empresa-exemplo', timeId: 'outro-time', atualizar: true }), ['outro-time']);
    assert.deepEqual(await ids({ timeId: 'outro-time' }), ['outro-time']);
    assert.deepEqual(await ids({ timeId: 'time-exemplo' }), CATALOGO.map((i) => i.id));
    assert.equal((await chamar('ork_team_memory_list', { lista: 'catalogo', timeId: 'nao-existe' })).motivo, 'memory.destination.missing');
    for (const lista of ['rascunhos', 'candidatas']) for (const causa of ['tenantId', 'timeId']) {
      const recusada = await chamar('ork_team_memory_list', { lista, [causa]: 'time-exemplo' });
      assert.deepEqual([recusada.motivo, recusada.causa], ['memory.usage.invalid', causa]);
    }
  });
}));

test('RM121F4-MCP rascunho: muda só os campos dados, traz os avisos da prévia e a recusa não grava nada', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  await comConexao(casa, {}, async ({ chamar }) => {
    const email = ['pessoa', 'empresa-exemplo.com'].join('@'), id = criar(casa);
    const mudado = await chamar('ork_team_memory_draft', { rascunhoId: id, conteudo: `Fale com ${email}.\n\nDepois, siga.` });
    assert.deepEqual([mudado.id, mudado.titulo, lerRascunho(id, casa.env).importancia], [id, 'Usar a fila em disco', 'important']);
    assert.equal(mudado.avisos.length, 3, mudado.previa);
    assert.equal(mudado.avisos[0], textosDaMarcacao().previa.dadoPrivado('conteúdo', 1, 'e-mail'));
    assert.match(mudado.avisos[1], /^O catálogo é o guardado nesta máquina, lido em .+\.$/);
    assert.match(mudado.avisos[2], /^O perfil é o guardado nesta máquina, conferido em .+\.$/);

    const antes = foto(casa.rascunhos), segredo = ['ghp', 'a1B2'.repeat(9)].join('_');
    const recusadas: [Valor, string, string?][] = [
      [{ rascunhoId: id, titulo: '' }, 'memory.record.invalid', 'title'],
      [{ titulo: 'Sem o resto', conteudo: 'x' }, 'memory.record.importance-missing'],
      [{ rascunhoId: id, conteudo: `chave ${segredo}` }, 'memory.draft.secret'],
      [{ rascunhoId: id, contexto: { kind: 'system', id: 'fora' } }, 'memory.record.context-not-in-catalog'],
      [{ rascunhoId: id, candidata: 'a1b2c3d4e5f6' }, 'memory.draft.source-missing', 'candidata'],
      [{ rascunhoId: id, handoff: 'nao-existe' }, 'memory.draft.source-missing', 'thread'],
      [{ rascunhoId: id, handoff: 'x', candidata: 'a1b2c3d4e5f6' }, 'memory.usage.invalid'],
      [{ rascunhoId: id, item: 'x' }, 'memory.usage.invalid'],
    ];
    for (const [args, motivo, causa] of recusadas) {
      const r = await chamar('ork_team_memory_draft', args);
      assert.deepEqual([r.motivo, r.causa], [motivo, causa]);
      assert.ok(r.mensagem && r.acao && !JSON.stringify(r).includes(segredo), motivo);
    }
    assert.deepEqual(foto(casa.rascunhos), antes);
  });
}));

test('RM121F4-MCP fontes: candidata e item de handoff da thread viram rascunho, e o que o builder escreve troca a sugestão', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const p = projetoTemporario('rm121f4-mcp');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'fontes do mcp', modo: 'auto' }), dir = dirThread(p.dir, thread.id);
    const aberta = lerThread(p.dir, thread.id);
    aberta.decisoes.push({ id: 'D1', texto: 'Usar a fila em disco', locked: true, decididaEm: aberta.criadaEm, decididaPor: 'pessoa' });
    gravarThread(p.dir, aberta);
    registrar(dir, thread.id, 'phase_result', { fase: 'GOAL', classificacao: 'fase_concluida' });
    fs.writeFileSync(path.join(dir, 'handoff.json'), JSON.stringify({ inline: [
      { id: 'item-1', titulo: 'Primeiro item', conteudo: 'Um' }, { id: 'item-2', titulo: 'Segundo item', conteudo: 'Dois' }] }));
    await comConexao(casa, { raiz: p.dir }, async ({ chamar }) => {
      const candidatas = () => chamar('ork_team_memory_list', { lista: 'candidatas', threadId: thread.id });
      const { total, itens: [candidata] } = await candidatas();
      assert.deepEqual([total, candidata.titulo, candidata.referencia, 'conteudo' in candidata], [1, 'Usar a fila em disco', 'D1', false]);
      const { titulo: _, conteudo: __, ...semTexto } = marcacao();
      const marcada = await chamar('ork_team_memory_draft', { ...semTexto, candidata: candidata.id, titulo: 'Outro título' });
      assert.deepEqual([marcada.titulo, marcada.origem.candidata, lerRascunho(marcada.id, casa.env).conteudo],
        ['Outro título', candidata.id, 'Usar a fila em disco']);
      assert.equal((await candidatas()).total, 0);

      const ambiguo = await chamar('ork_team_memory_draft', { ...semTexto, handoff: thread.id });
      assert.deepEqual([ambiguo.motivo, ambiguo.itens.map((i: Valor) => i.id)], ['memory.draft.source-ambiguous', ['item-1', 'item-2']]);
      const doItem = await chamar('ork_team_memory_draft', { ...semTexto, handoff: thread.id, item: 'item-2' });
      assert.deepEqual([doItem.titulo, doItem.origem.referencia], ['Segundo item', 'item-2']);
      assert.deepEqual(naFila(casa), []);
    });
  } finally { p.limpar(); }
}));

test('RM121F4-MCP argumento: a resposta ou a prévia como argumento é recusada, com a fila vazia', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const id = criar(casa), antes = foto(casa.rascunhos);
  await comConexao(casa, { responder: () => escolher('enviar') }, async ({ chamar, client, dialogos }) => {
    for (const extra of [{ resposta: 'enviar' }, { palavra: 'enviar' }, { aprovado: true }, { confirmar: true }, { previa: 'Memória 1 de 1' }]) {
      for (const [name, args] of [[confirmar, { rascunhoIds: [id] }], ['ork_team_memory_draft', { rascunhoId: id }],
        ['ork_team_memory_list', { lista: 'rascunhos' }]] as const) {
        await assert.rejects(client.callTool({ name, arguments: { ...args, ...extra } }), /unrecognized_keys/, `${name} ${Object.keys(extra)[0]}`);
      }
    }
    for (const rascunhoIds of [undefined, [], ['todos'], Array(21).fill(id)]) {
      await assert.rejects(client.callTool({ name: confirmar, arguments: { rascunhoIds } }), /rascunhoIds/);
    }
    assert.deepEqual([dialogos.length, naFila(casa), foto(casa.rascunhos)], [0, [], antes]);
    // O par que passa: só os ids, e a palavra vem do diálogo.
    assert.equal((await chamar(confirmar, { rascunhoIds: [id] })).memorias[0].estado, 'enviada');
    assert.deepEqual(naFila(casa), [id]);
  });
}));

test('RM121F4-MCP semformulario: sem formulário no cliente, a recusa traz o comando do terminal com os ids', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const ids = [criar(casa), criar(casa, 'Segunda')], antes = foto(casa.time), pedidos = casa.orkmind.entradas().length;
  await comConexao(casa, { formulario: false }, async ({ chamar, sinais }) => {
    const { motivo, mensagem, acao, ...resto } = await chamar(confirmar, { rascunhoIds: ids });
    assert.equal(motivo, 'memory.confirmation.form-unavailable');
    assert.deepEqual({ mensagem, acao }, textosDoEnvio('pt-BR').motivos['memory.confirmation.form-unavailable']);
    assert.deepEqual(resto, { ok: false, ids, comando: `ork memory time confirmar ${ids.join(' ')}` });
    assert.deepEqual([sinais.length, naFila(casa), foto(casa.time), casa.orkmind.entradas().length], [0, [], antes, pedidos]);
  });
  await comConexao(casa, { responder: () => escolher('enviar') }, async ({ chamar }) => {
    assert.equal((await chamar(confirmar, { rascunhoIds: ids })).ok, true);
    assert.deepEqual(naFila(casa), [...ids].sort());
  });
}));

test('RM121F4-MCP despachado: as três só existem no servidor do dono, e com a marca de despacho recusam sem gravar', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const id = criar(casa), antes = foto(casa.time), pedidos = casa.orkmind.entradas().length;
  const chamadas: [string, Valor][] = [['ork_team_memory_list', { lista: 'catalogo', atualizar: true }],
    ['ork_team_memory_draft', { rascunhoId: id, titulo: 'Outro' }], [confirmar, { rascunhoIds: [id] }]];
  for (const ajustes of [{ despachado: true }, ...['ORK_DISPATCH_ID', 'ORK_DISPATCH_THREAD'].map((marca) => ({ env: { ...casa.env, [marca]: 'ork-exemplo' } }))]) {
    await comConexao(casa, ajustes, async ({ chamar, sinais }) => {
      for (const [nome, args] of chamadas) assert.equal((await chamar(nome, args)).motivo, 'memory.confirmation.dispatched-session', nome);
      assert.deepEqual([sinais.length, foto(casa.time), casa.orkmind.entradas().length], [0, antes, pedidos]);
    });
  }
  await comConexao(casa, { responder: () => escolher('enviar') }, async ({ chamar }) => {
    for (const [nome, args] of chamadas) assert.equal((await chamar(nome, args)).ok, true, nome);
  });

  // No servidor real. As marcas chegam pela opção que o `ork mcp serve` lê do ambiente.
  const doDono = criar(casa, 'No servidor do dono'), intacta = foto(casa.time), lidos = casa.orkmind.entradas().length;
  const reais = chamadas.map(([nome, args]): [string, Valor] =>
    [nome, 'rascunhoId' in args ? { ...args, rascunhoId: doDono } : 'rascunhoIds' in args ? { rascunhoIds: [doDono] } : args]);
  const asTres = async ({ client }: Ligacao): Promise<string[]> => {
    const nomes: readonly string[] = FERRAMENTAS_DA_MEMORIA_DO_TIME;
    return (await client.listTools()).tools.map((t) => t.name).filter((nome) => nomes.includes(nome) || nome.includes('team_memory'));
  };
  for (const host of ['claude-code', 'codex', 'grok'] as const) {
    const servidor = (p: ProjetoDeTeste) => ({ host, threadId: novaThread(p.carregado, { nome: 'sessão de fase', modo: 'auto' }).thread.id });
    await comServidorDoDono(casa, { servidor }, async (ligacao) => {
      assert.deepEqual(await asTres(ligacao), [], host);
      for (const [nome, args] of reais) assert.equal((await ligacao.chamar(nome, args)).erro, 'mcp.tool.unknown', `${host} ${nome}`);
    });
  }
  for (const marcasDespacho of [{ dispatchId: 'ork-exemplo' }, { dispatchThread: 'ork-exemplo' }]) {
    await comServidorDoDono(casa, { servidor: () => ({ marcasDespacho }) }, async ({ chamar }) => {
      for (const [nome, args] of reais) assert.equal((await chamar(nome, args)).motivo, 'memory.confirmation.dispatched-session', nome);
    });
  }
  assert.deepEqual([foto(casa.time), casa.orkmind.entradas().length], [intacta, lidos]);
  await comServidorDoDono(casa, { responder: () => escolher('enviar') }, async (ligacao) => {
    assert.deepEqual(await asTres(ligacao), [...FERRAMENTAS_DA_MEMORIA_DO_TIME]);
    for (const [nome, args] of reais) assert.equal((await ligacao.chamar(nome, args)).ok, true, nome);
    assert.deepEqual([ligacao.dialogos.length, naFila(casa)], [1, [id, doDono].sort()]);
  });
}));

test('RM121F4-MCP grande: a prévia que o host cortaria ou esconderia é recusada antes do primeiro diálogo', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  await comConexao(casa, { responder: () => escolher('tirar') }, async ({ chamar, dialogos }) => {
    const linhas = (n: number): string => Array(n).fill('linha').join('\n');
    const mede = async (conteudo: string): Promise<number> => {
      assert.equal((await chamar(confirmar, { rascunhoIds: [criar(casa, 'Curta', conteudo)] })).ok, true, conteudo);
      return dialogos.at(-1)!.mensagem.split('\n').length;
    };
    const cabem = LINHAS_DO_DIALOGO - await mede('linha') + 1;
    assert.ok(cabem > 1, String(cabem));
    assert.equal(LINHAS_DO_DIALOGO, 30);
    assert.equal(await mede(linhas(cabem)), 30);

    const boa = criar(casa, 'Boa'), recusada = async (causa: string, titulo: string, conteudo: string): Promise<void> => {
      const id = criar(casa, titulo, conteudo), antes = foto(casa.rascunhos), abertos = dialogos.length;
      // A que passa vem antes no lote, e nem o diálogo dela abre.
      const { mensagem, acao, ...r } = await chamar(confirmar, { rascunhoIds: [boa, id] });
      assert.deepEqual(r, { ok: false, motivo: 'memory.confirmation.dialog-limit', causa, memoria: id, ids: [boa, id],
        comando: `ork memory time confirmar ${boa} ${id}` }, conteudo);
      assert.ok(mensagem && acao);
      assert.deepEqual([dialogos.length, naFila(casa), foto(casa.rascunhos)], [abertos, [], antes], conteudo);
    };
    await recusada('tamanho', 'Longa', linhas(cabem + 1));
    // Uma linha longa ocupa várias no diálogo.
    await recusada('tamanho', 'Larga', 'palavra '.repeat(10 * (cabem + 1)));
    const sumiriam = ['<b>texto</b>', '</div>', '<!-- nota -->', '[texto](https://exemplo.invalid)', '![imagem](a.png)', '[nota]: texto',
      'antes &lt; depois', 'antes &#60; depois', 'antes &#x3C; depois', ...[0x200b, 0x202e, 0x1b, 0xa0].map((c) => `a${String.fromCharCode(c)}b`)];
    for (const conteudo of sumiriam) await recusada('marcacao', 'Com marcação', conteudo);
    await recusada('marcacao', 'Título <b>forte</b>', 'texto');
    // O par que passa: os mesmos sinais, sem formar marcação.
    await mede('a < b, c > d & e; lista[0] e f(x) [nota] #1');
  });
}));

test('RM121F4-MCP lote: um diálogo por memória, e recusar, cancelar, esgotar o prazo ou responder fora do formato não envia nenhuma', (t) =>
  comCasaDaMarcacao(async (casa) => {
    casa.guardarCatalogo();
    const ids = ['Primeira', 'Segunda', 'Terceira'].map((titulo) => criar(casa, titulo)), antes = foto(casa.rascunhos);
    const intacta = (nome: string): void => { assert.deepEqual([naFila(casa), foto(casa.rascunhos)], [[], antes], nome); };
    const paradas: [string, () => ElicitResult][] = [
      ['recusar', () => ({ action: 'decline' })], ['cancelar', () => ({ action: 'cancel' })],
      ['recusar com a palavra', () => ({ action: 'decline', content: { resposta: 'enviar' } })],
      ['sem conteúdo', () => ({ action: 'accept' })], ['outra palavra', () => escolher('sim')], ['maiúsculas', () => escolher('ENVIAR')],
      ['outro campo', () => ({ action: 'accept', content: { opcao: 'enviar' } })],
      ['campo a mais', () => ({ action: 'accept', content: { resposta: 'enviar', confirmo: true } })],
      ['erro do cliente', () => { throw new Error('o host falhou'); }],
    ];
    for (const [nome, parar] of paradas) for (const em of [0, 1, 2]) {
      await comConexao(casa, { responder: (_, i) => (i === em ? parar() : escolher('enviar')) }, async ({ chamar, dialogos }) => {
        assert.equal((await chamar(confirmar, { rascunhoIds: ids })).motivo, 'memory.confirmation.unconfirmed', nome);
        assert.equal(dialogos.length, em + 1, nome);
        intacta(`${nome} no diálogo ${em + 1}`);
      });
    }

    // O prazo é do diálogo, e não da chamada: a primeira resposta não gasta o do segundo.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let abriu = (): void => undefined;
    const segundo = new Promise<void>((resolver) => { abriu = resolver; });
    await comConexao(casa, { responder: (_, i) => {
      if (i === 0) { t.mock.timers.tick(PRAZO_DO_DIALOGO_MS - 1); return escolher('enviar'); }
      abriu();
      return new Promise<ElicitResult>(() => undefined);
    } }, async ({ chamar, dialogos, sinais }) => {
      const fim = chamar(confirmar, { rascunhoIds: ids }, { timeout: 10 * PRAZO_DO_DIALOGO_MS });
      await segundo;
      t.mock.timers.tick(PRAZO_DO_DIALOGO_MS - 1);
      assert.deepEqual(sinais.map((s) => s.aborted), [false, false]);
      t.mock.timers.tick(1);
      assert.deepEqual(sinais.map((s) => s.aborted), [false, true]);
      assert.equal((await fim).motivo, 'memory.confirmation.unconfirmed');
      assert.equal(dialogos.length, 2);
      intacta('prazo');
    });
    t.mock.timers.reset();
    assert.equal(PRAZO_DO_DIALOGO_MS, 300_000);

    // O par que passa: uma tirada fica, e nada entra na fila antes da última resposta.
    await comConexao(casa, { responder: ({ mensagem }, i) => {
      intacta(`no diálogo ${i + 1}`);
      assert.ok(mensagem.startsWith(`Memória ${i + 1} de 3\n`) && mensagem.includes(`  id: ${ids[i]}\n`), mensagem);
      return escolher(i === 1 ? 'tirar' : 'enviar');
    } }, async ({ chamar }) => {
      assert.deepEqual((await chamar(confirmar, { rascunhoIds: ids })).memorias.map((m: Valor) => [m.id, m.estado]),
        [[ids[0], 'enviada'], [ids[1], 'tirada'], [ids[2], 'enviada']]);
      assert.deepEqual(naFila(casa), [ids[0], ids[2]].sort());
    });

    // Um erro de disco no meio da gravação diz o que entrou, sem o caminho do arquivo.
    const outras = ['Quarta', 'Quinta'].map((titulo) => criar(casa, titulo));
    let trocas = 0;
    const renomear = (de: string, para: string): void => {
      if (++trocas === 3) throw Object.assign(new Error(`ENOSPC: ${para}`), { code: 'ENOSPC' });
      operacoesDeArquivoNoNode.renomear(de, para);
    };
    await comConexao(casa, { responder: () => escolher('enviar'), opcoes: { injecao: { arquivos: { ...operacoesDeArquivoNoNode, renomear } } } },
      async ({ chamar }) => {
        const r = await chamar(confirmar, { rascunhoIds: outras });
        assert.deepEqual([r.ok, r.motivo, r.causa, r.memorias.map((m: Valor) => m.estado)], [false, null, 'ENOSPC', ['enviada', 'pendente']]);
        assert.ok(naFila(casa).includes(outras[0]));
        assert.ok(!JSON.stringify(r).includes(casa.pasta), JSON.stringify(r));
      });
  }));

test('RM121F4-MCP lingua: a prévia, o diálogo e a recusa saem na língua do dono, e não na do servidor', () => comCasaDaMarcacao(async (casa) => {
  const { env, relogio } = casa;
  definirFusoDoDono('America/Sao_Paulo');
  try {
    const previas: string[] = [], linguas: [Locale, Locale][] = [['en', 'pt-BR'], ['pt-BR', 'en']];
    for (const comServidor of [comConexao, comServidorDoDono]) for (const [lingua, outra] of linguas) {
      casa.guardarCatalogo();
      const guardados = { catalogo: relogio().toISOString(), perfil: relogio().toISOString() };
      casa.andar(3_600_000);
      // Sem a instância, a prévia do diálogo também leva as datas do que está guardado.
      casa.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.instance.unavailable' } });
      const ids = [criar(casa), criar(casa, 'Segunda')];
      const esperada = (locale: Locale, id: string, mais: Partial<DadosDaPrevia>): string => comLocale(locale, () => textoDaPrevia({
        registro: montarRegistro(lerRascunho(id, env), casa.destino, CATALOGO as ItemDoCatalogo[], env), destinos: [casa.destino],
        catalogo: CATALOGO as ItemDoCatalogo[], lista: lerListaLocal(null, null, env), guardados, largura: 80,
        // O servidor do dono usa o relógio da máquina.
        agora: comServidor === comConexao ? relogio() : new Date(), ...mais }));
      await comServidor(casa, { lingua, responder: (_, i) => (i === 0 ? escolher('enviar') : { action: 'decline' }) }, async ({ chamar, dialogos }) => {
        assert.equal(localeAtivo(), 'pt-BR');
        const { previa } = await chamar('ork_team_memory_draft', { rascunhoId: ids[0] });
        assert.equal(previa, esperada(lingua, ids[0], {}));
        assert.notEqual(previa, esperada(outra, ids[0], {}));
        previas.push(previa);
        const recusa = await chamar(confirmar, { rascunhoIds: ids });
        // A do segundo diálogo sai depois de uma espera.
        ids.forEach((id, i) => assert.equal(dialogos[i].mensagem,
          esperada(lingua, id, { pergunta: 'dialogo', posicao: { atual: i + 1, total: 2 } })));
        assert.equal(dialogos[1].esquema.properties.resposta.title, textosDaMarcacao(lingua).dialogo.campo);
        assert.deepEqual({ mensagem: recusa.mensagem, acao: recusa.acao }, textosDoEnvio(lingua).motivos['memory.confirmation.unconfirmed']);
        assert.equal(localeAtivo(), 'pt-BR');
      });
    }
    const data = (previa: string, inicio: string): string => previa.replaceAll('\n  \u2506 ', '').split('\n').find((l) => l.startsWith(inicio))!;
    assert.match(data(previas[0], 'The catalog is'), /Bras[ií]lia/);
    assert.match(data(previas[1], 'O catálogo é'), /Bras[ií]lia/);
    assert.equal(previas.length, 4);
  } finally { definirFusoDoDono(undefined); }
}));

test('RM121F4-MCP cancelada: cancelar a chamada ou fechar a conexão cancela o diálogo aberto e não envia nenhuma memória', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const ids = [criar(casa), criar(casa, 'Segunda')], antes = foto(casa.rascunhos);
  for (const como of ['cancelar', 'fechar']) for (const em of [0, 1]) {
    const nome = `${como} no diálogo ${em + 1}`, chamada = new AbortController();
    let parar = async (): Promise<void> => undefined;
    // A resposta `enviar` chega depois, e é ignorada.
    await comConexao(casa, { responder: async (_, i) => { if (i === em) await parar(); return escolher('enviar'); } }, async ({ client, chamar, dialogos, sinais, fins }) => {
      parar = async () => { if (como === 'fechar') await client.close(); else chamada.abort(); };
      await assert.rejects(chamar(confirmar, { rascunhoIds: ids }, { signal: chamada.signal }), nome);
      const [fim] = await Promise.all(fins);
      assert.equal(fim.motivo, 'memory.confirmation.unconfirmed', nome);
      assert.deepEqual(sinais.map((s) => s.aborted), [...Array(em).fill(false), true], nome);
      assert.deepEqual([dialogos.length, naFila(casa), foto(casa.rascunhos)], [em + 1, [], antes], nome);
    });

    // No servidor do dono, o cancelamento do segundo diálogo chega ao cliente. O SDK ignora o de um pedido com id 0, o do primeiro.
    const real = new AbortController(), chega = como === 'cancelar' && em === 1;
    await comServidorDoDono(casa, { responder: async ({ sinal }, i) => {
      if (i !== em) return escolher('enviar');
      const cancelado = new Promise<void>((resolver) => { sinal.addEventListener('abort', () => resolver(), { once: true }); });
      await parar();
      if (chega) await cancelado;
      return escolher('enviar');
    } }, async ({ client, chamar, dialogos, fins }) => {
      parar = async () => { if (como === 'fechar') await client.close(); else real.abort(); };
      await assert.rejects(chamar(confirmar, { rascunhoIds: ids }, { signal: real.signal }), nome);
      assert.equal(fins.length, 1, nome);
      await fins[0];
      if (chega) assert.deepEqual(dialogos.map((d) => d.sinal.aborted), [false, true], nome);
      assert.deepEqual([dialogos.length, naFila(casa), foto(casa.rascunhos)], [em + 1, [], antes], `${nome}, servidor do dono`);
    });
  }
  // O par que passa: as mesmas respostas, sem cancelar.
  await comConexao(casa, { responder: () => escolher('enviar') }, async ({ chamar }) => {
    assert.deepEqual((await chamar(confirmar, { rascunhoIds: ids })).memorias.map((m: Valor) => m.estado), ['enviada', 'enviada']);
    assert.deepEqual(naFila(casa), [...ids].sort());
  });
  const outras = [criar(casa, 'Terceira'), criar(casa, 'Quarta')];
  await comServidorDoDono(casa, { responder: () => escolher('enviar') }, async ({ chamar }) => {
    assert.deepEqual((await chamar(confirmar, { rascunhoIds: outras })).memorias.map((m: Valor) => m.estado), ['enviada', 'enviada']);
    assert.deepEqual(naFila(casa), [...ids, ...outras].sort());
  });
}));
