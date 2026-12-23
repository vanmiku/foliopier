// Grok Build's side of the session viewer. lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs. Nothing is ever
// sent to it from here. One record per line: { role, message: { content: [text | tool_use] } }, and { type: 'turn_ended' } after each turn.
import path from 'node:path';
import { t } from './i18n.mjs';
import { sessions, transcriptsRoot } from './grok-store.mjs';

export const transcriptRoot = transcriptsRoot;
export const ownsTranscript = file => typeof file === 'string' && path.resolve(file).startsWith(transcriptsRoot() + path.sep) && file.includes(`${path.sep}agent-transcripts${path.sep}`);
// the folder keeps deleted conversations and helpers' ones too: only the file of a conversation that is listed
export const allowsTranscript = (real, id) => ownsReal(real) && path.basename(real) === `${id}.jsonl` && sessions().some(s => s.id === id);
const ownsReal = real => path.basename(path.dirname(path.dirname(real))) === 'agent-transcripts';

// "Wednesday, Dec 23, 2026, 9:41 PM (UTC+1)": to the minute, and only on the user's own messages
function sentAt(raw) {
  const m = /<timestamp>\w+, (\w{3} \d{1,2}, \d{4}), (\d{1,2}:\d{2}\s[AP]M) \(UTC(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\)<\/timestamp>/.exec(raw);
  const at = m && Date.parse(`${m[1]} ${m[2].replace(/\s/g, ' ')} UTC`);
  if (!Number.isFinite(at) || !m) return null;
  return new Date(at - (m[3] === '-' ? -1 : 1) * (Number(m[4] || 0) * 60 + Number(m[5] || 0)) * 60_000).toISOString();
}
// What the user typed stands in <user_query>; around it are the time, attached files and notes the app adds by itself
export function userMessage(raw) {
  const said = [...raw.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map(m => m[1].trim());
  if (!said.length) return /^\s*</.test(raw) ? null : { text: raw.trim(), at: null }; // a notice of its own, not a message
  if (said.every(x => x.startsWith('<summary_request>'))) return null;
  const files = (raw.slice(0, raw.indexOf('<user_query>')).match(/^\[(?:Image|File(?:: [^\]\n]*)?)\]$/gm) || []).length;
  return { text: said.filter(Boolean).join('\n\n') || (files ? t('{n} image|{n} images', { n: files }) : ''), at: sentAt(raw) };
}
export function transcriptReader(_records, { add, tool, parts }) {
  return x => {
    const content = x?.message?.content;
    if (x?.role === 'user') {
      const m = userMessage(parts(content));
      if (m) add('user', m.text, undefined, m.at);
    } else if (x?.role === 'assistant' && Array.isArray(content)) for (const p of content) {
      // "[REDACTED]" stands where the model's reasoning was
      if (p?.type === 'text' && typeof p.text === 'string') add('assistant', p.text.replace(/(?:^|\n+)\[REDACTED\]\s*$/, ''));
      else if (p?.type === 'tool_use') tool(p.name);
    }
  };
}
