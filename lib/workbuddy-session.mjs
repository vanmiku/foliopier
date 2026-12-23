// WorkBuddy's side of the session viewer: where its transcripts live and how a record becomes a chat row.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs. Nothing is ever sent to WorkBuddy, so there is no
// terminal or app part here.
import path from 'node:path';
import { transcriptRoots as roots, projectFolder as folder } from './workbuddy-store.mjs';

export const transcriptRoots = roots;
export const transcriptRoot = () => roots()[0];
export const projectFolder = folder;
// A version published from a dated folder belongs to the same project as its conversation
export const publicationVersion = ver => {
  const cwd = folder(ver.cwd);
  return cwd === ver.cwd ? ver : { ...ver, cwd };
};
export const ownsTranscript = (file) => typeof file === 'string' && roots().some((root) => path.resolve(file).startsWith(root + path.sep));

// What the user typed. WorkBuddy puts several <system-reminder> blocks in front of it and the text itself in <user_query>.
// Messages it adds on its own (a background task finished) are marked isMeta and are not the user's.
export function userText(record, parts) {
  if (record.providerData?.isMeta) return '';
  const text = parts(record.content).replace(/^\s*(?:<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>\s*)+/, '');
  const query = /^\s*<user_query>([\s\S]*)<\/user_query>/.exec(text);
  return (query ? query[1] : text).trim();
}
export function transcriptReader(_records, { add, tool, parts }) {
  return (x) => {
    if (!x || typeof x !== 'object') return;
    const at = Number.isFinite(x.timestamp) ? new Date(x.timestamp).toISOString() : null;
    if (x.type === 'message' && x.role === 'user') add('user', userText(x, parts), x.id, at);
    else if (x.type === 'message' && x.role === 'assistant') add('assistant', parts(x.content), x.id, at);
    else if (x.type === 'function_call') tool(x.name);
  };
}
// Where the conversation stands, from the end of its transcript: 'needs_input' (one of its choice questions has no answer yet),
// 'idle' (the turn is over: WorkBuddy closes a turn with these records) or 'busy'. null: nothing to tell from.
export function turnState(records) {
  let state = null;
  const asked = new Set();
  for (const x of records) {
    if (!x || typeof x !== 'object') continue;
    if (x.type === 'function_call') {
      state = 'busy';
      if (x.name === 'AskUserQuestion') asked.add(x.callId);
    } else if (x.type === 'function_call_result') {
      state = 'busy';
      asked.delete(x.callId);
    } else if (x.type === 'message' || x.type === 'reasoning') {
      state = 'busy';
      if (x.role === 'user') asked.clear(); // a new message ends whatever the last turn was waiting for
    } else if (x.type === 'acp-terminal-state' || x.type === 'context-usage') {
      state = 'idle';
      if (x.type === 'acp-terminal-state') asked.clear();
    }
  }
  return state === 'busy' && asked.size ? 'needs_input' : state;
}
