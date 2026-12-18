---
id: RM-120
tipo: roadmap
titulo: Pausa humana no despacho e nova janela de retry
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-18T11:20:02-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Produção
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue357paus
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 2cc8847
    pr: 371
---

# RM-120: Pausa humana no despacho e nova janela de retry

> **Em uma frase:** em `#Classic` e `#Maestro` o bloco seguinte só sai com a aprovação humana do anterior, toda recomendação de saída é aceita pelo núcleo e o dono autoriza nova janela depois de `retry.max_tentativas`.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz threads em modos com pausa humana e quem responde às escalações de retry. Três defeitos vieram de issues de usuários (#357, #359 e #360): o despacho da fase seguinte passava por cima da pausa prevista e o monitor tratava esse despacho como aprovação; pulse, monitor, board, retry e fix recomendavam `ork gate request` em estados nos quais o núcleo recusa o pedido; e a resposta que autorizava nova rodada depois de `retry.max_tentativas` ficava como `aguardando`, sem abrir nenhuma tentativa.
- **Evidências e fonte:** as três issues, as reproduções do GOAL da thread e os casos `RM120-DESPACHO`, `RM120-COMANDO`, `RM120-JANELA` e `RM120-DOCS` em `core/test/rm120-pausa-retry.test.ts`.
- **Objetivo/OKR:** a pausa prevista vale no despacho, a recomendação de cada superfície é aceita no estado que a produziu e a autorização autenticada abre uma janela nova, limitada à fase e ao motivo da escalação.
- **Hipótese:** se o portão do despacho e a regra de recomendação morarem no núcleo, com um único domicílio, então CLI, MCP, monitor, pulse e board deixam de divergir, porque todos leem a mesma decisão.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-120 e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** `#Auto` e `#Fast` não ganham pausa; a recusa do despacho não grava nada; nenhuma aprovação vem de texto do agente, argumento de ferramenta ou evento sem recibo; nenhum retrato regenerado.

## Escopo e validação

- **Incluído:** portão no início do despacho (`ork phase run` e `ork_phase_run`), leitura correlacionada da pausa no monitor, no condutor, no roadmap status e na projeção Maestro, regra central de recomendação, pedido e veredito da nova janela, contagem desde a autorização mais recente e a documentação bilíngue.
- **Fora de escopo:** pausa nova em `#Auto` ou `#Fast`, motivo tipado novo, atalho textual de aprovação, mudança do limite `retry.max_tentativas` do manifesto e gate novo para `human.pending` fora da pausa prevista.
- **Entregáveis e critérios de aceite:** os casos RM120 verdes, os retratos alterados só nas linhas que o produto muda, mutantes que derrubam o portão, a recomendação, a contagem e a paridade documental, e o verify oficial verde.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só avança com build, casos focados, mutantes, claims e verify oficial verdes.

### Pausa prevista no despacho

Em `#Classic` e `#Maestro`, a fase que abre um bloco novo só é despachada quando a última fase do bloco anterior tem aprovação humana provada: um `human_gate` aprovado da fase final, com `sobre` igual à pausa declarada do bloco e recibo do ingresso que confere. Sem ela, o despacho sai com `human.pending` e a correção `ork gate request <thread>`, antes de qualquer escrita: não grava `gate_blocked`, `phase_dispatch`, prompt nem diretório de trabalho. Um `phase_dispatch` posterior deixa de fechar a pausa no monitor. A aprovação de uma escalação (`sobre` `escalacao:<motivo>`) não abre bloco.

### Recomendação aceita pelo núcleo

| Estado | Recomendação |
| --- | --- |
| Pausa prevista do bloco | `ork gate request <thread>` |
| Retry escalado (`retry_escalated` da fase e do motivo, ainda sem autorização da nova janela) | `ork gate request <thread> --motivo retry.max_tentativas` |
| Retry no limite, sem escalação ativa do mesmo motivo | `ork retry run <thread>` |
| `human.pending` fora da pausa prevista | corrigir e redespachar com `ork phase run <thread> <fase>`, ou encerrar com `ork thread close <thread>` |
| Impedimento do dono | a ação do dono e depois `ork retry run <thread>` |

Monitor, pulse, board, `ork retry plan`, as escalações do retry e do fix e o doctor usam essa regra, em pt-BR e inglês.

### Nova janela de retry

- O pedido de `retry.max_tentativas` oferece "Autorizar nova rodada" (ação `aprovar`, recomendada), "Solicitar revisão" e "Continuar esperando".
- A resposta autenticada que escolhe autorizar grava `human_gate` aprovado com `sobre` `escalacao:retry.max_tentativas`.
- As tentativas da fase e do motivo da escalação passam a contar depois dessa autorização, com o mesmo limite do manifesto, e voltam a escalar quando ele é alcançado.
- Autorização de outra fase, de outro motivo, sem recibo, revisão ou espera não abre janela.
- A escalação autorizada deixa de ser a ativa: outro motivo da mesma fase no limite volta a recomendar `ork retry run <thread>`, e uma espera `human.pending` nova fora da pausa prevista recomenda redespachar a fase.

### Relação com outros itens

- [RM-048](RM-048-hitl-humano-no-centro.md): define o humano no centro das decisões; a RM-120 faz a pausa prevista valer no despacho e não só na leitura.
- [RM-057](RM-057-hitl-por-alternativas.md): define o pedido por alternativas; a RM-120 acrescenta as alternativas da nova janela de retry dentro desse formato.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** frente 0 (issues de usuários), executada em tarefas atômicas pelo PLAN aprovado da thread.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.26; portão, recomendação, nova janela, documentação, mutantes e verify oficial.
- **Dependências e bloqueios (ID, owner, próxima revisão):** os gates da thread e o verify oficial controlam o avanço da candidata.
- **Premissas / riscos / mitigação:** a matriz de blocos de `core/src/modos.ts` segue como fonte da pausa; aprovação só vem do ingresso humano autenticado; a autorização da janela fica presa à fase e ao motivo, e o limite continua o do manifesto.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões estão no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

A entrega saiu na 0.6.26, com implantação em Produção: a tag `v0.6.26` contém o commit `2cc8847` (PR #371) e a seção 0.6.26 do CHANGELOG cita a RM-120.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `2cc8847` · PR #371 | 2026-12-18 | Manutenção do núcleo |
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
| 2026-12-11 | Item criado com os contratos da candidata | GOAL, PLAN e CHECK da thread | condução #Auto da thread |
| 2026-12-11 | Entrega entrou na main pelo PR #371 e saiu na 0.6.26 | PR #371 e seção 0.6.26 do CHANGELOG | versão 0.6.26 |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.26 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
