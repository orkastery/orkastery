import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  consultarFluxoDosItens,
  janelaDaSemanaCorrente,
  representarConsultaDoFluxoJson,
  representarConsultaDoFluxoTexto,
} from '../src/fluxo-do-item';
import { definirFusoDoDono, FUSO_DE_BRASILIA } from '../src/horario';
import { ativarLocale } from '../src/locale';
import { EventoLedger } from '../src/types';

const AGORA = '2026-11-27T15:00:00.000Z';

function gravarThread(raiz: string, id: string, eventos: readonly EventoLedger[], roadmap?: string): void {
  const dir = path.join(raiz, '.orkastery', 'threads', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'thread.json'), JSON.stringify({ id, roadmap }));
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), eventos.map((evento) => JSON.stringify(evento)).join('\n') + '\n');
}

function evento(thread: string, tipo: string, ts: string, dados: Record<string, unknown> = {}): EventoLedger {
  return { thread, tipo, ts, eventId: `${thread}-${tipo}-${ts}`, ...dados } as EventoLedger;
}

test('RM-071 F1: o adaptador usa vínculo durável e separa lacunas globais', (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-vinculo-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));

  gravarThread(raiz, 'ork-com-campo', [
    evento('ork-com-campo', 'gate_blocked', '2026-11-23T10:00:00.000Z', {
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: 'nao-publicar-maquina',
      cwd: 'nao-publicar-diretorio', perfil: 'nao-publicar-perfil', conta: 'nao-publicar-conta',
    }),
    evento('ork-com-campo', 'phase_dispatch', '2026-11-23T11:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-A');

  gravarThread(raiz, 'ork-com-reserva', [
    evento('ork-com-reserva', 'roadmap_reserva_liberada', '2026-11-23T09:00:00.000Z', { item: 'RM-B' }),
    evento('ork-com-reserva', 'gate_blocked', '2026-11-23T12:00:00.000Z',
      { fase: 'GO', motivo: 'runtime.quota-exhausted' }),
    evento('ork-com-reserva', 'phase_dispatch', '2026-11-23T12:30:00.000Z', { fase: 'PLAN' }),
  ]);

  gravarThread(raiz, 'ork-sem-item', [
    evento('ork-sem-item', 'gate_blocked', '2026-11-23T13:00:00.000Z', { motivo: 'lease.busy' }),
    evento('ork-sem-item', 'gate_blocked', '2026-11-23T13:05:00.000Z', { motivo: 'tree.blocked' }),
  ]);
  gravarThread(raiz, 'ork-reserva-incompleta', [
    evento('ork-reserva-incompleta', 'roadmap_reserva_pendente', '2026-11-23T09:00:00.000Z'),
    evento('ork-reserva-incompleta', 'slot_refused', '2026-11-23T13:10:00.000Z', { motivo: 'lease.busy' }),
  ]);
  gravarThread(raiz, 'ork-divergente', [
    evento('ork-divergente', 'roadmap_reserva_liberada', '2026-11-23T09:00:00.000Z', { item: 'RM-OUTRO' }),
    evento('ork-divergente', 'gate_blocked', '2026-11-23T13:20:00.000Z', { motivo: 'lease.busy' }),
  ], 'RM-C');
  gravarThread(raiz, 'ork-so-limite', [
    evento('ork-so-limite', 'phase_dispatch', '2026-11-23T14:00:00.000Z', { fase: 'GO' }),
  ]);
  gravarThread(raiz, 'ork-ledger-corrompido', [], 'RM-A');
  fs.appendFileSync(path.join(raiz, '.orkastery', 'threads', 'ork-ledger-corrompido', 'ledger.jsonl'),
    'linha-ilegivel-nao-publicar\n');

  const consulta = consultarFluxoDosItens(raiz, { agora: AGORA, fuso: FUSO_DE_BRASILIA });
  assert.deepEqual(consulta.janela,
    { inicio: '2026-11-23T03:00:00.000Z', fim: AGORA });
  assert.deepEqual(consulta.itens.map((item) => item.item), ['RM-A', 'RM-B']);
  assert.deepEqual(consulta.lacunasGlobais.map((lacuna) => lacuna.codigo),
    ['item_divergente', 'ledger_corrompido_sem_classificacao', 'reserva_sem_item', 'thread_sem_item']);
  assert.equal(consulta.lacunasGlobais.filter((lacuna) => lacuna.codigo === 'thread_sem_item').length, 1);
  assert.equal(consulta.lacunasGlobais.some((lacuna) => lacuna.thread === 'ork-so-limite'), false);
  assert.equal(JSON.stringify(consulta).includes('linha-ilegivel-nao-publicar'), false);
  assert.deepEqual(consulta.itens.find((item) => item.item === 'RM-A')?.vinculos, [
    { thread: 'ork-com-campo', fonte: 'thread:roadmap' },
    { thread: 'ork-ledger-corrompido', fonte: 'thread:roadmap' },
  ]);
  assert.deepEqual(consulta.itens.find((item) => item.item === 'RM-B')?.vinculos,
    [{ thread: 'ork-com-reserva', fonte: 'ledger:reserva' }]);

  const explicita = { inicio: '2026-11-16T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' };
  assert.deepEqual(consultarFluxoDosItens(raiz, { janela: explicita }).janela, explicita);
});

test('RM-071 F1: texto e JSON representam o mesmo resultado sem campos operacionais', (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-superficie-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  gravarThread(raiz, 'ork-superficie', [
    evento('ork-superficie', 'gate_blocked', '2026-11-23T10:00:00.000Z', {
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: 'nao-publicar-maquina',
      cwd: 'nao-publicar-diretorio', perfil: 'nao-publicar-perfil', conta: 'nao-publicar-conta',
    }),
    evento('ork-superficie', 'phase_dispatch', '2026-11-23T11:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-SUPERFICIE');

  const consulta = consultarFluxoDosItens(raiz, { agora: AGORA, fuso: FUSO_DE_BRASILIA });
  definirFusoDoDono(FUSO_DE_BRASILIA);
  ativarLocale('pt-BR');
  t.after(() => { definirFusoDoDono(undefined); ativarLocale(undefined); });
  const texto = representarConsultaDoFluxoTexto(consulta);
  const json = representarConsultaDoFluxoJson(consulta);
  assert.deepEqual(JSON.parse(json), consulta);
  for (const esperado of ['RM-SUPERFICIE', '23/11 00:00', '27/11 12:00', 'Brasília',
    'thread:roadmap', 'dono', 'cota', 'vaga pesada', 'CI', 'máquina fora']) {
    assert.equal(texto.includes(esperado), true, esperado);
  }
  assert.equal(texto.includes(consulta.janela.inicio), false);
  assert.equal(texto.includes(consulta.janela.fim), false);
  assert.equal(json.includes(consulta.janela.inicio), true);
  assert.equal(json.includes(consulta.janela.fim), true);
  for (const funcao of ['F2', 'F8']) {
    assert.equal(texto.includes(`${funcao}: indisponível`), true, funcao);
    assert.equal(consulta.itens[0].funcoes[funcao as 'F2' | 'F8'], 'indisponível');
  }
  for (const proibido of ['nao-publicar-maquina', 'nao-publicar-diretorio',
    'nao-publicar-perfil', 'nao-publicar-conta']) {
    assert.equal(texto.includes(proibido), false, proibido);
    assert.equal(json.includes(proibido), false, proibido);
  }
  assert.equal(texto.includes('CI: sem denominador'), true);
  assert.equal(texto.includes('máquina fora: sem denominador'), true);
  assert.equal(texto.includes('CI: 0min'), false);
  ativarLocale('en');
  const textoEn = representarConsultaDoFluxoTexto(consulta);
  assert.equal(textoEn.includes('concurrent: none'), true);
  assert.equal(textoEn.includes('concurrent: nenhum'), false);
  assert.equal(textoEn.includes('CI: no denominator'), true);
});

test('RM-071 F1: a semana corrente pode estar vazia no instante exato de abertura', () => {
  assert.deepEqual(janelaDaSemanaCorrente({ agora: '2026-11-23T03:00:00.000Z', fuso: FUSO_DE_BRASILIA }),
    { inicio: '2026-11-23T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' });
});
