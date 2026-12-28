/**
 * RM-121 F3: identidade do time. Os exemplos são os da referência do contrato, e o corpus comum é o que o
 * OrkMind copia. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { KeyObject, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { canonical, matchesSchema } from '../src/company-brain-contract';
import { AdesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { DestinoDoTime, escolherDestino, gravarDestino, lerDestinos, personIdDaInscricao } from '../src/team-destination';
import {
  LIMITE_DO_PEDIDO_EM_BYTES, RECUSAS_DO_PEDIDO, chavePublicaDaMaquina, conferirCadastro, conferirDeclaracao, conferirPedido,
  efeitoDaRecusa, hashDoPedido, machineIdDaChavePublica, montarDeclaracao, montarPedido, textoAssinado,
} from '../src/team-identity-contract';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
const pagina = ler('docs/referencia/contratos/identidade-do-time-rm121.md');
const daPagina = [...pagina.matchAll(/```json\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]) as Valor);
const cadastroDaPagina = daPagina.find(d => d.schema === 'orkmind.team-identity-registration/v1')!;
const checkDaPagina = daPagina.find(d => d.operation === 'identity.check')!;
const submitDaPagina = daPagina.find(d => d.operation === 'memory.submit')!;
const schema = JSON.parse(ler('core/schemas/team-identity.schema.json')) as Valor;
const corpus = JSON.parse(ler('core/test/fixtures/team-identity-v1.json')) as
  { schema: string; examples: Valor; cases: { name: string; value: any; reason: string | null }[] };

const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;
const semAssinatura = (d: Valor) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'signature'));

const catalogo = (tenant = 'empresa-exemplo', time = 'time-exemplo') => [
  ['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'], ['team', time],
].map(([kind, id]) => ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: tenant, id, kind, title: id }));

/** Máquina com chave criada na hora, e os dados de um pedido dela. */
function maquinaNova(chave: KeyObject = generateKeyPairSync('ed25519').privateKey) {
  const publicKey = chavePublicaDaMaquina(chave);
  const maquina = { machineId: machineIdDaChavePublica(publicKey), chave };
  const personId = 'github:github.com/42';
  const cabecalho = {
    requestId: '44444444-4444-4444-8444-444444444444', tenantId: 'empresa-exemplo', teamId: 'time-exemplo',
    personId, hora: new Date('2026-12-28T12:10:00Z'), maquina,
  };
  const registro = (mudancas: Valor = {}, autor: Valor = {}): Valor => ({
    ...structuredClone(submitDaPagina.payload), ...mudancas,
    author: { person_id: personId, machine_id: maquina.machineId, profile: 'builder', ...autor },
  });
  const submit = (r: unknown, itens: readonly unknown[] = catalogo()) =>
    montarPedido({ ...cabecalho, operacao: 'memory.submit', registro: r, catalogo: itens });
  return { publicKey, maquina, personId, cabecalho, registro, submit };
}

/** Pasta do usuário só deste caso, removida no fim. */
function comPasta(executar: (env: NodeJS.ProcessEnv, pasta: string) => void): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f3-')));
  try { executar({ ORK_USUARIO_DIR: pasta }, pasta); } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

function inscricao(mudancas: Partial<AdesaoRedeEmpresa> = {}): AdesaoRedeEmpresa {
  const rede = { forja: 'github' as const, host: 'github.com', caminho: 'empresa-exemplo/rede' };
  return {
    inscricaoId: 'inscricao-exemplo', empresa: rede, rede, maestroRef: { forja: 'github', host: 'github.com', accountId: 42 },
    loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [rede], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
    ...mudancas,
  };
}

const destino = (mudancas: Partial<DestinoDoTime> = {}): DestinoDoTime => ({
  inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: process.execPath,
  segredo: 'time-exemplo', ...mudancas,
});

test('RM121F3-PESSOA conta: forja, host em minúsculas e número da conta, no GitHub e no GitLab com porta própria', () => comPasta((env) => {
  const naGitlab = (hostDaRede: string, hostDaConta: string) => inscricao({
    empresa: { forja: 'gitlab', host: hostDaRede, caminho: 'empresa/grupo/rede' },
    maestroRef: { forja: 'gitlab', host: hostDaConta, accountId: 7 },
  });
  for (const [adesao, esperado] of [
    [inscricao(), 'github:github.com/42'],
    [inscricao({ empresa: { ...inscricao().empresa, host: 'GitHub.com' } }), 'github:github.com/42'],
    [naGitlab('GitLab.Example.com:8443', 'gitlab.example.com:8443'), 'gitlab:gitlab.example.com:8443/7'],
    [naGitlab('gitlab.example.com:443', 'gitlab.example.com'), 'gitlab:gitlab.example.com/7'],
  ] as const) {
    gravarAdesaoRedeEmpresa(adesao, env);
    const personId = personIdDaInscricao('inscricao-exemplo', env);
    assert.equal(personId, esperado);
    assert.equal(montarPedido({ ...maquinaNova().cabecalho, personId, operacao: 'identity.check' }).person_id, esperado);
  }
}));

test('RM121F3-PESSOA login: trocar o login não muda o person_id, e trocar a conta muda', () => comPasta((env) => {
  gravarAdesaoRedeEmpresa(inscricao(), env);
  const antes = personIdDaInscricao('inscricao-exemplo', env);
  gravarAdesaoRedeEmpresa(inscricao({ loginAtual: 'outro-login' }), env);
  assert.equal(personIdDaInscricao('inscricao-exemplo', env), antes);
  assert.ok(!antes.includes('login'));
  gravarAdesaoRedeEmpresa(inscricao({ maestroRef: { forja: 'github', host: 'github.com', accountId: 43 } }), env);
  assert.equal(personIdDaInscricao('inscricao-exemplo', env), 'github:github.com/43');
}));

test('RM121F3-PESSOA seminscricao: sem inscrição ativa ou com conta de outra forja ou host, recusa tipada e nenhum pedido', () => comPasta((env, pasta) => {
  const m = maquinaNova();
  const pedir = () => montarPedido({ ...m.cabecalho, personId: personIdDaInscricao('inscricao-exemplo', env), operacao: 'identity.check' });
  const semInscricao = recusa('memory.identity.enrollment-missing');
  assert.throws(pedir, semInscricao);
  gravarAdesaoRedeEmpresa(inscricao({ inscricaoId: 'outra-inscricao' }), env);
  assert.throws(pedir, semInscricao);
  for (const estado of ['pendente', 'revogada', 'encerrada'] as const) {
    gravarAdesaoRedeEmpresa(inscricao({ estado }), env);
    assert.throws(pedir, semInscricao, estado);
  }
  for (const maestroRef of [
    { forja: 'github', host: 'github.example.com', accountId: 42 }, { forja: 'gitlab', host: 'gitlab.com', accountId: 42 },
    { forja: 'gitlab', host: 'github.com', accountId: 42 }, { forja: 'github', host: 'github.example.com:8443', accountId: 42 },
  ] as const) {
    gravarAdesaoRedeEmpresa(inscricao({ maestroRef }), env);
    assert.throws(pedir, recusa('memory.identity.host-mismatch'), `${maestroRef.forja} ${maestroRef.host}`);
  }
  gravarAdesaoRedeEmpresa(inscricao(), env);
  assert.equal(pedir().person_id, 'github:github.com/42');
  fs.writeFileSync(path.join(pasta, 'rede-empresa.json'), '{');
  assert.throws(pedir, semInscricao);
}));

test('RM121F3-DESTINO guarda: arquivo em 0600 e sem a conexão; modo aberto e link simbólico são recusados', () => comPasta((env, pasta) => {
  const arquivo = path.join(pasta, 'time-destinos.json');
  assert.deepEqual(lerDestinos(env), []);
  const umask = process.umask(0);
  try { gravarDestino(destino(), env); } finally { process.umask(umask); }
  assert.equal(fs.statSync(arquivo).mode & 0o7777, 0o600);
  assert.deepEqual(fs.readdirSync(pasta), ['time-destinos.json']);
  assert.deepEqual(lerDestinos(env), [destino()]);
  assert.deepEqual(JSON.parse(fs.readFileSync(arquivo, 'utf8')), { contrato: 'ork.time-destinos/v1', destinos: [destino()] });

  const invalido = recusa('memory.destination.invalid');
  const conexao = ['postgresql:', '', 'pessoa:senha-de-teste@127.0.0.1', 'memoria'].join('/');
  assert.throws(() => gravarDestino(destino({ segredo: conexao }), env), invalido);
  assert.ok(!fs.readFileSync(arquivo, 'utf8').includes('senha-de-teste'));

  for (const modo of [0o644, 0o640, 0o620, 0o700, 0o400]) {
    fs.chmodSync(arquivo, modo);
    assert.throws(() => lerDestinos(env), invalido, modo.toString(8));
    assert.throws(() => gravarDestino(destino(), env), invalido, modo.toString(8));
    assert.equal(fs.statSync(arquivo).mode & 0o7777, modo);
  }
  fs.chmodSync(arquivo, 0o600);
  assert.deepEqual(lerDestinos(env), [destino()]);

  const real = path.join(pasta, 'real.json');
  fs.renameSync(arquivo, real);
  fs.symlinkSync(real, arquivo);
  assert.throws(() => lerDestinos(env), invalido);
  assert.throws(() => gravarDestino(destino(), env), invalido);
  assert.ok(fs.lstatSync(arquivo).isSymbolicLink());
}));

test('RM121F3-DESTINO invalido: campo a mais, orkmind relativo ou inexistente e nome de segredo com barra', () => comPasta((env, pasta) => {
  const arquivo = path.join(pasta, 'time-destinos.json');
  const invalido = recusa('memory.destination.invalid');
  const semPermissao = path.join(pasta, 'sem-permissao');
  fs.writeFileSync(semPermissao, '', { mode: 0o600 });
  const foraDaForma: [string, Valor][] = [
    ['campo a mais', { ...destino(), extra: 'x' }],
    ['campo a menos', Object.fromEntries(Object.entries(destino()).filter(([k]) => k !== 'segredo'))],
    ['orkmind relativo', destino({ orkmind: 'bin/orkmind' })],
    ['segredo com barra', destino({ segredo: '../maquina.key' })],
    ['segredo vazio', destino({ segredo: '' })],
    ['tenant com espaço', destino({ tenantId: 'empresa exemplo' })],
    ['time longo', destino({ timeId: 'a'.repeat(161) })],
    ['inscrição vazia', destino({ inscricaoId: '' })],
  ];
  for (const [nome, valor] of [...foraDaForma, ['orkmind inexistente', destino({ orkmind: path.join(pasta, 'nao-existe') })],
    ['orkmind que é pasta', destino({ orkmind: pasta })], ['orkmind sem permissão', destino({ orkmind: semPermissao })]] as [string, Valor][]) {
    assert.throws(() => gravarDestino(valor as DestinoDoTime, env), invalido, nome);
    assert.ok(!fs.existsSync(arquivo), nome);
  }

  const escrever = (v: unknown) => fs.writeFileSync(arquivo, typeof v === 'string' ? v : JSON.stringify(v), { mode: 0o600 });
  const documento = (destinos: unknown) => ({ contrato: 'ork.time-destinos/v1', destinos });
  for (const [nome, valor] of [...foraDaForma.map(([n, v]) => [n, documento([v])]), ['não é JSON', '{'], ['lista solta', []],
    ['contrato de outra versão', { ...documento([destino()]), contrato: 'ork.time-destinos/v2' }],
    ['campo a mais no arquivo', { ...documento([destino()]), extra: 'x' }], ['destinos fora de lista', documento({})],
    ['par repetido', documento([destino(), destino({ segredo: 'outro' })])]] as [string, unknown][]) {
    escrever(valor);
    assert.throws(() => lerDestinos(env), invalido, nome);
  }
  escrever(documento([destino()]));
  assert.deepEqual(lerDestinos(env), [destino()]);
  // O programa que sumiu depois da gravação não esconde o destino: quem recusa é a entrega, e o envio fica na fila.
  escrever(documento([destino({ orkmind: path.join(pasta, 'nao-existe') })]));
  assert.equal(lerDestinos(env).length, 1);
}));

test('RM121F3-DESTINO ambiguo: com dois destinos, a falta do time é recusada; com o time, vem o destino certo', () => comPasta((env) => {
  const ausente = recusa('memory.destination.missing'), ambiguo = recusa('memory.destination.ambiguous');
  assert.throws(() => escolherDestino({}, env), ausente);
  gravarDestino(destino(), env);
  assert.deepEqual(escolherDestino({}, env), destino());
  assert.throws(() => escolherDestino({ timeId: 'outro-time' }, env), ausente);

  const outro = destino({ timeId: 'outro-time', segredo: 'outro-time' });
  gravarDestino(outro, env);
  assert.throws(() => escolherDestino({}, env), ambiguo);
  assert.throws(() => escolherDestino({ tenantId: 'empresa-exemplo' }, env), ambiguo);
  assert.deepEqual(escolherDestino({ timeId: 'outro-time' }, env), outro);
  assert.deepEqual(escolherDestino({ tenantId: 'empresa-exemplo', timeId: 'time-exemplo' }, env), destino());
  assert.throws(() => escolherDestino({ tenantId: 'outra-empresa' }, env), ausente);

  // O mesmo par troca o destino, sem criar um terceiro.
  gravarDestino(destino({ segredo: 'novo-segredo' }), env);
  assert.equal(lerDestinos(env).length, 2);
  assert.equal(escolherDestino({ timeId: 'time-exemplo' }, env).segredo, 'novo-segredo');
}));

test('RM121F3-PEDIDO exemplos: declaração e pedidos iguais byte a byte aos da referência, com o par de teste da RFC 8032', () => {
  const semente = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
  assert.ok(pagina.includes(semente));
  const chave = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(semente, 'hex')]), format: 'der', type: 'pkcs8',
  });
  const declaracao = cadastroDaPagina.machine as Valor;
  assert.equal(chavePublicaDaMaquina(chave), declaracao.public_key);
  assert.equal(machineIdDaChavePublica(declaracao.public_key), declaracao.machine_id);
  const refeita = montarDeclaracao({
    tenantId: declaracao.tenant_id, personId: declaracao.person_id, chave, hora: new Date(declaracao.issued_at),
  });
  assert.equal(canonical(refeita), canonical(declaracao));

  const maquina = { machineId: declaracao.machine_id as string, chave };
  const dados = (d: Valor) => ({
    requestId: d.request_id, tenantId: d.tenant_id, teamId: d.team_id, personId: d.person_id, hora: new Date(d.created_at), maquina,
  });
  const check = montarPedido({ ...dados(checkDaPagina), operacao: 'identity.check' });
  const submit = montarPedido({ ...dados(submitDaPagina), operacao: 'memory.submit', registro: submitDaPagina.payload, catalogo: catalogo() });
  for (const [feito, exemplo] of [[check, checkDaPagina], [submit, submitDaPagina]] as const) {
    assert.equal(canonical(feito), canonical(exemplo));
    assert.ok(pagina.includes(`| \`${exemplo.operation}\` | \`${hashDoPedido(feito)}\` |`), exemplo.operation);
    assert.deepEqual(conferirPedido(exemplo, declaracao.public_key), exemplo);
  }
  assert.ok(pagina.includes(`\`\`\`text\n${textoAssinado(check)}\n\`\`\``));
  assert.deepEqual(conferirCadastro(cadastroDaPagina), cadastroDaPagina);
  assert.ok(pagina.includes('262.144 bytes'));
  assert.equal(LIMITE_DO_PEDIDO_EM_BYTES, 262_144);
});

test('RM121F3-PEDIDO alterado: campo trocado sem nova assinatura não confere, no pedido e na declaração', () => {
  const m = maquinaNova();
  const pedido = m.submit(m.registro()) as Valor;
  assert.deepEqual(conferirPedido(pedido, m.publicKey), pedido);
  const trocas: Valor = {
    request_id: '55555555-5555-4555-8555-555555555555', tenant_id: 'outra-empresa', team_id: 'outro-time',
    person_id: 'github:github.com/43', machine_id: `ed25519:${'0'.repeat(64)}`, created_at: '2026-12-28T12:10:01Z',
    payload: m.registro({ title: 'Outro título' }),
  };
  assert.deepEqual([...Object.keys(trocas), 'operation', 'schema', 'signature'].sort(), Object.keys(pedido).sort());
  for (const [campo, valor] of Object.entries(trocas)) {
    assert.throws(() => conferirPedido({ ...pedido, [campo]: valor }, m.publicKey), recusa('memory.identity.signature-invalid'), campo);
  }
  assert.throws(() => conferirPedido({ ...pedido, operation: 'identity.check', payload: null }, m.publicKey), recusa('memory.identity.signature-invalid'));
  assert.throws(() => conferirPedido(pedido, maquinaNova().publicKey), recusa('memory.identity.signature-invalid'));

  const declaracao = montarDeclaracao({ tenantId: 'empresa-exemplo', personId: m.personId, chave: m.maquina.chave, hora: m.cabecalho.hora });
  assert.deepEqual(conferirDeclaracao(declaracao), declaracao);
  for (const [campo, valor] of [['tenant_id', 'outra-empresa'], ['person_id', 'github:github.com/43'], ['issued_at', '2026-12-28T12:10:01Z']]) {
    assert.throws(() => conferirDeclaracao({ ...declaracao, [campo]: valor }), recusa('memory.identity.signature-invalid'), campo);
  }
});

test('RM121F3-PEDIDO texto: U+0000 e surrogate sem par são recusados antes de assinar, em valor e em nome de campo', () => {
  const m = maquinaNova();
  const nulo = String.fromCharCode(0), alto = String.fromCharCode(0xd800), baixo = String.fromCharCode(0xdc00);
  const semTexto = recusa('memory.identity.text-invalid');
  for (const proibido of [nulo, alto, baixo, baixo + alto]) {
    assert.throws(() => m.submit(m.registro({ content: `a${proibido}b` })), semTexto);
    assert.throws(() => m.submit(m.registro({ [`x${proibido}`]: 'a' })), semTexto);
    assert.throws(() => m.submit(m.registro({}, { [`x${proibido}`]: 'a' })), semTexto);
    assert.throws(() => montarPedido({ ...m.cabecalho, teamId: `time${proibido}`, operacao: 'identity.check' }), semTexto);
    assert.throws(() => montarDeclaracao({ tenantId: `a${proibido}`, personId: m.personId, chave: m.maquina.chave, hora: m.cabecalho.hora }), semTexto);
  }
  const permitido = `linha\n\ttabulação ${String.fromCharCode(1)} ${String.fromCharCode(0x2028)} ${alto}${baixo} 🙂`;
  const pedido = m.submit(m.registro({ content: permitido }));
  assert.equal((pedido.payload as Valor).content, permitido);
  assert.deepEqual(conferirPedido(JSON.parse(JSON.stringify(pedido)), m.publicKey), pedido);
});

test('RM121F3-PEDIDO autor: registro de outra pessoa, máquina, time ou tenant é recusado antes de assinar', () => {
  const m = maquinaNova();
  const outroAutor = recusa('memory.identity.author-mismatch');
  assert.throws(() => m.submit(m.registro({}, { person_id: 'github:github.com/43' })), outroAutor);
  assert.throws(() => m.submit(m.registro({}, { machine_id: maquinaNova().maquina.machineId })), outroAutor);
  // O catálogo é o do registro, para que a recusa venha da comparação com o pedido, e não da F1.
  assert.throws(() => m.submit(m.registro({ team_id: 'outro-time' }), catalogo('empresa-exemplo', 'outro-time')), outroAutor);
  assert.throws(() => m.submit(m.registro({ tenant_id: 'outra-empresa' }), catalogo('outra-empresa')), outroAutor);
  assert.equal(m.submit(m.registro()).operation, 'memory.submit');
  // A chave também precisa ser a da máquina do pedido.
  const trocada = { machineId: m.maquina.machineId, chave: maquinaNova().maquina.chave };
  assert.throws(() => montarPedido({ ...m.cabecalho, maquina: trocada, operacao: 'identity.check' }), recusa('memory.identity.key-invalid'));
  const outroTipo = { machineId: m.maquina.machineId, chave: generateKeyPairSync('x25519').privateKey };
  assert.throws(() => montarPedido({ ...m.cabecalho, maquina: outroTipo, operacao: 'identity.check' }), recusa('memory.identity.key-invalid'));
});

test('RM121F3-PEDIDO corpus: cada caso do corpus comum dá o motivo que o corpus diz, e os exemplos são os da página', () => {
  assert.equal(corpus.schema, schema.$id);
  assert.deepEqual(corpus.examples, { registration: cadastroDaPagina, identity_check: checkDaPagina, memory_submit: submitDaPagina });
  assert.equal(new Set(corpus.cases.map(c => c.name)).size, corpus.cases.length);
  const chave = corpus.examples.registration.machine.public_key as string;
  for (const c of corpus.cases) {
    const conferir = () => c.value?.schema === cadastroDaPagina.schema ? conferirCadastro(c.value) : conferirPedido(c.value, chave);
    if (c.reason === null) assert.deepEqual(conferir(), c.value, c.name);
    else assert.throws(conferir, recusa(c.reason), c.name);
  }
  const motivos = new Set(corpus.cases.map(c => c.reason));
  for (const motivo of [null, 'request-invalid', 'person-missing', 'machine-missing', 'signature-missing', 'operation-unsupported',
    'signature-invalid', 'author-mismatch', 'registration-invalid', 'evidence-mismatch']) {
    assert.ok(motivos.has(motivo && `memory.identity.${motivo}`), String(motivo));
  }
});

test('RM121F3-PEDIDO esquema: o schema publicado aceita os exemplos e recusa campo a mais ou a menos', () => {
  const aceita = (v: unknown) => schema.anyOf.some((regra: Valor) => matchesSchema(schema, v, regra));
  const exemplos: Valor[] = [cadastroDaPagina.machine, cadastroDaPagina, checkDaPagina, submitDaPagina];
  for (const exemplo of exemplos) {
    assert.ok(aceita(exemplo), exemplo.schema);
    assert.ok(!aceita({ ...exemplo, extra: 'x' }), `${exemplo.schema} com campo a mais`);
    for (const campo of Object.keys(exemplo)) {
      const semCampo = Object.fromEntries(Object.entries(exemplo).filter(([k]) => k !== campo));
      assert.ok(!aceita(semCampo), `${exemplo.schema} sem ${campo}`);
    }
  }
  for (const parte of ['machine', 'evidence']) {
    assert.ok(!aceita({ ...cadastroDaPagina, [parte]: { ...cadastroDaPagina[parte], extra: 'x' } }), parte);
    for (const campo of Object.keys(cadastroDaPagina[parte])) {
      const semCampo = Object.fromEntries(Object.entries(cadastroDaPagina[parte]).filter(([k]) => k !== campo));
      assert.ok(!aceita({ ...cadastroDaPagina, [parte]: semCampo }), `${parte} sem ${campo}`);
    }
  }
});

test('RM121F3-PEDIDO operacoes: identity.check leva payload nulo, e registro que a F1 recusa não é assinado', () => {
  const m = maquinaNova();
  const check = montarPedido({ ...m.cabecalho, operacao: 'identity.check' });
  assert.equal(check.payload, null);
  assert.equal(check.created_at, '2026-12-28T12:10:00Z');
  assert.deepEqual(conferirPedido(check, m.publicKey), check);

  const registro = m.registro();
  const submit = m.submit(registro);
  assert.deepEqual(submit.payload, registro);
  assert.deepEqual(conferirPedido(submit, m.publicKey), submit);
  assert.deepEqual(Object.keys(semAssinatura(submit)).sort(), Object.keys(semAssinatura(submitDaPagina)).sort());

  const semImportancia = m.registro(); delete semImportancia.importance;
  assert.throws(() => m.submit(semImportancia), recusa('memory.record.importance-missing'));
  assert.throws(() => m.submit(m.registro({}, { profile: 'reader' })), recusa('memory.record.author-cannot-write'));
  assert.throws(() => m.submit(registro, catalogo().slice(1)), recusa('memory.record.context-not-in-catalog'));
  assert.throws(() => m.submit(null), recusa('memory.record.invalid'));

  const foraDaForma = recusa('memory.identity.request-invalid');
  assert.throws(() => montarPedido({ ...m.cabecalho, requestId: 'x', operacao: 'identity.check' }), foraDaForma);
  assert.throws(() => montarPedido({ ...m.cabecalho, hora: new Date(Number.NaN), operacao: 'identity.check' }), foraDaForma);
  assert.throws(() => montarPedido({ ...m.cabecalho, personId: 'github:github.com/9007199254740992', operacao: 'identity.check' }), foraDaForma);
});

test('RM121F3-PEDIDO tabela: as recusas do código seguem a ordem e a ação da fila da referência', () => {
  const secao = pagina.split('\n## ').find(s => s.startsWith('Recusas do pedido\n'))!;
  const linhas = secao.split('\n').filter(l => /^\| [0-9]+ \|/.test(l)).map(l => l.split('|').map(c => c.trim()));
  assert.equal(linhas.length, 18);
  const daReferencia = linhas.flatMap(c => [...c[2].matchAll(/`([^`]+)`/g)].map(m =>
    [Number(c[1]), m[1], c[4] === 'tenta de novo' ? 'tenta-de-novo' : 'espera-o-builder']));
  assert.deepEqual(RECUSAS_DO_PEDIDO.filter(r => r.ordem !== null).map(r => [r.ordem, r.motivo, r.fila]), daReferencia);

  const efeito = (motivo: string) => Object.values((({ fila, marca, rodada }) => ({ fila, marca, rodada }))(efeitoDaRecusa(motivo)));
  assert.deepEqual(efeito('memory.instance.unavailable'), ['tenta-de-novo', 'fica', 'conta']);
  assert.deepEqual(efeito('memory.instance.tenant-mismatch'), ['tenta-de-novo', 'volta', 'termina']);
  assert.deepEqual(efeito('memory.query.invalid'), ['tenta-de-novo', 'volta', 'termina']);
  assert.deepEqual(efeito('memory.identity.machine-unknown'), ['tenta-de-novo', 'volta', 'segue']);
  assert.deepEqual(efeito('memory.record.team-not-in-catalog'), ['espera-o-builder', 'sai', 'segue']);
  for (const desconhecido of ['memory.identity.novo', 'memory.records.invalid', 'memory.instance', '']) {
    assert.deepEqual(efeito(desconhecido), ['espera-o-builder', 'fica', 'segue'], desconhecido);
  }
});
