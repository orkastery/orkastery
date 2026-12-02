---
id: RM-101
tipo: roadmap
titulo: Commit do bundle de CI pelo MCP
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-12-02T09:43:28+00:00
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
    commit: 9f6560d7
    pr: 324
    anteriores: "59bab85 (PR #312)"
sdlc:
  thread: ork-rm101pendaut
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-101 — Commit do bundle de CI pelo MCP

> **Em uma frase:** a sessão registra pelo MCP o bundle de CI produzido pelo verify verde, sem claim artificial nem commit feito fora do núcleo.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Produção | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** sessões de GO que usam o transporte MCP conseguem gerar o bundle oficial de CI, mas não conseguem registrá-lo pelo mesmo transporte. O caminho oficial fica incompleto e incentiva commit por fora do núcleo ou uma claim sem significado.
- **Evidências e fonte:** achado da condução de 25 e 26/11/2026. O `ork_git_commit` recusou `.ork-ci/<thread>.json` com `mcp.git.claim.missing`, e a condução precisou commitar o bundle por fora em mais de uma thread. Esta mesma thread reproduziu a recusa em 26/11/2026, e a condução commitou o bundle.
  - Em 27/11/2026, a revisão da entrega encontrou quatro sobras: a retirada de claim depois do verify não tinha prova na suíte; a resposta de commit podia trazer `commit=null`; uma falha de rollback não deixava registro no ledger; e a página não dizia que a derivação cobre ids e comandos das claims ativas. No piloto, retirar claim depois do verify precisa exigir uma nova rodada.
- **Objetivo/OKR:** fechar o GO pelo transporte autorizado, mantendo o bundle derivado ligado à rodada verde, ao HEAD e à thread que o produziu.
- **Hipótese:** se o núcleo reconhecer o bundle como artefato derivado com recibo próprio, então o MCP poderá commitá-lo sem claim artificial, enquanto arquivos comuns continuam exigindo claims.
- **Métrica principal / linha de base / meta / janela / fonte:** proporção de bundles preparados pelo caminho oficial que chegam ao commit pelo MCP sem desvio de transporte. A linha de base é o achado da condução de 25 a 27/11 e da thread `ork-achadosdacon`, em que o bundle foi preparado ou commitado por fora. A meta é que, em toda thread conduzida pelo MCP depois da versão publicada com `ork_ci_prepare`, o bundle saia da ferramenta e entre pelo `ork_git_commit`, sem claim artificial nem commit do bundle pela condução. A janela vai da publicação da versão com a ferramenta até a revisão de habilitação da RM-101. A fonte é o ledger de cada thread: `ci_bundle_prepared` com `origem: "mcp.ci"`, seguido de `mcp_git_committed` com artefato derivado do mesmo `sha256`.
- **Métricas de proteção:** nenhum arquivo comum perde a exigência de claim; bundle de outra thread, de outro HEAD ou de verify não verde é recusado; o conteúdo gerado não vira prova de si mesmo.

## Escopo e validação

- **Incluído:** recibo do `ork ci prepare`; vínculo entre bundle, thread, HEAD e rodada verde; exceção estreita no `ork_git_commit` para o bundle derivado; commit com HEAD esperado; resposta tipada para bundle ausente, alterado, obsoleto ou de outra thread.
- **Fora de escopo:** dispensar claims de arquivos de produto ou documentação; aceitar bundle editado pela sessão; commitar por shell; executar o CI; autorizar SHIP, push, PR ou merge.
- **Entregáveis e critérios de aceite:** depois do verify verde, `ork ci prepare <thread>` gera o bundle e o `ork_git_commit` o registra no HEAD esperado sem claim artificial; mudança no bundle, na rodada, na thread ou no HEAD recusa antes do commit; os demais paths continuam recusados sem claim; o recibo do commit identifica o artefato derivado sem declarar que ele verificou a si mesmo.
- **Comportamento dos caminhos:** qualquer `.ork-ci/*.json` que não seja o bundle da própria thread é recusado, mesmo com claim, inclusive `.ork-ci/bundle.json`; bundle alterado é recusado mesmo com claim no próprio caminho; a remoção de um bundle rastreado também é recusada como `bundle.missing`. O bundle derivado ocupa um commit exclusivo.
- **Piloto, medição e critérios de expansão/interrupção:** o piloto pelo MCP continua pendente até esta mudança estar no núcleo usado pela condução. Expandir quando uma thread posterior preparar e registrar o bundle pelo caminho oficial. Interromper se um arquivo arbitrário puder usar o recibo, se um bundle obsoleto for aceito ou se o objeto commitado divergir dos bytes conferidos.

### Pendências de 27/11/2026, entregues

- **Incluído:** provar na suíte que a derivação cobre os ids e comandos das claims ativas; invalidar a rodada quando uma claim for retirada depois do verify; exigir novo verify antes de preparar ou commitar o bundle; devolver o commit efetivo no sucesso; registrar no ledger qualquer `rollback.failed` com causa e estado observável.
- **Critérios de aceite:** retirar claim depois do verify impede o piloto de reutilizar a rodada; a suíte reproduz essa recusa; sucesso nunca responde `commit=null`; falha de rollback deixa evento tipado no ledger; a documentação pública usa a expressão "ids e comandos das claims ativas".

### Preparo do bundle pelo MCP

O `ork_ci_prepare` prepara o mesmo bundle do CLI num worker do servidor e permite
fechar o GO quando o sandbox devolve `EROFS` para a raiz do projeto. A ferramenta
também evita que o commit chegue a `mcp.git.bundle.receipt.missing` por não haver
transporte autorizado para o preparo. Entrada, resposta, recusas e fronteiras de
escrita estão no [contrato do preparo pelo MCP](../referencia/contratos/ci-prepare-mcp.md).

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** proposta originada na condução da versão 0.6.11; sem prioridade atribuída nesta thread. O roadmap decide a posição antes de abrir trabalho.
- **Horizonte / alvo / previsão / confiança / marcos:** implementação mesclada na `main` pelo PR #312 (merge `59bab850`) e publicada na 0.6.13, no npm. O piloto funcional pelo MCP e a habilitação continuam pendentes.
- **Dependências e bloqueios (ID, owner, próxima revisão):** contrato do bundle de CI, `ork ci prepare`, `ork_git_commit`, claims e verify; owner: Condução do roadmap; revisão quando o roadmap priorizar o item.
- **Premissas / riscos / mitigação:** o ledger, as claims, o índice, o gitdir e o marcador `.git` da worktree ficam fora do alcance de escrita da sessão. Essa fronteira sustenta o recibo de preparo. A exceção fica limitada ao path calculado, ao hash das claims ativas no commit, aos bytes produzidos e ao oid Git correspondente. O índice e o objeto commitado são conferidos. Uma rodada obsoleta, claims alteradas após a rodada, um recibo forjado fora dessa fronteira ou uma conversão de conteúdo são recusados.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** a sessão GO `ork-achados0611` separou o achado em item próprio porque o bundle é artefato derivado do fechamento, não uma alegação de produto. A decisão está registrada no ledger da thread.
- **Continuação futura:**
  1. fazer a descrição pública do `ork_git_commit` e os prompts de fase citarem o bundle derivado e o `ork_ci_prepare`;
  2. derivar a chave do recibo do verify das claims executadas na rodada;
  3. registrar evento próprio quando a limpeza do índice falhar antes do commit pelo MCP;
  4. incluir `mcp_git_rollback_failed` no catálogo de eventos e na classificação do fluxo;
  5. executar o piloto funcional e medir a janela depois da primeira versão publicada com a ferramenta;
  6. atualizar as skills e os agentes do GO, nas duas línguas, para citar o `ork_ci_prepare`.

## Estado com evidências

Na thread `ork-rm101pendaut`, a derivação do bundle e o recibo de preparo passam a cobrir os ids e comandos das claims ativas: o `ork ci prepare`, o `ork_ci_prepare` e o `ork_git_commit` usam a mesma regra da rodada vigente. A suíte `rm101-pendencias` reproduz a retirada depois do verify, a aceitação do commit no sucesso e o evento da falha ao desfazer; a suíte `rm101-ci-prepare-mcp` chama a ferramenta pelo cliente MCP para provar os mesmos bytes e os campos do recibo do CLI, as recusas por rodada ausente, HEAD divergente e claim retirada sem gravar, e a escrita portátil só dentro da worktree. A entrega foi mesclada na `main` pelo PR #324 e publicada na 0.6.16. Habilitação e piloto continuam pendentes.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-02 | Condução do roadmap |
| Documentação | Em revisão | — | 2026-12-02 | Condução do roadmap |
| Código | Mesclado | commit `9f6560d7` · PR #324 · anteriores: 59bab85 (PR #312) | 2026-12-02 | Condução do roadmap |
| Testes | Em execução | — | 2026-12-02 | Condução do roadmap |
| Deploy | Produção | — | 2026-12-02 | Condução do roadmap |
| Exposição | Flag desligada | — | 2026-12-02 | Condução do roadmap |
| Habilitação | Pendente | — | 2026-12-02 | Condução do roadmap |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futura thread do item; A: condução do roadmap; C: manutenção de claims, verify, CI e MCP; I: builders que fecham GO pelo transporte MCP.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa a fatia em modo Fast e registra as decisões autônomas no ledger. O histórico identifica separadamente as correções posteriores ao CHECK independente.
- **Próxima ação, responsável e prazo:** executar o piloto funcional pelo MCP na primeira versão publicada com o `ork_ci_prepare`; responsável: condução do roadmap; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-11-26 | Proposta registrada em Discovery | Achado da condução de 25 e 26/11/2026: o bundle oficial foi recusado pelo MCP com `mcp.git.claim.missing` | sessão GO `ork-achados0611` (#Fast) |
| 2026-11-27 | Implementação iniciada na thread `ork-rm101bundled` | Contrato de derivação, guarda estreita do commit MCP e suíte dedicada na branch da thread | sessão GO (#Fast) |
| 2026-11-27 | Correção após o primeiro CHECK independente | Commit preso ao oid conferido, limpeza do índice, hash das claims e casos de ataque incorporados à suíte | sessão GO (#Fast) |
| 2026-11-27 | Implementação mesclada na `main` e publicada na 0.6.13, no npm | PR #312, merge `59bab850`; seção 0.6.13 do CHANGELOG | thread `ork-rm101bundled` na entrega; thread `ork-versao0613` na versão |
| 2026-11-27 | Pendências do piloto registradas no escopo | Revisão da RM-101 encontrou retirada posterior ao verify sem prova, `commit=null`, rollback sem ledger e descrição incompleta da derivação | sessão GO `ork-achadosdacon` (#Fast) |
| 2026-11-29 | Pendências de 27/11 entregues e preparo do bundle pelo MCP | Regra da rodada vigente no preparo e no commit, commit efetivo, evento da falha ao desfazer e a ferramenta `ork_ci_prepare`, na thread `ork-rm101pendaut` | sessão GO `ork-rm101pendaut` (#Auto) |
