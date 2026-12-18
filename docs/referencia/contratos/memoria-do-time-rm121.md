# Memória do time (RM-121 F1)

Contrato `orkmind.team-memory/v1`, com o schema em `core/schemas/team-memory.schema.json`, o validador em
`core/src/team-memory-contract.ts` e o corpus comum de casos em `core/test/fixtures/team-memory-v1.json`. É a F1
da [RM-121](../../roadmap/RM-121-memoria-do-orkmind-compartilhada-por-time.md): o registro de memória que um builder
compartilha com o time e o catálogo que dá contexto a esse registro.

O OrkMind é dono da memória e da ontologia. O `ork` consome o contrato e valida o registro antes de enviar, como no
Company Brain da [RM-025](../../roadmap/RM-025-company-brain-fundacao.md). Nesta fatia não há comando, ferramenta MCP
nem envio: o envio e a fila de revisão chegam nas fatias seguintes.

## O registro

Todo campo é obrigatório e nenhum outro é aceito (`additionalProperties: false` em cada definição).

| Campo | O que vale |
| --- | --- |
| `schema` | Sempre `orkmind.team-memory-record/v1` |
| `tenant_id`, `id`, `team_id` | Identificador de 1 a 160 caracteres: letra ou dígito no início, depois letras, dígitos e `.`, `_`, `:`, `/` ou `-` |
| `title` | Texto de 1 a 160 caracteres, que não pode ser só espaço |
| `content` | Texto de 1 a 20.000 caracteres, que não pode ser só espaço |
| `importance` | Uma das quatro importâncias da tabela abaixo |
| `context` | Referência a um item do catálogo: `kind` e `id` |
| `layer_tags` | De 1 a 30 tags de camada; cada uma tem `layer` e o próprio `context`, também item do catálogo |
| `author` | `person_id`, `machine_id` e `profile`; a conferência da conta e da máquina é da F3 |

## Valores

Os valores de máquina ficam em inglês, como no contrato do Brain; a página do item mostra os nomes em português.

| Campo | Valor | Nome |
| --- | --- | --- |
| `importance` | `low`, `medium`, `important`, `mandatory` | baixo, médio, importante, obrigatório |
| `layer` | `architecture`, `engineering`, `factory` | Arquitetura, Engenharia, Fábrica |
| `kind` | `system`, `platform`, `component`, `environment`, `team` | Sistema/Produto, Plataforma, Componente, Ambiente, Time |
| `profile` | `reader`, `builder`, `maintainer`, `architect`, `leadership` | Leitor, Builder, Mantenedor, Arquiteto, Liderança |

Não existe `critical`: pela decisão 2 do dono, o que seria crítico entra como `mandatory`. O validador recusa
`critical`, "crítico" e qualquer outro valor.

## O catálogo

O catálogo é a lista de itens que o registro pode citar. Cada item tem `schema` igual a
`orkmind.team-memory-catalog-item/v1`, `tenant_id`, `id`, `kind` e `title`.

- O catálogo é de um só tenant e não repete o par `kind` e `id`; fora disso, `memory.catalog.conflict`.
- Item fora do contrato, com tipo desconhecido ou chave a mais, sai `memory.catalog.invalid`.
- O Sistema/Produto é o `prod` do Brain, com o mesmo id e o mesmo tenant
  ([RM-018](../../roadmap/RM-018-ontologia-de-portfolio.md)); `catalogoDoBrain` faz essa conversão. Projeto e
  iniciativa do Brain não entram.
- Plataforma, Componente, Ambiente e Time são tipos novos, que o catálogo do OrkMind passa a ter.

## As recusas

`validarRegistroDeMemoria(registro, catalogo)` devolve uma cópia do registro aceito ou lança um erro cuja mensagem
é o motivo. O catálogo é conferido primeiro. Depois, os campos do critério de saída da F1 são conferidos antes do
schema, para que a recusa diga qual campo falta, e não só que o registro é inválido. A primeira regra que falha
decide o motivo, nesta ordem:

| Ordem | Motivo | Quando |
| --- | --- | --- |
| 1 | `memory.catalog.invalid` | O catálogo não é lista ou tem item fora do contrato |
| 2 | `memory.catalog.conflict` | O catálogo mistura tenants ou repete item |
| 3 | `memory.record.invalid` | O registro não é objeto |
| 4 | `memory.record.importance-missing` | Sem `importance`, ou com ela nula ou vazia |
| 5 | `memory.record.importance-invalid` | Importância fora das quatro, inclusive `critical` e "crítico" |
| 6 | `memory.record.context-missing` | Sem `context`, ou com ele nulo ou vazio |
| 7 | `memory.record.layer-tag-missing` | Sem `layer_tags`, com valor que não é lista ou com a lista vazia |
| 8 | `memory.record.layer-tag-context-missing` | Uma tag que não é objeto ou não tem o próprio `context`, ou o tem nulo ou vazio |
| 9 | `memory.record.author-profile-invalid` | Perfil fora dos cinco |
| 10 | `memory.record.invalid` | Qualquer outra quebra do schema: chave a mais, camada desconhecida, tipo errado, título ou conteúdo só com espaço |
| 11 | `memory.record.author-cannot-write` | Autor com perfil Leitor |
| 12 | `memory.record.tenant-mismatch` | O tenant do registro não é o do catálogo |
| 13 | `memory.record.context-not-in-catalog` | O `context` não aponta para item do catálogo |
| 14 | `memory.record.layer-tag-context-not-in-catalog` | O `context` de uma tag não aponta para item do catálogo |
| 15 | `memory.record.layer-tag-duplicate` | Duas tags com a mesma camada e o mesmo contexto |
| 16 | `memory.record.team-not-in-catalog` | O `team_id` não é item `team` do catálogo |

## Perfis

Proposta do PLAN da F1, revisável pelo dono; a decisão 1 do dono vale como está.

| Perfil | O que pode fazer |
| --- | --- |
| Leitor | Lê e consulta; não grava nem submete, e o registro dele é recusado |
| Builder | Lê e submete à fila de revisão |
| Mantenedor | O que o Builder faz, mais manter os itens do catálogo do time e retirar memória desatualizada; não aprova |
| Arquiteto | Aprova e grava direto |
| Liderança | Aprova e grava direto, e muda o perfil de uma pessoa do time |

## Adoção pelo OrkMind

O schema em `core/schemas/` é a proposta do lado consumidor. A thread no repositório do OrkMind gera o schema pelos modelos
Pydantic em `src/orkmind/contracts/team-memory.v1.json`, adota o corpus em `tests/fixtures/team-memory-v1.json` e faz
as mesmas recusas no servidor. Quando a cópia do OrkMind existe em `.orkastery/tmp/orkmind`, o teste
`core/test/rm121-f1-team-memory-contract.test.ts` exige schema e corpus iguais byte a byte; se o Pydantic gerar
outro schema, o do OrkMind vence e esta cópia é trocada.
