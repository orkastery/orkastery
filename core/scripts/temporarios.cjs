#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { abrirTemporarioSupervisionado } = require('../dist/temporarios.js');

const SINAIS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

function numeroDoSinal(sinal) {
  return os.constants.signals[sinal] || 15;
}

function publicarAquisicao(tipo, caminho) {
  const arquivo = process.env.ORK_TEMPORARIOS_EVENTO;
  if (!arquivo) return;
  fs.appendFileSync(arquivo, JSON.stringify({ contrato: 'ork.temporarios-evento/v1', tipo, caminho }) + '\n');
}

function abrirTemporario(prefixo, raiz) {
  const temporario = abrirTemporarioSupervisionado({ prefixo, ...(raiz ? { raiz } : {}) });
  publicarAquisicao(prefixo, temporario.caminho);
  return temporario;
}

function criarSupervisorDeRoteiro() {
  const filhos = new Set();
  let sinalRecebido = null;
  const tratadores = new Map();
  for (const sinal of SINAIS) {
    const tratar = () => {
      sinalRecebido ||= sinal;
      for (const filho of filhos) filho.kill(sinal);
    };
    tratadores.set(sinal, tratar);
    process.on(sinal, tratar);
  }
  return {
    spawn(comando, argumentos, opcoes) {
      const filho = spawn(comando, argumentos, opcoes);
      filhos.add(filho);
      filho.once('close', () => filhos.delete(filho));
      return filho;
    },
    codigo(code, sinalDoFilho) {
      const sinal = sinalRecebido || sinalDoFilho;
      return sinal ? 128 + numeroDoSinal(sinal) : code ?? 1;
    },
    fechar() {
      for (const [sinal, tratar] of tratadores) process.off(sinal, tratar);
    },
  };
}

function executarControlado(comando, argumentos, opcoes = {}) {
  return new Promise((resolve) => {
    const supervisor = criarSupervisorDeRoteiro();
    const filho = supervisor.spawn(comando, argumentos, opcoes);
    let erro = null;
    filho.once('error', (e) => { erro = e; });
    filho.once('close', (code, sinal) => {
      const final = supervisor.codigo(code, sinal);
      supervisor.fechar();
      resolve({ code: final, erro });
    });
  });
}

module.exports = { abrirTemporario, criarSupervisorDeRoteiro, executarControlado, numeroDoSinal };
