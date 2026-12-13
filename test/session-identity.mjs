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

test('a session shown under a provisional project moves to the right one when git has answered', (t) => {
  const { base, tree, gitdir } = fixture(t);
  const got = run(
    base,
    tree,
    `const names=()=>s.listSessions().map(x=>x.project);
const first=names();
await new Promise(r=>setTimeout(r,1500));
console.log(JSON.stringify({first,later:names(),inMain:s.listSessions('main-checkout').length,inSide:s.listSessions('side-checkout').length}))`,
    { GIT_DIR: gitdir }
  );
  assert.deepEqual(got.first, ['side-checkout']); // provisional: the folder itself
  assert.deepEqual(got.later, ['main-checkout']); // git said the main checkout
  assert.equal(got.inMain, 1);
  assert.equal(got.inSide, 0);
});

test('an action never trusts a display answer: the session folder is confirmed by git at that moment', (t) => {
  const { base, repo, tree, gitdir } = fixture(t);
  // GIT_DIR makes git say the worktree's main folder is the repository: confirmed at once, no waiting for a background answer
  const got = run(base, tree, `console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(repo)}),matchSide:s.sessionMatches(id,${JSON.stringify(tree)})}))`, { GIT_DIR: gitdir });
  assert.equal(got.match, true);
  assert.equal(got.matchSide, true);
  // with GIT_DIR pointing at the main .git git sees the two folders as different projects: false, even after a display said otherwise
  const split = run(
    base,
    tree,
    `s.listSessions(); process.env.GIT_DIR=${JSON.stringify(path.join(repo, '.git'))};
console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(repo)})}))`,
    { GIT_DIR: gitdir }
  );
  assert.equal(split.match, false);
});

test('when git cannot be asked an action finds the folder unconfirmed (no match), while the display still lists the session', (t) => {
  const { base, tree, other } = fixture(t);
  const got = run(
    base,
    tree,
    `console.log(JSON.stringify({match:s.sessionMatches(id,${JSON.stringify(tree)}),shown:s.listSessions().length}))`,
    { GIT_DIR: '/nonexistent', PATH: '/nonexistent' }
  );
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
const shown=s.projectConversationContext('main-checkout',articles,ver,{snapshot:true});
console.log(JSON.stringify({act:[act.scope,act.sessions.length,act.reason],shown:[Boolean(shown.scope),shown.sessions.length]}))`
  );
  assert.deepEqual(got.act, [null, 0, 'project_missing']);
  assert.deepEqual(got.shown, [true, 1]);
});
