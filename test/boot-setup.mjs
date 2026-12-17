import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-boot-test-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { installService, SERVICES, DAEMON_DIR } = await import('../lib/service.mjs');
const actions = await import('../lib/actions.mjs');

test('an already-correct boot service refreshes stale staging', { skip: process.platform !== 'darwin' }, async t => {
  const label = SERVICES.tailscaled.launchd;
  const stage = path.join(home, 'state/boot', label + '.plist');
  const args = ['/example/tailscaled', '--port=0'];
  const first = await installService('tailscaled', args, {}, 'launchd-boot');
  assert.equal(first.needsRoot, true);
  const desired = fs.readFileSync(stage, 'utf8');
  fs.writeFileSync(stage, desired.replace('/example/tailscaled', '/old/tailscaled'));
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => file === path.join(DAEMON_DIR, label + '.plist') ? desired : read(file, ...rest));
  const result = await installService('tailscaled', args, {}, 'launchd-boot');
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(stage, 'utf8'), desired);
});

test('interaction unavailable is distinct from cancellation or denied credentials', () => {
  assert.equal(typeof actions.bootOutcome, 'function');
  const noUi = actions.bootOutcome(new Error('osascript'), 'execution error: 管理员用户名或密码不正确。 (-60007)');
  assert.equal(noUi.code, 'interaction-unavailable');
  assert.equal(noUi.canceled, false);
  assert.equal(actions.bootOutcome(new Error('cancel'), 'User canceled. (-128)').canceled, true);
  assert.equal(actions.bootOutcome(new Error('denied'), 'Denied (-60005)').code, 'denied');
  assert.equal(actions.bootOutcome(null, '').ok, true);
});

test('authorization agent is scoped to this installation and runs in the GUI session', () => {
  assert.equal(typeof actions.bootAgent, 'function');
  const plan = actions.bootAgent({ uid: 501, script: 'do shell script "safe"', node: '/example/node' });
  assert.equal(plan.domain, 'gui/501');
  assert.equal(plan.label, SERVICES.server.launchd + '.boot-setup');
  assert.match(plan.xml, /<key>LimitLoadToSessionType<\/key><string>Aqua<\/string>/);
  assert.match(plan.xml, /<string>\/example\/node<\/string>/);
  assert.doesNotMatch(plan.xml, /<key>UserName<\/key>|<key>KeepAlive<\/key><true/);
  assert.throws(() => actions.bootAgent({ uid: 0, script: '', node: '/example/node' }), /user/i);
});

test('the home card says what the administrator step will do', { skip: process.platform !== 'darwin' }, async t => {
  const { updateConfig } = await import('../lib/store.mjs');
  const user = os.userInfo().username;
  const plist = (prog) => `<?xml version="1.0"?><plist><dict><key>UserName</key><string>${user}</string><key>Program</key><string>${prog}</string></dict></plist>`;
  const server = SERVICES.server.launchd, node = SERVICES.tailscaled.launchd;
  fs.mkdirSync(path.join(home, 'state/boot'), { recursive: true });
  fs.rmSync(path.join(home, 'state/boot', node + '.plist'), { force: true });
  fs.writeFileSync(path.join(home, 'state/boot', server + '.plist'), plist('/example/server'));
  const installed = new Map([[server, plist('/example/server')], [node, plist('/example/tailscaled')]]);
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    for (const [label, text] of installed) if (file === path.join(DAEMON_DIR, label + '.plist')) return text;
    if (String(file).startsWith(DAEMON_DIR + path.sep)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return read(file, ...rest);
  });
  // After the move: the server's boot service is in place, the old device's is left over
  updateConfig(c => ({ ...c, service: 'launchd-boot', access: 'tailscale' }));
  assert.deepEqual(actions.bootWork(), { install: false, leftover: true });
  assert.equal(actions.bootKind(), 'leftover');
  // A changed server service on this computer's Tailscale: an update, never the promise of access before login
  installed.set(server, plist('/old/server'));
  assert.equal(actions.bootKind(), 'update');
  updateConfig(c => ({ ...c, access: 'local' }));
  assert.equal(actions.bootKind(), 'update');
  // Only FolioPier AI's own device runs before login
  updateConfig(c => ({ ...c, access: 'tailscale-node' }));
  assert.equal(actions.bootKind(), 'boot');
  // Starting at login has nothing for an administrator to do
  updateConfig(c => ({ ...c, service: 'launchd', access: 'tailscale' }));
  assert.deepEqual(actions.bootWork(), { install: false, leftover: false });
  assert.equal(actions.bootPending(), false);
});
