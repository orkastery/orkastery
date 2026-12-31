/**
 * RM-121 F6a: onde o `ork` diz o que veio do time e o que faltou. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a
 * casa do usuário. O runtime é falso.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import { caminhoLedger, lerLedger } from '../src/ledger';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { hashDoPedido } from '../src/team-identity-contract';
import { dirThread, novaThread } from '../src/thread';
import { AUTOR, DA_CASA, ITEM, REVISOR, comCasaDaLeitura } from './apoio-leitura-do-time';

const DOIS = ['outro-time', 'time-exemplo'];

test('RM121F6A-AVISOS ledger: cada GOAL que lê o time grava um evento com quantidades, hashes e motivos, sem dizer o que a memória traz nem de quem é', () => comCasaDaLeitura((casa) => {
  const { projeto, times } = casa, [outro, exemplo] = times;
  const ids: string[] = [];
  /** Um GOAL de uma thread nova do item, com os eventos da leitura no ledger dela. */
  const goal = (runtime: { proximaSessao(id: string): void }, opcoes: Partial<OpcoesRun> = {}): { r: ResultadoRun; lidos: Record<string, unknown>[] } => {
    const { id } = novaThread(projeto.carregado, { nome: `ledger ${ids.length + 1}`, modo: 'auto', roadmap: ITEM }).thread;
    ids.push(id);
    runtime.proximaSessao(`${String(ids.length).repeat(8)}-2222-3333-4444-555555555555`);
    const r = rodarFase(projeto.carregado, id, { fase: 'GOAL', prompt: 'Faça o que o item pede.', ...opcoes });
    assert.equal(r.bloqueado, false, r.erro);
    const lidos = lerLedger(dirThread(projeto.dir, id)).filter((e) => e.tipo === 'memory_team_read');
    return { r, lidos: lidos.map(({ ts: _ts, eventId: _id, thread, tipo: _tipo, ...dados }) => { assert.equal(thread, id); return dados; }) };
  };
  const doPrompt = (r: ResultadoRun) => ({ fase: 'GOAL', slug: r.slug, promptSha256: r.promptSha256 });
  const nada = { obrigatorias: 0, deOutraPessoa: 0, naoCouberam: 0, naoConferem: 0, comSegredo: 0 };

  // As sessões dos GOALs ficam abertas, e o limite de threads do projeto não é o assunto daqui.
  projeto.carregado.manifesto.concurrency.max_parallel_threads = 10;
  casa.noProcesso((runtime) => {
    // Nenhuma obrigatória aprovada: o evento diz zero.
    const vazio = goal(runtime);
    assert.deepEqual(vazio.lidos, [{ ...doPrompt(vazio.r), times: 2, ...nada, hashes: [], motivos: [] }]);

    // Uma da própria pessoa, duas de outra, uma com segredo e uma cuja evidência não confere.
    const segredo = 'v4l0r'.repeat(4);
    const minha = casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'Título da minha', content: 'Conteúdo da minha.' }, DA_CASA);
    const nova = casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'Título da nova', content: 'Conteúdo da nova.' });
    const antiga = casa.aprovar(exemplo, '2026-12-30T09:30:00Z', { title: 'Título da antiga', content: 'Conteúdo da antiga.' });
    casa.aprovar(exemplo, '2026-12-30T12:00:00Z', { title: 'Título da suspeita', content: `${['sen', 'ha'].join('')}: "${segredo}"` });
    const trocada = casa.aprovar(exemplo, '2026-12-30T13:00:00Z', { title: 'Título da trocada', content: 'Conteúdo da trocada.' });
    const estado = exemplo.orkmind.estado();
    exemplo.orkmind.gravarEstado({ ...estado, decisions: estado.decisions.map((d) =>
      (d.request_hash === hashDoPedido(trocada.request) ? { ...d, evidence: { ...d.evidence!, sha256: '0'.repeat(64) } } : d)) });
    const quantas = { times: 2, obrigatorias: 3, deOutraPessoa: 2, naoCouberam: 0, naoConferem: 1, comSegredo: 1 };

    const cheio = goal(runtime);
    assert.deepEqual(cheio.lidos, [{ ...doPrompt(cheio.r), ...quantas, hashes: [nova, minha, antiga].map((m) => hashDoPedido(m.request)), motivos: [] }]);
    assert.deepEqual(cheio.r.obrigatoriasDoTime, { ...quantas, motivos: [], guardada: true });

    // O ensaio lê e diz o mesmo, sem evento nenhum.
    const ensaio = goal(runtime, { dryRun: true });
    assert.deepEqual(ensaio.lidos, []);
    assert.deepEqual(ensaio.r.obrigatoriasDoTime, cheio.r.obrigatoriasDoTime);

    // Um time recusa, e o outro é lido.
    exemplo.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
    const umFalta = goal(runtime);
    assert.deepEqual(umFalta.lidos, [{ ...doPrompt(umFalta.r), ...nada, times: 2, obrigatorias: 1, deOutraPessoa: 1, hashes: [hashDoPedido(nova.request)],
      motivos: [{ motivo: 'memory.access.forbidden', times: 1 }] }]);

    // A mesma falta nos dois times é um motivo só, com a quantidade.
    outro.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
    const semNada = goal(runtime);
    assert.deepEqual(semNada.lidos, [{ ...doPrompt(semNada.r), ...nada, times: 2, hashes: [], motivos: [{ motivo: 'memory.access.forbidden', times: 2 }] }]);

    // Nada do que a memória traz, nem de quem é, está no arquivo inteiro do ledger de nenhum dos GOALs.
    const proibidos = [segredo, 'Título da', 'Conteúdo da', AUTOR, REVISOR, DA_CASA, casa.maquina.machineId,
      ...times.flatMap(({ destino, conexao }) => [destino.tenantId, destino.timeId, destino.inscricaoId, destino.orkmind, conexao])];
    for (const id of ids) {
      const ledger = fs.readFileSync(caminhoLedger(dirThread(projeto.dir, id)), 'utf8');
      assert.deepEqual(proibidos.filter((texto) => ledger.includes(texto)), [], id);
    }
    // A busca acha o que procura: os títulos estão no prompt.
    assert.ok(fs.readFileSync(cheio.r.promptPath, 'utf8').includes('Título da nova'));
  });
}, DOIS));
