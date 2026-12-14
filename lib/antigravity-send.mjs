// Sending a message (with images) into an Antigravity conversation as the user: the document page's Ask-agent composer, a comment
// sent back, a handoff card. It uses the internal interface (lib/antigravity-rpc.mjs, SendUserCascadeMessage), so the message
// shows up in the app exactly as if the user had typed it: nothing is added to the text (no prefix, marker or nonce).
//
// The rules, in one place:
//   · only an idle conversation with no step waiting for the user takes a message. The check and the send reach the same hub
//     instance (the pin from the check); a hub that changed in between fails the send, it never goes to an unchecked hub.
//     Busy, canceling, unknown, waiting: refused ('busy'), nothing sent. There is no queue and no retry.
//     The check is not atomic with the send: the interface has no "send only if idle" call, so another client (the app itself) can
//     start a turn between the two. What happens to a message sent into a turn that just began is the app's business (it either
//     refuses it, which is a plain failure here, or takes it). We never repeat a send because of it.
//   · an error before the request left is a plain failure; one that leaves it open whether the message landed (the answer timed
//     out or was cut off, the reply was not understood) is 'uncertain' and is never sent again by itself.
//   · images are checked here, at the boundary (format, size, count), whatever the caller did before.
//   · nothing counts as delivered without the same words showing up as a USER_INPUT after the submission; which step is whose receipt
//     is decided only by lib/antigravity-receipts.mjs (rules R1 to R4 there). sentAt, the lower bound for a receipt's time, is taken
//     immediately before SendUserCascadeMessage. A turn is "completed" only when the app itself says the conversation is idle now and
//     the turn has its reply (or its error).
//   · the nonce only stops a double submit: state/session-deliveries/<conversation>/<nonce>.json, like the other agents. Every claim,
//     the first one and each retry of a definite failure, is an exclusive file create, so two processes cannot both send.
//   · no log lines here, and no token anywhere: the token never leaves lib/antigravity-rpc.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './store.mjs';
import { isConversationId, transcriptPath } from './antigravity-store.mjs';
import { allowsTranscript, stepsFromRpc, stepsFromTranscript } from './antigravity-session.mjs';
import { readClaims, reconcileClaims, resolveDeliveries } from './antigravity-receipts.mjs';
import { overviewPinned, sendUserMessage, getSteps, RpcError } from './antigravity-rpc.mjs';
import { format as imageFormat, IMAGE_LIMIT } from './session-images.mjs';

export const TRANSPORT = 'antigravity-rpc';
const NONCE = /^[a-zA-Z0-9_-]{12,80}$/;
const MAX_TEXT = 12000;
const LIMIT = 2 * 1024 * 1024; // how much of the end of a transcript is read when the app cannot be asked
const deliveriesDir = (id) => path.join(HOME, 'state', 'session-deliveries', id);
const inflight = new Map(); // conversation → the nonce being sent: a second send at the same moment is refused, not queued

// RpcError codes after which the message certainly did not arrive: nothing was sent (no hub, a hub that changed, a body that was
// refused before it was built) or the server turned the request down (a 4xx status). Anything else (timeout, cut connection, an
// unreadable reply, a 5xx that may have come after the work was done) may have landed.
const NOT_SENT = (code) => code === 'no_hub' || code === 'hub_changed' || code === 'bad_request' || /^http_4\d\d$/.test(code);

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });

// Each image must be real bytes of a format the app takes, within the size limit, and say what it is: the check the upload does,
// repeated here because this is the last stop before the bytes leave.
function imagesOk(images) {
  if (!Array.isArray(images) || images.length > 4) return false;
  return images.every((im) => {
    try {
      if (!im || !(im.data instanceof Uint8Array) || !im.data.length || im.data.length > IMAGE_LIMIT) return false;
      return imageFormat(Buffer.from(im.data.buffer, im.data.byteOffset, im.data.byteLength))[0] === im.mimeType;
    } catch { return false; }
  });
}

// text: exactly as typed. images: [{ mimeType, data: Buffer }] already read from disk. nonce: the identifier of this submit.
// expect: the sender's pin ({ agent, project, transport }), kept with the record; a replay of the nonce under another pin (or a pin
// given for one sent without) is refused with 'expect_mismatch'. admit(): the pin's check, asked last, after every other refusal and
// with nothing awaited between it and the request (and before a pinned replay is answered); false refuses with 'expect_mismatch'.
// → { ok: true }
//   | { ok: false, reason: 'busy' | 'missing' | 'no_hub' | 'rpc_failed' | 'bad_request' | 'nonce_mismatch', uncertain?: true, code?: RpcError code }
//   'busy': not idle (or waiting for the user), or another submit of this conversation is in progress; 'missing': the app does not
//   list this conversation; 'no_hub': Antigravity is not running; 'rpc_failed': the interface failed (uncertain: true when the
//   message may still have arrived).
const pinOf = (x) => (x ? JSON.stringify([x.agent, x.project, x.transport]) : null);
export async function sendText(conversationId, { text, images: given = [], nonce, expect = null } = {}, { timeoutMs, authorize, admit } = {}) {
  if (!isConversationId(conversationId) || typeof text !== 'string' || text.length > MAX_TEXT || typeof nonce !== 'string' || !NONCE.test(nonce)) return fail('bad_request');
  // the caller's buffers can change while we wait on the app: from here on only private copies are looked at, hashed and sent
  if (!Array.isArray(given) || given.length > 4) return fail('bad_request');
  const images = given.map((im) => ({ mimeType: im?.mimeType, data: im?.data instanceof Uint8Array ? Buffer.from(im.data) : im?.data }));
  if (!imagesOk(images) || (!text.trim() && !images.length)) return fail('bad_request');
  const hash = crypto.createHash('sha256').update(text).update('\0').update(images.map((im) => crypto.createHash('sha256').update(im.data).digest('hex')).join(',')).digest('hex');
  const dir = deliveriesDir(conversationId), file = path.join(dir, nonce + '.json');
  let prior = null;
  try { prior = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (prior) {
    // the record must name this very nonce (a case-insensitive disk opens another spelling's file)
    if (prior.nonce !== nonce || prior.hash !== hash) return fail('nonce_mismatch');
    // the same submit again: what happened the first time stands, unless nothing arrived (then the same submit may try again).
    // A pinned replay is answered only for a record kept under that very pin, and only while the pin still holds.
    if (prior.outcome !== 'failed') {
      if (expect) {
        // the earlier submit (under another pin, or none) may have arrived
        if (pinOf(prior.expect) !== pinOf(expect)) return fail('expect_mismatch', { uncertain: true });
        if (admit && !admit()) return fail('expect_mismatch');
      }
      return prior.result || fail('rpc_failed', { uncertain: true });
    }
  }
  // the same nonce already on its way (a double submit): that one may still deliver it
  if (inflight.has(conversationId)) return fail('busy', inflight.get(conversationId) === nonce ? { uncertain: true } : {});
  inflight.set(conversationId, nonce);
  try {
    let checked;
    try { checked = await overviewPinned(); }
    catch (e) { return fail(e instanceof RpcError && e.code === 'no_hub' ? 'no_hub' : 'rpc_failed', { code: e instanceof RpcError ? e.code : 'refused' }); }
    // the caller's permission is asked again now, after the last wait and before anything is written or sent
    if (authorize && !authorize()) return fail('disabled');
    const c = checked.all.get(conversationId);
    if (!c) return fail('missing');
    if (c.status !== 'idle' || c.waiting.length) return fail('busy');
    // the pin, last: after every other refusal, before anything is written; from here to the request nothing is awaited
    if (admit && !admit()) return fail('expect_mismatch');
    // from here on the message may leave: the record exists first, as 'pending', so a crash or a double click never sends twice
    const attempt = (Number(prior?.attempt) || 0) + 1;
    const base = { hash, nonce, text, imageCount: images.length, createdAt: Date.now(), baseStep: Number.isInteger(c.stepCount) ? c.stepCount : null, attempt, transport: TRANSPORT, ...(expect ? { expect: { agent: expect.agent, project: expect.project, transport: expect.transport } } : {}) };
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      // an exclusive create decides who sends, for the first try and for each retry of a definite failure, across processes too
      fs.writeFileSync(path.join(dir, `${nonce}.attempt-${attempt}`), '', { mode: 0o600, flag: 'wx' });
      if (prior) fs.rmSync(path.join(dir, nonce + '.status.json'), { force: true }); // the earlier "failed" no longer stands
    } catch (e) {
      // somebody else (another process) claimed this attempt: it is sending this nonce, so it may arrive; a folder that is not
      // writable: nothing was sent
      return fail('busy', e?.code === 'EEXIST' ? { uncertain: true } : {});
    }
    // R2: sentAt is the lower bound for the receipt's time. It is taken here, right before the request; the only thing between it and
    // the call is the small synchronous write that keeps it (so a reader of the pending record sees the same bound)
    const sentAt = Date.now();
    base.sentAt = sentAt;
    try { fs.writeFileSync(file, JSON.stringify({ ...base, outcome: 'pending', result: fail('rpc_failed', { uncertain: true }) }), { mode: 0o600 }); }
    catch { return fail('busy'); }
    let result, outcome;
    try {
      await sendUserMessage(conversationId, { text, images }, { pin: checked.hub, ...(timeoutMs ? { timeoutMs } : {}) });
      result = { ok: true }; outcome = 'sent';
    } catch (e) {
      const code = e instanceof RpcError ? e.code : 'refused';
      if (NOT_SENT(code)) { result = fail(code === 'no_hub' ? 'no_hub' : 'rpc_failed', { code }); outcome = 'failed'; }
      else { result = fail('rpc_failed', { code, uncertain: true }); outcome = 'uncertain'; }
    }
    try { fs.writeFileSync(file, JSON.stringify({ ...base, outcome, result }), { mode: 0o600 }); } catch {}
    return result;
  } finally {
    inflight.delete(conversationId);
  }
}

// ---------- asking the app how a conversation stands ----------
// The live picture of one conversation: its steps (reduced to what receipts need) and whether it is idle right now. Kept for a few
// seconds; a failed attempt is remembered as "could not ask", so the receipts fall back to the transcript and never claim "completed".
// Only the steps the receipts can be in are read: from the step count seen at the idle check before the send (stepOffset), so a poll of
// a long conversation reads a few steps, not all of them. If what comes back does not fit (its first step is not the one asked for, or
// the conversation has fewer steps than the offset: it was rewritten) the conversation is read from the start, once.
const LIVE_FRESH = 3000;
const live = new Map(), asking = new Map();

// Ask the app now (at most once a second per conversation, one question at a time). Never throws.
// fromStep: the lowest step index any receipt being looked for can have (0 = read everything).
export function refreshLive(conversationId, { maxAgeMs = 1000, timeoutMs = 2500, fromStep = 0 } = {}) {
  if (!isConversationId(conversationId)) return Promise.resolve();
  const from = Number.isSafeInteger(fromStep) && fromStep > 0 ? fromStep : 0;
  const have = live.get(conversationId);
  if (have && Date.now() - have.at < maxAgeMs && !(have.steps && have.from > from)) return Promise.resolve();
  if (asking.has(conversationId)) return asking.get(conversationId);
  const job = (async () => {
    try {
      // the steps first, then the status: a turn that ends in between is seen as ended, one that begins in between as running
      // The steps and the status are two reads. They are one picture only if the status's step count is exactly where the steps end;
      // when the app has more steps than we read (a step arrived in between) the steps are read again (three tries). A picture that
      // never lines up still serves for receipts but is never "idle": nothing is finalised from it.
      const read = async (offset) => {
        let raw, c, consistent = false;
        for (let tries = 0; tries < 3 && !consistent; tries++) {
          raw = await getSteps(conversationId, { timeoutMs, stepOffset: offset });
          c = (await overviewPinned()).all.get(conversationId);
          if (!fits(raw, c, offset)) break; // not a step that arrived in between: reading again would not help, the caller starts over from 0
          consistent = c.stepCount === stepsEnd(raw, offset);
        }
        return { raw, offset, c, consistent };
      };
      let got = await read(from);
      if (!fits(got.raw, got.c, from)) got = await read(0);
      const { raw, offset, c, consistent } = got;
      live.set(conversationId, c ? { at: Date.now(), from: offset, consistent, idle: consistent && c.status === 'idle' && !c.waiting.length, steps: stepsFromRpc(raw, offset, conversationId) } : { at: Date.now(), failed: true });
    } catch {
      live.set(conversationId, { at: Date.now(), failed: true });
    } finally {
      asking.delete(conversationId);
      if (live.size > 50) live.delete(live.keys().next().value);
    }
  })();
  asking.set(conversationId, job);
  return job;
}
// test seam: forget what was learned about the conversations
export const clearLive = () => { live.clear(); };
// does what came back fit the offset it was asked for: the conversation is listed, has at least that many steps, and the first step
// returned is the one at the offset
const fits = (raw, c, offset) => Boolean(c) && (offset === 0 || (c.stepCount >= offset && !(Number.isInteger(raw[0]?.metadata?.sourceTrajectoryStepInfo?.stepIndex) && raw[0].metadata.sourceTrajectoryStepInfo.stepIndex !== offset)));
// where a list of steps read from `offset` ends: one past the highest step index in it (nothing read: the offset itself)
const stepsEnd = (raw, offset) => raw.reduce((end, x, i) => Math.max(end, (Number.isInteger(x?.metadata?.sourceTrajectoryStepInfo?.stepIndex) ? x.metadata.sourceTrajectoryStepInfo.stepIndex : offset + i) + 1), offset);
const liveFor = (id) => { const l = live.get(id); return l && !l.failed && Date.now() - l.at <= LIVE_FRESH ? l : null; };

// The last part of a conversation's transcript as records, only the conversation's own file with no symlink on the way
// (allowsTranscript); anything unreadable is "nothing yet".
function readRecords(id) {
  try {
    const want = transcriptPath(id);
    if (!want) return [];
    const real = fs.realpathSync(want);
    if (!allowsTranscript(real, id)) return [];
    const fd = fs.openSync(real, 'r');
    try {
      const size = fs.fstatSync(fd).size, offset = Math.max(0, size - LIMIT), buf = Buffer.alloc(Math.min(size, LIMIT));
      const n = fs.readSync(fd, buf, 0, buf.length, offset);
      let text = buf.subarray(0, n).toString('utf8');
      if (offset) text = text.slice(text.indexOf('\n') + 1);
      return text.split('\n').flatMap((line) => { try { const x = JSON.parse(line); return x && typeof x === 'object' ? [x] : []; } catch { return []; } });
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}

// The rows as the receipt rules want them ({ nonce, text, imageCount, sentAt, outcome, baseStep }) and the live reading they may be
// judged on: a reading that starts after the lowest step a delivery may have its receipt at is not enough (the transcript decides then)
const asItems = (rows) => rows.map((d) => ({ nonce: d.nonce, text: d.text, imageCount: d.imageCount, sentAt: d.sentAt ?? d.createdAt, outcome: d.outcome, baseStep: d.baseStep, rewritten: d.rewritten }));
function usableLive(conversationId, items) {
  const lowest = Math.min(...items.filter((d) => d.outcome !== 'failed').map((d) => (Number.isInteger(d.baseStep) ? d.baseStep : 0)));
  const l = liveFor(conversationId);
  return l && !(l.from > lowest) ? l : null;
}

// One { state, detail?, reason?, claim?, release?, final } per delivery row, same order (lib/antigravity-receipts.mjs resolveDeliveries).
// State is 'waiting_receipt' | 'working' | 'completed' | 'failed' | 'interrupted' | 'uncertain'. Read-only: the claims are read as they
// are; a receipt nobody owns yet is shown, but nothing that depends on it is final until settleReceipts has written the claim.
// With a fresh answer from the app (refreshLive) its steps and idle status decide; without one, the transcript (records, when the caller
// already has them parsed) shows receipts but never completion.
export function deliveryStates(conversationId, rows, { records, claims } = {}) {
  if (!isConversationId(conversationId)) return rows.map(() => ({ state: 'failed', final: true }));
  const items = asItems(rows), usable = usableLive(conversationId, items);
  const steps = usable ? usable.steps : stepsFromTranscript(records ?? readRecords(conversationId), conversationId);
  return resolveDeliveries(items, steps, usable ? { idle: usable.idle, consistent: usable.consistent, from: usable.from } : null, Date.now(), claims ?? readClaims(conversationId));
}

// The writer: with a fresh answer from the app, claim the receipts of these (unsettled) deliveries and release the claims of rewritten
// ones, and keep their final statuses, under the claims lock (lib/antigravity-receipts.mjs reconcileClaims). Without one, or when the
// claims file cannot be read, nothing is written. Never throws.
// redact: applied to an error excerpt before it is kept in a status file.
export async function settleReceipts(conversationId, rows, { redact } = {}) {
  try {
    if (!isConversationId(conversationId) || !rows.length) return;
    const items = asItems(rows), usable = usableLive(conversationId, items);
    if (usable) await reconcileClaims(conversationId, items, usable.steps, { idle: usable.idle, consistent: usable.consistent, from: usable.from }, { redact });
  } catch {}
}

// A single delivery (the interface the brief names): deliveryState(id, { text, sentAt, ... }) → the state string
export const deliveryState = (conversationId, d, opts) => deliveryStates(conversationId, [d], opts)[0].state;
