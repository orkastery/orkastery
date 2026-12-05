import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { dirTemporario, projetoTemporario } from './apoio';
import { consultarRollouts } from '../src/adapters/codex';
import { conducaoDaThread, tomarConducao } from '../src/conducao';
import type { ControleSessao, IdentidadeSessao } from '../src/hitl-sessions';
import { lerLedger, registrar } from '../src/ledger';
import { observarSessao, reconciliarSessaoSemWatcher } from '../src/session-watcher';
import { pararSessao } from '../src/sessoes';
import { dirThread, gravarThread, novaThread } from '../src/thread';

interface OpcoesDoCenario {
  duranteParada?: (contexto: { p: ReturnType<typeof projetoTemporario>; dir: string; sessionId: string;
    threadId: string }) => void;
  mutarConsulta?: (numero: number, estado: IdentidadeSessao) => IdentidadeSessao;
}

function cenario(canal = 'codex', opcoes: OpcoesDoCenario = {}) {
  const p = projetoTemporario('rm112-stop-codex');
  const t = novaThread(p.carregado, { nome: 'rm112', modo: 'auto' }).thread;
  const dir = dirThread(p.dir, t.id);
  const prompt = 'continuar no cenário SIMULADO';
  const promptSha256 = createHash('sha256').update(prompt).digest('hex');
  const sessionId = randomUUID(), instancia = randomUUID();
  const controlador = path.join(dir, 'sessoes', `controller-${randomUUID()}`);
  fs.mkdirSync(controlador, { recursive: true, mode: 0o700 });
  const despachadaEm = new Date().toISOString();
  t.sessoes.push({ sessionId, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'codex',
    despachadaEm, promptPath: '', promptSha256, verificada: true, controlador, canal: 'codex' });
  gravarThread(p.dir, t);
  registrar(dir, t.id, 'phase_dispatch', { ts: despachadaEm, fase: 'GO', sessionId, runtime: 'codex',
    cwd: p.dir, promptSha256, controlador });
  registrar(dir, t.id, 'phase_dispatch_verified', { fase: 'GO', sessionId, encontrada: true });
  const tomada = tomarConducao(p.dir, t.id, { canal: canal as 'codex' | 'hermes', operacao: 'phase.run', fase: 'GO',
    promptSha256, prazoMs: 60_000, consultarRuntime: false });
  assert.equal(tomada.ok, true);
  if (tomada.ok) tomada.converterEmSessao({ sessionId, runtime: 'codex', perfil: null, prazoMs: 60_000 });
  const binVazio = dirTemporario('rm112-sem-claude');
  let estado: IdentidadeSessao = { sessionId, runtime: 'codex', cwd: p.dir, estado: 'working', instancia };
  let interrupcoes = 0, consultas = 0;
  const controle: ControleSessao = {
    consultar: () => {
      consultas++;
      estado = opcoes.mutarConsulta?.(consultas, { ...estado }) ?? estado;
      return { ok: true, sessoes: [{ ...estado }] };
    },
    parar: sessao => {
      if (JSON.stringify(sessao) !== JSON.stringify(estado) || !['working', 'blocked'].includes(estado.estado)) return false;
      interrupcoes++;
      opcoes.duranteParada?.({ p, dir, sessionId, threadId: t.id });
      estado = { ...estado, estado: 'stopped' };
      return true;
    },
  };
  const antigoPath = process.env.PATH;
  process.env.PATH = binVazio;
  const run = (por: string | undefined, motivo: string | undefined, canalDoPedido: 'codex' | 'hermes' = 'codex') =>
    pararSessao(sessionId, p.dir, { por, motivo, canal: canalDoPedido }, { controleCodex: controle });
  return { p, t, dir, sessionId, controlador, run, interrupcoes: () => interrupcoes, limpar: () => {
    if (antigoPath === undefined) delete process.env.PATH; else process.env.PATH = antigoPath;
    fs.rmSync(binVazio, { recursive: true, force: true }); p.limpar();
  } };
}

test('RM112-STOP C1: sessão viva do Codex para pelo protocolo, grava turn_aborted e sai do inventário', () => {
  const casa = dirTemporario('rm112-rollout'), sessoes = path.join(casa, 'sessions');
  fs.mkdirSync(sessoes, { recursive: true });
  let rollout = '';
  const c = cenario('codex', { duranteParada: () => fs.appendFileSync(rollout, JSON.stringify({
    type: 'event_msg', timestamp: new Date().toISOString(),
    payload: { type: 'turn_aborted', reason: 'interrupted', turn_id: 'turn-1' },
  }) + '\n') });
  try {
    rollout = path.join(sessoes, `${c.sessionId}.jsonl`);
    fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { id: c.sessionId, cwd: c.p.dir } }) + '\n');
    assert.equal(consultarRollouts(false, casa).sessoes.some(s => s.sessionId === c.sessionId), true);
    const r = c.run('executor do GO', 'parada solicitada');
    assert.equal(r.codigo, 0, r.texto);
    const linhas = fs.readFileSync(rollout, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(linhas.at(-1)?.payload?.type, 'turn_aborted');
    assert.equal(consultarRollouts(false, casa).sessoes.some(s => s.sessionId === c.sessionId), false);
    fs.appendFileSync(rollout, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
    assert.equal(consultarRollouts(false, casa).sessoes.some(s => s.sessionId === c.sessionId), true);
  } finally { c.limpar(); fs.rmSync(casa, { recursive: true, force: true }); }
});

test('RM112-STOP C2: stop pela CLI registra por, canal e motivo e libera condução', () => {
  const c = cenario();
  try {
    const semAuditoria = c.run(undefined, undefined);
    assert.equal(semAuditoria.codigo, 2); assert.match(semAuditoria.texto, /--por.*--motivo/);
    const cli = spawnSync(process.execPath, [path.resolve(__dirname, '../../dist/index.js'), 'sessions', 'stop', c.sessionId,
      '--por', 'executor do GO', '--motivo', 'parada solicitada', '--canal', 'codex'],
    { cwd: c.p.dir, encoding: 'utf8', env: { ...process.env, PATH: process.env.PATH ?? '' } });
    assert.equal(cli.status, 1, cli.stderr);
    assert.doesNotMatch(cli.stderr, /uso: ork sessions stop/);
    const r = c.run('executor do GO', 'parada solicitada');
    assert.equal(r.codigo, 0, r.texto);
    assert.match(r.texto, /parada pelo controller vinculado/);
    const eventos = lerLedger(c.dir), morte = eventos.find(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop')!;
    assert.equal(morte.por, 'executor do GO'); assert.equal(morte.canal, 'codex');
    assert.equal(morte.motivo, 'parada solicitada'); assert.equal(morte.mecanismo, 'codex.controller/turn/interrupt');
    assert.equal((morte.prova as { posterior: string }).posterior, 'stopped');
    assert.equal(eventos.some(e => e.tipo === 'retry_attempt'), false);
    assert.equal(conducaoDaThread(c.p.dir, c.t.id), null);
    const entrada = fs.readFileSync(path.resolve(__dirname, '../../src/index.ts'), 'utf8');
    assert.match(entrada, /pararSessao\(chave, carregado \? raiz : null, \{ por: texto\(args\.opcoes\.por\),/);
    assert.match(entrada, /motivo: texto\(args\.opcoes\.motivo\), canal: conducaoDoCli\(args\)\.canal/);
  } finally { c.limpar(); }
});

test('RM112-STOP C3: outro canal aplica proteção sem assumir condução', () => {
  const c = cenario('codex');
  try {
    const r = c.run('executor do GO', 'parada solicitada', 'hermes');
    assert.equal(r.codigo, 0, r.texto);
    assert.match(r.texto, /parada protegida entre canais \(codex -> hermes\)/);
    const eventos = lerLedger(c.dir);
    assert.equal(eventos.some(e => e.tipo === 'conducao_assumida'), false);
    assert.equal(eventos.filter(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop').length, 1);
  } finally { c.limpar(); }
});

test('RM112-STOP C4: sessão Codex encerrada falha sem efeito colateral', () => {
  const c = cenario();
  try {
    assert.equal(c.run('executor do GO', 'primeira parada').codigo, 0);
    const antes = lerLedger(c.dir).length;
    const r = c.run('executor do GO', 'repetição');
    assert.equal(r.codigo, 1); assert.match(r.texto, /já está encerrada/);
    assert.equal(lerLedger(c.dir).length, antes);
    assert.equal(c.interrupcoes(), 1);
  } finally { c.limpar(); }
});

test('RM112-STOP C5: roadmap, guias bilíngues e changelog descrevem o stop Codex', () => {
  const raiz = path.resolve(__dirname, '../../..');
  const ler = (arquivo: string) => fs.readFileSync(path.join(raiz, arquivo), 'utf8');
  const pagina = ler('docs/roadmap/RM-112-parada-de-sessoes-codex.md');
  const indice = ler('docs/roadmap/README.md');
  const pt = ler('docs/referencia/cli.md'), en = ler('docs/referencia/cli.en.md');
  const changelog = ler('CHANGELOG.md');
  const comando = 'ork sessions stop <sessao> --por <responsavel> --motivo <razao> [--canal <canal>]';
  assert.match(pagina, /ork sessions stop/);
  assert.match(pagina, /Toda sessão Codex cujo último turno esteja interrompido sai da listagem padrão/);
  assert.match(pagina, /Um novo `task_started` torna a sessão listável novamente/);
  assert.match(pagina, /Fora de escopo:\*\* retomar sessão órfã/);
  assert.doesNotMatch(pagina, /ork phase run --substituir|RM-113/);
  assert.match(indice, /\[RM-112\]\(RM-112-parada-de-sessoes-codex\.md\)/);
  for (const guia of [pt, en]) {
    const linha = guia.split('\n').find(l => l.startsWith('| `ork sessions stop')) ?? '';
    assert.match(linha, new RegExp(comando.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    for (const termo of ['claude-bg', 'Codex', '--por', '--motivo', '--canal']) assert.match(linha, new RegExp(termo));
  }
  const naoPublicado = changelog.slice(changelog.indexOf('## Não publicado'), changelog.indexOf('## [0.6.20]'));
  assert.match(naoPublicado, /### Corrigido/);
  assert.match(naoPublicado, /RM-112.*ork sessions stop/);
});

test('RM112-STOP C6: observador encerra a parada pedida sem bloqueio de runtime', () => {
  let observada = '', reconciliada = '';
  const c = cenario('codex', { duranteParada: ({ p, sessionId, threadId }) => {
    const observacao = observarSessao(p.carregado, sessionId, { threadId });
    observada = observacao.classificacao ?? '';
    const batida = reconciliarSessaoSemWatcher(p.carregado, threadId);
    reconciliada = `${batida.estado}:${batida.detalhe}`;
  } });
  try {
    const r = c.run('executor do GO', 'parada solicitada');
    assert.equal(r.codigo, 0, r.texto);
    assert.equal(observada, 'parada_pedida');
    assert.match(reconciliada, /^parada:parada pedida por sessions\.stop$/);
    const eventos = lerLedger(c.dir);
    assert.equal(eventos.some(e => e.tipo === 'gate_blocked' || e.tipo === 'phase_result' ||
      e.motivo === 'runtime.unavailable'), false);
  } finally { c.limpar(); }
});

test('RM112-M10: revalida sessão, instância, cwd, estado e turno antes da parada', () => {
  const c = cenario('codex', { mutarConsulta: (numero, estado) =>
    numero === 2 ? { ...estado, instancia: randomUUID() } : estado });
  try {
    const antes = lerLedger(c.dir).length;
    const r = c.run('executor do GO', 'parada solicitada');
    assert.equal(r.codigo, 1);
    assert.match(r.texto, /mudou antes da parada/);
    assert.equal(c.interrupcoes(), 0);
    assert.equal(lerLedger(c.dir).length, antes);
  } finally { c.limpar(); }
});
