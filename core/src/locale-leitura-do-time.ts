/**
 * RM-121 F6a: os textos da leitura das memórias obrigatórias do time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Tenant, time, motivo e id são dados e saem iguais nas duas línguas, assim como `time`, o valor da origem.
 */
import { Locale, localeAtivo } from './locale';
import { TextoDoMotivo, textosDoEnvio } from './locale-envio-ao-time';
import type { Camada, TipoDoCatalogo } from './team-memory-contract';

const TIPOS_PT: Record<TipoDoCatalogo, string> = {
  system: 'sistema', platform: 'plataforma', component: 'componente', environment: 'ambiente', team: 'time',
};
const CAMADAS_PT: Record<Camada, string> = { architecture: 'arquitetura', engineering: 'engenharia', factory: 'fábrica' };

const PT = {
  /** O bloco que vai no fim do prompt do GOAL. */
  bloco: {
    /** As duas linhas que cercam o bloco. Quem o retira de um texto procura estas linhas inteiras, nas duas línguas. */
    comeco: '===== REGRAS OBRIGATÓRIAS DO TIME: INÍCIO =====',
    fim: '===== REGRAS OBRIGATÓRIAS DO TIME: FIM =====',
    instrucao: 'O time aprovou estas regras. Siga cada uma. Registre no GOAL como ela se aplica e cite a documentação, sem copiar o texto.',
    regra: (atual: number, total: number) => `Regra obrigatória ${atual} de ${total}`,
    campos: { titulo: 'Título', origem: 'Origem', contexto: 'Contexto', camadas: 'Camadas', documentacao: 'Documentação' },
    tipos: TIPOS_PT,
    camadas: CAMADAS_PT,
    semDocumentacao: 'esta memória não cita documentação',
    naoCouberam: (n: number) => (n === 1
      ? '1 regra obrigatória do time não coube neste texto e ficou fora. Registre isso no GOAL.'
      : `${n} regras obrigatórias do time não couberam neste texto e ficaram fora. Registre isso no GOAL.`),
    eMais: (n: number) => `e mais ${n}`,
    /** O que faltou por um motivo. `semTime` é a falta que não é de um time só. */
    faltou: {
      times: (n: number) => (n === 1 ? 'As regras obrigatórias de 1 time não foram lidas' : `As regras obrigatórias de ${n} times não foram lidas`),
      memorias: (n: number) => (n === 1 ? '1 regra obrigatória do time ficou fora' : `${n} regras obrigatórias do time ficaram fora`),
      semTime: 'As regras obrigatórias do time não foram lidas',
      motivo: (oQue: string, motivo: string, { mensagem, acao }: TextoDoMotivo) =>
        `${oQue} (${motivo}): ${mensagem}. Registre isso no GOAL. Próxima ação do builder: ${acao}.`,
    },
  },
  /** As linhas do `ork phase run`, no despacho e no `--dry-run`. A parte do que faltou é a do bloco. */
  saida: {
    /** Até 14 letras, a largura dos rótulos do despacho. */
    rotulo: 'obrigatórias',
    noPrompt: (n: number) => (n === 0 ? 'nenhuma regra do time no prompt' : n === 1 ? '1 regra do time no prompt' : `${n} regras do time no prompt`),
    deOutraPessoa: (n: number) => (n === 1 ? '1 enviada por outra pessoa' : `${n} enviadas por outras pessoas`),
    naoCouberam: (n: number) => (n === 1
      ? '1 regra obrigatória do time não coube no prompt e ficou fora.'
      : `${n} regras obrigatórias do time não couberam no prompt e ficaram fora.`),
    motivo: (oQue: string, motivo: string, { mensagem, acao }: TextoDoMotivo) => `${oQue} (${motivo}): ${mensagem}. Próxima ação: ${acao}.`,
    detalhe: 'Detalhe por time: `ork memory status`',
    naoGuardada: 'O resultado desta leitura não foi gravado nesta máquina, e o `ork memory status` pode mostrar uma leitura anterior.',
    semItem: (item: string, thread: string) => 'As regras obrigatórias do time não entraram neste GOAL, porque a thread não está ligada a um item do roadmap. ' +
      `Para ligar: \`ork roadmap pegar ${item} --thread ${thread}\``,
  },
  /** O check `leitura do time` do `ork doctor`. O que faltou é a parte do bloco, e o destino é o do check da fila. */
  doctor: { ultima: (quando: string) => `última leitura em ${quando}` },
  /** A parte do time no `ork memory status`. Cada rótulo tem até 14 letras. O que faltou usa a frase da saída do despacho. */
  status: {
    titulo: 'Memória do time',
    projeto: { rotulo: 'projeto', dentro: 'a inscrição do time inclui este projeto', fora: 'a inscrição do time não inclui este projeto, e o GOAL daqui não lê este time' },
    ultima: { rotulo: 'última leitura', nenhuma: 'nenhuma nesta máquina' },
    obrigatorias: {
      rotulo: 'obrigatórias',
      quantas: (total: number, entraram: number, naoCouberam: number) => (total === 0 ? 'nenhuma aprovada' : [
        total === 1 ? '1 aprovada' : `${total} aprovadas`,
        entraram === 0 ? 'nenhuma entrou' : entraram === 1 ? '1 entrou' : `${entraram} entraram`,
        ...(naoCouberam === 0 ? [] : [naoCouberam === 1 ? '1 não coube' : `${naoCouberam} não couberam`]),
      ].join(', ')),
    },
    /** O que falta nesta máquina para a próxima leitura. */
    semLeitura: 'As regras obrigatórias do time não podem ser lidas agora',
    naoGuardada: 'O resultado da leitura de agora não foi gravado nesta máquina. O que aparece aqui pode ser de uma leitura anterior.',
  },
  /** Os motivos da instância com texto próprio na leitura. No envio, eles usam `daInstancia`, que fala da fila. */
  motivos: {
    'memory.instance.unavailable': { mensagem: 'a conexão com o banco do time falhou',
      acao: 'confira a rede até a instância e repita; se continuar, avise o operador do time' },
  },
  /** As ações que, em `textosDoEnvio`, falam do envio que está na fila. A leitura não usa a fila. */
  acoes: {
    'memory.identity.operation-unsupported': 'atualize o `orkmind` desta máquina',
    'memory.instance.undeclared': 'peça ao operador do time que rode `declare` na instância com a versão atual do `orkmind`',
  },
};

export type TextosDaLeitura = typeof PT;

const EN: TextosDaLeitura = {
  bloco: {
    comeco: '===== MANDATORY TEAM RULES: START =====',
    fim: '===== MANDATORY TEAM RULES: END =====',
    instrucao: 'The team approved these rules. Follow each one. Record in the GOAL how it applies and cite the documentation, without copying the text.',
    regra: (atual, total) => `Mandatory rule ${atual} of ${total}`,
    campos: { titulo: 'Title', origem: 'Source', contexto: 'Context', camadas: 'Layers', documentacao: 'Documentation' },
    tipos: { system: 'system', platform: 'platform', component: 'component', environment: 'environment', team: 'team' },
    camadas: { architecture: 'architecture', engineering: 'engineering', factory: 'factory' },
    semDocumentacao: 'this memory cites no documentation',
    naoCouberam: (n) => (n === 1
      ? '1 mandatory team rule did not fit in this text and was left out. Record this in the GOAL.'
      : `${n} mandatory team rules did not fit in this text and were left out. Record this in the GOAL.`),
    eMais: (n) => `and ${n} more`,
    faltou: {
      times: (n) => `The mandatory rules of ${n} ${n === 1 ? 'team' : 'teams'} were not read`,
      memorias: (n) => (n === 1 ? '1 mandatory team rule was left out' : `${n} mandatory team rules were left out`),
      semTime: 'The mandatory team rules were not read',
      motivo: (oQue, motivo, { mensagem, acao }) =>
        `${oQue} (${motivo}): ${mensagem}. Record this in the GOAL. Next action for the builder: ${acao}.`,
    },
  },
  saida: {
    rotulo: 'mandatory',
    noPrompt: (n) => (n === 0 ? 'no team rules in the prompt' : n === 1 ? '1 team rule in the prompt' : `${n} team rules in the prompt`),
    deOutraPessoa: (n) => (n === 1 ? '1 submitted by another person' : `${n} submitted by other people`),
    naoCouberam: (n) => (n === 1
      ? '1 mandatory team rule did not fit in the prompt and was left out.'
      : `${n} mandatory team rules did not fit in the prompt and were left out.`),
    motivo: (oQue, motivo, { mensagem, acao }) => `${oQue} (${motivo}): ${mensagem}. Next action: ${acao}.`,
    detalhe: 'Details per team: `ork memory status`',
    naoGuardada: 'The result of this read was not saved on this machine, and `ork memory status` may show an earlier read.',
    semItem: (item, thread) => 'The mandatory team rules are not in this GOAL, because the thread is not linked to a roadmap item. ' +
      `To link it: \`ork roadmap pegar ${item} --thread ${thread}\``,
  },
  doctor: { ultima: (quando) => `last read at ${quando}` },
  status: {
    titulo: 'Team memory',
    projeto: { rotulo: 'project', dentro: 'the team enrollment includes this project', fora: 'the team enrollment does not include this project, and a GOAL here does not read this team' },
    ultima: { rotulo: 'last read', nenhuma: 'none on this machine' },
    obrigatorias: {
      rotulo: 'mandatory',
      quantas: (total, entraram, naoCouberam) => (total === 0 ? 'none approved' : [
        `${total} approved`, `${entraram === 0 ? 'none' : entraram} included`, ...(naoCouberam === 0 ? [] : [`${naoCouberam} did not fit`]),
      ].join(', ')),
    },
    semLeitura: 'The mandatory team rules cannot be read now',
    naoGuardada: 'The result of this read was not saved on this machine. What appears here may come from an earlier read.',
  },
  motivos: {
    'memory.instance.unavailable': { mensagem: 'the connection to the team database failed',
      acao: 'check the network path to the instance and try again; if it keeps failing, tell the team operator' },
  },
  acoes: {
    'memory.identity.operation-unsupported': 'update `orkmind` on this machine',
    'memory.instance.undeclared': 'ask the team operator to run `declare` on the instance with the current version of `orkmind`',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDaLeitura>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDaLeitura = (locale: Locale = localeAtivo()): TextosDaLeitura => TEXTOS[locale];

/** A mensagem e a próxima ação de um motivo da leitura. O que a instância manda e o `ork` não conhece usa `daInstancia`. */
export function textoDoMotivoDaLeitura(motivo: string, locale: Locale = localeAtivo()): TextoDoMotivo {
  const { motivos: doEnvio, daInstancia } = textosDoEnvio(locale), daLeitura = textosDaLeitura(locale);
  const acoes: Record<string, string | undefined> = daLeitura.acoes;
  const motivos: Record<string, TextoDoMotivo | undefined> = { ...doEnvio, ...daLeitura.motivos };
  const texto = motivos[motivo] ?? { mensagem: daInstancia.mensagem, acao: daInstancia.semEnvio };
  return { mensagem: texto.mensagem, acao: acoes[motivo] ?? texto.acao };
}
