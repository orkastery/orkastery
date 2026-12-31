# Identidade do time (RM-121 F3)

Contrato `orkmind.team-identity/v1`: diz quem envia uma memória à instância do Time e de qual máquina, para que a
instância recuse pessoa ou máquina não identificada. É a F3 da
[RM-121](../../roadmap/RM-121-memoria-do-orkmind-compartilhada-por-time.md) e usa o registro da F1, descrito em
[Memória do time](memoria-do-time-rm121.md).

**Estado:** o lado do `ork` está implementado, com a forma, a assinatura e as recusas em
`core/src/team-identity-contract.ts`, o schema em `core/schemas/team-identity.schema.json` e o corpus comum em
`core/test/fixtures/team-identity-v1.json`. O lado do OrkMind é da thread okm-rm121f3, a partir desta página; a 0.6.0
ainda não o tem.

O contrato tem três documentos:

| Documento | `schema` | Quem cria | Quem confere |
| --- | --- | --- | --- |
| Declaração da máquina | `orkmind.team-identity-machine/v1` | O `ork` do builder, com a chave da máquina | O `ork` do operador e o OrkMind |
| Cadastro da máquina | `orkmind.team-identity-registration/v1` | O `ork` do operador | O OrkMind |
| Pedido identificado | `orkmind.team-identity-request/v1` | O `ork` do builder, com a chave da máquina | O OrkMind |

Nos três, todo campo é obrigatório e nenhum outro é aceito. "Identificador" é o da F1: de 1 a 160 caracteres,
com letra ou dígito no início e depois letras, dígitos e `.`, `_`, `:`, `/` ou `-`. Data é UTC no formato
`AAAA-MM-DDThh:mm:ssZ`, e só a forma é conferida.

## Quem confere o quê

| Parte | O que faz |
| --- | --- |
| `ork` na máquina do builder | Guarda a chave, publica a declaração na rede da empresa, monta e assina os pedidos e mantém a fila local |
| Forja (GitHub ou GitLab) | Atribui o comentário da declaração à conta que o publicou, no repositório privado da rede |
| `ork` na máquina do operador | Lê o comentário pela API da forja, confere a conta e entrega o cadastro ao OrkMind |
| OrkMind | Confere forma, assinatura, cadastro, vínculo e registro. Não fala com a forja |
| PostgreSQL da instância | Recusa a gravação de pessoa ou máquina sem cadastro, mesmo sem o código do OrkMind |

Cada time opera a própria instância. O operador é quem faz isso pelo time e usa o login dono das tabelas, como na F2.

## Pessoa

`person_id` é a conta na forja, a mesma do `maestroRef` da
[RM-089](../../roadmap/RM-089-orkastery-network-coletiva-da-empresa.md): `<forja>:<host>/<id da conta>`.

```text
^(github|gitlab):[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[1-9][0-9]{0,4})?/[1-9][0-9]{0,15}$
```

- O host é o do repositório da rede, em minúsculas, com a porta só quando ela não é a padrão.
- O id é o número que a API da forja dá à conta, de 1 a 9007199254740991. O login pode mudar e não entra no contrato.
- O valor inteiro tem no máximo 160 caracteres.
- Exemplos: `github:github.com/9000000000000001` e `gitlab:gitlab.example.com/42`.

Nome, login, e-mail e token nunca entram em nenhum documento deste contrato.

## Máquina

Cada máquina tem um par de chaves Ed25519 (RFC 8032, a variante sem pré-hash), criado nela. A chave privada nunca sai da
máquina. A [RM-047](../../roadmap/RM-047-fabrica-em-varias-maquinas.md) não define chave, então esta é a primeira chave
da máquina no `ork`.

| Campo | O que vale |
| --- | --- |
| `public_key` | Os 44 bytes do SPKI DER em base64 padrão: os 12 bytes fixos `302a300506032b6570032100` e os 32 da chave. Padrão `^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$` |
| `machine_id` | `ed25519:` seguido do SHA-256, em 64 dígitos hexadecimais minúsculos, dos 44 bytes do SPKI DER |

- Quem recebe a chave recalcula o `machine_id` e recusa se for diferente.
- Uma máquina é de uma pessoa só em cada instância. Uma pessoa pode ter várias máquinas.
- Nome da máquina e hostname nunca entram em nenhum documento deste contrato.

## Texto assinado e hash

A assinatura cobre o documento inteiro sem o campo `signature`. O texto assinado é, em UTF-8:

1. `orkmind.team-identity/v1`;
2. uma quebra de linha (byte `0x0A`);
3. o JSON canônico do documento sem `signature`.

O JSON canônico é o que os dois projetos já usam: `canonical` em `core/src/company-brain-contract.ts` no `ork` e em
`src/orkmind/core/company_brain.py` no OrkMind. Em Python:

```python
json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
```

`signature` são os 64 bytes da assinatura Ed25519 em base64 padrão, no padrão `^[A-Za-z0-9+/]{85}[AQgw]==$`. O JSON
recebido não precisa estar na forma canônica: quem confere lê o documento e monta o texto assinado de novo.

O **hash do pedido** (`request_hash`) é o SHA-256 hexadecimal do JSON canônico do pedido sem `signature`, sem o
prefixo do texto assinado. É o `digest` dos dois projetos.

Nenhum texto dos documentos pode ter o caractere U+0000 nem um surrogate sem par. O PostgreSQL recusa os dois em
`jsonb`, e o surrogate sem par tem texto canônico diferente em JavaScript e em Python. O `ork` os recusa antes de
assinar, e o OrkMind, na conferência da forma.

## Cadastro da máquina

1. O `ork` do builder assina a declaração e a publica, com a conta da pessoa, num comentário de issue (GitHub) ou numa
   nota de issue (GitLab) do repositório privado da rede. O corpo é só o JSON canônico da declaração assinada.
2. O operador cadastra a pessoa e o vínculo com `add-person` e `add-member`, da F2, usando este `person_id`.
3. O `ork` do operador lê o comentário pela API da forja e confere as quatro condições abaixo.
4. O operador roda `orkmind team-memory add-machine`, com o cadastro em JSON na entrada padrão.

O `ork` do operador só monta o cadastro quando:

- o repositório do comentário é o da rede em que o operador está inscrito, e a forja diz que ele é privado;
- o autor do comentário é a conta do `person_id`, pelo id numérico, na mesma forja e no mesmo host;
- o comentário nunca foi editado;
- o corpo é o JSON canônico da declaração, e a assinatura dela confere.

O comentário prova que a conta tem acesso ao repositório da rede. A assinatura prova que a chave está na máquina de quem
publicou e que ela aceita ser ligada a essa pessoa.

### Declaração

| Campo | O que vale |
| --- | --- |
| `schema` | Sempre `orkmind.team-identity-machine/v1` |
| `tenant_id` | O tenant da instância do Time, um identificador |
| `person_id`, `machine_id`, `public_key` | Como nas seções acima |
| `issued_at` | Quando a declaração foi assinada; informativa |
| `signature` | Assinatura da própria máquina |

### Cadastro

| Campo | O que vale |
| --- | --- |
| `schema` | Sempre `orkmind.team-identity-registration/v1` |
| `machine` | A declaração assinada |
| `evidence.forge`, `evidence.host` | A forja e o host do comentário, iguais aos do `person_id` |
| `evidence.id` | O id numérico do comentário ou da nota |
| `evidence.endpoint` | GitHub: `repos/<dono>/<nome>/issues/comments/<id>`. GitLab: `projects/<caminho com %2F>/issues/<número>/notes/<id>`. Termina no mesmo `evidence.id` |
| `evidence.sha256` | SHA-256 hexadecimal do JSON canônico da declaração com `signature`, que é o corpo do comentário |

O OrkMind guarda a declaração e a evidência para auditoria. A mesma declaração serve a todas as instâncias de Time do
tenant: cada operador faz o próprio cadastro com ela.

### Comandos e recusas do cadastro

| Comando | Resultado |
| --- | --- |
| `orkmind team-memory add-machine` | `criado`, ou `igual` quando a máquina já está ativa para a mesma pessoa; nesse caso a primeira evidência fica |
| `orkmind team-memory revoke-machine --machine <machine_id>` | `atualizado`, ou `igual` quando já estava revogada; máquina desconhecida é `memory.identity.machine-unknown` |

A primeira regra que falha em `add-machine` decide o motivo:

| Ordem | Motivo | Quando |
| --- | --- | --- |
| 1 | `memory.identity.registration-invalid` | O cadastro está fora da forma ou o `machine_id` não é o da chave |
| 2 | `memory.configuration.missing` e `memory.instance.*` | Configuração, conexão ou declaração da instância, como na F2 |
| 3 | `memory.access.forbidden` | O login não opera a instância |
| 4 | `memory.instance.tenant-mismatch` | A declaração é de outro tenant |
| 5 | `memory.identity.signature-invalid` | A assinatura da declaração não confere |
| 6 | `memory.identity.evidence-mismatch` | A evidência não é da mesma forja e host, do mesmo id ou desta declaração |
| 7 | `memory.identity.person-unknown` | A pessoa não está cadastrada ou foi desativada |
| 8 | `memory.identity.machine-conflict` | A máquina já foi cadastrada para outra pessoa |
| 9 | `memory.identity.machine-revoked` | A máquina foi revogada |

A revogação é definitiva: para voltar, a máquina cria outra chave e faz outro cadastro. Desativar a pessoa
(`deactivate-person`, da F2) também encerra o envio de todas as máquinas dela. A instância não é avisada quando a
pessoa perde o acesso ao repositório da rede: nesse caso, o operador desativa a pessoa.

## Pedido identificado

| Campo | O que vale |
| --- | --- |
| `schema` | Sempre `orkmind.team-identity-request/v1` |
| `request_id` | UUID versão 4 em minúsculas, criado pelo `ork` uma vez por envio confirmado |
| `tenant_id`, `team_id` | O tenant da instância e o time do pedido, identificadores |
| `person_id`, `machine_id` | Quem envia e de qual máquina |
| `operation` | Uma das operações da tabela abaixo |
| `created_at` | Quando o pedido foi assinado; informativa |
| `payload` | Depende da operação |
| `signature` | Assinatura da máquina de `machine_id` |

| Operação | `payload` | O que a instância faz | `result` |
| --- | --- | --- | --- |
| `identity.check` | `null` | Confere a identidade e o vínculo, sem gravar nada, e devolve em `profile` o perfil da pessoa no time | `identificado` |
| `memory.submit` | O registro `orkmind.team-memory-record/v1` da F1 | Guarda o pedido assinado inteiro, à espera de revisão | `recebido` ou `igual` |

- Pedido recebido não é memória do time, e `team_memory_records` não muda. Leem o pedido o autor, quem opera a instância
  e, com as operações da F5, Arquiteto e Liderança do time, que o aprovam ou recusam. Elas estão em
  [Revisão do time](revisao-do-time-rm121.md).
- O registro repete `tenant_id` e `team_id` do pedido, e o autor dele repete `person_id` e `machine_id`.
- O perfil que vale é o do vínculo na instância. `author.profile` tem de ser igual a ele.
- A instância não recusa por data: um pedido pode esperar dias na fila da máquina.

## Transporte

O `ork` roda `orkmind team-memory request` com um pedido em JSON na entrada padrão, em UTF-8, com até 262.144 bytes.

- **Conexão:** só por `ORKMIND_TEAM_DATABASE_URL` e `ORKMIND_TEAM_TENANT` no ambiente do processo, como na F2, com o login
  da pessoa. Nunca por argumento, pelo pedido ou pela resposta. O login de operação não envia pedido.
- **Saída:** uma linha de JSON na saída padrão, no formato `orkmind.team-memory-operation/v1` da F2.
- **Aceito:** código de saída 0, `state` igual a `ok`, `result`, `request_id` e `request_hash`. Em `identity.check`,
  também `profile`.
- **Recusado:** código de saída 1, `state` igual a `refused` e `error` com o motivo. A resposta nunca repete o pedido, a
  conexão nem a mensagem do PostgreSQL.
- **Prazo:** o `ork` espera até 15 segundos e depois encerra o processo.

O `ork` só tira o pedido da fila quando `state` é `ok` e `request_id` e `request_hash` são os que ele enviou. Um `result`
que ele não conhece, com `state` igual a `ok`, conta como entregue.

```json
{
  "schema": "orkmind.team-memory-operation/v1",
  "state": "ok",
  "result": "recebido",
  "request_id": "22222222-2222-4222-8222-222222222222",
  "request_hash": "fded90c8e5a1b4bc47bb1b11cf43e8398b87b0ea885e5beda8ed4d578aa38d6a"
}
```

```json
{
  "schema": "orkmind.team-memory-operation/v1",
  "state": "refused",
  "error": "memory.identity.machine-unknown"
}
```

## Recusas do pedido

A primeira regra que falha decide o motivo. A falta de pessoa, máquina ou assinatura é conferida antes do resto da forma,
para que a recusa diga o que falta. A coluna "Fila" diz o que o `ork` faz: em "tenta de novo", ele reenvia sozinho; em
"espera o builder", só reenvia depois de um comando do builder. Nos dois casos o pedido continua na fila e aparece no
`ork doctor`.

| Ordem | Motivo | Quando | Fila |
| --- | --- | --- | --- |
| 1 | `memory.identity.request-invalid` | A entrada não é um objeto JSON com o `schema` do pedido ou passa do tamanho | espera o builder |
| 2 | `memory.identity.person-missing` | Sem `person_id`, ou com ele nulo ou vazio | espera o builder |
| 3 | `memory.identity.machine-missing` | Sem `machine_id`, ou com ele nulo ou vazio | espera o builder |
| 4 | `memory.identity.signature-missing` | Sem `signature`, ou com ela nula ou vazia | espera o builder |
| 5 | `memory.identity.operation-unsupported` | `operation` é um texto que a instância não conhece | espera o builder |
| 6 | `memory.identity.request-invalid` | Qualquer outra quebra da forma, inclusive `person_id` fora do formato e texto com U+0000 | espera o builder |
| 7 | `memory.configuration.missing` e `memory.instance.*` | Configuração, conexão ou declaração da instância, como na F2 | tenta de novo |
| 8 | `memory.instance.tenant-mismatch` | O pedido é de outro tenant | tenta de novo |
| 9 | `memory.identity.person-unknown` | O login não é de uma pessoa ativa na instância | tenta de novo |
| 10 | `memory.identity.person-mismatch` | O login é de outra pessoa | espera o builder |
| 11 | `memory.identity.machine-unknown` | A máquina não está cadastrada para esta pessoa, mesmo que esteja para outra | tenta de novo |
| 12 | `memory.identity.machine-revoked` | A máquina foi revogada | espera o builder |
| 13 | `memory.identity.signature-invalid` | A assinatura não confere com a chave cadastrada | espera o builder |
| 14 | `memory.access.forbidden` | A pessoa não tem vínculo ativo no time | tenta de novo |
| 15 | `memory.identity.request-conflict` | O `request_id` já foi recebido com outro hash, ou é de outra pessoa | espera o builder |
| 16 | `memory.record.*` | O registro é recusado pelas regras da F1, na ordem da F1, com o catálogo da instância | espera o builder |
| 17 | `memory.identity.author-mismatch` | Tenant, time, pessoa ou máquina do registro são diferentes dos do pedido | espera o builder |
| 18 | `memory.identity.profile-mismatch` | `author.profile` é diferente do perfil do vínculo | espera o builder |

- Pessoa, máquina ou vínculo que ainda não existem ficam em "tenta de novo" porque o operador pode cadastrá-los depois.
- Processo que não abre, prazo esgotado e saída fora do formato valem como instância fora do ar: tenta de novo.
- `memory.query.invalid` é a resposta do `orkmind` 0.6.0, que ainda não tem o comando `request`: tenta de novo, e o
  `ork doctor` pede a atualização.
- Motivo que o `ork` não conhece: espera o builder.
- As regras 15 a 18 valem só para `memory.submit`.
- Na regra 6, de `payload` se confere só que ele é `null` em `identity.check` e objeto em `memory.submit`. O conteúdo do
  registro fica para a regra 16.

## Reenvio

- O mesmo `request_id` com o mesmo `request_hash` devolve `igual` e não grava nada. Essa conferência vem na ordem 15,
  antes do registro: uma mudança posterior de catálogo ou de perfil não recusa um pedido que já foi recebido.
- Dois envios ao mesmo tempo gravam um pedido só: um recebe `recebido`, e o outro, `igual`.
- Pedido recusado não ocupa o `request_id`: ele pode voltar corrigido e assinado de novo.
- A instância nunca esquece um `request_id` recebido, mesmo que a memória seja recusada ou retirada depois.

## O que o PostgreSQL recusa sem o código do OrkMind

O comando `orkmind` roda na máquina do builder. Quem tem o login pode gravar direto no banco, então a regra por linha da
instância garante sozinha que:

- a pessoa do pedido é a do login (`session_user`) e está ativa;
- a máquina está cadastrada para essa pessoa e não foi revogada;
- a pessoa tem vínculo ativo no time, com perfil diferente de Leitor;
- a pessoa não altera nem apaga nenhum pedido e só lê os próprios, com duas exceções: Arquiteto e Liderança leem os do time,
  pela [revisão](revisao-do-time-rm121.md) da F5, e quem tem vínculo ativo no time lê o pedido aprovado cuja memória vale, pela
  [leitura do time](leitura-do-time-rm121.md#o-que-muda-no-postgresql) da F6a.

O PostgreSQL não confere assinatura Ed25519. Por isso a instância guarda o pedido com a assinatura, e quem for aprovar na
F5 confere de novo a assinatura e o hash antes de o registro valer.

A leitura das memórias do time continua como na F2: login de pessoa com vínculo ativo, sem exigir a máquina.

## Exemplos que podem ser conferidos

Os exemplos usam o par de teste "TEST 1" da seção 7.1 da RFC 8032, cuja semente é
`9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60`. O par é conhecido de todos e não pode ser usado em
nenhuma máquina. Empresa, time e conta são fictícios.

Cadastro da máquina, com a declaração assinada:

```json
{
  "schema": "orkmind.team-identity-registration/v1",
  "machine": {
    "schema": "orkmind.team-identity-machine/v1",
    "tenant_id": "empresa-exemplo",
    "person_id": "github:github.com/9000000000000001",
    "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
    "public_key": "MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=",
    "issued_at": "2026-12-28T12:00:00Z",
    "signature": "+gJu1cDWwnxcYdF29y+vWfbEbQn8cTUMeRBZZs1cS20NPz24IvHCd0i18h+LEqcsCJac2mm25StFLlfYHCEWBA=="
  },
  "evidence": {
    "forge": "github",
    "host": "github.com",
    "id": 1001,
    "endpoint": "repos/empresa-exemplo/rede/issues/comments/1001",
    "sha256": "848d94c6ca007b1e2742cec748e8281121cfed9f322812131ef1f204d5871fce"
  }
}
```

Pedido `identity.check`:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "11111111-1111-4111-8111-111111111111",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000001",
  "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
  "operation": "identity.check",
  "created_at": "2026-12-28T12:05:00Z",
  "payload": null,
  "signature": "gvcjoRwxPQge/90megscmVORXM2N3Zc5mi2W6uoJsGrJkiVwaOMWAm8hISYzSO8F+Om/4YJ77JgkmEDxIk9xAw=="
}
```

O texto assinado desse pedido, em duas linhas e sem quebra no fim:

```text
orkmind.team-identity/v1
{"created_at":"2026-12-28T12:05:00Z","machine_id":"ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9","operation":"identity.check","payload":null,"person_id":"github:github.com/9000000000000001","request_id":"11111111-1111-4111-8111-111111111111","schema":"orkmind.team-identity-request/v1","team_id":"time-exemplo","tenant_id":"empresa-exemplo"}
```

Pedido `memory.submit`, com acento, aspas, barra invertida, quebra de linha e um caractere fora do plano básico:

```json
{
  "schema": "orkmind.team-identity-request/v1",
  "request_id": "22222222-2222-4222-8222-222222222222",
  "tenant_id": "empresa-exemplo",
  "team_id": "time-exemplo",
  "person_id": "github:github.com/9000000000000001",
  "machine_id": "ed25519:06e3fd8fda29bb60ab59557de61edb0aecdb231134be30e75b455f8e1b792fa9",
  "operation": "memory.submit",
  "created_at": "2026-12-28T12:10:00Z",
  "payload": {
    "schema": "orkmind.team-memory-record/v1",
    "tenant_id": "empresa-exemplo",
    "id": "memoria-exemplo-1",
    "title": "Ordem de publicação do serviço",
    "content": "Publique o esquema antes do serviço.\nO caminho \"C:\\fila\" é só um exemplo 🙂",
    "importance": "important",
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
  "signature": "IZm/8hpDmm8Osx2CDzfb7J9Q1PZyayVpKV99UknT+bVVuRmRn/N59M/nxTJXWog6XlkkKkPm9eXAqRDEf+EsAA=="
}
```

| Pedido | `request_hash` |
| --- | --- |
| `identity.check` | `8cc23c1327eb1ec12b2ad02958cff8132311817c917ac8c0851172fca2c07b4f` |
| `memory.submit` | `fded90c8e5a1b4bc47bb1b11cf43e8398b87b0ea885e5beda8ed4d578aa38d6a` |

No pedido `memory.submit`, trocar `request_id`, `team_id`, `created_at` ou qualquer campo de `payload` sem assinar de novo
tem de dar `memory.identity.signature-invalid`. Trocar `person_id` ou `machine_id` é recusado antes, pelas regras 10 e 11.

## O que a F4 e a F5 acrescentam

- **F4:** cria o pedido `memory.submit` depois da prévia e da confirmação. O lote gera um pedido por memória, porque cada
  uma é homologada sozinha.
- **F5:** acrescenta operações a este mesmo pedido, como aprovar, recusar e trocar o perfil de uma pessoa. Quem aprova cita
  o `request_hash`, para aprovar exatamente o que leu.
- **Versão:** operação ou `result` novo continua em `v1`, e a instância que não conhece a operação responde
  `memory.identity.operation-unsupported`. Campo novo, ou mudança no texto assinado ou no sentido de um campo, pede `v2`.

## Adoção pelo OrkMind

A thread okm-rm121f3 entrega:

- modelos Pydantic fechados e o schema em `src/orkmind/contracts/team-identity.v1.json`;
- tabelas de máquinas e de pedidos na instância do Time, com a regra por linha acima;
- os comandos `add-machine`, `revoke-machine` e `request` no grupo `orkmind team-memory`, com as recusas na ordem desta página;
- testes que conferem os exemplos desta página e, com banco, cada recusa de pessoa e de máquina.

O que ela precisa saber da 0.6.0:

- a conferência de Ed25519 pede uma biblioteca, e `cryptography` só está no extra `encryption`; a thread escolhe como
  resolver;
- pessoa cadastrada na F2 com outro id continua lendo, mas só envia com o `person_id` deste contrato. A F2 não troca a
  pessoa de um login, então a thread define essa troca;
- hoje uma falha do banco vira `memory.instance.unavailable`, que a fila tenta de novo. Um pedido que o banco sempre
  recusaria tem de ser recusado antes, pela regra 6.

O corpus comum de casos é criado no `ork`, em `core/test/fixtures/team-identity-v1.json`, e o OrkMind o copia
para `tests/fixtures/team-identity-v1.json`. Até ele existir, valem os exemplos desta página. Se o Pydantic gerar um schema com
outra forma, vale o do OrkMind, como na F1; o sentido dos campos é o desta página.
