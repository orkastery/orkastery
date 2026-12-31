/**
 * RM-121 F5: o que a prévia mostra, o que a confirmação cobre e a operação com que o envio sai. O terminal é de teste, e
 * quem responde é a instância de `apoio-instancia-do-time.ts`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem
 * usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonical, digest } from '../src/company-brain-contract';
import { confirmarNoTerminal } from '../src/team-confirmation';
import { MemoriaConfirmada, emitirProva } from '../src/team-confirmation-proof';
import { conferirIdentidade, enfileirarMemoria, entregarFila, refazerItem } from '../src/team-delivery';
import { personIdDaInscricao } from '../src/team-destination';
import { CamposDaMarcacao, criarRascunho, montarRegistro } from '../src/team-draft';
import { DadosDoPedido, chavePublicaDaMaquina, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { DestinoDoPr, PedidoDeMemoria, gravarPedido, lerItem, listarFila } from '../src/team-queue';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

const ITENS = CATALOGO as ItemDoCatalogo[];

/** Põe a instância de teste no lugar das respostas fixas, com a máquina da casa cadastrada, e dá um perfil à pessoa. */
function instanciaCom(casa: CasaDaMarcacao, perfil: string): void {
  const { env, orkmind, destino } = casa, { machineId, chave } = lerChaveDaMaquina(env);
  const pessoa = personIdDaInscricao(destino.inscricaoId, env);
  orkmind.reagir({ padrao: { faz: 'atende' } });
  orkmind.gravarEstado({
    tenant_id: destino.tenantId, catalog: CATALOGO, requests: [], decisions: [], memories: [],
    members: [{ team_id: destino.timeId, person_id: pessoa, profile: perfil, active: true }],
    machines: [{ person_id: pessoa, machine_id: machineId, public_key: chavePublicaDaMaquina(chave), revoked: false }],
  });
}
function trocarPerfil({ orkmind }: CasaDaMarcacao, perfil: string): void {
  const estado = orkmind.estado();
  orkmind.gravarEstado({ ...estado, members: estado.members.map((m) => ({ ...m, profile: perfil })) });
}
/** Os títulos das memórias que valem para o time. */
const doTime = ({ orkmind }: CasaDaMarcacao): string[] => orkmind.estado().memories.map((m) => m.record.title);

/** Confirma uma memória no terminal e devolve o pedido que ficou na fila. */
function confirmar({ env, relogio }: CasaDaMarcacao, campos: CamposDaMarcacao = {}): PedidoDeMemoria {
  const { id } = criarRascunho(marcacao(campos), { env, relogio });
  const { memorias: [{ estado, requestId }], falha } = confirmarNoTerminal([id],
    { env, relogio, largura: 200, terminal: { interativo: true, perguntar: () => 'enviar' } });
  assert.deepEqual([estado, falha], ['enviada', null]);
  return lerItem(requestId!, env)!.pedido!;
}
/** Uma rodada de entrega, com o motivo e o resultado de cada item. */
const entregar = ({ env, relogio }: CasaDaMarcacao) =>
  entregarFila({ env, relogio }).tentativas.map(({ requestId, motivo, resultado }) => ({ requestId, motivo, resultado }));

/** A prova emitida para uma operação ou para um PR não serve para outros, e a fila só guarda pedido com memória. */
function conferirProva(casa: CasaDaMarcacao): void {
  const { env, time, destino } = casa;
  casa.guardarCatalogo('architect');
  const registro = montarRegistro({ ...marcacao(), id: randomUUID() }, destino, ITENS, env);
  const pr: DestinoDoPr = { forja: 'github', host: 'github.com', repositorio: 'empresa-exemplo/rede', contaId: 42 };
  type Confirmado = Pick<MemoriaConfirmada, 'operacao' | 'pr'>;
  const provaDe = (confirmado: Confirmado) =>
    emitirProva({ registroSha256: digest(registro), tenantId: destino.tenantId, timeId: destino.timeId, ...confirmado });
  const enfileirar = (prova: ReturnType<typeof provaDe>, enviado: Confirmado) => enfileirarMemoria(
    { registro, catalogo: ITENS, destino, requestId: randomUUID(), criadoEm: casa.relogio().toISOString(), prova, ...enviado }, { env });
  const recusada = (nome: string, confirmado: Confirmado, enviado: Confirmado): void => {
    const antes = foto(time), prova = provaDe(confirmado);
    assert.throws(() => enfileirar(prova, enviado), recusa('memory.confirmation.required'), nome);
    // A prova recusada também não vale depois, nem para o que ela cobria.
    assert.throws(() => enfileirar(prova, confirmado), recusa('memory.confirmation.required'), nome);
    assert.deepEqual(foto(time), antes, nome);
  };
  const revisao = 'memory.submit', direta = 'memory.write';
  recusada('da revisão para a direta', { operacao: revisao }, { operacao: direta });
  recusada('da direta para a revisão', { operacao: direta }, { operacao: revisao });
  recusada('sem operação para a direta', {}, { operacao: direta });
  recusada('da direta para sem operação', { operacao: direta }, {});
  recusada('com PR para sem PR', { pr }, {});
  recusada('sem PR para com PR', {}, { pr });
  const outros: Partial<DestinoDoPr>[] = [{ forja: 'gitlab' }, { host: 'forja.exemplo.invalid' }, { repositorio: 'empresa-exemplo/outra' }, { contaId: 43 }];
  for (const outro of outros) recusada(`outro PR: ${JSON.stringify(outro)}`, { pr }, { pr: { ...pr, ...outro } });
  // O que vale é o destino mostrado, mesmo que o objeto mude depois da resposta.
  const mudado = { ...pr }, provaDoMostrado = provaDe({ pr: mudado }), semMudanca = foto(time);
  mudado.contaId = 43;
  assert.throws(() => enfileirar(provaDoMostrado, { pr: mudado }), recusa('memory.confirmation.required'));
  assert.deepEqual(foto(time), semMudanca);

  // O par certo entra na fila, com a operação confirmada. Sem ela, vale o envio para a revisão.
  const certos: [Confirmado, Confirmado, string][] = [
    [{ operacao: direta }, { operacao: direta }, direta], [{ operacao: revisao }, { operacao: revisao }, revisao],
    [{}, { operacao: revisao, pr: null }, revisao], [{ operacao: revisao, pr }, { operacao: revisao, pr: { ...pr } }, revisao],
  ];
  for (const [confirmado, enviado, operacao] of certos) {
    const { requestId } = enfileirar(provaDe(confirmado), enviado), { pedido } = lerItem(requestId, env)!;
    assert.deepEqual([pedido?.operation, digest(pedido?.payload)], [operacao, digest(registro)], JSON.stringify(confirmado));
  }

  // A fila só guarda as duas operações que levam memória, ao gravar e ao ler.
  const cabecalho = { tenantId: destino.tenantId, teamId: destino.timeId,
    personId: personIdDaInscricao(destino.inscricaoId, env), maquina: lerChaveDaMaquina(env), hora: casa.relogio() };
  const request_hash = digest('um pedido'), antes = listarFila(env);
  const outras = [
    { operacao: 'identity.check' }, { operacao: 'catalog.read' }, { operacao: 'review.list', payload: { scope: 'team' } },
    { operacao: 'review.read', payload: { request_hash } }, { operacao: 'review.approve', payload: { request_hash, evidence: null } },
    { operacao: 'review.refuse', payload: { request_hash, reason: 'Motivo de teste' } },
    { operacao: 'profile.change', payload: { person_id: 'github:github.com/43', profile: 'builder' } },
  ];
  for (const outra of outras) {
    const pedido = montarPedido({ ...cabecalho, requestId: randomUUID(), ...outra } as DadosDoPedido);
    assert.throws(() => gravarPedido(pedido, env), recusa('memory.identity.operation-unsupported'), outra.operacao);
    assert.deepEqual(listarFila(env), antes, outra.operacao);
    const arquivo = path.join(time, 'fila', `${pedido.request_id}.json`);
    fs.writeFileSync(arquivo, canonical(pedido), { mode: 0o600 });
    assert.equal(lerItem(pedido.request_id, env)!.pedido, null, outra.operacao);
    fs.rmSync(arquivo);
  }
}

/** Pela confirmação, a operação sai do perfil e da importância, e a instância a aceita assim. */
function conferirOperacaoDoEnvio(casa: CasaDaMarcacao): void {
  instanciaCom(casa, 'builder');
  const esperado: [perfil: string, importancia: string, operacao: string, resultado: string][] = [
    ['builder', 'important', 'memory.submit', 'recebido'], ['maintainer', 'low', 'memory.submit', 'recebido'],
    ['architect', 'important', 'memory.write', 'gravado'], ['leadership', 'medium', 'memory.write', 'gravado'],
  ];
  for (const [perfil, importancia, operacao, resultado] of esperado) {
    trocarPerfil(casa, perfil);
    const valiam = doTime(casa), titulo = `Memória de ${perfil}`;
    const { request_id, operation, payload } = confirmar(casa, { titulo, importancia } as CamposDaMarcacao);
    assert.deepEqual([operation, payload.author.profile], [operacao, perfil]);
    assert.deepEqual(entregar(casa), [{ requestId: request_id, motivo: null, resultado }], perfil);
    assert.deepEqual(doTime(casa), operacao === 'memory.write' ? [...valiam, titulo] : valiam, perfil);
  }
}

test('RM121F5-PREVIA prova: a prova vale só para a operação e para o destino do PR confirmados, e o envio sai com a operação do perfil', async () => {
  await comCasaDaMarcacao(conferirProva);
  await comCasaDaMarcacao(conferirOperacaoDoEnvio);
});

test('RM121F5-PREVIA refazer: a gravação direta de quem virou Builder sai para a revisão, e o envio para a revisão nunca vira gravação direta', () => comCasaDaMarcacao((casa) => {
  const { env, relogio, orkmind, destino } = casa;
  instanciaCom(casa, 'builder');
  /** Confirma com um perfil, muda o perfil, tem o envio recusado e o refaz. Devolve o pedido antigo, o novo e o resultado. */
  const refazer = (antes: string, depois: string, titulo: string) => {
    trocarPerfil(casa, antes);
    const antigo = confirmar(casa, { titulo }), valiam = doTime(casa);
    trocarPerfil(casa, depois);
    orkmind.reagir({ padrao: { faz: 'atende' }, porPedido: { [antigo.request_id]: { faz: 'recusa', motivo: 'memory.identity.profile-mismatch' } } });
    assert.deepEqual(entregar(casa), [{ requestId: antigo.request_id, motivo: 'memory.identity.profile-mismatch', resultado: null }], titulo);
    // Recusada, ela fica na fila como foi confirmada e não vale para o time.
    assert.deepEqual(listarFila(env).map((i) => i.pedido), [antigo], titulo);
    assert.deepEqual(doTime(casa), valiam, titulo);

    conferirIdentidade(destino, { env, relogio });
    const { requestId } = refazerItem(antigo.request_id, { env, relogio }), novo = lerItem(requestId, env)!.pedido!;
    assert.notEqual(requestId, antigo.request_id);
    assert.deepEqual(listarFila(env).map((i) => i.requestId), [requestId], titulo);
    assert.deepEqual(novo.payload, { ...antigo.payload, author: { ...antigo.payload.author, profile: depois } }, titulo);
    const [{ motivo, resultado }] = entregar(casa);
    assert.deepEqual([motivo, listarFila(env)], [null, []], titulo);
    return { operacoes: [antigo.operation, novo.operation], resultado, vale: doTime(casa).includes(titulo) };
  };
  const revisao = 'memory.submit', direta = 'memory.write';
  assert.deepEqual(refazer('architect', 'builder', 'Arquiteto que virou Builder'), { operacoes: [direta, revisao], resultado: 'recebido', vale: false });
  assert.deepEqual(refazer('leadership', 'maintainer', 'Liderança que virou Mantenedor'), { operacoes: [direta, revisao], resultado: 'recebido', vale: false });
  assert.deepEqual(refazer('builder', 'architect', 'Builder que virou Arquiteto'), { operacoes: [revisao, revisao], resultado: 'recebido', vale: false });
  assert.deepEqual(refazer('maintainer', 'leadership', 'Mantenedor que virou Liderança'), { operacoes: [revisao, revisao], resultado: 'recebido', vale: false });
  // Quem ainda pode gravar direto continua gravando.
  assert.deepEqual(refazer('architect', 'leadership', 'Arquiteto que virou Liderança'), { operacoes: [direta, direta], resultado: 'gravado', vale: true });
}));
