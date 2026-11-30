import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { test } from 'node:test';
import { analisarComando, regraFatalDeClaim } from '../src/claim-lint';
import { adicionarClaim, anexarComando, ErroDaRetirada, lerClaims, montarClaim, retirarClaim, retirarClaimTipada } from '../src/claims';
import { redigirSegredos } from '../src/hitl';
import { lintDoBundle } from '../src/ci';
import { abrirPedidoGate } from '../src/hitl-gates';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { dirThread, novaThread } from '../src/thread';
import { retirarClaimMcp } from '../src/mcp-artifacts';
import { projetoTemporario } from './apoio';
import { commitReal, impressaoDosComandos } from '../src/verify';

const CLI = path.resolve(__dirname, '../src/index.js');

const regras = (comando: string) => analisarComando(comando).map((a) => a.regra);

test('RM079 lint: contexto artificial recebe aviso sem recusar a claim', () => {
  const comandos = [
    `node -e "require('typescript').createSourceFile('x.ts', 'const x=1', 99)"`,
    `node -e "require('vm').runInNewContext('1 + 1')"`,
    `node -e "const f = new Function('return 1'); f()"`,
  ];
  for (const comando of comandos) {
    assert.ok(regras(comando).includes('contexto-artificial'), comando);
  }
  assert.equal(regraFatalDeClaim('contexto-artificial'), false);

  const p = projetoTemporario('rm079-lint-contexto');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'lint contexto', modo: 'auto' });
    const claim = adicionarClaim(p.dir, thread.id, {
      arquivo: 'README.md', alegacao: 'a API publica preserva o resultado esperado',
      verificar: [comandos[0]], semProvaLocal: true,
    });
    assert.deepEqual(claim.lint?.map((a) => a.regra), ['contexto-artificial']);
    assert.equal(lerClaims(p.dir, thread.id).at(-1)?.id, claim.id);
    assert.deepEqual(lintDoBundle([claim]).recusas, []);
  } finally { p.limpar(); }
});

test('RM079 lint: artefato de fechamento recebe aviso sem recusar a claim', () => {
  const comandos = [
    'grep -q verificado .ork-ci/ork-exemplo.json',
    'grep -q PASSOU docs/check.md',
    'node -e "require(\'fs\').readFileSync(\'POSTMORTEM.json\')"',
  ];
  for (const comando of comandos) {
    assert.ok(regras(comando).includes('artefato-de-fechamento'), comando);
  }
  assert.equal(regraFatalDeClaim('artefato-de-fechamento'), false);
  const claim = montarClaim({ id: 'C1', dono: 'ork-x', fase: 'GO', arquivo: 'README.md',
    alegacao: 'a fonte versionada gera o recibo esperado', verificar: [comandos[0]] });
  const lint = lintDoBundle([claim]);
  assert.deepEqual(lint.recusas, []);
  assert.ok(lint.avisos.some((linha) => linha.includes('artefato gerado pelo fechamento')));
});

test('RM079 lint: comandos no contexto real permanecem sem os avisos novos', () => {
  for (const comando of [
    'node --test core/dist-test/test/rm079-claims.test.js',
    'grep -q contexto-artificial core/src/claim-lint.ts',
    'node core/dist/index.js claims list ork-exemplo',
  ]) {
    assert.equal(regras(comando).includes('contexto-artificial'), false, comando);
    assert.equal(regras(comando).includes('artefato-de-fechamento'), false, comando);
  }
});

test('RM079 impressão: ordem e forma da lista participam da identidade canônica', () => {
  const generica = 'sk-' + 'ant-' + 'C'.repeat(24);
  const url = 'postgres://' + 'usuario:' + 'segredo' + '@host/banco';
  const lista = [`node -e ${generica}`, `node -e ${url}`];
  assert.equal(impressaoDosComandos(lista), impressaoDosComandos([...lista]));
  assert.notEqual(impressaoDosComandos(lista), impressaoDosComandos([...lista].reverse()));
  assert.notEqual(impressaoDosComandos(lista), impressaoDosComandos([lista.join(' && ')]));
});

test('RM079 retirada: substituta ativa precisa ter passado no ultimo verify_run', () => {
  const p = projetoTemporario('rm079-retirada-substituta');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada substituta', modo: 'auto' });
    const antiga = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra anterior', semProvaLocal: true });
    const nova = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra corrigida',
      verificar: ['node --version'], semProvaLocal: true });
    const autor = { tipo: 'sessao' as const, id: 'dispatch-teste' };
    assert.throws(() => retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida', autor,
    }), /claims\.substituta\.verify-head.*rode node core\/dist\/index\.js verify/);

    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: antiga.id, verificarSha256: impressaoDosComandos(antiga.verificar), verificado: false },
        { id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: false }],
      motivos: ['claims.failed'], veredito: 'reprovado',
    });
    assert.throws(() => retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida', autor,
    }), /claims\.substituta\.nao-verificada/);

    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: 'outro-head', claims: [{ id: antiga.id, verificarSha256: impressaoDosComandos(antiga.verificar), verificado: false },
        { id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    assert.throws(() => retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida', autor,
    }), /claims\.substituta\.verify-head/);

    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: antiga.id, verificarSha256: impressaoDosComandos(antiga.verificar), verificado: false },
        { id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    anexarComando(p.dir, thread.id, nova.id, 'node -p process.version');
    assert.throws(() => retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida', autor,
    }), /claims\.substituta\.alterada-depois-do-verify/);

    const novaAlterada = lerClaims(p.dir, thread.id).find((c) => c.id === nova.id)!;
    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: antiga.id, verificarSha256: impressaoDosComandos(antiga.verificar), verificado: false },
        { id: nova.id, verificarSha256: impressaoDosComandos(novaAlterada.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    const resultado = retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida', autor,
    });
    assert.equal(resultado.estado, 'retirada');
    assert.equal(lerClaims(p.dir, thread.id).find((c) => c.id === antiga.id)?.estado, 'retirada');
    const evento = lerLedger(dirThread(p.dir, thread.id)).filter((e) => e.tipo === TIPOS_DE_EVENTO.claimRegistrada).at(-1)!;
    assert.equal(evento.tipada, true);
    assert.equal(evento.substituidaPor, nova.id);
    assert.deepEqual(evento.autor, autor);
  } finally { p.limpar(); }
});

test('RM079 retirada: substituta retirada depois do verify_run e recusada', () => {
  const p = projetoTemporario('rm079-retirada-substituta-inativa');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'substituta inativa', modo: 'auto' });
    const antiga = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra anterior', semProvaLocal: true });
    const nova = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra corrigida',
      verificar: ['node --version'], semProvaLocal: true });
    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    retirarClaim(p.dir, thread.id, nova.id, 'a substituta foi retirada');
    // Acréscimo de 29/11/2026: repetir o verify nao reativa a substituta retirada; a correcao pede outra substituta.
    assert.throws(() => retirarClaimTipada(p.dir, thread.id, antiga.id, {
      motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'regra corrigida',
      autor: { tipo: 'sessao', id: 'dispatch-teste' },
    }), (e: unknown) => {
      assert.ok(e instanceof ErroDaRetirada, String(e));
      assert.match(e.message, /claims\.substituta\.inativa.*informe em --substituida-por outra claim ativa e verde/);
      assert.equal(e.recusa.motivo, 'claims.substituta.inativa');
      assert.equal(e.recusa.pedidoId, null);
      return true;
    });
  } finally { p.limpar(); }
});

test('RM079 retirada: sem substituta preserva a claim e abre pedido tipado ao dono', () => {
  const p = projetoTemporario('rm079-retirada-dono');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada dono', modo: 'auto' });
    const claim = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra vigente', semProvaLocal: true });
    const resultado = retirarClaimTipada(p.dir, thread.id, claim.id, {
      motivoTipo: 'obsoleta', motivo: 'o contrato mudou sem regra substituta',
      autor: { tipo: 'sessao', id: 'dispatch-teste' },
    });
    assert.equal(resultado.estado, 'pendente-do-dono');
    assert.notEqual(lerClaims(p.dir, thread.id).find((c) => c.id === claim.id)?.estado, 'retirada');
    const pedido = abrirPedidoGate(p.dir, thread.id, 'claims.retirada-sem-substituta');
    if (!('alvo' in pedido)) assert.fail('a retirada precisa abrir um pedido de gate');
    assert.equal(pedido.alvo?.tipo, 'gate');
    assert.equal(pedido.motivo, 'claims.retirada-sem-substituta');
  } finally { p.limpar(); }
});

test('RM079 retirada: forma livre segue aceita e o ledger declara que nao e tipada', () => {
  const p = projetoTemporario('rm079-retirada-livre');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada livre', modo: 'auto' });
    const claim = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra antiga', semProvaLocal: true });
    retirarClaim(p.dir, thread.id, claim.id, 'compatibilidade', { tipo: 'dono', id: 'terminal-local' });
    const evento = lerLedger(dirThread(p.dir, thread.id)).filter((e) => e.tipo === TIPOS_DE_EVENTO.claimRegistrada).at(-1)!;
    assert.equal(evento.tipada, false);
    assert.deepEqual(evento.autor, { tipo: 'dono', id: 'terminal-local' });
  } finally { p.limpar(); }
});

test('RM079 retirada: motivo livre chega redigido ao estado e ao ledger', () => {
  const p = projetoTemporario('rm079-retirada-redacao');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada redacao', modo: 'auto' });
    const claim = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra antiga', semProvaLocal: true });
    retirarClaim(p.dir, thread.id, claim.id, 'fonte postgres://u:segredo@h/db', { tipo: 'sessao', id: 'teste' });
    const atual = lerClaims(p.dir, thread.id).find((c) => c.id === claim.id)!;
    const evento = lerLedger(dirThread(p.dir, thread.id)).filter((e) => e.tipo === TIPOS_DE_EVENTO.claimRegistrada).at(-1)!;
    assert.match(atual.motivoDaRetirada ?? '', /\[credencial redigida\]@h\/db/);
    assert.match(String(evento.motivoDaRetirada), /\[credencial redigida\]@h\/db/);
    assert.doesNotMatch(JSON.stringify({ atual, evento }), /segredo@/);
  } finally { p.limpar(); }
});

test('RM079 retirada CLI: motivo sai redigido nos fluxos livre e com substituta e fica fora da recusa sem substituta', () => {
  const p = projetoTemporario('rm079-retirada-cli-redacao');
  const generica = 'sk-' + 'ant-' + 'D'.repeat(24);
  const url = 'postgres://' + 'usuario:' + 'segredo' + '@host/banco';
  const motivo = `troca ${generica} por ${url}`;
  const rodar = (...args: string[]) => spawnSync(process.execPath, [CLI, 'claims', 'retirar', ...args],
    { cwd: p.dir, encoding: 'utf8', timeout: 30_000 });
  // Acréscimo de 29/11/2026: a recusa sem substituta sai no stderr, sem o motivo cru nem o redigido.
  const conferir = (saida: ReturnType<typeof rodar>, status: number, comMotivo = true) => {
    assert.equal(saida.error, undefined);
    assert.equal(saida.status, status, `${saida.stdout}\n${saida.stderr}`);
    const texto = `${saida.stdout}\n${saida.stderr}`;
    assert.doesNotMatch(texto, new RegExp(generica));
    assert.doesNotMatch(texto, /segredo@/);
    if (comMotivo) {
      assert.match(texto, /\[redigido\]/);
      assert.match(texto, /\[credencial redigida\]@host\/banco/);
      return;
    }
    assert.equal(saida.stdout, '');
    assert.equal(texto.includes(redigirSegredos(motivo)), false);
    assert.doesNotMatch(texto, /\[redigido\]|\[credencial redigida\]/);
  };
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada cli redacao', modo: 'auto' });
    const livre = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra livre', semProvaLocal: true });
    const pendente = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra pendente', semProvaLocal: true });
    const antiga = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra antiga', semProvaLocal: true });
    const nova = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra nova',
      verificar: ['node --version'], semProvaLocal: true });

    conferir(rodar(thread.id, livre.id, '--motivo', motivo), 0);
    conferir(rodar(thread.id, pendente.id, '--motivo-tipo', 'erro', '--motivo', motivo), 1, false);

    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    conferir(rodar(thread.id, antiga.id, '--motivo-tipo', 'substituicao', '--substituida-por', nova.id,
      '--motivo', motivo), 0);
  } finally { p.limpar(); }
});

test('RM079 retirada: transporte MCP aplica a guarda e devolve o pedido tipado', () => {
  const p = projetoTemporario('rm079-retirada-mcp');
  try {
    const { thread } = novaThread(p.carregado, { nome: 'retirada mcp', modo: 'auto' });
    const generica = 'sk-' + 'ant-' + 'E'.repeat(24);
    const url = 'postgres://' + 'usuario:' + 'segredo' + '@host/banco';
    const claim = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra em revisao',
      verificar: [`node -e ${generica}`, `node -e ${url}`], semProvaLocal: true });
    const resultado = retirarClaimMcp(p.dir, thread.id, {
      claimId: claim.id, motivoTipo: 'erro', motivo: 'a regra precisa de decisao do dono',
      autor: { tipo: 'sessao', id: 'dispatch-mcp' },
    });
    // Acréscimo de 29/11/2026: a recusa sem substituta volta como o objeto da recusa, com o pedido tipado.
    if (!('ok' in resultado)) assert.fail('a retirada sem substituta precisa voltar como recusa');
    assert.equal(resultado.ok, false);
    assert.equal(resultado.motivo, 'claims.retirada-sem-substituta');
    assert.match(String(resultado.pedidoId), /^[a-f0-9-]{36}$/);
    assert.equal(resultado.verificarSha256, impressaoDosComandos(claim.verificar));
    assert.equal('verificar' in resultado, false);
    assert.doesNotMatch(JSON.stringify(resultado), new RegExp(generica));
    assert.doesNotMatch(JSON.stringify(resultado), /segredo@/);
    assert.notEqual(lerClaims(p.dir, thread.id).find((c) => c.id === claim.id)?.estado, 'retirada');

    // A retirada aceita segue com a projecao da claim, sem a lista verificar.
    const nova = adicionarClaim(p.dir, thread.id, { arquivo: 'README.md', alegacao: 'regra nova',
      verificar: ['node --version'], semProvaLocal: true });
    registrar(dirThread(p.dir, thread.id), thread.id, TIPOS_DE_EVENTO.verificacao, {
      commit: commitReal(p.dir), claims: [{ id: nova.id, verificarSha256: impressaoDosComandos(nova.verificar), verificado: true }],
      motivos: [], veredito: 'verdade sustentada',
    });
    const aceita = retirarClaimMcp(p.dir, thread.id, {
      claimId: claim.id, motivoTipo: 'substituicao', substituidaPor: nova.id, motivo: 'a regra nova substitui a antiga',
      autor: { tipo: 'sessao', id: 'dispatch-mcp' },
    });
    if ('ok' in aceita) assert.fail('a retirada com substituta verde precisa ser aceita');
    assert.equal(aceita.estado, 'retirada');
    assert.equal('verificar' in aceita.claim, false);
    assert.equal(aceita.claim.verificarSha256, impressaoDosComandos(claim.verificar));
    assert.doesNotMatch(JSON.stringify(aceita), new RegExp(generica));
    assert.doesNotMatch(JSON.stringify(aceita), /segredo@/);
  } finally { p.limpar(); }
});
