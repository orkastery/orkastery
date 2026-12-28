---
id: RM-139
tipo: roadmap
titulo: CI com classificador de falha e runbooks
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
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

# RM-139: CI com classificador de falha e runbooks

> **Em uma frase:** a falha de CI é classificada (instável, lint, conflito, compilação, cobertura, infraestrutura) e o GO-FIX recebe pronto o runbook do tipo, com o check rápido rodando antes do push.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Discovery | Não iniciado | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz a fábrica do Orkastery: hoje o condutor diagnostica o CI à mão; um teste instável travou merges e /tmp cheio reprovou o verify como se fosse regressão.
- **Evidências e fonte:** dossiê de 28/12/2026 (PortCon 2026 da Uber, uzi, Uber Skills e Agensh) cruzado com o que travou a fábrica nas últimas semanas.
- **Objetivo/OKR:** a fábrica aprende com a própria operação sem serviço, banco ou fila novos.
- **Hipótese:** Se a falha de CI é classificada (instável, então a condução manual cai, porque a regra fica escrita no produto e não na cabeça do condutor.
- **Métrica principal / linha de base / meta / janela / fonte:** tempo do vermelho ao verde e merges travados por semana.
- **Métricas de proteção:** verificação nunca afrouxa e nenhum serviço novo para operar.

## Escopo e validação

- **Incluído:** Classificador do log de CI, runbooks em Markdown por tipo (instável, lint, conflito, /tmp cheio) e o check rápido antes do push no `ork ship`. Regras fixas: o corretor nunca apaga teste nem sobrescreve commit, e falha de infraestrutura não ganha agente.
- **Fora de escopo:** main que se repara e fila de merge própria (gatilho: milhares de PRs por dia).
- **Entregáveis e critérios de aceite:** teste por propriedade e claim com comando para cada entregável, no padrão do `ork verify`.
- **Piloto, medição e critérios de expansão/interrupção:** piloto na fábrica do próprio Orkastery; interromper se o custo de manutenção crescer sem ganho na métrica principal.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** depois da versão com a RM-121 F3 a F5; ordem sugerida 138 e 141 primeiro, depois 139, 142, 140, e por fim 143, 144 e 145.
- **Horizonte / alvo / previsão / confiança / marcos:** próximas versões do Orkastery.
- **Dependências e bloqueios (ID, owner, próxima revisão):** depois do mandato da RM-121 F3 a F5 em produção.
- **Premissas / riscos / mitigação:** Peso novo: runbooks como arquivos e um classificador de log. Sem serviço. Tudo cabe no ledger, no `ork`, no MCP e na configuração que já existem.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** caminho escolhido entre três (leve, médio e pesado) na proposta de 28/12/2026 a partir do dossiê; os caminhos pesados ficam registrados com o gatilho que os justificaria.

## Estado com evidências

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Discovery | sem registro | 2026-12-28 | Manutenção do núcleo |
| Documentação | Rascunho | sem registro | 2026-12-28 | Manutenção do núcleo |
| Código | Não iniciado | sem registro | 2026-12-28 | Manutenção do núcleo |
| Testes | Não iniciados | sem registro | 2026-12-28 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-28 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-28 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-28 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R fábrica do Orkastery / A dono do produto / C Arquiteto do time / I builders.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** agentes das fases em #Auto; CHECK por outro runtime; revisor humano é o dono do produto.
- **Próxima ação, responsável e prazo:** abrir o GOAL quando a dependência fechar; condução da fábrica.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-28 | Item aberto em Discovery | proposta de três caminhos de 28/12/2026 | dono do produto |
