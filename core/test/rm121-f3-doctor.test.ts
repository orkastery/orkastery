/**
 * RM-121 F3: o check `fila do time` do `ork doctor`. Nenhum caso fala com banco ou `orkmind` reais, nem usa a casa do
 * usuário. O `orkmind` de teste só é aberto pela entrega que prepara a fila, nunca pelo doctor.
 */
import { test, TestContext } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { relatorio } from '../src/doctor';
import { checarFilaDoTime } from '../src/doctor-fila-do-time';
import { Locale, comLocale } from '../src/locale';
import { entregarFila } from '../src/team-delivery';
import { DestinoDoTime, gravarDestino } from '../src/team-destination';
import { chavePublicaDaMaquina, machineIdDaChavePublica, montarPedido } from '../src/team-identity-contract';
import { EstadoDoItem, PedidoDeMemoria, gravarEstado, gravarPedido, listarFila, removerItem } from '../src/team-queue';
import type { Check } from '../src/types';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';
import { cenario, EN, orkEm, PT } from './locale-apoio';

type Valor = Record<string, any>;
const raiz = path.resolve(__dirname, '../../..');
const corpus = JSON.parse(fs.readFileSync(path.join(raiz, 'core/test/fixtures/team-identity-v1.json'), 'utf8')) as { examples: Valor };
const { privateKey: chave } = generateKeyPairSync('ed25519');
const maquina = { machineId: machineIdDaChavePublica(chavePublicaDaMaquina(chave)), chave };
const TITULO = 'Título que o doctor não mostra', CONTEUDO = 'Conteúdo que o doctor não mostra';
/** Meio-dia de 28/12/2026 mais tantos minutos. */
const hora = (minuto = 0): Date => new Date(Date.UTC(2026, 11, 28, 12, minuto));

/** Um envio de memória assinado, criado no minuto pedido. */
function envio(minuto: number, timeId = 'time-exemplo', tenantId = 'empresa-exemplo'): PedidoDeMemoria {
  const personId = 'github:github.com/42';
  const catalogo = [['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'], ['team', timeId]]
    .map(([kind, id]) => ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: tenantId, id, kind, title: id }));
  return montarPedido({
    requestId: randomUUID(), tenantId, teamId: timeId, personId, maquina, hora: hora(minuto), operacao: 'memory.submit', catalogo,
    registro: { ...corpus.examples.memory_submit.payload, tenant_id: tenantId, team_id: timeId, title: TITULO, content: CONTEUDO,
      author: { person_id: personId, machine_id: maquina.machineId, profile: 'builder' } },
  }) as PedidoDeMemoria;
}

const estadoDe = (minuto: number, ultimoMotivo: string, mudancas: Partial<EstadoDoItem> = {}): EstadoDoItem => ({
  tentativas: 1, ultimoMotivo, ultimaTentativaEm: hora(minuto).toISOString(), proximaTentativaEm: hora(minuto + 1).toISOString(),
  incerta: false, esperaBuilder: false, substituto: null, ...mudancas,
});

/** Uma casa com a conexão e o `orkmind` de teste, sem destino e sem fila. A conexão é montada na execução. */
interface Casa {
  casa: string; usuario: string; env: NodeJS.ProcessEnv; orkmind: OrkmindDeTeste; conexao: string; senha: string;
  destino(timeId?: string, tenantId?: string): DestinoDoTime;
  por(...pedidos: PedidoDeMemoria[]): PedidoDeMemoria[];
}
function prepararCasa(casa: string): Casa {
  const usuario = path.join(casa, '.orkastery'), senha = `s-${randomUUID()}`;
  const conexao = `postgresql:${'//'}pessoa:${senha}@banco.invalid:5432/time`;
  const env = { HOME: casa, PATH: process.env.PATH, ORK_USUARIO_DIR: usuario, ORK_FILA_DO_TIME: '0' };
  fs.mkdirSync(path.join(usuario, 'segredos'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(usuario, 'segredos', 'time-exemplo'), `${conexao}\n`, { mode: 0o600 });
  const orkmind = criarOrkmindDeTeste(casa);
  return {
    casa, usuario, env, orkmind, conexao, senha,
    destino: (timeId = 'time-exemplo', tenantId = 'empresa-exemplo') => {
      const destino = { inscricaoId: 'inscricao-exemplo', tenantId, timeId, orkmind: orkmind.caminho, segredo: 'time-exemplo' };
      gravarDestino(destino, env);
      return destino;
    },
    por: (...pedidos) => { for (const pedido of pedidos) gravarPedido(pedido, env); return pedidos; },
  };
}
function comCasa(executar: (c: Casa) => void): void {
  const casa = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f3-doctor-')));
  try { executar(prepararCasa(casa)); } finally { fs.rmSync(casa, { recursive: true, force: true }); }
}

const checar = (c: Casa, minuto = 180, locale: Locale = 'pt-BR'): Check[] =>
  comLocale(locale, () => checarFilaDoTime({ env: c.env, agora: hora(minuto) }));
const texto = (checks: readonly Check[]): string => checks.map((x) => `${x.detalhe}\n${x.correcao ?? ''}`).join('\n');
const daFila = (checks: readonly Check[]): Check[] => checks.filter((x) => x.nome === 'fila do time');

/** Nome, modo, inode, data e conteúdo de tudo o que há na pasta. */
const foto = (pasta: string): unknown[] => fs.readdirSync(pasta).sort().flatMap((nome) => {
  const caminho = path.join(pasta, nome), st = fs.lstatSync(caminho);
  return [[caminho, st.mode, st.ino, st.mtimeMs, st.isFile() ? fs.readFileSync(caminho).toString('base64') : ''],
    ...(st.isDirectory() ? foto(caminho) : [])];
});

test('RM121F3-DOCTOR pendente: warn com quantidade, envio mais antigo, time e último motivo, sem reprovar', () => comCasa((c) => {
  c.destino();
  assert.deepEqual(checar(c), [{ nome: 'fila do time', nivel: 'ok', detalhe: 'time time-exemplo (tenant empresa-exemplo): fila vazia' }]);

  // A tentativa mais recente é a do envio do meio: nem o primeiro nem o último da lista dá o motivo certo.
  const [antigo, meio, novo] = c.por(envio(1), envio(2), envio(3));
  assert.match(checar(c)[0].detalhe, /; nenhum espera o builder; nenhuma falha registrada$/);
  gravarEstado(antigo.request_id, estadoDe(20, 'memory.identity.signature-invalid', { esperaBuilder: true, proximaTentativaEm: null }), c.env);
  gravarEstado(meio.request_id, estadoDe(30, 'memory.instance.unavailable', { incerta: true }), c.env);
  gravarEstado(novo.request_id, estadoDe(25, 'memory.identity.machine-unknown'), c.env);
  const [check, ...outros] = checar(c, 181);
  assert.deepEqual(outros, []);
  assert.equal(check.nivel, 'warn');
  assert.equal(check.detalhe, 'time time-exemplo (tenant empresa-exemplo): 3 envios na fila; o mais antigo é de 2026-12-28T12:01:00Z (há 3 h); ' +
    '1 espera o builder; último motivo: memory.instance.unavailable');
  assert.match(check.correcao!, /`ork memory time fila`.*`refazer`/);
  assert.equal(comLocale('en', () => checarFilaDoTime({ env: c.env, agora: hora(181) }))[0].detalhe,
    'team time-exemplo (tenant empresa-exemplo): 3 submissions in the queue; the oldest is from 2026-12-28T12:01:00Z (3 h ago); ' +
    '1 waits for the builder; last reason: memory.instance.unavailable');

  // No relatório, o aviso não reprova, e a data sai no fuso do dono em vez do ISO.
  const impresso = comLocale('pt-BR', () => relatorio([check]));
  assert.match(impresso, /\[warn\] fila do time/);
  assert.match(impresso, /PRONTO/);
  assert.doesNotMatch(impresso, /BLOQUEADO|2026-12-28T/);

  // Sem ninguém à espera do builder, a correção é enviar. Um envio só fica no singular.
  removerItem(antigo.request_id, c.env);
  removerItem(novo.request_id, c.env);
  const [um] = checar(c);
  assert.match(um.detalhe, /: 1 envio na fila; .*; nenhum espera o builder; último motivo: memory\.instance\.unavailable$/);
  assert.match(um.correcao!, /`ork memory time reenviar --todos` envia agora/);
}));

test('RM121F3-DOCTOR semconteudo: título, conteúdo e conexão não aparecem no check nem na saída do ork doctor', () => {
  const c = cenario('fila-doctor', false);
  try {
    const casa = prepararCasa(c.casa);
    casa.destino();
    const [pedido] = casa.por(envio(1));
    // A instância devolve a conexão: o transporte a recusa, e só o motivo tipado chega ao doctor.
    casa.orkmind.reagir({ padrao: { faz: 'responde', codigo: 1, erro: casa.conexao,
      texto: `${JSON.stringify({ schema: 'orkmind.team-memory-operation/v1', state: 'refused', error: `memory.x ${casa.conexao}` })}\n` } });
    assert.equal(entregarFila({ env: casa.env, relogio: () => hora(2) }).tentativas[0].motivo, 'memory.transport.secret');
    const naFila = fs.readFileSync(path.join(casa.usuario, 'time', 'fila', `${pedido.request_id}.json`), 'utf8');
    assert.ok(naFila.includes(TITULO) && naFila.includes(CONTEUDO));

    const saidas = [texto(checar(casa)), texto(checar(casa, 180, 'en')),
      ...[PT, EN].flatMap((lingua) => [['doctor'], ['doctor', '--json']].map((args) => orkEm(c, c.dir, lingua, false, ...args).stdout))];
    assert.equal(saidas.length, 6);
    for (const saida of saidas) {
      assert.match(saida, /memory\.transport\.secret/);
      for (const privado of [TITULO, CONTEUDO, casa.conexao, casa.senha, 'banco.invalid', 'github.com/42', maquina.machineId]) {
        assert.ok(!saida.includes(privado), privado);
      }
    }
  } finally { c.limpar(); }
});

test('RM121F3-DOCTOR leitura: a pasta da fila é a mesma antes e depois, e nenhum processo é aberto', (t: TestContext) => comCasa((c) => {
  c.destino();
  const [trocado, substituto, vencido] = c.por(envio(1), envio(2), envio(3));
  // O que quem entrega arrumaria: troca interrompida, temporário velho e estado sem pedido.
  gravarEstado(trocado.request_id, estadoDe(4, 'memory.identity.signature-invalid', { esperaBuilder: true, substituto: substituto.request_id }), c.env);
  gravarEstado(randomUUID(), estadoDe(4, 'memory.instance.unavailable'), c.env);
  const temporario = path.join(c.usuario, 'time', 'fila', `.${randomUUID()}.json.x.tmp`);
  fs.writeFileSync(temporario, '{', { mode: 0o600 });
  fs.utimesSync(temporario, hora(), hora());

  const abertos: string[] = [], processos = require('node:child_process');
  for (const nome of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const original = processos[nome];
    t.mock.method(processos, nome, (...args: unknown[]) => { abertos.push(nome); return original(...args); });
  }
  const antes = foto(c.usuario);
  const [check, ...outros] = checar(c);
  assert.deepEqual(foto(c.usuario), antes);
  assert.equal(abertos.length, 0, abertos.join());
  assert.deepEqual(outros, []);
  // O pedido já substituído não é contado, nem o motivo dele.
  assert.match(check.detalhe, /: 2 envios na fila; o mais antigo é de 2026-12-28T12:02:00Z .*; nenhum espera o builder; nenhuma falha registrada$/);

  // O par: a entrega muda a pasta e abre o orkmind, então a comparação da pasta e a contagem de processos acusam as duas mudanças.
  assert.equal(entregarFila({ env: c.env, relogio: () => hora(180) }).tentativas.length, 2);
  assert.notDeepEqual(foto(c.usuario), antes);
  assert.deepEqual([abertos.includes('spawnSync'), c.orkmind.chamadas().length, listarFila(c.env).length], [true, 2, 0]);
  assert.ok(!fs.existsSync(temporario));
  assert.ok(vencido.request_id in c.orkmind.guardados());
}));

test('RM121F3-DOCTOR vazia: sem destino e sem fila, o ork doctor não ganha linha nem cria pasta', () => {
  const c = cenario('fila-vazia', false);
  try {
    const nomes = (): string[] => (JSON.parse(orkEm(c, c.dir, PT, false, 'doctor', '--json').stdout) as { checks: Check[] }).checks.map((x) => x.nome);
    const sem = nomes();
    assert.ok(sem.includes('rede') && !sem.includes('fila do time'));
    assert.doesNotMatch(orkEm(c, c.dir, PT, false, 'doctor').stdout, /fila do time/);
    assert.doesNotMatch(orkEm(c, c.dir, EN, false, 'doctor').stdout, /team queue/);
    assert.ok(!fs.existsSync(path.join(c.casa, '.orkastery', 'time')));

    // Fila que já esvaziou, sem destino, também não aparece.
    const casa = prepararCasa(c.casa);
    const [pedido] = casa.por(envio(1));
    assert.equal(checar(casa).length, 1);
    removerItem(pedido.request_id, casa.env);
    assert.deepEqual(checar(casa), []);

    // O par: com um destino, a única diferença é a linha dele, logo depois da rede.
    casa.destino();
    const depoisDaRede = sem.indexOf('rede') + 1;
    assert.deepEqual(nomes(), [...sem.slice(0, depoisDaRede), 'fila do time', ...sem.slice(depoisDaRede)]);
  } finally { c.limpar(); }
});

test('RM121F3-DOCTOR destinos: uma linha por destino, cada uma com os envios dela', () => comCasa((c) => {
  // O mesmo time em dois tenants: a linha é do par, não do time.
  c.destino();
  c.destino('time-exemplo', 'outra-empresa');
  c.por(envio(1), envio(2));
  const [outro] = c.por(envio(5, 'time-exemplo', 'outra-empresa'));
  gravarEstado(outro.request_id, estadoDe(6, 'memory.access.forbidden'), c.env);
  const linhas = checar(c);
  assert.deepEqual(linhas.map((x) => [x.nome, x.nivel, x.detalhe]), [
    ['fila do time', 'warn', 'time time-exemplo (tenant empresa-exemplo): 2 envios na fila; o mais antigo é de 2026-12-28T12:01:00Z (há 3 h); ' +
      'nenhum espera o builder; nenhuma falha registrada'],
    ['fila do time', 'warn', 'time time-exemplo (tenant outra-empresa): 1 envio na fila; o mais antigo é de 2026-12-28T12:05:00Z (há 3 h); ' +
      'nenhum espera o builder; último motivo: memory.access.forbidden'],
  ]);

  // Envio de um destino que saiu do arquivo ganha a própria linha, com a correção de configurar.
  c.por(envio(7, 'time-antigo'));
  const [, , semDestino, ...resto] = checar(c);
  assert.deepEqual(resto, []);
  assert.match(semDestino.detalhe, /^time time-antigo \(tenant empresa-exemplo\): 1 envio na fila; .*; destino não configurado nesta máquina$/);
  assert.match(semDestino.correcao!, /`ork memory time configurar`/);
}));

test('RM121F3-DOCTOR desatualizado: orkmind que não conhece o comando request pede atualização', () => comCasa((c) => {
  c.destino();
  c.por(envio(1));
  let minuto = 2;
  const depoisDe = (padrao: Parameters<OrkmindDeTeste['reagir']>[0]['padrao'], motivo: string): Check => {
    c.orkmind.reagir({ padrao });
    // Cada rodada passa da espera máxima, para o envio estar sempre vencido.
    minuto += 7 * 60;
    assert.equal(entregarFila({ env: c.env, relogio: () => hora(minuto) }).tentativas[0].motivo, motivo);
    const [check, ...outros] = checar(c, minuto);
    assert.deepEqual(outros, []);
    assert.equal(check.nivel, 'warn');
    assert.ok(check.detalhe.endsWith(`último motivo: ${motivo}`), check.detalhe);
    return check;
  };
  const pede = /^atualize o `orkmind` desta máquina/;
  // A 0.6.0 recusa o comando em JSON; a 0.4.0 sai 2 com texto.
  assert.match(depoisDe({ faz: 'recusa', motivo: 'memory.query.invalid' }, 'memory.query.invalid').correcao!, pede);
  assert.match(depoisDe({ faz: 'responde', texto: 'usage: orkmind\n', codigo: 2 }, 'memory.transport.invalid').correcao!, pede);
  assert.match(checar(c, minuto, 'en')[0].correcao!, /^update `orkmind` on this machine/);
  // O par: com a instância fora do ar, o orkmind está certo e a correção é outra.
  assert.doesNotMatch(depoisDe({ faz: 'recusa', motivo: 'memory.instance.unavailable' }, 'memory.instance.unavailable').correcao!, /atualize/);
}));

test('RM121F3-DOCTOR foradeprojeto: ork doctor numa pasta sem projeto mostra a fila, e ela não muda as falhas', () => {
  const c = cenario('fila-fora', false);
  const fora = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-fila-fora-')));
  try {
    const ler = () => JSON.parse(orkEm(c, fora, PT, false, 'doctor', '--json').stdout) as { projeto: string | null; falhas: number; avisos: number; checks: Check[] };
    const antes = ler();
    assert.deepEqual([antes.projeto, daFila(antes.checks)], [null, []]);

    const casa = prepararCasa(c.casa);
    casa.destino();
    casa.por(envio(1));
    const depois = ler();
    assert.equal(depois.projeto, null);
    assert.deepEqual([depois.falhas, depois.avisos], [antes.falhas, antes.avisos + 1]);
    assert.match(daFila(depois.checks)[0].detalhe, /^time time-exemplo \(tenant empresa-exemplo\): 1 envio na fila; /);
    assert.match(orkEm(c, fora, PT, false, 'doctor').stdout, /\[warn\] fila do time +time time-exemplo .*1 envio na fila/);
    assert.match(orkEm(c, fora, EN, false, 'doctor').stdout, /\[warn\] team queue +team time-exemplo .*1 submission in the queue/);
  } finally { c.limpar(); fs.rmSync(fora, { recursive: true, force: true }); }
});

test('RM121F3-DOCTOR recusado: envio ilegível, fila insegura e arquivo de destinos inválido viram aviso, sem caminho da casa', () => comCasa((c) => {
  c.destino();
  c.por(envio(1));
  const fila = path.join(c.usuario, 'time', 'fila'), destinos = path.join(c.usuario, 'time-destinos.json');
  const avisos = (minimo: number): Check[] => {
    const checks = [...checar(c), ...checar(c, 180, 'en')];
    assert.ok(checks.length >= 2 * minimo);
    for (const x of checks) assert.equal(x.nivel, 'warn', x.detalhe);
    assert.ok(!texto(checks).includes(c.casa), texto(checks));
    return checks.slice(0, checks.length / 2);
  };

  // O ilegível tem linha própria: não se sabe de que destino ele é.
  fs.writeFileSync(path.join(fila, `${randomUUID()}.json`), '{', { mode: 0o600 });
  assert.deepEqual(avisos(2).map((x) => x.detalhe.replace(/;.*/, '')), ['time time-exemplo (tenant empresa-exemplo): 1 envio na fila',
    '1 envio que não pode ser lido (memory.queue.item-unreadable)']);

  // Sem o arquivo de destinos, a fila continua na lista, e ninguém afirma que falta o destino.
  fs.chmodSync(destinos, 0o644);
  const semDestinos = avisos(3);
  assert.ok(semDestinos.some((x) => x.detalhe === 'o arquivo de destinos não pôde ser lido: memory.destination.invalid'));
  assert.ok(semDestinos.some((x) => x.detalhe.includes('1 envio na fila') && !x.detalhe.includes('destino não configurado')));
  fs.chmodSync(destinos, 0o600);

  // Sem ler a fila, nenhum destino é dado como vazio.
  fs.chmodSync(fila, 0o755);
  assert.deepEqual(avisos(1).map((x) => x.detalhe), ['a fila não pôde ser lida: memory.queue.insecure']);
  fs.chmodSync(fila, 0o700);
  assert.equal(avisos(2).length, 2);
}));
