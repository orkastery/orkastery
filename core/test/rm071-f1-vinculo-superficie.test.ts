import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import './sem-aviso-mocktimers';
import {
  ConsultaDoFluxo,
  consultarFluxoDosItens,
  janelaDaSemanaCorrente,
  representarConsultaDoFluxoJson,
  representarConsultaDoFluxoTexto,
} from '../src/fluxo-do-item';
import { definirFusoDoDono, FUSO_DE_BRASILIA } from '../src/horario';
import { ativarLocale, chaveDoLocale, cobreLocale, msg } from '../src/locale';
import { DadosDaAjuda } from '../src/locale-ajuda';
import { EventoLedger } from '../src/types';
import { dirTemporario, projetoTemporario } from './apoio';
import { cliNoProcesso, SaidaDaCli } from './cli-in-processo';

const AGORA = '2026-11-27T15:00:00.000Z';

function gravarThread(raiz: string, id: string, eventos: readonly EventoLedger[], roadmap?: string): void {
  const dir = path.join(raiz, '.orkastery', 'threads', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'thread.json'), JSON.stringify({ id, roadmap }));
  fs.writeFileSync(path.join(dir, 'ledger.jsonl'), eventos.map((evento) => JSON.stringify(evento)).join('\n') + '\n');
}

function evento(thread: string, tipo: string, ts: string, dados: Record<string, unknown> = {}): EventoLedger {
  return { thread, tipo, ts, eventId: `${thread}-${tipo}-${ts}`, ...dados } as EventoLedger;
}

test('RM-071 F1: o adaptador usa vínculo durável e separa lacunas globais', (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-vinculo-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));

  gravarThread(raiz, 'ork-com-campo', [
    evento('ork-com-campo', 'gate_blocked', '2026-11-23T10:00:00.000Z', {
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: 'nao-publicar-maquina',
      cwd: 'nao-publicar-diretorio', perfil: 'nao-publicar-perfil', conta: 'nao-publicar-conta',
    }),
    evento('ork-com-campo', 'phase_dispatch', '2026-11-23T11:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-A');

  gravarThread(raiz, 'ork-com-reserva', [
    evento('ork-com-reserva', 'roadmap_reserva_liberada', '2026-11-23T09:00:00.000Z', { item: 'RM-B' }),
    evento('ork-com-reserva', 'gate_blocked', '2026-11-23T12:00:00.000Z',
      { fase: 'GO', motivo: 'runtime.quota-exhausted' }),
    evento('ork-com-reserva', 'phase_dispatch', '2026-11-23T12:30:00.000Z', { fase: 'PLAN' }),
  ]);

  gravarThread(raiz, 'ork-sem-item', [
    evento('ork-sem-item', 'gate_blocked', '2026-11-23T13:00:00.000Z', { motivo: 'lease.busy' }),
    evento('ork-sem-item', 'gate_blocked', '2026-11-23T13:05:00.000Z', { motivo: 'tree.blocked' }),
  ]);
  gravarThread(raiz, 'ork-reserva-incompleta', [
    evento('ork-reserva-incompleta', 'roadmap_reserva_pendente', '2026-11-23T09:00:00.000Z'),
    evento('ork-reserva-incompleta', 'slot_refused', '2026-11-23T13:10:00.000Z', { motivo: 'lease.busy' }),
  ]);
  gravarThread(raiz, 'ork-divergente', [
    evento('ork-divergente', 'roadmap_reserva_liberada', '2026-11-23T09:00:00.000Z', { item: 'RM-OUTRO' }),
    evento('ork-divergente', 'gate_blocked', '2026-11-23T13:20:00.000Z', { motivo: 'lease.busy' }),
  ], 'RM-C');
  gravarThread(raiz, 'ork-so-limite', [
    evento('ork-so-limite', 'phase_dispatch', '2026-11-23T14:00:00.000Z', { fase: 'GO' }),
  ]);
  gravarThread(raiz, 'ork-ledger-corrompido', [], 'RM-A');
  fs.appendFileSync(path.join(raiz, '.orkastery', 'threads', 'ork-ledger-corrompido', 'ledger.jsonl'),
    'linha-ilegivel-nao-publicar\n');

  const consulta = consultarFluxoDosItens(raiz, { agora: AGORA, fuso: FUSO_DE_BRASILIA });
  assert.deepEqual(consulta.janela,
    { inicio: '2026-11-23T03:00:00.000Z', fim: AGORA });
  assert.deepEqual(consulta.itens.map((item) => item.item), ['RM-A', 'RM-B']);
  assert.deepEqual(consulta.lacunasGlobais.map((lacuna) => lacuna.codigo),
    ['item_divergente', 'ledger_corrompido_sem_classificacao', 'reserva_sem_item', 'thread_sem_item']);
  assert.equal(consulta.lacunasGlobais.filter((lacuna) => lacuna.codigo === 'thread_sem_item').length, 1);
  assert.equal(consulta.lacunasGlobais.some((lacuna) => lacuna.thread === 'ork-so-limite'), false);
  assert.equal(JSON.stringify(consulta).includes('linha-ilegivel-nao-publicar'), false);
  assert.deepEqual(consulta.itens.find((item) => item.item === 'RM-A')?.vinculos, [
    { thread: 'ork-com-campo', fonte: 'thread:roadmap' },
    { thread: 'ork-ledger-corrompido', fonte: 'thread:roadmap' },
  ]);
  assert.deepEqual(consulta.itens.find((item) => item.item === 'RM-B')?.vinculos,
    [{ thread: 'ork-com-reserva', fonte: 'ledger:reserva' }]);

  const explicita = { inicio: '2026-11-16T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' };
  assert.deepEqual(consultarFluxoDosItens(raiz, { janela: explicita }).janela, explicita);
});

test('RM-071 F1: texto e JSON representam o mesmo resultado sem campos operacionais', (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-superficie-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  gravarThread(raiz, 'ork-superficie', [
    evento('ork-superficie', 'gate_blocked', '2026-11-23T10:00:00.000Z', {
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: 'nao-publicar-maquina',
      cwd: 'nao-publicar-diretorio', perfil: 'nao-publicar-perfil', conta: 'nao-publicar-conta',
    }),
    evento('ork-superficie', 'phase_dispatch', '2026-11-23T11:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-SUPERFICIE');

  const consulta = consultarFluxoDosItens(raiz, { agora: AGORA, fuso: FUSO_DE_BRASILIA });
  definirFusoDoDono(FUSO_DE_BRASILIA);
  ativarLocale('pt-BR');
  t.after(() => { definirFusoDoDono(undefined); ativarLocale(undefined); });
  const texto = representarConsultaDoFluxoTexto(consulta);
  const json = representarConsultaDoFluxoJson(consulta);
  assert.deepEqual(JSON.parse(json), consulta);
  for (const esperado of ['RM-SUPERFICIE', '23/11 00:00', '27/11 12:00', 'Brasília',
    'thread:roadmap', 'dono', 'cota', 'vaga pesada', 'CI', 'máquina fora']) {
    assert.equal(texto.includes(esperado), true, esperado);
  }
  assert.equal(texto.includes(consulta.janela.inicio), false);
  assert.equal(texto.includes(consulta.janela.fim), false);
  assert.equal(json.includes(consulta.janela.inicio), true);
  assert.equal(json.includes(consulta.janela.fim), true);
  for (const funcao of ['F2', 'F8']) {
    assert.equal(texto.includes(`${funcao}: indisponível`), true, funcao);
    assert.equal(consulta.itens[0].funcoes[funcao as 'F2' | 'F8'], 'indisponível');
  }
  for (const proibido of ['nao-publicar-maquina', 'nao-publicar-diretorio',
    'nao-publicar-perfil', 'nao-publicar-conta']) {
    assert.equal(texto.includes(proibido), false, proibido);
    assert.equal(json.includes(proibido), false, proibido);
  }
  assert.equal(texto.includes('CI: sem denominador'), true);
  assert.equal(texto.includes('máquina fora: sem denominador'), true);
  assert.equal(texto.includes('CI: 0min'), false);
  ativarLocale('en');
  const textoEn = representarConsultaDoFluxoTexto(consulta);
  assert.equal(textoEn.includes('concurrent: none'), true);
  assert.equal(textoEn.includes('concurrent: nenhum'), false);
  assert.equal(textoEn.includes('CI: no denominator'), true);
});

/** O texto da semana de 23/11/2026, consultada em 27/11/2026 às 12:00 de Brasília, sem ano em nenhuma data. */
const TEXTO_DA_SEMANA_FIXA = [
  'Fluxo dos itens do roadmap',
  'Janela: 23/11 00:00 até 27/11 12:00',
  'Horários de Brasília.',
  '',
  'Item: RM-ANO',
  'Total único: 1h00',
  '• dono: 0min',
  '• cota: 1h00',
  '• vaga pesada: 0min',
  '• CI: sem denominador',
  '• máquina fora: sem denominador',
  '• 23/11 07:00 até 23/11 08:00 (1h00): cota; concorrentes: nenhum',
  '• cobertura dono: sem_fatos_elegiveis; usados 0 de 0',
  '• cobertura cota: calculada; usados 1 de 1',
  '• cobertura vaga pesada: sem_fatos_elegiveis; usados 0 de 0',
  '• cobertura CI: desconhecida; usados indisponível de indisponível',
  '• cobertura máquina fora: desconhecida; usados indisponível de indisponível',
  '• lacuna cobertura_denominador_desconhecido; motivo CI; fonte contrato:ork.fluxo-do-item/v1',
  '• lacuna cobertura_denominador_desconhecido; motivo máquina fora; fonte contrato:ork.fluxo-do-item/v1',
  'Threads consideradas: ork-ano',
  '• vínculo ork-ano: thread:roadmap',
  'Funções indisponíveis: F2: indisponível, F3: indisponível, F4: indisponível, F5: indisponível, F6: indisponível, ' +
    'F7: indisponível, F8: indisponível',
].join('\n');

// B2 do CHECK do GO: o ano das datas sai do instante da consulta. O relógio do processo vai a outro ano, para a frente e
// para trás, e a um instante do mesmo ano fora da semana; o texto não muda em nenhum deles.
test('RM-071 F1: o texto omite o ano pelo instante da consulta, com o relógio do processo em outro ano', (t) => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm071-ano-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  gravarThread(raiz, 'ork-ano', [
    evento('ork-ano', 'gate_blocked', '2026-11-23T10:00:00.000Z', { fase: 'GO', motivo: 'runtime.quota-exhausted' }),
    evento('ork-ano', 'phase_dispatch', '2026-11-23T11:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-ANO');
  const semana = consultarFluxoDosItens(raiz, { agora: AGORA, fuso: FUSO_DE_BRASILIA });
  // A semana que cruza o ano, consultada em 01/01/2027: só o início, de 2026, leva o ano.
  const virada = consultarFluxoDosItens(raiz, { agora: '2027-01-01T15:00:00.000Z', fuso: FUSO_DE_BRASILIA });
  definirFusoDoDono(FUSO_DE_BRASILIA);
  ativarLocale('pt-BR');
  t.after(() => { definirFusoDoDono(undefined); ativarLocale(undefined); });
  for (const relogio of ['2027-01-05T15:00:00.000Z', '2025-06-15T15:00:00.000Z', '2026-03-10T15:00:00.000Z']) {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(relogio) });
    try {
      assert.equal(new Date().toISOString(), relogio, 'o relógio do processo está no instante pedido');
      assert.equal(representarConsultaDoFluxoTexto(semana), TEXTO_DA_SEMANA_FIXA, relogio);
      assert.equal(representarConsultaDoFluxoTexto(virada).split('\n')[1], 'Janela: 28/12/2026 00:00 até 01/01 12:00', relogio);
    } finally {
      t.mock.timers.reset();
    }
  }
});

test('RM-071 F1: a semana corrente pode estar vazia no instante exato de abertura', () => {
  assert.deepEqual(janelaDaSemanaCorrente({ agora: '2026-11-23T03:00:00.000Z', fuso: FUSO_DE_BRASILIA }),
    { inicio: '2026-11-23T03:00:00.000Z', fim: '2026-11-23T03:00:00.000Z' });
});

// D4 (ratificada pelo dono): `ork roadmap fluxo <item> [--json]`, chamado no processo do teste pelo `main` compilado
// pelo build:test, sem `core/dist/index.js` como processo filho. B1 do CHECK do GO: cada teste do comando para o relógio
// do processo na quarta-feira 25/11/2026 às 12:00 de Brasília, no meio da semana dos fatos, que são fixos, em todas as
// chamadas; o texto é comparado inteiro, inclusive a linha da janela, e o JSON traz a janela inteira.

/** Segunda-feira 23/11/2026 à meia-noite de Brasília, o início da semana do relógio fixo. */
const SEGUNDA = '2026-11-23T03:00:00.000Z';
/** Quarta-feira 25/11/2026 às 12:00 de Brasília, o instante de todas as chamadas do comando. */
const QUARTA = '2026-11-25T15:00:00.000Z';
const PT = 'pt_BR.UTF-8';
const EN = 'en_US.UTF-8';
const USO = 'uso: ork roadmap fluxo <RM-NNN> [--json]';
const SINTAXE = 'roadmap fluxo <RM-NNN> [--json]';
const RAIZ = path.resolve(__dirname, '../../..');
const DADOS: DadosDaAjuda = { versao: '9.9.9', modos: 4, segredos: 'S', tags: '#Classic #Maestro #Auto #Fast' };
const PROIBIDOS = ['nao-publicar-maquina', 'nao-publicar-diretorio', 'nao-publicar-perfil', 'nao-publicar-conta'];

interface ProjetoDoFluxo { dir: string; casa: string }

/**
 * Um projeto com as paginas RM-071, RM-072 e RM-073, uma thread de cada um dos dois primeiros itens e uma thread sem
 * item, com fatos fixos na terça; a RM-073 tem pagina e nenhuma thread ligada.
 */
function projetoDoFluxo(t: TestContext): ProjetoDoFluxo {
  const p = projetoTemporario('rm071-fluxo');
  const casa = dirTemporario('rm071-fluxo-casa');
  definirFusoDoDono(FUSO_DE_BRASILIA);
  t.after(() => { p.limpar(); fs.rmSync(casa, { recursive: true, force: true }); definirFusoDoDono(undefined); ativarLocale(undefined); });
  fs.mkdirSync(path.join(p.dir, 'docs', 'roadmap'), { recursive: true });
  for (const pagina of ['RM-071-fluxo-simulado', 'RM-072-outro-simulado', 'RM-073-sem-thread-simulado']) {
    fs.writeFileSync(path.join(p.dir, 'docs', 'roadmap', `${pagina}.md`), `# ${pagina}\n`);
  }
  gravarThread(p.dir, 'ork-fluxo-campo', [
    evento('ork-fluxo-campo', 'gate_blocked', '2026-11-24T13:00:00.000Z', {
      fase: 'GO', motivo: 'runtime.quota-exhausted', maquina: PROIBIDOS[0], cwd: PROIBIDOS[1], perfil: PROIBIDOS[2], conta: PROIBIDOS[3],
    }),
    evento('ork-fluxo-campo', 'phase_dispatch', '2026-11-24T14:00:00.000Z', { fase: 'CHECK' }),
  ], 'RM-071');
  gravarThread(p.dir, 'ork-fluxo-outro', [
    evento('ork-fluxo-outro', 'gate_blocked', '2026-11-24T13:00:00.000Z', { fase: 'GO', motivo: 'runtime.quota-exhausted' }),
    evento('ork-fluxo-outro', 'phase_dispatch', '2026-11-24T14:30:00.000Z', { fase: 'PLAN' }),
  ], 'RM-072');
  gravarThread(p.dir, 'ork-fluxo-sem-item', [
    evento('ork-fluxo-sem-item', 'gate_blocked', '2026-11-24T13:00:00.000Z', { motivo: 'lease.busy' }),
  ]);
  return { dir: p.dir, casa };
}

/** B1 do CHECK do GO: o relógio do processo fica parado na QUARTA durante todas as chamadas do comando do teste. */
function comRelogioDoComando(t: TestContext, corpo: () => void): void {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(QUARTA) });
  try {
    corpo();
  } finally {
    t.mock.timers.reset();
  }
}

/** A CLI no processo do teste, com ambiente montado do zero: sem ORK_PROJETO, HOME proprio e a lingua pedida. */
function cli(p: ProjetoDoFluxo, lingua: string, ...args: string[]): SaidaDaCli {
  return cliNoProcesso({ cwd: p.dir, args, env: {
    HOME: p.casa, PATH: process.env.PATH ?? '', LANG: lingua, TZ: FUSO_DE_BRASILIA,
    ORK_USUARIO_DIR: path.join(p.casa, '.orkastery'), ORK_MAQUINA: 'pc-fluxo', ORK_REDE_PUBLICAR: '0', ORK_FABRICA_PUBLICAR: '0',
  } });
}

const FUNCOES_INDISPONIVEIS = 'F2: indisponível, F3: indisponível, F4: indisponível, F5: indisponível, F6: indisponível, ' +
  'F7: indisponível, F8: indisponível';

/** O texto pt-BR inteiro de `ork roadmap fluxo RM-071` na QUARTA, com a linha da janela. */
const TEXTO_DO_COMANDO = [
  'Fluxo dos itens do roadmap',
  'Janela: 23/11 00:00 até 25/11 12:00',
  'Horários de Brasília.',
  '',
  'Item: RM-071',
  'Total único: 1h00',
  '• dono: 0min',
  '• cota: 1h00',
  '• vaga pesada: 0min',
  '• CI: sem denominador',
  '• máquina fora: sem denominador',
  '• 24/11 10:00 até 24/11 11:00 (1h00): cota; concorrentes: nenhum',
  '• cobertura dono: sem_fatos_elegiveis; usados 0 de 0',
  '• cobertura cota: calculada; usados 1 de 1',
  '• cobertura vaga pesada: sem_fatos_elegiveis; usados 0 de 0',
  '• cobertura CI: desconhecida; usados indisponível de indisponível',
  '• cobertura máquina fora: desconhecida; usados indisponível de indisponível',
  '• lacuna cobertura_denominador_desconhecido; motivo CI; fonte contrato:ork.fluxo-do-item/v1',
  '• lacuna cobertura_denominador_desconhecido; motivo máquina fora; fonte contrato:ork.fluxo-do-item/v1',
  'Threads consideradas: ork-fluxo-campo',
  '• vínculo ork-fluxo-campo: thread:roadmap',
  `Funções indisponíveis: ${FUNCOES_INDISPONIVEIS}`,
  '',
  'Lacunas globais de vínculo',
  '• lacuna thread_sem_item; fonte thread:roadmap',
  '',
].join('\n');

/** O mesmo texto em inglês: a data sai em ISO, com o ano. */
const TEXTO_DO_COMANDO_EN = [
  'Roadmap item flow',
  'Window: 2026-11-23 00:00 to 2026-11-25 12:00',
  'Times in Brasília time.',
  '',
  'Item: RM-071',
  'Unique total: 1h00',
  '• dono: 0min',
  '• cota: 1h00',
  '• vaga pesada: 0min',
  '• CI: no denominator',
  '• máquina fora: no denominator',
  '• 2026-11-24 10:00 to 2026-11-24 11:00 (1h00): cota; concurrent: none',
  '• dono coverage: sem_fatos_elegiveis; used 0 of 0',
  '• cota coverage: calculada; used 1 of 1',
  '• vaga pesada coverage: sem_fatos_elegiveis; used 0 of 0',
  '• CI coverage: desconhecida; used unavailable of unavailable',
  '• máquina fora coverage: desconhecida; used unavailable of unavailable',
  '• gap cobertura_denominador_desconhecido; reason CI; source contrato:ork.fluxo-do-item/v1',
  '• gap cobertura_denominador_desconhecido; reason máquina fora; source contrato:ork.fluxo-do-item/v1',
  'Threads considered: ork-fluxo-campo',
  '• link ork-fluxo-campo: thread:roadmap',
  `Unavailable functions: ${FUNCOES_INDISPONIVEIS}`,
  '',
  'Global linkage gaps',
  '• gap thread_sem_item; source thread:roadmap',
  '',
].join('\n');

test('RM-071 F1: ork roadmap fluxo aceita um item e imprime texto e JSON do mesmo resultado do item', (t) => {
  const p = projetoDoFluxo(t);
  comRelogioDoComando(t, () => {
    const json = cli(p, PT, 'roadmap', 'fluxo', 'RM-071', '--json');
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr, '');
    const consulta = JSON.parse(json.stdout) as ConsultaDoFluxo;
    assert.equal(consulta.contrato, 'ork.consulta-fluxo/v1');
    assert.deepEqual(consulta.janela, { inicio: SEGUNDA, fim: QUARTA });
    assert.deepEqual(consulta.itens.map((item) => [item.item, item.totalMs, item.threads]),
      [['RM-071', 3_600_000, ['ork-fluxo-campo']]]);
    assert.deepEqual(consulta.lacunasGlobais.map((lacuna) => [lacuna.codigo, lacuna.thread]),
      [['thread_sem_item', 'ork-fluxo-sem-item']]);
    // O JSON é a consulta pura do mesmo instante, recortada no item pedido.
    const pura = consultarFluxoDosItens(p.dir, { agora: QUARTA, fuso: FUSO_DE_BRASILIA });
    assert.deepEqual(consulta, { ...pura, itens: pura.itens.filter((item) => item.item === 'RM-071') });
    // O item passa pela conferencia da reserva: a caixa do argumento nao muda o item consultado.
    assert.equal(cli(p, PT, 'roadmap', 'fluxo', 'rm-071', '--json').stdout, json.stdout);
    const texto = cli(p, PT, 'roadmap', 'fluxo', 'RM-071');
    assert.equal(texto.status, 0, texto.stderr);
    assert.equal(texto.stderr, '');
    assert.equal(texto.stdout, TEXTO_DO_COMANDO);
    ativarLocale('pt-BR');
    assert.equal(texto.stdout, `${representarConsultaDoFluxoTexto(consulta)}\n`);
    assert.equal(texto.stdout.includes('RM-072'), false);
    assert.equal(json.stdout.includes('RM-072'), false);
    for (const proibido of PROIBIDOS) {
      assert.equal(texto.stdout.includes(proibido), false, proibido);
      assert.equal(json.stdout.includes(proibido), false, proibido);
    }
  });
});

// S2 do CHECK do GO, recusada na forma do JSON: o item com página e sem thread ligada segue sem resultado do item, a
// consulta pura recortada nele; o texto diz que nenhum item tem vínculo, sem sugerir um filtro de janela.
test('RM-071 F1: ork roadmap fluxo de item sem thread ligada sai sem resultado do item e com itens vazio', (t) => {
  const p = projetoDoFluxo(t);
  comRelogioDoComando(t, () => {
    const texto = cli(p, PT, 'roadmap', 'fluxo', 'RM-073');
    assert.deepEqual([texto.status, texto.stderr], [0, '']);
    assert.equal(texto.stdout, [
      'Fluxo dos itens do roadmap',
      'Janela: 23/11 00:00 até 25/11 12:00',
      'Horários de Brasília.',
      'Nenhum item com vínculo inequívoco.',
      '',
      'Lacunas globais de vínculo',
      '• lacuna thread_sem_item; fonte thread:roadmap',
      '',
    ].join('\n'));
    assert.ok(cli(p, EN, 'roadmap', 'fluxo', 'RM-073').stdout.includes('\nNo item has an unambiguous link.\n'));
    const json = cli(p, PT, 'roadmap', 'fluxo', 'RM-073', '--json');
    assert.equal(json.status, 0, json.stderr);
    const consulta = JSON.parse(json.stdout) as ConsultaDoFluxo;
    assert.deepEqual(consulta.itens, []);
    assert.deepEqual(consulta.janela, { inicio: SEGUNDA, fim: QUARTA });
    assert.deepEqual(consulta.lacunasGlobais.map((lacuna) => [lacuna.codigo, lacuna.thread]),
      [['thread_sem_item', 'ork-fluxo-sem-item']]);
  });
});

test('RM-071 F1: ork roadmap fluxo recusa uso inválido com saída 2 e o uso do catálogo', (t) => {
  const p = projetoDoFluxo(t);
  comRelogioDoComando(t, () => {
    for (const args of [[], ['RM-071', 'RM-072'], ['RM-071', '--desde', 'x']]) {
      const r = cli(p, PT, 'roadmap', 'fluxo', ...args);
      assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', `${USO}\n`], args.join(' ') || 'sem item');
    }
    // S1 do CHECK do GO: com a opção json presente, até com valor, a recusa sai em JSON no stderr. Em `--json RM-071`
    // o parser lê o item como valor da opção.
    for (const args of [['RM-071', 'RM-072', '--json'], ['RM-071', '--json=sim'], ['--json', 'RM-071']]) {
      const recusa = cli(p, PT, 'roadmap', 'fluxo', ...args);
      assert.deepEqual([recusa.status, recusa.stdout], [2, ''], args.join(' '));
      assert.deepEqual(JSON.parse(recusa.stderr), { error: 'roadmap.fluxo.uso', message: USO }, args.join(' '));
    }
    const ingles = cli(p, EN, 'roadmap', 'fluxo');
    assert.deepEqual([ingles.status, ingles.stdout, ingles.stderr], [2, '', 'usage: ork roadmap fluxo <RM-NNN> [--json]\n']);
    const recusasDoItem = [
      ['XX-1', '"XX-1" nao e um item do roadmap (esperado RM-NNN)'],
      ['RM-999', 'RM-999 nao existe em docs/roadmap'],
    ];
    for (const [item, mensagem] of recusasDoItem) {
      const texto = cli(p, PT, 'roadmap', 'fluxo', item);
      assert.deepEqual([texto.status, texto.stdout, texto.stderr], [1, '', `erro: roadmap.item: ${mensagem}\n`], item);
      const json = cli(p, PT, 'roadmap', 'fluxo', item, '--json');
      assert.deepEqual([json.status, json.stdout], [1, ''], `${item} --json`);
      assert.deepEqual(JSON.parse(json.stderr), { error: 'roadmap.item', message: mensagem }, `${item} --json`);
    }
  });
});

test('RM-071 F1: a rota roadmap fluxo segue o locale no texto e fica fora dele no --json', (t) => {
  assert.equal(chaveDoLocale(['roadmap', 'fluxo', 'RM-071'], {}), 'roadmap fluxo');
  assert.equal(cobreLocale(['roadmap', 'fluxo', 'RM-071'], {}), true);
  assert.equal(cobreLocale(['roadmap', 'fluxo', 'RM-071'], { json: true }), false);
  const p = projetoDoFluxo(t);
  comRelogioDoComando(t, () => {
    const en = cli(p, EN, 'roadmap', 'fluxo', 'RM-071');
    assert.equal(en.status, 0, en.stderr);
    assert.equal(en.stdout, TEXTO_DO_COMANDO_EN);
    assert.equal(cli(p, PT, 'roadmap', 'fluxo', 'RM-071').stdout, TEXTO_DO_COMANDO);
    const jsonEn = cli(p, EN, 'roadmap', 'fluxo', 'RM-071', '--json').stdout;
    assert.equal(jsonEn, cli(p, PT, 'roadmap', 'fluxo', 'RM-071', '--json').stdout);
    assert.deepEqual((JSON.parse(jsonEn) as ConsultaDoFluxo).janela, { inicio: SEGUNDA, fim: QUARTA });
  });
});

test('RM-071 F1: a sintaxe de roadmap fluxo é a mesma na ajuda e nas duas referências', () => {
  for (const lingua of ['pt-BR', 'en'] as const) {
    const linhas = msg(lingua).ajuda.texto(DADOS).split('\n').filter((linha) => linha.startsWith('  roadmap fluxo '));
    assert.equal(linhas.length, 1, lingua);
    assert.ok(linhas[0].startsWith(`  ${SINTAXE} `), `${lingua}: ${linhas[0]}`);
  }
  for (const arquivo of ['docs/referencia/cli.md', 'docs/referencia/cli.en.md']) {
    const linhas = fs.readFileSync(path.join(RAIZ, arquivo), 'utf8').split('\n').filter((linha) => linha.includes('`ork roadmap fluxo'));
    assert.equal(linhas.length, 1, arquivo);
    assert.ok(linhas[0].startsWith(`| \`ork ${SINTAXE}\` | `), `${arquivo}: ${linhas[0]}`);
    for (const literal of ['`dono`', '`cota`', '`vaga pesada`', '`CI`', '`máquina fora`', '`desconhecida`', '`indisponível`',
      '`roadmap.item`', '`ork.consulta-fluxo/v1`']) {
      assert.ok(linhas[0].includes(literal), `${arquivo}: ${literal}`);
    }
  }
});
