/**
 * RM-079, acréscimo de 29/11/2026 (C4 da ork-rm079retiaut): com LANG=en_US.UTF-8, as recusas tipadas saem no stderr em
 * inglês, com o mesmo código tipado e o código 1, sem linha em português fora dos dados. O `--json` é igual byte a byte
 * em pt-BR e em inglês, porque o objeto nasce em pt-BR: as duas chamadas rodam na mesma thread, em sequência, para o
 * pedido aberto se reaproveitar e o detalhe trazer o mesmo HEAD.
 */

import { strict as assert } from 'node:assert';
import { after, test } from 'node:test';
import { linhasEmPortugues } from './locale-apoio';
import { CasoDaRecusa, CasoMontado, cenarioDaRetirada, LANG_EN, LANG_PT, MOTIVO_DA_RECUSA, retirar } from './rm079-recusa-apoio';

const cenario = cenarioDaRetirada('rm079-recusa-en');
after(() => cenario.limpar());

function argsDaRecusa(montado: CasoMontado): string[] {
  const [claim] = montado.aRetirar;
  return montado.substituta
    ? [montado.thread, claim.id, '--motivo-tipo', 'substituicao', '--substituida-por', montado.substituta.id,
      '--motivo', MOTIVO_DA_RECUSA]
    : [montado.thread, claim.id, '--motivo-tipo', 'erro', '--motivo', MOTIVO_DA_RECUSA];
}

/** O bloco inglês literal, com a quebra de linha que o `console.error` acrescenta. */
function blocoEn(motivo: string, claim: string, detalhe: string, correcao: string, pedido?: string): string {
  return [
    `Withdrawal refused: ${motivo}`,
    `  claim       ${claim} remains active`,
    `  detail      ${detalhe}`,
    ...(pedido ? [`  request     ${pedido}`] : []),
    `  fix         ${correcao}`,
    '',
  ].join('\n');
}

function recusarEmIngles(caso: CasoDaRecusa, esperado: (montado: CasoMontado, pedido?: string) => string): CasoMontado {
  const montado = cenario.caso(caso);
  const saida = retirar(cenario, LANG_EN, ...argsDaRecusa(montado));
  const pedido = cenario.pedidoDoLedger(montado.thread);
  assert.equal(saida.stdout, '', 'a recusa nao escreve no stdout');
  assert.equal(saida.status, 1);
  assert.equal(saida.stderr, esperado(montado, pedido));
  const dados = [montado.thread, cenario.head, ...montado.aRetirar.map((c) => c.id), ...(pedido ? [pedido] : []),
    ...(montado.substituta ? [montado.substituta.id] : [])];
  assert.deepEqual(linhasEmPortugues(saida.stderr, dados), [], saida.stderr);
  return montado;
}

/** O `--json` da mesma recusa, em pt-BR e depois em inglês, na mesma thread: igual byte a byte. */
function jsonIgualNasDuasLinguas(montado: CasoMontado): Record<string, unknown> {
  const args = [...argsDaRecusa(montado), '--json'];
  const pt = retirar(cenario, LANG_PT, ...args);
  const en = retirar(cenario, LANG_EN, ...args);
  for (const saida of [pt, en]) {
    assert.equal(saida.stderr, '');
    assert.equal(saida.status, 1);
  }
  assert.equal(en.stdout, pt.stdout, 'o --json da recusa e igual byte a byte nas duas linguas');
  return JSON.parse(en.stdout) as Record<string, unknown>;
}

test('RM-079 recusa C4: sem substituta, o bloco sai em ingles e o --json e igual nas duas linguas', () => {
  const montado = recusarEmIngles('sem-substituta', (m, pedido) => blocoEn('claims.retirada-sem-substituta', m.aRetirar[0].id,
    'typed withdrawal without a green replacement claim',
    'the owner decides through the typed request; or record and verify a replacement claim before retrying the withdrawal',
    pedido));
  const objeto = jsonIgualNasDuasLinguas(montado);
  assert.equal(objeto.motivo, 'claims.retirada-sem-substituta');
  assert.equal(objeto.pedidoId, cenario.pedidoDoLedger(montado.thread));
  assert.equal(objeto.detalhe, 'retirada tipada sem claim substituta verde');
});

test('RM-079 recusa C4: substituta sem verify no HEAD sai em ingles e o --json e igual nas duas linguas', () => {
  const montado = recusarEmIngles('verify-head', (m) => blocoEn('claims.substituta.verify-head', m.aRetirar[0].id,
    `the last verify_run belongs to a missing commit, not to HEAD ${cenario.head}`,
    `run \`node core/dist/index.js verify ${m.thread}\` and retry the withdrawal`));
  const objeto = jsonIgualNasDuasLinguas(montado);
  assert.equal(objeto.motivo, 'claims.substituta.verify-head');
  assert.equal(objeto.detalhe, `o ultimo verify_run pertence a commit ausente, nao ao HEAD ${cenario.head}`);
});

test('RM-079 recusa C4: substituta inativa, reprovada e alterada tambem saem em ingles', () => {
  recusarEmIngles('inativa', (m) => blocoEn('claims.substituta.inativa', m.aRetirar[0].id,
    `replacement claim "${m.substituta!.id}" is not active`,
    'pass in `--substituida-por` another active claim that is green in the last verify_run and retry the withdrawal'));
  recusarEmIngles('nao-verificada', (m) => blocoEn('claims.substituta.nao-verificada', m.aRetirar[0].id,
    `replacement claim "${m.substituta!.id}" did not pass the last verify_run`,
    `run \`node core/dist/index.js verify ${m.thread}\` and retry the withdrawal`));
  recusarEmIngles('alterada', (m) => blocoEn('claims.substituta.alterada-depois-do-verify', m.aRetirar[0].id,
    `replacement claim "${m.substituta!.id}" changed its verify command after the last verify_run`,
    `run \`node core/dist/index.js verify ${m.thread}\` and retry the withdrawal`));
});
