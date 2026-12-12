// Read launch metadata, not conversation bodies, to find sessions created before
// the mydash hooks were installed. Project identity is always a canonical folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mainFolder, agentIds } from './agents.mjs';
import { discoverersFor } from './agent-adapters/sessions.mjs';
import { processIdentity } from './session-process.mjs';
const modified = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return -1;
  }
};
// The native Windows resolver unifies long paths and their 8.3 aliases.
const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
export const canonicalProject = (cwd) => {
  try {
    if (!path.isAbsolute(cwd)) return null;
    const marker = `${path.sep}.claude${path.sep}worktrees${path.sep}`,
      cut = cwd.indexOf(marker);
    if (cut > 0) return realPath(cwd.slice(0, cut));
    if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR || process.env.GIT_WORK_TREE)
      return realPath(mainFolder(cwd));
    const real = realPath(cwd);
    // Read Git's small worktree markers directly. Spawning two synchronous Git
    // processes for every identity check blocked the shared HTTP event loop.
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
        else if (stat.isFile() && stat.size < 65536) {
          const match = /^gitdir:\s*([^\r\n]+)\s*$/i.exec(fs.readFileSync(file, 'utf8').trim());
          if (!match) return realPath(mainFolder(cwd));
          own = realPath(path.resolve(dir, match[1].trim()));
        } else return realPath(mainFolder(cwd));
        const commonFile = path.join(own, 'commondir');
        let common;
        try {
          if (fs.statSync(commonFile).size > 65536) return realPath(mainFolder(cwd));
          common = realPath(path.resolve(own, fs.readFileSync(commonFile, 'utf8').trim()));
        } catch (e) {
          if (e.code === 'ENOENT') return real;
          return realPath(mainFolder(cwd));
        }
        if (
          !fs.statSync(path.join(own, 'HEAD')).isFile() ||
          !fs.statSync(path.join(common, 'objects')).isDirectory()
        )
          return realPath(mainFolder(cwd));
        return own !== common && path.basename(common) === '.git' ? realPath(path.dirname(common)) : real;
      }
      if (path.dirname(dir) === dir) return real;
    }
  } catch {
    return null;
  }
};
export class SessionDiscovery {
  constructor({
    codexHome,
    claudeHome,
    claudeProjects,
    desktopRoot,
    processInfo = processIdentity,
    scanBudget = 1000,
  } = {}) {
    this.codexHome =
      codexHome ||
      process.env.MYDASH_CODEX_HOME ||
      process.env.CODEX_HOME ||
      path.join(os.homedir(), '.codex');
    this.claudeHome =
      claudeHome ||
      process.env.MYDASH_CLAUDE_HOME ||
      (process.env.MYDASH_CLAUDE_PROJECTS
        ? path.dirname(process.env.MYDASH_CLAUDE_PROJECTS)
        : path.join(os.homedir(), '.claude'));
    this.claudeProjects =
      claudeProjects || process.env.MYDASH_CLAUDE_PROJECTS || path.join(this.claudeHome, 'projects');
    this.desktopRoot =
      desktopRoot ||
      (process.env.MYDASH_CLAUDE_HOME || process.env.MYDASH_CLAUDE_PROJECTS
        ? path.join(this.claudeHome, 'desktop-sessions')
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library/Application Support/Claude/claude-code-sessions')
          : path.join(
              process.env.APPDATA || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
              'Claude/claude-code-sessions'
            ));
    this.processInfo = processInfo;
    // One discoverer per registered agent (lib/<agent>-discovery.mjs); each knows where its sessions live and how to read them
    this.discoverers = discoverersFor(agentIds());
    this.sources = this.discoverers.flatMap((x) => x.sources);
    this.rows = new Map();
    this.hidden = new Set(); // agent + id pairs a discoverer knows must not be shown (Antigravity: killed conversations); no state file may bring them back
    this.caches = new Map(this.sources.map((x) => [x.kind, new Map()]));
    this.directoryCache = new Map();
    this.scanBudget = Math.max(1, scanBudget);
    this.paths = Object.fromEntries(this.sources.map((x) => [x.kind, []]));
    this.direct = new Set();
    this.state = {}; // scratch space for the discoverers (Codex keeps its thread-name index here)
    this.pendingIndexing = false;
    this.next = 0;
  }
  // Hide / test one session of one agent: another agent's session with the same id is never affected
  hide(agent, id) {
    this.hidden.add(agent + '\0' + String(id).toLowerCase());
  }
  isHidden(agent, id) {
    return this.hidden.has(agent + '\0' + String(id).toLowerCase());
  }
  invalidate() {
    this.next = 0;
  }
  refresh() {
    let liveMtime = 0;
    try {
      liveMtime = fs.statSync(path.join(this.claudeHome, 'sessions')).mtimeMs;
    } catch {}
    if (Date.now() < this.next && this.liveMtime === liveMtime) return;
    this.liveMtime = liveMtime;
    this.next = Date.now() + 5000;
    for (const x of this.discoverers) x.prepare?.(this);
    this.pendingIndexing = false;
    const rows = new Map();
    this.hidden = new Set();
    this.direct.clear();
    for (const x of this.discoverers) {
      for (const row of x.live?.(this) || []) rows.set(row.id, row);
      for (const source of x.sources)
        for (const meta of this.scan(source)) source.merge(rows, meta, this, modified);
    }
    this.rows = rows;
  }
  files(root, source, depth = 0) {
    let entries;
    try {
      const stat = fs.statSync(root),
        cached = this.directoryCache.get(root);
      if (cached?.mtime === stat.mtimeMs && Date.now() - cached.at < 30000) entries = cached.entries;
      else {
        entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name));
        this.directoryCache.set(root, { mtime: stat.mtimeMs, entries, at: Date.now() });
      }
    } catch {
      this.directoryCache.delete(root);
      return [];
    }
    return entries.flatMap((f) => {
      const file = path.join(root, f.name);
      if (f.isDirectory() && depth < source.depth && source.dir(f.name))
        return this.files(file, source, depth + 1);
      return f.isFile() && source.file(f.name) ? [file] : [];
    });
  }
  scan(source) {
    const files = this.files(source.root(this), source),
      cache = this.caches.get(source.kind),
      seen = new Set(files),
      rows = [];
    source.rank?.(files, this);
    this.paths[source.kind] = files;
    let budget = this.scanBudget;
    for (const file of files)
      try {
        let saved = cache.get(file);
        if (source.frozen && saved?.meta) {
          rows.push(saved.meta);
          continue;
        }
        const st = fs.statSync(file),
          key = st.mtimeMs + '|' + st.size;
        if (!saved || saved.key !== key) {
          if (budget-- <= 0) {
            this.pendingIndexing = true;
            continue;
          }
          let meta = null;
          try {
            meta = source.parse(file);
          } catch {}
          saved = { key, meta };
          cache.set(file, saved);
        }
        if (saved.meta) rows.push(saved.meta);
      } catch {}
    for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
    return rows;
  }
  all() {
    this.refresh();
    return [...this.rows.values()];
  }
  forProject(cwd) {
    const root = canonicalProject(cwd);
    if (!root) return [];
    const folders = new Map();
    return this.all().filter((r) => {
      if (!folders.has(r.cwd)) folders.set(r.cwd, canonicalProject(r.cwd));
      return folders.get(r.cwd) === root;
    });
  }
  get(id) {
    this.refresh();
    // A continuation can leave an older copy alongside the active rollout.
    // Resolve a known ID once per scan, including beyond the listing budget.
    if (!this.direct.has(id)) {
      this.direct.add(id);
      for (const source of this.sources.filter((x) => x.frozen)) {
        const files = this.paths[source.kind]
          .filter((file) => source.matches(file, id))
          .map((file) => ({ file, at: modified(file) }))
          .sort((a, b) => b.at - a.at);
        for (const { file } of files) {
          try {
            const meta = source.parse(file);
            if (meta?.id !== id) continue;
            this.rows.set(id, { ...meta, ...source.decorate?.(id, this) });
            this.caches.get(source.kind).set(file, { meta });
            break;
          } catch {}
        }
      }
    }
    if (this.rows.has(id)) return this.rows.get(id);
    // A known thread can be opened immediately, beyond the incremental listing budget.
    for (const source of this.sources) {
      const file = this.paths[source.kind].find((f) => source.matches(f, id));
      if (!file) continue;
      try {
        const meta = source.parse(file);
        if (meta?.id === id) {
          this.rows.set(id, { ...meta, ...source.decorate?.(id, this) });
          if (source.frozen) this.caches.get(source.kind).set(file, { meta });
          return this.rows.get(id);
        }
      } catch {}
    }
    return null;
  }
}
