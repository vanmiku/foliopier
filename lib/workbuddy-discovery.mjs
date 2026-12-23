// How WorkBuddy conversations are found: the transcripts of both editions, with titles and deletions from the app's database and
// busy / idle from the hooks (state/agents/<conversation id>.json). Used by lib/session-discovery.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './store.mjs';
import { editions, conversations, isConversationId, projectFolder, transcriptCwd } from './workbuddy-store.mjs';
import { turnState } from './workbuddy-session.mjs';

const TAIL = 512 * 1024;
function tailRecords(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, TAIL), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (size > len) text = text.slice(text.indexOf('\n') + 1);
    return text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  } finally { fs.closeSync(fd); }
}
function parse(agent, file) {
  const id = path.basename(file, '.jsonl'), cwd = transcriptCwd(file);
  if (!isConversationId(id) || !cwd) return null;
  const records = tailRecords(file);
  const title = records.findLast(x => x?.type === 'ai-title' && typeof x.aiTitle === 'string' && x.aiTitle.trim())?.aiTitle.trim();
  return { id, agent, cwd: projectFolder(cwd), transcript: file, turn: turnState(records), ...(title ? { title } : {}) };
}
// The hook writes when a message arrives and when the turn ends. The transcript knows two things it does not: a choice question
// that is still open, and a turn that was stopped (no hook then), told by its closing record being newer than the hook's note.
function stateOf(meta, transcriptAt) {
  if (meta.turn === 'needs_input') return 'needs_input';
  let hook = null;
  try { hook = JSON.parse(fs.readFileSync(path.join(HOME, 'state/agents', meta.id + '.json'), 'utf8')); } catch {}
  if (hook?.state === 'busy') return meta.turn === 'idle' && transcriptAt > Date.parse(hook.at) + 1000 ? 'idle' : 'busy';
  return hook?.state === 'idle' ? 'idle' : meta.turn || 'unknown';
}

export function discoverer(agent) {
  let known = new Map();
  const extras = id => { const c = known.get(id); return c?.title ? { title: c.title } : {}; };
  return {
    // a read that fails says nothing about which conversations were deleted: keep what the last good one said
    prepare: () => { const res = conversations(); known = res.ok ? res.list : new Map([...known, ...res.list]); },
    live: d => { for (const [id, c] of known) if (c.deleted) d.hide(agent, id); return []; },
    sources: editions().map((edition, i) => ({
      kind: edition.key,
      root: () => path.join(editions()[i].base, 'projects'),
      depth: 1,
      dir: () => true,
      file: name => name.endsWith('.jsonl') && isConversationId(name.slice(0, -6)),
      parse: file => parse(agent, file),
      matches: (file, id) => path.basename(file) === id + '.jsonl',
      decorate: id => extras(id),
      merge: (rows, meta, d, modified) => {
        if (known.get(meta.id)?.deleted) return;
        const { turn: _turn, ...row } = meta;
        rows.set(meta.id, { ...row, state: stateOf(meta, modified(meta.transcript)), ...extras(meta.id) });
      },
    })),
  };
}
