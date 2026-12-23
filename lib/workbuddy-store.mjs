// WorkBuddy's own records, read-only. Two editions can be installed side by side, each with its own data folder:
//   ~/.workbuddy (China) and ~/.workbuddy-ai (international)
//   <folder>/projects/<encoded working folder>/<conversation id>.jsonl   one record per line (lib/workbuddy-session.mjs)
//   <folder>/workbuddy.db                                                table sessions: titles, deleted conversations
// Everything here degrades quietly: no folder, no database, a locked or odd one, no node:sqlite → nothing found, never a throw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isConversationId = id => typeof id === 'string' && UUID.test(id);

// key: the name of the edition's record in state/integrations.json
export const editions = () => [
  { key: 'workbuddy', base: process.env.MYDASH_WORKBUDDY_HOME || path.join(os.homedir(), '.workbuddy') },
  { key: 'workbuddy-ai', base: process.env.MYDASH_WORKBUDDY_AI_HOME || path.join(os.homedir(), '.workbuddy-ai') },
];
export const transcriptRoots = () => editions().map(e => path.join(e.base, 'projects'));

// A conversation started without choosing a folder gets a new one each time: ~/WorkBuddy/<date>-<time>, or
// ~/WorkBuddy AI/<date>-<time> in the international edition. Those all belong to one project per edition, named after the parent
// folder, instead of one project per conversation.
export function projectFolder(cwd) {
  const dir = path.resolve(cwd), parent = path.dirname(dir);
  return ['WorkBuddy', 'WorkBuddy AI'].some(n => parent === path.join(os.homedir(), n)) && /^\d{4}(?:-\d{2}){5}$/.test(path.basename(dir)) ? parent : cwd;
}

// The transcript of one conversation, in whichever edition has it
export function transcriptPath(id) {
  if (!isConversationId(id)) return null;
  for (const root of transcriptRoots()) {
    let dirs = []; try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const d of dirs) { const f = path.join(root, d, `${id}.jsonl`); if (fs.existsSync(f)) return f; }
  }
  return null;
}
// the first folder a transcript names (its first record already does); the head is enough, however long the first message is
export function transcriptCwd(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024); const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.subarray(0, n).toString('utf8').split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (typeof o?.cwd === 'string' && path.isAbsolute(o.cwd)) return o.cwd;
    }
    return null;
  } finally { fs.closeSync(fd); }
}
// Conversation id → the folder it started in. Before the transcript exists (a command in the very first turn finds it already
// there, as measured in 5.12), the variable WorkBuddy sets for its own commands says the same.
export function launchDir(id) {
  if (!isConversationId(id)) return null;
  let dir = null;
  try { const f = transcriptPath(id); if (f) dir = transcriptCwd(f); } catch {}
  if (!dir && process.env.CODEBUDDY_SESSION_ID === id && path.isAbsolute(process.env.CODEBUDDY_PROJECT_DIR || '')) dir = process.env.CODEBUDDY_PROJECT_DIR;
  return dir ? projectFolder(dir) : null;
}
export function* transcriptFiles() {
  for (const root of transcriptRoots()) {
    let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let files = []; try { files = fs.readdirSync(path.join(root, d.name)); } catch { continue; }
      for (const f of files) if (f.endsWith('.jsonl') && isConversationId(f.slice(0, -6))) yield path.join(root, d.name, f);
    }
  }
}

// node:sqlite is experimental on Node 22 and missing on older ones; its warning must not reach a CLI's stderr
let sqlite;
function loadSqlite() {
  if (sqlite !== undefined) return sqlite;
  const emit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    if ((warning?.name || type) === 'ExperimentalWarning' && /sqlite/i.test(String(warning?.message ?? warning))) return;
    return emit.call(this, warning, ...rest);
  };
  try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { sqlite = null; }
  finally { process.emitWarning = emit; }
  return sqlite;
}
// id → { title, deleted } for every conversation the editions' databases know. ok: whether every database that exists could be read
export function conversations() {
  const list = new Map(); let ok = true;
  for (const { base } of editions()) {
    const file = path.join(base, 'workbuddy.db');
    if (!fs.existsSync(file)) continue;
    let db;
    try {
      const mod = loadSqlite(); if (!mod) { ok = false; continue; }
      // with no write-ahead log the app is closed: immutable keeps SQLite from creating files in its folder
      const mode = fs.existsSync(file + '-wal') ? 'mode=ro' : 'mode=ro&immutable=1';
      db = new mod.DatabaseSync(`${pathToFileURL(file).href}?${mode}`, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 300'); } catch {}
      for (const r of db.prepare('SELECT id, title, custom_title, deleted_at FROM sessions').all()) {
        const title = [r.custom_title, r.title].find(x => typeof x === 'string' && x.trim());
        if (isConversationId(r.id)) list.set(r.id, { ...(title ? { title: title.trim() } : {}), deleted: r.deleted_at != null });
      }
    } catch { ok = false; }
    finally { try { db?.close(); } catch {} }
  }
  return { ok, list };
}
