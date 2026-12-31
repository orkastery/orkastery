/**
 * RM-121 F5: a revisão das memórias que aguardam, por quem tem o perfil. Quem responde é a instância de
 * `apoio-instancia-do-time.ts`, e o pedido lido foi assinado por outra pessoa, em outra máquina. Nenhum caso fala com
 * forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { lerListaLocal } from '../src/dado-privado';
import { formatarDataHoraRotulada } from '../src/horario';
import { Locale, comLocale } from '../src/locale';
import { personIdDaInscricao } from '../src/team-destination';
import { chavePublicaDaMaquina, hashDoPedido, machineIdDaChavePublica, montarPedido, textoAssinado } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { textoDaPrevia } from '../src/team-preview';
import { lerPedidoDaRevisao, lerPedidosQueAguardam, textoDoPedido, textoDosQueAguardam } from '../src/team-review';
import type { PedidoComMemoria } from '../src/team-review-contract';
import type { EstadoDaInstancia, PedidoGuardado } from './apoio-instancia-do-time';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, recusa } from './apoio-marcacao-ao-time';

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

/** Um envio do autor, assinado na máquina dele. */
function envioDe({ destino }: CasaDaMarcacao, maquina: Maquina, mudancas: Valor = {}): PedidoComMemoria {
  const { tenantId, timeId } = destino;
  return montarPedido({
    requestId: randomUUID(), tenantId, teamId: timeId, personId: AUTOR, maquina, hora: new Date('2026-12-28T11:00:00Z'),
    operacao: 'memory.submit', catalogo: CATALOGO, registro: {
      schema: 'orkmind.team-memory-record/v1', tenant_id: tenantId, id: randomUUID(), title: 'Usar a fila em disco',
      content: 'A fila guarda o pedido.\nO envio vem depois.', importance: 'important', context: { kind: 'system', id: 'sistema-exemplo' },
      layer_tags: [{ layer: 'architecture', context: { kind: 'platform', id: 'plataforma-exemplo' } }], team_id: timeId,
      author: { person_id: AUTOR, machine_id: maquina.machineId, profile: 'builder' }, ...mudancas,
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
  const cheio = [...trecho.repeat(40)];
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
