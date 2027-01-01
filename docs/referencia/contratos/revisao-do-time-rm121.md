# Revisão do time (RM-121 F5)

Operações do contrato `orkmind.team-identity/v1` com que Arquiteto e Liderança leem, aprovam e recusam as memórias enviadas
ao time, gravam direto e trocam o perfil de uma pessoa. Fazem parte da F5 da
[RM-121](../../roadmap/RM-121-memoria-do-orkmind-compartilhada-por-time.md) e completam a tabela de operações de
[Identidade do time](identidade-do-time-rm121.md), que continua valendo. O registro é o da F1, descrito em
[Memória do time](memoria-do-time-rm121.md).

**Estado:** o lado do `ork` está implementado, com a revisão e a troca de perfil em `core/src/team-review.ts`, a forma das
respostas em `core/src/team-review-contract.ts`, o PR da obrigatória em `core/src/team-mandatory-pr.ts` e o corpus comum em
`core/test/fixtures/team-review-v1.json`. O lado do OrkMind é da thread okm-rm121f5noork, a partir desta página; a
0.6.0 ainda não o tem.

## Quando uma memória vale

Uma memória vale quando está entre as memórias do time: quem tem vínculo ativo a lê pelas ferramentas da F2, e ela entra
na próxima publicação do índice.

Pedido de memória é um `memory.submit` ou um `memory.write`. Cada um está num destes estados:

| `status` | Nome | O que significa |
| --- | --- | --- |
| `pending` | aguardando | Recebida, sem decisão. Não é memória do time |
| `approved` | valendo | Aprovada. É memória do time |
| `refused` | recusada | Não é memória do time |

Quando a memória passa a valer depende da importância e do perfil de quem envia:

| Importância | De Builder ou Mantenedor | De Arquiteto ou Liderança |
| --- | --- | --- |
| `low`, `medium` e `important` | Vale depois da aprovação de Arquiteto ou Liderança | Vale na hora, com `memory.write` |
| `mandatory` | Vale depois do merge do PR no repositório da rede | Igual: também depende do merge |

- `approved` e `refused` são finais. Para tentar de novo, o autor envia outra memória.
- Todo `memory.submit` sem decisão está em `pending`, inclusive o que a instância recebeu antes de ter estas operações.
- Quem tem o perfil pode aprovar a própria memória.
- Revogar a máquina ou desativar o autor depois do envio não muda o pedido. Quem revisa decide.

Na F3, só o autor e quem opera a instância leem um pedido recebido. Com estas operações, Arquiteto e Liderança do time
também leem, porque são eles que decidem. Os outros membros só leem um pedido aprovado cuja memória vale, pela
[leitura do time](leitura-do-time-rm121.md), da F6a.

## As operações

| Operação | Campos de `payload` | Quem pode | `result` |
| --- | --- | --- | --- |
| `review.list` | `scope`: `team` ou `own` | `team`: Arquiteto e Liderança. `own`: qualquer membro | `listado` |
| `review.read` | `request_hash` | Arquiteto e Liderança. Os outros, só para o próprio pedido | `lido` |
| `review.approve` | `request_hash` e `evidence` | Arquiteto e Liderança | `aprovado` ou `igual` |
| `review.refuse` | `request_hash` e `reason` | Arquiteto e Liderança | `recusado` ou `igual` |
| `memory.write` | O registro da F1, como em `memory.submit` | Arquiteto e Liderança | `gravado` ou `igual` |
| `profile.change` | `person_id` e `profile` | Liderança | `atualizado` ou `igual` |

- **`review.list`:** com `team`, os pedidos de memória do time em `pending`. Com `own`, os da própria pessoa no time, em
  qualquer estado.
- **`review.read`:** um pedido de memória inteiro, em qualquer estado.
- **`review.approve`:** grava a decisão e põe o registro do pedido, sem mudança, entre as memórias do time. `evidence` é a
  [evidência do merge](#a-evidência-do-merge) na memória obrigatória e `null` nas outras.
- **`review.refuse`:** grava a decisão. `reason` é um texto de 1 a 500 caracteres, que não pode ser só espaço, e o autor
  o lê.
- **`memory.write`:** grava o pedido já aprovado pelo próprio autor e põe o registro entre as memórias do time.
- **`profile.change`:** troca o perfil do vínculo ativo de uma pessoa no time do pedido. Não cria nem encerra vínculo, que
  continuam com o operador. A última troca vale. A Liderança pode trocar o próprio perfil. Se o time ficar sem Liderança,
  o operador dá esse perfil a alguém com `add-member`.

Todas usam os campos, a assinatura, o hash e o comando `orkmind team-memory request` da F3, com o mesmo prazo de 15
segundos. As duas de leitura não gravam nada, e repetir o `request_id` nelas não é conflito.

As quatro que gravam guardam o pedido assinado inteiro, como `memory.submit`, para que se possa conferir depois quem
decidiu. A decisão e a memória entram na mesma transação. De duas decisões ao mesmo tempo, vale a primeira.

## As respostas

Código de saída 0 e uma linha de JSON no formato `orkmind.team-memory-operation/v1`, com `state` igual a `ok`, `result` e o
`request_id` e o `request_hash` do pedido enviado. As operações que gravam não devolvem mais nada.

`review.list` devolve também:

| Campo | O que vale |
| --- | --- |
| `total` | Quantos pedidos de memória existem nesse `scope` |
| `items` | Até 50 deles: em `team`, do mais antigo para o mais novo; em `own`, do mais novo para o mais antigo |

Cada item tem:

| Campo | O que vale |
| --- | --- |
| `request_hash` | O hash que `review.read`, `review.approve` e `review.refuse` citam |
| `received_at` | Quando a instância recebeu o pedido |
| `status` | Um dos três estados |
| `person_id` | O autor |
| `title`, `importance`, `context`, `layer_tags` | Os do registro |
| `decision` | `null` em `pending`; a decisão nos outros estados |

`review.read` devolve `received_at`, `status` e `decision`, como no item, e mais:

| Campo | O que vale |
| --- | --- |
| `request` | O pedido guardado, inteiro, com a assinatura |
| `public_key` | A chave pública cadastrada da máquina que o assinou |

A decisão tem:

| Campo | O que vale |
| --- | --- |
| `person_id` | Quem decidiu |
| `decided_at` | Quando a instância gravou a decisão |
| `reason` | O motivo da recusa; `null` na aprovação |
| `evidence` | A evidência do merge; `null` quando não há |

- As datas são do relógio da instância, no formato da F3.
- Em `memory.write`, quem decidiu é o autor, e `decided_at` é igual a `received_at`.
- Cada linha tem no máximo 1.048.576 bytes na forma em que é escrita na saída. O pior caso das duas operações de leitura cabe
  nesse limite, então nenhuma resposta vem cortada nem é recusada por tamanho.

## A memória obrigatória

O autor envia a memória obrigatória com `memory.submit`, como as outras. Depois que a instância a recebe, o `ork` dele abre
um PR no repositório da rede. O merge é feito por uma pessoa, na forja, com qualquer método de merge. O `ork` não faz merge.

- PR fechado sem merge não muda nada na instância: a memória continua em `pending` até alguém a recusar.
- Recusar a memória não fecha o PR. O `ork` diz qual é, e uma pessoa o fecha. Um merge feito depois da recusa não a desfaz.

### O documento do PR

| Campo | O que vale |
| --- | --- |
| `schema` | Sempre `orkmind.team-memory-mandatory/v1` |
| `tenant_id`, `team_id`, `title`, `importance`, `context`, `layer_tags` | Os do registro |
| `request_hash` | O hash do pedido `memory.submit` |

Além do tenant e do hash, ele mostra o que o índice da Organização mostra de uma memória que vale. Só que o PR mostra isso antes
da aprovação, e o repositório continua mostrando se a memória for recusada. A forja mostra também a conta que abriu o PR, que é a
do autor.

O documento não leva conteúdo, autor, `id` do registro nem `request_id`, porque todos os maestros da empresa leem o
repositório da rede, e o conteúdo é só do time. Sem o `request_id`, que é aleatório, o hash não serve para testar palpites
sobre o conteúdo.

### O PR no repositório da rede

| Parte | Valor |
| --- | --- |
| Repositório | O da rede da [RM-089](../../roadmap/RM-089-orkastery-network-coletiva-da-empresa.md) em que o autor está inscrito, sempre privado |
| Branch de destino | `ork/memoria-do-time`, criada pelo primeiro `ork` que precisar dela |
| Branch do PR | `ork/memoria-obrigatoria-` e os 16 primeiros caracteres do `request_hash` |
| Arquivo | `memorias/<request_hash>.json`, com o documento |
| Conta | A do autor na forja, a mesma de `person_id` |

O destino não é a `main`: um merge commit nela deixaria inconclusivo, para sempre, o preflight que a RM-089 faz com a
história dessa branch.

### A evidência do merge

| Campo | O que vale |
| --- | --- |
| `forge`, `host` | `github` ou `gitlab` e o host do repositório da rede |
| `id` | O número do PR no GitHub, ou o `iid` do MR no GitLab |
| `endpoint` | `repos/<dono>/<nome>/pulls/<id>` ou `projects/<caminho com %2F>/merge_requests/<id>` |
| `commit` | O commit que o merge deixou na branch de destino, com 40 dígitos hexadecimais |
| `merged_by` | A conta que fez o merge, no formato de `person_id` |
| `sha256` | SHA-256 do JSON canônico do documento |

- Quem lê o merge na forja é o `ork` de um Arquiteto ou Liderança. Ele confere o repositório, as duas branches e o documento
  no commit, que tem de ser igual ao montado a partir do pedido que a instância guarda.
- Se quem fez o merge é a pessoa que usa o `ork`, o merge já é a aprovação dela. Se foi outra conta, o `ork` mostra a memória
  e pede a decisão, porque o acesso ao repositório da rede não depende do perfil no time.
- A instância não fala com a forja, como na F3. Ela confere a evidência contra o pedido e a guarda. Um Arquiteto ou Liderança
  que assine uma evidência falsa consegue aprovar sem merge, e a evidência guardada permite conferir isso depois.

## As recusas

Valem as regras 1 a 14 das [recusas do pedido](identidade-do-time-rm121.md#recusas-do-pedido), na mesma ordem. Na regra 6,
o `payload` é conferido inteiro, menos o registro de `memory.write`, que fica para a regra 20. Depois delas:

| Ordem | Motivo | Operações | Quando |
| --- | --- | --- | --- |
| 15 | `memory.identity.request-conflict` | As quatro que gravam | O `request_id` já foi recebido com outro hash, ou é de outra pessoa |
| 16 | `memory.access.profile-forbidden` | Todas, menos `review.read` | O perfil da pessoa não permite a operação |
| 17 | `memory.review.request-unknown` | `review.read`, `review.approve`, `review.refuse` | Nenhum pedido de memória deste time que a pessoa possa ler tem esse hash |
| 18 | `memory.review.already-decided` | `review.approve`, `review.refuse` | O pedido não está mais em `pending` |
| 19 | `memory.review.request-invalid` | `review.approve` | A assinatura ou o hash do pedido guardado não confere |
| 20 | `memory.record.*` | `review.approve`, `memory.write` | O registro é recusado pelas regras da F1, na ordem da F1, com o catálogo atual da instância |
| 21 | `memory.identity.author-mismatch` | `memory.write` | Tenant, time, pessoa ou máquina do registro são diferentes dos do pedido |
| 22 | `memory.identity.profile-mismatch` | `memory.write` | `author.profile` é diferente do perfil do vínculo |
| 23 | `memory.review.record-exists` | `review.approve`, `memory.write` | Já existe na instância uma memória com o `id` do registro |
| 24 | `memory.review.merge-required` | `review.approve`, `memory.write` | A memória é obrigatória e não veio evidência. `memory.write` recusa toda obrigatória |
| 25 | `memory.review.evidence-mismatch` | `review.approve` | Veio evidência numa memória que não é obrigatória; `forge`, `host` ou `merged_by` não são da forja e do host de quem assina; `endpoint` não é dessa forja e desse `id`; ou `sha256` não é o do documento deste pedido |
| 26 | `memory.member.unknown` | `profile.change` | A pessoa não tem vínculo ativo neste time |

- O mesmo `request_id` com o mesmo hash devolve `igual` na ordem 15 e não grava nada. Uma mudança posterior de perfil ou de
  catálogo não recusa o que já foi gravado, e o reenvio de uma troca de perfil antiga não a refaz.
- Pedido recusado não ocupa o `request_id`.
- Na aprovação, uma recusa deixa o pedido em `pending`. Com `memory.record.*`, o operador acerta o catálogo ou alguém recusa
  a memória.
- As regras 15 a 18 da outra página são de `memory.submit` e não se aplicam aqui.
- Numa instância declarada por uma versão sem estas operações, as seis dão `memory.instance.undeclared`, na regra 7, até o
  operador rodar `declare` de novo. `memory.submit` continua sendo recebido.

## O que o PostgreSQL recusa sem o código do OrkMind

Quem tem o login pode gravar direto no banco, como na F3. A regra por linha da instância garante sozinha que:

- os pedidos de outra pessoa, as decisões e a chave da máquina que assinou só são lidos por Arquiteto e Liderança com vínculo
  ativo no time, com uma exceção: quem tem vínculo ativo no time lê o pedido aprovado cuja memória vale, a decisão dele e a
  chave da máquina que o assinou, pela [leitura do time](leitura-do-time-rm121.md#o-que-muda-no-postgresql) da F6a;
- o autor lê os próprios pedidos e as decisões deles;
- só Arquiteto e Liderança do time gravam decisão, em nome do próprio login e com máquina ativa, uma por pedido, sem alterar
  nem apagar depois;
- memória só entra se o pedido dela foi aprovado ou é um `memory.write` de Arquiteto ou Liderança, com o registro igual ao do
  pedido, e nunca no lugar de outra;
- a obrigatória só é aprovada com evidência, e nunca entra por `memory.write`;
- só a Liderança troca perfil, só no próprio time e sem mudar mais nada do vínculo.

O PostgreSQL não confere assinatura Ed25519. O operador continua dono das tabelas e pode gravar tudo, como na F2.

## O que o `ork` faz

- **Envio:** Arquiteto e Liderança gravam direto as memórias `low`, `medium` e `important`. O resto vai com
  `memory.submit`. A prévia da F4 diz qual dos dois acontece e, na obrigatória, que um PR será aberto, com que conta e com
  que campos. Obrigatória confirmada sem esse aviso na prévia não abre PR.
- **Fila:** `memory.write` usa a fila da F3, e uma recusa das regras 15 a 24 deixa o envio à espera do builder. A
  obrigatória continua na fila e no `ork doctor` até o PR existir.
- **PR:** antes de abrir, o `ork` procura o PR da mesma branch, em qualquer estado. Se existe, não abre outro. Dado privado
  ou segredo num campo do documento é recusado antes da confirmação.
- **Revisão:** o `ork` calcula de novo o hash do pedido lido, confere a assinatura e o `machine_id` com `public_key` e mostra
  o registro inteiro. A decisão cita esse hash.
- **Quem decide:** aprovar, recusar e trocar perfil só no terminal, por uma pessoa, fora de sessão despachada e sem passar
  pela fila. Não há ferramenta MCP para isso, porque texto que ninguém aprovou não deve chegar a um agente.
- **Resposta perdida:** o `ork` lê o pedido de novo e mostra o estado, sem repetir a decisão.
- **Versão antiga:** com `memory.identity.operation-unsupported`, o `ork` pede a atualização do `orkmind` da máquina. Com
  `memory.instance.undeclared`, diz que o operador precisa rodar `declare`. Nos dois casos, a gravação direta continua na fila.

## Exemplos que podem ser conferidos

O autor usa o par "TEST 1" e a máquina dos exemplos de
[Identidade do time](identidade-do-time-rm121.md#exemplos-que-podem-ser-conferidos). Quem aprova usa o par "TEST 2" da seção
7.1 da RFC 8032, cuja semente é `4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb` e cujo `public_key` é
`MCowBQYDK2VwAyEAPUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw=`. Os dois pares são conhecidos de todos e não podem ser usados em
nenhuma máquina. Empresa, time, contas, PR e commit são fictícios.

Memória obrigatória enviada pelo autor:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "44444444-4444-4444-8444-444444444444",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000001",
  "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
  "operation": "memory.submit",
  "created_at": "2026-12-29T12:00:00Z",
  "payload": {
    "schema": "orkmind.team-memory-record/v1",
    "tenant_id": "empresa-exemplo",
    "id": "memoria-exemplo-2",
    "title": "Migração de esquema antes do serviço",
    "content": "Toda mudança de esquema entra antes da versão do serviço que a usa.\nSem ela, o serviço falha na primeira consulta.",
    "importance": "mandatory",
    "context": {
      "kind": "component",
      "id": "componente-exemplo"
    },
    "layer_tags": [
      {
        "layer": "architecture",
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
  "signature": "udKH0ydbt3wzTG+UZgi1Glc8oQcxH5OwS5KVEVTogtlpyhrbjbKGiWlEPKANKsis/r0NTlNtLn5Rxjz8CngRAQ=="
}
```

Item dela em `review.list`, antes da decisão:

```json
{
  "request_hash": "5b43ba8a98cc51ed11f81947f4fab256c299992fcf0e6b2187d48f28f8cd0348",
  "received_at": "2026-12-29T12:00:05Z",
  "status": "pending",
  "person_id": "github:github.com/9000000000000001",
  "title": "Migração de esquema antes do serviço",
  "importance": "mandatory",
  "context": {
    "kind": "component",
    "id": "componente-exemplo"
  },
  "layer_tags": [
    {
      "layer": "architecture",
      "context": {
        "kind": "platform",
        "id": "plataforma-exemplo"
      }
    }
  ],
  "decision": null
}
```

Documento do PR, na forma em que é gravado no arquivo:

```json
{
  "schema": "orkmind.team-memory-mandatory/v1",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "title": "Migração de esquema antes do serviço",
  "importance": "mandatory",
  "context": {
    "kind": "component",
    "id": "componente-exemplo"
  },
  "layer_tags": [
    {
      "layer": "architecture",
      "context": {
        "kind": "platform",
        "id": "plataforma-exemplo"
      }
    }
  ],
  "request_hash": "5b43ba8a98cc51ed11f81947f4fab256c299992fcf0e6b2187d48f28f8cd0348"
}
```

Aprovação depois do merge, com o autor em `builder` e quem aprova em `leadership`:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "55555555-5555-4555-8555-555555555555",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000002",
  "machine_id": "ed25519:deb2ded39dc26fce0e6085b6fc34bf6b5941913bbfe2ea614113cff9e004c170",
  "operation": "review.approve",
  "created_at": "2026-12-29T15:00:00Z",
  "payload": {
    "request_hash": "5b43ba8a98cc51ed11f81947f4fab256c299992fcf0e6b2187d48f28f8cd0348",
    "evidence": {
      "forge": "github",
      "host": "github.com",
      "id": 42,
      "endpoint": "repos/empresa-exemplo/rede/pulls/42",
      "commit": "1f0e2d3c4b5a69788796a5b4c3d2e1f001234567",
      "merged_by": "github:github.com/9000000000000002",
      "sha256": "5c35709a89a26610377502c5f4f2da922bec2e61d7a1cd47c351bb31311a4505"
    }
  },
  "signature": "mvkakYGGWzDe2NO3XFyfYkCBNMTI6Lvjk8ac+sHgdFEuGua+RyQxMBfA7P+Rw2VALg4+7LESuHZz4ZXW/vsuDg=="
}
```

O texto assinado da aprovação, em duas linhas e sem quebra no fim:

```text
orkmind.team-identity/v1
{"created_at":"2026-12-29T15:00:00Z","machine_id":"ed25519:deb2ded39dc26fce0e6085b6fc34bf6b5941913bbfe2ea614113cff9e004c170","operation":"review.approve","payload":{"evidence":{"commit":"1f0e2d3c4b5a69788796a5b4c3d2e1f001234567","endpoint":"repos/empresa-exemplo/rede/pulls/42","forge":"github","host":"github.com","id":42,"merged_by":"github:github.com/9000000000000002","sha256":"5c35709a89a26610377502c5f4f2da922bec2e61d7a1cd47c351bb31311a4505"},"request_hash":"5b43ba8a98cc51ed11f81947f4fab256c299992fcf0e6b2187d48f28f8cd0348"},"person_id":"github:github.com/9000000000000002","request_id":"55555555-5555-4555-8555-555555555555","schema":"orkmind.team-identity-request/v1","team_id":"time-exemplo","tenant_id":"empresa-exemplo"}
```

Resposta aceita, escrita aqui em várias linhas para leitura:

```json
{
  "schema": "orkmind.team-memory-operation/v1",
  "state": "ok",
  "result": "aprovado",
  "request_id": "55555555-5555-4555-8555-555555555555",
  "request_hash": "e0c278291660a90da53c7a2f3e9f2be6dff2f0a573b57ce7da836a2c34478dfc"
}
```

| O que | SHA-256 do JSON canônico |
| --- | --- |
| Pedido `memory.submit` | `5b43ba8a98cc51ed11f81947f4fab256c299992fcf0e6b2187d48f28f8cd0348` |
| Documento do PR | `5c35709a89a26610377502c5f4f2da922bec2e61d7a1cd47c351bb31311a4505` |
| Pedido `review.approve` | `e0c278291660a90da53c7a2f3e9f2be6dff2f0a573b57ce7da836a2c34478dfc` |

Como na F3, o hash de um pedido não inclui `signature`. Na aprovação, trocar `request_hash` ou qualquer campo de `evidence` por
outro valor de forma válida, sem assinar de novo, tem de dar `memory.identity.signature-invalid`. A mesma aprovação com
`evidence` nula, assinada de novo, tem de dar `memory.review.merge-required`.

## Por que continua em `v1`

A F3 diz que operação e `result` novos continuam em `v1` e que campo novo pede `v2`. A regra do campo é a dos três
documentos do contrato, e nenhum deles ganha campo aqui. O texto assinado também não muda. Os campos novos das respostas só
chegam a quem envia estas operações, como `catalog` na F4.

O `orkmind` que não conhece uma operação responde `memory.identity.operation-unsupported`.

## Adoção pelo OrkMind

A thread do OrkMind depende da tabela de operações e da tabela de pedidos da F3 dele, e entrega:

- as seis operações na tabela e no schema `src/orkmind/contracts/team-identity.v1.json`, com as respostas e as recusas desta
  página;
- o registro das decisões e as regras por linha acima. Hoje a tabela de pedidos só aceita `memory.submit`, e cada pessoa só lê
  os próprios pedidos, as próprias máquinas e o próprio vínculo;
- a entrada da memória aprovada sem trocar a que já existe. O `put_record` da F2 troca a memória de mesmo `id`, e aqui isso é a
  recusa 23;
- testes com os exemplos desta página e, com banco, uma recusa por regra da ordem 15 à 26, duas decisões ao mesmo tempo e cada
  item da seção do PostgreSQL por conexão direta;
- a documentação, com o aviso de que uma instância já declarada só recebe as regras novas quando o operador roda `declare` de
  novo.

O corpus destas operações é criado no `ork`, em `core/test/fixtures/team-review-v1.json`, e o OrkMind o copia. Até ele
existir, valem os exemplos desta página. Os corpora da F1, da F3 e da F4 não mudam.

Ficam fora deste contrato avisar que há memória à espera, listar as decisões já tomadas ou os membros do time, e retirar ou
trocar uma memória que já vale.
