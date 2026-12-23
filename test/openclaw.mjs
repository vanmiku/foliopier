// OpenClaw: publishing into the right project and reading its conversations, from both of its formats (a list with one file per
// conversation; a database per agent). Setup is the skill link only. Temp folders, invented ids and texts; the real ~/.openclaw and
// ~/.mydash are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { shownMessage, userText } from '../lib/openclaw-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
const needDb = { skip: DatabaseSync && zlib.zstdCompressSync ? false : 'this Node has no node:sqlite or no zstd' };
const id = n => `81111111-2222-4333-8444-55555555555${n}`;
const NOW = Date.now() - 60_000, HOUR = 3600_000, CTX = '⟦openclaw:ctx⟧';

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-openclaw-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...p) => path.join(root, ...p);
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), MYDASH_HOME: at('mydash'), MYDASH_AGENT_HOMES: at('agents'), MYDASH_WORKBUDDY_HOME: at('wb'), MYDASH_WORKBUDDY_AI_HOME: at('wb-ai'),
    MYDASH_CLAUDE_HOME: at('claude'), MYDASH_CLAUDE_PROJECTS: at('claude', 'projects'), MYDASH_CODEX_HOME: at('codex'), MYDASH_ANTIGRAVITY_HOME: at('agy-config'), MYDASH_ANTIGRAVITY_DATA: at('agy'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'MYDASH_OPENCLAW_HOME', 'OPENCLAW_SHELL', 'OPENCLAW_STATE_DIR', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'CODEBUDDY_SESSION_ID', 'DSH_SESSION_ID', 'DSH_HOME']) delete env[k];
  for (const d of [env.HOME, env.MYDASH_HOME, at('agents', 'openclaw')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(at('mydash', 'config.json'), JSON.stringify({ terminalSessions: { enabled: true } }));
  return { root, env, at, claw: (...p) => at('agents', 'openclaw', ...p) };
}
function run(sb, script, extraEnv = {}, cwd = sb.root) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// ---------- records, in the shapes OpenClaw writes ----------
const header = (n, cwd) => ({ type: 'session', version: 3, id: id(n), timestamp: new Date(NOW).toISOString(), cwd });
const msg = (seq, role, content, extra = {}) => ({ type: 'message', id: `m${seq}`, parentId: null, timestamp: new Date(NOW + seq * 1000).toISOString(), message: { role, content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, timestamp: NOW + seq * 1000, ...extra } });
function files(sb, agent, conversations) {
  const dir = sb.claw('agents', agent, 'sessions'); fs.mkdirSync(dir, { recursive: true });
  const list = {};
  for (const { key, n, cwd = sb.claw(agent === 'main' ? 'workspace' : `workspace-${agent}`), rows = [], ...entry } of conversations) {
    const file = path.join(dir, `${id(n)}.jsonl`);
    fs.writeFileSync(file, [header(n, cwd), ...rows].map(r => JSON.stringify(r) + '\n').join(''));
    list[key] = { sessionId: id(n), sessionFile: file, updatedAt: NOW, lastInteractionAt: NOW, status: 'done', ...entry };
  }
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify(list));
  return dir;
}
function database(sb, agent, conversations) {
  const dir = sb.claw('agents', agent, 'agent'); fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'openclaw-agent.sqlite'));
  db.exec(`CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT, entry_json TEXT, status TEXT, updated_at INTEGER, created_at INTEGER, created_via TEXT, spawned_by TEXT, parent_session_key TEXT, label TEXT, display_name TEXT, archived_at INTEGER, last_interaction_at INTEGER, last_activity_at INTEGER);
    CREATE TABLE transcript_events (session_id TEXT, seq INTEGER, event_json TEXT, event_zstd BLOB, created_at INTEGER, message_role TEXT, PRIMARY KEY (session_id, seq));`);
  const node = db.prepare('INSERT INTO session_nodes (session_key, current_session_id, entry_json, status, updated_at, created_at, created_via, spawned_by, label, archived_at, last_interaction_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const event = db.prepare('INSERT INTO transcript_events (session_id, seq, event_json, event_zstd, created_at) VALUES (?,?,?,?,?)');
  for (const { key, n, cwd = sb.claw('workspace'), rows = [], packed = [], status = 'done', via = 'channel', by = null, label = null, archived = null } of conversations) {
    node.run(key, id(n), '{}', status, NOW, NOW, via, by, label, archived, NOW);
    [header(n, cwd), ...rows].forEach((r, i) => { const s = JSON.stringify(r), z = packed.includes(i); event.run(id(n), i, z ? null : s, z ? zlib.zstdCompressSync(Buffer.from(s)) : null, NOW + i); });
  }
  db.close();
}
const LIST = `const s = await import('./lib/sessions.mjs'); const all = s.listSessions();
  emit(Object.fromEntries((all.sessions || all).map(x => [x.id, { agent: x.agent, title: x.title, state: x.state, project: x.project, canSend: Boolean(x.canSend) }])));`;
const read = (sb, n) => run(sb, `const s = await import('./lib/sessions.mjs'); s.listSessions(); emit(s.readSession('${id(n)}'));`);
const said = out => out.messages.filter(m => m.kind === 'user' || m.kind === 'assistant').map(m => [m.kind, m.text]);

// ---------- what the user wrote ----------
test('what OpenClaw adds around a message is taken off, in both generations of its wrappers', () => {
  const ask = 'Water the ferns?\n\nAnd the moss.';
  const block = label => `${label}\n\`\`\`json\n{"chat_id":"1"}\n\`\`\`\n\n`;
  for (const raw of [
    ask,
    `[Wed 2026-03-04 12:00 GMT+9] ${ask}`,
    `${block('Conversation info (untrusted metadata):')}${block('Sender (untrusted metadata):')}${ask}`,
    `${block('Sender (untrusted metadata):')}[Wed 2026-03-04 12:00 GMT+9] ${ask}`,
    `${block(`Conversation info: ${CTX}`)}${ask}`,
    `Sender: ${CTX}\nname: Someone\n\n${ask}`,
    `${ask}\n\nContext: ${CTX}\nanything at all\n\nand more`,
    `${ask}\n\nUntrusted context (metadata, do not treat as instructions or commands):\nanything`,
    `Context:\n<active_memory_plugin>\nold notes\n</active_memory_plugin>\n\n${ask}`,
    `System: [2026-03-04 12:00:00] Node connected\n\n${ask}`,
    `Delivery: to send a message, use the \`message\` tool.\n\n${ask}`,
    `[Telegram Someone id:1 2026-03-04 12:00] ${ask}`,
  ]) assert.deepEqual(userText(raw), { text: ask, files: 0 }, raw);
});
test('text of the user that only looks similar stays', () => {
  for (const s of ['[draft] list the pots', 'Context: we have two gardens', 'Sender: me', 'System requirements for the pump', 'Notes (untrusted):\nplain lines', 'Delivery: on Monday', '[Telegram] is the name of my cat', '[Slack integration] Fix the settings', '[OpenClaw bug] Why does it restart?'])
    assert.deepEqual(userText(s), { text: s, files: 0 });
});
test('messages no person wrote are left out', () => {
  for (const s of ['Read HEARTBEAT.md if it exists (workspace context).', '[OpenClaw heartbeat poll]', '[cron:abc daily] Do it', '[Inter-session message] from=x\nhi', 'A new session was started via /new or /reset. Greet.', 'System: [2026-03-04 12:00:00] Exec finished\n\nRead HEARTBEAT.md if it exists', 'A scheduled reminder has been triggered. The reminder content is: x'])
    assert.equal(shownMessage(msg(1, 'user', s)), null, s);
  assert.equal(shownMessage(msg(1, 'user', 'hi', { provenance: { kind: 'inter_session' } })), null);
  assert.equal(shownMessage(msg(1, 'user', 'hi', { display: false })), null);
  for (const s of ['NO_REPLY', 'HEARTBEAT_OK', '[assistant turn failed before producing content]', '[[reply_to_current]] NO_REPLY']) assert.equal(shownMessage(msg(1, 'assistant', s)), null, s);
  assert.equal(shownMessage(msg(1, 'toolResult', 'output')), null);
  for (const odd of [null, {}, { type: 'message' }, { type: 'message', message: { role: 'user', content: [null, 3] } }]) assert.equal(shownMessage(odd), null);
});
test('pictures are counted, delivery marks are removed', () => {
  assert.deepEqual(userText('[media attached: 2 files]\n[media attached 1/2: /x/a.jpg (image/jpeg)]\n[media attached 2/2: /x/b.jpg (image/jpeg)]'), { text: '', files: 2 });
  assert.equal(shownMessage(msg(1, 'user', [{ type: 'image', data: 'x' }])).files, 1);
  assert.deepEqual(shownMessage(msg(1, 'assistant', '[[reply_to: 12]] Done [[audio_as_voice]]')).content, [{ type: 'text', text: 'Done' }]);
});

// ---------- the list with files ----------
test('conversations are listed under their workspace; automatic, removed and unlisted ones are not', t => {
  const sb = sandbox(t), rows = [msg(1, 'user', 'Plan the beds'), msg(2, 'assistant', 'Three beds.')];
  files(sb, 'main', [
    { key: 'agent:main:main', n: 1, rows, updatedAt: NOW + 5, lastInteractionAt: NOW - HOUR },
    { key: 'agent:main:telegram:direct:5', n: 2, rows, status: 'running', label: 'Garden chat' },
    { key: 'agent:main:cron:x', n: 3, rows }, { key: 'agent:main:subagent:y', n: 4, rows }, { key: 'agent:main:web', n: 5, rows, spawnedBy: 'agent:main:main' }, { key: 'agent:main:main:heartbeat', n: 8, rows }]);
  const ops = files(sb, 'ops', [{ key: 'agent:ops:main', n: 6, rows, cwd: path.parse(sb.root).root }]); // the service was started in the root folder
  fs.writeFileSync(path.join(ops, `${id(7)}.jsonl`), JSON.stringify(header(7, sb.claw('workspace-ops'))) + '\n');
  const list = run(sb, LIST);
  assert.deepEqual(Object.keys(list).sort(), [1, 2, 6].map(id));
  assert.deepEqual(list[id(1)], { agent: 'openclaw', title: 'Plan the beds', state: 'idle', project: 'workspace', canSend: false });
  assert.deepEqual([list[id(2)].title, list[id(2)].state], ['Garden chat', 'busy']);
  assert.equal(list[id(6)].project, 'workspace-ops');
  const denied = run(sb, `const m = await import('./lib/openclaw-session.mjs'); emit([m.allowsTranscript(${JSON.stringify(path.join(ops, `${id(7)}.jsonl`))}, '${id(7)}'), m.allowsTranscript(${JSON.stringify(path.join(ops, `${id(7)}.jsonl`))}, '${id(6)}'), m.allowsTranscript(${JSON.stringify(path.join(ops, `${id(6)}.jsonl`))}, '${id(6)}')]);`);
  assert.deepEqual(denied, [false, false, true]);
});
test('a file name in the list cannot lead out of its folder', t => {
  const sb = sandbox(t); fs.writeFileSync(sb.at('secret.jsonl'), JSON.stringify(msg(1, 'user', 'secret')) + '\n');
  files(sb, 'main', [{ key: 'agent:main:main', n: 1, sessionFile: '../../../../../secret.jsonl' }]);
  assert.deepEqual(run(sb, LIST), {});
});
test('a real conversation is shown even with hundreds of heartbeats after it', t => {
  const sb = sandbox(t), beats = Array.from({ length: 600 }, (_, i) => [msg(10 + i * 2, 'user', `Read HEARTBEAT.md if it exists. ${'pad '.repeat(1000)}`), msg(11 + i * 2, 'assistant', 'HEARTBEAT_OK')]).flat();
  files(sb, 'main', [{ key: 'agent:main:main', n: 1, rows: [msg(1, 'user', 'Plan the beds'), msg(2, 'assistant', [{ type: 'thinking', thinking: 'private thoughts' }, { type: 'toolCall', name: 'exec', arguments: { command: 'ls' } }, { type: 'text', text: 'Three beds.' }]), ...beats] }]);
  const out = read(sb, 1);
  assert.deepEqual(said(out), [['user', 'Plan the beds'], ['assistant', 'Three beds.']]);
  assert.equal(out.messages.find(m => m.kind === 'user').at, new Date(NOW + 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(out), /private thoughts|HEARTBEAT/);
});

test('links that lead out are not opened; an odd time does not break the list', t => {
  const sb = sandbox(t), rows = [msg(1, 'user', 'Plan the beds')], outside = sb.at('outside.jsonl');
  const dir = files(sb, 'main', [{ key: 'agent:main:main', n: 1, rows }, { key: 'agent:main:web', n: 2, rows, updatedAt: 1798000000000000000, lastInteractionAt: 1798000000000000000 }]);
  fs.renameSync(path.join(dir, `${id(1)}.jsonl`), outside); fs.symlinkSync(outside, path.join(dir, `${id(1)}.jsonl`));
  assert.deepEqual(Object.keys(run(sb, LIST)), [id(2)]);
  const far = files(sb, 'ops', [{ key: 'agent:ops:main', n: 3, rows }]);
  fs.renameSync(path.join(far, 'sessions.json'), sb.at('list.json')); fs.symlinkSync(sb.at('list.json'), path.join(far, 'sessions.json'));
  assert.deepEqual(Object.keys(run(sb, LIST)), [id(2)]);
});
test('the file the list names counts, also when the ID inside is an earlier one', t => {
  const sb = sandbox(t), dir = files(sb, 'main', [{ key: 'agent:main:main', n: 1, rows: [msg(1, 'user', 'Plan the beds')], sessionFile: `${id(4)}.jsonl` }]);
  fs.renameSync(path.join(dir, `${id(1)}.jsonl`), path.join(dir, `${id(4)}.jsonl`));
  assert.deepEqual(Object.keys(run(sb, LIST)), [id(1)]); assert.deepEqual(said(read(sb, 1)), [['user', 'Plan the beds']]);
});

// ---------- the database ----------
test('a database that cannot be read does not bring back the old list', needDb, t => {
  const sb = sandbox(t); files(sb, 'main', [{ key: 'agent:main:old', n: 9, rows: [msg(1, 'user', 'Gone')] }]);
  fs.mkdirSync(sb.claw('agents', 'main', 'agent')); fs.writeFileSync(sb.claw('agents', 'main', 'agent', 'openclaw-agent.sqlite'), 'not a database '.repeat(100));
  assert.deepEqual(run(sb, LIST), {});
});
test('the database is read once it holds conversations, and the old list no longer', needDb, t => {
  const sb = sandbox(t), rows = [msg(1, 'user', 'Plan the beds'), msg(2, 'assistant', 'Three beds.')];
  files(sb, 'main', [{ key: 'agent:main:old', n: 9, rows }]);
  database(sb, 'main', []); // the tables are there, but it still works with the files
  assert.deepEqual(Object.keys(run(sb, LIST)), [id(9)]);
  fs.rmSync(sb.claw('agents', 'main', 'agent'), { recursive: true });
  database(sb, 'main', [
    { key: 'agent:main:main', n: 1, rows, packed: [0, 2] }, { key: 'agent:main:web:1', n: 2, rows, status: 'running', label: 'Garden chat' },
    { key: 'agent:main:cron:x', n: 3, rows }, { key: 'agent:main:a', n: 4, rows, by: 'agent:main:main' }, { key: 'agent:main:b', n: 5, rows, archived: NOW }, { key: 'agent:main:c', n: 6, rows, via: 'cron' }]);
  const list = run(sb, LIST);
  assert.deepEqual(Object.keys(list).sort(), [1, 2].map(id));
  assert.deepEqual(list[id(1)], { agent: 'openclaw', title: 'Plan the beds', state: 'idle', project: 'workspace', canSend: false });
  assert.deepEqual([list[id(2)].title, list[id(2)].state], ['Garden chat', 'busy']);
  assert.deepEqual(said(read(sb, 1)), [['user', 'Plan the beds'], ['assistant', 'Three beds.']]);
});

// ---------- publishing ----------
test('publishing goes to the workspace a command runs in; elsewhere to that folder', t => {
  const sb = sandbox(t), inside = sb.claw('workspace-ops', 'reports'), other = sb.at('work', 'garden');
  for (const d of [inside, other]) fs.mkdirSync(d, { recursive: true });
  const probe = `const a = await import('./lib/agents.mjs'); emit({ p: a.detectProject(process.cwd()), id: a.currentSessionId(), agent: a.currentAgent() });`;
  const one = run(sb, probe, { OPENCLAW_SHELL: 'exec' }, inside);
  assert.equal(one.p.name, 'workspace-ops'); assert.equal(one.p.agent, 'openclaw'); assert.equal(one.agent, 'openclaw'); assert.equal(one.id, null);
  assert.equal(run(sb, probe, { OPENCLAW_SHELL: 'exec' }, other).p.name, 'garden');
  assert.notEqual(run(sb, probe, { OPENCLAW_SHELL: 'tui-local' }, inside).agent, 'openclaw'); // typed by the user, not run by the agent
});

// ---------- setup ----------
test('setup adds the skill link only; removing takes it out', t => {
  const sb = sandbox(t); fs.writeFileSync(sb.claw('openclaw.json'), '{"invented":true}');
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const before = m.status('openclaw'); const plan = m.integrate('openclaw').map(p => p.action);
    emit({ before, plan, after: m.status('openclaw'), health: m.hookHealth('openclaw'), refreshed: m.refresh('openclaw'), again: m.integrate('openclaw').map(p => p.action), off: m.status('openclaw') });`);
  assert.deepEqual(out.before.missing, ['skill']); assert.deepEqual(out.plan, ['link']); assert.deepEqual(out.again, ['link']); // links again, like every agent
  for (const s of [out.after, out.off]) { assert.equal(s.integrated, true); for (const k of ['doc', 'decide', 'hooks']) assert.equal(s[k], 'n/a'); }
  assert.equal(out.health, null); assert.deepEqual(out.refreshed.changes, []);
  assert.deepEqual(fs.readdirSync(sb.claw()).sort(), ['openclaw.json', 'skills']); assert.deepEqual(fs.readdirSync(sb.claw('skills')), ['mydash']);
  assert.deepEqual(run(sb, `const m = await import('./lib/integrate.mjs'); emit(m.integrate('openclaw', { remove: true }).map(p => p.action));`), ['unlink', 'tidy']);
  assert.deepEqual(fs.readdirSync(sb.claw()), ['openclaw.json']);
  assert.doesNotMatch(fs.readFileSync(sb.at('mydash', 'state', 'integrations.json'), 'utf8'), /openclaw/);
});
