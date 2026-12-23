// WorkBuddy: its two editions (each with its own data folder) as one agent. Setup and removal, reading transcripts, finding
// conversations with their titles and state, publishing into the right project, and `foliopier ask` in the background.
// Everything uses temp folders and invented ids, titles and texts; the real ~/.workbuddy, ~/.workbuddy-ai and ~/.mydash are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const id = n => `31111111-2222-4333-8444-55555555555${n}`;
let DatabaseSync = null;
try { DatabaseSync = createRequire(import.meta.url)('node:sqlite').DatabaseSync; } catch {}
const needSqlite = { skip: DatabaseSync ? false : 'node:sqlite is not available in this Node' };

function sandbox(t, { editions = ['cn', 'intl'] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-workbuddy-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...p) => path.join(root, ...p);
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), MYDASH_HOME: at('mydash'), MYDASH_AGENT_HOMES: at('agent-homes'), MYDASH_WORKBUDDY_HOME: at('cn'), MYDASH_WORKBUDDY_AI_HOME: at('intl'),
    MYDASH_CLAUDE_HOME: at('claude'), MYDASH_CLAUDE_PROJECTS: at('claude', 'projects'), MYDASH_CODEX_HOME: at('codex'), MYDASH_ANTIGRAVITY_HOME: at('agy-config'), MYDASH_ANTIGRAVITY_DATA: at('agy'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'CODEBUDDY_SESSION_ID', 'CODEBUDDY_PROJECT_DIR']) delete env[k];
  for (const d of [env.HOME, env.MYDASH_HOME, ...editions.map(e => at(e))]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(at('mydash', 'config.json'), JSON.stringify({ terminalSessions: { enabled: true } }));
  return { root, env, at };
}
function run(sb, script, extraEnv = {}) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd: sb.root, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// ---------- transcript records, in the shapes WorkBuddy 5.12 writes ----------
const T0 = Date.UTC(2026, 11, 20, 9, 0, 0);
const user = (n, text, cwd, extra = {}) => ({ id: `u${n}`, timestamp: T0 + n * 1000, type: 'message', role: 'user', cwd, content: [{ type: 'input_text', text: `<system-reminder data-role="user-context">\n<user_info>Shell: zsh</user_info>\n</system-reminder>\n<system-reminder data-role="additional-data">\nnow\n</system-reminder>\n<user_query>${text}</user_query>` }], ...extra });
const reply = (n, text) => ({ id: `a${n}`, timestamp: T0 + n * 1000, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] });
const call = (n, name, args, callId = `c${n}`) => ({ id: `f${n}`, timestamp: T0 + n * 1000, type: 'function_call', name, callId, arguments: JSON.stringify(args) });
const result = (n, callId) => ({ id: `r${n}`, timestamp: T0 + n * 1000, type: 'function_call_result', callId, output: { type: 'text', text: 'ok' } });
const wake = n => ({ id: `w${n}`, timestamp: T0 + n * 1000, type: 'message', role: 'user', providerData: { isMeta: true }, content: [{ type: 'input_text', text: '<task-notification>\n<status>completed</status>\n</task-notification>\nUse the TaskOutput tool' }] });
const end = n => ({ id: `e${n}`, timestamp: T0 + n * 1000, type: 'acp-terminal-state', stopReason: 'end_turn' });
const title = text => ({ type: 'ai-title', aiTitle: text });
function transcript(sb, edition, session, cwd, records) {
  const dir = sb.at(edition, 'projects', cwd.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-/, ''));
  fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(cwd, { recursive: true });
  const file = path.join(dir, `${session}.jsonl`);
  fs.writeFileSync(file, records.map(x => JSON.stringify(x)).join('\n') + '\n');
  return file;
}
function database(sb, edition, rows) {
  const db = new DatabaseSync(sb.at(edition, 'workbuddy.db'));
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT, deleted_at INTEGER)');
  for (const r of rows) db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)').run(r.id, r.cwd || '', r.title ?? null, r.custom ?? null, 'completed', r.deleted ?? null);
  db.close();
}
const hookState = (sb, session, state, at = new Date()) => {
  fs.mkdirSync(sb.at('mydash', 'state', 'agents'), { recursive: true });
  fs.writeFileSync(sb.at('mydash', 'state', 'agents', `${session}.json`), JSON.stringify({ agent: 'workbuddy', state, at: at.toISOString() }));
};
const listing = sb => run(sb, `const s = await import('./lib/sessions.mjs'); const { SessionDiscovery } = await import('./lib/session-discovery.mjs');
  const d = new SessionDiscovery(); d.refresh?.(); const first = s.listSessions(); await new Promise(r => setTimeout(r, 50)); const all = s.listSessions();
  emit((all.sessions || all).map(x => ({ id: x.id, agent: x.agent, title: x.title, state: x.state, cwd: x.cwd, project: x.project, canSend: x.canSend })));`);

// ---------- setup ----------
test('both editions are set up, each in its own folder; other tools\' hooks stay, and removing puts everything back', t => {
  const sb = sandbox(t);
  const own = JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool stop' }] }] } }, null, 2) + '\n';
  fs.writeFileSync(sb.at('cn', 'settings.json'), own);
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const { isOurHook } = await import('./lib/agent-adapters/common.mjs');
    const before = m.status('workbuddy'); m.integrate('workbuddy'); const after = m.status('workbuddy'); const again = m.integrate('workbuddy').map(p => p.action); const refreshed = m.refresh('workbuddy');
    const fs = await import('node:fs'); const h = d => JSON.parse(fs.readFileSync(d + '/settings.json', 'utf8')).hooks;
    emit({ before, after, again, refreshed, health: m.hookHealth('workbuddy'), cn: h(process.env.MYDASH_WORKBUDDY_HOME), intl: h(process.env.MYDASH_WORKBUDDY_AI_HOME), state: Object.keys(JSON.parse(fs.readFileSync(process.env.MYDASH_HOME + '/state/integrations.json', 'utf8'))) });`);
  assert.equal(out.before.present, true); assert.equal(out.before.integrated, false);
  assert.equal(out.after.integrated, true, JSON.stringify(out.after));
  assert.ok(!out.again.includes('add-hooks'), 'a second run adds nothing');
  assert.deepEqual(out.health.problems, []);
  for (const key of ['workbuddy', 'workbuddy-ai']) assert.ok(out.state.includes(key), `${key} has its own record`);
  assert.deepEqual(Object.keys(out.intl).sort(), ['SessionEnd', 'Stop', 'UserPromptSubmit']);
  assert.match(out.intl.UserPromptSubmit[0].hooks[0].command, /agent-state\.mjs" busy workbuddy$/);
  assert.match(out.intl.Stop[0].hooks[0].command, / idle workbuddy$/);
  assert.match(out.intl.SessionEnd[0].hooks[0].command, / idle workbuddy$/, 'the app drops an idle session\'s process; the conversation has not ended');
  assert.equal(out.cn.Stop.length, 2); assert.equal(out.cn.Stop[0].hooks[0].command, 'other-tool stop');
  for (const e of ['cn', 'intl']) {
    const doc = fs.readFileSync(sb.at(e, 'CODEBUDDY.md'), 'utf8');
    assert.match(doc, /mydash:begin/); assert.match(doc, /mydash:decide:begin/); assert.match(doc, /run_in_background: true/);
    assert.ok(fs.lstatSync(sb.at(e, 'skills', 'mydash')).isSymbolicLink());
  }
  run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('workbuddy', { remove: true }); emit(1);`);
  assert.equal(fs.readFileSync(sb.at('cn', 'settings.json'), 'utf8'), own);
  assert.deepEqual(fs.readdirSync(sb.at('cn')), ['settings.json']);
  assert.deepEqual(fs.readdirSync(sb.at('intl')), []);
});

test('only the installed edition is set up; the other one\'s folder is never created', t => {
  for (const [have, other] of [['cn', 'intl'], ['intl', 'cn']]) {
    const sb = sandbox(t, { editions: [have] });
    const s = run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('workbuddy'); emit(m.status('workbuddy'));`);
    assert.equal(s.integrated, true, have); assert.equal(s.present, true);
    assert.ok(fs.existsSync(sb.at(have, 'CODEBUDDY.md'))); assert.ok(!fs.existsSync(sb.at(other)));
  }
});

test('an edition installed later shows as not set up yet', t => {
  const sb = sandbox(t, { editions: ['cn'] });
  run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('workbuddy'); emit(1);`);
  fs.mkdirSync(sb.at('intl'));
  const s = run(sb, `const m = await import('./lib/integrate.mjs'); emit(m.status('workbuddy'));`);
  assert.equal(s.integrated, false); assert.ok(s.missing.includes('hooks'));
});

// ---------- hooks ----------
test('the first message of a conversation carries the WorkBuddy rule once, and the state is kept', t => {
  const sb = sandbox(t);
  const hook = (event, name) => spawnSync(process.execPath, [path.join(ROOT, 'bin/agent-state.mjs'), event, 'workbuddy'], { env: sb.env, cwd: sb.root, encoding: 'utf8', input: JSON.stringify({ session_id: id(1), hook_event_name: name, cwd: sb.root, client: 'WorkBuddy' }) });
  const first = hook('busy', 'UserPromptSubmit');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /foliopier ask/); assert.match(first.stdout, /run_in_background: true/);
  const state = () => JSON.parse(fs.readFileSync(sb.at('mydash', 'state', 'agents', `${id(1)}.json`), 'utf8'));
  assert.equal(state().agent, 'workbuddy'); assert.equal(state().state, 'busy');
  hook('idle', 'Stop'); assert.equal(state().state, 'idle');
  assert.doesNotMatch(hook('busy', 'UserPromptSubmit').stdout, /AskUserQuestion/, 'told once');
  hook('idle', 'SessionEnd'); assert.equal(state().state, 'idle');
});

// ---------- transcripts ----------
test('the viewer shows what the user typed and the replies, not the wrapping, the wake-ups or the tools\' output', t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  const file = transcript(sb, 'cn', id(1), cwd, [user(1, 'Plan the beds', cwd), { id: 'x', type: 'reasoning', timestamp: T0, rawContent: 'secret thoughts' }, call(2, 'Bash', { command: 'ls' }), result(3, 'c2'), reply(4, 'Three beds.'), end(5), wake(6), reply(7, 'The task ended.'), user(8, 'a &lt;b&gt; line\nand another', cwd)]);
  const out = run(sb, `const fs = await import('node:fs'); const s = await import('./lib/sessions.mjs'); emit(s.parseTranscript(fs.readFileSync(${JSON.stringify(file)}, 'utf8'), 'workbuddy'));`);
  const rows = (out.messages || out).filter(m => m.kind === 'user' || m.kind === 'assistant');
  assert.deepEqual(rows.map(m => [m.kind, m.text]), [['user', 'Plan the beds'], ['assistant', 'Three beds.'], ['assistant', 'The task ended.'], ['user', 'a &lt;b&gt; line\nand another']]);
  assert.equal(rows[0].at, new Date(T0 + 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(out), /secret thoughts|task-notification|user_info/);
});

test('conversations of both editions are listed with their titles and state; deleted ones are not', needSqlite, t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  transcript(sb, 'cn', id(1), cwd, [user(1, 'One', cwd), reply(2, 'ok'), title('From the transcript'), end(3)]);
  transcript(sb, 'cn', id(2), cwd, [user(1, 'Two', cwd), call(2, 'AskUserQuestion', { questions: [] })]);
  transcript(sb, 'intl', id(3), cwd, [user(1, 'Three', cwd), call(2, 'Bash', { command: 'make' })]);
  transcript(sb, 'cn', id(4), cwd, [user(1, 'Four', cwd), end(2)]);
  transcript(sb, 'cn', id(5), cwd, [user(1, 'Five', cwd), call(2, 'AskUserQuestion', { questions: [] }), result(3, 'c2'), reply(4, 'fine'), end(5)]);
  database(sb, 'cn', [{ id: id(1), title: 'Generated', custom: 'Renamed by the user' }, { id: id(4), title: 'Gone', deleted: 1 }]);
  database(sb, 'intl', [{ id: id(3), title: 'Third' }]);
  hookState(sb, id(4), 'idle');
  const rows = Object.fromEntries(listing(sb).map(r => [r.id, r]));
  assert.deepEqual(Object.keys(rows).sort(), [id(1), id(2), id(3), id(5)]);
  assert.equal(rows[id(1)].title, 'Renamed by the user'); assert.equal(rows[id(3)].title, 'Third');
  assert.equal(rows[id(1)].state, 'idle'); assert.equal(rows[id(2)].state, 'needs_input'); assert.equal(rows[id(3)].state, 'busy'); assert.equal(rows[id(5)].state, 'idle');
  for (const r of Object.values(rows)) { assert.equal(r.agent, 'workbuddy'); assert.equal(r.project, 'garden'); assert.ok(!r.canSend); }
});

test('a turn the user stopped is not busy for ever: a closing record newer than the hook\'s note wins', t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  transcript(sb, 'cn', id(1), cwd, [user(1, 'One', cwd), end(2)]);
  transcript(sb, 'cn', id(2), cwd, [user(1, 'Two', cwd), end(2)]);
  hookState(sb, id(1), 'busy', new Date(Date.now() - 60_000)); // the note is older than the transcript's end
  hookState(sb, id(2), 'busy', new Date(Date.now() + 5_000)); // a new message arrived; the transcript has not caught up
  const rows = Object.fromEntries(listing(sb).map(r => [r.id, r.state]));
  assert.deepEqual(rows, { [id(1)]: 'idle', [id(2)]: 'busy' });
});

test('conversations without a chosen folder share one project instead of one each', t => {
  const sb = sandbox(t);
  const free = n => path.join(sb.env.HOME, 'WorkBuddy', `2026-12-20-09-00-0${n}`);
  transcript(sb, 'cn', id(1), free(1), [user(1, 'One', free(1)), end(2)]);
  transcript(sb, 'cn', id(2), free(2), [user(1, 'Two', free(2)), end(2)]);
  const named = path.join(sb.env.HOME, 'WorkBuddy', 'my-shop');
  transcript(sb, 'cn', id(3), named, [user(1, 'Three', named), end(2)]);
  const rows = Object.fromEntries(listing(sb).map(r => [r.id, r.project]));
  assert.deepEqual(rows, { [id(1)]: 'WorkBuddy', [id(2)]: 'WorkBuddy', [id(3)]: 'my-shop' });
});

test('a document published from a dated folder shows the conversations of that project, also in the international edition', t => {
  const sb = sandbox(t);
  const free = n => path.join(sb.env.HOME, 'WorkBuddy AI', `2026-12-20-09-00-0${n}`);
  for (const n of [1, 2]) { fs.mkdirSync(free(n), { recursive: true }); transcript(sb, 'intl', id(n), free(n), [user(1, 'Hello', free(n)), end(2)]); }
  const out = run(sb, `const s = await import('./lib/sessions.mjs'); s.listSessions();
    const ver = { v: 1, agent: 'workbuddy', session: ${JSON.stringify(id(1))}, cwd: ${JSON.stringify(free(1))} };
    emit(s.projectConversationContext('WorkBuddy-AI', [], ver).sessions.map(x => [x.id, x.original]));`);
  assert.deepEqual(out.sort(), [[id(1), true], [id(2), false]]);
});

test('a transcript outside the two editions\' folders is not read', t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  const inside = transcript(sb, 'intl', id(1), cwd, [user(1, 'inside', cwd), end(2)]);
  const outside = sb.at('elsewhere', `${id(2)}.jsonl`); fs.mkdirSync(path.dirname(outside));
  fs.writeFileSync(outside, JSON.stringify(user(1, 'outside words', cwd)) + '\n');
  fs.mkdirSync(sb.at('mydash', 'state', 'agents'), { recursive: true });
  for (const [n, file] of [[1, inside], [2, outside]]) fs.writeFileSync(sb.at('mydash', 'state', 'agents', `${id(n)}.json`), JSON.stringify({ agent: 'workbuddy', state: 'idle', at: new Date().toISOString(), cwd, transcript: file }));
  const out = run(sb, `const s = await import('./lib/sessions.mjs'); s.listSessions(); emit([s.readSession(${JSON.stringify(id(1))}), s.readSession(${JSON.stringify(id(2))})]);`);
  assert.match(JSON.stringify(out[0]), /inside/);
  assert.doesNotMatch(JSON.stringify(out[1]), /outside words/);
});

// ---------- publishing ----------
test('publishing from a WorkBuddy command goes to the conversation\'s project and is labelled WorkBuddy', t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  transcript(sb, 'intl', id(1), cwd, [user(1, 'One', cwd), call(2, 'Bash', { command: 'foliopier publish a.md --slug beds' })]);
  const other = sb.at('work', 'other'); fs.mkdirSync(other, { recursive: true });
  const out = run(sb, `const a = await import('./lib/agents.mjs'); const f = await import('./lib/feedback.mjs');
    emit({ agent: a.currentAgent(), session: a.currentSessionId(), project: a.detectProject(${JSON.stringify(other)}), wait: f.backgroundSession() });`, { CODEBUDDY_SESSION_ID: id(1), CLAUDE_SESSION_ID: id(1) });
  assert.equal(out.agent, 'workbuddy'); assert.equal(out.session, id(1)); assert.equal(out.wait, id(1));
  assert.equal(out.project.name, 'garden');
});

// ---------- foliopier ask in the background ----------
test('stopping a waiting `foliopier ask` closes the question on the page', { skip: process.platform === 'win32' ? 'no SIGTERM handler on Windows' : false }, async t => {
  const sb = sandbox(t);
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url === '/api/prompts') return res.end(JSON.stringify({ id: 'p0123456789', url: 'http://x/' }));
    if (req.url.endsWith('/wait')) return; // nobody answers
    res.end('{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/mydash.mjs'), 'ask', 'Which one?', 'A', 'B'], { cwd: sb.root, env: { ...sb.env, MYDASH_PORT: String(server.address().port) }, stdio: 'ignore' });
  while (!seen.some(x => x.endsWith('/wait'))) await new Promise(r => setTimeout(r, 20));
  const closed = new Promise(r => child.once('exit', r));
  child.kill('SIGTERM');
  assert.equal(await closed, 143);
  assert.ok(seen.includes('POST /api/prompts/p0123456789/cancel'), seen.join('\n'));
});
