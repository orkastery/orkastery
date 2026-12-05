import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fechoDoGo, montarPrompt } from '../src/phase';
import { threadDeExemplo } from '../src/prompts';
import * as fs from 'node:fs';
import * as path from 'node:path';

const guia = (nome: string) => fs.readFileSync(path.resolve(__dirname, `../../../docs/guias/${nome}`), 'utf8');

test('RMD1: guia de verificação exige barreira e verify verde antes do CI', () => {
  const texto = guia('verificacao.md');
  assert.match(texto, /pedidoEventId/);
  assert.match(texto, /commit.*HEAD atual/);
  assert.match(texto, /verdade sustentada/);
  assert.match(texto, /preparo de CI vem depois desse verify verde/);
  assert.match(texto, /commit\s+exclusivo do bundle/);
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
