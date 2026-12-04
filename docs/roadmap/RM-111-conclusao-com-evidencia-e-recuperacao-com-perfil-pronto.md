---
id: RM-111
tipo: roadmap
titulo: Conclusão com evidência e recuperação com perfil pronto
categoria: melhoria
pai: RM-064
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-04T15:11:09+00:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-rm111recuper
  modo: "#Auto"
  fase: SHIP
  status: aberta
evidencias:
  codigo:
    commit: 271c75c
---

# RM-111: Conclusão com evidência e recuperação com perfil pronto

> **Em uma frase:** uma fase só conclui com trabalho próprio do despacho, e a recuperação só chama o adaptador de um destino pronto.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** uma resposta terminal podia ser confundida com trabalho da própria sessão, e a recuperação podia selecionar um perfil antes de comprovar que ele continuava apto ao despacho.
- **Evidências e fonte:** os casos RM111-P01 a RM111-P37 e os mutantes M01 a M37 são as fontes de aceite. A baseline oficial separa regressão de dívida anterior.
- **Objetivo/OKR:** bloquear conclusão sem trabalho vinculado ao despacho e usar uma regra única de prontidão antes de qualquer chamada de adaptador na recuperação.
- **Hipótese:** se o resultado guardar a identidade e as fontes do trabalho próprio, e se cada candidato for filtrado e revalidado, então o núcleo não conclui uma fase vazia nem abre sessão em destino inapto.
- **Métrica principal / linha de base / meta / janela / fonte:** claims C23 a C59 verdes no mesmo HEAD, casos e mutantes correspondentes aprovados e verify oficial verde.
- **Métricas de proteção:** campos públicos anteriores de `phase_result` não mudam; exclusão de destino não conta tentativa; teste não consulta perfil, adaptador ou estado real da máquina.

## Escopo e validação

- **Incluído:** evidência própria comum aos runtimes; diagnóstico aditivo em `phase_result`; recuperação restrita da confirmação nativa no Codex; política sem retry automático; prontidão comum aos caminhos de recuperação, rotação de conta e troca de modelo; motivos públicos de exclusão; documentação bilíngue; testes e mutantes.
- **Fora de escopo:** mudar ordem de fallback, limite de retry ou política de custo; instalar ou reparar runtime, adaptador, MCP, perfil ou worktree; alterar campo público existente; consentimento por perfil do Codex; push, PR, merge, tag ou publicação durante GO.
- **Entregáveis e critérios de aceite:** exatamente um caso RM111-P01 a RM111-P37; mutantes M01 a M37 na mesma ordem; build e verify oficial verdes no mesmo HEAD; nenhuma identidade real nos exemplos.
- **Piloto, medição e critérios de expansão/interrupção:** qualquer regressão contra a baseline, claim vermelha, novo contrato público não aditivo ou chamada de adaptador sem destino pronto interrompe a entrega.

### Contrato de conclusão

O evento `phase_result` recebe `trabalhoDaSessao` com o despacho, as fontes aceitas e a prova Git observada. Conclusão nativa e resposta final continuam necessárias, mas não substituem trabalho próprio. Sem fonte vinculada, o resultado recebe `phase.no-work-evidence`, volta à condução e não cria retry automático.

No Codex, uma resposta final com trabalho próprio pode recuperar somente a confirmação nativa ausente e recuperável. `confirmacaoRecuperada` registra esse diagnóstico. Claude-bg e Grok aplicam a mesma guarda antes do evento final.

### Contrato de prontidão

O destino é lido na seleção e imediatamente antes do adaptador. Perfil inelegível, runtime sem capacidade no projeto, worktree inválida ou confiança ausente excluem o candidato com código público e `conta: false`. A segunda recusa continua na ordem configurada sem contar tentativa.

Sem candidato pronto, não há adaptador nem sessão. O pedido à condução lista a falta de cada destino considerado. A mesma função decide os caminhos de recuperação, a rotação de conta e a troca de modelo.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.20; sem pontuação declarada; implementação por tarefas atômicas com claims e comandos reproduzíveis.
- **Horizonte / alvo / previsão / confiança / marcos:** candidata para 0.6.20 dentro do corte da entrega; fora do corte, 0.6.21. Marcos: contrato de evidência, observadores, prontidão, referências, roadmap, casos e mutantes.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-064 fornece os caminhos de continuidade entre perfis. O verify oficial e o CHECK da thread são gates obrigatórios.
- **Premissas / riscos / mitigação:** a confiança pode mudar entre seleção e despacho; a segunda leitura fecha essa janela. Eventos antigos podem não trazer a identidade nativa; a compatibilidade exige vínculo estrito de sessão, fase, origem e intervalo.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 a D4 e as decisões complementares estão no PLAN e no ledger da thread. O modo #Auto retira pausas, mas preserva os mesmos gates.

### Item futuro: consentimento por perfil

O consentimento por perfil do Codex tem alvo 0.6.22. Ele não é implementado, habilitado nem inferido nesta entrega. O item futuro precisa de contrato, decisão, testes e verify próprios antes de mudar a prontidão de um perfil.

## Estado com evidências

A implementação está na branch da thread e ainda depende do fechamento dos casos, do verify oficial, do CHECK e dos gates de entrega. O estado não afirma merge, publicação ou implantação.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-04 | Manutenção do núcleo |
| Documentação | Em revisão | — | 2026-12-04 | Manutenção do núcleo |
| Código | Mesclado | commit `271c75c` | 2026-12-04 | Manutenção do núcleo |
| Testes | Em execução | — | 2026-12-04 | Manutenção do núcleo |
| Deploy | Não implantado | — | 2026-12-04 | Manutenção do núcleo |
| Exposição | Flag desligada | — | 2026-12-04 | Manutenção do núcleo |
| Habilitação | Pendente | — | 2026-12-04 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem fases e recuperações.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN e registra decisões autônomas. O CHECK independente revisa o HEAD. Nenhum resultado humano é presumido.
- **Próxima ação, responsável e prazo:** fechar casos e mutantes, rodar verify oficial e produzir o parecer do CHECK; responsável: condução da thread; alvo: corte da 0.6.20.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-04 | Item criado com contrato de evidência, prontidão e consentimento futuro | GOAL, PLAN e commits atômicos da thread | condução #Auto da thread |
