---
id: RM-110
tipo: roadmap
titulo: Condução Auto até o pull request
categoria: melhoria
pai: RM-063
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
  thread: ork-rm110autocdx
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 6d5b106
    pr: 340
---

# RM-110: Condução Auto até o pull request

> **Em uma frase:** o núcleo executa os pedidos elegíveis de um bloco Auto em ordem, preserva os gates e pode publicar a branch até o pull request sem autorizar merge ou tag.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** um bloco Auto podia concluir a sessão e ainda depender de uma condução externa para executar pedidos já autorizados, preparar CI e publicar a branch até o pull request.
- **Evidências e fonte:** os casos RMC e RMD, os mutantes declarados no plano, as claims da thread e o verify oficial no mesmo HEAD são as fontes de aceite.
- **Objetivo/OKR:** consumir cada pedido elegível na ordem do ledger, impedir avanço quando o primeiro pedido ainda bloqueia e continuar por PLAN, GO e CHECK até a publicação do pull request.
- **Hipótese:** se o núcleo usar a mesma projeção de pedido e o mesmo `passoDaThread` em todas as superfícies, então o bloco continua sem ultrapassar falha, gate ou autoridade humana.
- **Métrica principal / linha de base / meta / janela / fonte:** claims substitutas verdes, casos e mutantes aprovados e verify oficial verde. O alvo é a versão 0.6.22, na janela da noite de 06/12/2026, no horário de Brasília.
- **Métricas de proteção:** nenhum pedido posterior ultrapassa o primeiro bloqueio; nenhuma sessão filha responde gate; publicação não executa merge, tag ou lançamento de pacote.

## Escopo e validação

- **Incluído:** parser fechado dos pedidos; execução e retomada idempotentes; conclusão autenticada do turno Codex; barreira em `passoDaThread`; verify no HEAD atual; bundle derivado; publicação até o pull request; gate de ratificação para contrato público; documentação em português e inglês.
- **Fora de escopo:** responder pelo dono, aprovar gate, executar SHIP ou MASTER pela forma Fase, fazer merge, criar tag, publicar pacote ou ampliar as ferramentas da sessão filha.
- **Entregáveis e critérios de aceite:** casos RMC1 a RMC60 aplicáveis, casos RMD1 a RMD8, catálogo de mutantes, build declarado no manifesto, verify oficial verde e bundle derivado do mesmo HEAD.
- **Piloto, medição e critérios de expansão/interrupção:** claim vermelha, regressão contra a baseline, verify parcial, HEAD divergente, pedido anterior aberto ou gate sem recibo autenticado interrompem a continuidade.

### Contrato de continuidade

O executor lê o primeiro pedido aberto do despacho. Uma recusa transitória preserva o pedido, a condução e a reserva, sem gravar `phase_result`. O resultado efetivo correlaciona o pedido pelo `pedidoEventId`, e a prova nativa fica em `provaEventId`.

A forma Fase aceita PLAN, GO e CHECK e considera apenas pedidos anteriores. Verify, preparo de CI e publicação usam `pedido.executar`. O verify externo só libera a barreira quando o `verify_run` é posterior ao pedido, tem `commit` igual ao HEAD atual, traz veredito de verdade sustentada e não é parcial.

O bundle de CI vem depois do verify verde e recebe commit exclusivo. A publicação pode criar ou reutilizar o pull request. Merge, tag, release e publicação de pacote continuam recusados nesse caminho.

### Decisões da entrega

- **D15:** os campos públicos novos ficam somente em `phase_result`. Eventos nativos mantêm sua forma e são ligados por `provaEventId`.
- **D16:** `pedido.executar` identifica verify, preparo de CI, publicação e a recusa terminal dos demais pedidos; a forma Fase usa `phase.run`.
- **D26:** condução ou reserva ainda ativa produz recusa transitória sem `phase_result`.
- **D27:** `passoDaThread` segura o avanço pelo primeiro pedido anterior sem sucesso e informa o próximo passo e sua origem temporal.
- **D28:** `gate_passed` liga o recibo ao pedido HITL pelo campo `evidencia` existente.
- **D29:** resultado do executor não encerra sessão, não recebe classificação de sessão e não gera aviso de artefato solto.

### Gate de ratificação

A condução sinaliza o escopo no campo aditivo `escopoContratoPublico` e abre um pedido com alvo `contrato-publico:D15,D16`. A sessão filha não responde ao gate nem assume a identidade do dono. A publicação abre o pedido sem bloquear o pull request; o registro da entrega exige aprovação, recibo autenticado e vínculo do `gate_passed` com o pedido antes de `ship_done`. Ausência, espera ou recusa bloqueiam o registro da entrega.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.22; sem pontuação declarada; implementação em tarefas atômicas com claims e comandos reproduzíveis.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.22. Marcos: contrato, executor, barreira, leitores, catálogos, documentação, verify e bundle.
- **Dependências e bloqueios (ID, owner, próxima revisão):** o gate de D15 e D16 bloqueia SHIP até a ratificação do dono. Verify e CHECK permanecem obrigatórios.
- **Premissas / riscos / mitigação:** um pedido ou prova pode chegar depois do despacho; correlação por evento, ordem de ledger e leitura do HEAD atual impedem que uma prova antiga libere o passo.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D15, D16 e D26 a D29 estão no GOAL, no PLAN e no ledger da thread. O modo #Auto remove pausas previstas, não verificações nem gates.

## Estado com evidências

A implementação entrou na `main` pelo PR #340 e saiu na 0.6.22, com implantação em Produção: a tag `v0.6.22` contém o commit `6d5b106` e a seção 0.6.22 do CHANGELOG cita a RM-110.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `6d5b106` · PR #340 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Manutenção do núcleo; C: CHECK independente e dono no gate de contrato; I: pessoas que conduzem blocos Auto.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o plano e registra decisões autônomas. O CHECK usa outra sessão. Somente o dono responde à ratificação pública.
- **Próxima ação, responsável e prazo:** preservar o registro de que a RM-110 saiu na 0.6.22; exposição e habilitação seguem pendentes; responsável: condução da versão.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-05 | Item criado com continuidade Auto até o pull request e ratificação pública preservada | GOAL, PLAN, casos e commits atômicos da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.22 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
