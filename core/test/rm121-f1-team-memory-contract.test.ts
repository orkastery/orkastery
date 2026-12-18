import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BrainEntity } from '../src/company-brain-contract';
import {
  CAMADAS, IMPORTANCIAS, PERFIS_DO_TIME, TIPOS_DO_CATALOGO,
  catalogoDoBrain, validarCatalogoDeMemoria, validarRegistroDeMemoria,
} from '../src/team-memory-contract';

const root = path.resolve(__dirname, '../../..');
const schemaPath = path.join(root, 'core/schemas/team-memory.schema.json');
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const corpus = JSON.parse(fs.readFileSync(path.join(root, 'core/test/fixtures/team-memory-v1.json'), 'utf8'));
const valido = () => structuredClone(corpus.cases.find((c: { name: string }) => c.name === 'complete record').value);
const recusa = (motivo: string) => (e: unknown) => e instanceof Error && e.message === motivo;

test('RM121-F1: registro sem importância, sem contexto do catálogo ou sem tag de camada é recusado, e "crítico" também', () => {
  const catalogo = corpus.catalog;
  assert.deepEqual(validarRegistroDeMemoria(valido(), catalogo), valido());
  const semImportancia = valido(); delete semImportancia.importance;
  assert.throws(() => validarRegistroDeMemoria(semImportancia, catalogo), recusa('memory.record.importance-missing'));
  const semContexto = valido(); delete semContexto.context;
  assert.throws(() => validarRegistroDeMemoria(semContexto, catalogo), recusa('memory.record.context-missing'));
  const contextoFora = valido(); contextoFora.context = { kind: 'system', id: 'prod-ausente' };
  assert.throws(() => validarRegistroDeMemoria(contextoFora, catalogo), recusa('memory.record.context-not-in-catalog'));
  const semTag = valido(); delete semTag.layer_tags;
  assert.throws(() => validarRegistroDeMemoria(semTag, catalogo), recusa('memory.record.layer-tag-missing'));
  const tagsVazias = valido(); tagsVazias.layer_tags = [];
  assert.throws(() => validarRegistroDeMemoria(tagsVazias, catalogo), recusa('memory.record.layer-tag-missing'));
  for (const critico of ['critical', 'crítico', 'Crítico', 'CRITICAL']) {
    const r = valido(); r.importance = critico;
    assert.throws(() => validarRegistroDeMemoria(r, catalogo), recusa('memory.record.importance-invalid'), critico);
  }
});

test('RM121-F1: corpus comum, cada caso com o motivo tipado', () => {
  assert.equal(corpus.schema, schema.$id);
  assert.ok(corpus.cases.length >= 30, `corpus com ${corpus.cases.length} casos`);
  assert.ok(corpus.cases.some((c: { valid: boolean }) => c.valid) && corpus.cases.some((c: { valid: boolean }) => !c.valid));
  for (const c of corpus.cases) {
    if (c.valid) assert.deepEqual(validarRegistroDeMemoria(c.value, corpus.catalog), c.value, c.name);
    else assert.throws(() => validarRegistroDeMemoria(c.value, corpus.catalog), recusa(c.reason), c.name);
  }
});

test('RM121-F1: schema fechado com os perfis, as quatro importâncias, as três camadas e os cinco tipos do catálogo', () => {
  assert.equal(schema.$id, 'orkmind.team-memory/v1');
  const defs = schema.$defs;
  assert.deepEqual(defs.Record.properties.importance.enum, [...IMPORTANCIAS]);
  assert.deepEqual(IMPORTANCIAS, ['low', 'medium', 'important', 'mandatory']);
  assert.ok(!JSON.stringify(schema).includes('critical'));
  assert.deepEqual(defs.Author.properties.profile.enum, [...PERFIS_DO_TIME]);
  assert.deepEqual(PERFIS_DO_TIME, ['reader', 'builder', 'maintainer', 'architect', 'leadership']);
  assert.deepEqual(defs.LayerTag.properties.layer.enum, [...CAMADAS]);
  assert.deepEqual(CAMADAS, ['architecture', 'engineering', 'factory']);
  assert.deepEqual(defs.CatalogRef.properties.kind.enum, [...TIPOS_DO_CATALOGO]);
  assert.deepEqual(TIPOS_DO_CATALOGO, ['system', 'platform', 'component', 'environment', 'team']);
  for (const campo of ['importance', 'context', 'layer_tags', 'team_id', 'author']) assert.ok(defs.Record.required.includes(campo), campo);
  assert.equal(defs.Record.properties.layer_tags.minItems, 1);
  assert.deepEqual(defs.LayerTag.required, ['layer', 'context']);
  for (const def of Object.values(defs) as { additionalProperties: boolean }[]) assert.equal(def.additionalProperties, false);
});

test('RM121-F1: catálogo de um só tenant, sem item repetido nem fora do contrato', () => {
  const catalogo = corpus.catalog;
  assert.deepEqual(validarCatalogoDeMemoria(catalogo), catalogo);
  assert.throws(() => validarCatalogoDeMemoria([...catalogo, catalogo[0]]), recusa('memory.catalog.conflict'));
  assert.throws(() => validarCatalogoDeMemoria([...catalogo, { ...catalogo[1], id: 'plat-2', tenant_id: 'outro' }]), recusa('memory.catalog.conflict'));
  assert.throws(() => validarCatalogoDeMemoria([{ ...catalogo[0], kind: 'project' }]), recusa('memory.catalog.invalid'));
  assert.throws(() => validarCatalogoDeMemoria([{ ...catalogo[0], extra: true }]), recusa('memory.catalog.invalid'));
  assert.throws(() => validarRegistroDeMemoria(valido(), [{ ...catalogo[0], kind: 'project' }]), recusa('memory.catalog.invalid'));
});

test('RM121-F1: o Sistema/Produto do catálogo vem do prod do Brain (RM-018)', () => {
  const brain = JSON.parse(fs.readFileSync(path.join(root, 'core/test/fixtures/company-brain-v1.json'), 'utf8')).catalog as BrainEntity[];
  const doBrain = catalogoDoBrain(brain);
  assert.deepEqual(doBrain.map(i => [i.kind, i.id]), [['system', 'prod-example']]);
  const catalogo = [...doBrain, ...corpus.catalog.filter((i: { kind: string }) => i.kind !== 'system')];
  assert.deepEqual(validarRegistroDeMemoria(valido(), catalogo), valido());
  const projeto = valido(); projeto.context = { kind: 'system', id: 'proj-example' };
  assert.throws(() => validarRegistroDeMemoria(projeto, catalogo), recusa('memory.record.context-not-in-catalog'));
});

test('RM121-F1: schema e corpus iguais byte a byte aos do OrkMind quando a worktree dele traz o contrato', () => {
  // O checkout padrão da CI não contém o OrkMind; quando a worktree externa já traz o contrato, a cópia é a mesma.
  const external = path.join(root, '.orkastery/tmp/orkmind');
  const pares = [['core/schemas/team-memory.schema.json', 'src/orkmind/contracts/team-memory.v1.json'],
    ['core/test/fixtures/team-memory-v1.json', 'tests/fixtures/team-memory-v1.json']];
  for (const [local, upstream] of pares) {
    assert.ok(fs.statSync(path.join(root, local)).size > 0, local);
    if (fs.existsSync(path.join(external, upstream))) {
      assert.ok(fs.readFileSync(path.join(root, local)).equals(fs.readFileSync(path.join(external, upstream))), local);
    }
  }
});
