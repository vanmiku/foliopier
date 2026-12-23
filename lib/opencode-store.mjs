// OpenCode's own records, read-only. Every session is a row of one database, readable with the app closed:
//   <data>/opencode.db   (other release channels: opencode-<channel>.db)   data: XDG_DATA_HOME/opencode, else ~/.local/share/opencode
//   session_v2        the sessions; parent_id: a subagent's run inside another session
//   session_message   the messages; a message written by version 2 has its parts in session_part, one carried over from version 1 inside itself
// Written against 2.6.7. A version 1 database has no session_v2 and lists nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { columns, dbReader, readDb } from './sqlite-read.mjs';

const ID = /^ses_[A-Za-z0-9]{6,60}$/, LISTED = 300;
export const isSessionId = id => typeof id === 'string' && ID.test(id);
const xdg = (name, ...rest) => { const set = process.env[name]; return path.join(set && path.isAbsolute(set) ? set : path.join(os.homedir(), ...rest), 'opencode'); };
// Tests: one folder holding data/, state/ and config/, named itself or inside the one that stands in for every agent's own
const own = part => {
  const root = process.env.MYDASH_OPENCODE_HOME || (process.env.MYDASH_AGENT_HOMES && path.join(process.env.MYDASH_AGENT_HOMES, 'opencode'));
  return root ? path.join(path.resolve(root), part) : null;
};
export const dataHome = () => own('data') || xdg('XDG_DATA_HOME', '.local', 'share');
export const stateHome = () => own('state') || xdg('XDG_STATE_HOME', '.local', 'state');
export const configHome = () => own('config') || xdg('XDG_CONFIG_HOME', '.config');

export const isServiceName = name => /^service(?:-[\w.-]+)?\.json$/.test(name); // in stateHome(), see lib/opencode-api.mjs
export const isStoreName = name => /^opencode(?:-[\w.-]+)?\.db$/.test(name);
export function stores() {
  const root = dataHome();
  try { return fs.readdirSync(root).filter(isStoreName).sort((a, b) => a.length - b.length || a.localeCompare(b)).map(f => path.join(root, f)); } catch { return []; }
}

const ms = v => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const index = dbReader(db => {
  if (!columns(db, 'session_v2').size) return { rows: new Map(), all: new Map() };
  const all = new Map(db.prepare('SELECT id, parent_id AS parent, directory AS cwd FROM session_v2').all().map(r => [r.id, r]));
  const rows = new Map();
  const found = db.prepare(`SELECT s.id, s.directory AS cwd, s.title, s.time_created AS created, s.time_updated AS updated, s.time_busy AS busy, s.time_idle AS idle,
      (SELECT max(seq) FROM session_message m WHERE m.session_id = s.id) AS seq,
      (SELECT max(time_updated) FROM session_message m WHERE m.session_id = s.id) AS messageAt,
      (SELECT max(time_updated) FROM session_part p WHERE p.session_id = s.id) AS partAt,
      (SELECT count(*) FROM session_part p WHERE p.session_id = s.id) AS parts
    FROM session_v2 s WHERE s.parent_id IS NULL AND s.time_archived IS NULL ORDER BY s.time_updated DESC LIMIT ${LISTED}`).all();
  for (const r of found) {
    // opened and never used: nothing to show
    if (r.seq == null || !isSessionId(r.id) || typeof r.cwd !== 'string' || !path.isAbsolute(r.cwd)) continue;
    const at = Math.max(ms(r.created), ms(r.messageAt), ms(r.partAt), ms(r.busy), ms(r.idle));
    rows.set(r.id, {
      id: r.id, cwd: r.cwd, at, startedAt: ms(r.created),
      turn: r.busy != null && r.busy > (r.idle ?? -1) ? 'busy' : 'idle',
      key: [r.seq, r.messageAt, r.partAt, r.parts].join(':'),
      ...(typeof r.title === 'string' && r.title.trim() ? { title: r.title.trim() } : {}),
    });
  }
  return { rows, all };
});

// A copied database can hold the same session twice. The first database that lists it is the one everything uses: the list, the
// transcript, sending and what became of a message.
export function sessions() {
  const out = new Map();
  for (const file of stores()) for (const row of index(file)?.rows.values() || []) if (!out.has(row.id)) out.set(row.id, { ...row, file });
  return [...out.values()];
}
export const storeOf = id => stores().find(file => index(file)?.rows.has(id)) || null;
// The database a running service works on: the release channel is in both names; the ordinary channels share opencode.db
export function storeOfService(name) {
  const channel = /^service-(.+)\.json$/.exec(name)?.[1], file = channel && path.join(dataHome(), `opencode-${channel}.db`);
  return file && fs.existsSync(file) ? file : path.join(dataHome(), 'opencode.db');
}
export const session = (file, id) => index(file)?.rows.get(id) || null;
// The conversation a session belongs to: itself, or for a subagent's run the one the user is in. null: not known (in that database)
export function rootSession(id, only = null) {
  for (const file of only ? [only] : stores()) {
    const all = index(file)?.all; if (!all?.has(id)) continue;
    for (let i = 0; i < 20 && all.get(all.get(id).parent); i++) id = all.get(id).parent;
    return { id, cwd: all.get(id).cwd };
  }
  return null;
}
export function launchDir(id) {
  const dir = isSessionId(id) ? rootSession(id)?.cwd : null;
  return typeof dir === 'string' && path.isAbsolute(dir) ? dir : null;
}

const json = s => { try { return JSON.parse(s); } catch { return null; } };
// Only what a reader shows: pictures and tool output can be megabytes
function line(m, parts) {
  const d = json(m.data); if (!d || typeof d !== 'object') return null;
  const base = { type: 'message', id: m.id, seq: m.seq, role: m.type, at: ms(d.time?.created) || ms(m.time_created) };
  if (m.type === 'user') return { ...base, text: typeof d.text === 'string' ? d.text : '', files: Array.isArray(d.files) ? d.files.length : 0 };
  if (m.type === 'idle') return { ...base, outcome: d.outcome, ...(typeof d.error?.message === 'string' ? { error: d.error.message.slice(0, 500) } : {}) };
  const content = parts.length ? parts.map(p => json(p.data)) : Array.isArray(d.content) ? d.content : [];
  return { ...base, done: Boolean(d.time?.completed), content: content.flatMap(p => (p?.type === 'text' && typeof p.text === 'string' ? [{ type: 'text', text: p.text }] : p?.type === 'tool' ? [{ type: 'tool', name: String(p.name || ''), command: typeof p.state?.input?.command === 'string' ? p.state.input.command : undefined }] : [])) };
}
// The conversation as JSON lines, newest `bytes` of them; the first line names the folder. head: only that line
export function transcript(file, id, bytes, head = false) {
  const row = session(file, id); if (!row) return '';
  const first = JSON.stringify({ type: 'session', id, cwd: row.cwd });
  if (head) return first;
  const got = readDb(file, db => {
    const partsOf = db.prepare("SELECT data FROM session_part WHERE session_id = ? AND message_id = ? AND type IN ('text', 'tool') ORDER BY ordinal");
    const lines = []; let size = 0;
    for (const m of db.prepare("SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant', 'idle') ORDER BY seq DESC LIMIT 2000").iterate(id)) {
      const x = line(m, m.type === 'assistant' ? partsOf.all(id, m.id) : []); if (!x) continue;
      const text = JSON.stringify(x);
      if ((size += text.length) > bytes && lines.length) break;
      lines.push(text);
    }
    return lines.reverse();
  });
  if (!got.ok) throw new Error('database busy'); // never an empty conversation kept under this content's key
  return [first, ...got.value].join('\n');
}
