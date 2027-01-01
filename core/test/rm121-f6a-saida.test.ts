/**
 * RM-121 F6a: o que o GOAL recebe das obrigatórias do time, pelo despacho do produto. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a
 * casa do usuário. O runtime é falso.
 */
import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { digest } from '../src/company-brain-contract';
import { main } from '../src/index';
import { lerLedger } from '../src/ledger';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { ARQUIVO_DOS_DESTINOS } from '../src/team-destination';
import { hashDoPedido } from '../src/team-identity-contract';
import type { PedidoLido } from '../src/team-review-contract';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import type { Fase, Modo, Thread } from '../src/types';
import { RuntimeFalso, ajustarManifesto } from './apoio';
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

/** O `ork` de verdade, neste processo. Roda dentro de `noProcesso`. Devolve a saída e o código. */
function orkAqui({ projeto }: CasaDaLeitura, args: string[], ambiente: Record<string, string> = {}): { codigo: number; linhas: string[] } {
  const cwd = process.cwd(), lingua = { LC_ALL: 'pt_BR.UTF-8', ...ambiente }, antes = process.env.LC_ALL, linhas: string[] = [];
  const guardar = (texto: unknown = ''): void => { linhas.push(...String(texto).split('\n')); };
  const saidas = [mock.method(console, 'log', guardar), mock.method(console, 'error', guardar)];
  try {
    process.chdir(projeto.dir);
    Object.assign(process.env, lingua);
    return { codigo: comCredencialSimulada(() => main(args)), linhas };
  } finally {
    process.chdir(cwd);
    if (antes === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = antes;
    for (const saida of saidas) saida.mock.restore();
  }
}
const phaseRun = (casa: CasaDaLeitura, args: string[], ambiente?: Record<string, string>) => orkAqui(casa, ['phase', 'run', ...args], ambiente);

test('RM121F6A-SAIDA foradoar: com o Time fora do ar, a recusar ou mal configurado, a sessão abre com a memória local, e o motivo sai no prompt, na saída e no ledger', () => comCasaDaLeitura((casa) => {
  const { projeto, times: [time] } = casa, { orkmind } = time, DECISAO = 'Decisão local que o GOAL sempre recebe.';
  const destinos = path.join(path.dirname(casa.time), ARQUIVO_DOS_DESTINOS), bons = fs.readFileSync(destinos), interno = `/caminho/${randomUUID()}`;
  casa.aprovar(time, '2026-12-30T10:00:00Z', { title: 'Regra do time', content: 'O texto da regra.' });
  ajustarManifesto(projeto, /max_parallel_threads: \d+/, 'max_parallel_threads: 99');
  // O módulo que a leitura chama. Trocado aqui, ele vale para o comando inteiro.
  const transporte = require('../src/team-transport') as typeof import('../src/team-transport'), enviar = transporte.enviarAoOrkmind;
  const comEnvio = (trocado: typeof enviar) => () => { const m = mock.method(transporte, 'enviarAoOrkmind', trocado); return () => m.mock.restore(); };
  const reagindo = (reacao: Parameters<typeof orkmind.reagir>[0]['padrao']) => () => {
    orkmind.reagir({ padrao: reacao });
    return () => orkmind.reagir({ padrao: { faz: 'atende' } });
  };
  const nova = (nome: string): string => {
    const thread = criar(casa, nome, 'auto', ITEM);
    thread.decisoes = [{ id: 'D1', texto: DECISAO, locked: true, decididaEm: '2026-12-30T09:00:00.000Z', decididaPor: 'dono' }];
    gravarThread(projeto.dir, thread);
    return thread.id;
  };
  const promptDe = (linhas: string[]): string => fs.readFileSync(/: (.+)$/.exec(linhas.find((l) => /^ {2}prompt +: /.test(l))!)![1], 'utf8');
  const doTime = (linhas: string[]): string[] => linhas.filter((l) => /obrigat|Detalhe por time|mandatory|Details per team|resultado desta leitura/i.test(l));

  // O motivo, o que a saída diz dele e o que muda. Cada um desfaz o que mudou.
  const CASOS: [string, string, string, () => () => void][] = [
    ['orkmind ausente', 'memory.transport.unavailable', 'o `orkmind` não foi encontrado ou não abriu. ' +
      'Próxima ação: instale o `orkmind` ou informe o caminho com `ork memory time configurar --orkmind`.', () => {
      fs.renameSync(orkmind.caminho, `${orkmind.caminho}.fora`);
      return () => fs.renameSync(`${orkmind.caminho}.fora`, orkmind.caminho);
    }],
    ['sem resposta', 'memory.transport.timeout', 'o `orkmind` não respondeu no prazo. Próxima ação: confira a rede até a instância e repita.', () => {
      const desfazer = [reagindo({ faz: 'cala' })(), comEnvio((bytes, destino, opcoes) => enviar(bytes, destino, { ...opcoes, prazoMs: 300 }))()];
      return () => { for (const f of desfazer) f(); };
    }],
    ['recusa', 'memory.instance.motivo-novo', 'a instância recusou o pedido. ' +
      'Próxima ação: peça ao operador do time que confira o cadastro da pessoa e da máquina.', reagindo({ faz: 'recusa', motivo: 'memory.instance.motivo-novo' })],
    ['banco fora do ar', 'memory.instance.unavailable', 'a conexão com o banco do time falhou. ' +
      'Próxima ação: confira a rede até a instância e repita; se continuar, avise o operador do time.',
      reagindo({ faz: 'recusa', motivo: 'memory.instance.unavailable' })],
    ['resposta inválida', 'memory.transport.invalid', 'a resposta do `orkmind` está fora do formato. ' +
      'Próxima ação: atualize o `orkmind` desta máquina e repita.', reagindo({ faz: 'responde', texto: 'nada disso\n', codigo: 0 })],
    ['erro não previsto', 'memory.list.unexpected', 'o `ork` teve um erro que não previu ao ler as obrigatórias do time. ' +
      'Próxima ação: rode `ork memory status --sondar`; se o erro continuar, abra uma issue no repositório do `ork`, sem o nome do time nem o texto de uma memória.',
      comEnvio(() => { throw new Error(`EIO: i/o error, open '${interno}'`); })],
    ['destinos danificados', 'memory.destination.invalid', 'o destino ou o arquivo `time-destinos.json` não está no formato aceito. ' +
      'Próxima ação: confira os identificadores e o nome do segredo; o `orkmind` precisa ser o caminho absoluto de um executável, e o arquivo, seu, em 0600 e sem link simbólico.', () => {
      fs.writeFileSync(destinos, '{');
      return () => fs.writeFileSync(destinos, bons);
    }],
  ];
  casa.noProcesso((runtime) => {
    for (const [i, [nome, motivo, texto, preparar]] of CASOS.entries()) {
      const id = nova(`fora ${i + 1}`), semTime = motivo === 'memory.destination.invalid', desfazer = preparar();
      const oQue = semTime ? 'As regras obrigatórias do time não foram lidas' : 'As regras obrigatórias de 1 time não foram lidas';
      const esperadas = ['  obrigatórias   : nenhuma regra do time no prompt', `  ${oQue} (${motivo}): ${texto}`, '  Detalhe por time: `ork memory status`'];
      try {
        // O ensaio diz o mesmo e não grava evento. Com `--json`, os dois continuam em texto.
        const ensaio = phaseRun(casa, [id, 'GOAL', '--prompt', PEDIDO, '--dry-run', ...(i % 2 ? ['--json'] : [])]);
        assert.deepEqual([ensaio.codigo, ensaio.linhas[0], doTime(ensaio.linhas)], [0, 'Simulacao (--dry-run), nada foi despachado.', esperadas], nome);
        assert.deepEqual(eventos(casa, id, 'memory_team_read'), [], nome);

        const antes = runtime.chamadas().length;
        runtime.proximaSessao(`${String(i + 1).repeat(8)}-2222-3333-4444-555555555555`);
        const real = phaseRun(casa, [id, 'GOAL', '--prompt', PEDIDO, ...(i % 2 ? ['--json'] : [])]);
        assert.deepEqual([real.codigo, real.linhas[0], doTime(real.linhas)], [0, 'Fase GOAL despachada como background agent.', esperadas], nome);
        assert.equal(runtime.chamadas().length, antes + 1, `${nome}: a sessão abre`);

        const prompt = promptDe(real.linhas);
        assert.equal(prompt, promptDe(ensaio.linhas), nome);
        assert.ok(prompt.includes(DECISAO) && !prompt.includes('Regra do time'), `${nome}: só a memória local`);
        assert.equal(prompt.split('\n').filter((l) => l.startsWith(`${oQue} (${motivo}): `)).length, 1, nome);
        assert.deepEqual(eventos(casa, id, 'memory_team_read').map((e) => [e.promptSha256, e.obrigatorias, e.motivos]),
          [[sha256(prompt), 0, [{ motivo, times: semTime ? 0 : 1 }]]], nome);
        assert.ok(![...real.linhas, ...ensaio.linhas].some((l) => l.includes(interno) || l.includes('time-exemplo')), nome);
      } finally { desfazer(); }
    }

    // O par que passa: com o Time de volta, a regra entra, e a saída diz de quem ela é.
    const id = nova('de volta'), ensaiar = (ambiente = {}) => phaseRun(casa, [id, 'GOAL', '--prompt', PEDIDO, '--dry-run'], ambiente);
    const bom = ensaiar(), contagem = '  obrigatórias   : 1 regra do time no prompt, 1 enviada por outra pessoa';
    assert.deepEqual([bom.codigo, doTime(bom.linhas)], [0, [contagem, '  Detalhe por time: `ork memory status`']]);
    assert.ok(promptDe(bom.linhas).includes('│ Título: Regra do time') && promptDe(bom.linhas).includes(DECISAO));
    // A saída segue a língua de quem roda. O prompt segue a do projeto.
    const en = ensaiar({ LC_ALL: 'en_US.UTF-8' });
    assert.deepEqual(doTime(en.linhas), ['  mandatory      : 1 team rule in the prompt, 1 submitted by another person', '  Details per team: `ork memory status`']);
    assert.equal(promptDe(en.linhas), promptDe(bom.linhas));

    // Em inglês, a falha do banco também tem mensagem e ação próprias.
    const religar = reagindo({ faz: 'recusa', motivo: 'memory.instance.unavailable' })();
    assert.deepEqual(doTime(ensaiar({ LC_ALL: 'en_US.UTF-8' }).linhas), ['  mandatory      : no team rules in the prompt',
      '  The mandatory rules of 1 team were not read (memory.instance.unavailable): the connection to the team database failed. ' +
      'Next action: check the network path to the instance and try again; if it keeps failing, tell the team operator.', '  Details per team: `ork memory status`']);
    religar();

    // Só a gravação do resultado falha: uma pasta com o nome do arquivo impede a troca.
    const { tenantId, timeId } = time.destino, guardado = path.join(casa.time, `leitura-${digest([tenantId, timeId]).slice(0, 32)}.json`);
    fs.rmSync(guardado);
    fs.mkdirSync(path.join(guardado, 'dentro'), { recursive: true });
    const semGravar = ensaiar();
    assert.deepEqual([semGravar.codigo, doTime(semGravar.linhas)], [0, [contagem,
      '  O resultado desta leitura não foi gravado nesta máquina, e o `ork memory status` pode mostrar uma leitura anterior.']]);
    assert.equal(promptDe(semGravar.linhas), promptDe(bom.linhas));
    fs.rmSync(guardado, { recursive: true });

    // O que ficou fora sai com a quantidade: duas não cabem, uma não confere e uma tem segredo.
    for (const hora of [11, 12, 13, 14]) casa.aprovar(time, `2026-12-30T${hora}:00:00Z`, { content: 'x'.repeat(15_000) });
    casa.aprovar(time, '2026-12-30T15:00:00Z', { content: `${['sen', 'ha'].join('')}: "${'v4l0r'.repeat(4)}"` });
    const trocada = hashDoPedido(casa.aprovar(time, '2026-12-30T16:00:00Z').request), estado = orkmind.estado();
    orkmind.gravarEstado({ ...estado, decisions: estado.decisions.map((d) =>
      (d.request_hash === trocada ? { ...d, evidence: { ...d.evidence!, sha256: '0'.repeat(64) } } : d)) });
    const [quantas, naoCouberam, naoConfere, comSegredo, detalhe, ...resto] = doTime(ensaiar().linhas);
    assert.equal(quantas, '  obrigatórias   : 3 regras do time no prompt, 3 enviadas por outras pessoas');
    assert.equal(naoCouberam, '  2 regras obrigatórias do time não couberam no prompt e ficaram fora.');
    assert.match(naoConfere, /^ {2}1 regra obrigatória do time ficou fora \(memory\.list\.item-mismatch\): .+\. Próxima ação: .+\.$/);
    assert.match(comSegredo, /^ {2}1 regra obrigatória do time ficou fora \(memory\.list\.item-secret\): .+\. Próxima ação: .+\.$/);
    assert.deepEqual([detalhe, resto], ['  Detalhe por time: `ork memory status`', []]);
  });
}));

/** O `orkmind` do time com defeito: a lista dele traz também estes itens, contados no total. Devolve quem o conserta. */
function comDefeito({ destino: { orkmind } }: CasaDaLeitura['times'][number], itens: PedidoLido[]): () => void {
  const certo = `${orkmind}.certo`;
  fs.renameSync(orkmind, certo);
  fs.writeFileSync(orkmind, `#!${process.execPath}
const r = require('child_process').spawnSync(${JSON.stringify(certo)}, process.argv.slice(2), { input: require('fs').readFileSync(0), encoding: 'utf8' });
const resposta = JSON.parse(r.stdout), itens = ${JSON.stringify(itens)};
resposta.items.push(...itens);
resposta.total += itens.length;
require('fs').writeFileSync(1, JSON.stringify(resposta) + '\\n');
process.exit(r.status);
`, { mode: 0o755 });
  return () => fs.renameSync(certo, orkmind);
}

test('RM121F6A-SAIDA aprovada: o pedido aguardando ou recusado não chega ao GOAL, nem quando a instância o devolve na lista, e aprovado ele entra', () => comCasaDaLeitura((casa) => {
  const { projeto, times: [time] } = casa, TEXTOS = ['Título que aguarda', 'Conteúdo que aguarda'];
  ajustarManifesto(projeto, /max_parallel_threads: \d+/, 'max_parallel_threads: 99');
  const memoria = casa.memoria(time, '2026-12-30T10:00:00Z', { title: TEXTOS[0], content: `${TEXTOS[1]}.` });
  const { request, received_at, decision } = memoria, request_hash = hashDoPedido(request), vazio = time.orkmind.estado();
  const pedido = { request_hash, received_at, request }, recusa = { ...decision!, reason: 'Falta o dono da regra.', evidence: null };
  const aguardando = { ...memoria, status: 'pending', decision: null } as PedidoLido, recusado = { ...memoria, status: 'refused', decision: recusa } as PedidoLido;
  const estados = {
    aguardando: { ...vazio, requests: [pedido] },
    recusado: { ...vazio, requests: [pedido], decisions: [{ request_hash, ...recusa }] },
    aprovado: { ...vazio, requests: [pedido], decisions: [{ request_hash, ...decision! }], memories: [{ request_hash, record: request.payload }] },
  };
  const ork = (...args: string[]): string => {
    const r = orkAqui(casa, args);
    assert.equal(r.codigo, 0, r.linhas.join('\n'));
    return r.linhas.join('\n');
  };

  casa.noProcesso((runtime) => {
    // O estado do pedido na instância, o que ela devolve a mais, e quantas entram e não conferem.
    const CASOS: [string, keyof typeof estados, PedidoLido[], number, number][] = [
      ['aguardando', 'aguardando', [], 0, 0], ['recusado', 'recusado', [], 0, 0],
      ['aguardando, com defeito', 'aguardando', [aguardando], 0, 1], ['recusado, com defeito', 'recusado', [recusado], 0, 1],
      ['aprovado', 'aprovado', [], 1, 0],
    ];
    for (const [i, [nome, estado, aMais, entram, naoConferem]] of CASOS.entries()) {
      time.orkmind.gravarEstado(estados[estado]);
      const consertar = aMais.length > 0 ? comDefeito(time, aMais) : () => {};
      try {
        const { id } = criar(casa, `aprovada ${i + 1}`, 'auto', ITEM), antes = runtime.chamadas().length;
        runtime.proximaSessao(`${String(i + 1).repeat(8)}-2222-3333-4444-555555555555`);
        const saida = ork('phase', 'run', id, 'GOAL', '--prompt', PEDIDO);
        assert.equal(runtime.chamadas().length, antes + 1, `${nome}: a sessão abre`);
        const [evento, ...outros] = eventos(casa, id, 'memory_team_read');
        assert.deepEqual([outros, evento.obrigatorias, evento.naoConferem, evento.motivos], [[], entram, naoConferem, []], nome);
        const prompt = fs.readFileSync(/^ {2}prompt +: (.+)$/m.exec(saida)![1], 'utf8');
        assert.equal(evento.promptSha256, sha256(prompt));
        assert.deepEqual(TEXTOS.map((t) => prompt.includes(t)), Array(2).fill(entram === 1), nome);
        assert.equal(prompt.includes('memory.list.item-mismatch'), naoConferem === 1, nome);

        const situacao = JSON.parse(ork('memory', 'status', '--json')) as { time: { times: { ultimaLeitura: Record<string, unknown> }[] } };
        const { total, entraram, naoConferem: fora } = situacao.time.times[0].ultimaLeitura;
        assert.deepEqual([total, entraram, fora], [entram + naoConferem, entram, naoConferem], nome);
        // Só o prompt do aprovado traz o texto. O resto nunca o repete.
        const ledger = fs.readFileSync(path.join(dirThread(projeto.dir, id), 'ledger.jsonl'), 'utf8');
        for (const texto of [saida, ledger, JSON.stringify(situacao), ork('memory', 'status'), ork('memory', 'status', '--sondar')]) {
          assert.deepEqual([...TEXTOS, recusa.reason].filter((t) => texto.includes(t)), [], nome);
        }
      } finally { consertar(); }
    }
  });
}));
