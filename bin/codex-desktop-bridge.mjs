#!/usr/bin/env node
// Optional macOS launcher. Keep the desktop's arguments and JSON-RPC client,
// while letting FolioPier reach the same app-server over a private socket.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { isDesktopAppServer } from '../lib/codex-desktop-launch.mjs';

const binary = process.env.FOLIOPIER_CODEX_BINARY;
if (!binary || !path.isAbsolute(binary)) throw Error('Set FOLIOPIER_CODEX_BINARY to the original Codex executable');
const args = process.argv.slice(2);
const desktop = process.platform === 'darwin' && isDesktopAppServer(args);

function run(args, stdio) {
  const child = spawn(binary, args, { stdio });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(signal, () => child.kill(signal));
  }
  return child;
}

if (!desktop) {
  const [code] = await once(run(args, 'inherit'), 'exit');
  process.exitCode = code ?? 1;
} else {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const folder = path.join(home, 'foliopier-bridge');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw Error('FolioPier Codex bridge directory must be private');

  const socket = path.join(folder, `app-${process.pid}.sock`);
  const link = path.join(folder, 'desktop.sock');
  const pendingLink = path.join(folder, `link-${process.pid}`);
  const existingLink = fs.lstatSync(link, { throwIfNoEntry: false });
  if (existingLink && (!existingLink.isSymbolicLink() || existingLink.uid !== process.getuid()))
    throw Error('FolioPier Codex bridge socket path is already in use');
  const child = run([...args, '--listen', `unix://${socket}`], ['ignore', 'ignore', 'inherit']);
  const exited = once(child, 'exit');
  let ws;
  let input;
  let target;
  try {
    for (let i = 0; i < 200 && !fs.existsSync(socket) && child.exitCode === null; i++) await delay(25);
    target = fs.realpathSync.native(socket);
    const entry = fs.lstatSync(target);
    const parent = fs.lstatSync(path.dirname(target));
    if (!entry.isSocket() || entry.uid !== process.getuid() || parent.uid !== process.getuid()
      || !parent.isDirectory() || (parent.mode & 0o077))
      throw Error('Codex must listen on a socket in a private directory');
    fs.chmodSync(target, 0o600);
    ws = new WebSocket('ws://localhost/rpc', {
      createConnection: () => net.createConnection(socket),
      handshakeTimeout: 5000,
      maxPayload: 128 * 1024 * 1024,
    });
    await once(ws, 'open');
    ws.on('error', () => child.kill());
    ws.on('close', () => child.kill());
    ws.on('message', (bytes) => {
      if (!process.stdout.write(bytes + '\n')) ws.pause();
    });
    process.stdout.on('drain', () => ws.resume());
    process.stdout.on('error', () => child.kill());
    fs.symlinkSync(target, pendingLink);
    fs.renameSync(pendingLink, link);

    input = createInterface({ input: process.stdin });
    input.on('line', (line) => {
      if (!line || ws.readyState !== WebSocket.OPEN) return;
      ws.send(line, (error) => {
        if (error) child.kill();
        else if (ws.bufferedAmount < 1024 * 1024) input.resume();
      });
      if (ws.bufferedAmount >= 1024 * 1024) input.pause();
    });
    input.on('close', () => child.kill());
    const [code] = await exited;
    process.exitCode = code ?? 1;
  } finally {
    input?.close();
    ws?.terminate();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    try {
      if (fs.readlinkSync(link) === target) fs.unlinkSync(link);
    } catch {}
    for (const file of [pendingLink, socket]) {
      try { fs.unlinkSync(file); } catch {}
    }
  }
}
