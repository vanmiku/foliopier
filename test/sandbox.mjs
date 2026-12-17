// An agent's sandbox blocking FolioPier AI: the commands say so instead of throwing a stack trace.
// The real thing on macOS (sandbox-exec, the same Seatbelt the agents use); the helper everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandboxBlocked } from '../lib/sandbox.mjs';

test('a block is recognised from fs and fetch errors and from a code', () => {
  assert.equal(sandboxBlocked(Object.assign(new Error('x'), { code: 'EPERM' })), true);
  assert.equal(sandboxBlocked(Object.assign(new TypeError('fetch failed'), { cause: { code: 'EPERM' } })), true);
  assert.equal(sandboxBlocked('EACCES'), true);
  assert.equal(sandboxBlocked('EROFS'), true);
  for (const other of ['ECONNREFUSED', 'TimeoutError', '', null, undefined, new Error('plain')]) assert.equal(sandboxBlocked(other), false);
});

const seatbelt = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec');

function run(t, profile, json) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-sandbox-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 4999, lang: 'en', access: 'local' }));
  const doc = path.join(root, 'note.md'); fs.writeFileSync(doc, '# Made-up note\n\nNothing here.\n');
  const env = { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', MYDASH_PORT: '4999' };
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
