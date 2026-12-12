// Sending into Antigravity conversations as the user (lib/antigravity-send.mjs, lib/sessions.mjs sendSession, the document page's
// comment path in server.mjs): the request body, idle-only sending on the pinned hub, no auto-queue and no retry, the four receipt
// states, the nonce, and that neither the token nor the message text leaks. A fake language server (a Connect/JSON endpoint in this
// process) and fake hub files under temp folders stand in for Antigravity; every id, text and the token are invented. The real
// ~/.gemini, ~/.mydash and Antigravity are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN = 'FAKE-CSRF-TOKEN-send-never-leak-6b3d';
const CID = '5a1c7e92-4d38-4b60-9f2a-0e8d6c3b7a15';
const CID2 = '5a1c7e92-4d38-4b60-9f2a-0e8d6c3b7a16';
const CID3 = '5a1c7e92-4d38-4b60-9f2a-0e8d6c3b7a17';
const CID4 = '5a1c7e92-4d38-4b60-9f2a-0e8d6c3b7a18';
const TID = '9d2f4a61-7c05-4e83-b1a9-3f6e8d0c2b74';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- the sandbox: temp MYDASH_HOME and temp Antigravity folders, set before anything of ours is imported ----------
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-send-')));
const home = path.join(root, 'mydash'), data = path.join(root, 'agy'), work = path.join(root, 'work', 'demo');
for (const d of [home, data, work, path.join(data, 'daemon')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ terminalSessions: { enabled: true, send: true } }));
Object.assign(process.env, { MYDASH_HOME: home, MYDASH_ANTIGRAVITY_DATA: data, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_LANG: 'en' });
for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT']) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const lib = f => import(pathToFileURL(path.join(ROOT, 'lib', f)).href);
const send = await lib('antigravity-send.mjs');
const sessions = await lib('sessions.mjs');
const agents = await lib('agents.mjs');

// ---------- the fake language server ----------
// convs: id → { status: 'CASCADE_RUN_STATUS_IDLE' | …, waiting: [step entries] }. sends: every SendUserCascadeMessage body.
async function fakeLs() {
  const ls = { convs: new Map(), sends: [], lists: 0, sendReply: () => ({ status: 200, body: '{}' }), onList: null, requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      ls.requests.push(method);
      if (req.headers['x-codeium-csrf-token'] !== TOKEN) { res.writeHead(403); return res.end('{}'); }
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
      if (method === 'GetAllCascadeTrajectories') {
        ls.lists++; ls.onList?.();
        const trajectorySummaries = {};
        for (const [id, c] of ls.convs) trajectorySummaries[id] = { summary: 'demo', stepCount: 5, trajectoryId: TID, status: c.status, lastModifiedTime: new Date().toISOString(), ...(c.waiting?.length ? { waitingSteps: c.waiting } : {}) };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ trajectorySummaries }));
      }
      if (method === 'SendUserCascadeMessage') {
        ls.sends.push(body);
        const r = ls.sendReply(body);
        if (r.hang) return;
        if (r.destroy) return req.socket.destroy();
        res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
        return res.end(r.body ?? '{}');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  ls.port = server.address().port;
  ls.close = () => { server.closeAllConnections?.(); return new Promise(ok => server.close(ok)); };
  ls.set = (id, status = 'CASCADE_RUN_STATUS_IDLE', waiting = []) => ls.convs.set(id, { status, waiting });
  return ls;
}
const hubFile = (name = 'hub_1.json') => path.join(data, 'daemon', name);
const writeHub = (port, name, mtime) => {
  fs.writeFileSync(hubFile(name), JSON.stringify({ pid: process.pid, httpPort: port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  if (mtime) fs.utimesSync(hubFile(name), mtime, mtime);
};
const clearDaemon = () => { for (const f of fs.readdirSync(path.join(data, 'daemon'))) fs.rmSync(path.join(data, 'daemon', f)); };
async function withLs(t) {
  clearDaemon();
  const ls = await fakeLs();
  writeHub(ls.port);
  t.after(async () => { await ls.close(); clearDaemon(); });
  return ls;
}
const nonce = (() => { let n = 0; return () => 'send-nonce-' + String(++n).padStart(6, '0'); })();
const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]), Buffer.from('demo-pixels')]);
const waitQuestion = { stepIndex: 2, step: {
  type: 'CORTEX_STEP_TYPE_ASK_QUESTION', status: 'CORTEX_STEP_STATUS_WAITING',
  metadata: { toolCall: { name: 'ask_question' }, sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 2, cascadeId: CID } },
  requestedInteraction: { askQuestion: { questions: [{ question: 'Pick a fruit', options: [{ id: '1', text: 'Apple' }] }] } },
} };
const deliveryFile = (id, n) => path.join(home, 'state', 'session-deliveries', id, n + '.json');
const readDelivery = (id, n) => JSON.parse(fs.readFileSync(deliveryFile(id, n), 'utf8'));

// ---------- registry ----------

test('the registry gives Antigravity the rpc send channel and image support; Claude and Codex are unchanged', () => {
  assert.deepEqual(agents.agentCaps('antigravity').send, ['antigravity-rpc']);
  assert.equal(agents.agentCaps('antigravity').images, true);
  assert.equal(agents.agentCan('antigravity', 'antigravity-rpc'), true);
  assert.equal(agents.agentCan('antigravity', 'tmux'), false);
  assert.deepEqual(agents.agentCaps('claude').send, ['tmux', 'claude-remote']);
  assert.equal(agents.agentCaps('claude').images, false);
  assert.deepEqual(agents.agentCaps('codex').send, ['tmux', 'codex-app']);
  assert.equal(agents.agentCan('claude', 'antigravity-rpc') || agents.agentCan('codex', 'antigravity-rpc'), false);
});

// ---------- the request ----------

test('text only: the body is items[{text}] with the words exactly as typed, nothing else added', async t => {
  const ls = await withLs(t); ls.set(CID);
  const text = '  First line with a gap\n\nSecond line — "quoted" & <tagged>  ';
  const r = await send.sendText(CID, { text, nonce: nonce() });
  assert.deepEqual(r, { ok: true });
  assert.equal(ls.sends.length, 1);
  assert.deepEqual(ls.sends[0], { cascadeId: CID, items: [{ text }] });
});

test('with an image: media[{mimeType, inlineData}] as base64, and no images field', async t => {
  const ls = await withLs(t); ls.set(CID);
  const r = await send.sendText(CID, { text: 'What is in this picture?', images: [{ mimeType: 'image/png', data: PNG }], nonce: nonce() });
  assert.equal(r.ok, true);
  assert.deepEqual(ls.sends[0], { cascadeId: CID, items: [{ text: 'What is in this picture?' }], media: [{ mimeType: 'image/png', inlineData: PNG.toString('base64') }] });
  assert.ok(!('images' in ls.sends[0]));
});

test('ids that are not canonical lower-case UUIDs, empty messages, odd images and bad nonces are refused before any request', async t => {
  const ls = await withLs(t); ls.set(CID);
  for (const id of [CID.toUpperCase(), 'not-a-conversation', '', CID + ' ', null]) assert.deepEqual(await send.sendText(id, { text: 'hi', nonce: nonce() }), { ok: false, reason: 'bad_request' }, String(id));
  assert.equal((await send.sendText(CID, { text: '   ', nonce: nonce() })).reason, 'bad_request');
  assert.equal((await send.sendText(CID, { text: 'x', nonce: 'short' })).reason, 'bad_request');
  assert.equal((await send.sendText(CID, { text: 'x', images: new Array(5).fill({ mimeType: 'image/png', data: PNG }), nonce: nonce() })).reason, 'bad_request');
  assert.equal((await send.sendText(CID, { text: 'x', images: [{ mimeType: 'text/html', data: PNG }], nonce: nonce() })).ok, false);
  assert.deepEqual(ls.requests.filter(m => m === 'SendUserCascadeMessage'), []);
  assert.equal(ls.sends.length, 0);
});

// ---------- idle only, never queued ----------

test('busy, canceling, unknown and waiting conversations are refused: no send request, nothing recorded', async t => {
  const ls = await withLs(t);
  const cases = [
    ['running', 'CASCADE_RUN_STATUS_RUNNING', []], ['busy', 'CASCADE_RUN_STATUS_BUSY', []], ['canceling', 'CASCADE_RUN_STATUS_CANCELING', []],
    ['unknown status', 'CASCADE_RUN_STATUS_SOMETHING_NEW', []], ['idle but a step waits', 'CASCADE_RUN_STATUS_IDLE', [waitQuestion]],
  ];
  for (const [name, status, waiting] of cases) {
    ls.set(CID, status, waiting);
    const n = nonce();
    assert.deepEqual(await send.sendText(CID, { text: 'Are you there?', nonce: n }), { ok: false, reason: 'busy' }, name);
    assert.ok(!fs.existsSync(deliveryFile(CID, n)), name + ': nothing recorded');
  }
  assert.equal(ls.sends.length, 0);
  assert.ok(!ls.requests.includes('SendUserCascadeMessage'));
  // the same nonce is free again once it is idle: nothing was queued meanwhile
  ls.set(CID);
  const n = nonce();
  assert.equal((await send.sendText(CID, { text: 'Now?', nonce: n })).ok, true);
  assert.equal(ls.sends.length, 1);
});

test('a conversation the app does not list is "missing", and nothing is sent', async t => {
  const ls = await withLs(t); ls.set(CID);
  assert.deepEqual(await send.sendText(CID2, { text: 'hi there', nonce: nonce() }), { ok: false, reason: 'missing' });
  assert.equal(ls.sends.length, 0);
});

test('no hub at all: reason no_hub and no request', async t => {
  clearDaemon();
  assert.deepEqual(await send.sendText(CID, { text: 'hi there', nonce: nonce() }), { ok: false, reason: 'no_hub', code: 'no_hub' });
});

test('the interface refusing the idle check (403) is a plain failure with nothing sent', async t => {
  const ls = await withLs(t); ls.set(CID);
  writeHub(ls.port); // right port
  fs.writeFileSync(hubFile(), JSON.stringify({ pid: process.pid, httpPort: ls.port, lsVersion: '9.9.9', csrfToken: 'a-wrong-token' }));
  const r = await send.sendText(CID, { text: 'hi there', nonce: nonce() });
  assert.equal(r.ok, false); assert.equal(r.reason, 'rpc_failed'); assert.ok(!r.uncertain);
  assert.equal(ls.sends.length, 0);
});

test('a hub that changed between the check and the send: the send fails and nothing reaches either hub', async t => {
  const ls = await withLs(t); ls.set(CID);
  const other = await fakeLs(); other.set(CID); t.after(() => other.close());
  ls.onList = () => { writeHub(other.port, 'hub_2.json', new Date(Date.now() + 60000)); }; // a newer hub appears right after the check
  const n = nonce();
  const r = await send.sendText(CID, { text: 'Which hub?', nonce: n });
  assert.deepEqual(r, { ok: false, reason: 'rpc_failed', code: 'hub_changed' });
  assert.equal(ls.sends.length, 0); assert.equal(other.sends.length, 0);
  assert.ok(!other.requests.includes('SendUserCascadeMessage'));
  assert.equal(readDelivery(CID, n).outcome, 'failed');
});

// ---------- errors during the send ----------

test('after the request went out: a 5xx, a cut connection and a timeout are uncertain; a 4xx and a bad body are plain failures', async t => {
  const ls = await withLs(t); ls.set(CID);
  const outcomes = [];
  for (const [name, reply] of [['http 500', { status: 500, body: 'nope' }], ['cut', { destroy: true }], ['http 403', { status: 403 }], ['http 400', { status: 400 }], ['junk 200', { status: 200, body: 'not json' }]]) {
    ls.sendReply = () => reply;
    const n = nonce(), r = await send.sendText(CID, { text: 'try ' + name, nonce: n });
    outcomes.push([name, r.ok, r.reason, Boolean(r.uncertain), readDelivery(CID, n).outcome]);
  }
  assert.deepEqual(outcomes, [
    ['http 500', false, 'rpc_failed', true, 'uncertain'], ['cut', false, 'rpc_failed', true, 'uncertain'],
    ['http 403', false, 'rpc_failed', false, 'failed'], ['http 400', false, 'rpc_failed', false, 'failed'], ['junk 200', false, 'rpc_failed', true, 'uncertain'],
  ]);
  // never retried by itself: one request per submit
  assert.equal(ls.sends.length, 5);
});

test('a send that times out is uncertain', async t => {
  const ls = await withLs(t); ls.set(CID);
  ls.sendReply = () => ({ hang: true });
  const r = await send.sendText(CID, { text: 'slow one', nonce: nonce() }, { timeoutMs: 300 });
  assert.deepEqual(r, { ok: false, reason: 'rpc_failed', code: 'timeout', uncertain: true });
});

// ---------- the nonce ----------

test('the same nonce twice sends once; other text under the same nonce is refused; an uncertain send is never repeated', async t => {
  const ls = await withLs(t); ls.set(CID);
  const n = nonce();
  assert.equal((await send.sendText(CID, { text: 'Only once', nonce: n })).ok, true);
  assert.equal((await send.sendText(CID, { text: 'Only once', nonce: n })).ok, true);
  assert.equal(ls.sends.length, 1);
  assert.deepEqual(await send.sendText(CID, { text: 'Something else', nonce: n }), { ok: false, reason: 'nonce_mismatch' });
  assert.equal(ls.sends.length, 1);
  // uncertain: the second submit gets the same answer and no new request
  const u = nonce(); ls.sendReply = () => ({ destroy: true });
  const a = await send.sendText(CID, { text: 'May have landed', nonce: u });
  ls.sendReply = () => ({ status: 200, body: '{}' });
  const b = await send.sendText(CID, { text: 'May have landed', nonce: u });
  assert.equal(a.uncertain, true); assert.deepEqual(b, a);
  assert.equal(ls.sends.length, 2);
  // a definite failure may be submitted again with the same nonce
  const f = nonce(); ls.sendReply = () => ({ status: 400 });
  assert.equal((await send.sendText(CID, { text: 'Rejected once', nonce: f })).ok, false);
  ls.sendReply = () => ({ status: 200, body: '{}' });
  assert.equal((await send.sendText(CID, { text: 'Rejected once', nonce: f })).ok, true);
  assert.equal(ls.sends.length, 4);
  assert.equal(readDelivery(CID, f).outcome, 'sent');
});

test('two submits of one nonce at the same moment: one request goes out', async t => {
  const ls = await withLs(t); ls.set(CID);
  const n = nonce();
  const results = await Promise.all([send.sendText(CID, { text: 'Double click', nonce: n }), send.sendText(CID, { text: 'Double click', nonce: n })]);
  assert.equal(ls.sends.length, 1);
  assert.equal(results.filter(r => r.ok).length, 1);
});

// ---------- receipts ----------

const step = (i, type, extra = {}) => ({ step_index: i, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL', type, status: 'DONE', ...extra });
const at = ms => new Date(ms).toISOString();

test('delivery state: waiting for a receipt, working, completed, failed and uncertain', async t => {
  const NOW = Date.now(), sentAt = NOW - 10_000;
  const file = path.join(data, 'brain', CID3, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = steps => fs.writeFileSync(file, steps.map(x => JSON.stringify(x)).join('\n') + '\n');
  const d = { text: 'Please use option two', sentAt };
  const wrapped = text => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is 2026-12-12T10:00:00Z.\n</ADDITIONAL_METADATA>`;
  // no transcript yet / nothing that matches: waiting
  assert.equal(send.deliveryState(CID3, { ...d, status: 'idle' }), 'waiting_receipt');
  write([step(0, 'USER_INPUT', { created_at: at(sentAt - 5000), content: 'Please use option two' }), step(1, 'USER_INPUT', { created_at: at(sentAt + 1000), content: 'Something else entirely' })]);
  assert.equal(send.deliveryState(CID3, { ...d, status: 'idle' }), 'waiting_receipt', 'older identical words and other words are not a receipt');
  // the same words after sentAt, plain or wrapped like the app's own: delivered, still working
  for (const content of ['Please use option two', wrapped('Please use option two')]) {
    write([step(0, 'USER_INPUT', { created_at: at(sentAt + 500), content })]);
    assert.equal(send.deliveryState(CID3, { ...d, status: 'busy' }), 'working', content.slice(0, 20));
  }
  // a reply, and the conversation busy → still working; idle → completed
  write([step(0, 'USER_INPUT', { created_at: at(sentAt + 500), content: wrapped('Please use option two') }), step(1, 'PLANNER_RESPONSE', { created_at: at(sentAt + 4000), content: 'Done.' })]);
  assert.equal(send.deliveryState(CID3, { ...d, status: 'busy' }), 'working');
  assert.equal(send.deliveryState(CID3, { ...d, status: 'idle' }), 'completed');
  // with no status given, the app's database decides; there is none here, so the state is unknown: still working
  assert.equal(send.deliveryState(CID3, d), 'working');
  // the interface refused it and nothing arrived: failed; with a receipt, the receipt wins
  write([]);
  assert.equal(send.deliveryState(CID3, { ...d, outcome: 'failed', status: 'idle' }), 'failed');
  write([step(0, 'USER_INPUT', { created_at: at(sentAt + 500), content: 'Please use option two' })]);
  assert.equal(send.deliveryState(CID3, { ...d, outcome: 'failed', status: 'busy' }), 'working');
  // no receipt for two minutes: uncertain
  write([]);
  assert.equal(send.deliveryState(CID3, { text: 'Please use option two', sentAt: NOW - 130_000, status: 'idle' }), 'uncertain');
  assert.equal(send.deliveryState(CID3, { text: 'Please use option two', sentAt: NOW - 100_000, status: 'idle' }), 'waiting_receipt');
  assert.equal(send.deliveryState('Not-An-Id', d), 'failed');
});

// ---------- the session pages ----------

// A conversation the hooks know (state file), with a transcript, in its own project folder.
function conversation(id, { state = 'idle', user = 'An earlier question' } = {}) {
  fs.rmSync(path.join(home, 'state', 'session-deliveries', id), { recursive: true, force: true });
  const file = path.join(data, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rows = [step(0, 'USER_INPUT', { created_at: at(Date.now() - 60_000), content: `<USER_REQUEST>\n${user}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nTime: now\n</ADDITIONAL_METADATA>` }), step(1, 'PLANNER_RESPONSE', { created_at: at(Date.now() - 59_000), content: 'An earlier answer.' })];
  fs.writeFileSync(file, rows.map(x => JSON.stringify(x)).join('\n') + '\n');
  fs.mkdirSync(path.join(home, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'agents', id + '.json'), JSON.stringify({ agent: 'antigravity', state, at: new Date().toISOString(), workspace: work, transcript: file }));
  return file;
}
const appendStep = (file, x) => fs.appendFileSync(file, JSON.stringify(x) + '\n');

test('an idle conversation can be sent to: the session says so, offers images, and the message shows as the user\'s own words', async t => {
  const ls = await withLs(t); ls.set(CID);
  const file = conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  let s = sessions.readSession(CID);
  assert.equal(s.agent, 'antigravity'); assert.equal(s.canSend, true); assert.equal(s.transport, 'antigravity-rpc'); assert.equal(s.sendReason, null);
  assert.equal(s.canConnect, false);
  const text = 'Please summarise the second section\nin two lines.';
  const n = nonce();
  const out = await sessions.sendSession(CID, { text, nonce: n });
  assert.equal(out.ok, true); assert.equal(out.status, 202); assert.equal(out.transport, 'antigravity-rpc');
  assert.equal(out.delivery.state, 'waiting_receipt');
  assert.deepEqual(ls.sends, [{ cascadeId: CID, items: [{ text }] }]);
  s = sessions.readSession(CID);
  assert.deepEqual(s.deliveries.map(d => [d.text, d.state, d.transport]), [[text, 'waiting_receipt', 'antigravity-rpc']]);
  // the app shows it (the transcript gets a USER_INPUT, the way the app writes a message sent through the interface): working
  appendStep(file, step(2, 'USER_INPUT', { created_at: at(Date.now() + 500), content: text }));
  s = sessions.readSession(CID);
  assert.deepEqual(s.messages.filter(m => m.kind === 'user').map(m => m.text), ['An earlier question', text], 'it shows up as the user\'s own words');
  assert.deepEqual(s.deliveries.map(d => d.state), ['working']);
  assert.match(s.deliveries[0].label, /Antigravity is working/);
  // and once Antigravity has answered and is idle again: completed, and that sticks
  appendStep(file, step(3, 'PLANNER_RESPONSE', { created_at: at(Date.now() + 900), content: 'Here it is.' }));
  s = sessions.readSession(CID);
  assert.deepEqual(s.deliveries.map(d => d.state), ['completed']);
  assert.match(s.deliveries[0].label, /finished replying/);
  // the same submit again sends nothing new
  assert.equal((await sessions.sendSession(CID, { text, nonce: n })).ok, true);
  assert.equal(ls.sends.length, 1);
});

test('a busy conversation: the session says why, sendSession refuses with reason busy and sends nothing', async t => {
  const ls = await withLs(t); ls.set(CID2, 'CASCADE_RUN_STATUS_RUNNING');
  conversation(CID2, { state: 'busy' });
  await sessions.refreshSession(CID2, { waitForApp: false });
  const s = sessions.readSession(CID2);
  assert.equal(s.canSend, false); assert.equal(s.sendReason, 'rpc_busy'); assert.equal(s.transport, 'antigravity-rpc');
  const out = await sessions.sendSession(CID2, { text: 'Wait for me', nonce: nonce() });
  assert.equal(out.ok, false); assert.equal(out.status, 409); assert.equal(out.reason, 'busy');
  assert.match(out.error, /Antigravity is replying/);
  assert.equal(ls.sends.length, 0);
  // the hook said idle a moment ago but the app says busy: the check on the pinned hub decides
  ls.set(CID3, 'CASCADE_RUN_STATUS_BUSY'); conversation(CID3, { state: 'idle' });
  await sessions.refreshSession(CID3, { waitForApp: false });
  assert.equal(sessions.readSession(CID3).canSend, true);
  assert.equal((await sessions.sendSession(CID3, { text: 'Too early', nonce: nonce() })).reason, 'busy');
  assert.equal(ls.sends.length, 0);
});

test('an unreachable interface: the session offers no sending and says so; a failed send reports it, a possibly-landed one says check first', async t => {
  const ls = await withLs(t); ls.set(CID4);
  conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  ls.sendReply = () => ({ status: 403 });
  const failed = await sessions.sendSession(CID4, { text: 'Not allowed', nonce: nonce() });
  assert.deepEqual([failed.ok, failed.status, failed.reason, failed.uncertain], [false, 409, 'rpc_failed', undefined]);
  assert.match(failed.error, /could not be sent to Antigravity/);
  ls.sendReply = () => ({ destroy: true });
  const unsure = await sessions.sendSession(CID4, { text: 'Maybe landed', nonce: nonce() });
  assert.deepEqual([unsure.ok, unsure.status, unsure.uncertain], [false, 409, true]);
  assert.match(unsure.error, /may have received this message/);
  // the watcher's last word was "not reachable": no sending offered, with the reason
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'state', 'antigravity-rpc.json'), JSON.stringify({ ok: false, at: new Date().toISOString(), reason: 'refused' }));
  t.after(() => fs.rmSync(path.join(home, 'state', 'antigravity-rpc.json'), { force: true }));
  const s = sessions.readSession(CID4);
  assert.equal(s.canSend, false); assert.equal(s.sendReason, 'rpc_unreachable');
});

test('images: an uploaded image goes out as media[] with its own bytes; image-only works; others cannot be used for it', async t => {
  const ls = await withLs(t); ls.set(CID);
  conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  const up = sessions.uploadSessionImage(CID, { name: 'demo.png', data: 'data:image/png;base64,' + PNG.toString('base64') });
  assert.ok(up && up.id);
  const out = await sessions.sendSession(CID, { text: 'What colour is this?', nonce: nonce(), images: [up.id] });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(ls.sends.at(-1), { cascadeId: CID, items: [{ text: 'What colour is this?' }], media: [{ mimeType: 'image/png', inlineData: PNG.toString('base64') }] });
  // image only
  const up2 = sessions.uploadSessionImage(CID, { name: 'demo2.png', data: 'data:image/png;base64,' + PNG.toString('base64') });
  const only = await sessions.sendSession(CID, { text: '', nonce: nonce(), images: [up2.id] });
  assert.equal(only.ok, true, JSON.stringify(only));
  assert.equal(ls.sends.at(-1).media.length, 1);
  assert.deepEqual(sessions.readSession(CID).deliveries.at(-1).imageCount, 1);
  // an image id that belongs to another session or does not exist
  const bad = await sessions.sendSession(CID, { text: 'x', nonce: nonce(), images: ['f'.repeat(40)] });
  assert.equal(bad.ok, false); assert.equal(bad.status, 400);
  // Claude Code stays without images
  assert.equal(sessions.uploadSessionImage('claude-session-0001', { name: 'a.png', data: 'data:image/png;base64,' + PNG.toString('base64') }), null);
});

// ---------- nothing leaks ----------

test('the token never appears in results, delivery records or state files; no log line comes out of sending', async t => {
  const logs = [];
  const orig = {}; for (const k of ['log', 'info', 'warn', 'error', 'debug']) { orig[k] = console[k]; console[k] = (...a) => logs.push(a.join(' ')); }
  const ls = await withLs(t); ls.set(CID);
  const results = [];
  try {
    results.push(await send.sendText(CID, { text: 'Secret words 1', nonce: nonce() }));
    ls.sendReply = () => ({ status: 500, body: 'Internal error includes ' + TOKEN }); results.push(await send.sendText(CID, { text: 'Secret words 2', nonce: nonce() }));
    ls.sendReply = () => ({ destroy: true }); results.push(await send.sendText(CID, { text: 'Secret words 3', nonce: nonce() }));
    ls.set(CID, 'CASCADE_RUN_STATUS_BUSY'); results.push(await send.sendText(CID, { text: 'Secret words 4', nonce: nonce() }));
    clearDaemon(); results.push(await send.sendText(CID, { text: 'Secret words 5', nonce: nonce() }));
  } finally { for (const [k, f] of Object.entries(orig)) console[k] = f; }
  assert.ok(!JSON.stringify(results).includes(TOKEN));
  assert.deepEqual(logs, []);
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of walk(path.join(home, 'state'))) assert.ok(!fs.readFileSync(f, 'utf8').includes(TOKEN), f);
});

test('NODE_DEBUG=net on a send shows no token', async t => {
  const ls = await withLs(t); ls.set(CID);
  const script = `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-send.mjs')).href)});
    const r = await m.sendText(${JSON.stringify(CID)}, { text: 'Debug words', nonce: 'send-nonce-debug-01' }); process.stdout.write(JSON.stringify(r));`;
  const out = await new Promise(resolve => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, NODE_DEBUG: 'net,http' } });
    let stdout = '', stderr = ''; c.stdout.on('data', d => { stdout += d; }); c.stderr.on('data', d => { stderr += d; });
    c.on('close', status => resolve({ status, stdout, stderr }));
  });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { ok: true });
  assert.ok(!out.stderr.includes(TOKEN) && !out.stdout.includes(TOKEN));
  assert.ok(!out.stderr.includes('Debug words'));
});

// ---------- the document page's comment path and handoff cards (a real server) ----------

const free = async () => { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };

test('comments and handoffs reach the conversation as plain words: no marker in the text, the comment still links to the conversation', async t => {
  const ls = await withLs(t); ls.set(CID);
  // a separate install, so the server's own state does not mix with the in-process one above
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-send-srv-')));
  const sHome = path.join(base, 'mydash'), sWork = path.join(base, 'work', 'demo'), sData = path.join(base, 'agy');
  for (const d of [sHome, sWork, path.join(sData, 'daemon')]) fs.mkdirSync(d, { recursive: true });
  const port = await free(), content = await free();
  fs.writeFileSync(path.join(sHome, 'config.json'), JSON.stringify({ port, contentPort: content, access: 'local', lang: 'en', update: { mode: 'off' }, prompts: { pushDelay: -1 }, terminalSessions: { enabled: true, send: true } }));
  fs.writeFileSync(path.join(sData, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: ls.port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  const env = { ...process.env, HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home'), MYDASH_HOME: sHome, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(content), MYDASH_ANTIGRAVITY_DATA: sData, MYDASH_ANTIGRAVITY_HOME: path.join(base, 'agy-config'), MYDASH_CODEX_HOME: path.join(base, 'codex'), MYDASH_CLAUDE_HOME: path.join(base, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(base, 'claude', 'projects') };
  fs.mkdirSync(env.HOME, { recursive: true });
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'MYDASH_BASE_URL', 'MYDASH_DATA', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT']) delete env[k];
  // the conversation, as the hooks leave it
  const tfile = path.join(sData, 'brain', CID, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(tfile), { recursive: true });
  fs.writeFileSync(tfile, JSON.stringify(step(0, 'USER_INPUT', { created_at: at(Date.now() - 60_000), content: 'An earlier question' })) + '\n');
  fs.mkdirSync(path.join(sHome, 'state', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(sHome, 'state', 'agents', CID + '.json'), JSON.stringify({ agent: 'antigravity', state: 'idle', at: new Date().toISOString(), workspace: sWork, transcript: tfile }));
  // a document published into the project of that folder, then marked as published by that conversation
  const md = path.join(base, 'doc.md'); fs.writeFileSync(md, '# Demo report\n\nA first paragraph to comment on.\n');
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mydash.mjs'), 'publish', md, '--force-project', 'demo', '--slug', 'demo-report', '--type', 'report', '--json'], { env: { ...env, MYDASH_AGENT: 'antigravity' }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  const metaFile = path.join(sHome, 'data', 'demo', 'demo-report', 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  Object.assign(meta.versions.at(-1), { session: CID, cwd: sWork, agent: 'antigravity' });
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  t.after(async () => { if (child.exitCode === null) { child.kill(); await new Promise(r => child.once('exit', r)); } fs.rmSync(base, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(origin + '/healthz')).ok) break; } catch {} await sleep(100); }
  const post = (p, body) => fetch(origin + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: origin }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  const c = await post('/api/comment', { id: 'demo/demo-report', v: 1, quote: 'A first paragraph', text: 'Please explain this part' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const cid = (c.body.comments || []).at(-1)?.id; assert.ok(cid, JSON.stringify(c.body));

  // 1. the document page's "send to agent" for a comment: the words as typed, no marker; the comment links to the conversation
  const r1 = await post('/api/sessions/send', { id: CID, text: 'Please explain this part', quote: 'A first paragraph', comment: cid, nonce: 'comment-nonce-000001', images: [], article: { id: 'demo/demo-report', v: 1, file: meta.versions.at(-1).main || 'doc.md' } });
  assert.equal(r1.status, 202, JSON.stringify(r1.body));
  assert.equal(ls.sends.length, 1);
  assert.deepEqual(ls.sends[0], { cascadeId: CID, items: [{ text: '> A first paragraph\n\nPlease explain this part' }] });
  assert.ok(!JSON.stringify(ls.sends[0]).includes('mydash-comment'));
  const after = JSON.parse(fs.readFileSync(path.join(sHome, 'data', 'demo', 'demo-report', 'responses.json'), 'utf8'));
  assert.equal(after.comments.find(x => x.id === cid).agentDelivery.session, CID);

  // 2. a handoff card sent to the conversation (needs the conversation idle again)
  ls.set(CID);
  const prev = await post('/api/workflow/handoff-preview', { project: 'demo', slug: 'demo-report', v: 1, files: [meta.versions.at(-1).main || 'doc.md'], comments: [], decisions: [], scope: 'Check the first section', expected: 'A short note', requestId: 'ab12cd34'.repeat(4), target: CID });
  assert.equal(prev.status, 200, JSON.stringify(prev.body));
  const hid = /handoff\?id=([\w-]+)|handoff\/([\w-]+)/.exec(prev.body.url || '')?.slice(1).find(Boolean) || new URL(origin + prev.body.url).searchParams.get('id');
  const conf = await post('/api/workflow/handoff-confirm', { project: 'demo', id: hid, action: 'send' });
  assert.equal(conf.status, 200, JSON.stringify(conf.body));
  assert.equal(ls.sends.length, 2);
  assert.match(ls.sends[1].items[0].text, /^# Agent handoff/);
  assert.ok(!ls.sends[1].items[0].text.includes('mydash-comment'));
  for (const s of [TOKEN]) assert.ok(!log.includes(s), 'server log leaks the token');
  for (const s of ['Please explain this part', 'Check the first section']) assert.ok(!log.includes(s), 'server log leaks message text');
});
