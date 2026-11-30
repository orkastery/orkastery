/**
 * RM-079, acréscimo de 29/11/2026 (C1 da ork-rm079retiaut): nas cinco recusas tipadas, `ork claims retirar` sai com 1,
 * deixa o stdout vazio e imprime no stderr o bloco da recusa em pt-BR, sem nada do recibo da retirada aceita. A claim
 * segue ativa, e a recusa sem substituta grava o `gate_blocked` e abre o pedido que o bloco mostra.
 */

import { strict as assert } from 'node:assert';
import { after, test } from 'node:test';
import { SaidaDaCli } from './cli-in-processo';
import {
  CasoDaRecusa, CasoMontado, cenarioDaRetirada, CREDENCIAL_GENERICA, LANG_PT, MARCADOR_DO_MOTIVO, MARCADOR_DO_VERIFICAR,
  MOTIVO_DA_RECUSA, retirar,
} from './rm079-recusa-apoio';

const cenario = cenarioDaRetirada('rm079-recusa-texto');
after(() => cenario.limpar());

const correcaoDoVerify = (thread: string) => `rode node core/dist/index.js verify ${thread} e repita a retirada`;

function argsDaRecusa(montado: CasoMontado): string[] {
  const [claim] = montado.aRetirar;
  return montado.substituta
    ? [montado.thread, claim.id, '--motivo-tipo', 'substituicao', '--substituida-por', montado.substituta.id,
      '--motivo', MOTIVO_DA_RECUSA]
    : [montado.thread, claim.id, '--motivo-tipo', 'erro', '--motivo', MOTIVO_DA_RECUSA];
}

function recusar(caso: CasoDaRecusa): { montado: CasoMontado; saida: SaidaDaCli } {
  const montado = cenario.caso(caso);
  return { montado, saida: retirar(cenario, LANG_PT, ...argsDaRecusa(montado)) };
}

/** O bloco pt-BR literal da recusa, com a quebra de linha que o `console.error` acrescenta. */
function bloco(motivo: string, claim: string, detalhe: string, correcao: string, pedido?: string): string {
  return [
    `Retirada recusada: ${motivo}`,
    `  claim       ${claim} continua ativa`,
    `  detalhe     ${detalhe}`,
    ...(pedido ? [`  pedido      ${pedido}`] : []),
    `  correcao    ${correcao}`,
    '',
  ].join('\n');
}

/**
 * A recusa: stdout vazio primeiro (quem le so o stdout nao recebe nada no formato do recibo), depois o codigo e o bloco.
 * As negacoes miram as linhas exatas do recibo, porque o detalhe da recusa sem substituta diz "retirada tipada".
 */
function conferirRecusa(montado: CasoMontado, saida: SaidaDaCli, esperado: string): void {
  assert.equal(saida.stdout, '', 'a recusa nao escreve no stdout');
  assert.equal(saida.status, 1);
  assert.equal(saida.stderr, esperado);
  const tudo = saida.stdout + saida.stderr;
  for (const linha of ['  retirada    tipada', '  autor       ', '  alegacao   ', '  motivo     ',
    '  o historico da alegacao continua', 'retirada da thread', 'continua ativa; retirada sem substituta']) {
    assert.equal(tudo.includes(linha), false, `a recusa trouxe a linha do recibo "${linha}"`);
  }
  for (const dado of [montado.aRetirar[0].alegacao, MARCADOR_DO_MOTIVO, MARCADOR_DO_VERIFICAR, CREDENCIAL_GENERICA,
    'segredo@', '[redigido]', '[credencial redigida]']) {
    assert.equal(tudo.includes(dado), false, `a recusa trouxe "${dado}"`);
  }
  assert.notEqual(cenario.estado(montado.thread, montado.aRetirar[0].id), 'retirada', 'a claim continua ativa');
}

test('RM-079 recusa C1: sem substituta, o bloco sai no stderr com o pedido aberto ao dono', () => {
  const { montado, saida } = recusar('sem-substituta');
  const pedido = cenario.pedidoDoLedger(montado.thread);
  assert.ok(pedido, 'a recusa sem substituta abre o pedido ao dono');
  conferirRecusa(montado, saida, bloco('claims.retirada-sem-substituta', montado.aRetirar[0].id,
    'retirada tipada sem claim substituta verde',
    'o dono decide pelo pedido tipado; ou registre e verifique uma claim substituta antes de repetir a retirada', pedido));
  const eventos = cenario.eventos(montado.thread);
  const bloqueios = eventos.filter((e) => e.tipo === 'gate_blocked' && e.gate === 'claims.retirar'
    && e.motivo === 'claims.retirada-sem-substituta');
  assert.equal(bloqueios.length, 1, 'a recusa sem substituta continua gravando o gate_blocked');
  assert.equal(eventos.filter((e) => e.tipo === 'hitl_requested').length, 1);
});

test('RM-079 recusa C1: substituta inativa pede outra substituta, sem mandar repetir o verify', () => {
  const { montado, saida } = recusar('inativa');
  conferirRecusa(montado, saida, bloco('claims.substituta.inativa', montado.aRetirar[0].id,
    `claim substituta "${montado.substituta!.id}" nao esta ativa`,
    'informe em --substituida-por outra claim ativa e verde no ultimo verify_run e repita a retirada'));
});

test('RM-079 recusa C1: substituta sem verify no HEAD manda rodar o verify e repetir a retirada', () => {
  const { montado, saida } = recusar('verify-head');
  conferirRecusa(montado, saida, bloco('claims.substituta.verify-head', montado.aRetirar[0].id,
    `o ultimo verify_run pertence a commit ausente, nao ao HEAD ${cenario.head}`, correcaoDoVerify(montado.thread)));
});

test('RM-079 recusa C1: substituta reprovada no ultimo verify_run sai como recusa', () => {
  const { montado, saida } = recusar('nao-verificada');
  conferirRecusa(montado, saida, bloco('claims.substituta.nao-verificada', montado.aRetirar[0].id,
    `claim substituta "${montado.substituta!.id}" nao passou no ultimo verify_run`, correcaoDoVerify(montado.thread)));
});

test('RM-079 recusa C1: substituta alterada depois do verify_run sai como recusa', () => {
  const { montado, saida } = recusar('alterada');
  conferirRecusa(montado, saida, bloco('claims.substituta.alterada-depois-do-verify', montado.aRetirar[0].id,
    `claim substituta "${montado.substituta!.id}" mudou o comando verificar depois do ultimo verify_run`,
    correcaoDoVerify(montado.thread)));
});
