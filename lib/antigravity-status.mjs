// Small shared pieces of the Antigravity question / permission bridge, light enough for the hook (bin/agent-ask.mjs) to load:
//   · the settings  config.prompts.antigravity = { ask, permissions, idleMinutes }
//   · the internal-interface state file  state/antigravity-rpc.json = { ok, at, version?, reason? }, written by the watcher in the
//     FolioPier server every round (lib/antigravity-watch.mjs) and read by the hook: only a fresh (≤ 15 s) ok:true counts as usable.
//     It never holds a token, a port, a conversation id or any conversation text.
//   · which tracked conversations have a step waiting for the user right now (the watcher fills it, the session list reads it;
//     both run in the server process)
//   · whether someone is at this Mac (the hook and, in 'away' mode, the watcher use the same rule)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { isConversationId } from './antigravity-store.mjs';

const home = () => path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash'));
export const rpcStateFile = () => path.join(home(), 'state', 'antigravity-rpc.json');

export const ASK_MODES = ['parallel', 'auto', 'web', 'app'];
export const PERMISSION_MODES = ['parallel', 'app', 'away'];
export const IDLE_MINUTES = [1, 2, 5, 10, 15, 30];
// Anything unknown or malformed is the default: { ask: 'parallel', permissions: 'parallel', idleMinutes: 5 }
export function promptSettings(prompts) {
  const a = prompts && typeof prompts === 'object' && prompts.antigravity && typeof prompts.antigravity === 'object' ? prompts.antigravity : {};
  return {
    ask: ASK_MODES.includes(a.ask) ? a.ask : 'parallel',
    permissions: PERMISSION_MODES.includes(a.permissions) ? a.permissions : 'parallel',
    idleMinutes: IDLE_MINUTES.includes(Number(a.idleMinutes)) ? Number(a.idleMinutes) : 5,
  };
}

// What a mirrored copy is bound to: one step of one conversation (lib/agent-adapters/native-settings.mjs)
const STEP_KEYS = ['cascadeId', 'trajectoryId', 'stepIndex'];
export const nativeBinding = {
  keys: STEP_KEYS,
  valid: n => isConversationId(n.cascadeId) && isConversationId(n.trajectoryId) && Number.isSafeInteger(n.stepIndex) && n.stepIndex >= 0,
  session: n => n.cascadeId,
};

const CODE = /^(no_hub|hub_changed|refused|timeout|bad_json|bad_request|http_\d{3})$/;
// Written atomically (temp file + rename). A failed write is swallowed: the hook then treats the interface as unusable.
export function writeRpcState({ ok, version, reason }) {
  const out = { ok: ok === true, at: new Date().toISOString() };
  if (ok === true && typeof version === 'string' && /^[\w.+-]{1,40}$/.test(version)) out.version = version;
  if (ok !== true) out.reason = CODE.test(String(reason)) ? String(reason) : 'refused';
  const file = rpcStateFile(), tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(out));
    fs.renameSync(tmp, file);
  } catch { try { fs.rmSync(tmp, { force: true }); } catch {} }
  return out;
}
export function readRpcState() {
  try {
    const j = JSON.parse(fs.readFileSync(rpcStateFile(), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch { return null; }
}
// Usable = written in the last 15 seconds (and not from the future) with ok: true. The watcher writes every 5 s when all is idle,
// after its call returns (up to 4 s): 15 s leaves room for one slow round and timer drift.
export function rpcUsable(state = readRpcState(), now = Date.now()) {
  const at = Date.parse(state?.at);
  return Boolean(state && state.ok === true && Number.isFinite(at) && now - at <= 15_000 && at - now <= 2_000);
}

// Idle time: macOS `ioreg -c IOHIDSystem` HIDIdleTime (nanoseconds). Not macOS, no ioreg, or a reading that cannot be parsed
// counts as "someone is at the Mac" (null), so an unknown never makes the agent wait and never sends a step to the phone.
// Test hooks (honoured only with MYDASH_TEST_HOOKS=1): MYDASH_TEST_IDLE_SECONDS replaces the reading (a number, or anything else
// for "cannot be read"); MYDASH_TEST_IDLE_FILE names a file holding that value, read each time (a running server's tests).
const IOREG = ['/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4']];
const IOREG_OPTS = { encoding: 'utf8', timeout: 2000, maxBuffer: 16 * 1024 * 1024 };
const testIdle = () => {
  if (process.env.MYDASH_TEST_HOOKS !== '1') return undefined;
  let raw = process.env.MYDASH_TEST_IDLE_SECONDS;
  if (process.env.MYDASH_TEST_IDLE_FILE) { try { raw = fs.readFileSync(process.env.MYDASH_TEST_IDLE_FILE, 'utf8'); } catch { raw = ''; } }
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return raw.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};
const parseIdle = out => { const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(out || ''); return m ? Number(m[1]) / 1e9 : null; };
// seconds since the last keyboard / mouse input, or null when it cannot be read (the hook: a short-lived process, so it may block)
export function idleSeconds() {
  const t = testIdle(); if (t !== undefined) return t;
  if (process.platform !== 'darwin') return null;
  try { return parseIdle(execFileSync(...IOREG, { ...IOREG_OPTS, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; }
}
// the same, without blocking (the watcher runs inside the server)
export function idleSecondsAsync() {
  const t = testIdle(); if (t !== undefined) return Promise.resolve(t);
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise(resolve => {
    try { execFile(...IOREG, IOREG_OPTS, (err, out) => resolve(err ? null : parseIdle(out))); } catch { resolve(null); }
  });
}
// nobody at this Mac for at least `minutes` (an unknown reading is "someone is there")
export const awayFor = (seconds, minutes) => seconds !== null && seconds >= minutes * 60;

// Conversation ids with a step waiting for the user, as of the watcher's last good round (empty when it could not tell)
export const waitingConversations = new Set();

// Limits of a request FolioPier shows for review: beyond them it is not mirrored (the watcher leaves an App-only reminder, the hook
// lets Antigravity ask). They match what the prompt store keeps (lib/prompts.mjs cleanPayload), so nothing shown is ever cut.
export const LIMITS = { questions: 8, question: 2000, options: 12, option: 300, command: 8000, tool: 120 };
// questions: [{ question, options: [{ label }], multi }]. Answers are keyed by question text and options by label, so both must be
// unique, non-empty strings within the limits.
export function answerableQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length || questions.length > LIMITS.questions) return false;
  if (new Set(questions.map(q => q?.question)).size !== questions.length) return false;
  return questions.every(q => q && typeof q.question === 'string' && q.question.trim() && q.question.length <= LIMITS.question
    && Array.isArray(q.options) && q.options.length <= LIMITS.options
    && q.options.every(o => o && typeof o.label === 'string' && o.label.trim() && o.label.length <= LIMITS.option)
    && new Set(q.options.map(o => o.label)).size === q.options.length);
}
