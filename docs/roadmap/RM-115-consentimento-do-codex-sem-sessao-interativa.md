---
id: RM-115
tipo: roadmap
titulo: Consentimento do Codex sem sessão interativa
categoria: melhoria
pai: null
features: [FEAT-008, FEAT-020]
owner: Manutenção do núcleo
atualizado_em: 2026-12-06T01:20:00-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue326ite4
  modo: "#Auto"
  fase: GO
  status: aberta
evidencias:
  codigo:
    commit: 9a00867390d3a71d703bf181e464d70b0c564be2
    pr: null
---

# RM-115: Consentimento do Codex sem sessão interativa

> **Em uma frase:** um perfil Codex ativo pode confiar explicitamente na raiz pedida e `accounts check` informa a prontidão por perfil sem abrir sessão nem ler credencial.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** o Codex exigia consentimento interativo para carregar a configuração MCP versionada do projeto, e a conferência de contas não mostrava se cada perfil estava pronto para o projeto atual.
- **Evidências e fonte:** os casos RM115, as claims da thread e o verify oficial no HEAD candidato são as fontes.
- **Objetivo/OKR:** permitir o opt-in explícito de um perfil Codex e apresentar autenticação, adaptador, MCP, consentimento e prontidão por perfil.
- **Hipótese:** confiança explícita e saída informativa permitem preparar o perfil sem ampliar a leitura para autenticação, sessão ou credencial.
- **Métrica principal / linha de base / meta / janela / fonte:** claims permanentes e verify oficial verdes no mesmo HEAD da candidata.
- **Métricas de proteção:** o perfil não ganha transporte MCP novo, valores preservados não aparecem na saída e a prontidão não altera o código de saída de `accounts check`.

## Escopo e validação

- **Incluído:** `ork mcp install --project RAIZ --host codex --perfil ID --atualizar`, confiança explícita da raiz, backup adjacente, tratamento de override existente e prontidão textual e JSON por perfil.
- **Fora de escopo:** login, sessão interativa, migração de credencial, criação de `mcp_servers.orkastery` no perfil, confiança herdada somente de raiz Git externa, retry e autorização de ferramenta.
- **Entregáveis e critérios de aceite:** mutação segura do `config.toml`, flags bilíngues, retratos dirigidos, referências e guias em paridade, casos isolados e mutantes M01 a M09.
- **Piloto, medição e critérios de expansão/interrupção:** a candidata só segue com build, claims, mutantes, verify oficial e CHECK verdes.

O opt-in grava somente `trust_level = "trusted"` para a raiz explícita. Se um override `orkastery` existente usa `command` e está desativado, o comando ativa somente `enabled` e avisa o alcance fora do projeto. Override com `url` ou sem `command` compatível recusa antes da confiança. A confiança torna aplicável a camada `.codex/` inteira, e a saída nomeia outros MCPs e hooks sem mostrar valores.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.22, execução por tarefas atômicas no PLAN aprovado da thread.
- **Horizonte / alvo / previsão / confiança / marcos:** mutação e CLI, prontidão, retratos, referências, guias e narrativa, seguidos dos gates canônicos.
- **Dependências e bloqueios (ID, owner, próxima revisão):** a RM-114 também altera `accounts check`; flags e campos permanecem independentes e as duas suítes são reexecutadas.
- **Premissas / riscos / mitigação:** uma confiança herdada poderia ser interpretada como consentimento da raiz; o leitor exige a entrada explícita exata e a documentação declara o limite.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões D1 a D14 ficam no GOAL, no PLAN e no ledger da thread.

## Estado com evidências

O estado é prospectivo para a candidata da thread. `Mesclado` identifica o commit da própria branch exigido pelo PR e não afirma publicação, deploy ou entrada na `main`.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-06 | Manutenção do núcleo |
| Documentação | Em revisão | — | 2026-12-06 | Manutenção do núcleo |
| Código | Mesclado | commit `9a00867390d3a71d703bf181e464d70b0c564be2` | 2026-12-06 | Manutenção do núcleo |
| Testes | Em execução | — | 2026-12-06 | Manutenção do núcleo |
| Deploy | Não implantado | — | 2026-12-06 | Manutenção do núcleo |
| Exposição | Flag desligada | — | 2026-12-06 | Manutenção do núcleo |
| Habilitação | Pendente | — | 2026-12-06 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que usam perfis Codex.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN; o CHECK revisa o HEAD e o núcleo aplica os gates.
- **Próxima ação, responsável e prazo:** concluir os gates da candidata antes do corte da versão; responsável: condução da thread.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-06 | Item criado com estado prospectivo da candidata | GOAL, PLAN e commits atômicos da thread | condução #Auto da thread |
