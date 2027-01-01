/**
 * RM-121 F5: as seis operações da revisão no contrato de identidade. Os exemplos são os da página do contrato, e o
 * corpus comum é o que o OrkMind copia. As recusas são provadas na fila, com o texto que a pessoa lê.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { KeyObject, createPrivateKey, randomUUID, sign } from 'node:crypto';
import { canonical, digest, matchesSchema } from '../src/company-brain-contract';
import { textosDoEnvio } from '../src/locale-envio-ao-time';
import { executarCliDoTime } from '../src/team-cli';
import { conferirIdentidade, entregarFila, reenviarItem } from '../src/team-delivery';
import { personIdDaInscricao } from '../src/team-destination';
import {
  DadosDoPedido, OPERACOES_DO_PEDIDO, RECUSAS_DA_REVISAO, chavePublicaDaMaquina, conferirFormaDoPedido, conferirPedido, efeitoDaRecusa,
  hashDoPedido, machineIdDaChavePublica, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { IMPORTANCIAS, PERFIS_DO_TIME, RegistroDeMemoria } from '../src/team-memory-contract';
import { EstadoDoItem, PedidoDeMemoria, gravarEstado, gravarPedido, lerItem, listarFila } from '../src/team-queue';
import {
  BRANCH_DAS_MEMORIAS, arquivoDoPr, branchDoPr, conferirFormaDoPedidoLido, conferirLista, documentoDoPr, evidenciaDoMerge,
  operacaoDoRegistro, pedidoLidoConfere, textoDoDocumento,
} from '../src/team-review-contract';
import { enviarAoOrkmind } from '../src/team-transport';
import { EstadoDaInstancia, responderPelaInstancia } from './apoio-instancia-do-time';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao } from './apoio-marcacao-ao-time';
import { criarOrkmindDeTeste } from './apoio-orkmind-do-time';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const pagina = ler('docs/referencia/contratos/revisao-do-time-rm121.md');
const paginaDaIdentidade = ler('docs/referencia/contratos/identidade-do-time-rm121.md');
const blocos = [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
const [envio, item, documento, aprovacao, resposta] = blocos.map((b) => JSON.parse(b) as Valor);
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;

/** O que um pedido aceito acrescenta em cada lista. Em `members`, o vínculo que passa a valer no lugar do anterior. */
type Mudancas = Partial<Pick<EstadoDaInstancia, 'requests' | 'decisions' | 'memories' | 'members'>>;
/** Todo caso parte de `instance`, com o relógio em `now`. `changes` nulo é estado igual. */
const corpus = JSON.parse(ler('core/test/fixtures/team-review-v1.json')) as {
  schema: string; examples: Record<string, Valor>; now: string; instance: EstadoDaInstancia;
  keys: { name: string; person_id: string; seed: string; public_key: string; machine_id: string }[];
  cases: { name: string; request: Valor; response: Valor; changes: Mudancas | null }[];
};

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const foraDaForma = recusa('memory.identity.request-invalid');
const sem = (v: Valor, campo: string): Valor => Object.fromEntries(Object.entries(v).filter(([k]) => k !== campo));

/** Um dos pares de teste da RFC 8032, pela semente. */
function maquinaDaSemente(semente: string) {
  const chave = createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${semente}`, 'hex'), format: 'der', type: 'pkcs8' });
  const publicKey = chavePublicaDaMaquina(chave);
  return { publicKey, maquina: { machineId: machineIdDaChavePublica(publicKey), chave } };
}
/** O par cuja semente está escrita na página. */
const maquinaDe = (texto: string) => maquinaDaSemente(/cuja semente é\s+`([0-9a-f]{64})`/.exec(texto)![1]);
const autor = maquinaDe(paginaDaIdentidade), revisor = maquinaDe(pagina);

const catalogo = [['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'], ['team', 'time-exemplo']]
  .map(([kind, id]) => ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: 'empresa-exemplo', id, kind, title: id }));

const cabecalho = (d: Valor, { maquina }: ReturnType<typeof maquinaDe>) => ({
  requestId: d.request_id, tenantId: d.tenant_id, teamId: d.team_id, personId: d.person_id, hora: new Date(d.created_at), maquina,
});
const doAutor = cabecalho(envio, autor), doRevisor = cabecalho(aprovacao, revisor);

/** Assina sem passar pelo produto, para que a recusa venha de quem confere. */
const assinar = (d: Valor, chave: KeyObject): Valor =>
  ({ ...d, signature: sign(null, Buffer.from(textoAssinado(d), 'utf8'), chave).toString('base64') });

/** O registro da página, no nome de quem aprova. */
const registroDoRevisor = (mudancas: Valor = {}, doAutorDele: Valor = {}): Valor => ({
  ...structuredClone(envio.payload), importance: 'important', ...mudancas,
  author: { person_id: aprovacao.person_id, machine_id: aprovacao.machine_id, profile: 'leadership', ...doAutorDele },
});

const hash = resposta.request_hash as string;
/** O `payload` válido de cada operação nova. Em `memory.write`, é o registro. */
const PAYLOADS: Record<string, Valor> = {
  'review.list': { scope: 'team' },
  'review.read': { request_hash: hash },
  'review.approve': aprovacao.payload,
  'review.refuse': { request_hash: hash, reason: 'Já existe uma memória com este texto.' },
  'memory.write': registroDoRevisor(),
  'profile.change': { person_id: envio.person_id, profile: 'maintainer' },
};
const montar = (operacao: string, payload: unknown) => montarPedido({
  ...doRevisor, operacao, ...(operacao === 'memory.write' ? { registro: payload, catalogo } : { payload }),
} as DadosDoPedido);

test('RM121F5-CONTRATO pedidos: os exemplos da página saem com os mesmos bytes, e as seis operações são montadas e conferidas', () => {
  const enviado = montarPedido({ ...doAutor, operacao: 'memory.submit', registro: envio.payload, catalogo });
  const doPr = documentoDoPr(envio.payload as RegistroDeMemoria, hashDoPedido(enviado));
  const evidence = evidenciaDoMerge({
    forja: 'github', host: 'github.com', caminho: 'empresa-exemplo/rede', id: 42, commit: aprovacao.payload.evidence.commit,
    contaId: 9000000000000002, documento: doPr,
  });
  const aprovado = montarPedido({ ...doRevisor, operacao: 'review.approve', payload: { request_hash: hashDoPedido(enviado), evidence } });
  for (const [feito, exemplo, { publicKey }] of [[enviado, envio, autor], [aprovado, aprovacao, revisor]] as const) {
    assert.equal(canonical(feito), canonical(exemplo));
    assert.ok(pagina.includes(`| Pedido \`${exemplo.operation}\` | \`${hashDoPedido(feito)}\` |`), exemplo.operation);
    assert.deepEqual(conferirPedido(exemplo, publicKey), exemplo);
  }
  assert.ok(pagina.includes(`\`\`\`text\n${textoAssinado(aprovado)}\n\`\`\``));
  assert.ok(pagina.includes(`\`${revisor.publicKey}\``));
  assert.equal(hashDoPedido(aprovado), resposta.request_hash);

  // O documento do PR: os bytes do arquivo, o hash, a branch e o nome. Campo a mais no registro não passa para ele.
  assert.equal(textoDoDocumento(doPr), blocos[2]);
  assert.ok(pagina.includes(`| Documento do PR | \`${digest(doPr)}\` |`));
  const comSobra = structuredClone(envio.payload);
  comSobra.context.extra = comSobra.layer_tags[0].extra = comSobra.layer_tags[0].context.extra = 'x';
  assert.deepEqual(documentoDoPr(comSobra, documento.request_hash), documento);
  assert.equal(branchDoPr(documento.request_hash), 'ork/memoria-obrigatoria-5b43ba8a98cc51ed');
  assert.equal(arquivoDoPr(documento.request_hash), `memorias/${documento.request_hash}.json`);
  assert.ok(pagina.includes(`| Branch de destino | \`${BRANCH_DAS_MEMORIAS}\``));
  const naGitlab = evidenciaDoMerge({
    forja: 'gitlab', host: 'gitlab.example.com:8443', caminho: 'empresa/grupo/rede', id: 7, commit: 'a'.repeat(40), contaId: 9, documento: doPr,
  });
  assert.equal(naGitlab.endpoint, 'projects/empresa%2Fgrupo%2Frede/merge_requests/7');
  assert.equal(naGitlab.merged_by, 'gitlab:gitlab.example.com:8443/9');

  // As seis operações, com a ida e a volta do pedido. O schema aceita cada uma só pela forma dela.
  const formas = (v: unknown) => schema.anyOf.filter((regra: Valor) => matchesSchema(schema, v, regra)).map((r: Valor) => r.$ref.slice(8));
  const FORMAS = ['ReviewList', 'ReviewRead', 'ReviewApprove', 'ReviewRefuse', 'MemoryWrite', 'ProfileChange'];
  assert.deepEqual(OPERACOES_DO_PEDIDO.slice(3, 9), Object.keys(PAYLOADS));
  Object.entries(PAYLOADS).forEach(([operacao, payload], i) => {
    const pedido = montar(operacao, payload);
    assert.equal(pedido.operation, operacao);
    assert.deepEqual(pedido.payload, payload, operacao);
    assert.deepEqual(conferirPedido(JSON.parse(JSON.stringify(pedido)), revisor.publicKey), pedido, operacao);
    assert.deepEqual(formas(pedido), [FORMAS[i]]);
    assert.ok(pagina.includes(`| \`${operacao}\` | `), operacao);
  });
  assert.deepEqual(montar('review.list', { scope: 'own' }).payload, { scope: 'own' });
  for (const evidencia of [null, naGitlab]) {
    const payload = { request_hash: hash, evidence: evidencia };
    assert.deepEqual(montar('review.approve', payload).payload, payload);
  }
  for (const profile of PERFIS_DO_TIME) assert.equal((montar('profile.change', { person_id: envio.person_id, profile }).payload as Valor).profile, profile);

  // Trocar o hash ou a evidência sem assinar de novo não passa, como a página pede.
  for (const troca of [{ request_hash: 'a'.repeat(64) }, { evidence: null }, ...Object.entries({
    forge: 'gitlab', host: 'github.example.com', id: 43, endpoint: 'repos/empresa-exemplo/rede/pulls/43', commit: 'a'.repeat(40),
    merged_by: 'github:github.com/43', sha256: 'a'.repeat(64),
  }).map(([campo, valor]) => ({ evidence: { ...aprovacao.payload.evidence, [campo]: valor } }))]) {
    assert.throws(() => conferirPedido({ ...aprovacao, payload: { ...aprovacao.payload, ...troca } }, revisor.publicKey),
      recusa('memory.identity.signature-invalid'), JSON.stringify(troca));
  }

  // A operação de cada envio, pelo perfil e pela importância.
  for (const profile of PERFIS_DO_TIME) for (const importance of IMPORTANCIAS) {
    const direta = ['architect', 'leadership'].includes(profile) && importance !== 'mandatory';
    assert.equal(operacaoDoRegistro(registroDoRevisor({ importance }, { profile }) as RegistroDeMemoria),
      direta ? 'memory.write' : 'memory.submit', `${profile} ${importance}`);
  }

  // O item da página é uma lista válida, e o pedido dela confere com a chave do autor e com o hash pedido.
  const lista = { total: 1, items: [item] };
  assert.deepEqual(conferirLista(lista, { scope: 'team', personId: aprovacao.person_id }), lista);
  assert.deepEqual(conferirLista(lista, { scope: 'own', personId: envio.person_id }), lista);
  assert.equal(conferirLista(lista, { scope: 'own', personId: aprovacao.person_id }), null);
  assert.equal(conferirLista({ ...lista, extra: 1 }, { scope: 'team', personId: aprovacao.person_id }), null);
  const lido = conferirFormaDoPedidoLido({ received_at: item.received_at, status: 'pending', decision: null, request: envio, public_key: autor.publicKey })!;
  const pedido = { requestHash: item.request_hash, tenantId: envio.tenant_id, teamId: envio.team_id };
  assert.equal(pedidoLidoConfere(lido, pedido), true);
  assert.equal(pedidoLidoConfere(lido, { ...pedido, requestHash: hash }), false);
  assert.equal(pedidoLidoConfere(lido, { ...pedido, teamId: 'outro-time' }), false);
  assert.equal(pedidoLidoConfere({ ...lido, public_key: revisor.publicKey }, pedido), false);
  // Outra máquina assina o mesmo pedido: a assinatura confere com a chave dela, e a chave não é a da máquina do pedido.
  const deOutraMaquina = { ...lido, public_key: revisor.publicKey, request: assinar(envio, revisor.maquina.chave) as typeof lido.request };
  assert.deepEqual(conferirPedido(deOutraMaquina.request, revisor.publicKey), deOutraMaquina.request);
  assert.equal(pedidoLidoConfere(deOutraMaquina, pedido), false);
  assert.equal(pedidoLidoConfere({ ...lido, request: { ...lido.request, signature: aprovacao.signature } }, pedido), false);
});

test('RM121F5-CONTRATO formas: campo a mais, a menos ou fora da forma é recusado antes de assinar e ao conferir, em cada operação', () => {
  const evidencia = aprovacao.payload.evidence as Valor;
  const motivo = (reason: unknown) => ({ request_hash: hash, reason });
  const comEvidencia = (mudancas: Valor) => ({ request_hash: hash, evidence: { ...evidencia, ...mudancas } });
  const FORA: Record<string, [string, unknown][]> = {
    'review.list': [['scope desconhecido', { scope: 'all' }], ['scope nulo', { scope: null }], ['lista', ['team']], ['nulo', null]],
    'review.read': [['hash curto', { request_hash: hash.slice(1) }], ['hash em maiúsculas', { request_hash: hash.toUpperCase() }], ['nulo', null]],
    'review.approve': [
      ['hash curto', { request_hash: hash.slice(1), evidence: null }], ['evidência em texto', { request_hash: hash, evidence: 'x' }],
      ...Object.keys(evidencia).map((campo): [string, unknown] => [`evidência sem ${campo}`, { request_hash: hash, evidence: sem(evidencia, campo) }]),
      ['evidência com campo a mais', comEvidencia({ extra: 'x' })], ['forja desconhecida', comEvidencia({ forge: 'outra' })],
      ['host em maiúsculas', comEvidencia({ host: 'GitHub.com' })], ['id zero', comEvidencia({ id: 0 })], ['id em texto', comEvidencia({ id: '42' })],
      ['endpoint de comentário', comEvidencia({ endpoint: 'repos/empresa-exemplo/rede/issues/comments/42' })],
      ['endpoint com barra no fim', comEvidencia({ endpoint: `${evidencia.endpoint}/` })],
      ['commit curto', comEvidencia({ commit: evidencia.commit.slice(1) })], ['conta sem forja', comEvidencia({ merged_by: '9000000000000002' })],
      ['conta acima do inteiro seguro', comEvidencia({ merged_by: 'github:github.com/9007199254740992' })],
      ['sha256 curto', comEvidencia({ sha256: evidencia.sha256.slice(1) })],
    ],
    'review.refuse': [['hash curto', { ...motivo('x'), request_hash: hash.slice(1) }], ['motivo vazio', motivo('')],
      ['motivo com 501 caracteres', motivo('é'.repeat(501))], ['motivo só com espaço', motivo(' \t\n ')], ['motivo nulo', motivo(null)]],
    'memory.write': [],
    'profile.change': [['perfil desconhecido', { person_id: envio.person_id, profile: 'admin' }],
      ['pessoa sem forja', { person_id: '42', profile: 'reader' }],
      ['pessoa acima do inteiro seguro', { person_id: 'github:github.com/9007199254740992', profile: 'reader' }]],
  };
  assert.deepEqual(Object.keys(FORA), Object.keys(PAYLOADS));
  for (const [operacao, payload] of Object.entries(PAYLOADS)) {
    if (operacao === 'memory.write') continue;
    const valido = montar(operacao, payload) as Valor;
    const casos: [string, unknown][] = [['campo a mais', { ...payload, extra: 'x' }],
      ...Object.keys(payload).map((campo): [string, unknown] => [`sem ${campo}`, sem(payload, campo)]), ...FORA[operacao]];
    for (const [nome, errado] of casos) {
      assert.throws(() => montar(operacao, errado), foraDaForma, `${operacao}: ${nome}`);
      assert.throws(() => conferirPedido(assinar({ ...valido, payload: errado }, revisor.maquina.chave), revisor.publicKey), foraDaForma,
        `${operacao}: ${nome}, assinado`);
    }
    assert.deepEqual(conferirPedido(assinar(sem(valido, 'signature'), revisor.maquina.chave), revisor.publicKey), valido, operacao);
  }
  for (const reason of ['x', 'é'.repeat(500), '🙂'.repeat(500), ' x ']) assert.deepEqual(montar('review.refuse', motivo(reason)).payload, motivo(reason));
  assert.throws(() => montar('review.refuse', motivo(`a${String.fromCharCode(0)}`)), recusa('memory.identity.text-invalid'));

  // `memory.write` leva o registro da F1, com as recusas dela, e só no nome de quem assina.
  const gravado = montar('memory.write', registroDoRevisor()) as Valor;
  for (const payload of [null, 'x', []]) assert.throws(() => conferirFormaDoPedido({ ...gravado, payload }), foraDaForma);
  assert.throws(() => conferirFormaDoPedido({ ...gravado, extra: 'x' }), foraDaForma);
  assert.throws(() => montar('memory.write', { ...registroDoRevisor(), extra: 'x' }), recusa('memory.record.invalid'));
  assert.throws(() => montar('memory.write', sem(registroDoRevisor(), 'importance')), recusa('memory.record.importance-missing'));
  assert.throws(() => montar('memory.write', registroDoRevisor({ context: { kind: 'component', id: 'outro' } })), recusa('memory.record.context-not-in-catalog'));
  const outroAutor = recusa('memory.identity.author-mismatch');
  for (const deOutro of [{ person_id: envio.person_id }, { machine_id: envio.machine_id }]) {
    const registro = registroDoRevisor({}, deOutro);
    assert.throws(() => montar('memory.write', registro), outroAutor, JSON.stringify(deOutro));
    assert.throws(() => conferirPedido(assinar({ ...gravado, payload: registro }, revisor.maquina.chave), revisor.publicKey), outroAutor);
  }
  assert.deepEqual(conferirPedido(gravado, revisor.publicKey), gravado);

  // Uma operação não aceita o `payload` de outra, e a que não existe continua desconhecida.
  for (const operation of Object.keys(PAYLOADS).filter((o) => o !== 'review.list' && o !== 'memory.write')) {
    assert.throws(() => conferirFormaDoPedido({ ...montar(operation, PAYLOADS[operation]), payload: PAYLOADS['review.list'] }), foraDaForma, operation);
  }
  assert.throws(() => conferirFormaDoPedido({ ...gravado, operation: 'memory.approve' }), recusa('memory.identity.operation-unsupported'));
});

function comMudancas(e: EstadoDaInstancia, m: Mudancas | null): EstadoDaInstancia {
  const { requests = [], decisions = [], memories = [], members = [] } = m ?? {};
  return {
    ...e, requests: [...e.requests, ...requests], decisions: [...e.decisions, ...decisions], memories: [...e.memories, ...memories],
    members: e.members.map((v) => members.find((n) => n.team_id === v.team_id && n.person_id === v.person_id) ?? v),
  };
}

/** As operações de cada recusa e os `result` de cada operação, lidos das tabelas da página. */
function tabelasDaPagina() {
  const nomes = (texto: string) => [...texto.matchAll(/`([a-z.]+)`/g)].map((m) => m[1]);
  const operacoes = Object.keys(PAYLOADS), quatro = operacoes.filter((o) => !['review.list', 'review.read'].includes(o));
  const recusas = [...pagina.matchAll(/^\| (\d+) \| `([a-z.*-]+)` \| ([^|]+) \|/gm)].map(([, ordem, motivo, quais]) => ({
    ordem: Number(ordem), motivo,
    operacoes: quais === 'As quatro que gravam' ? quatro
      : quais === 'Todas, menos `review.read`' ? operacoes.filter((o) => o !== 'review.read') : nomes(quais),
  }));
  const resultados = Object.fromEntries(operacoes.map((o) => {
    const linha = pagina.split('\n').find((l) => l.startsWith(`| \`${o}\` | `))!;
    return [o, nomes(linha.split('|').at(-2)!)];
  }));
  return { recusas, resultados };
}

test('RM121F5-CONTRATO corpus: o OrkMind falso dá a resposta e o estado de cada caso, e há caso para cada recusa e cada result da página', async () => {
  assert.equal(corpus.schema, schema.$id);
  assert.deepEqual(corpus.examples, { memory_submit: envio, review_item: item, pull_request_document: documento, review_approve: aprovacao, approve_response: resposta });
  for (const { seed, public_key, machine_id, name } of corpus.keys) {
    const { publicKey, maquina } = maquinaDaSemente(seed);
    assert.deepEqual([public_key, machine_id], [publicKey, maquina.machineId], name);
  }
  assert.deepEqual(corpus.keys.slice(0, 2).map((k) => [k.person_id, k.public_key]), [[envio.person_id, autor.publicKey], [aprovacao.person_id, revisor.publicKey]]);
  assert.deepEqual(corpus.instance.machines, corpus.keys.map(({ person_id, machine_id, public_key }) => ({ person_id, machine_id, public_key, revoked: false })));
  assert.equal(new Set(corpus.cases.map((c) => c.name)).size, corpus.cases.length);

  const agora = new Date(corpus.now), antes = structuredClone(corpus.instance);
  for (const c of corpus.cases) {
    const r = responderPelaInstancia(corpus.instance, c.request, agora);
    assert.deepEqual(r.resposta, c.response, c.name);
    assert.deepEqual(r.estado, comMudancas(antes, c.changes), c.name);
    assert.equal(r.codigo, c.response.state === 'ok' ? 0 : 1, c.name);
    const grava = c.response.state === 'ok' && !['listado', 'lido', 'igual'].includes(c.response.result);
    assert.equal(c.changes !== null, grava, c.name);
    // As respostas de leitura têm a forma que o `ork` aceita.
    const { schema: _, state: __, result, request_id: ___, request_hash: ____, ...campos } = c.response;
    if (result === 'listado') assert.deepEqual(conferirLista(campos, { scope: c.request.payload.scope, personId: c.request.person_id }), campos, c.name);
    if (result === 'lido') assert.deepEqual(conferirFormaDoPedidoLido(campos), campos, c.name);
  }
  assert.deepEqual(corpus.instance, antes);

  // Cada recusa da ordem 15 à 26 tem um caso em cada operação que ela vale, e nenhum motivo de fora da página aparece.
  const { recusas, resultados } = tabelasDaPagina();
  assert.deepEqual(recusas.map((r) => r.ordem), Array.from({ length: 12 }, (_, i) => i + 15));
  const daRecusa = (motivo: string, m: string) => motivo.endsWith('.*') ? m.startsWith(motivo.slice(0, -1)) : m === motivo;
  const recusados = corpus.cases.filter((c) => c.response.state === 'refused');
  for (const { ordem, motivo, operacoes } of recusas) {
    const comCaso = new Set(recusados.filter((c) => daRecusa(motivo, c.response.error)).map((c) => c.request.operation));
    assert.deepEqual([...comCaso].sort(), [...operacoes].sort(), `ordem ${ordem}`);
  }
  assert.deepEqual([...new Set(recusados.map((c) => c.response.error).filter((m) => !recusas.some((r) => daRecusa(r.motivo, m))))],
    ['memory.identity.signature-invalid']);
  for (const [operacao, esperados] of Object.entries(resultados)) {
    const vistos = new Set(corpus.cases.filter((c) => c.request.operation === operacao && c.response.state === 'ok').map((c) => c.response.result));
    assert.deepEqual([...vistos].sort(), [...esperados].sort(), operacao);
  }

  // Com 51 pedidos, a lista traz 50 e o total: os mais antigos em `team` e os mais novos em `own`.
  const muitos = { ...antes, decisions: [], memories: [], requests: Array.from({ length: 51 }, (_, i) => ({
    request_hash: String(i).padStart(64, '0'), received_at: `2026-12-29T12:00:${String(Math.floor(i / 2)).padStart(2, '0')}Z`, request: envio,
  })) };
  const hashes = muitos.requests.map((g) => g.request_hash);
  const listar = (scope: string, quem: ReturnType<typeof maquinaDe>, base: Valor) => responderPelaInstancia(muitos,
    montarPedido({ ...cabecalho(base, quem), operacao: 'review.list', payload: { scope } } as DadosDoPedido), agora).resposta;
  const doTime = listar('team', revisor, aprovacao), proprios = listar('own', autor, envio);
  assert.deepEqual([doTime.total, doTime.items.map((i: Valor) => i.request_hash)], [51, hashes.slice(0, 50)]);
  assert.deepEqual([proprios.total, proprios.items.map((i: Valor) => i.request_hash)], [51, hashes.slice(1).reverse()]);

  // O mesmo estado pelo executável, que o `ork` chama: um processo por pedido, com o estado no arquivo.
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f5-')));
  try {
    const orkmind = criarOrkmindDeTeste(pasta);
    const chamar = (pedido: Valor) => {
      const r = spawnSync(orkmind.caminho, ['team-memory', 'request'], { input: JSON.stringify(pedido), encoding: 'utf8' });
      return { saida: r.stdout, codigo: r.status };
    };
    // Sem estado, a resposta é a da F3, que não conhece a revisão.
    assert.equal(JSON.parse(chamar(envio).saida).result, 'recebido');
    const vazio = { ...antes, requests: [], decisions: [], memories: [] };
    orkmind.gravarEstado(vazio);
    assert.equal(JSON.parse(chamar(envio).saida).result, 'recebido');
    assert.deepEqual(orkmind.estado().requests.map((g) => [g.request_hash, g.request]), [[item.request_hash, envio]]);
    assert.deepEqual(orkmind.estado().memories, []);
    const recusado = chamar({ ...aprovacao, payload: { ...aprovacao.payload, evidence: null } });
    assert.deepEqual([JSON.parse(recusado.saida).error, recusado.codigo], ['memory.identity.signature-invalid', 1]);

    // A decisão gravada cuja resposta se perde, de três jeitos. O reenvio dá `igual`, e a leitura, o estado novo.
    const recebido = orkmind.estado(), lida = montar('review.read', { request_hash: item.request_hash });
    for (const [reacao, saida, codigo] of [
      [{ faz: 'guarda-e-cai' }, '', 1], [{ faz: 'guarda-e-responde', texto: 'nada\n', codigo: 0 }, 'nada\n', 0], [{ faz: 'guarda-e-cala' }, '', null],
    ] as const) {
      orkmind.gravarEstado(recebido);
      orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'review.approve': reacao } });
      // O processo calado não termina sozinho: ele é esperado pelo arquivo que deixa depois de gravar.
      if (reacao.faz === 'guarda-e-cala') {
        const filho = spawn(orkmind.caminho, ['team-memory', 'request'], { stdio: ['pipe', 'ignore', 'ignore'] });
        const fim = new Promise((resolver) => filho.once('exit', (_, sinal) => resolver(sinal)));
        filho.stdin.end(JSON.stringify(aprovacao));
        while (orkmind.calados().length === 0 && filho.exitCode === null) await new Promise((r) => setTimeout(r, 10));
        assert.deepEqual(orkmind.calados(), [filho.pid]);
        filho.kill('SIGKILL');
        assert.equal(await fim, 'SIGKILL');
      } else assert.deepEqual(chamar(aprovacao), { saida, codigo });
      assert.deepEqual(orkmind.estado().memories, [{ request_hash: item.request_hash, record: envio.payload }], reacao.faz);
      const { status, decision } = JSON.parse(chamar(lida).saida);
      assert.deepEqual([status, decision.person_id, decision.evidence], ['approved', aprovacao.person_id, aprovacao.payload.evidence]);
      orkmind.reagir({ padrao: { faz: 'atende' } });
      assert.equal(JSON.parse(chamar(aprovacao).saida).result, 'igual');
    }

    // Decisões ao mesmo tempo sobre o mesmo pedido: vale uma, e as outras são recusadas.
    orkmind.gravarEstado(recebido);
    const decisoes = [aprovacao, ...['a', 'b', 'c'].map((reason, i) => montarPedido({
      ...doRevisor, requestId: `66666666-6666-4666-8666-66666666666${i}`, operacao: 'review.refuse', payload: { request_hash: item.request_hash, reason },
    }))];
    const respostas = await Promise.all(decisoes.map((d) => new Promise<Valor>((resolver, rejeitar) => {
      const filho = spawn(orkmind.caminho, ['team-memory', 'request'], { stdio: ['pipe', 'pipe', 'ignore'] });
      let saida = '';
      filho.stdout.setEncoding('utf8').on('data', (t: string) => { saida += t; });
      filho.once('error', rejeitar).once('close', () => { try { resolver(JSON.parse(saida)); } catch (e) { rejeitar(e); } });
      filho.stdin.end(JSON.stringify(d));
    })));
    assert.deepEqual(respostas.map((r) => r.error ?? 'aceita').sort(), ['aceita', ...Array(3).fill('memory.review.already-decided')]);
    assert.equal(orkmind.estado().decisions.length, 1);
    assert.equal(orkmind.estado().requests.length, 2);
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

/** Um `orkmind` de teste com o destino e a conexão dele, que é montada na execução. */
function comTransporte(executar: (t: {
  senha: string; conexao: string; orkmind: ReturnType<typeof criarOrkmindDeTeste>;
  /** Envia o pedido pelo transporte do produto. Com `texto`, essa é a saída do `orkmind`. */
  enviar(pedido: Valor, texto?: string): ReturnType<typeof enviarAoOrkmind>;
}) => void): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f5-')));
  try {
    const senha = `s-${randomUUID()}`, conexao = `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time`;
    const segredo = path.join(pasta, '.orkastery', 'segredos', 'time-exemplo');
    fs.mkdirSync(path.dirname(segredo), { recursive: true, mode: 0o700 });
    fs.writeFileSync(segredo, `${conexao}\n`, { mode: 0o600 });
    const orkmind = criarOrkmindDeTeste(pasta);
    const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
    executar({ senha, conexao, orkmind, enviar: (pedido, texto) => {
      if (texto !== undefined) orkmind.reagir({ padrao: { faz: 'responde', texto, codigo: 0 } });
      return enviarAoOrkmind(Buffer.from(canonical(pedido)), destino, { env: { HOME: pasta, PATH: process.env.PATH } });
    } });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

test('RM121F5-CONTRATO respostas: a lista e o pedido lido saem do transporte só na forma da página e no limite de tamanho, e nada da resposta recusada aparece', () => comTransporte(({ senha, conexao, orkmind, enviar }) => {
  const invalida = { tipo: 'falha', motivo: 'memory.transport.invalid' };
  const aceite = (pedido: Valor, result: string, campos: Valor = {}): Valor =>
    ({ ...resposta, result, request_id: pedido.request_id, request_hash: hashDoPedido(pedido), ...campos });
  const linha = (v: Valor): string => `${JSON.stringify(v)}\n`;
  const doTime = montar('review.list', { scope: 'team' }), proprios = montar('review.list', { scope: 'own' });
  const leitura = montar('review.read', { request_hash: item.request_hash });
  const listada = (pedido: Valor, total: number, items: unknown) => enviar(pedido, linha(aceite(pedido, 'listado', { total, items })));
  const comLista = (total: number, items: Valor[]) => ({ tipo: 'ok', resultado: 'listado', perfil: null, lista: { total, items } });

  // Todo aceite do corpus nas seis operações passa, com o conteúdo inteiro e sem perfil.
  for (const c of corpus.cases.filter((x) => x.response.state === 'ok' && Object.hasOwn(PAYLOADS, x.request.operation))) {
    const { schema: _, state: __, result, request_id: ___, request_hash: ____, ...campos } = c.response;
    const conteudo = result === 'listado' ? { lista: campos } : result === 'lido' ? { lido: campos } : {};
    assert.deepEqual(enviar(c.request, linha(c.response)), { tipo: 'ok', resultado: result, perfil: null, ...conteudo }, c.name);
  }

  // A lista: vazia, com 1, com 50 e com mais pedidos do que os itens que vieram.
  const itens = Array.from({ length: 51 }, (_, i) => ({ ...item, request_hash: String(i).padStart(64, '0') }));
  for (const [total, quantos] of [[0, 0], [1, 1], [50, 50], [51, 50]]) {
    assert.deepEqual(listada(doTime, total, itens.slice(0, quantos)), comLista(total, itens.slice(0, quantos)), `${quantos} de ${total}`);
  }

  // O pedido nos três estados, na lista da própria pessoa e na leitura.
  const decisao = { person_id: aprovacao.person_id, decided_at: aprovacao.created_at, reason: null, evidence: aprovacao.payload.evidence };
  const recusada = { ...decisao, reason: 'Já existe uma memória com este texto.', evidence: null };
  const lido = { received_at: item.received_at, status: 'pending', decision: null, request: envio, public_key: autor.publicKey };
  const meu = { ...item, person_id: aprovacao.person_id };
  const ler = (campos: Valor) => enviar(leitura, linha(aceite(leitura, 'lido', campos)));
  for (const estado of [{ status: 'pending', decision: null }, { status: 'approved', decision: decisao }, { status: 'refused', decision: recusada }]) {
    assert.deepEqual(listada(proprios, 1, [{ ...meu, ...estado }]), comLista(1, [{ ...meu, ...estado }]), estado.status);
    assert.deepEqual(ler({ ...lido, ...estado }), { tipo: 'ok', resultado: 'lido', perfil: null, lido: { ...lido, ...estado } }, estado.status);
  }

  // Fora da forma, a volta é só o motivo. O que as duas leituras têm em comum é provado nas duas.
  const situacoes: [string, Valor][] = [
    ['estado desconhecido', { status: 'waiting' }], ['decisão em pending', { decision: recusada }],
    ['aprovado sem decisão', { status: 'approved' }], ['recusado sem motivo', { status: 'refused', decision: { ...recusada, reason: null } }],
    ['aprovado com motivo', { status: 'approved', decision: { ...decisao, reason: 'x' } }],
    ['decisão com campo a mais', { status: 'approved', decision: { ...decisao, extra: 'x' } }],
    ['decisão sem a data', { status: 'approved', decision: sem(decisao, 'decided_at') }],
    ['data que não existe', { received_at: '2026-02-30T12:00:00Z' }], ['data com milésimos', { received_at: '2026-12-29T12:00:05.000Z' }],
  ];
  const daLista: [string, Valor][] = [
    ['51 itens', { total: 51, items: itens }], ['total menor que os itens', { total: 1, items: itens.slice(0, 2) }],
    ['total em texto', { total: '1', items: [meu] }], ['itens nulos', { total: 0, items: null }], ['pedido repetido', { total: 2, items: [meu, meu] }],
    ['sem total', { items: [meu] }], ['sem itens', { total: 1 }], ['campo a mais', { total: 1, items: [meu], extra: 'x' }],
    ['perfil a mais', { total: 1, items: [meu], profile: 'leadership' }], ['item de outra pessoa', { total: 1, items: [item] }],
    ['item com o conteúdo', { total: 1, items: [{ ...meu, content: envio.payload.content }] }],
    ...Object.keys(item).map((campo): [string, Valor] => [`item sem ${campo}`, { total: 1, items: [sem(meu, campo)] }]),
    ...situacoes.map(([nome, m]): [string, Valor] => [nome, { total: 1, items: [{ ...meu, ...m }] }]),
  ];
  for (const [nome, campos] of daLista) assert.deepEqual(enviar(proprios, linha(aceite(proprios, 'listado', campos))), invalida, `lista: ${nome}`);
  assert.deepEqual(listada(doTime, 1, [{ ...item, status: 'approved', decision: decisao }]), invalida, 'pedido decidido na lista do time');
  const doPedido: [string, Valor][] = [
    ['campo a mais', { ...lido, extra: 'x' }], ['perfil a mais', { ...lido, profile: 'leadership' }],
    ...Object.keys(lido).map((campo): [string, Valor] => [`sem ${campo}`, sem(lido, campo)]),
    ['chave curta', { ...lido, public_key: autor.publicKey.slice(4) }], ['pedido que não é de memória', { ...lido, request: aprovacao }],
    ['pedido sem assinatura', { ...lido, request: sem(envio, 'signature') }],
    ['registro sem conteúdo', { ...lido, request: { ...envio, payload: sem(envio.payload, 'content') } }],
    ['registro com campo a mais', { ...lido, request: { ...envio, payload: { ...envio.payload, extra: 'x' } } }],
    ...situacoes.map(([nome, m]): [string, Valor] => [nome, { ...lido, ...m }]),
  ];
  for (const [nome, campos] of doPedido) assert.deepEqual(ler(campos), invalida, `leitura: ${nome}`);

  // O `result` é o da operação, e as que gravam não trazem mais nada.
  assert.deepEqual(enviar(doTime, linha(aceite(doTime, 'lido', { total: 0, items: [] }))), invalida);
  assert.deepEqual(enviar(leitura, linha(aceite(leitura, 'listado', lido))), invalida);
  for (const [operacao, result] of [['review.approve', 'aprovado'], ['review.refuse', 'recusado'], ['memory.write', 'gravado'], ['profile.change', 'atualizado']]) {
    const pedido = montar(operacao, PAYLOADS[operacao]);
    for (const aceito of [result, 'igual']) {
      assert.deepEqual(enviar(pedido, linha(aceite(pedido, aceito))), { tipo: 'ok', resultado: aceito, perfil: null }, `${operacao} ${aceito}`);
    }
    assert.deepEqual(enviar(pedido, linha(aceite(pedido, 'recebido'))), invalida, operacao);
    assert.deepEqual(enviar(pedido, linha(aceite(pedido, result, { profile: 'leadership' }))), invalida, operacao);
  }

  // O tamanho conta a linha inteira, com a quebra. O espaço no fim do JSON não muda o valor.
  const comTamanho = (v: Valor, tamanho: number): string => {
    const texto = JSON.stringify(v);
    return `${texto}${' '.repeat(tamanho - Buffer.byteLength(texto) - 1)}\n`;
  };
  const vazia = aceite(doTime, 'listado', { total: 0, items: [] }), inteiro = aceite(leitura, 'lido', lido);
  const aprovado = montar('review.approve', aprovacao.payload);
  for (const [pedido, valor, limite, esperado] of [
    [doTime, vazia, 1_048_576, comLista(0, [])], [leitura, inteiro, 1_048_576, { tipo: 'ok', resultado: 'lido', perfil: null, lido }],
    [aprovado, aceite(aprovado, 'aprovado'), 64 * 1024, { tipo: 'ok', resultado: 'aprovado', perfil: null }],
  ] as const) {
    assert.deepEqual(enviar(pedido, comTamanho(valor, limite)), esperado, `${pedido.operation}: ${limite}`);
    assert.deepEqual(enviar(pedido, comTamanho(valor, limite + 1)), invalida, `${pedido.operation}: ${limite + 1}`);
  }

  // Um trecho da conexão em qualquer item recusa a resposta inteira.
  const comTitulo = (title: string) => [itens[0], { ...itens[1], title }];
  for (const trecho of [senha, conexao]) {
    assert.deepEqual(listada(doTime, 2, comTitulo(trecho)), { tipo: 'falha', motivo: 'memory.transport.secret' });
    assert.deepEqual(ler({ ...lido, request: { ...envio, payload: { ...envio.payload, content: `erro em ${trecho}` } } }),
      { tipo: 'falha', motivo: 'memory.transport.secret' });
  }
  assert.deepEqual(listada(doTime, 2, comTitulo('nada')), comLista(2, comTitulo('nada')));

  // A recusa da instância chega como veio, e a resposta de verdade da instância de teste também.
  orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.profile-forbidden' } });
  assert.deepEqual(enviar(doTime), { tipo: 'recusa', motivo: 'memory.access.profile-forbidden' });
  orkmind.reagir({ padrao: { faz: 'atende' } });
  orkmind.gravarEstado({ ...corpus.instance, requests: [], decisions: [], memories: [] });
  assert.equal(enviar(envio).tipo, 'ok');
  const { received_at } = orkmind.estado().requests[0];
  assert.deepEqual(enviar(doTime), comLista(1, [{ ...item, received_at }]));
  assert.deepEqual(enviar(leitura), { tipo: 'ok', resultado: 'lido', perfil: null, lido: { ...lido, received_at } });
}));

/** Uma casa com a fila do time, em que a mesma pessoa tem envios de Builder e gravações diretas de Arquiteto. */
interface FilaDaRevisao {
  casa: CasaDaMarcacao;
  /** Põe um envio na fila, depois dos que já estão nela. */
  enfileirar(operacao: PedidoDeMemoria['operation'], mudancas?: Partial<EstadoDoItem>): PedidoDeMemoria;
  /** Uma rodada: o motivo e o resultado de cada tentativa, na ordem, e quantos ficaram sem envio. */
  rodada(): { tentativas: [requestId: string, motivo: string | null, resultado: string | null][]; semEnvio: number };
  /** O orkmind e a instância passam a ter a revisão, com a pessoa neste perfil. */
  atualizar(perfil: string): void;
  estado(pedido: PedidoDeMemoria): EstadoDoItem | null | undefined;
  ids(): string[];
  /** O que a pessoa lê num envio que falha: o motivo com a mensagem e a próxima ação. */
  lidoAoReenviar(pedido: PedidoDeMemoria, locale: 'pt-BR' | 'en'): string;
}
const MINUTO = 60_000;
const comFila = (executar: (fila: FilaDaRevisao) => void): Promise<void> => comCasaDaMarcacao((casa) => {
  const { env, relogio, orkmind, destino } = casa, chaveDaMaquina = lerChaveDaMaquina(env);
  const pessoa = personIdDaInscricao(destino.inscricaoId, env), context = { kind: 'system', id: 'sistema-exemplo' };
  let feitos = 0;
  executar({
    casa, estado: (pedido) => lerItem(pedido.request_id, env)?.estado, ids: () => listarFila(env).map((i) => i.requestId),
    enfileirar: (operacao, mudancas) => {
      const requestId = randomUUID(), profile = operacao === 'memory.write' ? 'architect' : 'builder';
      const pedido = montarPedido({
        requestId, tenantId: destino.tenantId, teamId: destino.timeId, personId: pessoa, maquina: chaveDaMaquina,
        hora: new Date(relogio().getTime() + 1000 * feitos++), operacao, catalogo: CATALOGO,
        registro: { ...envio.payload, id: requestId, importance: 'important', context, layer_tags: [{ layer: 'architecture', context }],
          author: { person_id: pessoa, machine_id: chaveDaMaquina.machineId, profile } },
      }) as PedidoDeMemoria;
      gravarPedido(pedido, env);
      if (mudancas) {
        gravarEstado(requestId, { tentativas: 1, ultimoMotivo: 'memory.transport.timeout', ultimaTentativaEm: relogio().toISOString(),
          proximaTentativaEm: null, incerta: false, esperaBuilder: false, substituto: null, ...mudancas }, env);
      }
      return pedido;
    },
    rodada: () => {
      const { tentativas, semEnvio } = entregarFila({ env, relogio });
      return { tentativas: tentativas.map((r) => [r.requestId, r.motivo, r.resultado]), semEnvio };
    },
    atualizar: (perfil) => {
      orkmind.reagir({ padrao: { faz: 'atende' } });
      orkmind.gravarEstado({
        tenant_id: destino.tenantId, catalog: CATALOGO, requests: [], decisions: [], memories: [],
        members: [{ team_id: destino.timeId, person_id: pessoa, profile: perfil, active: true }],
        machines: [{ person_id: pessoa, machine_id: chaveDaMaquina.machineId, public_key: chavePublicaDaMaquina(chaveDaMaquina.chave), revoked: false }],
      });
    },
    lidoAoReenviar: (pedido, locale) => {
      const { codigo, stderr } = executarCliDoTime('reenviar', [pedido.request_id], {}, locale, env, { relogio });
      assert.equal(codigo, 1, stderr);
      return stderr;
    },
  });
});
const LINGUAS = ['pt-BR', 'en'] as const;
/** Os comandos citados num texto, que são os mesmos nas duas línguas. */
const comandos = (texto: string): string[] => [...texto.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

test('RM121F5-CONTRATO recusas: as recusas 15 a 26 seguem a página, têm texto nas duas línguas e deixam a gravação direta na fila à espera do builder', () => comFila((f) => {
  const { recusas } = tabelasDaPagina(), { env, relogio, orkmind, destino } = f.casa;
  assert.equal(recusas.length, 12);
  assert.deepEqual(RECUSAS_DA_REVISAO.map((r) => [r.ordem, r.motivo]), recusas.map((r) => [r.ordem, r.motivo]));
  // Na família do registro, um motivo por regra da F1.
  const doRegistro = Object.keys(textosDoEnvio('pt-BR').daMarcacao).filter((m) => m.startsWith('memory.record.'));
  assert.equal(doRegistro.length, 13);
  const motivos = (motivo: string) => motivo === 'memory.record.*' ? doRegistro : [motivo];

  for (const motivo of recusas.flatMap((r) => motivos(r.motivo))) {
    const [pt, en] = LINGUAS.map((locale) => (textosDoEnvio(locale).motivos as Record<string, { mensagem: string; acao: string }>)[motivo]);
    assert.ok(pt?.mensagem && pt.acao && en?.mensagem && en.acao, motivo);
    assert.ok(pt.mensagem !== en.mensagem && pt.acao !== en.acao, motivo);
    assert.deepEqual(comandos(pt.acao), comandos(en.acao), motivo);
    assert.doesNotMatch([pt.mensagem, pt.acao, en.mensagem, en.acao].join(), /[\u2013\u2014]/, motivo);
    if (['memory.access.profile-forbidden', 'memory.identity.profile-mismatch'].includes(motivo)) {
      assert.deepEqual(comandos(pt.acao), ['ork memory time conferir', 'ork memory time refazer <request_id>'], motivo);
    }
  }

  // Cada recusa que `memory.write` pode receber. A incerteza de uma tentativa anterior acaba, porque nada foi gravado.
  const daDireta = recusas.filter((r) => r.operacoes.includes('memory.write')).flatMap((r) => motivos(r.motivo));
  assert.equal(daDireta.length, 6 + 13);
  for (const motivo of daDireta) {
    orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'memory.write': { faz: 'recusa', motivo } } });
    const direta = f.enfileirar('memory.write', { incerta: true, ultimaTentativaEm: null }), revisao = f.enfileirar('memory.submit', { incerta: true });
    assert.deepEqual(f.rodada(), { semEnvio: 0, tentativas: [[direta.request_id, motivo, null], [revisao.request_id, null, 'recebido']] }, motivo);
    assert.deepEqual(f.ids(), [direta.request_id], motivo);
    assert.deepEqual(f.estado(direta), { tentativas: 2, ultimoMotivo: motivo, ultimaTentativaEm: relogio().toISOString(), proximaTentativaEm: null,
      incerta: false, esperaBuilder: true, substituto: null }, motivo);
    f.casa.andar(30 * 24 * 60 * MINUTO);
    assert.deepEqual(f.rodada(), { tentativas: [], semEnvio: 0 }, motivo);
    for (const locale of LINGUAS) {
      const t = textosDoEnvio(locale), { mensagem, acao } = t.motivos[motivo as keyof typeof t.motivos];
      assert.equal(f.lidoAoReenviar(direta, locale), `${motivo}: ${mensagem}\n${t.acao}: ${acao}\n`);
    }
    executarCliDoTime('descartar', [direta.request_id], { confirmar: true }, 'pt-BR', env, { relogio });
    assert.deepEqual(f.ids(), [], motivo);
  }

  // Motivo que o `ork` não conhece, mesmo de família parecida: sem nova tentativa sozinha, e a entrega continua incerta.
  for (const motivo of ['memory.review.novo', 'memory.member.novo', 'memory.access.novo', 'memory.novo.motivo']) {
    assert.deepEqual(efeitoDaRecusa(motivo, 'memory.write'), { fila: 'espera-o-builder', marca: 'fica', rodada: 'segue' }, motivo);
    orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
    const direta = f.enfileirar('memory.write');
    f.rodada();
    assert.deepEqual([f.estado(direta)?.esperaBuilder, f.estado(direta)?.proximaTentativaEm, f.estado(direta)?.incerta], [true, null, true], motivo);
    executarCliDoTime('descartar', [direta.request_id], { confirmar: true }, 'pt-BR', env, { relogio });
  }

  // A recusa da própria instância, com o próximo passo que o texto pede. O par que passa é o de quem ainda é Arquiteto.
  f.atualizar('builder');
  const recusada = f.enfileirar('memory.write');
  assert.deepEqual(f.rodada().tentativas, [[recusada.request_id, 'memory.access.profile-forbidden', null]]);
  conferirIdentidade(destino, { env, relogio });
  assert.equal(executarCliDoTime('refazer', [recusada.request_id], {}, 'pt-BR', env, { relogio }).codigo, 0);
  assert.deepEqual(f.rodada().tentativas.map(([, motivo, resultado]) => [motivo, resultado]), [[null, 'recebido']]);
  assert.deepEqual([f.ids(), orkmind.estado().memories], [[], []]);
  f.atualizar('architect');
  const aceita = f.enfileirar('memory.write');
  assert.deepEqual(f.rodada().tentativas, [[aceita.request_id, null, 'gravado']]);
  assert.deepEqual([f.ids(), orkmind.estado().memories.length], [[], 1]);
}));

test('RM121F5-CONTRATO antiga: com um orkmind sem a revisão, o envio de Builder é entregue, e a gravação direta fica na fila e pede a atualização', () => comFila((f) => {
  const { env, relogio, orkmind } = f.casa, motivo = 'memory.identity.operation-unsupported';
  orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'memory.write': { faz: 'recusa', motivo } } });
  const direta = f.enfileirar('memory.write'), revisao = f.enfileirar('memory.submit');
  assert.deepEqual(f.rodada(), { semEnvio: 0, tentativas: [[direta.request_id, motivo, null], [revisao.request_id, null, 'recebido']] });
  assert.deepEqual(f.ids(), [direta.request_id]);
  assert.deepEqual([f.estado(direta)?.esperaBuilder, f.estado(direta)?.incerta], [true, false]);
  const [pt, en] = LINGUAS.map((locale) => f.lidoAoReenviar(direta, locale));
  assert.match(pt, /`orkmind` desta máquina.*\nAção: atualize o `orkmind`/);
  assert.match(en, /`orkmind` on this machine.*\nAction: update `orkmind`/);
  assert.deepEqual(lerItem(direta.request_id, env)?.pedido, direta);

  // Depois da atualização, os mesmos bytes entram com o comando que o texto diz.
  f.atualizar('architect');
  assert.equal(reenviarItem(direta.request_id, { env, relogio }).resultado, 'gravado');
  assert.deepEqual([f.ids(), orkmind.estado().requests.map((g) => g.request)], [[], [direta]]);
}));

test('RM121F5-CONTRATO semdeclare: com a instância sem declare, duas gravações diretas não param o envio de Builder, e saem sozinhas depois dele', () => comFila((f) => {
  const { relogio, orkmind, andar } = f.casa, motivo = 'memory.instance.undeclared';
  orkmind.reagir({ padrao: { faz: 'atende' }, porOperacao: { 'memory.write': { faz: 'recusa', motivo } } });
  // A segunda já podia ter chegado antes: isso esta recusa não desfaz.
  const diretas = [f.enfileirar('memory.write', { tentativas: 0 }), f.enfileirar('memory.write', { tentativas: 0, incerta: true })];
  const revisao = f.enfileirar('memory.submit', { tentativas: 0 });
  assert.deepEqual(f.rodada(), { semEnvio: 0,
    tentativas: [...diretas.map((d) => [d.request_id, motivo, null]), [revisao.request_id, null, 'recebido']] });
  assert.deepEqual(f.ids(), diretas.map((d) => d.request_id));
  diretas.forEach((d, i) => assert.deepEqual(f.estado(d), { tentativas: 1, ultimoMotivo: motivo, ultimaTentativaEm: relogio().toISOString(),
    proximaTentativaEm: new Date(relogio().getTime() + MINUTO).toISOString(), incerta: i === 1, esperaBuilder: false, substituto: null }));
  const [pt, en] = LINGUAS.map((locale) => f.lidoAoReenviar(diretas[0], locale));
  assert.match(pt, /\nAção: peça ao operador do time que rode `declare`/);
  assert.match(en, /\nAction: ask the team operator to run `declare`/);

  // Depois do `declare`, elas saem na hora marcada, sem comando do builder.
  f.atualizar('architect');
  andar(2 * MINUTO);
  assert.deepEqual(f.rodada().tentativas.map(([, m, resultado]) => [m, resultado]), [[null, 'gravado'], [null, 'gravado']]);
  assert.deepEqual([f.ids(), orkmind.estado().memories.length], [[], 2]);

  // Em `memory.submit`, o mesmo motivo continua sendo falha da instância: a segunda seguida para a rodada.
  orkmind.reagir({ padrao: { faz: 'recusa', motivo } });
  const envios = [1, 2, 3].map(() => f.enfileirar('memory.submit'));
  assert.deepEqual(f.rodada(), { semEnvio: 1, tentativas: envios.slice(0, 2).map((p) => [p.request_id, motivo, null]) });
  assert.deepEqual([f.estado(envios[0])?.incerta, f.estado(envios[0])?.esperaBuilder], [true, false]);
}));
