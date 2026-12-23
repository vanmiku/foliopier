// Antigravity plan reviews in FolioPier: a planning-mode conversation writes its plan with write_file (ArtifactMetadata.RequestFeedback
// true) and waits for the user to approve it or ask for changes in the app. FolioPier shows the plan on the web and reminds the user to
// answer in Antigravity; it never answers for the user. The card comes from the PreToolUse hook (bin/agent-ask.mjs antigravity) and is
// closed by the watcher (lib/antigravity-watch.mjs) when the user replies in the app.
// A real FolioPier server runs in a temp MYDASH_HOME against a fake Antigravity language server and a temp MYDASH_ANTIGRAVITY_DATA.
// Every id, path, plan text and the token are invented; the real Antigravity, ~/.gemini and ~/.mydash are never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { planStepOf, planHash, planFile, lexicalParts, rootSpellings, setPlanFsForTests } from '../lib/antigravity-plans.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN = 'FAKE-CSRF-TOKEN-plans-never-leak-8b3c';
const CID = '5d2e7a90-4c1b-4e68-9f3a-b0d8c6e1a275';   // a conversation started with our hooks
const CID2 = '1a6f3c84-7d2e-4b95-8c0a-e5f9b2d4c716';  // another tracked one
const UNTRACKED2 = '4f9b2d73-8e1c-4a06-b5d7-3c0a9e8f1b62'; // a state file of another agent
const TID = '2b8d4f60-9a3c-4e17-b5d2-c7e1a0f38b94';
const PLAN = '# Demo plan\n\n1. Tidy the demo folder\n2. Report back with a short summary\n';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const free = async () => {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise(r => s.close(r));
  return port;
};

// ---------- the fake language server (only the list; anything else is recorded, never answered) ----------
async function fakeLs() {
  const ls = { convs: new Map(), lists: 0, other: [], reads: [], heldSteps: [], holdSteps: false, listStatus: 200 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      if (req.headers['x-codeium-csrf-token'] !== TOKEN) { res.writeHead(403); return res.end('{}'); }
      if (method === 'GetAllCascadeTrajectories') {
        ls.lists++;
        if (ls.listStatus !== 200) { res.writeHead(ls.listStatus); return res.end('oops'); }
        const trajectorySummaries = {};
        for (const [id, c] of ls.convs) trajectorySummaries[id] = { summary: 'demo', ...(c.stepCount === null ? {} : { stepCount: c.stepCount ?? 8 }), trajectoryId: TID, status: c.status || 'CASCADE_RUN_STATUS_RUNNING', lastModifiedTime: new Date().toISOString(), ...(c.lastUser === undefined ? {} : { lastUserInputStepIndex: c.lastUser }), ...(c.waiting?.length ? { waitingSteps: c.waiting } : {}) };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ trajectorySummaries }));
      }
      if (method === 'GetCascadeTrajectorySteps') { // c.steps: [{ type }] by step index; only the steps from stepOffset on
        let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
        const from = body.stepOffset || 0; ls.reads.push(from);
        const c = ls.convs.get(body.cascadeId);
        if (typeof c?.steps === 'string') { res.writeHead(500); return res.end('no'); } // the steps cannot be read
        // c.steps: a type name (a USER_INPUT is the user's own) or { type, source }; without it, steps are made up from lastUser (the user's own input there)
        const list = c?.steps || Array.from({ length: Math.max(c?.stepCount ?? 8, (c?.lastUser ?? -1) + 1) }, (_, i) => (i === c?.lastUser ? 'CORTEX_STEP_TYPE_USER_INPUT' : 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'));
        const build = () => (ls.convs.get(body.cascadeId)?.steps || list).map((x, i) => { const o = typeof x === 'string' ? { type: x } : x; return { type: o.type, metadata: { ...(o.write ? { toolCall: { name: 'write_file', argumentsJson: JSON.stringify(o.write) } } : {}), source: o.source || (o.type === 'CORTEX_STEP_TYPE_USER_INPUT' ? 'CORTEX_STEP_SOURCE_USER_EXPLICIT' : 'CORTEX_STEP_SOURCE_MODEL'), sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: o.at ?? i } } }; }).slice(from);
        // a held read answers with the steps as they are when it is released (ls.releaseSteps())
        const reply = () => { if (res.destroyed) return; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ steps: build() })); };
        if (ls.holdSteps) { const h = { res, send: reply, live: true }; res.on('close', () => { h.live = false; }); ls.heldSteps.push(h); return; } // live: the caller still waits
        return reply();
      }
      ls.other.push(method); // SendUserCascadeMessage, HandleCascadeUserInteraction, …: a plan review must never cause one
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  ls.port = server.address().port;
  ls.releaseSteps = () => { ls.holdSteps = false; ls.heldSteps.splice(0).forEach(h => h.send()); };
  ls.close = () => { ls.heldSteps.splice(0).forEach(h => h.res.destroy?.()); server.closeAllConnections?.(); return new Promise(r => server.close(r)); };
  return ls;
}

// ---------- a FolioPier in a temp home ----------
async function sandbox(t, { hub = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-plans-')));
  const ls = await fakeLs();
  const port = await free(), content = await free();
  const home = path.join(root, 'mydash'), data = path.join(root, 'agy-data'), work = path.join(root, 'work', 'demo');
  for (const d of [home, path.join(data, 'daemon'), work, path.join(home, 'state', 'agents'), path.join(data, 'brain', CID), path.join(data, 'brain', CID2)]) fs.mkdirSync(d, { recursive: true });
  if (hub) fs.writeFileSync(path.join(data, 'daemon', 'hub_1.json'), JSON.stringify({ pid: process.pid, httpPort: ls.port, lsVersion: '9.9.9', csrfToken: TOKEN }));
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port, contentPort: content, access: 'local', lang: 'en', prompts: { pushDelay: -1 }, terminalSessions: { enabled: true } }));
  for (const id of [CID, CID2]) fs.writeFileSync(path.join(home, 'state', 'agents', id + '.json'), JSON.stringify({ agent: 'antigravity', state: 'idle', workspace: work, at: new Date().toISOString() }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: home, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(content),
    MYDASH_ANTIGRAVITY_DATA: data, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
  for (const k of ['MYDASH_AGENT', 'MYDASH_PROMPT_MODE', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'MYDASH_TEST_HOOKS', 'MYDASH_TEST_IDLE_SECONDS', 'MYDASH_TEST_ASK_WAIT_MS']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  const sb = { root, home, data, work, port, base: `http://127.0.0.1:${port}`, env, ls, log: '', brain: id => path.join(data, 'brain', id) };
  sb.start = async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env: { ...env, MYDASH_TEST_HOOKS: '1', MYDASH_TEST_NO_HUB_MS: '300' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', d => { sb.log += d; }); child.stderr.on('data', d => { sb.log += d; });
    sb.server = child;
    for (let i = 0; i < 80; i++) { try { if ((await fetch(sb.base + '/healthz')).ok) return; } catch {} await sleep(100); }
    throw new Error('server did not start: ' + sb.log);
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
const cards = sb => storeOf(sb).filter(p => p.tool === 'antigravity' && p.kind === 'plan');
const page = async (sb, id) => (await fetch(sb.base + '/prompts/' + id)).text();
async function until(fn, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(100); }
}

// ---------- the hook ----------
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
// a write_file PreToolUse input for a plan; `args` and `top` override parts of it
const planInput = (sb, { args = {}, top = {}, id = CID, file = 'implementation_plan.md' } = {}) => ({
  hookEventName: 'PreToolUse', conversationId: id, cwd: '', workspacePaths: [sb.work], stepIdx: 2,
  toolCall: { id: 'call_plan', name: 'write_file', args: { Path: path.join(sb.brain(id), file), Content: PLAN, Overwrite: true, ArtifactMetadata: { RequestFeedback: true, Summary: 'Tidy the demo folder', UserFacing: true }, ...args } }, ...top,
});
const quiet = r => { assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '', 'the hook prints nothing'); assert.equal(r.stderr, ''); };
const symlinkDir = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('a plan write_file with RequestFeedback makes exactly one app-only plan card, and the hook prints nothing', async t => {
  const sb = await sandbox(t);
  await sb.start();
  quiet(await hook(sb, planInput(sb)));
  const [p, ...more] = cards(sb);
  assert.equal(more.length, 0);
  assert.equal(p.status, 'pending'); assert.equal(p.appOnly, true); assert.ok(!p.both); assert.ok(!p.native);
  assert.equal(p.plan, PLAN);
  assert.equal(p.subtitle, 'Tidy the demo folder');
  assert.equal(p.session, CID); assert.equal(p.project, 'demo');
  assert.equal(p.review.cascadeId, CID); assert.equal(p.review.stepIndex, 2);
  assert.match(p.review.hash, /^[0-9a-f]{64}$/);
  const html = await page(sb, p.id);
  assert.match(html, /Tidy the demo folder/);
  assert.match(html, /Report back with a short summary/);
  assert.match(html, /Approve the plan or ask for changes in Antigravity/);
  assert.doesNotMatch(html, /data-act="(approve|revise|answer|release)"/);
  assert.doesNotMatch(html, /<textarea/);
  for (const s of ['Tidy the demo folder', 'Report back', TOKEN]) assert.ok(!sb.log.includes(s), 'log leaks ' + s);
  assert.equal(sb.ls.other.length, 0);
});

test('anything that is not a plan for this conversation makes no card and prints nothing', async t => {
  const sb = await sandbox(t);
  await sb.start();
  // a tracked conversation whose folder is a link to somewhere else
  const elsewhere = path.join(sb.root, 'elsewhere'); fs.mkdirSync(elsewhere);
  fs.rmSync(sb.brain(CID2), { recursive: true }); symlinkDir(elsewhere, sb.brain(CID2));
  // a link inside the folder
  const outside = path.join(sb.root, 'outside'); fs.mkdirSync(outside);
  fs.mkdirSync(path.join(sb.brain(CID), 'nested'));
  let sub = true; try { symlinkDir(outside, path.join(sb.brain(CID), 'linked')); } catch { sub = false; }
  const raw = (...parts) => parts.join(path.sep);
  // a conversation we do not track, with its own folder: nothing but "untracked" is wrong with it
  const UNTRACKED = '8c4e1b27-3f5a-4d90-a6b2-7e0d9c1f4a38';
  fs.mkdirSync(sb.brain(UNTRACKED));
  fs.mkdirSync(sb.brain(UNTRACKED2));
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', UNTRACKED2 + '.json'), JSON.stringify({ agent: 'claude', state: 'idle', at: new Date().toISOString() }));
  const cases = {
    'no RequestFeedback': planInput(sb, { args: { ArtifactMetadata: { Summary: 'x', UserFacing: true } } }),
    'RequestFeedback false': planInput(sb, { args: { ArtifactMetadata: { RequestFeedback: false } } }),
    'RequestFeedback as a string': planInput(sb, { args: { ArtifactMetadata: { RequestFeedback: 'true' } } }),
    'no metadata': planInput(sb, { args: { ArtifactMetadata: undefined } }),
    'a path outside brain': planInput(sb, { args: { Path: path.join(sb.work, 'plan.md') } }),
    "another conversation's folder": planInput(sb, { args: { Path: path.join(sb.brain(CID2), 'plan.md') } }),
    'the brain folder itself': planInput(sb, { args: { Path: path.join(sb.data, 'brain', 'plan.md') } }),
    'a .. path': planInput(sb, { args: { Path: raw(sb.brain(CID), '..', CID, 'plan.md') } }),
    'a .. path that leaves the folder': planInput(sb, { args: { Path: raw(sb.brain(CID), '..', CID2, 'plan.md') } }),
    'not .md': planInput(sb, { file: 'plan.txt' }),
    'no extension': planInput(sb, { file: 'plan' }),
    'a relative path': planInput(sb, { args: { Path: 'implementation_plan.md' } }),
    'a symlinked conversation folder': planInput(sb, { id: CID2 }),
    'no content': planInput(sb, { args: { Content: '   ' } }),
    'content that is not text': planInput(sb, { args: { Content: 42 } }),
    'a conversation we do not track': planInput(sb, { id: UNTRACKED }),
    'a state file that says another agent': planInput(sb, { id: UNTRACKED2 }),
    'an upper-case spelling of the conversation folder': planInput(sb, { args: { Path: path.join(sb.data, 'brain', CID.toUpperCase(), 'implementation_plan.md') } }),
    'a conversation id that is not a UUID': planInput(sb, { id: 'NOT-A-UUID' }),
    'edit_file instead': { ...planInput(sb), toolCall: { id: 'c', name: 'edit_file', args: planInput(sb).toolCall.args } },
    'a PostToolUse event': planInput(sb, { top: { hookEventName: 'PostToolUse' } }),
  };
  if (sub) cases['a symlinked folder inside'] = planInput(sb, { args: { Path: path.join(sb.brain(CID), 'linked', 'plan.md') } });
  for (const [what, input] of Object.entries(cases)) {
    const r = await hook(sb, input);
    assert.equal(r.status, 0, what + ': ' + r.stderr); assert.equal(r.stdout, '', what);
  }
  // a plan file that is itself a link
  if (process.platform !== 'win32') {
    fs.writeFileSync(path.join(outside, 'real.md'), 'x');
    fs.symlinkSync(path.join(outside, 'real.md'), path.join(sb.brain(CID), 'link.md'));
    quiet(await hook(sb, planInput(sb, { file: 'link.md' })));
  }
  // garbage on stdin
  for (const junk of ['{not json', '', '[]', '{"hookEventName":"PreToolUse"}']) quiet(await hook(sb, junk));
  assert.deepEqual(cards(sb), []);
  assert.equal(fs.readdirSync(elsewhere).length, 0, 'the hook never writes anywhere');
  // and the same plan, written properly, is accepted (a nested file in the real folder too)
  quiet(await hook(sb, planInput(sb, { file: path.join('nested', 'plan.md') })));
  assert.equal(cards(sb).length, 1);
});

test('the same plan twice is one card; a changed plan supersedes the first card and makes a new one', async t => {
  const sb = await sandbox(t);
  await sb.start();
  quiet(await hook(sb, planInput(sb)));
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 3 } })));
  assert.equal(cards(sb).length, 1, 'same conversation, path and content');
  const first = cards(sb)[0];
  const NEW = PLAN + '3. Check the result again\n';
  quiet(await hook(sb, planInput(sb, { args: { Content: NEW }, top: { stepIdx: 6 } })));
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 2 } }))); // a delayed delivery of the first version
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 4 } }))); // and another one, with a later step that is still older than the new card
  const all = cards(sb);
  assert.equal(all.length, 2);
  const old = all.find(p => p.id === first.id), fresh = all.find(p => p.id !== first.id);
  assert.equal(old.status, 'cancelled'); assert.equal(old.closeReason, 'superseded');
  assert.equal(fresh.status, 'pending'); assert.equal(fresh.plan, NEW); assert.equal(fresh.review.stepIndex, 6);
  assert.match(await page(sb, old.id), /Replaced by a newer version of this plan/);
  // another file in the same folder is its own plan, and another conversation too
  quiet(await hook(sb, planInput(sb, { file: 'second_plan.md' })));
  assert.equal(cards(sb).filter(p => p.status === 'pending').length, 2);
  fs.mkdirSync(sb.brain(CID2), { recursive: true });
  quiet(await hook(sb, planInput(sb, { id: CID2 })));
  assert.equal(cards(sb).filter(p => p.status === 'pending').length, 3);
});

test('FolioPier not running: nothing on stdout, exit code 0, no card', async t => {
  const sb = await sandbox(t);
  const r = await hook(sb, planInput(sb), { MYDASH_PORT: '1' });
  quiet(r);
  assert.deepEqual(cards(sb), []);
  // prompts switched off
  const f = path.join(sb.home, 'config.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.prompts = { ...c.prompts, enabled: false }; fs.writeFileSync(f, JSON.stringify(c));
  quiet(await hook(sb, planInput(sb)));
});

test('a plan is a reminder only: the HTTP endpoint forces app-only and refuses shapes it does not know', async t => {
  const sb = await sandbox(t);
  await sb.start();
  const review = { cascadeId: CID, path: path.join(sb.brain(CID), 'p.md'), hash: 'a'.repeat(64), stepIndex: 2 };
  const base = { tool: 'antigravity', kind: 'plan', session: CID, cwd: sb.work, payload: { plan: PLAN }, subtitle: 'S', review };
  const ok = await post(sb, '/api/prompts', { ...base, appOnly: false, both: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const p = cards(sb)[0];
  assert.equal(p.appOnly, true); assert.ok(!p.both);
  for (const bad of [
    { ...base, review: { ...review, cascadeId: 'nope' } }, { ...base, review: { ...review, hash: 'xyz' } }, { ...base, review: { ...review, stepIndex: -1 } },
    { ...base, review: { ...review, stepIndex: 1.5 } }, { ...base, review: 'x' }, { ...base, review: [review] },
    { ...base, tool: 'claude' }, { ...base, tool: 'codex' }, { ...base, kind: 'question', payload: { questions: [{ question: 'Q', options: ['A'] }] } },
    // a plan for this agent without a review is never a prompt (it would be answerable), and a review has to check out here too
    { ...base, review: undefined }, { ...base, review: null }, { ...base, appOnly: false, both: true, review: undefined },
    { ...base, review: { ...review, cascadeId: UNTRACKED2, path: path.join(sb.brain(UNTRACKED2), 'p.md') } },        // a conversation that is not ours
    { ...base, review: { ...review, cascadeId: '8c4e1b27-3f5a-4d90-a6b2-7e0d9c1f4a38' } },                           // not tracked, and the path is not its folder
    { ...base, review: { ...review, path: path.join(sb.work, 'p.md') } },                                            // outside brain
    { ...base, review: { ...review, path: path.join(sb.brain(CID2), 'p.md') } },                                    // another conversation's folder
    { ...base, review: { ...review, path: [sb.brain(CID), '..', CID, 'p.md'].join(path.sep) } },                    // ..
    { ...base, review: { ...review, path: path.join(sb.brain(CID), 'p.txt') } },                                     // not .md
    { ...base, review: { ...review, path: path.join(sb.data, 'brain', CID.toUpperCase(), 'p.md') } },               // another spelling of the folder
  ]) {
    const r = await post(sb, '/api/prompts', bad);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 160));
  }
  assert.equal(cards(sb).length, 1);
  // the evidence fields are the server's own: a client cannot plant them
  const planted = await post(sb, '/api/prompts', { ...base, review: { ...review, hash: 'd'.repeat(64), stepIndex: 5, base: 99, after: 99 } });
  assert.equal(planted.status, 200);
  assert.ok(cards(sb).every(x => x.review.base === undefined || x.review.base !== 99));
  // a review closes only by the watcher's evidence, a newer plan or a dismissal here: no generic cancel, release or "answered in the app"
  const live = cards(sb).find(x => x.status === 'pending');
  for (const [action, body] of [['cancel', { reason: 'terminal' }], ['cancel', {}], ['cancel', { reason: 'cancelled' }], ['release', {}]]) {
    const r = await post(sb, `/api/prompts/${live.id}/${action}`, body);
    assert.equal(r.status, 409, action + JSON.stringify(body));
  }
  assert.equal(cards(sb).find(x => x.id === live.id).status, 'pending');
  // answering is not possible
  const r = await post(sb, `/api/prompts/${p.id}/answer`, { approve: true });
  assert.equal(r.status, 409);
  assert.equal(sb.ls.other.length, 0);
});

// ---------- the watcher ----------
test('the user replies in the app: the card closes as answered in Antigravity, and nothing is ever sent', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 0, stepCount: 4 });
  await sb.start();
  quiet(await hook(sb, planInput(sb)));      // the plan is written at step 2
  const p = cards(sb)[0];
  const lists = sb.ls.lists;
  await until(() => sb.ls.lists >= lists + 3, 8000, 'a few watcher rounds');
  assert.equal(cards(sb)[0].status, 'pending', 'the last user input is before the plan step');
  sb.ls.convs.get(CID).lastUser = 2;         // not past it yet (the plan step itself)
  await sleep(1500);
  assert.equal(cards(sb)[0].status, 'pending');
  sb.ls.convs.get(CID).lastUser = 4; sb.ls.convs.get(CID).stepCount = 6;
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the card to close');
  assert.match(await page(sb, p.id), /Already answered in Antigravity/);
  assert.deepEqual(sb.ls.other, [], 'no SendUserCascadeMessage, no HandleCascadeUserInteraction');
  assert.ok(!sb.log.includes('Tidy the demo folder'));
});

test('a plan step that the hook did not report: closes when the user-input index moves after the card was made', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 5, stepCount: 8 });
  await sb.start();
  const input = planInput(sb); delete input.stepIdx;
  quiet(await hook(sb, input));
  assert.equal(cards(sb)[0].review.stepIndex, null);
  const lists = sb.ls.lists;
  await until(() => sb.ls.lists >= lists + 3, 8000, 'a few rounds');
  assert.equal(cards(sb)[0].status, 'pending', 'an older user message is not an answer');
  sb.ls.convs.get(CID).lastUser = 5; await sleep(1200);
  assert.equal(cards(sb)[0].status, 'pending');
  sb.ls.convs.get(CID).lastUser = 9;
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the card to close');
  assert.deepEqual(sb.ls.other, []);
});

test('a conversation that is not in the list makes the card unavailable, never answered', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 0 });
  await sb.start();
  quiet(await hook(sb, planInput(sb)));
  const p = cards(sb)[0];
  sb.ls.convs.delete(CID);
  await until(() => cards(sb)[0].review.availability === 'missing', 8000, 'unavailable');
  assert.equal(cards(sb)[0].status, 'pending');
  const html = await page(sb, p.id);
  assert.match(html, /This conversation cannot be found in Antigravity right now/);
  assert.match(html, /data-act="dismiss"/);
  assert.doesNotMatch(html, /data-act="(approve|revise|answer)"/);
  assert.doesNotMatch(html, /Approve the plan or ask for changes/, 'no reminder to answer while the conversation cannot be found');
  await sleep(1500);
  assert.equal(cards(sb)[0].status, 'pending');
  // an outage changes nothing either
  sb.ls.listStatus = 500; await sleep(1500);
  assert.equal(cards(sb)[0].status, 'pending'); assert.equal(cards(sb)[0].review.availability, 'missing');
  // back, the user has not replied: available again and still open
  sb.ls.listStatus = 200; sb.ls.convs.set(CID, { lastUser: 0 });
  await until(() => cards(sb)[0].review.availability !== 'missing', 8000, 'available again');
  assert.equal(cards(sb)[0].status, 'pending');
  // missing again, and the user can dismiss it here
  sb.ls.convs.delete(CID);
  await until(() => cards(sb)[0].review.availability === 'missing', 8000, 'unavailable again');
  assert.equal((await post(sb, `/api/prompts/${p.id}/cancel`, { reason: 'dismissed' })).status, 200);
  assert.equal(cards(sb)[0].status, 'cancelled'); assert.equal(cards(sb)[0].closeReason, 'dismissed');
  assert.deepEqual(sb.ls.other, []);
});

test('the generic reaper leaves a plan review alone (the watcher owns it), and a plan for Claude is still reaped', async t => {
  const sb = await sandbox(t);
  const lib = JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'prompts.mjs')).href);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const m = await import(${lib});
    const a = m.createPrompt({ tool: 'antigravity', kind: 'plan', project: 'demo', session: '${CID}', payload: { plan: 'P' }, appOnly: true, review: { cascadeId: '${CID}', path: ${JSON.stringify(path.join(sb.brain(CID), 'p.md'))}, hash: '${'b'.repeat(64)}', stepIndex: 1 } });
    const b = m.createPrompt({ tool: 'claude', kind: 'plan', project: 'demo', payload: { plan: 'P' } });
    for (const p of [a, b]) p.polledAt = 0;
    m.reapPrompts();
    process.stdout.write(JSON.stringify([m.getPrompt(a.id).status, m.getPrompt(b.id).status]));`], { env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['pending', 'cancelled']);
});

// ---------- ordering, replays, no clock ----------
test('A, then B, then a delayed A: the newest plan stays; an answered or dismissed card is not made again by a replay', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 0, stepCount: 4 });
  await sb.start();
  const B = PLAN + '3. A third step\n';
  quiet(await hook(sb, planInput(sb)));                                          // A at step 2
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 6 } }))); // B at step 6
  quiet(await hook(sb, planInput(sb)));                                          // a delayed retry of A (same step)
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 4 } })));                 // and one with another, still older, step
  let all = cards(sb);
  assert.equal(all.length, 2, 'no third card');
  assert.deepEqual(all.map(p => [p.plan === B, p.status]).sort(), [[false, 'cancelled'], [true, 'pending']]);
  // B is answered in the app (the user input moves past step 6): replaying B or A makes nothing
  sb.ls.convs.get(CID).lastUser = 8;
  await until(() => cards(sb).find(p => p.plan === B).status === 'terminal', 8000, 'B to close');
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 6 } })));
  quiet(await hook(sb, planInput(sb)));
  assert.equal(cards(sb).length, 2);
  // a real rewrite later (a later step) is a new card
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 12 } })));
  assert.equal(cards(sb).length, 3);
  assert.equal(cards(sb).filter(p => p.status === 'pending').length, 1);
  // dismissed here: a replay of that content makes nothing either
  const live = cards(sb).find(p => p.status === 'pending');
  assert.equal((await post(sb, `/api/prompts/${live.id}/cancel`, { reason: 'dismissed' })).status, 200);
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 12 } })));
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 10 } })));
  assert.equal(cards(sb).length, 3);
  assert.deepEqual(sb.ls.other, []);
});

test('a reply that comes before the watcher\'s first look still closes the card (the user-input index is noted when the card is made)', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 5, stepCount: 8 });
  await sb.start();
  const input = planInput(sb); delete input.stepIdx;   // the plan's step is not known
  quiet(await hook(sb, input));
  const p = cards(sb)[0];
  assert.equal(p.review.base, 5, 'noted by the server when the card was made');
  sb.ls.convs.get(CID).lastUser = 9;                   // the user replies at once
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the card to close');
  assert.deepEqual(sb.ls.other, []);
});

test('the app reports no lastUserInputStepIndex: a USER_INPUT step after the plan closes the card (GetCascadeTrajectorySteps from the plan step)', async t => {
  const sb = await sandbox(t);
  const types = ['CORTEX_STEP_TYPE_USER_INPUT', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', 'CORTEX_STEP_TYPE_CODE_ACTION', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'];
  sb.ls.convs.set(CID, { stepCount: 4, steps: types });  // no lastUser at all
  await sb.start();
  quiet(await hook(sb, planInput(sb)));                  // the plan is step 2
  const lists = sb.ls.lists;
  await until(() => sb.ls.lists >= lists + 3 && sb.ls.reads.length >= 2, 8000, 'a few rounds that read the steps');
  assert.ok(sb.ls.reads.every(n => n === 3), 'only the steps after the plan are read: ' + sb.ls.reads);
  assert.equal(cards(sb)[0].status, 'pending', 'the earlier user input is not a reply');
  const c = sb.ls.convs.get(CID); c.steps = [...types, 'CORTEX_STEP_TYPE_USER_INPUT']; c.stepCount = 5;
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the card to close');
  assert.deepEqual(sb.ls.other, []);
  // the same when the plan's step is not known: counted from the step count seen when the card was made
  const sb2 = await sandbox(t);
  sb2.ls.convs.set(CID, { stepCount: 4, steps: types });
  await sb2.start();
  const input = planInput(sb2); delete input.stepIdx;
  quiet(await hook(sb2, input));
  assert.equal(cards(sb2)[0].review.after, 4);
  const lists2 = sb2.ls.lists;
  await until(() => sb2.ls.lists >= lists2 + 2, 8000, 'rounds');
  assert.equal(cards(sb2)[0].status, 'pending');
  const c2 = sb2.ls.convs.get(CID); c2.steps = [...types, 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', 'CORTEX_STEP_TYPE_USER_INPUT']; c2.stepCount = 6;
  await until(() => cards(sb2)[0].status === 'terminal', 8000, 'the card to close');
});

test('a user-input step the app injected itself (source SYSTEM_SDK) never closes the card, on either path; the user\'s own message does', async t => {
  const SDK = { type: 'CORTEX_STEP_TYPE_USER_INPUT', source: 'CORTEX_STEP_SOURCE_SYSTEM_SDK' };
  const base = ['CORTEX_STEP_TYPE_USER_INPUT', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', 'CORTEX_STEP_TYPE_CODE_ACTION', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'];
  // primary path: lastUserInputStepIndex moves onto an injected input
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 0, stepCount: 4, steps: base });
  await sb.start();
  quiet(await hook(sb, planInput(sb)));                       // the plan is step 2
  const c = sb.ls.convs.get(CID); c.steps = [...base, SDK]; c.stepCount = 5; c.lastUser = 4;
  const reads = sb.ls.reads.length;
  await until(() => sb.ls.reads.length >= reads + 2, 8000, 'the watcher to look at the steps');
  assert.equal(cards(sb)[0].status, 'pending', 'an injected input is not the user');
  c.steps = [...base, SDK, 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', 'CORTEX_STEP_TYPE_USER_INPUT']; c.stepCount = 7; c.lastUser = 6;
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the user\'s own message to close the card');
  assert.deepEqual(sb.ls.other, []);
  // the index cannot be confirmed (the steps cannot be read): the card stays open
  const sb2 = await sandbox(t);
  sb2.ls.convs.set(CID, { lastUser: 0, stepCount: 4, steps: base });
  await sb2.start();
  quiet(await hook(sb2, planInput(sb2)));
  const c2 = sb2.ls.convs.get(CID); c2.lastUser = 6; c2.stepCount = 7; c2.steps = 'not-a-list';
  const lists = sb2.ls.lists;
  await until(() => sb2.ls.lists >= lists + 3, 8000, 'rounds');
  assert.equal(cards(sb2)[0].status, 'pending');
  // fallback path (no lastUserInputStepIndex): an injected input does not close it either
  const sb3 = await sandbox(t);
  sb3.ls.convs.set(CID, { stepCount: 4, steps: base });
  await sb3.start();
  quiet(await hook(sb3, planInput(sb3)));
  const c3 = sb3.ls.convs.get(CID); c3.steps = [...base, SDK]; c3.stepCount = 5;
  const reads3 = sb3.ls.reads.length;
  await until(() => sb3.ls.reads.length >= reads3 + 2, 8000, 'the watcher to read the steps');
  assert.equal(cards(sb3)[0].status, 'pending');
  c3.steps = [...base, SDK, 'CORTEX_STEP_TYPE_USER_INPUT']; c3.stepCount = 6;
  await until(() => cards(sb3)[0].status === 'terminal', 8000, 'the user\'s own message to close the card');
});

test('no clock ends a review: after a long absence the card is unavailable, then waits again when the conversation is back', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 0, stepCount: 4 });
  await sb.start();
  quiet(await hook(sb, planInput(sb)));
  sb.ls.convs.delete(CID);
  await until(() => cards(sb)[0].review.availability === 'missing', 30000, 'unavailable');
  // the server stops, a month passes, it starts again
  sb.server.kill(); await new Promise(r => sb.server.once('exit', r));
  const file = path.join(sb.home, 'state', 'prompts.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const p of j.items) p.at = new Date(Date.now() - 30 * 86400_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(j));
  await sb.start();
  sb.ls.convs.set(CID, { lastUser: 0, stepCount: 4 });
  await until(() => cards(sb)[0].review.availability !== 'missing', 30000, 'available again'); // a slow runner once needed over 10 s
  await sleep(1500);
  assert.equal(cards(sb)[0].status, 'pending');
});

// ---------- the hook never holds a feedback write ----------
test('away mode: a write that asks for feedback is never held, however it fares (recognised, rejected, tracking unreadable), and prints nothing', async t => {
  const sb = await sandbox(t);
  await sb.start();
  // away mode holds ordinary writes only while the interface cannot be reached (ruling P36): take the app away for the control below
  const state = path.join(sb.home, 'state', 'antigravity-rpc.json');
  fs.rmSync(path.join(sb.data, 'daemon', 'hub_1.json'));
  await until(() => { try { return JSON.parse(fs.readFileSync(state, 'utf8')).reason === 'no_hub'; } catch { return false; } }, 12000, 'the interface to be unreachable');
  const f = path.join(sb.home, 'config.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.prompts = { ...c.prompts, antigravity: { ask: 'parallel', permissions: 'away', idleMinutes: 1 } }; fs.writeFileSync(f, JSON.stringify(c));
  const away = { MYDASH_TEST_HOOKS: '1', MYDASH_TEST_IDLE_SECONDS: '99999', MYDASH_TEST_ASK_WAIT_MS: '1500' };
  const permissions = () => storeOf(sb).filter(p => p.kind === 'permission');
  // the control: an ordinary write is held for approval in this mode (a permission prompt appears; no answer, so nothing is printed)
  const ordinary = planInput(sb, { args: { ArtifactMetadata: undefined, Path: path.join(sb.work, 'notes.txt') } });
  quiet(await hook(sb, ordinary, away));
  assert.equal(permissions().length, 1, 'away mode holds ordinary writes');
  fs.writeFileSync(path.join(sb.home, 'state', 'agents', CID2 + '.json'), '{broken');           // tracking cannot be read
  const t0 = Date.now();
  for (const input of [
    planInput(sb),                                                                              // recognised
    planInput(sb, { args: { Path: path.join(sb.work, 'plan.md') } }),                           // rejected: outside brain
    planInput(sb, { file: 'plan.txt' }),                                                        // rejected: not .md
    planInput(sb, { id: CID2 }),                                                                // tracking unreadable
    planInput(sb, { args: { Content: ' ' } }),                                                  // nothing to show
    planInput(sb, { args: { ArtifactMetadata: { RequestFeedback: 'yes' } } }),                  // not exactly true, but it asks for feedback
  ]) quiet(await hook(sb, input, away));
  assert.ok(Date.now() - t0 < 6000, 'nothing waited for an answer');
  assert.equal(permissions().length, 1, 'no permission prompt for any feedback write');
  assert.equal(cards(sb).length, 1, 'only the recognised plan made a card');
});

test('a server that never answers: the hook gives up in a few seconds, prints nothing, exits 0', async t => {
  const sb = await sandbox(t);
  const stuck = http.createServer(() => {});               // accepts and never replies
  await new Promise(r => stuck.listen(0, '127.0.0.1', r));
  t.after(() => { stuck.closeAllConnections?.(); stuck.close(); });
  const t0 = Date.now();
  const r = await hook(sb, planInput(sb), { MYDASH_PORT: String(stuck.address().port) });
  quiet(r);
  const took = Date.now() - t0;
  assert.ok(took >= 2500 && took < 5000, 'bounded by the 3 s call timeout, took ' + took);
});

test('a symlinked brain folder (or data root below it) makes no card', async t => {
  const sb = await sandbox(t);
  await sb.start();
  const real = path.join(sb.root, 'brain-real');
  fs.renameSync(path.join(sb.data, 'brain'), real);
  symlinkDir(real, path.join(sb.data, 'brain'));
  quiet(await hook(sb, planInput(sb)));
  assert.deepEqual(cards(sb), []);
  // the server applies the same rule when the request comes from somewhere else
  const review = { cascadeId: CID, path: path.join(sb.brain(CID), 'implementation_plan.md'), hash: 'e'.repeat(64), stepIndex: 2 };
  const r = await post(sb, '/api/prompts', { tool: 'antigravity', kind: 'plan', session: CID, payload: { plan: PLAN }, review });
  assert.equal(r.status, 400);
  // a data root that is itself a link is fine (it is resolved): the card's path is the canonical one
  fs.rmSync(path.join(sb.data, 'brain')); fs.renameSync(real, path.join(sb.data, 'brain'));
  const viaLink = path.join(sb.root, 'agy-link');
  symlinkDir(sb.data, viaLink);
  quiet(await hook(sb, planInput(sb), { MYDASH_ANTIGRAVITY_DATA: viaLink }));
  assert.equal(cards(sb).length, 1);
  // the native real path: on Windows the JS fs.realpathSync keeps 8.3 short names (RUNNER~1), the canonical path does not
  assert.equal(cards(sb)[0].review.path, path.join(fs.realpathSync.native(sb.data), 'brain', CID, 'implementation_plan.md'));
  quiet(await hook(sb, planInput(sb)));                                                         // the same file by its plain path
  assert.equal(cards(sb).length, 1, 'two spellings of one file are one card');
});

// ---------- unknown stays unknown ----------
test('neither the plan step nor a baseline is known: the plan\'s own step is found; a reply after it closes the card, the original request never does', async t => {
  const sb = await sandbox(t);
  const PATH = path.join(sb.brain(CID), 'implementation_plan.md');
  const write = { Path: PATH, Content: PLAN, ArtifactMetadata: { RequestFeedback: true } };
  const upto = ['CORTEX_STEP_TYPE_USER_INPUT', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', { type: 'CORTEX_STEP_TYPE_CODE_ACTION', write }, 'CORTEX_STEP_TYPE_PLANNER_RESPONSE'];
  // the interface cannot be asked when the card is made, no plan step from the hook, and the user replies before the first poll
  sb.ls.convs.set(CID, { stepCount: null, steps: [...upto, 'CORTEX_STEP_TYPE_USER_INPUT'] });   // no step count, no user-input index at all
  sb.ls.listStatus = 500;
  await sb.start();
  const input = planInput(sb); delete input.stepIdx;
  quiet(await hook(sb, input));
  const r = cards(sb)[0].review;
  assert.ok(r.stepIndex === null && r.base === undefined && r.after === undefined, 'nothing known: ' + JSON.stringify(r));
  sb.ls.listStatus = 200;
  await until(() => cards(sb)[0].status === 'terminal', 10000, 'the card to close once the plan step is found');
  assert.equal(cards(sb)[0].review.found, 2);
  assert.ok(sb.ls.reads.includes(0), 'the conversation was read from the start to find the plan');
  assert.deepEqual(sb.ls.other, []);
  // the same, but nobody replied: the user\'s original request (step 0) is not a reply, and an absent step count is not zero
  const sb2 = await sandbox(t);
  sb2.ls.convs.set(CID, { stepCount: null, steps: upto });
  await sb2.start();
  const input2 = planInput(sb2); delete input2.stepIdx;
  quiet(await hook(sb2, input2));
  assert.ok(cards(sb2)[0].review.after === undefined, 'an absent step count stays unknown');
  await until(() => sb2.ls.reads.length >= 1, 8000, 'a read');
  await sleep(1500);
  assert.equal(cards(sb2)[0].status, 'pending');
  // the plan\'s step cannot be found (no write of this file in the steps): nothing is guessed, even with a user message in the list
  const sb3 = await sandbox(t);
  sb3.ls.convs.set(CID, { stepCount: null, steps: ['CORTEX_STEP_TYPE_USER_INPUT', 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', { type: 'CORTEX_STEP_TYPE_CODE_ACTION', write: { ...write, Path: path.join(sb3.brain(CID), 'other.md') } }, 'CORTEX_STEP_TYPE_USER_INPUT'] });
  await sb3.start();
  const input3 = planInput(sb3); delete input3.stepIdx;
  quiet(await hook(sb3, input3));
  await until(() => sb3.ls.reads.length >= 1, 8000, 'a read');
  await sleep(1500);
  assert.equal(cards(sb3)[0].status, 'pending');
});

// ---------- versions ----------
test('A(2), A(6), then B(4): the duplicate A moved the newest step, so B is stale; a dismissed A replayed at its step makes nothing', async t => {
  const sb = await sandbox(t);
  await sb.start();
  const B = PLAN + '3. Another step\n';
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 2 } })));
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 6 } })));
  assert.equal(cards(sb).length, 1);
  assert.equal(cards(sb)[0].review.stepIndex, 6, 'the card asks from the later write');
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 4 } })));
  assert.equal(cards(sb).length, 1, 'B at step 4 is older than the newest step 6');
  assert.equal(cards(sb)[0].status, 'pending');
  const a = cards(sb)[0];
  assert.equal((await post(sb, `/api/prompts/${a.id}/cancel`, { reason: 'dismissed' })).status, 200);
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 6 } })));   // the same delivery again
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 5 } })));
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 4 } })));
  assert.equal(cards(sb).length, 1, 'nothing new');
  // a later write of that content is a new plan
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 9 } })));
  assert.equal(cards(sb).length, 2);
  // the record outlives the cards
  const rec = JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'plan-versions.json'), 'utf8')).records;
  assert.equal(Object.values(rec)[0].newest, 9);
});

test('the same file under another spelling of its name is one plan', async t => {
  const sb = await sandbox(t);
  await sb.start();
  quiet(await hook(sb, planInput(sb, { file: 'Plan.md' })));
  quiet(await hook(sb, planInput(sb, { file: 'plan.md' })));
  quiet(await hook(sb, planInput(sb, { file: 'PLAN.MD' })));
  assert.equal(cards(sb).length, 1);
  const NEW = PLAN + '3. More\n';
  quiet(await hook(sb, planInput(sb, { file: 'plan.MD', args: { Content: NEW }, top: { stepIdx: 5 } })));
  assert.deepEqual(cards(sb).map(p => p.status).sort(), ['cancelled', 'pending']);
});

// ---------- the reads stay off the mirroring ----------
test('five stalled review reads delay neither the mirroring of a question nor the interface state file', async t => {
  const sb = await sandbox(t);
  const qStep = { stepIndex: 3, step: { type: 'CORTEX_STEP_TYPE_ASK_QUESTION', status: 'CORTEX_STEP_STATUS_WAITING',
    metadata: { toolCall: { name: 'ask_question' }, sourceTrajectoryStepInfo: { trajectoryId: TID, stepIndex: 3, cascadeId: CID2 } },
    requestedInteraction: { askQuestion: { questions: [{ question: 'Pick a fruit', options: [{ id: '1', text: 'Apple' }, { id: '2', text: 'Banana' }] }] } } } };
  sb.ls.convs.set(CID, { lastUser: 9, stepCount: 12 });   // the user's index is past every plan: each card needs a read
  sb.ls.convs.set(CID2, { lastUser: 0, stepCount: 4 });
  // Every read stalls from the start: a read answered while the five cards are still being made (a slow machine) would close its
  // card (the made-up steps hold the user's reply at step 9), and the cards must all stay open for the reads to keep stalling.
  sb.ls.holdSteps = true;
  await sb.start();
  for (let i = 0; i < 5; i++) quiet(await hook(sb, planInput(sb, { file: `plan_${i}.md`, top: { stepIdx: 2 } })));
  assert.equal(cards(sb).length, 5);
  // a read the watcher is still waiting for (not one it already gave up on) when the question appears
  await until(() => sb.ls.heldSteps.some(h => h.live), 8000, 'a live stalled read');
  const t0 = Date.now(), reads0 = sb.ls.reads.length;
  sb.ls.convs.get(CID2).waiting = [qStep];                // a question starts waiting while the reads hang
  assert.ok(sb.ls.heldSteps.some(h => h.live), 'a read was stalled, and waited for, when the question appeared');
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'antigravity-rpc.json'), 'utf8')); } catch { return null; } };
  // What blocking would look like: a run of review reads takes up to 3 s (two reads, 2.5 s timeout), so a round that waited for it
  // would write the state file about every 4 s and could see a new question up to 4 s late, in every round. Not blocked, a round
  // comes every second. Watch a window of 8 s (two blocked rounds at least): the state file is rewritten often and never gets old,
  // and the question is mirrored early; the bounds leave a slow machine room and stay below what one blocked round would cause.
  const WINDOW = 8000;
  let worst = 0, mirroredAt = 0; const beats = new Set();
  while (Date.now() - t0 < WINDOW) {
    const s = state();
    if (s?.at) { beats.add(s.at); worst = Math.max(worst, Date.now() - Date.parse(s.at)); }
    if (!mirroredAt && storeOf(sb).some(p => p.kind === 'question' && p.tool === 'antigravity')) mirroredAt = Date.now() - t0;
    await sleep(100);
  }
  const took = Date.now() - t0;
  assert.ok(mirroredAt > 0 && mirroredAt < 3500, 'the question was mirrored within ' + mirroredAt + ' ms');
  assert.ok(worst < 3500, 'the state file was never older than ' + worst + ' ms');
  assert.ok(beats.size >= 4, 'the state file was rewritten ' + beats.size + ' times in ' + took + ' ms');
  // one run of reads at a time, at most two reads per run and a run lasts until its reads time out: bounded, never one per card per round
  const reads = sb.ls.reads.length - reads0;
  assert.ok(reads >= 1, 'the review reads went on during the window (and stalled again): ' + reads);
  assert.ok(reads <= 2 * (Math.ceil(took / 2500) + 1), 'a bounded number of reads: ' + reads + ' in ' + took + ' ms');
  assert.equal(cards(sb).filter(p => p.status === 'pending').length, 5, 'no stalled read closed a card');
});

// ---------- round 3 ----------
const wstep = (sb, content = PLAN, id = CID, file = 'implementation_plan.md') => ({ type: 'CORTEX_STEP_TYPE_CODE_ACTION', write: { Path: path.join(sb.brain(id), file), Content: content, ArtifactMetadata: { RequestFeedback: true } } });
const P = 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', U = 'CORTEX_STEP_TYPE_USER_INPUT';
const noUnknown = input => { const x = planInput(input.sb, input.opts); delete x.stepIdx; return x; };

test('the plan-step locator needs the content: no content, other content or several equal writes are not the plan\'s step', async t => {
  const sb = await sandbox(t);
  const was = process.env.MYDASH_ANTIGRAVITY_DATA; process.env.MYDASH_ANTIGRAVITY_DATA = sb.data; t.after(() => { if (was === undefined) delete process.env.MYDASH_ANTIGRAVITY_DATA; else process.env.MYDASH_ANTIGRAVITY_DATA = was; });
  const file = fs.realpathSync(path.join(sb.brain(CID))) + path.sep + 'implementation_plan.md';
  const review = { cascadeId: CID, path: file, hash: planHash(PLAN) };
  const step = (args, at) => ({ type: 'CORTEX_STEP_TYPE_CODE_ACTION', metadata: { toolCall: { name: 'write_file', argumentsJson: JSON.stringify(args) }, sourceTrajectoryStepInfo: { stepIndex: at } } });
  const mine = { Path: file, Content: PLAN };
  assert.equal(planStepOf([step(mine, 2)], review), 2);
  assert.equal(planStepOf([step({ Path: file }, 2)], review), null, 'a write with no content');
  assert.equal(planStepOf([step({ Path: file, Content: PLAN + 'x' }, 2)], review), null, 'other content');
  assert.equal(planStepOf([step({ ...mine, Path: path.join(sb.brain(CID), 'other.md') }, 2)], review), null, 'another file');
  assert.equal(planStepOf([step(mine, 2), step(mine, 5)], review), 'ambiguous');
  assert.equal(planStepOf([step({ Path: file, Content: PLAN + 'x' }, 2), step(mine, 5)], review), 5);
  assert.equal(planStepOf([step(mine, 2), step({ ...mine, Path: path.join(path.dirname(file), 'IMPLEMENTATION_PLAN.MD') }, 5)], review), 'ambiguous', 'another spelling of the same file');
});

test('a negative step index is not a step: the locator does not find it, and the user\'s original request never closes the card', async t => {
  const sb = await sandbox(t);
  const was = process.env.MYDASH_ANTIGRAVITY_DATA; process.env.MYDASH_ANTIGRAVITY_DATA = sb.data; t.after(() => { if (was === undefined) delete process.env.MYDASH_ANTIGRAVITY_DATA; else process.env.MYDASH_ANTIGRAVITY_DATA = was; });
  const file = fs.realpathSync(path.join(sb.brain(CID))) + path.sep + 'implementation_plan.md';
  const review = { cascadeId: CID, path: file, hash: planHash(PLAN) };
  const step = (args, at) => ({ type: 'CORTEX_STEP_TYPE_CODE_ACTION', metadata: { toolCall: { name: 'write_file', argumentsJson: JSON.stringify(args) }, sourceTrajectoryStepInfo: { stepIndex: at } } });
  const mine = { Path: file, Content: PLAN };
  assert.equal(planStepOf([step(mine, -1)], review), null, 'index -1');
  assert.equal(planStepOf([step(mine, -7)], review, 3), null, 'a negative index is not replaced by the offset');
  assert.equal(planStepOf([step(mine, -1), step(mine, 5)], review), 5);
  // end to end: the plan's write reports step -1, no step from the hook, no baseline; the only user input is the original request
  sb.ls.convs.set(CID, { stepCount: null, steps: [U, P, { ...wstep(sb), at: -1 }, P] });
  await sb.start();
  quiet(await hook(sb, noUnknown({ sb })));
  await until(() => sb.ls.reads.length >= 1, 8000, 'a read');
  await sleep(1500);
  assert.equal(cards(sb)[0].status, 'pending', 'the request at step 0 is not a reply');
  assert.equal(cards(sb)[0].review.found, undefined);
});

// in-process planFile tests: the data root comes from the environment; every fs call planFile makes can be watched or hooked
function dataRoot(t, prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); // the JS realpath, as the other tests: 8.3 names stay on Windows
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'agy-data');
  fs.mkdirSync(path.join(data, 'brain', CID), { recursive: true });
  const was = process.env.MYDASH_ANTIGRAVITY_DATA; process.env.MYDASH_ANTIGRAVITY_DATA = data;
  t.after(() => { if (was === undefined) delete process.env.MYDASH_ANTIGRAVITY_DATA; else process.env.MYDASH_ANTIGRAVITY_DATA = was; setPlanFsForTests(null); });
  return { root, data, at: (base, ...rest) => path.join(base, 'brain', CID, ...rest) };
}
// fs with hooks: before(op, path) runs before each lstat / stat / realpath / realpath.native call (and may change the disk)
function hookedFs(before) {
  const wrap = (op, fn) => (p, ...a) => { before(op, String(p)); return fn(p, ...a); };
  return { ...fs, lstatSync: wrap('lstat', fs.lstatSync), statSync: wrap('stat', fs.statSync), existsSync: wrap('exists', fs.existsSync),
    realpathSync: Object.assign(wrap('realpath', fs.realpathSync), { native: wrap('realpath.native', fs.realpathSync.native) }) };
}
const writeStep = (Path, i) => ({ type: 'CORTEX_STEP_TYPE_CODE_ACTION', metadata: { toolCall: { name: 'write_file', argumentsJson: JSON.stringify({ Path, Content: PLAN }) }, sourceTrajectoryStepInfo: { stepIndex: i } } });

test('the data root under the spellings it really has (as configured, its real path, the folder behind a link) is one canonical path; a link inside brain is still refused', t => {
  const { root, data, at } = dataRoot(t, 'foliopier-agy-spell-');
  const canon = at(fs.realpathSync.native(data), 'plan.md');
  assert.equal(planFile(at(data, 'plan.md'), CID), canon, 'the root as configured');
  assert.equal(planFile(at(fs.realpathSync.native(data), 'plan.md'), CID), canon, 'the root by its native real path');
  const link = path.join(root, 'agy-link');
  try { symlinkDir(data, link); } catch { t.skip('directory links are not available here'); return; }
  process.env.MYDASH_ANTIGRAVITY_DATA = link;
  assert.equal(planFile(at(data, 'plan.md'), CID), canon, 'the root configured as a link, the file by the folder behind it');
  assert.equal(planFile(at(link, 'plan.md'), CID), canon, 'both through the link');
  process.env.MYDASH_ANTIGRAVITY_DATA = data;
  assert.equal(planFile(at(link, 'plan.md'), CID), null, 'another link to the root is not the configured root: not looked up');
  // another case of the root's own name, on a file system that ignores case (macOS, Windows usually); the drive letter on Windows
  const upper = path.join(root, 'AGY-DATA');
  if (process.platform !== 'linux' && fs.existsSync(upper)) assert.equal(planFile(at(upper, 'plan.md'), CID), canon, 'another case of the root folder');
  if (process.platform === 'win32' && /^[A-Za-z]:/.test(data)) {
    const flip = data[0] === data[0].toUpperCase() ? data[0].toLowerCase() : data[0].toUpperCase();
    assert.equal(planFile(at(flip + data.slice(1), 'plan.md'), CID), canon, 'another case of the drive letter');
  }
  // the card's path spelled one way, the conversation's write another: still the plan's step
  process.env.MYDASH_ANTIGRAVITY_DATA = link;
  const review = { cascadeId: CID, path: at(link, 'plan.md'), hash: planHash(PLAN) };
  assert.equal(planStepOf([writeStep(at(data, 'plan.md'), 4)], review), 4);
  assert.equal(planStepOf([writeStep(at(data, 'other.md'), 4)], review), null, 'another file is not the plan');
  // a link inside brain/<id> that leads back to the root
  symlinkDir(data, at(data, 'loop'));
  assert.equal(planFile(at(data, 'loop', 'brain', CID, 'plan.md'), CID), null);
  assert.equal(planFile(at(link, 'loop', 'brain', CID, 'plan.md'), CID), null);
  assert.equal(planStepOf([writeStep(at(data, 'loop', 'brain', CID, 'plan.md'), 4)], review), null);
});

test('the root is found by the path alone: other drives, UNC shares and \\\\?\\ / \\\\.\\ prefixes are refused unless the root uses them (simulated Windows paths)', () => {
  const W = { p: path.win32, fold: true };
  const parts = (file, roots, o = W) => lexicalParts(file, roots, o)?.parts ?? null;
  const conv = ['brain', CID, 'plan.md'];
  assert.deepEqual(parts(`C:\\Users\\demo\\agy\\brain\\${CID}\\plan.md`, ['C:\\Users\\demo\\agy']), conv);
  assert.deepEqual(parts(`c:\\USERS\\demo\\agy\\brain\\${CID}\\plan.md`, ['C:\\Users\\demo\\agy']), conv, 'drive letter and folder case');
  assert.equal(lexicalParts(`c:\\USERS\\demo\\agy\\brain\\${CID}\\plan.md`, ['C:\\Users\\demo\\agy'], W).exact, false, 'a case match is marked, so it is confirmed on disk');
  for (const other of [`D:\\Users\\demo\\agy\\brain\\${CID}\\plan.md`, `\\\\server\\share\\Users\\demo\\agy\\brain\\${CID}\\plan.md`,
    `\\\\?\\C:\\Users\\demo\\agy\\brain\\${CID}\\plan.md`, `\\\\.\\C:\\Users\\demo\\agy\\brain\\${CID}\\plan.md`,
    `\\\\?\\UNC\\server\\share\\Users\\demo\\agy\\brain\\${CID}\\plan.md`, `C:\\Users\\demo\\agy2\\brain\\${CID}\\plan.md`, `C:\\Users\\demo\\brain\\${CID}\\plan.md`])
    assert.equal(parts(other, ['C:\\Users\\demo\\agy']), null, other);
  // a root at the top of a drive or of a share
  assert.deepEqual(parts(`C:\\brain\\${CID}\\plan.md`, ['C:\\']), conv);
  assert.deepEqual(parts(`\\\\server\\share\\brain\\${CID}\\plan.md`, ['\\\\server\\share']), conv);
  assert.deepEqual(parts(`\\\\SERVER\\share\\brain\\${CID}\\plan.md`, ['\\\\server\\share\\']), conv);
  assert.equal(parts(`\\\\other\\share\\brain\\${CID}\\plan.md`, ['\\\\server\\share']), null);
  assert.equal(parts(`C:\\brain\\${CID}\\plan.md`, ['\\\\server\\share']), null);
  // the extended forms are accepted only in the very same form as the root
  assert.deepEqual(parts(`\\\\?\\UNC\\server\\share\\agy\\brain\\${CID}\\plan.md`, ['\\\\?\\UNC\\server\\share\\agy']), conv);
  assert.equal(parts(`\\\\server\\share\\agy\\brain\\${CID}\\plan.md`, ['\\\\?\\UNC\\server\\share\\agy']), null);
  assert.equal(parts(`\\\\?\\UNC\\other\\share\\agy\\brain\\${CID}\\plan.md`, ['\\\\?\\UNC\\server\\share\\agy']), null);
  assert.deepEqual(parts(`\\\\?\\C:\\agy\\brain\\${CID}\\plan.md`, ['\\\\?\\C:\\agy']), conv);
  // POSIX: whole segments, exact case unless told otherwise
  const X = { p: path.posix, fold: false };
  assert.deepEqual(parts(`/srv/agy/brain/${CID}/plan.md`, ['/srv/agy'], X), conv);
  assert.equal(parts(`/srv/agy2/brain/${CID}/plan.md`, ['/srv/agy'], X), null);
  assert.equal(parts(`/srv/AGY/brain/${CID}/plan.md`, ['/srv/agy'], X), null);
  assert.deepEqual(parts(`/brain/${CID}/plan.md`, ['/'], X), conv);
});

test('planFile touches nothing outside the configured root: a path elsewhere is refused before any file-system call', t => {
  const { root, data, at } = dataRoot(t, 'foliopier-agy-lex-');
  const touched = [];
  setPlanFsForTests(hookedFs((op, p) => touched.push(p)));
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(at(elsewhere), { recursive: true });
  assert.equal(planFile(at(elsewhere, 'plan.md'), CID), null);
  assert.equal(planFile(path.join(path.parse(root).root, 'brain', CID, 'plan.md'), CID), null);
  const real = fs.realpathSync.native(data);
  const inside = p => [data, real].some(r => p === r || p.startsWith(r + path.sep));
  assert.deepEqual(touched.filter(p => !inside(p)), [], 'only the configured root and what is below it were looked at');
  assert.ok(touched.length >= 1, 'the configured root itself was looked at');
});

test('a folder swapped for a link to the outside while planFile checks is never returned (file there or not)', t => {
  for (const withFile of [false, true]) {
    const { root, data, at } = dataRoot(t, 'foliopier-agy-race-');
    const outside = path.join(root, 'outside'); fs.mkdirSync(outside);
    if (withFile) { fs.writeFileSync(at(data, 'plan.md'), PLAN); fs.writeFileSync(path.join(outside, 'plan.md'), PLAN); }
    const conv = at(fs.realpathSync.native(data));
    let swapped = false;
    // right after the checks, when the path is resolved: brain/<id> becomes a link to a folder outside
    setPlanFsForTests(hookedFs((op, p) => {
      if (swapped || op !== 'realpath.native' || !(p === conv || p.startsWith(conv + path.sep))) return;
      swapped = true;
      fs.renameSync(conv, conv + '-old');
      symlinkDir(outside, conv);
    }));
    assert.equal(planFile(at(data, 'plan.md'), CID), null, withFile ? 'the file' : 'no file yet');
    assert.ok(swapped, 'the swap happened');
  }
});

test('a folder replaced by another real folder while planFile checks is refused (the checked chain changed)', t => {
  for (const withFile of [false, true]) {
    const { data, at } = dataRoot(t, 'foliopier-agy-race2-');
    if (withFile) fs.writeFileSync(at(data, 'plan.md'), PLAN);
    const conv = at(fs.realpathSync.native(data));
    let swapped = false;
    setPlanFsForTests(hookedFs((op, p) => {
      if (swapped || op !== 'realpath.native' || !(p === conv || p.startsWith(conv + path.sep))) return;
      swapped = true;
      fs.renameSync(conv, conv + '-old'); fs.mkdirSync(conv); // the same name, another folder
      if (withFile) fs.writeFileSync(path.join(conv, 'plan.md'), PLAN);
    }));
    assert.equal(planFile(at(data, 'plan.md'), CID), null, withFile ? 'the file' : 'no file yet');
    assert.ok(swapped, 'the swap happened');
  }
});

test('a missing folder or file that appears while planFile checks: a link is refused, a real folder or file is accepted', t => {
  // a sub-folder that does not exist yet is checked again before planFile returns: whatever appeared there meanwhile must be a real
  // folder (a regular file for the last segment), not a link, and resolve inside the conversation folder
  const cases = [
    ['a link to the outside as the sub-folder', (conv, outside) => symlinkDir(outside, path.join(conv, 'sub')), null],
    ['a link inside the conversation folder as the sub-folder', conv => { fs.mkdirSync(path.join(conv, 'real')); symlinkDir(path.join(conv, 'real'), path.join(conv, 'sub')); }, null],
    ['a file where the sub-folder goes', conv => fs.writeFileSync(path.join(conv, 'sub'), 'x'), null],
    ['a real sub-folder', conv => fs.mkdirSync(path.join(conv, 'sub')), 'ok'],
    ['a real sub-folder and the plan file in it', conv => { fs.mkdirSync(path.join(conv, 'sub')); fs.writeFileSync(path.join(conv, 'sub', 'plan.md'), PLAN); }, 'ok'],
    ['a real sub-folder with a folder named like the plan', conv => { fs.mkdirSync(path.join(conv, 'sub', 'plan.md'), { recursive: true }); }, null],
  ];
  for (const [what, appear, want] of cases) {
    const { root, data, at } = dataRoot(t, 'foliopier-agy-appear-');
    const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'plan.md'), PLAN);
    const conv = at(fs.realpathSync.native(data));
    let done = false;
    // when planFile resolves the deepest part that exists (the conversation folder), the missing sub-folder appears
    setPlanFsForTests(hookedFs((op, p) => { if (!done && op === 'realpath.native' && p === conv) { done = true; appear(conv, outside); } }));
    const got = planFile(at(data, 'sub', 'plan.md'), CID);
    assert.ok(done, what + ': it appeared during the check');
    assert.equal(got, want ? path.join(conv, 'sub', 'plan.md') : null, what);
  }
});

test('a configured root whose real path is in another namespace is refused (simulated Windows paths)', () => {
  const W = { p: path.win32 };
  // the configured spelling decides the namespace; a real path elsewhere makes the configuration unusable for plans
  assert.equal(rootSpellings('C:\\agy', 'D:\\data', 'D:\\data', W), null, 'C: resolving to D:');
  assert.equal(rootSpellings('C:\\agy', 'C:\\agy', 'D:\\data', W), null, 'the JS real path on another drive');
  assert.equal(rootSpellings('\\\\?\\UNC\\server\\share\\agy', '\\\\server\\share\\agy', '\\\\server\\share\\agy', W), null, 'extended UNC resolving to plain UNC');
  assert.equal(rootSpellings('\\\\server\\share\\agy', '\\\\other\\share\\agy', '\\\\server\\share\\agy', W), null, 'another share');
  assert.equal(rootSpellings('C:\\agy', '\\\\server\\share\\agy', 'C:\\agy', W), null, 'a drive resolving to a share');
  assert.deepEqual(rootSpellings('C:\\Users\\RUNNER~1\\agy', 'C:\\Users\\runneradmin\\agy', 'C:\\Users\\RUNNER~1\\agy', W),
    ['C:\\Users\\RUNNER~1\\agy', 'C:\\Users\\runneradmin\\agy', 'C:\\Users\\RUNNER~1\\agy'], 'an 8.3 name on the same drive');
  assert.deepEqual(rootSpellings('c:\\agy', 'C:\\agy', 'c:\\agy', W), ['c:\\agy', 'C:\\agy', 'c:\\agy'], 'the drive letter in another case');
  assert.deepEqual(rootSpellings('\\\\SERVER\\share\\agy', '\\\\server\\share\\agy', null, W), ['\\\\SERVER\\share\\agy', '\\\\server\\share\\agy'], 'no JS real path: the other two');
  // POSIX: one namespace
  assert.deepEqual(rootSpellings('/srv/agy', '/data/agy', '/data/agy', { p: path.posix }), ['/srv/agy', '/data/agy', '/data/agy']);
});

test('a card\'s stored path that became a link after the card was made never matches another file', t => {
  // twice: with the link, and as on Windows without the right to make file links (symlinkSync throws EPERM: plan.md stays absent)
  for (const canLink of [true, false]) {
    const { data, at } = dataRoot(t, 'foliopier-agy-stored-');
    const card = at(data, 'plan.md');
    const review = { cascadeId: CID, path: planFile(card, CID), hash: planHash(PLAN) };
    assert.ok(review.path, 'the card was made for plan.md');
    // later: plan.md is a link to other.md in the same folder, and the conversation writes the same content to other.md
    fs.writeFileSync(at(data, 'other.md'), PLAN);
    let linked = false;
    if (canLink) try { fs.symlinkSync(at(data, 'other.md'), card, 'file'); linked = true; } catch { /* EPERM on Windows without the right */ }
    assert.equal(planStepOf([writeStep(at(data, 'other.md'), 4)], review), null, 'the write to other.md is not the card\'s plan');
    assert.equal(planStepOf([writeStep(card, 4)], review), linked ? null : 4, linked ? 'nor the link itself' : 'without the link, the card\'s own file still matches');
  }
});

test('a recovered plan step counts like a reported one: A(found 6) then B(4) is stale; A(found 2) answered, then A(9) is a new card', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { stepCount: null, steps: [U, P, P, P, P, P, wstep(sb)] });   // the plan was written at step 6
  await sb.start();
  const B = PLAN + '3. Another step\n';
  quiet(await hook(sb, noUnknown({ sb })));
  await until(() => cards(sb)[0].review.found === 6, 10000, 'the plan step to be found');
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 4 } })));
  assert.equal(cards(sb).length, 1, 'B at step 4 is older than the recovered step 6');
  assert.equal(cards(sb)[0].status, 'pending');
  // second: found at 2, answered, then the same content again at 9
  const sb2 = await sandbox(t);
  sb2.ls.convs.set(CID, { stepCount: null, steps: [U, P, wstep(sb2), P, U] });
  await sb2.start();
  quiet(await hook(sb2, noUnknown({ sb: sb2 })));
  await until(() => cards(sb2)[0].status === 'terminal', 12000, 'the card to close');
  assert.equal(cards(sb2)[0].review.found, 2);
  quiet(await hook(sb2, planInput(sb2, { top: { stepIdx: 9 } })));
  assert.equal(cards(sb2).length, 2, 'the answered plan was at step 2; a write at step 9 is a new card');
  assert.equal(cards(sb2).filter(p => p.status === 'pending').length, 1);
});

test('a read that was out while the card changed is discarded: the same plan written again does not get closed by the old read', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 5, stepCount: 10, steps: [U, P, wstep(sb), P, P, U, P, P, P, P] });
  await sb.start();
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 2 } })));
  sb.ls.holdSteps = true;
  await until(() => sb.ls.heldSteps.length >= 1, 8000, 'a read for the card at step 2');
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 6 } })));                   // the same plan again: the card now asks from step 6
  assert.equal(cards(sb)[0].review.stepIndex, 6);
  sb.ls.convs.get(CID).lastUser = 5;                                              // a reply at step 5 answered the version at step 2
  sb.ls.releaseSteps();                                                           // the old read comes back with it
  await sleep(1800);
  assert.equal(cards(sb).length, 1);
  assert.equal(cards(sb)[0].status, 'pending', 'that reply is not an answer to the write at step 6');
  // a reply after step 6 still closes it
  const c = sb.ls.convs.get(CID); c.steps = [...c.steps, U]; c.lastUser = 10; c.stepCount = 11;
  await until(() => cards(sb)[0].status === 'terminal', 8000, 'the card to close on a later reply');
});

test('a read that was out while the conversation went missing is discarded: an unavailable card is never answered by it (P28)', async t => {
  const sb = await sandbox(t);
  sb.ls.convs.set(CID, { lastUser: 5, stepCount: 10, steps: [U, P, wstep(sb), P, P, U, P, P, P, P] });
  await sb.start();
  sb.ls.holdSteps = true;
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 2 } })));
  await until(() => sb.ls.heldSteps.length >= 1, 8000, 'a read for the card at step 2');
  sb.ls.convs.delete(CID);                                                        // a good list without the conversation
  await until(() => cards(sb)[0].review.availability === 'missing', 8000, 'unavailable');
  sb.ls.releaseSteps();                                                           // the old read comes back with the reply at step 5
  await sleep(1800);
  assert.equal(cards(sb).length, 1);
  assert.equal(cards(sb)[0].status, 'pending', 'missing is not proof of anything; the old read is not fresh evidence');
  assert.equal(cards(sb)[0].review.availability, 'missing');
  let rec = {}; try { rec = JSON.parse(fs.readFileSync(path.join(sb.home, 'state', 'plan-versions.json'), 'utf8')).records; } catch {}
  for (const r of Object.values(rec)) assert.equal(r.closed?.[cards(sb)[0].review.hash], undefined, 'no version stamped as answered');
  assert.deepEqual(sb.ls.other, []);
});

test('a superseded plan replayed without a step makes nothing: A(2), B(6), then A with no step', async t => {
  const sb = await sandbox(t);
  await sb.start();
  const B = PLAN + '3. Another step\n';
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 2 } })));
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 6 } })));
  const noStep = planInput(sb); delete noStep.stepIdx;
  quiet(await hook(sb, noStep));
  assert.equal(cards(sb).length, 2);
  assert.deepEqual(cards(sb).map(p => [p.plan === B, p.status]).sort(), [[false, 'cancelled'], [true, 'pending']]);
  // and after B is dismissed too, the same
  const b = cards(sb).find(p => p.plan === B);
  await post(sb, `/api/prompts/${b.id}/cancel`, { reason: 'dismissed' });
  quiet(await hook(sb, noStep));
  const noStepB = planInput(sb, { args: { Content: B } }); delete noStepB.stepIdx;
  quiet(await hook(sb, noStepB));
  assert.equal(cards(sb).length, 2);
});

test('the version record is rebuilt from the cards that are kept: a pending A(6) with no record file still rejects B(4)', async t => {
  const sb = await sandbox(t);
  await sb.start();
  const B = PLAN + '3. Another step\n';
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 6 } })));
  assert.equal(cards(sb).length, 1);
  sb.server.kill(); await new Promise(r => sb.server.once('exit', r));
  fs.rmSync(path.join(sb.home, 'state', 'plan-versions.json'), { force: true });
  await sb.start();
  quiet(await hook(sb, planInput(sb, { args: { Content: B }, top: { stepIdx: 4 } })));
  assert.equal(cards(sb).length, 1, 'B at step 4 is older than the kept card at step 6');
  assert.equal(cards(sb)[0].status, 'pending');
  // an answered card is rebuilt too (its content, at its step)
  const a = cards(sb)[0];
  await post(sb, `/api/prompts/${a.id}/cancel`, { reason: 'dismissed' });
  sb.server.kill(); await new Promise(r => sb.server.once('exit', r));
  fs.rmSync(path.join(sb.home, 'state', 'plan-versions.json'), { force: true });
  await sb.start();
  quiet(await hook(sb, planInput(sb, { top: { stepIdx: 6 } })));
  assert.equal(cards(sb).length, 1, 'a dismissed plan replayed at its step makes nothing');
});

test('antigravity declares plan reviews in the registry', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const a = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'agents.mjs')).href)}); process.stdout.write(JSON.stringify(['claude','codex','antigravity'].map(id => a.agentCaps(id).plans)));`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [true, false, true]);
});
