/**
 * RM-121 F6a: a operação `memory.list` no contrato de identidade e a resposta dela no transporte. Os exemplos são os da
 * página do contrato, `docs/referencia/contratos/leitura-do-time-rm121.md`, e o corpus comum é o que o OrkMind copia.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { canonical, matchesSchema } from '../src/company-brain-contract';
import {
  DadosDoPedido, chavePublicaDaMaquina, conferirFormaDoPedido, conferirPedido, hashDoPedido, machineIdDaChavePublica, montarPedido,
  textoAssinado,
} from '../src/team-identity-contract';
import { main } from '../src/index';
import { lerLedger } from '../src/ledger';
import { conferirRespostaDaLista, memoriaConfere } from '../src/team-list-contract';
import { IMPORTANCIAS, PERFIS_DO_TIME } from '../src/team-memory-contract';
import { RespostaDoOrkmind, enviarAoOrkmind } from '../src/team-transport';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { ajustarManifesto } from './apoio';
import { EstadoDaInstancia, responderPelaInstancia } from './apoio-instancia-do-time';
import { CasaDaLeitura, ITEM, comCasaDaLeitura } from './apoio-leitura-do-time';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { comCredencialSimulada } from './hitl-simulado';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const pagina = ler('docs/referencia/contratos/leitura-do-time-rm121.md');
const [exemplo, resposta] = [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Valor);
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;

interface CasoDoCorpus { name: string; request: Valor; response: Valor; changes: null }
/** Todo caso parte de `instance`, com o relógio em `now`. A leitura não grava nada, então `changes` é sempre `null`. */
const corpus = JSON.parse(ler('core/test/fixtures/team-list-v1.json')) as {
  schema: string; examples: Record<string, Valor>; now: string; instance: EstadoDaInstancia; cases: CasoDoCorpus[];
  keys: { name: string; person_id: string; seed: string; public_key: string; machine_id: string }[];
};

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const foraDaForma = recusa('memory.identity.request-invalid');

/** O par "TEST SHA(abc)" da RFC 8032, pela semente escrita na página. */
const semente = /cuja semente é\s+`([0-9a-f]{64})`/.exec(pagina)![1];
const chaveDaSemente = (hex: string) =>
  createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${hex}`, 'hex'), format: 'der', type: 'pkcs8' });
const chave = chaveDaSemente(semente);
const publicKey = chavePublicaDaMaquina(chave);
const quemLe = {
  requestId: exemplo.request_id, tenantId: exemplo.tenant_id, teamId: exemplo.team_id, personId: exemplo.person_id,
  hora: new Date(exemplo.created_at), maquina: { machineId: machineIdDaChavePublica(publicKey), chave },
};
const montar = (payload: unknown) => montarPedido({ ...quemLe, operacao: 'memory.list', payload } as DadosDoPedido);

/** O pedido do exemplo com outro `payload`, assinado sem passar pelo produto, para que a recusa venha de quem confere. */
const assinado = (payload: unknown): Valor => {
  const { signature: _, ...resto } = { ...exemplo, payload } as Valor;
  return { ...resto, signature: sign(null, Buffer.from(textoAssinado(resto), 'utf8'), chave).toString('base64') };
};

test('RM121F6A-CONTRATO pedido: o exemplo da página sai com os mesmos bytes, e payload fora da forma é recusado antes de assinar', (t) => {
  const feito = montar({ importance: ['mandatory'] });
  assert.equal(canonical(feito), canonical(exemplo));
  assert.equal(feito.signature, exemplo.signature);
  assert.deepEqual(conferirPedido(exemplo, publicKey), exemplo);
  assert.ok(pagina.includes(`\`${publicKey}\``));
  assert.ok(pagina.includes(`\`\`\`text\n${textoAssinado(feito)}\n\`\`\``));
  assert.ok(pagina.includes(`| Pedido \`memory.list\` | \`${hashDoPedido(feito)}\` |`));
  assert.equal(hashDoPedido(feito), resposta.request_hash);
  const formas = schema.anyOf.filter((regra: Valor) => matchesSchema(schema, feito, regra)).map((r: Valor) => r.$ref.slice(8));
  assert.deepEqual(formas, ['MemoryList']);

  // Trocar a importância por outra lista válida, sem assinar de novo, não passa.
  assert.throws(() => conferirPedido({ ...exemplo, payload: { importance: ['low'] } }, publicKey), recusa('memory.identity.signature-invalid'));

  // Cada payload errado fica ao lado do válido mais próximo. O contador mostra que a recusa vem antes da assinatura.
  const quatro = [...IMPORTANCIAS];
  const CASOS: [string, unknown, Valor][] = [
    ['importance ausente', {}, { importance: ['mandatory'] }],
    ['importance nula', { importance: null }, { importance: ['mandatory'] }],
    ['importance em texto', { importance: 'mandatory' }, { importance: ['mandatory'] }],
    ['lista vazia', { importance: [] }, { importance: ['low'] }],
    ['valor repetido', { importance: ['mandatory', 'mandatory'] }, { importance: ['mandatory', 'important'] }],
    ['valor repetido longe do primeiro', { importance: ['low', 'medium', 'important', 'low'] }, { importance: quatro }],
    ['valor desconhecido', { importance: ['mandatory', 'high'] }, { importance: ['mandatory', 'medium'] }],
    ['valor em maiúsculas', { importance: ['Mandatory'] }, { importance: ['mandatory'] }],
    ['cinco valores', { importance: [...quatro, 'mandatory'] }, { importance: [...quatro].reverse() }],
    ['campo a mais', { importance: ['mandatory'], extra: 'x' }, { importance: ['mandatory'] }],
    ['payload nulo', null, { importance: ['mandatory'] }],
    ['payload em lista', ['mandatory'], { importance: ['mandatory'] }],
  ];
  const assinaturas = t.mock.method(require('node:crypto') as typeof import('node:crypto'), 'sign');
  for (const [nome, errado, valido] of CASOS) {
    assinaturas.mock.resetCalls();
    assert.throws(() => montar(errado), foraDaForma, nome);
    assert.equal(assinaturas.mock.callCount(), 0, `${nome}: assinou`);
    const pedido = montar(valido);
    assert.equal(assinaturas.mock.callCount(), 1, `${nome}: o válido não assinou`);
    assert.deepEqual(pedido.payload, valido, nome);
    assert.deepEqual(conferirPedido(JSON.parse(JSON.stringify(pedido)), publicKey), pedido, nome);
    assert.throws(() => conferirPedido(assinado(errado), publicKey), foraDaForma, `${nome}, assinado`);
    assert.deepEqual(conferirPedido(assinado(valido), publicKey), pedido, `${nome}: o válido, assinado`);
  }

  // A operação não aceita o payload de outra, e outra não aceita o dela.
  assert.throws(() => conferirFormaDoPedido({ ...exemplo, payload: { scope: 'team' } }), foraDaForma);
  assert.throws(() => conferirFormaDoPedido({ ...exemplo, operation: 'catalog.read' }), foraDaForma);
  assert.deepEqual(conferirFormaDoPedido({ ...exemplo, operation: 'catalog.read', payload: null }).payload, null);
});

/** Envia o pedido do exemplo pelo transporte do produto. Em `enviar`, `texto` é a saída do `orkmind` de teste. */
function comTransporte(executar: (t: {
  senha: string; orkmind: OrkmindDeTeste; enviar(texto: string): RespostaDoOrkmind; enviarExemplo(): RespostaDoOrkmind;
}) => void): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f6a-')));
  try {
    const senha = `s-${randomUUID()}`, segredo = path.join(pasta, '.orkastery', 'segredos', 'time-exemplo');
    fs.mkdirSync(path.dirname(segredo), { recursive: true, mode: 0o700 });
    fs.writeFileSync(segredo, `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time\n`, { mode: 0o600 });
    const orkmind = criarOrkmindDeTeste(pasta);
    const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
    const enviarExemplo = () => enviarAoOrkmind(Buffer.from(canonical(exemplo)), destino, { env: { HOME: pasta, PATH: process.env.PATH } });
    executar({ senha, orkmind, enviarExemplo, enviar: (texto) => {
      orkmind.reagir({ padrao: { faz: 'responde', texto, codigo: 0 } });
      return enviarExemplo();
    } });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

test('RM121F6A-CONTRATO resposta: a lista sai do transporte só na forma da página, com até 50 memórias e 1.048.576 bytes, e nada da recusada aparece', () => comTransporte(({ senha, enviar }) => {
  const invalida = { tipo: 'falha', motivo: 'memory.transport.invalid' };
  const linha = (v: Valor): string => `${JSON.stringify(v)}\n`;
  const sem = (v: Valor, campo: string): Valor => Object.fromEntries(Object.entries(v).filter(([nome]) => nome !== campo));
  const comLista = (total: number, items: Valor[]): Valor => ({ ...resposta, total, items });
  const aceita = (total: number, items: Valor[]) => ({ tipo: 'ok', resultado: 'listado', perfil: null, memorias: { total, items } });
  const [memoria] = resposta.items as Valor[];
  /** Memórias na forma certa, cada uma de um pedido. A assinatura é conferida depois do transporte. */
  const memorias = Array.from({ length: 51 }, (_, i): Valor => ({
    ...memoria, request: { ...memoria.request, request_id: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}` },
  }));

  assert.deepEqual(enviar(linha(resposta)), aceita(1, [memoria]));
  for (const [total, quantas] of [[0, 0], [3, 0], [2, 1], [50, 50], [51, 50], [900, 50]]) {
    const items = memorias.slice(0, quantas);
    assert.deepEqual(enviar(linha(comLista(total, items))), aceita(total, items), `${quantas} de ${total}`);
  }
  // Os três estados da F5 são da forma. Quem deixa fora a memória que não foi aprovada é a conferência de cada uma.
  const recusado = { ...memoria.decision, reason: 'Já existe uma memória com este texto.', evidence: null };
  for (const estado of [{ status: 'pending', decision: null }, { status: 'refused', decision: recusado }]) {
    const items = [{ ...memoria, ...estado }];
    assert.deepEqual(enviar(linha(comLista(1, items))), aceita(1, items), estado.status);
  }

  // Cada campo da resposta e do item: um a menos e um fora da forma. O aceite acima é o par que passa.
  const ERRADOS: Record<string, unknown[]> = {
    schema: ['orkmind.team-memory-operation/v2'], state: ['empty'], result: ['lido', 'igual', null],
    request_id: ['x', 7, null], request_hash: [resposta.request_hash.slice(1), resposta.request_hash.toUpperCase(), null],
    total: ['1', 1.5, -1, null], items: [null, {}, 'x', [null], [[]]],
  };
  assert.deepEqual(Object.keys(ERRADOS), Object.keys(resposta));
  const DO_ITEM: Record<string, unknown[]> = {
    received_at: ['2026-02-30T09:00:05Z', '2026-12-30T09:00:05.000Z', null], status: ['waiting', 'pending', null],
    decision: [null, recusado, { ...memoria.decision, extra: 'x' }, sem(memoria.decision, 'decided_at')],
    request: [null, exemplo, sem(memoria.request, 'signature'), { ...memoria.request, extra: 'x' },
      { ...memoria.request, payload: sem(memoria.request.payload, 'content') },
      { ...memoria.request, payload: { ...memoria.request.payload, extra: 'x' } }],
    public_key: [memoria.public_key.slice(4), null],
  };
  assert.deepEqual(Object.keys(DO_ITEM), Object.keys(memoria));
  const casos: [string, Valor][] = [
    ['campo a mais na resposta', { ...resposta, extra: 'x' }], ['perfil a mais', { ...resposta, profile: 'reader' }],
    ...Object.keys(resposta).map((campo): [string, Valor] => [`resposta sem ${campo}`, sem(resposta, campo)]),
    ...Object.entries(ERRADOS).flatMap(([campo, valores]) =>
      valores.map((v): [string, Valor] => [`${campo}: ${JSON.stringify(v)}`, { ...resposta, [campo]: v }])),
    ...([['campo a mais no item', { ...memoria, extra: 'x' }], ['hash a mais no item', { ...memoria, request_hash: hashDoPedido(memoria.request) }],
      ...Object.keys(memoria).map((campo) => [`item sem ${campo}`, sem(memoria, campo)]),
      ...Object.entries(DO_ITEM).flatMap(([campo, valores]) => valores.map((v, i) => [`item, ${campo} ${i}`, { ...memoria, [campo]: v }])),
    ] as [string, Valor][]).map(([nome, item]): [string, Valor] => [nome, comLista(2, [memorias[0], item])]),
    ['uma memória a mais', comLista(51, memorias)], ['uma memória a mais, com total maior', comLista(900, memorias)],
    ['total menor que a lista', comLista(1, memorias.slice(0, 2))], ['total zero com uma memória', comLista(0, [memoria])],
    ['memória repetida', comLista(3, [memorias[0], memorias[1], memorias[0]])],
    // O hash do pedido não inclui a assinatura, então trocar só ela não faz outra memória.
    ['memória repetida com outra assinatura', comLista(2, [memoria,
      { ...memoria, request: { ...memoria.request, signature: exemplo.signature } }])],
  ];
  for (const [nome, valor] of casos) assert.deepEqual(enviar(linha(valor)), invalida, nome);
  // Uma resposta inteira de outro pedido continua sendo o aceite de outro pedido.
  assert.deepEqual(enviar(linha({ ...resposta, request_id: randomUUID() })), { tipo: 'falha', motivo: 'memory.transport.mismatch' });

  // O tamanho conta a linha inteira, com a quebra. O espaço no fim do JSON não muda o valor.
  const cheia = comLista(50, memorias.slice(0, 50)), texto = JSON.stringify(cheia);
  const comTamanho = (tamanho: number): string => `${texto}${' '.repeat(tamanho - Buffer.byteLength(texto) - 1)}\n`;
  assert.deepEqual(enviar(comTamanho(1_048_576)), aceita(50, cheia.items));
  assert.deepEqual(enviar(comTamanho(1_048_577)), invalida);

  // Um trecho da conexão em qualquer memória recusa a resposta inteira, sem repetir o trecho.
  const comConteudo = (content: string): Valor =>
    comLista(2, [memorias[0], { ...memoria, request: { ...memoria.request, payload: { ...memoria.request.payload, content } } }]);
  assert.deepEqual(enviar(linha(comConteudo(`erro em ${senha}`))), { tipo: 'falha', motivo: 'memory.transport.secret' });
  assert.deepEqual(enviar(linha(comConteudo('erro em nada'))), aceita(2, comConteudo('erro em nada').items));
}));

/** As linhas da tabela de casos da página, pela primeira coluna. */
const linhasDaPagina = (): string[] =>
  [.../\| Caso \|.*\n\|[ -|]*\n((?:\|.*\n)+)/.exec(pagina)![1].matchAll(/^\| (.+?) \| /gm)].map((m) => m[1]);

/** Os motivos das recusas 2 a 14 da página da identidade, menos a 7 e a 10, que dependem da conexão. */
function motivosDoCorpus(): string[] {
  const secao = /## Recusas do pedido\n([\s\S]*?)\n## /.exec(ler('docs/referencia/contratos/identidade-do-time-rm121.md'))![1];
  const recusas = [...secao.matchAll(/^\| (\d+) \| `([^`]+)`/gm)].map((m) => ({ ordem: Number(m[1]), motivo: m[2] }));
  assert.deepEqual(recusas.map((r) => r.ordem), Array.from({ length: 18 }, (_, i) => i + 1));
  return recusas.filter(({ ordem }) => ordem >= 2 && ordem <= 14 && ordem !== 7 && ordem !== 10).map((r) => r.motivo);
}

const { instance } = corpus;
const memoriasPedidas = instance.requests.filter((g) => ['memory.submit', 'memory.write'].includes(g.request.operation));
const decisaoDe = (hash: string) => instance.decisions.find((d) => d.request_hash === hash);
const valem = new Set(instance.memories.map((m) => canonical(m.record)));
/** Os pedidos de memória do time e das importâncias do caso, em qualquer estado. */
const alcance = ({ request: { team_id, payload } }: CasoDoCorpus) =>
  memoriasPedidas.filter(({ request: r }) => r.team_id === team_id && payload.importance.includes(r.payload.importance));
const registros = (c: CasoDoCorpus): Valor[] => c.response.items.map((i: Valor) => i.request.payload);
const listas = corpus.cases.filter((c) => c.response.state === 'ok'), recusados = corpus.cases.filter((c) => c.response.state === 'refused');
const soObrigatorias = listas.filter((c) => canonical(c.request.payload.importance) === '["mandatory"]');

/** O que o corpus precisa ter para cada linha da tabela de casos da página. */
const COBERTURA: Record<string, () => boolean> = {
  'As obrigatórias, pedidas por cada um dos cinco perfis': () => {
    const doTime = soObrigatorias.filter((c) => c.request.team_id === exemplo.team_id);
    const perfis = doTime.map((c) => instance.members.find((m) => m.team_id === c.request.team_id && m.person_id === c.request.person_id)!.profile);
    return PERFIS_DO_TIME.every((p) => perfis.includes(p)) && registros(doTime[0]).length > 0 &&
      new Set(doTime.map((c) => canonical([c.response.total, c.response.items]))).size === 1;
  },
  // Um que aguarda e um recusado também estão entre as memórias, gravados pelo operador. O estado deles é o que os deixa fora.
  'Time com pedido aguardando e pedido recusado': () => listas.some((c) => {
    const fora = alcance(c).filter((g) => decisaoDe(g.request_hash)?.reason !== null);
    const [aguardam, recusadas] = [fora.filter((g) => !decisaoDe(g.request_hash)), fora.filter((g) => decisaoDe(g.request_hash))];
    const gravados = [aguardam, recusadas].every((l) => l.some((g) => valem.has(canonical(g.request.payload))));
    return gravados && aguardam.some((g) => !valem.has(canonical(g.request.payload))) && c.response.total > 0 &&
      c.response.total === c.response.items.length && c.response.items.every((i: Valor) => i.status === 'approved');
  }),
  'As quatro importâncias, com gravação direta': () => listas.some((c) => {
    const items = c.response.items as Valor[], horas = items.map((i) => i.decision.decided_at), chegada = items.map((i) => i.received_at);
    return new Set(registros(c).map((r) => r.importance)).size === IMPORTANCIAS.length &&
      canonical(horas) === canonical([...horas].sort().reverse()) && canonical(chegada) !== canonical([...chegada].sort().reverse()) &&
      items.some((i) => i.request.operation === 'memory.write' && i.decision.person_id === i.request.person_id);
  }),
  // A ordem de chegada e a das decisões são o contrário da ordem do hash.
  'Duas aprovações no mesmo segundo': () => listas.some((c) => (c.response.items as Valor[]).some((i, n, items) => {
    if (n === 0 || items[n - 1].decision.decided_at !== i.decision.decided_at) return false;
    const [antes, depois] = [items[n - 1], i].map((v) => hashDoPedido(v.request));
    const posicao = (lista: { request_hash: string }[], hash: string) => lista.findIndex((v) => v.request_hash === hash);
    return antes < depois && [instance.requests, instance.decisions].every((l) => posicao(l, antes) > posicao(l, depois));
  })),
  'Memória sem pedido, e pedido aprovado cuja memória foi apagada': () => listas.some((c) => {
    const semPedido = instance.memories.filter((m) => m.request_hash === null && m.record.team_id === c.request.team_id &&
      c.request.payload.importance.includes(m.record.importance) && !memoriasPedidas.some((g) => canonical(g.request.payload) === canonical(m.record)));
    const apagadas = alcance(c).filter((g) => decisaoDe(g.request_hash)?.reason === null && !instance.memories.some((m) => m.record.id === g.request.payload.id));
    const ids = registros(c).map((r) => r.id), fora = [...semPedido.map((m) => m.record.id), ...apagadas.map((g) => g.request.payload.id)];
    return semPedido.length > 0 && apagadas.length > 0 && ids.length > 0 && !fora.some((id) => ids.includes(id));
  }),
  'Memória de outro time do mesmo tenant': () => {
    const times = [...new Set(soObrigatorias.map((c) => c.request.team_id))];
    return times.length === 2 && soObrigatorias.every((c) => registros(c).length > 0 && registros(c).every((r) => r.team_id === c.request.team_id));
  },
  'Nenhuma memória na importância pedida': () => listas.some((c) => c.response.total === 0 && registros(c).length === 0),
  '`importance` ausente, vazia, repetida ou desconhecida, e campo a mais': () => {
    const defeito = ({ importance, ...resto }: Valor): string => {
      if (Object.keys(resto).length) return 'campo a mais';
      if (importance === undefined) return 'ausente';
      if (!importance.length) return 'vazia';
      return importance.some((i: any) => !IMPORTANCIAS.includes(i)) ? 'desconhecida' : 'repetida';
    };
    const vistos = recusados.filter((c) => c.response.error === 'memory.identity.request-invalid').map((c) => defeito(c.request.payload));
    return canonical(vistos.sort()) === canonical(['ausente', 'campo a mais', 'desconhecida', 'repetida', 'vazia']);
  },
  'Cada recusa das regras 2 a 14, menos a 7 e a 10': () =>
    canonical([...new Set(recusados.map((c) => c.response.error))].sort()) === canonical(motivosDoCorpus().sort()),
};

test('RM121F6A-CONTRATO corpus: o OrkMind falso dá a resposta de cada caso sem gravar nada, e há caso para cada linha da tabela da página', () => {
  assert.equal(corpus.schema, schema.$id);
  assert.deepEqual(corpus.examples, { memory_list: exemplo, list_response: resposta });
  for (const { seed, public_key, machine_id, name } of corpus.keys) {
    const refeita = chavePublicaDaMaquina(chaveDaSemente(seed));
    assert.deepEqual([public_key, machine_id], [refeita, machineIdDaChavePublica(refeita)], name);
  }
  assert.ok(corpus.keys.some((k) => k.seed === semente && k.person_id === exemplo.person_id));
  // Uma máquina por pessoa. Só uma foi revogada.
  assert.deepEqual(instance.machines.map(({ revoked: _, ...m }) => m), corpus.keys.map(({ person_id, machine_id, public_key }) => ({ person_id, machine_id, public_key })));
  assert.equal(new Set(corpus.keys.map((k) => k.machine_id)).size, corpus.keys.length);
  assert.equal(instance.machines.filter((m) => m.revoked).length, 1);
  assert.equal(new Set(corpus.cases.map((c) => c.name)).size, corpus.cases.length);

  const agora = new Date(corpus.now), antes = structuredClone(instance);
  for (const c of corpus.cases) {
    assert.deepEqual(Object.keys(c), ['name', 'request', 'response', 'changes'], c.name);
    const r = responderPelaInstancia(instance, c.request, agora);
    assert.deepEqual(r.resposta, c.response, c.name);
    assert.equal(r.codigo, c.response.state === 'ok' ? 0 : 1, c.name);
    assert.equal(c.changes, null, c.name);
    assert.deepEqual(r.estado, antes, c.name);
    if (c.response.state !== 'ok') continue;
    // O `ork` aceita a resposta e cada memória dela.
    const { tenant_id: tenantId, team_id: teamId, payload: { importance: importancias } } = c.request;
    const lida = conferirRespostaDaLista(c.response);
    assert.deepEqual(lida, { total: c.response.total, items: c.response.items }, c.name);
    for (const memoria of lida!.items) assert.ok(memoriaConfere(memoria, { tenantId, teamId, importancias }), `${c.name}: ${memoria.request.payload.id}`);
  }
  assert.deepEqual(instance, antes);
  // O exemplo da página é um dos casos.
  assert.deepEqual(corpus.cases.filter((c) => c.request.request_id === exemplo.request_id && c.response.state === 'ok').map((c) => c.response), [resposta]);
  // A memória que o operador mudou depois da aprovação não é mais igual ao registro do pedido, e não aparece.
  const mudadas = memoriasPedidas.filter((g) => instance.memories.some((m) => m.request_hash === g.request_hash) && !valem.has(canonical(g.request.payload)));
  assert.equal(mudadas.length, 1);
  assert.ok(listas.some((c) => alcance(c).includes(mudadas[0])));
  assert.ok(!listas.some((c) => registros(c).some((r) => r.id === mudadas[0].request.payload.id)));

  assert.deepEqual(linhasDaPagina(), Object.keys(COBERTURA));
  for (const [linha, coberta] of Object.entries(COBERTURA)) assert.ok(coberta(), linha);
});

test('RM121F6A-CONTRATO corpus: a lista do OrkMind falso para em 50 memórias e em 1.048.576 bytes, sem cortar nenhuma, e passa pelo transporte', () => {
  const [memoria] = resposta.items as Valor[], agora = new Date(corpus.now);
  /** Uma instância com uma memória para cada conteúdo, da aprovação mais nova para a mais antiga. */
  const comConteudos = (conteudos: string[]): EstadoDaInstancia => {
    const pedidos = conteudos.map((content, i): Valor => ({
      ...memoria.request, request_id: `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`,
      payload: { ...memoria.request.payload, id: `memoria-${i}`, content },
    })).map((request) => ({ request, request_hash: hashDoPedido(request) }));
    return {
      ...instance,
      requests: pedidos.map((p) => ({ ...p, received_at: memoria.received_at })),
      decisions: pedidos.map(({ request_hash }, i) => ({
        ...memoria.decision, request_hash, decided_at: `2026-12-30T15:00:${String(59 - i).padStart(2, '0')}Z`,
      })) as EstadoDaInstancia['decisions'],
      memories: pedidos.map(({ request, request_hash }) => ({ request_hash, record: request.payload })),
    };
  };
  const listar = (conteudos: string[]) => {
    const r = responderPelaInstancia(comConteudos(conteudos), exemplo, agora).resposta;
    return { total: r.total, ids: registros({ response: r } as CasoDoCorpus).map((m) => m.id), bytes: Buffer.byteLength(`${JSON.stringify(r)}\n`) };
  };
  const ids = (quantas: number) => Array.from({ length: quantas }, (_, i) => `memoria-${i}`);

  for (const quantas of [1, 50, 51]) {
    const { total, ids: vieram } = listar(Array(quantas).fill('x'));
    assert.deepEqual([total, vieram], [quantas, ids(Math.min(quantas, 50))]);
  }
  // O limite conta bytes, e não caracteres, com a quebra do fim. A terceira memória ocupa o que falta.
  const cheia = 'ã'.repeat(200_000), falta = 1_048_576 - listar([cheia, cheia, 'x']).bytes;
  const noLimite = listar([cheia, cheia, 'x'.repeat(falta + 1)]);
  assert.deepEqual(noLimite, { total: 3, ids: ids(3), bytes: 1_048_576 });
  const acima = listar([cheia, cheia, 'x'.repeat(falta + 2)]);
  assert.deepEqual([acima.total, acima.ids], [3, ids(2)]);
  // Uma que não cabe encerra a lista, mesmo que a seguinte coubesse.
  const grande = listar([cheia, 'ã'.repeat(400_000), 'x']);
  assert.deepEqual([grande.total, grande.ids], [3, ids(1)]);

  // A mesma instância pelo executável, que é como o `ork` a chama.
  comTransporte(({ orkmind, enviarExemplo }) => {
    orkmind.reagir({ padrao: { faz: 'atende' } });
    orkmind.gravarEstado(instance);
    assert.deepEqual(enviarExemplo(), { tipo: 'ok', resultado: 'listado', perfil: null, memorias: { total: 1, items: resposta.items } });
    assert.deepEqual(orkmind.estado(), instance);
  });
});

/** O `ork phase run` de verdade, neste processo. Roda dentro de `noProcesso`. Devolve a saída e o código. */
function phaseRun({ projeto }: CasaDaLeitura, args: string[], ambiente: Record<string, string> = {}): { codigo: number; linhas: string[] } {
  const cwd = process.cwd(), lingua = { LC_ALL: 'pt_BR.UTF-8', ...ambiente }, antes = process.env.LC_ALL, linhas: string[] = [];
  const guardar = (texto: unknown = ''): void => { linhas.push(...String(texto).split('\n')); };
  const saidas = [mock.method(console, 'log', guardar), mock.method(console, 'error', guardar)];
  try {
    process.chdir(projeto.dir);
    Object.assign(process.env, lingua);
    return { codigo: comCredencialSimulada(() => main(['phase', 'run', ...args])), linhas };
  } finally {
    process.chdir(cwd);
    if (antes === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = antes;
    for (const saida of saidas) saida.mock.restore();
  }
}

test('RM121F6A-CONTRATO antiga: orkmind antigo pede atualização, e instância sem o declare novo pede declare, no prompt e na saída, nas duas línguas, e o GOAL sai', async () => {
  const MOTIVOS = {
    'memory.identity.operation-unsupported': {
      'pt-BR': 'o `orkmind` desta máquina ainda não conhece esta operação|atualize o `orkmind` desta máquina',
      'en-US': 'the `orkmind` on this machine does not know this operation yet|update `orkmind` on this machine',
    },
    'memory.query.invalid': {
      'pt-BR': 'o `orkmind` desta máquina ainda não atende o pedido do time|atualize o `orkmind` e repita',
      'en-US': 'the `orkmind` on this machine does not handle the team request yet|update `orkmind` and try again',
    },
    'memory.instance.undeclared': {
      'pt-BR': 'a instância do time ainda não foi preparada para esta operação|peça ao operador do time que rode `declare` na instância com a versão atual do `orkmind`',
      'en-US': 'the team instance was not prepared for this operation yet|ask the team operator to run `declare` on the instance with the current version of `orkmind`',
    },
  };
  const FRASES = {
    'pt-BR': { oQue: 'As regras obrigatórias de 1 time não foram lidas', noPrompt: 'Registre isso no GOAL. Próxima ação do builder', naSaida: 'Próxima ação' },
    'en-US': { oQue: 'The mandatory rules of 1 team were not read', noPrompt: 'Record this in the GOAL. Next action for the builder', naSaida: 'Next action' },
  };
  const DECISAO = 'Decisão local que o GOAL sempre recebe.';
  for (const lingua of ['pt-BR', 'en-US'] as const) await comCasaDaLeitura((casa) => {
    const { projeto, times: [{ orkmind }] } = casa, { oQue, noPrompt, naSaida } = FRASES[lingua];
    ajustarManifesto(projeto, /max_parallel_threads: \d+/, 'max_parallel_threads: 99');
    ajustarManifesto(projeto, 'owner:\n', `owner:\n  language: ${lingua}\n`);
    casa.aprovar(casa.times[0], '2026-12-30T10:00:00Z');
    casa.noProcesso((runtime) => {
      for (const [i, [motivo, textos]] of Object.entries(MOTIVOS).entries()) {
        const caso = `${lingua}: ${motivo}`, [mensagem, acao] = textos[lingua].split('|');
        const { thread } = novaThread(projeto.carregado, { nome: `antiga ${i + 1}`, modo: 'auto', roadmap: ITEM });
        thread.decisoes = [{ id: 'D1', texto: DECISAO, locked: true, decididaEm: '2026-12-30T09:00:00.000Z', decididaPor: 'dono' }];
        gravarThread(projeto.dir, thread);
        orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
        runtime.proximaSessao(`${String(i + 1).repeat(8)}-2222-3333-4444-555555555555`);
        const { codigo, linhas } = phaseRun(casa, [thread.id, 'GOAL', '--prompt', 'Faça o que o item pede.']);
        assert.deepEqual([codigo, runtime.chamadas().length], [0, i + 1], `${caso}: ${linhas.join('\n')}`);

        const [lido, ...outros] = lerLedger(dirThread(projeto.dir, thread.id)).filter((e) => e.tipo === 'memory_team_read');
        assert.deepEqual([lido.motivos, outros], [[{ motivo, times: 1 }], []], caso);
        const { promptPath } = lerLedger(dirThread(projeto.dir, thread.id)).find((e) => e.tipo === 'phase_prompt_recorded')!;
        const prompt = fs.readFileSync(path.join(projeto.dir, String(promptPath)), 'utf8');
        assert.ok(prompt.includes(DECISAO), caso);
        const ditas = [prompt.split('\n'), linhas].map((texto) => texto.filter((l) => l.includes(`(${motivo})`)));
        assert.deepEqual(ditas, [[`${oQue} (${motivo}): ${mensagem}. ${noPrompt}: ${acao}.`], [`  ${oQue} (${motivo}): ${mensagem}. ${naSaida}: ${acao}.`]], caso);
        // A leitura não usa a fila, então nada fala dela nem de um envio.
        assert.ok(!ditas.flat().some((l) => /\b(?:fila|envio|reenviar|queue|submission)\b/i.test(l)), caso);
      }
    });
  });
});
