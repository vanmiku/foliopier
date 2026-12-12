// Sending a message (with images) into an Antigravity conversation as the user: the document page's Ask-agent composer, a comment
// sent back, a handoff card. It uses the internal interface (lib/antigravity-rpc.mjs, SendUserCascadeMessage), so the message
// shows up in the app exactly as if the user had typed it: nothing is added to the text (no prefix, marker or nonce).
//
// The rules, in one place:
//   · only an idle conversation with no step waiting for the user takes a message. The check and the send reach the same hub
//     instance (the pin from the check); a hub that changed in between fails the send, it never goes to an unchecked hub.
//     Busy, canceling, unknown, waiting: refused ('busy'), nothing sent. There is no queue and no retry.
//   · an error before the request left is a plain failure; one that leaves it open whether the message landed (the answer timed
//     out or was cut off, the reply was not understood) is 'uncertain' and is never sent again by itself.
//   · nothing counts as delivered without the same words showing up as a USER_INPUT in the transcript (deliveryState).
//   · the nonce only stops a double submit: state/session-deliveries/<conversation>/<nonce>.json, like the other agents.
//   · no log lines here, and no token anywhere: the token never leaves lib/antigravity-rpc.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './store.mjs';
import { isConversationId, transcriptPath, listConversations } from './antigravity-store.mjs';
import { allowsTranscript, terminalState } from './antigravity-session.mjs';
import { overviewPinned, sendUserMessage, RpcError } from './antigravity-rpc.mjs';

export const TRANSPORT = 'antigravity-rpc';
const NONCE = /^[a-zA-Z0-9_-]{12,80}$/;
const MAX_TEXT = 12000;
const LIMIT = 2 * 1024 * 1024; // how much of the end of a transcript a receipt is looked for in
const deliveriesDir = (id) => path.join(HOME, 'state', 'session-deliveries', id);
const inflight = new Set(); // conversations with a send in progress: a second one at the same moment is refused, not queued

// RpcError codes after which the message certainly did not arrive: nothing was sent (no hub, a hub that changed, a body that was
// refused before it was built) or the server turned the request down (a 4xx status). Anything else (timeout, cut connection, an
// unreadable reply, a 5xx that may have come after the work was done) may have landed.
const NOT_SENT = (code) => code === 'no_hub' || code === 'hub_changed' || code === 'bad_request' || /^http_4\d\d$/.test(code);

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });

// text: exactly as typed. images: [{ mimeType, data: Buffer }] already read from disk. nonce: the identifier of this submit.
// → { ok: true }
//   | { ok: false, reason: 'busy' | 'missing' | 'no_hub' | 'rpc_failed' | 'bad_request' | 'nonce_mismatch', uncertain?: true, code?: RpcError code }
//   'busy': not idle (or waiting for the user); 'missing': the app does not list this conversation; 'no_hub': Antigravity is not
//   running; 'rpc_failed': the interface failed (uncertain: true when the message may still have arrived).
export async function sendText(conversationId, { text, images = [], nonce } = {}, { timeoutMs } = {}) {
  if (!isConversationId(conversationId) || typeof text !== 'string' || text.length > MAX_TEXT || !Array.isArray(images) || images.length > 4 || !NONCE.test(nonce || '')) return fail('bad_request');
  if (!text.trim() && !images.length) return fail('bad_request');
  const hash = crypto.createHash('sha256').update(text).update('\0').update(images.map((im) => crypto.createHash('sha256').update(im?.data instanceof Uint8Array ? im.data : '').digest('hex')).join(',')).digest('hex');
  const dir = deliveriesDir(conversationId), file = path.join(dir, nonce + '.json');
  let prior = null;
  try { prior = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (prior) {
    if (prior.hash !== hash) return fail('nonce_mismatch');
    // the same submit again: what happened the first time stands, unless nothing arrived (then the same submit may try again)
    if (prior.outcome !== 'failed') return prior.result || fail('rpc_failed', { uncertain: true });
  }
  if (inflight.has(conversationId)) return fail('busy');
  inflight.add(conversationId);
  try {
    let checked;
    try { checked = await overviewPinned(); }
    catch (e) { return fail(e instanceof RpcError && e.code === 'no_hub' ? 'no_hub' : 'rpc_failed', { code: e instanceof RpcError ? e.code : 'refused' }); }
    const c = checked.all.get(conversationId);
    if (!c) return fail('missing');
    if (c.status !== 'idle' || c.waiting.length) return fail('busy');
    // from here on the message may leave: the record exists first, as 'uncertain', so a crash or a double click never sends twice
    const base = { hash, nonce, text, imageCount: images.length, createdAt: Date.now(), transport: TRANSPORT };
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify({ ...base, outcome: 'pending', result: fail('rpc_failed', { uncertain: true }) }), { mode: 0o600, flag: prior ? 'w' : 'wx' });
      if (prior) fs.rmSync(path.join(dir, nonce + '.status.json'), { force: true }); // the earlier "failed" no longer stands
    } catch { return fail('rpc_failed', { code: 'refused' }); } // a second submit of the same nonce won the file, or the folder is not writable: nothing was sent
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

// The last part of a conversation's transcript as records. Only the conversation's own file, with no symlink on the way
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

// 'waiting_receipt' | 'working' | 'completed' | 'failed' | 'uncertain' for a message sent at sentAt (ms).
//   { text, sentAt, outcome?: 'failed' | 'sent' | 'uncertain' (what sendText recorded), status?: the conversation's state now }
// status left out: read from the app's database ('idle' | 'busy' | 'unknown').
export function deliveryState(conversationId, { text, sentAt, outcome, status } = {}) {
  if (!isConversationId(conversationId)) return 'failed';
  const now = status ?? listConversations({ ids: [conversationId] }).list[0]?.status ?? 'unknown';
  return terminalState(readRecords(conversationId), { text, sentAt, outcome, status: now });
}
