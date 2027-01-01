/**
 * RM-121 F6a: o bloco das regras obrigatórias do time, no fim do prompt do GOAL.
 *
 * Toda linha que vem de uma memória começa por uma marca, e o que não se vê sai como código. Assim nenhum texto dela
 * encerra o bloco nem se passa por outra parte do prompt. Nenhuma memória é cortada: a que não cabe fica fora, e o bloco
 * diz quantas ficaram.
 *
 * Este módulo só escreve texto. Ele não lê arquivo nem ambiente e não fala com o `orkmind`.
 */
import type { Locale } from './locale';
import { textoDoMotivoDaLeitura, textosDaLeitura } from './locale-leitura-do-time';
import { LIMITE_DE_MEMORIAS, LeituraDoTime, enderecosDaDocumentacao } from './team-list-contract';
import type { ReferenciaDoCatalogo } from './team-memory-contract';
import { visivel } from './team-preview';
import type { PedidoLido } from './team-review-contract';

/** Quantos caracteres as memórias somam no bloco, com as marcas. */
export const LIMITE_DE_CARACTERES = 40_000;
/** Quantos bytes tem o prompt inteiro, em UTF-8, já com o bloco. */
export const LIMITE_DO_PROMPT_EM_BYTES = 96 * 1024;
/** Quantos caracteres somam os títulos das que não couberam, com as marcas. */
export const LIMITE_DOS_TITULOS = 2_000;

const MARCA = '\u2502 ';
/** Uma linha a mais do título fica recuada, para não se passar por um campo da memória. */
const RECUO = '  ';
const QUEBRA_DE_LINHA = /\r\n|[\n\r\u2028\u2029]/;
const caracteres = (texto: string): number => [...texto].length;

/** O texto com a marca em toda linha. `rotulo` vai na primeira, e `recuo`, nas outras. */
const marcar = (texto: string, rotulo = '', recuo = ''): string =>
  texto.split(QUEBRA_DE_LINHA).map((linha, i) => MARCA + (i === 0 ? rotulo : recuo) + visivel(linha)).join('\n');

/** Uma memória como ela sai no bloco, sem a linha que a numera. */
export function escreverMemoria({ request: { payload } }: PedidoLido, lingua: Locale): string {
  const { campos, tipos, camadas, semDocumentacao } = textosDaLeitura(lingua).bloco;
  const item = ({ kind, id }: ReferenciaDoCatalogo): string => `${tipos[kind]}, ${id}`;
  const tags = payload.layer_tags.map(({ layer, context }) => `${camadas[layer]} (${item(context)})`);
  return [
    marcar(payload.title, `${campos.titulo}: `, RECUO),
    marcar('time', `${campos.origem}: `),
    marcar(item(payload.context), `${campos.contexto}: `),
    marcar(tags.join('; '), `${campos.camadas}: `),
    marcar(enderecosDaDocumentacao(payload.content).join(', ') || semDocumentacao, `${campos.documentacao}: `),
    marcar(''),
    marcar(payload.content),
  ].join('\n');
}

/**
 * As memórias que cabem nos dois limites que não dependem do prompt, na mesma ordem. A que não cabe é pulada, e as
 * seguintes são tentadas.
 */
export function aplicarLimites(memorias: readonly PedidoLido[], lingua: Locale): PedidoLido[] {
  const entram: PedidoLido[] = [];
  let soma = 0;
  for (const memoria of memorias) {
    if (entram.length >= LIMITE_DE_MEMORIAS) break;
    const daMemoria = caracteres(escreverMemoria(memoria, lingua));
    if (soma + daMemoria > LIMITE_DE_CARACTERES) continue;
    entram.push(memoria);
    soma += daMemoria;
  }
  return entram;
}

/** Quantas não couberam, com os títulos até o primeiro que passa do limite. `semTitulo` são as que a instância não mandou. */
function linhasDoQueNaoCoube(fora: readonly PedidoLido[], semTitulo: number, lingua: Locale): string[] {
  const { naoCouberam, eMais } = textosDaLeitura(lingua).bloco;
  const quantas = fora.length + semTitulo, titulos: string[] = [];
  if (quantas === 0) return [];
  for (const { request } of fora) {
    const comMais = [...titulos, marcar(request.payload.title, '', RECUO)];
    if (caracteres(comMais.join('\n')) > LIMITE_DOS_TITULOS) break;
    titulos.push(comMais[titulos.length]);
  }
  const resto = quantas - titulos.length;
  // Sem nenhum título, a quantidade já disse tudo.
  return [naoCouberam(quantas), ...titulos, ...(titulos.length > 0 && resto > 0 ? [eMais(resto)] : [])];
}

/** Uma linha por motivo, sem dizer o time nem a memória. */
function linhasDoQueFaltou({ times, faltas }: LeituraDoTime, lingua: Locale): string[] {
  const { faltou } = textosDaLeitura(lingua).bloco;
  const linha = (oQue: string, motivo: string): string => faltou.motivo(oQue, motivo, textoDoMotivoDaLeitura(motivo, lingua));
  const porMotivo = new Map<string, number>();
  for (const { motivo } of times) if (motivo !== null) porMotivo.set(motivo, (porMotivo.get(motivo) ?? 0) + 1);
  const somar = (campo: 'naoConferem' | 'comSegredo'): number => times.reduce((n, time) => n + time[campo], 0);
  const deFora = [['memory.list.item-mismatch', somar('naoConferem')], ['memory.list.item-secret', somar('comSegredo')]] as const;
  return [
    ...[...new Set(faltas)].map((motivo) => linha(faltou.semTime, motivo)),
    ...[...porMotivo].map(([motivo, n]) => linha(faltou.times(n), motivo)),
    ...deFora.filter(([, n]) => n > 0).map(([motivo, n]) => linha(faltou.memorias(n), motivo)),
  ];
}

export interface PromptComOTime {
  prompt: string;
  /** As memórias que estão no prompt, na ordem dele. */
  entraram: PedidoLido[];
  /** As que ficaram fora por um dos limites, contando as que a instância não mandou. */
  naoCouberam: number;
}

/**
 * O prompt com o bloco no fim. `prompt` vem sem bloco. Sem memória e sem falta, ele volta igual.
 *
 * Cada memória é tentada com o prompt inteiro montado, então o que sai foi sempre medido. Um prompt que já passa do
 * limite sem nenhuma memória sai só com o que não coube e o que faltou.
 */
export function juntarBloco(prompt: string, leitura: LeituraDoTime, lingua: Locale): PromptComOTime {
  const { comeco, fim, instrucao, regra } = textosDaLeitura(lingua).bloco, { memorias, times } = leitura;
  const aceitas = times.reduce((n, { total, naoConferem, comSegredo }) => n + total - naoConferem - comSegredo, 0);
  const semTitulo = Math.max(0, aceitas - memorias.length), faltou = linhasDoQueFaltou(leitura, lingua);

  const montar = (dentro: readonly PedidoLido[]): string => {
    const naoCoube = linhasDoQueNaoCoube(memorias.filter((memoria) => !dentro.includes(memoria)), semTitulo, lingua);
    const regras = dentro.map((memoria, i) => `${regra(i + 1, dentro.length)}\n${escreverMemoria(memoria, lingua)}`);
    const partes = [...(regras.length > 0 ? [instrucao, ...regras] : []), naoCoube.join('\n'), faltou.join('\n')].filter(Boolean);
    if (partes.length === 0) return prompt;
    return `${prompt}${prompt.endsWith('\n') ? '\n' : '\n\n'}${comeco}\n${partes.join('\n\n')}\n${fim}\n`;
  };

  let entraram: PedidoLido[] = [], texto = montar(entraram);
  for (const memoria of aplicarLimites(memorias, lingua)) {
    const tentativa = [...entraram, memoria], comEla = montar(tentativa);
    if (Buffer.byteLength(comEla, 'utf8') > LIMITE_DO_PROMPT_EM_BYTES) continue;
    entraram = tentativa;
    texto = comEla;
  }
  return { prompt: texto, entraram, naoCouberam: memorias.length + semTitulo - entraram.length };
}

/**
 * O texto sem os blocos do time, em qualquer das duas línguas. O resto não muda. `noLugar` é a linha que fica onde cada
 * bloco estava. Com um começo ou um fim sem o par, devolve `null`, porque não dá para saber onde o bloco acaba.
 */
export function retirarBloco(texto: string, noLugar?: string): string | null {
  const pares = (['pt-BR', 'en'] as const).map((lingua) => textosDaLeitura(lingua).bloco);
  const resto: string[] = [];
  let aberto: string | null = null;
  for (const linha of texto.split('\n')) {
    const par = pares.find(({ comeco, fim }) => linha === comeco || linha === fim);
    if (!par) {
      if (aberto === null) resto.push(linha);
    } else if (linha === par.comeco) {
      if (aberto !== null) return null;
      aberto = par.fim;
    } else {
      if (aberto !== linha) return null;
      aberto = null;
      if (noLugar !== undefined) resto.push(noLugar);
    }
  }
  if (aberto !== null) return null;
  return resto.join('\n');
}
