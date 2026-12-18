---
id: RM-117
tipo: roadmap
titulo: Limite de sessões por perfil e prioridade entre threads
categoria: melhoria
pai: null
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
  thread: ork-issue326ite5
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: d79b71c
    pr: 348
---

# RM-117: Limite de sessões por perfil e prioridade entre threads

> **Em uma frase:** cada perfil de conta pode ter um limite de sessões vivas nesta máquina, e as threads que esperam a vaga entram numa fila única por prioridade e antiguidade.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz várias threads com poucos perfis via a mesma conta receber sessões além do que ela sustenta, e não tinha como dizer qual thread passa primeiro.
- **Evidências e fonte:** o inventário de sessões da RM-114, o rodízio por carga da RM-056 e as claims da RM-117 são as fontes.
- **Objetivo/OKR:** tornar a capacidade de cada perfil configurável e a ordem de espera explícita, sem mudar o comportamento de quem não configura limite.
- **Hipótese:** se a admissão contar sessões vivas e reservas sob a trava da conta, e a fila seguir prioridade e antiguidade, então nenhuma conta passa do limite e a vez de cada thread fica previsível.
- **Métrica principal / linha de base / meta / janela / fonte:** claims permanentes e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** perfil sem limite mantém o rodízio por carga igual, registro legado continua legível, o JSON só recebe campos aditivos e a fila pesada do verify não muda.

## Escopo e validação

- **Incluído:** `ork accounts limite <id> [<1-64>|nenhum] [--json]`, `ork thread new --prioridade alta|normal|baixa`, `ork thread prioridade <thread-id> [alta|normal|baixa] [--json]`, o evento `thread_priority_changed`, a admissão com reserva sob a trava da conta, a fila por perfil e a recusa tipada `concurrency.profile-limit`.
- **Fora de escopo:** limite por runtime inteiro, mudança de `max_parallel_threads`, mudança na fila pesada da RM-076, consulta nova ao runtime e leitura de credenciais.
- **Entregáveis e critérios de aceite:** texto bilíngue, JSON aditivo, casos herméticos com fontes falsas, mutantes da matriz da thread e verify oficial.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só segue com build, claims, mutantes, verify oficial e CHECK verdes.

A ocupação de um perfil é a união das sessões vivas pela fonte do `ork accounts check --detalhe` com as reservas da conta. Inventário de sessões inconclusivo nunca vale vaga livre e recusa só perfil com limite. A ordem da fila é `alta`, `normal`, `baixa`, depois a entrada mais antiga, depois o id da thread. Despacho, retomada, recuperação e o perfil explícito do degrau outro-perfil passam pela mesma admissão, e nenhum adaptador é chamado sem vaga. A recusa é espera automática do orquestrador e nunca vira pergunta ao dono.

O limite é um só por conta entre os projetos desta máquina: a gravação vai primeiro ao registro compartilhado das contas, o valor mais novo vence o valor local antigo, e a falha nesse registro recusa sem aplicar nada. Só o registro ausente deixa valer o limite local de cada projeto; o registro presente e inválido (dono, modo, tamanho, contrato, JSON ou entrada) recusa a leitura, o despacho e a gravação com `runtime.profiles.invalid` e nunca é regravado a partir do vazio.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** candidata da issue #326, item 5, executada em tarefas atômicas pelo PLAN aprovado da thread.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.23. Marcos: limite e leitura, prioridade, CLI e ajuda, admissão, despacho, retry, HITL e pulse, retratos, referências, guias e roadmap.
- **Dependências e bloqueios (ID, owner, próxima revisão):** a RM-056 dá o rodízio por carga que a admissão preserva; a RM-076 dá a fila pesada, que segue separada; a RM-114 dá o inventário de sessões que a ocupação reutiliza.
- **Premissas / riscos / mitigação:** fonte parcial pode parecer perfil vazio; a admissão trata leitura inconclusiva como sem vaga para perfil limitado. Reserva abandonada sai pelo dono morto, pelo fechamento da thread ou por `concurrency.stale_after_min`; a reserva vinculada cuja sessão some de uma leitura completa sai na hora.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões D1 a D28 ficam no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

O item entrou na main pelo PR #348 e saiu na 0.6.23, com implantação em Produção: a tag `v0.6.23` contém o commit `d79b71c` e a seção 0.6.23 do CHANGELOG cita a RM-117.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `d79b71c` · PR #348 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem perfis de runtime.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN; o CHECK revisa o HEAD e o núcleo aplica os gates.
- **Próxima ação, responsável e prazo:** exposição e habilitação seguem pendentes; responsável: Manutenção do núcleo.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-08 | Item criado com estado da candidata na branch | GOAL, PLAN e commits T1 a T11 da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.23 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
