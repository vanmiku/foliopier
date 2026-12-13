// The document page's remembered session pick: the endpoint may say "gone" (the page then forgets the pick) only for a session
// whose absence was confirmed against the disk. Discovery's list is a scan up to 5 s old; a session that is readable but not in it
// yet is "elsewhere" / "listed", never "gone". Everything uses temp folders and invented ids; no real agent data is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { SessionDiscovery } from '../lib/session-discovery.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUB = '31111111-2222-4333-8444-000000000001';
const LATE = '31111111-2222-4333-8444-000000000002';
const LATE_HOME = '31111111-2222-4333-8444-000000000003';
const NEVER = '31111111-2222-4333-8444-0000000000ff';
const GONE = '31111111-2222-4333-8444-000000000004';
const AGY = '31111111-2222-4333-8444-000000000005';
let DatabaseSync = null;
try {
  DatabaseSync = createRequire(import.meta.url)('node:sqlite').DatabaseSync;
} catch {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
// a rollout as Codex writes it: the first line names the session and its folder
function rollout(dir, id, cwd, { whole = true } = {}) {
  const day = path.join(dir, 'codex/sessions/2026/12/13');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, `rollout-2026-12-13T10-00-00-${id}.jsonl`);
  const line = JSON.stringify({ type: 'session_meta', payload: { id, cwd, source: 'vscode' } });
  fs.writeFileSync(file, whole ? line + '\n' : line.slice(0, 20));
  return file;
}
function sandbox(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-pick-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work/notes'), other = path.join(dir, 'other/scratch');
  for (const d of [work, other, path.join(dir, 'home'), path.join(dir, 'claude/projects')]) fs.mkdirSync(d, { recursive: true });
  return { dir, work, other };
}

// A running workbench on temp folders, with one document (project "pickproj", slug "doc", v1) published from the work folder
// by the session PUB. Returns what the endpoint says about a remembered pick.
async function workbench(t, sb) {
  const appHome = path.join(sb.dir, 'app');
  fs.mkdirSync(appHome, { recursive: true });
  rollout(sb.dir, PUB, sb.work);
  const item = path.join(appHome, 'data/pickproj/doc');
  fs.mkdirSync(item, { recursive: true });
  fs.writeFileSync(
    path.join(item, 'meta.json'),
    JSON.stringify({
      project: 'pickproj',
      slug: 'doc',
      versions: [{ v: 1, title: 'A note', main: 'N.md', cwd: sb.work, session: PUB, time: new Date().toISOString(), files: [{ path: 'N.md', kind: 'md' }] }],
    })
  );
  fs.mkdirSync(path.join(item, 'v1'), { recursive: true });
  fs.writeFileSync(path.join(item, 'v1/N.md'), '# A note\n');
  const port = await freePort(), contentPort = await freePort(), base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(
    path.join(appHome, 'config.json'),
    JSON.stringify({ port, contentPort, baseUrl: base, lang: 'en', access: 'local', terminalSessions: { enabled: true, send: false }, update: { mode: 'off' } })
  );
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: path.join(sb.dir, 'home'),
      USERPROFILE: path.join(sb.dir, 'home'),
      MYDASH_HOME: appHome,
      MYDASH_CODEX_HOME: path.join(sb.dir, 'codex'),
      MYDASH_CLAUDE_HOME: path.join(sb.dir, 'claude'),
      MYDASH_CLAUDE_PROJECTS: path.join(sb.dir, 'claude/projects'),
      MYDASH_ANTIGRAVITY_HOME: path.join(sb.dir, 'agy-config'),
      MYDASH_ANTIGRAVITY_DATA: path.join(sb.dir, 'agy-data'),
      MYDASH_PORT: String(port),
      MYDASH_CONTENT_PORT: String(contentPort),
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
  });
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(base + '/healthz')).ok) break;
    } catch {}
    assert.ok(i < 100, 'the workbench did not start');
    await sleep(100);
  }
  const ask = async (chosen) =>
    (await fetch(`${base}/api/article-sessions?id=pickproj/doc&v=1${chosen ? '&chosen=' + chosen : ''}`)).json();
  await ask(); // the first scan: from here on the index is up to 5 s old
  return { ask };
}

test('a Codex session restored just after a scan is "elsewhere" or "listed", never "gone"', async (t) => {
  const sb = sandbox(t), { ask } = await workbench(t, sb);
  await ask(LATE); // another scan has just run
  rollout(sb.dir, LATE, sb.other); // restored: readable on disk, not in the index
  rollout(sb.dir, LATE_HOME, sb.work);
  const elsewhere = await ask(LATE);
  assert.equal(elsewhere.chosenState, 'elsewhere');
  assert.equal(elsewhere.sessions.some((s) => s.id === LATE), false);
  const listed = await ask(LATE_HOME);
  assert.equal(listed.chosenState, 'listed');
  assert.ok(listed.sessions.some((s) => s.id === LATE_HOME), 'a pick that belongs to this folder is in the list that answers');
  assert.equal((await ask(LATE)).chosenState, 'elsewhere');
});

test('a session that never existed is "gone"', async (t) => {
  const sb = sandbox(t), { ask } = await workbench(t, sb);
  assert.equal((await ask(NEVER)).chosenState, 'gone');
  assert.equal((await ask('not-a-real-id')).chosenState, 'gone');
  assert.equal((await ask(PUB)).chosenState, 'listed');
});

test('a session deleted from the disk is "gone" once the scan has dropped it', async (t) => {
  const sb = sandbox(t), file = rollout(sb.dir, GONE, sb.other), { ask } = await workbench(t, sb);
  assert.equal((await ask(GONE)).chosenState, 'elsewhere');
  fs.rmSync(file);
  await sleep(5300);
  assert.equal((await ask(GONE)).chosenState, 'gone');
});

test('an Antigravity conversation that the scan has not seen yet is not "gone"', { skip: DatabaseSync ? false : 'node:sqlite is not available in this Node' }, async (t) => {
  const sb = sandbox(t), { ask } = await workbench(t, sb);
  await ask(AGY);
  assert.equal((await ask(AGY)).chosenState, 'gone', 'nothing there yet');
  fs.mkdirSync(path.join(sb.dir, 'agy-data/brain', AGY, '.system_generated/logs'), { recursive: true });
  fs.writeFileSync(path.join(sb.dir, 'agy-data/brain', AGY, '.system_generated/logs/transcript_full.jsonl'), '{}\n');
  const db = new DatabaseSync(path.join(sb.dir, 'agy-data/conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT, status TEXT, not_fully_idle NUMERIC, killed NUMERIC)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,?)').run(AGY, 'An invented chat', 'preview', 3, new Date().toISOString(), JSON.stringify([pathToFileURL(sb.other).href]), 'CASCADE_RUN_STATUS_IDLE', 0, 0);
  db.close();
  assert.equal((await ask(AGY)).chosenState, 'elsewhere');
  // a conversation the app marked killed is not one
  const killed = '31111111-2222-4333-8444-000000000006';
  fs.mkdirSync(path.join(sb.dir, 'agy-data/brain', killed, '.system_generated/logs'), { recursive: true });
  fs.writeFileSync(path.join(sb.dir, 'agy-data/brain', killed, '.system_generated/logs/transcript_full.jsonl'), '{}\n');
  const db2 = new DatabaseSync(path.join(sb.dir, 'agy-data/conversation_summaries.db'));
  db2.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,?)').run(killed, 'Killed', 'preview', 3, new Date().toISOString(), JSON.stringify([pathToFileURL(sb.other).href]), 'CASCADE_RUN_STATUS_IDLE', 0, 1);
  db2.close();
  assert.equal((await ask(killed)).chosenState, 'gone');
});

test('discovery lookup: found, absent, and unsure when it cannot be settled', (t) => {
  const sb = sandbox(t);
  const d = new SessionDiscovery({ codexHome: path.join(sb.dir, 'codex'), claudeHome: path.join(sb.dir, 'claude') });
  assert.equal(d.get(PUB), null); // the scan has run (and found nothing)
  rollout(sb.dir, PUB, sb.work);
  assert.equal(d.get(PUB), null, 'the listing is stale until the next scan');
  assert.equal(d.lookup(PUB), 'found');
  assert.equal(d.get(PUB).cwd, sb.work);
  assert.equal(d.lookup(NEVER), 'absent');
  // out of time: not an answer about the session
  assert.equal(d.lookup(NEVER, -1), 'unsure');
  // a matching rollout whose first line is still being written
  rollout(sb.dir, LATE, sb.other, { whole: false });
  assert.equal(d.lookup(LATE), 'unsure');
  assert.equal(d.lookup(PUB), 'found');
});
