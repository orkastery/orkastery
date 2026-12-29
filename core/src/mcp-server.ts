/** Transporte MCP de projeto. O cliente nativo e a configuracao de startup sao confiaveis;
 * argumentos de ferramentas nunca escolhem raiz, shell ou resposta humana. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema, Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { exec } from './util';
import { ambienteDeAssinatura } from './runtime-ambiente';
import { carregarManifesto, exigirManifesto } from './manifest';
import { fusoDoManifesto, registrarFonteDoFuso } from './horario';
import { dirThread, lerThread, novaThread, resumoDaThread, exigirFase, pausaNaThread } from './thread';
import { lerLedger } from './ledger';
import { avisosDeArtefatoRegistrados } from './phase-artifact-warning';
import { rodarFase } from './phase';
import { leasesColidentes, podarRegioesDeThreadsFechadas } from './leases';
import { contextoHitl, abrirPedidoGate } from './hitl-gates';
import { CAMPOS_DA_DECISAO_NO_MCP, estadoDoPedido, recusaNaSuperficie, respostaAceitaDoPedido } from './hitl-contract';
import { apresentarDecisao, ofertaDoPedido, pedidoHitlAberto, prazoLocalDoPedido } from './hitl-presentation';
import { montarStatusDoRoadmap, textoDoStatusDoRoadmap } from './roadmap-status';
import { filaDoDono } from './pulse';
import { montarPanoramaDaRede, redeDoProjetoFixado, textoDoPanoramaDaRede } from './network-roadmap';
import { jsonDaRede, textoDaRede } from './rede-status';
import { controleNativo } from './hitl-sessions';
import { criarIngressoLocal } from './hitl-local';
import { provarAcessoLocal } from './hitl-local-receipt';
import { criarIngressoDaNota } from './master-nota-local';
import { CONTRATO_DA_ENTREGA, confirmarNoReceptor, conferirNoReceptor, LIMITE_DA_MENSAGEM, novaCaixaDeSaida } from './entrega-por-mod';
import {lerArtefatoMcp,escreverArtefatoMcp,listarClaimsMcp,adicionarClaimMcp,retirarClaimMcp,validarArquivosEstadoMcp} from './mcp-artifacts';
import {commitMcp,estadoGitMcp} from './mcp-git';
import {preflight} from './preflight';
import {exigirModoVivo,ORDEM_DOS_MODOS} from './modos';
import { registrarFerramentasDoNoctum } from './mcp-noctum';
import {VERSAO_DO_ORK} from './versao';
import { conducaoDaThread } from './conducao';
import { registrarDecisao } from './decisao-autonoma';
import { linhaDeConducao } from './conducao-texto';
import {criarPerfilShipMcp,PerfilShipMcp,shipMcp} from './mcp-ship';
import {preflightDoProjeto,type ResultadoPreflightEmpresa} from './rede-empresa-preflight';
import {textoDoPreflightEmpresa} from './rede-empresa-status';
import type { TransporteShipMcp } from './mcp-transportes';
import type { HostMcp } from './mcp-install';
import { ferramentasServidasAoGrok } from './adapters/grok';
import { registerBrainTools } from './company-brain-mcp';
import { ambienteDoPerfil, RegistroAgenteClaude } from './adapters/claude-bg';
import { turnoDaTranscricao } from './fim-de-turno-claude';
import { arquivoDaTranscricao, classificarSessaoClaude, comFalhaDeConta, falhaDeContaDaTranscricao, fonteRegistrada, processoNativo, provaDoOrk,
  stopCorrelacionado } from './session-watcher-claude';
import { PerfilDeDespacho, perfilDoRegistro } from './runtime-profiles';
import { registerMaestro } from './mcp-maestro';
import { consultaDoProjeto, ErroDeProjeto, FORA_DA_CONSULTA, PADRAO_DO_NOME_DE_PROJETO, raizParaExibir, registrarProjetoEmSilencio,
  remotoDoProjeto } from './projeto-alvo';
import { registrarConsultasExperiencia } from './mcp-experiencia';
import { grafoLigado, registrarConsultasDoGrafo } from './mcp-grafo';
import { registrarConsultasDoConhecimento } from './mcp-conhecimento';
import { registrarFerramentasDaMemoriaDoTime } from './mcp-team-memory';
import { avisoDeCandidatas } from './team-candidates';
import { PRAZO_DO_DIALOGO_MS } from './team-confirmation';
import { comLocale, ErroDoCatalogo, resolverLocale } from './locale';
import { MOTIVOS_DE_PEDIDO_A_CONDUCAO, registrarPedidoAConducao } from './pedido-conducao';
import { executarSagaDaThread, portaColetivaDoProjeto, portaLocalDoRoadmap, portaThreadOrfa } from './rede-empresa-operacao';

const identidade = z.string().min(1).max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const daThread = z.object({ threadId: identidade }).strict();
const daDecisao = daThread.extend({ pedidoId: identidade }).strict();
/**
 * O modo de conducao no canal MCP: quem decide e o NUCLEO, o host so transporta.
 *
 * Com `z.enum(ORDEM_DOS_MODOS)` o canal devolvia a MESMA frase para um modo aposentado e
 * para um typo ("Invalid enum value. Expected 'classic' | ... received 'look'"): em
 * ingles, sem motivo tipado e sem dizer por qual modo trocar. O GOAL da I-43 pediu
 * recusa tipada em QUALQUER canal, e quem sabe separar `modo.aposentado` de
 * `modo.desconhecido` e `exigirModoVivo`, no nucleo. O `describe` mantem os modos vivos
 * visiveis na descoberta da ferramenta, derivados da mesma lista.
 */
const modoDeConducao = z.string().trim().min(1).max(40)
  .describe(`modo de conducao vivo: ${ORDEM_DOS_MODOS.join(', ')}`)
  .superRefine((bruto, ctx) => {
    try { exigirModoVivo(bruto); }
    catch (e) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: (e as Error).message }); }
  })
  .transform((bruto) => exigirModoVivo(bruto));

const referenciaColetiva = z.object({ forja: z.enum(['github', 'gitlab']), id: z.number().int().positive(),
  endpoint: z.string().min(1).max(500), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const coordenacaoColetiva = z.object({ acao: z.enum(['reserva', 'colaborador', 'acordo']).optional(),
  atestacao: referenciaColetiva.optional(), excecao: z.object({ responsavelAccountId: z.number().int().positive(),
    justificativaId: identidade, expiraEm: z.string().datetime(), referencia: referenciaColetiva }).strict().optional() })
  .strict().superRefine((v, ctx) => {
    if (v.acao === 'acordo' && !v.atestacao) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'rede-empresa.acordo-ausente' });
  });
const nova = z.object({ nome: z.string().trim().min(1).max(200),
  modo: modoDeConducao.optional(), roadmap: z.string().regex(/^RM-[0-9]{3}$/).optional(),
  coordenacao: coordenacaoColetiva.optional() }).strict();
const fase = daThread.extend({ fase: z.enum(['GOAL','PLAN','GO','CHECK','SHIP','MASTER']),
  // RM-067 (F4b): o grok tambem, como o --runtime do CLI, sempre com o model dele.
  prompt: z.string().min(1).max(65536), runtime: z.enum(['claude-bg','codex','grok']).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.enum(['low','medium','high','xhigh','max']).optional(),
  // RM-056 (D1): o perfil pedido, validado contra o store pelo mesmo caminho do CLI.
  perfil: z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/i).optional(), dryRun: z.boolean().optional() }).strict();
// Limite de tipos do conversor externo: validacao continua no schema Zod strict.
const converterSchema=zodToJsonSchema as unknown as (schema:z.ZodTypeAny, opcoes:{$refStrategy:'none'})=>Record<string,unknown>;
const resposta = (valor: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(valor) }] });

export interface OpcoesServidorMcp { projeto: string; host: HostMcp;threadId?:string;
  /** I-36 (D4): identidade do despacho da sessao filha; so com `threadId`. */
  dispatchId?:string;
  /** Exact trusted startup grants; not inferred from worktree/interactive. */
  brainWrites?: readonly string[];
  /** Opção de instalação confiável para bare físico; nunca argumento de ferramenta. */
  transporteShip?:TransporteShipMcp;permissoesFilho?:'interactive'|'worktree';nomesProviderHerdados?:string[];
  /** RM-067 (F4c, D4): o servidor externo do grok lista so as ferramentas do --allow do despacho, nunca a uniao do perfil. */
  ferramentas?: readonly string[];
  /** RM-067 (F4c, D5): avisa o inicio (+1) e o fim (-1) de cada ferramenta, para o servidor externo do grok nao cortar uma no fecho. */
  emCurso?: (delta: 1 | -1) => void;
  /** RM-106 (D20, A46): retrato injetado pela entrada real do servidor. A factory não lê
   * `process.env`, para testes e composições não herdarem a identidade da sessão chamadora. */
  marcasDespacho?: Readonly<{ dispatchId?: string; dispatchThread?: string }> }

export function respostaDoStatusMcp(t:ReturnType<typeof lerThread>,c:ReturnType<typeof conducaoDaThread>,
  avisos:ReturnType<typeof avisosDeArtefatoRegistrados>,preflightEmpresa:ResultadoPreflightEmpresa|null){
  return {thread:t,conducao:c,avisos,linhaDeConducao:c?linhaDeConducao(c):null,
    ...(preflightEmpresa?{preflightEmpresa}:{}),
    resumo:resumoDaThread(t,c,avisos,preflightEmpresa?textoDoPreflightEmpresa(preflightEmpresa,'pt-BR'):undefined)};
}

/** Factory publica para compor transporte nativo ou testes; nao executa ferramentas no startup. */
export function criarServidorMcp(opcoes: OpcoesServidorMcp): Server {
  if (!path.isAbsolute(opcoes.projeto)) throw Error('mcp.project.invalid: raiz absoluta obrigatoria');
  if (!['claude-code','codex','grok'].includes(opcoes.host)) throw Error('mcp.host.invalid');
  // RM-067 (F4b, G1): o servidor do grok so serve a sessao filha; o despacho grava --thread na config da worktree.
  if (opcoes.host==='grok' && opcoes.threadId===undefined)
    throw Error('mcp.host.child-only: --host grok serve so a sessao filha vinculada a uma thread (--thread), que o despacho do ork grava na config da worktree');
  if(opcoes.permissoesFilho!==undefined && !['interactive','worktree'].includes(opcoes.permissoesFilho))throw Error('mcp.child-permissions.invalid');
  if(opcoes.threadId!==undefined) identidade.parse(opcoes.threadId);
  if(opcoes.dispatchId!==undefined && (opcoes.threadId===undefined || !/^[a-f0-9-]{36}$/.test(opcoes.dispatchId)))
    throw Error('mcp.dispatch.invalid: identidade de despacho exige thread vinculada');
  const servidorDespachado = opcoes.marcasDespacho?.dispatchId !== undefined ||
    opcoes.marcasDespacho?.dispatchThread !== undefined;
  // I-36 (D6): o canal do MCP e o host ja validado da conexao; a identidade so reentra (D4).
  const conducao={canal:opcoes.host,identidade:opcoes.dispatchId??null};
  const raiz = fs.realpathSync(opcoes.projeto);
  if (fs.realpathSync(exigirManifesto(raiz).raiz) !== raiz) throw Error('mcp.project.invalid: informe a raiz do manifesto');
  // I-35: o dono é o do projeto servido, não o do cwd de quem iniciou o servidor.
  registrarFonteDoFuso(() => fusoDoManifesto(carregarManifesto(raiz)));
  const fixacao = fs.statSync(raiz);
  let perfilShip:PerfilShipMcp|undefined,erroShip='mcp.ship.unavailable: perfil de transporte indisponivel';
  try {perfilShip=criarPerfilShipMcp(raiz,opcoes.transporteShip??'github-ssh');}
  catch(e) {const m=(e as Error).message;if(m.startsWith('mcp.'))erroShip=m;}

  const carregar = () => {
    const atual = fs.statSync(raiz);
    if (atual.dev !== fixacao.dev || atual.ino !== fixacao.ino || fs.realpathSync(raiz) !== raiz)
      throw Error('mcp.project.changed');
    const estado=path.join(raiz,'.orkastery');
    if(fs.existsSync(estado)) {
      const real=fs.realpathSync(estado);
      if(!real.startsWith(raiz+path.sep)) throw Error('mcp.scope.violation: estado fora do projeto');
    }
    const c = exigirManifesto(raiz);
    if (fs.realpathSync(c.raiz) !== raiz) throw Error('mcp.project.changed');
    return c;
  };
  const confinado = (file: string) => {
    const real = fs.realpathSync(file);
    if (real !== raiz && !real.startsWith(raiz + path.sep)) throw Error('mcp.scope.violation');
    return real;
  };
  const thread = (id: string) => {
    if(opcoes.threadId!==undefined && id!==opcoes.threadId) throw Error('mcp.thread.scope: sessao vinculada a outra thread');
    identidade.parse(id); carregar();
    confinado(dirThread(raiz,id));
    validarArquivosEstadoMcp(raiz,id);
    const t = lerThread(raiz,id);
    if (t.id !== id) throw Error('mcp.thread.identity');
    if (t.worktree) confinado(t.worktree);
    return t;
  };
  if(opcoes.threadId) thread(opcoes.threadId);
  // RM-067 (F4b, G1): o servidor do grok lista so as ferramentas do perfil filho; o headless nao aprova outra em dialogo.
  const doGrok=opcoes.host==='grok'
    ? new Set(ferramentasServidasAoGrok(opcoes.permissoesFilho??'interactive',grafoLigado(exigirManifesto(raiz).manifesto))) : null;
  // RM-067 (F4c, D4): a lista do despacho e um subconjunto da uniao do perfil filho; fora dela, ou sem o host grok, recusa.
  if(opcoes.ferramentas!==undefined) {
    const pedidas=opcoes.ferramentas;
    if(!doGrok || pedidas.some(n=>!doGrok.has(n)) || new Set(pedidas).size!==pedidas.length)
      throw Error('mcp.tools.invalid: a lista do despacho sai do perfil filho do grok');
    for(const nome of [...doGrok]) if(!pedidas.includes(nome)) doGrok.delete(nome);
  }
  const pendencias = (id: string) => {
    const t=thread(id), eventos=lerLedger(dirThread(raiz,id)), contexto=contextoHitl(raiz,id);
    const pedidos=[pedidoHitlAberto(raiz,id,t.faseAtual,null),
      ...t.sessoes.filter(s=>s.fase===t.faseAtual).map(s=>pedidoHitlAberto(raiz,id,t.faseAtual,s.sessionId))];
    // FX6: a oferta acompanha o pedido REAL. A conexao viva e ESTA: o host desta sessao MCP,
    // e so ele. Nenhum outro canal mcp-local sai `disponivel` daqui por suposicao.
    const atuais=pedidos.filter(p=>p && eventos.some(e=>e.tipo==='hitl_requested' && e.contexto===contexto &&
      (e.pedido as {id?:string})?.id===p.id));
    const provaLocal=opcoes.host==='claude-code' && atuais.length>0 ? provarAcessoLocal(raiz).ok : undefined;
    return atuais.map(p=>({pedido:p!,estado:estadoDoPedido(p!),
      canais:ofertaDoPedido(p!,opcoes.host==='grok'?[]:[opcoes.host],undefined,
        provaLocal===undefined?undefined:{'claude-code':provaLocal}),prazoLocal:prazoLocalDoPedido(p!)}));
  };
  const fases = (id:string) => {
    thread(id);
    const eventos=lerLedger(dirThread(raiz,id)).filter(e=>['phase_dispatch','phase_dispatch_verified','phase_result',
      'phase_dispatch_failed','session_watcher_started','gate_blocked'].includes(e.tipo));
    return {limite:20,omitidos:Math.max(0,eventos.length-20),eventos:eventos.slice(-20).map(e=>({
      tipo:e.tipo,ts:e.ts,fase:e.fase,sessionId:e.sessionId,runtime:e.runtime,model:e.model,effort:e.effort,
      classificacao:e.classificacao,motivo:e.motivo,encontrada:e.encontrada,controlador:e.controlador}))};
  };
  const observar = (id: string) => {
    const t=thread(id),eventos=lerLedger(dirThread(raiz,id));
    // I-34 (D8): a conclusão vem do phase_result do watcher ou, sem ele, da mesma tabela D2
    // aplicada a esta leitura única (sem cursor, só classificações imediatas). Nada é gravado.
    const turnoClaude=(s:typeof t.sessoes[number],nativo:RegistroAgenteClaude|null,perfil:PerfilDeDespacho|null,erroClaude:string)=>{
      const despachoEm=s.despachadaEm;
      if(typeof despachoEm!=='string' || !Number.isFinite(Date.parse(despachoEm)))
        return {estado:'nao-confirmado',conclusaoDeFase:'nao-inferida'};
      const sessao={sessionId:s.sessionId,fase:s.fase,despachadaEm:despachoEm};
      const stop=stopCorrelacionado(eventos.filter(e=>e.thread===id),sessao);
      const turno={estado:stop?'encerrado':'nao-confirmado',
        ...(stop?{evidencia:{tipo:stop.tipo,ts:stop.ts,sessionId:stop.sessionId,fase:stop.fase,
          runtime:stop.runtime,despachoEm:stop.despachoEm,sensorEventId:stop.sensorEventId}}:{})};
      const nome=(c:unknown,m:unknown)=>c==='fase_concluida'?'fase_concluida':`gate_blocked:${String(m)}`;
      const registrada=eventos.filter(e=>e.tipo==='phase_result' && e.runtime==='claude-bg' && e.sessionId===s.sessionId &&
        e.despachoEm===despachoEm && e.origem==='sessions.watch').at(-1);
      if(registrada) return {...turno,conclusaoDeFase:nome(registrada.classificacao,registrada.motivo),registrada:true,
        conclusao:{sensorResultId:registrada.sensorResultId,ts:registrada.ts,estadoNativo:registrada.estadoNativo,fonte:registrada.fonte}};
      const cursor={schema:'ork.session-cursor-claude/v1' as const,sessionId:s.sessionId,despachoEm};
      // D12: mesma prova do lado do `ork` que o watcher exige, só lida quando o turno terminou.
      const fonte=fonteRegistrada(eventos,sessao);
      const prova=()=>provaDoOrk(raiz,id,sessao,eventos,{artefato:fonte?.artefato,cwd:fonte?.cwd??path.resolve(t.worktree??raiz),head:fonte?.head});
      const cwdDaSessao=fonte?.cwd??path.resolve(t.worktree??raiz);
      // RM-131 (R14): a mesma leitura da transcrição que o observador faz.
      const turnoLido=()=>turnoDaTranscricao(arquivoDaTranscricao(perfil,cwdDaSessao,s.sessionId),despachoEm);
      // I-33 (D11b): a leitura declara o mesmo motivo mais especifico que o watcher gravaria.
      const {c}=comFalhaDeConta(classificarSessaoClaude({sessao,eventos,consulta:{ok:erroClaude==='',registros:[],detalhe:erroClaude,consultadoEm:''},
        registro:nativo,cursor,agoraMs:Date.now(),limiteMs:Infinity,pausaAoFim:pausaNaThread(t,s.fase),
        prova,processo:processoNativo,turno:turnoLido}),()=>falhaDeContaDaTranscricao(perfil,cwdDaSessao,s.sessionId));
      // D15 (6) e D17: sem Stop correlacionado e sem resultado registrado, a sessão encerrada pelo
      // condutor não ganha na leitura um gate que o ledger não tem, mas a leitura declara o que o
      // watcher grava para o mesmo estado. Com Stop, `stopped` segue a mesma regra do watcher.
      if(nativo?.state==='stopped' && !stop && c.terminal) return {...turno,conclusaoDeFase:'encerrada-pelo-condutor',registrada:false,
        classificacaoDoWatcher:nome(c.classificacao,c.motivo),
        conclusao:{fonte:'sessão encerrada pelo condutor (stopped) sem phase_result registrado',estadoNativo:'stopped',regraDoWatcher:c.fonte}};
      return c.terminal ? {...turno,conclusaoDeFase:nome(c.classificacao,c.motivo),registrada:false,
        conclusao:{fonte:c.fonte,estadoNativo:nativo?.state}} : {...turno,conclusaoDeFase:'nao-inferida'};
    };
    type SessaoNativa={sessionId:string;cwd:string;estado:string;state?:string;status?:string;divergenciaEstado:boolean;waitingFor?:string;pid?:number};
    // I-33 (D4): uma consulta por conta. Cada sessao claude-bg e observada com o env do perfil
    // gravado no seu registro; perfil invalido nao cai para o env do processo.
    const porConta=new Map<string,{claude:SessaoNativa[]|null;erroClaude:string}>();
    const consultarConta=(perfil:PerfilDeDespacho|null)=>{
      const chave=perfil?`${perfil.id}|${perfil.configDir}`:'(processo)';
      const pronta=porConta.get(chave); if(pronta) return pronta;
      let claude:SessaoNativa[]|null=null, erroClaude='';
      const r=exec('claude',['agents','--json','--all','--cwd',raiz],raiz,10000,perfil?ambienteDoPerfil(perfil):ambienteDeAssinatura());
      try {
        if(!r.ok || Buffer.byteLength(r.stdout)>1024*1024) throw Error('consulta Claude falhou ou excedeu limite');
        const schema=z.array(z.object({sessionId:z.string().uuid(),cwd:z.string().refine(path.isAbsolute),
          state:z.string().optional(),status:z.string().optional(),waitingFor:z.string().max(1000).nullable().optional()}).passthrough()).max(10000);
        const registros=schema.parse(JSON.parse(r.stdout));
        if(new Set(registros.map(s=>s.sessionId)).size!==registros.length) throw Error('sessao Claude duplicada');
        const estadoComparavel=(v:string)=>['working','running','busy'].includes(v)?'working':v;
        claude=registros.map(s=>({sessionId:s.sessionId,cwd:s.cwd,estado:s.state??s.status??'',state:s.state,status:s.status,
          divergenciaEstado:s.state!==undefined && s.status!==undefined && estadoComparavel(s.state)!==estadoComparavel(s.status),...(s.waitingFor?{waitingFor:s.waitingFor}:{}),
          ...(Number.isSafeInteger(s.pid) && (s.pid as number)>0?{pid:s.pid as number}:{})}));
      } catch {erroClaude='observacao nativa indisponivel: consulta Claude escopada falhou ou retornou formato invalido';}
      const resultado={claude,erroClaude}; porConta.set(chave,resultado); return resultado;
    };
    const nativas=t.sessoes.map(s=>{
      if(s.runtime==='claude-bg') {
        let perfil:PerfilDeDespacho|null;
        try {perfil=perfilDoRegistro(eventos,{sessionId:s.sessionId,despachadaEm:s.despachadaEm});}
        catch {return {sessionId:s.sessionId,runtime:s.runtime,disponivel:false,
          detalhe:'observacao nativa indisponivel: perfil registrado da sessao invalido'};}
        const {claude,erroClaude}=consultarConta(perfil);
        const sessao=claude?.find(x=>x.sessionId===s.sessionId && x.cwd===path.resolve(t.worktree??raiz));
        const nativo=sessao?{sessionId:sessao.sessionId,cwd:sessao.cwd,state:sessao.state,status:sessao.status,pid:sessao.pid}:null;
        return {sessionId:s.sessionId,runtime:s.runtime,disponivel:!!sessao,turno:turnoClaude(s,nativo,perfil,erroClaude),
          ...(perfil?{perfil:perfil.id}:{}),
          ...(sessao?{sessao}:{detalhe:erroClaude||'observacao nativa indisponivel: UUID/cwd da fase nao encontrado na consulta escopada'})};
      }
      if(s.runtime!=='codex') return {sessionId:s.sessionId,runtime:s.runtime,disponivel:false,
        detalhe:'observacao nativa indisponivel: runtime nao suportado'};
      try {
        const consulta=controleNativo(s.runtime,raiz,id,s.sessionId).consultar();
        const sessao=consulta.sessoes.find(x=>x.sessionId===s.sessionId && x.cwd===path.resolve(t.worktree??raiz));
        return {sessionId:s.sessionId,runtime:s.runtime,disponivel:consulta.ok && !!sessao,
          ...(sessao?{sessao}:{detalhe:'observacao nativa indisponivel: sessao nao confirmada pelo controller vinculado'})};
      } catch(e) {return {sessionId:s.sessionId,runtime:s.runtime,disponivel:false,detalhe:(e as Error).message};}
    });
    // RM-121 (F4): só a contagem e o comando. A leitura que falha omite o campo e não para a observação.
    let candidatas:ReturnType<typeof avisoDeCandidatas>=null;
    try {candidatas=avisoDeCandidatas(raiz,{thread:id});} catch { /* o `ork pulse` diz a falha */ }
    return {thread:t,phases:fases(id),pendencias:pendencias(id),nativas,
      ...(candidatas?{candidatasDoTime:{quantas:candidatas.quantas,comando:candidatas.comando}}:{})};
  };
  const livre = (id?: string) => {
    const nomes = ['main-tree', ...(id ? ['worktree-write:'+id] : [])];
    // RM-037 (fatia 3, GO-FIX 2, achado 1 do CHECK): esta e a primeira conferencia de toda tool de escrita.
    // Lease e fila de thread fechada sao orfaos e saem aqui, com registro no ledger dela; sem isso o
    // main-tree de um SHIP que caiu antes do fechamento travava verify, commit, ship e artefato pelo MCP.
    podarRegioesDeThreadsFechadas(raiz, nomes, id ?? '');
    for (const nome of nomes) {
      const conflitos = leasesColidentes(raiz,nome,id);
      if (conflitos.length) throw Error('lease.busy: '+conflitos.map(l=>l.nome+' ('+l.thread+')').join(', '));
    }
  };
  const server = new Server({ name:'orkastery', version:VERSAO_DO_ORK },
    { capabilities:{tools:{}}, instructions:'Opere somente este projeto pelas ferramentas do nucleo. O parametro opcional projeto so confere o projeto servido; nunca troca a raiz. O status do roadmap vem de ork_network_roadmap, transportado como vem. Decisoes humanas usam ork_request_decision e o dialogo do host; argumentos de ferramenta nunca sao respostas.' });
  /**
   * RM-052 (D5): toda tool aceita `projeto`, e ele so CONFERE o projeto fixado no startup. Pedido de
   * outro projeto recusa tipado, com o projeto servido como unico candidato; a raiz nunca muda aqui.
   */
  const conferirProjeto=(pedido:string)=>{
    const c=carregar(),nome=c.manifesto.project.name,abbrev=c.manifesto.project.abbrev,v=pedido.toLowerCase();
    if(nome.toLowerCase()===v || (!!abbrev && abbrev.toLowerCase()===v)) return;
    throw new ErroDeProjeto('projeto.fora-do-servidor',`este servidor MCP atende somente o projeto ${nome}; "${pedido}" nao e ele`,
      [{nome,abbrev,raiz:raizParaExibir(raiz),remoto:remotoDoProjeto(raiz,c.manifesto.fabrica?.remoto??'origin'),presente:true}],
      'Use o servidor MCP instalado no outro projeto (ork mcp install --project <raiz>), ou o CLI com --projeto <nome>.');
  };
  const campoProjeto=z.string().regex(PADRAO_DO_NOME_DE_PROJETO)
    .describe('Nome ou abbrev do projeto pedido; este servidor atende somente o projeto fixado na instalacao');
  const ferramentas=new Map<string,{tool:Tool; executar:(raw:unknown,extra:{signal:AbortSignal})=>Promise<CallToolResult>}>();
  function registrarTool<S extends z.AnyZodObject>(nome:string,
    config:{description:string;inputSchema:S;annotations:Tool['annotations']},
    executar:(args:z.infer<S>,extra:{signal:AbortSignal})=>Promise<CallToolResult>) {
    if(opcoes.threadId && ['ork_thread_new','ork_phase_run','ork_request_decision','ork_request_master_note','ork_preflight'].includes(nome)) return;
    if(doGrok && !doGrok.has(nome)) return;
    const entrada=config.inputSchema.extend({projeto:campoProjeto.optional()});
    const schema=converterSchema(entrada,{$refStrategy:'none'});
    ferramentas.set(nome,{tool:{name:nome,description:config.description,annotations:config.annotations,
      inputSchema:schema as Tool['inputSchema']},
      executar:async(raw,extra)=>{
        const {projeto,...args}=entrada.parse(raw) as z.infer<S>&{projeto?:string};
        if(projeto!==undefined) conferirProjeto(projeto);
        return executar(args as z.infer<S>,extra);
      }});
  }
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[...ferramentas.values()].map(f=>f.tool)}));
  server.setRequestHandler(CallToolRequestSchema,async(request,extra)=>{
    opcoes.emCurso?.(1);
    try {
      const f=ferramentas.get(request.params.name);if(!f) throw Error('mcp.tool.unknown');
      return await f.executar(request.params.arguments??{},extra);
    } catch(e) {
      if(e instanceof ErroDeProjeto) return {...resposta(e.recusa),isError:true};
      return {...resposta({erro:(e as Error).message}),isError:true};
    } finally { opcoes.emCurso?.(-1); }
  });
  const conexaoLocal=randomUUID();
  // RM-059 (F9, G3): a caixa de saida do Mensageiro de Sessoes so existe no servidor do dono do Claude Code, na memoria:
  // a resposta a uma sessao claude-bg que entra pelo dialogo deste servidor sai por ela, e o texto nunca vai a disco.
  const caixa = opcoes.host==='claude-code' && !opcoes.threadId ? novaCaixaDeSaida() : null;
  // RM-067 (F4b, G5): o headless do grok nao tem dialogo, e a sessao filha nao pede decisao nem nota: sem ingresso local.
  const ingresso = opcoes.host==='grok' ? null : criarIngressoLocal(raiz,{host:opcoes.host,connectionId:conexaoLocal},async (pedido,signal) => {
    carregar(); thread(pedido.thread);
    // D12: pergunta nativa que aceita texto NAO vira menu. Um menu sobre pergunta aberta
    // muda a pergunta, e a resposta que chega a sessao deixa de ser a do humano.
    // I-41: a recusa de quem nao tem dialogo mora no contrato, e por isso ela vem primeiro.
    // Depois dela sempre ha resposta aceita; ler `maxCaracteres` de um default inventaria um
    // limite para um formulario que nunca chega a ser montado.
    const apresentacao = apresentarDecisao(pedido);
    const aceita = respostaAceitaDoPedido(pedido)!;
    const livre = aceita.tipo === 'texto';
    const limite = Math.min(4096, Math.max(1, aceita.maxCaracteres));
    const r = await server.elicitInput({ mode:'form',
      message:apresentacao.mensagem,
      requestedSchema:{type:'object',properties:{opcao:livre
        ?{type:'string',title:'Sua resposta',maxLength:limite}
        :{type:'string',title:'Sua decisão',oneOf:apresentacao.escolhas}},
        required:['opcao']} },{signal,timeout:300000});
    if (r.action !== 'accept') return {action:r.action};
    const parsed = z.object({opcao:z.string().min(1).max(limite)}).strict().parse(r.content);
    return {action:'accept',content:parsed};
  },{caixa});
  // RM-059 (fatia F8, T8.1): a nota do MASTER pelo mesmo ingresso local. O formulario e fixo (a nota de 0 a 5 e o
  // porque); sem a capacidade de formulario no cliente, a recusa vem antes de qualquer escrita.
  const ingressoDaNota = opcoes.host==='grok' ? null : criarIngressoDaNota(raiz,{host:opcoes.host,connectionId:conexaoLocal},async (apresentacao,signal) => {
    carregar(); thread(apresentacao.thread);
    const r = await server.elicitInput({ mode:'form', message:apresentacao.mensagem,
      requestedSchema:apresentacao.esquema },{signal,timeout:300000});
    return r.action === 'accept' ? {action:'accept',content:r.content} : {action:r.action};
  },()=>Boolean(server.getClientCapabilities()?.elicitation?.form));
  server.onclose = () => { ingresso?.fechar(); ingressoDaNota?.fechar(); };
  registerBrainTools(registrarTool,carregar,thread,opcoes.brainWrites??[]);
  registrarConsultasExperiencia(registrarTool, { raiz, carregar, transporte: opcoes.transporteShip ?? 'github-ssh' });
  // RM-026 K7 (fatia 2): o conhecimento escrito, só leitura, do projeto fixado; também na sessão filha vinculada.
  registrarConsultasDoConhecimento(registrarTool, carregar);
  registerMaestro(registrarTool,{root:raiz,threadId:opcoes.threadId,load:carregar,checkThread:thread,tools:()=>[...ferramentas.keys()]});
  // RM-058 N6 (D12): o arco #Noctum no host do dono, com o dialogo nativo deste servidor; nunca na sessao de fase.
  if(!opcoes.threadId) {
    registrarFerramentasDoNoctum(registrarTool,{raiz,carregar,host:opcoes.host as 'claude-code'|'codex',conexao:conexaoLocal,
      elicitar:async (a,signal) => {
        // RM-057 (resposta curta, D7 da ork-rm057respost): a pergunta no contrato curto e o envelope inteiro abaixo dela.
        const r = await server.elicitInput({ mode:'form', message:a.mensagem,
          requestedSchema:{type:'object',properties:{opcao:{type:'string',title:'Sua decisão',oneOf:a.opcoes.map(x=>({const:x,title:x}))}},
            required:['opcao']} },{signal,timeout:300000});
        return r.action === 'accept' ? {action:'accept',content:r.content as {opcao:string}} : {action:r.action};
      },
      temFormulario:()=>Boolean(server.getClientCapabilities()?.elicitation?.form)});
    // RM-121 F4: marcar e confirmar memória do time. O texto do diálogo vem pronto do núcleo, na língua do dono.
    registrarFerramentasDaMemoriaDoTime(registrarTool,{carregar,despachado:servidorDespachado,
      elicitar:({mensagem,esquema},signal)=>server.elicitInput({mode:'form',message:mensagem,requestedSchema:esquema},
        {signal,timeout:PRAZO_DO_DIALOGO_MS}),
      temFormulario:()=>Boolean(server.getClientCapabilities()?.elicitation?.form)});
  }
  registrarTool('ork_preflight',{description:'Preflight contextual por modo e bloco, sem inventário global/modelos. Não autoriza despacho nem comprova entrega.',
    inputSchema:z.object({modo:modoDeConducao}).strict(),annotations:{readOnlyHint:true}},async({modo})=>{
      carregar();return resposta(preflight(raiz,modo,opcoes.nomesProviderHerdados));
    });
  registrarTool('ork_git_status',{description:'Consulta HEADs locais atuais da worktree e branch de destino fixadas. Nao consulta a rede nem reserva os HEADs; commit e SHIP revalidam seus valores.',
    inputSchema:daThread,annotations:{readOnlyHint:true}},async({threadId})=>{
      thread(threadId);return resposta(estadoGitMcp(raiz,threadId));
    });
  registrarTool('ork_ship',{description:'Entrega pela API oficial: verifica em sandbox, mergeia e prova push no unico origin fixado no startup. Exige HEADs fonte/destino e respeita gates; interrupcao exige reconciliacao.',
    inputSchema:daThread.extend({expectedSource:z.string().regex(/^[a-f0-9]{40}$/),expectedDestination:z.string().regex(/^[a-f0-9]{40}$/)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}},async(args,extra)=>{
      thread(args.threadId);livre(args.threadId);
      if(!perfilShip)throw Error(erroShip);
      const r=await shipMcp(perfilShip,args,extra.signal);return {...resposta(r),...(r.ok?{}:{isError:true})};
    });
  registrarTool('ork_verify',{description:'Inicia uma rodada assíncrona do verify canônico no processo do servidor, vinculada à thread e ao despacho. Devolve imediatamente o UUID; repetir enquanto viva reutiliza a rodada.',
    inputSchema:daThread,annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId})=>{
      thread(threadId);
      const {iniciarVerifyMcp}=await import('./mcp-verify-async');
      const r=iniciarVerifyMcp(raiz,threadId,{host:opcoes.host,despacho:opcoes.dispatchId??null});
      return {...resposta(r),...(r.estado==='falhou'?{isError:true}:{})};
    });
  registrarTool('ork_verify_status',{description:'Consulta uma rodada assíncrona do verify por UUID: na fila, rodando com a lane atual, concluída com o veredito completo do CLI ou falha tipada. Não inicia nem duplica rodada.',
    inputSchema:daThread.extend({rodadaId:z.string().uuid()}).strict(),annotations:{readOnlyHint:true,destructiveHint:false}},async({threadId,rodadaId})=>{
      thread(threadId);
      const {consultarVerifyMcp}=await import('./mcp-verify-async');
      const r=consultarVerifyMcp(raiz,threadId,rodadaId);
      const reprovou=r.estado==='falhou' || (r.estado==='concluido' && r.veredito?.ok===false);
      return {...resposta(r),...(reprovou?{isError:true}:{})};
    });
  registrarTool('ork_git_commit',{description:'Commita somente paths com claims e HEAD esperado na worktree da thread. Recusa hooks/filtros ativos; preserva configuracao. Commit local nao e SHIP.',
    inputSchema:daThread.extend({expectedHead:z.string().regex(/^[a-f0-9]{40}$/),
      paths:z.array(z.string().min(1).max(512)).min(1).max(32),mensagem:z.string().trim().min(1).max(2048)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async(args,extra)=>{
      thread(args.threadId);livre(args.threadId);
      const r=await commitMcp(raiz,args,extra.signal,opcoes.dispatchId);return {...resposta(r),...(r.ok?{}:{isError:true})};
    });
  registrarTool('ork_ci_prepare',{description:'Prepara o bundle de CI da thread no worker do servidor, com a derivacao e o recibo do ork ci prepare, so com a rodada vigente no HEAD esperado. Nao commita, nao roda claim nem o CI.',
    inputSchema:daThread.extend({expectedHead:z.string().regex(/^[a-f0-9]{40}$/)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async(args,extra)=>{
      thread(args.threadId);livre(args.threadId);
      const {prepararBundleMcp}=await import('./mcp-ci');
      const r=await prepararBundleMcp(raiz,args,extra.signal,opcoes.dispatchId);
      return {...resposta(r),...(r.ok?{}:{isError:true})};
    });
  const documento=daThread.extend({tipo:z.enum(['goal','plan','check'])}).strict();
  registrarTool('ork_artifact_read',{description:'Le documento GOAL, PLAN ou CHECK da thread, com hash para revisao; nao le caminhos arbitrarios.',
    inputSchema:documento,annotations:{readOnlyHint:true}},async({threadId,tipo})=>{
      thread(threadId);return resposta(lerArtefatoMcp(raiz,threadId,tipo));
    });
  registrarTool('ork_artifact_write',{description:'Grava documento do agente no bloco atual com hash esperado (null para criar). Nao registra recibo oficial nem aprova gate.',
    inputSchema:documento.extend({conteudo:z.string().max(131072),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId,tipo,conteudo,expectedSha256})=>{
      thread(threadId);livre(threadId);
      return resposta(escreverArtefatoMcp(raiz,threadId,tipo,conteudo,expectedSha256,opcoes.dispatchId));
    });
  // RM-037 (rm037defeito, defeito 1): a decisao que a sessao toma sem perguntar ao dono. O sandbox do
  // codex nao grava o ledger e o `ork decisao registrar` morria em EROFS. Mesma `registrarDecisao` do CLI:
  // contrato v2, criterio que resolve e rastro no mesmo evento. Nao pergunta ao dono e nao toca gate.
  const campoDaDecisao=z.string().min(1).max(4096);
  registrarTool('ork_decision_record',{description:'Registra decisao ja tomada pela sessao sem perguntar ao dono (classe decidido), com criterio que resolve e rastro. Nao pergunta, nao responde nem aprova gate.',
    inputSchema:daThread.extend({decidido:campoDaDecisao,porque:campoDaDecisao,comoMudar:campoDaDecisao,
      custoAgora:campoDaDecisao,custoDepois:campoDaDecisao,
      criterio:z.object({tipo:z.enum(['manifesto','ledger','medicao']),referencia:campoDaDecisao}).strict(),
      quemDecidiu:z.string().min(1).max(200),evidencia:campoDaDecisao,razao:campoDaDecisao.optional(),
      reverte:z.string().min(1).max(80).optional()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId,...e})=>{
      thread(threadId);livre(threadId);
      const locale=resolverLocale(carregar().manifesto.owner?.language).locale;
      let registro:ReturnType<typeof registrarDecisao>;
      try {
        registro=comLocale(locale,()=>{
          // A sessao decide por ela: o rastro nao pode nascer assinado em nome do dono.
          if(/^\s*(?:o\s+|a\s+)?(?:dono|owner|builder|maestro)\b/i.test(e.quemDecidiu))
            throw new ErroDoCatalogo((m)=>m.decisao.autorMcp);
          return registrarDecisao(raiz,threadId,{decidido:e.decidido,porque:e.porque,comoMudar:e.comoMudar,
            custoDeReverter:{agora:e.custoAgora,depois:e.custoDepois},criterio:e.criterio,quemDecidiu:e.quemDecidiu,
            evidencia:e.evidencia,...(e.razao?{razao:e.razao}:{}),...(e.reverte?{reverte:e.reverte}:{}),origem:'mcp',host:opcoes.host,
            despacho:opcoes.dispatchId??null});
        });
      } catch(erro) {throw Error(recusaNaSuperficie((erro as Error).message,CAMPOS_DA_DECISAO_NO_MCP));}
      const {pedido,evento}=registro;
      return resposta({ok:true,pedidoId:pedido.id,eventId:evento.eventId,fase:pedido.fase,reciboOficial:false});
    });
  registrarTool('ork_claims_list',{description:'Lista alegacoes e seu estado de verificacao registrado pelo nucleo.',
    inputSchema:daThread,annotations:{readOnlyHint:true}},async({threadId})=>{
      thread(threadId);return resposta(listarClaimsMcp(raiz,threadId));
    });
  registrarTool('ork_claim_add',{description:'Registra alegacao prospectiva e comandos como dados. Nao executa comandos nem declara a alegacao verificada.',
    inputSchema:daThread.extend({arquivo:z.string().min(1).max(500),alegacao:z.string().min(1).max(8192),
      verificar:z.array(z.string().min(1).max(8192)).max(20),
      dependenciasExternas:z.array(z.enum(['rede','relogio'])).max(2).optional()}).strict(),annotations:{readOnlyHint:false,destructiveHint:false}},
    async({threadId,...entrada})=>{
      thread(threadId);livre(threadId);return resposta(adicionarClaimMcp(raiz,threadId,entrada,opcoes.dispatchId));
    });
  registrarTool('ork_claim_withdraw',{description:'Retira claim com motivo tipado. Exige substituta ativa e verde no ultimo verify; sem substituta, preserva a claim e abre pedido ao dono.',
    inputSchema:daThread.extend({claimId:z.string().regex(/^C\d+$/),motivoTipo:z.enum(['substituicao','obsoleta','erro']),
      substituidaPor:z.string().regex(/^C\d+$/).optional(),motivo:z.string().min(1).max(8192)}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:true}},async({threadId,...entrada})=>{
      thread(threadId);livre(threadId);
      const autor={tipo:'sessao' as const,id:opcoes.dispatchId??`mcp:${opcoes.host}`};
      // RM-079 (acréscimo de 29/11/2026): a recusa tipada volta como erro, com o mesmo objeto do --json do CLI.
      const retirada=retirarClaimMcp(raiz,threadId,{...entrada,autor});
      return {...resposta(retirada),...('ok' in retirada?{isError:true}:{})};
    });
  registrarTool('ork_thread_status',{description:'Estado canonico de uma thread deste projeto; pausas previstas nao sao pedidos abertos.',
    inputSchema:daThread,annotations:{readOnlyHint:true}}, async ({threadId}) => {
      const t=thread(threadId); const c=conducaoDaThread(raiz,threadId);
      const avisos=avisosDeArtefatoRegistrados(lerLedger(dirThread(raiz,threadId)));
      const carregado=carregar();const preflightEmpresa=preflightDoProjeto(raiz,carregado.manifesto);
      return resposta(respostaDoStatusMcp(t,c,avisos,preflightEmpresa));
    });
  registrarTool('ork_phase_list',{description:'Despachos e resultados registrados da thread, sem despachar ou consultar outros projetos.',
    inputSchema:daThread,annotations:{readOnlyHint:true}},async ({threadId}) => {
      thread(threadId); return resposta({threadId,phases:fases(threadId)});
    });
  registrarTool('ork_hitl_pending',{description:'Pedidos HITL atuais da thread, incluindo prazo; nao aprova nem abre pedido.',
    inputSchema:daThread,annotations:{readOnlyHint:true}},async ({threadId}) => resposta({threadId,pendencias:pendencias(threadId)}));
  registrarTool('ork_roadmap_status',{description:'Status report do roadmap SO desta maquina (o checkout local), no formato aprovado pelo dono: grupos com icones, #HITL no que espera o dono e o fecho. Somente leitura; transporte o texto como vem. O cabecalho diz o projeto consultado e o que nao foi lido (reservas, outras maquinas). Para o status do roadmap com as threads de todas as maquinas, as reservas, as fontes e as lacunas, use ork_network_roadmap; nunca conclua sobre ele a partir de ork_maestro ou de threads.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},async () => {
      const c=carregar();
      // RM-052: origem `instalacao`; o servidor fixado nao revela os outros projetos da maquina.
      const consulta=consultaDoProjeto(c,{origem:'instalacao',outrosProjetos:false,
        lido:['roadmap (docs/roadmap)',FORA_DA_CONSULTA.threadsDaMaquina],naoLido:[FORA_DA_CONSULTA.reservas,'threads de outras máquinas (ork network roadmap)']});
      // RM-063 (F2): a mesma fila do `ork pulse`; a consulta que falha e dita no fecho, nunca "Nada agora".
      const status=montarStatusDoRoadmap(raiz,{projeto:c.manifesto.project.name,consulta,fila:(quando)=>filaDoDono(c,{quando})});
      return resposta({texto:textoDoStatusDoRoadmap(status),status});
    });
  /**
   * RM-054 (fatia 2, D-G5): o roadmap da rede do projeto servido, em todas as maquinas dele. O servidor
   * fixado nao le o registro nem revela os outros projetos (D5 da RM-052); o texto e o do CLI.
   */
  registrarTool('ork_network_roadmap',{description:'Roadmap da rede do projeto servido, somente leitura: o status report do roadmap (RM-048) com as threads de TODAS as maquinas, as reservas, as threads por maquina com a idade da batida, a fonte e a hora de cada parte e as lacunas tipadas. E a fonte do status do roadmap: transporte o texto como vem, sem reescrever nem resumir. Lacuna e "Nao consultado" sao o que nao foi lido: nunca conclua "roadmap vazio" nem "nenhuma maquina publicou" a partir deles. Este servidor le so o projeto fixado; os outros projetos vem do CLI ork network roadmap.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}},async () => {
      const c=carregar();
      // O panorama devolvido continua no contrato pt-BR; somente o texto humano segue o dono.
      const panorama=comLocale('pt-BR',()=>montarPanoramaDaRede({fixado:raiz}));
      const locale=resolverLocale(c.manifesto.owner?.language).locale;
      return resposta({texto:comLocale(locale,()=>textoDoPanoramaDaRede(panorama)),panorama});
    });
  /**
   * RM-054 (fatia 3): as maquinas da pessoa (RM-053, `ork.rede-status/v1`), com a fonte, a batida e as
   * lacunas. O retrato de cada maquina fica so com o projeto servido (D5 da RM-052).
   */
  registrarTool('ork_network_status',{description:'Status da Orkastery Network, somente leitura: as maquinas da pessoa (casa privada na forja), com a batida de cada uma, a forja e o login, os runtimes e hosts com versao e o projeto servido em cada uma, mais a fonte e as lacunas. Transporte o texto como vem. Lacuna e "Nao consultado" sao o que nao foi lido: nunca conclua "nenhuma maquina" nem "rede vazia" a partir deles. Nao le roadmap nem threads: para isso, ork_network_roadmap.',
    inputSchema:z.object({}).strict(),annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}},async () => {
      carregar();
      const status=redeDoProjetoFixado(raiz);
      return resposta({texto:textoDaRede(status),status:JSON.parse(jsonDaRede(status))});
    });
  registrarTool('ork_observe',{description:'Observa uma vez o progresso canonico e pedidos da thread. Nao cria monitor ou despacho.',
    inputSchema:daThread,annotations:{readOnlyHint:true}},async ({threadId}) => {
      return resposta(observar(threadId));
    });
  registrarTool('ork_thread_new',{description:'Cria uma thread para a demanda autorizada, com worktree isolada; modo validado pelo nucleo. Nao inicia modelo.',
    inputSchema:nova,annotations:{readOnlyHint:false,destructiveHint:false}},async ({nome,modo,roadmap,coordenacao}) => {
      const c=carregar(); livre();
      const destino=path.resolve(raiz,c.manifesto.worktree.dir);
      if (!destino.startsWith(raiz+path.sep)) throw Error('mcp.scope.violation: worktree.dir fora do projeto');
      // Validar ancestrais existentes antes de o nucleo criar o diretorio.
      let existente=destino; while (!fs.existsSync(existente)) existente=path.dirname(existente);
      confinado(existente);
      const criar=()=>novaThread(c,{nome,modo:modo??c.manifesto.conduction.default_mode,criarWorktree:true,...(roadmap?{roadmap}:{})});
      const coordenada=roadmap?comLocale('pt-BR',()=>{
        const coletiva=portaColetivaDoProjeto(raiz,c.manifesto,roadmap,'GOAL',coordenacao??{});
        const saga=executarSagaDaThread({raiz,projectKey:coletiva.projectKey,itemId:roadmap,coletiva:coletiva.porta,
          thread:portaThreadOrfa(raiz),
          local:portaLocalDoRoadmap(raiz,roadmap),criarThread:()=>{const valor=criar();return{threadId:valor.thread.id,valor};}});
        return {...saga,cobertura:coletiva.coberturaParaSaida(saga.cobertura)};
      }):null;
      const criada=coordenada?.thread??criar();
      // RM-052 (D7): thread nova, projeto conhecido pelo nome nesta maquina; o registro nunca derruba a criacao.
      if(criada.gravada) registrarProjetoEmSilencio(raiz,'mcp thread new');
      return resposta({...criada,...(coordenada?{coordenacao:{operationId:coordenada.operationId,
        ...(coordenada.cobertura?{cobertura:coordenada.cobertura}:{}),
        reserva:coordenada.local}}:{})});
    });
  registrarTool('ork_phase_run',{description:'Despacha fase autorizada pelo nucleo, preservando policies, estado e runtime/modelo. dryRun nao inicia modelo, mas pode registrar prompt/eventos.',
    inputSchema:fase,annotations:{readOnlyHint:false,destructiveHint:false}},async (args) => {
      const t=thread(args.threadId); livre(t.id);
      const {threadId,fase:f,...op}=args;
      // RM-037 (A3): o MCP nao roda a suite para a baseline do despacho; a falta dela volta como pendencia.
      return resposta(rodarFase(carregar(),threadId,{...op,fase:exigirFase(t,f),canal:conducao.canal,baselinePeloDespacho:false}));
    });
  registrarTool('ork_gate_request',{description:'Abre pedido de gate somente quando pausa ou escalacao tipada esta comprovada no nucleo; nao aprova.',
    inputSchema:daThread.extend({motivo:z.enum(['human.pending','policy.violation','cost.violation',
      'security.scan-unscanned','retry.max_tentativas','hitl.credencial','runtime.unavailable']).optional()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId,motivo})=>{
      thread(threadId); livre(threadId); return resposta(abrirPedidoGate(raiz,threadId,motivo));
    });
  if(ingresso) registrarTool('ork_request_decision',{description:'Apresenta pedido existente ao dono por dialogo nativo. Somente IDs; nunca forneca resposta nos argumentos.',
    inputSchema:daDecisao,annotations:{readOnlyHint:false,destructiveHint:false}},async ({threadId,pedidoId},extra) => {
      if(servidorDespachado) throw Error('mcp.hitl.dispatched-server: servidor despachado não representa o dono');
      thread(threadId); return resposta(await ingresso.solicitar(threadId,pedidoId,extra.signal));
    });
  if(ingressoDaNota) registrarTool('ork_request_master_note',{description:'Pede ao dono, pelo dialogo nativo do host, a nota de 0 a 5 e o porque de uma entrega. Somente o threadId; nunca forneca nota nem porque nos argumentos.',
    inputSchema:daThread,annotations:{readOnlyHint:false,destructiveHint:false}},async ({threadId},extra) => {
      thread(threadId); return resposta(await ingressoDaNota.solicitar(threadId,extra.signal));
    });
  // RM-059 (F9, T9.1): o Mensageiro de Sessoes nas duas pontas. Quem chama e o mod ork-mensageiro, e a chamada passa
  // pela permissao de ferramenta da sessao. RM-128: o despacho libera ork_session_inbox no --allowedTools da sessão de
  // fase, e a chamada direta do modelo sem entrega no ledger recusa; ork_session_outbox segue fora. As duas ferramentas
  // nao respondem, nao aprovam nem abrem pedido.
  if(caixa) registrarTool('ork_session_outbox',{description:'Caixa de saida do Mensageiro de Sessoes nesta sessao do dono: lista as respostas do dono que esperam ir a uma sessao de fase claude-bg (listar marca o Mensageiro vivo) e anota o resultado do envio. Nao responde, nao aprova nem abre pedido.',
    inputSchema:z.object({operacao:z.enum(['listar','enviada']),threadId:identidade.optional(),envioId:z.string().uuid().optional(),
      entregue:z.boolean().optional(),motivo:z.string().max(1000).optional()}).strict(),
    annotations:{readOnlyHint:false,destructiveHint:false}},async(args)=>{
      if(args.operacao==='listar') {carregar(); return resposta({contrato:CONTRATO_DA_ENTREGA,entregas:caixa.listar(raiz)});}
      if(!args.threadId || !args.envioId || args.entregue===undefined) throw Error('mcp.outbox.args: enviada exige threadId, envioId e entregue');
      thread(args.threadId);
      return resposta({contrato:CONTRATO_DA_ENTREGA,entrega:caixa.anotarEnvio(raiz,args.threadId,args.envioId,args.entregue,args.motivo)});
    });
  if(opcoes.threadId && opcoes.dispatchId) {
    const despacho=opcoes.dispatchId;
    registrarTool('ork_request_conduction',{description:'Registra um pedido tipado desta sessao para a conducao. Formas automáticas exatas: ork phase run <thread> PLAN|GO|CHECK, ork verify <thread>, ork ci prepare <thread> e ork ship publicar <thread>. A forma de fase não leva --prompt nem --esperar. Não executa o comando, não aprova gate e não responde pelo dono.',
      inputSchema:daThread.extend({motivo:z.enum(MOTIVOS_DE_PEDIDO_A_CONDUCAO),detalhe:z.string().trim().min(1).max(2000),
        comando:z.string().trim().min(1).max(1000)}).strict(),
      annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId,motivo,detalhe,comando})=>{
        thread(threadId);
        return resposta(registrarPedidoAConducao(raiz,threadId,{despacho,motivo,detalhe,comando,host:opcoes.host}));
      });
    registrarTool('ork_session_inbox',{description:'Lado receptor do Mensageiro de Sessoes na sessao de fase deste despacho: confere e reserva uma vez a resposta do dono que chegou de outra sessao (conferir, com o prazo ate) e, depois de ela entrar na fila, grava o recibo (confirmar). A sessao sai do despacho deste servidor, nunca de argumento. Nao responde nem aprova pedido.',
      inputSchema:daThread.extend({operacao:z.enum(['conferir','confirmar']),texto:z.string().max(LIMITE_DA_MENSAGEM),
        envioId:z.string().uuid().optional(),ate:z.string().max(40).optional()}).strict(),
      annotations:{readOnlyHint:false,destructiveHint:false}},async({threadId,operacao,texto,envioId,ate})=>{
        thread(threadId);
        return resposta(operacao==='conferir' ? conferirNoReceptor(raiz,threadId,despacho,texto,ate)
          : confirmarNoReceptor(raiz,threadId,despacho,envioId,texto));
      });
  }
  // RM-031 KG5 (D2): as tools do grafo so existem com a flag do manifesto da raiz no startup; sem ela, nada muda.
  // CHECK rodada 1 (S8): o startup le so o manifesto, como antes; as conferencias de estado ficam na chamada.
  if(grafoLigado(exigirManifesto(raiz).manifesto)) registrarConsultasDoGrafo(registrarTool,{raiz,carregar,thread});
  return server;
}

export async function servirMcp(opcoes: OpcoesServidorMcp): Promise<void> {
  const server=criarServidorMcp({...opcoes,marcasDespacho:opcoes.marcasDespacho??{
    dispatchId:process.env.ORK_DISPATCH_ID,dispatchThread:process.env.ORK_DISPATCH_THREAD,
  }});
  await server.connect(new StdioServerTransport());
}
