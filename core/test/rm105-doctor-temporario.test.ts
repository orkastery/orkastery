import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { CapacidadeDoTemporario, checarDiretorioTemporario } from '../src/doctor';
import { comLocale, nomeDoCheck } from '../src/locale';
import { CONTRATO_CONFIG_DA_MAQUINA, gravarConfigDaMaquina } from '../src/maquina';
import { dirTemporario } from './apoio';

const capacidade = (mudanca: Partial<CapacidadeDoTemporario> = {}): CapacidadeDoTemporario => ({
  blocosTotal: 100n,
  blocosDisponiveis: 80n,
  inodesTotal: 100n,
  inodesLivres: 80n,
  ...mudanca,
});

const config = (inodesLivresMinimoPct: unknown = 20, espacoLivreMinimoPct: unknown = 20) => ({
  contrato: CONTRATO_CONFIG_DA_MAQUINA,
  nome: null,
  fabricaCompartilhada: false,
  temporarios: { inodesLivresMinimoPct, espacoLivreMinimoPct },
  atualizadoEm: 'fixture',
});

test('RM-105 doctor avisa inodes baixos', () => {
  const noLimite = checarDiretorioTemporario({ config: config(),
    ler: () => capacidade({ inodesLivres: 20n }) });
  assert.equal(noLimite.nivel, 'warn');
  assert.match(noLimite.detalhe, /^temporario\.inodes-baixos:/);

  const acima = checarDiretorioTemporario({ config: config(),
    ler: () => capacidade({ inodesLivres: 21n }) });
  assert.equal(acima.nivel, 'ok');
});

test('RM-105 doctor avisa espaco baixo', () => {
  const noLimite = checarDiretorioTemporario({ config: config(),
    ler: () => capacidade({ blocosDisponiveis: 20n }) });
  assert.equal(noLimite.nivel, 'warn');
  assert.match(noLimite.detalhe, /^temporario\.espaco-baixo:/);

  const acima = checarDiretorioTemporario({ config: config(),
    ler: () => capacidade({ blocosDisponiveis: 21n }) });
  assert.equal(acima.nivel, 'ok');
});

test('RM-105 doctor nao apaga entradas', (t) => {
  const raiz = dirTemporario('rm105-doctor-sentinela');
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const sentinela = path.join(raiz, 'sentinela');
  fs.writeFileSync(sentinela, 'preservada\n');

  let medido = '';
  const resultado = checarDiretorioTemporario({ diretorio: raiz, config: config(), ler: (diretorio) => {
    medido = diretorio;
    return capacidade();
  } });

  assert.equal(resultado.nivel, 'ok');
  assert.equal(medido, raiz);
  assert.equal(fs.readFileSync(sentinela, 'utf8'), 'preservada\n');
  assert.deepEqual(fs.readdirSync(raiz), ['sentinela']);
});

test('RM-105 doctor declara metrica indisponivel e preserva configuracao', (t) => {
  const usuario = dirTemporario('rm105-doctor-config');
  t.after(() => fs.rmSync(usuario, { recursive: true, force: true }));
  const anterior = process.env.ORK_USUARIO_DIR;
  process.env.ORK_USUARIO_DIR = usuario;
  t.after(() => { if (anterior === undefined) delete process.env.ORK_USUARIO_DIR; else process.env.ORK_USUARIO_DIR = anterior; });

  fs.writeFileSync(path.join(usuario, 'maquina.json'), JSON.stringify({
    contrato: CONTRATO_CONFIG_DA_MAQUINA,
    nome: 'fixture',
    fabricaCompartilhada: false,
    temporarios: { inodesLivresMinimoPct: 'invalido', espacoLivreMinimoPct: 20 },
    atualizadoEm: 'antes',
  }));
  gravarConfigDaMaquina({ fabricaCompartilhada: true });
  const gravada = JSON.parse(fs.readFileSync(path.join(usuario, 'maquina.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(gravada.temporarios, { inodesLivresMinimoPct: 'invalido', espacoLivreMinimoPct: 20 });

  const invalida = checarDiretorioTemporario({ config: config('invalido', 20), ler: () => capacidade() });
  assert.equal(invalida.nivel, 'warn');
  assert.match(invalida.detalhe, /^temporario\.configuracao-invalida:/);

  const indisponivel = checarDiretorioTemporario({ config: config(),
    ler: () => capacidade({ inodesTotal: 0n }) });
  assert.equal(indisponivel.nivel, 'warn');
  assert.match(indisponivel.detalhe, /^temporario\.inodes-indisponiveis:/);

  comLocale('en', () => {
    assert.equal(nomeDoCheck('temporario efetivo'), 'effective temporary directory');
    assert.match(checarDiretorioTemporario({ config: config(), ler: () => capacidade() }).detalhe,
      /inodes and space in the effective temporary directory/);
  });
});
