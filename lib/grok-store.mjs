// Grok Build's own records, read-only. The app is Cursor under a new name and still uses Cursor's folders:
//   <cursor>/projects/<encoded folder>/agent-transcripts/<id>/<id>.jsonl   the conversation, see lib/grok-session.mjs
//   <app data>/Cursor/User/globalStorage/state.vscdb                       its list (table composerHeaders): title, folder, archived
//   <home>/agent-host-daemon/sessions/<id>/meta.json                       the same from its background service
// Transcripts stay behind when a conversation is deleted, and older ones come from Cursor before the rename: only what one of the
// two lists still names is shown. Written against 3.36. state.vscdb also holds sign-in tokens, in another table: nothing here reads that one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbReader, dbStamp } from './sqlite-read.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, LISTED = 300;
export const isSessionId = id => typeof id === 'string' && UUID.test(id);
// MYDASH_AGENT_HOMES: one folder standing in for every such agent's own (tests)
const standIn = name => process.env.MYDASH_AGENT_HOMES && path.join(process.env.MYDASH_AGENT_HOMES, name);
export const home = () => process.env.MYDASH_GROK_HOME || standIn('grok') || path.join(os.homedir(), '.grok');
export const transcriptsRoot = () => path.join(standIn('cursor') || path.join(os.homedir(), '.cursor'), 'projects');
const appData = () => process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const listFile = () => path.join(standIn('cursor-app') || path.join(appData(), 'Cursor'), 'User', 'globalStorage', 'state.vscdb');

const names = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
const json = s => { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : null; } catch { return null; } };
const ms = v => (Number.isFinite(v) && v > 0 && v < 8e15 ? Math.round(v) : 0); // beyond that it is no date and would throw
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : '');
const folder = p => (typeof p === 'string' && path.isAbsolute(p) ? p : null);

// ---------- the two lists: id -> { cwd, title, startedAt }, or null for one that must not be shown ----------
const appList = dbReader(db => {
  const out = new Map();
  for (const r of db.prepare('SELECT composerId AS id FROM composerHeaders WHERE isArchived = 1 OR isSubagent = 1').all()) out.set(r.id, null);
  for (const r of db.prepare(`SELECT composerId AS id, createdAt, value FROM composerHeaders WHERE coalesce(isArchived, 0) = 0 AND coalesce(isSubagent, 0) = 0 ORDER BY recency DESC LIMIT ${LISTED}`).all()) {
    const v = json(r.value), uri = v?.workspaceIdentifier?.uri;
    if (!isSessionId(r.id) || !v) continue;
    // a folder on another computer (SSH, a container): its path means nothing here
    out.set(r.id, uri && uri.scheme !== 'file' ? null : { cwd: folder(uri?.fsPath), title: text(v.name), startedAt: ms(r.createdAt) });
  }
  return out;
});
const metas = new Map(); // file -> { stamp, value }
function serviceList() {
  const root = path.join(home(), 'agent-host-daemon', 'sessions'), out = new Map(), seen = new Set();
  for (const id of names(root)) {
    if (!isSessionId(id)) continue;
    const file = path.join(root, id, 'meta.json'), stamp = dbStamp(file);
    if (!stamp) continue;
    seen.add(file);
    if (metas.get(file)?.stamp !== stamp) {
      let m = null; try { m = json(fs.readFileSync(file, 'utf8')); } catch {}
      if (m) metas.set(file, { stamp, value: m }); // half written: the last one stands until the next look
    }
    const m = metas.get(file)?.value;
    if (m) out.set(id, m.isArchived === true ? null : { cwd: folder(m.workspacePaths?.[0]), title: text(m.title), startedAt: ms(m.createdAtMs) });
  }
  for (const file of metas.keys()) if (!seen.has(file)) metas.delete(file);
  return out;
}
function known() {
  const out = serviceList();
  for (const [id, app] of appList(listFile()) || []) {
    const service = out.get(id);
    out.set(id, !app || service === null ? null : { cwd: app.cwd || service?.cwd || null, title: app.title || service?.title || '', startedAt: app.startedAt || service?.startedAt || 0 });
  }
  return out;
}

// ---------- the transcripts ----------
// a file here can be a link to one outside: that one is not ours to open
function inside(file) {
  try { return fs.realpathSync(file).startsWith(fs.realpathSync(transcriptsRoot()) + path.sep); } catch { return false; }
}
// The last record says whether a turn is running: every turn ends with { type: 'turn_ended' }
const TAIL = 64 * 1024, turns = new Map(); // id -> { key, turn }
function turnOf(id, file, st) {
  const key = `${file}:${st.ino}:${st.size}:${st.mtimeNs}`;
  if (turns.get(id)?.key === key) return turns.get(id).turn;
  let turn = null;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = Number(st.size), buf = Buffer.alloc(Math.min(size, TAIL)), n = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      const last = buf.subarray(0, n).toString('utf8').trimEnd().split('\n').at(-1);
      if (last) turn = json(last)?.type === 'turn_ended' ? 'idle' : 'busy';
    } finally { fs.closeSync(fd); }
  } catch {}
  turns.set(id, { key, turn });
  return turn;
}
export function sessions() {
  const list = known(), found = new Map();
  for (const project of names(transcriptsRoot())) {
    const dir = path.join(transcriptsRoot(), project, 'agent-transcripts');
    for (const id of names(dir)) {
      if (!list.get(id)) continue;
      const file = path.join(dir, id, `${id}.jsonl`);
      let st; try { st = fs.statSync(file, { bigint: true }); } catch { continue; }
      // opened again from another folder, it goes on in a second file
      if (st.isFile() && !(found.get(id)?.st.mtimeNs >= st.mtimeNs) && inside(file)) found.set(id, { file, st });
    }
  }
  for (const id of turns.keys()) if (!found.has(id)) turns.delete(id);
  return [...found].sort((a, b) => (a[1].st.mtimeNs < b[1].st.mtimeNs ? 1 : -1)).slice(0, LISTED).map(([id, { file, st }]) => {
    const { cwd, title, startedAt } = list.get(id);
    // started without a folder: under the home folder, like anything else that has no project
    return { id, file, cwd: cwd || os.homedir(), at: Number(st.mtimeMs), startedAt, turn: turnOf(id, file, st), ...(title ? { title } : {}) };
  });
}
// Session id → the folder it was opened in
export const launchDir = id => (isSessionId(id) && known().get(id)?.cwd) || null;
