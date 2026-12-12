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

// The only file a conversation may be read from is transcriptPath(id), whatever a state file claims.
export function allowsTranscript(realFile, id) {
  try {
    const want = transcriptPath(id);
    return Boolean(want) && realFile === fs.realpathSync(want);
  } catch {
    return false;
  }
}

// What the user wrote: the text inside <USER_REQUEST> (the app adds metadata after it); without the wrapper, the text minus any metadata block
function userText(content) {
  const open = content.indexOf('<USER_REQUEST>'), close = content.lastIndexOf('</USER_REQUEST>');
  if (open >= 0 && close > open) return content.slice(open + '<USER_REQUEST>'.length, close).trim();
  return content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
}

// Returns the per-line reader for parseTranscript(). ctx: { add(kind, body, id, at), tool(name), parts(content) }
export function transcriptReader(_records, { add, tool, parts }) {
  return (x) => {
    if (!x || typeof x !== 'object') return;
    const text = typeof x.content === 'string' ? x.content : parts(x.content);
    const id = Number.isInteger(x.step_index) ? 'agy-step-' + x.step_index : null;
    if (x.type === 'USER_INPUT' && x.source !== 'SYSTEM' && x.source !== 'MODEL') add('user', userText(text), id, x.created_at);
    else if (x.type === 'PLANNER_RESPONSE') {
      add('assistant', text, id, x.created_at);
      for (const call of Array.isArray(x.tool_calls) ? x.tool_calls : []) tool(call?.name);
    }
  };
}
