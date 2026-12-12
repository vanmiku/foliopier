// Antigravity's internal interface client (lib/antigravity-rpc.mjs) against a fake Connect server and fake hub files.
// Everything is invented: ids, texts, the token. The real ~/.gemini and the real Antigravity are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIX = name => JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'antigravity', name), 'utf8'));
const TOKEN = 'FAKE-CSRF-TOKEN-0123456789-do-not-leak';
const CID = '2f9e6b84-1c7a-4d35-a8e0-5b3c9d1f4a62';
const TID = 'e1b05a93-6d2c-4f78-9c41-8a7e3b5d0f26';

// A fake language server: records every request, answers with whatever `reply` says.
async function fakeServer(reply = () => ({ status: 200, body: '{}' })) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method, url: req.url, headers: req.headers, raw });
      const r = reply(seen[seen.length - 1]);
      if (r.hang) return; // never answer
      if (r.destroy) return req.socket.destroy();
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      res.end(r.body ?? '{}');
    });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  return { seen, port: server.address().port, close: () => { server.closeAllConnections?.(); return new Promise(ok => server.close(ok)); } };
}

// A fresh Antigravity data root with hub files; MYDASH_ANTIGRAVITY_DATA points at it for this process.
const roots = [];
function dataRoot(hubs = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-rpc-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'daemon'), { recursive: true });
  hubs.forEach((h, i) => writeHub(root, h, i));
  process.env.MYDASH_ANTIGRAVITY_DATA = root;
  return root;
}
function writeHub(root, h, i = 0) {
  const file = path.join(root, 'daemon', `hub_${h.name || i}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, httpPort: 1, lsVersion: '9.9.9', csrfToken: TOKEN, ...h.fields }));
  if (h.mtime) fs.utimesSync(file, h.mtime, h.mtime);
  return file;
}
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const rpc = await import(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-rpc.mjs')).href);

// a pid that is certainly gone: a child that has already exited
const deadPid = (() => { const r = spawnSync(process.execPath, ['-e', '0']); return r.pid; })();

async function withServer(t, reply) {
  const srv = await fakeServer(reply);
  t.after(() => srv.close());
  dataRoot([{ fields: { httpPort: srv.port } }]);
  return srv;
}
const sub = (value, map) => JSON.parse(JSON.stringify(value).replaceAll('<cascadeId>', map.cascadeId).replaceAll('<trajectoryId>', map.trajectoryId));

// ---------- hub files and call() ----------

test('hub(): no hub file → null; the token is never part of the result', t => {
  dataRoot();
  assert.equal(rpc.hub(), null);
  dataRoot([{ fields: { httpPort: 4321 } }]);
  const h = rpc.hub();
  assert.deepEqual(h, { pid: process.pid, httpPort: 4321, lsVersion: '9.9.9' });
  assert.ok(!JSON.stringify(h).includes(TOKEN));
});

test('hub(): of several files the live pid with the newest modification time wins; dead pids and odd files are skipped', t => {
  const root = dataRoot();
  writeHub(root, { name: 'old', fields: { httpPort: 1111 }, mtime: new Date(Date.now() - 60000) });
  writeHub(root, { name: 'new', fields: { httpPort: 2222 }, mtime: new Date(Date.now() - 5000) });
  writeHub(root, { name: 'dead', fields: { httpPort: 3333, pid: deadPid }, mtime: new Date() });
  fs.writeFileSync(path.join(root, 'daemon', 'hub_broken.json'), '{not json');
  fs.writeFileSync(path.join(root, 'daemon', 'other.json'), JSON.stringify({ pid: process.pid, httpPort: 4444, csrfToken: TOKEN }));
  assert.equal(rpc.hub().httpPort, 2222);
  // a file without a usable port or token is skipped in favour of the next one
  writeHub(root, { name: 'noport', fields: { httpPort: 'x' }, mtime: new Date() });
  assert.equal(rpc.hub().httpPort, 2222);
});

test('call(): path, the three headers and the body reach the server; the result is the parsed JSON', async t => {
  const srv = await withServer(t, () => ({ body: '{"ok":true,"n":3}' }));
  const out = await rpc.call('GetAllCascadeTrajectories', { a: 1 });
  assert.deepEqual(out, { ok: true, n: 3 });
  assert.equal(srv.seen.length, 1);
  const r = srv.seen[0];
  assert.equal(r.method, 'POST');
  assert.equal(r.url, '/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories');
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(r.headers['connect-protocol-version'], '1');
  assert.equal(r.headers['x-codeium-csrf-token'], TOKEN);
  assert.deepEqual(JSON.parse(r.raw), { a: 1 });
});

test('call(): an empty 200 body is {}; a method name that is not a plain identifier is refused', async t => {
  const srv = await withServer(t, () => ({ body: '' }));
  assert.deepEqual(await rpc.call('Ping', {}), {});
  await assert.rejects(rpc.call('../Ping', {}), { code: 'bad_request' });
  await assert.rejects(rpc.call('', {}), { code: 'bad_request' });
  assert.equal(srv.seen.length, 1);
});

test('call(): failures map to no_hub / refused / http_<n> / bad_json / timeout', async t => {
  dataRoot();
  await assert.rejects(rpc.call('Ping', {}), { code: 'no_hub' });

  // a hub whose port nobody listens on
  const dead = await fakeServer(); const deadPort = dead.port; await dead.close();
  dataRoot([{ fields: { httpPort: deadPort } }]);
  await assert.rejects(rpc.call('Ping', {}), { code: 'refused' });

  // the server drops the connection
  let mode = 'reset';
  const srv = await fakeServer(() => (mode === 'reset' ? { destroy: true } : mode === '500' ? { status: 500, body: 'oops' } : mode === '403' ? { status: 403 } : mode === 'html' ? { body: '<html>' } : mode === 'array' ? { body: '[1]' } : { hang: true }));
  t.after(() => srv.close());
  dataRoot([{ fields: { httpPort: srv.port } }]);
  await assert.rejects(rpc.call('Ping', {}), { code: 'refused' });
  mode = '500'; await assert.rejects(rpc.call('Ping', {}), { code: 'http_500' });
  mode = '403'; await assert.rejects(rpc.call('Ping', {}), { code: 'http_403' });
  mode = 'html'; await assert.rejects(rpc.call('Ping', {}), { code: 'bad_json' });
  mode = 'array'; await assert.rejects(rpc.call('Ping', {}), { code: 'bad_json' });
  mode = 'hang';
  const t0 = Date.now();
  await assert.rejects(rpc.call('Ping', {}, { timeoutMs: 150 }), { code: 'timeout' });
  assert.ok(Date.now() - t0 < 3000, 'the timeout option is honoured');
});

test('call(): nothing is retried inside the module', async t => {
  const srv = await withServer(t, () => ({ status: 500 }));
  await assert.rejects(rpc.call('Ping', {}), { code: 'http_500' });
  assert.equal(srv.seen.length, 1);
});

test('the token appears nowhere: not in any error, its JSON, message, stack, or in what the child process prints', async t => {
  // the hostile server puts the token into every body and status text it can
  const hostile = r => ({ status: 500, body: `{"echo":"${r.headers['x-codeium-csrf-token']}"}` });
  const srv = await withServer(t, hostile);
  const errs = [];
  for (const f of [() => rpc.call('Ping', {}), () => rpc.overview(), () => rpc.health()]) { try { errs.push(await f()); } catch (e) { errs.push(e); } }
  srv.close();
  const html = await fakeServer(r => ({ body: `<${r.headers['x-codeium-csrf-token']}>` }));
  t.after(() => html.close());
  dataRoot([{ fields: { httpPort: html.port } }]);
  try { await rpc.call('Ping', {}); } catch (e) { errs.push(e); }
  dataRoot();
  try { await rpc.call('Ping', {}); } catch (e) { errs.push(e); }
  assert.ok(errs.length >= 5);
  for (const e of errs) {
    for (const text of [JSON.stringify(e), String(e), e?.message, e?.stack, JSON.stringify(Object.getOwnPropertyDescriptors(e || {}))]) assert.ok(!String(text).includes(TOKEN), 'no token in an error');
    assert.equal(e?.cause, undefined);
  }
  assert.ok(errs.slice(0, 3).some(e => e?.code === 'http_500' || e?.reason === 'http_500'));

  // a child process that fails the same way: neither stdout nor stderr may carry the token
  const root = dataRoot([{ fields: { httpPort: html.port } }]);
  const script = `const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-rpc.mjs')).href)});
    console.log(JSON.stringify([m.hub(), await m.health()]));
    try { await m.call('Ping', {}); } catch (e) { console.error(e); console.log(JSON.stringify(e)); }
    try { await m.overview(); } catch (e) { console.error(e.stack); }`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, MYDASH_ANTIGRAVITY_DATA: root }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stderr.length > 0, 'the child did print its errors');
  assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
});

test('health(): ok with the version when the server answers; the reason when it does not', async t => {
  dataRoot();
  assert.deepEqual(await rpc.health(), { ok: false, reason: 'no_hub' });
  const srv = await fakeServer(() => ({ body: '{"trajectorySummaries":{}}' }));
  t.after(() => srv.close());
  dataRoot([{ fields: { httpPort: srv.port, lsVersion: '2.40.0' } }]);
  assert.deepEqual(await rpc.health(), { ok: true, version: '2.40.0' });
  const bad = await fakeServer(() => ({ status: 404 }));
  t.after(() => bad.close());
  dataRoot([{ fields: { httpPort: bad.port } }]);
  assert.deepEqual(await rpc.health(), { ok: false, reason: 'http_404' });
});

// ---------- parseWaiting ----------

test('parseWaiting: a single-choice question', () => {
  const [step] = FIX('waiting-question.json').steps;
  assert.deepEqual(rpc.parseWaiting(step, 2), {
    trajectoryId: 'c4d82e17-3a6b-4e90-8b15-72f0a9d6e3c8', stepIndex: 2, kind: 'question', tool: 'ask_question',
    questions: [{ question: 'Which colour theme should the report use?', options: [{ id: '1', label: 'Light' }, { id: '2', label: 'Dark' }, { id: '3', label: 'Follow the system' }], multi: false }],
  });
});

test('parseWaiting: a multi-select question with a second question; option ids stay strings', () => {
  const step = FIX('waiting-question.json').steps[1];
  const w = rpc.parseWaiting(step, 4);
  assert.equal(w.kind, 'question');
  assert.equal(w.trajectoryId, '0a7d3c94-6b5e-4812-9f3a-d1c8e2b60475');
  assert.equal(w.stepIndex, 4);
  assert.deepEqual(w.questions.map(q => q.multi), [true, false]);
  assert.deepEqual(w.questions[0].options, [{ id: '1', label: 'Summary' }, { id: '2', label: 'Details' }, { id: '3', label: 'Appendix' }]);
  for (const q of w.questions) for (const o of q.options) assert.equal(typeof o.id, 'string');
});

test('parseWaiting: a permission step; the step index may come from the step itself', () => {
  const [step] = FIX('waiting-permission.json').steps;
  assert.deepEqual(rpc.parseWaiting(step, 3), {
    trajectoryId: TID, stepIndex: 3, kind: 'permission', tool: 'run_command',
    command: 'ls -la /Users/example/project', description: 'List the files in the project folder',
  });
  assert.equal(rpc.parseWaiting(step).stepIndex, 3);
});

test('parseWaiting: anything else, or malformed input, is kind other and never throws', () => {
  const junk = [undefined, null, 7, 'x', [], {}, { type: 'CORTEX_STEP_TYPE_ASK_QUESTION' }, { requestedInteraction: 5 },
    { type: 'CORTEX_STEP_TYPE_ASK_QUESTION', requestedInteraction: { askQuestion: { questions: [null] } } },
    { type: 'CORTEX_STEP_TYPE_ASK_QUESTION', requestedInteraction: { askQuestion: { questions: 'no' } } },
    { requestedInteraction: { permission: 'yes' } }, { metadata: { toolCall: null, sourceTrajectoryStepInfo: 3 } }];
  for (const j of junk) { const w = rpc.parseWaiting(j, 1); assert.equal(w.kind, 'other'); }
  const other = rpc.parseWaiting({ type: 'CORTEX_STEP_TYPE_GENERIC', metadata: { toolCall: { name: 'write_file' }, sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 9 } } });
  assert.deepEqual(other, { trajectoryId: TID, stepIndex: 9, kind: 'other', tool: 'write_file' });
});

// ---------- overview ----------

test('overview: busy with its waiting step, idle without, canceling, unknown never idle, bad ids skipped', async t => {
  const srv = await withServer(t, () => ({ body: JSON.stringify(FIX('all-trajectories.json')) }));
  const map = await rpc.overview();
  assert.equal(srv.seen[0].url.endsWith('/GetAllCascadeTrajectories'), true);
  assert.deepEqual([...map.keys()].sort(), [
    '2f9e6b84-1c7a-4d35-a8e0-5b3c9d1f4a62', '4e8b1d65-2a9c-4f37-8d06-b7c3e5a1f920', '7a1c3e52-4b8d-4f06-9a2e-1d5b8c0e3f71', '9d3a7f10-5e2b-4c68-b1a4-0c8e6f2d9b35', 'b3f1a8d2-7c40-4e59-96a1-2d8e0c5f7b13']);
  const waiting = map.get(CID);
  assert.equal(waiting.status, 'busy');
  assert.equal(waiting.title, 'Sample: tidy the project folder');
  assert.equal(waiting.stepCount, 4);
  assert.equal(waiting.updated, '2026-01-02T10:20:30.000Z');
  assert.equal(waiting.waiting.length, 1);
  assert.deepEqual(waiting.waiting[0], { trajectoryId: TID, stepIndex: 3, kind: 'permission', tool: 'run_command', command: 'ls -la /Users/example/project', description: 'List the files in the project folder' });
  const idle = map.get('9d3a7f10-5e2b-4c68-b1a4-0c8e6f2d9b35');
  assert.equal(idle.status, 'idle');
  assert.deepEqual(idle.waiting, []);
  assert.equal(map.get('7a1c3e52-4b8d-4f06-9a2e-1d5b8c0e3f71').status, 'busy');
  assert.equal(map.get('4e8b1d65-2a9c-4f37-8d06-b7c3e5a1f920').status, 'canceling');
  assert.equal(map.get('b3f1a8d2-7c40-4e59-96a1-2d8e0c5f7b13').status, 'unknown');
  // the title falls back to the summary when there is no annotation
  assert.equal(map.get('b3f1a8d2-7c40-4e59-96a1-2d8e0c5f7b13').title, 'Sample conversation with a status this client does not know');
});

test('overview: a reply without trajectorySummaries is bad_json; no hub is no_hub', async t => {
  await withServer(t, () => ({ body: '{"other":1}' }));
  await assert.rejects(rpc.overview(), { code: 'bad_json' });
  dataRoot();
  await assert.rejects(rpc.overview(), { code: 'no_hub' });
});

// ---------- answers: bodies compared field by field ----------

const questionW = () => rpc.parseWaiting(FIX('waiting-question.json').steps[1], 4);
const singleW = () => rpc.parseWaiting(FIX('waiting-question.json').steps[0], 2);
const permW = () => rpc.parseWaiting(FIX('waiting-permission.json').steps[0], 3);
const body = srv => JSON.parse(srv.seen.at(-1).raw);
const CALLED = srv => srv.seen.at(-1).url.split('/').pop();

test('answerQuestion: single choice → selectedOptionIds, exactly the documented body', async t => {
  const srv = await withServer(t);
  const w = singleW();
  await rpc.answerQuestion(CID, w, [{ optionIds: ['2'] }]);
  assert.equal(CALLED(srv), 'HandleCascadeUserInteraction');
  const want = sub(FIX('answer-bodies.json').single_choice, { cascadeId: CID, trajectoryId: w.trajectoryId });
  assert.deepEqual(body(srv), want);
  const r = body(srv).interaction.askQuestion.responses[0];
  assert.deepEqual(Object.keys(r).sort(), ['question', 'selectedOptionIds']);
  assert.deepEqual(Object.keys(body(srv).interaction).sort(), ['askQuestion', 'stepIndex', 'trajectoryId']);
});

test('answerQuestion: multi-select plus write-in on a second question', async t => {
  const srv = await withServer(t);
  const w = questionW();
  await rpc.answerQuestion(CID, w, [{ optionIds: ['1', '3'] }, { text: 'Three pages' }]);
  assert.deepEqual(body(srv), sub(FIX('answer-bodies.json').multi_and_write_in, { cascadeId: CID, trajectoryId: w.trajectoryId }));
  const [a, b] = body(srv).interaction.askQuestion.responses;
  assert.deepEqual(Object.keys(a).sort(), ['question', 'selectedOptionIds']);
  assert.deepEqual(Object.keys(b).sort(), ['question', 'writeInResponse']);
});

test('answerQuestion: skipped, and cancelQuestion → cancelled', async t => {
  const srv = await withServer(t);
  const w = questionW();
  await rpc.answerQuestion(CID, w, [{ skipped: true }, { optionIds: ['2'] }]);
  assert.deepEqual(body(srv), sub(FIX('answer-bodies.json').skipped, { cascadeId: CID, trajectoryId: w.trajectoryId }));
  assert.deepEqual(Object.keys(body(srv).interaction.askQuestion.responses[0]).sort(), ['question', 'skipped']);
  const s = singleW();
  await rpc.cancelQuestion(CID, s);
  assert.deepEqual(body(srv), sub(FIX('answer-bodies.json').cancelled, { cascadeId: CID, trajectoryId: s.trajectoryId }));
  assert.deepEqual(body(srv).interaction.askQuestion, { cancelled: true });
});

test('answerQuestion: an answer that would be empty or wrong is refused before any request', async t => {
  const srv = await withServer(t);
  const w = questionW();
  const cases = [
    [{ optionIds: ['1'] }],                               // one answer for two questions
    [{ optionIds: [] }, { optionIds: ['1'] }],            // empty selection
    [{ optionIds: ['9'] }, { optionIds: ['1'] }],         // not an option
    [{ optionIds: [1] }, { optionIds: ['1'] }],           // not a string
    [{ optionIds: ['1'] }, { optionIds: ['1', '2'] }],    // two choices for a single-choice question
    [{ text: '   ' }, { optionIds: ['1'] }],              // blank write-in
    [{ selectedOptions: ['1'] }, { optionIds: ['1'] }],   // a wrong field name
    [null, { optionIds: ['1'] }],
    'no',
  ];
  for (const answers of cases) await assert.rejects(rpc.answerQuestion(CID, w, answers), { code: 'bad_request' });
  await assert.rejects(rpc.answerQuestion(CID, permW(), [{ optionIds: ['1'] }]), { code: 'bad_request' }); // not a question
  assert.equal(srv.seen.length, 0);
});

test('approve: allow, deny, deny with a reason', async t => {
  const srv = await withServer(t);
  const w = permW();
  const bodies = FIX('answer-bodies.json');
  const ids = { cascadeId: CID, trajectoryId: w.trajectoryId };
  await rpc.approve(CID, w, { allow: true });
  assert.deepEqual(body(srv), sub(bodies.permission_allow, ids));
  assert.deepEqual(body(srv).interaction.permission, { allow: true, scope: 'PERMISSION_SCOPE_ONCE' });
  await rpc.approve(CID, w, { allow: false });
  assert.deepEqual(body(srv), sub(bodies.permission_deny, ids));
  assert.deepEqual(body(srv).interaction.permission, { allow: false });
  await rpc.approve(CID, w, { allow: false, reason: '   ' });
  assert.deepEqual(body(srv).interaction.permission, { allow: false }, 'a blank reason is not sent');
  await rpc.approve(CID, w, { allow: false, reason: 'Use a read-only command instead' });
  assert.deepEqual(body(srv), sub(bodies.permission_deny_with_instruction, ids));
  assert.deepEqual(Object.keys(body(srv).interaction.permission).sort(), ['allow', 'userDenyInstruction']);
});

test('approve refuses a question step and a missing allow flag; ids that are not canonical UUIDs are refused everywhere', async t => {
  const srv = await withServer(t);
  await assert.rejects(rpc.approve(CID, singleW(), { allow: true }), { code: 'bad_request' });
  await assert.rejects(rpc.approve(CID, permW(), {}), { code: 'bad_request' });
  await assert.rejects(rpc.approve(CID, { ...permW(), stepIndex: -1 }, { allow: true }), { code: 'bad_request' });
  await assert.rejects(rpc.approve(CID, { ...permW(), trajectoryId: '' }, { allow: true }), { code: 'bad_request' });
  for (const id of [CID.toUpperCase(), 'not-an-id', '', undefined, null, 7, `${CID}/../x`, `${CID} `]) {
    await assert.rejects(rpc.approve(id, permW(), { allow: true }), { code: 'bad_request' });
    await assert.rejects(rpc.answerQuestion(id, singleW(), [{ optionIds: ['1'] }]), { code: 'bad_request' });
    await assert.rejects(rpc.cancelQuestion(id, singleW()), { code: 'bad_request' });
    await assert.rejects(rpc.sendUserMessage(id, { text: 'hi' }), { code: 'bad_request' });
  }
  assert.equal(srv.seen.length, 0);
});

test('a failed answer is an error, not a silent success', async t => {
  await withServer(t, () => ({ status: 500 }));
  await assert.rejects(rpc.approve(CID, permW(), { allow: true }), { code: 'http_500' });
});

// ---------- sending ----------

test('sendUserMessage: text only → items, no media', async t => {
  const srv = await withServer(t);
  await rpc.sendUserMessage(CID, { text: 'Please continue with the second option' });
  assert.equal(CALLED(srv), 'SendUserCascadeMessage');
  assert.deepEqual(body(srv), sub(FIX('send-user-message.json').text_only, { cascadeId: CID, trajectoryId: '' }));
  assert.ok(!('media' in body(srv)) && !('images' in body(srv)));
});

test('sendUserMessage: an image goes in media[].inlineData as base64, never in an images field', async t => {
  const srv = await withServer(t);
  const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128]);
  await rpc.sendUserMessage(CID, { text: 'What does this picture show?', images: [{ mimeType: 'image/png', data }] });
  const b = body(srv);
  assert.deepEqual(Object.keys(b).sort(), ['cascadeId', 'items', 'media']);
  assert.deepEqual(b.items, [{ text: 'What does this picture show?' }]);
  assert.equal(b.media.length, 1);
  assert.deepEqual(Object.keys(b.media[0]).sort(), ['inlineData', 'mimeType']);
  assert.equal(b.media[0].mimeType, 'image/png');
  assert.equal(b.media[0].inlineData, data.toString('base64'));
  assert.deepEqual(Buffer.from(b.media[0].inlineData, 'base64'), data);
  assert.ok(!('images' in b));
  // a Uint8Array view into a bigger buffer is encoded by its own bytes only
  const big = Buffer.concat([Buffer.from('xxxx'), data, Buffer.from('yyyy')]);
  await rpc.sendUserMessage(CID, { text: 'again', images: [{ mimeType: 'image/jpeg', data: big.subarray(4, 4 + data.length) }] });
  assert.equal(body(srv).media[0].inlineData, data.toString('base64'));
});

test('sendUserMessage: empty messages and odd images are refused before any request', async t => {
  const srv = await withServer(t);
  await assert.rejects(rpc.sendUserMessage(CID, { text: '   ' }), { code: 'bad_request' });
  await assert.rejects(rpc.sendUserMessage(CID, { text: 'x', images: [{ mimeType: 'text/html', data: Buffer.from('a') }] }), { code: 'bad_request' });
  await assert.rejects(rpc.sendUserMessage(CID, { text: 'x', images: [{ mimeType: 'image/png', data: 'abc' }] }), { code: 'bad_request' });
  await assert.rejects(rpc.sendUserMessage(CID, { text: 'x', images: [{ mimeType: 'image/png', data: Buffer.alloc(0) }] }), { code: 'bad_request' });
  assert.equal(srv.seen.length, 0);
  // an image alone is enough
  await rpc.sendUserMessage(CID, { text: '', images: [{ mimeType: 'image/png', data: Buffer.from('a') }] });
  assert.equal(srv.seen.length, 1);
});

// ---------- the doctor check ----------

// The doctor runs in a child process (async, so the fake server in this process keeps answering)
function doctor(root, dataRootPath) {
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'), MYDASH_ANTIGRAVITY_DATA: dataRootPath, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'),
    MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'none'), MYDASH_LANG: 'en' };
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'mydash.mjs'), 'doctor', '--json'], { cwd: root, env });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.on('close', () => {
      assert.ok(!out.includes(TOKEN) && !err.includes(TOKEN), 'the doctor never prints the token');
      resolve(JSON.parse(out).checks.find(c => c.id === 'antigravity-rpc'));
    });
  });
}

test('doctor: no check when Antigravity is not installed; fix "Open Antigravity" without a hub; the version when it answers', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-doctor-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'home'), { recursive: true });
  assert.equal(await doctor(root, path.join(root, 'absent')), undefined, 'not installed: no line');

  const installed = path.join(root, 'agy'); fs.mkdirSync(installed, { recursive: true });
  const c = await doctor(root, installed);
  assert.equal(c.ok, false);
  assert.equal(c.level, 'optional');
  assert.equal(c.fix, 'Open Antigravity');
  assert.match(c.detail, /no_hub/);

  const srv = await fakeServer(() => ({ body: '{"trajectorySummaries":{}}' }));
  t.after(() => srv.close());
  fs.mkdirSync(path.join(installed, 'daemon'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: srv.port, lsVersion: '2.40.0', csrfToken: TOKEN }));
  const ok = await doctor(root, installed);
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /2\.40\.0/);
  assert.equal(ok.fix, undefined);
  assert.ok(!ok.detail.includes(String(srv.port)), 'the port is not printed');
  assert.equal(srv.seen.length, 1);
  assert.equal(srv.seen[0].headers['x-codeium-csrf-token'], TOKEN);
});
