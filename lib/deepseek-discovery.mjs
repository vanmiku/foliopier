// How DeepSeek Harness sessions are found: its session files. There are no hooks; the state comes from the events.
import path from 'node:path';
import { sessionsRoot, isLogName, isSessionId, logVersion, readLog, parseLines, sessionHeader } from './deepseek-store.mjs';
import { turnState, isUserText } from './deepseek-session.mjs';
import { quietState } from './turn-state.mjs';

const HEAD = 64 * 1024, TAIL = 512 * 1024;
function parse(agent, file) {
  const end = readLog(file, TAIL), tail = parseLines(end.text);
  const head = end.all ? tail : parseLines(readLog(file, HEAD, { head: true }).text);
  const h = sessionHeader(head);
  // subagents and side conversations belong to another session
  if (!h || h.origin === 'subagent' || h.origin === 'side') return null;
  // opened and never used: nothing to show. (In a long one the first message can lie between what was read.)
  if (end.all && !tail.some(isUserText)) return null;
  const title = [...head, ...tail].findLast(x => x.type === 'session/title' && typeof x.data?.title === 'string' && x.data.title.trim())?.data.title.trim();
  return { id: h.id, agent, cwd: h.cwd, transcript: file, turn: turnState(tail), ...(title ? { title } : {}), ...(h.origin === 'rewind' && isSessionId(h.parentSession) ? { replaces: h.parentSession } : {}) };
}
export function discoverer(agent) {
  let replaced = new Set(); // going back to an earlier message starts a new session in place of the old one
  return {
    prepare: () => { replaced = new Set(); },
    sources: [{
      kind: agent,
      root: sessionsRoot,
      depth: 2,
      dir: () => true,
      file: isLogName,
      parse: file => parse(agent, file),
      matches: (file, id) => path.basename(path.dirname(file)) === id,
      merge: (rows, meta, d, modified) => {
        const { turn, replaces, ...row } = meta;
        if (replaces) { replaced.add(replaces); d.hide(agent, replaces); if (rows.get(replaces)?.agent === agent) rows.delete(replaces); }
        if (replaced.has(row.id)) return;
        const other = rows.get(row.id);
        if (other?.agent === agent && logVersion(other.transcript) > logVersion(row.transcript)) return;
        rows.set(row.id, { ...row, state: quietState(turn, modified(row.transcript)) });
      },
    }],
  };
}
