// Antigravity's side of the session viewer: where its transcripts live and how a transcript step becomes a chat row.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs.
//   <data root>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl, one step per line:
//   USER_INPUT (the user's words, wrapped in <USER_REQUEST>), PLANNER_RESPONSE (the model's text and/or tool_calls),
//   SYSTEM_MESSAGE (not the user's words) and other step types, which are left out.
import fs from 'node:fs';
import path from 'node:path';
import { antigravityRoot, transcriptPath, conversationDir } from './antigravity-store.mjs';
import { t } from './i18n.mjs';
import { countAttachments, countMarkers, resolveDeliveries, sameWords } from './antigravity-receipts.mjs';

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
// Both sources are reduced to the same list of steps for lib/antigravity-receipts.mjs, which owns the receipt rules (R1 to R4):
//   { index, kind: 'user' | 'reply' | 'error', text, media, at (ms | null), createdAt (the app's own string | null), detail }
//   · live: the app's own steps (GetCascadeTrajectorySteps): USER_INPUT, PLANNER_RESPONSE and ERROR_MESSAGE, which the transcript
//     file never records; media = the attachments that pass R4
//   · the transcript file: used only when the app cannot be asked; whole-second times, media = the uploaded-image paths that pass R4
export function stepsFromTranscript(records, conversationId) {
  const out = [];
  (Array.isArray(records) ? records : []).forEach((x, i) => {
    if (!x || typeof x !== 'object') return;
    const index = Number.isInteger(x.step_index) ? x.step_index : i, at = Date.parse(x.created_at);
    const base = { index, at: Number.isFinite(at) ? at : null, createdAt: null, media: 0, text: '', detail: '' };
    if (x.type === 'USER_INPUT' && x.source !== 'SYSTEM' && x.source !== 'MODEL') {
      out.push({ ...base, kind: 'user', text: sameWords(userMessageText(x)), media: countMarkers(conversationId, textOf(x.content)) });
    } else if (x.type === 'PLANNER_RESPONSE') out.push({ ...base, kind: 'reply' });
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
export function stepsFromRpc(raw, offset = 0, conversationId) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((s, i) => {
    if (!isObj(s)) return;
    const info = isObj(s.metadata?.sourceTrajectoryStepInfo) ? s.metadata.sourceTrajectoryStepInfo : {};
    const index = Number.isInteger(info.stepIndex) && info.stepIndex >= 0 ? info.stepIndex : offset + i;
    const createdAt = typeof s.metadata?.createdAt === 'string' ? s.metadata.createdAt : null, at = Date.parse(createdAt);
    const base = { index, at: Number.isFinite(at) ? at : null, createdAt: Number.isFinite(at) ? createdAt : null, media: 0, text: '', detail: '' };
    if (s.type === 'CORTEX_STEP_TYPE_USER_INPUT') {
      // every user input ends the turn before it, even one whose content cannot be read (then it has no words and no images, so it
      // is nobody's receipt)
      const input = isObj(s.userInput) ? s.userInput : {};
      const items = Array.isArray(input.items) ? input.items : [];
      const words = items.map((it) => (isObj(it) && typeof it.text === 'string' ? it.text : '')).filter(Boolean).join('\n');
      out.push({ ...base, kind: 'user', text: sameWords(userText(words)), media: countAttachments(conversationId, input.media) });
    } else if (s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE') out.push({ ...base, kind: 'reply' });
    else if (s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') out.push({ ...base, kind: 'error', detail: errorExcerpt(s.errorMessage?.error?.userErrorMessage) });
  });
  return out;
}

// The adapter contract (lib/terminal-delivery.mjs): one delivery against transcript records, nothing live. Never "completed".
export const terminalState = (records, delivery) =>
  resolveDeliveries([delivery], stepsFromTranscript(records, delivery?.conversationId), null, Number(delivery?.now) || Date.now())[0].state;

// Wording for a message handed to Antigravity's internal interface
export const terminalLabel = (state, { detail } = {}) =>
  ({
    waiting_receipt: t('Sent to Antigravity. Waiting for the conversation to show it.'),
    completed: t('Antigravity has finished replying.'),
    working: detail ? t('Antigravity reported an error and is still working: {detail}', { detail }) : t('Antigravity is working. Waiting for its reply…'),
    failed: detail
      ? t('Antigravity replied with an error: {detail}', { detail })
      : t('The message could not be sent to Antigravity. Nothing arrived in the conversation.'),
    interrupted: t('Another message ended this wait. Check the conversation.'),
    // the only detail an uncertain delivery carries is the rewritten-turn sentence (lib/antigravity-receipts.mjs)
    uncertain: detail || t('The conversation has not shown this message. Check Antigravity before sending it again.'),
  })[state] || t('Waiting for the conversation to update.');
