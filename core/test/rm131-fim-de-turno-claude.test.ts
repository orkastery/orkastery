/**
 * RM-131: o fim do turno da sessão claude-bg. A fase usada é o PLAN, com o artefato gravado 10 s depois do despacho.
 *
 * O hook PostToolUse roda também para a ferramenta que um mod chama, e o heartbeat dela chega depois do Stop com o
 * turno já encerrado. O id dessa chamada começa por `toolu_plugin_`; o das chamadas do modelo, não.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ConsultaAgentesNativos, RegistroAgenteClaude } from '../src/adapters/claude-bg';
import { lerLedger, registrar } from '../src/ledger';
import { fimDoTurno } from '../src/parado-no-condutor';
import { ingerirEvento } from '../src/session-events';
import { observarSessao } from '../src/session-watcher';
import { fonteClaudeDoDespacho, OCIOSA_DEPOIS_DO_STOP_MS } from '../src/session-watcher-claude';
import { dirThread, gravarThread, novaThread } from '../src/thread';
import { projetoTemporario } from './apoio';

const SID = '11111111-2222-3333-4444-555555555555';
const INICIO = Date.parse('2026-09-01T00:00:00.000Z');
const hora = (seg: number) => new Date(INICIO + seg * 1000).toISOString();
/** O relógio de quem ingere: sempre depois de todos os eventos do caso. */
const INGESTAO = INICIO + 24 * 3600000;
const OCIOSA = OCIOSA_DEPOIS_DO_STOP_MS / 1000;
const ociosa: Partial<RegistroAgenteClaude> = { state: 'working', status: 'idle', pid: process.pid };
const DE_MOD = { tool_use_id: 'toolu_plugin_0c0e000000000000' };
const DO_MODELO = { tool_use_id: 'toolu_01AbCdEfGhIjKlMnOpQrStUv' };

/** A sessão de PLAN despachada no instante 0, com o observador lendo o runtime simulado. */
function fixture() {
  const p = projetoTemporario('rm131-fim-de-turno');
  const t = novaThread(p.carregado, { nome: 'fim de turno', modo: 'auto' }).thread;
  t.sessoes.push({ sessionId: SID, slug: t.slug, fase: 'PLAN', bloco: 'PLAN', runtime: 'claude-bg', despachadaEm: hora(0),
    promptPath: '', promptSha256: '', verificada: true });
  t.faseAtual = 'PLAN';
  gravarThread(p.dir, t);
  const dir = dirThread(p.dir, t.id);
  registrar(dir, t.id, 'phase_dispatch', { ts: hora(0), fase: 'PLAN', sessionId: SID, runtime: 'claude-bg', cwd: p.dir });
  registrar(dir, t.id, 'session_sensor_registered', { fase: 'PLAN', sessionId: SID, despachoEm: hora(0),
    ...fonteClaudeDoDespacho(p.dir, t.id, 'PLAN', p.dir) });
  const plano = path.join(dir, 'docs', 'plan.md');
  fs.mkdirSync(path.dirname(plano), { recursive: true });
  fs.writeFileSync(plano, '# plano\n');
  fs.utimesSync(plano, new Date(hora(10)), new Date(hora(10)));
  registrar(dir, t.id, 'phase_artifact_written', { ts: hora(10), fase: 'PLAN', sessionId: SID, fonte: 'ork sessions event',
    arquivo: 'docs/plan.md', sha256: 'a'.repeat(64) });
  const ledger = () => lerLedger(dir);
  const evento = (tipo: string, seg: number, extra: Record<string, unknown>) => {
    const r = ingerirEvento(p.dir, SID, tipo, JSON.stringify({ observedAt: hora(seg), eventId: `${tipo}-${seg}`, ...extra }), INGESTAO);
    assert.ok('gravado' in r && r.gravado, `${tipo} em ${seg} s não entrou no ledger`);
  };
  return {
    ...p, ledger,
    /** O Stop limpo do Claude Code: nenhuma tarefa em segundo plano, nenhum despertar. */
    stop: (seg: number) => evento('stop', seg, { backgroundTasks: 0, sessionCrons: 0 }),
    ferramenta: (seg: number, chamada: Record<string, unknown>) => evento('heartbeat', seg, chamada),
    observar: (seg: number, registro: Partial<RegistroAgenteClaude>) => observarSessao(p.carregado, SID, { agoraMs: INICIO + seg * 1000,
      consultaClaude: (): ConsultaAgentesNativos => ({ ok: true, registros: [{ sessionId: SID, cwd: p.dir, ...registro }],
        detalhe: '', consultadoEm: hora(seg) }) }),
    resultados: () => ledger().filter((e) => e.tipo === 'phase_result'),
    turno: () => {
      const eventos = ledger();
      return fimDoTurno(eventos, eventos.find((e) => e.tipo === 'phase_dispatch')!, 'auto');
    },
  };
}

test('RM131-MOD ociosa: chamada de mod depois do Stop não retoma o turno, e a sessão ociosa conclui no prazo', () => {
  const f = fixture();
  try {
    f.stop(20); f.ferramenta(41, DE_MOD);
    assert.equal(f.observar(45, ociosa).concluido, false, 'a primeira leitura ociosa só começa a contagem');
    assert.equal(f.observar(45 + OCIOSA - 1, ociosa).concluido, false, 'o prazo não encurta');
    // A chamada de mod no meio da espera também não recomeça a contagem.
    f.ferramenta(45 + OCIOSA - 1, DE_MOD);
    assert.equal(f.observar(45 + OCIOSA, ociosa).classificacao, 'fase_concluida');
    const resultados = f.resultados();
    assert.equal(resultados.length, 1);
    assert.equal((resultados[0].stop as { ts: string }).ts, hora(20), 'o resultado vem do Stop, e não da chamada de mod');
  } finally { f.limpar(); }
});

test('RM131-MOD parada: a sessão parada de fora depois da chamada de mod conclui pela prova', () => {
  const f = fixture();
  try {
    f.stop(20); f.ferramenta(41, DE_MOD);
    assert.equal(f.observar(45, ociosa).concluido, false);
    assert.equal(f.observar(100, { state: 'stopped' }).classificacao, 'fase_concluida');
    assert.equal(f.resultados().length, 1);
  } finally { f.limpar(); }
});

test('RM131-MOD modelo: chamada do modelo, sem id ou de id desconhecido depois do Stop retoma o turno; um Stop novo encerra', () => {
  for (const [nome, chamada] of [['modelo', DO_MODELO], ['sem id', {}], ['id desconhecido', { tool_use_id: 'plugin_toolu_1' }]] as const) {
    const f = fixture();
    try {
      f.stop(20); f.ferramenta(41, chamada);
      // A chamada de mod que vem depois não apaga a retomada.
      f.ferramenta(43, DE_MOD);
      assert.equal(f.observar(45, ociosa).concluido, false, nome);
      assert.equal(f.observar(3645, ociosa).concluido, false, `${nome}: uma hora ociosa`);
      assert.equal(f.resultados().length, 0, nome);
      f.stop(3700);
      assert.equal(f.observar(3710, ociosa).concluido, false, nome);
      assert.equal(f.observar(3710 + OCIOSA, ociosa).classificacao, 'fase_concluida', nome);
    } finally { f.limpar(); }
  }
});

test('RM131-MOD condutor: chamada de mod depois do phase_result não esconde o fim do turno; chamada do modelo retoma', () => {
  const f = fixture();
  try {
    f.stop(20);
    assert.equal(f.observar(30, { state: 'stopped' }).classificacao, 'fase_concluida');
    const fim = f.turno();
    assert.equal(fim?.tipo, 'concluida');
    // O phase_result leva o relógio da máquina; a ordem do ledger é a que decide a retomada.
    f.ferramenta(41, DE_MOD);
    assert.deepEqual(f.turno(), fim, 'a chamada de mod não muda o fim do turno');
    f.ferramenta(60, DO_MODELO);
    assert.equal(f.turno(), null, 'a chamada do modelo retoma o turno');
  } finally { f.limpar(); }
});
