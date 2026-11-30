/**
 * I-51 (RM-047): esta maquina na fabrica.
 *
 * O nome e a adesao a fabrica compartilhada sao da MAQUINA, nao do projeto: o repositorio vai a
 * outras pessoas, e o clone de um contribuidor nao pode sair publicando estado no remoto. Por isso
 * os dois moram num arquivo do usuario, `~/.orkastery/maquina.json` (contrato `ork.maquina/v1`),
 * gravado por `ork fabrica entrar`. Arquivo e nao variavel de ambiente porque o cron e os gateways
 * nao carregam o perfil do shell, e a mesma maquina apareceria com dois nomes.
 *
 * Precedencia do nome: `--maquina`, `ORK_MAQUINA`, o arquivo, o hostname.
 * Precedencia da adesao: `ORK_FABRICA_COMPARTILHADA` (1 liga, 0 desliga), senao o arquivo.
 *
 * RM-047 (fronteira de confianca, P5): o `fabrica.compartilhada` do manifesto vem com o repositorio e
 * nao liga a publicacao desta maquina. Ele so diz que o time pede a fabrica compartilhada; o `ork`
 * avisa, e quem liga e a maquina, com `ork fabrica entrar` (ou a variavel de ambiente).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { msg } from './locale';

export const CONTRATO_CONFIG_DA_MAQUINA = 'ork.maquina/v1' as const;
const ARQUIVO = 'maquina.json';

/** Valores editáveis do usuário. O doctor valida cada um antes de usar. */
export interface TemporariosDaMaquina {
  inodesLivresMinimoPct?: unknown;
  espacoLivreMinimoPct?: unknown;
}

export interface ConfigDaMaquina {
  contrato: typeof CONTRATO_CONFIG_DA_MAQUINA;
  nome: string | null;
  fabricaCompartilhada: boolean;
  temporarios?: TemporariosDaMaquina;
  atualizadoEm: string;
}

/**
 * A pasta do usuario (`~/.orkastery`). `ORK_USUARIO_DIR` isola testes e `ork eval`; `ORKASTERY_HOME` e a casa do ork
 * que o registro das sessoes (`hitl-estado.ts`) ja seguia. RM-063 (fatia 3, achado b): a suite inteira roda com
 * `ORKASTERY_HOME` temporario, e o registro de projetos, a maquina e a rede passam a segui-lo tambem.
 */
export function pastaDoUsuario(env: NodeJS.ProcessEnv = process.env): string {
  return (env.ORK_USUARIO_DIR ?? '').trim() || (env.ORKASTERY_HOME ?? '').trim() ||
    path.join(os.homedir(), '.orkastery');
}

export function lerConfigDaMaquina(): ConfigDaMaquina | null {
  try {
    const bruto = JSON.parse(fs.readFileSync(path.join(pastaDoUsuario(), ARQUIVO), 'utf8')) as ConfigDaMaquina;
    if (bruto.contrato !== CONTRATO_CONFIG_DA_MAQUINA) return null;
    return { ...bruto, nome: typeof bruto.nome === 'string' && bruto.nome.trim() ? bruto.nome.trim() : null,
      fabricaCompartilhada: bruto.fabricaCompartilhada === true };
  } catch { return null; }
}

export function gravarConfigDaMaquina(mudanca: { nome?: string | null; fabricaCompartilhada?: boolean }): ConfigDaMaquina {
  const atual = lerConfigDaMaquina();
  const nome = mudanca.nome !== undefined ? (mudanca.nome ?? '').trim() || null : atual?.nome ?? null;
  if (nome !== null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(nome)) {
    throw new Error(`fabrica.maquina: nome de maquina invalido ("${nome}"); use letras, numeros, ponto, _ ou -`);
  }
  const config: ConfigDaMaquina = { contrato: CONTRATO_CONFIG_DA_MAQUINA, nome,
    fabricaCompartilhada: mudanca.fabricaCompartilhada ?? atual?.fabricaCompartilhada ?? false,
    ...(atual?.temporarios !== undefined ? { temporarios: atual.temporarios } : {}),
    atualizadoEm: new Date().toISOString() };
  const dir = pastaDoUsuario();
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${ARQUIVO}.${process.pid}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o644 });
  fs.renameSync(temp, path.join(dir, ARQUIVO));
  return config;
}

export function nomeDaMaquina(explicito?: string | null): string {
  return (explicito ?? '').trim() || (process.env.ORK_MAQUINA ?? '').trim() || lerConfigDaMaquina()?.nome || os.hostname();
}

/**
 * Esta maquina publica o estado da fabrica deste projeto (e le o das outras)? Decide a maquina: a
 * variavel de ambiente ou o `~/.orkastery/maquina.json`. O manifesto nao entra (RM-047, P5); o
 * parametro fica para quem chama dizer de que projeto se trata.
 */
export function fabricaCompartilhada(manifesto: { fabrica?: { compartilhada?: boolean } }): boolean {
  void manifesto;
  const env = (process.env.ORK_FABRICA_COMPARTILHADA ?? '').trim();
  if (env === '1') return true;
  if (env === '0') return false;
  return lerConfigDaMaquina()?.fabricaCompartilhada === true;
}

/**
 * RM-047 (P5): o manifesto pede a fabrica compartilhada e esta maquina nao entrou. Devolve o aviso,
 * com o comando que liga, ou `null`.
 */
export function avisoDaFabricaPedida(manifesto: { fabrica?: { compartilhada?: boolean } }): string | null {
  if (manifesto.fabrica?.compartilhada !== true || fabricaCompartilhada(manifesto)) return null;
  return msg().operacao.restante.fabrica.pedida;
}
