---
id: RM-107
tipo: roadmap
titulo: IDs de thread e diagnóstico do adaptador
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-12-02T03:09:37-03:00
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
    commit: 5d370ae
    pr: null
sdlc:
  thread: ork-rm107prefixo
  modo: "#Auto"
  fase: SHIP
  status: aberta
---

# RM-107: IDs de thread e diagnóstico do adaptador

> **Em uma frase:** a criação informa o id efetivamente persistido, bundles aceitam o contrato estrutural do id e um adaptador ausente aponta o caminho relativo e o reparo do host.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem cria uma thread precisa do id final, inclusive depois de truncamento e colisão. Quem prepara ou reproduz um bundle precisa validar o id pelo contrato estrutural e pelo projeto quando esse contexto existe. Quem despacha por um projeto preparado precisa receber um diagnóstico acionável quando o adaptador do host não está instalado.
- **Evidências e fonte:** os relatos #328 e #326 registraram as duas superfícies do problema. A inspeção do núcleo encontrou prefixo fixo no bundle e uma recusa de instalação sem o destino relativo nem o comando do host.
- **Objetivo/OKR:** toda criação persistida termina com `thread.id=<id>` e todo bloqueio por adaptador ausente preserva a causa tipada, informa o destino relativo e apresenta `ork adapter install <host>`.
- **Hipótese:** se o id final for saída explícita e a capacidade do runtime for a fonte comum do doctor e do despacho, então automações usam a identidade persistida e o bloqueio de instalação tem uma correção reproduzível.
- **Métrica principal / linha de base / meta / janela / fonte:** a linha de base são os casos que reproduzem prefixo fixo, nome encurtado e adaptador ausente. A meta é a suíte focada e o verify oficial verdes no mesmo HEAD. A fonte é o recibo do verify da thread.
- **Métricas de proteção:** nenhum id existente é migrado; nenhum caminho absoluto entra no diagnóstico; replay sem vínculo confiável usa apenas a regra estrutural; nenhum alias pelo nome original é prometido.

## Escopo e validação

- **Incluído:** validador estrutural compartilhado; vínculo ao `project.abbrev` e à thread persistida no preparo do bundle; aviso de truncamento em stderr; `thread.id=<id>` como última linha de stdout na criação comum e em `--from-finding`; diagnóstico do adaptador para Claude Code e Codex; referências da CLI, testes, roadmap e changelog.
- **Fora de escopo:** migrar ids, branches ou bundles existentes; mudar o limite do assunto; instalar adaptador automaticamente; aceitar o nome original como alias; executar SHIP pelo Codex; push, PR, merge, tag ou publicação.
- **Entregáveis e critérios de aceite:** ids inválidos dizem qual regra estrutural falhou; o preparo confere formato, projeto e thread persistida; o replay preserva sua forma de recusa; aviso e id final aparecem somente depois da persistência; doctor, terminal e gate mostram causa, caminho relativo e reparo; referências em pt-BR e inglês descrevem o mesmo contrato.
- **Piloto, medição e critérios de expansão/interrupção:** a entrega se limita ao núcleo e às páginas versionadas desta RM. Qualquer novo contrato público, migração ou ação de SHIP exige item próprio e nova verificação.

### Contrato público desta entrega

A criação persistida por `ork thread new`, inclusive com `--from-finding`, escreve `thread.id=<id>` como última linha de stdout. Se o limite descartar caracteres válidos do assunto, o aviso localizado sai em stderr. O id dessa linha é o que os comandos seguintes aceitam.

Na ferramenta MCP `ork_thread_new`, a chave booleana `assuntoEncurtado` é o equivalente do aviso da CLI. Ela vale `true` quando o limite descarta caracteres do assunto e `false` nos demais casos.

O diagnóstico `runtime.context.installation` continua sendo a causa estável. O detalhe acrescenta somente o destino relativo do host e o comando `ork adapter install <host>`. O reparo do gate mantém o passo seguinte de retry com o prompt já gravado.

### Item futuro: SHIP pelo Codex

SHIP pelo Codex permanece uma proposta futura, sem implementação ou habilitação nesta entrega. Esse é o item 2 do relato #328. O item se liga à continuidade da fábrica na [RM-063](RM-063-fabrica-que-nao-para.md) e à execução de ações autorizadas na [RM-093](RM-093-acao-do-dono-executada-pela-fabrica.md). Uma fatia futura deverá definir autoridade, transporte, prova do push, idempotência e rollback antes de alterar o estado deste item.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção priorizada para a 0.6.18 a partir dos relatos #328 e #326; sem pontuação declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** alvo 0.6.18. Marcos: contrato estrutural, saída efetiva, diagnóstico do adaptador, documentação e verify oficial.
- **Dependências e bloqueios (ID, owner, próxima revisão):** [RM-063](RM-063-fabrica-que-nao-para.md) e [RM-093](RM-093-acao-do-dono-executada-pela-fabrica.md) recebem a ligação do item futuro de SHIP pelo Codex. Owner: Condução do roadmap; revisão quando a proposta futura ganhar PLAN próprio.
- **Premissas / riscos / mitigação:** um id estrutural pode pertencer a outro projeto; o preparo confere o manifesto e a thread persistida. Um diagnóstico pode expor dado da máquina; somente o caminho relativo definido pelo host entra no texto. Uma mudança de saída pode quebrar retratos; as referências e os testes bilíngues fixam a última linha.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 separa validação estrutural e vínculo ao projeto; D2 preserva a criação e acrescenta aviso e id final; D3 usa a capacidade do runtime como fonte comum. As decisões complementares estão no ledger da thread.

## Estado com evidências

A implementação está na branch da thread. Os testes focados são executados antes de cada commit. Esta página não declara SHIP, publicação, tag, merge nem deploy.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-02 | Condução do roadmap |
| Documentação | Em revisão | — | 2026-12-02 | Condução do roadmap |
| Código | Mesclado | commit `5d370ae` | 2026-12-02 | Condução do roadmap |
| Testes | Em execução | — | 2026-12-02 | Condução do roadmap |
| Deploy | Não implantado | — | 2026-12-02 | Condução do roadmap |
| Exposição | Flag desligada | — | 2026-12-02 | Condução do roadmap |
| Habilitação | Pendente | — | 2026-12-02 | Condução do roadmap |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Condução do roadmap; C: CHECK independente e manutenção do núcleo; I: builders que criam threads e operam os runtimes.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa as tarefas do PLAN e registra decisões autônomas; o CHECK independente e os gates do núcleo permanecem responsáveis pela revisão e pela autorização de entrega.
- **Próxima ação, responsável e prazo:** concluir o GO com verify oficial e bundle derivado, então encaminhar o mesmo HEAD ao CHECK independente; responsável: condução da thread; alvo 0.6.18.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-02 | Item criado com implementação, provas e documentação da RM-107 | Relatos #328 e #326, GOAL, PLAN e claims da thread | sessão GO da thread |
| 2026-12-02 | Normalizadores dos testes de idioma substituem a pasta do cenário antes dos padrões hexadecimais | Ajuste de teste motivado pelo TMPDIR com UUID introduzido no verify da RM-105; o produto da RM-107 não muda | sessão GO da thread |
