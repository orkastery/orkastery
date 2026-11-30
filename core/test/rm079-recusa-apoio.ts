/**
 * RM-079, acréscimo de 29/11/2026: os cenários da retirada tipada recusada e da retirada aceita (D10 do PLAN da
 * ork-rm079retiaut).
 *
 * Cada caso mora numa thread própria, sem worktree, num projeto temporário. O `ork claims retirar` roda em processo pelo
 * `cliNoProcesso`, com o ambiente injetado: HOME e ORKASTERY_HOME temporários, LANG, TZ, PATH e a publicação desligada,
 * sem LC_ALL, LC_MESSAGES, ORK_PROJETO_EXPLICITO nem variável de despacho. Assim o locale segue o LANG e o autor sai
 * `dono:terminal-local`.
 *
 * Os casos das recusas seguem os de `rm079-claims.test.ts`: nenhum `verify_run` na `verify-head`; `verify_run` no HEAD
 * com a substituta reprovada na `nao-verificada`; com a substituta verde e depois `anexarComando` na `alterada`; com a
 * substituta verde e depois a retirada livre dela na `inativa`.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { adicionarClaim, anexarComando, lerClaims, retirarClaim } from '../src/claims';
import { lerLedger, registrar, TIPOS_DE_EVENTO } from '../src/ledger';
import { dirThread, novaThread } from '../src/thread';
import { Claim, EventoLedger } from '../src/types';
import { commitReal, impressaoDosComandos } from '../src/verify';
import { projetoTemporario } from './apoio';
import { cliNoProcesso, SaidaDaCli } from './cli-in-processo';

export const LANG_PT = 'pt_BR.UTF-8';
export const LANG_EN = 'en_US.UTF-8';

/** As credenciais montadas por concatenação, como em `rm079-claims.test.ts`: o texto inteiro nunca está no fonte. */
export const CREDENCIAL_GENERICA = 'sk-' + 'ant-' + 'R'.repeat(24);
export const CREDENCIAL_URL = 'postgres://' + 'usuario:' + 'segredo' + '@host/banco';

/** O marcador do motivo digitado nas recusas: nenhuma saída da recusa pode trazê-lo, cru ou redigido. */
export const MARCADOR_DO_MOTIVO = 'MOTIVO-DIGITADO-RM079';
export const MOTIVO_DA_RECUSA = `${MARCADOR_DO_MOTIVO} troca ${CREDENCIAL_GENERICA} por ${CREDENCIAL_URL}`;

/** O motivo da retirada aceita: texto simples, que a linha `motivo` mostra igual ao digitado. */
export const MOTIVO_DA_ACEITA = 'regra trocada pela substituta verde';

/** O marcador do comando `verificar` das claims a retirar: nem a recusa nem o JSON podem trazê-lo. */
export const MARCADOR_DO_VERIFICAR = 'MARCADOR-VERIFICAR-RM079';

export type CasoDaRecusa = 'sem-substituta' | 'inativa' | 'verify-head' | 'nao-verificada' | 'alterada';
export type CasoDaRetirada = CasoDaRecusa | 'aceita';

/** O código tipado de cada recusa. */
export const MOTIVO_DO_CASO: Readonly<Record<CasoDaRecusa, string>> = {
  'sem-substituta': 'claims.retirada-sem-substituta',
  inativa: 'claims.substituta.inativa',
  'verify-head': 'claims.substituta.verify-head',
  'nao-verificada': 'claims.substituta.nao-verificada',
  alterada: 'claims.substituta.alterada-depois-do-verify',
};

export const CASOS_DA_RECUSA: readonly CasoDaRecusa[] = ['sem-substituta', 'inativa', 'verify-head', 'nao-verificada', 'alterada'];

/** Nome curto da thread de cada caso (o assunto da thread guarda até 12 caracteres). */
const NOME_DA_THREAD: Readonly<Record<CasoDaRetirada, string>> = {
  'sem-substituta': 'semsubst', inativa: 'inativa', 'verify-head': 'verifyhead', 'nao-verificada': 'naoverif',
  alterada: 'alterada', aceita: 'aceita',
};

export interface CasoMontado {
  caso: CasoDaRetirada;
  thread: string;
  /** As claims a retirar: uma nas recusas, quatro na aceita (duas tipadas e duas livres). */
  aRetirar: Claim[];
  /** A substituta informada em `--substituida-por`, como está no `claims.jsonl` depois do cenário; ou null. */
  substituta: Claim | null;
}

export interface CenarioDaRetirada {
  dir: string;
  casa: string;
  /** O HEAD do projeto, igual ao da thread (sem worktree). */
  head: string;
  /** Monta a thread de um caso, com as claims e o ledger da tabela do PLAN. */
  caso(caso: CasoDaRetirada): CasoMontado;
  /** As peças, para o teste que monta a própria thread (o do MCP). */
  novaThread(nome: string): string;
  claimARetirar(thread: string, rotulo: string): Claim;
  novaSubstituta(thread: string): Claim;
  /** Um `verify_run` no HEAD com as provas dadas (`verificarSha256` pela impressão da lista `verificar`). */
  verifyRunNoHead(thread: string, provas: ReadonlyArray<readonly [Claim, boolean]>): void;
  /** O `pedido.id` do último `hitl_requested` da thread. */
  pedidoDoLedger(thread: string): string | undefined;
  eventos(thread: string): EventoLedger[];
  estado(thread: string, claim: string): Claim['estado'] | undefined;
  limpar(): void;
}

/** O ambiente da D10: só o que o comando precisa, sem herdar o locale nem o despacho de quem roda os testes. */
export function ambiente(casa: string, lang: string): NodeJS.ProcessEnv {
  return {
    HOME: casa,
    ORKASTERY_HOME: casa,
    LANG: lang,
    TZ: 'America/Sao_Paulo',
    PATH: process.env.PATH ?? '',
    ORK_REDE_PUBLICAR: '0',
    ORK_FABRICA_PUBLICAR: '0',
  };
}

/** `ork claims retirar ...args` em processo, no projeto do cenário. */
export function retirar(cenario: CenarioDaRetirada, lang: string, ...args: string[]): SaidaDaCli {
  return cliNoProcesso({ cwd: cenario.dir, env: ambiente(cenario.casa, lang), args: ['claims', 'retirar', ...args] });
}

export function cenarioDaRetirada(nome: string): CenarioDaRetirada {
  const p = projetoTemporario(nome);
  const casa = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ork-test-${nome}-casa-`)));
  const head = commitReal(p.dir);

  const criarThread = (rotulo: string): string => novaThread(p.carregado, { nome: rotulo, modo: 'auto' }).thread.id;
  const claimARetirar = (thread: string, rotulo: string): Claim => adicionarClaim(p.dir, thread, {
    arquivo: 'README.md',
    alegacao: `regra ${rotulo} a retirar`,
    verificar: [`node -e 0 ${MARCADOR_DO_VERIFICAR}-${rotulo} ${CREDENCIAL_GENERICA}`],
    semProvaLocal: true,
  });
  const novaSubstituta = (thread: string): Claim => adicionarClaim(p.dir, thread, {
    arquivo: 'README.md', alegacao: 'regra substituta', verificar: ['node --version'], semProvaLocal: true,
  });
  const verifyRunNoHead = (thread: string, provas: ReadonlyArray<readonly [Claim, boolean]>): void => {
    const verde = provas.every(([, ok]) => ok);
    registrar(dirThread(p.dir, thread), thread, TIPOS_DE_EVENTO.verificacao, {
      commit: head,
      claims: provas.map(([c, ok]) => ({ id: c.id, verificarSha256: impressaoDosComandos(c.verificar), verificado: ok })),
      motivos: verde ? [] : ['claims.failed'],
      veredito: verde ? 'verdade sustentada' : 'reprovado',
    });
  };
  const releitura = (thread: string, claim: Claim): Claim => lerClaims(p.dir, thread).find((c) => c.id === claim.id)!;

  const caso = (qual: CasoDaRetirada): CasoMontado => {
    const thread = criarThread(NOME_DA_THREAD[qual]);
    if (qual === 'aceita') {
      const substituta = novaSubstituta(thread);
      const aRetirar = ['tipada-1', 'tipada-2', 'livre-1', 'livre-2'].map((r) => claimARetirar(thread, r));
      verifyRunNoHead(thread, [[substituta, true]]);
      return { caso: qual, thread, aRetirar, substituta };
    }
    const claim = claimARetirar(thread, qual);
    if (qual === 'sem-substituta') return { caso: qual, thread, aRetirar: [claim], substituta: null };
    const substituta = novaSubstituta(thread);
    if (qual === 'nao-verificada') verifyRunNoHead(thread, [[substituta, false]]);
    if (qual === 'alterada') {
      verifyRunNoHead(thread, [[substituta, true]]);
      anexarComando(p.dir, thread, substituta.id, 'node -p 1');
    }
    if (qual === 'inativa') {
      verifyRunNoHead(thread, [[substituta, true]]);
      retirarClaim(p.dir, thread, substituta.id, 'a substituta saiu antes da troca');
    }
    return { caso: qual, thread, aRetirar: [claim], substituta: releitura(thread, substituta) };
  };

  return {
    dir: p.dir,
    casa,
    head,
    caso,
    novaThread: criarThread,
    claimARetirar,
    novaSubstituta,
    verifyRunNoHead,
    pedidoDoLedger: (thread) => {
      const pedido = lerLedger(dirThread(p.dir, thread)).filter((e) => e.tipo === 'hitl_requested').at(-1)?.pedido as
        { id?: unknown } | undefined;
      return typeof pedido?.id === 'string' ? pedido.id : undefined;
    },
    eventos: (thread) => lerLedger(dirThread(p.dir, thread)),
    estado: (thread, claim) => lerClaims(p.dir, thread).find((c) => c.id === claim)?.estado,
    limpar: () => {
      p.limpar();
      fs.rmSync(casa, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
