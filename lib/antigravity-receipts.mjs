// Receipts for messages sent into an Antigravity conversation from FolioPier: which step of the conversation is the receipt of which
// delivery, and what the turn after that step says. Everything about owning a receipt step lives here. The rules:
//
//  R1 explicit ownership. One claims file per conversation: state/session-deliveries/<id>/claims.json =
//     { "<stepIndex>": { nonce, createdAt, textHash, imageCount } }. Every read-modify-write of it runs under
//     withLock(<that folder>, …, { name: '.claims.lock' }). A delivery may claim only an index nobody owns, and may remove only its own
//     entry; no code path deletes or overwrites another delivery's entry. Settled deliveries keep their entries for good.
//  R2 time lower bound. A step from the app's own list (GetCascadeTrajectorySteps) is a receipt only if its createdAt >= sentAt, where
//     sentAt is taken immediately before SendUserCascadeMessage; no tolerance. The transcript file is read only when the app cannot be
//     asked; its times have whole seconds, so there floor(createdAt to s) >= floor(sentAt to s). Transcript evidence can at most make a
//     delivery 'working' (or a provisional 'interrupted'): it never completes one and never creates a claim.
//  R3 rewritten turns. When a delivery's claimed step no longer matches the identity saved with the claim (createdAt exactly, textHash,
//     imageCount), or a consistent reading that covers the index no longer has a step there, the delivery ends as final 'uncertain' with
//     REWRITTEN as its detail. It releases only its own entry and never claims again, at that index or anywhere else.
//  R4 image evidence. An attachment counts only if its mimeType is image/png, image/jpeg, image/webp or image/gif and its uri (or path)
//     is a file directly in this conversation's brain/<id>/.user_uploaded/ whose name matches /^uploaded_media_\d+\.(png|jpe?g|webp|gif)$/i,
//     with the extension agreeing with the type. A transcript marker counts only as a path of that same shape in that same folder. The
//     number of counted attachments must equal the number of images sent (0 for a text-only message).
//
// Steps reach this module already reduced (lib/antigravity-session.mjs stepsFromRpc / stepsFromTranscript) to
//   { index, kind: 'user' | 'reply' | 'error', text, media (counted per R4), at (ms | null), createdAt (the app's own string | null), detail }
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HOME, withLock } from './store.mjs';
import { conversationDir, isConversationId } from './antigravity-store.mjs';
import { t } from './i18n.mjs';

export const REWRITTEN = 'rewritten';
export const rewrittenDetail = () => t('This conversation was rewritten in Antigravity, so this message cannot be confirmed.');
const LOCK = '.claims.lock';
const dirOf = (id) => path.join(HOME, 'state', 'session-deliveries', id);
const claimsFile = (id) => path.join(dirOf(id), 'claims.json');

// ---------- identity ----------
export const sameWords = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
export const textHash = (s) => crypto.createHash('sha256').update(sameWords(s)).digest('hex');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// ---------- R4: image evidence ----------
const UPLOADED = /^uploaded_media_\d+\.(png|jpe?g|webp|gif)$/i;
const TYPE_EXT = { 'image/png': /^png$/i, 'image/jpeg': /^jpe?g$/i, 'image/webp': /^webp$/i, 'image/gif': /^gif$/i };
// ref (a file: URI or an absolute path) → { file, ext } when it is a real file (no symlink) directly in brain/<id>/.user_uploaded/ with
// the uploaded-image name; otherwise null
function uploadedImage(id, ref) {
  const top = conversationDir(id);
  if (!top || typeof ref !== 'string' || !ref) return null;
  let p;
  try { p = ref.startsWith('file:') ? fileURLToPath(ref) : ref; } catch { return null; }
  if (!path.isAbsolute(p)) return null;
  p = path.resolve(p);
  const folder = path.join(top, '.user_uploaded'), m = UPLOADED.exec(path.basename(p));
  if (!m || path.dirname(p) !== folder) return null;
  try {
    if (fs.lstatSync(top).isSymbolicLink() || fs.lstatSync(folder).isSymbolicLink() || !fs.lstatSync(p).isFile()) return null;
  } catch { return null; }
  return { file: p, ext: m[1] };
}
// the app's attachments on a USER_INPUT step: distinct files that pass R4
export function countAttachments(id, media) {
  const seen = new Set();
  for (const m of Array.isArray(media) ? media : []) {
    if (!isObj(m) || !TYPE_EXT[m.mimeType]) continue;
    const img = uploadedImage(id, typeof m.uri === 'string' ? m.uri : m.path);
    if (img && TYPE_EXT[m.mimeType].test(img.ext)) seen.add(img.file);
  }
  return seen.size;
}
// the uploaded-image paths the app writes into a transcript message: distinct files that pass R4
export function countMarkers(id, text) {
  const seen = new Set();
  for (const token of String(text ?? '').match(/[^\s"'`<>()[\]{}]*uploaded_media_[^\s"'`<>()[\]{}]*/g) || []) {
    const img = uploadedImage(id, token);
    if (img) seen.add(img.file);
  }
  return seen.size;
}

// ---------- R1: the claims file ----------
const ENTRY_KEYS = (e) => isObj(e) && typeof e.nonce === 'string' && typeof e.createdAt === 'string' && typeof e.textHash === 'string' && Number.isInteger(e.imageCount);
const parseClaims = (text) => {
  const out = {};
  try {
    const raw = JSON.parse(text);
    if (isObj(raw)) for (const [k, e] of Object.entries(raw)) if (/^\d+$/.test(k) && ENTRY_KEYS(e)) out[k] = { nonce: e.nonce, createdAt: e.createdAt, textHash: e.textHash, imageCount: e.imageCount };
  } catch {}
  return out;
};
// What is owned right now (a read without the lock is a snapshot: entries are only ever added by their owner and removed by their owner)
export function readClaims(id) {
  if (!isConversationId(id)) return {};
  try { return parseClaims(fs.readFileSync(claimsFile(id), 'utf8')); } catch { return {}; }
}
// The one way the file changes: read, let fn change the object, write it back atomically, all under the lock. fn returns whatever the
// caller wants back; the file is written only if the object changed.
export async function updateClaims(id, fn) {
  if (!isConversationId(id)) throw new Error('bad conversation id');
  const dir = dirOf(id);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  return withLock(dir, async () => {
    let claims = {};
    try { claims = parseClaims(await fsp.readFile(claimsFile(id), 'utf8')); } catch {}
    const before = JSON.stringify(claims);
    const out = await fn(claims);
    if (JSON.stringify(claims) !== before) {
      const tmp = claimsFile(id) + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fsp.writeFile(tmp, JSON.stringify(claims), { mode: 0o600 });
        await fsp.rename(tmp, claimsFile(id));
      } finally { await fsp.rm(tmp, { force: true }); }
    }
    return out;
  }, { name: LOCK });
}
// Claim one index for one delivery: true only if nobody owned it (and the delivery owns no other index)
export const claimIndex = (id, index, entry) =>
  updateClaims(id, (claims) => {
    if (!Number.isInteger(index) || index < 0 || !ENTRY_KEYS(entry) || claims[index] || ownIndex(claims, entry.nonce) !== null) return false;
    claims[index] = { nonce: entry.nonce, createdAt: entry.createdAt, textHash: entry.textHash, imageCount: entry.imageCount };
    return true;
  });
// Release a delivery's own entry; another delivery's entry at that index is left alone
export const releaseIndex = (id, index, nonce) =>
  updateClaims(id, (claims) => {
    if (claims[index]?.nonce !== nonce) return false;
    delete claims[index];
    return true;
  });
const ownIndex = (claims, nonce) => {
  if (!nonce) return null;
  for (const [k, e] of Object.entries(claims)) if (e.nonce === nonce) return Number(k);
  return null;
};

// ---------- judging ----------
// deliveries: [{ nonce, text, imageCount, sentAt (ms), outcome }]; steps: reduced steps (above); claims: readClaims(id).
// live: { idle, consistent, from } when the steps are the app's own and fresh (idle = idle now with nothing waiting, only ever true for a
// consistent reading; from = the first index read), or null when they are the transcript's.
// → one { state, detail?, reason?, final, claim?: { index, entry }, release?: index } per delivery, in the same order.
//   final: false means the state may still change and must not be kept as the last word.
//   claim: an unowned step that is this delivery's receipt; only reconcileClaims may write it, and until it is written nothing is final.
export function resolveDeliveries(deliveries, steps, live, now = Date.now(), claims = {}) {
  const owned = new Set(Object.keys(claims).map(Number));
  const order = deliveries.map((_, i) => i).sort((a, b) => (Number(deliveries[a].sentAt) || 0) - (Number(deliveries[b].sentAt) || 0));
  const out = new Array(deliveries.length);
  for (const i of order) {
    const d = deliveries[i], sentAt = Number(d.sentAt) || 0, want = sameWords(d.text), hash = textHash(want), images = Number(d.imageCount) || 0;
    if (d.outcome === 'failed') { out[i] = { state: 'failed', final: true }; continue; }
    if (d.rewritten) { out[i] = { state: 'uncertain', reason: REWRITTEN, detail: rewrittenDetail(), final: true }; continue; }
    const mine = ownIndex(claims, d.nonce);
    if (mine !== null) {
      const entry = claims[mine], at = steps.findIndex((s) => s.index === mine);
      if (live) {
        const s = steps[at];
        const gone = at < 0 && live.consistent && Number.isInteger(live.from) && live.from <= mine;
        const changed = s && !(s.kind === 'user' && s.createdAt === entry.createdAt && textHash(s.text) === entry.textHash && s.media === entry.imageCount);
        if (gone || changed) { out[i] = { state: 'uncertain', reason: REWRITTEN, detail: rewrittenDetail(), final: Boolean(live.consistent), release: mine }; continue; }
        if (at < 0) { out[i] = { state: 'working', final: false }; continue; } // proven earlier, not in this reading
        out[i] = turn(steps, at, live, true);
      } else {
        // the transcript can say no more than "working" (or a provisional interruption) about a claimed step
        out[i] = at >= 0 && steps[at].kind === 'user' && textHash(steps[at].text) === entry.textHash ? turn(steps, at, null, false) : { state: 'working', final: false };
      }
      continue;
    }
    const at = steps.findIndex((s) => s.kind === 'user' && !owned.has(s.index) && textHash(s.text) === hash && s.media === images && (want || images)
      && s.at !== null && (live ? s.at >= sentAt : Math.floor(s.at / 1000) >= Math.floor(sentAt / 1000)));
    if (at < 0) {
      out[i] = { state: d.outcome === 'uncertain' || d.outcome === 'pending' || now - sentAt >= 120000 ? 'uncertain' : 'waiting_receipt', final: false };
      continue;
    }
    owned.add(steps[at].index); // one step for one delivery, also within this pass
    const s = steps[at];
    out[i] = { ...turn(steps, at, live, false), ...(live ? { claim: { index: s.index, entry: { nonce: d.nonce, createdAt: s.createdAt, textHash: hash, imageCount: images } } } : {}) };
  }
  return out;
}
// The turn that follows the receipt at steps[at], up to the next USER_INPUT. mayFinish: the receipt is this delivery's own claim.
//   idle now and the last reply-or-error step of the turn is an error → failed with its excerpt; a reply → completed
//   a later message of the user before any reply or error → interrupted (final only from a consistent reading of the app)
//   otherwise working (an error while the conversation still runs is shown as the detail)
function turn(steps, at, live, mayFinish) {
  let end = steps.length;
  for (let k = at + 1; k < steps.length; k++) if (steps[k].kind === 'user') { end = k; break; }
  const rest = steps.slice(at + 1, end), last = rest.filter((s) => s.kind === 'reply' || s.kind === 'error').at(-1);
  const lastError = [...rest].reverse().find((s) => s.kind === 'error');
  if (live?.idle && last?.kind === 'error') return { state: 'failed', detail: last.detail, final: mayFinish };
  if (live?.idle && last) return { state: 'completed', final: mayFinish };
  if (end < steps.length && !last) return { state: 'interrupted', final: mayFinish && Boolean(live?.consistent) };
  return { state: 'working', ...(lastError?.detail ? { detail: lastError.detail } : {}), final: false };
}

// ---------- the only writer: claims and releases, under the lock ----------
// Judges the deliveries again against the claims as they are under the lock, then: writes each new claim (only at an unowned index);
// for a rewritten delivery seen in a consistent reading, first records it as settled ('uncertain', reason 'rewritten', in its own
// <nonce>.status.json) and only then releases its own entry, so it can never claim again. live must be the app's own reading.
export async function reconcileClaims(id, deliveries, steps, live, now = Date.now()) {
  if (!live || !isConversationId(id) || !deliveries.length) return null;
  return updateClaims(id, async (claims) => {
    const items = deliveries.map((d) => ({ ...d }));
    let results = resolveDeliveries(items, steps, live, now, claims), released = false;
    // first the rewritten ones: settled, then their own entry goes (an index another delivery owns is never touched)
    for (const [i, r] of results.entries()) {
      const d = items[i];
      if (!Number.isInteger(r.release) || !r.final || claims[r.release]?.nonce !== d.nonce) continue;
      if (!(await settleRewritten(id, d.nonce))) continue; // not recorded as settled: keep the entry, so it can never claim again
      delete claims[r.release];
      d.rewritten = true;
      released = true;
    }
    // a released index may be another delivery's receipt: judge again (the rewritten ones now only as settled)
    if (released) results = resolveDeliveries(items, steps, live, now, claims);
    for (const [i, r] of results.entries()) {
      const d = items[i];
      if (!r.claim || d.rewritten || !d.nonce || claims[r.claim.index] || ownIndex(claims, d.nonce) !== null || typeof r.claim.entry.createdAt !== 'string') continue;
      claims[r.claim.index] = r.claim.entry;
    }
    return results;
  });
}
async function settleRewritten(id, nonce) {
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(nonce || '')) return false;
  const file = path.join(dirOf(id), nonce + '.status.json'), tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await fsp.writeFile(tmp, JSON.stringify({ state: 'uncertain', reason: REWRITTEN }), { mode: 0o600 });
    await fsp.rename(tmp, file);
    return true;
  } catch { return false; } finally { await fsp.rm(tmp, { force: true }); }
}
// A saved status that is the last word: completed / failed / interrupted, or uncertain because the turn was rewritten
export const isSettledStatus = (saved) => ['completed', 'failed', 'interrupted'].includes(saved?.state) || (saved?.state === 'uncertain' && saved.reason === REWRITTEN);
