// DeepSeek Harness's side of the session viewer: how an event becomes a chat row, and where a session stands.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs. Nothing is ever sent to it from here.
import path from 'node:path';
import { sessionsRoot, isLogName, readLog } from './deepseek-store.mjs';

export const transcriptRoot = sessionsRoot;
export const isTranscriptName = isLogName;
export const readTranscript = (file, bytes, head) => readLog(file, bytes, { head }).text;
export const ownsTranscript = file => typeof file === 'string' && path.resolve(file).startsWith(sessionsRoot() + path.sep);

// Only what a person typed: the same event also carries text the harness adds (rule files, notices, results of background commands).
// surfaceOp: anything but 'append' rewrites the model's own view (compaction), not the conversation.
const shown = x => !x.surfaceOp || x.surfaceOp === 'append';
export const isUserText = x => x?.type === 'user/message' && shown(x) && x.data?.source?.kind === 'user';
export function transcriptReader(_records, { add, tool, parts }) {
  return x => {
    if (!x || typeof x !== 'object' || !x.data) return;
    const at = Number.isFinite(x.time) ? new Date(x.time).toISOString() : null, id = Number.isInteger(x.seq) ? `e${x.seq}` : undefined;
    if (isUserText(x)) add('user', parts(x.data.content), id, at);
    else if (x.type === 'assistant/message' && shown(x)) add('assistant', parts(x.data.message?.content), id, at);
    else if (x.type === 'tool/call') tool(x.data.name);
  };
}
// 'needs_input' (a question or an approval of its own is open), 'busy' (a turn is running), 'idle', or null: nothing to tell from
export function turnState(records) {
  let state = null;
  const open = new Set();
  for (const x of records) {
    const d = x?.data;
    if (x?.type === 'turn/start') { state = 'busy'; open.clear(); }
    else if (x?.type === 'turn/end') { state = 'idle'; open.clear(); }
    else if (x?.type === 'approval/asked') open.add('a' + d?.id);
    else if (x?.type === 'approval/decided') open.delete('a' + d?.id);
    else if (x?.type === 'tool/call' && d?.name === 'ask_user_question') open.add('q' + d.callId);
    else if (x?.type === 'tool/result') open.delete('q' + d?.message?.toolCallId);
    else if (state === null && (x?.type === 'step/start' || x?.type === 'assistant/message')) state = 'busy'; // the turn began before what was read
  }
  return state === 'busy' && open.size ? 'needs_input' : state;
}
