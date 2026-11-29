/**
 * RM-063, acréscimo de 27/11/2026: o resumo periódico só oferece o merge do PR apto.
 * As seis fixtures são locais e a prova não consulta runtime, forja ou rede.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { commitar, dirTemporario, projetoTemporario } from './apoio';
import {
  ARQUIVO_DA_BATIDA, avaliarOfertaDeMerge, BatidaDaConducao, ItemDaBatida, pendentesDaUltimaBatida, PrAberto,
} from '../src/conducao-batida';
import { lerAutorizacao } from '../src/autorizacao-duravel';
import { resumirHitl, textoDoResumo } from '../src/hitl-resumo';
import { montarMonitor } from '../src/orquestracao';
import { comporPulse, varreduraDoPulse } from '../src/pulse';
import { bloqueiosDeMergeDaUltimaBatida, ehMergeInapto } from '../src/bloqueios-resumo-pr';
import { novaThread } from '../src/thread';
import { EventoLedger, RadarDeSessoes } from '../src/types';
import { exec } from '../src/util';
import { MOTIVOS_DO_BLOQUEIO } from '../src/varredura-acoes';

const AGORA = '2026-11-29T12:00:00.000Z';
const HEAD = 'a'.repeat(40);
const FIXTURE = path.resolve(__dirname, '../../test/fixtures/rm063-resumo-pr.json');

interface Caso {
  id: string;
  draft: boolean;
  checks: { nome: string; bucket: string }[];
  check: { veredito: string; head: string };
  motivo: string | null;
  detalhe: string;
}

const casos = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Caso[];

function eventosDoCheck(caso: Caso): EventoLedger[] {
  return [{
    tipo: 'phase_result', ts: AGORA, thread: `fixture-${caso.id}`, fase: 'CHECK', sessionId: `sessao-${caso.id}`, despachoEm: AGORA,
    classificacao: 'fase_concluida', ok: true, origem: 'sessions.watch', sensorResultId: 'c'.repeat(64),
    provaOrk: { ok: true, fonte: 'fixture hermética', veredito: caso.check.veredito, verify: { commit: caso.check.head } },
  } as EventoLedger];
}

function prDoCaso(caso: Caso, numero: number): PrAberto {
  return { numero, titulo: `fixture ${caso.id}`, branch: `ork/${caso.id}`, head: HEAD, base: 'main', rascunho: caso.draft,
    mergeable: 'MERGEABLE', estado: 'CLEAN', url: null };
}

test('RM-063: somente a fixture apta vira oferta de merge e as demais viram bloqueio do condutor', () => {
  const p = projetoTemporario('rm063-resumo-pr');
  try {
    const itens: ItemDaBatida[] = casos.map((caso, indice) => {
      const thread = novaThread(p.carregado, { nome: `resumo ${caso.id}`, modo: 'fast' }).thread;
      const pr = prDoCaso(caso, indice + 1);
      const avaliacao = avaliarOfertaDeMerge(pr, caso.checks, eventosDoCheck(caso));
      assert.equal('motivo' in avaliacao ? avaliacao.motivo : null, caso.motivo, caso.id);
      if (caso.motivo === null) assert.equal(avaliacao.estado, 'pronto', caso.id);
      else assert.match('detalhe' in avaliacao ? avaliacao.detalhe : '', new RegExp(caso.detalhe, 'i'), caso.id);
      return {
        acao: 'merge', thread: thread.id, fase: 'GO', resultado: avaliacao.estado === 'espera' ? 'espera' : 'dono',
        motivo: 'motivo' in avaliacao ? avaliacao.motivo : 'autorizacao.ausente',
        oQue: `mesclar o PR #${pr.numero}`, comando: `gh pr merge ${pr.numero}`,
        detalhe: 'detalhe' in avaliacao ? avaliacao.detalhe : `o PR #${pr.numero} está pronto`,
        evidencia: `fixture ${caso.id}`, desdeEm: AGORA, pr: pr.numero,
      };
    });

    const retrato: BatidaDaConducao = {
      contrato: 'ork.conducao-batida/v1', consultadoEm: AGORA, maquina: 'fixture',
      autorizacao: { valida: false, motivo: 'autorizacao.ausente', detalhe: null, por: null, ate: null, pode: [] },
      busca: null, forja: { ok: true, detalhe: 'fixture local' }, sentinela: false, feitas: [], pendentes: itens,
    };
    const monitor = path.join(p.dir, '.orkastery', 'monitor');
    fs.mkdirSync(monitor, { recursive: true });
    fs.writeFileSync(path.join(monitor, ARQUIVO_DA_BATIDA), JSON.stringify(retrato));

    const pendentes = pendentesDaUltimaBatida(p.dir, AGORA);
    const leitura = lerAutorizacao(p.dir, { projeto: p.carregado.manifesto.project.name, agora: new Date(AGORA) });
    const varredura = varreduraDoPulse(leitura, pendentes, []);
    assert.deepEqual(varredura.pendentes.map((x) => [x.thread, x.quemFaz]), [[itens[0].thread, 'dono']]);
    const bloqueios = bloqueiosDeMergeDaUltimaBatida(p.dir, AGORA);
    assert.deepEqual(bloqueios.map((x) => x.thread), itens.slice(1).map((x) => x.thread));
    const linked = dirTemporario('rm063-retrato-worktree');
    assert.equal(exec('git', ['worktree', 'add', '--detach', '-q', linked], p.dir).ok, true);
    try {
      assert.deepEqual(bloqueiosDeMergeDaUltimaBatida(linked, AGORA).map((x) => x.thread), itens.slice(1).map((x) => x.thread),
        'a linked worktree lê o retrato na raiz canônica');
    } finally { exec('git', ['worktree', 'remove', '--force', linked], p.dir); }
    for (const motivo of ['pr-bloqueado', 'pr-instavel', 'branch-nao-publicada']) {
      assert.equal(ehMergeInapto(motivo), false, `${motivo} continua com o dono`);
    }
    for (const motivo of ['checks-pendentes', 'estado-desconhecido', 'merge-sem-prova']) {
      assert.ok((MOTIVOS_DO_BLOQUEIO as readonly string[]).includes(motivo), `${motivo} permanece no vocabulário tipado`);
    }

    const radar: RadarDeSessoes = { consultadoEm: AGORA, atencaoMin: 30, runtimeConsultado: true, runtimeDetalhe: 'fixture',
      logsLidos: true, raiz: p.dir, sessoes: [], resumo: { total: 0, precisamDeHumano: 0, hitl: 0, abandonadas: 0, falhas: 0,
        trabalhando: 0, desconhecidas: 0, acimaDoLimite: 0, foraDoOrk: 0 } };
    const pulse = comporPulse(p.carregado, { radar, monitor: montarMonitor(p.carregado, { agora: AGORA, estados: new Map() }), batch: [], orfas: [],
      entregas: { estados: [], parados: bloqueios, doCondutor: { gates: new Set(), sessoes: new Set(), turnosEncerrados: new Set() }, prs: null },
      varredura });

    assert.deepEqual(pulse.precisaDeHumanoAgora.map((x) => x.thread), [itens[0].thread], 'só o PR apto conta para o dono');
    assert.equal(pulse.resumo.humanos, 1);
    assert.deepEqual(pulse.paradoNoCondutor?.map((x) => x.thread), itens.slice(1).map((x) => x.thread));
    for (const [indice, caso] of casos.slice(1).entries()) {
      assert.match(pulse.paradoNoCondutor?.[indice].proximoPasso ?? '', new RegExp(caso.detalhe, 'i'), caso.id);
    }

    const resumo = resumirHitl(pulse.precisaDeHumanoAgora, { quando: AGORA, paradosNoCondutor: pulse.paradoNoCondutor });
    const texto = textoDoResumo(resumo, { canal: 'telegram' });
    assert.match(texto, /^Esperando você: 1$/m);
    assert.match(texto, /parado no condutor.*rascunho/i);
    assert.doesNotMatch(texto, /mesclar o PR #2/);
  } finally { p.limpar(); }
});

test('RM-063: CHECK sem verify no resultado cobre bundle posterior e merge validado da base, nunca produto posterior', () => {
  const p = projetoTemporario('rm063-check-fluxo-real', true);
  try {
    const branch = 'ork/fluxo-real', thread = 'fixture-fluxo-real';
    assert.equal(exec('git', ['checkout', '-q', '-b', branch], p.dir).ok, true);
    const produto = commitar(p.dir, 'produto.txt', 'produto revisado\n', 'feat: produto revisado');
    const eventos: EventoLedger[] = [
      { tipo: 'verify_run', thread, ts: '2026-11-29T10:00:00.000Z', commit: produto, veredito: 'verdade sustentada', parcial: false } as EventoLedger,
      { tipo: 'phase_dispatch', thread, ts: '2026-11-29T10:01:00.000Z', fase: 'CHECK', sessionId: 'sessao-real',
        despachoEm: '2026-11-29T10:01:00.000Z' } as EventoLedger,
      { tipo: 'phase_result', thread, ts: '2026-11-29T10:03:00.000Z', fase: 'CHECK', sessionId: 'sessao-real',
        despachoEm: '2026-11-29T10:01:00.000Z', classificacao: 'fase_concluida', ok: true, origem: 'sessions.watch',
        sensorResultId: 'd'.repeat(64), provaOrk: { ok: true, veredito: 'PASSOU', verify: null } } as EventoLedger,
      { tipo: 'ci_bundle_prepared', thread, ts: '2026-11-29T10:04:00.000Z', arquivo: `.ork-ci/${thread}.json`, head: produto } as EventoLedger,
    ];
    const checks = [{ nome: 'ork-verify', bucket: 'pass' }];
    const oferta = (head: string) => avaliarOfertaDeMerge({ numero: 7, branch, head, base: 'main', rascunho: false,
      mergeable: 'MERGEABLE', estado: 'CLEAN' }, checks, eventos, { raiz: p.dir, thread, remoto: 'origin' });

    const bundle = commitar(p.dir, `.ork-ci/${thread}.json`, '{"schema":"fixture"}\n', `ci(${thread}): bundle`);
    assert.equal(oferta(bundle).estado, 'pronto', 'o bundle da própria thread não invalida o CHECK');
    assert.equal(exec('git', ['checkout', '-q', 'main'], p.dir).ok, true);
    commitar(p.dir, 'base.txt', 'mudança da base\n', 'feat: base');
    assert.equal(exec('git', ['checkout', '-q', branch], p.dir).ok, true);
    assert.equal(exec('git', ['merge', '--no-ff', '-q', '-m', `Merge da origin/main na ${branch}`, 'main'], p.dir).ok, true);
    const comBase = exec('git', ['rev-parse', 'HEAD'], p.dir).stdout.trim();
    assert.equal(oferta(comBase).estado, 'pronto', 'o merge validado da base não invalida o CHECK');
    const mudouProduto = commitar(p.dir, 'produto.txt', 'produto mudou depois do CHECK\n', 'feat: produto posterior');
    assert.deepEqual(oferta(mudouProduto), { estado: 'dono', motivo: 'check-pendente',
      detalhe: `o CHECK aprovou outro HEAD (${produto.slice(0, 8)}); o PR #7 está em ${mudouProduto.slice(0, 8)}` });
  } finally { p.limpar(); }
});
