/**
 * RM-121 F4: a casa que os testes da marcação usam, com inscrição ativa, chave, conexão, destino e `orkmind` de teste.
 * Nada aqui fala com forja, banco ou `orkmind` reais, nem usa a casa do usuário. O relógio só anda quando o caso manda.
 *
 * `confirmarNoFilho` confirma num processo à parte, que cai ou espera no ponto pedido. O ponto vem da injeção de disco que
 * o produto já aceita.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';
import { gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { lerCatalogoDoTime } from '../src/team-catalog';
import { confirmarNoTerminal } from '../src/team-confirmation';
import { DestinoDoTime, gravarDestino } from '../src/team-destination';
import type { CamposDaMarcacao } from '../src/team-draft';
import { criarChaveDaMaquina } from '../src/team-identity-machine';
import { donosDaTravaPortatil } from '../src/trava-portatil';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';

export const recusa = (motivo: string) => (e: unknown): boolean => e instanceof Error && e.message === motivo;

/** O arquivo do catálogo guardado deste destino, pela regra da página: hash do par tenant e time. */
export const arquivoDoCatalogo = (time: string, d: DestinoDoTime): string => path.join(time,
  `catalogo-${createHash('sha256').update(JSON.stringify([d.tenantId, d.timeId])).digest('hex').slice(0, 32)}.json`);

export const itemDoCatalogo = (kind: string, id: string) =>
  ({ schema: 'orkmind.team-memory-catalog-item/v1', tenant_id: 'empresa-exemplo', id, kind, title: `Nome de ${id}` });
export const CATALOGO = [['system', 'sistema-exemplo'], ['component', 'componente-exemplo'], ['platform', 'plataforma-exemplo'],
  ['team', 'time-exemplo']].map(([kind, id]) => itemDoCatalogo(kind, id));

/** Uma marcação completa, que o catálogo acima aceita. */
export const marcacao = (mudancas: CamposDaMarcacao = {}): CamposDaMarcacao => ({
  titulo: 'Usar a fila em disco', conteudo: 'A fila guarda o pedido.\nO envio vem depois.', importancia: 'important',
  contexto: { kind: 'system', id: 'sistema-exemplo' },
  tags: [{ layer: 'architecture', context: { kind: 'platform', id: 'plataforma-exemplo' } }], ...mudancas,
});

/** Modo e conteúdo de tudo o que há na pasta, por caminho. */
export const foto = (pasta: string): Record<string, string> => Object.assign({}, ...fs.readdirSync(pasta).sort().map((nome) => {
  const caminho = path.join(pasta, nome), st = fs.lstatSync(caminho);
  const conteudo = st.isFile() ? fs.readFileSync(caminho, 'base64') : st.isSymbolicLink() ? fs.readlinkSync(caminho) : '';
  return { [caminho]: `${st.mode.toString(8)} ${conteudo}`, ...(st.isDirectory() ? foto(caminho) : {}) };
}));

export interface CasaDaMarcacao {
  env: NodeJS.ProcessEnv;
  /** A casa inteira, a pasta `time` e a de rascunhos, que só o primeiro rascunho cria. */
  pasta: string; time: string; rascunhos: string;
  orkmind: OrkmindDeTeste; destino: DestinoDoTime;
  relogio(): Date;
  andar(ms: number): void;
  /** Guarda o catálogo e o perfil como `ork memory time catalogo` faz. */
  guardarCatalogo(perfil?: string, itens?: unknown[]): void;
}

/** Monta a casa, roda o caso e a apaga. Sem `guardarCatalogo`, ela não tem catálogo nem perfil. */
export async function comCasaDaMarcacao(executar: (casa: CasaDaMarcacao) => void | Promise<void>): Promise<void> {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f4-')));
  try {
    const usuario = path.join(pasta, '.orkastery'), time = path.join(usuario, 'time');
    const env = { HOME: pasta, PATH: process.env.PATH, ORK_USUARIO_DIR: usuario, ORK_FILA_DO_TIME: '0' };
    fs.mkdirSync(path.join(usuario, 'segredos'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(usuario, 'segredos', 'time-exemplo'), `postgresql:${'//'}pessoa:s-${randomUUID()}@banco.invalid:5432/time\n`, { mode: 0o600 });
    const rede = { forja: 'github' as const, host: 'github.com', caminho: 'empresa-exemplo/rede' };
    gravarAdesaoRedeEmpresa({
      inscricaoId: 'inscricao-exemplo', empresa: rede, rede, maestroRef: { forja: 'github', host: 'github.com', accountId: 42 },
      loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [rede], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
    }, env);
    criarChaveDaMaquina(env);
    const orkmind = criarOrkmindDeTeste(pasta);
    const destino = { inscricaoId: 'inscricao-exemplo', tenantId: 'empresa-exemplo', timeId: 'time-exemplo', orkmind: orkmind.caminho, segredo: 'time-exemplo' };
    gravarDestino(destino, env);
    let agora = Date.UTC(2026, 11, 28, 12);
    const relogio = () => new Date(agora);
    await executar({ env, pasta, time, rascunhos: path.join(time, 'rascunhos'), orkmind, destino, relogio,
      andar: (ms) => { agora += ms; },
      guardarCatalogo: (perfil = 'builder', itens = CATALOGO) => {
        orkmind.reagir({ padrao: { faz: 'atende' }, perfil, catalogo: itens });
        lerCatalogoDoTime(destino, { env, relogio });
      } });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
}

/* ------------------------------------------------------------ outro processo */

const PRAZO_DO_FILHO_MS = 60_000;

/**
 * Onde a confirmação do filho para. A pasta dos rascunhos recebe primeiro o pedido de cada memória e depois o recibo de
 * cada uma, então a contagem das trocas de arquivo diz o ponto.
 */
export type PontoDoFilho =
  /** `SIGKILL` antes ou depois da troca de número `troca`. */
  | { faz: 'cai'; quando: 'antes' | 'depois'; troca: number }
  /** Já com a trava, para antes de gravar, até o outro processo pedir a trava ou terminar. */
  | { faz: 'espera-o-outro'; marca: string; fimDoOutro: string }
  /** Só responde depois da marca do outro, e escreve `fim` quando termina. */
  | { faz: 'responde-depois'; marca: string; fim: string };

export interface PedidoAoFilho { ids: string[]; agora: string; ponto: PontoDoFilho }
export interface FimDoFilho { sinal: string | null; saida: string; erro: string }

function esperarAte(pronto: () => boolean): void {
  for (const limite = Date.now() + PRAZO_DO_FILHO_MS; !pronto();) {
    if (Date.now() > limite) throw new Error('o outro processo não chegou ao ponto');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

/** O processo de `confirmarNoFilho`: responde `enviar` a tudo e escreve os estados ou o motivo da recusa. */
export function confirmarNesteProcesso({ ids, agora, ponto }: PedidoAoFilho): void {
  let trocas = 0;
  const renomear = (de: string, para: string): void => {
    trocas += 1;
    const cair = (quando: string): void => {
      if (ponto.faz === 'cai' && ponto.quando === quando && ponto.troca === trocas) process.kill(process.pid, 'SIGKILL');
    };
    if (ponto.faz === 'espera-o-outro' && trocas === 1) {
      fs.writeFileSync(ponto.marca, '');
      const trava = path.join(process.env.ORK_USUARIO_DIR!, 'time', 'confirmacao');
      esperarAte(() => fs.existsSync(ponto.fimDoOutro) || donosDaTravaPortatil(trava).some(({ pid }) => pid !== process.pid));
    }
    cair('antes');
    operacoesDeArquivoNoNode.renomear(de, para);
    cair('depois');
  };
  const terminal = { interativo: true, perguntar: () => {
    if (ponto.faz === 'responde-depois') esperarAte(() => fs.existsSync(ponto.marca));
    return 'enviar';
  } };
  let saida: string;
  try {
    const { memorias, falha } = confirmarNoTerminal(ids, { terminal, relogio: () => new Date(agora), esperarTravaMs: PRAZO_DO_FILHO_MS,
      injecao: { arquivos: { ...operacoesDeArquivoNoNode, renomear } } });
    saida = falha?.message ?? memorias.map((m) => m.estado).join();
  } catch (e) { saida = (e as Error).message; }
  if (ponto.faz === 'responde-depois') fs.writeFileSync(ponto.fim, '');
  process.stdout.write(saida);
}

/** Confirma estas memórias em outro processo, com a casa do caso. */
export const confirmarNoFilho = ({ env }: CasaDaMarcacao, pedido: PedidoAoFilho): Promise<FimDoFilho> => new Promise((resolver, rejeitar) => {
  const filho = spawn(process.execPath, ['-e', 'require(process.argv[1]).confirmarNesteProcesso(JSON.parse(process.argv[2]))', __filename,
    JSON.stringify(pedido)], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 2 * PRAZO_DO_FILHO_MS });
  let saida = '', erro = '';
  filho.stdout.on('data', (d) => { saida += d; });
  filho.stderr.on('data', (d) => { erro += d; });
  filho.on('error', rejeitar);
  filho.on('close', (_, sinal) => resolver({ sinal, saida, erro }));
});
