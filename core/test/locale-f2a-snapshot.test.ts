/**
 * RM-061, fatia F2a: o texto pt-BR dos comandos que a fatia passa pelo catalogo fica igual byte a
 * byte. Os casos moram em `locale-f2a-casos.ts`; a fixture foi gerada uma vez por eles sobre o codigo
 * da base (antes da F2a) e este teste so compara. Os nomes comecam por "locale pt-BR F2a:" para cada
 * claim rodar so o seu.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { gerarCasos } from './locale-f2a-casos';

const FIXTURE = path.resolve(__dirname, '../../test/fixtures/locale-f2a-pt-BR.json');
const AJUDA_TELEMETRIA =
  '  telemetria status|ligar|desligar [--json] Adesão privada e estado do exportador OpenTelemetry\n' +
  '  telemetria enviar [--dry-run] [--offset <byte>] [--json]  Envia logs OTLP/HTTP; dry-run começa no início ou no offset, sem ler cursor\n' +
  '  telemetria maturidade --desde ISO --ate ISO [--json]  Calcula indicadores locais; DORA exige fatos externos\n';

function semAdicaoDaTelemetria(texto: string): string {
  const partes = texto.split(AJUDA_TELEMETRIA);
  assert.equal(partes.length, 2, 'ajuda da telemetria existe uma vez, com os bytes esperados');
  return partes.join('');
}

const BLOCO_NETWORK_EMPRESA =
  '  network empresa criar|inscrever|aceitar   Rede coletiva privada da empresa: cria o repositorio privado dedicado;\n' +
  '        publicar|status|sair|revogar [--json]    empresa registra e maestro aceita por accountId (RM-089)\n' +
  '        criar ... [--nivel observar|avisar|exigir] [--recibo-versao V]  cobertura da reserva coletiva\n';

/** A família nova não pertence à base congelada da F2a; todo o restante continua byte a byte. */
function semNetworkEmpresa(texto: string): string {
  const partes = texto.split(BLOCO_NETWORK_EMPRESA);
  assert.equal(partes.length, 2, 'ajuda de network empresa existe uma vez, com os bytes esperados');
  return partes.join('');
}

const BLOCO_MEMORY_TIME = [
  '  memory time configurar --inscricao ID --tenant T --time ID --segredo NOME [--orkmind CAMINHO] [--json]  Grava o destino do envio ao time; não se conecta (RM-121)',
  '  memory time declarar [--tenant T] [--issue N] [--nova-chave] [--json]  Cria a chave da máquina, se faltar, e escreve a declaração; --issue publica com confirmação',
  '  memory time cadastro --comentario URL [--inscricao ID] [--json]  Para o operador: confere o comentário e escreve o cadastro da máquina',
  '  memory time conferir [--tenant T] [--time ID] [--json]  Pergunta à instância quem ela reconhece e guarda o perfil',
  '  memory time fila [--json]                 Lista os envios que esperam, sem título nem conteúdo',
  '  memory time reenviar <request_id>|--todos [--json]  Envia agora os mesmos bytes',
  '  memory time refazer <request_id> [--json]  Assina de novo um envio recusado, com outro request_id',
  '  memory time descartar <request_id> --confirmar [--json]  Tira o envio da fila',
  '  memory time entregar [--silencioso] [--json]  Roda uma rodada de entrega; ORK_FILA_DO_TIME=0 desliga só o início automático',
  '  memory time catalogo [--tenant T] [--time ID] [--guardado] [--json]  Pede o catálogo do time à instância, guarda e lista; --guardado lista o último, sem usar a rede',
  '  memory time marcar --titulo TEXTO --conteudo TEXTO|--arquivo CAMINHO --importancia NOME --contexto TIPO:ID --tags CAMADA=TIPO:ID,... [--tenant T] [--time ID] [--candidata ID|--handoff THREAD [--item ID]] [--rascunho ID] [--json]  Cria ou muda um rascunho de memória do time; não envia',
  '  memory time candidatas [<thread>] [--fase FASE] [--dispensar ID] [--json]  Lista as decisões e lições que podem virar memória do time; --dispensar tira uma da lista',
  '  memory time rascunhos [--json]            Lista rascunhos e memórias enviadas, com id, destino e estado',
  '  memory time previa <id> [--json]          Mostra o registro que seria assinado; não envia',
  '  memory time confirmar <id>... | --todos [--json]  Mostra cada prévia, espera a resposta no terminal e põe na fila as aprovadas',
  '  memory time apagar <id> --confirmar [--json]  Apaga o rascunho e dispensa a candidata dele',
  '  memory time revisar [<request_hash>] [--tenant T] [--time ID] [--json]  Lista os pedidos que aguardam a revisão do time; com o hash, mostra o pedido e pede a decisão no terminal',
  '  memory time pedidos [--tenant T] [--time ID] [--json]  Lista os seus pedidos ao time, com o estado e o motivo da recusa',
  '  memory time perfil --pessoa ID --perfil NOME [--tenant T] [--time ID] [--json]  Troca o perfil de uma pessoa do time, com confirmação no terminal',
].map((linha) => `${linha}\n`).join('');

/** A RM-121, nas fatias F3, F4 e F5, acrescenta `memory time`, com uma linha por ação; a base congelada da F2a continua sem elas. */
function semMemoryTime(texto: string): string {
  const partes = texto.split(BLOCO_MEMORY_TIME);
  assert.equal(partes.length, 2, 'ajuda de memory time existe uma vez, com os bytes esperados');
  return partes.join('');
}

const RECUO_DA_AJUDA = ' '.repeat(44);
const SONDAR_DA_BASE = `${RECUO_DA_AJUDA}(--sondar: uma chamada real de embedding, com a latencia)\n`;
const SONDAR_COM_TIME = `${RECUO_DA_AJUDA}(--sondar: uma chamada real de embedding, com a latencia, e a leitura das obrigatorias do time)\n`;

/** A RM-121 F6a muda só a linha de `--sondar` em `memory status`; a base congelada da F2a continua com a linha antiga. */
function comSondarDaBase(texto: string): string {
  const partes = texto.split(SONDAR_COM_TIME);
  assert.equal(partes.length, 2, 'ajuda de --sondar com o time existe uma vez, com os bytes esperados');
  return partes.join(SONDAR_DA_BASE);
}

/** A RM-105 acrescenta um check local; a base congelada da F2a continua sem essa linha. */
function semTemporarioEfetivo(texto: string): string {
  const linhas = texto.split('\n');
  const indice = linhas.findIndex((linha) => /^  \[(?:ok|warn|FAIL)\]\s+temporario efetivo\s{2}/.test(linha));
  if (indice < 0) return texto;
  linhas.splice(indice, 1);
  if (linhas[indice]?.includes('correcao:')) linhas.splice(indice, 1);
  return linhas.join('\n');
}

/**
 * RM-071 F1 (D4): `roadmap fluxo` entrou na família `roadmap` da ajuda, e a fixture recebeu só este bloco, logo depois de
 * `roadmap status`. O recorte confere que o bloco aparece uma vez, com estes bytes, na ajuda gerada e na fixture.
 */
const BLOCO_ROADMAP_FLUXO =
  '  roadmap fluxo <RM-NNN> [--json]           Espera do item por motivo na semana corrente, no fuso do dono, com cobertura\n' +
  '                                            e lacunas tipadas; F2 a F8 saem como indisponíveis (RM-071)\n';

function comRoadmapFluxo(texto: string, origem: string): string {
  assert.equal(texto.split(BLOCO_ROADMAP_FLUXO).length, 2, `${origem}: ajuda de roadmap fluxo existe uma vez, com os bytes esperados`);
  return texto;
}

test('locale pt-BR F2a: doctor, onboarding, experiencia, thread, phase e ajuda iguais byte a byte a base', () => {
  const esperado = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Record<string, string>;
  const obtido = gerarCasos();
  assert.deepEqual(Object.keys(obtido), Object.keys(esperado), 'os mesmos casos, na mesma ordem');
  for (const nome of Object.keys(esperado)) {
    const ajuda = nome.startsWith('ajuda cli:');
    const semTemporario = semTemporarioEfetivo(obtido[nome]);
    const semTelemetria = ajuda ? semAdicaoDaTelemetria(semTemporario) : semTemporario;
    const semFamiliasNovas = ajuda ? comSondarDaBase(semMemoryTime(semNetworkEmpresa(semTelemetria))) : semTelemetria;
    if (ajuda) {
      comRoadmapFluxo(semFamiliasNovas, `${nome} gerada`);
      comRoadmapFluxo(esperado[nome], `${nome} na fixture`);
    }
    assert.equal(semFamiliasNovas, esperado[nome], nome);
  }
});

test('IDS1: retratos pt-BR de criacao persistida terminam com thread.id=<id>', () => {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Record<string, string>;
  const persistidos = Object.entries(fixture).filter(([nome]) => nome.startsWith('thread cli: new ') &&
    !nome.includes('simulacao') && !nome.includes('sem nome') && !nome.includes('invalido') &&
    !nome.includes('sem comando') && !nome.includes('incompleto') && !nome.includes('exige worktree') &&
    !nome.includes('worktree e sem-worktree'));
  assert.ok(persistidos.length > 0);
  for (const [nome, texto] of persistidos) {
    const stdout = texto.split('[stderr]')[0];
    assert.match(stdout, /thread\.id=[a-z0-9-]+\n$/, nome);
  }
});
