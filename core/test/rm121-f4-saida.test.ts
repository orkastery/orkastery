/**
 * RM-121 F4: por onde uma memória do time pode sair desta máquina. Nenhum caso fala com `orkmind` real, nem usa a casa
 * do usuário.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../src/company-brain-contract';
import { ProvaDaConfirmacao, emitirProva } from '../src/team-confirmation-proof';
import { enfileirarMemoria } from '../src/team-delivery';
import { montarRegistro } from '../src/team-draft';
import type { ItemDoCatalogo } from '../src/team-memory-contract';
import { listarFila } from '../src/team-queue';
import { CATALOGO, comCasaDaMarcacao, foto, marcacao, recusa } from './apoio-marcacao-ao-time';

const FONTES = path.resolve(__dirname, '../../src');

test('RM121F4-SAIDA unica: um módulo só põe memória na fila, e sem a prova da confirmação a chamada é recusada', () => comCasaDaMarcacao((casa) => {
  const { env, time, destino } = casa;
  // O nome da função, em qualquer uso: um `import *` ou um `require` também aparecem.
  const fontes = (fs.readdirSync(FONTES, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  const quemCita = (funcao: string): string[] => fontes.filter((f) =>
    new RegExp(`\\b${funcao}\\b`).test(fs.readFileSync(path.join(FONTES, f), 'utf8'))).sort();
  assert.deepEqual(quemCita('enfileirarMemoria'), ['team-confirmation.ts', 'team-delivery.ts']);
  assert.deepEqual(quemCita('emitirProva'), ['team-confirmation-proof.ts', 'team-confirmation.ts']);

  casa.guardarCatalogo();
  const criadoEm = casa.relogio().toISOString(), itens = CATALOGO as ItemDoCatalogo[];
  const registro = montarRegistro({ ...marcacao(), id: randomUUID() }, destino, itens, env);
  const outro = montarRegistro({ ...marcacao({ titulo: 'Outro título' }), id: registro.id }, destino, itens, env);
  const provaDe = (r: object, mais: { tenantId?: string; timeId?: string } = {}): ProvaDaConfirmacao =>
    emitirProva({ registroSha256: digest(r), tenantId: destino.tenantId, timeId: destino.timeId, ...mais });
  const enfileirar = (prova: unknown, r: object = registro) => enfileirarMemoria(
    { registro: r, catalogo: itens, destino, requestId: randomUUID(), criadoEm, prova: prova as ProvaDaConfirmacao }, { env });
  const recusada = (nome: string, prova: unknown, r?: object): void => {
    const antes = foto(time);
    assert.throws(() => enfileirar(prova, r), recusa('memory.confirmation.required'), nome);
    assert.deepEqual(foto(time), antes, nome);
  };
  for (const prova of [undefined, null, true, 'enviar', {}, { registroSha256: digest(registro), tenantId: destino.tenantId, timeId: destino.timeId }]) {
    recusada(`sem prova: ${JSON.stringify(prova)}`, prova);
  }
  const deOutro = provaDe(outro);
  recusada('de outro registro', deOutro);
  recusada('a recusada não vale depois', deOutro, outro);
  recusada('de outro time', provaDe(registro, { timeId: 'outro-time' }));
  recusada('de outro tenant', provaDe(registro, { tenantId: 'outra-empresa' }));

  // O par que passa: a prova deste registro, uma vez.
  const prova = provaDe(registro), { requestId } = enfileirar(prova);
  assert.deepEqual(listarFila(env).map((i) => [i.requestId, digest(i.pedido!.payload)]), [[requestId, digest(registro)]]);
  recusada('já usada', prova);
  recusada('já usada, com outro registro', prova, outro);
}));
