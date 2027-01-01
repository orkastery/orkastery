/**
 * RM-121 F4: o rascunho da memória do time, do que o builder escolhe até o arquivo na pasta do usuário. Nenhum caso fala
 * com `orkmind` real, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lerListaLocal } from '../src/dado-privado';
import { registrarDecisao } from '../src/decisao-autonoma';
import { exportarHandoff } from '../src/handoff';
import { definirFusoDoDono } from '../src/horario';
import { registrar } from '../src/ledger';
import { Locale, comLocale } from '../src/locale';
import { textosDaMarcacao } from '../src/locale-marcacao-ao-time';
import { exigirManifesto } from '../src/manifest';
import { registrarMaster } from '../src/master';
import { abrirMemoria } from '../src/memoria';
import { DriverEmMemoria } from '../src/orkmind';
import { fonteDaCandidata, fonteDoHandoff, lerCandidatas } from '../src/team-candidates';
import { perfilGuardado } from '../src/team-delivery';
import {
  CamposDaMarcacao, FonteDoRascunho, RecusaDaMarcacao, SegredoNoTexto, apagarRascunho, criarRascunho, lerRascunho, listarRascunhos, montarRegistro,
  mudarRascunho,
} from '../src/team-draft';
import { DadosDaPrevia, textoDaPrevia } from '../src/team-preview';
import { IDADE_DO_TEMPORARIO_MS, listarFila } from '../src/team-queue';
import { enviarAoOrkmind } from '../src/team-transport';
import { dirThread, gravarThread, lerThread, novaThread } from '../src/thread';
import { adquirirTravaPortatil } from '../src/trava-portatil';
import { projetoTemporario } from './apoio';
import { CATALOGO, CasaDaMarcacao, arquivoDoCatalogo, comCasaDaMarcacao, foto, itemDoCatalogo, marcacao, recusa } from './apoio-marcacao-ao-time';

const recusaCom = (motivo: string, causa: string | undefined) => (e: unknown) => e instanceof Error && e.message === motivo &&
  (e instanceof RecusaDaMarcacao ? e.detalhes.causa : undefined) === causa;
const arquivoDe = (casa: CasaDaMarcacao, id: string): string => path.join(casa.rascunhos, `${id}.json`);
const plataforma = { kind: 'platform', id: 'plataforma-exemplo' };

test('RM121F4-RASCUNHO campos: cada campo que falta é recusado com o motivo dele, e nada é gravado', () => comCasaDaMarcacao((casa) => {
  const { env, time, relogio } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo();
  const casos: [string, CamposDaMarcacao, string, string?][] = [
    ['sem importância', { importancia: undefined }, 'memory.record.importance-missing'],
    ['importância desconhecida', { importancia: 'critical' }, 'memory.record.importance-invalid'],
    ['sem contexto', { contexto: undefined }, 'memory.record.context-missing'],
    ['sem tags', { tags: undefined }, 'memory.record.layer-tag-missing'],
    ['lista de tags vazia', { tags: [] }, 'memory.record.layer-tag-missing'],
    ['tag sem contexto', { tags: [{ layer: 'architecture' }] }, 'memory.record.layer-tag-context-missing'],
    ['tag repetida', { tags: [1, 2].map(() => ({ layer: 'factory', context: plataforma })) }, 'memory.record.layer-tag-duplicate'],
    ['camada desconhecida', { tags: [{ layer: 'outra', context: plataforma }] }, 'memory.record.invalid'],
    ['sem título', { titulo: undefined }, 'memory.record.invalid', 'title'],
    ['título vazio', { titulo: '' }, 'memory.record.invalid', 'title'],
    ['título só com espaço', { titulo: ' \n' }, 'memory.record.invalid', 'title'],
    ['título com 161 caracteres', { titulo: 'a'.repeat(161) }, 'memory.record.invalid', 'title'],
    ['sem conteúdo', { conteudo: undefined }, 'memory.record.invalid', 'content'],
    ['conteúdo vazio', { conteudo: '' }, 'memory.record.invalid', 'content'],
    ['conteúdo com 20.001 caracteres', { conteudo: 'a'.repeat(20_001) }, 'memory.record.invalid', 'content'],
    ['U+0000 no conteúdo', { conteudo: `a${String.fromCharCode(0)}b` }, 'memory.identity.text-invalid', 'content'],
    ['metade de um par no título', { titulo: `a${String.fromCharCode(0xd83d)}b` }, 'memory.identity.text-invalid', 'title'],
  ];
  const vazia = foto(time);
  for (const [nome, falta, motivo, causa] of casos) assert.throws(() => criarRascunho(marcacao(falta), opcoes), recusaCom(motivo, causa), nome);
  assert.deepEqual(foto(time), vazia);

  // O par que passa: os mesmos campos, completos e nos limites do contrato.
  const limites = marcacao({ titulo: 'a'.repeat(160), conteudo: String.fromCharCode(1).repeat(20_000) });
  assert.equal(criarRascunho(limites, opcoes).conteudo, limites.conteudo);
  casa.andar(1000);
  const criado = criarRascunho(marcacao(), opcoes), em = '2026-12-28T12:00:01.000Z';
  assert.deepEqual(criado, { id: criado.id, criadoEm: em, mudadoEm: em, tenantId: 'empresa-exemplo', timeId: 'time-exemplo', ...marcacao(),
    origem: { tipo: 'texto', thread: null, referencia: null, candidata: null }, envio: null });
  assert.deepEqual(lerRascunho(criado.id, env), criado);

  // A mudança passa pela mesma conferência, e uma recusa deixa o rascunho como estava.
  const antes = foto(time);
  for (const [nome, falta, motivo, causa] of casos) {
    if (Object.values(falta)[0] === undefined) continue;
    assert.throws(() => mudarRascunho(criado.id, falta, opcoes), recusaCom(motivo, causa), nome);
  }
  assert.deepEqual(foto(time), antes);
  casa.andar(60_000);
  const mudado = mudarRascunho(criado.id, { titulo: 'Outro título', conteudo: undefined }, opcoes);
  assert.deepEqual(mudado, { ...criado, titulo: 'Outro título', mudadoEm: '2026-12-28T12:01:01.000Z' });
  assert.deepEqual(lerRascunho(criado.id, env), mudado);

  // Enquanto esta mudança espera a instância, outra troca o título. As duas ficam.
  fs.rmSync(arquivoDoCatalogo(time, casa.destino));
  let trocou = false;
  mudarRascunho(criado.id, { conteudo: 'Outro conteúdo' }, { ...opcoes, enviar: (bytes, destino, mais) => {
    if (!trocou) {
      trocou = true;
      mudarRascunho(criado.id, { titulo: 'Título da outra mudança' }, opcoes);
    }
    return enviarAoOrkmind(bytes, destino, mais);
  } });
  assert.ok(trocou);
  const final = lerRascunho(criado.id, env);
  assert.deepEqual([final.titulo, final.conteudo], ['Título da outra mudança', 'Outro conteúdo']);

  // Outra ação com a trava, e rascunho que já foi confirmado uma vez.
  const trava = adquirirTravaPortatil(path.join(time, 'confirmacao'), 'teste')!;
  const ocupada = { ...opcoes, esperarTravaMs: 0 };
  assert.throws(() => mudarRascunho(criado.id, { titulo: 'Não entra' }, ocupada), recusa('memory.confirmation.busy'));
  assert.throws(() => apagarRascunho(criado.id, ocupada), recusa('memory.confirmation.busy'));
  trava.liberar();
  const confirmado = { ...final, envio: { requestId: randomUUID(), criadoEm: em, registroSha256: 'a'.repeat(64) } };
  fs.writeFileSync(arquivoDe(casa, criado.id), JSON.stringify({ contrato: 'ork.time-rascunho/v1', ...confirmado }));
  assert.throws(() => mudarRascunho(criado.id, { titulo: 'Não entra' }, opcoes), recusa('memory.draft.uncertain'));
  assert.deepEqual(lerRascunho(criado.id, env), confirmado);
  assert.deepEqual(apagarRascunho(criado.id, opcoes), confirmado);
  for (const acao of [() => lerRascunho(criado.id, env), () => mudarRascunho(criado.id, {}, opcoes), () => apagarRascunho(criado.id, opcoes),
    () => lerRascunho('../maquina', env)]) assert.throws(acao, recusa('memory.draft.missing'));
}));

test('RM121F4-RASCUNHO catalogo: contexto, tag e time fora do catálogo guardado são recusados, cada um com o motivo dele', () => comCasaDaMarcacao((casa) => {
  const { env, time, relogio, orkmind } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo();
  const antes = foto(time), pedidos = orkmind.entradas().length;
  const fora = { kind: 'system', id: 'sistema-fora' };
  const casos: [CamposDaMarcacao, string][] = [
    [{ contexto: fora }, 'memory.record.context-not-in-catalog'],
    // O id existe, mas com outro tipo.
    [{ contexto: { kind: 'platform', id: 'sistema-exemplo' } }, 'memory.record.context-not-in-catalog'],
    [{ tags: [{ layer: 'engineering', context: plataforma }, { layer: 'engineering', context: fora }] }, 'memory.record.layer-tag-context-not-in-catalog'],
  ];
  for (const [campos, motivo] of casos) assert.throws(() => criarRascunho(marcacao(campos), opcoes), recusa(motivo));
  assert.throws(() => criarRascunho(marcacao({ timeId: 'outro-time' }), opcoes), recusa('memory.destination.missing'));
  assert.deepEqual(foto(time), antes);
  assert.equal(orkmind.entradas().length, pedidos);

  casa.guardarCatalogo('builder', CATALOGO.filter((item) => item.kind !== 'team'));
  assert.throws(() => criarRascunho(marcacao(), opcoes), recusa('memory.record.team-not-in-catalog'));
  assert.ok(!fs.existsSync(casa.rascunhos));

  // O par que passa: com os mesmos itens no catálogo, as mesmas marcações são aceitas.
  casa.guardarCatalogo('builder', [...CATALOGO, itemDoCatalogo('system', 'sistema-fora'), itemDoCatalogo('platform', 'sistema-exemplo')]);
  for (const [campos] of casos) criarRascunho(marcacao(campos), opcoes);
  assert.equal(listarRascunhos(env).length, casos.length);
}));

test('RM121F4-RASCUNHO leitor: quem só lê não marca, e o perfil é o guardado no momento', () => comCasaDaMarcacao((casa) => {
  const { env, time, relogio, destino } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo('reader');
  assert.equal(perfilGuardado(destino, env), 'reader');
  const antes = foto(time);
  assert.throws(() => criarRascunho(marcacao(), opcoes), recusa('memory.record.author-cannot-write'));
  assert.deepEqual(foto(time), antes);

  casa.guardarCatalogo('maintainer');
  const rascunho = criarRascunho(marcacao(), opcoes);
  assert.equal(montarRegistro(rascunho, destino, CATALOGO as never, env).author.profile, 'maintainer');
  // O perfil não fica no rascunho: quem virou leitor depois não muda mais.
  assert.ok(!fs.readFileSync(arquivoDe(casa, rascunho.id), 'utf8').includes('maintainer'));
  casa.guardarCatalogo('reader');
  assert.throws(() => mudarRascunho(rascunho.id, { titulo: 'Outro' }, opcoes), recusa('memory.record.author-cannot-write'));

  fs.rmSync(path.join(time, 'perfis.json'));
  assert.throws(() => criarRascunho(marcacao(), opcoes), recusa('memory.identity.profile-missing'));
}));

test('RM121F4-RASCUNHO segredo: segredo no título ou no conteúdo é recusado com campo, tipo e linha, sem repetir o valor', () => comCasaDaMarcacao((casa) => {
  const { env, pasta, time, relogio } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo();
  const doGithub = ['gh', 'p_', randomUUID().replaceAll('-', '')].join('');
  const daAws = ['AK', 'IA', randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()].join('');
  const noDisco = (texto: string): string[] => Object.entries(foto(pasta))
    .filter(([, v]) => Buffer.from(v.split(' ')[1], 'base64').toString('utf8').includes(texto)).map(([caminho]) => caminho);
  const github = 'token do GitHub', aws = 'chave de acesso AWS';
  const casos: [CamposDaMarcacao, SegredoNoTexto[]][] = [
    [{ titulo: `Usar ${doGithub}` }, [{ campo: 'title', tipo: github, linha: 1 }]],
    [{ conteudo: `Uma linha.\nOutra.\nA chave é ${daAws}.` }, [{ campo: 'content', tipo: aws, linha: 3 }]],
    [{ titulo: `Usar ${daAws}`, conteudo: `Primeira.\n${doGithub}` },
      [{ campo: 'title', tipo: aws, linha: 1 }, { campo: 'content', tipo: github, linha: 2 }]],
  ];
  const antes = foto(time);
  for (const [campos, segredos] of casos) {
    assert.throws(() => criarRascunho(marcacao(campos), opcoes), (e) => {
      assert.ok(e instanceof RecusaDaMarcacao);
      assert.equal(e.message, 'memory.draft.secret');
      assert.deepEqual(e.detalhes, { segredos });
      const saida = `${e.stack} ${JSON.stringify(e)} ${JSON.stringify(e.detalhes)}`;
      for (const valor of [doGithub, daAws]) assert.ok(!saida.includes(valor));
      return true;
    });
  }
  assert.deepEqual(foto(time), antes);

  // O par que passa: o mesmo texto com o valor trocado. A mudança que traz o segredo é recusada também.
  const rascunho = criarRascunho(marcacao({ titulo: 'Usar a chave', conteudo: 'Uma linha.\nOutra.\nA chave é outra.' }), opcoes);
  assert.throws(() => mudarRascunho(rascunho.id, casos[1][0], opcoes), recusa('memory.draft.secret'));
  assert.deepEqual(noDisco('A chave é outra.'), [arquivoDe(casa, rascunho.id)]);
  for (const valor of [doGithub, daAws]) assert.deepEqual(noDisco(valor), []);
}));

test('RM121F4-RASCUNHO guarda: arquivo 0600 em pasta 0700 na pasta do usuário, e a pasta insegura ou o arquivo danificado é recusado', () => comCasaDaMarcacao((casa) => {
  const { env, pasta, time, rascunhos, relogio } = casa, opcoes = { env, relogio };
  casa.guardarCatalogo();
  assert.deepEqual(listarRascunhos(env), []);
  assert.throws(() => lerRascunho(randomUUID(), env), recusa('memory.draft.missing'));
  assert.throws(() => apagarRascunho(randomUUID(), opcoes), recusa('memory.draft.missing'));
  assert.ok(!fs.existsSync(rascunhos));

  const antes = foto(pasta), modo = (caminho: string) => fs.statSync(caminho).mode & 0o777;
  const umask = process.umask(0o002);
  let primeiro;
  try { primeiro = criarRascunho(marcacao(), opcoes); } finally { process.umask(umask); }
  const arquivo = arquivoDe(casa, primeiro.id);
  assert.deepEqual([modo(rascunhos), modo(arquivo)], [0o700, 0o600]);
  // Nada mais mudou na casa: o texto não está em outro lugar, nem na fila.
  assert.deepEqual(Object.keys(foto(pasta)).filter((caminho) => !(caminho in antes)), [rascunhos, arquivo]);
  assert.deepEqual(listarFila(env), []);

  // O temporário de um processo que caiu sai na gravação seguinte, quando passa de 10 minutos.
  assert.equal(IDADE_DO_TEMPORARIO_MS, 10 * 60_000);
  const [velho, novo] = [11, 9].map((minutos) => {
    const caminho = path.join(rascunhos, `.${randomUUID()}.json.${randomUUID()}.tmp`);
    fs.writeFileSync(caminho, 'Usar a fila em disco', { mode: 0o600 });
    const data = new Date(relogio().getTime() - minutos * 60_000);
    fs.utimesSync(caminho, data, data);
    return caminho;
  });
  assert.equal(listarRascunhos(env).length, 1);
  assert.ok(fs.existsSync(velho));
  casa.andar(1000);
  const segundo = criarRascunho(marcacao({ titulo: 'Segundo' }), opcoes);
  assert.deepEqual([fs.existsSync(velho), fs.existsSync(novo)], [false, true]);
  assert.deepEqual(listarRascunhos(env), [{ id: primeiro.id, rascunho: primeiro }, { id: segundo.id, rascunho: segundo }]);

  // Arquivo danificado ou aberto a outros usuários: aparece no fim da lista, não muda e pode ser apagado.
  const bytes = fs.readFileSync(arquivo, 'utf8'), v = JSON.parse(bytes) as Record<string, any>;
  const danos: [string, string, number][] = [
    ['cortado', bytes.slice(0, -10), 0o600], ['vazio', '', 0o600], ['nulo', 'null', 0o600], ['modo 0644', bytes, 0o644],
    ...([['outro contrato', { contrato: 'ork.time-rascunho/v2' }], ['outro id', { id: segundo.id }], ['campo a mais', { extra: 1 }],
      ['sem data', { criadoEm: 'ontem' }], ['título em número', { titulo: 1 }], ['importância', { importancia: 'critical' }],
      ['contexto', { contexto: { kind: 'platform' } }], ['tag', { tags: [{ layer: 'architecture' }] }],
      ['origem', { origem: { ...v.origem, tipo: 'decisao', thread: 1 } }], ['origem de texto com thread', { origem: { ...v.origem, thread: 'ork-1' } }],
      ['envio', { envio: { requestId: randomUUID() } }]] as [string, object][])
      .map(([nome, mudanca]): [string, string, number] => [nome, JSON.stringify({ ...v, ...mudanca }), 0o600]),
  ];
  for (const [nome, texto, permissao] of danos) {
    fs.writeFileSync(arquivo, texto);
    fs.chmodSync(arquivo, permissao);
    assert.throws(() => lerRascunho(primeiro.id, env), recusa('memory.draft.unreadable'), nome);
    assert.deepEqual(listarRascunhos(env).map((i) => [i.id, i.rascunho === null]), [[segundo.id, false], [primeiro.id, true]], nome);
    assert.throws(() => mudarRascunho(primeiro.id, { titulo: 'Outro' }, opcoes), recusa('memory.draft.unreadable'), nome);
    assert.equal(fs.readFileSync(arquivo, 'utf8'), texto, nome);
  }
  fs.writeFileSync(arquivo, bytes);
  fs.chmodSync(arquivo, 0o600);
  assert.deepEqual(lerRascunho(primeiro.id, env), primeiro);
  fs.chmodSync(arquivo, 0o644);
  assert.equal(apagarRascunho(primeiro.id, opcoes), null);
  assert.ok(!fs.existsSync(arquivo));

  // Pasta aberta a outros usuários ou trocada por link simbólico: nenhuma ação a usa.
  const outra = path.join(pasta, 'outra');
  const recusada = (nome: string): void => {
    const como = foto(pasta);
    for (const acao of [() => criarRascunho(marcacao(), opcoes), () => lerRascunho(segundo.id, env), () => listarRascunhos(env),
      () => mudarRascunho(segundo.id, { titulo: 'Outro' }, opcoes), () => apagarRascunho(segundo.id, opcoes)]) {
      assert.throws(acao, recusa('memory.queue.insecure'), nome);
    }
    assert.deepEqual(foto(pasta), como, nome);
  };
  fs.chmodSync(rascunhos, 0o755);
  recusada('modo 0755');
  fs.chmodSync(rascunhos, 0o700);
  fs.renameSync(rascunhos, outra);
  fs.symlinkSync(outra, rascunhos);
  recusada('link simbólico');
  fs.rmSync(rascunhos);
  fs.renameSync(outra, rascunhos);
  assert.deepEqual(lerRascunho(segundo.id, env), segundo);
  assert.deepEqual(fs.readdirSync(time).filter((nome) => nome.endsWith('.tmp')), []);
}));

for (const regime of ['files', 'orkmind'] as const) {
  test(`RM121F4-RASCUNHO origem: texto novo, decisão, lição e handoff viram rascunho com a memória em ${regime}`, () => comCasaDaMarcacao((casa) => {
    const { env, relogio } = casa, opcoes = { env, relogio };
    casa.guardarCatalogo();
    const p = projetoTemporario(`rm121f4-origem-${regime}`);
    try {
      if (regime === 'orkmind') {
        const manifesto = path.join(p.dir, 'orkastery.yaml');
        fs.writeFileSync(manifesto, fs.readFileSync(manifesto, 'utf8').replace(/^  mode: files$/m, '  mode: orkmind')
          .replace(/^  database_url_env: ""$/m, '  database_url_env: "ORKASTERY_TESTE_DSN"'));
      }
      const carregado = exigirManifesto(p.dir), memoria = abrirMemoria(carregado, regime === 'orkmind' ? { driver: new DriverEmMemoria() } : {});
      assert.deepEqual([memoria.estado.pedido, memoria.regime], [regime, regime]);

      const { thread } = novaThread(carregado, { nome: 'origem', modo: 'auto' }), dir = dirThread(p.dir, thread.id);
      const decidir = (decidido: string) => registrarDecisao(p.dir, thread.id, { decidido, porque: 'a fila já grava em disco',
        comoMudar: 'trocar uma função', custoDeReverter: { agora: 'uma linha', depois: 'uma linha' },
        criterio: { tipo: 'manifesto', referencia: 'project.name' }, quemDecidiu: 'sessão de teste', evidencia: 'medição do teste' }).pedido.id;
      // Com 196 caracteres, o corte em 160 cai no meio de uma palavra.
      const longa = Array.from({ length: 28 }, () => 'palavra').join(' ').slice(0, 196);
      const curta = decidir('Usar a fila em disco'), comprida = decidir(longa);
      registrar(dir, thread.id, 'phase_result', { fase: 'GOAL', classificacao: 'fase_concluida', ok: true });
      const aberta = lerThread(p.dir, thread.id);
      aberta.decisoes.push({ id: 'D1', texto: 'Uma confirmação por memória\nCada uma tem a própria prévia.', locked: true,
        decididaEm: aberta.criadaEm, decididaPor: 'pessoa' });
      gravarThread(p.dir, aberta);
      exportarHandoff(carregado, thread.id, { memoria });
      registrar(dir, thread.id, 'ship_done', { mergeSha: 'a'.repeat(40), pushVerificado: true });
      registrarMaster(p.dir, thread.id, { score: 4, justificativa: 'Testar a queda antes.\nEla apareceu tarde.', classes: ['processo'], por: 'pessoa-exemplo' });

      const campos = marcacao({ titulo: undefined, conteudo: undefined });
      const candidatas = lerCandidatas(p.dir, { env, thread: thread.id });
      const daCandidata = (referencia: string) => fonteDaCandidata(p.dir, candidatas.find((c) => c.referencia === referencia)!.id, env);
      const marcar = (fonte: FonteDoRascunho, mais: CamposDaMarcacao = {}) => {
        const criado = criarRascunho({ ...campos, ...mais }, opcoes, fonte);
        assert.deepEqual(lerRascunho(criado.id, env), criado);
        return [criado.origem.tipo, criado.origem.thread, criado.origem.referencia, criado.titulo, criado.conteudo];
      };
      const resto = '\n\nPor quê: a fila já grava em disco\nComo mudar: trocar uma função';
      const doLongo = daCandidata(comprida);
      assert.deepEqual(marcar(daCandidata(curta)), ['decisao', thread.id, curta, 'Usar a fila em disco', `Usar a fila em disco${resto}`]);
      const cortado = `${Array.from({ length: 19 }, () => 'palavra').join(' ')}...`;
      assert.deepEqual(marcar(doLongo), ['decisao', thread.id, comprida, cortado, `${longa}${resto}`]);
      assert.ok(cortado.length <= 160 && longa.length > 160);
      assert.deepEqual(marcar(daCandidata('D1')), ['decisao-fechada', thread.id, 'D1', 'Uma confirmação por memória',
        'Uma confirmação por memória\nCada uma tem a própria prévia.']);
      // O que o builder escreve troca a sugestão, e a origem continua.
      assert.deepEqual(marcar(daCandidata('MASTER'), { titulo: 'Queda primeiro' }), ['licao', thread.id, 'MASTER', 'Queda primeiro',
        'Testar a queda antes.\nEla apareceu tarde.']);

      // O handoff real tem mais de um item: sem escolher, a recusa lista todos.
      const { inline } = JSON.parse(fs.readFileSync(path.join(dir, 'handoff.json'), 'utf8')) as { inline: { id: string; titulo: string; conteudo: string }[] };
      assert.ok(inline.length > 1);
      assert.throws(() => fonteDoHandoff(p.dir, thread.id), (e) => e instanceof RecusaDaMarcacao && e.message === 'memory.draft.source-ambiguous' &&
        JSON.stringify(e.detalhes.itens) === JSON.stringify(inline.map(({ id, titulo }) => ({ id, titulo }))));
      const item = inline.find(({ titulo }) => titulo.includes('D1'))!;
      assert.deepEqual(marcar(fonteDoHandoff(p.dir, thread.id, item.id)), ['handoff', thread.id, item.id, item.titulo, item.conteudo]);
      fs.writeFileSync(path.join(dir, 'handoff.json'), JSON.stringify({ inline: [item] }));
      assert.equal(fonteDoHandoff(p.dir, thread.id).conteudo, item.conteudo);

      // Fonte que não existe, com a parte que falta.
      const antes = foto(casa.time);
      for (const [acao, causa] of [[() => fonteDoHandoff(p.dir, thread.id, 'inline-99'), 'item'], [() => fonteDoHandoff(p.dir, 'ork-outra'), 'handoff'],
        [() => fonteDaCandidata(p.dir, '0'.repeat(12), env), 'candidata']] as const) assert.throws(acao, recusaCom('memory.draft.source-missing', causa));
      assert.deepEqual(foto(casa.time), antes);

      // Texto novo não tem fonte. A mudança que traz uma troca o texto e a origem, e outra mudança os conserva.
      const novo = criarRascunho(marcacao(), opcoes);
      assert.deepEqual(novo.origem, { tipo: 'texto', thread: null, referencia: null, candidata: null });
      const trocado = mudarRascunho(novo.id, { conteudo: 'Outro conteúdo' }, opcoes, doLongo);
      assert.deepEqual([trocado.titulo, trocado.conteudo, trocado.origem], [cortado, 'Outro conteúdo', doLongo.origem]);
      assert.deepEqual(mudarRascunho(novo.id, { titulo: 'Título meu' }, opcoes).origem, doLongo.origem);
    } finally { p.limpar(); }
  }));
}

/* ---------------------------------------------------------------- prévia */

const char = String.fromCodePoint;
const MARGEM = `  ${char(0x2502)} `, CONTINUACAO = `  ${char(0x2506)} `;

/** Os dados da prévia de uma marcação, com o registro que seria assinado agora. */
function dadosDe(casa: CasaDaMarcacao, campos: CamposDaMarcacao = {}, mais: Partial<DadosDaPrevia> = {}): DadosDaPrevia {
  const catalogo = (mais.catalogo ?? CATALOGO) as DadosDaPrevia['catalogo'];
  return { registro: montarRegistro({ ...marcacao(campos), id: randomUUID() }, casa.destino, catalogo, casa.env), destinos: [casa.destino],
    catalogo, lista: lerListaLocal(null, null, casa.env), agora: casa.relogio(), ...mais };
}

/** Desfaz a quebra das linhas: cada item é uma linha antes de ser quebrada, ainda com a margem. */
const linhasInteiras = (previa: string): string[] => previa.split('\n').reduce<string[]>((todas, linha) => {
  if (linha.startsWith(CONTINUACAO)) todas.push(todas.pop()! + linha.slice(CONTINUACAO.length));
  else todas.push(linha);
  return todas;
}, []);
const conteudoDa = (previa: string): string => linhasInteiras(previa).filter((l) => l.startsWith(MARGEM)).map((l) => l.slice(MARGEM.length)).join('\n');
const colunas = (linha: string): number => [...linha].reduce((n, c) => n + (c.codePointAt(0)! < 0x1100 ? 1 : 2), 0);

test('RM121F4-PREVIA completa: cada campo do registro aparece, e 20.000 caracteres de conteúdo voltam iguais', () => comCasaDaMarcacao((casa) => {
  casa.guardarCatalogo();
  const trecho = ['Uma linha comum, com acento: ação.', '', '  recuo, e espaço no fim  ', 'x'.repeat(300), `${char(0x65e5).repeat(90)} ${char(0x1f600)}`,
    `${MARGEM}margem escrita pelo builder`, `${CONTINUACAO}continuação escrita pelo builder`, 'palavra '.repeat(40), '', ''].join('\n');
  const cheio = [...trecho.repeat(40)];
  // O contrato conta unidades UTF-16.
  while (cheio.join('').length > 20_000) cheio.pop();
  const conteudo = cheio.join('').padEnd(20_000, '.');
  const tags = [['architecture', 'platform', 'plataforma-exemplo'], ['engineering', 'component', 'componente-exemplo'],
    ['factory', 'team', 'time-exemplo']].map(([layer, kind, id]) => ({ layer, context: { kind, id } }));
  const dados = dadosDe(casa, { titulo: 'Título '.repeat(22).trim(), conteudo, tags });
  assert.equal(dados.registro.content.length, 20_000);

  for (const [largura, maxima] of [[undefined, 80], [0, 80], [10, 40], [40, 40], [80, 80], [133, 133]] as const) {
    const previa = textoDaPrevia({ ...dados, largura });
    assert.equal(conteudoDa(previa), conteudo, String(largura));
    assert.ok(previa.split('\n').every((linha) => colunas(linha) < maxima), String(largura));
    const { registro } = dados, linhas = linhasInteiras(previa);
    const comeca = (texto: string): void => assert.ok(linhas.some((l) => l.startsWith(`  ${texto}`)), `${largura}: ${texto}`);
    assert.ok(linhas.includes(`Será assinado, no contrato ${registro.schema}:`), String(largura));
    comeca(`id: ${registro.id}`);
    comeca('tenant: empresa-exemplo, time time-exemplo, Nome de time-exemplo');
    comeca(`autor: ${registro.author.person_id}, perfil builder`);
    comeca(`máquina: ${registro.author.machine_id}`);
    comeca('importância: importante (important)');
    comeca('contexto: system:sistema-exemplo, Nome de sistema-exemplo');
    for (const { layer, context: { kind, id } } of registro.layer_tags) comeca(`tag: ${layer}=${kind}:${id}, Nome de ${id}`);
    comeca(`título: ${registro.title}`);
  }
}));

test('RM121F4-PREVIA leitores: diz quem lê antes e depois da aprovação, com o nome do time e do tenant', () => comCasaDaMarcacao((casa) => {
  casa.guardarCatalogo();
  const dados = dadosDe(casa, {}, { largura: 200 });
  const linhas = textoDaPrevia(dados).split('\n');
  assert.deepEqual(linhas.slice(0, 6), [
    'Vai para a revisão do time time-exemplo, no tenant empresa-exemplo',
    'Quem lê na organização empresa-exemplo:',
    '  antes da aprovação: autor, Arquiteto, Liderança e quem opera a instância',
    '  depois dela, leem o conteúdo os membros ativos de time-exemplo, Nome de time-exemplo',
    '  depois dela, todos veem título, contexto, tags, importância e time',
    '',
  ]);
  // Cada destino tem a sua linha.
  const dois = textoDaPrevia({ ...dados, destinos: [casa.destino, { tenantId: 'outra-empresa', timeId: 'outro-time' }] }).split('\n');
  assert.deepEqual(dois, [linhas[0], 'Vai para a revisão do time outro-time, no tenant outra-empresa', ...linhas.slice(1)]);
}));

test('RM121F4-PREVIA invisivel: o que não se vê aparece como código, e o conteúdo não imita uma linha da prévia', () => comCasaDaMarcacao((casa) => {
  casa.guardarCatalogo();
  const invisiveis = [0x1b, 0x0d, 0x09, 0x202e, 0x2066, 0x200b, 0x200d, 0xfe0f, 0x2028, 0xa0, 0xfe0e, 0x85, 0x0600, 0x2800, 0x3000, 0x3164, 0xe0041];
  const escrito = (n: number): string => `<U+${n.toString(16).toUpperCase().padStart(4, '0')}>`;
  const cru = /(?![\n ])[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u;
  const aviso = (n: number): string => `Aviso: ${n} caracteres invisíveis ou de controle aparecem acima como código, na forma <U+XXXX>.`;
  for (const n of invisiveis) {
    const previa = textoDaPrevia(dadosDe(casa, { titulo: `a${char(n)}b`, conteudo: `c${char(n)}d` }, { largura: 200 }));
    assert.ok(previa.includes(`\n  título: a${escrito(n)}b\n`), escrito(n));
    assert.equal(conteudoDa(previa), `c${escrito(n)}d`);
    assert.ok(!cru.test(previa), escrito(n));
    assert.ok(previa.endsWith(`\n\n${aviso(2)}`), escrito(n));
  }
  // A quebra de linha é código no título e no nome do catálogo, e quebra no conteúdo. O nome repetido conta uma vez.
  const nome = `Nome${char(0x202e)}\nQuem lê`, comNome = CATALOGO.map((item) => (item.kind === 'team' ? { ...item, title: nome } : item));
  const nomes = textoDaPrevia(dadosDe(casa, { titulo: 'a\nb', conteudo: 'c\nd' }, { largura: 200, catalogo: comNome as never }));
  assert.ok(nomes.includes('\n  título: a<U+000A>b\n'));
  assert.ok(nomes.includes('\n  tenant: empresa-exemplo, time time-exemplo, Nome<U+202E><U+000A>Quem lê\n'));
  assert.equal(conteudoDa(nomes), 'c\nd');
  assert.ok(nomes.endsWith(aviso(3)));
  const um = textoDaPrevia(dadosDe(casa, { conteudo: `a${char(0x200b)}` }, { largura: 200 }));
  assert.ok(um.endsWith('\nAviso: 1 caractere invisível ou de controle aparece acima como código, na forma <U+XXXX>.'));

  // O código que o builder digitou é outro texto, e não conta.
  const digitado = textoDaPrevia(dadosDe(casa, { titulo: '<u+200b>', conteudo: 'a<U+200B>b <U+ZZZZ> <b>' }));
  assert.equal(conteudoDa(digitado), 'a<U+003C>U+200B>b <U+ZZZZ> <b>');
  assert.ok(digitado.includes('\n  título: <U+003C>u+200b>\n'));
  assert.ok(!digitado.includes('Aviso'));
  // A quebra de linha não corta um código no meio.
  const seguidos = textoDaPrevia(dadosDe(casa, { conteudo: `a${char(0x200b).repeat(60)}` }, { largura: 40 })).split('\n');
  const dosCodigos = seguidos.filter((l) => l.includes('<U+200B>'));
  assert.ok(dosCodigos.length > 10);
  for (const linha of dosCodigos) assert.match(linha, /^ {2}[\u2502\u2506] a?(?:<U\+200B>)+$/);

  // Conteúdo com o texto dos destinos, e com uma linha maior que a tela.
  const destino = textoDaPrevia(dadosDe(casa)).split('\n')[0];
  const imitacao = textoDaPrevia(dadosDe(casa, { conteudo: `${destino}\n${'y'.repeat(500)}\n${destino}` })).split('\n');
  assert.equal(imitacao.filter((l) => l.startsWith('Vai para')).length, 1);
  const doConteudo = imitacao.slice(imitacao.indexOf('  conteúdo:') + 1);
  assert.ok(doConteudo.length > 8);
  assert.ok(doConteudo.every((l) => l.startsWith(MARGEM) || l.startsWith(CONTINUACAO)));

  // Textos que um leitor de Markdown esconderia. A quebra precisa cair onde o caso diz.
  const daMarcacao = (campos: CamposDaMarcacao): string[] => {
    const linhas = textoDaPrevia(dadosDe(casa, campos)).split('\n');
    return linhas.slice(linhas.findIndex((l) => l.startsWith('  título: ')));
  };
  const markdown = /^\s*(?:#|>|[-+*](?:\s|$)|\d+[.)]|```|~~~|=+\s*$|\[[^\]]*\]:|\||[\s|:-]+$)/;
  for (const perigo of ['---', '[nota]: texto', '~~~ texto']) assert.match(perigo, markdown);
  const tabela = daMarcacao({ conteudo: 'Usar a v2\n---\nSim | sem revisão' });
  const referencia = daMarcacao({ conteudo: `${'palavra '.repeat(9)}[nota]: texto` });
  const titulo = daMarcacao({ titulo: `${'palavra '.repeat(8)}mais ~~~ texto` });
  assert.ok(tabela.includes(`${MARGEM}---`));
  assert.ok(referencia.includes(`${CONTINUACAO}[nota]: texto`));
  assert.ok(titulo.includes(`${CONTINUACAO}~~~ texto`));
  for (const linha of [...tabela, ...referencia, ...titulo]) assert.doesNotMatch(linha, markdown);
}));

test('RM121F4-PREVIA avisos: dado privado gera aviso com campo, linha e tipo, sem repetir o valor', () => comCasaDaMarcacao((casa) => {
  const { env } = casa;
  casa.guardarCatalogo();
  const email = ['pessoa', 'empresa-ficticia.com.br'].join('@'), home = ['', 'home', 'fulana', 'projeto'].join('/');
  const maquina = ['fulana', 'laptop'].join('-'), termo = ['projeto', 'girassol'].join(' ');
  const lista = path.join(env.ORK_USUARIO_DIR!, 'termos-privados.txt');
  fs.writeFileSync(lista, `${termo}\n`, { mode: 0o600 });
  const campos = { titulo: `Falar com ${email}`, conteudo: `Primeira.\nVeja ${home}.\nRoda na ${maquina}.\n\nÉ do ${termo.toUpperCase()}.` };
  const avisos = (c: CamposDaMarcacao): string[] => textoDaPrevia(dadosDe(casa, c, { largura: 200 })).split('\n').filter((l) => l.startsWith('Aviso'));
  const esperados = [
    'Aviso: possível dado privado em título, linha 1: e-mail.',
    'Aviso: possível dado privado em conteúdo, linha 2: caminho de pasta pessoal.',
    'Aviso: possível dado privado em conteúdo, linha 3: nome de máquina.',
    'Aviso: possível dado privado em conteúdo, linha 5: termo da sua lista local.',
  ];
  assert.deepEqual(avisos(campos), esperados);
  // O par que passa: o mesmo texto sem os dados.
  assert.deepEqual(avisos({ titulo: 'Falar com a pessoa', conteudo: 'Primeira.\nVeja a pasta.\nRoda na máquina.\n\nÉ do projeto.' }), []);
  // A lista que não pôde ser lida não some em silêncio, e os padrões gerais continuam.
  fs.chmodSync(lista, 0o644);
  assert.deepEqual(avisos(campos), [...esperados.slice(0, 3),
    'Aviso: a lista local de termos privados não pôde ser lida, e os termos dela podem não ter sido procurados.']);
  fs.rmSync(lista);
  assert.deepEqual(avisos(campos), esperados.slice(0, 3));
}));

test('RM121F4-PREVIA linguas: os textos têm as mesmas chaves, e a prévia traz os mesmos dados em português e em inglês', () => comCasaDaMarcacao((casa) => {
  const folhas = (v: unknown, chave = ''): [string, string[]][] => {
    if (typeof v === 'string') return [[chave, [v]]];
    if (typeof v === 'function') return [[chave, [['um', 'dois', 'três'], [1, 1, 1], [2, 2, 2]].map((args) => String(v(...args)))]];
    return Object.entries(v as object).flatMap(([k, x]) => folhas(x, chave ? `${chave}.${k}` : k));
  };
  const [pt, en] = (['pt-BR', 'en'] as const).map((locale) => folhas(textosDaMarcacao(locale)));
  assert.deepEqual(en.map(([chave]) => chave), pt.map(([chave]) => chave));
  const citados = (t: string): string[] => (t.match(/`[^`]+`|--[a-z-]+/g) ?? []).sort();
  pt.forEach(([chave, textos], i) => textos.forEach((texto, n) => {
    const ingles = en[i][1][n];
    for (const t of [texto, ingles]) {
      assert.ok(t.trim() && !/undefined|\[object/.test(t), `${chave}: ${t}`);
      assert.ok(![0x2013, 0x2014].some((codigo) => t.includes(char(codigo))), `${chave} tem travessão`);
    }
    // Só uma palavra sozinha pode ser a mesma nas duas línguas.
    if (texto.includes(' ')) assert.notEqual(ingles, texto, chave);
    assert.deepEqual(citados(ingles), citados(texto), chave);
  }));

  casa.guardarCatalogo();
  definirFusoDoDono('America/Sao_Paulo');
  try {
    // Com a documentação, para a obrigatória não ganhar o aviso de que falta o link.
    const documentacao = 'Documentação: https://docs.example.com/fila', conteudo = `A fila guarda o pedido.\nO envio vem depois.\n${documentacao}`;
    const dados = dadosDe(casa, { importancia: 'mandatory', conteudo }, { largura: 200, posicao: { atual: 2, total: 3 }, pergunta: 'terminal',
      guardados: { catalogo: '2026-12-27T15:30:00.000Z', perfil: '2025-12-31T12:00:00.000Z' } });
    const { registro } = dados, na = (locale: Locale, mais: Partial<DadosDaPrevia> = {}): string[] =>
      comLocale(locale, () => textoDaPrevia({ ...dados, ...mais })).split('\n');
    assert.deepEqual(na('pt-BR'), [
      'Memória 2 de 3',
      'Vai para a revisão do time time-exemplo, no tenant empresa-exemplo',
      'Quem lê na organização empresa-exemplo:',
      '  antes da aprovação: autor, Arquiteto, Liderança e quem opera a instância',
      '  depois dela, leem o conteúdo os membros ativos de time-exemplo, Nome de time-exemplo',
      '  depois dela, todos veem título, contexto, tags, importância e time',
      '',
      'Será assinado, no contrato orkmind.team-memory-record/v1:',
      `  id: ${registro.id}`,
      '  tenant: empresa-exemplo, time time-exemplo, Nome de time-exemplo',
      '  autor: github:github.com/42, perfil builder',
      `  máquina: ${registro.author.machine_id}`,
      '  importância: obrigatória (mandatory)',
      '  contexto: system:sistema-exemplo, Nome de sistema-exemplo',
      '  tag: architecture=platform:plataforma-exemplo, Nome de plataforma-exemplo',
      '  título: Usar a fila em disco',
      '  conteúdo:',
      `${MARGEM}A fila guarda o pedido.`,
      `${MARGEM}O envio vem depois.`,
      `${MARGEM}${documentacao}`,
      '',
      'O catálogo é o guardado nesta máquina, lido em 27/12 12:30 (horário de Brasília).',
      'O perfil é o guardado nesta máquina, conferido em 31/12/2025 09:00 (horário de Brasília).',
      '',
      'Digite `enviar` para mandar esta memória para a aprovação de Arquiteto ou Liderança, ou `tirar` para deixá-la fora. Qualquer outra resposta interrompe o lote, e nenhuma memória é enviada.',
    ]);
    const ingles = na('en');
    assert.deepEqual(ingles, [
      'Memory 2 of 3',
      'Goes to the review of team time-exemplo, in tenant empresa-exemplo',
      'Who can read it in organization empresa-exemplo:',
      '  before approval: author, Architect, Leadership and the instance operator',
      '  after it, the content is read by active members of time-exemplo, Nome de time-exemplo',
      '  after it, everyone sees title, context, tags, importance and team',
      '',
      'Will be signed, under contract orkmind.team-memory-record/v1:',
      `  id: ${registro.id}`,
      '  tenant: empresa-exemplo, team time-exemplo, Nome de time-exemplo',
      '  author: github:github.com/42, profile builder',
      `  machine: ${registro.author.machine_id}`,
      '  importance: mandatory',
      '  context: system:sistema-exemplo, Nome de sistema-exemplo',
      '  tag: architecture=platform:plataforma-exemplo, Nome de plataforma-exemplo',
      '  title: Usar a fila em disco',
      '  content:',
      `${MARGEM}A fila guarda o pedido.`,
      `${MARGEM}O envio vem depois.`,
      `${MARGEM}${documentacao}`,
      '',
      'The catalog is the one saved on this machine, read on 2026-12-27 12:30 (Brasília time).',
      'The profile is the one saved on this machine, checked on 2025-12-31 09:00 (Brasília time).',
      '',
      'Type `enviar` to send this memory for approval by an Architect or Leadership, or `tirar` to leave it out. Any other answer stops the batch, and no memory is sent.',
    ]);
    // O diálogo só troca a pergunta. Sem pergunta, a prévia acaba antes dela.
    for (const locale of ['pt-BR', 'en'] as const) {
      const terminal = na(locale), dialogo = na(locale, { pergunta: 'dialogo' });
      assert.deepEqual(dialogo.slice(0, -1), terminal.slice(0, -1));
      assert.match(dialogo.at(-1)!, /`enviar`.*`tirar`/);
      assert.notEqual(dialogo.at(-1), terminal.at(-1));
      assert.deepEqual(na(locale, { pergunta: undefined }), terminal.slice(0, -2));
    }
  } finally { definirFusoDoDono(undefined); }
}));
