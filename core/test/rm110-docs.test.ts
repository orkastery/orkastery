import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fechoDoGo, montarPrompt } from '../src/phase';
import { threadDeExemplo } from '../src/prompts';
import * as fs from 'node:fs';
import * as path from 'node:path';

const guia = (nome: string) => fs.readFileSync(path.resolve(__dirname, `../../../docs/guias/${nome}`), 'utf8');
const raiz = (nome: string) => fs.readFileSync(path.resolve(__dirname, `../../../${nome}`), 'utf8');

test('RMD1: guia de verificação exige barreira e verify verde antes do CI', () => {
  const texto = guia('verificacao.md');
  assert.match(texto, /pedidoEventId/);
  assert.match(texto, /commit.*HEAD atual/);
  assert.match(texto, /verdade sustentada/);
  assert.match(texto, /preparo de CI vem depois desse verify verde/);
  assert.match(texto, /commit\s+exclusivo do bundle/);
  assert.match(texto, /Resultado `falhou` ou\s+`recusado` interrompe o restante do mesmo despacho/);
  assert.match(texto, /`concurrency\.lease-indeterminado` ficam abertos para a condução/);
});

test('RMD2: guia da Sentinela usa passoDaThread e não ultrapassa pedido anterior', () => {
  const texto = guia('conducao-pela-sentinela.md');
  assert.match(texto, /passoDaThread/);
  assert.match(texto, /primeiro pedido que ainda bloqueia/);
  assert.match(texto, /não despacha a fase seguinte enquanto uma barreira anterior estiver aberta ou reprovada/);
  assert.match(texto, /pedidoEventId/);
});

test('RMD3: guia de modos separa autonomia, verificação e gates', () => {
  const texto = guia('modos.md');
  assert.match(texto, /Auto sem pausa concede ao núcleo/);
  assert.match(texto, /não aprova gate, não responde pelo\s+dono/);
  assert.match(texto, /Claims, verify e policies mantêm o mesmo rigor/);
  assert.match(texto, /ratificação humana.*recibo autenticado/);
});

test('RMD4: guias bilíngues levam o Auto até o pull request sem transferir autoridade', () => {
  const ingles = guia('orchestration-experience.md');
  const portugues = guia('orchestration-experience.pt-BR.md');
  assert.match(ingles, /Continue in Auto mode through the pull request/);
  assert.match(ingles, /first open request.*before advancing/);
  assert.match(ingles, /does not authorize the child session to answer a gate or act as the owner/);
  assert.match(ingles, /merge and tag remain outside this automatic path/);
  assert.match(portugues, /Continuar no modo Auto até o pull request/);
  assert.match(portugues, /Antes de avançar.*primeiro pedido aberto/s);
  assert.match(portugues, /não autoriza a sessão filha a responder gate nem a agir como o dono/);
  assert.match(portugues, /merge e tag continuam fora desse caminho automático/);
});

test('RMD5: changelog registra a condução Auto até o pull request', () => {
  const texto = raiz('CHANGELOG.md');
  assert.match(texto, /Condução Auto até o pull request \(RM-110, alvo 0\.6\.22\)/);
  assert.match(texto, /primeiro pedido aberto segura a progressão do despacho/);
  assert.match(texto, /publicação abre a ratificação autenticada.*sem bloquear o pull request/);
  assert.match(texto, /registro da entrega recusa ausência, espera ou recusa antes de `ship_done`/);
  assert.match(texto, /[Mm]erge e tag ficam fora desse caminho automático/);
});

test('RMD6: página RM-110 registra contrato, decisões, gate, fuso e limites', () => {
  const texto = raiz('docs/roadmap/RM-110-conducao-auto-ate-o-pr.md');
  assert.match(texto, /alvo é a versão 0\.6\.22.*noite de 06\/12\/2026.*horário de Brasília/s);
  assert.match(texto, /D15:.*somente em `phase_result`/);
  assert.match(texto, /D16:.*`pedido\.executar`.*verify, preparo de CI, publicação e a recusa terminal.*`phase\.run`/);
  assert.match(texto, /D26:.*recusa transitória sem `phase_result`/);
  assert.match(texto, /D27:.*`passoDaThread` segura o avanço/);
  assert.match(texto, /D28:.*`gate_passed`.*campo `evidencia`/);
  assert.match(texto, /D29:.*não gera aviso de artefato solto/);
  assert.match(texto, /alvo `contrato-publico:D15,D16`/);
  assert.match(texto, /campo aditivo `escopoContratoPublico`/);
  assert.match(texto, /sessão filha não responde ao gate nem assume a identidade do dono/);
  assert.match(texto, /publicação abre o pedido sem bloquear o pull request/);
  assert.match(texto, /registro da entrega exige aprovação.*antes de `ship_done`/);
  assert.match(texto, /Merge, tag, release e publicação de pacote continuam recusados/);
});

test('RMD7: prompt canônico ensina as formas exatas e concentra D15 no phase_result', () => {
  const prompt = montarPrompt(threadDeExemplo('auto', 'GO'), 'GO', 'pedido do builder');
  assert.match(prompt, /ork phase run exe-exemplo PLAN\|GO\|CHECK/);
  assert.match(prompt, /ork verify exe-exemplo/);
  assert.match(prompt, /ork ci prepare exe-exemplo/);
  assert.match(prompt, /ork ship publicar exe-exemplo/);
  assert.match(prompt, /Dados de D15 ficam somente no \`phase_result\`/);
  assert.match(prompt, /prova nativa entra por \`provaEventId\`/);
});

test('RMD8: fecho do GO exige verify, bundle, commit derivado e pr-body com modo do CHECK', () => {
  const fecho = fechoDoGo('ork-fixture');
  assert.match(fecho, /ork_verify_status/);
  assert.match(fecho, /ork_ci_prepare/);
  assert.match(fecho, /ci\(ork-fixture\): bundle/);
  assert.match(fecho, /pr-body\.md/);
  assert.match(fecho, /Agile Check ou Classic Check/);
  assert.match(fecho, /Dados de D15 ficam somente no \`phase_result\`/);
});
