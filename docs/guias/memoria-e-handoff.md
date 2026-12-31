# Memória, gate de tokens e handoff

A janela de contexto acaba no meio da thread. Isso é um fato, não um bug, e a forma como uma
ferramenta lida com ele determina se a segunda sessão consegue trabalhar ou nasce sufocada.

A resposta comum e copiar a sessão anterior inteira para a próxima. Isso entrega uma sessão
nova já cheia, sem espaço para o trabalho que ela deveria fazer, e com o contexto mais
importante enterrado no meio de log de exploração.

O Orkastery faz o oposto: **mede antes de rotacionar, e tria antes de passar**.

---

## 1. O gate de tokens

Ao fim de cada bloco, **antes** de despachar o próximo passo:

```bash
ork gate next <thread> --proximo GO
```

```mermaid
flowchart TB
    F["bloco termina"] --> M["<b>ork gate next</b>"]
    M --> S{"qual fonte<br/>sabe medir?"}
    S -->|"runtime_reported"| OK["ocupacao real"]
    S -->|"estimated<br/><sub>transcript em disco</sub>"| OK
    S -->|"informada<br/><sub>--ocupacao do host</sub>"| OK
    S -->|"<b>unavailable</b><br/><sub>ninguem sabe</sub>"| UN["<b>same-session</b><br/>decididoPor: ausencia-de-medida<br/><i>a rotacao NAO e decidida<br/>por dado que nao existe</i>"]
    OK --> P{"o proximo passo<br/>e pesado?<br/><sub>GO, CHECK, ou refazer</sub>"}
    P --> T{"ocupacao versus<br/>limiares do manifesto"}
    T -->|"abaixo de rotate_above"| SS["<b>same-session</b>"]
    T -->|"acima de rotate_above"| NS["<b>new-session</b>"]
    T -->|"acima de force_rotate_above"| NS
    NS --> H["exporta o <b>handoff triado</b><br/>e rotaciona o slug: ...-f34-<b>2</b>"]
```

### As quatro fontes de medida

Toda medida **declara a sua origem**. Esse campo não é cosmético: ele muda a decisão.

| Fonte | O que e | Estado hoje |
| --- | --- | --- |
| `runtime_reported` | O runtime adapter sabe ler o uso de contexto | **Não disponível**: o `claude-bg` não expõe uso de contexto (medido na versão 2.1.259 do runtime) |
| `estimated` | Há transcript em disco. Estimativa por tamanho, com método e janela nominal declarados na própria medida | Disponível com `--transcript` |
| `informada` | O host adaptador ou o operador passou a ocupação | Disponível com `--ocupacao 0..1` |
| `unavailable` | Nada sabe medir | O padrão hoje, sem `--transcript` nem `--ocupacao` |

A estimativa usa uma aproximação clássica para texto técnico, cerca de 4 bytes por token,
contra uma janela nominal declarada (200.000 por padrão). O número é uma estimativa, e ele
**se apresenta como estimativa**.

### A regra que da nome ao documento

```text
Numero inventado nao entra aqui em nenhuma hipotese.
```

Quando a fonte e `unavailable`, o veredito sai `same-session` com
`decididoPor: ausencia-de-medida`, e o ledger diz exatamente isso. Rotacionar uma sessão com
base num número chutado e pior do que não rotacionar: você paga o custo do handoff e perde o
contexto sem ter ganho nada verificável.

Isso vale também para o MASTER log: uma metrica indisponível aparece como `unavailable`, nunca
como zero. **Uma lacuna é publicada como lacuna.**

### Passo pesado

`GO`, `CHECK` e refazer uma fase reprovada são classificados como **passos pesados**: eles
consomem mais janela do que uma fase de leitura. O gate leva isso em conta antes de decidir
continuar na mesma sessão.

---

## 2. Handoff triado em três níveis

Quando o veredito e `new-session`, a sessão que abre não recebe cópia da anterior. Ela recebe
um handoff triado.

```bash
ork handoff export <thread> --proxima-fase GO
```

```mermaid
flowchart LR
    SRC["o que a sessao<br/>anterior sabia"] --> TRI{"triagem"}
    TRI -->|"<b>CRITICO</b>"| C["vai <b>INLINE</b>, sempre:<br/>estado do mundo,<br/>decisoes locked,<br/>criterios de sucesso,<br/>claims pendentes,<br/>baseline"]
    TRI -->|"<b>IMPORTANTE</b>"| I["vira <b>PONTEIRO</b> path#ancora<br/>+ instrucao de recuperacao<br/>+ <code>retrieve_when</code><br/><i>entra o endereco,<br/>nao o conteudo</i>"]
    TRI -->|"<b>RESUMIVEL</b>"| R["vira <b>RESUMO</b> curto<br/>COM proveniencia:<br/>historico de tentativas,<br/>logs, exploracao concluida"]
    C & I & R --> PROV["<b>proveniencia obrigatoria</b><br/>source + location + sha256<br/>em TODO item"]
```

### Proveniência obrigatória

Todo item, dos três níveis, carrega `source`, `location` e o `sha256` do arquivo de origem.

Isso significa duas coisas na prática:

1. Nada entra no contexto da sessão seguinte sem dizer de onde veio.
2. Tudo o que **ficou de fora** está listado, com onde esta e como recuperar. O handoff não
   esconde o que descartou; ele publica o endereço.

---

## 3. Recuperação tardia: `ork recall`

O handoff em três níveis resolve metade do problema. A outra metade e **o momento**: não
adianta transformar um relatório em ponteiro se o ponteiro for resolvido na abertura da sessão,
porque aí o texto entrou de qualquer jeito.

O campo `retrieve_when` de cada ponteiro e a resposta:

```bash
ork recall <thread> --fase CHECK          # resolve SO os ponteiros marcados para o CHECK
ork recall <thread> --id ptr-3            # um ponteiro especifico
ork recall <thread> --todos               # todos, de qualquer momento
ork recall <thread> --fase GO --forcar    # ignora o momento, e DIZ que ignorou
ork recall <thread> --fase CHECK --sem-conteudo   # so os enderecos
```

A regra que faz a promessa valer:

> Um ponteiro de CHECK, pedido durante o GO, volta como `fora-do-momento`, **sem conteúdo**.

Não adianta ter momento declarado se o comando entrega o texto assim mesmo. O `--forcar` existe
para o humano, e o resultado declara que o momento foi ignorado.

```bash
ork handoff recall <thread> "<path#ancora>"   # resolve um ponteiro direto, sem passar pelo momento
```

---

## 4. Os dois regimes de memória

```mermaid
flowchart TB
    subgraph FILES["regime <b>files</b> (fallback honesto)"]
        F1["handoff em arquivos JSON"]
        F2["ponteiro <code>path#ancora</code>"]
        F3["recall por leitura dirigida"]
        F4["injecao de decisoes<br/>a partir do thread.json"]
    end
    subgraph ORKMIND["regime <b>orkmind</b> (camada semantica)"]
        O1["colecoes: decision, handoff,<br/>rule, learning, roadmap"]
        O2["ponteiro <code>orkmind://colecao/id</code>"]
        O3["recall por <b>busca por tag</b>"]
        O4["injecao de decisoes<br/>a partir da colecao decision"]
    end
    ORKMIND -.->|"OrkMind fora do ar,<br/>DSN nao declarada,<br/>timeout, erro de CLI:<br/><b>degradacao com motivo tipado</b>"| FILES
    NOTA["<b>a injecao troca de FONTE,<br/>nao de GARANTIA</b><br/>um prompt de fase carrega 100% das<br/>decisoes fechadas da thread nos dois regimes"]
```

O regime efetivo e sempre visível:

```bash
ork memory status
```

Com o time configurado, o comando mostra também a última leitura das obrigatórias, como em
[Memória obrigatória no GOAL](#memória-obrigatória-no-goal-rm-121-f6a). Sem o time, a saída é esta:

```text
Regime de memoria do projeto

  pedido no manifesto   files
  regime efetivo        files
  tenant                orkastery
  variavel da base      (nao declarada)
  DSN no ambiente       nao
  cli do OrkMind        orkmind

  degradacao: modo.files
    manifesto opera em regime files (fallback honesto do B1)
    correcao: para ligar a memoria semantica: memory.mode: orkmind + memory.database_url_env no manifesto

  O ciclo NAO para por isso: em regime files o handoff continua triado em 3 niveis,
  os ponteiros continuam `path#ancora` e `ork recall` continua resolvendo.
```

### Ligar o OrkMind

```yaml
memory:
  mode: orkmind
  tenant: orkastery
  # o NOME da variavel de ambiente com a DSN da base PROPRIA deste tenant.
  # nunca a DSN em si: o manifesto e versionado.
  database_url_env: "ORKASTERY_ORKMIND_DATABASE_URL"
  cli: orkmind
  timeout_ms: 15000
```

```bash
ork memory status --json
ork memory sync <thread>                         # somente atos desta thread; sem id, apenas policies
ork memory search --colecao handoff --tags '{"project":["orkastery"],"skill":["GOAL"]}' --json
```

### A DSN por arquivo, fora do ambiente dos agentes

Com `memory.database_url_env`, a DSN mora no ambiente do processo e, por isso, no ambiente de toda
sessão de agente que o herda: um `env` dentro da sessão a mostra. A segunda fonte tira a DSN de
lá: um arquivo na pasta de segredos do `ork`, lido no momento do uso
([RM-069](../roadmap/RM-069-dsn-fora-do-ambiente-dos-agentes.md)).

```yaml
memory:
  mode: orkmind
  tenant: orkastery
  # o CAMINHO do arquivo com a DSN, so na pasta de segredos do ork; nunca a DSN em si.
  database_url_file: "~/.orkastery/segredos/orkastery.dsn"
  cli: orkmind
  timeout_ms: 15000
```

- **Uma fonte só.** `database_url_file` e `database_url_env` são exclusivos: declarar os dois
  reprova o manifesto, e o `ork` nunca cai de uma fonte para a outra.
- **Só a pasta de segredos.** A forma aceita é `~/.orkastery/segredos/<nome>`, sem subpasta. O
  `~/.orkastery` é a pasta do usuário do `ork`, que segue `ORKASTERY_HOME` (e `ORK_USUARIO_DIR`).
  Vinda dessas variáveis, ela só vale como caminho absoluto sem `..`, dentro da casa do usuário
  (`HOME`) e pasta sua; fora disso, o arquivo é recusado sem ser aberto. O manifesto vem do
  repositório e não escolhe outro arquivo do dono (veja a
  [fronteira de confiança](../referencia/fronteira-de-confianca.md)).
- **A regra do arquivo.** Arquivo comum, do usuário que roda o `ork`, com permissão `0600` ou
  `0400` exata (setuid, setgid e sticky não passam), com até 4 KiB e uma linha só com a DSN
  (`esquema://...`, em UTF-8, sem espaço e sem caractere de controle), nunca a forma `NOME=valor`
  de um arquivo de ambiente. Só um fim de linha no fim e o espaço comum em volta são aparados.
  Nenhuma pasta da casa até o arquivo pode ser link simbólico (nem a pasta do usuário do `ork`,
  nem a de segredos), nem o arquivo: o `ork` confere cada uma antes de abrir o arquivo, e o que
  fica acima da casa vale pelo caminho real. Cada uso lê o arquivo de novo: trocar a DSN vale no
  próximo comando, inclusive no `ork mcp serve`, sem reiniciar.
- **Degradação.** Arquivo ausente, inseguro ou inválido leva o regime a `files`, com
  `dsn.arquivo-ausente`, `dsn.arquivo-inseguro` ou `dsn.arquivo-invalido` e a correção. Nenhum
  erro, detalhe, ledger ou bundle repete o valor, e o arquivo sai sempre pelo caminho com `~`.
- **Barreira de saída.** A resposta do processo filho (o OrkMind e o Company Brain) que repita a
  DSN ou a senha dela, de qualquer tamanho, é recusada inteira, com `memory.transport.secret`,
  `brain.transport.secret` ou `brain.migration.secret` e sem o valor, nas duas fontes. Com senha
  curta ou comum, a resposta legítima que tiver o mesmo trecho também é recusada: use senha longa
  e aleatória.

Para gravar o arquivo sem a DSN passar pelo histórico do shell (cole a DSN e feche com Ctrl-D):

```bash
install -d -m 700 ~/.orkastery/segredos
(umask 077; cat > ~/.orkastery/segredos/orkastery.dsn)
```

O `ork memory status` mostra a fonte, sem o valor:

```text
  arquivo da base       ~/.orkastery/segredos/orkastery.dsn
  DSN no arquivo        sim (valor nunca impresso)
```

O `ork doctor` tem dois checks para isso, que avisam e nunca reprovam:

- **fonte da DSN:** a variável pelo nome, ou o arquivo pelo caminho com `~` e a permissão; a falha
  diz o motivo e a correção;
- **DSN no ambiente:** rodado dentro de uma sessão despachada (com `ORK_DISPATCH_ID` ou
  `ORK_DISPATCH_THREAD` no ambiente), lista pelo nome as variáveis com a DSN do projeto e as que
  têm URL com senha, que o agente lê com `env`; fora do despacho, com a fonte de arquivo, acusa a
  mesma DSN ainda exportada no ambiente.

**Limite.** O agente roda com o mesmo usuário do dono e pode ler um arquivo `0600` dele. O ganho é
a senha fora de `env`, da transcrição e do contexto do modelo por acidente; isolamento forte pede
outro usuário ou um intermediário. Um cofre que renderize o arquivo (o agente do Infisical, o
`systemd-creds`) funciona sem mudança no `ork`, desde que grave em `~/.orkastery/segredos/<nome>`
com `0600`.

### Três regras de integração que são código, não intenção

1. **Degradação honesta.** Se o OrkMind não responde, o regime efetivo vira `files` com motivo
   tipado, e o ciclo segue. Memória semântica **melhora** o produto; ela não é requisito dele.
2. **Isolamento por tenant, sem fallback.** A DSN vem da fonte declarada no manifesto: o **nome**
   de uma variável de ambiente ou o arquivo da pasta de segredos (acima). Fonte não declarada,
   vazia ou recusada **não** vira "usa a base padrão": vira degradação. Isso é o precedente de um
   incidente real, em que a memória de um produto foi parar na base de outro.
3. **Governança.** Publicações automáticas usam `source: agent`. A exceção é uma `decision`
   derivada de `human_gate` aprovado com autoria humana e evidência verificável, publicada
   com `source: human`. O cliente não cria `mandatory`, nem `rule`/`instruction` com
   prioridade `critical`. A exceção humana também não aceita prioridade crítica.

No Telegram, o recibo guarda um MAC do ingresso e o hash da opção respondida. No MCP local,
o recibo assinado vincula opção, estado, fase e assunto à chave privada em
`.orkastery/private/`. O sync confere o recibo contra o `hitl_requested` original e exige um
único `human_gate` para o pedido; uma recusa reescrita como aprovação é excluída. A fronteira
local é a conta do sistema operacional que executa o MCP: qualquer processo sob o mesmo UID,
inclusive um agente com acesso integral ao sistema de arquivos, pode ler a chave. Separe o
servidor MCP em outra conta ou sandbox quando precisar distingui-lo desses processos.

O OrkMind usa Python, Postgres e pgvector e mora [em outro
repositório](https://github.com/orkastery/OrkMind). O pacote npm do Orkastery distribui
`core/assets/orkmind_bridge.py`. O driver encontra o Python pelo shebang do executável
`orkmind` instalado e chama a biblioteca desse ambiente, incluindo o G3 nativo.
O checkout externo permanece intacto. JSON passa por stdin; a credencial exclusiva entra
somente no ambiente do filho. Erros do subprocesso são redigidos, sem refletir stderr ou
DSN. A ponte só instancia embedder na operação `embed`, que não recebe a DSN; a chave de
embedding, quando configurada, entra no ambiente do filho só nessa operação (veja
[Busca por significado](#busca-por-significado-embeddings)). Leitura, `add` e `handoff`
continuam sem embedder.

A base precisa ter o schema OrkMind inicializado. O health check não provisiona tabelas;
`memory.schema.absent` informa schema ausente e o regime efetivo degrada para `files`.
Na fábrica, somente `orkastery` está ativo, com a variável exclusiva acima. Outros tenants
permanecem reservados. Não há fallback para outra DSN.

### Busca por significado (embeddings)

A busca por tag continua sendo o caminho determinístico: é ela que monta o prompt, o recall e o
handoff, e duas execuções iguais montam o mesmo prompt. A busca por significado é uma superfície
**separada**, que acha pela paráfrase o que a tag e o FTS da mesma frase não acham. Todo
resultado dela sai marcado `deterministico: false`, e nada semântico entra no prompt sozinho.

Configuração, no bloco `memory` do manifesto. Sem o bloco, vale `provider: none` e a busca por
significado fica desligada:

```yaml
memory:
  # ... chaves de sempre ...
  embedding:
    provider: "openrouter"                        # none (padrao) | openrouter
    model: "qwen/qwen3-embedding-8b"
    dim: 1024
    api_key_env: "ORKASTERY_EMBEDDING_API_KEY"    # NOME da variavel, nunca o valor
    fallback_model: "intfloat/multilingual-e5-small"   # modelo local offline; vazio = sem fallback
    max_tokens_por_execucao: 1000000              # teto de cada ork memory index, conferido antes da rede
```

O manifesto recusa valor com cara de chave ou DSN em `api_key_env`, recusa nome da lista de
provider pago (a entrada do `ork` apaga esses nomes sob `subscription-only`) e recusa repetir
a variável da DSN. No ambiente, um valor com cara de URL, de DSN ou com espaço na variável da
chave é recusado: conta como chave ausente, nunca vai ao provider e o `ork doctor` acusa falha. Use uma chave dedicada ao Orkastery, com limite de crédito no painel do
provider. Como a configuração de memória vem do manifesto canônico da raiz do projeto, o
bloco só vale nas worktrees depois de mesclado.

Os três comandos:

```bash
ork memory status --json            # estado sondado: chave, fallback, índices, universo da busca, fora da busca, cobertura, última leitura do time
ork memory status --sondar          # uma chamada real pelo caminho ativo, com a latência medida, e a leitura das obrigatórias do time
ork memory index --dry-run --json   # tokens e custo estimados, sem chave e sem chamar o provider
ork memory index                    # indexa o tenant (idempotente); --modelo primario|fallback|todos
ork memory search --texto "trocar de conta quando acaba a cota" --json
```

Como funciona:

- **Onde mora o vetor.** Num índice local e derivado, no estado canônico do projeto
  (`.orkastery/memoria/vetores/<tenant>/<modelo>-<dim>.json`, pasta 0700, arquivo 0600, fora
  do git). O OrkMind continua a fonte da verdade e nada é gravado na base. Cada vetor é
  chaveado por id, sha256 do conteúdo, modelo e dimensão: conteúdo que mudou reembeda só aquela
  entrada, e índice de outro modelo, dimensão, tenant ou base nunca é misturado. Cada máquina
  tem o seu, e reconstruí-lo é `ork memory index`.
- **Universo da busca.** Índice, vetor, FTS e `ork memory status` usam o mesmo conjunto, lido numa
  operação `universo` da ponte: as entradas ativas do tenant nas coleções do `ork`, sem as que a
  biblioteca marca com `injection_risk` (o mesmo filtro da leitura por tag). O tenant é filtro na
  origem, e o `ork` confere de novo cada entrada: entrada de outro tenant ou de outra coleção é
  falha tipada (`memory.query.scope-violation`), nunca descarte silencioso, e nada dela vai ao
  embed. A leitura pede a coleção inteira mais um (no FTS, a base inteira mais um); quando a
  janela enche (escrita concorrente), a ponte conta e lê de novo uma vez, e cheia de novo
  `universo`, `export` e `fts` saem com `memory.query.window-saturated` em vez de cortar. O FTS
  da ponte passa pelo mesmo predicado: o que ele acha fora do universo não volta.
- **Fora da busca e cobertura.** `ork memory status` e `ork memory index` mostram o universo da
  busca por coleção e contam o que fica fora da busca, só em número: entradas com
  `injection_risk` e expiradas (governança da biblioteca) e em outras coleções, fora da busca do
  `ork` (entre elas `session` e `semantic_log`, que o próprio handoff grava). A cobertura é a dos
  vetores coerentes contra o universo da busca, e o status avisa quando o índice cobre menos do
  que a busca enxerga: só manda reindexar quando isso resolve, e diz à parte a entrada que fica
  fora do índice por desenho (vazia, acima do limite ou com padrão de segredo). A busca diz o
  mesmo no `detalhe`, junto com a quantidade de ids do FTS que ficaram fora do universo
  (`ftsForaDoUniverso` no JSON). Sem o universo lido inteiro, o status diz o motivo e
  não calcula cobertura, e o `ork memory index` sai 1 sem embedar nada.
- **O que é indexado.** Só o universo da busca. Conteúdo com padrão de segredo e entrada acima de
  24.000 caracteres ficam fora, contados no relatório; nada é truncado em silêncio. No fallback
  local, texto acima do contexto do modelo (512 tokens no `multilingual-e5-small`) é embedado
  pelo começo e aparece em `truncados` no relatório do `ork memory index`.
- **O ranking.** Cosseno da consulta contra o índice do mesmo modelo e dimensão, FTS da
  biblioteca restrito ao universo da busca, e fusão RRF (k = 60). A cadeia do vetor é primário,
  fallback local, nenhum; sem vetor, a busca cai para FTS e declara `origem` e `motivo`.
- **Degradação tipada, nunca queda de regime.** Chave ausente, provider fora, timeout, modelo
  local ausente, índice ausente, dimensão divergente e orçamento excedido têm motivo próprio
  (`embeddings.*`), separado dos motivos de degradação do regime. Sem embeddings, o regime
  `orkmind` e o recall por tag seguem idênticos.
- **Fallback local.** Roda offline na ponte (transformers em CPU, `local_files_only`), com o
  modelo baixado uma vez para o cache do Hugging Face da máquina; a ponte nunca baixa nada
  sozinha. Custa zero em dinheiro e alguns segundos de CPU por chamada fria, e usa um índice
  próprio, porque vetores de modelos diferentes não se comparam.

Custo e saída de conteúdo. O texto de cada entrada indexada e de cada consulta vai ao OpenRouter
e ao provedor que ele rotear; confira no painel do OpenRouter a opção que restringe provedores
que retêm ou treinam com entradas. O `ork` mostra estimativa, não fatura: tokens por
`ceil(caracteres / 3)` e o preço de uma tabela datada. Em 29/09/2026, `qwen/qwen3-embedding-8b`
custava US$ 0,01 por milhão de tokens de entrada; confira a qualquer momento com
`curl -s https://openrouter.ai/api/v1/embeddings/models`. O valor real fica no painel de
atividade do OpenRouter.

O que `subscription-only` cobre e o que não cobre. A política continua governando o despacho
de runtimes: nenhuma fase roda por provider pago. Embedding pago é opt-in separado e explícito
do bloco `memory.embedding`, com chave de nome próprio. Se a chave estiver no ambiente da
fábrica, as sessões despachadas também a herdam e podem usar a busca; por isso ela deve ser
dedicada e ter limite de crédito.

Reindexação de madrugada. O `ork` não instala cron. Se quiser, instale uma linha dentro da
janela ociosa declarada em `audit.janela_ociosa`, com a DSN e a chave no ambiente do cron. Com
`--modelo todos`, o comando sai 1 quando um dos alvos não indexa (por exemplo, sem a chave), e o
alvo que indexou fica gravado; o motivo de cada um está no JSON:

```bash
# 03:15, dentro de audit.janela_ociosa (22:00-06:00); ajuste o caminho do projeto
15 3 * * * cd /caminho/do/projeto && ork memory index --modelo todos --json >> .orkastery/memoria/index.log 2>&1
```

### Tags da fábrica e recall

| Tag | Valor |
| --- | --- |
| `project` | Tenant configurado, por exemplo `orkastery` |
| `skill` | Fase aplicável; no handoff, a fase de destino |
| `situation` | Classe, por exemplo `handoff` ou `human_gate`, e `thread:<id>` |
| `agent` | `runtime:modelo` observado; ausência histórica é `desconhecido:desconhecido` |

Aliases legados, como `orkastery-handoff` e `fase:GOAL`, continuam disponíveis.
Uma `decision/agent` já criada pela ponte conserva seu ID ao reaparecer em outra fase
ou runtime. As tags observadas são acumuladas; conteúdo, tenant, proveniência, source e
prioridade precisam permanecer iguais. A republicação não reatribui autoria. Entradas da
versão inicial da ponte só recebem essa atualização quando o fingerprint anterior é
recalculado e confere; presença de metadata isolada não autentica legado. Registros sem
essa prova, tags de outro tenant ou proveniência divergente são recusados. Uma repetição
sem tags novas também preserva a versão armazenada.
`ork recall <thread> --fase GOAL --json` descobre handoffs por tenant, thread e fase exatos.
Os ponteiros explícitos conservam `retrieve_when` e o fallback `path#ancora`. Erro de
exportação não significa coleção vazia: a descoberta reporta a falha mesmo quando algum
ponteiro consegue resolver pelo arquivo.

### Aprovação humana com origem verificável

```bash
ork gate request <thread>
ork gate answer <thread> <pedido> --resposta-stdin --origem telegram \
  --por telegram:<usuario> --mensagem telegram:<chat>:<mensagem>
```

A resposta Telegram chega em envelope assinado pelo gateway e correlacionado ao pedido.
Codex e Claude Code usam o formulário de elicitation do cliente MCP; os argumentos da tool
não aceitam resposta nem fabricam a capacidade local. Nos dois caminhos, o Ork grava o
gate antes de publicar memória. O recibo privado não contém a resposta bruta, é vinculado
ao evento e volta a ser autenticado em cada sync. `gate approve` e a API
`aprovarGateHumano` estão aposentados e recusam aprovação sem pedido.

O sync publica human gates somente da thread informada. Sem thread-id, publica apenas
policies do projeto; não inventaria nem publica atos humanos de outras threads. Exige evento aprovado, `source: human` e recibo autenticado do ingresso
Telegram ou MCP local. Preserva o evento original, a referência de linha, o SHA256 do evento e o da
evidência na metadata. Pendências, watchdog, automação, autores de agente ou ambíguos,
evento de outra thread e provas ausentes ou divergentes ficam excluídos com motivo.
Aprovação legada sem prova não ganha `source: human`. Reexecutar a publicação mantém o ID.
A aprovação persistida continua válida quando a memória falha. O CLI confirma o evento
e informa `memory.human.publication-pending`, com recuperação por `ork memory sync <thread>`.
`human_memory_sync_failed` conserva a pendência; somente recibo da aprovação específica
permite declarar publicação confirmada. Para gates vindos do Telegram, o processo de sync
precisa receber a chave do canal que assinou (`ORK_HITL_INGRESS_KEY_HERMES` ou
`ORK_HITL_INGRESS_KEY_OPENCLAW`; `ORK_HITL_INGRESS_KEY` só para o envelope `v1` legado); se
ela estiver ausente, o comando registra `credencial_ingresso_indisponivel` como falha e
retorna código diferente de zero.

### Export e migração pelo G3

```bash
ork handoff export <thread> --proxima-fase GOAL
ork memory inventory --escopo <thread-a,thread-b> --json
ork memory migrate --operadora <thread-operadora> --escopo <thread-a,thread-b> --dry-run --json
ork memory migrate --operadora <thread-operadora> --escopo <thread-a,thread-b> --json
```

O inventário é somente leitura e cobre exclusivamente o `handoff.json` atual e todos os
históricos `handoffs/` das threads explicitamente autorizadas. Pela decisão D23, a caixa
compartilhada `.orkastery/handoffs` e as threads fora da allowlist não são consultadas,
enumeradas, lidas nem hasheadas em nenhum momento: a allowlist limita a leitura, e não
apenas a seleção e a publicação.

Mudança de comportamento, registrada aqui de propósito: até a D23 o inventário percorria,
lia e hasheava a caixa avulsa antes de excluí-la do resultado. O achado CI04-01 do parecer
`CHECK-INTEGRACAO-I04-CODEX.md` mediu essa leitura fora do escopo, e o limite de leitura
instruído por Julio passou a prevalecer. O comportamento anterior e a evidência que o mediu
ficam preservados no histórico da thread; nenhum comando global novo foi criado para
substituí-lo. Escopo, tenant e as demais guardas não foram afrouxados.

Registra tenant, caminho, SHA256, bytes, origem, destino e motivo de inclusão ou exclusão
apenas das fontes autorizadas efetivamente inspecionadas. A ausência de uma fonte fora do
escopo neste resultado não afirma que ela não existe nem classifica o tenant dela.
Somente fontes confirmadas do tenant dentro da allowlist são migradas. Sem `--escopo`,
a operação reprova antes de ler as fontes. Threads protegidas são recusadas. Uma declaração
de `thread` escrita dentro do próprio JSON nunca autoriza nada: a propriedade da fonte vem
do diretório autorizado que a continha. Os handoffs que declaram outro repositório (`Repo alvo:`)
dentro de uma thread autorizada permanecem inventariados e excluídos, com seus arquivos preservados.

O export e a migração chamam `submeter_handoff` nativo, com `refacao=0`. As quatro seções
G3 são derivadas dos campos reais; ausências são declaradas. O `semantic_log` conserva
o JSON completo e `original_texto`, com os bytes originais. O resumo aponta para esse
pacote, ambos ligados à `session` nativa por `parent_id` e `package_id`. O readback
verifica a cadeia, tags, metadata e pacote integral antes de confirmar a operação.

A identidade usa tenant, caminho canônico da origem e hash. A mesma origem/hash retorna
os mesmos IDs sem aumentar contagens; caminhos diferentes têm identidades distintas,
mesmo quando contêm o mesmo snapshot. A base pode ter entries preexistentes, que são
preservadas. Fonte alterada durante a operação, inventário incompleto, G3 inválido ou
readback divergente reprova. A migração é aditiva e não remove arquivos nem registros.
`memory_migrated` e falhas ficam no ledger da operadora com `fonteThread`. Replay
confirmado não acrescenta evento de sucesso; os ledgers das fontes ficam intactos.

Os filtros nativos de injeção continuam ativos. Hashes longos no pacote integral podem
causar retenção pelo OrkMind; os resumos usam referências compactas, com os hashes
integrais preservados na metadata e no original. O readback de manutenção verifica
integridade sem mudar o que a busca governada permite recuperar.

`memory migrate` sai com código diferente de zero quando há falhas. `memory sync` também
reprova quando o manifesto pede `orkmind` e a publicação falha, inclusive na degradação.
Legado sem identidade comprovável retorna `memory.legacy.provenance-collision` e
continua contando como falha. Uma colisão de conteúdo com proveniência divergente é recusada, nunca
convertida em sucesso ou reescrita silenciosamente. O relatório conserva as falhas para
tratamento explícito. Quando o manifesto pede `files`, sync conserva código zero como
relatório informativo e declara que nada foi publicado. Os arquivos continuam utilizáveis;
esse resultado não constitui prova de publicação no banco.

Na contenção da I-06, os testes de migração e sync usam somente fixtures temporárias
e driver isolado. Recibos históricos permanecem preservados, sem serem apresentados
como nova execução de migração. A investigação específica de B4 leu apenas três IDs
de `rule`, com conexão somente leitura: hashes históricos iguais, `source: agent`
declarada, metadados vazios e autor ausente. Isso não autenticou a cadeia de origem;
`memory.legacy.provenance-collision` e o bloqueio de SHIP permanecem abertos.

O escopo dos escritores globais também precisa ser ativado explicitamente. O launcher
lê `monitor/pulse-write-scope.json` do projeto alvo; alertas fora da lista continuam
visíveis. Instalação e reconstrução de `core/dist` pertencem ao SHIP serializado,
seguidas de prova operacional escopada. A prova isolada do launcher não autoriza
migração global nem substitui CHECK completo sobre o HEAD final.

### Envio de memória ao time (RM-121 F3)

O `ork` envia memória à instância do Time pelo comando `orkmind`. Cada envio leva a pessoa e a
máquina, com assinatura, e espera numa fila local quando a instância não responde. O contrato está
em [Identidade do time](../referencia/contratos/identidade-do-time-rm121.md), e todas as opções, em
[Referência do CLI](../referencia/cli.md).

Esta seção prepara a máquina e cuida da fila. Para escolher o que enviar, veja
[Marcar memória para o time](#marcar-memória-para-o-time-rm-121-f4). Para decidir sobre o que chegou, veja
[Revisar a memória do time](#revisar-a-memória-do-time-rm-121-f5).

O OrkMind 0.6.0 ainda não tem `add-machine` nem `request`. Com ele, `conferir` responde
`memory.query.invalid`, e o cadastro da máquina não pode ser concluído.

#### Preparar a máquina

Antes de começar, a sua inscrição na [rede da empresa](rede-da-empresa.pt-BR.md) precisa estar
ativa nesta máquina, e o `orkmind`, instalado. O operador do time informa o tenant, o id do time e a
conexão com o seu login. Grave a conexão num arquivo da pasta de segredos, como em
"A DSN por arquivo, fora do ambiente dos agentes".

1. Configure o destino. O comando confere a inscrição e abre o arquivo do segredo, sem se conectar:

   ```bash
   ork memory time configurar --inscricao <id> --tenant empresa-exemplo \
     --time time-exemplo --segredo time-exemplo.dsn
   ```

   O destino fica em `time-destinos.json`, na pasta do usuário do `ork`, em 0600. O arquivo guarda o
   nome do segredo, nunca a conexão.

2. Declare a máquina. O comando cria a chave dela, se faltar, e publica a declaração assinada numa
   issue do repositório privado da rede.

   A issue precisa existir. No GitHub, `ork network empresa criar` cria o repositório com as issues
   desligadas. Quem administra a rede liga as issues e abre uma para as declarações, uma vez só:

   ```bash
   gh repo edit <dono>/<rede> --enable-issues
   gh issue create --repo <dono>/<rede> --title "Declarações de máquina" --body ""
   ```

   No GitLab, basta abrir a issue, se o projeto não as desligou. Com o número dela, rode:

   ```bash
   ork memory time declarar --issue 12
   ```

   Ele mostra o repositório, a issue, a conta e o texto, e só publica depois que você digita
   `publicar`. Sem `--issue`, escreve a declaração na tela, para você colar sozinha num comentário.
   Não edite o comentário: o cadastro recusa comentário editado.

   O `ork` confere a issue antes de publicar e antes de criar ou trocar a chave. Se ela não existe ou
   se as issues do repositório estão desligadas, ele recusa com `memory.publication.issue-missing`:
   nada é publicado, e a chave não muda.

3. Passe a URL do comentário ao operador e, depois do cadastro, confira:

   ```bash
   ork memory time conferir
   ```

   A resposta traz a pessoa, a máquina e o perfil que a instância reconhece. O `ork` guarda o perfil
   para refazer envios.

A chave privada fica em `time/maquina.key`, na mesma pasta, e não sai da máquina. Para trocá-la, rode
`ork memory time declarar --nova-chave`. A máquina passa a ter outro `machine_id` e precisa de outro
cadastro em cada instância.

#### Cadastrar a máquina de um builder

Esta parte é do operador do time, que também precisa estar inscrito na rede da empresa:

```bash
ork memory time cadastro --comentario <url> > cadastro.json
```

O `ork` confere que o repositório é o da rede e é privado, que a conta do comentário é a da
declaração, que o comentário nunca foi editado e que a assinatura vale. Se uma condição falta, ele
sai 1 com o motivo e não escreve cadastro. Ele não recebe a conexão do operador.

O cadastro entra na instância pelo `orkmind`, com o login de operação: `add-person` e `add-member`
ligam o login, a pessoa e o time, e `add-machine` recebe o `cadastro.json` na entrada padrão. Em
`add-person`, use o `person_id` que está no cadastro.

#### Acompanhar a fila

```bash
ork memory time fila
```

A lista mostra o `request_id`, a data, as tentativas e o último motivo de cada envio, sem título nem
conteúdo. O `ork doctor` mostra o check `fila do time`, com uma linha por destino. Ele avisa quando
há envio esperando, nunca reprova por causa da fila e não envia nada.

A entrega começa em outro processo logo depois que o envio entra na fila, e de novo na batida do
`ork pulse`. A espera entre tentativas começa em 1 minuto e dobra até 6 horas, sem desistir. Um envio
só sai da fila com a entrega confirmada ou por um comando seu. A memória obrigatória fica na fila até o PR dela
existir.

Só uma entrega roda por vez, e os três comandos abaixo esperam a que está em andamento. Em geral são segundos. Se a forja
não responde enquanto um PR é aberto, a espera pode chegar a uns 13 minutos; interromper o comando nesse tempo não muda nada.
Se ela acaba antes da entrega, a resposta é `memory.queue.busy`: repita depois.

| Comando | Quando usar |
| --- | --- |
| `ork memory time reenviar <request_id>` | Enviar agora os mesmos bytes. Repetir não duplica a memória. Com `--todos`, vale para a fila inteira |
| `ork memory time refazer <request_id>` | Assinar de novo um envio recusado, com a data, a chave e o perfil atuais |
| `ork memory time descartar <request_id> --confirmar` | Tirar o envio da fila. Se ele já chegou à instância, continua lá |

#### O que cada recusa pede

| Motivo | O que fazer |
| --- | --- |
| `memory.instance.*`, menos `tenant-mismatch` e `undeclared`, e `memory.transport.timeout` | Nada: o `ork` tenta de novo. Se continuar, confira a rede até a instância |
| `memory.transport.unavailable` | Instalar o `orkmind`, ou informar o caminho com `configurar --orkmind` |
| `memory.query.invalid`, `memory.transport.invalid` e `memory.transport.mismatch` | Atualizar o `orkmind` desta máquina |
| `memory.transport.secret` | Atualizar o `orkmind` e avisar o operador: a resposta trazia parte da conexão e foi descartada |
| `memory.configuration.missing` | Conferir o arquivo do segredo: seu, em 0600 e com uma linha só |
| `memory.identity.machine-unknown`, `memory.identity.person-unknown` e `memory.access.forbidden` | Pedir ao operador o cadastro da máquina, da pessoa ou do vínculo. O `ork` tenta de novo |
| `memory.instance.undeclared` | Pedir ao operador que rode `declare` na instância com a versão atual do `orkmind`. O `ork` tenta de novo |
| `memory.instance.tenant-mismatch` | Conferir com o operador o tenant e a conexão do destino |
| `memory.identity.person-mismatch` | Usar a conexão com o seu próprio login e reenviar |
| `memory.identity.profile-mismatch` | Rodar `conferir` e depois `refazer` |
| `memory.identity.machine-revoked` | Rodar `declarar --nova-chave`, pedir outro cadastro e depois `refazer` |
| `memory.identity.signature-invalid` e `memory.identity.request-conflict` | Rodar `refazer` |
| `memory.identity.operation-unsupported` | Atualizar o `orkmind` desta máquina e reenviar |
| `memory.record.*` | O registro não passa nas regras da instância. Se o catálogo dela mudou, fale com o operador e reenvie; se não, descarte |
| `memory.queue.item-unreadable` | Descartar: o arquivo do envio não pode ser lido |
| Qualquer outro | Falar com o operador do time e depois escolher entre `reenviar` e `descartar` |

`refazer` é recusado com `memory.queue.item-uncertain` quando a instância pode já ter recebido o
envio. Nesse caso, use `reenviar`: a instância reconhece o `request_id` e não grava outra vez.

Se a chave foi trocada depois de uma tentativa com a instância fora do ar, o envio continua assinado
pela máquina antiga, e `refazer` continua recusado. O que fazer depende da resposta da instância:

- `memory.identity.machine-unknown`: a máquina antiga não tem cadastro. Peça ao operador que a cadastre
  pela declaração que você já publicou, porque uma pessoa pode ter várias máquinas. Depois disso, o
  `ork` entrega o envio sozinho, ou na hora com `reenviar`. Se você não publicou a declaração antes da
  troca, a máquina antiga não pode mais ser cadastrada, e resta `descartar`.
- `memory.identity.machine-revoked`: a máquina antiga foi revogada, e o envio não será aceito. Resta
  `descartar`. Antes, confira com o operador se a memória já está na instância.

#### Desligar

`ORK_FILA_DO_TIME=0`, no ambiente do `ork` e da batida, desliga o início automático da entrega. Os
envios continuam na fila, e `reenviar` e `entregar` continuam funcionando.

A fila guarda o conteúdo das memórias sem cifra, em arquivos 0600 numa pasta 0700, fora do
repositório.

### Marcar memória para o time (RM-121 F4)

Uma memória só vai para o time depois que você a marca, lê a prévia do registro e a confirma. Marcar
grava um rascunho nesta máquina e não envia nada. Antes de começar, prepare a máquina como na seção
anterior. Todas as opções dos comandos estão na [Referência do CLI](../referencia/cli.md).

Esta parte depende de um `orkmind` com a operação `catalog.read`, que chegou na versão 0.7.0. Com o 0.6.0,
`catalogo` responde `memory.query.invalid` e, sem catálogo guardado, nenhuma memória pode ser marcada.

#### Ver o catálogo

```bash
ork memory time catalogo
```

A lista mostra cada sistema, plataforma, componente, ambiente e time como `TIPO:ID`, a forma que
`marcar` pede. O `ork` guarda o último catálogo recebido, e com ele você marca com a instância fora do
ar. O contrato está em [Catálogo do time](../referencia/contratos/catalogo-do-time-rm121.md).

#### Marcar

```bash
ork memory time marcar --titulo "Fila grava antes de responder" --arquivo memoria.md \
  --importancia importante --contexto componente:componente-exemplo \
  --tags arquitetura=componente:componente-exemplo
```

O `ork` confere o registro inteiro antes de gravar o rascunho e recusa título ou conteúdo em que
encontra um segredo. Para corrigir um rascunho, repita `marcar` com `--rascunho <id>` e só as opções que
mudam.

O texto também pode vir do que a thread já gravou. `--handoff <thread>` usa um item do handoff, e
`--candidata <id>`, uma das candidatas abaixo. Nos dois casos, o texto é só uma sugestão, e
`--titulo`, `--conteudo` ou `--arquivo` o trocam.

#### Candidatas

Quando a fase termina, as decisões registradas nela viram candidatas a memória do time. As decisões
fechadas da thread e a justificativa de uma nota dada por uma pessoa também viram.

```bash
ork memory time candidatas
```

Sem dizer a thread, a lista traz as dos últimos 7 dias. Com `ork memory time candidatas <thread>`, traz
todas as dela. Para tirar uma da lista de vez, use `--dispensar <id>`.

O `ork pulse` avisa quantas candidatas há. No JSON dele e no do `ork_observe`, o campo
`candidatasDoTime` traz a contagem e o comando que as lista, sem o título de nenhuma. Sem destino
configurado ou sem candidata, o aviso e o campo não aparecem.

#### Ler a prévia e confirmar no terminal

```bash
ork memory time previa <id>
ork memory time confirmar <id>
```

A prévia mostra o registro inteiro que será assinado, para onde ele vai e quem poderá ler cada parte.
Ela avisa de possível dado privado e mostra como código, na forma `<U+XXXX>`, todo caractere invisível.
O aviso de dado privado não impede o envio: quem decide é você. `previa` só mostra. `confirmar` mostra a
prévia de novo e espera a resposta:

| Resposta | O que acontece |
| --- | --- |
| `enviar` | A memória vai para a fila depois da última resposta do lote |
| `tirar` | A memória fica fora do envio e continua rascunho |
| Qualquer outra, ou linha vazia | O lote para, e nenhuma memória é enviada |

`confirmar` aceita vários ids, ou `--todos`. Cada memória tem a própria prévia e a própria resposta, e
nenhuma entra na fila antes da última. Depois disso, as que receberam `enviar` seguem pela fila da seção
anterior. `enviar` confirma o envio, e não aprova a memória para o time: quem aprova é um Arquiteto ou a
Liderança, como diz [Revisar a memória do time](#revisar-a-memória-do-time-rm-121-f5).

`confirmar` pede um terminal e é recusado em sessão despachada pelo `ork`.

#### Marcar e confirmar pela conversa

No Claude Code ou no Codex, o servidor MCP do projeto tem três ferramentas:

| Ferramenta | O que faz |
| --- | --- |
| `ork_team_memory_list` | Lista o catálogo, os rascunhos ou as candidatas |
| `ork_team_memory_draft` | Cria ou muda um rascunho e devolve a prévia. Não envia |
| `ork_team_memory_confirm` | Abre no host um diálogo por memória, com a prévia inteira e as opções `tirar` e `enviar` |

O agente passa só os ids à confirmação, e a resposta vem do diálogo. Recusar, cancelar ou deixar passar
5 minutos para o lote, e nenhuma memória é enviada. Cancelar a chamada da ferramenta antes da última
resposta faz o mesmo.

A prévia com mais de 30 linhas, com caractere invisível ou com texto que o host poderia esconder não
abre diálogo. A recusa traz o comando pronto para você confirmar no terminal. As três ferramentas são
recusadas em sessão despachada.

Sem contar o conteúdo, a prévia ocupa ao menos 19 linhas com uma tag, 20 com duas e 21 com três: das
3.966 decisões registradas no projeto do Orkastery até 31/12/2026, cabem no diálogo 86%, 64% e 43%,
nessa ordem. A prévia da obrigatória tem ao menos cinco linhas a mais, sobre o PR, e quase sempre
precisa do terminal.

#### O que a confirmação não garante

- Quem controla o terminal ou o cliente MCP controla a resposta. O `ork` não distingue você de um agente
  que digite no seu terminal ou responda ao diálogo no seu lugar.
- `enviar` digitado antes de a prévia aparecer envia a memória sem leitura. Espere a pergunta.

#### O que cada recusa da marcação pede

A resposta sempre diz o que fazer. Estas são as que mais mudam o seu próximo passo:

| Motivo | O que fazer |
| --- | --- |
| `memory.catalog.missing` | Rodar `catalogo` e marcar de novo. Se ele for recusado, a resposta diz o que corrigir |
| `memory.query.invalid` e `memory.identity.operation-unsupported` | Atualizar o `orkmind` desta máquina |
| Outro `memory.catalog.*` | Avisar o operador do time. O catálogo guardado não mudou |
| `memory.record.team-not-in-catalog` | Rodar `catalogo`. Se continuar, pedir ao operador que cadastre o time no catálogo |
| `memory.record.author-cannot-write` | Pedir outro perfil ao operador, porque Leitor não envia memória. Depois, rodar `conferir` |
| Outro `memory.record.*` | Fazer o que a resposta diz: quase sempre, corrigir uma opção de `marcar` |
| `memory.draft.secret` | Tirar o segredo do texto. Se ele for real, trocá-lo também onde é usado |
| `memory.draft.source-ambiguous` | Escolher um item do handoff com `--item` |
| `memory.draft.uncertain` | Confirmar de novo, para enviar o mesmo pedido sem repetir a memória. Se a pessoa, a chave ou o perfil mudou, ou para mudar o texto, apagar o rascunho e marcar outra vez |
| `memory.candidate.project-missing` | Rodar na pasta do projeto |
| `memory.confirmation.changed` | Confirmar de novo e ler a prévia atual |
| `memory.confirmation.unconfirmed` | Confirmar de novo, se ainda quiser enviar |
| `memory.confirmation.dispatched-session`, `terminal-required`, `form-unavailable` e `dialog-limit` | Rodar `confirmar` você mesmo, num terminal |

Se você apagar um rascunho em `memory.draft.uncertain` e marcar outra vez, o time pode receber a memória
duas vezes, porque a primeira pode já ter chegado.

#### O que fica no disco

Rascunhos, recibos e catálogo ficam em `time/`, na pasta do usuário do `ork`, fora do repositório, em
arquivos 0600. O rascunho tem título e conteúdo sem cifra. Depois do envio, um recibo sem título nem
conteúdo toma o lugar dele, e o texto fica na fila até a entrega.

Na memória obrigatória, `time/pr/` guarda também o repositório e a conta do PR até o envio sair da fila.

`ork memory time rascunhos` lista os dois. Para apagar um rascunho, use
`ork memory time apagar <id> --confirmar`; a candidata que deu origem a ele também sai da lista.

A marcação não grava título nem conteúdo no ledger da thread. O texto de uma decisão que já estava lá
continua lá.

### Revisar a memória do time (RM-121 F5)

Arquiteto e Liderança decidem no terminal quais memórias enviadas passam a valer para o time. O contrato está
em [Revisão do time](../referencia/contratos/revisao-do-time-rm121.md), e todas as opções, na
[Referência do CLI](../referencia/cli.md).

Esta parte depende de um `orkmind` e de uma instância com as operações da revisão, que chegaram na versão 0.7.0.

#### Quando a memória vale

| Importância | Enviada por Builder ou Mantenedor | Enviada por Arquiteto ou Liderança |
| --- | --- | --- |
| Baixa, média e importante | Depois da aprovação de Arquiteto ou Liderança | Assim que chega à instância |
| Obrigatória | Depois do merge do PR e da aprovação | Igual |

A primeira linha da prévia diz se a memória vai para a revisão ou se vale assim que chegar. Antes da aprovação,
só leem a memória o autor, Arquiteto, Liderança e quem opera a instância.

#### O que cada perfil faz

| Perfil | Enviar memória | Ver os próprios pedidos | Aprovar e recusar | Trocar perfil |
| --- | --- | --- | --- | --- |
| Leitor | Não | Sim | Não | Não |
| Builder e Mantenedor | Para a revisão | Sim | Não | Não |
| Arquiteto | Direto, menos a obrigatória | Sim | Sim | Não |
| Liderança | Direto, menos a obrigatória | Sim | Sim | Sim |

Arquiteto e Liderança podem aprovar a própria memória. Quem confere o perfil é a instância. O `ork` usa o perfil
guardado por `ork memory time conferir` só para escolher entre a revisão e a gravação direta.

#### Aprovar ou recusar

```bash
ork memory time revisar
ork memory time revisar <request_hash>
```

Sem o hash, o comando lista até 50 pedidos que aguardam, do mais antigo para o mais novo. Com o hash inteiro,
ele confere o hash, a assinatura e a máquina do pedido, mostra o registro e espera a resposta:

| Resposta | O que acontece |
| --- | --- |
| `aprovar` | A memória passa a valer para o time |
| `recusar` | O `ork` pede o motivo numa linha, de 1 a 500 caracteres. O autor o lê, e a memória não vale |
| Qualquer outra, ou linha vazia | Nada é decidido, e o pedido continua aguardando |

A decisão é final. Para tentar de novo depois de uma recusa, o autor envia outra memória.

Se a resposta da instância se perde, o `ork` lê o pedido de novo e mostra o estado, sem repetir a decisão. Quando o pedido
continua aguardando, o comando sai 1: rode-o de novo para decidir.

`revisar` e `perfil` pedem um terminal. Nenhuma opção do comando substitui a palavra digitada, e não há ferramenta
MCP para a revisão. Os três comandos desta seção são recusados em sessão despachada pelo `ork`.

Quem controla o terminal controla a resposta. O `ork` não distingue você de um agente que digite no seu terminal.

#### Acompanhar os próprios pedidos

```bash
ork memory time pedidos
```

A lista mostra até 50 pedidos seus, do mais novo para o mais antigo, com o estado de cada um: aguardando, valendo
ou recusada. Nos recusados, ela traz também o motivo. Um envio que ainda está na fila não aparece aqui: veja-o com
`ork memory time fila`.

#### Trocar o perfil de uma pessoa

```bash
ork memory time perfil --pessoa github:github.com/9000000000000001 --perfil arquiteto
```

Só a Liderança troca perfil. O comando mostra a pessoa, o time e o perfil novo e só troca com a palavra `trocar`. Ele
não cria vínculo: a pessoa já precisa estar no time, e quem a inclui é o operador. Depois da troca, ela roda
`ork memory time conferir` na máquina dela, para os próximos envios saírem com o perfil novo.

#### Memória obrigatória

1. **Envio:** a prévia mostra o repositório da rede, a conta e os campos que vão para o PR. Depois que a instância
   recebe a memória, o `ork` abre o PR com a conta do autor na forja, para a branch `ork/memoria-do-time`.
2. **Leitura:** antes do merge, um Arquiteto ou a Liderança lê o conteúdo com o comando que está no texto do PR. Nesse
   momento, a memória pode ser recusada, mas ainda não pode ser aprovada.
3. **Merge:** uma pessoa faz o merge na forja, com qualquer método. O `ork` não faz merge. O merge sozinho não faz a
   memória valer.
4. **Aprovação:** um Arquiteto ou a Liderança roda `ork memory time revisar <request_hash>` de novo. O `ork` confere o
   merge na forja. Se ele foi feito com a conta de quem roda o comando, a aprovação sai sem outra pergunta. Se foi com
   outra conta, o `ork` mostra qual é e espera a palavra.

Recusar a memória não fecha o PR. O `ork` diz qual é, e uma pessoa o fecha na forja. Se o PR for fechado sem merge, o
`ork` não abre outro: recuse o pedido e, se a memória ainda for necessária, envie outra.

##### O que fica visível no repositório da rede

O repositório da rede é privado, e todos os maestros da empresa o leem. O PR mostra:

- tenant, time, título, importância, contexto, tags e hash do envio;
- a conta que o abriu, que é a do autor.

O conteúdo não vai para o PR. Os campos aparecem antes da aprovação e continuam visíveis se a memória for recusada ou se
o PR for fechado. Não ponha no título o que só o time pode ler.

##### Quando o PR não é aberto

Se a instância recebeu a memória e o PR falhou, ela continua na fila. `ork memory time fila` e o `ork doctor` dizem que
falta só o PR.

| Situação | O que fazer |
| --- | --- |
| `memory.mandatory.branch-refused`: a forja recusou a branch | Conferir se a sua conta pode criar branches no repositório da rede. O `ork` tenta de novo |
| `forja.*`: a forja recusou o PR, ou o `ork` não conseguiu ler o repositório | Conferir o login e a permissão da sua conta na forja. O `ork` tenta de novo |
| `memory.mandatory.uncertain`: a forja não respondeu, ou o Git desta máquina falhou | Nada: o `ork` tenta de novo e procura o PR antes de abrir outro. Se continuar, conferir a rede e rodar `git --version` |
| `memory.publication.account-mismatch`: a conta com login na forja não é a da inscrição | Entrar na forja com a conta da inscrição e rodar `reenviar` |
| `memory.registration.repository-public`: o repositório da rede está público | Pedir a quem administra a rede que o torne privado e rodar `reenviar` |
| `memory.mandatory.repository-changed`: a inscrição aponta outro repositório | Conferir a inscrição com `ork network empresa status`. Se ela não voltar ao repositório da prévia, descartar o envio e marcar a memória de novo |
| `memory.mandatory.branch-conflict`: a branch do PR já existe com outro documento | Pedir a quem administra a rede que confira e apague a branch, e rodar `reenviar` |

Nas quatro últimas situações, o `ork` não tenta de novo sozinho. Para tentar na hora, rode
`ork memory time reenviar <request_id>`. `descartar` tira o envio da fila, mas não apaga a
memória da instância. Sem o PR, ela só pode ser recusada na revisão.

##### Quando um dado privado impede a confirmação

`confirmar` recusa a obrigatória com `memory.mandatory.private-data` quando reconhece dado privado ou segredo num campo
do PR. A recusa sai antes da pergunta e diz o campo e o tipo, sem o valor:

- **No título, no contexto ou nas tags:** mude o campo com `ork memory time marcar --rascunho <id>` e confirme de novo.
- **Em `tenant_id` ou `team_id`:** esses valores vêm do destino. Em geral, o nome da empresa ou do time está na sua lista
  de dados privados. Tire o termo da lista, ou indique outra com `ORK_TERMOS_PRIVADOS`.

O formato de nome de máquina, como o que termina em `-desktop`, só é recusado no título. Nos outros campos ele é aceito,
porque um sistema ou um time pode ter um id assim. Para recusar o nome de uma máquina neles, ponha-o na sua lista.

Nas outras importâncias, o dado privado gera só um aviso na prévia, porque nada vai para a forja.

#### O que cada recusa da revisão pede

| Motivo | O que fazer |
| --- | --- |
| `memory.identity.operation-unsupported` | Atualizar o `orkmind` desta máquina |
| `memory.instance.undeclared` | Pedir ao operador que rode `declare` na instância com a versão atual do `orkmind` |
| `memory.access.profile-forbidden` | Conferir o seu perfil com `conferir`. Se o envio está na fila, rodar depois `refazer`: a gravação direta de quem virou Builder ou Mantenedor segue para a revisão |
| `memory.review.request-unknown` | Copiar o hash inteiro de `revisar` ou, se a memória é sua, de `pedidos` |
| `memory.review.already-decided` | Rodar `revisar` com o hash, para ver a decisão. A primeira vale |
| `memory.decision.request-altered` e `memory.review.request-invalid` | Avisar o operador. O pedido não pode ser aprovado, e o autor pode enviar a memória de novo |
| `memory.decision.merge-missing` | Aprovar depois do merge, ou recusar a memória |
| `memory.decision.merge-mismatch` | Conferir o PR com quem administra a rede. O pedido continua aguardando |
| `memory.decision.uncertain` | Rodar `revisar` com o hash, porque a decisão pode já estar gravada |
| `memory.decision.profile-uncertain` | Rodar o mesmo `perfil` de novo. Repetir é seguro |
| `memory.member.unknown` | Conferir o `person_id`. Se a pessoa não está no time, pedir o vínculo ao operador |

O que `revisar` lê da instância não é gravado em disco nem no ledger da thread.

### Memória obrigatória no GOAL (RM-121 F6a)

O GOAL de um item do roadmap recebe, com o conteúdo inteiro, as memórias obrigatórias que o time aprovou. O contrato está em
[Leitura do time](../referencia/contratos/leitura-do-time-rm121.md), e todas as opções dos comandos, na
[Referência do CLI](../referencia/cli.md).

#### O que precisa estar pronto

- O destino do time e a chave desta máquina, como em [Preparar a máquina](#preparar-a-máquina), e o cadastro dela na
  instância. Qualquer perfil com vínculo ativo no time lê, inclusive Leitor.
- O projeto na inscrição da rede da empresa. O `ork` compara a inscrição com o remoto `origin` do projeto.
- Um `orkmind` com a operação `memory.list`. A versão 0.7.0 ainda não a tem, e ela chega na versão seguinte do OrkMind.
- Uma instância em que o operador do time rodou `declare` com essa versão seguinte. Numa instância já declarada, ele
  precisa rodar `declare` de novo.

Sem isso, o GOAL segue sem as regras. A saída diz o motivo, menos em dois casos: quando nenhum time está configurado e quando a
inscrição não inclui o projeto. No segundo, quem avisa é o `ork memory status`.

#### Quando o GOAL recebe as regras

O `ork` lê o time a cada `ork phase run <thread> GOAL` de uma thread de item do roadmap, em todo modo, menos #Fast. O
`--dry-run` também lê. As outras fases não leem: elas seguem o que o GOAL registrou.

A thread é de um item quando vale uma destas condições:

- ela foi criada com `ork thread new <nome> --roadmap RM-NNN`;
- o item foi reservado para ela com `ork roadmap pegar RM-NNN --thread <thread>`;
- o nome dela cita um item que existe, como `rm121f6a`. O nome vale só para esta leitura e não reserva o item.

Se o nome ou o pedido cita um item e nenhuma das três vale, a saída mostra o comando que liga a thread:

```bash
ork roadmap pegar RM-121 --thread <thread>
```

Depois de ligar, rode o GOAL de novo.

#### O que vai no prompt

As regras ficam no fim do prompt, entre uma linha de início e uma de fim. Cada uma traz título, origem `time`, contexto,
camadas, documentação e conteúdo. O prompt pede que o agente siga cada regra, registre no GOAL como ela se aplica e cite a
documentação, sem copiar o texto.

Para a regra chegar com o link, quem escreve a memória põe no conteúdo uma linha assim:

```text
Documentação: https://docs.example.com/engenharia/chamadas-externas
```

`Documentacao:` e `Documentation:` também valem. Sem uma linha assim, o `ork` usa os endereços `https://` e `http://` do
resto do conteúdo. Sem nenhum endereço, a regra entra do mesmo jeito, com o aviso de que não cita documentação. A prévia de
`ork memory time confirmar` dá esse aviso antes do envio, e você ainda pode confirmar.

| Limite | Valor |
| --- | --- |
| Memórias, somando os times | 50 |
| Texto das memórias | 40.000 caracteres |
| Prompt inteiro, com as regras | 96 KiB |
| Espera pela instância | 15 segundos por time e 30 no total |

As aprovadas há menos tempo entram primeiro. Nenhuma é cortada: a que não cabe fica fora, e as seguintes são tentadas. O
prompt diz quantas ficaram fora e cita os títulos, até 2.000 caracteres. Um prompt que já passa de 96 KiB sozinho sai sem
nenhuma regra e diz quantas ficaram fora.

#### Quando o time falta

O GOAL não para por causa do time. O que faltou aparece em quatro lugares:

| Onde | O que mostra |
| --- | --- |
| No prompt | Quantos times ou memórias faltaram e o motivo, com o pedido de registrar isso no GOAL |
| Na saída de `ork phase run` | Quantas regras entraram, quantas foram enviadas por outra pessoa, o que faltou e a próxima ação |
| No `ork doctor` | O check `leitura do time`, com uma linha por time cuja última leitura falhou ou deixou memória fora por não conferir ou por ter um segredo. Ele só avisa |
| No `ork memory status` | Por time: se a inscrição inclui o projeto, a hora e as quantidades da última leitura e o motivo |

O `ork` não repete a leitura que falhou. Depois de corrigir a causa, teste sem despachar nada:

```bash
ork memory status --sondar
```

O comando lê agora os times do projeto e mostra as quantidades e os motivos, sem título nem conteúdo. Ele não depende do
regime da memória local. Com `--json`, o resultado fica no campo `time`. Para o GOAL receber as regras, rode-o de novo.

#### O que cada motivo da leitura pede

| Motivo | O que fazer |
| --- | --- |
| `memory.query.invalid`, `memory.identity.operation-unsupported`, `memory.transport.invalid` e `memory.transport.mismatch` | Atualizar o `orkmind` desta máquina |
| `memory.instance.undeclared` | Pedir ao operador que rode `declare` na instância com a versão atual do `orkmind` |
| `memory.instance.unavailable` | Conferir a rede até a instância e repetir. Se continuar, avisar o operador do time: a conexão com o banco falhou |
| `memory.transport.timeout` | Conferir a rede até a instância |
| `memory.transport.unavailable` | Instalar o `orkmind`, ou informar o caminho com `ork memory time configurar --orkmind` |
| `memory.transport.secret` | Atualizar o `orkmind` e avisar o operador: a resposta trazia parte da conexão e foi descartada |
| `memory.configuration.missing` | Conferir o arquivo do segredo: seu, em 0600 e com uma linha só |
| `memory.destination.invalid` | Conferir `time-destinos.json`: seu, em 0600, sem link simbólico e no formato que `configurar` grava |
| `memory.identity.enrollment-missing` | Conferir a inscrição com `ork network empresa status` e, se faltar o aceite, rodar `ork network empresa aceitar` |
| `memory.identity.host-mismatch` | Pedir a quem administra a rede uma inscrição com a conta da mesma forja |
| `memory.identity.key-missing` | Rodar `ork memory time declarar` e pedir o cadastro ao operador |
| `memory.identity.key-invalid` | Conferir `time/maquina.key`: seu, em 0600, numa pasta em 0700. Se o conteúdo estiver danificado, rodar `declarar --nova-chave` e pedir outro cadastro |
| `memory.identity.machine-unknown`, `memory.identity.person-unknown` e `memory.access.forbidden` | Pedir ao operador o cadastro da máquina, da pessoa ou do vínculo |
| `memory.list.item-mismatch` | Avisar o operador: a memória não confere com o pedido assinado, a assinatura ou a evidência do merge. As outras não são afetadas |
| `memory.list.item-secret` | Avisar quem aprovou a memória, para o time tirar o segredo dela. As outras não são afetadas |
| `memory.list.unexpected` | Rodar `ork memory status --sondar`. Se o erro continuar, abrir uma issue no repositório do `ork`, sem o nome do time nem o texto de uma memória |
| Qualquer outro | Fazer o que a saída diz ou falar com o operador do time |

Só o operador tira uma memória do time, no banco da instância. O `ork` não tem comando para isso.

#### Quem pode ler o texto

- O prompt com as regras é gravado em `.orkastery/threads/<thread>/prompts/`, em 0600: só a sua conta nesta máquina lê o
  arquivo. O texto também vai para o runtime da sessão, como o resto do prompt.
- O `ork` não guarda outra cópia. O resultado da leitura, em `time/`, na pasta do usuário, tem só tenant, time, hora,
  quantidades e motivo. O ledger da thread tem quantidades, motivos e os hashes dos pedidos.
- A telemetria retira as regras do prompt antes de exportá-lo, como diz o
  [guia de telemetria](telemetria-opentelemetry.pt-BR.md#conteúdo-de-prompts).
- `ork retry run` e a retomada usam o prompt já gravado, sem ler o time de novo.

---

## 5. A propriedade que os dois regimes precisam preservar

Esta é a razão de o bloco de memória existir, e o teste que ele tem que passar:

> Um prompt de fase carrega **100 por cento** das decisões fechadas da thread, venham elas do
> `thread.json` (regime `files`) ou da coleção `decision` (regime `orkmind`).

A injeção **troca de fonte, não de garantia**. É por isso que ligar ou desligar o OrkMind não
muda o fluxo de quem lê o handoff, não muda o que o agente recebe de decisões fechadas, e não
muda o resultado da condução. Muda o custo de recuperar o que ficou de fora.

Se algum dia o OrkMind sumir do ecossistema, o Orkastery continua inteiro. Foi projetado assim
de propósito.

### Verificação após contenção da I-06

A suíte usa fixtures temporárias e drivers isolados. O teste de integração operacional foi
substituído; `ORK_I06_REQUIRE_REAL_DATABASE=1` não habilita migração no teste.
A ponte e o G3 instalado são exercitados com store em memória, sem banco operacional.
Recibos históricos do GO permanecem na I-06 e não representam nova observação real.
O incidente de 36 eventos na thread protegida permanece append-only; não é reparado
apagando eventos ou entries. Policy block exige correções comprovadas e CHECK completo.

### Preparação prospectiva e contrato de tentativa

`memory migrate --operacao-id ID` recupera recibos terminais de sucesso e falha com
`replay: true`. O mesmo ID retoma somente entradas ainda sem recibo. Para retentar uma
falha terminal, usar outro ID; sem ID o comando gera uma tentativa nova. A saída distingue
recuperação de execução; eventos históricos permanecem no ledger.

O preparo `memory-prospective --dry-run` exige recibo integral com modo `0600`, proprietário
atual e SHA-256 fornecido em `--recibo-sha256`, além de `--operadora`, `--escopo`, `--agente`
e `--tenant-nativo`. O tenant nativo é comparado ao rótulo do snapshot; `tags.project`
continua vinculada ao tenant lógico do manifesto. IDs e hashes privados chegam pelo
recibo, sem constantes no pacote. A API devolve o plano integral para arquivo restrito;
o CLI mostra apenas resumo. `--apply` permanece indisponível.

A proposta conserva todas as colunas, ACL e visibilidade `private`. O marcador in-band
`orkastery_prospective` guarda `historicalOrigin: unknown`, autoria prospectiva `agent`,
revisão de código, hash do recibo e original integral serializado com hash. O sync normal
valida esse contrato e retorna duplicate sem reescrever marcador, recibo ou ACL.
Fingerprints comprovam integridade do contrato, sem autenticar a autoria histórica.

O ensaio `orkmind_prospective.rehearse` aceita somente PostgreSQL sintético por socket
isolado, sem rede. Trava os três IDs em ordem, compara snapshot integral/versões/ACL,
usa `GovernedStore.update` com requester identificado e grava sidecar privado integral
na mesma transação. O rollback compensatório compara o estado resultante, restaura o
payload por updates governados, incrementa versões e preserva recibos anteriores.
Positivos possuem autor sintético previamente estabelecido; órfãs são recusadas.
A API instalada não oferece autoridade administrativa nomeada para as três órfãs.
A reconciliação integral permanece pendente: omitir requester após recusa ou ampliar
visibilidade não são opções autorizadas. Antes de expandir autoridade fora do escopo original,
o perfil explícito de fábrica permite avaliar C1..C4 sem atualizar essas rules. Nenhuma reconciliação,
migração global, ativação do cron ou onboarding operacional foi feita nesta rodada.

### Retomada 4: fixture externa, integridade e limites de ativação

A mesma claim C37 e `npm --prefix core test` aceitam
`ORK_NATIVE_FIXTURE_RECEIPT=/tmp/ork-prospective-fixture-.../receipt.json` no ambiente isolado.
O recibo `ork.native-fixture/v1` valida dono, modo `0600`, diretório próprio `0700`, socket Unix,
localização sem alias, identidade aleatória registrada no PostgreSQL, tenant sintético,
container/imagem identificados e validade temporal. Não recebe DSN operacional ou credencial.
O consumidor não chama Docker nem sudo. Ausência de fixture e de runtime local resulta em
`runtime.unavailable`, com falha do teste; não existe conversão em aprovado ou skip.

O provisionador opcional de desenvolvimento é `core/dist-test/test/native-fixture.js prepare
<responsável>`, após `npm --prefix core run build:test`. Ele usa somente imagem local identificada,
`--pull=never`, rede `none`, UID/GID do executor, armazenamento temporário e mount do socket recém
criado. O condutor prepara e limpa a fixture externa com `native-fixture.js cleanup <recibo>`;
recebe recibos de dono e cleanup. O prazo do recibo impede novos ensaios após expirar, mas não
substitui a limpeza. O teste que cria uma fixture local a limpa em `finally`. Cada ensaio usa um
schema UUID próprio, removido ao terminar; não limpa uma base compartilhada por confiar no nome.

O marcador prospectivo rejeita autoria `human` em qualquer caixa e mantém `source: agent`.
Adulteração é `memory.prospective.marker-invalid`, separada de transporte. Campos vêm de
`core/assets/orkmind-native-schema.json`; a ponte compara esse contrato com `MemoryEntry.model_fields`
antes do uso. Drift aditivo ou subtrativo falha em `memory.native.schema-mismatch`. TS e Python
comparam scope e exigem `protected` estritamente falso. Um recibo de rollback não pode ser
reutilizado como original: phase e rollbackOf são conferidos antes de qualquer update.

A prova nativa usa vetor inteiramente sintético de 1.024 dimensões e marcador de 22.909 bytes
por entrada, maior que o tamanho observado anteriormente. O recibo integral mediu 204.004 bytes;
uma execução de aplicação, leitura e seis syncs mediu cerca de 150 ms. O ensaio impõe limite
local de dez segundos para esse trecho. Isso prova essa carga nessa fixture, não um máximo do
backend ou uma estimativa operacional. A tentativa de 1.536 dimensões foi recusada pelo schema
nativo de 1.024. O snapshot original permanece integral e não alimenta fixtures. Negativas
nativas com marcador reduzido/adulterado comparam integralmente dados e recibos das tabelas.

A redação conserva custo linear ao tratar `://` dentro de credenciais. Texto sem separador
entre URLs pode ter os mesmos bytes de uma senha com esquemas e arrobas. Pela prioridade de
confidencialidade do aceite técnico G5 do condutor, o grupo ambíguo é redigido até a última
arroba; partes públicas podem se perder. A antiga expectativa de preservar URLs coladas byte a
byte foi alterada explicitamente em D21 e nas provas. URLs separadas por espaço, aspas, vírgula,
ponto e vírgula ou parênteses mantêm suas fronteiras. Esse aceite técnico não é score humano.

O perfil `fabrica` foi provado no CLI com PostgreSQL sintético: tenant efetivo, decisões de
human_gate confirmado, handoffs pelo G3 instalado, migração com original integral e recall
nativo por tags. As três rules sintéticas órfãs permaneceram intactas; sync integral, com
aceite sintético específico, recusou as três colisões. A escolha do perfil não conclui I-06:
a aceitação operacional dos critérios originais, CHECK, B4 integral e SHIP continuam pendentes.
Nenhuma nova ACL, auth externa, regra humana ou autoridade administrativa foi criada.

Publicação automática e pulse usam `ork activation`, com lease, hashes de plano/aceite/runtime,
recibo durável e disable compensatório. `monitor/pulse-write-scope.json` declara candidatos;
rebuild de `core/dist` sozinho não concede escrita. Alertas e deduplicação da I-01 continuam
em observação, e o contrato de MASTER da I-05 permanece intacto. Desativar conserva histórico.

## 6. Company Brain: memória não é autoridade

Desde o C1, o Ork pode capturar e consultar no OrkMind o recorte operacional da factory. O contrato inclui portfólio, fases, pedidos HITL, decisões, resultados, claims e artefatos. Isso amplia continuidade e descoberta; não amplia permissão.

Quatro fronteiras precisam permanecer visíveis:

1. **identidade** — é derivada do transporte autenticado, nunca escolhida em texto, username decorativo ou payload;
2. **acesso** — ACL é revalidada em cada leitura/escrita, inclusive para referência, backlink, cache, contagem e export;
3. **concorrência** — documentos e decisões editáveis usam revisão esperada; conflito preserva a versão vigente;
4. **ativação** — escrever no Brain pelo Ork exige plano com hash, aceite explícito, lease, receipt e readback.

Captura idempotente não significa escrita invisível. Outbox e receipts permitem distinguir intenção, tentativa, confirmação e reconciliação. Rollback é compensatório e conserva história. Uma DSN configurada não prova conexão; um health check não prova leitura autorizada; um teste com fixture não prova o backend operacional.

Hermes, OpenClaw, Claude Code e Codex chegam ao mesmo núcleo por adaptadores finos. A paridade exigida é de contrato, identidade e resultado, não de interface. No C1, os quatro hosts retornaram o mesmo conjunto de 13 entidades; esse readback encerra a prova do recorte, não os futuros B3–B7.

---

## 7. O loop de aprendizado (I-55)

A lição das threads fechadas volta sozinha no ciclo seguinte, em qualquer regime de memória. Ela
sai dos arquivos que o MASTER já grava (`POSTMORTEM.json` e `master-log.json`), não de prosa.

- **Onde volta:** no GOAL e no PLAN de toda thread nova do mesmo produto, como um item de
  `Memoria injetada` com a origem declarada. Com o OrkMind ligado, o GOAL já recebe a lição da
  coleção `learning`, e o agregado só entra no PLAN. A thread corrente nunca aprende consigo mesma.
- **O que diz:** os três bloqueios que mais apareceram e as duas classes de falha que mais
  fecharam thread, cada um com o comando que o evita, e as últimas notas de 1 a 3 com a
  justificativa do MASTER.
- **Quem ensina:** só thread fechada pelo MASTER, inclusive a aceita por omissão. `sem-falha` e
  `outra` não entram na recorrência; nota 0, que na prática é órfã encerrada, não é lição.

Quando a mesma falha aparece em **3 ou mais threads nos últimos 30 dias**, o `ork master` que
fecha a thread registra uma **proposta de policy** no ledger do projeto (`policy_proposta`),
uma vez por janela, com as threads que a sustentam. Proposta não bloqueia nada: ela vira policy
só quando o dono a declara em `policies:` no `orkastery.yaml`.

```bash
ork licoes          # o que volta no próximo GOAL e PLAN, e as propostas em vigor
ork licoes --json   # o mesmo, para agentes
```
