/** RM-131: a condução reconhece a fonte e a vida da sessão Codex. Controller do produto, runtime simulado. */
import { strict as assert } from 'node:assert';
import { test, mock } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario } from './apoio';
import { controllerSimulado, esperarCondicao } from './controller-simulado';
import { novaThread, gravarThread, dirThread, lerThread } from '../src/thread';
import { lerLedger, registrar } from '../src/ledger';
import { rodarFase } from '../src/phase';
import { reconciliarSessaoSemWatcher } from '../src/session-watcher';
import { encerrarController } from '../src/adapters/codex-controller';
import { EventoLedger } from '../src/types';

const PROMPT = 'FINALIZAR-SIMULADO: fatia governada do teste';
/** Os textos de recusa do sensor, escritos aqui por extenso: a causa que o ledger mostra não pode mudar sem o teste saber. */
const RECUSA_DA_PASTA = 'diretório do rollout do controller com permissão alheia';
const RECUSA_DO_ARQUIVO = 'rollout do controller com permissão de escrita alheia';
const PASTA_DO_DIA = path.join('sessions', '2026', '12', '22');

/**
 * O runtime simulado grava o rollout na pasta do dia, com os modos pedidos, como o Codex iniciado com outro umask. A troca é
 * no texto do runtime falso deste teste; o trecho que ela procura precisa existir, senão o caso reprova.
 */
function rolloutNaPastaDoDia(home: string, bin: string, modos: { pasta: number; arquivo: number }): void {
  const trocar = (texto: string, de: string, para: string): string => {
    assert.equal(texto.split(de).length, 2, `runtime simulado sem o trecho ${de}`);
    return texto.split(de).join(para);
  };
  let texto = fs.readFileSync(bin, 'utf8');
  texto = trocar(texto, "process.env.CODEX_HOME+'/rollout.jsonl'",
    `process.env.CODEX_HOME+${JSON.stringify(`/${PASTA_DO_DIA}/rollout-`)}+sid+'.jsonl'`);
  texto = trocar(texto, "if(cenario==='stop-codex')fs.mkdirSync(process.env.CODEX_HOME+'/sessions',{recursive:true});",
    `{const pasta=require('path').dirname(roll);fs.mkdirSync(pasta,{recursive:true});fs.chmodSync(pasta,${modos.pasta});` +
    `fs.writeFileSync(roll,'');fs.chmodSync(roll,${modos.arquivo});}`);
  fs.writeFileSync(bin, texto);
  assert.equal(fs.statSync(home).mode & 0o777, 0o700, 'o CODEX_HOME do teste precisa ser privado');
}

function cenario(nome: string, modos: { pasta: number; arquivo: number }) {
  const p = projetoTemporario('rm131-' + nome);
  // O turno só termina com a evidência da sessão no ledger: nenhum caso depende da velocidade da máquina.
  const f = controllerSimulado(p.dir, { esperarEvidencia: { limiteMs: 60_000 } });
  rolloutNaPastaDoDia(f.runtimeHome, path.join(p.dir, 'fake-bin', 'codex'), modos);
  const t = novaThread(p.carregado, { nome: 'codex vivo', modo: 'auto' }).thread;
  t.faseAtual = 'GO'; gravarThread(p.dir, t);
  const dir = dirThread(p.dir, t.id);
  const eventos = (): EventoLedger[] => lerLedger(dir);
  const trabalhar = (sessionId: string): void => { registrar(dir, t.id, 'claim_added', { claim: 'fixture-work', fase: 'GO',
    sessionId, fonte: 'ork sessions event', arquivo: 'fixture', alegacao: 'trabalho sintetico' }); };
  return {
    p, f, t, eventos,
    dosErros: () => eventos().filter(e => e.tipo === 'session_watcher_error'),
    despachar: () => {
      const r = rodarFase(p.carregado, t.id, { fase: 'GO', runtime: 'codex', model: 'modelo-SIMULADO', prompt: PROMPT });
      assert.ok(r.sessionId, 'despacho sem sessão');
      const rollout = path.join(f.runtimeHome, PASTA_DO_DIA, `rollout-${r.sessionId}.jsonl`);
      assert.equal(fs.statSync(path.dirname(rollout)).mode & 0o777, modos.pasta, 'modo da pasta do rollout');
      assert.equal(fs.statSync(rollout).mode & 0o777, modos.arquivo, 'modo do rollout');
      return r.sessionId!;
    },
    trabalhar,
    limpar: () => {
      const sessao = lerThread(p.dir, t.id).sessoes.at(-1), controlador = sessao?.controlador;
      if (sessao && controlador) {
        // Com a evidência, o turno simulado termina sozinho, e o encerramento não espera o prazo.
        trabalhar(sessao.sessionId);
        const launch = JSON.parse(fs.readFileSync(path.join(controlador, 'launch.json'), 'utf8'));
        try { encerrarController(controlador, launch.vinculo, launch.instancia, 8000); } catch { /* já terminal */ }
      }
      f.restaurar(); p.limpar();
    },
  };
}

/** Recusa no despacho: um erro da fonte, nenhum sensor e nenhum observador. */
function conferirRecusa(c: ReturnType<typeof cenario>, sessionId: string): EventoLedger {
  const tipos = c.eventos().map(e => e.tipo);
  assert.equal(tipos.includes('session_sensor_registered'), false, 'a fonte recusada não registra sensor');
  assert.equal(tipos.includes('session_watcher_started'), false, 'a fonte recusada não inicia observador');
  const erros = c.dosErros();
  assert.equal(erros.length, 1);
  assert.equal(erros[0].sessionId, sessionId);
  assert.equal(erros[0].origem, 'phase.dispatch');
  assert.equal(erros[0].motivo, 'runtime.unavailable');
  return erros[0];
}

test('RM131-FONTE privada: pasta do dia 0775 e rollout 0664 dentro de CODEX_HOME 0700 são aceitos', () => {
  const c = cenario('privada', { pasta: 0o775, arquivo: 0o664 });
  try {
    const sessionId = c.despachar();
    const registro = c.eventos().find(e => e.tipo === 'session_sensor_registered');
    assert.ok(registro, 'registro de sensor ausente: ' + JSON.stringify(c.dosErros().map(e => e.erro)));
    assert.equal(registro.sessionId, sessionId);
    assert.ok(c.eventos().some(e => e.tipo === 'session_watcher_started' && e.sessionId === sessionId), 'observador ausente');
    c.trabalhar(sessionId);
    esperarCondicao(() => c.eventos().some(e => e.tipo === 'phase_result'), 40000);
    const resultados = c.eventos().filter(e => e.tipo === 'phase_result');
    assert.equal(resultados.length, 1);
    assert.equal(resultados[0].sessionId, sessionId);
    assert.equal(resultados[0].classificacao, 'fase_concluida');
    assert.deepEqual(c.dosErros(), []);
  } finally { c.limpar(); }
});

test('RM131-FONTE exposta: a mesma escrita de grupo sem pasta privada acima é recusada', () => {
  const c = cenario('exposta', { pasta: 0o775, arquivo: 0o664 });
  // As pastas acima do rollout respondem 0755: o diretório temporário do teste é privado e não pode decidir o caso.
  const fsReal = require('node:fs') as typeof fs;
  const original = fsReal.lstatSync;
  const acima = new Set<string>();
  for (let atual = path.dirname(path.join(c.f.runtimeHome, PASTA_DO_DIA)); ; atual = path.dirname(atual)) {
    acima.add(atual);
    if (atual === path.dirname(atual)) break;
  }
  const lstat = mock.method(fsReal, 'lstatSync', (alvo: fs.PathLike, ...resto: unknown[]) => {
    const st = (original as (...args: unknown[]) => fs.Stats)(alvo, ...resto);
    if (st && acima.has(String(alvo)) && st.isDirectory()) st.mode = (st.mode & ~0o777) | 0o755;
    return st;
  });
  try {
    const erro = conferirRecusa(c, c.despachar());
    assert.ok(lstat.mock.callCount() > 0);
    // A base também recusa este caso, com o texto genérico: a causa é conferida em `motivo`.
    assert.ok(typeof erro.erro === 'string' && erro.erro);
  } finally { lstat.mock.restore(); c.limpar(); }
});

/** Escrita de outros: na pasta do rollout e, com a pasta fechada, no arquivo. */
const ABERTAS = [[{ pasta: 0o777, arquivo: 0o664 }, RECUSA_DA_PASTA], [{ pasta: 0o755, arquivo: 0o666 }, RECUSA_DO_ARQUIVO]] as const;

test('RM131-FONTE aberta: escrita para todos na pasta ou no arquivo é recusada, mesmo dentro de CODEX_HOME 0700', () => {
  for (const [modos] of ABERTAS) {
    const c = cenario('aberta', modos);
    try { conferirRecusa(c, c.despachar()); } finally { c.limpar(); }
  }
});

test('RM131-FONTE motivo: o erro diz a causa e a correção, sem caminho, e a batida grava a mesma causa', () => {
  for (const [modos, causa] of ABERTAS) {
    const c = cenario('motivo', modos);
    try {
      const sessionId = c.despachar();
      const erro = conferirRecusa(c, sessionId);
      assert.equal(erro.erro, causa);
      assert.match(String(erro.correcao), /chmod go-w/);
      assert.match(String(erro.correcao), /CODEX_HOME em 0700/);
      // No GO, o erro guarda o HEAD do despacho: sem sensor registrado, é ele que sustenta a prova por commit.
      assert.match(String(erro.head), /^[a-f0-9]{40}$/);
      assert.equal(reconciliarSessaoSemWatcher(c.p.carregado, c.t.id).estado, 'acompanhada');
      const daBatida = c.dosErros().at(-1)!;
      assert.equal(c.dosErros().length, 2);
      assert.equal(daBatida.origem, 'sessions.watch');
      assert.equal(daBatida.erro, causa);
      assert.equal(daBatida.transitorio, false);
      for (const e of [erro, daBatida]) for (const texto of [e.erro, e.correcao ?? '', e.categoria ?? ''])
        assert.doesNotMatch(String(texto), /(?:^|[\s'"`(])\/[^\s]/, 'caminho absoluto no diagnóstico');
    } finally { c.limpar(); }
  }
});
