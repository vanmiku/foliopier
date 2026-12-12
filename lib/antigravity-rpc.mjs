// Antigravity's internal interface: the Connect/JSON endpoint of its language_server on 127.0.0.1. With it we can read every
// conversation's status and the steps that wait for the user, answer a native question, approve or deny a native command, and
// send a message as the user (with images). It is not a public API: every failure comes back as an RpcError with a stable
// code, and callers fall back to the hooks (nothing in here retries or guesses).
//
// The hub file (<data root>/daemon/hub_*.json) holds { pid, httpPort, lsVersion, csrfToken }. The token is read in call() only,
// put in the request header and dropped: it is never returned, cached, logged, written, or part of any error.
import fs from 'node:fs';
import http from 'node:http';
import { liveHubFiles, isConversationId, antigravityRoot } from './antigravity-store.mjs';
import { t } from './i18n.mjs';

const SERVICE = '/exa.language_server_pb.LanguageServerService/';
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_RESPONSE = 64 * 1024 * 1024; // the list of every conversation can be big, but not this big

// code: 'no_hub' | 'refused' | 'http_<n>' | 'bad_json' | 'timeout' | 'bad_request' (a call we refused to build)
// Only a fixed message and the code: no response body, no request headers, no cause.
export class RpcError extends Error {
  constructor(code, message) { super(message || `Antigravity internal interface: ${code}`); this.code = code; }
  get name() { return 'RpcError'; }
}

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const validPort = p => Number.isInteger(p) && p > 0 && p < 65536;

// The live hub file (see liveHubFiles: newest first, pid alive) that also has a usable port. { file, pid, httpPort, lsVersion }
// The token is not part of it.
function pickHub() {
  for (const { file, pid } of liveHubFiles()) {
    const j = readJson(file);
    const httpPort = Number(j?.httpPort);
    if (validPort(httpPort) && typeof j?.csrfToken === 'string' && j.csrfToken) {
      return { file, pid, httpPort, lsVersion: typeof j.lsVersion === 'string' ? j.lsVersion : '' };
    }
  }
  return null;
}

// → { pid, httpPort, lsVersion } or null. Never the token.
export function hub() {
  const h = pickHub();
  return h ? { pid: h.pid, httpPort: h.httpPort, lsVersion: h.lsVersion } : null;
}

// POST one method. Resolves to the parsed JSON object (an empty body is {}); rejects with an RpcError.
export function call(method, body, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(method)) return reject(new RpcError('bad_request'));
    const h = pickHub();
    if (!h) return reject(new RpcError('no_hub'));
    let token = readJson(h.file)?.csrfToken; // the only place the token is read
    if (typeof token !== 'string' || !token) return reject(new RpcError('no_hub'));
    const payload = Buffer.from(JSON.stringify(body ?? {}));
    let settled = false, timer = null, req = null;
    const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
    const fail = code => { done(reject, new RpcError(code)); try { req?.destroy(); } catch {} };
    req = http.request({
      host: '127.0.0.1', port: h.httpPort, method: 'POST', path: SERVICE + method, agent: false,
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-codeium-csrf-token': token, 'Content-Length': payload.length },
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
        if (!text) return done(resolve, {});
        let out; try { out = JSON.parse(text); } catch { return fail('bad_json'); }
        if (!out || typeof out !== 'object' || Array.isArray(out)) return fail('bad_json');
        done(resolve, out);
      });
    });
    token = null; // dropped as soon as the header is built
    timer = setTimeout(() => fail('timeout'), Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    req.on('error', e => fail(e?.code === 'ETIMEDOUT' ? 'timeout' : 'refused'));
    req.end(payload);
  });
}

// ---------- what is waiting for the user ----------

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const str = v => (typeof v === 'string' ? v : '');

// A step that waits for the user → { trajectoryId, stepIndex, kind: 'question'|'permission'|'other', tool, questions?, command?, description? }
// questions: [{ question, options: [{ id, label }], multi }]; option ids stay strings exactly as the app sends them.
// Pure; never throws (anything it cannot read is kind 'other').
export function parseWaiting(step, stepIndex) {
  const info = isObj(step) && isObj(step.metadata) && isObj(step.metadata.sourceTrajectoryStepInfo) ? step.metadata.sourceTrajectoryStepInfo : {};
  const idx = Number.isInteger(stepIndex) ? stepIndex : Number.isInteger(info.stepIndex) ? info.stepIndex : -1;
  const w = { trajectoryId: str(info.trajectoryId), stepIndex: idx, kind: 'other', tool: str(isObj(step) && isObj(step.metadata) && isObj(step.metadata.toolCall) ? step.metadata.toolCall.name : '') };
  try {
    const ri = isObj(step) && isObj(step.requestedInteraction) ? step.requestedInteraction : null;
    const qs = ri?.askQuestion?.questions;
    if (step?.type === 'CORTEX_STEP_TYPE_ASK_QUESTION' && Array.isArray(qs) && qs.length) {
      const questions = [];
      for (const q of qs) {
        if (!isObj(q) || typeof q.question !== 'string') return w;
        const options = (Array.isArray(q.options) ? q.options : []).filter(o => isObj(o) && o.id !== undefined && o.id !== null && o.id !== '')
          .map(o => ({ id: String(o.id), label: str(o.text) }));
        questions.push({ question: q.question, options, multi: q.isMultiSelect === true });
      }
      return { ...w, kind: 'question', questions };
    }
    const perm = ri?.permission;
    if (isObj(perm) && isObj(perm.resource)) {
      return { ...w, kind: 'permission', command: str(perm.resource.target), description: str(perm.actionDescription) };
    }
  } catch {}
  return w;
}

const iso = raw => { const ms = Date.parse(String(raw || '')); return Number.isNaN(ms) ? null : new Date(ms).toISOString(); };
const STATUS = { CASCADE_RUN_STATUS_IDLE: 'idle', CASCADE_RUN_STATUS_RUNNING: 'busy', CASCADE_RUN_STATUS_BUSY: 'busy', CASCADE_RUN_STATUS_CANCELING: 'canceling' };

// Every conversation the app knows → Map(id → { status: 'idle'|'busy'|'canceling'|'unknown', title, stepCount, updated, waiting }).
// A status we do not know is 'unknown', never 'idle'. Ids that are not canonical lower-case UUIDs are not conversations here.
export async function overview() {
  const res = await call('GetAllCascadeTrajectories', {});
  const all = res.trajectorySummaries;
  if (!isObj(all)) throw new RpcError('bad_json');
  const out = new Map();
  for (const [id, s] of Object.entries(all)) {
    if (!isConversationId(id) || !isObj(s)) continue;
    const waiting = (Array.isArray(s.waitingSteps) ? s.waitingSteps : []).map(ws => parseWaiting(ws?.step, ws?.stepIndex)).filter(w => w.kind !== 'other' || w.trajectoryId);
    out.set(id, {
      status: STATUS[s.status] || 'unknown',
      title: str(s.annotations?.title) || str(s.summary),
      stepCount: Number(s.stepCount) || 0,
      updated: iso(s.lastModifiedTime),
      waiting,
    });
  }
  return out;
}

// ---------- answering ----------

const bad = () => new RpcError('bad_request');
function target(cascadeId, w, kind) {
  if (!isConversationId(cascadeId)) throw bad();
  if (!isObj(w) || w.kind !== kind || typeof w.trajectoryId !== 'string' || !w.trajectoryId || !Number.isInteger(w.stepIndex) || w.stepIndex < 0) throw bad();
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

// Can we reach it right now? → { ok: true, version } | { ok: false, reason: RpcError code }
export async function health() {
  const h = hub();
  if (!h) return { ok: false, reason: 'no_hub' };
  try { await call('GetAllCascadeTrajectories', {}); return { ok: true, version: h.lsVersion }; }
  catch (e) { return { ok: false, reason: e instanceof RpcError ? e.code : 'refused' }; }
}

// The doctor line: only when Antigravity is installed (its data folder exists). Never anything token-like, and never the port.
export async function doctorCheck() {
  try { if (!fs.statSync(antigravityRoot()).isDirectory()) return null; } catch { return null; }
  const h = await health();
  return h.ok
    ? { id: 'antigravity-rpc', ok: true, level: 'optional', detail: t('Antigravity internal interface: connected (version {v})', { v: h.version || '?' }) }
    : { id: 'antigravity-rpc', ok: false, level: 'optional', detail: t('Antigravity internal interface: not reachable ({reason}), questions and approvals use the hooks', { reason: h.reason }), fix: t('Open Antigravity') };
}
