// Receipts for messages sent into an Antigravity conversation from FolioPier: which step of the conversation is the receipt of which
// delivery, and what the turn after that step says. Everything about owning a receipt step lives here. The rules:
//
//  R1 explicit ownership. One claims file per conversation: state/session-deliveries/<id>/claims.json =
//     { "<stepIndex>": { nonce, createdAt, textHash, imageCount, sentAt } }. Every read-modify-write of it runs under
//     withLock(<that folder>, …, { name: '.claims.lock' }). A delivery may claim only an index nobody owns, and may remove only its own
//     entry; no code path deletes or overwrites another delivery's entry. Settled deliveries keep their entries for good. Only a missing
//     file is "nobody owns anything": a file that cannot be read or parsed stops the writer for that poll and makes nothing final.
//     Under the lock each delivery is read again from disk, so a settled one (seen as pending by an overlapping poll) is left alone, and
//     the final statuses of these deliveries are written there too, so statuses and claims never disagree.
//  R2 time lower bound. A step from the app's own list (GetCascadeTrajectorySteps) is a receipt only if its createdAt >= sentAt, where
//     sentAt is taken immediately before SendUserCascadeMessage; no tolerance. The transcript file is read only when the app cannot be
//     asked; its times have whole seconds, so there floor(createdAt to s) >= floor(sentAt to s). Transcript evidence can at most make a
//     delivery 'working' (or a provisional 'interrupted'): it never completes one and never creates a claim. A claim is bound to the
//     attempt it was made for (its sentAt): after a retry of the same nonce, a claim of an earlier attempt (another sentAt, or a step
//     older than the current sentAt) is dropped, without making the delivery 'uncertain', and the current attempt looks for its own.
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
    if (!isObj(m) || typeof m.mimeType !== 'string' || !Object.hasOwn(TYPE_EXT, m.mimeType)) continue;
    const img = uploadedImage(id, typeof m.uri === 'string' ? m.uri : m.path);
    if (img && TYPE_EXT[m.mimeType].test(img.ext)) seen.add(img.file);
  }
  return seen.size;
}
// the uploaded-image paths the app writes into a transcript message: distinct files that pass R4. Linear: the text is cut into tokens
// once (a single pass of a pattern with no backtracking), and only tokens that contain the name are looked at
const TOKEN = /[^\s"'`<>()[\]{}]+/g;
export function countMarkers(id, text) {
  const seen = new Set();
  for (const [token] of String(text ?? '').matchAll(TOKEN)) {
    if (!token.includes('uploaded_media_')) continue;
    const img = uploadedImage(id, token);
    if (img) seen.add(img.file);
  }
  return seen.size;
}

// ---------- R1: the claims file ----------
// An entry: the step's identity (createdAt, textHash, imageCount) and the attempt it was claimed for (sentAt of that attempt's request)
const ENTRY_KEYS = (e) => isObj(e) && typeof e.nonce === 'string' && typeof e.createdAt === 'string' && typeof e.textHash === 'string'
  && Number.isInteger(e.imageCount) && Number.isSafeInteger(e.sentAt);
const pick = (e) => ({ nonce: e.nonce, createdAt: e.createdAt, textHash: e.textHash, imageCount: e.imageCount, sentAt: e.sentAt });
// The file's text → the claims; anything that is not exactly a claims map (bad JSON, another shape, a malformed entry) throws: ownership
// that cannot be read is never taken to be "nobody owns anything"
function parseClaims(text) {
  const raw = JSON.parse(text);
  if (!isObj(raw)) throw new Error('claims: not a map');
  const out = {};
  for (const [k, e] of Object.entries(raw)) {
    if (!/^\d+$/.test(k) || !ENTRY_KEYS(e)) throw new Error('claims: bad entry');
    out[k] = pick(e);
  }
  return out;
}
// What is owned right now (a read without the lock is a snapshot: entries are only ever added by their owner and removed by their owner).
// No file yet: {}. A file that cannot be read or understood: null (the caller shows provisional states only).
export function readClaims(id) {
  if (!isConversationId(id)) return {};
  let text;
  try { text = fs.readFileSync(claimsFile(id), 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? {} : null; }
  try { return parseClaims(text); } catch { return null; }
}
// The one way the file changes: read, let fn change the object, write it back atomically, all under the lock. Only a missing file is an
// empty map; any other read error or a file that does not parse aborts (throws) before fn runs, and nothing is written.
// fn(claims, save) returns whatever the caller wants back; save() writes the current object at once (for a caller that must have the
// claims on disk before it writes something that depends on them). At the end the file is written if the object changed.
export async function updateClaims(id, fn) {
  if (!isConversationId(id)) throw new Error('bad conversation id');
  const dir = dirOf(id);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  return withLock(dir, async () => {
    let text = null;
    try { text = await fsp.readFile(claimsFile(id), 'utf8'); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    const claims = text === null ? {} : parseClaims(text);
    let saved = JSON.stringify(claims);
    const save = async () => {
      const now = JSON.stringify(claims);
      if (now === saved) return;
      await atomicWrite(claimsFile(id), now);
      saved = now;
    };
    const out = await fn(claims, save);
    await save();
    return out;
  }, { name: LOCK });
}
async function atomicWrite(file, text) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    await fsp.writeFile(tmp, text, { mode: 0o600 });
    await fsp.rename(tmp, file);
  } finally { await fsp.rm(tmp, { force: true }); }
}
// Claim one index for one delivery: true only if nobody owned it (and the delivery owns no other index)
export const claimIndex = (id, index, entry) =>
  updateClaims(id, (claims) => {
    if (!Number.isInteger(index) || index < 0 || !ENTRY_KEYS(entry) || claims[index] || ownIndex(claims, entry.nonce) !== null) return false;
    claims[index] = pick(entry);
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
// The step a delivery owns for its current attempt (sentAt: that attempt's), read from claims (readClaims), or null: no claims file
// that can be read, no entry, or an entry from an earlier attempt (the same test judge() uses to drop one). Read-only.
export function claimedStep(claims, nonce, sentAt) {
  if (!isObj(claims)) return null;
  const k = ownIndex(claims, nonce);
  return k !== null && claims[k].sentAt === sentAt && Date.parse(claims[k].createdAt) >= sentAt ? k : null;
}

// ---------- judging ----------
// deliveries: [{ nonce, text, imageCount, sentAt (ms, of the CURRENT attempt), outcome }]; steps: reduced steps (above);
// claims: readClaims(id), or null when the claims file could not be read (then nothing is final and nothing may be written).
// live: { idle, consistent, from } when the steps are the app's own and fresh (idle = idle now with nothing waiting, only ever true for a
// consistent reading; from = the first index read), or null when they are the transcript's.
// → one { state, detail?, reason?, final, claim?: { index, entry }, release?: index, drop?: index } per delivery, in the same order.
//   final: false means the state may still change and must not be kept as the last word.
//   claim: an unowned step that is this delivery's receipt; only reconcileClaims may write it, and until it is written nothing is final.
//   release: the delivery's own claim, rewritten (R3). drop: the delivery's own claim from an EARLIER attempt of the same nonce (its
//   sentAt is not the current one, or the step is older than the current sentAt): it no longer counts, the delivery looks again (R2).
export function resolveDeliveries(deliveries, steps, live, now = Date.now(), claims = {}) {
  const unreadable = claims === null;
  const known = unreadable ? {} : claims, owned = new Set(Object.keys(known).map(Number));
  const order = deliveries.map((_, i) => i).sort((a, b) => (Number(deliveries[a].sentAt) || 0) - (Number(deliveries[b].sentAt) || 0));
  const out = new Array(deliveries.length);
  for (const i of order) out[i] = judge(deliveries[i], steps, live, now, known, owned);
  // ownership unknown: shown as judged against no claims, but nothing that rests on a claim is final (only a refused send is) and no
  // claim, release or drop is offered
  return unreadable ? out.map(({ claim, release, drop, ...r }, i) => ({ ...r, final: deliveries[i].outcome === 'failed' })) : out;
}
function judge(d, steps, live, now, claims, owned) {
  const sentAt = Number(d.sentAt) || 0, want = sameWords(d.text), hash = textHash(want), images = Number(d.imageCount) || 0;
  if (d.outcome === 'failed') return { state: 'failed', final: true };
  if (d.rewritten) return { state: 'uncertain', reason: REWRITTEN, detail: rewrittenDetail(), final: true };
  let mine = ownIndex(claims, d.nonce), drop;
  if (mine !== null && (claims[mine].sentAt !== sentAt || !(Date.parse(claims[mine].createdAt) >= sentAt))) { drop = mine; mine = null; }
  if (mine !== null) {
    const entry = claims[mine], at = steps.findIndex((s) => s.index === mine);
    if (!live) {
      // the transcript can say no more than "working" (or a provisional interruption) about a claimed step
      return at >= 0 && steps[at].kind === 'user' && textHash(steps[at].text) === entry.textHash ? turn(steps, at, null, false) : { state: 'working', final: false };
    }
    const s = steps[at];
    const gone = at < 0 && live.consistent && Number.isInteger(live.from) && live.from <= mine;
    const changed = s && !(s.kind === 'user' && s.createdAt === entry.createdAt && textHash(s.text) === entry.textHash && s.media === entry.imageCount);
    if (gone || changed) return { state: 'uncertain', reason: REWRITTEN, detail: rewrittenDetail(), final: Boolean(live.consistent), release: mine };
    if (at < 0) return { state: 'working', final: false }; // proven earlier, not in this reading
    return turn(steps, at, live, true);
  }
  // (a claim this delivery made for an earlier attempt does not stop the current attempt from finding its own receipt)
  const at = steps.findIndex((s) => s.kind === 'user' && (!owned.has(s.index) || s.index === drop) && textHash(s.text) === hash && s.media === images && (want || images)
    && s.at !== null && (live ? s.at >= sentAt : Math.floor(s.at / 1000) >= Math.floor(sentAt / 1000)));
  const dropped = drop === undefined ? {} : { drop };
  if (at < 0) return { ...dropped, state: d.outcome === 'uncertain' || d.outcome === 'pending' || now - sentAt >= 120000 ? 'uncertain' : 'waiting_receipt', final: false };
  const s = steps[at];
  owned.add(s.index); // one step for one delivery, also within this pass
  return { ...dropped, ...turn(steps, at, live, false), ...(live ? { claim: { index: s.index, entry: { nonce: d.nonce, createdAt: s.createdAt, textHash: hash, imageCount: images, sentAt } } } : {}) };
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
  // replyStep: the index of the turn's last reply step, bounded by the next USER_INPUT of this list (the app's own, nothing filtered)
  if (live?.idle && last) return { state: 'completed', final: mayFinish, replyStep: last.index };
  if (end < steps.length && !last) return { state: 'interrupted', final: mayFinish && Boolean(live?.consistent) };
  return { state: 'working', ...(lastError?.detail ? { detail: lastError.detail } : {}), final: false };
}

// ---------- the only writer: claims, releases and final statuses, all under the claims lock ----------
// The rows the caller passes may be stale (read before the lock was taken, by an overlapping poll). So under the lock each delivery is
// read again from disk: its record (<nonce>.json: the current attempt's sentAt, its outcome) and its status (<nonce>.status.json). One
// that is settled (completed, failed, interrupted, uncertain/rewritten), refused ('failed' outcome), gone or unreadable is left alone:
// never claimed for, never released, its status never overwritten. Then, in this order:
//   1. a claim from an earlier attempt of the same nonce is dropped (only that delivery's own entry);
//   2. a rewritten delivery (consistent reading) is recorded as settled ('uncertain', reason 'rewritten') and only then its own entry goes;
//   3. the deliveries are judged again and each new receipt is claimed (only an unowned index), and the claims are saved;
//   4. judged once more, a delivery that owns its receipt and is final gets its final status (completed / failed / interrupted).
// Final statuses of these deliveries are written only here, so a status and the claims never disagree. live must be the app's own
// reading. redact: applied to an error excerpt before it is kept. Throws (and writes nothing) when the claims file cannot be read.
export async function reconcileClaims(id, deliveries, steps, live, { now = Date.now(), redact = (x) => x } = {}) {
  if (!live || !isConversationId(id) || !deliveries.length) return null;
  return updateClaims(id, async (claims, save) => {
    const items = [];
    for (const d of deliveries) {
      const fresh = await freshDelivery(id, d.nonce);
      if (fresh) items.push(fresh);
    }
    if (!items.length) return [];
    let results = resolveDeliveries(items, steps, live, now, claims), changed = false;
    for (const [i, r] of results.entries()) {
      const d = items[i];
      if (Number.isInteger(r.drop) && claims[r.drop]?.nonce === d.nonce) { delete claims[r.drop]; changed = true; }
      if (!Number.isInteger(r.release) || !r.final || claims[r.release]?.nonce !== d.nonce) continue;
      if (!(await writeStatus(id, d.nonce, { state: 'uncertain', reason: REWRITTEN }))) continue; // not settled: keep the entry
      delete claims[r.release];
      d.rewritten = true;
      changed = true;
    }
    // a freed index may be another delivery's receipt: judge again (the rewritten ones now only as settled)
    if (changed) results = resolveDeliveries(items, steps, live, now, claims);
    let claimed = false;
    for (const [i, r] of results.entries()) {
      const d = items[i];
      if (!r.claim || d.rewritten || claims[r.claim.index] || ownIndex(claims, d.nonce) !== null || typeof r.claim.entry.createdAt !== 'string') continue;
      claims[r.claim.index] = r.claim.entry;
      claimed = true;
    }
    await save(); // the claims are on disk before any status that rests on them
    if (claimed) results = resolveDeliveries(items, steps, live, now, claims);
    for (const [i, r] of results.entries()) {
      const d = items[i];
      if (!r.final || d.rewritten || !['completed', 'failed', 'interrupted'].includes(r.state) || ownIndex(claims, d.nonce) === null) continue;
      const detail = typeof r.detail === 'string' && r.detail ? redact(r.detail) : '';
      // a completion keeps the step of its reply (from the live steps it was judged on), so the reply text can be shown by step
      const reply = r.state === 'completed' && Number.isInteger(r.replyStep) && r.replyStep >= 0 ? { replyStep: r.replyStep } : {};
      await writeStatus(id, d.nonce, { state: r.state, ...(detail ? { detail } : {}), ...reply });
    }
    return results;
  });
}
const NONCE = /^[a-zA-Z0-9_-]{12,80}$/;
async function readJson(file) {
  try { return { value: JSON.parse(await fsp.readFile(file, 'utf8')) }; } catch (e) { return e?.code === 'ENOENT' ? { missing: true } : { error: true }; }
}
// A delivery as it is on disk now, or null when it must be left alone (see reconcileClaims)
async function freshDelivery(id, nonce) {
  if (!NONCE.test(nonce || '')) return null;
  const rec = await readJson(path.join(dirOf(id), nonce + '.json')), st = await readJson(path.join(dirOf(id), nonce + '.status.json'));
  if (!isObj(rec.value) || st.error || (st.value !== undefined && (!isObj(st.value) || isSettledStatus(st.value)))) return null;
  const d = rec.value;
  if (d.outcome === 'failed' || d.nonce !== nonce) return null;
  const sentAt = Number.isSafeInteger(d.sentAt) ? d.sentAt : d.createdAt;
  if (!Number.isSafeInteger(sentAt)) return null;
  return { nonce, text: d.text, imageCount: d.imageCount, sentAt, outcome: d.outcome, baseStep: d.baseStep };
}
async function writeStatus(id, nonce, value) {
  if (!NONCE.test(nonce || '')) return false;
  try { await atomicWrite(path.join(dirOf(id), nonce + '.status.json'), JSON.stringify(value)); return true; } catch { return false; }
}
// A saved status that is the last word: completed / failed / interrupted, or uncertain because the turn was rewritten
export const isSettledStatus = (saved) => ['completed', 'failed', 'interrupted'].includes(saved?.state) || (saved?.state === 'uncertain' && saved.reason === REWRITTEN);

// A definite refusal (the request was turned down and nothing arrived: the record's outcome is 'failed') is settled as 'failed' under
// the claims lock, like every other final status, so it reads as the last word. attempt: the attempt that was refused. A record of
// another attempt, or a retry that has already begun (its attempt file exists), is left alone.
export async function settleRefusal(id, nonce, attempt) {
  if (!isConversationId(id) || typeof nonce !== 'string' || !NONCE.test(nonce)) return false;
  const dir = dirOf(id);
  try {
    return await withLock(dir, async () => {
      const d = (await readJson(path.join(dir, nonce + '.json'))).value;
      if (!isObj(d) || d.nonce !== nonce || d.outcome !== 'failed' || d.attempt !== attempt) return false;
      if (fs.existsSync(path.join(dir, `${nonce}.attempt-${attempt + 1}`))) return false;
      return writeStatus(id, nonce, { state: 'failed' });
    }, { name: LOCK });
  } catch { return false; }
}
// A retry of a refused nonce: the earlier 'failed' no longer stands. Removed under the claims lock, after the retry's attempt file
// exists, so a refusal being settled at the same moment cannot write it back afterwards (settleRefusal sees that file).
export async function clearRefusal(id, nonce) {
  if (!isConversationId(id) || typeof nonce !== 'string' || !NONCE.test(nonce)) return;
  const dir = dirOf(id);
  await withLock(dir, async () => { await fsp.rm(path.join(dir, nonce + '.status.json'), { force: true }); }, { name: LOCK });
}
