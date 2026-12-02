---
id: RM-108
tipo: roadmap
titulo: Resposta OTLP de sucesso não bloqueia envios
categoria: melhoria
pai: RM-090
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-02T16:02:01-03:00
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
    commit: 0aba8e0
    pr: null
sdlc:
  thread: ork-rm108parcial
  modo: "#Auto"
  fase: SHIP
  status: aberta
---

# RM-108: Resposta OTLP de sucesso não bloqueia envios

> **Em uma frase:** uma resposta OTLP HTTP 200 sem registros rejeitados confirma o lote e deixa o próximo envio apto a alcançar o collector.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem envia logs por OTLP podia receber HTTP 200 com `partialSuccess` sem rejeições e ainda assim ter o cursor marcado como terminal. O envio seguinte parava antes do transporte.
- **Evidências e fonte:** a classificação em `core/src/telemetria-exportador.ts` tratava a presença de `partialSuccess` como rejeição. O CHECK independente do PLAN identificou também que a leitura compatível do cursor poderia neutralizar a mesma forma que a escrita continuaria gravando.
- **Objetivo/OKR:** confirmar HTTP 200 quando `rejectedLogRecords` estiver ausente ou tiver valor inteiro zero, avançar o cursor e preservar as rejeições reais e de protocolo.
- **Hipótese:** se a escrita e a leitura compartilharem a mesma definição de contador zero, então um sucesso não cria terminal ambíguo e o próximo lote continua enviável.
- **Métrica principal / linha de base / meta / janela / fonte:** os testes nomeados da RM-108 verificam classificação, cursor, aviso seguro, CLI e transporte local. O recibo do verify da thread é a fonte de aceite.
- **Métricas de proteção:** contador maior que zero continua rejeição parcial; contador inválido e `partialSuccess` não objeto continuam rejeição de protocolo; status diferente de 200 continua terminal; o aviso nunca expõe texto externo bruto.

## Escopo e validação

- **Incluído:** matriz de HTTP 200; compatibilidade com cursor parcial legado; aviso seguro nas saídas JSON e humana; paridade entre pt-BR e inglês; dois envios pela CLI contra receptor local; guias públicos e changelog.
- **Fora de escopo:** retry, backoff, lote, timeout, endpoint, headers, adesão da telemetria, deduplicação, entrega exatamente uma vez e mudança dos contratos persistidos do cursor ou da rejeição.
- **Entregáveis e critérios de aceite:** corpo vazio, objeto vazio, `partialSuccess` ausente ou `null` e objeto com contador ausente ou zero produzem `enviado`; mensagem não vazia produz `warning` seguro; rejeições reais e de protocolo permanecem terminais; cursor legado falso retoma do offset gravado; testes focados e verify passam.
- **Piloto, medição e critérios de expansão/interrupção:** a mudança usa o transporte manual existente. Uma regressão de privacidade, um novo terminal ambíguo ou uma falha além da dívida registrada interrompe a entrega.

### Contrato do aviso

O JSON inclui `warning` somente quando a resposta de sucesso traz mensagem não vazia. O valor é `{"mensagem":"<texto seguro>"}` quando a redação aceita o texto e `{"recusado":true}` quando a política o recusa. A linha humana localiza a apresentação em pt-BR ou inglês e usa o mesmo resultado seguro. A normalização remove controles antes do limite e o corte respeita pontos de código Unicode.

### Itens futuros

Cada item futuro abaixo exige decisão e prova próprias:

- Avaliar o descarte explícito do lote e o avanço do cursor quando `rejectedLogRecords` for maior que zero, com decisão própria sobre perda observável e nova prova de contrato.
- Avaliar a aceitação de `rejectedLogRecords` como número JSON sem aspas, conforme a forma ProtoJSON, sem ampliar esta correção.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção priorizada pela condução após o CHECK independente do PLAN. Não há pontuação declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação na branch da thread; marcos são matriz e cursor, superfícies da CLI, integração local, documentação e verify oficial.
- **Dependências e bloqueios (ID, owner, próxima revisão):** [RM-090](RM-090-telemetria-opentelemetry-para-sdlc-analytics.md) é dona do contrato geral de telemetria. Owner desta correção: Manutenção do núcleo. Revisão no CHECK da thread.
- **Premissas / riscos / mitigação:** a retomada pode reenviar o primeiro lote já aceito, coerente com entrega ao menos uma vez. O predicado exige tipo parcial, status 200 e contador ausente ou zero para não neutralizar terminais de protocolo ou de status.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** a matriz e o invariante do terminal compartilham a definição de contador zero; a saída segura aplica redação, `emUmaLinha`, nova redação e limite; o aviso é tipado e independente de locale. As decisões estão no ledger da thread.

## Estado com evidências

O código e os testes estão na branch da thread. O verify oficial anterior e o Agile Check independente passaram. Este GO-FIX acrescenta a segunda redação do aviso, omite mensagens apenas invisíveis, restaura as provas de não persistência do contador inválido, corrige os mutantes e atualiza os guias. O HEAD corrigido segue condicionado ao verify oficial e a um novo CHECK independente antes da entrega.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-02 | Manutenção do núcleo |
| Documentação | Em revisão | — | 2026-12-02 | Manutenção do núcleo |
| Código | Mesclado | commit `0aba8e0` | 2026-12-02 | Manutenção do núcleo |
| Testes | Em execução | — | 2026-12-02 | Manutenção do núcleo |
| Deploy | Não implantado | — | 2026-12-02 | Manutenção do núcleo |
| Exposição | Flag desligada | — | 2026-12-02 | Manutenção do núcleo |
| Habilitação | Pendente | — | 2026-12-02 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO da thread; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que usam o envio manual de telemetria.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa as decisões da condução #Auto; uma sessão em runtime diferente executa o CHECK.
- **Próxima ação, responsável e prazo:** encaminhar o HEAD deste GO-FIX ao novo CHECK independente após o verify oficial; responsável: condução da thread; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-02 | Item criado e correção implementada na branch | GOAL, PLAN, CHECK e commits atômicos da thread | condução #Auto da thread |
