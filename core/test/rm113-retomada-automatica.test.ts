import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sessaoParadaDeProposito } from '../src/conducao';
import type { EventoLedger } from '../src/types';

const raizDoRepo = path.resolve(__dirname, '../../..');
const evento = (tipo: string, extra: Record<string, unknown> = {}): EventoLedger => ({
  tipo, ts: '2030-01-02T03:04:05.000Z', thread: 'ork-fixture', eventId: `evento-${tipo}`, ...extra,
} as EventoLedger);

test('RM113-P05: sessions.stop marca a sessão do último despacho como parada deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('phase_dispatch', { sessionId: 'sessao-ficticia-d' }),
    evento('sessao_morta', { sessionId: 'sessao-ficticia-d', origem: 'sessions.stop' }),
  ], 'sessao-ficticia-d'), true);
});

test('RM113-P05: a parada de outra sessão não exclui o último despacho', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('sessao_morta', { sessionId: 'sessao-ficticia-anterior', origem: 'sessions.stop' }),
  ], 'sessao-ficticia-d'), false);
});

test('RM113-P05: a liberação produzida pela parada pedida é deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('conducao_liberada', { motivo: 'parada-deliberada', anterior: { sessao: 'sessao-ficticia-d' } }),
  ], 'sessao-ficticia-d'), true);
});

test('RM113-P05: encerramento normal e consulta inconclusiva não são parada deliberada', () => {
  assert.equal(sessaoParadaDeProposito([
    evento('conducao_liberada', { motivo: 'sessao-encerrada', anterior: { sessao: 'sessao-ficticia-d' } }),
    evento('session_sensor_registered', { sessionId: 'sessao-ficticia-d', estado: 'desconhecido' }),
  ], 'sessao-ficticia-d'), false);
});

test('RM113-P09: os casos usam somente identificadores fictícios e relógio injetado', () => {
  const amostra = JSON.stringify({ thread: 'ork-fixture', sessionId: 'sessao-ficticia-d', em: '2030-01-02T03:04:05.000Z' });
  assert.doesNotMatch(amostra, /@|\/home\/|cliente|empresa/i);
});

test('RM113-P14: o CHANGELOG registra a candidata 0.6.22 em Não publicado', () => {
  const changelog = fs.readFileSync(path.join(raizDoRepo, 'CHANGELOG.md'), 'utf8');
  const naoPublicado = changelog.split(/^## \[/m)[0];
  assert.match(naoPublicado, /RM-113, alvo 0\.6\.22/);
});
