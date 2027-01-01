/**
 * RM-121 F3, F4 e F5: os textos do envio de memória ao time, com o uso e os motivos de todas as ações de `ork memory time`.
 * Os motivos da leitura das obrigatórias (F6a) também ficam aqui.
 * O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Tenant, time, motivo e nome de comando são dados e saem iguais nas duas línguas. Nenhum texto leva título, conteúdo
 * nem conexão.
 */
import { Locale, localeAtivo } from './locale';
import type { MotivoDaCandidata } from './team-candidates';
import type { MotivoDoCatalogoDoTime } from './team-catalog';
import type { MotivoDaConfirmacao } from './team-confirmation';
import type { MotivoDaProva } from './team-confirmation-proof';
import type { MotivoDaEntrega } from './team-delivery';
import type { MotivoDoDestino } from './team-destination';
import type { MotivoDoRascunho } from './team-draft';
import type { MotivoDaChave } from './team-identity-machine';
import type { MotivoDaPublicacao, PreviaDaPublicacao } from './team-identity-publication';
import type { MotivoDoCadastro } from './team-identity-registration';
import type { MotivoDaLeitura } from './team-list';
import type { MotivoDoPr } from './team-mandatory-pr';
import type { MotivoDoCatalogo, MotivoDoRegistro } from './team-memory-contract';
import type { MotivoDaFila } from './team-queue';
import type { MotivoDaDecisao } from './team-review';
import type { MotivoDoTransporte } from './team-transport';

/** Os motivos criados no `ork`. Um motivo novo num destes tipos sem texto aqui não compila. */
export type MotivoLocal = MotivoDoDestino | MotivoDaChave | MotivoDaFila | MotivoDaEntrega | MotivoDaPublicacao |
  MotivoDoCadastro | MotivoDoTransporte | MotivoDoCatalogoDoTime | MotivoDoRascunho | MotivoDaCandidata | MotivoDaProva |
  MotivoDaConfirmacao | MotivoDoPr | MotivoDaDecisao | MotivoDaLeitura | 'memory.identity.text-invalid' | 'memory.usage.invalid';
/** Motivos da referência em que a próxima ação é conhecida. Os outros usam o texto de `daInstancia`. */
type MotivoComAcaoPropria = 'memory.configuration.missing' | 'memory.query.invalid' | 'memory.identity.machine-unknown';
/** As recusas da revisão, menos as do registro, e os dois motivos de `orkmind` ou instância de versão antiga. */
type MotivoDaRevisao =
  | 'memory.identity.operation-unsupported'
  | 'memory.instance.undeclared'
  | 'memory.identity.request-conflict'
  | 'memory.identity.author-mismatch'
  | 'memory.identity.profile-mismatch'
  | 'memory.access.profile-forbidden'
  | 'memory.review.request-unknown'
  | 'memory.review.already-decided'
  | 'memory.review.request-invalid'
  | 'memory.review.record-exists'
  | 'memory.review.merge-required'
  | 'memory.review.evidence-mismatch'
  | 'memory.member.unknown';
/** Motivos com texto próprio só para quem marca. Num item da fila, os do registro usam o de `registroNaFila`. */
export type MotivoNaMarcacao = MotivoDoRegistro | MotivoDoCatalogo | 'memory.catalog.too-large' | 'memory.identity.operation-unsupported';

export interface TextoDoMotivo { mensagem: string; acao: string }
type TextosPorMotivo = Record<MotivoLocal | MotivoComAcaoPropria | MotivoDaRevisao, TextoDoMotivo>;

/** O que `fila` mostra de um item, já com as datas escritas para a pessoa. */
export interface LinhaDoItem {
  requestId: string; destino: string | null; criado: string | null; tentativas: number; motivo: string | null;
  /** Nula quando não há próxima tentativa marcada. */
  proxima: string | null; esperaBuilder: boolean; incerta: boolean;
  /** A instância já tem a memória, e só falta o PR. */
  faltaPr?: boolean;
}

const CORRECAO_DA_FILA_PT = 'na pasta do usuário do `ork`, `time`, `time/fila`, `time/estado`, `time/pr` e `time/rascunhos` precisam ser pastas suas, em 0700 e sem link simbólico';
const CORRECAO_DA_FILA_EN = 'in the `ork` user folder, `time`, `time/fila`, `time/estado`, `time/pr` and `time/rascunhos` must be folders you own, with mode 0700 and no symbolic link';

const MOTIVOS_PT: TextosPorMotivo = {
  'memory.usage.invalid': { mensagem: 'os argumentos não são os deste comando', acao: 'confira o uso e repita; nada foi feito' },
  'memory.destination.missing': { mensagem: 'este time não tem destino configurado nesta máquina',
    acao: 'rode `ork memory time configurar` com a inscrição, o tenant, o time e o nome do segredo' },
  'memory.destination.ambiguous': { mensagem: 'há mais de um destino configurado', acao: 'diga qual com `--tenant` e, quando o comando aceita, também com `--time`' },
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
  'memory.queue.insecure': { mensagem: 'a pasta da fila ou a dos rascunhos não é só sua', acao: CORRECAO_DA_FILA_PT },
  'memory.queue.item-missing': { mensagem: 'não há envio com este `request_id` na fila', acao: 'veja os que estão nela com `ork memory time fila`' },
  'memory.queue.item-unreadable': { mensagem: 'este envio não pode ser lido', acao: 'ele só sai com `ork memory time descartar <request_id> --confirmar`' },
  'memory.queue.item-uncertain': { mensagem: 'a instância pode já ter recebido este envio',
    acao: 'use `ork memory time reenviar`, que manda os mesmos bytes e não duplica a memória, ou `descartar`; se a chave foi trocada depois da tentativa, a instância ainda precisa do cadastro da máquina antiga' },
  'memory.queue.item-not-refused': { mensagem: 'a última resposta deste envio não foi uma recusa da instância', acao: 'mande os mesmos bytes de novo com `ork memory time reenviar`' },
  'memory.publication.dispatched-session': { mensagem: 'uma sessão despachada não publica a declaração nem troca a chave', acao: 'rode o comando você mesmo, num terminal' },
  'memory.publication.terminal-required': { mensagem: 'este comando pede confirmação, e a entrada não é um terminal', acao: 'rode o comando num terminal, sem redirecionar a entrada' },
  'memory.publication.unconfirmed': { mensagem: 'a confirmação não foi digitada', acao: 'repita o comando e digite a palavra pedida' },
  'memory.publication.account-mismatch': { mensagem: 'a conta com login na forja não é a da inscrição', acao: 'entre na forja com a conta da inscrição e repita; nada foi publicado na forja' },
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
  'memory.catalog.missing': { mensagem: 'esta máquina não tem o catálogo deste time guardado', acao: 'rode `ork memory time catalogo` e repita; se ele for recusado, a resposta diz o que corrigir' },
  'memory.catalog.tenant-mismatch': { mensagem: 'a instância devolveu um catálogo com item de outro tenant, e ele foi descartado', acao: 'avise o operador do time; o catálogo guardado não mudou' },
  'memory.draft.missing': { mensagem: 'não há rascunho com este id', acao: 'veja os que existem com `ork memory time rascunhos`' },
  'memory.draft.unreadable': { mensagem: 'este rascunho está danificado, ou o arquivo tem outro dono ou outra permissão',
    acao: 'o arquivo precisa ser seu, em 0600; se o conteúdo estiver danificado, apague com `ork memory time apagar <id> --confirmar` e marque de novo' },
  'memory.draft.secret': { mensagem: 'o texto parece ter um segredo, e nada foi gravado nem enviado', acao: 'tire o segredo do título ou do conteúdo e repita; se ele for real, troque-o também onde é usado' },
  'memory.draft.source-missing': { mensagem: 'a candidata, o handoff ou o item não existe, ou a candidata já foi usada ou dispensada',
    acao: 'veja as candidatas com `ork memory time candidatas`; para um handoff, confira a thread e o `--item`' },
  'memory.draft.source-ambiguous': { mensagem: 'este handoff tem mais de um item', acao: 'repita com `--item` e o id de um deles' },
  'memory.draft.uncertain': { mensagem: 'esta memória já foi confirmada uma vez e pode já ter sido enviada',
    acao: 'para enviar o mesmo pedido, use `ork memory time confirmar <id>`; se a pessoa, a chave ou o perfil mudou, ou para mudar o texto, apague com `ork memory time apagar <id> --confirmar` e marque de novo' },
  'memory.draft.sent': { mensagem: 'esta memória já foi enviada', acao: 'veja o recibo com `ork memory time rascunhos`; para enviar outro texto, marque uma memória nova' },
  'memory.candidate.missing': { mensagem: 'não há candidata com este id', acao: 'veja as que existem com `ork memory time candidatas`' },
  'memory.candidate.project-missing': { mensagem: 'este comando lê as threads de um projeto, e aqui não há um', acao: 'rode o comando na pasta do projeto ou diga qual com `--projeto`' },
  'memory.confirmation.required': { mensagem: 'uma memória só entra na fila depois que uma pessoa confirma a prévia', acao: 'confirme com `ork memory time confirmar <id>`' },
  'memory.confirmation.dispatched-session': { mensagem: 'uma sessão despachada não confirma memória', acao: 'rode `ork memory time confirmar <id>` você mesmo, num terminal' },
  'memory.confirmation.terminal-required': { mensagem: 'a confirmação precisa de um terminal na entrada e na saída de erro', acao: 'rode `ork memory time confirmar <id>` num terminal, sem redirecionar as duas' },
  'memory.confirmation.unconfirmed': { mensagem: 'o lote parou antes da última resposta, e nenhuma memória foi enviada', acao: 'confirme de novo e responda `enviar` ou `tirar` depois de cada prévia' },
  'memory.confirmation.changed': { mensagem: 'algo mudou entre a prévia e a resposta, e nenhuma memória foi enviada', acao: 'confirme de novo para ler a prévia atual' },
  'memory.confirmation.busy': { mensagem: 'outro comando está usando os rascunhos', acao: 'espere ele terminar e repita; nada mudou' },
  'memory.confirmation.form-unavailable': { mensagem: 'este cliente não abre o formulário da confirmação', acao: 'rode `ork memory time confirmar <id>` num terminal' },
  'memory.confirmation.dialog-limit': { mensagem: 'a prévia não pode ser mostrada inteira no diálogo', acao: 'rode `ork memory time confirmar <id>` num terminal' },
  'memory.mandatory.private-data': { mensagem: 'um campo que o PR da memória obrigatória mostra tem dado privado ou segredo',
    acao: 'mude o campo com `ork memory time marcar --rascunho <id>` e confirme de novo; `tenant_id` e `team_id` vêm do destino: se o termo é um deles, tire-o da sua lista de dados privados ou indique outra com `ORK_TERMOS_PRIVADOS`' },
  'memory.mandatory.repository-changed': { mensagem: 'o repositório da rede na sua inscrição não é mais o que a prévia mostrou, e o PR não foi aberto',
    acao: 'confira a inscrição com `ork network empresa status`; se ela voltar ao repositório da prévia, rode `ork memory time reenviar <request_id>`; senão, tire o envio com `ork memory time descartar <request_id> --confirmar` e marque a memória de novo' },
  'memory.mandatory.branch-conflict': { mensagem: 'a branch do PR desta memória já existe na forja com outro documento, e o PR não foi aberto',
    acao: 'peça a quem administra a rede que confira a branch `ork/memoria-obrigatoria-*` desta memória e a apague; depois, rode `ork memory time reenviar <request_id>`' },
  'memory.mandatory.branch-refused': { mensagem: 'a forja não aceitou a branch do PR da memória obrigatória',
    acao: 'confira se a sua conta pode criar branches no repositório da rede; o PR é tentado de novo sozinho, e `ork memory time reenviar <request_id>` tenta agora' },
  'memory.mandatory.uncertain': { mensagem: 'não se sabe se a branch ou o PR foi criado: a forja não respondeu, ou o Git desta máquina falhou',
    acao: 'o PR é tentado de novo sozinho, e a tentativa procura o que já existe antes de abrir outro; se continuar, confira a rede e rode `git --version`' },
  'memory.mandatory.destination-unreadable': { mensagem: 'o arquivo com o destino do PR está danificado, ou tem outro dono ou outra permissão',
    acao: 'na pasta do usuário do `ork`, `time/pr/<request_id>.json` precisa ser seu, em 0600; depois de corrigir, rode `ork memory time reenviar <request_id>`; se o conteúdo estiver danificado, tire o envio com `ork memory time descartar <request_id> --confirmar` e marque a memória de novo' },
  'memory.decision.dispatched-session': { mensagem: 'uma sessão despachada não revisa memória nem troca perfil', acao: 'rode o comando você mesmo, num terminal' },
  'memory.decision.terminal-required': { mensagem: 'este comando precisa de um terminal na entrada e na saída de erro', acao: 'rode o comando num terminal, sem redirecionar as duas' },
  'memory.decision.unconfirmed': { mensagem: 'a resposta não foi uma das palavras pedidas, e nada foi enviado', acao: 'repita o comando e digite uma das palavras que a pergunta mostra' },
  'memory.decision.reason-missing': { mensagem: 'o motivo da recusa está vazio ou passa de 500 caracteres, e nada foi enviado',
    acao: 'repita o comando e escreva um motivo de 1 a 500 caracteres; o autor da memória o lê' },
  'memory.decision.request-altered': { mensagem: 'o hash, a assinatura ou a máquina do pedido lido não confere, e ele não pode ser decidido',
    acao: 'avise o operador do time; se a memória ainda for necessária, o autor pode enviá-la de novo' },
  'memory.decision.merge-missing': { mensagem: 'a memória é obrigatória, e o PR dela não tem merge',
    acao: 'aprove depois do merge; se a memória não deve valer, recuse o pedido com `ork memory time revisar <request_hash>`' },
  'memory.decision.merge-mismatch': { mensagem: 'o PR com merge não serve de evidência: ele é de outra branch, tem outro documento, ou a forja não diz quem fez o merge',
    acao: 'confira o PR na forja com quem administra a rede; o pedido continua aguardando e ainda pode ser recusado com `ork memory time revisar <request_hash>`' },
  'memory.decision.uncertain': { mensagem: 'a resposta da decisão se perdeu, e o pedido não pôde ser lido de novo',
    acao: 'a decisão pode já estar gravada: veja o estado do pedido com `ork memory time revisar <request_hash>`' },
  'memory.decision.profile-uncertain': { mensagem: 'a resposta da troca se perdeu, e não se sabe se o perfil mudou', acao: 'rode o mesmo comando de novo; repetir é seguro' },
  'memory.list.item-mismatch': { mensagem: 'a memória não confere com o pedido assinado, a assinatura ou a evidência do merge',
    acao: 'avise o operador do time' },
  'memory.list.item-secret': { mensagem: 'o `ork` reconheceu um segredo na memória',
    acao: 'avise quem aprovou a memória, para o time tirar o segredo dela' },
  'memory.list.unexpected': { mensagem: 'o `ork` teve um erro que não previu ao ler as obrigatórias do time',
    acao: 'rode `ork memory status --sondar`; se o erro continuar, abra uma issue no repositório do `ork`, sem o nome do time nem o texto de uma memória' },
  'memory.identity.operation-unsupported': { mensagem: 'o `orkmind` desta máquina ainda não conhece esta operação',
    acao: 'atualize o `orkmind`; depois, mande o envio que ficou na fila com `ork memory time reenviar <request_id>`' },
  'memory.instance.undeclared': { mensagem: 'a instância do time ainda não foi preparada para esta operação',
    acao: 'peça ao operador do time que rode `declare` na instância com a versão atual do `orkmind`; o que está na fila é tentado de novo sozinho' },
  'memory.identity.request-conflict': { mensagem: 'a instância já recebeu outro pedido com este `request_id`',
    acao: 'para um envio da fila, rode `ork memory time refazer <request_id>`, que usa outro; fora da fila, repita o comando' },
  'memory.identity.author-mismatch': { mensagem: 'a memória está no nome de outra pessoa, máquina, time ou tenant',
    acao: 'confira quem você é na instância com `ork memory time conferir`; depois, rode `ork memory time refazer <request_id>`, que põe a pessoa e a máquina de agora' },
  'memory.identity.profile-mismatch': { mensagem: 'o perfil escrito na memória não é o que você tem hoje no time',
    acao: 'rode `ork memory time conferir`, que guarda o perfil de hoje, e depois `ork memory time refazer <request_id>`' },
  'memory.access.profile-forbidden': { mensagem: 'o seu perfil neste time não permite esta operação',
    acao: 'rode `ork memory time conferir`, que guarda o perfil de hoje; para um envio da fila, rode depois `ork memory time refazer <request_id>`' },
  'memory.review.request-unknown': { mensagem: 'não há neste time um pedido de memória com este hash que você possa ler',
    acao: 'copie o hash inteiro de `ork memory time revisar` ou, se a memória é sua, de `ork memory time pedidos`' },
  'memory.review.already-decided': { mensagem: 'este pedido já foi decidido, e a primeira decisão vale',
    acao: 'veja quem decidiu e quando com `ork memory time revisar <request_hash>`' },
  'memory.review.request-invalid': { mensagem: 'a assinatura ou o hash do pedido que a instância guarda não confere, e ele não pode ser aprovado',
    acao: 'avise o operador do time e recuse o pedido com `ork memory time revisar <request_hash>`; o autor pode enviar a memória de novo' },
  'memory.review.record-exists': { mensagem: 'a instância já tem uma memória com este `id`',
    acao: 'para um envio da fila, tire-o com `ork memory time descartar <request_id> --confirmar` e, se o texto mudou, marque uma memória nova; para um pedido em revisão, recuse-o' },
  'memory.review.merge-required': { mensagem: 'a memória é obrigatória e só vale depois do merge do PR dela',
    acao: 'para um pedido em revisão, aprove depois do merge; para um envio da fila, rode `ork memory time refazer <request_id>`, que o manda para a revisão' },
  'memory.review.evidence-mismatch': { mensagem: 'a evidência do merge não é a deste pedido, que continua aguardando',
    acao: 'leia o pedido e o PR de novo com `ork memory time revisar <request_hash>`; se a recusa continuar, avise o operador do time' },
  'memory.member.unknown': { mensagem: 'a pessoa não tem vínculo ativo neste time',
    acao: 'confira o `person_id`; quem cria o vínculo é o operador do time, com `add-member`' },
};

/** Os motivos da F1 e da instância, para quem está marcando: o texto diz qual opção corrigir. */
const DA_MARCACAO_PT: Record<MotivoNaMarcacao, TextoDoMotivo> = {
  'memory.record.invalid': { mensagem: 'o título ou o conteúdo está vazio ou passa do limite, ou outro campo está fora do formato',
    acao: 'corrija com `--titulo`, de até 160 caracteres, ou `--conteudo`, de até 20.000; se não for o texto, confira `--contexto` e `--tags`, que aceita até 30' },
  'memory.record.importance-missing': { mensagem: 'falta a importância', acao: 'informe `--importancia`: baixa, media, importante ou obrigatoria' },
  'memory.record.importance-invalid': { mensagem: 'esta importância não existe', acao: 'use `--importancia` com baixa, media, importante ou obrigatoria' },
  'memory.record.context-missing': { mensagem: 'falta o contexto', acao: 'informe `--contexto` com um item de `ork memory time catalogo`' },
  'memory.record.context-not-in-catalog': { mensagem: 'o contexto não está no catálogo do time', acao: 'use em `--contexto` um item de `ork memory time catalogo`' },
  'memory.record.layer-tag-missing': { mensagem: 'falta a tag de camada', acao: 'informe `--tags` com pelo menos uma camada: arquitetura, engenharia ou fabrica' },
  'memory.record.layer-tag-context-missing': { mensagem: 'há uma tag de camada sem contexto', acao: 'em `--tags`, dê a cada camada um item de `ork memory time catalogo`' },
  'memory.record.layer-tag-context-not-in-catalog': { mensagem: 'o contexto de uma tag não está no catálogo do time', acao: 'use em `--tags` só itens de `ork memory time catalogo`' },
  'memory.record.layer-tag-duplicate': { mensagem: 'há uma tag repetida', acao: 'tire a repetida de `--tags`' },
  'memory.record.author-profile-invalid': { mensagem: 'o seu perfil guardado não é um dos perfis do time', acao: 'rode `ork memory time conferir` e repita' },
  'memory.record.author-cannot-write': { mensagem: 'o seu perfil neste time é de leitor, e leitor não envia memória', acao: 'peça outro perfil ao operador do time; depois, rode `ork memory time conferir` e repita' },
  'memory.record.team-not-in-catalog': { mensagem: 'o catálogo não tem o time do destino', acao: 'atualize com `ork memory time catalogo`; se continuar, peça ao operador que cadastre o time no catálogo' },
  'memory.record.tenant-mismatch': { mensagem: 'o catálogo é de outro tenant', acao: 'atualize com `ork memory time catalogo` e confira o `--tenant`' },
  'memory.catalog.invalid': { mensagem: 'a instância devolveu um catálogo fora do formato, e ele foi descartado', acao: 'avise o operador do time; o catálogo guardado não mudou' },
  'memory.catalog.conflict': { mensagem: 'a instância devolveu um catálogo com item repetido, e ele foi descartado', acao: 'avise o operador do time; o catálogo guardado não mudou' },
  'memory.catalog.too-large': { mensagem: 'o catálogo do time passa do tamanho que a instância pode enviar', acao: 'avise o operador do time; o catálogo guardado não mudou' },
  'memory.identity.operation-unsupported': { mensagem: 'o `orkmind` desta máquina ou a instância ainda não atende este pedido', acao: 'atualize o `orkmind` e repita; se continuar, avise o operador do time' },
};

/** Num envio já assinado, as opções da marcação não corrigem o registro: todo motivo dele tem o mesmo texto. */
const registroNaFila = (texto: TextoDoMotivo): Record<MotivoDoRegistro, TextoDoMotivo> => Object.fromEntries(
  Object.keys(DA_MARCACAO_PT).filter((motivo) => motivo.startsWith('memory.record.')).map((motivo) => [motivo, texto]),
) as Record<MotivoDoRegistro, TextoDoMotivo>;

const PT = {
  acao: 'Ação',
  aviso: 'Aviso',
  motivos: { ...MOTIVOS_PT, ...registroNaFila({ mensagem: 'a instância recusou o pedido',
    acao: 'o envio espera você, porque o registro não passa nas regras ou no catálogo atual do time: se falta um item no catálogo, peça-o ao operador e rode `ork memory time reenviar <request_id>`; senão, tire o envio com `ork memory time descartar <request_id> --confirmar` e marque a memória de novo' }) },
  daMarcacao: DA_MARCACAO_PT,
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
    catalogo: 'ork memory time catalogo [--tenant T] [--time ID] [--guardado] [--json]',
    marcar: 'ork memory time marcar --titulo TEXTO --conteudo TEXTO|--arquivo CAMINHO --importancia NOME --contexto TIPO:ID ' +
      '--tags CAMADA=TIPO:ID,... [--tenant T] [--time ID] [--candidata ID|--handoff THREAD [--item ID]] [--rascunho ID] [--json]',
    candidatas: 'ork memory time candidatas [<thread>] [--fase FASE] [--dispensar ID] [--json]',
    rascunhos: 'ork memory time rascunhos [--json]',
    previa: 'ork memory time previa <id> [--json]',
    confirmar: 'ork memory time confirmar <id>... | --todos [--json]',
    apagar: 'ork memory time apagar <id> --confirmar [--json]',
    revisar: 'ork memory time revisar [<request_hash>] [--tenant T] [--time ID] [--json]',
    pedidos: 'ork memory time pedidos [--tenant T] [--time ID] [--json]',
    perfil: 'ork memory time perfil --pessoa ID --perfil NOME [--tenant T] [--time ID] [--json]',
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
        ...(i.faltaPr ? ['a instância recebeu a memória, e falta o PR'] : i.incerta ? ['a instância pode já ter recebido'] : []),
      ].join('; '),
    enviado: (requestId: string, resultado: string) => `Enviado: ${requestId} (${resultado}).`,
    naoEnviado: (requestId: string, motivo: string) => `Não enviado: ${requestId} (${motivo}).`,
    recebidaSemPr: (requestId: string, motivo: string) => `A instância recebeu a memória, e falta o PR: ${requestId} (${motivo}).`,
    prAberto: (requestId: string) => `PR aberto: ${requestId}. A instância já tinha a memória.`,
    /** `semPr` são as memórias que a instância já tem e que esperam o PR. */
    rodada: (enviados: number, falhas: number, semEnvio: number, semPr = 0) => `${enviados} ${enviados === 1 ? 'enviado' : 'enviados'}, ` +
      `${semPr === 0 ? '' : `${semPr} ${semPr === 1 ? 'recebida' : 'recebidas'} pela instância sem o PR, `}${falhas} com falha, ` +
      `${semEnvio} sem tentativa nesta rodada.`,
    entregaOcupada: 'Outra entrega está em andamento. Nada foi feito.',
    refeito: (antigo: string, novo: string) => `Refeito: ${antigo} saiu da fila, e ${novo} entrou no lugar.`,
    entregaIniciada: 'A entrega começou em segundo plano.',
    entregaNaoIniciada: 'A entrega não começou sozinha. Para enviar agora, rode `ork memory time entregar`.',
    descartado: (requestId: string) => `Descartado: ${requestId}.`,
    descarteSemConfirmar: 'nada foi descartado; repita com `--confirmar` para tirar o envio da fila',
    descarteIncerto: 'a instância pode já ter recebido este envio, e descartar não o apaga de lá',
    descarteSemPr: 'a instância já tem esta memória, e descartar não a apaga de lá; sem o PR, ela só pode ser recusada na revisão',
  },
  /** O check `fila do time` do `ork doctor`. */
  doctor: {
    destino: (timeId: string, tenantId: string) => `time ${timeId} (tenant ${tenantId})`,
    vazia: 'fila vazia',
    itens: (n: number) => `${n} ${n === 1 ? 'envio' : 'envios'} na fila`,
    maisAntigo: (quando: string, idade: string) => `o mais antigo é de ${quando} (há ${idade})`,
    esperamBuilder: (n: number) => n === 0 ? 'nenhum espera o builder' : `${n} ${n === 1 ? 'espera' : 'esperam'} o builder`,
    /** Só sai com alguma obrigatória que a instância já tem e que espera o PR. */
    esperamSoOPr: (n: number) => `${n} ${n === 1 ? 'espera' : 'esperam'} só o PR, porque a instância já recebeu ${n === 1 ? 'a memória' : 'as memórias'}`,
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

const MOTIVOS_EN: TextosPorMotivo = {
  'memory.usage.invalid': { mensagem: 'these are not the arguments of this command', acao: 'check the usage and try again; nothing was done' },
  'memory.destination.missing': { mensagem: 'this team has no destination configured on this machine',
    acao: 'run `ork memory time configurar` with the enrollment, the tenant, the team and the name of the secret' },
  'memory.destination.ambiguous': { mensagem: 'there is more than one destination configured', acao: 'pick one with `--tenant` and, when the command accepts it, also with `--time`' },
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
  'memory.queue.insecure': { mensagem: 'the queue folder or the drafts folder is not only yours', acao: CORRECAO_DA_FILA_EN },
  'memory.queue.item-missing': { mensagem: 'the queue has no submission with this `request_id`', acao: 'list the ones it has with `ork memory time fila`' },
  'memory.queue.item-unreadable': { mensagem: 'this submission cannot be read', acao: 'it only leaves with `ork memory time descartar <request_id> --confirmar`' },
  'memory.queue.item-uncertain': { mensagem: 'the instance may already have this submission',
    acao: 'use `ork memory time reenviar`, which sends the same bytes and does not duplicate the memory, or `descartar`; if the key was replaced after the attempt, the instance still needs the registration of the old machine' },
  'memory.queue.item-not-refused': { mensagem: 'the last answer to this submission was not a refusal by the instance', acao: 'send the same bytes again with `ork memory time reenviar`' },
  'memory.publication.dispatched-session': { mensagem: 'a dispatched session does not publish the declaration or replace the key', acao: 'run the command yourself, in a terminal' },
  'memory.publication.terminal-required': { mensagem: 'this command asks for confirmation, and the input is not a terminal', acao: 'run the command in a terminal, without redirecting the input' },
  'memory.publication.unconfirmed': { mensagem: 'the confirmation was not typed', acao: 'run the command again and type the requested word' },
  'memory.publication.account-mismatch': { mensagem: 'the account logged in to the forge is not the enrollment account', acao: 'log in to the forge with the enrollment account and try again; nothing was published on the forge' },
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
  'memory.catalog.missing': { mensagem: 'this machine has no saved catalog for this team', acao: 'run `ork memory time catalogo` and try again; if it is refused, the answer says what to fix' },
  'memory.catalog.tenant-mismatch': { mensagem: 'the instance returned a catalog with an item from another tenant, and it was discarded', acao: 'tell the team operator; the saved catalog did not change' },
  'memory.draft.missing': { mensagem: 'there is no draft with this id', acao: 'list the ones you have with `ork memory time rascunhos`' },
  'memory.draft.unreadable': { mensagem: 'this draft is damaged, or the file has another owner or mode',
    acao: 'the file must be yours, with mode 0600; if the content is damaged, delete it with `ork memory time apagar <id> --confirmar` and mark the memory again' },
  'memory.draft.secret': { mensagem: 'the text seems to have a secret, and nothing was saved or sent', acao: 'remove the secret from the title or the content and try again; if it is real, also replace it where it is used' },
  'memory.draft.source-missing': { mensagem: 'the candidate, the handoff or the item does not exist, or the candidate was already used or dismissed',
    acao: 'list the candidates with `ork memory time candidatas`; for a handoff, check the thread and `--item`' },
  'memory.draft.source-ambiguous': { mensagem: 'this handoff has more than one item', acao: 'try again with `--item` and the id of one of them' },
  'memory.draft.uncertain': { mensagem: 'this memory was already confirmed once and may have been sent',
    acao: 'to send the same request, use `ork memory time confirmar <id>`; if the person, the key or the profile changed, or to change the text, delete it with `ork memory time apagar <id> --confirmar` and mark it again' },
  'memory.draft.sent': { mensagem: 'this memory was already sent', acao: 'see the receipt with `ork memory time rascunhos`; to send another text, mark a new memory' },
  'memory.candidate.missing': { mensagem: 'there is no candidate with this id', acao: 'list the ones you have with `ork memory time candidatas`' },
  'memory.candidate.project-missing': { mensagem: 'this command reads the threads of a project, and there is none here', acao: 'run the command in the project folder or pick one with `--projeto`' },
  'memory.confirmation.required': { mensagem: 'a memory only enters the queue after a person confirms the preview', acao: 'confirm it with `ork memory time confirmar <id>`' },
  'memory.confirmation.dispatched-session': { mensagem: 'a dispatched session does not confirm a memory', acao: 'run `ork memory time confirmar <id>` yourself, in a terminal' },
  'memory.confirmation.terminal-required': { mensagem: 'the confirmation needs a terminal for the input and for the error output', acao: 'run `ork memory time confirmar <id>` in a terminal, without redirecting either of them' },
  'memory.confirmation.unconfirmed': { mensagem: 'the batch stopped before the last answer, and no memory was sent', acao: 'confirm again and answer `enviar` or `tirar` after each preview' },
  'memory.confirmation.changed': { mensagem: 'something changed between the preview and the answer, and no memory was sent', acao: 'confirm again to read the current preview' },
  'memory.confirmation.busy': { mensagem: 'another command is using the drafts', acao: 'wait for it to finish and try again; nothing changed' },
  'memory.confirmation.form-unavailable': { mensagem: 'this client does not open the confirmation form', acao: 'run `ork memory time confirmar <id>` in a terminal' },
  'memory.confirmation.dialog-limit': { mensagem: 'the preview cannot be shown whole in the dialog', acao: 'run `ork memory time confirmar <id>` in a terminal' },
  'memory.mandatory.private-data': { mensagem: 'a field shown by the PR of the mandatory memory has private data or a secret',
    acao: 'change the field with `ork memory time marcar --rascunho <id>` and confirm again; `tenant_id` and `team_id` come from the destination: if the term is one of them, take it out of your private data list or point to another one with `ORK_TERMOS_PRIVADOS`' },
  'memory.mandatory.repository-changed': { mensagem: 'the network repository in your enrollment is no longer the one the preview showed, and the PR was not opened',
    acao: 'check the enrollment with `ork network empresa status`; if it goes back to the repository in the preview, run `ork memory time reenviar <request_id>`; otherwise, take the submission out with `ork memory time descartar <request_id> --confirmar` and mark the memory again' },
  'memory.mandatory.branch-conflict': { mensagem: 'the PR branch of this memory already exists on the forge with another document, and the PR was not opened',
    acao: 'ask whoever administers the network to check the `ork/memoria-obrigatoria-*` branch of this memory and delete it; then run `ork memory time reenviar <request_id>`' },
  'memory.mandatory.branch-refused': { mensagem: 'the forge did not accept the PR branch of the mandatory memory',
    acao: 'check whether your account can create branches in the network repository; the PR is tried again by itself, and `ork memory time reenviar <request_id>` tries it now' },
  'memory.mandatory.uncertain': { mensagem: 'it is not known whether the branch or the PR was created: the forge did not answer, or Git failed on this machine',
    acao: 'the PR is tried again by itself, and the attempt looks for what already exists before opening another one; if it continues, check the network and run `git --version`' },
  'memory.mandatory.destination-unreadable': { mensagem: 'the file with the PR destination is damaged, or has another owner or mode',
    acao: 'in the `ork` user folder, `time/pr/<request_id>.json` must be yours, with mode 0600; after fixing it, run `ork memory time reenviar <request_id>`; if the content is damaged, take the submission out with `ork memory time descartar <request_id> --confirmar` and mark the memory again' },
  'memory.decision.dispatched-session': { mensagem: 'a dispatched session does not review memories or change profiles', acao: 'run the command yourself, in a terminal' },
  'memory.decision.terminal-required': { mensagem: 'this command needs a terminal for the input and for the error output', acao: 'run the command in a terminal, without redirecting either of them' },
  'memory.decision.unconfirmed': { mensagem: 'the answer was not one of the requested words, and nothing was sent', acao: 'run the command again and type one of the words shown in the question' },
  'memory.decision.reason-missing': { mensagem: 'the reason for the refusal is empty or over 500 characters, and nothing was sent',
    acao: 'run the command again and write a reason of 1 to 500 characters; the author of the memory reads it' },
  'memory.decision.request-altered': { mensagem: 'the hash, the signature or the machine of the request does not match, and it cannot be decided',
    acao: 'tell the team operator; if the memory is still needed, the author can send it again' },
  'memory.decision.merge-missing': { mensagem: 'the memory is mandatory, and its PR was not merged',
    acao: 'approve it after the merge; if the memory should not become valid, refuse the request with `ork memory time revisar <request_hash>`' },
  'memory.decision.merge-mismatch': { mensagem: 'the merged PR cannot be used as evidence: it is from another branch, has another document, or the forge does not say who merged it',
    acao: 'check the PR on the forge with whoever administers the network; the request is still waiting and can still be refused with `ork memory time revisar <request_hash>`' },
  'memory.decision.uncertain': { mensagem: 'the answer to the decision was lost, and the request could not be read again',
    acao: 'the decision may already be recorded: check the state of the request with `ork memory time revisar <request_hash>`' },
  'memory.decision.profile-uncertain': { mensagem: 'the answer to the change was lost, and it is not known whether the profile changed', acao: 'run the same command again; repeating it is safe' },
  'memory.list.item-mismatch': { mensagem: 'the memory does not match the signed request, the signature or the merge evidence',
    acao: 'tell the team operator' },
  'memory.list.item-secret': { mensagem: '`ork` recognized a secret in the memory',
    acao: 'tell whoever approved the memory, so that the team removes the secret from it' },
  'memory.list.unexpected': { mensagem: "`ork` had an error it did not foresee while reading the team's mandatory memories",
    acao: 'run `ork memory status --sondar`; if the error continues, open an issue in the `ork` repository, without the team name or the text of any memory' },
  'memory.identity.operation-unsupported': { mensagem: 'the `orkmind` on this machine does not know this operation yet',
    acao: 'update `orkmind`; then send the submission left in the queue with `ork memory time reenviar <request_id>`' },
  'memory.instance.undeclared': { mensagem: 'the team instance was not prepared for this operation yet',
    acao: 'ask the team operator to run `declare` on the instance with the current `orkmind` version; what is in the queue is tried again by itself' },
  'memory.identity.request-conflict': { mensagem: 'the instance already has another request with this `request_id`',
    acao: 'for a submission in the queue, run `ork memory time refazer <request_id>`, which uses another one; outside the queue, run the command again' },
  'memory.identity.author-mismatch': { mensagem: 'the memory is in the name of another person, machine, team or tenant',
    acao: 'check who you are in the instance with `ork memory time conferir`; then run `ork memory time refazer <request_id>`, which sets the current person and machine' },
  'memory.identity.profile-mismatch': { mensagem: 'the profile written in the memory is not the one you have in the team today',
    acao: 'run `ork memory time conferir`, which saves your current profile, and then `ork memory time refazer <request_id>`' },
  'memory.access.profile-forbidden': { mensagem: 'your profile in this team does not allow this operation',
    acao: 'run `ork memory time conferir`, which saves your current profile; for a submission in the queue, then run `ork memory time refazer <request_id>`' },
  'memory.review.request-unknown': { mensagem: 'this team has no memory request with this hash that you can read',
    acao: 'copy the whole hash from `ork memory time revisar` or, if the memory is yours, from `ork memory time pedidos`' },
  'memory.review.already-decided': { mensagem: 'this request was already decided, and the first decision stands',
    acao: 'see who decided and when with `ork memory time revisar <request_hash>`' },
  'memory.review.request-invalid': { mensagem: 'the signature or the hash of the request the instance keeps does not match, and it cannot be approved',
    acao: 'tell the team operator and refuse the request with `ork memory time revisar <request_hash>`; the author can send the memory again' },
  'memory.review.record-exists': { mensagem: 'the instance already has a memory with this `id`',
    acao: 'for a submission in the queue, take it out with `ork memory time descartar <request_id> --confirmar` and, if the text changed, mark a new memory; for a request under review, refuse it' },
  'memory.review.merge-required': { mensagem: 'the memory is mandatory and only becomes valid after its PR is merged',
    acao: 'for a request under review, approve it after the merge; for a submission in the queue, run `ork memory time refazer <request_id>`, which sends it to the review' },
  'memory.review.evidence-mismatch': { mensagem: 'the merge evidence is not the one for this request, which is still waiting',
    acao: 'read the request and the PR again with `ork memory time revisar <request_hash>`; if the refusal continues, tell the team operator' },
  'memory.member.unknown': { mensagem: 'the person has no active membership in this team',
    acao: 'check the `person_id`; the team operator creates the membership with `add-member`' },
};

const DA_MARCACAO_EN: TextosDoEnvio['daMarcacao'] = {
  'memory.record.invalid': { mensagem: 'the title or the content is empty or over the limit, or another field is not in the accepted format',
    acao: 'fix it with `--titulo`, up to 160 characters, or `--conteudo`, up to 20,000; if the text is fine, check `--contexto` and `--tags`, which accepts up to 30' },
  'memory.record.importance-missing': { mensagem: 'the importance is missing', acao: 'give `--importancia`: low, medium, important or mandatory' },
  'memory.record.importance-invalid': { mensagem: 'this importance does not exist', acao: 'use `--importancia` with low, medium, important or mandatory' },
  'memory.record.context-missing': { mensagem: 'the context is missing', acao: 'give `--contexto` an item from `ork memory time catalogo`' },
  'memory.record.context-not-in-catalog': { mensagem: 'the context is not in the team catalog', acao: 'use in `--contexto` an item from `ork memory time catalogo`' },
  'memory.record.layer-tag-missing': { mensagem: 'the layer tag is missing', acao: 'give `--tags` at least one layer: architecture, engineering or factory' },
  'memory.record.layer-tag-context-missing': { mensagem: 'there is a layer tag without a context', acao: 'in `--tags`, give each layer an item from `ork memory time catalogo`' },
  'memory.record.layer-tag-context-not-in-catalog': { mensagem: 'the context of a tag is not in the team catalog', acao: 'use in `--tags` only items from `ork memory time catalogo`' },
  'memory.record.layer-tag-duplicate': { mensagem: 'there is a repeated tag', acao: 'remove the repeated one from `--tags`' },
  'memory.record.author-profile-invalid': { mensagem: 'your saved profile is not one of the team profiles', acao: 'run `ork memory time conferir` and try again' },
  'memory.record.author-cannot-write': { mensagem: 'your profile in this team is reader, and a reader does not send memories', acao: 'ask the team operator for another profile; then run `ork memory time conferir` and try again' },
  'memory.record.team-not-in-catalog': { mensagem: 'the catalog does not have the team of the destination', acao: 'update it with `ork memory time catalogo`; if it continues, ask the operator to add the team to the catalog' },
  'memory.record.tenant-mismatch': { mensagem: 'the catalog belongs to another tenant', acao: 'update it with `ork memory time catalogo` and check `--tenant`' },
  'memory.catalog.invalid': { mensagem: 'the instance returned a catalog that is not in the accepted format, and it was discarded', acao: 'tell the team operator; the saved catalog did not change' },
  'memory.catalog.conflict': { mensagem: 'the instance returned a catalog with a repeated item, and it was discarded', acao: 'tell the team operator; the saved catalog did not change' },
  'memory.catalog.too-large': { mensagem: 'the team catalog is larger than what the instance can send', acao: 'tell the team operator; the saved catalog did not change' },
  'memory.identity.operation-unsupported': { mensagem: 'the `orkmind` on this machine or the instance does not handle this request yet', acao: 'update `orkmind` and try again; if it continues, tell the team operator' },
};

const EN: TextosDoEnvio = {
  acao: 'Action',
  aviso: 'Warning',
  motivos: { ...MOTIVOS_EN, ...registroNaFila({ mensagem: 'the instance refused the request',
    acao: 'the submission waits for you, because the record does not pass the current rules or catalog of the team: if the catalog lacks an item, ask the operator for it and run `ork memory time reenviar <request_id>`; otherwise, take the submission out with `ork memory time descartar <request_id> --confirmar` and mark the memory again' }) },
  daMarcacao: DA_MARCACAO_EN,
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
    catalogo: 'ork memory time catalogo [--tenant T] [--time ID] [--guardado] [--json]',
    marcar: 'ork memory time marcar --titulo TEXT --conteudo TEXT|--arquivo PATH --importancia NAME --contexto KIND:ID ' +
      '--tags LAYER=KIND:ID,... [--tenant T] [--time ID] [--candidata ID|--handoff THREAD [--item ID]] [--rascunho ID] [--json]',
    candidatas: 'ork memory time candidatas [<thread>] [--fase PHASE] [--dispensar ID] [--json]',
    rascunhos: 'ork memory time rascunhos [--json]',
    previa: 'ork memory time previa <id> [--json]',
    confirmar: 'ork memory time confirmar <id>... | --todos [--json]',
    apagar: 'ork memory time apagar <id> --confirmar [--json]',
    revisar: 'ork memory time revisar [<request_hash>] [--tenant T] [--time ID] [--json]',
    pedidos: 'ork memory time pedidos [--tenant T] [--time ID] [--json]',
    perfil: 'ork memory time perfil --pessoa ID --perfil NAME [--tenant T] [--time ID] [--json]',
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
        ...(i.faltaPr ? ['the instance received the memory, and the PR is missing'] : i.incerta ? ['the instance may already have it'] : []),
      ].join('; '),
    enviado: (requestId, resultado) => `Sent: ${requestId} (${resultado}).`,
    naoEnviado: (requestId, motivo) => `Not sent: ${requestId} (${motivo}).`,
    recebidaSemPr: (requestId, motivo) => `The instance received the memory, and the PR is missing: ${requestId} (${motivo}).`,
    prAberto: (requestId) => `PR opened: ${requestId}. The instance already had the memory.`,
    rodada: (enviados, falhas, semEnvio, semPr = 0) => `${enviados} sent, ${semPr === 0 ? '' : `${semPr} received by the instance without the PR, `}` +
      `${falhas} failed, ${semEnvio} not tried in this round.`,
    entregaOcupada: 'Another delivery is in progress. Nothing was done.',
    refeito: (antigo, novo) => `Redone: ${antigo} left the queue, and ${novo} took its place.`,
    entregaIniciada: 'The delivery started in the background.',
    entregaNaoIniciada: 'The delivery did not start by itself. To send it now, run `ork memory time entregar`.',
    descartado: (requestId) => `Discarded: ${requestId}.`,
    descarteSemConfirmar: 'nothing was discarded; repeat with `--confirmar` to take the submission out of the queue',
    descarteIncerto: 'the instance may already have this submission, and discarding it does not delete it there',
    descarteSemPr: 'the instance already has this memory, and discarding it does not delete it there; without the PR, the review can only refuse it',
  },
  doctor: {
    destino: (timeId, tenantId) => `team ${timeId} (tenant ${tenantId})`,
    vazia: 'queue is empty',
    itens: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} in the queue`,
    maisAntigo: (quando, idade) => `the oldest is from ${quando} (${idade} ago)`,
    esperamBuilder: (n) => n === 0 ? 'none waits for the builder' : `${n} ${n === 1 ? 'waits' : 'wait'} for the builder`,
    esperamSoOPr: (n) => `${n} ${n === 1 ? 'waits' : 'wait'} only for the PR, because the instance already has the ${n === 1 ? 'memory' : 'memories'}`,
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
