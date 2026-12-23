// OpenClaw's side of the session viewer. lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs. Nothing is ever
// sent to it from here.
import fs from 'node:fs';
import path from 'node:path';
import { t } from './i18n.mjs';
import { DB_NAME, agentsRoot, session, transcript } from './openclaw-store.mjs';

export const transcriptRoot = agentsRoot;
export const isTranscriptName = name => name === DB_NAME || name.endsWith('.jsonl');
export const readTranscript = (file, bytes, head, id) => transcript(file, id, bytes, head);
export const transcriptStamp = (file, id) => session(id);
export const ownsTranscript = file => typeof file === 'string' && path.resolve(file).startsWith(agentsRoot() + path.sep);
// the folder also keeps deleted and automatic conversations: only the file its list names for this one
export function allowsTranscript(real, id) {
  try { return fs.realpathSync(session(id).file) === real; } catch { return false; }
}

export function transcriptReader(_records, { add, tool }) {
  return x => {
    if (x?.type !== 'message') return;
    const at = x.at ? new Date(x.at).toISOString() : null;
    if (x.role === 'user') return add('user', x.text || t('{n} image|{n} images', { n: x.files }), x.id, at); // pictures alone still are a message
    x.content.forEach((p, i) => { if (p.type === 'text') add('assistant', p.text, x.id && `${x.id}:${i}`, at); else tool(p.name); });
  };
}
