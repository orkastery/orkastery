import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { iniciarDocs, sincronizarDocs, verificarDocs } from '../src/docs';
import { projetoTemporario } from './apoio';

const PAGINA = `---
id: RM-105
tipo: roadmap
titulo: Limpeza de diretórios temporários
categoria: iniciativa
pai: null
features: []
owner: Condução do roadmap
atualizado_em: 2026-11-30T12:00:00-03:00
estado:
  ciclo: Em desenvolvimento
  documentacao: Rascunho
  codigo: Branch criada
  testes: Em execução
  deploy: Não implantado
  exposicao: Flag desligada
  habilitacao: Pendente
evidencias:
  codigo:
    commit: null
    pr: null
sdlc:
  thread: ork-rm105tempora
  modo: auto
---

# RM-105: Limpeza de diretórios temporários

> **Em uma frase:** cada recurso temporário tem proprietário e fechamento verificável.

<!-- ork-docs:relance:inicio -->

<!-- ork-docs:relance:fim -->

## Problema e resultado

- **Problema:** recursos temporários podem sobreviver à rodada.

## Escopo e validação

- **Incluído:** propriedade, fechamento e diagnóstico persistido.

## Plano e decisões

- **Decisão:** o doctor somente avisa.

## Estado com evidências

<!-- ork-docs:estado:inicio -->

<!-- ork-docs:estado:fim -->

## Responsabilidades e histórico

- **RACI:** condução e manutenção do núcleo.
`;

test('RM-105 prova documental derruba indice sem a linha do item', () => {
  const projeto = projetoTemporario('rm105-docs-mutante');
  try {
    iniciarDocs(projeto.dir);
    const pagina = path.join(projeto.dir, 'docs/roadmap/RM-105-limpeza-de-diretorios-temporarios.md');
    fs.writeFileSync(pagina, PAGINA);
    sincronizarDocs(projeto.dir, { escrever: true, agora: () => '2026-11-30T12:00:00-03:00' });

    const controle = verificarDocs(projeto.dir, { semGit: true });
    assert.equal(controle.achados.some((a) => a.regra === 'docs.paridade.indice' && a.gravidade === 'erro'), false);

    const indice = path.join(projeto.dir, 'docs/roadmap/README.md');
    const linhas = fs.readFileSync(indice, 'utf8').split('\n');
    const mutante = linhas.filter((linha) => !linha.includes('[RM-105]')).join('\n');
    assert.notEqual(mutante, linhas.join('\n'), 'a mutação remove exatamente a linha da RM-105');
    fs.writeFileSync(indice, mutante);

    const resultado = verificarDocs(projeto.dir, { semGit: true });
    assert.equal(resultado.achados.some((a) => a.regra === 'docs.paridade.indice' && a.gravidade === 'erro'), true);
  } finally { projeto.limpar(); }
});
