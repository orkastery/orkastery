---
id: RM-118
tipo: roadmap
titulo: Testes instáveis com causa provada
categoria: melhoria
pai: RM-037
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
  thread: ork-rm118fatia2
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 8554b6a
    pr: 351
    anteriores: "728b6db (thread ork-testesinsta2, PR #347)"
---

# RM-118: Testes instáveis com causa provada

> **Em uma frase:** os testes instáveis recebem correção somente quando a ordem que causa a falha foi reproduzida e controlada.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** testes do núcleo podiam falhar conforme a ordem entre o encerramento da sessão, a gravação de evidência e a observação do watcher.
- **Evidências e fonte:** o CHECK da thread reproduziu R2 a R10. R7 e R8 exercitaram a rota MCP externa real. R9 controlou a mesma rota sem as chamadas de trabalho.
- **Objetivo/OKR:** retirar a corrida dos casos com causa reproduzida sem mudar a política de trabalho próprio da [RM-037](RM-037-verify-rapido-e-confiavel.md) e da RM-111.
- **Hipótese:** se a fixture produzir decisão, claim e artefato pela própria sessão antes do terminal, então GD3, GD5 e o primeiro cenário do GD9 deixam de depender de gravação posterior feita pelo teste.
- **Métrica principal / linha de base / meta / janela / fonte:** claims focadas e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** nenhuma quarentena, pulo, repetição interna, prazo ampliado ou relaxamento do intervalo estrito da RM-111.

## Escopo e validação

- **Incluído:** GD3, GD5, RM118-GD3, o primeiro cenário do GD9 e o worker real coberto por RM118-SW.
- **Fora de escopo:** corrigir GX4, AC17, cli-b4, ship-publicar, security-scan-ship, GM10 e RM-105 sem causa reproduzida.
- **Entregáveis e critérios de aceite:** casos focados com contagem exata, repetição externa declarada, documentação em paridade e verify oficial verde.
- **Piloto, medição e critérios de expansão/interrupção:** qualquer falha do RM111-P08 ou ausência de vínculo com o dispatchId interrompe a fatia.

## Causas e controles

### GD3 e GD5

R2 reproduziu `phase.no-work-evidence` quando o watcher observou o terminal antes da claim sintética que o próprio teste gravava depois do despacho. R3 mostrou a mesma causa no Node 20 e no Node 22. A causa é a ordem dos eventos da fixture, não a versão do Node.

R7 executou PLAN e GO pela rota MCP externa real. A sessão chamou `ork_decision_record`, `ork_claim_add` e `ork_artifact_write`, e os três eventos levaram o dispatchId do despacho. R8 aplicou a mesma rota aos casos GD3 e GD5.

R9 é o controle da ordem antiga. Sem as três chamadas MCP, PLAN termina em `artifact.missing` e GO termina em `phase.no-work-evidence`. O RM118-GD3 cobre PLAN e GO e exige `fase_concluida` somente depois dos eventos vinculados.

### GD9

O controle do primeiro cenário espera o resultado antes de registrar a claim sintética tardia e reproduz `phase.no-work-evidence`. O caso positivo usa a mesma rota MCP externa do GD3: decisão, claim e artefato são produzidos pela sessão antes do terminal. A política continua negando o comando fora da lista e o cenário fecha `fase_concluida` somente depois dos três eventos próprios.

### Worker real

R4 reproduziu `phase.no-work-evidence` quando o despacho e a claim sintética receberam o mesmo carimbo. O primeiro instante representável posterior ao despacho fecha `fase_concluida` com um único `phase_result` e `controller.close` como fonte nativa do encerramento.

O RM118-SW usa `Date.now()` para produzir a evidência no primeiro instante posterior ao despacho e cobre a posição válida. A posição com carimbo igual é a reprodução R4 e fica fora das claims. R5 mostrou que aceitar o mesmo carimbo no produto derruba o RM111-P08. A correção fica somente na fixture, e o intervalo estrito da RM-111 permanece.

### GX4

Em R6, a hipótese era uma trava transitória em `ledger.jsonl.hitl-lock`. A instrumentação não reproduziu ENOENT, não encontrou a trava nas amostras e observou que o servidor podia já ter encerrado. A participação do watcher ou do supervisor na janela permanece sem prova.

GX4 fica com **causa não reproduzida** e **sem correção nesta fatia**. A retomada exige um caso forçado que identifique o processo e reproduza ENOENT sem depender de carga. A repetição C6 registra apenas o comportamento observado e pode reprovar pelo flake conhecido. Ela não prova correção.

### Demais casos

| Caso | Estado nesta fatia |
| --- | --- |
| AC17 | Hipótese mantida, sem correção |
| cli-b4 | Hipótese mantida, sem correção |
| ship-publicar | Hipótese mantida, sem correção |
| security-scan-ship | Hipótese mantida, sem correção |
| GM10 | Hipótese mantida, sem correção |
| RM-105 | Hipótese mantida, sem correção |

## Fatia 2

A fatia 2 contém uma causa reproduzida em Processos órfãos do app-server falso. A fixture do controller agora limita os filhos que cria e encerra pelo vínculo exato. Em GX4, a causa não foi reproduzida e não há correção nesta fatia. A retomada exige um caso forçado que identifique o processo que remove a subpasta durante o encerramento real e reproduza ENOENT sem depender de carga. Os outros casos permanecem sem correção porque a ordem antiga não caiu ou porque o controle não isolou a causa proposta.

O alvo desta fatia é 0.6.24 na noite de 08/12, horário de Brasília. Se os gates não terminarem nessa janela, o alvo passa para 0.6.25 na noite de 09/12.

| Caso | Estado | Prova ou condição de retomada |
| --- | --- | --- |
| Processos órfãos do app-server falso | causa reproduzida | RM118-F2-ORFAO e RM118-F2-REAPER capturam worker e app-server nos spawns próprios, exigem término da rodada alvo e preservam a rodada alheia. M-F2-ORFAO e M-F2-REAPER retiram a contenção compartilhada. |
| GX4 | causa não reproduzida | Sem correção nesta fatia. A retomada exige um caso forçado que identifique o processo que remove a subpasta durante o encerramento real e reproduza ENOENT sem depender de carga. |
| AC17 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente com controle que escolha o recibo incorreto na ordem antiga. |
| AC18 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se uma chave desconhecida for aceita ou variar pela posição. |
| AC19 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se a janela variar pela ordem de leitura. |
| AC20 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se o MASTER externo for atribuído ao arco pela ordem. |
| AC21 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se uma injeção inválida for materializada pela ordem. |
| AC22 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se a fronteira final do ciclo variar. |
| AC23 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se a descoberta substituir a data comprovada. |
| AC24 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se uma sessão sem confirmação nativa for promovida. |
| AC25 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se falha de leitura fabricar ausência ou perder a lacuna. |
| AC26 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se um registro anterior ou alheio for escolhido. |
| AC27 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se F11 terminar antes do recibo ou ignorar o primeiro ato válido. |
| AC28 | causa não reproduzida | O controle existente permaneceu verde nas ordens externas. Retomar somente se F10 ou F11 reutilizar alvo anterior. |
| eval do cli-b4 | causa não reproduzida | O controle não concluiu na janela da sessão e não provou estado compartilhado. Retomar com controle focal que termine e varie apenas a ordem das chamadas. |
| ship-publicar | causa não reproduzida | A execução não isolou o subcaso observado. Retomar com controle focal da fronteira entre conferência local e observação remota. |
| security-scan-ship | causa não reproduzida | Os casos da fronteira permaneceram verdes. A falha observada no shell local veio da restrição de execução do sandbox e não da ordem entre relatório, cobertura, baseline e resposta. |
| GM10 | causa não reproduzida | O controle existente permaneceu verde. Retomar somente se a identidade ou a visibilidade mudar entre inspeção e escrita. |
| fixture Python do Docker | causa não reproduzida | O controle existente permaneceu verde. Retomar somente se o desaparecimento entre detecção e leitura derrubar a ordem antiga. |
| RM-105 | causa não reproduzida | Os controles de interrupção permaneceram verdes. Retomar somente se o proprietário sair depois da captura e antes da adoção, com consumidor alheio preservado. |

Nenhum caso sem causa reproduzida recebeu correção, claim nova, mutante, quarentena, pulo, repetição automática, prazo maior ou asserção relaxada. GX4 permanece sem correção. A retomada exige um caso forçado que identifique o processo que remove a subpasta durante o encerramento real e reproduza ENOENT sem depender de carga.

## Resultados observados

O GO executou os casos focados no HEAD `2d476c8b`. A mesma bateria passou no Node 20 e no Node 22, e a rodada oficial do verify ficou verde nesse HEAD. Um verify novo no HEAD final continua sendo o gate de entrega.

| Rota | Node 20 | Node 22 | Resultado da rodada verde do GO |
| --- | --- | --- | --- |
| RM118-GD3 por MCP externo | Passou | Passou | PLAN e GO fecharam `fase_concluida` com eventos vinculados |
| GD3 e GD5 por MCP externo | Passou | Passou | Os dois casos usaram trabalho da sessão |
| RM118-SW com carimbo posterior | Passou | Passou | Um `phase_result` com fonte `controller.close` |
| Worker real sobre app-server falso | Passou | Passou | Replay e concorrência mantiveram um único resultado |
| RM111-P08 | Passou | Passou | O intervalo estrito permaneceu verde |
| GX4 | Passou | Passou | Repetição observada, sem afirmar correção |

O controle R9 retirou as chamadas da própria sessão. PLAN voltou a `artifact.missing` e GO voltou a `phase.no-work-evidence`. Esse controle mostra que a ordem antiga cai e que o caso positivo não passa apenas pelo terminal do runtime.

No GO, `build:test` compilou o HEAD e os comandos focados chegaram às asserções da rota externa. As claims C2, C4, C6, C10 e C13 passaram na rodada oficial do verify, sem falha nos casos focados.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.24, com possibilidade de 0.6.23 se todos os gates ficarem verdes antes do corte; execução por tarefas atômicas do PLAN aprovado.
- **Horizonte / alvo / previsão / confiança / marcos:** GD3 e GD5, worker real, documentação, verify e CHECK independente.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-037 e RM-111 preservam os contratos de verify e evidência. GX4 espera a identificação do processo que remove a subpasta durante o encerramento real.
- **Premissas / riscos / mitigação:** uma repetição verde não prova a causa. Somente um controle que cai com a ordem antiga autoriza a correção.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 a D3 estão no PLAN e no ledger da thread.

## Estado com evidências

A fatia 1 (commit `728b6db`) saiu na 0.6.23. A fatia 2 entrou na main pelo PR #351 e saiu na 0.6.24, com implantação em Produção: a tag `v0.6.24` contém o commit `8554b6a` e a seção 0.6.24 do CHANGELOG cita a RM-118.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `8554b6a` · PR #351 · anteriores: 728b6db (thread ork-testesinsta2, PR #347) | 2026-12-18 | Manutenção do núcleo |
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
| 2026-12-08 | Item criado com correção restrita às causas reproduzidas | GOAL, PLAN e CHECK da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.23 e 0.6.24 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
