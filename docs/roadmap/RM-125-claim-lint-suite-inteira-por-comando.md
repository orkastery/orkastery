---
id: RM-125
tipo: roadmap
titulo: Lint da suíte inteira avalia o comando que roda
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-22T13:23:48-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: "9644591"
    pr: 390
sdlc:
  thread: ork-issue374fix
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-125: Lint da suíte inteira avalia o comando que roda

> **Em uma frase:** a regra `suite-inteira` acusa o comando que executa a suíte e deixa livre o texto que só a cita, como o padrão de um `grep`.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem cadastra claims recebia o achado `suite-inteira` num comando que não roda a suíte. A regra aplicava uma expressão regular ao texto do comando, com os argumentos entre aspas incluídos, e o `ork ci prepare` recusa claim nova com esse achado.
- **Evidências e fonte:** [issue #374](https://github.com/orkastery/orkastery/issues/374), com o comando `grep -q "cd pkg && npm test" pkg/README.md`, e o comentário de triagem nela.
- **Objetivo/OKR:** aceitar a claim que confere um texto sobre a suíte e continuar acusando a claim que executa a suíte.
- **Hipótese:** se a regra analisar a estrutura do comando antes de acusar, o texto que é só dado de outro programa fica livre, porque a análise separa o que é executado do que é argumento.
- **Métrica principal / linha de base / meta / janela / fonte:** quatro grupos de casos em `core/test/rm125-suite-inteira.test.ts`. Na regra anterior, `RM125-TEXTO` e `RM125-IMPRESSO` falham, e `RM125-REAL` e `RM125-LIMITE` passam. A meta é os quatro passarem, sem caso pulado.
- **Métricas de proteção:** os seis arquivos de teste existentes do lint passam sem edição, e os mutantes M1 a M18 são derrubados pelo teste novo.

## Escopo e validação

- **Incluído:** a análise do comando na regra `suite-inteira`, em `core/src/claim-lint.ts`, com teste, mutantes, entrada no CHANGELOG e esta página.
- **Fora de escopo:** o gate `claims.retirada-sem-substituta`, as outras regras do lint, schema, severidade, CLI, MCP, interface visual e formas que a regra já não acusava, como `pnpm test`.
- **Entregáveis e critérios de aceite:**
  - `RM125-TEXTO`: o padrão de uma busca, o filtro do `jq` e o código que só compara ou imprime o texto ficam livres.
  - `RM125-IMPRESSO`: o texto de `echo` e `printf` fica livre quando a saída não segue para um programa que possa executá-la nem para um arquivo.
  - `RM125-REAL`: as chamadas diretas e o texto entregue a quem o executa, como em `bash -lc 'cd x && npm test'`, continuam acusados.
  - `RM125-LIMITE`: as exceções vigentes, o `trecho` do achado e a regra `ref-local-do-ramo-base` não mudam; o comando que a análise não entende por inteiro continua acusado.
- **Piloto, medição e critérios de expansão/interrupção:** a mudança só avança com claims, build, verify oficial e CHECK verdes.

## Limites aceitos

- **Perda aceita:** código de `node -e` ou `python3 -c` que chama a suíte por um módulo próprio, sem marca de criação de processo no texto, deixa de ser acusado.
- **Sobra aceita:** continuam acusados, como antes, o texto citado em `sed`, `awk` ou programa desconhecido, o texto guardado em variável, o documento embutido (`<<`) e o texto gravado em arquivo.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção da issue #374, executada por tarefas atômicas do PLAN em 2026-12-21, sem pontuação pública.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, documentação, verify oficial, CHECK e entrega pelos gates do núcleo, sem promessa de data de publicação.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial e CHECK da thread; Manutenção do núcleo revisa.
- **Premissas / riscos / mitigação:** a análise nova só retira achado, nunca acrescenta. O risco é liberar uma chamada real; aspas sem par, documento embutido e aninhamento acima de 8 níveis continuam acusados.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** registradas no ledger da thread `ork-issue374fix`, tomadas no modo `#Auto` em 2026-12-21:
  - D6, evento `5392c996`: a expressão regular continua como primeiro filtro e fonte do `trecho`; o separador de comandos usado pelas outras regras não muda.
  - D9, evento `4896289e`: a lista de programas de texto é fechada; `sed`, `awk` e programas desconhecidos continuam acusados.
  - D10, evento `7161bbec`: o texto impresso só é acusado quando a própria saída é entregue a quem pode executá-la; o caso inconclusivo é acusado.

## Estado com evidências

A entrega entrou na `main` pelo PR #390 e saiu na 0.6.28. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-22 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-22 | Manutenção do núcleo |
| Código | Mesclado | commit `9644591` · PR #390 | 2026-12-22 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-22 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-22 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-22 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-22 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que cadastram claims.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN no modo `#Auto`; o CHECK independente revisa o HEAD. Não houve aprovação humana registrada até esta página.
- **Próxima ação, responsável e prazo:** acompanhar relatos sobre a regra `suite-inteira`; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-21 | Item criado com a análise do comando na regra `suite-inteira` | [issue #374](https://github.com/orkastery/orkastery/issues/374), GOAL e PLAN da thread | condução #Auto da thread |
| 2026-12-22 | Entrega entrou na main pelo PR #390 e saiu na 0.6.28 | PR #390 e seção 0.6.28 do CHANGELOG | versão 0.6.28 |
