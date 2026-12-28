/**
 * RM-121 F3: os textos do envio de memória ao time. O pt-BR é a fonte, e o inglês tem o mesmo tipo.
 *
 * Tenant, time, motivo e nome de comando são dados e saem iguais nas duas línguas. Nenhum texto leva título, conteúdo
 * nem conexão.
 */
import { Locale, localeAtivo } from './locale';

const PT = {
  /** O check `fila do time` do `ork doctor`. */
  doctor: {
    destino: (timeId: string, tenantId: string) => `time ${timeId} (tenant ${tenantId})`,
    vazia: 'fila vazia',
    itens: (n: number) => `${n} ${n === 1 ? 'envio' : 'envios'} na fila`,
    maisAntigo: (quando: string, idade: string) => `o mais antigo é de ${quando} (há ${idade})`,
    esperamBuilder: (n: number) => n === 0 ? 'nenhum espera o builder' : `${n} ${n === 1 ? 'espera' : 'esperam'} o builder`,
    ultimoMotivo: (motivo: string) => `último motivo: ${motivo}`,
    semMotivo: 'nenhuma falha registrada',
    semDestino: 'destino não configurado nesta máquina',
    ilegiveis: (n: number) => `${n} ${n === 1 ? 'envio que não pode ser lido' : 'envios que não podem ser lidos'} (memory.queue.item-unreadable)`,
    filaRecusada: (motivo: string) => `a fila não pôde ser lida: ${motivo}`,
    destinosRecusados: (motivo: string) => `o arquivo de destinos não pôde ser lido: ${motivo}`,
    correcaoEnviar: '`ork memory time fila` mostra cada envio, e `ork memory time reenviar --todos` envia agora',
    correcaoBuilder: 'veja os envios com `ork memory time fila` e escolha, para cada um que espera, `ork memory time reenviar`, `refazer` ou `descartar`',
    correcaoAtualizar: 'atualize o `orkmind` desta máquina, porque ele ainda não atende o pedido do time, e rode `ork memory time reenviar --todos`',
    correcaoDestino: 'configure o destino com `ork memory time configurar`; os envios continuam na fila até lá',
    correcaoIlegiveis: 'veja os `request_id` com `ork memory time fila`; eles só saem com `ork memory time descartar <request_id> --confirmar`',
    correcaoFila: 'na pasta do usuário do `ork`, `time`, `time/fila` e `time/estado` precisam ser pastas suas, em 0700 e sem link simbólico',
    correcaoDestinos: 'na pasta do usuário do `ork`, `time-destinos.json` precisa ser um arquivo seu, em 0600 e sem link simbólico; ' +
      'corrija ou remova o arquivo e rode `ork memory time configurar`',
  },
};

export type TextosDoEnvio = typeof PT;

const EN: TextosDoEnvio = {
  doctor: {
    destino: (timeId, tenantId) => `team ${timeId} (tenant ${tenantId})`,
    vazia: 'queue is empty',
    itens: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} in the queue`,
    maisAntigo: (quando, idade) => `the oldest is from ${quando} (${idade} ago)`,
    esperamBuilder: (n) => n === 0 ? 'none waits for the builder' : `${n} ${n === 1 ? 'waits' : 'wait'} for the builder`,
    ultimoMotivo: (motivo) => `last reason: ${motivo}`,
    semMotivo: 'no failure recorded',
    semDestino: 'destination not configured on this machine',
    ilegiveis: (n) => `${n} ${n === 1 ? 'submission' : 'submissions'} that cannot be read (memory.queue.item-unreadable)`,
    filaRecusada: (motivo) => `the queue could not be read: ${motivo}`,
    destinosRecusados: (motivo) => `the destinations file could not be read: ${motivo}`,
    correcaoEnviar: '`ork memory time fila` lists each submission, and `ork memory time reenviar --todos` sends them now',
    correcaoBuilder: 'list the submissions with `ork memory time fila` and pick, for each one that waits, `ork memory time reenviar`, `refazer` or `descartar`',
    correcaoAtualizar: 'update `orkmind` on this machine, because it does not handle the team request yet, and run `ork memory time reenviar --todos`',
    correcaoDestino: 'configure the destination with `ork memory time configurar`; the submissions stay in the queue until then',
    correcaoIlegiveis: 'find each `request_id` with `ork memory time fila`; they only leave with `ork memory time descartar <request_id> --confirmar`',
    correcaoFila: 'in the `ork` user folder, `time`, `time/fila` and `time/estado` must be folders you own, with mode 0700 and no symbolic link',
    correcaoDestinos: 'in the `ork` user folder, `time-destinos.json` must be a file you own, with mode 0600 and no symbolic link; ' +
      'fix or remove the file and run `ork memory time configurar`',
  },
};

const TEXTOS: Readonly<Record<Locale, TextosDoEnvio>> = { 'pt-BR': PT, en: EN };

/** Os textos na língua pedida ou, sem ela, na língua ativa. */
export const textosDoEnvio = (locale: Locale = localeAtivo()): TextosDoEnvio => TEXTOS[locale];
