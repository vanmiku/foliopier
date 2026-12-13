// Which folder is the "main" folder of a project: a linked Git worktree belongs to the folder of its main checkout.
// Git's worktree markers are tiny files (`.git` file -> `gitdir:` -> `commondir`), so they are read directly. Spawning Git
// for every identity check blocked the shared HTTP event loop (a document page asked for it once per session).
// Git itself is only the fallback for what the markers cannot answer (GIT_DIR / GIT_COMMON_DIR / GIT_WORK_TREE in the
// environment, malformed markers); a server asks for it with { blocking: false }, which never waits for a child process.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';

// The native Windows resolver unifies long paths and their 8.3 aliases.
export const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
const WORKTREES = `${path.sep}.claude${path.sep}worktrees${path.sep}`;
const MAX_MARKER = 65536;

// Claude Code keeps its own worktrees under <project>/.claude/worktrees/<name>: the project is the part before that
export const claudeWorktreeRoot = (dir) => {
  const i = dir.indexOf(WORKTREES);
  return i > 0 ? dir.slice(0, i) : null;
};
const gitEnvSet = () => Boolean(process.env.GIT_DIR || process.env.GIT_COMMON_DIR || process.env.GIT_WORK_TREE);

// Read the markers. Returns { real, main } (main: the main checkout's real path when `cwd` is inside a linked worktree,
// otherwise null), or { real, odd: true } when only Git can tell. Throws when the folder is missing or unreadable.
export function inspectFolder(cwd) {
  const real = realPath(cwd);
  for (let dir = real; ; dir = path.dirname(dir)) {
    const file = path.join(dir, '.git');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
    }
    if (stat) {
      let own;
      if (stat.isDirectory()) own = realPath(file);
      else if (stat.isFile() && stat.size < MAX_MARKER) {
        const match = /^gitdir:\s*([^\r\n]+)\s*$/i.exec(fs.readFileSync(file, 'utf8').trim());
        if (!match) return { real, odd: true };
        own = realPath(path.resolve(dir, match[1].trim()));
      } else return { real, odd: true };
      const commonFile = path.join(own, 'commondir');
      let common;
      try {
        if (fs.statSync(commonFile).size > MAX_MARKER) return { real, odd: true };
        common = realPath(path.resolve(own, fs.readFileSync(commonFile, 'utf8').trim()));
      } catch (e) {
        if (e.code === 'ENOENT') return { real, main: null };
        return { real, odd: true };
      }
      if (!fs.statSync(path.join(own, 'HEAD')).isFile() || !fs.statSync(path.join(common, 'objects')).isDirectory())
        return { real, odd: true };
      return { real, main: own !== common && path.basename(common) === '.git' ? realPath(path.dirname(common)) : null };
    }
    if (path.dirname(dir) === dir) return { real, main: null };
  }
}

// ---- Git as the fallback ----
const gitOut = (cwd, args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
// What `git` says the main folder of `dir` is (or `dir` itself). Blocks; for one-shot commands and the odd cases only.
export function gitMainFolderSync(dir) {
  try {
    const common = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const own = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-dir']);
    if (common !== own && path.basename(common) === '.git') return path.dirname(common);
  } catch {}
  return dir;
}
// An answer from Git is kept for a minute (the odd cases do not change under a running server) and at most this many
const GIT_TTL = 60_000;
const GIT_MAX = 256;
const gitAnswers = new Map(); // dir -> { value, at } | { pending: true }
function gitMainFolderCached(dir) {
  const hit = gitAnswers.get(dir);
  if (hit && (hit.pending || Date.now() - hit.at < GIT_TTL)) return hit.pending ? dir : hit.value;
  if (gitAnswers.size >= GIT_MAX) gitAnswers.delete(gitAnswers.keys().next().value);
  gitAnswers.set(dir, { pending: true });
  // Both questions in one child: `rev-parse` prints the two answers on two lines.
  execFile(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'],
    { cwd: dir, timeout: 3000, windowsHide: true },
    (err, out) => {
      let value = dir;
      if (!err) {
        const [common, own] = String(out).trim().split(/\r?\n/);
        if (common && own && common !== own && path.basename(common) === '.git') value = path.dirname(common);
      }
      gitAnswers.set(dir, { value, at: Date.now() });
    }
  );
  // until Git answers, the folder counts as its own project
  return dir;
}

// The main folder of `dir`: the folder it belongs to as a project. A missing folder is its own answer.
// blocking: false never waits for Git (use it on the HTTP request path).
export function mainFolder(dir, { blocking = true } = {}) {
  const claude = claudeWorktreeRoot(dir);
  if (claude) return claude;
  const git = (d) => (blocking ? gitMainFolderSync(d) : gitMainFolderCached(d));
  if (gitEnvSet()) return git(dir);
  try {
    const r = inspectFolder(dir);
    if (r.odd) return git(dir);
    return r.main || dir;
  } catch {
    return dir;
  }
}

// The same folder as a real path, or null when the folder cannot be resolved (relative, missing). Always non-blocking.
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
