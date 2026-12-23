// Claude Code's side of the session viewer: where its transcripts live, how a transcript line becomes a chat row,
// how a message sent through its terminal is matched back to the transcript, and its app link.
// lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs; nothing else needs to know Claude's file layout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n.mjs';

export const transcriptRoot = () =>
  process.env.MYDASH_CLAUDE_PROJECTS ||
  path.join(process.env.MYDASH_CLAUDE_HOME || path.join(os.homedir(), '.claude'), 'projects');

// Claude may have run publish inside a disposable scratchpad. Recover only the
// publishing session's recorded launch folder. A compact path carries no session
// id: its numeric component is NOT a lookup key. null means no safe fallback.
export function publicationVersion(ver, lookup) {
  const cwd = ver.cwd;
  if (typeof cwd !== 'string' || !cwd.includes('scratchpad') || !path.isAbsolute(cwd)) return ver;
  const roots = process.platform === 'win32' ? [os.tmpdir()] : [os.tmpdir(), '/tmp', '/private/tmp'];
  for (const root of roots) {
    const prefix = path.join(root, 'claude-');
    if (!cwd.startsWith(prefix)) continue;
    const [uid, folder, key, scratch] = cwd.slice(prefix.length).split(path.sep);
    if (scratch !== 'scratchpad') continue;
    if (!/^\d+$/.test(uid) || (process.getuid && uid !== String(process.getuid())) ||
        cwd.split(path.sep).some(p => p === '..' || p === '.')) return null;
    const compact = folder === 's';
    const id = compact ? ver.session : ver.session ?? key;
    if (typeof id !== 'string' || !/^[\w-]{6,100}$/.test(id) ||
        (compact ? !/^\d+$/.test(key) : key !== id)) return null;
    const source = lookup(id);
    if (!source?.transcriptCwd || source.agent !== ver.agent) return null;
    const encoded = source.cwd.replace(/[^A-Za-z0-9]/g, '-');
    if (!compact && folder !== encoded) return null;
    try {
      const expected = path.join(fs.realpathSync(transcriptRoot()), encoded, id + '.jsonl');
      if (source.file !== expected) return null;
    } catch { return null; }
    return { ...ver, cwd: source.cwd, session: id };
  }
  return ver;
}

// Returns the per-line reader for parseTranscript(). ctx: { add(kind, body, id, at), tool(name), parts(content) }
export function transcriptReader(_records, { add, tool, parts }) {
  return (x) => {
    // a compaction summary is written as a user message, but the user did not say it
    if (!['user', 'assistant'].includes(x.type) || x.isMeta || x.isCompactSummary) return;
    const content = x.message?.content;
    add(x.type, parts(content), x.message?.id || x.uuid, x.timestamp);
    for (const b of Array.isArray(content) ? content : []) if (b.type === 'tool_use') tool(b.name);
  };
}

// The title Claude Code keeps for the session: the user's own name for it first, then the one it wrote itself. Both are
// written again as the session goes on, so the last of each counts. '' when the part that was read has neither.
export function transcriptTitle(text) {
  const found = {};
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue;
    try {
      const x = JSON.parse(line);
      if (x.type === 'custom-title' && typeof x.customTitle === 'string') found.custom = x.customTitle.trim();
      if (x.type === 'ai-title' && typeof x.aiTitle === 'string') found.ai = x.aiTitle.trim();
    } catch {}
  }
  return found.custom || found.ai || '';
}

// The link that opens the session in the Claude desktop app (Remote Control ids only)
export const appUrl = (remoteId) =>
  /^(?:session|cse)_[A-Za-z0-9]{8,120}$/.test(remoteId || '') ? 'claude://code/' + remoteId.replace(/^cse_/, 'session_') : null;

// Never infer completion from an idle terminal or a progress message alone.
export function terminalState(records, delivery) {
  const text = (content) =>
    typeof content === 'string'
      ? content
      : (Array.isArray(content) ? content : [])
          .filter((x) => x.type === 'text')
          .map((x) => x.text || '')
          .join('\n');
  const matches = records
    .map((r, i) => ({ r, i }))
    .filter(
      ({ r }) =>
        r.type === 'user' &&
        (!r.isMeta || r.uuid === delivery.clientId) &&
        Date.parse(r.timestamp) >= delivery.createdAt - 1000 &&
        (delivery.clientId ? r.uuid === delivery.clientId : text(r.message?.content) === delivery.text)
    );
  if (!matches.length) return Date.now() - delivery.createdAt > 120000 ? 'uncertain' : 'waiting_receipt';
  if (matches.length !== 1) return 'uncertain';
  const { r: user, i } = matches[0],
    chain = new Set([user.uuid]);
  let error = false,
    answer = false;
  for (const r of records.slice(i + 1)) {
    if (r.type === 'user' && !r.isMeta && text(r.message?.content).trim()) return 'interrupted';
    if (!chain.has(r.parentUuid)) continue;
    if (r.uuid) chain.add(r.uuid);
    if (r.type === 'assistant') {
      // Exhausted account quota can end a Claude turn without a turn_duration record.
      if (r.isApiErrorMessage && r.apiError === 'usage_limit_reached') return 'failed';
      error ||= Boolean(r.isApiErrorMessage);
      answer ||= Boolean(text(r.message?.content).trim());
    }
    if (r.type === 'system' && r.subtype === 'turn_duration')
      return error ? 'failed' : answer ? 'completed' : 'interrupted';
  }
  return 'working';
}

// Wording for a message handed to Claude Code's terminal or Remote Control
export const terminalLabel = (state) =>
  ({
    waiting_receipt: t('Sent to the original session. Waiting for it to accept the message.'),
    working: t('Claude Code is working. Waiting for its reply…'),
    completed: t('Claude Code replied.'),
    failed: t('Claude Code stopped with an error. Check the conversation for details.'),
    not_sent: t('This message was not sent. Restore the connection and try again.'),
    interrupted: t('Another message or an interruption ended this wait. Check the conversation.'),
    uncertain: t('The session has not confirmed this message. Check the original session before retrying.'),
  })[state] || t('Waiting for the conversation to update.');
// the command that opens an ended conversation again; null for an id that is not one of this agent's
export const resumeCommand = (id) => (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? 'claude --resume ' + id : null);
