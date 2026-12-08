import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AcessoDiretorioValidado, operacoesDeArquivoNoNode } from '../src/acesso-diretorio-validado';

function temporario(nome: string): { raiz: string; limpar(): void } {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), `ork-rm116-${nome}-`));
  return { raiz, limpar: () => fs.rmSync(raiz, { recursive: true, force: true }) };
}

function semAtalho(codigo: 'ENOENT' | 'ENOTDIR' = 'ENOENT'): () => never {
  return () => { throw Object.assign(new Error('atalho ausente'), { code: codigo }); };
}

test('RM116-PORT: usa o atalho por descritor quando a capacidade existe', () => {
  const s = temporario('descritor');
  try {
    fs.writeFileSync(path.join(s.raiz, 'prova'), 'linux');
    let sondas = 0;
    const acesso = AcessoDiretorioValidado.abrir(s.raiz, {
      plataforma: 'linux',
      sondarDescritor: (fd, io) => { sondas++; io.realpath(`/proc/self/fd/${fd}`); },
    });
    try {
      assert.equal(acesso.capacidade, 'descritor');
      assert.equal(acesso.plataforma, 'linux');
      assert.equal(acesso.comArquivo('prova', fs.constants.O_RDONLY, (arquivo) => arquivo.lerArquivo().toString()), 'linux');
      assert.equal(sondas, 1);
    } finally { acesso.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: sem proc usa o caminho validado e conserva a identidade', () => {
  const s = temporario('fallback');
  try {
    fs.writeFileSync(path.join(s.raiz, 'prova'), 'portatil');
    const acesso = AcessoDiretorioValidado.abrir(s.raiz, {
      plataforma: 'darwin', sondarDescritor: semAtalho('ENOENT'),
    });
    try {
      assert.equal(acesso.capacidade, 'caminho-validado');
      assert.equal(acesso.plataforma, 'darwin');
      assert.equal(acesso.comArquivo('prova', fs.constants.O_RDONLY, (arquivo) => arquivo.lerArquivo().toString()), 'portatil');
    } finally { acesso.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: recusa link e troca do arquivo depois da abertura', () => {
  const s = temporario('troca');
  try {
    fs.writeFileSync(path.join(s.raiz, 'original'), 'antes');
    fs.symlinkSync('original', path.join(s.raiz, 'link'));
    const acessoLink = AcessoDiretorioValidado.abrir(s.raiz, { sondarDescritor: semAtalho() });
    try { assert.throws(() => acessoLink.comArquivo('link', fs.constants.O_RDONLY, () => undefined)); }
    finally { acessoLink.fechar(); }

    let trocou = false;
    const arquivos = { ...operacoesDeArquivoNoNode,
      abrir(caminho: string, flags: number, modo?: number): number {
        const fd = operacoesDeArquivoNoNode.abrir(caminho, flags, modo);
        if (!trocou && caminho.endsWith(`${path.sep}original`)) {
          trocou = true;
          fs.renameSync(caminho, `${caminho}.aberto`);
          fs.writeFileSync(caminho, 'depois');
        }
        return fd;
      },
    };
    const acessoTroca = AcessoDiretorioValidado.abrir(s.raiz, { arquivos, sondarDescritor: semAtalho() });
    try {
      assert.throws(() => acessoTroca.comArquivo('original', fs.constants.O_RDONLY,
        (arquivo) => arquivo.lerArquivo()), /acesso\.diretorio\.arquivo-trocado/);
    } finally { acessoTroca.fechar(); }
  } finally { s.limpar(); }
});

test('RM116-PORT: somente ausencia ou tipo de proc autorizam o fallback', () => {
  const s = temporario('falha-fechada');
  try {
    for (const codigo of ['ELOOP', 'EACCES', 'EMFILE'] as const) {
      assert.throws(() => AcessoDiretorioValidado.abrir(s.raiz, {
        sondarDescritor: () => { throw Object.assign(new Error('sonda recusada'), { code: codigo }); },
      }), new RegExp(`acesso\\.diretorio\\.sonda-falhou:${codigo}`));
    }
    for (const codigo of ['ENOENT', 'ENOTDIR'] as const) {
      const acesso = AcessoDiretorioValidado.abrir(s.raiz, { sondarDescritor: semAtalho(codigo) });
      try { assert.equal(acesso.capacidade, 'caminho-validado'); }
      finally { acesso.fechar(); }
    }
  } finally { s.limpar(); }
});
