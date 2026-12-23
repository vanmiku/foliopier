// The overall session list shows the hundred latest sessions that can be shown. Hook files without a transcript (what a batch
// of short `codex exec` runs leaves behind) take no place in it.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-list-limit-'));
process.env.MYDASH_HOME = path.join(home, 'app');
process.env.MYDASH_CLAUDE_PROJECTS = path.join(home, 'claude');
process.env.MYDASH_CODEX_HOME = path.join(home, 'codex');
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'antigravity-config'); process.env.MYDASH_AGENT_HOMES = path.join(home, 'agent-homes'); process.env.MYDASH_WORKBUDDY_HOME = path.join(home, 'workbuddy'); process.env.MYDASH_WORKBUDDY_AI_HOME = path.join(home, 'workbuddy-ai');
process.env.MYDASH_ANTIGRAVITY_DATA = path.join(home, 'antigravity-data');
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { listSessions } = await import('../lib/sessions.mjs');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const work = path.join(home, 'garden');
const hooks = path.join(process.env.MYDASH_HOME, 'state', 'agents');
const hook = (n, at, more) => fs.writeFileSync(path.join(hooks, `${uuid(n)}.json`), JSON.stringify({ agent: 'claude', state: 'idle', at: new Date(at).toISOString(), cwd: work, ...more }));

test('sessions without a transcript do not push real ones out of the list, and the list still ends at a hundred', () => {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(process.env.MYDASH_HOME, 'config.json'), JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  const folder = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'garden');
  fs.mkdirSync(folder, { recursive: true });
  const now = Date.now();
  const real = (n, at) => {
    const file = path.join(folder, `${uuid(n)}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'user', uuid: `u${n}`, cwd: work, sessionId: uuid(n), timestamp: new Date(at).toISOString(), message: { role: 'user', content: `Plant row ${n}` } }) + '\n');
    fs.utimesSync(file, at / 1000, at / 1000);
    hook(n, at, { transcript: file });
  };
  real(1, now - 3600_000);
  for (let n = 1000; n < 1150; n++) hook(n, now - (n - 999) * 1000, { agent: 'codex' });
  assert.deepEqual(listSessions().map((x) => x.id), [uuid(1)]);
  for (let n = 2; n <= 120; n++) real(n, now - 3600_000 - n * 1000);
  const ids = listSessions().map((x) => x.id);
  assert.equal(ids.length, 100);
  assert.equal(ids[0], uuid(1));
  assert.equal(ids.at(-1), uuid(100));
});
