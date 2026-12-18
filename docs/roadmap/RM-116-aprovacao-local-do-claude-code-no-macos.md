---
id: RM-116
tipo: roadmap
titulo: Aprovação local do Claude Code no macOS
categoria: melhoria
pai: RM-096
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
evidencias:
  codigo:
    commit: 6d69e8f
    pr: 349
sdlc:
  thread: ork-issue337hitl
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-116: Aprovação local do Claude Code no macOS

> **Em uma frase:** o canal local do Claude Code só aparece disponível depois de escrever e reler os mesmos bytes por um acesso relativo seguro que funciona sem `/proc/self/fd`.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** no macOS, o caminho local de aprovação dependia de `/proc/self/fd`, que não existe. Uma conexão MCP viva podia aparecer pronta sem provar escrita e releitura na pasta privada.
- **Evidências e fonte:** a suíte RM116, os mutantes M01 a M10, as claims da thread e o verify oficial no HEAD candidato são as fontes.
- **Objetivo/OKR:** manter o caminho Linux por descritor, oferecer fallback seguro no macOS e condicionar somente o canal `claude-code` à prova local real.
- **Hipótese:** um único módulo de acesso relativo validado e uma prova de bytes tornam a disponibilidade observável sem alterar o contrato de resposta.
- **Métrica principal / linha de base / meta / janela / fonte:** claims permanentes e verify oficial verdes no mesmo HEAD candidato. A base é 0.6.22.
- **Métricas de proteção:** link simbólico é recusado em toda plataforma; `codex` conserva a regra de conexão; a prova não cria pedido, resposta, ledger ou recibo oficial.

## Escopo e validação

- **Incluído:** acesso relativo validado, recibo local, artefatos MCP, prompt de telemetria, JUnit, prova de escrita e releitura, `ork_hitl_pending`, `ork doctor`, `doctor --json`, locale pt-BR e inglês, testes e mutantes.
- **Fora de escopo:** ampliar a prova para `codex`, alterar o transporte HITL, publicar, fazer push, abrir pull request, mesclar ou publicar pacote nesta thread.
- **Entregáveis e critérios de aceite:** Linux preserva o acesso por descritor; o fallback recusa link e troca de diretório; `claude-code` exige conexão e prova; falha publica código, detalhe e correção; doctor usa o mesmo resultado.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata segue somente com build, mutantes, verify oficial e CHECK verdes. Falha nova bloqueia o ciclo.

### Contrato operacional

1. A sonda escolhe acesso por descritor quando `/proc/self/fd/<fd>` está disponível.
2. Somente `ENOENT` e `ENOTDIR` selecionam o fallback por caminho validado.
3. O fallback confere cada componente sem link e compara dispositivo e inode antes e depois.
4. A prova cria um temporário exclusivo, escreve, sincroniza, relê, compara e remove em `finally`.
5. A oferta do Claude Code exige conexão viva e prova positiva. O Codex exige somente conexão.
6. Falha usa `hitl.canal.prova-local-falhou`, com detalhe e correção localizados.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção de issue de usuário, executada por tarefas atômicas no PLAN aprovado em 08/12/2026.
- **Horizonte / alvo / previsão / confiança / marcos:** saiu na 0.6.23. Marcos: módulo comum, consumidores, prova, superfícies, doctor, narrativa e mutantes.
- **Dependências e bloqueios (ID, owner, próxima revisão):** filha da [RM-096](RM-096-nucleo-portatil-no-macos.md); depende do verify oficial e do CHECK independente. Responsável: Manutenção do núcleo.
- **Premissas / riscos / mitigação:** a pasta privada pode ser criada sob demanda pelo doctor depois das sondas de ambiente; fora de projeto válido, o check declara que não mediu.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões D1 a D8 e A8 ficam no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

A implementação entrou na main pelo PR #349 e saiu na 0.6.23, com implantação em Produção: a tag `v0.6.23` contém o commit `6d69e8f` e a seção 0.6.23 do CHANGELOG cita a RM-116.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | sem registro | 2026-12-18 | Manutenção do núcleo |
| Documentação | Em revisão | sem registro | 2026-12-18 | Manutenção do núcleo |
| Código | Mesclado | commit `6d69e8f` · PR #349 | 2026-12-18 | Manutenção do núcleo |
| Testes | Em execução | sem registro | 2026-12-18 | Manutenção do núcleo |
| Deploy | Produção | sem registro | 2026-12-18 | Manutenção do núcleo |
| Exposição | Flag desligada | sem registro | 2026-12-18 | Manutenção do núcleo |
| Habilitação | Pendente | sem registro | 2026-12-18 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que aprovam pelo Claude Code.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN; o CHECK revisa o HEAD; o núcleo aplica os gates.
- **Próxima ação, responsável e prazo:** exposição e habilitação seguem pendentes; responsável: Manutenção do núcleo.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-08 | Item criado com estado prospectivo | GOAL, PLAN e commits atômicos da thread | condução #Auto da thread |
| 2026-12-18 | Deploy em Produção: o código saiu na 0.6.23 | `git tag --contains` do commit citado e seção do CHANGELOG da versão | condução #Auto da thread `ork-roadmapesta2` |
