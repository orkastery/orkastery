# Pista de Entrega

> **Em uma frase:** do CHECK verde ao merge, cada entrega vira uma pista na sua sessão do Claude Code, com a prova de cada etapa e o próximo passo que o núcleo declara; a publicação da branch e do PR passa pelo `ork ship publicar`, só no modo que já autoriza o push.

Use este guia se você quer acompanhar as entregas sem sair do terminal, ou se mantém um condutor externo que hoje publica a branch e abre o PR por conta própria.

## O que a Pista mostra

Com o mod `ork-pista` ligado na sua sessão (papel `dono`), `/pista` abre um painel com uma pista por thread aberta que já está na entrega: passou do CHECK, publicou a branch, tem PR ou tem merge na base sem registro. Cada pista tem oito etapas, na ordem:

| Etapa | Feita quando |
| --- | --- |
| CHECK | o `docs/check.md` tem exatamente um veredito, PASSOU, gravado depois do último commit de produto (merge e commit que só muda o bundle em `.ork-ci/` não contam) |
| verify | o último `ork verify` da thread passou, com o build e o test do manifesto, no HEAD ou num ancestral dele com só o bundle depois |
| bundle | o `.ork-ci/<thread>.json` está no HEAD, é desta branch e lista exatamente as claims ativas, com o comando de cada uma como está agora e os comandos do manifesto da branch |
| branch | o `git ls-remote` do remoto devolve o HEAD da branch; um commit do remoto que esta cópia não tem é divergência |
| PR | há PR aberto da branch, ou o PR dela foi mesclado no HEAD; o mesclado de uma entrega anterior não conta |
| CI | o check `ork-verify` está verde no head do PR |
| conflito | o GitHub diz que o PR mergeia sem conflito com a base |
| entrega | o `ship_done` está no ledger |

O preparo e a pista leem o manifesto versionado no HEAD e compartilham a mesma regra para decidir se uma rodada ainda vale. O `verify` pode estar num ancestral quando o diff posterior contém somente caminhos sob `.ork-ci/`, todos como blobs regulares. Caminho fora desse diretório, caminho com prefixo parecido, link simbólico, gitlink ou commit fora da linha do HEAD recusa a exceção.

Apagar um arquivo em `.ork-ci/` também invalida a rodada: rode o `ork verify` de novo no HEAD atual.

Cada etapa que não está feita traz o texto do núcleo. Embaixo, o próximo passo: o que o núcleo diz que destrava a entrega, com o comando que resolve. A faixa acima do prompt resume o que pede você ("1 pronta para publicar · 1 pede o seu push · /pista"); o que só anda sozinho (CI rodando, PR esperando o merge) não entra nela.

Quando o projeto tem inscrição ativa na rede da empresa, a leitura também traz o preflight coletivo calculado da
mesma fotografia usada por `ork network empresa status`. `ork ship pista` mostra o aviso e `ork ship publicar` o
inclui no corpo do PR antes do push. Conflito, ordem sugerida e lacuna são consultivos: nenhuma etapa, ação,
autorização ou resultado da pista muda por causa deles. Sem inscrição, a pista mantém a saída anterior.

A Torre de Controle abre a Pista pelo botão Entregar de uma thread: `/pista <thread>` põe a thread em foco no alto do painel.

## Os botões

Botão só aparece quando o núcleo declara a ação disponível no próximo passo da pista, e só para dois comandos:

| Botão | Aparece quando | O que roda |
| --- | --- | --- |
| Publicar | `acao: publicar` com `disponivel`, numa thread #Auto ou #Maestro | `ork ship publicar <thread> --json` |
| Registrar a entrega | `acao: registrar` com `disponivel` (o PR foi mesclado e falta o `ship_done`) | `ork ship registrar-pr <thread> --json` |

O clique relê a pista daquela thread antes de valer: se, entre o desenho e o clique, o núcleo deixou de declarar a ação (outra sessão passou a conduzir, um commit novo tirou o verify do HEAD), nada roda e a linha da pista diz o que mudou. Um clique por vez por thread: com o primeiro rodando, o botão some e a linha diz que está rodando. O resultado fica na pista: publicada com o PR e a prova do `ls-remote`, recusada com o motivo tipado e a correção do núcleo, ou a falha (o `ork` do PATH sem o comando, a ponte que recusou). Fora de #Auto e #Maestro não há botão de publicar: o próximo passo traz o comando para você rodar no seu terminal.

O argv sai sempre do mod, nunca do texto do JSON, e a ponte confere cada um contra a lista de autoridade dos mods.

## O CI

A etapa de CI vem da leitura da pista (o rollup de checks do PR aberto) e, quando há algo mais novo, da consulta ao núcleo no head exato do PR: `ork ci status --sha <head> --json` (`ork.ci-status/v2`, com `provider` `github`, `gitlab` ou `null`, `fonte` e `produtor`; a Pista continua lendo a v1).

Em PR/MR, `ork ci run` pode ler a rede com o segredo opcional `ORK_REDE_EMPRESA_READ_TOKEN`, limitado a leitura.
Sem ele, ou em PR de fork, informa “Checagem coletiva não realizada”; o `ok` do CI e a política de recibo não
mudam. O segredo não entra em argumentos, saída, bundle ou publicação.

- **Pelo evento do GitHub:** quando a sua sessão recebe um evento do GitHub (`session.receive` com a fonte `github`, de um PR que você acompanha), a Pista procura nele o PR (`dono/repo#N` ou o número), a branch ou o head de uma pista, só nos campos que o servidor assere; campo escrito por terceiros não conta. O evento só dispara a consulta: o conteúdo dele nunca vira estado da Pista, e a entrega segue para o modelo como chegou.
- **Sem evento:** a reserva consulta, a cada 2 min com o painel à vista e a cada 10 min escondido, só as pistas com PR aberto e CI ainda aberto.

Quando a consulta diz do CI outra coisa que a pista (o CI fechou, ou mudou depois de uma rodada nova), a Pista relê a pista inteira, uma vez por leitura, porque o próximo passo do núcleo muda; o CI vermelho também aparece na faixa. A consulta que falhou não apaga o que o núcleo já leu: a etapa fica como estava, com a falha ao lado. Leitura de outro commit não vale para a pista.

## O que a Pista nunca faz

- Merge, tag ou promoção de site. O merge do PR verde continua com você ou com o condutor externo, e o `ship_done` vem do `ork ship registrar-pr`.
- Push fora do núcleo. A Pista não roda `git` nem `gh`: a publicação é o `ork ship publicar`, e a ponte recusa o resto.
- Agir pelo dono. Fora de #Auto e #Maestro, o push pede a sua autorização: a Pista mostra o comando para você rodar no seu terminal e não tem botão.

## O que o núcleo oferece

- `ork ship pista [<thread>] --json` (`ork.ship-pista/v1`): as oito etapas e o próximo passo de cada pista, com `acao` (`publicar`, `registrar` ou `null`), `disponivel` e `comando`. É uma leitura: um `git ls-remote --heads` do remoto e uma leitura dos PRs pelo `gh`, sem gravar nada. Só a thread que já está na entrega pelo que se lê sem a forja vai à leitura dos PRs, e a lista dos PRs abertos cortada no teto deixa como não lido o PR que não foi conferido um a um, nunca como sem PR.
- `ork ship publicar <thread> [--dry-run] [--json]` (`ork.ship-publicar/v1`): publica a branch e abre o PR, só em #Auto e #Maestro. Antes de qualquer efeito confere a thread aberta, ninguém conduzindo, a branch com produto, o CHECK, o verify e o bundle no HEAD, o remoto do GitHub, a ponta da branch nele e os PRs da branch; a recusa antes de qualquer efeito volta com motivo tipado e não grava nada. Empurra sem força o sha conferido, e não a ref (o commit que chegar à branch depois fica para a próxima publicação), prova pelo `git ls-remote`, reaproveita o PR aberto ou abre um com o texto do `.orkastery/threads/<thread>/pr-body.md` (título `ship(<thread>): ...`, do primeiro cabeçalho do corpo) e grava `ship_published` no ledger; o push que aconteceu sem prova também fica lá. Repetido, ou com o PR já mesclado no HEAD, responde `ja-publicada`. Não aceita `--autorizar-push`.

A Pista lê o retrato do núcleo pela ponte (`ork-ponte`) para saber quando uma entrega andou, e relê a pista quando um ledger muda, a cada 5 min com o painel à vista e a cada 15 min escondido. O que o painel à vista mostrou entra no registro da ponte (`ork.mod-mostrado/v1`), para o Telegram não repetir.

A Pista roda o `ork` do seu PATH: se ele ainda não tem `ork ship pista`, o painel diz para atualizar o CLI.

## O que mudar no script do condutor externo

O condutor externo que publica a branch que só espera push (o caso `sem-push` do `ork pulse`) e abre o PR com o `gh` faz isso fora do núcleo e sem prova. Troque esse trecho pela pista e pelo `publicar`, que só publicam no modo que já autoriza o push e recusam com motivo tipado o que não está pronto. O script fica fora do repositório: a mudança é sua, ou de quem conduz a fábrica por você.

```bash
ork ship pista --json 2>/dev/null |
  jq -r '.pistas[] | select(.proximo.acao == "publicar" and .proximo.disponivel) | .thread' |
  while read -r t; do
    r=$(timeout 600 ork ship publicar "$t" --json 2>/dev/null) ||
      echo "- $t: $(echo "$r" | jq -r '.motivo + ": " + .detalhe')"
  done
```

Cada recusa sai com o motivo tipado e o detalhe do núcleo, para o aviso ao dono.

Gere e commite o bundle antes, como hoje (`ork ci prepare <thread>` e o commit `ci(<thread>): bundle`): sem ele, o `publicar` recusa com `artifact.missing`.

## Como conferir

- `ork ship pista` mostra as pistas no terminal, sem a sessão do Claude Code.
- `ork ship publicar <thread> --dry-run` confere tudo e diz o que faria, sem publicar nem gravar.
- O ledger da thread (`.orkastery/threads/<thread>/ledger.jsonl`) tem o `ship_published` de cada publicação, com a prova do `ls-remote` e o PR.
