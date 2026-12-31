/**
 * RM-121 F6a: onde o `ork` diz o que veio do time e o que faltou. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a
 * casa do usuário. O runtime é falso.
 */
import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { relatorio } from '../src/doctor';
import { checarLeituraDoTime } from '../src/doctor-leitura-do-time';
import { main } from '../src/index';
import { caminhoLedger, lerLedger } from '../src/ledger';
import { Locale, comLocale } from '../src/locale';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { ARQUIVO_DOS_DESTINOS, gravarDestino } from '../src/team-destination';
import { hashDoPedido } from '../src/team-identity-contract';
import { guardarLeitura } from '../src/team-list';
import { caminhoThread, dirThread, lerThread, novaThread } from '../src/thread';
import type { Check, Modo } from '../src/types';
import { ajustarManifesto } from './apoio';
import { AUTOR, CasaDaLeitura, DA_CASA, ITEM, REVISOR, comCasaDaLeitura } from './apoio-leitura-do-time';
import { comCredencialSimulada } from './hitl-simulado';
import { EN, PT, cenario, orkEm } from './locale-apoio';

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

/** O `ork phase run` de verdade, neste processo. Roda dentro de `noProcesso`. Devolve a saída e o código. */
function phaseRun({ projeto }: CasaDaLeitura, args: string[], ambiente: Record<string, string> = {}): { codigo: number; linhas: string[] } {
  const cwd = process.cwd(), lingua = { LC_ALL: 'pt_BR.UTF-8', ...ambiente }, antes = process.env.LC_ALL, linhas: string[] = [];
  const guardar = (texto: unknown = ''): void => { linhas.push(...String(texto).split('\n')); };
  const saidas = [mock.method(console, 'log', guardar), mock.method(console, 'error', guardar)];
  try {
    process.chdir(projeto.dir);
    Object.assign(process.env, lingua);
    return { codigo: comCredencialSimulada(() => main(['phase', 'run', ...args])), linhas };
  } finally {
    process.chdir(cwd);
    if (antes === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = antes;
    for (const saida of saidas) saida.mock.restore();
  }
}

test('RM121F6A-AVISOS semitem: o GOAL de thread sem item que cita RM-NNN no nome ou no pedido diz que as obrigatórias não entraram e como ligar, e o prompt é o mesmo', () => comCasaDaLeitura((casa) => {
  const { projeto, times: [time] } = casa, destinos = path.join(path.dirname(casa.time), ARQUIVO_DOS_DESTINOS);
  ajustarManifesto(projeto, /max_parallel_threads: \d+/, 'max_parallel_threads: 99');
  const nova = (nome: string, roadmap?: string, modo: Modo = 'auto'): string =>
    novaThread(projeto.carregado, { nome, modo, ...(roadmap ? { roadmap } : {}) }).thread.id;
  const avisos = (linhas: string[]): string[] => linhas.filter((l) => /roadmap pegar|não entraram neste GOAL|are not in this GOAL/.test(l));
  const aviso = (item: string, id: string): string => '  As regras obrigatórias do time não entraram neste GOAL, porque a thread não está ligada a um item do roadmap. ' +
    `Para ligar: \`ork roadmap pegar ${item} --thread ${id}\``;
  const textoDoPrompt = (linhas: string[]): string => fs.readFileSync(/: (.+)$/.exec(linhas.find((l) => /^ {2}prompt +: /.test(l))!)![1], 'utf8');
  const semOTime = <T>(executar: () => T): T => {
    fs.renameSync(destinos, `${destinos}.guardado`);
    try { return executar(); } finally { fs.renameSync(`${destinos}.guardado`, destinos); }
  };
  /** O ensaio com este item esperado no aviso. O prompt é o da máquina sem o Time, que também não avisa. */
  const conferir = (nome: string, id: string, pedido: string, item: string | null, fase = 'GOAL'): void => {
    const args = [id, fase, '--prompt', pedido, '--dry-run'], r = phaseRun(casa, args), sem = semOTime(() => phaseRun(casa, args));
    assert.deepEqual([r.codigo, sem.codigo], [0, 0], `${nome}: ${r.linhas.join('\n')}`);
    assert.deepEqual([avisos(r.linhas), avisos(sem.linhas)], [item === null ? [] : [aviso(item, id)], []], nome);
    assert.equal(textoDoPrompt(r.linhas), textoDoPrompt(sem.linhas), nome);
  };
  const NADA = 'Arrume o que falta.';

  casa.noProcesso((runtime) => {
    // Com item, não há o que avisar. O time ainda não tem obrigatória, então o prompt é o mesmo.
    conferir('com item', nova('thread com item', ITEM), `Faça a ${ITEM}.`, null);
    assert.equal(time.orkmind.chamadas().length, 1);

    casa.aprovar(time, '2026-12-30T10:00:00Z');
    const semItem = nova('arrumar a saída');
    const CASOS: [string, string, string, string | null][] = [
      ['nome com item que não existe', nova('RM-999 que ninguém criou'), NADA, 'RM-999'],
      ['item só no pedido', semItem, `Faça a ${ITEM}.`, ITEM],
      ['item no pedido, em minúsculas e sem hífen', semItem, 'faça a rm121', ITEM],
      ['o que existe vale antes do primeiro', nova('RM-998 e depois'), `Siga a RM-997 e a ${ITEM}.`, ITEM],
      ['sem nenhum que existe, o primeiro', nova('rm-996 e depois'), 'Siga a RM-995.', 'RM-996'],
      ['nada citado', semItem, NADA, null],
      ['quatro dígitos', semItem, 'Veja RM-1210.', null],
      ['letra colada antes', semItem, 'Veja FARM-121.', null],
    ];
    for (const [nome, id, pedido, item] of CASOS) conferir(nome, id, pedido, item);
    // Só o GOAL recebe as obrigatórias, e em #Fast não há GOAL.
    conferir('PLAN', semItem, `Faça a ${ITEM}.`, null, 'PLAN');
    conferir('#Fast', nova('direto ao ponto', undefined, 'fast'), `Faça a ${ITEM}.`, null, 'GO');

    // No despacho de verdade, o aviso sai, a sessão abre, e nada é lido, gravado ou reservado.
    const antes = fs.readFileSync(caminhoThread(projeto.dir, semItem), 'utf8'), abertas = runtime.chamadas().length;
    const en = phaseRun(casa, [semItem, 'GOAL', '--prompt', `Faça a ${ITEM}.`, '--dry-run'], { LC_ALL: 'en_US.UTF-8' });
    assert.deepEqual(avisos(en.linhas), ['  The mandatory team rules are not in this GOAL, because the thread is not linked to a roadmap item. ' +
      `To link it: \`ork roadmap pegar ${ITEM} --thread ${semItem}\``]);
    assert.equal(fs.readFileSync(caminhoThread(projeto.dir, semItem), 'utf8'), antes);
    const real = phaseRun(casa, [semItem, 'GOAL', '--prompt', `Faça a ${ITEM}.`]);
    assert.deepEqual([real.codigo, avisos(real.linhas), runtime.chamadas().length], [0, [aviso(ITEM, semItem)], abertas + 1], real.linhas.join('\n'));
    assert.equal(textoDoPrompt(real.linhas), textoDoPrompt(en.linhas));
    assert.deepEqual(lerLedger(dirThread(projeto.dir, semItem)).filter((e) => e.tipo === 'memory_team_read'), []);
    assert.equal(lerThread(projeto.dir, semItem).roadmap, undefined);

    // O mesmo pedido num projeto que a inscrição do time não inclui.
    casa.mudarInscricao(time, { projetos: [{ forja: 'github', host: 'github.com', caminho: 'empresa-exemplo/outro' }] });
    conferir('projeto fora da inscrição', nova('fora da inscrição'), `Faça a ${ITEM}.`, null);
    assert.equal(time.orkmind.chamadas().length, 1, 'só a thread com item chama o orkmind');
  });
}));

test('RM121F6A-AVISOS doctor: o ork doctor avisa, por time, por que a última leitura falhou ou deixou memória fora e o que fazer, sem chamar o orkmind nem reprovar', async () => {
  await comCasaDaLeitura((casa) => {
    const { env, times: [outro, exemplo] } = casa, pasta = casa.time;
    const checar = (lingua: Locale = 'pt-BR'): Check[] => comLocale(lingua, () => checarLeituraDoTime({ env }));
    const linha = (detalhe: string, correcao: string): Check => ({ nome: 'leitura do time', nivel: 'warn', detalhe, correcao });
    const chamadas = (): number => outro.orkmind.chamadas().length + exemplo.orkmind.chamadas().length;
    const foto = (): unknown[] => fs.readdirSync(pasta).sort().map((nome) => {
      const st = fs.statSync(path.join(pasta, nome));
      return [nome, st.ino, st.mode, st.size, st.mtimeMs];
    });

    // Sem leitura nenhuma e com a leitura inteira, não há o que avisar.
    assert.deepEqual(checar(), []);
    casa.aprovar(exemplo, '2026-12-30T10:00:00Z', { title: 'Título da boa', content: 'Conteúdo da boa.' });
    casa.ler();
    assert.deepEqual([checar(), chamadas()], [[], 2]);

    // Um time recusa. No outro, uma memória não confere e duas têm segredo: é uma linha só, com os dois motivos.
    const segredo = 'v4l0r'.repeat(4), nome = ['sen', 'ha'].join('');
    for (const hora of ['11', '12']) casa.aprovar(exemplo, `2026-12-30T${hora}:00:00Z`, { title: 'Título da suspeita', content: `${nome}: "${segredo}"` });
    const trocada = casa.aprovar(exemplo, '2026-12-30T13:00:00Z', { title: 'Título da trocada', content: 'Conteúdo da trocada.' });
    const certo = exemplo.orkmind.estado();
    exemplo.orkmind.gravarEstado({ ...certo, decisions: certo.decisions.map((d) =>
      (d.request_hash === hashDoPedido(trocada.request) ? { ...d, evidence: { ...d.evidence!, sha256: '0'.repeat(64) } } : d)) });
    outro.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.instance.undeclared' } });
    casa.andar(60_000);
    casa.ler();
    const [antes, chamadasAntes] = [foto(), chamadas()], pt = checar(), en = checar('en');
    assert.deepEqual(pt, [
      linha('time outro-time (tenant empresa-exemplo): última leitura em 2026-12-31T12:01:00.000Z. ' +
        'As regras obrigatórias do time não foram lidas (memory.instance.undeclared): a instância do time ainda não foi preparada para esta operação',
      'peça ao operador do time que rode `declare` na instância com a versão atual do `orkmind`'),
      linha('time time-exemplo (tenant empresa-exemplo): última leitura em 2026-12-31T12:01:00.000Z. ' +
        '1 regra obrigatória do time ficou fora (memory.list.item-mismatch): a memória não confere com o pedido assinado, a assinatura ou a evidência do merge. ' +
        '2 regras obrigatórias do time ficaram fora (memory.list.item-secret): o `ork` reconheceu um segredo na memória',
      'avise o operador do time; avise quem aprovou a memória, para o time tirar o segredo dela'),
    ]);
    assert.deepEqual(en, [
      linha('team outro-time (tenant empresa-exemplo): last read at 2026-12-31T12:01:00.000Z. ' +
        'The mandatory team rules were not read (memory.instance.undeclared): the team instance was not prepared for this operation yet',
      'ask the team operator to run `declare` on the instance with the current version of `orkmind`'),
      linha('team time-exemplo (tenant empresa-exemplo): last read at 2026-12-31T12:01:00.000Z. ' +
        '1 mandatory team rule was left out (memory.list.item-mismatch): the memory does not match the signed request, the signature or the merge evidence. ' +
        '2 mandatory team rules were left out (memory.list.item-secret): `ork` recognized a secret in the memory',
      'tell the team operator; tell whoever approved the memory, so that the team removes the secret from it'),
    ]);
    // O check só lê: nada na pasta do time muda, e o `orkmind` não é chamado.
    assert.deepEqual([foto(), chamadas()], [antes, chamadasAntes]);
    const impresso = JSON.stringify([pt, en]);
    assert.deepEqual([segredo, 'Título da', 'Conteúdo da', AUTOR, REVISOR, DA_CASA, casa.maquina.machineId, outro.conexao, exemplo.conexao, casa.pasta]
      .filter((texto) => impresso.includes(texto)), []);

    // No relatório, o aviso não reprova, e a hora sai no fuso do dono.
    const texto = comLocale('pt-BR', () => relatorio(pt));
    assert.match(texto, /\[warn\] leitura do time +time outro-time /);
    assert.match(texto, /PRONTO/);
    assert.doesNotMatch(texto, /BLOQUEADO|2026-12-31T/);
    assert.match(comLocale('en', () => relatorio(en)), /\[warn\] team reading +team outro-time /);

    // Arquivo danificado vale como leitura que não aconteceu. O de destinos danificado é do check `fila do time`.
    const [doOutro, doExemplo] = [outro, exemplo].map(({ destino }) => fs.readdirSync(pasta).map((n) => path.join(pasta, n))
      .find((arquivo) => path.basename(arquivo).startsWith('leitura-') && fs.readFileSync(arquivo, 'utf8').includes(`"${destino.timeId}"`))!);
    const bom = fs.readFileSync(doOutro, 'utf8');
    fs.writeFileSync(doOutro, bom.slice(0, -5));
    assert.deepEqual(checar(), [pt[1]]);
    fs.writeFileSync(doOutro, bom);
    const destinos = path.join(path.dirname(pasta), ARQUIVO_DOS_DESTINOS), configurados = fs.readFileSync(destinos, 'utf8');
    fs.writeFileSync(destinos, '{');
    assert.deepEqual(checar(), []);
    fs.writeFileSync(destinos, configurados);
    assert.deepEqual(checar(), pt);

    // O que só não coube não é aviso daqui.
    const guardado = JSON.parse(fs.readFileSync(doExemplo, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(doExemplo, JSON.stringify({ ...guardado, total: 4, entraram: 1, naoCouberam: 3, naoConferem: 0, comSegredo: 0 }));
    assert.deepEqual(checar(), [pt[0]]);

    // A leitura seguinte que dá certo tira o aviso.
    outro.orkmind.reagir({ padrao: { faz: 'atende' } });
    exemplo.orkmind.gravarEstado({ ...certo, requests: certo.requests.slice(0, 1), decisions: certo.decisions.slice(0, 1), memories: certo.memories.slice(0, 1) });
    casa.ler();
    assert.deepEqual(checar(), []);
  }, DOIS);

  // O comando de verdade. Sem o Time, um resultado que ficou na pasta não muda a saída. Com ele, só entra a linha do aviso.
  const c = cenario('leitura-doctor');
  try {
    const usuario = path.join(c.casa, '.orkastery'), env = { HOME: c.casa, ORK_USUARIO_DIR: usuario }, time = { tenantId: 'empresa-exemplo', timeId: 'time-exemplo' };
    const rodar = (locale: Record<string, string> = PT): string[] => {
      const r = orkEm(c, c.dir, locale, false, 'doctor');
      return [String(r.status), ...r.stdout.split('\n')];
    };
    const guardar = (motivo: string | null): void => {
      assert.ok(guardarLeitura({ memorias: [], times: [{ ...time, motivo, total: 0, naoConferem: 0, comSegredo: 0 }], faltas: [] }, [], '2026-12-31T12:00:00.000Z', env));
    };
    const sem = rodar();
    guardar('memory.transport.timeout');
    assert.deepEqual(rodar(), sem);
    gravarDestino({ inscricaoId: 'inscricao-exemplo', ...time, orkmind: '/bin/false', segredo: 'time-exemplo' }, env);
    const daLeitura = (linhas: string[]): number => linhas.findIndex((l) => /leitura do time|team reading/.test(l));
    const com = rodar(), onde = daLeitura(com);
    assert.match(com[onde], /\[warn\] leitura do time +time time-exemplo \(tenant empresa-exemplo\): última leitura em .*\(memory\.transport\.timeout\): o `orkmind` não respondeu no prazo$/);
    assert.match(com[onde + 1], /: confira a rede até a instância e repita$/);
    assert.match(com[onde - 1], /fila do time/);
    guardar(null);
    const inteira = rodar();
    assert.equal(daLeitura(inteira), -1);
    // Fora as duas linhas do aviso, a do fuso e um aviso a mais na contagem, nada muda, nem o código de saída nem as falhas.
    const resto = com.filter((l, i) => i !== onde && i !== onde + 1 && !inteira.includes(l));
    const veredito = inteira.find((l) => l.startsWith('Veredito: '))!;
    const contado = veredito.replace(/(\d+) warn/, (_, n: string) => `${Number(n) + 1} warn`);
    assert.notEqual(contado, veredito);
    assert.equal(com[0], inteira[0]);
    assert.deepEqual(inteira.filter((l) => !com.includes(l)), [veredito]);
    assert.deepEqual([resto.length, resto[1]], [2, contado], resto.join('\n'));
    assert.match(resto[0], /hor[aá]rio/i);
    guardar('memory.transport.timeout');
    assert.match(rodar(EN).join('\n'), /\[warn\] team reading +team time-exemplo .*: `orkmind` did not answer in time\n.*: check the network path to the instance and try again\n/);
  } finally { c.limpar(); }
});
