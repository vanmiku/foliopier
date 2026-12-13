import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { mainFolder, canonicalFolder, confirmedFolder, realPath, parseGitFile, claudeWorktreeRoot } from '../lib/gitroot.mjs';

// The answer the Git-based implementation gave before: what `mainFolder` must still return.
const gitOut = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
function viaGit(dir) {
  for (const marker of [`${path.sep}.claude${path.sep}worktrees${path.sep}`]) {
    const i = dir.indexOf(marker);
    if (i > 0) return dir.slice(0, i);
  }
  try {
    const common = gitOut(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const own = gitOut(dir, 'rev-parse', '--path-format=absolute', '--git-dir');
    if (common !== own && path.basename(common) === '.git') return path.dirname(common);
  } catch {}
  return dir;
}
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=t@example.test', ...args], { cwd, stdio: 'ignore' });
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gitroot-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(path.join(repo, 'src/deep'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const tree = path.join(base, 'linked-tree');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', tree);
  fs.mkdirSync(path.join(tree, 'sub'));
  const plain = path.join(base, 'plain-folder');
  fs.mkdirSync(plain);
  return { base, repo, tree, plain };
}
const same = (a, b) => assert.equal(realPath(a), realPath(b));

test('mainFolder gives what Git gave: repo, subfolder, linked worktree, non-repo, missing folder', (t) => {
  const { base, repo, tree, plain } = fixture(t);
  const missing = path.join(base, 'not-there');
  for (const dir of [repo, path.join(repo, 'src/deep'), tree, path.join(tree, 'sub'), plain, missing]) {
    const want = viaGit(dir),
      got = mainFolder(dir);
    // both are the same folder; a worktree answer is a real path
    if (fs.existsSync(dir)) same(got, want);
    else assert.equal(got, want);
  }
  same(mainFolder(tree), repo);
  same(mainFolder(path.join(tree, 'sub')), repo);
  assert.equal(mainFolder(path.join(repo, 'src/deep')), path.join(repo, 'src/deep'));
  assert.equal(mainFolder(plain), plain);
  assert.equal(mainFolder(missing), missing);
});

test('a .claude/worktrees path belongs to the folder before it, without looking at the disk', (t) => {
  const { base } = fixture(t);
  const dir = path.join(base, 'proj', '.claude', 'worktrees', 'feature-x', 'src');
  assert.equal(mainFolder(dir), path.join(base, 'proj'));
  assert.equal(viaGit(dir), path.join(base, 'proj'));
});

test('canonicalFolder agrees: worktrees fold into the main checkout, others stay, missing and relative are null', (t) => {
  const { base, repo, tree, plain } = fixture(t);
  assert.equal(canonicalFolder(tree), realPath(repo));
  assert.equal(canonicalFolder(path.join(tree, 'sub')), realPath(repo));
  assert.equal(canonicalFolder(repo), realPath(repo));
  assert.equal(canonicalFolder(path.join(repo, 'src/deep')), realPath(path.join(repo, 'src/deep')));
  assert.equal(canonicalFolder(plain), realPath(plain));
  assert.equal(canonicalFolder(path.join(base, 'not-there')), null);
  assert.equal(canonicalFolder('relative/dir'), null);
  assert.equal(canonicalFolder(path.join(base, 'p', '.claude', 'worktrees', 'w')), null); // its project folder does not exist
});

test('removed worktree metadata is noticed at once (nothing about a folder is remembered)', (t) => {
  const { repo, tree } = fixture(t);
  same(mainFolder(tree), repo);
  fs.renameSync(path.join(tree, '.git'), path.join(tree, '.git-saved'));
  assert.equal(mainFolder(tree), tree);
  fs.renameSync(path.join(tree, '.git-saved'), path.join(tree, '.git'));
  same(mainFolder(tree), repo);
});

test('a symlinked path resolves to the same main folder', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need privileges on Windows');
  const { base, repo, tree } = fixture(t);
  const link = path.join(base, 'link-to-tree');
  fs.symlinkSync(tree, link);
  same(mainFolder(link), repo);
  assert.equal(canonicalFolder(link), realPath(repo));
});

test('the request path never starts Git: ordinary, worktree and missing folders spawn nothing', (t) => {
  const { base, repo, tree } = fixture(t);
  const broken = path.join(base, 'broken');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, '.git'), 'not a git file\n');
  const moduleUrl = new URL('../lib/gitroot.mjs', import.meta.url).href;
  const script = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';let calls=0;
for (const k of ['execFileSync','execFile','spawnSync','spawn','execSync','exec']) cp[k]=()=>{calls++;throw Error('unexpected subprocess')};
syncBuiltinESMExports();
const {mainFolder,canonicalFolder}=await import(${JSON.stringify(moduleUrl)});
const out=[];
for (const d of ${JSON.stringify([repo, tree, path.join(tree, 'sub'), path.join(base, 'gone')])}) out.push(mainFolder(d,{blocking:false}), canonicalFolder(d));
console.log(JSON.stringify({out,calls}));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.calls, 0);
  same(d.out[2], repo); // mainFolder(tree)
  assert.equal(d.out[3], realPath(repo)); // canonicalFolder(tree)
});

const moduleUrl = new URL('../lib/gitroot.mjs', import.meta.url).href;
// run a snippet in a child process with the given environment; the snippet prints JSON
function child(code, env = {}, extra = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const g=await import(${JSON.stringify(moduleUrl)});${code}`], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    ...extra,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// what git itself says in that environment (the earlier implementation, kept here as the reference)
function gitSays(dir, env = {}) {
  const run = (...a) => execFileSync('git', a, { cwd: dir, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  try {
    const common = run('rev-parse', '--path-format=absolute', '--git-common-dir');
    const own = run('rev-parse', '--path-format=absolute', '--git-dir');
    if (common !== own && path.basename(common) === '.git') return path.dirname(common);
  } catch {}
  return dir;
}
const sameFolder = (a, b) => assert.equal(fs.existsSync(a) ? realPath(a) : a, fs.existsSync(b) ? realPath(b) : b);

test('git-comparison: a nested bare repository, a submodule and malformed gitdir files give what git gives', (t) => {
  const { base, repo, tree } = fixture(t);
  // a bare repository inside the checkout: git takes it as the repository, so it is its own project
  const bare = path.join(repo, 'vendor', 'mirror.git');
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '-q', '--bare');
  // a submodule of the checkout
  const upstream = path.join(base, 'upstream');
  fs.mkdirSync(upstream);
  git(upstream, 'init', '-q');
  git(upstream, 'commit', '-q', '--allow-empty', '-m', 'sub');
  execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.name=test', '-c', 'user.email=t@example.test', 'submodule', 'add', '-q', upstream, 'sub'], { cwd: repo, stdio: 'ignore' });
  fs.mkdirSync(path.join(repo, 'sub', 'deep'));
  // malformed .git files in a folder inside the checkout
  const bad = { upper: 'GITDIR: x', nospace: 'gitdir:x', lead: ' gitdir: x', empty: 'gitdir: ', word: 'nonsense' };
  const dirs = [bare, path.join(bare, 'refs'), path.join(repo, 'sub'), path.join(repo, 'sub', 'deep'), tree];
  for (const [name, text] of Object.entries(bad)) {
    const d = path.join(repo, 'src', 'bad-' + name);
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, '.git'), text + '\n');
    dirs.push(d);
  }
  for (const dir of dirs) {
    const want = gitSays(dir);
    sameFolder(mainFolder(dir), want); // blocking: markers decide, or git is asked
    // a display reads the markers alone; what they cannot decide is the folder itself, and here that is also what git says
    sameFolder(mainFolder(dir, { blocking: false }), want);
    assert.equal(canonicalFolder(dir), realPath(want), dir);
    // where git itself fails (a malformed gitdir file) nothing is confirmed; elsewhere an action gets what git says
    if (/bad-/.test(dir)) assert.equal(confirmedFolder(dir), null, dir);
    else sameFolder(confirmedFolder(dir), want);
  }
  // the one that matters most: a repository under a worktree's folder is not mistaken for the worktree
  sameFolder(mainFolder(path.join(repo, 'sub')), path.join(repo, 'sub'));
});

test('git-comparison: GIT_CEILING_DIRECTORIES stops the search where git stops it', (t) => {
  const { base, repo, tree } = fixture(t);
  const inside = path.join(tree, 'sub');
  for (const ceiling of [base, tree, path.join(base, 'elsewhere'), path.join(repo, 'src')]) {
    const env = { GIT_CEILING_DIRECTORIES: ceiling };
    for (const dir of [inside, tree, path.join(repo, 'src', 'deep')]) {
      const want = gitSays(dir, env);
      const got = child(`console.log(JSON.stringify({sync:g.mainFolder(${JSON.stringify(dir)}),sure:g.confirmedFolder(${JSON.stringify(dir)}),shown:g.canonicalFolder(${JSON.stringify(dir)})}))`, env);
      sameFolder(got.sync, want); // a command-line tool honours its own environment, as git does
      // an action and a display ask about the folder, not about the server's environment: no ceiling there, and they agree
      sameFolder(got.sure, gitSays(dir));
      assert.equal(got.shown, got.sure);
    }
  }
});

test('GIT_DISCOVERY_ACROSS_FILESYSTEM is honoured by a command-line tool and ignored by displays and actions', (t) => {
  const { repo, tree } = fixture(t);
  const env = { GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' };
  const got = child(`console.log(JSON.stringify({cli:g.mainFolder(${JSON.stringify(tree)}),shown:g.canonicalFolder(${JSON.stringify(tree)}),sure:g.confirmedFolder(${JSON.stringify(tree)})}))`, env);
  sameFolder(got.cli, gitSays(tree, env));
  assert.equal(got.shown, realPath(repo));
  assert.equal(got.sure, got.shown);
});

test('strict gitdir syntax: exactly "gitdir: <path>", as git reads it', () => {
  assert.equal(parseGitFile('gitdir: ../repo/.git/worktrees/x\n'), '../repo/.git/worktrees/x');
  assert.equal(parseGitFile('gitdir: C:\\repo\\.git\\worktrees\\x\r\n'), 'C:\\repo\\.git\\worktrees\\x');
  assert.equal(parseGitFile('gitdir: path with spaces/.git\n'), 'path with spaces/.git');
  for (const bad of ['GITDIR: x', 'gitdir:x', ' gitdir: x', 'gitdir: ', 'gitdir: \n', '', 'x\ngitdir: y', 'gitdir: a\nb', null])
    assert.equal(parseGitFile(bad), null, JSON.stringify(bad));
});

test('Windows paths: the .claude/worktrees marker uses backslashes there', () => {
  const win = 'C:\\Users\\me\\proj\\.claude\\worktrees\\feature\\src';
  assert.equal(claudeWorktreeRoot(win, path.win32), 'C:\\Users\\me\\proj');
  assert.equal(claudeWorktreeRoot('C:\\Users\\me\\proj', path.win32), null);
  assert.equal(claudeWorktreeRoot('/home/me/proj/.claude/worktrees/x', path.posix), '/home/me/proj');
  assert.equal(claudeWorktreeRoot('/.claude/worktrees/x', path.posix), null); // nothing before the marker
  assert.equal(claudeWorktreeRoot('C:\\.claude\\worktrees\\x', path.win32), 'C:\\'); // the drive's root, not drive-relative `C:`
  // a posix marker in a Windows path is not the marker
  assert.equal(claudeWorktreeRoot('C:\\a/.claude/worktrees/x', path.win32), null);
});

test('confirmedFolder cannot confirm when the markers cannot decide and git cannot answer', (t) => {
  if (process.platform === 'win32') return t.skip('PATH is emptied for this test');
  const { base } = fixture(t);
  const odd = path.join(base, 'odd');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, '.git'), 'nonsense\n');
  const got = child(`console.log(JSON.stringify(g.confirmedFolder(${JSON.stringify(odd)})))`, { PATH: '/nonexistent' });
  assert.equal(got, null);
});

const fakeGit = (t, body) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'md-fakegit-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  return bin;
};

test('only exit status 0 with a well-formed answer confirms a folder', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { base } = fixture(t);
  // a folder the markers cannot decide on (its .git file is malformed), so Git has to be asked
  const odd = path.join(base, 'odd');
  fs.mkdirSync(odd);
  fs.writeFileSync(path.join(odd, '.git'), 'nonsense\n');
  const ask = (script) =>
    child(`console.log(JSON.stringify(g.confirmedFolder(${JSON.stringify(odd)})))`, {
      PATH: fakeGit(t, script) + path.delimiter + process.env.PATH,
    });
  assert.equal(ask('echo fatal >&2; exit 128'), null, 'not a repository');
  assert.equal(ask('exit 1'), null, 'any failure');
  assert.equal(ask('echo /x/.git; exit 3'), null, 'a positive status, whatever it printed');
  assert.equal(ask('echo garbage; exit 0'), null, 'exit 0 but not two absolute paths');
  assert.equal(ask('echo /only/one/line; exit 0'), null);
  sameFolder(ask(`echo ${odd}/.git; echo ${odd}/.git; exit 0`), odd);
});

test('a .claude/worktrees path: a display may use the path rule, an action only ever what git says', (t) => {
  const { base, repo } = fixture(t);
  const proj = path.join(base, 'proj');
  fs.mkdirSync(proj);
  const missing = path.join(proj, '.claude', 'worktrees', 'gone', 'src');
  assert.equal(confirmedFolder(missing), null); // git cannot even enter it
  assert.equal(canonicalFolder(missing), realPath(proj));
  assert.equal(mainFolder(missing), proj);
  fs.mkdirSync(missing, { recursive: true });
  assert.equal(confirmedFolder(missing), realPath(missing)); // a plain folder in no repository: git says it stands alone
  // a real git worktree of the repository, kept by Claude Code under the repository's own .claude/worktrees: git says the repository
  const claudeTree = path.join(repo, '.claude', 'worktrees', 'feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', claudeTree);
  assert.equal(confirmedFolder(claudeTree), realPath(repo));
  assert.equal(canonicalFolder(claudeTree), realPath(repo));
});

// A folder under A/.claude/worktrees/<name> that is a worktree of ANOTHER repository B: its own markers say B (display), and git
// says B (action); the path rule (A) is only for a folder there without markers of its own
test('a Claude worktree folder with markers of its own is read by them, not by the path rule', (t) => {
  const { base, repo } = fixture(t);
  const other = path.join(base, 'repo-b');
  fs.mkdirSync(other);
  git(other, 'init', '-q');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'init');
  const inside = path.join(repo, '.claude', 'worktrees', 'from-b');
  fs.mkdirSync(path.dirname(inside), { recursive: true });
  git(other, 'worktree', 'add', '-q', '-b', 'b-side', inside);
  fs.mkdirSync(path.join(inside, 'deep'));
  for (const d of [inside, path.join(inside, 'deep')]) {
    assert.equal(canonicalFolder(d), realPath(other), d);
    sameFolder(mainFolder(d, { blocking: false }), other);
  }
  assert.equal(confirmedFolder(inside), realPath(other));
});

test('the server\'s own GIT_DIR does not make an unrelated folder part of a repository', (t) => {
  const { repo, tree, gitdir = null } = fixture(t);
  const wtGitdir = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'md-unrelated-'));
  t.after(() => fs.rmSync(unrelated, { recursive: true, force: true }));
  const env = { GIT_DIR: wtGitdir };
  const got = child(`console.log(JSON.stringify({u:g.confirmedFolder(${JSON.stringify(unrelated)}),t:g.confirmedFolder(${JSON.stringify(tree)}),r:g.confirmedFolder(${JSON.stringify(repo)})}))`, env);
  sameFolder(got.u, unrelated);
  assert.notEqual(realPath(got.u), realPath(repo));
  sameFolder(got.t, repo);
  sameFolder(got.r, repo);
});

// The server's own GIT_* variables are about whatever it was started in: a display and an action both ignore them, so they agree
// with each other and with a clean git run, whatever the variables say. (Codex's earlier finding #4, the reader disagreeing with
// git under the server's environment, is settled by this: the comparison is with the clean environment, which both use.)
test('the server\'s GIT_* variables, even empty ones, change neither a display nor an action, and a display never starts git', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const envs = [{ GIT_OBJECT_DIRECTORY: path.join(repo, '.git', 'objects-x') }, { GIT_DIR: '' }, { GIT_DIR: path.join(repo, '.git') }, { GIT_DIR: wt }, { GIT_CEILING_DIRECTORIES: '' }, { GIT_CEILING_DIRECTORIES: path.dirname(tree) }, { GIT_ALTERNATE_OBJECT_DIRECTORIES: '/nonexistent' }, { GIT_CONFIG_COUNT: '0' }, { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }];
  for (const env of envs) {
    // every subprocess function, synchronous ones included, throws and is counted: patched before gitroot is imported
    const script = `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';let calls=0;
for (const k of ['execFileSync','execFile','spawnSync','spawn','execSync','exec']) cp[k]=()=>{calls++;throw Error('unexpected subprocess')};
syncBuiltinESMExports();
const g=await import(${JSON.stringify(moduleUrl)});
const shown=g.canonicalFolder(${JSON.stringify(tree)}), name=g.mainFolder(${JSON.stringify(tree)},{blocking:false}), repoShown=g.canonicalFolder(${JSON.stringify(repo)});
console.log(JSON.stringify({shown,name,repoShown,calls}));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.equal(got.calls, 0, 'a display starts no subprocess: ' + JSON.stringify(env));
    assert.equal(got.shown, realPath(repo), JSON.stringify(env));
    sameFolder(got.name, repo);
    // an action runs a clean git (every GIT_* removed), so the variable changes nothing there either
    const sure = child(`console.log(JSON.stringify(g.confirmedFolder(${JSON.stringify(tree)})))`, env);
    assert.equal(sure, realPath(repo), 'action: ' + JSON.stringify(env));
    assert.equal(child(`console.log(JSON.stringify(g.confirmedFolder(${JSON.stringify(repo)})))`, env), realPath(repo));
  }
  sameFolder(gitSays(tree), repo); // and a clean git run says the same
});

test('an oversized or non-regular commondir marker is never read by a display, however often it asks: the folder itself', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const commondir = path.join(wt, 'commondir');
  fs.writeFileSync(commondir, '../..\n' + ' '.repeat(1024 * 1024)); // 1 MiB: far over the marker bound
  const got = child(
    `const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs'); const real=fs.readFileSync; const target=${JSON.stringify(realPath(path.dirname(commondir)) + path.sep + 'commondir')};
let reads=0; fs.readFileSync=(f,...a)=>{ if(f===target) reads++; return real(f,...a); };
let shown; for (let i=0;i<100;i++) shown=g.mainFolder(${JSON.stringify(tree)},{blocking:false});
console.log(JSON.stringify({reads,shown}))`
  );
  assert.equal(got.reads, 0);
  assert.equal(got.shown, tree);
  // a directory where the file should be: not regular, not read either
  fs.rmSync(commondir);
  fs.mkdirSync(commondir);
  const dirGot = child(`console.log(JSON.stringify(g.mainFolder(${JSON.stringify(tree)},{blocking:false})))`);
  assert.equal(dirGot, tree);
});

// A commondir that is not a regular file (a FIFO, a device) is not authoritative and is never opened: reading a FIFO with no writer
// would block the whole server. The answer is "only Git can tell" (odd), and a display returns at once.
const worktreeGitDir = (repo) => path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
test('a commondir that reports a non-regular type is never opened or read (mocked stat)', (t) => {
  const { repo, tree } = fixture(t);
  const target = realPath(worktreeGitDir(repo)) + path.sep + 'commondir';
  const got = child(
    `const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs'); const target=${JSON.stringify(target)};
let touched=0; const stat=fs.statSync, rf=fs.readFileSync, open=fs.openSync;
fs.statSync=(f,...a)=>{ const st=stat(f,...a); if(f!==target||!st) return st; return Object.assign(Object.create(Object.getPrototypeOf(st)),st,{isFile:()=>false,isFIFO:()=>true}); };
fs.readFileSync=(f,...a)=>{ if(f===target) touched++; return rf(f,...a); };
fs.openSync=(f,...a)=>{ if(f===target) touched++; return open(f,...a); };
const odd=g.inspectFolder(${JSON.stringify(tree)}).odd===true;
g.mainFolder(${JSON.stringify(tree)},{blocking:false});
console.log(JSON.stringify({touched,odd})); process.exit(0)`
  );
  assert.deepEqual(got, { touched: 0, odd: true });
});
test('a FIFO as commondir does not block a lookup: the markers cannot decide, a display answers at once', (t) => {
  if (process.platform === 'win32') return t.skip('no FIFOs on Windows');
  const { repo, tree } = fixture(t);
  const commondir = path.join(worktreeGitDir(repo), 'commondir');
  fs.rmSync(commondir);
  if (spawnSync('mkfifo', [commondir]).status !== 0) return t.skip('mkfifo is not available');
  const started = Date.now();
  // a blocked read never returns: the child is killed after 5 s and the assertion in child() fails
  const got = child(
    `const odd=g.inspectFolder(${JSON.stringify(tree)}).odd===true; const shown=g.mainFolder(${JSON.stringify(tree)},{blocking:false});
console.log(JSON.stringify({odd,shown})); process.exit(0)`,
    {},
    { timeout: 5000 }
  );
  assert.equal(got.odd, true);
  same(got.shown, tree);
  assert.ok(Date.now() - started < 5000);
});

// A `.git` directory can carry a commondir of its own (its objects and refs then live in another repository's .git): the main
// folder is that repository's. Adding and removing it is seen on the next look, by a display and an action alike, as git sees it.
test('a commondir inside a .git directory: created and removed, a display and an action follow git at once', (t) => {
  const { base, repo } = fixture(t);
  const w = path.join(base, 'with-commondir');
  fs.mkdirSync(w);
  git(w, 'init', '-q');
  const commondir = path.join(w, '.git', 'commondir');
  const look = () => ({ git: gitSays(w), shown: canonicalFolder(w), name: mainFolder(w, { blocking: false }), sure: confirmedFolder(w) });
  let got = look();
  sameFolder(got.git, w);
  assert.equal(got.shown, realPath(w));
  fs.writeFileSync(commondir, path.join(repo, '.git') + '\n');
  got = look();
  sameFolder(got.git, repo);
  assert.equal(got.shown, realPath(repo));
  sameFolder(got.name, repo);
  assert.equal(got.sure, realPath(repo));
  fs.rmSync(commondir);
  got = look();
  sameFolder(got.git, w);
  assert.equal(got.shown, realPath(w));
  assert.equal(got.sure, realPath(w));
});

// Inside one HTTP request a folder is read once; the next request reads it again (nothing outlives a request)
test('a display remembers a folder for one request only', async (t) => {
  const { repo, tree } = fixture(t);
  const { inRequest } = await import('../lib/request-scope.mjs');
  const marker = path.join(tree, '.git');
  await inRequest(async () => {
    assert.equal(canonicalFolder(tree), realPath(repo));
    fs.renameSync(marker, marker + '-saved');
    assert.equal(canonicalFolder(tree), realPath(repo), 'the same request: the first look stands');
  });
  await inRequest(async () => assert.equal(canonicalFolder(tree), realPath(tree), 'the next request looks again'));
  assert.equal(canonicalFolder(tree), realPath(tree), 'and outside a request nothing is remembered');
  fs.renameSync(marker + '-saved', marker);
  assert.equal(canonicalFolder(tree), realPath(repo));
});

// An action never collapses a path before git sees it: a missing component followed by `..` is no folder for git (nor for the
// operating system), so nothing is confirmed; a display does not guess either and shows the folder itself
test('a path or a gitdir: target with a missing component before `..` is never confirmed, and is shown as the folder itself', (t) => {
  const { base, repo, tree } = fixture(t);
  const viaMissing = repo + path.sep + 'missing' + path.sep + '..' + path.sep + 'src';
  // POSIX resolves `..` on the disk (a missing component is an error); Windows resolves it in the path first, so there it is the
  // folder git enters, and the action gives what a clean git reports for it
  const windows = process.platform === 'win32';
  if (windows) assert.equal(confirmedFolder(viaMissing), fs.realpathSync.native(gitSays(viaMissing)));
  else assert.equal(confirmedFolder(viaMissing), null);
  assert.equal(canonicalFolder(viaMissing), viaMissing); // not normalised, not looked up
  assert.equal(mainFolder(viaMissing, { blocking: false }), viaMissing);
  // a worktree whose gitdir: line goes through a missing folder and back up
  const w = path.join(base, 'odd-target');
  fs.mkdirSync(w);
  const target = parseGitFile(fs.readFileSync(path.join(tree, '.git'), 'utf8'));
  fs.writeFileSync(path.join(w, '.git'), 'gitdir: ' + path.join(path.dirname(target), 'no-such-folder') + path.sep + '..' + path.sep + path.basename(target) + '\n');
  if (windows) {
    const said = fs.realpathSync.native(gitSays(w));
    assert.equal(confirmedFolder(w), said);
    assert.equal(canonicalFolder(w), said);
  } else {
    assert.equal(confirmedFolder(w), null);
    assert.equal(canonicalFolder(w), realPath(w));
  }
  // a gitdir: target that is missing altogether: the folder itself, not null
  const gone = path.join(base, 'gone-target');
  fs.mkdirSync(gone);
  fs.writeFileSync(path.join(gone, '.git'), 'gitdir: ' + path.join(base, 'nowhere', '.git') + '\n');
  assert.equal(canonicalFolder(gone), realPath(gone));
  assert.equal(confirmedFolder(gone), null);
});

// Accepted display limitation: HEAD's content is not validated by the marker reader. An action asks git, which refuses.
test('a worktree with a broken HEAD: a display may still show the main checkout, an action is not confirmed', (t) => {
  const { repo, tree } = fixture(t);
  fs.writeFileSync(path.join(worktreeGitDir(repo), 'HEAD'), 'not a reference\n');
  assert.equal(canonicalFolder(tree), realPath(repo));
  assert.equal(confirmedFolder(tree), null);
});

// Nothing about a folder outlives a request, so a `.git` re-pointed at another repository with every timestamp unchanged is
// followed by the next request (a deleted test of the removed cache checked this; the behaviour is kept)
test('a .git file re-pointed at another repository with unchanged timestamps is followed by the next request', async (t) => {
  const { base, repo, tree } = fixture(t);
  const { inRequest } = await import('../lib/request-scope.mjs');
  const other = path.join(base, 'main-long-b');
  fs.mkdirSync(other);
  git(other, 'init', '-q');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(other, 'worktree', 'add', '-q', '-b', 'side-b', path.join(base, 'tree-b'));
  const marker = path.join(tree, '.git');
  const stamp = new Date('2026-01-02T03:04:05Z');
  fs.utimesSync(marker, stamp, stamp);
  await inRequest(async () => assert.equal(canonicalFolder(tree), realPath(repo)));
  // rewritten in place: Git for Windows marks `.git` files hidden, and opening a hidden file for 'w' fails there (EPERM)
  const fd = fs.openSync(marker, 'r+');
  try {
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, fs.readFileSync(path.join(base, 'tree-b', '.git'), 'utf8'), 0);
  } finally {
    fs.closeSync(fd);
  }
  fs.utimesSync(marker, stamp, stamp); // and the timestamps put back as they were
  await inRequest(async () => assert.equal(canonicalFolder(tree), realPath(other)));
  assert.equal(confirmedFolder(tree), realPath(other));
});

// "Not a git repository" confirms the folder itself only in git's exact "(or any of the parent directories)" form, for an existing
// directory, whatever the server's locale; the "not a git repository: <path>" form (a broken worktree) confirms nothing
test('an action confirms a plain directory as itself, never a broken worktree or a missing folder, in any locale', (t) => {
  const { base } = fixture(t);
  const plain = path.join(base, 'plain-dir');
  fs.mkdirSync(plain);
  const broken = path.join(base, 'broken-worktree');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, '.git'), 'gitdir: ' + path.join(base, 'repo', '.git', 'worktrees', 'no-such-tree') + '\n');
  const file = path.join(base, 'a-file');
  fs.writeFileSync(file, 'x');
  const missing = path.join(base, 'no-such-folder');
  const look = (env) =>
    child(`console.log(JSON.stringify([${[plain, broken, file, missing].map((d) => `g.confirmedFolder(${JSON.stringify(d)})`).join(',')}]))`, env);
  for (const env of [{}, { LC_ALL: 'de_DE.UTF-8', LANG: 'fr_FR.UTF-8', LANGUAGE: 'de:fr' }, { LC_MESSAGES: 'ja_JP.UTF-8', LANGUAGE: 'zh_CN' }]) {
    const [p, b, f, m] = look(env);
    assert.equal(p, realPath(plain), JSON.stringify(env));
    assert.equal(b, null, 'broken worktree: ' + JSON.stringify(env));
    assert.equal(f, null);
    assert.equal(m, null);
  }
  if (process.platform !== 'win32') {
    const link = path.join(base, 'link-to-plain');
    fs.symlinkSync(plain, link);
    assert.equal(confirmedFolder(link), realPath(plain)); // a symbolic link to a directory is fine
    const dangling = path.join(base, 'link-to-nothing');
    fs.symlinkSync(missing, dangling);
    assert.equal(confirmedFolder(dangling), null);
  }
});

// The confirmed folder is the directory git actually entered, as the operating system resolves it: `<link>/..` is the parent of
// the link's target, not the folder the text names
test('an action names the directory git entered: a symbolic link and `..` after it resolve on the disk', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need privileges on Windows');
  const { base } = fixture(t);
  const deep = path.join(base, 'outer', 'inner');
  fs.mkdirSync(deep, { recursive: true });
  const link = path.join(base, 'link-to-inner');
  fs.symlinkSync(deep, link);
  assert.equal(confirmedFolder(link), fs.realpathSync.native(deep));
  const up = link + path.sep + '..';
  assert.equal(confirmedFolder(up), fs.realpathSync.native(path.join(base, 'outer'))); // not `base`, which the text suggests
  // macOS: /tmp is a link to /private/tmp, so /tmp/.. is /private
  let tmpIsLink = false;
  try {
    tmpIsLink = fs.lstatSync('/tmp').isSymbolicLink();
  } catch {}
  if (tmpIsLink) assert.equal(confirmedFolder('/tmp/..'), fs.realpathSync.native('/tmp/..'));
});

// What git says is taken only in its exact form: the whole "no repository" message on its own, and exactly two absolute lines
test('an action takes only git\'s exact answers: the whole "not a git repository" message, two clean absolute lines', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { base, repo } = fixture(t);
  const plain = path.join(base, 'plain-for-fake');
  fs.mkdirSync(plain);
  const msg = 'fatal: not a git repository (or any of the parent directories): .git';
  const as = (body) => child(`console.log(JSON.stringify(g.confirmedFolder(${JSON.stringify(plain)})))`, { PATH: fakeGit(t, body) + path.delimiter + process.env.PATH });
  assert.equal(as(`printf '%s\\n' '${msg}' >&2; exit 128`), realPath(plain)); // the message alone: the folder itself
  assert.equal(as(`printf 'fatal: another failure\\n%s\\n' '${msg}' >&2; exit 128`), null); // after another error
  assert.equal(as(`printf '%s\\nmore text\\n' '${msg}' >&2; exit 128`), null); // with more after it
  assert.equal(as(`printf '%s\\n' '${msg}' >&2; exit 1`), null); // another exit status
  const g = path.join(repo, '.git');
  assert.equal(as(`printf '%s\\n%s\\n' '${g}' '${g}'; exit 0`), realPath(plain)); // well-formed: git's own answer
  assert.equal(as(`printf '%s\\n\\n%s\\n' '${g}' '${g}'; exit 0`), null); // a blank line
  assert.equal(as(`printf '%s\\n%s\\n%s\\n' '${g}' '${g}' '${g}'; exit 0`), null); // three lines
  assert.equal(as(`printf '%s\\000\\n%s\\n' '${g}' '${g}'; exit 0`), null); // a NUL
  assert.equal(as(`printf '\\n%s\\n%s\\n' '${g}' '${g}'; exit 0`), null); // a leading blank line
});
