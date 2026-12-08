/**
 * RM-061, fatia F3b: a familia `accounts` do catalogo de mensagens (`ork accounts list|add|remove|check|esgotamentos`),
 * a tabela dos perfis, o relatorio dos esgotamentos e as recusas do registro de perfis (`runtime-profiles.ts`). O pt-BR e
 * a fonte; o ingles e tipado por ele. Sem import do nucleo.
 *
 * O id, o runtime, o diretorio e o motivo tipado sao dado e saem iguais; o estado de um perfil (dado do store e do
 * `--json`) so se traduz na impressao, pelo id. O que o store grava (`ultimaFalha.detalhe`) e o limite que o `--json`
 * dos esgotamentos leva saem sempre do pt-BR. As recusas `runtime.profiles.*` nascem por `ErroDoCatalogo`, com o codigo
 * tipado igual nas duas linguas.
 */

/**
 * O detalhe da conferencia de login que o proprio ork escreve (`conferirAuth` do claude, do codex e do grok) e dado: vai ao store
 * em pt-BR e so a impressao o traduz, pela frase exata. A saida do CLI que vem dentro dele (o trecho do `codex`) segue
 * como veio.
 */
const DETALHES_DO_LOGIN_EN: ReadonlyArray<[RegExp, (...g: string[]) => string]> = [
  [/^claude auth status sem resposta \(timeout, sinal ou binario ausente\)$/, () => 'claude auth status gave no answer (timeout, signal or missing binary)'],
  [/^claude auth status sem JSON legivel \(codigo (.+)\)$/, (codigo) => `claude auth status gave no readable JSON (exit code ${codigo})`],
  [/^claude auth status sem JSON legivel$/, () => 'claude auth status gave no readable JSON'],
  [/^claude auth status respondeu por outro diretorio de configuracao; perfil nao aplicado$/,
    () => 'claude auth status answered for another configuration directory; profile not applied'],
  [/^claude auth status: provider pago \((.+)\); so a assinatura claude\.ai despacha$/,
    (partes) => `claude auth status: paid provider (${partes}); only the claude.ai subscription dispatches`],
  [/^codex login status sem resposta \(timeout, sinal ou binario ausente\)$/, () => 'codex login status gave no answer (timeout, signal or missing binary)'],
  [/^codex login status saiu (-?\d+)(: [\s\S]*)?$/, (codigo, resto) => `codex login status exited ${codigo}${resto ?? ''}`],
  [/^codex login status: login por API key \(provider pago\)$/, () => 'codex login status: API key login (paid provider)'],
  [/^codex login status: login sem assinatura ChatGPT comprovada \(tratado como provider pago\)$/,
    () => 'codex login status: login without a proven ChatGPT subscription (treated as a paid provider)'],
  [/^o grok nao documenta conferencia de login; o despacho prova o login \(erro de login do runtime vira runtime\.auth-missing\)$/,
    () => 'grok documents no login check; the dispatch proves the login (a runtime login error becomes runtime.auth-missing)'],
  [/^runtime\.profiles\.invalid: perfil sem grokHome no despacho grok$/,
    () => 'runtime.profiles.invalid: profile without grokHome in the grok dispatch'],
];

const ESTADOS_EN: Readonly<Record<string, string>> = {
  ativo: 'active', esgotado: 'exhausted', 'sem-auth': 'no-auth', 'provider-pago': 'paid-provider', desativado: 'disabled',
};

export const ACCOUNTS_PT_BR = {
  semPerfis: 'Nenhum perfil configurado: cada runtime despacha pelo ambiente do processo.',
  colunas: ['PERFIL', 'RUNTIME', 'DIRETORIO', 'ESTADO', 'ESGOTADO ATE', 'ULTIMO USO', 'ULTIMA FALHA'],
  /** O estado gravado no store, como o texto o mostra. */
  estado: (estado: string) => estado,
  falhaEm: (motivo: string, quando: string) => `${motivo} em ${quando}`,
  usoAdd: 'uso: ork accounts add <id> --runtime claude-bg|codex|grok --dir <diretorio> [--sem-login] [--device-auth (so grok)]',
  reativado: (id: string) => `Perfil ${id} reativado: mesmo id, runtime e diretorio do perfil desativado.`,
  recusado: (erro: string) => `perfil recusado: ${erro}`,
  loginPendente: (variavel: string, dir: string, comando: string, id: string) =>
    `Login pendente: rode ${variavel}=${dir} ${comando} e depois ork accounts check ${id}`,
  resultadoAdd: (id: string, runtime: string, dir: string, situacao: string) => `Perfil ${id} (${runtime}) em ${dir}: ${situacao}`,
  conferido: 'login de assinatura conferido',
  /** O detalhe da conferencia de login (dado do store), como a impressao o mostra. */
  detalheDoLogin: (detalhe: string) => detalhe,
  inconclusivaAdd: (detalhe: string) => `conferencia de login inconclusiva (${detalhe}); o proximo despacho confere de novo`,
  semConferenciaAdd: (detalhe: string) => `login sem conferencia previa (${detalhe}); o perfil entra no rodizio`,
  pagoAdd: (detalhe: string) => `provider pago (${detalhe}); nunca recebe despacho`,
  semLoginAdd: (detalhe: string) => `sem login (${detalhe}); fora do rodizio`,
  usoRemove: 'uso: ork accounts remove <id>',
  desativado: (id: string) => `Perfil ${id} desativado: o diretorio e o login do CLI ficam onde estao.`,
  perfilAtivoNaoExiste: (alvo: string) => `perfil ativo "${alvo}" nao existe (veja: ork accounts list)`,
  resultadoCheck: (id: string, runtime: string, situacao: string) => `${id} (${runtime}): ${situacao}`,
  inconclusivaCheck: (detalhe: string) => `conferencia de login inconclusiva, estado mantido (${detalhe})`,
  semConferenciaCheck: (detalhe: string) => `login sem conferencia previa, estado mantido (${detalhe})`,
  pagoCheck: (detalhe: string) => `provider pago, nunca despacha (${detalhe})`,
  semLoginCheck: (detalhe: string) => `sem login (${detalhe})`,
  usoCheckDetalhe: 'uso: ork accounts check [<id>] [--detalhe] [--json]',
  prontidaoTitulo: 'Prontidao por perfil',
  prontidaoPerfil: (id: string) => `  ${id}`,
  prontidaoDimensoes: (autenticacao: string, adaptador: string, mcp: string, consentimento: string, resultado: string) =>
    `    autenticacao: ${autenticacao}; adaptador: ${adaptador}; MCP: ${mcp}; consentimento: ${consentimento}; prontidao: ${resultado}`,
  prontidaoEstados: { pronta: 'pronta', incompleta: 'incompleta', desconhecida: 'desconhecida', naoAplicavel: 'nao aplicavel' },
  tipoDeLimite: (tipo: string) => ({ sessao: 'sessao', semanal: 'semanal', 'gasto-admin': 'gasto definido pelo admin',
    outro: 'outro limite', nenhum: 'nenhum limite observado' }[tipo] ?? tipo),
  limiteDaConta: (limite: string) => `limite: ${limite}`,
  cotaMedida: (usada: number, limite: number, unidade: string | null) =>
    `${usada}/${limite}${unidade === '%' ? '%' : ` ${unidade ?? 'unidades'}`} (medida pelo runtime)`,
  cotaIndisponivel: 'nao exposta pelo runtime',
  cotaDaConta: (cota: string) => `cota: ${cota}`,
  sessaoSemVinculo: (sessao: string) => `sessao:${sessao}`,
  cargaDaConta: (carga: string) => `roda agora: ${carga}`,
  cargaVazia: 'roda agora: nada',
  cargaInconclusiva: 'roda agora: inventario inconclusivo',
  voltaEm: (quando: string) => `volta: ${quando}`,
  voltaSemMedida: 'volta: sem prazo medido',
  inventarioConclusivo: 'inventario conclusivo',
  inventarioInconclusivo: 'inventario inconclusivo',
  sessoesVivas: (estado: string) => `  sessoes vivas: ${estado}`,
  semSessoesVivas: '    nenhuma sessao viva',
  sessaoViva: (sessao: string) => `    sessao ${sessao}`,
  threadsDaSessao: (threads: string) => `      threads: ${threads}`,
  sessaoSemThreads: '      threads: nenhuma',
  horarioDeEsgotamento: (quando: string) => `  horario de esgotamento: ${quando}`,
  horarioDeVolta: (quando: string) => `  horario de volta: ${quando}`,
  desconhecidoValor: 'desconhecido',
  marcaExpirada: 'marca vencida expirada nesta conferencia',
  periodoInvalido: (erro: string) => `${erro} (use --desde 7d, 24h, 30m ou uma data ISO)`,
  desconhecido: (sub: string) => `subcomando desconhecido: accounts ${sub} (use list, add, remove, check ou esgotamentos)`,
  // ork accounts esgotamentos
  esgotamentosTitulo: (desde: string, ate: string, intervalo: string) => `Esgotamentos de conta  ${desde} ate ${ate} ${intervalo}`,
  marcasVivas: (n: number) => `  marcas vivas no registro: ${n}`,
  marca: (conta: string, runtime: string, estado: string, desde: string, ate: string | null, projeto: string, motivo: string) =>
    `    conta ${conta}  ${runtime}  ${estado} desde ${desde}, ${ate === null ? 'sem prazo' : `ate ${ate}`}  visto em ${projeto} (${motivo})`,
  projetosLidos: (lista: string | null) => `  projetos lidos: ${lista ?? 'nenhum registrado'}`,
  projetoLido: (nome: string, despachos: number | null) => `${nome} (${despachos === null ? 'fora do disco' : `${despachos} despacho(s) com perfil`})`,
  despachosMarcados: (n: number) => `  despachos em conta marcada por outro projeto: ${n}`,
  colunasDosDespachos: ['QUANDO', 'PROJETO', 'THREAD', 'FASE', 'PERFIL', 'CONTA', 'MARCADA POR'],
  limite: (limite: string) => `  limite: ${limite}`,
  /** O limite que o `--json` dos esgotamentos leva (dado, sempre em pt-BR); a impressao o mostra no locale do comando. */
  limiteDoRelatorio: 'o registro guarda so as marcas vivas (uso bem sucedido, login reconferido e prazo vencido ' +
    'apagam a marca): o total e um piso, valido enquanto a marca existe',
  // O que o store grava (sempre em pt-BR).
  inconclusiva: (detalhe: string) => `conferencia de login inconclusiva: ${detalhe}`,
  vistoEmOutroProjeto: (detalhe: string) => `visto em outro projeto: ${detalhe}`,
  // As recusas do registro de perfis (runtime-profiles.ts).
  uidIndisponivel: 'runtime.profiles.invalid: uid do processo indisponivel',
  diretorioNaoNormalizado: 'runtime.profiles.invalid: diretorio do perfil precisa ser caminho absoluto normalizado',
  idInvalido: 'runtime.profiles.invalid: id do perfil aceita letras, digitos, ponto, hifen e sublinhado (ate 63)',
  despachoAusente: 'runtime.profiles.invalid: perfil de despacho ausente',
  runtimeDesconhecido: 'runtime.profiles.invalid: runtime do perfil desconhecido',
  despachoComCampo: 'runtime.profiles.invalid: perfil de despacho com campo inesperado',
  perfilDeOutroRuntime: 'runtime.profiles.invalid: perfil de outro runtime',
  sensorDiverge: 'runtime.profiles.invalid: perfil do sensor diverge do despacho',
  pastaPrivada: 'runtime.profiles.invalid: pasta privada precisa ser 0700 do proprio usuario',
  diretorioDeEstado: 'runtime.profiles.invalid: diretorio de estado invalido',
  dataInvalida: (campo: string) => `runtime.profiles.invalid: ${campo} invalido`,
  perfilInvalido: 'runtime.profiles.invalid: perfil invalido',
  campoInesperado: 'runtime.profiles.invalid: campo inesperado no perfil',
  estadoDesconhecido: 'runtime.profiles.invalid: estado do perfil desconhecido',
  ultimaFalhaInvalida: 'runtime.profiles.invalid: ultimaFalha invalida',
  storeInvalido: 'runtime.profiles.invalid: store invalido',
  contratoEsperado: (contrato: string) => `runtime.profiles.invalid: contrato ${contrato} esperado`,
  idRepetido: 'runtime.profiles.invalid: id de perfil repetido',
  mesmoDiretorio: 'runtime.profiles.invalid: dois perfis do mesmo runtime no mesmo diretorio',
  arquivoIlegivel: 'runtime.profiles.invalid: arquivo de perfis ilegivel ou link simbolico',
  arquivoSemPermissao: 'runtime.profiles.invalid: arquivo de perfis precisa ser 0600 do proprio usuario',
  arquivoJson: 'runtime.profiles.invalid: arquivo de perfis com JSON invalido',
  pastaTrocada: 'runtime.profiles.invalid: pasta privada trocada durante a gravacao',
  storeOcupado: 'runtime.profiles.busy: store de perfis ocupado; tente novamente',
  perfilNaoExiste: (id: string) => `runtime.profiles.unknown: perfil "${id}" nao existe (veja: ork accounts list)`,
  diretorioInacessivel: (codigo: string) => `runtime.profiles.invalid: diretorio do perfil inacessivel (${codigo})`,
  naoEDiretorio: 'runtime.profiles.invalid: o caminho do perfil nao e diretorio',
  outroUsuario: 'runtime.profiles.invalid: diretorio do perfil pertence a outro usuario',
  semLeituraEscrita: 'runtime.profiles.invalid: diretorio do perfil sem leitura e escrita para este usuario',
  runtimeSemPerfil: (runtime: string) => `runtime.profiles.invalid: runtime "${runtime}" nao aceita perfil`,
  jaExiste: (id: string, desativadoEm: string | null) => `runtime.profiles.invalid: perfil "${id}" ja existe` +
    (desativadoEm !== null ? ` (desativado em ${desativadoEm}; reative com o mesmo --runtime e --dir)` : ''),
  jaHaPerfil: (runtime: string, dir: string) => `runtime.profiles.invalid: ja ha perfil ${runtime} em ${dir}`,
  mesmoDiretorioDoPerfil: (dir: string, id: string, real: string) => `runtime.profiles.invalid: ${dir} e o mesmo diretorio do perfil "${id}" (${real})`,
  estaDesativado: (id: string) => `runtime.profiles.invalid: perfil "${id}" esta desativado`,
  cotaExigePrazo: 'runtime.profiles.invalid: cota esgotada exige esgotadoAte',
  registroInvalido: 'runtime.profiles.invalid: registro de contas invalido',
  contaInvalida: 'runtime.profiles.invalid: conta compartilhada invalida',
  // RM-117 (GO-FIX 1, B2): o teto e um so por conta; sem o registro compartilhado, nada e aplicado.
  limiteNaoPublicado: (id: string) => `runtime.profiles.invalid: o limite do perfil ${id} nao chegou ao registro ` +
    'compartilhado das contas; nada foi aplicado, e os outros projetos seguem com o teto anterior',
  // RM-117 (GO-FIX 2, B3): registro presente e invalido falha fechado; ausente segue com o store do projeto.
  limitesCompartilhadosInvalidos: (arquivo: string) => `runtime.profiles.invalid: o registro compartilhado de limites ` +
    `${arquivo} existe e esta invalido (dono, modo 0600 na pasta 0700, tamanho, contrato ork.limites-de-contas/v1 ou ` +
    'JSON); nenhum despacho e admitido e nada e regravado. Corrija o arquivo, ou apague-o e grave de novo o limite de ' +
    'cada conta com ork accounts limite',
  // RM-117 (D9): o limite de sessoes vivas do perfil (`ork accounts limite`).
  usoLimite: 'uso: ork accounts limite <id> [<1-64>|nenhum] [--json]',
  limiteInvalido: (valor: string, maximo: number) =>
    `limite invalido: ${valor}; use um inteiro de 1 a ${maximo}, ou nenhum para retirar o limite`,
  limiteDefinido: (id: string, limite: number) =>
    `Perfil ${id}: limite de ${limite} sessao(oes) viva(s) nesta maquina. Despacho sem vaga recusa com concurrency.profile-limit ou espera com --esperar.`,
  limiteRetirado: (id: string) => `Perfil ${id}: sem limite de sessoes vivas; o rodizio por carga segue como antes.`,
  limiteFinito: (id: string, limite: number) => `Perfil ${id}: limite de ${limite} sessao(oes) viva(s).`,
  limiteAusente: (id: string) => `Perfil ${id}: sem limite de sessoes vivas.`,
  ocupacaoConhecida: (vivas: number, limite: number) => `  ocupadas agora: ${vivas} de ${limite}.`,
  ocupacaoInconclusiva: '  inventario inconclusivo: a ocupacao do perfil e desconhecida, e o despacho limitado aguarda a fonte responder.',
};

export type MensagensDeAccounts = typeof ACCOUNTS_PT_BR;

export const ACCOUNTS_EN: MensagensDeAccounts = {
  semPerfis: 'No profile configured: each runtime dispatches with the process environment.',
  colunas: ['PROFILE', 'RUNTIME', 'DIRECTORY', 'STATE', 'EXHAUSTED UNTIL', 'LAST USE', 'LAST FAILURE'],
  estado: (estado) => ESTADOS_EN[estado] ?? estado,
  falhaEm: (motivo, quando) => `${motivo} at ${quando}`,
  usoAdd: 'usage: ork accounts add <id> --runtime claude-bg|codex|grok --dir <directory> [--sem-login] [--device-auth (grok only)]',
  reativado: (id) => `Profile ${id} reactivated: same id, runtime and directory as the disabled profile.`,
  recusado: (erro) => `profile refused: ${erro}`,
  loginPendente: (variavel, dir, comando, id) => `Login pending: run \`${variavel}=${dir} ${comando}\`, then \`ork accounts check ${id}\``,
  resultadoAdd: (id, runtime, dir, situacao) => `Profile ${id} (${runtime}) in ${dir}: ${situacao}`,
  conferido: 'subscription login checked',
  detalheDoLogin: (detalhe) => {
    const regra = DETALHES_DO_LOGIN_EN.find(([re]) => re.test(detalhe));
    return regra ? regra[1](...(regra[0].exec(detalhe) ?? []).slice(1)) : detalhe;
  },
  inconclusivaAdd: (detalhe) => `login check inconclusive (${detalhe}); the next dispatch checks again`,
  semConferenciaAdd: (detalhe) => `login without a prior check (${detalhe}); the profile joins the rotation`,
  pagoAdd: (detalhe) => `paid provider (${detalhe}); never receives a dispatch`,
  semLoginAdd: (detalhe) => `no login (${detalhe}); out of the rotation`,
  usoRemove: 'usage: ork accounts remove <id>',
  desativado: (id) => `Profile ${id} disabled: the directory and the CLI login stay where they are.`,
  perfilAtivoNaoExiste: (alvo) => `active profile "${alvo}" does not exist (see: \`ork accounts list\`)`,
  resultadoCheck: (id, runtime, situacao) => `${id} (${runtime}): ${situacao}`,
  inconclusivaCheck: (detalhe) => `login check inconclusive, state kept (${detalhe})`,
  semConferenciaCheck: (detalhe) => `login without a prior check, state kept (${detalhe})`,
  pagoCheck: (detalhe) => `paid provider, never dispatches (${detalhe})`,
  semLoginCheck: (detalhe) => `no login (${detalhe})`,
  usoCheckDetalhe: 'usage: ork accounts check [<id>] [--detalhe] [--json]',
  prontidaoTitulo: 'Readiness by profile',
  prontidaoPerfil: (id) => `  ${id}`,
  prontidaoDimensoes: (authentication, adapter, mcp, consent, result) =>
    `    authentication: ${authentication}; adapter: ${adapter}; MCP: ${mcp}; consent: ${consent}; readiness: ${result}`,
  prontidaoEstados: { pronta: 'ready', incompleta: 'incomplete', desconhecida: 'unknown', naoAplicavel: 'not applicable' },
  tipoDeLimite: (tipo) => ({ sessao: 'session', semanal: 'weekly', 'gasto-admin': 'admin-defined spend',
    outro: 'other limit', nenhum: 'no observed limit' }[tipo] ?? tipo),
  limiteDaConta: (limite) => `limit: ${limite}`,
  cotaMedida: (usada, limite, unidade) =>
    `${usada}/${limite}${unidade === '%' ? '%' : ` ${unidade ?? 'units'}`} (measured by the runtime)`,
  cotaIndisponivel: 'not exposed by the runtime',
  cotaDaConta: (cota) => `quota: ${cota}`,
  sessaoSemVinculo: (sessao) => `session:${sessao}`,
  cargaDaConta: (carga) => `running now: ${carga}`,
  cargaVazia: 'running now: nothing',
  cargaInconclusiva: 'running now: inconclusive inventory',
  voltaEm: (quando) => `returns: ${quando}`,
  voltaSemMedida: 'returns: no measured deadline',
  inventarioConclusivo: 'conclusive inventory',
  inventarioInconclusivo: 'inconclusive inventory',
  sessoesVivas: (estado) => `  live sessions: ${estado}`,
  semSessoesVivas: '    no live session',
  sessaoViva: (sessao) => `    session ${sessao}`,
  threadsDaSessao: (threads) => `      threads: ${threads}`,
  sessaoSemThreads: '      threads: none',
  horarioDeEsgotamento: (quando) => `  exhaustion time: ${quando}`,
  horarioDeVolta: (quando) => `  return time: ${quando}`,
  desconhecidoValor: 'unknown',
  marcaExpirada: 'expired mark cleared in this check',
  periodoInvalido: (erro) => `${erro} (use \`--desde\` 7d, 24h, 30m or an ISO date)`,
  desconhecido: (sub) => `unknown subcommand: accounts ${sub} (use list, add, remove, check or esgotamentos)`,
  esgotamentosTitulo: (desde, ate, intervalo) => `Account exhaustions  ${desde} to ${ate} ${intervalo}`,
  marcasVivas: (n) => `  live marks in the registry: ${n}`,
  marca: (conta, runtime, estado, desde, ate, projeto, motivo) =>
    `    account ${conta}  ${runtime}  ${estado} since ${desde}, ${ate === null ? 'no deadline' : `until ${ate}`}  seen in ${projeto} (${motivo})`,
  projetosLidos: (lista) => `  projects read: ${lista ?? 'none registered'}`,
  projetoLido: (nome, despachos) => `${nome} (${despachos === null ? 'off disk' : `${despachos} dispatch(es) with a profile`})`,
  despachosMarcados: (n) => `  dispatches on an account marked by another project: ${n}`,
  colunasDosDespachos: ['WHEN', 'PROJECT', 'THREAD', 'PHASE', 'PROFILE', 'ACCOUNT', 'MARKED BY'],
  limite: (limite) => `  limit: ${limite}`,
  limiteDoRelatorio: 'the registry only keeps live marks (a successful use, a rechecked login and an expired deadline clear the ' +
    'mark): the total is a floor, valid while the mark exists',
  inconclusiva: (detalhe) => `login check inconclusive: ${detalhe}`,
  vistoEmOutroProjeto: (detalhe) => `seen in another project: ${detalhe}`,
  uidIndisponivel: 'runtime.profiles.invalid: process uid unavailable',
  diretorioNaoNormalizado: 'runtime.profiles.invalid: the profile directory must be a normalized absolute path',
  idInvalido: 'runtime.profiles.invalid: a profile id takes letters, digits, dot, hyphen and underscore (up to 63)',
  despachoAusente: 'runtime.profiles.invalid: dispatch profile missing',
  runtimeDesconhecido: 'runtime.profiles.invalid: unknown profile runtime',
  despachoComCampo: 'runtime.profiles.invalid: dispatch profile with an unexpected field',
  perfilDeOutroRuntime: 'runtime.profiles.invalid: profile of another runtime',
  sensorDiverge: 'runtime.profiles.invalid: the sensor profile differs from the dispatch',
  pastaPrivada: 'runtime.profiles.invalid: the private folder must be 0700 and owned by this user',
  diretorioDeEstado: 'runtime.profiles.invalid: invalid state directory',
  dataInvalida: (campo) => `runtime.profiles.invalid: invalid ${campo}`,
  perfilInvalido: 'runtime.profiles.invalid: invalid profile',
  campoInesperado: 'runtime.profiles.invalid: unexpected field in the profile',
  estadoDesconhecido: 'runtime.profiles.invalid: unknown profile state',
  ultimaFalhaInvalida: 'runtime.profiles.invalid: invalid `ultimaFalha`',
  storeInvalido: 'runtime.profiles.invalid: invalid store',
  contratoEsperado: (contrato) => `runtime.profiles.invalid: contract ${contrato} expected`,
  idRepetido: 'runtime.profiles.invalid: repeated profile id',
  mesmoDiretorio: 'runtime.profiles.invalid: two profiles of the same runtime in the same directory',
  arquivoIlegivel: 'runtime.profiles.invalid: profiles file unreadable or a symbolic link',
  arquivoSemPermissao: 'runtime.profiles.invalid: the profiles file must be 0600 and owned by this user',
  arquivoJson: 'runtime.profiles.invalid: profiles file with invalid JSON',
  pastaTrocada: 'runtime.profiles.invalid: private folder swapped during the write',
  storeOcupado: 'runtime.profiles.busy: profile store busy; try again',
  perfilNaoExiste: (id) => `runtime.profiles.unknown: profile "${id}" does not exist (see: \`ork accounts list\`)`,
  diretorioInacessivel: (codigo) => `runtime.profiles.invalid: profile directory not accessible (${codigo})`,
  naoEDiretorio: 'runtime.profiles.invalid: the profile path is not a directory',
  outroUsuario: 'runtime.profiles.invalid: the profile directory belongs to another user',
  semLeituraEscrita: 'runtime.profiles.invalid: the profile directory lacks read and write access for this user',
  runtimeSemPerfil: (runtime) => `runtime.profiles.invalid: runtime "${runtime}" does not take a profile`,
  jaExiste: (id, desativadoEm) => `runtime.profiles.invalid: profile "${id}" already exists` +
    (desativadoEm !== null ? ` (disabled on ${desativadoEm}; reactivate it with the same \`--runtime\` and \`--dir\`)` : ''),
  jaHaPerfil: (runtime, dir) => `runtime.profiles.invalid: there is already a ${runtime} profile in ${dir}`,
  mesmoDiretorioDoPerfil: (dir, id, real) => `runtime.profiles.invalid: ${dir} is the same directory as profile "${id}" (${real})`,
  estaDesativado: (id) => `runtime.profiles.invalid: profile "${id}" is disabled`,
  cotaExigePrazo: 'runtime.profiles.invalid: an exhausted quota needs `esgotadoAte`',
  registroInvalido: 'runtime.profiles.invalid: invalid account registry',
  contaInvalida: 'runtime.profiles.invalid: invalid shared account',
  limiteNaoPublicado: (id) => `runtime.profiles.invalid: the limit of profile ${id} did not reach the shared ` +
    'account registry; nothing was applied, and the other projects keep the previous cap',
  limitesCompartilhadosInvalidos: (arquivo) => `runtime.profiles.invalid: the shared limit registry ${arquivo} exists ` +
    'and is invalid (owner, mode 0600 in a 0700 folder, size, contract ork.limites-de-contas/v1 or JSON); no dispatch ' +
    'is admitted and nothing is rewritten. Fix the file, or delete it and record each account limit again with ' +
    'ork accounts limite',
  usoLimite: 'usage: ork accounts limite <id> [<1-64>|nenhum] [--json]',
  limiteInvalido: (valor, maximo) =>
    `invalid limit: ${valor}; use an integer from 1 to ${maximo}, or nenhum to remove the limit`,
  limiteDefinido: (id, limite) =>
    `Profile ${id}: limit of ${limite} live session(s) on this machine. A dispatch without a free slot is refused with concurrency.profile-limit or waits with --esperar.`,
  limiteRetirado: (id) => `Profile ${id}: no live session limit; load rotation works as before.`,
  limiteFinito: (id, limite) => `Profile ${id}: limit of ${limite} live session(s).`,
  limiteAusente: (id) => `Profile ${id}: no live session limit.`,
  ocupacaoConhecida: (vivas, limite) => `  in use now: ${vivas} of ${limite}.`,
  ocupacaoInconclusiva: '  inconclusive inventory: the profile occupancy is unknown, and a limited dispatch waits for the source to answer.',
};
