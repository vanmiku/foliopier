// Tailscale forwards for both access modes, against a fake tailscale CLI (never the computer's real one):
// the computer's own Tailscale (access=tailscale) and FolioPier's separate node (access=tailscale-node).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-'));
process.env.MYDASH_HOME = home;
const TS = await import('../lib/tailscale.mjs');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

// A tailscale CLI that keeps its status and serve config in state.json, keyed by the full name as the real one does
const FAKE = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = path.join(__dirname, 'state.json');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--socket='));
fs.appendFileSync(path.join(__dirname, 'calls.log'), args.join(' ') + '\\n');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const fqdn = String(state.status.Self?.DNSName || '').replace(/\\.$/, '');
if (args[0] === 'status') { console.log(JSON.stringify(state.status)); process.exit(0); }
if (args[0] === 'serve' && args[1] === 'status') { console.log(JSON.stringify(state.serve)); process.exit(0); }
if (args[0] === 'serve') {
  const sv = state.serve; sv.Web ||= {}; sv.TCP ||= {};
  const [, kind, p] = /^--(http|https|tcp)=(\\d+)$/.exec(args.find((a) => /^--(http|https|tcp)=/.test(a)));
  const last = args.at(-1), key = fqdn + ':' + p;
  if (last === 'off') { delete sv.Web[key]; if (!Object.keys(sv.Web).some((k) => k.endsWith(':' + p))) delete sv.TCP[p]; }
  else if (kind === 'tcp') sv.TCP[p] = { TCPForward: last.replace('tcp://', '') };
  else { sv.Web[key] = { Handlers: { '/': { Proxy: last } } }; sv.TCP[p] = kind === 'https' ? { HTTPS: true } : { HTTP: true }; }
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(0);
}
if (args[0] === 'logout') { state.status = { BackendState: 'NeedsLogin' }; fs.writeFileSync(file, JSON.stringify(state)); process.exit(0); }
process.exit(1);
`;
let n = 0;
function fake(status, serve = {}, dir = path.join(home, `cli-${++n}`)) {
  fs.mkdirSync(dir, { recursive: true });
  const cli = path.join(dir, 'tailscale');
  fs.writeFileSync(cli, FAKE, { mode: 0o755 });
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ status, serve }));
  return {
    tg: { cli },
    serve: () => JSON.parse(fs.readFileSync(file, 'utf8')).serve,
    setStatus: (st) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), status: st })),
    calls: () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8') : ''),
    serveCalls: () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8') : '').split('\n').filter((l) => l.startsWith('serve --')),
  };
}
const running = (fqdn, certs = true) => ({ BackendState: 'Running', Self: { DNSName: fqdn + '.' }, ...(certs ? { CertDomains: [fqdn] } : {}) });
const web = (target) => ({ Handlers: { '/': { Proxy: target } } });
const ours = (p) => `http://127.0.0.1:${p}`;
const PORTS = { port: 4870, contentPort: 4871, httpsContentPort: 4872 };
const ALL = { 80: ours(4870), 4871: ours(4871), 443: ours(4870), 4872: ours(4871) };
const unix = { skip: process.platform === 'win32' && 'the fake CLI is a script with a #! line' };

test('the computer’s own Tailscale gets HTTP and HTTPS forwards and reports its name and HTTPS address', unix, () => {
  const f = fake(running('mac.tn.ts.net'));
  const names = [], https = [];
  TS.tailnetTick({ ...PORTS, tg: f.tg, onName: (x) => names.push(x), onHttps: (x) => https.push(x) });
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), ALL);
  assert.deepEqual(names, ['mac']);
  assert.deepEqual(https, ['https://mac.tn.ts.net']);
  const before = f.serveCalls().length;
  TS.tailnetTick({ ...PORTS, tg: f.tg });
  assert.equal(f.serveCalls().length, before, 'forwards that are already right are not set again');
});

test('ports another service uses on the computer’s own Tailscale are left alone, and said once', unix, () => {
  const f = fake(running('mac.tn.ts.net'), {
    Web: { 'mac.tn.ts.net:443': web('http://127.0.0.1:9000') },
    TCP: { 443: { HTTPS: true }, 4871: { TCPForward: '127.0.0.1:5000' } },
  });
  const log = [], https = [];
  for (let i = 0; i < 2; i++) TS.tailnetTick({ ...PORTS, tg: f.tg, log: (m) => log.push(m), onHttps: (x) => https.push(x), warned: (f.warned ||= new Set()) });
  const map = TS.serveMap(f.tg, 'mac.tn.ts.net');
  assert.equal(map[443], 'http://127.0.0.1:9000');
  assert.equal(map[4871], 'tcp://127.0.0.1:5000');
  assert.equal(map[80], ours(4870), 'free ports are still forwarded');
  assert.deepEqual(https, [], 'no HTTPS address while 443 belongs to something else');
  assert.equal(log.filter((m) => /left alone/.test(m)).length, 2, 'each taken port is reported once, not every minute');
});

for (const owned of [false, true]) {
  test(`after a rename, forwards are added under the new name (${owned ? 'separate node' : 'own Tailscale'})`, unix, () => {
    const old = Object.fromEntries(Object.entries(ALL).map(([p, x]) => [`old.tn.ts.net:${p}`, web(x)]));
    const f = fake(running('new.tn.ts.net'), { Web: old, TCP: { 80: { HTTP: true }, 4871: { HTTP: true }, 443: { HTTPS: true }, 4872: { HTTPS: true } } });
    const names = [], https = [];
    TS.tailnetTick({ ...PORTS, tg: f.tg, owned, onName: (x) => names.push(x), onHttps: (x) => https.push(x) });
    const saved = f.serve().Web;
    for (const [p, x] of Object.entries(ALL)) assert.equal(saved[`new.tn.ts.net:${p}`]?.Handlers['/'].Proxy, x, `:${p} under the new name`);
    assert.deepEqual(names, ['new']);
    assert.deepEqual(https, ['https://new.tn.ts.net']);
  });
}

test('the separate node takes its own ports back and forwards the extra TCP ports', unix, () => {
  const f = fake(running('fp.tn.ts.net'), { Web: { 'fp.tn.ts.net:80': web('http://127.0.0.1:9999') }, TCP: { 80: { HTTP: true } } });
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, tcp: [22] });
  const map = TS.serveMap(f.tg, 'fp.tn.ts.net');
  assert.equal(map[80], ours(4870));
  assert.equal(map[22], 'tcp://127.0.0.1:22');
});

test('nothing is forwarded before the device is connected; the separate node’s login link is kept until then', unix, () => {
  const f = fake({ BackendState: 'NeedsLogin', AuthURL: 'https://login.example.invalid/a/1' });
  const authFile = path.join(home, 'auth-url.txt');
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, authFile });
  assert.equal(fs.readFileSync(authFile, 'utf8'), 'https://login.example.invalid/a/1');
  assert.deepEqual(f.serveCalls(), []);
  f.setStatus(running('fp.tn.ts.net'));
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, authFile });
  assert.equal(fs.existsSync(authFile), false);
});

test('HTTPS waits until the tailnet has certificates; a public port other than 80 is used as given', unix, () => {
  const f = fake(running('mac.tn.ts.net', false));
  const https = [];
  TS.tailnetTick({ ...PORTS, tg: f.tg, publicPort: 8080, onHttps: (x) => https.push(x) });
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), { 8080: ours(4870), 4871: ours(4871) });
  assert.deepEqual(https, []);
});

test('releasing removes this installation’s HTTP and HTTPS forwards and nothing else', unix, () => {
  const f = fake(running('mac.tn.ts.net'));
  TS.tailnetTick({ ...PORTS, tg: f.tg });
  TS.serve(f.tg, 8080, 9000);
  assert.deepEqual(TS.releaseForwards(f.tg, [4870, 4871]).sort((a, b) => a - b), [80, 443, 4871, 4872]);
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), { 8080: 'http://127.0.0.1:9000' });
  assert.ok(f.serveCalls().includes('serve --https=443 off'));
});

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('the server follows the computer’s own Tailscale name, turns on HTTPS and stops accepting the old name', { ...unix, timeout: 30_000 }, async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-srv-'));
  const port = await freePort(), contentPort = await freePort(), httpsContentPort = await freePort();
  const f = fake(running('renamed.tn.ts.net'));
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ access: 'tailscale', service: 'none', office: 'no', lan: false, lang: 'en', port, contentPort, httpsContentPort, publicPort: 8080, baseUrl: 'http://old:8080', tailnetNames: ['old'], allowedHosts: ['old'] }));
  const env = { ...process.env, MYDASH_HOME: h, MYDASH_DATA: path.join(h, 'data'), MYDASH_TAILSCALE_CLI: f.tg.cli };
  for (const k of ['MYDASH_PORT', 'MYDASH_BASE_URL', 'MYDASH_CONTENT_PORT']) delete env[k];
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, stdio: 'ignore' });
  t.after(() => { srv.kill(); fs.rmSync(h, { recursive: true, force: true }); });
  const cfg = () => JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8'));
  for (let i = 0; i < 100 && !(cfg().baseUrl === 'http://renamed:8080' && cfg().httpsUrl); i++) await new Promise((r) => setTimeout(r, 150));
  assert.equal(cfg().baseUrl, 'http://renamed:8080');
  assert.deepEqual(cfg().tailnetNames, ['renamed']);
  assert.equal(cfg().httpsUrl, 'https://renamed.tn.ts.net');
  assert.deepEqual(TS.serveMap(f.tg, 'renamed.tn.ts.net'), { 8080: ours(port), [contentPort]: ours(contentPort), 443: ours(port), [httpsContentPort]: ours(contentPort) });
  const get = (host) => new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.end(`GET /healthz HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    let out = ''; s.on('data', (d) => (out += d)); s.on('end', () => resolve(Number(out.split(' ')[1]))); s.on('error', reject);
  });
  assert.equal(await get('renamed:8080'), 200);
  assert.equal(await get('renamed.tn.ts.net'), 200, 'the HTTPS name reaches the workbench');
  assert.equal(await get('old:8080'), 421, 'the name before the rename is no longer accepted');
});

test('switching from the separate device to this computer’s Tailscale logs the device out and moves public sharing', { ...unix, timeout: 120_000 }, async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-switch-'));
  const port = await freePort(), contentPort = port + 1;
  const node = fake(running('mydash.tn.ts.net'), {}, path.join(h, 'ts', 'bin'));
  fs.writeFileSync(path.join(h, 'ts', 'tailscaled.sock'), '');
  const sys = fake(running('mac.tn.ts.net'));
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ access: 'tailscale-node', service: 'none', office: 'no', lang: 'en', port, contentPort, hostname: 'mydash', tailnetNames: ['mydash'], allowedHosts: ['mydash'], baseUrl: 'http://mydash',
    sharing: { enabled: true, target: 'tailscale-node', publicPort: 8443, publicUrl: 'https://mydash.tn.ts.net:8443' } }));
  const env = { ...process.env, MYDASH_HOME: h, MYDASH_TAILSCALE_CLI: sys.tg.cli };
  for (const k of ['MYDASH_DATA', 'MYDASH_PORT', 'MYDASH_BASE_URL', 'MYDASH_CONTENT_PORT']) delete env[k];
  const cli = (...a) => new Promise((resolve) => { const p = spawn(process.execPath, [path.join(ROOT, 'bin/mydash.mjs'), ...a], { env, stdio: ['ignore', 'pipe', 'ignore'] }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.on('close', () => resolve(out)); });
  t.after(async () => { await cli('uninstall'); fs.rmSync(h, { recursive: true, force: true }); });
  const r = JSON.parse(await cli('setup', 'install', '--access', 'tailscale', '--lang', 'en', '--port', String(port), '--content-port', String(contentPort), '--service', 'none', '--office', 'no', '--bin-dir', path.join(h, 'bin'), '--json'));
  const cfg = JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8'));
  assert.equal(cfg.access, 'tailscale');
  assert.equal(cfg.baseUrl, 'http://mac');
  assert.ok(/^logout$/m.test(node.calls()), 'the separate device is logged out');
  assert.ok(r.human.some((x) => x.id === 'tailscale-node-remove' && x.message.includes('“mydash”')), 'the user is told to remove the old device');
  assert.equal(cfg.sharing.target, undefined, 'sharing follows the access mode again');
  assert.equal(cfg.sharing.enabled, true, 'existing share links are not revoked');
  assert.ok(r.human.some((x) => x.id === 'sharing-moved' && x.message.includes('“mydash”')));
  const map = TS.serveMap(sys.tg, 'mac.tn.ts.net');
  assert.equal(map[80], ours(port));
  assert.equal(map[contentPort], ours(contentPort));
});
