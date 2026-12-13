---
id: RM-122
tipo: roadmap
titulo: Onboarding sem commit por máquina
categoria: iniciativa
pai: RM-015
features: [FEAT-023, FEAT-034]
owner: Julio
atualizado_em: 2026-12-13T03:25:22-03:00
estado:
  ciclo: Discovery
  documentacao: Rascunho
  codigo: Branch criada
  testes: Não iniciados
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: null
    pr: null
sdlc:
  thread: ork-abrirrm122em
  modo: "#Fast"
  fase: GO
  status: aberta
---

# RM-122: Onboarding sem commit por máquina

> **Em uma frase:** o builder roda `ork onboarding` numa máquina nova sem alterar nenhum arquivo versionado: preferências pessoais ficam na máquina e fatos do projeto ficam no repositório, sem depender do OrkMind.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Discovery | Branch criada | Não iniciados | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** builders de um projeto open source, como o próprio Orkastery, que trabalham em várias máquinas. Hoje o onboarding causa dois problemas:
  1. A etapa maestro grava as preferências pessoais (`owner.language`, `owner.timezone`, `owner.depth` e `owner.experience`) no `orkastery.yaml`. Esse manifesto é versionado e compartilhado por todos os builders. Quem configura uma máquina nova fica com o manifesto alterado e só tem duas saídas: commitar a própria preferência para todo o projeto ou descartá-la.
  2. As respostas que são fatos do projeto (produtos, topologia, arquitetura, skills e auditores) ficam só em `.orkastery/onboarding.json`, que é local e fora do git. Cada builder responde tudo de novo em cada máquina. O único caminho de compartilhamento é o `ork onboarding sync` para o OrkMind, que é funcionalidade de empresa ou time e não serve a um projeto open source sem time formal.
- **Evidências e fonte:**
  - Onboarding feito pelo dono em 13/12/2026 numa estação nova. Depois da etapa maestro, `git status` mostrou o `orkastery.yaml` alterado com o bloco `owner:`, e a alteração foi descartada.
  - Em `core/src/onboarding.ts`, `gravarEtapa` chama `prepararPreferencias` e grava no manifesto, sem camada local.
  - `git log -S 'owner:' -- orkastery.yaml` não encontra nenhum commit na `main`: nos outros ambientes, os builders também nunca versionaram essas preferências.
- **Objetivo/OKR:** configurar uma máquina para colaborar com um projeto deixa de exigir commit e deixa de exigir que o builder repita as respostas que o projeto já tem.
- **Hipótese:** se as preferências pessoais forem para uma camada local fora do git e os fatos do projeto forem para um arquivo versionado no repositório, então o onboarding de uma máquina nova termina com a árvore limpa e sem perguntas já respondidas, porque cada resposta passa a ficar onde é dono dela: a pessoa e a máquina, ou o projeto.
- **Métrica principal / linha de base / meta / janela / fonte:** arquivos versionados alterados por `ork onboarding set` numa máquina nova. Linha de base: 1 (`orkastery.yaml`). Meta: 0. Fonte: `git status --porcelain` depois do onboarding completo.
- **Métricas de proteção:**
  - Nenhum segredo vai para arquivo versionado. As etapas credenciais e bancos continuam aceitando só nomes de variáveis.
  - `ork doctor` continua mostrando a escolha efetiva e de onde ela vem.
  - O projeto que já declara `owner:` no manifesto continua funcionando sem migração manual.

## Escopo e validação

- **Incluído:**
  - Camada local das preferências pessoais, por máquina ou por pessoa (por exemplo em `~/.orkastery/`), com precedência sobre o manifesto e sobre a detecção do sistema.
  - Separação das 9 etapas entre resposta pessoal ou da máquina (maestro, credenciais, bancos, memoria) e fato do projeto (produtos, topologia, arquitetura, skills, auditores).
  - Lugar versionado para os fatos do projeto, lido por toda máquina. A gravação nesse lugar é decisão explícita do builder, como faz o `ork setup versionar` (I-52).
  - `ork doctor` sem pendência numa máquina nova quando o projeto já tem os fatos versionados.
- **Fora de escopo:**
  - Memória compartilhada por time ou empresa, que segue na [RM-121](RM-121-memoria-do-orkmind-compartilhada-por-time.md).
  - Mudança no `ork onboarding sync`, que continua como opção para empresas e times.
  - Transferência de credenciais.
- **Entregáveis e critérios de aceite:**
  - Dado um clone limpo, quando o builder responde as 9 etapas, então `git status --porcelain` sai vazio.
  - Dado um projeto com os fatos versionados, quando uma máquina nova roda `ork onboarding`, então só as etapas pessoais ou da máquina ficam pendentes.
  - Dado um manifesto com `owner:`, quando há preferência local, então a local vence e o `ork doctor` informa a origem.
- **Piloto, medição e critérios de expansão/interrupção:** piloto no próprio repositório do Orkastery, com as máquinas dos builders que colaboram. O item avança se a meta de 0 arquivos alterados se mantiver em todas elas.

### Perguntas do estudo

1. A preferência pessoal pertence à pessoa (vale em todo projeto) ou à pessoa dentro de um projeto? Qual chave identifica cada caso?
2. O `owner.timezone` do manifesto continua significando o fuso do dono do projeto ([FEAT-013](../produto/FEAT-013-horario-do-dono.md)), ou cada builder vê os horários no próprio fuso?
3. Qual arquivo versionado guarda os fatos do projeto, e qual é a relação dele com o limite de 16 KB do manifesto?
4. Como o `ork onboarding` trata o conflito entre um fato versionado e uma resposta local diferente?

### Relação com outros itens

- [RM-015](RM-015-onboarding-do-nucleo.md): criou a pauta de 9 etapas. Este item muda onde as respostas ficam, sem mudar a pauta.
- [RM-051](RM-051-pacote-de-experiencia.md) e [FEAT-034](../produto/FEAT-034-pacote-de-experiencia.md): definem as preferências `owner.*` que este item leva para a camada local.
- [RM-047](RM-047-fabrica-em-varias-maquinas.md): `setup sandbox` e `setup worktree` já guardam a confirmação por máquina fora do git. Este item usa o mesmo padrão.
- [RM-121](RM-121-memoria-do-orkmind-compartilhada-por-time.md): trata da memória compartilhada de empresas e times. O compartilhamento dos fatos do projeto open source não depende dela.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** fora da tabela de prioridade aprovada em 23/11/2026. O dono decide a posição depois do estudo.
- **Horizonte / alvo / previsão / confiança / marcos:** estudo primeiro, sem previsão de fatia.
- **Dependências e bloqueios (ID, owner, próxima revisão):** nenhuma dependência bloqueante. Owner: Julio. Revisão ao fim do estudo.
- **Premissas / riscos / mitigação:**
  - Um projeto que já versionou `owner:` pode mudar de comportamento. Mitigação: a camada local só vence quando existe.
  - Um fato do projeto pode receber o texto de um segredo. Mitigação: a validação das etapas sensíveis continua igual e a gravação versionada exige pedido explícito.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):**
  - O dono abriu o item em 13/12/2026.
  - O dono decidiu que o desenvolvimento do Orkastery é open source, não um time ou uma empresa. Por isso o `ork onboarding sync` para o OrkMind não é o caminho para compartilhar o onboarding entre os builders do projeto.

## Estado com evidências

O item está em Discovery. Nenhum código, teste ou workflow foi criado para ele.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Discovery | sem registro | 2026-12-13 | Julio |
| Documentação | Rascunho | sem registro | 2026-12-13 | Julio |
| Código | Branch criada | sem registro | 2026-12-13 | Julio |
| Testes | Não iniciados | sem registro | 2026-12-13 | Julio |
| Deploy | Não implantado | sem registro | 2026-12-13 | Julio |
| Exposição | Flag desligada | sem registro | 2026-12-13 | Julio |
| Habilitação | Pendente | sem registro | 2026-12-13 | Julio |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: futura thread do estudo; A: Julio; C: builders que colaboram com o Orkastery; I: projetos que usam o `ork`.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** o agente da thread ork-abrirrm122em, no modo #Fast, redigiu a página a pedido do dono, sem criar código nem fatia.
- **Próxima ação, responsável e prazo:** conduzir o estudo. Responsável: Julio. Sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-12-13 | Item criado em Discovery, começando por um estudo | Onboarding do dono numa estação nova alterou o `orkastery.yaml` versionado | Julio decidiu; o agente da thread ork-abrirrm122em redigiu a página |
