/**
 * RM-079, acréscimo de 29/11/2026 (C2 da ork-rm079retiaut): com `--json`, as cinco recusas tipadas saem como um único
 * objeto JSON em pt-BR no stdout, com o stderr vazio e o código 1. O objeto tem as nove chaves na ordem do PLAN e leva a
 * impressão dos comandos `verificar`, nunca os comandos, o motivo digitado ou o autor. Um erro de entrada com `--json`
 * segue como antes: `erro:` no stderr.
 */

import { strict as assert } from 'node:assert';
import { after, test } from 'node:test';
import { impressaoDosComandos } from '../src/verify';
import { SaidaDaCli } from './cli-in-processo';
import {
  CasoDaRecusa, CasoMontado, cenarioDaRetirada, CREDENCIAL_GENERICA, LANG_PT, MARCADOR_DO_MOTIVO, MARCADOR_DO_VERIFICAR,
  MOTIVO_DA_RECUSA, MOTIVO_DO_CASO, retirar,
} from './rm079-recusa-apoio';

const cenario = cenarioDaRetirada('rm079-recusa-json');
after(() => cenario.limpar());

const CHAVES = ['ok', 'motivo', 'thread', 'claim', 'verificarSha256', 'substituidaPor', 'pedidoId', 'detalhe', 'correcao'];

function argsDaRecusa(montado: CasoMontado): string[] {
  const [claim] = montado.aRetirar;
  return montado.substituta
    ? [montado.thread, claim.id, '--motivo-tipo', 'substituicao', '--substituida-por', montado.substituta.id,
      '--motivo', MOTIVO_DA_RECUSA, '--json']
    : [montado.thread, claim.id, '--motivo-tipo', 'erro', '--motivo', MOTIVO_DA_RECUSA, '--json'];
}

/** O detalhe e a correcao em pt-BR de cada caso, como o objeto os leva em qualquer lingua. */
function textosDoCaso(caso: CasoDaRecusa, montado: CasoMontado): { detalhe: string; correcao: string } {
  const repetir = `rode node core/dist/index.js verify ${montado.thread} e repita a retirada`;
  const substituta = montado.substituta?.id;
  switch (caso) {
    case 'sem-substituta': return { detalhe: 'retirada tipada sem claim substituta verde',
      correcao: 'o dono decide pelo pedido tipado; ou registre e verifique uma claim substituta antes de repetir a retirada' };
    case 'inativa': return { detalhe: `claim substituta "${substituta}" nao esta ativa`,
      correcao: 'informe em --substituida-por outra claim ativa e verde no ultimo verify_run e repita a retirada' };
    case 'verify-head': return { detalhe: `o ultimo verify_run pertence a commit ausente, nao ao HEAD ${cenario.head}`,
      correcao: repetir };
    case 'nao-verificada': return { detalhe: `claim substituta "${substituta}" nao passou no ultimo verify_run`,
      correcao: repetir };
    case 'alterada': return { detalhe: `claim substituta "${substituta}" mudou o comando verificar depois do ultimo verify_run`,
      correcao: repetir };
  }
}

function conferirJson(caso: CasoDaRecusa): void {
  const montado = cenario.caso(caso);
  const [claim] = montado.aRetirar;
  const saida: SaidaDaCli = retirar(cenario, LANG_PT, ...argsDaRecusa(montado));
  assert.equal(saida.stderr, '', 'a recusa com --json nao escreve no stderr');
  assert.equal(saida.status, 1);
  const pedidoId = caso === 'sem-substituta' ? cenario.pedidoDoLedger(montado.thread) ?? null : null;
  if (caso === 'sem-substituta') assert.ok(pedidoId, 'a recusa sem substituta abre o pedido ao dono');
  const esperado = {
    ok: false,
    motivo: MOTIVO_DO_CASO[caso],
    thread: montado.thread,
    claim: claim.id,
    verificarSha256: impressaoDosComandos(claim.verificar),
    substituidaPor: montado.substituta?.id ?? null,
    pedidoId,
    ...textosDoCaso(caso, montado),
  };
  const objeto = JSON.parse(saida.stdout) as Record<string, unknown>;
  assert.deepEqual(Object.keys(objeto), CHAVES);
  assert.deepEqual(objeto, esperado);
  assert.equal(saida.stdout, `${JSON.stringify(esperado, null, 2)}\n`, 'um unico objeto, com as chaves nessa ordem');
  for (const dado of [...claim.verificar, MARCADOR_DO_VERIFICAR, CREDENCIAL_GENERICA, MARCADOR_DO_MOTIVO, 'segredo@',
    '[redigido]', '[credencial redigida]', claim.alegacao, 'dono:terminal-local']) {
    assert.equal(saida.stdout.includes(dado), false, `o JSON da recusa trouxe "${dado}"`);
  }
  assert.notEqual(cenario.estado(montado.thread, claim.id), 'retirada', 'a claim continua ativa');
}

test('RM-079 recusa C2: sem substituta, o JSON traz o pedido aberto ao dono', () => {
  conferirJson('sem-substituta');
});

test('RM-079 recusa C2: substituta inativa sai como objeto JSON', () => {
  conferirJson('inativa');
});

test('RM-079 recusa C2: substituta sem verify no HEAD sai como objeto JSON', () => {
  conferirJson('verify-head');
});

test('RM-079 recusa C2: substituta reprovada no ultimo verify_run sai como objeto JSON', () => {
  conferirJson('nao-verificada');
});

test('RM-079 recusa C2: substituta alterada depois do verify_run sai como objeto JSON', () => {
  conferirJson('alterada');
});

test('RM-079 recusa C2: erro de entrada com --json segue no stderr como erro, fora do JSON', () => {
  const montado = cenario.caso('verify-head');
  const [claim] = montado.aRetirar;
  const saida = retirar(cenario, LANG_PT, montado.thread, claim.id, '--motivo-tipo', 'substituicao',
    '--substituida-por', claim.id, '--motivo', MOTIVO_DA_RECUSA, '--json');
  assert.equal(saida.stdout, '');
  assert.equal(saida.stderr, 'erro: a claim substituta precisa ser diferente da retirada\n');
  assert.equal(saida.status, 1);
});
