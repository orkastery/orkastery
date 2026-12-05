import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { dirTemporario, projetoTemporario } from './apoio';
import { controllerSimulado, esperarCondicao } from './controller-simulado';
import { consultarRollouts } from '../src/adapters/codex';
import { conducaoDaThread, tomarConducao } from '../src/conducao';
import type { ControleSessao, IdentidadeSessao } from '../src/hitl-sessions';
import { lerLedger, registrar } from '../src/ledger';
import { comLocale } from '../src/locale';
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
  let estado: IdentidadeSessao = { sessionId, runtime: 'codex', cwd: p.dir, estado: 'working', instancia, turno: 'turn-1' };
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

function cenarioDeProducao(opcoes: { converterEmSessao?: boolean; canal?: 'cli' | 'hermes' } = {}) {
  const p = projetoTemporario('rm112-stop-codex-producao');
  const t = novaThread(p.carregado, { nome: 'rm112-producao', modo: 'auto' }).thread;
  const dir = dirThread(p.dir, t.id);
  const sim = controllerSimulado(undefined, { cenario: 'stop-codex' });
  const prompt = 'continuar no cenário de parada SIMULADO';
  const promptSha256 = createHash('sha256').update(prompt).digest('hex');
  const vinculo = { thread: t.id, fase: 'GO' as const, promptSha256 };
  const despacho = sim.dispatch({ prompt, vinculo, cwd: p.dir, logDir: path.join(dir, 'sessoes') });
  assert.equal(despacho.ok, true, despacho.erro);
  assert.ok(despacho.sessionId && despacho.controlador);
  esperarCondicao(() => ['working', 'blocked'].includes(sim.estado(despacho).estado));
  const sessionId = despacho.sessionId!, controlador = despacho.controlador!;
  const despachadaEm = new Date().toISOString();
  t.sessoes.push({ sessionId, slug: t.slug, fase: 'GO', bloco: 'GO', runtime: 'codex',
    despachadaEm, promptPath: '', promptSha256, verificada: true, controlador, canal: 'cli' });
  gravarThread(p.dir, t);
  registrar(dir, t.id, 'phase_dispatch', { ts: despachadaEm, fase: 'GO', sessionId, runtime: 'codex',
    cwd: p.dir, promptSha256, controlador });
  registrar(dir, t.id, 'phase_dispatch_verified', { fase: 'GO', sessionId, encontrada: true });
  registrar(dir, t.id, 'session_sensor_registered', { fase: 'GO', sessionId, despachoEm: despachadaEm,
    controlador, cwd: p.dir });
  const tomada = tomarConducao(p.dir, t.id, { canal: opcoes.canal ?? 'cli', operacao: 'phase.run', fase: 'GO',
    promptSha256, prazoMs: 60_000, consultarRuntime: false });
  assert.equal(tomada.ok, true);
  if (tomada.ok && opcoes.converterEmSessao !== false) {
    tomada.converterEmSessao({ sessionId, runtime: 'codex', perfil: null, prazoMs: 60_000 });
  }
  process.env.PATH = path.join(sim.dir, 'fake-bin') + path.delimiter + path.dirname(process.execPath);
  const runCli = (canal: 'cli' | 'hermes' = 'cli', chave = sessionId, auditoria = true) => {
    const args = [path.resolve(__dirname, '../../dist/index.js'), 'sessions', 'stop', chave];
    if (auditoria) args.push('--por', 'executor do GO', '--motivo', 'parada solicitada', '--canal', canal);
    return spawnSync(process.execPath, args, { cwd: p.dir, encoding: 'utf8',
      env: { ...process.env, PATH: process.env.PATH ?? '' } });
  };
  const interrompida = () => fs.existsSync(path.join(sim.runtimeHome, 'interrompido.json'));
  return { p, t, dir, sim, despacho, sessionId, controlador, despachadaEm, runCli, interrompida,
    limpar: () => {
      if (tomada.ok) tomada.liberar();
      try {
        const controle = sim.controle(despacho), consulta = controle.consultar();
        const ativa = consulta.sessoes[0];
        if (consulta.ok && ativa && !['stopped', 'done', 'completed', 'exited', 'failed'].includes(ativa.estado)) controle.parar(ativa);
      } catch { /* fixture já encerrada */ }
      sim.restaurar(); p.limpar(); fs.rmSync(sim.dir, { recursive: true, force: true });
    } };
}

test('RM112-STOP C1: sessão viva do Codex para pelo protocolo, grava turn_aborted e sai do inventário', () => {
  const c = cenarioDeProducao();
  try {
    assert.equal(consultarRollouts(false, c.sim.runtimeHome).sessoes.some(s => s.sessionId === c.sessionId), true);
    const r = c.runCli();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /parada pelo controller vinculado/);
    const rollout = path.join(c.sim.runtimeHome, 'sessions', `${c.sessionId}.jsonl`);
    const linhas = fs.readFileSync(rollout, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(linhas.at(-1)?.payload?.type, 'turn_aborted');
    assert.equal(c.sim.estado(c.despacho).estado, 'stopped');
    assert.equal(consultarRollouts(false, c.sim.runtimeHome).sessoes.some(s => s.sessionId === c.sessionId), false);
    assert.equal(consultarRollouts(true, c.sim.runtimeHome).sessoes.some(s => s.sessionId === c.sessionId), true);
    const morte = lerLedger(c.dir).find(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop');
    assert.equal(morte?.sessionId, c.sessionId);
    fs.appendFileSync(rollout, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
    assert.equal(consultarRollouts(false, c.sim.runtimeHome).sessoes.some(s => s.sessionId === c.sessionId), true);
  } finally { c.limpar(); }
});

test('RM112-STOP C2: stop pela CLI registra por, canal e motivo e libera condução', () => {
  const c = cenarioDeProducao();
  try {
    const semAuditoria = c.runCli('cli', c.sessionId, false);
    assert.equal(semAuditoria.status, 2); assert.match(semAuditoria.stdout, /--por.*--motivo/);
    const r = c.runCli();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const eventos = lerLedger(c.dir), morte = eventos.find(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop')!;
    assert.equal(morte.por, 'executor do GO'); assert.equal(morte.canal, 'cli');
    assert.equal(morte.motivo, 'parada solicitada'); assert.equal(morte.mecanismo, 'codex.controller/turn/interrupt');
    assert.equal((morte.prova as { posterior: string }).posterior, 'stopped');
    assert.equal(eventos.some(e => e.tipo === 'retry_attempt'), false);
    assert.equal(conducaoDaThread(c.p.dir, c.t.id), null);
  } finally { c.limpar(); }
});

test('RM112-A5: ausência de claude preserva a orientação e não fabrica recusa Codex', () => {
  const ausente = projetoTemporario('rm112-stop-codex-ausente');
  const antigoPath = process.env.PATH, binVazio = dirTemporario('rm112-stop-codex-sem-claude');
  try {
    const pathSemClaude = binVazio + path.delimiter + path.dirname(process.execPath);
    process.env.PATH = pathSemClaude;
    const r = spawnSync(process.execPath,
      [path.resolve(__dirname, '../../dist/index.js'), 'sessions', 'stop', randomUUID(),
        '--por', 'executor do GO', '--motivo', 'parada solicitada', '--canal', 'cli'],
      { cwd: ausente.dir, encoding: 'utf8', env: { ...process.env, PATH: pathSemClaude } });
    assert.equal(r.status, 1); assert.match(r.stdout, /binário `claude` fora do PATH/);
    assert.doesNotMatch(r.stdout, /sessions\.stop\.codex recusado/);
  } finally {
    if (antigoPath === undefined) delete process.env.PATH; else process.env.PATH = antigoPath;
    fs.rmSync(binVazio, { recursive: true, force: true }); ausente.limpar();
  }
});

test('RM112-A8: falha real de claude-bg impede o fallback Codex', () => {
  const falha = cenario();
  try {
    const bin = process.env.PATH!;
    const pathComFalha = bin + path.delimiter + path.dirname(process.execPath);
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nprocess.exit(23);\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath,
      [path.resolve(__dirname, '../../dist/index.js'), 'sessions', 'stop', falha.sessionId,
        '--por', 'executor do GO', '--motivo', 'parada solicitada', '--canal', 'codex'],
      { cwd: falha.p.dir, encoding: 'utf8', env: { ...process.env, PATH: pathComFalha } });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /contas sem resposta/);
    assert.doesNotMatch(r.stdout, /sessions\.stop\.codex recusado/);
    assert.doesNotMatch(r.stdout, /parada pelo controller vinculado/);
  } finally { falha.limpar(); }
});

test('RM112-STOP C3: outro canal aplica proteção sem assumir condução', () => {
  const c = cenarioDeProducao({ converterEmSessao: false, canal: 'cli' });
  try {
    const r = c.runCli('hermes');
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /processo local vivo/);
    assert.equal(c.interrompida(), false);
    const eventos = lerLedger(c.dir);
    assert.equal(eventos.some(e => e.tipo === 'conducao_assumida'), false);
    assert.equal(eventos.filter(e => e.tipo === 'sessao_morta' && e.origem === 'sessions.stop').length, 0);
  } finally { c.limpar(); }

  const pt = cenario('codex');
  try {
    const r = comLocale('pt-BR', () => pt.run('executor do GO', 'parada solicitada', 'hermes'));
    assert.equal(r.codigo, 0, r.texto);
    assert.equal(r.texto, `sessao Codex ${pt.sessionId} parada pelo controller vinculado\n` +
      'aviso: parada protegida entre canais (codex -> hermes); a conducao anterior foi liberada, sem ser assumida pelo canal atual');
    assert.equal(lerLedger(pt.dir).some(e => e.tipo === 'conducao_assumida'), false);
  } finally { pt.limpar(); }

  const en = cenario('codex');
  try {
    const r = comLocale('en', () => en.run('GO executor', 'requested stop', 'hermes'));
    assert.equal(r.codigo, 0, r.texto);
    assert.equal(r.texto, `Codex session ${en.sessionId} stopped through its linked controller\n` +
      'warning: stop protected across channels (codex -> hermes); the previous conduction was released without being assumed by the current channel');
    assert.equal(lerLedger(en.dir).some(e => e.tipo === 'conducao_assumida'), false);
  } finally { en.limpar(); }
});

test('RM112-STOP C4: sessão Codex encerrada falha sem efeito colateral', () => {
  const c = cenario();
  try {
    assert.equal(c.run('executor do GO', 'primeira parada').codigo, 0);
    const antes = lerLedger(c.dir).length;
    const r = c.run('executor do GO', 'repetição');
    assert.equal(r.codigo, 1); assert.match(r.texto, /já está encerrada/);
    const en = comLocale('en', () => c.run('GO executor', 'requested stop'));
    assert.equal(en.codigo, 1); assert.match(en.texto, /Codex session is already closed/);
    assert.doesNotMatch(en.texto, /sessão|encerrada/);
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
  const c = cenarioDeProducao();
  const sensor = require('../src/adapters/codex-controller-sensor') as typeof import('../src/adapters/codex-controller-sensor');
  const lerOriginal = sensor.lerSnapshotController;
  let disparou = false;
  try {
    sensor.lerSnapshotController = ((...args: Parameters<typeof lerOriginal>) => {
      if (!disparou) {
        disparou = true;
        const r = c.runCli();
        assert.equal(r.status, 0, r.stdout + r.stderr);
      }
      return lerOriginal(...args);
    }) as typeof lerOriginal;
    const observada = observarSessao(c.p.carregado, c.sessionId, { threadId: c.t.id });
    assert.equal(disparou, true);
    assert.equal(observada.classificacao, 'parada_pedida');
    const batida = reconciliarSessaoSemWatcher(c.p.carregado, c.t.id);
    assert.match(`${batida.estado}:${batida.detalhe}`, /^parada:parada pedida por sessions\.stop$/);
    let consultasDepoisDaParada = 0;
    sensor.lerSnapshotController = ((...args: Parameters<typeof lerOriginal>) => {
      consultasDepoisDaParada++;
      return lerOriginal(...args);
    }) as typeof lerOriginal;
    const repetida = observarSessao(c.p.carregado, c.sessionId, { threadId: c.t.id });
    assert.equal(repetida.classificacao, 'parada_pedida');
    assert.equal(consultasDepoisDaParada, 0);
    const eventos = lerLedger(c.dir);
    assert.equal(eventos.some(e => e.tipo === 'gate_blocked' || e.tipo === 'phase_result' ||
      e.motivo === 'runtime.unavailable'), false);
  } finally { sensor.lerSnapshotController = lerOriginal; c.limpar(); }
});

test('RM112-M10: revalida sessão, instância, cwd, estado e turno antes da parada', () => {
  const c = cenario('codex', { mutarConsulta: (numero, estado) =>
    numero === 2 ? { ...estado, turno: 'turn-2' } : estado });
  try {
    const antes = lerLedger(c.dir).length;
    const r = c.run('executor do GO', 'parada solicitada');
    assert.equal(r.codigo, 1);
    assert.match(r.texto, /mudou antes da parada/);
    assert.equal(c.interrupcoes(), 0);
    assert.equal(lerLedger(c.dir).length, antes);
  } finally { c.limpar(); }
});
