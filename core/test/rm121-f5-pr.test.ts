/**
 * RM-121 F5: o PR da memória obrigatória no repositório da rede. O Git é real, sobre repositórios da pasta do teste, e a
 * forja é a de `apoio-forja-do-time.ts`. Nenhum caso fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ProjetoNoPanorama } from '../src/network-roadmap';
import { dirDoCache, prepararCache } from '../src/rede';
import { CONTRATO_INSCRICAO_EMPRESA, CONTRATO_POLITICA_EMPRESA, ReferenciaDaForja } from '../src/rede-empresa-contrato';
import { publicarNaRedeEmpresa } from '../src/rede-empresa-publicacao';
import { lerHistoriaDaEmpresa, portaGitDaRedeEmpresa } from '../src/rede-empresa-transporte';
import { personIdDaInscricao } from '../src/team-destination';
import { montarRegistro } from '../src/team-draft';
import { hashDoPedido, montarPedido } from '../src/team-identity-contract';
import { lerChaveDaMaquina } from '../src/team-identity-machine';
import { abrirPrDaMemoria, destinoDoPr } from '../src/team-mandatory-pr';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import type { PedidoComMemoria } from '../src/team-review-contract';
import {
  COLETIVO, CONTA, ForjaDeTeste, HOSTS, Metodo, PESSOAL, TipoDaForja, branchesDe, commitarNaForja, criarDestinoPorOutraPessoa, criarForjaDeTeste,
  gitDaForja, pontaDe,
} from './apoio-forja-do-time';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao, marcacao, recusa } from './apoio-marcacao-ao-time';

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
