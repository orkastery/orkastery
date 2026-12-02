import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { radarParcial, varrerSessoes } from '../src/hitl';
import { consultarContas, ContaDeSessoes, SessaoDaConta } from '../src/sessoes-contas';
import { comporPulse } from '../src/pulse';
import { montarMonitor } from '../src/orquestracao';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { registrar } from '../src/ledger';
import { PedidoHitl } from '../src/hitl-contract';
import { projetoTemporario } from './apoio';

const AGORA = '2026-12-01T12:00:00.000Z';
const sessao = (runtime: 'claude-bg' | 'codex' | 'grok', sessionId: string,
  estado: string, perfil: string | null, perfilEstado: SessaoDaConta['perfilEstado']): SessaoDaConta => ({
  sessionId, id: sessionId.slice(0, 8), runtime, perfil, perfilEstado, fantasma: false, viva: true,
  state: estado, name: `${runtime}-${perfil ?? 'processo'}`, cwd: '/fixture', startedAt: Date.parse(AGORA) - 60_000,
});

test('RM-106 C9 e C10: scanner multiperfil preserva parcial, perfil desativado e pergunta ausente do Grok', () => {
  const leitura = {
    sessoes: [
      sessao('claude-bg', '11111111-1111-4111-8111-111111111111', 'blocked', 'claude-off', 'desativado'),
      sessao('codex', '22222222-2222-4222-8222-222222222222', 'working', 'codex-a', 'ativo'),
      sessao('grok', '33333333-3333-4333-8333-333333333333', 'blocked', 'grok-a', 'ativo'),
    ],
    fontes: [
      { origem: 'claude agents (perfil claude-off)', ok: true, detalhe: 'ok' },
      { origem: 'grok sessions (perfil grok-a)', ok: false,
        detalhe: 'sessions.orcamento-esgotado: token=segredo-da-fonte' },
    ],
    contas: [],
  };
  const radar = varrerSessoes({ raiz: '', agora: AGORA, semLogs: true, consultaContas: leitura });
  assert.equal(radar.runtimeConsultado, true, 'a fonte boa preserva o resultado parcial');
  assert.equal(radarParcial(radar), true);
  assert.match(radar.runtimeDetalhe, /sessions\.orcamento-esgotado/);
  assert.doesNotMatch(radar.runtimeDetalhe, /segredo-da-fonte/);
  assert.equal(radar.sessoes.length, 3);
  assert.match(radar.sessoes.find(s => s.sessionId.startsWith('1111'))!.nome, /perfil claude-off desativado/);
  const grok = radar.sessoes.find(s => s.sessionId.startsWith('3333'))!;
  assert.equal(grok.pergunta, '');
  assert.match(grok.detalhe, /pergunta ausente.*Grok/);
  assert.equal(grok.comandos.attach, '', 'não fabrica comando de resposta para fonte sem gancho confirmado');
});

test('RM-106 D13: o prazo do inventário é total e produz uma lacuna por fonte ainda não consultada', () => {
  const contas: ContaDeSessoes[] = [
    { runtime: 'claude-bg', perfil: null, dir: '/fixture/claude' },
    { runtime: 'codex', perfil: null, dir: '/fixture/codex' },
    { runtime: 'grok', perfil: null, dir: '/fixture/grok' },
  ];
  const r = consultarContas(null, { contas, prazoMs: 0 });
  assert.equal(r.sessoes.length, 0);
  assert.equal(r.fontes.length, contas.length);
  assert.ok(r.fontes.every(f => !f.ok && f.detalhe.startsWith('sessions.orcamento-esgotado:')));
});

function pedido(thread: string, id: string, sessionId: string, pergunta: string): PedidoHitl {
  return { contrato: 'ork.hitl/v1', id, thread, fase: 'GOAL', modo: 'auto',
    alvo: { tipo: 'session', sessionId, runtime: 'claude-bg' }, motivo: 'hitl.pergunta', pergunta,
    opcoes: [{ numero: 1, texto: 'Negar', acao: 'recusar' }, { numero: 2, texto: 'Esperar', acao: 'esperar' }],
    recomendacao: 'Negar', criadoEm: AGORA, prazo: '2026-12-01T13:00:00.000Z',
    acaoPadraoAoExpirar: 'esperar', respostaAceita: { tipo: 'opcao', maxCaracteres: 8 }, profundidade: 'resumo' };
}

test('RM-106 A25 e A26: dois pedidos da mesma sessão viram dois itens, sem duplicar sessão nem expor segredo', () => {
  const p = projetoTemporario('rm106-fila-pedidos');
  try {
    const t = novaThread(p.carregado, { nome: 'fila rm106', modo: 'auto' }).thread;
    const sessionId = '44444444-4444-4444-8444-444444444444';
    t.sessoes.push({ sessionId, runtime: 'claude-bg', slug: t.slug, fase: 'GOAL', bloco: 'GOAL',
      verificada: true, despachadaEm: AGORA, promptPath: 'prompt', promptSha256: 'a'.repeat(64) });
    gravarThread(p.dir, t);
    const dir = dirThread(p.dir, t.id);
    registrar(dir, t.id, 'phase_dispatch', { ts: '2026-12-01T11:59:00.000Z', fase: 'GOAL',
      sessionId, runtime: 'claude-bg' });
    registrar(dir, t.id, 'hitl_requested', { ts: '2026-12-01T12:00:01.000Z', fase: 'GOAL',
      pedido: pedido(t.id, 'pedido-a', sessionId, 'Autorizar token=segredo-supersecreto?') });
    registrar(dir, t.id, 'hitl_requested', { ts: '2026-12-01T12:00:02.000Z', fase: 'GOAL',
      pedido: pedido(t.id, 'pedido-b', sessionId, 'Autorizar segunda chamada?') });
    const pedidoDaPermissao = pedido(t.id, 'pedido-permissao',
      '55555555-5555-4555-8555-555555555555', 'Permitir Bash nesta chamada?');
    pedidoDaPermissao.motivo = 'hitl.permissao';
    registrar(dir, t.id, 'hitl_requested', { ts: '2026-12-01T12:00:03.000Z', fase: 'GOAL',
      pedido: pedidoDaPermissao });
    const radar = varrerSessoes({ raiz: p.dir, agora: AGORA, semLogs: true,
      consulta: { ok: true, detalhe: '', sessoes: [{ sessionId, id: sessionId.slice(0, 8), state: 'blocked',
        name: 'sessão rm106', cwd: p.dir, startedAt: Date.parse(AGORA) - 60_000 }] } });
    const pulse = comporPulse(p.carregado, { radar, monitor: montarMonitor(p.carregado, { agora: AGORA }), batch: [], orfas: [] });
    const daSessao = pulse.precisaDeHumanoAgora.filter(i => i.sessionId === sessionId);
    assert.deepEqual(daSessao.map(i => i.id).sort(), ['pedido:pedido-a', 'pedido:pedido-b']);
    assert.ok(daSessao.every(i => i.pedido && i.apresentacao), 'cada pedido conserva contrato e diálogo próprios');
    assert.doesNotMatch(JSON.stringify(daSessao), /segredo-supersecreto/);
    assert.match(JSON.stringify(daSessao), /\[redigido\]/);
    const permissao = pulse.precisaDeHumanoAgora.find(i => i.id === 'pedido:pedido-permissao');
    assert.equal(permissao?.motivo, 'hitl.permissao');
    assert.equal(permissao?.comandoResposta,
      `ork_request_decision (threadId ${t.id}, pedidoId pedido-permissao) no servidor do dono`);
    assert.doesNotMatch(permissao?.comandoResposta ?? '', /\/ork session/);
  } finally { p.limpar(); }
});
