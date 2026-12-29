/**
 * RM-121 F4: a confirmação de uma memória do time, da prévia até a fila. O terminal é de teste, menos no caso do processo
 * filho. Nenhum caso fala com `orkmind` real, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../src/company-brain-contract';
import { adesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { OpcoesDaConfirmacao, confirmarNoTerminal } from '../src/team-confirmation';
import { guardarPerfil } from '../src/team-delivery';
import { ARQUIVO_DOS_DESTINOS, gravarDestino } from '../src/team-destination';
import {
  CamposDaMarcacao, Rascunho, RecusaDaMarcacao, apagarRascunho, criarRascunho, lerRascunho, listarRascunhos, montarRegistro, mudarRascunho,
} from '../src/team-draft';
import { hashDoPedido } from '../src/team-identity-contract';
import { trocarChaveDaMaquina } from '../src/team-identity-machine';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { listarFila } from '../src/team-queue';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import { CATALOGO, CasaDaMarcacao, arquivoDoCatalogo, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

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
const confirmar = (casa: CasaDaMarcacao, id: string, terminal: OpcoesDaConfirmacao['terminal'], mais: OpcoesDaConfirmacao = {}) =>
  confirmarNoTerminal(id, { env: casa.env, relogio: casa.relogio, largura: 200, terminal, ...mais });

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
  const roteiro = 'const c=require(process.argv[1]);try{const r=c.confirmarNoTerminal(process.argv[2],{resposta:"enviar",confirmar:true,' +
    'aprovado:true});process.stdout.write(r.estado)}catch(e){process.stdout.write(e.message)}';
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
