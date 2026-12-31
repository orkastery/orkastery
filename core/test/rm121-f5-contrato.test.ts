/**
 * RM-121 F5: as seis operações da revisão no contrato de identidade. Os exemplos são os da página do contrato.
 * Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KeyObject, createPrivateKey, sign } from 'node:crypto';
import { canonical, digest, matchesSchema } from '../src/company-brain-contract';
import {
  DadosDoPedido, OPERACOES_DO_PEDIDO, chavePublicaDaMaquina, conferirFormaDoPedido, conferirPedido, hashDoPedido,
  machineIdDaChavePublica, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { IMPORTANCIAS, PERFIS_DO_TIME, RegistroDeMemoria } from '../src/team-memory-contract';
import {
  BRANCH_DAS_MEMORIAS, arquivoDoPr, branchDoPr, conferirFormaDoPedidoLido, conferirLista, documentoDoPr, evidenciaDoMerge,
  operacaoDoRegistro, pedidoLidoConfere, textoDoDocumento,
} from '../src/team-review-contract';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const pagina = ler('docs/referencia/contratos/revisao-do-time-rm121.md');
const paginaDaIdentidade = ler('docs/referencia/contratos/identidade-do-time-rm121.md');
const blocos = [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
const [envio, item, documento, aprovacao, resposta] = blocos.map((b) => JSON.parse(b) as Valor);
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const foraDaForma = recusa('memory.identity.request-invalid');
const sem = (v: Valor, campo: string): Valor => Object.fromEntries(Object.entries(v).filter(([k]) => k !== campo));

/** Um dos pares de teste da RFC 8032, com a semente escrita na página. */
function maquinaDe(texto: string) {
  const semente = /cuja semente é\s+`([0-9a-f]{64})`/.exec(texto)![1];
  const chave = createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${semente}`, 'hex'), format: 'der', type: 'pkcs8' });
  const publicKey = chavePublicaDaMaquina(chave);
  return { publicKey, maquina: { machineId: machineIdDaChavePublica(publicKey), chave } };
}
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
  assert.deepEqual(OPERACOES_DO_PEDIDO.slice(3), Object.keys(PAYLOADS));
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
