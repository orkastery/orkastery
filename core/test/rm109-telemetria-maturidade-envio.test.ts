import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ContextoDoMapeamento } from '../src/telemetria';
import { ArquivosTelemetria, MAXIMO_DA_REQUISICAO, ResultadoDaExportacao } from '../src/telemetria-exportador';
import { CONTRATO_CURSOR_MATURIDADE, enviarMaturidadeDiaria } from '../src/telemetria-maturidade-envio';
import { comandoTelemetria, DependenciasTelemetriaCli } from '../src/telemetria-cli';
import { ativarLocale } from '../src/locale';

const AGORA = Date.parse('2026-12-03T15:30:00.000Z');
const contexto: ContextoDoMapeamento = {
  serviceVersion: 'teste', instrumentacaoVersion: 'teste', pseudonimo: 'hash-pessoa',
  repositoryHash: '0123456789abcdef', redigir: (texto) => ({ ok: true, texto }), observadoEmNano: () => 1n,
};

function arquivos(inicial: unknown = null, lock = true) {
  const estado = { cursor: inicial, leituras: 0, locks: 0, liberacoes: 0, escritas: [] as unknown[] };
  const io: ArquivosTelemetria = {
    identidade: () => ({ dev: '1', ino: '1', tamanho: 0 }), ler: () => Buffer.alloc(0),
    lerJson: () => { estado.leituras += 1; return estado.cursor; },
    escreverJsonAtomico: (_arquivo, valor) => { estado.cursor = valor; estado.escritas.push(valor); },
    adquirirLock: () => { estado.locks += 1; return lock; },
    liberarLock: () => { estado.liberacoes += 1; },
  };
  return { estado, io };
}

const eventos = () => [];
const enviado = async (): Promise<ResultadoDaExportacao> => ({ estado: 'enviado', registros: 10, uids: [] });

test('RM109 C1: seleciona somente dias UTC fechados e os processa em ordem', async (t) => {
  await t.test('RM1: ordena a retomada e exclui o dia corrente', async () => {
    const a = arquivos({ contrato: CONTRATO_CURSOR_MATURIDADE, ultimoAteAceito: '2026-11-30T00:00:00.000Z' });
    let leiturasDeEventos = 0;
    const resultados = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos: () => { leiturasDeEventos += 1; return []; }, arquivos: a.io, exportar: enviado });
    assert.deepEqual(resultados.map((item) => item.window.desde), [
      '2026-11-30T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z',
    ]);
    assert.equal(resultados.some((item) => item.window.desde.startsWith('2026-12-03')), false);
    assert.deepEqual((a.estado.cursor as { ultimoAteAceito: string }).ultimoAteAceito, '2026-12-03T00:00:00.000Z');
    assert.equal(leiturasDeEventos, 1);
  });
});

test('RM109 C2: avança o cursor só depois de aceite e para na primeira rejeição', async (t) => {
  await t.test('RM2: conserva a primeira janela não aceita', async () => {
    const a = arquivos({ contrato: CONTRATO_CURSOR_MATURIDADE, ultimoAteAceito: '2026-11-30T00:00:00.000Z' });
    let chamada = 0;
    const exportar = async (): Promise<ResultadoDaExportacao> => ++chamada === 1
      ? { estado: 'enviado', registros: 10, uids: [], aviso: { mensagem: 'aceito com aviso' } }
      : { estado: 'rejeitado', registros: 10, uids: [], rejeicao: {
        contrato: 'ork.telemetria-rejeicao/v1', tipo: 'nao-retentavel', status: 400 } };
    const resultados = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos, arquivos: a.io, exportar });
    assert.deepEqual(resultados.map((item) => item.result.estado), ['enviado', 'rejeitado']);
    assert.equal(a.estado.escritas.length, 1);
    assert.equal((a.estado.cursor as { ultimoAteAceito: string }).ultimoAteAceito, '2026-12-01T00:00:00.000Z');

    const grande = arquivos();
    const local = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos, arquivos: grande.io, exportar: async () => { throw new Error('não deve transportar'); },
      serializarPayload: () => 'x'.repeat(MAXIMO_DA_REQUISICAO + 1) });
    assert.equal(local[0].result.estado, 'rejeitado');
    assert.equal(grande.estado.escritas.length, 0);

    const inicial = { contrato: CONTRATO_CURSOR_MATURIDADE, ultimoAteAceito: '2026-11-30T00:00:00.000Z' };
    const comFalha = arquivos(inicial);
    let chamadasPendentes = 0;
    const pendentes = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos, arquivos: comFalha.io, exportar: async () => {
        chamadasPendentes += 1;
        return { estado: 'pendente', registros: 10, uids: [] };
      } });
    assert.deepEqual(pendentes.map((item) => item.window.desde), ['2026-11-30T00:00:00.000Z']);
    assert.deepEqual(pendentes.map((item) => item.result.estado), ['pendente']);
    assert.deepEqual(comFalha.estado.cursor, inicial);
    assert.deepEqual({ chamadas: chamadasPendentes, escritas: comFalha.estado.escritas.length },
      { chamadas: 1, escritas: 0 });

    const semLock = arquivos(inicial, false);
    let chamadasOcupadas = 0;
    const ocupado = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos, arquivos: semLock.io, exportar: async () => {
        chamadasOcupadas += 1;
        return enviado();
      } });
    assert.deepEqual(ocupado.map((item) => item.result.estado), ['ocupado']);
    assert.deepEqual({ chamadas: chamadasOcupadas, leituras: semLock.estado.leituras,
      escritas: semLock.estado.escritas.length }, { chamadas: 0, leituras: 0, escritas: 0 });
  });
});

test('RM109 C4: dry-run ignora cursor e não usa rede, lock ou escrita', async (t) => {
  await t.test('RM4: mostra apenas o último dia fechado sem efeitos', async () => {
    const a = arquivos({ contrato: CONTRATO_CURSOR_MATURIDADE, ultimoAteAceito: '2026-01-01T00:00:00.000Z' });
    let chamadas = 0;
    const resultados = await enviarMaturidadeDiaria({ raiz: '/estado', contexto, agoraMs: () => AGORA,
      eventos, arquivos: a.io, dryRun: true, exportar: async (opcoes) => {
        chamadas += 1;
        assert.equal(opcoes.dryRun, true);
        return { estado: 'dry-run', registros: opcoes.registros.length, uids: [], payload: {
          resourceLogs: [] } };
      } });
    assert.deepEqual(resultados.map((item) => item.window.desde), ['2026-12-02T00:00:00.000Z']);
    assert.equal(resultados[0].result.payload !== undefined, true);
    assert.deepEqual({ chamadas, leituras: a.estado.leituras, locks: a.estado.locks,
      escritas: a.estado.escritas.length }, { chamadas: 1, leituras: 0, locks: 0, escritas: 0 });
  });
});

function dependenciasCli(parcial: Partial<DependenciasTelemetriaCli> = {}): Partial<DependenciasTelemetriaCli> {
  return {
    resolverAtivacao: () => ({ ligada: true, origem: 'builder', motivo: 'teste', pseudonimo: 'hash-pessoa' }),
    fontes: () => [], contexto: () => contexto, exportarMaturidade: async () => [],
    ...parcial,
  };
}

test('RM109 C3: telemetria desligada não consulta nem envia maturidade', async (t) => {
  await t.test('RM3: interrompe antes das dependências de maturidade', async () => {
    let chamadas = 0;
    const resultado = await comandoTelemetria({ raiz: '/estado', subcomando: 'enviar', json: true,
      escrever: () => {}, dependencias: dependenciasCli({
        resolverAtivacao: () => ({ ligada: false, origem: 'ausente', motivo: 'ausente', pseudonimo: null }),
        exportarMaturidade: async () => { chamadas += 1; throw new Error('não deve executar'); },
      }) });
    assert.equal(chamadas, 0);
    assert.deepEqual(resultado.resposta.maturity, []);
  });
});

test('RM109 C5: JSON e texto expõem os resultados diários em ordem nos dois locales', async (t) => {
  await t.test('RM5: preserva a lista e apresenta cada janela', async () => {
    const dias = [
      { window: { desde: '2026-12-01T00:00:00.000Z', ate: '2026-12-02T00:00:00.000Z' },
        result: { estado: 'enviado' as const, registros: 10, uids: [] } },
      { window: { desde: '2026-12-02T00:00:00.000Z', ate: '2026-12-03T00:00:00.000Z' },
        result: { estado: 'pendente' as const, registros: 10, uids: [] } },
    ];
    const json = await comandoTelemetria({ raiz: '/estado', subcomando: 'enviar', json: true,
      escrever: () => {}, dependencias: dependenciasCli({ exportarMaturidade: async () => dias }) });
    assert.equal(json.codigo, 1);
    assert.deepEqual((json.resposta.maturity as Array<{ window: { desde: string } }>).map((d) => d.window.desde),
      dias.map((d) => d.window.desde));
    for (const locale of ['pt-BR', 'en'] as const) {
      ativarLocale(locale);
      try {
        const linhas: string[] = [];
        await comandoTelemetria({ raiz: '/estado', subcomando: 'enviar', escrever: (linha) => linhas.push(linha),
          dependencias: dependenciasCli({ exportarMaturidade: async () => dias }) });
        const texto = linhas.join('\n');
        assert.match(texto, locale === 'pt-BR' ? /Maturidade \[/ : /Maturity \[/);
        assert.equal(dias.every((dia) => texto.includes(dia.window.desde)), true);
        const ordemNoTexto = linhas.filter((linha) => dias.some((dia) => linha.includes(dia.window.desde)))
          .map((linha) => dias.findIndex((dia) => linha.includes(dia.window.desde)));
        assert.deepEqual(ordemNoTexto, [0, 1]);
      } finally { ativarLocale(undefined); }
    }
  });
});
