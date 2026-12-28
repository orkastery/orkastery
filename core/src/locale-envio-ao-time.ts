/**
 * RM-121 F3: os textos do envio de memória ao time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Tenant, time, motivo e nome de comando são dados e saem iguais nas duas línguas. Nenhum texto leva título, conteúdo
 * nem conexão.
 */
import { Locale, localeAtivo } from './locale';
import type { MotivoDaEntrega } from './team-delivery';
import type { MotivoDoDestino } from './team-destination';
import type { MotivoDaChave } from './team-identity-machine';
import type { MotivoDaPublicacao, PreviaDaPublicacao } from './team-identity-publication';
import type { MotivoDoCadastro } from './team-identity-registration';
import type { MotivoDaFila } from './team-queue';
import type { MotivoDoTransporte } from './team-transport';

/** Os motivos criados no `ork`. Um motivo novo num destes tipos sem texto aqui não compila. */
export type MotivoLocal = MotivoDoDestino | MotivoDaChave | MotivoDaFila | MotivoDaEntrega | MotivoDaPublicacao |
  MotivoDoCadastro | MotivoDoTransporte | 'memory.identity.text-invalid' | 'memory.usage.invalid';
/** Motivos da referência em que a próxima ação é conhecida. Os outros usam o texto de `daInstancia`. */
type MotivoComAcaoPropria = 'memory.configuration.missing' | 'memory.query.invalid' | 'memory.identity.machine-unknown';

export interface TextoDoMotivo { mensagem: string; acao: string }

/** O que `fila` mostra de um item, já com as datas escritas para a pessoa. */
export interface LinhaDoItem {
  requestId: string; destino: string | null; criado: string | null; tentativas: number; motivo: string | null;
  /** Nula quando não há próxima tentativa marcada. */
  proxima: string | null; esperaBuilder: boolean; incerta: boolean;
}

const CORRECAO_DA_FILA_PT = 'na pasta do usuário do `ork`, `time`, `time/fila` e `time/estado` precisam ser pastas suas, em 0700 e sem link simbólico';
const CORRECAO_DA_FILA_EN = 'in the `ork` user folder, `time`, `time/fila` and `time/estado` must be folders you own, with mode 0700 and no symbolic link';

const MOTIVOS_PT: Record<MotivoLocal | MotivoComAcaoPropria, TextoDoMotivo> = {
  'memory.usage.invalid': { mensagem: 'os argumentos não são os deste comando', acao: 'confira o uso e repita; nada foi feito' },
  'memory.destination.missing': { mensagem: 'este time não tem destino configurado nesta máquina',
    acao: 'rode `ork memory time configurar` com a inscrição, o tenant, o time e o nome do segredo' },
  'memory.destination.ambiguous': { mensagem: 'há mais de um destino configurado', acao: 'diga qual com `--tenant` e, no `conferir`, também com `--time`' },
  'memory.destination.invalid': { mensagem: 'o destino ou o arquivo `time-destinos.json` não está no formato aceito',
    acao: 'confira os identificadores e o nome do segredo; o `orkmind` precisa ser o caminho absoluto de um executável, e o arquivo, seu, em 0600 e sem link simbólico' },
  'memory.identity.enrollment-missing': { mensagem: 'a inscrição na rede da empresa não está ativa nesta máquina',
    acao: 'confira com `ork network empresa status`; se faltar o aceite, rode `ork network empresa aceitar`' },
  'memory.identity.host-mismatch': { mensagem: 'a conta da inscrição é de outra forja ou de outro host, e não os do repositório da rede',
    acao: 'peça à administração da rede uma inscrição com a conta da mesma forja' },
  'memory.identity.key-missing': { mensagem: 'esta máquina ainda não tem chave', acao: 'rode `ork memory time declarar`' },
  'memory.identity.key-invalid': { mensagem: 'a chave desta máquina está danificada, ou o arquivo tem outro dono ou outra permissão',
    acao: 'na pasta do usuário do `ork`, `time/maquina.key` precisa ser seu, em 0600, numa pasta em 0700; se o conteúdo estiver danificado, rode `ork memory time declarar --nova-chave` e peça outro cadastro' },
  'memory.identity.text-invalid': { mensagem: 'há um caractere que o contrato não aceita: U+0000 ou metade de um par', acao: 'remova o caractere e repita' },
  'memory.identity.profile-missing': { mensagem: 'o seu perfil neste time ainda não foi conferido', acao: 'rode `ork memory time conferir` e repita' },
  'memory.identity.machine-unknown': { mensagem: 'a instância ainda não conhece esta máquina',
    acao: 'publique a declaração com `ork memory time declarar` e peça o cadastro ao operador do time' },
  'memory.configuration.missing': { mensagem: 'a conexão do time não pôde ser lida',
    acao: 'confira o arquivo do segredo em `~/.orkastery/segredos/`: seu, em 0600 e com uma linha só' },
  'memory.query.invalid': { mensagem: 'o `orkmind` desta máquina ainda não atende o pedido do time', acao: 'atualize o `orkmind` e repita' },
  'memory.queue.too-large': { mensagem: 'o pedido passa de 262.144 bytes', acao: 'reduza o conteúdo da memória e envie de novo' },
  'memory.queue.busy': { mensagem: 'outra entrega está em andamento', acao: 'espere ela terminar e repita; nada mudou' },
  'memory.queue.insecure': { mensagem: 'a pasta da fila não é só sua', acao: CORRECAO_DA_FILA_PT },
  'memory.queue.item-missing': { mensagem: 'não há envio com este `request_id` na fila', acao: 'veja os que estão nela com `ork memory time fila`' },
  'memory.queue.item-unreadable': { mensagem: 'este envio não pode ser lido', acao: 'ele só sai com `ork memory time descartar <request_id> --confirmar`' },
  'memory.queue.item-uncertain': { mensagem: 'a instância pode já ter recebido este envio',
    acao: 'use `ork memory time reenviar`, que manda os mesmos bytes e não duplica a memória, ou `descartar`; se a chave foi trocada depois da tentativa, a instância ainda precisa do cadastro da máquina antiga' },
  'memory.queue.item-not-refused': { mensagem: 'a última resposta deste envio não foi uma recusa da instância', acao: 'mande os mesmos bytes de novo com `ork memory time reenviar`' },
  'memory.publication.dispatched-session': { mensagem: 'uma sessão despachada não publica a declaração nem troca a chave', acao: 'rode o comando você mesmo, num terminal' },
  'memory.publication.terminal-required': { mensagem: 'este comando pede confirmação, e a entrada não é um terminal', acao: 'rode o comando num terminal, sem redirecionar a entrada' },
  'memory.publication.unconfirmed': { mensagem: 'a confirmação não foi digitada', acao: 'repita o comando e digite a palavra pedida' },
  'memory.publication.account-mismatch': { mensagem: 'a conta com login na forja não é a da inscrição', acao: 'entre na forja com a conta da inscrição e repita; nada foi publicado' },
  'memory.publication.issue-missing': { mensagem: 'a issue não existe no repositório da rede, ou as issues dele estão desligadas',
    acao: 'confira o número. No GitHub, `ork network empresa criar` cria o repositório com as issues desligadas: peça a quem administra a rede que as ligue e abra uma issue para as declarações. Nada foi publicado, e a chave não mudou' },
  'memory.publication.uncertain': { mensagem: 'a forja não confirmou o comentário', acao: 'olhe a issue antes de repetir: o comentário pode já estar lá' },
  'memory.registration.repository-mismatch': { mensagem: 'a URL não é de um comentário de issue no repositório da rede', acao: 'peça a URL do comentário que `ork memory time declarar --issue` escreveu' },
  'memory.registration.repository-public': { mensagem: 'o repositório da rede não é privado', acao: 'torne o repositório privado na forja e repita' },
  'memory.registration.comment-missing': { mensagem: 'a forja não achou o comentário', acao: 'confira a URL e se a sua conta tem acesso ao repositório' },
  'memory.registration.comment-edited': { mensagem: 'o comentário foi editado', acao: 'peça ao builder outro comentário, sem edição' },
  'memory.registration.author-mismatch': { mensagem: 'quem escreveu o comentário não é a pessoa da declaração', acao: 'peça ao builder que publique com a própria conta' },
  'memory.registration.body-invalid': { mensagem: 'o comentário não é só a declaração', acao: 'peça ao builder outro comentário, com o texto de `ork memory time declarar` sem espaço nem linha a mais' },
  'memory.registration.signature-invalid': { mensagem: 'a assinatura da declaração não confere', acao: 'não cadastre esta máquina; peça ao builder outra declaração' },
  'memory.transport.unavailable': { mensagem: 'o `orkmind` não foi encontrado ou não abriu', acao: 'instale o `orkmind` ou informe o caminho com `ork memory time configurar --orkmind`' },
  'memory.transport.timeout': { mensagem: 'o `orkmind` não respondeu no prazo', acao: 'confira a rede até a instância e repita' },
  'memory.transport.invalid': { mensagem: 'a resposta do `orkmind` está fora do formato', acao: 'atualize o `orkmind` desta máquina e repita' },
  'memory.transport.mismatch': { mensagem: 'a resposta do `orkmind` é de outro pedido', acao: 'atualize o `orkmind` desta máquina e repita' },
  'memory.transport.secret': { mensagem: 'a resposta do `orkmind` trazia parte da conexão e foi descartada', acao: 'atualize o `orkmind` e avise o operador do time' },
};

const PT = {
  acao: 'Ação',
  aviso: 'Aviso',
  motivos: MOTIVOS_PT,
  /** Recusa da instância sem texto próprio. */
  daInstancia: {
    mensagem: 'a instância recusou o pedido',
    tentaDeNovo: 'o envio continua na fila e será repetido; se a recusa continuar, fale com o operador do time',
    esperaBuilder: 'o envio espera você: use `ork memory time reenviar`, `refazer` ou `descartar`',
    semEnvio: 'peça ao operador do time que confira o cadastro da pessoa e da máquina',
  },
  uso: {
    prefixo: 'uso',
    configurar: 'ork memory time configurar --inscricao ID --tenant T --time ID --segredo NOME [--orkmind CAMINHO] [--json]',
    declarar: 'ork memory time declarar [--tenant T] [--issue N] [--nova-chave] [--json]',
    cadastro: 'ork memory time cadastro --comentario URL [--inscricao ID] [--json]',
    conferir: 'ork memory time conferir [--tenant T] [--time ID] [--json]',
    fila: 'ork memory time fila [--json]',
    reenviar: 'ork memory time reenviar <request_id> | --todos [--json]',
    refazer: 'ork memory time refazer <request_id> [--json]',
    descartar: 'ork memory time descartar <request_id> --confirmar [--json]',
    entregar: 'ork memory time entregar [--silencioso] [--json]',
  },
  cli: {
    destinoGravado: (timeId: string, tenantId: string) => `Destino gravado: time ${timeId} (tenant ${tenantId}).`,
    depoisDeConfigurar: 'Agora declare esta máquina com `ork memory time declarar`.',
    colarDeclaracao: 'Cole o texto acima, sozinho e sem mudanças, num comentário de issue do repositório privado da rede, ou publique com `--issue N`.',
    declaracaoPublicada: 'Passe o endereço acima ao operador do time. Ele roda `ork memory time cadastro --comentario URL`.',
    perguntaDaTroca: (palavra: string) => 'A chave desta máquina será trocada. Cada instância do time vai precisar de outro cadastro. Se a chave ' +
      `atual ainda não foi cadastrada, os envios já assinados só saem depois de \`ork memory time refazer\`. ` +
      `O envio que a instância pode já ter recebido não aceita \`refazer\`: ele precisa do cadastro da chave atual.\nDigite ${palavra} para trocar: `,
    perguntaDaPublicacao: (p: Omit<PreviaDaPublicacao, 'forja'>, palavra: string) => `Este comentário será publicado em ${p.host}/${p.repositorio}, ` +
      `na issue ${p.issue}, com a conta ${p.conta.login} (${p.conta.id}):\n\n${p.corpo}\n\nDigite ${palavra} para publicar: `,
    identidade: (timeId: string, tenantId: string) => `A instância do time ${timeId} (tenant ${tenantId}) reconhece esta máquina.`,
    pessoa: (personId: string) => `  pessoa   ${personId}`,
    maquina: (machineId: string) => `  máquina  ${machineId}`,
    perfil: (perfil: string) => `  perfil   ${perfil}`,
    filaVazia: 'Fila vazia.',
    itens: (n: number) => `${n} ${n === 1 ? 'envio' : 'envios'} na fila`,
    item: (i: LinhaDoItem) => i.destino === null ? `${i.requestId}  não pode ser lido (${i.motivo})`
      : `${i.requestId}  ${i.destino}, criado em ${i.criado}\n  ` + [
        i.tentativas === 0 ? 'nenhuma tentativa' : `${i.tentativas} ${i.tentativas === 1 ? 'tentativa' : 'tentativas'}`,
        ...(i.motivo ? [`último motivo: ${i.motivo}`] : []),
        i.esperaBuilder ? 'espera o builder' : i.proxima ? `próxima tentativa em ${i.proxima}` : 'pronto para sair',
        ...(i.incerta ? ['a instância pode já ter recebido'] : []),
      ].join('; '),
    enviado: (requestId: string, resultado: string) => `Enviado: ${requestId} (${resultado}).`,
    naoEnviado: (requestId: string, motivo: string) => `Não enviado: ${requestId} (${motivo}).`,
    rodada: (enviados: number, falhas: number, semEnvio: number) => `${enviados} ${enviados === 1 ? 'enviado' : 'enviados'}, ${falhas} com falha, ` +
      `${semEnvio} sem tentativa nesta rodada.`,
    entregaOcupada: 'Outra entrega está em andamento. Nada foi feito.',
    refeito: (antigo: string, novo: string) => `Refeito: ${antigo} saiu da fila, e ${novo} entrou no lugar.`,
    entregaIniciada: 'A entrega começou em segundo plano.',
    entregaNaoIniciada: 'A entrega não começou sozinha. Para enviar agora, rode `ork memory time entregar`.',
    descartado: (requestId: string) => `Descartado: ${requestId}.`,
    descarteSemConfirmar: 'nada foi descartado; repita com `--confirmar` para tirar o envio da fila',
    descarteIncerto: 'a instância pode já ter recebido este envio, e descartar não o apaga de lá',
  },
  /** O check `fila do time` do `ork doctor`. */
  doctor: {
    destino: (timeId: string, tenantId: string) => `time ${timeId} (tenant ${tenantId})`,
    vazia: 'fila vazia',
    itens: (n: number) => `${n} ${n === 1 ? 'envio' : 'envios'} na fila`,
    maisAntigo: (quando: string, idade: string) => `o mais antigo é de ${quando} (há ${idade})`,
    esperamBuilder: (n: number) => n === 0 ? 'nenhum espera o builder' : `${n} ${n === 1 ? 'espera' : 'esperam'} o builder`,
    ultimoMotivo: (motivo: string) => `último motivo: ${motivo}`,
    semMotivo: 'nenhuma falha registrada',
    semDestino: 'destino não configurado nesta máquina',
    ilegiveis: (n: number) => `${n} ${n === 1 ? 'envio que não pode ser lido' : 'envios que não podem ser lidos'} (memory.queue.item-unreadable)`,
    filaRecusada: (motivo: string) => `a fila não pôde ser lida: ${motivo}`,
    destinosRecusados: (motivo: string) => `o arquivo de destinos não pôde ser lido: ${motivo}`,
    correcaoEnviar: '`ork memory time fila` mostra cada envio, e `ork memory time reenviar --todos` envia agora',
    correcaoBuilder: 'veja os envios com `ork memory time fila` e escolha, para cada um que espera, `ork memory time reenviar`, `refazer` ou `descartar`',
    correcaoAtualizar: 'atualize o `orkmind` desta máquina, porque ele ainda não atende o pedido do time, e rode `ork memory time reenviar --todos`',
    correcaoDestino: 'configure o destino com `ork memory time configurar`; os envios continuam na fila até lá',
    correcaoIlegiveis: 'veja os `request_id` com `ork memory time fila`; eles só saem com `ork memory time descartar <request_id> --confirmar`',
    correcaoFila: CORRECAO_DA_FILA_PT,
    correcaoDestinos: 'na pasta do usuário do `ork`, `time-destinos.json` precisa ser um arquivo seu, em 0600 e sem link simbólico; ' +
      'corrija ou remova o arquivo e rode `ork memory time configurar`',
  },
};

export type TextosDoEnvio = typeof PT;

const MOTIVOS_EN: TextosDoEnvio['motivos'] = {
  'memory.usage.invalid': { mensagem: 'these are not the arguments of this command', acao: 'check the usage and try again; nothing was done' },
  'memory.destination.missing': { mensagem: 'this team has no destination configured on this machine',
    acao: 'run `ork memory time configurar` with the enrollment, the tenant, the team and the name of the secret' },
  'memory.destination.ambiguous': { mensagem: 'there is more than one destination configured', acao: 'pick one with `--tenant` and, in `conferir`, also with `--time`' },
  'memory.destination.invalid': { mensagem: 'the destination or the `time-destinos.json` file is not in the accepted format',
    acao: 'check the identifiers and the name of the secret; `orkmind` must be the absolute path of an executable, and the file must be yours, with mode 0600 and no symbolic link' },
  'memory.identity.enrollment-missing': { mensagem: 'the company network enrollment is not active on this machine',
    acao: 'check it with `ork network empresa status`; if it was not accepted yet, run `ork network empresa aceitar`' },
  'memory.identity.host-mismatch': { mensagem: 'the enrollment account belongs to another forge or host, not to those of the network repository',
    acao: 'ask the network administrators for an enrollment with an account on the same forge' },
  'memory.identity.key-missing': { mensagem: 'this machine has no key yet', acao: 'run `ork memory time declarar`' },
  'memory.identity.key-invalid': { mensagem: 'the key of this machine is damaged, or the file has another owner or mode',
    acao: 'in the `ork` user folder, `time/maquina.key` must be yours, with mode 0600, in a folder with mode 0700; if the content is damaged, run `ork memory time declarar --nova-chave` and ask for a new registration' },
  'memory.identity.text-invalid': { mensagem: 'there is a character the contract does not accept: U+0000 or half of a pair', acao: 'remove the character and try again' },
  'memory.identity.profile-missing': { mensagem: 'your profile in this team was not checked yet', acao: 'run `ork memory time conferir` and try again' },
  'memory.identity.machine-unknown': { mensagem: 'the instance does not know this machine yet',
    acao: 'publish the declaration with `ork memory time declarar` and ask the team operator to register it' },
  'memory.configuration.missing': { mensagem: 'the team connection could not be read',
    acao: 'check the secret file in `~/.orkastery/segredos/`: yours, with mode 0600 and a single line' },
  'memory.query.invalid': { mensagem: 'the `orkmind` on this machine does not handle the team request yet', acao: 'update `orkmind` and try again' },
  'memory.queue.too-large': { mensagem: 'the request is larger than 262,144 bytes', acao: 'shorten the memory content and send it again' },
  'memory.queue.busy': { mensagem: 'another delivery is in progress', acao: 'wait for it to finish and try again; nothing changed' },
  'memory.queue.insecure': { mensagem: 'the queue folder is not only yours', acao: CORRECAO_DA_FILA_EN },
  'memory.queue.item-missing': { mensagem: 'the queue has no submission with this `request_id`', acao: 'list the ones it has with `ork memory time fila`' },
  'memory.queue.item-unreadable': { mensagem: 'this submission cannot be read', acao: 'it only leaves with `ork memory time descartar <request_id> --confirmar`' },
  'memory.queue.item-uncertain': { mensagem: 'the instance may already have this submission',
    acao: 'use `ork memory time reenviar`, which sends the same bytes and does not duplicate the memory, or `descartar`; if the key was replaced after the attempt, the instance still needs the registration of the old machine' },
  'memory.queue.item-not-refused': { mensagem: 'the last answer to this submission was not a refusal by the instance', acao: 'send the same bytes again with `ork memory time reenviar`' },
  'memory.publication.dispatched-session': { mensagem: 'a dispatched session does not publish the declaration or replace the key', acao: 'run the command yourself, in a terminal' },
  'memory.publication.terminal-required': { mensagem: 'this command asks for confirmation, and the input is not a terminal', acao: 'run the command in a terminal, without redirecting the input' },
  'memory.publication.unconfirmed': { mensagem: 'the confirmation was not typed', acao: 'run the command again and type the requested word' },
  'memory.publication.account-mismatch': { mensagem: 'the account logged in to the forge is not the enrollment account', acao: 'log in to the forge with the enrollment account and try again; nothing was published' },
  'memory.publication.issue-missing': { mensagem: 'the issue does not exist in the network repository, or issues are turned off there',
    acao: 'check the number. On GitHub, `ork network empresa criar` creates the repository with issues turned off: ask whoever administers the network to turn them on and open an issue for the declarations. Nothing was published, and the key did not change' },
  'memory.publication.uncertain': { mensagem: 'the forge did not confirm the comment', acao: 'look at the issue before trying again: the comment may already be there' },
  'memory.registration.repository-mismatch': { mensagem: 'the URL is not of an issue comment in the network repository', acao: 'ask for the URL of the comment that `ork memory time declarar --issue` wrote' },
  'memory.registration.repository-public': { mensagem: 'the network repository is not private', acao: 'make the repository private on the forge and try again' },
  'memory.registration.comment-missing': { mensagem: 'the forge did not find the comment', acao: 'check the URL and whether your account can access the repository' },
  'memory.registration.comment-edited': { mensagem: 'the comment was edited', acao: 'ask the builder for another comment, without edits' },
  'memory.registration.author-mismatch': { mensagem: 'the author of the comment is not the person in the declaration', acao: 'ask the builder to publish it with their own account' },
  'memory.registration.body-invalid': { mensagem: 'the comment is not just the declaration', acao: 'ask the builder for another comment, with the text of `ork memory time declarar` and no extra space or line' },
  'memory.registration.signature-invalid': { mensagem: 'the signature of the declaration does not match', acao: 'do not register this machine; ask the builder for another declaration' },
  'memory.transport.unavailable': { mensagem: '`orkmind` was not found or did not start', acao: 'install `orkmind` or give its path with `ork memory time configurar --orkmind`' },
  'memory.transport.timeout': { mensagem: '`orkmind` did not answer in time', acao: 'check the network path to the instance and try again' },
  'memory.transport.invalid': { mensagem: 'the answer from `orkmind` is not in the expected format', acao: 'update `orkmind` on this machine and try again' },
  'memory.transport.mismatch': { mensagem: 'the answer from `orkmind` belongs to another request', acao: 'update `orkmind` on this machine and try again' },
  'memory.transport.secret': { mensagem: 'the answer from `orkmind` carried part of the connection and was discarded', acao: 'update `orkmind` and tell the team operator' },
};

const EN: TextosDoEnvio = {
  acao: 'Action',
  aviso: 'Warning',
  motivos: MOTIVOS_EN,
  daInstancia: {
    mensagem: 'the instance refused the request',
    tentaDeNovo: 'the submission stays in the queue and will be sent again; if the refusal continues, talk to the team operator',
    esperaBuilder: 'the submission waits for you: use `ork memory time reenviar`, `refazer` or `descartar`',
    semEnvio: 'ask the team operator to check the registration of the person and of the machine',
  },
  uso: {
    prefixo: 'usage',
    configurar: 'ork memory time configurar --inscricao ID --tenant T --time ID --segredo NAME [--orkmind PATH] [--json]',
    declarar: 'ork memory time declarar [--tenant T] [--issue N] [--nova-chave] [--json]',
    cadastro: 'ork memory time cadastro --comentario URL [--inscricao ID] [--json]',
    conferir: 'ork memory time conferir [--tenant T] [--time ID] [--json]',
    fila: 'ork memory time fila [--json]',
    reenviar: 'ork memory time reenviar <request_id> | --todos [--json]',
    refazer: 'ork memory time refazer <request_id> [--json]',
    descartar: 'ork memory time descartar <request_id> --confirmar [--json]',
    entregar: 'ork memory time entregar [--silencioso] [--json]',
  },
  cli: {
    destinoGravado: (timeId, tenantId) => `Destination saved: team ${timeId} (tenant ${tenantId}).`,
    depoisDeConfigurar: 'Now declare this machine with `ork memory time declarar`.',
    colarDeclaracao: 'Paste the text above, alone and unchanged, in an issue comment of the private network repository, or publish it with `--issue N`.',
    declaracaoPublicada: 'Give the address above to the team operator, who runs `ork memory time cadastro --comentario URL`.',
    perguntaDaTroca: (palavra) => 'The key of this machine will be replaced. Every team instance will need a new registration. If the current ' +
      `key was not registered yet, the submissions already signed only leave after \`ork memory time refazer\`. ` +
      `A submission the instance may already have does not accept \`refazer\`: it needs the registration of the current key.\nType ${palavra} to replace it: `,
    perguntaDaPublicacao: (p, palavra) => `This comment will be published on ${p.host}/${p.repositorio}, ` +
      `issue ${p.issue}, with the account ${p.conta.login} (${p.conta.id}):\n\n${p.corpo}\n\nType ${palavra} to publish it: `,
    identidade: (timeId, tenantId) => `The instance of team ${timeId} (tenant ${tenantId}) recognizes this machine.`,
    pessoa: (personId) => `  person   ${personId}`,
    maquina: (machineId) => `  machine  ${machineId}`,
    perfil: (perfil) => `  profile  ${perfil}`,
    filaVazia: 'The queue is empty.',
    itens: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} in the queue`,
    item: (i) => i.destino === null ? `${i.requestId}  cannot be read (${i.motivo})`
      : `${i.requestId}  ${i.destino}, created at ${i.criado}\n  ` + [
        i.tentativas === 0 ? 'no attempt' : `${i.tentativas} ${i.tentativas === 1 ? 'attempt' : 'attempts'}`,
        ...(i.motivo ? [`last reason: ${i.motivo}`] : []),
        i.esperaBuilder ? 'waits for the builder' : i.proxima ? `next attempt at ${i.proxima}` : 'ready to leave',
        ...(i.incerta ? ['the instance may already have it'] : []),
      ].join('; '),
    enviado: (requestId, resultado) => `Sent: ${requestId} (${resultado}).`,
    naoEnviado: (requestId, motivo) => `Not sent: ${requestId} (${motivo}).`,
    rodada: (enviados, falhas, semEnvio) => `${enviados} sent, ${falhas} failed, ${semEnvio} not tried in this round.`,
    entregaOcupada: 'Another delivery is in progress. Nothing was done.',
    refeito: (antigo, novo) => `Redone: ${antigo} left the queue, and ${novo} took its place.`,
    entregaIniciada: 'The delivery started in the background.',
    entregaNaoIniciada: 'The delivery did not start by itself. To send it now, run `ork memory time entregar`.',
    descartado: (requestId) => `Discarded: ${requestId}.`,
    descarteSemConfirmar: 'nothing was discarded; repeat with `--confirmar` to take the submission out of the queue',
    descarteIncerto: 'the instance may already have this submission, and discarding it does not delete it there',
  },
  doctor: {
    destino: (timeId, tenantId) => `team ${timeId} (tenant ${tenantId})`,
    vazia: 'queue is empty',
    itens: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} in the queue`,
    maisAntigo: (quando, idade) => `the oldest is from ${quando} (${idade} ago)`,
    esperamBuilder: (n) => n === 0 ? 'none waits for the builder' : `${n} ${n === 1 ? 'waits' : 'wait'} for the builder`,
    ultimoMotivo: (motivo) => `last reason: ${motivo}`,
    semMotivo: 'no failure recorded',
    semDestino: 'destination not configured on this machine',
    ilegiveis: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} that cannot be read (memory.queue.item-unreadable)`,
    filaRecusada: (motivo) => `the queue could not be read: ${motivo}`,
    destinosRecusados: (motivo) => `the destinations file could not be read: ${motivo}`,
    correcaoEnviar: '`ork memory time fila` lists each submission, and `ork memory time reenviar --todos` sends them now',
    correcaoBuilder: 'list the submissions with `ork memory time fila` and pick, for each one that waits, `ork memory time reenviar`, `refazer` or `descartar`',
    correcaoAtualizar: 'update `orkmind` on this machine, because it does not handle the team request yet, and run `ork memory time reenviar --todos`',
    correcaoDestino: 'configure the destination with `ork memory time configurar`; the submissions stay in the queue until then',
    correcaoIlegiveis: 'find each `request_id` with `ork memory time fila`; they only leave with `ork memory time descartar <request_id> --confirmar`',
    correcaoFila: CORRECAO_DA_FILA_EN,
    correcaoDestinos: 'in the `ork` user folder, `time-destinos.json` must be a file you own, with mode 0600 and no symbolic link; ' +
      'fix or remove the file and run `ork memory time configurar`',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDoEnvio>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDoEnvio = (locale: Locale = localeAtivo()): TextosDoEnvio => TEXTOS[locale];
