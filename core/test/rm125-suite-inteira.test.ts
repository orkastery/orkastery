/**
 * RM-125 (issue #374): a regra `suite-inteira` acusa o comando que executa a suite, e nao o texto que a cita.
 *
 * RM125-TEXTO e RM125-IMPRESSO falham na regra anterior, que julgava o texto cru. RM125-REAL e RM125-LIMITE passam nas
 * duas e protegem o que nao pode mudar; os mutantes de `mutantes/rm125-suite-inteira.json` provam que eles detectam a perda.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { analisarComando } from '../src/claim-lint';

const regras = (comando: string, base?: string) => analisarComando(comando, base).map((a) => a.regra);
const livres = (comandos: readonly string[]) => {
  for (const comando of comandos) assert.deepEqual(regras(comando), [], comando);
};
const acusados = (comandos: readonly string[]) => {
  for (const comando of comandos) assert.ok(regras(comando).includes('suite-inteira'), comando);
};

// Os seis comandos do pedido, um caso para cada, com o nome literal.

test('RM125-TEXTO: pedido grep -q "cd pkg && npm test" pkg/README.md', () => {
  assert.deepEqual(analisarComando('grep -q "cd pkg && npm test" pkg/README.md'), []);
});

test('RM125-REAL: pedido npm test', () => {
  assert.deepEqual(regras('npm test'), ['suite-inteira']);
});

test('RM125-REAL: pedido npm run test', () => {
  assert.deepEqual(regras('npm run test'), ['suite-inteira']);
});

test('RM125-REAL: pedido npm --prefix x test', () => {
  assert.deepEqual(regras('npm --prefix x test'), ['suite-inteira']);
});

test('RM125-REAL: pedido cd x && npm test', () => {
  assert.deepEqual(regras('cd x && npm test'), ['suite-inteira']);
});

test("RM125-REAL: pedido bash -lc 'cd x && npm test'", () => {
  assert.deepEqual(regras("bash -lc 'cd x && npm test'"), ['suite-inteira']);
});

// Texto que nenhum programa executa.

test('RM125-TEXTO: o padrao de uma busca e dado', () => {
  livres([
    "grep -q 'npm test' README.md",
    'egrep -q "npm test" README.md',
    'fgrep -q "npm run test" README.md',
    '/usr/bin/grep -q "npm test" README.md',
    'git grep -q "npm test"',
    'git -C x grep -q "npm test" -- docs',
    'timeout 5 grep -q "npm test" README.md',
    'env -u A LC_ALL=C grep -q "npm test" README.md',
    'cat README.md | grep -q "npm test"',
    '! grep -q "npm test" README.md',
    'if grep -q "npm test" README.md; then exit 1; fi',
    'for f in a.md b.md; do grep -q "npm test" "$f" || exit 1; done',
    'find docs -name "*.md" | xargs grep -l "npm test"',
    'grep -q -- --prefix core/x.ts && grep -qF "npm --prefix x test" core/x.ts',
    'grep -q x <<< "npm test"',
    'grep -c "npm test" README.md 2>/dev/null',
    '[[ "$a" == b && "$c" == "npm test" ]]',
  ]);
  assert.deepEqual(regras('rg "npm test" README.md'), ['binario-rg']);
});

test('RM125-TEXTO: o texto que imita estrutura do shell continua dado', () => {
  livres([
    'grep -q "a; npm test" README.md',
    'grep -q "a | npm test" README.md',
    "grep -q '$(npm test)' README.md",
    "grep -q '`npm test`' README.md",
    'grep -q "\\$(npm test)" README.md',
    'grep -q "# npm test" README.md',
  ]);
});

test('RM125-TEXTO: o comentario do shell nao executa', () => {
  livres(['bash scripts/conferir.sh # npm test', '# antes era npm test\nbash scripts/conferir.sh']);
});

test('RM125-TEXTO: o filtro do jq e dado', () => {
  livres([
    `jq -e '.scripts.ci == "npm test"' package.json`,
    `jq -r '.verificar[]' claim.json | grep -q 'npm --prefix x test'`,
  ]);
});

test('RM125-TEXTO: um shell sem ligacao com a busca nao muda o resultado', () => {
  livres([
    'grep -q "npm test" README.md && bash scripts/conferir.sh',
    'bash scripts/conferir.sh; grep -q "npm test" README.md',
  ]);
});

test('RM125-TEXTO: codigo que so compara ou imprime', () => {
  livres([
    `node -e 'const t=fs.readFileSync("README.md","utf8");process.exit(t.includes("npm test")?0:1)'`,
    `node -p '"npm test".length'`,
    `python3 -c 'print("npm test")'`,
  ]);
});

test('RM125-TEXTO: busca dentro de shell e de substituicao', () => {
  livres([
    `sh -c 'grep -q "npm test" README.md'`,
    `bash -lc 'cd x && grep -q "npm test" README.md'`,
    'test "$(grep -c "npm test" README.md)" -ge 1',
    '[ "$(grep -c "npm test" README.md)" -ge 1 ]',
    "test `grep -c 'npm test' README.md` -ge 1",
  ]);
});

test('RM125-IMPRESSO: texto impresso sozinho', () => {
  livres(['echo "npm test"', 'echo npm test', "printf '%s\\n' 'npm test'"]);
});

test('RM125-IMPRESSO: um shell no mesmo comando que nao recebe o texto', () => {
  livres([
    'echo "npm test"; sh -c true',
    'sh -c true && echo "npm test"',
    'sh -c true | echo "npm test"',
    '(sh -c true); echo "npm test"',
    'echo "npm test" | wc -l; bash x.sh',
    'echo "npm test" | grep -q sh',
    `sh -c 'echo "npm test"; sh -c true'`,
  ]);
});

test('RM125-IMPRESSO: a saida descartada ou no terminal nao e arquivo', () => {
  livres([
    'echo "npm test" >/dev/null; sh -c true',
    'echo "npm test" >&2; sh -c true',
    'echo "npm test" > /dev/stderr; sh -c true',
    '{ echo "npm test"; } 2>&1; sh -c true',
  ]);
});

// Chamadas reais.

test('RM125-REAL: chamadas diretas', () => {
  acusados([
    'npm run-script test', 'npm -C x test', 'npm test --silent', 'npm test -- relatorio', '/usr/bin/npm test',
    'npm --prefix "$PWD/core" test', 'npm test>saida.txt', 'npm test 2>&1 | tail -n 5',
  ]);
});

test('RM125-REAL: separadores e estrutura do shell', () => {
  acusados([
    'cd x || npm test', 'cd x; npm test', 'sleep 1 & npm test', 'yes | npm test', 'cd x\nnpm test', 'cd x && \\\n npm test',
    '(cd x && npm test)', '{ cd x; npm test; }', 'grep -q a b && npm test', 'grep -q a b\nnpm test',
    "# a suite d'agora\nnpm test", 'grep -q "npm test" README.md && npm run test',
    'if npm test; then exit 0; fi', 'if true; then npm test; fi', 'for i in 1 2; do npm test; done',
    'while ! npm test; do sleep 1; done', '! npm test',
  ]);
});

test('RM125-REAL: prefixos antes do comando', () => {
  acusados([
    'CI=1 npm test', 'env npm test', 'env -i npm test', 'env -u A npm test', 'command npm test', 'exec npm test',
    'time npm test', 'time -p npm test', 'timeout 600 npm test', 'timeout -k 5 600 npm test', 'nice npm test',
    'nice -n 5 npm test', 'nohup npm test', 'sudo -E npm test', 'xargs -r npm test',
  ]);
});

test('RM125-REAL: texto entregue a quem o executa', () => {
  acusados([
    'sh -c "npm test"', 'eval "npm test"', 'ls | xargs -I{} sh -c "npm test"',
    'find . -exec grep -q a {} \\; -exec npm test \\;', 'npx npm test', 'npx concurrently grep "npm test"',
    'npm exec -c "npm test"', 'ssh maquina "npm test"', 'bash <<< "npm test"', 'trap "npm test" EXIT',
    'executor --comando="npm test"', 'ALVO="npm test"; $ALVO', '${ALVO:-npm test}', 'node scripts/rodar.js "npm test"',
    `sh -c 'sh -c "npm test"'`, "sh -c 'A=grep npm test'", "bash -c $'npm test\\n'",
    `awk 'BEGIN { system("npm test") }'`, "sed '1e npm test' README.md",
  ]);
});

test('RM125-REAL: codigo que cria processo com o texto', () => {
  acusados([
    `node -e 'require("child_process").execSync("npm test")'`,
    `python3 -c 'import os; os.system("npm test")'`,
    `node scripts/x.js -e "npm test"`,
  ]);
});

test('RM125-REAL: o corpo da substituicao executa', () => {
  acusados([
    'x=$(npm test)', 'echo "$(npm test)"', 'grep -q "$(npm test)" README.md', 'echo `npm test`', 'echo "`npm test`"',
    `eval "$(echo 'npm test')"`, '$(echo "npm test")', 'cat <(npm test)', 'echo "${A:-$(npm test)}"',
    '[[ "$(npm test)" == ok ]]',
  ]);
});

test('RM125-REAL: a saida ligada a quem executa', () => {
  acusados([
    'echo "npm test" | sh', 'echo npm test | sh', "printf 'npm test\\n' | bash", 'grep -h "npm test" README.md | sh',
    'echo "npm test" | cat | sh', 'echo "npm test" | tee x.log | sh', 'echo "npm test" 2>&1 | sh', 'echo "npm test" |& sh',
    'echo "npm test" | xargs -I{} sh -c "{}"', 'echo "npm test" | executor', '(echo "npm test") | sh',
    '{ echo "npm test"; } | sh', 'for i in 1; do echo "npm test"; done | sh', 'echo "npm test" | (cat; sh)',
    `sh -c 'echo "npm test"' | { sh; }`, 'echo "npm test" | while read l; do $l; done', 'bash <(echo "npm test")',
    'echo "npm test" > >(sh)', 'bash < <(echo "npm test")',
  ]);
});

test('RM125-REAL: texto guardado e executado depois', () => {
  acusados([
    'echo "npm test" > x.sh; sh x.sh', 'echo "npm test" >> x.sh && sh x.sh', 'echo "npm test" | cat > x.sh; sh x.sh',
    'echo "npm test" | tee x.sh; sh x.sh', '{ echo "npm test"; } > x.sh; sh x.sh', 'echo "npm test" &> x.sh; sh x.sh',
    'printf -v alvo "npm test"; $alvo', `node -e 'console.log("npm test")' | sh`, `python3 -c 'print("npm test")' | sh`,
    'exec > x.sh; echo "npm test"',
  ]);
});

// O que nao muda.

test('RM125-LIMITE: as excecoes livres continuam livres', () => {
  livres(['npm run test:ci', 'npm run testar', 'npm test -- a.test.js', 'npm test -- "a.test.ts"', 'pnpm test']);
});

test('RM125-LIMITE: o trecho do achado nao muda', () => {
  const trecho = (comando: string) => analisarComando(comando).map((a) => a.trecho);
  assert.deepEqual(trecho('cd x && npm --prefix "x" test --silent'), ['npm --prefix "x" test']);
  assert.deepEqual(trecho('/usr/bin/npm run test'), ['npm run test']);
});

test('RM125-LIMITE: a regra da ref local segue lendo o comando como antes', () => {
  assert.deepEqual(regras('grep -q x README.md\ngit diff main', 'main'), []);
  assert.deepEqual(regras('grep -q x README.md; git diff main', 'main'), ['ref-local-do-ramo-base']);
});

test('RM125-LIMITE: o que a analise nao entende continua acusado', () => {
  acusados([
    'grep -q "npm test README.md', "echo 'npm test", 'echo $(echo "npm test"', 'echo "npm test")', 'echo `echo "npm test"',
    'grep -q "npm test" README.md; echo ${A', 'cat <<FIM\nnpm test\nFIM', 'f() { echo "npm test"; }',
    'function f { echo "npm test"; }', 'case x in x) echo "npm test";; esac', 'if true; then echo "npm test"',
    '[[ "npm test" == x', 'exec > x.log; grep -q "npm test" README.md',
  ]);
});

test('RM125-LIMITE: aninhamento acima do limite continua acusado', () => {
  let chamada = 'npm test', busca = 'grep -c "npm test" README.md';
  for (let i = 0; i < 30; i++) { chamada = `echo $(${chamada})`; busca = `echo $(${busca})`; }
  acusados([chamada, busca]);
});

test('RM125-LIMITE: entrada patologica termina acusada', { timeout: 10_000 }, () => {
  const inicio = process.hrtime.bigint();
  acusados([`${'$('.repeat(20_000)}npm test`]);
  assert.ok(process.hrtime.bigint() - inicio < 10_000_000_000n);
});
