/**
 * RM-121 F4: os textos da marcação de memória do time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Id, tenant, time, valor do contrato e as respostas `enviar` e `tirar` são dados e saem iguais nas duas línguas.
 */
import type { Padrao } from './dado-privado';
import { Locale, localeAtivo } from './locale';
import type { Importancia, PerfilDoTime } from './team-memory-contract';

const IMPORTANCIAS_PT: Record<Importancia, string> = { low: 'baixa', medium: 'média', important: 'importante', mandatory: 'obrigatória' };
const PERFIS_PT: Record<PerfilDoTime, string> = {
  reader: 'leitor', builder: 'builder', maintainer: 'mantenedor', architect: 'arquiteto', leadership: 'liderança',
};
const TIPOS_DE_DADO_PT: Record<Padrao, string> = {
  home: 'caminho de pasta pessoal', email: 'e-mail', hostname: 'nome de máquina', 'lista-local': 'termo da sua lista local',
};

const PT = {
  /** O conteúdo que uma decisão registrada sugere. O builder pode mudá-lo antes de confirmar. */
  conteudoDaDecisao: (decidido: string, porque: string, comoMudar: string) =>
    `${decidido}\n\nPor quê: ${porque}\nComo mudar: ${comoMudar}`,
  /** O texto que o builder lê antes de confirmar, no terminal e no diálogo. */
  previa: {
    posicao: (atual: number, total: number) => `Memória ${atual} de ${total}`,
    instancia: (time: string, tenant: string) => `Vai para a instância do time ${time}, no tenant ${tenant}`,
    quemLe: (tenant: string) => `Quem lê na organização ${tenant}:`,
    antesDaRevisao: 'antes da revisão, só o autor e quem opera a instância',
    conteudoDepois: (time: string) => `depois dela, leem o conteúdo os membros ativos de ${time}`,
    indiceDepois: 'depois dela, todos veem título, contexto, tags, importância e time',
    seraAssinado: (contrato: string) => `Será assinado, no contrato ${contrato}:`,
    campos: {
      id: 'id', tenant: 'tenant', time: 'time', autor: 'autor', perfil: 'perfil', maquina: 'máquina',
      importancia: 'importância', contexto: 'contexto', tag: 'tag', titulo: 'título', conteudo: 'conteúdo',
    },
    importancias: IMPORTANCIAS_PT,
    perfis: PERFIS_PT,
    dadoPrivado: (campo: string, linha: number, tipo: string) => `Aviso: possível dado privado em ${campo}, linha ${linha}: ${tipo}.`,
    tiposDeDado: TIPOS_DE_DADO_PT,
    listaRecusada: 'Aviso: a lista local de termos privados não pôde ser lida, e os termos dela podem não ter sido procurados.',
    invisiveis: (n: number) => `Aviso: ${n} ${n === 1 ? 'caractere invisível ou de controle aparece' : 'caracteres invisíveis ou de controle aparecem'} ` +
      'acima como código, na forma <U+XXXX>.',
    catalogoGuardado: (quando: string) => `O catálogo é o guardado nesta máquina, lido em ${quando}.`,
    perfilGuardado: (quando: string) => `O perfil é o guardado nesta máquina, conferido em ${quando}.`,
    perguntaNoTerminal: (enviar: string, tirar: string) => `Digite \`${enviar}\` para aprovar esta memória ou \`${tirar}\` para deixá-la fora. ` +
      'Outra resposta para o lote, e nenhuma memória é enviada.',
    perguntaNoDialogo: (enviar: string, tirar: string) => `\`${enviar}\` aprova e \`${tirar}\` deixa fora. ` +
      'Se recusar ou cancelar, nada é enviado.',
  },
};

export type TextosDaMarcacao = typeof PT;

const EN: TextosDaMarcacao = {
  conteudoDaDecisao: (decidido, porque, comoMudar) => `${decidido}\n\nWhy: ${porque}\nHow to change it: ${comoMudar}`,
  previa: {
    posicao: (atual, total) => `Memory ${atual} of ${total}`,
    instancia: (time, tenant) => `Goes to the instance of team ${time}, in tenant ${tenant}`,
    quemLe: (tenant) => `Who can read it in organization ${tenant}:`,
    antesDaRevisao: 'before the review, only the author and whoever operates the instance',
    conteudoDepois: (time) => `after it, the content is read by active members of ${time}`,
    indiceDepois: 'after it, everyone sees title, context, tags, importance and team',
    seraAssinado: (contrato) => `Will be signed, under contract ${contrato}:`,
    campos: {
      id: 'id', tenant: 'tenant', time: 'team', autor: 'author', perfil: 'profile', maquina: 'machine',
      importancia: 'importance', contexto: 'context', tag: 'tag', titulo: 'title', conteudo: 'content',
    },
    importancias: { low: 'low', medium: 'medium', important: 'important', mandatory: 'mandatory' },
    perfis: { reader: 'reader', builder: 'builder', maintainer: 'maintainer', architect: 'architect', leadership: 'leadership' },
    dadoPrivado: (campo, linha, tipo) => `Warning: possible private data in ${campo}, line ${linha}: ${tipo}.`,
    tiposDeDado: { home: 'home folder path', email: 'email address', hostname: 'machine name', 'lista-local': 'term from your local list' },
    listaRecusada: 'Warning: the local list of private terms could not be read, and its terms may not have been searched for.',
    invisiveis: (n) => `Warning: ${n} ${n === 1 ? 'invisible or control character is' : 'invisible or control characters are'} ` +
      'shown above as a code, in the form <U+XXXX>.',
    catalogoGuardado: (quando) => `The catalog is the one saved on this machine, read on ${quando}.`,
    perfilGuardado: (quando) => `The profile is the one saved on this machine, checked on ${quando}.`,
    perguntaNoTerminal: (enviar, tirar) => `Type \`${enviar}\` to approve this memory or \`${tirar}\` to leave it out. ` +
      'Any other answer stops the batch, and no memory is sent.',
    perguntaNoDialogo: (enviar, tirar) => `\`${enviar}\` approves, \`${tirar}\` leaves out. ` +
      'Decline or cancel, and nothing is sent.',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDaMarcacao>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDaMarcacao = (locale: Locale = localeAtivo()): TextosDaMarcacao => TEXTOS[locale];
