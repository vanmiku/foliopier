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
      const got = child(`console.log(JSON.stringify({sync:g.mainFolder(${JSON.stringify(dir)}),sure:g.confirmedFolder(${JSON.stringify(dir)})}))`, env);
      sameFolder(got.sync, want);
      // an action asks about the folder, not about the server's environment: no ceiling there
      sameFolder(got.sure, gitSays(dir));
    }
  }
});

test('the filesystem boundary and a foreign owner are left to git, not guessed from markers', (t) => {
  // the markers cannot know either; with the variable set, the markers are not consulted at all
  const { tree } = fixture(t);
  const env = { GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' };
  const got = child(`console.log(JSON.stringify(g.mainFolder(${JSON.stringify(tree)})))`, env);
  sameFolder(got, gitSays(tree, env));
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
  // a posix marker in a Windows path is not the marker
  assert.equal(claudeWorktreeRoot('C:\\a/.claude/worktrees/x', path.win32), null);
});

test('with GIT_DIR in the environment a display is provisional for a moment and then follows git; an action never uses it', (t) => {
  const { repo, tree } = fixture(t);
  // GIT_DIR names the linked worktree's own git directory: git then says the main folder is the repository
  const gitdir = fs.readdirSync(path.join(repo, '.git', 'worktrees')).map((n) => path.join(repo, '.git', 'worktrees', n))[0];
  const env = { GIT_DIR: gitdir };
  const want = gitSays(tree, env);
  assert.notEqual(realPath(want), realPath(tree), 'this fixture must make git disagree with the folder itself');
  const got = child(
    `const d=${JSON.stringify(tree)};
const first=g.mainFolder(d,{blocking:false}), firstCanon=g.canonicalFolder(d);
const sure=g.confirmedFolder(d);
await new Promise(r=>setTimeout(r,1500));
console.log(JSON.stringify({first,firstCanon,sure,later:g.mainFolder(d,{blocking:false}),laterCanon:g.canonicalFolder(d)}))`,
    env
  );
  assert.equal(got.first, tree); // provisional
  assert.equal(got.firstCanon, realPath(tree));
  sameFolder(got.sure, repo); // an action asks about the folder itself (a linked worktree of repo), without the server's GIT_DIR
  sameFolder(got.later, want);
  sameFolder(got.laterCanon, want);
});

test('an answer from git is not reused when the environment or the markers have changed', (t) => {
  const { repo, tree } = fixture(t);
  const gitdir = fs.readdirSync(path.join(repo, '.git', 'worktrees')).map((n) => path.join(repo, '.git', 'worktrees', n))[0];
  const got = child(
    `const d=${JSON.stringify(tree)};
process.env.GIT_DIR=${JSON.stringify(gitdir)};
g.mainFolder(d,{blocking:false}); await new Promise(r=>setTimeout(r,1500));
const withEnv=g.mainFolder(d,{blocking:false});
process.env.GIT_DIR=${JSON.stringify(path.join(repo, '.git'))};
const other=g.mainFolder(d,{blocking:false}), state=g._gitState(); // different environment: a new question to git
await new Promise(r=>setTimeout(r,1500));
console.log(JSON.stringify({withEnv,other,started:state.running+state.waiting,otherLater:g.mainFolder(d,{blocking:false})}))`
  );
  sameFolder(got.withEnv, repo);
  assert.equal(got.started, 1, 'the cached answer is not reused for the new environment: git is asked');
  sameFolder(got.other, repo); // while that is pending, the last answer git gave for the folder (never the folder itself: no flip)
  sameFolder(got.otherLater, tree); // git's answer in the new environment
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

test('outstanding git lookups are bounded: at most 4 children at once, 256 remembered, late answers dropped', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gitq-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  // a git that takes a while, to keep lookups outstanding
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nsleep 0.05\necho /nowhere/.git\necho /nowhere/.git\n', { mode: 0o755 });
  if (process.platform === 'win32') return t.skip('needs a shell script as git');
  const dirs = Array.from({ length: 400 }, (_, i) => {
    const d = path.join(base, 'w' + i);
    fs.mkdirSync(d);
    return d;
  });
  const got = child(
    `const dirs=${JSON.stringify(dirs)};
let peakRunning=0, peakAnswers=0;
for (const d of dirs){ g.mainFolder(d,{blocking:false}); const s=g._gitState(); peakRunning=Math.max(peakRunning,s.running); peakAnswers=Math.max(peakAnswers,s.answers); }
const queued=g._gitState();
// drain: until nothing runs or waits (400 spawns of a 50 ms git, four at a time, take well over 10 s on a slow runner); 60 s at most
for (const end=Date.now()+60_000; (g._gitState().running||g._gitState().waiting) && Date.now()<end;) await new Promise(r=>setTimeout(r,50));
const after=g._gitState();
console.log(JSON.stringify({peakRunning,peakAnswers,queued,after}))`,
    { GIT_DIR: '/nowhere', PATH: bin + path.delimiter + process.env.PATH }
  );
  assert.ok(got.peakRunning <= 4, 'children at once: ' + got.peakRunning);
  assert.ok(got.peakAnswers <= 256, 'remembered: ' + got.peakAnswers);
  assert.ok(got.after.answers <= 256);
  assert.equal(got.after.running, 0);
  assert.equal(got.after.waiting, 0);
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

test('a .claude/worktrees path that does not exist does not stand for its parent in an action (a display may)', (t) => {
  const { base } = fixture(t);
  const proj = path.join(base, 'proj');
  fs.mkdirSync(proj);
  const missing = path.join(proj, '.claude', 'worktrees', 'gone', 'src');
  assert.equal(confirmedFolder(missing), null);
  assert.equal(canonicalFolder(missing), realPath(proj));
  assert.equal(mainFolder(missing), proj);
  fs.mkdirSync(missing, { recursive: true });
  assert.equal(confirmedFolder(missing), realPath(proj));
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

test('any GIT_* variable that changes discovery, even an empty one, sends a display to git and not to the markers', (t) => {
  const { repo, tree } = fixture(t);
  for (const env of [{ GIT_OBJECT_DIRECTORY: path.join(repo, '.git', 'objects-x') }, { GIT_DIR: '' }, { GIT_CEILING_DIRECTORIES: '' }, { GIT_ALTERNATE_OBJECT_DIRECTORIES: '/nonexistent' }]) {
    const got = child(`console.log(JSON.stringify({shown:g.canonicalFolder(${JSON.stringify(tree)}),name:g.mainFolder(${JSON.stringify(tree)},{blocking:false})}))`, env);
    assert.equal(got.name, tree, 'provisional (the folder itself) until git has answered: ' + JSON.stringify(env));
    assert.equal(got.shown, realPath(tree), JSON.stringify(env));
  }
  // and without any of them the markers answer at once
  assert.equal(child(`console.log(JSON.stringify(g.canonicalFolder(${JSON.stringify(tree)})))`), realPath(repo));
});

test('an answer from git is not reused after the linked worktree\'s commondir changed', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const got = child(
    `const d=${JSON.stringify(tree)};
g.mainFolder(d,{blocking:false}); await new Promise(r=>setTimeout(r,1500));
const warm=g.mainFolder(d,{blocking:false});
const fs=await import('node:fs'); const f=${JSON.stringify(path.join(wt, 'commondir'))};
const before=fs.readFileSync(f,'utf8');
await new Promise(r=>setTimeout(r,20));
fs.writeFileSync(f, ${JSON.stringify(path.join(base0(repo), 'nowhere'))});
const after=g.mainFolder(d,{blocking:false}), state=g._gitState(); // must be a new question, not the answer cached above
console.log(JSON.stringify({warm,after,started:state.running+state.waiting}))`,
    { GIT_CEILING_DIRECTORIES: path.dirname(repo) + path.sep + 'elsewhere' }
  );
  sameFolder(got.warm, repo);
  assert.equal(got.started, 1, 'git is asked again');
  sameFolder(got.after, repo); // the last answer for the folder while that is pending
});
function base0(repo) {
  return path.dirname(repo);
}

test('an oversized or non-regular commondir marker is never read for the cache key, however often a display asks', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const commondir = path.join(wt, 'commondir');
  fs.writeFileSync(commondir, '../..\n' + ' '.repeat(1024 * 1024)); // 1 MiB: far over the marker bound
  const got = child(
    `const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs'); const real=fs.readFileSync; const target=${JSON.stringify(realPath(path.dirname(commondir)) + path.sep + 'commondir')};
let reads=0; fs.readFileSync=(f,...a)=>{ if(f===target) reads++; return real(f,...a); };
for (let i=0;i<100;i++) g.mainFolder(${JSON.stringify(tree)},{blocking:false});
console.log(JSON.stringify({reads}))`,
    { GIT_CEILING_DIRECTORIES: path.dirname(repo) + path.sep + 'elsewhere' }
  );
  assert.equal(got.reads, 0);
  // a directory where the file should be: not regular, not read either
  fs.rmSync(commondir);
  fs.mkdirSync(commondir);
  const dirGot = child(`console.log(JSON.stringify(g.mainFolder(${JSON.stringify(tree)},{blocking:false})))`, { GIT_CEILING_DIRECTORIES: path.dirname(repo) + path.sep + 'elsewhere' });
  assert.equal(dirGot, tree);
});

test('a git directory named by GIT_DIR counts with its commondir in the display cache key', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ext-'));
  t.after(() => fs.rmSync(unrelated, { recursive: true, force: true }));
  const got = child(
    `const d=${JSON.stringify(unrelated)}, f=${JSON.stringify(path.join(wt, 'commondir'))};
g.mainFolder(d,{blocking:false}); await new Promise(r=>setTimeout(r,1500));
const warm=g.mainFolder(d,{blocking:false});
const fs=await import('node:fs');
fs.writeFileSync(f, ${JSON.stringify(path.join(path.dirname(repo), 'nowhere'))});
const after=g.mainFolder(d,{blocking:false}), state=g._gitState(); // a new question, not the answer cached above
console.log(JSON.stringify({warm,after,started:state.running+state.waiting}))`,
    { GIT_DIR: wt }
  );
  sameFolder(got.warm, repo);
  assert.equal(got.started, 1, 'git is asked again');
  sameFolder(got.after, repo); // the last answer for the folder while that is pending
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
test('a FIFO as commondir does not block a lookup: markers say "ask Git", a display answers at once', (t) => {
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

// A display's answer from git is valid as long as its content key (the GIT_* variables, the markers on the way up: mtimes, sizes,
// commondir) is unchanged: never for a period of time. GIT_CONFIG_COUNT=0 sends a display to git without changing git's answer.
const scopeUrl = new URL('../lib/request-scope.mjs', import.meta.url).href;
const untilAnswered = `const settle=async(d,not)=>{for(let i=0;i<150;i++){if(g.mainFolder(d,{blocking:false})!==not&&!g._gitState().running&&!g._gitState().waiting)return;await new Promise(r=>setTimeout(r,20));}};`;
test('an answer from git does not expire with time: unchanged markers keep it past a minute, with no new lookup', (t) => {
  const { repo, tree } = fixture(t);
  const got = child(
    `${untilAnswered}const d=${JSON.stringify(tree)};
const first=g.mainFolder(d,{blocking:false}); await settle(d,d);
const answered=g.mainFolder(d,{blocking:false});
const real=Date.now; Date.now=()=>real()+60_001;
const later=g.mainFolder(d,{blocking:false}), laterCanon=g.canonicalFolder(d), state=g._gitState();
Date.now=()=>real()+3_600_000;
const hourLater=g.mainFolder(d,{blocking:false});
console.log(JSON.stringify({first,answered,later,laterCanon,state,hourLater}))`,
    { GIT_CONFIG_COUNT: '0' }
  );
  assert.equal(got.first, tree); // provisional, before git has answered
  sameFolder(got.answered, repo);
  sameFolder(got.later, repo); // no flip back to the folder itself at 60 s
  assert.equal(got.laterCanon, realPath(repo));
  assert.equal(got.state.running + got.state.waiting, 0, 'no new lookup for an unchanged key');
  sameFolder(got.hourLater, repo);
});

test('while the lookup for a changed key is pending, a display keeps the previous confirmed answer, never the folder itself', (t) => {
  const { repo, tree } = fixture(t);
  const got = child(
    `${untilAnswered}const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs');const d=${JSON.stringify(tree)};
g.mainFolder(d,{blocking:false}); await settle(d,d);
const m=${JSON.stringify(path.join(tree, '.git'))};
const t0=new Date(Date.now()+5000); fs.utimesSync(m,t0,t0); // only the time changed: the same content, the same key, no lookup
g.mainFolder(d,{blocking:false}); const touched=g._gitState();
fs.appendFileSync(m,'\\n'); // the bytes changed (git reads the same target): a new key
const pending=g.mainFolder(d,{blocking:false}), state=g._gitState();
await settle(d,'-');
console.log(JSON.stringify({touched:touched.running+touched.waiting,pending,started:state.running+state.waiting,after:g.mainFolder(d,{blocking:false})}))`,
    { GIT_CONFIG_COUNT: '0' }
  );
  assert.equal(got.touched, 0, 'an mtime alone is not a new key');
  sameFolder(got.pending, repo);
  assert.equal(got.started, 1, 'the changed key is looked up again');
  sameFolder(got.after, repo);
});

test('a failed git lookup is not kept: a later read asks again, at most once per key in one request', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { repo, tree } = fixture(t);
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gitfail-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const log = path.join(work, 'calls'),
    works = path.join(work, 'works');
  const bin = fakeGit(t, `echo x >> ${JSON.stringify(log)}\n[ -e ${JSON.stringify(works)} ] && exec ${JSON.stringify(real)} "$@"\nexit 1`);
  const got = child(
    `const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs');const {inRequest}=await import(${JSON.stringify(scopeUrl)});
const d=${JSON.stringify(tree)}, calls=()=>{try{return fs.readFileSync(${JSON.stringify(log)},'utf8').split('\\n').filter(Boolean).length}catch{return 0}};
const idle=async()=>{for(let i=0;i<150&&(g._gitState().running||g._gitState().waiting);i++)await new Promise(r=>setTimeout(r,20));};
const out={};
out.first=g.mainFolder(d,{blocking:false}); await idle(); out.afterFirst=calls();
await inRequest(async()=>{ out.inReq=[]; for(let i=0;i<5;i++){ out.inReq.push(g.mainFolder(d,{blocking:false})); await idle(); } });
out.afterRequest=calls();
await inRequest(async()=>{ g.mainFolder(d,{blocking:false}); await idle(); g.mainFolder(d,{blocking:false}); await idle(); });
out.afterSecondRequest=calls();
fs.writeFileSync(${JSON.stringify(works)},'');
await inRequest(async()=>{ g.mainFolder(d,{blocking:false}); await idle(); });
out.fixed=g.mainFolder(d,{blocking:false});
console.log(JSON.stringify(out))`,
    { GIT_CONFIG_COUNT: '0', PATH: bin + path.delimiter + process.env.PATH }
  );
  assert.equal(got.first, tree);
  assert.equal(got.afterFirst, 1);
  assert.deepEqual(got.inReq, Array(5).fill(tree), 'a failure is not an answer: the folder itself, never a kept failure');
  assert.equal(got.afterRequest, 2, 'one retry in that request, not five');
  assert.equal(got.afterSecondRequest, 3, 'and one in the next');
  sameFolder(got.fixed, repo, 'git answering again is picked up');
});

// With no expiry the key has to be exact: it is what decides git's answer (the GIT_* variables, the `.git` file's bytes, the
// `gitdir:` target and its `commondir` bytes), not modification times.
test('a .git file pointing somewhere else is a new key even when every mtime is unchanged', (t) => {
  const { base, tree } = fixture(t);
  const other = path.join(base, 'main-long-b');
  fs.mkdirSync(other);
  git(other, 'init', '-q');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(other, 'worktree', 'add', '-q', '-b', 'side-b', path.join(base, 'tree-b'));
  const marker = path.join(tree, '.git');
  const gitdirB = fs.readFileSync(path.join(base, 'tree-b', '.git'), 'utf8');
  const commonA = path.join(parseGitFile(fs.readFileSync(marker, 'utf8')), 'commondir');
  const commonB = path.join(parseGitFile(gitdirB), 'commondir');
  const stamp = new Date('2026-01-02T03:04:05Z');
  for (const f of [marker, commonA, commonB]) fs.utimesSync(f, stamp, stamp);
  const got = child(
    `${untilAnswered}const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs');const d=${JSON.stringify(tree)};
g.mainFolder(d,{blocking:false}); await settle(d,d);
const before=g.mainFolder(d,{blocking:false});
const st=new Date(${JSON.stringify(stamp.toISOString())});
fs.writeFileSync(${JSON.stringify(marker)}, ${JSON.stringify(gitdirB)}); fs.utimesSync(${JSON.stringify(marker)},st,st); // same mtime, other target
const s0=g._gitState(); g.mainFolder(d,{blocking:false}); const s1=g._gitState();
await settle(d,before);
console.log(JSON.stringify({before,started:(s1.running+s1.waiting)-(s0.running+s0.waiting),after:g.mainFolder(d,{blocking:false})}))`,
    { GIT_CONFIG_COUNT: '0' }
  );
  sameFolder(got.before, path.join(base, 'repo'));
  assert.equal(got.started, 1, 'the changed marker is a new question to git');
  sameFolder(got.after, other);
});

test('a lookup runs with the environment it was asked in, and an answer is kept only if that is still the key', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { base, repo } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const unrelated = path.join(base, 'unrelated');
  fs.mkdirSync(unrelated);
  const slow = Array.from({ length: 4 }, (_, i) => path.join(base, 'slow-' + i));
  for (const d of slow) fs.mkdirSync(d);
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  // the four slow lookups hold every child slot, so the next one waits in the queue
  const bin = fakeGit(t, `case "$(pwd -P)" in *slow-*) sleep 0.6; echo /nowhere/.git; echo /nowhere/.git;; *) exec ${JSON.stringify(real)} "$@";; esac`);
  const got = child(
    `const d=${JSON.stringify(unrelated)}, slow=${JSON.stringify(slow)};
const idle=async()=>{for(const end=Date.now()+20000;(g._gitState().running||g._gitState().waiting)&&Date.now()<end;)await new Promise(r=>setTimeout(r,20));};
const started=async()=>{for(const end=Date.now()+20000;g._gitState().waiting&&Date.now()<end;)await new Promise(r=>setTimeout(r,10));};
process.env.GIT_DIR=${JSON.stringify(wt)};
for (const s of slow) g.mainFolder(s,{blocking:false});
g.mainFolder(d,{blocking:false}); const queued=g._gitState().waiting;      // asked with GIT_DIR = the linked worktree's git dir
process.env.GIT_DIR=${JSON.stringify(path.join(repo, '.git'))};            // changed before that lookup starts
await started();
process.env.GIT_DIR=${JSON.stringify(wt)};                                // and back before it finishes
await idle();
const kept=g.mainFolder(d,{blocking:false}), s1=g._gitState();
// now the key changes while the lookup runs: its answer is dropped, and the next read asks again
const t0=g._gitState();
process.env.GIT_COMMON_DIR=${JSON.stringify(path.join(repo, '.git'))};
g.mainFolder(d,{blocking:false}); delete process.env.GIT_COMMON_DIR; process.env.GIT_CONFIG_COUNT='0';
await idle();
delete process.env.GIT_CONFIG_COUNT;
process.env.GIT_COMMON_DIR=${JSON.stringify(path.join(repo, '.git'))};
const s2=g._gitState(); g.mainFolder(d,{blocking:false}); const s3=g._gitState();
console.log(JSON.stringify({queued,kept,again:s1.running+s1.waiting,askedAgain:(s3.running+s3.waiting)-(s2.running+s2.waiting)}))`,
    { PATH: bin + path.delimiter + process.env.PATH }
  );
  assert.equal(got.queued, 1, 'the lookup had to wait for a slot');
  sameFolder(got.kept, repo); // what git says with the GIT_DIR it was asked under, not with the one that was set when it started
  assert.equal(got.again, 0);
  assert.equal(got.askedAgain, 1, 'an answer whose key changed while it ran was not kept');
});

test('answers are kept per key: going back to an earlier key uses its own answer, and that is what a later pending lookup shows', (t) => {
  const { repo, tree } = fixture(t);
  const wt = path.join(repo, '.git', 'worktrees', fs.readdirSync(path.join(repo, '.git', 'worktrees'))[0]);
  const got = child(
    `const d=${JSON.stringify(tree)};
const idle=async()=>{for(const end=Date.now()+20000;(g._gitState().running||g._gitState().waiting)&&Date.now()<end;)await new Promise(r=>setTimeout(r,20));};
process.env.GIT_DIR=${JSON.stringify(wt)}; g.mainFolder(d,{blocking:false}); await idle(); const k1=g.mainFolder(d,{blocking:false});
process.env.GIT_DIR=${JSON.stringify(path.join(repo, '.git'))}; g.mainFolder(d,{blocking:false}); await idle(); const k2=g.mainFolder(d,{blocking:false});
process.env.GIT_DIR=${JSON.stringify(wt)}; const back=g.mainFolder(d,{blocking:false}), s=g._gitState();
process.env.GIT_CONFIG_COUNT='0'; const pending=g.mainFolder(d,{blocking:false});
await idle();
console.log(JSON.stringify({k1,k2,back,startedOnBack:s.running+s.waiting,pending}))`
  );
  sameFolder(got.k1, repo);
  assert.equal(got.k2, tree);
  sameFolder(got.back, repo); // the first key's own answer, at once
  assert.equal(got.startedOnBack, 0);
  sameFolder(got.pending, repo); // the answer last used for the folder, not the one of the key before
});

test('one failed lookup per key per request, even when a write in between clears the request memo', (t) => {
  if (process.platform === 'win32') return t.skip('fake git is a shell script');
  const { tree } = fixture(t);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gitonce-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const log = path.join(work, 'calls');
  const bin = fakeGit(t, `echo x >> ${JSON.stringify(log)}\nexit 1`);
  const got = child(
    `const fs=(await import('node:module')).createRequire(process.cwd()+'/')('node:fs');const {inRequest,forget}=await import(${JSON.stringify(scopeUrl)});
const d=${JSON.stringify(tree)}, calls=()=>{try{return fs.readFileSync(${JSON.stringify(log)},'utf8').split('\\n').filter(Boolean).length}catch{return 0}};
const idle=async()=>{for(const end=Date.now()+20000;(g._gitState().running||g._gitState().waiting)&&Date.now()<end;)await new Promise(r=>setTimeout(r,20));};
await inRequest(async()=>{ g.mainFolder(d,{blocking:false}); await idle(); forget(); g.mainFolder(d,{blocking:false}); await idle(); });
console.log(JSON.stringify({calls:calls()}))`,
    { GIT_CONFIG_COUNT: '0', PATH: bin + path.delimiter + process.env.PATH }
  );
  assert.equal(got.calls, 1);
});
