// Antigravity conversations in the session viewer: reading a transcript, finding conversations (database + the hooks' state
// files), grouping them into projects, busy / idle / ended, and what may be read. Everything uses temp folders and invented
// ids, titles, paths and texts; the real ~/.gemini and ~/.mydash are never touched. Each scenario runs in a child process
// (lib/sessions.mjs keeps its discovery cache for a few seconds).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const ID1 = '21111111-2222-4333-8444-555555555551';
const ID2 = '21111111-2222-4333-8444-555555555552';
const ID3 = '21111111-2222-4333-8444-555555555553';
const ID4 = '21111111-2222-4333-8444-555555555554';
const ID5 = '21111111-2222-4333-8444-555555555555';
const TOKEN = 'FAKE-CSRF-TOKEN-never-show-this-7f3a9c';
let DatabaseSync = null;
try { DatabaseSync = createRequire(import.meta.url)('node:sqlite').DatabaseSync; } catch {}
const needSqlite = { skip: DatabaseSync ? false : 'node:sqlite is not available in this Node' };

function sandbox(t) {
  // the real path (macOS's temp folder sits under the /var symlink): no symlinked folder above the data root, as in a real install
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-sessions-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'agy'), MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT']) delete env[k];
  for (const d of [env.HOME, env.MYDASH_ANTIGRAVITY_DATA, env.MYDASH_HOME]) fs.mkdirSync(d, { recursive: true });
  const sb = { root, env, data: env.MYDASH_ANTIGRAVITY_DATA, home: env.MYDASH_HOME };
  setSessions(sb, true);
  return sb;
}
function setSessions(sb, enabled) { fs.writeFileSync(path.join(sb.home, 'config.json'), JSON.stringify({ terminalSessions: { enabled } })); }
const lib = f => JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', f)).href);
// Run a snippet (ES module, top-level await) in the sandbox; it ends with emit(value) and stdout is that value as JSON.
// timeout (ms): a snippet that could loop forever is killed, and the test fails instead of hanging
function run(sb, script, { timeout } = {}) {
  const prelude = `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', prelude + script], { cwd: sb.root, env: sb.env, encoding: 'utf8', ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}) });
  assert.ok(!r.error, `the snippet did not finish: ${r.error?.code || r.error}`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// parseTranscript on fixtures given as text; they travel in a temp file, never in the command line (Windows limits it to ~32k characters)
function parse(sb, ...texts) {
  const files = texts.map((x, i) => { const p = path.join(sb.root, 'fixture-' + i + '.txt'); fs.writeFileSync(p, x); return p; });
  return run(sb, `const s = await import(${lib('sessions.mjs')}); const fs = await import('node:fs');
    emit(${JSON.stringify(files)}.map(f => s.parseTranscript(fs.readFileSync(f, 'utf8'), 'antigravity')));`);
}
const jsonl = xs => xs.map(x => JSON.stringify(x)).join('\n') + '\n';
const wrap = text => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is 2026-12-12T10:00:00Z. Active document: none.\n</ADDITIONAL_METADATA>`;
const userStep = (i, text, extra = {}) => ({ step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date(Date.UTC(2026, 11, 12, 10, 0, i)).toISOString(), content: wrap(text), ...extra });
const modelStep = (i, content, toolCalls) => ({ step_index: i, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date(Date.UTC(2026, 11, 12, 10, 0, i)).toISOString(), ...(content ? { content } : {}), ...(toolCalls ? { tool_calls: toolCalls } : {}) });

function makeDb(sb, rows) {
  const db = new DatabaseSync(path.join(sb.data, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT, status TEXT, not_fully_idle NUMERIC, killed NUMERIC)');
  const ins = db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,?)');
  for (const r of rows) ins.run(r.id, r.title ?? '', 'preview', 3, r.at ?? new Date().toISOString(), r.ws ? JSON.stringify(r.ws.map(w => pathToFileURL(w).href)) : '', r.status ?? 'CASCADE_RUN_STATUS_IDLE', 0, r.killed ?? 0);
  db.close();
}
const transcriptOf = (sb, id) => path.join(sb.data, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
function writeTranscript(sb, id, steps) {
  const f = transcriptOf(sb, id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof steps === 'string' ? steps : jsonl(steps));
  return f;
}
function writeState(sb, id, o) {
  const dir = path.join(sb.home, 'state', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ agent: 'antigravity', ...o }));
}
// a hub file as the app leaves it, with a recognisable fake token that must never come out anywhere
function writeHub(sb, pid) {
  const dir = path.join(sb.data, 'daemon');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hub_1.json'), JSON.stringify({ pid, httpPort: 4321, lsVersion: '1.0.0', csrfToken: TOKEN }));
}
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
const dir = (sb, name) => { const d = path.join(sb.root, 'work', name); fs.mkdirSync(d, { recursive: true }); return d; };

test('a transcript becomes chat rows: wrapper stripped, tool names only, system messages and other steps left out', t => {
  const sb = sandbox(t);
  const text = jsonl([
    userStep(0, 'Please tidy the demo folder'),
    { step_index: 1, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'System note: the background command finished' },
    modelStep(2, 'I will look at the folder first.', [{ name: 'run_command', args: { CommandLine: 'ls /Users/example/demo', WaitMsBeforeAsync: 500 } }, { name: 'write_file', args: { Path: '/Users/example/demo/a.txt', Content: 'secret body' } }]),
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'raw tool output that is not a message' },
    modelStep(4, 'All tidy now.'),
    // a message sent from FolioPier arrives as an ordinary user input (here without the wrapper) and shows as the user's
    { step_index: 5, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-12T10:05:00.000Z', content: 'Thanks, also check the notes folder' },
    { step_index: 6, source: 'SYSTEM', type: 'USER_INPUT', status: 'DONE', content: wrap('this is not the user') },
  ]) + 'null\n[1]\n{"type":';
  const [out] = parse(sb, text);
  assert.deepEqual(out.map(r => [r.kind, r.text ?? r.tools]), [
    ['user', 'Please tidy the demo folder'],
    ['assistant', 'I will look at the folder first.'],
    ['tools', ['run_command', 'write_file']],
    ['assistant', 'All tidy now.'],
    ['user', 'Thanks, also check the notes folder'],
  ]);
  assert.equal(out[0].at, '2026-12-12T10:00:00.000Z');
  const all = JSON.stringify(out);
  for (const leaked of ['System note', 'ADDITIONAL_METADATA', 'USER_REQUEST', 'CommandLine', '/Users/example/demo', 'secret body', 'raw tool output', 'not the user']) assert.equal(all.includes(leaked), false, leaked);
});

test('what the user wrote: complete metadata blocks removed, the first complete request shown, cut-off and unwrapped input handled', t => {
  const sb = sandbox(t);
  const meta = '<ADDITIONAL_METADATA>\nThe current local time is 2026-12-12T10:00:00Z.\n</ADDITIONAL_METADATA>';
  const cases = [
    ['wrapped', '<USER_REQUEST>\nfirst question\n</USER_REQUEST>\n' + meta, 'first question'],
    ['unwrapped', 'a plain message from the web page', 'a plain message from the web page'],
    ['unwrapped with metadata', meta + '\nplain text after metadata\n' + meta, 'plain text after metadata'],
    ['request cut off', '<USER_REQUEST>\nthe request was cut o', 'the request was cut o'],
    ['request cut off before metadata', '<USER_REQUEST>\nthe request text\n<ADDITIONAL_METADATA>\nhalf a block', 'the request text'],
    ['several wrappers', '<USER_REQUEST>\nfirst body\n</USER_REQUEST>\n' + meta + '\n<USER_REQUEST>\nsecond body\n</USER_REQUEST>', 'first body'],
    ['metadata between wrappers is not shown', '<USER_REQUEST>\nbody one\n</USER_REQUEST>' + meta + 'tail text', 'body one'],
    ['request cut off right before a metadata block', '<USER_REQUEST>keep<ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>tail', 'keep'],
    ['metadata inside a complete request', '<USER_REQUEST>a<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>b</USER_REQUEST>', 'ab'],
    ['request tag inside metadata is ignored', '<ADDITIONAL_METADATA><USER_REQUEST>not this</USER_REQUEST></ADDITIONAL_METADATA>the real text', 'the real text'],
    ['metadata only', meta, null],
    ['unfinished metadata only', '<ADDITIONAL_METADATA>\nnever closed', null],
    ['empty request', '<USER_REQUEST>\n\n</USER_REQUEST>' + meta, null],
  ];
  const [rows] = parse(sb, jsonl(cases.map(([, content], i) => ({ step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', content }))));
  assert.deepEqual(rows.map(r => r.text), cases.filter(c => c[2] !== null).map(c => c[2]));
  assert.equal(JSON.stringify(rows).includes('METADATA'), false);
  assert.equal(JSON.stringify(rows).includes('second body'), false);
});

test('one malformed record does not hide the conversation around it', t => {
  const sb = sandbox(t);
  const text = jsonl([
    userStep(0, 'before the damage'),
    { step_index: 1, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: [null] },
    { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: [null, 5, { text: 7 }] },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: [null, { type: 'text', text: 'kept text' }, { type: 'tool_result', text: 'tool output that is not a message' }, { text: 'untyped part' }], tool_calls: [null, 5, { name: 'run_command' }, { name: { x: 1 } }] },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', content: { not: 'a list' }, tool_calls: 'nope' },
    { step_index: 'five', source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'a step with an odd index', created_at: 12 },
    modelStep(6, 'after the damage'),
  ]);
  const [rows] = parse(sb, text);
  assert.deepEqual(rows.map(r => r.text ?? r.tools.length), ['before the damage', 'kept text', 1, 'a step with an odd index', 'after the damage']);
  assert.equal(rows[3].at, null);
  assert.equal(JSON.stringify(rows).includes('tool output'), false, 'a tool_result part is not message text');
  assert.equal(JSON.stringify(rows).includes('untyped part'), false);
});

test('messages with a secret are hidden whole; the same step shown twice is one row; at most 100 rows', t => {
  const sb = sandbox(t);
  const key = 'sk-' + 'x'.repeat(48);
  const steps = [userStep(0, 'my key is ' + key), modelStep(1, 'first draft'), modelStep(1, 'final reply'), modelStep(2, 'reply with ' + key)];
  for (let i = 3; i < 160; i++) steps.push(i % 2 ? modelStep(i, 'reply ' + i) : userStep(i, 'question ' + i));
  const out = parse(sb, jsonl(steps.slice(0, 4)), jsonl(steps));
  const [small, big] = out;
  assert.deepEqual(small.map(r => r.text), ['Message hidden because it may contain a secret.', 'final reply', 'Message hidden because it may contain a secret.']);
  assert.equal(JSON.stringify(out).includes('x'.repeat(48)), false);
  assert.equal(big.length, 100);
  assert.equal(big.at(-1).text, 'reply 159');
});

test('a conversation is read from the last 2 MB of its transcript only', needSqlite, t => {
  const sb = sandbox(t);
  const ws = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'Big one', ws: [ws] }]);
  const filler = { step_index: 1, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'x'.repeat(100000) };
  const steps = [userStep(0, 'the very first request'), ...Array.from({ length: 30 }, (_, i) => ({ ...filler, step_index: i + 1 })), userStep(40, 'the latest request'), modelStep(41, 'the latest reply')];
  writeTranscript(sb, ID1, steps);
  assert.ok(fs.statSync(transcriptOf(sb, ID1)).size > 2 * 1024 * 1024);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit(s.readSession(${JSON.stringify(ID1)}).messages.map(m => m.text));`);
  assert.deepEqual(out, ['the latest request', 'the latest reply']);
});

test('discovery: two conversations in the database, listSessions(project) gives only the one in that project', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj'), other = dir(sb, 'other');
  makeDb(sb, [
    { id: ID1, title: 'Tidy the demo folder', ws: [proj], status: 'CASCADE_RUN_STATUS_RUNNING' },
    { id: ID2, title: 'Something elsewhere', ws: [other] },
    { id: ID3, title: 'Killed one', ws: [proj], killed: 1 },
    { id: ID4, title: 'No workspace at all' },
  ]);
  for (const id of [ID1, ID2, ID3, ID4]) writeTranscript(sb, id, [userStep(0, 'hello from ' + id.slice(-1)), modelStep(1, 'reply')]);
  writeHub(sb, process.pid);
  const call = `const s = await import(${lib('sessions.mjs')});
    const slim = l => l.map(x => ({ id: x.id, agent: x.agent, project: x.project, state: x.state, title: x.title, hasTranscript: 'transcript' in x }));
    emit({ proj: slim(s.listSessions('proj')), other: slim(s.listSessions('other')), all: slim(s.listSessions()), read: s.readSession(${JSON.stringify(ID1)}) });`;
  const out = run(sb, call);
  assert.deepEqual(out.proj, [{ id: ID1, agent: 'antigravity', project: 'proj', state: 'busy', title: 'Tidy the demo folder', hasTranscript: false }]);
  assert.deepEqual(out.other.map(x => x.id), [ID2]);
  assert.equal(out.other[0].state, 'idle');
  assert.deepEqual(out.all.map(x => x.id).sort(), [ID1, ID2], 'a killed conversation and one without a workspace are not listed');
  assert.deepEqual(out.read.messages.map(m => m.text), ['hello from 1', 'reply']);
  assert.equal(out.read.agent, 'antigravity');
  // gating: exactly like the other agents, nothing is listed or readable while terminal sessions are off
  setSessions(sb, false);
  const off = run(sb, call);
  assert.deepEqual([off.proj, off.other, off.all, off.read], [[], [], [], null]);
});

test('the project is the hook-recorded workspace first, then the database one, never the filesystem root', needSqlite, t => {
  const sb = sandbox(t);
  const a = dir(sb, 'proj-a'), b = dir(sb, 'proj-b'), c = dir(sb, 'proj-c');
  makeDb(sb, [{ id: ID1, title: 'One', ws: [a] }, { id: ID2, title: 'Two', ws: [b] }, { id: ID3, title: 'Three', ws: [path.parse(a).root] }]);
  for (const id of [ID1, ID2, ID3, ID4]) writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  writeState(sb, ID1, { state: 'idle', at: new Date().toISOString(), workspace: c, cwd: c, transcript: transcriptOf(sb, ID1) }); // the hook says proj-c
  writeState(sb, ID4, { state: 'idle', at: new Date().toISOString(), workspace: b, cwd: b }); // hooks only, not in the database
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ a: s.listSessions('proj-a').map(x => x.id), b: s.listSessions('proj-b').map(x => x.id).sort(), c: s.listSessions('proj-c').map(x => x.id), all: s.listSessions().map(x => x.id).sort() });`);
  assert.deepEqual(out.a, []);
  assert.deepEqual(out.c, [ID1]);
  assert.deepEqual(out.b, [ID2, ID4]);
  assert.equal(out.all.includes(ID3), false, 'a conversation in "/" does not make a project called "/"');
});

test('busy and idle come from the database, the hooks win when newer, only old idle conversations are ended by age', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const now = Date.now(), iso = ms => new Date(ms).toISOString();
  makeDb(sb, [
    { id: ID1, title: 'Database busy', ws: [proj], status: 'CASCADE_RUN_STATUS_RUNNING', at: iso(now - 60000) },
    { id: ID2, title: 'Hook newer', ws: [proj], status: 'CASCADE_RUN_STATUS_IDLE', at: iso(now - 60000) },
    { id: ID3, title: 'Hook older', ws: [proj], status: 'CASCADE_RUN_STATUS_IDLE', at: iso(now - 60000) },
    { id: ID4, title: 'Idle for days', ws: [proj], status: 'CASCADE_RUN_STATUS_IDLE', at: iso(now - 3 * 86400000) },
    { id: ID5, title: 'Busy for days', ws: [proj], status: 'CASCADE_RUN_STATUS_RUNNING', at: iso(now - 3 * 86400000) },
  ]);
  for (const id of [ID1, ID2, ID3, ID4, ID5]) {
    const f = writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
    if (id === ID4 || id === ID5) fs.utimesSync(f, new Date(now - 3 * 86400000), new Date(now - 3 * 86400000));
  }
  writeState(sb, ID2, { state: 'busy', at: iso(now - 1000), workspace: proj });
  writeState(sb, ID3, { state: 'busy', at: iso(now - 600000), workspace: proj });
  writeHub(sb, process.pid);
  const call = `const s = await import(${lib('sessions.mjs')}); emit(Object.fromEntries(s.listSessions('proj').map(x => [x.id, x.state])));`;
  assert.deepEqual(run(sb, call), { [ID1]: 'busy', [ID2]: 'busy', [ID3]: 'idle', [ID4]: 'ended', [ID5]: 'busy' });
  // the app is not running (a hub file with a dead pid): everything is ended
  writeHub(sb, deadPid());
  assert.deepEqual(run(sb, call), { [ID1]: 'ended', [ID2]: 'ended', [ID3]: 'ended', [ID4]: 'ended', [ID5]: 'ended' });
  // no hub file at all: ended too
  fs.rmSync(path.join(sb.data, 'daemon'), { recursive: true });
  assert.deepEqual(Object.values(run(sb, call)), ['ended', 'ended', 'ended', 'ended', 'ended']);
});

test('the hub token is never read out: it appears in no list, no conversation and no store result', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'Hub test', ws: [proj] }]);
  writeTranscript(sb, ID1, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  for (const pid of [process.pid, deadPid()]) {
    writeHub(sb, pid);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const s = await import(${lib('sessions.mjs')}), a = await import(${lib('antigravity-store.mjs')});
      process.stdout.write(JSON.stringify({ running: a.appRunning(), list: s.listSessions(), one: s.readSession(${JSON.stringify(ID1)}), convs: a.conversations() }));`], { cwd: sb.root, env: sb.env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).running, pid === process.pid);
    assert.equal((r.stdout + r.stderr).includes(TOKEN), false);
    assert.equal((r.stdout + r.stderr).includes('csrf'), false);
  }
});

test('appRunning: only a live pid counts; odd hub files are ignored', t => {
  const sb = sandbox(t);
  const call = `const a = await import(${lib('antigravity-store.mjs')}); emit(a.appRunning());`;
  assert.equal(run(sb, call), false, 'no daemon folder');
  const hubDir = path.join(sb.data, 'daemon');
  fs.mkdirSync(hubDir, { recursive: true });
  fs.writeFileSync(path.join(hubDir, 'hub_1.json'), 'not json');
  fs.writeFileSync(path.join(hubDir, 'hub_2.json'), JSON.stringify({ httpPort: 1, csrfToken: TOKEN }));
  fs.writeFileSync(path.join(hubDir, 'hub_3.json'), JSON.stringify({ pid: -5 }));
  fs.writeFileSync(path.join(hubDir, 'other.json'), JSON.stringify({ pid: process.pid }));
  assert.equal(run(sb, call), false);
  fs.writeFileSync(path.join(hubDir, 'hub_4.json'), JSON.stringify({ pid: process.pid, csrfToken: TOKEN }));
  assert.equal(run(sb, call), true, 'one live hub among stale ones is enough');
});

test('only the conversation\'s own transcript can be read, whatever a state file says', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID2, title: 'Somebody else', ws: [proj] }]);
  writeTranscript(sb, ID2, [userStep(0, 'private words of another conversation'), modelStep(1, 'ok')]);
  const stolen = path.join(sb.home, 'config.json');
  // hook-only state files (no database row, no workspace key) pointing at another conversation's file and at a file outside brain/
  writeState(sb, ID1, { state: 'idle', at: new Date().toISOString(), cwd: proj, transcript: transcriptOf(sb, ID2), transcript_path: transcriptOf(sb, ID2) });
  writeState(sb, ID3, { state: 'idle', at: new Date().toISOString(), cwd: proj, transcript: stolen });
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ one: s.readSession(${JSON.stringify(ID1)}), three: s.readSession(${JSON.stringify(ID3)}), own: s.readSession(${JSON.stringify(ID2)})?.messages.map(m => m.text), ids: s.listSessions('proj').map(x => x.id) });`);
  assert.equal(out.one, null);
  assert.equal(out.three, null);
  assert.deepEqual(out.own, ['private words of another conversation', 'ok']);
  assert.deepEqual(out.ids, [ID2]);
});

test('without node:sqlite there are no Antigravity rows from the database, and nothing crashes', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'Hidden without sqlite', ws: [proj] }]);
  writeTranscript(sb, ID1, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  // a Claude session in the same project keeps working
  const claudeDir = path.join(sb.env.MYDASH_CLAUDE_PROJECTS, 'p');
  fs.mkdirSync(claudeDir, { recursive: true });
  const claudeFile = path.join(claudeDir, 'claude-session-111.jsonl');
  fs.writeFileSync(claudeFile, jsonl([{ type: 'user', cwd: proj, message: { content: 'hello' } }]));
  fs.mkdirSync(path.join(sb.home, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', 'claude-session-111.json'), JSON.stringify({ agent: 'claude', state: 'idle', at: new Date().toISOString(), transcript: claudeFile }));
  const call = (off) => `const a = await import(${lib('antigravity-store.mjs')}); ${off ? 'a.setSqliteForTests(null);' : ''} const s = await import(${lib('sessions.mjs')}); emit({ conversations: a.conversations(), ids: s.listSessions('proj').map(x => x.id) });`;
  assert.deepEqual(run(sb, call(false)).ids.sort(), [ID1, 'claude-session-111'].sort());
  const out = run(sb, call(true));
  assert.deepEqual(out, { conversations: [], ids: ['claude-session-111'] });
});

test('a killed conversation stays gone when a hook state file exists; one with no database row is still listed', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'Killed', ws: [proj], killed: 1 }, { id: ID3, title: 'Alive', ws: [proj] }]);
  for (const id of [ID1, ID2, ID3]) writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  for (const id of [ID1, ID2]) writeState(sb, id, { state: 'idle', at: new Date().toISOString(), workspace: proj, cwd: proj, transcript: transcriptOf(sb, id) });
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ ids: s.listSessions('proj').map(x => x.id).sort(), killed: s.readSession(${JSON.stringify(ID1)}), unknown: s.readSession(${JSON.stringify(ID2)})?.id });`);
  assert.deepEqual(out.ids, [ID2, ID3]);
  assert.equal(out.killed, null);
  assert.equal(out.unknown, ID2);
});

test('a transcript that is a symlink (or sits in a symlinked folder) can never show another conversation', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'File alias', ws: [proj] }, { id: ID2, title: 'The real one', ws: [proj] }, { id: ID3, title: 'Folder alias', ws: [proj] }]);
  writeTranscript(sb, ID2, [userStep(0, 'words of the real conversation'), modelStep(1, 'ok')]);
  try {
    const own = transcriptOf(sb, ID1);
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.symlinkSync(transcriptOf(sb, ID2), own);
    fs.symlinkSync(path.join(sb.data, 'brain', ID2), path.join(sb.data, 'brain', ID3), 'dir');
  } catch (e) { t.skip('symlinks cannot be created here: ' + e.code); return; }
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ ids: s.listSessions('proj').map(x => x.id), file: s.readSession(${JSON.stringify(ID1)}), folder: s.readSession(${JSON.stringify(ID3)}), real: s.readSession(${JSON.stringify(ID2)})?.messages.map(m => m.text) });`);
  assert.deepEqual(out.ids, [ID2]);
  assert.equal(out.file, null);
  assert.equal(out.folder, null);
  assert.deepEqual(out.real, ['words of the real conversation', 'ok']);
});

test('appRunning looks at every hub file, newest first, not just the first few', t => {
  const sb = sandbox(t);
  const hubDir = path.join(sb.data, 'daemon');
  fs.mkdirSync(hubDir, { recursive: true });
  const dead = deadPid(), old = new Date(Date.now() - 86400000);
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(hubDir, `hub_${String(i).padStart(2, '0')}.json`), JSON.stringify({ pid: dead, csrfToken: TOKEN }));
  fs.writeFileSync(path.join(hubDir, 'hub_zz.json'), JSON.stringify({ pid: process.pid, csrfToken: TOKEN }));
  fs.utimesSync(path.join(hubDir, 'hub_zz.json'), old, old);
  assert.equal(run(sb, `const a = await import(${lib('antigravity-store.mjs')}); emit(a.appRunning());`), true);
});

test('a killed Antigravity id never hides another agent\'s session with the same id', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: ID1, title: 'Killed', ws: [proj], killed: 1 }]);
  writeTranscript(sb, ID1, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  writeState(sb, ID1, { state: 'busy', at: new Date().toISOString(), workspace: proj, cwd: proj, transcript: transcriptOf(sb, ID1) });
  const day = path.join(sb.env.MYDASH_CODEX_HOME, 'sessions/2026/12/12');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, 'rollout-2026-12-12T10-00-00-' + ID1 + '.jsonl'), jsonl([{ type: 'session_meta', payload: { id: ID1, cwd: proj, source: 'cli' } }, { type: 'event_msg', timestamp: '2026-12-12T10:00:00Z', payload: { type: 'user_message', message: 'words in the Codex session' } }]));
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ list: s.listSessions('proj').map(x => [x.id, x.agent, x.state]), read: s.readSession(${JSON.stringify(ID1)}) });`);
  assert.deepEqual(out.list, [[ID1, 'codex', 'unknown']], 'the Antigravity hook\'s busy state is not inherited');
  assert.equal(out.read.agent, 'codex');
  assert.equal(out.read.state, 'unknown');
  assert.deepEqual(out.read.messages.map(m => m.text), ['words in the Codex session']);
});

test('a busy or unknown conversation is never ended by age, even when only its hook file knows it', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const old = Date.now() - 3 * 86400000, oldIso = new Date(old).toISOString();
  makeDb(sb, [{ id: ID5, title: 'Row only to make a database', ws: [proj] }]);
  for (const id of [ID1, ID2, ID3, ID4]) {
    const f = writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
    fs.utimesSync(f, new Date(old), new Date(old));
  }
  writeTranscript(sb, ID5, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  writeState(sb, ID1, { state: 'busy', at: oldIso, cwd: proj, transcript: transcriptOf(sb, ID1) });               // no workspace key: the folder it ran in
  writeState(sb, ID2, { state: 'something-else', at: oldIso, workspace: proj, transcript: transcriptOf(sb, ID2) }); // unknown state
  writeState(sb, ID3, { state: 'idle', at: oldIso, workspace: proj, transcript: transcriptOf(sb, ID3) });
  writeState(sb, ID4, { state: 'busy', at: oldIso, cwd: path.parse(proj).root, transcript: transcriptOf(sb, ID4) }); // nowhere usable
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); emit({ proj: Object.fromEntries(s.listSessions('proj').map(x => [x.id, x.state])), all: s.listSessions().map(x => x.id), four: s.readSession(${JSON.stringify(ID4)}) });`);
  assert.equal(out.proj[ID1], 'busy');
  assert.equal(out.proj[ID2], 'unknown');
  assert.equal(out.proj[ID3], 'ended');
  assert.equal(out.all.includes(ID4), false, 'a state file without a usable folder does not fall through to the generic hook path');
  assert.equal(out.four, null);
});

test('killed ids survive a failed database read', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const LOWER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  makeDb(sb, [{ id: LOWER, title: 'Killed', ws: [proj], killed: 1 }, { id: ID1, title: 'Killed too', ws: [proj], killed: 1 }, { id: ID2, title: 'Alive', ws: [proj] }]);
  for (const id of [LOWER, ID1, ID2]) {
    writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
    writeState(sb, id, { state: 'idle', at: new Date().toISOString(), workspace: proj, cwd: proj, transcript: transcriptOf(sb, id) });
  }
  writeHub(sb, process.pid);
  const db = path.join(sb.data, 'conversation_summaries.db');
  const out = run(sb, `const { SessionDiscovery } = await import(${lib('session-discovery.mjs')}); const fs = await import('node:fs');
    const d = new SessionDiscovery(), ids = () => d.all().map(r => r.id).sort();
    const first = { ids: ids(), hidden: [${JSON.stringify(LOWER)}, ${JSON.stringify(ID1)}].map(id => d.isHidden('antigravity', id)) };
    fs.writeFileSync(${JSON.stringify(db)}, 'not a database');   // a read that fails
    d.invalidate();
    const broken = { ids: ids(), hidden: [${JSON.stringify(LOWER)}, ${JSON.stringify(ID1)}].map(id => d.isHidden('antigravity', id)) };
    fs.rmSync(${JSON.stringify(db)});                            // no database at all
    d.invalidate();
    const missing = { ids: ids(), hidden: [${JSON.stringify(LOWER)}, ${JSON.stringify(ID1)}].map(id => d.isHidden('antigravity', id)) };
    emit({ first, broken, missing, other: d.isHidden('codex', ${JSON.stringify(ID1)}) });`);
  assert.deepEqual(out.first, { ids: [ID2], hidden: [true, true] });
  // the live conversation is still known from its hook file; the killed ones stay gone although the database cannot say so now
  assert.deepEqual(out.broken, { ids: [ID2], hidden: [true, true] });
  assert.deepEqual(out.missing, { ids: [ID2], hidden: [true, true] });
  assert.equal(out.other, false, 'hiding is per agent');
});

test('a database status nobody knows is "unknown" and never expires', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const old = Date.now() - 3 * 86400000;
  makeDb(sb, [{ id: ID1, title: 'Odd status', ws: [proj], status: 'CASCADE_RUN_STATUS_SOMETHING_NEW', at: new Date(old).toISOString() }, { id: ID2, title: 'No status', ws: [proj], status: '', at: new Date(old).toISOString() }]);
  for (const id of [ID1, ID2]) { const f = writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]); fs.utimesSync(f, new Date(old), new Date(old)); }
  writeHub(sb, process.pid);
  const out = run(sb, `const a = await import(${lib('antigravity-store.mjs')}), s = await import(${lib('sessions.mjs')});
    emit({ store: a.conversations().map(c => [c.id, c.status]).sort(), list: Object.fromEntries(s.listSessions('proj').map(x => [x.id, x.state])) });`);
  assert.deepEqual(out.store, [[ID1, 'unknown'], [ID2, 'unknown']]);
  assert.deepEqual(out.list, { [ID1]: 'unknown', [ID2]: 'unknown' });
});

test('a hook file that appears inside the discovery cache window follows the same idle-only expiry', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const old = Date.now() - 3 * 86400000, oldIso = new Date(old).toISOString();
  makeDb(sb, [{ id: ID5, title: 'Present from the start', ws: [proj] }]);
  writeTranscript(sb, ID5, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  const staged = path.join(sb.root, 'staged'); fs.mkdirSync(staged);
  const states = { [ID1]: { state: 'busy', at: oldIso }, [ID2]: { state: 'whatever', at: oldIso }, [ID3]: { state: 'idle', at: oldIso } };
  for (const [id, st] of Object.entries(states)) {
    const f = writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
    fs.utimesSync(f, new Date(old), new Date(old));
    fs.writeFileSync(path.join(staged, id + '.json'), JSON.stringify({ agent: 'antigravity', ...st, workspace: proj, cwd: proj, transcript: f }));
  }
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); const fs = await import('node:fs'), path = await import('node:path');
    const first = s.listSessions('proj').map(x => x.id);
    fs.mkdirSync(path.join(process.env.MYDASH_HOME, 'state/agents'), { recursive: true });
    for (const f of fs.readdirSync(${JSON.stringify(staged)})) fs.renameSync(path.join(${JSON.stringify(staged)}, f), path.join(process.env.MYDASH_HOME, 'state/agents', f));
    emit({ first, second: Object.fromEntries(s.listSessions('proj').map(x => [x.id, x.state])) });`);
  assert.deepEqual(out.first, [ID5]);
  assert.equal(out.second[ID1], 'busy');
  assert.equal(out.second[ID2], 'unknown');
  assert.equal(out.second[ID3], 'ended');
});

// Round 5 (ruling P22): an Antigravity conversation id is a canonical lower-case UUID, nothing else. Any other spelling, from
// the database, a hook file name, a URL or the environment, is not an Antigravity id and is skipped (never lower-cased).
// The snippets have a timeout: an earlier version looped for ever on such an id.
const UPPER = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEE21', SAME = UPPER.toLowerCase();

test('an upper-case or mixed-case id in the database is not an Antigravity conversation', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  const MIXED = 'AaAaAaAa-BbBb-4cCc-8dDd-eEeEeEeEeE31';
  makeDb(sb, [{ id: UPPER, title: 'Upper', ws: [proj] }, { id: MIXED, title: 'Mixed', ws: [proj] }, { id: ID1, title: 'Canonical', ws: [proj] }, { id: ID2.toUpperCase().replace(/\d/g, 'A'), title: 'Upper, killed', ws: [proj], killed: 1 }]);
  for (const id of [UPPER, MIXED, SAME, MIXED.toLowerCase(), ID1]) writeTranscript(sb, id, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  writeHub(sb, process.pid);
  const out = run(sb, `const a = await import(${lib('antigravity-store.mjs')}), s = await import(${lib('sessions.mjs')});
    const res = a.listConversations();
    emit({ all: res.list.map(c => c.id), killed: [...res.killed], byUpper: a.conversations({ ids: [${JSON.stringify(UPPER)}] }), byLowerOfUpper: a.conversations({ ids: [${JSON.stringify(SAME)}] }),
      dirs: [${JSON.stringify(UPPER)}, ${JSON.stringify(MIXED)}, ${JSON.stringify(SAME)}].map(a.launchDir), paths: [${JSON.stringify(UPPER)}, ${JSON.stringify(MIXED)}].map(a.transcriptPath),
      list: s.listSessions('proj').map(x => x.id), reads: [${JSON.stringify(UPPER)}, ${JSON.stringify(MIXED)}, ${JSON.stringify(SAME)}].map(id => s.readSession(id)) });`, { timeout: 20_000 });
  assert.deepEqual(out.all, [ID1]);
  assert.deepEqual(out.killed, [], 'a non-canonical killed row is ignored too');
  assert.deepEqual(out.byUpper, []);
  assert.deepEqual(out.byLowerOfUpper, [], 'no case-insensitive match: the stored upper-case row is not this conversation');
  assert.deepEqual(out.dirs, [null, null, null]);
  assert.deepEqual(out.paths, [null, null]);
  assert.deepEqual(out.list, [ID1]);
  assert.deepEqual(out.reads, [null, null, null]);
});

test('an upper-case hook file name is not an Antigravity conversation, and reading it never hangs', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  writeTranscript(sb, SAME, [userStep(0, 'hi'), modelStep(1, 'ok')]);
  writeState(sb, UPPER, { state: 'busy', at: new Date().toISOString(), workspace: proj, cwd: proj, transcript: transcriptOf(sb, SAME) });
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')});
    emit({ list: s.listSessions('proj').map(x => x.id), all: s.listSessions().map(x => x.id), up: s.readSession(${JSON.stringify(UPPER)}) });`, { timeout: 20_000 });
  assert.deepEqual(out.list, []);
  assert.deepEqual(out.all, []);
  assert.equal(out.up, null);
});

test('an upper-case hook-only Claude session with the letters of an Antigravity id stays Claude\'s', needSqlite, t => {
  const sb = sandbox(t);
  const proj = dir(sb, 'proj');
  makeDb(sb, [{ id: SAME, title: 'The Antigravity one', ws: [proj] }]);
  writeTranscript(sb, SAME, [userStep(0, 'antigravity words'), modelStep(1, 'ok')]);
  const folder = path.join(sb.env.MYDASH_CLAUDE_PROJECTS, 'elsewhere');
  fs.mkdirSync(folder, { recursive: true });
  const claudeFile = path.join(folder, 'claude-session.jsonl');
  fs.writeFileSync(claudeFile, jsonl([{ type: 'user', cwd: proj, message: { content: 'claude words' } }]));
  const states = path.join(sb.home, 'state', 'agents');
  fs.mkdirSync(states, { recursive: true });
  fs.writeFileSync(path.join(states, UPPER + '.json'), JSON.stringify({ agent: 'claude', state: 'busy', at: new Date().toISOString(), cwd: proj, transcript: claudeFile }));
  writeHub(sb, process.pid);
  const out = run(sb, `const s = await import(${lib('sessions.mjs')}); const r = id => { const x = s.readSession(id); return x && [x.id, x.agent, x.messages.map(m => m.text)]; };
    emit({ list: s.listSessions('proj').map(x => [x.id, x.agent]).sort(), claude: r(${JSON.stringify(UPPER)}), agy: r(${JSON.stringify(SAME)}) });`, { timeout: 20_000 });
  assert.deepEqual(out.claude, [UPPER, 'claude', ['claude words']]);
  assert.deepEqual(out.agy, [SAME, 'antigravity', ['antigravity words', 'ok']]);
  assert.deepEqual(out.list, [[UPPER, 'claude'], [SAME, 'antigravity']].sort());
});

test('the transcript check is bounded: a non-canonical id, or a folder that is not above the file, ends at once', t => {
  const sb = sandbox(t);
  const file = writeTranscript(sb, SAME, [userStep(0, 'hi')]);
  const out = run(sb, `const g = await import(${lib('antigravity-session.mjs')}); const fs = await import('node:fs'), path = await import('node:path');
    const real = fs.realpathSync(${JSON.stringify(file)});
    emit({ lower: g.allowsTranscript(real, ${JSON.stringify(SAME)}), upper: g.allowsTranscript(real, ${JSON.stringify(UPPER)}),
      below: g.plainPathBelow(${JSON.stringify(path.join(sb.data, 'brain', SAME))}, ${JSON.stringify(file)}),
      elsewhere: g.plainPathBelow(${JSON.stringify(path.join(sb.root, 'elsewhere'))}, ${JSON.stringify(file)}),
      root: g.plainPathBelow(path.parse(${JSON.stringify(file)}).root, ${JSON.stringify(file)}),
      same: g.plainPathBelow(${JSON.stringify(file)}, ${JSON.stringify(file)}) });`, { timeout: 20_000 });
  assert.deepEqual(out, { lower: true, upper: false, below: true, elsewhere: false, root: true, same: false });
});
