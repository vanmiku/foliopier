// Which folder is the "main" folder of a project: a linked Git worktree belongs to the folder of its main checkout.
// Git's worktree markers are tiny files (`.git` file -> `gitdir:` -> `commondir`), so they are read directly. Spawning Git
// for every identity check blocked the shared HTTP event loop (a document page asked for it once per session).
//
// Three kinds of caller:
//   mainFolder(dir) / canonicalFolder(cwd)   names and lists (the project a session is shown under). Markers decide; where they
//        cannot decide with certainty (GIT_* in the environment, a malformed or foreign-owned repository, a bare repository
//        on the way up) Git is asked, ASYNCHRONOUSLY with { blocking: false } (answer: the folder itself until Git has answered),
//        so a display may be provisional for a moment but never waits for a child process.
//   confirmedFolder(cwd)                      actions (typing into a terminal, answering a question): only what the markers decide
//        with certainty, or what a Git run made right now says; null when that cannot be established. Never a cached or provisional answer.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';

// The native Windows resolver unifies long paths and their 8.3 aliases.
export const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
const MAX_MARKER = 65536;
const ENV_NAMES = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES'];
const ENV_SIGNATURE = [...ENV_NAMES, 'GIT_DISCOVERY_ACROSS_FILESYSTEM'];

// Claude Code keeps its own worktrees under <project>/.claude/worktrees/<name>: the project is the part before that
export const claudeWorktreeRoot = (dir, pathApi = path) => {
  const marker = `${pathApi.sep}.claude${pathApi.sep}worktrees${pathApi.sep}`,
    i = dir.indexOf(marker);
  return i > 0 ? dir.slice(0, i) : null;
};
// Git reads a `.git` file as: the exact text "gitdir: ", the path up to the end of the line, line breaks at the end dropped
export const parseGitFile = (text) => {
  if (typeof text !== 'string' || !text.startsWith('gitdir: ')) return null;
  const target = text.slice(8).replace(/[\r\n]+$/, '');
  return target && !/[\r\n\0]/.test(target) ? target : null;
};
const gitEnvSet = () => ENV_NAMES.some((k) => process.env[k]);
// Git only looks for a repository on the filesystem it started on unless this is set
const acrossFilesystems = () => Boolean(process.env.GIT_DISCOVERY_ACROSS_FILESYSTEM);
const isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
const isDir = (f) => {
  try {
    return fs.statSync(f).isDirectory();
  } catch {
    return false;
  }
};
const looksLikeGitDir = (d) => isFile(path.join(d, 'HEAD')) && isDir(path.join(d, 'objects')) && isDir(path.join(d, 'refs'));
// Git refuses a repository owned by somebody else (safe.directory): the markers cannot tell what Git would then do
const foreign = (stat) => typeof process.getuid === 'function' && stat.uid !== process.getuid();

// Read the markers. Returns { real, main } (main: the main checkout's real path when `cwd` is inside a linked worktree,
// otherwise null), or { real, odd: true } when only Git can tell. Throws when the folder is missing or unreadable.
export function inspectFolder(cwd) {
  const real = realPath(cwd);
  const startDev = fs.statSync(real).dev;
  for (let dir = real; ; dir = path.dirname(dir)) {
    if (dir !== real && !acrossFilesystems() && fs.statSync(dir).dev !== startDev) return { real, main: null };
    const file = path.join(dir, '.git');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
    }
    if (stat) {
      if (foreign(stat)) return { real, odd: true };
      let own;
      if (stat.isDirectory()) own = realPath(file);
      else if (stat.isFile() && stat.size < MAX_MARKER) {
        const target = parseGitFile(fs.readFileSync(file, 'utf8'));
        if (!target) return { real, odd: true };
        own = realPath(path.resolve(dir, target));
      } else return { real, odd: true };
      if (foreign(fs.statSync(own)) || !isFile(path.join(own, 'HEAD'))) return { real, odd: true };
      const commonFile = path.join(own, 'commondir');
      let common;
      try {
        if (fs.statSync(commonFile).size > MAX_MARKER) return { real, odd: true };
        common = realPath(path.resolve(own, fs.readFileSync(commonFile, 'utf8').replace(/[\r\n]+$/, '')));
      } catch (e) {
        if (e.code === 'ENOENT') return looksLikeGitDir(own) ? { real, main: null } : { real, odd: true };
        return { real, odd: true };
      }
      if (!isDir(path.join(common, 'objects'))) return { real, odd: true };
      return { real, main: own !== common && path.basename(common) === '.git' ? realPath(path.dirname(common)) : null };
    }
    // a bare repository (or a Git directory itself) on the way up: Git takes it as the repository; leave that to Git
    if (isFile(path.join(dir, 'HEAD')) && looksLikeGitDir(dir)) return { real, odd: true };
    if (path.dirname(dir) === dir) return { real, main: null };
  }
}

// ---- Git, for what the markers cannot decide ----
// { ok, value }: value = the main folder (or `dir` itself); ok false when Git could not give an answer at all
function parseRevParse(out, dir) {
  const [common, own] = String(out).trim().split(/\r?\n/);
  return common && own && common !== own && path.basename(common) === '.git' ? path.dirname(common) : dir;
}
const REV_PARSE = ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'];
export function gitMainFolderSync(dir) {
  try {
    return { ok: true, value: parseRevParse(execFileSync('git', REV_PARSE, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }), dir) };
  } catch (e) {
    // git said "not a repository" (128): the folder is its own project; no git, a timeout, a signal: no answer
    return typeof e.status === 'number' && e.status > 0 ? { ok: true, value: dir } : { ok: false };
  }
}
// Answers from Git are kept for a minute, keyed by what changes them: the folder, the Git environment variables and the
// modification times of every `.git` on the way up. At most MAX answers; at most CHILDREN git processes at once, the rest wait.
const GIT_TTL = 60_000;
const GIT_MAX = 256;
const GIT_CHILDREN = 4;
const answers = new Map(); // key -> { value, at } | { pending: true, dir }
const waiting = []; // keys whose git has not started
let running = 0;
function signature(dir) {
  const marks = [];
  try {
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      try {
        marks.push(fs.statSync(path.join(d, '.git')).mtimeMs);
      } catch {
        marks.push('-');
      }
      if (path.dirname(d) === d) break;
    }
  } catch {}
  return [dir, ...ENV_SIGNATURE.map((k) => process.env[k] || ''), marks.join('|')].join('\0');
}
function pump() {
  while (running < GIT_CHILDREN && waiting.length) {
    const key = waiting.shift(),
      entry = answers.get(key);
    if (!entry?.pending || entry.started) continue; // evicted or answered meanwhile
    entry.started = true;
    running++;
    execFile('git', REV_PARSE, { cwd: entry.dir, timeout: 3000, windowsHide: true }, (err, out) => {
      running--;
      // a result for an entry that has been evicted (or replaced) since is dropped: the bound holds
      if (answers.get(key) === entry) answers.set(key, { value: err ? entry.dir : parseRevParse(out, entry.dir), at: Date.now() });
      pump();
    });
  }
}
// What a display may use: Git's answer if it is known, else `dir` itself while Git is asked in the background
function gitMainFolderCached(dir) {
  const key = signature(dir),
    hit = answers.get(key);
  if (hit && (hit.pending || Date.now() - hit.at < GIT_TTL)) return hit.pending ? dir : hit.value;
  answers.delete(key);
  while (answers.size >= GIT_MAX) answers.delete(answers.keys().next().value);
  answers.set(key, { pending: true, dir });
  waiting.push(key);
  if (waiting.length > GIT_MAX) waiting.splice(0, waiting.length - GIT_MAX);
  pump();
  return dir;
}
// test hook: how many git processes are running / queued / remembered
export const _gitState = () => ({ running, waiting: waiting.length, answers: answers.size });

// The main folder of `dir`: the folder it belongs to as a project. A missing folder is its own answer.
// blocking: false never waits for Git (use it on the HTTP request path).
export function mainFolder(dir, { blocking = true } = {}) {
  const claude = claudeWorktreeRoot(dir);
  if (claude) return claude;
  const git = (d) => (blocking ? gitMainFolderSync(d).value ?? d : gitMainFolderCached(d));
  if (gitEnvSet()) return git(dir);
  try {
    const r = inspectFolder(dir);
    if (r.odd) return git(dir);
    return r.main || dir;
  } catch {
    return dir;
  }
}

// The same folder as a real path, or null when the folder cannot be resolved (relative, missing). For displays: never blocks,
// and where Git has to be asked it may be provisional (the folder itself) until the answer is in.
export function canonicalFolder(cwd) {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const claude = claudeWorktreeRoot(cwd);
    if (claude) return realPath(claude);
    if (gitEnvSet()) return realPath(mainFolder(cwd, { blocking: false }));
    const r = inspectFolder(cwd);
    if (r.odd) return realPath(mainFolder(cwd, { blocking: false }));
    return r.main || r.real;
  } catch {
    return null;
  }
}

// For actions: the real path of the main folder only when it is certain, else null ("cannot confirm the folder").
// Where the markers cannot decide, Git is run right now (blocking, not remembered); a failed or timed-out run is null.
export function confirmedFolder(cwd) {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const claude = claudeWorktreeRoot(cwd);
    if (claude) return realPath(claude);
    let r = gitEnvSet() ? { odd: true, real: realPath(cwd) } : inspectFolder(cwd);
    if (r.odd) {
      const g = gitMainFolderSync(r.real);
      return g.ok ? realPath(g.value) : null;
    }
    return r.main || r.real;
  } catch {
    return null;
  }
}
