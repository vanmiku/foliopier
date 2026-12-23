// OpenCode's questions and approvals, mirrored here while its own window shows them (the same job as lib/antigravity-watch.mjs, whose
// rules about modes and presence it shares). Runs in the FolioPier server, only once `foliopier integrate opencode` has connected it.
//
// One copy per request (service file + session + request id). A subagent's request shows under the conversation the user is in.
//   question: ask 'parallel' → an answerable copy; 'app' → a reminder. A form that is not the question tool's is always a reminder.
//   approval: permissionAnswerable(); 'app' → no copy.
// A copy closes only when its own service answered and the request no longer waits: a question as OpenCode itself says it ended;
// otherwise as answered in the app ('terminal') if this process saw it waiting in this very run of the service, else 'cancelled'
// ("stopped waiting"). While the service cannot be reached copies stay, and say to answer in OpenCode. A copy this server is
// sending an answer on belongs to that send.
import { createPrompt, pendingPrompts, allPrompts, mirroredNative, sameStep, setPromptStatus, touchPrompt, setNativeFailure, setNativeDelivery, setNativeSuspended, nativeSuspended, promptsEnabled, getPrompt } from './prompts.mjs';
import { readConfig } from './store.mjs';
import { projectForSession } from './agents.mjs';
import { liveCopy, copyAnswerable, presenceReader, permissionAnswerable } from './antigravity-watch.mjs';
import { connected, promptSettings } from './opencode-status.mjs';
import { services, activeSessions, setLive } from './opencode-api.mjs';
import { waitingIn, questionEnd } from './opencode-questions.mjs';
import { rootSession, storeOf, storeOfService } from './opencode-store.mjs';

const AGENT = 'opencode';
export const CADENCE = { active: 1000, idle: 5000, none: 15_000 };

export function createOpencodeWatch({ owner, onChange = () => {}, onCreated = () => {}, log = () => {} } = {}) {
  let timer = null, stopped = true, running = false, lastReason = '';
  const made = new Set(); // requests already handled in this run
  const seen = new Map(); // copy → the run of the service in which its request was seen waiting, with no outage since
  const ourDispatch = p => p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === owner;
  const mirrored = () => pendingPrompts().filter(p => p.tool === AGENT && mirroredNative(p));
  const settings = () => { const s = promptSettings(readConfig().prompts); return { s, nobodyThere: presenceReader(s) }; };
  const ending = p => (seen.has(p.id) && p.nativeFailure?.reason !== 'native_unreachable' ? 'terminal' : 'cancelled');
  function outage() { seen.clear(); }

  // a claim of an earlier server process: the answer may or may not have gone out, and is never sent again
  function adopt(p) { if (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner !== owner) { setNativeDelivery(p.id, { ...p.nativeDelivery, state: 'uncertain' }); onChange(p.id); } }
  function unreachable(copies) {
    for (const p of copies) {
      seen.delete(p.id);
      if (ourDispatch(p)) continue;
      adopt(p); touchPrompt(p.id);
      if (!p.nativeDelivery && p.nativeFailure?.reason !== 'native_unreachable') { setNativeFailure(p.id, 'native_unreachable'); onChange(p.id); }
    }
  }
  async function reconcile(s, waiting, copies) {
    for (const p of copies) {
      const waits = waiting.get(p.native.sessionId)?.some(w => w.requestId === p.native.requestId);
      if (waits) {
        if (seen.get(p.id) !== s.instance) seen.set(p.id, s.instance);
        if (!ourDispatch(p)) { adopt(p); touchPrompt(p.id); }
        if (p.nativeFailure?.reason === 'native_unreachable') { setNativeFailure(p.id, null); onChange(p.id); }
        continue;
      }
      if (ourDispatch(p)) continue;
      const known = p.kind === 'question' ? await questionEnd(s, p.native.sessionId, p.native.requestId) : null;
      const cur = getPrompt(p.id); if (!cur || cur.status !== 'pending' || ourDispatch(cur)) continue;
      const status = known || (seen.get(p.id) === s.instance ? ending(cur) : 'cancelled');
      seen.delete(p.id); setPromptStatus(p.id, status); onChange(p.id);
      log(`opencode: ${p.id} closed, the request no longer waits`);
    }
  }
  // the modes and whether someone is at the computer, for copies already made (every round, also when the service is away)
  async function presence() {
    const { s, nobodyThere } = settings();
    for (const p of mirrored()) {
      if (!liveCopy(p) || ourDispatch(p)) continue;
      const suspend = !(await copyAnswerable(p, s, nobodyThere)), cur = getPrompt(p.id);
      if (!cur || cur.status !== 'pending' || ourDispatch(cur) || nativeSuspended(cur) === suspend) continue;
      setNativeSuspended(p.id, suspend); onChange(p.id);
      if (!suspend && promptsEnabled()) onCreated(getPrompt(p.id));
    }
  }
  async function mirror(service, waiting) {
    const { s, nobodyThere } = settings();
    for (const [sessionId, requests] of waiting) for (const w of requests) {
      const native = { tool: AGENT, service: service.name, sessionId, requestId: w.requestId }, key = `${service.name}|${sessionId}|${w.requestId}`;
      if (made.has(key)) continue;
      if (w.kind === 'permission' && !(await permissionAnswerable(s, nobodyThere))) continue; // looked at again next round
      if (allPrompts().some(p => sameStep(p, native))) { made.add(key); continue; }
      const root = rootSession(sessionId, storeOfService(service.name));
      if (!root) continue; // the database has not caught up yet
      made.add(key); if (made.size > 5000) made.delete(made.values().next().value);
      const project = root.cwd ? projectForSession(AGENT, root.id, root.cwd) : 'misc';
      const common = { tool: AGENT, kind: w.kind, project, session: root.id, cwd: root.cwd || '', trustedNative: true };
      const live = w.answerable && (w.kind === 'permission' || s.ask === 'parallel');
      const p = w.kind === 'question'
        ? createPrompt({ ...common, both: live, appOnly: !live, native: { ...native, optionIds: w.questions.map(q => q.options.map((_, i) => String(i))), fieldKeys: w.questions.map(q => q.key) }, payload: { questions: w.questions.map(q => ({ question: q.question, header: q.header, multiSelect: q.multi, options: q.options })) } })
        : createPrompt({ ...common, both: live, appOnly: !live, native, payload: { toolName: w.tool, description: w.description, input: w.command, suggestions: [] } });
      if (p) { seen.set(p.id, service.instance); log(`opencode: ${p.id} mirrored`); onCreated(p); }
    }
  }

  async function round() {
    if (!connected()) { setLive({ ok: null }); unreachable(mirrored()); return CADENCE.none; } // not connected: leave it alone
    const found = await services(), states = new Map(), good = new Set();
    let active = false, reason = found.length ? '' : 'no_service';
    for (const s of found) {
      try {
        const copies = mirrored().filter(p => p.native.service === s.name);
        const running = await activeSessions(s), ids = [...new Set([...running, ...copies.map(p => p.native.sessionId)])];
        const waiting = new Map(await Promise.all(ids.map(async id => [id, await waitingIn(s, id)])));
        const store = storeOfService(s.name);
        for (const id of running) {
          const root = rootSession(id, store)?.id || id, listed = storeOf(root);
          if (listed && listed !== store) continue; // the list shows this conversation from another database
          const state = waiting.get(id)?.length ? 'needs_input' : 'busy';
          // a subagent at work, or waiting, is its conversation at work, or waiting
          for (const x of new Set([id, root])) if (states.get(x) !== 'needs_input') states.set(x, state);
        }
        if (running.length) active = true;
        await reconcile(s, waiting, copies);
        if (promptsEnabled()) await mirror(s, waiting);
        good.add(s.name);
      } catch (e) { reason = typeof e.code === 'string' ? e.code : 'unknown'; }
    }
    unreachable(mirrored().filter(p => !good.has(p.native.service)));
    setLive({ ok: good.size > 0, reason, states });
    await presence();
    if (reason !== lastReason) { log(`opencode service: ${reason || 'ok'}`); lastReason = reason; }
    return active ? CADENCE.active : found.length ? CADENCE.idle : CADENCE.none;
  }
  async function tick() {
    if (running) return null;
    running = true;
    try { return await round(); } catch (e) { log(`opencode watch: ${e?.name || 'error'}`); return CADENCE.idle; } finally { running = false; }
  }
  function schedule(ms) {
    if (stopped) return;
    timer = setTimeout(async () => { timer = null; const next = await tick(); schedule(next ?? CADENCE.idle); }, ms);
    timer.unref?.();
  }
  return { tick, ending, outage, start() { if (stopped) { stopped = false; schedule(0); } }, stop() { stopped = true; clearTimeout(timer); timer = null; } };
}
