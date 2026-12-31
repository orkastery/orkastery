/**
 * RM-121 F5: quando uma memória passa a valer para o time, dos comandos da marcação aos da decisão. Cada pessoa tem a
 * própria casa, com inscrição, chave e conta na forja. Todas falam com a mesma instância, que é a de
 * `apoio-instancia-do-time.ts`, e com a mesma forja, que é a de `apoio-forja-do-time.ts`. Nenhum caso fala com forja,
 * banco ou `orkmind` reais, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { executarCliDoTime } from '../src/team-cli';
import { gravarDestino, personIdDaInscricao } from '../src/team-destination';
import { chavePublicaDaMaquina, montarPedido } from '../src/team-identity-contract';
import { MaquinaDoTime, criarChaveDaMaquina } from '../src/team-identity-machine';
import { listarFila } from '../src/team-queue';
import { enviarAoOrkmind } from '../src/team-transport';
import { COLETIVO, ForjaDeTeste, HOSTS, PESSOAL, TipoDaForja, branchesDe, criarForjaDeTeste, pontaDe } from './apoio-forja-do-time';
import { CATALOGO, CasaDaMarcacao, comCasaDaMarcacao } from './apoio-marcacao-ao-time';

type Valor = Record<string, any>;
type Opcoes = Record<string, string | boolean>;

/** O que se digita em `--importancia` e o valor do contrato. */
const SEM_MERGE = [['baixa', 'low'], ['média', 'medium'], ['importante', 'important']] as const;
const PESSOAS = {
  autor: 'builder', builder: 'builder', mantenedor: 'maintainer', leitor: 'reader', arquiteto: 'architect', lideranca: 'leadership',
} as const;
type Nome = keyof typeof PESSOAS;
const NOMES = Object.keys(PESSOAS) as Nome[];

interface Pessoa { conta: number; personId: string; maquina: MaquinaDoTime; env: NodeJS.ProcessEnv }

/** A casa de uma pessoa, com o coletivo e o pessoal diferentes na inscrição. */
function criarPessoa({ env: daCasa, pasta, destino }: CasaDaMarcacao, tipo: TipoDaForja, nome: Nome): Pessoa {
  const casa = path.join(pasta, 'pessoas', nome), usuario = path.join(casa, '.orkastery'), conta = 100 + NOMES.indexOf(nome);
  const env = { ...daCasa, HOME: casa, ORK_USUARIO_DIR: usuario }, host = HOSTS[tipo], empresa = { forja: tipo, host, caminho: COLETIVO };
  fs.mkdirSync(path.join(usuario, 'segredos'), { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(daCasa.ORK_USUARIO_DIR!, 'segredos', destino.segredo), path.join(usuario, 'segredos', destino.segredo));
  gravarAdesaoRedeEmpresa({
    inscricaoId: destino.inscricaoId, empresa, rede: { ...empresa, caminho: PESSOAL }, maestroRef: { forja: tipo, host, accountId: conta },
    loginAtual: `login-${nome}`, politicaVersao: 'v1', projetos: [empresa], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
  }, env);
  gravarDestino(destino, env);
  return { conta, env, personId: personIdDaInscricao(destino.inscricaoId, env), maquina: criarChaveDaMaquina(env) };
}

/** Seis pessoas no mesmo time, uma instância sem memórias e uma forja. */
function montarTime(casa: CasaDaMarcacao, tipo: TipoDaForja) {
  const { orkmind, destino, relogio, pasta } = casa, { tenantId, timeId: team_id } = destino;
  const forja: ForjaDeTeste = criarForjaDeTeste(pasta, tipo, casa.env);
  const pessoas = Object.fromEntries(NOMES.map((nome) => [nome, criarPessoa(casa, tipo, nome)])) as Record<Nome, Pessoa>;
  orkmind.gravarEstado({
    tenant_id: tenantId, catalog: CATALOGO, requests: [], decisions: [], memories: [],
    members: NOMES.map((nome) => ({ team_id, person_id: pessoas[nome].personId, profile: PESSOAS[nome], active: true })),
    machines: NOMES.map((nome) => ({ person_id: pessoas[nome].personId, machine_id: pessoas[nome].maquina.machineId,
      public_key: chavePublicaDaMaquina(pessoas[nome].maquina.chave), revoked: false })),
  });

  /** `ork memory time <acao> --json` na casa desta pessoa, com a conta dela na forja e as linhas digitadas. */
  const rodar = (nome: Nome, acao: string, posicionais: string[] = [], opcoes: Opcoes = {}, respostas: string[] = []): Valor => {
    const fila = [...respostas], perguntas: string[] = [], terminal = { interativo: true, perguntar: (texto: string): string | null => {
      perguntas.push(texto);
      return fila.shift() ?? null;
    } };
    forja.mudar({ conta: pessoas[nome].conta });
    const r = executarCliDoTime(acao, posicionais, { ...opcoes, json: true }, 'pt-BR', pessoas[nome].env,
      { relogio, terminal, forja: forja.opcoes, pastaDoProjeto: pasta });
    return { codigo: r.codigo, perguntas, ...JSON.parse(r.stdout) };
  };
  /** O registro de cada memória que vale para o time, na ordem em que passou a valer. */
  const doTime = (): Valor[] => orkmind.estado().memories.map((m) => m.record);
  const aguardam = (nome: Nome): string[] => rodar(nome, 'revisar').itens.map((item: Valor) => item.requestHash);

  /** Da marcação à entrega, só com os comandos. Antes da entrega, nada chega à instância. */
  const enviar = (nome: Nome, importancia: string) => {
    const guardados = orkmind.estado().requests.length;
    const marcada = rodar(nome, 'marcar', [], { titulo: `Memória ${importancia} de ${nome}`, conteudo: 'A fila guarda o pedido.\nO envio vem depois.', importancia,
      contexto: 'sistema:sistema-exemplo', tags: 'arquitetura=plataforma:plataforma-exemplo' });
    assert.equal(marcada.codigo, 0, marcada.motivo);
    const { id } = marcada.rascunho, { registro } = rodar(nome, 'previa', [id]), confirmada = rodar(nome, 'confirmar', [id], {}, ['enviar']);
    assert.deepEqual([confirmada.codigo, confirmada.memorias.map((m: Valor) => m.estado)], [0, ['enviada']], confirmada.motivo);
    assert.equal(orkmind.estado().requests.length, guardados);
    const { tentativas: [tentativa, ...outras] } = rodar(nome, 'entregar'), guardado = orkmind.estado().requests.at(-1)!;
    assert.deepEqual([tentativa.motivo, outras, listarFila(pessoas[nome].env)], [null, [], []]);
    assert.equal(guardado.request.request_id, confirmada.memorias[0].requestId);
    assert.deepEqual(guardado.request.payload, registro);
    return {
      registro: registro as Valor, hash: guardado.request_hash, operacao: guardado.request.operation, resultado: tentativa.resultado,
      previa: confirmada.perguntas[0] as string,
    };
  };

  /** Um pedido assinado à mão com a chave desta pessoa, sem passar pelo que o `ork` confere antes. */
  const assinar = (nome: Nome, pedido: { aprova: string } | { grava: Valor }) => {
    const { personId, maquina, env } = pessoas[nome];
    const dados = { requestId: randomUUID(), tenantId, teamId: team_id, personId, maquina, hora: relogio() };
    const assinado = 'aprova' in pedido
      ? montarPedido({ ...dados, operacao: 'review.approve', payload: { request_hash: pedido.aprova, evidence: null } })
      : montarPedido({ ...dados, operacao: 'memory.write', catalogo: CATALOGO, registro: { ...pedido.grava, id: randomUUID(),
        author: { person_id: personId, machine_id: maquina.machineId, profile: PESSOAS[nome] } } });
    return enviarAoOrkmind(Buffer.from(JSON.stringify(assinado)), destino, { env });
  };
  /** Executa e confere que a instância continua com o mesmo estado. */
  const semMudar = <T>(executar: () => T): T => {
    const antes = orkmind.estado(), r = executar();
    assert.deepEqual(orkmind.estado(), antes);
    return r;
  };
  return { pessoas, forja, orkmind, rodar, doTime, aguardam, enviar, assinar, semMudar };
}
const recusado = (motivo: string) => ({ tipo: 'recusa', motivo });

test('RM121F5-SAIDA revisao: baixo, médio e importante de Builder só valem depois que Arquiteto ou Liderança aprova', () => comCasaDaMarcacao((casa) => {
  const { rodar, doTime, aguardam, enviar, assinar, semMudar, orkmind, pessoas } = montarTime(casa, 'github');
  // Cada importância duas vezes, uma para cada perfil que aprova. Todas esperam juntas.
  const enviadas = SEM_MERGE.flatMap(([digitada, importancia]) => (['arquiteto', 'lideranca'] as const).map((revisor) => {
    const memoria = enviar('autor', digitada);
    assert.deepEqual([memoria.registro.importance, memoria.operacao, memoria.resultado], [importancia, 'memory.submit', 'recebido']);
    return { ...memoria, revisor };
  }));
  assert.deepEqual([doTime(), aguardam('arquiteto')], [[], enviadas.map((m) => m.hash)]);

  const valem: Valor[] = [];
  for (const { hash, registro, revisor } of enviadas) {
    // Quem não aprova tenta pelo comando e com o pedido assinado à mão. O autor lê o próprio pedido, e os outros nem isso.
    for (const [nome, motivo] of [['autor', 'memory.access.profile-forbidden'], ['builder', 'memory.review.request-unknown'],
      ['mantenedor', 'memory.review.request-unknown'], ['leitor', 'memory.review.request-unknown']] as const) semMudar(() => {
      const tentada = rodar(nome, 'revisar', [hash], {}, ['aprovar']);
      assert.deepEqual([tentada.codigo, tentada.motivo], [1, motivo], nome);
      assert.deepEqual(assinar(nome, { aprova: hash }), recusado('memory.access.profile-forbidden'), nome);
    });
    assert.deepEqual(doTime(), valem);

    const feito = rodar(revisor, 'revisar', [hash], {}, ['aprovar']);
    assert.deepEqual([feito.codigo, feito.situacao, feito.estado], [0, 'decidido', 'approved'], feito.motivo);
    valem.push(registro);
    // Só esta passou a valer. As outras continuam à espera.
    assert.deepEqual(doTime(), valem);
    assert.deepEqual(aguardam(revisor), enviadas.slice(valem.length).map((m) => m.hash));
  }
  assert.deepEqual(orkmind.estado().decisions.map((d) => [d.request_hash, d.person_id]), enviadas.map((m) => [m.hash, pessoas[m.revisor].personId]));
  assert.deepEqual(rodar('autor', 'pedidos').itens.map((item: Valor) => item.estado), enviadas.map(() => 'approved'));
}));

test('RM121F5-SAIDA merge: a obrigatória só vale depois do merge do PR no coletivo, também com autor Arquiteto ou Liderança', async () => {
  for (const tipo of ['github', 'gitlab'] as const) await comCasaDaMarcacao((casa) => {
    const { rodar, doTime, aguardam, enviar, assinar, semMudar, orkmind, pessoas, forja } = montarTime(casa, tipo);
    const valem: Valor[] = [], doPessoal = pontaDe(forja.pessoal, 'main');
    for (const [i, [autor, revisor]] of ([['autor', 'arquiteto'], ['arquiteto', 'lideranca'], ['lideranca', 'arquiteto']] as const).entries()) {
      const nome = `${tipo}, ${autor}`, numero = i + 1, memoria = enviar(autor, 'obrigatória'), { hash, registro } = memoria;
      assert.deepEqual([registro.importance, memoria.operacao, memoria.resultado], ['mandatory', 'memory.submit', 'recebido'], nome);
      assert.ok(memoria.previa.includes(COLETIVO) && !memoria.previa.includes(PESSOAL), nome);

      // O PR só existe no coletivo, com o arquivo desta memória.
      const prs = forja.prs(), { repositorio, estado, arquivos } = prs[i];
      assert.deepEqual([prs.length, repositorio, estado, arquivos], [numero, COLETIVO, 'aberto', [`memorias/${hash}.json`]], nome);
      assert.deepEqual([branchesDe(forja.pessoal), pontaDe(forja.pessoal, 'main')], [['main'], doPessoal], nome);

      // Antes do merge, o ork não envia a aprovação, e a instância recusa a que foi assinada à mão.
      semMudar(() => {
        const cedo = rodar(revisor, 'revisar', [hash], {}, ['aprovar']);
        assert.deepEqual([cedo.codigo, cedo.motivo], [1, 'memory.decision.merge-missing'], nome);
        for (const quem of ['arquiteto', 'lideranca'] as const) {
          assert.deepEqual(assinar(quem, { aprova: hash }), recusado('memory.review.merge-required'), `${nome}, ${quem}`);
          assert.deepEqual(assinar(quem, { grava: registro }), recusado('memory.review.merge-required'), `${nome}, ${quem}`);
        }
      });
      assert.deepEqual([doTime(), aguardam(revisor)], [valem, [hash]], nome);

      const commit = forja.mesclar(numero, 'merge', pessoas[revisor].conta), feito = rodar(revisor, 'revisar', [hash]);
      assert.deepEqual([feito.codigo, feito.estado, feito.perguntas], [0, 'approved', []], feito.motivo);
      valem.push(registro);
      assert.deepEqual([doTime(), aguardam(revisor)], [valem, []], nome);
      const { evidence, person_id } = orkmind.estado().decisions.at(-1)!;
      assert.deepEqual([person_id, evidence?.id, evidence?.commit, evidence?.merged_by],
        [pessoas[revisor].personId, numero, commit, pessoas[revisor].personId], nome);
    }
  });
});

test('RM121F5-SAIDA direta: baixo, médio e importante de Arquiteto e Liderança valem na entrega, e a mesma gravação de Builder ou Mantenedor é recusada', () => comCasaDaMarcacao((casa) => {
  const { doTime, aguardam, enviar, assinar, semMudar, orkmind, forja } = montarTime(casa, 'github');
  const valem: Valor[] = [];
  for (const autor of ['arquiteto', 'lideranca'] as const) for (const [digitada, importancia] of SEM_MERGE) {
    const { registro, operacao, resultado } = enviar(autor, digitada), nome = `${autor}, ${importancia}`;
    assert.deepEqual([registro.importance, operacao, resultado], [importancia, 'memory.write', 'gravado'], nome);
    valem.push(registro);
    assert.deepEqual([doTime(), aguardam(autor)], [valem, []], nome);
    for (const outro of ['builder', 'mantenedor'] as const) semMudar(() =>
      assert.deepEqual(assinar(outro, { grava: registro }), recusado('memory.access.profile-forbidden'), `${nome}, ${outro}`));
  }
  // Só a gravação chegou à instância: nenhuma aprovação foi enviada, e a forja não foi chamada.
  assert.deepEqual([...new Set(orkmind.estado().requests.map((g) => g.request.operation))], ['memory.write']);
  assert.deepEqual([doTime().length, forja.chamadas()], [6, []]);
  // O mesmo pedido, com outro id e assinado por quem pode gravar direto, é aceito.
  assert.equal(assinar('arquiteto', { grava: valem[0] }).tipo, 'ok');
  assert.equal(doTime().length, 7);
}));
