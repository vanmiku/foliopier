// Antigravity's internal interface: the Connect/JSON endpoint of its language_server on 127.0.0.1. With it we can read every
// conversation's status and the steps that wait for the user, answer a native question, approve or deny a native command, and
// send a message as the user (with images). It is not a public API: every failure comes back as an RpcError with a stable
// code, and callers fall back to the hooks (nothing in here retries or guesses).
//
// The hub file (<data root>/daemon/hub_*.json) holds { pid, httpPort, lsVersion, csrfToken }. The token is read in call() only,
// from the same one snapshot of the file that gives the port; it is set with req.setHeader() after the request is built (never in
// the options passed to http.request(), which NODE_DEBUG=net would print) and dropped. It is never returned, cached, logged,
// written, or part of any error. hub() never touches it.
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { liveHubFiles, isConversationId, antigravityRoot } from './antigravity-store.mjs';
import { t } from './i18n.mjs';

const SERVICE = '/exa.language_server_pb.LanguageServerService/';
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_RESPONSE = 64 * 1024 * 1024; // the list of every conversation can be big, but not this big

// code: 'no_hub' (no live hub file with a port and a token) | 'refused' (connection refused, reset or cut off mid-reply)
//     | 'http_<n>' (any status outside 2xx) | 'bad_json' (not a JSON object; also a reply over 64 MB) | 'timeout'
//     | 'bad_request' (a call refused before it was sent: bad ids, answers or body, or anything that could not be built)
//     | 'hub_changed' (a call pinned to one hub (opts.pin, a handle from an earlier call) found another one newest, that one gone,
//       or the same pid and port with another token: not sent)
// Only a fixed message and the code: no response body, no request headers, no cause, never the native error.
export class RpcError extends Error {
  constructor(code, message) { super(message || `Antigravity internal interface: ${code}`); this.code = code; }
  get name() { return 'RpcError'; }
}

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const validPort = p => Number.isInteger(p) && p > 0 && p < 65536;

// → { pid, httpPort, lsVersion } of the live hub file (liveHubFiles: newest first, pid alive) that has a usable port, or null.
// The token field is never read here.
export function hub() {
  for (const { file, pid } of liveHubFiles()) {
    const j = readJson(file);
    const httpPort = Number(j?.httpPort);
    if (validPort(httpPort)) return { pid, httpPort, lsVersion: typeof j?.lsVersion === 'string' ? j.lsVersion : '' };
  }
  return null;
}

// POST one method. Resolves to the parsed JSON object (an empty body is {}); rejects with an RpcError, whatever goes wrong.
export const call = (method, body, opts) => request(method, body, opts).then(r => r.out);

// Same, resolving { out, lsVersion } where lsVersion belongs to the very hub file the request went to
// opts.pin = the hub handle of an earlier call's result: only that very hub instance (same pid, port and token), and only while it
// is still the newest live one; otherwise 'hub_changed' and nothing is sent. A check and the answer that relies on it must reach
// the same instance. The handle shows only { pid, port }; the token's SHA-256 fingerprint stays in this module (a WeakMap keyed
// by the handle), in memory only: it is never returned, logged, written or part of an error.
const pinPrints = new WeakMap();
const printOf = token => crypto.createHash('sha256').update(token).digest('hex');
function pinHandle(pid, port, token) {
  const h = Object.freeze({ pid, port });
  pinPrints.set(h, printOf(token));
  return h;
}
function request(method, body, { timeoutMs = DEFAULT_TIMEOUT_MS, pin = null } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(method)) return reject(new RpcError('bad_request'));
    let settled = false, timer = null, req = null;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const fail = code => { done(reject, new RpcError(code)); try { req?.destroy(); } catch {} };
    try {
      // one snapshot of one live hub file gives both the destination and the token
      let port = 0, token = null, lsVersion = '', pid0 = 0;
      for (const { file, pid } of liveHubFiles()) {
        const j = readJson(file);
        if (Number(j?.pid) === pid && validPort(Number(j?.httpPort)) && typeof j?.csrfToken === 'string' && j.csrfToken) { port = Number(j.httpPort); token = j.csrfToken; lsVersion = typeof j.lsVersion === 'string' ? j.lsVersion : ''; pid0 = pid; break; }
      }
      if (pin && (!port || pid0 !== pin.pid || port !== pin.port || !pinPrints.has(pin) || pinPrints.get(pin) !== printOf(token))) return fail('hub_changed');
      if (!port) return fail('no_hub');
      const handle = pinHandle(pid0, port, token);
      const payload = Buffer.from(JSON.stringify(body ?? {}));
      req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: SERVICE + method, agent: false,
        headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'Content-Length': payload.length },
      }, res => {
        const chunks = []; let size = 0;
        res.on('data', c => {
          size += c.length;
          if (size > MAX_RESPONSE) { chunks.length = 0; return fail('bad_json'); }
          chunks.push(c);
        });
        res.on('error', () => fail('refused'));
        res.on('close', () => { if (!res.complete) fail('refused'); });
        res.on('end', () => {
          if (settled) return;
          const status = res.statusCode || 0;
          if (status < 200 || status > 299) return fail(`http_${status}`);
          const text = Buffer.concat(chunks).toString('utf8').trim();
          if (!text) return done(resolve, { out: {}, lsVersion, hub: handle });
          let out; try { out = JSON.parse(text); } catch { return fail('bad_json'); }
          if (!out || typeof out !== 'object' || Array.isArray(out)) return fail('bad_json');
          done(resolve, { out, lsVersion, hub: handle });
        });
      });
      req.on('error', e => fail(e?.code === 'ETIMEDOUT' ? 'timeout' : 'refused'));
      req.setHeader('x-codeium-csrf-token', token); // after construction: options passed to request() show up in NODE_DEBUG=net output
      token = null;
      timer = setTimeout(() => fail('timeout'), Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
      req.end(payload);
    } catch {
      // anything thrown while building the request (a token with a newline, a body that cannot be serialised, ...): a fixed
      // error, never the native one, and no half-built request left behind
      fail('bad_request');
    }
  });
}

// ---------- what is waiting for the user ----------

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');

const STEP_QUESTION = 'CORTEX_STEP_TYPE_ASK_QUESTION', STEP_PERMISSION = 'CORTEX_STEP_TYPE_GENERIC'; // the step types a waiting question / permission has

// A step that waits for the user → { trajectoryId, stepIndex, kind: 'question'|'permission'|'other', tool, questions?, command?, description? }
// questions: [{ question, options: [{ id, label }], multi }]; option ids stay strings exactly as the app sends them.
// The target is metadata.sourceTrajectoryStepInfo.{trajectoryId, stepIndex}; if the outer stepIndex is given and disagrees, or
// the trajectory id is not a canonical UUID, the step is 'other' (shown, but never answerable from here). A question needs
// string question / option ids / option texts throughout; a permission needs a GENERIC step with resource.action 'command' and a command text; any other step type is 'other'.
// Pure; never throws.
export function parseWaiting(step, stepIndex) {
  const md = isObj(step) && isObj(step.metadata) ? step.metadata : {};
  const info = isObj(md.sourceTrajectoryStepInfo) ? md.sourceTrajectoryStepInfo : {};
  const idx = Number.isInteger(info.stepIndex) && info.stepIndex >= 0 ? info.stepIndex : -1;
  const w = { trajectoryId: str(info.trajectoryId), stepIndex: idx, kind: 'other', tool: str(isObj(md.toolCall) ? md.toolCall.name : '') };
  try {
    if (idx < 0 || !isConversationId(w.trajectoryId)) return w;
    if (stepIndex !== undefined && stepIndex !== idx) return w; // two coordinates that disagree: do not guess
    const ri = isObj(step.requestedInteraction) ? step.requestedInteraction : null;
    const qs = ri?.askQuestion?.questions;
    if (step.type === STEP_QUESTION && Array.isArray(qs) && qs.length) {
      const questions = [];
      for (const q of qs) {
        if (!isObj(q) || typeof q.question !== 'string' || !Array.isArray(q.options) || (q.isMultiSelect !== undefined && typeof q.isMultiSelect !== 'boolean')) return w;
        const options = [];
        for (const o of q.options) {
          if (!isObj(o) || typeof o.id !== 'string' || !o.id || typeof o.text !== 'string') return w;
          options.push({ id: o.id, label: o.text });
        }
        questions.push({ question: q.question, options, multi: q.isMultiSelect === true });
      }
      return { ...w, kind: 'question', questions };
    }
    const perm = ri?.permission;
    if (step.type === STEP_PERMISSION && isObj(perm) && isObj(perm.resource) && perm.resource.action === 'command' && typeof perm.resource.target === 'string' && perm.resource.target) {
      return { ...w, kind: 'permission', command: perm.resource.target, description: str(perm.actionDescription) };
    }
  } catch {}
  return w;
}

const iso = raw => { const ms = Date.parse(String(raw || '')); return Number.isNaN(ms) ? null : new Date(ms).toISOString(); };
const STATUS = new Map([['CASCADE_RUN_STATUS_IDLE', 'idle'], ['CASCADE_RUN_STATUS_RUNNING', 'busy'], ['CASCADE_RUN_STATUS_BUSY', 'busy'], ['CASCADE_RUN_STATUS_CANCELING', 'canceling']]);

// Every conversation the app knows → Map(id → { status: 'idle'|'busy'|'canceling'|'unknown', title, stepCount, lastUserInput, updated, waiting }).
// A status we do not know is 'unknown', never 'idle'. Ids that are not canonical lower-case UUIDs are not conversations here.
export const overview = async () => (await overviewPinned()).all;
// Same, plus a handle on the hub instance that answered (shows { pid, port }; never the token), to pin an answer to it: { all, hub }
export async function overviewPinned() {
  const { out: res, hub: at } = await request('GetAllCascadeTrajectories', {});
  const all = res.trajectorySummaries;
  if (!isObj(all)) throw new RpcError('bad_json');
  const out = new Map();
  for (const [id, s] of Object.entries(all)) {
    if (!isConversationId(id) || !isObj(s)) continue;
    const waiting = (Array.isArray(s.waitingSteps) ? s.waitingSteps : []).map(ws => parseWaiting(ws?.step, ws?.stepIndex));
    out.set(id, {
      status: STATUS.get(s.status) || 'unknown',
      title: str(s.annotations?.title) || str(s.summary),
      stepCount: Number(s.stepCount) || 0,
      // the step count only when the app reported a real one (stepCount above turns an absent one into 0): unknown stays unknown
      stepTotal: Number.isSafeInteger(s.stepCount) && s.stepCount >= 0 ? s.stepCount : null,
      // the step index of the user's latest message (a plan review closes when it moves past the plan's step); null when not reported
      lastUserInput: Number.isSafeInteger(s.lastUserInputStepIndex) && s.lastUserInputStepIndex >= 0 ? s.lastUserInputStepIndex : null,
      updated: iso(s.lastModifiedTime),
      waiting,
    });
  }
  return { all: out, hub: at };
}

// ---------- answering ----------

const bad = () => new RpcError('bad_request');
function target(cascadeId, w, kind) {
  if (!isConversationId(cascadeId)) throw bad();
  if (!isObj(w) || w.kind !== kind || !isConversationId(w.trajectoryId) || !Number.isInteger(w.stepIndex) || w.stepIndex < 0) throw bad();
  return { cascadeId, interaction: { trajectoryId: w.trajectoryId, stepIndex: w.stepIndex } };
}

// answers line up with w.questions: { optionIds: string[] } | { text } | { skipped: true }. An answer that would be empty is
// refused here, because the app would take it silently as an empty answer.
export async function answerQuestion(cascadeId, w, answers, opts) {
  const body = target(cascadeId, w, 'question');
  if (!Array.isArray(w.questions) || !Array.isArray(answers) || answers.length !== w.questions.length) throw bad();
  const responses = w.questions.map((q, i) => {
    const a = answers[i];
    if (!isObj(a) || typeof q?.question !== 'string') throw bad();
    if (a.skipped === true) return { question: q.question, skipped: true };
    if (Array.isArray(a.optionIds)) {
      const known = new Set((q.options || []).map(o => o.id));
      if (!a.optionIds.length || a.optionIds.some(id => typeof id !== 'string' || !known.has(id))) throw bad();
      if (a.optionIds.length > 1 && !q.multi) throw bad();
      return { question: q.question, selectedOptionIds: [...a.optionIds] };
    }
    if (typeof a.text === 'string' && a.text.trim()) return { question: q.question, writeInResponse: a.text };
    throw bad();
  });
  body.interaction.askQuestion = { responses };
  await call('HandleCascadeUserInteraction', body, opts);
}

// Dismiss the whole question step (the model gets "user cancelled ask_question" and carries on)
export async function cancelQuestion(cascadeId, w, opts) {
  const body = target(cascadeId, w, 'question');
  body.interaction.askQuestion = { cancelled: true };
  await call('HandleCascadeUserInteraction', body, opts);
}

// allow → once; deny → with the user's own words as the alternative instruction when there are any
export async function approve(cascadeId, w, { allow, reason = '' } = {}, opts) {
  const body = target(cascadeId, w, 'permission');
  if (typeof allow !== 'boolean') throw bad();
  if (allow) body.interaction.permission = { allow: true, scope: 'PERMISSION_SCOPE_ONCE' };
  else {
    body.interaction.permission = { allow: false };
    if (typeof reason === 'string' && reason.trim()) body.interaction.permission.userDenyInstruction = reason;
  }
  await call('HandleCascadeUserInteraction', body, opts);
}

// ---------- sending ----------

// Shows up in the conversation as the user's own message. images: [{ mimeType, data: Buffer }] → media[].inlineData (base64).
export async function sendUserMessage(cascadeId, { text = '', images = [] } = {}, opts) {
  if (!isConversationId(cascadeId)) throw bad();
  if (typeof text !== 'string' || !Array.isArray(images)) throw bad();
  const media = images.map(im => {
    if (!isObj(im) || typeof im.mimeType !== 'string' || !/^image\/[A-Za-z0-9.+-]+$/.test(im.mimeType) || !(im.data instanceof Uint8Array) || !im.data.length) throw bad();
    return { mimeType: im.mimeType, inlineData: Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength).toString('base64') };
  });
  if (!text.trim() && !media.length) throw bad();
  const body = { cascadeId, items: [{ text }] };
  if (media.length) body.media = media;
  await call('SendUserCascadeMessage', body, opts);
}

// ---------- reading a conversation's steps ----------

// The steps of one conversation, as the app has them (the raw step objects): the live source of what was said and how a turn ended.
// opts.stepOffset: only the steps from that index on (the app honours exactly this field name and silently ignores any other, so
// nothing else is sent). Nothing here is stored or logged; callers keep only what they need.
export async function getSteps(cascadeId, { stepOffset = 0, ...opts } = {}) {
  if (!isConversationId(cascadeId) || !Number.isSafeInteger(stepOffset) || stepOffset < 0) throw bad();
  const out = await call('GetCascadeTrajectorySteps', stepOffset ? { cascadeId, stepOffset } : { cascadeId }, opts);
  if (!Array.isArray(out.steps)) throw new RpcError('bad_json');
  return out.steps;
}

// Can we reach it right now? → { ok: true, version } | { ok: false, reason: RpcError code }
export async function health() {
  try { const r = await request('GetAllCascadeTrajectories', {}); return { ok: true, version: r.lsVersion }; }
  catch (e) { return { ok: false, reason: e instanceof RpcError ? e.code : 'refused' }; }
}

// A short human phrase for an RpcError code (the code itself is for programs)
export function reasonText(code) {
  const c = String(code);
  if (c === 'no_hub') return t('Antigravity is not running');
  if (c === 'hub_changed') return t('Antigravity restarted meanwhile');
  if (c === 'refused') return t('the connection was refused or cut off');
  if (c === 'timeout') return t('no answer in time');
  if (c === 'bad_json') return t('an unexpected reply');
  if (c === 'bad_request') return t('the request could not be built');
  const m = /^http_(\d+)$/.exec(c);
  return m ? t('HTTP status {n}', { n: m[1] }) : t('an unknown problem');
}

// The doctor line: only when Antigravity is installed (its data folder exists). Never anything token-like, and never the port.
export async function doctorCheck() {
  try { if (!fs.statSync(antigravityRoot()).isDirectory()) return null; } catch { return null; }
  const h = await health();
  return h.ok
    ? { id: 'antigravity-rpc', ok: true, level: 'optional', detail: t('Antigravity internal interface: connected (version {v})', { v: h.version || '?' }) }
    : { id: 'antigravity-rpc', ok: false, level: 'optional', detail: t('Antigravity internal interface: not reachable ({reason}), questions and approvals use the hooks', { reason: reasonText(h.reason) }), fix: t('Open Antigravity') };
}
