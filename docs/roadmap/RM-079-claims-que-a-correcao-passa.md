---
id: RM-079
tipo: roadmap
titulo: Claims de revisão que a correção passa e retirada tipada com substituta
categoria: iniciativa
pai: null
features: []
owner: Julio
atualizado_em: 2026-11-30T06:34:59+00:00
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
    commit: 11bbde3
    pr: 323
    anteriores: 96a7b5c
sdlc:
  thread: ork-rm079retiaut
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-079: Claims de revisão que a correção passa e retirada tipada com substituta

> **Em uma frase:** toda claim nova afirma o comportamento correto e passa com a correção; a retirada tipada registra autor e motivo, e a forma em texto livre continua aceita com recibo não tipado.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz em `#Auto` precisa resolver claims que nenhuma implementação correta passa e retiradas sem registro suficiente.
- **Evidências e fonte:** Achados de uma rede de três VPS que conduz um roadmap em `#Auto` com o ork 0.5.6 (30 e 31/10/2026), conferidos contra a main da 0.6.2 em 31/10/2026.
  - Um CHECK registrou como claim uma sonda que reproduz o defeito, isolando uma função com contexto mínimo; com o código corrigido, a função recusa e a sonda também falha. A claim ficou impossível e só o dono podia retirá-la.
  - Um agente GO retirou uma claim obsoleta depois de uma mudança de regra; a thread esperou a dispensa do dono mesmo com a cobertura nova verde.
  - Na 0.6.2, a orientação do CHECK (`skills/phases/check-quality`, `adapters/claude-code/agents/ork-check.md`, `locale-prompts.ts`) não diz que a claim deve passar com a correção.
  - O lint de claims (`claim-lint.ts`) não pega sonda isolada.
  - Qualquer um retira uma claim, com motivo em texto livre e sem registro de quem retirou (`claims.ts`).
  - Não existe ferramenta MCP para retirar claim.
  - A exigência de dispensa vista na outra rede não existe no núcleo: vem do processo dela. O núcleo precisa de uma regra tipada para não repetir o problema.
  - Em 26/11/2026, um `Veredito:` citado dentro de bloco de código fez o gate contar mais de um veredito e devolver `artifact.missing`, embora o parecer tivesse um único veredito canônico.
  - Em 26/11/2026, retirar uma claim sem substituta abriu um pedido ao dono com alternativas genéricas, sem dizer qual claim, o motivo ou as opções reais; ações feitas pela condução no terminal também foram atribuídas a `dono:terminal-local`, e não a quem agiu.
- **Objetivo/OKR:** uma claim criada no CHECK passa com a correção; a retirada tipada registra autor e motivo, enquanto a retirada em texto livre continua aceita e o recibo a marca como não tipada.
- **Hipótese:** se a orientação e o lint exigirem claim que passa com a correção, e a retirada com substituta verificada for tipada, então o caso comum se resolve na revisão sem pedir uma decisão ao dono.
- **Métrica principal / linha de base / meta / janela / fonte:** retiradas de claim que precisaram do dono. Linha de base: a medir. Meta: só retiradas sem substituta. Janela: por release. Fonte: `claims.jsonl` e ledger.
- **Métricas de proteção:** retirada sem substituta continua indo ao dono; nenhuma claim é enfraquecida para passar.

## Escopo e validação

- **Incluído:**
  - uma regra, em pt-BR e EN, na orientação do CHECK: a claim nova afirma o comportamento correto e passa com a correção, e a reprodução do defeito vai no parecer;
  - regra de lint que avisa quando a claim executa função isolada com contexto artificial (por exemplo `node -e` com parser de AST, `vm.runIn*`, `new Function`);
  - regra de lint que avisa quando a claim lê o bundle `.ork-ci` da própria thread ou outro artefato gerado pelo fechamento;
  - `ork claims retirar ... --substituida-por <Cn>` com motivo tipado (`substituicao`, `obsoleta`, `erro`) e autor (sessão ou dono) no ledger, conferindo que a substituta existe, está ativa e passou no último `verify_run`;
  - o `verify_run` guarda a impressão SHA-256 da lista `verificar` e a impressão do comando original para comparar a prova; o próprio `verify_run`, os recibos e as execuções do verify redigem o texto público sem alterar execução nem identidade;
  - motivos e textos do `fix` vindo do parecer passam pela redação geral antes de recibo, ledger ou saída da CLI;
  - as duas retiradas aceitas de `claims retirar` na CLI (a livre e a com substituta) mostram o mesmo motivo seguro, e a recusa tipada não mostra o motivo (acréscimo de 29/11/2026); a resposta MCP omite a lista `verificar` e devolve sua impressão;
  - retirada sem substituta abre pedido tipado ao dono (por exemplo `claims.retirada-sem-substituta`);
  - `ork fix open` lê o veredito e os achados estruturados de `docs/check.md`; `ork fix status` mostra arquivo, linha, estado, commit de fechamento e o que falta.
- **Entregáveis e critérios de aceite:**
  - claim criada no CHECK passa com uma implementação correta, sem retirada pelo dono;
  - troca de regra com substituta verde não para a thread;
  - retirada sem substituta vira pedido ao dono;
  - alteração do comando da substituta depois do verify é recusada pela impressão, sem copiar o comando para o recibo;
  - `verify_run`, recibos e execuções do verify redigem credenciais em textos de comando sem mudar execução, comparação ou reaproveitamento;
  - a retirada MCP não devolve o texto dos comandos da claim;
  - parecer negativo com achado sem claim abre uma rodada de correção e exige um novo CHECK verde para fechar;
  - um mutante por regra morre.
- **Piloto, medição e critérios de expansão/interrupção:** piloto nos próximos CHECKs `#Auto`.

### Acréscimo de 26/11/2026, não entregue

- **Incluído:**
  - o pedido de retirada sem substituta identifica a claim, explica o motivo e oferece as alternativas reais: registrar substituta, retirar como obsoleta ou manter;
  - toda retirada registra a identidade efetiva que agiu; a autoria das outras ações da condução segue o contrato da [RM-092](RM-092-ratificacao-autenticada-de-contrato-publico-no-auto.md), e o canal de terminal não transforma a autoria em dono;
  - os gates do CHECK leem somente o veredito canônico de nível superior e ignoram exemplos, citações e blocos de código; o fim de fase sem esse veredito preserva `artifact.missing`, consumido pela [RM-075](RM-075-fim-de-fase-lido-pelo-resultado.md).
- **Critérios de aceite:**
  - o pedido nomeia a claim, o motivo e as três alternativas reais, preservando-a até a decisão;
  - um exemplo com `Veredito:` dentro de bloco de código não conta como segundo veredito nem altera o gate;
  - uma retirada feita pela condução no terminal registra a condução como autora, sem atribuí-la ao dono.

### Acréscimo de 29/11/2026

- **Evidência:** em 29/11/2026, uma retirada tipada sem substituta (`ork claims retirar <thread> C12 --motivo-tipo erro --motivo ...`) foi recusada com `claims.retirada-sem-substituta`, gravada como `gate_blocked` no ledger, mas o comando imprimiu o resumo da alegação, com autor e motivo, no formato do recibo da retirada aceita. A condução leu como retirada feita e perdeu uma rodada de verify. A recusa `claims.substituta.verify-head` saía como erro genérico de uma linha, em pt-BR também no locale inglês, e a `ork_claim_withdraw` devolvia a recusa sem substituta como sucesso.
- **Incluído:**
  - nas cinco recusas tipadas (`claims.retirada-sem-substituta`, `claims.substituta.inativa`, `claims.substituta.verify-head`, `claims.substituta.nao-verificada` e `claims.substituta.alterada-depois-do-verify`), `ork claims retirar` sai com código 1, imprime no stderr um bloco de recusa (o código tipado, a claim que continua ativa, o detalhe, a correção e, sem substituta, o id do pedido ao dono) e deixa o stdout vazio, sem autor, motivo, alegação nem histórico;
  - com `--json`, a recusa sai no stdout como objeto JSON em pt-BR (`ok`, `motivo`, `thread`, `claim`, `verificarSha256`, `substituidaPor`, `pedidoId`, `detalhe` e `correcao`), e a `ork_claim_withdraw` devolve o mesmo objeto com `isError`;
  - os textos da recusa no catálogo `claims`, em pt-BR e em inglês; a recusa `claims.substituta.inativa` passa a pedir outra substituta ativa e verde.
- **Critérios de aceite:**
  - quem lê só o stdout não recebe nada no formato do recibo quando a retirada é recusada;
  - a retirada aceita mantém a saída de antes, com ou sem `--json`;
  - o `--json` da recusa é igual nas duas línguas e igual à resposta da `ork_claim_withdraw`.
- **Fica para depois:**
  - JSON da retirada aceita e dos erros de entrada com `--json`;
  - correção com o comando que existe fora do repositório do produto (`ork verify <thread>`);
  - correção da `claims.substituta.nao-verificada` que separa a substituta reprovada da que ainda não entrou no recibo.

## F2 — A claim roda no CI como a sessão escreveu

**O que entrou:** `claims add` preserva, na ordem, cada `--verificar` ou `--verify` repetido, e
`claims verificar` faz o mesmo com `--comando`; opção de valor único repetida com valores diferentes
é recusada e nomeada. O lint usa o ramo base do manifesto para recusar em claims novas uma referência
local inexequível no runner e orienta `origin/<base>`, sem confundir a referência remota, texto de
`grep`, nome de arquivo ou opção parecida. O parecer canônico do CHECK fica no artefato `check` do
estado da thread; uma cópia não versionada em `docs/goal.md`, `docs/plan.md` ou `docs/check.md` gera
aviso tipado no status e permanece na worktree.

**Critérios de aceite:** a CLI e o MCP persistem todas as provas repetidas no formato existente; a
regra da referência local é fatal na criação, mas continua aviso para claim anterior à regra; a ajuda
bilíngue e suas bases de locale descrevem a repetição; a orientação bilíngue manda usar
`ork_artifact_write` com o tipo `check`; e testes autocontidos protegem a preservação das opções, a
fatalidade e a exclusão de `origin/`, além do registro do aviso do artefato fora do estado.

## Fora do escopo

Os itens abaixo já existem na `main`, não foram introduzidos pela RM-079 e serão tratados em item próprio de roadmap:

- A7: `textoDoVerify` e sua publicação na CLI e no veredito do verify MCP assíncrono;
- A8: baseline no ledger e na CLI;
- A9: correções derivadas do verify; o `fix` vindo do parecer permanece no escopo entregue acima;
- A10: `ork_claims_list`, `claims add` e `claims conferir`;
- A11: `claims ausente`;
- A12: ledger, board e saída de auditoria.

Também fica fora mudar o formato persistido das claims.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** 5ª da fila de achados de condução em rede (31/10/2026). Média: é menos frequente, mas cada caso vira trabalho do dono.
- **Horizonte / alvo / previsão / confiança / marcos:** a definir pelo dono.
- **Dependências e bloqueios (ID, owner, próxima revisão):** lint de claims da [RM-037](RM-037-verify-rapido-e-confiavel.md); políticas do [RM-008](RM-008-loop-de-aprendizado.md); "só sobe ao dono o que é ato dele" da [RM-063](RM-063-fabrica-que-nao-para.md).
- **Premissas / riscos / mitigação:** as regras de orientação do lint continuam somente aviso; a regra
  `ref-local-do-ramo-base` é fatal para claims nascidas sob ela. Falsos positivos dessa regra são
  mitigados pela análise do contexto executado e pelos casos negativos da suíte.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):**
  1. Só orientação: barato, mas não pega o erro.
  2. Orientação, lint de aviso e retirada tipada (recomendada).

## Estado com evidências

A entrega do acréscimo de 29/11/2026 foi mesclada na `main` pelo PR #323 e sai na 0.6.16.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-11-30 | Julio |
| Documentação | Em revisão | — | 2026-11-30 | Julio |
| Código | Mesclado | commit `11bbde3` · PR #323 · anteriores: 96a7b5c | 2026-11-30 | Julio |
| Testes | Em execução | — | 2026-11-30 | Julio |
| Deploy | Não implantado | — | 2026-11-30 | Julio |
| Exposição | Flag desligada | — | 2026-11-30 | Julio |
| Habilitação | Pendente | — | 2026-11-30 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: a sessão condutora da thread que pegar o item; A: Julio; C: a definir; I: a definir.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** item aberto pela condução da VPS a pedido do dono, a partir dos achados de outra rede; revisor humano: Julio.
- **Próxima ação, responsável e prazo:** a condução abre a thread pela fila da seção "Achados de condução em rede" do índice do roadmap.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-10-31 | Item criado em Discovery | Achados de condução em rede, conferidos contra a 0.6.2 | Julio (pedido de 31/10/2026) |
| 2026-11-06 | Implementação em GO na thread `ork-rm079claimsq` | orientação bilíngue, lint educativo, retirada tipada e ciclo de correção derivados dos critérios da RM-079 | sessão Codex (#Auto) |
| 2026-11-06 | GO-FIX 2 substituiu o comando bruto do recibo por impressão versionada e redigiu textos livres do fluxo | falha determinística de `verify-timeout` e auditoria dos campos novos da RM-079 | sessão Codex (#Auto) |
| 2026-11-06 | GO-FIX 3 fechou a redação de comandos, das três saídas CLI e da resposta MCP, com mutantes por regra | bloqueadores A1 a A5 do segundo CHECK | sessão Codex (#Auto) |
| 2026-11-07 | GO-FIX 4 separou a identidade original do texto público e delimitou a narrativa às superfícies entregues | A6 e A4 do terceiro CHECK; A7–A12 seguem como dívida da `main` | sessão Codex (#Auto) |
| 2026-11-26 | Escopo ampliado para dar contexto e alternativas reais ao pedido sem substituta, registrar a identidade efetiva nas retiradas e ignorar `Veredito:` de exemplo no gate | Achados da condução da versão 0.6.11 sobre retirada de claim, autoria do terminal e gate do CHECK | sessão GO `ork-achados0611` (#Fast) |
| 2026-11-29 | Acréscimo de 29/11/2026: a retirada recusada sai como recusa no texto, no `--json` e na `ork_claim_withdraw` | evidência do acréscimo e claims C1 a C6 da thread | sessão GO `ork-rm079retiaut` (#Auto) |
