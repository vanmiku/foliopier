// Sending a message (with images) into an OpenCode conversation as the user, through its local service (lib/opencode-api.mjs), and
// where a sent message got to, read from its database. The words go in exactly as typed: no prefix, no marker.
//
//   · Every message is queued ('queue'): an idle conversation starts on it at once, a busy one takes it when its turn ends.
//   · The message's id is ours, fixed by the delivery record that is written before anything leaves. OpenCode takes an id once and
//     answers a repeat with the message it already has, so the same submit sent again after an unclear answer cannot arrive twice.
//   · The conversation's own database decides which service gets the message, and the record keeps it: a copy of the conversation in
//     another release channel never does.
//   · A refusal (4xx), or a connection that never stood, is a plain failure. Anything else leaves it open: 'uncertain', unless the
//     message is found in the database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME } from './store.mjs';
import { t } from './i18n.mjs';
import { isSessionId, storeOf, storeOfService, stores } from './opencode-store.mjs';
import { connected } from './opencode-status.mjs';
import { ApiError, getSession, postPrompt, services } from './opencode-api.mjs';
import { readDb } from './sqlite-read.mjs';

export const TRANSPORT = 'opencode-api';
const NONCE = /^[a-zA-Z0-9_-]{12,80}$/, MAX_TEXT = 12000;
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
const pinOf = x => (x ? JSON.stringify([x.agent, x.project, x.transport]) : null);
const inflight = new Set(); // session|nonce being sent

// OpenCode's own form: msg_, the time in 12 hex digits, 14 letters and digits (here from the submit, not random)
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function messageId(session, nonce, at) {
  const time = ((BigInt(at) * 0x1000n + 1n) & 0xffffffffffffn).toString(16).padStart(12, '0');
  return 'msg_' + time + [...crypto.createHash('sha256').update(`${session}|${nonce}`).digest().subarray(0, 14)].map(b => CHARS[b % 62]).join('');
}

// The service that has this session. missing: the services that answered do not know it; no_service: none is running for its database
async function serviceOf(id, store) {
  const found = (await services()).filter(s => storeOfService(s.name) === store);
  if (!found.length) return { reason: 'no_service' };
  let reason = 'missing';
  for (const s of found) {
    try { await getSession(s, id); return { service: s }; } catch (e) { if (e?.code !== 'http_404') reason = 'failed'; }
  }
  return { reason };
}

// text: exactly as typed. images: [{ mimeType, data: Buffer, name? }], already checked against what was uploaded.
// expect, authorize(), admit(): as in lib/antigravity-send.mjs sendText. The pin is asked last, with nothing awaited before the request.
// → { ok: true } | { ok: false, reason: 'bad_request' | 'nonce_mismatch' | 'busy' | 'no_service' | 'missing' | 'disabled' | 'expect_mismatch' | 'failed', uncertain? }
export async function sendText(id, { text, images = [], nonce, expect = null } = {}, { authorize, admit } = {}) {
  if (!isSessionId(id) || typeof text !== 'string' || text.length > MAX_TEXT || typeof nonce !== 'string' || !NONCE.test(nonce)) return fail('bad_request');
  if (!Array.isArray(images) || images.length > 4 || (!text.trim() && !images.length)) return fail('bad_request');
  const files = images.map(im => ({ uri: `data:${im.mimeType};base64,${Buffer.from(im.data).toString('base64')}`, ...(im.name ? { name: im.name } : {}) }));
  const hash = sha(text + '\0' + files.map(f => sha(f.uri)).join(','));
  const dir = path.join(HOME, 'state', 'session-deliveries', id), file = path.join(dir, nonce + '.json'), key = `${id}|${nonce}`;
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? null : undefined; } };
  if (inflight.has(key)) return fail('busy', { uncertain: true });
  inflight.add(key);
  try {
    if (!connected()) return fail('disabled');
    const prior = read(), store = storeOf(id);
    if (prior === undefined) return fail('busy', { uncertain: true }); // there, but unreadable: another process may be writing it
    if (prior) {
      // the record must name this very nonce (a case-insensitive disk opens another spelling's file)
      if (prior.nonce !== nonce || prior.hash !== hash || prior.transport !== TRANSPORT) return fail('nonce_mismatch');
      if (prior.outcome !== 'failed' && pinOf(prior.expect) !== pinOf(expect) && expect) return fail('expect_mismatch', { uncertain: true });
      if (prior.outcome === 'sent' || (prior.outcome !== 'failed' && landed(id, prior))) return !expect || !admit || admit() ? { ok: true } : fail('expect_mismatch');
    }
    // an unclear earlier submit stays unclear when this one cannot even be tried
    const open = prior && prior.outcome !== 'failed' ? { uncertain: true } : {};
    if (!store) return fail('missing', open);
    if (open.uncertain && prior.store && prior.store !== path.basename(store)) return fail('failed', open);
    const { service, reason } = await serviceOf(id, store);
    if (!connected() || (authorize && !authorize())) return fail('disabled', open);
    if (!service) return fail(reason, open);
    if (admit && !admit()) return fail('expect_mismatch', open);
    const createdAt = prior?.createdAt || Date.now();
    const base = { hash, nonce, text, imageCount: images.length, createdAt, messageId: prior?.messageId || messageId(id, nonce, createdAt), transport: TRANSPORT, store: path.basename(store), ...(expect ? { expect: { agent: expect.agent, project: expect.project, transport: expect.transport } } : {}) };
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (prior?.outcome === 'failed') fs.rmSync(path.join(dir, nonce + '.status.json'), { force: true }); // the earlier "failed" no longer stands
      // the first submit creates the record; another process that got there first owns the id
      fs.writeFileSync(file, JSON.stringify({ ...base, outcome: 'pending' }), { mode: 0o600, flag: prior ? 'w' : 'wx' });
    } catch (e) { return fail(e?.code === 'EEXIST' ? 'busy' : 'failed', e?.code === 'EEXIST' ? { uncertain: true } : open); }
    let result = { ok: true }, outcome = 'sent';
    try { await postPrompt(service, id, { id: base.messageId, text, ...(files.length ? { files } : {}), delivery: 'queue' }); }
    catch (e) {
      const sent = !(e instanceof ApiError) || e.sent;
      if (landed(id, base)) { /* it arrived; only the answer got lost */ }
      // refused now, but an earlier submit of the same message was left open
      else if (sent || open.uncertain) { result = fail('failed', { uncertain: true }); outcome = 'uncertain'; }
      else { result = fail(e.code === 'http_404' ? 'missing' : 'failed'); outcome = 'failed'; }
    }
    try { fs.writeFileSync(file, JSON.stringify({ ...base, outcome }), { mode: 0o600 }); } catch {}
    return result;
  } finally { inflight.delete(key); }
}

// Where a message is: { queued } waiting in the conversation's queue; { rows } in the conversation, with what followed it up to the end
// of the turn; null: in neither; undefined: could not be read. One read of both tables: a message moves from the first to the second in one step
function find(id, { messageId: message, store: name }) {
  if (!isSessionId(id) || typeof message !== 'string') return undefined;
  let out;
  for (const store of stores().filter(x => path.basename(x) === name)) {
    const got = readDb(store, db => {
      db.exec('BEGIN');
      const own = db.prepare('SELECT seq FROM session_message WHERE id = ? AND session_id = ?').get(message, id);
      if (!own) return db.prepare('SELECT id FROM session_inbox WHERE id = ? AND session_id = ?').get(message, id) ? { queued: true } : null;
      const end = db.prepare("SELECT min(seq) AS seq FROM session_message WHERE session_id = ? AND seq > ? AND type = 'idle'").get(id, own.seq)?.seq ?? Number.MAX_SAFE_INTEGER;
      return { rows: db.prepare(`SELECT type, json_extract(data, '$.time.completed') AS done, json_extract(data, '$.finish') AS finish, json_extract(data, '$.outcome') AS outcome, json_extract(data, '$.error.message') AS error
        FROM session_message WHERE session_id = ? AND seq > ? AND seq <= ? AND type IN ('user', 'assistant', 'idle') ORDER BY seq`).all(id, own.seq, end) };
    });
    if (got.ok && got.value) return got.value;
    if (got.ok) out = null;
  }
  return out;
}
const landed = (id, d) => Boolean(find(id, d));

// { state, detail? } of a delivery record. The turn ends at its 'idle' row; when more messages were queued there is one such row for all
// of them, so a finished reply followed by the next user message ends it too (a message steered into the turn does not: the reply
// before it stopped for a tool, or was cut short).
export function deliveryState(id, d) {
  if (d.outcome === 'failed') return { state: 'failed' };
  const at = find(id, d);
  if (at === undefined) return { state: d.outcome === 'uncertain' ? 'uncertain' : 'waiting_receipt' };
  if (!at) {
    if (d.outcome === 'pending' && Date.now() - d.createdAt < 30_000) return { state: 'waiting_receipt' };
    return { state: 'uncertain', ...(d.outcome === 'sent' ? { detail: t('OpenCode took this message, but it is no longer in the conversation. It may have been removed there.') } : {}) };
  }
  if (at.queued) return { state: 'queued' };
  let last = null;
  for (const row of at.rows) {
    if (row.type === 'assistant') last = row;
    else if (row.type === 'idle') {
      if (row.outcome === 'succeeded') return { state: 'completed' };
      if (row.outcome === 'interrupted') return { state: 'interrupted' };
      return { state: 'failed', detail: String(row.error || last?.error || t('unknown error')).trim().slice(0, 300) };
    } else if (last?.done && last.finish && !['tool-calls', 'error'].includes(last.finish) && !last.error) return { state: 'completed' };
  }
  return { state: 'working' };
}
