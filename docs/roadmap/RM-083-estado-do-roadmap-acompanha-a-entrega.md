---
id: RM-083
tipo: roadmap
titulo: Estado do roadmap acompanha a entrega
categoria: iniciativa
pai: null
features: [FEAT-018]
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
    commit: b5930d3
    pr: 318
    anteriores: b5930d3
sdlc:
  thread: ork-rm083estado
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-083: Estado do roadmap acompanha a entrega

> **Em uma frase:** o próprio PR de entrega prepara o estado pós-merge da página e do índice, para que a `main` não dependa de um PR posterior de sincronização.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** quem entrega um item pelo fluxo oficial pode deixar a documentação da `main` incompatível com o merge, mesmo quando código e CI terminaram corretamente.
- **Evidências e fonte:** em 07/11/2026, depois do merge da [RM-079](RM-079-claims-que-a-correcao-passa.md), o CI da `main` reprovou porque a página ainda dizia que a branch havia sido criada. A correção exigiu outro PR com `ork docs sincronizar --escrever --so RM-079`. O bloco de estado, o índice e `sdlc` ficaram atrás da entrega.
  - Em 27/11/2026, depois dos merges das RM-101 e RM-102, o check de documentação da `main` reprovou até o PR de versão sincronizar as duas páginas.
- **Objetivo/OKR:** a `main` já recebe a página e o índice coerentes com a entrega no mesmo merge.
- **Hipótese:** se o PR transportar e validar o estado prospectivo que passa a ser verdadeiro no merge, então a documentação fica correta quando o commit entra na base, sem uma segunda mudança manual.
- **Métrica principal / linha de base / meta / janela / fonte:** merges de item que deixam `docs verificar` vermelho por atraso de estado. Linha de base: o caso da RM-079. Meta: zero. Janela: por merge. Fonte: CI da base e recibo de `ship registrar-pr`.
- **Métricas de proteção:** nenhum item é marcado como mesclado sem o commit da entrega; merge recusado ou abandonado não altera a `main`; o histórico continua distinguindo entrega, registro e encerramento.

## Escopo e validação

- **Incluído:**
  - o próprio PR de entrega leva o frontmatter, o bloco de estado e o índice no estado que passa a valer quando seu HEAD entra na base;
  - `docs verificar --pr` reconhece o estado prospectivo, confere o commit da entrega e reprova incoerência interna antes do merge;
  - depois do merge, `docs verificar` confere o mesmo conteúdo contra a base sem exigir `ork docs sincronizar --escrever` em outro PR;
  - `sdlc` registra a fase e o status da entrega no próprio PR; `ship registrar-pr` registra o fato do merge no ledger, e MASTER não é usado para reparar a página;
  - o índice é gerado no PR a partir do frontmatter prospectivo e chega coerente à base;
  - merge feito fora do `ork`, mas pelo PR que passou pelo mesmo contrato, conserva o estado correto; merge direto ou PR que contorne o contrato gera divergência tipada no CI e no status da thread, sem inferir entrega nem reescrever histórico em silêncio;
  - a recuperação de merge que contornou o contrato é uma operação explícita de registro e sincronização pelo núcleo, sem exigir que a pessoa monte um PR manual de documentação;
  - paridade entre pt-BR e inglês em toda mensagem que tenha os dois idiomas.
- **Fora de escopo:** marcar entrega antes de existir commit candidato, alterar o estado de itens sem relação com o PR, fechar MASTER durante o merge ou aceitar CI vermelho na base.
- **Entregáveis e critérios de aceite:**
  - o PR de uma entrega contém página, bloco de estado, `sdlc` e índice coerentes com seu estado pós-merge;
  - o merge deixa `node core/dist/index.js docs verificar` verde na base sem PR manual de sincronização;
  - PR fechado sem merge não muda a base nem produz estado de entrega;
  - `ship registrar-pr` registra um merge já refletido na página, sem criar correção documental separada;
  - merge fora do `ork` que passou pelo contrato do PR permanece verde; bypass do contrato é identificado por causa tipada e não vira entrega por inferência;
  - um mutante por transição de estado e por índice morre.
- **Piloto, medição e critérios de expansão/interrupção:** piloto numa entrega de item do roadmap; interromper se o estado prospectivo puder chegar à base sem o commit correspondente ou se um PR não mesclado alterar a fonte canônica.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** elevada pelo dono em 23/11/2026; o PR de entrega precisa transportar o estado pós-merge antes das novas frentes ampliarem o número de entregas relacionadas.
- **Horizonte / alvo / previsão / confiança / marcos:** frente C; primeiro o contrato prospectivo no PR, depois o caminho tipado para merge que contorne o fluxo. A RM-071 fornecerá a faixa de prazo quando houver amostra suficiente.
- **Dependências e bloqueios (ID, owner, próxima revisão):** `docs verificar --pr`, `docs sincronizar`, `ship registrar-pr` e o contrato do índice; owner: Julio; próxima revisão no planejamento da fatia.
- **Premissas / riscos / mitigação:** o estado prospectivo pode parecer verdadeiro antes do merge quando lido na branch; mitigação: o verificador distingue candidata e base e exige o commit candidato. Um merge que contorne CI pode deixar a base divergente; mitigação: causa tipada e recuperação pelo núcleo, nunca inferência silenciosa.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):**
  1. Corrigir no MASTER: tarde demais para o CI da base e exige nova mudança depois do merge.
  2. Corrigir em `ship registrar-pr`: o merge já deixou a base divergente.
  3. Levar o estado prospectivo no próprio PR e usar `ship registrar-pr` só para registrar o fato (recomendada).
- **Fatias:** F1, o PR de entrega leva o estado pós-merge e o verificador separa candidata e base, implementada pela thread `ork-rm083estado`; F2, o caminho tipado para o merge que contorna o contrato (item futuro 1).
- **Itens futuros:**
  1. Merge que contorna o contrato: divergência tipada no status da thread e no `registrar-pr` quando a base recebe o estado sem o commit candidato, ou o merge sem o estado, e recuperação explícita de registro e sincronização pelo núcleo, sem PR manual de docs.
  2. O fecho do GO e a skill do GO nomeiam o passo do estado pós-merge antes do verify final.
  3. O vínculo de `sdlc.thread` a partir da thread aberta com `--roadmap`, para o item sem vínculo também receber o estado.
  4. O número do PR na página sem PR de docs.
  5. Depois do MASTER, o `ork docs sincronizar` fora da worktree propõe `sdlc.fase` e `sdlc.status` da thread fechada; falta decidir se a página guarda o estado da entrega ou o do encerramento.
  6. O comentário do passo de paridade do workflow de CI ainda diz que o índice divergente só avisa no PR; o índice reprova nos dois modos.

## Estado com evidências

A F1 foi mesclada na `main` pelo PR #318 e sai na 0.6.16.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-11-30 | Julio |
| Documentação | Em revisão | — | 2026-11-30 | Julio |
| Código | Mesclado | commit `b5930d3` · PR #318 · anteriores: b5930d3 | 2026-11-30 | Julio |
| Testes | Em execução | — | 2026-11-30 | Julio |
| Deploy | Não implantado | — | 2026-11-30 | Julio |
| Exposição | Flag desligada | — | 2026-11-30 | Julio |
| Habilitação | Pendente | — | 2026-11-30 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: a sessão condutora da thread que pegar o item; A: Julio; C: a definir; I: a definir.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** item aberto pela condução a pedido do builder; revisor humano: Julio.
- **Próxima ação, responsável e prazo:** CHECK independente da F1 e SHIP com merge por commit de merge, sem squash nem rebase; depois, a F2; responsável: a condução da thread.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-11-07 | Item criado em Discovery | CI da `main` reprovou após a RM-079 até um PR separado executar a sincronização documental | Builder (pedido de 07/11/2026) |
| 2026-11-23 | prioridade elevada | Realinhamento aprovado pelo dono exige que o próprio PR leve o estado pós-merge | Julio |
| 2026-11-27 | Evidência ampliada com duas entregas que deixaram a página atrasada após o merge | RM-101 e RM-102 só voltaram a deixar a documentação da base verde quando o PR de versão sincronizou as páginas | sessão GO `ork-achadosdacon` (#Fast) |
| 2026-11-29 | F1 em desenvolvimento: o PR de entrega leva o estado pós-merge, e o verificador separa candidata e base | GOAL, PLAN e CHECK do PLAN da thread `ork-rm083estado`; claims C1 a C7 | sessão GO da thread `ork-rm083estado` (#Auto) |
