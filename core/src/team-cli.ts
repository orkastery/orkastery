/**
 * RM-121 F3, F4 e F5: os comandos `ork memory time`, que configuram o envio ao time, cuidam da fila, marcam memórias e as
 * revisam.
 *
 * Este módulo confere os argumentos, chama quem faz e escreve a resposta. Código 0 é feito, 1 é recusa com motivo
 * tipado e 2 é uso errado. Com `--json`, a resposta tem só dados e não muda com a língua. Nenhuma saída leva a conexão.
 *
 * Só `confirmar` põe memória nova na fila, depois da resposta de uma pessoa no terminal.
 *
 * O título sai em `marcar --json`, `rascunhos`, `candidatas`, `previa` e na lista de itens de um handoff. O conteúdo sai
 * só em `previa`. `confirmar` mostra os dois no terminal, antes da pergunta, e a resposta dele não leva nenhum. As ações da
 * F3, `catalogo` e `apagar` não mostram título nem conteúdo de memória.
 *
 * Em `revisar` e `pedidos`, a saída padrão leva o título e o motivo da recusa. O conteúdo de um pedido lido só vai para a
 * saída de erro, junto da pergunta. Com `--json`, o pedido já decidido traz só o estado e a decisão.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonical } from './company-brain-contract';
import { ListaLocal, lerListaLocal } from './dado-privado';
import { PREFIXO_DO_ARQUIVO_DA_DSN, resolverDsn } from './dsn-da-memoria';
import { raizDoEstado } from './estado-thread';
import { formatarDataHoraRotulada } from './horario';
import { Locale, comLocale } from './locale';
import { TextoDoMotivo, TextosDoEnvio, textosDoEnvio } from './locale-envio-ao-time';
import { EstadoDaMemoria, TextosDaMarcacao, textosDaMarcacao } from './locale-marcacao-ao-time';
import { textoDaFalhaEmpresa } from './locale-network-empresa';
import { textosDaRevisao } from './locale-revisao-ao-time';
import { acharRaiz, carregarManifesto, diretorioDoProjeto } from './manifest';
import { sessaoDespachada } from './runtime-ambiente';
import { emUmaLinha, jsonSemInvisivel } from './saida-segura';
import {
  Candidata, apagarMemoria, dispensarCandidata, exigirProjeto, fonteDaCandidata, fonteDoHandoff, lerCandidatas,
} from './team-candidates';
import { catalogoGuardado, lerCatalogoDoTime } from './team-catalog';
import { MemoriaRespondida, confirmarNoTerminal, perfilConferidoEm } from './team-confirmation';
import {
  OpcoesDaEntrega, OpcoesDoInicio, Rodada, Tentativa, conferirIdentidade, descartarItem, entregarFila, recebimentoDoItem, refazerItem,
  reenviarItem, reenviarTodos,
} from './team-delivery';
import { DestinoDoTime, escolherDestino, gravarDestino, lerDestinos, personIdDaInscricao } from './team-destination';
import {
  CamposDaMarcacao, FonteDoRascunho, ItemDosRascunhos, Rascunho, RecusaDaMarcacao, criarRascunho, lerRascunho, listarRascunhos,
  montarRegistro, mudarRascunho,
} from './team-draft';
import { efeitoDaRecusa } from './team-identity-contract';
import { declararMaquina } from './team-identity-machine';
import { CONFIRMACAO_DA_PUBLICACAO, TerminalDoBuilder, publicarDeclaracao, terminalDoProcesso } from './team-identity-publication';
import { cadastrarMaquina } from './team-identity-registration';
import { destinoDoPr } from './team-mandatory-pr';
import { CAMADAS, IMPORTANCIAS, PERFIS_DO_TIME, PerfilDoTime, TIPOS_DO_CATALOGO } from './team-memory-contract';
import { textoDaPrevia } from './team-preview';
import { ItemDaFila, lerItem, listarFila } from './team-queue';
import {
  lerMeusPedidos, listarNoTerminal, revisarNoTerminal, textoDoPedido, textoDoPerfilTrocado, textoDoRevisado, textoDosMeusPedidos,
  textoDosQueAguardam, trocarPerfilNoTerminal,
} from './team-review';
import type { DecisaoDoPedido, ListaDaRevisao } from './team-review-contract';
import { listarIds } from './thread';
import { FASES, Fase } from './types';
import { noPath } from './util';

export const CONTRATO_CLI_DO_TIME = 'ork.time-cli/v1' as const;
/** O que o builder digita para trocar a chave, igual nas duas línguas. */
export const CONFIRMACAO_DA_TROCA = 'trocar';

type Opcoes = Record<string, string | boolean>;
/** As opções de cada ação: `valores` pedem texto, `marcas` não aceitam nenhum. `--json` vale em todas. `posicionais` é o máximo. */
interface Forma { valores: readonly string[]; marcas: readonly string[]; posicionais: number }
const FORMAS = {
  configurar: { valores: ['inscricao', 'tenant', 'time', 'segredo', 'orkmind'], marcas: [], posicionais: 0 },
  declarar: { valores: ['tenant', 'issue'], marcas: ['nova-chave'], posicionais: 0 },
  cadastro: { valores: ['comentario', 'inscricao'], marcas: [], posicionais: 0 },
  conferir: { valores: ['tenant', 'time'], marcas: [], posicionais: 0 },
  fila: { valores: [], marcas: [], posicionais: 0 },
  reenviar: { valores: [], marcas: ['todos'], posicionais: 1 },
  refazer: { valores: [], marcas: [], posicionais: 1 },
  descartar: { valores: [], marcas: ['confirmar'], posicionais: 1 },
  entregar: { valores: [], marcas: ['silencioso'], posicionais: 0 },
  catalogo: { valores: ['tenant', 'time'], marcas: ['guardado'], posicionais: 0 },
  marcar: { valores: ['titulo', 'conteudo', 'arquivo', 'importancia', 'contexto', 'tags', 'tenant', 'time', 'candidata', 'handoff', 'item', 'rascunho'],
    marcas: [], posicionais: 0 },
  candidatas: { valores: ['fase', 'dispensar'], marcas: [], posicionais: 1 },
  rascunhos: { valores: [], marcas: [], posicionais: 0 },
  previa: { valores: [], marcas: [], posicionais: 1 },
  confirmar: { valores: [], marcas: ['todos'], posicionais: Number.POSITIVE_INFINITY },
  apagar: { valores: [], marcas: ['confirmar'], posicionais: 1 },
  revisar: { valores: ['tenant', 'time'], marcas: [], posicionais: 1 },
  pedidos: { valores: ['tenant', 'time'], marcas: [], posicionais: 0 },
  perfil: { valores: ['pessoa', 'perfil', 'tenant', 'time'], marcas: [], posicionais: 0 },
} as const satisfies Record<string, Forma>;
export type AcaoDoTime = keyof typeof FORMAS;
export const ACOES_DO_TIME = Object.keys(FORMAS) as AcaoDoTime[];

export interface SaidaCliDoTime { codigo: number; stdout: string; stderr: string }

/** O que os testes trocam: relógio, trava, processo do `orkmind`, CLI da forja, terminal e pasta do projeto. */
export interface DependenciasCliDoTime extends Omit<OpcoesDaEntrega, 'env'>, Omit<OpcoesDoInicio, 'env' | 'relogio'> {
  terminal?: TerminalDoBuilder;
  /** De onde o projeto é procurado. Sem ela, o projeto-alvo do comando. */
  pastaDoProjeto?: string;
}

/**
 * Uma recusa. `dados` vai no JSON; `detalhes` e `avisos`, no texto. `causa` vai nos dois. `comEnvio` diz que o motivo é de
 * um item da fila.
 */
class Recusa extends Error {
  constructor(readonly motivo: string,
    readonly mais: { dados?: object; causa?: string; detalhes?: string[]; avisos?: string[]; saida?: string[]; comEnvio?: boolean } = {}) {
    super(motivo);
  }
}
const usoErrado = (mais: Recusa['mais'] = {}): never => { throw new Recusa('memory.usage.invalid', mais); };

/** `saida` é o texto da saída padrão; `avisos` vai para a de erro, que não se mistura a um documento. Sem `codigo`, é 0. */
interface Feito { dados: object; saida: string[]; avisos?: string[]; codigo?: 1 }

interface Pedido {
  posicionais: readonly string[];
  valor(nome: string): string | undefined;
  exigir(nome: string): string;
  marca(nome: string): boolean;
  id(): string;
  env: NodeJS.ProcessEnv;
  locale: Locale;
  t: TextosDoEnvio;
  m: TextosDaMarcacao;
  dependencias: DependenciasCliDoTime;
  daEntrega: OpcoesDaEntrega & OpcoesDoInicio;
  agora: Date;
}

/** O leitor de argumentos junta `--marca texto`, então uma marca com valor é uso errado, e não uma confirmação. */
function conferirArgumentos(forma: Forma, posicionais: readonly string[], opcoes: Opcoes): void {
  const marcas = [...forma.marcas, 'json'];
  const certa = ([nome, v]: [string, string | boolean]) => typeof v === 'string'
    ? forma.valores.includes(nome) && v.trim() !== '' : v && marcas.includes(nome);
  if (posicionais.length > forma.posicionais || !Object.entries(opcoes).every(certa)) usoErrado();
}

const nomeDoDestino = (t: TextosDoEnvio, d: { timeId: string; tenantId: string }): string => t.doctor.destino(d.timeId, d.tenantId);
/** O destino de `--tenant` e `--time`, que só podem faltar quando sobra um. */
const destinoPedido = ({ valor, env }: Pedido): DestinoDoTime => escolherDestino({ tenantId: valor('tenant'), timeId: valor('time') }, env);

function configurar({ valor, exigir, env, t }: Pedido): Feito {
  const inscricaoId = exigir('inscricao'), tenantId = exigir('tenant'), timeId = exigir('time'), segredo = exigir('segredo');
  personIdDaInscricao(inscricaoId, env);
  // Só abre o arquivo: a conexão não é usada nem guardada.
  const { falha } = resolverDsn({ database_url_file: PREFIXO_DO_ARQUIVO_DA_DSN + segredo }, { env });
  if (falha) throw new Recusa('memory.configuration.missing', { causa: falha });
  const orkmind = valor('orkmind') ?? noPath('orkmind', env);
  if (!orkmind) throw new Recusa('memory.transport.unavailable');
  const destino: DestinoDoTime = { inscricaoId, tenantId, timeId, orkmind, segredo };
  gravarDestino(destino, env);
  return { dados: { destino }, saida: [t.cli.destinoGravado(timeId, tenantId), t.cli.depoisDeConfigurar] };
}

/** A declaração é do tenant e da pessoa, então dois times do mesmo tenant e da mesma inscrição dão o mesmo destino. */
function destinoDaDeclaracao(tenantId: string | undefined, env: NodeJS.ProcessEnv): DestinoDoTime {
  const destinos = lerDestinos(env).filter((d) => tenantId === undefined || d.tenantId === tenantId);
  const [primeiro] = destinos;
  return primeiro && destinos.every((d) => d.tenantId === primeiro.tenantId && d.inscricaoId === primeiro.inscricaoId)
    ? primeiro : escolherDestino({ tenantId }, env);
}

function confirmarTroca(terminal: TerminalDoBuilder, { env, t }: Pedido): void {
  if (sessaoDespachada(env)) throw new Recusa('memory.publication.dispatched-session');
  if (!terminal.interativo) throw new Recusa('memory.publication.terminal-required');
  if (terminal.perguntar(t.cli.perguntaDaTroca(CONFIRMACAO_DA_TROCA))?.trim() !== CONFIRMACAO_DA_TROCA) {
    throw new Recusa('memory.publication.unconfirmed');
  }
}

function declarar(pedido: Pedido): Feito {
  const { valor, marca, env, t, dependencias, agora: hora } = pedido;
  const issue = valor('issue'), novaChave = marca('nova-chave');
  if (issue !== undefined && !(/^[1-9][0-9]*$/.test(issue) && Number.isSafeInteger(Number(issue)))) usoErrado();
  const destino = destinoDaDeclaracao(valor('tenant'), env);
  personIdDaInscricao(destino.inscricaoId, env);
  const terminal = dependencias.terminal ?? terminalDoProcesso();
  if (novaChave) confirmarTroca(terminal, pedido);
  if (issue === undefined) {
    const declaracao = declararMaquina(destino, { hora, novaChave }, env);
    return { dados: { declaracao, url: null }, saida: [canonical(declaracao)], avisos: [t.cli.colarDeclaracao] };
  }
  const { url, declaracao } = publicarDeclaracao({
    destino, issue: Number(issue), hora, novaChave,
    textoDaPergunta: (previa) => t.cli.perguntaDaPublicacao(
      { ...previa, conta: { ...previa.conta, login: emUmaLinha(previa.conta.login) } }, CONFIRMACAO_DA_PUBLICACAO),
  }, env, { ...dependencias.forja, terminal });
  return { dados: { declaracao, url }, saida: [url], avisos: [t.cli.declaracaoPublicada] };
}

function cadastro({ exigir, valor, env, dependencias }: Pedido): Feito {
  const feito = cadastrarMaquina({ comentario: exigir('comentario'), inscricaoId: valor('inscricao') }, env, dependencias.forja);
  return { dados: { cadastro: feito }, saida: [canonical(feito)] };
}

function conferir(pedido: Pedido): Feito {
  const { t, daEntrega } = pedido, r = conferirIdentidade(destinoPedido(pedido), daEntrega);
  return { dados: { identidade: r }, saida: [
    t.cli.identidade(r.timeId, r.tenantId), t.cli.pessoa(r.personId), t.cli.maquina(r.machineId), t.cli.perfil(r.perfil),
  ] };
}

/** O que se mostra de um item. Título e conteúdo ficam de fora. */
const resumoDoItem = ({ requestId, pedido, estado }: ItemDaFila, { incerta, faltaPr }: ReturnType<typeof recebimentoDoItem>) => ({
  requestId, legivel: pedido !== null, tenantId: pedido?.tenant_id ?? null, timeId: pedido?.team_id ?? null,
  criadoEm: pedido?.created_at ?? null, tentativas: estado?.tentativas ?? 0,
  motivo: pedido ? estado?.ultimoMotivo ?? null : 'memory.queue.item-unreadable',
  ultimaTentativaEm: estado?.ultimaTentativaEm ?? null, proximaTentativaEm: estado?.proximaTentativaEm ?? null,
  esperaBuilder: estado?.esperaBuilder ?? false, incerta, faltaPr: faltaPr ?? false,
});

function fila({ env, locale, t, agora }: Pedido): Feito {
  const itens = listarFila(env).map((item) => resumoDoItem(item, recebimentoDoItem(item, env)));
  const data = (em: string | null) => em && formatarDataHoraRotulada(em, { locale, agora });
  const linhas = itens.map(({ tenantId, timeId, criadoEm, proximaTentativaEm, motivo, ...item }) => t.cli.item({
    ...item, destino: tenantId !== null && timeId !== null ? nomeDoDestino(t, { tenantId, timeId }) : null,
    criado: data(criadoEm), proxima: data(proximaTentativaEm), motivo: motivo && emUmaLinha(motivo),
  }));
  return { dados: { itens }, saida: itens.length ? [t.cli.itens(itens.length), ...linhas] : [t.cli.filaVazia] };
}

function linhaDaTentativa({ cli }: TextosDoEnvio, { requestId, motivo, resultado, faltaPr }: Tentativa): string {
  if (motivo === null) return resultado === null ? cli.prAberto(requestId) : cli.enviado(requestId, emUmaLinha(resultado));
  return faltaPr ? cli.recebidaSemPr(requestId, motivo) : cli.naoEnviado(requestId, motivo);
}
const ultimaFalha = (r: Rodada): string | null => r.tentativas.filter(({ motivo }) => motivo !== null).at(-1)?.motivo ?? null;

function textoDaRodada(t: TextosDoEnvio, r: Rodada): string[] {
  if (r.ocupada) return [t.cli.entregaOcupada];
  const enviados = r.tentativas.filter(({ motivo }) => motivo === null).length, semPr = r.tentativas.filter(({ faltaPr }) => faltaPr).length;
  return [...r.tentativas.map((tentativa) => linhaDaTentativa(t, tentativa)),
    t.cli.rodada(enviados, r.tentativas.length - enviados - semPr, r.semEnvio, semPr)];
}

function reenviar({ posicionais, marca, id, t, daEntrega }: Pedido): Feito {
  if (marca('todos') === (posicionais.length > 0)) usoErrado();
  if (marca('todos')) {
    const rodada = reenviarTodos(daEntrega), motivo = ultimaFalha(rodada), saida = textoDaRodada(t, rodada);
    if (motivo) throw new Recusa(motivo, { dados: rodada, saida, comEnvio: true });
    return { dados: rodada, saida };
  }
  const envio = reenviarItem(id(), daEntrega);
  if (envio.motivo) throw new Recusa(envio.motivo, { dados: { envio }, saida: envio.faltaPr && [linhaDaTentativa(t, envio)], comEnvio: true });
  return { dados: { envio }, saida: [linhaDaTentativa(t, envio)] };
}

function refazer({ id, t, daEntrega }: Pedido): Feito {
  const antigo = id(), novo = refazerItem(antigo, daEntrega);
  return { dados: { substitui: antigo, ...novo },
    saida: [t.cli.refeito(antigo, novo.requestId), novo.entregaIniciada ? t.cli.entregaIniciada : t.cli.entregaNaoIniciada] };
}

function descartar({ id, marca, env, t, daEntrega }: Pedido): Feito {
  const requestId = id();
  const avisos = ({ incerta, faltaPr }: ReturnType<typeof recebimentoDoItem>): string[] =>
    faltaPr ? [t.cli.descarteSemPr] : incerta ? [t.cli.descarteIncerto] : [];
  if (!marca('confirmar')) {
    const item = lerItem(requestId, env);
    if (!item) throw new Recusa('memory.queue.item-missing');
    const recebimento = recebimentoDoItem(item, env);
    return usoErrado({ dados: { requestId, ...recebimento }, avisos: [t.cli.descarteSemConfirmar, ...avisos(recebimento)] });
  }
  const feito = descartarItem(requestId, daEntrega);
  return { dados: feito, saida: [t.cli.descartado(requestId)], avisos: avisos(feito).map((aviso) => `${t.aviso}: ${aviso}`) };
}

/** A rodada é o próprio trabalho: uma falha nela fica no item, e o comando termina com 0. */
function entregar({ t, daEntrega }: Pedido): Feito {
  const rodada = entregarFila(daEntrega);
  return { dados: rodada, saida: textoDaRodada(t, rodada) };
}

/* --------------------------------------------------------------- marcação */

/** Uma data para a pessoa, na língua e no fuso dela. */
const dataPara = ({ locale, agora }: Pedido, em: string): string => formatarDataHoraRotulada(em, { locale, agora });

function catalogo(pedido: Pedido): Feito {
  const { marca, env, t, m, daEntrega } = pedido, destino = destinoPedido(pedido);
  const lido = marca('guardado') ? catalogoGuardado(destino, env) : lerCatalogoDoTime(destino, daEntrega);
  if (!lido) throw new Recusa('memory.catalog.missing');
  const { tenantId, timeId, lidoEm } = lido, itens = lido.itens.map(({ kind, id, title }) => ({ kind, id, title }));
  return { dados: { catalogo: { tenantId, timeId, lidoEm, itens } }, saida: [
    m.cli.catalogo(itens.length, nomeDoDestino(t, destino), dataPara(pedido, lidoEm)),
    // Tipo e id saem juntos, como `--contexto` e `--tags` os pedem.
    ...itens.map(({ kind, id, title }) => `  ${kind}:${id}  ${emUmaLinha(title)}`),
  ] };
}

/** Os nomes que o builder digita, além dos valores do contrato. */
const NOMES: Readonly<Record<string, string>> = {
  baixa: 'low', media: 'medium', importante: 'important', obrigatoria: 'mandatory',
  arquitetura: 'architecture', engenharia: 'engineering', fabrica: 'factory',
  sistema: 'system', plataforma: 'platform', componente: 'component', ambiente: 'environment', time: 'team',
  leitor: 'reader', mantenedor: 'maintainer', arquiteto: 'architect', lideranca: 'leadership',
};
/** O valor do contrato para o que foi digitado, com ou sem acento, ou `undefined` quando não é nenhum dos aceitos. */
function valorDoContrato(texto: string, aceitos: readonly string[]): string | undefined {
  const digitado = texto.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const valor = Object.hasOwn(NOMES, digitado) ? NOMES[digitado] : digitado;
  return aceitos.includes(valor) ? valor : undefined;
}

/** `TIPO:ID`. O id pode ter dois-pontos, então só o primeiro separa. */
function lerReferencia(texto: string, opcao: string): { kind: string; id: string } {
  const [, tipo, id] = /^([^:]*):(.+)$/s.exec(texto.trim()) ?? [], kind = valorDoContrato(tipo ?? '', TIPOS_DO_CATALOGO);
  return kind && id ? { kind, id } : usoErrado({ causa: opcao });
}

/** `CAMADA=TIPO:ID,...`. A camada sem contexto segue para a F1, que tem um motivo para ela. */
const lerTags = (texto: string): object[] => texto.split(',').map((parte) => {
  const [camada, ...resto] = parte.split('='), layer = valorDoContrato(camada, CAMADAS) ?? usoErrado({ causa: '--tags' });
  const contexto = resto.join('=').trim();
  return contexto === '' ? { layer } : { layer, context: lerReferencia(contexto, '--tags') };
});

const LIMITE_DO_ARQUIVO_DE_CONTEUDO = 80_000;
/** O texto do arquivo, quando ele é comum, em UTF-8 e cabe no limite. Outro é uso errado. */
function lerArquivoDeConteudo(caminho: string): string {
  let fd: number | undefined;
  try {
    // Sem `O_NONBLOCK`, abrir um FIFO esperaria outro processo.
    fd = fs.openSync(caminho, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (st.isFile() && st.size <= LIMITE_DO_ARQUIVO_DE_CONTEUDO) return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fd));
  } catch { /* Arquivo que falta, sem permissão ou fora do UTF-8: a mesma resposta. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return usoErrado({ causa: '--arquivo' });
}

/** A raiz do projeto. Fora de um, a recusa é `memory.candidate.project-missing`. */
const raizDoProjeto = ({ dependencias }: Pedido): string =>
  exigirProjeto(carregarManifesto(dependencias.pastaDoProjeto ?? diretorioDoProjeto())?.raiz ?? null);

/** Os termos privados do usuário e, dentro de um projeto, também os dele. */
const listaDaPrevia = ({ dependencias, env }: Pedido): ListaLocal =>
  lerListaLocal(raizDoEstado(acharRaiz(dependencias.pastaDoProjeto ?? diretorioDoProjeto())), null, env);

/** O que se mostra de um rascunho fora da prévia. O conteúdo fica de fora. */
const resumoDoRascunho = ({ id, tenantId, timeId, titulo, importancia, contexto, tags, origem, criadoEm, mudadoEm, envio }: Rascunho) => ({
  id, estado: (envio ? 'incerta' : 'rascunho') as EstadoDaMemoria, tenantId, timeId, titulo, importancia, contexto, tags, origem,
  criadoEm, mudadoEm, requestId: envio?.requestId ?? null,
});

function fonteDoTexto(pedido: Pedido): FonteDoRascunho | undefined {
  const { valor, env } = pedido, candidata = valor('candidata'), handoff = valor('handoff');
  if (candidata !== undefined) return fonteDaCandidata(raizDoProjeto(pedido), candidata, env);
  if (handoff === undefined) return undefined;
  const raiz = raizDoProjeto(pedido);
  if (!listarIds(raiz).includes(handoff)) throw new RecusaDaMarcacao('memory.draft.source-missing', { causa: 'thread' });
  return fonteDoHandoff(raiz, handoff, valor('item'));
}

function marcar(pedido: Pedido): Feito {
  const { valor, t, m, daEntrega } = pedido;
  const juntas = (a: string, b: string): boolean => valor(a) !== undefined && valor(b) !== undefined;
  if (juntas('conteudo', 'arquivo') || juntas('candidata', 'handoff') || (valor('item') !== undefined && valor('handoff') === undefined)) usoErrado();
  const arquivo = valor('arquivo'), importancia = valor('importancia'), contexto = valor('contexto'), tags = valor('tags'), id = valor('rascunho');
  const campos: CamposDaMarcacao = {
    tenantId: valor('tenant'), timeId: valor('time'), titulo: valor('titulo'),
    conteudo: arquivo === undefined ? valor('conteudo') : lerArquivoDeConteudo(path.resolve(arquivo)),
    // O valor que não existe segue como veio, e a F1 o recusa.
    importancia: importancia && (valorDoContrato(importancia, IMPORTANCIAS) ?? importancia),
    contexto: contexto && lerReferencia(contexto, '--contexto'), tags: tags && lerTags(tags),
  };
  const fonte = fonteDoTexto(pedido);
  const rascunho = id === undefined ? criarRascunho(campos, daEntrega, fonte) : mudarRascunho(id, campos, daEntrega, fonte);
  return { dados: { rascunho: resumoDoRascunho(rascunho) },
    saida: [m.cli.marcada(rascunho.id, nomeDoDestino(t, rascunho)), m.cli.depoisDeMarcar(rascunho.id)] };
}

/** O que se mostra de uma candidata. O conteúdo sugerido muda com a língua e fica de fora. */
const resumoDaCandidata = ({ id, tipo, thread, fase, referencia, em, desde, titulo }: Candidata) =>
  ({ id, tipo, thread, fase, referencia, em, desde, titulo });

function candidatas(pedido: Pedido): Feito {
  const { posicionais: [thread], valor, env, m, daEntrega } = pedido;
  const fase = valor('fase')?.toUpperCase() as Fase | undefined, dispensar = valor('dispensar');
  if (fase !== undefined && !FASES.includes(fase)) usoErrado({ causa: '--fase' });
  const raiz = raizDoProjeto(pedido);
  if (thread !== undefined && !listarIds(raiz).includes(thread)) usoErrado({ causa: 'thread' });
  if (dispensar !== undefined) {
    const dispensada = dispensarCandidata(raiz, dispensar, daEntrega);
    return { dados: { dispensada: resumoDaCandidata(dispensada) }, saida: [m.cli.dispensada(dispensada.id)] };
  }
  const lidas = lerCandidatas(raiz, { env, relogio: daEntrega.relogio, thread, fase }).map(resumoDaCandidata);
  const linhas = lidas.map((c) => `  ${c.id}  ${c.fase}  ${c.thread}  ${m.cli.tiposDeCandidata[c.tipo]}: ${emUmaLinha(c.titulo)}`);
  return { dados: { candidatas: lidas }, saida: lidas.length ? [m.cli.candidatas(lidas.length), ...linhas] : [m.cli.semCandidatas] };
}

/** Um rascunho, um recibo ou um arquivo danificado, com os mesmos campos. */
function resumoDoItemDosRascunhos({ id, rascunho, recibo }: ItemDosRascunhos) {
  if (rascunho) return resumoDoRascunho(rascunho);
  const nada = { titulo: null, importancia: null, contexto: null, tags: null, criadoEm: null };
  if (!recibo) return { ...nada, id, estado: 'ilegivel' as const, tenantId: null, timeId: null, origem: null, mudadoEm: null, requestId: null };
  const [{ tenantId, timeId }] = recibo.destinos;
  return { ...nada, id, estado: 'enviada' as const, tenantId, timeId, origem: recibo.origem, mudadoEm: recibo.confirmadoEm, requestId: recibo.requestId };
}

function rascunhos(pedido: Pedido): Feito {
  const { env, t, m } = pedido, itens = listarRascunhos(env).map(resumoDoItemDosRascunhos);
  const linhas = itens.map(({ id, estado, tenantId, timeId, mudadoEm, titulo }) => [`  ${id}`, [
    m.cli.estados[estado], ...(tenantId !== null && timeId !== null ? [nomeDoDestino(t, { tenantId, timeId })] : []),
    ...(mudadoEm === null ? [] : [dataPara(pedido, mudadoEm)]),
  ].join(', '), ...(titulo === null ? [] : [emUmaLinha(titulo)])].join('  '));
  return { dados: { itens }, saida: itens.length ? [m.cli.memorias(itens.length), ...linhas] : [m.cli.semRascunhos] };
}

/** A prévia é o resultado deste comando, então sai na saída padrão. Ela usa só o que está nesta máquina. */
function previa(pedido: Pedido): Feito {
  const { id, env, agora } = pedido, rascunho = lerRascunho(id(), env), destino = escolherDestino(rascunho, env);
  const guardado = catalogoGuardado(destino, env);
  if (!guardado) throw new Recusa('memory.catalog.missing');
  const registro = montarRegistro(rascunho, destino, guardado.itens, env), perfilEm = perfilConferidoEm(destino, env);
  const { tenantId, timeId } = destino, { lidoEm } = guardado;
  const pr = registro.importance === 'mandatory' ? destinoDoPr(destino.inscricaoId, env) : null;
  return { dados: { registro, destinos: [{ tenantId, timeId }], catalogoLidoEm: lidoEm, perfilConferidoEm: perfilEm ?? null }, saida: [textoDaPrevia({
    registro, destinos: [destino], catalogo: guardado.itens, lista: listaDaPrevia(pedido), pr, agora, largura: process.stdout.columns,
    guardados: { catalogo: lidoEm, perfil: perfilEm },
  })] };
}

function linhaDaResposta({ cli }: TextosDaMarcacao, { id, estado, requestId }: MemoriaRespondida): string {
  return estado === 'enviada' ? cli.naFila(id, requestId!) : estado === 'tirada' ? cli.tirada(id) : cli.pendente(id);
}

function confirmar(pedido: Pedido): Feito {
  const { posicionais, marca, t, m, dependencias: { terminal }, daEntrega } = pedido;
  if (marca('todos') === (posicionais.length > 0)) usoErrado();
  const { memorias, falha, entregaIniciada } = confirmarNoTerminal(marca('todos') ? 'todos' : posicionais,
    { ...daEntrega, terminal, lista: listaDaPrevia(pedido) });
  const dados = { memorias, entregaIniciada }, saida = memorias.map((memoria) => linhaDaResposta(m, memoria));
  if (memorias.some(({ estado }) => estado === 'enviada')) saida.push(entregaIniciada ? t.cli.entregaIniciada : t.cli.entregaNaoIniciada);
  if (!falha) return { dados, saida: memorias.length ? saida : [m.cli.semRascunhos] };
  const recusa = comoRecusa(falha);
  if (recusa) throw new Recusa(recusa.motivo, { ...recusa.mais, dados: { ...recusa.mais.dados, ...dados }, saida });
  // Disco cheio, por exemplo, não tem motivo tipado, mas o builder ainda precisa saber o que entrou na fila.
  return { codigo: 1, dados: { ...dados, motivo: null, causa: (falha as NodeJS.ErrnoException).code ?? null }, saida,
    avisos: [`${t.aviso}: ${m.cli.loteInterrompido(emUmaLinha(falha.message))}`] };
}

/** O rascunho, ou `null` quando o arquivo não pode ser lido: ele também pode ser apagado. */
function rascunhoParaApagar(id: string, env: NodeJS.ProcessEnv): Rascunho | null {
  try { return lerRascunho(id, env); }
  catch (e) { if (e instanceof Error && e.message === 'memory.draft.unreadable') return null; throw e; }
}

function apagar({ id: pedirId, marca, env, t, m, daEntrega }: Pedido): Feito {
  const id = pedirId();
  // Do arquivo que não pode ser lido, não dá para saber se a memória já saiu.
  const resumo = (rascunho: Rascunho | null) =>
    ({ id, incerta: rascunho === null || rascunho.envio !== null, candidata: rascunho?.origem.candidata ?? null });
  const avisos = (incerta: boolean): string[] => (incerta ? [m.cli.apagarIncerto] : []);
  if (!marca('confirmar')) {
    const dados = resumo(rascunhoParaApagar(id, env));
    return usoErrado({ dados, avisos: [m.cli.apagarSemConfirmar, ...avisos(dados.incerta)] });
  }
  const dados = resumo(apagarMemoria(id, daEntrega));
  return { dados, saida: [m.cli.apagado(id), ...(dados.candidata ? [m.cli.candidataNaoVolta] : [])],
    avisos: avisos(dados.incerta).map((aviso) => `${t.aviso}: ${aviso}`) };
}

/* --------------------------------------------------------------- revisão */

const resumoDaDecisao = (decisao: DecisaoDoPedido | null) => decisao &&
  { personId: decisao.person_id, decididoEm: decisao.decided_at, motivo: decisao.reason, evidencia: decisao.evidence };

/** Uma lista de pedidos no JSON. Estado, importância e evidência têm os valores do contrato. */
const resumoDaLista = ({ tenantId, timeId }: DestinoDoTime, { total, items }: ListaDaRevisao) => ({
  tenantId, timeId, total, itens: items.map((item) => ({
    requestHash: item.request_hash, recebidoEm: item.received_at, estado: item.status, personId: item.person_id, titulo: item.title,
    importancia: item.importance, contexto: item.context, tags: item.layer_tags, decisao: resumoDaDecisao(item.decision),
  })),
});

/** Sem hash, lista o que aguarda. Com hash, mostra o pedido, pergunta e envia a decisão. */
function revisar(pedido: Pedido): Feito {
  const { posicionais: [hash], dependencias: { terminal }, daEntrega, agora } = pedido;
  if (hash !== undefined && !/^[0-9a-f]{64}$/.test(hash)) usoErrado({ causa: 'request_hash' });
  const destino = destinoPedido(pedido), opcoes = { ...daEntrega, terminal };
  if (hash === undefined) {
    const lista = listarNoTerminal(destino, opcoes);
    return { dados: resumoDaLista(destino, lista), saida: [textoDosQueAguardam(lista, destino, agora)] };
  }
  const revisado = revisarNoTerminal(destino, hash, opcoes);
  if (revisado.situacao === 'decidido') return { dados: revisado, saida: [textoDoRevisado(revisado, { largura: process.stdout.columns, agora })] };
  const { pedido: lido, ...resto } = revisado, dados = { ...resto, decisao: resumoDaDecisao(lido.decision) };
  return revisado.situacao === 'ja-decidido'
    ? { dados, saida: [textosDaRevisao().resultado.jaDecidido], avisos: [textoDoPedido(lido, { largura: process.stderr.columns, agora })] }
    // Sem decisão gravada, o que a pessoa pediu não foi feito.
    : { ...(revisado.estado === 'pending' && { codigo: 1 }), dados, saida: [textoDoRevisado(revisado, { largura: process.stdout.columns, agora })] };
}

function pedidos(pedido: Pedido): Feito {
  const { daEntrega, agora } = pedido, destino = destinoPedido(pedido), lista = lerMeusPedidos(destino, daEntrega);
  return { dados: resumoDaLista(destino, lista), saida: [textoDosMeusPedidos(lista, destino, agora)] };
}

/** O `person_id` do contrato. O número da conta vai só até o maior inteiro seguro. */
const ehPessoa = (texto: string): boolean => {
  const [, conta] = /^(?:github|gitlab):[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?\/([1-9][0-9]{0,15})$/.exec(texto) ?? [];
  return conta !== undefined && texto.length <= 160 && Number.isSafeInteger(Number(conta));
};

function trocarPerfil(pedido: Pedido): Feito {
  const { exigir, dependencias: { terminal }, daEntrega } = pedido, personId = exigir('pessoa').trim();
  const perfil = valorDoContrato(exigir('perfil'), PERFIS_DO_TIME) as PerfilDoTime | undefined;
  // Conferidos aqui, para que ninguém digite a palavra de uma troca que não poderia ser enviada.
  if (!ehPessoa(personId)) return usoErrado({ causa: '--pessoa' });
  if (!perfil) return usoErrado({ causa: '--perfil' });
  const destino = destinoPedido(pedido), troca = { personId, perfil };
  trocarPerfilNoTerminal(destino, troca, { ...daEntrega, terminal });
  return { dados: { tenantId: destino.tenantId, timeId: destino.timeId, ...troca },
    saida: [textoDoPerfilTrocado(troca, destino, { largura: process.stdout.columns })] };
}

const EXECUTAR: Record<AcaoDoTime, (pedido: Pedido) => Feito> = {
  configurar, declarar, cadastro, conferir, fila, reenviar, refazer, descartar, entregar,
  catalogo, marcar, candidatas, rascunhos, previa, confirmar, apagar,
  revisar, pedidos, perfil: trocarPerfil,
};

/** A mensagem e a próxima ação de um motivo: do `ork`, da forja ou da instância. */
function textoDoMotivo(motivo: string, comEnvio: boolean, t: TextosDoEnvio, locale: Locale): TextoDoMotivo {
  // Num item da fila, o catálogo e o registro são os do pedido já assinado, e as opções da marcação não o corrigem.
  if (!comEnvio && Object.hasOwn(t.daMarcacao, motivo)) return t.daMarcacao[motivo as keyof TextosDoEnvio['daMarcacao']];
  if (Object.hasOwn(t.motivos, motivo) && !(comEnvio && motivo.startsWith('memory.catalog.'))) return t.motivos[motivo as keyof TextosDoEnvio['motivos']];
  if (motivo.startsWith('forja.')) return textoDaFalhaEmpresa(motivo, locale);
  const { mensagem, tentaDeNovo, esperaBuilder, semEnvio } = t.daInstancia;
  return { mensagem, acao: !comEnvio ? semEnvio : efeitoDaRecusa(motivo).fila === 'tenta-de-novo' ? tentaDeNovo : esperaBuilder };
}

const emLinhas = (linhas: readonly string[]): string => linhas.map((l) => `${l}\n`).join('');

/** O que a recusa da marcação diz além do motivo: a memória do lote, onde está o segredo e os itens do handoff. */
function daMarcacao({ message, detalhes: { causa, memoria, segredos, itens } }: RecusaDaMarcacao): Recusa {
  const { cli, previa: { campos } } = textosDaMarcacao();
  return new Recusa(message, { causa, dados: { ...(memoria && { memoria }), ...(segredos && { segredos }), ...(itens && { itens }) }, detalhes: [
    ...(memoria ? [cli.memoria(memoria)] : []),
    ...(segredos ?? []).map(({ campo, linha, tipo }) => `  ${cli.segredo(campo === 'title' ? campos.titulo : campos.conteudo, linha, tipo)}`),
    ...(itens ? [cli.itensDoHandoff, ...itens.map(({ id, titulo }) => `  ${emUmaLinha(id)}  ${emUmaLinha(titulo)}`)] : []),
  ] });
}

const comoRecusa = (e: unknown): Recusa | null => e instanceof Recusa ? e : e instanceof RecusaDaMarcacao ? daMarcacao(e)
  : e instanceof Error && /^(?:memory|forja)\.[a-z0-9.-]+$/.test(e.message) ? new Recusa(e.message) : null;

/**
 * Roda uma ação de `ork memory time`. `posicionais` são os argumentos depois da ação. Erro sem motivo tipado, como disco
 * cheio, sobe para a entrada do CLI.
 */
export const executarCliDoTime = (acaoBruta: string | undefined, posicionais: readonly string[], opcoes: Opcoes, locale: Locale,
  env: NodeJS.ProcessEnv = process.env, dependencias: DependenciasCliDoTime = {}): SaidaCliDoTime =>
  // A prévia, o rótulo do fuso e o texto que uma candidata sugere saem na língua ativa.
  comLocale(locale, () => executar(acaoBruta, posicionais, opcoes, locale, env, dependencias));

function executar(acaoBruta: string | undefined, posicionais: readonly string[], opcoes: Opcoes, locale: Locale,
  env: NodeJS.ProcessEnv, dependencias: DependenciasCliDoTime): SaidaCliDoTime {
  const t = textosDoEnvio(locale), acao = ACOES_DO_TIME.find((a) => a === acaoBruta);
  const emJson = opcoes.json !== undefined, calado = acao === 'entregar' && opcoes.silencioso === true;
  const responder = (codigo: number, dados: object, saida: string[], erro: string[]): SaidaCliDoTime => {
    if (calado && codigo !== 2) return { codigo, stdout: '', stderr: '' };
    return emJson
      ? { codigo, stdout: `${jsonSemInvisivel({ contrato: CONTRATO_CLI_DO_TIME, ok: codigo === 0, operacao: acao ?? null, ...dados })}\n`, stderr: '' }
      : { codigo, stdout: emLinhas(saida), stderr: emLinhas(erro) };
  };
  const { terminal: _terminal, pastaDoProjeto: _pasta, ...daEntrega } = dependencias;
  try {
    if (!acao) return usoErrado();
    conferirArgumentos(FORMAS[acao], posicionais, opcoes);
    const valor = (nome: string) => opcoes[nome] as string | undefined;
    const feito = EXECUTAR[acao]({
      posicionais, valor, exigir: (nome) => valor(nome) ?? usoErrado(), marca: (nome) => opcoes[nome] === true,
      id: () => posicionais[0] ?? usoErrado(), env, locale, t, m: textosDaMarcacao(locale), dependencias, daEntrega: { ...daEntrega, env },
      agora: dependencias.relogio?.() ?? new Date(),
    });
    return responder(feito.codigo ?? 0, feito.dados, feito.saida, feito.avisos ?? []);
  } catch (e) {
    const recusa = comoRecusa(e);
    if (!recusa) throw e;
    const { motivo, mais } = recusa, { causa } = mais, uso = motivo === 'memory.usage.invalid';
    const { mensagem, acao: proxima } = textoDoMotivo(motivo, mais.comEnvio ?? false, t, locale);
    return responder(uso ? 2 : 1, { ...mais.dados, motivo, ...(causa && { causa }) }, mais.saida ?? [], [
      `${motivo}: ${mensagem}${causa ? ` (${causa})` : ''}`, ...(mais.detalhes ?? []), ...(mais.avisos ?? []).map((aviso) => `${t.aviso}: ${aviso}`), `${t.acao}: ${proxima}`,
      ...(uso ? (acao ? [acao] : ACOES_DO_TIME).map((a) => `${t.uso.prefixo}: ${t.uso[a]}`) : []),
    ]);
  }
}
