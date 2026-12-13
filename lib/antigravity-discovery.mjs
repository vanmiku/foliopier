// How Antigravity conversations are found: its own database (lib/antigravity-store.mjs) plus the state files the hooks write
// (state/agents/<conversation id>.json, written by bin/agent-state.mjs). Used by lib/session-discovery.mjs through
// lib/agent-adapters/sessions.mjs. Bodies are not read here, only who/where/how busy.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './store.mjs';
import { listConversations, transcriptPath, isConversationId, appRunning } from './antigravity-store.mjs';
import { waitingConversations } from './antigravity-status.mjs';

const usableDir = (p) => typeof p === 'string' && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) !== path.parse(path.resolve(p)).root;
const STATES = ['busy', 'idle', 'needs_input'];
const DAY = 86400_000;

// The hooks' state files for Antigravity conversations: lower-case id -> { id (as named on disk), hook (the parsed file) }
function stateFiles(agent) {
  const dir = path.join(HOME, 'state/agents'), out = new Map();
  let names = []; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !isConversationId(id)) continue; // only a canonical lower-case UUID names an Antigravity conversation
    try {
      const file = path.join(dir, name), st = fs.statSync(file);
      if (!st.isFile() || st.size > 65536) continue;
      const h = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (h && h.agent === agent) out.set(id, { id, hook: h });
    } catch {}
  }
  return out;
}

// One conversation's hook state file (or null), read directly
function stateFile(agent, id) {
  if (!isConversationId(id)) return null;
  try {
    const file = path.join(HOME, 'state/agents', id + '.json'), st = fs.statSync(file);
    if (!st.isFile() || st.size > 65536) return null;
    const h = JSON.parse(fs.readFileSync(file, 'utf8'));
    return h && h.agent === agent ? { id, hook: h } : null;
  } catch { return null; }
}

// One session row, or null when the conversation cannot be placed in a project or has no transcript.
// The project folder: the hook's workspace, else the database's first workspace, else the folder the hook ran in; never the filesystem root.
function row(agent, id, conv, hook, running) {
  const cwd = [hook?.workspace, ...(conv?.workspaces || []), hook?.cwd].find(usableDir);
  if (!cwd) return null;
  const transcript = transcriptPath(id);
  if (!transcript || !fs.existsSync(transcript)) return null;
  const dbAt = conv?.updated ? Date.parse(conv.updated) : 0, hookAt = Date.parse(hook?.at) || 0;
  // the hooks hear about a turn before the database does: prefer their state when it is newer
  const hookState = STATES.includes(hook?.state) && (!conv || hookAt > dbAt) ? hook.state : null;
  // ended = the Antigravity app is not running; otherwise the state is the database's (or the hook's when newer)
  // a step waiting for the user right now (the watcher in this server saw it in the app) wins over busy / idle (ruling P4)
  const state = !running ? 'ended' : waitingConversations.has(id) ? 'needs_input' : hookState || conv?.status || 'unknown';
  let mtime = 0; try { mtime = fs.statSync(transcript).mtimeMs; } catch {}
  const at = Math.max(dbAt, hookAt);
  // Only an explicitly idle conversation that has not moved for a day is ended by age; a busy or waiting one never is, and an
  // unknown state is not guessed at. `discovered` switches off the generic age rule in lib/sessions.mjs, which cannot tell the two apart.
  const stale = state === 'idle' && Date.now() - Math.max(at, mtime) > DAY;
  return { id, agent, cwd: path.resolve(cwd), transcript, discovered: true, state: stale ? 'ended' : state, ...(at ? { at: new Date(at).toISOString() } : {}), ...(conv?.title ? { title: conv.title } : {}) };
}

// Killed conversations are remembered from the last database read that worked: a read that fails (locked, missing) says nothing,
// and must not let a hook state file bring a killed conversation back.
function live(agent, d, memory) {
  const running = appRunning(), hooks = stateFiles(agent), rows = [], seen = new Set();
  const res = listConversations();
  if (res.ok) memory.killed = res.killed;
  const killed = memory.killed;
  for (const id of killed) d.hide(agent, id);
  // a state file the discoverer does not turn into a row must not reach the generic hook-file path either (it would be
  // read without the project, age and state rules here)
  const place = (id, conv, entry) => {
    const r = row(agent, id, conv, entry?.hook, running);
    if (r) rows.push(r); else if (entry) d.hide(agent, id);
  };
  for (const conv of res.list) {
    seen.add(conv.id);
    place(conv.id, conv, hooks.get(conv.id));
  }
  for (const [key, entry] of hooks) {
    if (seen.has(key) || killed.has(key)) continue;
    place(entry.id, null, entry);
  }
  return rows;
}

// One conversation looked up directly (one exact database query, one state file), for a caller that must not call it gone just
// because the last scan has not seen it yet. -> a row, null (it is not one), or 'unsure' (the database could not be read and
// nothing else says where the conversation belongs)
function lookup(agent, d, id) {
  const transcript = transcriptPath(id);
  if (!transcript || !fs.existsSync(transcript)) return null;
  const res = listConversations({ ids: [id] });
  if (res.ok && res.killed.has(id)) { d.hide(agent, id); return null; }
  const entry = stateFile(agent, id), r = row(agent, id, res.list[0] || null, entry?.hook, appRunning());
  return r || (!res.ok && !entry ? 'unsure' : null);
}

export function discoverer(agent) {
  const memory = { killed: new Set() };
  return { live: (d) => live(agent, d, memory), lookup: (id, d) => lookup(agent, d, id), sources: [] };
}
