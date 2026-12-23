// The Antigravity watcher, inside the FolioPier server: brings the questions (ask_question) and command-permission prompts that
// Antigravity shows in its own window to FolioPier at the same time, and closes the copies here once they are answered there.
//
// One timer, one round at a time (a round never overlaps the next: the next one is scheduled when this one ends):
//   · no Antigravity data folder at all: nothing but that check, every 15 s (no state file); copies still open say that
//     Antigravity cannot be reached
//   · Antigravity not connected: no `foliopier integrate antigravity` record with hooks (state/integrations.json) and no
//     conversation tracked by our hooks: only these cheap checks, every 15 s. The internal interface is never called (its token is
//     not read) and no state file is written. Sending to a conversation and the doctor make their own pinned calls.
//   · no live hub file: only that is checked, every 15 s; state { ok: false, reason: 'no_hub' }; open copies stay open and say
//     that Antigravity cannot be reached (the app may only be restarting)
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
//   question:   ask 'parallel' → an answerable copy (both: true); any other mode → a reminder to answer in Antigravity (appOnly).
//               An answerable copy made earlier is suspended while ask is not 'parallel' (questionAnswerable), and answerable
//               again (the same copy) once it is
//   permission: permissions 'parallel' → an answerable copy; 'away' → the same answerable copy, but only while nobody is at the Mac
//               (the hook's rule: idle ≥ idleMinutes; an unknown reading is "someone is there"); while someone is, the app asks
//               only, and the step is looked at again next round. 'app' → nothing. One rule (permissionAnswerable) for all of
//               it: a copy already made is looked at again every round, good or failed (presence is local); when the rule says
//               no (someone at the Mac or presence unknown in 'away', or the mode is now 'app') it is suspended (native.suspended:
//               no controls, no reminder, "answer it in the app"), and the same copy is answerable again once it says yes (never a
//               second copy). The answer endpoint applies the same rule (answerableNow). The hook holds in 'away' only when the
//               interface is unusable.
// A copy is closed only when a good round shows its conversation and the step is no longer waiting: answered in the app
// ('terminal') only if this process saw that step waiting in a good round with no outage since (`seen`); otherwise (an outage
// or a restart in between) gone without our knowing how ('cancelled', "stopped waiting"). Never while a web answer of this
// server is in flight on it (that path decides, with the same rule: `ending`). While the interface cannot be reached (no hub,
// errors, for however long) open copies stay open, kept alive here (the generic reaper leaves them alone), and say to answer in
// Antigravity; when the same step shows up again the same copy is answerable again. A copy whose conversation is missing from a
// good round becomes unavailable (native.availability 'missing', whatever its delivery state, including while this server is
// sending an answer on it: no controls, no reminders, Dismiss, identity kept). Only a later good round that lists the
// conversation changes that: the step still waits → available again; the step is gone → closed as above. Outages, failed calls
// and a send that fails or ends uncertain leave 'missing' as it is. The user may dismiss it.
//
// Plan reviews (a planning-mode conversation's plan, written with write_file and RequestFeedback; the hook makes the card, see
// lib/antigravity-ask.mjs and lib/antigravity-plans.mjs) are shown and never answered from here. The card closes as answered in the
// app ('terminal') only on evidence that the user replied there: a USER_INPUT step with source USER_EXPLICIT after the plan (read with
// GetCascadeTrajectorySteps). Where the plan is: its step (review.stepIndex, from the hook input), else the state noted when the card
// was made (review.base / review.after, taken by the server then), else the plan's own step found by looking for the write_file of
// that path and content (review.found). If none of these can be told, nothing is guessed and the card stays open. A move of
// lastUserInputStepIndex past that point is only the cue to look, since the index can point at an input the app injected itself
// (source SYSTEM_SDK). A conversation missing from a good round makes the card unavailable (never answered, P28); listed again →
// available. Nothing else ends a review but a newer version of the plan or the user dismissing it: no outage, no generic cancel and
// no clock. The reads that confirm a reply run detached from the round with a small budget, so they never delay the mirroring of
// questions and permissions or the interface state file. Nothing is ever sent for a plan.
import fs from 'node:fs';
import path from 'node:path';
import { overview, hub, getSteps, RpcError } from './antigravity-rpc.mjs';
import { liveHubFiles, launchDir, isConversationId, antigravityRoot } from './antigravity-store.mjs';
import { HOME, readConfig } from './store.mjs';
import { projectForSession } from './agents.mjs';
import { createPrompt, pendingPrompts, allPrompts, mirroredNative, sameStep, setPromptStatus, touchPrompt, setNativeFailure, setNativeDelivery, setNativeAvailability, setNativeSuspended, nativeSuspended, promptsEnabled, isPlanReview, getPrompt, setReviewState, closeReview, reviewStep } from './prompts.mjs';
import { promptSettings, writeRpcState, waitingConversations, answerableQuestions, idleSecondsAsync, awayFor } from './antigravity-status.mjs';
import { nativeSettings } from './agent-adapters/native-settings.mjs';
import { sameWaiting } from './antigravity-questions.mjs';
import { planStepOf } from './antigravity-plans.mjs';

const AGENT = 'antigravity';
// a copy that went through these may have missed how its step ended: closed as cancelled, not as answered in the app
const UNSURE = new Set(['native_unreachable']);
// Test hook (only with MYDASH_TEST_HOOKS=1): MYDASH_TEST_NO_HUB_MS shortens the 15 s hub check
const testNoHub = process.env.MYDASH_TEST_HOOKS === '1' && Number(process.env.MYDASH_TEST_NO_HUB_MS) > 0 ? Number(process.env.MYDASH_TEST_NO_HUB_MS) : 0;
export const CADENCE = { active: 1000, idle: 5000, noHub: testNoHub || 15000 };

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

const questionPayload = qs => ({ questions: qs.map(q => ({ question: q.question, header: '', multiSelect: q.multi, options: q.options.map(o => ({ label: o.label, description: '' })) })) });

const hasHub = () => { for (const _ of liveHubFiles()) return true; return false; };

// Connected = `foliopier integrate antigravity` left a record whose hooks are not switched off (--no-hooks)
function integrated() {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'integrations.json'), 'utf8'))?.[AGENT];
    return Boolean(rec && typeof rec === 'object' && !Array.isArray(rec) && !rec.noHooks);
  } catch { return false; }
}

// The one rule for a mirrored command copy (rulings P36, P40), used by the watcher (making, suspending and resuming copies) and by
// the answer endpoint: answerable on the web only in 'parallel', or in 'away' while nobody is at the Mac (an unknown reading counts
// as someone there, P25). 'app': never. nobodyThere is read only when it matters (in 'away').
export async function permissionAnswerable(s, nobodyThere) {
  return s.permissions === 'parallel' || (s.permissions === 'away' && await nobodyThere());
}
// The same for a mirrored question: answerable on the web only while questions are asked in both places ('parallel'); in the other
// modes the watcher makes reminders only (and the hook holds its own copy when a mode says so)
export const questionAnswerable = s => s.ask === 'parallel';
// a copy that may be answerable on the web (not a reminder): its kind's rule
export const copyAnswerable = (p, s, nobodyThere) => (p.kind === 'permission' ? permissionAnswerable(s, nobodyThere) : questionAnswerable(s));
// presence, read at most once per caller (a round, or one answer)
export const presenceReader = s => { let away = null; return async () => { if (away === null) away = awayFor(await idleSecondsAsync(), s.idleMinutes); return away; }; };
// the copies the rule applies to: every mirrored command copy, the oversized ones (a reminder only, appOnly) included, so a mode
// or presence that rules them out also stops their reminder; and every mirrored question copy that is not a reminder (question
// reminders are what the non-parallel modes make)
export const liveCopy = p => mirroredNative(p) && (p.kind === 'permission' || (p.kind === 'question' && !p.appOnly));
// The answer endpoint (server.mjs) asks this right before it claims the copy, with the settings as they are now; anything but a
// live mirrored copy: always
export async function answerableNow(p) {
  if (!liveCopy(p)) return true;
  const s = nativeSettings(p.tool, readConfig().prompts);
  return copyAnswerable(p, s, presenceReader(s));
}
// asked again right before an answer goes out, with nothing awaited: did the settings meanwhile take answering away from here?
export function ruledOut(p) {
  if (!p || !liveCopy(p)) return false;
  const s = nativeSettings(p.tool, readConfig().prompts);
  return nativeSuspended(p) || (p.kind === 'permission' ? s.permissions === 'app' : !questionAnswerable(s));
}
// the settings as they are now, and a presence reader for them (read again after every await of a round)
const current = () => { const s = promptSettings(readConfig().prompts); return { s, nobodyThere: presenceReader(s) }; };

// owner: this server's id for web answers in flight (server.mjs questionOwner); onChange(id): a prompt changed (wake / broadcast);
// onCreated(p): a new copy, or a suspended away-mode copy that is answerable again (push, broadcast); log(line): ids and codes only
export function createAntigravityWatch({ owner, onChange = () => {}, onCreated = () => {}, log = () => {} } = {}) {
  let timer = null, stopped = true, running = false, lastReason = '';
  const made = new Set(); // steps already handled this run (also those that got no copy), so a step is never looked at twice
  // copies whose step this process saw waiting in a good round (conversation listed), with no outage since: only these may close
  // as answered in the app. Any outage this process sees clears the evidence of every copy: the watcher's own (no hub, a failed
  // call) and a web answer's (its check or its send failed on the interface: hub_changed, refused, no_hub, timeout, http_*,
  // bad_json…; see outage() and server.mjs). A restart starts with none. Without it a step that is gone closes as 'cancelled' ("stopped waiting"), never as answered.
  const seen = new Set();
  const see = id => { seen.add(id); if (seen.size > 5000) seen.delete(seen.values().next().value); };
  const ourDispatch = p => p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner === owner;
  const mirrored = () => pendingPrompts().filter(p => p.tool === AGENT && mirroredNative(p));
  // how a copy whose step is gone (its conversation listed, the interface answering) ends: see `seen`
  const ending = p => (seen.has(p.id) && !UNSURE.has(p.nativeFailure?.reason) ? 'terminal' : 'cancelled');

  // an interface outage seen anywhere in this process (also by a web answer): no copy keeps its waiting evidence
  function outage() { seen.clear(); }

  function close(p, status) { seen.delete(p.id); setPromptStatus(p.id, status); onChange(p.id); }

  // a claim left by another (dead) server process may or may not have been sent: from now on it is "not delivered"
  function adoptForeignClaim(p) {
    if (p.nativeDelivery?.state === 'dispatching' && p.nativeDelivery.owner !== owner) { setNativeDelivery(p.id, { ...p.nativeDelivery, state: 'uncertain' }); onChange(p.id); }
  }

  function reconcile(all) {
    for (const p of mirrored()) {
      const conv = all.get(p.native.cascadeId);
      const waits = Boolean(conv?.waiting?.some(w => sameWaiting(w, p.native)));
      // Availability is recorded whatever the delivery state, also while this server is sending an answer on the copy: then
      // nothing else is touched (the claim, the delivery state and how the copy ends belong to the send), so a send that ends
      // uncertain or fails before going out leaves the copy as unavailable as this list found it.
      if (ourDispatch(p)) {
        if (!conv) { if (p.native.availability !== 'missing') { setNativeAvailability(p.id, 'missing'); onChange(p.id); } }
        else if (waits) {
          see(p.id);
          if (p.native.availability === 'missing') { setNativeAvailability(p.id, 'ok'); onChange(p.id); }
          if (UNSURE.has(p.nativeFailure?.reason)) { setNativeFailure(p.id, null); onChange(p.id); }
        }
        continue;
      }
      adoptForeignClaim(p);
      touchPrompt(p.id);
      if (!conv) {
        // not in this list: no proof of anything (ruling P28). Unavailable until it comes back: no controls, no reminders.
        if (p.native.availability !== 'missing') { setNativeAvailability(p.id, 'missing'); onChange(p.id); }
        continue;
      }
      if (p.native.availability === 'missing') { setNativeAvailability(p.id, 'ok'); onChange(p.id); } // listed again
      if (!waits) {
        // answered in the app only if this process saw the step waiting with no outage since; otherwise it stopped waiting
        // without our knowing how (an outage, a restart): 'cancelled'
        close(p, ending(p));
        log(`antigravity: ${p.id} closed, the step no longer waits`);
        continue;
      }
      see(p.id);
      if (UNSURE.has(p.nativeFailure?.reason)) { setNativeFailure(p.id, null); onChange(p.id); } // the same step is back: answerable again
    }
  }

  // Plan reviews, see the header. Two parts, and neither is ever on the way of the questions and permissions:
  //   · reviewAvailability(): cheap, no await, part of the round (a conversation missing from a good list → unavailable, listed → ok)
  //   · the reads that confirm a reply: detached from the round (one run at a time, started after the mirroring), at most 2 reads and
  //     3 s in all per run; the rest waits for a later run (the cards looked at longest ago go first), so stalled reads cannot delay
  //     a mirrored question or the interface state file.
  function reviewAvailability(all) {
    for (const p of pendingPrompts().filter(isPlanReview)) {
      const here = all.has(p.review.cascadeId);
      if (!here && p.review.availability !== 'missing') { setReviewState(p.id, { availability: 'missing' }); onChange(p.id); } // away: unavailable, never answered (P28)
      else if (here && p.review.availability === 'missing') { setReviewState(p.id, { availability: 'ok' }); onChange(p.id); }
    }
  }
  const REVIEW_READS = 2, REVIEW_MS = 3000;
  const lookedAt = new Map();
  let reviewRun = null;
  const isStep = v => Number.isSafeInteger(v) && v >= 0;
  // a step's index: its own, else its place in the list read; a negative index of its own is not a step (null)
  const stepAt = (x, i, offset) => { const at = x?.metadata?.sourceTrajectoryStepInfo?.stepIndex; return Number.isSafeInteger(at) ? (at >= 0 ? at : null) : offset + i; };
  // Only the user's own message counts: a USER_INPUT step whose source is CORTEX_STEP_SOURCE_USER_EXPLICIT (the app also writes
  // USER_INPUT steps it injects itself, source CORTEX_STEP_SOURCE_SYSTEM_SDK)
  const userRepliedIn = (steps, from, offset) => steps.some((x, i) => { const at = stepAt(x, i, offset); return x?.type === 'CORTEX_STEP_TYPE_USER_INPUT' && x?.metadata?.source === 'CORTEX_STEP_SOURCE_USER_EXPLICIT' && isStep(at) && at >= from; });
  async function reconcileReviewReads(all) {
    const until = Date.now() + REVIEW_MS;
    let reads = 0;
    const cards = pendingPrompts().filter(isPlanReview).sort((x, y) => (lookedAt.get(x.id) || 0) - (lookedAt.get(y.id) || 0));
    for (const p0 of cards) {
      const conv = all.get(p0.review.cascadeId);
      if (!conv) continue;
      const r = getPrompt(p0.id)?.review || p0.review;
      const last = isStep(conv.lastUserInput) ? conv.lastUserInput : null;
      // Where the plan is in the conversation: its step (from the hook), the step found by looking for the write, or the state
      // noted when the card was made. Unknown stays unknown: no zero, no first poll as a baseline.
      const mark = reviewStep(r);
      let from = mark !== null ? mark + 1 : isStep(r.after) ? r.after : isStep(r.base) ? r.base + 1 : null;
      // lastUserInputStepIndex may point at an input the app injected itself, so a move of it only says where to look
      const cue = mark !== null ? mark : isStep(r.base) ? r.base : null;
      if (from !== null && cue !== null && last !== null && !(last > cue)) continue;
      const left = until - Date.now();
      if (reads >= REVIEW_READS || left < 100) continue; // later
      if (from === null && Date.now() - (lookedAt.get(p0.id) || 0) < 15_000) continue; // looking for the plan's step reads the whole conversation: not every run
      reads++; lookedAt.set(p0.id, Date.now());
      if (lookedAt.size > 5000) lookedAt.delete(lookedAt.keys().next().value);
      try {
        const offset = from !== null ? from : 0; // unknown: the whole conversation, to find the plan's own step
        const steps = await getSteps(r.cascadeId, { stepOffset: offset, timeoutMs: Math.min(2500, left) });
        // The card may have changed while the read was out: closed, replaced, asking from a later step (the same plan written
        // again), or unavailable (a good list without its conversation came meanwhile). What was read belongs to the card as it
        // was, so it is discarded then: an unavailable card is never answered by a read that started before (ruling P28).
        const cur = getPrompt(p0.id);
        if (!cur || cur.status !== 'pending' || !isPlanReview(cur) || cur.review.hash !== r.hash || reviewStep(cur.review) !== mark) continue;
        if (cur.review.availability === 'missing') continue;
        if (from === null) {
          const found = planStepOf(steps, r, offset);
          if (!isStep(found)) continue; // none, several of the same, or not a step index: the plan's step is not certain, the card stays open
          setReviewState(p0.id, { found });
          from = found + 1;
        }
        if (userRepliedIn(steps, from, offset)) { closeReview(p0.id); onChange(p0.id); log(`antigravity: ${p0.id} plan closed, the user replied in the app`); }
      } catch {} // looked at again in a later run
    }
  }
  function startReviewReads(all) {
    if (reviewRun || stopped) return;
    reviewRun = reconcileReviewReads(all).catch(() => {}).finally(() => { reviewRun = null; });
  }

  function unreachable() {
    outage(); // whatever happens to a step meanwhile is not seen
    for (const p of mirrored()) {
      if (ourDispatch(p)) continue;
      adoptForeignClaim(p);
      touchPrompt(p.id);
      if (!p.nativeDelivery && p.nativeFailure?.reason !== 'native_unreachable') { setNativeFailure(p.id, 'native_unreachable'); onChange(p.id); }
    }
  }

  // Command copies already made, every round (good or failed: presence is local): suspended while the rule says no ('app', or
  // 'away' with someone at the Mac or presence unknown), answerable again (the same copy) once it says yes. A copy this server is
  // sending an answer on is left to the send.
  async function presence(s, nobodyThere) {
    for (const p of mirrored()) {
      if (!liveCopy(p) || ourDispatch(p)) continue;
      const suspend = !(await copyAnswerable(p, s, nobodyThere));
      const cur = getPrompt(p.id);
      if (!cur || cur.status !== 'pending' || ourDispatch(cur) || nativeSuspended(cur) === suspend) continue;
      setNativeSuspended(p.id, suspend);
      if (suspend) { onChange(p.id); log(`antigravity: ${p.id} suspended, not answerable here now`); }
      else { onChange(p.id); if (promptsEnabled()) onCreated(getPrompt(p.id)); log(`antigravity: ${p.id} answerable again`); }
    }
  }

  async function mirror(all, mine, s, nobodyThere) {
    for (const [id, conv] of all) {
      if (!mine.has(id)) continue;
      for (const w of conv.waiting || []) {
        if (w.kind !== 'question' && w.kind !== 'permission') continue;
        const native = { tool: AGENT, cascadeId: id, trajectoryId: w.trajectoryId, stepIndex: w.stepIndex };
        const key = `${id}|${w.trajectoryId}|${w.stepIndex}`;
        if (made.has(key)) continue;
        if (w.kind === 'permission' && !(await permissionAnswerable(s, nobodyThere))) continue; // not mirrored now: looked at again next round
        if (made.has(key)) continue; // an await above: another look may have handled it meanwhile
        made.add(key);
        if (made.size > 5000) made.delete(made.values().next().value);
        if (allPrompts().some(p => sameStep(p, native))) continue;
        const cwd = launchDir(id) || '';
        const project = cwd ? projectForSession(AGENT, id, cwd) : 'misc';
        let p = null;
        if (w.kind === 'question') {
          const live = s.ask === 'parallel' && answerableQuestions(w.questions);
          const optionIds = w.questions.map(q => q.options.map(o => o.id));
          p = createPrompt({ tool: AGENT, kind: 'question', project, session: id, cwd, payload: questionPayload(w.questions), both: live, appOnly: !live, native: { ...native, optionIds }, trustedNative: true });
        } else {
          // the exact tool and the whole command: createPrompt makes it a reminder only if either would be cut for display
          p = createPrompt({ tool: AGENT, kind: 'permission', project, session: id, cwd, payload: { toolName: w.tool, description: w.description || '', input: w.command, suggestions: [] }, both: true, native, trustedNative: true });
        }
        if (p) { see(p.id); log(`antigravity: ${p.id} mirrored`); onCreated(p); }
      }
    }
  }

  async function round() {
    // The settings are read where they are used, after any await of this round (a mode saved while the overview call was out
    // counts at once); presence is read at most once per such read, and only when a command copy or step needs it ('away')
    let installed = false; try { installed = fs.statSync(antigravityRoot()).isDirectory(); } catch {}
    if (!installed) {
      waitingConversations.clear();
      if (mirrored().length) { unreachable(); const { s, nobodyThere } = current(); await presence(s, nobodyThere); } // the folder went away (uninstalled, or another MYDASH_ANTIGRAVITY_DATA): copies say so
      return CADENCE.noHub;
    }
    const mine = trackedConversations();
    if (!mine.size && !integrated()) { waitingConversations.clear(); return CADENCE.noHub; } // not connected: leave Antigravity alone
    if (!hasHub()) {
      writeRpcState({ ok: false, reason: 'no_hub' });
      waitingConversations.clear();
      unreachable();
      const { s, nobodyThere } = current();
      await presence(s, nobodyThere);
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
      const { s, nobodyThere } = current(); // after the failed call
      await presence(s, nobodyThere);
      note(code);
      return CADENCE.idle;
    }
    writeRpcState({ ok: true, version: hub()?.lsVersion || '' });
    note('');
    let active = false;
    waitingConversations.clear();
    for (const [id, c] of all) {
      if (!mine.has(id)) continue;
      if (c.waiting?.length) waitingConversations.add(id);
      if (c.waiting?.length || c.status === 'busy' || c.status === 'canceling') active = true;
    }
    reconcile(all);
    reviewAvailability(all);
    const { s, nobodyThere } = current(); // after the overview
    await presence(s, nobodyThere);
    if (promptsEnabled()) await mirror(all, mine, s, nobodyThere);
    startReviewReads(all); // after the mirroring, and not waited for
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
    // a web send found the step gone in a good list (lib/antigravity-questions.mjs { source: 'native' }): how the copy ends
    ending,
    // a web answer's check or send failed on the interface (server.mjs): the same as an outage the watcher sees
    outage,
    start() { if (!stopped) return; stopped = false; schedule(0); },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
