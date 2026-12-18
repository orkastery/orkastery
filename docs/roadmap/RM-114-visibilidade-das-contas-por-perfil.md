---
id: RM-114
tipo: roadmap
titulo: Visibilidade das contas por perfil
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-18T10:00:00-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Produção
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue326ite3
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: b66fe452b5cfc45118adcf773fef856b3008d678
    pr: 344
---

# RM-114: Visibilidade das contas por perfil

> **Em uma frase:** `ork accounts check --detalhe` mostra as sessões vivas e as threads vinculadas de cada perfil sem expor credenciais ou diretórios de runtime.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz trabalho com mais de um perfil não tinha no comando de contas a relação entre cada perfil, suas sessões vivas e as threads vinculadas.
- **Evidências e fonte:** o inventário já usado por `ork sessions`, as claims da RM-114 e o verify oficial da thread são as fontes.
- **Objetivo/OKR:** tornar a carga de cada perfil explícita no texto e em um documento JSON aditivo.
- **Hipótese:** se a conferência de contas reutilizar o inventário de sessões e a visão compartilhada posterior à autenticação, então a pessoa identifica a carga sem consultar credenciais ou transcrições.
- **Métrica principal / linha de base / meta / janela / fonte:** claims permanentes e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** a saída sem `--detalhe` permanece compatível, o inventário parcial não afirma ausência e `turn_aborted` não aparece como sessão viva.

## Escopo e validação

- **Incluído:** `ork accounts check [<id>] --detalhe [--json]`, sessões vivas por perfil, threads vinculadas, completude do inventário e horários conhecidos ou desconhecidos.
- **Fora de escopo:** comando novo, consulta adicional ao runtime, leitura do ledger para descobrir horário de esgotamento, credenciais, diretórios e transcrições.
- **Entregáveis e critérios de aceite:** uma leitura do inventário por execução, texto bilíngue, um documento JSON no sucesso, erros no stderr e casos isolados com fontes falsas.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só segue com build, claims, mutantes, verify oficial e CHECK verdes.

Na versão 0.6.22, o horário de esgotamento permanece desconhecido porque o detalhe não lê eventos do ledger. O horário de volta usa `esgotadoAte` da visão compartilhada depois da autenticação ou `auth.cota.resetEm`.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.22, execução em cinco tarefas atômicas pelo PLAN aprovado da thread.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.22. Marcos: contrato e casos, ajuda e guias, referências, roadmap e mutantes, seguidos dos gates canônicos.
- **Dependências e bloqueios (ID, owner, próxima revisão):** a RM-115 também altera `accounts check`; a integração preserva flags e campos independentes e reexecuta o F2a.
- **Premissas / riscos / mitigação:** fonte parcial pode parecer perfil vazio; a apresentação declara inventário inconclusivo e preserva os itens conhecidos.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões D1 a D11 ficam no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

O item entrou na `main` pelo PR #344 e saiu na 0.6.22, com implantação em Produção: a tag `v0.6.22` contém o commit `b66fe45` e a seção 0.6.22 do CHANGELOG cita a RM-114.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `b66fe452b5cfc45118adcf773fef856b3008d678` · PR #344 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem perfis de runtime.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN; o CHECK revisa o HEAD e o núcleo aplica os gates.
- **Próxima ação, responsável e prazo:** preservar o registro de que a RM-114 saiu na 0.6.22; exposição e habilitação seguem pendentes; responsável: condução da versão.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-05 | Item criado com estado prospectivo da candidata | GOAL, PLAN e commits T1 a T3 da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.22 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
