/**
 * RM-121 F6a: onde o `ork` diz o que veio do time e o que faltou. A referência é
 * `docs/referencia/contratos/leitura-do-time-rm121.md`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a
 * casa do usuário. O runtime é falso.
 */
import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { lerListaLocal } from '../src/dado-privado';
import { relatorio } from '../src/doctor';
import { checarLeituraDoTime } from '../src/doctor-leitura-do-time';
import { main } from '../src/index';
import { caminhoLedger, lerLedger } from '../src/ledger';
import { formatarDataHoraRotulada } from '../src/horario';
import { Locale, comLocale } from '../src/locale';
import type { ManifestoCarregado } from '../src/manifest';
import { registrarFerramentasDaMemoriaDoTime } from '../src/mcp-team-memory';
import { OpcoesRun, ResultadoRun, rodarFase } from '../src/phase';
import { executarCliDoTime } from '../src/team-cli';
import { confirmarNoDialogo, confirmarNoTerminal } from '../src/team-confirmation';
import { ARQUIVO_DOS_DESTINOS, gravarDestino } from '../src/team-destination';
import { CamposDaMarcacao, criarRascunho, montarRegistro } from '../src/team-draft';
import { hashDoPedido } from '../src/team-identity-contract';
import { ARQUIVO_DA_CHAVE } from '../src/team-identity-machine';
import { OpcoesDaLeitura, guardarLeitura } from '../src/team-list';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { textoDaPrevia } from '../src/team-preview';
import { lerItem, listarFila } from '../src/team-queue';
import { caminhoThread, dirThread, lerThread, novaThread } from '../src/thread';
import type { Check, Modo } from '../src/types';
import { ajustarManifesto } from './apoio';
import { AUTOR, CasaDaLeitura, DA_CASA, ITEM, REVISOR, comCasaDaLeitura } from './apoio-leitura-do-time';
import { CATALOGO, comCasaDaMarcacao, marcacao } from './apoio-marcacao-ao-time';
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

interface TimeNoStatus { tenantId: string; timeId: string; noProjeto: boolean; falta: string | null; ultimaLeitura: Record<string, unknown> | null }
interface Status { efetivo: string; embeddings?: { sonda?: unknown }; time?: { motivo: string | null; leituraGuardada?: boolean; times: TimeNoStatus[] } }

/** O `ork memory status --json`, com a saída inteira e o que ela diz. */
function status(casa: CasaDaLeitura, ...opcoes: string[]): Status & { saida: string } {
  const { codigo, linhas } = orkAqui(casa, ['memory', 'status', '--json', ...opcoes]), saida = linhas.join('\n');
  assert.equal(codigo, 0, saida);
  return { ...JSON.parse(saida) as Status, saida };
}

/** A parte do time no texto do `ork memory status`, ou nada. */
function textoDoStatus(casa: CasaDaLeitura, opcoes: string[] = [], lingua = 'pt_BR.UTF-8'): string[] {
  const { codigo, linhas } = orkAqui(casa, ['memory', 'status', ...opcoes], { LC_ALL: lingua });
  assert.equal(codigo, 0, linhas.join('\n'));
  const onde = linhas.findIndex((l) => l === 'Memória do time' || l === 'Team memory');
  return onde < 0 ? [] : linhas.slice(onde);
}

/** Troca a memória local do projeto para um OrkMind de teste, que responde à sonda `health` e não tem entrada. O do time é outro. */
function comMemoriaNoOrkMind({ env, pasta, projeto }: CasaDaLeitura): void {
  const dir = path.join(pasta, 'orkmind-local'), runner = path.join(dir, 'python'), cli = path.join(dir, 'orkmind');
  fs.mkdirSync(dir);
  fs.writeFileSync(runner, `#!${process.execPath}
const q = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(q.op === 'health' ? { contagens: { learning: 1 }, orkmind: 'local', fallback: { dependencias: false } } : q.op === 'export' ? [] : {}));
`, { mode: 0o755 });
  fs.writeFileSync(cli, `#!${runner}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(env.ORK_USUARIO_DIR!, 'segredos', 'local.dsn'), `postgresql:${'//'}leitor:local-${'x'.repeat(12)}@banco.invalid:5432/local\n`, { mode: 0o600 });
  ajustarManifesto(projeto, /^ {2}mode: files$/m, '  mode: orkmind');
  ajustarManifesto(projeto, /^ {2}database_url_env: ""$/m, '  database_url_file: "~/.orkastery/segredos/local.dsn"');
  ajustarManifesto(projeto, /^ {2}cli: orkmind$/m, `  cli: ${cli}`);
}

const TRES = [...DOIS, 'um-de-fora'];
/** O terceiro time é de uma inscrição que não inclui o projeto. */
const tirarDoProjeto = (casa: CasaDaLeitura): void =>
  casa.mudarInscricao(casa.times[2], { projetos: [{ forja: 'github', host: 'github.com', caminho: 'empresa-exemplo/outro' }] });
const chamadasDe = ({ times }: CasaDaLeitura): number[] => times.map((t) => t.orkmind.chamadas().length);
const noStatus = (timeId: string, ultimaLeitura: TimeNoStatus['ultimaLeitura'], falta: string | null = null, noProjeto = true): TimeNoStatus =>
  ({ tenantId: 'empresa-exemplo', timeId, noProjeto, falta, ultimaLeitura });
const contada = (lidaEm: unknown, total: number, entraram: number, naoCouberam = 0, naoConferem = 0, comSegredo = 0) =>
  ({ lidaEm, motivo: null, total, entraram, naoCouberam, naoConferem, comSegredo });
const falhou = (lidaEm: unknown, motivo: string) => ({ lidaEm, motivo, total: 0, entraram: 0, naoCouberam: 0, naoConferem: 0, comSegredo: 0 });

test('RM121F6A-AVISOS status: o ork memory status diz, por time, se ele é do projeto, a última leitura, as quantidades e o motivo, sem chamar o orkmind', () => comCasaDaLeitura((casa) => {
  const { env, times, time: pasta } = casa, [outro, exemplo, fora] = times, segredo = 'v4l0r'.repeat(4), MEIO_DIA = '2026-12-31T12:00:00.000Z';
  const destinos = path.join(path.dirname(pasta), ARQUIVO_DOS_DESTINOS), configurados = fs.readFileSync(destinos, 'utf8');
  tirarDoProjeto(casa);
  const quando = (lingua: Locale): string => comLocale(lingua, () => formatarDataHoraRotulada(MEIO_DIA));
  const saidas: string[] = [];
  const conferir = (nome: string, esperado: Status['time']): void => {
    const [antes, foto] = [chamadasDe(casa), fs.readdirSync(pasta).map((n) => [n, fs.statSync(path.join(pasta, n)).ino])];
    const r = status(casa);
    saidas.push(r.saida, textoDoStatus(casa).join('\n'));
    assert.deepEqual(r.time, esperado, nome);
    // O comando só lê o disco: nenhum orkmind é chamado, e nenhum arquivo é trocado.
    assert.deepEqual([chamadasDe(casa), fs.readdirSync(pasta).map((n) => [n, fs.statSync(path.join(pasta, n)).ino])], [antes, foto], nome);
  };

  const conferirTudo = (): void => {
    for (const n of fs.readdirSync(pasta).filter((x) => x.startsWith('leitura-'))) fs.rmSync(path.join(pasta, n));
    outro.orkmind.reagir({ padrao: { faz: 'atende' } });
    // Antes de qualquer leitura.
    conferir('sem leitura', { motivo: null, times: [noStatus('outro-time', null), noStatus('time-exemplo', null), noStatus('um-de-fora', null, null, false)] });
    assert.deepEqual(textoDoStatus(casa), [
      'Memória do time', '',
      '  time outro-time (tenant empresa-exemplo)',
      '    projeto         a inscrição do time inclui este projeto',
      '    última leitura  nenhuma nesta máquina', '',
      '  time time-exemplo (tenant empresa-exemplo)',
      '    projeto         a inscrição do time inclui este projeto',
      '    última leitura  nenhuma nesta máquina', '',
      '  time um-de-fora (tenant empresa-exemplo)',
      '    projeto         a inscrição do time não inclui este projeto, e o GOAL daqui não lê este time',
      '    última leitura  nenhuma nesta máquina',
    ]);

    // Um time recusa. No outro, das cinco aprovadas, duas entram, uma não cabe, uma não confere e uma tem segredo.
    outro.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
    casa.ler();
    conferir('depois da leitura', { motivo: null, times: [noStatus('outro-time', falhou(MEIO_DIA, 'memory.access.forbidden')),
      noStatus('time-exemplo', contada(MEIO_DIA, 5, 2, 1, 1, 1)), noStatus('um-de-fora', null, null, false)] });
    const pt = textoDoStatus(casa), en = textoDoStatus(casa, [], 'en_US.UTF-8');
    assert.deepEqual(pt.slice(2, 13).map((l) => l.replace(/: [^:]+\. Próxima ação: .+\.$/, ': <mensagem e ação>')), [
      '  time outro-time (tenant empresa-exemplo)',
      '    projeto         a inscrição do time inclui este projeto',
      `    última leitura  ${quando('pt-BR')}`,
      '    As regras obrigatórias do time não foram lidas (memory.access.forbidden): <mensagem e ação>', '',
      '  time time-exemplo (tenant empresa-exemplo)',
      '    projeto         a inscrição do time inclui este projeto',
      `    última leitura  ${quando('pt-BR')}`,
      '    obrigatórias    5 aprovadas, 2 entraram, 1 não coube',
      '    1 regra obrigatória do time ficou fora (memory.list.item-mismatch): <mensagem e ação>',
      '    1 regra obrigatória do time ficou fora (memory.list.item-secret): <mensagem e ação>',
    ]);
    assert.deepEqual(en.map((l) => l.replace(/: [^:]+\. Next action: .+\.$/, ': <message and action>')), [
      'Team memory', '',
      '  team outro-time (tenant empresa-exemplo)',
      '    project         the team enrollment includes this project',
      `    last read       ${quando('en')}`,
      '    The mandatory team rules were not read (memory.access.forbidden): <message and action>', '',
      '  team time-exemplo (tenant empresa-exemplo)',
      '    project         the team enrollment includes this project',
      `    last read       ${quando('en')}`,
      '    mandatory       5 approved, 2 included, 1 did not fit',
      '    1 mandatory team rule was left out (memory.list.item-mismatch): <message and action>',
      '    1 mandatory team rule was left out (memory.list.item-secret): <message and action>', '',
      '  team um-de-fora (tenant empresa-exemplo)',
      '    project         the team enrollment does not include this project, and a GOAL here does not read this team',
      '    last read       none on this machine',
    ]);
    saidas.push(...en);
  };

  for (const hora of [10, 11, 12]) casa.aprovar(exemplo, `2026-12-30T${hora}:00:00Z`, { title: 'Título da grande', content: 'x'.repeat(15_000) });
  casa.aprovar(exemplo, '2026-12-30T13:00:00Z', { title: 'Título da suspeita', content: `${['sen', 'ha'].join('')}: "${segredo}"` });
  const trocada = hashDoPedido(casa.aprovar(exemplo, '2026-12-30T14:00:00Z', { title: 'Título da trocada' }).request), estado = exemplo.orkmind.estado();
  exemplo.orkmind.gravarEstado({ ...estado, decisions: estado.decisions.map((d) =>
    (d.request_hash === trocada ? { ...d, evidence: { ...d.evidence!, sha256: '0'.repeat(64) } } : d)) });

  casa.noProcesso(() => {
    assert.equal(status(casa).efetivo, 'files');
    conferirTudo();
    comMemoriaNoOrkMind(casa);
    assert.equal(status(casa).efetivo, 'orkmind');
    conferirTudo();
    assert.deepEqual(chamadasDe(casa), [2, 2, 0], 'só as duas leituras do teste chamam');

    // O que falta agora é dito à parte da última leitura, que continua ali.
    const chave = path.join(pasta, ARQUIVO_DA_CHAVE);
    fs.renameSync(chave, `${chave}.fora`);
    const semChave = status(casa).time!;
    assert.deepEqual(semChave.times.map((t) => [t.falta, t.ultimaLeitura?.motivo ?? null]),
      [['memory.identity.key-missing', 'memory.access.forbidden'], ['memory.identity.key-missing', null], [null, null]]);
    assert.equal(textoDoStatus(casa).filter((l) => l.startsWith('    As regras obrigatórias do time não podem ser lidas agora (memory.identity.key-missing): ')).length, 2);
    casa.ler();
    const repetida = textoDoStatus(casa).filter((l) => l.includes('(memory.identity.key-missing)'));
    assert.deepEqual([repetida.length, repetida.filter((l) => l.includes('não foram lidas')).length], [2, 2], 'o mesmo motivo sai uma vez por time');
    fs.renameSync(`${chave}.fora`, chave);

    // O arquivo de destinos danificado é uma falta só, sem time, e o código de saída não muda.
    fs.writeFileSync(destinos, '{');
    assert.deepEqual(status(casa).time, { motivo: 'memory.destination.invalid', times: [] });
    assert.match(textoDoStatus(casa)[2], /^ {2}As regras obrigatórias do time não foram lidas \(memory\.destination\.invalid\): .+\. Próxima ação: .+\.$/);

    // Sem o Time, o campo não existe, e o resto da saída é o mesmo.
    const { time: _, saida: __, ...resto } = status(casa);
    fs.rmSync(destinos);
    const sem = status(casa), { saida: ___, ...semTime } = sem;
    assert.deepEqual([semTime, 'time' in sem, textoDoStatus(casa)], [resto, false, []]);
    fs.writeFileSync(destinos, configurados, { mode: 0o600 });
  });

  const proibidos = [segredo, 'Título da', 'xxxxx', AUTOR, REVISOR, DA_CASA, casa.maquina.machineId, casa.pasta, env.ORK_USUARIO_DIR!,
    ...times.flatMap(({ destino, conexao }) => [destino.inscricaoId, destino.orkmind, conexao])];
  const doTime = saidas.map((saida) => (saida.startsWith('{') ? JSON.stringify((JSON.parse(saida) as Status).time) : saida));
  assert.deepEqual(proibidos.filter((texto) => doTime.some((saida) => saida.includes(texto))), []);
  assert.equal(fora.orkmind.chamadas().length, 0);
}, TRES));

test('RM121F6A-AVISOS sondar: o --sondar lê os times do projeto na hora, com a memória local em arquivos ou no OrkMind, e muda o que o status e o doctor mostram', () => comCasaDaLeitura((casa) => {
  const { projeto, times, time: pasta } = casa, [outro, exemplo] = times;
  tirarDoProjeto(casa);
  // Três de 15.000 caracteres: a mais antiga passa dos 40.000. Ela é a única do outro time.
  for (const hora of [12, 13]) casa.aprovar(exemplo, `2026-12-30T${hora}:00:00Z`, { title: 'Título da grande', content: 'Conteúdo. '.repeat(1_500) });
  casa.aprovar(outro, '2026-12-30T11:00:00Z', { title: 'Título da antiga', content: 'Conteúdo. '.repeat(1_500) });
  const semHora = ({ time }: Status) => time!.times.map(({ timeId, ultimaLeitura: l }) => [timeId, l && [l.motivo, l.total, l.entraram, l.naoCouberam]]);
  const doDoctor = (): string[] => checarLeituraDoTime().map((c) => /\((memory\.[a-z.-]+)\)/.exec(c.detalhe)![1]);
  const NADA = [['outro-time', null], ['time-exemplo', null], ['um-de-fora', null]];
  const INTEIRA = [['outro-time', [null, 1, 0, 1]], ['time-exemplo', [null, 2, 2, 0]], ['um-de-fora', null]];
  const COM_FALHA = [['outro-time', ['memory.access.forbidden', 0, 0, 0]], ['time-exemplo', [null, 2, 2, 0]], ['um-de-fora', null]];
  const saidas: string[] = [];

  casa.noProcesso(() => {
    for (const regime of ['files', 'orkmind']) {
      if (regime === 'orkmind') comMemoriaNoOrkMind(casa);
      for (const n of fs.readdirSync(pasta).filter((x) => x.startsWith('leitura-'))) fs.rmSync(path.join(pasta, n));
      const antes = status(casa), chamadas = chamadasDe(casa);
      assert.deepEqual([antes.efetivo, semHora(antes), doDoctor(), 'leituraGuardada' in antes.time!], [regime, NADA, [], false]);

      const comecou = Date.now(), sondado = status(casa, '--sondar'), acabou = Date.now();
      assert.deepEqual([semHora(sondado), sondado.time!.motivo, sondado.time!.leituraGuardada], [INTEIRA, null, true], regime);
      assert.deepEqual(chamadasDe(casa), [chamadas[0] + 1, chamadas[1] + 1, 0], `${regime}: um pedido por time do projeto`);
      for (const { ultimaLeitura } of sondado.time!.times.slice(0, 2)) {
        const lidaEm = ultimaLeitura!.lidaEm as string;
        assert.equal(new Date(lidaEm).toISOString(), lidaEm);
        assert.ok(Date.parse(lidaEm) >= comecou && Date.parse(lidaEm) <= acabou);
      }
      // A sonda dos embeddings é a de antes: só existe com a memória local no OrkMind.
      assert.equal(sondado.embeddings?.sonda !== undefined, regime === 'orkmind');
      // O status que vem depois diz o mesmo, sem ler de novo.
      const depois = status(casa);
      assert.deepEqual([depois.time!.times, doDoctor(), chamadasDe(casa)], [sondado.time!.times, [], [chamadas[0] + 1, chamadas[1] + 1, 0]]);
      assert.deepEqual(textoDoStatus(casa).filter((l) => l.startsWith('    obrigatórias')),
        ['    obrigatórias    1 aprovada, nenhuma entrou, 1 não coube', '    obrigatórias    2 aprovadas, 2 entraram']);

      // Um time passa a recusar: o status e o doctor só mudam depois de outra leitura.
      outro.orkmind.reagir({ padrao: { faz: 'recusa', motivo: 'memory.access.forbidden' } });
      assert.deepEqual([semHora(status(casa)), doDoctor()], [INTEIRA, []]);
      const texto = textoDoStatus(casa, ['--sondar']);
      assert.equal(texto.filter((l) => l.startsWith('    As regras obrigatórias do time não foram lidas (memory.access.forbidden): ')).length, 1);
      assert.deepEqual([semHora(status(casa)), doDoctor()], [COM_FALHA, ['memory.access.forbidden']]);
      outro.orkmind.reagir({ padrao: { faz: 'atende' } });
      const deVolta = status(casa, '--sondar');
      assert.deepEqual([semHora(deVolta), doDoctor()], [INTEIRA, []]);
      saidas.push(sondado.saida, deVolta.saida, ...texto, ...textoDoStatus(casa, ['--sondar'], 'en_US.UTF-8'));
    }
    assert.deepEqual(['Título da', 'Conteúdo.', AUTOR, DA_CASA, ...times.map((t) => t.conexao)].filter((x) => saidas.some((s) => s.includes(x))), []);

    // Quando o resultado não pode ser gravado, a saída diz que o que mostra pode ser de antes.
    const guardado = fs.readdirSync(pasta).map((n) => path.join(pasta, n)).find((n) => path.basename(n).startsWith('leitura-'))!;
    fs.rmSync(guardado);
    fs.mkdirSync(path.join(guardado, 'dentro'), { recursive: true });
    assert.equal(status(casa, '--sondar').time!.leituraGuardada, false);
    assert.equal(textoDoStatus(casa, ['--sondar']).at(-1),
      '  O resultado da leitura de agora não foi gravado nesta máquina. O que aparece aqui pode ser de uma leitura anterior.');
    fs.rmSync(guardado, { recursive: true });

    // O mesmo caminho do GOAL: a mesma função, com o mesmo projeto e a língua do prompt, que não é a de quem lê.
    const modulo = require('../src/team-list') as typeof import('../src/team-list'), ler = modulo.lerObrigatoriasDoTime, lingua: string[] = [];
    const espiao = mock.method(modulo, 'lerObrigatoriasDoTime', (o: OpcoesDaLeitura) => { lingua.push(`${o.raiz} ${o.lingua}`); return ler(o); });
    try {
      for (const [esperada, mudar] of [['pt-BR', false], ['en', true]] as const) {
        if (mudar) ajustarManifesto(projeto, 'owner:\n', 'owner:\n  language: en-US\n');
        lingua.length = 0;
        textoDoStatus(casa, ['--sondar'], mudar ? 'pt_BR.UTF-8' : 'en_US.UTF-8');
        assert.equal(phaseRun(casa, [casa.thread.id, 'GOAL', '--prompt', 'Faça.', '--dry-run']).codigo, 0);
        assert.deepEqual(lingua, Array(2).fill(`${projeto.dir} ${esperada}`));
      }
      // Uma falta que não é de um time e um erro que o `ork` não previu saem como motivo, sem a mensagem.
      espiao.mock.mockImplementation(() => { throw new Error(`EIO: open '${pasta}'`); });
      const r = status(casa, '--sondar');
      assert.equal(r.time!.motivo, 'memory.list.unexpected');
      assert.ok(!r.saida.includes('EIO') && !JSON.stringify(r.time).includes(pasta));
    } finally { espiao.mock.restore(); }
  });
}, TRES));

/** O aviso inteiro, numa linha. */
const SEM_LINK: Record<Locale, string> = {
  'pt-BR': 'Aviso: esta memória obrigatória não cita documentação. Para citar, ponha no conteúdo uma linha na forma Documentação: https://...',
  en: 'Warning: this mandatory memory cites no documentation. To cite it, add a line to the content in the form Documentation: https://...',
};

test('RM121F6A-AVISOS previa: a obrigatória sem endereço de documentação avisa no terminal, no diálogo e no rascunho, nas duas línguas, e ainda pode ser confirmada', () => comCasaDaMarcacao(async (casa) => {
  const { env, relogio, destino, pasta } = casa, itens = CATALOGO as ItemDoCatalogo[], opcoes = { env, relogio, largura: 200 };
  const LINGUAS = Object.keys(SEM_LINK) as Locale[], SEM = 'A fila guarda o pedido.', LINK = 'https://docs.example.com/fila';
  casa.guardarCatalogo();
  /** Os blocos da prévia. Nenhum conteúdo daqui tem linha vazia, então o terceiro só existe quando há aviso. */
  const blocos = (locale: Locale, campos: CamposDaMarcacao): string[] => {
    const registro = montarRegistro({ ...marcacao(campos), id: 'memoria-exemplo' }, destino, itens, env);
    return comLocale(locale, () => textoDaPrevia({ registro, destinos: [destino], catalogo: itens, lista: lerListaLocal(null, null, env), agora: relogio(), largura: 200 })).split('\n\n');
  };

  const conteudos: [conteudo: string, avisa: boolean][] = [
    [SEM, true], [`${SEM}\nDocumentação: pergunte ao time.`, true], [`${SEM}\nDocumentação: https://...`, true],
    [`${SEM}\nDocumentação: ${LINK}`, false], [`${SEM}\nDocumentacao: ${LINK}`, false], [`${SEM}\nDocumentation: ${LINK}`, false],
    [`${SEM} Leia ${LINK} antes.`, false],
  ];
  for (const locale of LINGUAS) {
    for (const [conteudo, avisa] of conteudos) for (const importancia of ['mandatory', 'important', 'medium', 'low'] as const) {
      const [, , ...avisos] = blocos(locale, { importancia, conteudo });
      assert.deepEqual(avisos, avisa && importancia === 'mandatory' ? [SEM_LINK[locale]] : [], `${locale} ${importancia}: ${conteudo}`);
    }
    // O exemplo do aviso, com um endereço de verdade no lugar das reticências, tira o aviso.
    const exemplo = SEM_LINK[locale].split(/ na forma | in the form /)[1].replace('https://...', LINK);
    assert.equal(blocos(locale, { importancia: 'mandatory', conteudo: `${SEM}\n${exemplo}` }).length, 2, locale);
  }

  /** Confirma por uma das rotas e devolve a prévia que a pessoa viu. A memória entra na fila com o conteúdo que ela leu. */
  const confirmar = async (rota: 'terminal' | 'dialogo', locale: Locale, conteudo: string): Promise<string> => {
    const { id } = criarRascunho(marcacao({ importancia: 'mandatory', conteudo }), { env, relogio }), previas: string[] = [], antes = listarFila(env).length;
    const { memorias: [{ estado, requestId }], falha } = await comLocale(locale, () => (rota === 'terminal'
      ? confirmarNoTerminal([id], { ...opcoes, terminal: { interativo: true, perguntar: (texto) => { previas.push(texto); return 'enviar'; } } })
      : confirmarNoDialogo([id], { signal: new AbortController().signal, conferir: () => undefined,
        abrir: ({ mensagem }) => { previas.push(mensagem); return Promise.resolve({ action: 'accept', content: { resposta: 'enviar' } }); } }, opcoes)));
    assert.deepEqual([estado, falha, previas.length, listarFila(env).length], ['enviada', null, 1, antes + 1], `${rota} ${locale}`);
    const { payload } = lerItem(requestId!, env)!.pedido! as { payload: { importance: string; content: string } };
    assert.deepEqual([payload.importance, payload.content], ['mandatory', conteudo]);
    return previas[0];
  };
  /** O rascunho pela ferramenta, como o servidor a chama, na língua do dono do projeto. */
  const raiz = path.join(pasta, 'projeto');
  fs.mkdirSync(raiz);
  const rascunho = async (locale: Locale, conteudo: string): Promise<{ ok: boolean; avisos: string[] }> => {
    let resposta: Promise<CallToolResult> | undefined;
    registrarFerramentasDaMemoriaDoTime((nome, { inputSchema }, executar) => {
      if (nome === 'ork_team_memory_draft') resposta = executar(inputSchema.parse(marcacao({ importancia: 'mandatory', conteudo })), { signal: new AbortController().signal });
    }, {
      carregar: () => ({ raiz, manifesto: { owner: { language: locale } } }) as unknown as ManifestoCarregado,
      elicitar: () => assert.fail('o rascunho não abre diálogo'), temFormulario: () => false, opcoes: { env, relogio },
    });
    return JSON.parse(((await resposta!).content as { text: string }[])[0].text);
  };
  for (const locale of LINGUAS) for (const [conteudo, esperado] of [[SEM, [SEM_LINK[locale]]], [`${SEM}\nDocumentação: ${LINK}`, []]] as const) {
    const doAviso = (texto: string): string[] => texto.split('\n').filter((linha) => linha === SEM_LINK[locale]);
    for (const rota of ['terminal', 'dialogo'] as const) assert.deepEqual(doAviso(await confirmar(rota, locale, conteudo)), esperado, `${rota} ${locale}`);

    const { id } = criarRascunho(marcacao({ importancia: 'mandatory', conteudo }), { env, relogio });
    const { codigo, stdout, stderr } = executarCliDoTime('previa', [id], {}, locale, env, { relogio });
    assert.deepEqual([codigo, stderr], [0, ''], locale);
    // Aqui a tela tem 80 colunas, e o aviso continua na linha de baixo.
    assert.deepEqual(doAviso(stdout.replaceAll('\n  \u2506 ', '')), esperado, `previa ${locale}`);

    // Na ferramenta, o aviso vem inteiro e antes dos dois que dizem que o catálogo e o perfil são os guardados.
    const { ok, avisos } = await rascunho(locale, conteudo);
    assert.deepEqual([ok, avisos.slice(0, -2), avisos.length], [true, esperado, esperado.length + 2], `ferramenta ${locale}`);
  }
}));
