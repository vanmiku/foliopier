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

// Where a message sent from FolioPier got to, from the transcript alone (lib/terminal-delivery.mjs contract: (records, delivery)).
//   delivery: { text, sentAt (ms), outcome?: 'failed' (the interface refused it: nothing was delivered), status?: the conversation's
//   state now ('idle' | 'busy' | 'needs_input' | 'ended' | 'unknown'), now? }
// A message counts as delivered only when the same words show up as a USER_INPUT after sentAt: no receipt, no 'delivered'.
//   waiting_receipt → (a USER_INPUT with the same words) → working → (a PLANNER_RESPONSE, then the conversation idle) → completed
//   no receipt for 120 s → uncertain; the interface refused it and nothing arrived → failed
const sameWords = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
export function terminalState(records, delivery) {
  const sentAt = Number(delivery?.sentAt ?? delivery?.createdAt) || 0, now = Number(delivery?.now) || Date.now();
  const want = sameWords(delivery?.text);
  const list = Array.isArray(records) ? records : [];
  let receipt = -1, receiptAt = 0;
  for (let i = 0; i < list.length && receipt < 0; i++) {
    const x = list[i];
    if (!x || typeof x !== 'object' || x.type !== 'USER_INPUT' || x.source === 'SYSTEM' || x.source === 'MODEL') continue;
    const at = Date.parse(x.created_at);
    if (!Number.isFinite(at) || at < sentAt - 1000) continue;
    if (sameWords(userMessageText(x)) === want) { receipt = i; receiptAt = at; }
  }
  if (receipt < 0) return delivery?.outcome === 'failed' ? 'failed' : now - sentAt > 120000 ? 'uncertain' : 'waiting_receipt';
  const replied = list.slice(receipt + 1).some((x) => x && typeof x === 'object' && x.type === 'PLANNER_RESPONSE');
  const quiet = delivery?.status === 'idle' || delivery?.status === 'ended';
  // idle again after a reply = done; idle with no reply at all for a minute (stopped, cancelled) is also an end, not an endless wait
  return quiet && (replied || now - receiptAt > 60000) ? 'completed' : 'working';
}

// Wording for a message handed to Antigravity's internal interface
export const terminalLabel = (state) =>
  ({
    waiting_receipt: t('Sent to Antigravity. Waiting for the conversation to show it.'),
    working: t('Antigravity is working. Waiting for its reply…'),
    completed: t('Antigravity has finished replying.'),
    failed: t('The message could not be sent to Antigravity. Nothing arrived in the conversation.'),
    uncertain: t('The conversation has not shown this message. Check Antigravity before sending it again.'),
  })[state] || t('Waiting for the conversation to update.');
