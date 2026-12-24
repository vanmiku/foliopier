import path from 'node:path';
import fs from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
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
// pids. The pages ask about every live session, and on a very busy computer `ps` alone can take more than a second, during
// which nothing else is answered. So a list waits for it only for a process never seen before, once for all of them:
// - a positive answer is kept for 20 s, "no such process" for 5 s, in both cases only while signal 0 agrees (checked on every
//   use: a process that ended is dropped at once, and one that does not exist needs no `ps`);
// - after that the old answer stands while `ps` looks again in the background (one at a time, for all pids together);
// - what `ps` did not answer in time is "unknown" (null) and asked again in the background, never waited for a second time.
// Acting on an answer (typing into a terminal) never uses what was kept: processIdentity(pid, { fresh: true }) is the result of
// a lookup made right then and nothing else; when that lookup fails the answer is "unknown" (null) and the old entry is dropped.
const KEEP_MS = 20000;
const KEEP_MISSING_MS = 5000;
const KEEP_MAX = 1024;
const known = new Map(); // pid -> { at, info | null, failed: ps did not answer }
const PS_ARGS = (pids) => ['-p', pids.join(','), '-o', 'pid=,tty=,lstart=,comm='];
// replaceable by tests: how ps is run (waiting for it, and in the background) and whether a pid exists
export const probes = {
  run: (pids) =>
    execFileSync('ps', PS_ARGS(pids), {
      timeout: 1000,
      env: PS_ENV(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString(),
  later: (pids) =>
    new Promise((resolve, reject) => {
      const child = execFile('ps', PS_ARGS(pids), { timeout: 10_000, env: PS_ENV() }, (e, out) =>
        e ? reject(Object.assign(e, { status: e.code, stdout: out })) : resolve(out)
      );
      child.unref(); // a command that is done does not stay for it
      child.stdout?.unref?.();
      child.stderr?.unref?.();
    }),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  },
};
const current = (e) => !e.failed && Date.now() - e.at < (e.info ? KEEP_MS : KEEP_MISSING_MS);
// How a list gets its answer about a pid: 'known' (as remembered), 'none' (no such process), 'later' (as remembered, and ps
// looks again in the background) or 'ask' (ps has to be waited for)
const how = (pid) => {
  if (!probes.alive(pid)) {
    known.delete(pid); // the next process to get this pid is not taken for the one that ended
    return 'none';
  }
  const e = known.get(pid);
  if (!e) return 'ask';
  if (current(e)) return 'known';
  return e.info || e.failed ? 'later' : 'ask';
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
// ps exits 1 when some or all of the pids do not exist, and still prints the ones that do; anything else is no answer (null)
const rowsOf = (e) => (e?.status === 1 ? parsePs(e.stdout) : null);
// Asks ps about `pids` and waits. Returns Map pid -> info for those that exist, or null when ps itself failed (timeout, no ps):
// then nothing is known about any of them, and what was kept for them is dropped.
function lookup(pids, protect = new Set(pids)) {
  let rows;
  try {
    rows = parsePs(probes.run(pids));
  } catch (e) {
    rows = rowsOf(e);
  }
  const at = Date.now();
  // make room by dropping the oldest entries that the current scan does not use (hits included), not by forgetting everything
  for (const key of known.keys()) {
    if (known.size + pids.length <= KEEP_MAX) break;
    if (!protect.has(key)) known.delete(key);
  }
  for (const pid of pids) {
    known.delete(pid);
    known.set(pid, rows ? { at, info: rows.get(pid) || null } : { at, info: null, failed: true });
  }
  return rows;
}
let asking = false;
// Asks ps in the background. An answer counts only for a pid nothing newer was learned about meanwhile; without one, what was
// known stays and the next scan asks again.
async function lookLater(pids) {
  if (asking || !pids.length) return;
  asking = true;
  const at = Date.now(),
    before = new Map(pids.map((pid) => [pid, known.get(pid)]));
  try {
    const rows = await probes.later(pids).then(parsePs, rowsOf);
    if (rows) for (const [pid, e] of before) if (e && known.get(pid) === e) known.set(pid, { at, info: rows.get(pid) || null });
  } finally {
    asking = false;
  }
}
const valid = (pid) => Number.isInteger(Number(pid)) && Number(pid) >= 2 && process.platform !== 'win32';
// Looks up several processes with one `ps`; processIdentity(pid) then answers from what was learned.
export function prefetchProcesses(pids) {
  const scan = [...new Set(pids.map(Number))].filter(valid);
  const ask = [],
    later = [];
  for (const pid of scan) {
    const h = how(pid);
    if (h === 'ask') ask.push(pid);
    if (h === 'later') later.push(pid);
    if (h === 'known' || h === 'later') {
      const e = known.get(pid); // recently used: it is the last to go
      known.delete(pid);
      known.set(pid, e);
    }
  }
  if (ask.length && !lookup(ask, new Set(scan))) later.push(...ask); // no answer in time: all of them at once in the background
  lookLater(later);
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
  const h = how(pid);
  if (h === 'none') return null;
  if (h === 'ask') lookup([pid]);
  if (h === 'later') lookLater([pid]);
  const info = known.get(pid)?.info;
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
