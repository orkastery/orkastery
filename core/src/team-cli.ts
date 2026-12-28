/**
 * RM-121 F3: os comandos `ork memory time`, que configuram o envio ao time e cuidam da fila.
 *
 * Este módulo confere os argumentos, chama quem faz e escreve a resposta. Código 0 é feito, 1 é recusa com motivo
 * tipado e 2 é uso errado. Com `--json`, a resposta tem só dados e não muda com a língua. Nenhum comando cria pedido de
 * memória, e nenhuma saída leva título, conteúdo nem conexão.
 */
import { canonical } from './company-brain-contract';
import { PREFIXO_DO_ARQUIVO_DA_DSN, resolverDsn } from './dsn-da-memoria';
import type { OpcoesDaApi } from './forja/api';
import { formatarDataHoraRotulada } from './horario';
import type { Locale } from './locale';
import { TextoDoMotivo, TextosDoEnvio, textosDoEnvio } from './locale-envio-ao-time';
import { textoDaFalhaEmpresa } from './locale-network-empresa';
import { sessaoDespachada } from './runtime-ambiente';
import { emUmaLinha, jsonSemInvisivel } from './saida-segura';
import {
  OpcoesDaEntrega, OpcoesDoInicio, Rodada, Tentativa, conferirIdentidade, descartarItem, entregarFila, refazerItem, reenviarItem,
  reenviarTodos,
} from './team-delivery';
import { DestinoDoTime, escolherDestino, gravarDestino, lerDestinos, personIdDaInscricao } from './team-destination';
import { efeitoDaRecusa } from './team-identity-contract';
import { declararMaquina } from './team-identity-machine';
import { CONFIRMACAO_DA_PUBLICACAO, TerminalDoBuilder, publicarDeclaracao, terminalDoProcesso } from './team-identity-publication';
import { cadastrarMaquina } from './team-identity-registration';
import { ItemDaFila, lerItem, listarFila } from './team-queue';
import { noPath } from './util';

export const CONTRATO_CLI_DO_TIME = 'ork.time-cli/v1' as const;
/** O que o builder digita para trocar a chave, igual nas duas línguas. */
export const CONFIRMACAO_DA_TROCA = 'trocar';

type Opcoes = Record<string, string | boolean>;
/** As opções de cada ação: `valores` pedem texto, `marcas` não aceitam nenhum. `--json` vale em todas. */
interface Forma { valores: readonly string[]; marcas: readonly string[]; posicionais: 0 | 1 }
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
} as const satisfies Record<string, Forma>;
export type AcaoDoTime = keyof typeof FORMAS;
export const ACOES_DO_TIME = Object.keys(FORMAS) as AcaoDoTime[];

export interface SaidaCliDoTime { codigo: number; stdout: string; stderr: string }

/** O que os testes trocam: relógio, trava, processo do `orkmind`, CLI da forja e terminal. */
export interface DependenciasCliDoTime extends Omit<OpcoesDaEntrega, 'env'>, Omit<OpcoesDoInicio, 'env' | 'relogio'> {
  forja?: OpcoesDaApi;
  terminal?: TerminalDoBuilder;
}

/** Uma recusa. `dados` vai no JSON, e `avisos`, no texto. `causa` vai nos dois. `comEnvio` diz que o motivo é de um item da fila. */
class Recusa extends Error {
  constructor(readonly motivo: string, readonly mais: { dados?: object; causa?: string; avisos?: string[]; saida?: string[]; comEnvio?: boolean } = {}) {
    super(motivo);
  }
}
const usoErrado = (mais: Recusa['mais'] = {}): never => { throw new Recusa('memory.usage.invalid', mais); };

/** `saida` é o texto da saída padrão; `avisos` vai para a de erro, que não se mistura a um documento. */
interface Feito { dados: object; saida: string[]; avisos?: string[] }

interface Pedido {
  posicionais: readonly string[];
  valor(nome: string): string | undefined;
  exigir(nome: string): string;
  marca(nome: string): boolean;
  id(): string;
  env: NodeJS.ProcessEnv;
  locale: Locale;
  t: TextosDoEnvio;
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

function conferir({ valor, env, t, daEntrega }: Pedido): Feito {
  const r = conferirIdentidade(escolherDestino({ tenantId: valor('tenant'), timeId: valor('time') }, env), daEntrega);
  return { dados: { identidade: r }, saida: [
    t.cli.identidade(r.timeId, r.tenantId), t.cli.pessoa(r.personId), t.cli.maquina(r.machineId), t.cli.perfil(r.perfil),
  ] };
}

/** O que se mostra de um item. Título e conteúdo ficam de fora. */
const resumoDoItem = ({ requestId, pedido, estado }: ItemDaFila) => ({
  requestId, legivel: pedido !== null, tenantId: pedido?.tenant_id ?? null, timeId: pedido?.team_id ?? null,
  criadoEm: pedido?.created_at ?? null, tentativas: estado?.tentativas ?? 0,
  motivo: pedido ? estado?.ultimoMotivo ?? null : 'memory.queue.item-unreadable',
  ultimaTentativaEm: estado?.ultimaTentativaEm ?? null, proximaTentativaEm: estado?.proximaTentativaEm ?? null,
  esperaBuilder: estado?.esperaBuilder ?? false, incerta: estado?.incerta ?? false,
});

function fila({ env, locale, t, agora }: Pedido): Feito {
  const itens = listarFila(env).map(resumoDoItem);
  const data = (em: string | null) => em && formatarDataHoraRotulada(em, { locale, agora });
  const linhas = itens.map(({ tenantId, timeId, criadoEm, proximaTentativaEm, motivo, ...item }) => t.cli.item({
    ...item, destino: tenantId !== null && timeId !== null ? nomeDoDestino(t, { tenantId, timeId }) : null,
    criado: data(criadoEm), proxima: data(proximaTentativaEm), motivo: motivo && emUmaLinha(motivo),
  }));
  return { dados: { itens }, saida: itens.length ? [t.cli.itens(itens.length), ...linhas] : [t.cli.filaVazia] };
}

const linhaDaTentativa = (t: TextosDoEnvio, { requestId, motivo, resultado }: Tentativa): string => motivo === null
  ? t.cli.enviado(requestId, emUmaLinha(resultado ?? '')) : t.cli.naoEnviado(requestId, motivo);
const ultimaFalha = (r: Rodada): string | null => r.tentativas.filter(({ motivo }) => motivo !== null).at(-1)?.motivo ?? null;

function textoDaRodada(t: TextosDoEnvio, r: Rodada): string[] {
  if (r.ocupada) return [t.cli.entregaOcupada];
  const enviados = r.tentativas.filter(({ motivo }) => motivo === null).length;
  return [...r.tentativas.map((tentativa) => linhaDaTentativa(t, tentativa)), t.cli.rodada(enviados, r.tentativas.length - enviados, r.semEnvio)];
}

function reenviar({ posicionais, marca, id, t, daEntrega }: Pedido): Feito {
  if (marca('todos') === (posicionais.length > 0)) usoErrado();
  if (marca('todos')) {
    const rodada = reenviarTodos(daEntrega), motivo = ultimaFalha(rodada), saida = textoDaRodada(t, rodada);
    if (motivo) throw new Recusa(motivo, { dados: rodada, saida, comEnvio: true });
    return { dados: rodada, saida };
  }
  const envio = reenviarItem(id(), daEntrega);
  if (envio.motivo) throw new Recusa(envio.motivo, { dados: { envio }, comEnvio: true });
  return { dados: { envio }, saida: [linhaDaTentativa(t, envio)] };
}

function refazer({ id, t, daEntrega }: Pedido): Feito {
  const antigo = id(), novo = refazerItem(antigo, daEntrega);
  return { dados: { substitui: antigo, ...novo },
    saida: [t.cli.refeito(antigo, novo.requestId), novo.entregaIniciada ? t.cli.entregaIniciada : t.cli.entregaNaoIniciada] };
}

function descartar({ id, marca, env, t, daEntrega }: Pedido): Feito {
  const requestId = id();
  const avisos = (incerta: boolean) => (incerta ? [t.cli.descarteIncerto] : []);
  if (!marca('confirmar')) {
    const item = lerItem(requestId, env);
    if (!item) throw new Recusa('memory.queue.item-missing');
    const incerta = item.estado?.incerta ?? false;
    return usoErrado({ dados: { requestId, incerta }, avisos: [t.cli.descarteSemConfirmar, ...avisos(incerta)] });
  }
  const feito = descartarItem(requestId, daEntrega);
  return { dados: feito, saida: [t.cli.descartado(requestId)], avisos: avisos(feito.incerta).map((aviso) => `${t.aviso}: ${aviso}`) };
}

/** A rodada é o próprio trabalho: uma falha nela fica no item, e o comando termina com 0. */
function entregar({ t, daEntrega }: Pedido): Feito {
  const rodada = entregarFila(daEntrega);
  return { dados: rodada, saida: textoDaRodada(t, rodada) };
}

const EXECUTAR: Record<AcaoDoTime, (pedido: Pedido) => Feito> =
  { configurar, declarar, cadastro, conferir, fila, reenviar, refazer, descartar, entregar };

/** A mensagem e a próxima ação de um motivo: do `ork`, da forja ou da instância. */
function textoDoMotivo(motivo: string, comEnvio: boolean, t: TextosDoEnvio, locale: Locale): TextoDoMotivo {
  if (Object.hasOwn(t.motivos, motivo)) return t.motivos[motivo as keyof TextosDoEnvio['motivos']];
  if (motivo.startsWith('forja.')) return textoDaFalhaEmpresa(motivo, locale);
  const { mensagem, tentaDeNovo, esperaBuilder, semEnvio } = t.daInstancia;
  return { mensagem, acao: !comEnvio ? semEnvio : efeitoDaRecusa(motivo).fila === 'tenta-de-novo' ? tentaDeNovo : esperaBuilder };
}

const emLinhas = (linhas: readonly string[]): string => linhas.map((l) => `${l}\n`).join('');
const comoRecusa = (e: unknown): Recusa | null => e instanceof Recusa ? e
  : e instanceof Error && /^(?:memory|forja)\.[a-z0-9.-]+$/.test(e.message) ? new Recusa(e.message) : null;

/**
 * Roda uma ação de `ork memory time`. `posicionais` são os argumentos depois da ação. Erro sem motivo tipado, como disco
 * cheio, sobe para a entrada do CLI.
 */
export function executarCliDoTime(acaoBruta: string | undefined, posicionais: readonly string[], opcoes: Opcoes, locale: Locale,
  env: NodeJS.ProcessEnv = process.env, dependencias: DependenciasCliDoTime = {}): SaidaCliDoTime {
  const t = textosDoEnvio(locale), acao = ACOES_DO_TIME.find((a) => a === acaoBruta);
  const emJson = opcoes.json !== undefined, calado = acao === 'entregar' && opcoes.silencioso === true;
  const responder = (codigo: number, dados: object, saida: string[], erro: string[]): SaidaCliDoTime => {
    if (calado && codigo !== 2) return { codigo, stdout: '', stderr: '' };
    return emJson
      ? { codigo, stdout: `${jsonSemInvisivel({ contrato: CONTRATO_CLI_DO_TIME, ok: codigo === 0, operacao: acao ?? null, ...dados })}\n`, stderr: '' }
      : { codigo, stdout: emLinhas(saida), stderr: emLinhas(erro) };
  };
  const { forja: _forja, terminal: _terminal, ...daEntrega } = dependencias;
  try {
    if (!acao) return usoErrado();
    conferirArgumentos(FORMAS[acao], posicionais, opcoes);
    const valor = (nome: string) => opcoes[nome] as string | undefined;
    const feito = EXECUTAR[acao]({
      posicionais, valor, exigir: (nome) => valor(nome) ?? usoErrado(), marca: (nome) => opcoes[nome] === true,
      id: () => posicionais[0] ?? usoErrado(), env, locale, t, dependencias, daEntrega: { ...daEntrega, env },
      agora: dependencias.relogio?.() ?? new Date(),
    });
    return responder(0, feito.dados, feito.saida, feito.avisos ?? []);
  } catch (e) {
    const recusa = comoRecusa(e);
    if (!recusa) throw e;
    const { motivo, mais } = recusa, { causa } = mais, uso = motivo === 'memory.usage.invalid';
    const { mensagem, acao: proxima } = textoDoMotivo(motivo, mais.comEnvio ?? false, t, locale);
    return responder(uso ? 2 : 1, { ...mais.dados, motivo, ...(causa && { causa }) }, mais.saida ?? [], [
      `${motivo}: ${mensagem}${causa ? ` (${causa})` : ''}`, ...(mais.avisos ?? []).map((aviso) => `${t.aviso}: ${aviso}`), `${t.acao}: ${proxima}`,
      ...(uso ? (acao ? [acao] : ACOES_DO_TIME).map((a) => `${t.uso.prefixo}: ${t.uso[a]}`) : []),
    ]);
  }
}
