// How Codex sessions are found: rollout files under <codex home>/sessions/YYYY/MM/DD, named by the thread id in
// <codex home>/session_index.jsonl. Used by lib/session-discovery.mjs through lib/agent-adapters/sessions.mjs.
import fs from 'node:fs';
import path from 'node:path';

const ID = /^[\w-]{6,100}$/;
const continuationSuffix = /_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i;
export const rolloutMatches = (file, id) => {
  const name = path.basename(file);
  return (
    name.endsWith('-' + id + '.jsonl') ||
    name.replace(continuationSuffix, '.jsonl').endsWith('-' + id + '.jsonl')
  );
};
function head(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return '';
    const b = Buffer.alloc(Math.min(stat.size, 65536));
    return b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString();
  } finally {
    fs.closeSync(fd);
  }
}
const names = (d) => (d.state.names ||= new Map());

// session_index.jsonl: thread names and last-activity times
function prepare(d) {
  try {
    const file = path.join(d.codexHome, 'session_index.jsonl'),
      st = fs.lstatSync(file),
      key = st.mtimeMs + '|' + st.size;
    if (!st.isFile() || st.size > 8 * 1024 * 1024 || key === d.state.indexKey) return;
    const next = new Map();
    for (const line of fs.readFileSync(file, 'utf8').split('\n'))
      try {
        const m = JSON.parse(line);
        if (ID.test(m.id) && Number.isFinite(Date.parse(m.updated_at)))
          next.set(m.id, {
            at: m.updated_at,
            ...(typeof m.thread_name === 'string' ? { title: m.thread_name.slice(0, 100) } : {}),
          });
      } catch {}
    d.state.names = next;
    d.state.indexKey = key;
  } catch {}
}

function parse(file, agent) {
  const first = JSON.parse(head(file).split('\n')[0]),
    p = first.payload;
  if (
    first.type !== 'session_meta' ||
    !ID.test(p?.id) ||
    typeof p.cwd !== 'string' ||
    !path.isAbsolute(p.cwd) ||
    typeof p.source === 'object' ||
    !rolloutMatches(file, p.id)
  )
    return null;
  return { id: p.id, agent, cwd: p.cwd, transcript: file, discovered: true };
}

// Newest activity first (names index time, else the time in the file name), so the scan budget goes to recent sessions
function rank(files, d) {
  if (!names(d).size) return;
  const activity = (file) => {
    const match = /rollout-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(path.basename(file));
    const id = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl$/i.exec(file)?.[1];
    return (
      Date.parse(names(d).get(id)?.at) ||
      (match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`) : 0)
    );
  };
  const dates = new Map(files.map((f) => [f, activity(f)]));
  files.sort((a, b) => dates.get(b) - dates.get(a) || b.localeCompare(a));
}

export function discoverer(agent) {
  return {
    prepare,
    sources: [
      {
        kind: 'rollout',
        // a rollout never changes its first line, so a parsed one is remembered for good
        frozen: true,
        root: (d) => path.join(d.codexHome, 'sessions'),
        depth: 3,
        dir: (name) => /^\d+$/.test(name),
        file: (name) => /^rollout-.+\.jsonl$/.test(name),
        parse: (file) => parse(file, agent),
        matches: rolloutMatches,
        rank,
        decorate: (id, d) => names(d).get(id),
        // a continuation can leave an older copy alongside the active rollout: the newest transcript wins
        merge(rows, meta, d, modified) {
          const prior = rows.get(meta.id);
          if (!prior || modified(meta.transcript) > modified(prior.transcript))
            rows.set(meta.id, { ...meta, ...names(d).get(meta.id) });
        },
      },
    ],
  };
}
