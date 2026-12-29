/** Recibo durável do callback MCP local, autenticado por chave fora das threads. */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { raizDoEstado } from './estado-thread';
import { dirThread } from './thread';
import { EventoLedger } from './types';
import { lerLedger } from './ledger';
import { alvoDoPedido, escolhasDoPedido, PedidoHitl, PedidoHitlQualquer, validarPedidoHitl,
  VereditoGate, vereditoDoGate } from './hitl-contract';
import { reciboDoAtestado, reciboDoMaterial } from './hitl-local-atestado';
import { comDiretorioValidado, InjecaoDoAcessoRelativo } from './acesso-diretorio-validado';

export interface AtestacaoLocal {
  raiz: string; thread: string; pedidoId: string; contexto: string; pedidoSha256: string;
  host: 'claude-code' | 'codex' | 'orkview'; connectionId: string; requestId: string;
  /** A resposta literal do humano: numero de opcao OU texto livre de uma pergunta nativa. */
  opcao: string; recebidoEm: string;
  /** D12: `gate` decide o bloco; `session` responde a pergunta nativa de uma sessao. */
  alvo?: 'gate' | 'session';
}

/** D12: o recibo de uma resposta de sessao entregue pelo canal MCP local. */
interface DadosReciboLocalSessao {
  contrato: 'ork.hitl-local-session/v1'; thread: string; pedidoId: string;
  contexto: string; pedidoSha256: string; host: 'claude-code' | 'codex' | 'orkview';
  connectionId: string; requestId: string; recebidoEm: string;
  fase: string; sessionId: string; runtime: string; instancia: string; bloqueio: string;
  envioId: string; estado: 'entregue';
  /** O corpo respondido nunca entra no artefato; so o seu hash. */
  respostaSha256: string;
  /** O recibo que o receptor confirmou, derivado do mesmo hash de resposta. */
  reciboEntrega: string;
}

/** RM-106 (D10): reserva anterior à entrega, no contrato de ingresso já público. */
interface DadosIngressoLocalSessao {
  contrato: 'ork.hitl-ingress/v1'; thread: string; pedidoId: string; pedidoSha256: string;
  por: `mcp-local:${'claude-code'|'codex'|'orkview'}`; mensagem: string; recebidoEm: string;
  recibo: string; respostaSha256: string; canal: 'claude-code'|'codex'|'orkview'; observadoEm: string;
}

interface DadosReciboLocal {
  contrato: 'ork.hitl-local-ingress/v1'; thread: string; pedidoId: string;
  contexto: string; pedidoSha256: string; host: 'claude-code' | 'codex' | 'orkview';
  connectionId: string; requestId: string; recebidoEm: string;
  fase: VereditoGate['fase']; sobre: string; estado: VereditoGate['estado']; opcao: number | null;
}

/**
 * RM-059 (T8.1, D3 e D12 da thread ork-rm059ritual): o recibo da nota do MASTER pelo dialogo nativo. Mesmo cofre e mesma
 * chave do gate; guarda o hash do porque, nunca o texto (o texto vai ao MASTER log da thread).
 */
export const CONTRATO_RECIBO_DA_NOTA = 'ork.hitl-local-master-note/v1' as const;
/**
 * RM-059 (D12 da thread ork-rm059ritual): o `avaliadoPor` da nota pelo dialogo nativo. O host da conexao fica no
 * `canal` e no recibo; a identidade e uma so, aceita pelo `autoriaHumana` de qualquer versao do `ork`.
 */
export const IDENTIDADE_DA_NOTA_NATIVA = 'dono (dialogo nativo)' as const;
interface DadosReciboLocalNota {
  contrato: typeof CONTRATO_RECIBO_DA_NOTA; thread: string; pedidoId: string;
  host: 'claude-code' | 'codex' | 'orkview'; connectionId: string; requestId: string; recebidoEm: string;
  score: number; justificativaSha256: string;
}

const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
const uid = (): number => {
  const atual = process.getuid?.();
  if (atual === undefined) throw new Error('hitl.local.evidencia-invalida');
  return atual;
};

function validarDiretorio(file: string, modo: number): fs.Stats {
  const st = fs.lstatSync(file);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid() || (st.mode & 0o777) !== modo ||
      fs.realpathSync(file) !== file) throw new Error('hitl.local.evidencia-invalida');
  return st;
}

function diretorioPrivado(file: string): fs.Stats {
  try { fs.mkdirSync(file, { mode: 0o700 }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  return validarDiretorio(file, 0o700);
}

export type ResultadoDaProvaLocal = { ok: true; executada?: false } |
  { ok: false; codigo: 'hitl.canal.prova-local-falhou' };

/**
 * Prova somente a capacidade de escrita e releitura. Nao cria pedido, resposta, recibo ou
 * evento de ledger, e o temporario exclusivo sempre sai antes do retorno.
 */
export function provarAcessoLocal(raiz: string, injecao: InjecaoDoAcessoRelativo = {},
  bytes: Buffer = randomBytes(32)): ResultadoDaProvaLocal {
  const estado = path.join(raizDoEstado(raiz), '.orkastery');
  const pasta = path.join(estado, 'private');
  const nome = `.prova-local-${randomUUID()}.tmp`;
  try {
    const stEstado = fs.lstatSync(estado);
    if (!stEstado.isDirectory() || stEstado.isSymbolicLink() || fs.realpathSync(estado) !== estado) {
      throw new Error('hitl.local.evidencia-invalida');
    }
    try { fs.lstatSync(pasta); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, executada: false };
      throw e;
    }
    validarDiretorio(pasta, 0o700);
    return comDiretorioValidado(pasta, (diretorio) => {
      try {
        diretorio.criarArquivoExclusivo(nome, 0o600, (arquivo) => {
          arquivo.escreverArquivo(bytes);
          arquivo.sincronizar();
        });
        const lidos = diretorio.comArquivo(nome, fs.constants.O_RDONLY, (arquivo) => arquivo.lerArquivo());
        if (!lidos.equals(bytes)) throw new Error('hitl.local.prova-divergente');
        return { ok: true } as const;
      } finally {
        if (diretorio.estatuto(nome)) diretorio.remover(nome);
        diretorio.sincronizar();
      }
    }, injecao);
  } catch {
    return { ok: false, codigo: 'hitl.canal.prova-local-falhou' };
  }
}

/** RM-058 (N1): exportada só para o arco #Noctum derivar a subchave dele (`noctum-arco.ts`). */
export function chaveLocal(raiz: string, criar: boolean): Buffer {
  const estado = path.join(raizDoEstado(raiz), '.orkastery');
  const stEstado = fs.lstatSync(estado);
  if (!stEstado.isDirectory() || stEstado.isSymbolicLink() || fs.realpathSync(estado) !== estado) {
    throw new Error('hitl.local.chave-invalida');
  }
  const pasta = path.join(estado, 'private');
  criar ? diretorioPrivado(pasta) : validarDiretorio(pasta, 0o700);
  return comDiretorioValidado(pasta, (acesso) => {
    if (criar) {
      const temp = `.${randomUUID()}.tmp`;
      try {
        acesso.criarArquivoExclusivo(temp, 0o600, (arquivo) => {
          arquivo.escreverArquivo(randomBytes(32).toString('hex') + '\n');
          arquivo.sincronizar();
        });
        try { acesso.ligar(temp, 'hitl-local-signing.key'); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
        finally { acesso.remover(temp); }
        acesso.sincronizar();
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    }
    return acesso.comArquivo('hitl-local-signing.key', fs.constants.O_RDONLY, (arquivo) => {
      const st = arquivo.estatuto;
      if (!st.isFile() || st.nlink !== 1 || st.uid !== uid() || (st.mode & 0o777) !== 0o600)
        throw new Error('hitl.local.chave-invalida');
      const raw = arquivo.lerArquivo().toString('utf8');
      if (!/^[a-f0-9]{64}\n$/.test(raw)) throw new Error('hitl.local.chave-invalida');
      return Buffer.from(raw.trim(), 'hex');
    });
  });
}

const assinatura = (chave: Buffer, dados: DadosReciboLocal | DadosReciboLocalSessao | DadosReciboLocalNota | DadosIngressoLocalSessao): string =>
  createHmac('sha256', chave).update(JSON.stringify(dados)).digest('hex');

function referencia(thread: string, nome: string): string {
  return `.orkastery/threads/${thread}/hitl-ingress-local/${nome}`;
}

function lerRecibo<D>(raiz: string, thread: string, nome: string): { bytes: Buffer; dados: D; assinatura: string } {
  const pasta = path.join(dirThread(raiz, thread), 'hitl-ingress-local');
  validarDiretorio(pasta, 0o700);
  return comDiretorioValidado(pasta, (acesso) =>
    acesso.comArquivo(nome, fs.constants.O_RDONLY, (arquivo) => {
      const st = arquivo.estatuto;
      if (!st.isFile() || st.nlink !== 1 || st.uid !== uid() || (st.mode & 0o777) !== 0o600)
        throw new Error('hitl.local.evidencia-invalida');
      const bytes = arquivo.lerArquivo();
      const recibo = JSON.parse(bytes.toString('utf8')) as { dados?: D; assinatura?: string };
      if (!recibo.dados || !/^[a-f0-9]{64}$/.test(recibo.assinatura ?? '') ||
          Object.keys(recibo).sort().join(',') !== 'assinatura,dados') throw new Error('hitl.local.evidencia-invalida');
      return { bytes, dados: recibo.dados, assinatura: recibo.assinatura! };
    }));
}

/** O nome do recibo e determinado pela conexao e pela solicitacao, nunca pelo conteudo. */
const nomeDoRecibo = (a: AtestacaoLocal): string =>
  sha(JSON.stringify([a.connectionId, a.requestId])) + '.json';

/**
 * Escrita atomica e conferida do recibo assinado. Extraida porque gate e sessao gravam a
 * mesma coisa em lugares diferentes do contrato: duplicar aqui seria duplicar o cofre.
 */
function gravarRecibo<D extends DadosReciboLocal | DadosReciboLocalSessao | DadosReciboLocalNota | DadosIngressoLocalSessao>(
  raiz: string, thread: string, nome: string, dados: D
): { arquivo: string; sha256: string; recibo: string } {
  const chave = chaveLocal(raiz, true);
  const pasta = path.join(dirThread(raiz, thread), 'hitl-ingress-local');
  diretorioPrivado(pasta);
  const sig = assinatura(chave, dados), bytes = Buffer.from(JSON.stringify({ dados, assinatura: sig }) + '\n');
  comDiretorioValidado(pasta, (acesso) => {
    const temp = `.${randomUUID()}.tmp`;
    try {
      acesso.criarArquivoExclusivo(temp, 0o600, (arquivo) => {
        arquivo.escreverArquivo(bytes);
        arquivo.sincronizar();
      });
      try { acesso.ligar(temp, nome); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      finally { acesso.remover(temp); }
      acesso.sincronizar();
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  });
  const lido = lerRecibo<D>(raiz, thread, nome);
  if (!lido.bytes.equals(bytes)) throw new Error('hitl.local.evidencia-invalida');
  return { arquivo: referencia(thread, nome), sha256: sha(bytes), recibo: sha(sig) };
}

/** Persiste a decisão normalizada que já entra no ledger; nunca o texto bruto respondido. */
export function gravarEvidenciaLocal(atestado: AtestacaoLocal, veredito: VereditoGate): { arquivo: string; sha256: string; recibo: string } {
  const dados: DadosReciboLocal = { contrato: 'ork.hitl-local-ingress/v1', thread: atestado.thread,
    pedidoId: atestado.pedidoId, contexto: atestado.contexto, pedidoSha256: atestado.pedidoSha256,
    host: atestado.host, connectionId: atestado.connectionId, requestId: atestado.requestId,
    recebidoEm: atestado.recebidoEm, ...veredito };
  return gravarRecibo(atestado.raiz, atestado.thread, nomeDoRecibo(atestado), dados);
}

/** RM-059 (T8.1): grava o recibo assinado da nota; o nome sai da conexao e da solicitacao, como no gate. */
export function gravarEvidenciaLocalNota(raiz: string, dados: Omit<DadosReciboLocalNota, 'contrato'>): { arquivo: string; sha256: string; recibo: string } {
  const completos: DadosReciboLocalNota = { contrato: CONTRATO_RECIBO_DA_NOTA, ...dados };
  return gravarRecibo(raiz, dados.thread, sha(JSON.stringify([dados.connectionId, dados.requestId])) + '.json', completos);
}

/**
 * RM-059 (T8.1, D12): confere o recibo da nota contra a prova do `preflightMaster` (escrita: sem ele a identidade da
 * nota nativa nao se grava) ou contra um `master_done` ja gravado (auditoria: a prova do caminho, que nao decide se a
 * nota vale). Recibo ausente, adulterado, de outra thread, de outra conexao, de outro host ou com outra nota nao confere.
 */
export function conferirReciboLocalNota(raiz: string, thread: string, campos: Record<string, unknown>): boolean {
  try {
    if (campos.por !== IDENTIDADE_DA_NOTA_NATIVA || campos.origem !== 'mcp-local' ||
        (campos.canal !== 'claude-code' && campos.canal !== 'codex' && campos.canal !== 'orkview')) return false;
    const host = campos.canal;
    const pedidoId = (campos.notaPedida as { pedidoId?: unknown } | undefined)?.pedidoId;
    if (campos.contratoResposta !== CONTRATO_RECIBO_DA_NOTA || typeof pedidoId !== 'string' ||
        typeof campos.conexao !== 'string' || typeof campos.solicitacao !== 'string' || typeof campos.recebidoEm !== 'string' ||
        !Number.isInteger(campos.score) || typeof campos.justificativa !== 'string' || typeof campos.evidencia !== 'string' ||
        !/^[a-f0-9]{64}$/.test(String(campos.evidenciaSha256 ?? '')) || !/^[a-f0-9]{64}$/.test(String(campos.recibo ?? ''))) return false;
    const nome = sha(JSON.stringify([campos.conexao, campos.solicitacao])) + '.json';
    if (campos.evidencia !== referencia(thread, nome)) return false;
    const lido = lerRecibo<DadosReciboLocalNota>(raiz, thread, nome);
    const esperado: DadosReciboLocalNota = { contrato: CONTRATO_RECIBO_DA_NOTA, thread, pedidoId, host,
      connectionId: campos.conexao, requestId: campos.solicitacao, recebidoEm: campos.recebidoEm,
      score: campos.score as number, justificativaSha256: sha(campos.justificativa) };
    const sig = assinatura(chaveLocal(raiz, false), esperado);
    return JSON.stringify(lido.dados) === JSON.stringify(esperado) &&
      timingSafeEqual(Buffer.from(lido.assinatura, 'hex'), Buffer.from(sig, 'hex')) &&
      campos.evidenciaSha256 === sha(lido.bytes) && campos.recibo === sha(lido.assinatura);
  } catch { return false; }
}

/** D12: resposta de SESSAO pelo canal MCP local. Guarda o hash da resposta, nunca o texto. */
export interface EntregaLocalDeSessao {
  fase: string; sessionId: string; runtime: string; instancia: string; bloqueio: string; envioId: string;
}

export interface IngressoLocalDeSessao {
  arquivo: string; sha256: string; recibo: string; respostaSha256: string; observadoEm: string;
}

/** O que o processo receptor pode aprender do ingresso assinado, sem receber o texto. */
export interface IngressoLocalConfirmado {
  host: 'claude-code'|'codex'|'orkview'; connectionId: string; requestId: string;
  recebidoEm: string; pedidoSha256: string; respostaSha256: string; reciboEntrega: string;
}

const nomeDoIngressoLocal = (a: Pick<AtestacaoLocal, 'connectionId'|'requestId'>): string =>
  sha(JSON.stringify([a.connectionId, a.requestId])) + '-ingress.json';

/** Reserva a autoria humana antes de qualquer tentativa de entrega. O texto fica só em memória. */
export function reservarIngressoLocalSessao(atestado: AtestacaoLocal): IngressoLocalDeSessao {
  const respostaSha256 = sha(atestado.opcao), observadoEm = new Date().toISOString();
  const dados: DadosIngressoLocalSessao = { contrato: 'ork.hitl-ingress/v1', thread: atestado.thread,
    pedidoId: atestado.pedidoId, pedidoSha256: atestado.pedidoSha256,
    por: `mcp-local:${atestado.host}`, mensagem: `${atestado.connectionId}:${atestado.requestId}`,
    recebidoEm: atestado.recebidoEm, recibo: reciboDoAtestado(atestado), respostaSha256,
    canal: atestado.host, observadoEm };
  return { ...gravarRecibo(atestado.raiz, atestado.thread, nomeDoIngressoLocal(atestado), dados),
    respostaSha256, observadoEm };
}

export function confirmarIngressoLocalSessao(raiz: string, thread: string,
  evento: EventoLedger): IngressoLocalConfirmado | null {
  try {
    if (typeof evento.ingresso !== 'string' || typeof evento.ingressoSha256 !== 'string' ||
        typeof evento.reciboIngresso !== 'string' || typeof evento.conexao !== 'string' ||
        typeof evento.solicitacao !== 'string' || typeof evento.recebidoEm !== 'string' ||
        typeof evento.pedidoSha256 !== 'string' || typeof evento.reciboEntrega !== 'string' ||
        !['codex','claude-code','orkview'].includes(String(evento.canal))) return null;
    const host = String(evento.canal) as 'codex'|'claude-code'|'orkview';
    const nome = sha(JSON.stringify([evento.conexao, evento.solicitacao])) + '-ingress.json';
    if (evento.ingresso !== referencia(thread, nome)) return null;
    const lido = lerRecibo<DadosIngressoLocalSessao>(raiz, thread, nome);
    const esperado: DadosIngressoLocalSessao = { contrato:'ork.hitl-ingress/v1', thread,
      pedidoId:String(evento.pedidoId), pedidoSha256:evento.pedidoSha256,
      por:`mcp-local:${host}`, mensagem:`${evento.conexao}:${evento.solicitacao}`,
      recebidoEm:evento.recebidoEm, recibo:evento.reciboEntrega,
      respostaSha256:String(lido.dados.respostaSha256), canal:host,
      observadoEm:String(lido.dados.observadoEm) };
    const idade=Date.parse(esperado.observadoEm)-Date.parse(esperado.recebidoEm);
    const sig=assinatura(chaveLocal(raiz,false),esperado);
    const valida = Number.isFinite(idade) && idade>=0 && idade<=60000 &&
      JSON.stringify(lido.dados)===JSON.stringify(esperado) &&
      timingSafeEqual(Buffer.from(lido.assinatura,'hex'),Buffer.from(sig,'hex')) &&
      evento.ingressoSha256===sha(lido.bytes) && evento.reciboIngresso===sha(lido.assinatura);
    return valida ? { host, connectionId:String(evento.conexao), requestId:String(evento.solicitacao),
      recebidoEm:String(evento.recebidoEm), pedidoSha256:String(evento.pedidoSha256),
      respostaSha256:esperado.respostaSha256, reciboEntrega:String(evento.reciboEntrega) } : null;
  } catch { return null; }
}

/** A confirmação pertence ao processo receptor e só nasce depois de ele validar o ingresso. */
export function gravarConfirmacaoLocalSessao(raiz: string, thread: string, pedidoId: string,
  contexto: string, ingresso: IngressoLocalConfirmado, entrega: EntregaLocalDeSessao
): { arquivo: string; sha256: string; recibo: string } {
  const dados: DadosReciboLocalSessao = { contrato:'ork.hitl-local-session/v1', thread, pedidoId,
    contexto, pedidoSha256:ingresso.pedidoSha256, host:ingresso.host,
    connectionId:ingresso.connectionId, requestId:ingresso.requestId, recebidoEm:ingresso.recebidoEm,
    ...entrega, estado:'entregue', respostaSha256:ingresso.respostaSha256,
    reciboEntrega:ingresso.reciboEntrega };
  return gravarRecibo(raiz,thread,sha(JSON.stringify([ingresso.connectionId,ingresso.requestId]))+'.json',dados);
}

export function gravarEvidenciaLocalSessao(atestado: AtestacaoLocal, entrega: EntregaLocalDeSessao): { arquivo: string; sha256: string; recibo: string } {
  const dados: DadosReciboLocalSessao = { contrato: 'ork.hitl-local-session/v1', thread: atestado.thread,
    pedidoId: atestado.pedidoId, contexto: atestado.contexto, pedidoSha256: atestado.pedidoSha256,
    host: atestado.host, connectionId: atestado.connectionId, requestId: atestado.requestId,
    recebidoEm: atestado.recebidoEm, ...entrega, estado: 'entregue', respostaSha256: sha(atestado.opcao),
    reciboEntrega: reciboDoMaterial(atestado.connectionId, atestado.requestId, atestado.pedidoSha256, sha(atestado.opcao)) };
  return gravarRecibo(atestado.raiz, atestado.thread, nomeDoRecibo(atestado), dados);
}

/** Revalida no sync o recibo de uma resposta de sessao entregue pelo canal MCP local. */
export function validarEvidenciaLocalSessao(raiz: string, thread: string, evento: EventoLedger): boolean {
  try {
    if (evento.tipo !== 'session_answered' || evento.origem !== 'mcp-local' ||
        !['mcp-local:codex', 'mcp-local:claude-code', 'mcp-local:orkview'].includes(String(evento.autorizadoPor)) ||
        typeof evento.pedidoId !== 'string' || typeof evento.contexto !== 'string' ||
        typeof evento.pedidoSha256 !== 'string' || typeof evento.conexao !== 'string' ||
        typeof evento.solicitacao !== 'string' || typeof evento.recebidoEm !== 'string' ||
        typeof evento.envioId !== 'string' || typeof evento.evidencia !== 'string' ||
        !/^[a-f0-9]{64}$/.test(String(evento.evidenciaSha256 ?? ''))) return false;
    const host = String(evento.autorizadoPor).slice('mcp-local:'.length) as 'claude-code' | 'codex' | 'orkview';
    // `canal` e `contratoResposta` sao campos publicos do evento: se nao forem conferidos
    // contra o host que assinou, da para adulterar o canal do recibo sem reprovar nada.
    if (evento.canal !== host || evento.contratoResposta !== 'ork.hitl-local-session/v1') return false;
    const nome = sha(JSON.stringify([evento.conexao, evento.solicitacao])) + '.json';
    if (evento.evidencia !== referencia(thread, nome)) return false;
    const lido = lerRecibo<DadosReciboLocalSessao>(raiz, thread, nome);
    const eventos = lerLedger(dirThread(raiz, thread));
    const solicitados = eventos.filter(e => e.tipo === 'hitl_requested' && (e.pedido as PedidoHitl | undefined)?.id === evento.pedidoId);
    const respostas = eventos.filter(e => e.tipo === 'session_answered' && e.pedidoId === evento.pedidoId);
    if (solicitados.length !== 1 || respostas.length !== 1 || JSON.stringify(respostas[0]) !== JSON.stringify(evento)) return false;
    const pedido = solicitados[0].pedido as PedidoHitl;
    validarPedidoHitl(pedido);
    if (pedido.thread !== thread || pedido.alvo.tipo !== 'session' ||
        sha(JSON.stringify(pedido)) !== evento.pedidoSha256 ||
        pedido.alvo.sessionId !== evento.sessionId || pedido.alvo.runtime !== evento.runtime) return false;
    const esperado: DadosReciboLocalSessao = { contrato: 'ork.hitl-local-session/v1', thread,
      pedidoId: evento.pedidoId, contexto: evento.contexto, pedidoSha256: evento.pedidoSha256,
      host, connectionId: evento.conexao, requestId: evento.solicitacao, recebidoEm: evento.recebidoEm,
      fase: String(evento.fase), sessionId: String(evento.sessionId), runtime: String(evento.runtime),
      instancia: String(evento.instancia), bloqueio: String(evento.bloqueio), envioId: evento.envioId,
      estado: 'entregue', respostaSha256: String(lido.dados.respostaSha256),
      reciboEntrega: reciboDoMaterial(String(evento.conexao), String(evento.solicitacao),
        String(evento.pedidoSha256), String(lido.dados.respostaSha256)) };
    // O recibo confirmado pelo receptor tem de derivar do MESMO hash de resposta: sem isso
    // o recibo provaria so que alguem respondeu daquela conexao, nunca o que ele recebeu.
    const ingresso=confirmarIngressoLocalSessao(raiz,thread,evento);
    if (evento.reciboEntrega !== esperado.reciboEntrega ||
        !ingresso || ingresso.respostaSha256!==esperado.respostaSha256) return false;
    const sig = assinatura(chaveLocal(raiz, false), esperado);
    return JSON.stringify(lido.dados) === JSON.stringify(esperado) &&
      timingSafeEqual(Buffer.from(lido.assinatura, 'hex'), Buffer.from(sig, 'hex')) &&
      evento.evidenciaSha256 === sha(lido.bytes) && evento.recibo === sha(lido.assinatura);
  } catch { return false; }
}

/** Revalida no sync a prova criptográfica e o vínculo exato entre recibo e ledger. */
export function validarEvidenciaLocal(raiz: string, thread: string, evento: EventoLedger): boolean {
  try {
    if (evento.origem !== 'mcp-local' || evento.proveniencia !== 'ork.mcp-elicitation/v1' ||
        !['mcp-local:codex', 'mcp-local:claude-code', 'mcp-local:orkview'].includes(String(evento.autorizadoPor)) ||
        typeof evento.pedidoId !== 'string' || typeof evento.contexto !== 'string' ||
        typeof evento.pedidoSha256 !== 'string' || typeof evento.conexao !== 'string' ||
        typeof evento.solicitacao !== 'string' || typeof evento.recebidoEm !== 'string' ||
        !Number.isInteger(evento.opcao) || typeof evento.evidencia !== 'string' ||
        !/^[a-f0-9]{64}$/.test(String(evento.evidenciaSha256 ?? '')) ||
        !/^[a-f0-9]{64}$/.test(String(evento.recibo ?? ''))) return false;
    const host = String(evento.autorizadoPor).slice('mcp-local:'.length) as 'claude-code' | 'codex' | 'orkview';
    if (evento.canal !== host || evento.contratoResposta !== 'ork.mcp-elicitation/v1') return false;
    const nome = sha(JSON.stringify([evento.conexao, evento.solicitacao])) + '.json';
    if (evento.evidencia !== referencia(thread, nome)) return false;
    const lido = lerRecibo<DadosReciboLocal>(raiz, thread, nome);
    const eventos = lerLedger(dirThread(raiz, thread));
    const solicitados = eventos.filter(e => e.tipo === 'hitl_requested' && (e.pedido as PedidoHitl | undefined)?.id === evento.pedidoId);
    const gates = eventos.filter(e => e.tipo === 'human_gate' && e.pedidoId === evento.pedidoId);
    if (solicitados.length !== 1 || gates.length !== 1 || JSON.stringify(gates[0]) !== JSON.stringify(evento) || Object.hasOwn(evento, 'observacao')) return false;
    const pedido = solicitados[0].pedido as PedidoHitlQualquer;
    validarPedidoHitl(pedido);
    const escolhas = escolhasDoPedido(pedido);
    if (pedido.thread !== thread || alvoDoPedido(pedido)?.tipo !== 'gate' || sha(JSON.stringify(pedido)) !== evento.pedidoSha256 ||
        escolhas.every(o => o.numero !== evento.opcao)) return false;
    const opcao = escolhas.find(o => o.numero === evento.opcao)!;
    const veredito = vereditoDoGate(pedido, opcao);
    if (evento.fase !== veredito.fase || evento.sobre !== veredito.sobre || evento.estado !== veredito.estado) return false;
    const esperado: DadosReciboLocal = { contrato: 'ork.hitl-local-ingress/v1', thread,
      pedidoId: evento.pedidoId, contexto: evento.contexto, pedidoSha256: evento.pedidoSha256,
      host, connectionId: evento.conexao, requestId: evento.solicitacao,
      recebidoEm: evento.recebidoEm, ...veredito };
    const sig = assinatura(chaveLocal(raiz, false), esperado);
    return JSON.stringify(lido.dados) === JSON.stringify(esperado) &&
      timingSafeEqual(Buffer.from(lido.assinatura, 'hex'), Buffer.from(sig, 'hex')) &&
      evento.evidenciaSha256 === sha(lido.bytes) && evento.recibo === sha(lido.assinatura);
  } catch { return false; }
}
