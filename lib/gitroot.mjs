// Which folder is the "main" folder of a project: a linked Git worktree belongs to the folder of its main checkout.
//
// Two different questions, answered differently on purpose:
//   ACTIONS (confirmedFolder: delivering a message, matching a session for a delivery, authorising an answer to a Codex question,
//        anything that authorises) never read Git's markers. Each asks a fresh, synchronous Git run, made right then, in an
//        environment with every GIT_* variable removed (any case: Windows variables are case-insensitive), so the answer is about
//        THIS folder and not about whatever the server was started with. Exit status 0 with a well-formed answer is the answer;
//        exit 128 with exactly "not a git repository (or any of the parent directories)" (messages in C locale) means an existing
//        directory in no repository: the folder itself. Anything else (another failure such as "not a git repository: <path>",
//        a malformed answer, a timeout, a missing folder or one git cannot enter) is no confirmation at all: fail closed.
//   DISPLAYS (canonicalFolder, mainFolder(dir, { blocking: false }): the project a session is listed under) read the markers
//        (`.git` directory or `gitdir:` file, then `commondir`), best effort, never a child process, never used to authorise
//        anything. What they cannot decide is shown as the folder itself: a path with `.` or `..` segments or a missing component,
//        a malformed or missing `gitdir:` target, a bare repository on the way up, a foreign owner, a file system boundary.
//        Accepted limitation: HEAD and refs are only checked for presence, not for validity, so a broken repository can still be
//        shown under its main checkout. A request remembers each folder it asked about for the rest of that request, nothing longer.
//   mainFolder(dir) (blocking, the default) is for command-line tools, which run in the agent's own environment: Git is asked, with
//        that environment, where the environment names a repository or the markers cannot decide.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { looked } from './request-scope.mjs';

// The native Windows resolver unifies long paths and their 8.3 aliases.
export const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
// The operating system's own resolver: a missing component followed by `..` is an error here (as for git), where the JS resolver
// would first collapse the path and find the folder after it
const physicalPath = fs.realpathSync.native;
// a raw `a/b/..` or `a/./b`: git resolves such a path step by step on the disk; a display does not guess and shows the folder itself
const dotted = (p) => p.split(/[\\/]+/).some((x) => x === '.' || x === '..');
const MAX_MARKER = 65536;
// Variables of the server's own environment that change what Git finds (or whether it accepts it). If any is PRESENT, even empty,
// the markers are not authoritative for a display: only Git's answer, asked in the background, counts. For an action they are
// removed, so that Git's answer is about the folder and not about whatever the server was started with.
const DISCOVERY_ENV = /^GIT_(?:DIR|COMMON_DIR|WORK_TREE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|INDEX_FILE|NAMESPACE|CONFIG\w*)$/;
const discoveryEnvNames = () => Object.keys(process.env).filter((k) => DISCOVERY_ENV.test(k)).sort();
// For an action's git run: every GIT_* variable removed, in any case (GIT_TEST_*, GIT_CONFIG_*, Git_Dir on Windows...), and messages
// in English so "not a git repository" can be recognised
const cleanEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^git_/i.test(k) && !/^(LC_ALL|LANG|LANGUAGE)$/i.test(k))), LC_ALL: 'C', LANG: 'C' });

// Claude Code keeps its own worktrees under <project>/.claude/worktrees/<name>: the project is the part before that
export const claudeWorktreeRoot = (dir, pathApi = path) => {
  const marker = `${pathApi.sep}.claude${pathApi.sep}worktrees${pathApi.sep}`,
    i = dir.indexOf(marker);
  if (i <= 0) return null;
  const root = dir.slice(0, i),
    drive = pathApi.parse(dir).root; // `C:\` for `C:\.claude\worktrees\x`: the drive's root, not the drive-relative `C:`
  return root + pathApi.sep === drive ? drive : root;
};
// The worktree folder itself (`<project>/.claude/worktrees/<name>`) for a path at or under one, else null
const claudeWorktreeDir = (dir, pathApi = path) => {
  const marker = `${pathApi.sep}.claude${pathApi.sep}worktrees${pathApi.sep}`,
    i = dir.indexOf(marker);
  if (i <= 0) return null;
  const rest = dir.slice(i + marker.length),
    name = rest.split(pathApi.sep)[0];
  return name ? dir.slice(0, i + marker.length) + name : null;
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
        // resolved on the disk, component by component, as git does: a missing target (or a missing component before `..`) is odd
        try {
          own = physicalPath(path.isAbsolute(target) ? target : dir + path.sep + target);
        } catch {
          return { real, odd: true };
        }
      } else return { real, odd: true };
      if (foreign(fs.statSync(own)) || !isFile(path.join(own, 'HEAD'))) return { real, odd: true };
      const commonFile = path.join(own, 'commondir');
      let common;
      try {
        // only a regular file below the bound is read; anything else (a FIFO, a device, a directory) is left to Git
        const text = readMarker(commonFile);
        if (text === null) return { real, odd: true };
        const rel = text.replace(/[\r\n]+$/, '');
        common = physicalPath(path.isAbsolute(rel) ? rel : own + path.sep + rel);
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
  // exactly two non-empty absolute lines and one final line ending at most: anything else (a NUL, a blank line, more lines) is nonsense
  const text = String(out);
  if (text.includes('\0')) return null;
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length !== 2 || !lines.every((l) => l && l === l.trim() && path.isAbsolute(l))) return null;
  const [common, own] = lines;
  return common !== own && path.basename(common) === '.git' ? path.dirname(common) : dir;
}
// ambient: true asks with the server's own environment (what a display or a command-line tool honours); false without its GIT_* variables
// notRepo: git ran in the folder and said it is in no repository at all (exit 128, "not a git repository (or any parent ...)")
export function gitMainFolderSync(dir, { ambient = true } = {}) {
  try {
    const out = execFileSync('git', REV_PARSE, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 3000, windowsHide: true, env: ambient ? process.env : cleanEnv() });
    const value = parseRevParse(out, dir);
    return value === null ? { ok: false } : { ok: true, value };
  } catch (e) {
    const said = String(e?.stderr || '');
    // only git's exact "no repository here or above" form (messages are not localised: LC_ALL=C, LANGUAGE removed). The other form,
    // "not a git repository: <path>", is a marker pointing at something broken, and confirms nothing.
    // The WHOLE message, one line, nothing before or after it but a final line ending.
    return { ok: false, notRepo: e?.status === 128 && /^fatal: not a git repository \(or any of the parent directories\): \.git\r?\n?$/.test(said) };
  }
}
// The main folder of `dir`: the folder it belongs to as a project. A missing folder is its own answer.
// blocking: false never waits for Git (use it on the HTTP request path).
export function mainFolder(dir, { blocking = true } = {}) {
  if (!blocking) {
    try {
      const r = shownFolder(dir);
      return r.claude || r.main || dir;
    } catch {
      return claudeWorktreeRoot(dir) || dir;
    }
  }
  const claude = claudeWorktreeRoot(dir);
  if (claude) return claude;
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
// { real, main } as inspectFolder, or { real, claude } for a Claude Code worktree folder without markers of its own (the path rule).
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
    r = readShown(dir);
  } catch (e) {
    memo?.set(k, e);
    throw e;
  }
  memo?.set(k, r);
  return r;
}
function readShown(dir) {
  if (dotted(dir)) return { real: dir, main: null }; // not normalised, not guessed: the folder itself
  // a folder under .claude/worktrees/<name> reads its own markers (the worktree's `.git`) first; without any, the path rule
  const wt = claudeWorktreeDir(dir);
  if (wt) {
    let own = false;
    for (let d = dir; ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, '.git'))) {
        own = true;
        break;
      }
      if (d === wt || path.dirname(d) === d) break;
    }
    if (!own) {
      let real = null;
      try {
        real = realPath(dir);
      } catch {}
      return { real, claude: claudeWorktreeRoot(dir), main: null };
    }
  }
  const r = inspectFolder(dir, { ambient: false });
  return r.odd ? { real: r.real, main: null } : r;
}

// The same folder as a real path, or null when the folder cannot be resolved (relative, missing). For displays: never blocks,
// never runs Git; what the markers cannot decide is the folder itself.
export function canonicalFolder(cwd) {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const r = shownFolder(cwd);
    if (r.claude) return realPath(r.claude);
    return r.main || r.real;
  } catch {
    return null;
  }
}

// For actions: the real path of the main folder from a fresh, clean git run made right now, else null ("cannot confirm the folder").
// Never the markers, never anything remembered. The folder is given to git as it is (not normalised): git (and the operating system)
// resolve it on the disk, so a missing component before `..` is no folder at all.
export function confirmedFolder(cwd) {
  try {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
    // the folder as given must exist and be a directory (a symbolic link only if it leads to one)
    const st = fs.lstatSync(cwd);
    if (!st.isDirectory() && !(st.isSymbolicLink() && fs.statSync(cwd).isDirectory())) return null;
    const g = gitMainFolderSync(cwd, { ambient: false });
    // the directory git actually entered, resolved by the operating system (`/tmp/..` is `/private` on macOS, not `/`), or the main
    // checkout git named; never a lexical normalisation of the path as given
    if (g.ok) return physicalPath(g.value);
    return g.notRepo ? physicalPath(cwd) : null; // git entered it and found no repository: the folder itself
  } catch {
    return null;
  }
}
