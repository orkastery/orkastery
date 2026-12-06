---
id: RM-112
tipo: roadmap
titulo: Parada de sessões Codex pelo Ork
categoria: melhoria
pai: null
features: []
owner: Manutenção do núcleo
atualizado_em: 2026-12-06T15:36:00-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Produção
  exposicao: Flag desligada
  habilitacao: Pendente
sdlc:
  thread: ork-issue326item
  modo: "#Auto"
  fase: MASTER
  status: fechada
evidencias:
  codigo:
    commit: e78aa3f
    pr: 341
---

# RM-112: Parada de sessões Codex pelo Ork

> **Em uma frase:** `ork sessions stop` interrompe um despacho Codex vinculado e registra a parada sem criar recuperação automática.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz uma thread precisava interromper um despacho Codex pelo mesmo comando usado para sessões `claude-bg`.
- **Evidências e fonte:** os casos RM112-STOP, o caso RM112-M10 e os mutantes da thread são as fontes de aceite.
- **Objetivo/OKR:** encerrar somente a sessão Codex com UUID completo, vínculo de despacho e controller comprovados.
- **Hipótese:** se o núcleo revalidar a identidade antes de `turn/interrupt`, a parada libera a condução sem confundir interrupção com falha do runtime.
- **Métrica principal / linha de base / meta / janela / fonte:** claims da RM-112 e verify oficial verdes no mesmo HEAD.
- **Métricas de proteção:** o caminho `claude-bg` permanece compatível, e a parada não registra retry nem assume a condução por outro canal.

## Escopo e validação

- **Incluído:** `ork sessions stop <UUID Codex> --por <responsavel> --motivo <razao> [--canal <canal>]`, confirmação `stopped`, auditoria no ledger e `turn_aborted` no rollout.
- **Fora de escopo:** retomar sessão órfã, substituir o despacho, descobrir sessão por nome ou processo, mudar logs ou attach.
- **Entregáveis e critérios de aceite:** vínculo único, controller e diretório conferidos; revalidação imediatamente anterior; parada confirmada; um `sessao_morta`; nenhuma tentativa automática.
- **Piloto, medição e critérios de expansão/interrupção:** falha de vínculo, identidade, controller ou confirmação recusa a parada sem escrita.

Toda sessão Codex cujo último turno esteja interrompido sai da listagem padrão. Um novo `task_started` torna a sessão listável novamente. Esse comportamento do inventário não retoma a sessão nem cria novo despacho.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** alvo 0.6.21, implementação em tarefas atômicas com claims reproduzíveis.
- **Horizonte / alvo / previsão / confiança / marcos:** publicada na 0.6.21. Marcos: roteamento, rollout, observador, documentação, narrativa integrada e mutantes.
- **Dependências e bloqueios (ID, owner, próxima revisão):** verify oficial e CHECK independente são gates obrigatórios.
- **Premissas / riscos / mitigação:** a identidade pode mudar entre leituras; uma segunda consulta fecha essa janela antes da interrupção.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** as decisões da RM-112 ficam no ledger e no PLAN da thread.

## Estado com evidências

A entrega está na `main` pelo PR #341 e foi publicada na 0.6.21, com implantação em Produção.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-06 | Manutenção do núcleo |
| Documentação | Em revisão | — | 2026-12-06 | Manutenção do núcleo |
| Código | Mesclado | commit `e78aa3f` · PR #341 | 2026-12-06 | Manutenção do núcleo |
| Testes | Em execução | — | 2026-12-06 | Manutenção do núcleo |
| Deploy | Produção | — | 2026-12-06 | Manutenção do núcleo |
| Exposição | Flag desligada | — | 2026-12-06 | Manutenção do núcleo |
| Habilitação | Pendente | — | 2026-12-06 | Manutenção do núcleo |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão GO; A: Manutenção do núcleo; C: CHECK independente; I: pessoas que conduzem sessões.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa o PLAN; o CHECK revisa o HEAD sem presumir aprovação humana.
- **Próxima ação, responsável e prazo:** preservar o registro de que a RM-112 foi publicada na 0.6.21; responsável: Manutenção do núcleo.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-05 | Item criado com o contrato do stop Codex | GOAL, PLAN e casos da thread | condução #Auto da thread |
