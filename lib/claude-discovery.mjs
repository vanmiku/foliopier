// How Claude Code sessions are found: live ones from <claude home>/sessions/<pid>.json (checked against the running
// process), and the desktop app's own session files under claude-code-sessions. Used by lib/session-discovery.mjs
// through lib/agent-adapters/sessions.mjs.
import fs from 'node:fs';
import path from 'node:path';

const ID = /^[\w-]{6,100}$/;

// Sessions running right now. Returns rows for the discovery table.
// onlyId: look at this session's registry entry alone (a direct lookup), not at every one
function live(d, agent, onlyId) {
  const rows = [];
  let files = [];
  const dir = path.join(d.claudeHome, 'sessions');
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => /^\d+\.json$/.test(f))
      .slice(0, 500);
  } catch {}
  if (!onlyId) d.prefetchProcesses?.(files.map((f) => Number(path.basename(f, '.json'))));
  for (const f of files)
    try {
      const file = path.join(dir, f),
        stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 65536 || (process.getuid && stat.uid !== process.getuid())) continue;
      const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        !ID.test(meta.sessionId) ||
        Number(path.basename(f, '.json')) !== meta.pid ||
        typeof meta.cwd !== 'string' ||
        !path.isAbsolute(meta.cwd) ||
        meta.spare ||
        meta.kind === 'subagent'
      )
        continue;
      if (onlyId && meta.sessionId !== onlyId) continue;
      const info = d.processInfo(meta.pid);
      if (
        !info ||
        !/^claude(?:\.exe)?$/.test(info.command) ||
        !meta.procStart ||
        info.started !== meta.procStart.replace(/\s+/g, ' ')
      )
        continue;
      const transcript = path.join(
        d.claudeProjects,
        meta.cwd.replace(/[^A-Za-z0-9]/g, '-'),
        meta.sessionId + '.jsonl'
      );
      if (!fs.existsSync(transcript)) continue;
      rows.push({
        id: meta.sessionId,
        agent,
        cwd: meta.cwd,
        transcript,
        state: ['busy', 'idle'].includes(meta.status) ? meta.status : 'unknown',
        discovered: true,
        live: { ...meta, process: info },
      });
    } catch {}
  return rows;
}

function parseDesktop(file, agent) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || (process.getuid && stat.uid !== process.getuid()))
    return null;
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    m.sessionId !== path.basename(file, '.json') ||
    !path.isAbsolute(m.cwd || '') ||
    m.isArchived ||
    m.sshConfig ||
    m.wslConfig ||
    m.movedToCloud ||
    m.cloudSessionId
  )
    return null;
  const id = ID.test(m.cliSessionId || '') ? m.cliSessionId : m.sessionId;
  const remoteId =
    [...(Array.isArray(m.bridgeSessionIds) ? m.bridgeSessionIds : []), m.remoteControlSpawn?.ccrSessionId]
      .filter((x) => /^(?:session|cse)_[A-Za-z0-9]{8,120}$/.test(x || ''))
      .at(-1) || null;
  return {
    id,
    agent,
    cwd: m.cwd,
    discovered: true,
    state: 'unknown',
    at: new Date(m.lastActivityAt || m.createdAt || stat.mtimeMs).toISOString(),
    title: typeof m.title === 'string' ? m.title : undefined,
    desktop: { file, localId: m.sessionId, remoteId },
  };
}

export function discoverer(agent) {
  return {
    live: (d) => live(d, agent),
    lookup: (id, d) => live(d, agent, id)[0] || null,
    sources: [
      {
        kind: 'desktop',
        root: (d) => d.desktopRoot,
        depth: 2,
        dir: (name) => /^[\w-]+$/.test(name),
        file: (name) => /^local_[\w-]{8,100}\.json$/.test(name),
        parse: (file) => parseDesktop(file, agent),
        matches: (file, id) => path.basename(file, '.json') === id,
        // the desktop app's record is added on top of the live session with the same id
        merge(rows, meta) {
          const native = rows.get(meta.id);
          rows.set(meta.id, { ...meta, ...native, desktop: meta.desktop });
        },
      },
    ],
  };
}
