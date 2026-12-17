/** RM-126: a identidade do fallback textual nao varia com a duracao do runner. */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { analisarFalhasEmFluxo, falhasDeTeste, testesQueCairam } from '../src/redacao-saida';
import { novaThread } from '../src/thread';
import { gravarBaseline, resultadoDoProcesso, verificar } from '../src/verify';
import { projetoTemporario } from './apoio';

const porFluxo = (saida: string) => analisarFalhasEmFluxo((visitar) => saida.split('\n').forEach(visitar));

function saidaVitest(total: number, duracao: (indice: number) => number): string {
  return [
    ` ❯ core/test/calculo.test.ts (${total} tests | ${total} failed) 40ms`,
    ...Array.from({ length: total }, (_, indice) => `   × caso ${indice} ${duracao(indice)}ms`),
    '',
    ...Array.from({ length: total }, (_, indice) =>
      ` FAIL  core/test/calculo.test.ts > calculo > caso ${indice}`),
  ].join('\n');
}

function resultado(saida: string) {
  return resultadoDoProcesso('test', 'fixture vitest', {
    ok: false, code: 1, stdout: saida, stderr: '',
  }, true, 1, 1_000);
}

test('fallback consolida glifo e FAIL com o nome completo nas rotas de string e fluxo', () => {
  const saida = [
    ' ❯ core/test/calculo.test.ts (2 tests | 2 failed) 20ms',
    '   × soma 12ms',
    '   × waits 5s 12ms',
    '',
    ' FAIL  core/test/calculo.test.ts > calculo > soma',
    ' FAIL  core/test/calculo.test.ts > calculo > waits 5s',
  ].join('\n');
  const esperados = [
    'core/test/calculo.test.ts > calculo > soma',
    'core/test/calculo.test.ts > calculo > waits 5s',
  ];

  assert.deepEqual(testesQueCairam(saida), esperados);
  assert.deepEqual(falhasDeTeste(saida), esperados.map((nome) => ({ nome, relogio: false })));
  assert.deepEqual(porFluxo(saida), {
    testesQueCairam: esperados,
    falhasDeTeste: esperados.map((nome) => ({ nome, relogio: false })),
  });
});

test('glifo isolado perde apenas a duracao final e continua sendo evidencia', () => {
  const saida = ' × waits 5s 12ms';
  assert.deepEqual(testesQueCairam(saida), ['waits 5s']);
  assert.deepEqual(falhasDeTeste(saida), [{ nome: 'waits 5s', relogio: false }]);
  assert.deepEqual(porFluxo(saida), {
    testesQueCairam: ['waits 5s'],
    falhasDeTeste: [{ nome: 'waits 5s', relogio: false }],
  });
});

test('fallback de Jest conserva FAIL de arquivo e normaliza a duracao do glifo', () => {
  const saida = [
    ' FAIL  core/test/calculo.test.ts (5.12 s)',
    '  calculo',
    '    ✕ subtrai (12 ms)',
    '',
    '  ● calculo › subtrai',
  ].join('\n');
  const esperados = ['core/test/calculo.test.ts (5.12 s)', 'subtrai'];
  assert.deepEqual(testesQueCairam(saida), esperados);
  assert.deepEqual(falhasDeTeste(saida), esperados.map((nome) => ({ nome, relogio: false })));
  assert.deepEqual(porFluxo(saida).testesQueCairam, esperados);
});

test('teto nao impede FAIL de consolidar reservas e uma falha corrigida nao renomeia as demais', () => {
  const p = projetoTemporario('rm126-teto');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'nomes estaveis', modo: 'auto' });
    p.carregado.manifesto.verify = { test: 'fixture vitest' };
    gravarBaseline(p.carregado, thread.id, () => resultado(saidaVitest(11, (indice) => indice + 12)));

    const atual = saidaVitest(10, (indice) => indice + 9);
    const nomes = Array.from({ length: 10 }, (_, indice) =>
      `core/test/calculo.test.ts > calculo > caso ${indice}`);
    assert.deepEqual(testesQueCairam(atual), nomes);
    assert.deepEqual(porFluxo(atual).testesQueCairam, nomes);

    const veredito = verificar(p.carregado, thread.id, { executor: () => resultado(atual) });
    assert.deepEqual(veredito.regressoes, []);
    assert.deepEqual(veredito.comparacoes[0], {
      comando: 'test', granularidade: 'teste', regressoes: [], preExistentes: nomes, corrigidos: [],
    });
  } finally { p.limpar(); }
});
