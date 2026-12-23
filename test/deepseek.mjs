// DeepSeek Harness: publishing into the right project and reading its sessions. Its session files are made of zstd frames, one per
// append. Setup and removal without hooks. Temp folders, invented ids and texts; the real ~/.dsh and ~/.mydash are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { frameRanges, readFrames } from '../lib/zstd-frames.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const id = n => `71111111-2222-4333-8444-55555555555${n}`;
const needZstd = { skip: zlib.zstdCompressSync ? false : 'this Node has no zstd' };

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-deepseek-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...p) => path.join(root, ...p);
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), MYDASH_HOME: at('mydash'), MYDASH_AGENT_HOMES: at('agents'), MYDASH_WORKBUDDY_HOME: at('wb'), MYDASH_WORKBUDDY_AI_HOME: at('wb-ai'),
    MYDASH_CLAUDE_HOME: at('claude'), MYDASH_CLAUDE_PROJECTS: at('claude', 'projects'), MYDASH_CODEX_HOME: at('codex'), MYDASH_ANTIGRAVITY_HOME: at('agy-config'), MYDASH_ANTIGRAVITY_DATA: at('agy'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'MYDASH_DEEPSEEK_HOME', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'CODEBUDDY_SESSION_ID', 'DSH_SESSION_ID', 'DSH_HOME']) delete env[k];
  for (const d of [env.HOME, env.MYDASH_HOME, at('agents', 'dsh')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(at('mydash', 'config.json'), JSON.stringify({ terminalSessions: { enabled: true } }));
  return { root, env, at, dsh: (...p) => at('agents', 'dsh', ...p) };
}
function run(sb, script, extraEnv = {}) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd: sb.root, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// ---------- session records, in the shapes DeepSeek Harness 0.3 writes ----------
const NOW = Date.now() - 60_000;
const header = (n, cwd, extra = {}) => ({ type: 'session', version: 4, id: id(n), createdAt: NOW, cwd, isSeeded: false, delegationDepth: 0, ...extra });
const ev = (type, seq, data, extra = {}) => ({ type, seq, time: NOW + seq * 100, data, ...extra });
const text = s => [{ type: 'text', text: s }];
const user = (seq, s, kind = 'user', surfaceOp = 'append') => ev('user/message', seq, { content: text(s), source: { kind } }, { surfaceOp });
const reply = (seq, s) => ev('assistant/message', seq, { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'private thoughts' }, ...text(s)] } }, { surfaceOp: 'append' });
const start = seq => ev('turn/start', seq, {}), end = seq => ev('turn/end', seq, {}), title = (seq, s) => ev('session/title', seq, { title: s });
const lines = rows => rows.map(r => JSON.stringify(r) + '\n').join('');
const frames = rows => Buffer.concat(rows.map(r => zlib.zstdCompressSync(Buffer.from(lines([r])))));
function session(sb, n, cwd, rows, { name = 'session.v4.jsonl.zstd', head = {} } = {}) {
  fs.mkdirSync(cwd, { recursive: true });
  const dir = sb.dsh('sessions', `--${cwd.replace(/[^A-Za-z0-9]+/g, '-')}--`, id(n)); fs.mkdirSync(dir, { recursive: true });
  const all = [header(n, cwd, head), ...rows], file = path.join(dir, name);
  fs.writeFileSync(file, name.endsWith('.zstd') ? frames(all) : lines(all));
  fs.writeFileSync(path.join(dir, 'session.lock'), '');
  return file;
}
const listing = sb => run(sb, `const s = await import('./lib/sessions.mjs'); const all = s.listSessions();
  emit((all.sessions || all).map(x => ({ id: x.id, agent: x.agent, title: x.title, state: x.state, project: x.project, canSend: Boolean(x.canSend) })));`);

// ---------- zstd frames ----------
test('every frame of an appended file is found, and a write still going on is left out', needZstd, () => {
  const opts = [{}, { [zlib.constants.ZSTD_c_checksumFlag]: 1 }, { [zlib.constants.ZSTD_c_contentSizeFlag]: 0 }];
  const texts = ['one\n', 'same '.repeat(400_000) + '\n', '', Array.from({ length: 60_000 }, (_, i) => (i * 2654435761 % 4294967296).toString(36)).join('') + '\n'];
  const parts = texts.flatMap(s => opts.map(params => zlib.zstdCompressSync(Buffer.from(s), { params })));
  const whole = Buffer.concat(parts), want = texts.flatMap(s => opts.map(() => s)).join('');
  assert.deepEqual(frameRanges(whole).map(([a, b]) => b - a), parts.map(p => p.length));
  assert.deepEqual(readFrames(whole, Infinity), { text: want, all: true });
  const last = parts.at(-1).length;
  for (const cut of [1, 4, last - 5, last - 1]) assert.equal(frameRanges(whole.subarray(0, whole.length - cut)).length, parts.length - 1, `cut ${cut}`);
  assert.equal(frameRanges(Buffer.concat([parts[0], Buffer.from('not a frame at all')])).length, 1);
  assert.deepEqual(frameRanges(Buffer.alloc(0)), []);
});
test('only as much as needed is decoded, from either end, in file order', needZstd, () => {
  const buf = Buffer.concat(['a\n', 'b\n', 'c\n', 'd\n'].map(s => zlib.zstdCompressSync(Buffer.from(s))));
  assert.deepEqual(readFrames(buf, 3), { text: 'c\nd\n', all: false });
  assert.deepEqual(readFrames(buf, 3, { head: true }), { text: 'a\nb\n', all: false });
});

// ---------- sessions ----------
test('sessions are listed with title, project and state; subagents, side talks, unused and replaced ones are not', needZstd, t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  session(sb, 1, cwd, [start(1), user(2, 'Plan the beds'), title(3, 'First title'), reply(4, 'Three beds.'), title(5, 'Garden beds'), end(6)]);
  session(sb, 2, cwd, [start(1), user(2, 'Water them')]);
  session(sb, 3, cwd, [start(1), user(2, 'Dig'), ev('approval/asked', 3, { id: 'p1', toolName: 'bash' })]);
  session(sb, 4, cwd, [start(1), user(2, 'Which?'), ev('tool/call', 3, { callId: 'c1', name: 'ask_user_question', arguments: {} })]);
  session(sb, 5, cwd, [start(1), user(2, 'Part of another')], { head: { origin: 'subagent', parentSession: id(1) } });
  session(sb, 6, cwd, [start(1), user(2, 'Aside')], { head: { origin: 'side', parentSession: id(1) } });
  session(sb, 7, cwd, [user(1, 'Injected rules', 'system')]);
  session(sb, 8, cwd, [start(1), user(2, 'Second try'), end(3)], { head: { origin: 'rewind', parentSession: id(9) } });
  session(sb, 9, cwd, [start(1), user(2, 'First try'), end(3)]);
  const rows = Object.fromEntries(listing(sb).map(r => [r.id, r]));
  assert.deepEqual(Object.keys(rows).sort(), [1, 2, 3, 4, 8].map(id));
  assert.equal(rows[id(1)].title, 'Garden beds');
  assert.deepEqual([1, 2, 3, 4].map(n => rows[id(n)].state), ['idle', 'busy', 'needs_input', 'needs_input']);
  for (const r of Object.values(rows)) { assert.equal(r.agent, 'deepseek'); assert.equal(r.project, 'garden'); assert.equal(r.canSend, false); }
});
test('a turn a crash left open is not shown as busy for ever', needZstd, t => {
  const sb = sandbox(t), file = session(sb, 1, sb.at('work', 'garden'), [start(1), user(2, 'Plan')]);
  const old = new Date(Date.now() - 3 * 3600_000); fs.utimesSync(file, old, old);
  assert.equal(listing(sb)[0].state, 'unknown');
});
test('of several format versions the newest file is read; plain JSON lines work too', needZstd, t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden');
  session(sb, 1, cwd, [user(1, 'x'), title(2, 'Older')], { name: 'session.v3.jsonl.zstd' });
  session(sb, 1, cwd, [user(1, 'x'), title(2, 'Newer')], { name: 'session.v10.jsonl' });
  assert.deepEqual(listing(sb).map(r => r.title), ['Newer']);
});
test('the viewer shows what was typed and answered, not what the harness adds', needZstd, t => {
  const sb = sandbox(t);
  session(sb, 1, sb.at('work', 'garden'), [start(1), user(2, 'Injected rules', 'system'), user(3, 'Plan the beds'), ev('tool/call', 4, { callId: 'c', name: 'bash', arguments: { command: 'ls' } }), reply(5, 'Three beds.'), user(6, 'summary of it all', 'user', 'replace'), end(7)]);
  const out = run(sb, `const s = await import('./lib/sessions.mjs'); s.listSessions(); emit(s.readSession('${id(1)}'));`);
  const rows = out.messages.filter(m => m.kind === 'user' || m.kind === 'assistant');
  assert.deepEqual(rows.map(m => [m.kind, m.text]), [['user', 'Plan the beds'], ['assistant', 'Three beds.']]);
  assert.equal(rows[0].at, new Date(NOW + 300).toISOString());
  assert.doesNotMatch(JSON.stringify(out), /private thoughts|Injected rules/);
});
test('a long session is read from its end, and its header from its start', needZstd, t => {
  const sb = sandbox(t), filler = Array.from({ length: 900 }, (_, i) => reply(i + 3, `${i} ${'word '.repeat(300)}`));
  session(sb, 1, sb.at('work', 'garden'), [title(1, 'Long one'), user(2, 'Begin'), ...filler, end(903)]);
  const [row] = listing(sb);
  assert.equal(row.title, 'Long one'); assert.equal(row.state, 'idle'); assert.equal(row.project, 'garden');
});

// ---------- publishing ----------
test('publishing goes to the project the session started in, also from a subfolder', needZstd, t => {
  const sb = sandbox(t), cwd = sb.at('work', 'garden'); session(sb, 1, cwd, [user(1, 'x')]);
  const out = run(sb, `const a = await import('./lib/agents.mjs'); emit({ p: a.detectProject('/'), id: a.currentSessionId() });`, { DSH_SESSION_ID: id(1) });
  assert.equal(out.p.name, 'garden'); assert.equal(out.p.agent, 'deepseek'); assert.equal(out.p.session, true); assert.equal(out.id, id(1));
  for (const bad of ['../../etc', 'x']) assert.equal(run(sb, `const a = await import('./lib/agents.mjs'); emit(a.currentSessionId());`, { DSH_SESSION_ID: bad }), null);
});

// ---------- setup ----------
test('setup writes one rule and the skill link, no hooks; removing puts everything back', t => {
  const sb = sandbox(t), doc = sb.dsh('AGENTS.md'), mine = '# My rules\nBe brief.\n';
  fs.writeFileSync(doc, mine);
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const before = m.status('deepseek'); const plan = m.integrate('deepseek').map(p => p.action);
    emit({ before, plan, after: m.status('deepseek'), health: m.hookHealth('deepseek'), refreshed: m.refresh('deepseek'), again: m.integrate('deepseek', { hooks: false }).map(p => p.action), off: m.status('deepseek') });`);
  assert.deepEqual(out.before.missing, ['publish-rule', 'skill']);
  assert.deepEqual(out.plan, ['append-block', 'link']);
  for (const s of [out.after, out.off]) { assert.equal(s.integrated, true); assert.equal(s.hooks, 'n/a'); assert.equal(s.decide, 'n/a'); }
  assert.equal(out.health, null); assert.deepEqual(out.refreshed.changes, []);
  const now = fs.readFileSync(doc, 'utf8');
  assert.match(now, /sandbox_permissions/); assert.doesNotMatch(now, /mydash:decide/);
  assert.deepEqual(fs.readdirSync(sb.dsh()).sort(), ['AGENTS.md', 'skills']);
  assert.deepEqual(run(sb, `const m = await import('./lib/integrate.mjs'); emit(m.integrate('deepseek', { remove: true }).map(p => p.action));`), ['remove-block', 'unlink', 'tidy']);
  assert.equal(fs.readFileSync(doc, 'utf8'), mine); assert.deepEqual(fs.readdirSync(sb.dsh()), ['AGENTS.md']);
  assert.doesNotMatch(fs.readFileSync(sb.at('mydash', 'state', 'integrations.json'), 'utf8'), /deepseek/);
});
