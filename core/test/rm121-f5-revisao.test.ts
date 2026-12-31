/**
 * RM-121 F5: a revisão das memórias que aguardam, por quem tem o perfil. Quem responde é a instância de
 * `apoio-instancia-do-time.ts`, e o pedido lido foi assinado por outra pessoa, em outra máquina. A forja é a de
 * `apoio-forja-do-time.ts`, com Git de verdade. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do
 * usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { digest } from '../src/company-brain-contract';
import { lerListaLocal } from '../src/dado-privado';
import { formatarDataHoraRotulada } from '../src/horario';
import { Locale, comLocale } from '../src/locale';
import { textosDoEnvio } from '../src/locale-envio-ao-time';
import { criarServidorMcp } from '../src/mcp-server';
import { DependenciasCliDoTime, SaidaCliDoTime, executarCliDoTime } from '../src/team-cli';
import { personIdDaInscricao } from '../src/team-destination';
import { chavePublicaDaMaquina, hashDoPedido, machineIdDaChavePublica, montarPedido, textoAssinado } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { ItemDoCatalogo, PERFIS_DO_TIME, PerfilDoTime } from '../src/team-memory-contract';
import { textoDaPrevia } from '../src/team-preview';
import {
  OpcoesDaDecisao, PedidoRevisado, lerMeusPedidos, lerPedidoDaRevisao, lerPedidosQueAguardam, listarNoTerminal, revisarNoTerminal, textoDoPedido,
  textoDoPerfilTrocado, textoDoRevisado, textoDosMeusPedidos, textoDosQueAguardam, trocarPerfilNoTerminal,
} from '../src/team-review';
import type { PedidoComMemoria } from '../src/team-review-contract';
import { enviarAoOrkmind } from '../src/team-transport';
import { projetoTemporario } from './apoio';
import {
  COLETIVO, CONTA, ForjaDeTeste, HOSTS, Metodo, TipoDaForja, branchesDe, commitarNaForja, criarForjaDeTeste, gitDaForja, pontaDe,
} from './apoio-forja-do-time';
import type { EstadoDaInstancia, PedidoGuardado } from './apoio-instancia-do-time';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, recusa } from './apoio-marcacao-ao-time';
import type { Reacao } from './apoio-orkmind-do-time';
import { http } from './forja-cli-falsa';

type Valor = Record<string, any>;
const char = String.fromCodePoint;
const LINGUAS: readonly Locale[] = ['pt-BR', 'en'];
const AUTOR = 'github:github.com/43';

/** Uma máquina que não é a da casa. */
function novaMaquina() {
  const { privateKey: chave } = generateKeyPairSync('ed25519'), publicKey = chavePublicaDaMaquina(chave);
  return { chave, publicKey, machineId: machineIdDaChavePublica(publicKey) };
}
type Maquina = ReturnType<typeof novaMaquina>;

/** A instância de teste, em que a pessoa da casa revisa e outra pessoa, Builder, envia. Devolve a máquina do autor. */
function instanciaComAutor({ env, orkmind, destino }: CasaDaMarcacao, perfil = 'architect'): Maquina {
  const daCasa = lerChaveDaMaquina(env), autor = novaMaquina(), revisor = personIdDaInscricao(destino.inscricaoId, env);
  const team_id = destino.timeId;
  orkmind.reagir({ padrao: { faz: 'atende' } });
  orkmind.gravarEstado({
    tenant_id: destino.tenantId, catalog: CATALOGO, requests: [], decisions: [], memories: [],
    members: [{ team_id, person_id: revisor, profile: perfil, active: true }, { team_id, person_id: AUTOR, profile: 'builder', active: true }],
    machines: [
      { person_id: revisor, machine_id: daCasa.machineId, public_key: chavePublicaDaMaquina(daCasa.chave), revoked: false },
      { person_id: AUTOR, machine_id: autor.machineId, public_key: autor.publicKey, revoked: false },
    ],
  });
  return autor;
}

/** Um envio, assinado na máquina de quem o fez. Sem `personId`, é do autor. */
function envioDe({ destino }: CasaDaMarcacao, maquina: Pick<Maquina, 'chave' | 'machineId'>, mudancas: Valor = {}, personId = AUTOR): PedidoComMemoria {
  const { tenantId, timeId } = destino;
  return montarPedido({
    requestId: randomUUID(), tenantId, teamId: timeId, personId, maquina, hora: new Date('2026-12-28T11:00:00Z'),
    operacao: 'memory.submit', catalogo: CATALOGO, registro: {
      schema: 'orkmind.team-memory-record/v1', tenant_id: tenantId, id: randomUUID(), title: 'Usar a fila em disco',
      content: 'A fila guarda o pedido.\nO envio vem depois.', importance: 'important', context: { kind: 'system', id: 'sistema-exemplo' },
      layer_tags: [{ layer: 'architecture', context: { kind: 'platform', id: 'plataforma-exemplo' } }], team_id: timeId,
      author: { person_id: personId, machine_id: maquina.machineId, profile: 'builder' }, ...mudancas,
    },
  }) as PedidoComMemoria;
}
const mudarEstado = ({ orkmind }: CasaDaMarcacao, mudancas: Partial<EstadoDaInstancia>): void => orkmind.gravarEstado({ ...orkmind.estado(), ...mudancas });
const guardado = (request: PedidoComMemoria, received_at = '2026-12-28T11:00:05Z'): PedidoGuardado =>
  ({ request_hash: hashDoPedido(request), received_at, request });
/** As operações que chegaram à instância, na ordem. */
const recebidas = ({ orkmind }: CasaDaMarcacao): string[] => orkmind.entradas().map((bytes) => JSON.parse(bytes.toString('utf8')).operation);

/* -------------------------------------------------------- lista e leitura */

const MARGEM = `  ${char(0x2502)} `, CONTINUACAO = `  ${char(0x2506)} `;
/** Desfaz a quebra das linhas: cada item é uma linha antes de ser quebrada, ainda com a margem. */
const linhasInteiras = (texto: string): string[] => texto.split('\n').reduce<string[]>((todas, linha) => {
  if (linha.startsWith(CONTINUACAO)) todas.push(todas.pop()! + linha.slice(CONTINUACAO.length));
  else todas.push(linha);
  return todas;
}, []);
const conteudoDe = (texto: string): string =>
  linhasInteiras(texto).filter((l) => l.startsWith(MARGEM)).map((l) => l.slice(MARGEM.length)).join('\n');

test('RM121F5-REVISAO inteira: a lista mostra os que aguardam, e a leitura mostra o registro inteiro e o hash que o ork calculou', () => comCasaDaMarcacao((casa) => {
  const { env, destino, relogio, time } = casa, opcoes = { env, relogio }, agora = relogio();
  const autor = instanciaComAutor(casa), antes = foto(time);
  const lista = () => lerPedidosQueAguardam(destino, opcoes);
  const naLingua = (locale: Locale, texto: () => string): string => comLocale(locale, texto);
  assert.equal(textoDosQueAguardam(lista(), destino, agora), 'Nenhum pedido aguarda a revisão do time time-exemplo, no tenant empresa-exemplo.');
  assert.equal(naLingua('en', () => textoDosQueAguardam(lista(), destino, agora)), 'No request waits for the review of team time-exemplo, in tenant empresa-exemplo.');

  // 20.000 caracteres, com linhas maiores que a tela, linhas vazias e texto que imita as marcas da tela.
  const trecho = ['Uma linha comum, com acento: ação.', '', '  recuo, e espaço no fim  ', 'x'.repeat(300), `${char(0x65e5).repeat(90)} ${char(0x1f600)}`,
    `${MARGEM}margem escrita pelo autor`, `${CONTINUACAO}continuação escrita pelo autor`, 'palavra '.repeat(40), '', ''].join('\n');
  // Com a documentação, para a prévia da obrigatória não ganhar o aviso de que falta o link.
  const cheio = [...`Documentação: https://docs.example.com/fila\n${trecho.repeat(40)}`];
  while (cheio.join('').length > 20_000) cheio.pop();
  const conteudo = cheio.join('').padEnd(20_000, '.');
  const tags = [['architecture', 'platform', 'plataforma-exemplo'], ['engineering', 'component', 'componente-exemplo'], ['factory', 'team', 'time-exemplo']]
    .map(([layer, kind, id]) => ({ layer, context: { kind, id } }));
  const grande = envioDe(casa, autor, { content: conteudo, title: 'Título '.repeat(22).trim(), layer_tags: tags, importance: 'mandatory' });
  // U+202E, U+200B, ESC e uma quebra de linha no título.
  const escondido = envioDe(casa, autor, { title: `a${char(0x202e)}b\nPedido falso`, content: `c${char(0x200b)}d${char(0x1b)}` });
  mudarEstado(casa, { requests: [guardado(escondido, '2026-12-28T11:30:00Z'), guardado(grande)] });

  const [doGrande, doEscondido] = [grande, escondido].map((p) => hashDoPedido(p));
  const data = (em: string): string => formatarDataHoraRotulada(em, { agora });
  assert.deepEqual(textoDosQueAguardam(lista(), destino, agora).split('\n'), [
    '2 pedidos aguardam a revisão do time time-exemplo, no tenant empresa-exemplo',
    `  ${doGrande}`, `    recebido em ${data('2026-12-28T11:00:05Z')}, de ${AUTOR}, importância obrigatória`, `    título: ${grande.payload.title}`,
    `  ${doEscondido}`, `    recebido em ${data('2026-12-28T11:30:00Z')}, de ${AUTOR}, importância importante`, '    título: ab Pedido falso',
    'Para ler um pedido e decidir, rode `ork memory time revisar <request_hash>`.',
  ]);
  const emIngles = naLingua('en', () => textoDosQueAguardam(lista(), destino, agora));
  for (const parte of ['2 requests wait for the review of team', doGrande, doEscondido, 'importance mandatory', 'title: ab Pedido falso']) {
    assert.ok(emIngles.includes(parte), parte);
  }

  const lido = lerPedidoDaRevisao(destino, doGrande, opcoes), { payload } = grande;
  assert.deepEqual([lido.requestHash, lido.request, lido.status, lido.decision], [doGrande, grande, 'pending', null]);
  const ROTULOS: Record<Locale, string[]> = {
    'pt-BR': ['id', 'tenant', 'autor', 'máquina', 'importância', 'contexto', 'tag', 'tag', 'tag', 'título', 'conteúdo'],
    en: ['id', 'tenant', 'author', 'machine', 'importance', 'context', 'tag', 'tag', 'tag', 'title', 'content'],
  };
  const COMECO: Record<Locale, string[]> = {
    'pt-BR': [`Pedido ${doGrande}`, `  recebido em: ${data(lido.received_at)}`, '  envio: para a revisão', '  estado: aguardando',
      'O hash, a assinatura e a máquina deste pedido conferem.', '', `Foi assinado, no contrato ${payload.schema}:`],
    en: [`Request ${doGrande}`, `  received on: ${naLingua('en', () => data(lido.received_at))}`, '  submission: for review', '  state: waiting',
      'The hash, the signature and the machine of this request match.', '', `Was signed, under contract ${payload.schema}:`],
  };
  const valores = (locale: Locale): string[] => [
    payload.id, locale === 'en' ? 'empresa-exemplo, team time-exemplo' : 'empresa-exemplo, time time-exemplo',
    locale === 'en' ? `${AUTOR}, profile builder` : `${AUTOR}, perfil builder`, autor.machineId,
    locale === 'en' ? 'mandatory' : 'obrigatória (mandatory)', 'system:sistema-exemplo',
    'architecture=platform:plataforma-exemplo', 'engineering=component:componente-exemplo', 'factory=team:time-exemplo', payload.title,
  ];
  for (const locale of LINGUAS) for (const largura of [undefined, 40, 80, 200]) {
    const nome = `${locale} ${largura}`, texto = naLingua(locale, () => textoDoPedido(lido, { largura, agora })), linhas = linhasInteiras(texto);
    assert.equal(conteudoDe(texto), conteudo, nome);
    assert.deepEqual(linhas.slice(0, 7), COMECO[locale], nome);
    const doRegistro = ROTULOS[locale].map((rotulo, i) => `  ${rotulo}:${i < 10 ? ` ${valores(locale)[i]}` : ''}`);
    assert.deepEqual(linhas.slice(7, 18), doRegistro, nome);
    assert.ok(linhas.slice(18).every((l) => l.startsWith(MARGEM)), nome);
    const colunas = (l: string): number => [...l].reduce((n, c) => n + (c.codePointAt(0)! < 0x1100 ? 1 : 2), 0);
    assert.ok(texto.split('\n').every((l) => colunas(l) < (largura ?? 80)), nome);
    // O registro sai igual ao da prévia que o autor leu, fora o nome dos itens do catálogo.
    const previa = naLingua(locale, () => textoDaPrevia({ registro: payload, destinos: [destino], catalogo: [] as ItemDoCatalogo[],
      lista: lerListaLocal(null, null, env), largura, agora })).split('\n');
    const inicio = (todas: string[]): number => todas.indexOf(`  id: ${payload.id}`);
    const daRevisao = texto.split('\n');
    if (largura !== 40) assert.deepEqual(daRevisao.slice(inicio(daRevisao)), previa.slice(inicio(previa)), nome);
  }

  // O que não se vê sai como código, e a quebra de linha do título não abre outra linha.
  const doCodigo = textoDoPedido(lerPedidoDaRevisao(destino, doEscondido, opcoes), { largura: 200, agora });
  assert.ok(doCodigo.includes('\n  título: a<U+202E>b<U+000A>Pedido falso\n'));
  assert.equal(conteudoDe(doCodigo), 'c<U+200B>d<U+001B>');
  assert.ok(doCodigo.endsWith('\n\nAviso: 4 caracteres invisíveis ou de controle aparecem acima como código, na forma <U+XXXX>.'));

  // O pedido já decidido mostra a decisão. O motivo também vem de fora.
  const commit = 'a'.repeat(40), quem = personIdDaInscricao(destino.inscricaoId, env), decided_at = '2026-12-28T11:45:00Z';
  const evidence = { forge: 'github', host: 'github.com', id: 7, endpoint: 'repos/empresa-exemplo/rede/pulls/7', commit, merged_by: quem, sha256: 'b'.repeat(64) };
  mudarEstado(casa, { decisions: [
    { request_hash: doGrande, person_id: quem, decided_at, reason: null, evidence },
    { request_hash: doEscondido, person_id: quem, decided_at, reason: `Repetida.\nestado: ${char(0x200b)}valendo`, evidence: null },
  ] });
  const decidido = (hash: string): string[] => textoDoPedido(lerPedidoDaRevisao(destino, hash, opcoes), { largura: 200, agora }).split('\n');
  const daDecisao = [`  decidido por: ${quem}`, `  decidido em: ${data(decided_at)}`];
  assert.deepEqual(decidido(doGrande).slice(3, 9), ['  estado: valendo', ...daDecisao,
    '  PR do merge: github.com, repos/empresa-exemplo/rede/pulls/7', `  commit: ${commit}`, `  merge feito por: ${quem}`]);
  assert.deepEqual(decidido(doEscondido).slice(3, 7), ['  estado: recusada', ...daDecisao, '  motivo: Repetida.<U+000A>estado: <U+200B>valendo']);
  assert.deepEqual(lista(), { total: 0, items: [] });

  // Com mais de 50, o total é o da instância, e a lista diz que não mostra todos.
  const muitos = Array.from({ length: 51 }, (_, i) => guardado(envioDe(casa, autor), `2026-12-28T10:00:${String(i).padStart(2, '0')}Z`));
  mudarEstado(casa, { requests: muitos, decisions: [] });
  const longa = textoDosQueAguardam(lista(), destino, agora).split('\n');
  assert.deepEqual(longa.slice(0, 3), ['51 pedidos aguardam a revisão do time time-exemplo, no tenant empresa-exemplo',
    'A lista mostra os 50 mais antigos.', `  ${muitos[0].request_hash}`]);
  assert.deepEqual(longa.filter((l) => /^ {2}[0-9a-f]{64}$/.test(l)), muitos.slice(0, 50).map((g) => `  ${g.request_hash}`));

  // A recusa da instância sobe com o motivo dela, e nada do que foi lido ficou no disco.
  assert.throws(() => lerPedidoDaRevisao(destino, 'c'.repeat(64), opcoes), recusa('memory.review.request-unknown'));
  mudarEstado(casa, { members: casa.orkmind.estado().members.map((m) => ({ ...m, profile: 'builder' })) });
  assert.throws(lista, recusa('memory.access.profile-forbidden'));
  assert.deepEqual(foto(time), antes);
  assert.deepEqual([...new Set(recebidas(casa))].sort(), ['review.list', 'review.read']);
}));

test('RM121F5-REVISAO adulterado: hash, assinatura ou máquina que não confere impede a leitura, um de cada vez', () => comCasaDaMarcacao((casa) => {
  const { env, destino, relogio, time } = casa, opcoes = { env, relogio };
  const autor = instanciaComAutor(casa), outra = novaMaquina(), antes = foto(time);
  const certo = envioDe(casa, autor), hash = hashDoPedido(certo), { machines } = casa.orkmind.estado();
  const assinar = (pedido: Valor, { chave }: Maquina): PedidoComMemoria =>
    ({ ...pedido, signature: sign(null, Buffer.from(textoAssinado(pedido), 'utf8'), chave).toString('base64') }) as PedidoComMemoria;
  /** O que confere, calculado aqui sem o código da revisão: o hash pedido, a assinatura e a máquina. */
  const oQueConfere = (pedidoHash: string, request: PedidoComMemoria, publicKey: string): boolean[] => [
    hashDoPedido(request) === pedidoHash,
    verify(null, Buffer.from(textoAssinado(request), 'utf8'), createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(request.signature, 'base64')),
    machineIdDaChavePublica(publicKey) === request.machine_id,
  ];

  const outroConteudo = assinar({ ...certo, payload: { ...certo.payload, content: 'Outro conteúdo, com assinatura válida.' } }, autor);
  const assinadoPorOutra = assinar(certo, outra);
  const casos: [string, PedidoComMemoria, string, boolean[]][] = [
    ['hash', outroConteudo, autor.publicKey, [false, true, true]],
    ['assinatura', assinadoPorOutra, autor.publicKey, [true, false, true]],
    ['machine_id', assinadoPorOutra, outra.publicKey, [true, true, false]],
  ];
  const guardar = (request: PedidoComMemoria, publicKey: string): void => mudarEstado(casa, {
    requests: [{ request_hash: hash, received_at: '2026-12-28T11:00:05Z', request }],
    machines: machines.map((m) => (m.person_id === AUTOR ? { ...m, public_key: publicKey } : m)),
  });
  for (const [nome, request, publicKey, esperado] of casos) {
    assert.deepEqual(oQueConfere(hash, request, publicKey), esperado, nome);
    guardar(request, publicKey);
    const estado = casa.orkmind.estado();
    assert.throws(() => lerPedidoDaRevisao(destino, hash, opcoes), recusa('memory.decision.request-altered'), nome);
    assert.deepEqual(casa.orkmind.estado(), estado, nome);
  }

  // O pedido certo, na mesma instância, é lido.
  guardar(certo, autor.publicKey);
  assert.deepEqual(oQueConfere(hash, certo, autor.publicKey), [true, true, true]);
  const lido = lerPedidoDaRevisao(destino, hash, opcoes);
  assert.deepEqual([lido.requestHash, lido.request], [hash, certo]);
  // Só leituras chegaram à instância: nenhuma decisão saiu, e nada foi gravado aqui.
  assert.deepEqual(recebidas(casa), ['review.read', 'review.read', 'review.read', 'review.read']);
  assert.deepEqual(foto(time), antes);
}));

/* --------------------------------------------------------------- decisão */

/** Um terminal que responde estas linhas, na ordem, e depois o fim da entrada. Guarda o que foi mostrado. */
function terminalCom(respostas: (string | null)[], interativo = true) {
  const perguntas: string[] = [], fila = [...respostas];
  return { interativo, perguntas, perguntar: (texto: string): string | null => { perguntas.push(texto); return fila.shift() ?? null; } };
}

/** A instância com um pedido do autor à espera, e a revisão dele com as linhas digitadas. */
function comPedido(casa: CasaDaMarcacao, mudancas: Valor = {}) {
  const autor = instanciaComAutor(casa), pedido = envioDe(casa, autor, mudancas), hash = hashDoPedido(pedido);
  const { env, relogio, destino, orkmind } = casa;
  mudarEstado(casa, { requests: [guardado(pedido)] });
  const inicial = orkmind.estado();
  const situacao = () => ({ decisoes: orkmind.estado().decisions.map((d) => [d.request_hash, d.reason, d.evidence]), valem: orkmind.estado().memories.map((m) => m.record) });
  return {
    autor, pedido, hash, situacao, voltar: () => orkmind.gravarEstado(inicial),
    revisar: (respostas: (string | null)[], opcoes: OpcoesDaDecisao = {}) => {
      const terminal = terminalCom(respostas), antes = orkmind.entradas().length;
      let revisado: PedidoRevisado | undefined, motivo: string | null = null;
      try { revisado = revisarNoTerminal(destino, hash, { env, relogio, terminal, ...opcoes }); } catch (e) { motivo = (e as Error).message; }
      const pedidos = orkmind.entradas().slice(antes).map((bytes): Valor => JSON.parse(bytes.toString('utf8')));
      return { revisado, motivo, perguntas: terminal.perguntas, pedidos, operacoes: pedidos.map((p) => p.operation) };
    },
  };
}

const NADA = { decisoes: [], valem: [] };
const PARA_ARQUITETO = { personId: AUTOR, perfil: 'architect' } as const;
const NAO_E_PALAVRA = ['', '   ', 'sim', 's', 'aprovar agora', 'APROVAR', 'Recusar', 'TROCAR', 'enviar', null];

/** A pessoa da casa troca o perfil de alguém, com as linhas digitadas. */
function trocar({ env, relogio, destino, orkmind }: CasaDaMarcacao, troca: { personId: string; perfil: PerfilDoTime }, respostas: (string | null)[],
  opcoes: OpcoesDaDecisao = {}) {
  const terminal = terminalCom(respostas), antes = orkmind.entradas().length;
  let motivo: string | null = null;
  try { trocarPerfilNoTerminal(destino, troca, { env, relogio, terminal, largura: 200, ...opcoes }); } catch (e) { motivo = (e as Error).message; }
  const pedidos = orkmind.entradas().slice(antes).map((bytes): Valor => JSON.parse(bytes.toString('utf8')));
  return { motivo, perguntas: terminal.perguntas, pedidos, operacoes: pedidos.map((p) => p.operation) };
}
const perfilDe = ({ orkmind }: CasaDaMarcacao, personId: string): string | undefined => orkmind.estado().members.find((m) => m.person_id === personId)?.profile;

/** Os jeitos de a resposta se perder, e se o pedido foi gravado. */
const PERDAS: [Reacao, boolean][] = [
  [{ faz: 'guarda-e-cai' }, true],
  [{ faz: 'guarda-e-responde', texto: 'nada\n', codigo: 0 }, true],
  [{ faz: 'guarda-e-cala' }, true],
  [{ faz: 'responde', texto: 'nada\n', codigo: 0 }, false],
  [{ faz: 'cala' }, false],
  // A instância usa este motivo também para o erro no fim da transação.
  [{ faz: 'recusa', motivo: 'memory.instance.unavailable' }, false],
  [{ faz: 'recusa', motivo: 'memory.motivo.desconhecido' }, false],
];

/** Executa com um prazo menor só em `operacao`. Quando a reação é calar, o prazo dobra até o processo ter lido o pedido. */
function comPrazoCurto<T>({ orkmind }: CasaDaMarcacao, operacao: string, reacao: Reacao, executar: (opcoes: OpcoesDaDecisao) => T): T {
  if (reacao.faz !== 'cala' && reacao.faz !== 'guarda-e-cala') return executar({});
  for (let prazoMs = 1_000; ; prazoMs *= 2) {
    assert.ok(prazoMs <= 64_000, 'o orkmind de teste não chegou a ler o pedido');
    const calados = orkmind.calados().length;
    const r = executar({ enviar: (bytes, d, o) => enviarAoOrkmind(bytes, d, JSON.parse(bytes.toString('utf8')).operation === operacao ? { ...o, prazoMs } : o) });
    if (orkmind.calados().length > calados) return r;
  }
}

test('RM121F5-REVISAO semterminal: entrada redirecionada não lista nem decide, mesmo com a palavra certa, e a instância não é chamada', () => comCasaDaMarcacao((casa) => {
  const { env, relogio, destino, orkmind } = casa, c = comPedido(casa);
  const semTerminal = terminalCom(['aprovar'], false);
  assert.equal(c.revisar([], { terminal: semTerminal }).motivo, 'memory.decision.terminal-required');
  assert.throws(() => listarNoTerminal(destino, { env, relogio, terminal: semTerminal }), recusa('memory.decision.terminal-required'));
  assert.throws(() => trocarPerfilNoTerminal(destino, PARA_ARQUITETO, { env, relogio, terminal: semTerminal }), recusa('memory.decision.terminal-required'));
  assert.deepEqual(semTerminal.perguntas, []);

  // O terminal de verdade, num processo com a entrada redirecionada.
  const roteiro = 'const r=require(process.argv[1]),d=JSON.parse(process.argv[2]);' +
    'for(const f of [()=>r.revisarNoTerminal(d,process.argv[3]),()=>r.listarNoTerminal(d),()=>r.trocarPerfilNoTerminal(d,JSON.parse(process.argv[4]))])' +
    '{try{f();console.log("passou")}catch(e){console.log(e.message)}}';
  for (const input of ['aprovar\n', 'recusar\nRepetida.\n', 'trocar\n', '']) {
    const argumentos = [require.resolve('../src/team-review'), JSON.stringify(destino), c.hash, JSON.stringify(PARA_ARQUITETO)];
    const filho = spawnSync(process.execPath, ['-e', roteiro, ...argumentos], { input, env, encoding: 'utf8' });
    assert.deepEqual([filho.stdout, filho.stderr, filho.status], ['memory.decision.terminal-required\n'.repeat(3), '', 0], input);
  }
  assert.deepEqual([orkmind.chamadas().length, c.situacao()], [0, NADA]);

  // A mesma palavra, num terminal, decide.
  assert.equal(listarNoTerminal(destino, { env, relogio, terminal: terminalCom([]) }).total, 1);
  const feito = c.revisar([' aprovar\r']);
  assert.deepEqual([feito.motivo, feito.revisado], [null, { requestHash: c.hash, situacao: 'decidido', estado: 'approved' }]);
  assert.deepEqual(feito.operacoes, ['review.read', 'review.approve']);
  assert.deepEqual(feito.pedidos[1].payload, { request_hash: c.hash, evidence: null });
  assert.deepEqual(c.situacao(), { decisoes: [[c.hash, null, null]], valem: [c.pedido.payload] });
}));

test('RM121F5-REVISAO despachada: sessão despachada não lista nem decide, e a instância não recebe nenhum pedido', () => comCasaDaMarcacao((casa) => {
  const { relogio, destino, orkmind } = casa, c = comPedido(casa);
  for (const nome of ['ORK_DISPATCH_ID', 'ORK_DISPATCH_THREAD']) {
    const env = { ...casa.env, [nome]: 'despacho-exemplo' };
    // Sem terminal, a sessão despachada ainda é o motivo: ela é conferida primeiro.
    for (const terminal of [terminalCom(['aprovar']), terminalCom(['aprovar'], false)]) {
      assert.equal(c.revisar([], { env, terminal }).motivo, 'memory.decision.dispatched-session', nome);
      assert.throws(() => listarNoTerminal(destino, { env, relogio, terminal }), recusa('memory.decision.dispatched-session'), nome);
      assert.throws(() => trocarPerfilNoTerminal(destino, PARA_ARQUITETO, { env, relogio, terminal }), recusa('memory.decision.dispatched-session'), nome);
      assert.deepEqual(terminal.perguntas, [], nome);
    }
  }
  assert.deepEqual([orkmind.chamadas().length, c.situacao()], [0, NADA]);
  // Fora do despacho, a mesma palavra decide.
  assert.equal(c.revisar(['aprovar']).revisado?.situacao, 'decidido');
  assert.equal(c.situacao().valem.length, 1);
}));

test('RM121F5-REVISAO recusa: sem motivo nada é enviado; com motivo, a memória não vale, e uma aprovação depois disso é recusada', () => comCasaDaMarcacao((casa) => {
  const { env, relogio, destino, time } = casa, c = comPedido(casa), antes = foto(time), agora = relogio();
  const emoji = char(0x1f600);
  for (const motivo of ['', '   ', ` ${char(0x00a0)}\t`, null, 'x'.repeat(501), emoji.repeat(501)]) {
    const r = c.revisar(['recusar', motivo]), nome = JSON.stringify(motivo)?.slice(0, 20);
    assert.deepEqual([r.motivo, r.operacoes, r.perguntas.length], ['memory.decision.reason-missing', ['review.read'], 2], nome);
  }
  assert.deepEqual(c.situacao(), NADA);

  // A pessoa lê o pedido inteiro antes da pergunta, nas duas línguas, e o motivo é pedido em outra linha.
  const PERGUNTAS: Record<Locale, [string, string]> = {
    'pt-BR': ['Digite `aprovar` para a memória valer para o time ou `recusar` para ela não valer. Qualquer outra resposta não decide nada.',
      'Escreva numa linha o motivo da recusa, de 1 a 500 caracteres. O autor da memória o lê.'],
    en: ['Type `aprovar` to make the memory valid for the team or `recusar` to refuse it. Any other answer decides nothing.',
      'Write the reason for the refusal in one line, from 1 to 500 characters. The author of the memory reads it.'],
  };
  const lido = lerPedidoDaRevisao(destino, c.hash, { env, relogio });
  for (const locale of LINGUAS) comLocale(locale, () => {
    const { perguntas } = c.revisar(['recusar', ''], { largura: 200 }), [decidir, motivo] = PERGUNTAS[locale];
    assert.deepEqual(perguntas, [`${textoDoPedido(lido, { largura: 200, agora })}\n\n${decidir}\n> `, `${motivo}\n> `], locale);
  });

  const motivo = emoji.repeat(500), feito = c.revisar(['recusar', `  ${motivo} \r`]);
  assert.deepEqual([feito.motivo, feito.revisado], [null, { requestHash: c.hash, situacao: 'decidido', estado: 'refused' }]);
  assert.deepEqual(feito.operacoes, ['review.read', 'review.refuse']);
  assert.deepEqual(feito.pedidos[1].payload, { request_hash: c.hash, reason: motivo });
  const recusada = { decisoes: [[c.hash, motivo, null]], valem: [] };
  assert.deepEqual(c.situacao(), recusada);
  assert.equal(textoDoRevisado(feito.revisado!), 'Memória recusada. Ela não vale para o time, e o autor pode ler o motivo.');
  assert.equal(comLocale('en', () => textoDoRevisado(feito.revisado!)), 'Memory refused. It is not valid for the team, and the author can read the reason.');

  // O pedido decidido é mostrado com a decisão, e ninguém é perguntado.
  const depois = c.revisar(['aprovar']);
  assert.deepEqual([depois.motivo, depois.operacoes, depois.perguntas], [null, ['review.read'], []]);
  assert.deepEqual([depois.revisado?.situacao, depois.revisado?.estado], ['ja-decidido', 'refused']);
  const texto = textoDoRevisado(depois.revisado!, { agora });
  assert.ok(texto.includes('\n  estado: recusada\n') && texto.includes(c.pedido.payload.id));
  assert.ok(texto.endsWith('\n\nEste pedido já foi decidido, e a decisão é final.'));

  // Quem já estava com a pergunta aberta quando outra pessoa recusou não consegue aprovar.
  c.voltar();
  const comRecusaNoMeio = { interativo: true, perguntar: () => {
    assert.equal(c.revisar(['recusar', 'Repetida.']).revisado?.estado, 'refused');
    return 'aprovar';
  } };
  assert.equal(c.revisar([], { terminal: comRecusaNoMeio }).motivo, 'memory.review.already-decided');
  assert.deepEqual(c.situacao(), { decisoes: [[c.hash, 'Repetida.', null]], valem: [] });

  // A obrigatória sem a evidência do merge só pode ser recusada, e a pergunta diz isso.
  const forja = criarForjaDeTeste(casa.pasta, 'github', env).opcoes;
  const obrigatoria = comPedido(casa, { importance: 'mandatory' }), aprovada = obrigatoria.revisar(['aprovar'], { forja, largura: 200 });
  assert.deepEqual([aprovada.motivo, aprovada.operacoes], ['memory.decision.merge-missing', ['review.read']]);
  assert.ok(aprovada.perguntas[0].endsWith('\n\nEsta memória é obrigatória e só pode ser aprovada depois do merge do PR dela. ' +
    'Digite `recusar` para ela não valer. Qualquer outra resposta não decide nada.\n> '));
  assert.equal(obrigatoria.revisar(['recusar', 'Repetida.'], { forja }).revisado?.estado, 'refused');
  assert.deepEqual(obrigatoria.situacao(), { decisoes: [[obrigatoria.hash, 'Repetida.', null]], valem: [] });
  assert.deepEqual(foto(time), antes);
}));

test('RM121F5-REVISAO incerta: sem o aceite, o ork lê o pedido de novo e mostra o estado, e a decisão é enviada uma vez só', () => comCasaDaMarcacao((casa) => {
  const { env, relogio, destino, orkmind } = casa, c = comPedido(casa), quem = personIdDaInscricao(destino.inscricaoId, env);
  const PERDIDA = 'A instância não confirmou a decisão. O `ork` leu o pedido de novo, sem enviar outra decisão.';
  const DECISOES = [
    { operacao: 'review.approve', respostas: ['aprovar'], motivo: null, estado: 'approved', nome: 'valendo' },
    { operacao: 'review.refuse', respostas: ['recusar', 'Repetida.'], motivo: 'Repetida.', estado: 'refused', nome: 'recusada' },
  ] as const;
  const reagirA = (operacao: string, reacao: Reacao, leitura: Reacao = { faz: 'atende' }): void =>
    orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { [operacao]: reacao, 'review.read': leitura } });

  for (const { operacao, respostas, motivo, estado, nome } of DECISOES) for (const [reacao, gravada] of PERDAS) {
    const caso = `${operacao} ${JSON.stringify(reacao)}`;
    reagirA(operacao, reacao);
    const r = comPrazoCurto(casa, operacao, reacao, (opcoes) => { c.voltar(); return c.revisar([...respostas], opcoes); });
    assert.deepEqual([r.motivo, r.operacoes], [null, ['review.read', operacao, 'review.read']], caso);
    assert.deepEqual([r.revisado?.situacao, r.revisado?.estado], ['resposta-perdida', gravada ? estado : 'pending'], caso);
    assert.equal(orkmind.estado().decisions.length, gravada ? 1 : 0, caso);

    const texto = textoDoRevisado(r.revisado!, { largura: 200, agora: relogio() }).split('\n');
    assert.deepEqual([texto[0], texto[1]], [PERDIDA, `Pedido ${c.hash}`], caso);
    assert.ok(texto.includes(`  estado: ${gravada ? nome : 'aguardando'}`), caso);
    assert.equal(texto.includes(`  decidido por: ${quem}`), gravada, caso);
    assert.equal(texto.includes(`  motivo: ${motivo}`), gravada && motivo !== null, caso);
    assert.equal(texto.at(-1) === 'Até esta leitura, nenhuma decisão foi gravada. Para decidir, rode o comando de novo.', !gravada, caso);
    assert.ok(comLocale('en', () => textoDoRevisado(r.revisado!)).startsWith('The instance did not confirm the decision.'), caso);

    // Rodar de novo decide o que não foi gravado, e só mostra o que foi.
    reagirA(operacao, { faz: 'atende' });
    const deNovo = c.revisar([...respostas]);
    assert.deepEqual([deNovo.revisado?.situacao, deNovo.revisado?.estado], [gravada ? 'ja-decidido' : 'decidido', estado], caso);
    assert.equal(orkmind.estado().decisions.length, 1, caso);
  }

  for (const { operacao, respostas } of DECISOES) {
    // A leitura seguinte também falha: ninguém sabe o estado, e nada é enviado de novo.
    for (const leitura of [{ faz: 'guarda-e-cai' }, { faz: 'recusa', motivo: 'memory.instance.unavailable' }] as const) {
      c.voltar();
      reagirA(operacao, { faz: 'atende' });
      const fila: (string | null)[] = [...respostas];
      const terminal = { interativo: true, perguntar: () => { reagirA(operacao, { faz: 'guarda-e-cai' }, leitura); return fila.shift() ?? null; } };
      const r = c.revisar([], { terminal });
      assert.deepEqual([r.motivo, r.operacoes], ['memory.decision.uncertain', ['review.read', operacao, 'review.read']], leitura.faz);
      assert.equal(orkmind.estado().decisions.length, 1, leitura.faz);
    }
    // Uma recusa clara e um processo que nem abriu provam que nada foi gravado: o motivo sobe, sem outra leitura.
    c.voltar();
    reagirA(operacao, { faz: 'recusa', motivo: 'memory.access.profile-forbidden' });
    const recusado = c.revisar([...respostas]);
    assert.deepEqual([recusado.motivo, recusado.operacoes], ['memory.access.profile-forbidden', ['review.read', operacao]]);
    reagirA(operacao, { faz: 'recusa', motivo: 'memory.instance.undeclared' });
    const semDeclare = c.revisar([...respostas]);
    assert.deepEqual([semDeclare.motivo, semDeclare.operacoes], ['memory.instance.undeclared', ['review.read', operacao]]);
    reagirA(operacao, { faz: 'atende' });
    const semProcesso = c.revisar([...respostas], { enviar: (bytes, d, o) => (JSON.parse(bytes.toString('utf8')).operation === operacao
      ? { tipo: 'falha', motivo: 'memory.transport.unavailable' } : enviarAoOrkmind(bytes, d, o)) });
    assert.deepEqual([semProcesso.motivo, semProcesso.operacoes], ['memory.transport.unavailable', ['review.read']]);
    assert.deepEqual(c.situacao(), NADA);
  }
}));

test('RM121F5-REVISAO palavra: só a palavra pedida aprova, recusa ou troca perfil, cada uma na sua pergunta', () => comCasaDaMarcacao((casa) => {
  const c = comPedido(casa);
  // A palavra da outra pergunta também não vale.
  for (const resposta of [...NAO_E_PALAVRA, 'trocar']) {
    const r = c.revisar([resposta]), nome = `${resposta}`;
    assert.deepEqual([r.motivo, r.operacoes, r.perguntas.length], ['memory.decision.unconfirmed', ['review.read'], 1], nome);
  }
  assert.deepEqual(c.situacao(), NADA);
  assert.equal(c.revisar(['aprovar']).revisado?.estado, 'approved');
  assert.deepEqual(c.situacao().valem, [c.pedido.payload]);
  c.voltar();
  assert.equal(c.revisar(['recusar', 'Repetida.']).revisado?.estado, 'refused');
  assert.deepEqual(c.situacao(), { decisoes: [[c.hash, 'Repetida.', null]], valem: [] });

  instanciaComAutor(casa, 'leadership');
  for (const resposta of [...NAO_E_PALAVRA, 'aprovar', 'recusar']) {
    const r = trocar(casa, PARA_ARQUITETO, [resposta]);
    assert.deepEqual([r.motivo, r.operacoes, r.perguntas.length], ['memory.decision.unconfirmed', [], 1], `${resposta}`);
  }
  assert.equal(perfilDe(casa, AUTOR), 'builder');
  assert.deepEqual([trocar(casa, PARA_ARQUITETO, [' trocar\r']).motivo, perfilDe(casa, AUTOR)], [null, 'architect']);
}));

test('RM121F5-REVISAO autor: a pessoa vê só os próprios pedidos, com o estado e o motivo da recusa, sem terminal', () => comCasaDaMarcacao((casa) => {
  const { env, relogio, destino, orkmind, time } = casa, opcoes = { env, relogio }, agora = relogio();
  const outro = instanciaComAutor(casa, 'builder'), eu = personIdDaInscricao(destino.inscricaoId, env), minha = lerChaveDaMaquina(env);
  const antes = foto(time), data = (em: string): string => formatarDataHoraRotulada(em, { agora });
  const texto = (): string => textoDosMeusPedidos(lerMeusPedidos(destino, opcoes), destino, agora);
  const deOutro = envioDe(casa, outro, { title: 'De outra pessoa' });
  mudarEstado(casa, { requests: [guardado(deOutro)] });
  assert.equal(texto(), 'Nenhum pedido seu no time time-exemplo, no tenant empresa-exemplo.');
  assert.equal(comLocale('en', texto), 'No request of yours in team time-exemplo, in tenant empresa-exemplo.');

  const meu = (title: string, importance = 'important'): PedidoComMemoria => envioDe(casa, minha, { title, importance }, eu);
  const [aguarda, vale, recusado] = [meu('Aguarda', 'mandatory'), meu(`Va${char(0x200b)}le\nestado: recusada`), meu('Não vale', 'low')];
  const [doAguarda, doVale, doRecusado] = [aguarda, vale, recusado].map((p) => hashDoPedido(p));
  const decisao = { person_id: AUTOR, decided_at: '2026-12-28T11:45:00Z', evidence: null };
  mudarEstado(casa, {
    requests: [guardado(recusado, '2026-12-28T11:10:00Z'), guardado(deOutro), guardado(aguarda, '2026-12-28T11:30:00Z'), guardado(vale, '2026-12-28T11:20:00Z')],
    decisions: [{ ...decisao, request_hash: doVale, reason: null }, { ...decisao, request_hash: doRecusado, reason: `Repetida.\nestado: ${char(0x202e)}valendo` }],
  });
  assert.deepEqual(texto().split('\n'), [
    '3 pedidos seus no time time-exemplo, no tenant empresa-exemplo',
    `  ${doAguarda}`, `    recebido em ${data('2026-12-28T11:30:00Z')}, importância obrigatória`, '    título: Aguarda', '    estado: aguardando',
    `  ${doVale}`, `    recebido em ${data('2026-12-28T11:20:00Z')}, importância importante`, '    título: Vale estado: recusada', '    estado: valendo',
    `  ${doRecusado}`, `    recebido em ${data('2026-12-28T11:10:00Z')}, importância baixa`, '    título: Não vale', '    estado: recusada',
    '    motivo: Repetida. estado: valendo',
  ]);
  const emIngles = comLocale('en', texto).split('\n');
  assert.equal(emIngles[0], '3 requests of yours in team time-exemplo, in tenant empresa-exemplo');
  assert.deepEqual(emIngles.filter((l) => /^ {4}(?:state|reason): /.test(l)),
    ['    state: waiting', '    state: valid', '    state: refused', '    reason: Repetida. estado: valendo']);

  // Qualquer perfil lê os próprios, e a lista do time continua sendo só de quem revisa.
  const { members } = orkmind.estado();
  for (const profile of PERFIS_DO_TIME) {
    mudarEstado(casa, { members: members.map((m) => (m.person_id === eu ? { ...m, profile } : m)) });
    assert.deepEqual(lerMeusPedidos(destino, opcoes).items.map((i) => i.request_hash), [doAguarda, doVale, doRecusado], profile);
  }
  // Com mais de 50, o total é o da instância, e a lista diz que não mostra todos.
  const muitos = Array.from({ length: 51 }, (_, i) => guardado(meu(`Pedido ${i}`), `2026-12-28T10:00:${String(i).padStart(2, '0')}Z`));
  mudarEstado(casa, { requests: muitos, decisions: [] });
  const longa = texto().split('\n');
  assert.deepEqual(longa.slice(0, 3), ['51 pedidos seus no time time-exemplo, no tenant empresa-exemplo', 'A lista mostra os 50 mais novos.', `  ${muitos[50].request_hash}`]);
  assert.equal(longa.filter((l) => /^ {2}[0-9a-f]{64}$/.test(l)).length, 50);

  // A sessão despachada não lê, e nada do que foi lido ficou no disco.
  const chamadas = orkmind.chamadas().length;
  assert.throws(() => lerMeusPedidos(destino, { relogio, env: { ...env, ORK_DISPATCH_ID: 'despacho-exemplo' } }), recusa('memory.decision.dispatched-session'));
  assert.equal(orkmind.chamadas().length, chamadas);
  assert.deepEqual([...new Set(recebidas(casa))], ['review.list']);
  assert.deepEqual(foto(time), antes);
}));

test('RM121F5-REVISAO linha: o terminal lê inteiro um motivo de 500 caracteres de quatro bytes', () => {
  const roteiro = 'process.stdout.write(JSON.stringify(require(process.argv[1]).terminalDoProcesso().perguntar("motivo? ")))';
  const lerNoFilho = (linha: string): string | null => {
    const filho = spawnSync(process.execPath, ['-e', roteiro, require.resolve('../src/team-identity-publication')],
      { input: linha, encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.deepEqual([filho.stderr, filho.status], ['motivo? ', 0]);
    return JSON.parse(filho.stdout);
  };
  const motivo = char(0x1f600).repeat(500);
  assert.equal(Buffer.byteLength(motivo), 2_000);
  assert.equal(lerNoFilho(`${motivo}\n`), motivo);
  // Só a primeira linha é a resposta. Sem a quebra de linha, a entrada acabou e não há resposta.
  assert.equal(lerNoFilho('recusar\nRepetida.\n'), 'recusar');
  assert.equal(lerNoFilho(motivo), null);
});

/* ------------------------------------------------- merge da obrigatória */

const DAS_MEMORIAS = 'ork/memoria-do-time', OUTRA_CONTA = 77;
const PERGUNTA_SO_RECUSA = 'Esta memória é obrigatória e só pode ser aprovada depois do merge do PR dela. ' +
  'Digite `recusar` para ela não valer. Qualquer outra resposta não decide nada.';

/** O documento que o PR mostra, montado aqui sem o código do produto. */
const documentoDe = ({ payload }: PedidoComMemoria, hash: string): Valor => {
  const { tenant_id, team_id, title, importance, context, layer_tags } = payload;
  return { schema: 'orkmind.team-memory-mandatory/v1', tenant_id, team_id, title, importance, context, layer_tags, request_hash: hash };
};

/** Uma casa em que o revisor é a conta 42 da forja falsa, com os dois repositórios. */
const comForja = (tipo: TipoDaForja, executar: (c: ReturnType<typeof daForja>) => void): Promise<void> =>
  comCasaDaMarcacao((casa) => executar(daForja(casa, tipo)));
async function nasDuasForjas(executar: (c: ReturnType<typeof daForja>) => void): Promise<void> {
  for (const tipo of ['github', 'gitlab'] as const) await comForja(tipo, executar);
}
function daForja(casa: CasaDaMarcacao, tipo: TipoDaForja) {
  const forja = criarForjaDeTeste(casa.pasta, tipo, casa.env), repo = forja.coletivo, github = tipo === 'github';
  commitarNaForja(repo, DAS_MEMORIAS, 'README.md', 'leia\n');
  /** Uma obrigatória à espera. `revisar` já leva a forja. */
  const memoria = () => {
    const c = comPedido(casa, { importance: 'mandatory' });
    return { ...c, revisar: (respostas: (string | null)[], opcoes: OpcoesDaDecisao = {}) => c.revisar(respostas, { forja: forja.opcoes, largura: 200, ...opcoes }) };
  };
  /** Abre o PR direto no coletivo, sem o código do produto, e devolve o número dele. */
  const abrirPr = (hash: string, documento: Valor, { origem = `ork/memoria-obrigatoria-${hash.slice(0, 16)}`, destino = DAS_MEMORIAS } = {}): number => {
    if (!branchesDe(repo).includes(origem)) {
      gitDaForja(repo, ['update-ref', `refs/heads/${origem}`, pontaDe(repo, destino)!]);
      commitarNaForja(repo, origem, `memorias/${hash}.json`, `${JSON.stringify(documento, null, 2)}\n`);
    }
    const corpo = github ? { title: 'Título', body: 'Corpo', head: origem, base: destino }
      : { title: 'Título', description: 'Corpo', source_branch: origem, target_branch: destino };
    const caminho = github ? `repos/${COLETIVO}/pulls` : `projects/${encodeURIComponent(COLETIVO)}/merge_requests`;
    const r = forja.opcoes.rodar({ cmd: github ? 'gh' : 'glab', args: ['api', '-i', '--method', 'POST', caminho], prazoMs: 1000, maxBuffer: 1024, entrada: JSON.stringify(corpo) });
    assert.match(r.stdout, /^HTTP\/\S+ 201/);
    return forja.prs().length;
  };
  const urlDoPr = (numero: number): string => `https://${HOSTS[tipo]}/${COLETIVO}/${github ? 'pull' : '-/merge_requests'}/${numero}`;
  return { casa, forja, tipo, github, memoria, abrirPr, urlDoPr, contaDe: (id: number): string => `${tipo}:${HOSTS[tipo]}/${id}` };
}

/** A mesma forja, com outros campos no PR lido inteiro. A lista não muda. */
const comDetalhe = ({ opcoes }: ForjaDeTeste, mudancas: Valor): ForjaDeTeste['opcoes'] => ({ ...opcoes, rodar: (chamada) => {
  const r = opcoes.rodar(chamada);
  if (!chamada.args.some((a) => /\/(?:pulls|merge_requests)\/[0-9]+$/.test(a))) return r;
  return http(200, { ...JSON.parse(r.stdout.slice(r.stdout.indexOf('\r\n\r\n') + 4)), ...mudancas });
} });

test('RM121F5-MERGE evidencia: a aprovação leva os sete campos do merge lido no repositório coletivo, com merge commit e com squash', () => nasDuasForjas((c) => {
  const { casa, forja, tipo, github, memoria, abrirPr, contaDe } = c;
  for (const metodo of ['merge', 'squash'] as Metodo[]) {
    const m = memoria(), documento = documentoDe(m.pedido, m.hash), id = abrirPr(m.hash, documento), commit = forja.mesclar(id, metodo);
    const antes = forja.chamadas().length, feito = m.revisar([]), nome = `${tipo} ${metodo}`;
    const evidence = {
      forge: tipo, host: HOSTS[tipo], id, commit, merged_by: contaDe(CONTA), sha256: digest(documento),
      endpoint: github ? `repos/empresa-exemplo/rede/pulls/${id}` : `projects/empresa-exemplo%2Frede/merge_requests/${id}`,
    };
    assert.deepEqual([feito.motivo, feito.operacoes], [null, ['review.read', 'review.approve']], nome);
    assert.deepEqual(feito.pedidos[1].payload, { request_hash: m.hash, evidence }, nome);
    assert.deepEqual(m.situacao(), { decisoes: [[m.hash, null, evidence]], valem: [m.pedido.payload] }, nome);
    // Quem revisa só lê a forja.
    assert.deepEqual(forja.chamadas().slice(antes).filter((chamada) => !/^(?:GET |pr list$|auth status$)/.test(chamada)), [], nome);
    // O pedido decidido mostra a evidência, sem ler a forja de novo.
    const lidas = forja.chamadas().length, texto = textoDoRevisado(m.revisar([]).revisado!, { largura: 200, agora: casa.relogio() });
    assert.ok(texto.includes(`\n  PR do merge: ${HOSTS[tipo]}, ${evidence.endpoint}\n  commit: ${commit}\n  merge feito por: ${contaDe(CONTA)}\n`), nome);
    assert.equal(forja.chamadas().length, lidas, nome);
  }
}));

test('RM121F5-MERGE trocado: merge de outra branch, com outro documento ou sem a conta não gera aprovação, com o motivo de cada um', () => nasDuasForjas((c) => {
  const { forja, github, memoria, abrirPr } = c;
  const conferir = (m: ReturnType<typeof memoria>, motivo: string, nome: string, opcoes: OpcoesDaDecisao = {}): void => {
    const r = m.revisar(['aprovar'], opcoes);
    assert.deepEqual([r.motivo, r.operacoes, m.situacao()], [motivo, ['review.read'], NADA], nome);
    assert.ok(r.perguntas[0].endsWith(`\n\n${motivo === 'memory.decision.merge-missing' ? 'Nenhum PR desta memória tem merge.'
      : 'O PR com merge não serve de evidência: ele é de outra branch, tem outro documento, ou a forja não diz quem fez o merge.'}\n\n${PERGUNTA_SO_RECUSA}\n> `), nome);
  };

  // Um campo diferente no commit do merge, um de cada vez.
  const TROCAS: Valor = {
    schema: 'orkmind.team-memory-mandatory/v2', tenant_id: 'outra-empresa', team_id: 'outro-time', title: 'Outro título', importance: 'important',
    context: { kind: 'system', id: 'outro-sistema' }, layer_tags: [], request_hash: 'a'.repeat(64), content: 'campo a mais',
  };
  for (const [campo, valor] of Object.entries(TROCAS)) {
    const m = memoria();
    forja.mesclar(abrirPr(m.hash, { ...documentoDe(m.pedido, m.hash), [campo]: valor }), 'merge');
    conferir(m, 'memory.decision.merge-mismatch', campo);
  }

  // Os leitores da forja tiram da lista o PR de outra origem e o de outro destino.
  for (const branches of [{ origem: 'outra-origem' }, { destino: 'main' }]) {
    const m = memoria();
    forja.mesclar(abrirPr(m.hash, documentoDe(m.pedido, m.hash), branches), 'merge');
    conferir(m, 'memory.decision.merge-missing', JSON.stringify(branches));
  }

  // O PR da lista está certo, e o lido inteiro diz outra coisa.
  const m = memoria();
  forja.mesclar(abrirPr(m.hash, documentoDe(m.pedido, m.hash)), 'merge');
  const DETALHES: [string, Valor][] = github
    ? [['origem', { head: { ref: 'outra-origem', sha: 'a'.repeat(40) } }], ['destino', { base: { ref: 'main' } }], ['conta', { merged_by: null }]]
    : [['origem', { source_branch: 'outra-origem' }], ['destino', { target_branch: 'main' }], ['conta', { merge_user: null, merged_by: null }]];
  for (const [nome, mudancas] of DETALHES) conferir(m, 'memory.decision.merge-mismatch', nome, { forja: comDetalhe(forja, mudancas) });
  // Sem a troca, o mesmo merge aprova.
  assert.equal(m.revisar([], { forja: comDetalhe(forja, {}) }).revisado?.estado, 'approved');
}));

test('RM121F5-MERGE busca: a leitura da forja que falha dá o motivo dela, não aprova, e a recusa funciona', () => nasDuasForjas((c) => {
  const { casa, forja, github, memoria, abrirPr } = c, m = memoria(), id = abrirPr(m.hash, documentoDe(m.pedido, m.hash));
  forja.mesclar(id, 'merge');
  const semGit = { ...forja.opcoes, urlDoGit: () => path.join(casa.pasta, 'nao-existe.git') };
  const FALHAS: [string, () => void, string, OpcoesDaDecisao?][] = [
    // O `gh pr list` não manda código. Sem ele, o motivo é o da forja que não respondeu.
    ['busca recusada', () => forja.reagir('busca', 403), github ? 'forja.indisponivel' : 'forja.sem-permissao'],
    ['busca sem resposta', () => forja.reagir('busca', 'cala'), 'forja.indisponivel'],
    ['detalhe recusado', () => forja.reagir('leitura', 403), 'forja.sem-permissao'],
    ['detalhe sem resposta', () => forja.reagir('leitura', 'cala'), 'forja.indisponivel'],
    ['commit', () => undefined, 'forja.indisponivel', { forja: semGit }],
    ['commit fora da branch', () => undefined, 'forja.indisponivel', { forja: comDetalhe(forja, { merge_commit_sha: 'a'.repeat(40) }) }],
  ];
  for (const [nome, falhar, motivo, opcoes] of FALHAS) {
    m.voltar();
    falhar();
    const aprovar = m.revisar(['aprovar'], opcoes);
    assert.deepEqual([aprovar.motivo, aprovar.operacoes, m.situacao()], [motivo, ['review.read'], NADA], nome);
    assert.ok(aprovar.perguntas[0].endsWith(`\n\nO \`ork\` não conseguiu ler na forja o PR desta memória (${motivo}). ` +
      `Não dá para saber se há um PR aberto, e recusar a memória não o fecha.\n\n${PERGUNTA_SO_RECUSA}\n> `), nome);
    const recusada = m.revisar(['recusar', 'Repetida.'], opcoes);
    assert.deepEqual([recusada.motivo, recusada.revisado], [null, { requestHash: m.hash, situacao: 'decidido', estado: 'refused', prAberto: 'nao-lido' }], nome);
    assert.deepEqual(m.situacao(), { decisoes: [[m.hash, 'Repetida.', null]], valem: [] }, nome);
    assert.ok(textoDoRevisado(recusada.revisado!, { largura: 200 }).includes('\nO `ork` não conseguiu ver se esta memória tem um PR aberto.'), nome);
    forja.reagir('busca', null);
    forja.reagir('leitura', null);
  }
  // Com a forja de volta, o mesmo merge aprova, e a memória com o PR ainda aberto fica sem merge.
  m.voltar();
  assert.equal(m.revisar([]).revisado?.estado, 'approved');
  const outra = memoria();
  abrirPr(outra.hash, documentoDe(outra.pedido, outra.hash));
  assert.equal(outra.revisar(['aprovar']).motivo, 'memory.decision.merge-missing');
}));

test('RM121F5-MERGE fechado: PR aberto ou fechado sem merge não aprova, e a recusa funciona e diz qual PR ficou aberto', () => nasDuasForjas((c) => {
  const { casa, forja, memoria, abrirPr, urlDoPr } = c, m = memoria(), documento = documentoDe(m.pedido, m.hash);
  const conferir = (nome: string, prAberto?: { numero: number; url: string }): void => {
    m.voltar();
    const aprovar = m.revisar(['aprovar']);
    assert.deepEqual([aprovar.motivo, aprovar.operacoes, m.situacao()], ['memory.decision.merge-missing', ['review.read'], NADA], nome);
    assert.ok(aprovar.perguntas[0].endsWith(`\n\nNenhum PR desta memória tem merge.\n${prAberto
      ? `O PR ${prAberto.numero} está aberto, em ${prAberto.url}. Recusar a memória não o fecha.\n` : ''}\n${PERGUNTA_SO_RECUSA}\n> `), nome);
    const recusada = m.revisar(['recusar', 'Repetida.']);
    assert.deepEqual(recusada.revisado, { requestHash: m.hash, situacao: 'decidido', estado: 'refused', ...(prAberto ? { prAberto } : {}) }, nome);
    assert.deepEqual(textoDoRevisado(recusada.revisado!, { largura: 200 }).split('\n').slice(1), prAberto
      ? [`O PR ${prAberto.numero} continua aberto, em ${prAberto.url}. Feche-o na forja: um merge depois da recusa não faz a memória valer.`] : [], nome);
    assert.deepEqual(m.situacao(), { decisoes: [[m.hash, 'Repetida.', null]], valem: [] }, nome);
  };
  conferir('sem PR');
  const numero = abrirPr(m.hash, documento), aberto = { numero, url: urlDoPr(numero) };
  conferir('aberto', aberto);

  // Com a resposta da recusa perdida, o texto também diz qual PR ficou aberto.
  m.voltar();
  casa.orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'review.refuse': { faz: 'guarda-e-cai' } } });
  const perdida = m.revisar(['recusar', 'Repetida.']).revisado!;
  assert.deepEqual([perdida.situacao, perdida.estado, perdida.prAberto], ['resposta-perdida', 'refused', aberto]);
  assert.ok(comLocale('en', () => textoDoRevisado(perdida, { largura: 200 })).endsWith(`\nPR ${numero} is still open, at ${aberto.url}. ` +
    'Close it on the forge: a merge after the refusal does not make the memory valid.'));
  casa.orkmind.reagir({ padrao: { faz: 'atende' } });

  forja.fechar(numero);
  conferir('fechado');
  // Uma pessoa abriu outro PR da mesma branch, e o merge dele vale.
  const segundo = abrirPr(m.hash, documento);
  forja.mesclar(segundo, 'merge');
  m.voltar();
  const aprovada = m.revisar([]);
  assert.deepEqual([aprovada.revisado?.estado, aprovada.pedidos[1].payload.evidence.id], ['approved', segundo]);
}));

test('RM121F5-MERGE outraconta: o merge da própria pessoa aprova sem pergunta, e o de outra conta só com a palavra', () => nasDuasForjas((c) => {
  const { casa, forja, memoria, abrirPr, contaDe } = c;
  const meu = memoria();
  forja.mesclar(abrirPr(meu.hash, documentoDe(meu.pedido, meu.hash)), 'merge');
  const feito = meu.revisar(['recusar', 'Repetida.']);
  assert.deepEqual([feito.motivo, feito.perguntas], [null, []]);
  assert.deepEqual(feito.revisado, { requestHash: meu.hash, situacao: 'decidido', estado: 'approved', mergeProprio: true });
  assert.equal(textoDoRevisado(feito.revisado!, { largura: 200 }), 'Memória aprovada. Ela já vale para o time.\n' +
    'O merge do PR foi feito com a sua conta. Por isso, o `ork` não fez outra pergunta.');

  const m = memoria(), id = abrirPr(m.hash, documentoDe(m.pedido, m.hash)), commit = forja.mesclar(id, 'squash', OUTRA_CONTA);
  const lido = lerPedidoDaRevisao(casa.destino, m.hash, casa), agora = casa.relogio();
  for (const resposta of ['', 'sim', 'APROVAR', 'aprovar agora', null]) {
    const r = m.revisar([resposta]);
    assert.deepEqual([r.motivo, r.operacoes, m.situacao()], ['memory.decision.unconfirmed', ['review.read'], NADA], `${resposta}`);
    // A pessoa lê a memória inteira e a conta que fez o merge antes de responder.
    assert.equal(r.perguntas.length, 1);
    assert.ok(r.perguntas[0].startsWith(`${textoDoPedido(lido, { largura: 200, agora })}\n\nO PR desta memória já tem merge, feito por outra conta:\n  PR do merge: `));
    assert.ok(r.perguntas[0].endsWith(`\n  commit: ${commit}\n  merge feito por: ${contaDe(OUTRA_CONTA)}\n\n` +
      'Digite `aprovar` para a memória valer para o time ou `recusar` para ela não valer. Qualquer outra resposta não decide nada.\n> '));
  }
  assert.ok(comLocale('en', () => m.revisar([null])).perguntas[0].includes(`\n  merged by: ${contaDe(OUTRA_CONTA)}\n`));

  // Recusar também funciona, e não há PR aberto para fechar.
  assert.deepEqual(m.revisar(['recusar', 'Repetida.']).revisado, { requestHash: m.hash, situacao: 'decidido', estado: 'refused' });
  m.voltar();
  const aprovada = m.revisar(['aprovar']);
  assert.deepEqual(aprovada.revisado, { requestHash: m.hash, situacao: 'decidido', estado: 'approved' });
  assert.equal(aprovada.pedidos[1].payload.evidence.merged_by, contaDe(OUTRA_CONTA));
  assert.deepEqual(m.situacao().valem, [m.pedido.payload]);
}));

/* ------------------------------------------------------ troca de perfil */

test('RM121F5-PERFIL lideranca: a Liderança passa um Builder a Arquiteto, e a aprovação que ele não conseguia fazer é aceita', () => comCasaDaMarcacao((casa) => {
  const { env, destino, relogio, orkmind, time } = casa, antes = foto(time);
  const autor = instanciaComAutor(casa, 'leadership'), pedido = envioDe(casa, autor), hash = hashDoPedido(pedido);
  mudarEstado(casa, { requests: [guardado(pedido)] });
  /** O pedido da outra pessoa, da máquina dela. */
  const aprovar = () => enviarAoOrkmind(Buffer.from(JSON.stringify(montarPedido({
    requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, personId: AUTOR, maquina: autor, hora: relogio(),
    operacao: 'review.approve', payload: { request_hash: hash, evidence: null },
  }))), destino, { env });
  assert.deepEqual(aprovar(), { tipo: 'recusa', motivo: 'memory.access.profile-forbidden' });

  const inicial = orkmind.estado(), feito = trocar(casa, PARA_ARQUITETO, ['trocar']);
  assert.deepEqual([feito.motivo, feito.operacoes], [null, ['profile.change']]);
  assert.deepEqual(feito.pedidos[0].payload, { person_id: AUTOR, profile: 'architect' });
  // Só o perfil dessa pessoa mudou.
  assert.deepEqual(orkmind.estado().members, inicial.members.map((m) => (m.person_id === AUTOR ? { ...m, profile: 'architect' } : m)));
  assert.deepEqual(aprovar(), { tipo: 'ok', resultado: 'aprovado', perfil: null });
  assert.deepEqual(orkmind.estado().memories.map((m) => m.record), [pedido.payload]);

  // Antes da palavra, a pessoa lê quem muda, em que time e para qual perfil.
  assert.deepEqual(feito.perguntas, ['Troca de perfil\n' + `  pessoa: ${AUTOR}\n` + '  time: time-exemplo, no tenant empresa-exemplo\n  perfil novo: arquiteto\n\n' +
    'Digite `trocar` para trocar o perfil. Qualquer outra resposta não troca nada.\n> ']);
  assert.deepEqual(comLocale('en', () => trocar(casa, PARA_ARQUITETO, [null])).perguntas, ['Profile change\n' + `  person: ${AUTOR}\n` +
    '  team: time-exemplo, in tenant empresa-exemplo\n  new profile: architect\n\nType `trocar` to change the profile. Any other answer changes nothing.\n> ']);
  const texto = (): string => textoDoPerfilTrocado(PARA_ARQUITETO, destino, { largura: 200 });
  assert.equal(texto(), `Perfil trocado: ${AUTOR} agora é arquiteto no time time-exemplo, no tenant empresa-exemplo.\n` +
    'Para enviar memórias com o perfil novo, a pessoa precisa rodar `ork memory time conferir` na máquina dela.');
  assert.equal(comLocale('en', texto), `Profile changed: ${AUTOR} is now architect in team time-exemplo, in tenant empresa-exemplo.\n` +
    'To send memories with the new profile, the person needs to run `ork memory time conferir` on their machine.');

  // Os cinco perfis podem ser dados, e a Liderança pode trocar o próprio.
  for (const perfil of PERFIS_DO_TIME) {
    assert.deepEqual([trocar(casa, { personId: AUTOR, perfil }, ['trocar']).motivo, perfilDe(casa, AUTOR)], [null, perfil]);
  }
  const eu = personIdDaInscricao(destino.inscricaoId, env);
  assert.deepEqual([trocar(casa, { personId: eu, perfil: 'reader' }, ['trocar']).motivo, perfilDe(casa, eu)], [null, 'reader']);
  assert.equal(trocar(casa, { personId: eu, perfil: 'leadership' }, ['trocar']).motivo, 'memory.access.profile-forbidden');
  assert.deepEqual(foto(time), antes);
}));

test('RM121F5-PERFIL outros: os outros quatro perfis não trocam, e pessoa sem vínculo continua sem vínculo', () => comCasaDaMarcacao((casa) => {
  const { orkmind } = casa, semVinculo = 'github:github.com/99';
  for (const perfil of PERFIS_DO_TIME.filter((p) => p !== 'leadership')) {
    instanciaComAutor(casa, perfil);
    const estado = orkmind.estado(), r = trocar(casa, PARA_ARQUITETO, ['trocar']);
    assert.deepEqual([r.motivo, r.operacoes], ['memory.access.profile-forbidden', ['profile.change']], perfil);
    assert.deepEqual(orkmind.estado(), estado, perfil);
  }

  instanciaComAutor(casa, 'leadership');
  const { members } = orkmind.estado(), [daCasa, doAutor] = members;
  // Sem vínculo nenhum, com o vínculo encerrado e com vínculo só em outro time.
  for (const vinculos of [members, [...members, { ...doAutor, person_id: semVinculo, active: false }], [...members, { ...doAutor, person_id: semVinculo, team_id: 'outro-time' }]]) {
    mudarEstado(casa, { members: vinculos });
    const estado = orkmind.estado(), r = trocar(casa, { personId: semVinculo, perfil: 'architect' }, ['trocar']);
    assert.deepEqual([r.motivo, r.operacoes], ['memory.member.unknown', ['profile.change']]);
    assert.deepEqual(orkmind.estado(), estado);
  }
  // Com vínculo ativo neste time, a mesma troca é aceita.
  mudarEstado(casa, { members: [daCasa, doAutor, { ...doAutor, person_id: semVinculo }] });
  assert.deepEqual([trocar(casa, { personId: semVinculo, perfil: 'architect' }, ['trocar']).motivo, perfilDe(casa, semVinculo)], [null, 'architect']);
}));

test('RM121F5-PERFIL incerta: sem o aceite, o ork diz que não sabe se o perfil mudou, não repete sozinho, e rodar de novo resolve', () => comCasaDaMarcacao((casa) => {
  const { orkmind } = casa, OPERACAO = 'profile.change';
  instanciaComAutor(casa, 'leadership');
  const inicial = orkmind.estado();
  const reagirA = (reacao: Reacao): void => orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { [OPERACAO]: reacao } });
  for (const [reacao, gravada] of PERDAS) {
    const caso = JSON.stringify(reacao);
    reagirA(reacao);
    const r = comPrazoCurto(casa, OPERACAO, reacao, (opcoes) => { orkmind.gravarEstado(inicial); return trocar(casa, PARA_ARQUITETO, ['trocar', 'trocar'], opcoes); });
    assert.deepEqual([r.motivo, r.operacoes, r.perguntas.length], ['memory.decision.profile-uncertain', [OPERACAO], 1], caso);
    assert.equal(perfilDe(casa, AUTOR), gravada ? 'architect' : 'builder', caso);

    reagirA({ faz: 'atende' });
    const deNovo = trocar(casa, PARA_ARQUITETO, ['trocar']);
    assert.deepEqual([deNovo.motivo, deNovo.operacoes, perfilDe(casa, AUTOR)], [null, [OPERACAO], 'architect'], caso);
  }
  assert.deepEqual(textosDoEnvio('pt-BR').motivos['memory.decision.profile-uncertain'],
    { mensagem: 'a resposta da troca se perdeu, e não se sabe se o perfil mudou', acao: 'rode o mesmo comando de novo; repetir é seguro' });
  assert.deepEqual(textosDoEnvio('en').motivos['memory.decision.profile-uncertain'],
    { mensagem: 'the answer to the change was lost, and it is not known whether the profile changed', acao: 'run the same command again; repeating it is safe' });

  // A instância ainda sem as operações da revisão não perdeu a resposta: repetir não resolve, e o motivo pede o operador.
  orkmind.gravarEstado(inicial);
  reagirA({ faz: 'recusa', motivo: 'memory.instance.undeclared' });
  const semDeclare = trocar(casa, PARA_ARQUITETO, ['trocar', 'trocar']);
  assert.deepEqual([semDeclare.motivo, semDeclare.operacoes, semDeclare.perguntas.length, perfilDe(casa, AUTOR)],
    ['memory.instance.undeclared', [OPERACAO], 1, 'builder']);
  for (const [locale, pede] of [['pt-BR', /peça ao operador do time que rode `declare`/], ['en', /ask the team operator to run `declare`/]] as const) {
    const r = noCli(casa, 'perfil', [], { pessoa: AUTOR, perfil: 'arquiteto' }, { locale, respostas: ['trocar'] });
    assert.deepEqual([r.codigo, r.stdout, r.stderr.split(':')[0]], [1, '', 'memory.instance.undeclared'], locale);
    assert.match(r.stderr, pede, locale);
  }
  reagirA({ faz: 'atende' });

  // Um processo que nem abriu prova que nada mudou: o motivo é o dele.
  orkmind.gravarEstado(inicial);
  const semProcesso = trocar(casa, PARA_ARQUITETO, ['trocar'], { enviar: () => ({ tipo: 'falha', motivo: 'memory.transport.unavailable' }) });
  assert.deepEqual([semProcesso.motivo, perfilDe(casa, AUTOR)], ['memory.transport.unavailable', 'builder']);
}));

/* ------------------------------------------------------------- comandos */

type OpcoesDoComando = Record<string, string | boolean>;
interface NoComando extends DependenciasCliDoTime { respostas?: (string | null)[]; locale?: Locale; env?: NodeJS.ProcessEnv }
/** Uma ação de `ork memory time`, com os argumentos já separados e as linhas digitadas. Guarda o que o terminal mostrou. */
function noCli({ env, relogio }: CasaDaMarcacao, acao: string, posicionais: string[] = [], opcoes: OpcoesDoComando = {},
  { respostas = [], locale = 'pt-BR', env: outro = env, ...dependencias }: NoComando = {}): SaidaCliDoTime & { perguntas: string[] } {
  const terminal = terminalCom(respostas);
  return { ...executarCliDoTime(acao, posicionais, opcoes, locale, outro, { relogio, terminal, ...dependencias }), perguntas: terminal.perguntas };
}

test('RM121F5-REVISAO semdisco: depois de listar, ler, aprovar e recusar, nada do pedido está na pasta do usuário nem na do projeto', () => comCasaDaMarcacao((casa) => {
  const { env, pasta, destino, orkmind } = casa, usuario = env.ORK_USUARIO_DIR!, projeto = path.join(pasta, 'projeto'), instancia = path.join(pasta, 'instancia');
  const TITULO = 'Titulo-que-fica-na-instancia', CONTEUDO = 'Conteudo-que-fica-na-instancia', MOTIVO = 'Motivo-que-fica-na-instancia';
  const autor = instanciaComAutor(casa), eu = personIdDaInscricao(destino.inscricaoId, env);
  const [um, dois] = [1, 2].map(() => envioDe(casa, autor, { title: TITULO, content: CONTEUDO }));
  const meu = envioDe(casa, lerChaveDaMaquina(env), { title: TITULO, content: CONTEUDO }, eu);
  mudarEstado(casa, { requests: [um, dois, meu].map((p) => guardado(p)) });
  fs.mkdirSync(path.join(projeto, '.orkastery'), { recursive: true });
  fs.writeFileSync(path.join(projeto, 'orkastery.yaml'), 'project:\n  name: projeto-exemplo\n');

  /** Os textos que aparecem no nome ou no conteúdo de algum arquivo da pasta. */
  const achados = (p: string): string[] => {
    const tudo = Object.entries(foto(p)).map(([nome, valor]) => `${nome}\n${Buffer.from(valor.slice(valor.indexOf(' ') + 1), 'base64').toString('utf8')}`).join('\n');
    return [TITULO, CONTEUDO, MOTIVO].filter((texto) => tudo.includes(texto));
  };
  const antes = [foto(usuario), foto(projeto)], anterior = process.cwd();
  process.chdir(projeto);
  try {
    const [doUm, doDois, doMeu] = [um, dois, meu].map((p) => hashDoPedido(p));
    for (const json of [false, true]) {
      const opcoes: OpcoesDoComando = json ? { json } : {};
      assert.ok(noCli(casa, 'revisar', [], opcoes).stdout.includes(TITULO));
      const lido = noCli(casa, 'revisar', [doUm], opcoes, { respostas: [null] });
      assert.ok(lido.codigo === 1 && lido.perguntas[0].includes(TITULO) && lido.perguntas[0].includes(CONTEUDO));
    }
    assert.equal(noCli(casa, 'revisar', [doUm], {}, { respostas: ['aprovar'] }).codigo, 0);
    for (const hash of [doDois, doMeu]) assert.equal(noCli(casa, 'revisar', [hash], {}, { respostas: ['recusar', MOTIVO] }).codigo, 0);
    // O pedido decidido e a lista de quem enviou mostram também o motivo.
    assert.ok(noCli(casa, 'revisar', [doDois]).stderr.includes(MOTIVO));
    assert.ok(noCli(casa, 'pedidos').stdout.includes(MOTIVO));
  } finally { process.chdir(anterior); }
  assert.deepEqual(orkmind.estado().decisions.map((d) => d.reason), [null, MOTIVO, MOTIVO]);
  assert.deepEqual([achados(usuario), achados(projeto)], [[], []]);
  assert.deepEqual([foto(usuario), foto(projeto)], antes);
  // A mesma busca acha os três onde eles estão.
  assert.deepEqual(achados(instancia), [TITULO, CONTEUDO, MOTIVO]);
}));

test('RM121F5-REVISAO semmcp: nenhuma ferramenta do servidor cita as operações da revisão, e nenhum módulo do MCP alcança quem decide', async () => {
  const projeto = projetoTemporario('rm121f5-mcp');
  const servidor = criarServidorMcp({ projeto: projeto.dir, host: 'claude-code' }), cliente = new Client({ name: 'rm121f5', version: '1' });
  try {
    const [doCliente, doServidor] = InMemoryTransport.createLinkedPair();
    await servidor.connect(doServidor);
    await cliente.connect(doCliente);
    const { tools } = await cliente.listTools();
    // A lista é a do dono, com as três da memória do time.
    assert.deepEqual(tools.map((t) => t.name).filter((nome) => nome.startsWith('ork_team_')).sort(),
      ['ork_team_memory_confirm', 'ork_team_memory_draft', 'ork_team_memory_list']);
    const citadas = /review[._](?:list|read|approve|refuse)|memory[._]write|profile[._]change|memory time (?:revisar|pedidos|perfil)/i;
    for (const t of tools) assert.doesNotMatch(JSON.stringify(t), citadas, t.name);
  } finally { await cliente.close(); await servidor.close(); projeto.limpar(); }

  const fontes = path.resolve(__dirname, '../../../core/src'), nomes = fs.readdirSync(fontes);
  const importa = (nome: string): boolean => /['"]\.\/team-(?:review|cli)(?:\.js)?['"]/.test(fs.readFileSync(path.join(fontes, nome), 'utf8'));
  const doMcp = nomes.filter((nome) => /^mcp-.*\.ts$/.test(nome));
  assert.ok(doMcp.includes('mcp-server.ts') && doMcp.includes('mcp-team-memory.ts'));
  assert.deepEqual(doMcp.filter(importa), []);
  // A mesma busca acha quem importa.
  assert.ok(['team-cli.ts', 'index.ts'].every(importa));
});

test('RM121F5-CLI uso: argumento errado em revisar, pedidos e perfil sai 2, sem pergunta e sem chamada à instância', () => comCasaDaMarcacao((casa) => {
  const { env, pasta, orkmind } = casa, c = comPedido(casa), { hash } = c, pessoa = AUTOR, perfil = 'arquiteto';
  const errados: [string, string[], OpcoesDoComando][] = [
    ...[hash.slice(1), `${hash}0`, hash.toUpperCase(), `${hash.slice(1)}g`, ` ${hash}`, '', c.pedido.request_id].map((h): [string, string[], OpcoesDoComando] => ['revisar', [h], {}]),
    ['revisar', [hash, hash], {}], ['revisar', [], { time: true }], ['revisar', [hash], { tenant: ' ' }], ['revisar', [hash], { todos: true }],
    // Nenhuma opção decide, com ou sem valor. A última é `--json <request_hash>`, que o leitor de argumentos junta.
    ...['aprovar', 'recusar', 'motivo', 'confirmar'].flatMap((nome) => [true, 'Repetida.'].map((v): [string, string[], OpcoesDoComando] => ['revisar', [hash], { [nome]: v }])),
    ['revisar', [], { json: hash }],
    ['pedidos', ['sobra'], {}], ['pedidos', [], { tenant: true }], ['pedidos', [], { estado: 'pending' }],
    ['perfil', [], {}], ['perfil', [], { pessoa }], ['perfil', [], { perfil }], ['perfil', [], { pessoa: true, perfil }], ['perfil', [], { pessoa, perfil: true }],
    ['perfil', [pessoa], { perfil }], ['perfil', [], { pessoa, perfil, trocar: true }], ['perfil', [], { pessoa, perfil, confirmar: true }],
    ...['43', 'pessoa-exemplo', 'github.com/43', 'github:github.com', 'github:github.com/0', 'github:GitHub.com/43', 'github:github.com/43/1', 'gitea:exemplo.invalid/43',
      `github:github.com/${'9'.repeat(16)}`, `github:${'a'.repeat(160)}/43`].map((p): [string, string[], OpcoesDoComando] => ['perfil', [], { pessoa: p, perfil }]),
    ...['chefe', 'admin', 'toString', 'arquiteto, lideranca'].map((p): [string, string[], OpcoesDoComando] => ['perfil', [], { pessoa, perfil: p }]),
  ];
  const estado = orkmind.estado();
  for (const [acao, posicionais, opcoes] of errados) for (const locale of LINGUAS) {
    const nome = JSON.stringify([locale, acao, posicionais, opcoes]), r = noCli(casa, acao, posicionais, opcoes, { locale, respostas: ['aprovar', 'trocar'] });
    assert.deepEqual([r.codigo, r.perguntas], [2, []], nome);
    if (opcoes.json !== undefined) { assert.equal(JSON.parse(r.stdout).motivo, 'memory.usage.invalid', nome); continue; }
    assert.equal(r.stdout, '', nome);
    assert.match(r.stderr, /^memory\.usage\.invalid: /, nome);
    const usos = r.stderr.split('\n').filter((l) => /^(?:uso|usage): /.test(l));
    assert.ok(usos.length === 1 && usos[0].includes(`: ork memory time ${acao} `), nome);
    assert.doesNotMatch(usos[0], /--(?:aprovar|recusar|motivo|trocar|confirmar)/, nome);
  }

  // O comando de verdade, com os argumentos que a entrada do CLI separa e sem terminal.
  const deVerdade = (...args: string[]) => {
    const r = spawnSync(process.execPath, [require.resolve('../src/index'), 'memory', 'time', ...args], { env, cwd: pasta, encoding: 'utf8', input: 'aprovar\n' });
    return [r.status, r.stdout, r.stderr.split(':')[0]];
  };
  assert.deepEqual(deVerdade('revisar', hash, '--aprovar'), [2, '', 'memory.usage.invalid']);
  assert.deepEqual(deVerdade('revisar', hash), [1, '', 'memory.decision.terminal-required']);
  assert.deepEqual([orkmind.chamadas().length, orkmind.estado()], [0, estado]);

  // Os pares certos. O perfil vale com o nome em português, com ou sem acento, ou com o valor do contrato.
  assert.equal(noCli(casa, 'revisar', [hash], {}, { respostas: ['aprovar'] }).codigo, 0);
  assert.equal(noCli(casa, 'pedidos', [], { tenant: 'empresa-exemplo', time: 'time-exemplo' }).codigo, 0);
  instanciaComAutor(casa, 'leadership');
  const NOMES: Record<PerfilDoTime, string[]> = {
    reader: ['leitor', 'reader'], builder: ['builder', 'Builder'], maintainer: ['mantenedor', 'maintainer'], architect: ['arquiteto', 'architect'],
    leadership: ['liderança', 'lideranca', 'LIDERANÇA', 'leadership'],
  };
  for (const [esperado, nomes] of Object.entries(NOMES)) for (const nome of nomes) {
    const r = noCli(casa, 'perfil', [], { pessoa, perfil: nome }, { respostas: ['trocar'] });
    assert.deepEqual([r.codigo, perfilDe(casa, pessoa)], [0, esperado], nome);
  }
}));

test('RM121F5-CLI json: o resultado e a recusa de cada ação são iguais em português e em inglês, e o texto separa o resultado do pedido lido', () => comCasaDaMarcacao((casa) => {
  const { env, orkmind, destino, relogio, pasta } = casa, eu = personIdDaInscricao(destino.inscricaoId, env), autor = instanciaComAutor(casa);
  const doTime = { tenantId: destino.tenantId, timeId: destino.timeId }, decided_at = '2026-12-28T11:45:00Z';
  const aguarda = envioDe(casa, autor, { title: `a${char(0x202e)}b`, content: 'Conteúdo só do terminal' }), obrigatoria = envioDe(casa, autor, { importance: 'mandatory' });
  const [vale, recusado] = [envioDe(casa, lerChaveDaMaquina(env), {}, eu), envioDe(casa, lerChaveDaMaquina(env), { importance: 'low' }, eu)];
  const [doAguarda, daObrigatoria, doVale, doRecusado] = [aguarda, obrigatoria, vale, recusado].map((p) => hashDoPedido(p));
  mudarEstado(casa, {
    requests: [guardado(aguarda), guardado(obrigatoria, '2026-12-28T11:01:00Z'), guardado(vale, '2026-12-28T11:02:00Z'), guardado(recusado, '2026-12-28T11:03:00Z')],
    decisions: [{ request_hash: doVale, person_id: AUTOR, decided_at, reason: null, evidence: null }, { request_hash: doRecusado, person_id: AUTOR, decided_at, reason: 'Repetida.', evidence: null }],
  });
  const inicial = orkmind.estado(), forja = criarForjaDeTeste(pasta, 'github', env).opcoes, HORA = 'a hora que a instância gravou';
  const nasDuas = (acao: string, posicionais: string[] = [], opcoes: OpcoesDoComando = {}, mais: NoComando = {}): Valor => {
    const [pt, en] = LINGUAS.map((locale) => {
      orkmind.gravarEstado(inicial);
      const { perguntas, ...r } = noCli(casa, acao, posicionais, { ...opcoes, json: true }, { forja, locale, ...mais });
      // A instância data a decisão com o relógio do processo dela, e as duas rodadas podem cair em segundos diferentes.
      const novas = orkmind.estado().decisions.slice(inicial.decisions.length);
      return { ...r, stdout: novas.reduce((texto, d) => texto.split(d.decided_at).join(HORA), r.stdout) };
    });
    assert.deepEqual(en, pt, acao);
    assert.equal(pt.stderr, '');
    // O conteúdo só aparece no terminal, e o que não se vê sai como código.
    assert.ok(!pt.stdout.includes('Conteúdo só') && !pt.stdout.includes(char(0x202e)));
    const { contrato, operacao, ok, ...dados } = JSON.parse(pt.stdout) as Valor;
    assert.deepEqual([contrato, operacao, ok], ['ork.time-cli/v1', acao, pt.codigo === 0]);
    return { codigo: pt.codigo, ...dados };
  };
  const item = ({ payload: p, person_id }: PedidoComMemoria, requestHash: string, recebidoEm: string, estado = 'pending', decisao: Valor | null = null) =>
    ({ requestHash, recebidoEm, estado, personId: person_id, titulo: p.title, importancia: p.importance, contexto: p.context, tags: p.layer_tags, decisao });
  const decisaoDe = (personId: string, decididoEm: string, motivo: string | null) => ({ personId, decididoEm, motivo, evidencia: null });

  // revisar, sem hash e com hash.
  assert.deepEqual(nasDuas('revisar'), { codigo: 0, ...doTime, total: 2,
    itens: [item(aguarda, doAguarda, '2026-12-28T11:00:05Z'), item(obrigatoria, daObrigatoria, '2026-12-28T11:01:00Z')] });
  assert.deepEqual(nasDuas('revisar', [], {}, { env: { ...env, ORK_DISPATCH_ID: 'despacho-exemplo' } }), { codigo: 1, motivo: 'memory.decision.dispatched-session' });
  const revisar = (hash: string, ...respostas: string[]): Valor => nasDuas('revisar', [hash], {}, { respostas });
  // Cada língua digita as próprias linhas, porque `noCli` copia a lista.
  assert.deepEqual(revisar(doAguarda, 'aprovar'), { codigo: 0, requestHash: doAguarda, situacao: 'decidido', estado: 'approved' });
  assert.deepEqual(revisar(doAguarda, 'recusar', 'Repetida.'), { codigo: 0, requestHash: doAguarda, situacao: 'decidido', estado: 'refused' });
  assert.deepEqual(revisar(doRecusado), { codigo: 0, requestHash: doRecusado, situacao: 'ja-decidido', estado: 'refused', decisao: decisaoDe(AUTOR, decided_at, 'Repetida.') });
  assert.deepEqual(revisar(doAguarda, 'sim'), { codigo: 1, motivo: 'memory.decision.unconfirmed' });
  assert.deepEqual(revisar(daObrigatoria, 'aprovar'), { codigo: 1, motivo: 'memory.decision.merge-missing' });
  orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'review.approve': { faz: 'guarda-e-cai' } } });
  assert.deepEqual(revisar(doAguarda, 'aprovar'),
    { codigo: 0, requestHash: doAguarda, situacao: 'resposta-perdida', estado: 'approved', decisao: decisaoDe(eu, HORA, null) });
  // Sem decisão gravada, nada foi feito: sai 1, e `nasDuas` confere que `ok` é falso.
  for (const [operacao, ...respostas] of [['review.approve', 'aprovar'], ['review.refuse', 'recusar', 'Repetida.']]) {
    orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { [operacao]: { faz: 'responde', texto: 'nada\n', codigo: 0 } } });
    assert.deepEqual(revisar(doAguarda, ...respostas),
      { codigo: 1, requestHash: doAguarda, situacao: 'resposta-perdida', estado: 'pending', decisao: null }, operacao);
  }
  orkmind.reagir({ padrao: { faz: 'atende' } });

  // pedidos e perfil.
  assert.deepEqual(nasDuas('pedidos'), { codigo: 0, ...doTime, total: 2, itens: [
    item(recusado, doRecusado, '2026-12-28T11:03:00Z', 'refused', decisaoDe(AUTOR, decided_at, 'Repetida.')),
    item(vale, doVale, '2026-12-28T11:02:00Z', 'approved', decisaoDe(AUTOR, decided_at, null)),
  ] });
  assert.deepEqual(nasDuas('pedidos', [], { time: 'outro-time' }), { codigo: 1, motivo: 'memory.destination.missing' });
  const paraArquiteto = { pessoa: AUTOR, perfil: 'arquiteto' };
  assert.deepEqual(nasDuas('perfil', [], paraArquiteto, { respostas: ['trocar'] }), { codigo: 1, motivo: 'memory.access.profile-forbidden' });
  inicial.members = inicial.members.map((m) => (m.person_id === eu ? { ...m, profile: 'leadership' } : m));
  assert.deepEqual(nasDuas('perfil', [], paraArquiteto, { respostas: ['trocar'] }), { codigo: 0, ...doTime, personId: AUTOR, perfil: 'architect' });

  // Em texto, a saída padrão tem só o resultado, na língua pedida, e o pedido lido fica na de erro.
  const agora = relogio();
  for (const locale of LINGUAS) comLocale(locale, () => {
    orkmind.gravarEstado(inicial);
    const rodar = (acao: string, posicionais: string[] = [], opcoes: OpcoesDoComando = {}, respostas: string[] = []) => noCli(casa, acao, posicionais, opcoes, { locale, forja, respostas });
    const feito = (stdout: string, stderr = '') => ({ codigo: 0, stdout: `${stdout}\n`, stderr: stderr && `${stderr}\n`, perguntas: [] });
    const opcoes = { env, relogio };
    assert.deepEqual(rodar('revisar'), feito(textoDosQueAguardam(lerPedidosQueAguardam(destino, opcoes), destino, agora)));
    assert.deepEqual(rodar('pedidos'), feito(textoDosMeusPedidos(lerMeusPedidos(destino, opcoes), destino, agora)));
    const { perguntas: daDecisao, ...aprovado } = rodar('revisar', [doAguarda], {}, ['aprovar']);
    assert.ok(daDecisao.length === 1 && daDecisao[0].includes('Conteúdo só do terminal'));
    assert.deepEqual(aprovado, { codigo: 0, stderr: '', stdout: locale === 'en' ? 'Memory approved. It is now valid for the team.\n' : 'Memória aprovada. Ela já vale para o time.\n' });
    assert.deepEqual(rodar('revisar', [doAguarda]), feito(locale === 'en' ? 'This request was already decided, and the decision is final.'
      : 'Este pedido já foi decidido, e a decisão é final.', textoDoPedido(lerPedidoDaRevisao(destino, doAguarda, opcoes), { agora })));
    const { perguntas: daTroca, ...trocado } = rodar('perfil', [], paraArquiteto, ['trocar']);
    assert.equal(daTroca.length, 1);
    assert.deepEqual(trocado, { codigo: 0, stderr: '', stdout: `${textoDoPerfilTrocado(PARA_ARQUITETO, destino)}\n` });
    const naoTrocado = rodar('perfil', [], paraArquiteto, ['aprovar']);
    assert.deepEqual([naoTrocado.codigo, naoTrocado.stdout, naoTrocado.stderr.split(':')[0]], [1, '', 'memory.decision.unconfirmed']);
  });
}));
