import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

const raiz = path.resolve(__dirname, '../../..');

test('RM109 C11: referências públicas descrevem o envio diário e a privacidade nos dois idiomas', async (t) => {
  await t.test('RM11: confere os contratos públicos sem promessa de anonimato', () => {
    const pt = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.md'), 'utf8');
    const en = fs.readFileSync(path.join(raiz, 'docs/referencia/cli.en.md'), 'utf8');
    for (const texto of [pt, en]) {
      assert.match(texto, /ignora o cursor e mostra somente o último dia fechado|ignores the cursor and shows only the latest closed day/);
      assert.match(texto, /rejeição permanente|permanently rejected/);
      assert.match(texto, /orkastery\.repository\.hash/);
      assert.match(texto, /não é legível, mas pode ser confirmado|not readable, but .* can confirm/);
      assert.match(texto, /orkVersion/);
      assert.match(texto, /maturity/);
      assert.match(texto, /não confirmado|unconfirmed/);
      assert.match(texto, /seis indicadores|six (?:maturity|agentic) indicators/);
      assert.match(texto, /ork telemetria maturidade --desde ISO --ate ISO \[--json\]/);
      const linha = texto.split('\n').find((item) => item.includes('ork telemetria enviar')) ?? '';
      assert.doesNotMatch(linha, /anônim|anonymous|irrevers/i);
    }
    const changelog = fs.readFileSync(path.join(raiz, 'CHANGELOG.md'), 'utf8');
    const inicioNaoPublicado = changelog.indexOf('## Não publicado');
    const fimNaoPublicado = changelog.indexOf('\n## [', inicioNaoPublicado + '## Não publicado'.length);
    assert.ok(inicioNaoPublicado >= 0 && fimNaoPublicado > inicioNaoPublicado);
    const naoPublicado = changelog.slice(inicioNaoPublicado, fimNaoPublicado);
    const inicioVersao = changelog.indexOf('## [0.6.19] - 2026-12-03');
    const fimVersao = changelog.indexOf('\n## [', inicioVersao + '## [0.6.19]'.length);
    const versaoAtual = inicioVersao >= 0
      ? changelog.slice(inicioVersao, fimVersao === -1 ? changelog.length : fimVersao)
      : '';
    const itensRm109 = [naoPublicado, versaoAtual].flatMap((secao) => {
      const itens: string[] = [];
      let atual = '';
      for (const linha of secao.split('\n')) {
        if (linha.startsWith('- ')) {
          if (atual) itens.push(atual);
          atual = linha;
        } else if (atual && linha.trim() && !linha.startsWith('### ')) {
          atual += ` ${linha.trim()}`;
        }
      }
      if (atual) itens.push(atual);
      return itens;
    }).filter((item) => item.includes('RM-109'));
    assert.equal(itensRm109.length, 1);
    assert.match(itensRm109[0], /RM-109, alvo 0\.6\.19/);
    assert.match(itensRm109[0], /orkastery\.repository\.hash/);
    assert.match(itensRm109[0], /não é legível, mas pode ser confirmado/);
    assert.doesNotMatch(itensRm109[0], /já publicad|foi publicad|publicação concluída|anônim|irrevers/i);
  });
});

test('RM109 C10: roadmap registra decisões, critérios, recuperação e migração futura', async (t) => {
  await t.test('RM10: confere a página pública e o índice', () => {
    const pagina = fs.readFileSync(path.join(raiz,
      'docs/roadmap/RM-109-envio-dos-indicadores-de-maturidade.md'), 'utf8');
    const indice = fs.readFileSync(path.join(raiz, 'docs/roadmap/README.md'), 'utf8');
    for (const trecho of ['C1 a C11', 'D1 fixa o hash', 'maturidade/<hash>.json',
      'rejeição permanente', 'Item futuro', 'Migrar painéis externos',
      'não é legível, mas pode ser confirmado']) assert.ok(pagina.includes(trecho), trecho);
    assert.match(indice, /\[RM-109\]\(RM-109-envio-dos-indicadores-de-maturidade\.md\)/);
    assert.doesNotMatch(pagina, /publicação concluída|merge concluído|anônim|irrevers/i);
  });
});

test('changelog lê a F5 na 0.6.10 e as entregas da RM-089 na 0.6.9', () => {
  const texto = fs.readFileSync(path.join(raiz, 'CHANGELOG.md'), 'utf8');
  const inicio0610 = texto.indexOf('## [0.6.10]');
  const inicio0609 = texto.indexOf('## [0.6.9]', inicio0610);
  const inicio0608 = texto.indexOf('## [0.6.8]', inicio0609);
  assert.ok(inicio0610 >= 0 && inicio0609 > inicio0610 && inicio0608 > inicio0609,
    'o CHANGELOG traz as entradas 0.6.10 e 0.6.9');
  const publicada0610 = texto.slice(inicio0610, inicio0609);
  const publicada0609 = texto.slice(inicio0609, inicio0608);
  assert.match(publicada0610, /SDLC Analytics por maestro e por time — F5 \(RM-090\)/);
  assert.match(publicada0610, /sem nota, peso, ranking ou meta/);
  assert.match(publicada0609, /Inscrição na rede coletiva/);
  assert.match(publicada0609, /Reserva coletiva obrigatória — F2 \(RM-089\)/);
});

test('publicação não altera roadmap nem incorpora identidade empresarial', () => {
  const arquivos = ['docs/referencia/cli.md', 'docs/referencia/cli.en.md', 'CHANGELOG.md'];
  const trecho = arquivos.map((arquivo) => fs.readFileSync(path.join(raiz, arquivo), 'utf8'))
    .filter((texto) => texto.includes('telemetria maturidade') || texto.includes('SDLC Analytics')).join('\n');
  assert.equal(trecho.includes('orkastery.team.id'), false);
  assert.equal(trecho.includes('orkastery.maestro.id'), false);
});
