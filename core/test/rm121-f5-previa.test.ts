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
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { canonical, digest } from '../src/company-brain-contract';
import { lerListaLocal } from '../src/dado-privado';
import { Locale, comLocale } from '../src/locale';
import type { ManifestoCarregado } from '../src/manifest';
import { registrarFerramentasDaMemoriaDoTime } from '../src/mcp-team-memory';
import { adesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { executarCliDoTime } from '../src/team-cli';
import { confirmarNoDialogo, confirmarNoTerminal } from '../src/team-confirmation';
import { MemoriaConfirmada, emitirProva } from '../src/team-confirmation-proof';
import { conferirIdentidade, enfileirarMemoria, entregarFila, guardarPerfil, refazerItem } from '../src/team-delivery';
import { personIdDaInscricao } from '../src/team-destination';
import { CamposDaMarcacao, RecusaDaMarcacao, criarRascunho, montarRegistro } from '../src/team-draft';
import { DadosDoPedido, chavePublicaDaMaquina, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import type { Importancia, ItemDoCatalogo } from '../src/team-memory-contract';
import { textoDaPrevia } from '../src/team-preview';
import { DestinoDoPr, PedidoDeMemoria, gravarPedido, lerDestinoDoPr, lerItem, listarFila } from '../src/team-queue';
import { documentoDoPr } from '../src/team-review-contract';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

const ITENS = CATALOGO as ItemDoCatalogo[];
/** A linha que a obrigatória leva no conteúdo. Sem ela, a prévia avisa que falta o link, e o aviso é mais um bloco. */
const DOCUMENTACAO = 'Documentação: https://docs.example.com/fila';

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

/* ---------------------------------------------------------------- prévia */

/** As linhas da prévia que o diálogo mostra para esta memória, com o perfil guardado. */
function previaDe(casa: CasaDaMarcacao, campos: CamposDaMarcacao, { locale = 'pt-BR' as Locale, largura = 200, itens = ITENS, pr = undefined as DestinoDoPr | undefined,
  pergunta = 'dialogo' as 'terminal' | 'dialogo' } = {}): string[] {
  const { env, destino, relogio } = casa, registro = montarRegistro({ ...marcacao(campos), id: randomUUID() }, destino, itens, env);
  return comLocale(locale, () => textoDaPrevia({ registro, destinos: [destino], catalogo: itens, lista: lerListaLocal(null, null, env), pr,
    agora: relogio(), pergunta, largura })).split('\n');
}
const IMPORTANCIAS: readonly Importancia[] = ['low', 'medium', 'important', 'mandatory'];
const PERFIS = ['builder', 'maintainer', 'architect', 'leadership'];
/** O que se espera, escrito aqui: só Arquiteto e Liderança gravam direto, e nunca a obrigatória. */
const gravaDireto = (perfil: string, importancia: Importancia): boolean =>
  ['architect', 'leadership'].includes(perfil) && importancia !== 'mandatory';
const PRIMEIRA: Record<Locale, { revisao: string; direta: string }> = {
  'pt-BR': { revisao: 'Vai para a revisão do time time-exemplo, no tenant empresa-exemplo',
    direta: 'Vale assim que chegar ao time time-exemplo, no tenant empresa-exemplo' },
  en: { revisao: 'Goes to the review of team time-exemplo, in tenant empresa-exemplo',
    direta: 'Takes effect as soon as it reaches team time-exemplo, in tenant empresa-exemplo' },
};
const LINGUAS = Object.keys(PRIMEIRA) as Locale[];
/** A última linha: o que `enviar` faz com a memória que vai para a revisão e com a que vale assim que chega. */
const PERGUNTA: Record<Locale, Record<'terminal' | 'dialogo', { revisao: string; direta: string }>> = {
  'pt-BR': {
    terminal: { revisao: 'Digite `enviar` para mandar esta memória para a aprovação de Arquiteto ou Liderança, ou `tirar` para deixá-la fora. ' +
      'Qualquer outra resposta interrompe o lote, e nenhuma memória é enviada.',
    direta: 'Digite `enviar` para enviar esta memória ao time ou `tirar` para deixá-la fora. Qualquer outra resposta interrompe o lote, e nenhuma memória é enviada.' },
    dialogo: { revisao: 'Só `enviar` manda para Arquiteto ou Liderança aprovar; `tirar` deixa fora.',
      direta: '`enviar` envia e `tirar` deixa fora. Se recusar ou cancelar, nada é enviado.' },
  },
  en: {
    terminal: { revisao: 'Type `enviar` to send this memory for approval by an Architect or Leadership, or `tirar` to leave it out. ' +
      'Any other answer stops the batch, and no memory is sent.',
    direta: 'Type `enviar` to send this memory to the team or `tirar` to leave it out. Any other answer stops the batch, and no memory is sent.' },
    dialogo: { revisao: 'Only `enviar` sends it for Architect or Leadership approval; `tirar` does not.',
      direta: '`enviar` sends, `tirar` leaves out. Decline or cancel, and nothing is sent.' },
  },
};

test('RM121F5-PREVIA operacao: a primeira linha diz se a memória vai para a revisão ou se vale assim que chegar, e a prévia não cresce', () => comCasaDaMarcacao((casa) => {
  for (const perfil of PERFIS) {
    casa.guardarCatalogo(perfil);
    for (const importancia of IMPORTANCIAS) {
      for (const locale of LINGUAS) {
        const { revisao, direta } = PRIMEIRA[locale];
        assert.equal(previaDe(casa, { importancia }, { locale })[0], gravaDireto(perfil, importancia) ? direta : revisao, `${perfil} ${importancia} ${locale}`);
      }
      // A prévia que a confirmação mostra diz a operação do pedido que entra na fila.
      const { env, relogio } = casa, perguntas: string[] = [], { id } = criarRascunho(marcacao({ importancia }), { env, relogio });
      const { memorias: [{ requestId }] } = confirmarNoTerminal([id], { env, relogio, largura: 200,
        terminal: { interativo: true, perguntar: (texto) => { perguntas.push(texto); return 'enviar'; } } });
      const primeira = perguntas[0].split('\n')[0], { revisao, direta } = PRIMEIRA['pt-BR'];
      assert.deepEqual([perguntas.length, lerItem(requestId!, env)!.pedido!.operation],
        [1, { [revisao]: 'memory.submit', [direta]: 'memory.write' }[primeira]], `${perfil} ${importancia}`);
    }
  }

  // Com nomes curtos e 80 colunas, o tamanho no diálogo que o guia diz, sem contar o conteúdo.
  const curtos = ITENS.map((item) => ({ ...item, title: 'Nome' }));
  const todas = [['architecture', 'platform', 'plataforma-exemplo'], ['engineering', 'component', 'componente-exemplo'], ['factory', 'team', 'time-exemplo']]
    .map(([layer, kind, id]) => ({ layer, context: { kind, id } }));
  const tamanhos = (perfil: string, locale: Locale = 'pt-BR'): number[] => {
    casa.guardarCatalogo(perfil, curtos);
    return [1, 2, 3].map((n) => previaDe(casa, { conteudo: 'uma linha', tags: todas.slice(0, n) }, { locale, largura: 80, itens: curtos }).length - 1);
  };
  assert.deepEqual(tamanhos('builder'), [19, 20, 21]);
  assert.deepEqual(tamanhos('maintainer'), [19, 20, 21]);
  assert.deepEqual(tamanhos('builder', 'en'), [19, 20, 21]);
  // A gravação direta não tem a linha de quem lê antes da aprovação.
  assert.deepEqual(tamanhos('architect'), [18, 19, 20]);
}));

test('RM121F5-PREVIA pergunta: enviar manda a memória para a aprovação de Arquiteto ou Liderança, e só a gravação direta não fala em aprovação', () => comCasaDaMarcacao((casa) => {
  for (const perfil of PERFIS) {
    casa.guardarCatalogo(perfil);
    for (const importancia of IMPORTANCIAS) for (const locale of LINGUAS) for (const pergunta of ['terminal', 'dialogo'] as const) {
      const caminho = gravaDireto(perfil, importancia) ? 'direta' : 'revisao', nome = `${perfil} ${importancia} ${locale} ${pergunta}`;
      assert.equal(previaDe(casa, { importancia }, { locale, pergunta, largura: 400 }).at(-1), PERGUNTA[locale][pergunta][caminho], nome);
    }
  }
}));

test('RM121F5-PREVIA leitores: diz quem lê antes e depois da aprovação, e na gravação direta só quem lê depois de chegar', () => comCasaDaMarcacao((casa) => {
  const naRevisao: Record<Locale, string[]> = {
    'pt-BR': [PRIMEIRA['pt-BR'].revisao, 'Quem lê na organização empresa-exemplo:',
      '  antes da aprovação: autor, Arquiteto, Liderança e quem opera a instância',
      '  depois dela, leem o conteúdo os membros ativos de time-exemplo, Nome de time-exemplo',
      '  depois dela, todos veem título, contexto, tags, importância e time', ''],
    en: [PRIMEIRA.en.revisao, 'Who can read it in organization empresa-exemplo:',
      '  before approval: author, Architect, Leadership and the instance operator',
      '  after it, the content is read by active members of time-exemplo, Nome de time-exemplo',
      '  after it, everyone sees title, context, tags, importance and team', ''],
  };
  const naDireta: Record<Locale, string[]> = {
    'pt-BR': [PRIMEIRA['pt-BR'].direta, 'Quem lê na organização empresa-exemplo:',
      '  depois de chegar, leem o conteúdo os membros ativos de time-exemplo, Nome de time-exemplo',
      '  depois de chegar, todos veem título, contexto, tags, importância e time', ''],
    en: [PRIMEIRA.en.direta, 'Who can read it in organization empresa-exemplo:',
      '  after it arrives, the content is read by active members of time-exemplo, Nome de time-exemplo',
      '  after it arrives, everyone sees title, context, tags, importance and team', ''],
  };
  for (const perfil of PERFIS) {
    casa.guardarCatalogo(perfil);
    for (const importancia of IMPORTANCIAS) {
      for (const locale of LINGUAS) {
        const linhas = previaDe(casa, { importancia }, { locale });
        assert.deepEqual(linhas.slice(0, linhas.indexOf('') + 1), (gravaDireto(perfil, importancia) ? naDireta : naRevisao)[locale],
          `${perfil} ${importancia} ${locale}`);
      }
    }
  }
}));

/** Muda a inscrição da casa. O repositório é o coletivo, no campo `empresa`, e o da pessoa fica em `rede`. */
function mudarInscricao({ env }: CasaDaMarcacao, { forja, host, repositorio, contaId }: DestinoDoPr): void {
  const empresa = { forja, host, caminho: repositorio };
  gravarAdesaoRedeEmpresa({ ...adesaoRedeEmpresa('inscricao-exemplo', env)!, empresa, rede: { ...empresa, caminho: 'pessoa-exemplo/rede' },
    projetos: [empresa], maestroRef: { forja, host, accountId: contaId } }, env);
}

/** A prévia da confirmação, no terminal e no diálogo, mostra o destino da inscrição, e é ele que o envio leva. */
async function conferirPrNaConfirmacao(casa: CasaDaMarcacao, pr: DestinoDoPr, linhasDoPr: string[]): Promise<void> {
  const { env, relogio } = casa, opcoes = { env, relogio, largura: 200 };
  mudarInscricao(casa, pr);
  casa.guardarCatalogo();
  const rotas: Record<string, (id: string, previas: string[]) => ReturnType<typeof confirmarNoTerminal> | ReturnType<typeof confirmarNoDialogo>> = {
    terminal: (id, previas) => confirmarNoTerminal([id],
      { ...opcoes, terminal: { interativo: true, perguntar: (texto) => { previas.push(texto); return 'enviar'; } } }),
    dialogo: (id, previas) => confirmarNoDialogo([id], { signal: new AbortController().signal, conferir: () => undefined,
      abrir: ({ mensagem }) => { previas.push(mensagem); return Promise.resolve({ action: 'accept', content: { resposta: 'enviar' } }); } }, opcoes),
  };
  for (const [rota, confirmarPor] of Object.entries(rotas)) for (const importancia of ['mandatory', 'important']) {
    const nome = `${pr.forja} ${rota} ${importancia}`, previas: string[] = [], { id } = criarRascunho(marcacao({ importancia }), { env, relogio });
    const { memorias: [{ estado, requestId }], falha } = await confirmarPor(id, previas);
    assert.deepEqual([estado, falha, previas.length], ['enviada', null, 1], nome);
    const primeiro = previas[0].split('\n\n')[0].split('\n');
    if (importancia === 'mandatory') {
      assert.deepEqual(primeiro.slice(-linhasDoPr.length), linhasDoPr, nome);
      assert.deepEqual(lerDestinoDoPr(requestId!, env), { ...pr, recebidoEm: null }, nome);
    } else {
      assert.doesNotMatch(previas[0], /\bPR\b/, nome);
      assert.equal(lerDestinoDoPr(requestId!, env), null, nome);
    }
    assert.ok(!previas[0].includes('pessoa-exemplo/rede'), nome);
  }
}

test('RM121F5-PREVIA pr: a obrigatória mostra o repositório, a conta e os campos do PR, no primeiro bloco, e a importante não fala em PR', () => comCasaDaMarcacao(async (casa) => {
  const github: DestinoDoPr = { forja: 'github', host: 'github.com', repositorio: 'empresa-exemplo/rede', contaId: 42 };
  const gitlab: DestinoDoPr = { forja: 'gitlab', host: 'gitlab.exemplo.invalid', repositorio: 'grupo-exemplo/subgrupo/rede', contaId: 77 };
  const esperadas: Record<Locale, (repositorio: string, conta: string) => string[]> = {
    'pt-BR': (repositorio, conta) => ['Quando a instância receber a memória, será aberto um PR:',
      `  repositório: ${repositorio}`, `  conta: ${conta}`,
      '  campos: tenant, time, título, importância, contexto, tags e hash do envio',
      '  se ela for recusada, quem lê o repositório continua vendo esses campos'],
    en: (repositorio, conta) => ['Once the instance receives the memory, a PR will be opened:',
      `  repository: ${repositorio}`, `  account: ${conta}`,
      '  fields: tenant, team, title, importance, context, tags and submission hash',
      '  if it is refused, whoever reads the repository still sees these fields'],
  };
  const destinos: [DestinoDoPr, string, string][] = [
    [github, 'GitHub, github.com/empresa-exemplo/rede', 'github:github.com/42'],
    [gitlab, 'GitLab, gitlab.exemplo.invalid/grupo-exemplo/subgrupo/rede', 'gitlab:gitlab.exemplo.invalid/77'],
  ];
  // O id do registro é sorteado a cada prévia.
  const semId = (linhas: string[]): string[] => linhas.filter((linha) => !linha.startsWith('  id: '));
  const blocos = (linhas: string[]): number => linhas.join('\n').split('\n\n').length;
  const obrigatoria: CamposDaMarcacao = { importancia: 'mandatory', conteudo: `A fila guarda o pedido.\n${DOCUMENTACAO}` };
  for (const perfil of ['builder', 'architect']) {
    casa.guardarCatalogo(perfil);
    for (const locale of LINGUAS) {
      const semPr = previaDe(casa, obrigatoria, { locale }), fim = semPr.indexOf('');
      const importante = previaDe(casa, { importancia: 'important' }, { locale });
      for (const [pr, repositorio, conta] of destinos) {
        const nome = `${perfil} ${locale} ${pr.forja}`, linhas = previaDe(casa, obrigatoria, { locale, pr });
        const doPr = esperadas[locale](repositorio, conta);
        // As linhas do PR vêm logo depois de quem lê, e o resto da prévia não muda.
        assert.deepEqual(semId(linhas), semId([...semPr.slice(0, fim), ...doPr, ...semPr.slice(fim)]), nome);
        assert.equal(blocos(linhas), blocos(importante), nome);
        // Com 80 colunas, nenhuma das linhas de texto fixo quebra.
        const estreita = previaDe(casa, obrigatoria, { locale, pr, largura: 80 });
        for (const linha of doPr) assert.ok(estreita.includes(linha), `${nome}: ${linha}`);
      }
      assert.doesNotMatch(importante.join('\n'), /\bPR\b|repositório|repository/, `${perfil} ${locale}`);
    }
  }

  // Os campos citados são os do documento que vai ao PR. O `schema` é fixo e não descreve a memória.
  const registro = montarRegistro({ ...marcacao({ importancia: 'mandatory' }), id: randomUUID() }, casa.destino, ITENS, casa.env);
  assert.deepEqual(Object.keys(documentoDoPr(registro, digest('um pedido'))),
    ['schema', 'tenant_id', 'team_id', 'title', 'importance', 'context', 'layer_tags', 'request_hash']);

  for (const [pr, repositorio, conta] of destinos) await conferirPrNaConfirmacao(casa, pr, esperadas['pt-BR'](repositorio, conta));
}));

test('RM121F5-PREVIA mudou: perfil, repositório ou conta trocados entre a prévia e a resposta recusam o envio, e a fila fica igual', async () => {
  const pr: DestinoDoPr = { forja: 'github', host: 'github.com', repositorio: 'empresa-exemplo/rede', contaId: 42 };
  const perfil = (novo: string) => ({ destino, relogio, env }: CasaDaMarcacao): void => { guardarPerfil(destino, novo, relogio(), env); };
  const inscricao = (mudanca: Partial<DestinoDoPr>) => (casa: CasaDaMarcacao): void => mudarInscricao(casa, { ...pr, ...mudanca });
  const encerrar = ({ env }: CasaDaMarcacao): void => {
    gravarAdesaoRedeEmpresa({ ...adesaoRedeEmpresa('inscricao-exemplo', env)!, estado: 'encerrada' }, env);
  };
  const semInscricao = 'memory.identity.enrollment-missing';
  const mudancas: [nome: string, importancia: Importancia, mudar: (casa: CasaDaMarcacao) => void, causa?: string][] = [
    ['perfil da obrigatória', 'mandatory', perfil('maintainer')], ['operação', 'important', perfil('architect')],
    ['repositório', 'mandatory', inscricao({ repositorio: 'empresa-exemplo/outra' })], ['conta', 'mandatory', inscricao({ contaId: 43 })],
    ['inscrição encerrada', 'mandatory', encerrar, semInscricao],
  ];
  for (const [nome, importancia, mudar, causa] of mudancas) await comCasaDaMarcacao((casa) => {
    const { env, relogio, time } = casa;
    mudarInscricao(casa, pr);
    casa.guardarCatalogo();
    // Um envio que já estava na fila, com o PR dele, também não muda.
    confirmar(casa, { importancia: 'mandatory' });
    const daFila = () => ['fila', 'estado', 'pr'].map((p) => path.join(time, p)).filter((p) => fs.existsSync(p)).map(foto);
    const { id } = criarRascunho(marcacao({ importancia }), { env, relogio }), antes = daFila();
    const responder = (naPergunta: () => void) => {
      let perguntas = 0;
      const executar = () => confirmarNoTerminal([id], { env, relogio, terminal: { interativo: true,
        perguntar: () => { perguntas += 1; naPergunta(); return 'enviar'; } } });
      return { executar, perguntas: () => perguntas };
    };
    const mudada = responder(() => mudar(casa));
    assert.throws(mudada.executar, (e) => recusa('memory.confirmation.changed')(e)
      && (e instanceof RecusaDaMarcacao ? e.detalhes.causa : undefined) === causa, nome);
    assert.equal(mudada.perguntas(), 1, nome);
    assert.deepEqual(daFila(), antes, nome);
    assert.equal(antes.length, 3, nome);

    if (causa) {
      // Sem inscrição ativa não há destino, e a obrigatória nem chega à pergunta.
      const sem = responder(() => undefined);
      assert.throws(sem.executar, recusa(causa), nome);
      assert.deepEqual([sem.perguntas(), daFila()], [0, antes], nome);
      mudarInscricao(casa, pr);
      gravarAdesaoRedeEmpresa({ ...adesaoRedeEmpresa('inscricao-exemplo', env)!, estado: 'ativa' }, env);
    }
    // Sem troca, o envio sai com o que a nova prévia mostrou.
    const { memorias: [{ estado, requestId }] } = responder(() => undefined).executar();
    const { empresa, maestroRef } = adesaoRedeEmpresa('inscricao-exemplo', env)!;
    assert.equal(estado, 'enviada', nome);
    assert.deepEqual(lerDestinoDoPr(requestId!, env), importancia !== 'mandatory' ? null
      : { ...pr, repositorio: empresa.caminho, contaId: maestroRef.accountId, recebidoEm: null }, nome);
  });
});

/* ---------------------------------------------- comando e ferramenta MCP */

/** O PR da inscrição, diferente do que a casa já tem, e as linhas dele no fim do primeiro bloco. */
const PR_DA_INSCRICAO: DestinoDoPr = { forja: 'gitlab', host: 'gitlab.exemplo.invalid', repositorio: 'grupo-exemplo/subgrupo/rede', contaId: 77 };
const LINHAS_DO_PR: Record<Locale, string[]> = {
  'pt-BR': ['Quando a instância receber a memória, será aberto um PR:',
    '  repositório: GitLab, gitlab.exemplo.invalid/grupo-exemplo/subgrupo/rede', '  conta: gitlab:gitlab.exemplo.invalid/77'],
  en: ['Once the instance receives the memory, a PR will be opened:',
    '  repository: GitLab, gitlab.exemplo.invalid/grupo-exemplo/subgrupo/rede', '  account: gitlab:gitlab.exemplo.invalid/77'],
};
/** Confere que a prévia traz o PR no primeiro bloco e só nele, ou que não fala em PR. */
function conferirPrNaPrevia(previa: string, importancia: Importancia, locale: Locale): void {
  const nome = `${importancia} ${locale}`, [primeiro, ...outros] = previa.split('\n\n'), linhas = primeiro.split('\n');
  if (importancia === 'mandatory') {
    const inicio = linhas.indexOf(LINHAS_DO_PR[locale][0]);
    assert.deepEqual(linhas.slice(inicio, inicio + 3), LINHAS_DO_PR[locale], nome);
    assert.doesNotMatch(outros.join('\n'), /\bPR\b/, nome);
  } else assert.doesNotMatch(previa, /\bPR\b|grupo-exemplo/, nome);
  assert.ok(!previa.includes('pessoa-exemplo/rede'), nome);
}

test('RM121F5-PREVIA comando: ork memory time previa mostra o repositório e a conta do PR na obrigatória, e não fala em PR na importante', () => comCasaDaMarcacao((casa) => {
  const { env, relogio } = casa;
  mudarInscricao(casa, PR_DA_INSCRICAO);
  casa.guardarCatalogo();
  for (const importancia of ['mandatory', 'important'] as const) for (const locale of LINGUAS) {
    const { id } = criarRascunho(marcacao({ importancia }), { env, relogio });
    const { codigo, stdout, stderr } = executarCliDoTime('previa', [id], {}, locale, env, { relogio });
    assert.deepEqual([codigo, stderr], [0, ''], `${importancia} ${locale}`);
    conferirPrNaPrevia(stdout, importancia, locale);
  }
}));

test('RM121F5-PREVIA ferramenta: ork_team_memory_draft mostra o PR na obrigatória, e avisos traz o dado privado do conteúdo sem linha do PR', () => comCasaDaMarcacao(async (casa) => {
  const { env, relogio, pasta } = casa, raiz = path.join(pasta, 'projeto');
  fs.mkdirSync(raiz);
  mudarInscricao(casa, PR_DA_INSCRICAO);
  casa.guardarCatalogo();
  type Resposta = { ok: boolean; avisos: string[]; previa: string };
  /** Chama a ferramenta como o servidor a chama, na língua do dono do projeto. */
  const rascunho = async (locale: Locale, args: object): Promise<Resposta> => {
    let resposta: Promise<CallToolResult> | undefined;
    registrarFerramentasDaMemoriaDoTime((nome, { inputSchema }, executar) => {
      if (nome === 'ork_team_memory_draft') resposta = executar(inputSchema.parse(args), { signal: new AbortController().signal });
    }, {
      carregar: () => ({ raiz, manifesto: { owner: { language: locale } } }) as unknown as ManifestoCarregado,
      elicitar: () => assert.fail('o rascunho não abre diálogo'), temFormulario: () => false, opcoes: { env, relogio },
    });
    const [{ text }] = (await resposta!).content as { text: string }[];
    return JSON.parse(text) as Resposta;
  };
  // Montado aqui, para este arquivo não ter um e-mail. A regra não acusa domínio reservado para exemplo.
  const email = ['pessoa', 'empresa-exemplo.com'].join('@');
  const avisosEsperados: Record<Locale, RegExp[]> = {
    'pt-BR': [/e-mail/, /^O catálogo é o guardado nesta máquina/, /^O perfil é o guardado nesta máquina/],
    en: [/e-?mail/i, /catalog/i, /profile/i],
  };
  for (const locale of LINGUAS) for (const importancia of ['mandatory', 'important'] as const) {
    const nome = `${importancia} ${locale}`, conteudo = `Fale com ${email}.${importancia === 'mandatory' ? `\n${DOCUMENTACAO}` : ''}`;
    const { ok, avisos, previa } = await rascunho(locale, marcacao({ importancia, conteudo }));
    assert.equal(ok, true, nome);
    conferirPrNaPrevia(previa, importancia, locale);
    // Só os três avisos, cada um no seu lugar. Uma linha do PR aqui mudaria a contagem.
    assert.equal(avisos.length, 3, `${nome}: ${avisos.join(' / ')}`);
    avisosEsperados[locale].forEach((aviso, i) => assert.match(avisos[i], aviso, nome));
    for (const linha of [...LINHAS_DO_PR[locale], 'gitlab.exemplo.invalid']) assert.ok(!avisos.join('\n').includes(linha.trim()), nome);
  }
}));
