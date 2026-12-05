import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { dirTemporario, projetoTemporario } from './apoio';
import { conducaoDaThread, tomarConducao } from '../src/conducao';
import type { ControleSessao, IdentidadeSessao } from '../src/hitl-sessions';
import { lerLedger, registrar } from '../src/ledger';
import { pararSessao } from '../src/sessoes';
import { dirThread, gravarThread, novaThread } from '../src/thread';

function cenario(canal = 'codex') {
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
  let interrupcoes = 0;
  const controle: ControleSessao = {
    consultar: () => ({ ok: true, sessoes: [{ ...estado }] }),
    parar: sessao => {
      if (JSON.stringify(sessao) !== JSON.stringify(estado) || !['working', 'blocked'].includes(estado.estado)) return false;
      interrupcoes++; estado = { ...estado, estado: 'stopped' }; return true;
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

test('RM112-STOP C2: stop pela CLI registra por, canal e motivo e libera condução', () => {
  const c = cenario();
  try {
    const semAuditoria = c.run(undefined, undefined);
    assert.equal(semAuditoria.codigo, 2); assert.match(semAuditoria.texto, /--por.*--motivo/);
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
