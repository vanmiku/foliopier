// Antigravity's own records, read-only: the conversation list (conversation_summaries.db) and the transcripts.
//   <root>/conversation_summaries.db                                          the app writes it (WAL); we only ever open it read-only
//   <root>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl   one step per line
// <root> is MYDASH_ANTIGRAVITY_DATA, or ~/.gemini/antigravity (Gemini CLI's own files next to it are never touched).
// Everything here degrades quietly: no database, a locked or odd one, no node:sqlite (Node 20 without it) → [] / null, never a throw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isConversationId = id => typeof id === 'string' && UUID.test(id);
// The one spelling every path and key is built from: lower case. Ids from outside (database rows, hook file names, URLs)
// go through this once where they come in; null for anything that is not a conversation id.
export const conversationKey = id => (isConversationId(id) ? id.toLowerCase() : null);

export const antigravityRoot = () => path.resolve(process.env.MYDASH_ANTIGRAVITY_DATA || path.join(os.homedir(), '.gemini', 'antigravity'));
const DB_FILE = () => path.join(antigravityRoot(), 'conversation_summaries.db');
const STATE_DIR = () => path.join(path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash')), 'state', 'agents');

// node:sqlite is experimental on Node 22 and missing on older ones. Load it once, synchronously, without letting its
// ExperimentalWarning reach a CLI's stderr (only that warning, only while loading). undefined = not tried yet, null = unavailable.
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
// Test seam: an object stands in for the node:sqlite module, null means "not available", undefined goes back to the real one.
export function setSqliteForTests(mod) { sqlite = mod; }

function withDb(fn, fallback) {
  const file = DB_FILE();
  if (!fs.existsSync(file)) return fallback;
  let db;
  try {
    const mod = loadSqlite(); if (!mod) return fallback;
    db = new mod.DatabaseSync(`${pathToFileURL(file).href}?mode=ro`, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 300'); } catch {}
    return fn(db);
  } catch { return fallback; }
  finally { try { db?.close(); } catch {} }
}

// workspace_uris is a JSON array of file URIs (percent-encoded), or '' when the conversation has no workspace
function workspacesOf(raw) {
  let list; try { list = JSON.parse(String(raw || '')); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const u of list) {
    // only well-formed file://<empty host or localhost>/path URIs ('file:garbage' would otherwise turn into /garbage)
    // raw control characters are refused before parsing: new URL() would silently strip a trailing NUL or an embedded newline/tab
    if (typeof u !== 'string' || !/^file:\/\//i.test(u) || /[\u0000-\u001f\u007f]/.test(u)) continue;
    try {
      const url = new URL(u);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) continue;
      const p = fileURLToPath(url);
      if (path.isAbsolute(p) && !p.includes('\0')) out.push(p);
    } catch {}
  }
  return out;
}
const isoOf = raw => {
  let ms = Date.parse(String(raw || '')); if (Number.isNaN(ms)) ms = Date.parse(String(raw || '').replace(' ', 'T'));
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};
// RUNNING (this includes "waiting for you"), BUSY and CANCELING are all a turn in progress; IDLE is not
const IDLE = 'CASCADE_RUN_STATUS_IDLE'; // any other status is "unknown", which never expires by age
const BUSY = new Set(['CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING']);

// Every conversation the app knows about, newest first (killed ones left out). ids: only these.
// → [{ id, title, status: 'busy'|'idle'|'unknown', stepCount, updated: ISO|null, workspaces: [absolute folder] }]
export const conversations = opts => listConversations(opts).list;
// Same, plus the ids of the conversations the app marked killed (they are not in `list`): a hook state file for one of those
// must not bring it back, whereas a conversation with no row at all (no database, or not written yet) is simply unknown.
export function listConversations({ ids } = {}) {
  // ids are compared and used lower-case (conversationKey): the database, the hooks and the folder names may spell a UUID differently
  const want = Array.isArray(ids) ? new Set(ids.filter(isConversationId).map(conversationKey)) : null;
  if (want && !want.size) return { list: [], killed: new Set(), ok: true };
  // asking for particular conversations: a parameterised query for just those rows, compared without regard to case, so a
  // stored mixed-case spelling is found too (a long list: read all and filter below); the rows are matched lower-case below
  const list = want ? [...want] : null;
  const rows = withDb(db => list && list.length <= 200
    ? db.prepare(`SELECT * FROM conversation_summaries WHERE lower(conversation_id) IN (${list.map(() => '?').join(',')})`).all(...list)
    : db.prepare('SELECT * FROM conversation_summaries').all(), null);
  // ok: false = the database could not be read this time (missing, locked, odd); then nothing can be said about killed ones
  if (!rows) return { list: [], killed: new Set(), ok: false };
  const out = [], killed = new Set();
  for (const r of rows) {
    const id = conversationKey(String(r.conversation_id || ''));
    if (!id || (want && !want.has(id))) continue;
    if (Number(r.killed) === 1) { killed.add(id); continue; }
    out.push({
      id, title: String(r.title || ''), status: BUSY.has(String(r.status || '')) ? 'busy' : String(r.status || '') === IDLE ? 'idle' : 'unknown',
      stepCount: Number(r.step_count) || 0, updated: isoOf(r.last_modified_time), workspaces: workspacesOf(r.workspace_uris),
    });
  }
  return { list: out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))), killed, ok: true };
}

// The one place a conversation's transcript may live; the id must be a UUID so nothing can point elsewhere
export const conversationDir = id => { const key = conversationKey(id); return key ? path.join(antigravityRoot(), 'brain', key) : null; };
export function transcriptPath(id) {
  const dir = conversationDir(id);
  return dir ? path.join(dir, '.system_generated', 'logs', 'transcript_full.jsonl') : null;
}
// Every transcript on disk (publishCalls, rebuild --agents)
export function* transcriptFiles() {
  let dirs = []; try { dirs = fs.readdirSync(path.join(antigravityRoot(), 'brain')); } catch { return; }
  for (const d of dirs) {
    const f = transcriptPath(d);
    if (f && fs.existsSync(f)) yield f;
  }
}

const usableDir = p => typeof p === 'string' && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) !== path.parse(path.resolve(p)).root;

// The folder the conversation started in (its project): what the hooks recorded in state/agents/<id>.json (`workspace`),
// else the first workspace in the database, else null. Never the filesystem root: a conversation without a workspace
// has cwd '' / workspacePaths [], and publishing everything into a project called "/" would be wrong.
// Synchronous, because detectSession() is.
export function launchDir(id) {
  const key = conversationKey(id);
  if (!key) return null;
  try {
    const w = JSON.parse(fs.readFileSync(path.join(STATE_DIR(), `${key}.json`), 'utf8'))?.workspace;
    if (usableDir(w)) return path.resolve(w);
  } catch {}
  const first = conversations({ ids: [key] })[0]?.workspaces.find(usableDir);
  return first ? path.resolve(first) : null;
}

// Is the Antigravity app running? Its daemon leaves daemon/hub_*.json files (the newest is tried first, every one is looked at
// until a live pid is found). The file has to be read to get the pid; it also holds a secret token, which never leaves this
// function: the parsed object is dropped at once, only the pid is used, and nothing is cached, returned, logged or written.
const pidOf = file => { try { return Number(JSON.parse(fs.readFileSync(file, 'utf8'))?.pid); } catch { return 0; } };
export function appRunning() {
  const dir = path.join(antigravityRoot(), 'daemon');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter(f => /^hub_[^\\/]*\.json$/.test(f)).flatMap(f => {
      const file = path.join(dir, f);
      try { const st = fs.statSync(file); return st.isFile() && st.size <= 65536 ? [{ file, at: st.mtimeMs }] : []; } catch { return []; }
    }).sort((a, b) => b.at - a.at);
  } catch { return false; }
  for (const { file } of files) {
    const pid = pidOf(file);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try { process.kill(pid, 0); return true; } catch (e) { if (e?.code === 'EPERM') return true; }
  }
  return false;
}
