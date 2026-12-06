import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse } from 'smol-toml';
import { instalarMcp, textoInstalacaoMcp } from '../src/mcp-install';
import { main } from '../src/index';
import type { PerfilDeDespacho } from '../src/runtime-profiles';
import { adicionarPerfil } from '../src/runtime-profiles';
import { lerPerfis, perfilDeDespacho } from '../src/runtime-profiles';
import { consentimentoCodexDoPerfil, prontidaoDoPerfilNoRelatorio } from '../src/runtime-escada';
import * as codex from '../src/adapters/codex';
import * as inventarioModulo from '../src/sessoes-inventario';
import { envPtBr, projetoTemporario } from './apoio';

const RAIZ=path.resolve(__dirname,'../../..');
const CLI_COMPILADA=path.resolve(__dirname,'../src/index.js');

function perfilCodex(dir:string,id='codex-fixture'):PerfilDeDespacho {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return {id,runtime:'codex',codexHome:dir};
}

function configDoPerfil(perfil:PerfilDeDespacho):string {
  return path.join(perfil.codexHome!,'config.toml');
}

function instalarComConsentimento(projeto:string,perfil:PerfilDeDespacho,dryRun=false) {
  return instalarMcp({projeto,host:'codex',perfil,atualizar:true,dryRun});
}

test('RM115-C02: a mutacao preserva o significado de chaves, projetos e servidores nao alvo',()=>{
  const p=projetoTemporario('rm115-c02'),perfil=perfilCodex(path.join(p.dir,'perfis','c02'));
  try {
    const arquivo=configDoPerfil(perfil),cabecalho=`[projects.${JSON.stringify(p.dir)}]`;
    const original=['# valor reservado preservado','model = "fixture"','[mcp_servers.outro]','command = "outro"',
      'env = { TOKEN = "reservado" }','[projects."/outro/projeto"]','trust_level = "trusted"',cabecalho,
      'trust_level = "untrusted"','nota = "fica"',''].join('\n');
    fs.writeFileSync(arquivo,original,{mode:0o640});
    fs.mkdirSync(path.join(p.dir,'.codex'),{recursive:true});
    fs.writeFileSync(path.join(p.dir,'.codex','config.toml'),'model = "projeto"\n[mcp_servers.extra]\ncommand = "extra"\n');
    fs.writeFileSync(path.join(p.dir,'.codex','hooks.json'),'{"hooks":{"SessionStart":[],"Stop":[]}}\n');
    const antes=parse(original) as Record<string,any>,r=instalarComConsentimento(p.dir,perfil);
    const depois=parse(fs.readFileSync(arquivo,'utf8')) as Record<string,any>;
    assert.deepEqual(depois,{...antes,projects:{...antes.projects,[p.dir]:{...antes.projects[p.dir],trust_level:'trusted'}}});
    assert.deepEqual(r.consentimento?.mcpsDoProjeto,['extra']);
    assert.deepEqual(r.consentimento?.hooksDoProjeto,['SessionStart','Stop']);
    assert.equal(fs.statSync(arquivo).mode&0o777,0o640);
  } finally {p.limpar();}
});

test('RM115-C02: tabulacao delimita tabelas e a guarda semantica recusa string multilinha',()=>{
  const tab=projetoTemporario('rm115-c02-tab'),perfilTab=perfilCodex(path.join(tab.dir,'perfis','tab'));
  try {
    const arquivo=configDoPerfil(perfilTab),original=`[projects.${JSON.stringify(tab.dir)}]\nnota = "fica"\n\t[projects."/outro/projeto"]\ntrust_level = "untrusted"\n`;
    fs.writeFileSync(arquivo,original);
    instalarComConsentimento(tab.dir,perfilTab);
    const dados=parse(fs.readFileSync(arquivo,'utf8')) as Record<string,any>;
    assert.equal(dados.projects[tab.dir].trust_level,'trusted');
    assert.equal(dados.projects['/outro/projeto'].trust_level,'untrusted');
  } finally {tab.limpar();}

  const multilinha=projetoTemporario('rm115-c02-multilinha'),perfilMultilinha=perfilCodex(path.join(multilinha.dir,'perfis','multilinha'));
  try {
    const arquivo=configDoPerfil(perfilMultilinha),original=`[projects.${JSON.stringify(multilinha.dir)}]\nnota = """\n[nao-e-tabela]\n"""\ntrust_level = "untrusted"\n`;
    fs.writeFileSync(arquivo,original);
    assert.throws(()=>instalarComConsentimento(multilinha.dir,perfilMultilinha),/perfil TOML mudou fora do consentimento/);
    assert.equal(fs.readFileSync(arquivo,'utf8'),original);
    assert.equal(fs.existsSync(`${arquivo}.ork-backup`),false);
  } finally {multilinha.limpar();}
});

test('RM115-C03: a preimagem ganha backup 0600 antes da troca e a repeticao nao reescreve',()=>{
  const p=projetoTemporario('rm115-c03'),perfil=perfilCodex(path.join(p.dir,'perfis','c03'));
  try {
    const arquivo=configDoPerfil(perfil),original='model = "fixture"\n';
    fs.writeFileSync(arquivo,original,{mode:0o640});
    const primeira=instalarComConsentimento(p.dir,perfil),backup=`${arquivo}.ork-backup`;
    assert.equal(primeira.consentimento?.backup,backup);
    assert.equal(fs.readFileSync(backup,'utf8'),original);
    assert.equal(fs.statSync(backup).mode&0o777,0o600);
    assert.equal(fs.readdirSync(path.dirname(arquivo)).some(nome=>nome.startsWith('.ork-')),false);
    const bytes=fs.readFileSync(arquivo),backupBytes=fs.readFileSync(backup),segunda=instalarComConsentimento(p.dir,perfil);
    assert.equal(segunda.consentimento?.estado,'igual');
    assert.deepEqual(fs.readFileSync(arquivo),bytes);
    assert.deepEqual(fs.readFileSync(backup),backupBytes);
  } finally {p.limpar();}
});

test('RM115-C03: falha, concorrencia e links preservam o perfil e limpam temporarios',()=>{
  const fsMutavel=require('node:fs') as typeof fs;
  const falha=projetoTemporario('rm115-c03-falha'),perfilFalha=perfilCodex(path.join(falha.dir,'perfis','falha'));
  try {
    const arquivo=configDoPerfil(perfilFalha),original='model = "fixture"\n',renomear=fsMutavel.renameSync;
    fs.writeFileSync(arquivo,original);
    fsMutavel.renameSync=((de:fs.PathLike,para:fs.PathLike)=>{
      if(path.basename(String(de)).startsWith('.ork-profile-'))throw Object.assign(Error('EIO simulado'),{code:'EIO'});
      return renomear(de,para);
    }) as typeof fs.renameSync;
    try {assert.throws(()=>instalarComConsentimento(falha.dir,perfilFalha),/EIO simulado/);}
    finally {fsMutavel.renameSync=renomear;}
    assert.equal(fs.readFileSync(arquivo,'utf8'),original);
    assert.equal(fs.readdirSync(path.dirname(arquivo)).some(nome=>nome.startsWith('.ork-')),false);
  } finally {falha.limpar();}

  const concorrencia=projetoTemporario('rm115-c03-concorrencia'),perfilConcorrencia=perfilCodex(path.join(concorrencia.dir,'perfis','concorrencia'));
  try {
    const arquivo=configDoPerfil(perfilConcorrencia),original='model = "original"\n',concorrente='model = "concorrente"\n';
    const escrever=fsMutavel.writeFileSync;fs.writeFileSync(arquivo,original);
    fsMutavel.writeFileSync=((alvo:fs.PathOrFileDescriptor,...resto:unknown[])=>{
      const resultado=Reflect.apply(escrever,fsMutavel,[alvo,...resto]);
      if(typeof alvo==='string'&&path.basename(alvo).startsWith('.ork-profile-'))escrever.call(fsMutavel,arquivo,concorrente);
      return resultado;
    }) as typeof fs.writeFileSync;
    try {assert.throws(()=>instalarComConsentimento(concorrencia.dir,perfilConcorrencia),/mcp\.install\.concurrent-change/);}
    finally {fsMutavel.writeFileSync=escrever;}
    assert.equal(fs.readFileSync(arquivo,'utf8'),concorrente);
    assert.equal(fs.readdirSync(path.dirname(arquivo)).some(nome=>nome.startsWith('.ork-')),false);
  } finally {concorrencia.limpar();}

  const linkPerfil=projetoTemporario('rm115-c03-link-perfil');
  try {
    const real=path.join(linkPerfil.dir,'perfil-real'),pai=path.join(linkPerfil.dir,'perfis'),link=path.join(pai,'link');
    fs.mkdirSync(real);fs.mkdirSync(pai);fs.writeFileSync(path.join(real,'config.toml'),'model = "fixture"\n');fs.symlinkSync(real,link,'dir');
    const perfil:PerfilDeDespacho={id:'link',runtime:'codex',codexHome:link};
    assert.throws(()=>instalarComConsentimento(linkPerfil.dir,perfil),/mcp\.install\.profile\.unsafe/);
    assert.equal(fs.readFileSync(path.join(real,'config.toml'),'utf8'),'model = "fixture"\n');
  } finally {linkPerfil.limpar();}

  const linkBackup=projetoTemporario('rm115-c03-link-backup'),perfilBackup=perfilCodex(path.join(linkBackup.dir,'perfis','backup'));
  try {
    const arquivo=configDoPerfil(perfilBackup),original='model = "fixture"\n',alvo=path.join(linkBackup.dir,'alvo-backup');
    fs.writeFileSync(arquivo,original);fs.writeFileSync(alvo,'sentinela');fs.symlinkSync(alvo,`${arquivo}.ork-backup`);
    assert.throws(()=>instalarComConsentimento(linkBackup.dir,perfilBackup),/mcp\.install\.backup\.unsafe/);
    assert.equal(fs.readFileSync(arquivo,'utf8'),original);assert.equal(fs.readFileSync(alvo,'utf8'),'sentinela');
  } finally {linkBackup.limpar();}
});

test('RM115-C04: sem opt-in a entrada de projeto divergente continua recusada sem alterar bytes',()=>{
  const p=projetoTemporario('rm115-c04');
  try {
    const pasta=path.join(p.dir,'.codex'),arquivo=path.join(pasta,'config.toml');fs.mkdirSync(pasta);
    const original='[mcp_servers.orkastery]\ncommand = "divergente"\n';fs.writeFileSync(arquivo,original);
    assert.throws(()=>instalarMcp({projeto:p.dir,host:'codex'}),/mcp\.install\.conflict/);
    assert.equal(fs.readFileSync(arquivo,'utf8'),original);
    fs.rmSync(pasta,{recursive:true});
    const perfil=perfilCodex(path.join(p.dir,'perfis','c04')),perfilArquivo=configDoPerfil(perfil);
    fs.writeFileSync(perfilArquivo,'model = "fixture"\n');
    assert.throws(()=>instalarMcp({projeto:p.dir,host:'codex',perfil}),/mcp\.install\.consent\.invalid/);
    assert.equal(fs.readFileSync(perfilArquivo,'utf8'),'model = "fixture"\n');
    assert.equal(fs.existsSync(`${perfilArquivo}.ork-backup`),false);
  } finally {p.limpar();}
});

test('RM115-C05: TOML invalido do perfil recusa antes de backup ou escrita',()=>{
  const p=projetoTemporario('rm115-c05'),perfil=perfilCodex(path.join(p.dir,'perfis','c05'));
  try {
    const arquivo=configDoPerfil(perfil),original='[projects\ntrust_level = "trusted"\n';fs.writeFileSync(arquivo,original);
    assert.throws(()=>instalarComConsentimento(p.dir,perfil),/mcp\.install\.config\.invalid/);
    assert.equal(fs.readFileSync(arquivo,'utf8'),original);
    assert.equal(fs.existsSync(`${arquivo}.ork-backup`),false);
    assert.equal(fs.existsSync(path.join(p.dir,'.codex','config.toml')),false);
  } finally {p.limpar();}
});

test('RM115-C10: o perfil recebe somente a confianca explicita e continua TOML valido fora do projeto',()=>{
  const p=projetoTemporario('rm115-c10'),perfil=perfilCodex(path.join(p.dir,'perfis','c10'));
  try {
    const arquivo=configDoPerfil(perfil);fs.writeFileSync(arquivo,'model = "fixture"\n');
    const r=instalarComConsentimento(p.dir,perfil),dados=parse(fs.readFileSync(arquivo,'utf8')) as Record<string,any>;
    assert.equal(dados.projects[p.dir].trust_level,'trusted');
    assert.equal(dados.mcp_servers,undefined);
    assert.equal(dados.model,'fixture');
    assert.equal(r.consentimento?.overrideGlobalAtivado,false);
    assert.doesNotMatch(textoInstalacaoMcp(r),/consentimento nativo/);
    assert.doesNotThrow(()=>parse(fs.readFileSync(arquivo,'utf8')));
    fs.writeFileSync(arquivo,`[projects.${JSON.stringify(p.dir)}]\ntrust_level = "trusted"\n[mcp_servers.orkastery]\ncommand = "fixture"\nenabled = false\n`);
    assert.equal(consentimentoCodexDoPerfil(p.dir,perfil),false);
  } finally {p.limpar();}
});

test('RM115-C11: command desabilitado ativa com alcance tipado e overrides incompativeis recusam sem vazamento',()=>{
  const aceito=projetoTemporario('rm115-c11-command'),perfil=perfilCodex(path.join(aceito.dir,'perfis','command'));
  try {
    const arquivo=configDoPerfil(perfil),original='segredo = "nao-imprimir"\n[mcp_servers.orkastery]\ncommand = "servidor-global"\nenabled = false\n';
    const fsMutavel=require('node:fs') as typeof fs,abrir=fsMutavel.openSync,caminhos:string[]=[];fs.writeFileSync(arquivo,original);
    fsMutavel.openSync=((alvo:fs.PathLike,...resto:unknown[])=>{
      if(typeof alvo==='string'&&alvo.startsWith(perfil.codexHome!+path.sep))caminhos.push(alvo);
      return Reflect.apply(abrir,fsMutavel,[alvo,...resto]);
    }) as typeof fs.openSync;
    let r:ReturnType<typeof instalarComConsentimento>;
    try {r=instalarComConsentimento(aceito.dir,perfil);} finally {fsMutavel.openSync=abrir;}
    const dados=parse(fs.readFileSync(arquivo,'utf8')) as Record<string,any>;
    assert.ok(caminhos.length>0);
    assert.equal(caminhos.every(caminho=>caminho===arquivo||/^\.ork-(?:backup|profile)-.+\.tmp$/.test(path.basename(caminho))),true);
    assert.equal(caminhos.some(caminho=>/(?:^|\/)(?:auth\.json|sessions)(?:\/|$)/.test(caminho)),false);
    assert.deepEqual(dados,{segredo:'nao-imprimir',mcp_servers:{orkastery:{command:'servidor-global',enabled:true}},
      projects:{[aceito.dir]:{trust_level:'trusted'}}});
    assert.equal(dados.mcp_servers.orkastery.command,'servidor-global');
    assert.equal(dados.mcp_servers.orkastery.enabled,true);
    assert.equal(r.consentimento?.overrideGlobalAtivado,true);
    const texto=textoInstalacaoMcp(r);
    assert.match(texto,/override MCP orkastery do perfil foi ativado/);
    assert.match(texto,/camada \.codex\/ inteira/);
    assert.doesNotMatch(texto,/nao-imprimir|servidor-global/);
  } finally {aceito.limpar();}
  for(const [nome,tabela] of [['url','url = "https://reservado.invalid"'],['url-command','url = "https://reservado.invalid"\ncommand = "fixture"'],
    ['sem-command','enabled = false']] as const) {
    const p=projetoTemporario(`rm115-c11-${nome}`),alvo=perfilCodex(path.join(p.dir,'perfis',nome));
    try {
      const arquivo=configDoPerfil(alvo),original=`segredo = "nao-imprimir"\n[mcp_servers.orkastery]\n${tabela}\n`;
      fs.writeFileSync(arquivo,original);
      let mensagem='';try {instalarComConsentimento(p.dir,alvo);} catch(e) {mensagem=(e as Error).message;}
      assert.match(mensagem,/mcp\.install\.conflict/);
      assert.doesNotMatch(mensagem,/nao-imprimir|reservado\.invalid/);
      assert.equal(fs.readFileSync(arquivo,'utf8'),original);
      assert.equal(fs.existsSync(`${arquivo}.ork-backup`),false);
      assert.equal(fs.existsSync(path.join(p.dir,'.codex','config.toml')),false);
    } finally {p.limpar();}
  }
});

test('RM115-C09: a CLI resolve somente o perfil temporario do store e exige o par de flags',async()=>{
  const p=projetoTemporario('rm115-c09'),home=path.join(p.dir,'perfis','cli'),decoy=path.join(p.dir,'decoy');
  try {
    fs.mkdirSync(home,{recursive:true,mode:0o700});fs.mkdirSync(decoy,{recursive:true,mode:0o700});
    fs.writeFileSync(path.join(home,'config.toml'),'model = "perfil"\n');
    fs.writeFileSync(path.join(decoy,'config.toml'),'model = "processo"\n');
    adicionarPerfil(p.dir,{id:'rm115-cli',runtime:'codex',dir:home});
    const cwd=process.cwd(),codexHome=process.env.CODEX_HOME,locale=envPtBr({...process.env,CODEX_HOME:decoy});
    const executar=async(...args:string[])=>{
      let stdout='',stderr='';const log=mock.method(console,'log',(...x:unknown[])=>{stdout+=`${x.join(' ')}\n`;});
      const erro=mock.method(console,'error',(...x:unknown[])=>{stderr+=`${x.join(' ')}\n`;});
      process.chdir(p.dir);process.env.CODEX_HOME=locale.CODEX_HOME;
      const anterior=process.exitCode;process.exitCode=undefined;
      try {
        let status=1;
        try {status=main(['mcp','install','--project',p.dir,'--host','codex',...args]);}
        catch(e) {console.error((e as Error).message);}
        await new Promise<void>(resolve=>setImmediate(resolve));
        return {status:process.exitCode??status,stdout,stderr};
      } finally {
        process.exitCode=anterior;process.chdir(cwd);
        if(codexHome===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=codexHome;
        erro.mock.restore();log.mock.restore();
      }
    };
    const dry=await executar('--perfil','rm115-cli','--atualizar','--dry-run');
    assert.equal(dry.status,0,dry.stderr);assert.equal(fs.readFileSync(path.join(home,'config.toml'),'utf8'),'model = "perfil"\n');
    const ok=await executar('--perfil','rm115-cli','--atualizar');assert.equal(ok.status,0,ok.stderr);
    const perfil=parse(fs.readFileSync(path.join(home,'config.toml'),'utf8')) as Record<string,any>;
    assert.equal(perfil.projects[p.dir].trust_level,'trusted');
    assert.equal(fs.readFileSync(path.join(decoy,'config.toml'),'utf8'),'model = "processo"\n');
    for(const args of [['--perfil','rm115-cli'],['--atualizar'],['--perfil','rm115-cli','--atualizar=false']]) {
      const ruim=await executar(...args);assert.notEqual(ruim.status,0);assert.match(ruim.stderr,/uso: ork mcp/);
    }
    assert.ok(CLI_COMPILADA.includes('core/dist-test/src/index.js'));
  } finally {p.limpar();}
});

test('RM115-C06: accounts check deriva a prontidao compartilhada e acrescenta texto e JSON sem mudar a autenticacao',()=>{
  const p=projetoTemporario('rm115-c06'),home=path.join(p.dir,'perfis','relatorio');
  try {
    fs.mkdirSync(home,{recursive:true,mode:0o700});const arquivo=path.join(home,'config.toml');
    fs.writeFileSync(arquivo,'model = "fixture"\n');
    const registro=adicionarPerfil(p.dir,{id:'rm115-relatorio',runtime:'codex',dir:home});
    const perfil=perfilDeDespacho(registro),store=lerPerfis(p.dir);
    const capacidade=()=>({runtime:'codex',host:'codex' as const,preparado:true,capaz:true,motivo:null});
    assert.equal(consentimentoCodexDoPerfil(p.dir,perfil),false);
    assert.deepEqual(prontidaoDoPerfilNoRelatorio(p.dir,perfil,store,{capacidade}),{
      adaptador:'pronta',mcp:'pronta',consentimento:'incompleta',resultado:'incompleta'});
    fs.writeFileSync(arquivo,`model = "fixture"\n[projects.${JSON.stringify(p.dir)}]\ntrust_level = "trusted"\n`);
    assert.equal(consentimentoCodexDoPerfil(p.dir,perfil),true);
    assert.equal(prontidaoDoPerfilNoRelatorio(p.dir,perfil,store,{capacidade}).resultado,'pronta');

    const inventario=mock.method(inventarioModulo,'inventariarSessoes',()=>({ok:true,escopo:{usuario:'fixture',global:true,historico:false,raiz:p.dir},
      fontes:[],sessoes:[],total:0,semThread:0,ambiguas:0,fantasmas:0}));
    const auth=mock.method(codex,'conferirAuth',()=>({ok:true,detalhe:'codex login status: Logged in using ChatGPT'}));
    const cwd=process.cwd();let stdout='',stderr='';const log=mock.method(console,'log',(...x:unknown[])=>{stdout+=`${x.join(' ')}\n`;});
    const erro=mock.method(console,'error',(...x:unknown[])=>{stderr+=`${x.join(' ')}\n`;});
    try {
      process.chdir(p.dir);const statusTexto=main(['accounts','check']);
      assert.equal(statusTexto,0,stderr);assert.ok(stdout.indexOf('PERFIL')<stdout.indexOf('Prontidao por perfil'));
      assert.match(stdout,/autenticacao: pronta; adaptador: desconhecida; MCP: incompleta; consentimento: pronta; prontidao: incompleta/);
      stdout='';stderr='';const statusJsonSimples=main(['accounts','check','--json']);assert.equal(statusJsonSimples,0,stderr);
      const simples=JSON.parse(stdout) as {perfis:Array<{prontidao:Record<string,string>}>};
      assert.deepEqual(simples.perfis[0].prontidao,{autenticacao:'pronta',adaptador:'desconhecida',mcp:'incompleta',
        consentimento:'pronta',resultado:'incompleta'});
      stdout='';stderr='';const statusJson=main(['accounts','check','--detalhe','--json']);assert.equal(statusJson,0,stderr);
      const documento=JSON.parse(stdout) as {perfis:Array<{prontidao:Record<string,string>}>};
      assert.deepEqual(documento.perfis[0].prontidao,{autenticacao:'pronta',adaptador:'desconhecida',mcp:'incompleta',
        consentimento:'pronta',resultado:'incompleta'});
    } finally {process.chdir(cwd);for(const m of [erro,log,auth,inventario])m.mock.restore();}
  } finally {p.limpar();}
});

test('RM115-D01: as referências CLI publicam confiança, conflitos, alcance e prontidão com paridade',()=>{
  const pt=fs.readFileSync(path.join(RAIZ,'docs/referencia/cli.md'),'utf8');
  const en=fs.readFileSync(path.join(RAIZ,'docs/referencia/cli.en.md'),'utf8');
  for(const trecho of ['--perfil ID --atualizar','config.toml.ork-backup','override com `url`','camada `.codex/` inteira',
    'Confiança herdada somente de uma raiz Git externa não conta nessa leitura.',
    'autenticação, adaptador, MCP, consentimento e prontidão','não altera o código de saída']) assert.ok(pt.includes(trecho),trecho);
  for(const trecho of ['--perfil ID --atualizar','config.toml.ork-backup','override with `url`',"entire `.codex/` layer",
    'Trust inherited only from an external Git root does not count in this reading.',
    'authentication, adapter, MCP, consent, and readiness','does not change the exit code']) assert.ok(en.includes(trecho),trecho);
});

test('RM115-D02: os guias de contas e MCP explicam consentimento, prontidão, alcance e sigilo',()=>{
  const contas=fs.readFileSync(path.join(RAIZ,'docs/produto/FEAT-008-rodizio-de-contas.md'),'utf8');
  const mcp=fs.readFileSync(path.join(RAIZ,'docs/produto/FEAT-020-mcp-e-adaptadores.md'),'utf8');
  for(const trecho of ['RM-115','autenticação, adaptador, MCP, consentimento e prontidão',
    'não altera o código de saída','Confiança herdada somente de uma raiz Git externa não conta nessa leitura.',
    'não abre arquivo de autenticação, sessão ou credencial']) assert.ok(contas.includes(trecho),trecho);
  for(const trecho of ['RM-115','--perfil ID --atualizar','nunca cria `mcp_servers.orkastery`',
    'camada `.codex/` inteira','sem mostrar seus valores','config.toml.ork-backup',
    'Confiança herdada somente de uma raiz Git externa não conta nessa leitura.']) assert.ok(mcp.includes(trecho),trecho);
});

test('RM115-C08: roadmap, changelog, referências, guias e retratos publicam o mesmo contrato',()=>{
  const pagina=fs.readFileSync(path.join(RAIZ,'docs/roadmap/RM-115-consentimento-do-codex-sem-sessao-interativa.md'),'utf8');
  const indice=fs.readFileSync(path.join(RAIZ,'docs/roadmap/README.md'),'utf8');
  const changelog=fs.readFileSync(path.join(RAIZ,'CHANGELOG.md'),'utf8').split('## [0.6.21]')[0];
  for(const trecho of ['--perfil ID --atualizar','grava somente `trust_level = "trusted"`',
    'camada `.codex/` inteira','autenticação, adaptador, MCP, consentimento e prontidão']) assert.ok(pagina.includes(trecho),trecho);
  assert.match(indice,/\[RM-115\]\(RM-115-consentimento-do-codex-sem-sessao-interativa\.md\)/);
  assert.match(changelog,/Consentimento do Codex sem sessão interativa \(RM-115, alvo 0\.6\.22\)/);

  const lerFixture=(nome:string)=>JSON.parse(fs.readFileSync(path.join(RAIZ,'core/test/fixtures',nome),'utf8')) as Record<string,unknown>;
  const f2a=lerFixture('locale-f2a-pt-BR.json') as Record<string,string>;
  const f3b=lerFixture('locale-f3b-pt-BR.json') as Record<string,string>;
  const f3d=(lerFixture('locale-f3d-pt-BR.json').fabrica??{}) as Record<string,string>;
  assert.deepEqual(Object.entries(f2a).filter(([,v])=>v.includes('no Codex, --perfil ID --atualizar grava a confianca')).map(([k])=>k),[
    'ajuda cli: --help','ajuda cli: help','ajuda cli: sem comando','ajuda cli: thread --help','ajuda cli: comando desconhecido']);
  assert.deepEqual(Object.entries(f3b).filter(([,v])=>v.includes('Prontidao por perfil')).map(([k])=>k),['cli accounts: check']);
  assert.match(f3d['cli mcp: install sem opcoes'],/--perfil ID --atualizar somente install Codex/);
  assert.deepEqual(Object.entries(f3d).filter(([,v])=>v.includes('Confianca do projeto no perfil')).map(([k])=>k),
    ['cli mcp: install codex com perfil e atualizar']);
});
