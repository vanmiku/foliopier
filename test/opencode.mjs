// OpenCode: its sessions (rows of a database), its questions and approvals (mirrored through its local service), messages with images,
// and setup that never hides the user's own rules. A made-up database and a fake service in temp folders; the real ~/.local, ~/.config
// and ~/.mydash are never touched, and all ids and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
let sqlite = null; try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch {}
const needDb = { skip: sqlite ? false : 'this Node has no node:sqlite' };
const SES = 'ses_made0up0garden01', SUB = 'ses_made0up0helper02', PASSWORD = 'made-up-password';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what) {
  for (const end = Date.now() + 40_000; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(100); }
}
const free = () => new Promise((resolve, reject) => { const s = http.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const SCHEMA = `
  CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text, parent_id text, directory text NOT NULL, title text, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer, time_idle integer, idle_outcome text, time_busy integer);
  CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
  CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));
  CREATE TABLE session_inbox (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, payload text NOT NULL, delivery text NOT NULL, enqueued_seq integer NOT NULL, time_created integer NOT NULL);`;

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-opencode-')));
  const at = (...p) => path.join(root, ...p), oc = (...p) => at('agents', 'opencode', ...p), work = at('work', 'garden');
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), MYDASH_HOME: at('mydash'), MYDASH_AGENT_HOMES: at('agents'), MYDASH_WORKBUDDY_HOME: at('wb'), MYDASH_WORKBUDDY_AI_HOME: at('wb-ai'),
    MYDASH_CLAUDE_HOME: at('claude'), MYDASH_CLAUDE_PROJECTS: at('claude', 'projects'), MYDASH_CODEX_HOME: at('codex'), MYDASH_ANTIGRAVITY_HOME: at('agy-config'), MYDASH_ANTIGRAVITY_DATA: at('agy'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'MYDASH_OPENCODE_HOME', 'MYDASH_PROMPT_MODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_THREAD_ID', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'CODEBUDDY_SESSION_ID', 'DSH_SESSION_ID', 'OPENCODE_SESSION_ID']) delete env[k];
  for (const d of [env.HOME, at('mydash', 'state'), at('claude'), oc('data'), oc('state'), oc('config'), work]) fs.mkdirSync(d, { recursive: true });
  const sb = { root, env, at, oc, work, log: '' };
  sb.config = (extra = {}) => fs.writeFileSync(at('mydash', 'config.json'), JSON.stringify({ access: 'local', lang: 'en', terminalSessions: { enabled: true, send: true }, prompts: { pushDelay: -1 }, ...extra }));
  sb.config();
  sb.connect = (on = true) => fs.writeFileSync(at('mydash', 'state', 'integrations.json'), JSON.stringify(on ? { opencode: { at: new Date().toISOString() } } : {}));
  if (sqlite) { sb.db = new sqlite.DatabaseSync(oc('data', 'opencode.db')); sb.db.exec('PRAGMA journal_mode = WAL;' + SCHEMA); }
  let seq = 0;
  const put = (table, row) => sb.db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
  sb.session = (id, row = {}) => put('session_v2', { id, project_id: 'p1', parent_id: null, directory: work, title: null, time_created: Date.now() - 60_000, time_updated: Date.now(), time_archived: null, time_idle: null, idle_outcome: null, time_busy: null, ...row });
  sb.message = (id, sid, type, data, parts = []) => {
    const now = Date.now();
    put('session_message', { id, session_id: sid, type, seq: ++seq, time_created: now, time_updated: now, data: JSON.stringify({ time: { created: now, ...(type === 'assistant' ? { completed: now } : {}) }, ...data }) });
    parts.forEach((p, i) => put('session_part', { message_id: id, session_id: sid, ordinal: i, type: p.type, call_id: p.id || null, time_created: now, time_updated: now, data: JSON.stringify(p) }));
  };
  sb.inbox = (id, sid, payload) => put('session_inbox', { id, session_id: sid, type: 'user', payload: JSON.stringify(payload), delivery: 'queue', enqueued_seq: ++seq, time_created: Date.now() });
  sb.promote = (id, sid) => { const row = sb.db.prepare('SELECT payload FROM session_inbox WHERE id = ?').get(id); sb.db.exec('BEGIN'); sb.db.prepare('DELETE FROM session_inbox WHERE id = ?').run(id); sb.message(id, sid, 'user', JSON.parse(row.payload)); sb.db.exec('COMMIT'); };
  sb.after = [];
  t.after(async () => { for (const f of sb.after.reverse()) await f(); try { sb.db?.close(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  return sb;
}
function run(sb, script, extraEnv = {}) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd: sb.root, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// the same without blocking this process, where the fake service lives
async function runAsync(sb, script) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const c = spawn(process.execPath, ['--input-type=module', '-e', `const emit = v => process.stdout.write(JSON.stringify(v), () => process.exit(0));\n${script}`], { cwd: sb.root, env: sb.env });
  let out = '', err = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
  const code = await new Promise(r => c.once('exit', r)); assert.equal(code, 0, err);
  return JSON.parse(out);
}

// ---------- OpenCode's local service, as far as FolioPier uses it ----------
async function service(sb, { register = true, name = 'service.json', db = sb.db, connect = true } = {}) {
  if (connect) sb.connect();
  const s = { requests: 0, onAsk: null, active: new Set(), forms: new Map(), permissions: new Map(), prompts: [], replies: [], mode: 'ok', infoPid: process.pid, unauthorized: 0 };
  const server = http.createServer((req, res) => {
    s.requests++; const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
      if (req.headers.authorization !== 'Basic ' + Buffer.from('opencode:' + PASSWORD).toString('base64')) { s.unauthorized++; return reply(401, {}); }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, p = decodeURIComponent(req.url);
      if (p === '/api/info') return reply(200, { version: '9.9.9', pid: s.infoPid });
      if (p === '/api/session/active') return reply(200, { data: Object.fromEntries([...s.active].map(id => [id, { type: 'running' }])) });
      const m = /^\/api\/session\/([^/]+)(?:\/(\w+)(?:\/([^/]+)(?:\/(\w+))?)?)?$/.exec(p); if (!m) return reply(404, {});
      const [, id, what, key, act] = m;
      if (!db.prepare('SELECT id FROM session_v2 WHERE id = ?').get(id)) return reply(404, { _tag: 'SessionNotFoundError' });
      if (!what) return reply(200, { data: { id } });
      if (what === 'message') { const row = db.prepare('SELECT id, data FROM session_message WHERE id = ?').get(key); return row ? reply(200, { data: { id: row.id, content: db.prepare('SELECT data FROM session_part WHERE message_id = ? ORDER BY ordinal').all(key).map(x => JSON.parse(x.data)) } }) : reply(404, {}); }
      if (what === 'form' || what === 'permission') {
        const all = what === 'form' ? s.forms : s.permissions, mine = [...all.values()].filter(x => x.sessionID === id && !x.state);
        if (!key) { s.onAsk?.(); return reply(200, { data: mine }); }
        const x = all.get(key);
        if (!act) return x ? reply(200, { data: { ...x, state: x.state || { status: 'pending' } } }) : reply(404, {});
        if (!x) return reply(404, {}); if (x.state) return reply(409, {});
        s.replies.push({ id: key, body }); x.state = { status: 'answered' };
        return s.mode === 'drop' ? req.socket.destroy() : reply(204);
      }
      if (what === 'prompt') {
        s.prompts.push(body);
        if (s.mode === 'refuse') return reply(400, {});
        if (s.mode === 'broken') return reply(500, {});
        const known = db.prepare('SELECT id FROM session_message WHERE id = ? UNION SELECT id FROM session_inbox WHERE id = ?').get(body.id, body.id);
        if (!known) { const row = { text: body.text, ...(body.files ? { files: body.files.map(f => ({ name: f.name })) } : {}) }; if (s.active.has(id)) sb.inbox(body.id, id, row); else sb.message(body.id, id, 'user', row); }
        return s.mode === 'drop' ? req.socket.destroy() : reply(200, { data: { id: body.id } });
      }
      reply(404, {});
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  s.register = (extra = {}) => fs.writeFileSync(sb.oc('state', name), JSON.stringify({ id: 'x', version: '9.9.9', url: `http://127.0.0.1:${server.address().port}/`, pid: process.pid, password: PASSWORD, ...extra }), { mode: 0o600 });
  if (register) s.register();
  sb.after.push(() => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); });
  return s;
}
const question = (id, sid, fields) => ({ id, sessionID: sid, title: 'Questions', metadata: { kind: 'question' }, fields });
const field = (key, text, options, type = 'string') => ({ key, type, title: 'Pick', description: text, custom: true, options: options.map(o => ({ value: o, label: o, description: '' })) });

async function startServer(sb) {
  sb.connect();
  for (let attempt = 0; ; attempt++) {
    const port = await free(), content = await free(); let log = '';
    sb.config({ ...JSON.parse(fs.readFileSync(sb.at('mydash', 'config.json'), 'utf8')), port, contentPort: content });
    const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env: { ...sb.env, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(content), MYDASH_TEST_HOOKS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const o of [child.stdout, child.stderr]) o.on('data', d => { log += d; sb.log += d; });
    const stop = async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await new Promise(r => child.once('exit', r)); } };
    sb.base = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 100 && !up && !/EADDRINUSE/.test(log) && child.exitCode === null; i++) { try { up = (await fetch(sb.base + '/healthz')).ok; } catch {} if (!up) await sleep(100); }
    if (up && !/EADDRINUSE/.test(log)) { sb.after.push(stop); return; }
    await stop(); if (attempt >= 4) throw new Error('server did not start: ' + log);
  }
}
const post = (sb, p, body) => fetch(sb.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: sb.base }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const get = (sb, p) => fetch(sb.base + p).then(r => r.json());
const prompts = sb => { try { return JSON.parse(fs.readFileSync(sb.at('mydash', 'state', 'prompts.json'), 'utf8')).items; } catch { return []; } };
const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.join(f.parentPath || f.path, f.name));

// ---------- sessions ----------
test('sessions are listed with title, project and state; subagents, archived and unused ones are not', needDb, t => {
  const sb = sandbox(t), now = Date.now();
  sb.session(SES, { title: 'Garden beds', time_idle: now }); sb.message('msg_a1', SES, 'user', { text: 'Plan the beds' });
  sb.session(SUB, { parent_id: SES }); sb.message('msg_b1', SUB, 'user', { text: 'Look up tomatoes' });
  sb.session('ses_made0up0unused03'); sb.session('ses_made0up0oldone04', { time_archived: now }); sb.message('msg_d1', 'ses_made0up0oldone04', 'user', { text: 'x' });
  sb.session('ses_made0up0running5', { time_busy: now }); sb.message('msg_e1', 'ses_made0up0running5', 'user', { text: 'Dig' });
  const rows = run(sb, `const s = await import('./lib/sessions.mjs'); const all = s.listSessions(); emit((all.sessions || all).map(x => [x.id, x.agent, x.title, x.state, x.project, Boolean(x.canSend)]));`);
  assert.deepEqual(rows.sort(), [[SES, 'opencode', 'Garden beds', 'idle', 'garden', false], ['ses_made0up0running5', 'opencode', 'Dig', 'busy', 'garden', false]].sort());
});
test('a conversation reads in order, with tools between the texts, also when an old message holds its parts itself', needDb, t => {
  const sb = sandbox(t); sb.session(SES, { time_idle: Date.now() });
  sb.message('msg_a1', SES, 'user', { text: 'Plan the beds' });
  sb.message('msg_a2', SES, 'assistant', { finish: 'stop' }, [{ type: 'reasoning', text: 'private thoughts' }, { type: 'text', text: 'Looking.' }, { type: 'tool', id: 'c1', name: 'shell', state: { input: { command: 'ls' } } }, { type: 'text', text: 'Three beds.' }]);
  sb.message('msg_a3', SES, 'assistant', { content: [{ type: 'text', text: 'Carried over.' }] });
  sb.message('msg_a4', SES, 'idle', { outcome: 'succeeded' });
  const out = run(sb, `const s = await import('./lib/sessions.mjs'); emit(s.readSession('${SES}').messages.map(m => [m.kind, m.text || m.tools]));`);
  assert.deepEqual(out.map(x => x[0]), ['user', 'assistant', 'tools', 'assistant', 'assistant']);
  assert.deepEqual(out.filter(x => x[0] !== 'tools').map(x => x[1]), ['Plan the beds', 'Looking.', 'Three beds.', 'Carried over.']);
  assert.doesNotMatch(JSON.stringify(out), /private/);
});
test('publishing goes to the project the session started in; a subagent publishes for the conversation it helps', needDb, t => {
  const sb = sandbox(t); sb.session(SES); sb.session(SUB, { parent_id: SES, directory: sb.at('elsewhere') });
  for (const id of [SES, SUB]) {
    const out = run(sb, `const a = await import('./lib/agents.mjs'); emit({ p: a.detectProject('/'), id: a.currentSessionId() });`, { OPENCODE_SESSION_ID: id });
    assert.equal(out.p.name, 'garden'); assert.equal(out.p.agent, 'opencode'); assert.equal(out.id, id);
  }
  assert.equal(run(sb, `const o = await import('./lib/opencode-session.mjs'); emit(o.publicationVersion({ v: 1, session: '${SUB}' }));`).session, SES);
  assert.equal(run(sb, `const a = await import('./lib/agents.mjs'); emit(a.currentSessionId());`, { OPENCODE_SESSION_ID: '../../etc' }), null);
});

test('a document a subagent published from another folder belongs to the conversation it worked for', needDb, t => {
  const sb = sandbox(t); sb.session(SES); sb.message('msg_a1', SES, 'user', { text: 'Plan the beds' });
  const away = sb.at('accounts'); fs.mkdirSync(away, { recursive: true });
  sb.session(SUB, { parent_id: SES }); sb.message('msg_b1', SUB, 'user', { text: 'Look up tomatoes' });
  sb.session('ses_made0up0account06', { directory: away }); sb.message('msg_f1', 'ses_made0up0account06', 'user', { text: 'Bills' });
  const look = () => run(sb, `const s = await import('./lib/sessions.mjs'); const v = { v: 1, session: '${SUB}', agent: 'opencode', cwd: ${JSON.stringify(away)} };
    emit({ to: s.publishingSession(v, 'garden'), ok: s.sessionMatches(s.publishingSession(v, 'garden'), v.cwd, 'opencode', 'garden'), list: s.articleSessions('garden', v).map(x => [x.id, x.original]) });`);
  assert.deepEqual(look(), { to: SES, ok: true, list: [[SES, true]] });
  // the conversation is archived: nothing is shown in its place, least of all what runs in the folder it published from
  sb.db.prepare('UPDATE session_v2 SET time_archived = ? WHERE id = ?').run(Date.now(), SES);
  const gone = look();
  assert.equal(gone.ok, false); assert.deepEqual(gone.list, []);
});

// ---------- the local service ----------
test('only a service that proves to be the registered one is used', needDb, async t => {
  const sb = sandbox(t), s = await service(sb);
  const found = () => runAsync(sb, `const a = await import('./lib/opencode-api.mjs'); const d = await a.doctorCheck(); emit({ list: await a.services(), ok: d && d.ok });`);
  const good = await found();
  assert.equal(good.list.length, 1); assert.equal(good.ok, true); assert.doesNotMatch(JSON.stringify(good), new RegExp(PASSWORD));
  s.infoPid = 4; assert.deepEqual(await found(), { list: [], ok: false }); s.infoPid = process.pid;
  s.register({ password: 'other' }); assert.deepEqual((await found()).list, []);
  // the file names a living process that is not the one on the port: whoever is there gets neither the password nor a request
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']); sb.after.push(() => other.kill());
  const before = s.requests; s.infoPid = other.pid; s.register({ pid: other.pid });
  assert.deepEqual(await found(), { list: [], ok: false }); assert.equal(s.requests, before); s.infoPid = process.pid;
  for (const url of ['http://192.0.2.1:49374/', 'https://127.0.0.1:49374/', 'file:///x']) { s.register({ url }); assert.deepEqual(await found(), { list: [], ok: null }); }
});

test('who listens on a port is read the same from lsof, netstat and /proc', async () => {
  const o = await import('../lib/port-owner.mjs');
  assert.equal(o.lsofListens('p12\nf9\nn127.0.0.1:4100\n', '127.0.0.1', 4100), true); assert.equal(o.lsofListens('p12\nf9\nn*:4100\n', '127.0.0.1', 4100), true);
  for (const line of ['n127.0.0.1:4101', 'n192.0.2.1:4100', 'n[::1]:4100', '']) assert.equal(o.lsofListens(`p12\n${line}\n`, '127.0.0.1', 4100), false, line);
  assert.equal(o.lsofListens('n[::1]:4100', '::1', 4100), true);
  const net = '\r\n  Proto  Local  Foreign  State  PID\r\n  TCP    127.0.0.1:4100    0.0.0.0:0    ABHOEREN    12\r\n  TCP    127.0.0.1:4100    127.0.0.1:5000    HERGESTELLT    13\r\n';
  assert.equal(o.netstatListens(net, 12, '127.0.0.1', 4100), true); assert.equal(o.netstatListens(net, 13, '127.0.0.1', 4100), false); assert.equal(o.netstatListens(net, 12, '127.0.0.1', 4101), false);
  const proc = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1004 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 777 1\n   1: 0100007F:1004 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 888 1\n';
  assert.deepEqual(o.procInodes(proc, '127.0.0.1', 4100), ['777']); assert.deepEqual(o.procInodes(proc, '::1', 4100), []);
});

// ---------- sending ----------
const sending = (sb, script) => runAsync(sb, `const s = await import('./lib/opencode-send.mjs'); const fs = await import('node:fs'); const rec = n => JSON.parse(fs.readFileSync(process.env.MYDASH_HOME + '/state/session-deliveries/${SES}/' + n + '.json', 'utf8')); ${script}`);
const N = 'nonce-made-up-1', PIN = { agent: 'opencode', project: 'garden', transport: 'opencode-api' };
test('a message goes out exactly as typed, once, and is followed to the end of its turn', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); sb.message('msg_a0', SES, 'assistant', { finish: 'stop' });
  const send = `const go = (o = {}, h) => s.sendText('${SES}', { text: '  Water *them*\\n', nonce: '${N}', images: [{ mimeType: 'image/png', data: Buffer.from('png'), name: 'bed.png' }], ...o }, h);`;
  const out = await sending(sb, `${send} const first = await go(), again = await go(), other = await go({ text: 'else' }); emit({ first, again, other, rec: rec('${N}'), state: s.deliveryState('${SES}', rec('${N}')) });`);
  assert.deepEqual([out.first, out.again, out.other], [{ ok: true }, { ok: true }, { ok: false, reason: 'nonce_mismatch' }]);
  assert.equal(s.prompts.length, 1);
  assert.deepEqual(s.prompts[0], { id: out.rec.messageId, text: '  Water *them*\n', files: [{ uri: 'data:image/png;base64,' + Buffer.from('png').toString('base64'), name: 'bed.png' }], delivery: 'queue' });
  assert.match(out.rec.messageId, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/); assert.equal(out.rec.outcome, 'sent'); assert.deepEqual(out.state, { state: 'working' });
  const state = () => sending(sb, `emit(s.deliveryState('${SES}', rec('${N}')));`);
  sb.message('msg_t1', SES, 'assistant', { finish: 'tool-calls' }); assert.deepEqual(await state(), { state: 'working' });
  sb.message('msg_t2', SES, 'assistant', { finish: 'stop' }); assert.deepEqual(await state(), { state: 'working' });
  sb.message('msg_t3', SES, 'idle', { outcome: 'succeeded' }); assert.deepEqual(await state(), { state: 'completed' });
});
test('a busy conversation takes the message when its turn ends; each queued message ends with its own reply', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); sb.message('msg_a0', SES, 'assistant', { finish: 'stop' }); s.active.add(SES);
  const two = 'nonce-made-up-2', states = () => sending(sb, `emit(['${N}', '${two}'].map(n => s.deliveryState('${SES}', rec(n)).state));`);
  await sending(sb, `await s.sendText('${SES}', { text: 'one', nonce: '${N}' }); await s.sendText('${SES}', { text: 'two', nonce: '${two}' }); emit(1);`);
  assert.deepEqual(await states(), ['queued', 'queued']);
  sb.promote(s.prompts[0].id, SES); assert.deepEqual(await states(), ['working', 'queued']);
  sb.message('msg_t1', SES, 'assistant', { finish: 'stop' }); sb.promote(s.prompts[1].id, SES); assert.deepEqual(await states(), ['completed', 'working']);
  sb.message('msg_t2', SES, 'idle', { outcome: 'failed', error: { message: 'no credit' } });
  assert.deepEqual(await sending(sb, `emit(s.deliveryState('${SES}', rec('${two}')));`), { state: 'failed', detail: 'no credit' });
});
test('an unclear answer is never taken for a failure, and sending again repeats the same message id', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); sb.message('msg_a0', SES, 'assistant', { finish: 'stop' });
  const go = (nonce, extra = '') => sending(sb, `const r = await s.sendText('${SES}', { text: 'one', nonce: '${nonce}' }${extra}); let d = null; try { d = rec('${nonce}'); } catch {} emit({ r, d, state: d && s.deliveryState('${SES}', d).state });`);
  s.mode = 'broken'; let out = await go(N);
  assert.deepEqual(out.r, { ok: false, reason: 'failed', uncertain: true }); assert.equal(out.state, 'uncertain');
  s.mode = 'refuse'; out = await go(N); assert.equal(out.r.uncertain, true, 'the first try stays open'); assert.equal(out.d.outcome, 'uncertain');
  s.mode = 'ok'; out = await go(N); assert.deepEqual(out.r, { ok: true });
  assert.equal(new Set(s.prompts.map(p => p.id)).size, 1); assert.equal(sb.db.prepare("SELECT count(*) AS n FROM session_message WHERE type = 'user'").get().n, 1);
  // the answer got lost, the message did not
  s.mode = 'drop'; out = await go('nonce-made-up-2'); assert.deepEqual(out.r, { ok: true }); assert.equal(out.state, 'working');
  s.mode = 'refuse'; out = await go('nonce-made-up-3'); assert.deepEqual(out.r, { ok: false, reason: 'failed' }); assert.equal(out.state, 'failed');
  s.mode = 'ok'; out = await go('nonce-made-up-3'); assert.deepEqual(out.r, { ok: true }, 'a refused message can be tried again'); assert.equal(out.d.outcome, 'sent');
  const sent = s.prompts.length;
  out = await go('nonce-made-up-4', ', { authorize: () => false }'); assert.equal(out.r.reason, 'disabled'); assert.equal(out.d, null);
  out = await go('nonce-made-up-5', ', { admit: () => false }'); assert.equal(out.r.reason, 'expect_mismatch'); assert.equal(out.d, null);
  assert.equal(s.prompts.length, sent, 'neither left this computer');
  fs.rmSync(sb.oc('state', 'service.json')); out = await go('nonce-made-up-6'); assert.deepEqual(out.r, { ok: false, reason: 'no_service' });
});

test('nothing goes out before OpenCode is connected, nor after it is disconnected', needDb, async t => {
  const sb = sandbox(t), s = await service(sb, { connect: false }); sb.session(SES); sb.message('msg_a0', SES, 'assistant', { finish: 'stop' });
  const go = () => sending(sb, `emit(await s.sendText('${SES}', { text: 'one', nonce: '${N}' }));`);
  assert.equal((await go()).reason, 'disabled'); assert.equal(s.requests, 0);
  sb.connect(); assert.deepEqual(await go(), { ok: true });
  sb.connect(false); assert.equal((await sending(sb, `emit(await s.sendText('${SES}', { text: 'three', nonce: 'nonce-made-up-3' }));`)).reason, 'disabled'); assert.equal(s.prompts.length, 1);
  const answer = await sending(sb, `const q = await import('./lib/opencode-questions.mjs'); try { await q.deliver({ kind: 'question', native: {} }, {}); emit(null); } catch (e) { emit([e.reason, e.sent, e.code]); }`);
  assert.deepEqual(answer, ['native_unreachable', false, 'not_connected']);
});
test('a conversation copied into another release channel stays with its own database and service', needDb, async t => {
  const sb = sandbox(t); sb.session(SES, { title: 'Garden beds' }); sb.message('msg_a0', SES, 'assistant', { finish: 'stop' });
  sb.db.exec(`VACUUM INTO '${sb.oc('data', 'opencode-nightly.db')}'`);
  const copy = new sqlite.DatabaseSync(sb.oc('data', 'opencode-nightly.db')); sb.after.push(() => copy.close());
  assert.equal(run(sb, `const s = await import('./lib/sessions.mjs'); const all = s.listSessions(); emit((all.sessions || all).length);`), 1);
  const go = nonce => sending(sb, `emit(await s.sendText('${SES}', { text: 'one', nonce: '${nonce}' }));`);
  const nightly = await service(sb, { name: 'service-nightly.json', db: copy });
  assert.equal((await go(N)).reason, 'no_service'); assert.equal(nightly.prompts.length, 0);
  const main = await service(sb); assert.deepEqual(await go(N), { ok: true }); assert.equal(main.prompts.length, 1); assert.equal(nightly.prompts.length, 0);
  // an open delivery that belongs to the other database is not sent a second time here
  const file = sb.at('mydash', 'state', 'session-deliveries', SES, N + '.json'), d = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(d.store, 'opencode.db');
  fs.writeFileSync(file, JSON.stringify({ ...d, store: 'opencode-nightly.db', outcome: 'uncertain' }));
  assert.deepEqual(await go(N), { ok: false, reason: 'failed', uncertain: true }); assert.equal(main.prompts.length, 1);
});

// ---------- through the server ----------
test('the page sends to a session, shows the reply, and refuses while OpenCode is away', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES, { title: 'Garden beds', time_idle: Date.now() }); sb.message('msg_a1', SES, 'user', { text: 'Plan the beds' });
  await startServer(sb);
  const view = () => get(sb, `/api/sessions/${SES}`), one = async () => (await view()).session;
  await until(async () => (await one())?.canSend, 'sending to open');
  assert.equal((await one()).transport, 'opencode-api');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const up = await post(sb, '/api/sessions/images', { id: SES, name: 'bed.png', data: 'data:image/png;base64,' + png.toString('base64') });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const image = up.body.image.id;
  const body = { id: SES, text: 'Water them', nonce: N, images: [image], expect: PIN };
  const sent = await post(sb, '/api/sessions/send', body);
  assert.equal(sent.status, 202, JSON.stringify(sent.body)); assert.equal(sent.body.transport, 'opencode-api');
  assert.equal((await post(sb, '/api/sessions/send', body)).status, 202);
  assert.equal(s.prompts.length, 1); assert.equal(s.prompts[0].text, 'Water them'); assert.match(s.prompts[0].files[0].uri, /^data:image\/png;base64,/);
  assert.equal((await post(sb, '/api/sessions/send', { ...body, nonce: 'nonce-made-up-2', expect: { ...PIN, project: 'elsewhere' } })).status, 409);
  sb.message('msg_a2', SES, 'assistant', { finish: 'stop' }, [{ type: 'text', text: 'Watered.' }]); sb.message('msg_a3', SES, 'idle', { outcome: 'succeeded' });
  const done = await until(async () => { const v = await get(sb, `/api/sessions/${SES}?view=receipt&nonce=${N}`); return v.session?.deliveries?.at(-1)?.state === 'completed' ? v.session : null; }, 'the receipt');
  assert.match(JSON.stringify(done.messages), /Watered/);
  fs.rmSync(sb.oc('state', 'service.json'));
  await until(async () => { const x = await one(); return !x.canSend && x.sendReason === 'rpc_unreachable'; }, 'sending to close');
  assert.equal((await post(sb, '/api/sessions/send', { id: SES, text: 'x', nonce: 'nonce-made-up-3' })).status, 409);
  for (const secret of [PASSWORD, 'Water them']) assert.ok(!sb.log.includes(secret), 'log leaks');
  for (const f of files(sb.at('mydash'))) assert.ok(!fs.readFileSync(f).includes(PASSWORD), f);
});
test('a question is answered from the page, once; one answered in OpenCode closes here', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); sb.message('msg_a1', SES, 'user', { text: 'Plan' }); sb.session(SUB, { parent_id: SES });
  s.active.add(SES).add(SUB);
  s.forms.set('frm_made1', question('frm_made1', SES, [field('q0', 'Which bed?', ['Left', 'Right']), field('q1', 'Which crops?', ['Peas', 'Beans', 'Kale'], 'multiselect')]));
  await startServer(sb);
  const p = await until(() => prompts(sb)[0], 'the copy of the question');
  assert.equal(p.both, true); assert.equal(p.project, 'garden'); assert.equal(p.session, SES);
  assert.equal((await until(async () => { const x = (await get(sb, `/api/sessions/${SES}`)).session; return x.state === 'needs_input' && x; }, 'the waiting state')).canSend, true);
  const answer = { answers: { 'Which bed?': 'Right', 'Which crops?': ['Peas', 'Kale'] } };
  const r = await post(sb, `/api/prompts/${p.id}/answer`, answer); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(s.replies, [{ id: 'frm_made1', body: { answer: { q0: 'Right', q1: ['Peas', 'Kale'] } } }]);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, answer)).status, 409); assert.equal(s.replies.length, 1);
  // a subagent asks: it shows under the conversation the user is in; the user answers in OpenCode
  s.forms.set('frm_made2', question('frm_made2', SUB, [field('q0', 'How deep?', ['5 cm', '10 cm'])]));
  const p2 = await until(() => prompts(sb).find(x => x.native?.requestId === 'frm_made2'), 'the second question');
  assert.equal(p2.session, SES);
  s.forms.get('frm_made2').state = { status: 'answered' };
  await until(() => prompts(sb).find(x => x.id === p2.id).status === 'terminal', 'the copy to close');
  assert.equal(s.replies.length, 1);
});
test('an approval shows the whole command and allows it once; one that cannot be shown whole is only a reminder', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); s.active.add(SES);
  const ask = (id, call) => s.permissions.set(id, { id, sessionID: SES, action: 'shell', resources: ['rm *'], source: { type: 'tool', messageID: 'msg_a2', id: call } });
  sb.message('msg_a1', SES, 'user', { text: 'Clean' }); sb.message('msg_a2', SES, 'assistant', {}, [{ type: 'tool', id: 'c1', name: 'shell', state: { input: { command: 'rm -r old-beds' } } }, { type: 'tool', id: 'c2', name: 'shell', state: { input: { command: 'rm ' + 'x'.repeat(200_000) } } }]);
  ask('per_made1', 'c1'); ask('per_made2', 'c2'); ask('per_made3', 'gone');
  await startServer(sb);
  await until(() => prompts(sb).length === 3, 'the copies');
  const of = id => prompts(sb).find(p => p.native.requestId === id);
  assert.equal(of('per_made1').input, 'rm -r old-beds'); assert.equal(of('per_made1').both, true);
  for (const id of ['per_made2', 'per_made3']) { assert.equal(of(id).appOnly, true); assert.notEqual((await post(sb, `/api/prompts/${of(id).id}/answer`, { decision: 'allow' })).status, 200); }
  // the request changed between the copy and the click
  const part = sb.db.prepare("UPDATE session_part SET data = ? WHERE call_id = 'c1'"), was = sb.db.prepare("SELECT data FROM session_part WHERE call_id = 'c1'").get().data;
  part.run(was.replace('old-beds', 'everything'));
  assert.notEqual((await post(sb, `/api/prompts/${of('per_made1').id}/answer`, { decision: 'allow' })).status, 200); assert.deepEqual(s.replies, []);
  part.run(was);
  s.permissions.set('per_made4', { ...s.permissions.get('per_made1'), id: 'per_made4' });
  const p4 = await until(() => of('per_made4'), 'the next approval');
  const r = await post(sb, `/api/prompts/${p4.id}/answer`, { decision: 'allow' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(s.replies, [{ id: 'per_made4', body: { decision: 'once' } }]);
});

test('an approval is answerable only when everything it says is in view', async () => {
  const { permissionOf, questionOf, sameRequest } = await import('../lib/opencode-questions.mjs');
  const of = (action, resources, call, extra = {}) => permissionOf({ id: 'per_made1', action, resources, ...extra }, call);
  const shell = (input, extra) => of('shell', ['rm *'], { name: 'shell', input }, extra);
  const w = shell({ command: 'rm -r beds', workdir: '/tmp/elsewhere', background: true });
  assert.equal(w.answerable, true); assert.equal(w.command, 'rm -r beds'); assert.match(w.description, /workdir: \/tmp\/elsewhere\nbackground: true/);
  const p = { kind: 'permission', input: w.command, toolName: w.tool, description: w.description };
  assert.equal(sameRequest(p, w), true); assert.equal(sameRequest(p, shell({ command: 'rm -r beds', workdir: '/' })), false, 'the folder changed');
  for (const command of ['rm -r beds\u200b', 'echo \u202egnp.sdeb', 'rm -r beds\u00a0x', 'rm beds\rls', 'rm \u001b[8mbeds']) assert.equal(shell({ command }).answerable, false, JSON.stringify(command));
  for (const command of ['echo "Beete für später"\n\tls', 'echo 三张床，两把铲子\u3000好', 'echo ✅ ⚠️ 👩‍🌾']) assert.equal(shell({ command }).answerable, true, command);
  assert.equal(shell({ command: 'ls' }, { message: 'x'.repeat(2001) }).answerable, false);
  assert.equal(of('shell', ['rm *'], null).answerable, false);
  const patch = { metadata: { files: [{ patch: '-old\n+new' }] } };
  assert.equal(of('edit', ['beds.md'], { name: 'edit', input: {} }, patch).answerable, true); assert.equal(of('edit', ['beds.md'], { name: 'edit', input: {} }).answerable, false, 'no change to look at');
  assert.equal(of('edit', ['a.md', 'b.md'], { name: 'patch', input: {} }, { metadata: { files: [{ patch: '+x' }, {}] } }).answerable, false);
  const dir = of('external_directory', ['/srv/*'], { name: 'read', input: { filePath: '/srv/list.txt' } }); assert.equal(dir.answerable, true); assert.match(dir.command, /list\.txt/); assert.match(dir.command, /"read"/);
  assert.match(of('read', ['list.txt'], { name: 'read', input: { filePath: 'list.txt', offset: 7 } }).command, /"offset": 7/);
  const mcp = { name: 'garden_plant', input: { what: 'peas' } };
  assert.equal(of('garden_plant', ['*'], mcp).answerable, true); assert.match(of('garden_plant', ['*'], mcp).command, /peas/); assert.equal(of('something_new', ['*'], mcp).answerable, false);
  // questions: each answer has a field of its own, and all of the choice is in view
  const form = (...fields) => questionOf(question('frm_made1', SES, fields)), one = form(field('q0', 'Which bed?', ['Left', 'Right']));
  const shown = { kind: 'question', native: { fieldKeys: ['q0'] }, questions: one.questions.map(q => ({ question: q.question, header: q.header, multiSelect: q.multi, options: q.options })) };
  assert.equal(sameRequest(shown, one), true); assert.equal(sameRequest(shown, form(field('q1', 'Which bed?', ['Left', 'Right']))), false);
  const told = field('q0', 'Which bed?', ['Left', 'Right']); told.options[0].description = 'the wet one'; assert.equal(sameRequest(shown, form(told)), false);
  told.options[0].description = 'x'.repeat(601); assert.equal(form(told).answerable, false); assert.equal(form(field('q0', 'A?', ['x', 'y']), field('q0', 'B?', ['x', 'y'])).answerable, false);
});
test('an answer does not go out once its device or the setting was withdrawn while it was on its way', needDb, async t => {
  const sb = sandbox(t), s = await service(sb); sb.session(SES); sb.message('msg_a1', SES, 'user', { text: 'Plan' }); s.active.add(SES);
  const relays = sb.at('mydash', 'state', 'relays.json'), config = sb.at('mydash', 'config.json');
  const { token } = run(sb, `const r = await import('./lib/relay.mjs'); emit(r.addRelay({ name: 'made-up', origin: 'https://relay.example' }));`);
  await startServer(sb);
  const underWay = () => prompts(sb).some(p => p.nativeDelivery?.state === 'dispatching');
  let n = 0;
  const attempt = async (headers, withdraw) => {
    const id = 'frm_made' + ++n; s.forms.set(id, question(id, SES, [field('q0', 'Which bed?', ['Left', 'Right'])]));
    const p = await until(() => prompts(sb).find(x => x.native?.requestId === id), 'the copy'); let done = false;
    s.onAsk = () => { if (!done && underWay()) { done = true; withdraw(); } };
    const r = await fetch(sb.base + `/api/prompts/${p.id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: sb.base, ...headers }, body: JSON.stringify({ answers: { 'Which bed?': 'Left' } }) });
    s.onAsk = null; s.forms.get(id).state = { status: 'cancelled' };
    return { status: r.status, done };
  };
  const relay = { 'X-FolioPier-Relay': token, Origin: 'https://relay.example' };
  assert.deepEqual(await attempt(relay, () => {}), { status: 200, done: true }); assert.equal(s.replies.length, 1);
  assert.deepEqual(await attempt(relay, () => fs.rmSync(relays)), { status: 503, done: true });
  const app = () => fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), prompts: { pushDelay: -1, opencode: { ask: 'app' } } }));
  assert.deepEqual(await attempt({}, app), { status: 503, done: true });
  assert.equal(s.replies.length, 1);
});

// ---------- setup ----------
test('setup writes the rules and the skill link; removing puts everything back', t => {
  const sb = sandbox(t), doc = sb.oc('config', 'AGENTS.md'), mine = '# My rules\nBe brief.\n'; fs.writeFileSync(doc, mine);
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const plan = m.integrate('opencode').map(p => p.action); emit({ plan, after: m.status('opencode'), again: m.refresh('opencode') });`);
  assert.equal(out.after.integrated, true); assert.equal(out.after.hooks, 'n/a'); assert.deepEqual(out.again.changes, []);
  const now = fs.readFileSync(doc, 'utf8'); assert.ok(now.startsWith(mine)); assert.match(now, /question tool/);
  assert.ok(fs.lstatSync(sb.oc('config', 'skills', 'mydash')).isSymbolicLink());
  run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('opencode', { remove: true }); emit(1);`);
  assert.equal(fs.readFileSync(doc, 'utf8'), mine); assert.deepEqual(fs.readdirSync(sb.oc('config')), ['AGENTS.md']);
});
test('while OpenCode reads CLAUDE.md in place of its own rules, no AGENTS.md is made: it would hide them', t => {
  const sb = sandbox(t), doc = sb.oc('config', 'AGENTS.md'); fs.writeFileSync(sb.at('claude', 'CLAUDE.md'), '# Mine\n');
  const out = run(sb, `const m = await import('./lib/integrate.mjs'); const plan = m.integrate('opencode').map(p => p.action); emit({ plan, after: m.status('opencode'), again: m.refresh('opencode') });`);
  assert.deepEqual(out.plan, ['skip', 'link']); assert.equal(out.after.integrated, true); assert.equal(out.after.doc, 'n/a'); assert.deepEqual(out.again.changes, []);
  assert.equal(fs.existsSync(doc), false); assert.equal(fs.readFileSync(sb.at('claude', 'CLAUDE.md'), 'utf8'), '# Mine\n');
  // rules the user copied in from another computer are theirs: updating and disconnecting leave them as they are
  const other = sandbox(t); run(other, `const m = await import('./lib/integrate.mjs'); m.integrate('opencode'); emit(1);`);
  const copied = fs.readFileSync(other.oc('config', 'AGENTS.md'), 'utf8').replace('foliopier publish', 'foliopier  publish'); assert.match(copied, /foliopier  publish/); fs.writeFileSync(doc, copied);
  run(sb, `const m = await import('./lib/integrate.mjs'); m.refresh('opencode'); m.integrate('opencode', { remove: true }); emit(1);`); assert.equal(fs.readFileSync(doc, 'utf8'), copied);
  fs.rmSync(doc); run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('opencode'); emit(1);`);
  // the user writes one later: connecting again adds the rules there
  fs.writeFileSync(doc, '# Own\n');
  run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('opencode'); emit(1);`); assert.match(fs.readFileSync(doc, 'utf8'), /# Own[\s\S]*foliopier publish/);
  run(sb, `const m = await import('./lib/integrate.mjs'); m.integrate('opencode', { remove: true }); emit(1);`);
  assert.equal(fs.readFileSync(doc, 'utf8'), '# Own\n'); assert.deepEqual(fs.readdirSync(sb.oc('config')), ['AGENTS.md']);
});
