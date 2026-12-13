// Read launch metadata, not conversation bodies, to find sessions created before
// the mydash hooks were installed. Project identity is always a canonical folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentIds } from './agents.mjs';
import { canonicalFolder, confirmedFolder } from './gitroot.mjs';
import { discoverersFor } from './agent-adapters/sessions.mjs';
import { processIdentity, prefetchProcesses } from './session-process.mjs';
const modified = (file) => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return -1;
  }
};
// A project's identity is its canonical folder: worktrees fold into their main checkout (lib/gitroot.mjs reads Git's
// markers directly; nothing here spawns Git).
export const canonicalProject = canonicalFolder;
// For actions (sending, answering): certain, or null; never a provisional answer
export const confirmedProject = confirmedFolder;
// Are two folders one project? A display asks the first (never waits for Git, may be provisional); an action the second.
export const sameProjectShown = (a, b) => {
  const root = canonicalProject(a);
  return Boolean(root) && root === canonicalProject(b);
};
export const sameProjectConfirmed = (a, b) => {
  const root = confirmedProject(a);
  return Boolean(root) && root === confirmedProject(b);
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
    // one `ps` for every pid a scan is about to ask about (only for the real lookup; a test's own function is called as it is)
    this.prefetchProcesses = processInfo === processIdentity ? prefetchProcesses : () => {};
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
    this.hidden.add(agent + '\0' + String(id));
  }
  isHidden(agent, id) {
    return this.hidden.has(agent + '\0' + String(id));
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
  // A fresh, direct look for ONE id, for a caller that is about to say "this session is gone". Everything else here lives
  // on the last scan (up to 5 s old), so a session that appeared since is unknown until the next one; absence has to be
  // confirmed against the disk. Cheap and bounded: only this id's file names are matched while walking each source's folders
  // (nothing is read from other sessions, no Git, nothing is cached by time), and it gives up after `budgetMs`.
  // -> 'found' (the row is now known), 'absent' (confirmed), or 'unsure' (out of time, or a matching file that cannot be read yet)
  lookup(id, budgetMs = 400) {
    if (this.get(id)) return 'found';
    const deadline = Date.now() + budgetMs,
      matched = [];
    for (const source of this.sources) {
      const files = this.freshFiles(source, id, deadline);
      if (!files) return 'unsure';
      const known = new Set(this.paths[source.kind]);
      const added = files.filter((f) => !known.has(f));
      if (added.length) this.paths[source.kind] = [...added, ...this.paths[source.kind]];
      for (const file of files) matched.push({ source, file });
    }
    this.direct.delete(id);
    if (this.get(id)) return 'found';
    let unsure = false;
    for (const { source, file } of matched)
      try {
        source.parse(file);
      } catch {
        unsure = true; // a rollout whose first line is still being written
      }
    for (const x of this.discoverers) {
      if (Date.now() > deadline) return 'unsure';
      let row = null;
      try {
        row = x.lookup?.(id, this) ?? null;
      } catch {
        row = 'unsure';
      }
      if (row === 'unsure') unsure = true;
      else if (row) {
        this.rows.set(id, row);
        return 'found';
      }
    }
    return unsure ? 'unsure' : 'absent';
  }
  // The files of a source that belong to this id, read from the disk now (not from the directory cache); null = out of time
  freshFiles(source, id, deadline) {
    const out = [];
    const walk = (dir, depth) => {
      if (Date.now() > deadline) return false;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return true;
      }
      for (const f of entries) {
        const file = path.join(dir, f.name);
        if (f.isDirectory()) {
          if (depth < source.depth && source.dir(f.name) && !walk(file, depth + 1)) return false;
        } else if (f.isFile() && source.file(f.name) && source.matches(file, id)) out.push(file);
      }
      return true;
    };
    return walk(source.root(this), 0) ? out : null;
  }
}
