/**
 * RM-121 F6a: o bloco `memory.team` do manifesto e a leitura das memórias obrigatórias da instância do Time.
 *
 * A leitura é síncrona (o despacho da fase é síncrono): a ponte roda num processo filho com tempo-limite, e a
 * instância do Time falsa roda em outro processo. O valor do token nunca aparece em argv, motivo ou resultado.
 */
import { strict as assert } from 'node:assert';
import { after, before, test } from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { carregarManifesto } from '../src/manifest';
import { comandoDaPonte, lerObrigatoriasDoTime } from '../src/memoria-do-time';
import type { Manifesto } from '../src/types';

const root = path.resolve(__dirname, '../../..');
const corpus = path.join(root, 'core/test/fixtures/team-memory-v1.json');
const falso = path.join(root, 'core/test/fixtures/time-servidor-falso.mjs');
let servidor: ChildProcess;
let url = '';

before(async () => {
  servidor = spawn(process.execPath, [falso, corpus], { cwd: path.join(root, 'core'), stdio: ['ignore', 'pipe', 'inherit'] });
  const porta = await new Promise<string>((ok) => servidor.stdout!.once('data', (d) => ok(String(d).trim())));
  url = `http://127.0.0.1:${porta}/mcp`;
});
after(() => { servidor.kill(); });

const manifesto = (extra: Partial<NonNullable<Manifesto['memory']['team']>> = {}) => ({
  memory: { team: { url, token_env: 'ORK_TIME_TESTE', team_id: 'team-example', timeout_ms: 3000, ...extra } },
} as unknown as Pick<Manifesto, 'memory'>);
const ler = (token: string | undefined, extra = {}) =>
  lerObrigatoriasDoTime(manifesto(extra), token === undefined ? { ORK_TIME_HOSTS: '127.0.0.1' } : { ORK_TIME_TESTE: token, ORK_TIME_HOSTS: '127.0.0.1' });

const BASE = `project:\n  name: "exemplo"\n  abbrev: "exe"\nmemory:\n  mode: files\n`;
function carregar(bloco: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-time-'));
  try {
    fs.writeFileSync(path.join(dir, 'orkastery.yaml'), BASE + bloco);
    const c = carregarManifesto(dir);
    assert.ok(c);
    return c;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const TEAM = `  team:\n    url: "https://time.example/mcp"\n    token_env: "ORK_TIME_EXEMPLO"\n    team_id: "time-exemplo"\n`;

test('RM121-F6a: manifesto aceita memory.team e põe timeout_ms padrão 3000', () => {
  const c = carregar(TEAM);
  assert.deepEqual(c.erros, []);
  assert.deepEqual(c.manifesto.memory.team,
    { url: 'https://time.example/mcp', token_env: 'ORK_TIME_EXEMPLO', team_id: 'time-exemplo', timeout_ms: 3000 });
});

test('RM121-F6a: sem o bloco, memory não ganha a chave team', () => {
  const c = carregar('');
  assert.deepEqual(c.erros, []);
  assert.ok(!('team' in c.manifesto.memory));
});

test('RM121-F6a: token_env só aceita NOME de variável, e o erro não repete o valor', () => {
  const valorFalso = ['glpat', 'x'.repeat(20)].join('-');
  for (const valor of ['https://user:senha@host', valorFalso, 'minusculo']) {
    const c = carregar(TEAM.replace('"ORK_TIME_EXEMPLO"', JSON.stringify(valor)));
    assert.ok(c.erros.some(e => e.startsWith('memory.team.token_env')), `${valor.slice(0, 5)}... aceito`);
    assert.ok(!c.erros.join('\n').includes(valor));
  }
});

test('RM121-F6a: url só https, exceto http://127.0.0.1; timeout_ms de 500 a 15000; chave desconhecida reprova', () => {
  assert.ok(carregar(TEAM.replace('https://time.example', 'http://time.example')).erros.some(e => e.startsWith('memory.team.url')));
  assert.deepEqual(carregar(TEAM.replace('https://time.example', 'http://127.0.0.1:8080')).erros, []);
  assert.ok(carregar(TEAM + '    timeout_ms: 100\n').erros.some(e => e.startsWith('memory.team.timeout_ms')));
  assert.ok(carregar(TEAM + '    token: "x"\n').erros.some(e => e.startsWith('memory.team.token nao existe')));
  assert.ok(carregar(TEAM.replace('    team_id: "time-exemplo"\n', '')).erros.some(e => e.startsWith('memory.team.team_id')));
});

test('RM121-F6a: sem bloco a leitura fica desligada', () => {
  const r = lerObrigatoriasDoTime({ memory: {} } as unknown as Pick<Manifesto, 'memory'>, {});
  assert.equal(r.estado, 'desligado');
  assert.deepEqual(r.registros, []);
});

test('RM121-F6a: token vazio ou ausente não chama a ponte', () => {
  for (const t of [undefined, '']) {
    const r = ler(t);
    assert.equal(r.estado, 'falha');
    assert.equal(r.motivo, 'time.sem-token');
    assert.equal(r.latenciaMs, 0);
  }
});

test('RM121-F6a: membro lê as obrigatórias válidas do Time', () => {
  const r = ler('tok-membro');
  assert.equal(r.estado, 'ok', String(r.motivo));
  assert.equal(r.tenantId, 'synthetic');
  assert.equal(r.teamId, 'team-example');
  assert.deepEqual(r.registros.map(x => x.id), ['mem-a']);
  assert.equal(r.descartados, 0);
});

test('RM121-F6a: a ponte manda o team_id do manifesto, como pede o contrato público do orkmind', () => {
  assert.equal(ler('tok-membro').estado, 'ok');
  const outro = ler('tok-membro', { team_id: 'outro-time' });
  assert.equal(outro.estado, 'falha');
  assert.equal(outro.motivo, 'time.falha');
});

test('RM121-F6a: resposta maior que o buffer do pipe chega inteira', () => {
  const r = ler('tok-grande');
  assert.equal(r.estado, 'ok', String(r.motivo));
  assert.equal(r.registros.length, 20);
});

test('RM121-F6a: 401, 403 e 503 viram motivos tipados', () => {
  assert.equal(ler('tok-fora').motivo, 'time.proibido');
  assert.equal(ler('tok-503').motivo, 'time.indisponivel');
  const semToken = lerObrigatoriasDoTime(manifesto(), { ORK_TIME_TESTE: ' ', ORK_TIME_HOSTS: '127.0.0.1' });
  assert.equal(semToken.motivo, 'time.sem-token');
});

test('RM121-F6a: porta fechada vira time.indisponivel', () => {
  const r = ler('tok-membro', { url: 'http://127.0.0.1:9/mcp' });
  assert.equal(r.estado, 'falha');
  assert.equal(r.motivo, 'time.indisponivel');
});

test('RM121-F6a: servidor que não responde termina no timeout_ms', () => {
  const r = ler('tok-lento', { timeout_ms: 800 });
  assert.equal(r.motivo, 'time.tempo-esgotado');
  assert.ok(r.latenciaMs < 800 + 1000, `${r.latenciaMs} ms`);
});

test('RM121-F6a: registro fora do contrato é descartado e contado', () => {
  const r = ler('tok-sujo');
  assert.equal(r.estado, 'ok');
  assert.deepEqual(r.registros.map(x => x.id), ['mem-a']);
  assert.equal(r.descartados, 2);
});

test('RM121-F6a: resposta de outro time é recusada', () => {
  assert.equal(ler('tok-outro-time').motivo, 'time.resposta-invalida');
});

test('RM121-F6a: o token vai à ponte só pelo ambiente, nunca pelo argv, e não aparece no resultado', () => {
  const segredo = 'tok-membro';
  const c = comandoDaPonte(manifesto().memory.team!, segredo, { PATH: '/bin', HOME: '/h', OUTRO_SEGREDO: 'x' });
  assert.ok(!c.args.join(' ').includes(segredo));
  assert.ok(!c.input.includes(segredo));
  assert.deepEqual(Object.keys(c.env).sort(), ['HOME', 'ORK_TIME_TOKEN', 'PATH']);
  for (const t of [segredo, 'tok-fora', 'tok-lento']) {
    assert.ok(!JSON.stringify(ler(t, { timeout_ms: 800 })).includes(t));
  }
});

test('RM121-F6a: proxy e CA da empresa chegam à ponte; nada mais do ambiente do dev', () => {
  const env = { PATH: '/bin', HOME: '/h', HTTPS_PROXY: 'http://proxy.example:3128', https_proxy: 'http://proxy.example:3128',
    NO_PROXY: 'localhost,.example', no_proxy: 'localhost,.example', NODE_EXTRA_CA_CERTS: '/etc/ssl/empresa.pem',
    OUTRO_SEGREDO: 'nao-vai', GITLAB_TOKEN: 'nao-vai' };
  const c = comandoDaPonte(manifesto().memory.team!, 'tok', env);
  assert.deepEqual(Object.keys(c.env).sort(), ['HOME', 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY', 'NO_PROXY',
    'ORK_TIME_TOKEN', 'PATH', 'https_proxy', 'no_proxy']);
  assert.equal(c.env.HTTPS_PROXY, env.HTTPS_PROXY);
  assert.equal(c.env.NODE_EXTRA_CA_CERTS, env.NODE_EXTRA_CA_CERTS);
  // O fetch nativo do Node só segue HTTPS_PROXY com NODE_USE_ENV_PROXY=1 (Node 22.21+ e 24.5+).
  assert.equal(c.env.NODE_USE_ENV_PROXY, '1');
  const semProxy = comandoDaPonte(manifesto().memory.team!, 'tok', { PATH: '/bin', HOME: '/h', NODE_EXTRA_CA_CERTS: '/ca.pem' });
  assert.deepEqual(Object.keys(semProxy.env).sort(), ['HOME', 'NODE_EXTRA_CA_CERTS', 'ORK_TIME_TOKEN', 'PATH']);
  const desligado = comandoDaPonte(manifesto().memory.team!, 'tok', { HTTPS_PROXY: 'http://p:1', NODE_USE_ENV_PROXY: '0' });
  assert.equal(desligado.env.NODE_USE_ENV_PROXY, '0', 'a escolha explícita do dev vale');
});

test('RM121-F6a: token_env só aceita o prefixo ORK_TIME_, para o manifesto não apontar outro segredo do dev', () => {
  for (const nome of ['GITHUB_TOKEN', 'GITLAB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'OPENAI_API_KEY', 'ORK_TIME']) {
    const c = carregar(TEAM.replace('"ORK_TIME_EXEMPLO"', JSON.stringify(nome)));
    assert.ok(c.erros.some(e => e.startsWith('memory.team.token_env')), `${nome} aceito`);
  }
});

test('RM121-F6a: host fora de ORK_TIME_HOSTS não recebe o token (nem processo filho)', () => {
  for (const hosts of [undefined, '', 'outro.example', 'time.example']) {
    const env: NodeJS.ProcessEnv = { ORK_TIME_TESTE: 'tok-membro' };
    if (hosts !== undefined) env.ORK_TIME_HOSTS = hosts;
    const r = lerObrigatoriasDoTime(manifesto(), env);
    assert.equal(r.estado, 'falha', String(hosts));
    assert.equal(r.motivo, 'time.host-nao-autorizado', String(hosts));
    assert.equal(r.latenciaMs, 0, 'sem processo filho');
  }
  const r = lerObrigatoriasDoTime(manifesto(), { ORK_TIME_TESTE: 'tok-membro', ORK_TIME_HOSTS: 'outro.example, 127.0.0.1' });
  assert.equal(r.estado, 'ok');
});
