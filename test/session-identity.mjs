// Which folder a session belongs to: a display may be provisional while git is being asked, an action never is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const realPath = process.platform === 'win32' ? fs.realpathSync.native : fs.realpathSync;
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=t@example.test', ...a], { cwd, stdio: 'ignore' });
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ident-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'main-checkout'),
    tree = path.join(base, 'side-checkout'),
    other = path.join(base, 'unrelated');
  fs.mkdirSync(repo);
  fs.mkdirSync(other);
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
  const gitdir = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  return { base, repo, tree, other, gitdir };
}
// a session whose folder is `cwd`, registered the way the hooks do, then `script` runs in a child with the given environment
function run(base, cwd, script, env = {}) {
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, 'state/agents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ terminalSessions: { enabled: true, send: true } }));
  const claude = path.join(base, 'claude', 'p');
  fs.mkdirSync(claude, { recursive: true });
  const id = 'aaaaaaaa-2222-4aaa-8aaa-aaaaaaaaaaaa';
  const transcript = path.join(claude, id + '.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'hello there' } }) + '\n');
  fs.writeFileSync(path.join(home, 'state/agents', id + '.json'), JSON.stringify({ agent: 'claude', cwd, transcript, state: 'idle', at: new Date().toISOString() }));
  const sessions = new URL('../lib/sessions.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const s=await import(${JSON.stringify(sessions)});const id=${JSON.stringify(id)};${script}`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      MYDASH_HOME: home,
      MYDASH_CLAUDE_PROJECTS: path.join(base, 'claude'),
      MYDASH_CODEX_HOME: path.join(base, 'codex'),
      MYDASH_ANTIGRAVITY_HOME: path.join(base, 'ag-config'),
      MYDASH_ANTIGRAVITY_DATA: path.join(base, 'ag-data'),
      ...env,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('a session is shown under its main checkout at once, whatever GIT_DIR the server was started with', (t) => {
  const { base, tree, gitdir, repo } = fixture(t);
  for (const env of [{ GIT_DIR: gitdir }, { GIT_DIR: path.join(repo, '.git') }, {}]) {
    const got = run(
      base,
      tree,
      `console.log(JSON.stringify({first:s.listSessions().map(x=>x.project),inMain:s.listSessions('main-checkout').length,inSide:s.listSessions('side-checkout').length}))`,
      env
    );
    assert.deepEqual(got.first, ['main-checkout'], JSON.stringify(env)); // the markers, read as a clean git would: no provisional answer
    assert.equal(got.inMain, 1);
    assert.equal(got.inSide, 0);
  }
});

test('an action never trusts a display answer: the session folder is confirmed by git at that moment', (t) => {
  const { base, repo, tree, gitdir } = fixture(t);
  // GIT_DIR makes git say the worktree's main folder is the repository: confirmed at once, no waiting for a background answer
  const got = run(base, tree, `console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(repo)}),matchSide:s.sessionMatches(id,${JSON.stringify(tree)})}))`, { GIT_DIR: gitdir });
  assert.equal(got.match, true);
  assert.equal(got.matchSide, true);
  // a display has said "main-checkout" for it; the worktree's marker is then taken away: an action sees that at once
  const split = run(
    base,
    tree,
    `s.listSessions(); const fs=await import('node:fs');
fs.renameSync(${JSON.stringify(path.join(tree, '.git'))}, ${JSON.stringify(path.join(tree, '.git-away'))});
console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(repo)})}))`,
    { GIT_DIR: gitdir }
  );
  assert.equal(split.match, false);
});

test('when the markers cannot decide and git cannot be asked, an action finds the folder unconfirmed (no match), while the display still lists the session', (t) => {
  if (process.platform === 'win32') return t.skip('PATH is emptied for this test');
  const { base } = fixture(t);
  const odd = path.join(base, 'odd');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, '.git'), 'nonsense\n');
  const got = run(base, odd, `console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(odd)}),shown:s.listSessions().length}))`, { PATH: '/nonexistent' });
  assert.equal(got.match, false);
  assert.equal(got.shown, 1);
});

test('documents: the folder a document was published from is the only one an action may use; a display may use the other', (t) => {
  const { base, repo, tree, other } = fixture(t);
  const gone = path.join(base, 'was-here');
  const got = run(
    base,
    repo,
    `const ver={v:1,time:'2026-01-01T00:00:00Z',cwd:${JSON.stringify(gone)}}, now={v:2,time:'2026-02-01T00:00:00Z',cwd:${JSON.stringify(repo)}};
const articles=[{project:'main-checkout',versions:[ver,now]}];
const act=s.projectConversationContext('main-checkout',articles,ver);
const shown=s.projectConversationContext('main-checkout',articles,ver,{display:true});
console.log(JSON.stringify({act:[act.scope,act.sessions.length,act.reason],shown:[Boolean(shown.scope),shown.sessions.length]}))`
  );
  assert.deepEqual(got.act, [null, 0, 'project_missing']);
  assert.deepEqual(got.shown, [true, 1]);
});

test('the server\'s GIT_DIR cannot make an unrelated folder match a document\'s folder, for sessions or for Codex questions', (t) => {
  const { base, repo, tree, other, gitdir } = fixture(t);
  const discovery = new URL('../lib/session-discovery.mjs', import.meta.url).href;
  // GIT_DIR names the linked worktree's own git directory; git then says "main folder = repo" for ANY folder it is run in
  const got = run(
    base,
    other,
    `const d=await import(${JSON.stringify(discovery)});
console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(repo)}),codex:d.sameProjectConfirmed(${JSON.stringify(other)},${JSON.stringify(repo)}),shownMatch:d.sameProjectShown(${JSON.stringify(other)},${JSON.stringify(tree)})}))`,
    { GIT_DIR: gitdir }
  );
  assert.equal(got.match, false);
  assert.equal(got.codex, false);
});

test('listing and display never wait for git: 100 cached Codex views are looked at without one synchronous git run', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { base, tree, repo } = fixture(t);
  const odd = path.join(base, 'odd');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, '.git'), 'nonsense\n');
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  // a git that is slow and counts its runs: any synchronous run would cost a second each
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> ${path.join(base, 'git-runs')}\nsleep 1\nexit 1\n`, { mode: 0o755 });
  const queue = new URL('../lib/codex-native-queue.mjs', import.meta.url).href;
  const daemon = new URL('../lib/codex-daemon.mjs', import.meta.url).href;
  const r = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `
const { CodexNativeQueue } = await import(${JSON.stringify(queue)});
const q = new CodexNativeQueue();
for (let i = 0; i < 100; i++) q.views.set('t' + i, { cwd: ${JSON.stringify(odd)}, at: Date.now(), view: { connected: true } });
const started = Date.now();
let n = 0;
for (let i = 0; i < 100; i++) if (q.peek('t' + i, ${JSON.stringify(odd)}).connected !== undefined) n++;
const shown = Date.now() - started;
const confirmed = (() => { const t0 = Date.now(); q.peek('t0', ${JSON.stringify(odd)}, { confirm: true }); return Date.now() - t0; })();
console.log(JSON.stringify({ shown, confirmed }));
process.exit(0);`],
    { encoding: 'utf8', env: { ...process.env, GIT_DIR: path.join(repo, '.git'), PATH: bin + path.delimiter + process.env.PATH }, timeout: 20000 }
  );
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.ok(got.shown < 500, 'listing took ' + got.shown + ' ms');
  assert.ok(got.confirmed >= 900, 'an action does ask git, and waits for it: ' + got.confirmed + ' ms');
});

// A Codex session page refreshing its view observes the app for a display: the folders are compared as shown and no synchronous
// git runs, however often it refreshes. An action's observation is never served from that: it confirms the folder with git.
test('refreshing a Codex session page runs no synchronous git; an action observing the same session does', (t) => {
  const { base, tree } = fixture(t);
  const home = path.join(base, 'home-codex');
  fs.mkdirSync(path.join(home, 'state/agents'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ terminalSessions: { enabled: true, send: true } }));
  const id = '5a6b7c8d-1111-4222-8333-444455556666';
  const day = path.join(base, 'codex-home', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-12-01T00-00-00-${id}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id, cwd: tree, source: 'cli' } }) + '\n');
  const sessions = new URL('../lib/sessions.mjs', import.meta.url).href;
  const connection = new URL('../lib/codex-connection.mjs', import.meta.url).href;
  const script = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
let sync=0; for (const k of ['execFileSync','spawnSync','execSync']) { const f=cp[k]; cp[k]=(...a)=>{ if (String(a[0])==='git') sync++; return f(...a); }; }
syncBuiltinESMExports();
const s=await import(${JSON.stringify(sessions)}); const { codexConnection }=await import(${JSON.stringify(connection)});
const id=${JSON.stringify(id)}, cwd=${JSON.stringify(tree)};
const d=codexConnection.daemon;
d.secure=()=>true; d.connect=async()=>{}; d.ws={ readyState: 1, send(){}, close(){} };
d.request=async(method)=>method==='thread/read'?{ thread:{ id, cwd, canAcceptDirectInput:true, status:{ type:'idle' } } }
  : method==='thread/loaded/list'?{ data:[id] } : { data:[] };
codexConnection.desktop.secure=()=>false;
await s.refreshSession(id); await s.refreshSession(id); await s.refreshSession(id);
const shown=s.readSession(id), afterRefresh=sync;
const acted=await codexConnection.observe(id, cwd);
console.log(JSON.stringify({ known: Boolean(shown), connected: acted.connected, afterRefresh, afterAction: sync }));
process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, MYDASH_HOME: home, MYDASH_CODEX_HOME: path.join(base, 'codex-home'), MYDASH_CLAUDE_PROJECTS: path.join(base, 'claude-none'), MYDASH_ANTIGRAVITY_HOME: path.join(base, 'ag-config'), MYDASH_ANTIGRAVITY_DATA: path.join(base, 'ag-data') },
    timeout: 30000,
  });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.equal(got.known, true, 'the fixture session is known');
  assert.equal(got.afterRefresh, 0, 'three page refreshes ran no synchronous git');
  assert.ok(got.afterAction > 0, 'an action does confirm the folder with git');
  assert.equal(got.connected, true);
});
