/**
 * RM-121 F3: identidade do time. Os exemplos são os da referência do contrato, e o corpus comum é o que o
 * OrkMind copia. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test, TestContext } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { KeyObject, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { InjecaoDoAcessoRelativo, operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { canonical, digest, matchesSchema } from '../src/company-brain-contract';
import { exigirManifesto } from '../src/manifest';
import { AdesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { executarCliDoTime } from '../src/team-cli';
import { emitirProva } from '../src/team-confirmation-proof';
import { enfileirarMemoria } from '../src/team-delivery';
import { DestinoDoTime, escolherDestino, gravarDestino, lerDestinos, personIdDaInscricao } from '../src/team-destination';
import {
  LIMITE_DO_PEDIDO_EM_BYTES, RECUSAS_DO_PEDIDO, chavePublicaDaMaquina, conferirCadastro, conferirDeclaracao, conferirPedido,
  efeitoDaRecusa, hashDoPedido, machineIdDaChavePublica, montarDeclaracao, montarPedido, textoAssinado,
} from '../src/team-identity-contract';
import { criarChaveDaMaquina, declararMaquina, lerChaveDaMaquina, trocarChaveDaMaquina } from '../src/team-identity-machine';
import { PreviaDaPublicacao, publicarDeclaracao } from '../src/team-identity-publication';
import { cadastrarMaquina, lerUrlDoComentario } from '../src/team-identity-registration';
import { dirThread, novaThread } from '../src/thread';
import { criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { Regra, api, cliFalsa, falhou, http, login, ok } from './forja-cli-falsa';
import { EN, PT, cenario, orkEm } from './locale-apoio';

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

/** O `ligar` do disco trocado, para pôr outro processo no meio da criação ou simular um disco sem hard link. */
const comLigar = (ligar: (origem: string, destino: string) => void): InjecaoDoAcessoRelativo =>
  ({ arquivos: { ...operacoesDeArquivoNoNode, ligar } });
const semHardLink = (antes: () => void = () => undefined) => comLigar(() => {
  antes();
  throw Object.assign(new Error('sem hard link'), { code: 'EPERM' });
});

test('RM121F3-MAQUINA unica: dois processos ao mesmo tempo ficam com a mesma chave, com e sem hard link', async () => {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f3-')));
  try {
    const rodadas = 25;
    const roteiro = `
      const fs = require('node:fs'), path = require('node:path');
      const { criarChaveDaMaquina } = require(process.argv[1]);
      const [, , pasta, eu, outro] = process.argv;
      const ids = [];
      for (let i = 0; i < ${rodadas}; i++) {
        // Os dois só começam a rodada quando ambos chegaram nela.
        fs.writeFileSync(path.join(pasta, eu + i), '');
        while (!fs.existsSync(path.join(pasta, outro + i)));
        ids.push(criarChaveDaMaquina({ ORK_USUARIO_DIR: path.join(pasta, 'casa' + i) }).machineId);
      }
      process.stdout.write(JSON.stringify(ids));`;
    const processo = (eu: string, outro: string) => new Promise<string[]>((resolver, rejeitar) => {
      const filho = spawn(process.execPath, ['-e', roteiro, require.resolve('../src/team-identity-machine'), pasta, eu, outro],
        { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, killSignal: 'SIGKILL' });
      let saida = '', erro = '';
      filho.stdout.on('data', (d) => { saida += d; });
      filho.stderr.on('data', (d) => { erro += d; });
      filho.on('error', rejeitar);
      filho.on('close', (codigo) => codigo === 0 ? resolver(JSON.parse(saida)) : rejeitar(new Error(`saiu ${codigo}: ${erro}`)));
    });
    const [um, dois] = await Promise.all([processo('a', 'b'), processo('b', 'a')]);
    assert.deepEqual(um, dois);
    assert.equal(new Set(um).size, rodadas);
    um.forEach((machineId, i) => {
      const env = { ORK_USUARIO_DIR: path.join(pasta, `casa${i}`) };
      assert.equal(lerChaveDaMaquina(env).machineId, machineId);
      assert.deepEqual(fs.readdirSync(path.join(env.ORK_USUARIO_DIR, 'time')), ['maquina.key']);
    });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }

  // A ordem que a corrida acima não garante: o outro processo cria a chave entre a leitura e o hard link deste.
  for (const [nome, injetar] of [
    ['com hard link', (antes: () => void) => comLigar((origem, final) => { antes(); fs.linkSync(origem, final); })],
    ['sem hard link', semHardLink],
  ] as const) {
    comPasta((env, casa) => {
      let primeira = '';
      const segunda = criarChaveDaMaquina(env, injetar(() => { primeira = criarChaveDaMaquina(env).machineId; }));
      assert.match(primeira, /^ed25519:[0-9a-f]{64}$/, nome);
      assert.equal(segunda.machineId, primeira, nome);
      assert.deepEqual(fs.readdirSync(path.join(casa, 'time')), ['maquina.key'], nome);
    });
  }
});

test('RM121F3-MAQUINA guarda: arquivo em 0600 e pasta em 0700, mesmo com umask 0, com e sem hard link', () => {
  for (const injecao of [{}, semHardLink()]) {
    comPasta((env, casa) => {
      const pasta = path.join(casa, 'time'), arquivo = path.join(pasta, 'maquina.key');
      const umask = process.umask(0);
      let criada;
      try { criada = criarChaveDaMaquina(env, injecao); } finally { process.umask(umask); }
      assert.equal(fs.statSync(pasta).mode & 0o777, 0o700);
      assert.equal(fs.statSync(arquivo).mode & 0o7777, 0o600);
      assert.deepEqual(fs.readdirSync(casa), ['time']);
      assert.deepEqual(fs.readdirSync(pasta), ['maquina.key']);
      assert.equal(criada.chave.asymmetricKeyType, 'ed25519');
      assert.equal(machineIdDaChavePublica(chavePublicaDaMaquina(criada.chave)), criada.machineId);

      const bytes = fs.readFileSync(arquivo);
      assert.equal(criarChaveDaMaquina(env, injecao).machineId, criada.machineId);
      assert.equal(lerChaveDaMaquina(env).machineId, criada.machineId);
      assert.deepEqual(fs.readFileSync(arquivo), bytes);
      // Queda entre o hard link e a remoção do temporário: sobram dois nomes, e a chave continua valendo.
      fs.linkSync(arquivo, path.join(pasta, '.sobra.tmp'));
      assert.equal(lerChaveDaMaquina(env).machineId, criada.machineId);
    });
  }
});

test('RM121F3-MAQUINA danificada: conteúdo, tipo, modo, link simbólico ou pasta errados são recusados, e nada muda', () => comPasta((env, casa) => {
  const pasta = path.join(casa, 'time'), arquivo = path.join(pasta, 'maquina.key');
  const invalida = recusa('memory.identity.key-invalid');
  const { machineId } = criarChaveDaMaquina(env);
  const certa = fs.readFileSync(arquivo, 'utf8');
  const foto = () => [pasta, ...fs.readdirSync(pasta).sort().map(n => path.join(pasta, n))].map((caminho) => {
    const st = fs.lstatSync(caminho);
    return [caminho, st.mode, st.ino, st.isFile() ? fs.readFileSync(caminho, 'utf8') : st.isSymbolicLink() ? fs.readlinkSync(caminho) : ''];
  });
  const recusada = (nome: string) => {
    const antes = foto();
    assert.throws(() => lerChaveDaMaquina(env), invalida, nome);
    assert.throws(() => criarChaveDaMaquina(env), invalida, nome);
    assert.deepEqual(foto(), antes, nome);
  };

  const pem = (chave: KeyObject) => chave.export({ format: 'pem', type: 'pkcs8' }).toString();
  for (const [nome, conteudo] of [
    ['vazia', ''], ['cortada', certa.slice(0, 60)], ['sem a última quebra de linha', certa.slice(0, -1)], ['com texto a mais', `${certa}x\n`],
    ['duas chaves', certa + certa], ['longa', certa + '\n'.repeat(5000)],
    ['X25519', pem(generateKeyPairSync('x25519').privateKey)], ['EC', pem(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey)],
    ['só a pública', createPublicKey(createPrivateKey(certa)).export({ format: 'pem', type: 'spki' }).toString()],
  ] as const) {
    fs.writeFileSync(arquivo, conteudo);
    recusada(nome);
  }
  fs.writeFileSync(arquivo, certa);
  for (const modo of [0o644, 0o640, 0o620, 0o700, 0o400]) {
    fs.chmodSync(arquivo, modo);
    recusada(`arquivo em ${modo.toString(8)}`);
  }
  fs.chmodSync(arquivo, 0o600);
  for (const modo of [0o755, 0o750, 0o770]) {
    fs.chmodSync(pasta, modo);
    recusada(`pasta em ${modo.toString(8)}`);
    assert.throws(() => trocarChaveDaMaquina(env), invalida);
    assert.equal(fs.readFileSync(arquivo, 'utf8'), certa);
  }
  fs.chmodSync(pasta, 0o700);
  assert.equal(lerChaveDaMaquina(env).machineId, machineId);

  const real = path.join(casa, 'real.key');
  fs.renameSync(arquivo, real);
  for (const alvo of [real, path.join(casa, 'nao-existe')]) {
    fs.symlinkSync(alvo, arquivo);
    recusada(`link simbólico para ${path.basename(alvo)}`);
    fs.unlinkSync(arquivo);
  }
  assert.ok(!fs.existsSync(path.join(casa, 'nao-existe')));
  fs.renameSync(real, arquivo);
  const pastaReal = path.join(casa, 'time-real');
  fs.renameSync(pasta, pastaReal);
  fs.symlinkSync(pastaReal, pasta);
  assert.throws(() => lerChaveDaMaquina(env), invalida);
  assert.throws(() => criarChaveDaMaquina(env), invalida);
  assert.ok(fs.lstatSync(pasta).isSymbolicLink());
  fs.unlinkSync(pasta);
  fs.renameSync(pastaReal, pasta);
  assert.equal(criarChaveDaMaquina(env).machineId, machineId);
}));

test('RM121F3-CHAVE semcriar: ler sem chave é recusado e não cria pasta nem arquivo', () => comPasta((env, casa) => {
  const ausente = recusa('memory.identity.key-missing');
  assert.throws(() => lerChaveDaMaquina(env), ausente);
  assert.deepEqual(fs.readdirSync(casa), []);
  const semCasa = { ORK_USUARIO_DIR: path.join(casa, 'nova') };
  assert.throws(() => lerChaveDaMaquina(semCasa), ausente);
  assert.deepEqual(fs.readdirSync(casa), []);
  const pasta = path.join(casa, 'time');
  fs.mkdirSync(pasta, { mode: 0o700 });
  assert.throws(() => lerChaveDaMaquina(env), ausente);
  assert.deepEqual(fs.readdirSync(pasta), []);

  const { machineId } = criarChaveDaMaquina(env);
  assert.equal(lerChaveDaMaquina(env).machineId, machineId);
  assert.notEqual(criarChaveDaMaquina(semCasa).machineId, machineId);
}));

test('RM121F3-CHAVE troca: só o pedido explícito troca a chave, e o machine_id muda', () => comPasta((env, casa) => {
  const pasta = path.join(casa, 'time'), arquivo = path.join(pasta, 'maquina.key');
  gravarAdesaoRedeEmpresa(inscricao(), env);
  const hora = new Date('2026-12-28T12:00:00Z');
  const primeira = declararMaquina(destino(), { hora }, env).machine_id;
  for (const novaChave of [undefined, false]) {
    assert.equal(declararMaquina(destino(), { hora, novaChave }, env).machine_id, primeira);
  }
  assert.equal(criarChaveDaMaquina(env).machineId, primeira);

  const segunda = declararMaquina(destino(), { hora, novaChave: true }, env).machine_id;
  assert.notEqual(segunda, primeira);
  assert.equal(lerChaveDaMaquina(env).machineId, segunda);
  assert.equal(fs.statSync(arquivo).mode & 0o7777, 0o600);
  assert.deepEqual(fs.readdirSync(pasta), ['maquina.key']);

  // Danificada, a chave só volta por este caminho.
  fs.writeFileSync(arquivo, 'x');
  assert.throws(() => declararMaquina(destino(), { hora }, env), recusa('memory.identity.key-invalid'));
  const terceira = trocarChaveDaMaquina(env).machineId;
  assert.ok(![primeira, segunda].includes(terceira));
  assert.equal(declararMaquina(destino(), { hora }, env).machine_id, terceira);
}));

test('RM121F3-CHAVE declaracao: sai do destino e da inscrição ativa; sem ela, nenhuma chave é criada nem trocada', () => comPasta((env, casa) => {
  const hora = new Date('2026-12-28T12:00:00Z');
  const semInscricao = recusa('memory.identity.enrollment-missing');
  for (const novaChave of [false, true]) assert.throws(() => declararMaquina(destino(), { hora, novaChave }, env), semInscricao);
  assert.ok(!fs.existsSync(path.join(casa, 'time')));

  gravarAdesaoRedeEmpresa(inscricao(), env);
  const declaracao = declararMaquina(destino(), { hora }, env);
  const maquina = lerChaveDaMaquina(env);
  assert.deepEqual(semAssinatura(declaracao), {
    schema: 'orkmind.team-identity-machine/v1', tenant_id: 'empresa-exemplo', person_id: 'github:github.com/42',
    machine_id: maquina.machineId, public_key: chavePublicaDaMaquina(maquina.chave), issued_at: '2026-12-28T12:00:00Z',
  });
  assert.deepEqual(conferirDeclaracao(declaracao), declaracao);

  gravarAdesaoRedeEmpresa(inscricao({ estado: 'encerrada' }), env);
  assert.throws(() => declararMaquina(destino(), { hora, novaChave: true }, env), semInscricao);
  assert.equal(lerChaveDaMaquina(env).machineId, maquina.machineId);
}));

/** A forja falsa com a rede da empresa, o comentário certo e a inscrição do operador. Cada caso troca uma parte. */
const FORJAS_DO_CADASTRO = {
  github: {
    host: 'github.com', caminho: 'empresa-exemplo/rede', repositorio: 'repos/empresa-exemplo/rede',
    endpoint: 'repos/empresa-exemplo/rede/issues/comments/1001',
    url: 'https://github.com/empresa-exemplo/rede/issues/5#issuecomment-1001',
  },
  gitlab: {
    host: 'gitlab.example.com:8443', caminho: 'empresa/grupo/rede', repositorio: 'projects/empresa%2Fgrupo%2Frede',
    endpoint: 'projects/empresa%2Fgrupo%2Frede/issues/5/notes/1001',
    url: 'https://gitlab.example.com:8443/empresa/grupo/rede/-/issues/5#note_1001',
  },
} as const;
type ForjaDoCadastro = keyof typeof FORJAS_DO_CADASTRO;

function cenarioDoCadastro(forja: ForjaDoCadastro, env: NodeJS.ProcessEnv) {
  const f = FORJAS_DO_CADASTRO[forja];
  const chave = generateKeyPairSync('ed25519').privateKey;
  const declarar = (personId = `${forja}:${f.host}/42`) =>
    montarDeclaracao({ tenantId: 'empresa-exemplo', personId, chave, hora: new Date('2026-12-28T12:00:00Z') });
  const declaracao = declarar();
  // O operador tem outra conta: quem precisa ser o autor do comentário é a pessoa da declaração.
  const empresa = { forja, host: f.host, caminho: f.caminho };
  const doOperador = (mudancas: Partial<AdesaoRedeEmpresa> = {}) =>
    inscricao({ empresa, rede: empresa, projetos: [empresa], maestroRef: { forja, host: f.host, accountId: 7 }, ...mudancas });
  gravarAdesaoRedeEmpresa(doOperador(), env);

  const repositorio = (mudancas: Valor = {}): Valor => forja === 'github'
    ? { full_name: 'Empresa-Exemplo/rede', clone_url: 'https://github.com/empresa-exemplo/rede.git', private: true, visibility: 'private', ...mudancas }
    : { path_with_namespace: 'empresa/grupo/rede', http_url_to_repo: `https://${f.host}/empresa/grupo/rede.git`, visibility: 'private', ...mudancas };
  const comentario = (mudancas: Valor = {}, autor: Valor = {}): Valor => ({
    id: 1001, body: canonical(declaracao), created_at: '2026-12-28T12:01:00Z', updated_at: '2026-12-28T12:01:00Z',
    [forja === 'github' ? 'user' : 'author']: { id: 42, login: 'login-exemplo', username: 'login-exemplo', ...autor }, ...mudancas,
  });
  /** Roda o cadastro com uma forja nova e devolve também os caminhos pedidos a ela. */
  const pedir = (trocas: { repositorio?: Valor; comentario?: Valor; regras?: Regra[]; url?: string; inscricaoId?: string } = {}) => {
    const cli = cliFalsa([
      ...(trocas.regras ?? []),
      { quando: login, responde: ok('') },
      { quando: api(f.repositorio), responde: http(200, trocas.repositorio ?? repositorio()) },
      { quando: api(f.endpoint), responde: http(200, trocas.comentario ?? comentario()) },
    ]);
    const caminhos = () => cli.chamadas.filter((c) => c.args[0] === 'api').map((c) => c.args[c.args.length - 1]);
    const rodar = () => cadastrarMaquina({ comentario: trocas.url ?? f.url, inscricaoId: trocas.inscricaoId }, env,
      { rodar: cli.rodar, logins: new Map() });
    return { chamadas: cli.chamadas, caminhos, rodar };
  };
  const recusado = (motivo: string, trocas: Parameters<typeof pedir>[0], nome: string = motivo) => {
    const p = pedir(trocas);
    assert.throws(p.rodar, recusa(motivo), `${forja}: ${nome}`);
    return p;
  };
  const esperado = {
    schema: 'orkmind.team-identity-registration/v1', machine: declaracao,
    evidence: { forge: forja, host: f.host, id: 1001, endpoint: f.endpoint, sha256: createHash('sha256').update(canonical(declaracao)).digest('hex') },
  };
  /** O par que passa: sem ele, a recusa também sairia de uma função desligada. */
  const aceito = () => assert.deepEqual(pedir().rodar(), esperado);
  return { f, chave, declarar, declaracao, doOperador, repositorio, comentario, pedir, recusado, esperado, aceito };
}

/** O mesmo caso no GitHub e no GitLab, cada um com a sua pasta do usuário. */
const nasDuasForjas = (executar: (c: ReturnType<typeof cenarioDoCadastro>, env: NodeJS.ProcessEnv) => void) => () => {
  for (const forja of ['github', 'gitlab'] as const) comPasta((env) => executar(cenarioDoCadastro(forja, env), env));
};

test('RM121F3-CADASTRO github: comentário certo gera o cadastro esperado, só com leituras na forja', () => comPasta((env) => {
  const c = cenarioDoCadastro('github', env);
  const p = c.pedir();
  const cadastro = p.rodar();
  assert.deepEqual(cadastro, c.esperado);
  assert.deepEqual(conferirCadastro(cadastro), cadastro);
  assert.deepEqual(p.caminhos(), [c.f.repositorio, c.f.endpoint]);
  for (const chamada of p.chamadas) {
    assert.equal(chamada.cmd, 'gh');
    assert.equal(chamada.args[chamada.args.indexOf('--method') + 1], 'GET');
    assert.equal(chamada.args[chamada.args.indexOf('--hostname') + 1], 'github.com');
  }
  assert.ok(!JSON.stringify(cadastro).includes('login-exemplo'));

  // O endereço da evidência é o da inscrição, sem as maiúsculas da URL.
  assert.deepEqual(c.pedir({ url: 'https://GitHub.com/Empresa-Exemplo/Rede/issues/5#issuecomment-1001' }).rodar(), c.esperado);
  assert.deepEqual(c.pedir({ inscricaoId: 'inscricao-exemplo' }).rodar(), c.esperado);
}));

test('RM121F3-CADASTRO gitlab: nota de issue em subgrupo e host com porta gera o cadastro esperado', () => comPasta((env) => {
  const c = cenarioDoCadastro('gitlab', env);
  const p = c.pedir();
  const cadastro = p.rodar();
  assert.deepEqual(cadastro, c.esperado);
  assert.deepEqual(conferirCadastro(cadastro), cadastro);
  assert.deepEqual(p.caminhos(), [c.f.repositorio, c.f.endpoint]);
  for (const chamada of p.chamadas) {
    assert.equal(chamada.cmd, 'glab');
    assert.equal(chamada.acrescentar?.GITLAB_HOST, 'gitlab.example.com:8443');
  }
  assert.ok(!JSON.stringify(cadastro).includes('login-exemplo'));
  assert.deepEqual(c.pedir({ url: c.f.url.replace('/issues/', '/work_items/') }).rodar(), c.esperado);
}));

test('RM121F3-CADASTRO publico: repositório que não é privado é recusado, e o comentário nem é lido', nasDuasForjas((c) => {
  for (const visibility of ['public', 'internal']) {
    const p = c.recusado('memory.registration.repository-public', { repositorio: c.repositorio({ visibility }) }, visibility);
    assert.deepEqual(p.caminhos(), [c.f.repositorio]);
  }
  c.aceito();
}));

test('RM121F3-CADASTRO autor: comentário de outra conta é recusado, mesmo com o mesmo login', nasDuasForjas((c) => {
  const motivo = 'memory.registration.author-mismatch';
  c.recusado(motivo, { comentario: c.comentario({}, { id: 43 }) }, 'outra conta');
  // A conta tem o mesmo número, mas em outro host ou outra forja.
  for (const personId of ['github:github.example.com/42', 'gitlab:gitlab.com/42']) {
    c.recusado(motivo, { comentario: c.comentario({ body: canonical(c.declarar(personId)) }) }, personId);
  }
  assert.deepEqual(c.pedir({ comentario: c.comentario({}, { login: 'outro-login', username: 'outro-login' }) }).rodar(), c.esperado);
  c.aceito();
}));

test('RM121F3-CADASTRO editado: comentário editado é recusado, mesmo com o corpo certo', nasDuasForjas((c) => {
  c.recusado('memory.registration.comment-edited', { comentario: c.comentario({ updated_at: '2026-12-28T12:01:01Z' }) });
  c.aceito();
}));

test('RM121F3-CADASTRO corpo: corpo que não é só o JSON canônico da declaração é recusado', nasDuasForjas((c) => {
  const certo = canonical(c.declaracao);
  const { schema: nome, ...resto } = c.declaracao;
  for (const [caso, body] of [
    ['vazio', ''], ['texto', 'declaração da máquina'], ['nulo', 'null'], ['cortado', certo.slice(0, -1)],
    ['com quebra de linha no fim', `${certo}\n`], ['com texto antes', `Segue: ${certo}`], ['em bloco de código', `\`\`\`json\n${certo}\n\`\`\``],
    ['com recuo', JSON.stringify(c.declaracao, null, 2)], ['fora da ordem', JSON.stringify({ schema: nome, ...resto })],
    ['campo repetido', certo.replace('{', '{"issued_at":"2026-01-01T00:00:00Z",')],
    ['campo a mais', canonical({ ...c.declaracao, extra: 'x' })], ['campo a menos', canonical(resto)],
    ['cadastro no lugar da declaração', canonical(c.esperado)],
    ['machine_id de outra chave', canonical({ ...c.declaracao, machine_id: maquinaNova().maquina.machineId })],
  ]) {
    assert.notEqual(body, certo, caso);
    c.recusado('memory.registration.body-invalid', { comentario: c.comentario({ body }) }, caso);
  }
  c.aceito();
}));

test('RM121F3-CADASTRO outrarede: URL de outro repositório ou sem inscrição ativa é recusada sem chamar a forja', nasDuasForjas((c, env) => {
  const semChamar = (motivo: string, trocas: Parameters<typeof c.pedir>[0], nome?: string) =>
    assert.equal(c.recusado(motivo, trocas, nome).chamadas.length, 0, nome);
  const outraRede = 'memory.registration.repository-mismatch';
  const url = new URL(c.f.url);
  for (const [nome, texto] of [
    ['outro repositório', c.f.url.replace('/rede/', '/outra/')], ['outro dono', c.f.url.replace('/empresa', '/outra')],
    ['outro host', c.f.url.replace(url.host, 'git.example.com')], ['outra porta', c.f.url.replace(url.host, `${url.hostname}:9443`)],
    ['a outra forja', FORJAS_DO_CADASTRO[c.f === FORJAS_DO_CADASTRO.github ? 'gitlab' : 'github'].url],
    ['sem TLS', c.f.url.replace('https:', 'http:')], ['com credencial', c.f.url.replace('https://', 'https://x:y@')],
    ['com consulta', c.f.url.replace('#', '?a=b#')], ['sem o comentário', c.f.url.split('#')[0]],
    ['pull request', 'https://github.com/empresa-exemplo/rede/pull/5#issuecomment-1001'],
    ['id grande demais', c.f.url.replace('1001', '9007199254740992')], ['caminho com volta', c.f.url.replace('/rede/', '/rede/../outra/')],
    ['só o endereço da API', c.f.endpoint], ['vazia', ''],
  ]) semChamar(outraRede, { url: texto }, nome);
  assert.equal(lerUrlDoComentario(c.f.url.split('#')[0]), null);
  assert.equal(lerUrlDoComentario(c.f.url)?.id, 1001);

  const semInscricao = 'memory.identity.enrollment-missing';
  semChamar(semInscricao, { inscricaoId: 'outra-inscricao' }, 'inscrição desconhecida');
  for (const estado of ['pendente', 'revogada', 'encerrada'] as const) {
    gravarAdesaoRedeEmpresa(c.doOperador({ estado }), env);
    semChamar(semInscricao, {}, estado);
  }

  // Com duas inscrições ativas, vale a do repositório da URL; pedir a outra é recusado.
  gravarAdesaoRedeEmpresa(c.doOperador(), env);
  const outra = { forja: 'github' as const, host: 'github.com', caminho: 'outra-empresa/rede' };
  gravarAdesaoRedeEmpresa(inscricao({ inscricaoId: 'a-outra-inscricao', empresa: outra, rede: outra, projetos: [outra] }), env);
  semChamar(outraRede, { inscricaoId: 'a-outra-inscricao' }, 'a outra inscrição');
  c.aceito();
}));

test('RM121F3-CADASTRO ausente: comentário que a forja não acha é recusado; falha da forja sai com o código dela', nasDuasForjas((c) => {
  const ausente = 'memory.registration.comment-missing';
  const responder = (caminho: string, status: number): Regra[] => [{ quando: api(caminho), responde: http(status, { message: 'erro' }) }];
  c.recusado(ausente, { regras: responder(c.f.endpoint, 404) }, 'comentário');
  c.recusado(ausente, { regras: responder(c.f.repositorio, 404) }, 'repositório');
  c.recusado(ausente, { comentario: c.comentario({ id: 1002 }) }, 'outro comentário na resposta');
  c.recusado(ausente, { comentario: { id: 1001 } }, 'resposta sem autor nem corpo');
  for (const caminho of [c.f.repositorio, c.f.endpoint]) {
    c.recusado('forja.indisponivel', { regras: responder(caminho, 502) }, `${caminho} fora do ar`);
    c.recusado('forja.sem-login', { regras: responder(caminho, 401) }, `${caminho} sem login`);
  }
  c.recusado('forja.sem-login', { regras: [{ quando: () => true, responde: falhou('not logged in') }] }, 'CLI sem login');
  c.aceito();
}));

test('RM121F3-CADASTRO assinatura: declaração com assinatura que não confere é recusada', nasDuasForjas((c) => {
  const deOutraChave = montarDeclaracao({
    tenantId: 'empresa-exemplo', personId: c.declaracao.person_id, chave: generateKeyPairSync('ed25519').privateKey, hora: new Date('2026-12-28T12:00:00Z'),
  }).signature;
  for (const [nome, mudanca] of [
    ['tenant trocado', { tenant_id: 'outra-empresa' }], ['data trocada', { issued_at: '2026-12-28T12:00:01Z' }],
    ['assinatura de outra chave', { signature: deOutraChave }],
  ] as [string, Valor][]) {
    c.recusado('memory.registration.signature-invalid', { comentario: c.comentario({ body: canonical({ ...c.declaracao, ...mudanca }) }) }, nome);
  }
  c.aceito();
}));

/** A forja falsa com a conta do builder da inscrição, a issue 5 e um terminal que responde `digitado`. */
function cenarioDaPublicacao(forja: ForjaDoCadastro, env: NodeJS.ProcessEnv, pasta: string) {
  const f = FORJAS_DO_CADASTRO[forja];
  const empresa = { forja, host: f.host, caminho: f.caminho };
  const doBuilder = (mudancas: Partial<AdesaoRedeEmpresa> = {}) =>
    inscricao({ empresa, rede: empresa, projetos: [empresa], maestroRef: { forja, host: f.host, accountId: 42 }, ...mudancas });
  gravarAdesaoRedeEmpresa(doBuilder(), env);
  const daIssue = `${f.repositorio}/issues/5`, escrita = `${daIssue}/${forja === 'github' ? 'comments' : 'notes'}`;
  const conta = (id: number, login = 'login-exemplo') => ({ id, login, username: login });
  const repositorio = (visibility: string) => forja === 'github'
    ? { full_name: f.caminho, clone_url: `https://${f.host}/${f.caminho}.git`, visibility }
    : { path_with_namespace: f.caminho, http_url_to_repo: `https://${f.host}/${f.caminho}.git`, visibility };
  const metodoDe = (c: { args: readonly string[] }) => c.args[c.args.indexOf('--method') + 1];

  const pedir = (trocas: {
    digitado?: string | null; interativo?: boolean; ambiente?: NodeJS.ProcessEnv; conta?: Valor; visibility?: string;
    issue?: number; novaChave?: boolean; regras?: Regra[]; naResposta?: Valor;
  } = {}) => {
    const cli = cliFalsa([
      ...(trocas.regras ?? []),
      { quando: login, responde: ok('') },
      { quando: api(f.repositorio), responde: http(200, repositorio(trocas.visibility ?? 'private')) },
      { quando: api('user'), responde: http(200, trocas.conta ?? conta(42)) },
      { quando: api(daIssue), responde: http(200, { [forja === 'github' ? 'number' : 'iid']: 5 }) },
      { quando: api(escrita), responde: (c) => http(201, {
        id: 1001, body: JSON.parse(c.entrada!).body, [forja === 'github' ? 'user' : 'author']: conta(42), ...trocas.naResposta,
      }) },
    ]);
    const previas: PreviaDaPublicacao[] = [], perguntas: string[] = [];
    const escritas = () => cli.chamadas.filter((c) => c.args[0] === 'api' && metodoDe(c) !== 'GET');
    const rodar = () => publicarDeclaracao({
      destino: destino(), issue: trocas.issue ?? 5, novaChave: trocas.novaChave, hora: new Date('2026-12-28T12:00:00Z'),
      textoDaPergunta: (previa) => { previas.push(previa); return `pergunta ${previas.length}`; },
    }, { ...env, ...trocas.ambiente }, {
      rodar: cli.rodar, logins: new Map(), esperar: () => assert.fail('a escrita não espera para repetir'),
      terminal: {
        interativo: trocas.interativo ?? true,
        perguntar: (texto) => {
          assert.equal(escritas().length, 0, 'a pergunta vem antes da escrita');
          perguntas.push(texto);
          return trocas.digitado === undefined ? 'publicar' : trocas.digitado;
        },
      },
    });
    return { chamadas: cli.chamadas, escritas, previas, perguntas, rodar };
  };
  /** A recusa, com a quantidade de escritas que a forja recebeu. */
  const recusado = (motivo: string, trocas: Parameters<typeof pedir>[0], escritas = 0, nome: string = motivo) => {
    const p = pedir(trocas);
    assert.throws(p.rodar, recusa(motivo), `${forja}: ${nome}`);
    assert.equal(p.escritas().length, escritas, `${forja}: ${nome}`);
    return p;
  };
  const semChave = () => assert.ok(!fs.existsSync(path.join(pasta, 'time')), 'a recusa não cria a chave');
  /** O par que passa: uma escrita só, com o JSON canônico da declaração, e o endereço que o cadastro lê. */
  const aceito = () => {
    const p = pedir();
    const feito = p.rodar();
    assert.equal(feito.url, f.url);
    assert.deepEqual(conferirDeclaracao(feito.declaracao), feito.declaracao);
    assert.equal(p.escritas().length, 1);
    const [chamada] = p.escritas();
    assert.equal(metodoDe(chamada), 'POST');
    assert.ok(chamada.args.includes(escrita));
    assert.deepEqual(JSON.parse(chamada.entrada!), { body: canonical(feito.declaracao) });
    return { ...p, feito };
  };
  return { f, conta, daIssue, escrita, doBuilder, pedir, recusado, semChave, aceito };
}

const publicandoNasDuasForjas = (executar: (c: ReturnType<typeof cenarioDaPublicacao>, env: NodeJS.ProcessEnv) => void) => () => {
  for (const forja of ['github', 'gitlab'] as const) comPasta((env, pasta) => executar(cenarioDaPublicacao(forja, env, pasta), env));
};

test('RM121F3-PUBLICAR confirma: sem a confirmação digitada nada é escrito; com ela, uma escrita com o corpo canônico', publicandoNasDuasForjas((c, env) => {
  for (const digitado of [null, '', 'sim', 's', 'y', 'Publicar', 'publicar agora', 'não publicar']) {
    const p = c.recusado('memory.publication.unconfirmed', { digitado }, 0, String(digitado));
    assert.equal(p.perguntas.length, 1);
  }
  const p = c.aceito();
  // O builder vê, antes de responder, o que vai ser publicado, onde e com qual conta.
  assert.deepEqual(p.perguntas, ['pergunta 1']);
  assert.deepEqual(p.previas, [{
    forja: p.chamadas[0].cmd === 'gh' ? 'github' : 'gitlab', host: c.f.host, repositorio: c.f.caminho, issue: 5,
    conta: { id: 42, login: 'login-exemplo' }, corpo: canonical(p.feito.declaracao),
  }]);
  assert.equal(p.feito.declaracao.machine_id, lerChaveDaMaquina(env).machineId);
  // O operador consegue ler o endereço devolvido.
  assert.equal(lerUrlDoComentario(p.feito.url)?.id, 1001);
  assert.equal(c.pedir({ digitado: ' publicar\r' }).rodar().url, c.f.url);
}));

test('RM121F3-PUBLICAR sessao: sessão despachada ou entrada que não é terminal não chama a forja nem cria a chave', publicandoNasDuasForjas((c, env) => {
  for (const [motivo, trocas] of [
    ['memory.publication.dispatched-session', { ambiente: { ORK_DISPATCH_ID: 'despacho-exemplo' } }],
    ['memory.publication.dispatched-session', { ambiente: { ORK_DISPATCH_THREAD: 'thread-exemplo' } }],
    ['memory.publication.terminal-required', { interativo: false }],
  ] as [string, Parameters<typeof c.pedir>[0]][]) {
    const p = c.recusado(motivo, trocas);
    assert.equal(p.chamadas.length, 0, motivo);
    assert.equal(p.perguntas.length, 0, motivo);
  }
  c.semChave();

  // O terminal de verdade, num processo com a entrada por pipe: a palavra certa não basta.
  const roteiro = 'const p=require(process.argv[1]);try{p.publicarDeclaracao({destino:{},issue:5,hora:new Date(),textoDaPergunta:()=>""},' +
    '{ORK_USUARIO_DIR:process.argv[2]},{rodar:()=>{throw new Error("chamou a forja")}});}catch(e){process.stdout.write(e.message)}';
  const filho = spawnSync(process.execPath, ['-e', roteiro, require.resolve('../src/team-identity-publication'), env.ORK_USUARIO_DIR!],
    { input: 'publicar\n', encoding: 'utf8' });
  assert.equal(filho.stdout, 'memory.publication.terminal-required', filho.stderr);
  c.aceito();
}));

test('RM121F3-PUBLICAR conta: outra conta, repositório que não é privado ou inscrição inativa não escreve nem cria a chave', publicandoNasDuasForjas((c, env) => {
  const outraConta = c.recusado('memory.publication.account-mismatch', { conta: c.conta(43) });
  const publicos = ['public', 'internal'].map((visibility) => c.recusado('memory.registration.repository-public', { visibility }, 0, visibility));
  const responder = (caminho: string, status: number): Regra[] => [{ quando: api(caminho), responde: http(status, { message: 'erro' }) }];
  const daForja = [
    c.recusado('forja.nao-achei', { regras: responder(c.f.repositorio, 404) }, 0, 'repositório ausente'),
    c.recusado('forja.sem-login', { regras: responder('user', 401) }, 0, 'sem login'),
    c.recusado('forja.indisponivel', { regras: responder('user', 502) }, 0, 'conta sem resposta'),
  ];
  const foraDaFaixa = [0, -1, 1.5, Number.NaN].map((issue) => c.recusado('forja.pedido-recusado', { issue }, 0, `issue ${issue}`));
  for (const p of foraDaFaixa) assert.equal(p.chamadas.length, 0);
  for (const estado of ['pendente', 'revogada', 'encerrada'] as const) {
    gravarAdesaoRedeEmpresa(c.doBuilder({ estado }), env);
    assert.equal(c.recusado('memory.identity.enrollment-missing', {}, 0, estado).chamadas.length, 0);
  }
  for (const p of [outraConta, ...publicos, ...daForja, ...foraDaFaixa]) assert.equal(p.perguntas.length, 0);
  c.semChave();

  gravarAdesaoRedeEmpresa(c.doBuilder(), env);
  c.aceito();
  // A conta é a do número: com outro login, continua a mesma.
  assert.equal(c.pedir({ conta: c.conta(42, 'outro-login') }).rodar().url, c.f.url);
}));

test('RM121F3-PUBLICAR semissue: issue que não existe ou issues desligadas recusa sem pergunta, sem escrita e sem criar nem trocar a chave', publicandoNasDuasForjas((c, env) => {
  const semIssue = 'memory.publication.issue-missing', naLeitura = (responde: Regra['responde']): Regra[] => [{ quando: api(c.daIssue), responde }];
  const casos: [nome: string, motivo: string, responde: Regra['responde']][] = [
    ['não existe', semIssue, http(404, { message: 'Not Found' })],
    ['issues desligadas ou issue apagada', semIssue, http(410, { message: 'Issues has been disabled in this repository.' })],
    ['transferida para outro repositório', semIssue, http(200, { number: 9, iid: 9 })],
    ['sem permissão', 'forja.sem-permissao', http(403, { message: 'erro' })], ['fora do ar', 'forja.indisponivel', http(502, 'bad gateway')],
  ];
  const recusados = (novaChave: boolean) => {
    for (const [nome, motivo, responde] of casos) {
      const p = c.recusado(motivo, { novaChave, regras: naLeitura(responde) }, 0, `${nome}, nova chave: ${novaChave}`);
      assert.equal(p.perguntas.length, 0, nome);
      assert.ok(p.chamadas.at(-1)!.args.includes(c.daIssue), nome);
    }
  };
  for (const novaChave of [false, true]) { recusados(novaChave); c.semChave(); }

  // Com a chave já criada, a recusa não a troca. O par que passa troca.
  c.aceito();
  const antes = lerChaveDaMaquina(env).machineId;
  for (const novaChave of [false, true]) { recusados(novaChave); assert.equal(lerChaveDaMaquina(env).machineId, antes); }
  assert.equal(c.pedir({ novaChave: true }).rodar().url, c.f.url);
  assert.notEqual(lerChaveDaMaquina(env).machineId, antes);
}));

test('RM121F3-PUBLICAR unica: resposta perdida ou fora do esperado é incerta e não repete a escrita; recusa da forja sai com o código dela', publicandoNasDuasForjas((c) => {
  const naEscrita = (responde: Regra['responde']): Regra[] => [{ quando: api(c.escrita), responde }];
  const incerta = 'memory.publication.uncertain';
  for (const [nome, responde] of [
    ['prazo esgotado', { status: null, stdout: '', stderr: '', sinal: 'SIGTERM', erro: 'ETIMEDOUT' }],
    ['conexão caiu', falhou('connection reset by peer')],
    ['erro 502', http(502, 'bad gateway')],
    ['corpo que não é JSON', http(201, 'criado')],
    ['corpo vazio', http(201, '')],
  ] as [string, Regra['responde']][]) c.recusado(incerta, { regras: naEscrita(responde) }, 1, nome);
  for (const naResposta of [{ id: null }, { id: '1001' }, { body: 'outro texto' }, { user: c.conta(43), author: c.conta(43) }]) {
    c.recusado(incerta, { naResposta }, 1, JSON.stringify(naResposta));
  }
  for (const [status, codigo] of [[401, 'forja.sem-login'], [403, 'forja.sem-permissao'], [404, 'forja.nao-achei'], [422, 'forja.pedido-recusado']] as const) {
    c.recusado(codigo, { regras: naEscrita(http(status, { message: 'erro' })) }, 1, String(status));
  }
  // Na leitura, o limite com prazo curto faz a chamada se repetir; na escrita, não.
  c.recusado('forja.limite', { regras: naEscrita(http(429, { message: 'limite' }, { 'Retry-After': '1' })) }, 1, 'limite');
  c.aceito();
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

test('RM121F3-PRIVADO segredos: chave, conexão, token, login, e-mail e hostname não saem em documento, lista, checks do doctor, log nem ledger', (t: TestContext) => {
  const c = cenario('segredos');
  try {
    // A criação da thread grava o hostname no ledger. Ela vem antes: daqui em diante, só a fila poderia pôr ali os valores do caso.
    const { id: threadId } = novaThread(exigirManifesto(c.dir), { nome: 'segredos', modo: 'auto' }).thread;
    const ledger = path.join(dirThread(c.dir, threadId), 'ledger.jsonl'), ledgerAntes = fs.readFileSync(ledger, 'utf8');
    const unico = () => randomUUID().replaceAll('-', '');
    const [senha, token, loginDaConta, host] = [`s-${unico()}`, `ghp_${unico()}`, `login-${unico()}`, `pc-${unico()}`];
    const email = `pessoa-${unico()}@empresa.invalid`, conexao = `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time`;
    t.mock.method(require('node:os') as typeof os, 'hostname', () => host);
    assert.equal(os.hostname(), host);
    const doHost = path.join(c.casa, 'hostname.cjs');
    fs.writeFileSync(doHost, `require('node:os').hostname = () => ${JSON.stringify(host)};\n`);
    assert.equal(spawnSync('git', ['config', 'user.email', email], { cwd: c.dir }).status, 0);

    const usuario = path.join(c.casa, '.orkastery'), segredo = path.join(usuario, 'segredos', 'time-exemplo');
    const daPessoa = { ORK_USUARIO_DIR: usuario, ORK_FILA_DO_TIME: '0', GH_TOKEN: token, EMAIL: email, GIT_AUTHOR_EMAIL: email, HOSTNAME: host, USER: loginDaConta };
    const env = { ...daPessoa, HOME: c.casa, PATH: c.bin };
    fs.mkdirSync(path.dirname(segredo), { recursive: true, mode: 0o700 });
    fs.writeFileSync(segredo, `${conexao}\n`, { mode: 0o600 });
    gravarAdesaoRedeEmpresa(inscricao({ loginAtual: loginDaConta }), env);
    const orkmind = criarOrkmindDeTeste(c.casa), para = destino({ orkmind: orkmind.caminho });

    // A forja conhece a conta inteira e põe o token no erro. A instância devolve a conexão.
    const repositorio = 'repos/empresa-exemplo/rede', conta = { id: 42, login: loginDaConta, email, name: loginDaConta };
    let corpo = '';
    const comentario = () => http(200, { id: 1001, body: corpo, user: conta, created_at: '2026-12-28T12:00:00Z', updated_at: '2026-12-28T12:00:00Z' });
    const { rodar } = cliFalsa([
      { quando: login, responde: ok(`Logged in to github.com account ${loginDaConta} (${token})\n`) }, { quando: api('user'), responde: http(200, conta) },
      { quando: api(repositorio), responde: http(200, { full_name: 'empresa-exemplo/rede', clone_url: 'https://github.com/empresa-exemplo/rede.git', visibility: 'private' }) },
      ...[5, 6].map((number) => ({ quando: api(`${repositorio}/issues/${number}`), responde: http(200, { number }) })),
      { quando: api(`${repositorio}/issues/5/comments`), responde: (x) => { corpo = JSON.parse(x.entrada!).body; return comentario(); } },
      { quando: api(`${repositorio}/issues/comments/1001`), responde: comentario },
      { quando: api(`${repositorio}/issues/6/comments`), responde: falhou(`authentication failed: ${token} ${email} ${host}`) },
    ]);
    const saidas: [nome: string, texto: string][] = [];
    const guardar = (nome: string, texto: string, contem: string) => { assert.ok(texto.includes(contem), `${nome}: ${texto}`); saidas.push([nome, texto]); };
    const acao = (contem: string, nome: string, posicionais: string[] = [], opcoes: Record<string, string | boolean> = {}) => {
      for (const [lingua, extra] of [['pt-BR', {}], ['en', {}], ['en', { json: true }]] as const) {
        const r = executarCliDoTime(nome, posicionais, { ...opcoes, ...extra }, lingua, env,
          { forja: { rodar, logins: new Map() }, terminal: { interativo: true, perguntar: () => 'publicar' } });
        guardar(`${nome} ${JSON.stringify(opcoes)}`, r.stdout + r.stderr, contem);
      }
    };
    acao('time-exemplo', 'configurar', [], { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo', segredo: 'time-exemplo', orkmind: orkmind.caminho });
    acao('github:github.com/42', 'declarar');
    acao('issuecomment-1001', 'declarar', [], { issue: '5' });
    acao('memory.publication.uncertain', 'declarar', [], { issue: '6' });
    acao('github:github.com/42', 'cadastro', [], { comentario: 'https://github.com/empresa-exemplo/rede/issues/5#issuecomment-1001' });
    acao('builder', 'conferir');

    const { chave, machineId } = lerChaveDaMaquina(env);
    const registro = { ...submitDaPagina.payload, author: { person_id: 'github:github.com/42', machine_id: machineId, profile: 'builder' } };
    const prova = emitirProva({ registroSha256: digest(registro), tenantId: para.tenantId, timeId: para.timeId });
    const { requestId } = enfileirarMemoria({ registro, catalogo: catalogo(), destino: para, requestId: randomUUID(),
      criadoEm: new Date().toISOString(), prova }, { env });
    const comConexao = JSON.stringify({ schema: 'orkmind.team-memory-operation/v1', state: 'refused', error: `memory.x ${conexao}` });
    orkmind.reagir({ padrao: { faz: 'responde', codigo: 1, texto: `${comConexao}\n`, erro: conexao } });
    acao('memory.transport.secret', 'reenviar', [requestId]);
    acao('memory.transport.secret', 'conferir');
    orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } });
    acao('memory.queue.item-uncertain', 'refazer', [requestId]);

    // Os comandos de verdade, dentro do projeto que tem a thread.
    for (const lingua of [PT, EN]) {
      const rodarCli = (...args: string[]) =>
        ((r) => r.stdout + r.stderr)(orkEm(c, c.dir, { ...lingua, ...daPessoa, NODE_OPTIONS: `--require "${doHost}"` }, false, ...args));
      const cli = (contem: string, ...args: string[]) => guardar(args.join(' '), rodarCli(...args), contem);
      cli('memory.transport.secret', 'doctor');
      // `maquina` e `batida` dizem ao dono em que máquina o doctor rodou, e não vêm da fila. Todos os checks ficam na busca.
      const { maquina: nome, batida: _, ...relatorio } = JSON.parse(rodarCli('doctor', '--json')) as Valor;
      assert.equal(nome, host);
      guardar('doctor --json', JSON.stringify(relatorio), 'memory.transport.secret');
      cli(requestId, 'memory', 'time', 'fila');
      cli(requestId, 'memory', 'time', 'reenviar', '--todos', '--json');
      cli(requestId, 'memory', 'time', 'fila', '--json');
      // A volta do laço precisa encontrar o motivo que leva a conexão.
      orkmind.reagir({ padrao: { faz: 'responde', codigo: 1, texto: `${comConexao}\n` } });
      acao('memory.transport.secret', 'reenviar', [requestId]);
      orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.identity.machine-revoked' } });
    }
    const time = path.join(usuario, 'time');
    guardar('pedido', fs.readFileSync(path.join(time, 'fila', `${requestId}.json`), 'utf8'), requestId);
    guardar('estado', fs.readFileSync(path.join(time, 'estado', `${requestId}.json`), 'utf8'), 'memory.');
    guardar('log', fs.readFileSync(path.join(time, 'fila.log'), 'utf8'), 'memory.transport.secret');
    guardar('perfis', fs.readFileSync(path.join(time, 'perfis.json'), 'utf8'), 'builder');
    // A fila não escreve no ledger da thread.
    guardar('ledger', fs.readFileSync(ledger, 'utf8'), threadId);
    assert.equal(fs.readFileSync(ledger, 'utf8'), ledgerAntes);

    const arquivoDaChave = fs.readFileSync(path.join(time, 'maquina.key'), 'utf8'), { d } = chave.export({ format: 'jwk' });
    const semente = Buffer.from(d!, 'base64url');
    const privados: Record<string, string> = { chave: arquivoDaChave.split('\n')[1], jwk: d!, base64: semente.toString('base64'), hex: semente.toString('hex'),
      conexao, senha, banco: 'banco.invalid', token, login: loginDaConta, email, hostname: host };
    const achados = (texto: string) => Object.keys(privados).filter((nome) => texto.includes(privados[nome]));
    for (const [nome, texto] of saidas) assert.deepEqual(achados(texto), [], nome);
    // A mesma busca acha os valores onde eles ficam.
    assert.deepEqual(achados(arquivoDaChave), ['chave']);
    assert.deepEqual(achados(fs.readFileSync(segredo, 'utf8')), ['conexao', 'senha', 'banco']);
    assert.deepEqual(achados(JSON.stringify([rodar({ cmd: 'gh', args: ['auth', 'status'], prazoMs: 1, maxBuffer: 1 }), conta, os.hostname()])),
      ['token', 'login', 'email', 'hostname']);
  } finally { c.limpar(); }
});
