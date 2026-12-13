import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { mainFolder, canonicalFolder, realPath } from '../lib/gitroot.mjs';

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

test('with GIT_DIR in the environment Git decides; a server asking without blocking is answered at once and later correctly', async (t) => {
  const { repo, tree } = fixture(t);
  const moduleUrl = new URL('../lib/gitroot.mjs', import.meta.url).href;
  // GIT_DIR pointing at the linked worktree's own git dir: Git (not the marker files) must be asked
  const script = `const {mainFolder}=await import(${JSON.stringify(moduleUrl)});
const first=mainFolder(${JSON.stringify(tree)},{blocking:false});
await new Promise(r=>setTimeout(r,1500));
const later=mainFolder(${JSON.stringify(tree)},{blocking:false});
const sync=mainFolder(${JSON.stringify(tree)});
console.log(JSON.stringify({first,later,sync}));`;
  const env = { ...process.env, GIT_DIR: path.join(repo, '.git') };
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const d = JSON.parse(r.stdout);
  // the first answer is provisional (the folder itself), never a wait for a child process
  assert.equal(d.first, tree);
  // with GIT_DIR set to the main repo's .git directory, git sees common === own: the folder is its own project
  assert.equal(d.later, viaGitEnv(tree, env));
  assert.equal(d.sync, viaGitEnv(tree, env));
});
function viaGitEnv(dir, env) {
  const run = (...a) => execFileSync('git', a, { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  try {
    const common = run('rev-parse', '--path-format=absolute', '--git-common-dir');
    const own = run('rev-parse', '--path-format=absolute', '--git-dir');
    if (common !== own && path.basename(common) === '.git') return path.dirname(common);
  } catch {}
  return dir;
}
