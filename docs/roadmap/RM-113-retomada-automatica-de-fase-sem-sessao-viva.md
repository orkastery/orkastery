---
id: RM-113
tipo: roadmap
titulo: Retomada automática de fase sem sessão viva
categoria: melhoria
pai: RM-064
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
  thread: ork-issue326ite2
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 018ffd2
    pr: 343
---

# RM-113: Retomada automática de fase sem sessão viva

> **Em uma frase:** o `ork` retoma o último despacho que perdeu a sessão sem repetir uma fase antiga ou trocar de canal sem registro.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** uma thread aberta podia ficar parada quando a sessão do último despacho terminava sem resultado final, mesmo quando o retry existente tinha destino pronto.
- **Evidências e fonte:** os casos RM113-P01 a RM113-P18 e os mutantes M01 a M23 são as fontes de aceite. A baseline oficial separa regressão de dívida anterior.
- **Objetivo/OKR:** retomar o último despacho elegível com o mesmo prompt, o mesmo canal ou uma assunção explícita, sem criar sessão duplicada.
- **Hipótese:** se o retry resolver primeiro o último despacho órfão e preservar sua sessão, canal e prompt, então a thread continua pelo ponto correto e as chamadas repetidas permanecem idempotentes.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-113 verdes no mesmo HEAD, casos e mutantes correspondentes aprovados e verify oficial verde.
- **Métricas de proteção:** parada deliberada não retoma; gate humano pendente bloqueia; canal divergente recusa; falta de destino não conta tentativa.

## Escopo e validação

- **Incluído:** classificação do último despacho órfão; correlação de cota e gate pela sessão; retomada pelo retry existente; regra por canal; integração com a batida e a Sentinela; fila idempotente; documentação bilíngue.
- **Fora de escopo:** nova fila, novo comando público, mudança da ordem de fallback, troca da política de custo, publicação ou implantação durante GO.
- **Entregáveis e critérios de aceite:** casos RM113-P01 a RM113-P18, mutantes M01 a M23, build e verify oficial verdes no mesmo HEAD.
- **Piloto, medição e critérios de expansão/interrupção:** regressão contra a baseline, claim vermelha, retomada de parada deliberada ou cruzamento de canal sem assunção interrompem a entrega.

### Contrato da retomada

O retry escolhe o último `phase_dispatch` da thread aberta somente quando a sessão não está viva, não há `phase_result` posterior da mesma sessão e a parada não foi deliberada. Um gate só muda o motivo quando está correlacionado a esse despacho. Evidência de cota ligada à sessão usa `runtime.quota-exhausted`; sem ela, vale `runtime.unavailable`.

O canal da chamada precisa coincidir com o canal do despacho. Uma `conducao_assumida` posterior autoriza a troca somente quando foi registrada pelo canal que chama. A batida age sobre a órfã do próprio canal e a Sentinela recebe somente a de `claude-code`.

### Fila existente

O pedido usa a fila durável já existente e recebe apenas o campo opcional `sessionId`. A primeira falta de destino cria um pedido e uma tentativa com `conta: false`. Outra chamada sobre a mesma órfã encontra esse pedido sem duplicar eventos. Quando o destino de D volta, o retry consome o mesmo pedido e redespacha o prompt de D. A retomada causada por cota usa `conta: false` no perfil de D e na rotação; sem evidência de cota, o redespacho efetivo conta. Pedidos antigos sem `sessionId` continuam legíveis.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.22; sem pontuação declarada; implementação por tarefas atômicas com claims e comandos reproduzíveis.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.22. Marcos: classificação, retry, Sentinela, documentação e roadmap.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-064 fornece a continuidade entre perfis; verify oficial e CHECK permanecem gates obrigatórios.
- **Premissas / riscos / mitigação:** a sessão pode voltar ou o canal pode divergir entre leituras; a execução relê o estado e o contrato de condução antes de despachar.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D6 e D7 estão no ledger da thread. As decisões autônomas do GO registram evidência, custo de reversão e critério reproduzível.
- **Itens futuros com origem:** A56, regra adicional fora do GOAL, e A60, prova de concorrência em processos distintos, vieram do CHECK da rodada 1. A68, encerramento do bloqueio de cota depois de parada deliberada, e A69, corrida entre duas leituras de prontidão, vieram do CHECK da rodada 2. Cada item exige fatia própria antes de mudar comportamento.

## Estado com evidências

O item entrou na `main` pelo PR #343 e saiu na 0.6.22, com implantação em Produção: a tag `v0.6.22` contém o commit `018ffd2` e a seção 0.6.22 do CHANGELOG cita a RM-113.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `018ffd2` · PR #343 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem fases e recuperações.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN e registra decisões autônomas. O CHECK independente revisa o HEAD. Nenhum resultado humano é presumido.
- **Próxima ação, responsável e prazo:** preservar o registro de que a RM-113 saiu na 0.6.22; exposição e habilitação seguem pendentes; responsável: condução da versão.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-05 | Item criado com o contrato de retomada, canal e fila existente | GOAL, PLAN e commits atômicos da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.22 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
