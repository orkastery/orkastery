#!/usr/bin/env node
'use strict';

const fs = require('node:fs');

const buffer = Buffer.alloc(32768);
const tamanho = fs.readSync(0, buffer, 0, buffer.length, null);
const entrada = buffer.subarray(0, tamanho);
if (process.env.ORK_SENSOR_CAPTURE) fs.writeFileSync(process.env.ORK_SENSOR_CAPTURE, entrada);
fs.writeSync(1, process.env.ORK_SENSOR_FAKE_STDOUT || '');
fs.writeSync(2, process.env.ORK_SENSOR_FAKE_STDERR || '');
process.exit(Number(process.env.ORK_SENSOR_FAKE_STATUS || 0));
