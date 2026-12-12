// Antigravity's PreToolUse hook (bin/agent-ask.mjs antigravity; matcher ask_question | run_command | write_file | edit_file):
// only the fallback. While FolioPier's watcher reaches Antigravity's internal interface (state/antigravity-rpc.json written in
// the last 15 s with ok: true) and the mode is 'parallel', the hook does nothing: Antigravity asks in its window, FolioPier
// mirrors it (lib/antigravity-watch.mjs). Otherwise (config.prompts.antigravity; 'parallel' falls back to 'auto' for questions
// and to 'app' for permissions when the interface is not usable):
//   questions  auto: someone is at the Mac (idle < idleMinutes) → let Antigravity ask, leave a reminder here; nobody → hold
//              web: always hold · app: never hold, leave a reminder
//   commands   away: nobody at the Mac → hold run_command / write_file / edit_file until answered here (only when the interface is
//              not usable: when it is, the app asks and the watcher mirrors the command step while nobody is at the Mac)
//              · app / parallel: never hold
//   holding:   the question goes to FolioPier and the hook waits; the whole hold, from the hook start to the end of the cancel,
//              stays within 580 s (Antigravity's limit is 600: HOLD_BUDGET_MS, holdBudget). A question answered
//              here → {"decision":"deny","reason":"<the user's answers>"}; a command allowed → nothing; denied →
//              {"decision":"deny","reason":…}; no answer in time, handed back, FolioPier gone → nothing.
// Reminders are only left here when the interface is not usable (otherwise the watcher makes them, bound to the exact step).
// A small detached keeper (agent-ask.mjs antigravity-remind) keeps such a reminder alive and closes it when the conversation's
// turn ends, when the interface is back (the watcher takes over), or after a day.
//
// Plan reviews: a write_file whose ArtifactMetadata.RequestFeedback is true and whose Path is a .md file inside this conversation's
// own brain/<id>/ folder (no .., no link anywhere from brain down) is the plan of a planning-mode conversation, which the
// user approves or changes in Antigravity. The hook leaves one app-only plan card in FolioPier (the plan text, the summary as its
// subtitle, a reminder to answer in the app) with one short call; a write that asks for feedback is never held for approval (not even
// in 'away' mode, whether or not it checks out), never denied, and prints nothing, whatever happens. FolioPier never answers a
// plan; the watcher closes the card when the user replies (lib/antigravity-watch.mjs). Only conversations FolioPier tracks (a hook
// state file) get a card, and the server checks the same rules again (lib/antigravity-plans.mjs). Plan text is never logged.
//
// Antigravity denies the tool call for `{}` or any other output, so stdout gets exactly one of the two deny objects above or
// nothing at all: every other path, every error, every unknown input is 0 bytes and exit code 0 (fail open, as Antigravity does).
// Nothing is logged.
//
// Idle time: lib/antigravity-status.mjs idleSeconds (an unknown reading counts as "someone is at the Mac").
// Test hooks (honoured only with MYDASH_TEST_HOOKS=1): MYDASH_TEST_IDLE_SECONDS replaces the reading (a number, or anything else
// for "cannot be read"); MYDASH_TEST_ASK_WAIT_MS shortens the wait of a hold (the cancel keeps its own few seconds).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isConversationId } from './antigravity-store.mjs';
import { PLAN_LIMIT, wantsFeedback, isPlanWrite, planHash, planFile, trackedConversation } from './antigravity-plans.mjs';
import { promptSettings, readRpcState, rpcUsable, answerableQuestions, LIMITS, idleSeconds, awayFor } from './antigravity-status.mjs';

export { idleSeconds };
const AGENT = 'antigravity';
const COMMANDS = ['run_command', 'write_file', 'edit_file'];
const testHooks = () => process.env.MYDASH_TEST_HOOKS === '1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Every timeout handed to AbortSignal.timeout / setTimeout goes through ms(): a non-negative whole number of milliseconds.
// AbortSignal.timeout throws ERR_OUT_OF_RANGE for a fraction, and a throw there would lose a late answer or the cancel.
const ms = x => (Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
// When the hook process started (the hold budget is measured from here, not from when the hold begins); timeOrigin has a
// fractional part, so it is floored
const STARTED = Math.floor(performance.timeOrigin);

// The hold budget. Antigravity lets a hook run 600 s, then carries on without it (an answer given after that is lost). Everything a
// hold does, from the hook start (the idle reading, the create POST) to the end of the cancel POST, fits in HOLD_BUDGET_MS; the
// wait for the answer ends CANCEL_MS before that, so the cancel has its own few seconds.
export const HOLD_BUDGET_MS = 580_000;
export const CANCEL_MS = 5_000;
export function holdBudget(start, { budget = HOLD_BUDGET_MS, cancel = CANCEL_MS } = {}) {
  const end = Math.floor(start) + ms(budget), waitUntil = end - ms(cancel);
  return {
    end, waitUntil,
    // one long poll may last this long (at most 40 s, never past waitUntil)
    pollMs: now => ms(Math.min(40_000, waitUntil - now)),
    // the cancel may take this long (its share, never past the end)
    cancelMs: now => ms(Math.min(cancel, end - now)),
  };
}
const nobodyThere = minutes => awayFor(idleSeconds(), minutes);

function setup() {
  const home = path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash'));
  let cfg = null; try { cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')); } catch (e) { cfg = e?.code === 'ENOENT' ? {} : null; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const base = `http://127.0.0.1:${process.env.MYDASH_PORT || cfg.port || 4870}`;
  const post = (p, b, limit = 5000) => { try { return fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify(b), signal: AbortSignal.timeout(ms(limit)) })
    .then(r => (r.ok ? r.json() : null)).catch(() => null); } catch { return Promise.resolve(null); } };
  return { home, cfg, base, post };
}

// ask_question's arguments → FolioPier's question payload, or null when FolioPier could not show and answer it completely (the same
// limits as the watcher: lib/antigravity-status.mjs answerableQuestions). Then the hook does not hold: Antigravity asks itself.
function questionsOf(args) {
  const qs = Array.isArray(args?.questions) ? args.questions : null;
  if (!qs || !qs.length) return null;
  const out = [];
  for (const q of qs) {
    if (!q || typeof q !== 'object' || Array.isArray(q) || typeof q.question !== 'string') return null;
    if (q.options !== undefined && !Array.isArray(q.options)) return null;
    // snake_case is what Antigravity sends; camelCase is accepted too. Either one true makes it multi-select; any other type is refused.
    if ((q.is_multi_select !== undefined && typeof q.is_multi_select !== 'boolean') || (q.isMultiSelect !== undefined && typeof q.isMultiSelect !== 'boolean')) return null;
    const options = [];
    for (const o of q.options || []) {
      const label = typeof o === 'string' ? o : o && typeof o === 'object' && typeof o.text === 'string' ? o.text : null;
      if (label === null) return null; // an option shape we do not know
      options.push({ label });
    }
    out.push({ question: q.question, options, multi: q.is_multi_select === true || q.isMultiSelect === true });
  }
  if (!answerableQuestions(out)) return null;
  return { questions: out.map(q => ({ question: q.question, header: '', multiSelect: q.multi, options: q.options.map(o => ({ label: o.label, description: '' })) })) };
}

// A plan write: leave the card (the same checks as the server's: lib/antigravity-plans.mjs). Posting failures change nothing.
async function planReview(env, input, args, conversationId, cwd) {
  if (!isPlanWrite(args) || typeof args.Content !== 'string' || !args.Content.trim()) return;
  if (!trackedConversation(conversationId, env.home)) return;
  const file = planFile(args.Path, conversationId);
  if (!file) return;
  const stepIndex = Number.isSafeInteger(input.stepIdx) && input.stepIdx >= 0 ? input.stepIdx : null;
  const md = args.ArtifactMetadata;
  await env.post('/api/prompts', { tool: AGENT, kind: 'plan', session: conversationId, cwd, appOnly: true,
    payload: { plan: args.Content.slice(0, PLAN_LIMIT + 1) }, subtitle: typeof md.Summary === 'string' ? md.Summary.slice(0, 300) : '',
    review: { cascadeId: conversationId, path: file, hash: planHash(args.Content), stepIndex } }, 3000);
}

const say = obj => new Promise(resolve => process.stdout.write(JSON.stringify(obj), resolve));

// Post the prompt, then wait for it (the whole hold within the budget from the hook start). → the answer, or null (anything else:
// nothing to say)
async function hold(env, request) {
  const testWait = testHooks() && Number(process.env.MYDASH_TEST_ASK_WAIT_MS) > 0 ? Number(process.env.MYDASH_TEST_ASK_WAIT_MS) : 0;
  const b = testWait ? holdBudget(Date.now(), { budget: testWait + CANCEL_MS }) : holdBudget(STARTED);
  const created = await env.post('/api/prompts', request, Math.max(1, Math.min(5000, b.waitUntil - Date.now())));
  if (!created?.id) return null;
  const id = created.id;
  let stopping = false;
  // the cancel, within what is left of the budget (also when Antigravity stops the hook)
  const cancel = () => { const limit = b.cancelMs(Date.now()); return limit > 0 ? env.post(`/api/prompts/${id}/cancel`, {}, limit) : null; };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, async () => { if (stopping) return; stopping = true; await cancel(); process.exit(0); });
  let fails = 0;
  while (Date.now() < b.waitUntil) {
    let r = null;
    const poll = b.pollMs(Date.now());
    if (poll <= 0) break;
    try {
      const res = await fetch(`${env.base}/api/prompts/${id}/wait`, { signal: AbortSignal.timeout(ms(poll)) });
      r = res.ok ? await res.json() : null;
    } catch {}
    if (!r) { if (++fails > 40) return null; await sleep(ms(Math.min(3000, b.pollMs(Date.now())))); continue; }
    fails = 0;
    if (r.status === 'pending') continue;
    return r.status === 'answered' && r.answer ? r.answer : null; // handed back / cancelled: Antigravity asks
  }
  await cancel(); // time is up: Antigravity asks in its own window
  return null;
}

function leaveReminder(env, request, conversationId) {
  return env.post('/api/prompts', { ...request, appOnly: true }).then(created => {
    if (!created?.id) return;
    try {
      const keeper = spawn(process.execPath, [process.argv[1], 'antigravity-remind'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      keeper.on('error', () => {});
      keeper.stdin.on('error', () => {});
      keeper.stdin.end(JSON.stringify({ id: created.id, conversationId, since: Date.now() }));
      keeper.unref();
    } catch {}
  });
}

export async function antigravityHook(mode) {
  const quiet = () => process.exit(0);
  process.on('uncaughtException', quiet);
  process.on('unhandledRejection', quiet);
  if (mode === 'antigravity-remind') return keepReminder();
  let input; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.hookEventName !== 'PreToolUse') return;
  const conversationId = input.conversationId;
  if (!isConversationId(conversationId)) return;
  const name = typeof input.toolCall?.name === 'string' ? input.toolCall.name : '';
  if (name !== 'ask_question' && !COMMANDS.includes(name)) return;
  const env = setup();
  if (!env || env.cfg.prompts?.enabled === false) return;
  const s = promptSettings(env.cfg.prompts);
  const usable = rpcUsable(readRpcState());
  // the tool's arguments must be a JSON object (or a string holding one); anything else: say nothing, Antigravity carries on
  let args = input.toolCall.args;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return; } }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return;
  const ws = Array.isArray(input.workspacePaths) ? input.workspacePaths.find(x => typeof x === 'string' && x.trim()) : '';
  const cwd = ws || (typeof input.cwd === 'string' ? input.cwd : '');

  // A write that asks for feedback is a plan handed over for review: a card here if it checks out, and in every case (recognised,
  // rejected, tracking unreadable, away mode) never a hold and never any output
  if (name === 'write_file' && wantsFeedback(args)) { try { await planReview(env, input, args, conversationId, cwd); } catch {} return; }

  if (name === 'ask_question') {
    let ask = s.ask;
    if (ask === 'parallel') { if (usable) return; ask = 'auto'; }
    if (ask === 'auto') ask = nobodyThere(s.idleMinutes) ? 'web' : 'app';
    const payload = questionsOf(args);
    if (!payload) return;
    const request = { tool: AGENT, kind: 'question', session: conversationId, cwd, payload };
    if (ask === 'app') { if (!usable) await leaveReminder(env, request, conversationId); return; }
    const answer = await hold(env, request);
    if (!answer?.answers) return;
    const lines = payload.questions.map(q => { const v = answer.answers[q.question]; return `- ${q.question}: ${Array.isArray(v) ? v.join(', ') : String(v ?? '')}`; });
    await say({ decision: 'deny', reason: `The user already answered this in FolioPier AI, so Antigravity did not show the question. Their answers:\n${lines.join('\n')}\nTreat these as the user's answers to ask_question and carry on. Do not ask them again.` });
    return;
  }

  // run_command / write_file / edit_file. Away mode holds them only when the interface is unreachable (ruling P36): when it is
  // reachable the app asks, and the watcher shows the command step here too while nobody is at the Mac (lib/antigravity-watch.mjs)
  if (s.permissions !== 'away' || usable || !nobodyThere(s.idleMinutes)) return;
  // what is to be approved must be there: the command for run_command, the file for write_file / edit_file (Path, or TargetFile /
  // AbsolutePath, whose names are not verified for edit_file). Without it nothing is held: Antigravity asks itself.
  const command = typeof args.CommandLine === 'string' && args.CommandLine.trim() ? args.CommandLine : '';
  const file = ['Path', 'TargetFile', 'AbsolutePath'].map(k => args[k]).find(v => typeof v === 'string' && v.trim());
  if (name === 'run_command' ? !command : !file) return;
  const input2 = name === 'run_command' ? command : JSON.stringify(args, null, 2);
  if (input2.length > LIMITS.command) return; // could not be shown whole for review: Antigravity asks itself
  const answer = await hold(env, { tool: AGENT, kind: 'permission', session: conversationId, cwd, payload: { toolName: name, description: '', input: input2, suggestions: [] } });
  if (answer?.decision !== 'deny') return; // allowed (once) or no answer: Antigravity carries on as it would have
  await say({ decision: 'deny', reason: `The user denied this in FolioPier AI.${answer.message ? ` Their note: ${answer.message}` : ''}` });
}

// The detached keeper of a reminder: answers the server's "still waiting?" polls, and closes the reminder when the conversation's
// turn has ended (our state hook wrote idle after the reminder was made), when the interface is usable again (the watcher then
// shows the step itself), after a day, or when FolioPier has been unreachable for about two minutes.
async function keepReminder() {
  let job; try { job = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const env = setup();
  if (!env || typeof job?.id !== 'string' || !/^p[0-9a-f]{10}$/.test(job.id) || !isConversationId(job.conversationId)) return;
  const since = Number(job.since) || Date.now(), t0 = Date.now();
  const stateFile = path.join(env.home, 'state', 'agents', `${job.conversationId}.json`);
  const turnEnded = () => { try { const h = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return h?.state === 'idle' && Date.parse(h.at) > since; } catch { return false; } };
  const close = async reason => { await env.post(`/api/prompts/${job.id}/cancel`, reason ? { reason } : {}); process.exit(0); };
  setInterval(() => {
    if (!fs.existsSync(env.home)) process.exit(0); // the FolioPier home is gone (uninstalled)
    if (turnEnded()) close('terminal');
    else if (rpcUsable(readRpcState()) || Date.now() - t0 > 86_400_000) close('');
  }, 2000);
  for (let fails = 0; ;) {
    let r = null;
    try { const res = await fetch(`${env.base}/api/prompts/${job.id}/wait`, { signal: AbortSignal.timeout(40_000) }); r = res.ok ? await res.json() : null; } catch {}
    if (r && r.status !== 'pending') process.exit(0);
    if (!r) { if (++fails > 40) process.exit(0); await sleep(3000); } else fails = 0;
  }
}
