/**
 * RM-061, fatia F3b: a familia `docs` do catalogo de mensagens (`ork docs verificar|sincronizar` e o uso), o resumo da
 * verificacao, os achados e a sincronizacao. O pt-BR e a fonte; o ingles e tipado por ele. Sem import do nucleo.
 *
 * O que o `ork docs verificar` le nas paginas (chaves e valores do frontmatter, nomes das secoes, a linha
 * `> **Em uma frase:**`, marcadores) segue em pt-BR em qualquer lingua: so a mensagem muda. A mensagem e a correcao de
 * cada achado vao ao `--json` em pt-BR e so a impressao as remonta (G4); a regra (`docs.id.formato`) sai igual. O
 * travessao longo das frases pt-BR de antes fica como escape: nenhum arquivo do catalogo o traz literal.
 */

const TRAVESSAO = '\u2014';
const MUDANCAS_EN: Readonly<Record<string, string>> = { 'tabelas de estado': 'state tables', desatualizadas: 'outdated', regeradas: 'regenerated' };

export const DOCS_PT_BR = {
  // O resumo e a sincronizacao
  resumo: (paginas: number, features: number, itens: number, contexto: number) =>
    `Documentação: ${paginas} páginas ${TRAVESSAO} ${features} features, ${itens} itens de roadmap, ${contexto} de contexto`,
  semErro: (avisos: number) => `OK: nenhum erro de paridade${avisos ? ` · ${avisos} aviso(s) de leitura` : ''}`,
  reprovado: (erros: number, avisos: number) => `REPROVADO: ${erros} erro(s)${avisos ? ` · ${avisos} aviso(s)` : ''}`,
  tituloErros: 'Erros',
  tituloAvisos: 'Avisos',
  sincronizado: 'Sincronizado: a documentação já bate com o ledger e o git.',
  aAtualizar: (escreveu: boolean, itens: number, indices: number) =>
    `${escreveu ? 'Atualizado' : 'A atualizar'}: ${itens} item(ns) de roadmap, ${indices} índice(s).`,
  /** Uma mudanca da sincronizacao; o campo e os valores sao dado do `--json` e so a impressao os traduz. */
  linhaDaMudanca: (id: string, campo: string, de: string, para: string, fonte: string) =>
    `  ${id.padEnd(7)} ${campo}: ${de || TRAVESSAO} \u2192 ${para}  (${fonte})`,
  /** RM-083 (F1): a fonte das mudancas da escrita pos-merge, na worktree da thread que entrega o item. */
  fontePosMerge: (thread: string, base: string) => `estado pós-merge da thread ${thread}, candidato em ${base}..HEAD`,
  indice: (arquivo: string) => `  índice  ${arquivo}`,
  nadaGravado: 'Nada foi gravado. Para gravar: ork docs sincronizar --escrever',
  escopo: (escopo: string) => `Escopo: ${escopo}.`,
  escopoTodos: 'todo item do roadmap',
  escopoSo: (itens: string) => `so ${itens} (--so)`,
  escopoDaThread: (itens: string, thread: string) => `so ${itens}, o item da thread ${thread} desta worktree (--todos para todo item)`,
  usoSoSemItem: 'uso: ork docs sincronizar --so RM-NNN[,RM-MMM] (faltou o item depois de --so)',
  usoSoInvalido: (recebido: string) => `uso: ork docs sincronizar --so RM-NNN[,RM-MMM] (recebido: ${recebido})`,
  uso: 'uso: ork docs verificar [--json] [--pr] | sincronizar [--escrever] [--so RM-NNN] [--todos] | init',
  // Os achados
  semFrontmatter: 'página sem frontmatter YAML',
  semFrontmatterCorrecao: 'comece o arquivo com as chaves do modelo entre duas linhas ---',
  frontmatterInvalido: (erro: string) => `frontmatter inválido: ${erro}`,
  frontmatterNaoMapa: 'o frontmatter precisa ser um mapa de chaves',
  tipoDesconhecido: (tipo: string) => `tipo "${tipo}" desconhecido`,
  useUmDe: (valores: string) => `use um de: ${valores}`,
  useUmaDe: (valores: string) => `use uma de: ${valores}`,
  idForaDoPadrao: (id: string, tipo: string) => `ID "${id}" fora do padrão de ${tipo}`,
  formatoEsperado: (formato: string) => `formato esperado: ${formato}`,
  arquivoSemId: 'o nome do arquivo não começa pelo ID',
  renomeie: (id: string) => `renomeie para ${id}-<assunto>.md`,
  pastaErrada: (tipo: string, pasta: string) => `${tipo} mora em ${pasta}`,
  idRepetido: (arquivo: string) => `ID repetido: também em ${arquivo}`,
  idRepetidoCorrecao: 'IDs são estáveis e únicos; renumere o novo, nunca o antigo',
  baseAusente: (branch: string) => `branch base "${branch}" não encontrada: a paridade com o git ficou de fora`,
  baseAusenteCorrecao: 'rode com o histórico do git disponível (fetch-depth: 0 no CI)',
  baseRemotaIndisponivel: (detalhe: string) => detalhe,
  baseRemotaIndisponivelCorrecao: 'confira o acesso ao remoto e atualize a referência da branch base antes de repetir',
  faltaChave: (chave: string) => `falta a chave "${chave}"`,
  faltaChaveCorrecao: `copie a chave do modelo; lacuna é "A definir ${TRAVESSAO} responsável, prazo"`,
  estadoForaDoPadrao: (estado: string) => `estado "${estado}" fora do padrão`,
  categoriaForaDoPadrao: (categoria: string) => `categoria "${categoria}" fora do padrão`,
  estadoNaoMapa: 'estado do roadmap é um mapa de dimensões',
  dimensoes: (lista: string) => `dimensões: ${lista}`,
  faltaDimensao: (dim: string) => `falta a dimensão estado.${dim}`,
  faltaDimensaoCorrecao: 'o padrão atualiza cada dimensão separadamente',
  dimensaoForaDoPadrao: (dim: string, valor: string) => `estado.${dim} "${valor}" fora do padrão`,
  dimensaoDesconhecida: (dim: string) => `dimensão desconhecida estado.${dim}`,
  dataSemFuso: (chave: string, valor: string) => `${chave} "${valor}" não é ISO 8601 com fuso`,
  dataExemplo: 'exemplo: 2026-09-24T20:00:00-03:00',
  valorDoModelo: (onde: string, valor: string) => `valor do modelo não preenchido em ${onde}: ${valor}`,
  faltaTabela: (nome: string) => `falta ${nome} gerada do frontmatter`,
  faltaTabelaCorrecao: 'copie os marcadores do modelo e rode ork docs sincronizar --escrever',
  tabelaDiverge: (nome: string) => `${nome} diverge do frontmatter`,
  tabelaDivergeCorrecao: 'o estado se edita no frontmatter; rode ork docs sincronizar --escrever para regerar a tabela',
  nomeDaRelance: 'a linha de relance',
  nomeDoEstado: 'a tabela "Estado com evidências"',
  paiDeOutroNivel: (pai: string, tipo: string) => `pai "${pai}" não é do nível acima de ${tipo}`,
  paiNaoExiste: (pai: string) => `pai ${pai} não existe`,
  paiNaoExisteCorrecao: 'crie a página do pai ou corrija o ID',
  precisaDePai: (tipo: string) => `${tipo} precisa de pai`,
  citaInexistente: (chave: string, alvo: string, tipo: string) => `${chave} cita ${alvo}, que não existe como ${tipo}`,
  naoCitaDeVolta: (alvo: string, id: string) => `${alvo} não cita ${id} de volta`,
  naoCitaDeVoltaCorrecao: (id: string, chave: string, alvo: string) => `acrescente ${id} em ${chave} de ${alvo}`,
  linkQuebrado: (alvo: string) => `link quebrado: ${alvo}`,
  tituloSemId: 'o título (#) não começa pelo ID',
  tituloSemIdCorrecao: (id: string) => `# ${id} ${TRAVESSAO} <nome>: humano e agente acham a página pelo mesmo nome`,
  faltaFrase: 'falta a linha "> **Em uma frase:**" logo abaixo do título',
  faltaFraseCorrecao: 'escreva o que a página responde, antes de qualquer detalhe',
  fraseVazia: 'a frase de abertura está vazia',
  fraseLonga: (n: number, limite: number) => `a frase de abertura tem ${n} caracteres (limite ${limite})`,
  fraseLongaCorrecao: 'corte para uma ideia só; o resto vai em tópicos',
  faltaSecao: (secao: string) => `falta a seção "## ${secao}"`,
  faltaSecaoCorrecao: `se não se aplica, escreva dentro dela: Não aplicável ${TRAVESSAO} motivo`,
  campoDoModelo: (campo: string) => `campo do modelo não preenchido: [${campo}]`,
  campoDoModeloCorrecao: `preencha, ou escreva "A definir ${TRAVESSAO} responsável, prazo" / "Não aplicável ${TRAVESSAO} motivo"`,
  paragrafoLongo: (n: number) => `parágrafo com ${n} caracteres`,
  paragrafoLongoCorrecao: 'quebre em tópicos: uma ideia por linha',
  fontesNaoMapa: 'fontes é um mapa (codigo, testes, simbolos, contratos, comandos)',
  caminhoFora: (caminho: string) => `${caminho}: caminho fora do repositório`,
  caminhoForaCorrecao: 'use caminho relativo à raiz',
  caminhoNaoExiste: (caminho: string) => `${caminho} não existe no repositório`,
  caminhoNaoExisteCorrecao: 'a doc descreve o código que existe: corrija o caminho ou a página',
  simboloForaDoFormato: (simbolo: string) => `símbolo "${simbolo}" fora do formato arquivo#nome`,
  arquivoDoSimbolo: (arquivo: string, simbolo: string) => `${arquivo} não existe (símbolo ${simbolo})`,
  simboloAusente: (simbolo: string, arquivo: string) => `${simbolo} não aparece em ${arquivo}`,
  simboloAusenteCorrecao: 'o código mudou de nome ou a página ficou para trás',
  contratoAusente: (contrato: string) => `o contrato ${contrato} não aparece nos arquivos de fontes.codigo`,
  comandoAusente: (comando: string) => `o CLI não declara "${comando}"`,
  comandoAusenteCorrecao: 'confira `ork --help`: a doc descreve o CLI que existe',
  concluidoSemMerge: 'ciclo Concluído com código que não está Mesclado',
  concluidoSemTestes: 'ciclo Concluído com testes que não estão Aprovados',
  producaoSemMerge: 'deploy em Produção com código que não está Mesclado',
  bloqueadoSemMapa: 'Bloqueado exige o mapa "bloqueio"',
  bloqueadoSemMapaCorrecao: 'bloqueio: motivo, dependencia, responsavel, proxima_revisao',
  mescladoSemCommit: 'código Mesclado sem o commit do merge',
  mescladoSemCommitCorrecao: 'preencha evidencias.codigo.commit (ork docs sincronizar faz isso a partir do ledger e do git)',
  commitInexistente: (commit: string) => `o commit ${commit} não existe neste repositório`,
  commitForaDaBase: (commit: string, base: string) => `o commit ${commit} não está na ${base}: o merge não aconteceu`,
  commitForaDaBaseCorrecao: 'volte o estado.codigo para "PR aberto" ou "Branch criada" até o merge',
  // RM-083 (F1): o estado pós-merge que o PR de entrega leva, e o que chega à base sem o commit candidato.
  estadoProspectivo: (commit: string, base: string) =>
    `estado de candidata: o commit ${commit} está em ${base}..HEAD, e o Mesclado só vale quando ele entrar na ${base}`,
  estadoProspectivoCorrecao: (base: string) => `mescle o PR na ${base} com commit de merge, sem squash nem rebase`,
  prospectivoAusente: (thread: string, base: string) =>
    `o PR entrega a thread ${thread}, e o item não traz o estado pós-merge (estado.codigo Mesclado com um commit de ${base}..HEAD)`,
  prospectivoAusenteCorrecao: (thread: string) =>
    `rode ork docs sincronizar --escrever na worktree da thread ${thread}, commite a página e o índice e rode o verify de novo`,
  prospectivoAlheio: (commit: string, base: string, thread: string) =>
    `estado pós-merge com o commit ${commit} de ${base}..HEAD em item que o PR não entrega (sdlc.thread: ${thread || 'vazio'})`,
  prospectivoAlheioCorrecao: (base: string) =>
    `devolva estado.codigo e evidencias.codigo.commit ao que a ${base} diz: o estado pós-merge só vale no item da thread que o PR entrega`,
  commitSemCandidato: (commit: string, base: string, thread: string, merge: string, pr: boolean) =>
    `o commit ${commit} não está na ${base}, e a thread ${thread} entrou nela pelo merge ${merge}: o estado chegou sem o commit ` +
    `candidato (squash, rebase ou cópia da página)${pr ? ' (no PR, aviso: o push da main reprova)' : ''}`,
  commitSemCandidatoCorrecao: (base: string, id: string) =>
    `abra um PR de docs sobre a ${base} atualizada com ork docs sincronizar --escrever --so ${id}, que grava o merge como evidência`,
  mergeDaThread: (thread: string, base: string, merge: string, codigo: string, pr: boolean) =>
    `a thread ${thread} entrou na ${base} pelo merge ${merge} (ship(${thread})), e o estado.codigo diz "${codigo || 'vazio'}"` +
    (pr ? ' (no PR, aviso: o push da main reprova)' : ''),
  mergeDaThreadCorrecao: (base: string, id: string) =>
    `abra um PR de docs sobre a ${base} atualizada com ork docs sincronizar --escrever --so ${id} (o item e os índices); ` +
    'se o item tem outra fatia em curso, aponte sdlc.thread para a thread dela',
  indiceNaoGerado: 'o índice ainda não foi gerado',
  indiceNaoGeradoCorrecao: 'rode ork docs sincronizar --escrever',
  indiceDiverge: (pr: boolean) => `o índice diverge do frontmatter das páginas${pr ? ' (no PR, aviso: o push da main reprova)' : ''}`,
  indiceDivergeCorrecao: 'o índice é gerado do frontmatter: rode ork docs sincronizar --escrever e commite o índice',
};

export type MensagensDeDocs = typeof DOCS_PT_BR;

export const DOCS_EN: MensagensDeDocs = {
  resumo: (paginas, features, itens, contexto) =>
    `Documentation: ${paginas} pages (${features} feature(s), ${itens} roadmap item(s), ${contexto} context page(s))`,
  semErro: (avisos) => `OK: no parity error${avisos ? ` · ${avisos} reading warning(s)` : ''}`,
  reprovado: (erros, avisos) => `FAILED: ${erros} error(s)${avisos ? ` · ${avisos} warning(s)` : ''}`,
  tituloErros: 'Errors',
  tituloAvisos: 'Warnings',
  sincronizado: 'In sync: the documentation already matches the ledger and git.',
  aAtualizar: (escreveu, itens, indices) => `${escreveu ? 'Updated' : 'To update'}: ${itens} roadmap item(s), ${indices} index(es).`,
  linhaDaMudanca: (id, campo, de, para, fonte) => {
    const v = (x: string) => MUDANCAS_EN[x] ?? x;
    return `  ${id.padEnd(7)} ${v(campo)}: ${v(de) || '-'} \u2192 ${v(para)}  (${fonte})`;
  },
  fontePosMerge: (thread, base) => `post-merge state of thread ${thread}, candidate in ${base}..HEAD`,
  indice: (arquivo) => `  index   ${arquivo}`,
  nadaGravado: 'Nothing was written. To write: `ork docs sincronizar --escrever`',
  escopo: (escopo) => `Scope: ${escopo}.`,
  escopoTodos: 'every roadmap item',
  escopoSo: (itens) => `only ${itens} (\`--so\`)`,
  escopoDaThread: (itens, thread) => `only ${itens}, the item of thread ${thread} in this worktree (\`--todos\` for every item)`,
  usoSoSemItem: 'usage: ork docs sincronizar --so RM-NNN[,RM-MMM] (the item after `--so` is missing)',
  usoSoInvalido: (recebido) => `usage: ork docs sincronizar --so RM-NNN[,RM-MMM] (got: ${recebido})`,
  uso: 'usage: ork docs verificar [--json] [--pr] | sincronizar [--escrever] [--so RM-NNN] [--todos] | init',
  semFrontmatter: 'page without YAML frontmatter',
  semFrontmatterCorrecao: 'start the file with the template keys between two `---` lines',
  frontmatterInvalido: (erro) => `invalid frontmatter: ${erro}`,
  frontmatterNaoMapa: 'the frontmatter must be a map of keys',
  tipoDesconhecido: (tipo) => `unknown type "${tipo}"`,
  useUmDe: (valores) => `use one of: ${valores}`,
  useUmaDe: (valores) => `use one of: ${valores}`,
  idForaDoPadrao: (id, tipo) => `ID "${id}" does not follow the ${tipo} pattern`,
  formatoEsperado: (formato) => `expected format: ${formato}`,
  arquivoSemId: 'the file name does not start with the ID',
  renomeie: (id) => `rename it to ${id}-<subject>.md`,
  pastaErrada: (tipo, pasta) => `a ${tipo} lives in ${pasta}`,
  idRepetido: (arquivo) => `repeated ID: also in ${arquivo}`,
  idRepetidoCorrecao: 'IDs are stable and unique; renumber the new one, never the old one',
  baseAusente: (branch) => `base branch "${branch}" not found: git parity was left out`,
  baseAusenteCorrecao: 'run with the git history available (`fetch-depth: 0` in CI)',
  baseRemotaIndisponivel: (detalhe) => detalhe,
  baseRemotaIndisponivelCorrecao: 'check remote access and update the base branch reference before trying again',
  faltaChave: (chave) => `missing key "${chave}"`,
  faltaChaveCorrecao: 'copy the key from the template; a gap is written as `To be defined` with an owner and a deadline',
  estadoForaDoPadrao: (estado) => `state "${estado}" outside the standard`,
  categoriaForaDoPadrao: (categoria) => `category "${categoria}" outside the standard`,
  estadoNaoMapa: 'the roadmap state is a map of dimensions',
  dimensoes: (lista) => `dimensions: ${lista}`,
  faltaDimensao: (dim) => `missing dimension estado.${dim}`,
  faltaDimensaoCorrecao: 'the standard updates each dimension separately',
  dimensaoForaDoPadrao: (dim, valor) => `estado.${dim} "${valor}" outside the standard`,
  dimensaoDesconhecida: (dim) => `unknown dimension estado.${dim}`,
  dataSemFuso: (chave, valor) => `${chave} "${valor}" is not ISO 8601 with a timezone`,
  dataExemplo: 'example: 2026-09-24T20:00:00-03:00',
  valorDoModelo: (onde, valor) => `template value not filled in at ${onde}: ${valor}`,
  faltaTabela: (nome) => `missing ${nome} generated from the frontmatter`,
  faltaTabelaCorrecao: 'copy the markers from the template and run `ork docs sincronizar --escrever`',
  tabelaDiverge: (nome) => `${nome} differs from the frontmatter`,
  tabelaDivergeCorrecao: 'the state is edited in the frontmatter; run `ork docs sincronizar --escrever` to regenerate the table',
  nomeDaRelance: 'the summary row',
  nomeDoEstado: 'the "Estado com evidências" table',
  paiDeOutroNivel: (pai, tipo) => `parent "${pai}" is not from the level above ${tipo}`,
  paiNaoExiste: (pai) => `parent ${pai} does not exist`,
  paiNaoExisteCorrecao: 'create the parent page or fix the ID',
  precisaDePai: (tipo) => `a ${tipo} needs a parent`,
  citaInexistente: (chave, alvo, tipo) => `${chave} cites ${alvo}, which does not exist as a ${tipo}`,
  naoCitaDeVolta: (alvo, id) => `${alvo} does not cite ${id} back`,
  naoCitaDeVoltaCorrecao: (id, chave, alvo) => `add ${id} to ${chave} of ${alvo}`,
  linkQuebrado: (alvo) => `broken link: ${alvo}`,
  tituloSemId: 'the title (#) does not start with the ID',
  tituloSemIdCorrecao: (id) => `\`# ${id}\` followed by the name: people and agents find the page by the same name`,
  faltaFrase: 'missing the "> **Em uma frase:**" line right below the title',
  faltaFraseCorrecao: 'write what the page answers, before any detail',
  fraseVazia: 'the opening sentence is empty',
  fraseLonga: (n, limite) => `the opening sentence has ${n} characters (limit ${limite})`,
  fraseLongaCorrecao: 'cut it down to one idea; the rest goes into bullets',
  faltaSecao: (secao) => `missing section "## ${secao}"`,
  faltaSecaoCorrecao: 'if it does not apply, write inside it: `Not applicable: reason`',
  campoDoModelo: (campo) => `template field not filled in: [${campo}]`,
  campoDoModeloCorrecao: 'fill it in, or write `To be defined: owner, deadline` or `Not applicable: reason`',
  paragrafoLongo: (n) => `paragraph with ${n} characters`,
  paragrafoLongoCorrecao: 'break it into bullets: one idea per line',
  fontesNaoMapa: 'fontes is a map (codigo, testes, simbolos, contratos, comandos)',
  caminhoFora: (caminho) => `${caminho}: path outside the repository`,
  caminhoForaCorrecao: 'use a path relative to the root',
  caminhoNaoExiste: (caminho) => `${caminho} does not exist in the repository`,
  caminhoNaoExisteCorrecao: 'the doc describes the code that exists: fix the path or the page',
  simboloForaDoFormato: (simbolo) => `symbol "${simbolo}" is not in the file#name format`,
  arquivoDoSimbolo: (arquivo, simbolo) => `${arquivo} does not exist (symbol ${simbolo})`,
  simboloAusente: (simbolo, arquivo) => `${simbolo} does not appear in ${arquivo}`,
  simboloAusenteCorrecao: 'the code changed its name or the page fell behind',
  contratoAusente: (contrato) => `the contract ${contrato} does not appear in the fontes.codigo files`,
  comandoAusente: (comando) => `the CLI does not declare "${comando}"`,
  comandoAusenteCorrecao: 'check `ork --help`: the doc describes the CLI that exists',
  concluidoSemMerge: 'cycle Concluído with code that is not Mesclado',
  concluidoSemTestes: 'cycle Concluído with tests that are not Aprovados',
  producaoSemMerge: 'deploy in Produção with code that is not Mesclado',
  bloqueadoSemMapa: 'Bloqueado needs the "bloqueio" map',
  bloqueadoSemMapaCorrecao: 'add the `bloqueio` map with motivo, dependencia, responsavel and proxima_revisao',
  mescladoSemCommit: 'code Mesclado without the merge commit',
  mescladoSemCommitCorrecao: 'fill in evidencias.codigo.commit (`ork docs sincronizar` does it from the ledger and git)',
  commitInexistente: (commit) => `commit ${commit} does not exist in this repository`,
  commitForaDaBase: (commit, base) => `commit ${commit} is not in ${base}: the merge did not happen`,
  commitForaDaBaseCorrecao: 'set estado.codigo back to "PR aberto" or "Branch criada" until the merge',
  estadoProspectivo: (commit, base) =>
    `candidate state: commit ${commit} is in ${base}..HEAD, and Mesclado only holds once it enters ${base}`,
  estadoProspectivoCorrecao: (base) => `merge the PR into ${base} with a merge commit, without squash or rebase`,
  prospectivoAusente: (thread, base) =>
    `the PR delivers thread ${thread}, and the item does not carry the post-merge state (estado.codigo Mesclado with a commit from ${base}..HEAD)`,
  prospectivoAusenteCorrecao: (thread) =>
    `run \`ork docs sincronizar --escrever\` in the worktree of thread ${thread}, commit the page and the index, and run the verify again`,
  prospectivoAlheio: (commit, base, thread) =>
    `post-merge state with commit ${commit} from ${base}..HEAD in an item the PR does not deliver (sdlc.thread: ${thread || 'empty'})`,
  prospectivoAlheioCorrecao: (base) =>
    `restore estado.codigo and evidencias.codigo.commit to what ${base} says: the post-merge state only holds in the item of the thread the PR delivers`,
  commitSemCandidato: (commit, base, thread, merge, pr) =>
    `commit ${commit} is not in ${base}, and thread ${thread} entered it through merge ${merge}: the state arrived without the ` +
    `candidate commit (squash, rebase or a copied page)${pr ? ' (in the PR, a warning: the push to main fails)' : ''}`,
  commitSemCandidatoCorrecao: (base, id) =>
    `open a docs PR on the updated ${base} with \`ork docs sincronizar --escrever --so ${id}\`, which records the merge as the evidence`,
  mergeDaThread: (thread, base, merge, codigo, pr) =>
    `thread ${thread} entered ${base} through merge ${merge} (ship(${thread})), and estado.codigo says "${codigo || 'empty'}"` +
    (pr ? ' (in the PR, a warning: the push to main fails)' : ''),
  mergeDaThreadCorrecao: (base, id) =>
    `open a docs PR on the updated ${base} with \`ork docs sincronizar --escrever --so ${id}\` (the item and the indexes); ` +
    'if the item has another slice in progress, point `sdlc.thread` to its thread',
  indiceNaoGerado: 'the index was not generated yet',
  indiceNaoGeradoCorrecao: 'run `ork docs sincronizar --escrever`',
  indiceDiverge: (pr) => `the index differs from the frontmatter of the pages${pr ? ' (in the PR, a warning: the push to main fails)' : ''}`,
  indiceDivergeCorrecao: 'the index is generated from the frontmatter: run `ork docs sincronizar --escrever` and commit the index',
};
