import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { which } from './sys.mjs';
export function tmuxBinary() {
  return (
    which('tmux') ||
    (process.platform === 'darwin'
      ? ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].find((p) => {
          try {
            const s = fs.statSync(p);
            return s.isFile() && Boolean(s.mode & 0o111);
          } catch {
            return false;
          }
        })
      : null)
  );
}
const ps = (pid, format) =>
  execFileSync('ps', ['-p', String(pid), '-o', format], { timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
// What `ps` says about a process: one child process answers pid, tty, start time and command together, for any number of
// pids. A process that is running keeps its start time, so a positive answer is kept for 20 s as long as the pid still exists
// (signal 0, checked on every use: a process that died is dropped at once); "no such process" is kept for 5 s. A page that asks
// about every live session then starts no `ps` at all in between. Acting on an answer (typing into a terminal) asks fresh.
const KEEP_MS = 20000;
const KEEP_MISSING_MS = 5000;
const KEEP_MAX = 512;
const known = new Map(); // pid -> { at, info | null }
const fresh = (e) => Date.now() - e.at < (e.info ? KEEP_MS : KEEP_MISSING_MS);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
function parsePs(out) {
  const rows = new Map();
  for (const line of out.split('\n')) {
    const w = line.trim().split(/\s+/);
    // pid tty then lstart (five words: weekday, day and month in the locale's order, time, year) then the command, which may hold spaces
    if (w.length < 8 || !/^\d+$/.test(w[0])) continue;
    rows.set(Number(w[0]), {
      pid: Number(w[0]),
      command: path.basename(w.slice(7).join(' ')),
      started: w.slice(2, 7).join(' '),
      tty: w[1].replace(/^\/dev\//, ''),
    });
  }
  return rows;
}
function lookup(pids) {
  let rows = new Map();
  try {
    rows = parsePs(
      execFileSync('ps', ['-p', pids.join(','), '-o', 'pid=,tty=,lstart=,comm='], {
        timeout: 1000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString()
    );
  } catch (e) {
    // ps exits 1 when none of the pids exist; anything else (timeout, no ps) leaves them unknown
    if (e.status !== 1) return new Map();
  }
  const at = Date.now();
  if (known.size + pids.length > KEEP_MAX) known.clear();
  for (const pid of pids) known.set(pid, { at, info: rows.get(pid) || null });
  return rows;
}
const valid = (pid) => Number.isInteger(Number(pid)) && Number(pid) >= 2 && process.platform !== 'win32';
// Looks up several processes with one `ps`; processIdentity(pid) then answers from what was learned.
export function prefetchProcesses(pids) {
  const usable = (pid) => known.has(pid) && fresh(known.get(pid)) && (!known.get(pid).info || alive(pid));
  const need = [...new Set(pids.map(Number))].filter((pid) => valid(pid) && !usable(pid));
  if (need.length) lookup(need);
}
// { fresh: true } skips what was remembered: use it right before acting on the answer (typing into a terminal).
export function processIdentity(pid, { fresh: skip = false } = {}) {
  if (!valid(pid)) return null;
  pid = Number(pid);
  const hit = known.get(pid);
  if (!skip && hit && fresh(hit)) return hit.info && alive(pid) ? { ...hit.info } : null;
  lookup([pid]);
  const now = known.get(pid)?.info;
  return now ? { ...now } : null;
}
export function parentAgent(agent) {
  let pid = process.ppid;
  for (let i = 0; i < 10 && pid > 1; i++) {
    const info = processIdentity(pid);
    if (!info) return null;
    if (info.command === agent || info.command === agent + '.exe') return info;
    try {
      pid = Number(ps(pid, 'ppid='));
    } catch {
      return null;
    }
  }
  return null;
}
