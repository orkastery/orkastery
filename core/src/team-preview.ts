/**
 * RM-121 F4: o texto que o builder lê antes de confirmar uma memória, o mesmo no terminal e no diálogo do host. Quem
 * revisa (F5) lê o registro escrito por `linhasDoRegistro`, do mesmo jeito.
 *
 * Ele mostra o registro inteiro, sem corte. Título, conteúdo e nomes do catálogo vêm de fora: caractere invisível vira
 * código, e toda linha do conteúdo ou que continua a anterior começa por uma marca, para não se passar por outra linha
 * da prévia. As marcas não são Markdown, porque um leitor de Markdown esconderia parte do texto no diálogo.
 *
 * Este módulo só escreve o texto. Ele não lê arquivo, não pergunta e não envia. O texto sai na língua ativa.
 */
import { ListaLocal, varrerTexto } from './dado-privado';
import { formatarDataHoraRotulada } from './horario';
import { textosDaMarcacao } from './locale-marcacao-ao-time';
import type { DestinoDoTime } from './team-destination';
import { enderecosDaDocumentacao } from './team-list-contract';
import type { ItemDoCatalogo, ReferenciaDoCatalogo, RegistroDeMemoria } from './team-memory-contract';
import type { DestinoDoPr } from './team-queue';
import { operacaoDoRegistro } from './team-review-contract';

/** As respostas são as mesmas nas duas línguas. */
export const RESPOSTA_ENVIAR = 'enviar';
export const RESPOSTA_TIRAR = 'tirar';

const FORJAS: Readonly<Record<DestinoDoPr['forja'], string>> = { github: 'GitHub', gitlab: 'GitLab' };

const LARGURA_PADRAO = 80;
const LARGURA_MINIMA = 40;
const MARGEM = '  \u2502 ';
const CONTINUACAO = '  \u2506 ';

export interface DadosDaPrevia {
  /** O registro que será assinado, já aceito pela F1. */
  registro: RegistroDeMemoria;
  destinos: readonly Pick<DestinoDoTime, 'tenantId' | 'timeId'>[];
  /** Dá o nome de cada item citado. */
  catalogo: readonly ItemDoCatalogo[];
  /** Os termos que geram aviso, além dos padrões gerais. */
  lista: ListaLocal;
  /** Onde o PR da memória obrigatória será aberto, e com qual conta. Sem ele, a prévia não fala em PR. */
  pr?: DestinoDoPr | null;
  posicao?: { atual: number; total: number };
  /** Quando o catálogo e o perfil foram recebidos. Só para os que não acabaram de vir da instância. */
  guardados?: { catalogo?: string; perfil?: string };
  /** Sem ela, a prévia não pergunta nada. */
  pergunta?: 'terminal' | 'dialogo';
  /** Colunas da tela. Vale 80 quando não é conhecida. */
  largura?: number;
  /** A hora de agora, que decide se a data leva o ano. */
  agora?: Date;
}

/* ----------------------------------------------------------------- texto */

/**
 * Tudo o que não se vê, inclusive o que `INVISIVEL` deixa passar: U+200D, os seletores de variação, os sinais árabes e
 * os espaços diferentes do comum.
 */
const SEM_FORMA = /(?! )[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** O começo de um código que alguém digitou. Trocado, ele não se confunde com um caractere invisível. */
const CODIGO_DIGITADO = /<(?=[Uu]\+[0-9A-Fa-f]{4,6}>)/g;
const codigo = (c: string): string => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`;
/** O texto com um código no lugar de cada caractere que não se vê. */
export const visivel = (texto: string): string => texto.replace(CODIGO_DIGITADO, codigo).replace(SEM_FORMA, codigo);
const quantosSemForma = (texto: string): number => texto.match(SEM_FORMA)?.length ?? 0;

/** Conta a mais quando há dúvida: a partir de U+1100, muitos caracteres ocupam duas colunas. */
const larguraDe = (texto: string): number => [...texto].reduce((n, c) => n + (c.codePointAt(0)! >= 0x1100 ? 2 : 1), 0);

/** O texto em linhas de até `limite` colunas, sem perder nada. Quebra depois de um espaço, quando dá, e nunca num código. */
function quebrar(prefixo: string, texto: string, limite: number): string[] {
  const linhas: string[] = [];
  let atual = prefixo, largura = larguraDe(prefixo), espaco = 0;
  for (const parte of texto.match(/<U\+[0-9A-F]{4,6}>|./gsu) ?? []) {
    const daParte = larguraDe(parte);
    if (largura + daParte > limite) {
      const palavra = espaco > 0 ? CONTINUACAO + atual.slice(espaco) : '';
      const cabe = palavra !== '' && larguraDe(palavra) + daParte <= limite;
      linhas.push(cabe ? atual.slice(0, espaco) : atual);
      atual = cabe ? palavra : CONTINUACAO;
      largura = larguraDe(atual);
      espaco = 0;
    }
    atual += parte;
    largura += daParte;
    if (parte === ' ') espaco = atual.length;
  }
  return [...linhas, atual];
}

/** Quantas colunas uma linha pode ter. Uma fica livre: há terminal que pula uma linha quando o texto chega à última. */
export const limiteDaTela = (largura?: number): number => Math.max(LARGURA_MINIMA, largura || LARGURA_PADRAO) - 1;

export interface Folha {
  linhas: string[];
  escrever(texto: string, prefixo?: string): void;
  campo(rotulo: string, valor: string): void;
}
/** As linhas de um texto para a pessoa. O que não se vê sai como código, e nenhuma linha passa do limite. */
export function folha(limite: number): Folha {
  const linhas: string[] = [];
  const escrever = (texto: string, prefixo = ''): void => { linhas.push(...quebrar(prefixo, visivel(texto), limite)); };
  return { linhas, escrever, campo: (rotulo, valor) => escrever(valor, `  ${rotulo}: `) };
}

/* -------------------------------------------------------------- registro */

const nomeNoCatalogo = (catalogo: readonly ItemDoCatalogo[], { kind, id }: ReferenciaDoCatalogo): string | undefined =>
  catalogo.find((item) => item.kind === kind && item.id === id)?.title;
const comNome = (texto: string, nome: string | undefined): string => (nome === undefined ? texto : `${texto}, ${nome}`);

/**
 * O registro inteiro, sem corte, e quantos caracteres dele não se veem. `catalogo` dá o nome de cada item citado, e o que
 * falta nele sai só com o id.
 */
export function linhasDoRegistro(registro: RegistroDeMemoria, catalogo: readonly ItemDoCatalogo[], limite: number): { linhas: string[]; invisiveis: number } {
  const t = textosDaMarcacao().previa, { campos } = t, { linhas, escrever, campo } = folha(limite);
  const nomes = new Set<string>();
  const doItem = (item: ReferenciaDoCatalogo, texto = `${item.kind}:${item.id}`): string => {
    const nome = nomeNoCatalogo(catalogo, item);
    if (nome !== undefined) nomes.add(nome);
    return comNome(texto, nome);
  };
  const comValor = (nome: string, valor: string): string => (nome === valor ? valor : `${nome} (${valor})`);

  campo(campos.id, registro.id);
  campo(campos.tenant, `${registro.tenant_id}, ${campos.time} ${doItem({ kind: 'team', id: registro.team_id }, registro.team_id)}`);
  campo(campos.autor, `${registro.author.person_id}, ${campos.perfil} ${comValor(t.perfis[registro.author.profile], registro.author.profile)}`);
  campo(campos.maquina, registro.author.machine_id);
  campo(campos.importancia, comValor(t.importancias[registro.importance], registro.importance));
  campo(campos.contexto, doItem(registro.context));
  for (const { layer, context } of registro.layer_tags) campo(campos.tag, doItem(context, `${layer}=${context.kind}:${context.id}`));
  campo(campos.titulo, registro.title);
  escrever(`${campos.conteudo}:`, '  ');
  for (const linha of registro.content.split('\n')) escrever(linha, MARGEM);
  // Cada texto conta uma vez, mesmo o nome que aparece em mais de uma linha. No conteúdo, a quebra de linha é quebra.
  const invisiveis = [registro.title, ...registro.content.split('\n'), ...nomes].reduce((n, texto) => n + quantosSemForma(texto), 0);
  return { linhas, invisiveis };
}

/* ---------------------------------------------------------------- prévia */

/** Onde há dado que parece privado. As exceções do repositório não valem: elas não autorizam mandar o dado para fora. */
function dadosPrivados(registro: RegistroDeMemoria, lista: ListaLocal) {
  const contexto = { raiz: '', excecoes: { presente: false, emailsPermitidos: [], excecoes: [] }, lista };
  return ([['titulo', registro.title], ['conteudo', registro.content]] as const).flatMap(([campo, texto]) =>
    varrerTexto(contexto, campo, texto).achados.flatMap(({ linha, padrao }) => (linha === null ? [] : [{ campo, linha, padrao }])));
}

/** A prévia inteira, sem quebra de linha no fim. */
export function textoDaPrevia(dados: DadosDaPrevia): string {
  const { registro, destinos, catalogo, lista, pr, posicao, guardados = {}, pergunta, agora } = dados;
  const t = textosDaMarcacao().previa, { campos } = t;
  const limite = limiteDaTela(dados.largura), { linhas, escrever, campo } = folha(limite);
  const doTime = (id: string): string => comNome(id, nomeNoCatalogo(catalogo, { kind: 'team', id }));

  // A mesma regra que escolhe a operação do envio. Gravada direto, a memória não espera aprovação.
  const direta = operacaoDoRegistro(registro) === 'memory.write';
  if (posicao) escrever(t.posicao(posicao.atual, posicao.total));
  for (const { tenantId, timeId } of destinos) escrever((direta ? t.gravadaDireto : t.paraRevisao)(timeId, tenantId));
  escrever(t.quemLe(registro.tenant_id));
  if (direta) {
    for (const quem of [t.conteudoDaDireta(doTime(registro.team_id)), t.indiceDaDireta]) escrever(quem, '  ');
  } else {
    for (const quem of [t.antesDaRevisao, t.conteudoDepois(doTime(registro.team_id)), t.indiceDepois]) escrever(quem, '  ');
  }
  if (pr) {
    // Sem linha vazia antes: a ferramenta MCP tira os avisos do terceiro bloco da prévia.
    escrever(t.pr.quando);
    campo(t.pr.repositorio, `${FORJAS[pr.forja]}, ${pr.host}/${pr.repositorio}`);
    // No mesmo formato do autor, para os dois serem comparados.
    campo(t.pr.conta, `${pr.forja}:${pr.host}/${pr.contaId}`);
    campo(t.pr.campos, t.pr.osCampos);
    escrever(t.pr.seRecusada, '  ');
  }

  linhas.push('');
  escrever(t.seraAssinado(registro.schema));
  const doRegistro = linhasDoRegistro(registro, catalogo, limite), { invisiveis } = doRegistro;
  linhas.push(...doRegistro.linhas);

  const avisos = dadosPrivados(registro, lista).map((d) => t.dadoPrivado(campos[d.campo], d.linha, t.tiposDeDado[d.padrao]));
  if (lista.recusada) avisos.push(t.listaRecusada);
  if (invisiveis > 0) avisos.push(t.invisiveis(invisiveis));
  // O GOAL dos projetos do time recebe a obrigatória com o link. A falta dele só avisa.
  if (registro.importance === 'mandatory' && enderecosDaDocumentacao(registro.content).length === 0) avisos.push(t.semDocumentacao);
  if (guardados.catalogo) avisos.push(t.catalogoGuardado(formatarDataHoraRotulada(guardados.catalogo, { agora })));
  if (guardados.perfil) avisos.push(t.perfilGuardado(formatarDataHoraRotulada(guardados.perfil, { agora })));
  if (avisos.length > 0) linhas.push('');
  for (const aviso of avisos) escrever(aviso);

  if (pergunta) {
    linhas.push('');
    escrever(t.perguntas[direta ? 'direta' : 'revisao'][pergunta](RESPOSTA_ENVIAR, RESPOSTA_TIRAR));
  }
  return linhas.join('\n');
}
