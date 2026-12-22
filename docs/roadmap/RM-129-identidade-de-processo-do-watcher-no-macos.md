---
id: RM-129
tipo: roadmap
titulo: Identidade de processo do watcher de sessão no macOS
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-22T13:23:48-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue375fix
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: 37a51d6
    pr: 392
---

# RM-129: Identidade de processo do watcher de sessão no macOS

> **Em uma frase:** no macOS, o watcher de sessão identifica processos sem `/proc`; quando isso não é possível, o despacho segue e registra um único aviso.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem usa o ork no macOS recebia três eventos `session_watcher_error` por despacho com o runtime `claude-bg`, porque a identidade de processo do watcher dependia de `/proc`, que não existe nesse sistema. A sessão rodava, mas sem o watcher.
- **Evidências e fonte:** [issue #375](https://github.com/orkastery/orkastery/issues/375). A causa foi confirmada por leitura do código e por simulação no Linux. O defeito não foi reproduzido num Mac.
- **Objetivo/OKR:** o watcher observa a sessão no macOS, ou o ork informa com clareza que ele não está disponível.
- **Hipótese:** se a identidade no macOS vier de `ps` e `sysctl`, então o despacho confirma o watcher sem `session_watcher_error`, porque PID, início e boot deixam de depender de `/proc`.
- **Métrica principal / linha de base / meta / janela / fonte:** eventos `session_watcher_error` por falta de identidade em cada despacho no macOS; linha de base de três, no relato da issue; meta de zero; medida no job `portabilidade-macos` do PR.
- **Métricas de proteção:** no Linux, identidade, estado do processo, supervisão de temporários e doctor continuam iguais; `watch.lock` de processo vivo é mantido.

## Escopo e validação

- **Incluído:** identidade e estado de processo no macOS, leitura de `ps` comum à trava portátil e ao watcher, aviso único por despacho, limite de consultas de estado, check no doctor nos dois idiomas, passo no job do macOS, referência do CLI e CHANGELOG.
- **Fora de escopo:** verify e SHIP confinados no macOS (issue #366), controller do Codex, servidor MCP do ork para o grok no macOS e supervisão de temporários fora do Linux.
- **Entregáveis e critérios de aceite:** com identidade disponível, o despacho grava `session_watcher_started` e nenhum `session_watcher_error`; sem ela, grava um só `session_watcher_unavailable` por despacho e não lança o processo do watcher; o doctor mostra "watcher de sessão" em `ok` ou em `warn` com correção.
- **Piloto, medição e critérios de expansão/interrupção:** o merge depende do verify oficial e da conferência do job `portabilidade-macos`. Se o `ps` ou o `sysctl` do macOS responderem em formato diferente do simulado, a correção volta ao GO.

## Simulação e prova real

Os testes da suíte `rm129-watcher-macos` rodam com a plataforma `darwin` simulada, e isso não prova o comportamento num Mac: a prova real é o caso `RM-129 macOS real do watcher`, que só roda no job `portabilidade-macos`.

Esta página não afirma o resultado desse job. A proteção da `main` não o exige.

## Como funciona

- **Identidade:** PID, início do processo por `/bin/ps` e segundos do boot por `/usr/sbin/sysctl -n kern.boottime`.
- **Estado:** PID inexistente, zumbi ou início diferente no mesmo boot vale `ausente`. Leitura recusada ou boot diferente com o PID vivo vale `desconhecido`, que nunca serve de prova de morte.
- **Consultas:** no macOS, cada consulta de estado abre um processo `ps`. As esperas de confirmação do watcher consultam no máximo a cada 250 ms, com teto de 240 consultas em 60 segundos.
- **Servidor MCP do ork para o grok:** continua indisponível no macOS e agora é recusado com motivo próprio, antes de lançar o processo.

## Limites conhecidos

- O controller do Codex lê `/proc` por conta própria e não é coberto por esta entrega nem pelo check do doctor.
- O `ps` não informa fração de segundo. Um PID reutilizado dentro do mesmo segundo não se distingue do anterior.
- Um ajuste de relógio pode mudar o boot lido. O watcher vivo passa a `desconhecido`, sem ser dado como morto.
- Um `watch.lock` antigo, sem identidade e sem PID, não é removido pelo núcleo. A remoção é manual, com nenhum processo do ork ativo na thread.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção da issue #375, por tarefas atômicas do PLAN aprovado em 2026-12-21, sem pontuação.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, verify oficial, CHECK e entrega pelos gates do núcleo, sem data de publicação prometida.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial da thread e job `portabilidade-macos` no PR; Manutenção do núcleo revisa no CHECK.
- **Premissas / riscos / mitigação:** `ps` e `sysctl` podem ser recusados em ambiente restrito; nesse caso, o despacho segue com o aviso único e o doctor indica a correção.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** decisões D1 a D23 da condução #Auto, em 2026-12-21, no ledger da thread. A D1 usa `kern.boottime` como boot; a alternativa registrada é `kern.bootsessionuuid`.

## Estado com evidências

A entrega entrou na `main` pelo PR #392 e saiu na 0.6.28. Esta página não afirma deploy nem resultado do CHECK.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-22 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-22 | Manutenção do núcleo |
| Código | Mesclado | commit `37a51d6` · PR #392 | 2026-12-22 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-22 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-22 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-22 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-22 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que usam o ork no macOS.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN no modo `#Auto`; o CHECK independente revisa o resultado.
- **Próxima ação, responsável e prazo:** registrar a evidência do job `portabilidade-macos`; responsável: Manutenção do núcleo; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-21 | Item criado com a identidade de processo no macOS e o aviso único | [issue #375](https://github.com/orkastery/orkastery/issues/375), GOAL e PLAN | condução #Auto da thread |
| 2026-12-22 | Entrega entrou na main pelo PR #392 e saiu na 0.6.28 | PR #392 e seção 0.6.28 do CHANGELOG | versão 0.6.28 |
