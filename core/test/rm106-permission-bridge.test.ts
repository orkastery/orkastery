import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { consumirAtestadoLocal, descartarAtestadoLocal, registrarAtestadoLocal } from '../src/hitl-local-atestado';
import type { AtestacaoLocal } from '../src/hitl-local-receipt';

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
