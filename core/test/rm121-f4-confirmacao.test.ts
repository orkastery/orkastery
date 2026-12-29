/**
 * RM-121 F4: a confirmação de memórias do time, da prévia até a fila. O terminal é de teste, menos no caso da entrada
 * redirecionada. Nenhum caso fala com `orkmind` real, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { digest } from '../src/company-brain-contract';
import { adesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { MemoriasDoLote, OpcoesDaConfirmacao, confirmarNoTerminal } from '../src/team-confirmation';
import { entregarFila, guardarPerfil } from '../src/team-delivery';
import { ARQUIVO_DOS_DESTINOS, gravarDestino } from '../src/team-destination';
import {
  CamposDaMarcacao, Rascunho, RecusaDaMarcacao, apagarRascunho, criarRascunho, lerRascunho, listarRascunhos, montarRegistro, mudarRascunho,
} from '../src/team-draft';
import { hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina, trocarChaveDaMaquina } from '../src/team-identity-machine';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { bytesDoPedido, gravarPedido, listarFila } from '../src/team-queue';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import {
  CATALOGO, CasaDaMarcacao, arquivoDoCatalogo, comCasaDaMarcacao, confirmarNoFilho, foto, marcacao, recusa,
} from './apoio-marcacao-ao-time';

const recusaCom = (motivo: string, causa: string) => (e: unknown): boolean =>
  e instanceof RecusaDaMarcacao && e.message === motivo && e.detalhes.causa === causa;
const arquivoDe = (casa: CasaDaMarcacao, id: string): string => path.join(casa.rascunhos, `${id}.json`);
const operacoes = (casa: CasaDaMarcacao): string[] => casa.orkmind.entradas().map((b) => JSON.parse(String(b)).operation);
const criar = (casa: CasaDaMarcacao, campos: CamposDaMarcacao = {}): Rascunho =>
  criarRascunho(marcacao(campos), { env: casa.env, relogio: casa.relogio });
/** O SHA-256 do registro que seria assinado agora. */
const hashDe = (casa: CasaDaMarcacao, rascunho: Rascunho): string =>
  digest(montarRegistro(rascunho, casa.destino, CATALOGO as ItemDoCatalogo[], casa.env));

/** Um terminal que guarda cada pergunta e devolve a resposta do caso. */
function terminalCom(responder: string | null | (() => string | null)) {
  const perguntas: string[] = [];
  return { perguntas, interativo: true, perguntar: (texto: string) => {
    perguntas.push(texto);
    return typeof responder === 'function' ? responder() : responder;
  } };
}
const confirmarLote = (casa: CasaDaMarcacao, quais: MemoriasDoLote, terminal: OpcoesDaConfirmacao['terminal'], mais: OpcoesDaConfirmacao = {}) =>
  confirmarNoTerminal(quais, { env: casa.env, relogio: casa.relogio, largura: 200, terminal, ...mais });
/** Confirma uma memória só. */
function confirmar(casa: CasaDaMarcacao, id: string, terminal: OpcoesDaConfirmacao['terminal'], mais: OpcoesDaConfirmacao = {}) {
  const { memorias: [memoria, ...outras], falha, entregaIniciada } = confirmarLote(casa, [id], terminal, mais);
  assert.deepEqual([outras, falha], [[], null]);
  return { ...memoria, entregaIniciada };
}

test('RM121F4-CONFIRMACAO palavra: só enviar, digitado depois da prévia, põe a memória na fila', () => comCasaDaMarcacao((casa) => {
  const { env, orkmind, rascunhos, time } = casa;
  casa.guardarCatalogo();
  const rascunho = criar(casa), antes = foto(rascunhos), sha = hashDe(casa, rascunho);
  const intacta = (nome: string): void => {
    assert.deepEqual(listarFila(env), [], nome);
    assert.deepEqual(foto(rascunhos), antes, nome);
  };
  for (const resposta of ['sim', 's', 'ENVIAR', 'enviar agora', 'não enviar', 'publicar', '', null]) {
    const terminal = terminalCom(resposta);
    assert.throws(() => confirmar(casa, rascunho.id, terminal), recusa('memory.confirmation.unconfirmed'), String(resposta));
    assert.equal(terminal.perguntas.length, 1);
    intacta(String(resposta));
  }
  assert.deepEqual(confirmar(casa, rascunho.id, terminalCom('tirar')), { id: rascunho.id, estado: 'tirada', requestId: null, entregaIniciada: false });
  intacta('tirar');

  // O par que passa. Na hora da pergunta nada saiu, e o catálogo foi pedido uma vez.
  const pedidos = operacoes(casa).length;
  const terminal = terminalCom(() => {
    intacta('na pergunta');
    assert.deepEqual(operacoes(casa).slice(pedidos), ['catalog.read']);
    casa.andar(90_000);
    return ' enviar\r';
  });
  const { requestId, ...resto } = confirmar(casa, rascunho.id, terminal);
  assert.deepEqual(resto, { id: rascunho.id, estado: 'enviada', entregaIniciada: false });
  for (const texto of [`  id: ${rascunho.id}\n`, '  título: Usar a fila em disco\n', 'O envio vem depois.\n', 'Digite `enviar`']) {
    assert.ok(terminal.perguntas[0].includes(texto), texto);
  }
  assert.ok(!terminal.perguntas[0].includes('guardado nesta máquina'));
  const [item, ...outros] = listarFila(env);
  assert.equal(outros.length, 0);
  assert.equal(item.requestId, requestId);
  assert.equal(digest(item.pedido!.payload), sha);
  assert.equal(item.pedido!.created_at, '2026-12-28T12:01:30Z');
  assert.ok(!operacoes(casa).includes('memory.submit'));

  // Com a instância fora do ar, a prévia usa o que está guardado e diz de quando ele é.
  const segundo = criar(casa);
  casa.andar(60_000);
  orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.instance.unavailable' } });
  const semRede = terminalCom('enviar');
  assert.equal(confirmar(casa, segundo.id, semRede).estado, 'enviada');
  assert.match(semRede.perguntas[0], /\nO catálogo é o guardado nesta máquina, lido em .+\nO perfil é o guardado nesta máquina, conferido em .+\n/);
  assert.equal(listarFila(env).length, 2);
  // Sem nenhum guardado, a recusa leva o motivo da falha.
  const terceiro = criar(casa), nada = terminalCom('enviar');
  fs.rmSync(arquivoDoCatalogo(time, casa.destino));
  assert.throws(() => confirmar(casa, terceiro.id, nada), recusaCom('memory.catalog.missing', 'memory.instance.unavailable'));
  assert.equal(nada.perguntas.length, 0);

  // A entrega abre depois do envio, já sem a trava.
  casa.guardarCatalogo();
  const cli = path.join(casa.pasta, 'entrega.js');
  fs.writeFileSync(cli, '');
  const { ORK_FILA_DO_TIME: _, ...comEntrega } = env;
  assert.equal(confirmar(casa, terceiro.id, terminalCom('enviar'), { env: comEntrega, cli }).entregaIniciada, true);
  const trava = adquirirTravaPortatil(path.join(time, 'confirmacao'), 'teste', { esperarMs: 0 });
  assert.ok(trava);
  // Com a trava em outra confirmação, a resposta não envia.
  const quarto = criar(casa);
  assert.throws(() => confirmar(casa, quarto.id, terminalCom('enviar'), { esperarTravaMs: 0 }), recusa('memory.confirmation.busy'));
  trava.liberar();
  assert.equal(listarFila(env).length, 3);
  assert.equal(lerRascunho(quarto.id, env).envio, null);
}));

test('RM121F4-CONFIRMACAO semterminal: entrada redirecionada e opção de comando não confirmam', () => comCasaDaMarcacao((casa) => {
  const { env, rascunhos } = casa;
  casa.guardarCatalogo();
  const { id } = criar(casa), antes = foto(rascunhos), pedidos = operacoes(casa).length;
  // O terminal de verdade, num processo com a palavra certa na entrada, nos argumentos e nas opções da função.
  const roteiro = 'const c=require(process.argv[1]);try{const r=c.confirmarNoTerminal([process.argv[2]],{resposta:"enviar",confirmar:true,' +
    'aprovado:true});process.stdout.write(r.memorias[0].estado)}catch(e){process.stdout.write(e.message)}';
  for (const argumentos of [[], ['--confirmar'], ['--resposta', 'enviar'], ['enviar']]) {
    const filho = spawnSync(process.execPath, ['-e', roteiro, require.resolve('../src/team-confirmation'), id, ...argumentos],
      { input: 'enviar\n', encoding: 'utf8', env });
    assert.equal(filho.stdout, 'memory.confirmation.terminal-required', filho.stderr);
    assert.equal(filho.stderr, '');
  }
  // A recusa vem antes de ler o rascunho.
  const mudo = { ...terminalCom('enviar'), interativo: false };
  assert.throws(() => confirmar(casa, randomUUID(), mudo), recusa('memory.confirmation.terminal-required'));
  assert.equal(mudo.perguntas.length, 0);
  assert.equal(operacoes(casa).length, pedidos);
  assert.deepEqual(listarFila(env), []);
  assert.deepEqual(foto(rascunhos), antes);
  // O par que passa: o mesmo rascunho, com a palavra digitada num terminal.
  assert.equal(confirmar(casa, id, terminalCom('enviar')).estado, 'enviada');
  assert.equal(listarFila(env).length, 1);
}));

test('RM121F4-CONFIRMACAO despachada: sessão aberta pelo ork não confirma, não lê o rascunho e não mostra a prévia', () => comCasaDaMarcacao((casa) => {
  const { env, rascunhos } = casa;
  casa.guardarCatalogo();
  const { id } = criar(casa), antes = foto(rascunhos), pedidos = operacoes(casa).length;
  for (const marca of ['ORK_DISPATCH_ID', 'ORK_DISPATCH_THREAD']) {
    const despachado = { ...env, [marca]: 'ork-exemplo' };
    // Se ela lesse, o rascunho que não existe teria outra recusa.
    for (const qual of [id, randomUUID()]) {
      const terminal = terminalCom('enviar');
      assert.throws(() => confirmar(casa, qual, terminal, { env: despachado }), recusa('memory.confirmation.dispatched-session'), marca);
      assert.equal(terminal.perguntas.length, 0, marca);
    }
  }
  assert.equal(operacoes(casa).length, pedidos);
  assert.deepEqual(listarFila(env), []);
  assert.deepEqual(foto(rascunhos), antes);
  assert.throws(() => confirmar(casa, randomUUID(), terminalCom('enviar')), recusa('memory.draft.missing'));
  assert.equal(confirmar(casa, id, terminalCom('enviar')).estado, 'enviada');
}));

test('RM121F4-CONFIRMACAO disco: pedido guardado e recibo escritos à mão não dispensam a prévia nem a resposta', () => comCasaDaMarcacao((casa) => {
  const { env, rascunhos } = casa;
  casa.guardarCatalogo();
  const rascunho = criar(casa), arquivo = arquivoDe(casa, rascunho.id);
  const escrever = (contrato: string, valor: object): void => fs.writeFileSync(arquivo, JSON.stringify({ contrato, ...valor }));
  const envio = { requestId: randomUUID(), criadoEm: '2026-12-28T11:00:00.000Z', registroSha256: hashDe(casa, rascunho) };
  escrever('ork.time-rascunho/v1', { ...rascunho, envio });
  const comEnvio = foto(rascunhos), parado = terminalCom('sim');
  assert.throws(() => confirmar(casa, rascunho.id, parado), recusa('memory.confirmation.unconfirmed'));
  assert.equal(parado.perguntas.length, 1);
  assert.deepEqual(listarFila(env), []);
  assert.deepEqual(foto(rascunhos), comEnvio);

  // O pedido guardado para outro registro não é repetido, e um campo a mais não vira aprovação.
  const recusado = (motivo: string): void => {
    const como = foto(rascunhos), terminal = terminalCom('enviar');
    assert.throws(() => confirmar(casa, rascunho.id, terminal), recusa(motivo));
    assert.equal(terminal.perguntas.length, 0, motivo);
    assert.deepEqual(listarFila(env), [], motivo);
    assert.deepEqual(foto(rascunhos), como, motivo);
  };
  escrever('ork.time-rascunho/v1', { ...rascunho, envio: { ...envio, registroSha256: 'a'.repeat(64) } });
  recusado('memory.draft.uncertain');
  escrever('ork.time-rascunho/v1', { ...rascunho, confirmado: true });
  recusado('memory.draft.unreadable');

  const recibo = { requestId: randomUUID(), requestHash: 'b'.repeat(64), registroSha256: envio.registroSha256,
    destinos: [{ tenantId: 'empresa-exemplo', timeId: 'time-exemplo' }], rota: 'terminal', confirmadoEm: '2026-12-28T11:00:00.000Z',
    origem: rascunho.origem };
  escrever('ork.time-confirmacao/v1', recibo);
  recusado('memory.draft.sent');
  const como = foto(rascunhos), opcoes = { env, relogio: casa.relogio };
  assert.throws(() => mudarRascunho(rascunho.id, { titulo: 'Outro' }, opcoes), recusa('memory.draft.sent'));
  assert.throws(() => apagarRascunho(rascunho.id, opcoes), recusa('memory.draft.sent'));
  assert.deepEqual(foto(rascunhos), como);
  assert.deepEqual(listarRascunhos(env), [{ id: rascunho.id, rascunho: null, recibo }]);
  for (const errado of [{ rota: 'opcao' }, { destinos: [] }, { requestHash: 'b' }, { confirmadoEm: 'ontem' }, { titulo: rascunho.titulo }]) {
    escrever('ork.time-confirmacao/v1', { ...recibo, ...errado });
    recusado('memory.draft.unreadable');
    assert.deepEqual(listarRascunhos(env), [{ id: rascunho.id, rascunho: null }]);
  }

  // O par que passa: com a resposta, o pedido leva o id e a hora que estavam guardados.
  escrever('ork.time-rascunho/v1', { ...rascunho, envio });
  assert.equal(confirmar(casa, rascunho.id, terminalCom('enviar')).requestId, envio.requestId);
  assert.deepEqual(listarFila(env).map((i) => [i.requestId, i.pedido!.created_at]), [[envio.requestId, '2026-12-28T11:00:00Z']]);
}));

test('RM121F4-CONFIRMACAO mudou: o que muda entre a prévia e a resposta impede o envio', async () => {
  const trocarPessoa = ({ env }: CasaDaMarcacao): void => {
    const adesao = adesaoRedeEmpresa('inscricao-exemplo', env)!;
    gravarAdesaoRedeEmpresa({ ...adesao, maestroRef: { ...adesao.maestroRef, accountId: 43 } }, env);
  };
  const outroOrkmind = ({ destino, pasta, env }: CasaDaMarcacao): void => {
    const orkmind = path.join(pasta, 'outro-orkmind');
    fs.copyFileSync(destino.orkmind, orkmind);
    gravarDestino({ ...destino, orkmind }, env);
  };
  type Mudanca = (casa: CasaDaMarcacao, id: string) => void;
  const mudar = (campos: CamposDaMarcacao): Mudanca => (casa, id) => { mudarRascunho(id, campos, { env: casa.env, relogio: casa.relogio }); };
  const recusadas: [nome: string, mudanca: Mudanca, causa?: string, semVolta?: boolean][] = [
    ['título', mudar({ titulo: 'Outro título' })],
    ['conteúdo', mudar({ conteudo: 'Outro conteúdo' })],
    ['importância', mudar({ importancia: 'mandatory' })],
    ['rascunho apagado', (casa, id) => { apagarRascunho(id, { env: casa.env }); }, 'memory.draft.missing', true],
    ['perfil', (casa) => guardarPerfil(casa.destino, 'maintainer', casa.relogio(), casa.env)],
    ['perfil que só lê', (casa) => guardarPerfil(casa.destino, 'reader', casa.relogio(), casa.env), 'memory.record.author-cannot-write'],
    ['chave', (casa) => { trocarChaveDaMaquina(casa.env); }],
    ['pessoa', trocarPessoa],
    ['destino', outroOrkmind],
    ['destino apagado', (casa) => fs.rmSync(path.join(casa.env.ORK_USUARIO_DIR!, ARQUIVO_DOS_DESTINOS)), 'memory.destination.missing', true],
  ];
  for (const [nome, mudanca, causa, semVolta] of recusadas) await comCasaDaMarcacao((casa) => {
    casa.guardarCatalogo();
    const { id } = criar(casa);
    let depois: unknown;
    const terminal = terminalCom(() => { mudanca(casa, id); depois = foto(casa.rascunhos); return 'enviar'; });
    assert.throws(() => confirmar(casa, id, terminal), causa ? recusaCom('memory.confirmation.changed', causa) : recusa('memory.confirmation.changed'), nome);
    assert.deepEqual(listarFila(casa.env), [], nome);
    assert.deepEqual(foto(casa.rascunhos), depois, nome);
    if (semVolta) return;
    // O par que passa: outra prévia mostra o que vale agora, e a resposta a ela envia.
    assert.equal(confirmar(casa, id, terminalCom('enviar')).estado, 'enviada', nome);
    assert.equal(listarFila(casa.env).length, 1, nome);
  });

  // O que não muda o registro mostrado não impede: gravar os mesmos campos, ou perder o catálogo guardado.
  for (const mudanca of [mudar({ titulo: 'Usar a fila em disco' }), (casa) => fs.rmSync(arquivoDoCatalogo(casa.time, casa.destino))] as Mudanca[]) {
    await comCasaDaMarcacao((casa) => {
      casa.guardarCatalogo();
      const { id } = criar(casa);
      assert.equal(confirmar(casa, id, terminalCom(() => { mudanca(casa, id); return 'enviar'; })).estado, 'enviada');
      assert.equal(listarFila(casa.env).length, 1);
    });
  }
});

test('RM121F4-CONFIRMACAO recibo: guarda pedido, hashes, destinos, rota, data e origem, sem título nem conteúdo', () => comCasaDaMarcacao((casa) => {
  const { env, rascunhos } = casa;
  casa.guardarCatalogo();
  const criado = criar(casa, { titulo: 'Título do girassol', conteudo: 'Conteúdo da orquídea' });
  const origem = { tipo: 'decisao', thread: 'ork-exemplo', referencia: randomUUID(), candidata: 'a1b2c3d4e5f6' };
  const arquivo = arquivoDe(casa, criado.id);
  fs.writeFileSync(arquivo, JSON.stringify({ contrato: 'ork.time-rascunho/v1', ...criado, origem }));
  assert.match(fs.readFileSync(arquivo, 'utf8'), /girassol.*orquídea/);
  const registroSha256 = hashDe(casa, criado);
  casa.andar(1500);
  const { requestId } = confirmar(casa, criado.id, terminalCom('enviar'));
  const [{ pedido }] = listarFila(env), texto = fs.readFileSync(arquivo, 'utf8');
  const recibo = { requestId, requestHash: hashDoPedido(pedido!), registroSha256,
    destinos: [{ tenantId: 'empresa-exemplo', timeId: 'time-exemplo' }], rota: 'terminal', confirmadoEm: '2026-12-28T12:00:01.500Z', origem };
  assert.deepEqual(JSON.parse(texto), { contrato: 'ork.time-confirmacao/v1', ...recibo });
  assert.doesNotMatch(texto, /girassol|orquídea/);
  assert.equal(fs.statSync(arquivo).mode & 0o7777, 0o600);
  // Nem o rascunho antigo nem um temporário com o texto ficam na pasta.
  assert.deepEqual(fs.readdirSync(rascunhos), [`${criado.id}.json`]);
  assert.deepEqual(listarRascunhos(env), [{ id: criado.id, rascunho: null, recibo }]);
  const denovo = terminalCom('enviar');
  assert.throws(() => confirmar(casa, criado.id, denovo), recusa('memory.draft.sent'));
  assert.equal(denovo.perguntas.length, 0);
  assert.equal(listarFila(env).length, 1);
  assert.match(JSON.stringify(pedido), /girassol.*orquídea|orquídea.*girassol/);
}));

/* -------------------------------------------------------------------- lote */

/** Um terminal com uma resposta por pergunta, na ordem. `naPergunta` roda antes de cada uma. */
function terminalEmOrdem(respostas: (string | null)[], naPergunta: (texto: string, i: number) => void = () => undefined) {
  const perguntas: string[] = [];
  return { perguntas, interativo: true, perguntar: (texto: string) => {
    naPergunta(texto, perguntas.push(texto) - 1);
    assert.ok(perguntas.length <= respostas.length, 'pergunta a mais');
    return respostas[perguntas.length - 1];
  } };
}
/** Três rascunhos, do mais antigo ao mais novo. */
const criarTres = (casa: CasaDaMarcacao): Rascunho[] => ['Primeira', 'Segunda', 'Terceira'].map((titulo) => {
  casa.andar(1000);
  return criar(casa, { titulo });
});
const idsDe = (rascunhos: Rascunho[]): string[] => rascunhos.map(({ id }) => id);
/** Os ids das memórias na fila, em ordem alfabética. */
const naFila = ({ env }: CasaDaMarcacao): string[] => listarFila(env).map((item) => (item.pedido!.payload as { id: string }).id).sort();
const recusaDa = (id: string, motivo: string) => (e: unknown): boolean =>
  e instanceof RecusaDaMarcacao && e.message === motivo && e.detalhes.memoria === id;

test('RM121F4-LOTE cadauma: cada memória tem a própria prévia e a própria resposta, e a fila fica vazia até a última', () => comCasaDaMarcacao((casa) => {
  const { env } = casa;
  casa.guardarCatalogo();
  const [a, b, c] = criarTres(casa), titulos = new Map([a, b, c].map(({ id, titulo }) => [id, titulo]));
  const antes = foto(casa.rascunhos);
  // Na ordem dada, com o repetido uma vez só.
  const ordem = [c.id, a.id, b.id], pedidos = operacoes(casa).length;
  const terminal = terminalEmOrdem(['enviar', 'enviar', 'enviar'], (texto, i) => {
    assert.deepEqual(listarFila(env), []);
    assert.deepEqual(foto(casa.rascunhos), antes);
    assert.ok(texto.startsWith(`Memória ${i + 1} de 3\n`), texto);
    for (const [id, titulo] of titulos) {
      assert.equal(texto.includes(`  id: ${id}\n`), id === ordem[i], titulo);
      assert.equal(texto.includes(`  título: ${titulo}\n`), id === ordem[i], titulo);
    }
  });
  const { memorias, falha, entregaIniciada } = confirmarLote(casa, [c.id, a.id, c.id, b.id, a.id], terminal);
  assert.deepEqual([falha, entregaIniciada, terminal.perguntas.length], [null, false, 3]);
  assert.deepEqual(memorias.map((m) => [m.id, m.estado]), ordem.map((id) => [id, 'enviada']));
  assert.equal(new Set(memorias.map((m) => m.requestId)).size, 3);
  assert.deepEqual(new Map(listarFila(env).map((i) => [(i.pedido!.payload as { id: string }).id, i.requestId])),
    new Map(memorias.map((m) => [m.id, m.requestId])));
  // O catálogo do destino é pedido uma vez, e não uma por memória.
  assert.deepEqual(operacoes(casa).slice(pedidos), ['catalog.read']);

  // `todos` vai do mais antigo ao mais novo e deixa de fora o que já foi enviado.
  const outros = criarTres(casa), todos = terminalEmOrdem(['tirar', 'tirar', 'tirar']);
  assert.deepEqual(confirmarLote(casa, 'todos', todos).memorias.map((m) => m.id), idsDe(outros));
  // A memória que não pode sair é recusada antes da primeira pergunta, com o id dela.
  const muda = terminalEmOrdem([]);
  assert.throws(() => confirmarLote(casa, [outros[0].id, a.id], muda), recusaDa(a.id, 'memory.draft.sent'));
  const semArquivo = randomUUID();
  assert.throws(() => confirmarLote(casa, [outros[0].id, semArquivo], muda), recusaDa(semArquivo, 'memory.draft.missing'));
  fs.writeFileSync(arquivoDe(casa, outros[2].id), '{');
  assert.throws(() => confirmarLote(casa, 'todos', muda), recusaDa(outros[2].id, 'memory.draft.unreadable'));
  assert.deepEqual(confirmarLote(casa, [], muda), { memorias: [], falha: null, entregaIniciada: false });
  assert.equal(listarFila(env).length, 3);
}));

test('RM121F4-LOTE tirada: a memória tirada continua rascunho, sem mudar um byte, e pode ser confirmada depois', () => comCasaDaMarcacao((casa) => {
  casa.guardarCatalogo();
  const [a, b, c] = criarTres(casa), lerTirada = () => fs.readFileSync(arquivoDe(casa, b.id)), antes = lerTirada();
  const { memorias, falha } = confirmarLote(casa, idsDe([a, b, c]), terminalEmOrdem(['enviar', 'tirar', 'enviar']));
  assert.deepEqual([falha, memorias.map((m) => m.estado), memorias[1].requestId], [null, ['enviada', 'tirada', 'enviada'], null]);
  assert.deepEqual(naFila(casa), idsDe([a, c]).sort());
  assert.deepEqual(lerTirada(), antes);
  // Com todas tiradas, nada muda.
  const como = foto(casa.time);
  assert.equal(confirmarLote(casa, 'todos', terminalEmOrdem(['tirar'])).memorias[0].estado, 'tirada');
  assert.deepEqual(foto(casa.time), como);
  assert.deepEqual(naFila(casa), idsDe([a, c]).sort());
  assert.equal(confirmar(casa, b.id, terminalCom('enviar')).estado, 'enviada');
  assert.deepEqual(naFila(casa), idsDe([a, b, c]).sort());
}));

test('RM121F4-LOTE parada: parar em qualquer pergunta não envia nenhuma memória, nem as já aprovadas', () => comCasaDaMarcacao((casa) => {
  casa.guardarCatalogo();
  const ids = idsDe(criarTres(casa)), antes = foto(casa.rascunhos);
  for (const parar of ['sim', '', null]) for (const em of [0, 1, 2]) {
    const nome = `${JSON.stringify(parar)} na pergunta ${em + 1}`;
    const terminal = terminalEmOrdem([...Array<string>(em).fill('enviar'), parar]);
    assert.throws(() => confirmarLote(casa, ids, terminal), recusa('memory.confirmation.unconfirmed'), nome);
    assert.equal(terminal.perguntas.length, em + 1, nome);
    assert.deepEqual(naFila(casa), [], nome);
    assert.deepEqual(foto(casa.rascunhos), antes, nome);
  }
  // Uma memória que muda depois da resposta dela recusa o lote inteiro.
  const mudar = terminalEmOrdem(['enviar', 'enviar', 'enviar'], (_, i) => {
    if (i === 2) mudarRascunho(ids[1], { titulo: 'Outro título' }, { env: casa.env, relogio: casa.relogio });
  });
  assert.throws(() => confirmarLote(casa, ids, mudar), recusaDa(ids[1], 'memory.confirmation.changed'));
  assert.deepEqual(naFila(casa), []);
  assert.deepEqual(ids.map((id) => lerRascunho(id, casa.env).envio), [null, null, null]);
  // O par que passa: as mesmas memórias, sem parar.
  assert.deepEqual(confirmarLote(casa, ids, terminalEmOrdem(['enviar', 'enviar', 'enviar'])).memorias.map((m) => m.estado),
    ['enviada', 'enviada', 'enviada']);
  assert.deepEqual(naFila(casa), [...ids].sort());
}));

/** O pedido que cada memória tem guardado, no rascunho ou no recibo. */
const pedidosGuardados = ({ env }: CasaDaMarcacao): Map<string, string | undefined> =>
  new Map(listarRascunhos(env).map(({ id, rascunho, recibo }) => [id, rascunho?.envio?.requestId ?? recibo?.requestId]));

test('RM121F4-LOTE queda: depois de um SIGKILL, confirmar de novo leva o mesmo pedido, sem perder nem repetir memória', async () => {
  // As três primeiras trocas guardam os pedidos. A quarta é o primeiro recibo, com o primeiro pedido já na fila.
  const pontos = [
    { nome: 'com os pedidos guardados', quando: 'depois', troca: 3, entraram: 0, faltam: 3 },
    { nome: 'com o primeiro na fila', quando: 'antes', troca: 4, entraram: 1, faltam: 3 },
    { nome: 'com o primeiro recibo', quando: 'depois', troca: 4, entraram: 1, faltam: 2 },
  ] as const;
  for (const { nome, quando, troca, entraram, faltam } of pontos) await comCasaDaMarcacao(async (casa) => {
    const { env, orkmind, destino } = casa;
    casa.guardarCatalogo();
    const tres = criarTres(casa), hora = casa.relogio();
    const maquina = lerChaveDaMaquina(env), registros = new Map(tres.map((r) => [r.id, montarRegistro(r, destino, CATALOGO as ItemDoCatalogo[], env)]));
    const fim = await confirmarNoFilho(casa, { ids: idsDe(tres), agora: hora.toISOString(), ponto: { faz: 'cai', quando, troca } });
    assert.equal(fim.sinal, 'SIGKILL', `${nome}: ${fim.saida} ${fim.erro}`);
    const guardados = pedidosGuardados(casa);
    assert.ok([...guardados.values()].every(Boolean), nome);
    // Os bytes que sairiam sem a queda: os do pedido guardado, com a hora daquela confirmação.
    const esperados = tres.map(({ id }) => {
      const registro = registros.get(id)!;
      return bytesDoPedido(montarPedido({ requestId: guardados.get(id)!, tenantId: destino.tenantId, teamId: destino.timeId, hora, maquina,
        personId: registro.author.person_id, operacao: 'memory.submit', registro, catalogo: CATALOGO })).toString();
    }).sort();
    const bytesNaFila = (): string[] => listarFila(env).map((item) => (item.pedido ? item.bytes.toString() : 'ilegível')).sort();
    assert.equal(bytesNaFila().length, entraram, nome);
    assert.ok(bytesNaFila().every((bytes) => esperados.includes(bytes)), nome);

    // O que já tem pedido guardado não muda mais. Sem resposta, nada é repetido.
    casa.andar(3_600_000);
    const [, , ultimo] = tres;
    assert.throws(() => mudarRascunho(ultimo.id, { titulo: 'Outro' }, { env, relogio: casa.relogio }), recusa('memory.draft.uncertain'), nome);
    assert.throws(() => confirmarLote(casa, 'todos', terminalCom('')), recusa('memory.confirmation.unconfirmed'), nome);
    assert.equal(bytesNaFila().length, entraram, nome);

    const { memorias, falha } = confirmarLote(casa, 'todos', terminalCom('enviar'));
    assert.deepEqual([falha, memorias.map((m) => m.estado)], [null, Array(faltam).fill('enviada')], nome);
    assert.deepEqual(bytesNaFila(), esperados, nome);
    assert.deepEqual(pedidosGuardados(casa), guardados, nome);
    assert.ok(listarRascunhos(env).every(({ id, recibo }) =>
      recibo?.requestHash === hashDoPedido(listarFila(env).find((i) => i.requestId === guardados.get(id))!.pedido!)), nome);
    entregarFila({ env, relogio: casa.relogio });
    assert.deepEqual(Object.keys(orkmind.guardados()), [...guardados.values()].sort(), nome);
  });

  // O pedido que caiu na fila e já foi entregue é reconhecido pela instância, que não guarda outro.
  await comCasaDaMarcacao(async (casa) => {
    const { env, orkmind } = casa;
    casa.guardarCatalogo();
    const { id } = criar(casa);
    const fim = await confirmarNoFilho(casa, { ids: [id], agora: casa.relogio().toISOString(), ponto: { faz: 'cai', quando: 'antes', troca: 2 } });
    assert.equal(fim.sinal, 'SIGKILL', fim.erro);
    const entregar = () => entregarFila({ env, relogio: casa.relogio }).tentativas.map((t) => [t.motivo, t.resultado]);
    assert.deepEqual(entregar(), [[null, 'recebido']]);
    assert.equal(confirmar(casa, id, terminalCom('enviar')).estado, 'enviada');
    assert.deepEqual(entregar(), [[null, 'igual']]);
    assert.equal(Object.keys(orkmind.guardados()).length, 1);
  });

  // Com outra chave, outro perfil ou outro pedido na fila, o mesmo pedido não pode ser repetido.
  const mudancas: [nome: string, mudar: (casa: CasaDaMarcacao, requestId: string) => void][] = [
    ['chave', ({ env }) => { trocarChaveDaMaquina(env); }],
    ['perfil', ({ orkmind }) => orkmind.reagir({ padrao: { faz: 'atende' }, perfil: 'maintainer', catalogo: CATALOGO })],
    ['fila', (casa, requestId) => {
      const { env, destino } = casa, registro = montarRegistro(criar(casa), destino, CATALOGO as ItemDoCatalogo[], env);
      gravarPedido(montarPedido({ requestId, tenantId: destino.tenantId, teamId: destino.timeId, hora: casa.relogio(), registro,
        personId: registro.author.person_id, maquina: lerChaveDaMaquina(env), operacao: 'memory.submit', catalogo: CATALOGO }), env);
    }],
  ];
  for (const [nome, mudar] of mudancas) await comCasaDaMarcacao(async (casa) => {
    casa.guardarCatalogo();
    const { id } = criar(casa);
    const fim = await confirmarNoFilho(casa, { ids: [id], agora: casa.relogio().toISOString(), ponto: { faz: 'cai', quando: 'depois', troca: 1 } });
    assert.equal(fim.sinal, 'SIGKILL', fim.erro);
    mudar(casa, lerRascunho(id, casa.env).envio!.requestId);
    const fila = listarFila(casa.env), terminal = terminalEmOrdem([]);
    assert.throws(() => confirmarLote(casa, [id], terminal), recusaDa(id, 'memory.draft.uncertain'), nome);
    assert.deepEqual(listarFila(casa.env), fila, nome);
  });

  // Uma falha de gravação no meio do lote para ali, sem queda, e diz o que entrou.
  await comCasaDaMarcacao((casa) => {
    const { env } = casa;
    casa.guardarCatalogo();
    const ids = idsDe(criarTres(casa)), fila = path.join(casa.time, 'fila');
    let trocas = 0;
    const renomear = (de: string, para: string): void => {
      operacoesDeArquivoNoNode.renomear(de, para);
      // Com o primeiro recibo no lugar, a pasta da fila passa a ser recusada.
      if (++trocas === 4) fs.chmodSync(fila, 0o755);
    };
    const { memorias, falha } = confirmarLote(casa, ids, terminalCom('enviar'), { injecao: { arquivos: { ...operacoesDeArquivoNoNode, renomear } } });
    fs.chmodSync(fila, 0o700);
    assert.equal(falha?.message, 'memory.queue.insecure');
    assert.deepEqual(memorias.map((m) => m.estado), ['enviada', 'pendente', 'pendente']);
    assert.deepEqual(naFila(casa), [ids[0]]);
    const guardados = pedidosGuardados(casa);
    assert.deepEqual(memorias.map((m) => m.requestId), [guardados.get(ids[0]), null, null]);
    assert.deepEqual(confirmarLote(casa, 'todos', terminalCom('enviar')).memorias.map((m) => [m.id, m.requestId]),
      ids.slice(1).map((id) => [id, guardados.get(id)]));
    assert.deepEqual(naFila(casa), [...ids].sort());
    assert.equal(listarFila(env).length, 3);
  });
});

test('RM121F4-LOTE concorrente: duas confirmações da mesma memória ao mesmo tempo põem um pedido só na fila', () => comCasaDaMarcacao(async (casa) => {
  casa.guardarCatalogo();
  const { id } = criar(casa), agora = casa.relogio().toISOString();
  const marca = path.join(casa.pasta, 'primeiro-com-a-trava'), fim = path.join(casa.pasta, 'fim-do-segundo');
  // O primeiro segura a trava e só grava quando o segundo a pede. Sem trava, o segundo terminaria antes, e os dois gravariam.
  const [primeiro, segundo] = await Promise.all([
    confirmarNoFilho(casa, { ids: [id], agora, ponto: { faz: 'espera-o-outro', marca, fimDoOutro: fim } }),
    confirmarNoFilho(casa, { ids: [id], agora, ponto: { faz: 'responde-depois', marca, fim } }),
  ]);
  assert.deepEqual([primeiro, segundo], [{ sinal: null, saida: 'enviada', erro: '' }, { sinal: null, saida: 'memory.draft.sent', erro: '' }]);
  assert.deepEqual(naFila(casa), [id]);
  assert.deepEqual([...pedidosGuardados(casa)], [[id, listarFila(casa.env)[0].requestId]]);
}));
