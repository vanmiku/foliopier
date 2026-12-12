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

// An Antigravity conversation id is a canonical lower-case UUID, nothing else (the app only ever writes those). Wherever an id
// comes in (database rows, hook state file names, URLs, ANTIGRAVITY_CONVERSATION_ID), any other spelling is not an Antigravity
// id at all: it is skipped, never lower-cased and never matched without regard to case.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isConversationId = id => typeof id === 'string' && UUID.test(id);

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
  const want = Array.isArray(ids) ? new Set(ids.filter(isConversationId)) : null;
  if (want && !want.size) return { list: [], killed: new Set(), ok: true };
  // asking for particular conversations: an exact, parameterised query for just those rows, served by the primary-key index
  // (a long list: read all and filter below)
  const list = want ? [...want] : null;
  const rows = withDb(db => list && list.length <= 200
    ? db.prepare(`SELECT * FROM conversation_summaries WHERE conversation_id IN (${list.map(() => '?').join(',')})`).all(...list)
    : db.prepare('SELECT * FROM conversation_summaries').all(), null);
  // ok: false = the database could not be read this time (missing, locked, odd); then nothing can be said about killed ones
  if (!rows) return { list: [], killed: new Set(), ok: false };
  const out = [], killed = new Set();
  for (const r of rows) {
    const id = r.conversation_id; // a row whose id is not a canonical lower-case UUID is not a conversation we know how to show
    if (!isConversationId(id) || (want && !want.has(id))) continue;
    if (Number(r.killed) === 1) { killed.add(id); continue; }
    out.push({
      id, title: String(r.title || ''), status: BUSY.has(String(r.status || '')) ? 'busy' : String(r.status || '') === IDLE ? 'idle' : 'unknown',
      stepCount: Number(r.step_count) || 0, updated: isoOf(r.last_modified_time), workspaces: workspacesOf(r.workspace_uris),
    });
  }
  return { list: out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))), killed, ok: true };
}

// The one place a conversation's transcript may live; the id must be a UUID so nothing can point elsewhere
export const conversationDir = id => (isConversationId(id) ? path.join(antigravityRoot(), 'brain', id) : null);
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
  if (!isConversationId(id)) return null;
  try {
    const w = JSON.parse(fs.readFileSync(path.join(STATE_DIR(), `${id}.json`), 'utf8'))?.workspace;
    if (usableDir(w)) return path.resolve(w);
  } catch {}
  const first = conversations({ ids: [id] })[0]?.workspaces.find(usableDir);
  return first ? path.resolve(first) : null;
}

// The daemon leaves daemon/hub_*.json files while the Antigravity app runs. liveHubFiles() walks them newest first (every one,
// no cap) and yields { file, pid } for those whose pid is alive. The file also holds a secret token: it is read here only to
// get the pid, the parsed object is dropped at once, and nothing is cached, returned, logged or written. appRunning() and the
// internal-interface client (antigravity-rpc.mjs) both use this one walker.
const pidOf = file => { try { return Number(JSON.parse(fs.readFileSync(file, 'utf8'))?.pid); } catch { return 0; } };
export function* liveHubFiles() {
  const dir = path.join(antigravityRoot(), 'daemon');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter(f => /^hub_[^\\/]*\.json$/.test(f)).flatMap(f => {
      const file = path.join(dir, f);
      try { const st = fs.statSync(file); return st.isFile() && st.size <= 65536 ? [{ file, at: st.mtimeMs }] : []; } catch { return []; }
    }).sort((a, b) => b.at - a.at);
  } catch { return; }
  for (const { file } of files) {
    const pid = pidOf(file);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch (e) { alive = e?.code === 'EPERM'; }
    if (alive) yield { file, pid };
  }
}
// Is the Antigravity app running? (a hub file with a live pid)
export function appRunning() {
  for (const _ of liveHubFiles()) return true;
  return false;
}
