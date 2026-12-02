---
id: RM-105
tipo: roadmap
titulo: Limpeza de diretórios temporários do verify, do scan e dos testes
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-12-02T09:44:18+00:00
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
    commit: ee16cdb
    pr: 327
sdlc:
  thread: ork-rm105tempora
  modo: "#Auto"
  fase: MASTER
  status: fechada
---

# RM-105: Limpeza de diretórios temporários do verify, do scan e dos testes

> **Em uma frase:** no Linux, cada diretório temporário da rodada tem proprietário supervisionado; sem identidade de processo, o próprio processo faz o fechamento local antes de declarar sucesso.

<!-- ork-docs:relance:inicio -->

| Ciclo do item | Código | Testes | Deploy | Exposição |
| --- | --- | --- | --- | --- |
| Em desenvolvimento | Mesclado | Em execução | Não implantado | Flag desligada |

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Público e problema/oportunidade:** verify, security scan e testes criavam diretórios temporários por caminhos diferentes. Falha durante a aquisição, exceção e interrupção podiam deixar recursos sem proprietário ou sem fechamento verificável.
- **Evidências e fonte:** inspeção somente leitura encontrou sobras com prefixos do verify, do relatório do CHECK, da suíte e da forja. A leitura do código identificou janelas entre criação e registro no verify sandbox, no guard do security scan e nos apoios da suíte.
- **Objetivo/OKR:** no Linux, todo recurso temporário da fatia atual é registrado antes da criação, persiste o diagnóstico necessário antes da remoção e só é removido depois do término dos consumidores e da conferência de identidade. Sem identidade de processo, o fechamento é local e não cria registro nem reaper.
- **Hipótese:** se aquisição, consumidores e fechamento usam a mesma regra de propriedade na plataforma disponível, então conclusão e falha convergem para um fechamento verificável, com recuperação da interrupção no modo supervisionado.
- **Métrica principal / linha de base / meta / janela / fonte:** a linha de base são as sobras reproduzidas antes da implementação. A meta é o verify oficial verde com os testes nomeados e os mutantes de C1 a C13 mortos. A fonte é o recibo do verify da thread.
- **Métricas de proteção:** nenhum caminho ligado por símbolo é seguido; nenhum consumidor vivo perde seu diretório; diagnóstico necessário sai do temporário antes da limpeza; o doctor somente observa e avisa.

## Escopo e validação

- **Incluído:** proprietário supervisionado no Linux; fechamento local quando a identidade de processo está indisponível; temporários do verify, do sandbox, do relatório Agile e do security scan; fixtures e roteiros da suíte; prova isolada por prefixos; medição de inodes e espaço no doctor; documentação e changelog.
- **Fora de escopo:** apagar sobras antigas; criar área temporária gerenciada para sessões de revisão; mudar retenção da RM-080; corrigir os defeitos futuros registrados na RM-037 e na RM-092.
- **Entregáveis e critérios de aceite:** no Linux, conclusão, falha e interrupção removem os recursos próprios depois do uso. Sem identidade de processo, conclusão e falha fecham localmente, mas a interrupção não é recuperada. Aquisição parcial é compensada; diagnóstico persiste antes da remoção; o doctor avisa no limite configurado ou abaixo dele; os testes focados, a documentação e o verify oficial passam.
- **Piloto, medição e critérios de expansão/interrupção:** a fatia atual cobre somente recursos adquiridos pelo núcleo e pela suíte. Qualquer remoção histórica ou acesso de sessão exige nova fatia com seleção e permissões próprias.

### Comportamento por plataforma

No Linux, a identidade do processo proprietário fica no registro e o reaper conclui a limpeza depois do término do proprietário e dos consumidores. O caminho supervisionado continua sendo usado pelo verify, pelo security scan e pelo worker do SHIP.

Sem identidade de processo, como no macOS, o próprio processo adquire e fecha o diretório localmente, sem registro e sem reaper. Um consumidor pendente impede a remoção até o evento terminal. Se o proprietário for interrompido antes do fechamento, não há recuperação posterior desse diretório.

### Doctor e configuração privada

O doctor mede o sistema de arquivos do diretório temporário efetivo. Espaço usa blocos disponíveis ao processo. Inodes usam a quantidade livre informada pelo sistema. As métricas são independentes.

Os limites privados ficam em `maquina.json`, no objeto opcional `temporarios`:

- `inodesLivresMinimoPct`: padrão de 20% quando ausente;
- `espacoLivreMinimoPct`: padrão de 20% quando ausente.

Valor inválido avisa com `temporario.configuracao-invalida` e usa o padrão. Inodes ou espaço no limite ou abaixo dele avisam com `temporario.inodes-baixos` e `temporario.espaco-baixo`. Métrica indisponível tem causa própria. O texto fica em `Check.detalhe`; nenhum campo novo entra em `Check` ou em `ork.doctor/v1`.

Esta fatia não cria comando de configuração. `ork setup temporarios` permanece proposta futura. O doctor não chama limpeza e não altera entradas existentes.

### Fatias futuras

F2 tratará a limpeza segura de sobras antigas. A inspeção será o padrão. Uma remoção exigirá confirmação explícita, filho direto da raiz temporária, diretório comum sem link simbólico, proprietário igual ao usuário efetivo, prefixo permitido, idade mínima, identidade reconferida e ausência de processo vivo usando o caminho.

F3 tratará a área temporária gerenciada das sessões de revisão. O núcleo criará a área vinculada ao despacho, concederá acesso exato ao runtime, moverá o diagnóstico persistente e fechará a área somente depois de provar que nenhum processo a usa.

### Itens futuros preservados pelo CHECK

- O apoio comum da suíte ainda usa limpeza manual sem registro supervisionado.
- O reaper ainda pode ser encerrado pelo namespace de PID do sandbox do Codex.
- Verify e SHIP ainda mantêm um processo por temporário para observar o ciclo de vida.
- `security-scan-agil.test.js` ainda pode deixar sobras de `ork-test-fake-docker-*` e `ork-test-scan-agil-cache-*`.
- A espera por membro vivo ainda não tem prova determinística que preserve a saída até o término observado do membro.
- Um membro em estado D mantém o fechamento e o reaper em espera até o prazo externo.
- O lado que preserva o TMPDIR do worker do SHIP, quando o supervisor sai sem confirmar a limpeza depois de solicitar o worker, ainda não tem prova própria.
- A guarda do executor de mutantes compara o `/tmp` real inteiro e atribui à prova a mudança feita por outro processo na mesma janela.
- A identidade de processo portátil, capaz de manter registro e reaper onde `/proc` não está disponível, permanece para uma fatia futura.

## Plano e decisões

- **Prioridade / método / pontuação / justificativa / data:** correção priorizada após a reprodução de sobras e a leitura dos pontos de aquisição. Não há pontuação declarada.
- **Horizonte / alvo / previsão / confiança / marcos:** fatia mesclada na `main` pelo PR #327; sai na 0.6.17. Marcos cumpridos: proprietário comum, integração no verify e no scan, suíte, doctor, mutantes, documentação e verify oficial.
- **Dependências e bloqueios (ID, owner, próxima revisão):** [RM-037](RM-037-verify-rapido-e-confiavel.md) recebe os defeitos do observador e do fechamento administrativo; [RM-080](RM-080-saida-completa-e-causa-tipada-no-verify.md) continua dona de saída integral, diagnóstico e retenção; [RM-092](RM-092-ratificacao-autenticada-de-contrato-publico-no-auto.md) recebe o defeito de autoria na retirada de claim. Owner: condução dos itens relacionados; revisão nas futuras fatias.
- **Premissas / riscos / mitigação:** o sistema pode não informar uma métrica; o doctor declara indisponibilidade. Um caminho pode ser substituído; o fechamento reconfere sua identidade. Um consumidor pode continuar vivo; o recurso permanece e o sucesso é recusado.
- **Decisões, alternativas e ADRs (ID, decisor, data, link):** D1 mantém limpeza histórica fora da fatia; D2 mantém a área de revisão como futura; D3 faz o doctor somente avisar; D4 separa claims por propriedade e transição; D5 lê limites de `maquina.json` sem comando novo; D6 compartilha o proprietário entre verify e security scan; D7 usa fechamento local quando a identidade de processo está indisponível. D1 a D4 estão no GOAL; D5 a D7 estão no ledger da thread.

## Estado com evidências

O código está na branch da thread. O verify oficial do GO-FIX 4 reprovou no commit `2db3d53c`, com o `verify_run` `05f48ec7`, pela integração real do security scan. O GO-FIX 5 corrigiu o fechamento do grupo no commit `d1fada4b`; o verify `2adcd02a` ficou verde nesse commit e o verify `6b01940a` ficou verde no bundle `925efb3d`.

O CHECK independente da rodada 3 aprovou o GO no commit `925efb3d`, sem bloqueador, em modo Agile Check. O parecer tem SHA-256 `d98015a4`. Ele mediu que a claim C67 executava o KB3 no `/tmp` real e deixava temporários supervisionados com dono encerrado.

O SHIP MCP abre um TMPDIR supervisionado `ork-mcp-ship-worker-*` para cada worker, entrega essa raiz ao supervisor e ao worker e só a fecha depois da confirmação de limpeza. A prova do SHIP cancelado observa o TMPDIR recebido dentro da mesma raiz que compara por sobras.

O GO-FIX 6 isola o TMPDIR fixo somente na cópia mutada do KB3, mantém a morte do mutante pela prova de `mcp-ship.test.js` e exige que os nomes das entradas supervisionadas do `/tmp` real permaneçam iguais. A claim C74 substitui a C67 e é adiada no CI como integração local. O verify oficial ficou verde nos commits `1f6d2169` e `b4b67321`, e o CHECK independente da rodada 4 aprovou o GO, sem bloqueador, em modo Agile Check.

O GO-FIX 7 acrescentou o fechamento local sem identidade de processo no commit `5d362382`. O verify oficial `dd0db875` ficou verde, o bundle foi registrado no commit `95d402ee` e as claims C76, C77 e C78 passaram. O CHECK independente da rodada 5 aprovou o GO, sem bloqueador, em modo Agile Check; o parecer tem SHA-256 `8ca0a5df`.

O GO-FIX 8 corrige a pasta do guard deixada por uma rodada interrompida sem identidade no commit `69659567` e acrescenta, no commit `5713ea67`, as provas de troca do caminho local e do controle do consumidor do worker do SHIP por `spawn` e `close`. As claims C79 a C86 cobrem a correção, as provas e os mutantes A1 e A3. O verify oficial desta correção é a próxima evidência obrigatória.

A fatia foi mesclada na `main` pelo PR #327 e sai na 0.6.17.

O estado se edita no frontmatter; esta tabela é gerada por `ork docs sincronizar`.

<!-- ork-docs:estado:inicio -->

| Dimensão | Estado | Evidência | Data | Responsável |
| --- | --- | --- | --- | --- |
| Ciclo do item | Em desenvolvimento | — | 2026-12-02 | Condução do roadmap |
| Documentação | Em revisão | — | 2026-12-02 | Condução do roadmap |
| Código | Mesclado | commit `ee16cdb` · PR #327 | 2026-12-02 | Condução do roadmap |
| Testes | Em execução | — | 2026-12-02 | Condução do roadmap |
| Deploy | Não implantado | — | 2026-12-02 | Condução do roadmap |
| Exposição | Flag desligada | — | 2026-12-02 | Condução do roadmap |
| Habilitação | Pendente | — | 2026-12-02 | Condução do roadmap |

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI (R / A / C / I):** R: sessão da thread; A: condução do roadmap; C: CHECK independente e manutenção do núcleo; I: builders que executam verify e security scan.
- **Agentes envolvidos, atuação, autonomia e revisor humano:** a sessão GO implementa dentro do PLAN e registra decisões autônomas no ledger. CHECK e gates do núcleo mantêm revisão e entrega separadas.
- **Próxima ação, responsável e prazo:** priorizar a F2, limpeza segura de sobras antigas; responsável: condução do roadmap; sem prazo declarado.

| Data | Mudança de plano, escopo ou status | Motivo e evidência | Decisor |
| --- | --- | --- | --- |
| 2026-11-30 | Fatia atual implementa propriedade, fechamento, doctor e provas | GOAL, PLAN, claims e commits da thread | sessão GO da thread |
