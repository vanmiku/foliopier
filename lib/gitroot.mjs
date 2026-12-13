// Which folder is the "main" folder of a project: a linked Git worktree belongs to the folder of its main checkout.
// Git's worktree markers are tiny files (`.git` file -> `gitdir:` -> `commondir`), so they are read directly. Spawning Git
// for every identity check blocked the shared HTTP event loop (a document page asked for it once per session).
//
// Display and action read the folder the same way: Git's markers, as a Git run WITHOUT the server's own GIT_* variables would
// find them (those variables are about whatever the server was started in, never about the folder). So the two cannot disagree.
//   canonicalFolder(cwd) / mainFolder(dir, { blocking: false })   displays (the project a session is shown under): the markers
//        alone, never a child process and nothing remembered across requests (one request remembers each folder it asked about).
//        What the markers cannot decide with certainty (a malformed or missing target, a bare repository on the way up, a foreign
//        owner, a file system boundary) is shown as the folder itself.
//   confirmedFolder(cwd)   actions (typing into a terminal, answering a question): what the markers decide with certainty, or else
//        what a clean Git run made right now says (exit status 0 and a well-formed answer); null when that cannot be established.
//        The folder must exist.
//   mainFolder(dir) (blocking, the default)   command-line tools, which run in the agent's own environment: Git is asked, with that
//        environment, where the environment names a repository or the markers cannot decide.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { looked } from './request-scope.mjs';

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
// The main folder of `dir`: the folder it belongs to as a project. A missing folder is its own answer.
// blocking: false never waits for Git (use it on the HTTP request path).
export function mainFolder(dir, { blocking = true } = {}) {
  const claude = claudeWorktreeRoot(dir);
  if (claude) return claude;
  if (!blocking) {
    try {
      return shownFolder(dir).main || dir;
    } catch {
      return dir;
    }
  }
  const git = (d) => {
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
// What a display shows for a folder: the markers read as a clean Git would (the server's GIT_* variables play no part), and
// anything they cannot decide is the folder itself. Remembered for the rest of one HTTP request only (a request sees a few
// folders, a page asks about each many times); nothing outlives the request. Throws when the folder is missing.
function shownFolder(dir) {
  const memo = looked(),
    k = 'gitroot\0' + dir;
  if (memo?.has(k)) {
    const hit = memo.get(k);
    if (hit instanceof Error) throw hit;
    return hit;
  }
  let r;
  try {
    r = inspectFolder(dir, { ambient: false });
    r = r.odd ? { real: r.real, main: null } : r;
  } catch (e) {
    memo?.set(k, e);
    throw e;
  }
  memo?.set(k, r);
  return r;
}

// The same folder as a real path, or null when the folder cannot be resolved (relative, missing). For displays: never blocks,
// never runs Git; what the markers cannot decide is the folder itself.
export function canonicalFolder(cwd) {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const claude = claudeWorktreeRoot(cwd);
    if (claude) return realPath(claude);
    const r = shownFolder(cwd);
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
