// Antigravity: recognising its conversations (env + process), their project folder, who published, and the read-only store
// (lib/antigravity-store.mjs). Everything uses temp folders and invented ids/paths; the real ~/.gemini is never read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const ID1 = '11111111-2222-4333-8444-555555555551';
const ID2 = '11111111-2222-4333-8444-555555555552';
const ID3 = '11111111-2222-4333-8444-555555555553';
const ID4 = '11111111-2222-4333-8444-555555555554';
let DatabaseSync = null;
try { DatabaseSync = createRequire(import.meta.url)('node:sqlite').DatabaseSync; } catch {}
const needSqlite = { skip: DatabaseSync ? false : 'node:sqlite is not available in this Node' };

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'agy'), MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude-projects'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  fs.mkdirSync(env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  return { root, env, data: env.MYDASH_ANTIGRAVITY_DATA, home: env.MYDASH_HOME };
}
// Run a snippet (ES module, top-level await) in a child process with the sandbox environment; stdout must be one JSON value.
function run(sb, script, extraEnv = {}, { path: pathEnv } = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: sb.root, env: { ...sb.env, ...extraEnv, ...(pathEnv ? { PATH: pathEnv } : {}) }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'nothing is printed to stderr');
  return JSON.parse(r.stdout);
}
const lib = f => JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', f)).href); // a file URL imports the same way on every platform
// invented folders under a made-up /Users/example (C:\Users\example on Windows); they never need to exist
const wp = name => path.join(path.parse(process.cwd()).root, 'Users', 'example', name);
const uri = name => pathToFileURL(wp(name)).href;
const posixOnly = { skip: process.platform === 'win32' ? 'needs a POSIX ps' : false };
function makeDb(sb, rows) {
  const db = new DatabaseSync(path.join(sb.data, 'conversation_summaries.db'));
  db.exec(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT, status TEXT, not_fully_idle NUMERIC, killed NUMERIC, other_column TEXT)`);
  const ins = db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, not_fully_idle, killed, other_column) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const r of rows) ins.run(r.id, r.title ?? 'A title', 'preview', r.steps ?? 3, r.at ?? '2026-12-12 11:44:40.142263+00:00', r.ws ?? '', r.status ?? 'CASCADE_RUN_STATUS_IDLE', r.nfi ?? 0, r.killed ?? 0, 'x');
  db.close();
}
// A fake `ps` that answers every lookup with one command name: the nearest-agent search sees it as the parent process.
function fakePs(sb, comm) {
  const dir = path.join(sb.root, 'fakebin'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ps'), `#!/bin/sh\necho "1 ${comm}"\n`, { mode: 0o755 });
  return dir + path.delimiter + process.env.PATH;
}

test('the registry has an antigravity row: integratable, neutral icon, native questions and approvals, sending through the internal interface (with images), no tmux and no fallback', t => {
  const out = run(sandbox(t), `
    const a = await import(${lib('agents.mjs')});
    console.log(JSON.stringify({ ids: a.agentIds(), row: { ...a.AGENTS.antigravity, processName: a.AGENTS.antigravity.processName.source }, caps: a.agentCaps('antigravity'), integratable: a.integratableAgents(), fallback: a.fallbackAgent(), info: a.agentInfo('antigravity') }));`);
  assert.deepEqual(out.ids, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.equal(out.row.name, 'Antigravity');
  assert.equal(out.row.short, 'Antigravity');
  assert.equal(out.row.sessionEnv, 'ANTIGRAVITY_CONVERSATION_ID');
  assert.equal(out.row.integrate, true);
  assert.equal(out.row.tmuxCommand, undefined);
  assert.equal(out.row.fallbackTarget, undefined);
  assert.deepEqual(out.caps, { questions: 'native', plans: true, permissions: 'native', send: ['antigravity-rpc'], images: true, backgroundWait: true, nativeQuestions: false });
  assert.deepEqual(out.integratable, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.equal(out.fallback, 'codex');
  assert.equal(out.info.known, true);
  assert.equal(out.info.icon, 'antigravity', 'the registry names the Antigravity icon');
});

test('currentAgent / currentSessionId: one variable, MYDASH_AGENT, and the no-process-lookup default', t => {
  const sb = sandbox(t);
  const probe = `
    const a = await import(${lib('agents.mjs')});
    console.log(JSON.stringify({ agent: a.currentAgent(), id: a.currentSessionId(), session: a.detectSession() }));`;
  const only = run(sb, probe, { ANTIGRAVITY_CONVERSATION_ID: ID1 });
  assert.deepEqual(only, { agent: 'antigravity', id: ID1, session: { agent: 'antigravity', dir: null } });
  // not a UUID: still Antigravity's session, but no usable id
  assert.equal(run(sb, probe, { ANTIGRAVITY_CONVERSATION_ID: '../../etc/passwd' }).id, null);
  assert.equal(run(sb, probe, { ANTIGRAVITY_CONVERSATION_ID: 'not-a-uuid' }).id, null);
  const c1 = run(sb, probe, { CLAUDE_CODE_SESSION_ID: 'claude-session-1' });
  assert.deepEqual([c1.agent, c1.id], ['claude', 'claude-session-1']);
  const x1 = run(sb, probe, { CODEX_THREAD_ID: 'codex-thread-1' });
  assert.deepEqual([x1.agent, x1.id], ['codex', 'codex-thread-1']);
  const cc = { CLAUDE_CODE_SESSION_ID: 'claude-session-1', CODEX_THREAD_ID: 'codex-thread-1' };
  assert.equal(run(sb, probe, { ...cc, MYDASH_AGENT: 'Cursor' }).agent, 'cursor');
  assert.equal(run(sb, probe, {}).agent, null);
  if (process.platform === 'win32') { // no ps there: Claude + Codex means Codex, as before
    assert.equal(run(sb, probe, cc).agent, 'codex');
    assert.equal(run(sb, probe, { ANTIGRAVITY_CONVERSATION_ID: ID1, CLAUDE_CODE_SESSION_ID: 'claude-session-1' }).agent, 'claude');
  }
});

test('two session variables set: the nearest agent process decides (Claude and Codex by prefix, exactly as before)', posixOnly, t => {
  const sb = sandbox(t);
  const probe = `
    const a = await import(${lib('agents.mjs')});
    console.log(JSON.stringify({ agent: a.currentAgent(), id: a.currentSessionId(), session: a.detectSession() }));`;
  const both = { ANTIGRAVITY_CONVERSATION_ID: ID1, CLAUDE_CODE_SESSION_ID: 'claude-session-1' };
  assert.equal(run(sb, probe, both, { path: fakePs(sb, '/Applications/Antigravity.app/Contents/Resources/bin/language_server_macos_arm') }).agent, 'antigravity');
  assert.equal(run(sb, probe, both, { path: fakePs(sb, '/usr/local/bin/claude') }).agent, 'claude');
  assert.equal(run(sb, probe, both, { path: fakePs(sb, '-zsh') }).agent, 'claude', 'no agent process found: the first registered agent that has its variable set');
  // Claude + Codex, exactly as before: the process name is matched by prefix, no word boundary
  const cc = { CLAUDE_CODE_SESSION_ID: 'claude-session-1', CODEX_THREAD_ID: 'codex-thread-1' };
  for (const [comm, want] of [['claude', 'claude'], ['claude_code', 'claude'], ['/opt/bin/Claude-Helper', 'claude'], ['claudette', 'claude'], ['codex', 'codex'], ['codex_cli', 'codex'], ['codex-app-server', 'codex'], ['zsh', 'codex']]) {
    const r = run(sb, probe, cc, { path: fakePs(sb, comm) });
    assert.equal(r.agent, want, comm);
    assert.equal(r.id, want === 'claude' ? 'claude-session-1' : 'codex-thread-1', comm + ' (session id follows the agent)');
  }
});

test('transcriptPath only returns the one allowed location for a UUID', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const s = await import(${lib('antigravity-store.mjs')});
    console.log(JSON.stringify({ root: s.antigravityRoot(), ok: s.transcriptPath(${JSON.stringify(ID1)}), bad: ['../x', '..', '', 'abc', ${JSON.stringify(ID1 + '/..')}, ${JSON.stringify('../' + ID1)}, null, undefined, 5].map(x => s.transcriptPath(x)) }));`);
  assert.equal(out.root, sb.data);
  assert.equal(out.ok, path.join(sb.data, 'brain', ID1, '.system_generated', 'logs', 'transcript_full.jsonl'));
  assert.deepEqual(out.bad, [null, null, null, null, null, null, null, null, null]);
  const dflt = run(sb, `const s = await import(${lib('antigravity-store.mjs')}); console.log(JSON.stringify(s.antigravityRoot()));`, { MYDASH_ANTIGRAVITY_DATA: '' });
  assert.equal(dflt, path.join(sb.env.HOME, '.gemini', 'antigravity'));
});

test('conversations(): busy / idle from the status, killed ones hidden, newest first, workspaces decoded', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [
    { id: ID1, title: 'Running one', status: 'CASCADE_RUN_STATUS_RUNNING', nfi: 1, steps: 7, at: '2026-12-12 11:44:40.142263+00:00', ws: JSON.stringify([uri('my proj'), uri('other')]) },
    { id: ID2, title: 'Idle one', status: 'CASCADE_RUN_STATUS_IDLE', nfi: 0, at: '2026-12-12 12:00:00+00:00', ws: '' },
    { id: ID3, title: 'Killed one', status: 'CASCADE_RUN_STATUS_IDLE', killed: 1 },
    { id: ID4, title: 'Cancelling one', status: 'CASCADE_RUN_STATUS_CANCELING', nfi: 1, at: '2026-12-11 08:00:00+00:00', ws: 'not json' },
  ]);
  const out = run(sb, `
    const s = await import(${lib('antigravity-store.mjs')});
    console.log(JSON.stringify({ all: s.conversations(), some: s.conversations({ ids: [${JSON.stringify(ID2)}] }), none: s.conversations({ ids: [] }) }));`);
  assert.deepEqual(out.all.map(c => c.id), [ID2, ID1, ID4], 'newest first; the killed one is not listed');
  const r = out.all.find(c => c.id === ID1);
  assert.deepEqual(r, { id: ID1, title: 'Running one', status: 'busy', stepCount: 7, updated: '2026-12-12T11:44:40.142Z', workspaces: [wp('my proj'), wp('other')] });
  assert.equal(out.all.find(c => c.id === ID2).status, 'idle');
  assert.deepEqual(out.all.find(c => c.id === ID2).workspaces, []);
  assert.equal(out.all.find(c => c.id === ID4).status, 'busy');
  assert.deepEqual(out.all.find(c => c.id === ID4).workspaces, [], 'garbage in workspace_uris degrades to none');
  assert.deepEqual(out.some.map(c => c.id), [ID2]);
  assert.deepEqual(out.none, []);
});

test('conversations() opens the database read-only and leaves it unchanged', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID1 }]);
  const f = path.join(sb.data, 'conversation_summaries.db');
  const before = fs.readFileSync(f);
  const mtime = fs.statSync(f).mtimeMs;
  run(sb, `const s = await import(${lib('antigravity-store.mjs')}); s.conversations(); s.conversations(); console.log('1');`);
  assert.ok(fs.readFileSync(f).equals(before));
  assert.equal(fs.statSync(f).mtimeMs, mtime);
  assert.deepEqual(fs.readdirSync(sb.data).sort(), ['conversation_summaries.db'], 'no journal or other file left behind');
});

test('conversations() degrades to [] when there is no database, a broken one, or no node:sqlite', needSqlite, t => {
  const sb = sandbox(t);
  const probe = `const s = await import(${lib('antigravity-store.mjs')}); console.log(JSON.stringify({ c: s.conversations(), d: s.launchDir(${JSON.stringify(ID1)}) }));`;
  assert.deepEqual(run(sb, probe), { c: [], d: null }, 'no database');
  fs.writeFileSync(path.join(sb.data, 'conversation_summaries.db'), 'this is not a database');
  assert.deepEqual(run(sb, probe), { c: [], d: null }, 'not a database');
  const sb2 = sandbox(t);
  makeDb(sb2, [{ id: ID1, ws: JSON.stringify([uri('proj')]) }]);
  // the module is missing: the loader is injected through the test seam
  const out = run(sb2, `
    const s = await import(${lib('antigravity-store.mjs')});
    const before = s.conversations().length;
    s.setSqliteForTests(null);
    const none = s.conversations(), dir = s.launchDir(${JSON.stringify(ID1)});
    s.setSqliteForTests(undefined);
    console.log(JSON.stringify({ before, none, dir, after: s.conversations().length }));`);
  assert.deepEqual(out, { before: 1, none: [], dir: null, after: 1 });
  // a loader that throws is the same as a missing module
  const out2 = run(sb2, `
    const s = await import(${lib('antigravity-store.mjs')});
    s.setSqliteForTests({ get DatabaseSync() { throw new Error('boom'); } });
    console.log(JSON.stringify(s.conversations()));`);
  assert.deepEqual(out2, []);
});

test('loading node:sqlite and reading a real database prints nothing to stderr', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID1, ws: JSON.stringify([uri('proj')]) }]);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const s = await import(${lib('antigravity-store.mjs')}); const n = s.conversations().length; const a = await import(${lib('agents.mjs')}); a.currentAgent(); console.log(JSON.stringify(n));`], { cwd: sb.root, env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '1', 'the database really was opened');
  assert.equal(r.stderr, '');
});

test('launchDir(): state file workspace first, then the database, never "/", otherwise null', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [
    { id: ID1, ws: JSON.stringify([uri('db-proj'), uri('second')]) },
    { id: ID2, ws: JSON.stringify([uri('db-proj-2')]) },
    { id: ID3, ws: '' },
    { id: ID4, ws: JSON.stringify(['file:///']) },
  ]);
  fs.mkdirSync(path.join(sb.home, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID2}.json`), JSON.stringify({ state: 'busy', workspace: wp('hook-proj') }));
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID4}.json`), JSON.stringify({ state: 'busy', workspace: '/' }));
  const out = run(sb, `
    const s = await import(${lib('antigravity-store.mjs')});
    const ids = ${JSON.stringify([ID1, ID2, ID3, ID4])};
    console.log(JSON.stringify({ dirs: ids.map(i => s.launchDir(i)), unknown: s.launchDir('22222222-2222-4222-8222-222222222222'), bad: [s.launchDir('../x'), s.launchDir(''), s.launchDir(undefined)] }));`);
  assert.deepEqual(out.dirs, [wp('db-proj'), wp('hook-proj'), null, null]);
  assert.equal(out.unknown, null);
  assert.deepEqual(out.bad, [null, null, null]);
});

test('launchDir(): a state file alone is enough (no database at all)', t => {
  const sb = sandbox(t);
  fs.mkdirSync(path.join(sb.home, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID1}.json`), JSON.stringify({ workspace: wp('only-state') }));
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID2}.json`), JSON.stringify({ workspace: 'relative/path' }));
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID3}.json`), '{ not json');
  const out = run(sb, `const s = await import(${lib('antigravity-store.mjs')}); console.log(JSON.stringify([${JSON.stringify(ID1)}, ${JSON.stringify(ID2)}, ${JSON.stringify(ID3)}].map(i => s.launchDir(i))));`);
  assert.deepEqual(out, [wp('only-state'), null, null]);
});

test('a conversation without a workspace: the project is the command folder, never "/"', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID1, ws: '' }, { id: ID2, ws: JSON.stringify([uri('agy-proj')]) }]);
  const cwd = path.join(sb.root, 'some-folder'); fs.mkdirSync(cwd);
  const probe = `
    const a = await import(${lib('agents.mjs')});
    const p = a.detectProject(process.cwd());
    console.log(JSON.stringify({ ...p, forSession: a.projectForSession('antigravity', ${JSON.stringify(ID1)}, ''), forSession2: a.projectForSession('antigravity', ${JSON.stringify(ID2)}, '/somewhere/else') }));`;
  const none = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd, env: { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: ID1 }, encoding: 'utf8' });
  assert.equal(none.status, 0, none.stderr);
  const n = JSON.parse(none.stdout);
  assert.equal(n.agent, 'antigravity');
  assert.equal(n.name, 'some-folder');
  assert.equal(n.session, false);
  assert.match(n.source, /current directory/);
  assert.equal(n.forSession, 'some-folder', 'no workspace anywhere: the folder the hook reports, or the process folder; never /');
  const withWs = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd, env: { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: ID2 }, encoding: 'utf8' });
  const w = JSON.parse(withWs.stdout);
  assert.equal(w.name, 'agy-proj');
  assert.equal(w.session, true);
  assert.match(w.source, /Antigravity/);
  assert.equal(w.forSession2, 'agy-proj', 'a hook reporting the conversation lands in the workspace project, not in the folder it reports');
});

test('the project line for an Antigravity conversation is translated into Chinese', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID2, ws: JSON.stringify([uri('agy-proj')]) }]);
  const out = run(sb, `const a = await import(${lib('agents.mjs')}); console.log(JSON.stringify(a.detectProject(process.cwd())));`, { ANTIGRAVITY_CONVERSATION_ID: ID2, MYDASH_LANG: 'zh' });
  assert.match(out.source, /Antigravity/);
  assert.match(out.source, /[一-鿿]/);
  assert.ok(out.source.includes(wp('agy-proj')));
});

function writeTranscript(sb, id, lines) {
  const dir = path.join(sb.data, 'brain', id, '.system_generated', 'logs'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript_full.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
}
test('publishCalls(): finds foliopier publish commands in an Antigravity transcript, ignores the rest', t => {
  const sb = sandbox(t);
  writeTranscript(sb, ID1, [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-12T10:00:00Z', content: '<USER_REQUEST>please run foliopier publish x.md --slug from-the-user</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:01:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'foliopier publish ./plan.md --title "A plan" --slug demo', WaitMsBeforeAsync: 500 } }] },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12 10:02:00+00:00', tool_calls: [{ name: 'run_command', args: { CommandLine: 'mydash publish a.md -s other-one' } }] },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:03:00Z', tool_calls: [{ name: 'write_file', args: { Path: '/x', Content: 'foliopier publish a.md --slug not-a-command' } }] },
    // one step, two calls: only the run_command's own CommandLine counts, never the write_file content next to it
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:04:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'pwd' } }, { name: 'write_file', args: { Path: '/x', Content: 'foliopier publish a.md --slug demo' } }] },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:05:00Z', tool_calls: [{ name: 'write_file', args: { Path: '/x', Content: 'x' } }, { name: 'run_command', args: JSON.stringify({ CommandLine: 'foliopier publish b.md -s string-args' }) }] },
  ]);
  writeTranscript(sb, 'not-a-uuid-folder', [{ created_at: '2026-12-12T10:01:00Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'foliopier publish a.md --slug stray' } }] }]);
  const out = run(sb, `
    const a = await import(${lib('agents.mjs')});
    const only = a.publishCalls('antigravity'), all = a.publishCalls();
    console.log(JSON.stringify({ only, all, match: a.matchAgent(only, 'demo', '2026-12-12T10:01:30Z'), late: a.matchAgent(only, 'demo', '2026-12-12T11:00:00Z') }));`);
  assert.deepEqual(out.only.map(c => [c.agent, c.slug]).sort(), [['antigravity', 'demo'], ['antigravity', 'other-one'], ['antigravity', 'string-args']]);
  assert.equal(out.only.filter(c => c.slug === 'demo').length, 1, 'the mixed step adds no second demo');
  assert.equal(out.only.find(c => c.slug === 'demo').ts, Date.parse('2026-12-12T10:01:00Z'));
  assert.deepEqual(out.all.map(c => c.slug).sort(), ['demo', 'other-one', 'string-args']);
  assert.equal(out.match, 'antigravity');
  assert.equal(out.late, null);
});

test('publishCalls(): Claude and Codex attribution is exactly as before (only the mydash command name; foliopier calls are not recognised for them here)', t => {
  const sb = sandbox(t);
  const proj = path.join(sb.env.MYDASH_CLAUDE_PROJECTS, '-Users-example-proj'); fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 's1.jsonl'), [
    { type: 'assistant', timestamp: '2026-12-12T10:00:00Z', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'mydash publish a.md --slug old-name' } }] } },
    { type: 'assistant', timestamp: '2026-12-12T10:05:00Z', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'foliopier publish a.md --slug new-name' } }] } },
  ].map(l => JSON.stringify(l)).join('\n'));
  const day = path.join(sb.env.MYDASH_CODEX_HOME, 'sessions', '2026', '12', '12'); fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, 'rollout-x-abc.jsonl'), JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T10:06:00Z', payload: { type: 'function_call', arguments: JSON.stringify({ cmd: 'mydash publish a.md --slug codex-one' }) } }) + '\n');
  const out = run(sb, `const a = await import(${lib('agents.mjs')}); console.log(JSON.stringify({ all: a.publishCalls().map(c => [c.agent, c.slug]).sort(), claude: a.publishCalls('claude').length }));`);
  assert.deepEqual(out.all, [['claude', 'old-name'], ['codex', 'codex-one']]);
  assert.equal(out.claude, 1);
});

test('malformed workspace URIs and paths with a NUL are skipped; the next source or workspace is used', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [
    { id: ID1, ws: JSON.stringify(['file:garbage', 'file://remote-host/share/x', 'file:///tmp/a%00b', 'http://example.com/x', 42, uri('good')]) },
    // raw control characters that new URL() would quietly strip (trailing NUL, embedded newline, embedded tab) or percent-encode (trailing DEL)
    { id: ID4, ws: JSON.stringify([uri('ctl') + '\u0000', uri('ctl') + '\n', uri('ctl') + '/a\nb', uri('ctl') + '/a\tb', uri('ctl') + '\u007f', uri('fine-after')]) },
    { id: ID2, ws: JSON.stringify(['file:garbage']) },
    { id: ID3, ws: JSON.stringify([uri('db-one')]) },
  ]);
  fs.mkdirSync(path.join(sb.home, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', `${ID3}.json`), JSON.stringify({ workspace: wp('nul') + '\0x' }));
  const out = run(sb, `
    const s = await import(${lib('antigravity-store.mjs')});
    console.log(JSON.stringify({ ws: s.conversations().filter(c => c.id === ${JSON.stringify(ID1)})[0].workspaces, dirs: [${JSON.stringify(ID1)}, ${JSON.stringify(ID2)}, ${JSON.stringify(ID3)}].map(i => s.launchDir(i)), ctl: s.conversations({ ids: [${JSON.stringify(ID4)}] })[0].workspaces }));`);
  assert.deepEqual(out.ws, [wp('good')]);
  assert.deepEqual(out.ctl, [wp('fine-after')], 'a raw control character anywhere in the URI rejects that URI');
  assert.deepEqual(out.dirs, [wp('good'), null, wp('db-one')], 'a state-file path with a NUL falls through to the database');
});

test('single-conversation lookups ask the database for just that row', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID1, ws: JSON.stringify([uri('one')]) }, { id: ID2, ws: JSON.stringify([uri('two')]) }]);
  const out = run(sb, `
    const s = await import(${lib('antigravity-store.mjs')});
    s.conversations(); // warm-up: the store loads node:sqlite itself (with its warning suppressed) before this script touches it
    const real = (await import('node:sqlite')).DatabaseSync.prototype.prepare;
    const sqls = [];
    (await import('node:sqlite')).DatabaseSync.prototype.prepare = function (sql) { sqls.push(String(sql)); return real.call(this, sql); };
    const one = s.launchDir(${JSON.stringify(ID2)}), notIds = s.conversations({ ids: ['x', '../y'] });
    console.log(JSON.stringify({ one, notIds, sqls }));`);
  assert.equal(out.one, wp('two'));
  assert.deepEqual(out.notIds, []);
  assert.equal(out.sqls.length, 1);
  assert.match(out.sqls[0], /WHERE conversation_id IN \(\?\)/);
});

test('no workspace inside a Git repository: the project is the repository (as for Claude and Codex), never "/"', needSqlite, t => {
  const sb = sandbox(t);
  makeDb(sb, [{ id: ID1, ws: '' }]);
  const repo = path.join(sb.root, 'my-repo'), sub = path.join(repo, 'deeper');
  fs.mkdirSync(sub, { recursive: true });
  const git = spawnSync('git', ['init', '-q', repo], { encoding: 'utf8' });
  if (git.status !== 0) return t.skip('git is not available');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const a = await import(${lib('agents.mjs')}); console.log(JSON.stringify(a.detectProject(process.cwd())));`], { cwd: sub, env: { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: ID1 }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout);
  assert.equal(p.name, 'my-repo');
  assert.equal(p.session, false);
  assert.equal(p.agent, 'antigravity');
  assert.match(p.source, /git repository/);
  assert.notEqual(p.name, '');
});
