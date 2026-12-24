// 经中转访问时通知里的链接指向中转的地址（只用虚构内容）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-notify-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_DATA', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_PORT', 'MYDASH_BASE_URL']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const CONFIG = path.join(home, 'config.json');
const writeConfig = cfg => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(CONFIG, JSON.stringify(cfg)); };
writeConfig({});
const notify = await import('../lib/notify.mjs');
const relay = await import('../lib/relay.mjs');
const { baseUrl, readConfig } = await import('../lib/store.mjs');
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

test('registering a relay does not change links that other devices can already open', () => {
  const tailnet = 'https://wb.tailnet-test.ts.net';
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  try {
    for (const local of [tailnet, 'http://wb.tailnet-test.ts.net:4870', 'http://192.0.2.7:4870']) {
      notify.setLocalLinkBase(() => local);
      writeConfig({});
      assert.equal(notify.linkBase(), local, 'automatic');
      writeConfig({ notify: { linkBase: 'relay' } });
      assert.equal(notify.linkBase(), 'https://relay.example', 'the relay when the user chose it');
      writeConfig({ notify: { linkBase: 'auto' } });
      assert.equal(notify.linkBase(), 'https://relay.example', '0.6.1 stored that choice as auto');
    }
    writeConfig({});
    for (const local of ['http://127.0.0.1:4870', 'http://localhost:4870', 'http://[::1]:4870', '']) {
      notify.setLocalLinkBase(() => local);
      assert.equal(notify.linkBase(), 'https://relay.example', 'an address only this computer can open: ' + local);
    }
  } finally {
    notify.setLocalLinkBase(() => notify.httpsUrl() || baseUrl());
    writeConfig({});
    relay.removeRelay('hosted');
  }
});

test('an "auto" that 0.6.1 stored with a channel, before there was any relay, is not a choice of the relay', () => {
  const tailnet = 'https://wb.tailnet-test.ts.net', channels = [{ type: 'webhook', url: 'http://127.0.0.1:9/hook' }];
  notify.setLocalLinkBase(() => tailnet);
  try {
    writeConfig({ lang: 'en', notify: { channels, daily: '08:30', linkBase: 'auto' } });
    relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
    assert.equal(notify.linkBase(), tailnet);
    assert.deepEqual(readConfig(), { lang: 'en', notify: { channels, daily: '08:30' } }, 'nothing else changes');
    // with a relay there, the same value may be a choice: a second relay or a new token leaves it
    writeConfig({ notify: { channels, linkBase: 'auto' } });
    relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
    assert.equal(notify.linkBase(), 'https://relay.example');
  } finally {
    notify.setLocalLinkBase(() => notify.httpsUrl() || baseUrl());
    writeConfig({});
    relay.removeRelay('hosted');
  }
});

test('automatic uses the relay while this computer refuses its own address', () => {
  const tailnet = 'https://wb.tailnet-test.ts.net';
  let works = true;
  notify.setLocalLinkBase(() => tailnet, url => { assert.equal(url, tailnet); return works; });
  relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  try {
    writeConfig({});
    assert.equal(notify.linkBase(), tailnet);
    works = false; // signed in to another tailnet
    assert.equal(notify.linkBase(), 'https://relay.example');
    writeConfig({ notify: { linkBase: 'local' } });
    assert.equal(notify.linkBase(), tailnet, 'the user chose it');
  } finally {
    notify.setLocalLinkBase(() => notify.httpsUrl() || baseUrl());
    writeConfig({});
    relay.removeRelay('hosted');
  }
});

test('the daily summary command keeps the choice of address', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-daily-'));
  const file = path.join(dir, 'config.json');
  const daily = when => { spawnSync(process.execPath, ['bin/mydash.mjs', 'notify', 'daily', when], { env: { ...process.env, MYDASH_HOME: dir } }); const n = JSON.parse(fs.readFileSync(file, 'utf8')).notify; return [n.daily, n.linkBase]; };
  try {
    fs.writeFileSync(file, JSON.stringify({ lang: 'en', notify: { channels: [], daily: '08:30', linkBase: 'relay' } }));
    assert.deepEqual(daily('09:00'), ['09:00', 'relay']);
    assert.deepEqual(daily('off'), [undefined, 'relay']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the choice of address survives changes to the channels', () => {
  const channel = { id: notify.newChannelId(), type: 'webhook', url: 'http://127.0.0.1:9/hook' };
  for (const [stored, kept] of [[undefined, undefined], ['local', 'local'], ['relay', 'relay'], ['auto', 'relay']]) {
    const raw = { channels: [], ...(stored ? { linkBase: stored } : {}) };
    assert.equal(notify.withChannels(raw, [channel]).linkBase, kept, 'from the config: ' + stored);
    assert.equal(notify.withChannels(notify.notifySettings({ notify: raw }), [channel]).linkBase, kept, 'from the settings: ' + stored);
    assert.equal(notify.withChannel(raw, 'webhook', { url: channel.url }).linkBase, kept, 'from the command line: ' + stored);
  }
});

test('the settings page stores automatic, this computer or the relay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-link-choice-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  const env = { ...process.env, MYDASH_HOME: dir, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(port + 1), MYDASH_TAILSCALE_CLI: '/nonexistent' };
  spawnSync(process.execPath, ['bin/mydash.mjs', 'relay', 'add', 'hosted', '--origin', 'https://relay.example'], { env });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, contentPort: port + 1, lang: 'en', baseUrl: 'http://wb.tailnet-test.ts.net', notify: { channels: [], daily: '08:30', linkBase: 'auto' } }));
  const child = spawn(process.execPath, ['server.mjs'], { env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).notify;
  const save = async body => (await fetch(base + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: base }, body: JSON.stringify(body) })).status;
  const selected = async () => /<select id="s-notify-link-base"[\s\S]*?<\/select>/.exec(await (await fetch(base + '/settings?section=notifications', { headers: { Accept: 'text/html' } })).text())?.[0].match(/value="(\w+)" selected/)?.[1];
  try {
    for (let i = 0; ; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} if (i > 100) throw Error('the server did not start'); await new Promise(r => setTimeout(r, 100)); }
    assert.equal(await selected(), 'relay', '0.6.1 stored the relay choice as auto');
    assert.match(await (await fetch(base + '/settings', { headers: { Accept: 'text/html' } })).text(), /<footer[\s\S]*browsers signed in through the relay[\s\S]*<\/footer>/);
    assert.equal(await save({ daily: '09:00' }), 200);
    assert.deepEqual([stored().daily, stored().linkBase], ['09:00', 'relay'], 'another setting keeps the choice');
    for (const [choice, kept] of [['local', 'local'], ['relay', 'relay'], ['auto', undefined]]) {
      assert.equal(await save({ notifyLinkBase: choice }), 200, choice);
      assert.equal(stored().linkBase, kept, choice);
      assert.equal(await selected(), choice);
    }
    assert.equal(await save({ notifyLinkBase: 'elsewhere' }), 400);
  } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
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
