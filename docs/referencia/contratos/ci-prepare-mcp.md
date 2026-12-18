# Contrato do preparo do bundle de CI pelo MCP

`ork_ci_prepare` prepara o bundle de CI da thread, `.ork-ci/<thread>.json`, num
worker do servidor MCP, com a mesma função de preparo do `ork ci prepare`:
mesmos bytes, mesmo lint, mesma barreira de dado privado, mesma classificação de
claims adiadas e o mesmo recibo de preparo (`ci_bundle_prepared`). Ela existe para
a sessão fechar o GO quando o sandbox não grava a raiz do projeto. Não commita,
não roda claim e não roda o CI.

## Ferramenta

Entrada:

```json
{
  "threadId": "ork-exemplo",
  "expectedHead": "0123456789abcdef0123456789abcdef01234567"
}
```

Resposta de sucesso:

```json
{
  "contrato": "ork.ci-prepare-mcp/v1",
  "ok": true,
  "threadId": "ork-exemplo",
  "arquivo": ".ork-ci/ork-exemplo.json",
  "sha256": "<sha256>",
  "derivacao": {
    "contrato": "ork.ci-bundle-derivacao/v1",
    "thread": "ork-exemplo",
    "head": "0123456789abcdef0123456789abcdef01234567",
    "verifyRun": "<id da rodada>",
    "claimsSha256": "<sha256 das claims ativas>"
  },
  "eventId": "<id>",
  "avisos": []
}
```

`arquivo` é relativo à worktree registrada. `sha256` identifica os bytes do
bundle, `derivacao` é o recibo da rodada vigente e `eventId` identifica o
`ci_bundle_prepared` gravado no ledger.

## Rodada vigente

A derivação existe somente quando a última rodada de verify:

1. é verde e integral;
2. vale para o `expectedHead`, que continua sendo o HEAD atual da worktree;
3. tem recibo de prova;
4. cobre todos os ids das claims ativas;
5. cobre os comandos atuais dessas claims, pela mesma impressão usada no verify.

`derivacao.head` sempre identifica o HEAD atual. `verifyRun` identifica a rodada que
originou o bundle e pode apontar para um ancestral do HEAD quando o diff posterior
contém somente caminhos sob `.ork-ci/`, todos como blobs regulares. A mesma regra
é usada pelo preparo, pela pista e pelo `ork_git_commit`. Commit não ancestral,
caminho externo, link simbólico ou gitlink conserva a recusa de HEAD divergente.

Portanto, retirar claim, cadastrar claim ou mudar comando depois da rodada torna
a rodada imprópria. Essa regra de ids e comandos das claims ativas é a mesma no
`ork ci prepare`, no `ork_ci_prepare` e no `ork_git_commit` do bundle derivado.

## Recusas

| Código | Motivo |
| --- | --- |
| `mcp.ci.request.invalid` | O pedido não tem a forma estrita do contrato |
| `mcp.ci.verify.invalid` | A rodada está ausente, reprovada, parcial ou sem recibo |
| `mcp.ci.head.stale` | A rodada ou a worktree não está no `expectedHead` |
| `mcp.ci.claims.stale` | Os ids ou comandos das claims ativas mudaram |
| `mcp.ci.path.unsafe` | O destino é link, tem mais de um vínculo ou sai da pasta de destino |
| `mcp.ci.lint.refused` | O lint das claims recusou o bundle |
| `mcp.ci.privado.achado` | A barreira de dado privado encontrou conteúdo proibido |
| `mcp.ci.thread.invalid` | A thread ou a worktree registrada não serve para a operação |
| `mcp.ci.execution-profile.unsupported` | O perfil Git preservado não é passivo para o preparo |

A resposta de recusa tem `contrato`, `ok: false` e `erro`. Nenhuma recusa acima
grava o bundle ou o evento de preparo.

## Falhas de infraestrutura

`mcp.ci.worker.incomplete` cobre saída ausente, truncada ou processo que não
terminou corretamente. `mcp.ci.worker.invalid` cobre a entrada interna inválida
do worker. `mcp.ci.cancelled` cobre o cancelamento. `mcp.ci.session.invalid`
cobre um vínculo de despacho que o núcleo não confirma. `mcp.ci.operation.failed`
cobre outra falha fechada da operação.

Antes da ferramenta, o servidor ainda pode recusar o esquema estrito, `lease.busy`,
`mcp.thread.scope` ou uma worktree registrada que já não existe. Essas recusas
usam a resposta `{ "erro": "<código>" }` do servidor, fora do contrato do worker.

## Ordem das conferências

O servidor confere o esquema, o escopo da thread e os leases. O worker confere o
pedido, o projeto fixado, a thread, a worktree física, o perfil Git passivo, a
branch e o vínculo do despacho. O preparo então confere o HEAD e a rodada vigente
antes de lint, barreira de dado privado e criação da pasta. O perfil Git é
reconferido antes da escrita do arquivo e do registro do evento.

## Fronteiras de segurança

O worker nasce no servidor, recebe ambiente limpo de variáveis Git, SSH e GPG e
preserva somente as fontes da lista privada que o preparo precisa. O perfil Git é
o perfil passivo do commit, sem desligar configuração ou hooks. A escrita usa a
worktree registrada, um temporário exclusivo e a identidade da pasta conferida
antes e depois da troca; não segue link, não aceita arquivo com mais de um vínculo
e nunca escolhe a raiz por argumento.

## Equivalência com o CLI

Com a mesma rodada vigente, CLI e MCP chamam a mesma função e produzem os mesmos
bytes. O evento do MCP acrescenta `origem: "mcp.ci"` e, quando confirmado, o
vínculo da sessão. Sem rodada vigente, o CLI ainda grava o bundle para o CI sem
derivação e avisa a causa; o MCP recusa antes de escrever.

## Concessão

Somente o perfil filho `worktree` concede a ferramenta. Claude-bg e grok usam a
mesma lista; o codex recebe aprovação explícita para a ferramenta. O perfil
`interactive` continua restrito às consultas.

## Prova

A prova focal está em `core/test/rm101-ci-prepare-mcp.test.ts`.
