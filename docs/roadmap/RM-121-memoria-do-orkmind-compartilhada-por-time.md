---
id: RM-121
tipo: roadmap
titulo: Memória do OrkMind compartilhada por time
categoria: iniciativa
pai: null
features: []
owner: Julio
atualizado_em: 2026-12-10T16:27:00-03:00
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

# RM-121: Memória do OrkMind compartilhada por time

> **Em uma frase:** builders do mesmo time ou da mesma empresa consultam e gravam memória do OrkMind numa instância central, com a memória privada de cada um protegida e a memória local como reserva; o item começa por um estudo.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Discovery | Não iniciado | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** builders de um mesmo time trabalham em máquinas separadas, e o OrkMind de cada um guarda só a memória daquela máquina. Uma decisão, uma lição ou um contexto aprendido por uma pessoa não chega às outras, que refazem a descoberta.
- **Evidências e fonte:** decisão do dono em 10/12/2026 de abrir este item começando por um estudo. Nenhum item cobre hoje a memória compartilhada: a [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md) sincroniza roadmaps e trabalho em andamento e deixa a memória do OrkMind fora de escopo de forma explícita, e a [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md) cuida da telemetria.
- **Objetivo/OKR:** decidir, com as respostas do estudo, se e como instâncias centralizadas do OrkMind passam a compartilhar memória entre builders do mesmo time ou empresa.
- **Hipótese:** se uma instância central do OrkMind guardar a memória marcada para o time ou para a empresa, então builders do mesmo time recuperam decisões e lições uns dos outros, porque a memória deixa de depender da máquina onde foi gravada. O estudo testa essa hipótese antes de qualquer fatia.
- **Métrica principal / linha de base / meta / janela / fonte:** A definir pelo estudo; responsável: Julio. O item ainda não tem linha de base.
- **Métricas de proteção:** memória privada não sai da máquina sem marcação do builder; a falta da instância central não impede o uso da memória local.

## Escopo e validação

- **Incluído:** o estudo descrito em "Perguntas do estudo" e o registro das respostas nesta página.
- **Fora de escopo:** fatia de código, teste ou workflow; mudança na RM-089; telemetria, que segue na RM-090; transferência de credenciais.
- **Entregáveis e critérios de aceite:** resposta a cada pergunta do estudo, com fonte, e a decisão do dono entre seguir para fatias ou encerrar o item.
- **Piloto, medição e critérios de expansão/interrupção:** Não aplicável neste estágio: o estudo decide se haverá piloto.

### Perguntas do estudo

1. Quem pode ler e gravar cada memória, por pessoa, por time e por empresa, e quem muda esse acesso.
2. Como a memória privada do builder nunca sai da máquina sem que ele a marque para o time ou para a empresa.
3. Como a rede da RM-089 identifica máquina e pessoa para conceder esse acesso.
4. Onde a instância central roda e quem a opera.
5. Como a falta da instância central degrada para a memória local, sem perder o que foi gravado e sem bloquear a fase.
6. O que muda no Memory Provider do OrkMind e nas ferramentas do ork.

### Relação com outros itens

- [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md): sincroniza roadmaps e trabalho em andamento e deixa a memória do OrkMind fora de escopo; essa exclusão é o motivo deste item, e a RM-089 não muda.
- [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md): cuida da telemetria; a memória compartilhada não passa pelo coletor.
- [RM-006](RM-006-orkmind-na-fabrica.md): liga o OrkMind à fábrica; é ali que nasce a memória que este item quer compartilhar.
- [RM-025](RM-025-company-brain-fundacao.md): guarda a ontologia da empresa no OrkMind; o estudo confere se a memória do time segue o mesmo controle de acesso.
- [RM-038](RM-038-busca-semantica-na-memoria.md): busca por significado na memória; o estudo confere como a busca trata memória local e central juntas.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** fora da tabela de prioridade aprovada em 23/11/2026; o dono decide a posição depois do estudo.
- **Horizonte / alvo / previsão / confiança / marcos:** estudo primeiro; sem previsão de fatia.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-089 para a identidade de máquina e pessoa; RM-006, RM-025 e RM-038 para a memória e a busca. Owner: Julio; revisão ao fim do estudo.
- **Premissas / riscos / mitigação:** a memória privada pode vazar para o time, e a pergunta 2 exige marcação do builder; a instância central pode faltar, e a pergunta 5 exige reserva local; o acesso pode ficar amplo demais, e a pergunta 1 o define por pessoa, time e empresa.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** o dono abriu o item em 10/12/2026, começando por um estudo; a página não promete fatia de código.

## Estado com evidências

O item está em Discovery; nenhum código, teste ou workflow foi criado por esta página.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Discovery | sem registro | 2026-12-10 | Julio |
| Documentação | Rascunho | sem registro | 2026-12-10 | Julio |
| Código | Não iniciado | sem registro | 2026-12-10 | Julio |
| Testes | Não iniciados | sem registro | 2026-12-10 | Julio |
| Deploy | Não implantado | sem registro | 2026-12-10 | Julio |
| Exposição | Flag desligada | sem registro | 2026-12-10 | Julio |
| Habilitação | Pendente | sem registro | 2026-12-10 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futura thread do estudo; A: Julio; C: responsáveis pelo OrkMind e pela rede da RM-089; I: builders dos times afetados.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a thread ork-orkmindtime, no modo #Auto, redigiu a página dentro do pedido do dono; não criou código nem fatia.
- **Próxima ação, responsável e prazo:** conduzir o estudo; responsável: Julio; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-10 | Item criado em Discovery, começando por um estudo | Decisão do dono em 10/12/2026 | Julio decidiu; a thread ork-orkmindtime redigiu a página |
