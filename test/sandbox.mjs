// An agent's sandbox blocking FolioPier AI: the commands say so instead of throwing a stack trace.
// The real thing on macOS (sandbox-exec, the same Seatbelt the agents use); the helper everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandboxBlocked, loopbackBlocked } from '../lib/sandbox.mjs';
import { HOME, DATA_DIR } from '../lib/store.mjs';

test('a block is recognised in FolioPier AI\'s own folders and on the way to 127.0.0.1, nowhere else', () => {
  const fsError = (code, p) => Object.assign(new Error(`${code}: operation not permitted, open '${p}'`), { code, path: p });
  assert.equal(sandboxBlocked(fsError('EPERM', path.join(DATA_DIR, 'proj', 'item', '.tmp-1', 'a.md'))), true);
  assert.equal(sandboxBlocked(fsError('EROFS', path.join(HOME, 'state', 'open-items.json'))), true);
  assert.equal(sandboxBlocked(Object.assign(new Error('x'), { code: 'EACCES', path: path.join(os.tmpdir(), 'elsewhere.md'), dest: path.join(DATA_DIR, 'p', 's', 'v1', 'a.md') })), true);
  // an ordinary permission error elsewhere (a file the user asked to publish) is reported as what it is
  assert.equal(sandboxBlocked(fsError('EACCES', path.join(os.tmpdir(), 'unreadable-note.md'))), false);
  assert.equal(sandboxBlocked(fsError('EACCES', HOME + '-other/x')), false);
  assert.equal(sandboxBlocked(Object.assign(new Error('x'), { code: 'EPERM' })), false); // no path: nothing says it is ours
  const fetchError = code => Object.assign(new TypeError('fetch failed'), { cause: { code, syscall: 'connect', address: '127.0.0.1' } });
  assert.equal(sandboxBlocked(fetchError('EPERM')), true);
  assert.equal(loopbackBlocked('EACCES'), true);
  assert.equal(loopbackBlocked('EROFS'), true);
  for (const other of ['ECONNREFUSED', 'TimeoutError', '', null, undefined, new Error('plain'), fetchError('ECONNREFUSED')]) assert.equal(sandboxBlocked(other), false);
});

const seatbelt = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec');

function run(t, profile, json) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-sandbox-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 4999, lang: 'en', access: 'local' }));
  const doc = path.join(root, 'note.md'); fs.writeFileSync(doc, '# Made-up note\n\nNothing here.\n');
  const env = { ...process.env, MYDASH_HOME: home, MYDASH_DATA: path.join(home, 'data'), MYDASH_LANG: 'en', MYDASH_PORT: '4999' };
  for (const k of ['MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_BASE_URL']) delete env[k];
  const args = [path.resolve('bin/mydash.mjs'), 'publish', doc, '--force-project', 'sandbox-test', '--slug', 'made-up-note', ...(json ? ['--json'] : [])];
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile(home), process.execPath, ...args], { env, cwd: root, encoding: 'utf8', timeout: 60000 });
  return { ...r, home };
}

test('publishing inside a sandbox that blocks the data folder says to run it outside', { skip: !seatbelt }, (t) => {
  const profile = home => `(version 1)(allow default)(deny file-write* (subpath "${home}/data"))`;
  const r = run(t, profile, false);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /EPERM/);
  assert.match(r.stderr, /outside the sandbox/);
  assert.doesNotMatch(r.stderr, /\n\s+at /); // no stack trace
  const j = run(t, profile, true);
  assert.equal(j.status, 1);
  const out = JSON.parse(j.stdout);
  assert.equal(out.ok, false); assert.equal(out.sandbox, true); assert.match(out.fix, /outside the sandbox/);
});

test('publishing inside a sandbox that blocks 127.0.0.1 saves the item and says why the service was not told', { skip: !seatbelt }, (t) => {
  const profile = () => '(version 1)(allow default)(deny network-outbound (remote ip "localhost:*"))';
  const r = run(t, profile, false);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /sandbox blocks 127\.0\.0\.1/);
  assert.doesNotMatch(r.stderr, /not responding/);
  assert.ok(fs.existsSync(path.join(r.home, 'data', 'sandbox-test', 'made-up-note', 'meta.json')));
  const j = run(t, profile, true);
  assert.equal(j.status, 0);
  const out = JSON.parse(j.stdout);
  assert.equal(out.serverAlive, false); assert.equal(out.sandbox, true);
});

test('a sandbox that blocks only the state folder: the version is saved and publishing again is not suggested', { skip: !seatbelt }, (t) => {
  const profile = home => `(version 1)(allow default)(deny file-write* (subpath "${home}/state"))(deny network-outbound (remote ip "localhost:*"))`;
  const r = run(t, profile, false);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Published: .* v1/);
  assert.match(r.stderr, /version 1 is saved/);
  assert.doesNotMatch(r.stderr, /again outside the sandbox/);
  assert.ok(fs.existsSync(path.join(r.home, 'data', 'sandbox-test', 'made-up-note', 'v1')));
});

test('an unreadable file of the user\'s own is an ordinary error, not a sandbox', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-perm-')));
  t.after(() => { try { fs.chmodSync(path.join(root, 'locked.md'), 0o644); } catch {} fs.rmSync(root, { recursive: true, force: true }); });
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 4999, lang: 'en', access: 'local' }));
  const doc = path.join(root, 'locked.md'); fs.writeFileSync(doc, '# Made-up locked note\n'); fs.chmodSync(doc, 0);
  const env = { ...process.env, MYDASH_HOME: home, MYDASH_DATA: path.join(home, 'data'), MYDASH_LANG: 'en', MYDASH_PORT: '4999' };
  for (const k of ['MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_BASE_URL']) delete env[k];
  const r = spawnSync(process.execPath, [path.resolve('bin/mydash.mjs'), 'publish', doc, '--force-project', 'perm-test', '--slug', 'locked', '--json'], { env, cwd: root, encoding: 'utf8', timeout: 60000 });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout + r.stderr, /outside the sandbox|"sandbox":true/);
});
