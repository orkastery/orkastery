/**
 * RM-121 F3: a chave Ed25519 desta máquina e a declaração assinada com ela.
 *
 * A chave fica em `time/maquina.key`, na pasta do usuário do `ork`, e nunca sai da máquina. Ler não cria nada: só
 * `ork memory time declarar` cria a chave, e só o pedido explícito a troca. A troca muda o `machine_id`, e a máquina
 * precisa de outro cadastro em cada instância. Por isso, chave danificada é recusada e fica como está.
 */
import * as fs from 'node:fs';
import { KeyObject, createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { AcessoDiretorioValidado, InjecaoDoAcessoRelativo, comDiretorioValidado } from './acesso-diretorio-validado';
import { pastaDoUsuario } from './maquina';
import { DestinoDoTime, personIdDaInscricao } from './team-destination';
import { DeclaracaoDaMaquina, chavePublicaDaMaquina, machineIdDaChavePublica, montarDeclaracao } from './team-identity-contract';

/** Pasta da chave e da fila. */
export const PASTA_DO_TIME = 'time';
export const ARQUIVO_DA_CHAVE = 'maquina.key';
/** Uma chave Ed25519 em PEM tem 119 bytes. */
const LIMITE_DA_CHAVE = 4096;
const SEM_HARD_LINK: ReadonlySet<string | undefined> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

export interface MaquinaDoTime { machineId: string; chave: KeyObject }
export type MotivoDaChave = 'memory.identity.key-missing' | 'memory.identity.key-invalid';

const recusar = (motivo: MotivoDaChave): never => { throw new Error(motivo); };
const codigoDe = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;
const emPem = (chave: KeyObject): string => chave.export({ format: 'pem', type: 'pkcs8' }).toString();

/** Só o PEM que este módulo grava é aceito: conteúdo cortado, a mais ou de outro tipo de chave é recusado. */
function maquinaDoPem(texto: string): MaquinaDoTime {
  const chave = createPrivateKey(texto);
  const machineId = machineIdDaChavePublica(chavePublicaDaMaquina(chave));
  return emPem(chave) === texto ? { machineId, chave } : recusar('memory.identity.key-invalid');
}

/** Abre a pasta `time`. Sem ela, `null`; link simbólico, outro dono ou outro modo, recusa. */
function comPastaDoTime<T>(env: NodeJS.ProcessEnv, injecao: InjecaoDoAcessoRelativo,
  executar: (pasta: AcessoDiretorioValidado) => T): T | null {
  // O caminho real aceita uma casa atrás de link simbólico; a pasta `time` em si não pode ser um.
  return comDiretorioValidado(fs.realpathSync(pastaDoUsuario(env)), (usuario) => {
    const st = usuario.estatuto(PASTA_DO_TIME);
    if (!st) return null;
    // O bit setgid pode vir da pasta de cima e não abre acesso.
    if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700) recusar('memory.identity.key-invalid');
    const pasta = usuario.subdiretorio(PASTA_DO_TIME);
    if (!pasta) return null;
    try { return executar(pasta); } finally { pasta.fechar(); }
  }, injecao);
}

/** A chave gravada. Nunca cria: sem ela, `key-missing`; insegura ou danificada, `key-invalid`. */
export function lerChaveDaMaquina(env: NodeJS.ProcessEnv = process.env, injecao: InjecaoDoAcessoRelativo = {}): MaquinaDoTime {
  let maquina: MaquinaDoTime | null;
  try {
    maquina = comPastaDoTime(env, injecao, (pasta) =>
      // Sem `O_NONBLOCK`, abrir um FIFO com este nome pararia o processo.
      pasta.comArquivo(ARQUIVO_DA_CHAVE, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK, (arquivo) => {
        const st = arquivo.estatuto;
        // A contagem de hard links fica de fora: uma queda antes de remover o temporário deixa dois.
        if (st.uid !== process.getuid?.() || (st.mode & 0o7777) !== 0o600 || st.size > LIMITE_DA_CHAVE) {
          recusar('memory.identity.key-invalid');
        }
        return maquinaDoPem(arquivo.lerArquivo().toString('utf8'));
      }));
  } catch (e) {
    return recusar(codigoDe(e) === 'ENOENT' ? 'memory.identity.key-missing' : 'memory.identity.key-invalid');
  }
  return maquina ?? recusar('memory.identity.key-missing');
}

/** Cria o arquivo em 0600, só se o nome estiver livre. Se a escrita falhar, o arquivo incompleto sai. */
function gravarArquivoNovo(pasta: AcessoDiretorioValidado, nome: string, conteudo: string): void {
  let criado = false;
  try {
    pasta.criarArquivoExclusivo(nome, 0o600, (arquivo) => {
      criado = true;
      arquivo.escreverArquivo(conteudo);
      arquivo.sincronizar();
    });
  } catch (e) {
    if (criado) pasta.remover(nome);
    throw e;
  }
}

/** Gera uma chave, entrega o nome do temporário com ela e devolve a chave que ficou no disco. */
function gravarChaveNova(env: NodeJS.ProcessEnv, injecao: InjecaoDoAcessoRelativo,
  instalar: (pasta: AcessoDiretorioValidado, temporario: string, pem: string) => void): MaquinaDoTime {
  fs.mkdirSync(pastaDoUsuario(env), { recursive: true, mode: 0o700 });
  comDiretorioValidado(fs.realpathSync(pastaDoUsuario(env)), (usuario) => {
    try { usuario.criarDiretorio(PASTA_DO_TIME, 0o700); usuario.sincronizar(); }
    catch (e) { if (codigoDe(e) !== 'EEXIST') throw e; }
  }, injecao);
  comPastaDoTime(env, injecao, (pasta) => {
    const temporario = `.${ARQUIVO_DA_CHAVE}.${randomUUID()}.tmp`;
    const pem = emPem(generateKeyPairSync('ed25519').privateKey);
    gravarArquivoNovo(pasta, temporario, pem);
    try { instalar(pasta, temporario, pem); }
    finally { if (pasta.estatuto(temporario)) pasta.remover(temporario); }
    pasta.sincronizar();
  });
  return lerChaveDaMaquina(env, injecao);
}

/** A chave desta máquina, criada se ainda não existir. Com dois processos ao mesmo tempo, os dois ficam com a primeira. */
export function criarChaveDaMaquina(env: NodeJS.ProcessEnv = process.env, injecao: InjecaoDoAcessoRelativo = {}): MaquinaDoTime {
  try { return lerChaveDaMaquina(env, injecao); }
  catch (e) { if ((e as Error).message !== 'memory.identity.key-missing') throw e; }
  return gravarChaveNova(env, injecao, (pasta, temporario, pem) => {
    try {
      try { pasta.ligar(temporario, ARQUIVO_DA_CHAVE); }
      catch (e) {
        if (!SEM_HARD_LINK.has(codigoDe(e))) throw e;
        // Sem hard link, uma queda no meio desta escrita deixa a chave danificada, e só a troca explícita a refaz.
        gravarArquivoNovo(pasta, ARQUIVO_DA_CHAVE, pem);
      }
    } catch (e) { if (codigoDe(e) !== 'EEXIST') throw e; }
  });
}

/**
 * Troca a chave, mesmo danificada, por uma nova. Quem chama pede a confirmação: a máquina deixa de ser a cadastrada.
 * A pasta com dono ou modo errado continua recusada, porque trocar o arquivo não a corrige.
 */
export function trocarChaveDaMaquina(env: NodeJS.ProcessEnv = process.env, injecao: InjecaoDoAcessoRelativo = {}): MaquinaDoTime {
  return gravarChaveNova(env, injecao, (pasta, temporario) => pasta.renomear(temporario, ARQUIVO_DA_CHAVE));
}

/**
 * A declaração desta máquina para a instância do destino. A pessoa é conferida antes da chave: sem inscrição ativa,
 * nada é criado nem trocado.
 */
export function declararMaquina(destino: DestinoDoTime, opcoes: { hora: Date; novaChave?: boolean },
  env: NodeJS.ProcessEnv = process.env): DeclaracaoDaMaquina {
  const personId = personIdDaInscricao(destino.inscricaoId, env);
  const { chave } = opcoes.novaChave === true ? trocarChaveDaMaquina(env) : criarChaveDaMaquina(env);
  return montarDeclaracao({ tenantId: destino.tenantId, personId, chave, hora: opcoes.hora });
}
