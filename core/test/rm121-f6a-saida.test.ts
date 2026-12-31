/**
 * RM-121 F6a: o que o GOAL recebe das obrigatórias do time, pelo despacho do produto. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a
 * casa do usuário. O runtime é falso.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { lerLedger } from '../src/ledger';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { ARQUIVO_DOS_DESTINOS } from '../src/team-destination';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import type { Fase, Modo, Thread } from '../src/types';
import type { RuntimeFalso } from './apoio';
import { CasaDaLeitura, ITEM, comCasaDaLeitura } from './apoio-leitura-do-time';
import { aprovarSimulado, comCredencialSimulada } from './hitl-simulado';

const COMECO = '===== REGRAS OBRIGATÓRIAS DO TIME: INÍCIO =====', FIM = '===== REGRAS OBRIGATÓRIAS DO TIME: FIM =====';
const PEDIDO = 'Faça o que o item pede.';

const sha256 = (texto: string): string => createHash('sha256').update(texto, 'utf8').digest('hex');
const eventos = ({ projeto }: CasaDaLeitura, id: string, tipo: string) => lerLedger(dirThread(projeto.dir, id)).filter((e) => e.tipo === tipo);
const chamadas = ({ times }: CasaDaLeitura): number => times[0].orkmind.chamadas().length;
const criar = ({ projeto }: CasaDaLeitura, nome: string, modo: Modo, roadmap?: string): Thread =>
  novaThread(projeto.carregado, { nome, modo, ...(roadmap ? { roadmap } : {}) }).thread;
const rodar = ({ projeto }: CasaDaLeitura, id: string, fase: Fase, opcoes: Partial<OpcoesRun> = {}): ResultadoRun =>
  comCredencialSimulada(() => rodarFase(projeto.carregado, id, { fase, prompt: PEDIDO, ...opcoes }));

/** Faz o runtime falso guardar o texto que recebeu e devolve quem o lê. */
function guardandoOPrompt({ dir }: RuntimeFalso): () => string {
  const claude = path.join(dir, 'claude'), recebido = path.join(dir, 'prompt-recebido');
  fs.renameSync(claude, path.join(dir, 'claude-do-apoio'));
  fs.writeFileSync(claude, `#!/bin/sh\nif [ "$1" = "--bg" ]; then printf '%s' "$2" > "$ORK_STUB_DIR/prompt-recebido"; fi\nexec "$ORK_STUB_DIR/claude-do-apoio" "$@"\n`, { mode: 0o755 });
  return () => fs.readFileSync(recebido, 'utf8');
}

test('RM121F6A-SAIDA goal: o GOAL de um item recebe a obrigatória do time em #Classic, #Maestro e #Auto, inteira, com a origem e o link', () => comCasaDaLeitura((casa) => {
  const link = 'https://docs.example.com/regra', conteudo = `Todo serviço novo tem um dono.\n\nDocumentação: ${link}\nO dono responde pelo serviço.`;
  casa.aprovar(casa.times[0], '2026-12-30T10:00:00Z', { title: 'Dono do serviço', content: conteudo });

  casa.noProcesso((runtime) => {
    const recebido = guardandoOPrompt(runtime);
    for (const [i, modo] of (['classic', 'maestro', 'auto'] as const).entries()) {
      const { id } = criar(casa, `goal ${modo}`, modo, ITEM);
      runtime.proximaSessao(`${String(i + 1).repeat(8)}-2222-3333-4444-555555555555`);
      const antes = chamadas(casa), r = rodar(casa, id, 'GOAL');
      assert.equal(r.bloqueado, false, r.erro);
      assert.ok(r.sessionId, modo);
      assert.equal(chamadas(casa), antes + 1, `${modo}: um pedido por despacho`);

      const prompt = recebido(), linhas = prompt.split('\n');
      // O bloco fica no fim, depois de uma linha vazia, e só existe um.
      assert.ok(linhas.includes(PEDIDO), modo);
      assert.deepEqual([linhas.filter((l) => l === COMECO).length, linhas.filter((l) => l === FIM).length], [1, 1]);
      assert.equal(linhas[linhas.indexOf(COMECO) - 1], '');
      assert.deepEqual(linhas.slice(linhas.indexOf(COMECO)), [
        COMECO,
        'O time aprovou estas regras. Siga cada uma. Registre no GOAL como ela se aplica e cite a documentação, sem copiar o texto.',
        '',
        'Regra obrigatória 1 de 1',
        '│ Título: Dono do serviço',
        '│ Origem: time',
        '│ Contexto: componente, componente-exemplo',
        '│ Camadas: engenharia (plataforma, plataforma-exemplo)',
        `│ Documentação: ${link}`,
        '│ ',
        ...conteudo.split('\n').map((l) => `│ ${l}`),
        FIM,
        '',
      ], modo);

      // O texto que o runtime recebeu é o do arquivo e o do ledger.
      assert.equal(fs.readFileSync(r.promptPath, 'utf8'), prompt);
      assert.equal(r.promptSha256, sha256(prompt));
      for (const tipo of ['phase_prompt_recorded', 'phase_dispatch', 'memory_team_read']) {
        assert.deepEqual(eventos(casa, id, tipo).map((e) => e.promptSha256), [sha256(prompt)], `${modo}: ${tipo}`);
      }
      assert.deepEqual(r.obrigatoriasDoTime, { times: 1, obrigatorias: 1, deOutraPessoa: 1, naoCouberam: 0, naoConferem: 0, comSegredo: 0,
        motivos: [], guardada: true });
    }
  });
}));

test('RM121F6A-SAIDA fora: #Fast, as outras fases, o GOAL sem item e o GOAL à espera de aprovação não chamam o orkmind, e o prompt é o de sempre', () => comCasaDaLeitura((casa) => {
  casa.aprovar(casa.times[0], '2026-12-30T10:00:00Z');
  const destinos = path.join(path.dirname(casa.time), ARQUIVO_DOS_DESTINOS);
  /** O ensaio nesta máquina e na mesma máquina sem o Time configurado. */
  const comESem = (id: string, fase: Fase): { com: string; sem: string } => {
    const texto = (): string => {
      const r = rodar(casa, id, fase, { dryRun: true });
      assert.equal(r.bloqueado, false, `${fase}: ${r.erro}`);
      assert.equal(r.promptSha256, sha256(fs.readFileSync(r.promptPath, 'utf8')));
      return fs.readFileSync(r.promptPath, 'utf8');
    };
    const com = texto(), guardado = `${destinos}.guardado`;
    fs.renameSync(destinos, guardado);
    try { return { com, sem: texto() }; } finally { fs.renameSync(guardado, destinos); }
  };

  casa.noProcesso(() => {
    // O par que passa: o GOAL de item em #Auto chama, e o prompt muda.
    const doItem = comESem(casa.thread.id, 'GOAL');
    assert.equal(chamadas(casa), 1);
    assert.ok(doItem.com.startsWith(doItem.sem) && doItem.com.includes(COMECO) && !doItem.sem.includes(COMECO));

    const semItem = criar(casa, 'sem item nenhum', 'auto'), fast = criar(casa, 'em fast', 'fast', ITEM);
    // #Fast só tem GO. Com um GOAL nos blocos gravados, o que decide é o modo.
    const fastComGoal = lerThread(casa.projeto.dir, criar(casa, 'fast com goal', 'fast', ITEM).id);
    fastComGoal.blocos = [{ ...fastComGoal.blocos[0], fases: ['GOAL', 'GO'] }];
    gravarThread(casa.projeto.dir, fastComGoal);
    const casos: [string, Fase][] = [[fastComGoal.id, 'GOAL'], [fast.id, 'GO'], [semItem.id, 'GOAL'],
      ...(['PLAN', 'GO', 'CHECK', 'SHIP', 'MASTER'] as const).map((fase): [string, Fase] => [casa.thread.id, fase])];
    for (const [id, fase] of casos) {
      const { com, sem } = comESem(id, fase);
      assert.equal(com, sem, `${id} ${fase}`);
      assert.equal(chamadas(casa), 1, `${id} ${fase}: o orkmind não é chamado`);
    }
    // A mesma thread passa a pedir quando tem o item.
    gravarThread(casa.projeto.dir, { ...lerThread(casa.projeto.dir, semItem.id), roadmap: ITEM });
    assert.ok(comESem(semItem.id, 'GOAL').com.includes(COMECO));
    assert.equal(chamadas(casa), 2);

    // No despacho de verdade em #Fast, nada é lido nem registrado.
    const real = rodar(casa, fastComGoal.id, 'GOAL');
    assert.equal(real.bloqueado, false, real.erro);
    assert.equal(real.obrigatoriasDoTime, undefined);
    assert.deepEqual(eventos(casa, fastComGoal.id, 'memory_team_read'), []);
    assert.equal(chamadas(casa), 2);
  });

  // Um GOAL que vem depois de uma pausa: sem a aprovação ele é recusado, e o time não é lido à toa.
  casa.noProcesso(() => {
    const t = lerThread(casa.projeto.dir, criar(casa, 'goal depois da pausa', 'auto', ITEM).id), [bloco] = t.blocos;
    t.blocos = [{ ...bloco, fases: ['PLAN'], pausa: true, pausaSobre: 'plano' }, { ...bloco, fases: ['GOAL'], pausa: false }];
    gravarThread(casa.projeto.dir, t);
    for (const dryRun of [true, false]) {
      const r = rodar(casa, t.id, 'GOAL', { dryRun });
      assert.deepEqual([r.motivo, r.promptSha256, r.obrigatoriasDoTime], ['human.pending', '', undefined]);
    }
    assert.equal(chamadas(casa), 2);
    aprovarSimulado(casa.projeto.dir, t.id, 'PLAN');
    const r = rodar(casa, t.id, 'GOAL', { dryRun: true });
    assert.equal(r.bloqueado, false, r.erro);
    assert.equal(chamadas(casa), 3);
    assert.equal(r.obrigatoriasDoTime?.obrigatorias, 1);
  });
}));
