---
id: RM-119
tipo: roadmap
titulo: Adaptadores e Git do MCP compatíveis com configurações do projeto
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-18T10:00:00-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Produção
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue356hook
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: c963148
    pr: 370
---

# RM-119: Adaptadores e Git do MCP compatíveis com configurações do projeto

> **Em uma frase:** os hooks mantêm o formato de módulo esperado e o MCP aceita metadados passivos de remotos sem liberar configuração Git ativa.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** projetos com `type: module` podiam mudar a interpretação dos hooks CommonJS instalados, enquanto metadados passivos gravados por ferramentas de forja bloqueavam o perfil Git do MCP.
- **Evidências e fonte:** casos RM119 do adaptador, do doctor e do perfil Git, mais as claims e a rodada oficial da thread.
- **Objetivo/OKR:** manter os hooks executáveis sob configuração ESM do projeto, diagnosticar instalações incompatíveis antes do despacho e aceitar somente as duas subchaves passivas decididas.
- **Hipótese:** fronteiras CommonJS instaladas e conferidas pelo recibo isolam os hooks, e uma lista positiva restrita preserva a segurança do perfil Git.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-119 e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** nenhuma execução de hook no diagnóstico, nenhuma subchave Git ativa aceita, nenhum arquivo alheio sobrescrito e nenhum retrato regenerado.

## Escopo e validação

- **Incluído:** fronteira CommonJS na raiz do plugin Claude Code e em `.codex/hooks`, reparo por reinstalação, diagnóstico do tipo efetivo e as subchaves `remote.<nome>.gh-resolved` e `remote.<nome>.glab-resolved-head` no perfil Git comum.
- **Fora de escopo:** converter hooks para ESM, aceitar outras subchaves Git, mudar autorização de runtime, publicar versão ou alterar o transporte de SHIP.
- **Entregáveis e critérios de aceite:** instalação e reinstalação preservam o recibo, o doctor falha sem executar hook, destinos incompatíveis ficam fora da seleção automática, subchaves ativas são recusadas antes de efeito e os contratos públicos permanecem bilíngues.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só avança com build, casos focados, mutantes, claims e verify oficial verdes.

O diagnóstico usa o `package.json` mais próximo dentro da raiz canônica do adaptador. Fronteira ausente, inválida ou incompatível orienta `ork adapter install claude-code` e exclui o destino da escada e do retry até a reinstalação. O hook não é executado durante essa leitura.

As duas chaves passivas seguem os mesmos limites de tamanho e controles de `remote.<nome>.url`. O contrato vale para status, commit, SHIP, preparo de CI e consulta de experiência. `uploadpack`, `receivepack`, `pushurl` e qualquer outra subchave continuam recusadas antes de efeito.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de portabilidade executada em tarefas atômicas pelo PLAN aprovado da thread.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.26; fronteiras, doctor, perfil Git, documentação, mutantes e verify oficial.
- **Dependências e bloqueios (ID, owner, próxima revisão):** os gates da thread e o verify oficial controlam o avanço da candidata.
- **Premissas / riscos / mitigação:** um `package.json` inválido ou indeterminado nunca é tratado como saudável; a lista positiva impede que metadados passivos ampliem a superfície Git ativa.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 a D14 estão no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

O estado de código abaixo é a projeção pós-merge que o sincronizador calcula para a candidata. Esta
entrega saiu na 0.6.26, com implantação em Produção: a tag `v0.6.26` contém o commit `c963148` (PR #370) e a seção 0.6.26 do CHANGELOG cita a RM-119.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `c963148` · PR #370 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que mantêm o núcleo.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN. O CHECK independente revisa o HEAD. Nenhum resultado humano é presumido.
- **Próxima ação, responsável e prazo:** exposição e habilitação seguem pendentes; responsável: Manutenção do núcleo.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-10 | Item criado com os contratos da candidata | GOAL, PLAN e CHECK da thread | condução #Auto da thread |
| 2026-12-11 | Entrega entrou na main pelo PR #370 e saiu na 0.6.26 | PR #370 e seção 0.6.26 do CHANGELOG | versão 0.6.26 |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.26 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
