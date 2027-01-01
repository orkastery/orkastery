/**
 * RM-121 F3: os comandos `ork memory time`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do
 * usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonical, digest } from '../src/company-brain-contract';
import type { Locale } from '../src/locale';
import { textosDoEnvio } from '../src/locale-envio-ao-time';
import { AdesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { ACOES_DO_TIME, DependenciasCliDoTime, SaidaCliDoTime, executarCliDoTime } from '../src/team-cli';
import { emitirProva } from '../src/team-confirmation-proof';
import { enfileirarMemoria } from '../src/team-delivery';
import { DestinoDoTime, gravarDestino, lerDestinos } from '../src/team-destination';
import { conferirCadastro, conferirDeclaracao } from '../src/team-identity-contract';
import { criarChaveDaMaquina, lerChaveDaMaquina } from '../src/team-identity-machine';
import type { TerminalDoBuilder } from '../src/team-identity-publication';
import { PedidoDeMemoria, lerItem, listarFila } from '../src/team-queue';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { Regra, api, cliFalsa, http, login, ok } from './forja-cli-falsa';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const corpus = JSON.parse(fs.readFileSync(path.join(raiz, 'core/test/fixtures/team-identity-v1.json'), 'utf8')) as { examples: Valor };
const catalogo = [['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'], ['team', 'time-exemplo']]
  .map(([kind, id]) => ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: 'empresa-exemplo', id, kind, title: id }));
const TITULO = 'Título que o comando não mostra', CONTEUDO = 'Conteúdo que o comando não mostra';
const LINGUAS: readonly Locale[] = ['pt-BR', 'en'];
const atende = { faz: 'atende' as const };
const recusaCom = (motivo: string) => ({ faz: 'recusa' as const, motivo });

interface Casa {
  env: NodeJS.ProcessEnv; usuario: string; orkmind: OrkmindDeTeste; destino: DestinoDoTime; conexao: string;
  /** Os argumentos chegam já separados, como a entrada do CLI os entrega. */
  rodar(acao: string | undefined, posicionais?: string[], opcoes?: Record<string, string | boolean>,
    mais?: { locale?: Locale; dependencias?: DependenciasCliDoTime; env?: NodeJS.ProcessEnv }): SaidaCliDoTime;
  json(...args: Parameters<Casa['rodar']>): Valor;
  enfileirar(quantos: number): PedidoDeMemoria[];
  bytes(requestId: string): Buffer;
  /** Nome e conteúdo de cada arquivo da pasta do usuário. */
  foto(): Record<string, string>;
}

/** Uma casa com inscrição ativa, conexão e `orkmind` de teste. Com `pronta`, também com chave e destino. */
function comCasa(executar: (c: Casa) => void, pronta = true): void {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f3-cli-')));
  try {
    const usuario = path.join(pasta, '.orkastery'), conexao = `postgresql:${'//'}pessoa:s-${randomUUID()}@banco.invalid:5432/time`;
    // Sem o início automático, só o próprio caso entrega.
    const env = { HOME: pasta, PATH: process.env.PATH, ORK_USUARIO_DIR: usuario, ORK_FILA_DO_TIME: '0' };
    fs.mkdirSync(path.join(usuario, 'segredos'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(usuario, 'segredos', 'time-exemplo'), `${conexao}\n`, { mode: 0o600 });
    const rede = { forja: 'github' as const, host: 'github.com', caminho: 'empresa-exemplo/rede' };
    const adesao: AdesaoRedeEmpresa = {
      inscricaoId: 'inscricao-exemplo', empresa: rede, rede, maestroRef: { forja: 'github', host: 'github.com', accountId: 42 },
      loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [rede], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
    };
    gravarAdesaoRedeEmpresa(adesao, env);
    const orkmind = criarOrkmindDeTeste(pasta);
    const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
    if (pronta) { criarChaveDaMaquina(env); gravarDestino(destino, env); }
    let agora = Date.UTC(2026, 11, 28, 12);
    const relogio = () => new Date(agora);
    const rodar: Casa['rodar'] = (acao, posicionais = [], opcoes = {}, mais = {}) =>
      executarCliDoTime(acao, posicionais, opcoes, mais.locale ?? 'pt-BR', { ...env, ...mais.env }, { relogio, ...mais.dependencias });
    const foto = (p: string): [string, string][] => fs.existsSync(p) ? fs.readdirSync(p).sort().flatMap((nome) => {
      const caminho = path.join(p, nome);
      return fs.statSync(caminho).isDirectory() ? foto(caminho) : [[caminho, fs.readFileSync(caminho).toString('base64')] as [string, string]];
    }) : [];
    executar({
      env, usuario, orkmind, destino, conexao, rodar, foto: () => Object.fromEntries(foto(usuario)),
      json: (acao, posicionais, opcoes, mais) => {
        const r = rodar(acao, posicionais, { ...opcoes, json: true }, mais);
        assert.equal(r.stderr, '');
        return { codigo: r.codigo, ...JSON.parse(r.stdout) };
      },
      enfileirar: (quantos) => Array.from({ length: quantos }, () => {
        agora += 1000;
        const registro = { ...corpus.examples.memory_submit.payload, id: `memoria-${agora}`, title: TITULO, content: CONTEUDO,
          author: { person_id: 'github:github.com/42', machine_id: lerChaveDaMaquina(env).machineId, profile: 'builder' } };
        const prova = emitirProva({ registroSha256: digest(registro), tenantId: destino.tenantId, timeId: destino.timeId });
        const { requestId } = enfileirarMemoria({ registro, catalogo, destino, requestId: randomUUID(), criadoEm: relogio().toISOString(), prova },
          { env, relogio });
        return lerItem(requestId, env)!.pedido!;
      }),
      bytes: (requestId) => fs.readFileSync(path.join(usuario, 'time', 'fila', `${requestId}.json`)),
    });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

/** Um terminal que responde `respostas` em ordem e guarda o que perguntou. */
function terminalCom(...respostas: (string | null)[]): TerminalDoBuilder & { perguntas: string[] } {
  const perguntas: string[] = [];
  return { perguntas, interativo: true, perguntar: (texto: string) => { perguntas.push(texto); return respostas.shift() ?? null; } };
}

test('RM121F3-CLI uso: ação desconhecida, opção sem valor, marca com valor e argumento a mais saem 2, sem mudar nada', () => comCasa((c) => {
  const [pedido] = c.enfileirar(1), id = pedido.request_id, antes = c.foto();
  const errados: [string | undefined, string[], Record<string, string | boolean>][] = [
    [undefined, [], {}], ['listar', [], {}], ['toString', [], {}], ['FILA', [], {}],
    ['fila', ['sobra'], {}], ['fila', [], { tenant: 'empresa-exemplo' }], ['fila', [], { json: 'texto' }], ['fila', [], { confirmar: true }],
    ['configurar', [], {}], ['configurar', [], { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo' }],
    ['configurar', [], { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo', segredo: true }],
    ['declarar', [], { tenant: true }], ['declarar', [], { tenant: ' ' }], ['declarar', [], { 'nova-chave': 'sim' }],
    ...['0', '-1', '1.5', '5x', '#5', '9'.repeat(20)].map((issue): [string, string[], Valor] => ['declarar', [], { issue }]),
    ['cadastro', [], {}], ['cadastro', [], { comentario: true }], ['conferir', [], { time: true }],
    ['reenviar', [], {}], ['reenviar', [id], { todos: true }], ['reenviar', [], { todos: id }], ['reenviar', [id, id], {}],
    ['refazer', [], {}], ['refazer', [id], { confirmar: true }],
    // `descartar --confirmar <id>`: o leitor de argumentos junta os dois, e isso não é uma confirmação.
    ['descartar', [], { confirmar: id }], ['descartar', [id], { confirmar: 'true' }], ['descartar', [], { confirmar: true }], ['descartar', [id], {}],
    ['entregar', [], { silencioso: 'texto' }], ['entregar', [id], {}],
  ];
  for (const [acao, posicionais, opcoes] of errados) {
    const nome = JSON.stringify([acao, posicionais, opcoes]), r = c.rodar(acao, posicionais, opcoes);
    assert.equal(r.codigo, 2, nome);
    if (opcoes.json === undefined) {
      assert.equal(r.stdout, '', nome);
      assert.match(r.stderr, /^memory\.usage\.invalid: .+\n(?:Aviso: .+\n)*Ação: .+\nuso: ork memory time /, nome);
      // Com a ação certa, só o uso dela; sem ela, o de todas.
      const usos = r.stderr.split('\n').filter((l) => l.startsWith('uso: '));
      assert.equal(usos.length, ACOES_DO_TIME.some((a) => a === acao) ? 1 : 19, nome);
    } else assert.equal(JSON.parse(r.stdout).motivo, 'memory.usage.invalid', nome);
  }
  assert.deepEqual(c.foto(), antes);
  assert.equal(c.orkmind.chamadas().length, 0);
  // Os pares certos.
  assert.equal(c.rodar('fila').codigo, 0);
  assert.equal(c.rodar('entregar', [], { silencioso: true }).codigo, 0);
  assert.deepEqual(Object.keys(c.orkmind.guardados()), [id]);
}));

test('RM121F3-CLI recusa: sai 1 com motivo, mensagem e próxima ação, e a saída padrão fica vazia', () => comCasa((c) => {
  const recusado = (motivo: string, acao: string, posicionais: string[] = [], opcoes: Valor = {}, mais: Parameters<Casa['rodar']>[3] = {}) => {
    const r = c.rodar(acao, posicionais, opcoes, mais), nome = `${acao}: ${motivo}`;
    assert.deepEqual([r.codigo, r.stdout], [1, ''], `${nome}\n${r.stderr}`);
    const [primeira, ...resto] = r.stderr.trimEnd().split('\n');
    assert.ok(primeira.startsWith(`${motivo}: `) && primeira.length > motivo.length + 10, r.stderr);
    assert.match(resto.at(-1)!, /^Ação: .{10,}/, nome);
    return r.stderr;
  };
  recusado('memory.destination.missing', 'conferir');
  recusado('memory.destination.missing', 'declarar');
  recusado('memory.queue.item-missing', 'reenviar', [randomUUID()]);
  recusado('memory.queue.item-missing', 'refazer', ['../maquina']);
  recusado('memory.queue.item-missing', 'descartar', [randomUUID()]);
  recusado('memory.queue.item-missing', 'descartar', [randomUUID()], { confirmar: true });

  const opcoes = { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo', segredo: 'time-exemplo', orkmind: c.orkmind.caminho };
  const configurar = (motivo: string, troca: Valor) => recusado(motivo, 'configurar', [], { ...opcoes, ...troca });
  configurar('memory.identity.enrollment-missing', { inscricao: 'outra-inscricao' });
  assert.match(configurar('memory.configuration.missing', { segredo: 'nao-existe' }), /\(dsn\.arquivo-ausente\)\n/);
  assert.match(configurar('memory.configuration.missing', { segredo: '../fora' }), /\(dsn\.arquivo-invalido\)\n/);
  configurar('memory.destination.invalid', { orkmind: 'orkmind' });
  configurar('memory.destination.invalid', { tenant: 'com espaço' });
  const { orkmind: _, ...semOrkmind } = opcoes;
  recusado('memory.transport.unavailable', 'configurar', [], semOrkmind, { env: { PATH: '' } });
  assert.deepEqual(lerDestinos(c.env), []);

  // O par que passa: o caminho sai do PATH, e a conexão não é gravada.
  const r = c.rodar('configurar', [], semOrkmind, { env: { PATH: path.dirname(c.orkmind.caminho) } });
  assert.deepEqual([r.codigo, r.stderr], [0, '']);
  assert.match(r.stdout, /^Destino gravado: time time-exemplo \(tenant empresa-exemplo\)\.\n.*ork memory time declarar/);
  assert.deepEqual(lerDestinos(c.env), [c.destino]);
  assert.ok(!fs.readFileSync(path.join(c.usuario, 'time-destinos.json'), 'utf8').includes(c.conexao));

  recusado('memory.identity.key-missing', 'conferir');
  const declaracao = c.rodar('declarar');
  assert.equal(declaracao.codigo, 0);
  // A saída padrão é só o documento, e o conselho fica na de erro.
  assert.equal(declaracao.stdout, `${canonical(conferirDeclaracao(JSON.parse(declaracao.stdout)))}\n`);
  assert.match(declaracao.stderr, /--issue N/);
  // Recusa da instância: com texto próprio, e com o texto geral e sem conselho sobre a fila.
  c.orkmind.reagir({ padrao: recusaCom('memory.identity.machine-unknown') });
  assert.match(recusado('memory.identity.machine-unknown', 'conferir'), /peça o cadastro ao operador/);
  c.orkmind.reagir({ padrao: recusaCom('memory.access.forbidden') });
  assert.match(recusado('memory.access.forbidden', 'conferir'), /a instância recusou o pedido\nAção: peça ao operador/);
  c.orkmind.reagir({ padrao: atende, perfil: 'maintainer' });
  const conferido = c.rodar('conferir');
  assert.equal(conferido.codigo, 0, conferido.stderr);
  for (const texto of ['time-exemplo', 'github:github.com/42', lerChaveDaMaquina(c.env).machineId, 'maintainer']) assert.ok(conferido.stdout.includes(texto), texto);

  // Dois times do mesmo tenant: a declaração é a mesma, e só `conferir` precisa saber o time.
  gravarDestino({ ...c.destino, timeId: 'outro-time' }, c.env);
  recusado('memory.destination.ambiguous', 'conferir');
  assert.equal(c.rodar('conferir', [], { time: 'outro-time' }).codigo, 0);
  assert.equal(JSON.parse(c.rodar('declarar').stdout).machine_id, JSON.parse(declaracao.stdout).machine_id);
  gravarDestino({ ...c.destino, tenantId: 'outro-tenant' }, c.env);
  recusado('memory.destination.ambiguous', 'declarar');
  assert.equal(JSON.parse(c.rodar('declarar', [], { tenant: 'outro-tenant' }).stdout).tenant_id, 'outro-tenant');

  // Erro sem motivo tipado não vira recusa.
  assert.throws(() => c.rodar('entregar', [], {}, { dependencias: { relogio: () => { throw new Error('disco cheio'); } } }), /disco cheio/);
}, false));

test('RM121F3-CLI chave: trocar a chave e publicar pedem a palavra no terminal, e o cadastro lê o que foi publicado', () => comCasa((c) => {
  const antes = lerChaveDaMaquina(c.env).machineId;
  const trocar = (terminal: TerminalDoBuilder, env = {}) =>
    c.rodar('declarar', [], { 'nova-chave': true }, { dependencias: { terminal }, env });
  for (const [motivo, r] of [
    ['memory.publication.unconfirmed', trocar(terminalCom('sim'))], ['memory.publication.unconfirmed', trocar(terminalCom(null))],
    ['memory.publication.terminal-required', trocar({ ...terminalCom('trocar'), interativo: false })],
    ['memory.publication.dispatched-session', trocar(terminalCom('trocar'), { ORK_DISPATCH_ID: 'despacho-exemplo' })],
  ] as const) {
    assert.deepEqual([r.codigo, r.stdout, r.stderr.startsWith(`${motivo}: `)], [1, '', true], r.stderr);
  }
  assert.equal(lerChaveDaMaquina(c.env).machineId, antes);
  const terminal = terminalCom('trocar');
  const trocada = trocar(terminal);
  assert.equal(trocada.codigo, 0, trocada.stderr);
  assert.match(terminal.perguntas[0], /outro cadastro.*\nDigite trocar para trocar: $/);
  assert.notEqual(JSON.parse(trocada.stdout).machine_id, antes);
  assert.equal(JSON.parse(trocada.stdout).machine_id, lerChaveDaMaquina(c.env).machineId);

  // Publicação e cadastro, com a forja falsa. A escrita fica guardada, e a leitura a devolve.
  const repositorio = 'repos/empresa-exemplo/rede';
  let corpo = '';
  const comentario = (): Valor => ({ id: 1001, node_id: 'no-1001', body: corpo, user: { id: 42, login: 'login-exemplo' },
    created_at: '2026-12-28T12:00:00Z', updated_at: '2026-12-28T12:00:00Z' });
  const regras: Regra[] = [
    { quando: login, responde: ok('') },
    { quando: api(repositorio), responde: http(200, { full_name: 'empresa-exemplo/rede', clone_url: 'https://github.com/empresa-exemplo/rede.git', visibility: 'private' }) },
    { quando: api('user'), responde: http(200, { id: 42, login: 'login-exemplo' }) },
    { quando: api(`${repositorio}/issues/5`), responde: http(200, { number: 5 }) },
    { quando: api(`${repositorio}/issues/5/comments`), responde: (x) => { corpo = JSON.parse(x.entrada!).body; return http(201, comentario()); } },
    { quando: api(`${repositorio}/issues/comments/1001`), responde: () => http(200, comentario()) },
  ];
  const forja = () => ({ rodar: cliFalsa(regras).rodar, logins: new Map() });
  const publicar = (terminal: TerminalDoBuilder) =>
    c.rodar('declarar', [], { issue: '5' }, { dependencias: { terminal, forja: forja() } });
  assert.match(publicar(terminalCom('trocar')).stderr, /^memory\.publication\.unconfirmed: /);
  assert.equal(corpo, '');
  const daPublicacao = terminalCom('publicar'), publicada = publicar(daPublicacao);
  const url = 'https://github.com/empresa-exemplo/rede/issues/5#issuecomment-1001';
  assert.deepEqual([publicada.codigo, publicada.stdout], [0, `${url}\n`], publicada.stderr);
  // O builder vê onde, com qual conta e o corpo inteiro antes de responder.
  for (const texto of ['github.com/empresa-exemplo/rede', 'issue 5', 'login-exemplo (42)', corpo, 'Digite publicar']) {
    assert.ok(daPublicacao.perguntas[0].includes(texto), texto);
  }

  // As issues desligadas são recusadas antes da troca: a chave continua a mesma, e o builder lê o que fazer.
  const semIssues: Regra[] = [{ quando: api(`${repositorio}/issues/5`), responde: http(410, { message: 'erro' }) }, ...regras];
  const daRecusa = terminalCom('trocar'), chaveAntes = lerChaveDaMaquina(c.env).machineId;
  const recusada = c.rodar('declarar', [], { issue: '5', 'nova-chave': true },
    { dependencias: { terminal: daRecusa, forja: { rodar: cliFalsa(semIssues).rodar, logins: new Map() } } });
  assert.deepEqual([recusada.codigo, recusada.stdout, daRecusa.perguntas.length], [1, '', 1]);
  assert.match(recusada.stderr, /^memory\.publication\.issue-missing: .*issues dele estão desligadas\nAção: .*a chave não mudou$/m);
  assert.equal(lerChaveDaMaquina(c.env).machineId, chaveAntes);

  const cadastrar = (comentarioUrl: string) =>
    c.rodar('cadastro', [], { comentario: comentarioUrl }, { dependencias: { forja: forja() } });
  const feito = cadastrar(url);
  assert.deepEqual([feito.codigo, feito.stderr], [0, '']);
  // Uma linha de JSON e mais nada: é a entrada do `add-machine`.
  assert.equal(feito.stdout, `${canonical(conferirCadastro(JSON.parse(feito.stdout)))}\n`);
  assert.equal(JSON.parse(feito.stdout).machine.machine_id, lerChaveDaMaquina(c.env).machineId);
  const outra = cadastrar(url.replace('/rede/', '/outra/'));
  assert.deepEqual([outra.codigo, outra.stdout, outra.stderr.split(':')[0]], [1, '', 'memory.registration.repository-mismatch']);
  corpo += '\n';
  assert.deepEqual([cadastrar(url).stdout, cadastrar(url).stderr.split(':')[0]], ['', 'memory.registration.body-invalid']);
  // Erro da forja sai com o código dela.
  regras.splice(1, 1, { quando: api(repositorio), responde: http(403, { message: 'erro' }) });
  assert.match(cadastrar(url).stderr, /^forja\.sem-permissao: .+\nAção: /);
}));

test('RM121F3-CLI json: a saída --json é a mesma em português e em inglês, só com dados', () => comCasa((c) => {
  const [recusado, incerto, novo] = c.enfileirar(3), ilegivel = randomUUID();
  fs.writeFileSync(path.join(c.usuario, 'time', 'fila', `${ilegivel}.json`), '{', { mode: 0o600 });
  c.orkmind.reagir({ padrao: atende, porPedido: { [recusado.request_id]: recusaCom('memory.identity.signature-invalid'), [incerto.request_id]: { faz: 'guarda-e-cai' } } });
  for (const { request_id: id } of [recusado, incerto]) assert.equal(c.rodar('reenviar', [id]).codigo, 1);
  const nasDuas = (acao: string | undefined, posicionais: string[] = [], opcoes: Valor = {}): Valor => {
    const [pt, en] = LINGUAS.map((locale) => c.rodar(acao, posicionais, { ...opcoes, json: true }, { locale }));
    assert.deepEqual(en, pt, String(acao));
    assert.equal(pt.stderr, '');
    for (const privado of [TITULO, CONTEUDO, c.conexao, 'login-exemplo']) assert.ok(!pt.stdout.includes(privado));
    const { contrato, operacao, ...dados } = JSON.parse(pt.stdout) as Valor;
    assert.deepEqual([contrato, operacao, dados.ok], ['ork.time-cli/v1', acao === 'listar' ? null : acao, pt.codigo === 0]);
    return { codigo: pt.codigo, ...dados };
  };
  const doItem = (pedido: PedidoDeMemoria) => ({ requestId: pedido.request_id, legivel: true, tenantId: 'empresa-exemplo', timeId: 'time-exemplo', criadoEm: pedido.created_at });
  const { ultimaTentativaEm, proximaTentativaEm } = lerItem(incerto.request_id, c.env)!.estado!;
  assert.deepEqual(nasDuas('fila'), { codigo: 0, ok: true, itens: [
    { ...doItem(recusado), tentativas: 1, motivo: 'memory.identity.signature-invalid', ultimaTentativaEm, proximaTentativaEm: null, esperaBuilder: true, incerta: false, faltaPr: false },
    { ...doItem(incerto), tentativas: 1, motivo: 'memory.transport.invalid', ultimaTentativaEm, proximaTentativaEm, esperaBuilder: false, incerta: true, faltaPr: false },
    { ...doItem(novo), tentativas: 0, motivo: null, ultimaTentativaEm: null, proximaTentativaEm: null, esperaBuilder: false, incerta: false, faltaPr: false },
    { requestId: ilegivel, legivel: false, tenantId: null, timeId: null, criadoEm: null, tentativas: 0, motivo: 'memory.queue.item-unreadable',
      ultimaTentativaEm: null, proximaTentativaEm: null, esperaBuilder: false, incerta: false, faltaPr: false },
  ] });
  assert.deepEqual(nasDuas('listar'), { codigo: 2, ok: false, motivo: 'memory.usage.invalid' });
  assert.deepEqual(nasDuas('refazer', [incerto.request_id]), { codigo: 1, ok: false, motivo: 'memory.queue.item-uncertain' });
  assert.deepEqual(nasDuas('descartar', [incerto.request_id]), { codigo: 2, ok: false, motivo: 'memory.usage.invalid', requestId: incerto.request_id, incerta: true });
  assert.deepEqual(nasDuas('configurar', [], { inscricao: 'inscricao-exemplo', tenant: 'empresa-exemplo', time: 'time-exemplo', segredo: 'nao-existe' }),
    { codigo: 1, ok: false, motivo: 'memory.configuration.missing', causa: 'dsn.arquivo-ausente' });
  assert.equal(nasDuas('conferir').identidade.perfil, 'builder');
  const { declaracao, url } = nasDuas('declarar');
  assert.deepEqual([conferirDeclaracao(declaracao), url], [declaracao, null]);

  // Em texto, a mesma fila muda com a língua e também não mostra o conteúdo.
  const [pt, en] = LINGUAS.map((locale) => c.rodar('fila', [], {}, { locale }).stdout);
  assert.match(pt, /^4 envios na fila\n.*, criado em .*\n {2}1 tentativa; último motivo: memory\.identity\.signature-invalid; espera o builder\n/);
  assert.match(pt, /; próxima tentativa em .*; a instância pode já ter recebido\n.*\n {2}nenhuma tentativa; pronto para sair\n.* não pode ser lido \(memory\.queue\.item-unreadable\)\n$/);
  assert.match(en, /^4 submissions in the queue\n.*, created at .*\n {2}1 attempt; last reason: /);
  for (const texto of [pt, en]) for (const privado of [TITULO, CONTEUDO, c.conexao, '2026-12-28T']) assert.ok(!texto.includes(privado), privado);
}));

test('RM121F3-CLI textos: todo motivo e todo texto existem nas duas línguas, com as mesmas chaves e sem travessão', () => {
  /** Um exemplo dos argumentos de cada texto montado. Texto novo sem exemplo reprova. */
  const item = { requestId: 'id', destino: 'destino', criado: 'data', tentativas: 2, motivo: 'motivo', proxima: 'data', esperaBuilder: false, incerta: true };
  const exemplos: Record<string, unknown[][]> = {
    'cli.item': [[item], [{ ...item, destino: null }], [{ ...item, tentativas: 0, motivo: null, proxima: null, incerta: false }], [{ ...item, tentativas: 1, esperaBuilder: true }]],
    'cli.perguntaDaPublicacao': [[{ host: 'host', repositorio: 'rede', issue: 5, conta: { id: 42, login: 'conta' }, corpo: '{}' }, 'publicar']],
    ...Object.fromEntries(['doctor.itens', 'doctor.esperamBuilder', 'doctor.esperamSoOPr', 'doctor.ilegiveis', 'cli.itens'].map((k) => [k, [[0], [1], [2]]])),
    'cli.rodada': [[1, 0, 0], [2, 1, 3], [0, 0, 0, 1], [2, 1, 3, 2]],
  };
  const folhas = (v: unknown, chave = ''): [string, string[]][] => {
    if (typeof v === 'string') return [[chave, [v]]];
    if (typeof v === 'function') return [[chave, (exemplos[chave] ?? [['um', 'dois', 'três']]).map((args) => String(v(...args)))]];
    return Object.entries(v as Valor).flatMap(([k, x]) => folhas(x, chave ? `${chave}.${k}` : k));
  };
  const [pt, en] = LINGUAS.map((locale) => folhas(textosDoEnvio(locale)));
  assert.deepEqual(en.map(([k]) => k), pt.map(([k]) => k));
  // Só estes são iguais nas duas línguas: a linha de comando sem palavra traduzida.
  const iguais = new Set(['declarar', 'cadastro', 'conferir', 'fila', 'reenviar', 'refazer', 'descartar', 'entregar',
    'catalogo', 'rascunhos', 'previa', 'confirmar', 'apagar', 'revisar', 'pedidos'].map((a) => `uso.${a}`));
  pt.forEach(([chave, textos], i) => textos.forEach((texto, n) => {
    const ingles = en[i][1][n];
    for (const t of [texto, ingles]) {
      assert.ok(t.trim() && !/undefined|\[object/.test(t), `${chave}: ${t}`);
      assert.ok(![0x2013, 0x2014].some((codigo) => t.includes(String.fromCharCode(codigo))), `${chave} tem travessão`);
    }
    assert.equal(texto === ingles, iguais.has(chave), `${chave}: ${texto}`);
    // Comandos, arquivos e opções citados são os mesmos.
    const citados = (t: string) => (t.match(/`[^`]+`|--[a-z-]+/g) ?? []).sort();
    if (/^(?:motivos|daMarcacao|cli)\./.test(chave)) assert.deepEqual(citados(ingles), citados(texto), chave);
  }));

  // Todo motivo que o código do envio escreve e que não é da referência tem texto.
  const fontes = fs.readdirSync(path.join(raiz, 'core/src')).filter((nome) => /^(?:team-(?!memory-contract).*|mcp-team-memory)\.ts$/.test(nome));
  const escritos = new Set(fontes.flatMap((nome) =>
    [...fs.readFileSync(path.join(raiz, 'core/src', nome), 'utf8').matchAll(/'(memory\.(?:destination|queue|publication|registration|transport|usage|draft|confirmation|candidate|catalog|mandatory|decision|list)\.[a-z-]+)'/g)].map((m) => m[1])));
  for (const motivo of ['enrollment-missing', 'host-mismatch', 'key-missing', 'key-invalid', 'text-invalid', 'profile-missing']) escritos.add(`memory.identity.${motivo}`);
  // Os 32 da F3, o perfil que falta, o uso errado, os 19 da F4, os 6 do PR da F5 e os 3 da leitura da F6a. Menos que isso é a varredura que deixou de achar.
  assert.ok(escritos.size >= 62, String(escritos.size));
  assert.equal([...escritos].filter((motivo) => motivo.startsWith('memory.list.')).length, 3);
  for (const locale of LINGUAS) {
    const { motivos, uso } = textosDoEnvio(locale);
    for (const motivo of escritos) assert.ok(Object.hasOwn(motivos, motivo), `${motivo} em ${locale}`);
    for (const acao of ACOES_DO_TIME) assert.ok(uso[acao].startsWith(`ork memory time ${acao} `), acao);
  }
  assert.equal(ACOES_DO_TIME.length, 19);
});

test('RM121F3-CLI reenviar: manda os bytes do arquivo, e --todos envia cada um uma vez', () => comCasa((c) => {
  const [um, dois, tres] = c.enfileirar(3), bytes = [um, dois, tres].map((p) => c.bytes(p.request_id));
  c.orkmind.reagir({ padrao: recusaCom('memory.identity.signature-invalid') });
  const recusado = c.rodar('reenviar', [um.request_id]);
  assert.deepEqual([recusado.codigo, recusado.stdout], [1, '']);
  assert.match(recusado.stderr, /^memory\.identity\.signature-invalid: a instância recusou o pedido\nAção: o envio espera você: /);
  c.orkmind.reagir({ padrao: recusaCom('memory.access.forbidden') });
  assert.match(c.rodar('reenviar', [um.request_id]).stderr, /Ação: o envio continua na fila e será repetido/);
  assert.deepEqual(c.bytes(um.request_id), bytes[0]);

  c.orkmind.reagir({ padrao: atende });
  const enviado = c.rodar('reenviar', [um.request_id]);
  assert.deepEqual(enviado, { codigo: 0, stdout: `Enviado: ${um.request_id} (recebido).\n`, stderr: '' });
  assert.deepEqual(c.orkmind.entradas(), [bytes[0], bytes[0], bytes[0]]);

  // Com uma falha, `--todos` sai 1 e ainda conta o que foi feito.
  c.orkmind.reagir({ padrao: atende, porPedido: { [dois.request_id]: recusaCom('memory.identity.machine-revoked') } });
  const parcial = c.rodar('reenviar', [], { todos: true });
  assert.equal(parcial.codigo, 1);
  assert.equal(parcial.stdout, `Não enviado: ${dois.request_id} (memory.identity.machine-revoked).\nEnviado: ${tres.request_id} (recebido).\n1 enviado, 1 com falha, 0 sem tentativa nesta rodada.\n`);
  assert.match(parcial.stderr, /^memory\.identity\.machine-revoked: /);
  assert.deepEqual(c.orkmind.entradas().slice(3), [bytes[1], bytes[2]]);

  // O que espera o builder também vai, e a fila vazia não é erro.
  c.orkmind.reagir({ padrao: atende });
  const todos = c.json('reenviar', [], { todos: true });
  assert.deepEqual([todos.codigo, todos.ok, todos.semEnvio, todos.tentativas.map((x: Valor) => [x.requestId, x.motivo])], [0, true, 0, [[dois.request_id, null]]]);
  assert.deepEqual(c.orkmind.entradas().slice(5), [bytes[1]]);
  assert.deepEqual(listarFila(c.env), []);
  assert.equal(c.rodar('reenviar', [], { todos: true }).codigo, 0);
  assert.equal(c.rodar('fila').stdout, 'Fila vazia.\n');

  // Com a trava ocupada, o comando é recusado, e a entrega automática termina com 0.
  const [outro] = c.enfileirar(1), trava = adquirirTravaPortatil(path.join(c.usuario, 'time', 'entrega'), 'outro entregador')!;
  const semEsperar = { dependencias: { esperarTravaMs: 0 } };
  assert.match(c.rodar('reenviar', [outro.request_id], {}, semEsperar).stderr, /^memory\.queue\.busy: /);
  assert.deepEqual(c.rodar('entregar', [], {}, semEsperar), { codigo: 0, stdout: 'Outra entrega está em andamento. Nada foi feito.\n', stderr: '' });
  trava.liberar();
  // `entregar` termina com 0 mesmo com falha no item, e com `--silencioso` não escreve nada.
  c.orkmind.reagir({ padrao: recusaCom('memory.instance.unavailable') });
  assert.deepEqual(c.rodar('entregar', [], { silencioso: true }), { codigo: 0, stdout: '', stderr: '' });
  assert.equal(lerItem(outro.request_id, c.env)!.estado!.ultimoMotivo, 'memory.instance.unavailable');
  assert.equal(c.orkmind.chamadas().length, 7);
}));

test('RM121F3-CLI refazer: só item recusado e sem a marca é refeito', () => comCasa((c) => {
  const [recusado, incerto, nunca] = c.enfileirar(3);
  c.orkmind.reagir({ padrao: recusaCom('memory.identity.signature-invalid'), porPedido: { [incerto.request_id]: { faz: 'guarda-e-cai' } } });
  for (const { request_id: id } of [recusado, incerto]) assert.equal(c.rodar('reenviar', [id]).codigo, 1);
  const antes = c.foto();
  const semMudar = (pedido: PedidoDeMemoria, motivo: string) => {
    const r = c.rodar('refazer', [pedido.request_id]);
    assert.deepEqual([r.codigo, r.stdout, r.stderr.split(':')[0]], [1, '', motivo]);
    const depois = c.foto();
    for (const nome of Object.keys(antes)) assert.equal(depois[nome], antes[nome], `${motivo}: ${nome}`);
  };
  semMudar(nunca, 'memory.queue.item-not-refused');
  semMudar(incerto, 'memory.queue.item-uncertain');
  semMudar(recusado, 'memory.identity.profile-missing');

  assert.equal(c.rodar('conferir').codigo, 1);
  c.orkmind.reagir({ padrao: atende });
  assert.equal(c.rodar('conferir').codigo, 0);
  const r = c.json('refazer', [recusado.request_id]);
  assert.deepEqual([r.codigo, r.substitui, r.entregaIniciada], [0, recusado.request_id, false]);
  assert.notEqual(r.requestId, recusado.request_id);
  assert.deepEqual(listarFila(c.env).map((i) => i.requestId).sort(), [incerto.request_id, nunca.request_id, r.requestId].sort());
  assert.equal(c.rodar('reenviar', [r.requestId]).codigo, 0);
  assert.equal(c.orkmind.guardados()[r.requestId], r.requestHash);

  // Em texto, o comando diz os dois ids e que a entrega não começou sozinha.
  c.orkmind.reagir({ padrao: recusaCom('memory.identity.signature-invalid') });
  c.rodar('reenviar', [nunca.request_id]);
  const texto = c.rodar('refazer', [nunca.request_id]);
  assert.match(texto.stdout, new RegExp(`^Refeito: ${nunca.request_id} saiu da fila, e [0-9a-f-]{36} entrou no lugar\\.\\n.*ork memory time entregar`));
}));

test('RM121F3-CLI descartar: sem --confirmar nada sai, e item incerto traz o aviso', () => comCasa((c) => {
  const [certo, incerto] = c.enfileirar(2), ilegivel = randomUUID();
  fs.writeFileSync(path.join(c.usuario, 'time', 'fila', `${ilegivel}.json`), '{', { mode: 0o600 });
  c.orkmind.reagir({ padrao: { faz: 'guarda-e-cai' } });
  assert.equal(c.rodar('reenviar', [incerto.request_id]).codigo, 1);
  const antes = c.foto(), aviso = /^Aviso: a instância pode já ter recebido este envio/m;
  for (const [id, avisa] of [[certo.request_id, false], [incerto.request_id, true], [ilegivel, false]] as const) {
    const r = c.rodar('descartar', [id]);
    assert.deepEqual([r.codigo, r.stdout], [2, '']);
    assert.match(r.stderr, /^Aviso: nada foi descartado; repita com `--confirmar`/m);
    assert.equal(aviso.test(r.stderr), avisa, r.stderr);
  }
  assert.deepEqual(c.foto(), antes);
  for (const [id, avisa] of [[certo.request_id, false], [incerto.request_id, true], [ilegivel, false]] as const) {
    const r = c.rodar('descartar', [id], { confirmar: true });
    assert.deepEqual([r.codigo, r.stdout], [0, `Descartado: ${id}.\n`]);
    assert.equal(aviso.test(r.stderr), avisa, r.stderr);
    assert.equal(lerItem(id, c.env), null);
  }
  assert.deepEqual(listarFila(c.env), []);
}));
