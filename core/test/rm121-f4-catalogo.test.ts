/**
 * RM-121 F4: o catálogo do time, pela operação `catalog.read`. O exemplo é o da página do contrato, e o corpus é o que o
 * OrkMind copia. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPrivateKey, randomUUID } from 'node:crypto';
import { canonical, matchesSchema } from '../src/company-brain-contract';
import { catalogoGuardado, lerCatalogoDoTime } from '../src/team-catalog';
import { perfilGuardado } from '../src/team-delivery';
import type { DestinoDoTime } from '../src/team-destination';
import { RecusaDaMarcacao, criarRascunho } from '../src/team-draft';
import {
  chavePublicaDaMaquina, conferirPedido, hashDoPedido, machineIdDaChavePublica, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { criarChaveDaMaquina } from '../src/team-identity-machine';
import { gravarPedido, listarFila } from '../src/team-queue';
import { LIMITE_DA_RESPOSTA_DO_CATALOGO, enviarAoOrkmind } from '../src/team-transport';
import { CATALOGO, CasaDaMarcacao, arquivoDoCatalogo, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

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

interface Time extends CasaDaMarcacao {
  ler(destino?: DestinoDoTime): ReturnType<typeof lerCatalogoDoTime>;
  /** Pede o catálogo e devolve esta resposta, já com o `request_id` e o hash do pedido. */
  lerCom(resposta: (doPedido: Valor) => string): ReturnType<typeof lerCatalogoDoTime>;
  /** Os bytes do catálogo e dos perfis guardados. */
  guardado(): Record<string, string>;
}

const comTime = (executar: (time: Time) => void) => comCasaDaMarcacao((casa) => {
  const { env, time, orkmind, destino, relogio } = casa;
  executar({ ...casa,
    ler: (para = destino) => lerCatalogoDoTime(para, { env, relogio }),
    lerCom: (resposta) => lerCatalogoDoTime(destino, { env, relogio, enviar: (bytes, para, opcoes) => {
      const pedido = JSON.parse(bytes.toString('utf8')) as Valor;
      orkmind.reagir({ padrao: { faz: 'responde', codigo: 0, texto: resposta({ request_id: pedido.request_id, request_hash: hashDoPedido(pedido) }) } });
      return enviarAoOrkmind(bytes, para, opcoes);
    } }),
    guardado: () => Object.fromEntries(fs.readdirSync(time).filter((nome) => /^(catalogo-|perfis\.json$)/.test(nome) && !nome.endsWith('.ork-lock'))
      .sort().map((nome) => [nome, fs.readFileSync(path.join(time, nome), 'base64')])) });
});

const linha = (resposta: Valor): string => `${JSON.stringify(resposta)}\n`;
const atende = { faz: 'atende' as const };

test('RM121F4-CATALOGO resposta: cada resposta do corpus sai com o motivo dela, e só a aceita troca o catálogo e o perfil guardados', () => comTime((t) => {
  const { env, orkmind, destino } = t, itens = respostaDaPagina.catalog;
  assert.equal(catalogoGuardado(destino, env), null);
  orkmind.reagir({ padrao: atende, perfil: 'maintainer', catalogo: itens.slice(1) });
  const primeiro = t.ler();
  assert.deepEqual(primeiro, { tenantId: 'empresa-exemplo', timeId: 'time-exemplo', lidoEm: '2026-12-28T12:00:00.000Z', itens: itens.slice(1) });
  assert.equal(perfilGuardado(destino, env), 'maintainer');

  const motivos = new Set<string | null>();
  for (const c of corpus.responses) {
    motivos.add(c.reason);
    // Os bytes do corpus, para o pedido da página: o transporte recusa o que é de forma e entrega o resto sem conferir os itens.
    orkmind.reagir({ padrao: { faz: 'responde', codigo: 0, texto: linha(c.value) } });
    assert.deepEqual(enviarAoOrkmind(Buffer.from(canonical(pedidoDaPagina)), destino, { env }),
      c.reason?.startsWith('memory.transport.') ? { tipo: 'falha', motivo: c.reason }
        : { tipo: 'ok', resultado: 'lido', perfil: 'builder', catalogo: c.value.catalog }, c.name);

    t.andar(60_000);
    const antes = t.guardado();
    const pedir = () => t.lerCom((doPedido) => linha({ ...c.value, ...doPedido }));
    if (c.reason !== null) {
      assert.throws(pedir, recusa(c.reason), c.name);
      assert.deepEqual(t.guardado(), antes, c.name);
      continue;
    }
    const lido = pedir();
    assert.deepEqual(lido.itens, c.value.catalog, c.name);
    assert.deepEqual(catalogoGuardado(destino, env), lido, c.name);
    assert.equal(perfilGuardado(destino, env), 'builder', c.name);
    assert.notDeepEqual(t.guardado(), antes, c.name);
  }
  assert.deepEqual([...motivos].sort(), [null, 'memory.catalog.conflict', 'memory.catalog.invalid', 'memory.catalog.tenant-mismatch',
    'memory.transport.invalid'].sort());

  t.andar(60_000);
  orkmind.reagir({ padrao: atende, perfil: 'architect', catalogo: itens });
  const ultimo = t.ler(), arquivo = arquivoDoCatalogo(t.time, destino);
  assert.deepEqual(JSON.parse(fs.readFileSync(arquivo, 'utf8')), { contrato: 'ork.time-catalogo/v1', ...ultimo });
  assert.equal(ultimo.lidoEm, new Date(Date.UTC(2026, 11, 28, 12, corpus.responses.length + 1)).toISOString());
  assert.equal(fs.statSync(arquivo).mode & 0o7777, 0o600);
  assert.equal(perfilGuardado(destino, env), 'architect');
  // O pedido do catálogo não passa pela fila, e a instância de teste não o conta como memória.
  assert.deepEqual(listarFila(env), []);
  assert.deepEqual(orkmind.guardados(), {});
  assert.equal(JSON.parse(orkmind.entradas().at(-1)!.toString('utf8')).operation, 'catalog.read');

  // Cada destino tem o próprio arquivo.
  const outro = { ...destino, timeId: 'outro-time' };
  assert.equal(catalogoGuardado(outro, env), null);
  orkmind.reagir({ padrao: atende, catalogo: [] });
  assert.deepEqual(t.ler(outro).itens, []);
  assert.deepEqual(catalogoGuardado(destino, env), ultimo);

  // Arquivo danificado, de outro par ou aberto a outros usuários vale como catálogo que falta. Inteiro, volta a valer.
  const bytes = fs.readFileSync(arquivo, 'utf8'), v = JSON.parse(bytes) as Valor;
  const danos: [string, string, number][] = [
    ['cortado', bytes.slice(0, -10), 0o600], ['vazio', '', 0o600], ['outro contrato', linha({ ...v, contrato: 'ork.time-catalogo/v2' }), 0o600],
    ['outro time', linha({ ...v, timeId: 'outro-time' }), 0o600], ['sem data', linha({ ...v, lidoEm: 'ontem' }), 0o600],
    ['sem itens', linha({ ...v, itens: null }), 0o600], ['item repetido', linha({ ...v, itens: [...v.itens, v.itens[0]] }), 0o600],
    ['item de outro tenant', linha({ ...v, itens: v.itens.map((i: Valor) => ({ ...i, tenant_id: 'outra-empresa' })) }), 0o600],
    ['modo 0644', bytes, 0o644],
  ];
  for (const [nome, texto, modo] of danos) {
    fs.writeFileSync(arquivo, texto);
    fs.chmodSync(arquivo, modo);
    assert.equal(catalogoGuardado(destino, env), null, nome);
  }
  fs.chmodSync(arquivo, 0o600);
  assert.deepEqual(catalogoGuardado(destino, env), ultimo);
}));

test('RM121F4-CATALOGO perfil: se o perfil não pode ser gravado, o catálogo guardado também não muda', () => comTime((t) => {
  const { env, time, orkmind, destino } = t, itens = respostaDaPagina.catalog;
  orkmind.reagir({ padrao: atende, perfil: 'maintainer', catalogo: itens.slice(1) });
  const lido = t.ler(), antes = t.guardado(), nomes = fs.readdirSync(time).sort();
  assert.equal(Object.keys(antes).length, 2);

  // A trava dos perfis aberta a outros usuários é recusada, e o perfil não é gravado.
  const trava = path.join(time, 'perfis.json.ork-lock'), modo = fs.statSync(trava).mode & 0o7777;
  fs.chmodSync(trava, 0o777);
  t.andar(60_000);
  orkmind.reagir({ padrao: atende, perfil: 'builder', catalogo: itens });
  assert.throws(() => t.ler());
  assert.deepEqual(t.guardado(), antes);
  assert.deepEqual(catalogoGuardado(destino, env), lido);
  assert.equal(perfilGuardado(destino, env), 'maintainer');
  assert.deepEqual(fs.readdirSync(time).sort(), nomes, 'nenhum temporário fica');

  // O par que passa: com a trava certa, a mesma resposta troca os dois.
  fs.chmodSync(trava, modo);
  assert.deepEqual(t.ler().itens, itens);
  assert.deepEqual(catalogoGuardado(destino, env)!.itens, itens);
  assert.equal(perfilGuardado(destino, env), 'builder');
}));

test('RM121F4-CATALOGO antigo: o orkmind sem a operação é recusado com o motivo dele, e o que está guardado não muda', () => comTime((t) => {
  t.orkmind.reagir({ padrao: atende, perfil: 'maintainer', catalogo: respostaDaPagina.catalog });
  const lido = t.ler(), antes = t.guardado();
  for (const motivo of ['memory.query.invalid', 'memory.identity.operation-unsupported']) {
    t.andar(60_000);
    t.orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
    assert.throws(() => t.ler(), recusa(motivo));
    assert.deepEqual(t.guardado(), antes, motivo);
  }
  assert.deepEqual(catalogoGuardado(t.destino, t.env), lido);
  // Com o `orkmind` atualizado, o mesmo pedido é aceito.
  t.orkmind.reagir({ padrao: atende, catalogo: respostaDaPagina.catalog });
  assert.equal(t.ler().lidoEm, '2026-12-28T12:02:00.000Z');
  assert.equal(perfilGuardado(t.destino, t.env), 'builder');
}));

/** Uma resposta válida com exatamente este tamanho em bytes, contando a quebra de linha. */
function respostaDoTamanho(doPedido: Valor, tamanho: number): string {
  const resposta = { ...respostaDaPagina, ...doPedido,
    catalog: Array.from({ length: 5_000 }, (_, i) => ({ ...respostaDaPagina.catalog[0], id: `componente-${i}`, title: 'Catálogo ' })) };
  let falta = tamanho - Buffer.byteLength(linha(resposta));
  for (const item of resposta.catalog) {
    const mais = Math.min(falta, 100);
    item.title += 'a'.repeat(mais);
    falta -= mais;
  }
  const texto = linha(resposta);
  assert.equal(Buffer.byteLength(texto), tamanho);
  return texto;
}

test('RM121F4-CATALOGO grande: 1.048.576 bytes são aceitos, um a mais não, e o limite das outras operações continua em 64 KiB', () => comTime((t) => {
  const { env, orkmind, destino } = t;
  assert.equal(LIMITE_DA_RESPOSTA_DO_CATALOGO, 1_048_576);
  const lido = t.lerCom((doPedido) => respostaDoTamanho(doPedido, 1_048_576));
  assert.equal(lido.itens.length, 5_000);
  assert.deepEqual(catalogoGuardado(destino, env), lido);

  const antes = t.guardado();
  t.andar(60_000);
  assert.throws(() => t.lerCom((doPedido) => respostaDoTamanho(doPedido, 1_048_577)), recusa('memory.transport.invalid'));
  assert.deepEqual(t.guardado(), antes);
  orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.catalog.too-large' } });
  assert.throws(() => t.ler(), recusa('memory.catalog.too-large'));
  assert.deepEqual(t.guardado(), antes);
  assert.deepEqual(catalogoGuardado(destino, env), lido);

  const conferir = montarPedido({ requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, personId: 'github:github.com/42',
    maquina: criarChaveDaMaquina(env), hora: new Date('2026-12-28T12:00:00Z'), operacao: 'identity.check' });
  const comTamanho = (tamanho: number) => {
    const resposta = { schema: respostaDaPagina.schema, state: 'ok', result: 'identificado', request_id: conferir.request_id,
      request_hash: hashDoPedido(conferir), profile: 'builder', extra: '' };
    resposta.extra = 'a'.repeat(tamanho - Buffer.byteLength(linha(resposta)));
    orkmind.reagir({ padrao: { faz: 'responde', texto: linha(resposta), codigo: 0 } });
    return enviarAoOrkmind(Buffer.from(canonical(conferir)), destino, { env });
  };
  // Os campos são os de antes: `catalogo` não aparece fora de `catalog.read`.
  assert.deepEqual(comTamanho(64 * 1024), { tipo: 'ok', resultado: 'identificado', perfil: 'builder' });
  assert.deepEqual(comTamanho(64 * 1024 + 1), { tipo: 'falha', motivo: 'memory.transport.invalid' });
}));

test('RM121F4-CATALOGO foradoar: sem a instância, a marcação usa o catálogo guardado; sem ele, a recusa diz por que o pedido falhou', () => comTime((t) => {
  const { env, time, rascunhos, orkmind, relogio } = t, opcoes = { env, relogio };
  const faltaCatalogo = (causa: string) => (e: unknown) => e instanceof RecusaDaMarcacao &&
    e.message === 'memory.catalog.missing' && e.detalhes.causa === causa;
  t.guardarCatalogo();
  const pedidos = orkmind.entradas().length, executavel = fs.readFileSync(orkmind.caminho);
  fs.rmSync(orkmind.caminho);
  const rascunho = criarRascunho(marcacao(), opcoes);
  assert.deepEqual(fs.readdirSync(rascunhos), [`${rascunho.id}.json`]);

  fs.rmSync(arquivoDoCatalogo(time, t.destino));
  const antes = foto(time);
  assert.throws(() => criarRascunho(marcacao(), opcoes), faltaCatalogo('memory.transport.unavailable'));
  fs.writeFileSync(orkmind.caminho, executavel, { mode: 0o755 });
  orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.instance.unavailable' } });
  assert.throws(() => criarRascunho(marcacao(), opcoes), faltaCatalogo('memory.instance.unavailable'));
  assert.deepEqual(foto(time), antes);
  assert.equal(orkmind.entradas().length, pedidos + 1);

  // Sem a chave desta máquina, a recusa é a dela, e nenhum pedido sai.
  const chave = path.join(time, 'maquina.key'), pem = fs.readFileSync(chave);
  fs.rmSync(chave);
  assert.throws(() => criarRascunho(marcacao(), opcoes), recusa('memory.identity.key-missing'));
  fs.writeFileSync(chave, pem, { mode: 0o600 });
  assert.equal(orkmind.entradas().length, pedidos + 1);

  // Com a instância de volta, a marcação pede o catálogo uma vez e o guarda para as próximas.
  orkmind.reagir({ padrao: atende, catalogo: CATALOGO });
  criarRascunho(marcacao(), opcoes);
  criarRascunho(marcacao(), opcoes);
  assert.equal(orkmind.entradas().length, pedidos + 2);
  assert.equal(fs.readdirSync(rascunhos).length, 3);
  assert.deepEqual(orkmind.guardados(), {});
  assert.deepEqual(listarFila(env), []);
}));
