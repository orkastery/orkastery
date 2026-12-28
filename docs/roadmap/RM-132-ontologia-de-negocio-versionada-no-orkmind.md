---
id: RM-132
tipo: roadmap
titulo: Ontologia de negócio versionada no OrkMind
categoria: iniciativa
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

# RM-132: Ontologia de negócio versionada no OrkMind

> **Em uma frase:** a empresa define no Git, uma vez, o significado oficial de classes, relações e KPIs, e todo agente consulta a mesma definição pelo MCP do OrkMind.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Discovery | Não iniciado | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** times que usam o OrkMind como Company Brain: cada agente define "cliente ativo" ou "receita recorrente" de um jeito, e as respostas sobre o mesmo KPI não batem.
- **Evidências e fonte:** pesquisa de dezembro de 2026 sobre ontologias e contexto para agentes; a ontologia inteira no prompt piora o acerto, e a mesma ontologia por ferramentas MCP pequenas e tipadas melhora.
- **Objetivo/OKR:** o OrkMind vira a ontologia operacional da empresa sem banco novo, JVM, triplestore ou fila de eventos.
- **Hipótese:** Se a empresa define no Git, então o acerto dos agentes sobe, porque a definição chega por ferramenta tipada e não por texto solto.
- **Métrica principal / linha de base / meta / janela / fonte:** respostas de agentes sobre o mesmo KPI que concordam entre si, medidas num conjunto de perguntas de referência do time; linha de base medida antes da F1.
- **Métricas de proteção:** latência do `context` do Company Brain e custo de manutenção (nenhum serviço novo para operar).

## Escopo e validação

- **Incluído:** Esquema LinkML em YAML no repositório da rede, gerando JSON Schema e modelos Pydantic, carregado nas tabelas do PostgreSQL atual. Rascunho proposto por agente e publicado por especialista pela fila de revisão e pelo PR no repositório da rede da RM-121 F5. Verbos MCP no servidor atual: `ontologia_buscar`, `conceito_detalhar`, `rascunho_propor` e `entidade_resolver` (nome, apelido e pgvector atual, devolvendo candidatas com confiança).
- **Fora de escopo:** importação e exportação OWL/Turtle (fica registrado com gatilho: a primeira empresa que trouxer ontologia OWL); motor OWL 2 DL e triplestore.
- **Entregáveis e critérios de aceite:** teste por propriedade e claim com comando para cada entregável, no padrão do `ork verify`.
- **Piloto, medição e critérios de expansão/interrupção:** piloto num time; interromper se o custo de manutenção crescer sem ganho na métrica principal.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** depois da RM-121, da RM-122 e da RM-123, por ordem do dono em 28/12/2026.
- **Horizonte / alvo / previsão / confiança / marcos:** futuro breve do OrkMind; ordem sugerida RM-132, RM-133, RM-134, RM-135, depois RM-136 e RM-137.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-121 (todas as fatias), RM-122 e RM-123 concluídas; ordem do dono em 28/12/2026: nada deste item começa antes.
- **Premissas / riscos / mitigação:** Peso novo: só a biblioteca LinkML, em Python, no mesmo processo. Sem serviço novo. Tudo cabe no PostgreSQL e no servidor MCP que já existem.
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
