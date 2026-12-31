/**
 * RM-121 F6a: a operação `memory.list` no contrato de identidade. Os exemplos são os da página do contrato,
 * `docs/referencia/contratos/leitura-do-time-rm121.md`.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import { canonical, matchesSchema } from '../src/company-brain-contract';
import {
  DadosDoPedido, chavePublicaDaMaquina, conferirFormaDoPedido, conferirPedido, hashDoPedido, machineIdDaChavePublica, montarPedido,
  textoAssinado,
} from '../src/team-identity-contract';
import { IMPORTANCIAS } from '../src/team-memory-contract';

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
