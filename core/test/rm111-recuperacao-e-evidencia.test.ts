import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {projetoTemporario} from './apoio';
import {novaThread,dirThread} from '../src/thread';
import {lerLedger,registrar,TIPOS_DE_EVENTO} from '../src/ledger';
import {adicionarClaimMcp,escreverArtefatoMcp} from '../src/mcp-artifacts';
import {criarServidorMcp} from '../src/mcp-server';
import {EventoLedger} from '../src/types';
import {evidenciaDeTrabalhoDaSessao,headDaWorktree} from '../src/phase-result-evidence';
import {quemDecide,MOTIVOS_DO_ORQUESTRADOR} from '../src/hitl-classificacao';
import {MOTIVOS_DE_ESCALACAO_HUMANA} from '../src/hitl-gates';
import {REGRAS_DE_MOTIVO} from '../src/fluxo-do-item';
import {exec} from '../src/util';
import {aplicarGuardaDeTrabalhoCodex} from '../src/session-watcher';
import {LIMITE_LINHA_CODEX,ParserCodex,TerminalCodex} from '../src/adapters/codex-events';
import {aplicarGuardaDeTrabalhoClaude} from '../src/session-watcher-claude';
import {aplicarGuardaDeTrabalhoGrok} from '../src/session-watcher-grok';
import {CODIGOS_DE_DESTINO_NAO_PRONTO,LeiturasDeProntidao,prontidaoDoDestino,subirAEscada} from '../src/runtime-escada';
import {PerfilDeRuntime,perfilDeDespacho,POLITICA_PADRAO,StoreDePerfis} from '../src/runtime-profiles';
import {executarRetry,POLITICA_DE_RETRY,proximoAlvo,proximoDestinoDoModelo,tentativasFeitas} from '../src/retry';
import {RETRY_EN,RETRY_PT_BR} from '../src/locale-retry';
import {PULSE_EN,PULSE_PT_BR} from '../src/locale-pulse';

const DESPACHO='11111111-2222-4333-8444-555555555111';
const INICIO='2026-12-04T12:00:00.000Z';
const RAIZ_REPOSITORIO=path.resolve(__dirname,'../../..');
const noRepositorio=(caminho:string)=>path.join(RAIZ_REPOSITORIO,caminho);

function evento(tipo:string,extra:Record<string,unknown>={},segundo=1):EventoLedger {
  return {tipo,thread:'ork-fixture',ts:`2026-12-04T12:00:${String(segundo).padStart(2,'0')}.000Z`,...extra};
}

function despacho():EventoLedger {
  return evento('phase_dispatch',{fase:'GO',sessionId:'sessao-fixture',
    identidade:{schema:'ork.dispatch-identity/v1',dispatchId:DESPACHO,threadId:'ork-fixture',role:'executor'}},0);
}

const SESSAO={sessionId:'sessao-fixture',fase:'GO',despachadaEm:INICIO} as const;

test('RM111-P01 terminal sem trabalho proprio recebe diagnostico vazio do despacho',()=>{
  const prova=evidenciaDeTrabalhoDaSessao([despacho(),evento('phase_dispatch_verified',{fase:'GO',
    sessionId:SESSAO.sessionId})],SESSAO);
  assert.equal(prova.trabalho,false);assert.deepEqual(prova.fontes,[]);
  assert.equal(prova.despacho.dispatchId,DESPACHO);
});

test('RM111-P08 cada classe de trabalho exige o vinculo correto e o intervalo estrito',()=>{
  const aceitos:EventoLedger[]=[
    evento('phase_artifact_written',{fase:'GO',despacho:DESPACHO,eventId:'artefato'}),
    evento('claim_added',{fase:'GO',despacho:DESPACHO,eventId:'claim'},2),
    evento('autonomous_decision',{fase:'GO',despacho:DESPACHO,eventId:'decisao'},3),
    evento('gate_blocked',{fase:'GO',despacho:DESPACHO,origem:'mcp.request_conduction',eventId:'pedido'},4),
    evento('verify_run',{commit:'a'.repeat(40),recibo:'recibo-fixture',
      conducao:{identidade:DESPACHO,reentrada:true},eventId:'verify'},5),
    evento('claim_added',{fase:'GO',sessionId:SESSAO.sessionId,fonte:'ork sessions event',eventId:'legado'},6),
  ];
  const rejeitados:EventoLedger[]=[
    {...evento('claim_added',{fase:'GO',despacho:'outro',eventId:'despacho-errado'},7)},
    {...evento('claim_added',{fase:'GO',sessionId:'outra',fonte:'ork sessions event',eventId:'sessao-errada'},8)},
    {...evento('claim_added',{fase:'GO',sessionId:SESSAO.sessionId,fonte:'ork sessions event',eventId:'igual'},0)},
    evento('phase_artifact_written',{fase:'GO',sessionId:SESSAO.sessionId,fonte:'ork sessions event',
      head:'a'.repeat(40),recibo:{sha256:'b'.repeat(64)},eventId:'adocao'},9),
    evento('autonomous_decision',{fase:'GO',eventId:'despachante'},10),
    evento('verify_run',{conducao:{identidade:'outro-despacho'},eventId:'verify-errado'},11),
    {...evento('verify_run',{conducao:{identidade:DESPACHO},eventId:'verify-outra-thread'},12),thread:'outra'},
  ];
  const prova=evidenciaDeTrabalhoDaSessao([despacho(),...aceitos,...rejeitados],SESSAO);
  assert.equal(prova.trabalho,true);
  assert.deepEqual(prova.fontes.map(f=>f.eventId),['artefato','claim','decisao','pedido','verify','legado']);
});

test('RM111-P15 phase.no-work-evidence tem destino tipado de qualidade politica ou protocolo',()=>{
  assert.equal(REGRAS_DE_MOTIVO['phase.no-work-evidence'].destino,'qualidade_politica_ou_protocolo');
});

test('RM111-P16 a politica de evidencia tem textos equivalentes em pt-BR e ingles',()=>{
  const pt=RETRY_PT_BR.politica['phase.no-work-evidence'];
  const en=RETRY_EN.politica['phase.no-work-evidence'];
  assert.match(pt.porque,/vinculado ao despacho/);assert.match(pt.correcao,/conducao/);
  assert.match(en.porque,/linked to the dispatch/);assert.match(en.correcao,/conduction/);
  assert.equal(POLITICA_DE_RETRY['phase.no-work-evidence'].acao,'corrigir-dirigido');
});

test('RM111-P17 o pulse descreve falta de trabalho sem atribuir falha ao runtime',()=>{
  const pt=PULSE_PT_BR.motivos['phase.no-work-evidence'];
  const en=PULSE_EN.motivos['phase.no-work-evidence'];
  assert.match(pt,/sem trabalho proprio vinculado ao despacho/);assert.doesNotMatch(pt,/runtime/);
  assert.match(en,/no own work linked to the dispatch/);assert.doesNotMatch(en,/runtime/);
});

test('RM111-P18 phase.no-work-evidence volta a conducao e nao escala decisao humana',()=>{
  assert.equal(quemDecide('phase.no-work-evidence'),'orquestrador');
  assert.ok(MOTIVOS_DO_ORQUESTRADOR.includes('phase.no-work-evidence'));
  assert.equal((MOTIVOS_DE_ESCALACAO_HUMANA as readonly string[]).includes('phase.no-work-evidence'),false);
});

test('RM111-P37 commit posterior ao HEAD do despacho conta pelo Git sem evento no ledger',()=>{
  const p=projetoTemporario('rm111-p37');
  try {
    const antes=headDaWorktree(p.dir)!;
    fs.writeFileSync(`${p.dir}/trabalho-rm111.txt`,'fixture\n');
    assert.equal(exec('git',['add','trabalho-rm111.txt'],p.dir).ok,true);
    assert.equal(exec('git',['commit','-m','fixture rm111'],p.dir).ok,true);
    const prova=evidenciaDeTrabalhoDaSessao([despacho()],SESSAO,{cwd:p.dir,headNoDespacho:antes});
    assert.equal(prova.trabalho,true);assert.equal(prova.git.commits.length,1);
    assert.equal(prova.fontes.at(-1)?.fonte,'git_commit');
  } finally {p.limpar();}
});

function terminalCodex(classificacao:TerminalCodex['classificacao']='fase_concluida',
    motivo:TerminalCodex['motivo']=null,respostaFinal='Concluido.'):TerminalCodex {
  return {classificacao,motivo,turnId:'turn-fixture',turnIdOrigem:'explicito',timestamp:'2026-12-04T12:00:10.000Z',
    fonte:'rollout.task_complete',tokens:new ParserCodex().estado.tokens,duracaoMs:null,...(respostaFinal?{respostaFinal}:{})};
}

const TRABALHO=()=>evidenciaDeTrabalhoDaSessao([despacho(),evento('claim_added',{fase:'GO',despacho:DESPACHO})],SESSAO);
const SEM_TRABALHO=()=>evidenciaDeTrabalhoDaSessao([despacho()],SESSAO);

test('RM111-P03 trabalho proprio e resposta final recuperam somente a confirmacao nativa ausente',()=>{
  const r=aplicarGuardaDeTrabalhoCodex(terminalCodex(),TRABALHO(),{respostaFinalPersistida:true,
    confirmacaoAusente:'terminal nativo ausente na fonte do controller',confirmacaoRecuperavel:true});
  assert.equal(r.terminal.classificacao,'fase_concluida');assert.equal(r.recuperouConfirmacao,true);
});

test('RM111-P19 compacted longa nao invalida task_complete autenticado',()=>{
  const p=new ParserCodex();
  const linha=(e:unknown)=>JSON.stringify(e)+'\n';
  const compactada=linha({type:'compacted',conteudo:'x'.repeat(LIMITE_LINHA_CODEX+1)});
  const eventos=linha({type:'event_msg',payload:{type:'task_started',turn_id:'turn-fixture'}})+compactada+
    linha({type:'event_msg',payload:{type:'agent_message',message:'Concluido.'}})+
    linha({type:'event_msg',payload:{type:'task_complete',turn_id:'turn-fixture'}});
  const terminal=p.push(eventos).at(-1)!;
  assert.equal(p.estado.invalido,false);assert.equal(terminal.classificacao,'fase_concluida');
});

test('RM111-P13 claude-bg nao aceita go.sem-mudanca sem trabalho proprio',()=>{
  const resultado=aplicarGuardaDeTrabalhoClaude({terminal:true,classificacao:'fase_concluida',motivo:null,
    fonte:'GO sem mudanca',conclusaoNativa:true,stop:null},SEM_TRABALHO());
  assert.equal(resultado.classificacao,'gate_blocked');assert.equal(resultado.motivo,'phase.no-work-evidence');
});

test('RM111-P14 grok nao aceita end_turn e provaDoOrk sem trabalho proprio',()=>{
  const resultado=aplicarGuardaDeTrabalhoGrok({terminal:true,classificacao:'fase_concluida',motivo:null,
    fonte:'end_turn',conclusaoNativa:true,diagnostico:null},SEM_TRABALHO());
  assert.equal(resultado.classificacao,'gate_blocked');assert.equal(resultado.motivo,'phase.no-work-evidence');
});

const TABELA_CODEX=[
  ['observacao incompleta','runtime.unavailable',false,false],
  ['observacao invalida','runtime.unavailable',false,false],
  ['saida diferente de zero','runtime.unavailable',false,false],
  ['terminal nativo ausente',null,true,true],
  ['status failed','runtime.unavailable',false,false],
  ['status interrupted','runtime.unavailable',false,false],
  ['status desconhecido','runtime.unavailable',false,false],
  ['terminal de outra sessao','runtime.unavailable',false,false],
  ['controller com erro','runtime.unavailable',false,false],
  ['cwd divergente','runtime.unavailable',false,false],
  ['turno do estado divergente','runtime.unavailable',false,false],
  ['fora do rollout fixado','runtime.unavailable',false,false],
  ['turn id sem proveniencia','runtime.unavailable',false,false],
  ['turno observado divergente','runtime.unavailable',false,false],
  ['close ausente',null,true,true],
  ['terminal de sucesso sem resposta','runtime.unavailable',true,false],
  ['resposta final sem trabalho','phase.no-work-evidence',true,true],
  ['compacted com task complete',null,true,true],
  ['bloqueio explicito','conducao.acao-necessaria',false,true],
] as const;

for(const [nome,motivo,alegaSucesso,resposta] of TABELA_CODEX) test(`RM111-CODEX-TABELA ${nome}`,()=>{
  const explicito=motivo==='conducao.acao-necessaria';
  const entrada=terminalCodex(alegaSucesso?'fase_concluida':'gate_blocked',
    explicito?'conducao.acao-necessaria':alegaSucesso?null:'runtime.unavailable',resposta?'Concluido.':'');
  const semTrabalho=nome==='resposta final sem trabalho';
  const recuperavel=nome==='terminal nativo ausente'||nome==='close ausente';
  const r=aplicarGuardaDeTrabalhoCodex(entrada,semTrabalho?SEM_TRABALHO():TRABALHO(),{
    respostaFinalPersistida:resposta,confirmacaoAusente:recuperavel?nome:null,confirmacaoRecuperavel:recuperavel});
  assert.equal(r.terminal.motivo,motivo,nome);
  assert.equal(r.terminal.classificacao,motivo===null?'fase_concluida':'gate_blocked',nome);
});

test('RM111-P09 claim_added recebe a identidade autenticada do despacho',()=>{
  const p=projetoTemporario('rm111-p09');
  try {
    const t=novaThread(p.carregado,{nome:'claim do despacho',modo:'auto'}).thread;
    adicionarClaimMcp(p.dir,t.id,{arquivo:'README.md',alegacao:'fixture vinculada',verificar:['true']},DESPACHO);
    const evento=lerLedger(dirThread(p.dir,t.id)).filter(e=>e.tipo==='claim_added').at(-1)!;
    assert.equal(evento.despacho,DESPACHO);
  } finally {p.limpar();}
});

test('RM111-P10 phase_artifact_written leva fase, sha256 e despacho sem recibo de adocao',()=>{
  const p=projetoTemporario('rm111-p10');
  try {
    const t=novaThread(p.carregado,{nome:'artefato do despacho',modo:'auto'}).thread;
    const r=escreverArtefatoMcp(p.dir,t.id,'goal','# Objetivo ficticio\n',null,DESPACHO);
    const evento=lerLedger(dirThread(p.dir,t.id)).filter(e=>e.tipo==='phase_artifact_written').at(-1)!;
    assert.deepEqual([evento.fase,evento.sha256,evento.despacho],[t.faseAtual,r.sha256,DESPACHO]);
    assert.equal(evento.head,undefined);assert.equal(evento.recibo,undefined);
  } finally {p.limpar();}
});

test('RM111-P11 o servidor MCP entrega o dispatchId autenticado aos dois escritores',async()=>{
  const p=projetoTemporario('rm111-p11');
  const t=novaThread(p.carregado,{nome:'transporte autenticado',modo:'auto'}).thread;
  const server=criarServidorMcp({projeto:p.dir,host:'codex',threadId:t.id,dispatchId:DESPACHO,
    permissoesFilho:'worktree'});
  const client=new Client({name:'fixture-rm111',version:'1'});const [ct,st]=InMemoryTransport.createLinkedPair();
  try {
    await server.connect(st);await client.connect(ct);
    const artefato=await client.callTool({name:'ork_artifact_write',arguments:{threadId:t.id,tipo:'goal',
      conteudo:'# Objetivo transportado\n',expectedSha256:null}});
    const claim=await client.callTool({name:'ork_claim_add',arguments:{threadId:t.id,arquivo:'README.md',
      alegacao:'transporte vinculado',verificar:['true']}});
    assert.notEqual(artefato.isError,true);assert.notEqual(claim.isError,true);
    const eventos=lerLedger(dirThread(p.dir,t.id));
    assert.equal(eventos.filter(e=>e.tipo==='phase_artifact_written').at(-1)?.despacho,DESPACHO);
    assert.equal(eventos.filter(e=>e.tipo==='claim_added').at(-1)?.despacho,DESPACHO);
  } finally {await client.close();await server.close();p.limpar();}
});

test('RM111-P12 os tres runtimes leem o HEAD do GO antes de chamar o adaptador',()=>{
  const emit=fs.readFileSync(noRepositorio('core/dist-test/src/phase.js'),'utf8');
  const leitura=emit.indexOf("['codex', 'claude-bg', 'grok'].includes(runtime)");
  const despacho=emit.indexOf('resultado = rt.despachar(pedidoAoRuntime)');
  assert.ok(leitura>=0,'lista dos runtimes observados ausente');assert.ok(despacho>leitura,'HEAD lido depois do adaptador');
  assert.match(emit,/headNoDespacho = fase === 'GO'/);assert.match(emit,/headDaWorktree\)\(cwd\)/);
});

const AGORA=Date.parse(INICIO);
function perfil(id:string,runtime:'claude-bg'|'codex'|'grok',estado:PerfilDeRuntime['estado']='ativo'):PerfilDeRuntime {
  const diretorio=runtime==='claude-bg'?{configDir:`/tmp/fixture-${id}`}:
    runtime==='codex'?{codexHome:`/tmp/fixture-${id}`}:{grokHome:`/tmp/fixture-${id}`};
  return {id,runtime,...diretorio,estado,esgotadoAte:null,ultimaFalha:null,ultimoUso:null,criadoEm:INICIO};
}
function store(...perfis:PerfilDeRuntime[]):StoreDePerfis {
  return {contrato:'ork.runtime-profiles/v1',perfis};
}
function leituras(perfis:StoreDePerfis,capaz:(runtime:string)=>boolean=()=>true,
    confiar:()=>boolean|null=()=>true):LeiturasDeProntidao {
  return {
    perfis:()=>perfis,
    capacidade:(_raiz,runtime)=>({runtime,host:null,preparado:true,capaz:capaz(runtime),
      motivo:capaz(runtime)?null:`${runtime} sem adaptador ficticio`}),
    worktree:()=>({valida:true,motivo:null}),
    confianca:()=>confiar(),
  };
}

test('RM111-P02 phase.no-work-evidence nao cria nem conta tentativa automatica',()=>{
  const p=projetoTemporario('rm111-p02');
  try {
    const t=novaThread(p.carregado,{nome:'sem retry de evidencia',modo:'auto'}).thread;
    const dir=dirThread(p.dir,t.id);
    registrar(dir,t.id,TIPOS_DE_EVENTO.gateBloqueado,{fase:'GO',gate:'phase.dispatch',motivo:'phase.no-work-evidence',
      detalhe:'fixture sem trabalho'});
    const r=executarRetry(p.carregado,t.id);
    assert.equal(POLITICA_DE_RETRY['phase.no-work-evidence'].automatica,false);
    assert.equal(r.executada,false);assert.equal(tentativasFeitas(p.dir,t.id,'GO','phase.no-work-evidence'),0);
    assert.equal(lerLedger(dir).some(e=>e.tipo===TIPOS_DE_EVENTO.retryTentado),false);
  } finally {p.limpar();}
});

test('RM111-P04 a recuperacao preserva a ordem e escolhe somente o primeiro candidato pronto',()=>{
  const p=projetoTemporario('rm111-p04');
  try {
    const t=novaThread(p.carregado,{nome:'ordem pronta',modo:'auto'}).thread;
    const a=perfil('conta-a','claude-bg'),c=perfil('conta-c','codex'),g=perfil('conta-g','grok');
    const alvo=proximoAlvo(p.dir,{runtime:'claude-bg',perfil:perfilDeDespacho(a)},[
      {runtime:'codex',model:'modelo-codex'},{runtime:'grok',model:'modelo-grok'}],
      {perfis:[],runtimesImplicitos:[]},POLITICA_PADRAO,AGORA,
      {thread:t,cwd:p.dir,leituras:leituras(store(a,c,g))});
    assert.deepEqual([alvo?.runtime,alvo?.perfil?.id,alvo?.model],['codex','conta-c','modelo-codex']);

    const b=perfil('conta-b','claude-bg'),d=perfil('conta-d','claude-bg');
    const chamados:string[]=[];let tentativas=0;
    const l=leituras(store(a,b,d));l.confianca=(_cwd,escolhido)=>escolhido.id!=='conta-a';
    const segunda=subirAEscada({carregado:p.carregado,thread:t,fase:'GO',tentativas:0,limite:3,agoraMs:AGORA,
      despacho:{promptPath:'fixture.md',promptSha256:'b'.repeat(64),runtime:'claude-bg',perfil:perfilDeDespacho(a),
        model:null,effort:null,cwd:p.dir},provaDeVida:()=>({respondeu:true,sessionId:null,detalhe:null}),prontidao:l,
      redespachar:destino=>{chamados.push(String(destino.perfil));return destino.perfil==='conta-b'
        ? {ok:false,slug:'',sessionId:null,verificada:false,motivo:'runtime.unavailable',detalhe:'mudou na segunda leitura',
          sinal:null,comando:[],dryRun:false,destinoNaoPronto:{destino,codigo:'runtime.readiness.profile-ineligible',
            motivo:'perfil deixou de estar pronto'}}
        : {ok:true,slug:'fixture',sessionId:'sessao-ficticia',verificada:true,motivo:null,detalhe:'pronto',
          sinal:null,comando:[],dryRun:false};},
      registrarTentativa:()=>{tentativas+=1;}});
    assert.deepEqual(chamados,['conta-b','conta-d']);assert.equal(tentativas,1);assert.equal(segunda.executada,true);
  } finally {p.limpar();}
});

test('RM111-P05 cada candidato nao pronto recebe um codigo publico proprio',()=>{
  const p=projetoTemporario('rm111-p05');
  try {
    const t=novaThread(p.carregado,{nome:'motivos de prontidao',modo:'auto'}).thread;
    const a=perfil('conta-a','claude-bg');
    const base={runtime:'grok',perfil:null,model:null,effort:null};
    const resultados=[
      prontidaoDoDestino(p.dir,t,{...base,perfil:'ausente'},{agoraMs:AGORA,cwd:p.dir,leituras:leituras(store())}),
      prontidaoDoDestino(p.dir,t,base,{agoraMs:AGORA,cwd:p.dir,leituras:leituras(store(),()=>false)}),
      prontidaoDoDestino(p.dir,t,base,{agoraMs:AGORA,cwd:p.dir,leituras:{...leituras(store()),
        worktree:()=>({valida:false,motivo:'worktree ficticia invalida'})}}),
      prontidaoDoDestino(p.dir,t,{runtime:'claude-bg',perfil:'conta-a',model:null,effort:null},
        {agoraMs:AGORA,cwd:p.dir,leituras:leituras(store(a),()=>true,()=>null)}),
    ];
    assert.deepEqual(resultados.map(r=>r.pronto?null:r.codigo),CODIGOS_DE_DESTINO_NAO_PRONTO);
  } finally {p.limpar();}
});

function escadaSemDestino(nome:string){
  const p=projetoTemporario(nome);
  const t=novaThread(p.carregado,{nome:'escada sem destino',modo:'auto'}).thread;
  const a=perfil('conta-a','claude-bg'),b=perfil('conta-b','claude-bg');
  let adaptador=0;
  const saida=subirAEscada({carregado:p.carregado,thread:t,fase:'GO',tentativas:0,limite:3,agoraMs:AGORA,
    despacho:{promptPath:'fixture.md',promptSha256:'a'.repeat(64),runtime:'claude-bg',perfil:perfilDeDespacho(a),
      model:'modelo-ficticio',effort:'high',cwd:p.dir},
    provaDeVida:()=>({respondeu:true,sessionId:null,detalhe:null}),
    redespachar:()=>{adaptador+=1;return {ok:true,slug:'fixture',sessionId:'sessao-ficticia',verificada:true,
      motivo:null,detalhe:'nao deveria despachar',sinal:null,comando:[],dryRun:false};},
    registrarTentativa:()=>{},prontidao:leituras(store(a,b),()=>true,()=>false)});
  return {p,t,saida,adaptador,eventos:lerLedger(dirThread(p.dir,t.id))};
}

test('RM111-P06 sem candidato pronto a recuperacao nao chama adaptador nem abre sessao',()=>{
  const c=escadaSemDestino('rm111-p06');
  try {
    assert.equal(c.adaptador,0);assert.equal(c.saida.executada,false);assert.equal(c.saida.escalada,true);
    assert.equal(c.eventos.some(e=>e.tipo===TIPOS_DE_EVENTO.faseDespachada),false);
  } finally {c.p.limpar();}
});

test('RM111-P07 sem candidato pronto o pedido lista a falta de cada candidato',()=>{
  const c=escadaSemDestino('rm111-p07');
  try {
    const exclusoes=c.eventos.filter(e=>e.candidatoExcluido===true);
    assert.deepEqual(exclusoes.map(e=>[(e.para as {perfil:string}).perfil,e.codigoProntidao,e.conta]),[
      ['conta-a','runtime.readiness.workspace-untrusted',false],
      ['conta-b','runtime.readiness.workspace-untrusted',false],
    ]);
    const gate=c.eventos.filter(e=>e.tipo===TIPOS_DE_EVENTO.gateBloqueado).at(-1)!;
    assert.match(String(gate.detalhe),/conta-a/);assert.match(String(gate.detalhe),/conta-b/);
  } finally {c.p.limpar();}
});

test('RM111-P36 proximoAlvo e troca de modelo pulam destino nao pronto e continuam',()=>{
  const p=projetoTemporario('rm111-p36');
  try {
    const t=novaThread(p.carregado,{nome:'selecao comum',modo:'auto'}).thread;
    const a=perfil('conta-a','claude-bg'),c=perfil('conta-c','codex'),g=perfil('conta-g','grok');
    const l=leituras(store(a,c,g),runtime=>runtime!=='codex');
    const op={thread:t,cwd:p.dir,leituras:l};
    const fallback=[{runtime:'codex',model:'modelo-codex'},{runtime:'grok',model:'modelo-grok'}];
    const rotacao=proximoAlvo(p.dir,{runtime:'claude-bg',perfil:perfilDeDespacho(a)},fallback,
      {perfis:[],runtimesImplicitos:[]},POLITICA_PADRAO,AGORA,op);
    const modelo=proximoDestinoDoModelo(p.dir,'claude-bg','modelo-original',fallback,
      new Set(['claude-bg|conta-a|modelo-original']),op);
    assert.deepEqual([rotacao?.runtime,modelo?.runtime],['grok','grok']);
  } finally {p.limpar();}
});

test('RM111-P20 a suite focada nao consulta runtime nem perfil real da maquina',()=>{
  const fonte=fs.readFileSync(noRepositorio('core/test/rm111-recuperacao-e-evidencia.test.ts'),'utf8');
  const imports=fonte.slice(0,fonte.indexOf('const DESPACHO='));
  assert.match(fonte,/projetoTemporario/);assert.match(fonte,/const INICIO='2026-12-04T12:00:00\.000Z'/);
  assert.doesNotMatch(imports,/node:child_process|\.\.\/src\/runtimes/);
  assert.equal(fonte.includes('process.env.'+'CLAUDE'),false);
});

function fonteDeTeste(nome:string):string {
  return fs.readFileSync(noRepositorio(`core/test/${nome}.test.ts`),'utf8').replace(/\s+/g,' ');
}

test('RM111-P21 o controller legado registra trabalho da propria sessao',()=>{
  const fonte=fonteDeTeste('session-watcher-controller');
  assert.match(fonte,/claim_added[^}]*sessionId:SID[^}]*fonte:\s*'ork sessions event'/);
});

test('RM111-P22 o watcher legado registra trabalho da propria sessao',()=>{
  const fonte=fonteDeTeste('session-watcher');
  assert.match(fonte,/claim_added[^}]*sessionId:sid[^}]*fonte:\s*'ork sessions event'/);
});

test('RM111-P23 o caso legado de perfil registra trabalho da propria sessao',()=>{
  const fonte=fonteDeTeste('sessao-perfil');
  assert.match(fonte,/claim_added[^}]*sessionId:sid[^}]*fonte:\s*'ork sessions event'/);
});

test('RM111-P24 o caso legado de autoridade registra trabalho da propria sessao',()=>{
  const fonte=fonteDeTeste('maestro-authority');
  assert.match(fonte,/claim_added[^}]*sessionId:session\.sessionId[^}]*fonte:\s*'ork sessions event'/);
});

test('RM111-P25 os caminhos phase e retry dos sensores registram trabalho proprio',()=>{
  const fonte=fonteDeTeste('phase-controller-sensors');
  assert.match(fonte,/\['phase', 'retry'\]/);assert.match(fonte,/claim_added[^}]*sessionId:r\.sessionId[^}]*fonte:\s*'ork sessions event'/);
});

test('RM111-P26 o retrato F2b inclui politica e descricao do novo motivo',()=>{
  const fixture=JSON.parse(fs.readFileSync(noRepositorio('core/test/fixtures/locale-f2b-pt-BR.json'),'utf8')) as Record<string,string>;
  const texto=Object.values(fixture).join('\n');
  assert.match(texto,/"phase\.no-work-evidence"/);assert.match(texto,/"acao": "corrigir-dirigido"/);
  assert.match(texto,/a sessao terminou sem trabalho proprio vinculado ao despacho/);
});

test('RM111-P27 o retrato F3d inclui o motivo na politica da CLI',()=>{
  const fixture=fs.readFileSync(noRepositorio('core/test/fixtures/locale-f3d-pt-BR.json'),'utf8');
  const linha='phase.no-work-evidence           corrigir-dirigido     nao';
  assert.match(fixture,new RegExp(linha.replaceAll('.','\\.')));
});

test('RM111-P28 a Torre descreve o bloqueio como falta de trabalho proprio',()=>{
  const fonte=fs.readFileSync(noRepositorio('adapters/claude-code/mods/ork-torre/hooks/frases.ts'),'utf8');
  assert.match(fonte,/'phase\.no-work-evidence': 'a sessão terminou sem trabalho próprio'/);
});

test('RM111-P29 a copia publicada da Torre preserva a frase do motivo',()=>{
  const local=fs.readFileSync(noRepositorio('adapters/claude-code/mods/ork-torre/hooks/frases.ts'),'utf8');
  const publicada=fs.readFileSync(noRepositorio('marketplaces/claude-code/mods/ork-torre/hooks/frases.ts'),'utf8');
  const frase="'phase.no-work-evidence': 'a sessão terminou sem trabalho próprio'";
  assert.ok(local.includes(frase));assert.ok(publicada.includes(frase));
});

test('RM111-P30 a especificacao enumera exatamente M01 a M37 na mesma ordem',()=>{
  const spec=JSON.parse(fs.readFileSync(noRepositorio('core/test/mutantes/rm111-recuperacao.json'),'utf8')) as {mutantes:Array<{id:string}>};
  const esperados=Array.from({length:37},(_,i)=>`M${String(i+1).padStart(2,'0')}`);
  assert.deepEqual(spec.mutantes.map(m=>m.id),esperados);
});

test('RM111-P31 a referencia pt-BR explica evidencia propria com exemplo ficticio',()=>{
  const texto=fs.readFileSync(noRepositorio('docs/referencia/cli.md'),'utf8');
  assert.match(texto,/Conclusão de fase com evidência própria/);
  for(const termo of ['trabalhoDaSessao','confirmacaoRecuperada','phase.no-work-evidence','despacho-ficticio'])
    assert.match(texto,new RegExp(termo));
});

test('RM111-P32 a referencia em ingles preserva o contrato de prontidao',()=>{
  const texto=fs.readFileSync(noRepositorio('docs/referencia/cli.en.md'),'utf8');
  assert.match(texto,/Recovery destination readiness/);
  for(const codigo of CODIGOS_DE_DESTINO_NAO_PRONTO) assert.match(texto,new RegExp(codigo.replaceAll('.','\\.')));
  assert.match(texto,/fictional-profile-a/);assert.match(texto,/conta: false/);
});

test('RM111-P35 a candidata registra evidencia e prontidao sem afirmar release',()=>{
  const changelog=fs.readFileSync(noRepositorio('CHANGELOG.md'),'utf8');
  const recortar=(titulo:string)=>{const inicio=changelog.indexOf(titulo);
    const fim=changelog.indexOf('\n## ',inicio+titulo.length);
    return inicio<0?'':changelog.slice(inicio,fim<0?changelog.length:fim);};
  const secoes=[recortar('## Não publicado'),recortar('## [0.6.20] - 2026-12-04')];
  const itens=secoes.flatMap(secao=>secao.split('\n').filter(linha=>linha.startsWith('- ')&&linha.includes('RM-111')));
  assert.equal(itens.length,1);
  const publicacao=secoes.find(secao=>secao.split('\n').some(linha=>linha.startsWith('- ')&&linha.includes('RM-111')))??'';
  assert.match(publicacao,/phase\.no-work-evidence/);assert.match(publicacao,/nenhum candidato está pronto/);
  assert.doesNotMatch(publicacao,/lançad[ao]/i);
});

test('RM111-P33 a pagina do roadmap separa entrega atual de consentimento futuro',()=>{
  const texto=fs.readFileSync(noRepositorio('docs/roadmap/RM-111-conclusao-com-evidencia-e-recuperacao-com-perfil-pronto.md'),'utf8');
  assert.match(texto,/^id: RM-111$/m);assert.match(texto,/thread: ork-rm111recuper/);
  assert.match(texto,/Item futuro: consentimento por perfil/);assert.match(texto,/alvo 0\.6\.22/);
  assert.match(texto,/não é implementado, habilitado nem inferido nesta entrega/);
});

test('RM111-P34 o indice gerado inclui a pagina RM-111',()=>{
  const texto=fs.readFileSync(noRepositorio('docs/roadmap/README.md'),'utf8');
  assert.match(texto,/\[RM-111\]\(RM-111-conclusao-com-evidencia-e-recuperacao-com-perfil-pronto\.md\)/);
});
