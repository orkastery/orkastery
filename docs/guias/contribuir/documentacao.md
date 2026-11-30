# Documentação

> **Em uma frase:** cada tipo de texto tem uma pasta, produto e roadmap são conferidos contra o código em todo PR, e a página cita o comando em vez do número.

## Onde cada doc mora

| O que | Onde | Idioma |
| --- | --- | --- |
| Entrada do repositório | [README.md](../../../README.md), espelhado em [README.pt-BR.md](../../../README.pt-BR.md) | Inglês, com o espelho em português |
| README do pacote npm | [core/README.md](../../../core/README.md) | Inglês |
| Primeiro uso | [docs/comecar](../../comecar/quickstart.md) | pt-BR |
| Uma tarefa por página | [docs/guias](../../README.md#guias) | pt-BR |
| Como contribuir | esta pasta, com o índice em [CONTRIBUTING.md](../../../CONTRIBUTING.md) | pt-BR, índice com nota em inglês |
| Comandos e contratos | [docs/referencia](../../referencia/cli.md) | pt-BR |
| Vocabulário e arquitetura | [docs/conceitos](../../conceitos/visao-geral.md) | pt-BR |
| O que o produto faz hoje | [docs/produto](../../produto/README.md), com frontmatter | pt-BR |
| O que vem, com estado provado | [docs/roadmap](../../roadmap/README.md), um arquivo por item | pt-BR |
| As regras de escrita | [docs/padroes](../../padroes/documentacao-de-produto.md) | pt-BR |
| Mudanças por versão | [CHANGELOG.md](../../../CHANGELOG.md) | pt-BR |

## Padrão de escrita

- Português do Brasil, sem travessão longo (U+2014): use vírgula, dois-pontos ou parênteses.
- Resposta primeiro: logo abaixo do título, a linha `> **Em uma frase:**`. Em produto e roadmap ela é obrigatória.
- Uma ideia por linha: tópico em vez de parágrafo longo.
- Cite o comando, não o número. "Rode `npm --prefix core run test:ci`" não envelhece; "a suíte tem tantos testes" envelhece no próximo PR.
- Nome de código, comando, flag e caminho em crase, exatos.
- Nada pessoal: sem caminho da sua máquina, e-mail ou nome de cliente. O repositório é público.
- As regras completas estão nos padrões de [documentação](../../padroes/documentacao-de-produto.md) e de [roadmap](../../padroes/roadmap-de-produto.md).

## Paridade

- **Com o código:** página de produto e item de roadmap têm frontmatter. O `ork docs verificar` reprova fonte que não existe, comando que o CLI não declara, commit de merge fora da `main` e seção esquecida.
- **Com o merge:** o PR de entrega leva o estado que o item tem depois do merge. Antes do verify final do GO, rode `ork docs sincronizar --escrever` na worktree da thread: o item dela recebe `codigo: Mesclado` com um commit da própria branch, a fase e o status da entrega, as tabelas e o índice; commite a página e o índice. Neste repositório, enquanto o `ork` instalado for de uma versão sem esse escritor, rode o CLI compilado da branch, depois de trazer a `origin/main`: `node core/dist/index.js docs sincronizar --escrever`. No PR, o CI roda `ork docs verificar --pr`, que avisa esse estado de candidata (`docs.estado.prospectivo`) e reprova o PR que entrega a thread sem ele, ou que leva o estado a item de outra thread (`docs.paridade.prospectivo`). Mescle com commit de merge: squash ou rebase levam o estado sem o commit, e o push da `main` reprova em `docs.paridade.git`, que nos PRs das outras frentes só avisa; aí a saída é o PR de docs, numa branch nova sobre a `origin/main` atualizada, com `ork docs sincronizar --escrever --so RM-NNN`.
- **Com o git:** as tabelas entre os marcadores `ork-docs:` saem do frontmatter, e o `ork docs verificar` reprova quando elas divergem. Mudou o frontmatter de um item? Regere as tabelas do item com `--so`, confira o diff e commite só o item que você mudou (na worktree de uma thread, o padrão já é o item dela):

<!-- checagem: citado -->

```bash
node core/dist/index.js docs sincronizar --escrever --so RM-NNN
```

- **De idioma:** `README.md` e `README.pt-BR.md` mudam juntos, no mesmo PR. O resto de `docs/` é pt-BR.

## Como o site usa este texto

- Os sites [orkastery.com](https://orkastery.com) e [orkmind.com](https://orkmind.com) são mantidos pela equipe. As páginas de documentação saem destes arquivos, sem cópia manual: o site guarda a impressão digital de cada fonte e a revisão editorial da página em cada língua.
- A sua mudança aparece no site na revisão seguinte, depois da revisão nas três línguas. Por isso a correção vai sempre aqui, na fonte.
- A página do site está errada e a fonte aqui está certa? Abra a issue neste repositório e cite o endereço da página.

## Comandos nos guias

- Todo bloco `bash` destes guias roda, da raiz, na checagem completa, e precisa sair 0. Cada linha roda num `bash -c` próprio: `cd`, `export` e `alias` não passam para a linha seguinte.
- Comando que usa rede, tem efeito fora da máquina ou pede uma thread real vai num bloco precedido da linha `<!-- checagem: citado -->`. Ele não roda.
- Em todo PR, a suíte do CI confere que o que os guias citam existe: subcomando do `ork`, script npm, rótulo e link dos modelos. Rodar os blocos é a checagem completa, que você roda ao mudar os guias.
- A checagem roda os blocos com o seu ambiente: rode só sobre guias que você leu.

## Conferir antes do PR

```bash
core/node_modules/.bin/markdownlint-cli2
node core/dist/index.js docs verificar
node core/scripts/checar-links.cjs
```

São os passos do check `documentacao (markdownlint e paridade)`. Mexeu em `CONTRIBUTING.md` ou nesta pasta? Rode também a checagem dos comandos, que leva o tempo da suíte porque roda a suíte:

<!-- checagem: citado -->

```bash
node core/scripts/checar-comandos-dos-guias.cjs
```

## Próximo passo

[Lint e estilo](lint-e-estilo.md).

Índice dos guias: [CONTRIBUTING](../../../CONTRIBUTING.md).
