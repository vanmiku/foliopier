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
// ps prints lstart in the locale's format (en_GB: "Sat 19 Dec 18:34:14 2026", C: "Sat Dec 19 18:34:14 2026"). Hooks run in
// the agent's language, the service often in none, so every ps here runs in the C locale: the same process gives the same
// start time in both, matching what Claude Code itself records (procStart).
const PS_ENV = () => ({ ...process.env, LC_ALL: 'C', LC_TIME: 'C', LANG: 'C' });
const ps = (pid, format) =>
  execFileSync('ps', ['-p', String(pid), '-o', format], { timeout: 500, stdio: ['ignore', 'pipe', 'ignore'], env: PS_ENV() })
    .toString()
    .trim();
// What `ps` says about a process: one child process answers pid, tty, start time and command together, for any number of
// pids. A process that is running keeps its start time, so a positive answer is kept for 20 s as long as the pid still exists
// (signal 0, checked on every use: a process that died is dropped at once); "no such process" is kept for 5 s. A page that asks
// about every live session then starts no `ps` at all in between.
// Acting on an answer (typing into a terminal) never uses what was kept: processIdentity(pid, { fresh: true }) is the result of
// a lookup made right then and nothing else; when that lookup fails the answer is "unknown" (null) and the old entry is dropped.
const KEEP_MS = 20000;
const KEEP_MISSING_MS = 5000;
const KEEP_MAX = 1024;
const known = new Map(); // pid -> { at, info | null }
// replaceable by tests: how ps is run and whether a pid exists
export const probes = {
  run: (pids) =>
    execFileSync('ps', ['-p', pids.join(','), '-o', 'pid=,tty=,lstart=,comm='], {
      timeout: 1000,
      env: PS_ENV(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString(),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  },
};
const fresh = (e) => Date.now() - e.at < (e.info ? KEEP_MS : KEEP_MISSING_MS);
const usable = (pid) => {
  const e = known.get(pid);
  return Boolean(e) && fresh(e) && (!e.info || probes.alive(pid));
};
// Two start times of the same process are the same: spaces collapsed, and an English day-before-month spelling
// ("Sat 19 Dec …", recorded by a hook before ps ran in the C locale) read as the C one ("Sat Dec 19 …").
export const startKey = (s) =>
  String(s || '').trim().replace(/\s+/g, ' ').replace(/^([A-Za-z]{3}) (\d{1,2}) ([A-Za-z]{3}) /, '$1 $3 $2 ');
export const sameStart = (a, b) => Boolean(a) && Boolean(b) && startKey(a) === startKey(b);
export function parsePs(out) {
  const rows = new Map();
  for (const line of String(out).split('\n')) {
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
// Asks ps about `pids`. Returns Map pid -> info for those that exist, or null when ps itself failed (timeout, no ps):
// then nothing is known about any of them, and what was kept for them is dropped.
function lookup(pids, protect = new Set(pids)) {
  let rows;
  try {
    rows = parsePs(probes.run(pids));
  } catch (e) {
    // ps exits 1 when some or all of the pids do not exist, and still prints the ones that do
    if (e?.status === 1) rows = parsePs(e.stdout);
    else {
      for (const pid of pids) known.delete(pid);
      return null;
    }
  }
  const at = Date.now();
  // make room by dropping the oldest entries that the current scan does not use (hits included), not by forgetting everything
  for (const key of known.keys()) {
    if (known.size + pids.length <= KEEP_MAX) break;
    if (!protect.has(key)) known.delete(key);
  }
  for (const pid of pids) {
    known.delete(pid);
    known.set(pid, { at, info: rows.get(pid) || null });
  }
  return rows;
}
const valid = (pid) => Number.isInteger(Number(pid)) && Number(pid) >= 2 && process.platform !== 'win32';
// Looks up several processes with one `ps`; processIdentity(pid) then answers from what was learned.
export function prefetchProcesses(pids) {
  const scan = [...new Set(pids.map(Number))].filter(valid);
  const need = [];
  for (const pid of scan) {
    if (usable(pid)) {
      const e = known.get(pid); // a hit counts as recently used: it is the last to go
      known.delete(pid);
      known.set(pid, e);
    } else need.push(pid);
  }
  if (need.length) lookup(need, new Set(scan));
}
export function processIdentity(pid, { fresh: skip = false } = {}) {
  if (!valid(pid)) return null;
  pid = Number(pid);
  if (skip) {
    // the result of this lookup and nothing else; a failed lookup is "unknown"
    const rows = lookup([pid]);
    const info = rows?.get(pid);
    return info ? { ...info } : null;
  }
  if (usable(pid)) {
    const e = known.get(pid);
    return e.info ? { ...e.info } : null;
  }
  const info = lookup([pid])?.get(pid);
  return info ? { ...info } : null;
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
