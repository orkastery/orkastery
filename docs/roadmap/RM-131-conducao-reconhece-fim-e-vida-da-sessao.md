---
id: RM-131
tipo: roadmap
titulo: Condução reconhece o fim e a vida da sessão
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-31T12:25:57-03:00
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
    commit: 67bfecf
    pr: 395
sdlc:
  thread: ork-conducao2212
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-131: Condução reconhece o fim e a vida da sessão

> **Em uma frase:** a fase terminada com prova recebe um só resultado e libera a condução, e a sessão viva não é declarada morta nem despachada de novo.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz threads com sessões do Claude Code ou do Codex via fases terminadas sem resultado, sessões vivas declaradas mortas e a condução presa a uma sessão que já tinha acabado. Era preciso usar `ork conducao assumir` ou repetir a fase.
- **Evidências e fonte:** medição local de 2026-12-08 a 2026-12-22.
  - Codex: em 93 despachos desde 2026-12-10, o sensor recusou 16, todos com pasta do dia ou rollout com escrita de grupo.
  - Claude Code: em 139 sessões com Stop limpo, 17 tiveram uma ferramenta chamada por mod depois dele. Quatro dessas 17 não concluíram a fase.
- **Objetivo/OKR:** cada fase terminada com prova tem um único resultado, e o próximo despacho segue sem intervenção.
- **Hipótese:** se o `ork` consultar a transcrição do Claude Code e o controller do Codex antes de decidir, então a fase provada conclui e a sessão viva é preservada, porque a decisão deixa de depender só do Stop e do observador.
- **Métrica principal / linha de base / meta / janela / fonte:** casos de defeito reproduzidos no GOAL que ainda terminam errado; linha de base de todos os casos reproduzidos na versão 0.6.28; meta de zero; medida pelas suítes `rm131-codex-vivo`, `rm131-fim-de-turno-claude` e `rm131-reserva-de-conducao` em cada verify.
- **Métricas de proteção:** fase sem prova não conclui; sessão com trabalho pendente continua com a condução; os intervalos de consulta e os prazos não mudam.

## Defeitos corrigidos

| Situação | Antes | Agora |
| --- | --- | --- |
| Ferramenta chamada por mod depois do Stop | contava como retomada do turno, e a fase não concluía | não conta; chamada do modelo continua contando |
| Sessão do Claude Code sem o Stop | erro do observador ou espera sem prazo | conclui pelo fim de turno da transcrição, com a prova da fase |
| Sessão ausente da lista do runtime, com Stop limpo | `runtime.unavailable` | conclui, com a prova da fase |
| Outra sessão despachada antes do prazo de ociosidade | a anterior ficava sem resultado | a anterior recebe um só resultado, se o fim do turno e a fase estiverem provados |
| Sessão do Codex viva e sem observador | declarada morta depois de 10 minutos, com retry automático | o controller é consultado, e a sessão viva é preservada |
| Sessão do Codex terminada e sem observador | declarada morta e despachada de novo | o resultado é gravado pelo estado do controller |
| Rollout do Codex com escrita de grupo | sempre recusado, com erro genérico | aceito dentro de uma pasta 0700 do próprio usuário; a recusa diz a causa e a correção |
| Batida iniciada pelo cron com umask 0002 | criava pasta e rollout com escrita de grupo | roda com umask 0022 ou mais restrito |
| Próximo despacho depois de uma fase provada | recusado com `conducao.em-andamento` | grava o resultado anterior e segue |
| `ork conducao assumir` com a sessão em outro perfil | consultava a conta errada e apagava a reserva da sessão viva | consulta e encerra a sessão na conta do perfil dela |
| Retry com uma sessão anterior terminada e ainda aberta | impedido | permitido, a não ser que ela tenha voltado a trabalhar |
| Teste do despacho por controller em máquina lenta | o turno simulado terminava antes da evidência | o runtime simulado espera a evidência, com a mesma asserção |

A regra completa, estado por estado, está em [verificação](../guias/verificacao.md). O uso da condução está em [modos](../guias/modos.md).

## Escopo e validação

- **Incluído:** fim de turno pela transcrição do Claude Code, vida e fim da sessão do Codex pelo controller, permissão da fonte do Codex, umask da batida, reserva de condução, `ork conducao assumir`, retry, teste do despacho por controller, guias, aviso de umask nas duas línguas e CHANGELOG.
- **Fora de escopo:** projeto sem o MCP do `ork`, ganchos do adaptador do Claude Code, sessões do Grok, umask do Codex aberto fora do `ork` e permissão de pastas que já existem.
- **Entregáveis e critérios de aceite:** cada grupo de casos prova um critério.
  - `RM131-EVIDENCIA`: o despacho por controller termina em `fase_concluida` mesmo com atraso na evidência.
  - `RM131-FONTE`: escrita de grupo só passa dentro de pasta 0700 do próprio usuário; escrita de outros é sempre recusada.
  - `RM131-UMASK`: a batida roda com umask 0022, ou com o do processo pai quando ele é mais restrito.
  - `RM131-VIDA`: sessão viva não é declarada morta; sessão terminada com trabalho conclui; sem trabalho, o motivo é `phase.no-work-evidence`.
  - `RM131-MOD`: chamada de mod não cancela o fim do turno; chamada do modelo cancela.
  - `RM131-SEMSTOP`, `RM131-AUSENTE` e `RM131-PENDENTE`: sem o Stop, só conclui o turno encerrado, com a prova da fase e sem trabalho pendente.
  - `RM131-SUPERADA`: a sessão anterior recebe um só resultado, e a sessão nova não muda.
  - `RM131-RESERVA`, `RM131-ASSUMIR` e `RM131-RETRY`: a condução sai da sessão que terminou e fica com a que trabalha.
- **Piloto, medição e critérios de expansão/interrupção:** o merge depende do verify oficial e do CHECK independente. Se uma fase com trabalho pendente for concluída, a correção volta ao GO.

## Limites conhecidos

- **Formato da transcrição:** o fim do turno depende do registro `turn_duration` do Claude Code. Sem ele, a transcrição não prova o fim e vale a regra anterior. A exceção é a sessão em `done` por 10 minutos, que conclui com a prova da fase mesmo com a transcrição ilegível.
- **Projeto sem o MCP do `ork`:** a fase termina em `phase.no-work-evidence`, sem retry automático e com a condução liberada.
- **`CODEX_HOME` sem pasta 0700 acima:** o rollout com escrita de grupo continua recusado, agora com a causa.
- **Uso de `ork conducao assumir`:** o comando passa a encerrar a sessão viva na conta dela. Automação que o chama antes de cada despacho deve usar só `ork phase run`, que recusa enquanto a sessão trabalha.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de defeitos que interrompiam a condução, por tarefas atômicas do PLAN aprovado em 2026-12-23, sem pontuação.
- **Horizonte / alvo / previsão / confiança / marcos:** alvo 0.6.29; implementação, verify oficial, CHECK e entrega pelos gates do núcleo, sem data de publicação prometida.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial da thread; Manutenção do núcleo revisa no CHECK.
- **Premissas / riscos / mitigação:** o principal risco é concluir uma fase com trabalho pendente; tarefa em segundo plano, despertar agendado, pergunta, permissão sem resposta e turno aberto impedem a conclusão sem o Stop. Reverter os commits devolve o comportamento anterior, sem dado a migrar.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** decisões da condução #Auto em 2026-12-22 e 2026-12-23, resumidas abaixo.

| Decisão | Resumo |
| --- | --- |
| D1 | Uma só thread e um só item, RM-131, em quatro partes. |
| D2 | O teste é corrigido pela ordem dos eventos, sem prazo maior, repetição, pulo ou asserção mais fraca. |
| D3 | Escrita de grupo no rollout só é aceita com uma pasta 0700 do próprio usuário acima. |
| D4 | A batida e o retry consultam os processos e o fim do turno no controller antes de declarar a morte. |
| D5 | Chamada de mod não conta como retomada. A correção fica no núcleo. |
| D6 | Sem o Stop, vale o fim de turno do runtime com a prova da fase. |
| D7 | O próximo despacho encerra a fase provada, e `assumir` usa a conta do perfil. |
| D8 | Projeto sem o MCP do `ork` fica fora. |
| D9 | A batida endurece o umask na própria entrada. |
| D10 | A espera do runtime simulado é uma opção explícita do teste. |
| D11 | Só um autor grava o resultado em cada runtime, sob a trava de ingestão. |
| D12 | Sem o Stop, só o caso provado conclui. |
| D13 | A leitura da transcrição é conservadora. Com o Stop, ela só indica conversa posterior. |
| D14 | A vida da sessão do Codex vem dos metadados do controller. |
| D15 | O próximo despacho grava o fim provado antes de consultar ou parar a sessão. |
| D16 | `ork_observe` e o leitor de fim de turno usam as regras do observador. |
| D17 | A entrega tem doze tarefas, com o CHANGELOG na primeira e esta página na última antes do bundle. |
| D18 | As claims do GOAL ficam como estão, e entram catorze claims novas. |
| D19 | A transcrição e a tela não são relidas sem mudança. |
| D20 | A claim de privacidade dos arquivos novos ganha um segundo comando. |
| D21 | A verificação do CHANGELOG só aceita a entrada deste item. |
| D22 | Tempo medido fica no plano, com o roteiro, e não vira claim. |
| D23 | Com o turno aberto, a leitura do fim da transcrição dobra até trazer uma linha inteira. |

## Estado com evidências

A entrega entrou na `main` pelo PR #395 e saiu na 0.6.29. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-31 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-31 | Manutenção do núcleo |
| Código | Mesclado | commit `67bfecf` · PR #395 | 2026-12-31 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-31 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-31 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-31 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-31 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem threads com Claude Code ou Codex.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN no modo `#Auto`; o CHECK independente revisa o resultado.
- **Próxima ação, responsável e prazo:** acompanhar relatos sobre o fim e a vida da sessão na condução; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-23 | Item criado com o fim de turno provado, a vida da sessão pelo controller e a reserva liberada pela prova | medição local, GOAL e PLAN | condução #Auto da thread |
| 2026-12-31 | Entrega entrou na main pelo PR #395 e saiu na 0.6.29 | PR #395 e seção 0.6.29 do CHANGELOG | versão 0.6.29 |
