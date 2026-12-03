#!/usr/bin/env node
'use strict';
// Sensor passivo: stdout vazio e exit 0 não aprovam nem negam uma ferramenta.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { accountFailure } = require('./quota-signal');

// O pedido do núcleo cabe dentro desta chamada e o gancho do host mantém uma
// margem acima dela. O teste lê estes valores das fontes reais.
const PRAZO_DA_CHAMADA_PERMISSION_REQUEST_MS = 3_610_000;

function decisaoDaPermissao(behavior, interrupt = false,
  message = 'Permissão negada pelo pedido correlacionado do Orkastery.') {
  const decision = behavior === 'allow' ? { behavior } : {
    behavior: 'deny',
    message,
    ...(interrupt ? { interrupt: true } : {}),
  };
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
  }));
}

function executar() {
  const limite = 1024 * 1024;
  const buffer = Buffer.alloc(limite + 1);
  let bytes = 0;
  while (bytes <= limite) {
    const n = fs.readSync(0, buffer, bytes, buffer.length - bytes, null);
    if (!n) break;
    bytes += n;
    if (bytes > limite) return;
  }
  const h = JSON.parse(buffer.subarray(0, bytes).toString('utf8'));
  if (!h || typeof h.cwd !== 'string' || !path.isAbsolute(h.cwd) ||
      typeof h.session_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(h.session_id)) return;
  const tipos = { PermissionRequest: 'permission_request', Notification: 'notification',
    Stop: 'stop', SubagentStop: 'subagent_stop', PostToolUse: 'heartbeat' };
  let tipo = tipos[h.hook_event_name];
  if (!tipo) return;
  const payload = { observedAt: new Date().toISOString() };
  const permissionRequest = h.hook_event_name === 'PermissionRequest';
  const dispatchId = process.env.ORK_DISPATCH_ID;
  const dispatchThread = process.env.ORK_DISPATCH_THREAD;
  const despachoMarcado = permissionRequest && typeof dispatchId === 'string' && dispatchId.length > 0 &&
    typeof dispatchThread === 'string' && dispatchThread.length > 0;
  if (permissionRequest) {
    const entrada = h.tool_input && typeof h.tool_input === 'object' ? h.tool_input : {};
    if (typeof h.tool_name === 'string') payload.tool_name = h.tool_name;
    const caminho = typeof entrada.file_path === 'string' ? entrada.file_path : entrada.path;
    if (typeof caminho === 'string') payload.path = caminho;
    if (typeof entrada.command === 'string') payload.command = entrada.command;
    if (typeof entrada.description === 'string') payload.description = entrada.description;
    if (typeof h.permission_mode === 'string') payload.permission_mode = h.permission_mode;
    if (despachoMarcado) payload.sensor_timeout_ms = PRAZO_DA_CHAMADA_PERMISSION_REQUEST_MS;
  }
  if (permissionRequest || h.hook_event_name === 'PostToolUse') {
    if (typeof h.agent_id === 'string') payload.agent_id = h.agent_id;
    if (typeof h.tool_use_id === 'string') payload.tool_use_id = h.tool_use_id;
  }
  if (h.hook_event_name === 'Notification') payload.notificationType = h.notification_type;
  // RM-037 (CHECK 3 da ork-rm037defeit2): o Stop conta o trabalho que ainda vai acordar a sessão. Com despertar agendado
  // (CronCreate, ScheduleWakeup, /loop) ou tarefa MCP, o Claude Code mostra a sessão `idle`; só a entrada do Stop separa
  // a sessão encerrada da que vai voltar a escrever. Runtime sem os campos não manda nada, e o ork não supõe zero.
  if (h.hook_event_name === 'Stop') {
    if (Array.isArray(h.background_tasks)) payload.backgroundTasks = h.background_tasks.length;
    if (Array.isArray(h.session_crons)) payload.sessionCrons = h.session_crons.length;
  }
  const falhaDaConta = accountFailure(h);
  if (falhaDaConta && (tipo === 'notification' || tipo === 'stop')) payload.accountFailure = falhaDaConta;
  // tool_use_id identifica replay da mesma ferramenta. Sem id do protocolo,
  // cada invocação é uma ocorrência; stat do transcript não identifica eventos.
  payload.eventId = typeof h.tool_use_id === 'string'
    ? createHash('sha256').update(JSON.stringify([h.hook_event_name, h.tool_use_id, h.agent_id])).digest('hex')
    : randomUUID();
  if (h.hook_event_name === 'PostToolUse' && h.tool_name === 'Bash') {
    const resposta = h.tool_response;
    if (resposta?.interrupted || (resposta?.exit_code !== undefined && resposta.exit_code !== 0) ||
        (resposta?.exitCode !== undefined && resposta.exitCode !== 0)) return;
    const comando = h.tool_input?.command;
    const saida = typeof resposta === 'string' ? resposta : resposta?.stdout;
    const shaCurto = typeof saida === 'string' ? /^\[[^\]\n]+ ([a-f0-9]{7,64})\]/m.exec(saida)?.[1] : null;
    if (typeof comando === 'string' && /(?:^|[;&|\n])\s*git\s+commit(?:\s|$)/.test(comando) && shaCurto) {
      const git = spawnSync('git', ['log', '-1', '--format=%H'], {
        cwd: h.cwd, encoding: 'utf8', timeout: 1000, maxBuffer: 4096,
      });
      const sha = git.stdout?.trim();
      if (git.status === 0 && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) && sha.startsWith(shaCurto)) {
        tipo = 'commit'; payload.commit = sha;
      }
    }
  }
  const enviar = (p) => spawnSync(process.env.ORK_SENSOR_CLI || 'ork',
    ['sessions', 'event', '--tipo', tipo, '--sessao', h.session_id], {
      cwd: h.cwd, input: JSON.stringify(p), encoding: 'utf8',
      timeout: despachoMarcado ? PRAZO_DA_CHAMADA_PERMISSION_REQUEST_MS : 3000,
      maxBuffer: 32768, windowsHide: true,
    });
  let r = enviar(payload);
  // Um processo que chegou a um status terminal concluiu a chamada. Alguns hosts
  // ainda anexam um erro de supervisão ao resultado, sem invalidar status e saída.
  const erroTerminal = () => r.status === null ? r.error : undefined;
  // Núcleo anterior à correlação por chamada recusa os campos antes de gravar o heartbeat.
  if (!despachoMarcado && ['heartbeat', 'commit'].includes(tipo) && r.status === 1 &&
      /campo de payload inválido: (?:agent_id|tool_use_id)$/m.test(r.stderr || '')) {
    const { agent_id: _agente, tool_use_id: _chamada, ...semIdentidadeDaChamada } = payload;
    r = enviar(semIdentidadeDaChamada);
  }
  // O `ork` de antes das contagens recusa o campo novo antes de gravar qualquer coisa: o Stop vai de novo sem elas, como ia.
  if (r.status === 1 && /campo de payload inválido: (?:backgroundTasks|sessionCrons)$/m.test(r.stderr || '')) {
    const { backgroundTasks: _tarefas, sessionCrons: _despertares, ...semContagens } = payload;
    r = enviar(semContagens);
  }
  // O núcleo anterior à ponte recusa a projeção nova antes de reconhecer o
  // PermissionRequest. Nesse caso o sensor permanece passivo, como no Stop.
  if (despachoMarcado && r.status === 1 && !erroTerminal() && !r.stdout?.trim() &&
      /campo de payload inválido: (?:tool_name|path|command|description|permission_mode|sensor_timeout_ms|agent_id|tool_use_id)$/m
        .test(r.stderr || '')) return;
  if (despachoMarcado) {
    const falha = () => decisaoDaPermissao('deny', false,
      'Permissão negada porque a integração do Orkastery falhou; nenhuma decisão do dono foi aplicada.');
    if (r.status !== 0 || erroTerminal() || !r.stdout?.trim()) return falha();
    let resposta;
    try { resposta = JSON.parse(r.stdout); }
    catch { return falha(); }
    // Núcleo antigo ou integração indisponível preservam o contrato passivo.
    if (resposta?.contrato !== 'ork.permission-decision/v1' || resposta.reconhecido !== true ||
        resposta.disponivel === false) return;
    if (resposta.sessionId !== h.session_id || resposta.disponivel !== true) return falha();
    if (resposta.behavior === 'allow' && typeof resposta.pedidoId === 'string' && resposta.pedidoId.length > 0) {
      return decisaoDaPermissao('allow');
    }
    if (resposta.behavior === 'deny') return decisaoDaPermissao('deny', resposta.interrupt === true);
    return falha();
  }
  if (r.status !== 0) {
    // Recusa conhecida não identifica o papel da sessão nem comprova ingestão.
    const semVinculo = r.status === 1 && !erroTerminal() && !r.stdout?.trim() &&
      r.stderr?.trim() === 'evento recusado: sessão desconhecida; confira ork thread status';
    process.stderr.write(semVinculo
      ? 'ork sensor: sessão sem fase vinculada; evento não ingerido. Se foi despachada pelo Ork, confira o vínculo com ork thread status.\n'
      : 'ork sensor: evento não ingerido; confira o CLI e a sessão registrada.\n');
  }
}
try { executar(); }
catch { process.stderr.write('ork sensor: entrada inválida ou sensor indisponível.\n'); }
process.exitCode = 0;
