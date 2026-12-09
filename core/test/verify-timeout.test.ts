/**
 * I-37 (P1 e P3): o verify distingue "nao rodou ate o fim" de "rodou e falhou", resolve o prazo
 * do manifesto e grava no ledger o teste que caiu, com a saida redigida.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { adicionarClaim, lerClaims } from '../src/claims';
import { carregarManifesto } from '../src/manifest';
import { lerLedger } from '../src/ledger';
import { redigirSaida, testesQueCairam } from '../src/redacao-saida';
import { POLITICA_DE_RETRY } from '../src/retry';
import { DESCRICAO_DO_MOTIVO } from '../src/gates';
import { dirThread, novaThread } from '../src/thread';
import { ambienteDoVerify, causaDoEncerramento, comandoNoLedger, executar, prazoDoComando, resultadoVerifyRedigido,
  TIMEOUT_VERIFY_MS, verificar } from '../src/verify';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ajustarManifesto, projetoTemporario } from './apoio';

test('executor usa o grupo do timeout quando o auxiliar está disponível', () => {
  let programa = '', argumentos: string[] = [];
  const resultado = executar('grupo', 'true', process.cwd(), 1_000, undefined, undefined,
    { caminho: '/bin/bash', versao: '5.2.0' }, {
      existe: () => true,
      executar: (binario, args) => {
        programa = binario; argumentos = args;
        return { ok: true, code: 0, stdout: '', stderr: '' };
      },
    });
  assert.equal(resultado.ok, true);
  assert.equal(programa, '/usr/bin/timeout');
  assert.deepEqual(argumentos.slice(0, 3), ['--kill-after=15', '1', '/bin/bash']);
});

test('a causa separa estouro de prazo, falha, comando ausente e morte por sinal', () => {
  const estouro = executar('lento', 'sleep 5', process.cwd(), 1000);
  assert.equal(estouro.ok, false);
  assert.equal(estouro.causa, 'timeout');
  assert.equal(estouro.code, -1, 'o contrato antigo do estouro continua valendo');
  assert.equal(estouro.prazoMs, 1000);
  assert.ok((estouro.duracaoMs ?? 0) >= 900 && (estouro.duracaoMs ?? 0) < 5000, `duracao ${estouro.duracaoMs}`);

  const falha = executar('falha', 'echo "not ok 1 - soma negativa"; exit 3', process.cwd(), 10_000);
  assert.equal(falha.causa, 'exit');
  assert.equal(falha.code, 3);
  assert.deepEqual(falha.testeQueCaiu, ['soma negativa']);
  assert.match(falha.trecho ?? '', /soma negativa/);

  assert.equal(executar('ausente', 'comando-que-nao-existe-ork-37', process.cwd(), 10_000).causa, 'nao-encontrado');

  const passou = executar('passou', 'true', process.cwd(), 10_000);
  assert.equal(passou.causa, 'exit');
  assert.equal(passou.trecho, undefined, 'sucesso nao leva trecho: a evidencia e o codigo 0');
});

test('o executor aceita mais de 1 MiB e preserva o fim da saida na falha', () => {
  const comando = (code: number, fim: string) =>
    `(yes x | head -c $((1024 * 1024 + 32)); printf '\\n${fim}\\n'; exit ${code})`;

  const passou = executar('saida-longa-ok', comando(0, 'FIM_OK'), process.cwd(), 10_000);
  assert.equal(passou.ok, true, passou.resumo);

  const falhou = executar('saida-longa-falha', comando(1, 'FIM_FALHA'), process.cwd(), 10_000);
  assert.equal(falhou.ok, false);
  assert.equal(falhou.code, 1);
  assert.match(falhou.trecho ?? '', /FIM_FALHA/, 'o trecho guarda o fim da saida longa');
});

test('a classificacao da causa, caso a caso, com e sem o timeout(1) na frente', () => {
  const base = { signal: null, comGrupo: true, duracaoMs: 60_000, tetoMs: 60_000 };
  assert.equal(causaDoEncerramento({ ...base, code: 124 }), 'timeout');
  assert.equal(causaDoEncerramento({ ...base, code: 137 }), 'timeout');
  assert.equal(causaDoEncerramento({ ...base, code: 137, duracaoMs: 10 }), 'sinal', 'SIGKILL cedo nao e estouro');
  assert.equal(causaDoEncerramento({ ...base, code: 124, duracaoMs: 10 }), 'exit', 'saida 124 cedo e do proprio comando');
  assert.equal(causaDoEncerramento({ ...base, code: 143, duracaoMs: 10 }), 'sinal');
  assert.equal(causaDoEncerramento({ ...base, code: 127 }), 'nao-encontrado');
  assert.equal(causaDoEncerramento({ ...base, comGrupo: false, code: -1, error: 'ETIMEDOUT' }), 'timeout');
  assert.equal(causaDoEncerramento({ ...base, comGrupo: false, code: -1, error: 'ENOENT' }), 'nao-encontrado');
  assert.equal(causaDoEncerramento({ ...base, comGrupo: false, code: -1, signal: 'SIGTERM' }), 'sinal');
  assert.equal(causaDoEncerramento({ ...base, code: 1, duracaoMs: 10 }), 'exit');
});

test('RM080-F2-COMPAT 1: comando ausente pelo shell mantém nao-encontrado', () => {
  const resultado = executar('ausente-shell', 'comando-inexistente-rm080-f2', process.cwd(), 10_000);
  assert.equal(resultado.code, 127);
  assert.equal(resultado.causa, 'nao-encontrado');
  assert.equal(resultado.executado, true);
});

test('RM080-F2-COMPAT 2: codigo 127 direto mantém nao-encontrado', () => {
  const resultado = executar('codigo-127', 'fixture', process.cwd(), 10_000, undefined, undefined,
    { caminho: '/bin/bash', versao: '5.3.0' }, {
      existe: () => false,
      executar: () => ({ ok: false, code: 127, stdout: '', stderr: '' }),
    });
  assert.equal(resultado.causa, 'nao-encontrado');
  assert.equal(resultado.executado, true);
});

test('RM080-F2-COMPAT 3: ENOENT sem lançamento mantém nao-encontrado', () => {
  const resultado = executar('enoent', 'fixture', process.cwd(), 10_000, undefined, undefined,
    { caminho: '/bin/bash', versao: '5.3.0' }, {
      existe: () => false,
      executar: () => ({ ok: false, code: -1, stdout: '', stderr: '', error: 'ENOENT' }),
    });
  assert.equal(resultado.causa, 'nao-encontrado');
  assert.equal(resultado.executado, false);
});

test('o comando de verificacao nunca herda a autoridade HITL, e o resto do ambiente chega', () => {
  const antes = { ...process.env };
  process.env.ORK_HITL_INGRESS_KEY = 'chave-SIMULADA-de-teste';
  process.env.ORK_HITL_TELEGRAM_USERS = '42';
  process.env.ORK_HITL_INGRESS_KEY_OPENCLAW = 'chave-SIMULADA-openclaw';
  process.env.BASH_ENV = '/nao/executar'; process.env.ENV = '/nao/executar';
  try {
    assert.equal(Object.keys(ambienteDoVerify()).some((k) => k.startsWith('ORK_HITL_')), false);
    assert.equal(ambienteDoVerify().BASH_ENV, undefined); assert.equal(ambienteDoVerify().ENV, undefined);
    const r = executar('ambiente', 'test -z "$ORK_HITL_INGRESS_KEY$ORK_HITL_TELEGRAM_USERS$ORK_HITL_INGRESS_KEY_OPENCLAW" && test -n "$PATH" && test -n "$HOME"',
      process.cwd(), 10_000);
    assert.equal(r.ok, true, r.resumo);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in antes)) delete process.env[k];
  }
});

test('o trecho vai redigido: credencial de URL some, e segredo descarta o trecho inteiro', () => {
  assert.match(redigirSaida('erro ao conectar em postgres://app:s3nh4@db:5432/x'), /\[credencial redigida\]@db:5432/);
  assert.match(redigirSaida('token sk-' + 'ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA vazou'), /^\[trecho omitido: padrao chave da Anthropic casou\]$/);
  assert.equal(redigirSaida('x'.repeat(5000)).length, 1024, 'o trecho guarda o fim da saida, ate 1024');
  assert.deepEqual(testesQueCairam('ok 1 - a\nnot ok 2 - b # TODO\nFAIL src/c.test.ts\nnot ok 2 - b'), ['b', 'src/c.test.ts']);
});

test('RM079 comando: recibo e saída serializável redigem comando, lane e preparo sem mutar a execução', () => {
  const generica = 'sk-' + 'ant-' + 'A'.repeat(24);
  const url = 'postgres://' + 'usuario:' + 'segredo' + '@host/banco';
  const comando = `node -e ${generica} ${url}`;
  const executado = `${comando} --executado`;
  const entrada = {
    nome: 'C1.1', comando, comandoExecutado: executado, ok: false, code: 1, causa: 'exit' as const,
    resumo: '', executado: true, preparo: { reaproveitado: true, passos: [comando] },
    lanes: [{ lane: 'integracao', comando, comandoExecutado: executado, ok: false, code: 1,
      duracaoMs: 1, causa: 'exit' as const }],
  };
  const recibo = comandoNoLedger(entrada);
  const texto = JSON.stringify(recibo);
  assert.doesNotMatch(texto, new RegExp(generica));
  assert.doesNotMatch(texto, /segredo@/);
  assert.match(texto, /\[redigido\]/);
  assert.match(texto, /\[credencial redigida\]@host\/banco/);
  assert.equal(entrada.comando, comando);
  assert.equal(entrada.preparo.passos[0], comando);
  assert.equal(entrada.lanes[0].comando, comando);
});

test('o motivo verify.timeout existe nos dois mapas, e o retry reexecuta em vez de abrir GO-FIX', () => {
  assert.match(DESCRICAO_DO_MOTIVO['verify.timeout'], /estourou o prazo/);
  assert.equal(POLITICA_DE_RETRY['verify.timeout'].acao, 'reexecutar');
  assert.equal(POLITICA_DE_RETRY['verify.timeout'].automatica, true);
});

test('o prazo sai do manifesto: por comando vence o default, que vence a constante', () => {
  const p = projetoTemporario('verify-prazo');
  try {
    assert.equal(prazoDoComando(p.carregado.manifesto, 'test'), TIMEOUT_VERIFY_MS);
    ajustarManifesto(p, '  # test: nao detectado', '  timeout_ms: 120000\n  timeout_ms_por_comando:\n    test: 300000');
    assert.equal(prazoDoComando(p.carregado.manifesto, 'test'), 300_000);
    assert.equal(prazoDoComando(p.carregado.manifesto, 'build'), 120_000);
    assert.equal(prazoDoComando(p.carregado.manifesto, 'C1.1'), 120_000, 'claim usa o default do projeto');

    const yaml = path.join(p.dir, 'orkastery.yaml');
    fs.writeFileSync(yaml, fs.readFileSync(yaml, 'utf8').replace('  timeout_ms: 120000', '  timeout_ms: 10'), 'utf8');
    const invalido = carregarManifesto(p.dir);
    assert.ok(invalido?.erros.some((e) => e.includes('verify.timeout_ms precisa ser um inteiro')), invalido?.erros.join(' | '));
  } finally {
    p.limpar();
  }
});

test('verify: estouro vira verify.timeout, fica fora das falhas e nao reprova a alegacao', () => {
  const p = projetoTemporario('verify-estouro');
  try {
    ajustarManifesto(p, '  # test: nao detectado', '  test: "sleep 3"\n  timeout_ms: 1000');
    const t = novaThread(p.carregado, { nome: 'estouro', modo: 'auto' }).thread;
    const lenta = adicionarClaim(p.dir, t.id, { arquivo: 'README.md', alegacao: 'demora', verificar: ['sleep 3'] });
    const generica = 'sk-' + 'ant-' + 'B'.repeat(24);
    const url = 'postgres://' + 'u:' + 'segredo' + '@h/db';
    const quebrada = adicionarClaim(p.dir, t.id, { arquivo: 'README.md', alegacao: 'quebra',
      verificar: [`test -n "${generica}"; echo "not ok 1 - caso ruim"; echo "${url}"; exit 1`] });

    const r = verificar(p.carregado, t.id);
    assert.equal(r.ok, false);
    assert.deepEqual(r.estouros.map((c) => c.nome), ['test']);
    assert.deepEqual(r.falhasSemBaseline, [], 'estouro nao e falha sem baseline');
    assert.ok(r.motivos.includes('verify.timeout') && r.motivos.includes('claims.failed'), r.motivos.join(','));
    assert.equal(r.claims.find((c) => c.claim.id === lenta.id)?.motivo, 'verify.timeout');

    const estados = new Map(lerClaims(p.dir, t.id).map((c) => [c.id, c.estado]));
    assert.equal(estados.get(quebrada.id), 'reprovado');
    assert.notEqual(estados.get(lenta.id), 'reprovado', 'estouro nao desmente a alegacao');

    const evento = lerLedger(dirThread(p.dir, t.id)).filter((e) => e.tipo === 'verify_run').at(-1) as Record<string, unknown>;
    const comandos = evento.comandos as Record<string, unknown>[];
    assert.equal(comandos[0].causa, 'timeout');
    assert.equal(comandos[0].prazoMs, 1000);
    assert.deepEqual(evento.estouros, ['test']);
    const claimQuebrada = (evento.claims as Record<string, unknown>[]).find((c) => c.id === quebrada.id) as Record<string, Record<string, unknown>>;
    assert.deepEqual(claimQuebrada.execucao.testeQueCaiu, ['caso ruim']);
    assert.match(String(claimQuebrada.execucao.trecho), /\[credencial redigida\]@h\/db/);
    assert.doesNotMatch(JSON.stringify(evento), /segredo@/);
    assert.doesNotMatch(JSON.stringify(evento), new RegExp(generica));
    const saida = resultadoVerifyRedigido(r);
    assert.doesNotMatch(JSON.stringify(saida), /segredo@/);
    assert.doesNotMatch(JSON.stringify(saida), new RegExp(generica));
    assert.match(JSON.stringify(r), /segredo@/);
    assert.match(JSON.stringify(r), new RegExp(generica));
  } finally {
    p.limpar();
  }
});
