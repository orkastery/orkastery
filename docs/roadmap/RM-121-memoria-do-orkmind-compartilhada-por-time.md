---
id: RM-121
tipo: roadmap
titulo: Memória do OrkMind compartilhada por time
categoria: iniciativa
pai: null
features: []
owner: Julio
atualizado_em: 2026-12-21T21:01:39-03:00
estado:
  ciclo: Refinamento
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

> **Em uma frase:** builders do mesmo time gravam e consultam memória do OrkMind numa instância do Time, com perfis, importância e revisão, e a organização vê só o índice; o item está em refinamento das seis fatias.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Refinamento | Não iniciado | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** builders de um mesmo time trabalham em máquinas separadas, e o OrkMind de cada um grava memória só naquela máquina. Uma decisão, uma lição ou um contexto registrado por uma pessoa não fica disponível para as outras, que refazem a descoberta.
- **Evidências e fonte:** decisão do dono em 10/12/2026 de abrir este item começando por um estudo, e decisões do dono sobre as 10 perguntas do estudo, registradas em 18/12/2026 na seção "Decisões do dono". Nenhum item cobre hoje a memória compartilhada: a [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md) trata da sincronização de roadmaps e do trabalho em andamento e põe a memória do OrkMind fora de escopo de forma explícita, e a [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md) trata da telemetria.
- **Objetivo/OKR:** refinar as seis fatias propostas até cada uma ter PLAN próprio, a partir das decisões do dono sobre perfis, importância, instâncias, identidade, entrega e uso nas fases.
- **Hipótese:** se a instância do Time guardar a memória marcada pelos builders, com revisão antes de valer, então builders do mesmo time recuperam decisões e lições uns dos outros nas fases, porque a memória deixa de depender da máquina onde foi gravada.
- **Métrica principal / linha de base / meta / janela / fonte:** memórias do time usadas no GOAL ou no PLAN de um builder diferente do autor, por semana; linha de base 0, porque a memória do time ainda não existe; meta de 1 por builder ativo por semana no piloto da F6; janela de 4 semanas depois da F6; fonte: ledger das fases que recebem a memória. Proposta do PLAN da F1, revisável pelo dono; responsável: Julio.
- **Métricas de proteção:** memória privada não sai da máquina sem marcação confirmada pelo builder depois da prévia; a falta da instância do Time não impede o uso da memória local; quem não é do time não lê o conteúdo de uma memória do time.

## Escopo e validação

- **Incluído:** as decisões do dono sobre as perguntas do estudo, o desenho que decorre delas, as fatias propostas e os pontos em aberto, nesta página.
- **Fora de escopo:** código, teste ou workflow nesta etapa; mudança na página da RM-089; telemetria, que segue na RM-090; transferência de credenciais; memória da organização, que não existe pela decisão 6.
- **Entregáveis e critérios de aceite:** cada fatia chega ao desenvolvimento com PLAN próprio, tarefas com verify e as decisões abaixo como premissa; os pontos em aberto têm resposta antes do PLAN da fatia que depende deles.
- **Piloto, medição e critérios de expansão/interrupção:** o piloto começa com a F6, num time; a medição segue a métrica principal; a expansão espera a meta e nenhuma quebra das métricas de proteção.

### Perguntas do estudo

1. Quem pode ler e gravar cada memória, por pessoa, por time e por empresa, e quem muda esse acesso.
2. Como a memória privada do builder nunca sai da máquina sem que ele a marque para o time ou para a empresa.
3. Como a rede da RM-089 identifica máquina e pessoa para conceder esse acesso.
4. Onde a instância central roda e quem a opera.
5. Como a falta da instância central degrada para a memória local, sem perder o que foi gravado e sem bloquear a fase.
6. O que muda no Memory Provider do OrkMind e nas ferramentas do ork.
7. Que conhecimento fica como documentação no repositório da rede do time, que conhecimento fica no OrkMind central e qual critério separa os dois: por exemplo, texto revisado e versionado no Git em um caso e registro de memória com busca no outro.
8. Como o builder marca uma lição, uma decisão ou um handoff local como compartilhável com o time ou com a empresa, e o que ele vê antes de enviar.
9. Por qual caminho o conhecimento marcado sai da máquina do builder (sincronização da memória, PR no repositório da rede do time ou os dois) e quem o revisa antes de ele valer para o time.
10. Como um conhecimento do time chega às fases GOAL e PLAN de outro builder, como a RM-008 faz com as lições locais, sem repetir o que já está na documentação.

### Decisões do dono

O dono respondeu às perguntas do estudo com as decisões abaixo, registradas em 18/12/2026. A pergunta 6 tem resposta nas fatias propostas.

1. **Perfis por time (pergunta 1):** cada time tem os perfis Leitor, Builder, Mantenedor, Arquiteto e Liderança. Arquiteto e Liderança aprovam as memórias submetidas ao time e gravam direto.
2. **Importância (perguntas 1 e 9):** toda memória tem uma de quatro importâncias: baixo, médio, importante ou obrigatório. Não existe "crítico"; obrigatório abriga o crítico.
3. **Contexto e tags (pergunta 7):** toda memória tem contexto e ao menos uma tag de 3 camadas (Arquitetura, Engenharia, Fábrica), cada tag com contexto próprio. O contexto aponta para um item do catálogo do OrkMind: Sistema/Produto, Plataforma, Componente, Ambiente ou Time.
4. **Inserção em lote (pergunta 9):** a inserção em lote homologa cada memória individualmente.
5. **Tipos de instância (perguntas 4 e 5):** o OrkMind tem três tipos de instância: Builder (local), Time (dados reais) e Organização (só o índice). O índice mostra título, contexto, tags, importância e time; o conteúdo abre só para membros do time.
6. **Sem memória da organização (pergunta 1):** Não existe memória da organização; conhecimento global vai para um time que inclui todos da organização.
7. **Identidade (pergunta 3):** a pessoa se identifica pela conta GitHub ou GitLab com acesso ao repositório da rede; a máquina, pela própria chave; os perfis ficam gravados na instância do Time.
8. **Time fora do ar (pergunta 5):** o envio entra numa fila local na máquina do builder, e o `ork doctor` avisa da fila pendente.
9. **Marcação (perguntas 2 e 8):** o builder marca a memória à mão, pelo `ork` ou pelo MCP, ou recebe candidatas propostas no fim da fase; nos dois casos vê a prévia antes de confirmar.
10. **Entrega e revisão (pergunta 9):** memória baixo, médio ou importante vai para a fila de revisão do Time; a obrigatória também abre PR no repositório da rede, e o merge vale como aprovação.
11. **Uso nas fases (perguntas 7 e 10):** memória obrigatória entra no GOAL de itens do roadmap em todo modo de condução exceto #Fast; importante entra pela busca; baixo e médio só por consulta. A memória cita a documentação em vez de copiar.

### Desenho

- **Registro de memória:** título, conteúdo, importância, contexto (item do catálogo), uma ou mais tags de camada com contexto próprio, time de destino e autor, identificado pela pessoa e pela máquina.
- **Instância Builder:** é o OrkMind local de cada máquina. Guarda a memória privada e a fila local de envio; nada sai dela sem marcação confirmada depois da prévia.
- **Instância do Time:** guarda as memórias com conteúdo, os perfis dos membros e a fila de revisão. Recebe envio só de pessoa e máquina identificadas.
- **Instância da Organização:** guarda só o índice das memórias dos times. Quem não é membro do time vê a entrada do índice, sem o conteúdo.
- **Caminho de entrada:** marcação manual ou candidata do fim da fase, prévia, confirmação, fila local e instância do Time. Na instância do Time, baixo, médio e importante esperam na fila de revisão; obrigatório também abre PR no repositório da rede. Arquiteto e Liderança aprovam a fila e gravam direto; o merge aprova o obrigatório.
- **Caminho de uso:** o GOAL de item do roadmap recebe as memórias obrigatórias do time, exceto em #Fast; a busca traz as importantes; a consulta pelo `ork` ou pelo MCP alcança baixo e médio. Cada memória aponta para a documentação que cita.
- **Degradação:** sem a instância do Time, a memória local segue em uso, o envio espera na fila local e o `ork doctor` mostra a fila.

### Fatias propostas

As fatias abaixo são a proposta de refinamento; o PLAN de cada uma pode ajustá-las se a arquitetura pedir. Cada fatia termina num critério de saída observável, provado por teste automatizado no verify da thread da fatia.

- **F1 Modelo de memória e catálogo:** perfis, importância, contexto e tags de 3 camadas no registro de memória, com o contexto ligado ao catálogo do OrkMind. Depende de RM-025 e RM-018. Critério de saída: um teste mostra que o registro sem importância, sem contexto do catálogo ou sem tag de camada é recusado, e que a importância "crítico" também é recusada.
- **F2 Instâncias e índice:** instâncias Builder, Time e Organização, publicação do índice na Organização e conteúdo aberto só aos membros do time. Depende da F1 e da RM-006. Critério de saída: um teste com as três instâncias mostra que a Organização devolve título, contexto, tags, importância e time sem o conteúdo, e que só membro do time abre o conteúdo na instância do Time.
- **F3 Identidade e fila offline:** pessoa pela conta GitHub ou GitLab, máquina pela chave e perfis na instância do Time; fila local de envio e aviso no `ork doctor`. Depende da F2, da RM-089 e da RM-047. Critério de saída: um teste mostra que a instância do Time recusa envio de pessoa ou máquina não identificada, e outro mostra que, com a instância do Time fora do ar, o envio fica na fila local e o `ork doctor` lista a fila pendente.
- **F4 Marcação e candidatas:** marcação pelo `ork` e pelo MCP, candidatas no fim da fase, prévia antes de confirmar e homologação individual do lote. Depende da F1 e da F3; a RM-073 pode propor candidatas. Critério de saída: um teste mostra que nada sai da máquina sem confirmação depois da prévia, na marcação pelo `ork`, pelo MCP e nas candidatas, e que o lote só sai com cada memória homologada.
- **F5 Entrega e revisão:** fila de revisão do Time para baixo, médio e importante; PR no repositório da rede para a memória obrigatória, com o merge como aprovação; gravação direta por Arquiteto e Liderança. Depende da F2, da F3 e da RM-089. Critério de saída: um teste mostra que memória baixo, médio ou importante só vale depois da aprovação de Arquiteto ou Liderança, e que a obrigatória abre PR no repositório da rede e só vale depois do merge.
- **F6a Obrigatórias do Time nas fases (fatia nova, proposta neste PR):** o `ork` lê as memórias obrigatórias da instância do Time e as põe no GOAL de item do roadmap, em todo modo exceto #Fast, como dado externo e não como regra até a F5, com degradação para as regras locais, aviso no `ork doctor` e o estado no `ork memory status`. Antecipa a parte "obrigatória" da F6 sem esperar a F2 inteira: a instância do Time existe (um servidor MCP que responde no contrato da F1 e confere a pessoa pela conta da forja), e a leitura não depende de perfis gravados nem da fila de revisão. Critério de saída: um teste mostra que o GOAL de item do roadmap recebe a obrigatória do Time em #Classic, #Maestro e #Auto, num bloco de dado externo sem `[MANDATORY]`, e que ela não entra em #Fast, no GOAL sem item do roadmap nem nas outras fases; que a leitura roda fora do lock da thread; que a falha do Time não para a fase e que, sem o bloco `memory.team`, o prompt é idêntico ao de antes.
- **F6 Uso nas fases:** obrigatória no GOAL de itens do roadmap em todo modo exceto #Fast, importante pela busca, baixo e médio por consulta, e citação da documentação. Depende da F2, da RM-008, da RM-038 e da RM-026. Critério de saída: um teste mostra que o GOAL recebe a memória obrigatória em #Classic, #Maestro e #Auto e não a recebe em #Fast, que a busca traz a importante, que baixo e médio só vêm por consulta e que cada memória traz o link da documentação citada.

### Pontos em aberto para o PLAN

- Quem opera a instância do Time e a da Organização, e onde cada uma roda (pergunta 4); responde no PLAN da F2.
- O que Leitor, Builder e Mantenedor podem fazer e quem muda o perfil: respondido no PLAN da F1, na seção "F1 no núcleo".
- Métrica principal, linha de base e meta: respondido no PLAN da F1, em "Problema e resultado".

### F1 no núcleo

A thread ork-rm121f1, no modo #Auto, entregou a F1 do lado do `ork`, que entrou na `main` pelo PR #384 e saiu na 0.6.27. O OrkMind é dono da memória e da ontologia; o `ork` valida antes de enviar, como no Company Brain da [RM-025](RM-025-company-brain-fundacao.md).

- **Contrato:** `orkmind.team-memory/v1`, em `core/schemas/team-memory.schema.json`, com o registro e o item do catálogo; corpus comum de casos em `core/test/fixtures/team-memory-v1.json`.
- **Validação:** `core/src/team-memory-contract.ts` recusa com motivo `memory.record.*` o registro sem importância, com importância fora das quatro, sem contexto, com contexto fora do catálogo, sem tag de camada, com tag sem contexto próprio, de autor com perfil Leitor e de time fora do catálogo.
- **Teste do critério de saída:** `core/test/rm121-f1-team-memory-contract.test.ts`, no `npm --prefix core test`; recusa também `critical` e "crítico".
- **Valores do contrato:** importância `low`, `medium`, `important` e `mandatory` (baixo, médio, importante e obrigatório); camadas `architecture`, `engineering` e `factory`; catálogo `system`, `platform`, `component`, `environment` e `team`; perfis `reader`, `builder`, `maintainer`, `architect` e `leadership`.
- **Catálogo:** Sistema/Produto é o `prod` do Brain, com o mesmo id ([RM-018](RM-018-ontologia-de-portfolio.md)); Plataforma, Componente, Ambiente e Time são tipos novos do catálogo do OrkMind.
- **Perfis (proposta revisável pelo dono):** Leitor lê e consulta, sem gravar nem submeter; Builder lê e submete à fila de revisão; Mantenedor faz o que o Builder faz, mantém os itens do catálogo do time e retira memória desatualizada, sem aprovar; Arquiteto e Liderança aprovam e gravam direto, pela decisão 1; a Liderança do time muda o perfil de uma pessoa.
- **Referência:** campos, valores, ordem das recusas, catálogo, perfis e adoção pelo OrkMind estão na [referência do contrato](../referencia/contratos/memoria-do-time-rm121.md).
- **Thread no OrkMind:** gerar o schema pelo Pydantic em `src/orkmind/contracts/team-memory.v1.json`, criar os tipos Plataforma, Componente, Ambiente e Time no catálogo, adotar o corpus em `tests/fixtures/team-memory-v1.json` e as mesmas recusas; o teste do `ork` compara schema e corpus byte a byte quando a worktree do OrkMind traz o contrato.

### F6a no núcleo

A F6a foi feita do lado do `ork` e do OrkMind em PRs próprios, por Paschoal Diniz, com a instância do Time operada por ele.

- **OrkMind 0.5.0:** adota o contrato `orkmind.team-memory/v1` (schema gerado pelo Pydantic, corpus byte a byte, as mesmas recusas), guarda catálogo e registros e expõe a tool `orkmind_team_memory_list`, que devolve `orkmind.team-memory-list/v1`: as memórias de um time por importância, com o catálogo que elas citam. A cópia `core/schemas/team-memory.schema.json` passa a ser a do OrkMind (mesmo conteúdo, ordem de chaves do Pydantic), como manda a referência do contrato.
- **Manifesto:** `memory.team` com `url`, `token_env` (só `ORK_TIME_<NOME>`), `team_id` e `timeout_ms` (500 a 15000, padrão 3000). O host da URL precisa estar em `ORK_TIME_HOSTS`, no ambiente do dev, para o token sair: o manifesto vem do repositório e não escolhe para onde vai o segredo.
- **Leitura:** `core/src/memoria-do-time.ts`, por um processo filho (`core/assets/time-bridge.mjs`, SDK de MCP), porque o despacho da fase é síncrono. Cada registro passa por `validarRegistroDeMemoria`; o inválido é descartado e contado.
- **Uso nas fases:** só o GOAL de thread ligada a item do roadmap (`--roadmap RM-NNN`), exceto #Fast, até 50 obrigatórias ou 40.000 caracteres, pela decisão 11; a falha vira linha de aviso com o motivo `time.*`. O PLAN entra quando esta página for atualizada.
- **Dado externo até a F5:** sem a revisão por PR, quem grava na instância mandaria no GOAL de todos os builders. Por isso o conteúdo do Time entra num bloco próprio, marcado como dado externo e não como instrução, sem `[MANDATORY]` e fora das regras mandatórias, com cada linha do conteúdo citada (quebras `\r`, `\n`, U+2028 e U+2029 incluídas) e o marcador `[MANDATORY]` vindo do Time neutralizado, para que o dado não forje cabeçalho de seção nem item obrigatório; a marca obrigatória volta quando a F5 entrar.
- **Rede:** a leitura roda uma vez por despacho, fora do lock da thread, e o processo da leitura recebe `HTTPS_PROXY`, `NO_PROXY` e `NODE_EXTRA_CA_CERTS` (com `NODE_USE_ENV_PROXY` ligado quando há proxy), para funcionar em rede corporativa.
- **Proposta para a v2 do contrato:** um campo próprio para o link da documentação citada (decisão 11). Na v1 o link vai na última linha do `content` (`Documento: <url>`).

### Relação com outros itens

- [RM-025](RM-025-company-brain-fundacao.md): dá a ontologia da empresa no OrkMind, base do catálogo para onde aponta o contexto de cada memória na F1.
- [RM-026](RM-026-workspace-empresarial.md): dá o contexto citável, os dossiês e as coleções pelos quais a memória do time chega a agentes, CLI e MCP na F6, e recebe a memória do time como fonte.
- [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md): dá o repositório da rede, onde a memória obrigatória abre PR, e o acesso pela conta GitHub ou GitLab; continua sem sincronizar memória, e a página da RM-089 não muda.
- [RM-047](RM-047-fabrica-em-varias-maquinas.md): dá a fábrica em várias máquinas do mesmo builder, e cada máquina entra na instância do Time com a própria chave na F3.
- [RM-091](RM-091-ork-mesh-no-site-para-empresas-e-times.md): recebe o desenho das instâncias e dos perfis para explicar a empresas e times o que a memória do time compartilha e o que fica local.
- [RM-018](RM-018-ontologia-de-portfolio.md): dá o catálogo de produto, projeto e iniciativa, que vira o item Sistema/Produto do contexto na F1.
- [RM-073](RM-073-modelos-de-decisao-no-ork-e-no-orkmind.md): pode dar o sinal rápido que propõe candidatas no fim da fase na F4, sem trocar a prévia nem a confirmação do builder.
- [RM-038](RM-038-busca-semantica-na-memoria.md): dá a busca por significado, pela qual a memória importante chega às fases na F6.
- [RM-006](RM-006-orkmind-na-fabrica.md): dá o OrkMind ligado na fábrica, que grava decisões e handoffs de cada thread e vira a instância Builder na F2.
- [RM-008](RM-008-loop-de-aprendizado.md): dá o caminho das lições até o GOAL e o PLAN, e recebe a memória obrigatória do time no GOAL na F6.
- [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md): trata da telemetria; a memória compartilhada não passa pelo coletor.
- [RM-044](RM-044-documentacao-como-codigo.md): mantém a documentação no repositório de cada produto; a memória cita essa documentação em vez de copiar, pela decisão 11.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** fora da tabela de prioridade aprovada em 23/11/2026; o dono decide a posição no refinamento.
- **Horizonte / alvo / previsão / confiança / marcos:** refinamento das fatias F1 a F6, começando pela F1; sem previsão de entrega.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-025 e RM-018 para a F1; RM-006 para a F2; RM-089 e RM-047 para a F3 e a F5; RM-073 para a F4, sem bloquear; RM-008, RM-038 e RM-026 para a F6. Owner: Julio; revisão no PLAN de cada fatia.
- **Premissas / riscos / mitigação:**
  - A memória privada pode vazar para o time; a marcação com prévia e confirmação da decisão 9 mitiga.
  - A instância do Time pode faltar; a fila local e o aviso no `ork doctor` da decisão 8 mitigam.
  - O índice da Organização pode expor demais; ele leva só título, contexto, tags, importância e time, pela decisão 5.
  - A memória pode repetir a documentação; ela cita a doc em vez de copiar, pela decisão 11.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** o dono abriu o item em 10/12/2026 e tomou as 11 decisões da seção "Decisões do dono", registradas em 18/12/2026; as fatias são proposta e podem mudar no PLAN de cada uma.

## Estado com evidências

O item está em Refinamento. A F1, com contrato, validação e teste, entrou na `main` pelo PR #384 e saiu na 0.6.27; o estado do frontmatter descreve o item inteiro e muda com as próximas fatias.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Refinamento | sem registro | 2026-12-21 | Julio |
| Documentação | Rascunho | sem registro | 2026-12-21 | Julio |
| Código | Não iniciado | sem registro | 2026-12-21 | Julio |
| Testes | Não iniciados | sem registro | 2026-12-21 | Julio |
| Deploy | Não implantado | sem registro | 2026-12-21 | Julio |
| Exposição | Flag desligada | sem registro | 2026-12-21 | Julio |
| Habilitação | Pendente | sem registro | 2026-12-21 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futuras threads de cada fatia; A: Julio; C: responsáveis pelo OrkMind e pela rede da RM-089; I: builders dos times afetados.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** o agente da thread ork-orkmindtime, no modo #Auto, redigiu a página; o agente da thread ork-rm121pergunt acrescentou as perguntas 7 a 10; o agente da thread ork-rm121refino, no modo #Auto, registrou as decisões do dono, o desenho e as fatias, sem criar código; o agente da thread ork-rm121f1, no modo #Auto, fez a F1 no `ork` e propôs os perfis e a métrica.
- **Próxima ação, responsável e prazo:** o dono revisa os perfis e a métrica propostos e abre a thread do OrkMind que adota o contrato; depois, o PLAN da F2; responsável: Julio; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-10 | Item criado em Discovery, começando por um estudo | Decisão do dono em 10/12/2026 | Julio decidiu; o agente da thread ork-orkmindtime redigiu a página |
| 2026-12-15 | Perguntas 7 a 10 acrescentadas ao estudo; relação com a RM-089 atualizada; RM-044 e RM-008 acrescentadas à relação com outros itens; o item continua em Discovery | Decisão do dono em 15/12/2026: parte do conhecimento do time fica como documentação no repositório da rede do time e parte fica no OrkMind central | Julio decidiu; o agente da thread ork-rm121pergunt redigiu a mudança |
| 2026-12-18 | Item passa de Discovery a Refinamento; decisões do dono, desenho, fatias F1 a F6 com critério de saída, pontos em aberto e relação com RM-025, RM-026, RM-047, RM-091, RM-018 e RM-073 acrescentados | Decisões do dono em 18/12/2026 sobre as 10 perguntas do estudo | Julio decidiu; o agente da thread ork-rm121refino redigiu a mudança |
| 2026-12-18 | F1 no `ork`: contrato `orkmind.team-memory/v1`, validação e teste do critério de saída numa branch, sem PR; perfis e métrica propostos; thread do OrkMind listada | Thread ork-rm121f1, decisões no ledger dela | O agente da thread ork-rm121f1 (#Auto) decidiu e redigiu; o dono revisa |
| 2026-12-21 | F1 do lado do `ork` entrou na main pelo PR #384 e saiu na 0.6.27 | PR #384 e seção 0.6.27 do CHANGELOG | versão 0.6.27 |
| 2026-12-21 | Fatia F6a proposta e feita: obrigatórias da instância do Time no GOAL e no PLAN, exceto #Fast; OrkMind 0.5.0 com o contrato da F1 e a leitura do time; proposta de GOAL e PLAN (divergência da decisão 11) | PR da F6a no `ork` e PR do OrkMind 0.5.0 | Paschoal Diniz propõe; o dono decide sobre a fatia e o PLAN |
| 2026-12-22 | F6a ajustada pela revisão do dono: só o GOAL de item do roadmap (decisão 11), conteúdo do Time como dado externo sem `[MANDATORY]` até a F5, leitura fora do lock da thread, proxy e CA da empresa no processo da leitura | Revisão do dono no PR #388 | Julio decidiu; Paschoal Diniz aplicou |
