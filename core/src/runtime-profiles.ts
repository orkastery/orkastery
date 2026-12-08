/**
 * I-33 (D3): perfis de conta por runtime, contrato `ork.runtime-profiles/v1`.
 *
 * Um perfil aponta o DIRETORIO onde o proprio CLI do runtime guarda configuracao e login
 * (`CLAUDE_CONFIG_DIR` no claude-bg, `CODEX_HOME` no codex, `GROK_HOME` no grok). O `ork` nunca le, copia nem
 * migra o que o CLI grava la dentro: o login e feito pelo proprio CLI com o env do perfil, e
 * o store guarda so identidade, diretorio e estado de uso. Nenhum segredo entra aqui.
 *
 * O arquivo mora em `<estado>/.orkastery/private/runtime-profiles.json` (diretorio 0700,
 * arquivo 0600, dono igual ao uid do processo), com a mesma validacao do recibo local de
 * HITL: modo exato, sem link simbolico, realpath conferido e identidade do diretorio
 * reconferida depois de abrir o arquivo. Sem store, nao ha perfil: o despacho segue com o
 * ambiente do processo, exatamente como antes (P8 do GOAL).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { raizDoEstado } from './estado-thread';
import { formatarDataHora } from './horario';
import { ErroDoCatalogo, msg } from './locale';

export const CONTRATO_PERFIS = 'ork.runtime-profiles/v1';
export const ARQUIVO_PERFIS = 'runtime-profiles.json';

/** Runtimes homologados que aceitam perfil, e a variavel que cada um le. */
export const VARIAVEL_DO_PERFIL = { 'claude-bg': 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_HOME' } as const;
export type RuntimeComPerfil = keyof typeof VARIAVEL_DO_PERFIL;
export const RUNTIMES_COM_PERFIL = Object.keys(VARIAVEL_DO_PERFIL) as RuntimeComPerfil[];
/** O campo do perfil que guarda o diretorio de cada runtime (o store e o despacho usam o mesmo nome). */
export const CAMPO_DO_PERFIL = { 'claude-bg': 'configDir', codex: 'codexHome', grok: 'grokHome' } as const;
type CampoDoPerfil = typeof CAMPO_DO_PERFIL[RuntimeComPerfil];
const CAMPOS_DE_DIRETORIO = Object.values(CAMPO_DO_PERFIL) as CampoDoPerfil[];
/** O diretorio padrao de cada CLI na HOME, quando o processo nao informa a variavel. */
const PASTA_PADRAO = { 'claude-bg': '.claude', codex: '.codex', grok: '.grok' } as const;
/**
 * RM-067 (F3, F4): runtimes de assinatura que o #Noctum mede e cuja conta do processo o inventario sempre consulta
 * (`claude agents`, rollouts do codex). Desde a F4, o `ork sessions` e a carga do rodizio leem tambem o `grok`, pela
 * pasta de sessoes que ele grava (`RUNTIMES_DAS_SESSOES` em `sessoes-contas.ts`); a medicao do #Noctum segue sem ele.
 */
export const RUNTIMES_COM_INVENTARIO: readonly RuntimeComPerfil[] = ['claude-bg', 'codex'];

/**
 * I-33 (D13): `provider-pago` e o perfil cujo proprio CLI diz que o login e por API key,
 * `api_key_helper`, Console ou provider de nuvem, e nao pela assinatura. Nunca recebe despacho;
 * so volta ao rodizio quando `ork accounts check` confere login de assinatura.
 */
export const ESTADOS_DE_PERFIL = ['ativo', 'esgotado', 'sem-auth', 'provider-pago', 'desativado'] as const;
export type EstadoDePerfil = typeof ESTADOS_DE_PERFIL[number];

/** Ultima falha de conta observada no perfil: motivo tipado, instante e trecho curto da evidencia. */
export interface FalhaDePerfil { motivo: string; em: string; detalhe: string }

export interface PerfilDeRuntime {
  id: string;
  runtime: RuntimeComPerfil;
  /** claude-bg: vira `CLAUDE_CONFIG_DIR` do filho. */
  configDir?: string;
  /** codex: vira `CODEX_HOME` do filho. */
  codexHome?: string;
  /** grok: vira `GROK_HOME` do filho (RM-067, F3). */
  grokHome?: string;
  estado: EstadoDePerfil;
  /** Ate quando o perfil fica fora do rodizio por cota esgotada; `null` sem prazo. */
  esgotadoAte: string | null;
  ultimaFalha: FalhaDePerfil | null;
  ultimoUso: string | null;
  criadoEm: string;
  /**
   * RM-117 (D9): teto opcional de sessoes vivas da conta nesta maquina. Ausente vale sem limite, e o registro legado
   * continua igual: o campo so aparece no store e no `--json` quando o dono o configura (`ork accounts limite`).
   */
  limiteSessoesVivas?: number;
}

/** RM-117 (D9): o maior teto aceito; acima disso o limite deixa de proteger a conta e vira erro de digitacao. */
export const LIMITE_SESSOES_MAXIMO = 64;

/** RM-117 (D9): inteiro de 1 a `LIMITE_SESSOES_MAXIMO`, ou `null` quando o valor nao serve como limite. */
export function limiteDeSessoesValido(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= LIMITE_SESSOES_MAXIMO ? v : null;
}

/**
 * RM-117 (D13, D20): a vaga de um perfil diante da leitura de sessoes vivas da conta. Sem limite, nada muda: a leitura
 * nem e decisiva, e a fonte inconclusiva preserva o comportamento anterior. Com limite, a fonte inconclusiva nunca vale
 * zero: o perfil fica sem vaga conhecida (`inconclusivo`) ate a leitura concluir.
 */
export type VagaDoPerfil = 'sem-limite' | 'livre' | 'cheio' | 'inconclusivo';
export function vagaDoPerfil(p: Pick<PerfilDeRuntime, 'limiteSessoesVivas'>,
  leitura: { ocupadas: number; completa: boolean } | null): VagaDoPerfil {
  const limite = p.limiteSessoesVivas;
  if (limite === undefined) return 'sem-limite';
  if (!leitura || !leitura.completa) return 'inconclusivo';
  return leitura.ocupadas < limite ? 'livre' : 'cheio';
}

export interface StoreDePerfis { contrato: typeof CONTRATO_PERFIS; perfis: PerfilDeRuntime[] }

/** O que vai ao despacho e ao registro da sessao: identidade e diretorio, nunca estado de uso. */
export interface PerfilDeDespacho { id: string; runtime: RuntimeComPerfil; configDir?: string; codexHome?: string; grokHome?: string }

const ID_DE_PERFIL = /^[a-z0-9][a-z0-9._-]{0,62}$/i;
const LIMITE_STORE_BYTES = 256 * 1024;
const LIMITE_DETALHE = 200;

const uid = (): number => {
  const atual = process.getuid?.();
  if (atual === undefined) throw new ErroDoCatalogo((m) => m.accounts.uidIndisponivel);
  return atual;
};

export function runtimeComPerfil(nome: string): nome is RuntimeComPerfil {
  return Object.prototype.hasOwnProperty.call(VARIAVEL_DO_PERFIL, nome);
}

/** Caminho absoluto, normalizado, sem controle e sem ser a raiz: e so isso que o perfil aceita. */
export function validarDiretorioDePerfil(dir: unknown): string {
  if (typeof dir !== 'string' || dir.length === 0 || dir.length > 1024 || /\p{Cc}/u.test(dir) ||
      !path.isAbsolute(dir) || path.normalize(dir) !== dir || dir === '/' || dir.endsWith('/'))
    throw new ErroDoCatalogo((m) => m.accounts.diretorioNaoNormalizado);
  return dir;
}

export function validarIdDePerfil(id: unknown): string {
  if (typeof id !== 'string' || !ID_DE_PERFIL.test(id))
    throw new ErroDoCatalogo((m) => m.accounts.idInvalido);
  return id;
}

/** Diretorio do perfil, pelo campo do seu runtime. */
export function diretorioDoPerfil(p: PerfilDeDespacho): string {
  return validarDiretorioDePerfil(p[CAMPO_DO_PERFIL[p.runtime]]);
}

/** O perfil de despacho com o diretorio no campo do seu runtime. */
function comDiretorio(id: string, runtime: RuntimeComPerfil, dir: string): PerfilDeDespacho {
  return { id, runtime, [CAMPO_DO_PERFIL[runtime]]: dir };
}

/** Valida um perfil de despacho vindo do ledger, do thread.json ou do pedido da fila. */
export function validarPerfilDeDespacho(v: unknown): PerfilDeDespacho {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ErroDoCatalogo((m) => m.accounts.despachoAusente);
  const o = v as Record<string, unknown>;
  const runtime = o.runtime;
  if (typeof runtime !== 'string' || !runtimeComPerfil(runtime)) throw new ErroDoCatalogo((m) => m.accounts.runtimeDesconhecido);
  const campo = CAMPO_DO_PERFIL[runtime];
  if (Object.keys(o).some(k => !['id', 'runtime', campo].includes(k)))
    throw new ErroDoCatalogo((m) => m.accounts.despachoComCampo);
  return comDiretorio(validarIdDePerfil(o.id), runtime, validarDiretorioDePerfil(o[campo]));
}

export function perfilDeDespacho(p: PerfilDeRuntime): PerfilDeDespacho {
  return comDiretorio(p.id, p.runtime, diretorioDoPerfil(p));
}

/**
 * Diretorio implicito de quem despacha sem perfil: o do ambiente informado, ou o padrao do
 * CLI na HOME. E o comportamento anterior a I-33, agora com um unico domicilio.
 */
export function diretorioImplicito(runtime: RuntimeComPerfil, env: NodeJS.ProcessEnv = process.env): string {
  const valor = (env[VARIAVEL_DO_PERFIL[runtime]] ?? '').trim();
  return valor !== '' ? valor : path.join(os.homedir(), PASTA_PADRAO[runtime]);
}

/** Diretorio efetivo: o do perfil registrado, ou o implicito quando a sessao nao tem perfil. */
export function diretorioEfetivo(runtime: RuntimeComPerfil, perfil: PerfilDeDespacho | null | undefined,
  env: NodeJS.ProcessEnv = process.env): string {
  if (!perfil) return diretorioImplicito(runtime, env);
  if (perfil.runtime !== runtime) throw new ErroDoCatalogo((m) => m.accounts.perfilDeOutroRuntime);
  return diretorioDoPerfil(perfil);
}

/**
 * Ambiente do filho com o perfil aplicado sobre uma base ja higienizada (sem provider pago).
 * Sem perfil devolve a base intacta. Nunca le nada de dentro do diretorio do perfil.
 */
export function ambienteComPerfil(base: NodeJS.ProcessEnv, perfil: PerfilDeDespacho | null | undefined): NodeJS.ProcessEnv {
  const env = { ...base };
  if (perfil) env[VARIAVEL_DO_PERFIL[perfil.runtime]] = diretorioDoPerfil(perfil);
  return env;
}

/**
 * D4: o perfil gravado no registro da sessao. O `session_sensor_registered` do despacho vence;
 * sem ele, o `phase_dispatch` da sessao. Ausente devolve `null` (sessao sem perfil, ambiente do
 * processo); presente e invalido LANCA, porque cair para o env do processo seria observar a
 * sessao pela conta errada, que e o risco R2.
 */
export function perfilDoRegistro(eventos: readonly Record<string, unknown>[],
  sessao: { sessionId: string; despachadaEm?: string }): PerfilDeDespacho | null {
  const doSensor = eventos.filter(e => e.tipo === 'session_sensor_registered' && e.sessionId === sessao.sessionId &&
    (sessao.despachadaEm === undefined || e.despachoEm === sessao.despachadaEm)).at(-1);
  const doDespacho = eventos.filter(e => e.tipo === 'phase_dispatch' && e.sessionId === sessao.sessionId).at(-1);
  const bruto = doSensor?.perfil !== undefined ? doSensor.perfil : doDespacho?.perfil;
  if (bruto === undefined || bruto === null) return null;
  const perfil = validarPerfilDeDespacho(bruto);
  if (doSensor?.perfil !== undefined && doDespacho?.perfil !== undefined &&
      JSON.stringify(validarPerfilDeDespacho(doDespacho.perfil)) !== JSON.stringify(perfil))
    throw new ErroDoCatalogo((m) => m.accounts.sensorDiverge);
  return perfil;
}

// ---------------------------------------------------------------------------
// Armazenamento privado.
// ---------------------------------------------------------------------------

export function pastaPrivada(raiz: string): string {
  return path.join(raizDoEstado(raiz), '.orkastery', 'private');
}

export function caminhoDoStore(raiz: string): string {
  return path.join(pastaPrivada(raiz), ARQUIVO_PERFIS);
}

export function validarPasta(pasta: string): fs.Stats {
  const st = fs.lstatSync(pasta);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid() || (st.mode & 0o777) !== 0o700 ||
      fs.realpathSync(pasta) !== pasta) throw new ErroDoCatalogo((m) => m.accounts.pastaPrivada);
  return st;
}

function garantirPasta(raiz: string): { pasta: string; st: fs.Stats } {
  const pasta = pastaPrivada(raiz);
  const estado = path.dirname(pasta);
  const stEstado = fs.lstatSync(estado);
  if (!stEstado.isDirectory() || stEstado.isSymbolicLink() || fs.realpathSync(estado) !== estado)
    throw new ErroDoCatalogo((m) => m.accounts.diretorioDeEstado);
  try { fs.mkdirSync(pasta, { mode: 0o700 }); fs.chmodSync(pasta, 0o700); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  return { pasta, st: validarPasta(pasta) };
}

function storeVazio(): StoreDePerfis { return { contrato: CONTRATO_PERFIS, perfis: [] }; }

function data(v: unknown, campo: string): string | null {
  if (v === null) return null;
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw new ErroDoCatalogo((m) => m.accounts.dataInvalida(campo));
  return v;
}

function validarPerfil(v: unknown): PerfilDeRuntime {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ErroDoCatalogo((m) => m.accounts.perfilInvalido);
  const o = v as Record<string, unknown>;
  const despacho = validarPerfilDeDespacho({ id: o.id, runtime: o.runtime,
    ...Object.fromEntries(CAMPOS_DE_DIRETORIO.filter(c => o[c] !== undefined).map(c => [c, o[c]])) });
  const permitidos = ['id', 'runtime', ...CAMPOS_DE_DIRETORIO, 'estado', 'esgotadoAte', 'ultimaFalha', 'ultimoUso', 'criadoEm',
    'limiteSessoesVivas'];
  if (Object.keys(o).some(k => !permitidos.includes(k))) throw new ErroDoCatalogo((m) => m.accounts.campoInesperado);
  if (!ESTADOS_DE_PERFIL.includes(o.estado as EstadoDePerfil)) throw new ErroDoCatalogo((m) => m.accounts.estadoDesconhecido);
  let ultimaFalha: FalhaDePerfil | null = null;
  if (o.ultimaFalha !== null) {
    const f = o.ultimaFalha as Record<string, unknown> | undefined;
    if (!f || typeof f !== 'object' || typeof f.motivo !== 'string' || typeof f.detalhe !== 'string' ||
        f.detalhe.length > LIMITE_DETALHE || Object.keys(f).some(k => !['motivo', 'em', 'detalhe'].includes(k)))
      throw new ErroDoCatalogo((m) => m.accounts.ultimaFalhaInvalida);
    ultimaFalha = { motivo: f.motivo, em: data(f.em, 'ultimaFalha.em') as string, detalhe: f.detalhe };
  }
  // RM-117 (D9): o limite so existe quando configurado; valor fora do contrato reprova o registro inteiro.
  let limite: number | null = null;
  if (o.limiteSessoesVivas !== undefined) {
    limite = limiteDeSessoesValido(o.limiteSessoesVivas);
    if (limite === null) throw new ErroDoCatalogo((m) => m.accounts.perfilInvalido);
  }
  return { ...despacho, estado: o.estado as EstadoDePerfil, esgotadoAte: data(o.esgotadoAte, 'esgotadoAte'),
    ultimaFalha, ultimoUso: data(o.ultimoUso, 'ultimoUso'), criadoEm: data(o.criadoEm, 'criadoEm') as string,
    ...(limite !== null ? { limiteSessoesVivas: limite } : {}) };
}

/** Conteudo validado; ids unicos e diretorio unico por runtime. */
export function validarStore(v: unknown): StoreDePerfis {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ErroDoCatalogo((m) => m.accounts.storeInvalido);
  const o = v as Record<string, unknown>;
  if (o.contrato !== CONTRATO_PERFIS || !Array.isArray(o.perfis) || Object.keys(o).sort().join(',') !== 'contrato,perfis')
    throw new ErroDoCatalogo((m) => m.accounts.contratoEsperado(CONTRATO_PERFIS));
  const perfis = o.perfis.map(validarPerfil);
  if (new Set(perfis.map(p => p.id)).size !== perfis.length) throw new ErroDoCatalogo((m) => m.accounts.idRepetido);
  if (new Set(perfis.map(p => `${p.runtime}|${diretorioDoPerfil(p)}`)).size !== perfis.length)
    throw new ErroDoCatalogo((m) => m.accounts.mesmoDiretorio);
  return { contrato: CONTRATO_PERFIS, perfis };
}

/** Le o store. Sem pasta privada ou sem arquivo: store vazio (nenhum perfil configurado). */
export function lerPerfis(raiz: string): StoreDePerfis {
  const pasta = pastaPrivada(raiz);
  let pastaSt: fs.Stats;
  try { pastaSt = validarPasta(pasta); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return storeVazio(); throw e; }
  let fd: number;
  try { fd = fs.openSync(path.join(pasta, ARQUIVO_PERFIS), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return storeVazio();
    throw new ErroDoCatalogo((m) => m.accounts.arquivoIlegivel);
  }
  try {
    const st = fs.fstatSync(fd), atual = fs.lstatSync(pasta);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== uid() || (st.mode & 0o777) !== 0o600 || st.size > LIMITE_STORE_BYTES ||
        atual.dev !== pastaSt.dev || atual.ino !== pastaSt.ino) throw new ErroDoCatalogo((m) => m.accounts.arquivoSemPermissao);
    let bruto: unknown;
    try { bruto = JSON.parse(fs.readFileSync(fd, 'utf8')); }
    catch { throw new ErroDoCatalogo((m) => m.accounts.arquivoJson); }
    return validarStore(bruto);
  } finally { fs.closeSync(fd); }
}

function gravarStore(pasta: string, pastaSt: fs.Stats, store: StoreDePerfis): void {
  gravarArquivoPrivado(pasta, pastaSt, ARQUIVO_PERFIS, JSON.stringify(validarStore(store), null, 2) + '\n');
}

/** Gravacao atomica de um arquivo 0600 numa pasta privada ja conferida (temp, fsync, rename). */
export function gravarArquivoPrivado(pasta: string, pastaSt: fs.Stats, arquivo: string, conteudo: string): void {
  const temp = path.join(pasta, `.${arquivo}.${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    // O umask so tira bits; o modo exato e imposto aqui para a leitura nao reprovar depois.
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, conteudo);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  const atual = fs.lstatSync(pasta);
  if (atual.dev !== pastaSt.dev || atual.ino !== pastaSt.ino) {
    fs.rmSync(temp, { force: true });
    throw new ErroDoCatalogo((m) => m.accounts.pastaTrocada);
  }
  fs.renameSync(temp, path.join(pasta, arquivo));
  const dfd = fs.openSync(pasta, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
}

const PRAZO_DO_LOCK_MS = 15000;
const LOCK_SEM_DONO_VELHO_MS = 10000;

/** Conteudo do arquivo de dono do lock, ou `null` quando ele ainda nao existe ou ja saiu. */
function lerDono(dono: string): string | null {
  try { return fs.readFileSync(dono, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

/**
 * D15 (A5): quebra do lock velho sem apagar lock vivo de outro processo. O diretorio e renomeado
 * para um nome unico (so um processo ganha o `rename`); se o dono que foi junto nao e o morto que
 * foi observado, o lock era de um dono novo e volta ao lugar.
 */
function quebrarLockVelho(lock: string, donoObservado: string | null): void {
  const velho = `${lock}.velho.${randomUUID()}`;
  try { fs.renameSync(lock, velho); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  const levado = lerDono(path.join(velho, 'pid'));
  if (levado !== donoObservado) {
    try { fs.renameSync(velho, lock); return; } catch { /* um terceiro ja tomou o lugar: o renomeado e descartado */ }
  }
  fs.rmSync(path.join(velho, 'pid'), { force: true });
  try { fs.rmdirSync(velho); } catch { /* resto alheio fica para inspecao */ }
}

/**
 * Exclusao curta entre processos `ork` que atualizam o store ao mesmo tempo. D15 (A5): o dono pode
 * liberar o lock a qualquer instante entre as leituras de quem espera; `ENOENT` nessas leituras quer
 * dizer "livre agora" e volta ao `mkdir`, nunca vira erro da atualizacao. A espera tem jitter para
 * nao formar comboio e prazo folgado; so o prazo estourado vira `runtime.profiles.busy`.
 */
export function comLockDoStore<T>(pasta: string, executar: () => T, arquivo: string = ARQUIVO_PERFIS): T {
  const lock = path.join(pasta, `${arquivo}.lock`), dono = path.join(lock, 'pid');
  const prazo = Date.now() + PRAZO_DO_LOCK_MS, pausa = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try { fs.mkdirSync(lock, { mode: 0o700 }); break; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    const bruto = lerDono(dono);
    let mtimeMs: number;
    try { mtimeMs = fs.statSync(lock).mtimeMs; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e; }
    const pid = bruto === null ? null : Number(bruto);
    let vivo = true;
    if (pid !== null && Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); } catch (erro) { vivo = (erro as NodeJS.ErrnoException).code !== 'ESRCH'; }
    } else vivo = Date.now() - mtimeMs < LOCK_SEM_DONO_VELHO_MS;
    if (!vivo) { quebrarLockVelho(lock, bruto); continue; }
    if (Date.now() >= prazo) throw new ErroDoCatalogo((m) => m.accounts.storeOcupado);
    Atomics.wait(pausa, 0, 0, 2 + Math.floor(Math.random() * 18));
  }
  try { fs.writeFileSync(dono, String(process.pid), { flag: 'wx', mode: 0o600 }); }
  catch (e) { try { fs.rmdirSync(lock); } catch { /* lock ja tomado */ } throw e; }
  try { return executar(); }
  finally {
    // So libera o lock que ainda e deste processo.
    if (lerDono(dono) === String(process.pid)) { fs.rmSync(dono, { force: true }); try { fs.rmdirSync(lock); } catch { /* ja removido */ } }
  }
}

/** Leitura, mutacao e gravacao sob o lock do store. A mutacao recebe uma copia. */
export function atualizarPerfis<T>(raiz: string, mutar: (store: StoreDePerfis) => T): T {
  const { pasta, st } = garantirPasta(raiz);
  return comLockDoStore(pasta, () => {
    const store = lerPerfis(raiz);
    const copia: StoreDePerfis = { contrato: CONTRATO_PERFIS, perfis: store.perfis.map(p => ({ ...p })) };
    const r = mutar(copia);
    gravarStore(pasta, st, copia);
    return r;
  });
}

function exigirPerfil(store: StoreDePerfis, id: string): PerfilDeRuntime {
  const p = store.perfis.find(x => x.id === id);
  if (!p) throw new ErroDoCatalogo((m) => m.accounts.perfilNaoExiste(id));
  return p;
}

/**
 * A7: identidade do diretorio pelo caminho REAL, resolvendo links do trecho que ja existe (o resto
 * do caminho, ainda nao criado, entra como esta). Dois perfis que chegam a mesma conta por um link
 * simbolico sao o mesmo perfil.
 */
export function caminhoRealDoPerfil(dir: string): string {
  const faltando: string[] = [];
  let atual = dir;
  for (;;) {
    try { return path.join(fs.realpathSync(atual), ...faltando.reverse()); }
    catch (e) {
      const codigo = (e as NodeJS.ErrnoException).code;
      if (codigo !== 'ENOENT' && codigo !== 'ENOTDIR') return path.join(atual, ...faltando.reverse());
      const pai = path.dirname(atual);
      if (pai === atual) return path.join(atual, ...faltando.reverse());
      faltando.push(path.basename(atual));
      atual = pai;
    }
  }
}

/**
 * A7: cria (0700) ou confere o diretorio de um perfil ANTES de grava-lo: diretorio de verdade, do
 * proprio usuario e com leitura e escrita. Diretorio de outro usuario ou inacessivel nunca vira perfil.
 */
export function prepararDiretorioDoPerfil(dir: string): void {
  validarDiretorioDePerfil(dir);
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  catch (e) { const codigo = (e as NodeJS.ErrnoException).code ?? 'erro'; throw new ErroDoCatalogo((m) => m.accounts.diretorioInacessivel(codigo)); }
  let st: fs.Stats;
  try { st = fs.statSync(dir); }
  catch (e) { const codigo = (e as NodeJS.ErrnoException).code ?? 'erro'; throw new ErroDoCatalogo((m) => m.accounts.diretorioInacessivel(codigo)); }
  if (!st.isDirectory()) throw new ErroDoCatalogo((m) => m.accounts.naoEDiretorio);
  if (st.uid !== uid()) throw new ErroDoCatalogo((m) => m.accounts.outroUsuario);
  try { fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK); }
  catch { throw new ErroDoCatalogo((m) => m.accounts.semLeituraEscrita); }
}

export function adicionarPerfil(raiz: string, novo: { id: string; runtime: string; dir: string },
  agoraIso = new Date().toISOString()): PerfilDeRuntime {
  if (!runtimeComPerfil(novo.runtime)) throw new ErroDoCatalogo((m) => m.accounts.runtimeSemPerfil(novo.runtime));
  const runtime = novo.runtime;
  const dir = validarDiretorioDePerfil(novo.dir);
  const perfil: PerfilDeRuntime = { ...comDiretorio(validarIdDePerfil(novo.id), runtime, dir),
    estado: 'ativo', esgotadoAte: null, ultimaFalha: null, ultimoUso: null, criadoEm: agoraIso };
  return atualizarPerfis(raiz, store => {
    const existente = store.perfis.find(p => p.id === perfil.id);
    if (existente) {
      // A9: `remove` desativa; o mesmo `add` (mesmo id, runtime e diretorio) devolve o perfil ao rodizio.
      if (existente.estado === 'desativado' && existente.runtime === runtime && diretorioDoPerfil(existente) === dir) {
        existente.estado = 'ativo'; existente.esgotadoAte = null;
        return { ...existente };
      }
      const desativadoEm = existente.estado === 'desativado' ? diretorioDoPerfil(existente) : null;
      throw new ErroDoCatalogo((m) => m.accounts.jaExiste(perfil.id, desativadoEm));
    }
    if (store.perfis.some(p => p.runtime === runtime && diretorioDoPerfil(p) === dir))
      throw new ErroDoCatalogo((m) => m.accounts.jaHaPerfil(runtime, dir));
    // A7: o mesmo diretorio por outro caminho (link simbolico) e a mesma conta, nao outro perfil.
    const real = caminhoRealDoPerfil(dir);
    const mesmo = store.perfis.find(p => p.runtime === runtime && caminhoRealDoPerfil(diretorioDoPerfil(p)) === real);
    if (mesmo) throw new ErroDoCatalogo((m) => m.accounts.mesmoDiretorioDoPerfil(dir, mesmo.id, real));
    store.perfis.push(perfil);
    return perfil;
  });
}

/** `remove` desativa: o diretorio e o login do CLI ficam onde estao. */
export function desativarPerfil(raiz: string, id: string): PerfilDeRuntime {
  return atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    p.estado = 'desativado';
    return { ...p };
  });
}

/**
 * RM-117 (D9): grava ou retira o teto de sessoes vivas do perfil. `null` retira o campo, e o registro volta a ser o
 * legado (sem limite). Valor fora do contrato e recusado antes de qualquer gravacao.
 *
 * GO-FIX 1 (B2): o teto e um so por conta entre os projetos da maquina. O valor vai primeiro ao registro compartilhado,
 * sob a trava do store do projeto; so depois o store do projeto e gravado. Falha ao publicar recusa com
 * `limiteNaoPublicado` e nada e aplicado: o comando nunca diz que aplicou um teto que os outros projetos nao veem.
 */
export function definirLimiteDoPerfil(raiz: string, id: string, limite: number | null): PerfilDeRuntime {
  if (limite !== null && limiteDeSessoesValido(limite) === null) throw new ErroDoCatalogo((m) => m.accounts.perfilInvalido);
  return atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    if (limite === null) delete p.limiteSessoesVivas; else p.limiteSessoesVivas = limite;
    // D11: o teto e da conta; os outros projetos que despacham pelo mesmo diretorio passam a ve-lo.
    publicarLimiteDaConta(p, limite);
    return { ...p };
  });
}

/** Volta ao rodizio (login de assinatura conferido ou prazo de cota vencido). Perfil desativado so volta por `add`. */
export function reativarPerfil(raiz: string, id: string): PerfilDeRuntime {
  const p = atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    if (p.estado === 'desativado') throw new ErroDoCatalogo((m) => m.accounts.estaDesativado(id));
    p.estado = 'ativo'; p.esgotadoAte = null;
    return { ...p };
  });
  // I-49: login conferido ou prazo vencido vale para a conta, entao sai do registro compartilhado.
  publicarEstadoDaConta(p, raizDoEstado(raiz));
  return p;
}

/** RM-064 T7: `accounts check` materializa a disponibilidade que antes existia só na leitura pura. */
export function expirarPerfisVencidos(raiz: string, agoraMs = Date.now()): PerfilDeRuntime[] {
  const temVencido = lerPerfis(raiz).perfis.some(p => p.estado === 'esgotado' && p.esgotadoAte !== null &&
    Date.parse(p.esgotadoAte) <= agoraMs);
  if (!temVencido) return [];
  const expirados = atualizarPerfis(raiz, store => {
    const saida: PerfilDeRuntime[] = [];
    for (const p of store.perfis) {
      if (p.estado !== 'esgotado' || p.esgotadoAte === null || Date.parse(p.esgotadoAte) > agoraMs) continue;
      p.estado = 'ativo'; p.esgotadoAte = null;
      saida.push({ ...p });
    }
    return saida;
  });
  for (const p of expirados) publicarEstadoDaConta(p, raizDoEstado(raiz), agoraMs);
  return expirados;
}

export type TipoDeLimiteDaConta = 'sessao' | 'semanal' | 'gasto-admin' | 'outro' | 'nenhum';

/**
 * Classificação conservadora da evidência curta guardada; texto desconhecido continua desconhecido. O limite de gasto
 * dito por extenso vence o semanal: a fala real "individual spend limit ... your weekly limit resets" é de gasto, e
 * a semana ali é só o prazo de volta.
 */
export function classificarTipoDeLimite(detalhe: string | null | undefined): TipoDeLimiteDaConta {
  const texto = detalhe ?? '';
  if (!texto) return 'nenhum';
  if (/spend(?:ing)?\s+(?:cap|limit)|limite\s+de\s+gasto/iu.test(texto)) return 'gasto-admin';
  if (/weekly|semana(?:l)?/iu.test(texto)) return 'semanal';
  if (/admin(?:istrator|istrador)?/iu.test(texto)) return 'gasto-admin';
  if (/session|sess[aã]o|\b\d+(?:[.,]\d+)?\s*(?:hours?|horas?|h)\b/iu.test(texto)) return 'sessao';
  return 'outro';
}

export function tipoDeLimiteDoPerfil(p: PerfilDeRuntime): TipoDeLimiteDaConta {
  return p.ultimaFalha?.motivo === 'runtime.quota-exhausted' ? classificarTipoDeLimite(p.ultimaFalha.detalhe) : 'nenhum';
}

/**
 * D5: marca a falha de conta. Cota esgotada sai do rodizio ate `esgotadoAte`; auth ausente
 * sai sem prazo, ate o login ser refeito e conferido.
 */
export function marcarFalhaDePerfil(raiz: string, id: string, falha: {
  estado: 'esgotado' | 'sem-auth' | 'provider-pago'; esgotadoAte: string | null; motivo: string; detalhe: string; em?: string;
}): PerfilDeRuntime {
  if (falha.estado === 'esgotado' && (falha.esgotadoAte === null || !Number.isFinite(Date.parse(falha.esgotadoAte))))
    throw new ErroDoCatalogo((m) => m.accounts.cotaExigePrazo);
  const marcado = atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    if (p.estado !== 'desativado') p.estado = falha.estado;
    p.esgotadoAte = falha.estado === 'esgotado' ? falha.esgotadoAte : null;
    p.ultimaFalha = { motivo: falha.motivo, em: falha.em ?? new Date().toISOString(), detalhe: detalheCurto(falha.detalhe) };
    return { ...p };
  });
  // I-49: a falha e da CONTA; as outras fabricas do mesmo usuario passam a enxerga-la.
  if (marcado.estado !== 'desativado') publicarEstadoDaConta(marcado, raizDoEstado(raiz));
  return marcado;
}

const detalheCurto = (detalhe: string): string => Array.from(detalhe.replace(/\p{Cc}/gu, ' ')).slice(0, LIMITE_DETALHE).join('');

/**
 * A14: conferencia de login INCONCLUSIVA (timeout, resposta ilegivel, binario ausente). Nao e prova
 * de login perdido: so a `ultimaFalha` registra o fato, o estado nao muda, e o proximo despacho
 * confere de novo antes de usar o perfil.
 */
export function registrarConferenciaInconclusiva(raiz: string, id: string, detalhe: string, em = new Date().toISOString()): PerfilDeRuntime {
  return atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    p.ultimaFalha = { motivo: 'runtime.unavailable', em, detalhe: detalheCurto(msg('pt-BR').accounts.inconclusiva(detalhe)) };
    return { ...p };
  });
}

/** Uso bem sucedido: carimba o instante e devolve ao rodizio o perfil cujo prazo de cota venceu. */
export function registrarUsoDePerfil(raiz: string, id: string, em = new Date().toISOString()): PerfilDeRuntime {
  const p = atualizarPerfis(raiz, store => {
    const p = exigirPerfil(store, id);
    p.ultimoUso = em;
    if (p.estado === 'esgotado' && p.esgotadoAte !== null && Date.parse(p.esgotadoAte) <= Date.parse(em)) {
      p.estado = 'ativo'; p.esgotadoAte = null;
    }
    return { ...p };
  });
  // I-49: uso bem sucedido prova que a conta responde; se outro projeto a marcou, a marca sai.
  if (p.estado === 'ativo' && lerContasCompartilhadas().some((c) => { try { return c.chave === chaveDaConta(p); } catch { return false; } })) {
    publicarEstadoDaConta(p, raizDoEstado(raiz), Date.parse(em));
  }
  return p;
}

// ---------------------------------------------------------------------------
// I-49 (RM-040): estado da CONTA compartilhado entre os projetos do mesmo usuario.
// ---------------------------------------------------------------------------

/**
 * O store de perfis e por projeto, mas a conta e do usuario: tres fabricas na mesma maquina
 * apontam para o mesmo `CLAUDE_CONFIG_DIR`. Quando uma delas ve a cota esgotada, o login perdido
 * ou a credencial paga, as outras precisam saber antes de bater na mesma parede.
 *
 * O registro mora em `~/.orkastery/private/contas.json`, com as mesmas garantias do store (pasta
 * 0700, arquivo 0600 do proprio usuario, sem link simbolico, gravacao atomica sob lock). A chave
 * e o runtime mais o caminho REAL do diretorio do perfil: o id do perfil e do projeto, a conta e
 * do diretorio. Nenhum segredo entra aqui, como no store.
 *
 * O registro so escurece: ele nunca devolve ao rodizio um perfil que o projeto marcou fora, e
 * leitura com problema vale registro vazio (o despacho segue como antes da I-49).
 */
export const CONTRATO_CONTAS = 'ork.contas-compartilhadas/v1';
export const ARQUIVO_CONTAS = 'contas.json';
const LIMITE_CONTAS_BYTES = 64 * 1024;

type EstadoCompartilhado = 'esgotado' | 'sem-auth' | 'provider-pago';
const ESTADOS_COMPARTILHADOS: readonly string[] = ['esgotado', 'sem-auth', 'provider-pago'];

export interface ContaCompartilhada {
  /** `<runtime>:<caminho real do diretorio do perfil>`. */
  chave: string;
  estado: EstadoCompartilhado;
  esgotadoAte: string | null;
  motivo: string;
  detalhe: string;
  em: string;
  /** Raiz do projeto que viu a falha: so para a pessoa saber de onde veio. */
  projeto: string;
}

export interface RegistroDeContas { contrato: typeof CONTRATO_CONTAS; contas: ContaCompartilhada[] }

export function pastaDasContas(): string {
  // Testes e o `ork eval` apontam para uma pasta propria, para nunca tocar o registro do usuario.
  const isolada = process.env.ORK_CONTAS_DIR;
  if (isolada && path.isAbsolute(isolada)) return isolada;
  // Pelo caminho real do home: a pasta privada so vale sem link simbolico no caminho.
  let home = os.homedir();
  try { home = fs.realpathSync(home); } catch { /* home ausente: a leitura vale vazio */ }
  return path.join(home, '.orkastery', 'private');
}

export function chaveDaConta(p: PerfilDeDespacho): string {
  return `${p.runtime}:${caminhoRealDoPerfil(diretorioDoPerfil(p))}`;
}

function validarRegistroDeContas(v: unknown): RegistroDeContas {
  if (!v || typeof v !== 'object' || (v as { contrato?: unknown }).contrato !== CONTRATO_CONTAS ||
      !Array.isArray((v as { contas?: unknown }).contas)) throw new ErroDoCatalogo((m) => m.accounts.registroInvalido);
  const contas = (v as { contas: unknown[] }).contas.map((c) => {
    const o = c as Record<string, unknown>;
    if (!o || typeof o.chave !== 'string' || !ESTADOS_COMPARTILHADOS.includes(String(o.estado)) ||
        typeof o.motivo !== 'string' || typeof o.detalhe !== 'string' || typeof o.projeto !== 'string' || typeof o.em !== 'string')
      throw new ErroDoCatalogo((m) => m.accounts.contaInvalida);
    return { chave: o.chave, estado: o.estado as EstadoCompartilhado, esgotadoAte: data(o.esgotadoAte ?? null, 'esgotadoAte'),
      motivo: o.motivo, detalhe: detalheCurto(o.detalhe), em: data(o.em, 'em') as string, projeto: o.projeto };
  });
  return { contrato: CONTRATO_CONTAS, contas };
}

/** Le o registro. Ausente, ilegivel ou com dono e modo errados vale vazio: o registro so escurece. */
export function lerContasCompartilhadas(): ContaCompartilhada[] {
  const pasta = pastaDasContas();
  try {
    const pastaSt = validarPasta(pasta);
    const fd = fs.openSync(path.join(pasta, ARQUIVO_CONTAS), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd), atual = fs.lstatSync(pasta);
      if (!st.isFile() || st.nlink !== 1 || st.uid !== uid() || (st.mode & 0o777) !== 0o600 || st.size > LIMITE_CONTAS_BYTES ||
          atual.dev !== pastaSt.dev || atual.ino !== pastaSt.ino) return [];
      return validarRegistroDeContas(JSON.parse(fs.readFileSync(fd, 'utf8'))).contas;
    } finally { fs.closeSync(fd); }
  } catch {
    return [];
  }
}

export function garantirPastaDasContas(): { pasta: string; st: fs.Stats } {
  const pasta = pastaDasContas();
  fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
  fs.chmodSync(pasta, 0o700);
  return { pasta, st: validarPasta(pasta) };
}

/** O diretorio da conta ainda existe? Entrada de diretorio apagado (sandbox, conta removida) sai. */
function contaAindaExiste(c: ContaCompartilhada): boolean {
  const dir = c.chave.slice(c.chave.indexOf(':') + 1);
  return path.isAbsolute(dir) && fs.existsSync(dir);
}

/**
 * Grava no registro o estado que o projeto acabou de ver na conta do perfil: falha de conta
 * entra (ou substitui a anterior), perfil de volta ao rodizio sai. Entradas com prazo vencido
 * saem junto. Melhor esforco: o registro nunca derruba a operacao do projeto.
 */
export function publicarEstadoDaConta(p: PerfilDeRuntime, projeto: string, agoraMs = Date.now()): void {
  try {
    const chave = chaveDaConta(p);
    const { pasta, st } = garantirPastaDasContas();
    comLockDoStore(pasta, () => {
      const vivas = lerContasCompartilhadas().filter((c) => c.chave !== chave && contaAindaExiste(c) &&
        !(c.estado === 'esgotado' && c.esgotadoAte !== null && Date.parse(c.esgotadoAte) <= agoraMs));
      if (ESTADOS_COMPARTILHADOS.includes(p.estado) && !(p.estado === 'esgotado' && p.esgotadoAte === null)) {
        vivas.push({ chave, estado: p.estado as EstadoCompartilhado, esgotadoAte: p.estado === 'esgotado' ? p.esgotadoAte : null,
          motivo: p.ultimaFalha?.motivo ?? 'runtime.unavailable', detalhe: p.ultimaFalha?.detalhe ?? '',
          em: p.ultimaFalha?.em ?? new Date(agoraMs).toISOString(), projeto });
      }
      gravarArquivoPrivado(pasta, st, ARQUIVO_CONTAS,
        JSON.stringify({ contrato: CONTRATO_CONTAS, contas: vivas } satisfies RegistroDeContas, null, 2) + '\n');
    }, ARQUIVO_CONTAS);
  } catch { /* o registro compartilhado e melhor esforco: o store do projeto ja foi gravado */ }
}

/**
 * O store do projeto com o que as outras fabricas viram na mesma conta. So escurece: perfil
 * desativado ou com credencial paga continua como esta; esgotado local com prazo maior mantem o
 * dele. Entrada vencida nao vale.
 */
export function aplicarContasCompartilhadas(store: StoreDePerfis, contas: readonly ContaCompartilhada[],
  agoraMs = Date.now()): StoreDePerfis {
  if (contas.length === 0) return store;
  const porChave = new Map(contas.map((c) => [c.chave, c]));
  return { contrato: store.contrato, perfis: store.perfis.map((p) => {
    if (p.estado === 'desativado' || p.estado === 'provider-pago') return p;
    let c: ContaCompartilhada | undefined;
    try { c = porChave.get(chaveDaConta(p)); } catch { return p; }
    if (!c) return p;
    const falha = { motivo: c.motivo, em: c.em, detalhe: detalheCurto(msg('pt-BR').accounts.vistoEmOutroProjeto(c.detalhe)) };
    if (c.estado === 'esgotado') {
      const ate = c.esgotadoAte === null ? NaN : Date.parse(c.esgotadoAte);
      if (!(ate > agoraMs)) return p;
      if (p.estado === 'esgotado' && p.esgotadoAte !== null && Date.parse(p.esgotadoAte) >= ate) return p;
      if (p.estado === 'sem-auth') return p;
      return { ...p, estado: 'esgotado', esgotadoAte: c.esgotadoAte, ultimaFalha: falha };
    }
    return { ...p, estado: c.estado, esgotadoAte: null, ultimaFalha: falha };
  }) };
}

/** Os perfis que o despacho enxerga: o store do projeto com o estado compartilhado das contas. */
export function lerPerfisComContas(raiz: string, agoraMs = Date.now()): StoreDePerfis {
  return aplicarLimitesCompartilhados(aplicarContasCompartilhadas(lerPerfis(raiz), lerContasCompartilhadas(), agoraMs),
    lerLimitesCompartilhados());
}

// ---------------------------------------------------------------------------
// RM-117 (D9, D11): o limite de sessoes vivas visto por todos os projetos que usam a conta.
// ---------------------------------------------------------------------------

export const CONTRATO_LIMITES = 'ork.limites-de-contas/v1';
export const ARQUIVO_LIMITES = 'limites-de-contas.json';

/**
 * GO-FIX 2 (B3): o registro compartilhado de limites existe, mas nao passa no contrato (dono, modo, tamanho, contrato,
 * JSON ou entrada). Ninguem admite nem grava a partir dele; a mensagem diz como corrigir.
 */
export class RegistroDeLimitesInvalido extends ErroDoCatalogo {
  constructor(readonly arquivo: string) {
    super((m) => m.accounts.limitesCompartilhadosInvalidos(arquivo));
  }
}

/**
 * O limite de cada conta (`chaveDaConta`), gravado por `ork accounts limite` em qualquer projeto: um inteiro, ou `null`
 * quando a ultima gravacao retirou o limite. Registro ausente e o estado inicial: o mapa vazio, e cada projeto segue
 * com o proprio store. GO-FIX 2 (B3): registro presente e invalido falha fechado com `RegistroDeLimitesInvalido`; ele
 * nunca vira mapa vazio, porque o mapa vazio devolveria o teto local antigo.
 */
export function lerLimitesCompartilhados(): Map<string, number | null> {
  const pasta = pastaDasContas(), arquivo = path.join(pasta, ARQUIVO_LIMITES);
  try {
    return lerRegistroDeLimites(pasta, arquivo);
  } catch {
    if (registroDeLimitesAusente(arquivo)) return new Map();
    throw new RegistroDeLimitesInvalido(arquivo);
  }
}

/** So a ausencia do arquivo (ou da pasta) e estado inicial; qualquer outra falha deixa o registro presente. */
function registroDeLimitesAusente(arquivo: string): boolean {
  try {
    fs.lstatSync(arquivo);
    return false;
  } catch (e) {
    const codigo = (e as NodeJS.ErrnoException).code;
    return codigo === 'ENOENT' || codigo === 'ENOTDIR';
  }
}

function lerRegistroDeLimites(pasta: string, arquivo: string): Map<string, number | null> {
  const pastaSt = validarPasta(pasta);
  const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd), atual = fs.lstatSync(pasta);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== uid() || (st.mode & 0o777) !== 0o600 || st.size > LIMITE_CONTAS_BYTES ||
        atual.dev !== pastaSt.dev || atual.ino !== pastaSt.ino) throw new Error('registro de limites fora do modo privado');
    const bruto = JSON.parse(fs.readFileSync(fd, 'utf8')) as { contrato?: unknown; limites?: unknown } | null;
    const limites = bruto?.limites;
    if (bruto?.contrato !== CONTRATO_LIMITES || !limites || typeof limites !== 'object' || Array.isArray(limites)) {
      throw new Error('registro de limites fora do contrato');
    }
    const entradas = Object.entries(limites as Record<string, unknown>);
    // Entrada fora do contrato invalida o registro inteiro: descartar so ela tambem devolveria o teto local antigo.
    if (!entradas.every(([chave, v]) => chave.length > 0 && (v === null || limiteDeSessoesValido(v) !== null))) {
      throw new Error('entrada de limite fora do contrato');
    }
    return new Map(entradas as [string, number | null][]);
  } finally { fs.closeSync(fd); }
}

/**
 * Grava o limite da conta no registro compartilhado; `null` grava a retirada, para que ela tambem chegue aos outros
 * projetos. GO-FIX 1 (B2): a falha nao e engolida; vira `limiteNaoPublicado`, e quem chama nao aplica nada.
 * GO-FIX 2 (B3): com o registro presente e invalido, a recusa e `RegistroDeLimitesInvalido` e nada e gravado.
 */
export function publicarLimiteDaConta(p: PerfilDeDespacho, limite: number | null): void {
  try {
    const chave = chaveDaConta(p);
    const { pasta, st } = garantirPastaDasContas();
    comLockDoStore(pasta, () => {
      const limites = lerLimitesCompartilhados();
      limites.set(chave, limite);
      gravarArquivoPrivado(pasta, st, ARQUIVO_LIMITES, JSON.stringify({ contrato: CONTRATO_LIMITES,
        limites: Object.fromEntries([...limites.entries()].sort((a, b) => a[0].localeCompare(b[0]))) }, null, 2) + '\n');
    }, ARQUIVO_LIMITES);
  } catch (e) {
    // GO-FIX 2 (B3): registro invalido nunca e reconstruido a partir do vazio; as entradas ficam como estao.
    if (e instanceof RegistroDeLimitesInvalido) throw e;
    throw new ErroDoCatalogo((m) => m.accounts.limiteNaoPublicado(p.id));
  }
}

/**
 * O limite efetivo da conta (GO-FIX 1, B2): o registro compartilhado e a fonte unica do teto. Como toda gravacao passa
 * por ele antes do store do projeto, a entrada dele e sempre a mais nova, e vence o valor local antigo de qualquer
 * projeto (inteiro aplica o teto, `null` retira). Sem entrada para a conta, ou sem registro, vale o store do projeto, e
 * o perfil legado sem limite em nenhum lugar segue sem limite. Registro invalido nunca chega aqui: a leitura recusa antes.
 */
export function aplicarLimitesCompartilhados(store: StoreDePerfis, limites: ReadonlyMap<string, number | null>): StoreDePerfis {
  if (limites.size === 0) return store;
  return { contrato: store.contrato, perfis: store.perfis.map((p) => {
    let chave: string;
    try { chave = chaveDaConta(p); } catch { return p; }
    if (!limites.has(chave)) return p;
    const limite = limites.get(chave)!;
    if ((limite ?? undefined) === p.limiteSessoesVivas) return p;
    const copia: PerfilDeRuntime = { ...p };
    if (limite === null) delete copia.limiteSessoesVivas; else copia.limiteSessoesVivas = limite;
    return copia;
  }) };
}

/**
 * RM-117 (D12): os perfis que saem do rodizio automatico por limite: cheio, ou com limite e inventario inconclusivo.
 * Perfil sem limite nunca entra aqui, e o rodizio por carga dele segue igual.
 */
export function perfisSemVaga(perfis: readonly PerfilDeRuntime[],
  leituras: ReadonlyMap<string, { vivas: readonly string[]; completa: boolean }>): string[] {
  return perfis.filter((p) => {
    const leitura = leituras.get(p.id);
    const vaga = vagaDoPerfil(p, leitura ? { ocupadas: leitura.vivas.length, completa: leitura.completa } : null);
    return vaga === 'cheio' || vaga === 'inconclusivo';
  }).map((p) => p.id);
}

// ---------------------------------------------------------------------------
// Escolha do perfil (leitura pura do store).
// ---------------------------------------------------------------------------

export function perfisDoRuntime(store: StoreDePerfis, runtime: string): PerfilDeRuntime[] {
  return store.perfis.filter(p => p.runtime === runtime);
}

/** Ativo, ou esgotado com o prazo ja vencido. `sem-auth`, `provider-pago` e `desativado` nunca recebem despacho. */
export function perfilDisponivel(p: PerfilDeRuntime, agoraMs = Date.now()): boolean {
  if (p.estado === 'ativo') return true;
  return p.estado === 'esgotado' && p.esgotadoAte !== null && Date.parse(p.esgotadoAte) <= agoraMs;
}

/** Única lista de candidatos automáticos: estado configurado continua existindo, mas nunca vira destino. */
export function perfisDisponiveis(store: StoreDePerfis, runtime: string, agoraMs = Date.now()): PerfilDeRuntime[] {
  return perfisDoRuntime(store, runtime).filter((p) => perfilDisponivel(p, agoraMs));
}

/**
 * I-33 (D14, D16): politica de troca automatica entre perfis do MESMO runtime, lida do manifesto
 * (`runtime_profiles.rotate_same_runtime_on_quota` e `..._on_auth`). A troca entre runtimes pela
 * ordem de fallback do bloco nao depende dela. O que e esgotamento (troca) e o que e rate limit
 * comum (nunca troca, espera a janela) sai do criterio unico `naturezaDoLimite` (adapters/claude-bg).
 */
export interface PoliticaDeRotacao {
  mesmoRuntimePorCota: boolean; mesmoRuntimePorAuth: boolean;
  /** RM-056 (D2): ausente vale `ordem`, o comportamento de antes. */
  distribuir?: 'ordem' | 'carga';
}
/** Defaults da D16: por cota ligada (decisao do dono em 19/09/2026) e por login perdido ligada. */
export const POLITICA_PADRAO: PoliticaDeRotacao = { mesmoRuntimePorCota: true, mesmoRuntimePorAuth: true };

export function politicaDeRotacao(manifesto: { runtime_profiles?: { rotate_same_runtime_on_quota?: unknown;
  rotate_same_runtime_on_auth?: unknown; distribuir?: unknown } }): PoliticaDeRotacao {
  const r = manifesto.runtime_profiles;
  return { mesmoRuntimePorCota: r?.rotate_same_runtime_on_quota !== false,
    mesmoRuntimePorAuth: r?.rotate_same_runtime_on_auth !== false,
    ...(r?.distribuir === 'carga' ? { distribuir: 'carga' as const } : {}) };
}

/**
 * D14: o perfil da vez do runtime, na ordem do store. `desativado` e `provider-pago` nunca foram
 * elegiveis e sao pulados. `sem-auth` so e pulado com a troca por login ligada. Perfil esgotado
 * (ou ja tentado nesta rotacao) so e pulado com a troca por cota ligada: desligada, ele SEGURA o
 * runtime ate o prazo, e nenhum outro perfil do mesmo runtime o substitui automaticamente.
 */
export function proximoPerfilDisponivel(store: StoreDePerfis, runtime: string, politica: PoliticaDeRotacao,
  opcoes: { excluir?: readonly string[]; agoraMs?: number } = {}): PerfilDeRuntime | null {
  const agoraMs = opcoes.agoraMs ?? Date.now();
  for (const p of perfisDoRuntime(store, runtime)) {
    if (p.estado === 'desativado' || p.estado === 'provider-pago') continue;
    if (p.estado === 'sem-auth') { if (politica.mesmoRuntimePorAuth) continue; return null; }
    if (!(opcoes.excluir ?? []).includes(p.id) && perfilDisponivel(p, agoraMs)) return p;
    if (!politica.mesmoRuntimePorCota) return null;
  }
  return null;
}

/**
 * RM-056 (D3): a escolha por carga. Respeita a politica da D14 (sem perfil da vez pela ordem, sem
 * perfil nenhum: a mesma retencao do runtime), e entre os perfis disponiveis vence o de menor
 * carga (sessoes vivas da conta nesta maquina); empate pelo `ultimoUso` mais antigo (nunca usado
 * primeiro), depois a ordem do store. O `ultimoUso` e gravado no despacho, entao dois despachos
 * seguidos com carga igual vao a perfis diferentes mesmo antes de o runtime listar a sessao.
 */
export function proximoPerfilPorCarga(store: StoreDePerfis, runtime: string, politica: PoliticaDeRotacao,
  carga: ReadonlyMap<string, number>, opcoes: { excluir?: readonly string[]; agoraMs?: number } = {}): PerfilDeRuntime | null {
  const daVez = proximoPerfilDisponivel(store, runtime, politica, opcoes);
  if (!daVez) return null;
  const agoraMs = opcoes.agoraMs ?? Date.now();
  const candidatos = perfisDisponiveis(store, runtime, agoraMs)
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !(opcoes.excluir ?? []).includes(p.id));
  const uso = (p: PerfilDeRuntime) => p.ultimoUso === null ? -Infinity : Date.parse(p.ultimoUso);
  candidatos.sort((x, y) => (carga.get(x.p.id) ?? 0) - (carga.get(y.p.id) ?? 0) || uso(x.p) - uso(y.p) || x.i - y.i);
  return candidatos[0]?.p ?? daVez;
}

/**
 * D14: quando o runtime volta a ter perfil da vez, pela mesma regra da escolha. Com a troca por
 * cota desligada, e o prazo do perfil que segura o runtime; ligada, o menor prazo entre os
 * esgotados. Sem prazo (so login ausente, ou perfil ainda disponivel), `null`.
 */
export function prazoDoRuntime(store: StoreDePerfis, runtime: string, politica: PoliticaDeRotacao, agoraMs = Date.now()): string | null {
  const prazos: string[] = [];
  for (const p of perfisDoRuntime(store, runtime)) {
    if (p.estado === 'desativado' || p.estado === 'provider-pago') continue;
    if (p.estado === 'sem-auth') { if (politica.mesmoRuntimePorAuth) continue; break; }
    if (p.estado === 'esgotado' && p.esgotadoAte !== null && Date.parse(p.esgotadoAte) > agoraMs) prazos.push(p.esgotadoAte);
    if (!politica.mesmoRuntimePorCota) break;
  }
  return prazos.sort()[0] ?? null;
}

/** Menor prazo entre os runtimes informados, pela politica da D14: prazo da fila duravel (P4). */
export function prazoDaFila(store: StoreDePerfis, runtimes: readonly string[], politica: PoliticaDeRotacao,
  agoraMs = Date.now()): string | null {
  return runtimes.map(r => prazoDoRuntime(store, r, politica, agoraMs)).filter((p): p is string => p !== null).sort()[0] ?? null;
}

/** Menor `esgotadoAte` futuro entre os perfis dos runtimes informados, sem politica (leitura do store). */
export function menorEsgotadoAte(store: StoreDePerfis, runtimes: readonly string[], agoraMs = Date.now()): string | null {
  const prazos = store.perfis.filter(p => runtimes.includes(p.runtime) && p.estado === 'esgotado' && p.esgotadoAte !== null &&
    Date.parse(p.esgotadoAte) > agoraMs).map(p => p.esgotadoAte as string).sort();
  return prazos[0] ?? null;
}

/**
 * Linhas da tabela de `ork accounts list` e `ork accounts check`: sem segredo, porque o store
 * nao guarda nenhum. I-35: a tabela e texto para pessoa, entao as tres colunas de horario saem
 * no fuso do dono; o store e a saida `--json` continuam em UTC ISO. Quem imprime diz o fuso uma
 * vez, pela `legendaDoFuso()`, quando `perfisComHorario` acusa alguma coluna preenchida.
 */
export function linhasDePerfis(store: StoreDePerfis): string[][] {
  // RM-061 (F3b): o estado (dado do store e do `--json`) so se traduz aqui, pelo id; o motivo tipado sai igual.
  const m = msg().accounts;
  return store.perfis.map(p => [p.id, p.runtime, diretorioDoPerfil(p), m.estado(p.estado),
    p.esgotadoAte ? formatarDataHora(p.esgotadoAte) : '-', p.ultimoUso ? formatarDataHora(p.ultimoUso) : '-',
    p.ultimaFalha ? m.falhaEm(p.ultimaFalha.motivo, formatarDataHora(p.ultimaFalha.em)) : '-']);
}

/** True quando a tabela mostra algum horario, e a mensagem precisa dizer o fuso uma vez. */
export function perfisComHorario(store: StoreDePerfis): boolean {
  return store.perfis.some(p => p.esgotadoAte !== null || p.ultimoUso !== null || p.ultimaFalha !== null);
}
/** As colunas da tabela em pt-BR; o CLI usa as do catalogo, no locale do comando (`msg().accounts.colunas`). */
export const COLUNAS_DE_PERFIS: string[] = [...msg('pt-BR').accounts.colunas];
