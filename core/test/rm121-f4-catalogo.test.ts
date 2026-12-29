/**
 * RM-121 F4: o catálogo do time, pela operação `catalog.read`. O exemplo é o da página do contrato, e o corpus é o que o
 * OrkMind copia. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPrivateKey } from 'node:crypto';
import { canonical, matchesSchema } from '../src/company-brain-contract';
import {
  chavePublicaDaMaquina, conferirPedido, hashDoPedido, machineIdDaChavePublica, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { gravarPedido } from '../src/team-queue';

type Valor = Record<string, any>;
interface CasoDoCorpus { name: string; value: any; reason: string | null }
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const daPagina = (pagina: string) => [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Valor);
const pagina = ler('docs/referencia/contratos/catalogo-do-time-rm121.md');
const paginaDaIdentidade = ler('docs/referencia/contratos/identidade-do-time-rm121.md');
const [pedidoDaPagina, respostaDaPagina] = daPagina(pagina);
const submitDaIdentidade = daPagina(paginaDaIdentidade).find((d) => d.operation === 'memory.submit')!;
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;
const corpus = JSON.parse(ler('core/test/fixtures/team-catalog-v1.json')) as
  { schema: string; examples: Valor; cases: CasoDoCorpus[]; responses: CasoDoCorpus[] };

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;

/** O par de teste da RFC 8032, com a semente escrita na página da identidade. */
function maquinaDaPagina() {
  const semente = /RFC 8032, cuja semente é\s+`([0-9a-f]{64})`/.exec(paginaDaIdentidade)![1];
  const chave = createPrivateKey({
    key: Buffer.from(`302e020100300506032b657004220420${semente}`, 'hex'), format: 'der', type: 'pkcs8',
  });
  const publicKey = chavePublicaDaMaquina(chave);
  return { publicKey, maquina: { machineId: machineIdDaChavePublica(publicKey), chave } };
}

/** Pasta do usuário só deste caso, removida no fim. */
function comPasta(executar: (env: NodeJS.ProcessEnv, pasta: string) => void): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f4-')));
  try { executar({ ORK_USUARIO_DIR: pasta }, pasta); } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

test('RM121F4-CATALOGO pedido: bytes iguais aos da página, corpus com o motivo de cada caso, e a fila não aceita a operação', () => comPasta((env, pasta) => {
  const { publicKey, maquina } = maquinaDaPagina();
  const dados = (d: Valor) => ({
    requestId: d.request_id, tenantId: d.tenant_id, teamId: d.team_id, personId: d.person_id, hora: new Date(d.created_at), maquina,
  });
  const pedido = montarPedido({ ...dados(pedidoDaPagina), operacao: 'catalog.read' });
  assert.equal(pedido.payload, null);
  assert.equal(canonical(pedido), canonical(pedidoDaPagina));
  assert.ok(pagina.includes(`\`\`\`text\n${textoAssinado(pedido)}\n\`\`\``));
  assert.equal(hashDoPedido(pedido), respostaDaPagina.request_hash);

  assert.equal(corpus.schema, schema.$id);
  assert.deepEqual(corpus.examples, { catalog_read: pedidoDaPagina, catalog_response: respostaDaPagina });
  const nomes = [...corpus.cases, ...corpus.responses].map((c) => c.name);
  assert.equal(new Set(nomes).size, nomes.length);
  for (const c of corpus.cases) {
    if (c.reason === null) assert.deepEqual(conferirPedido(c.value, publicKey), c.value, c.name);
    else assert.throws(() => conferirPedido(c.value, publicKey), recusa(c.reason), c.name);
  }
  assert.deepEqual([...new Set(corpus.cases.map((c) => c.reason))].sort(), [null, 'machine-missing', 'operation-unsupported',
    'person-missing', 'request-invalid', 'signature-invalid', 'signature-missing'].map((m) => m && `memory.identity.${m}`).sort());

  // O schema publicado aceita o exemplo só pela forma da operação dele.
  const formas = (v: unknown) => schema.anyOf.filter((regra: Valor) => matchesSchema(schema, v, regra)).map((regra: Valor) => regra.$ref);
  assert.deepEqual(formas(pedidoDaPagina), ['#/$defs/CatalogRead']);

  assert.throws(() => gravarPedido(pedido, env), recusa('memory.identity.operation-unsupported'));
  assert.deepEqual(fs.readdirSync(pasta), []);
  // O par que passa: com a mesma máquina e a mesma pasta, uma memória entra na fila.
  const memoria = montarPedido({
    ...dados(submitDaIdentidade), operacao: 'memory.submit', registro: submitDaIdentidade.payload, catalogo: respostaDaPagina.catalog,
  });
  gravarPedido(memoria, env);
  assert.deepEqual(fs.readdirSync(path.join(pasta, 'time', 'fila')), [`${memoria.request_id}.json`]);
}));
