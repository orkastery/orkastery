/**
 * RM-121 F3 e F5: o check `fila do time` do `ork doctor`.
 *
 * Sai uma linha por destino, só com destino configurado ou item na fila. O check lê os arquivos da pasta do usuário e
 * mais nada: não envia, não chama a forja, não toma a trava da entrega, não limpa a fila e não termina troca. O pior
 * nível é `warn`, porque o doctor é conferido antes de despachar uma fase e a fila não pode parar uma.
 */
import { Check } from './types';
import { textosDoEnvio } from './locale-envio-ao-time';
import { duracao } from './rede-status';
import { emUmaLinha } from './saida-segura';
import { lerDestinos } from './team-destination';
import { ItemDaFila, ItemLegivel, lerDestinoDoPr, listarFila } from './team-queue';

const NOME = 'fila do time';
/** O que um `orkmind` sem o comando `request` responde: a recusa da 0.6.0 ou uma saída que não é do contrato. */
const ORKMIND_ANTIGO: ReadonlySet<string> = new Set(['memory.query.invalid', 'memory.transport.invalid']);

interface Grupo { tenantId: string; timeId: string; configurado: boolean; itens: ItemLegivel[] }
const chaveDe = (tenantId: string, timeId: string): string => JSON.stringify([tenantId, timeId]);

/** O motivo tipado ou o código do sistema. A mensagem do sistema fica de fora: ela traz o caminho da casa. */
const motivoDoErro = (e: unknown): string => {
  const { message, code } = e as NodeJS.ErrnoException;
  return /^memory\.[a-z.-]+$/.test(message) ? message : code ?? 'memory.queue.insecure';
};

/** O motivo da tentativa mais recente entre os itens que têm um. */
function ultimoMotivo(itens: readonly ItemLegivel[]): string | null {
  const comMotivo = itens.flatMap(({ estado }) => estado?.ultimoMotivo ? [estado] : []);
  const instante = (em: string | null) => em ? Date.parse(em) : 0;
  return comMotivo.reduce<typeof comMotivo[number] | null>((ultimo, estado) =>
    ultimo && instante(ultimo.ultimaTentativaEm) >= instante(estado.ultimaTentativaEm) ? ultimo : estado, null)?.ultimoMotivo ?? null;
}

/** A instância já tem a memória, e só falta o PR. Com o destino ilegível não dá para saber, e o motivo da fila diz isso. */
function esperaSoOPr({ requestId }: ItemLegivel, env: NodeJS.ProcessEnv): boolean {
  const pr = lerDestinoDoPr(requestId, env);
  return pr !== null && pr !== 'ilegivel' && pr.recebidoEm !== null;
}

function checarGrupo({ tenantId, timeId, configurado, itens }: Grupo, agora: Date, env: NodeJS.ProcessEnv): Check {
  const t = textosDoEnvio().doctor;
  const destino = t.destino(timeId, tenantId);
  if (!itens.length) return { nome: NOME, nivel: 'ok', detalhe: `${destino}: ${t.vazia}` };
  // `listarFila` devolve os itens do mais antigo ao mais novo. A data fica em ISO: quem imprime a localiza.
  const criado = itens[0].pedido.created_at;
  const esperam = itens.filter(({ estado }) => estado?.esperaBuilder).length;
  const semPr = itens.filter((item) => esperaSoOPr(item, env)).length;
  const motivo = ultimoMotivo(itens);
  const partes = [
    t.itens(itens.length), t.maisAntigo(criado, duracao(agora.getTime() - Date.parse(criado))), t.esperamBuilder(esperam),
    ...(semPr ? [t.esperamSoOPr(semPr)] : []), motivo ? t.ultimoMotivo(emUmaLinha(motivo)) : t.semMotivo,
    ...(configurado ? [] : [t.semDestino]),
  ];
  const correcao = !configurado ? t.correcaoDestino
    : motivo && ORKMIND_ANTIGO.has(motivo) ? t.correcaoAtualizar
      : esperam ? t.correcaoBuilder : t.correcaoEnviar;
  return { nome: NOME, nivel: 'warn', detalhe: `${destino}: ${partes.join('; ')}`, correcao };
}

/** As linhas da fila do time. Sem destino e sem item, nenhuma. */
export function checarFilaDoTime(opcoes: { env?: NodeJS.ProcessEnv; agora?: Date } = {}): Check[] {
  const { env = process.env, agora = new Date() } = opcoes;
  const t = textosDoEnvio().doctor;
  const avisos: Check[] = [];
  const avisar = (detalhe: string, correcao: string) => { avisos.push({ nome: NOME, nivel: 'warn', detalhe, correcao }); };

  const grupos = new Map<string, Grupo>();
  let destinosLidos = true;
  try {
    for (const { tenantId, timeId } of lerDestinos(env)) {
      grupos.set(chaveDe(tenantId, timeId), { tenantId, timeId, configurado: true, itens: [] });
    }
  } catch (e) {
    destinosLidos = false;
    avisar(t.destinosRecusados(motivoDoErro(e)), t.correcaoDestinos);
  }

  let itens: ItemDaFila[];
  try { itens = listarFila(env); }
  catch (e) {
    // Sem ler a fila, não dá para dizer que a de algum destino está vazia.
    avisar(t.filaRecusada(motivoDoErro(e)), t.correcaoFila);
    return avisos;
  }
  for (const item of itens) {
    if (!item.pedido) continue;
    const { tenant_id: tenantId, team_id: timeId } = item.pedido, chave = chaveDe(tenantId, timeId);
    // Com o arquivo de destinos ilegível, não se sabe se o destino falta.
    const grupo = grupos.get(chave) ?? { tenantId, timeId, configurado: !destinosLidos, itens: [] };
    grupo.itens.push(item);
    grupos.set(chave, grupo);
  }
  const ilegiveis = itens.filter((item) => !item.pedido).length;
  if (ilegiveis) avisar(t.ilegiveis(ilegiveis), t.correcaoIlegiveis);
  return [...[...grupos.values()].map((grupo) => checarGrupo(grupo, agora, env)), ...avisos];
}
