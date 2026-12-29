# Catálogo do time (RM-121 F4)

Operação `catalog.read` do contrato `orkmind.team-identity/v1`: o `ork` pede à instância do Time o catálogo que o
builder usa para marcar uma memória. Faz parte da F4 da
[RM-121](../../roadmap/RM-121-memoria-do-orkmind-compartilhada-por-time.md) e completa a tabela de operações de
[Identidade do time](identidade-do-time-rm121.md), que continua valendo inteira.

**Estado:** contrato definido no GOAL da thread ork-rm121f4. O `ork` pede e confere o catálogo em `core/src/team-catalog.ts`,
e o corpus está em `core/test/fixtures/team-catalog-v1.json`. O OrkMind ainda não tem esta operação.

## Por que ela existe

Toda memória do time cita itens do catálogo, no `context` e em cada tag de camada, e a F1 recusa o que não está nele. O
builder precisa ver esses itens para escolher, e o `ork` precisa deles para validar o registro antes da prévia.

O OrkMind 0.6.0 só mostra o catálogo inteiro pela ferramenta MCP `orkmind_team_memory_list`, junto com as memórias do
time. Nenhum comando o devolve sozinho.

## A operação

| Operação | `payload` | O que a instância faz | `result` |
| --- | --- | --- | --- |
| `catalog.read` | `null` | Confere a identidade e o vínculo, sem gravar nada, e devolve o perfil da pessoa e o catálogo do tenant | `lido` |

- O pedido tem os mesmos campos, a mesma assinatura e o mesmo hash dos outros, e vai pelo mesmo comando,
  `orkmind team-memory request`, com o mesmo prazo de 15 segundos.
- Qualquer perfil com vínculo ativo no time recebe o catálogo, inclusive Leitor, como na leitura da F2.
- A instância não guarda o pedido. Repetir o `request_id` não é conflito.

## A resposta

Código de saída 0 e uma linha de JSON no formato `orkmind.team-memory-operation/v1`, com `state` igual a `ok`:

| Campo | O que vale |
| --- | --- |
| `result` | Sempre `lido` |
| `request_id`, `request_hash` | Os do pedido |
| `profile` | O perfil da pessoa no time, como em `identity.check` |
| `catalog` | A lista de itens `orkmind.team-memory-catalog-item/v1` da F1 |

- `catalog` traz todos os itens do tenant na instância, sem repetir o par `kind` e `id`. A ordem não importa.
- Catálogo sem nenhum item é uma lista vazia, e não uma recusa.
- A linha, com a quebra do fim, tem no máximo 1.048.576 bytes na forma em que é escrita na saída. Cabem cerca de 5.000
  itens com nomes comuns. Nunca vem um catálogo cortado: acima do limite, a instância recusa.
- A resposta não traz memória, título de memória, pessoa nem a conexão.

## As recusas

Valem as regras 1 a 14 das [recusas do pedido](identidade-do-time-rm121.md#recusas-do-pedido), na mesma ordem. Na regra
6, `payload` tem de ser `null`. Depois delas, há uma recusa só desta operação:

| Ordem | Motivo | Quando |
| --- | --- | --- |
| 15 | `memory.catalog.too-large` | A linha da resposta passaria de 1.048.576 bytes |

As regras 15 a 18 da outra página são de `memory.submit` e não se aplicam aqui.

## O que o `ork` faz

- `catalog.read` nunca entra na fila local. O `ork` pede quando o builder manda ou quando falta catálogo para marcar, e
  uma falha não é repetida sozinha.
- Cada item recebido passa pela F1. Resposta com item fora do contrato, repetido ou de outro tenant é descartada.
- O último catálogo aceito fica guardado na pasta do usuário, para marcar com a instância fora do ar. Falha ou recusa
  não apaga o que já estava guardado.
- A instância valida o registro de novo, com o catálogo dela, quando recebe o envio. Um catálogo guardado que ficou
  velho dá `memory.record.*` nessa hora.
- `memory.query.invalid`, do `orkmind` 0.6.0, e `memory.identity.operation-unsupported`, do que tem a F3 e não tem esta
  operação, pedem a atualização do `orkmind` da máquina.

## Exemplos que podem ser conferidos

Usam o mesmo par de teste e a mesma máquina dos exemplos de
[Identidade do time](identidade-do-time-rm121.md#exemplos-que-podem-ser-conferidos). O par é conhecido de todos e não
pode ser usado em nenhuma máquina. Empresa, time e conta são fictícios.

Pedido `catalog.read`:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "33333333-3333-4333-8333-333333333333",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000001",
  "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
  "operation": "catalog.read",
  "created_at": "2026-12-28T12:15:00Z",
  "payload": null,
  "signature": "n6f/L6EJ9d39I6LpYTQj7OXduMGcZhnB1jlgJSUG0at0Rc5Xv7HYGpIeiz5WE0CnP0jEZT3G462jPRlnY+vVDQ=="
}
```

O texto assinado desse pedido, em duas linhas e sem quebra no fim:

```text
orkmind.team-identity/v1
{"created_at":"2026-12-28T12:15:00Z","machine_id":"ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9","operation":"catalog.read","payload":null,"person_id":"github:github.com/9000000000000001","request_id":"33333333-3333-4333-8333-333333333333","schema":"orkmind.team-identity-request/v1","team_id":"time-exemplo","tenant_id":"empresa-exemplo"}
```

Resposta aceita, escrita aqui em várias linhas para leitura:

```json
{
  "schema": "orkmind.team-memory-operation/v1",
  "state": "ok",
  "result": "lido",
  "request_id": "33333333-3333-4333-8333-333333333333",
  "request_hash": "f72655e3f37351fdb2bd69c738ac73b770198380a698ec1d5aa9628ab056fb2e",
  "profile": "builder",
  "catalog": [
    {
      "schema": "orkmind.team-memory-catalog-item/v1",
      "tenant_id": "empresa-exemplo",
      "id": "componente-exemplo",
      "kind": "component",
      "title": "Componente de exemplo"
    },
    {
      "schema": "orkmind.team-memory-catalog-item/v1",
      "tenant_id": "empresa-exemplo",
      "id": "plataforma-exemplo",
      "kind": "platform",
      "title": "Plataforma de exemplo"
    },
    {
      "schema": "orkmind.team-memory-catalog-item/v1",
      "tenant_id": "empresa-exemplo",
      "id": "time-exemplo",
      "kind": "team",
      "title": "Time de exemplo"
    }
  ]
}
```

Trocar `team_id`, `created_at`, `request_id` ou `operation` do pedido sem assinar de novo tem de dar
`memory.identity.signature-invalid`. Para `operation`, a troca é por `identity.check`, que tem a mesma forma.

## Por que continua em `v1`

A F3 diz que operação e `result` novos continuam em `v1` e que campo novo pede `v2`. A regra do campo é a dos três
documentos do contrato, e nenhum deles ganha campo aqui. O texto assinado também não muda.

A resposta não é um desses documentos: ela usa o formato da F2, em que `profile` já aparece só na de `identity.check`.
Do mesmo jeito, `catalog` aparece só na de `catalog.read`, e quem não envia essa operação nunca recebe o campo.

## Adoção pelo OrkMind

A thread do OrkMind pode seguir em paralelo com a do `ork`. Ela depende só do comando `request` e da tabela de operações
da F3 do OrkMind, e entrega:

- `catalog.read` na tabela de operações e no schema `src/orkmind/contracts/team-identity.v1.json`, com `payload` nulo;
- a resposta com `profile` e `catalog`, e a recusa `memory.catalog.too-large`;
- testes com o exemplo desta página e, com banco, com um Leitor que recebe o catálogo, uma pessoa sem vínculo que recebe
  `memory.access.forbidden` e a prova de que nada é gravado.

O banco não muda: na 0.6.0, a regra por linha de `team_memory_catalog` já deixa ler quem tem vínculo ativo.

O corpus desta operação é criado no `ork`, em `core/test/fixtures/team-catalog-v1.json`, e o OrkMind o copia. Até ele
existir, vale o exemplo desta página. O corpus da F3 não muda.

A F4 não pede mais nada ao OrkMind. Marcação, candidatas, prévia e confirmação são do `ork`, e o envio usa o
`memory.submit` da F3 como está.

Uma falta fica fora deste contrato: a 0.6.0 não tem comando para o operador gravar o catálogo, só o `TeamMemoryStore` em
Python. Enquanto o catálogo não tiver o item do próprio time, nenhuma memória pode ser marcada.
