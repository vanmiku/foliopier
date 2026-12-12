// How Antigravity conversations are found: its own database (lib/antigravity-store.mjs) plus the state files the hooks write
// (state/agents/<conversation id>.json, written by bin/agent-state.mjs). Used by lib/session-discovery.mjs through
// lib/agent-adapters/sessions.mjs. Bodies are not read here, only who/where/how busy.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './store.mjs';
import { listConversations, transcriptPath, isConversationId, appRunning } from './antigravity-store.mjs';

const usableDir = (p) => typeof p === 'string' && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) !== path.parse(path.resolve(p)).root;
const STATES = ['busy', 'idle', 'needs_input'];
const DAY = 86400_000;

// The hooks' state files for Antigravity conversations: id -> parsed file
function stateFiles(agent) {
  const dir = path.join(HOME, 'state/agents'), out = new Map();
  let names = []; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !isConversationId(id)) continue;
    try {
      const file = path.join(dir, name), st = fs.statSync(file);
      if (!st.isFile() || st.size > 65536) continue;
      const h = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (h && h.agent === agent) out.set(id, h);
    } catch {}
  }
  return out;
}

// One session row, or null when the conversation cannot be placed in a project or has no transcript.
// The project folder: the hook's workspace, else the database's first workspace; never the filesystem root.
function row(agent, id, conv, hook, running) {
  const cwd = [hook?.workspace, ...(conv?.workspaces || [])].find(usableDir);
  if (!cwd) return null;
  const transcript = transcriptPath(id);
  if (!transcript || !fs.existsSync(transcript)) return null;
  const dbAt = conv?.updated ? Date.parse(conv.updated) : 0, hookAt = Date.parse(hook?.at) || 0;
  // the hooks hear about a turn before the database does: prefer their state when it is newer
  const hookState = STATES.includes(hook?.state) && (!conv || hookAt > dbAt) ? hook.state : null;
  // ended = the Antigravity app is not running; otherwise the state is the database's (or the hook's when newer)
  const state = !running ? 'ended' : hookState || conv?.status || 'unknown';
  let mtime = 0; try { mtime = fs.statSync(transcript).mtimeMs; } catch {}
  const at = Math.max(dbAt, hookAt);
  // A conversation that is working (or waiting for the user) is never ended by age. One that is not, and has not moved for a
  // day, is ended like any other old session. `discovered` switches off the generic age rule in lib/sessions.mjs, which cannot tell the two apart.
  const stale = !['busy', 'needs_input'].includes(state) && Date.now() - Math.max(at, mtime) > DAY;
  return { id, agent, cwd: path.resolve(cwd), transcript, discovered: true, state: stale ? 'ended' : state, ...(at ? { at: new Date(at).toISOString() } : {}), ...(conv?.title ? { title: conv.title } : {}) };
}

function live(agent, d) {
  const running = appRunning(), hooks = stateFiles(agent), rows = [], seen = new Set();
  const { list, killed } = listConversations();
  for (const id of killed) d.hidden.add(id);
  for (const conv of list) {
    seen.add(conv.id);
    const r = row(agent, conv.id, conv, hooks.get(conv.id), running);
    if (r) rows.push(r);
  }
  for (const [id, hook] of hooks) {
    if (seen.has(id) || killed.has(id)) continue;
    const r = row(agent, id, null, hook, running);
    if (r) rows.push(r);
  }
  return rows;
}

export function discoverer(agent) {
  return { live: (d) => live(agent, d), sources: [] };
}
