/**
 * RM-083 (F1, C7): as mensagens e as correcoes novas do `docs verificar` e do `docs sincronizar` existem em pt-BR e em
 * ingles com os mesmos dados; o ingles nao tem frase em portugues fora dos identificadores do contrato, e nenhuma das
 * duas linguas tem travessao. O `--json` sai igual nas duas linguas, com o texto em pt-BR, e o texto impresso segue o
 * locale do comando. Os nomes comecam por "RM-083 F1 C7:", para os mutantes.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { commitar } from './apoio';
import { DOCS_EN, DOCS_PT_BR, MensagensDeDocs } from '../src/locale-docs';
import { EN, linhasEmPortugues, PT } from './locale-apoio';
import { CLI, git, projetoDaEntrega } from './rm083-f1-apoio';

const TRAVESSAO = String.fromCharCode(0x2014);
const COMMIT = 'abc1234', BASE = 'main', THREAD = 'ork-exemplo', MERGE = 'def5678', ID = 'RM-001';

/** As nove chaves novas, cada uma com os dados que ela leva nas duas linguas. */
const CHAVES: ReadonlyArray<[keyof MensagensDeDocs, (m: MensagensDeDocs) => string, string[]]> = [
  ['estadoProspectivo', (m) => m.estadoProspectivo(COMMIT, BASE), [COMMIT, `${BASE}..HEAD`, 'Mesclado']],
  ['estadoProspectivoCorrecao', (m) => m.estadoProspectivoCorrecao(BASE), [BASE]],
  ['prospectivoAusente', (m) => m.prospectivoAusente(THREAD, BASE), [THREAD, `${BASE}..HEAD`, 'estado.codigo Mesclado']],
  ['prospectivoAusenteCorrecao', (m) => m.prospectivoAusenteCorrecao(THREAD), [THREAD, 'ork docs sincronizar --escrever']],
  ['prospectivoAlheio', (m) => m.prospectivoAlheio(COMMIT, BASE, THREAD), [COMMIT, `${BASE}..HEAD`, `(sdlc.thread: ${THREAD})`]],
  ['prospectivoAlheioCorrecao', (m) => m.prospectivoAlheioCorrecao(BASE), [BASE, 'estado.codigo', 'evidencias.codigo.commit']],
  ['commitSemCandidato', (m) => m.commitSemCandidato(COMMIT, BASE, THREAD, MERGE, false), [COMMIT, BASE, THREAD, MERGE]],
  ['commitSemCandidatoCorrecao', (m) => m.commitSemCandidatoCorrecao(BASE, ID), [BASE, `ork docs sincronizar --escrever --so ${ID}`]],
  ['fontePosMerge', (m) => m.fontePosMerge(THREAD, BASE), [THREAD, `${BASE}..HEAD`]],
];

/** O CLI na lingua pedida, sem publicar a fabrica e sem despacho nem projeto fixado. */
function orkNaLingua(cwd: string, lingua: Record<string, string>, ...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, ORK_FABRICA_PUBLICAR: '0', ...lingua };
  for (const k of ['LC_ALL', 'LC_MESSAGES', 'ORK_PROJETO', 'ORK_PROJETO_EXPLICITO', 'ORK_DISPATCH_ID', 'ORK_DISPATCH_THREAD', 'ORK_CANAL']) {
    delete env[k];
  }
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env, timeout: 120000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

test('RM-083 F1 C7: as nove mensagens novas existem nas duas línguas, com os mesmos dados e sem travessão', () => {
  for (const [chave, montar, dados] of CHAVES) {
    assert.equal(typeof DOCS_PT_BR[chave], 'function', `${chave} falta no pt-BR`);
    assert.equal(typeof DOCS_EN[chave], 'function', `${chave} falta no inglês`);
    const pt = montar(DOCS_PT_BR), en = montar(DOCS_EN);
    assert.notEqual(en, pt, `${chave}: o inglês repete o pt-BR`);
    for (const d of dados) {
      assert.ok(pt.includes(d), `${chave} em pt-BR sem ${d}: ${pt}`);
      assert.ok(en.includes(d), `${chave} em inglês sem ${d}: ${en}`);
    }
    assert.ok(!pt.includes(TRAVESSAO) && !en.includes(TRAVESSAO), `${chave} com travessão`);
    assert.deepEqual(linhasEmPortugues(en), [], `${chave} em inglês com frase em português`);
  }
  // O item sem sdlc.thread e o aviso do PR de outra frente também vêm nas duas línguas.
  assert.ok(DOCS_PT_BR.prospectivoAlheio(COMMIT, BASE, '').endsWith('(sdlc.thread: vazio)'));
  assert.ok(DOCS_EN.prospectivoAlheio(COMMIT, BASE, '').endsWith('(sdlc.thread: empty)'));
  assert.ok(DOCS_PT_BR.commitSemCandidato(COMMIT, BASE, THREAD, MERGE, true).endsWith(' (no PR, aviso: o push da main reprova)'));
  assert.ok(DOCS_EN.commitSemCandidato(COMMIT, BASE, THREAD, MERGE, true).endsWith(' (in the PR, a warning: the push to main fails)'));
});

test('RM-083 F1 C7: o --json sai igual e em pt-BR nas duas línguas, e o texto impresso segue o locale do comando', () => {
  const e = projetoDaEntrega('rm083-c7-idiomas');
  try {
    commitar(e.wt, 'src/entrega.txt', 'a entrega\n', `feat(${e.thread}): a entrega`);
    const igual = (...args: string[]) => {
      const pt = orkNaLingua(e.wt, PT, ...args), en = orkNaLingua(e.wt, EN, ...args);
      assert.equal(en.stdout, pt.stdout, args.join(' '));
      assert.equal(en.status, pt.status);
      return pt.stdout;
    };

    // O PR que entrega a thread sem o estado: a mensagem e a correção novas.
    assert.ok(igual('docs', 'verificar', '--pr', '--json').includes(`"mensagem": "o PR entrega a thread ${e.thread}, e o item não traz`));
    const ausente = orkNaLingua(e.wt, EN, 'docs', 'verificar', '--pr');
    assert.equal(ausente.status, 2);
    assert.ok(ausente.stdout.includes(`the PR delivers thread ${e.thread}, and the item does not carry the post-merge state`), ausente.stdout);
    assert.ok(ausente.stdout.includes(`run \`ork docs sincronizar --escrever\` in the worktree of thread ${e.thread}`), ausente.stdout);

    // O sincronizar: a fonte da escrita pós-merge vai em pt-BR no --json e sai no locale no texto.
    const fonte = `estado pós-merge da thread ${e.thread}, candidato em main..HEAD`;
    assert.ok(igual('docs', 'sincronizar', '--json').includes(`"fonte": "${fonte}"`));
    const emIngles = orkNaLingua(e.wt, EN, 'docs', 'sincronizar').stdout;
    assert.ok(emIngles.includes(`(post-merge state of thread ${e.thread}, candidate in main..HEAD)`), emIngles);
    assert.deepEqual(linhasEmPortugues(emIngles, ['Não iniciado']), [], emIngles);
    assert.ok(orkNaLingua(e.wt, PT, 'docs', 'sincronizar').stdout.includes(`(${fonte})`));

    // A candidata gravada: o aviso de candidata nas duas línguas.
    assert.equal(orkNaLingua(e.wt, PT, 'docs', 'sincronizar', '--escrever').status, 0);
    git(e.wt, 'add', '--', 'docs');
    git(e.wt, 'commit', '-q', '-m', 'docs: o estado pós-merge');
    assert.ok(igual('docs', 'verificar', '--json').includes('"mensagem": "estado de candidata: o commit '));
    const aviso = orkNaLingua(e.wt, EN, 'docs', 'verificar');
    assert.equal(aviso.status, 0);
    assert.match(aviso.stdout, /candidate state: commit [0-9a-f]{7,} is in main\.\.HEAD, and Mesclado only holds once it enters main\n {12}→ merge the PR into main with a merge commit, without squash or rebase\n/);
    assert.deepEqual(linhasEmPortugues(aviso.stdout), [], aviso.stdout);
    assert.match(orkNaLingua(e.wt, PT, 'docs', 'verificar').stdout, /estado de candidata: o commit [0-9a-f]{7,} está em main\.\.HEAD/);
  } finally { e.limpar(); }
});
