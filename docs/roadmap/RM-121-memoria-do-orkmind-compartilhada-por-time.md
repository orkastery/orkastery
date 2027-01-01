---
id: RM-121
tipo: roadmap
titulo: Memória do OrkMind compartilhada por time
categoria: iniciativa
pai: null
features: []
owner: Julio
atualizado_em: 2027-01-01T00:31:31-03:00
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
- **Métrica principal / linha de base / meta / janela / fonte:** memórias do time usadas no GOAL ou no PLAN de um builder diferente do autor, por semana; linha de base 0, porque a memória do time ainda não existe; meta de 1 por builder ativo por semana no piloto; janela de 4 semanas a partir do começo do piloto; fonte: ledger das fases que recebem a memória. No GOAL, o evento `memory_team_read` conta as de outra pessoa. Proposta do PLAN da F1, revisável pelo dono; responsável: Julio.
- **Métricas de proteção:** memória privada não sai da máquina sem marcação confirmada pelo builder depois da prévia; a falta da instância do Time não impede o uso da memória local; quem não é do time não lê o conteúdo de uma memória do time.

## Escopo e validação

- **Incluído:** as decisões do dono sobre as perguntas do estudo, o desenho que decorre delas, as fatias propostas e os pontos em aberto, nesta página.
- **Fora de escopo:** código, teste ou workflow nesta etapa; mudança na página da RM-089; telemetria, que segue na RM-090; transferência de credenciais; memória da organização, que não existe pela decisão 6.
- **Entregáveis e critérios de aceite:** cada fatia chega ao desenvolvimento com PLAN próprio, tarefas com verify e as decisões abaixo como premissa; os pontos em aberto têm resposta antes do PLAN da fatia que depende deles.
- **Piloto, medição e critérios de expansão/interrupção:** o piloto é num time, e o dono decide se ele começa com a F6a ou depois da F6b; a medição segue a métrica principal; a expansão espera a meta e nenhuma quebra das métricas de proteção.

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
- **F6a Obrigatória no GOAL:** o GOAL de item do roadmap recebe as memórias obrigatórias aprovadas do time, em todo modo exceto #Fast, com o conteúdo inteiro e o link da documentação citada. Depende da F2, da F3 e da F5. Critério de saída: um teste mostra que o GOAL recebe a memória obrigatória em #Classic, #Maestro e #Auto e não a recebe em #Fast, que ela traz o link da documentação citada e que, sem o Time, o GOAL é despachado com o motivo escrito.
- **F6b Importante pela busca, baixo e médio por consulta:** a busca do projeto traz a memória importante do time, e baixo e médio só vêm por consulta. Depende da F6a, da RM-008, da RM-038 e da RM-026. Critério de saída: um teste mostra que a busca traz a importante, que baixo e médio só vêm por consulta e que cada memória traz o link da documentação citada.

### Pontos em aberto para o PLAN

- Quem opera a instância do Time e a da Organização, e onde cada uma roda (pergunta 4): respondido pelo dono em 22/12/2026, na seção "F2 no OrkMind".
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

### F2 no OrkMind

A F2 é toda do OrkMind e saiu na versão 0.6.0, em 23/12/2026, pela thread okm-rm121f2.

- **Instâncias:** a do Time guarda as memórias com conteúdo e só as abre para quem tem vínculo ativo no time. A da Organização guarda o índice com título, contexto, tags, importância e time, sem o conteúdo. As duas são bases PostgreSQL separadas, e o próprio banco aplica essas regras.
- **Quem opera:** cada time opera a sua instância, no próprio servidor PostgreSQL. Quem mantém o repositório da rede opera a da Organização. É decisão do dono de 22/12/2026, porque assim quem opera e consegue ler o conteúdo é do próprio time.
- **Limite:** nessa versão a instância do Time só é gravada pelo login de operação.

### F3 no núcleo

A thread ork-rm121f3, no modo #Auto, entregou o lado do `ork`, que entrou na `main` pelo PR #397 e saiu na 0.6.29. O lado do OrkMind, que recebe e recusa os pedidos, é da thread okm-rm121f3noork, entrou na `main` do OrkMind pelo PR #11 dele e sai na versão 0.7.0.

- **Contrato:** `orkmind.team-identity/v1`, na [referência de identidade do time](../referencia/contratos/identidade-do-time-rm121.md), com schema em `core/schemas/team-identity.schema.json` e corpus comum em `core/test/fixtures/team-identity-v1.json`.
- **Pessoa:** a conta da inscrição ativa na rede da [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md), pelo id numérico da forja. Login, nome e e-mail ficam fora.
- **Máquina:** uma chave Ed25519 criada nela. O builder publica uma declaração assinada num comentário do repositório privado da rede, o `ork` do operador confere o comentário e escreve o cadastro, e o operador o entrega ao OrkMind.
- **Fila:** o envio é assinado, gravado em disco na máquina do builder e entregue por outro processo, sem segurar quem enviou. Só sai da fila com entrega confirmada ou por comando do builder, e o reenvio leva os mesmos bytes, para não duplicar a memória.
- **Aviso:** o `ork doctor` lista a fila pendente de cada destino, sem enviar nada e sem reprovar por causa dela.
- **Critério de saída:** a parte da fila e do `ork doctor` é provada por `core/test/rm121-f3-fila.test.ts` e `core/test/rm121-f3-doctor.test.ts`. A recusa de pessoa ou máquina não identificada pela instância do Time é provada na thread do OrkMind.
- **Para a F5:** a troca de perfil pela Liderança.
- **Uso:** os passos do builder e do operador estão no [guia de memória](../guias/memoria-e-handoff.md).

### F4 no núcleo

A thread ork-rm121f4, no modo #Auto, entregou o lado do `ork`, que entrou na `main` pelo PR #399 e saiu na 0.6.29. No OrkMind, a operação `catalog.read` é da thread okm-rm121f4noork, entrou na `main` de lá pelo PR #12 e sai na versão 0.7.0.

- **Catálogo:** `ork memory time catalogo` pede à instância os itens que `context` e as tags podem citar e guarda o último recebido. A operação é `catalog.read`, na [referência do catálogo do time](../referencia/contratos/catalogo-do-time-rm121.md), com corpus em `core/test/fixtures/team-catalog-v1.json`.
- **Marcação:** cria um rascunho na pasta do usuário, sem enviar. O texto é escrito pelo builder ou sugerido por uma candidata ou por um item de handoff.
- **Candidatas:** as decisões registradas numa fase aparecem quando ela termina, junto com as decisões fechadas e com a lição de uma nota dada por uma pessoa. O `ork pulse` e o `ork_observe` mostram a contagem e o comando, sem título.
- **Prévia e confirmação:** a prévia mostra o registro inteiro que será assinado. A confirmação é uma palavra digitada no terminal ou a resposta de um diálogo do host, uma por memória. A função que põe memória na fila recusa a chamada sem a prova dessa confirmação.
- **Critério de saída:** provado por `core/test/rm121-f4-saida.test.ts`, com um `orkmind` de teste: nada sai sem confirmação depois da prévia, na marcação pelo `ork`, pelo MCP e nas candidatas, e o lote só sai com cada memória homologada.
- **Limite:** quem controla o terminal ou o cliente MCP pode responder pela pessoa, e o `ork` não tem como perceber.
- **Falta no OrkMind:** um comando para o operador gravar o catálogo. Sem o item do próprio time no catálogo, nenhuma memória pode ser marcada.
- **Falta medir:** o diálogo com uma prévia longa, no Claude Code e no Codex, com uma pessoa. Até lá, a prévia com mais de 30 linhas só é confirmada no terminal.
- **Uso:** os passos estão no [guia de memória](../guias/memoria-e-handoff.md#marcar-memória-para-o-time-rm-121-f4).

### F5 no núcleo

A thread ork-rm121f5entre, no modo #Auto, entregou o lado do `ork`, que entrou na `main` pelo PR #400 e saiu na 0.6.29. No OrkMind, as seis operações da revisão são da thread okm-rm121f5noork, entraram na `main` de lá pelo PR #13 e saem na versão 0.7.0.

- **Contrato:** seis operações novas em `orkmind.team-identity/v1`, na [referência da revisão do time](../referencia/contratos/revisao-do-time-rm121.md), com corpus comum em `core/test/fixtures/team-review-v1.json`.
- **Revisão:** Arquiteto e Liderança leem o pedido inteiro com `ork memory time revisar` e digitam `aprovar` ou `recusar`. A recusa pede motivo. Não há ferramenta MCP para decidir, e o comando é recusado em sessão despachada.
- **Gravação direta:** memória baixo, médio ou importante de Arquiteto ou Liderança vale assim que chega à instância.
- **Obrigatória:** depois que a instância recebe a memória, o `ork` do autor abre um PR no repositório da rede, para a branch `ork/memoria-do-time`, sem o conteúdo. Ela só pode ser aprovada com o merge lido na forja. O merge feito por quem revisa já é a aprovação dessa pessoa; o de outra conta pede a palavra digitada. Até o PR existir, o envio continua na fila e no `ork doctor`.
- **Autor e perfil:** o autor vê o estado dos próprios pedidos e o motivo da recusa com `ork memory time pedidos`. A Liderança troca o perfil de uma pessoa com `ork memory time perfil`.
- **Critério de saída:** provado por `core/test/rm121-f5-saida.test.ts`, com um `orkmind` e uma forja de teste, nas formas do GitHub e do GitLab: baixo, médio e importante de Builder só valem depois da aprovação, e a obrigatória só vale depois do merge.
- **Limite:** quem controla o terminal controla a resposta. A instância não fala com a forja, então confere a evidência do merge contra o pedido e a guarda, sem saber se o merge aconteceu.
- **No OrkMind:** depois de atualizar para a 0.7.0, o operador roda `declare` de novo na instância.
- **Falta provar:** o uso com uma instância do Time e um repositório da rede reais, no GitHub e no GitLab.
- **Sem fatia definida:** retirar uma memória desatualizada, que a F1 propõe para o Mantenedor. O dono decide onde entra.
- **Uso:** os passos estão no [guia de memória](../guias/memoria-e-handoff.md#revisar-a-memória-do-time-rm-121-f5).

### F6a no núcleo

A thread ork-rm121f6a, no modo #Auto, entregou o lado do `ork`, que entrou na `main` pelo PR #402 e saiu na 0.6.30. No OrkMind, a operação `memory.list` é da thread okm-rm121f6aleit, entrou na `main` de lá pelo PR #15 e sai na versão 0.8.0.

- **Contrato:** `memory.list`, a décima operação de `orkmind.team-identity/v1`, na [referência da leitura do time](../referencia/contratos/leitura-do-time-rm121.md), com corpus comum em `core/test/fixtures/team-list-v1.json`.
- **Quando:** ao despachar o GOAL de uma thread com item do roadmap, fora de #Fast, o `ork` pede as obrigatórias a cada time configurado cuja inscrição na rede inclui o projeto.
- **Conferência:** cada memória vem com o pedido assinado e com a evidência da aprovação. Fica fora a que não confere e a que tem um segredo reconhecido pelo `ork`.
- **Prompt:** um bloco no fim do prompt traz título, origem, contexto, camadas, documentação e o conteúdo inteiro de até 50 memórias. As que não cabem aparecem numa linha, com a quantidade e os títulos.
- **Sem o Time:** o GOAL é despachado mesmo assim, com o motivo no prompt, na saída e no ledger. O `ork doctor` e o `ork memory status` mostram a última leitura de cada time.
- **Privacidade:** só a conta do builder lê o arquivo de prompt que tem o bloco, e a telemetria exporta o prompt sem ele.
- **Critério de saída:** provado pelos testes `rm121-f6a-saida`, `rm121-f6a-leitura` e `rm121-f6a-prompt`, em `core/test`, com um `orkmind` de teste.
- **No OrkMind:** depois de atualizar para a 0.8.0, o operador roda `declare` de novo na instância.
- **Falta provar:** o uso com uma instância do Time real.
- **Uso:** os passos estão no [guia de memória](../guias/memoria-e-handoff.md#memória-obrigatória-no-goal-rm-121-f6a).

### Relação com outros itens

- [RM-025](RM-025-company-brain-fundacao.md): dá a ontologia da empresa no OrkMind, base do catálogo para onde aponta o contexto de cada memória na F1.
- [RM-026](RM-026-workspace-empresarial.md): dá o contexto citável, os dossiês e as coleções pelos quais a memória do time chega a agentes, CLI e MCP na F6b, e recebe a memória do time como fonte.
- [RM-089](RM-089-orkastery-network-coletiva-da-empresa.md): dá o repositório da rede, onde a memória obrigatória abre PR, e o acesso pela conta GitHub ou GitLab; continua sem sincronizar memória, e a página da RM-089 não muda.
- [RM-047](RM-047-fabrica-em-varias-maquinas.md): dá a fábrica em várias máquinas do mesmo builder, e cada máquina entra na instância do Time com a própria chave na F3.
- [RM-091](RM-091-ork-mesh-no-site-para-empresas-e-times.md): recebe o desenho das instâncias e dos perfis para explicar a empresas e times o que a memória do time compartilha e o que fica local.
- [RM-018](RM-018-ontologia-de-portfolio.md): dá o catálogo de produto, projeto e iniciativa, que vira o item Sistema/Produto do contexto na F1.
- [RM-073](RM-073-modelos-de-decisao-no-ork-e-no-orkmind.md): pode dar o sinal rápido que propõe candidatas no fim da fase na F4, sem trocar a prévia nem a confirmação do builder.
- [RM-038](RM-038-busca-semantica-na-memoria.md): dá a busca por significado, pela qual a memória importante chega às fases na F6b.
- [RM-006](RM-006-orkmind-na-fabrica.md): dá o OrkMind ligado na fábrica, que grava decisões e handoffs de cada thread e vira a instância Builder na F2.
- [RM-008](RM-008-loop-de-aprendizado.md): dá o caminho das lições até o GOAL e o PLAN. A memória obrigatória do time chega ao GOAL na F6a, num bloco separado das lições.
- [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md): trata da telemetria; a memória compartilhada não passa pelo coletor.
- [RM-044](RM-044-documentacao-como-codigo.md): mantém a documentação no repositório de cada produto; a memória cita essa documentação em vez de copiar, pela decisão 11.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** fora da tabela de prioridade aprovada em 23/11/2026; o dono decide a posição no refinamento.
- **Horizonte / alvo / previsão / confiança / marcos:** refinamento das fatias F1 a F6, começando pela F1; sem previsão de entrega.
- **Dependências e bloqueios (ID, owner, próxima revisão):** RM-025 e RM-018 para a F1; RM-006 para a F2; RM-089 e RM-047 para a F3 e a F5; RM-073 para a F4, sem bloquear; RM-008, RM-038 e RM-026 para a F6b. Owner: Julio; revisão no PLAN de cada fatia.
- **Premissas / riscos / mitigação:**
  - A memória privada pode vazar para o time; a marcação com prévia e confirmação da decisão 9 mitiga.
  - A instância do Time pode faltar; a fila local e o aviso no `ork doctor` da decisão 8 mitigam.
  - O índice da Organização pode expor demais; ele leva só título, contexto, tags, importância e time, pela decisão 5.
  - A memória pode repetir a documentação; ela cita a doc em vez de copiar, pela decisão 11.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** o dono abriu o item em 10/12/2026 e tomou as 11 decisões da seção "Decisões do dono", registradas em 18/12/2026; as fatias são proposta e podem mudar no PLAN de cada uma.

## Estado com evidências

O item está em Refinamento. A F1, com contrato, validação e teste, entrou na `main` pelo PR #384 e saiu na 0.6.27. A F2 saiu no OrkMind 0.6.0. A F3, a F4 e a F5 do lado do `ork` entraram na `main` pelos PR #397, #399 e #400 e saíram na 0.6.29. O lado do OrkMind das três saiu na versão 0.7.0 dele. A F6a do lado do `ork` entrou na `main` pelo PR #402 e saiu na 0.6.30. O lado do OrkMind da F6a sai na versão 0.8.0 dele. Falta a F6b. O estado do frontmatter descreve o item inteiro e muda com as próximas fatias.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Refinamento | sem registro | 2027-01-01 | Julio |
| Documentação | Rascunho | sem registro | 2027-01-01 | Julio |
| Código | Não iniciado | sem registro | 2027-01-01 | Julio |
| Testes | Não iniciados | sem registro | 2027-01-01 | Julio |
| Deploy | Não implantado | sem registro | 2027-01-01 | Julio |
| Exposição | Flag desligada | sem registro | 2027-01-01 | Julio |
| Habilitação | Pendente | sem registro | 2027-01-01 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futuras threads de cada fatia; A: Julio; C: responsáveis pelo OrkMind e pela rede da RM-089; I: builders dos times afetados.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** o agente da thread ork-orkmindtime, no modo #Auto, redigiu a página; o agente da thread ork-rm121pergunt acrescentou as perguntas 7 a 10; o agente da thread ork-rm121refino, no modo #Auto, registrou as decisões do dono, o desenho e as fatias, sem criar código; o agente da thread ork-rm121f1, no modo #Auto, fez a F1 no `ork` e propôs os perfis e a métrica; os agentes da thread ork-rm121f3, no modo #Auto, definiram o contrato de identidade e fizeram a F3 no `ork`; os agentes da thread ork-rm121f4, no modo #Auto, definiram a operação do catálogo e fizeram a F4 no `ork`; os agentes da thread ork-rm121f5entre, no modo #Auto, definiram o contrato da revisão e fizeram a F5 no `ork`; os agentes da thread ork-rm121f6a, no modo #Auto, definiram o contrato da leitura e fizeram a F6a no `ork`.
- **Próxima ação, responsável e prazo:** o dono revisa os perfis e a métrica propostos e decide quando o piloto começa; no OrkMind, uma nova thread faz o comando que grava o catálogo; com a versão 0.8.0 dele, a prova da F3 à F6a com os dois lados juntos e a medição do diálogo com uma pessoa; depois, o PLAN da F6b; responsável: Julio; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-10 | Item criado em Discovery, começando por um estudo | Decisão do dono em 10/12/2026 | Julio decidiu; o agente da thread ork-orkmindtime redigiu a página |
| 2026-12-15 | Perguntas 7 a 10 acrescentadas ao estudo; relação com a RM-089 atualizada; RM-044 e RM-008 acrescentadas à relação com outros itens; o item continua em Discovery | Decisão do dono em 15/12/2026: parte do conhecimento do time fica como documentação no repositório da rede do time e parte fica no OrkMind central | Julio decidiu; o agente da thread ork-rm121pergunt redigiu a mudança |
| 2026-12-18 | Item passa de Discovery a Refinamento; decisões do dono, desenho, fatias F1 a F6 com critério de saída, pontos em aberto e relação com RM-025, RM-026, RM-047, RM-091, RM-018 e RM-073 acrescentados | Decisões do dono em 18/12/2026 sobre as 10 perguntas do estudo | Julio decidiu; o agente da thread ork-rm121refino redigiu a mudança |
| 2026-12-18 | F1 no `ork`: contrato `orkmind.team-memory/v1`, validação e teste do critério de saída numa branch, sem PR; perfis e métrica propostos; thread do OrkMind listada | Thread ork-rm121f1, decisões no ledger dela | O agente da thread ork-rm121f1 (#Auto) decidiu e redigiu; o dono revisa |
| 2026-12-21 | F1 do lado do `ork` entrou na main pelo PR #384 e saiu na 0.6.27 | PR #384 e seção 0.6.27 do CHANGELOG | versão 0.6.27 |
| 2026-12-28 | F2 registrada como entregue no OrkMind 0.6.0; quem opera cada instância deixa de ser ponto em aberto | OrkMind 0.6.0, de 23/12/2026, e resposta do dono em 22/12/2026 no ledger da thread okm-rm121f2 | Julio decidiu; o agente da thread ork-rm121f3 redigiu |
| 2026-12-28 | F3 no `ork`: contrato `orkmind.team-identity/v1`, chave da máquina, fila local e aviso no `ork doctor` numa branch, sem PR; troca de perfil pela Liderança passa para a F5 | Thread ork-rm121f3, decisões no ledger dela | O agente da thread ork-rm121f3 (#Auto) decidiu e redigiu; o dono revisa |
| 2026-12-29 | F3 no `ork` entrou na `main` pelo PR #397. F4 no `ork`: catálogo do time, marcação, candidatas, prévia e confirmação numa branch, com o PR por abrir | PR #397 e thread ork-rm121f4, decisões no ledger dela | O agente da thread ork-rm121f4 (#Auto) decidiu e redigiu; o dono revisa |
| 2026-12-31 | F4 no `ork` entrou na `main` pelo PR #399, e `catalog.read` entrou na `main` do OrkMind pelo PR #12 dele. F5 no `ork`: revisão, gravação direta, PR da obrigatória e troca de perfil numa branch, com o PR #400 aberto | PR #399, PR #12 do OrkMind e thread ork-rm121f5entre, decisões no ledger dela | O agente da thread ork-rm121f5entre (#Auto) decidiu e redigiu; o dono revisa |
| 2026-12-31 | F3, F4 e F5 do lado do `ork` entraram na main pelos PR #397, #399 e #400 e saíram na 0.6.29 | PR #397, #399 e #400 e seção 0.6.29 do CHANGELOG | versão 0.6.29 |
| 2026-12-31 | F6 dividida em F6a e F6b. F6a no `ork`: contrato da leitura do time, obrigatórias no GOAL e última leitura no `ork doctor` e no `ork memory status`, numa branch, com o PR por abrir | Thread ork-rm121f6a, decisões no ledger dela | O agente da thread ork-rm121f6a (#Auto) decidiu e redigiu; o dono revisa |
| 2027-01-01 | F6a do lado do `ork` entrou na main pelo PR #402 e saiu na 0.6.30 | PR #402 e seção 0.6.30 do CHANGELOG | versão 0.6.30 |
