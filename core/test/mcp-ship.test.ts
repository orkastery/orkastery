/** Apenas bare local físico; nenhuma chamada GitHub/modelo. VERIFY usa sandbox oficial. */
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {ajustarManifesto,projetoTemporario,dirTemporario,commitar} from './apoio';
import {novaThread,dirThread,gravarThread} from '../src/thread';
import {adicionarClaim} from '../src/claims';
import {lerLedger,registrar} from '../src/ledger';
import {adquirirRegiao,lerLease,liberar,caminhoLease} from '../src/leases';
import {exec} from '../src/util';
import {criarPerfilShipMcp,shipMcp,PedidoShipMcp,PerfilShipMcp} from '../src/mcp-ship';
import { semCodexSandbox } from './ambiente-de-teste';
import { spawn } from 'node:child_process';
import { kernelDisponivel } from '../src/fila-pesada';
import { raizDoEstado } from '../src/estado-thread';
import { writeReport } from '../src/security-scan/report';
import type { Category } from '../src/security-scan/types';
import { verificar } from '../src/verify';
import { abrirPedidoGate, assinaturaDaResposta, responderGate, registrarPedidoHitl } from '../src/hitl-gates';
import { ehV2 } from '../src/hitl-contract';
async function fixture(fn:(f:{raiz:string;wt:string;remoto:string;id:string;pedido:PedidoShipMcp;git:(args:string[],cwd?:string)=>string})=>Promise<void>) {
  const home=dirTemporario('mcp-ship-home'),antes=process.env.HOME,xdg=process.env.XDG_CONFIG_HOME;
  process.env.HOME=home;process.env.XDG_CONFIG_HOME=path.join(home,'xdg');const p=projetoTemporario('mcp-ship',true);
  try {
    const t=novaThread(p.carregado,{nome:'SHIP delimitado',modo:'auto',criarWorktree:true}).thread,wt=t.worktree!;
    const sha=commitar(wt,'entrega.md','entrega da fixture','entrega');
    adicionarClaim(p.dir,t.id,{arquivo:'entrega.md',alegacao:'entrega da fixture',fase:'PLAN',verificar:['test -f entrega.md']});
    const git=(args:string[],cwd=p.dir)=>{const r=exec('/usr/bin/git',args,cwd);assert.equal(r.ok,true,r.stderr);return r.stdout;};
    await fn({raiz:p.dir,wt,remoto:p.remoto!,id:t.id,pedido:{threadId:t.id,expectedSource:sha,expectedDestination:git(['rev-parse','main']).trim()},git});
  } finally {p.limpar();if(antes===undefined)delete process.env.HOME;else process.env.HOME=antes;
    if(xdg===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=xdg;fs.rmSync(home,{recursive:true,force:true});}
}

test('RM119-GITPASSIVE: perfil de SHIP aceita metadados resolvidos e recusa subchaves ativas', async () => fixture(async f => {
  for (const chave of ['remote.origin.gh-resolved', 'remote.origin.glab-resolved-head'])
    f.git(['config', chave, `valor-${chave}`]);
  assert.doesNotThrow(() => criarPerfilShipMcp(f.raiz, 'bare-local'));
  for (const chave of ['remote.origin.uploadpack', 'remote.origin.receivepack', 'remote.origin.pushurl']) {
    f.git(['config', chave, 'INERTE_NAO_EXECUTAR']);
    assert.throws(() => criarPerfilShipMcp(f.raiz, 'bare-local'), /mcp\.ship\.config\.unsupported/);
    f.git(['config', '--unset-all', chave]);
  }
}));

test('SHIP MCP: API integral verifica em sandbox, mergeia e prova push no bare fixado', { skip: semCodexSandbox() },async()=>fixture(async f=>{
  const perfil=criarPerfilShipMcp(f.raiz,'bare-local');const r=await shipMcp(perfil,f.pedido);
  assert.equal(r.ok,true,r.erro??r.resultado?.detalhe);assert.equal(r.resultado!.pushVerificado,true);
  const remoto=f.git(['ls-remote','origin','refs/heads/main']).trim().split(/\s/)[0];assert.equal(remoto,r.resultado!.mergeSha);
  assert.equal(lerLedger(dirThread(f.raiz,f.id)).filter(e=>e.tipo==='ship_done').length,1);
  for(const nome of ['main-tree',`worktree-write:${f.id}`,`path:.orkastery/threads/${f.id}`])assert.equal(lerLease(f.raiz,nome),null);
  const replay=await shipMcp(perfil,f.pedido);assert.equal(replay.ok,false);
}));

test('SHIP MCP: worker real em exigir consulta a porta da fabrica e recusa sem prova', { skip: semCodexSandbox() },async()=>fixture(async f=>{
  const arquivo=path.join(f.raiz,'orkastery.yaml'),texto=fs.readFileSync(arquivo,'utf8').replace('  context: ork-verify\n',
    '  context: ork-verify\n  politica_recibo: exigir\n  fabrica:\n    github_app_id: 731\n');
  commitar(f.raiz,'orkastery.yaml',texto,'configura fabrica no destino');
  f.git(['push','origin','main']);
  const pedido={...f.pedido,expectedDestination:f.git(['rev-parse','main']).trim()};
  const destino=pedido.expectedDestination,r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),pedido);
  assert.equal(r.ok,false);
  assert.equal(r.resultado?.motivo,'ci.failed',r.erro??r.resultado?.detalhe);
  assert.match(r.resultado?.detalhe??'',/ci\.fabrica\.prova-ausente/);
  assert.equal(f.git(['rev-parse','main']).trim(),destino);
  assert.equal(lerLedger(dirThread(f.raiz,f.id)).some(e=>e.tipo==='ship_done'),false);
}));

const CHAVE_MCP_SCAN='chave-simulada-mcp-ship-scan-000';
const OUTRA_CHAVE_MCP_SCAN='outra-chave-simulada-mcp-ship-scan';
async function cenarioMcpScan(cenario: 'controle' | 'b-antiga-depois-a' | 'b-antiga-com-pedido-novo-aberto' |
  'categorias-a-menos' | 'outro-sha' | 'sem-recibo' | 'recibo-forjado' | 'verificador-de-outra-chave' |
  'b-vencida-por-achado' | 'b-vencida-por-verde' | 'b-vencida-por-evidencia' | 'pedido-aberto-contexto-anterior') {
  const home=dirTemporario('mcp-ship-scan-home'),antes=process.env.HOME,xdg=process.env.XDG_CONFIG_HOME;
  const chaves=['ORK_HITL_INGRESS_KEY','ORK_HITL_TELEGRAM_USERS','ORK_HITL_TELEGRAM_CHATS'] as const;
  const valores=chaves.map(chave=>process.env[chave]);
  process.env.HOME=home;process.env.XDG_CONFIG_HOME=path.join(home,'xdg');
  process.env.ORK_HITL_INGRESS_KEY=CHAVE_MCP_SCAN;
  process.env.ORK_HITL_TELEGRAM_USERS='42';process.env.ORK_HITL_TELEGRAM_CHATS='-7';
  const p=projetoTemporario('mcp-ship-scan',true);
  try {
    ajustarManifesto(p,'  # test: nao detectado','  test: "true"\n  security_scan: "false"');
    commitar(p.dir,'orkastery.yaml',fs.readFileSync(path.join(p.dir,'orkastery.yaml'),'utf8'),'configura scan da fixture');
    assert.equal(exec('git',['push','-q','origin','main'],p.dir).ok,true);
    const t=novaThread(p.carregado,{nome:'SHIP MCP scan',modo:'auto',criarWorktree:true}).thread,wt=t.worktree!;
    let sha=commitar(wt,'entrega.md','entrega da fixture','entrega com scan');
    adicionarClaim(p.dir,t.id,{arquivo:'entrega.md',alegacao:'entrega da fixture',fase:'PLAN',verificar:['test -f entrega.md']});
    const zeros={critical:0,high:0,medium:0,low:0,info:0},gravar=(categorias:Category[])=>
      writeReport(raizDoEstado(p.dir),{schema:'ork.security-scan/v1',base:sha,head:sha,generatedAt:'2099-11-25T00:00:00.000Z',
        stacks:['js'],excluded:[],findings:[],tools:categorias.map((category,i)=>({name:['npm-audit','trivy','semgrep'][i],category,
          version:'1',executor:null,state:'unavailable' as const,reason:'docker-missing',
          counts:{new:{...zeros},existing:{...zeros},dismissed:{...zeros}}}))});
    gravar(cenario==='categorias-a-menos'?['dependency','iac','sast']:['sast']);
    assert.deepEqual(verificar(p.carregado,t.id).motivos,['security.scan-unscanned']);
    const quando=new Date().toISOString();let pedido=abrirPedidoGate(p.dir,t.id,'security.scan-unscanned',quando);
    if(cenario==='pedido-aberto-contexto-anterior'){
      const anterior=pedido;gravarThread(p.dir,{...t,faseAtual:'CHECK'});
      registrar(dirThread(p.dir,t.id),t.id,'phase_dispatch',{fase:'CHECK',sessionId:'sessao-check-atual',runtime:'claude-bg'});
      assert.deepEqual(verificar(p.carregado,t.id).motivos,['security.scan-unscanned']);
      pedido=abrirPedidoGate(p.dir,t.id,'security.scan-unscanned',quando);assert.notEqual(pedido.id,anterior.id);
    }
    const base={resposta:'b',origem:'telegram' as const,por:'telegram:42',mensagem:'telegram:-7:mcp-scan-b',recebidoEm:quando};
    if(cenario==='sem-recibo'||cenario==='recibo-forjado'){
      registrar(dirThread(p.dir,t.id),t.id,'human_gate',{pedidoId:pedido.id,fase:pedido.fase,origem:'telegram',source:'human',
        autorizadoPor:'telegram:42',mensagem:`telegram:-7:mcp-${cenario}`,recebidoEm:quando,
        sobre:'escalacao:security.scan-unscanned',estado:'aguardando',opcao:2,
        ...(cenario==='recibo-forjado'?{recibo:'a'.repeat(64)}:{})});
    }else{
      if(cenario==='verificador-de-outra-chave')process.env.ORK_HITL_INGRESS_KEY=OUTRA_CHAVE_MCP_SCAN;
      responderGate(p.dir,t.id,pedido.id,{...base,prova:assinaturaDaResposta(t.id,pedido.id,base,process.env.ORK_HITL_INGRESS_KEY!)},quando);
      process.env.ORK_HITL_INGRESS_KEY=CHAVE_MCP_SCAN;
    }
    if(cenario==='categorias-a-menos')gravar(['dependency']);
    if(cenario==='outro-sha'){sha=commitar(wt,'outra.md','outra candidata','outra candidata com scan');gravar(['sast']);}
    if(cenario==='b-antiga-depois-a'||cenario==='b-antiga-com-pedido-novo-aberto'){
      assert.ok(ehV2(pedido)&&pedido.classe==='pergunta');
      const p2=registrarPedidoHitl(p.dir,{...pedido,id:randomUUID(),codigo:'Y8X7',
        criadoEm:new Date(Date.parse(pedido.criadoEm)+1).toISOString(),prazo:new Date(Date.parse(pedido.prazo)+1).toISOString()});
      if(cenario==='b-antiga-depois-a'){
        const em=new Date(Date.parse(quando)+1).toISOString(),a={resposta:'a',origem:'telegram' as const,por:'telegram:42',
          mensagem:'telegram:-7:mcp-scan-a',recebidoEm:em};
        responderGate(p.dir,t.id,p2.id,{...a,prova:assinaturaDaResposta(t.id,p2.id,a,process.env.ORK_HITL_INGRESS_KEY!)},em);
      }
    }
    if(cenario==='b-vencida-por-achado'||cenario==='b-vencida-por-verde')registrar(dirThread(p.dir,t.id),t.id,'verify_run',{
      motivos:cenario==='b-vencida-por-achado'?['verify.regression']:[],
      veredito:cenario==='b-vencida-por-achado'?'reprovado':'verdade sustentada'});
    if(cenario==='b-vencida-por-evidencia'){
      registrar(dirThread(p.dir,t.id),t.id,'verify_run',{motivos:['security.scan-unscanned'],veredito:'reprovado'});
      registrar(dirThread(p.dir,t.id),t.id,'gate_blocked',{gate:'verify',motivo:'security.scan-unscanned',
        detalhe:'security_scan sem cobertura: comando `scan`; categorias: sast, secret',evidencia:`reexecucao no HEAD ${sha}`,fase:t.faseAtual});
      registrar(dirThread(p.dir,t.id),t.id,'verify_run',{motivos:['security.scan-unscanned'],veredito:'reprovado'});
      registrar(dirThread(p.dir,t.id),t.id,'gate_blocked',{gate:'verify',motivo:'security.scan-unscanned',
        detalhe:'security_scan sem cobertura: comando `scan`; categorias: sast',evidencia:`reexecucao no HEAD ${sha}`,fase:t.faseAtual});
    }
    const destino=exec('git',['rev-parse','main'],p.dir).stdout.trim();
    const r=await shipMcp(criarPerfilShipMcp(p.dir,'bare-local'),{threadId:t.id,expectedSource:sha,expectedDestination:destino});
    if(cenario==='controle'||cenario==='pedido-aberto-contexto-anterior'){
      assert.equal(r.ok,true,r.erro??r.resultado?.detalhe);assert.equal(r.resultado?.pushVerificado,true);
      const autorizado=lerLedger(dirThread(p.dir,t.id)).find(e=>e.tipo==='ship_unscanned_authorized')!;
      assert.equal(autorizado.por,'telegram:42');assert.equal(autorizado.pedidoId,pedido.id);assert.equal(autorizado.origem,'resposta-b');
    }else{
      assert.equal(r.ok,false);assert.equal(r.resultado?.motivo,'human.pending');
      assert.equal(lerLedger(dirThread(p.dir,t.id)).some(e=>e.tipo==='ship_unscanned_authorized'),false);
    }
  } finally {
    p.limpar();if(antes===undefined)delete process.env.HOME;else process.env.HOME=antes;
    if(xdg===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=xdg;
    chaves.forEach((chave,i)=>valores[i]===undefined?delete process.env[chave]:process.env[chave]=valores[i]);
    fs.rmSync(home,{recursive:true,force:true});
  }
}

test('SHIP MCP: resposta b autenticada autoriza a candidata sem argumento adicional', { skip: semCodexSandbox() },
  async () => cenarioMcpScan('controle'));

test('SHIP MCP: pedido aberto de contexto anterior dá lugar à resposta b do contexto atual', { skip: semCodexSandbox() },
  async () => cenarioMcpScan('pedido-aberto-contexto-anterior'));

for(const cenario of ['b-antiga-depois-a','b-antiga-com-pedido-novo-aberto','categorias-a-menos','outro-sha',
  'sem-recibo','recibo-forjado','verificador-de-outra-chave','b-vencida-por-achado','b-vencida-por-verde',
  'b-vencida-por-evidencia'] as const){
  test(`SHIP MCP recusa resposta b que não corresponde ao pedido atual: ${cenario}`, { skip: semCodexSandbox() },
    async()=>cenarioMcpScan(cenario));
}

test('SHIP MCP: capacidade não fabricável, argumentos fechados e cancelamento prévio sem efeito',async()=>fixture(async f=>{
  await assert.rejects(shipMcp({transporte:'bare-local',destino:'main'} as PerfilShipMcp,f.pedido),/profile.invalid/);
  const perfil=criarPerfilShipMcp(f.raiz,'bare-local');
  await assert.rejects(shipMcp(perfil,{...f.pedido,remoto:'evil'} as PedidoShipMcp),/request.invalid/);
  const c=new AbortController();c.abort();assert.equal((await shipMcp(perfil,f.pedido,c.signal)).ok,false);
  assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
}));

for(const chave of ['core.sshCommand','remote.origin.pushurl','url.ext::evil.insteadOf']) {
  test(`SHIP MCP: transporte ${chave} recusado antes da rede`,async()=>fixture(async f=>{
    f.git(['config',chave,'INERTE_NAO_EXECUTAR']);assert.throws(()=>criarPerfilShipMcp(f.raiz,'bare-local'),/mcp.ship./);
    assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  }));
}

test('SHIP MCP: URL alterada após startup recusa sem merge',async()=>fixture(async f=>{
  const perfil=criarPerfilShipMcp(f.raiz,'bare-local');f.git(['remote','set-url','origin','https://github.com/owner/repo.git']);
  const r=await shipMcp(perfil,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/transport.changed/);
  assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  assert.throws(()=>criarPerfilShipMcp(f.raiz),/transport.unsupported/);
}));

for(const remoto of [false,true]) {
  test(`SHIP MCP: hook ${remoto?'remoto':'local'} preservado e recusado sem efeito`,async()=>fixture(async f=>{
    const sentinela=path.join(f.raiz,'hook-executado'),hook=path.join(remoto?f.remoto:path.join(f.raiz,'.git'),'hooks',remoto?'pre-receive':'pre-merge-commit');
    const body=`#!/bin/sh\ntouch '${sentinela}'\n`;fs.writeFileSync(hook,body,{mode:0o700});
    if(remoto)assert.throws(()=>criarPerfilShipMcp(f.raiz,'bare-local'),/hooks/);
    else {const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/hooks/);}
    assert.equal(fs.readFileSync(hook,'utf8'),body);assert.equal(fs.existsSync(sentinela),false);
    assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  }));
}

test('SHIP MCP: atributos entrantes divergentes recusados antes de merge/filtro',async()=>fixture(async f=>{
  const sentinel=path.join(f.raiz,'filtro-executado');
  // Definição depois do commit de fixture: preparação não executa driver.
  f.pedido.expectedSource=commitar(f.wt,'.gitattributes','*.md filter=fixture\n','atributos entrantes');
  f.git(['config','filter.fixture.clean',`touch '${sentinel}'; cat`]);f.git(['config','filter.fixture.smudge',`touch '${sentinel}'; cat`]);
  const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/attributes|filtro efetivo/);
  assert.equal(fs.existsSync(sentinel),false);assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
}));

test('SHIP MCP: mutação de atributos durante VERIFY é recusada antes do merge',async()=>fixture(async f=>{
  f.git(['config','filter.fixture.clean','COMANDO_NAO_EXECUTAR']);
  adicionarClaim(f.raiz,f.id,{arquivo:'entrega.md',alegacao:'contraprova pós verify',fase:'GO',verificar:[`printf '* filter=fixture\\n' > .gitattributes`]});
  const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);assert.equal(r.ok,false);
  assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  assert.equal(lerLedger(dirThread(f.raiz,f.id)).some(e=>e.tipo==='ship_done'),false);
}));

for(const tipo of ['existente','corrompida']) {
  test(`SHIP MCP: main-tree ${tipo} preservada`,async()=>fixture(async f=>{
    const perfil=criarPerfilShipMcp(f.raiz,'bare-local');
    if(tipo==='existente')assert.equal(adquirirRegiao(f.raiz,'main-tree',{thread:f.id,motivo:'anterior',ttlMs:120000}).ok,true);
    else {fs.mkdirSync(path.dirname(caminhoLease(f.raiz,'main-tree')),{recursive:true});fs.writeFileSync(caminhoLease(f.raiz,'main-tree'),'CORROMPIDA');}
    const antes=fs.readFileSync(caminhoLease(f.raiz,'main-tree'));
    try {const r=await shipMcp(perfil,f.pedido);assert.equal(r.ok,false);assert.deepEqual(fs.readFileSync(caminhoLease(f.raiz,'main-tree')),antes);}
    finally {if(tipo==='existente')liberar(f.raiz,'main-tree',f.id);}
  }));
}


test('SHIP MCP: cancelar VERIFY encerra descendentes e não deixa temporários', { skip: semCodexSandbox() },async()=>fixture(async f=>{
  const temporario=dirTemporario('mcp-ship-cancelado-temporario'),anterior=process.env.TMPDIR;
  process.env.TMPDIR=temporario;
  try {
    adicionarClaim(f.raiz,f.id,{arquivo:'entrega.md',alegacao:'contraprova de cleanup',fase:'GO',verificar:[
      'printf \'%s\\n\' "$TMPDIR" > tmpdir-worker-fixture; echo $$ > pid-fixture; while :; do date +%s%N > heartbeat-fixture; sleep .05; done'
    ]});
    const entradasAntes=fs.readdirSync(temporario).sort();
    const c=new AbortController(),run=shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido,c.signal);
    const file=path.join(f.wt,'heartbeat-fixture'),inicio=Date.now();
    while(!fs.existsSync(file) && Date.now()-inicio<20000)await new Promise(r=>setTimeout(r,25));
    const iniciou=fs.existsSync(file);c.abort();const r=await run;
    assert.equal(iniciou,true,'o comando sandbox deve iniciar para exercitar cleanup');assert.equal(r.ok,false);
    const antes=fs.readFileSync(file,'utf8');await new Promise(r=>setTimeout(r,200));assert.equal(fs.readFileSync(file,'utf8'),antes);
    assert.equal(r.cleanupConfirmado,true,'subreaper deve confirmar ausência de descendentes; PID interno não é PID do host');
    assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
    const tmpdirDoWorker=path.resolve(fs.readFileSync(path.join(f.wt,'tmpdir-worker-fixture'),'utf8').trim());
    const relativo=path.relative(path.resolve(temporario),tmpdirDoWorker);
    assert.equal(relativo==='..'||relativo.startsWith(`..${path.sep}`)||path.isAbsolute(relativo),false,
      'o TMPDIR observado no worker deve ficar dentro da raiz comparada pela prova');
    assert.deepEqual(fs.readdirSync(temporario).sort(),entradasAntes);
  } finally {
    if(anterior===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=anterior;
    fs.rmSync(temporario,{recursive:true,force:true});
  }
}));

test('SHIP MCP: sem identidade controla consumidor local por spawn e close',
  {skip:semCodexSandbox()||process.env.ORK_TESTE_IDENTIDADE_PROCESSO_INDISPONIVEL!=='1'},async()=>fixture(async f=>{
  const temporario=dirTemporario('mcp-ship-local-temporario'),anterior=process.env.TMPDIR;
  process.env.TMPDIR=temporario;const c=new AbortController();let run:ReturnType<typeof shipMcp>|null=null;
  try {
    adicionarClaim(f.raiz,f.id,{arquivo:'entrega.md',alegacao:'contraprova do consumidor local',fase:'GO',verificar:[
      'echo $$ > pid-fixture; while :; do date +%s%N > heartbeat-fixture; sleep .05; done'
    ]});
    const entradasAntes=fs.readdirSync(temporario).sort();run=shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido,c.signal);
    const file=path.join(f.wt,'heartbeat-fixture'),inicio=Date.now();
    while(!fs.existsSync(file)&&Date.now()-inicio<20000)await new Promise(r=>setTimeout(r,25));
    assert.equal(fs.existsSync(file),true,'o evento spawn deve solicitar o worker no fallback local');
    assert.equal(fs.readdirSync(temporario).filter(n=>n.startsWith('ork-mcp-ship-worker-')).length,1);
    assert.deepEqual(fs.readdirSync(temporario).filter(n=>/^\.ork-temporario-.+\.json$/.test(n)),[]);
    c.abort();const r=await run;assert.equal(r.ok,false);assert.equal(r.cleanupConfirmado,true);
    const antes=fs.readFileSync(file,'utf8');await new Promise(resolve=>setTimeout(resolve,200));
    assert.equal(fs.readFileSync(file,'utf8'),antes,'o evento close deve confirmar o término do consumidor local');
    assert.deepEqual(fs.readdirSync(temporario).sort(),entradasAntes);
  } finally {
    c.abort();if(run)await run;
    if(anterior===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=anterior;
    fs.rmSync(temporario,{recursive:true,force:true});
  }
}));

test('SHIP MCP: cancelar antes do worker fecha o temporário supervisionado',async()=>fixture(async f=>{
  const temporario=dirTemporario('mcp-ship-sem-worker-temporario'),anterior=process.env.TMPDIR;
  process.env.TMPDIR=temporario;
  try {
    const c=new AbortController(),run=shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido,c.signal);
    c.abort();const r=await run;
    assert.equal(r.ok,false);
    assert.deepEqual(fs.readdirSync(temporario),[]);
  } finally {
    if(anterior===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=anterior;
    fs.rmSync(temporario,{recursive:true,force:true});
  }
}));


for(const alvo of ['fonte','destino','verify']) {
  test(`SHIP MCP: tracked dirty em ${alvo} recusa antes de merge/push`, { skip: alvo==='verify' && semCodexSandbox() },async()=>fixture(async f=>{
    if(alvo==='verify')adicionarClaim(f.raiz,f.id,{arquivo:'entrega.md',alegacao:'contraprova de HEAD/conteudo',fase:'GO',verificar:['printf alterado >> entrega.md']});
    else fs.appendFileSync(path.join(alvo==='fonte'?f.wt:f.raiz,alvo==='fonte'?'entrega.md':'README.md'),'alterado');
    const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);assert.equal(r.ok,false);
    assert.match(r.erro??r.resultado?.detalhe??'',/tracked.dirty/);
    assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
    assert.equal(f.git(['ls-remote','origin','refs/heads/main']).trim().split(/\s/)[0],f.pedido.expectedDestination);
    assert.equal(lerLedger(dirThread(f.raiz,f.id)).some(e=>e.tipo==='ship_done'),false);
  }));
}


test('SHIP MCP: gitlink entrante recusa antes de diff/checkout/merge',async()=>fixture(async f=>{
  f.git(['update-index','--add','--cacheinfo','160000,'+f.pedido.expectedSource+',submodulo'],f.wt);
  f.git(['commit','-m','gitlink da contraprova'],f.wt);f.pedido.expectedSource=f.git(['rev-parse','HEAD'],f.wt).trim();
  const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/gitlink/);
  assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  assert.equal(f.git(['ls-remote','origin','refs/heads/main']).trim().split(/\s/)[0],f.pedido.expectedDestination);
}));


for(const depois of [false,true]) {
  test(`SHIP MCP: duas URLs origin ${depois?'após startup':'no startup'} recusadas sem tocar bares`,async()=>fixture(async f=>{
    const segundo=dirTemporario('mcp-ship-origin-segundo');
    try {
      f.git(['init','--bare','-b','main',segundo]);
      f.git(['push',segundo,'refs/heads/main:refs/heads/main']);
      const antes1=f.git(['rev-parse','refs/heads/main'],f.remoto).trim();
      const antes2=f.git(['rev-parse','refs/heads/main'],segundo).trim();
      const perfil=depois?criarPerfilShipMcp(f.raiz,'bare-local'):null;
      f.git(['config','--add','remote.origin.url',segundo]);
      const config=fs.readFileSync(path.join(f.raiz,'.git/config'));
      if(perfil) {
        const r=await shipMcp(perfil,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/transport.urls/);
      } else assert.throws(()=>criarPerfilShipMcp(f.raiz,'bare-local'),/transport.urls/);
      assert.equal(f.git(['rev-parse','refs/heads/main'],f.remoto).trim(),antes1);
      assert.equal(f.git(['rev-parse','refs/heads/main'],segundo).trim(),antes2);
      assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
      assert.deepEqual(fs.readFileSync(path.join(f.raiz,'.git/config')),config);
      assert.equal(lerLedger(dirThread(f.raiz,f.id)).some(e=>e.tipo==='ship_done'),false);
    } finally {fs.rmSync(segundo,{recursive:true,force:true});}
  }));
}

// RM-058 N2 (B1 do CHECK da ork-rm058n2): com a fila de recursos pesados ocupada, o worker espera só o que cabe no
// prazo dele e recusa tipado; o finally roda e as leases voltam, em vez de o supervisor matar o worker esperando.
test('SHIP MCP: fila pesada ocupada recusa dentro do prazo do worker e devolve as leases', { skip: !kernelDisponivel() },async()=>fixture(async f=>{
  const pronto=path.join(f.raiz,'.pronto-fila'),modulo=path.resolve(__dirname,'../src/fila-pesada');
  const dono=spawn(process.execPath,['-e',`
    const fs=require('node:fs');const {comRecursoPesado}=require(${JSON.stringify(modulo)});
    comRecursoPesado(${JSON.stringify(f.raiz)},{artefato:${JSON.stringify(path.join(f.raiz,'outra-worktree'))},operacao:'verify',
      thread:'ork-outra',slots:1,esperarMs:60000},()=>{fs.writeFileSync(${JSON.stringify(pronto)},'ok');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,120000);});
  `],{stdio:'ignore'});
  try {
    const fim=Date.now()+20000;while(!fs.existsSync(pronto)){if(Date.now()>fim)assert.fail('o dono não pegou a vez');await new Promise(r=>setTimeout(r,25));}
    const inicio=Date.now();const r=await shipMcp(criarPerfilShipMcp(f.raiz,'bare-local'),f.pedido);const levou=Date.now()-inicio;
    assert.equal(r.ok,false);assert.match(r.erro??'',/^fila-pesada\.ocupada: .*Quem ocupa: verify da thread ork-outra/s);
    assert.ok(levou<60000,`levou ${levou} ms`);
    // O worker pede à fila o menor entre 20 s e o que sobra do prazo dele; o padrão da biblioteca seria 30 s.
    const esperou=Number(/esperou (\d+) s/.exec(r.erro??'')?.[1]);assert.ok(esperou>=19 && esperou<=25,`esperou ${esperou} s`);
    for(const nome of ['main-tree',`worktree-write:${f.id}`,`path:.orkastery/threads/${f.id}`])assert.equal(lerLease(f.raiz,nome),null);
    assert.equal(lerLedger(dirThread(f.raiz,f.id)).some(e=>e.tipo==='verify_run'),false);
    assert.equal(f.git(['rev-parse','main']).trim(),f.pedido.expectedDestination);
  } finally {if(dono.exitCode===null && dono.signalCode===null){dono.kill('SIGKILL');await new Promise(r=>dono.once('exit',r));}}
}));
