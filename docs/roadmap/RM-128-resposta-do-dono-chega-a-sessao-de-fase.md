---
id: RM-128
tipo: roadmap
titulo: Resposta do dono chega à sessão de fase
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-21T21:08:05-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue365fix
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: e482c54
    pr: 389
---

# RM-128: Resposta do dono chega à sessão de fase

> **Em uma frase:** o despacho `claude-bg` permite as ferramentas MCP que os mods chamam na sessão de fase, para a resposta do dono não parar num pedido de permissão que ninguém vê.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz uma fase pelo Claude Code e responde a uma sessão `claude-bg` parada. O ork-mensageiro chama a conferência do núcleo pela permissão comum de ferramentas do Claude Code, e o despacho não liberava essa chamada. Sem pessoa na sessão de fase, o pedido de permissão ficava sem resposta.
- **Evidências e fonte:** [issue #365](https://github.com/orkastery/orkastery/issues/365) e leitura do código, separadas na seção "O que foi medido e o que não foi".
- **Objetivo/OKR:** a resposta que o ork-mensageiro leva é conferida pelo núcleo e chega ao modelo da fase sem configuração manual de permissão.
- **Hipótese:** Se o despacho permitir as ferramentas que os mods da sessão de fase chamam, então a entrega chega ao `session_answered`, porque a issue mostrou a cadeia completa quando a permissão foi escrita à mão.
- **Métrica principal / linha de base / meta / janela / fonte:** ferramentas chamadas pelos mods na sessão de fase e ausentes do `--allowedTools`; linha de base 2 (`ork_session_inbox` e `ork_maestro`); meta 0; a cada execução da suíte; caso `RM128-LISTA` e casos `RM128-DESPACHO`.
- **Métricas de proteção:** sem mod na sessão, sem `ORK_DISPATCH_ID` ou com Claude Code abaixo da API de mods, a lista é a de antes; `ork_session_outbox`, `ork_request_decision` e `ork_gate_request` seguem fora da sessão de fase; as listas do `grok` não mudam.

## O que foi medido e o que não foi

- **Medido pela issue #365:** sem `ork_session_inbox` no `--allowedTools`, a sessão de fase parou num pedido de permissão, o mod desistiu depois de 20 s e a mensagem foi consumida sem chegar ao modelo. Com a permissão escrita à mão na configuração da worktree, a cadeia chegou ao `session_answered`. A medição usou o `ork` 0.6.8 e 0.6.10.
- **Achado pela leitura do código:** a ork-ponte chama `ork_maestro` na sessão de fase para montar o retrato que o ork-freio e o ork-portao pedem, e essa ferramenta também estava fora do `--allowedTools`.
- **Não medido:** ninguém observou uma sessão de fase real bloqueada por causa da `ork_maestro`. Esta entrega também não abriu uma sessão de fase real com a correção: as provas vão até a linha de comando que o despacho monta.

## Escopo e validação

- **Incluído:** lista única no núcleo com as ferramentas MCP por mod e papel; grant das ferramentas do papel `fase` no `--allowedTools` do `claude-bg`, nos perfis `interactive` e `worktree`, com e sem PLAN; testes; guia do Mensageiro; contrato dos runtimes.
- **Fora de escopo:** código dos mods, runtime `codex`, prazo de 20 s do mod, `permissions` no `--settings`, novo canal de resposta, limite de saída do Git no MCP, versão e publicação.
- **Entregáveis e critérios de aceite:** a lista do núcleo é igual às chamadas lidas na AST dos mods de papel `fase` (`RM128-LISTA`); o despacho ganha exatamente `ork_maestro` e `ork_session_inbox` nas quatro combinações de perfil e fase (`RM128-DESPACHO`); nas condições de proteção nada entra (`RM128-NEGATIVO`); a chamada direta de `ork_session_inbox` sem entrega no ledger responde `entrega.desconhecida` e não grava nada (`RM128-FORJA`).
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só avança com claims e verify oficial verdes. Depois da entrega, repetir o roteiro da issue numa sessão de fase real, sem a permissão manual, e conferir o `session_answered` no ledger. Se a sessão parar de novo num pedido de permissão, o item volta ao GOAL.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de issue de usuário, sem pontuação pública, em 2026-12-21.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, documentação, verify oficial, CHECK e entrega pelos gates do núcleo, sem promessa de data de publicação.
- **Dependências e bloqueios (ID, owner, próxima revisão):** complementa a entrega do ork-mensageiro na [RM-059](RM-059-conducao-dentro-do-claude-code.md); a Manutenção do núcleo revisa no CHECK.
- **Premissas / riscos / mitigação:** o modelo da fase também pode chamar as duas ferramentas. A `ork_session_inbox` só confere entrega já registrada para aquela sessão, e a `ork_maestro` é somente leitura. Uma chamada nova num mod reprova o `RM128-LISTA` até a lista do núcleo receber a ferramenta.
- **Pendência registrada:** comentários no ork-freio e no ork-portao ainda dizem que `$.mcp.call` não pede permissão, o que a issue contradiz. O código dos mods está fora deste escopo.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1, a lista mora no núcleo e um mod não amplia o próprio grant; D2, `ork_maestro` entra junto e `ork_session_outbox` fica fora; D3, o grant exige o mod na sessão e o `ORK_DISPATCH_ID`. Decisor: condução `#Auto`, em 2026-12-21, com registro no ledger da thread.

## Estado com evidências

A entrega entrou na `main` pelo PR #389 e saiu na 0.6.27. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-21 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-21 | Manutenção do núcleo |
| Código | Mesclado | commit `e482c54` · PR #389 | 2026-12-21 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-21 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-21 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-21 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-21 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem fases pelo Claude Code.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** as sessões do GO implementam o PLAN no modo `#Auto`; o CHECK independente revisa o HEAD. Nenhuma aprovação humana é afirmada aqui.
- **Próxima ação, responsável e prazo:** acompanhar relatos sobre a resposta do dono nas sessões de fase; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-21 | Item criado com o grant das ferramentas dos mods na sessão de fase | [issue #365](https://github.com/orkastery/orkastery/issues/365), GOAL e PLAN da thread | condução `#Auto` da thread |
| 2026-12-21 | Entrega entrou na main pelo PR #389 e saiu na 0.6.27 | PR #389 e seção 0.6.27 do CHANGELOG | versão 0.6.27 |
