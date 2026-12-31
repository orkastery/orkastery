/**
 * RM-121 F6a: a operação `memory.list` no contrato de identidade e a resposta dela no transporte. Os exemplos são os da página do contrato,
 * `docs/referencia/contratos/leitura-do-time-rm121.md`.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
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
import { IMPORTANCIAS } from '../src/team-memory-contract';
import { enviarAoOrkmind } from '../src/team-transport';
import { criarOrkmindDeTeste } from './apoio-orkmind-do-time';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const pagina = ler('docs/referencia/contratos/leitura-do-time-rm121.md');
const [exemplo, resposta] = [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Valor);
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const foraDaForma = recusa('memory.identity.request-invalid');

/** O par "TEST SHA(abc)" da RFC 8032, pela semente escrita na página. */
const semente = /cuja semente é\s+`([0-9a-f]{64})`/.exec(pagina)![1];
const chave = createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${semente}`, 'hex'), format: 'der', type: 'pkcs8' });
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

/** Envia o pedido do exemplo pelo transporte do produto. `texto` é a saída do `orkmind` de teste. */
function comTransporte(executar: (t: { senha: string; enviar(texto: string): ReturnType<typeof enviarAoOrkmind> }) => void): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f6a-')));
  try {
    const senha = `s-${randomUUID()}`, segredo = path.join(pasta, '.orkastery', 'segredos', 'time-exemplo');
    fs.mkdirSync(path.dirname(segredo), { recursive: true, mode: 0o700 });
    fs.writeFileSync(segredo, `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time\n`, { mode: 0o600 });
    const orkmind = criarOrkmindDeTeste(pasta);
    const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
    executar({ senha, enviar: (texto) => {
      orkmind.reagir({ padrao: { faz: 'responde', texto, codigo: 0 } });
      return enviarAoOrkmind(Buffer.from(canonical(exemplo)), destino, { env: { HOME: pasta, PATH: process.env.PATH } });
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
