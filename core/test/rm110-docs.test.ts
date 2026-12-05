import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fechoDoGo, montarPrompt } from '../src/phase';
import { threadDeExemplo } from '../src/prompts';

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
