// Grok Build (Cursor under its new name): publishing into the right project and reading its conversations, from the app's own list, its
// background service's and the transcripts. Setup is the skill link only. Temp folders, invented ids and texts; the real ~/.grok, ~/.cursor,
// app data and ~/.mydash are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { userMessage } from '../lib/grok-session.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
const needDb = { skip: DatabaseSync ? false : 'this Node has no node:sqlite' };
const id = n => `91111111-2222-4333-8444-55555555555${n}`;
const NOW = Date.now() - 60_000, HOUR = 3600_000;

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-grok-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...p) => path.join(root, ...p);
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), MYDASH_HOME: at('mydash'), MYDASH_AGENT_HOMES: at('agents'), MYDASH_WORKBUDDY_HOME: at('wb'), MYDASH_WORKBUDDY_AI_HOME: at('wb-ai'),
    MYDASH_CLAUDE_HOME: at('claude'), MYDASH_CLAUDE_PROJECTS: at('claude', 'projects'), MYDASH_CODEX_HOME: at('codex'), MYDASH_ANTIGRAVITY_HOME: at('agy-config'), MYDASH_ANTIGRAVITY_DATA: at('agy'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'MYDASH_GROK_HOME', 'CURSOR_CONVERSATION_ID', 'OPENCLAW_SHELL', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'CODEBUDDY_SESSION_ID', 'DSH_SESSION_ID', 'DSH_HOME', 'OPENCODE_SESSION_ID']) delete env[k];
  for (const d of [env.HOME, env.MYDASH_HOME, at('agents', 'grok'), at('work', 'garden')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(at('mydash', 'config.json'), JSON.stringify({ terminalSessions: { enabled: true } }));
  return { root, env, at, garden: at('work', 'garden') };
}
function run(sb, script, extraEnv = {}, cwd = sb.root) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// ---------- records, in the shapes Grok Build writes ----------
const typed = (s, before = '<timestamp>Wednesday, Mar 4, 2026, 9:41 PM (UTC+1)</timestamp>\n') => ({ role: 'user', message: { content: [{ type: 'text', text: `${before}<user_query>\n${s}\n</user_query>` }] } });
const reply = (...content) => ({ role: 'assistant', message: { content: content.map(c => (typeof c === 'string' ? { type: 'text', text: c } : c)) } });
const ended = { type: 'turn_ended', status: 'success' };
const TALK = [typed('Plan the beds'), reply('Let me look.', { type: 'tool_use', name: 'Read', input: { path: 'beds.md' } }), reply('Three beds.'), ended];
function transcript(sb, n, rows = TALK, project = 'work-garden', at = NOW) {
  const dir = sb.at('agents', 'cursor', 'projects', project, 'agent-transcripts', id(n)); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id(n)}.jsonl`);
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r) + '\n').join('')); fs.utimesSync(file, at / 1000, at / 1000);
  return file;
}
function service(sb, n, meta = {}) {
  const dir = sb.at('agents', 'grok', 'agent-host-daemon', 'sessions', id(n)); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ sessionId: id(n), title: 'From the service', isArchived: false, workspacePaths: [sb.garden], createdAtMs: NOW, updatedAtMs: NOW, ...meta }));
}
const LISTFILE = ['agents', 'cursor-app', 'User', 'globalStorage', 'state.vscdb'];
function app(sb, rows) {
  const file = sb.at(...LISTFILE); fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, workspaceId TEXT, createdAt INTEGER, lastUpdatedAt INTEGER, isArchived INTEGER, isSubagent INTEGER, recency INTEGER, value TEXT)');
  const put = db.prepare('INSERT INTO composerHeaders VALUES (?,?,?,?,?,?,?,?)');
  for (const { n, name = 'Garden plan', uri = { scheme: 'file', fsPath: sb.garden }, archived = 0, sub = 0, value } of rows)
    put.run(id(n), 'w', NOW, NOW, archived, sub, NOW, value ?? JSON.stringify({ name, workspaceIdentifier: uri ? { id: 'w', uri } : { id: 'empty-window' } }));
  db.close();
}
const LIST = `const s = await import('./lib/sessions.mjs'); const all = s.listSessions();
  emit(Object.fromEntries((all.sessions || all).map(x => [x.id, { agent: x.agent, title: x.title, state: x.state, project: x.project, canSend: Boolean(x.canSend) }])));`;
const read = (sb, n) => run(sb, `const s = await import('./lib/sessions.mjs'); s.listSessions(); emit(s.readSession('${id(n)}'));`);
const said = out => out.messages.filter(m => m.kind === 'user' || m.kind === 'assistant').map(m => [m.kind, m.text]);

// ---------- what the user wrote ----------
test('only what the user typed is shown, with its time in any zone', () => {
  const ask = 'Water the ferns?\n\nAnd <b>the moss</b>.', stamp = z => `<timestamp>Wednesday, Mar 4, 2026, 9:41 PM (${z})</timestamp>\n`;
  for (const [zone, at] of [['UTC', '21:41'], ['UTC+1', '20:41'], ['UTC+5:30', '16:11'], ['UTC-2', '23:41']])
    assert.deepEqual(userMessage(typed(ask, stamp(zone)).message.content[0].text), { text: ask, at: `2026-03-04T${at}:00.000Z` }, zone);
  assert.equal(userMessage(`${stamp('UTC').replace('9:41 PM', '12:05 AM')}<user_query>x</user_query>`).at, '2026-03-04T00:05:00.000Z');
  for (const before of ['', '<timestamp>soon</timestamp>\n', '<system_reminder>\nmind the gap\n</system_reminder>\n<attached_files>\nbeds.md\n</attached_files>\n'])
    assert.deepEqual(userMessage(`${before}<user_query>\n${ask}\n</user_query>`), { text: ask, at: null }, before);
  assert.equal(userMessage('<user_query>one</user_query>\n<user_query>two</user_query>').text, 'one\n\ntwo');
  assert.equal(userMessage('Plain words').text, 'Plain words'); // written without the wrapper
  assert.equal(userMessage('[Image]\n<user_query>\n\n</user_query>').text.match(/\d+/)?.[0], '1'); // in either language
});
test('messages no person wrote are left out', () => {
  for (const s of ['<system_notification>done</system_notification>', '<user_info>\nOS: x\n</user_info>', '<user_query>\n<summary_request>\nSum it up\n</summary_request>\n</user_query>']) assert.equal(userMessage(s), null, s);
});

// ---------- the list ----------
test('conversations of the app are listed with title, project and state; archived, remote, helpers\' and unlisted ones are not', needDb, t => {
  const sb = sandbox(t);
  app(sb, [{ n: 1 }, { n: 2, name: '' }, { n: 3, archived: 1 }, { n: 4, sub: 1 }, { n: 5, uri: { scheme: 'vscode-remote', fsPath: sb.garden } }, { n: 6, uri: null, name: 'No folder' }, { n: 7 }, { n: 8, value: 'not json' }]);
  for (const n of [1, 3, 4, 5, 6, 8, 9]) transcript(sb, n); // 7 never got a transcript; 9 is in no list
  transcript(sb, 2, TALK.slice(0, 2));
  for (const n of [3, 5]) service(sb, n); // the app's word counts
  const list = run(sb, LIST);
  assert.deepEqual(Object.keys(list).sort(), [1, 2, 6].map(id));
  assert.deepEqual(list[id(1)], { agent: 'grok', title: 'Garden plan', state: 'idle', project: 'garden', canSend: false });
  assert.deepEqual([list[id(2)].title, list[id(2)].state], ['Plan the beds', 'busy']);
  const guard = run(sb, `const m = await import('./lib/grok-session.mjs'); emit([[1, 1], [1, 2], [9, 9]].map(([f, n]) => m.allowsTranscript(${JSON.stringify(sb.at('agents', 'cursor', 'projects', 'work-garden', 'agent-transcripts'))} + '/' + '${id(0)}'.slice(0, -1) + f + '/' + '${id(0)}'.slice(0, -1) + f + '.jsonl', '${id(0)}'.slice(0, -1) + n)));`);
  assert.deepEqual(guard, [true, false, false]);
});
test('without the app\'s list, the background service\'s is used', t => {
  const sb = sandbox(t); for (const n of [1, 2, 3]) transcript(sb, n);
  service(sb, 1); service(sb, 2, { isArchived: true });
  fs.mkdirSync(path.dirname(sb.at(...LISTFILE)), { recursive: true }); fs.writeFileSync(sb.at(...LISTFILE), 'not a database '.repeat(100));
  assert.deepEqual(run(sb, LIST), { [id(1)]: { agent: 'grok', title: 'From the service', state: 'idle', project: 'garden', canSend: false } });
});
test('a turn that stopped without an end is not running forever', t => {
  const sb = sandbox(t); service(sb, 1); transcript(sb, 1, TALK.slice(0, 2), 'work-garden', NOW - HOUR);
  assert.equal(run(sb, LIST)[id(1)].state, 'unknown');
});
test('a conversation goes on in a second folder: the newer file counts', t => {
  const sb = sandbox(t); service(sb, 1);
  transcript(sb, 1, [typed('Later')], 'work-other', NOW); transcript(sb, 1, TALK, 'work-garden', NOW - HOUR);
  assert.deepEqual(said(read(sb, 1)), [['user', 'Later']]);
});
test('a link that leads out is not opened; an odd time does not break the list', t => {
  const sb = sandbox(t); service(sb, 1); service(sb, 2, { createdAtMs: 1798000000000000000 });
  const file = transcript(sb, 1), outside = sb.at('outside.jsonl'); transcript(sb, 2);
  fs.renameSync(file, outside); fs.symlinkSync(outside, file);
  assert.deepEqual(Object.keys(run(sb, LIST)), [id(2)]);
});
test('a conversation is read without helpers, tool input, reasoning marks and notices', t => {
  const sb = sandbox(t); service(sb, 1);
  const file = transcript(sb, 1, [{ role: 'user', message: { content: [{ type: 'text', text: '<user_info>\nprivate machine facts\n</user_info>' }] } }, ...TALK, reply('Done.\n\n[REDACTED]'), reply('[REDACTED]'), { role: 'assistant' }, null, ended]);
  fs.mkdirSync(path.join(path.dirname(file), 'subagents')); fs.writeFileSync(path.join(path.dirname(file), 'subagents', `${id(5)}.jsonl`), JSON.stringify(typed('helper task')) + '\n');
  const out = read(sb, 1);
  assert.deepEqual(said(out), [['user', 'Plan the beds'], ['assistant', 'Let me look.'], ['assistant', 'Three beds.'], ['assistant', 'Done.']]);
  assert.equal(out.messages.find(m => m.kind === 'user').at, '2026-03-04T20:41:00.000Z');
  assert.doesNotMatch(JSON.stringify(out), /private machine|REDACTED|helper task|beds\.md/);
});

// ---------- publishing ----------
test('publishing goes to the folder the conversation was opened in, wherever the command runs', needDb, t => {
  const sb = sandbox(t), other = sb.at('work', 'elsewhere'); fs.mkdirSync(other);
  app(sb, [{ n: 1 }]);
  const probe = `const a = await import('./lib/agents.mjs'); emit({ p: a.detectProject(process.cwd()), id: a.currentSessionId(), agent: a.currentAgent() });`;
  const one = run(sb, probe, { CURSOR_CONVERSATION_ID: id(1) }, other);
  assert.deepEqual([one.p.name, one.p.agent, one.agent, one.id], ['garden', 'grok', 'grok', id(1)]);
  assert.equal(run(sb, probe, { CURSOR_CONVERSATION_ID: id(2) }, other).p.name, 'elsewhere'); // unknown: the folder it runs in
  assert.deepEqual(run(sb, probe, { CURSOR_CONVERSATION_ID: 'not-an-id' }, other).id, null);
});

// ---------- setup ----------
test('setup adds the skill link only; removing takes it out', t => {
  const sb = sandbox(t), grok = (...p) => sb.at('agents', 'grok', ...p); fs.writeFileSync(grok('settings.json'), '{"invented":true}');
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const before = m.status('grok'); const plan = m.integrate('grok').map(p => p.action);
    emit({ before, plan, after: m.status('grok'), health: m.hookHealth('grok'), refreshed: m.refresh('grok') });`);
  assert.deepEqual(out.before.missing, ['skill']); assert.deepEqual(out.plan, ['link']);
  assert.equal(out.after.integrated, true); for (const k of ['doc', 'decide', 'hooks']) assert.equal(out.after[k], 'n/a');
  assert.equal(out.health, null); assert.deepEqual(out.refreshed.changes, []);
  assert.deepEqual(fs.readdirSync(grok()).sort(), ['settings.json', 'skills']); assert.deepEqual(fs.readdirSync(grok('skills')), ['mydash']);
  assert.deepEqual(run(sb, `const m = await import('./lib/integrate.mjs'); emit(m.integrate('grok', { remove: true }).map(p => p.action));`), ['unlink', 'tidy']);
  assert.deepEqual(fs.readdirSync(grok()), ['settings.json']);
});
