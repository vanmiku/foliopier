// OpenClaw's own records, read-only. Each of its agents has one workspace folder and its own conversations:
//   <home>/agents/<agent>/agent/openclaw-agent.sqlite     since autumn 2026: session_nodes (the conversations), transcript_events
//   <home>/agents/<agent>/sessions/sessions.json          before that: the list, with one <session id>.jsonl per conversation beside it
// <home> is OPENCLAW_STATE_DIR or ~/.openclaw. An event is the same record in both. Written against 2026.7 and 2026.12.18.
// The folder also holds files with access tokens (openclaw.json among them): nothing here opens those.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { canReadDb, columns, dbReader, dbStamp, readDb } from './sqlite-read.mjs';
import { shownMessage } from './openclaw-text.mjs';

const ID = /^[\w-]{6,100}$/, AGENT = /^[a-z0-9][\w-]{0,63}$/i, LISTED = 300;
export const DB_NAME = 'openclaw-agent.sqlite';
export const isSessionId = id => typeof id === 'string' && ID.test(id);
// MYDASH_AGENT_HOMES: one folder standing in for every such agent's own (tests)
export const home = () => path.resolve(process.env.MYDASH_OPENCLAW_HOME
  || (process.env.MYDASH_AGENT_HOMES ? path.join(process.env.MYDASH_AGENT_HOMES, 'openclaw') : process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw')));
export const agentsRoot = () => path.join(home(), 'agents');
const agentNames = () => { try { return fs.readdirSync(agentsRoot()).filter(x => AGENT.test(x)).sort(); } catch { return []; } };

// a file here can be a link to one outside: that one is not ours to open
function inside(file) {
  try { return fs.realpathSync(file).startsWith(fs.realpathSync(agentsRoot()) + path.sep); } catch { return false; }
}

const ms = v => (Number.isFinite(v) && v > 0 && v < 8e15 ? Math.round(v) : 0); // beyond that it is no date and would throw
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : '');
const json = s => { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : null; } catch { return null; } };
// Scheduled jobs, heartbeats, helpers it starts itself, and other coding agents it drives: not conversations with the user
const AUTOMATIC = /(?:^|:)(?:cron|heartbeat|subagent|acp)(?::|$)/;
const automatic = key => AUTOMATIC.test(key.replace(/^agent:[^:]*:/, ''));
// The working folder in the first record can be the folder the service itself was started in ('/'): then the agent's workspace
const folder = p => (typeof p === 'string' && path.isAbsolute(p) && path.parse(p).root !== path.resolve(p) ? p : null);
const workspace = agent => path.join(home(), agent === 'main' ? 'workspace' : `workspace-${agent}`);

// e: the conversation's entry, the same object in both formats
function row(agent, e, { id, file, header, touched, key }) {
  const busy = e.status === 'running', updated = ms(e.updatedAt);
  const title = text(e.label) || text(e.displayName) || text(e.subject);
  return {
    // A heartbeat also counts as an update; what the user sees is the last exchange. While it works, any new record counts
    id, file, key, at: (busy ? Math.max(updated, ms(touched)) : ms(e.lastInteractionAt) || ms(e.endedAt) || updated),
    startedAt: ms(e.sessionStartedAt) || ms(e.startedAt), turn: busy ? 'busy' : 'idle',
    cwd: folder(header?.cwd) || folder(e.systemPromptReport?.workspaceDir) || workspace(agent),
    ...(title ? { title } : {}),
  };
}

// ---------- the database ----------
const event = r => {
  if (typeof r?.event_json === 'string') return json(r.event_json);
  if (!r?.event_zstd || !zlib.zstdDecompressSync) return null; // both empty: moved to its cold storage
  try { return json(zlib.zstdDecompressSync(r.event_zstd, { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8')); } catch { return null; }
};
const dbRows = dbReader((db, file) => {
  // the file is also there, with other tables, while the conversations still are in the older format
  if (!columns(db, 'session_nodes').size || !db.prepare('SELECT 1 FROM session_nodes LIMIT 1').get()) return 'older format';
  const agent = path.basename(path.dirname(path.dirname(file))), rows = [];
  const first = db.prepare('SELECT event_json, event_zstd FROM transcript_events WHERE session_id = ? ORDER BY seq LIMIT 1');
  const found = db.prepare(`SELECT n.session_key, n.current_session_id AS id, n.entry_json, n.status, n.updated_at, n.label, n.display_name, n.last_interaction_at, n.created_via, n.spawned_by,
      (SELECT max(seq) FROM transcript_events e WHERE e.session_id = n.current_session_id) AS seq,
      (SELECT max(created_at) FROM transcript_events e WHERE e.session_id = n.current_session_id) AS touched
    FROM session_nodes n WHERE n.archived_at IS NULL ORDER BY n.updated_at DESC LIMIT ${LISTED}`).all();
  for (const n of found) {
    if (n.seq == null || !isSessionId(n.id) || automatic(n.session_key) || n.spawned_by || ['cron', 'spawn', 'internal'].includes(n.created_via)) continue;
    const e = { ...json(n.entry_json), status: n.status, updatedAt: n.updated_at };
    e.label = n.label || e.label; e.displayName = n.display_name || e.displayName; e.lastInteractionAt = n.last_interaction_at || e.lastInteractionAt;
    const h = event(first.get(n.id));
    rows.push(row(agent, e, { id: n.id, file, header: h?.type === 'session' ? h : null, touched: n.touched, key: `${n.seq}:${n.touched}` }));
  }
  return rows;
});

// ---------- the older list and its files ----------
const lists = new Map(), headers = new Map();
function listOf(file) {
  const stamp = dbStamp(file), old = lists.get(file);
  if (!stamp) { lists.delete(file); return {}; }
  if (old?.stamp === stamp) return old.value;
  let value = null; try { value = json(fs.readFileSync(file, 'utf8')); } catch {}
  if (!value) return old?.value || {}; // half written: the last one stands until the next look
  lists.set(file, { stamp, value });
  return value;
}
function headerOf(file) { // the first line never changes
  if (headers.has(file)) return headers.get(file);
  let h = null;
  try {
    const fd = fs.openSync(file, 'r');
    try { const buf = Buffer.alloc(16 * 1024), n = fs.readSync(fd, buf, 0, buf.length, 0); h = json(buf.subarray(0, n).toString('utf8').split('\n')[0]); } finally { fs.closeSync(fd); }
  } catch {}
  if (h?.type !== 'session') return null;
  headers.set(file, h);
  return h;
}
function fileRows(agent, only) {
  const dir = path.join(agentsRoot(), agent, 'sessions'), rows = [];
  if (!inside(path.join(dir, 'sessions.json'))) return rows;
  // The folder keeps files of conversations that were reset or deleted: only what the list names is one
  const found = Object.entries(listOf(path.join(dir, 'sessions.json'))).filter(([key, e]) => e && (!only || e.sessionId === only) && isSessionId(e.sessionId) && !automatic(key) && !e.spawnedBy && !e.archivedAt);
  for (const [, e] of found.sort((a, b) => ms(b[1].updatedAt) - ms(a[1].updatedAt)).slice(0, LISTED)) {
    const name = typeof e.sessionFile === 'string' && e.sessionFile.endsWith('.jsonl') ? path.basename(e.sessionFile) : `${e.sessionId}.jsonl`;
    const file = path.join(dir, name);
    // The list decides which file is whose, as in OpenClaw itself: the ID inside can be an earlier one of the same conversation
    if (!inside(file)) continue;
    let st; try { st = fs.statSync(file, { bigint: true }); } catch { continue; }
    rows.push(row(agent, e, { id: e.sessionId, file, header: headerOf(file), touched: Number(st.mtimeMs), key: `${st.ino}:${st.size}:${st.mtimeNs}` }));
  }
  return rows;
}

function rowsOf(agent, only) {
  const db = path.join(agentsRoot(), agent, 'agent', DB_NAME);
  if (!fs.existsSync(db)) return fileRows(agent, only);
  const rows = inside(db) ? dbRows(db) : [];
  if (Array.isArray(rows)) return rows;
  // Unreadable for the moment: the older list may still name conversations the database has deleted, so nothing until it can be read
  return rows === 'older format' || !canReadDb() ? fileRows(agent, only) : [];
}
export function sessions() {
  const out = new Map();
  for (const agent of agentNames()) for (const r of rowsOf(agent)) if (!out.has(r.id)) out.set(r.id, r);
  return [...out.values()];
}
export function session(id) {
  if (!isSessionId(id)) return null;
  for (const agent of agentNames()) { const r = rowsOf(agent, id).find(x => x.id === id); if (r) return r; }
  return null;
}
// The folder an OpenClaw session works in. A command it runs does not say which session it is: then the workspace it is run inside, if any
export function launchDir(id, cwd = process.cwd()) {
  if (id) return session(id)?.cwd || null;
  const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const [top] = path.relative(real(home()), real(cwd)).split(path.sep);
  return /^workspace(?:-[\w-]+)?$/.test(top) ? path.join(home(), top) : null;
}

// ---------- the conversation ----------
const FILE_MAX = 64 * 1024 * 1024, EVENTS_MAX = 20_000;
function fileText(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, FILE_MAX), buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, size - len);
    return buf.subarray(0, n).toString('utf8');
  } finally { fs.closeSync(fd); }
}
// Newest first, only what a reader shows: hundreds of heartbeats in a row would otherwise fill the whole view
function newest(events, bytes) {
  const lines = []; let size = 0;
  for (const o of events) {
    const m = shownMessage(o); if (!m) continue;
    const line = JSON.stringify(m);
    if ((size += line.length) > bytes && lines.length) break;
    lines.push(line);
  }
  return lines.reverse();
}
// The conversation as JSON lines, newest `bytes` of them; the first line names the folder. head: only that line
export function transcript(file, id, bytes, head = false) {
  const r = session(id); if (!r) return '';
  const first = JSON.stringify({ type: 'session', id, cwd: r.cwd });
  if (head) return first;
  if (path.basename(r.file) !== DB_NAME) {
    const lines = fileText(r.file).split('\n').reverse();
    return [first, ...newest(function* () { for (const l of lines) if (l.includes('"message"')) yield json(l); }(), bytes)].join('\n');
  }
  const got = readDb(r.file, db => {
    const found = db.prepare(`SELECT event_json, event_zstd FROM transcript_events WHERE session_id = ? ORDER BY seq DESC LIMIT ${EVENTS_MAX}`).iterate(id);
    return newest(function* () { for (const x of found) yield event(x); }(), bytes);
  });
  if (!got.ok) throw new Error('database busy'); // never an empty conversation kept under this content's key
  return [first, ...got.value].join('\n');
}
