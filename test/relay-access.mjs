// 经中转访问：登记中转和令牌，认出中转请求，管这台电脑的事只能在电脑上做（只用虚构内容）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_DATA', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_PORT', 'MYDASH_BASE_URL']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const relay = await import('../lib/relay.mjs');
const STORE = path.join(home, 'state', 'relays.json');
const codeOf = fn => { try { fn(); } catch (e) { return e.code; } return null; };

test('addRelay returns a token once and stores only its hash', () => {
  const r = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  assert.match(r.token, /^fpr_[A-Za-z0-9_-]{43}$/);
  assert.equal(fs.readFileSync(STORE, 'utf8').includes(r.token), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(STORE).mode & 0o777, 0o600);
  assert.equal(relay.relayFor(r.token).origin, 'https://relay.example');
  assert.equal(relay.relayFor('fpr_wrong'), null);
  assert.equal(relay.relayFor(''), null);
  assert.equal(relay.relayFor(undefined), null);
  assert.equal(JSON.stringify(relay.listRelays()).includes('hash'), false);
  relay.removeRelay('hosted');
});

test('adding the same name rotates the token', () => {
  const a = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  const b = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  assert.equal(relay.relayFor(a.token), null);
  assert.equal(relay.relayFor(b.token).name, 'hosted');
  assert.equal(relay.listRelays().length, 1);
  relay.removeRelay('hosted');
});

test('origin, name and account URL are validated', () => {
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'http://relay.example' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example/path' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://u@relay.example' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example/?x=1' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'not a url' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'Bad Name', origin: 'https://relay.example' })), 'NAME');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/account' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/_fp//evil.example' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/_fp/a"b' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'local', origin: 'http://127.0.0.1:9' })), null);
  assert.equal(codeOf(() => relay.addRelay({ name: 'acct', origin: 'https://relay.example', accountUrl: '/_fp/account' })), null);
  assert.equal(relay.listRelays().find(r => r.name === 'acct').accountUrl, '/_fp/account');
  relay.removeRelay('local'); relay.removeRelay('acct');
});

test('relayContentOrigin accepts only a bare https origin', () => {
  assert.equal(relay.relayContentOrigin('https://abc.relay.example'), 'https://abc.relay.example');
  assert.equal(relay.relayContentOrigin('https://abc.relay.example/x'), null);
  assert.equal(relay.relayContentOrigin('http://abc.relay.example'), null);
  assert.equal(relay.relayContentOrigin('https://u@abc.relay.example'), null);
  assert.equal(relay.relayContentOrigin('https://abc.relay.example?x'), null);
  assert.equal(relay.relayContentOrigin(''), null);
  assert.equal(relay.relayContentOrigin(undefined), null);
});

test('removeRelay revokes and relayLinkOrigin follows the latest', () => {
  assert.equal(relay.relayLinkOrigin(), null);
  const a = relay.addRelay({ name: 'a', origin: 'https://a.relay.example' });
  relay.addRelay({ name: 'b', origin: 'https://b.relay.example' });
  assert.equal(relay.relayLinkOrigin(), 'https://b.relay.example');
  assert.equal(relay.removeRelay('b'), 1);
  assert.equal(relay.relayLinkOrigin(), 'https://a.relay.example');
  const before = relay.relaysVersion();
  assert.equal(relay.removeRelay('a'), 1);
  assert.equal(relay.relayFor(a.token), null);
  assert.equal(relay.relayLinkOrigin(), null);
  assert.equal(relay.removeRelay('a'), 0);
  assert.notEqual(relay.relaysVersion(), before);
});

test('using a token never rewrites the registry, so a removal made meanwhile stays removed', () => {
  const a = relay.addRelay({ name: 'used', origin: 'https://used.relay.example' });
  const file = path.join(process.env.MYDASH_HOME, 'state', 'relays.json');
  const before = fs.readFileSync(file, 'utf8');
  assert.ok(relay.relayFor(a.token));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(relay.listRelays().find(r => r.name === 'used').lastUsed, /^\d{4}-/);
  relay.removeRelay('used');
  assert.equal(relay.relayFor(a.token), null);
  assert.equal(relay.listRelays().some(r => r.name === 'used'), false);
});

// ---- 真的服务器：中转请求走一遍 gate 和各个接口 ----
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const srvHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-srv-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-work-'));
const port = 6100 + Math.floor(Math.random() * 400) * 2;
fs.writeFileSync(path.join(srvHome, 'config.json'), JSON.stringify({ port, contentPort: port + 1, access: 'local', lang: 'en', terminalSessions: { enabled: true, send: true } }));
const BASE = 'http://wb.tailnet-test.ts.net:4870';
fs.mkdirSync(path.join(srvHome, 'home'));
const env = { ...process.env, MYDASH_HOME: srvHome, MYDASH_DATA: path.join(srvHome, 'data'), MYDASH_LANG: 'en', MYDASH_TEST_REVEAL_LOG: path.join(srvHome, 'reveal.log'), MYDASH_TAILSCALE_CLI: path.join(srvHome, 'no-tailscale'), MYDASH_BASE_URL: BASE, HOME: path.join(srvHome, 'home') };
for (const k of ['MYDASH_PORT', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'CLAUDECODE', 'CODEX_THREAD_ID']) delete env[k];
const cli = (...a) => execFileSync(process.execPath, [path.join(root, 'bin', 'mydash.mjs'), ...a], { cwd: work, env, encoding: 'utf8' });
fs.writeFileSync(path.join(work, 'notes.md'), '# Seed list\n\nBeans, peas.\n');
cli('publish', 'notes.md', '--force-project', 'garden', '--slug', 'seeds');
fs.writeFileSync(path.join(work, 'chart.html'), '<!doctype html><title>Rain chart</title><p>Rainfall by month</p>');
cli('publish', 'chart.html', '--force-project', 'garden', '--slug', 'rain');
const ORIGIN = 'https://relay.example';
const added = () => JSON.parse(cli('relay', 'add', 'hosted', '--origin', ORIGIN, '--account-url', '/_fp/account', '--json')).token;
let TOKEN = added();
const server = spawn(process.execPath, [path.join(root, 'server.mjs')], { env, stdio: 'ignore' });
const HOST = `127.0.0.1:${port}`;
// node:http, so the Host header can be set like a relay connector or an attacker would
function req(method, p, { headers = {}, body, host = HOST } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: host, ...(data ? { 'Content-Type': 'application/json', 'X-Mydash': '1' } : {}), ...headers } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const relayed = (extra = {}) => ({ 'X-FolioPier-Relay': TOKEN, ...extra });
const rget = (p, extra) => req('GET', p, { headers: relayed(extra) });
const rpost = (p, body, extra = { Origin: ORIGIN }) => req('POST', p, { headers: relayed(extra), body });
for (let i = 0; i < 80; i++) { try { if ((await req('GET', '/healthz')).status === 200) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
test.after(() => { server.kill(); fs.rmSync(srvHome, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); });

test('a registered relay token opens the workbench; a wrong one gets 401', async () => {
  assert.equal((await rget('/')).status, 200);
  assert.equal((await rget('/p/garden/seeds')).status, 200);
  assert.equal((await req('GET', '/', { headers: { 'X-FolioPier-Relay': 'fpr_wrong' } })).status, 401);
  assert.equal((await req('GET', '/', { headers: { 'X-FolioPier-Relay': 'fpr_' + 'A'.repeat(43) } })).status, 401);
});

test('a relay header that came through a forwarding proxy (Tailscale serve, LAN proxy) is refused, not treated as tailnet', async () => {
  for (const h of [{ 'X-Forwarded-For': '100.101.102.103' }, { 'X-Forwarded-For': '192.168.1.20' }, { Forwarded: 'for=100.101.102.103' }, { 'Tailscale-User-Login': 'someone@example.com' }]) {
    assert.equal((await rget('/', h)).status, 403, JSON.stringify(h));
    assert.equal((await rget('/api/access', h)).status, 403);
  }
});

test('a valid token with a foreign Host gets 421', async () => {
  assert.equal((await req('GET', '/', { headers: relayed(), host: 'evil.example' })).status, 421);
});

test('relay writes need exactly the registered origin', async () => {
  const body = { id: 'garden/seeds', read: true };
  assert.equal((await rpost('/api/read', body, {})).status, 403, 'no Origin');
  assert.equal((await rpost('/api/read', body, { Origin: 'https://content.relay.example' })).status, 403, 'the content origin');
  assert.equal((await rpost('/api/read', body, { Origin: `http://${HOST}` })).status, 403, 'the local origin');
  assert.equal((await rpost('/api/read', body, { Origin: ORIGIN + '/' })).status, 403);
  assert.notEqual((await rpost('/api/read', body)).status, 403);
});

test('relay requests cannot administer the computer', async () => {
  for (const p of ['/api/access', '/api/setup', '/api/onboarding', '/api/https-access']) assert.equal((await rget(p)).status, 403, p);
  for (const [p, body] of [
    ['/api/access', { action: 'set', enabled: true }], ['/api/access', { action: 'reset' }],
    ['/api/setup', { action: 'boot' }], ['/api/onboarding', { action: 'dismiss' }],
    ['/api/update', { action: 'start' }], ['/api/settings', { updateMode: 'auto' }],
    ['/api/settings', { terminalSessions: { enabled: true, send: true } }],
    ['/api/session-image-storage', { action: 'clean' }],
    ['/api/sharing/setup', { action: 'enable' }],
  ]) assert.equal((await rpost(p, body)).status, 403, `${p} ${JSON.stringify(body)}`);
  const page = (await rget('/p/garden/seeds')).text;
  const button = JSON.parse(page.match(/data-reveal="([^"]*)"/)?.[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') || 'null');
  assert.equal(button, null, 'no Show in Finder for a browser elsewhere');
  assert.equal((await rpost('/api/reveal', { project: 'garden', slug: 'seeds', v: 1, file: 'notes.md' })).status, 403);
  assert.equal(fs.existsSync(path.join(srvHome, 'reveal.log')), false);
  // the computer itself still can
  assert.equal((await req('GET', '/api/access')).status, 200);
});

test('relay requests may use sessions the way a tailnet device can', async () => {
  const r = await rpost('/api/sessions/send', { id: 'nope', text: 'hello', nonce: 'n1' });
  assert.doesNotMatch(r.text, /Only this computer or a trusted Tailscale connection/);
  const settings = await rpost('/api/settings', { autoArchiveDays: 30 });
  assert.equal(settings.status, 200, settings.text);
});

test('relay pages leave out machine administration', async () => {
  for (const p of ['/', '/settings', '/p/garden/seeds']) {
    const { status, text } = await rget(p);
    assert.equal(status, 200, p);
    assert.doesNotMatch(text, /mydash-local-url/, p);
    assert.doesNotMatch(text, /finish-setup|id="terminal-sessions"|name="updateMode"|id="https-access"/, p);
  }
  const local = (await req('GET', '/settings')).text;
  assert.match(local, /name="updateMode"/);
  assert.match(local, /mydash-local-url/);
});

test('removing a relay closes its open event streams and later requests get 401', async () => {
  const stream = await new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: '/events', headers: { Host: HOST, ...relayed() } }, res => resolve(res));
    r.on('error', reject);
  });
  assert.equal(stream.statusCode, 200);
  stream.on('data', () => {}); stream.on('error', () => {});
  const closed = new Promise(r => stream.once('close', r));
  const t0 = Date.now();
  cli('relay', 'rm', 'hosted');
  await closed;
  assert.ok(Date.now() - t0 < 2000, `closed after ${Date.now() - t0} ms`);
  assert.equal((await rget('/')).status, 401);
  TOKEN = added();
  assert.equal((await rget('/')).status, 200);
});

const CONTENT = 'https://c1.relay.example';
const contentMeta = html => html.match(/<meta name="mydash-content-port"[^>]*>/)?.[0] || '';

test('relay pages never point at this computer', async () => {
  for (const p of ['/', '/p/garden/seeds', '/p/garden/rain', '/settings', '/sessions', '/today', '/needs', '/search?q=beans']) {
    const { status, text } = await rget(p, { 'X-FolioPier-Relay-Content': CONTENT });
    assert.equal(status, 200, p);
    for (const bad of ['127.0.0.1', 'localhost', `:${port}`, `:${port + 1}`, 'wb.tailnet-test.ts.net', BASE]) assert.equal(text.includes(bad), false, `${p} contains ${bad}`);
  }
  const push = JSON.parse((await rget('/api/webpush')).text);
  assert.equal(push.httpsUrl, ORIGIN);
});

test('HTML items use the content origin the relay supplies', async () => {
  const withOrigin = contentMeta((await rget('/p/garden/rain', { 'X-FolioPier-Relay-Content': CONTENT })).text);
  assert.match(withOrigin, new RegExp(`data-origin="${CONTENT}"`));
  assert.doesNotMatch(withOrigin, /data-relay-none/);
  for (const bad of [undefined, 'http://c1.relay.example', 'https://c1.relay.example/x', 'https://u@c1.relay.example', 'nonsense']) {
    const meta = contentMeta((await rget('/p/garden/rain', bad ? { 'X-FolioPier-Relay-Content': bad } : {})).text);
    assert.match(meta, /data-relay-none="1"/, String(bad));
    assert.doesNotMatch(meta, /data-origin=/, String(bad));
  }
  const local = contentMeta((await req('GET', '/p/garden/rain')).text);
  assert.doesNotMatch(local, /data-relay-none/);
});

test('the reserved prefix is never served', async () => {
  for (const p of ['/_fp/anything', '/_fp/account', '/_fp/']) {
    assert.equal((await req('GET', p)).status, 404, p);
    assert.equal((await rget(p)).status, 404, p);
  }
  assert.equal((await rpost('/_fp/anything', {})).status, 404);
  assert.equal(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8').includes("'/_fp/"), false);
});

test('settings show the relay account link', async () => {
  const relayed = (await rget('/settings')).text;
  assert.match(relayed, /href="\/_fp\/account">Account and sign-in</);   // what the page behind it is called, not "relay account"
  assert.match(relayed, /through hosted/);
  assert.doesNotMatch((await req('GET', '/settings')).text, /_fp\/account/);
});

test('a page through the relay links its assets by content id, and they load through the relay', async () => {
  const html = (await rget('/p/garden/seeds')).text;
  const base = html.match(/<meta name="mydash-asset-base" content="(\/_a\/[0-9a-f]{12})">/)?.[1];
  assert.ok(base, 'asset base meta');
  assert.equal(html.includes('?b='), false);
  const css = html.match(/href="(\/_a\/[0-9a-f]{12}\/static\/ds\.css)"/)?.[1];
  assert.ok(css && css.startsWith(base));
  assert.equal((await rget(css)).status, 200);
  assert.equal((await rget(`${base}/i18n/en.js`)).status, 200);
});

test('a request at the header limit is refused before anyone looks at where it came from', async () => {
  const many = Object.fromEntries(Array.from({ length: 210 }, (_, i) => [`X-Filler-${i}`, 'x']));
  assert.equal((await req('GET', '/healthz', { headers: many })).status, 431);
  assert.equal((await rget('/', many)).status, 431);
});

test('any forwarding or Tailscale header disqualifies a relay token', async () => {
  for (const h of ['X-Forwarded-Port', 'X-Forwarded-Server', 'Tailscale-Something-New', 'X-Real-IP', 'Forwarded'])
    assert.equal((await rget('/', { [h]: '' })).status, 403, h);
});

test('a content origin equal to the relay origin is not used', async () => {
  const meta = contentMeta((await rget('/p/garden/rain', { 'X-FolioPier-Relay-Content': ORIGIN })).text);
  assert.match(meta, /data-relay-none="1"/);
});

test('publication details leave out local folders and the publishing device for relay requests', async () => {
  const folder = path.basename(work);
  assert.match((await req('GET', '/p/garden/seeds')).text, new RegExp(folder));
  const page = (await rget('/p/garden/seeds')).text;
  assert.doesNotMatch(page, new RegExp(folder));
  assert.doesNotMatch(page, new RegExp(os.hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('sharing status gives a relay only what creating a share needs', async () => {
  const st = JSON.parse((await rget('/api/sharing/status')).text);
  for (const k of ['authUrl', 'localPort', 'publicPort', 'target', 'checks', 'diagnostics', 'canConnect', 'canRefreshLogin']) assert.equal(k in st, false, k);
  assert.ok('phase' in st && 'activeShares' in st);
  const local = JSON.parse((await req('GET', '/api/sharing/status')).text);
  assert.ok('localPort' in local);
});
