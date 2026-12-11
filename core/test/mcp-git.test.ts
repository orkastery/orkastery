/** Git real em fixtures locais; nenhum modelo, push ou configuração global. */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { projetoTemporario, isolarConfiguracaoGlobalDoGit } from './apoio';
import { novaThread, gravarThread, dirThread } from '../src/thread';
import { adicionarClaim } from '../src/claims';
import { auditarEstado, comEstadoParaGit } from '../src/estado-thread';
import { adquirirRegiao, lerLease, liberar } from '../src/leases';
import { exec } from '../src/util';
import { lerLedger } from '../src/ledger';
import { ambienteGitMcp, commitMcp, configuracaoPassivaGitMcp, PedidoCommitMcp, estadoGitMcp } from '../src/mcp-git';

isolarConfiguracaoGlobalDoGit('mcp-git');

test('Git MCP: ambiente mínimo elimina overrides Git do ingresso',()=>{
  const env=ambienteGitMcp({HOME:'/fixture',USER:'teste',GIT_PAGER:'cat',GIT_DIR:'/fora',
    GIT_WORK_TREE:'/fora',GIT_CONFIG_COUNT:'1',GIT_SSH_COMMAND:'COMANDO_NAO_EXECUTAR'});
  assert.equal(env.HOME,'/fixture');assert.equal(env.USER,'teste');
  assert.deepEqual(Object.keys(env).filter(chave=>chave.startsWith('GIT_')),[]);
});

test('RM119-GITPASSIVE: status e commit aceitam metadados resolvidos com os limites de remote url', async () => fixture(async f => {
  const chaves = ['remote.origin.gh-resolved', 'remote.origin.glab-resolved-head'] as const;
  for (const chave of chaves) f.git(['config', chave, `valor-${chave}`]);
  const antes = fs.readFileSync(path.join(f.raiz, '.git/config'));
  assert.equal(estadoGitMcp(f.raiz, f.id).source.head, f.pedido.expectedHead);
  const commit = await commitMcp(f.raiz, f.pedido);
  assert.equal(commit.ok, true, commit.erro ?? '');
  assert.deepEqual(fs.readFileSync(path.join(f.raiz, '.git/config')), antes);
  for (const chave of chaves) {
    assert.equal(configuracaoPassivaGitMcp(chave, 'a'.repeat(2048)), true);
    assert.equal(configuracaoPassivaGitMcp(chave, 'a'.repeat(2049)), false);
    for (let codigo = 0; codigo <= 0x1f; codigo++)
      assert.equal(configuracaoPassivaGitMcp(chave, `valor${String.fromCharCode(codigo)}`), false, `${chave} U+${codigo.toString(16)}`);
  }
  assert.equal(configuracaoPassivaGitMcp('remote.nome-valido_1.gh-resolved', 'valor'), true);
}));

test('RM119-GITACTIVE: subchaves remotas ativas continuam recusadas antes de qualquer efeito', async () => {
  for (const chave of ['remote.origin.uploadpack', 'remote.origin.receivepack', 'remote.origin.pushurl']) {
    await fixture(async f => {
      f.git(['config', chave, 'COMANDO_OU_TRANSPORTE_NAO_EXECUTAR']);
      assert.throws(() => estadoGitMcp(f.raiz, f.id), /configuracao preservada/);
      const commit = await commitMcp(f.raiz, f.pedido);
      assert.equal(commit.ok, false);
      assert.match(commit.erro ?? '', /configuracao preservada/);
      assert.equal(commit.erro?.includes('COMANDO_OU_TRANSPORTE_NAO_EXECUTAR'), false);
      assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.pedido.expectedHead);
    });
  }
});

async function fixture(fn: (f: {raiz:string; wt:string; id:string; pedido:PedidoCommitMcp; git:(args:string[])=>string})=>Promise<void>) {
  const p=projetoTemporario('mcp-git');
  try {
    const t=novaThread(p.carregado,{nome:'commit delimitado',modo:'auto',criarWorktree:true}).thread;
    // Auto mantém a fase inicial enquanto o bloco único contém GO.
    gravarThread(p.dir,t);
    const wt=t.worktree!,git=(args:string[])=>{const r=exec('/usr/bin/git',args,wt);assert.equal(r.ok,true,r.stderr);return r.stdout;};
    const arquivo="produto com ' aspas.txt";
    fs.writeFileSync(path.join(wt,arquivo),'conteudo autorizado\n');
    adicionarClaim(p.dir,t.id,{arquivo,alegacao:'fixture de commit delimitado',fase:'PLAN',verificar:['node -e "process.exit(0)"']});
    const pedido={threadId:t.id,expectedHead:git(['rev-parse','HEAD']).trim(),paths:[arquivo],mensagem:'commit da fixture'};
    await fn({raiz:p.dir,wt,id:t.id,pedido,git});
  } finally {p.limpar();}
}

test('Git MCP: commit passivo exato audita estado e libera somente leases próprios',async()=>fixture(async f=>{
  const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,true,r.erro??'');assert.equal(r.estadoAuditado,true);
  assert.match(r.commit!,/^[a-f0-9]{40}$/);assert.notEqual(r.commit,f.pedido.expectedHead);
  assert.equal(f.git(['rev-parse','HEAD^']).trim(),f.pedido.expectedHead);
  assert.deepEqual(f.git(['diff-tree','--no-commit-id','--name-only','-r','-z',r.commit!]).split('\0').filter(Boolean),f.pedido.paths);
  assert.equal(auditarEstado(f.raiz,f.id,f.wt).nivel,'ok');
  const eventos=lerLedger(dirThread(f.raiz,f.id));
  assert.equal(eventos.filter(e=>e.tipo==='mcp_git_committed').length,1);
  assert.equal(eventos.filter(e=>e.tipo==='artifact_delivered' || e.tipo==='ship_done').length,0);
  assert.equal(lerLease(f.raiz,`worktree-write:${f.id}`),null);
  assert.equal(lerLease(f.raiz,'path:'+f.pedido.paths[0]),null);
}));

test('Git MCP: hooks obrigatórios recusados antes do efeito, sem alterar nem remover hook',async()=>fixture(async f=>{
  const hook=path.join(f.raiz,'.git/hooks/pre-commit'),sentinela=path.join(f.raiz,'hook-executado');
  const body='#!/bin/sh\nprintf executado > "'+sentinela+'"\n';fs.writeFileSync(hook,body,{mode:0o700});
  const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/execution-profile.unsupported/);
  assert.equal(fs.readFileSync(hook,'utf8'),body);assert.equal(fs.existsSync(sentinela),false);
  assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
  assert.equal(f.git(['diff','--cached','--name-only']).trim(),'');
  assert.equal(auditarEstado(f.raiz,f.id,f.wt).nivel,'ok');
}));

for(const chave of ['core.fsmonitor','core.hooksPath','gc.recentObjectsHook','alias.commit']) {
  test(`Git MCP: configuração executável ${chave} permanece mas não executa`,async()=>fixture(async f=>{
    const valor='COMANDO_NAO_EXECUTAR_FIXTURE';f.git(['config',chave,valor]);
    const config=fs.readFileSync(path.join(f.raiz,'.git/config'));
    const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/execution-profile.unsupported/);
    assert.deepEqual(fs.readFileSync(path.join(f.raiz,'.git/config')),config);
    assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
  }));
}

test('Git MCP: HEAD stale e índice alheio recusados sem apagar staging',async()=>fixture(async f=>{
  let r=await commitMcp(f.raiz,{...f.pedido,expectedHead:'0'.repeat(40)});assert.equal(r.ok,false);assert.match(r.erro!,/head.stale/);
  fs.writeFileSync(path.join(f.wt,'alheio.txt'),'nao incluir');f.git(['add','--','alheio.txt']);
  const antes=f.git(['diff','--cached','--binary']);r=await commitMcp(f.raiz,f.pedido);
  assert.equal(r.ok,false);assert.match(r.erro!,/index.not-empty/);assert.equal(f.git(['diff','--cached','--binary']),antes);
}));

test('Git MCP: lease anterior da mesma thread é preservado byte a byte',async()=>fixture(async f=>{
  const nome=`worktree-write:${f.id}`;
  assert.equal(adquirirRegiao(f.raiz,nome,{thread:f.id,motivo:'fixture anterior',ttlMs:120000}).ok,true);
  const antes=lerLease(f.raiz,nome);
  try {const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/lease.busy/);assert.deepEqual(lerLease(f.raiz,nome),antes);}
  finally {liberar(f.raiz,nome,f.id);}
}));

test('Git MCP: traversal, pathspec mágico, symlink e path sem claim não viram commit',async()=>fixture(async f=>{
  for(const file of ['../fora','.git/config','/tmp/fora'])await assert.rejects(commitMcp(f.raiz,{...f.pedido,paths:[file]}),/path.invalid/);
  const outro=path.join(f.raiz,'sentinela');fs.writeFileSync(outro,'imutavel');
  fs.symlinkSync(outro,path.join(f.wt,'link'));adicionarClaim(f.raiz,f.id,{arquivo:'link',alegacao:'fixture',fase:'GO',verificar:['true']});
  let r=await commitMcp(f.raiz,{...f.pedido,paths:['link']});assert.equal(r.ok,false);assert.match(r.erro!,/path.symlink/);
  assert.equal(fs.readFileSync(outro,'utf8'),'imutavel');
  fs.writeFileSync(path.join(f.wt,'sem-claim'),'sem permissao');r=await commitMcp(f.raiz,{...f.pedido,paths:['sem-claim']});assert.equal(r.ok,false);assert.match(r.erro!,/claim.missing/);
  const magico=':(glob)*';fs.writeFileSync(path.join(f.wt,magico),'arquivo literal');
  adicionarClaim(f.raiz,f.id,{arquivo:magico,alegacao:'fixture literal',fase:'GO',verificar:['true']});
  r=await commitMcp(f.raiz,{...f.pedido,paths:[magico]});assert.equal(r.ok,true,r.erro??'');
  assert.deepEqual(f.git(['diff-tree','--no-commit-id','--name-only','-r','-z',r.commit!]).split('\0').filter(Boolean),[magico]);
}));

test('Git MCP: cancelar antes do início não toca HEAD nem índice',async()=>fixture(async f=>{
  const c=new AbortController();c.abort();const r=await commitMcp(f.raiz,f.pedido,c.signal);
  assert.equal(r.ok,false);assert.match(r.erro!,/cancelled/);assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
  assert.equal(f.git(['diff','--cached','--name-only']).trim(),'');
}));

for(const nome of ['thread.json','ledger.jsonl','claims.jsonl']) {
  test(`Git MCP: estado ${nome} vinculado é recusado antes da API`,async()=>fixture(async f=>{
    const original=path.join(dirThread(f.raiz,f.id),nome),fora=path.join(f.raiz,'estado-alheio');
    const bytes=fs.readFileSync(original);fs.renameSync(original,fora);fs.symlinkSync(fora,original);
    const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);
    assert.deepEqual(fs.readFileSync(fora),bytes);assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
  }));
}

for(const relativo of ['.git/info/exclude','.git/objects','.orkastery/state-backups']) {
  test(`Git MCP: metadado ${relativo} não redireciona escrita`,async()=>fixture(async f=>{
    const local=path.join(f.raiz,relativo),fora=path.join(f.raiz,'metadado-alheio');
    if(fs.existsSync(local))fs.renameSync(local,fora);else fs.mkdirSync(fora);
    fs.symlinkSync(fora,local);
    const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.equal(r.commit,null);
    assert.equal(fs.lstatSync(local).isSymbolicLink(),true);
  }));
}


test('Git MCP: definição de filtro inerte permanece e commit passivo funciona',async()=>fixture(async f=>{
  f.git(['config','filter.fixture.clean','COMANDO_NAO_EXECUTAR_FIXTURE']);
  const antes=fs.readFileSync(path.join(f.raiz,'.git/config'));
  const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,true,r.erro??'');
  assert.deepEqual(fs.readFileSync(path.join(f.raiz,'.git/config')),antes);
}));

for(const alcance of ['selecionado','outro-rastreado','estado']) {
  test(`Git MCP: filtro efetivo em ${alcance} recusa antes de executar helper`,async()=>fixture(async f=>{
    const sentinela=path.join(f.raiz,'filtro-executado');
    // O driver teria um efeito observável se add/refresh/checkout o executasse.
    f.git(['config','filter.fixture.clean',`touch '${sentinela}'; cat`]);
    f.git(['config','filter.fixture.smudge',`touch '${sentinela}'; cat`]);
    let alvo=f.pedido.paths[0];
    if(alcance==='outro-rastreado') {
      alvo='outro.txt';fs.writeFileSync(path.join(f.wt,alvo),'alheio');
      f.git(['add','--',alvo]);f.git(['commit','-m','base alheia','--',alvo]);
      f.pedido.expectedHead=f.git(['rev-parse','HEAD']).trim();
    }
    if(alcance==='estado') {
      alvo=`.orkastery/threads/${f.id}/thread.json`;
      const bytes=fs.readFileSync(path.join(dirThread(f.raiz,f.id),'thread.json'));
      comEstadoParaGit(f.raiz,f.id,f.wt,()=>{
        fs.writeFileSync(path.join(f.wt,alvo),bytes);
        f.git(['add','-f','--',alvo]);f.git(['commit','-m','snapshot legado de estado','--',alvo]);
      });
      f.pedido.expectedHead=f.git(['rev-parse','HEAD']).trim();
    }
    // '*' abrange também o nome com espaços da seleção; nenhuma expansão shell.
    const regra=alcance==='selecionado'?'*':alvo;
    fs.writeFileSync(path.join(f.wt,'.gitattributes'),regra+' filter=fixture\n');
    const config=fs.readFileSync(path.join(f.raiz,'.git/config'));
    const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/filtro efetivo/);
    assert.equal(fs.existsSync(sentinela),false);assert.deepEqual(fs.readFileSync(path.join(f.raiz,'.git/config')),config);
    assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
    assert.equal(f.git(['diff','--cached','--name-only']).trim(),'');
  }));
}


test('Git MCP: credential helpers definidos ficam inertes no commit local',async()=>fixture(async f=>{
  const sentinela=path.join(f.raiz,'credential-executado');
  for(const chave of ['credential.helper','credential.https://github.com.helper'])f.git(['config',chave,`!touch '${sentinela}'`]);
  const config=fs.readFileSync(path.join(f.raiz,'.git/config'));
  const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,true,r.erro??'');
  assert.equal(fs.existsSync(sentinela),false);assert.deepEqual(fs.readFileSync(path.join(f.raiz,'.git/config')),config);
}));


test('Git MCP: gitlink no índice recusa antes de entrar em submódulo',async()=>fixture(async f=>{
  f.git(['update-index','--add','--cacheinfo','160000,'+f.pedido.expectedHead+',submodulo']);
  const antes=f.git(['ls-files','--stage','-z']);
  const r=await commitMcp(f.raiz,f.pedido);assert.equal(r.ok,false);assert.match(r.erro!,/gitlinks/);
  assert.equal(f.git(['ls-files','--stage','-z']),antes);assert.equal(f.git(['rev-parse','HEAD']).trim(),f.pedido.expectedHead);
}));


test('Git MCP: consulta HEADs reais sem modificar indice, estado ou refs',async()=>fixture(async f=>{
  const index=path.resolve(f.wt,f.git(['rev-parse','--git-path','index']).trim());
  const files=[index,path.join(dirThread(f.raiz,f.id),'thread.json'),path.join(dirThread(f.raiz,f.id),'ledger.jsonl'),path.join(f.raiz,'.git/config')];
  const before=files.map(file=>fs.readFileSync(file));
  const r=estadoGitMcp(f.raiz,f.id);
  assert.equal(r.source.head,f.pedido.expectedHead);assert.equal(r.destination.head,f.pedido.expectedHead);
  assert.equal(r.scope,'local-only');assert.equal(r.threadId,f.id);
  assert.deepEqual(files.map(file=>fs.readFileSync(file)),before);
  const committed=await commitMcp(f.raiz,f.pedido);assert.equal(committed.ok,true,committed.erro??'');
  const next=estadoGitMcp(f.raiz,f.id);assert.equal(next.source.head,committed.commit);assert.equal(next.destination.head,r.destination.head);
  f.git(['checkout','--detach']);assert.throws(()=>estadoGitMcp(f.raiz,f.id),/mcp.git/);
}));

test('Git MCP: consulta recusa marcador Git redirecionado e ID externo',async()=>fixture(async f=>{
  const marker=path.join(f.wt,'.git'),before=fs.readFileSync(marker);
  assert.throws(()=>estadoGitMcp(f.raiz,'../fora'),/request.invalid/);
  fs.unlinkSync(marker);fs.symlinkSync(path.join(f.raiz,'.git/HEAD'),marker);
  try {assert.throws(()=>estadoGitMcp(f.raiz,f.id),/path.symlink/);}
  finally {fs.unlinkSync(marker);fs.writeFileSync(marker,before);}
}));

test('Git MCP: thread #Fast nao commita contrato publico; a mesma thread commita arquivo comum',async()=>{
  // I-42 (D7): a fronteira e do ciclo sem PLAN nem CHECK, nao do arquivo. A recusa sai antes
  // de qualquer efeito: HEAD, indice e leases ficam como estavam.
  const p=projetoTemporario('mcp-git-fast');
  try {
    const t=novaThread(p.carregado,{nome:'ajuste rapido',modo:'fast',criarWorktree:true}).thread;
    const wt=t.worktree!,git=(args:string[])=>{const r=exec('/usr/bin/git',args,wt);assert.equal(r.ok,true,r.stderr);return r.stdout;};
    const contrato='core/src/types.ts',comum='docs/nota.md';
    for(const [arquivo,conteudo] of [[contrato,'export type X = 1;\n'],[comum,'nota\n']]) {
      fs.mkdirSync(path.dirname(path.join(wt,arquivo)),{recursive:true});fs.writeFileSync(path.join(wt,arquivo),conteudo);
      adicionarClaim(p.dir,t.id,{arquivo,alegacao:`fixture ${arquivo}`,verificar:['node -e "process.exit(0)"']});
    }
    const head=git(['rev-parse','HEAD']).trim();
    const barrado=await commitMcp(p.dir,{threadId:t.id,expectedHead:head,paths:[contrato],mensagem:'mexe no contrato'});
    assert.equal(barrado.ok,false);assert.equal(barrado.erro,'mcp.git.contract.protected');
    assert.equal(git(['rev-parse','HEAD']).trim(),head);
    assert.equal(git(['diff','--cached','--name-only']).trim(),'');
    assert.equal(lerLease(p.dir,`worktree-write:${t.id}`),null);
    const ok=await commitMcp(p.dir,{threadId:t.id,expectedHead:head,paths:[comum],mensagem:'nota comum'});
    assert.equal(ok.ok,true,ok.erro??'');
  } finally {p.limpar();}
});

// ---------------------------------------------------------------------------
// RM-037 (defeitosdeco D-3): `ork_git_status` e `ork_git_commit` recusavam o repositorio com
// `hooks preservados` por causa do pre-push da trava do corte, que `git add` e `git commit` nunca
// executam, e cairiam em `configuracao preservada` pela chave `orkastery.cortefeito`. Hook e config
// que a operacao nunca executa passam; hook que ela executaria continua recusado, com nome e saida.
// ---------------------------------------------------------------------------
import { HOOKS_DO_COMMIT, perfilGitMcp } from '../src/mcp-git';

function hookSentinela(raiz: string, nome: string): { body: string; sentinela: string; hook: string } {
  const hook = path.join(raiz, '.git/hooks', nome), sentinela = path.join(raiz, `hook-${nome}-executado`);
  const body = '#!/bin/sh\nprintf executado > "' + sentinela + '"\nexit 1\n';
  fs.writeFileSync(hook, body, { mode: 0o755 });
  return { body, sentinela, hook };
}

test('defeitosdeco D-3: pre-push proprio e orkastery.cortefeito nao impedem status nem commit, e o hook nao roda', async () => fixture(async f => {
  const h = hookSentinela(f.raiz, 'pre-push');
  f.git(['config', 'orkastery.corteFeito', 'true']);
  const estado = estadoGitMcp(f.raiz, f.id);
  assert.equal(estado.source.head, f.pedido.expectedHead);
  const r = await commitMcp(f.raiz, f.pedido);
  assert.equal(r.ok, true, r.erro ?? '');
  assert.equal(f.git(['rev-parse', 'HEAD^']).trim(), f.pedido.expectedHead);
  assert.equal(fs.readFileSync(h.hook, 'utf8'), h.body, 'o hook fica intacto');
  assert.equal(fs.existsSync(h.sentinela), false, 'o pre-push nao roda no commit');
  assert.equal(f.git(['config', '--get', 'orkastery.corteFeito']).trim(), 'true', 'a configuracao fica intacta');
}));

for (const nome of ['pre-commit', 'commit-msg', 'reference-transaction', 'post-index-change', 'hook-que-o-git-inventar']) {
  test(`defeitosdeco D-3: hook ${nome}, que o commit executaria ou que e desconhecido, recusa nomeando o hook e a saida`, async () => fixture(async f => {
    const h = hookSentinela(f.raiz, nome);
    const r = await commitMcp(f.raiz, f.pedido);
    assert.equal(r.ok, false);
    assert.equal(r.erro, `mcp.git.execution-profile.unsupported: hooks preservados (${nome}); ${HOOKS_DO_COMMIT.correcao}`);
    assert.throws(() => estadoGitMcp(f.raiz, f.id), new RegExp(`hooks preservados \\(${nome}\\); o commit do MCP o executaria`));
    assert.equal(fs.existsSync(h.sentinela), false);
    assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.pedido.expectedHead);
  }));
}

test('defeitosdeco D-3: o SHIP continua estrito, porque o push executaria o pre-push, e a recusa nomeia o hook', async () => fixture(async f => {
  hookSentinela(f.raiz, 'pre-push');
  const gitdir = path.resolve(f.wt, /^gitdir: (.+)\s*$/.exec(fs.readFileSync(path.join(f.wt, '.git'), 'utf8'))![1].trim());
  assert.throws(() => perfilGitMcp(f.wt, path.join(f.raiz, '.git'), gitdir, f.id, []),
    /execution-profile\.unsupported: hooks preservados \(pre-push\); o SHIP do MCP o executaria \(merge ou push\); entregue por PR/);
  assert.match(perfilGitMcp(f.wt, path.join(f.raiz, '.git'), gitdir, f.id, [], HOOKS_DO_COMMIT), /^[a-f0-9]{64}$/);
  // Hook que nao e arquivo regular continua recusado mesmo com nome inerte.
  fs.rmSync(path.join(f.raiz, '.git/hooks/pre-push')); fs.symlinkSync('/bin/true', path.join(f.raiz, '.git/hooks/pre-push'));
  assert.throws(() => perfilGitMcp(f.wt, path.join(f.raiz, '.git'), gitdir, f.id, [], HOOKS_DO_COMMIT), /hooks preservados \(pre-push nao e arquivo regular\)/);
}));

test('defeitosdeco D-3: fora da secao orkastery, chave desconhecida continua recusada', async () => fixture(async f => {
  f.git(['config', 'orkastery.corteFeito', 'true']);
  f.git(['config', 'produto.qualquer', 'valor']);
  const r = await commitMcp(f.raiz, f.pedido);
  assert.equal(r.ok, false);
  assert.match(r.erro!, /configuracao preservada/);
}));

const CONFIGURACOES_LOCAIS_SEGURAS = [
  ['branch.main.vscode-merge-base', 'origin/main'],
  ['core.compression', '9'],
  ['pull.rebase', 'false'],
  ['http.postBuffer', '524288000'],
  ['http.lowSpeedLimit', '1'],
  ['http.lowSpeedTime', '1'],
  ['http.version', 'HTTP/1.1'],
] as const;

for (const [chave, valor] of CONFIGURACOES_LOCAIS_SEGURAS) {
  test(`issue 299: status e commit locais aceitam ${chave} sem alterar a configuração`, async () => fixture(async f => {
    f.git(['config', chave, valor]);
    const antes = fs.readFileSync(path.join(f.raiz, '.git/config'));
    assert.equal(estadoGitMcp(f.raiz, f.id).source.head, f.pedido.expectedHead);
    const r = await commitMcp(f.raiz, f.pedido);
    assert.equal(r.ok, true, r.erro ?? '');
    assert.deepEqual(fs.readFileSync(path.join(f.raiz, '.git/config')), antes);
  }));
}

test('issue 299: chave HTTP continua recusada pelo perfil estrito do SHIP', async () => fixture(async f => {
  f.git(['config', 'http.postBuffer', '524288000']);
  const gitdir = path.resolve(f.wt, /^gitdir: (.+)\s*$/.exec(fs.readFileSync(path.join(f.wt, '.git'), 'utf8'))![1].trim());
  assert.throws(() => perfilGitMcp(f.wt, path.join(f.raiz, '.git'), gitdir, f.id, []),
    /configuracao preservada \(http\.postbuffer, local\)/);
  assert.match(perfilGitMcp(f.wt, path.join(f.raiz, '.git'), gitdir, f.id, [], HOOKS_DO_COMMIT), /^[a-f0-9]{64}$/);
}));

for (const [chave, valor, rotulo] of [
  ['core.compression', '01', 'core.compression'],
  ['pull.rebase', 'interactive', 'pull.rebase'],
  ['alias.commit', 'COMANDO_NAO_EXECUTAR_FIXTURE', 'alias.commit'],
  ['http.https://privado.example/repo.extraHeader', 'cabecalho-confidencial-fixture', 'http.<subsecao>.extraheader'],
] as const) {
  test(`issue 299: ${chave} inválida ou sensível continua recusada com diagnóstico redigido`, async () => fixture(async f => {
    f.git(['config', chave, valor]);
    const r = await commitMcp(f.raiz, f.pedido);
    assert.equal(r.ok, false);
    assert.equal(r.erro, `mcp.git.execution-profile.unsupported: configuracao preservada (${rotulo}, local)`);
    assert.ok(!r.erro!.includes(valor));
    assert.ok(!r.erro!.includes('privado.example'));
    assert.equal(f.git(['rev-parse', 'HEAD']).trim(), f.pedido.expectedHead);
  }));
}

for (const [chave, rotulo, trechoPrivado] of [
  [`http.https://privado.example/repo?marcador=NAO_EXIBIR${'p'.repeat(220)}.extraHeader`,
    'http.<subsecao>.extraheader', 'privado.example'],
  [`branch.ramo-reservado-${'p'.repeat(230)}.description`, 'branch.<subsecao>.description', 'ramo-reservado'],
] as const) {
  test(`issue 299: chave longa mascara a subseção antes de truncar (${rotulo})`, async () => fixture(async f => {
    f.git(['config', chave, 'CONTEUDO_NAO_EXIBIR_FIXTURE']);
    const r = await commitMcp(f.raiz, f.pedido);
    assert.equal(r.ok, false);
    assert.equal(r.erro, `mcp.git.execution-profile.unsupported: configuracao preservada (${rotulo}, local)`);
    assert.ok(!r.erro!.includes(trechoPrivado));
    assert.ok(!r.erro!.includes('CONTEUDO_NAO_EXIBIR_FIXTURE'));
  }));
}

test('issue 299: chave sem valor é recusada com nome e escopo', async () => fixture(async f => {
  fs.appendFileSync(path.join(f.raiz, '.git', 'config'), '[pull]\n\trebase\n');
  const r = await commitMcp(f.raiz, f.pedido);
  assert.equal(r.ok, false);
  assert.equal(r.erro, 'mcp.git.execution-profile.unsupported: configuracao preservada (pull.rebase, local)');
}));

test('issue 299: a recusa identifica o escopo global sem herdar a configuração da máquina', async () => fixture(async f => {
  f.git(['config', '--global', 'produto.qualquer', 'valor-fixture']);
  try {
    assert.throws(() => estadoGitMcp(f.raiz, f.id),
      /mcp\.git\.execution-profile\.unsupported: configuracao preservada \(produto\.qualquer, global\)/);
  } finally {
    f.git(['config', '--global', '--unset-all', 'produto.qualquer']);
  }
}));

test('RM-084 registra a fonte, a garantia e o fora de escopo da fatia da issue 299', () => {
  const roadmap = fs.readFileSync(path.resolve(__dirname, '../../../docs/roadmap/RM-084-sessao-continua-com-muitos-objetos-soltos-do-git.md'), 'utf8');
  assert.match(roadmap, /issue #299/);
  assert.match(roadmap, /extraHeader.*continua recusada/);
});

// Fatia 2 do ensaio da 0.5.0 (P8): a regra `fontes/` do `.git/info/exclude` local (para os clones em
// `fontes/<repo>`) casa tambem `marketplaces/fontes/`. O `git add` do arquivo rastreado ali indexava e
// saia 1, e o worker so dizia `command.failed`; agora o rastreado entra por `git add -u`.
test('Git MCP: fatia 2 P8, rastreado sob regra de ignore local entra por add -u e o novo ignorado diz o subcomando',async()=>fixture(async f=>{
  const rastreado='marketplaces/fontes/README.md';
  fs.mkdirSync(path.join(f.wt,'marketplaces/fontes'),{recursive:true});
  fs.writeFileSync(path.join(f.wt,rastreado),'# fonte do marketplace\n');
  f.git(['add','--',rastreado]);f.git(['commit','-q','-m','fonte rastreada']);
  fs.appendFileSync(path.join(f.raiz,'.git/info/exclude'),'\nfontes/\n');
  fs.writeFileSync(path.join(f.wt,rastreado),'# fonte do marketplace, revista\n');
  adicionarClaim(f.raiz,f.id,{arquivo:rastreado,alegacao:'fixture da fatia 2',fase:'GO',verificar:['true']});
  const head=()=>f.git(['rev-parse','HEAD']).trim();
  const antes=head();
  const ok=await commitMcp(f.raiz,{...f.pedido,expectedHead:antes,paths:[rastreado],mensagem:'fonte revista'});
  assert.equal(ok.ok,true,ok.erro??'');assert.equal(f.git(['rev-parse','HEAD^']).trim(),antes);
  assert.deepEqual(f.git(['diff-tree','--no-commit-id','--name-only','-r','-z',ok.commit!]).split('\0').filter(Boolean),[rastreado]);

  // Caminho novo sob a mesma regra segue recusado; o erro diz o subcomando e o codigo, sem o stderr.
  const novo='fontes/novo.txt';
  fs.mkdirSync(path.join(f.wt,'fontes'),{recursive:true});fs.writeFileSync(path.join(f.wt,novo),'novo e ignorado\n');
  adicionarClaim(f.raiz,f.id,{arquivo:novo,alegacao:'fixture da fatia 2',fase:'GO',verificar:['true']});
  const recusa=await commitMcp(f.raiz,{...f.pedido,expectedHead:head(),paths:[novo],mensagem:'novo ignorado'});
  assert.deepEqual([recusa.ok,recusa.erro],[false,'mcp.git.command.failed: git add saiu 1']);
  // Os dois juntos: o novo vai antes ao `git add`, e a recusa dele deixa o rastreado fora do indice.
  fs.writeFileSync(path.join(f.wt,rastreado),'# fonte do marketplace, revista de novo\n');
  const juntos=await commitMcp(f.raiz,{...f.pedido,expectedHead:head(),paths:[rastreado,novo],mensagem:'juntos'});
  assert.equal(juntos.erro,'mcp.git.command.failed: git add saiu 1');
  assert.equal(f.git(['diff','--cached','--name-only']).trim(),'','nada fica no indice');
}));
