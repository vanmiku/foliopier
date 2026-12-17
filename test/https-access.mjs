import test from 'node:test';
import assert from 'node:assert/strict';
const api = await import('../lib/https-access.mjs').catch(() => ({}));
const config = () => ({
  access: 'tailscale-node',
  tailnetNames: ['mydash'],
  httpsUrl: 'https://mydash.tail123.ts.net',
  httpsContentPort: 4872,
});
const req = (host = 'mydash', url = '/p/project/article?f=report.md') => ({
  method: 'GET',
  headers: { host },
  url,
  mydashWhere: 'tailnet',
});
// What this installation's /healthz answers: the same id on both ports, and the side only on the workbench
const health = (url, id = 'this-install', status = 200) => ({ status, headers: new Headers({ 'x-mydash-id': id, ...(url.includes(':4872') ? {} : { 'x-mydash-side': 'workbench' }) }) });
function fixture(fetch) {
  let cfg = config(),
    now = 1000;
  assert.equal(typeof api.HttpsAccess, 'function');
  const gate = new api.HttpsAccess({
    config: () => cfg,
    installationId: 'this-install',
    fetch: fetch || (async (url) => health(url)),
    now: () => now,
    ttlMs: 30000,
  });
  return {
    gate,
    set: (v) => {
      cfg = v;
    },
    advance: (ms) => {
      now += ms;
    },
  };
}
test('HTTPS redirect requires both verified origins and preserves the original path', async () => {
  const calls = [],
    f = fixture(async (url, opts) => {
      calls.push({ url, opts });
      return health(url);
    });
  assert.equal(f.gate.redirect(req()), null);
  await f.gate.refresh();
  assert.equal(f.gate.redirect(req()), 'https://mydash.tail123.ts.net/p/project/article?f=report.md');
  assert.deepEqual(calls.map((x) => x.url).sort(), [
    'https://mydash.tail123.ts.net/healthz',
    'https://mydash.tail123.ts.net:4872/healthz',
  ]);
  assert.ok(calls.every((x) => x.opts.redirect === 'manual' && x.opts.signal));
});
test('wrong installation, content failure, certificate failure and redirect responses retain HTTP', async () => {
  for (const mode of ['wrong', 'content', 'certificate', 'redirect', 'content-is-workbench', 'main-is-content']) {
    const f = fixture(async (url) => {
      if (mode === 'certificate') throw Object.assign(Error(), { cause: { code: 'CERT_HAS_EXPIRED' } });
      // both HTTPS forwards lead to the same port: the identity matches, the side does not
      if (mode === 'content-is-workbench') return health('https://main/');
      if (mode === 'main-is-content') return health('https://x:4872/');
      return health(url, mode === 'wrong' ? 'another-install' : 'this-install', mode === 'redirect' ? 302 : mode === 'content' && url.includes(':4872') ? 503 : 200);
    });
    await f.gate.refresh();
    assert.equal(f.gate.redirect(req()), null);
    assert.equal(f.gate.peek().state, 'unavailable');
  }
});
test('stale readiness and a renamed device immediately stop redirecting', async () => {
  const f = fixture();
  await f.gate.refresh();
  f.advance(30001);
  assert.equal(f.gate.redirect(req()), null);
  await f.gate.refresh();
  assert.ok(f.gate.redirect(req()));
  f.set({ ...config(), tailnetNames: ['mydash-2'] });
  assert.equal(f.gate.redirect(req()), null);
});
test('configuration changes cannot be overwritten by an obsolete probe and concurrent probes are shared', async () => {
  let release,
    calls = 0;
  const wait = new Promise((r) => (release = r));
  const f = fixture(async (url) => {
    calls++;
    await wait;
    return health(url);
  });
  const a = f.gate.refresh(),
    b = f.gate.refresh();
  f.set({ ...config(), httpsUrl: 'https://mydash.tail456.ts.net' });
  release();
  await Promise.all([a, b]);
  assert.equal(calls, 2);
  assert.equal(f.gate.redirect(req()), null);
  await f.gate.refresh();
  assert.match(f.gate.redirect(req()), /tail456/);
});
test('local, LAN, API, health, write and already-HTTPS requests never redirect', async () => {
  const f = fixture();
  await f.gate.refresh();
  for (const r of [
    req('127.0.0.1:4870'),
    req('localhost:4870'),
    req('another.tail123.ts.net'),
    req('mydash', '/api/settings'),
    req('mydash', '/healthz'),
    { ...req(), method: 'POST' },
    { ...req(), mydashWhere: 'lan' },
    { ...req(), headers: { host: 'mydash', 'x-forwarded-proto': 'https' } },
  ])
    assert.equal(f.gate.redirect(r), null);
  // The switch earlier versions had is gone: once HTTPS is ready, HTTP always leads there
  f.set({ ...config(), httpsRedirect: false });
  assert.notEqual(f.gate.redirect(req()), null);
  assert.equal(f.gate.peek().state, 'ready');
});
test('invalid, credentialed, wrong-host and non-HTTPS targets are not probed', async () => {
  let calls = 0;
  const f = fixture(async () => {
    calls++;
    throw Error('must not fetch');
  });
  for (const url of [
    'http://mydash.tail123.ts.net',
    'https://another.tail123.ts.net',
    'https://user:pass@mydash.tail123.ts.net',
    'https://mydash.tail123.ts.net/path',
    'https://external.example',
  ]) {
    f.set({ ...config(), httpsUrl: url });
    await f.gate.refresh();
    assert.equal(f.gate.redirect(req()), null);
  }
  assert.equal(calls, 0);
});

test('server retains HTTP for stale HTTPS and saves a strictly boolean preference without changing agent permissions', async (t) => {
  const fs = await import('node:fs'),
    http = await import('node:http'),
    os = await import('node:os'),
    path = await import('node:path'),
    net = await import('node:net'),
    { spawn } = await import('node:child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-https-'));
  const port = async () => {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const p = s.address().port;
    await new Promise((r) => s.close(r));
    return p;
  };
  const main = await port(),
    content = await port(),
    cfg = {
      port: main,
      contentPort: content,
      access: 'tailscale-node',
      tailnetNames: ['redirect-test'],
      httpsUrl: 'https://redirect-test.tail0.ts.net',
      customBaseUrl: 'https://preferred.example.net:8443',
      terminalSessions: { enabled: true, send: false },
    };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      MYDASH_HOME: home,
      MYDASH_PORT: String(main),
      MYDASH_CONTENT_PORT: String(content),
      MYDASH_LANG: 'en',
      MYDASH_CODEX_HOME: path.join(home, 'codex'),
      MYDASH_ANTIGRAVITY_HOME: path.join(home, 'antigravity-config'),
      MYDASH_ANTIGRAVITY_DATA: path.join(home, 'antigravity-data'),
      MYDASH_CLAUDE_PROJECTS: path.join(home, 'claude'),
      MYDASH_TAILSCALE_CLI: path.join(home, 'no-tailscale'),
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + main;
  let up = false;
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch(base + '/healthz')).ok) {
        up = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(up, 'isolated server starts');
  const withHost = (url, host) => new Promise((resolve, reject) => {
    http.get(url, { headers: { Host: host } }, res => {
      res.resume();
      resolve(res);
    }).on('error', reject);
  });
  const page = await withHost(base + '/', 'redirect-test');
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers.location, undefined);
  const postSettings = (settings) =>
    fetch(base + '/api/settings', {
      method: 'POST',
      headers: { 'X-Mydash': '1', 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(settings),
    });
  assert.equal((await postSettings({ httpsRedirect: false })).status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'config.json')));
  assert.equal(saved.httpsRedirect, undefined, 'there is no switch to turn the redirect off');
  assert.deepEqual(saved.terminalSessions, cfg.terminalSessions);
  const settings = await (await fetch(base + '/settings')).text();
  assert.doesNotMatch(settings, /name="httpsRedirect"/);
  assert.match(settings, /id="https-access"/);
  assert.match(settings, /data-https-admin hidden/);
  const status = await (await fetch(base + '/api/https-access')).json();
  assert.equal(status.redirectEnabled, undefined);
  assert.notEqual(status.state, 'ready');
  assert.equal(status.networkUrl, cfg.customBaseUrl);
  assert.equal((await withHost(base + '/', new URL(cfg.customBaseUrl).host)).statusCode, 421);
  assert.equal((await withHost(`http://127.0.0.1:${content}/healthz`, `preferred.example.net:${content}`)).statusCode, 421);
  for (const invalid of ['javascript:alert(1)', 'https://user@example.net', 'https://example.net/?q=1', 'https://example.net/#', {}]) {
    assert.equal((await postSettings({ customNetworkUrl: invalid })).status, 400);
  }
  // An address is saved only when it already opens this workbench: changing it renames nothing.
  const before = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).customBaseUrl;
  const unknown = await postSettings({ customNetworkUrl: 'http://made-up-box.invalid/' });
  assert.equal(unknown.status, 400);
  const unknownBody = await unknown.json();
  assert.equal(unknownBody.field, 'customNetworkUrl');
  assert.equal(unknownBody.reason, 'name');
  assert.match(unknownBody.error, /made-up-box\.invalid/);
  assert.match(unknownBody.error, /does not rename/);
  const contentSide = await postSettings({ customNetworkUrl: `http://localhost:${content}` });
  assert.equal(contentSide.status, 400);
  assert.equal((await contentSide.json()).reason, 'identity');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).customBaseUrl, before);
  const preferred = `http://localhost:${main}`;
  const change = await postSettings({ customNetworkUrl: preferred + '/' });
  assert.equal(change.status, 200);
  assert.equal((await change.json()).networkUrl, preferred);
  const nextStatus = await (await fetch(base + '/api/https-access')).json();
  assert.equal(nextStatus.networkUrl, preferred);
  assert.equal(nextStatus.httpsUrl, cfg.httpsUrl);
  assert.equal(nextStatus.localUrl, base);
  const reset = await postSettings({ customNetworkUrl: null });
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).networkUrl, base);
});

test('switching to local access invalidates an already verified network candidate', async () => {
  const f = fixture();
  await f.gate.refresh();
  assert.ok(f.gate.redirect(req()));
  f.set({ ...config(), access: 'local' });
  assert.equal(f.gate.peek().state, 'unconfigured');
  assert.equal(f.gate.redirect(req()), null);
});
