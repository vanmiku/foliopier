// sudo foliopier service boot：系统级服务的停和起。launchctl 换成假的，不碰真系统
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placeDaemon } from '../lib/service.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-boot-daemon-'));
const XML = '<plist><dict><key>Label</key><string>mydash.server</string></dict></plist>\n';
// 假 launchd：bootout 之后还要 print 两次才真正卸掉；卸干净之前 bootstrap 报 5: Input/output error
function fakeLaunchd({ loaded = true, lingers = 2, failFirst = 0 } = {}) {
  const calls = []; let state = loaded ? 'running' : 'gone', left = 0, fails = failFirst;
  const run = (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'print') { if (state === 'stopping' && --left <= 0) state = 'gone'; return { ok: state !== 'gone', out: '' }; }
    if (args[0] === 'bootout') { if (state === 'running') { state = 'stopping'; left = lingers; } return { ok: true, out: '' }; }
    if (args[0] === 'bootstrap') {
      if (state !== 'gone' || fails-- > 0) return { ok: false, out: 'Bootstrap failed: 5: Input/output error' };
      state = 'running'; return { ok: true, out: '' };
    }
    return { ok: false, out: 'unknown' };
  };
  return { run, calls, state: () => state };
}
const write = (f, xml) => fs.writeFileSync(f, xml);
const wait = async () => {};

test('a daemon that is installed unchanged and running is left alone', async () => {
  const dst = path.join(tmp, 'same.plist'); fs.writeFileSync(dst, XML);
  const l = fakeLaunchd();
  const r = await placeDaemon('mydash.server', dst, XML, { run: l.run, write, wait });
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.ok(!l.calls.some(c => c.startsWith('bootout') || c.startsWith('bootstrap')), l.calls.join('; '));
  assert.equal(l.state(), 'running');
});

test('a changed daemon is started only after launchd has let go of the old one', async () => {
  const dst = path.join(tmp, 'changed.plist'); fs.writeFileSync(dst, XML.replace('mydash', 'old'));
  const l = fakeLaunchd({ lingers: 3 });
  const r = await placeDaemon('mydash.server', dst, XML, { run: l.run, write, wait });
  assert.equal(r.ok, true, r.out);
  assert.equal(fs.readFileSync(dst, 'utf8'), XML);
  assert.equal(l.state(), 'running');
});

test('an installed but stopped daemon is started again', async () => {
  const dst = path.join(tmp, 'stopped.plist'); fs.writeFileSync(dst, XML);
  const l = fakeLaunchd({ loaded: false });
  const r = await placeDaemon('mydash.server', dst, XML, { run: l.run, write, wait });
  assert.equal(r.ok, true);
  assert.equal(l.state(), 'running');
});

test('a bootstrap that fails for a moment is tried again, and a lasting failure is reported', async () => {
  const dst = path.join(tmp, 'retry.plist');
  const l = fakeLaunchd({ loaded: false, failFirst: 2 });
  assert.equal((await placeDaemon('mydash.server', dst, XML, { run: l.run, write, wait })).ok, true);
  const bad = fakeLaunchd({ loaded: false, failFirst: 99 });
  const r = await placeDaemon('mydash.server', path.join(tmp, 'bad.plist'), XML, { run: bad.run, write, wait });
  assert.equal(r.ok, false);
  assert.match(r.out, /Input\/output error/);
});
