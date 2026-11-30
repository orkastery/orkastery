/**
 * RM-079, acréscimo de 29/11/2026 (C3 da ork-rm079retiaut): a retirada aceita, tipada com substituta verde ou livre, sai
 * com as linhas de antes, com e sem `--json`. Este teste nasceu passando na base, antes de qualquer mudança de código: é
 * o retrato da saída aceita que a recusa nova não pode mudar.
 */

import { strict as assert } from 'node:assert';
import { after, test } from 'node:test';
import { Claim } from '../src/types';
import { cenarioDaRetirada, LANG_PT, MOTIVO_DA_ACEITA, retirar } from './rm079-recusa-apoio';

const cenario = cenarioDaRetirada('rm079-recusa-sucesso');
after(() => cenario.limpar());
const aceita = cenario.caso('aceita');
const [tipada1, tipada2, livre1, livre2] = aceita.aRetirar;
const substituta = aceita.substituta!;

/** As linhas literais da base, com o autor do terminal. */
function linhasDaBase(claim: Claim, tipada: boolean): string {
  return [
    `Claim ${claim.id} retirada da thread ${aceita.thread}.`,
    tipada ? '  retirada    tipada' : '  retirada    nao tipada (compatibilidade)',
    '  autor       dono:terminal-local',
    ...(tipada ? [`  substituta  ${substituta.id}`] : []),
    `  alegacao   ${claim.alegacao}`,
    `  motivo     ${MOTIVO_DA_ACEITA}`,
    '  o historico da alegacao continua no claims.jsonl e no ledger.',
    '',
  ].join('\n');
}

function conferirAceita(claim: Claim, tipada: boolean, ...extra: string[]): void {
  const args = tipada
    ? [aceita.thread, claim.id, '--motivo-tipo', 'substituicao', '--substituida-por', substituta.id, '--motivo', MOTIVO_DA_ACEITA, ...extra]
    : [aceita.thread, claim.id, '--motivo', MOTIVO_DA_ACEITA, ...extra];
  const saida = retirar(cenario, LANG_PT, ...args);
  assert.equal(saida.stderr, '');
  assert.equal(saida.stdout, linhasDaBase(claim, tipada));
  assert.equal(saida.status, 0);
  assert.equal(cenario.estado(aceita.thread, claim.id), 'retirada');
}

test('RM-079 recusa C3: a retirada tipada com substituta verde sai com as linhas de antes', () => {
  conferirAceita(tipada1, true);
});

test('RM-079 recusa C3: a retirada tipada com substituta verde e --json sai com as mesmas linhas', () => {
  conferirAceita(tipada2, true, '--json');
});

test('RM-079 recusa C3: a retirada livre sai com as linhas de antes', () => {
  conferirAceita(livre1, false);
});

test('RM-079 recusa C3: a retirada livre com --json sai com as mesmas linhas', () => {
  conferirAceita(livre2, false, '--json');
});
