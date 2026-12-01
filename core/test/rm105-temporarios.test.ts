import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { abrirTemporarioSupervisionado } from '../src/temporarios';
import { dirTemporario } from './apoio';
import { estadoProcesso, IdentidadeProcesso, identidadeProcesso } from '../src/adapters/codex-runner';
import { spawn } from 'node:child_process';
import { esperarEventoAssincrono } from './espera-evento';
import { RoundGuard } from '../src/security-scan/guard';
import { checkout } from '../src/security-scan/run';

function fixture(nome: string) {
  const raiz = dirTemporario(`rm105-${nome}`);
  return { raiz, limpar: () => fs.rmSync(raiz, { recursive: true, force: true }) };
}

function comTmpdir<T>(raiz: string, executar: () => T): T {
  const anterior = process.env.TMPDIR;
  process.env.TMPDIR = raiz;
  try { return executar(); }
  finally { if (anterior === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = anterior; }
}

function abrirComReaperObservavel(raiz: string, proprietario: IdentidadeProcesso,
  prefixo = 'ork-rm105-reaper-') {
  const modulo = path.resolve(__dirname, '../src/temporarios.js');
  let registro = '', terminou = false, codigo: number | null = null, erro = '';
  const temporario = abrirTemporarioSupervisionado({
    prefixo, raiz, proprietario,
    iniciarReaper: arquivo => {
      registro = arquivo;
      const reaper = spawn(process.execPath,
        ['-e', 'require(process.argv[1]).executarReaper(process.argv[2])', modulo, arquivo], { stdio: 'ignore' });
      reaper.once('error', falha => { erro = falha.message; terminou = true; });
      reaper.once('close', valor => { codigo = valor; terminou = true; });
    },
  });
  return { temporario, registro, terminou: () => terminou, codigo: () => codigo, erro: () => erro };
}

async function proprietarioObservavel() {
  const filho = spawn(process.execPath, ['-e', 'require("node:fs").writeSync(1,"pronto\\n");setInterval(()=>{},1000)'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let pronto = false, terminou = false, erro = '';
  filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte: string) => { pronto ||= parte.includes('\n'); });
  filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte: string) => { erro += parte; });
  filho.once('close', () => { terminou = true; });
  await esperarEventoAssincrono(() => pronto || null, 'início do proprietário',
    { falhaTerminal: () => terminou ? erro || 'proprietário terminou antes da aquisição' : null });
  const identidade = filho.pid ? identidadeProcesso(filho.pid) : null;
  assert.ok(identidade);
  return { filho, identidade, terminou: () => terminou, erro: () => erro };
}

test('RM-105 proprietario persiste diagnostico antes de remover', () => {
  const f = fixture('diagnostico');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const sentinela = path.join(temporario.caminho, 'sentinela');
    fs.writeFileSync(sentinela, 'presente');
    let observou = false;
    temporario.fechar(() => { observou = fs.readFileSync(sentinela, 'utf8') === 'presente'; });
    assert.equal(observou, true);
    assert.equal(fs.existsSync(temporario.caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 proprietario desfaz criacao parcial quando a aquisicao falha', () => {
  const f = fixture('aquisicao');
  try {
    assert.throws(() => abrirTemporarioSupervisionado({
      prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {},
      criar: (caminho) => { fs.mkdirSync(caminho); throw new Error('falha injetada'); },
    }), /falha injetada/);
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally { f.limpar(); }
});

test('RM-105 plataforma sem identidade adquire e fecha temporario local sem sobra', () => {
  const f = fixture('sem-identidade');
  try {
    let reapers = 0;
    const temporario = abrirTemporarioSupervisionado({
      prefixo: 'ork-rm105-', raiz: f.raiz,
      identidadeDoProcesso: () => null,
      iniciarReaper: () => { reapers++; },
    });
    assert.equal(temporario.supervisionado, false);
    assert.equal(reapers, 0);
    assert.deepEqual(fs.readdirSync(f.raiz), [path.basename(temporario.caminho)]);

    temporario.associarConsumidor(null);
    assert.throws(() => temporario.fechar(), /consumidor local sem prova de término/);
    assert.equal(fs.existsSync(temporario.caminho), true);
    temporario.confirmarConsumidorEncerrado(null);
    temporario.fechar();
    assert.deepEqual(fs.readdirSync(f.raiz), []);

    for (const tipo of ['diretorio', 'link'] as const) {
      const trocado = abrirTemporarioSupervisionado({
        prefixo: 'ork-rm105-', raiz: f.raiz, identidadeDoProcesso: () => null,
      });
      const original = `${trocado.caminho}-original`;
      const protegido = path.join(f.raiz, `protegido-${tipo}`);
      fs.renameSync(trocado.caminho, original);
      fs.mkdirSync(protegido);
      if (tipo === 'diretorio') {
        fs.mkdirSync(trocado.caminho);
        fs.writeFileSync(path.join(trocado.caminho, 'conteudo-trocado'), 'preservar');
      } else {
        fs.writeFileSync(path.join(protegido, 'conteudo-trocado'), 'preservar');
        fs.symlinkSync(protegido, trocado.caminho);
      }
      assert.throws(() => trocado.fechar(), /caminho substituído/);
      const conteudo = tipo === 'diretorio'
        ? path.join(trocado.caminho, 'conteudo-trocado')
        : path.join(protegido, 'conteudo-trocado');
      assert.equal(fs.readFileSync(conteudo, 'utf8'), 'preservar');
      fs.rmSync(trocado.caminho, { recursive: true, force: true });
      fs.rmSync(original, { recursive: true, force: true });
      fs.rmSync(protegido, { recursive: true, force: true });
    }

    assert.throws(() => abrirTemporarioSupervisionado({
      prefixo: 'ork-rm105-', raiz: f.raiz,
      identidadeDoProcesso: () => null,
      criar: caminho => { fs.mkdirSync(caminho); throw new Error('falha local injetada'); },
    }), /falha local injetada/);
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally { f.limpar(); }
});

test('RM-105 proprietario nao segue link', () => {
  const f = fixture('link');
  try {
    const fora = path.join(f.raiz, 'fora');
    fs.mkdirSync(fora);
    const sentinela = path.join(fora, 'sentinela');
    fs.writeFileSync(sentinela, 'preservar');
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-rm105-', raiz: f.raiz, iniciarReaper: () => {} });
    const original = `${temporario.caminho}-original`;
    fs.renameSync(temporario.caminho, original);
    fs.symlinkSync(fora, temporario.caminho);
    assert.throws(() => temporario.fechar(), /caminho substituído/);
    assert.equal(fs.readFileSync(sentinela, 'utf8'), 'preservar');
    fs.unlinkSync(temporario.caminho);
    fs.rmSync(original, { recursive: true, force: true });
  } finally { f.limpar(); }
});

test('RM-105 reaper encerra e retira somente o registro quando o caminho sumiu', async () => {
  const f = fixture('reaper-ausente');
  const dono = await proprietarioObservavel();
  try {
    const observado = abrirComReaperObservavel(f.raiz, dono.identidade);
    fs.rmSync(observado.temporario.caminho, { recursive: true, force: false });
    dono.filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => dono.terminou() || null, 'término do proprietário');
    await esperarEventoAssincrono(() => observado.terminou() || null, 'término do reaper sem caminho',
      { falhaTerminal: () => observado.erro() || null });
    assert.equal(observado.codigo(), 0);
    assert.equal(fs.existsSync(observado.registro), false);
  } finally {
    if (!dono.terminou()) dono.filho.kill('SIGKILL');
    f.limpar();
  }
});

test('RM-105 reaper encerra com diagnostico quando o caminho mudou de identidade', async () => {
  const f = fixture('reaper-trocado');
  const dono = await proprietarioObservavel();
  try {
    const fora = path.join(f.raiz, 'fora');
    fs.mkdirSync(fora);
    fs.writeFileSync(path.join(fora, 'sentinela'), 'preservar');
    const observado = abrirComReaperObservavel(f.raiz, dono.identidade);
    const original = `${observado.temporario.caminho}-original`;
    fs.renameSync(observado.temporario.caminho, original);
    fs.symlinkSync(fora, observado.temporario.caminho);
    dono.filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => dono.terminou() || null, 'término do proprietário');
    await esperarEventoAssincrono(() => observado.terminou() || null, 'término do reaper com caminho trocado',
      { falhaTerminal: () => observado.erro() || null });
    assert.equal(observado.codigo(), 0);
    assert.equal(fs.existsSync(observado.registro), true);
    assert.equal(fs.readFileSync(path.join(fora, 'sentinela'), 'utf8'), 'preservar');
    fs.unlinkSync(observado.temporario.caminho);
    fs.rmSync(original, { recursive: true, force: false });
    fs.rmSync(observado.registro, { force: true });
  } finally {
    if (!dono.terminou()) dono.filho.kill('SIGKILL');
    f.limpar();
  }
});

test('RM-105 verify concluido remove temporarios', () => {
  const f = fixture('verify-concluido');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const caminho = temporario.caminho;
    temporario.fechar();
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 verify com falha remove temporarios', () => {
  const f = fixture('verify-falha');
  let caminho = '';
  try {
    try {
      const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
      caminho = temporario.caminho;
      try { throw new Error('falha da rodada'); } finally { temporario.fechar(); }
    } catch (erro) { assert.match(String(erro), /falha da rodada/); }
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 diagnostico persiste no estado da thread', () => {
  const f = fixture('verify-diagnostico');
  try {
    const estado = path.join(f.raiz, 'verify-run.json');
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const caminho = temporario.caminho;
    temporario.fechar(() => fs.writeFileSync(estado, JSON.stringify({ recurso: path.basename(caminho), estado: 'fechado' })));
    assert.deepEqual(JSON.parse(fs.readFileSync(estado, 'utf8')), { recurso: path.basename(caminho), estado: 'fechado' });
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
});

test('RM-105 verify sem prova de fechamento nao sai verde', () => {
  const f = fixture('verify-sem-prova');
  try {
    const temporario = abrirTemporarioSupervisionado({ prefixo: 'ork-verify-tmp-', raiz: f.raiz, iniciarReaper: () => {} });
    const vivo = identidadeProcesso(process.pid);
    assert.ok(vivo);
    temporario.associarConsumidor(vivo);
    assert.throws(() => temporario.fechar(), /consumidor sem prova de término/);
    assert.equal(fs.existsSync(temporario.caminho), true);
    fs.rmSync(temporario.caminho, { recursive: true, force: true });
  } finally { f.limpar(); }
});

async function provarInterrupcao(prefixo: string, nome: string): Promise<void> {
  const f = fixture(nome);
  let terminal = false;
  try {
    const filho = spawn(process.execPath, ['-e', 'require("node:fs").writeSync(1, "adquirir\\n"); setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let saida = '', erro = '';
    filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte: string) => { saida += parte; });
    filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte: string) => { erro += parte; });
    filho.once('close', () => { terminal = true; });
    await esperarEventoAssincrono(() => saida.includes('\n') || null,
      'aquisição do temporário', { falhaTerminal: () => terminal ? erro || 'processo terminou sem publicar aquisição' : null });
    const proprietario = filho.pid ? identidadeProcesso(filho.pid) : null;
    assert.ok(proprietario);
    const observado = abrirComReaperObservavel(f.raiz, proprietario, prefixo);
    const caminho = observado.temporario.caminho;
    const registro = observado.registro;
    assert.equal(fs.existsSync(caminho), true);
    filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => terminal || null, 'término do produtor');
    await esperarEventoAssincrono(() => !fs.existsSync(registro) || null, 'fechamento do registro pelo reaper',
      { falhaTerminal: () => observado.terminou() ? observado.erro() || 'reaper encerrou sem fechar o registro' : null });
    assert.equal(fs.existsSync(caminho), false);
  } finally { f.limpar(); }
}

test('RM-105 verify interrompido remove temporarios', async () => {
  await provarInterrupcao('ork-verify-tmp-', 'verify-interrompido');
});

test('RM-105 baseline interrompida remove temporarios', async () => {
  await provarInterrupcao('ork-verify-tmp-', 'baseline-interrompida');
});

test('RM-105 security scan concluido remove temporarios', () => {
  const f = fixture('scan-concluido');
  try {
    comTmpdir(f.raiz, () => {
      const guard = new RoundGuard(f.raiz);
      const saida = guard.criarSaida();
      fs.writeFileSync(path.join(saida, 'resultado'), 'normalizado');
      guard.close();
      assert.equal(fs.existsSync(saida), false);
      assert.equal(fs.readdirSync(f.raiz).length, 0);
    });
  } finally { f.limpar(); }
});

test('RM-105 security scan com falha remove temporarios', () => {
  const f = fixture('scan-falha');
  try {
    comTmpdir(f.raiz, () => {
      const guard = new RoundGuard(f.raiz);
      let arvore = '';
      try {
        assert.throws(() => { arvore = checkout(f.raiz, 'referencia-ausente', guard); }, /worktree-failed/);
      } finally { guard.close(); }
      assert.equal(arvore, '');
      assert.deepEqual(fs.readdirSync(f.raiz), []);
    });
  } finally { f.limpar(); }
});

test('RM-105 close com ferramenta viva e lider filho direto conclui registros por evento', async () => {
  const f = fixture('scan-close-filho-direto');
  const ferramenta = path.join(f.raiz, 'ferramenta.cjs');
  const pronto = path.join(f.raiz, 'ferramenta-pronta');
  let terminal = false, codigo: number | null = null, filho: ReturnType<typeof spawn> | null = null, erro = '';
  try {
    fs.writeFileSync(ferramenta,
      `require('node:fs').writeFileSync(${JSON.stringify(pronto)},String(process.pid));setInterval(()=>{},1000);`);
    const modulo = path.resolve(__dirname, '../src/security-scan/guard.js');
    const programa = `const fs=require("node:fs"),{spawn}=require("node:child_process"),` +
      `{RoundGuard}=require(${JSON.stringify(modulo)});` +
      `const g=new RoundGuard(${JSON.stringify(f.raiz)}),s=g.criarSaida(),p=g.pgidFile(),` +
      `f=spawn(process.execPath,[${JSON.stringify(ferramenta)}],{detached:true,stdio:"ignore"});` +
      `if(!f.pid)throw new Error("ferramenta sem pid");fs.writeFileSync(p,String(f.pid));` +
      `const observar=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(pronto)}))return;clearInterval(observar);` +
      `g.close();fs.writeSync(1,JSON.stringify({guard:g.dir,saida:s})+"\\n");},1);`;
    const processo = spawn(process.execPath, ['-e', programa],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: f.raiz } });
    filho = processo;
    let saida = '';
    processo.stdout.setEncoding('utf8'); processo.stdout.on('data', (parte: string) => { saida += parte; });
    processo.stderr.setEncoding('utf8'); processo.stderr.on('data', (parte: string) => { erro += parte; });
    processo.once('close', valor => { codigo = valor; terminal = true; });
    const evento = await esperarEventoAssincrono(() => saida.includes('\n')
      ? JSON.parse(saida.trim()) as { guard: string; saida: string } : null,
    'evento de fechamento do guard', { falhaTerminal: () => terminal ? erro || 'processo terminou sem fechar o guard' : null });
    assert.equal(fs.existsSync(evento.saida), false);
    assert.equal(fs.existsSync(evento.guard), false);
    assert.deepEqual(fs.readdirSync(f.raiz).filter(nome => /^\.ork-temporario-.+\.json$/.test(nome)), []);
    await esperarEventoAssincrono(() => terminal || null, 'término do dono depois do fechamento');
    assert.equal(codigo, 0, erro);

    const guardSemPermissao = new RoundGuard(f.raiz);
    const saidaSemPermissao = guardSemPermissao.criarSaida();
    const pgidSemPermissao = 987654321;
    fs.writeFileSync(guardSemPermissao.pgidFile(), String(pgidSemPermissao));
    const matar = process.kill;
    process.kill = ((pid: number, sinal?: NodeJS.Signals | number): true => {
      if (pid !== -pgidSemPermissao) return matar(pid, sinal);
      if (sinal === 'SIGKILL') return true;
      throw Object.assign(new Error('grupo sem permissão'), { code: 'EPERM' });
    }) as typeof process.kill;
    try { assert.doesNotThrow(() => guardSemPermissao.close()); }
    finally { process.kill = matar; }
    assert.equal(fs.existsSync(saidaSemPermissao), false);
    assert.equal(fs.existsSync(guardSemPermissao.dir), false);
    assert.deepEqual(fs.readdirSync(f.raiz).filter(nome => /^\.ork-temporario-.+\.json$/.test(nome)), []);
  } finally {
    if (filho && !terminal) filho.kill('SIGKILL');
    if (fs.existsSync(pronto)) {
      const pid = Number(fs.readFileSync(pronto, 'utf8'));
      if (pid > 1) try { process.kill(-pid, 'SIGKILL'); } catch { /* o close já encerrou o grupo */ }
    }
    f.limpar();
  }
});

test('RM-105 security scan interrompido remove temporarios', async () => {
  const f = fixture('scan-interrompido');
  let terminal = false;
  let consumidor: IdentidadeProcesso | null = null;
  try {
    const modulo = path.resolve(__dirname, '../src/security-scan/guard.js');
    const ferramenta = path.join(f.raiz, 'ferramenta.cjs');
    const pronto = path.join(f.raiz, 'ferramenta-pronta');
    const violacao = path.join(f.raiz, 'pasta-sumiu-com-consumidor-vivo');
    fs.writeFileSync(ferramenta, `const fs=require('node:fs');const [saida,pronto,violacao]=process.argv.slice(2);` +
      `fs.writeFileSync(pronto,String(process.pid));setInterval(()=>{if(!fs.existsSync(saida))fs.writeFileSync(violacao,'falha');},1);`);
    const programa = `const fs=require("node:fs"),{spawn}=require("node:child_process"),` +
      `{RoundGuard,launcherArgs}=require(${JSON.stringify(modulo)});` +
      `const g=new RoundGuard(${JSON.stringify(f.raiz)}),s=g.criarSaida(),p=g.pgidFile();` +
      `spawn(process.execPath,launcherArgs(p,600000,process.execPath,[${JSON.stringify(ferramenta)},s,${JSON.stringify(pronto)},${JSON.stringify(violacao)}]),{stdio:"ignore"});` +
      `fs.writeSync(1,JSON.stringify({guard:g.dir,saida:s})+"\\n");setInterval(()=>{},1000);`;
    const filho = spawn(process.execPath, ['-e', programa],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: f.raiz } });
    let saida = '', erro = '';
    filho.stdout.setEncoding('utf8'); filho.stdout.on('data', (parte: string) => { saida += parte; });
    filho.stderr.setEncoding('utf8'); filho.stderr.on('data', (parte: string) => { erro += parte; });
    filho.once('close', () => { terminal = true; });
    const evento = await esperarEventoAssincrono(() => saida.includes('\n') ? JSON.parse(saida.trim()) as { guard: string; saida: string } : null,
      'aquisição do scan', { falhaTerminal: () => terminal ? erro || 'scan terminou sem publicar aquisição' : null });
    await esperarEventoAssincrono(() => fs.existsSync(pronto) || null, 'início da ferramenta',
      { falhaTerminal: () => terminal ? erro || 'scan terminou antes da ferramenta' : null });
    consumidor = identidadeProcesso(Number(fs.readFileSync(pronto, 'utf8')));
    assert.ok(consumidor);
    filho.kill('SIGTERM');
    await esperarEventoAssincrono(() => terminal || null, 'término do scan');
    await esperarEventoAssincrono(() => {
      if (estadoProcesso(consumidor) === 'ausente') return true;
      if (!fs.existsSync(evento.saida)) throw new Error('saída removida com a ferramenta viva');
      return null;
    }, 'término da ferramenta antes da saída');
    await esperarEventoAssincrono(() => !fs.existsSync(evento.guard) || null, 'fechamento do guard pelo reaper',
      { falhaTerminal: () => fs.existsSync(violacao) ? 'saída removida com a ferramenta viva' : null });
    assert.equal(fs.existsSync(evento.saida), false);
    assert.equal(fs.existsSync(violacao), false);
    assert.deepEqual(fs.readdirSync(f.raiz).filter(nome => /^\.ork-temporario-.+\.json$/.test(nome)), []);
  } finally {
    if (consumidor) {
      try { process.kill(-consumidor.pid, 'SIGKILL'); }
      catch (erro) { if ((erro as NodeJS.ErrnoException).code !== 'ESRCH') throw erro; }
      await esperarEventoAssincrono(() => {
        try { process.kill(-consumidor!.pid, 0); return null; }
        catch (erro) {
          if ((erro as NodeJS.ErrnoException).code === 'ESRCH') return true;
          throw erro;
        }
      }, 'término do grupo da ferramenta no finally');
    }
    f.limpar();
  }
});

test('RM-105 security scan interrompido sem identidade remove pasta do guard', async () => {
  const f = fixture('scan-interrompido-sem-identidade');
  const modulo = path.resolve(__dirname, '../src/security-scan/guard.js');
  const preload = path.resolve(__dirname, 'identidade-processo-indisponivel.js');
  let terminal = false, filho: ReturnType<typeof spawn> | null = null, reaper: IdentidadeProcesso | null = null;
  try {
    const programa = `const fs=require("node:fs"),cp=require("node:child_process"),spawn=cp.spawn;let reaper=0;` +
      `cp.spawn=(bin,args,opcoes)=>{const p=spawn(bin,args,opcoes);if(args[1]==="reap")reaper=p.pid;return p;};` +
      `const {RoundGuard}=require(${JSON.stringify(modulo)});` +
      `const g=new RoundGuard(${JSON.stringify(f.raiz)}),s=g.criarSaida();` +
      `fs.writeSync(1,JSON.stringify({guard:g.dir,saida:s,reaper})+"\\n");setInterval(()=>{},1000);`;
    const processo = spawn(process.execPath, ['-e', programa], { stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env,
      TMPDIR: f.raiz,
      NODE_OPTIONS: `--require=${preload}`,
      ORK_TESTE_IDENTIDADE_PROCESSO_INDISPONIVEL: '1',
    } });
    filho = processo;
    let saida = '', erro = '';
    processo.stdout.setEncoding('utf8'); processo.stdout.on('data', (parte: string) => { saida += parte; });
    processo.stderr.setEncoding('utf8'); processo.stderr.on('data', (parte: string) => { erro += parte; });
    processo.once('close', () => { terminal = true; });
    const evento = await esperarEventoAssincrono(() => saida.includes('\n')
      ? JSON.parse(saida.trim()) as { guard: string; saida: string; reaper: number } : null,
    'aquisição do guard sem identidade',
    { falhaTerminal: () => terminal ? erro || 'scan terminou sem publicar aquisição' : null });
    reaper = identidadeProcesso(evento.reaper);
    assert.ok(reaper);
    assert.equal(fs.existsSync(evento.guard), true);
    assert.equal(fs.existsSync(evento.saida), true);
    assert.deepEqual(fs.readdirSync(f.raiz).filter(nome => /^\.ork-temporario-.+\.json$/.test(nome)), []);
    processo.kill('SIGTERM');
    await esperarEventoAssincrono(() => terminal || null, 'término do scan sem identidade');
    await esperarEventoAssincrono(() => estadoProcesso(reaper) === 'ausente' || null,
      'término do reaper do guard sem identidade');
    assert.equal(fs.existsSync(evento.guard), false);
    assert.equal(fs.existsSync(evento.saida), false);
    assert.deepEqual(fs.readdirSync(f.raiz), []);
  } finally {
    if (filho && !terminal) filho.kill('SIGKILL');
    if (reaper && estadoProcesso(reaper) === 'vivo') process.kill(reaper.pid, 'SIGKILL');
    f.limpar();
  }
});
