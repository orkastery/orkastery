---
id: RM-124
tipo: roadmap
titulo: Git da Apple no MCP sem configuração de sistema
categoria: melhoria
pai: null
features: []
owner: mantenedores
atualizado_em: 2026-12-21T21:01:39-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Rascunho
  codigo: Mesclado
  testes: Aprovados
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: 750f0d8
    pr: 377
sdlc:
  thread: ork-issue373git
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-124: Git da Apple no MCP sem configuração de sistema

> **Em uma frase:** o worker Git do MCP omite a camada de configuração de sistema no macOS para que status e commit não parem no escopo `unknown` do Git da Apple.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Aprovados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** pessoas que usam o MCP no macOS recebem `mcp.git.execution-profile.unsupported` antes de `ork_git_status` e `ork_git_commit` concluírem, porque o Git da Apple relata sua configuração embutida com escopo `unknown`.
- **Evidências e fonte:** [issue #373](https://github.com/orkastery/orkastery/issues/373) e comentário de triagem de 13/12/2026. A equipe ainda não reproduziu o defeito num Mac; a causa vem do relato e da leitura do código.
- **Objetivo/OKR:** fazer o ambiente mínimo do worker omitir a camada de sistema somente em `darwin`, sem confiar em configuração adicional nem herdar variáveis do cliente.
- **Hipótese:** se o worker definir `GIT_CONFIG_NOSYSTEM=1` em `darwin`, então o inventário deixa de receber as entradas embutidas com escopo `unknown`, porque o Git não lê essa camada.
- **Métrica principal / linha de base / meta / janela / fonte:** claims e verify oficial verdes no HEAD entregue; o job `portabilidade-macos` prova o Git real no PR e a condução registra a evidência depois do merge.
- **Métricas de proteção:** `unknown` continua recusado; outras plataformas mantêm o ambiente atual; nenhuma variável `GIT_*` do cliente passa ao worker.

## Escopo e validação

- **Incluído:** ambiente mínimo em `core/src/mcp-git.ts`, reprodução hermética, documentação pública em PT-BR e inglês e passo focado no job `portabilidade-macos`.
- **Fora de escopo:** aceitar ou reclassificar `unknown`; trocar `/usr/bin/git`; herdar `GIT_*`; instalar helper; corrigir verify ou SHIP no macOS, acompanhados pela issue #366.
- **Entregáveis e critérios de aceite:** teste focado local prova a condição por plataforma e as rotas MCP; documentação registra o efeito sobre helper; o workflow guarda a prova real sem `continue-on-error`.
- **Piloto, medição e critérios de expansão/interrupção:** o job real em macOS roda no PR; depois do merge, a condução registra a evidência. Falha independente vira demanda separada e não amplia esta correção.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de bloqueio da fase GO; priorizada pela triagem da issue em 13/12/2026, sem pontuação numérica declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, verify, CHECK, prova no PR, SHIP e registro da evidência; sem promessa de data de publicação.
- **Dependências e bloqueios (ID, owner, próxima revisão):** issue #366 para verify e SHIP no macOS; mantenedores revisam a evidência registrada depois do merge.
- **Premissas / riscos / mitigação:** a camada embutida pode fornecer `credential.helper`; a referência pública exige helper no arquivo global do usuário. Sem `/proc`, a supervisão usa o ciclo de vida do `ChildProcess` e mantém `/proc/<pid>/stat` no Linux.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 omite a camada de sistema somente em `darwin`; D2 mantém a simulação numa porta interna de teste; D3 distingue a prova no PR do registro depois do merge; D4 torna portátil a identidade do worker. As decisões estão no ledger da thread.

## Estado com evidências

**Situação da versão, revisão de 21/12/2026:** a correção entrou na `main` pelo PR #377 e saiu na 0.6.27 (merge `f0a8318`). O deploy segue Não implantado.

Os testes focados locais e o verify oficial da thread ficaram verdes; nenhum resultado real em macOS é declarado nesta página.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-21 | mantenedores |
| Documentação | Rascunho | sem registro | 2026-12-21 | mantenedores |
| Código | Mesclado | commit `750f0d8` · PR #377 | 2026-12-21 | mantenedores |
| Testes | Aprovados | sem registro | 2026-12-21 | mantenedores |
| Deploy | Não implantado | sem registro | 2026-12-21 | mantenedores |
| Exposição | Flag desligada | sem registro | 2026-12-21 | mantenedores |
| Habilitação | Pendente | sem registro | 2026-12-21 | mantenedores |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: thread ork-issue373git; A: mantenedores; C: triagem da issue; I: usuários do MCP no macOS.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão da thread planeja e implementa no modo `#Auto`; decisões autônomas ficam no ledger e o CHECK independente revisa a entrega.
- **Próxima ação, responsável e prazo:** registrar a evidência do job `portabilidade-macos`; mantenedores; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-13 | Item criado com solução restrita a `darwin`, prova real no PR e registro depois do merge | issue #373 e comentário de triagem | sessões PLAN e GO no modo `#Auto`, com D1 a D4 no ledger |
| 2026-12-18 | Registro de que a entrega está só na main, sem versão publicada | `git tag --contains` sem tag v0.6; `git log v0.6.26..origin/main` | condução #Auto da thread `ork-roadmapesta2` |
| 2026-12-21 | Entrega entrou na main pelo PR #377 e saiu na 0.6.27 | PR #377 e seção 0.6.27 do CHANGELOG | versão 0.6.27 |
