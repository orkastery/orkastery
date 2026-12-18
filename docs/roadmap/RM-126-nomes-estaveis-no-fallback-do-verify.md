---
id: RM-126
tipo: roadmap
titulo: Nomes estáveis no fallback do verify
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-18T10:06:55-03:00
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
    commit: 0bbbd77
    pr: null
sdlc:
  thread: ork-verifyvitest
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-126: Nomes estáveis no fallback do verify

> **Em uma frase:** o fallback textual conserva a identidade da mesma falha entre rodadas quando muda apenas a duração informada pelo runner.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quando o verify depende da saída textual de Jest ou Vitest, a duração final do runner pode entrar no nome do teste e fazer a mesma falha parecer uma regressão em outra rodada.
- **Evidências e fonte:** a reprodução da thread mostrou nomes diferentes para a mesma falha e duplicidade entre as linhas com glifo e `FAIL`. O caso focado RM-126 guarda a reprodução.
- **Objetivo/OKR:** manter a mesma identidade nominal quando somente a duração final muda e conservar o nome completo fornecido por `FAIL`.
- **Hipótese:** se o extrator remover a duração final apenas do glifo e consolidar sua reserva com a linha `FAIL`, a comparação exata reconhecerá a falha como pré-existente.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-126 e verify oficial verdes no mesmo HEAD candidato.
- **Métricas de proteção:** o teto permanece, glifo isolado continua sendo evidência, `FAIL` fica íntegro e JUnit conserva o contrato vigente.

## Escopo e validação

- **Incluído:** as rotas de análise textual por string e por fluxo, durações finais simples e entre parênteses, consolidação entre glifo e `FAIL`, cobertura do teto e documentação pública em pt-BR.
- **Fora de escopo:** comparação por semelhança, parser XML, nomes vindos de JUnit, TAP, política de regressão, relógio e limites do extrator.
- **Entregáveis e critérios de aceite:** o teste RM-126 prova as rotas de string e fluxo, o caso com uma falha a menos, o fallback de Jest e Vitest e a classificação sem regressão nominal; o teste RM-081 protege JUnit.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só avança com claims, build, verify oficial e CHECK verdes.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção do verify executada por tarefas atômicas no PLAN da thread, sem pontuação pública declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação, documentação, verify, CHECK e entrega pelos gates do núcleo, sem promessa de data de publicação.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial e CHECK da thread controlam o avanço da candidata.
- **Premissas / riscos / mitigação:** a linha `FAIL` traz a identidade completa no Vitest; o casamento exige o nome curto como sufixo delimitado e o teste cobre nomes iguais em caminhos completos distintos.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** a normalização fica restrita ao glifo, `FAIL` vence a reserva correspondente e o formato entre parênteses do Jest também é removido. As justificativas e a reversão estão registradas no ledger da thread.

## Estado com evidências

**Situação da versão, revisão de 18/12/2026:** a correção entrou na `main` pelo PR #379 (merge `87534dc`) depois da 0.6.26 e ainda não saiu em versão publicada. O deploy segue Não implantado.

O código está na branch candidata. Os testes focados passaram; o verify oficial, o CHECK, o merge,
o deploy e a publicação ainda não estão declarados.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `0bbbd77` | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Não implantado | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que usam o verify.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa no modo `#Auto`, registra decisões autônomas no ledger e entrega a candidata ao CHECK independente.
- **Próxima ação, responsável e prazo:** acompanhar a saída na próxima versão publicada; condução da versão; sem prazo público declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-14 | Item criado com normalização do glifo, precedência de `FAIL` e JUnit inalterado | reprodução e teste RM-126 | sessão GO no modo `#Auto` |
| 2026-12-18 | Registro de que a entrega está só na main, sem versão publicada | `git tag --contains` sem tag v0.6; `git log v0.6.26..origin/main` | condução #Auto da thread `ork-roadmapesta2` |
