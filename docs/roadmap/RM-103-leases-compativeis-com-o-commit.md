---
id: RM-103
tipo: roadmap
titulo: Leases compatíveis com o commit da própria thread
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-11-29T20:29:38-03:00
estado:
  ciclo: Em validação
  documentacao: Em revisão
  codigo: Mesclado
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: "7845380"
    pr: 316
sdlc:
  thread: ork-rm103leases
  modo: Fast
  fase: GO
  status: fechada
---

# RM-103: Leases compatíveis com o commit da própria thread

> **Em uma frase:** o commit pelo MCP ignora lease vencido e reconhece o lease da própria thread sem disputar com a proteção temporária que o próprio commit adquire.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em validação | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem conduz uma thread pelo MCP pode ter um commit autorizado recusado por um lease que já venceu ou por um lease do mesmo caminho que a própria thread tomou antes do GO.
- **Evidências e fonte:** achados da condução de 27/11/2026. Um lease de caminho vencido e tomável, pertencente a outra thread, barrou o commit de um CHANGELOG. Em outra entrega, `ork_git_commit` tentou adquirir seu lease temporário e devolveu `lease.busy` porque a condução já tinha adquirido o lease do mesmo caminho para a mesma thread, conforme o PLAN.
- **Objetivo/OKR:** preservar exclusão entre threads sem fazer a própria thread competir consigo nem tratar lease vencido como ativo.
- **Hipótese:** se validade e identidade da thread forem conferidas antes da aquisição temporária do commit, então o commit mantém a proteção concorrente e elimina recusas sem conflito real.
- **Métrica principal / linha de base / meta / janela / fonte:** commits MCP recusados por `lease.busy` sem conflito ativo de outra thread. A linha de base são os dois achados; a fonte será a suíte de leases e o ledger do commit.
- **Métricas de proteção:** lease ativo de outra thread continua bloqueando; nenhuma posse é transferida por inferência; a validade é conferida pelo relógio do núcleo.

## Escopo e validação

- **Incluído:** podar ou ignorar lease vencido antes do commit; reconhecer lease de caminho da mesma thread; tornar a aquisição temporária do commit compatível com posse prévia equivalente; orientar o PLAN a não pedir lease que `ork_git_commit` toma sozinho; manter causa tipada para conflito ativo de outra thread.
- **Fora de escopo:** dispensar lease ativo de outra thread; mudar famílias de lease sem relação com paths de commit; retirar claims, HEAD esperado ou guardas do commit MCP.
- **Entregáveis e critérios de aceite:** lease vencido não barra commit; lease do mesmo caminho e da mesma thread não barra o commit dessa thread quando cobre o prazo do lease temporário do commit; lease ativo de outra thread barra com causa tipada; PLAN não prescreve aquisição prévia do lease interno do commit; os casos têm prova hermética de concorrência e validade.
- **Piloto, medição e critérios de expansão/interrupção:** pilotar em commit comum e em commit do bundle. Interromper se a compatibilidade permitir que threads diferentes escrevam o mesmo caminho ao mesmo tempo.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** proposta originada nos achados de 27/11/2026; sem prioridade atribuída nesta thread.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação mesclada na `main` pelo PR #316 (merge `78453808`); a entrega sai na 0.6.15. Marcos cumpridos: reprodução, contrato de compatibilidade e prova concorrente. O piloto pelo MCP segue sem previsão.
- **Dependências e bloqueios (ID, owner, próxima revisão):** famílias `path:*`, `ork_git_commit`, validade dos leases e orientação de PLAN; owner: Condução do roadmap; revisão quando o item for priorizado.
- **Premissas / riscos / mitigação:** reentrada ampla pode esconder conflito entre sessões da mesma thread; a compatibilidade deve exigir thread, caminho, operação e posse equivalentes. Relógio divergente pode invalidar cedo ou tarde; a decisão usa a fonte temporal do núcleo e casos de fronteira na suíte.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** a sessão GO `ork-achadosdacon` separou o item da RM-101 porque o defeito atinge commits comuns e a orientação do PLAN, não apenas o bundle derivado. Decisão registrada no ledger da thread.

## Estado com evidências

A implementação, a suíte dedicada e as correções pedidas pelo CHECK independente foram mescladas na `main` pelo PR #316 (merge `78453808`), e a entrega sai na 0.6.15. O piloto pelo MCP, o deploy e a habilitação permanecem pendentes.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em validação | — | 2026-11-29 | Condução do roadmap |
| Documentação | Em revisão | — | 2026-11-29 | Condução do roadmap |
| Código | Mesclado | commit `7845380` · PR #316 | 2026-11-29 | Condução do roadmap |
| Testes | Em execução | — | 2026-11-29 | Condução do roadmap |
| Deploy | Não implantado | — | 2026-11-29 | Condução do roadmap |
| Exposição | Flag desligada | — | 2026-11-29 | Condução do roadmap |
| Habilitação | Pendente | — | 2026-11-29 | Condução do roadmap |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futura thread do item; A: Condução do roadmap; C: manutenção de leases, MCP e Git; I: builders que fecham GO pelo MCP.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementou a compatibilidade e registrou a decisão autônoma no ledger; a validação independente veio depois do GO e pediu as correções registradas no histórico.
- **Próxima ação, responsável e prazo:** publicar a 0.6.15 e pilotar o commit comum e o do bundle pelo MCP; responsável: Condução do roadmap; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-11-27 | Item criado em Discovery | Leases vencido e da própria thread bloquearam commits MCP sem conflito ativo de outra thread | sessão GO `ork-achadosdacon` (#Fast) |
| 2026-11-29 | Implementação e prova dedicadas registradas na branch | Validade, posse própria, conflito alheio, orientação do PLAN e bundle de CI cobertos pela thread | sessão GO `ork-rm103leases` (#Fast) |
| 2026-11-29 | Correções do CHECK independente registradas na branch | O CHECK pediu mudança porque a posse própria reaproveitada podia vencer no meio do commit; ela agora precisa cobrir o prazo do lease temporário, com dois commits intercalados na suíte e mutantes das correções | sessão GO `ork-rm103leases` (#Fast) |
| 2026-11-29 | Implementação mesclada na `main` e incluída na 0.6.15 | PR #316, merge `78453808`; seção 0.6.15 do CHANGELOG | thread `ork-rm103leases` na entrega; thread `ork-versao06152` na versão |
