/**
 * RM-121 F4: o rascunho da memória do time, do que o builder escolhe até o arquivo na pasta do usuário. Nenhum caso fala
 * com `orkmind` real, nem usa a casa do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { perfilGuardado } from '../src/team-delivery';
import {
  CamposDaMarcacao, RecusaDaMarcacao, SegredoNoTexto, apagarRascunho, criarRascunho, lerRascunho, listarRascunhos, montarRegistro,
  mudarRascunho,
} from '../src/team-draft';
import { IDADE_DO_TEMPORARIO_MS, listarFila } from '../src/team-queue';
import { enviarAoOrkmind } from '../src/team-transport';
import { adquirirTravaPortatil } from '../src/trava-portatil';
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
