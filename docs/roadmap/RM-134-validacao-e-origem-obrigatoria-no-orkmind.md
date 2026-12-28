---
id: RM-134
tipo: roadmap
titulo: Validação antes de gravar e origem obrigatória no OrkMind
categoria: melhoria
pai: null
features: []
owner: Manutenção do OrkMind
atualizado_em: 2026-12-28T11:00:00-03:00
estado:
  ciclo: Discovery
  documentacao: Rascunho
  codigo: Não iniciado
  testes: Não iniciados
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: null
    pr: null
sdlc:
  thread: null
  modo: null
---

# RM-134: Validação antes de gravar e origem obrigatória no OrkMind

> **Em uma frase:** o fato só entra se respeitar a ontologia e trouxer a origem; termo desconhecido fica marcado em vez de inventado, como no `ork verify`: o que não se prova não entra.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Discovery | Não iniciado | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** times que usam o OrkMind como Company Brain: sem trava, o Company Brain acumula fatos inventados e entidades que não existem, e cada um vira resposta errada adiante.
- **Evidências e fonte:** pesquisa de dezembro de 2026 sobre ontologias e contexto para agentes; a ontologia inteira no prompt piora o acerto, e a mesma ontologia por ferramentas MCP pequenas e tipadas melhora.
- **Objetivo/OKR:** o OrkMind vira a ontologia operacional da empresa sem banco novo, JVM, triplestore ou fila de eventos.
- **Hipótese:** Se o fato só entra se respeitar a ontologia e trouxer a origem; termo desconhecido fica marcado em vez de inventado, então o acerto dos agentes sobe, porque a definição chega por ferramenta tipada e não por texto solto.
- **Métrica principal / linha de base / meta / janela / fonte:** fatos recusados por tipo de erro e fatos com origem rastreável, com meta de 100%.
- **Métricas de proteção:** latência do `context` do Company Brain e custo de manutenção (nenhum serviço novo para operar).

## Escopo e validação

- **Incluído:** O esquema da RM-132 vira a validação de gravação. Cada fato guarda origem, trecho, sessão e agente; gravação sem origem é recusada com motivo tipado. A permissão por fato estende a permissão por time da RM-121, sem motor de política novo.
- **Fora de escopo:** regras SHACL e validador à parte (gatilho: domínio regulado com regra que o esquema não expressa); política por fato com veredito triplo.
- **Entregáveis e critérios de aceite:** teste por propriedade e claim com comando para cada entregável, no padrão do `ork verify`.
- **Piloto, medição e critérios de expansão/interrupção:** piloto num time; interromper se o custo de manutenção crescer sem ganho na métrica principal.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** depois da RM-121, da RM-122 e da RM-123, por ordem do dono em 28/12/2026.
- **Horizonte / alvo / previsão / confiança / marcos:** futuro breve do OrkMind; ordem sugerida RM-132, RM-133, RM-134, RM-135, depois RM-136 e RM-137.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-121 (todas as fatias), RM-122 e RM-123 concluídas; ordem do dono em 28/12/2026: nada deste item começa antes.
- **Premissas / riscos / mitigação:** Peso novo: nenhum; reaproveita o esquema da RM-132. Tudo cabe no PostgreSQL e no servidor MCP que já existem.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** caminho escolhido entre três (leve, médio e pesado) na proposta de 28/12/2026; os caminhos pesados ficam registrados com o gatilho que os justificaria.

## Estado com evidências

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Discovery | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Documentação | Rascunho | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Código | Não iniciado | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Testes | Não iniciados | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Deploy | Não implantado | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Exposição | Flag desligada | sem registro | 2026-12-28 | Manutenção do OrkMind |
| Habilitação | Pendente | sem registro | 2026-12-28 | Manutenção do OrkMind |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R fábrica do Orkastery / A dono do produto / C Arquiteto do time / I builders.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** agentes das fases em #Auto; CHECK por outro runtime; revisor humano é o dono do produto.
- **Próxima ação, responsável e prazo:** abrir o GOAL quando a dependência fechar; condução da fábrica.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-28 | Item aberto em Discovery | proposta de três caminhos de 28/12/2026 | dono do produto |
