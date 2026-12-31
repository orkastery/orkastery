/**
 * RM-121 F6a: a casa que os testes da leitura do time usam. Ela tem um ou mais times, cada um com inscrição, conexão,
 * destino e `orkmind` próprios, a chave desta máquina, um projeto com `origin`, um item no roadmap e a thread dele.
 *
 * Quem responde por um time é a instância de `apoio-instancia-do-time.ts`, com o estado que `aprovar` monta. Nada aqui fala
 * com forja, banco ou `orkmind` reais, nem usa a casa do usuário. O relógio só anda quando o caso manda.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { digest } from '../src/company-brain-contract';
import { AdesaoRedeEmpresa, adesaoRedeEmpresa, gravarAdesaoRedeEmpresa } from '../src/rede-empresa-config';
import { DestinoDoTime, gravarDestino, personIdDaInscricao } from '../src/team-destination';
import { chavePublicaDaMaquina, hashDoPedido, machineIdDaChavePublica, montarPedido } from '../src/team-identity-contract';
import { MaquinaDoTime, criarChaveDaMaquina } from '../src/team-identity-machine';
import { LeituraFeita, OpcoesDaLeitura, lerObrigatoriasDoTime } from '../src/team-list';
import type { RegistroDeMemoria } from '../src/team-memory-contract';
import type { PedidoComMemoria, PedidoLido } from '../src/team-review-contract';
import { novaThread } from '../src/thread';
import type { Thread } from '../src/types';
import { exec } from '../src/util';
import { ProjetoDeTeste, RuntimeFalso, ajustarManifesto, commitar, projetoTemporario, runtimeFalso } from './apoio';
import type { EstadoDaInstancia } from './apoio-instancia-do-time';
import { CATALOGO, itemDoCatalogo } from './apoio-marcacao-ao-time';
import { OrkmindDeTeste, criarOrkmindDeTeste } from './apoio-orkmind-do-time';

const TENANT = 'empresa-exemplo';
export const ITEM = 'RM-121';
/** Quem envia as memórias e quem as aprova. A pessoa da casa é a da conta 42. */
export const AUTOR = 'github:github.com/43', REVISOR = 'github:github.com/44', DA_CASA = 'github:github.com/42';
/** O projeto fica num host que não existe, então nenhum comando do `ork` chega a uma forja. */
export const DO_PROJETO = { forja: 'gitlab' as const, host: 'git.exemplo.invalid', caminho: 'time/projeto' };
const REDE = { forja: 'github' as const, host: 'github.com', caminho: 'empresa-exemplo/rede' };

export interface TimeDeTeste { destino: DestinoDoTime; orkmind: OrkmindDeTeste; conexao: string }

export interface CasaDaLeitura {
  env: NodeJS.ProcessEnv;
  /** A pasta temporária inteira e a pasta `time` do usuário. */
  pasta: string; time: string;
  /** Na ordem em que são lidos. */
  times: TimeDeTeste[];
  projeto: ProjetoDeTeste;
  /** A thread criada com `--roadmap RM-121`. */
  thread: Thread;
  maquina: MaquinaDoTime;
  relogio(): Date;
  andar(ms: number): void;
  /** Troca campos da inscrição de um time. */
  mudarInscricao(time: TimeDeTeste, mudancas: Partial<AdesaoRedeEmpresa>): void;
  /** Uma memória assinada pelo autor e já aprovada às `hora`, como a instância a devolve. Ela ainda não está na instância. */
  memoria(time: TimeDeTeste, hora: string, campos?: Partial<RegistroDeMemoria>, autor?: string): PedidoLido;
  /** Põe a memória aprovada na instância do time e a devolve. */
  aprovar(...dados: Parameters<CasaDaLeitura['memoria']>): PedidoLido;
  /** A leitura do produto, com o ambiente e o relógio da casa. */
  ler(opcoes?: Partial<OpcoesDaLeitura>): LeituraFeita;
  /** Executa com a casa no ambiente deste processo e com um runtime falso no PATH, como `rodarFase` precisa. */
  noProcesso<T>(executar: (runtime: RuntimeFalso) => T): T;
}

function novaMaquina(): MaquinaDoTime {
  const { privateKey: chave } = generateKeyPairSync('ed25519');
  return { chave, machineId: machineIdDaChavePublica(chavePublicaDaMaquina(chave)) };
}

/** Troca o ambiente deste processo enquanto `executar` roda. */
function comAmbiente<T>(env: NodeJS.ProcessEnv, executar: () => T): T {
  const antes = Object.fromEntries(Object.keys(env).map((nome) => [nome, process.env[nome]]));
  Object.assign(process.env, env);
  try { return executar(); } finally {
    for (const [nome, valor] of Object.entries(antes)) { if (valor === undefined) delete process.env[nome]; else process.env[nome] = valor; }
  }
}

/** Monta a casa com estes times, roda o caso e a apaga. */
export async function comCasaDaLeitura(executar: (casa: CasaDaLeitura) => void | Promise<void>, nomes = ['time-exemplo']): Promise<void> {
  const pasta = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ork-rm121f6a-')));
  const projeto = projetoTemporario('rm121-f6a', true);
  try {
    const usuario = path.join(pasta, '.orkastery'), segredos = path.join(usuario, 'segredos');
    const env: NodeJS.ProcessEnv = { HOME: pasta, PATH: process.env.PATH, ORK_USUARIO_DIR: usuario, ORKASTERY_HOME: usuario, ORK_FILA_DO_TIME: '0' };
    fs.mkdirSync(segredos, { recursive: true, mode: 0o700 });
    const maquina = criarChaveDaMaquina(env), autores = new Map([[DA_CASA, maquina], [AUTOR, novaMaquina()], [REVISOR, novaMaquina()]]);
    const catalogo = [...CATALOGO.filter((item) => item.kind !== 'team'), ...nomes.map((nome) => itemDoCatalogo('team', nome))];

    const times = [...nomes].sort().map((timeId): TimeDeTeste => {
      const inscricaoId = `inscricao-${timeId}`, conexao = `postgresql:${'//'}pessoa:s-${randomUUID()}@banco.invalid:5432/${timeId}`;
      fs.writeFileSync(path.join(segredos, timeId), `${conexao}\n`, { mode: 0o600 });
      gravarAdesaoRedeEmpresa({
        inscricaoId, empresa: REDE, rede: REDE, maestroRef: { forja: 'github', host: 'github.com', accountId: 42 },
        loginAtual: 'login-exemplo', politicaVersao: 'v1', projetos: [REDE, DO_PROJETO], estado: 'ativa', ultimaPublicacao: null, pendencia: null,
      }, env);
      const daInstancia = path.join(pasta, 'instancias', timeId);
      fs.mkdirSync(daInstancia, { recursive: true });
      const orkmind = criarOrkmindDeTeste(daInstancia);
      const destino = { inscricaoId, tenantId: TENANT, timeId, orkmind: orkmind.caminho, segredo: timeId };
      gravarDestino(destino, env);
      const perfis = [[personIdDaInscricao(inscricaoId, env), 'reader'], [AUTOR, 'builder'], [REVISOR, 'architect']];
      const estado: EstadoDaInstancia = {
        tenant_id: TENANT, catalog: catalogo, requests: [], decisions: [], memories: [],
        members: perfis.map(([person_id, profile]) => ({ team_id: timeId, person_id, profile, active: true })),
        machines: [...autores].map(([person_id, { machineId, chave }]) =>
          ({ person_id, machine_id: machineId, public_key: chavePublicaDaMaquina(chave), revoked: false })),
      };
      orkmind.gravarEstado(estado);
      return { destino, orkmind, conexao };
    });

    ajustarManifesto(projeto, /$/, `\nforja:\n  tipo: ${DO_PROJETO.forja}\n`);
    commitar(projeto.dir, `docs/roadmap/${ITEM}-exemplo.md`, `# ${ITEM}\n`, `roadmap: ${ITEM}`);
    exec('git', ['remote', 'set-url', 'origin', `https:${'//'}${DO_PROJETO.host}/${DO_PROJETO.caminho}.git`], projeto.dir);

    let agora = Date.UTC(2026, 11, 31, 12), criadas = 0;
    const relogio = () => new Date(agora);
    const casa: Omit<CasaDaLeitura, 'thread'> = {
      env, pasta, time: path.join(usuario, 'time'), times, projeto, maquina, relogio,
      andar: (ms) => { agora += ms; },
      mudarInscricao: ({ destino }, mudancas) => {
        gravarAdesaoRedeEmpresa({ ...adesaoRedeEmpresa(destino.inscricaoId, env)!, ...mudancas }, env);
      },
      memoria: ({ destino: { tenantId, timeId } }, hora, campos = {}, autor = AUTOR) => {
        const quem = autores.get(autor)!, author = { person_id: autor, machine_id: quem.machineId, profile: 'builder' as const };
        const registro: RegistroDeMemoria = {
          schema: 'orkmind.team-memory-record/v1', tenant_id: tenantId, id: `memoria-${++criadas}`, title: `Regra ${criadas}`, content: `Texto da regra ${criadas}.`,
          importance: 'mandatory', context: { kind: 'component', id: 'componente-exemplo' },
          layer_tags: [{ layer: 'engineering', context: { kind: 'platform', id: 'plataforma-exemplo' } }], team_id: timeId, author, ...campos,
        };
        const request = montarPedido({
          requestId: randomUUID(), tenantId, teamId: timeId, personId: autor, maquina: quem, hora: new Date('2026-12-30T09:00:00Z'),
          operacao: 'memory.submit', registro, catalogo,
        }) as PedidoComMemoria;
        const { title, importance, context, layer_tags } = registro;
        const evidence = importance !== 'mandatory' ? null : {
          forge: 'github' as const, host: 'github.com', id: criadas, endpoint: `repos/${REDE.caminho}/pulls/${criadas}`, commit: 'a'.repeat(40), merged_by: REVISOR,
          sha256: digest({ schema: 'orkmind.team-memory-mandatory/v1', tenant_id: tenantId, team_id: timeId, title, importance, context, layer_tags,
            request_hash: hashDoPedido(request) }),
        };
        return { received_at: '2026-12-30T09:00:05Z', status: 'approved', decision: { person_id: REVISOR, decided_at: hora, reason: null, evidence },
          request, public_key: chavePublicaDaMaquina(quem.chave) };
      },
      aprovar: (time, ...dados) => {
        const memoria = casa.memoria(time, ...dados), { received_at, decision, request } = memoria, request_hash = hashDoPedido(request);
        const estado = time.orkmind.estado();
        time.orkmind.gravarEstado({ ...estado,
          requests: [...estado.requests, { request_hash, received_at, request }],
          decisions: [...estado.decisions, { request_hash, ...decision! }],
          memories: [...estado.memories, { request_hash, record: request.payload }] });
        return memoria;
      },
      ler: (opcoes = {}) => lerObrigatoriasDoTime({ raiz: projeto.dir, manifesto: projeto.carregado.manifesto, lingua: 'pt-BR', env, relogio, ...opcoes }),
      noProcesso: (executar) => comAmbiente(env, () => {
        const runtime = runtimeFalso('rm121-f6a');
        try { return executar(runtime); } finally { runtime.restaurar(); }
      }),
    };
    const { thread } = novaThread(projeto.carregado, { nome: 'leitura do time', modo: 'auto', roadmap: ITEM });
    await executar({ ...casa, thread });
  } finally { projeto.limpar(); fs.rmSync(pasta, { recursive: true, force: true }); }
}
