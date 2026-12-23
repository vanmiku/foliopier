// Antigravity's native questions and command-permission prompts in FolioPier (lib/antigravity-watch.mjs,
// lib/antigravity-questions.mjs) and the hook fallback (bin/agent-ask.mjs antigravity). A real FolioPier server runs in a temp
// MYDASH_HOME against a fake Antigravity language server (a Connect/JSON endpoint in this process) and a fake hub file under a
// temp MYDASH_ANTIGRAVITY_DATA. Every id, text, command and the token are invented; the real Antigravity, ~/.gemini and
// ~/.mydash are never touched. Only processes started here are stopped, by their own handle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN = 'FAKE-CSRF-TOKEN-questions-never-leak-5d1e';
const CID = '3c8a1f52-9b6e-4d07-a2f4-61e5b0c9d7a3';   // a conversation started with our hooks
const OTHER = '7e2d4b19-0c5a-4f83-b6e1-2a9c8d3f5e14'; // another conversation of the user (no state file)
const TID = '9a4f6c21-3e8b-4d5a-b7c0-1f2e3d4c5b6a';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const free = async () => {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise(r => s.close(r));
  return port;
};

// ---------- the fake language server ----------
const qStep = (idx, questions, cid = CID) => ({ stepIndex: idx, step: {
  type: 'CORTEX_STEP_TYPE_ASK_QUESTION', status: 'CORTEX_STEP_STATUS_WAITING',
  metadata: { toolCall: { name: 'ask_question' }, sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: idx, cascadeId: cid } },
  requestedInteraction: { askQuestion: { questions } },
} });
const pStep = (idx, command, description = 'List the demo folder', cid = CID) => ({ stepIndex: idx, step: {
  type: 'CORTEX_STEP_TYPE_GENERIC', status: 'CORTEX_STEP_STATUS_WAITING',
  metadata: { toolCall: { name: 'run_command' }, sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: idx, cascadeId: cid } },
  requestedInteraction: { permission: { resource: { action: 'command', target: command }, actionDescription: description } },
} });
const FRUIT = [{ question: 'Pick a fruit', options: [{ id: '1', text: 'Apple' }, { id: '2', text: 'Banana' }, { id: '3', text: 'Cherry' }] }];

async function fakeLs() {
  const ls = {
    convs: new Map(), // id → { status, waiting: [step entries] }
    answers: [],      // bodies of HandleCascadeUserInteraction
    lists: 0,
    answerStatus: 200,     // what HandleCascadeUserInteraction answers
    listStatus: 200,       // what GetAllCascadeTrajectories answers
    applyAnswers: true,    // an accepted answer takes the step out of waiting (as the app does within the same second)
    dropOnNextList: null,  // a step key the app "answers" right before the next list
    dropAnswers: false,    // take the answer (applyAnswers still applies), then drop the connection: the sender sees 'refused'
    holdAnswers: false,    // keep HandleCascadeUserInteraction open (the step is already out of waiting) until release()
    held: [],
    holdLists: false,      // keep GetAllCascadeTrajectories open until releaseList(); it then answers with the state at that moment
    heldLists: [],
    onList: null,          // called on every list, before answering it
  };
  // status: what the held sends get (200, or e.g. 500: a send that fails after it went out)
  ls.release = (status = 200) => { const h = ls.held.splice(0); for (const res of h) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(status === 200 ? '{}' : 'nope'); } };
  const listReply = (res, status) => {
    if (status !== 200) { res.writeHead(status); return res.end('oops'); }
    const trajectorySummaries = {};
    for (const [id, c] of ls.convs) trajectorySummaries[id] = { summary: 'demo', stepCount: 5, trajectoryId: TID, status: c.status, lastModifiedTime: new Date().toISOString(), ...(c.waiting.length ? { waitingSteps: c.waiting } : {}) };
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ trajectorySummaries }));
  };
  // answer the oldest held list now, with this status
  ls.releaseList = (status = 200) => { const res = ls.heldLists.shift(); if (res) listReply(res, status); };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      if (!ls.anyToken && req.headers['x-codeium-csrf-token'] !== TOKEN) { res.writeHead(403); return res.end('{}'); }
      let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
      if (method === 'GetAllCascadeTrajectories') {
        ls.lists++;
        ls.onList?.();
        if (ls.dropOnNextList) { const [cid, idx] = ls.dropOnNextList; ls.dropOnNextList = null; const c = ls.convs.get(cid); if (c) c.waiting = c.waiting.filter(w => w.stepIndex !== idx); }
        if (ls.holdLists) return ls.heldLists.push(res);
        return listReply(res, ls.listStatus);
      }
      if (method === 'HandleCascadeUserInteraction') {
        ls.answers.push(body);
        if (ls.answerStatus !== 200) { res.writeHead(ls.answerStatus); return res.end('nope'); }
        if (ls.applyAnswers) { const c = ls.convs.get(body.cascadeId); if (c) c.waiting = c.waiting.filter(w => w.stepIndex !== body.interaction?.stepIndex); }
        if (ls.dropAnswers) return req.socket.destroy();
        if (ls.holdAnswers) return ls.held.push(res);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  ls.port = server.address().port;
  ls.close = () => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); };
  ls.wait = (cid, ...steps) => ls.convs.set(cid, { status: 'CASCADE_RUN_STATUS_RUNNING', waiting: steps });
  ls.answerInApp = (cid, idx) => { const c = ls.convs.get(cid); c.waiting = c.waiting.filter(w => w.stepIndex !== idx); };
  return ls;
}

// ---------- a FolioPier in a temp home ----------
async function sandbox(t, { prompts = {}, hub = true, ls: lsOpts, config = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-q-')));
  const ls = await fakeLs(); Object.assign(ls, lsOpts || {});
  const port = await free(), content = await free();
  const home = path.join(root, 'mydash'), data = path.join(root, 'agy-data'), work = path.join(root, 'work', 'demo');
  for (const d of [home, path.join(data, 'daemon'), work, path.join(home, 'state', 'agents')]) fs.mkdirSync(d, { recursive: true });
  if (hub) fs.writeFileSync(path.join(data, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: ls.port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port, contentPort: content, access: 'local', lang: 'en', prompts: { pushDelay: -1, ...prompts }, terminalSessions: { enabled: true }, ...config }));
  // the conversation our hooks saw (agent-state.mjs writes this), with its transcript
  fs.writeFileSync(path.join(home, 'state', 'agents', CID + '.json'), JSON.stringify({ agent: 'antigravity', state: 'busy', workspace: work, at: new Date().toISOString() }));
  const tr = path.join(data, 'brain', CID, '.system_generated', 'logs', 'transcript_full.jsonl');
  fs.mkdirSync(path.dirname(tr), { recursive: true });
  fs.writeFileSync(tr, JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date().toISOString(), content: '<USER_REQUEST>\nTidy the demo folder\n</USER_REQUEST>' }) + '\n');
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: home, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(content),
    MYDASH_ANTIGRAVITY_DATA: data, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROMPT_MODE', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'MYDASH_TEST_HOOKS', 'MYDASH_TEST_IDLE_SECONDS', 'MYDASH_TEST_ASK_WAIT_MS']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  const sb = { root, home, data, work, port, base: `http://127.0.0.1:${port}`, env, ls, log: '' };
  sb.hubFile = path.join(data, 'daemon', 'hub_1.json');
  sb.writeHub = (port = ls.port) => fs.writeFileSync(sb.hubFile, JSON.stringify({ pid: process.pid, httpPort: port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  // the server's own test hook: the hub check every 300 ms instead of 15 s (only with MYDASH_TEST_HOOKS=1)
  // A port picked as free can be taken by someone else before the server binds it (EADDRINUSE, seen on CI): then the server is
  // stopped and started again on fresh ports, a few times at most
  sb.start = async (extra = {}) => {
    for (let attempt = 0; ; attempt++) {
      const from = sb.log.length, inUse = () => /EADDRINUSE/.test(sb.log.slice(from));
      const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env: { ...env, MYDASH_TEST_HOOKS: '1', MYDASH_TEST_NO_HUB_MS: '300', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', d => { sb.log += d; }); child.stderr.on('data', d => { sb.log += d; });
      sb.server = child;
      const contentPort = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).contentPort;
      // ready: the workbench answers and the content port is bound (any answer there; a refused connection throws)
      for (let i = 0; i < 80 && !inUse(); i++) { try { if ((await fetch(sb.base + '/healthz')).ok && (await fetch(`http://127.0.0.1:${contentPort}/healthz`), true) && !inUse()) return; } catch {} await sleep(100); }
      if (!inUse() || attempt >= 4) throw new Error('server did not start: ' + sb.log);
      if (child.exitCode === null) { child.kill(); await new Promise(r => child.once('exit', r)); }
      const cfgFile = path.join(home, 'config.json'), cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      sb.port = cfg.port = await free(); cfg.contentPort = await free();
      fs.writeFileSync(cfgFile, JSON.stringify(cfg));
      env.MYDASH_PORT = String(cfg.port); env.MYDASH_CONTENT_PORT = String(cfg.contentPort);
      sb.base = `http://127.0.0.1:${sb.port}`;
    }
  };
  t.after(async () => {
    if (sb.server && sb.server.exitCode === null) { sb.server.kill(); await new Promise(r => sb.server.once('exit', r)); }
    await ls.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return sb;
}

const post = (sb, p, body) => fetch(sb.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: sb.base }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const storeOf = sb => { try { return JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'prompts.json'), 'utf8')).items; } catch { return []; } };
// the server writes prompts.json on every change; read the live list through the API for pending ones, the file for the rest
// Every wait is condition-based, so a passing run never waits out its bound; the bound is at least 30 s because slow CI
// runners (Windows in particular) have needed more than 5–8 s for an overview or a mirrored copy to appear.
async function until(fn, ms = 8000, what = 'condition') {
  const end = Date.now() + Math.max(ms, 30000);
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(100); }
}
const agyPrompts = sb => storeOf(sb).filter(p => p.tool === 'antigravity');
const page = async (sb, id) => (await fetch(sb.base + '/prompts/' + id)).text();
const rpcState = sb => { try { return JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'antigravity-rpc.json'), 'utf8')); } catch { return null; } };

// ---------- mirrored questions ----------

test('a waiting question shows up once, a web answer reaches that exact step once, with the right body', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  sb.ls.wait(OTHER, qStep(4, [{ question: 'Not ours', options: [{ id: '1', text: 'x' }] }], OTHER));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  assert.equal(p.kind, 'question'); assert.equal(p.both, true); assert.ok(!p.appOnly);
  assert.deepEqual(p.native, { tool: 'antigravity', cascadeId: CID, trajectoryId: TID, stepIndex: 2, optionIds: [['1', '2', '3']] });
  assert.equal(p.session, CID);
  assert.equal(p.project, 'demo');
  assert.deepEqual(p.questions.map(q => [q.question, q.options.map(o => o.label), q.multiSelect]), [['Pick a fruit', ['Apple', 'Banana', 'Cherry'], false]]);
  // several more rounds of the watcher: still one prompt, and nothing for the conversation FolioPier does not track
  await sleep(2500);
  assert.equal(agyPrompts(sb).length, 1);
  assert.ok(sb.ls.lists >= 3, 'the watcher polls every second while something waits');
  assert.equal(sb.ls.answers.length, 0, 'nothing is sent before the user answers');
  const html = await page(sb, p.id);
  assert.match(html, /Pick a fruit/);
  assert.doesNotMatch(html, /Reconnect Codex/);

  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(sb.ls.answers.length, 1);
  assert.deepEqual(sb.ls.answers[0], { cascadeId: CID, interaction: { trajectoryId: TID, stepIndex: 2, askQuestion: { responses: [{ question: 'Pick a fruit', selectedOptionIds: ['2'] }] } } });
  const after = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(after.status, 'answered');
  assert.equal(after.nativeDelivery.state, 'delivered');
  await sleep(1500);
  assert.equal(sb.ls.answers.length, 1, 'never sent again');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'answered', 'the watcher does not reclassify a delivered answer');
  // nothing of the conversation, nor the token, in the server log
  for (const s of [TOKEN, 'Pick a fruit', 'Banana', 'Not ours']) assert.ok(!sb.log.includes(s), 'log leaks ' + s);
});

test('several questions, multi-select and a written answer map to option ids and writeInResponse', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(3, [
    { question: 'Pick toppings', isMultiSelect: true, options: [{ id: '1', text: 'Cheese' }, { id: '2', text: 'Ham' }, { id: '3', text: 'Olives' }] },
    { question: 'Pick a pet', options: [{ id: '1', text: 'Cat' }, { id: '2', text: 'Dog' }] },
  ]));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  assert.equal(p.questions[0].multiSelect, true);
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick toppings': ['Cheese', 'Olives'], 'Pick a pet': { other: 'Hamster' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sb.ls.answers.map(a => a.interaction.askQuestion.responses), [[
    { question: 'Pick toppings', selectedOptionIds: ['1', '3'] },
    { question: 'Pick a pet', writeInResponse: 'Hamster' },
  ]]);
});

test('answered in the app first: the web copy closes as answered there and nothing is ever sent', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.answerInApp(CID, 2);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status === 'terminal', 5000, 'the web copy to close');
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } });
  assert.equal(r.status, 409);
  assert.equal(sb.ls.answers.length, 0);
  assert.match(await page(sb, p.id), /Already answered in Antigravity/);
});

test('answered in the app just before the web answer goes out: the fresh check sees it and sends nothing', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.dropOnNextList = [CID, 2]; // the very next list (the answer's own fresh check, or the watcher's) no longer has the step
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(sb.ls.answers.length, 0);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status === 'terminal', 5000, 'terminal');
});

test('two web answers at the same moment: at most one reaches Antigravity', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const rs = await Promise.all([1, 2, 3].map(() => post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Cherry' } })));
  assert.equal(sb.ls.answers.length, 1, 'exactly one send');
  assert.equal(rs.filter(r => r.status === 200).length, 1, JSON.stringify(rs));
  assert.ok(rs.every(r => [200, 409, 423].includes(r.status)), JSON.stringify(rs));
});

test('a send that fails (HTTP 500) leaves the question undelivered with the right words, and it is never retried', async t => {
  const sb = await sandbox(t, { ls: { answerStatus: 500 } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(r.status, 423);
  assert.equal(r.body.uncertain, true);
  assert.equal(r.body.error, 'It is not clear whether this answer reached Antigravity. Check there; it will not be sent again from here.');
  const after = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(after.status, 'pending');
  assert.equal(after.nativeDelivery.state, 'uncertain');
  assert.match(await page(sb, p.id), /It is not clear whether this answer reached Antigravity\./);
  await sleep(2500);
  assert.equal(sb.ls.answers.length, 1, 'no automatic retry');
  const again = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(again.status, 423);
  assert.equal(sb.ls.answers.length, 1, 'no manual resend either');
  // once the step is gone (answered in the app), the copy closes
  sb.ls.answerInApp(CID, 2);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status === 'terminal', 5000, 'terminal');
});

test('permissions: allow is once only; deny carries the reason; there is no always-allow', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, pStep(3, 'ls -la /Users/example/demo'), pStep(5, 'rm -rf /Users/example/demo/build', 'Remove the build folder'));
  await sb.start();
  const [a, b] = await until(() => { const l = agyPrompts(sb); return l.length === 2 && l.sort((x, y) => x.native.stepIndex - y.native.stepIndex); }, 8000, 'two permission prompts');
  assert.equal(a.kind, 'permission'); assert.equal(a.input, 'ls -la /Users/example/demo'); assert.equal(a.description, 'List the demo folder');
  const html = await page(sb, b.id);
  assert.match(html, /Remove the build folder/);
  assert.match(html, /pr-sum/);
  assert.doesNotMatch(html, /data-act="always"/);
  assert.equal((await post(sb, `/api/prompts/${a.id}/answer`, { decision: 'always' })).status, 422);
  assert.equal((await post(sb, `/api/prompts/${a.id}/answer`, { decision: 'allow' })).status, 200);
  assert.equal((await post(sb, `/api/prompts/${b.id}/answer`, { decision: 'deny', message: 'use the trash instead' })).status, 200);
  assert.deepEqual(sb.ls.answers, [
    { cascadeId: CID, interaction: { trajectoryId: TID, stepIndex: 3, permission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' } } },
    { cascadeId: CID, interaction: { trajectoryId: TID, stepIndex: 5, permission: { allow: false, userDenyInstruction: 'use the trash instead' } } },
  ]);
  assert.ok(!sb.log.includes('rm -rf'), 'commands stay out of the log');
});

test('modes: ask "app" gives a reminder that cannot be answered here and closes itself; permissions "app" are not mirrored', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'app', permissions: 'app', idleMinutes: 5 } } });
  sb.ls.wait(CID, qStep(2, FRUIT), pStep(3, 'ls'));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the reminder');
  await sleep(1500);
  assert.equal(agyPrompts(sb).length, 1, 'only the question, as a reminder');
  assert.equal(p.kind, 'question'); assert.equal(p.appOnly, true);
  assert.match(await page(sb, p.id), /Answer this in Antigravity/);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 409);
  assert.equal(sb.ls.answers.length, 0);
  sb.ls.answerInApp(CID, 2);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status === 'terminal', 5000, 'the reminder to close');
});

test('a reminder whose conversation is missing never promises answering here', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'app', permissions: 'app', idleMinutes: 5 } } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the reminder');
  sb.ls.convs.delete(CID);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing');
  const html = await page(sb, p.id);
  assert.match(html, /This conversation cannot be found in Antigravity right now\. If it comes back, answer it in Antigravity\./);
  assert.doesNotMatch(html, /you can answer here again/);
  assert.match(html, /data-act="dismiss"/);
});

test('a conversation with a waiting step is needs_input in the session list', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const state = async () => (await (await fetch(sb.base + '/api/sessions')).json()).sessions.find(s => s.id === CID)?.state;
  await until(async () => (await state()) === 'needs_input', 8000, 'needs_input');
  sb.ls.convs.set(CID, { status: 'CASCADE_RUN_STATUS_RUNNING', waiting: [] });
  await until(async () => (await state()) !== 'needs_input', 8000, 'no longer needs_input');
});

test('the interface state file: ok with the version while it answers, the reason when it does not; pending copies say to answer in the app', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const ok = await until(() => rpcState(sb)?.ok === true && rpcState(sb), 5000, 'ok state');
  assert.equal(ok.version, '9.9.9');
  assert.ok(Math.abs(Date.now() - Date.parse(ok.at)) < 10_000);
  sb.ls.listStatus = 500;
  const bad = await until(() => rpcState(sb)?.ok === false && rpcState(sb), 8000, 'failed state');
  assert.equal(bad.reason, 'http_500');
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure, 8000, 'the failure note');
  assert.match(await page(sb, p.id), /FolioPier cannot reach Antigravity right now\. Answer it in Antigravity\./);
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'pending', 'still waiting in the app: not closed');
  // the app goes away for a while: no hub file → still open, still saying so
  fs.rmSync(sb.hubFile);
  await until(() => rpcState(sb)?.reason === 'no_hub', 8000, 'no_hub');
  await sleep(1500);
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'pending');
  for (const f of ['antigravity-rpc.json', 'prompts.json']) assert.ok(!fs.readFileSync(path.join(sb.home, 'state', f), 'utf8').includes(TOKEN), f);
  assert.ok(!sb.log.includes(TOKEN));
});

test('outage, then the same step again: the original copy survives and can be answered', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  fs.rmSync(sb.hubFile); // the app restarts …
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure?.reason === 'native_unreachable', 8000, 'the unreachable note');
  assert.match(await page(sb, p.id), /FolioPier cannot reach Antigravity right now/);
  sb.writeHub(); // … and is back with the step still waiting
  await until(() => !agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure, 8000, 'the note cleared');
  assert.equal(agyPrompts(sb).length, 1, 'the same copy, no second one');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 200);
  assert.equal(sb.ls.answers.length, 1);
});

test('outage, then the conversation is back without the step: the copy closes (cancelled), nothing sent', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  fs.rmSync(sb.hubFile);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure, 8000, 'the unreachable note');
  sb.ls.convs.set(CID, { status: 'CASCADE_RUN_STATUS_IDLE', waiting: [] }); // a restart that dropped the step
  sb.writeHub();
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status === 'cancelled', 8000, 'cancelled');
  assert.equal(sb.ls.answers.length, 0);
});

test('a conversation missing from a good list: the copy becomes unavailable (no controls), then answerable again when it returns', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const saved = sb.ls.convs.get(CID); sb.ls.convs.delete(CID);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'unavailable');
  const html = await page(sb, p.id);
  assert.match(html, /This conversation cannot be found in Antigravity right now\. When it comes back, you can answer here again\./);
  assert.doesNotMatch(html, /data-act="answer"/);
  assert.match(html, /data-act="dismiss"/);
  const list = await (await fetch(sb.base + '/api/prompts')).json();
  assert.ok(list.prompts.some(x => x.id === p.id), 'still listed: identity kept');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'pending');
  sb.ls.convs.set(CID, saved);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'ok', 8000, 'answerable again');
  assert.equal(agyPrompts(sb).length, 1);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 200);
  assert.equal(sb.ls.answers.length, 1);
});

test('a submit while the conversation is missing sends nothing and keeps the copy (unavailable); dismissing ends it', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const saved = sb.ls.convs.get(CID); sb.ls.convs.delete(CID);
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.status, 'pending'); assert.equal(r.body.reason, 'conversation_missing');
  assert.equal(r.body.error, 'This conversation cannot be found in Antigravity right now. When it comes back, you can answer here again.');
  assert.equal(sb.ls.answers.length, 0);
  const kept = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(kept.status, 'pending'); assert.ok(!kept.nativeDelivery); assert.equal(kept.native.availability, 'missing');
  sb.ls.convs.set(CID, saved);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'ok', 8000, 'answerable again');
  // the user can also let it go
  assert.equal((await post(sb, `/api/prompts/${p.id}/cancel`, { reason: 'dismissed' })).status, 200);
  const gone = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(gone.status, 'cancelled'); assert.equal(gone.closeReason, 'dismissed');
  const closed = await page(sb, p.id);
  assert.match(closed, /You dismissed this in FolioPier/);
  assert.doesNotMatch(closed, /Cancelled in Antigravity, or it stopped waiting/);
  await sleep(1500);
  assert.equal(agyPrompts(sb).filter(x => x.status === 'pending').length, 0, 'not mirrored again');
  assert.equal(sb.ls.answers.length, 0);
});

test('missing, then an outage and failed calls: still missing, Dismiss kept, no controls and no reminders; only a good list clears it', async t => {
  const pushes = [];
  const tg = http.createServer((req, res) => { req.resume(); req.on('end', () => { pushes.push(1); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise(r => tg.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { tg.closeAllConnections?.(); tg.close(r); }));
  // a reminder 3 s after the copy appears; by then the conversation is already missing
  const sb = await sandbox(t, { prompts: { pushDelay: 3 }, config: { notify: { channels: [{ type: 'telegram', token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chat: '42' }] } } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start({ MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const saved = sb.ls.convs.get(CID); sb.ls.convs.delete(CID);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing');
  const check = async what => {
    const cur = agyPrompts(sb).find(x => x.id === p.id);
    assert.equal(cur.status, 'pending', what); assert.equal(cur.native.availability, 'missing', what);
    const html = await page(sb, p.id);
    assert.match(html, /This conversation cannot be found in Antigravity right now/, what);
    assert.match(html, /data-act="dismiss"/, what);
    assert.doesNotMatch(html, /data-act="answer"/, what);
  };
  await check('missing');
  sb.ls.listStatus = 500; // failed calls
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure?.reason === 'native_unreachable', 8000, 'unreachable too');
  await check('failed calls');
  fs.rmSync(sb.hubFile); // and the app gone for a while
  await until(() => rpcState(sb)?.reason === 'no_hub', 8000, 'no_hub');
  await sleep(1000);
  await check('no hub');
  assert.equal(pushes.length, 0, 'no reminder for an unavailable copy');
  // back, still without the conversation: still missing
  sb.ls.listStatus = 200; sb.writeHub();
  await until(() => rpcState(sb)?.ok === true, 8000, 'ok again');
  await sleep(1200);
  await check('good list, conversation still absent');
  // a good list with the conversation: available again
  sb.ls.convs.set(CID, saved);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'ok', 8000, 'available');
  assert.match(await page(sb, p.id), /data-act="answer"/);
});

test('missing with an uncertain answer: marked, Dismiss offered, still never resent', async t => {
  const sb = await sandbox(t, { ls: { answerStatus: 500 } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 423);
  assert.equal(sb.ls.answers.length, 1);
  sb.ls.convs.delete(CID);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing');
  const cur = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(cur.nativeDelivery.state, 'uncertain');
  const html = await page(sb, p.id);
  // resubmission is blocked for good: no promise of answering here again
  assert.match(html, /This conversation cannot be found in Antigravity right now\. The earlier answer may not have arrived; check it in Antigravity\./);
  assert.doesNotMatch(html, /When it comes back, you can answer here again/);
  assert.match(html, /data-act="dismiss"/);
  assert.doesNotMatch(html, /data-act="answer"/);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 423);
  assert.equal(sb.ls.answers.length, 1, 'never resent');
});

// a push channel that counts what reaches it
async function pushCounter(t) {
  const tg = http.createServer((req, res) => { req.resume(); req.on('end', () => { tg.count++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  tg.count = 0;
  await new Promise(r => tg.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { tg.closeAllConnections?.(); tg.close(r); }));
  return tg;
}
const TG = { notify: { channels: [{ type: 'telegram', token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chat: '42' }] } };

test('the conversation goes missing while our send is held, then the send fails and the hub goes away: missing and uncertain, Dismiss, no reminder, no controls', async t => {
  const tg = await pushCounter(t);
  // the reminder is due 6 s after the copy appears; by then the copy is unavailable
  const sb = await sandbox(t, { prompts: { pushDelay: 6 }, config: TG, ls: { holdAnswers: true, applyAnswers: false } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start({ MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const made = Date.now();
  const pending = post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  await until(() => sb.ls.held.length === 1, 5000, 'the held send');
  sb.ls.convs.delete(CID); // a good, empty list while the send is open
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing during the send');
  const mid = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(mid.nativeDelivery.state, 'dispatching', 'the claim is left to the send');
  assert.equal(mid.status, 'pending');
  const midHtml = await page(sb, p.id);
  assert.match(midHtml, /This answer is being sent to Antigravity\. It will not be sent twice\./);
  assert.doesNotMatch(midHtml, /data-act="answer"/);
  sb.ls.release(500); // the send fails after it went out
  assert.equal((await pending).status, 423);
  fs.rmSync(sb.hubFile); // and the app goes away
  await until(() => rpcState(sb)?.reason === 'no_hub', 8000, 'no_hub');
  await sleep(Math.max(1000, made + 7000 - Date.now())); // past the reminder's time
  const end = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(end.status, 'pending'); assert.equal(end.native.availability, 'missing'); assert.equal(end.nativeDelivery.state, 'uncertain');
  const html = await page(sb, p.id);
  assert.match(html, /The earlier answer may not have arrived; check it in Antigravity\./);
  assert.match(html, /data-act="dismiss"/);
  assert.doesNotMatch(html, /data-act="answer"/);
  assert.equal(tg.count, 0, 'no reminder for an unavailable copy');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 423);
  assert.equal(sb.ls.answers.length, 1, 'never resent');
});

test('the conversation goes missing while our check before the send is open, then the check fails: no answer controls come back', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.holdLists = true;
  await until(() => sb.ls.heldLists.length === 1, 5000, "the watcher's list held");
  const pending = post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  await until(() => sb.ls.heldLists.length === 2, 5000, "the send's check held");
  sb.ls.holdLists = false;
  sb.ls.convs.delete(CID);
  sb.ls.releaseList(200); // the watcher: a good list without the conversation
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing during the check');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).nativeDelivery.state, 'dispatching');
  sb.ls.releaseList(503); // the send's own check fails: nothing went out
  const r = await pending;
  assert.equal(r.status, 503);
  const after = agyPrompts(sb).find(x => x.id === p.id);
  assert.ok(!after.nativeDelivery, 'the claim is freed'); assert.equal(after.native.availability, 'missing'); assert.equal(after.status, 'pending');
  const html = await page(sb, p.id);
  assert.match(html, /This conversation cannot be found in Antigravity right now\. When it comes back, you can answer here again\./);
  assert.match(html, /data-act="dismiss"/);
  assert.doesNotMatch(html, /data-act="answer"/);
  assert.equal(sb.ls.answers.length, 0);
});

test('missing, then an outage, then back with the conversation but not the step: closed as stopped waiting, not as answered', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.convs.delete(CID);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native.availability === 'missing', 8000, 'missing');
  fs.rmSync(sb.hubFile);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure?.reason === 'native_unreachable', 8000, 'the outage');
  sb.ls.convs.set(CID, { status: 'CASCADE_RUN_STATUS_IDLE', waiting: [] });
  sb.writeHub();
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status !== 'pending', 8000, 'closed');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'cancelled');
  const html = await page(sb, p.id);
  assert.match(html, /Cancelled in Antigravity, or it stopped waiting/);
  assert.doesNotMatch(html, /Already answered in Antigravity/);
  assert.equal(sb.ls.answers.length, 0);
});

test('an uncertain answer, an outage, then the step gone: stopped waiting, not answered (the outage hides how it ended)', async t => {
  const sb = await sandbox(t, { ls: { answerStatus: 500, applyAnswers: false } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 423);
  fs.rmSync(sb.hubFile);
  await until(() => rpcState(sb)?.reason === 'no_hub', 8000, 'no_hub');
  sb.ls.answerInApp(CID, 2);
  sb.writeHub();
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status !== 'pending', 8000, 'closed');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'cancelled');
  assert.equal(sb.ls.answers.length, 1);
});

test('a web send that fails with hub_changed clears the waiting evidence: the step gone afterwards closes as cancelled', async t => {
  const sb = await sandbox(t, { ls: { anyToken: true } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  await sleep(1200); // seen waiting by a few watcher rounds
  sb.ls.holdLists = true;
  await until(() => sb.ls.heldLists.length === 1, 5000, "the watcher's list held");
  const pending = post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  await until(() => sb.ls.heldLists.length === 2, 5000, "the send's check held");
  sb.ls.holdLists = false;
  // the app restarts on the same pid and port with a new token between the check and the send (the hub recovers at once)
  fs.writeFileSync(sb.hubFile, JSON.stringify({ pid: process.pid, httpPort: sb.ls.port, lsVersion: '9.9.9', csrfToken: TOKEN + '-replaced' }));
  sb.ls.releaseList(200); // the watcher: the step still waits
  await sleep(100);
  sb.ls.releaseList(200); // the send's check: the step still waits; the pinned send then finds another hub
  sb.ls.answerInApp(CID, 2); // answered in the app before the watcher's next list
  assert.equal((await pending).status, 423);
  assert.equal(sb.ls.answers.length, 0, 'nothing sent to the new hub');
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status !== 'pending', 8000, 'closed');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'cancelled');
  assert.doesNotMatch(await page(sb, p.id), /Already answered in Antigravity/);
});

test('a web send whose connection drops (refused) clears the waiting evidence: the step gone afterwards closes as cancelled', async t => {
  const sb = await sandbox(t, { ls: { dropAnswers: true } }); // the app takes the answer (the step leaves waiting), the reply is lost
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  await sleep(1200);
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(r.status, 423);
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).nativeDelivery.code, 'refused');
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status !== 'pending', 8000, 'closed');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'cancelled');
  assert.equal(sb.ls.answers.length, 1);
});

test('a check before a web send that finds no hub clears the waiting evidence of the other copies too', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT), pStep(3, 'ls'));
  await sb.start();
  await until(() => agyPrompts(sb).length === 2, 8000, 'two copies');
  const q = agyPrompts(sb).find(x => x.kind === 'question'), perm = agyPrompts(sb).find(x => x.kind === 'permission');
  await sleep(1200);
  sb.ls.holdLists = true;
  await until(() => sb.ls.heldLists.length === 1, 5000, "the watcher's list held"); // the watcher sees nothing of what follows
  sb.ls.holdLists = false;
  fs.rmSync(sb.hubFile);
  const r = await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(r.status, 503); assert.equal(r.body.reason, 'native_unreachable');
  sb.writeHub();
  sb.ls.answerInApp(CID, 3); // the other copy's step is answered in the app meanwhile
  sb.ls.releaseList(200);
  await until(() => agyPrompts(sb).find(x => x.id === perm.id)?.status !== 'pending', 8000, 'the other copy closed');
  assert.equal(agyPrompts(sb).find(x => x.id === perm.id).status, 'cancelled');
  assert.equal(agyPrompts(sb).find(x => x.id === q.id).status, 'pending');
  assert.equal(sb.ls.answers.length, 0);
});

test('answered in the app only when seen: an outage, the step seen waiting again, then gone → answered in Antigravity', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  fs.rmSync(sb.hubFile);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure?.reason === 'native_unreachable', 8000, 'the outage');
  sb.writeHub(); // the step is still waiting: seen again
  await until(() => !agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure, 8000, 'seen waiting again');
  sb.ls.answerInApp(CID, 2);
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.status !== 'pending', 8000, 'closed');
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'terminal');
  assert.match(await page(sb, p.id), /Already answered in Antigravity/);
  assert.equal(sb.ls.answers.length, 0);
});

test('the generic reaper leaves mirrored copies alone (no waiting process, kept by the watcher)', async t => {
  const sb = await sandbox(t);
  const { spawnSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const lib = JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'prompts.mjs')).href);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const m = await import(${lib});
    const a = m.createPrompt({ tool: 'antigravity', kind: 'question', project: 'demo', payload: { questions: [{ question: 'Q', options: [{ label: 'A' }] }] }, both: true, native: { tool: 'antigravity', cascadeId: '${CID}', trajectoryId: '${TID}', stepIndex: 1, optionIds: [['1']] }, trustedNative: true });
    const b = m.createPrompt({ tool: 'claude', kind: 'question', project: 'demo', payload: { questions: [{ question: 'Q', options: [{ label: 'A' }] }] } });
    for (const p of [a, b]) p.polledAt = 0;
    const gone = m.reapPrompts().map(p => p.id);
    process.stdout.write(JSON.stringify({ a: m.getPrompt(a.id).status, b: m.getPrompt(b.id).status, gone, bId: b.id }));`], { env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual([out.a, out.b, out.gone], ['pending', 'cancelled', [out.bId]]);
});

// ---------- permission integrity ----------

test('a native binding from outside the watcher is refused: the HTTP endpoint cannot create an answerable copy', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, pStep(3, 'ls'));
  await sb.start();
  await until(() => agyPrompts(sb)[0], 8000, 'the watcher copy');
  for (const native of [{ tool: 'antigravity', cascadeId: CID, trajectoryId: TID, stepIndex: 3 }, { tool: 'antigravity', cascadeId: [CID], trajectoryId: [TID], stepIndex: 9 }, 'x']) {
    const r = await post(sb, '/api/prompts', { tool: 'antigravity', kind: 'permission', session: CID, cwd: sb.work, payload: { toolName: 'run_command', description: 'x', input: 'rm -rf /Users/example', suggestions: [] }, both: true, native });
    assert.equal(r.status, 400, JSON.stringify(native));
  }
  const q = await post(sb, '/api/prompts', { tool: 'antigravity', kind: 'question', session: CID, payload: { questions: [{ question: 'Q?', options: ['A'] }] }, both: true, native: { tool: 'antigravity', cascadeId: CID, trajectoryId: TID, stepIndex: 8, optionIds: [['1']] } });
  assert.equal(q.status, 400);
  assert.equal(agyPrompts(sb).length, 1, 'only the watcher copy');
  assert.equal(sb.ls.answers.length, 0);
});

test('the command changed at the same step: nothing is sent and the copy closes as changed', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, pStep(3, 'ls -la /Users/example/demo'));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the permission copy');
  sb.ls.wait(CID, pStep(3, 'rm -rf /Users/example/demo')); // same trajectory and step index, another command
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'This request changed in Antigravity, so nothing was sent. Answer it in Antigravity.');
  assert.equal(sb.ls.answers.length, 0);
  const after = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(after.status, 'cancelled');
  assert.match(await page(sb, p.id), /This request changed in Antigravity/);
});

test('the tool changed at the same step: nothing is sent', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, pStep(3, 'ls'));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the permission copy');
  const other = pStep(3, 'ls'); other.step.metadata.toolCall.name = 'some_other_tool';
  sb.ls.wait(CID, other);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' })).status, 409);
  assert.equal(sb.ls.answers.length, 0);
});

test('a question whose option ids changed: nothing is sent', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.wait(CID, qStep(2, [{ question: 'Pick a fruit', options: [{ id: '1', text: 'Apple' }, { id: '3', text: 'Banana' }, { id: '2', text: 'Cherry' }] }]));
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 409);
  assert.equal(sb.ls.answers.length, 0);
});

test('a command too long to show whole is a reminder only: cannot be approved here', async t => {
  const sb = await sandbox(t);
  const long = 'echo ' + 'x'.repeat(8100);
  sb.ls.wait(CID, pStep(3, long));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the reminder');
  assert.equal(p.appOnly, true); assert.equal(p.note, 'too_long'); assert.ok(!p.both);
  assert.match(await page(sb, p.id), /This request is too long to review here. Answer it in Antigravity./);
  assert.doesNotMatch(await page(sb, p.id), /data-act="allow"/);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' })).status, 409);
  assert.equal(sb.ls.answers.length, 0);
});

test('check and send go to the same hub: a hub that takes over in between gets nothing, nor does the old one', async t => {
  const { pathToFileURL } = await import('node:url');
  const a = await fakeLs(), b = await fakeLs();
  t.after(async () => { await a.close(); await b.close(); });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'daemon'));
  const hubA = path.join(root, 'daemon', 'hub_a.json'), hubB = path.join(root, 'daemon', 'hub_b.json');
  fs.writeFileSync(hubA, JSON.stringify({ pid: process.pid, httpPort: a.port, lsVersion: '1', csrfToken: TOKEN }));
  fs.utimesSync(hubA, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const prev = process.env.MYDASH_ANTIGRAVITY_DATA; process.env.MYDASH_ANTIGRAVITY_DATA = root;
  t.after(() => { if (prev === undefined) delete process.env.MYDASH_ANTIGRAVITY_DATA; else process.env.MYDASH_ANTIGRAVITY_DATA = prev; });
  const { deliver } = await import(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-questions.mjs')).href);
  for (const ls of [a, b]) ls.wait(CID, pStep(3, 'ls'));
  const p = { kind: 'permission', tool: 'antigravity', toolName: 'run_command', input: 'ls', native: { tool: 'antigravity', cascadeId: CID, trajectoryId: TID, stepIndex: 3 } };
  // B takes over while A answers the check
  a.onList = () => { a.onList = null; fs.writeFileSync(hubB, JSON.stringify({ pid: process.pid, httpPort: b.port, lsVersion: '2', csrfToken: TOKEN })); };
  await assert.rejects(deliver(p, { decision: 'allow' }), e => e.sent === true && e.code === 'hub_changed');
  assert.equal(a.answers.length + b.answers.length, 0);
  // control: with no change, the check and the answer both go to the newest hub (now B)
  assert.deepEqual(await deliver(p, { decision: 'allow' }), { source: 'web' });
  assert.equal(b.answers.length, 1); assert.equal(a.answers.length, 0);
  // the same pid and port with a new token in between (the app restarted on the same port): nothing is sent, even though this
  // fake would take any token
  b.anyToken = true; b.wait(CID, pStep(3, 'ls'));
  b.onList = () => { b.onList = null; fs.writeFileSync(hubB, JSON.stringify({ pid: process.pid, httpPort: b.port, lsVersion: '2', csrfToken: TOKEN + '-replaced' })); };
  await assert.rejects(deliver(p, { decision: 'allow' }), e => e.sent === true && e.code === 'hub_changed');
  assert.equal(b.answers.length, 1, 'still only the earlier one');
  // and the handle the check returns never carries the token or its fingerprint
  const { overviewPinned } = await import(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-rpc.mjs')).href);
  const { hub } = await overviewPinned();
  assert.deepEqual(Object.keys(hub).sort(), ['pid', 'port']);
  assert.ok(!JSON.stringify(hub).includes(TOKEN));
});

// ---------- restarts, holds, logs ----------

test('restart: a delivered-but-pending copy becomes answered, a dead process\'s claim becomes uncertain', async t => {
  const sb = await sandbox(t, { hub: false });
  const at = new Date().toISOString();
  const base = (id, step, delivery) => ({ id, tool: 'antigravity', kind: 'question', project: 'demo', session: CID, cwd: '', at, status: 'pending', polledAt: 0, both: true,
    questions: [{ question: 'Pick a fruit', header: '', multiSelect: false, options: [{ label: 'Apple', description: '' }] }],
    native: { tool: 'antigravity', cascadeId: CID, trajectoryId: TID, stepIndex: step, optionIds: [['1']] }, nativeDelivery: delivery });
  fs.writeFileSync(path.join(sb.home, 'state', 'prompts.json'), JSON.stringify({ items: [
    base('pa00000000a', 2, { state: 'delivered', owner: 'old-server', clientId: 'c1', at: Date.now(), candidate: { answers: { 'Pick a fruit': 'Apple' } } }),
    base('pb00000000b', 3, { state: 'dispatching', owner: 'old-server', clientId: 'c2', at: Date.now(), candidate: { answers: { 'Pick a fruit': 'Apple' } } }),
  ] }));
  await sb.start();
  const [a, b] = ['pa00000000a', 'pb00000000b'].map(id => storeOf(sb).find(x => x.id === id));
  assert.equal(a.status, 'answered'); assert.deepEqual(a.answer, { answers: { 'Pick a fruit': 'Apple' } });
  assert.equal(b.status, 'pending'); assert.equal(b.nativeDelivery.state, 'uncertain');
  const r = await post(sb, '/api/prompts/pb00000000b/answer', { answers: { 'Pick a fruit': 'Apple' } });
  assert.equal(r.status, 423);
  assert.equal(r.body.error, 'It is not clear whether this answer reached Antigravity. Check there; it will not be sent again from here.');
});

test('a send held open while the watcher runs: the copy is left to the send, then answered here', async t => {
  const sb = await sandbox(t, { ls: { holdAnswers: true } });
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const pending = post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  await until(() => sb.ls.held.length === 1, 5000, 'the held send');
  // the step is already out of waiting (as the app does); several watcher rounds pass meanwhile
  const lists = sb.ls.lists;
  await until(() => sb.ls.lists >= lists + 2, 8000, 'two watcher rounds');
  const mid = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(mid.status, 'pending'); assert.equal(mid.nativeDelivery.state, 'dispatching');
  const second = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(second.status, 423);
  assert.equal(second.body.error, 'This answer is being sent to Antigravity. It will not be sent twice.');
  sb.ls.release();
  assert.equal((await pending).status, 200);
  const done = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(done.status, 'answered'); assert.equal(done.nativeDelivery.state, 'delivered');
  assert.equal(sb.ls.answers.length, 1);
});

test('a failing push provider that echoes its input: only channel and status in the log', async t => {
  const echoed = [];
  const tg = http.createServer((req, res) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { const body = Buffer.concat(c).toString('utf8'); echoed.push(body); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, description: 'rejected: ' + body })); }); });
  await new Promise(r => tg.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { tg.closeAllConnections?.(); tg.close(r); }));
  const sb = await sandbox(t, { prompts: { pushDelay: 0 }, config: { notify: { channels: [{ type: 'telegram', token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ', chat: '42' }] } } });
  sb.ls.wait(CID, qStep(2, [{ question: 'Secret fruit preference?', options: [{ id: '1', text: 'Apple' }] }]), pStep(3, 'cat /Users/example/secret-notes.txt', 'Read the secret notes'));
  await sb.start({ MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  await until(() => echoed.length >= 2, 8000, 'two pushes');
  assert.ok(echoed.some(x => x.includes('Secret fruit preference?')), 'the provider saw the text (and echoed it back)');
  await until(() => (sb.log.match(/prompt push failed/g) || []).length >= 2, 5000, 'two failure lines');
  assert.match(sb.log, /prompt push failed: p[0-9a-f]{10} telegram:200/);
  for (const secret of ['Secret fruit preference?', 'secret-notes', 'Read the secret notes', 'rejected']) assert.ok(!sb.log.includes(secret), 'log leaks ' + secret);
});

test('a send while the interface is down sends nothing and leaves the choice to retry', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  sb.ls.listStatus = 503;
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'FolioPier cannot reach Antigravity right now. Answer it in Antigravity.');
  assert.equal(sb.ls.answers.length, 0);
  const after = agyPrompts(sb).find(x => x.id === p.id);
  assert.equal(after.status, 'pending'); assert.ok(!after.nativeDelivery);
  sb.ls.listStatus = 200;
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { answers: { 'Pick a fruit': 'Banana' } })).status, 200);
  assert.equal(sb.ls.answers.length, 1);
});

// ---------- the hook fallback ----------

const HOOK = path.join(ROOT, 'bin', 'agent-ask.mjs');
function hook(sb, input, env = {}) {
  return new Promise(resolve => {
    const c = spawn(process.execPath, [HOOK, 'antigravity'], { env: { ...sb.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    c.stdout.on('data', d => { stdout += d; }); c.stderr.on('data', d => { stderr += d; });
    c.on('close', status => resolve({ status, stdout, stderr }));
    c.stdin.on('error', () => {});
    c.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}
const askInput = (extra = {}) => ({ hookEventName: 'PreToolUse', conversationId: CID, cwd: '', workspacePaths: [], stepIdx: 7, toolCall: { id: 'call_1', name: 'ask_question', args: { questions: [{ question: 'Ship it today?', options: ['Yes', 'No'], is_multi_select: false }] } }, ...extra });
const runInput = (command = 'make deploy') => ({ hookEventName: 'PreToolUse', conversationId: CID, cwd: '', workspacePaths: [], stepIdx: 8, toolCall: { id: 'call_2', name: 'run_command', args: { CommandLine: command, BypassSandbox: false } } });
const writeRpc = (sb, o) => { fs.mkdirSync(path.join(sb.home, 'state'), { recursive: true }); fs.writeFileSync(path.join(sb.home, 'state', 'antigravity-rpc.json'), JSON.stringify(o)); };
const setPrompts = (sb, prompts) => { const f = path.join(sb.home, 'config.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.prompts = { ...c.prompts, ...prompts }; fs.writeFileSync(f, JSON.stringify(c)); };
const TEST_ENV = idle => ({ MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: String(idle) });

test('hook: nothing at all on stdout, exit 0, whenever it does not hold the call (重点检查 1)', async t => {
  const sb = await sandbox(t, { hub: false });
  // no FolioPier running: every path ends quietly
  const fresh = { ok: true, at: new Date().toISOString(), version: '9.9.9' };
  writeRpc(sb, fresh);
  const cases = [
    [askInput(), {}],                                                 // parallel + usable interface: Antigravity asks, FolioPier mirrors
    [runInput(), {}],
    [{ ...askInput(), toolCall: { id: 'x', name: 'view_file', args: {} } }, {}], // not a tool we handle
    [{ ...askInput(), hookEventName: 'PostToolUse' }, {}],
    [{ ...askInput(), conversationId: 'NOT-A-UUID' }, {}],
    ['{not json', {}],
    ['', {}],
    [askInput(), TEST_ENV(99999)],                                    // usable + parallel: never held, idle or not
  ];
  for (const [input, env] of cases) {
    const r = await hook(sb, input, env);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '', JSON.stringify(input).slice(0, 80));
  }
  // interface unusable (stale / failed state) and FolioPier not running: the fallback cannot post, so it lets the call through
  writeRpc(sb, { ok: true, at: new Date(Date.now() - 60_000).toISOString() });
  for (const [input, env] of [[askInput(), TEST_ENV(99999)], [askInput(), TEST_ENV(0)], [askInput(), TEST_ENV('unknown')], [runInput(), TEST_ENV(99999)]]) {
    const r = await hook(sb, input, { ...env, MYDASH_PORT: '1' });
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '');
  }
  // prompts switched off
  setPrompts(sb, { enabled: false, antigravity: { ask: 'web', permissions: 'away', idleMinutes: 1 } });
  const off = await hook(sb, askInput(), TEST_ENV(99999));
  assert.equal(off.stdout, '');
});

test('hook fallback, ask "auto": in use → let Antigravity ask and leave a reminder; away → hold, and the web answer comes back as deny', async t => {
  const sb = await sandbox(t, { hub: false });
  await sb.start();
  writeRpc(sb, { ok: false, at: new Date().toISOString(), reason: 'no_hub' }); // the watcher writes the same thing with no hub
  // someone is at the Mac (idle 3 s < 5 min)
  const inUse = await hook(sb, askInput(), TEST_ENV(3));
  assert.equal(inUse.status, 0); assert.equal(inUse.stdout, '');
  const reminder = await until(() => agyPrompts(sb).find(p => p.status === 'pending'), 5000, 'the reminder');
  assert.equal(reminder.appOnly, true);
  assert.match(await page(sb, reminder.id), /Answer this in Antigravity/);
  // nobody there (idle 10 min): the hook holds and the question is answerable here
  const held = hook(sb, askInput({ stepIdx: 9 }), TEST_ENV(600));
  const q = await until(() => agyPrompts(sb).find(p => p.status === 'pending' && !p.appOnly), 8000, 'the held question');
  assert.equal(q.kind, 'question');
  assert.equal((await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Ship it today?': 'No' } })).status, 200);
  const r = await held;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['decision', 'reason']);
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /Ship it today\?: No/);
});

test('hook fallback: an unknown idle reading counts as in use; "web" always holds; a release hands it back with nothing on stdout', async t => {
  const sb = await sandbox(t, { hub: false });
  await sb.start();
  writeRpc(sb, { ok: false, at: new Date().toISOString(), reason: 'no_hub' });
  const unknown = await hook(sb, askInput(), TEST_ENV('unknown'));
  assert.equal(unknown.stdout, '');
  assert.ok(agyPrompts(sb).every(p => p.appOnly), 'not held');
  setPrompts(sb, { antigravity: { ask: 'web', permissions: 'parallel', idleMinutes: 5 } });
  const held = hook(sb, askInput({ stepIdx: 11 }), TEST_ENV(0));
  const q = await until(() => agyPrompts(sb).find(p => p.status === 'pending' && !p.appOnly), 8000, 'the held question');
  assert.equal((await post(sb, `/api/prompts/${q.id}/release`, {})).status, 200);
  const r = await held;
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
  // and a hold that nobody answers ends quietly when its time is up
  const late = await hook(sb, askInput({ stepIdx: 12 }), { ...TEST_ENV(0), MYDASH_TEST_ASK_WAIT_MS: '1500' });
  assert.equal(late.status, 0); assert.equal(late.stdout, '');
  const timedOut = agyPrompts(sb).filter(p => !p.appOnly).at(-1);
  assert.notEqual(timedOut.status, 'pending', 'the timed-out copy is closed');
});

test('hook fallback, permissions "away" with the interface unreachable: held while nobody is at the Mac; allow → nothing on stdout, deny → deny with the reason', async t => {
  const sb = await sandbox(t, { hub: false, prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
  await sb.start();
  writeRpc(sb, { ok: false, at: new Date().toISOString(), reason: 'no_hub' }); // the watcher writes the same thing with no hub
  const inUse = await hook(sb, runInput(), TEST_ENV(10));
  assert.equal(inUse.stdout, ''); assert.equal(agyPrompts(sb).length, 0, 'not held while someone is there');
  const held = hook(sb, runInput('make deploy'), TEST_ENV(900));
  const p = await until(() => agyPrompts(sb).find(x => x.status === 'pending'), 8000, 'the held permission');
  assert.equal(p.kind, 'permission'); assert.equal(p.input, 'make deploy');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' })).status, 200);
  const r = await held;
  assert.equal(r.status, 0); assert.equal(r.stdout, '');
  const held2 = hook(sb, runInput('make clean'), TEST_ENV(900));
  const p2 = await until(() => agyPrompts(sb).find(x => x.status === 'pending'), 8000, 'the second held permission');
  assert.equal((await post(sb, `/api/prompts/${p2.id}/answer`, { decision: 'deny', message: 'not today' })).status, 200);
  const r2 = await held2;
  const out = JSON.parse(r2.stdout);
  assert.deepEqual(Object.keys(out), ['decision', 'reason']);
  assert.equal(out.decision, 'deny'); assert.match(out.reason, /not today/);
});

test('the idle reading: test values count only with MYDASH_TEST_HOOKS=1; anything unreadable is null (= someone is there)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const mod = JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-ask.mjs')).href);
  const read = env => {
    const e = { ...process.env, ...env }; for (const k of ['MYDASH_TEST_HOOKS', 'MYDASH_TEST_IDLE_SECONDS']) if (!(k in env)) delete e[k];
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${mod}); process.stdout.write(JSON.stringify(m.idleSeconds()));`], { env: e, encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.notEqual(read({ MYDASH_TEST_IDLE_SECONDS: '12345' }), 12345, 'ignored without the switch');
  assert.equal(read({ MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: '12345' }), 12345);
  assert.equal(read({ MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: 'unknown' }), null);
  assert.equal(read({ MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: '' }), null);
  const real = read({});
  if (process.platform === 'darwin') assert.ok(real === null || (typeof real === 'number' && real >= 0));
  else assert.equal(real, null, 'no ioreg: unknown');
});

test('hook fallback: a question FolioPier could not show whole is never held (Antigravity asks itself)', async t => {
  const sb = await sandbox(t, { hub: false, prompts: { antigravity: { ask: 'web', permissions: 'away', idleMinutes: 5 } } });
  await sb.start();
  const q = (questions) => ({ ...askInput(), toolCall: { id: 'c', name: 'ask_question', args: { questions } } });
  const cases = [
    Array.from({ length: 9 }, (_, i) => ({ question: 'Q' + i, options: ['a'] })),               // more than 8
    [{ question: 'x'.repeat(2001), options: ['a'] }],                                           // over-long text
    [{ question: 'Same?', options: ['a'] }, { question: 'Same?', options: ['b'] }],             // duplicate questions
    [{ question: 'Dup labels?', options: ['a', 'a'] }],                                         // duplicate labels
    [{ question: 'Odd option?', options: [{ id: 1 }] }],                                        // an option shape we do not know
    [{ question: 'Too many?', options: Array.from({ length: 13 }, (_, i) => 'o' + i) }],         // more than 12 options
  ];
  for (const questions of cases) {
    const t0 = Date.now();
    const r = await hook(sb, q(questions), TEST_ENV(0));
    assert.equal(r.status, 0); assert.equal(r.stdout, '');
    assert.ok(Date.now() - t0 < 5000, 'not held');
  }
  // and a command too long to show whole is not held either
  const r = await hook(sb, runInput('echo ' + 'y'.repeat(8100)), TEST_ENV(9999));
  assert.equal(r.stdout, '');
  assert.equal(agyPrompts(sb).length, 0, 'nothing was posted');
});

test('hook fallback: camelCase isMultiSelect stays multi-select; malformed permission arguments are never held', async t => {
  const sb = await sandbox(t, { hub: false, prompts: { antigravity: { ask: 'web', permissions: 'away', idleMinutes: 5 } } });
  await sb.start();
  const held = hook(sb, { ...askInput(), toolCall: { id: 'm', name: 'ask_question', args: { questions: [{ question: 'Which toppings?', options: ['Cheese', 'Ham', 'Olives'], isMultiSelect: true }] } } }, TEST_ENV(0));
  const q = await until(() => agyPrompts(sb).find(p => p.status === 'pending'), 8000, 'the held question');
  assert.equal(q.questions[0].multiSelect, true);
  assert.equal((await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Which toppings?': ['Cheese', 'Olives'] } })).status, 200);
  const r = await held;
  assert.match(JSON.parse(r.stdout).reason, /Which toppings\?: Cheese, Olives/);
  // a non-boolean flag is refused as a whole
  const odd = await hook(sb, { ...askInput(), toolCall: { id: 'o', name: 'ask_question', args: { questions: [{ question: 'Odd?', options: ['a'], isMultiSelect: 'yes' }] } } }, TEST_ENV(0));
  assert.equal(odd.stdout, '');
  const before = agyPrompts(sb).length;
  const run = args => ({ hookEventName: 'PreToolUse', conversationId: CID, toolCall: { id: 'x', name: 'run_command', args } });
  const write = (name, args) => ({ hookEventName: 'PreToolUse', conversationId: CID, toolCall: { id: 'y', name, args } });
  for (const input of [run('not json'), run('[1,2]'), run(['CommandLine', 'ls']), run(null), run({}), run({ CommandLine: '   ' }), run({ CommandLine: 42 }),
    write('write_file', { Content: 'x' }), write('edit_file', { Instruction: 'x' }), write('write_file', 'oops')]) {
    const t0 = Date.now();
    const r2 = await hook(sb, input, TEST_ENV(9999));
    assert.equal(r2.status, 0); assert.equal(r2.stdout, '', JSON.stringify(input.toolCall.args));
    assert.ok(Date.now() - t0 < 5000, 'not held');
  }
  assert.equal(agyPrompts(sb).length, before, 'nothing posted for malformed arguments');
});

// ---------- final fix wave: the watcher gate, away mode, freshness, hook entry, hold budget, a vanished data folder ----------

const integrations = (sb, rec) => fs.writeFileSync(path.join(sb.home, 'state', 'integrations.json'), JSON.stringify(rec));
const untrack = sb => fs.rmSync(path.join(sb.home, 'state', 'agents', CID + '.json'), { force: true });

test('the watcher leaves Antigravity alone until it is connected: no integration and no tracked conversation → no call, no state file', async t => {
  const sb = await sandbox(t);
  untrack(sb);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  await sleep(2000); // several checks (every 300 ms here, every 15 s for real)
  assert.equal(sb.ls.lists, 0, 'the interface was never called');
  assert.equal(rpcState(sb), null, 'no state file written');
  // connected with hooks switched off: still nothing
  integrations(sb, { antigravity: { noHooks: true } });
  await sleep(1200);
  assert.equal(sb.ls.lists, 0, 'hooks off: still no call');
  assert.equal(rpcState(sb), null);
  // connected with hooks: the polling starts
  integrations(sb, { antigravity: { hooksAdded: true, hookIds: ['SessionStart', 'PreInvocation', 'Stop', 'PreToolUse'] } });
  await until(() => sb.ls.lists > 0, 5000, 'the polling to start');
  await until(() => rpcState(sb)?.ok === true, 5000, 'the state file');
});

test('the watcher gate: a tracked conversation alone starts the polling too', async t => {
  const sb = await sandbox(t);
  untrack(sb);
  await sb.start();
  await sleep(1200);
  assert.equal(sb.ls.lists, 0);
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', CID + '.json'), JSON.stringify({ agent: 'antigravity', state: 'busy', workspace: sb.work, at: new Date().toISOString() }));
  sb.ls.wait(CID, qStep(2, FRUIT));
  await until(() => sb.ls.lists > 0, 5000, 'the polling to start');
  await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
});

test('away mode, interface reachable: the hook never holds a command or a file edit (0 bytes at once)', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
  await sb.start();
  await until(() => rpcState(sb)?.ok === true, 5000, 'a reachable interface');
  const edit = { ...runInput(), toolCall: { id: 'w', name: 'write_file', args: { Path: path.join(sb.work, 'notes.txt'), Content: 'invented text' } } };
  for (const input of [runInput('make deploy'), edit]) {
    const t0 = Date.now();
    const r = await hook(sb, input, { ...TEST_ENV(900), MYDASH_TEST_ASK_WAIT_MS: '4000' });
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '');
    assert.ok(Date.now() - t0 < 3000, 'not held');
  }
  assert.equal(agyPrompts(sb).length, 0, 'the hook posted nothing');
});

test('away mode, interface reachable, nobody at the Mac: the native command step is mirrored, bound to its step, and a web allow reaches it once', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
  sb.ls.wait(CID, pStep(3, 'make deploy'), pStep(5, 'make clean', 'Clean up'));
  await sb.start({ MYDASH_TEST_IDLE_SECONDS: '900' });
  const [a, b] = await until(() => { const l = agyPrompts(sb); return l.length === 2 && l.sort((x, y) => x.native.stepIndex - y.native.stepIndex); }, 8000, 'two mirrored permissions');
  assert.equal(a.kind, 'permission'); assert.equal(a.input, 'make deploy'); assert.equal(a.native.stepIndex, 3);
  assert.ok(!a.appOnly, 'answerable here');
  assert.equal((await post(sb, `/api/prompts/${a.id}/answer`, { decision: 'allow' })).status, 200);
  assert.deepEqual(sb.ls.answers, [{ cascadeId: CID, interaction: { trajectoryId: TID, stepIndex: 3, permission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' } } }]);
  // first answer wins: the other one is answered in the app first; the copy closes and nothing is sent
  sb.ls.answerInApp(CID, 5);
  await until(() => agyPrompts(sb).find(x => x.id === b.id)?.status === 'terminal', 5000, 'closed as answered in the app');
  assert.equal((await post(sb, `/api/prompts/${b.id}/answer`, { decision: 'allow' })).status !== 200, true);
  assert.equal(sb.ls.answers.length, 1);
});

test('away mode while the user is at the Mac (or the reading is unknown): nothing is mirrored, the app asks only', async t => {
  for (const idle of ['10', 'unknown']) {
    const sb = await sandbox(t, { prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
    sb.ls.wait(CID, pStep(3, 'make deploy'));
    await sb.start({ MYDASH_TEST_IDLE_SECONDS: idle });
    await until(() => sb.ls.lists >= 3, 5000, 'a few rounds');
    await sleep(1500);
    assert.equal(agyPrompts(sb).length, 0, `idle ${idle}: not mirrored`);
    const child = sb.server; sb.server = null; // stopped here, so the cleanup does not wait for it again
    child.kill(); await new Promise(r => child.once('exit', r));
  }
});

test('the interface state counts as fresh for 15 s', async () => {
  const { rpcUsable } = await import(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-status.mjs')).href);
  const now = Date.parse('2026-01-02T03:04:05.000Z');
  const at = ms => ({ ok: true, at: new Date(now - ms).toISOString() });
  assert.equal(rpcUsable(at(0), now), true);
  assert.equal(rpcUsable(at(12_000), now), true, 'one slow round (4 s) past the 5 s cadence still counts');
  assert.equal(rpcUsable(at(15_000), now), true);
  assert.equal(rpcUsable(at(15_001), now), false);
  assert.equal(rpcUsable({ ok: false, at: new Date(now).toISOString() }, now), false);
});

test('the hook entry: on the Antigravity path only Antigravity code is loaded', async t => {
  const mod = await import('node:module');
  if (typeof mod.registerHooks !== 'function') return t.skip('module.registerHooks is not available in this Node');
  const sb = await sandbox(t, { hub: false });
  const log = path.join(sb.root, 'loaded.txt'), pre = path.join(sb.root, 'record-loads.mjs');
  fs.writeFileSync(pre, `import { registerHooks } from 'node:module'; import fs from 'node:fs';
registerHooks({ resolve(s, c, next) { const r = next(s, c); if (r.url.startsWith('file:')) fs.appendFileSync(${JSON.stringify(log)}, r.url + '\\n'); return r; } });\n`);
  writeRpc(sb, { ok: true, at: new Date().toISOString(), version: '9.9.9' });
  for (const input of ['{not json', '{}', JSON.stringify(askInput()), JSON.stringify(runInput())]) {
    fs.rmSync(log, { force: true });
    const r = await new Promise(resolve => {
      const c = spawn(process.execPath, ['--import', pathToFileURL(pre).href, HOOK, 'antigravity'], { env: { ...sb.env, MYDASH_PORT: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; c.stdout.on('data', d => { stdout += d; }); c.stderr.on('data', d => { stderr += d; });
      c.on('close', status => resolve({ status, stdout, stderr })); c.stdin.end(input);
    });
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '');
    const loaded = fs.readFileSync(log, 'utf8').trim().split('\n').map(u => path.relative(ROOT, fileURLToPath(u)).split(path.sep).join('/'));
    assert.ok(loaded.includes('lib/antigravity-ask.mjs'), loaded.join(', '));
    const other = loaded.filter(f => f !== 'bin/agent-ask.mjs' && !/^lib\/antigravity-[\w-]+\.mjs$/.test(f));
    assert.deepEqual(other, [], `non-Antigravity modules loaded for ${input.slice(0, 20)}`);
  }
});

test('the hold budget: measured from the hook start, the whole hold (cancel included) ends by 580 s', async () => {
  const { holdBudget, HOLD_BUDGET_MS } = await import(pathToFileURL(path.join(ROOT, 'lib', 'antigravity-ask.mjs')).href);
  assert.ok(HOLD_BUDGET_MS <= 580_000);
  const start = 1_000_000, b = holdBudget(start);
  assert.equal(b.end, start + 580_000);
  assert.ok(b.waitUntil < b.end);
  // the worst case before the wait: the idle reading (2 s) and the create POST (5 s) are inside the budget, not added to it
  const t0 = start + 7_000;
  assert.ok(b.waitUntil - t0 < 580_000 - 7_000 + 1);
  // at any moment, a poll ends by waitUntil and a cancel started at any later moment ends by the end
  for (let now = t0; now < b.waitUntil; now += 3_337) {
    const poll = b.pollMs(now);
    assert.ok(poll > 0 && poll <= 40_000 && now + poll <= b.waitUntil, `poll at ${now - start}`);
  }
  for (const late of [b.waitUntil - 1, b.waitUntil, b.waitUntil + 100, b.waitUntil + 4_000, b.end, b.end + 10]) {
    const c = b.cancelMs(late);
    assert.ok(c >= 0 && late + c <= Math.max(late, b.end), `cancel at ${late - start}`);
    assert.ok(c <= 5_000);
  }
  // the old arithmetic: 2 s + 5 s + 590 s + 5 s = 602 s, past Antigravity's 600 s limit; now the end never moves past start + 580 s
  assert.ok(Math.max(b.waitUntil + b.cancelMs(b.waitUntil), b.end) - start <= 580_000);
});

test('the Antigravity data folder disappears while mirrored copies are open: they say Antigravity cannot be reached', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  fs.rmSync(sb.data, { recursive: true, force: true });
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.nativeFailure?.reason === 'native_unreachable', 8000, 'the unreachable note');
  assert.match(await page(sb, p.id), /FolioPier cannot reach Antigravity right now/);
  assert.equal(agyPrompts(sb).find(x => x.id === p.id).status, 'pending');
});

test('the prompt page bounds its state check with a timeout, so a stalled request cannot keep it busy', () => {
  const src = fs.readFileSync(path.join(ROOT, 'static', 'prompt-form.js'), 'utf8');
  const call = /fetch\(`\/api\/prompts\/\$\{data\.id\}\/state`, \{([^}]*)\}\)/.exec(src);
  assert.ok(call, 'the state fetch');
  assert.match(call[1], /signal\b/);
  // where AbortSignal.timeout is missing (older browsers), an AbortController and a timer bound it instead
  assert.match(src, /AbortSignal\.timeout/);
  assert.match(src, /new AbortController\(\)[\s\S]{0,200}setTimeout\([\s\S]{0,40}\.abort\(\)/);
});

// ---------- fix wave 2 ----------

// The hook entry under a simulated clock: the process start (performance.timeOrigin) is fractional, as it really is; Date.now and
// the global setTimeout run on the same virtual clock; fetch is a stand-in for FolioPier that answers at a chosen moment. The
// timeout signals themselves are real (AbortSignal.timeout is only wrapped to note the value), so a value it refuses shows up.
function clockedHook(t, { input, prompts, answerAtMs, answer, env = {} }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-clock-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'mydash'), log = path.join(root, 'calls.txt'), pre = path.join(root, 'clock.mjs');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 1, prompts }));
  fs.writeFileSync(pre, `import fs from 'node:fs';
const BASE = 1_800_000_000_000, LOG = ${JSON.stringify(log)}, ANSWER_AT = BASE + ${Number(answerAtMs)}, ANSWER = ${JSON.stringify(answer ?? null)};
let T = BASE + 7_000; // the idle reading and node's own start took 7 s
Object.defineProperty(performance, 'timeOrigin', { value: BASE + 0.37, configurable: true });
Date.now = () => T;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, d, ...a) => { T += Math.max(0, Math.floor(Number(d) || 0)); return realSetTimeout(fn, 0, ...a); };
const realTimeout = AbortSignal.timeout;
AbortSignal.timeout = d => { const s = realTimeout.call(AbortSignal, d); s.fakeMs = d; return s; };
const note = (what) => fs.appendFileSync(LOG, (T - BASE) + ' ' + what + '\\n');
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url), sig = opts.signal;
  if (!(sig instanceof AbortSignal) || !Number.isInteger(sig.fakeMs)) throw new Error('no timeout signal');
  note((opts.method || 'GET') + ' ' + u.pathname + ' ' + sig.fakeMs);
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  if (opts.method === 'POST' && u.pathname === '/api/prompts') return reply({ id: 'p0123456789' });
  if (u.pathname.endsWith('/cancel')) return reply({ ok: true });
  if (u.pathname.endsWith('/wait')) {
    T = Math.min(T + Math.min(20_000, sig.fakeMs), ANSWER_AT); // a long poll: until it is answered or its signal would fire
    return reply(ANSWER && T >= ANSWER_AT ? { status: 'answered', answer: ANSWER } : { status: 'pending' });
  }
  throw new Error('unexpected ' + u.pathname);
};
`);
  const e = { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', ...env };
  for (const k of ['MYDASH_PORT', 'MYDASH_TEST_ASK_WAIT_MS']) delete e[k];
  return new Promise(resolve => {
    const c = spawn(process.execPath, ['--import', pathToFileURL(pre).href, HOOK, 'antigravity'], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = ''; c.stdout.on('data', d => { stdout += d; }); c.stderr.on('data', d => { stderr += d; });
    c.on('close', status => resolve({ status, stdout, stderr, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] }));
    c.stdin.end(JSON.stringify(input));
  });
}

test('a late Deny with a fractional process start still comes back (held command and held question), and a hold nobody answers is cancelled in time', async t => {
  const away = { MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: '900' };
  const perm = await clockedHook(t, { input: runInput('make deploy'), prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 1 } }, answerAtMs: 556_000, answer: { decision: 'deny', message: 'not now' }, env: away });
  assert.equal(perm.status, 0, perm.stderr);
  assert.ok(perm.stdout, 'a deny is printed: ' + perm.calls.slice(-3).join(' | '));
  assert.deepEqual(JSON.parse(perm.stdout), { decision: 'deny', reason: 'The user denied this in FolioPier AI. Their note: not now' });
  // the poll that got the answer started in the last 40 s of the wait (where the timeout is no longer a round 40 000)
  const [at, , what, limit] = perm.calls.at(-1).split(' ');
  assert.equal(what, '/api/prompts/p0123456789/wait');
  assert.ok(Number(at) > 535_000 && Number(limit) < 40_000, perm.calls.at(-1));
  const q = await clockedHook(t, { input: askInput(), prompts: { antigravity: { ask: 'web', permissions: 'parallel', idleMinutes: 1 } }, answerAtMs: 556_000, answer: { answers: { 'Ship it today?': 'No' } }, env: away });
  assert.equal(q.status, 0, q.stderr);
  assert.ok(q.stdout, 'a deny with the answers is printed');
  assert.match(JSON.parse(q.stdout).reason, /Ship it today\?: No/);
  // nobody answers: the wait stops in time and the cancel goes out, and it all ends by 580 s from the start
  const none = await clockedHook(t, { input: runInput('make clean'), prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 1 } }, answerAtMs: 10 ** 9, env: away });
  assert.equal(none.status, 0, none.stderr); assert.equal(none.stdout, '');
  const last = none.calls.at(-1).split(' ');
  assert.equal(last[2], '/api/prompts/p0123456789/cancel', none.calls.slice(-3).join(' | '));
  assert.ok(Number(last[0]) + Number(last[3]) <= 580_000, 'the cancel ends by 580 s: ' + none.calls.at(-1));
  for (const c of none.calls) assert.ok(Number(c.split(' ')[0]) + Number(c.split(' ')[3]) <= 580_000, c);
});

test('away mode: a mirrored command copy is answerable only while nobody is at the Mac; the same copy comes back when they leave again', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
  const idleFile = path.join(sb.root, 'idle.txt');
  const setIdle = v => fs.writeFileSync(idleFile, v);
  setIdle('900');
  sb.ls.wait(CID, pStep(3, 'make deploy'));
  await sb.start({ MYDASH_TEST_IDLE_FILE: idleFile });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored permission');
  assert.match(await page(sb, p.id), /data-act="allow"|data-act="deny"/, 'answerable while away');
  for (const v of ['5', 'unknown']) {
    setIdle(v);
    await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native?.suspended === true, 5000, `suspended at ${v}`);
    const html = await page(sb, p.id);
    assert.match(html, /Answer this in Antigravity while you are at this Mac/);
    assert.doesNotMatch(html, /data-act="allow"/);
    // a submit that raced the round is refused by the answer endpoint itself (the same rule, read at that moment)
    const r = await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(sb.ls.answers.length, 0, 'nothing sent');
    // away again: the same copy is answerable again
    setIdle('900');
    await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native?.suspended !== true, 5000, 'answerable again');
    assert.match(await page(sb, p.id), /data-act="allow"/);
  }
  assert.equal(agyPrompts(sb).length, 1, 'the same copy, no second one');
  assert.equal(agyPrompts(sb)[0].id, p.id);
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' })).status, 200);
  assert.deepEqual(sb.ls.answers, [{ cascadeId: CID, interaction: { trajectoryId: TID, stepIndex: 3, permission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' } } }]);
});

test('away mode: the answer endpoint refuses while someone is at the Mac even before the watcher marks the copy; parallel copies are unaffected', async t => {
  const sb = await sandbox(t, { prompts: { antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } } });
  const idleFile = path.join(sb.root, 'idle.txt');
  fs.writeFileSync(idleFile, '900');
  sb.ls.wait(CID, pStep(3, 'make deploy'));
  await sb.start({ MYDASH_TEST_IDLE_FILE: idleFile });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored permission');
  fs.writeFileSync(idleFile, '5');
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' }); // no wait for a round
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(sb.ls.answers.length, 0);
  // the same user at the Mac, permissions 'parallel': answerable here as always
  setPrompts(sb, { antigravity: { ask: 'parallel', permissions: 'parallel', idleMinutes: 5 } });
  await until(() => agyPrompts(sb).find(x => x.id === p.id)?.native?.suspended !== true, 5000, 'not suspended in parallel mode');
  assert.equal((await post(sb, `/api/prompts/${p.id}/answer`, { decision: 'allow' })).status, 200);
  assert.equal(sb.ls.answers.length, 1);
});

// ---------- fix wave 3: one eligibility rule, failed rounds, one reminder per copy ----------

async function awaySandbox(t, { pushDelay = 30, prompts = {} } = {}) {
  const tg = await pushCounter(t);
  const sb = await sandbox(t, { prompts: { pushDelay, antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 }, ...prompts }, config: TG });
  sb.tg = tg;
  sb.idleFile = path.join(sb.root, 'idle.txt');
  sb.setIdle = v => fs.writeFileSync(sb.idleFile, v);
  sb.setIdle('900');
  sb.ls.wait(CID, pStep(3, 'make deploy'));
  await sb.start({ MYDASH_TEST_IDLE_FILE: sb.idleFile, MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  sb.copy = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored permission');
  sb.cur = () => agyPrompts(sb).find(x => x.id === sb.copy.id);
  return sb;
}

test('one eligibility rule: away and away → answerable; unreadable → suspended; "Only in Antigravity" → stays suspended, no reminder, Allow refused', async t => {
  const sb = await awaySandbox(t, { pushDelay: 4 });
  assert.match(await page(sb, sb.copy.id), /data-act="allow"/, 'answerable while away');
  sb.setIdle('unknown');
  await until(() => sb.cur()?.native?.suspended === true, 5000, 'suspended while presence is unknown');
  setPrompts(sb, { antigravity: { ask: 'parallel', permissions: 'app', idleMinutes: 5 } });
  sb.setIdle('5');
  await sleep(5000); // several rounds, and past the reminder delay
  assert.equal(sb.cur().native?.suspended, true, 'still suspended in "Only in Antigravity"');
  const html = await page(sb, sb.copy.id);
  assert.doesNotMatch(html, /data-act="allow"/);
  assert.match(html, /Answer this in Antigravity/);
  assert.equal(sb.tg.count, 0, 'no reminder');
  const r = await post(sb, `/api/prompts/${sb.copy.id}/answer`, { decision: 'allow' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(sb.ls.answers.length, 0, 'nothing sent');
});

test('presence is re-checked on failed rounds too: an away copy during an outage with someone at the Mac loses its controls and its reminder', async t => {
  const sb = await awaySandbox(t, { pushDelay: 4 });
  sb.ls.listStatus = 500; // the interface fails from now on
  sb.setIdle('5');
  await until(() => sb.cur()?.native?.suspended === true, 5000, 'suspended during the outage');
  assert.equal(rpcState(sb)?.ok, false);
  assert.doesNotMatch(await page(sb, sb.copy.id), /data-act="allow"/);
  await sleep(4500);
  assert.equal(sb.tg.count, 0, 'no reminder emitted');
  const r = await post(sb, `/api/prompts/${sb.copy.id}/answer`, { decision: 'allow' });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(sb.ls.answers.length, 0);
});

test('one reminder per copy: suspended and answerable again before the first reminder is due → exactly one notification', async t => {
  const sb = await awaySandbox(t, { pushDelay: 5 });
  sb.setIdle('5');
  await until(() => sb.cur()?.native?.suspended === true, 4000, 'suspended');
  sb.setIdle('900');
  await until(() => sb.cur()?.native?.suspended !== true, 4000, 'answerable again');
  await until(() => sb.tg.count >= 1, 9000, 'the reminder');
  await sleep(6000); // past any second timer
  assert.equal(sb.tg.count, 1, 'exactly one notification');
});

test('no reminder is scheduled while questions from AI tools are switched off', async t => {
  const sb = await awaySandbox(t, { pushDelay: 4 });
  sb.setIdle('5');
  await until(() => sb.cur()?.native?.suspended === true, 4000, 'suspended');
  setPrompts(sb, { enabled: false });
  sb.setIdle('900');
  await until(() => sb.cur()?.native?.suspended !== true, 4000, 'answerable again');
  await sleep(6000);
  assert.equal(sb.tg.count, 0, 'no notification while switched off');
});

// ---------- fix wave 4: the settings are read after the overview ----------

// Switch both modes to "only in Antigravity" while the watcher's overview call is out, then let it answer.
async function switchDuringOverview(sb, prompts) {
  await until(() => sb.ls.lists > 0, 5000, 'a first round');
  sb.ls.holdLists = true;
  await until(() => sb.ls.heldLists.length === 1, 5000, 'an overview held open');
  sb.onHeld?.();
  setPrompts(sb, prompts);
  sb.ls.holdLists = false;
  sb.ls.releaseList();
  const after = sb.ls.lists;
  await until(() => sb.ls.lists >= after + 2, 8000, 'two more rounds');
}

test('a switch to "Only in Antigravity" during the overview: new steps get no answerable copy, and the endpoint refuses', async t => {
  const sb = await sandbox(t);
  await sb.start();
  sb.onHeld = () => sb.ls.wait(CID, qStep(2, FRUIT), pStep(3, 'make deploy')); // the steps the held overview will report
  await switchDuringOverview(sb, { antigravity: { ask: 'app', permissions: 'app', idleMinutes: 5 } });
  assert.equal(agyPrompts(sb).filter(p => p.kind === 'permission').length, 0, 'no command copy');
  const q = agyPrompts(sb).find(p => p.kind === 'question');
  assert.ok(q, 'the question is there as a reminder');
  assert.equal(q.appOnly, true, 'a reminder only');
  assert.notEqual((await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 200);
  assert.equal(sb.ls.answers.length, 0, 'nothing sent');
});

test('a switch to "Only in Antigravity" during the overview: existing question and command copies lose their controls, and the endpoint refuses', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT), pStep(3, 'make deploy'));
  await sb.start();
  await until(() => agyPrompts(sb).length === 2, 8000, 'two answerable copies');
  await switchDuringOverview(sb, { antigravity: { ask: 'app', permissions: 'app', idleMinutes: 5 } });
  const q = agyPrompts(sb).find(p => p.kind === 'question'), c = agyPrompts(sb).find(p => p.kind === 'permission');
  for (const p of [q, c]) {
    assert.equal(p.native?.suspended, true, `${p.kind}: suspended`);
    const html = await page(sb, p.id);
    assert.match(html, /Answer this in Antigravity\. This page closes by itself once you do\./);
    assert.doesNotMatch(html, /data-act="allow"|data-act="answer"/);
  }
  assert.equal((await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 409);
  assert.equal((await post(sb, `/api/prompts/${c.id}/answer`, { decision: 'allow' })).status, 409);
  assert.equal(sb.ls.answers.length, 0, 'nothing sent');
  // back to "at the same time": the same copies are answerable again
  setPrompts(sb, { antigravity: { ask: 'parallel', permissions: 'parallel', idleMinutes: 5 } });
  await until(() => agyPrompts(sb).every(p => p.native?.suspended !== true), 5000, 'answerable again');
  assert.equal(agyPrompts(sb).length, 2);
  assert.equal((await post(sb, `/api/prompts/${q.id}/answer`, { answers: { 'Pick a fruit': 'Apple' } })).status, 200);
});

// ---------- fix wave 5: oversized command copies suspend too; suspended questions have no inline answer ----------

const LONG = 'echo ' + 'z'.repeat(8100); // too long to show whole: the copy is a reminder (appOnly), still a command copy

test('an oversized command copy is suspended too: no reminder after parallel → "Only in Antigravity"', async t => {
  const tg = await pushCounter(t);
  const sb = await sandbox(t, { prompts: { pushDelay: 4 }, config: TG });
  sb.ls.wait(CID, pStep(3, LONG));
  await sb.start({ MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the oversized command copy');
  assert.equal(p.appOnly, true, 'a reminder only');
  setPrompts(sb, { antigravity: { ask: 'parallel', permissions: 'app', idleMinutes: 5 } });
  const after = sb.ls.lists;
  await until(() => sb.ls.lists >= after + 2, 8000, 'two completed rounds');
  await sleep(4500); // past the reminder delay
  assert.equal(tg.count, 0, 'no reminder');
  assert.equal(agyPrompts(sb)[0].native?.suspended, true, 'suspended');
});

test('an oversized command copy is suspended too: no reminder when the user is back at the Mac in away mode', async t => {
  const tg = await pushCounter(t);
  const sb = await sandbox(t, { prompts: { pushDelay: 4, antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 5 } }, config: TG });
  const idleFile = path.join(sb.root, 'idle.txt'); fs.writeFileSync(idleFile, '900');
  sb.ls.wait(CID, pStep(3, LONG));
  await sb.start({ MYDASH_TEST_IDLE_FILE: idleFile, MYDASH_TELEGRAM_API: `http://127.0.0.1:${tg.address().port}` });
  const p = await until(() => agyPrompts(sb)[0], 8000, 'the oversized command copy');
  assert.equal(p.appOnly, true);
  fs.writeFileSync(idleFile, '5');
  const after = sb.ls.lists;
  await until(() => sb.ls.lists >= after + 2, 8000, 'two completed rounds');
  await sleep(4500); // past the reminder delay
  assert.equal(tg.count, 0, 'no reminder');
  assert.equal(agyPrompts(sb)[0].native?.suspended, true, 'suspended');
});

test('a suspended question copy has no inline answer on Home and /needs, and says to answer in Antigravity', async t => {
  const sb = await sandbox(t);
  sb.ls.wait(CID, qStep(2, FRUIT));
  await sb.start();
  const q = await until(() => agyPrompts(sb)[0], 8000, 'the mirrored question');
  const row = html => new RegExp(`<li[^>]*data-prompt-id="${q.id}"[^>]*>[\\s\\S]*?</li>`).exec(html)?.[0] || '';
  const home = async () => (await fetch(sb.base + '/')).text(), needs = async () => (await fetch(sb.base + '/needs')).text();
  assert.match(row(await needs()), /data-inline/, 'answerable in place while it may be answered here');
  setPrompts(sb, { antigravity: { ask: 'app', permissions: 'parallel', idleMinutes: 5 } });
  await until(() => agyPrompts(sb)[0].native?.suspended === true, 5000, 'suspended');
  for (const html of [await home(), await needs()]) {
    const r = row(html);
    assert.ok(r, 'the row is listed');
    assert.doesNotMatch(r, /data-inline|data-act="answer"|at the same time/);
    assert.match(r, /Answer in Antigravity instead/);
  }
});
