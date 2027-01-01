# Leitura do time (RM-121 F6a)

Operação `memory.list` do contrato `orkmind.team-identity/v1`: o `ork` pede à instância do Time as memórias aprovadas de um
time. A F6a da [RM-121](../../roadmap/RM-121-memoria-do-orkmind-compartilhada-por-time.md) a usa para levar as obrigatórias ao
GOAL. A operação completa a tabela de [Identidade do time](identidade-do-time-rm121.md), que continua valendo. O registro é o de
[Memória do time](memoria-do-time-rm121.md), e a aprovação é a de [Revisão do time](revisao-do-time-rm121.md).

**Estado:** o lado do `ork` está implementado, com a leitura em `core/src/team-list.ts`, a forma da resposta e a conferência de
cada memória em `core/src/team-list-contract.ts`, o bloco do prompt em `core/src/team-prompt.ts` e o corpus comum em
`core/test/fixtures/team-list-v1.json`. O lado do OrkMind é da thread okm-rm121f6aleit, a partir desta página, e sai na versão
0.8.0 dele.

## Por que ela existe

O GOAL de um item do roadmap precisa receber as memórias obrigatórias do time, com o conteúdo. Nenhuma operação da F3 à F5 as
devolve: `review.list` não traz conteúdo, e `review.read` lê um pedido por vez, para quem decide ou para o próprio autor.

A ferramenta MCP `orkmind_team_memory_list`, da F2, devolve os registros a quem tem login no banco. Ela não confere a máquina e
não mostra a aprovação, então o `ork` não a usa nas fases. O `ork` lê o time só por `orkmind team-memory request`, com pessoa e
máquina identificadas.

## A operação

| Operação | Campos de `payload` | Quem pode | `result` |
| --- | --- | --- | --- |
| `memory.list` | `importance`: de 1 a 4 importâncias da F1, sem repetir | Qualquer membro | `listado` |

- O pedido tem os mesmos campos, a mesma assinatura e o mesmo hash dos outros, e vai pelo mesmo comando, com o mesmo prazo de
  15 segundos.
- Qualquer perfil com vínculo ativo no time recebe a lista, inclusive Leitor, como na leitura da F2.
- A instância não guarda o pedido nem grava nada. Repetir o `request_id` não é conflito.

### O que entra na lista

Entra a memória que cumpre as três condições:

- está entre as memórias do time do pedido, com uma das importâncias pedidas;
- veio de um pedido em `approved`, um dos estados da F5;
- é igual ao registro desse pedido.

Por isso:

- pedido em `pending` ou `refused` não aparece na lista nem conta no total;
- a obrigatória só aparece depois do merge do PR e da aprovação com a evidência dele;
- memória que o operador gravou direto no banco, sem pedido, não aparece;
- memória que o operador apagou do banco deixa de aparecer, mesmo com o pedido aprovado.

### Ordem e limites

- **Ordem:** da aprovação mais nova para a mais antiga, por `decided_at`. No mesmo segundo, pelo `request_hash` do pedido da
  memória, em ordem crescente.
- **Quantidade:** até 50 memórias.
- **Tamanho:** a linha, com a quebra do fim, tem no máximo 1.048.576 bytes na forma em que é escrita na saída.
- **Sem corte:** cada memória vem inteira ou não vem. Quando não cabem todas, vêm as primeiras da ordem, e `total` diz quantas
  existem. A primeira sempre cabe: um pedido tem até 262.144 bytes na entrada e ocupa até três vezes isso na resposta.

## A resposta

Código de saída 0 e uma linha de JSON no formato `orkmind.team-memory-operation/v1`, com `state` igual a `ok`:

| Campo | O que vale |
| --- | --- |
| `result` | Sempre `listado` |
| `request_id`, `request_hash` | Os do pedido enviado |
| `total` | Quantas memórias cumprem as três condições |
| `items` | As que couberam, na ordem da seção anterior |

Cada item tem os mesmos campos da resposta de `review.read`:

| Campo | O que vale |
| --- | --- |
| `received_at` | Quando a instância recebeu o pedido da memória |
| `status` | Sempre `approved` |
| `decision` | A decisão, com os campos da F5. Na obrigatória, `evidence` nunca é `null` |
| `request` | O pedido da memória, inteiro, com a assinatura. O registro é o `payload` dele |
| `public_key` | A chave pública cadastrada da máquina que o assinou |

- Time sem memória aprovada nessas importâncias devolve `total` 0 e lista vazia, e não uma recusa.
- `total` e `items` saem da mesma leitura do banco, e nenhuma memória aparece duas vezes.
- O item traz o pedido inteiro, e não só o registro, para que quem lê confira que o texto é o que foi aprovado. A evidência do
  merge cita o hash do documento do PR, o documento cita o hash do pedido, e o hash do pedido cobre o conteúdo.

## As recusas

Valem as regras 1 a 14 das [recusas do pedido](identidade-do-time-rm121.md#recusas-do-pedido), na mesma ordem. Na regra 6,
`payload` tem de ser um objeto só com `importance`, que é uma lista com ao menos um valor, sem repetição e só com os quatro da
F1.

- Esta operação não tem recusa própria. As regras de 15 em diante das outras páginas são de outras operações.
- Pessoa ou máquina não identificada é recusada pelas regras 2 a 4 e 9 a 13, antes de a instância ler qualquer memória.
- Numa instância declarada por uma versão sem esta operação, a resposta é `memory.instance.undeclared`, na regra 7, até o
  operador rodar `declare` de novo. As outras operações continuam funcionando.
- O `orkmind` que não conhece a operação responde `memory.identity.operation-unsupported`. O da 0.6.0 responde
  `memory.query.invalid`.

## O que muda no PostgreSQL

A F5 deixa só o autor, Arquiteto e Liderança lerem um pedido. Para esta operação, a regra por linha da instância passa a deixar
quem tem vínculo ativo no time ler também:

- o pedido cujo registro está, igual, entre as memórias desse time;
- a decisão desse pedido;
- a chave da máquina que o assinou.

Os outros pedidos continuam só com o autor, Arquiteto, Liderança e quem opera a instância. Nenhuma regra de gravação muda. Quem
tem vínculo ativo já lia o registro dessas memórias pela F2.

## O que o `ork` faz

- **Quando pede:** uma vez por despacho do GOAL de uma thread de item do roadmap, em todo modo, exceto #Fast. A thread é de um
  item pelo campo `roadmap`, pela reserva do item ou pelo próprio nome, como `rm121f6a`. Pede só `mandatory`, e nenhuma outra
  fase pede. `ork memory status --sondar` também pede, para mostrar se a leitura funciona, sem imprimir o conteúdo.
- **A quem pede:** a cada time configurado com `ork memory time` cuja inscrição na rede da empresa inclui o projeto. São até 15
  segundos por time e 30 no total.
- **Sem fila:** a leitura não entra na fila local, e uma falha não é repetida no mesmo despacho.
- **Forma:** resposta com campo a mais, a menos ou inválido, com mais de 50 memórias, com memória repetida ou com `total` menor
  que a lista é descartada inteira, com `memory.transport.invalid`.
- **Conferência:** com a resposta na forma, o `ork` confere cada memória: a assinatura e o `machine_id` com `public_key`, o
  tenant, o time, a importância e o `status`. Na obrigatória, refaz o hash do pedido e o documento do PR e compara com o
  `sha256` da evidência. A que não confere fica fora, com o aviso `memory.list.item-mismatch`, e as outras seguem. Essa
  conferência não lê a forja de novo: quem aprovou e o merge são o que a instância informa.
- **Segredo:** memória em que o `ork` reconhece um segredo fica fora, com o aviso `memory.list.item-secret`.
- **No prompt:** entram as obrigatórias do time, sem filtro por contexto ou camada. Cada uma entra inteira, como regra
  obrigatória, com a origem `time`, o contexto, as camadas e o [link da documentação](#o-link-da-documentação). São até 50
  memórias e 40.000 caracteres, somando os times na mesma ordem da lista. As que não cabem são citadas numa linha, sem o
  conteúdo.
- **Sem o Time:** com recusa ou falha, a fase segue com a memória local. O motivo aparece no prompt, na saída do despacho, no
  `ork doctor` e em `ork memory status --json`.
- **Sem cópia:** o `ork` não guarda a lista para usar depois. O texto fica no prompt da fase, gravado num arquivo que só a conta
  do builder lê, e é retirado do prompt que a telemetria da
  [RM-090](../../roadmap/RM-090-telemetria-opentelemetry-para-sdlc-analytics.md) exporta.

### O link da documentação

O registro da F1 não tem campo para o link, então ele vai em `content`:

- Uma linha que começa por `Documentação:` traz o endereço. `Documentacao:` e `Documentation:` também valem.
- Sem uma linha assim, valem os endereços `https://` e `http://` do texto.
- Memória sem endereço entra do mesmo jeito, com o aviso de que não cita documentação.

O OrkMind não procura nem confere o link.

## Exemplos que podem ser conferidos

O autor da memória e quem a aprovou usam os pares e as máquinas dos exemplos de
[Revisão do time](revisao-do-time-rm121.md#exemplos-que-podem-ser-conferidos). Quem lê tem o perfil Leitor e usa o par "TEST
SHA(abc)" da seção 7.1 da RFC 8032, cuja semente é `833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42` e cujo
`public_key` é `MCowBQYDK2VwAyEA7Bcrk61eVjv0kyxw4SRQNMNUZ+8u/U1k6/gZaDRn4r8=`. Os pares são conhecidos de todos e não podem ser
usados em nenhuma máquina. Empresa, time, contas, PR, commit e endereço são fictícios.

Pedido `memory.list`:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "77777777-7777-4777-8777-777777777777",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000005",
  "machine_id": "ed25519:e77db4a9572e9f6552c22bc751d5499ad218a73bdf7e15dc6ea0fc69246a44de",
  "operation": "memory.list",
  "created_at": "2026-12-31T12:00:00Z",
  "payload": {
    "importance": [
      "mandatory"
    ]
  },
  "signature": "0fwDPcuu8DKZXQx9yvDYO17ssFGPiI4kDSlK2WB/bYWKLOEgGNg3FBAqCUvV49A96r6yhBkAQcRTc+rQNr7aCw=="
}
```

O texto assinado desse pedido, em duas linhas e sem quebra no fim:

```text
orkmind.team-identity/v1
{"created_at":"2026-12-31T12:00:00Z","machine_id":"ed25519:e77db4a9572e9f6552c22bc751d5499ad218a73bdf7e15dc6ea0fc69246a44de","operation":"memory.list","payload":{"importance":["mandatory"]},"person_id":"github:github.com/9000000000000005","request_id":"77777777-7777-4777-8777-777777777777","schema":"orkmind.team-identity-request/v1","team_id":"time-exemplo","tenant_id":"empresa-exemplo"}
```

Resposta aceita, escrita aqui em várias linhas para leitura:

```json
{
  "schema": "orkmind.team-memory-operation/v1",
  "state": "ok",
  "result": "listado",
  "request_id": "77777777-7777-4777-8777-777777777777",
  "request_hash": "b61bd2e29e784a1e6ddadd3d4d00102ccbcb1a1e00da7ac5a0351b9fb359dacf",
  "total": 1,
  "items": [
    {
      "received_at": "2026-12-30T09:00:05Z",
      "status": "approved",
      "decision": {
        "person_id": "github:github.com/9000000000000002",
        "decided_at": "2026-12-30T14:00:20Z",
        "reason": null,
        "evidence": {
          "forge": "github",
          "host": "github.com",
          "id": 43,
          "endpoint": "repos/empresa-exemplo/rede/pulls/43",
          "commit": "2a1f0e3d4c5b6a798897a6b5c4d3e2f101234567",
          "merged_by": "github:github.com/9000000000000002",
          "sha256": "5b0679f7d1593816da4785fe8090c40523cdfbb02a23cdef3d752f0428dd42a2"
        }
      },
      "request": {
        "schema": "orkmind.team-identity-request/v1",
        "request_id": "66666666-6666-4666-8666-666666666666",
        "tenant_id": "empresa-exemplo",
        "team_id": "time-exemplo",
        "person_id": "github:github.com/9000000000000001",
        "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
        "operation": "memory.submit",
        "created_at": "2026-12-30T09:00:00Z",
        "payload": {
          "schema": "orkmind.team-memory-record/v1",
          "tenant_id": "empresa-exemplo",
          "id": "memoria-exemplo-3",
          "title": "Prazo em toda chamada externa",
          "content": "Toda chamada a outro serviço tem prazo e trata a falta de resposta.\nSem prazo, a falha de um serviço para os que dependem dele.\nDocumentação: https://docs.example.com/engenharia/chamadas-externas",
          "importance": "mandatory",
          "context": {
            "kind": "component",
            "id": "componente-exemplo"
          },
          "layer_tags": [
            {
              "layer": "engineering",
              "context": {
                "kind": "platform",
                "id": "plataforma-exemplo"
              }
            }
          ],
          "team_id": "time-exemplo",
          "author": {
            "person_id": "github:github.com/9000000000000001",
            "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
            "profile": "builder"
          }
        },
        "signature": "8k+3mx/dkffVZJsUohdp/HBcrO3nohk/xCtDBLeJaYuRDdz+h0hlug6TurE74/QujFMnrjvK2LeeABJgXNahCw=="
      },
      "public_key": "MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="
    }
  ]
}
```

| O que | SHA-256 do JSON canônico |
| --- | --- |
| Pedido `memory.list` | `b61bd2e29e784a1e6ddadd3d4d00102ccbcb1a1e00da7ac5a0351b9fb359dacf` |
| Pedido `memory.submit` da memória | `7ab5f63aed872feec39a608166d6b064ed67131b620e0d4c84a5b8fd25664c8e` |
| Documento do PR da memória | `5b0679f7d1593816da4785fe8090c40523cdfbb02a23cdef3d752f0428dd42a2` |

Como na F3, o hash de um pedido não inclui `signature`. No pedido `memory.list`, trocar `importance` por outra lista válida, sem
assinar de novo, tem de dar `memory.identity.signature-invalid`. Na resposta, trocar qualquer texto do registro tem de fazer o
`ork` deixar a memória fora.

## O corpus comum

O corpus desta operação é `core/test/fixtures/team-list-v1.json`. Ele é criado no `ork`, e o OrkMind o copia byte a byte. Tem a
forma do corpus da F5: `schema`, `examples` com os exemplos desta página, `keys`, `now`, `instance` e `cases`. Cada caso tem
`name`, `request`, `response` e `changes`, que é sempre `null`, porque a operação não grava nada. Os casos cobrem ao menos:

| Caso | O que a resposta mostra |
| --- | --- |
| As obrigatórias, pedidas por cada um dos cinco perfis | A mesma lista para todos |
| Time com pedido aguardando e pedido recusado | Só as aprovadas, e `total` não conta os outros |
| As quatro importâncias, com gravação direta | A ordem por aprovação e a decisão do próprio autor |
| Duas aprovações no mesmo segundo | O desempate pelo hash |
| Memória sem pedido, e pedido aprovado cuja memória foi apagada | Nenhuma das duas |
| Memória de outro time do mesmo tenant | Só as do time do pedido |
| Nenhuma memória na importância pedida | `total` 0 e lista vazia |
| `importance` ausente, vazia, repetida ou desconhecida, e campo a mais | `memory.identity.request-invalid` |
| Cada recusa das regras 2 a 14, menos a 7 e a 10 | O motivo da regra |

As regras 7 e 10 dependem da conexão. Elas, a lista com mais de 50 memórias e o limite de bytes ficam fora do corpus, e cada lado
os testa com dados próprios. Até o corpus existir, valem os exemplos desta página. Os corpora da F1, da F3, da F4 e da F5 não
mudam.

## Por que continua em `v1`

A F3 diz que operação e `result` novos continuam em `v1` e que campo novo pede `v2`. A regra do campo é a dos três documentos do
contrato, e nenhum deles ganha campo aqui. O texto assinado também não muda. Os campos da resposta só chegam a quem envia esta
operação, como na F4 e na F5.

## Adoção pelo OrkMind

A thread do OrkMind depende das operações da F5 dele e entrega:

- `memory.list` na tabela de operações e no schema `src/orkmind/contracts/team-identity.v1.json`, com a resposta e as recusas
  desta página;
- as três leituras novas na regra por linha, e o `declare` que as leva a uma instância já declarada;
- testes com os exemplos e o corpus e, com banco: um Leitor que recebe a lista, pedido aguardando ou recusado que não aparece
  nem por conexão direta, pessoa sem vínculo que recebe `memory.access.forbidden` e a prova de que nada é gravado;
- a documentação, com o aviso de que uma instância já declarada só responde à operação depois de outro `declare`.

A operação não precisa de tabela nova. O prompt, o link da documentação e os avisos são do `ork`.

Ficam fora deste contrato buscar por texto, pedir a página seguinte da lista e retirar uma memória que vale. A F6b, que leva as
outras importâncias às fases, decide se usa esta operação.
