// 经中转访问时通知里的链接指向中转的地址（只用虚构内容）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-notify-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_DATA', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_PORT', 'MYDASH_BASE_URL']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const CONFIG = path.join(home, 'config.json');
const writeConfig = cfg => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify(cfg)); };
writeConfig({});
const notify = await import('../lib/notify.mjs');
const relay = await import('../lib/relay.mjs');
const { baseUrl } = await import('../lib/store.mjs');
const { addSubscription, subscriptions, removeSubscription } = await import('../lib/webpush.mjs');

async function withWebhook(run) {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/hook`;
  writeConfig({ notify: notify.withChannels(notify.notifySettings({ notify: {} }), [
    { id: notify.newChannelId(), type: 'webhook', url },
  ]) });
  try { await run(bodies, url); } finally {
    server.close();
    writeConfig({});
  }
}

test('pushLink uses the origin a browser subscribed from', () => {
  assert.equal(notify.pushLink({ origin: 'https://relay.example' }, '/p/a/b', 'http://127.0.0.1:4870'), 'https://relay.example/p/a/b');
  assert.equal(notify.pushLink({}, '/p/a/b', 'http://127.0.0.1:4870'), 'http://127.0.0.1:4870/p/a/b');
});

test('other channels link to the relay once one is registered', () => {
  writeConfig({});
  assert.equal(notify.linkBase(), baseUrl());
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  assert.equal(notify.linkBase(), 'https://relay.example');
  writeConfig({ notify: { linkBase: 'local' } });
  assert.equal(notify.linkBase(), baseUrl());
  writeConfig({});
  relay.removeRelay('hosted');
  assert.equal(notify.linkBase(), baseUrl());
});

test('a generic webhook receives the relay link', async () => {
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  try {
    await withWebhook(async bodies => {
      const result = await notify.sendPush({ title: 'x', path: '/p/a/b' });
      assert.equal(result.ok, true);
      assert.equal(bodies.length, 1);
      assert.match(bodies[0], /https:\/\/relay\.example\/p\/a\/b/);
    });
  } finally { relay.removeRelay('hosted'); }
});

test('the external comment push carries a link', async () => {
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  try {
    await withWebhook(async (bodies, url) => {
      const result = await notify.sendPush(notify.externalCommentMessage({ project: 'garden', slug: 'seeds' }));
      assert.equal(result.ok, true);
      assert.equal(bodies.length, 1);
      assert.match(bodies[0], /https:\/\/relay\.example\/p\/garden\/seeds/);
      // the link is there even without a relay (the old call passed url:, so it was empty)
      relay.removeRelay('hosted');
      writeConfig({ notify: notify.withChannels(notify.notifySettings({ notify: {} }), [
        { id: notify.newChannelId(), type: 'webhook', url },
      ]) });
      const local = await notify.sendPush(notify.externalCommentMessage({ project: 'garden', slug: 'seeds' }));
      assert.equal(local.ok, true);
      assert.equal(bodies.length, 2);
      assert.match(bodies[1], /http:\/\/127\.0\.0\.1:4870\/p\/garden\/seeds/);
    });
  } finally { relay.removeRelay('hosted'); }
});

test('a subscription records only a relay that is registered now', () => {
  const sub = {
    endpoint: 'http://127.0.0.1:9/push',
    keys: {
      p256dh: Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString('base64url'),
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  };
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  const hosted = () => relay.listRelays().find(r => r.name === 'hosted');
  try {
    assert.equal(addSubscription(sub, { device: 'test', relay: { ...hosted(), origin: 'https://other.example' } }), null);
    assert.equal(addSubscription(sub, { device: 'test', relay: { ...hosted(), created: '2001-01-01T00:00:00.000Z' } }), null);
    assert.equal(subscriptions().length, 0);
    assert.equal(addSubscription(sub, { device: 'test', relay: hosted() }), 1);
    assert.equal(subscriptions()[0].origin, 'https://relay.example');
    assert.equal(addSubscription({ ...sub, endpoint: 'http://127.0.0.1:10/push' }, { device: 'test' }), 2);
    assert.equal('origin' in subscriptions().find(x => x.endpoint === 'http://127.0.0.1:10/push'), false);
    removeSubscription(sub.endpoint);
    removeSubscription('http://127.0.0.1:10/push');
  } finally { relay.removeRelay('hosted'); }
});

test('links to this computer use the address the server provides', () => {
  writeConfig({});
  notify.setLocalLinkBase(() => 'https://wb.tailnet-test.ts.net/');
  try {
    assert.equal(notify.linkBase(), 'https://wb.tailnet-test.ts.net');
    relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
    writeConfig({ notify: { linkBase: 'local' } });
    assert.equal(notify.linkBase(), 'https://wb.tailnet-test.ts.net');
  } finally {
    notify.setLocalLinkBase(() => notify.httpsUrl() || baseUrl());
    writeConfig({});
    try { relay.removeRelay('hosted'); } catch {}
  }
});

test('removing a relay stops web push to browsers that subscribed through it', async () => {
  const sub = endpoint => ({ endpoint, keys: { p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); req.resume(); req.on('end', () => { res.writeHead(201); res.end(); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    addSubscription(sub(`${base}/via-relay`), { relay: relay.listRelays().find(r => r.name === 'hosted') });
    addSubscription(sub(`${base}/local`), {});
    relay.removeRelay('hosted');
    const { sendWebPush } = await import('../lib/webpush.mjs');
    const r = await sendWebPush({ title: 'x', path: '/' }, { subject: 'https://wb.tailnet-test.ts.net', fallback: 'https://wb.tailnet-test.ts.net' });
    assert.equal(r.sent, 1, JSON.stringify(r));
    assert.deepEqual(hits, ['/local']);
    assert.deepEqual(subscriptions().map(x => x.endpoint), [`${base}/local`]);
  } finally {
    server.close();
    for (const x of subscriptions()) removeSubscription(x.endpoint);
    try { relay.removeRelay('hosted'); } catch {}
  }
});
