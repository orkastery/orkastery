/**
 * RM-121 F6a: o check `leitura do time` do `ork doctor`. A referência é `docs/referencia/contratos/leitura-do-time-rm121.md`.
 *
 * Sai uma linha por time configurado cuja última leitura falhou ou deixou memória fora, por não conferir ou por ter um
 * segredo. O check lê os arquivos da pasta do usuário e mais nada: não chama o `orkmind` nem lê o time de novo. O nível é
 * `warn`, porque o time fora do ar não impede o trabalho. O que não coube aparece no `ork memory status`.
 */
import { Check } from './types';
import { textosDoEnvio } from './locale-envio-ao-time';
import { textoDoMotivoDaLeitura, textosDaLeitura } from './locale-leitura-do-time';
import { DestinoDoTime, lerDestinos } from './team-destination';
import { LeituraGuardada, MotivoDaLeitura, leituraGuardada } from './team-list';

const NOME = 'leitura do time';

/** O que faltou na leitura, com o motivo de cada falta. Vazio quando não há o que avisar. */
function faltasDe({ motivo, naoConferem, comSegredo }: LeituraGuardada): { oQue: string; motivo: string }[] {
  const { semTime, memorias } = textosDaLeitura().bloco.faltou;
  if (motivo !== null) return [{ oQue: semTime, motivo }];
  const foraPor: [number, MotivoDaLeitura][] = [[naoConferem, 'memory.list.item-mismatch'], [comSegredo, 'memory.list.item-secret']];
  return foraPor.flatMap(([n, porque]) => (n > 0 ? [{ oQue: memorias(n), motivo: porque }] : []));
}

function checarTime(destino: DestinoDoTime, env: NodeJS.ProcessEnv): Check[] {
  const leitura = leituraGuardada(destino, env);
  const faltas = leitura ? faltasDe(leitura).map((falta) => ({ ...falta, texto: textoDoMotivoDaLeitura(falta.motivo) })) : [];
  if (!leitura || faltas.length === 0) return [];
  // A data fica em ISO: quem imprime a localiza.
  const frases = [textosDaLeitura().doctor.ultima(leitura.lidaEm), ...faltas.map(({ oQue, motivo, texto }) => `${oQue} (${motivo}): ${texto.mensagem}`)];
  return [{ nome: NOME, nivel: 'warn', detalhe: `${textosDoEnvio().doctor.destino(destino.timeId, destino.tenantId)}: ${frases.join('. ')}`,
    correcao: faltas.map(({ texto }) => texto.acao).join('; ') }];
}

/** As linhas da última leitura de cada time. Sem destino, sem leitura ou com a leitura inteira, nenhuma. */
export function checarLeituraDoTime({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}): Check[] {
  let destinos: DestinoDoTime[];
  // O check `fila do time` já avisa do arquivo de destinos que não pode ser lido.
  try { destinos = lerDestinos(env); } catch { return []; }
  return destinos.flatMap((destino) => checarTime(destino, env));
}
