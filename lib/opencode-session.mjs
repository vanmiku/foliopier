// OpenCode's side of the session viewer. lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs.
import path from 'node:path';
import { t } from './i18n.mjs';
import { dataHome, isStoreName, rootSession, session, transcript } from './opencode-store.mjs';

export const transcriptRoot = dataHome;
export const isTranscriptName = isStoreName;
export const readTranscript = (file, bytes, head, id) => transcript(file, id, bytes, head);
export const transcriptStamp = (file, id) => session(file, id);
export const ownsTranscript = file => typeof file === 'string' && isStoreName(path.basename(file)) && path.resolve(file).startsWith(dataHome() + path.sep);
// published by a subagent: it belongs to the conversation the user is in
export const publicationVersion = ver => {
  const root = ver.session && rootSession(ver.session);
  return !root || root.id === ver.session ? ver : { ...ver, session: root.id };
};

export function transcriptReader(_records, { add, tool }) {
  return x => {
    if (x?.type !== 'message') return;
    const at = x.at ? new Date(x.at).toISOString() : null;
    if (x.role === 'user') return add('user', x.text.trim() ? x.text : x.files ? t('{n} image|{n} images', { n: x.files }) : '', x.id, at); // pictures alone still are a message
    if (x.role !== 'assistant') return;
    // text and tool calls take turns inside one message
    (x.content || []).forEach((p, i) => { if (p.type === 'text') add('assistant', p.text, `${x.id}:${i}`, at); else tool(p.name); });
  };
}

// Wording for a message handed to OpenCode's local service (lib/opencode-send.mjs)
export const terminalLabel = (state, { detail } = {}) =>
  ({
    waiting_receipt: t('Sent to OpenCode. Waiting for the conversation to show it.'),
    queued: t('Queued in OpenCode. It goes out when the current turn ends.'),
    working: t('OpenCode is working. Waiting for its reply…'),
    completed: t('OpenCode has finished replying.'),
    failed: detail ? t('OpenCode stopped with an error: {detail}', { detail }) : t('The message could not be sent to OpenCode. Nothing arrived in the conversation.'),
    interrupted: t('Message delivered. OpenCode was stopped before finishing.'),
    uncertain: detail || t('The conversation has not shown this message. Check OpenCode before sending it again.'),
  })[state] || t('Waiting for the conversation to update.');
