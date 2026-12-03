---
id: RM-109
tipo: roadmap
titulo: Envio dos indicadores de maturidade
categoria: melhoria
pai: RM-090
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-02T22:32:50-03:00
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
    commit: 0a442fc
    pr: null
sdlc:
  thread: ork-rm109maturid
  modo: "#Auto"
  fase: SHIP
  status: aberta
---

# RM-109: Envio dos indicadores de maturidade

> **Em uma frase:** o envio manual da telemetria inclui os indicadores de maturidade por dia UTC fechado, com retomada local e identidade de repositório não legível.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem habilita a telemetria recebia os ledgers e o fluxo, mas os indicadores de maturidade já calculados pelo núcleo ficavam apenas na leitura local.
- **Evidências e fonte:** o comando `ork telemetria enviar` não produzia a lista `maturity`; a leitura local já calculava os seis indicadores a partir dos ledgers.
- **Objetivo/OKR:** enviar cada dia UTC completo e fechado em um POST OTLP próprio, retomar a primeira janela pendente e mostrar o resultado diário em JSON e texto.
- **Hipótese:** se cursor e lock forem próprios do repositório e o cursor avançar somente após aceite, então uma falha preserva a primeira janela não confirmada sem duplicar a fórmula dos indicadores.
- **Métrica principal / linha de base / meta / janela / fonte:** C1 a C11 e os mutantes correspondentes são a fonte de aceite; a linha de base oficial da thread separa regressão de dívida anterior.
- **Métricas de proteção:** telemetria desligada não consulta maturidade; o dia corrente nunca é enviado; dry-run não usa rede, lock ou escrita; rejeição não avança cursor; origem legível não entra no payload.

## Escopo e validação

- **Incluído:** dias UTC fechados; cursor e lock privados; parada na primeira janela não aceita; `maturity` no JSON; apresentação em pt-BR e inglês; `orkVersion`; `orkastery.repository.hash`; UIDs novos; allowlists dos collectors; guias e CHANGELOG.
- **Fora de escopo:** fórmulas, DORA, fluxo semanal, endpoint, cabeçalhos, retry, backoff, lote, migração de painéis externos, push, PR, merge, tag e publicação.
- **Entregáveis e critérios de aceite:** C1 a C11 casam casos reais; os onze mutantes são rejeitados; build e verify oficial passam no mesmo HEAD; o teste de integração mantém o segundo envio do ledger.
- **Piloto, medição e critérios de expansão/interrupção:** a capacidade continua sob o opt-in existente. Regressão de privacidade, cursor avançado sem aceite, dia corrente elegível ou verify vermelho interrompem a entrega.

### Contrato diário

Sem cursor, somente o último dia UTC fechado é elegível. Com cursor, os dias posteriores ao último aceite são processados em ordem. Cada janela usa um POST próprio. Aceite com ou sem aviso confirma a janela. Falha, rejeição local ou remota e lock ocupado não confirmam a janela e impedem os dias seguintes.

Um dia sem eventos produz registros com contadores zero. Um payload acima do limite local vira rejeição tipada, sem exceção e sem avanço de cursor. Cursor e lock ficam no estado privado em `telemetria/maturidade/<hash>.json` e `.lock`.

O dry-run ignora o cursor de maturidade e mostra somente o último dia fechado. Ele não resolve cabeçalhos, não abre transporte, não usa rede, não cria lock e não escreve estado.

Para abandonar uma rejeição permanente, a pessoa desliga a telemetria, garante que não há envio ativo e remove somente o cursor `maturidade/<hash>.json`. O envio seguinte começa no último dia UTC fechado. Essa ação abandona as janelas anteriores ainda pendentes.

### Identidade e privacidade

Maturidade e fluxo incluem `orkastery.repository.hash` e incorporam o mesmo valor em `log.record.uid`. O hash usa a origem normalizada quando ela tem host. Sem origin, ou com uma origem sem host (caminho absoluto, `file:///` ou caminho relativo), usa o caminho real da raiz de estado, e quem conhece só essa origem não confirma o hash. Linked worktrees do mesmo repositório compartilham o valor, o cursor e o lock.

O hash não é legível, mas pode ser confirmado por quem conhece a origem. O payload não leva URL ou caminho legível. O novo UID exige migração dos painéis externos que deduplicam pelo valor anterior.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.19; sem pontuação declarada; execução por fatias atômicas e claims verificáveis.
- **Horizonte / alvo / previsão / confiança / marcos:** alvo 0.6.19. Marcos: identidade, motor diário, CLI, integração real, collectors, guias, roadmap e mutantes.
- **Dependências e bloqueios (ID, owner, próxima revisão):** [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md) é dona do contrato geral; [RM-108](RM-108-resposta-otlp-de-sucesso-nao-bloqueia-envios.md) define aceite com aviso. A reserva remota estava indisponível na consulta do GO.
- **Premissas / riscos / mitigação:** o hash pode ser confirmado por quem conhece a origem; o texto declara essa propriedade. Um dia permanentemente rejeitado bloqueia a fila; a recuperação explícita abandona o backlog. A mudança de UID exige migração futura de painéis.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 fixa o hash; D2 fixa a lista `maturity`; D3 fixa parada e cursor; D4 fixa lock e dry-run; D5 fixa collectors; D6 torna o contexto obrigatório; D7 preserva RM108 C10; D8 reutiliza o relógio fixo. O ledger da thread contém o rastro e a evidência.

### Item futuro

Migrar painéis externos que deduplicam por `log.record.uid` anterior. A migração não faz parte desta entrega e precisa de decisão, inventário e prova próprios.

## Estado com evidências

O código e o GO-FIX estão na branch da thread. A correção cobre origens e UIDs distintos, porta não padrão, origem local privada, falha pendente, lock ocupado, leitura única dos ledgers, ordem no texto, recorte de Não publicado e asserções públicas próprias da RM-109. Os casos C1, C2, C4, C5, C7, C8 e C11 e os mutantes afetados são as provas focadas; o fechamento canônico depende do verify oficial no mesmo HEAD e do CHECK independente.

Esta página não declara merge na `main`, publicação, tag, deploy ou SHIP. A integração continua com relógio fixo, sem dependência externa de tempo.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-02 | Manutenção do núcleo |
| Documentação | Em revisão | — | 2026-12-02 | Manutenção do núcleo |
| Código | Mesclado | commit `0a442fc` | 2026-12-02 | Manutenção do núcleo |
| Testes | Em execução | — | 2026-12-02 | Manutenção do núcleo |
| Deploy | Não implantado | — | 2026-12-02 | Manutenção do núcleo |
| Exposição | Flag desligada | — | 2026-12-02 | Manutenção do núcleo |
| Habilitação | Pendente | — | 2026-12-02 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que habilitam a telemetria.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa as decisões registradas; o CHECK independente revisa o HEAD; nenhum resultado humano é presumido.
- **Próxima ação, responsável e prazo:** encaminhar o HEAD com verify oficial verde ao CHECK independente; responsável: condução da thread. Bundle, push, PR e SHIP ficam fora desta sessão.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-02 | Item criado com contrato diário, identidade, recuperação e migração futura | GOAL, PLAN, parecer do PLAN e commits atômicos da thread | condução #Auto da thread |
