# CHECK da RM-127, rodada 2

Revisão independente da correção da issue #367 no commit `b38b619a73fc1a67818f3935feaf2deae6c8b3ba`. O builder informou o bundle descendente `a953e0df`, enquanto o estado canônico aponta o último CHECK verde e o security scan para `b38b619a`. `ork_git_status` falhou por ENOBUFS, portanto o HEAD atual da worktree não foi confirmado pelo contrato nativo nesta sessão. A baseline oficial foi gravada antes do GO em `2e416c44a79671e1df0f9e2ae138df885d25583f`. Modo da rodada: Agile Check, conforme a linha `check` do estado da thread.

## Escopo e baseline

O escopo desta rodada é a correção de A1 em `core/src/ci-bundle-derivacao.ts`, os testes de A1 e A2 em `core/test/rm127-bundle-manifesto-head.test.ts`, a precedência RM-101 em `core/src/mcp-git.ts` e a coerência de `CHANGELOG.md`, guia, contrato e página RM-127.

A baseline estava verde para typecheck, build, testes, security scan e changelog. O relatório de segurança da baseline tinha zero achados novos. No HEAD revisado, o scan anterior executou as nove ferramentas declaradas e registrou quatro avisos novos de qualidade fora do laço, sem achado novo de segredo, dependência, SAST, IaC ou workflow. Dívida existente não foi atribuída à thread.

## Achado bloqueador

- A4 [blocker] docs/roadmap/RM-127-bundle-e-pista-concordam-sobre-manifesto-e-head.md:13 - A página declara `Código: Mesclado` no frontmatter e na tabela, mas a linha 72 diz que a página não afirma merge. O verificador documental confirma que o commit citado está em `main..HEAD` e que `Mesclado` só vale depois de entrar na `main`. O artefato público está contraditório e antecipa um estado que o SHIP ainda não provou.
  reproduce: `node core/dist/index.js docs verificar --pr`

## Correção de A1 e A2

A1 está fechada no código. `rodadaValeParaHead` executa o diff com `--raw`, `-z`, `--no-renames`, `--ignore-submodules=none` e `--no-relative`. A análise exige pares completos do raw diff, modo final `100644` e caminho iniciado exatamente por `.ork-ci/`. Assim:

- configuração `ignore = all` não esconde alteração de gitlink;
- `diff.relative=true` não esconde produto fora da subpasta;
- link simbólico, gitlink e modo executável são recusados pelo modo final;
- renomeações são decompostas em remoção e adição, e a remoção é recusada;
- caminhos com espaço continuam separados por NUL;
- caminho regular sob `.ork-ci/` permanece aceito.

Ensaio adicional em repositórios descartáveis:

```json
{
  "espaco_interno_regular": true,
  "modo_executavel": false,
  "renome_produto_para_bundle": false,
  "renome_dentro_do_bundle": false,
  "controle_bundle_regular": true
}
```

Os testes de A1 incluem controles que provam o defeito: o diff comum fica vazio com `ignore = all` e com `diff.relative=true`, enquanto a função corrigida recusa os dois casos. Remover cada opção central faz a asserção correspondente falhar. A2 usa commits de linhas distintas que diferem somente em `.ork-ci/`; o controle mostra que o diff isolado seria aceito e a ancestralidade recusa nos dois sentidos. Não há `skip` ou `todo` no arquivo.

## Precedência RM-101

Em `conferirBundleDerivado`, a decisão de HEAD é calculada antes da leitura de `bundle.derivacao`. A causa `head` produz `mcp.git.bundle.head.stale` antes de `bundle.receipt.missing`. As verificações de thread, bytes alterados, claims e verify conservam os códigos existentes. O teste RM-101 espera os códigos exatos, sem asserção genérica.

## Cinco eixos

### Correção

A1, A2 e A3 estão fechados. A regra de paths e modos é fechada por padrão e os controles exercitam o defeito real. A4 impede a passagem porque o pedido também exige documentação coerente.

### Segurança

Zero bloqueadores novos de segurança. O scan do HEAD registra zero achados novos no laço. Os quatro achados novos são `quality`, `medium` e `loop=false`: três avisos do ESLint sobre `process.env` em padrão já usado no núcleo e um erro do project service ao localizar o teste. Foram classificados como avisos de tooling pela sessão CHECK no evento `b493c15d-c06a-44db-b07c-852949dd988e`. `ork privado varrer --base 2e416c44a79671e1df0f9e2ae138df885d25583f --json` examinou 20 arquivos e 1784 linhas e retornou zero achados.

### Performance

A correção acrescenta opções aos mesmos processos Git e não cria laço, leitura de arquivo ou processo adicional. O custo permanece proporcional ao diff entre os commits. Comparação temporal antes e depois: `unavailable`, pois não houve bancada repetida na mesma máquina e esta revisão não afirma ganho.

### Manutenibilidade

A decisão continua em uma função única, com comentário explicando as configurações Git neutralizadas. Não foi observada duplicação nova nem mudança fora do escopo. Os quatro avisos do ESLint permanecem visíveis como dívida de tooling, sem serem apresentados como segurança limpa por omissão.

### Estilo

`npm --prefix core run build` e o markdownlint dos documentos afetados saíram com código 0. A entrada RM-127 do CHANGELOG, o guia, o contrato e a página não contêm travessão. A varredura de dado privado ficou limpa. A4 é divergência de narrativa, não erro de formatação.

## Testes e gates

- `npm --prefix core run build`: saída 0.
- `npm --prefix core run build:test`: saída 0.
- execução direta da suíte RM-127: 6 casos passaram; o sétimo foi impedido por `mcp.git.command.failed: git config nao executou (EPERM)` no worker deste sandbox.
- suíte RM-101: os 16 casos foram impedidos por `mcp.git.worker.incomplete` neste sandbox; por isso ela não conta como verde local nesta rodada.
- `node core/dist/index.js docs verificar --pr`: saída 0, com o aviso bloqueador da RM-127 descrito em A4.
- markdownlint dos quatro documentos afetados: zero erros.
- `ork_verify`, rodada `372d27d8-ad94-4b09-b2c0-c5676284c199`: falha tipada `fila-pesada.ocupada`; outra thread ocupava o único slot pesado. A rodada não foi repetida.
- `ork_git_status`: falhou com `git ls-files nao executou (ENOBUFS)`, dívida anterior já conhecida. Sem HEADs atuais fornecidos pelo contrato, SHIP não pode ser chamado.

O verify verde anterior informado pelo builder e as claims já marcadas como verificadas não substituem uma rodada terminal verde desta sessão. A falha tipada e A4 impedem CHECK, SHIP e MASTER.

## Auditoria de delegação

O CHECK atual tem sessão nativa e runtime distintos do GO imediatamente anterior, ambos verificados pelo núcleo. Não houve resposta em nome do dono, rebaixamento de bloqueador ou correção de produto pelo revisor. As duas classificações autônomas desta rodada foram enviadas ao ledger pelo transporte MCP.

Veredito: PRECISA DE MUDANÇA
