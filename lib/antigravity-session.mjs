// Antigravity's side of the session viewer: where its transcripts live and how a transcript step becomes a chat row.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs.
//   <data root>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl, one step per line:
//   USER_INPUT (the user's words, wrapped in <USER_REQUEST>), PLANNER_RESPONSE (the model's text and/or tool_calls),
//   SYSTEM_MESSAGE (not the user's words) and other step types, which are left out.
import fs from 'node:fs';
import path from 'node:path';
import { antigravityRoot, transcriptPath } from './antigravity-store.mjs';

export const transcriptRoot = () => path.join(antigravityRoot(), 'brain');

// A transcript file that is recognisably this agent's (used when a session record does not say which agent it is)
export const ownsTranscript = (file) => /[\\/]\.system_generated[\\/]logs[\\/]transcript_full\.jsonl$/.test(file || '');

// The only file a conversation may be read from is transcriptPath(id), whatever a state file claims. Neither that file nor any
// folder on the way down from brain/<id> may be a symlink: otherwise conversation A could show B's transcript.
export function allowsTranscript(realFile, id) {
  try {
    const want = transcriptPath(id);
    if (!want) return false;
    const conversationDir = path.join(transcriptRoot(), id);
    for (let p = want; ; p = path.dirname(p)) {
      if (fs.lstatSync(p).isSymbolicLink()) return false;
      if (p === conversationDir) break;
    }
    return realFile === fs.realpathSync(want);
  } catch {
    return false;
  }
}

// What the user wrote. Every complete <ADDITIONAL_METADATA> block (and an unfinished one at the end) is the app's, not the user's.
// Then: the body of the first complete <USER_REQUEST>; or, if it was cut off, what follows the opening tag; or, with no wrapper
// at all (a message sent from FolioPier arrives like that), the remaining text.
function userText(content) {
  const rest = content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').replace(/<ADDITIONAL_METADATA[\s\S]*$/, '');
  const open = rest.indexOf('<USER_REQUEST>');
  if (open < 0) return rest.trim();
  const body = rest.slice(open + '<USER_REQUEST>'.length), close = body.indexOf('</USER_REQUEST>');
  return (close >= 0 ? body.slice(0, close) : body).trim();
}

// Text of a content value that is a string or a list of { text } parts; anything else (null parts, numbers) is ignored
function textOf(content) {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).map(p => (p && typeof p === 'object' && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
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
