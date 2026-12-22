---
id: RM-130
tipo: roadmap
titulo: Git do MCP sem teto fixo de saída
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
    commit: 323b48a
    pr: 393
sdlc:
  thread: ork-gitlimite
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-130: Git do MCP sem teto fixo de saída

> **Em uma frase:** `ork_git_status` e `ork_git_commit` funcionam em repositórios grandes, até um limite de memória declarado, e acima dele recusam com um código próprio.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz threads pelo MCP em repositórios com muitos arquivos não conseguia consultar o estado do Git nem fazer commit. Dois tetos fixos causavam a recusa, descritos na próxima seção.
- **Evidências e fonte:** medição neste repositório em 2026-12-22. `git ls-files --stage` devolveu 264129 bytes para 2942 arquivos, acima do teto de 262144 bytes, e `ork_git_status` passou a recusar.
- **Objetivo/OKR:** consultar e registrar trabalho pelo MCP em repositório de qualquer quantidade de arquivos, dentro do limite de memória e dos prazos declarados.
- **Hipótese:** se os dois tetos derem lugar a um limite de memória por comando, então a consulta e o commit deixam de falhar em repositórios como este, porque a saída inteira do Git passa a caber no limite.
- **Métrica principal / linha de base / meta / janela / fonte:** recusas por tamanho nos repositórios de teste com lista acima de 256 KiB ou de 4096 nomes; linha de base de recusa nos dois casos; meta de zero; medida pela suíte `rm130-git-sem-teto-de-saida` em cada verify.
- **Métricas de proteção:** gitlink e filtro efetivo continuam recusados em qualquer posição da lista, e saída cortada nunca é usada.

## Os dois tetos

| Teto anterior | Recusa que causava |
| --- | --- |
| 256 KiB de saída por comando Git | `mcp.git.command.failed: git ls-files interrompido por SIGKILL (ENOBUFS)` |
| 4096 nomes no inventário de atributos | `mcp.git.execution-profile.unsupported: inventario de atributos` |

Corrigir só o primeiro manteria a recusa em repositórios com mais de 4096 arquivos. Por isso os dois saem juntos.

## Escopo e validação

- **Incluído:** limite de 64 MiB de saída por comando Git no MCP, recusa `mcp.git.output.limit` com o subcomando e o limite, fim da contagem de 4096 nomes, remoção de `docs/check.md`, teste que impede a volta de artefato de fase em `docs/`, referência do CLI nas duas línguas e CHANGELOG.
- **Fora de escopo:** limite de entradas de metadados do Git, prazos dos comandos e do commit, recusas de hook, configuração, filtro, gitlink e link, histórico antigo de `docs/check.md`, nomes dos artefatos de fase na pasta da thread e limite de arquivos do SHIP pelo MCP.
- **Entregáveis e critérios de aceite:** cada grupo de casos da suíte `rm130-git-sem-teto-de-saida` prova um critério.
  - `RM130-STATUS`: a consulta devolve os HEADs reais com a lista de arquivos acima de 256 KiB.
  - `RM130-COMMIT`: no mesmo cenário, o commit leva só o caminho pedido e o estado é auditado.
  - `RM130-NOMES`: mais de 4096 arquivos são aceitos; gitlink e filtro efetivo no fim da lista continuam recusados.
  - `RM130-MEMORIA`: 64 MiB passam, um byte a mais recusa com `mcp.git.output.limit`, e prazo estourado continua em `mcp.git.command.failed`.
  - `RM130-ARTEFATO`: `docs/` na raiz não versiona `check.md`, `goal.md` nem `plan.md`.
- **Piloto, medição e critérios de expansão/interrupção:** o merge depende do verify oficial e do CHECK independente. Se gitlink ou filtro efetivo passar a ser aceito, a correção volta ao GO.

## Limites conhecidos

- **SHIP pelo MCP:** `ork_ship` ainda aceita no máximo 4096 arquivos no conjunto das árvores da entrega. Acima disso, recusa com `mcp.ship.tree.unsupported`. Esse limite continua depois desta entrega.
- **Prazos:** os prazos por comando Git e do commit não mudam. Um repositório muito grande pode parar por prazo antes de chegar a 64 MiB.
- **Memória:** o limite vale para cada comando, e uma mesma operação pode guardar mais de uma saída ao mesmo tempo.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de defeito que bloqueava a consulta e o commit pelo MCP neste repositório, por tarefas atômicas do PLAN aprovado em 2026-12-22, sem pontuação.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, verify oficial, CHECK e entrega pelos gates do núcleo, sem data de publicação prometida.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial da thread; Manutenção do núcleo revisa no CHECK.
- **Premissas / riscos / mitigação:** o consumo de memória cresce com o repositório; o limite por comando impede crescimento sem fim. Reverter os commits devolve o comportamento anterior, sem dado a migrar.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** decisões da condução #Auto em 2026-12-22, resumidas abaixo.

| Decisão | Resumo |
| --- | --- |
| D1 | Um só limite de memória, de 64 MiB por comando. Leitura em fluxo foi descartada, porque a conferência de atributos precisa da lista inteira. |
| D2 | Passar do limite tem código próprio, `mcp.git.output.limit`, e a saída parcial é descartada. |
| D3 | A contagem de 4096 nomes sai na mesma entrega. |
| D4 | A proteção contra artefato de fase em `docs/` é um teste deste repositório e não muda o commit em outros projetos. |
| D5 | O item usa o número RM-130. |
| D6 | O teste do limite usa saída real acima de 64 MiB, sem opção interna para reduzir o limite. |
| D7 | Enquanto o núcleo instalado tiver o defeito, a condução faz o commit de cada tarefa. |
| D8 | O limite de 4096 arquivos do SHIP fica fora e é declarado na documentação. |
| D9 | Quatro provas fracas são substituídas por provas mais estritas antes do fecho. |
| D10 | A própria implementação gera o bundle do verify, com a restrição da D11. |
| D11 | O bundle fica sozinho em um commit, e a condução só o fecha se o defeito conhecido impedir o MCP. |
| D12 | Nenhuma edição começa sem cobertura da varredura de segurança. |
| D13 | Código e referência do CLI ficam em commits separados. |
| D14 | O teste de artefato de fase vale antes e depois do commit que remove o arquivo. |

## Estado com evidências

A entrega entrou na `main` pelo PR #393 e saiu na 0.6.28. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-22 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-22 | Manutenção do núcleo |
| Código | Mesclado | commit `323b48a` · PR #393 | 2026-12-22 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-22 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-22 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-22 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-22 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que usam o ork pelo MCP.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN no modo `#Auto`; o CHECK independente revisa o resultado.
- **Próxima ação, responsável e prazo:** acompanhar relatos sobre o Git do MCP em repositórios grandes; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-22 | Item criado com o limite de memória por comando e o fim dos dois tetos fixos | medição neste repositório, GOAL e PLAN | condução #Auto da thread |
| 2026-12-22 | Entrega entrou na main pelo PR #393 e saiu na 0.6.28 | PR #393 e seção 0.6.28 do CHANGELOG | versão 0.6.28 |
