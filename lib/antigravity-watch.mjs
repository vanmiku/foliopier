// The Antigravity watcher, inside the FolioPier server: brings the questions (ask_question) and command-permission prompts that
// Antigravity shows in its own window to FolioPier at the same time, and closes the copies here once they are answered there.
//
// One timer, one round at a time (a round never overlaps the next: the next one is scheduled when this one ends):
//   · no live hub file: only that is checked, every 15 s; state { ok: false, reason: 'no_hub' }; copies still open here are closed
//     as cancelled (the app quit, its waiting steps with it)
//   · otherwise overview() (GetAllCascadeTrajectories): every 1 s while a tracked conversation is busy or waits for the user,
//     every 5 s when they are all idle (and after a failed call)
// Every round writes state/antigravity-rpc.json ({ ok, at, version? | reason? }, atomically; a failed write is ignored), which
// the hook (bin/agent-ask.mjs antigravity) reads to decide whether to fall back.
//
// Scope and privacy: overview() returns every conversation of the user. Only the ones FolioPier tracks are mirrored: those with a
// state file our hooks wrote (state/agents/<id>.json with agent 'antigravity', i.e. started while our hooks were installed).
// Logs carry prompt ids and RpcError codes only: never a question, an answer, a command, a title or the token.
//
// Per waiting step (cascadeId + trajectoryId + stepIndex), one copy only:
//   question:   ask 'parallel' → an answerable copy (both: true); any other mode → a reminder to answer in Antigravity (appOnly)
//   permission: permissions 'parallel' → an answerable copy; 'app' / 'away' → nothing (the hook handles 'away')
// A copy whose step is no longer waiting was answered in the app: it is closed as such ('terminal'), unless a web answer of this
// server is in flight on it (that path decides). While the interface cannot be reached, open copies say to answer in Antigravity;
// after 30 minutes of that they are given up (cancelled).
import fs from 'node:fs';
import path from 'node:path';
import { overview, hub, RpcError } from './antigravity-rpc.mjs';
import { liveHubFiles, launchDir, isConversationId } from './antigravity-store.mjs';
import { HOME, readConfig } from './store.mjs';
import { projectForSession } from './agents.mjs';
import { createPrompt, pendingPrompts, allPrompts, mirroredNative, sameStep, setPromptStatus, touchPrompt, setNativeFailure, setNativeDelivery, promptsEnabled } from './prompts.mjs';
import { promptSettings, writeRpcState, waitingConversations } from './antigravity-status.mjs';
import { sameWaiting } from './antigravity-questions.mjs';

const AGENT = 'antigravity';
export const CADENCE = { active: 1000, idle: 5000, noHub: 15000 };
const GIVE_UP_MS = 30 * 60_000;

// Conversation ids with a hook state file of ours. Parsed files are remembered by size and time, so a round reads only changes.
const stateCache = new Map();
function trackedConversations() {
  const dir = path.join(HOME, 'state', 'agents'), out = new Set(), seen = new Set();
  let names = []; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!name.endsWith('.json') || !isConversationId(id)) continue;
    seen.add(id);
    try {
      const file = path.join(dir, name), st = fs.statSync(file);
      if (!st.isFile() || st.size > 65536) continue;
      let hit = stateCache.get(id);
      if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        let agent = ''; try { agent = JSON.parse(fs.readFileSync(file, 'utf8'))?.agent; } catch {}
        hit = { mtimeMs: st.mtimeMs, size: st.size, ours: agent === AGENT };
        stateCache.set(id, hit);
      }
      if (hit.ours) out.add(id);
    } catch {}
  }
  for (const id of stateCache.keys()) if (!seen.has(id)) stateCache.delete(id);
  return out;
}

// Can this step be answered from the FolioPier form without losing anything? (the form keeps 8 questions of 2000 characters,
// 12 options of 300; answers are keyed by question text and options by label, so both must be unique)
function answerable(questions) {
  if (!Array.isArray(questions) || !questions.length || questions.length > 8) return false;
  if (new Set(questions.map(q => q.question)).size !== questions.length) return false;
  return questions.every(q => q.question.trim() && q.question.length <= 2000 && q.options.length <= 12
    && q.options.every(o => o.label.trim() && o.label.length <= 300) && new Set(q.options.map(o => o.label)).size === q.options.length);
}
const questionPayload = qs => ({ questions: qs.map(q => ({ question: q.question, header: '', multiSelect: q.multi, options: q.options.map(o => ({ label: o.label, description: '' })) })) });

const hasHub = () => { for (const _ of liveHubFiles()) return true; return false; };

// owner: this server's id for web answers in flight (server.mjs questionOwner); onChange(id): a prompt changed (wake / broadcast);
// onCreated(p): a new copy (push, broadcast); log(line): ids and codes only
export function createAntigravityWatch({ owner, onChange = () => {}, onCreated = () => {}, log = () => {} } = {}) {
  let timer = null, stopped = true, running = false, failingSince = 0, lastReason = '';
  const made = new Set(); // steps already handled this run (also those that got no copy), so a step is never looked at twice
  const ourDispatch = p => p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === owner;
  const mirrored = () => pendingPrompts().filter(mirroredNative);

  function close(p, status) { setPromptStatus(p.id, status); onChange(p.id); }

  // a claim left by another (dead) server process may or may not have been sent: from now on it is "not delivered"
  function adoptForeignClaim(p) {
    if (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner !== owner) { setNativeDelivery(p.id, { ...p.nativeDelivery, state: 'uncertain' }); onChange(p.id); }
  }

  function reconcile(all) {
    for (const p of mirrored()) {
      if (ourDispatch(p)) continue;
      adoptForeignClaim(p);
      const still = all.get(p.native.cascadeId)?.waiting?.some(w => sameWaiting(w, p.native));
      if (!still) { close(p, 'terminal'); log(`antigravity: ${p.id} answered in the app`); continue; }
      touchPrompt(p.id);
      if (p.nativeFailure?.reason === 'native_unreachable') { setNativeFailure(p.id, null); onChange(p.id); }
    }
  }

  function unreachable() {
    if (!failingSince) failingSince = Date.now();
    for (const p of mirrored()) {
      if (ourDispatch(p)) continue;
      adoptForeignClaim(p);
      if (Date.now() - failingSince > GIVE_UP_MS) { close(p, 'cancelled'); continue; }
      touchPrompt(p.id);
      if (!p.nativeDelivery && p.nativeFailure?.reason !== 'native_unreachable') { setNativeFailure(p.id, 'native_unreachable'); onChange(p.id); }
    }
  }

  function mirror(all, mine) {
    const s = promptSettings(readConfig().prompts);
    for (const [id, conv] of all) {
      if (!mine.has(id)) continue;
      for (const w of conv.waiting || []) {
        if (w.kind !== 'question' && w.kind !== 'permission') continue;
        const native = { tool: AGENT, cascadeId: id, trajectoryId: w.trajectoryId, stepIndex: w.stepIndex };
        const key = `${id}|${w.trajectoryId}|${w.stepIndex}`;
        if (made.has(key)) continue;
        if (w.kind === 'permission' && s.permissions !== 'parallel') continue; // not mirrored in this mode (looked at again if the mode changes)
        made.add(key);
        if (made.size > 5000) made.delete(made.values().next().value);
        if (allPrompts().some(p => sameStep(p, native))) continue;
        const cwd = launchDir(id) || '';
        const project = cwd ? projectForSession(AGENT, id, cwd) : 'misc';
        let p = null;
        if (w.kind === 'question') {
          const live = s.ask === 'parallel' && answerable(w.questions);
          p = createPrompt({ tool: AGENT, kind: 'question', project, session: id, cwd, payload: questionPayload(w.questions), both: live, appOnly: !live, native });
        } else {
          p = createPrompt({ tool: AGENT, kind: 'permission', project, session: id, cwd, payload: { toolName: w.tool || 'run_command', description: w.description || '', input: w.command, suggestions: [] }, both: true, native });
        }
        if (p) { log(`antigravity: ${p.id} mirrored`); onCreated(p); }
      }
    }
  }

  async function round() {
    if (!hasHub()) {
      writeRpcState({ ok: false, reason: 'no_hub' });
      waitingConversations.clear();
      failingSince = 0;
      for (const p of mirrored()) if (!ourDispatch(p)) { adoptForeignClaim(p); close(p, 'cancelled'); }
      note('no_hub');
      return CADENCE.noHub;
    }
    let all;
    try { all = await overview(); }
    catch (e) {
      const code = e instanceof RpcError ? e.code : 'refused';
      writeRpcState({ ok: false, reason: code });
      waitingConversations.clear();
      unreachable();
      note(code);
      return CADENCE.idle;
    }
    failingSince = 0;
    writeRpcState({ ok: true, version: hub()?.lsVersion || '' });
    note('');
    const mine = trackedConversations();
    let active = false;
    waitingConversations.clear();
    for (const [id, c] of all) {
      if (!mine.has(id)) continue;
      if (c.waiting?.length) waitingConversations.add(id);
      if (c.waiting?.length || c.status === 'busy' || c.status === 'canceling') active = true;
    }
    reconcile(all);
    if (promptsEnabled()) mirror(all, mine);
    return active ? CADENCE.active : CADENCE.idle;
  }
  // one log line when the interface state changes (a code, never more)
  function note(reason) { if (reason !== lastReason) { log(reason ? `antigravity interface: ${reason}` : 'antigravity interface: ok'); lastReason = reason; } }

  // one round now, unless one is already running (then nothing: rounds never overlap)
  async function tick() {
    if (running) return null;
    running = true;
    try { return await round(); }
    catch { return CADENCE.idle; }
    finally { running = false; }
  }
  function schedule(ms) {
    if (stopped) return;
    timer = setTimeout(async () => { timer = null; const next = await tick(); schedule(next ?? CADENCE.idle); }, ms);
    timer.unref?.();
  }
  return {
    tick,
    start() { if (!stopped) return; stopped = false; schedule(0); },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
