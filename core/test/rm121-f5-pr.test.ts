/**
 * RM-121 F5: o PR da memória obrigatória no repositório da rede. O Git é real, sobre repositórios da pasta do teste, e a
 * forja é a de `apoio-forja-do-time.ts`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { digest } from '../src/company-brain-contract';
import { lerListaLocal } from '../src/dado-privado';
import { checarFilaDoTime } from '../src/doctor-fila-do-time';
import { Locale, comLocale } from '../src/locale';
import type { ProjetoNoPanorama } from '../src/network-roadmap';
import { dirDoCache, prepararCache } from '../src/rede';
import { CONTRATO_INSCRICAO_EMPRESA, CONTRATO_POLITICA_EMPRESA, ReferenciaDaForja } from '../src/rede-empresa-contrato';
import { publicarNaRedeEmpresa } from '../src/rede-empresa-publicacao';
import { lerHistoriaDaEmpresa, portaGitDaRedeEmpresa } from '../src/rede-empresa-transporte';
import { executarCliDoTime } from '../src/team-cli';
import { OpcoesDaConfirmacao, confirmarNoTerminal } from '../src/team-confirmation';
import { emitirProva } from '../src/team-confirmation-proof';
import { OpcoesDaEntrega, descartarItem, enfileirarMemoria, entregarFila, refazerItem, reenviarItem } from '../src/team-delivery';
import { personIdDaInscricao } from '../src/team-destination';
import { CamposDaMarcacao, RecusaDaMarcacao, criarRascunho, montarRegistro } from '../src/team-draft';
import { hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { abrirPrDaMemoria, dadosPrivadosNoPr, destinoDoPr } from '../src/team-mandatory-pr';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { DestinoDoPr, EstadoDoItem, gravarDestinoDoPr, lerDestinoDoPr, lerItem, listarFila } from '../src/team-queue';
import type { PedidoComMemoria } from '../src/team-review-contract';
import { PRAZO_DO_ORKMIND_MS } from '../src/team-transport';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import {
  COLETIVO, CONTA, ForjaDeTeste, HOSTS, Metodo, PESSOAL, TipoDaForja, branchesDe, commitarNaForja, criarDestinoPorOutraPessoa, criarForjaDeTeste,
  gitDaForja, pontaDe,
} from './apoio-forja-do-time';
import { http } from './forja-cli-falsa';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, foto, itemDoCatalogo, marcacao, recusa } from './apoio-marcacao-ao-time';

/** O mesmo objeto que o produto importa, para o teste poder observar as chamadas. */
const childProcess: typeof import('node:child_process') = require('node:child_process');

const ITENS = CATALOGO as ItemDoCatalogo[];
const FORJAS: readonly TipoDaForja[] = ['github', 'gitlab'], METODOS: readonly Metodo[] = ['merge', 'squash'];
const DESTINO = 'ork/memoria-do-time', INSCRICAO = 'inscricao-exemplo';
const branchDe = (hash: string): string => `ork/memoria-obrigatoria-${hash.slice(0, 16)}`;
const arquivoDe = (hash: string): string => `memorias/${hash}.json`;

interface CasaDoPr extends CasaDaMarcacao {
  forja: ForjaDeTeste; tipo: TipoDaForja;
  /** Um pedido de memória obrigatória, assinado, e o hash dele. */
  memoria(titulo?: string): { pedido: PedidoComMemoria; hash: string };
  abrir(pedido: PedidoComMemoria): ReturnType<typeof abrirPrDaMemoria>;
}

/** Uma casa com a forja falsa, os dois repositórios e a inscrição que aponta para eles. */
const comForja = (tipo: TipoDaForja, executar: (c: CasaDoPr) => void): Promise<void> => comCasaDaMarcacao((casa) => {
  const { env, pasta, destino } = casa, forja = criarForjaDeTeste(pasta, tipo, env);
  casa.guardarCatalogo('builder');
  executar({
    ...casa, forja, tipo,
    memoria: (titulo = 'Usar a fila em disco') => {
      const registro = montarRegistro({ ...marcacao({ titulo, importancia: 'mandatory' }), id: randomUUID() }, destino, ITENS, env);
      const pedido = montarPedido({
        requestId: randomUUID(), tenantId: destino.tenantId, teamId: destino.timeId, personId: personIdDaInscricao(INSCRICAO, env),
        maquina: lerChaveDaMaquina(env), hora: casa.relogio(), operacao: 'memory.submit', registro, catalogo: ITENS,
      }) as PedidoComMemoria;
      return { pedido, hash: hashDoPedido(pedido) };
    },
    abrir: (pedido) => abrirPrDaMemoria({ pedido, inscricaoId: INSCRICAO, destino: destinoDoPr(INSCRICAO, env) }, { ...forja.opcoes, env }),
  });
});
async function nasDuasForjas(executar: (c: CasaDoPr) => void): Promise<void> {
  for (const tipo of FORJAS) await comForja(tipo, executar);
}

/** Muda variáveis do processo enquanto `executar` roda. */
function comVariaveis<T>(variaveis: Record<string, string | undefined>, executar: () => T): T {
  const trocar = (v: Record<string, string | undefined>): void => {
    for (const [nome, valor] of Object.entries(v)) if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor;
  };
  const antes = Object.fromEntries(Object.keys(variaveis).map((nome) => [nome, process.env[nome]]));
  trocar(variaveis);
  try { return executar(); } finally { trocar(antes); }
}

const paisDe = (repo: string, commit: string): string[] => gitDaForja(repo, ['show', '-s', '--format=%P', commit]).split(' ').filter(Boolean);
const arquivosDe = (repo: string, commit: string): string[] => gitDaForja(repo, ['ls-tree', '-r', '--name-only', commit]).split('\n').filter(Boolean);
const casaDoCache = (tipo: TipoDaForja) => ({ forja: tipo, host: HOSTS[tipo], dono: COLETIVO.split('/')[0], repositorio: COLETIVO.split('/')[1], origem: 'opcao' as const });
/** O cache do coletivo desta casa, pronto como o produto o deixa. */
const cacheDe = ({ tipo, env, forja }: CasaDoPr): string => prepararCache(casaDoCache(tipo), forja.coletivo, null, 'ork-network', env);

/* A fila: o que o item guarda depois de cada resposta da instância e da forja. */

const ATENDE = { padrao: { faz: 'atende' as const } }, FORA_DO_AR = { padrao: { faz: 'responde' as const, texto: '', codigo: 1 } };
const recusaCom = (motivo: string) => ({ padrao: { faz: 'recusa' as const, motivo } });
const opcoesDe = ({ env, relogio, forja }: CasaDoPr): OpcoesDaEntrega => ({ env, relogio, forja: forja.opcoes });
interface Envio { id: string; hash: string }
/** Põe na fila uma memória já confirmada, um segundo depois da anterior. Só a obrigatória tem PR, como a prévia mostra. */
function enviar(c: CasaDoPr, importancia: 'mandatory' | 'important' = 'mandatory', pr: DestinoDoPr | null = importancia === 'mandatory' ? destinoDoPr(INSCRICAO, c.env) : null): Envio {
  c.andar(1000);
  const { env, destino, relogio } = c, { tenantId, timeId } = destino, id = randomUUID();
  const registro = montarRegistro({ ...marcacao({ titulo: TITULO, importancia }), id: randomUUID() }, destino, ITENS, env);
  const prova = emitirProva({ registroSha256: digest(registro), tenantId, timeId, pr });
  return { id, hash: enfileirarMemoria({ registro, catalogo: ITENS, destino, requestId: id, criadoEm: relogio().toISOString(), pr, prova }, { env, relogio }).requestHash };
}
const TITULO = 'Título que a fila não mostra';
const estadoDe = ({ env }: CasaDoPr, { id }: Envio): EstadoDoItem | null | undefined => lerItem(id, env)?.estado;
const naFila = ({ env }: CasaDoPr): string[] => listarFila(env).map((item) => item.requestId);
const arquivoDoDestino = ({ time }: CasaDoPr, { id }: Envio): string => path.join(time, 'pr', `${id}.json`);
const recebidoEm = ({ env }: CasaDoPr, { id }: Envio): string | null | undefined => {
  const lido = lerDestinoDoPr(id, env);
  return lido === null || lido === 'ilegivel' ? undefined : lido.recebidoEm;
};
/** A memória está na instância, o PR falhou com este motivo, e a fila tenta de novo sozinha ou espera o builder. */
function conferirFaltaPr(c: CasaDoPr, envio: Envio, motivo: string, sozinha: boolean): void {
  const estado = estadoDe(c, envio)!;
  assert.ok(Object.hasOwn(c.orkmind.guardados(), envio.id), motivo);
  assert.deepEqual([estado.ultimoMotivo, estado.esperaBuilder, estado.proximaTentativaEm !== null, estado.incerta], [motivo, !sozinha, sozinha, false], motivo);
  assert.equal(typeof recebidoEm(c, envio), 'string', motivo);
}

const abertos = ({ forja }: CasaDoPr) => forja.prs().map(({ numero, repositorio, origem, destino, arquivos }) => ({ numero, repositorio, origem, destino, arquivos }));

test('RM121F5-PR falsa: a forja falsa abre, lista e mescla nas duas formas, e recusa PR sem história em comum', () => nasDuasForjas((c) => {
  const { forja, tipo } = c, repo = forja.coletivo, github = tipo === 'github';
  const pedir = (metodo: string, caminho: string, corpo?: unknown) => {
    const args = ['api', '-i', '--method', metodo, caminho];
    const r = forja.opcoes.rodar({ cmd: github ? 'gh' : 'glab', args, prazoMs: 1000, maxBuffer: 1024, entrada: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const [cabecalho, texto] = [r.stdout.slice(0, r.stdout.indexOf('\r\n\r\n')), r.stdout.slice(r.stdout.indexOf('\r\n\r\n') + 4)];
    return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(cabecalho)?.[1]), corpo: JSON.parse(texto) as Record<string, any> };
  };
  const base = github ? `repos/${COLETIVO}` : `projects/${encodeURIComponent(COLETIVO)}`, lista = `${base}/${github ? 'pulls' : 'merge_requests'}`;
  const abrir = (origem: string) => pedir('POST', lista, github ? { head: origem, base: 'destino', title: 'Título', body: 'Corpo' }
    : { source_branch: origem, target_branch: 'destino', title: 'Título', description: 'Corpo' });
  const listar = (origem: string): Record<string, any>[] => github
    ? JSON.parse(forja.opcoes.rodar({ cmd: 'gh', args: ['pr', 'list', `--repo=github.com/${COLETIVO}`, `--head=${origem}`], prazoMs: 1000, maxBuffer: 1024 }).stdout)
    : pedir('GET', `${lista}?source_branch=${origem}&state=all`).corpo as unknown as Record<string, any>[];

  const inicio = commitarNaForja(repo, 'destino', 'inicio.txt', 'inicio\n');
  commitarNaForja(repo, 'sem-pai', 'a.txt', 'a\n');
  assert.equal(abrir('sem-pai').status, 422);
  assert.equal(abrir('main').status, 422);
  assert.equal(abrir('ausente').status, 422);
  assert.deepEqual(forja.prs(), []);
  for (const [i, metodo] of METODOS.entries()) {
    const numero = i + 1, origem = `origem-${metodo}`;
    gitDaForja(repo, ['update-ref', `refs/heads/${origem}`, inicio]);
    const head = commitarNaForja(repo, origem, `${metodo}.txt`, 'x\n');
    const aberto = abrir(origem);
    assert.equal(aberto.status, 201);
    assert.equal(aberto.corpo[github ? 'number' : 'iid'], numero);
    assert.equal(abrir(origem).status, github ? 422 : 409, 'um PR aberto por branch');
    assert.deepEqual(forja.prs()[i].arquivos, [`${metodo}.txt`]);
    assert.deepEqual(listar(origem).map((p) => [p[github ? 'number' : 'iid'], p.state]), [[numero, github ? 'OPEN' : 'opened']]);

    const antes = pontaDe(repo, 'destino')!, commit = forja.mesclar(numero, metodo, 77);
    assert.equal(pontaDe(repo, 'destino'), commit);
    assert.deepEqual(paisDe(repo, commit), metodo === 'merge' ? [antes, head] : [antes]);
    assert.deepEqual(listar(origem).map((p) => p.state), [github ? 'MERGED' : 'merged']);
    const { corpo } = pedir('GET', `${lista}/${numero}`);
    if (github) assert.deepEqual([corpo.merged, corpo.merge_commit_sha, corpo.merged_by], [true, commit, { id: 77 }]);
    else assert.deepEqual([corpo.state, corpo[`${metodo}_commit_sha`], corpo.merge_user], ['merged', commit, { id: 77 }]);
  }
  assert.deepEqual(arquivosDe(repo, 'destino'), ['inicio.txt', 'merge.txt', 'squash.txt']);
  assert.throws(() => forja.mesclar(1, 'merge'));
}));

test('RM121F5-PR campos: nada do que é só do time ou da pessoa vai para o PR, e o corpo diz como ler o conteúdo', () => nasDuasForjas((c) => {
  const { forja, abrir, env } = c, repo = forja.coletivo;
  const comando = '/close', titulo = `Avisar @todos sobre a fila ${comando}`, { pedido, hash } = c.memoria(titulo);
  const pessoa = { nome: 'Pessoa Exemplo', email: ['pessoa', 'maquina.exemplo'].join('@') };
  const doAmbiente = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((papel) =>
    [[`GIT_${papel}_NAME`, pessoa.nome], [`GIT_${papel}_EMAIL`, pessoa.email]]));
  const pr = comVariaveis(doAmbiente, () => abrir(pedido));

  const [aberto] = forja.prs(), branch = branchDe(hash), documento = gitDaForja(repo, ['show', `${branch}:${arquivoDe(hash)}`]);
  assert.deepEqual(pr, { numero: 1, url: `https://${HOSTS[c.tipo]}/${COLETIVO}/${c.tipo === 'github' ? 'pull' : '-/merge_requests'}/1` });
  assert.deepEqual(abertos(c), [{ numero: 1, repositorio: COLETIVO, origem: branch, destino: DESTINO, arquivos: [arquivoDe(hash)] }]);
  const { tenant_id, team_id, title, importance, context, layer_tags } = pedido.payload;
  assert.deepEqual(JSON.parse(documento), {
    schema: 'orkmind.team-memory-mandatory/v1', tenant_id, team_id, title, importance, context, layer_tags, request_hash: hash,
  });

  const commits = [branch, DESTINO].flatMap((b) => gitDaForja(repo, ['log', '--format=%an|%ae|%cn|%ce|%B', b]).split('\n').filter(Boolean));
  const publico = [documento, aberto.titulo, aberto.corpo, branch, DESTINO, ...commits, ...arquivosDe(repo, branch)].join('\n');
  const doTime = [pedido.payload.content, ...pedido.payload.content.split('\n'), pedido.person_id, pedido.payload.id, pedido.request_id, pedido.machine_id];
  for (const valor of [...doTime, pessoa.nome, pessoa.email, env.HOME!]) assert.ok(!publico.includes(valor), valor);
  // O autor e o committer de cada commit das duas branches.
  const autores = gitDaForja(repo, ['log', '--format=%an <%ae> %cn <%ce>', branch, DESTINO]).split('\n');
  const daRede = 'Orkastery Network <network@users.noreply.invalid>';
  assert.deepEqual(autores, [`${daRede} ${daRede}`, `${daRede} ${daRede}`]);

  // O título da memória só aparece no bloco de código, onde a forja não lê menção nem comando.
  assert.equal(aberto.titulo, `Memória obrigatória / Mandatory memory: ${team_id} (${hash.slice(0, 16)})`);
  const blocos = [...aberto.corpo.matchAll(/^```[a-z]+\n([\s\S]*?)\n```$/gm)].map((m) => m[1]);
  const fora = aberto.corpo.replace(/^```[a-z]+\n[\s\S]*?\n```$/gm, '');
  assert.deepEqual(blocos, [`ork memory time revisar ${hash}`, `ork memory time revisar ${hash}`, documento]);
  assert.ok(!fora.includes('@') && !fora.includes(comando) && !fora.includes('`' + '``'));
  assert.match(fora, /O conteúdo dela não está neste PR\.[\s\S]*Arquiteto ou Liderança[\s\S]*Its content is not in this PR\.[\s\S]*Architect or a Lead/);
  const leiaMe = gitDaForja(repo, ['show', `${DESTINO}:README.md`]);
  assert.match(leiaMe, /abre nesta branch os PRs das memórias obrigatórias[\s\S]*opens the PRs of the teams' mandatory memories/);
  // O repositório é privado: o texto diz quais campos o arquivo mostra, e não que eles são públicos.
  assert.doesNotMatch(leiaMe, /públic|public/i);
  assert.match(leiaMe.replace(/\s+/g, ' '), new RegExp('mostra o tenant, o time, o título, a importância, o contexto, as tags e o hash do envio de uma memória, sem o conteúdo.*' +
    'shows the tenant, team, title, importance, context, tags and submission hash of one memory, without its content'));
}));

test('RM121F5-PR ponta: a branch do PR parte de ork/memoria-do-time, e o PR mostra só a memória', async () => {
  for (const tipo of FORJAS) for (const metodo of METODOS) await comForja(tipo, (c) => {
    const { forja, abrir } = c, repo = forja.coletivo;
    const conferir = (hash: string, numero: number): void => {
      const pai = pontaDe(repo, DESTINO)!;
      assert.deepEqual(paisDe(repo, branchDe(hash)), [pai], `${tipo} ${metodo} ${numero}`);
      assert.deepEqual(forja.prs()[numero - 1].arquivos, [arquivoDe(hash)], `${tipo} ${metodo} ${numero}`);
    };
    const hashes: string[] = [];
    for (const numero of [1, 2, 3]) {
      commitarNaForja(repo, 'main', 'publicacao.json', `antes do PR ${numero}\n`);
      const { pedido, hash } = c.memoria(`Memória ${numero}`);
      assert.equal(abrir(pedido).numero, numero);
      conferir(hash, numero);
      forja.mesclar(numero, metodo);
      hashes.push(hash);
    }
    // Dois PRs abertos ao mesmo tempo partem da mesma ponta, e os dois entram.
    const juntos = [4, 5].map((numero) => {
      const { pedido, hash } = c.memoria(`Memória ${numero}`);
      assert.equal(abrir(pedido).numero, numero);
      conferir(hash, numero);
      return hash;
    });
    for (const numero of [4, 5]) forja.mesclar(numero, metodo);
    assert.deepEqual(arquivosDe(repo, DESTINO), ['README.md', ...[...hashes, ...juntos].map(arquivoDe).sort()]);
    // O destino nasceu sem pai, e a `main` não entrou nele.
    assert.equal(gitDaForja(repo, ['rev-list', '--first-parent', '--count', DESTINO]), '6');
  });
});

test('RM121F5-PR coletivo: o PR e as branches ficam no repositório da empresa, e o da pessoa não muda', () => nasDuasForjas((c) => {
  const { forja, env, tipo } = c, antes = pontaDe(forja.pessoal, 'main');
  assert.deepEqual(destinoDoPr(INSCRICAO, env), { forja: tipo, host: HOSTS[tipo], repositorio: COLETIVO, contaId: CONTA });
  const { pedido, hash } = c.memoria();
  c.abrir(pedido);
  assert.deepEqual(forja.prs().map((p) => p.repositorio), [COLETIVO]);
  assert.deepEqual(branchesDe(forja.coletivo), ['main', DESTINO, branchDe(hash)].sort());
  assert.deepEqual([branchesDe(forja.pessoal), pontaDe(forja.pessoal, 'main')], [['main'], antes]);
  assert.ok(forja.chamadas().every((chamada) => !chamada.includes(PESSOAL) && !chamada.includes(encodeURIComponent(PESSOAL))));
  // O destino mostrado na prévia precisa ser o da inscrição na hora da entrega.
  const outra = c.memoria('Outra'), destino = destinoDoPr(INSCRICAO, env), chamadas = forja.chamadas().length;
  for (const mudanca of [{ repositorio: PESSOAL }, { host: 'forja.exemplo.invalid' }, { forja: tipo === 'github' ? 'gitlab' as const : 'github' as const }]) {
    assert.throws(() => abrirPrDaMemoria({ pedido: outra.pedido, inscricaoId: INSCRICAO, destino: { ...destino, ...mudanca } }, { ...forja.opcoes, env }),
      recusa('memory.mandatory.repository-changed'));
  }
  assert.equal(forja.chamadas().length, chamadas);
}));

test('RM121F5-PR busca: a busca que falha não cria branch nem PR, e não é lida como lista vazia', () => nasDuasForjas((c) => {
  const { forja, abrir } = c, { pedido } = c.memoria();
  for (const reacao of ['cala', 503] as const) {
    forja.reagir('busca', reacao);
    assert.throws(() => abrir(pedido), recusa('forja.indisponivel'));
    assert.deepEqual([branchesDe(forja.coletivo), forja.prs()], [['main'], []]);
  }
  // O GitLab diz o código, e o GitHub responde com texto livre.
  forja.reagir('busca', 403);
  assert.throws(() => abrir(pedido), recusa(c.tipo === 'gitlab' ? 'forja.sem-permissao' : 'forja.indisponivel'));
  assert.deepEqual([branchesDe(forja.coletivo), forja.prs()], [['main'], []]);

  forja.reagir('busca', null);
  assert.equal(abrir(pedido).numero, 1);
  // Uma pessoa fecha o PR e apaga a branch dele. Sem a busca, o `ork` não sabe disso e não abre outro.
  forja.fechar(1);
  gitDaForja(forja.coletivo, ['update-ref', '-d', `refs/heads/${forja.prs()[0].origem}`]);
  forja.reagir('busca', 'cala');
  assert.throws(() => abrir(pedido), recusa('forja.indisponivel'));
  assert.deepEqual([branchesDe(forja.coletivo), forja.prs().length], [['main', DESTINO], 1]);
  forja.reagir('busca', null);
  assert.equal(abrir(pedido).numero, 1);
  assert.deepEqual([branchesDe(forja.coletivo), forja.prs().length], [['main', DESTINO], 1]);

  // Na fila, a memória recebida espera a próxima tentativa com o motivo da forja.
  const envio = enviar(c);
  forja.reagir('busca', 'cala');
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).faltaPr, true);
  conferirFaltaPr(c, envio, 'forja.indisponivel', true);
  assert.deepEqual([branchesDe(forja.coletivo), forja.prs().length], [['main', DESTINO], 1]);
}));

test('RM121F5-PR casa: o cache fica na pasta do env recebido, e a do processo não é criada', () => nasDuasForjas((c) => {
  const { env, forja, tipo, pasta } = c, doProcesso = path.join(pasta, 'processo'), casa = casaDoCache(tipo);
  comVariaveis({ ORK_USUARIO_DIR: doProcesso }, () => {
    c.abrir(c.memoria().pedido);
    const esperado = path.join(env.ORK_USUARIO_DIR!, 'rede');
    assert.equal(path.dirname(dirDoCache(casa, env)), esperado);
    assert.equal(cacheDe(c), dirDoCache(casa, env));
    assert.ok(fs.existsSync(path.join(dirDoCache(casa, env), '.git', 'HEAD')));
    assert.ok(!fs.existsSync(doProcesso));
    // Sem `env`, vale a do processo.
    const semEnv = prepararCache(casa, forja.coletivo, null, 'ork-network');
    assert.equal(path.dirname(semEnv), path.join(doProcesso, 'rede'));
    assert.equal(dirDoCache(casa), semEnv);
    assert.ok(fs.existsSync(path.join(semEnv, '.git', 'HEAD')));
  });
}));

test('RM121F5-PR incerto: com a resposta da abertura perdida, a chamada seguinte acha o PR e não abre outro', () => nasDuasForjas((c) => {
  const { forja, abrir } = c, { pedido } = c.memoria();
  forja.reagir('abertura', 'faz-e-cala');
  assert.throws(() => abrir(pedido), recusa('memory.mandatory.uncertain'));
  assert.equal(forja.prs().length, 1);
  assert.equal(abrir(pedido).numero, 1);
  forja.reagir('abertura', null);
  assert.equal(abrir(pedido).numero, 1);
  assert.equal(forja.prs().length, 1);
  assert.equal(forja.chamadas().filter((chamada) => chamada.startsWith('POST')).length, 1);
}));

test('RM121F5-PR recusabranch: branch recusada tem motivo próprio, e só a leitura que falha é incerta', () => nasDuasForjas((c) => {
  const { forja, abrir } = c, repo = forja.coletivo, primeira = c.memoria('Primeira'), segunda = c.memoria('Segunda');
  const recusada = (pedido: PedidoComMemoria, motivo: string, branches: string[]): void => {
    const prs = forja.prs().length;
    assert.throws(() => abrir(pedido), recusa(motivo));
    assert.deepEqual([branchesDe(repo), forja.prs().length], [branches.sort(), prs]);
  };
  const cache = cacheDe(c), pushurl = (valor: string | null): void => {
    gitDaForja(cache, ['config', '--local', ...(valor === null ? ['--unset', 'remote.origin.pushurl'] : ['remote.origin.pushurl', valor])]);
  };
  const semRemoto = path.join(c.pasta, 'nao-existe');

  // A de destino, com o push rejeitado e com o push que lança erro.
  forja.recusarBranch(DESTINO);
  recusada(primeira.pedido, 'memory.mandatory.branch-refused', ['main']);
  forja.recusarBranch(null);
  pushurl(semRemoto);
  recusada(primeira.pedido, 'memory.mandatory.branch-refused', ['main']);
  pushurl(null);
  assert.equal(abrir(primeira.pedido).numero, 1);

  // A do PR, das mesmas duas formas.
  const prontas = ['main', DESTINO, branchDe(primeira.hash)];
  forja.recusarBranch(branchDe(segunda.hash));
  recusada(segunda.pedido, 'memory.mandatory.branch-refused', [...prontas]);
  forja.recusarBranch(null);
  pushurl(semRemoto);
  recusada(segunda.pedido, 'memory.mandatory.branch-refused', [...prontas]);
  pushurl(null);

  // O push falha e a leitura seguinte também: não se sabe se a branch foi criada.
  forja.recusarBranch(branchDe(segunda.hash), 'mv HEAD HEAD.fora');
  assert.throws(() => abrir(segunda.pedido), recusa('memory.mandatory.uncertain'));
  // Nem a primeira leitura funciona.
  forja.recusarBranch(null);
  assert.throws(() => abrir(segunda.pedido), recusa('memory.mandatory.uncertain'));
  fs.renameSync(path.join(repo, 'HEAD.fora'), path.join(repo, 'HEAD'));
  assert.deepEqual([branchesDe(repo), forja.prs().length], [prontas.sort(), 1]);
  assert.equal(abrir(segunda.pedido).numero, 2);

  // Na fila, a memória é tentada de novo sozinha, e o PR sai quando a forja aceita a branch.
  const envio = enviar(c);
  forja.recusarBranch(branchDe(envio.hash));
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, 'memory.mandatory.branch-refused');
  conferirFaltaPr(c, envio, 'memory.mandatory.branch-refused', true);
  forja.recusarBranch(null);
  c.andar(61_000);
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, null);
  assert.deepEqual([naFila(c), forja.prs().length], [[], 3]);
}));

test('RM121F5-PR recusapr: a recusa da forja guarda o código dela, e a chamada seguinte usa a mesma branch', () => nasDuasForjas((c) => {
  const { forja, abrir } = c, { pedido, hash } = c.memoria();
  const casos: [number, string][] = [[403, 'forja.sem-permissao'], [422, 'forja.pedido-recusado'], [503, 'memory.mandatory.uncertain']];
  let ponta: string | null = null;
  for (const [status, motivo] of casos) {
    forja.reagir('abertura', status);
    assert.throws(() => abrir(pedido), recusa(motivo), String(status));
    ponta ??= pontaDe(forja.coletivo, branchDe(hash));
    assert.deepEqual([pontaDe(forja.coletivo, branchDe(hash)), forja.prs()], [ponta, []], String(status));
  }
  assert.notEqual(ponta, null);
  forja.reagir('abertura', null);
  assert.equal(abrir(pedido).numero, 1);
  assert.deepEqual([pontaDe(forja.coletivo, branchDe(hash)), forja.prs().map((p) => p.head)], [ponta, [ponta]]);

  const envio = enviar(c);
  for (const [status, motivo] of casos) {
    forja.reagir('abertura', status);
    assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, motivo, String(status));
    conferirFaltaPr(c, envio, motivo, true);
  }
  // A instância recebeu a memória uma vez, na primeira tentativa.
  assert.equal(c.orkmind.entradas().length, 2, 'o catálogo e a memória');
  forja.reagir('abertura', null);
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, null);
  assert.deepEqual([naFila(c), forja.prs().length], [[], 2]);
}));

test('RM121F5-PR disputa: a branch de destino que outra pessoa criou no meio serve, e a do PR só com o mesmo documento', () => nasDuasForjas((c) => {
  const { forja, abrir } = c, repo = forja.coletivo, { pedido, hash } = c.memoria();
  // A outra pessoa grava entre a leitura e o push: o gancho cria a branch com o commit dela e recusa o nosso.
  const dela = criarDestinoPorOutraPessoa(forja);
  gitDaForja(repo, ['update-ref', '-d', `refs/heads/${DESTINO}`]);
  forja.recusarBranch(DESTINO, `unset GIT_QUARANTINE_PATH; git update-ref refs/heads/${DESTINO} ${dela}`);
  assert.equal(abrir(pedido).numero, 1);
  assert.equal(pontaDe(repo, DESTINO), dela);
  assert.deepEqual(paisDe(repo, branchDe(hash)), [dela]);
  assert.deepEqual(abertos(c), [{ numero: 1, repositorio: COLETIVO, origem: branchDe(hash), destino: DESTINO, arquivos: [arquivoDe(hash)] }]);
  forja.recusarBranch(null);

  // A branch do PR com outro documento, ou sem ele, não é usada nem trocada.
  const outros: [string, string][] = [[arquivoDe('outro'), '{}\n'], ['memoria', '{']];
  for (const [i, [arquivo, conteudo]] of outros.entries()) {
    const outra = c.memoria(`Outra ${i}`), nome = arquivo === 'memoria' ? arquivoDe(outra.hash) : arquivo;
    gitDaForja(repo, ['update-ref', `refs/heads/${branchDe(outra.hash)}`, dela]);
    const alheia = commitarNaForja(repo, branchDe(outra.hash), nome, conteudo);
    assert.throws(() => abrir(outra.pedido), recusa('memory.mandatory.branch-conflict'), nome);
    assert.deepEqual([pontaDe(repo, branchDe(outra.hash)), forja.prs().length], [alheia, 1], nome);
  }
}));

test('RM121F5-PR rede: depois do merge, a RM-089 lê a história inteira da main e publica de novo', () => nasDuasForjas((c) => {
  const { forja, tipo, env } = c, repo = forja.coletivo, agora = c.relogio().toISOString();
  const rede: ReferenciaDaForja = { forja: tipo, host: HOSTS[tipo], caminho: COLETIVO }, projeto = { ...rede, caminho: 'empresa-exemplo/projeto' };
  const gravar = (arquivo: string, valor: unknown) => commitarNaForja(repo, 'main', arquivo, `${JSON.stringify(valor, null, 2)}\n`);
  gravar('politica.json', { contrato: CONTRATO_POLITICA_EMPRESA, versao: 'v1', saida: 'permitida', publicacaoMinima: 1 });
  gravar(`inscricoes/${INSCRICAO}.json`, {
    contrato: CONTRATO_INSCRICAO_EMPRESA, inscricaoId: INSCRICAO, rede, maestroRef: { forja: tipo, host: HOSTS[tipo], accountId: CONTA },
    loginAtual: 'login-exemplo', projetos: [projeto], politicaVersao: 'v1', estado: 'ativa', registradaEm: agora, aceitaEm: agora, atualizadaEm: agora,
  });
  const porta = portaGitDaRedeEmpresa(cacheDe(c));
  const publicar = (item: string): void => {
    const panorama = {
      projeto: { nome: 'projeto', forja: tipo, clone: null, base: 'main', origem: 'cwd', fuso: 'UTC' }, reservas: null, maquinas: null, fontes: [], lacunas: [],
      roadmap: { grupos: [{ itens: [{ id: item, grupo: 'desenvolvimento' }] }] },
    } as unknown as ProjetoNoPanorama;
    const r = publicarNaRedeEmpresa(porta, {
      inscricaoId: INSCRICAO, projetoRef: 'projeto-exemplo', projeto, panorama, conta: { accountId: CONTA, login: 'login-exemplo' }, forja: tipo,
      host: HOSTS[tipo], agora, env, privacidade: {
        raiz: '', excecoes: { presente: false, emailsPermitidos: [], excecoes: [] },
        lista: { presente: false, procurada: [], lidos: [], termos: [], ignorados: 0, versionados: [], recusada: null },
      },
    });
    assert.deepEqual(r.ok ? r.transacao.acao : r.codigo, 'publicou');
  };
  const historia = () => {
    const lida = lerHistoriaDaEmpresa(porta.ler());
    assert.equal(lida.estado, 'completa');
    return lida.registros.map((r) => r.id);
  };

  publicar('RM-001');
  const antes = historia(), { pedido } = c.memoria();
  c.abrir(pedido);
  forja.mesclar(1, 'merge');
  assert.equal(pontaDe(repo, 'main'), antes.at(-1));
  assert.deepEqual(historia(), antes);
  publicar('RM-002');
  const depois = historia();
  assert.deepEqual(depois.slice(0, -1), antes);
  const autor = (commit: string): string => gitDaForja(repo, ['show', '-s', '--format=%an|%ae|%cn|%ce', commit]);
  assert.equal(autor(forja.prs()[0].head), autor(depois.at(-1)!));
}));

test('RM121F5-PR ordem: a forja só é chamada depois do aceite da instância, e o item só sai da fila com o PR', () => nasDuasForjas((c) => {
  const { forja, orkmind, env } = c, envio = enviar(c), entradas = orkmind.entradas().length;
  const intocada = (): void => assert.deepEqual([forja.chamadas(), forja.prs(), branchesDe(forja.coletivo)], [[], [], ['main']]);
  for (const [comportamento, motivo] of [[FORA_DO_AR, 'memory.transport.invalid'], [recusaCom('memory.identity.signature-invalid'), 'memory.identity.signature-invalid']] as const) {
    orkmind.reagir(comportamento);
    const { motivo: lido, faltaPr } = reenviarItem(envio.id, opcoesDe(c));
    assert.deepEqual([lido, faltaPr, recebidoEm(c, envio)], [motivo, undefined, null]);
    intocada();
  }

  // Aceita, com a forja recusando: o item fica, já recebido e sem dúvida sobre a entrega.
  orkmind.reagir(ATENDE);
  forja.reagir('abertura', 503);
  const recebida = reenviarItem(envio.id, opcoesDe(c));
  assert.deepEqual([recebida.motivo, recebida.faltaPr, recebidoEm(c, envio)], ['memory.mandatory.uncertain', true, c.relogio().toISOString()]);
  conferirFaltaPr(c, envio, 'memory.mandatory.uncertain', true);
  assert.equal(orkmind.entradas().length, entradas + 3);

  // A tentativa seguinte faz só o PR.
  forja.reagir('abertura', null);
  assert.deepEqual(reenviarItem(envio.id, opcoesDe(c)), { requestId: envio.id, motivo: null, resultado: null, estado: null });
  assert.equal(orkmind.entradas().length, entradas + 3);
  assert.deepEqual(abertos(c), [{ numero: 1, repositorio: COLETIVO, origem: branchDe(envio.hash), destino: DESTINO, arquivos: [arquivoDe(envio.hash)] }]);
  assert.deepEqual([naFila(c), fs.readdirSync(path.join(c.time, 'pr')), fs.readdirSync(path.join(c.time, 'estado'))], [[], [], []]);

  // Com as duas no ar, uma tentativa faz tudo. A obrigatória confirmada sem PR na prévia sai sem chamar a forja.
  const direta = enviar(c), semPr = enviar(c, 'mandatory', null);
  assert.deepEqual(reenviarItem(direta.id, opcoesDe(c)), { requestId: direta.id, motivo: null, resultado: 'recebido', estado: null });
  const chamadas = forja.chamadas().length;
  assert.equal(lerDestinoDoPr(semPr.id, env), null);
  assert.equal(reenviarItem(semPr.id, opcoesDe(c)).resultado, 'recebido');
  assert.deepEqual([naFila(c), forja.prs().length, forja.chamadas().length], [[], 2, chamadas]);
  // O log diz as duas etapas, sem título.
  const log = fs.readFileSync(path.join(c.time, 'fila.log'), 'utf8');
  assert.deepEqual(log.trimEnd().split('\n').map((l) => JSON.parse(l)).filter((l) => l.requestId === direta.id).map(({ motivo, resultado, pr }) => [motivo, resultado, pr]),
    [[null, 'recebido', undefined], [null, undefined, 2]]);
  assert.ok(!log.includes(TITULO));
}));

/** Uma entrega em outro processo, que cai no lugar de abrir o PR, com a branch já gravada. */
function entregarECair({ pasta, env, relogio }: CasaDoPr): { sinal: string | null; erro: string } {
  const roteiro = `
    const [entrega, apoio, pasta, env, agora] = process.argv.slice(1);
    const forja = require(apoio).abrirForjaDeTeste(pasta).opcoes;
    const rodar = (c) => c.args.includes('POST') ? process.kill(process.pid, 'SIGKILL') : forja.rodar(c);
    require(entrega).entregarFila({ env: JSON.parse(env), relogio: () => new Date(agora), forja: { ...forja, rodar } });`;
  const r = spawnSync(process.execPath, ['-e', roteiro, path.join(__dirname, '../src/team-delivery.js'), path.join(__dirname, 'apoio-forja-do-time.js'),
    pasta, JSON.stringify(env), relogio().toISOString()], { encoding: 'utf8', timeout: 120_000 });
  return { sinal: r.signal, erro: r.stderr };
}

test('RM121F5-PR unico: a queda entre a branch e o PR, a nova tentativa e o PR fechado não abrem outro', () => nasDuasForjas((c) => {
  const { forja, orkmind } = c, envio = enviar(c), queda = entregarECair(c);
  assert.equal(queda.sinal, 'SIGKILL', queda.erro);
  const ponta = pontaDe(forja.coletivo, branchDe(envio.hash));
  assert.notEqual(ponta, null);
  assert.deepEqual([forja.prs(), naFila(c), typeof recebidoEm(c, envio)], [[], [envio.id], 'string']);

  const entradas = orkmind.entradas().length;
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, null);
  assert.deepEqual([forja.prs().map((p) => p.head), naFila(c), orkmind.entradas().length], [[ponta], [], entradas]);

  // A resposta da abertura se perde, e uma pessoa fecha o PR antes da tentativa seguinte.
  const outro = enviar(c);
  forja.reagir('abertura', 'faz-e-cala');
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, 'memory.mandatory.uncertain');
  conferirFaltaPr(c, outro, 'memory.mandatory.uncertain', true);
  forja.reagir('abertura', null);
  forja.fechar(2);
  c.andar(61_000);
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, null);
  assert.deepEqual([forja.prs().map((p) => p.estado), naFila(c)], [['aberto', 'fechado'], []]);
}));

/** A forja está como `mudanca` diz: nada é escrito nela, e a memória espera o builder até ele corrigir. */
function conferirRecusaDaForja(c: CasaDoPr, motivo: string, mudanca: Parameters<ForjaDeTeste['mudar']>[0], certa: typeof mudanca): void {
  const { forja } = c, envio = enviar(c);
  forja.mudar(mudanca);
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, motivo);
  conferirFaltaPr(c, envio, motivo, false);
  c.andar(7 * 60 * 60_000);
  assert.deepEqual(entregarFila(opcoesDe(c)).tentativas, []);
  assert.deepEqual([branchesDe(forja.coletivo), forja.prs(), naFila(c)], [['main'], [], [envio.id]]);
  forja.mudar(certa);
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, null);
  assert.deepEqual([forja.prs().length, naFila(c)], [1, []]);
}

test('RM121F5-PR conta: com outra conta na forja, nada é escrito nela e o item espera com o motivo', () => nasDuasForjas((c) =>
  conferirRecusaDaForja(c, 'memory.publication.account-mismatch', { conta: CONTA + 1 }, { conta: CONTA })));

test('RM121F5-PR publico: com o repositório da rede público, nada é escrito nele e o item espera com o motivo', () => nasDuasForjas((c) =>
  conferirRecusaDaForja(c, 'memory.registration.repository-public', { publico: true }, { publico: false })));

/** Repetir uma obrigatória que já está na fila só completa o destino que falta. */
function conferirRepeticao(c: CasaDoPr): void {
  const { env, relogio, destino } = c, { tenantId, timeId } = destino, pr = destinoDoPr(INSCRICAO, env), id = randomUUID(), criadoEm = relogio().toISOString();
  const registro = (titulo: string) => montarRegistro({ ...marcacao({ titulo, importancia: 'mandatory' }), id: 'memoria-exemplo' }, destino, ITENS, env);
  const por = (r: ReturnType<typeof registro>, noPr = pr) => enfileirarMemoria({ registro: r, catalogo: ITENS, destino, requestId: id, criadoEm, pr: noPr,
    prova: emitirProva({ registroSha256: digest(r), tenantId, timeId, pr: noPr }) }, { env, relogio });
  const primeira = por(registro('Um'));
  fs.rmSync(path.join(c.time, 'pr', `${id}.json`));
  assert.deepEqual(por(registro('Um')), primeira);
  assert.deepEqual(lerDestinoDoPr(id, env), { ...pr, recebidoEm: null });
  // O que a instância já recebeu continua recebido, e outro pedido com o mesmo id não troca o destino.
  const recebido = { ...pr, recebidoEm: criadoEm };
  gravarDestinoDoPr(id, recebido, env);
  por(registro('Um'));
  assert.throws(() => por(registro('Outro'), { ...pr, repositorio: PESSOAL }), /EEXIST/);
  assert.deepEqual([lerDestinoDoPr(id, env), naFila(c)], [recebido, [id]]);
}

test('RM121F5-PR guarda: o destino do PR fica só para o dono, vem antes do pedido e não some enquanto pode servir', () => comForja('github', (c) => {
  conferirRepeticao(c);
  descartarItem(naFila(c)[0], opcoesDe(c));
  const { env, forja, orkmind, time, relogio } = c, envio = enviar(c), arquivo = arquivoDoDestino(c, envio), modo = (p: string) => fs.statSync(p).mode & 0o777;
  assert.deepEqual([modo(arquivo), modo(path.dirname(arquivo))], [0o600, 0o700]);
  const destino = destinoDoPr(INSCRICAO, env), certo = fs.readFileSync(arquivo, 'utf8');
  assert.deepEqual(JSON.parse(certo), { contrato: 'ork.time-pr/v1', ...destino, recebidoEm: null });

  // Danificado ou aberto a outros: nem a instância nem a forja são chamadas, e o item fica com o motivo.
  const entradas = orkmind.entradas().length, comCampo = (mais: object): string => JSON.stringify({ ...JSON.parse(certo), ...mais });
  const estragos: [string, number][] = [[certo, 0o644], ['{', 0o600], [comCampo({ contrato: 'outro' }), 0o600], [comCampo({ sobra: 1 }), 0o600],
    [comCampo({ forja: 'outra' }), 0o600], [comCampo({ repositorio: '' }), 0o600], [comCampo({ contaId: 0 }), 0o600], [comCampo({ recebidoEm: 'ontem' }), 0o600]];
  for (const [texto, m] of estragos) {
    fs.writeFileSync(arquivo, texto);
    fs.chmodSync(arquivo, m);
    const { motivo, faltaPr } = reenviarItem(envio.id, opcoesDe(c));
    assert.deepEqual([motivo, faltaPr], ['memory.mandatory.destination-unreadable', undefined], texto);
    assert.deepEqual([estadoDe(c, envio)!.esperaBuilder, estadoDe(c, envio)!.incerta, naFila(c)], [true, true, [envio.id]], texto);
    assert.throws(() => refazerItem(envio.id, opcoesDe(c)), recusa('memory.mandatory.destination-unreadable'), texto);
  }
  assert.deepEqual([orkmind.entradas().length, forja.chamadas()], [entradas, []]);
  fs.writeFileSync(arquivo, certo);
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, null);
  assert.equal(fs.existsSync(arquivo), false);

  // Sem conseguir gravar o pedido, o destino já está no disco. Ele só é apagado depois de dez minutos.
  const { ligar } = operacoesDeArquivoNoNode, antes = new Set(fs.readdirSync(path.join(time, 'pr')));
  operacoesDeArquivoNoNode.ligar = () => { throw new Error('queda'); };
  try { assert.throws(() => enviar(c), /queda/); } finally { operacoesDeArquivoNoNode.ligar = ligar; }
  const [orfao] = fs.readdirSync(path.join(time, 'pr')).filter((nome) => !antes.has(nome)), doOrfao = path.join(time, 'pr', orfao);
  assert.deepEqual(naFila(c), []);
  const comIdade = (caminho: string, minutos: number): void => { const em = relogio().getTime() / 1000 - minutos * 60; fs.utimesSync(caminho, em, em); };
  comIdade(doOrfao, 9);
  entregarFila(opcoesDe(c));
  assert.ok(fs.existsSync(doOrfao));
  // O destino velho de um item que está na fila não é órfão.
  forja.reagir('conta', 'cala');
  const espera = enviar(c);
  comIdade(arquivoDoDestino(c, espera), 60);
  comIdade(doOrfao, 11);
  entregarFila(opcoesDe(c));
  comIdade(arquivoDoDestino(c, espera), 60);
  entregarFila(opcoesDe(c));
  assert.deepEqual([fs.existsSync(doOrfao), fs.existsSync(arquivoDoDestino(c, espera))], [false, true]);
}));

const LINGUAS: readonly Locale[] = ['pt-BR', 'en'];
/** O CLI, como a pessoa o roda. O título nunca sai. */
function noCli(c: CasaDoPr, acao: string, posicionais: string[] = [], opcoes: Record<string, boolean> = {}, locale: Locale = 'pt-BR') {
  const r = executarCliDoTime(acao, posicionais, opcoes, locale, c.env, { relogio: c.relogio, forja: c.forja.opcoes });
  assert.ok(!r.stdout.includes(TITULO) && !r.stderr.includes(TITULO), acao);
  return r;
}

test('RM121F5-PR recebida: enquanto falta o PR, a rodada, reenviar e fila dizem que a instância recebeu a memória', () => nasDuasForjas((c) => {
  const { forja, orkmind } = c, textos = {
    'pt-BR': { falta: 'A instância recebeu a memória, e falta o PR', nao: 'Não enviado', naFila: '; a instância recebeu a memória, e falta o PR',
      aberto: (id: string) => `PR aberto: ${id}. A instância já tinha a memória.`, resumo: '1 recebida pela instância sem o PR', acao: 'Ação' },
    en: { falta: 'The instance received the memory, and the PR is missing', nao: 'Not sent', naFila: '; the instance received the memory, and the PR is missing',
      aberto: (id: string) => `PR opened: ${id}. The instance already had the memory.`, resumo: '1 received by the instance without the PR', acao: 'Action' },
  };
  const naFilaEmJson = (locale: Locale): [string, boolean][] =>
    (JSON.parse(noCli(c, 'fila', [], { json: true }, locale).stdout).itens as { requestId: string; faltaPr: boolean }[]).map((i) => [i.requestId, i.faltaPr]);
  for (const locale of LINGUAS) {
    const t = textos[locale], envio = enviar(c), linha = `${t.falta}: ${envio.id} (forja.indisponivel).\n`;
    forja.reagir('conta', 'cala');
    const rodada = noCli(c, 'entregar', [], {}, locale);
    assert.ok(rodada.codigo === 0 && rodada.stdout.startsWith(linha) && rodada.stdout.includes(`, ${t.resumo}, 0 `), rodada.stdout);
    const um = noCli(c, 'reenviar', [envio.id], {}, locale);
    assert.deepEqual([um.codigo, um.stdout], [1, linha]);
    assert.match(um.stderr, new RegExp(`^forja\\.indisponivel: .+\\n${t.acao}: `));
    const todos = noCli(c, 'reenviar', [], { todos: true }, locale);
    assert.ok(todos.codigo === 1 && todos.stdout.startsWith(linha), todos.stdout);
    const fila = noCli(c, 'fila', [], {}, locale);
    assert.ok(fila.stdout.endsWith(`${t.naFila}\n`), fila.stdout);
    for (const { stdout } of [rodada, um, todos, fila]) assert.ok(!stdout.includes(t.nao), stdout);
    const emJson = JSON.parse(noCli(c, 'reenviar', [envio.id], { json: true }, locale).stdout);
    assert.deepEqual([emJson.motivo, emJson.envio.faltaPr], ['forja.indisponivel', true]);
    assert.deepEqual(naFilaEmJson(locale), [[envio.id, true]]);

    // Um envio que a instância não recebeu continua como não enviado, e o resumo não fala em PR.
    forja.reagir('conta', null);
    assert.equal(noCli(c, 'reenviar', [envio.id], {}, locale).stdout, `${t.aberto(envio.id)}\n`);
    orkmind.reagir(FORA_DO_AR);
    const fora = enviar(c), semEnvio = noCli(c, 'entregar', [], {}, locale).stdout;
    assert.ok(semEnvio.startsWith(`${t.nao}: ${fora.id} (memory.transport.invalid).\n`) && !semEnvio.includes('PR'), semEnvio);
    assert.ok(!noCli(c, 'fila', [], {}, locale).stdout.includes('PR'));
    assert.deepEqual(naFilaEmJson(locale), [[fora.id, false]]);
    assert.equal(noCli(c, 'reenviar', [fora.id], {}, locale).stdout, '');
    orkmind.reagir(ATENDE);
    assert.equal(noCli(c, 'reenviar', [], { todos: true }, locale).codigo, 0);
  }
}));

test('RM121F5-PR descarte: descartar o que a instância já recebeu avisa que ela tem a memória e que falta o PR', () => comForja('github', (c) => {
  const { forja, orkmind } = c, avisos = {
    'pt-BR': ['Aviso: a instância já tem esta memória, e descartar não a apaga de lá; sem o PR, ela só pode ser recusada na revisão\n', 'a instância pode já ter recebido'],
    en: ['Warning: the instance already has this memory, and discarding it does not delete it there; without the PR, the review can only refuse it\n', 'the instance may already have'],
  };
  for (const locale of LINGUAS) for (const json of [false, true]) {
    forja.reagir('conta', 'cala');
    orkmind.reagir(ATENDE);
    const recebida = enviar(c), [aviso, incerta] = avisos[locale];
    entregarFila(opcoesDe(c));
    orkmind.reagir(recusaCom('memory.identity.signature-invalid'));
    const comum = enviar(c);
    reenviarItem(comum.id, opcoesDe(c));
    for (const confirmar of [false, true]) {
      const [comPr, semPr] = [recebida, comum].map(({ id }) => noCli(c, 'descartar', [id], { ...(confirmar && { confirmar }), ...(json && { json }) }, locale));
      assert.deepEqual([comPr.codigo, semPr.codigo], confirmar ? [0, 0] : [2, 2]);
      if (json) {
        const dados = ({ stdout }: typeof comPr) => { const { requestId, incerta: duvida, faltaPr } = JSON.parse(stdout); return { requestId, duvida, faltaPr }; };
        assert.deepEqual([dados(comPr), dados(semPr)], [{ requestId: recebida.id, duvida: false, faltaPr: true }, { requestId: comum.id, duvida: false, faltaPr: undefined }]);
        assert.ok(!semPr.stdout.includes('faltaPr'));
      } else {
        assert.ok(comPr.stderr.includes(aviso) && !comPr.stderr.includes(incerta), comPr.stderr);
        assert.ok(!semPr.stderr.includes(aviso), semPr.stderr);
      }
    }
    assert.deepEqual([naFila(c), fs.readdirSync(path.join(c.time, 'pr'))], [[], []]);
  }
  // Sem ler o destino, não dá para saber: o aviso é o da dúvida.
  const envio = enviar(c);
  fs.writeFileSync(arquivoDoDestino(c, envio), '{');
  assert.deepEqual(descartarItem(envio.id, opcoesDe(c)), { requestId: envio.id, incerta: true });
}));

test('RM121F5-PR refeito: a obrigatória refeita leva o repositório e a conta, e o PR dela sai depois do aceite', () => nasDuasForjas((c) => {
  const { env, forja, orkmind } = c, antigo = enviar(c), destino = destinoDoPr(INSCRICAO, env);
  orkmind.reagir(recusaCom('memory.identity.signature-invalid'));
  reenviarItem(antigo.id, opcoesDe(c));
  const novo = refazerItem(antigo.id, opcoesDe(c)), envio = { id: novo.requestId, hash: novo.requestHash };
  assert.deepEqual([naFila(c), lerDestinoDoPr(antigo.id, env), lerDestinoDoPr(envio.id, env)], [[envio.id], null, { ...destino, recebidoEm: null }]);
  assert.notEqual(envio.hash, antigo.hash);
  assert.deepEqual(forja.chamadas(), []);

  orkmind.reagir(ATENDE);
  forja.reagir('conta', 'cala');
  reenviarItem(envio.id, opcoesDe(c));
  // A instância já tem esta: refazer deixaria duas.
  assert.throws(() => refazerItem(envio.id, opcoesDe(c)), recusa('memory.queue.item-not-refused'));
  forja.reagir('conta', null);
  assert.equal(reenviarItem(envio.id, opcoesDe(c)).motivo, null);
  assert.deepEqual([forja.prs().map((p) => p.origem), naFila(c)], [[branchDe(envio.hash)], []]);
}));

test('RM121F5-PR rodada: a forja sem resposta não para os outros envios, e o repositório dela só é tentado uma vez', () => nasDuasForjas((c) => {
  const { forja, orkmind } = c, [primeira, segunda] = [enviar(c), enviar(c)], importante = enviar(c, 'important');
  const contas = (): number => forja.chamadas().filter((chamada) => chamada === 'GET user').length;
  forja.reagir('conta', 'cala');
  const rodada = entregarFila(opcoesDe(c));
  assert.deepEqual(rodada.tentativas.map(({ requestId, motivo, faltaPr }) => [requestId, motivo, faltaPr]),
    [[primeira.id, 'forja.indisponivel', true], [segunda.id, 'forja.indisponivel', true], [importante.id, null, undefined]]);
  assert.deepEqual([rodada.semEnvio, contas(), naFila(c)], [0, 1, [primeira.id, segunda.id]]);
  for (const envio of [primeira, segunda]) conferirFaltaPr(c, envio, 'forja.indisponivel', true);
  assert.ok(Object.hasOwn(orkmind.guardados(), importante.id));

  // Sem resposta de novo: a primeira é tentada, e a segunda fica para depois.
  c.andar(61_000);
  const outra = entregarFila(opcoesDe(c));
  assert.deepEqual([outra.tentativas.map((t) => t.requestId), outra.semEnvio, contas()], [[primeira.id], 1, 2]);
  // A resposta que se perde na abertura também adia o outro PR do repositório.
  forja.reagir('conta', null);
  forja.reagir('abertura', 503);
  c.andar(121_000);
  const incerta = entregarFila(opcoesDe(c));
  assert.deepEqual([incerta.tentativas.map((t) => t.motivo), incerta.semEnvio], [['memory.mandatory.uncertain'], 1]);
  // Uma recusa clara não adia: cada PR é tentado.
  forja.reagir('abertura', 422);
  c.andar(6 * 60 * 60_000);
  assert.deepEqual(entregarFila(opcoesDe(c)).tentativas.map((t) => t.motivo), ['forja.pedido-recusado', 'forja.pedido-recusado']);

  forja.reagir('abertura', null);
  c.andar(6 * 60 * 60_000);
  assert.deepEqual(entregarFila(opcoesDe(c)).tentativas.map((t) => t.motivo), [null, null]);
  assert.deepEqual([forja.prs().map((p) => p.origem).sort(), naFila(c)], [[primeira, segunda].map((e) => branchDe(e.hash)).sort(), []]);
}));

test('RM121F5-PR parada: o PR do que já foi recebido não espera a instância nem libera quem espera por ela', () => nasDuasForjas((c) => {
  const { forja, orkmind } = c, opcoes = opcoesDe(c), tentados = () => entregarFila(opcoes).tentativas.map(({ requestId, motivo }) => [requestId, motivo]);
  /** Uma obrigatória que a instância tem e que espera o PR. */
  const receber = (): Envio => {
    const envio = enviar(c);
    forja.reagir('conta', 'cala');
    reenviarItem(envio.id, opcoes);
    forja.reagir('conta', null);
    return envio;
  };
  const semInstancia = (): Envio => {
    const envio = enviar(c, 'important');
    reenviarItem(envio.id, opcoes);
    return envio;
  };

  // Duas falhas param o destino, e o PR no meio delas não recomeça a contagem.
  const [tarde, fora] = ['memory.transport.invalid', FORA_DO_AR];
  orkmind.reagir(fora);
  const um = semInstancia();
  orkmind.reagir(ATENDE);
  const comPr = receber();
  orkmind.reagir(fora);
  const [dois, tres] = [semInstancia(), semInstancia()];
  c.andar(61_000);
  const rodada = entregarFila(opcoes);
  assert.deepEqual(rodada.tentativas.map(({ requestId, motivo }) => [requestId, motivo]), [[um.id, tarde], [comPr.id, null], [dois.id, tarde]]);
  assert.deepEqual([rodada.semEnvio, naFila(c), forja.prs().length], [1, [um.id, dois.id, tres.id], 1]);

  // Com o destino já parado, o PR ainda sai.
  orkmind.reagir(ATENDE);
  const outra = receber();
  orkmind.reagir(fora);
  const novos = [enviar(c, 'important'), enviar(c, 'important')];
  c.andar(61_000);
  assert.deepEqual(tentados(), [...novos.map(({ id }) => [id, tarde]), [outra.id, null]]);
  assert.equal(forja.prs().length, 2);
  orkmind.reagir(ATENDE);
  c.andar(6 * 60 * 60_000);
  assert.equal(entregarFila(opcoes).tentativas.length, 5);
  assert.deepEqual(naFila(c), []);

  // O PR aberto não libera o envio que espera a próxima tentativa.
  const soPr = receber();
  c.andar(30_000);
  orkmind.reagir(fora);
  const espera = semInstancia();
  orkmind.reagir(ATENDE);
  c.andar(31_000);
  const antes = estadoDe(c, espera);
  assert.deepEqual(tentados(), [[soPr.id, null]]);
  assert.deepEqual(estadoDe(c, espera), antes);
  // O aceite da instância libera, mesmo quando o PR falha em seguida. Quem só espera o PR continua esperando.
  const recebida = receber(), aceita = enviar(c);
  forja.reagir('abertura', 422);
  assert.deepEqual(tentados(), [[aceita.id, 'forja.pedido-recusado'], [espera.id, null]]);
  assert.deepEqual(naFila(c), [recebida.id, aceita.id]);
}));

test('RM121F5-PR doctor: a linha da fila diz quantas esperam só o PR e o motivo, sem título, sem conteúdo e sem chamar a forja', () => nasDuasForjas((c) => {
  const { forja, orkmind } = c, textos = {
    'pt-BR': { uma: '1 espera só o PR, porque a instância já recebeu a memória', duas: '2 esperam só o PR, porque a instância já recebeu as memórias', motivo: 'último motivo' },
    en: { uma: '1 waits only for the PR, because the instance already has the memory', duas: '2 wait only for the PR, because the instance already has the memories', motivo: 'last reason' },
  };
  /** O check nas duas línguas. Ele não muda nada na pasta do teste, onde ficam a fila, a forja falsa e os repositórios. */
  const conferir = (esperado: (t: typeof textos['en']) => { tem?: string; motivo: string }): void => {
    for (const locale of LINGUAS) {
      const antes = foto(c.pasta), t = textos[locale], { tem, motivo } = esperado(t);
      const checks = comLocale(locale, () => checarFilaDoTime({ env: c.env, agora: c.relogio() }));
      assert.deepEqual(foto(c.pasta), antes);
      assert.equal(checks.length, 1);
      const [{ nivel, detalhe, correcao }] = checks;
      assert.equal(nivel, 'warn');
      assert.ok(detalhe.endsWith(`${tem ? `; ${tem}` : ''}; ${t.motivo}: ${motivo}`), detalhe);
      assert.equal(detalhe.includes('PR'), tem !== undefined, detalhe);
      for (const privado of [TITULO, ...String(marcacao().conteudo).split('\n')]) assert.ok(!`${detalhe}\n${correcao}`.includes(privado), privado);
    }
  };

  // A instância não recebeu: a memória ainda não espera o PR.
  orkmind.reagir(FORA_DO_AR);
  const um = enviar(c);
  entregarFila(opcoesDe(c));
  conferir(() => ({ motivo: 'memory.transport.invalid' }));

  // Recebida, com a forja fora do ar. A importante na mesma fila não entra na conta.
  orkmind.reagir(ATENDE);
  forja.reagir('conta', 'cala');
  assert.equal(reenviarItem(um.id, opcoesDe(c)).faltaPr, true);
  const importante = enviar(c, 'important');
  conferir((t) => ({ tem: t.uma, motivo: 'forja.indisponivel' }));
  const dois = enviar(c);
  assert.equal(reenviarItem(dois.id, opcoesDe(c)).faltaPr, true);
  conferir((t) => ({ tem: t.duas, motivo: 'forja.indisponivel' }));

  // Sem ler o destino, não dá para dizer que a instância já tem a memória.
  const arquivo = arquivoDoDestino(c, dois), certo = fs.readFileSync(arquivo);
  fs.writeFileSync(arquivo, '{');
  conferir((t) => ({ tem: t.uma, motivo: 'forja.indisponivel' }));
  fs.writeFileSync(arquivo, certo);

  // Com os PRs abertos, a parte some.
  forja.reagir('conta', null);
  for (const { id } of [um, dois]) assert.equal(reenviarItem(id, opcoesDe(c)).motivo, null);
  assert.deepEqual([forja.prs().length, naFila(c)], [2, [importante.id]]);
  orkmind.reagir(FORA_DO_AR);
  reenviarItem(importante.id, opcoesDe(c));
  conferir(() => ({ motivo: 'memory.transport.invalid' }));
}));

/* A confirmação: o que ela recusa antes da pergunta e o destino que ela leva para a fila. */

/** Confirma estes rascunhos com `enviar` e guarda as prévias mostradas. */
function confirmar({ env, relogio }: CasaDoPr, ids: string[], mais: OpcoesDaConfirmacao = {}) {
  const previas: string[] = [];
  const executar = () => confirmarNoTerminal(ids, { env, relogio, largura: 200, ...mais,
    terminal: { interativo: true, perguntar: (texto) => { previas.push(texto); return 'enviar'; } } });
  return { previas, executar };
}
const rascunhoDe = ({ env, relogio }: CasaDoPr, campos: CamposDaMarcacao): string =>
  criarRascunho(marcacao({ importancia: 'mandatory', ...campos }), { env, relogio }).id;
const guardarTermos = ({ env }: CasaDoPr, termos: string[]): void =>
  fs.writeFileSync(path.join(env.ORK_USUARIO_DIR!, 'termos-privados.txt'), termos.map((t) => `${t}\n`).join(''), { mode: 0o600 });

/** O lote inteiro é recusado antes da primeira pergunta, com o campo e o tipo e sem o valor. */
function conferirRecusaDoLote(c: CasaDoPr, id: string, valor: string, motivo: string, detalhes: RecusaDaMarcacao['detalhes']): void {
  const limpa = rascunhoDe(c, { titulo: 'Sem dado privado', importancia: 'important' }), antes = foto(c.time), chamadas = c.forja.chamadas();
  const { previas, executar } = confirmar(c, [limpa, id]), nome = JSON.stringify(detalhes);
  assert.throws(executar, (e) => {
    assert.ok(e instanceof RecusaDaMarcacao, String(e));
    assert.deepEqual([e.message, e.detalhes], [motivo, { ...detalhes, memoria: id }]);
    assert.ok(!`${e.stack}${JSON.stringify(e.detalhes)}`.toLowerCase().includes(valor.toLowerCase()), nome);
    return true;
  }, nome);
  assert.deepEqual([previas, naFila(c), fs.existsSync(path.join(c.time, 'pr')), c.forja.chamadas()], [[], [], false, chamadas], nome);
  const depois = foto(c.time);
  // O pedido do catálogo grava de novo o que a instância respondeu. Os rascunhos não mudam.
  for (const arquivo of Object.keys(antes).filter((a) => a.startsWith(c.rascunhos))) assert.equal(depois[arquivo], antes[arquivo], nome);
}

test('RM121F5-PR privado: dado privado ou segredo num campo do PR recusa o lote antes da pergunta, com o campo e o tipo', () => nasDuasForjas((c) => {
  const { rascunhos } = c, termo = ['projeto', 'girassol'].join('-'), email = ['fulano', 'empresa-ficticia.com.br'].join('@');
  const token = `gh${'p_'}${'a1B2'.repeat(9)}`, privado = 'memory.mandatory.private-data';
  c.guardarCatalogo('builder', [...CATALOGO, itemDoCatalogo('system', termo), itemDoCatalogo('platform', termo), itemDoCatalogo('system', token)]);
  guardarTermos(c, [termo]);
  const tag = [{ layer: 'architecture', context: { kind: 'platform', id: termo } }], noContexto = (id: string) => ({ contexto: { kind: 'system', id } });
  const casos: [CamposDaMarcacao, string, string][] = [
    [{ titulo: `Avisar ${email}` }, email, 'title: email'],
    [{ titulo: `O ${termo.toUpperCase()} começou` }, termo, 'title: lista-local'],
    [noContexto(termo), termo, 'context: lista-local'],
    [{ tags: tag }, termo, 'layer_tags: lista-local'],
    [noContexto(token), token, 'context: token do GitHub'],
    // Cada campo e tipo sai uma vez.
    [{ titulo: `${termo} e ${termo}, ${email}`, tags: tag }, termo, 'title: lista-local, title: email, layer_tags: lista-local'],
  ];
  for (const [campos, valor, causa] of casos) conferirRecusaDoLote(c, rascunhoDe(c, campos), valor, privado, { causa });

  // O segredo no título já é recusado em qualquer importância, com a posição dele.
  const comSegredo = rascunhoDe(c, {}), arquivo = path.join(rascunhos, `${comSegredo}.json`);
  fs.writeFileSync(arquivo, JSON.stringify({ ...JSON.parse(fs.readFileSync(arquivo, 'utf8')), titulo: `Usar ${token}` }));
  conferirRecusaDoLote(c, comSegredo, token, 'memory.draft.secret', { segredos: [{ campo: 'title', tipo: 'token do GitHub', linha: 1 }] });

  // O conteúdo não vai ao PR, e nas outras importâncias não há PR: nos dois casos, a prévia só avisa.
  const passam: CamposDaMarcacao[] = [{ conteudo: `Fale com ${email} sobre o ${termo}` }, { titulo: `O ${termo} começou`, importancia: 'important' }];
  for (const campos of passam) {
    const { previas, executar } = confirmar(c, [rascunhoDe(c, campos)]);
    assert.equal(executar().memorias[0].estado, 'enviada');
    assert.match(previas[0], /^Aviso: /m);
  }
  assert.equal(naFila(c).length, 2);
}));

test('RM121F5-PR tenant: o termo da lista igual ao tenant ou ao time recusa a obrigatória, e o que não está no PR não', () => nasDuasForjas((c) => {
  const { tenantId, timeId } = c.destino, id = rascunhoDe(c, { titulo: 'Usar a fila em disco' });
  for (const [campo, valor] of [['tenant_id', tenantId], ['team_id', timeId]]) {
    guardarTermos(c, [valor]);
    conferirRecusaDoLote(c, id, valor, 'memory.mandatory.private-data', { causa: `${campo}: lista-local` });
  }
  guardarTermos(c, [['termo', 'ausente'].join('-')]);
  const { memorias: [{ requestId }] } = confirmar(c, [id]).executar();
  assert.deepEqual(lerDestinoDoPr(requestId!, c.env), { ...destinoDoPr(INSCRICAO, c.env), recebidoEm: null });
}));

test('RM121F5-PR maquina: um id com o formato de nome de máquina é aceito no tenant, no time, no contexto e nas tags, e no título não', () => nasDuasForjas((c) => {
  const { env } = c, comFormato = (nome: string): string => [nome, 'desktop'].join('-'), sistema = comFormato('app'), nada = lerListaLocal(null, null, env);
  const registro = { ...c.memoria().pedido.payload, tenant_id: comFormato('empresa'), team_id: comFormato('time'), context: { kind: 'system' as const, id: sistema },
    layer_tags: [{ layer: 'architecture' as const, context: { kind: 'platform' as const, id: sistema } }] };
  assert.deepEqual(dadosPrivadosNoPr(registro, nada), []);
  assert.deepEqual(dadosPrivadosNoPr({ ...registro, title: `Avisar ${sistema}` }, nada), [{ campo: 'title', tipo: 'hostname' }]);
  // O e-mail continua recusado nos mesmos campos.
  const email = ['fulano', 'empresa-ficticia.com.br'].join('@');
  assert.deepEqual(dadosPrivadosNoPr({ ...registro, team_id: email, context: { kind: 'system', id: email } }, nada),
    [{ campo: 'team_id', tipo: 'email' }, { campo: 'context', tipo: 'email' }]);

  c.guardarCatalogo('builder', [...CATALOGO, itemDoCatalogo('system', sistema), itemDoCatalogo('platform', sistema)]);
  const campos: CamposDaMarcacao = { contexto: { kind: 'system', id: sistema }, tags: [{ layer: 'architecture', context: { kind: 'platform', id: sistema } }] };
  // A lista local continua valendo nesses campos.
  guardarTermos(c, [sistema]);
  conferirRecusaDoLote(c, rascunhoDe(c, campos), sistema, 'memory.mandatory.private-data', { causa: 'context: lista-local, layer_tags: lista-local' });
  guardarTermos(c, [['termo', 'ausente'].join('-')]);
  conferirRecusaDoLote(c, rascunhoDe(c, { titulo: `Avisar ${sistema}` }), sistema, 'memory.mandatory.private-data', { causa: 'title: hostname' });
  const { memorias: [{ estado, requestId }] } = confirmar(c, [rascunhoDe(c, campos)]).executar();
  assert.equal(estado, 'enviada');
  assert.deepEqual(lerDestinoDoPr(requestId!, env), { ...destinoDoPr(INSCRICAO, env), recebidoEm: null });
}));

test('RM121F5-PR trava: quem espera a fila espera mais que um PR com todos os prazos da forja e do Git esgotados', (t) => nasDuasForjas((c) => {
  const { env, forja, tipo } = c, { pedido } = c.memoria(), limitadas = new Set<string>();
  // Tudo o que a abertura pode esperar pela rede: os prazos da CLI da forja, a espera do limite de uso e o `fetch` e o `push` do Git.
  let daForja = 0, doGit = 0;
  const original = childProcess.spawnSync;
  const espiao = t.mock.method(childProcess, 'spawnSync', ((cmd: string, args: string[], opcoes: { timeout?: number }) => {
    if (cmd === 'git' && ['fetch', 'push'].includes(args[0])) doGit += opcoes.timeout ?? Infinity;
    return original(cmd, args, opcoes);
  }) as typeof childProcess.spawnSync);
  // Cada leitura pela API bate uma vez no limite de uso.
  const rodar: typeof forja.opcoes.rodar = (chamada) => {
    daForja += chamada.prazoMs;
    const nome = chamada.args.join(' ');
    if (chamada.args.includes('GET') && !limitadas.has(nome)) {
      limitadas.add(nome);
      return http(429, { message: 'limite' }, { 'retry-after': '60' });
    }
    return forja.opcoes.rodar(chamada);
  };
  try {
    abrirPrDaMemoria({ pedido, inscricaoId: INSCRICAO, destino: destinoDoPr(INSCRICAO, env) },
      { ...forja.opcoes, logins: new Map(), rodar, agoraMs: () => 0, esperar: (ms) => { daForja += ms; }, env });
  } finally { espiao.mock.restore(); }
  assert.equal(forja.prs().length, 1);
  assert.ok(limitadas.size >= 2 && daForja >= 300_000 && doGit >= 240_000, `${tipo}: ${daForja} e ${doGit}`);
  // Aqui os dois pushes são aceitos. Cada um que fosse recusado pediria mais uma leitura da branch.
  const doPr = daForja + doGit + 2 * 60_000;

  // Com a trava ocupada e um relógio que anda 10 segundos por consulta, cada um desiste só depois desse tempo.
  const envio = enviar(c), trava = adquirirTravaPortatil(path.join(c.time, 'entrega'), 'outro entregador')!;
  const esperaDe = (executar: () => void): number => {
    const horas: number[] = [];
    const relogio = t.mock.method(performance, 'now', () => { horas.push(horas.length * 10_000); return horas.at(-1)!; });
    try { executar(); } finally { relogio.mock.restore(); }
    return horas.at(-1)! - horas[0];
  };
  try {
    const opcoes = opcoesDe(c);
    const daRodada = esperaDe(() => assert.deepEqual(entregarFila(opcoes), { ocupada: true, tentativas: [], semEnvio: 0 }));
    assert.ok(daRodada >= doPr + 2 * PRAZO_DO_ORKMIND_MS, `rodada ${daRodada}, PR ${doPr}`);
    for (const executar of [() => reenviarItem(envio.id, opcoes), () => refazerItem(envio.id, opcoes), () => descartarItem(envio.id, opcoes)]) {
      const doComando = esperaDe(() => assert.throws(executar, recusa('memory.queue.busy')));
      assert.ok(doComando >= doPr + PRAZO_DO_ORKMIND_MS, `comando ${doComando}, PR ${doPr}`);
    }
  } finally { trava.liberar(); }
  assert.deepEqual(naFila(c), [envio.id]);
}));

test('RM121F5-PR aviso: a obrigatória só abre PR quando a prévia confirmada o mostrou', () => nasDuasForjas((c) => {
  const { env, forja, orkmind } = c, doPr = /^Quando a instância receber a memória, será aberto um PR:$/m;
  // Confirmada pela F4, sem PR na prévia: a instância a recebe, e a forja não é chamada.
  const antiga = enviar(c, 'mandatory', null);
  assert.deepEqual(entregarFila(opcoesDe(c)).tentativas.map(({ requestId, motivo, resultado, faltaPr }) => [requestId, motivo, resultado, faltaPr]),
    [[antiga.id, null, 'recebido', undefined]]);
  assert.ok(Object.hasOwn(orkmind.guardados(), antiga.id));
  assert.deepEqual([naFila(c), forja.chamadas(), forja.prs(), branchesDe(forja.coletivo)], [[], [], [], ['main']]);

  // Confirmada agora: a prévia mostra o PR, e ele é aberto depois do aceite.
  const { previas, executar } = confirmar(c, [rascunhoDe(c, {})]), [{ requestId }] = executar().memorias;
  assert.match(previas[0], doPr);
  assert.deepEqual([naFila(c), forja.chamadas()], [[requestId], []]);
  const hash = hashDoPedido(lerItem(requestId!, env)!.pedido!);
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, null);
  assert.deepEqual([naFila(c), forja.prs().map((p) => p.origem)], [[], [branchDe(hash)]]);

  // A F4 pôs o pedido na fila e caiu antes do recibo. Confirmar de novo mostra o PR, e o mesmo pedido ganha o destino.
  const id = rascunhoDe(c, {});
  let trocas = 0;
  const renomear = (de: string, para: string): void => {
    trocas += 1;
    if (trocas === 2) throw new Error('queda');
    operacoesDeArquivoNoNode.renomear(de, para);
  };
  const parada = confirmar(c, [id], { injecao: { arquivos: { ...operacoesDeArquivoNoNode, renomear } } }).executar();
  assert.deepEqual([parada.memorias[0].estado, parada.falha?.message, naFila(c).length], ['enviada', 'queda', 1]);
  const [naoMudou] = naFila(c), bytes = fs.readFileSync(path.join(c.time, 'fila', `${naoMudou}.json`), 'utf8');
  fs.rmSync(path.join(c.time, 'pr', `${naoMudou}.json`));
  const denovo = confirmar(c, [id]);
  assert.deepEqual(denovo.executar().memorias, [{ id, estado: 'enviada', requestId: naoMudou }]);
  assert.match(denovo.previas[0], doPr);
  assert.deepEqual([naFila(c), fs.readFileSync(path.join(c.time, 'fila', `${naoMudou}.json`), 'utf8')], [[naoMudou], bytes]);
  assert.deepEqual(lerDestinoDoPr(naoMudou, env), { ...destinoDoPr(INSCRICAO, env), recebidoEm: null });
  assert.equal(entregarFila(opcoesDe(c)).tentativas[0].motivo, null);
  assert.equal(forja.prs().length, 2);
}));
