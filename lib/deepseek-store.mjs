// DeepSeek Harness's own records, read-only.
//   <home>/sessions/--<working folder>--/<session id>/session.v<N>.jsonl.zstd    one event per line, see lib/deepseek-session.mjs
// <home> is ~/.dsh or DSH_HOME. N is the format's version: an update writes a new file next to the old one, and the highest is
// current. `.jsonl` without compression is a setting of theirs. The first line is the header: id, working folder, origin.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFrames } from './zstd-frames.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isSessionId = id => typeof id === 'string' && UUID.test(id);
// MYDASH_AGENT_HOMES: one folder standing in for every such agent's own (tests)
export const home = () => process.env.MYDASH_DEEPSEEK_HOME
  || (process.env.MYDASH_AGENT_HOMES ? path.join(process.env.MYDASH_AGENT_HOMES, 'dsh') : process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
export const sessionsRoot = () => path.join(home(), 'sessions');

const LOG = /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/;
export const isLogName = name => LOG.test(name);
export const logVersion = file => Number(LOG.exec(path.basename(file))?.[1] || 0);

const FILE_MAX = 256 * 1024 * 1024;
// about `bytes` of text from the beginning (head) or the end of a session file, in whole lines; all: nothing was left out
export function readLog(file, bytes, { head = false } = {}) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (file.endsWith('.zstd')) {
      if (size > FILE_MAX) return { text: '', all: false };
      const buf = Buffer.alloc(size); const n = fs.readSync(fd, buf, 0, size, 0);
      return readFrames(buf.subarray(0, n), bytes, { head });
    }
    const len = Math.min(size, bytes), buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, head ? 0 : size - len);
    let text = buf.subarray(0, n).toString('utf8');
    if (len < size) text = head ? text.slice(0, text.lastIndexOf('\n') + 1) : text.slice(text.indexOf('\n') + 1);
    return { text, all: len === size };
  } finally { fs.closeSync(fd); }
}
export const parseLines = text => text.split('\n').flatMap(line => { try { const o = JSON.parse(line); return o && typeof o === 'object' ? [o] : []; } catch { return []; } });
export function sessionHeader(records) {
  const h = records[0];
  return h?.type === 'session' && isSessionId(h.id) && typeof h.cwd === 'string' && path.isAbsolute(h.cwd) ? h : null;
}
// Session id → the folder it was started in
export function launchDir(id) {
  if (!isSessionId(id)) return null;
  let folders = []; try { folders = fs.readdirSync(sessionsRoot()); } catch { return null; }
  for (const f of folders) {
    const dir = path.join(sessionsRoot(), f, id);
    let names = []; try { names = fs.readdirSync(dir).filter(isLogName); } catch { continue; }
    for (const name of names.sort((a, b) => logVersion(b) - logVersion(a))) {
      try { const h = sessionHeader(parseLines(readLog(path.join(dir, name), 1, { head: true }).text)); if (h?.id === id) return h.cwd; } catch {}
    }
  }
  return null;
}
