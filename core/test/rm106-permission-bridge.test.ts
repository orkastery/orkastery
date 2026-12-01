import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { consumirAtestadoLocal, descartarAtestadoLocal, registrarAtestadoLocal } from '../src/hitl-local-atestado';
import type { AtestacaoLocal } from '../src/hitl-local-receipt';
import { reservarIngressoLocalSessao } from '../src/hitl-local-receipt';
import { registrarPedidoHitl } from '../src/hitl-gates';
import type { PedidoHitl } from '../src/hitl-contract';
import { dirThread, novaThread } from '../src/thread';
import { lerLedger } from '../src/ledger';
import { projetoTemporario } from './apoio';

const atestado = (): AtestacaoLocal => ({
  raiz: '/fixture', thread: 'rm106', pedidoId: 'pedido-1', contexto: 'contexto-1',
  pedidoSha256: 'a'.repeat(64), host: 'codex', connectionId: 'conexao-1',
  requestId: 'solicitacao-1', opcao: 'permitir', recebidoEm: '2026-12-01T00:00:00.000Z',
  alvo: 'session',
});

test('RM-106 C5: atestado do diálogo é de uso único e ligado ao pedido', () => {
  const token = Object.freeze({});
  registrarAtestadoLocal(token, atestado());
  assert.equal(consumirAtestadoLocal(token, '/fixture', 'rm106', 'pedido-1').opcao, 'permitir');
  assert.throws(() => consumirAtestadoLocal(token, '/fixture', 'rm106', 'pedido-1'), /atestado-invalido/);
});

test('RM-106 C6: solicitante não fabrica o recibo de autoria do servidor do dono', () => {
  const emitidoPelaSolicitante = Object.freeze({});
  assert.throws(() => consumirAtestadoLocal(emitidoPelaSolicitante, '/fixture', 'rm106', 'pedido-1'), /atestado-invalido/);
  descartarAtestadoLocal(emitidoPelaSolicitante);
});

test('RM-106 A45: pedido registrado pela porta única preserva instância e bloqueio', () => {
  const p = projetoTemporario('rm106-vinculo');
  try {
    const t = novaThread(p.carregado, { nome: 'vinculo rm106', modo: 'auto' }).thread;
    const pedido: PedidoHitl = { contrato:'ork.hitl/v1', id:'pedido-rm106', thread:t.id,
      fase:t.faseAtual, modo:t.modo, alvo:{tipo:'session',sessionId:'sessao-1',runtime:'claude-bg'},
      motivo:'hitl.pergunta', pergunta:'Permitir?', opcoes:[{numero:1,texto:'Negar',acao:'recusar'}],
      recomendacao:'Negar', criadoEm:'2026-12-01T00:00:00.000Z', prazo:'2026-12-01T01:00:00.000Z',
      acaoPadraoAoExpirar:'esperar', respostaAceita:{tipo:'opcao',maxCaracteres:8}, profundidade:'resumo' };
    const sessao={sessionId:'sessao-1',runtime:'claude-bg',instancia:'instancia-1',bloqueio:'pedido-rm106'};
    registrarPedidoHitl(p.dir,pedido,{sessao});
    const evento=lerLedger(dirThread(p.dir,t.id)).find(e=>e.tipo==='hitl_requested')!;
    assert.deepEqual(evento.sessao,sessao);
    assert.throws(()=>registrarPedidoHitl(p.dir,pedido,{sessao:{...sessao,bloqueio:''}}),/vinculo-invalido/);
  } finally {p.limpar();}
});

test('RM-106 C5: ingresso local usa ork.hitl-ingress/v1 sem persistir a resposta', () => {
  const p=projetoTemporario('rm106-ingresso');
  try {
    const t=novaThread(p.carregado,{nome:'ingresso rm106',modo:'auto'}).thread;
    const dados={...atestado(),raiz:p.dir,thread:t.id};
    const r=reservarIngressoLocalSessao(dados);
    const bruto=fs.readFileSync(path.join(dirThread(p.dir,t.id),'hitl-ingress-local',path.basename(r.arquivo)),'utf8');
    assert.equal(JSON.parse(bruto).dados.contrato,'ork.hitl-ingress/v1');
    assert.equal(bruto.includes(dados.opcao),false);
  } finally {p.limpar();}
});
