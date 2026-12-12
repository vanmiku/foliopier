// Antigravity's side of the session viewer: where its transcripts live and how a transcript step becomes a chat row.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs.
//   <data root>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl, one step per line:
//   USER_INPUT (the user's words, wrapped in <USER_REQUEST>), PLANNER_RESPONSE (the model's text and/or tool_calls),
//   SYSTEM_MESSAGE (not the user's words) and other step types, which are left out.
import fs from 'node:fs';
import path from 'node:path';
import { antigravityRoot, transcriptPath, conversationDir } from './antigravity-store.mjs';
import { t } from './i18n.mjs';

export const transcriptRoot = () => path.join(antigravityRoot(), 'brain');

// A transcript file that is recognisably this agent's (used when a session record does not say which agent it is)
export const ownsTranscript = (file) => /[\\/]\.system_generated[\\/]logs[\\/]transcript_full\.jsonl$/.test(file || '');

// Only an explicitly idle conversation can expire by age: busy, waiting and unknown ones never do (lib/sessions.mjs asks this for
// sessions that no discoverer vouched for yet, e.g. a hook file written during the discovery cache window)
export const expiresByAge = (state) => state === 'idle';

// The only file a conversation may be read from is transcriptPath(id), whatever a state file claims. Neither that file nor any
// folder on the way down from brain/<id> may be a symlink: otherwise conversation A could show B's transcript.
// Both paths are built from the same canonical id (conversationDir / transcriptPath), so the folder is always above the file.
export function allowsTranscript(realFile, id) {
  try {
    const want = transcriptPath(id), dir = conversationDir(id);
    if (!want || !dir || !plainPathBelow(dir, want)) return false;
    return realFile === fs.realpathSync(want);
  } catch {
    return false;
  }
}

// Is `file` strictly below `top`, with no symlink at `top` or at any step down to `file`? Bounded by construction: it walks the
// finite list of path segments between the two and never climbs; a `top` that is not above `file` (another
// folder, the file itself) is simply false.
export function plainPathBelow(top, file) {
  try {
    const rel = path.relative(top, file);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
    let p = top;
    for (const part of ['', ...rel.split(path.sep)]) {
      if (part) p = path.join(p, part);
      if (fs.lstatSync(p).isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// What the user wrote. The request boundaries are found on the raw text first (a metadata block inside the request, or an
// opening tag inside metadata, must not move them); the app's <ADDITIONAL_METADATA> blocks are cut out of what is left.
//   the body of the first complete <USER_REQUEST>; or, if it was cut off, what follows the opening tag up to the first
//   metadata tag; or, with no wrapper at all (a message sent from FolioPier arrives like that), the whole text minus metadata.
function userText(content) {
  const ranges = []; // [start, end) of every complete metadata block, and of an unfinished one at the end
  const blocks = /<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g;
  for (let m; (m = blocks.exec(content)); ) ranges.push([m.index, m.index + m[0].length]);
  const open = content.indexOf('<ADDITIONAL_METADATA', ranges.at(-1)?.[1] ?? 0);
  if (open >= 0) ranges.push([open, content.length]);
  const inside = (i) => ranges.some(([from, to]) => i >= from && i < to);
  const find = (tag, from) => { for (let i = content.indexOf(tag, from); i >= 0; i = content.indexOf(tag, i + 1)) if (!inside(i)) return i; return -1; };
  const without = (from, to) => { // content[from, to) minus the metadata inside it
    let out = '', pos = from;
    for (const [a, b] of ranges) { if (b <= from || a >= to) continue; if (a > pos) out += content.slice(pos, a); pos = Math.max(pos, b); }
    return pos < to ? out + content.slice(pos, to) : out;
  };
  const start = find('<USER_REQUEST>', 0);
  if (start < 0) return without(0, content.length).trim();
  const bodyFrom = start + '<USER_REQUEST>'.length, end = find('</USER_REQUEST>', bodyFrom);
  if (end >= 0) return without(bodyFrom, end).trim();
  return content.slice(bodyFrom, ranges.find(([from]) => from >= bodyFrom)?.[0] ?? content.length).trim();
}

// Text of a content value that is a string or a list of parts: only text parts count (a tool_result and the like are not
// messages), and parts that are not objects are ignored
const TEXT_PARTS = ['text', 'input_text', 'output_text'];
function textOf(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : [])
    .map(p => (p && typeof p === 'object' && TEXT_PARTS.includes(p.type) && typeof p.text === 'string' ? p.text : ''))
    .filter(Boolean).join('\n');
}

// Returns the per-line reader for parseTranscript(). ctx: { add(kind, body, id, at), tool(name) }
// A record that cannot be read is skipped on its own; the conversation around it still shows.
export function transcriptReader(_records, { add, tool }) {
  return (x) => {
    try {
      if (!x || typeof x !== 'object') return;
      const id = Number.isInteger(x.step_index) ? 'agy-step-' + x.step_index : null;
      const at = typeof x.created_at === 'string' ? x.created_at : null;
      if (x.type === 'USER_INPUT' && x.source !== 'SYSTEM' && x.source !== 'MODEL') add('user', userText(textOf(x.content)), id, at);
      else if (x.type === 'PLANNER_RESPONSE') {
        add('assistant', textOf(x.content), id, at);
        for (const call of Array.isArray(x.tool_calls) ? x.tool_calls : []) if (call && typeof call.name === 'string') tool(call.name);
      }
    } catch {}
  };
}

// What the user sees of one USER_INPUT record: the same extraction the chat rows use (wrapper and metadata cut away)
export const userMessageText = (x) => userText(textOf(x?.content));

// ---------- where a message sent from FolioPier got to ----------
// A delivery is { text, imageCount?, sentAt (ms, taken just before the request left), baseStep?, outcome?, nonce? }:
//   outcome 'failed' = the interface turned it down, nothing arrived (final); 'uncertain' / 'pending' = it may or may not have landed.
// Both sources are reduced to the same list of steps: { index, kind: 'user' | 'reply' | 'error', text, media, at (ms | null), detail }
//   · live: the app's own steps (GetCascadeTrajectorySteps): USER_INPUT, PLANNER_RESPONSE and ERROR_MESSAGE, which the transcript
//     file never records
//   · the transcript file: used only when the app cannot be asked; it never proves that a turn is over
// A step counts as a delivery's receipt only if it comes strictly after the submission (its own time is not before sentAt; with no
// time, its index is not below the step count seen just before sending), has the same words and, when images went along, shows an
// uploaded attachment; one step is the receipt of one delivery only. The turn of a receipt runs up to the next USER_INPUT.
const sameWords = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
const MEDIA_MARK = /uploaded_media_/g; // the app writes the path of an uploaded image into the message's metadata

export function stepsFromTranscript(records) {
  const out = [];
  (Array.isArray(records) ? records : []).forEach((x, i) => {
    if (!x || typeof x !== 'object') return;
    const index = Number.isInteger(x.step_index) ? x.step_index : i, at = Date.parse(x.created_at);
    if (x.type === 'USER_INPUT' && x.source !== 'SYSTEM' && x.source !== 'MODEL') {
      out.push({ index, kind: 'user', text: sameWords(userMessageText(x)), media: (textOf(x.content).match(MEDIA_MARK) || []).length, at: Number.isFinite(at) ? at : null, detail: '' });
    } else if (x.type === 'PLANNER_RESPONSE') out.push({ index, kind: 'reply', text: '', media: 0, at: Number.isFinite(at) ? at : null, detail: '' });
  });
  return out;
}

// A short, safe piece of the message the app shows for a failed turn: one line, no control characters, bounded. Nothing else of the
// error (its full text carries request headers) is ever read.
export function errorExcerpt(raw, max = 200) {
  if (typeof raw !== 'string') return '';
  const line = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// offset: the index of raw[0] when the list starts there (a step that does not say its own index gets offset + its position)
export function stepsFromRpc(raw, offset = 0) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((s, i) => {
    if (!isObj(s)) return;
    const info = isObj(s.metadata?.sourceTrajectoryStepInfo) ? s.metadata.sourceTrajectoryStepInfo : {};
    const index = Number.isInteger(info.stepIndex) && info.stepIndex >= 0 ? info.stepIndex : offset + i, at = Date.parse(s.metadata?.createdAt);
    const base = { index, at: Number.isFinite(at) ? at : null, media: 0, text: '', detail: '' };
    if (s.type === 'CORTEX_STEP_TYPE_USER_INPUT' && isObj(s.userInput)) {
      const items = Array.isArray(s.userInput.items) ? s.userInput.items : [];
      const words = items.map((it) => (isObj(it) && typeof it.text === 'string' ? it.text : '')).filter(Boolean).join('\n');
      const media = Array.isArray(s.userInput.media) ? s.userInput.media.filter(isObj).length : 0;
      out.push({ ...base, kind: 'user', text: sameWords(userText(words)), media: media || (words.match(MEDIA_MARK) || []).length });
    } else if (s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') out.push({ ...base, kind: 'reply' });
    else if (s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') out.push({ ...base, kind: 'error', detail: errorExcerpt(s.errorMessage?.error?.userErrorMessage) });
  });
  return out;
}

// → one { state, detail? } per delivery, in the same order. live: { idle } when the app was just asked (idle = the conversation is idle
// right now with no step waiting for the user), or null when it could not be: then nothing is ever "completed".
//   waiting_receipt → (the words show up) → working → (idle now, and a reply or an error in this turn) → completed | failed
//   a later message of the user before any reply: interrupted
//   no receipt: failed when the interface turned it down; uncertain when the send itself was unsure or 120 s passed
export function resolveDeliveries(deliveries, steps, live, now = Date.now()) {
  const claimed = new Set(), order = deliveries.map((d, i) => i).sort((a, b) => (deliveries[a].sentAt || 0) - (deliveries[b].sentAt || 0));
  const out = new Array(deliveries.length);
  for (const i of order) {
    const d = deliveries[i], sentAt = Number(d.sentAt) || 0, want = sameWords(d.text), images = Number(d.imageCount) || 0;
    if (d.outcome === 'failed') { out[i] = { state: 'failed' }; continue; }
    const base = Number.isInteger(d.baseStep) ? d.baseStep : null;
    const receipt = steps.findIndex((s) => s.kind === 'user' && !claimed.has(s.index) && s.text === want
      && (images ? s.media > 0 : true) && (!images && !want ? false : true)
      && (s.at !== null ? s.at >= sentAt : base !== null && s.index >= base));
    if (receipt < 0) {
      out[i] = { state: d.outcome === 'uncertain' || d.outcome === 'pending' || now - sentAt >= 120000 ? 'uncertain' : 'waiting_receipt' };
      continue;
    }
    claimed.add(steps[receipt].index);
    let end = steps.length;
    for (let k = receipt + 1; k < steps.length; k++) if (steps[k].kind === 'user') { end = k; break; }
    const turn = steps.slice(receipt + 1, end), error = turn.find((s) => s.kind === 'error');
    if (live?.idle && error) out[i] = { state: 'failed', detail: error.detail };
    else if (live?.idle && turn.some((s) => s.kind === 'reply')) out[i] = { state: 'completed' };
    else if (end < steps.length && !turn.some((s) => s.kind === 'reply' || s.kind === 'error')) out[i] = { state: 'interrupted' };
    else out[i] = { state: 'working' };
  }
  return out;
}

// The adapter contract (lib/terminal-delivery.mjs): one delivery against transcript records, nothing live. Never "completed".
export const terminalState = (records, delivery) => resolveDeliveries([delivery], stepsFromTranscript(records), null, Number(delivery?.now) || Date.now())[0].state;

// Wording for a message handed to Antigravity's internal interface
export const terminalLabel = (state, { detail } = {}) =>
  ({
    waiting_receipt: t('Sent to Antigravity. Waiting for the conversation to show it.'),
    working: t('Antigravity is working. Waiting for its reply…'),
    completed: t('Antigravity has finished replying.'),
    failed: detail
      ? t('Antigravity replied with an error: {detail}', { detail })
      : t('The message could not be sent to Antigravity. Nothing arrived in the conversation.'),
    interrupted: t('Another message ended this wait. Check the conversation.'),
    uncertain: t('The conversation has not shown this message. Check Antigravity before sending it again.'),
  })[state] || t('Waiting for the conversation to update.');
