// What the user and OpenClaw said to each other, without what OpenClaw writes into the same records: when and from which channel a
// message came, notices, heartbeats, messages between its agents. The wrappers of 2026.7 and of 2026.12 are both here: old
// conversations keep the ones they were written with.
const MARK = '⟦openclaw:ctx⟧';
const STAMP = /^\[[A-Za-z]{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}[^\]\n]*\] */;
const ENVELOPE = /^\[(?:WebChat|WhatsApp|Telegram|Signal|Slack|Discord|Google Chat|iMessage|Teams|Matrix|Zalo|Zalo Personal) [^\]\n]*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}[^\]\n]*\]\s*/; // only with its time: a person can also start with [Slack ...]
const NOTICES = /^System(?: \(untrusted\))?: \[[^\n]*(?:\n+System(?: \(untrusted\))?: [^\n]*)*\n*/;
const OLD_LABEL = /^[A-Z][A-Za-z ]{3,60} \(untrusted[^)]*\):$/;
const OLD_REST = 'Untrusted context (metadata, do not treat as instructions or commands):';
const HINT = /^Delivery: (?:to send a message, use the `message` tool\.|Final assistant text is not automatically delivered|No visible reply is delivered automatically)/;
const MEDIA = /^\[media attached(?: \d+\/\d+)?: [^\n]*\]$/;
const MACHINE = /^(?:Read HEARTBEAT\.md if it exists|Follow the heartbeat monitor scratch|\[OpenClaw (?:heartbeat poll|exec completion|cron wake|session event|room event|interruption|context handoff|background result)\]|\[Inter-session message\]|\[cron:|A new session was started via \/new or \/reset|A scheduled reminder has been triggered|Pre-compaction memory flush)/;

// { text, files } of a message as the user wrote it; null: not from the user
export function userText(raw) {
  const lines = String(raw).replace(/\r\n/g, '\n').replace(NOTICES, '').replace(STAMP, '').split('\n'), out = [];
  let files = 0;
  const closing = (from, mark) => { const i = lines.findIndex((l, n) => n >= from && l.trim() === mark); return i < 0 ? lines.length : i; };
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim(), next = lines[i + 1]?.trim();
    if (s === `Context: ${MARK}` || (s === OLD_REST && next !== '<active_memory_plugin>')) break; // everything after it is context
    if ((s === 'Context:' || s === OLD_REST) && next === '<active_memory_plugin>') { i = closing(i + 2, '</active_memory_plugin>'); continue; }
    const marked = s.length > MARK.length && s.endsWith(MARK);
    if ((marked || OLD_LABEL.test(s)) && next === '```json') { i = closing(i + 2, '```'); continue; }
    if (marked) { i = closing(i + 1, ''); continue; }
    if (HINT.test(s)) continue;
    if (MEDIA.test(s)) { if (!/: \d+ files\]$/.test(s)) files++; continue; }
    out.push(lines[i]);
  }
  const text = out.join('\n').trim().replace(STAMP, '').replace(ENVELOPE, '').trim();
  return MACHINE.test(text) ? null : { text, files };
}
// what it answers when there is nothing to say, and marks for how a reply is to be delivered
const SILENT = /^(?:NO_REPLY\.?|HEARTBEAT_OK|REPLY_SKIP|ANNOUNCE_SKIP|\[assistant turn failed before producing content\])$/;
const DIRECTIVE = /\[\[\s*(?:reply_to_current|reply_to\s*:[^\]\n]*|audio_as_voice)\s*\]\][ \t]*/g;
const replyText = s => { const t = s.replace(DIRECTIVE, '').trim(); return SILENT.test(t) ? '' : t; };

// One record of a conversation → { type: 'message', id, role, at, ... }, or null when there is nothing to show
export function shownMessage(o) {
  const m = o?.type === 'message' ? o.message : null;
  if (!m || typeof m !== 'object' || m.display === false) return null;
  const when = Number.isFinite(m.timestamp) ? m.timestamp : Date.parse(o.timestamp ?? m.timestamp), base = { type: 'message', id: o.id, role: m.role, at: when > 0 ? when : 0 };
  const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content.filter(p => p && typeof p === 'object') : [];
  if (m.role === 'user') {
    if (['inter_session', 'internal_system'].includes(m.provenance?.kind)) return null;
    const got = userText(parts.filter(p => p.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n')); if (!got) return null;
    const files = Math.max(got.files, parts.filter(p => p.type === 'image').length);
    return got.text || files ? { ...base, text: got.text, files } : null;
  }
  if (m.role !== 'assistant') return null;
  const content = parts.flatMap(p => {
    if (p.type === 'text' && typeof p.text === 'string') { const text = replyText(p.text); return text ? [{ type: 'text', text }] : []; }
    return p.type === 'toolCall' ? [{ type: 'tool', name: String(p.name || '') }] : [];
  });
  return content.length ? { ...base, content } : null;
}
