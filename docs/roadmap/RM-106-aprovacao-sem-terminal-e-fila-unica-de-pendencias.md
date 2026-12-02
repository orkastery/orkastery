---
id: RM-106
tipo: roadmap
titulo: Aprovação sem terminal e fila única de pendências
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-12-01T23:45:16+00:00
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
    commit: b063206
    pr: null
sdlc:
  thread: ork-rm106permiss
  modo: "#Auto"
  fase: SHIP
  status: aberta
---

# RM-106: Aprovação sem terminal e fila única de pendências

> **Em uma frase:** o dono responde a pedidos de permissão pelo diálogo nativo, e o pulse reúne pendências cadastradas sem esconder fontes incompletas.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz trabalho por sessão precisava voltar ao terminal solicitante para decidir um PermissionRequest, enquanto pulse e sessions hitl podiam apresentar partes diferentes da fila ou converter falha de consulta em ausência de pendência.
- **Evidências e fonte:** [issue #329](https://github.com/orkastery/orkastery/issues/329), GOAL, PLAN, decisões e parecer independente da thread `ork-rm106permiss`; as provas focadas reproduzem correlação incorreta, fonte parcial e perfil desativado com sessão viva.
- **Objetivo/OKR:** permitir a resposta correlacionada do dono sem depender do terminal solicitante e fazer os consumidores públicos lerem a mesma fila multiperfil com lacunas tipadas.
- **Hipótese:** se o pedido ficar preso à sessão, ao receptor vivo e a recibos de uso único, e se todas as fontes entrarem por um scanner com orçamento total, então a decisão chega ao pedido certo e a fila deixa de afirmar completude sem prova.
- **Métrica principal / linha de base / meta / janela / fonte:** pedidos correlacionados e fontes parciais que terminam com resultado tipado nas provas focadas e no verify oficial; a linha de base são as reproduções registradas na thread.
- **Métricas de proteção:** nenhum segredo chega ao ledger ou à apresentação; nenhuma sessão solicitante assume a identidade do dono; nenhuma fonte parcial vira fila vazia; eventos fora do PermissionRequest reconhecido continuam observacionais.

## Escopo e validação

- **Incluído:** PermissionRequest do despacho reconhecido; diálogo nativo do servidor do dono; recibos locais correlacionados; prazo canônico com margem de abertura; sensor condicional do Claude Code; scanner multiperfil; pulse, sessions hitl e roadmap status; localização em português e inglês.
- **Fora de escopo:** aprovação bloqueante em Codex ou Grok; evento nativo assinado como ingresso; comando, flag ou ferramenta MCP nova; mudança da lista de canais; resposta automática a pedido apenas exibido na fila. Permanecem nos itens de origem: aviso de executor parado e sessão morta esperando na [RM-063](RM-063-fabrica-que-nao-para.md); confiança no projeto e na pasta da thread, com pasta de trabalho fora da área protegida, na [RM-055](RM-055-impedimento-do-dono-vira-hitl.md) e na [issue #326](https://github.com/orkastery/orkastery/issues/326); `ork phase resume --mensagem` na mesma sessão na [RM-064](RM-064-conta-esgotada-nao-para-a-fase.md) e na issue #326; contas ordenadas por projeto, com reserva declarada, e redespacho quando a cota volta na [RM-033](RM-033-rotacao-de-contas.md), na RM-064 e na issue #326.
- **Entregáveis e critérios de aceite:** `sessions event` abre, espera e devolve a decisão somente para PermissionRequest de despacho reconhecido; allow ou deny alcança apenas o pedido vivo correlacionado; expiração segue a recomendação de negar; pulse e sessions hitl mostram pedidos por fonte e declaram lacunas; build, provas focadas e verify oficial ficam verdes.
- **Piloto, medição e critérios de expansão/interrupção:** o roteiro isolado do smoke sonda Bash nos modos suportados e relata apenas ferramentas realmente observadas. O smoke real fica fora desta entrega. O efeito numa conta configurada em auto mode não foi observado. Sem recibo do smoke real, disponibilidade externa permanece não confirmada. A expansão para outra ferramenta ou runtime exige nova observação e contrato próprio.

### Contratos públicos desta fatia

`ork sessions event` continua observacional para os demais eventos. No PermissionRequest com despacho reconhecido, ele projeta somente ferramenta, caminho, comando, descrição, `permission_mode`, `agent_id` e `tool_use_id`, abre o pedido, espera pelo desfecho correlacionado e devolve a decisão tipada. Conteúdo de arquivo e sugestões de permissão não são transportados.

O prazo vem do pedido canônico e precisa caber, com margem de abertura, dentro da chamada do sensor e do gancho. A documentação não fixa uma duração. Se esse encaixe não puder ser provado, a integração fica indisponível; depois de um despacho reconhecido, falha e expiração fecham em deny.

O modo `permission_mode` limita as alternativas. Somente `default` admite allow. A sessão despachada herda o modo da conta porque o despacho não troca esse modo; numa conta configurada em auto mode, a ponte só nega. Quando allow não é permitido, a fila mantém deny e seguir a recomendação, sem inventar uma aprovação. Um allow aceito vale somente para a chamada corrente e não reaplica sugestões permanentes.

A separação da claim C6 é uma prova de protocolo dentro da fronteira de confiança da conta local. Ela não promete isolamento contra outro processo executado pela mesma conta do sistema operacional.

Pulse e sessions hitl consultam as fontes cadastradas com um orçamento total. Sessão viva de perfil desativado continua visível com rótulo; fonte que não fornece pergunta declara a indisponibilidade; falha ou orçamento esgotado produz lacuna tipada. A batida entrega os itens encontrados junto da lacuna parcial. Falha total continua sendo falha.

O smoke isolado tem Bash como sonda explícita. O smoke real e a observação do efeito em auto mode não fazem parte desta entrega. A documentação não promete aprovação para ferramenta que a saída do smoke não tenha observado. Outros ganchos de runtime e um evento nativo assinado permanecem trabalho futuro. A futura relação com a [RM-092](RM-092-ratificacao-autenticada-de-contrato-publico-no-auto.md) deve unificar autorização pública com escopo, validade, canal e prova.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** demanda priorizada pelo builder e conduzida pela thread `ork-rm106permiss` em modo #Auto; sem pontuação declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação na branch da thread, seguida de verify oficial, CHECK independente e SHIP pelos gates do núcleo; sem previsão pública.
- **Dependências e bloqueios (ID, owner, próxima revisão):** Claude Code fornece o PermissionRequest desta fatia; a [RM-092](RM-092-ratificacao-autenticada-de-contrato-publico-no-auto.md) permanece responsável pelo contrato público futuro; revisão após o verify oficial.
- **Premissas / riscos / mitigação:** outro processo da mesma conta local está dentro da fronteira de confiança; recibos de uso único e correlação reduzem troca de pedido; campos projetados e redação anterior ao hash evitam persistência de conteúdo sensível; parcialidade sempre fica explícita.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 a D22 e as decisões autônomas do GO estão registradas no ledger da thread. Elas preservam o diálogo do dono, o sensor condicional, o scanner multiperfil e a ausência de contrato novo fora do PLAN.

## Estado com evidências

A implementação está na branch da thread. Os commits atômicos e as claims estão registrados pelo núcleo. O verify oficial, o CHECK da implementação e o SHIP ainda são evidências obrigatórias antes de declarar a entrega.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-01 | Condução do roadmap |
| Documentação | Em revisão | — | 2026-12-01 | Condução do roadmap |
| Código | Mesclado | commit `b063206` | 2026-12-01 | Condução do roadmap |
| Testes | Em execução | — | 2026-12-01 | Condução do roadmap |
| Deploy | Não implantado | — | 2026-12-01 | Condução do roadmap |
| Exposição | Flag desligada | — | 2026-12-01 | Condução do roadmap |
| Habilitação | Pendente | — | 2026-12-01 | Condução do roadmap |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: thread `ork-rm106permiss`; A: condução do roadmap; C: manutenção de sessões, HITL, pulse e adaptador Claude Code; I: builders que recebem pedidos pela fila.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a thread executa o bloco em modo #Auto com decisões autônomas registradas; o CHECK independente revisa o HEAD depois do verify.
- **Próxima ação, responsável e prazo:** concluir as provas obrigatórias e submeter o HEAD aos gates; responsável: thread `ork-rm106permiss`; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-01 | GO iniciado com as tarefas e decisões do PLAN | GOAL, PLAN e parecer independente lidos pelo transporte do núcleo | thread `ork-rm106permiss` (#Auto) |
| 2026-12-01 | Contratos de aprovação e fila única implementados na branch | commits atômicos, claims e provas focadas registrados na thread | thread `ork-rm106permiss` (#Auto) |
