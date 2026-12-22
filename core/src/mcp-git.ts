/** Commit estreito no núcleo instalado. Repositórios com hooks/helpers que as operações
 * executariam ficam explicitamente indisponíveis; nenhum hook ou configuração é desativado. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { exigirManifesto } from './manifest';
import { lerThread, dirThread, blocoDaThread } from './thread';
import { lerClaims } from './claims';
import { branchDaWorktree } from './worktree';
import { diagnosticoNomeForaDeUtf8, validarArquivosEstadoMcp } from './mcp-artifacts';
import { comEstadoParaGit, auditarEstado, raizDoEstado } from './estado-thread';
import { adquirirRegiao, argumentoDeLease, expirado, lerLease, liberar, leasesColidentes, podarRegioesDeThreadsFechadas, tipoDoLease } from './leases';
import { lerLedger, registrar } from './ledger';
import { contratosTocados } from './contrato-publico';
import { cicloSemCheck } from './prova-minima';
import { Lease } from './types';
import { CONTRATO_DERIVACAO_BUNDLE_CI, rodadaVigente } from './ci-bundle-derivacao';

export interface PedidoCommitMcp { threadId: string; expectedHead: string; paths: string[]; mensagem: string }
export interface ArtefatoDerivadoCommitMcp {
  arquivo: string;
  contrato: typeof CONTRATO_DERIVACAO_BUNDLE_CI;
  thread: string;
  head: string;
  verifyRun: string;
  claimsSha256: string;
  sha256: string;
  oid: string;
}
interface BaseResultadoCommitMcp {
  estadoAuditado: boolean;
  /** Identifica derivacao conferida; nao afirma que o artefato verificou a si mesmo. */
  artefatosDerivados?: ArtefatoDerivadoCommitMcp[];
}
export type ResultadoCommitMcp =
  | (BaseResultadoCommitMcp & { ok: true; commit: string; erro: null })
  | (BaseResultadoCommitMcp & { ok: false; commit: string | null; erro: string });
/** Canal interno das provas; não faz parte do pedido nem do schema da ferramenta MCP. */
export interface GanchosDeTesteCommitMcp {
  depoisDoAdd: () => void | Promise<void>;
  /** Porta interna da suíte: nunca integra PedidoCommitMcp nem o schema da ferramenta. */
  plataforma?: NodeJS.Platform;
  configuracaoEmbutida?: string;
  procIndisponivel?: boolean;
}
export const TIPO_MCP_GIT_ROLLBACK_FAILED = 'mcp_git_rollback_failed' as const;
export interface EventoMcpGitRollbackFailed {
  commit: string;
  expectedHead: string;
  head: string | null;
  etapa: 'ref' | 'indice';
  causa: string;
  paths: string[];
  artefatosDerivados: ArtefatoDerivadoCommitMcp[];
  origem: 'mcp.git';
  sessionId?: string;
  despachoEm?: string;
}
export class FalhaAoDesfazerCommit extends Error {
  constructor(public readonly etapa: 'ref' | 'indice', public readonly causa: string,
    public readonly head: string | null) {
    super('mcp.git.bundle.commit.rollback.failed');
  }
}
const GIT = '/usr/bin/git', LIMITE = 262144, TTL = 120000, TMP_DO_WORKER = '/tmp';
const LIMITE_BUNDLE = 16 * 1024 * 1024;
/**
 * RM-130: limite de memória da saída de cada comando Git. O buffer acompanha a saída real; acima daqui a
 * operação recusa com `output.limit`. `LIMITE` vale só para as mensagens do worker de commit.
 */
export const LIMITE_DE_SAIDA_DO_GIT = 64 * 1024 * 1024;
const DIR_DO_BUNDLE = '.ork-ci';
function falha(codigo: string): never { throw Error('mcp.git.' + codigo); }
function validar(p: PedidoCommitMcp): void {
  if (!p || typeof p !== 'object' || Object.keys(p).sort().join(',') !== 'expectedHead,mensagem,paths,threadId' ||
      typeof p.threadId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(p.threadId) ||
      typeof p.expectedHead !== 'string' || !/^[a-f0-9]{40}$/.test(p.expectedHead) ||
      typeof p.mensagem !== 'string' || !p.mensagem.trim() || p.mensagem.length > 2048 || /[\x00-\x08\x0b-\x1f\x7f]/.test(p.mensagem) ||
      !Array.isArray(p.paths) || !p.paths.length || p.paths.length > 32 || new Set(p.paths).size !== p.paths.length) falha('request.invalid');
  for (const f of p.paths) if (typeof f !== 'string' || !f || f.length > 512 || path.isAbsolute(f) ||
      path.normalize(f) !== f || /[\x00-\x1f\x7f\\]/.test(f) || f.split('/').some(x => !x || x === '.' || x === '..' ||
        ['.git','.orkastery','.codex','.agents','.claude'].includes(x) || x === '.env' || x.startsWith('.env.'))) falha('path.invalid');
}
function dentro(root: string, file: string): boolean { return file.startsWith(root + path.sep); }
/**
 * Confere que o caminho e fisicamente o que diz ser, dentro da worktree.
 *
 * I-43: um caminho AUSENTE passa, e so quando e arquivo. Sem isso o nucleo nao
 * conseguia commitar uma DELECAO pelo proprio transporte: `fs.lstatSync` estourava
 * antes do `git add`, e um GO que remove um arquivo ficava sem como entregar a
 * remocao. Foi exatamente o que travou a saida de `fx-objective-oscillation`.
 *
 * O buraco que isso poderia abrir esta fechado por tres lados:
 *   - `validar()` ja recusou `..`, caminho absoluto, `.git`, `.orkastery` e afins
 *     ANTES daqui, entao "ausente" nunca significa "fora do escopo";
 *   - `git add` recusa pathspec que nunca existiu, entao caminho inventado continua
 *     reprovando, so que com outra mensagem;
 *   - o `lstat` (que NAO segue symlink) continua sendo feito quando o caminho existe,
 *     entao symlink pendurado nao escapa pela porta do ausente: ele tem lstat valido,
 *     nao e arquivo regular, e cai em `path.unsafe` como antes.
 * E a selecao do indice e do commit continua conferida contra `p.paths` depois.
 */
function fisico(root: string, file: string, arquivo = false): void {
  if (file !== root && !dentro(root,file)) falha('scope.invalid');
  let s: fs.Stats;
  try {
    s = fs.lstatSync(file);
  } catch {
    if (arquivo) return;
    falha('path.unsafe');
  }
  if (fs.realpathSync(file) !== file) falha('path.symlink');
  if (arquivo ? !s.isFile() || s.nlink !== 1 : !s.isDirectory()) falha('path.unsafe');
}
function ambiente(env:NodeJS.ProcessEnv=process.env,plataforma:NodeJS.Platform=process.platform): NodeJS.ProcessEnv {
  // HOME preserva configurações efetivas do usuário; chaves desconhecidas recusam.
  // Variáveis GIT/SSH/GPG vindas do cliente não são transportadas ao worker.
  return { HOME: env.HOME, USER: env.USER, LOGNAME: env.LOGNAME,
    XDG_CONFIG_HOME:env.XDG_CONFIG_HOME, PATH:'/usr/bin:/bin', LANG:'C.UTF-8', TMPDIR:TMP_DO_WORKER,
    ...(plataforma==='darwin'?{GIT_CONFIG_NOSYSTEM:'1'}:{}) };
}

/** A dispensa de claim vale somente para os bytes que o nucleo acabou de derivar da ultima rodada verde. */
function conferirBundleDerivado(raiz:string,threadId:string,wt:string,expectedHead:string,arquivo:string,
  claims:ReturnType<typeof lerClaims>):ArtefatoDerivadoCommitMcp|null {
  const esperado=path.posix.join(DIR_DO_BUNDLE,`${threadId}.json`);
  if(arquivo.startsWith(DIR_DO_BUNDLE+'/') && arquivo.endsWith('.json') && arquivo!==esperado)
    falha('bundle.thread.invalid');
  if(arquivo!==esperado)return null;
  const absoluto=path.join(wt,arquivo);
  if(!fs.existsSync(absoluto))falha('bundle.missing');
  fisico(wt,absoluto,true);
  const stat=fs.statSync(absoluto);
  if(stat.size>LIMITE_BUNDLE)falha('bundle.changed');
  const bytes=fs.readFileSync(absoluto);
  let bundle:Record<string,unknown>;
  try {bundle=JSON.parse(bytes.toString('utf8')) as Record<string,unknown>;} catch {falha('bundle.changed');}
  const eventos=lerLedger(dirThread(raiz,threadId));
  const ultimoVerify=eventos.filter(e=>e.tipo==='verify_run').at(-1);
  if(!ultimoVerify || ultimoVerify.veredito!=='verdade sustentada' || ultimoVerify.parcial===true)
    falha('bundle.verify.invalid');
  const reciboDoUltimo=ultimoVerify.recibo as Record<string,unknown>|undefined;
  if(!reciboDoUltimo || typeof reciboDoUltimo.claimsSha256!=='string' ||
      !/^[a-f0-9]{64}$/.test(reciboDoUltimo.claimsSha256))falha('bundle.verify.invalid');
  // RM-101: a rodada de outro HEAD recusa antes de qualquer conferencia do recibo.
  const vigente=rodadaVigente({thread:threadId,eventos,claims,repositorio:wt,head:expectedHead});
  if(!vigente.ok && vigente.causa==='head')falha('bundle.head.stale');
  const derivacao=bundle!.derivacao as Record<string,unknown>|undefined;
  if(!derivacao || derivacao.contrato!==CONTRATO_DERIVACAO_BUNDLE_CI)falha('bundle.receipt.missing');
  if(bundle!.thread!==threadId || derivacao.thread!==threadId)falha('bundle.thread.invalid');
  if(derivacao.head!==expectedHead)falha('bundle.head.stale');
  if(typeof derivacao.verifyRun!=='string' || derivacao.verifyRun!==ultimoVerify.eventId)
    falha('bundle.verify.invalid');
  if(derivacao.claimsSha256!==reciboDoUltimo.claimsSha256)falha('bundle.verify.invalid');
  const rodada=eventos.find(e=>e.tipo==='verify_run' && e.eventId===derivacao.verifyRun);
  if(!rodada || rodada.veredito!=='verdade sustentada' || rodada.parcial===true)
    falha('bundle.verify.invalid');
  const reciboDaRodada=rodada.recibo as Record<string,unknown>|undefined;
  if(reciboDaRodada?.claimsSha256!==derivacao.claimsSha256)falha('bundle.verify.invalid');
  const preparo=eventos.filter(e=>e.tipo==='ci_bundle_prepared').at(-1);
  if(!preparo || preparo.arquivo!==esperado || preparo.contrato!==CONTRATO_DERIVACAO_BUNDLE_CI)
    falha('bundle.receipt.missing');
  if(preparo.head!==expectedHead)falha('bundle.head.stale');
  if(preparo.verifyRun!==derivacao.verifyRun)falha('bundle.verify.invalid');
  if(preparo.claimsSha256!==derivacao.claimsSha256)falha('bundle.verify.invalid');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  if(preparo.sha256!==sha256)falha('bundle.changed');
  if(!vigente.ok) {
    if(vigente.causa==='claims')falha('bundle.claims.stale');
    falha('bundle.verify.invalid');
  }
  if(derivacao.claimsSha256!==vigente.derivacao.claimsSha256)falha('bundle.claims.stale');
  const oid=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return {arquivo:esperado,contrato:CONTRATO_DERIVACAO_BUNDLE_CI,thread:threadId,head:expectedHead,
    verifyRun:derivacao.verifyRun,claimsSha256:derivacao.claimsSha256 as string,sha256,oid};
}

/** O indice precisa apontar para os mesmos bytes regulares que receberam a dispensa de claim. */
function conferirDerivadosNoIndice(wt:string,derivados:ArtefatoDerivadoCommitMcp[]):void {
  for(const derivado of derivados) {
    const entrada=git(wt,['ls-files','-s','-z','--',derivado.arquivo]);
    if(entrada!==`100644 ${derivado.oid} 0\t${derivado.arquivo}\0`)falha('bundle.changed');
  }
}
/** Se a segunda leitura do objeto divergir, a ref volta ao pai esperado e o indice volta ao estado anterior. */
export function conferirDerivadosNoCommit(wt:string,expectedHead:string,commit:string,
  derivados:ArtefatoDerivadoCommitMcp[],registro?:{raiz:string;threadId:string;paths:string[];
    vinculo?:{sessionId:string;despachoEm:string}}):void {
  const divergente=derivados.some(derivado=>
    git(wt,['rev-parse','--verify',`${commit}:${derivado.arquivo}`]).trim()!==derivado.oid);
  if(!divergente)return;
  const observarHead=():string|null=>{try{return git(wt,['rev-parse','--verify','HEAD']).trim();}catch{return null;}};
  const causaSemPrefixo=(e:unknown):string=>String((e as Error).message)
    .replace(/^mcp\.git\.command\.failed: /,'');
  const registrarFalha=(etapa:'ref'|'indice',e:unknown):never=>{
    const falhaAoDesfazer=new FalhaAoDesfazerCommit(etapa,causaSemPrefixo(e),observarHead());
    if(registro)registrar(dirThread(registro.raiz,registro.threadId),registro.threadId,TIPO_MCP_GIT_ROLLBACK_FAILED,{
      commit,expectedHead,head:falhaAoDesfazer.head,etapa,causa:falhaAoDesfazer.causa,paths:registro.paths,
      artefatosDerivados:derivados,origem:'mcp.git',...registro.vinculo,
    } satisfies EventoMcpGitRollbackFailed);
    throw falhaAoDesfazer;
  };
  try {git(wt,['update-ref','-m','ork_git_commit: desfaz objeto divergente','HEAD',expectedHead,commit]);}
  catch(e) {registrarFalha('ref',e);}
  try {git(wt,['reset','-q',expectedHead,'--',...derivados.map(x=>x.arquivo)]);}
  catch(e) {registrarFalha('indice',e);}
  falha('bundle.commit.mismatch');
}

/** Commit observável após a tentativa: null só quando a branch voltou ao HEAD esperado. */
export function commitQueFicou(head:string|null,criado:string,esperado:string):string|null {
  return head===esperado ? null : criado;
}

/** Vinculo da sessao conferido no ledger e no registro nativo da thread. */
export function vinculoDoDespacho(raiz:string,t:ReturnType<typeof lerThread>,dispatchId?:string):
  {sessionId:string;despachoEm:string}|undefined {
  if(dispatchId===undefined)return undefined;
  if(!/^[a-f0-9-]{36}$/.test(dispatchId))falha('session.invalid');
  const despachos=lerLedger(dirThread(raiz,t.id)).filter(e=>e.tipo==='phase_dispatch');
  const despacho=despachos.filter(e=>(e.identidade as {dispatchId?:string}|undefined)?.dispatchId===dispatchId).at(-1);
  const proximo=despacho ? despachos[despachos.indexOf(despacho)+1] : undefined;
  const sessoes=despacho ? t.sessoes.filter(s=>s.sessionId===despacho.sessionId && s.origem!=='adocao' &&
    s.fase===despacho.fase && s.promptSha256===despacho.promptSha256 && typeof s.despachadaEm==='string' &&
    Date.parse(s.despachadaEm)>=Date.parse(despacho.ts) &&
    (!proximo || Date.parse(s.despachadaEm)<Date.parse(proximo.ts))) : [];
  if(sessoes.length!==1)falha('session.invalid');
  return {sessionId:sessoes[0].sessionId!,despachoEm:sessoes[0].despachadaEm!};
}
/**
 * Fatia 2 do ensaio da 0.5.0 (P8): como o git saiu, sem o stderr, que pode citar caminho e conteudo.
 * O sinal vem antes do erro (CHECK, rodada 1, S4): prazo estourado e saida acima do limite matam o git
 * que ja executou; so o erro sem sinal (ENOENT, EACCES) e git que nem rodou.
 */
export function comoOGitSaiu(r: { status: number | null; signal?: NodeJS.Signals | null; error?: Error }): string {
  const codigo = r.error ? (r.error as NodeJS.ErrnoException).code ?? 'erro' : '';
  if (r.signal) return `interrompido por ${r.signal}${codigo ? ` (${codigo})` : ''}`;
  if (r.error) return `nao executou (${codigo})`;
  return `saiu ${r.status}`;
}
/** RM-130: saída acima do limite tem código próprio; toda outra falha, inclusive prazo, segue em `command.failed`. */
export function recusaDoGit(subcomando: string,
  r: { status: number | null; signal?: NodeJS.Signals | null; error?: Error }): string {
  // O Node pode relatar ENOBUFS sem sinal, quando o git já terminou antes de ser interrompido.
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS')
    return `output.limit: git ${subcomando} passou do limite de ${LIMITE_DE_SAIDA_DO_GIT / (1024 * 1024)} MiB de saida por comando`;
  return `command.failed: git ${subcomando} ${comoOGitSaiu(r)}`;
}
function git(wt: string, args: string[], input?: string): string {
  const r=spawnSync(GIT,['--no-pager','--literal-pathspecs',...args],{cwd:wt,env:ambiente(),
    encoding:'utf8',input,timeout:10000,killSignal:'SIGKILL',maxBuffer:LIMITE_DE_SAIDA_DO_GIT});
  // O subcomando e sempre o primeiro argumento interno, nunca entrada do cliente.
  // A recusa vem antes de qualquer uso de `stdout`: saída cortada nunca vira inventário.
  if(r.status!==0 || r.signal || r.error) falha(recusaDoGit(args[0],r));
  return r.stdout;
}

/** O worker só recebe este canal criado pelo processo pai; o cliente MCP nunca escolhe caminho nem sinal. */
function validarCanalDeTeste(diretorio?: string): string|undefined {
  if (!diretorio) return undefined;
  const real = fs.realpathSync(diretorio), tmp = fs.realpathSync(TMP_DO_WORKER);
  if (path.dirname(real) !== tmp || !path.basename(real).startsWith('ork-mcp-git-teste-') || !fs.statSync(real).isDirectory())
    falha('worker.invalid');
  return real;
}
function esperarTesteDepoisDoAdd(diretorio?: string): void {
  const real=validarCanalDeTeste(diretorio);
  if (!real) return;
  fs.writeFileSync(path.join(real, 'adicionado'), '', { flag: 'wx', mode: 0o600 });
  const pausa = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(path.join(real, 'liberar'))) Atomics.wait(pausa, 0, 0, 10);
}
/** Lista positiva de configuração passiva. Não é blacklist de shell. */
function configPassiva(chave: string, valor: string, credenciaisInertes = false, redeInerte = false): boolean {
  if (credenciaisInertes && (chave==='credential.helper' || /^credential\..+\.helper$/.test(chave))) return valor.length<=8192 && !valor.includes('\0');
  // Definição não executa nada: a ausência de uso efetivo é provada abaixo.
  if (/^filter\.[a-zA-Z0-9._-]+\.(clean|smudge|process|required)$/.test(chave)) return valor.length<=8192 && !valor.includes('\0');
  if (['user.name','user.email'].includes(chave)) return !!valor.trim() && valor.length<=512 && !/[\x00-\x1f]/.test(valor);
  // RM-051: só afrouxa a checagem de dono, e o Git só a lê no sistema ou no global; o repositório
  // continua conferido chave a chave aqui. A imagem do runner hospedado do GitHub grava `safe.directory=*`.
  if (chave==='safe.directory') return valor.length<=4096 && !/[\x00-\x1f\x7f]/.test(valor);
  // RM-037 (defeitosdeco D-3): a seção do próprio produto (por exemplo `orkastery.cortefeito`, lida
  // pela trava do corte no pre-push). O Git nunca lê essa seção, então ela não executa nada.
  if (/^orkastery\.[a-z0-9-]+$/.test(chave)) return valor.length<=512 && !/[\x00-\x1f\x7f]/.test(valor);
  if (['core.filemode','core.logallrefupdates','core.ignorecase','core.precomposeunicode'].includes(chave)) return /^(true|false)$/.test(valor);
  if (chave==='core.repositoryformatversion') return valor==='0';
  if (['core.bare','commit.gpgsign','tag.gpgsign','core.fsmonitor'].includes(chave)) return valor==='false';
  if (chave==='core.autocrlf') return ['true','false','input'].includes(valor);
  if (chave==='core.eol') return ['lf','crlf','native'].includes(valor);
  // Metadado do VS Code: não é variável do Git. O valor não sai do perfil nem vira argumento.
  if (/^branch\..+\.vscode-merge-base$/.test(chave)) return valor.length<=2048 && !/[\x00-\x1f\x7f]/.test(valor);
  // O commit pode usar este nível ao gravar objetos soltos; é dado fechado, não caminho nem comando.
  if (chave==='core.compression') return /^(?:-1|[0-9])$/.test(valor);
  // Só `git pull` consulta a estratégia; o modo interativo permanece fora da lista positiva.
  if (chave==='pull.rebase') return ['true','false','merges'].includes(valor);
  if (redeInerte) {
    // Status e commit locais não abrem transporte HTTP. O SHIP e as consultas de rede usam o perfil estrito.
    if (chave==='http.postbuffer') return /^(?:0|[1-9][0-9]*)(?:[kmg])?$/i.test(valor) && valor.length<=32;
    if (chave==='http.lowspeedlimit' || chave==='http.lowspeedtime') return /^(?:0|[1-9][0-9]*)$/.test(valor) && valor.length<=20;
    if (chave==='http.version') return /^(?:HTTP\/1\.1|HTTP\/2)$/i.test(valor);
  }
  if (chave==='init.defaultbranch') return /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(valor);
  if (/^remote\.[a-zA-Z0-9._-]+\.(url|fetch|gh-resolved|glab-resolved-head)$/.test(chave) ||
      /^branch\.[a-zA-Z0-9._/-]+\.(remote|merge)$/.test(chave))
    return valor.length<=2048 && !/[\x00-\x1f]/.test(valor);
  return false;
}
/**
 * Metadados graváveis pelo Git/API não podem redirecionar escrita para fora.
 *
 * RM-037 (fatia 3, defeito 5): no armazém de objetos (`objects/`), arquivo regular com mais de um vínculo
 * passa. O git nunca abre arquivo de lá para escrita: cria um temporário e renomeia, e objeto que já existe
 * só tem o horário renovado. O vínculo não redireciona escrita, e um clone local liga os objetos por hard
 * link (7.621 em 29/09): um clone qualquer travava o `ork_git_status` e o `ork_git_commit` de todas as
 * threads. Fora de `objects/` (refs, logs, índice), segue um vínculo só, e a recusa diz o caminho e a receita.
 */
function arvoreMetadados(root:string,alvo:string,opcoes:{armazemDeObjetos?:boolean;relativoA?:string}={}):void {
  if(!fs.lstatSync(alvo,{throwIfNoEntry:false}))return;
  // O caminho da recusa e relativo a raiz do repositorio, onde a receita roda; com caractere fora do
  // conjunto seguro (ref com `+` ou espaco, por exemplo), vai entre aspas simples para a receita copiar certo.
  const rotulo=(f:string)=>{
    const r=path.relative(opcoes.relativoA ?? path.dirname(root),f).replace(/[\x00-\x1f\x7f]/g,'?').slice(0,200);
    return /^[A-Za-z0-9._/-]+$/.test(r) ? r : `'${r.replace(/'/g,"'\\''")}'`;
  };
  let vistos=0;
  const visitar=(f:string,profundidade:number)=>{
    if(++vistos>8192) falha(`metadata.unsupported: mais de 8192 entradas em ${rotulo(alvo)}`+(opcoes.armazemDeObjetos
      ? '; empacote os objetos soltos sem perda com git repack -d (git count-objects -v mostra quantos)' : ''));
    if(profundidade>32) falha(`metadata.unsupported: mais de 32 niveis em ${rotulo(alvo)}`);
    const st=fs.lstatSync(f,{throwIfNoEntry:false});
    if(!st)return; // Uma retomada pode remover a fila ou o candidato depois da enumeracao.
    if(st.isSymbolicLink()) falha(`metadata.unsafe: link simbolico em ${rotulo(f)}`);
    if(!st.isDirectory() && !st.isFile()) falha(`metadata.unsafe: ${rotulo(f)} nao e arquivo regular nem pasta`);
    if(st.isFile() && st.nlink!==1 && !opcoes.armazemDeObjetos) falha(`metadata.unsafe: hard link em ${rotulo(f)} (${st.nlink} vinculos); `+
      `tire o vinculo sem perder conteudo: cp -p ${rotulo(f)} ${rotulo(f+'.tmp')} && mv ${rotulo(f+'.tmp')} ${rotulo(f)}`);
    if(f!==root && !dentro(root,f))falha(`metadata.unsafe: ${rotulo(f)} fora de ${path.basename(root)}`);
    if(st.isDirectory()) {
      let entradas:Buffer[];
      try {entradas=fs.readdirSync(f,{encoding:'buffer'});}
      catch(e) {if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
      for(const bytes of entradas) {
        const n=bytes.toString('utf8');
        // Perda de bytes nao e ENOENT transitorio: o nome decodificado pode nem apontar para esta entrada.
        if(!Buffer.from(n,'utf8').equals(bytes))falha('metadata.unsafe: '+diagnosticoNomeForaDeUtf8(opcoes.relativoA ?? path.dirname(root),f,bytes));
        visitar(path.join(f,n),profundidade+1);
      }
    }
  };
  if(fs.realpathSync(alvo)!==alvo)falha(`metadata.unsafe: ${rotulo(alvo)} passa por link simbolico`);visitar(alvo,0);
}
/** Cobre também refresh do índice e checkout/diff internos da API de estado.
 * --cached e worktree devem concordar na ausência de filtros, sem executar driver.
 * Não suporta .gitattributes materializado pela API: a ordem de checkout poderia
 * produzir um estado intermediário diferente dos dois snapshots verificados. */
function atributosPassivos(wt:string,id:string,selecionados:string[]):string {
  const index=git(wt,['ls-files','--stage','-z']).split('\0').filter(Boolean);
  if(index.some(entry=>entry.startsWith('160000 ')))falha('execution-profile.unsupported: gitlinks');
  const tracked=git(wt,['ls-files','-z']).split('\0').filter(Boolean);
  const prefixo=`.orkastery/threads/${id}/`;
  if(tracked.some(f=>f.startsWith(prefixo) && path.posix.basename(f)==='.gitattributes'))falha('execution-profile.unsupported: atributos de estado materializaveis');
  const nomes=[...new Set([...tracked,...selecionados])].sort();
  if(nomes.some(f=>!f || f.includes('\0')))falha('execution-profile.unsupported: inventario de atributos');
  const input=nomes.join('\0')+'\0',resultados:string[]=[];
  for(const cached of [false,true]) {
    const raw=git(wt,['check-attr',...(cached?['--cached']:[]),'-z','--stdin','filter'],input);
    const partes=raw.split('\0');
    if(partes.pop()!=='' || partes.length!==nomes.length*3)falha('execution-profile.unsupported: atributos inconclusivos');
    for(let i=0;i<nomes.length;i++)if(partes[i*3]!==nomes[i] || partes[i*3+1]!=='filter' || !['unspecified','unset'].includes(partes[i*3+2]))
      falha('execution-profile.unsupported: filtro efetivo preservado');
    resultados.push(raw);
  }
  return resultados.join('\0');
}
/**
 * RM-037 (defeitosdeco D-3): hooks que os comandos Git do status e do commit (`config`, `ls-files`,
 * `check-attr`, `rev-parse`, `symbolic-ref`, `diff`, `diff-tree`, `add` e `commit` sem `--amend`)
 * nunca invocam. Lista positiva: nome fora dela (`pre-commit`, `commit-msg`, `reference-transaction`,
 * `post-index-change`, nome que o Git criar amanhã) continua recusado, e nada é desativado.
 */
export const HOOKS_INERTES_DO_COMMIT: ReadonlySet<string> = new Set(['pre-push', 'pre-rebase', 'post-checkout', 'post-merge',
  'pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update', 'push-to-checkout', 'applypatch-msg',
  'pre-applypatch', 'post-applypatch', 'sendemail-validate', 'pre-merge-commit', 'post-rewrite',
  'p4-changelist', 'p4-prepare-changelist', 'p4-post-changelist', 'p4-pre-submit']);
/** O que a operação faria com o hook e a saída exata, para a recusa nomear os dois. */
export interface HooksDaOperacao { inertes: ReadonlySet<string>; correcao: string; configuracaoDeRedeInerte?: boolean }
export const HOOKS_DO_COMMIT: HooksDaOperacao = { inertes: HOOKS_INERTES_DO_COMMIT,
  correcao: 'o commit do MCP o executaria; commite pelo shell da worktree, onde o hook roda como sempre',
  configuracaoDeRedeInerte: true };
/** Padrão estrito (SHIP): merge e push executariam qualquer hook, inclusive o pre-push. */
export const HOOKS_ESTRITOS: HooksDaOperacao = { inertes: new Set(),
  correcao: 'o SHIP do MCP o executaria (merge ou push); entregue por PR com o bundle do ork ci prepare, ou pelo ork ship do CLI' };

type EscopoDaConfiguracao = 'system'|'global'|'local'|'worktree'|'command';
interface ConfiguracaoDoGit { escopo: EscopoDaConfiguracao; chave: string; valor: string }
const ESCOPOS_DA_CONFIGURACAO = new Set<EscopoDaConfiguracao>(['system','global','local','worktree','command']);
interface CenarioDeTesteDaConfiguracao {
  plataforma: NodeJS.Platform;
  configuracaoEmbutida: string;
}

/** `--null --show-scope --list`: pares `escopo\0chave[\nvalor]\0`, sem ambiguidade por quebra de linha no valor. */
function inventarioDaConfiguracao(raw: string): ConfiguracaoDoGit[] {
  const partes=raw.split('\0');
  if(partes.pop()!=='' || partes.length%2!==0)falha('execution-profile.unsupported: configuracao preservada (inventario inconclusivo)');
  const resultado:ConfiguracaoDoGit[]=[];
  for(let i=0;i<partes.length;i+=2) {
    const escopo=partes[i] as EscopoDaConfiguracao,item=partes[i+1],separador=item.indexOf('\n');
    const chave=(separador<0?item:item.slice(0,separador)).toLowerCase();
    if(!ESCOPOS_DA_CONFIGURACAO.has(escopo) || !chave)
      falha('execution-profile.unsupported: configuracao preservada (inventario inconclusivo)');
    resultado.push({escopo,chave,valor:separador<0?'':item.slice(separador+1)});
  }
  return resultado;
}

/** A suíte simula a camada embutida da Apple sem trocar o executável fixo nem o pedido público. */
function configuracaoVisivel(wt:string,cenario?:CenarioDeTesteDaConfiguracao):string {
  const raw=git(wt,['config','--null','--show-scope','--list']);
  if(!cenario || ambiente(process.env,cenario.plataforma).GIT_CONFIG_NOSYSTEM==='1')return raw;
  return cenario.configuracaoEmbutida+raw;
}

/** Nunca expõe subseção: ela pode conter nome de branch, URL, login ou outro identificador privado. */
function rotuloDaConfiguracao(chave: string): string {
  const normalizada=chave.toLowerCase(),primeiro=normalizada.indexOf('.'),ultimo=normalizada.lastIndexOf('.');
  const segura=(parte:string)=>parte.replace(/[^a-z0-9_-]/g,'?').slice(0,96);
  if(primeiro<=0)return 'chave-invalida';
  const secao=segura(normalizada.slice(0,primeiro)),variavel=segura(normalizada.slice(ultimo+1));
  if(!secao || !variavel)return 'chave-invalida';
  return primeiro===ultimo?`${secao}.${variavel}`:`${secao}.<subsecao>.${variavel}`;
}

function perfil(wt: string, comum: string, gitdir: string,id:string,selecionados:string[],hooksDaOperacao:HooksDaOperacao=HOOKS_ESTRITOS,
  cenarioDeTeste?:CenarioDeTesteDaConfiguracao): string {
  fisico(path.dirname(comum),comum); fisico(comum,gitdir);
  for(const nome of ['objects','refs','logs','info'])arvoreMetadados(comum,path.join(comum,nome),{armazemDeObjetos:nome==='objects'});
  for(const nome of ['index','logs','refs'])arvoreMetadados(gitdir,path.join(gitdir,nome),{relativoA:path.dirname(comum)});
  const estado=path.join(path.dirname(comum),'.orkastery');
  for(const nome of ['leases','state-backups']) {const f=path.join(estado,nome);if(fs.lstatSync(f,{throwIfNoEntry:false}))fisico(estado,f);}
  arvoreMetadados(estado,path.join(estado,'leases'));
  for(const nome of ['packed-refs','shallow'])arvoreMetadados(comum,path.join(comum,nome));
  const alternates=path.join(comum,'objects/info/alternates');
  if(fs.existsSync(alternates) && fs.statSync(alternates).size)falha('metadata.unsupported: alternates');
  for (const base of [comum,gitdir]) {
    for (const nome of ['config','config.worktree','commondir','HEAD']) {
      const f=path.join(base,nome); if(fs.existsSync(f)) fisico(base,f,true);
    }
    const hooks=path.join(base,'hooks');
    if (fs.lstatSync(hooks,{throwIfNoEntry:false})) {
      fisico(base,hooks);
      for(const nome of fs.readdirSync(hooks)) {
        const f=path.join(hooks,nome),s=fs.lstatSync(f),rotulo=nome.replace(/[^A-Za-z0-9._-]/g,'?').slice(0,64);
        if(!s.isFile() || s.isSymbolicLink()) falha(`execution-profile.unsupported: hooks preservados (${rotulo} nao e arquivo regular)`);
        if(!nome.endsWith('.sample') && (s.mode&0o111)!==0 && !hooksDaOperacao.inertes.has(nome))
          falha(`execution-profile.unsupported: hooks preservados (${rotulo}); ${hooksDaOperacao.correcao}`);
      }
    }
  }
  const raw=configuracaoVisivel(wt,cenarioDeTeste);
  for(const item of inventarioDaConfiguracao(raw)) {
    if(!configPassiva(item.chave,item.valor,true,hooksDaOperacao.configuracaoDeRedeInerte===true))
      falha(`execution-profile.unsupported: configuracao preservada (${rotuloDaConfiguracao(item.chave)}, ${item.escopo})`);
  }
  const atributos=atributosPassivos(wt,id,selecionados);
  return createHash('sha256').update(raw).update('\0').update(atributos).digest('hex');
}
/** Consulta local e passiva; os HEADs sao observacoes, nunca autorizacao ou reserva. */
function estadoGitMcpInterno(raiz:string,threadId:string,cenarioDeTeste?:CenarioDeTesteDaConfiguracao) {
  if(!path.isAbsolute(raiz) || fs.realpathSync(raiz)!==raiz ||
      typeof threadId!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(threadId))falha('request.invalid');
  const c=exigirManifesto(raiz);if(c.raiz!==raiz)falha('project.invalid');
  fisico(raiz,dirThread(raiz,threadId));validarArquivosEstadoMcp(raiz,threadId);
  const t=lerThread(raiz,threadId),wt=t.worktree;
  if(t.id!==threadId || !wt || wt===raiz)falha('thread.worktree.required');
  fisico(raiz,wt);
  const marcador=path.join(wt,'.git');fisico(wt,marcador,true);
  const match=/^gitdir: (.+)\s*$/.exec(fs.readFileSync(marcador,'utf8'));if(!match)falha('worktree.invalid');
  const comum=path.join(raiz,'.git'),gitdir=path.resolve(wt,match![1].trim());
  perfil(wt,comum,gitdir,t.id,[],HOOKS_DO_COMMIT,cenarioDeTeste);
  if(raizDoEstado(wt)!==raiz)falha('worktree.invalid');
  const branch=branchDaWorktree(t),destino=c.manifesto.worktree.base_branch;
  if(git(wt,['symbolic-ref','--quiet','--short','HEAD']).trim()!==branch)falha('branch.invalid');
  const head=git(wt,['rev-parse','--verify','HEAD']).trim();
  const source=git(raiz,['rev-parse','--verify','--end-of-options',`refs/heads/${branch}`]).trim();
  const destination=git(raiz,['rev-parse','--verify','--end-of-options',`refs/heads/${destino}`]).trim();
  if(head!==source || ![source,destination].every(x=>/^[a-f0-9]{40}$/.test(x)))falha('head.invalid');
  return {threadId,source:{branch,head:source},destination:{branch:destino,head:destination},
    scope:'local-only' as const,observedAt:new Date().toISOString()};
}
export function estadoGitMcp(raiz:string,threadId:string) { return estadoGitMcpInterno(raiz,threadId); }
/** Porta interna da suíte; o servidor MCP chama somente estadoGitMcp. */
export function estadoGitMcpEmTeste(raiz:string,threadId:string,cenario:CenarioDeTesteDaConfiguracao) {
  return estadoGitMcpInterno(raiz,threadId,cenario);
}

export type SituacaoDoLeaseNoCommit = 'livre' | 'vencido' | 'proprio' | 'proprio-curto' | 'ocupado';

/**
 * Classifica somente a posse exata que a aquisição temporária do commit encontrou.
 * A operação não infere equivalência por glob, motivo ou família.
 *
 * B1 do CHECK da RM-103: a posse própria só substitui o lease temporário quando vale pelo menos
 * até o prazo dele (`referencia` mais o `TTL` do commit). Mais curta, ela venceria no meio do
 * commit, e outra thread a retomaria como vencida para commitar o mesmo caminho ao mesmo tempo.
 */
export function situacaoDoLeaseNoCommit(lease: Lease|null,nome: string,thread: string,
  referencia: Date=new Date()):SituacaoDoLeaseNoCommit {
  if(!lease)return 'livre';
  if(lease.nome!==nome || tipoDoLease(nome)!=='path')return 'ocupado';
  if(expirado(lease,referencia))return 'vencido';
  if(lease.thread!==thread)return 'ocupado';
  return Date.parse(lease.expiraEm)>=referencia.getTime()+TTL?'proprio':'proprio-curto';
}

function mesmoLease(a:Lease,b:Lease):boolean {
  return a.nome===b.nome && a.thread===b.thread && a.motivo===b.motivo && a.pid===b.pid &&
    a.adquiridoEm===b.adquiridoEm && a.expiraEm===b.expiraEm;
}

/**
 * O worker dedicado e a suíte hermética chamam este corpo; ele não altera o env do servidor.
 * `testeDepoisDoAdd` é o canal só de teste da RM-037: o servidor nunca o passa.
 */
export function executarCommitMcpNoProcesso(raiz: string,p: PedidoCommitMcp,dispatchId?: string,
  referencia:Date=new Date(),testeDepoisDoAdd?:string,cenarioDeTeste?:CenarioDeTesteDaConfiguracao): ResultadoCommitMcp {
  const proprias: Lease[]=[]; let commit: string|null=null, estadoAuditado=false;
  let artefatosDerivados:ArtefatoDerivadoCommitMcp[]=[];
  let vinculo: { sessionId: string; despachoEm: string } | undefined;
  try {
    const canalDeTeste=validarCanalDeTeste(testeDepoisDoAdd);
    if(cenarioDeTeste && !canalDeTeste)falha('worker.invalid');
    validar(p); if(!path.isAbsolute(raiz) || fs.realpathSync(raiz)!==raiz || exigirManifesto(raiz).raiz!==raiz) falha('project.invalid');
    fisico(raiz,dirThread(raiz,p.threadId));validarArquivosEstadoMcp(raiz,p.threadId);
    const t=lerThread(raiz,p.threadId),wt=t.worktree;
    // Identidade vem do startup do servidor, nunca dos argumentos públicos da tool.
    // Sem vínculo conhecido, o recibo continua sem atribuição de sessão.
    vinculo=vinculoDoDespacho(raiz,t,dispatchId);
    if(!wt || t.status==='fechada' || !blocoDaThread(t,t.faseAtual).fases.includes('GO') || wt===raiz) falha('thread.invalid');
    // I-42 (D7): ciclo sem PLAN nem CHECK nao commita contrato publico; a mudanca vira iniciativa.
    if(cicloSemCheck(t) && contratosTocados(p.paths).length) falha('contract.protected');
    fisico(raiz,wt); fisico(raiz,dirThread(raiz,t.id));
    const marcador=path.join(wt,'.git');fisico(wt,marcador,true);
    const match=/^gitdir: (.+)\s*$/.exec(fs.readFileSync(marcador,'utf8'));
    if(!match) falha('worktree.invalid');
    const comum=path.join(raiz,'.git'),gitdir=path.resolve(wt,match![1].trim());
    fisico(comum,gitdir);
    if(raizDoEstado(wt)!==raiz) falha('worktree.invalid');
    const originalPerfil=perfil(wt,comum,gitdir,t.id,p.paths,HOOKS_DO_COMMIT,cenarioDeTeste);
    const conferir=() => {
      validarArquivosEstadoMcp(raiz,t.id);
      if(perfil(wt,comum,gitdir,t.id,p.paths,HOOKS_DO_COMMIT,cenarioDeTeste)!==originalPerfil) falha('execution-profile.changed');
      if(git(wt,['rev-parse','HEAD']).trim()!==p.expectedHead) falha('head.stale');
      if(git(wt,['symbolic-ref','--quiet','--short','HEAD']).trim()!==branchDaWorktree(t)) falha('branch.invalid');
      for(const nome of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply'])
        if(fs.existsSync(path.join(gitdir,nome))) falha('operation.in-progress');
      const claims=lerClaims(raiz,t.id);
      const derivados:ArtefatoDerivadoCommitMcp[]=[];
      for(const f of p.paths) {
        fisico(wt,path.join(wt,f),true);
        const derivado=conferirBundleDerivado(raiz,t.id,wt,p.expectedHead,f,claims);
        if(derivado)derivados.push(derivado);
        else if(!claims.some(c=>c.estado!=='retirada' && c.arquivo===f && c.verificar.length>0)) falha('claim.missing');
      }
      if(derivados.length && p.paths.length!==1)falha('bundle.exclusive');
      artefatosDerivados=derivados;
    };
    conferir();
    if(git(wt,['diff','--cached','--name-only','-z']).length) falha('index.not-empty');
    const regioes=[`worktree-write:${t.id}`,...p.paths.map(f=>'path:'+f)];
    // RM-037 (fatia 3, defeito 4): lease e fila de thread fechada sao orfaos e saem antes da conferencia.
    podarRegioesDeThreadsFechadas(raiz,regioes,t.id);
    for(const nome of regioes) {
      const anterior=lerLease(raiz,nome),situacao=situacaoDoLeaseNoCommit(anterior,nome,t.id,referencia);
      const colidentes=leasesColidentes(raiz,nome,undefined,referencia);
      // A única reentrada aceita é a posse canônica exata desta thread. Outra cópia ou outro glob
      // continua sendo conflito, inclusive quando declara a mesma thread.
      const posseExata=anterior!==null && colidentes.length===1 && mesmoLease(colidentes[0],anterior);
      if(situacao==='proprio' && posseExata)continue;
      // A posse que vence antes do prazo do commit não cobre a escrita: recusa e preserva o lease da dona.
      if(situacao==='proprio-curto' && posseExata)falha(`lease.busy: o lease ${nome} desta thread vence antes do prazo `+
        `do commit; espere o vencimento ou solte com ork lease release ${argumentoDeLease(nome)} --thread ${t.id}`);
      if((situacao==='ocupado' && anterior) || colidentes.length)falha('lease.busy');
      const r=adquirirRegiao(raiz,nome,{thread:t.id,motivo:'MCP git_commit delimitado',ttlMs:TTL,
        retomarVencido:tipoDoLease(nome)==='path'?undefined:false,agora:referencia});
      if(!r.ok || !r.lease) falha('lease.busy');
      proprias.push(r.lease!);
    }
    conferir(); if(git(wt,['diff','--cached','--name-only','-z']).length) falha('index.not-empty');
    comEstadoParaGit(raiz,t.id,wt,()=>{
      let indiceTocado=false;
      try {
        conferir();
        // Fatia 2 do ensaio da 0.5.0 (P8): caminho rastreado entra por `git add -u`, que nao consulta regra de
        // ignore; o `git add` dele, sob regra local (`fontes/` casando `marketplaces/fontes/`), indexava e saia 1.
        // Caminho novo segue pelo `git add`, que continua recusando o ignorado, e vai antes: recusado, os
        // rastreados nem chegam ao indice.
        const rastreados=new Set(git(wt,['ls-files','-z','--',...p.paths]).split('\0').filter(Boolean));
        const antigos=p.paths.filter(f=>rastreados.has(f)),novos=p.paths.filter(f=>!rastreados.has(f));
        if(novos.length) {indiceTocado=true;git(wt,['add','--',...novos]);}
        if(antigos.length) {indiceTocado=true;git(wt,['add','-u','--',...antigos]);}
        const staged=git(wt,['diff','--cached','--name-only','-z']).split('\0').filter(Boolean).sort();
        if(!staged.length || staged.some(f=>!p.paths.includes(f))) falha('index.selection');
        esperarTesteDepoisDoAdd(canalDeTeste);
        conferir();
        conferirDerivadosNoIndice(wt,artefatosDerivados);
        git(wt,['commit','-m',p.mensagem]);
        indiceTocado=false;
        commit=git(wt,['rev-parse','HEAD']).trim();
      } catch(e) {
        if(indiceTocado)try {
          if(git(wt,['rev-parse','HEAD']).trim()===p.expectedHead)
            git(wt,['reset','-q',p.expectedHead,'--',...p.paths]);
        } catch { /* A recusa original continua primaria; a auditoria posterior denuncia o indice. */ }
        throw e;
      }
    });
    if(perfil(wt,comum,gitdir,t.id,p.paths,HOOKS_DO_COMMIT,cenarioDeTeste)!==originalPerfil) falha('execution-profile.changed');
    estadoAuditado=auditarEstado(raiz,t.id,wt).nivel==='ok';
    if(!estadoAuditado) falha('state.audit-failed');
    if(!commit || git(wt,['rev-parse','HEAD^']).trim()!==p.expectedHead) falha('commit.parent-invalid');
    const alterados=git(wt,['diff-tree','--no-commit-id','--name-only','-r','-z',commit]).split('\0').filter(Boolean);
    if(!alterados.length || alterados.some(f=>!p.paths.includes(f))) falha('commit.paths-invalid');
    try {conferirDerivadosNoCommit(wt,p.expectedHead,commit,artefatosDerivados,
      {raiz,threadId:t.id,paths:alterados,vinculo});}
    catch(e) {
      if((e as Error).message==='mcp.git.bundle.commit.mismatch')commit=null;
      else if(e instanceof FalhaAoDesfazerCommit)commit=commitQueFicou(e.head,commit,p.expectedHead);
      throw e;
    }
    registrar(dirThread(raiz,t.id),t.id,'mcp_git_committed',{commit,paths:alterados,origem:'mcp.git',estadoAuditado,
      ...(artefatosDerivados.length?{artefatosDerivados}:{}),...vinculo});
    return {ok:true,commit,erro:null,estadoAuditado,...(artefatosDerivados.length?{artefatosDerivados}:{})};
  } catch(e) {
    const mensagem=(e as Error).message;
    return {ok:false,commit,erro:mensagem.startsWith('mcp.git.')?mensagem:'mcp.git.operation.failed: estado e indice preservados',estadoAuditado};
  } finally {
    for(const l of proprias.reverse()) if(JSON.stringify(lerLease(raiz,l.nome))===JSON.stringify(l)) liberar(raiz,l.nome,l.thread);
  }
}
/** Entrada do servidor: argumentos nunca escolhem executável/env/cwd/opções Git. */
export async function commitMcp(raiz: string,pedido: PedidoCommitMcp,signal?: AbortSignal,dispatchId?: string,
  ganchosDeTeste?:GanchosDeTesteCommitMcp): Promise<ResultadoCommitMcp> {
  validar(pedido);
  if(signal?.aborted) return {ok:false,commit:null,erro:'mcp.git.cancelled',estadoAuditado:false};
  return new Promise(resolve=>{
    const canalDeTeste=ganchosDeTeste
      ? fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(TMP_DO_WORKER),'ork-mcp-git-teste-'))) : undefined;
    const child=spawn(process.execPath,[__filename,'--worker'],{env:ambiente(),detached:true,stdio:['pipe','pipe','pipe']});
    let stdout='',erro=false,fechou=false,inicio:string|undefined,ganchoExecutando=false;
    const identidade=()=>identidadeDoWorkerMcp(child,ganchosDeTeste?.procIndisponivel===true);
    const terminar=()=>{erro=true;if(!fechou && inicio && identidade()===inicio) {try{process.kill(-child.pid!,'SIGKILL');}catch{}}};
    const rodarGancho=()=>{
      if(!canalDeTeste || ganchoExecutando || !fs.existsSync(path.join(canalDeTeste,'adicionado')))return;
      ganchoExecutando=true;
      Promise.resolve().then(()=>ganchosDeTeste!.depoisDoAdd()).then(()=>{
        fs.writeFileSync(path.join(canalDeTeste,'liberar'),'',{flag:'wx',mode:0o600});
      }).catch(()=>terminar());
    };
    const watcher=canalDeTeste ? fs.watch(canalDeTeste,()=>rodarGancho()) : undefined;
    child.once('spawn',()=>{inicio=identidade();if(!inicio){erro=true;child.stdin.end();return;}
      child.stdin.end(JSON.stringify({raiz,pedido,dispatchId,testeDepoisDoAdd:canalDeTeste,
        ...(ganchosDeTeste?.plataforma && ganchosDeTeste.configuracaoEmbutida?{cenarioDeTeste:{
          plataforma:ganchosDeTeste.plataforma,configuracaoEmbutida:ganchosDeTeste.configuracaoEmbutida}}:{})}));rodarGancho();});
    child.stdin.on('error',()=>{erro=true;});
    child.on('error',()=>{erro=true;});
    child.stdout.on('data',(b:Buffer)=>{if(Buffer.byteLength(stdout)+b.length>LIMITE) terminar();else stdout+=b.toString();});
    child.stderr.on('data',()=>{erro=true;});
    signal?.addEventListener('abort',terminar,{once:true});const timer=setTimeout(terminar,45000);
    child.on('close',(code,signalExit)=>{fechou=true;if(code!==0 || signalExit)erro=true;clearTimeout(timer);signal?.removeEventListener('abort',terminar);
      watcher?.close();if(canalDeTeste)fs.rmSync(canalDeTeste,{recursive:true,force:true});
      if(!erro)return resolve(lerResultadoDoWorkerCommit(stdout));
      resolve({ok:false,commit:null,erro:'mcp.git.worker.incomplete: conferir HEAD, indice e leases antes de repetir',estadoAuditado:false});
    });
  });
}

/** A porta de teste chama a mesma lógica usada pelo supervisor; o pedido MCP não a alcança. */
function identidadeDoWorkerMcp(child:{pid?:number;exitCode:number|null;signalCode:NodeJS.Signals|null},
  procIndisponivel=false): string|undefined {
  const pid=child.pid;if(!pid)return undefined;
  try {
    if(procIndisponivel) {
      const ausente=new Error('proc indisponivel') as NodeJS.ErrnoException;ausente.code='ENOENT';throw ausente;
    }
    const st=fs.readFileSync(`/proc/${pid}/stat`,'utf8'),inicioNoProc=st.slice(st.lastIndexOf(')')+2).split(' ')[19];
    return inicioNoProc ? `proc:${pid}:${inicioNoProc}` : undefined;
  } catch(e) {
    const codigo=(e as NodeJS.ErrnoException).code;
    if(codigo!=='ENOENT' && codigo!=='ENOTDIR')return undefined;
    // Sem /proc, o handle do ChildProcess e a identidade portatil. Antes do reap o PID nao pode ser
    // reutilizado; depois do reap, exitCode ou signalCode deixa a identidade indisponivel.
    return child.exitCode===null && child.signalCode===null ? `child:${pid}` : undefined;
  }
}

/** Sucesso do worker só existe com o SHA efetivo; forma parcial vira falha reconciliável. */
export function lerResultadoDoWorkerCommit(stdout: string): ResultadoCommitMcp {
  const incompleto = (): ResultadoCommitMcp => ({ ok: false, commit: null,
    erro: 'mcp.git.worker.incomplete: conferir HEAD, indice e leases antes de repetir', estadoAuditado: false });
  try {
    const r = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof r.estadoAuditado !== 'boolean') return incompleto();
    if (r.ok === true && typeof r.commit === 'string' && /^[a-f0-9]{40}$/.test(r.commit) && r.erro === null) {
      return r as unknown as ResultadoCommitMcp;
    }
    if (r.ok === false && (r.commit === null || typeof r.commit === 'string' && /^[a-f0-9]{40}$/.test(r.commit)) &&
        typeof r.erro === 'string' && r.erro.length > 0) {
      return r as unknown as ResultadoCommitMcp;
    }
  } catch { /* a forma incompleta e a unica resposta segura */ }
  return incompleto();
}
if(require.main===module && process.argv[2]==='--worker') {
  try {const raw=fs.readFileSync(0,'utf8');if(Buffer.byteLength(raw)>LIMITE)falha('request.invalid');
    const p=JSON.parse(raw) as {raiz:string;pedido:PedidoCommitMcp;dispatchId?:string;testeDepoisDoAdd?:string;
      cenarioDeTeste?:CenarioDeTesteDaConfiguracao};
    process.stdout.write(JSON.stringify(executarCommitMcpNoProcesso(p.raiz,p.pedido,p.dispatchId,new Date(),
      p.testeDepoisDoAdd,p.cenarioDeTeste)));}
  catch {process.stdout.write(JSON.stringify({ok:false,commit:null,erro:'mcp.git.worker.invalid',estadoAuditado:false}));}
}

/** Guards internos compartilhados: não expõem opções ao cliente MCP. */
export { perfil as perfilGitMcp, git as gitPassivoMcp, fisico as caminhoFisicoGitMcp, arvoreMetadados as metadadosGitMcp,
  configPassiva as configuracaoPassivaGitMcp, ambiente as ambienteGitMcp, identidadeDoWorkerMcp };
/** O prazo do lease temporário do commit, que a posse própria reaproveitada precisa cobrir (B1 da RM-103). */
export { TTL as PRAZO_DO_LEASE_DO_COMMIT_MS };
