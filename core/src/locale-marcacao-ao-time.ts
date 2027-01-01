/**
 * RM-121 F4: os textos da marcação de memória do time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Id, tenant, time, valor do contrato e as respostas `enviar` e `tirar` são dados e saem iguais nas duas línguas.
 */
import type { Padrao } from './dado-privado';
import { Locale, localeAtivo } from './locale';
import type { Candidata } from './team-candidates';
import type { Importancia, PerfilDoTime } from './team-memory-contract';

const IMPORTANCIAS_PT: Record<Importancia, string> = { low: 'baixa', medium: 'média', important: 'importante', mandatory: 'obrigatória' };
const PERFIS_PT: Record<PerfilDoTime, string> = {
  reader: 'leitor', builder: 'builder', maintainer: 'mantenedor', architect: 'arquiteto', leadership: 'liderança',
};
const TIPOS_DE_DADO_PT: Record<Padrao, string> = {
  home: 'caminho de pasta pessoal', email: 'e-mail', hostname: 'nome de máquina', 'lista-local': 'termo da sua lista local',
};
const TIPOS_DE_CANDIDATA_PT: Record<Candidata['tipo'], string> = { decisao: 'decisão', 'decisao-fechada': 'decisão fechada', licao: 'lição' };

/** Uma memória da pasta de rascunhos: sem confirmação, confirmada sem recibo, enviada ou com o arquivo danificado. */
export type EstadoDaMemoria = 'rascunho' | 'incerta' | 'enviada' | 'ilegivel';
const ESTADOS_PT: Record<EstadoDaMemoria, string> = {
  rascunho: 'rascunho', incerta: 'já confirmada, pode ter sido enviada', enviada: 'enviada', ilegivel: 'não pode ser lida',
};

const PT = {
  /** O conteúdo que uma decisão registrada sugere. O builder pode mudá-lo antes de confirmar. */
  conteudoDaDecisao: (decidido: string, porque: string, comoMudar: string) =>
    `${decidido}\n\nPor quê: ${porque}\nComo mudar: ${comoMudar}`,
  /** O texto que o builder lê antes de confirmar, no terminal e no diálogo. */
  previa: {
    posicao: (atual: number, total: number) => `Memória ${atual} de ${total}`,
    paraRevisao: (time: string, tenant: string) => `Vai para a revisão do time ${time}, no tenant ${tenant}`,
    gravadaDireto: (time: string, tenant: string) => `Vale assim que chegar ao time ${time}, no tenant ${tenant}`,
    quemLe: (tenant: string) => `Quem lê na organização ${tenant}:`,
    antesDaRevisao: 'antes da aprovação: autor, Arquiteto, Liderança e quem opera a instância',
    conteudoDepois: (time: string) => `depois dela, leem o conteúdo os membros ativos de ${time}`,
    indiceDepois: 'depois dela, todos veem título, contexto, tags, importância e time',
    conteudoDaDireta: (time: string) => `depois de chegar, leem o conteúdo os membros ativos de ${time}`,
    indiceDaDireta: 'depois de chegar, todos veem título, contexto, tags, importância e time',
    /** O PR de uma memória obrigatória. Os campos são os de `documentoDoPr`. */
    pr: {
      quando: 'Quando a instância receber a memória, será aberto um PR:',
      repositorio: 'repositório', conta: 'conta', campos: 'campos',
      osCampos: 'tenant, time, título, importância, contexto, tags e hash do envio',
      seRecusada: 'se ela for recusada, quem lê o repositório continua vendo esses campos',
    },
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
    /** Só na obrigatória. O rótulo é um dos que `enderecosDaDocumentacao` procura. */
    semDocumentacao: 'Aviso: esta memória obrigatória não cita documentação. Para citar, ponha no conteúdo uma linha na forma ' +
      'Documentação: https://...',
    catalogoGuardado: (quando: string) => `O catálogo é o guardado nesta máquina, lido em ${quando}.`,
    perfilGuardado: (quando: string) => `O perfil é o guardado nesta máquina, conferido em ${quando}.`,
    /** A pergunta da memória que vai para a revisão e a da que vale assim que chega. No diálogo, cada uma cabe em 79 colunas. */
    perguntas: {
      revisao: {
        terminal: (enviar: string, tirar: string) => `Digite \`${enviar}\` para mandar esta memória para a aprovação de Arquiteto ou Liderança, ` +
          `ou \`${tirar}\` para deixá-la fora. Qualquer outra resposta interrompe o lote, e nenhuma memória é enviada.`,
        dialogo: (enviar: string, tirar: string) => `Só \`${enviar}\` manda para Arquiteto ou Liderança aprovar; \`${tirar}\` deixa fora.`,
      },
      direta: {
        terminal: (enviar: string, tirar: string) => `Digite \`${enviar}\` para enviar esta memória ao time ou \`${tirar}\` para deixá-la fora. ` +
          'Qualquer outra resposta interrompe o lote, e nenhuma memória é enviada.',
        dialogo: (enviar: string, tirar: string) => `\`${enviar}\` envia e \`${tirar}\` deixa fora. Se recusar ou cancelar, nada é enviado.`,
      },
    },
  },
  /** O diálogo do host. A mensagem dele é a prévia. */
  dialogo: { campo: 'O que fazer com esta memória' },
  /** As próximas ações que mudam quando a recusa sai de uma ferramenta MCP. */
  mcp: { escolherDestino: 'diga qual com os campos `tenantId` e `timeId`' },
  /** As respostas de `ork memory time` para a marcação. */
  cli: {
    catalogo: (n: number, destino: string, quando: string) => `${n} ${n === 1 ? 'item' : 'itens'} no catálogo do ${destino}, lido em ${quando}`,
    candidatas: (n: number) => `${n} ${n === 1 ? 'candidata' : 'candidatas'}. Para marcar uma, use \`ork memory time marcar --candidata ID\`; para tirar da lista, \`ork memory time candidatas --dispensar ID\`.`,
    semCandidatas: 'Nenhuma candidata. Sem dizer a thread, só entram as dos últimos 7 dias.',
    tiposDeCandidata: TIPOS_DE_CANDIDATA_PT,
    dispensada: (id: string) => `Dispensada: ${id}. Ela não volta à lista.`,
    memorias: (n: number) => `${n} ${n === 1 ? 'memória' : 'memórias'}`,
    semRascunhos: 'Nenhum rascunho.',
    estados: ESTADOS_PT,
    marcada: (id: string, destino: string) => `Rascunho gravado: ${id}, para o ${destino}.`,
    depoisDeMarcar: (id: string) => `Nada foi enviado. Veja a prévia com \`ork memory time previa ${id}\` e envie com \`ork memory time confirmar ${id}\`.`,
    naFila: (id: string, requestId: string) => `Na fila: ${id} (envio ${requestId}).`,
    tirada: (id: string) => `Fora do envio: ${id}. Ela continua rascunho.`,
    pendente: (id: string) => `Não entrou na fila: ${id}. Ela continua rascunho; confirme de novo para enviar.`,
    loteInterrompido: (erro: string) => `a gravação parou no meio do lote: ${erro}`,
    apagado: (id: string) => `Apagado: ${id}.`,
    candidataNaoVolta: 'A candidata deste rascunho não volta à lista.',
    apagarSemConfirmar: 'nada foi apagado; repita com `--confirmar` para apagar o rascunho',
    apagarIncerto: 'esta memória pode já ter sido enviada, e apagar o rascunho não a tira da instância',
    segredo: (campo: string, linha: number, tipo: string) => `${campo}, linha ${linha}: ${tipo}`,
    memoria: (id: string) => `Memória: ${id}`,
    itensDoHandoff: 'Itens do handoff:',
  },
};

export type TextosDaMarcacao = typeof PT;

const EN: TextosDaMarcacao = {
  conteudoDaDecisao: (decidido, porque, comoMudar) => `${decidido}\n\nWhy: ${porque}\nHow to change it: ${comoMudar}`,
  previa: {
    posicao: (atual, total) => `Memory ${atual} of ${total}`,
    paraRevisao: (time, tenant) => `Goes to the review of team ${time}, in tenant ${tenant}`,
    gravadaDireto: (time, tenant) => `Takes effect as soon as it reaches team ${time}, in tenant ${tenant}`,
    quemLe: (tenant) => `Who can read it in organization ${tenant}:`,
    antesDaRevisao: 'before approval: author, Architect, Leadership and the instance operator',
    conteudoDepois: (time) => `after it, the content is read by active members of ${time}`,
    indiceDepois: 'after it, everyone sees title, context, tags, importance and team',
    conteudoDaDireta: (time) => `after it arrives, the content is read by active members of ${time}`,
    indiceDaDireta: 'after it arrives, everyone sees title, context, tags, importance and team',
    pr: {
      quando: 'Once the instance receives the memory, a PR will be opened:',
      repositorio: 'repository', conta: 'account', campos: 'fields',
      osCampos: 'tenant, team, title, importance, context, tags and submission hash',
      seRecusada: 'if it is refused, whoever reads the repository still sees these fields',
    },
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
    semDocumentacao: 'Warning: this mandatory memory cites no documentation. To cite it, add a line to the content in the form ' +
      'Documentation: https://...',
    catalogoGuardado: (quando) => `The catalog is the one saved on this machine, read on ${quando}.`,
    perfilGuardado: (quando) => `The profile is the one saved on this machine, checked on ${quando}.`,
    perguntas: {
      revisao: {
        terminal: (enviar, tirar) => `Type \`${enviar}\` to send this memory for approval by an Architect or Leadership, ` +
          `or \`${tirar}\` to leave it out. Any other answer stops the batch, and no memory is sent.`,
        dialogo: (enviar, tirar) => `Only \`${enviar}\` sends it for Architect or Leadership approval; \`${tirar}\` does not.`,
      },
      direta: {
        terminal: (enviar, tirar) => `Type \`${enviar}\` to send this memory to the team or \`${tirar}\` to leave it out. ` +
          'Any other answer stops the batch, and no memory is sent.',
        dialogo: (enviar, tirar) => `\`${enviar}\` sends, \`${tirar}\` leaves out. Decline or cancel, and nothing is sent.`,
      },
    },
  },
  dialogo: { campo: 'What to do with this memory' },
  mcp: { escolherDestino: 'pick one with the fields `tenantId` and `timeId`' },
  cli: {
    catalogo: (n, destino, quando) => `${n} ${n === 1 ? 'item' : 'items'} in the catalog of ${destino}, read on ${quando}`,
    candidatas: (n) => `${n} ${n === 1 ? 'candidate' : 'candidates'}. To mark one, use \`ork memory time marcar --candidata ID\`; to take it off the list, \`ork memory time candidatas --dispensar ID\`.`,
    semCandidatas: 'No candidates. Without a thread, only the ones from the last 7 days are listed.',
    tiposDeCandidata: { decisao: 'decision', 'decisao-fechada': 'locked decision', licao: 'lesson' },
    dispensada: (id) => `Dismissed: ${id}. It does not come back to the list.`,
    memorias: (n) => `${n} ${n === 1 ? 'memory' : 'memories'}`,
    semRascunhos: 'No drafts.',
    estados: { rascunho: 'draft', incerta: 'already confirmed, may have been sent', enviada: 'sent', ilegivel: 'cannot be read' },
    marcada: (id, destino) => `Draft saved: ${id}, for ${destino}.`,
    depoisDeMarcar: (id) => `Nothing was sent. Read the preview with \`ork memory time previa ${id}\` and send it with \`ork memory time confirmar ${id}\`.`,
    naFila: (id, requestId) => `In the queue: ${id} (submission ${requestId}).`,
    tirada: (id) => `Left out: ${id}. It is still a draft.`,
    pendente: (id) => `Did not enter the queue: ${id}. It is still a draft; confirm it again to send it.`,
    loteInterrompido: (erro) => `writing stopped in the middle of the batch: ${erro}`,
    apagado: (id) => `Deleted: ${id}.`,
    candidataNaoVolta: 'The candidate of this draft does not come back to the list.',
    apagarSemConfirmar: 'nothing was deleted; repeat with `--confirmar` to delete the draft',
    apagarIncerto: 'this memory may have been sent already, and deleting the draft does not remove it from the instance',
    segredo: (campo, linha, tipo) => `${campo}, line ${linha}: ${tipo}`,
    memoria: (id) => `Memory: ${id}`,
    itensDoHandoff: 'Handoff items:',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDaMarcacao>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDaMarcacao = (locale: Locale = localeAtivo()): TextosDaMarcacao => TEXTOS[locale];
