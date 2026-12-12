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

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN = 'FAKE-CSRF-TOKEN-plans-never-leak-8b3c';
const CID = '5d2e7a90-4c1b-4e68-9f3a-b0d8c6e1a275';   // a conversation started with our hooks
const CID2 = '1a6f3c84-7d2e-4b95-8c0a-e5f9b2d4c716';  // another tracked one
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
  const ls = { convs: new Map(), lists: 0, other: [], listStatus: 200 };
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
        for (const [id, c] of ls.convs) trajectorySummaries[id] = { summary: 'demo', stepCount: c.stepCount ?? 8, trajectoryId: TID, status: c.status || 'CASCADE_RUN_STATUS_RUNNING', lastModifiedTime: new Date().toISOString(), ...(c.lastUser === undefined ? {} : { lastUserInputStepIndex: c.lastUser }) };
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ trajectorySummaries }));
      }
      ls.other.push(method); // SendUserCascadeMessage, HandleCascadeUserInteraction, …: a plan review must never cause one
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  ls.port = server.address().port;
  ls.close = () => { server.closeAllConnections?.(); return new Promise(r => server.close(r)); };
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
    MYDASH_ANTIGRAVITY_DATA: data, MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CLAUDE_PROJECTS: path.join(root, 'claude', 'projects'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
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
    'a conversation we do not track': planInput(sb, { id: '8c4e1b27-3f5a-4d90-a6b2-7e0d9c1f4a38', args: { Path: path.join(sb.data, 'brain', '8c4e1b27-3f5a-4d90-a6b2-7e0d9c1f4a38', 'plan.md') } }),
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
  ]) {
    const r = await post(sb, '/api/prompts', { ...bad, review: bad.review === undefined ? review : bad.review });
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 120));
  }
  assert.equal(cards(sb).length, 1);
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
    const a = m.createPrompt({ tool: 'antigravity', kind: 'plan', project: 'demo', session: '${CID}', payload: { plan: 'P' }, appOnly: true, review: { cascadeId: '${CID}', path: '/x/p.md', hash: '${'b'.repeat(64)}', stepIndex: 1 } });
    const b = m.createPrompt({ tool: 'claude', kind: 'plan', project: 'demo', payload: { plan: 'P' } });
    for (const p of [a, b]) p.polledAt = 0;
    m.reapPrompts();
    process.stdout.write(JSON.stringify([m.getPrompt(a.id).status, m.getPrompt(b.id).status]));`], { env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['pending', 'cancelled']);
});

test('antigravity declares plan reviews in the registry', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const a = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib', 'agents.mjs')).href)}); process.stdout.write(JSON.stringify(['claude','codex','antigravity'].map(id => a.agentCaps(id).plans)));`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [true, false, true]);
});
