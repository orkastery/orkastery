/**
 * RM-121 F3: para qual instância do Time este usuário envia, e quem ele é no contrato de identidade.
 *
 * O destino fica em `time-destinos.json`, na pasta do usuário do `ork`. O arquivo diz qual programa recebe a
 * conexão, então dono, permissão, link simbólico e formato são conferidos a cada leitura. Ele guarda só o nome do
 * arquivo de segredo: este módulo não abre a conexão e não chama o `orkmind`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { comDiretorioValidado } from './acesso-diretorio-validado';
import { PREFIXO_DO_ARQUIVO_DA_DSN, arquivoDaDsnValido } from './dsn-da-memoria';
import { pastaDoUsuario } from './maquina';
import { AdesaoRedeEmpresa, adesaoRedeEmpresa } from './rede-empresa-config';
import type { ForjaDaEmpresa } from './rede-empresa-contrato';
import { normalizarProjeto } from './rede-empresa-projeto';

export const CONTRATO_DOS_DESTINOS = 'ork.time-destinos/v1' as const;
export const ARQUIVO_DOS_DESTINOS = 'time-destinos.json';
const LIMITE_DO_ARQUIVO = 1024 * 1024;

export interface DestinoDoTime {
  inscricaoId: string;
  tenantId: string;
  timeId: string;
  /** Caminho absoluto do executável do `orkmind`. */
  orkmind: string;
  /** Nome de um arquivo de `~/.orkastery/segredos/`. Nunca a conexão. */
  segredo: string;
}

export type MotivoDoDestino =
  | 'memory.destination.missing'
  | 'memory.destination.ambiguous'
  | 'memory.destination.invalid'
  | 'memory.identity.enrollment-missing'
  | 'memory.identity.host-mismatch';

const recusar = (motivo: MotivoDoDestino): never => { throw new Error(motivo); };
const codigoDe = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const ehObjeto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const soEstasChaves = (v: Record<string, unknown>, chaves: readonly string[]): boolean =>
  Object.keys(v).sort().join() === [...chaves].sort().join();

/** `tenant_id` e `team_id` do contrato `orkmind.team-identity/v1`. */
const idDoContrato = (v: unknown): v is string => typeof v === 'string' && v.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(v);
const idDaInscricao = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const caminhoAbsoluto = (v: unknown): v is string => typeof v === 'string' && path.isAbsolute(v) && !/\p{Cc}/u.test(v);
const nomeDeSegredo = (v: unknown): v is string => typeof v === 'string' && arquivoDaDsnValido(PREFIXO_DO_ARQUIVO_DA_DSN + v);

const ehDestino = (v: unknown): v is DestinoDoTime => ehObjeto(v) &&
  soEstasChaves(v, ['inscricaoId', 'tenantId', 'timeId', 'orkmind', 'segredo']) &&
  idDaInscricao(v.inscricaoId) && idDoContrato(v.tenantId) && idDoContrato(v.timeId) && caminhoAbsoluto(v.orkmind) &&
  nomeDeSegredo(v.segredo);

/** A barra e os dois-pontos cabem nos ids, então o par é comparado como lista. */
const parDe = (d: DestinoDoTime): string => JSON.stringify([d.tenantId, d.timeId]);

function destinosDoTexto(texto: string): DestinoDoTime[] {
  let v: unknown;
  try { v = JSON.parse(texto); } catch { return recusar('memory.destination.invalid'); }
  if (!ehObjeto(v) || !soEstasChaves(v, ['contrato', 'destinos']) || v.contrato !== CONTRATO_DOS_DESTINOS ||
    !Array.isArray(v.destinos) || !v.destinos.every(ehDestino) ||
    new Set(v.destinos.map(parDe)).size !== v.destinos.length) return recusar('memory.destination.invalid');
  return v.destinos;
}

/** Os destinos gravados. Sem o arquivo, lista vazia; inseguro ou fora do formato, recusa. */
export function lerDestinos(env: NodeJS.ProcessEnv = process.env): DestinoDoTime[] {
  let texto: string;
  try {
    // O caminho real aceita uma casa atrás de link simbólico; o arquivo em si não pode ser um.
    texto = comDiretorioValidado(fs.realpathSync(pastaDoUsuario(env)), (pasta) =>
      // Sem `O_NONBLOCK`, abrir um FIFO com este nome pararia o processo.
      pasta.comArquivo(ARQUIVO_DOS_DESTINOS, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK, (arquivo) => {
        const st = arquivo.estatuto;
        if (st.uid !== process.getuid?.() || (st.mode & 0o7777) !== 0o600 || st.size > LIMITE_DO_ARQUIVO) {
          recusar('memory.destination.invalid');
        }
        return arquivo.lerArquivo().toString('utf8');
      }));
  } catch (e) {
    return codigoDe(e) === 'ENOENT' ? [] : recusar('memory.destination.invalid');
  }
  return destinosDoTexto(texto);
}

function executavel(caminho: string): boolean {
  try {
    fs.accessSync(caminho, fs.constants.X_OK);
    return fs.statSync(caminho).isFile();
  } catch { return false; }
}

/**
 * Grava o destino no lugar do que tiver o mesmo tenant e time, e devolve a lista. Só aqui o `orkmind` precisa
 * existir: na leitura, um programa que sumiu é falha da entrega, e o envio continua na fila.
 */
export function gravarDestino(destino: DestinoDoTime, env: NodeJS.ProcessEnv = process.env): DestinoDoTime[] {
  if (!ehDestino(destino) || !executavel(destino.orkmind)) recusar('memory.destination.invalid');
  // Um arquivo recusado na leitura não é trocado: o usuário decide o que fazer com ele.
  const destinos = [...lerDestinos(env).filter((d) => parDe(d) !== parDe(destino)), { ...destino }]
    .sort((a, b) => (parDe(a) < parDe(b) ? -1 : 1));
  const bytes = JSON.stringify({ contrato: CONTRATO_DOS_DESTINOS, destinos }, null, 2) + '\n';
  if (Buffer.byteLength(bytes) > LIMITE_DO_ARQUIVO) recusar('memory.destination.invalid');
  fs.mkdirSync(pastaDoUsuario(env), { recursive: true, mode: 0o700 });
  comDiretorioValidado(fs.realpathSync(pastaDoUsuario(env)), (pasta) => {
    const temporario = `.${ARQUIVO_DOS_DESTINOS}.${randomUUID()}.tmp`;
    try {
      pasta.criarArquivoExclusivo(temporario, 0o600, (arquivo) => {
        arquivo.escreverArquivo(bytes);
        arquivo.sincronizar();
      });
      pasta.renomear(temporario, ARQUIVO_DOS_DESTINOS);
    } finally {
      if (pasta.estatuto(temporario)) pasta.remover(temporario);
    }
    pasta.sincronizar();
  });
  return destinos;
}

/** O destino do par pedido. Tenant e time só podem faltar quando sobra um destino só. */
export function escolherDestino(pedido: { tenantId?: string; timeId?: string } = {},
  env: NodeJS.ProcessEnv = process.env): DestinoDoTime {
  const achados = lerDestinos(env).filter((d) =>
    (pedido.tenantId === undefined || d.tenantId === pedido.tenantId) &&
    (pedido.timeId === undefined || d.timeId === pedido.timeId));
  if (achados.length > 1) recusar('memory.destination.ambiguous');
  return achados[0] ?? recusar('memory.destination.missing');
}

/** Forja e host como o contrato os escreve: minúsculas, e a porta só quando não é a padrão. */
function forjaEHost(forja: ForjaDaEmpresa, host: string, caminho: string): string {
  const { referencia } = normalizarProjeto({ forja, host, caminho });
  return `${referencia.forja}:${referencia.host}`;
}

/**
 * O `person_id` da inscrição ativa da RM-089: forja e host do repositório da rede da empresa e o número da conta.
 * O login não entra, porque pode mudar.
 */
export function personIdDaInscricao(inscricaoId: string, env: NodeJS.ProcessEnv = process.env): string {
  let adesao: AdesaoRedeEmpresa | null;
  try { adesao = adesaoRedeEmpresa(inscricaoId, env); } catch { return recusar('memory.identity.enrollment-missing'); }
  if (adesao?.estado !== 'ativa') return recusar('memory.identity.enrollment-missing');
  const { empresa, maestroRef } = adesao;
  let daRede: string, daConta: string;
  try {
    daRede = forjaEHost(empresa.forja, empresa.host, empresa.caminho);
    daConta = forjaEHost(maestroRef.forja, maestroRef.host, empresa.caminho);
  } catch { return recusar('memory.identity.host-mismatch'); }
  if (daRede !== daConta) recusar('memory.identity.host-mismatch');
  return `${daRede}/${maestroRef.accountId}`;
}
