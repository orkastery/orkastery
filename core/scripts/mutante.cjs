#!/usr/bin/env node
/**
 * RM-058 N5 (D6 da ork-rm058n5): o executor de mutante.
 *
 * A entrega do arco #Noctum só integra quando nenhum mutante relevante sobrevive, e o mutante é uma claim: a alegação começa
 * por "Mutante" e o comando sai 0 quando o mutante morre. Este script é o comando: ele copia `core/dist` e `core/dist-test`
 * para um diretório temporário com o resto do repositório ligado, troca um trecho exato do módulo compilado (nos dois, porque
 * o teste que chama o CLI por processo filho roda o `dist`), roda o arquivo de teste pelo nome e devolve:
 *
 *   0  o mutante morreu: o controle sem a troca passou, e com a troca algum teste que casou com o nome caiu;
 *   1  o mutante sobreviveu: todos os testes que casaram passaram com a troca;
 *   2  a especificação não se aplica (arquivo, id, trecho que não aparece exatamente uma vez, nenhum teste casou) ou o
 *      controle sem a troca já cai: o teste que cai sozinho não prova que o mutante morreu (S4 da rodada 1 do CHECK).
 *
 *   node core/scripts/mutante.cjs <especificacao.json> <id>
 *
 * A especificação (`ork.mutantes/v1`) é versionada junto com os testes:
 *   { "contrato": "ork.mutantes/v1", "mutantes": [ { "id": "M1", "descricao": "...", "modulo": "noctum-provas",
 *     "de": "<trecho exato do JS compilado>", "para": "<troca>", "teste": "noctum-provas", "nome": "^QP1:" } ] }
 *
 * RM-037 (achado 2 do CHECK da ork-rm037defeit2): o isolamento que um teste prova pode morar fora do módulo compilado,
 * num roteiro de `core/scripts`, no apoio compilado de `core/dist-test/test` ou no sensor autorizado do adaptador Claude
 * Code. Nesse caso a especificação traz `arquivo`
 * (o caminho a partir da raiz) no lugar de `modulo`, e a troca vai só nele; a pasta dele é copiada, e não ligada, para a
 * troca nunca chegar ao checkout. Nos dois modos (GO-FIX 2 e CHECK 3 da ork-rm037defeit2), cada alvo precisa ser arquivo
 * regular dentro da pasta dele (`core/scripts`, `core/dist-test/test`, `core/dist` ou `core/dist-test/src`), sem link
 * simbólico no caminho, conferido antes da leitura no checkout e antes da escrita na cópia: o `fs.cpSync` copia o link
 * como link, e a escrita pela cópia sairia dela.
 *
 * RM-111 (A6 do GO-FIX 3): quando a prova lê uma fonte ou um documento pelo caminho do repositório, `conteudo` seleciona
 * esse mesmo caminho dentro da cópia isolada. O teste compilado não muda; muda apenas o conteúdo que ele lê.
 *
 * Precisa do `npm run build` e do `npm run build:test` (o preparo do `ork verify` e do runner do CI já os roda).
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RAIZ = path.resolve(__dirname, '..', '..');
const CONTRATO = 'ork.mutantes/v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MODULO = /^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63})?$/;
const TESTE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ARQUIVO = /^(?:core\/(?:scripts\/[a-z0-9][a-z0-9.-]{0,63}\.c?js|dist-test\/test\/[a-z0-9][a-z0-9.-]{0,63}\.js)|adapters\/claude-code\/hooks\/ork-sensor\.js)$/;
/** As pastas onde um alvo pode morar: as duas do `arquivo` e as duas do `modulo` compilado. */
const PASTAS_DO_ALVO = ['core/scripts/', 'core/dist-test/test/', 'core/dist/', 'core/dist-test/src/', 'adapters/claude-code/hooks/'];
const PREFIXOS_TEMPORARIOS_REAIS = [
  '.ork-temporario-', 'ork-check-relatorio-', 'ork-verify-casa-', 'ork-verify-config-', 'ork-verify-tmp-',
];
const MODULOS_DO_TMPDIR_FIXO = ['core/dist/mcp-ship-transporte.js', 'core/dist-test/src/mcp-ship-transporte.js'];

/** Conteudo que o teste le pelo caminho real; a troca ocorre na copia, mantendo o mesmo path. */
function caminhoDeConteudoValido(relativo) {
  if (typeof relativo !== 'string' || relativo.includes('\\') || relativo.split('/').some(p => !p || p === '.' || p === '..')) return false;
  if (relativo === 'CHANGELOG.md') return true;
  return /^(?:core\/test\/[A-Za-z0-9_./-]+\.(?:ts|json)|docs\/[A-Za-z0-9_./-]+\.md|adapters\/[A-Za-z0-9_./-]+\.ts|marketplaces\/[A-Za-z0-9_./-]+\.ts)$/.test(relativo);
}

function estaDentro(raiz, alvo) {
  const relativo = path.relative(raiz, alvo);
  return relativo !== '..' && !relativo.startsWith(`..${path.sep}`) && !path.isAbsolute(relativo);
}

/** Explica por que `relativo` não é um arquivo regular contido na pasta permitida dele, ou devolve null. */
function recusaDoAlvoArquivo(raiz, relativo) {
  const componentes = relativo.split('/').filter(Boolean);
  const pasta = PASTAS_DO_ALVO.find((p) => relativo.startsWith(p));
  if (!pasta) return `o arquivo ${relativo} foi recusado: está fora das pastas permitidas; nenhuma escrita foi feita`;
  let atual = path.resolve(raiz);
  try {
    for (const [indice, componente] of componentes.entries()) {
      atual = path.join(atual, componente);
      const info = fs.lstatSync(atual);
      if (info.isSymbolicLink()) {
        return `o arquivo ${relativo} foi recusado: o componente ${componentes.slice(0, indice + 1).join('/')} é link simbólico; nenhuma escrita foi feita`;
      }
      if (indice === componentes.length - 1 && !info.isFile()) {
        return `o arquivo ${relativo} foi recusado: o alvo não é arquivo regular; nenhuma escrita foi feita`;
      }
    }
    const raizReal = fs.realpathSync(raiz);
    const alvoReal = fs.realpathSync(atual);
    const permitidaReal = fs.realpathSync(path.join(raiz, pasta));
    if (!estaDentro(raizReal, alvoReal) || !estaDentro(permitidaReal, alvoReal)) {
      return `o arquivo ${relativo} foi recusado: o realpath sai da cópia ou das pastas permitidas; nenhuma escrita foi feita`;
    }
  } catch {
    return `o arquivo ${relativo} foi recusado: o alvo não pôde ser conferido; nenhuma escrita foi feita`;
  }
  return null;
}

/** A primeira recusa entre os alvos que existem, nos dois modos, ou null. */
function recusaDosAlvos(raiz, alvos) {
  for (const alvo of alvos) {
    const recusa = recusaDoAlvoArquivo(raiz, alvo);
    if (recusa) return recusa;
  }
  return null;
}

/** A lista branca vem de `caminhoDeConteudoValido`; aqui se prova arquivo regular contido na copia. */
function recusaDoConteudo(raiz, relativo) {
  let atual = path.resolve(raiz);
  try {
    for (const [indice, componente] of relativo.split('/').entries()) {
      atual = path.join(atual, componente);
      const info = fs.lstatSync(atual);
      if (info.isSymbolicLink()) return `o conteudo ${relativo} foi recusado: o componente ${indice + 1} e link simbolico`;
      if (indice === relativo.split('/').length - 1 && !info.isFile()) return `o conteudo ${relativo} nao e arquivo regular`;
    }
    if (!estaDentro(fs.realpathSync(raiz), fs.realpathSync(atual))) return `o conteudo ${relativo} sai da copia`;
  } catch {
    return `o conteudo ${relativo} nao pode ser conferido`;
  }
  return null;
}

function falha(texto) {
  console.error(`mutante: ${texto}`);
  return 2;
}

function inventarioTemporariosReais() {
  const nomes = fs.readdirSync('/tmp').filter((nome) => PREFIXOS_TEMPORARIOS_REAIS.some((prefixo) => nome.startsWith(prefixo))).sort();
  const contagem = Object.fromEntries(PREFIXOS_TEMPORARIOS_REAIS.map((prefixo) =>
    [prefixo, nomes.filter((nome) => nome.startsWith(prefixo)).length]));
  return { nomes, contagem };
}

/**
 * O KB3 precisa observar o fallback fixo do transporte, mas esse fallback não pode ser o `/tmp` real da máquina.
 * A troca acontece só nos módulos copiados: o produto continua com `/tmp`, e o mutante continua tirando do worker
 * o TMPDIR supervisionado. A raiz alternativa pertence à cópia e sai com ela.
 */
function isolarTmpdirFixoNaCopia(copia, mutante, env) {
  if (mutante.isolarTmpdirDoTransporte === undefined) return env;
  if (mutante.isolarTmpdirDoTransporte !== true || mutante.teste !== 'mcp-ship') {
    throw new Error('isolarTmpdirDoTransporte só aceita true no teste mcp-ship');
  }
  const de = "TMPDIR: '/tmp'", para = 'TMPDIR: process.env.ORK_MUTANTE_TMPDIR';
  for (const relativo of MODULOS_DO_TMPDIR_FIXO) {
    const recusa = recusaDoAlvoArquivo(copia, relativo);
    if (recusa) throw new Error(recusa);
    const arquivo = path.join(copia, relativo), texto = fs.readFileSync(arquivo, 'utf8');
    const vezes = texto.split(de).length - 1;
    if (vezes !== 1) throw new Error(`o TMPDIR fixo aparece ${vezes} vez(es) em ${relativo}: precisa ser exatamente uma`);
    fs.writeFileSync(arquivo, texto.replace(de, para));
  }
  const raiz = path.join(copia, '.ork-mutante-tmpdir');
  fs.mkdirSync(raiz, { mode: 0o700 });
  return { ...env, ORK_MUTANTE_TMPDIR: raiz };
}

/** A cópia com a forma do repositório: as `pastas` de `core` copiadas (`dist`, `dist-test` e a do `arquivo`), o resto ligado. */
function copiar(destino, pastas, raizesCopiadas) {
  for (const nome of fs.readdirSync(RAIZ)) {
    if (nome === 'core' || nome === '.git') continue;
    if (raizesCopiadas.has(nome)) {
      const de = path.join(RAIZ, nome), para = path.join(destino, nome);
      if (fs.statSync(de).isDirectory()) fs.cpSync(de, para, { recursive: true });
      else fs.copyFileSync(de, para);
    } else fs.symlinkSync(path.join(RAIZ, nome), path.join(destino, nome));
  }
  fs.mkdirSync(path.join(destino, 'core'));
  for (const nome of fs.readdirSync(path.join(RAIZ, 'core'))) {
    const de = path.join(RAIZ, 'core', nome), para = path.join(destino, 'core', nome);
    if (pastas.has(nome)) fs.cpSync(de, para, { recursive: true });
    else fs.symlinkSync(de, para);
  }
}

function main(argv) {
  const [especificacao, id] = argv;
  if (!especificacao || !id || argv.length !== 2) return falha('uso: node core/scripts/mutante.cjs <especificacao.json> <id>');
  let spec;
  try { spec = JSON.parse(fs.readFileSync(path.resolve(RAIZ, especificacao), 'utf8')); }
  catch (e) { return falha(`especificação ilegível (${e.message.split('\n')[0]})`); }
  if (!spec || spec.contrato !== CONTRATO || !Array.isArray(spec.mutantes)) return falha(`a especificação não é ${CONTRATO}`);
  const m = spec.mutantes.find((x) => x && x.id === id);
  if (!m) return falha(`o mutante ${id} não está na especificação`);
  const porArquivo = m.arquivo !== undefined;
  const porConteudo = m.conteudo !== undefined;
  const alvoOk = porConteudo
    ? m.modulo === undefined && m.arquivo === undefined && caminhoDeConteudoValido(m.conteudo)
    : porArquivo ? m.modulo === undefined && typeof m.arquivo === 'string' && ARQUIVO.test(m.arquivo)
      : typeof m.modulo === 'string' && MODULO.test(m.modulo);
  if (!ID.test(m.id) || !alvoOk || !TESTE.test(m.teste) || typeof m.de !== 'string' || !m.de ||
      typeof m.para !== 'string' || m.de === m.para || typeof m.nome !== 'string' || !m.nome) {
    return falha(`o mutante ${id} está fora do formato (id, modulo, arquivo ou conteudo, de, para, teste e nome)`);
  }
  const alvos = porConteudo ? [m.conteudo]
    : porArquivo ? [m.arquivo] : [`core/dist/${m.modulo}.js`, `core/dist-test/src/${m.modulo}.js`];
  const presentes = alvos.filter((a) => fs.existsSync(path.join(RAIZ, a)));
  if (!presentes.length) {
    return falha(porConteudo ? `o conteúdo ${m.conteudo} não existe`
      : porArquivo ? `o arquivo ${m.arquivo} não existe: rode o build:test` : `o módulo ${m.modulo} não está compilado: rode o build e o build:test`);
  }
  const recusa = porConteudo ? recusaDoConteudo(RAIZ, m.conteudo) : recusaDosAlvos(RAIZ, presentes);
  if (recusa) return falha(recusa);
  const teste = path.join('core', 'dist-test', 'test', `${m.teste}.test.js`);
  if (!fs.existsSync(path.join(RAIZ, teste))) return falha(`o teste ${teste} não está compilado`);
  // O trecho precisa aparecer exatamente uma vez em cada módulo compilado que existe, antes de qualquer rodada.
  for (const alvo of presentes) {
    const vezes = fs.readFileSync(path.join(RAIZ, alvo), 'utf8').split(m.de).length - 1;
    if (vezes !== 1) return falha(`o trecho do mutante ${id} aparece ${vezes} vez(es) em ${alvo}: precisa ser exatamente uma`);
  }
  // Dentro de um `node --test` (a suíte), o filho herdaria o contexto do runner e escreveria no formato dele, e não em TAP:
  // nenhum teste apareceria, e o mutante não teria veredito.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const temporariosAntes = m.isolarTmpdirDoTransporte === true ? inventarioTemporariosReais() : null;
  // S4 da rodada 1: o controle, sem a troca, no próprio checkout. O teste que já cai sem o mutante não prova nada sobre ele.
  const controle = rodarTeste(RAIZ, path.join(RAIZ, teste), m.nome, env);
  if (!controle.rodaram.length) return falha(`nenhum teste de ${teste} casou com ${m.nome} (${controle.erro})`);
  if (controle.caidos.length) {
    return falha(`o controle sem a troca já cai (${controle.caidos.length} de ${controle.rodaram.length} teste(s)): o mutante ${id} ficaria sem prova`);
  }
  const copia = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-mutante-'));
  let resultado;
  try {
    copiar(copia, new Set(['dist', 'dist-test', ...presentes.filter(a => a.startsWith('core/')).map((a) => a.split(/[\\/]/)[1])]),
      new Set(presentes.filter(a => !a.startsWith('core/')).map(a => a.split('/')[0])));
    const recusaNaCopia = porConteudo ? recusaDoConteudo(copia, m.conteudo) : recusaDosAlvos(copia, presentes);
    if (resultado === undefined) {
      if (recusaNaCopia) resultado = falha(recusaNaCopia);
    }
    if (resultado === undefined) {
      for (const alvo of presentes) {
        const arquivo = path.join(copia, alvo);
        fs.writeFileSync(arquivo, fs.readFileSync(arquivo, 'utf8').replace(m.de, () => m.para));
      }
      let envDaCopia;
      try { envDaCopia = isolarTmpdirFixoNaCopia(copia, m, env); }
      catch (e) { resultado = falha(e.message); }
      if (resultado === undefined) {
        const r = rodarTeste(copia, path.join(copia, teste), m.nome, envDaCopia);
        if (!r.rodaram.length) resultado = falha(`nenhum teste de ${teste} casou com ${m.nome} na cópia (${r.erro})`);
        else if (r.caidos.length) {
          console.log(`mutante ${id}: morto (${r.caidos.length} de ${r.rodaram.length} teste(s) caíram; o controle passou) - ${m.descricao || m.modulo}`);
          resultado = 0;
        } else {
          console.log(`mutante ${id}: SOBREVIVEU (${r.rodaram.length} teste(s) passaram com a troca) - ${m.descricao || m.modulo}`);
          resultado = 1;
        }
      }
    }
  } finally {
    fs.rmSync(copia, { recursive: true, force: true });
  }
  if (temporariosAntes) {
    const temporariosDepois = inventarioTemporariosReais();
    console.log(`mutante ${id}: /tmp antes ${JSON.stringify(temporariosAntes.contagem)}; depois ${JSON.stringify(temporariosDepois.contagem)}`);
    if (JSON.stringify(temporariosAntes.nomes) !== JSON.stringify(temporariosDepois.nomes)) {
      return falha('a prova alterou entradas temporárias supervisionadas no /tmp real');
    }
  }
  return resultado;
}

/** Roda o arquivo de teste pelo nome e devolve os testes de primeiro nível que rodaram de fato (o pulado não conta). */
function rodarTeste(cwd, arquivo, nome, env) {
  const dirSaida = fs.mkdtempSync(path.join(os.tmpdir(), 'ork-mutante-saida-'));
  const arquivoSaida = path.join(dirSaida, 'stdout'), arquivoErro = path.join(dirSaida, 'stderr');
  let saidaFd, erroFd, r, stdout = '';
  try {
    saidaFd = fs.openSync(arquivoSaida, 'w'); erroFd = fs.openSync(arquivoErro, 'w');
    r = spawnSync(process.execPath, ['--test-reporter=tap', `--test-name-pattern=${nome}`, arquivo],
      { cwd, stdio: ['ignore', saidaFd, erroFd], timeout: 600000, env });
    fs.closeSync(saidaFd); fs.closeSync(erroFd); saidaFd = erroFd = undefined;
    stdout = fs.readFileSync(arquivoSaida, 'utf8');
  } finally {
    if (saidaFd !== undefined) fs.closeSync(saidaFd);
    if (erroFd !== undefined) fs.closeSync(erroFd);
    fs.rmSync(dirSaida, { recursive: true, force: true });
  }
  const rodaram = stdout.split('\n').filter((l) => /^(?:not )?ok \d+ - /.test(l) && !/# SKIP\b/.test(l));
  const erro = r.status === null && r.error ? r.error.message : `saída ${r.status}`;
  return { rodaram, caidos: rodaram.filter((l) => l.startsWith('not ok')), erro };
}

module.exports = { main, recusaDoAlvoArquivo, isolarTmpdirFixoNaCopia };

if (require.main === module) process.exit(main(process.argv.slice(2)));
