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
//        with certainty, or what a Git run made right now says (exit status 0 and a well-formed answer, in an environment without
//        the server's own GIT_* variables, so that the answer is about THIS folder); null when that cannot be established.
//        Never a cached or provisional answer. The folder must exist.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { once } from './request-scope.mjs';

// The native Windows resolver unifies long paths and their 8.3 aliases.
export const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
const MAX_MARKER = 65536;
// Variables of the server's own environment that change what Git finds (or whether it accepts it). If any is PRESENT, even empty,
// the markers are not authoritative for a display: only Git's answer, asked in the background, counts. For an action they are
// removed, so that Git's answer is about the folder and not about whatever the server was started with.
const DISCOVERY_ENV = /^GIT_(?:DIR|COMMON_DIR|WORK_TREE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|INDEX_FILE|NAMESPACE|CONFIG\w*)$/;
const discoveryEnvNames = () => Object.keys(process.env).filter((k) => DISCOVERY_ENV.test(k)).sort();
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !DISCOVERY_ENV.test(k)));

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
const gitEnvSet = () => discoveryEnvNames().length > 0;
// Git only looks for a repository on the filesystem it started on unless this is set
const acrossFilesystems = (ambient) => ambient && Boolean(process.env.GIT_DISCOVERY_ACROSS_FILESYSTEM);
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
// The text of a marker file, or null when it is not a regular file below MAX_MARKER: then it is not authoritative and is never
// opened (a FIFO would block the server on read). The type and size are checked again on the descriptor, which is opened
// non-blocking, so a file swapped for something else between the two looks is not read either. Throws when it is missing.
const O_NONBLOCK = fs.constants.O_NONBLOCK || 0;
function readMarker(file) {
  const st = fs.statSync(file);
  if (!st.isFile() || st.size >= MAX_MARKER) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | O_NONBLOCK);
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.size >= MAX_MARKER) return null;
    const buf = Buffer.alloc(now.size + 1);
    let n = 0,
      got;
    while (n < buf.length && (got = fs.readSync(fd, buf, n, buf.length - n, null)) > 0) n += got;
    return n > now.size ? null : buf.toString('utf8', 0, n); // it grew while being read: not a settled marker
  } finally {
    fs.closeSync(fd);
  }
}
const looksLikeGitDir = (d) => isFile(path.join(d, 'HEAD')) && isDir(path.join(d, 'objects')) && isDir(path.join(d, 'refs'));
// Git refuses a repository owned by somebody else (safe.directory): the markers cannot tell what Git would then do
const foreign = (stat) => typeof process.getuid === 'function' && stat.uid !== process.getuid();

// Read the markers. Returns { real, main } (main: the main checkout's real path when `cwd` is inside a linked worktree,
// otherwise null), or { real, odd: true } when only Git can tell. Throws when the folder is missing or unreadable.
export function inspectFolder(cwd, { ambient = true } = {}) {
  const real = realPath(cwd);
  const startDev = fs.statSync(real).dev;
  for (let dir = real; ; dir = path.dirname(dir)) {
    if (dir !== real && !acrossFilesystems(ambient) && fs.statSync(dir).dev !== startDev) return { real, main: null };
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
        const text = readMarker(file),
          target = text === null ? null : parseGitFile(text);
        if (!target) return { real, odd: true };
        own = realPath(path.resolve(dir, target));
      } else return { real, odd: true };
      if (foreign(fs.statSync(own)) || !isFile(path.join(own, 'HEAD'))) return { real, odd: true };
      const commonFile = path.join(own, 'commondir');
      let common;
      try {
        // only a regular file below the bound is read; anything else (a FIFO, a device, a directory) is left to Git
        const text = readMarker(commonFile);
        if (text === null) return { real, odd: true };
        common = realPath(path.resolve(own, text.replace(/[\r\n]+$/, '')));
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
// { ok, value }: ok only when git exited 0 with a well-formed answer (two absolute paths); anything else (a failure, "not a
// repository", a timeout, nonsense) is not an answer. value = the main folder, or `dir` itself.
const REV_PARSE = ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'];
function parseRevParse(out, dir) {
  const lines = String(out).trim().split(/\r?\n/);
  if (lines.length !== 2 || !lines.every((l) => path.isAbsolute(l))) return null;
  const [common, own] = lines;
  return common !== own && path.basename(common) === '.git' ? path.dirname(common) : dir;
}
// ambient: true asks with the server's own environment (what a display or a command-line tool honours); false without its GIT_* variables
export function gitMainFolderSync(dir, { ambient = true } = {}) {
  try {
    const out = execFileSync('git', REV_PARSE, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, env: ambient ? process.env : cleanEnv() });
    const value = parseRevParse(out, dir);
    return value === null ? { ok: false } : { ok: true, value };
  } catch {
    return { ok: false };
  }
}
// Answers from Git are kept as long as what decides them is unchanged (no time limit), so the key is exactly that: the folder, the
// GIT_* variables, and on the way up each `.git`: a file's bytes (a regular file below MAX_MARKER, else a fixed word), the
// `gitdir:` target it resolves to and that target's `commondir` bytes; a directory's identity (device, inode). The same for a git
// directory named by GIT_DIR / GIT_COMMON_DIR. These are a few tiny reads per display lookup.
// A lookup runs with the environment it was asked in, and its answer is kept only if the folder's key is still the one it was
// asked under when it finishes (otherwise it is dropped and the next read asks again). A lookup that gets no answer (an error, a
// timeout, nonsense) is not kept either; a later read asks again, at most once per key in one HTTP request.
// While a lookup is pending, a display shows the folder's most recent answer from Git (`latest`), never the folder itself, so it
// does not flip. At most MAX answers (least recently used out first); at most CHILDREN git processes at once, the rest wait.
const GIT_MAX = 256;
const GIT_CHILDREN = 4;
const answers = new Map(); // key -> { value } | { pending: true, dir, env }
const latest = new Map(); // dir -> the answer most recently given or used for it
const waiting = []; // keys whose git has not started
let running = 0;
const remember = (map, k, v) => {
  map.delete(k);
  while (map.size >= GIT_MAX) map.delete(map.keys().next().value);
  map.set(k, v);
};
const discoveryEnv = (env) => Object.keys(env).filter((k) => DISCOVERY_ENV.test(k)).sort().map((k) => [k, env[k]]);
// what a marker file holds, as key material: its bytes, or a fixed word when it is missing or not a readable regular file
const markerText = (file) => {
  try {
    const text = readMarker(file);
    return text === null ? '<odd>' : text;
  } catch (e) {
    return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? '<none>' : '<unreadable>';
  }
};
// a git directory: its identity and what its commondir says
function gitDirMark(gitdir) {
  let id = '<none>';
  try {
    const st = fs.statSync(gitdir);
    id = st.isDirectory() ? st.dev + ':' + st.ino : '<not-a-directory>';
  } catch {}
  return [gitdir, id, markerText(path.join(gitdir, 'commondir'))];
}
function signature(dir, env = process.env) {
  const marks = [];
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const file = path.join(d, '.git');
    let st = null;
    try {
      st = fs.statSync(file);
    } catch {}
    if (!st) marks.push('-');
    else if (st.isDirectory()) marks.push(['dir', st.dev + ':' + st.ino]);
    else if (st.isFile()) {
      const text = markerText(file),
        target = text.startsWith('<') ? null : parseGitFile(text);
      marks.push(['file', text, ...(target ? gitDirMark(path.resolve(d, target)) : [])]);
    } else marks.push('odd');
    if (path.dirname(d) === d) break;
  }
  const vars = discoveryEnv(env);
  // a git directory named by the environment counts the same way
  for (const k of ['GIT_DIR', 'GIT_COMMON_DIR']) if (env[k]) marks.push([k, ...gitDirMark(path.resolve(dir, env[k]))]);
  return JSON.stringify([dir, vars, marks]);
}
function pump() {
  while (running < GIT_CHILDREN && waiting.length) {
    const key = waiting.shift(),
      entry = answers.get(key);
    if (!entry?.pending || entry.started) continue; // evicted or answered meanwhile
    entry.started = true;
    running++;
    execFile('git', REV_PARSE, { cwd: entry.dir, env: entry.env, timeout: 3000, windowsHide: true }, (err, out) => {
      running--;
      // a result for an entry that has been evicted (or replaced) since is dropped: the bound holds. No answer: nothing is kept.
      // An answer is kept only while the folder's key is still the one it was asked under.
      const value = err ? null : parseRevParse(out, entry.dir);
      if (answers.get(key) === entry) {
        if (value === null || signature(entry.dir) !== key) answers.delete(key);
        else {
          answers.set(key, { value });
          remember(latest, entry.dir, value);
        }
      }
      pump();
    });
  }
}
// What a display may use: Git's answer for this key if it is known; while a lookup for it is pending, the folder's most recent
// answer (or `dir` when there has never been one); `dir` when the key has no answer and was already asked in this request
function gitMainFolderCached(dir) {
  const env = { ...process.env },
    key = signature(dir, env),
    hit = answers.get(key);
  if (hit && !hit.pending) {
    remember(answers, key, hit);
    remember(latest, dir, hit.value);
    return hit.value;
  }
  const pending = () => (latest.has(dir) ? latest.get(dir) : dir);
  if (hit) return pending();
  const asked = once(),
    mark = 'gitroot\0' + key;
  if (asked?.has(mark)) return dir; // asked during this request already, and it got no answer
  asked?.add(mark);
  remember(answers, key, { pending: true, dir, env });
  waiting.push(key);
  if (waiting.length > GIT_MAX) waiting.splice(0, waiting.length - GIT_MAX);
  pump();
  return pending();
}
// test hook: how many git processes are running / queued / remembered
export const _gitState = () => ({ running, waiting: waiting.length, answers: answers.size });

// The main folder of `dir`: the folder it belongs to as a project. A missing folder is its own answer.
// blocking: false never waits for Git (use it on the HTTP request path).
export function mainFolder(dir, { blocking = true } = {}) {
  const claude = claudeWorktreeRoot(dir);
  if (claude) return claude;
  const git = (d) => {
    if (!blocking) return gitMainFolderCached(d);
    const g = gitMainFolderSync(d);
    return g.ok ? g.value : d;
  };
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
// The folder must exist (a .claude/worktrees path that is not there does not stand for its parent). Markers decide where they can
// without the server's GIT_* variables; where they cannot, Git is run right now (blocking, not remembered, exit 0 and a
// well-formed answer or nothing).
export function confirmedFolder(cwd) {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const real = realPath(cwd);
    const claude = claudeWorktreeRoot(cwd);
    if (claude) return realPath(claude);
    const r = inspectFolder(real, { ambient: false });
    if (!r.odd) return r.main || r.real;
    const g = gitMainFolderSync(r.real, { ambient: false });
    return g.ok ? realPath(g.value) : null;
  } catch {
    return null;
  }
}
