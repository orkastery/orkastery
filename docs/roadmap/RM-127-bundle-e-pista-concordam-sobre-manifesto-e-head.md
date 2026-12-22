---
id: RM-127
tipo: roadmap
titulo: Bundle e pista concordam sobre manifesto e HEAD
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-21T21:01:39-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-bundlemanif
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 9f912e1
    pr: 380
---

# RM-127: Bundle e pista concordam sobre manifesto e HEAD

> **Em uma frase:** o preparo, a pista e o commit guardado usam o manifesto do HEAD e uma única regra para reaproveitar uma rodada verde ancestral.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** o preparo podia montar o bundle com os comandos do manifesto carregado por quem chamava, enquanto a pista conferia o manifesto versionado na branch. O preparo também exigia uma rodada no HEAD exato, embora a pista aceitasse um ancestral quando somente o bundle mudava depois.
- **Evidências e fonte:** issue #367, reproduções A e B do GOAL e matriz de caminhos do CHECK do PLAN.
- **Objetivo/OKR:** fazer CLI, worker MCP, executor da condução, pista e commit guardado concordarem sobre os comandos do manifesto e sobre a validade da rodada.
- **Hipótese:** uma fonte neutra para o manifesto da branch e uma decisão única para a rodada removem a divergência entre os caminhos públicos.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-127 e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** a derivação continua ligada ao HEAD atual; `verifyRun` preserva a rodada de origem; claims, recibo e cobertura integral continuam obrigatórios; somente blobs regulares sob `.ork-ci/` entram na exceção.

## Escopo e validação

- **Incluído:** fonte do manifesto do HEAD, validade compartilhada da rodada, preparo comum, pista, commit guardado, testes em repositórios descartáveis e documentação pública em pt-BR.
- **Fora de escopo:** runner hospedado, política de CI, sandbox, provider, conta, identidade, push, merge, tag e publicação.
- **Entregáveis e critérios de aceite:** os comandos do bundle vêm do manifesto do HEAD; a rodada ancestral só vale com árvore de produto igual; caminho externo, prefixo com espaço, link simbólico, gitlink e commit não ancestral são recusados; merge com produto é recusado e merge com a mesma árvore é aceito.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só avança com build, casos focados, claims e verify oficial verdes. Qualquer caminho fora da exceção interrompe o avanço.

## Contrato público

O `expectedHead` do preparo continua sendo o HEAD atual da worktree. O bundle grava esse valor em `derivacao.head`. O `verifyRun` pode identificar uma rodada verde em ancestral quando todas as mudanças posteriores são blobs regulares sob `.ork-ci/`. Preparo, pista e commit guardado usam a mesma decisão.

Os comandos de verify e de CI vêm do manifesto versionado no HEAD da branch. Se esse manifesto não existe ou não pode ser lido, vale o manifesto já carregado, preservando o comportamento anterior.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção da issue #367, executada por tarefas atômicas do PLAN aprovado em 2026-12-14, sem pontuação pública.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, documentação, verify oficial, CHECK e entrega pelos gates do núcleo, sem promessa de data de publicação.
- **Dependências e bloqueios (ID, owner, próxima revisão):** claims e verify oficial da thread; Manutenção do núcleo revisa o CHECK.
- **Premissas / riscos / mitigação:** a exceção não pode aceitar árvore de produto diferente. O diff usa caminhos crus separados por NUL e exige blob regular no HEAD.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 usa o manifesto do HEAD no preparo comum; D2 aceita rodada ancestral somente com mudanças confinadas; decisões de implementação e redação estão no ledger da thread.

## Estado com evidências

A entrega entrou na `main` pelo PR #380 e saiu na 0.6.27. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-21 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-21 | Manutenção do núcleo |
| Código | Mesclado | commit `9f912e1` · PR #380 | 2026-12-21 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-21 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-21 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-21 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-21 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que mantêm o núcleo.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN no modo `#Auto`; o CHECK independente revisa o HEAD. Nenhuma decisão do dono é reclassificada.
- **Próxima ação, responsável e prazo:** acompanhar relatos sobre o bundle e a pista; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-14 | Item criado com a fonte única do manifesto e a regra única da rodada | GOAL, PLAN e CHECK do PLAN | condução #Auto da thread |
| 2026-12-21 | Entrega entrou na main pelo PR #380 e saiu na 0.6.27 | PR #380 e seção 0.6.27 do CHANGELOG | versão 0.6.27 |
