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
Object.assign(process.env, { MYDASH_HOME: home, MYDASH_ANTIGRAVITY_DATA: data, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_LANG: 'en' });
for (const k of ['MYDASH_AGENT', 'MYDASH_PROJECT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT']) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const lib = f => import(pathToFileURL(path.join(ROOT, 'lib', f)).href);
const send = await lib('antigravity-send.mjs');
const sessions = await lib('sessions.mjs');
const agents = await lib('agents.mjs');

// ---------- the fake language server ----------
// convs: id → { status: 'CASCADE_RUN_STATUS_IDLE' | …, waiting: [step entries] }. sends: every SendUserCascadeMessage body.
async function fakeLs() {
  const ls = { convs: new Map(), steps: new Map(), stepRequests: [], stepsOverride: null, sends: [], lists: 0, sendReply: () => ({ status: 200, body: '{}' }), onList: null, requests: [] };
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
        for (const [id, c] of ls.convs) trajectorySummaries[id] = { summary: 'demo', stepCount: c.stepCount ?? ls.countOf(id), trajectoryId: TID, status: c.status, lastModifiedTime: new Date().toISOString(), ...(c.waiting?.length ? { waitingSteps: c.waiting } : {}) };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ trajectorySummaries }));
      }
      if (method === 'GetCascadeTrajectorySteps') {
        ls.stepRequests.push(body);
        // the app honours exactly "stepOffset" (steps from that index on) and silently ignores any other name
        const respond = () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          const from = Number.isInteger(body.stepOffset) ? body.stepOffset : 0;
          const at = (x, i) => x.metadata?.sourceTrajectoryStepInfo?.stepIndex ?? i;
          const steps = ls.stepsOverride?.(body) ?? (ls.steps.get(body.cascadeId) || []).filter((x, i) => at(x, i) >= from);
          res.end(JSON.stringify({ steps }));
        };
        // holdNext: the next steps request waits until ls.held() is called, and is answered with the steps as they are then
        if (ls.holdNext) { ls.holdNext = false; ls.held = respond; ls.onHeld?.(); return; }
        return respond();
      }
      if (method === 'SendUserCascadeMessage') {
        ls.sends.push(body);
        const r = ls.sendReply(body);
        // a promise: the app answers when the test lets it (a send that is still under way)
        if (typeof r.then === 'function') return r.then(x => { res.writeHead(x.status ?? 200, { 'content-type': 'application/json' }); res.end(x.body ?? '{}'); });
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
  // the status's step count is where the steps end (as the app has it); five steps when no steps were set
  ls.countOf = id => { const st = ls.steps.get(id); return st ? st.reduce((e, x, i) => Math.max(e, (x.metadata?.sourceTrajectoryStepInfo?.stepIndex ?? i) + 1), 0) : 5; };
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
  clearDaemon(); send.clearLive();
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
const receipts = await lib('antigravity-receipts.mjs');
const agySession = await lib('antigravity-session.mjs');
const store = await lib('store.mjs');
const deliveriesOf = id => path.join(home, 'state', 'session-deliveries', id);
const claimsOf = id => { try { return JSON.parse(fs.readFileSync(path.join(deliveriesOf(id), 'claims.json'), 'utf8')); } catch { return {}; } };
const statusOf = (id, n) => { try { return JSON.parse(fs.readFileSync(path.join(deliveriesOf(id), n + '.status.json'), 'utf8')); } catch { return null; } };
// a test that judges deliveries directly starts with no claims and no delivery records for its conversation
const resetDeliveries = id => fs.rmSync(deliveriesOf(id), { recursive: true, force: true });
// the delivery record sendText leaves (the claims writer reads every delivery again from disk, under its lock)
const writeRecord = (id, d) => {
  fs.mkdirSync(deliveriesOf(id), { recursive: true });
  fs.writeFileSync(deliveryFile(id, d.nonce), JSON.stringify({ nonce: d.nonce, text: d.text, imageCount: d.imageCount || 0, createdAt: d.sentAt - 2, sentAt: d.sentAt, baseStep: d.baseStep ?? null, attempt: 1, outcome: d.outcome || 'sent', transport: 'antigravity-rpc' }));
};
// an image the app stored for a conversation, as it does: brain/<id>/.user_uploaded/uploaded_media_<ms>.<ext>; → its file: URI
const uploaded = (id, n = 1765533605000, ext = 'png') => {
  const dir = path.join(data, 'brain', id, '.user_uploaded'), file = path.join(dir, `uploaded_media_${n}.${ext}`);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, PNG);
  return pathToFileURL(file).href;
};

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

const wrapped = text => `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is 2026-12-12T10:00:00Z.\n</ADDITIONAL_METADATA>`;
const states = (id, rows, records) => send.deliveryStates(id, rows, { records }).map(x => x.state);
const user = (i, text, atMs, extra = {}) => step(i, 'USER_INPUT', { ...(atMs === null ? {} : { created_at: at(atMs) }), content: text, ...extra });
const reply = (i, atMs) => step(i, 'PLANNER_RESPONSE', { created_at: at(atMs), content: 'Done.' });

test('transcript receipts: not before the submission\'s second, one step for one delivery, never "completed"', () => {
  send.clearLive(); resetDeliveries(CID3);
  // the transcript's times have whole seconds: sentAt is 600 ms into its second here
  const NOW = Date.now(), sentAt = Math.floor((NOW - 10_000) / 1000) * 1000 + 600, d = { text: 'Please use option two', sentAt };
  assert.deepEqual(states(CID3, [d], []), ['waiting_receipt']);
  // the same words in the second BEFORE the submission, or other words after it: not a receipt
  assert.deepEqual(states(CID3, [d], [user(0, 'Please use option two', sentAt - 700), user(1, 'Something else entirely', sentAt + 1000)]), ['waiting_receipt']);
  // within the submission's own second the transcript cannot tell earlier from later: it may say "working", never more
  assert.deepEqual(states(CID3, [d], [user(0, 'Please use option two', sentAt - 500), reply(1, sentAt + 400)]), ['working']);
  assert.ok(!('claim' in send.deliveryStates(CID3, [d], { records: [user(0, 'Please use option two', sentAt + 500)] })[0]), 'the transcript never claims a step');
  // after it, plain or wrapped like the app's own: delivered; even with a reply the transcript alone never says completed
  for (const content of ['Please use option two', wrapped('Please use option two')]) assert.deepEqual(states(CID3, [d], [user(0, content, sentAt + 500)]), ['working']);
  assert.deepEqual(states(CID3, [d], [user(0, 'Please use option two', sentAt + 500), reply(1, sentAt + 4000)]), ['working']);
  // a recorded failure stays a failure, whatever the transcript has
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'failed' }], []), ['failed']);
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'failed' }], [user(0, 'Please use option two', sentAt + 500)]), ['failed']);
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'failed' }], [user(0, 'Please use option two', sentAt - 700)]), ['failed']);
  // an unsure send stays uncertain until a receipt shows up; then it is simply delivered
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'uncertain' }], []), ['uncertain']);
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'pending' }], []), ['uncertain']);
  assert.deepEqual(states(CID3, [{ ...d, outcome: 'uncertain' }], [user(0, 'Please use option two', sentAt + 500)]), ['working']);
  // no receipt: waiting, and uncertain from exactly two minutes on
  assert.deepEqual(states(CID3, [{ text: 'x y z', sentAt: NOW - 119_000 }], []), ['waiting_receipt']);
  assert.deepEqual(states(CID3, [{ text: 'x y z', sentAt: NOW - 120_000 }], []), ['uncertain']);
  assert.deepEqual(send.deliveryStates('Not-An-Id', [d]), [{ state: 'failed', final: true }]);
  // a message the user sent after ours, before any reply: the wait is over, but not "completed"
  assert.deepEqual(states(CID3, [d], [user(0, 'Please use option two', sentAt + 500), user(1, 'Never mind', sentAt + 2000)]), ['interrupted']);
});

test('one step confirms one delivery: two identical messages need two steps', () => {
  send.clearLive();
  const NOW = Date.now(), a = { text: 'Same words again', sentAt: NOW - 20_000 }, b = { text: 'Same words again', sentAt: NOW - 10_000 };
  assert.deepEqual(states(CID3, [a, b], [user(0, 'Same words again', NOW - 19_000)]), ['working', 'waiting_receipt']);
  assert.deepEqual(states(CID3, [b, a], [user(0, 'Same words again', NOW - 19_000)]), ['waiting_receipt', 'working'], 'the order the rows come in does not matter');
  assert.deepEqual(states(CID3, [a, b], [user(0, 'Same words again', NOW - 19_000), reply(1, NOW - 15_000), user(2, 'Same words again', NOW - 9_000)]), ['working', 'working']);
});

test('image-only: a receipt needs the uploaded image\'s path in the conversation\'s upload folder; a step without a time is nothing', () => {
  send.clearLive(); resetDeliveries(CID3);
  const NOW = Date.now(), d = { text: '', imageCount: 1, sentAt: NOW - 10_000, baseStep: 7 };
  assert.deepEqual(states(CID3, [d], [user(8, '', NOW - 9_000)]), ['waiting_receipt'], 'an empty message without an attachment is nothing');
  assert.deepEqual(states(CID3, [d], [user(8, wrapped('') + '', NOW - 9_000)]), ['waiting_receipt']);
  uploaded(CID3);
  const withMedia = (i, ms) => user(i, `<USER_REQUEST>\n\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nUploaded: ${path.join(data, 'brain', CID3, '.user_uploaded', 'uploaded_media_1765533605000.png')}\n</ADDITIONAL_METADATA>`, ms);
  assert.deepEqual(states(CID3, [d], [withMedia(8, NOW - 9_000)]), ['working']);
  assert.deepEqual(states(CID3, [d], [withMedia(8, NOW - 12_000)]), ['waiting_receipt'], 'before the submission');
  assert.deepEqual(states(CID3, [d], [withMedia(8, null)]), ['waiting_receipt'], 'no time: no evidence (R2)');
  // text and an image: both must show
  const both = { text: 'What is this?', imageCount: 1, sentAt: NOW - 10_000 };
  assert.deepEqual(states(CID3, [both], [user(0, 'What is this?', NOW - 9_000)]), ['waiting_receipt']);
});

// ---------- live receipts: the app's own steps and status ----------

const fixtureSteps = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'antigravity', 'trajectory-steps-error.json'), 'utf8')).steps;
// steps as the app lists them for a message of ours (text, optionally an image: the file: URI the app stored it under) sent at sentAt,
// then what the model did
const liveSteps = (text, sentAt, { image = null, reply = true, error = null, index = 5 } = {}) => {
  const out = [{ type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 400), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: index } },
    userInput: { items: [{ text }], ...(image ? { media: [{ mimeType: 'image/png', uri: image }] } : {}) } }];
  if (reply) out.push({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 900), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: index + 1 } } });
  if (error !== null) out.push({ type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 1200), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: index + 2 } }, errorMessage: { error: { userErrorMessage: error, fullError: 'Authorization: Bearer FAKE-HEADER-TOKEN-not-real' } } });
  return out;
};
const liveStates = async (id, rows) => { await send.refreshLive(id, { maxAgeMs: 0 }); return send.deliveryStates(id, rows).map(x => x.state); };

test('live receipts: completed the moment the app is idle with the turn\'s reply; busy, or no reply, is still working', async t => {
  const ls = await withLs(t), sentAt = Date.now() - 5_000, d = { text: 'Please use option two', sentAt };
  ls.set(CID3, 'CASCADE_RUN_STATUS_RUNNING'); ls.steps.set(CID3, liveSteps(d.text, sentAt));
  assert.deepEqual(await liveStates(CID3, [d]), ['working'], 'the reply is there but the conversation is still running');
  ls.set(CID3); ls.steps.set(CID3, liveSteps(d.text, sentAt, { reply: false }));
  assert.deepEqual(await liveStates(CID3, [d]), ['working'], 'idle but this turn has no reply or error: nothing to complete');
  ls.steps.set(CID3, liveSteps(d.text, sentAt));
  assert.deepEqual(await liveStates(CID3, [d]), ['completed']);
  ls.set(CID3, 'CASCADE_RUN_STATUS_IDLE', [waitQuestion]);
  assert.deepEqual(await liveStates(CID3, [d]), ['working'], 'idle but a step waits for the user');
  // a reply that belongs to a LATER message does not complete this one
  ls.set(CID3);
  const later = liveSteps('A later question', sentAt + 3000, { index: 9 });
  ls.steps.set(CID3, [liveSteps(d.text, sentAt, { reply: false })[0], ...later]);
  assert.deepEqual(await liveStates(CID3, [d]), ['interrupted']);
  // the app cannot be asked: the transcript shows the receipt, and that is all it can do
  clearDaemon();
  assert.deepEqual(await liveStates(CID3, [d]), ['waiting_receipt']);
});

// the steps of a conversation that had five steps before our message: older ones, then ours at index 5 (and the model's at 6)
const oldSteps = n => Array.from({ length: n }, (_, i) => ({ type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(Date.now() - 600_000 + i), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: i } }, userInput: { items: [{ text: 'An old question ' + i }] } }));

test('receipt polls read only the new steps: stepOffset = the step count seen before sending, and nothing else is sent as a field', async t => {
  const ls = await withLs(t); ls.set(CID);
  conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  const n = nonce();
  assert.equal((await sessions.sendSession(CID, { text: 'Only the new steps please', nonce: n })).ok, true);
  const rec = readDelivery(CID, n);
  assert.equal(rec.baseStep, 5);
  ls.steps.set(CID, [...oldSteps(5), ...liveSteps('Only the new steps please', rec.sentAt, { index: 5 })]);
  ls.stepRequests.length = 0;
  await sessions.refreshSession(CID, { waitForApp: false });
  assert.deepEqual(ls.stepRequests, [{ cascadeId: CID, stepOffset: 5 }], 'exactly the documented field names');
  assert.deepEqual(sessions.readSession(CID).deliveries.map(d => d.state), ['completed']);
  // a settled delivery needs no more reading at all
  send.clearLive(); ls.stepRequests.length = 0;
  await sessions.refreshSession(CID, { waitForApp: false });
  assert.deepEqual(ls.stepRequests, []);
});

test('a reading that does not fit is repeated once from the start: wrong first step, or a conversation shorter than the offset', async t => {
  const ls = await withLs(t); ls.set(CID); resetDeliveries(CID);
  const n = nonce();
  assert.equal((await send.sendText(CID, { text: 'Where did my steps go?', nonce: n })).ok, true);
  const rec = readDelivery(CID, n);
  const full = [...oldSteps(5), ...liveSteps('Where did my steps go?', rec.sentAt, { index: 5 })];
  // the first step that comes back is not step 5: read from 0 once, and the receipt is found there
  ls.steps.set(CID, full);
  ls.stepsOverride = body => (body.stepOffset ? full.slice(2) : full);
  ls.stepRequests.length = 0;
  await send.refreshLive(CID, { maxAgeMs: 0, fromStep: 5 });
  assert.deepEqual(ls.stepRequests, [{ cascadeId: CID, stepOffset: 5 }, { cascadeId: CID }]);
  assert.deepEqual(send.deliveryStates(CID, [rec]).map(x => x.state), ['completed']);
  // the conversation now has fewer steps than the offset (rewritten): also read from 0 once
  send.clearLive(); ls.stepsOverride = null; ls.steps.set(CID, oldSteps(3)); ls.stepRequests.length = 0;
  await send.refreshLive(CID, { maxAgeMs: 0, fromStep: 5 });
  assert.deepEqual(ls.stepRequests, [{ cascadeId: CID, stepOffset: 5 }, { cascadeId: CID }]);
  // nothing new yet (an empty answer to a fitting offset) is just "still waiting", not a re-read
  send.clearLive(); ls.steps.set(CID, oldSteps(5)); ls.stepRequests.length = 0;
  await send.refreshLive(CID, { maxAgeMs: 0, fromStep: 5 });
  assert.deepEqual(ls.stepRequests, [{ cascadeId: CID, stepOffset: 5 }]);
  assert.deepEqual(send.deliveryStates(CID, [{ ...rec, outcome: 'sent' }], { records: [] }).map(x => x.state), ['waiting_receipt']);
  // a delivery that may have its receipt below what was read is not judged on a reading that starts later: the transcript decides
  assert.deepEqual(send.deliveryStates(CID, [{ ...rec, baseStep: 2 }], { records: [] }).map(x => x.state), ['waiting_receipt']);
  // and a cached reading from a later offset is not reused for a lower one
  await send.refreshLive(CID, { maxAgeMs: 60_000, fromStep: 0 });
  assert.deepEqual(ls.stepRequests.at(-1), { cascadeId: CID });
});

test('an error step ends the turn as failed, with a short safe excerpt and nothing of the full error', async t => {
  const ls = await withLs(t), sentAt = Date.now() - 5_000, d = { text: 'What colour is this picture?', imageCount: 1, sentAt };
  ls.set(CID3); resetDeliveries(CID3);
  // the fixture's real shape, moved to now and to this conversation's upload folder
  const steps = fixtureSteps();
  steps[0].metadata.createdAt = at(sentAt + 300); steps[1].metadata.createdAt = at(sentAt + 900);
  steps[0].userInput.media[0].uri = uploaded(CID3);
  ls.steps.set(CID3, steps);
  await send.refreshLive(CID3, { maxAgeMs: 0 });
  const out = send.deliveryStates(CID3, [d]);
  assert.equal(out[0].state, 'failed');
  assert.equal(out[0].detail, 'You have used up the demo quota for this model. Try again after the reset time shown in your account.');
  assert.ok(!JSON.stringify(out).includes('Bearer') && !JSON.stringify(out).includes('Authorization'));
  // a long, messy message is cut and flattened
  steps[1].errorMessage.error.userErrorMessage = 'Line one\n\n\tLine two ' + 'x'.repeat(500);
  await send.refreshLive(CID3, { maxAgeMs: 0 });
  const long = send.deliveryStates(CID3, [d])[0].detail;
  assert.ok(long.length <= 200 && !/[\n\t]/.test(long) && long.startsWith('Line one Line two x') && long.endsWith('…'), long);
  // while the conversation is still running the error is not final yet
  ls.set(CID3, 'CASCADE_RUN_STATUS_RUNNING');
  assert.deepEqual(await liveStates(CID3, [d]), ['working']);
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
const transcriptFile = id => path.join(data, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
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
  const sentAt = readDelivery(CID, n).sentAt;
  appendStep(file, step(7, 'USER_INPUT', { created_at: at(sentAt + 500), content: text }));
  s = sessions.readSession(CID);
  assert.deepEqual(s.messages.filter(m => m.kind === 'user').map(m => m.text), ['An earlier question', text], 'it shows up as the user\'s own words');
  assert.deepEqual(s.deliveries.map(d => d.state), ['working']);
  assert.match(s.deliveries[0].label, /Antigravity is working/);
  // a reply in the transcript alone does not finish it: only the app saying "idle now" does
  appendStep(file, step(8, 'PLANNER_RESPONSE', { created_at: at(sentAt + 900), content: 'Here it is.' }));
  assert.deepEqual(sessions.readSession(CID).deliveries.map(d => d.state), ['working']);
  // the app's own answer (steps and status), as the page's poll gets it through refreshSession: completed at once, and that sticks
  ls.steps.set(CID, liveSteps(text, sentAt, { index: 7 }));
  await sessions.refreshSession(CID, { waitForApp: false });
  s = sessions.readSession(CID);
  assert.deepEqual(s.deliveries.map(d => d.state), ['completed']);
  assert.match(s.deliveries[0].label, /finished replying/);
  send.clearLive();
  assert.deepEqual(sessions.readSession(CID).deliveries.map(d => d.state), ['completed']);
  // the same submit again sends nothing new
  assert.equal((await sessions.sendSession(CID, { text, nonce: n })).ok, true);
  assert.equal(ls.sends.length, 1);
});

test('messaging switched off while the conversation list is being read: nothing is sent, no record is kept, and the refusal is reported', async t => {
  const ls = await withLs(t); ls.set(CID);
  conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  const cfg = path.join(home, 'config.json');
  const setSend = send => { fs.writeFileSync(cfg + '.t', JSON.stringify({ terminalSessions: { enabled: true, send } })); fs.renameSync(cfg + '.t', cfg); };
  ls.onList = () => setSend(false); // the app is being asked how the conversation stands: the user turns messaging off
  const n = nonce();
  let out;
  try { out = await sessions.sendSession(CID, { text: 'This must not be sent', nonce: n }); }
  finally { ls.onList = null; setSend(true); }
  assert.equal(out.ok, false); assert.equal(out.status, 403); assert.equal(out.reason, 'disabled');
  assert.match(out.error, /turned off/);
  assert.equal(ls.sends.length, 0, 'nothing reached the app');
  assert.equal(fs.existsSync(path.join(home, 'state', 'session-deliveries', CID, n + '.json')), false, 'no pending record is left behind');
  // switched on again, the same message goes out
  assert.equal((await sessions.sendSession(CID, { text: 'This must not be sent', nonce: n })).ok, true);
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

test('image bytes are checked at the send boundary: oversized, unsupported, mislabelled and empty images never go out', async t => {
  const ls = await withLs(t); ls.set(CID);
  const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
  for (const [name, im] of [['oversized', { mimeType: 'image/png', data: big }], ['not an image', { mimeType: 'image/png', data: Buffer.from('this is not an image at all') }],
    ['label does not match the bytes', { mimeType: 'image/jpeg', data: PNG }], ['empty', { mimeType: 'image/png', data: Buffer.alloc(0) }], ['text as data', { mimeType: 'image/png', data: 'abc' }], ['svg', { mimeType: 'image/svg+xml', data: Buffer.from('<svg/>') }]]) {
    assert.deepEqual(await send.sendText(CID, { text: 'Look at this', images: [im], nonce: nonce() }), { ok: false, reason: 'bad_request' }, name);
  }
  assert.equal(ls.sends.length, 0);
  assert.ok(!ls.requests.includes('GetAllCascadeTrajectories'), 'refused before anything was asked');
});

test('the session path sends the bytes it verified: same-size substituted content is refused with no request', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const up = sessions.uploadSessionImage(CID2, { name: 'demo.png', data: 'data:image/png;base64,' + PNG.toString('base64') });
  const file = path.join(home, 'state', 'session-images', up.id + '.png');
  const swapped = Buffer.from(PNG); swapped[swapped.length - 1] ^= 0x55; // same size, still a PNG header, different content
  fs.writeFileSync(file, swapped, { mode: 0o600 });
  const out = await sessions.sendSession(CID2, { text: 'What is this?', nonce: nonce(), images: [up.id] });
  assert.equal(out.ok, false); assert.equal(out.status, 400); assert.match(out.error, /Choose PNG, JPEG, WebP or GIF/);
  assert.equal(ls.sends.length, 0);
  // an oversized file under the same name fails the same way
  fs.writeFileSync(file, Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), { mode: 0o600 });
  assert.equal((await sessions.sendSession(CID2, { text: 'What is this?', nonce: nonce(), images: [up.id] })).status, 400);
  assert.equal(ls.sends.length, 0);
});

test('image-only message: delivered only with the attachment on the step; completed through the live steps', async t => {
  const ls = await withLs(t); ls.set(CID);
  conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  const up = sessions.uploadSessionImage(CID, { name: 'demo.png', data: 'data:image/png;base64,' + PNG.toString('base64') });
  const n = nonce();
  const out = await sessions.sendSession(CID, { text: '', nonce: n, images: [up.id] });
  assert.equal(out.ok, true, JSON.stringify(out));
  const sentAt = readDelivery(CID, n).sentAt;
  // an empty user step without an attachment (anything else the user did) is not our receipt
  ls.steps.set(CID, liveSteps('', sentAt, { image: null, reply: true }));
  await sessions.refreshSession(CID, { waitForApp: false });
  assert.deepEqual(sessions.readSession(CID).deliveries.map(d => d.state), ['waiting_receipt']);
  send.clearLive();
  ls.steps.set(CID, liveSteps('', sentAt, { image: uploaded(CID), reply: true }));
  await sessions.refreshSession(CID, { waitForApp: false });
  assert.deepEqual(sessions.readSession(CID).deliveries.map(d => d.state), ['completed']);
});

test('a turn that ends in an error shows as failed with the excerpt in the label, and it sticks', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const n = nonce();
  assert.equal((await sessions.sendSession(CID3, { text: 'Please continue', nonce: n })).ok, true);
  const sentAt = readDelivery(CID3, n).sentAt;
  ls.steps.set(CID3, liveSteps('Please continue', sentAt, { reply: false, error: 'The demo quota is used up. Try again later.' }));
  await sessions.refreshSession(CID3, { waitForApp: false });
  let d = sessions.readSession(CID3).deliveries[0];
  assert.equal(d.state, 'failed'); assert.equal(d.detail, 'The demo quota is used up. Try again later.');
  assert.equal(d.label, 'Antigravity replied with an error: The demo quota is used up. Try again later.');
  assert.ok(!JSON.stringify(sessions.readSession(CID3)).includes('Bearer'));
  send.clearLive();
  d = sessions.readSession(CID3).deliveries[0];
  assert.equal(d.state, 'failed'); assert.match(d.label, /replied with an error/);
});

test('an uncertain send stays uncertain on the page until a receipt shows up', async t => {
  const ls = await withLs(t); ls.set(CID4);
  conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  ls.sendReply = () => ({ destroy: true });
  const n = nonce();
  const out = await sessions.sendSession(CID4, { text: 'Did this land?', nonce: n });
  assert.equal(out.uncertain, true);
  let d = sessions.readSession(CID4).deliveries[0];
  assert.equal(d.state, 'uncertain'); assert.doesNotMatch(d.label, /Sent to Antigravity/);
  // the words show up afterwards: now it is simply delivered
  appendStep(transcriptFile(CID4), step(9, 'USER_INPUT', { created_at: at(readDelivery(CID4, n).sentAt + 800), content: 'Did this land?' }));
  d = sessions.readSession(CID4).deliveries[0];
  assert.equal(d.state, 'working');
});

test('a conversation that turns busy right after the check: the app turns the send down, one request, no retry', async t => {
  const ls = await withLs(t); ls.set(CID);
  ls.sendReply = () => { ls.set(CID, 'CASCADE_RUN_STATUS_RUNNING'); return { status: 409, body: '{"code":"failed_precondition"}' }; };
  const n = nonce();
  const r = await send.sendText(CID, { text: 'Just as it started', nonce: n });
  assert.deepEqual([r.ok, r.reason, Boolean(r.uncertain)], [false, 'rpc_failed', false]);
  assert.equal(ls.sends.length, 1);
  // a plain resubmit now meets a busy conversation at the check: still one request in total
  assert.equal((await send.sendText(CID, { text: 'Just as it started', nonce: n })).reason, 'busy');
  assert.equal(ls.sends.length, 1);
});

test('retries of a failed nonce are exclusive claims across processes: a claimed attempt is never sent twice', async t => {
  const ls = await withLs(t); ls.set(CID);
  ls.sendReply = () => ({ status: 400 });
  const n = nonce();
  assert.equal((await send.sendText(CID, { text: 'Retry me', nonce: n })).reason, 'rpc_failed');
  assert.equal(ls.sends.length, 1);
  // another process (here: a file it created) already claimed the second attempt: it is sending, so this answer is uncertain
  const dir = path.join(home, 'state', 'session-deliveries', CID);
  fs.writeFileSync(path.join(dir, `${n}.attempt-2`), '');
  ls.sendReply = () => ({ status: 200, body: '{}' });
  assert.deepEqual(await send.sendText(CID, { text: 'Retry me', nonce: n }), { ok: false, reason: 'busy', uncertain: true });
  assert.equal(ls.sends.length, 1);
  // the first claim works the same way
  const fresh = nonce();
  fs.writeFileSync(path.join(dir, `${fresh}.attempt-1`), '');
  assert.deepEqual(await send.sendText(CID, { text: 'First try', nonce: fresh }), { ok: false, reason: 'busy', uncertain: true });
  assert.equal(ls.sends.length, 1);
  // and a real retry takes the next attempt number
  const n2 = nonce(); ls.sendReply = () => ({ status: 400 });
  await send.sendText(CID, { text: 'Retry me', nonce: n2 });
  ls.sendReply = () => ({ status: 200, body: '{}' });
  assert.equal((await send.sendText(CID, { text: 'Retry me', nonce: n2 })).ok, true);
  assert.equal(readDelivery(CID, n2).attempt, 2);
  assert.ok(fs.existsSync(path.join(dir, `${n2}.attempt-2`)));
});

test('a claimed receipt step stays claimed across polls: two identical sends, one step, exactly one completes', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const a = nonce(), b = nonce(), text = 'Same words, sent twice';
  assert.equal((await sessions.sendSession(CID2, { text, nonce: a })).ok, true);
  await sleep(5);
  assert.equal((await sessions.sendSession(CID2, { text, nonce: b })).ok, true);
  ls.steps.set(CID2, liveSteps(text, readDelivery(CID2, b).sentAt, { index: 5 }));
  const seen = [];
  send.clearLive(); // (sending the second one had already asked the app, before there was a step)
  for (let i = 0; i < 4; i++) {
    if (i === 2) send.clearLive(); // a later reader with nothing cached
    await sessions.refreshSession(CID2, { waitForApp: false });
    seen.push(sessions.readSession(CID2).deliveries.map(d => d.state));
  }
  assert.deepEqual(seen, new Array(4).fill(['completed', 'waiting_receipt']));
  assert.deepEqual(Object.entries(claimsOf(CID2)).map(([i, e]) => [i, e.nonce]), [['5', a]], 'one owner, written in the claims file');
});

test('receipt rows say when they are final and which step is theirs: settled with its claimed step, provisional states are not final', async t => {
  const ls = await withLs(t); ls.set(CID);
  let file = conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  const n = nonce(), text = 'Please list the open points';
  assert.equal((await sessions.sendSession(CID, { text, nonce: n })).ok, true);
  let d = sessions.readSession(CID).deliveries[0];
  assert.deepEqual([d.state, d.final, 'step' in d], ['waiting_receipt', false, false]);
  const sentAt = readDelivery(CID, n).sentAt;
  ls.steps.set(CID, liveSteps(text, sentAt, { index: 7 }));
  await sessions.refreshSession(CID, { waitForApp: false });
  d = sessions.readSession(CID).deliveries[0];
  assert.deepEqual([d.state, d.final, d.step], ['completed', true, 7]);
  assert.equal(claimsOf(CID)['7'].nonce, n);
  // the receipt view carries the same row, with the transcript's messages once it completed
  const receipt = await sessions.refreshSession(CID, { waitForApp: false, compact: true, receipt: n });
  assert.deepEqual(receipt.deliveries.map(x => [x.nonce, x.state, x.final, x.step]), [[n, 'completed', true, 7]]);
  assert.ok(Array.isArray(receipt.messages));
  const status = await sessions.refreshSession(CID, { waitForApp: false, compact: true });
  assert.equal(status.deliveries, undefined); assert.equal(status.messages, undefined);

  // an interruption seen in the transcript alone may still change: not final, and no step (nothing was claimed)
  file = conversation(CID);
  const m = nonce(), asked = 'Please check the totals';
  assert.equal((await sessions.sendSession(CID, { text: asked, nonce: m })).ok, true);
  const askedAt = readDelivery(CID, m).sentAt;
  clearDaemon(); send.clearLive();
  appendStep(file, step(7, 'USER_INPUT', { created_at: at(askedAt + 1000), content: asked }));
  appendStep(file, step(8, 'USER_INPUT', { created_at: at(askedAt + 2000), content: 'Something else entirely' }));
  d = sessions.readSession(CID).deliveries[0];
  assert.deepEqual([d.state, d.final, 'step' in d], ['interrupted', false, false]);
  assert.equal(statusOf(CID, m), null, 'nothing was kept as the last word');
});

test('a completed receipt resting on an unreadable claims file is not final and has no step', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const n = nonce(), text = 'Please draft the reply';
  assert.equal((await sessions.sendSession(CID2, { text, nonce: n })).ok, true);
  fs.writeFileSync(path.join(deliveriesOf(CID2), 'claims.json'), '{ not json');
  ls.steps.set(CID2, liveSteps(text, readDelivery(CID2, n).sentAt, { index: 7 }));
  await sessions.refreshSession(CID2, { waitForApp: false });
  const d = sessions.readSession(CID2).deliveries[0];
  assert.deepEqual([d.state, d.final, 'step' in d], ['completed', false, false]);
  assert.equal(statusOf(CID2, n), null);
});

test('a pinned send to Antigravity: a wrong agent, project or channel sends nothing and records nothing; a match says so', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const project = sessions.readSession(CID3).project;
  const pin = { agent: 'antigravity', project, transport: 'antigravity-rpc' };
  for (const expect of [{ ...pin, project: 'another-project' }, { ...pin, agent: 'codex' }, { ...pin, transport: 'tmux' }]) {
    const n = nonce();
    const out = await sessions.sendSession(CID3, { text: 'Pinned elsewhere', nonce: n, expect });
    assert.deepEqual([out.ok, out.status, out.code, out.uncertain], [false, 409, 'expect_mismatch', undefined], JSON.stringify(expect));
    assert.equal(fs.existsSync(deliveryFile(CID3, n)), false);
  }
  assert.equal(ls.sends.length, 0, 'no request reached the app');
  assert.deepEqual(sessions.readSession(CID3).deliveries, []);
  const out = await sessions.sendSession(CID3, { text: 'Pinned here', nonce: nonce(), expect: pin });
  assert.deepEqual([out.ok, out.status, out.expected, out.transport], [true, 202, true, 'antigravity-rpc']);
  assert.equal(ls.sends.length, 1);
});

test('the reply of a settled completion is found by its step: a later local turn (filtered from the viewer) never lends its reply', async t => {
  const ls = await withLs(t); ls.set(CID4);
  const file = conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const n = nonce(), text = 'Please name the three colours';
  assert.equal((await sessions.sendSession(CID4, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID4, n).sentAt;
  // the app's own list: our message at 7, its reply at 8, then a local input at 9 (one the viewer filters out) with its own reply at 10
  const local = { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 1500), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 9 } }, userInput: { items: [{ text: '<environment_context>local only</environment_context>' }] } };
  const localReply = { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 1800), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 10 } } };
  ls.steps.set(CID4, [...liveSteps(text, sentAt, { index: 7 }), local, localReply]);
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.deepEqual(statusOf(CID4, n), { state: 'completed', replyStep: 8 });
  let d = sessions.readSession(CID4).deliveries[0];
  assert.deepEqual([d.state, d.final, d.step, 'reply' in d], ['completed', true, 7, false], 'no reply while the transcript lacks its step');
  // the transcript catches up, including the local turn; the reply is step 8's, never the later local one
  appendStep(file, step(7, 'USER_INPUT', { created_at: at(sentAt + 400), content: text }));
  appendStep(file, step(8, 'PLANNER_RESPONSE', { created_at: at(sentAt + 900), content: 'Red, green and blue.' }));
  appendStep(file, step(9, 'USER_INPUT', { created_at: at(sentAt + 1500), content: '<environment_context>local only</environment_context>' }));
  appendStep(file, step(10, 'PLANNER_RESPONSE', { created_at: at(sentAt + 1800), content: 'A local-only answer.' }));
  d = sessions.readSession(CID4).deliveries[0];
  assert.equal(d.reply, 'Red, green and blue.');
  const receipt = await sessions.refreshSession(CID4, { waitForApp: false, compact: true, receipt: n });
  assert.equal(receipt.deliveries[0].reply, 'Red, green and blue.');
  // a newer record of the same step wins, and its text is redacted as the viewer redacts it
  appendStep(file, step(8, 'PLANNER_RESPONSE', { created_at: at(sentAt + 950), content: 'The key is AKIAFAKEFAKEFAKE1234.' }));
  d = sessions.readSession(CID4).deliveries[0];
  assert.equal(d.reply, 'Message hidden because it may contain a secret.');
});

test('a settled reply is shown only while the transcript still proves it: rewrites, superseded steps and unfinished replies are left out', async t => {
  const ls = await withLs(t); ls.set(CID3);
  const file = conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const n = nonce(), text = 'Please list the planets';
  assert.equal((await sessions.sendSession(CID3, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID3, n).sentAt;
  ls.steps.set(CID3, liveSteps(text, sentAt, { index: 7 }));
  await sessions.refreshSession(CID3, { waitForApp: false });
  assert.deepEqual(statusOf(CID3, n), { state: 'completed', replyStep: 8 });
  const reply = () => sessions.readSession(CID3).deliveries[0].reply;
  const transcript = rows => fs.writeFileSync(file, rows.map(x => JSON.stringify(x)).join('\n') + '\n');
  const ours = step(7, 'USER_INPUT', { created_at: at(sentAt + 400), content: text });
  const answer = (content, extra = {}) => step(8, 'PLANNER_RESPONSE', { created_at: at(sentAt + 900), content, ...extra });
  // the proven case
  transcript([ours, answer('Mercury, Venus, Earth.')]);
  assert.equal(reply(), 'Mercury, Venus, Earth.');
  // an unfinished reply (still RUNNING) is not shown, its partial text included
  transcript([ours, answer('Mercury, Ven', { status: 'RUNNING' })]);
  assert.equal(reply(), undefined);
  // a newer user input at the reply's step supersedes the reply
  transcript([ours, answer('Mercury, Venus, Earth.'), step(8, 'USER_INPUT', { created_at: at(sentAt + 950), content: 'Something else' })]);
  assert.equal(reply(), undefined);
  // the conversation was rewritten: other words at our step, and another answer at the same reply step
  transcript([step(7, 'USER_INPUT', { created_at: at(sentAt + 400), content: 'A local question' }), answer('A local-only answer.')]);
  assert.equal(reply(), undefined);
  // rolled back to our step and the same words sent again: same text, another time, so not our message
  transcript([step(7, 'USER_INPUT', { created_at: at(sentAt + 7000), content: text }), answer('A reply to the resent words.')]);
  assert.equal(reply(), undefined);
  // the claim's time is the app's own (milliseconds) and the transcript's whole seconds: the same second is ours
  transcript([step(7, 'USER_INPUT', { created_at: at(Math.floor((sentAt + 400) / 1000) * 1000), content: text }), answer('Mercury, Venus, Earth.')]);
  assert.equal(reply(), 'Mercury, Venus, Earth.');
  // a later reply in the same turn (before the next user input, or the end): the saved step is not the turn's last reply
  transcript([ours, answer('Mercury, Venus, Earth.'), step(9, 'PLANNER_RESPONSE', { created_at: at(sentAt + 990), content: 'And Mars.' })]);
  assert.equal(reply(), undefined);
  transcript([ours, answer('Mercury, Venus, Earth.'), step(9, 'USER_INPUT', { created_at: at(sentAt + 990), content: 'Thanks' }), step(10, 'PLANNER_RESPONSE', { created_at: at(sentAt + 995), content: 'You are welcome.' })]);
  assert.equal(reply(), 'Mercury, Venus, Earth.', 'a reply after the next user input belongs to the next turn');
  // any user input between the two, even one the viewer filters out, breaks the proof
  const between = step(8, 'USER_INPUT', { created_at: at(sentAt + 500), content: '<environment_context>local</environment_context>' });
  fs.writeFileSync(file, '');
  transcript([ours, between, { ...answer('Mercury, Venus, Earth.'), step_index: 9 }]);
  const saved = statusOf(CID3, n);
  fs.writeFileSync(path.join(deliveriesOf(CID3), n + '.status.json'), JSON.stringify({ ...saved, replyStep: 9 }));
  assert.equal(reply(), undefined);
});

test('a live user input whose content cannot be read still ends the turn: the next turn\'s reply is never ours', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const n = nonce(), text = 'Please wait for my next note';
  assert.equal((await sessions.sendSession(CID2, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID2, n).sentAt;
  const odd = { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 600), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 8 } } };
  const later = { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 900), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 9 } } };
  ls.steps.set(CID2, [liveSteps(text, sentAt, { index: 7, reply: false })[0], odd, later]);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const d = sessions.readSession(CID2).deliveries[0];
  assert.equal(d.state, 'interrupted', 'the unreadable input is a boundary, so this turn had no reply of its own');
  assert.equal(statusOf(CID2, n)?.replyStep, undefined);
});

test('a definite refusal reads final from its own record (nothing is written for it); a retry of the same nonce starts over', async t => {
  const ls = await withLs(t); ls.set(CID);
  conversation(CID);
  await sessions.refreshSession(CID, { waitForApp: false });
  ls.sendReply = () => ({ status: 400 });
  const n = nonce();
  const out = await sessions.sendSession(CID, { text: 'Refused by the app', nonce: n });
  assert.deepEqual([out.ok, out.status, out.reason], [false, 409, 'rpc_failed']);
  assert.equal(statusOf(CID, n), null, 'no status is written for a refusal');
  assert.equal(readDelivery(CID, n).outcome, 'failed');
  let d = sessions.readSession(CID).deliveries[0];
  assert.deepEqual([d.state, d.final], ['failed', true]);
  ls.sendReply = () => ({ status: 200, body: '{}' });
  assert.equal((await sessions.sendSession(CID, { text: 'Refused by the app', nonce: n })).ok, true);
  assert.equal(readDelivery(CID, n).attempt, 2);
  d = sessions.readSession(CID).deliveries[0];
  assert.deepEqual([d.state, d.final], ['waiting_receipt', false]);
});

test('a pinned send to Antigravity checks the conversation as it is at the last moment, after every other refusal', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const project = sessions.readSession(CID2).project;
  const pin = { agent: 'antigravity', project, transport: 'antigravity-rpc' };
  const hook = path.join(home, 'state', 'agents', CID2 + '.json');
  const moved = path.join(root, 'work', 'moved');
  fs.mkdirSync(moved, { recursive: true });
  const original = fs.readFileSync(hook, 'utf8');
  // the conversation moves to another workspace while the app is being asked whether it is idle
  ls.onList = () => fs.writeFileSync(hook, JSON.stringify({ ...JSON.parse(original), workspace: moved }));
  let n = nonce();
  let out;
  try { out = await sessions.sendSession(CID2, { text: 'Pinned while moving', nonce: n, expect: pin }); }
  finally { ls.onList = null; fs.writeFileSync(hook, original); }
  assert.deepEqual([out.ok, out.status, out.code], [false, 409, 'expect_mismatch'], JSON.stringify(out));
  assert.equal(ls.sends.length, 0);
  assert.equal(fs.existsSync(deliveryFile(CID2, n)), false);
  // other refusals come first: a busy conversation is reported as busy, one the app does not list as missing, revoked messaging as revoked
  const wrong = { ...pin, project: 'another-project' };
  ls.set(CID2, 'CASCADE_RUN_STATUS_RUNNING');
  assert.equal((await sessions.sendSession(CID2, { text: 'Too early', nonce: nonce(), expect: wrong })).reason, 'busy');
  ls.set(CID2);
  const cfg = path.join(home, 'config.json');
  ls.onList = () => fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  try { out = await sessions.sendSession(CID2, { text: 'Revoked', nonce: nonce(), expect: wrong }); }
  finally { ls.onList = null; fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: true } })); }
  assert.equal(out.status, 403);
  ls.convs.delete(CID2);
  try { out = await sessions.sendSession(CID2, { text: 'Gone', nonce: nonce(), expect: wrong }); }
  finally { ls.set(CID2); }
  assert.equal(out.reason, 'missing');
  assert.equal(ls.sends.length, 0);
  // replays: answered as pinned only under the pin it was stored with, and while that pin holds
  n = nonce();
  assert.equal((await sessions.sendSession(CID2, { text: 'Pinned and kept', nonce: n, expect: pin })).expected, true);
  assert.equal((await sessions.sendSession(CID2, { text: 'Pinned and kept', nonce: n, expect: pin })).expected, true);
  const replayed = await sessions.sendSession(CID2, { text: 'Pinned and kept', nonce: n, expect: wrong });
  assert.deepEqual([replayed.code, replayed.uncertain], ['expect_mismatch', true], 'the stored message went out');
  const plain = await sessions.sendSession(CID2, { text: 'Pinned and kept', nonce: n });
  assert.deepEqual([plain.ok, plain.expected], [true, undefined]);
  ls.sendReply = () => ({ status: 200, body: '{}' });
  const loose = nonce();
  assert.equal((await sessions.sendSession(CID2, { text: 'Stored unpinned', nonce: loose })).ok, true);
  assert.equal((await sessions.sendSession(CID2, { text: 'Stored unpinned', nonce: loose, expect: pin })).code, 'expect_mismatch');
  assert.equal(ls.sends.length, 2);
  // concurrent submits of one nonce under two pins: one request at most, never both answered as pinned, and a refusal that met
  // the other submit of this nonce says it may have gone out
  const both = nonce();
  const outs = await Promise.all([pin, wrong].map(expect => sessions.sendSession(CID2, { text: 'Raced', nonce: both, expect })));
  assert.ok(ls.sends.length <= 3);
  assert.ok(outs.filter(o => o.expected).length <= 1, JSON.stringify(outs));
  assert.equal(outs[1].expected, undefined);
  // which of the two is checked first is up to the machine (a refusal checked before the other submit stored anything truthfully says
  // nothing was sent by it). When the refusal does meet the other submit, already claimed and on its way, it says it may have gone out:
  const met = nonce(), before = ls.sends.length;
  let release, onWay;
  const sending = new Promise(r => { release = r; }), onItsWay = new Promise(r => { onWay = r; });
  ls.sendReply = () => { onWay(); return sending.then(() => ({ status: 200, body: '{}' })); };
  const first = sessions.sendSession(CID2, { text: 'Met', nonce: met, expect: pin });
  await onItsWay;
  const second = await sessions.sendSession(CID2, { text: 'Met', nonce: met, expect: wrong });
  release();
  const firstOut = await first;
  ls.sendReply = () => ({ status: 200, body: '{}' });
  assert.deepEqual([firstOut.ok, firstOut.expected], [true, true], JSON.stringify(firstOut));
  assert.deepEqual([second.ok, second.expected, second.uncertain], [false, undefined, true], JSON.stringify(second));
  assert.equal(ls.sends.length, before + 1, 'one request for the two submits');
  // the same nonce submitted twice at once, unpinned: the second is refused as busy and uncertain (the first is sending it)
  const twice = nonce();
  ls.sendReply = () => ({ status: 200, body: '{}' });
  const pair = await Promise.all([0, 1].map(() => send.sendText(CID2, { text: 'Twice at once', nonce: twice })));
  const refused = pair.find(o => !o.ok);
  if (refused) assert.deepEqual([refused.reason, refused.uncertain], ['busy', true], JSON.stringify(pair));
  // a nonce that is not a string is refused at the boundary
  assert.equal((await sessions.sendSession(CID2, { text: 'Array nonce', nonce: [nonce()] })).status, 400);
});

test('a receipt poll settles the delivery it asks about even when ten newer ones are pending', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const now = Date.now(), text = 'The oldest question';
  const oldest = { nonce: nonce(), text, sentAt: now - 60_000, baseStep: 5 };
  writeRecord(CID3, oldest);
  for (let i = 0; i < 10; i++) writeRecord(CID3, { nonce: nonce(), text: 'A newer question ' + i, sentAt: now - 50_000 + i, baseStep: 5 });
  ls.steps.set(CID3, liveSteps(text, oldest.sentAt, { index: 5 }));
  send.clearLive();
  const receipt = await sessions.refreshSession(CID3, { waitForApp: false, compact: true, receipt: oldest.nonce });
  assert.deepEqual(receipt.deliveries.map(d => [d.nonce, d.state, d.final, d.step]), [[oldest.nonce, 'completed', true, 5]]);
  assert.equal(statusOf(CID3, oldest.nonce).state, 'completed');
});

test('R4 image evidence from the app: an image type whose uri (or path) is a real uploaded_media_ file in this conversation\'s upload folder, counted exactly', async () => {
  resetDeliveries(CID3);
  const NOW = Date.now(), one = { text: '', imageCount: 1, sentAt: NOW - 10_000 }, two = { text: 'Two pictures', imageCount: 2, sentAt: NOW - 10_000 };
  const live = { idle: false, consistent: true, from: 0 };
  const steps = (media, words) => agySession.stepsFromRpc([{ type: 'CORTEX_STEP_TYPE_USER_INPUT', metadata: { createdAt: at(NOW - 9_000), sourceTrajectoryStepInfo: { stepIndex: 5 } }, userInput: { items: [{ text: words }], media } }], 0, CID3);
  const state = (media, row = one) => receipts.resolveDeliveries([row], steps(media, row.text), live, NOW, {})[0].state;
  const folder = path.join(data, 'brain', CID3, '.user_uploaded');
  const png1 = uploaded(CID3, 1), png2 = uploaded(CID3, 2), jpg = uploaded(CID3, 3, 'jpg'), webp = uploaded(CID3, 4, 'webp'), gif = uploaded(CID3, 5, 'gif');
  const im = (uri, mimeType = 'image/png') => ({ mimeType, uri });
  // the count must equal the number of images sent
  assert.equal(state([im(png1)], two), 'waiting_receipt', 'two images, one attachment');
  assert.equal(state([im(png1), {}], two), 'waiting_receipt', 'an empty object is nothing');
  assert.equal(state([im(png1), { mimeType: 'image/png' }], two), 'waiting_receipt', 'no uri');
  assert.equal(state([im(png1), im(png1)], two), 'waiting_receipt', 'the same file twice is one attachment');
  assert.equal(state([im(png1), im(png2)], two), 'working');
  assert.equal(state([im(png1), im(png2), im(jpg, 'image/jpeg')], two), 'waiting_receipt', 'more than we sent is not ours');
  assert.equal(state([im(png1)], { text: 'Just words', sentAt: NOW - 10_000 }), 'waiting_receipt', 'a text-only message has no attachment');
  // the type and the file
  for (const [uri, type] of [[png1, 'image/png'], [jpg, 'image/jpeg'], [webp, 'image/webp'], [gif, 'image/gif']]) assert.equal(state([im(uri, type)]), 'working', type);
  assert.equal(state([{ mimeType: 'image/png', path: path.join(folder, 'uploaded_media_1.png') }]), 'working', 'a plain path works like a uri');
  fs.writeFileSync(path.join(folder, 'uploaded_media_1.png.txt'), PNG);
  fs.writeFileSync(path.join(data, 'brain', CID3, 'uploaded_media_6.png'), PNG);
  const elsewhere = uploaded(CID4, 1);
  for (const [media, why] of [
    [im(png1, 'text/plain'), 'a text attachment'], [im(png1, 'image/svg+xml'), 'a type we never send'],
    [im('not a URI'), 'image/png with uri "not a URI"'], [im(pathToFileURL(path.join(folder, 'uploaded_media_1.png.txt')).href), 'uploaded_media_1.png.txt'],
    [im(png1, 'image/jpeg'), 'the extension disagrees with the type'], [im(jpg, 'image/png'), 'and the other way round'],
    [im(pathToFileURL(path.join(folder, 'uploaded_media_99.png')).href), 'no such file'], [im(elsewhere), 'another conversation\'s upload'],
    [im(pathToFileURL(path.join(data, 'brain', CID3, 'uploaded_media_6.png')).href), 'not in the upload folder'],
    [im('file:///Users/example/uploaded_media_1.png'), 'some other folder'], [im(pathToFileURL(path.join(folder, 'other_1.png')).href), 'another name'],
  ]) assert.equal(state([media]), 'waiting_receipt', why);
});

test('sendText works on private copies of the images: changing the caller\'s buffer while the app is asked changes nothing that goes out', async t => {
  const ls = await withLs(t); ls.set(CID);
  const buf = Buffer.from(PNG);
  ls.onList = () => buf.fill(0);
  const r = await send.sendText(CID, { text: 'Is this still the picture?', images: [{ mimeType: 'image/png', data: buf }], nonce: nonce() });
  assert.equal(r.ok, true);
  assert.equal(ls.sends[0].media[0].inlineData, PNG.toString('base64'));
  assert.ok(buf.every(b => b === 0), 'the caller\'s buffer really was changed');
});

test('an error while the conversation is still running is shown but not final; an error followed by a reply completes', async t => {
  const ls = await withLs(t), sentAt = Date.now() - 5_000, d = { nonce: nonce(), text: 'Please continue', sentAt };
  ls.set(CID3, 'CASCADE_RUN_STATUS_RUNNING'); resetDeliveries(CID3); writeRecord(CID3, d);
  ls.steps.set(CID3, liveSteps(d.text, sentAt, { reply: false, error: 'Temporary problem, retrying.' }));
  await send.refreshLive(CID3, { maxAgeMs: 0 });
  const entry = { nonce: d.nonce, createdAt: at(sentAt + 400), textHash: receipts.textHash('Please continue'), imageCount: 0, sentAt };
  // nobody owns step 5 yet: it is shown with the claim it would make, and nothing is final before that claim is written
  assert.deepEqual(send.deliveryStates(CID3, [d]), [{ state: 'working', detail: 'Temporary problem, retrying.', final: false, claim: { index: 5, entry } }]);
  await send.settleReceipts(CID3, [d]);
  assert.deepEqual(claimsOf(CID3), { 5: entry });
  ls.set(CID3); // idle now with the error as the last thing of the turn
  await send.refreshLive(CID3, { maxAgeMs: 0 });
  assert.deepEqual(send.deliveryStates(CID3, [d]).map(x => [x.state, x.detail, x.final]), [['failed', 'Temporary problem, retrying.', true]]);
  // the app tried again and answered: the last step of the turn is a reply
  const steps = liveSteps(d.text, sentAt, { reply: false, error: 'Temporary problem, retrying.' });
  steps.push({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', metadata: { createdAt: at(sentAt + 2000), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 7 } } });
  ls.steps.set(CID3, steps);
  await send.refreshLive(CID3, { maxAgeMs: 0 });
  assert.deepEqual(send.deliveryStates(CID3, [d]).map(x => [x.state, x.final]), [['completed', true]]);
});

test('an interruption seen only in the transcript is provisional: the app\'s error between the two messages makes it failed for good', async t => {
  const ls = await withLs(t); ls.set(CID4);
  const file = conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const n = nonce(), text = 'Please try the second option';
  assert.equal((await sessions.sendSession(CID4, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID4, n).sentAt;
  appendStep(file, step(5, 'USER_INPUT', { created_at: at(sentAt + 500), content: text }));
  appendStep(file, step(7, 'USER_INPUT', { created_at: at(sentAt + 3000), content: 'Never mind' }));
  clearDaemon(); send.clearLive(); // the app cannot be asked now
  assert.deepEqual(sessions.readSession(CID4).deliveries.map(d => d.state), ['interrupted']);
  assert.ok(!fs.existsSync(path.join(home, 'state', 'session-deliveries', CID4, n + '.status.json')), 'not kept as the last word');
  // the app answers again: its steps have the error that ended the turn
  writeHub(ls.port);
  ls.steps.set(CID4, [...liveSteps(text, sentAt, { reply: false, error: 'The demo quota is used up.', index: 5 }), liveSteps('Never mind', sentAt + 2500, { reply: false, index: 7 })[0]]);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const d = sessions.readSession(CID4).deliveries[0];
  assert.deepEqual([d.state, d.detail], ['failed', 'The demo quota is used up.']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'state', 'session-deliveries', CID4, n + '.status.json'), 'utf8')).state, 'failed');
});

test('a snapshot whose steps are behind the status is read again before anything is final', async t => {
  const ls = await withLs(t), sentAt = Date.now() - 5_000, d = { nonce: nonce(), text: 'Did that work?', sentAt, baseStep: 5 };
  ls.set(CID3); resetDeliveries(CID3); writeRecord(CID3, d);
  const full = liveSteps(d.text, sentAt, { reply: true, error: 'The demo quota is used up.' }); // user 5, reply 6, error 7: the app has 8 steps
  ls.steps.set(CID3, full);
  // the first read comes back with two steps while the status already counts three
  let calls = 0;
  ls.stepsOverride = () => (++calls === 1 ? full.slice(0, 2) : undefined);
  ls.stepRequests.length = 0;
  await send.refreshLive(CID3, { maxAgeMs: 0, fromStep: 5 });
  assert.equal(ls.stepRequests.length, 2, 'the steps were read again');
  await send.settleReceipts(CID3, [d]);
  assert.deepEqual(send.deliveryStates(CID3, [d]).map(x => [x.state, x.detail, x.final]), [['failed', 'The demo quota is used up.', true]]);
  // steps that never line up with the status: receipts still work, but nothing is final
  send.clearLive(); ls.stepsOverride = () => full.slice(0, 2); ls.stepRequests.length = 0;
  await send.refreshLive(CID3, { maxAgeMs: 0, fromStep: 5 });
  assert.equal(ls.stepRequests.length, 3, 'three tries, then it stops');
  assert.deepEqual(send.deliveryStates(CID3, [d]).map(x => [x.state, x.final]), [['working', false]]);
});

test('an error excerpt is redacted before it is kept or sent: the API and the saved receipt never carry what clean() would strip', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const n = nonce(), secret = 'ghp_' + 'a1B2c3D4e5'.repeat(4);
  assert.equal((await sessions.sendSession(CID3, { text: 'Please continue', nonce: n })).ok, true);
  ls.steps.set(CID3, liveSteps('Please continue', readDelivery(CID3, n).sentAt, { reply: false, error: 'Your token ' + secret + ' was refused.' }));
  await sessions.refreshSession(CID3, { waitForApp: false });
  for (const view of [sessions.readSession(CID3), sessions.listSessions('test')]) {
    const json = JSON.stringify(view);
    assert.ok(!json.includes(secret) && !json.includes('a1B2c3D4e5'), 'API output');
  }
  const d = sessions.readSession(CID3).deliveries[0];
  assert.equal(d.state, 'failed'); assert.equal(d.detail, 'Message hidden because it may contain a secret.');
  assert.ok(!fs.readFileSync(path.join(home, 'state', 'session-deliveries', CID3, n + '.status.json'), 'utf8').includes(secret));
});

test('a step stays taken for good: an earlier identical delivery pushed out of the last ten still blocks it', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const a = nonce(), b = nonce(), text = 'The very same words';
  assert.equal((await sessions.sendSession(CID2, { text, nonce: a })).ok, true);
  await sleep(5);
  assert.equal((await sessions.sendSession(CID2, { text, nonce: b })).ok, true);
  ls.steps.set(CID2, liveSteps(text, readDelivery(CID2, b).sentAt, { index: 5 }));
  send.clearLive();
  await sessions.refreshSession(CID2, { waitForApp: false });
  assert.deepEqual(sessions.readSession(CID2).deliveries.map(d => d.state), ['completed', 'waiting_receipt']);
  // nine more deliveries: the first one is now beyond the last ten that are listed
  for (let i = 0; i < 9; i++) { await sleep(2); assert.equal((await sessions.sendSession(CID2, { text: 'Other words number ' + i, nonce: nonce() })).ok, true); }
  send.clearLive();
  await sessions.refreshSession(CID2, { waitForApp: false });
  const listed = sessions.readSession(CID2).deliveries;
  assert.equal(listed.length, 10);
  assert.ok(!listed.some(d => d.text === text && d.state === 'completed'), 'the first one is out of the list');
  assert.equal(listed.find(d => d.text === text).state, 'waiting_receipt', 'the second identical one cannot take the step');
});

test('R4 image evidence from the transcript: only a path of the uploaded shape in this conversation\'s upload folder counts', () => {
  send.clearLive(); resetDeliveries(CID3);
  const NOW = Date.now(), d = { text: '', imageCount: 1, sentAt: NOW - 10_000 };
  const folder = path.join(data, 'brain', CID3, '.user_uploaded');
  uploaded(CID3, 1765533605000); uploaded(CID4, 1765533605000);
  fs.writeFileSync(path.join(folder, 'uploaded_media_1.png.txt'), PNG);
  const marks = m => [user(5, '<ADDITIONAL_METADATA>\n' + m + '\n</ADDITIONAL_METADATA>', NOW - 9_000)];
  assert.deepEqual(states(CID3, [d], marks('Uploaded: ' + path.join(folder, 'uploaded_media_1765533605000.png'))), ['working']);
  assert.deepEqual(states(CID3, [d], marks(pathToFileURL(path.join(folder, 'uploaded_media_1765533605000.png')).href)), ['working'], 'as a file: URI');
  for (const [m, why] of [
    ['uploaded_media_ and uploaded_media_1765533605000', 'bare markers'], ['uploaded_media_1765533605000.png', 'a name without its folder'],
    [path.join(folder, 'uploaded_media_1.png.txt'), 'uploaded_media_1.png.txt'], [path.join(folder, 'uploaded_media_1765533605000.txt'), 'not an image name'],
    [path.join(data, 'brain', CID4, '.user_uploaded', 'uploaded_media_1765533605000.png'), 'another conversation'],
    [path.join(folder, 'uploaded_media_999.png'), 'no such file'], ['/Users/example/.user_uploaded/uploaded_media_1765533605000.jpg', 'another folder'],
  ]) assert.deepEqual(states(CID3, [d], marks(m)), ['waiting_receipt'], why);
});

test('steps that never line up with the status finalise nothing, not even an interruption; the next consistent reading does', async t => {
  const ls = await withLs(t); ls.set(CID4);
  conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const n = nonce(), text = 'Please try the third option';
  assert.equal((await sessions.sendSession(CID4, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID4, n).sentAt;
  // our message and a later one, no reply between them; but the status counts one more step than was read, every time
  ls.steps.set(CID4, [...liveSteps(text, sentAt, { reply: false, index: 5 }), liveSteps('Never mind', sentAt + 2500, { reply: false, index: 6 })[0]]);
  ls.convs.get(CID4).stepCount = 8;
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.equal(sessions.readSession(CID4).deliveries[0].state, 'interrupted');
  assert.ok(!fs.existsSync(path.join(home, 'state', 'session-deliveries', CID4, n + '.status.json')), 'nothing final from an inconsistent picture');
  // the app's count now agrees with the steps
  delete ls.convs.get(CID4).stepCount;
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.equal(sessions.readSession(CID4).deliveries[0].state, 'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'state', 'session-deliveries', CID4, n + '.status.json'), 'utf8')).state, 'interrupted');
});

const REWRITTEN_TEXT = 'This conversation was rewritten in Antigravity, so this message cannot be confirmed.';

test('R3: a claimed turn rewritten 90 s later ends as final "uncertain"; the delivery releases its own claim and never matches again', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const n = nonce(), text = 'Please check the totals';
  assert.equal((await sessions.sendSession(CID3, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID3, n).sentAt;
  ls.steps.set(CID3, liveSteps(text, sentAt, { reply: false, index: 5 }));
  send.clearLive();
  await sessions.refreshSession(CID3, { waitForApp: false });
  assert.equal(sessions.readSession(CID3).deliveries[0].state, 'working');
  assert.deepEqual(claimsOf(CID3), { 5: { nonce: n, createdAt: at(sentAt + 400), textHash: receipts.textHash(text), imageCount: 0, sentAt } });
  // the same words at the same index 90 s later, with a reply and the conversation idle: not our step any more, and no rematch
  ls.steps.set(CID3, liveSteps(text, sentAt + 90_000, { index: 5 }));
  for (let i = 0; i < 3; i++) {
    if (i !== 1) send.clearLive();
    await sessions.refreshSession(CID3, { waitForApp: false });
    const d = sessions.readSession(CID3).deliveries[0];
    assert.deepEqual([d.state, d.detail, d.label], ['uncertain', REWRITTEN_TEXT, REWRITTEN_TEXT], 'poll ' + i);
  }
  assert.deepEqual(claimsOf(CID3), {}, 'its own claim is released');
  assert.deepEqual(statusOf(CID3, n), { state: 'uncertain', reason: 'rewritten' });
  // even the original step coming back cannot bring it back: the delivery is settled
  ls.steps.set(CID3, liveSteps(text, sentAt, { index: 5 }));
  send.clearLive();
  await sessions.refreshSession(CID3, { waitForApp: false });
  assert.equal(sessions.readSession(CID3).deliveries[0].state, 'uncertain');
  assert.deepEqual(claimsOf(CID3), {});
  // a claimed step that is gone from a consistent reading that covers it is a rewrite too (pure check)
  const entry = { nonce: 'send-nonce-gone-000001', createdAt: at(sentAt + 400), textHash: receipts.textHash(text), imageCount: 0, sentAt };
  const gone = receipts.resolveDeliveries([{ nonce: entry.nonce, text, sentAt }], [], { idle: true, consistent: true, from: 0 }, Date.now(), { 5: entry })[0];
  assert.deepEqual([gone.state, gone.reason, gone.final, gone.release], ['uncertain', 'rewritten', true, 5]);
  const unsure = receipts.resolveDeliveries([{ nonce: entry.nonce, text, sentAt }], [], { idle: false, consistent: false, from: 0 }, Date.now(), { 5: entry })[0];
  assert.deepEqual([unsure.state, unsure.final], ['working', false], 'an inconsistent reading proves nothing');
});

test('R2: no tolerance on the app\'s times: a receipt at sentAt + 400 ms rewritten to sentAt - 600 ms is not a receipt; sentAt - 1 ms never is', async t => {
  const ls = await withLs(t); ls.set(CID4);
  conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const n = nonce(), text = 'Is the total right?';
  assert.equal((await sessions.sendSession(CID4, { text, nonce: n })).ok, true);
  const rec = readDelivery(CID4, n), sentAt = rec.sentAt;
  assert.ok(Number.isSafeInteger(sentAt) && sentAt >= rec.createdAt, 'sentAt is recorded, taken after the record was made');
  ls.steps.set(CID4, liveSteps(text, sentAt, { reply: false })); // our words at sentAt + 400
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.equal(sessions.readSession(CID4).deliveries[0].state, 'working');
  // replaced by the same words at sentAt - 600, with a reply, idle: not a receipt (and the claim is not carried over to it)
  ls.steps.set(CID4, liveSteps(text, sentAt - 1000));
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.equal(sessions.readSession(CID4).deliveries[0].state, 'uncertain');
  assert.deepEqual(claimsOf(CID4), {});
  // judged afresh: 1 ms before sentAt is nothing, sentAt itself is a receipt (and not final before it is owned)
  const live = { idle: true, consistent: true, from: 0 }, row = { nonce: 'send-nonce-fresh-000001', text, sentAt };
  const judge = createdAt => receipts.resolveDeliveries([row], agySession.stepsFromRpc(liveSteps(text, createdAt - 400), 0, CID4), live, Date.now(), {})[0];
  assert.equal(judge(sentAt - 1).state, 'waiting_receipt');
  assert.equal(judge(sentAt - 600).state, 'waiting_receipt');
  assert.deepEqual([judge(sentAt).state, judge(sentAt).final], ['completed', false]);
  // microseconds: a step in the same millisecond as sentAt is not before it
  const micro = agySession.stepsFromRpc([{ ...liveSteps(text, sentAt)[0], metadata: { createdAt: new Date(sentAt).toISOString().replace('Z', '') + '999Z', sourceTrajectoryStepInfo: { stepIndex: 5 } } }], 0, CID4);
  assert.equal(receipts.resolveDeliveries([row], micro, { ...live, idle: false }, Date.now(), {})[0].state, 'working');
});

test('R1: a rewritten delivery cannot release another delivery\'s claim: A rewritten, B completed, identical C keeps waiting', async t => {
  const ls = await withLs(t); ls.set(CID2);
  conversation(CID2);
  await sessions.refreshSession(CID2, { waitForApp: false });
  const text = 'The same words three times', [a, b, c] = [nonce(), nonce(), nonce()];
  for (const n of [a, b, c]) { assert.equal((await sessions.sendSession(CID2, { text, nonce: n })).ok, true); await sleep(5); }
  const [sa, , sc] = [a, b, c].map(n => readDelivery(CID2, n).sentAt);
  assert.ok(sa < readDelivery(CID2, b).sentAt);
  const shown = () => sessions.readSession(CID2).deliveries.map(d => d.state);
  // step 5: the words exactly at A's send time, before B and C were sent: only A can take it
  ls.steps.set(CID2, liveSteps(text, sa - 400, { reply: false }));
  send.clearLive();
  await sessions.refreshSession(CID2, { waitForApp: false });
  assert.deepEqual(shown(), ['working', 'waiting_receipt', 'waiting_receipt']);
  assert.equal(claimsOf(CID2)[5].nonce, a);
  // the turn is rewritten: the same words at step 5, after all three sends, with a reply; the conversation is idle
  ls.steps.set(CID2, liveSteps(text, sc + 1000));
  const seen = [];
  for (let i = 0; i < 5; i++) {
    if (i !== 2) send.clearLive();
    await sessions.refreshSession(CID2, { waitForApp: false });
    seen.push(shown());
  }
  assert.deepEqual(seen, new Array(5).fill(['uncertain', 'completed', 'waiting_receipt']));
  assert.deepEqual(Object.entries(claimsOf(CID2)).map(([i, e]) => [i, e.nonce]), [['5', b]]);
  assert.deepEqual([statusOf(CID2, a), statusOf(CID2, b)?.state, statusOf(CID2, c)], [{ state: 'uncertain', reason: 'rewritten' }, 'completed', null]);
  // nobody but the owner removes an entry, and nobody takes an owned index
  assert.equal(await receipts.releaseIndex(CID2, 5, a), false);
  assert.equal(await receipts.claimIndex(CID2, 5, { nonce: c, createdAt: at(sc + 1400), textHash: receipts.textHash(text), imageCount: 0, sentAt: sc }), false);
  assert.equal(claimsOf(CID2)[5].nonce, b);
});

test('R1: two claims of one index at the same moment, interleaved in one process or from two processes: exactly one owner', async t => {
  resetDeliveries(CID4);
  const entry = n => ({ nonce: n, createdAt: at(Date.now()), textHash: receipts.textHash('Same words'), imageCount: 0, sentAt: Date.now() - 100 });
  // interleaved: without the lock both would read the index as free
  for (let i = 0; i < 10; i++) {
    const [x, y] = [entry(nonce()), entry(nonce())];
    const won = await Promise.all([receipts.claimIndex(CID4, 20 + i, x), receipts.claimIndex(CID4, 20 + i, y)]);
    assert.equal(won.filter(Boolean).length, 1, 'index ' + (20 + i));
    assert.equal(claimsOf(CID4)[20 + i].nonce, won[0] ? x.nonce : y.nonce);
  }
  // two processes, started together
  const href = JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-receipts.mjs')).href);
  for (let round = 0; round < 3; round++) {
    const go = Date.now() + 1500, index = 7 + round, entries = [entry(nonce()), entry(nonce())];
    const run = e => new Promise(resolve => {
      const script = `const r = await import(${href}); while (Date.now() < ${go}) {}
        process.stdout.write(JSON.stringify(await r.claimIndex(${JSON.stringify(CID4)}, ${index}, ${JSON.stringify(e)})));`;
      const c = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env });
      let out = '', err = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
      const timer = setTimeout(() => c.kill(), 20_000);
      c.on('close', status => { clearTimeout(timer); resolve({ status, out, err }); });
    });
    const res = await Promise.all(entries.map(run));
    for (const r of res) assert.equal(r.status, 0, r.err);
    const won = res.map(r => JSON.parse(r.out));
    assert.equal(won.filter(Boolean).length, 1, 'round ' + round + ': ' + JSON.stringify(won));
    assert.equal(claimsOf(CID4)[index].nonce, entries[won.indexOf(true)].nonce);
  }
});

// ---------- fix round 5: overlapping polls, unreadable claims, retries of one nonce, linear marker scan ----------

// holds a conversation's claims lock until the returned release() is called
async function holdClaimsLock(id) {
  let open, held;
  const gate = new Promise(r => { open = r; }), got = new Promise(r => { held = r; });
  const done = store.withLock(deliveriesOf(id), async () => { held(); await gate; }, { name: '.claims.lock' });
  await got;
  return async () => { open(); await done; };
}

test('overlapping polls (a): a rewritten delivery stays uncertain and unclaimed, even for a poll that read it as pending', async t => {
  const ls = await withLs(t); ls.set(CID3);
  conversation(CID3);
  await sessions.refreshSession(CID3, { waitForApp: false });
  const n = nonce(), text = 'Please recount the rows';
  assert.equal((await sessions.sendSession(CID3, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID3, n).sentAt;
  ls.steps.set(CID3, liveSteps(text, sentAt, { reply: false }));
  send.clearLive();
  await sessions.refreshSession(CID3, { waitForApp: false });
  assert.equal(claimsOf(CID3)[5].nonce, n);
  // the turn is rewritten (the same words 90 s later, a reply, idle); two polls both read the delivery as pending, then queue for the lock
  ls.steps.set(CID3, liveSteps(text, sentAt + 90_000));
  send.clearLive();
  const release = await holdClaimsLock(CID3);
  const polls = [sessions.refreshSession(CID3, { waitForApp: false }), sessions.refreshSession(CID3, { waitForApp: false })];
  await sleep(400);
  await release();
  await Promise.all(polls);
  assert.deepEqual(sessions.readSession(CID3).deliveries.map(d => d.state), ['uncertain']);
  assert.deepEqual(claimsOf(CID3), {}, 'the second poll did not claim the replacement for it');
  assert.deepEqual(statusOf(CID3, n), { state: 'uncertain', reason: 'rewritten' });
});

test('overlapping polls (b): a completed delivery is not overwritten by a poll (another process) that read it as pending', async t => {
  const ls = await withLs(t); ls.set(CID4);
  conversation(CID4);
  await sessions.refreshSession(CID4, { waitForApp: false });
  const n = nonce(), text = 'Please total the second column';
  assert.equal((await sessions.sendSession(CID4, { text, nonce: n })).ok, true);
  const sentAt = readDelivery(CID4, n).sentAt;
  ls.steps.set(CID4, liveSteps(text, sentAt, { reply: false }));
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.equal(claimsOf(CID4)[5].nonce, n);
  // another process polls: it reads the delivery as pending, then its steps request is held
  ls.holdNext = true;
  const heldNow = new Promise(r => { ls.onHeld = r; });
  const script = `const s = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'sessions.mjs')).href)});
    await s.refreshSession(${JSON.stringify(CID4)}, { waitForApp: false }); process.stdout.write('done'); process.exit(0);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env });
  let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  const exited = new Promise(r => child.on('close', r));
  t.after(() => { if (child.exitCode === null) child.kill(); });
  await heldNow;
  // meanwhile this process sees the reply with the conversation idle: completed, kept under the lock
  ls.steps.set(CID4, liveSteps(text, sentAt));
  send.clearLive();
  await sessions.refreshSession(CID4, { waitForApp: false });
  assert.deepEqual(statusOf(CID4, n), { state: 'completed', replyStep: 6 });
  // then the conversation is rewritten, and the other poll gets that reading with its stale row
  ls.steps.set(CID4, liveSteps(text, sentAt + 90_000));
  ls.held();
  assert.equal(await exited, 0, err);
  assert.equal(out, 'done');
  assert.deepEqual(statusOf(CID4, n), { state: 'completed', replyStep: 6 }, 'not overwritten');
  assert.equal(claimsOf(CID4)[5]?.nonce, n, 'and its claim is kept');
  send.clearLive();
  assert.deepEqual(sessions.readSession(CID4).deliveries.map(d => d.state), ['completed']);
});

test('claims that cannot be read stop the writer: an I/O error or corrupt JSON writes nothing and makes nothing final', async t => {
  const ls = await withLs(t); ls.set(CID2, 'CASCADE_RUN_STATUS_RUNNING'); resetDeliveries(CID2);
  const text = 'Same words for both', sentAt = Date.now() - 5_000;
  const a = { nonce: nonce(), text, sentAt }, b = { nonce: nonce(), text, sentAt: sentAt + 10 };
  writeRecord(CID2, a); writeRecord(CID2, b);
  ls.steps.set(CID2, liveSteps(text, sentAt + 100)); // our words at sentAt + 500: either delivery's, by time
  await send.refreshLive(CID2, { maxAgeMs: 0 });
  await send.settleReceipts(CID2, [a, b]);
  assert.equal(claimsOf(CID2)[5].nonce, a.nonce);
  const file = path.join(deliveriesOf(CID2), 'claims.json'), good = fs.readFileSync(file, 'utf8');
  ls.set(CID2); // idle now: with a readable file, a would complete
  await send.refreshLive(CID2, { maxAgeMs: 0 });
  // an I/O error on the claims file, for the reader and the writer
  const fsp = (await import('node:fs/promises')).default;
  const orig = { readFile: fsp.readFile, readFileSync: fs.readFileSync };
  const eio = () => Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
  fsp.readFile = async function (p, ...rest) { if (String(p).endsWith('claims.json')) throw eio(); return orig.readFile.call(this, p, ...rest); };
  fs.readFileSync = function (p, ...rest) { if (String(p).endsWith('claims.json')) throw eio(); return orig.readFileSync.call(this, p, ...rest); };
  try {
    await send.settleReceipts(CID2, [b]);
    await send.settleReceipts(CID2, [a, b]);
    assert.ok(send.deliveryStates(CID2, [a, b]).every(x => x.final === false && !x.claim), 'provisional only');
  } finally { Object.assign(fsp, { readFile: orig.readFile }); fs.readFileSync = orig.readFileSync; }
  assert.equal(fs.readFileSync(file, 'utf8'), good, 'B did not replace A');
  assert.deepEqual([statusOf(CID2, a.nonce), statusOf(CID2, b.nonce)], [null, null]);
  // corrupt JSON, and a file whose entry is malformed: the same
  for (const bad of ['{"5": {"nonce": ', '{"5": {"nonce": 1}}', '[]']) {
    fs.writeFileSync(file, bad);
    await send.settleReceipts(CID2, [a, b]);
    assert.equal(fs.readFileSync(file, 'utf8'), bad, bad);
    assert.deepEqual([statusOf(CID2, a.nonce), statusOf(CID2, b.nonce)], [null, null], bad);
    assert.ok(send.deliveryStates(CID2, [a, b]).every(x => x.final === false), bad);
    await assert.rejects(receipts.claimIndex(CID2, 9, { nonce: nonce(), createdAt: at(sentAt), textHash: 'x', imageCount: 0, sentAt }));
  }
  // readable again: a completes on its own claim, b keeps waiting
  fs.writeFileSync(file, good);
  await send.settleReceipts(CID2, [a, b]);
  assert.deepEqual([statusOf(CID2, a.nonce), statusOf(CID2, b.nonce)], [{ state: 'completed', replyStep: 6 }, null]);
  assert.deepEqual(send.deliveryStates(CID2, [b]).map(x => x.state), ['waiting_receipt']);
});

test('a retry of the same nonce does not complete against a step its earlier attempt claimed (1400 ms, 409, retry at 2000 ms)', async t => {
  const ls = await withLs(t); ls.set(CID, 'CASCADE_RUN_STATUS_RUNNING'); resetDeliveries(CID);
  const T0 = Date.now() - 10_000, text = 'Run the import again';
  const first = { nonce: nonce(), text, sentAt: T0, outcome: 'pending' };
  writeRecord(CID, first);
  // while attempt 1 is pending, the words show up at T0 + 1400 and are claimed for it
  ls.steps.set(CID, liveSteps(text, T0 + 1000, { reply: false }));
  await send.refreshLive(CID, { maxAgeMs: 0 });
  await send.settleReceipts(CID, [first]);
  assert.deepEqual(claimsOf(CID)[5], { nonce: first.nonce, createdAt: at(T0 + 1400), textHash: receipts.textHash(text), imageCount: 0, sentAt: T0 });
  // attempt 1 is turned down (409), the same nonce is sent again at T0 + 2000; the old step now has a reply and the app is idle
  writeRecord(CID, { ...first, outcome: 'failed' });
  const retry = { ...first, sentAt: T0 + 2000, outcome: 'sent' };
  writeRecord(CID, retry);
  ls.set(CID); ls.steps.set(CID, liveSteps(text, T0 + 1000));
  await send.refreshLive(CID, { maxAgeMs: 0 });
  const shown = send.deliveryStates(CID, [retry])[0];
  assert.deepEqual([shown.state, shown.final, shown.drop], ['waiting_receipt', false, 5], 'not completed, not uncertain');
  await send.settleReceipts(CID, [retry]);
  assert.deepEqual(claimsOf(CID), {}, 'the earlier attempt\'s claim is dropped');
  assert.equal(statusOf(CID, retry.nonce), null);
  assert.deepEqual(send.deliveryStates(CID, [retry]).map(x => x.state), ['waiting_receipt']);
  // the retry's own words arrive later: that is its receipt
  ls.steps.set(CID, [...liveSteps(text, T0 + 1000), ...liveSteps(text, T0 + 2000, { index: 7 })]);
  await send.refreshLive(CID, { maxAgeMs: 0 });
  await send.settleReceipts(CID, [retry]);
  assert.deepEqual(Object.entries(claimsOf(CID)).map(([i, e]) => [i, e.nonce, e.sentAt]), [['7', retry.nonce, T0 + 2000]]);
  assert.deepEqual(statusOf(CID, retry.nonce), { state: 'completed', replyStep: 8 });
});

test('transcript markers are found in one linear pass, and odd mimeType values are refused without throwing', () => {
  const long = 'a'.repeat(50_000);
  const started = performance.now();
  for (let i = 0; i < 4; i++) assert.equal(receipts.countMarkers(CID3, `${long} ${long}uploaded_media_ ${long}`), 0);
  // the old pattern backtracked from every position: about a second per 50,000 characters here; a linear scan takes milliseconds
  assert.ok(performance.now() - started < 1500, 'took ' + Math.round(performance.now() - started) + ' ms');
  const png = uploaded(CID3, 11);
  assert.equal(receipts.countAttachments(CID3, [{ mimeType: 'image/png', uri: png }]), 1);
  for (const mimeType of [['image/png'], 'constructor', 'toString', '__proto__', null, 7]) assert.equal(receipts.countAttachments(CID3, [{ mimeType, uri: png }]), 0, String(mimeType));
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

// A real server with one published document (demo/demo-report) and the conversation that published it
async function demoServer(t) {
  const ls = await withLs(t); ls.set(CID);
  // a separate install, so the server's own state does not mix with the in-process one above
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-send-srv-')));
  const sHome = path.join(base, 'mydash'), sWork = path.join(base, 'work', 'demo'), sData = path.join(base, 'agy');
  for (const d of [sHome, sWork, path.join(sData, 'daemon')]) fs.mkdirSync(d, { recursive: true });
  const port = await free(), content = await free();
  fs.writeFileSync(path.join(sHome, 'config.json'), JSON.stringify({ port, contentPort: content, access: 'local', lang: 'en', update: { mode: 'off' }, prompts: { pushDelay: -1 }, terminalSessions: { enabled: true, send: true } }));
  fs.writeFileSync(path.join(sData, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: ls.port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  const env = { ...process.env, HOME: path.join(base, 'home'), USERPROFILE: path.join(base, 'home'), MYDASH_HOME: sHome, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(content), MYDASH_ANTIGRAVITY_DATA: sData, MYDASH_ANTIGRAVITY_HOME: path.join(base, 'agy-config'), MYDASH_AGENT_HOMES: path.join(base, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(base, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(base, 'workbuddy-ai'), MYDASH_CODEX_HOME: path.join(base, 'codex'), MYDASH_CLAUDE_HOME: path.join(base, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(base, 'claude', 'projects') };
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
  const responses = () => JSON.parse(fs.readFileSync(path.join(sHome, 'data', 'demo', 'demo-report', 'responses.json'), 'utf8'));
  return { ls, base, sHome, sWork, env, metaFile, meta, post, origin, responses, logged: () => log };
}

test('comments and handoffs reach the conversation as plain words: no marker in the text, the comment still links to the conversation', async t => {
  const { ls, sHome, meta, post, logged } = await demoServer(t);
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
  for (const s of [TOKEN]) assert.ok(!logged().includes(s), 'server log leaks the token');
  for (const s of ['Please explain this part', 'Check the first section']) assert.ok(!logged().includes(s), 'server log leaks message text');
});

test('all comments of a document go out once: tabs, retries and other folders cannot send them twice or elsewhere', async t => {
  const { ls, base, sHome, sWork, env, metaFile, post, origin, responses } = await demoServer(t);
  const id = 'demo/demo-report', add = async (text, v = 1) => (await post('/api/comment', { id, v, quote: '', text })).body.comments.at(-1).id;
  const send = (cids, nonce) => post('/api/sessions/comment', { id, cids, nonce });
  const mark = cid => responses().comments.find(c => c.id === cid).agentDelivery;
  const versions = change => { const m = JSON.parse(fs.readFileSync(metaFile, 'utf8')); m.versions = change(m.versions); fs.writeFileSync(metaFile, JSON.stringify(m)); };
  const [one, two] = [await add('Name the reader'), await add('Shorter')];

  // two tabs at once: one message, the other is told who has the comments
  const both = await Promise.all([send([one, two], 'batch-nonce-000001'), send([two, one], 'batch-nonce-000002')]);
  assert.deepEqual(both.map(r => r.status).sort(), [202, 409], JSON.stringify(both.map(r => r.body)));
  const lost = both.find(r => r.status === 409).body, won = both.findIndex(r => r.status === 202) + 1;
  assert.equal(lost.code, 'sent'); assert.equal(lost.url, '/sessions/' + CID);
  assert.equal(ls.sends.length, 1);
  assert.match(ls.sends[0].items[0].text, /Name the reader[\s\S]*Shorter/);
  assert.equal(mark(one).nonce, 'batch-nonce-00000' + won);
  assert.ok(!responses().commentSends[0].text, 'the words are kept only while they are on their way');

  // the answer got lost and a newer version of another conversation came out: the retry is answered, nothing goes out again
  versions(v => [...v, { ...v[0], v: 2, session: 'aaaaaaaa-0000-4000-8000-000000000009' }]);
  const again = await send([one, two], 'batch-nonce-00000' + won);
  assert.equal(again.status, 200); assert.equal(again.body.url, '/sessions/' + CID); assert.equal(ls.sends.length, 1);

  // refused for certain (the switch is off): the comment is open again and nothing says it was sent
  const three = await add('Add a date'), config = path.join(sHome, 'config.json'), saved = fs.readFileSync(config, 'utf8');
  fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(saved), terminalSessions: { enabled: true, send: false } }));
  const off = await send([three], 'batch-nonce-000003');
  assert.ok(off.status >= 400 && !off.body.uncertain, JSON.stringify(off.body)); assert.equal(mark(three), undefined);
  assert.equal(off.body.comments.find(c => c.id === three).agentDelivery, undefined);
  fs.writeFileSync(config, saved);

  // cut off between the claim and the hand-over (the service stopped): open again after that
  const file = path.join(sHome, 'data', 'demo', 'demo-report', 'responses.json'), r = responses();
  r.commentSends.push({ nonce: 'batch-nonce-000004', session: CID, cids: [three], text: 'x', at: new Date().toISOString(), state: 'sending' });
  r.comments.find(c => c.id === three).agentDelivery = { session: CID, marker: '', at: new Date().toISOString(), nonce: 'batch-nonce-000004' };
  fs.writeFileSync(file, JSON.stringify(r));
  const shown = await (await fetch(`${origin}/api/comment-request?id=${id}&cids=${three}`)).json();
  assert.equal(shown.comments.find(c => c.id === three).agentDelivery, undefined);
  assert.match(shown.text, /Add a date/); assert.doesNotMatch(shown.text, /Name the reader/);

  // a comment on a version from another computer, or from another folder of the same name, never reaches this conversation
  const other = path.join(base, 'elsewhere', 'demo'); fs.mkdirSync(other, { recursive: true });
  for (const [n, extra] of [[5, { remote: true, session: 'aaaaaaaa-0000-4000-8000-000000000008' }], [6, { cwd: other, session: 'aaaaaaaa-0000-4000-8000-000000000008' }]]) {
    versions(v => [v[0], { ...v[0], v: 2, ...extra }]);
    const far = await add('From afar ' + n, 2), res = await send([far, three], 'batch-nonce-00000' + n);
    assert.equal(res.status, 409); assert.equal(res.body.code, 'unavailable'); assert.equal(mark(far), undefined);
  }
  assert.equal(ls.sends.length, 1);
  // published from the same folder without a conversation: fine
  versions(v => [v[0], { ...v[0], v: 2, session: undefined, agent: undefined, cwd: sWork }]);
  ls.set(CID);
  const near = await add('From here', 2), ok = await send([near, three], 'batch-nonce-000007');
  assert.equal(ok.status, 202, JSON.stringify(ok.body)); assert.equal(ls.sends.length, 2);

  // the command the long message names lists only the comments it is given
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mydash.mjs'), 'feedback', id, near, '--json'], { env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual(JSON.parse(cli.stdout).open.map(c => c.id), [near]);
});
