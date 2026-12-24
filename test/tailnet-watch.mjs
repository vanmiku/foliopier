// Tailscale forwards for both access modes, against a fake tailscale CLI (never the computer's real one):
// the computer's own Tailscale (access=tailscale) and FolioPier's separate node (access=tailscale-node, kept for older installs
// until their owners move), plus the home page's move and "Use this tailnet" steps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-'));
process.env.MYDASH_HOME = home;
const TS = await import('../lib/tailscale.mjs');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

// A tailscale CLI that keeps its status and serve config in state.json, keyed by the full name as the real one does.
// Like Tailscale 1.106: a forward is a mount ("/" unless --set-path) under "<name>:<port>"; "off" without --set-path removes
// every mount there, with --set-path only that one; once a name's port has no mounts left its listener and Funnel flag go too
// (for every name). Serving on a port that listens for another kind fails, and so does a background forward on a port a
// foreground "tailscale serve" holds. state.serveFails makes "serve status" fail, state.slowMs makes both status commands slow.
const FAKE = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = path.join(__dirname, 'state.json');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--socket='));
fs.appendFileSync(path.join(__dirname, 'calls.log'), args.join(' ') + '\\n');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const fqdn = String(state.status.Self?.DNSName || '').replace(/\\.$/, '');
if (state.slowMs && args.includes('status')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.slowMs);
if (args[0] === 'status') { console.log(JSON.stringify(state.status)); process.exit(0); }
if (args[0] === 'serve' && args[1] === 'status') { if (state.serveFails) process.exit(1); console.log(JSON.stringify(state.serve)); process.exit(0); }
if (args[0] === 'serve') {
  const sv = state.serve; sv.Web ||= {}; sv.TCP ||= {};
  const [, kind, p] = /^--(http|https|tcp)=(\\d+)$/.exec(args.find((a) => /^--(http|https|tcp)=/.test(a)));
  const mount = (args.find((a) => a.startsWith('--set-path=')) || '').slice(11) || null;
  const last = args.at(-1), key = fqdn + ':' + p, cur = sv.TCP[p];
  const fg = Object.values(sv.Foreground || {}).some((c) => c.TCP && c.TCP[p]);
  if (last === 'off') {
    if (kind === 'tcp') delete sv.TCP[p];
    else {
      const h = sv.Web[key]?.Handlers;
      if (!h || (mount && !h[mount])) { console.error('error: no serve config for ' + key); process.exit(1); }
      if (mount) delete h[mount]; else for (const k of Object.keys(h)) delete h[k];
      if (!Object.keys(h).length) { delete sv.Web[key]; delete sv.TCP[p]; if (sv.AllowFunnel) delete sv.AllowFunnel[key]; }
    }
  } else if (fg) { console.error('foreground listener already exists for port ' + p); process.exit(1); }
  else if (kind === 'tcp') sv.TCP[p] = { TCPForward: last.replace('tcp://', '') };
  else {
    const has = cur && (cur.TCPForward ? 'tcp' : cur.HTTPS ? 'https' : 'http');
    if (has && has !== kind) { console.error('want to serve ' + kind + ' but port is already serving ' + has); process.exit(1); }
    sv.Web[key] ||= { Handlers: {} }; sv.Web[key].Handlers[mount || '/'] = { Proxy: last };
    sv.TCP[p] = kind === 'https' ? { HTTPS: true } : { HTTP: true };
  }
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(0);
}
if (args[0] === 'logout') { if (state.logoutFails) process.exit(1); state.status = { BackendState: 'NeedsLogin' }; fs.writeFileSync(file, JSON.stringify(state)); process.exit(0); }
process.exit(1);
`;
let n = 0;
function fake(status, serve = {}, dir = path.join(home, `cli-${++n}`)) {
  fs.mkdirSync(dir, { recursive: true });
  const cli = path.join(dir, 'tailscale');
  fs.writeFileSync(cli, FAKE, { mode: 0o755 });
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ status, serve }));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const calls = () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8') : '');
  return {
    tg: { cli },
    serve: () => read().serve,
    set: (x) => fs.writeFileSync(file, JSON.stringify({ ...read(), ...x })),
    setStatus: (st) => fs.writeFileSync(file, JSON.stringify({ ...read(), status: st })),
    calls,
    serveCalls: () => calls().split('\n').filter((l) => l.startsWith('serve --')),
  };
}
const TAILNET = { StableID: 'TN-1', Name: 'owner@example.invalid', MagicDNSSuffix: 'tn.ts.net' };
const PIN = { id: 'TN-1', name: 'owner@example.invalid', suffix: 'tn.ts.net' };
const running = (fqdn, certs = true, tailnet = TAILNET) => ({ BackendState: 'Running', Self: { DNSName: fqdn + '.' }, MagicDNSSuffix: tailnet.MagicDNSSuffix, CurrentTailnet: tailnet, ...(certs ? { CertDomains: [fqdn] } : {}) });
const web = (target) => ({ Handlers: { '/': { Proxy: target } } });
const ours = (p) => `http://127.0.0.1:${p}`;
const PORTS = { port: 4870, contentPort: 4871, httpsContentPort: 4872 };
const pinned = (extra = {}) => ({ ...PORTS, dyn: () => ({ tailnet: PIN, ...extra }) });
const ALL = { 80: ours(4870), 4871: ours(4871), 443: ours(4870), 4872: ours(4871) };
const LISTEN = { 80: { HTTP: true }, 4871: { HTTP: true }, 443: { HTTPS: true }, 4872: { HTTPS: true } };
const unix = { skip: process.platform === 'win32' && 'the fake CLI is a script with a #! line' };

test('the computer’s own Tailscale gets HTTP and HTTPS forwards and reports its name and HTTPS address', unix, () => {
  const f = fake(running('mac.tn.ts.net'));
  const names = [], https = [], states = [];
  TS.tailnetTick({ ...pinned(), tg: f.tg, onName: (...x) => names.push(x), onHttps: (x) => https.push(x), onState: (x) => states.push(x) });
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), ALL);
  assert.deepEqual(names, [['mac', 'mac.tn.ts.net', 'tn.ts.net']]);
  assert.deepEqual(https, ['https://mac.tn.ts.net']);
  assert.deepEqual(states, [{ state: 'running', name: 'mac', fqdn: 'mac.tn.ts.net', https: 'on' }]);
  const before = f.serveCalls().length;
  TS.tailnetTick({ ...pinned(), tg: f.tg });
  assert.equal(f.serveCalls().length, before, 'forwards that are already right are not set again');
});

test('the server’s own check does the same without waiting for the commands', unix, async () => {
  const seen = (tick) => { const f = fake(running('mac.tn.ts.net')), out = [];
    return { f, out, done: tick({ ...pinned(), tg: f.tg, onName: (...x) => out.push(x), onHttps: (x) => out.push(x), onState: (x) => out.push(x), log: (x) => out.push(x) }) }; };
  const a = seen(TS.tailnetTick), b = seen(TS.tailnetTickLater);
  assert.equal(b.f.serveCalls().length, 0, 'the caller goes on before the first command has answered');
  await b.done;
  assert.deepEqual(b.out, a.out);
  assert.equal(b.f.calls(), a.f.calls());
  assert.deepEqual(b.f.serve(), a.f.serve());
  const c = fake(running('mac.tn.ts.net')), states = [];
  c.set({ serveFails: true });
  await TS.tailnetTickLater({ ...pinned(), tg: c.tg, onState: (x) => states.push(x.state) });
  await TS.tailnetTickLater({ ...pinned(), tg: { cli: path.join(home, 'missing') }, onState: (x) => states.push(x.state) });
  assert.deepEqual(states, ['unreadable', 'unreachable']);
  assert.deepEqual(c.serveCalls(), []);
});

test('in another tailnet the names are refused before anything else is waited for, also when the forwards cannot be read', unix, async () => {
  const f = fake(running('mac.tn.ts.net', true, { ...TAILNET, StableID: 'TN-2', Name: 'other@example.invalid' }));
  f.set({ serveFails: true });
  const seen = [];
  await TS.tailnetTickLater({ ...pinned(), tg: f.tg, onState: (x) => seen.push([x.state, f.calls().split('\n').filter((l) => l.startsWith('serve')).length]) });
  assert.deepEqual(seen, [['other-tailnet', 0]]);
});

test('nothing is forwarded when the computer changes tailnets while the forwards are being read', unix, async () => {
  const f = fake(running('mac.tn.ts.net'));
  await TS.tailnetTickLater({ ...pinned(), tg: f.tg, onName: () => f.set({ status: running('mac.tn.ts.net', true, { ...TAILNET, StableID: 'TN-2', Name: 'other@example.invalid' }) }) });
  assert.deepEqual(f.serveCalls().filter((l) => l.includes('--bg')), []);
});

test('ports another service uses are left alone and said once; HTTPS moves to a free port', unix, () => {
  const f = fake(running('mac.tn.ts.net'), {
    Web: { 'mac.tn.ts.net:443': web('http://127.0.0.1:9000') },
    TCP: { 443: { HTTPS: true }, 4871: { TCPForward: '127.0.0.1:5000' } },
  });
  const log = [], https = [], moved = [], warned = new Set();
  let hp = 443;
  for (let i = 0; i < 2; i++) TS.tailnetTick({ ...PORTS, tg: f.tg, dyn: () => ({ tailnet: PIN, httpsPort: hp }), warned, log: (m) => log.push(m), onHttps: (x) => https.push(x), onHttpsPort: (p) => { moved.push(p); hp = p; } });
  const map = TS.serveMap(f.tg, 'mac.tn.ts.net');
  assert.equal(map[443], 'http://127.0.0.1:9000');
  assert.equal(map[4871], 'tcp://127.0.0.1:5000');
  assert.equal(map[80], ours(4870), 'free ports are still forwarded');
  assert.equal(map[4443], ours(4870), 'HTTPS uses the next free port');
  assert.equal(f.serve().TCP[4443]?.HTTPS, true);
  assert.deepEqual(moved, [4443], 'the new HTTPS port is saved once');
  assert.deepEqual(https, ['https://mac.tn.ts.net:4443', 'https://mac.tn.ts.net:4443']);
  assert.equal(log.filter((m) => /left alone/.test(m)).length, 1, 'a taken port is reported once, not every minute');
});

test('with every HTTPS port taken, FolioPier stays on HTTP and says so', unix, () => {
  const taken = Object.fromEntries(TS.HTTPS_PORTS.map((p) => [`mac.tn.ts.net:${p}`, web('http://127.0.0.1:9000')]));
  const f = fake(running('mac.tn.ts.net'), { Web: taken, TCP: Object.fromEntries(TS.HTTPS_PORTS.map((p) => [p, { HTTPS: true }])) });
  const https = [], states = [];
  TS.tailnetTick({ ...pinned(), tg: f.tg, onHttps: (x) => https.push(x), onState: (x) => states.push(x) });
  assert.deepEqual(https, ['']);
  assert.equal(states[0].https, 'busy');
  assert.equal(TS.serveMap(f.tg, 'mac.tn.ts.net')[80], ours(4870));
});

for (const owned of [false, true]) {
  test(`after a rename, forwards are added under the new name (${owned ? 'separate node' : 'own Tailscale'})`, unix, () => {
    const old = Object.fromEntries(Object.entries(ALL).map(([p, x]) => [`old.tn.ts.net:${p}`, web(x)]));
    const f = fake(running('new.tn.ts.net'), { Web: old, TCP: LISTEN });
    const names = [], https = [];
    TS.tailnetTick({ ...pinned(), tg: f.tg, owned, onName: (x) => names.push(x), onHttps: (x) => https.push(x) });
    const saved = f.serve().Web;
    for (const [p, x] of Object.entries(ALL)) assert.equal(saved[`new.tn.ts.net:${p}`]?.Handlers['/'].Proxy, x, `:${p} under the new name`);
    assert.deepEqual(names, ['new']);
    assert.deepEqual(https, ['https://new.tn.ts.net']);
  });
}

test('a forward to us on the wrong kind of listener, or with no listener, is set again', unix, () => {
  const f = fake(running('mac.tn.ts.net'), { Web: { 'mac.tn.ts.net:443': web(ours(4870)), 'mac.tn.ts.net:80': web(ours(4870)) }, TCP: { 443: { HTTP: true } } });
  TS.tailnetTick({ ...pinned(), tg: f.tg });
  const sv = f.serve();
  assert.equal(sv.TCP[443]?.HTTPS, true, ':443 listens for HTTPS now');
  assert.equal(sv.TCP[80]?.HTTP, true, ':80 has its listener back');
  assert.ok(f.serveCalls().includes('serve --http=443 --set-path=/ off'), 'the HTTP listener is turned off before HTTPS is set');
});

test('the separate node takes its own ports back and forwards the extra TCP ports', unix, () => {
  const f = fake(running('fp.tn.ts.net'), { Web: { 'fp.tn.ts.net:80': web('http://127.0.0.1:9999') }, TCP: { 80: { HTTP: true } } });
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, dyn: () => ({ tcp: [22] }) });
  const map = TS.serveMap(f.tg, 'fp.tn.ts.net');
  assert.equal(map[80], ours(4870));
  assert.equal(map[22], 'tcp://127.0.0.1:22');
});

test('nothing is forwarded before the device is connected; the separate node’s login link is kept until then', unix, () => {
  const f = fake({ BackendState: 'NeedsLogin', AuthURL: 'https://login.example.invalid/a/1' });
  const authFile = path.join(home, 'auth-url.txt'), states = [];
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, authFile, onState: (x) => states.push(x.state) });
  assert.equal(fs.readFileSync(authFile, 'utf8'), 'https://login.example.invalid/a/1');
  assert.deepEqual(f.serveCalls(), []);
  f.setStatus(running('fp.tn.ts.net'));
  TS.tailnetTick({ ...PORTS, tg: f.tg, owned: true, authFile, onState: (x) => states.push(x.state) });
  assert.equal(fs.existsSync(authFile), false);
  assert.deepEqual(states, ['logged-out', 'running']);
});

test('HTTPS waits until the tailnet has certificates; a public port other than 80 is used as given', unix, () => {
  const f = fake(running('mac.tn.ts.net', false));
  const https = [], states = [];
  TS.tailnetTick({ ...pinned({ publicPort: 8080 }), tg: f.tg, onHttps: (x) => https.push(x), onState: (x) => states.push(x) });
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), { 8080: ours(4870), 4871: ours(4871) });
  assert.deepEqual(https, ['']);
  assert.equal(states[0].https, 'off');
});

test('another tailnet gets nothing: a pinned install waits, an unpinned one is adopted only with its own forwards there', unix, () => {
  const other = { StableID: 'TN-2', Name: 'someone@example.invalid', MagicDNSSuffix: 'tn2.ts.net' };
  const f = fake(running('mac.tn2.ts.net', true, other));
  const states = [], adopted = [];
  TS.tailnetTick({ ...pinned(), tg: f.tg, onState: (x) => states.push(x.state), onTailnet: (x) => adopted.push(x) });
  TS.tailnetTick({ ...PORTS, tg: f.tg, onState: (x) => states.push(x.state), onTailnet: (x) => adopted.push(x) });
  assert.deepEqual(states, ['other-tailnet', 'unpinned']);
  assert.deepEqual(f.serveCalls(), [], 'nothing is forwarded in a tailnet FolioPier was not set up for');
  assert.deepEqual(adopted, []);
  // An install from before pinning, already forwarding here: this is its tailnet
  const g = fake(running('mac.tn.ts.net'), { Web: { 'mac.tn.ts.net:80': web(ours(4870)) }, TCP: { 80: { HTTP: true } } });
  TS.tailnetTick({ ...PORTS, tg: g.tg, onTailnet: (x) => adopted.push(x) });
  assert.deepEqual(adopted, [PIN]);
  assert.equal(TS.serveMap(g.tg, 'mac.tn.ts.net')[443], ours(4870));
});

test('an unreadable serve status changes nothing; an inactive watcher does nothing', unix, () => {
  const f = fake(running('mac.tn.ts.net'), {});
  f.set({ serveFails: true });
  const states = [], log = [], warned = new Set();
  for (let i = 0; i < 2; i++) TS.tailnetTick({ ...pinned(), tg: f.tg, warned, log: (m) => log.push(m), onState: (x) => states.push(x.state) });
  assert.deepEqual(f.serveCalls(), []);
  assert.deepEqual(states, ['unreadable', 'unreadable']);
  assert.equal(log.length, 1, 'said once');
  assert.equal(TS.serveMap(f.tg), null);
  assert.deepEqual(TS.releaseForwards(f.tg, [4870, 4871]), { ok: false, ports: [] });
  f.set({ serveFails: false });
  TS.tailnetTick({ ...PORTS, tg: f.tg, dyn: () => ({ active: false, tailnet: PIN }) });
  assert.deepEqual(f.serveCalls(), [], 'a watcher whose settings changed under it stops');
});

test('releasing removes this installation’s HTTP and HTTPS forwards and nothing else', unix, () => {
  const f = fake(running('mac.tn.ts.net'));
  TS.tailnetTick({ ...pinned(), tg: f.tg });
  TS.serve(f.tg, 8080, 9000);
  const r = TS.releaseForwards(f.tg, [4870, 4871]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ports.sort((a, b) => a - b), [80, 443, 4871, 4872]);
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn.ts.net'), { 8080: 'http://127.0.0.1:9000' });
  assert.ok(f.serveCalls().includes('serve --https=443 --set-path=/ off'));
  f.setStatus({ BackendState: 'Stopped' });
  assert.deepEqual(TS.releaseForwards(f.tg, [4870, 4871]), { ok: false, ports: [] }, 'a stopped Tailscale cannot be checked');
});

test('a port held by a foreground “tailscale serve” counts as taken; Funnel on a forward to us is reported once', unix, () => {
  const f = fake(running('mac.tn.ts.net'), { Foreground: { sess1: { TCP: { 443: { HTTPS: true } } } },
    Web: { 'mac.tn.ts.net:80': web(ours(4870)) }, TCP: { 80: { HTTP: true } }, AllowFunnel: { 'mac.tn.ts.net:80': true } });
  const log = [], warned = new Set(), moved = [];
  let hp = 443;
  for (let i = 0; i < 2; i++) TS.tailnetTick({ ...PORTS, tg: f.tg, dyn: () => ({ tailnet: PIN, httpsPort: hp }), warned, log: (m) => log.push(m), onHttpsPort: (p) => { moved.push(p); hp = p; } });
  assert.ok(!f.serveCalls().some((c) => /--https=443 /.test(c)), 'the foreground listener on 443 is left alone');
  assert.equal(TS.serveMap(f.tg, 'mac.tn.ts.net')[4443], ours(4870), 'HTTPS moves to a free port');
  assert.deepEqual(moved, [4443]);
  assert.equal(log.filter((m) => /funnel sends :80/.test(m)).length, 1);
  assert.deepEqual(TS.choosePorts(TS.serveEntries(f.tg, 'mac.tn.ts.net'), { ...PORTS }), { pub: 80, hp: 4443 }, 'the installer and the home page choose the same ports');
});

test('turning a forward off removes only FolioPier’s own path; another service mounted on the same port keeps it', unix, () => {
  const f = fake(running('mac.tn.ts.net'), { Web: { 'mac.tn.ts.net:80': { Handlers: { '/': { Proxy: ours(4870) }, '/docs': { Proxy: 'http://127.0.0.1:9100' } } } }, TCP: { 80: { HTTP: true } } });
  const r = TS.releaseForwards(f.tg, [4870, 4871]);
  assert.deepEqual(r, { ok: true, ports: [80] });
  const sv = f.serve();
  assert.deepEqual(sv.Web['mac.tn.ts.net:80'].Handlers, { '/docs': { Proxy: 'http://127.0.0.1:9100' } });
  assert.equal(sv.TCP[80]?.HTTP, true, 'the listener stays for the other path');
});

test('in another tailnet, forwards to FolioPier left there from before are turned off; other forwards are kept', unix, () => {
  const other = { StableID: 'TN-2', Name: 'someone@example.invalid', MagicDNSSuffix: 'tn2.ts.net' };
  const f = fake(running('mac.tn2.ts.net', true, other), {
    Web: { 'mac.tn2.ts.net:80': web(ours(4870)), 'mac.tn2.ts.net:443': web(ours(4870)), 'mac.tn2.ts.net:8080': web('http://127.0.0.1:9000') },
    TCP: { 80: { HTTP: true }, 443: { HTTPS: true }, 8080: { HTTP: true } } });
  const states = [];
  TS.tailnetTick({ ...pinned(), tg: f.tg, onState: (x) => states.push(x.state) });
  assert.deepEqual(states, ['other-tailnet']);
  assert.deepEqual(TS.serveMap(f.tg, 'mac.tn2.ts.net'), { 8080: 'http://127.0.0.1:9000' });
  assert.ok(f.serveCalls().every((c) => / off$/.test(c)), 'nothing is added there');
  // Not pinned yet (an install from before pinning): its forwards there are what makes the tailnet its own, so they stay
  const g = fake(running('mac.tn2.ts.net', true, other), { Web: { 'mac.tn2.ts.net:80': web(ours(4870)) }, TCP: { 80: { HTTP: true } } });
  TS.tailnetTick({ ...PORTS, tg: g.tg });
  assert.equal(TS.serveMap(g.tg, 'mac.tn2.ts.net')[80], ours(4870));
});

test('the home page knows when the setup it started has gone away, and a run reports only for itself', async () => {
  const A = await import('../lib/actions.mjs');
  const file = path.join(home, 'state', 'tailscale-setup.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const put = (running) => fs.writeFileSync(file, JSON.stringify({ running }));
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  put({ kind: 'tailnet', startedAt: ago(0), job: 'J1', pid: dead });
  assert.deepEqual(A.tailscaleCards(), ['tailscale-result'], 'a run whose process ended without a result shows as failed');
  assert.equal(A.readTailscaleSetup().running, null);
  assert.match(A.readTailscaleSetup().last.error, /stopped before it finished/);
  put({ kind: 'tailnet', startedAt: ago(0), job: 'J2', pid: process.pid });
  assert.deepEqual(A.tailscaleCards(), ['tailscale-running']);
  A.finishTailscaleSetup('tailnet', { ok: false, error: 'old run' }, 'J1');
  assert.equal(A.readTailscaleSetup().running.job, 'J2', 'an older run does not overwrite the current one');
  A.finishTailscaleSetup('tailnet', { ok: true, url: 'http://mac/' }, 'J2');
  assert.equal(A.readTailscaleSetup().last.ok, true);
  put({ kind: 'tailnet', startedAt: ago(60_000), job: 'J3' });
  assert.deepEqual(A.tailscaleCards(), ['tailscale-running'], 'not claimed yet, just started');
  A.claimTailscaleSetup('J3');
  assert.equal(A.readTailscaleSetup().running.pid, process.pid);
  A.claimTailscaleSetup('J9');
  assert.equal(A.readTailscaleSetup().running.job, 'J3', 'another run cannot claim it');
  put({ kind: 'tailnet', startedAt: ago(3 * 60_000), job: 'J4' });
  assert.deepEqual(A.tailscaleCards(), ['tailscale-result'], 'never claimed: it did not start');
  fs.rmSync(file);
});

test('the HTTPS address counts only when both the workbench and the content port answer as this installation', async () => {
  const { httpsWorks } = await import('../lib/setup.mjs');
  const { INSTALL_ID } = await import('../lib/store.mjs');
  const listen = (headers) => new Promise((r) => { const s = http.createServer((q, res) => { res.writeHead(200, headers); res.end('ok'); }).listen(0, '127.0.0.1', () => r(s)); });
  const wb = await listen({ 'X-Mydash-Id': INSTALL_ID, 'X-Mydash-Side': 'workbench' }), ct = await listen({ 'X-Mydash-Id': INSTALL_ID }), other = await listen({ 'X-Mydash-Id': 'someone-else' });
  const u = (s) => `http://127.0.0.1:${s.address().port}`;
  try {
    assert.equal(await httpsWorks(u(wb), u(ct), 0), true);
    assert.equal(await httpsWorks(u(wb), u(other), 0), false, 'the content address reaches another installation');
    assert.equal(await httpsWorks(u(wb), u(wb), 0), false, 'the content address reaches the workbench');
    assert.equal(await httpsWorks(u(ct), u(ct), 0), false, 'the main address reaches the content port');
  } finally { for (const s of [wb, ct, other]) s.close(); }
});

// n different free ports, all held open until every one is known. They come from 20000–29999, below the
// range the system hands out for port 0 (49152+ on macOS, 32768+ on Linux): tests running at the same time
// get their ports there, so none can take these between this check and the server starting a few seconds later.
const freePorts = async (n) => {
  const held = [];
  while (held.length < n) {
    const p = 20000 + Math.floor(Math.random() * 10000);
    const s = await new Promise((r) => { const srv = net.createServer(); srv.once('error', () => r(null)); srv.listen(p, '127.0.0.1', () => r(srv)); });
    if (s) held.push(s);
  }
  const ports = held.map(s => s.address().port);
  await Promise.all(held.map(s => new Promise(r => s.close(r))));
  return ports;
};

// Each test below gets its own home; the agents' folders point inside it, so nothing outside is read or changed
const isolated = (h, cli) => {
  const env = { ...process.env, MYDASH_HOME: h, MYDASH_TAILSCALE_CLI: cli, MYDASH_HTTPS_WAIT_MS: '1000', MYDASH_LANG: 'en',
    MYDASH_CLAUDE_HOME: path.join(h, 'agents', 'claude'), MYDASH_CODEX_HOME: path.join(h, 'agents', 'codex'), MYDASH_ANTIGRAVITY_HOME: path.join(h, 'agents', 'ag'), MYDASH_AGENT_HOMES: path.join(h, 'agents', 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(h, 'agents', 'wb'), MYDASH_WORKBUDDY_AI_HOME: path.join(h, 'agents', 'wb-ai'),
    MYDASH_ANTIGRAVITY_DATA: path.join(h, 'agents', 'ag-data'), MYDASH_CLAUDE_PROJECTS: path.join(h, 'agents', 'none') };
  for (const k of ['MYDASH_DATA', 'MYDASH_PORT', 'MYDASH_BASE_URL', 'MYDASH_CONTENT_PORT']) delete env[k];
  return env;
};
const runCli = (env, ...a) => new Promise((resolve) => { const p = spawn(process.execPath, [path.join(ROOT, 'bin/mydash.mjs'), ...a], { env, stdio: ['ignore', 'pipe', 'ignore'] }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.on('close', () => resolve(out)); });
const lastJson = (out) => JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).at(-1));
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await new Promise((r) => setTimeout(r, 150)); return v; };
// The status for a request under a given Host name (fetch cannot set Host)
const rawGet = (port, host, extra = '') => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1', () => s.end(`GET /healthz HTTP/1.1\r\nHost: ${host}\r\n${extra}Connection: close\r\n\r\n`));
  let out = ''; s.on('data', (d) => (out += d)); s.on('end', () => resolve({ status: Number(out.split(' ')[1]) })); s.on('error', reject);
});

test('the server follows the computer’s own Tailscale name, turns on HTTPS and stops accepting the old name', { ...unix, timeout: 30_000 }, async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-srv-'));
  const [port, contentPort, httpsContentPort] = await freePorts(3);
  const f = fake(running('renamed.tn.ts.net'));
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ access: 'tailscale', service: 'none', office: 'no', lan: false, lang: 'en', port, contentPort, httpsContentPort, publicPort: 8080, baseUrl: 'http://old:8080', tailnetNames: ['old'], allowedHosts: ['old', 'old.tn.ts.net', 'old.example.invalid'], tailnet: PIN }));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env: isolated(h, f.tg.cli), stdio: 'ignore' });
  t.after(() => { srv.kill(); fs.rmSync(h, { recursive: true, force: true }); });
  const cfg = () => JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8'));
  await until(() => cfg().baseUrl === 'http://renamed:8080' && cfg().httpsUrl);
  assert.equal(cfg().baseUrl, 'http://renamed:8080', 'HTTP until the HTTPS address is verified');
  assert.deepEqual(cfg().tailnetNames, ['renamed']);
  assert.equal(cfg().tailnetSuffix, 'tn.ts.net');
  assert.equal(cfg().httpsUrl, 'https://renamed.tn.ts.net');
  assert.deepEqual(TS.serveMap(f.tg, 'renamed.tn.ts.net'), { 8080: ours(port), [contentPort]: ours(contentPort), 443: ours(port), [httpsContentPort]: ours(contentPort) });
  assert.equal((await rawGet(port, 'renamed:8080')).status, 200);
  assert.equal((await rawGet(port, 'renamed.tn.ts.net')).status, 200, 'the HTTPS name reaches the workbench');
  assert.equal((await rawGet(port, 'renamed.elsewhere.ts.net')).status, 421, 'the same name in another tailnet is not accepted');
  assert.equal((await rawGet(port, 'old:8080')).status, 421, 'the name before the rename is no longer accepted');
  assert.equal((await rawGet(port, 'old.tn.ts.net')).status, 421, 'nor its full name');
  assert.deepEqual(cfg().allowedHosts, ['old.example.invalid', 'renamed'], 'a name that is not a tailnet name stays');
  assert.equal(cfg().formerNames?.length, 1, 'links in older documents carry the name it had');
  assert.ok(!cfg().formerNames.includes('renamed'));
  assert.equal((await rawGet(port, 'renamed.tn.ts.net', 'Tailscale-Funnel-Request: ?1\r\n')).status, 403, 'a request Funnel brings in from the internet is refused');
  assert.equal((await rawGet(contentPort, `renamed:${contentPort}`, 'Tailscale-Funnel-Request: ?1\r\n')).status, 403, 'on the content port too');
  const st = await (await fetch(`http://127.0.0.1:${port}/api/https-access`)).json();
  assert.deepEqual(st.tailnet, { access: 'tailscale', state: 'running', https: 'on', name: 'renamed.tn.ts.net' });
});

test('pages are answered while Tailscale takes its time: the minute check, the setup window and starting the setup', { ...unix, timeout: 60_000 }, async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-slow-'));
  const [port, contentPort, httpsContentPort] = await freePorts(3);
  const f = fake(running('mac.tn.ts.net', true, { ...TAILNET, StableID: 'TN-2', Name: 'other@example.invalid' }));
  f.set({ slowMs: 2000 });
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ access: 'tailscale', service: 'none', office: 'no', lan: false, lang: 'en', port, contentPort, httpsContentPort, tailnet: PIN }));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env: isolated(h, f.tg.cli), stdio: 'ignore' });
  t.after(() => { srv.kill(); fs.rmSync(h, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`, get = (p) => fetch(base + p).then((r) => (p.startsWith('/api') ? r.json() : r.status));
  await until(() => get('/healthz').catch(() => 0));
  const asked = () => f.calls().split('\n').filter((l) => l.startsWith('status')).length;
  // the longest a page took while `work` was waiting for Tailscale
  const longest = async (work) => {
    let over = false, max = 0; const w = work().finally(() => (over = true));
    while (!over) { const s = performance.now(); assert.equal(await get('/healthz'), 200); max = Math.max(max, performance.now() - s); await new Promise((r) => setTimeout(r, 50)); }
    return { max, value: await w };
  };
  await until(() => asked() === 1);
  const state = () => get('/api/https-access').then((x) => x.tailnet.state);
  const minute = await longest(() => until(async () => (await state()) === 'other-tailnet'));
  assert.equal(minute.value, true);
  assert.ok(minute.max < 1500, `minute check: ${minute.max} ms`);
  const plan = await longest(() => get('/api/setup?plan=tailscale'));
  assert.equal(plan.value.plan.tailnet, 'tn.ts.net');
  assert.ok(plan.max < 1500, `setup window: ${plan.max} ms`);
  // the tailnet confirmed in the window is not the one logged in to now: refused, after asking Tailscale
  const start = await longest(() => fetch(base + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: base },
    body: JSON.stringify({ action: 'tailscale-tailnet', tailnet: PIN }) }).then((r) => r.json()));
  assert.equal(start.value.error, 'tailnet-changed');
  assert.ok(start.max < 1500, `starting the setup: ${start.max} ms`);
});

test('in another tailnet nothing is forwarded until the user taps “Use this tailnet” on the home page', { ...unix, timeout: 120_000 }, async (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-other-'));
  const [port, contentPort] = await freePorts(2);
  // A forward to the content port is left in this tailnet from earlier (Tailscale keeps forwards per account)
  const f = fake(running('mac.tn2.ts.net', false, { StableID: 'TN-2', Name: 'someone@example.invalid', MagicDNSSuffix: 'tn2.ts.net' }),
    { Web: { [`mac.tn2.ts.net:${contentPort}`]: web(ours(contentPort)) }, TCP: { [contentPort]: { HTTP: true } } });
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ access: 'tailscale', service: 'none', office: 'no', lan: false, lang: 'en', port, contentPort, binDir: path.join(h, 'bin'), baseUrl: 'http://mac', tailnetNames: ['mac'], allowedHosts: ['mac'], tailnet: PIN }));
  const env = isolated(h, f.tg.cli);
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { env, stdio: 'ignore' });
  pidFile(h, srv.pid); // as if setup had started it, so the reinstall below really replaces it
  t.after(async () => { srv.kill(); await runCli(env, 'uninstall'); fs.rmSync(h, { recursive: true, force: true }); });
  const local = `127.0.0.1:${port}`;
  const setup = async () => (await fetch(`http://${local}/api/setup`)).json();
  const cards = await until(async () => { try { const c = (await setup()).tailscale?.cards; return c?.length && c; } catch { return null; } });
  assert.deepEqual(cards, ['tailscale-tailnet']);
  await until(() => f.serveCalls().length); // the names are refused first, then the forward goes
  assert.deepEqual(f.serveCalls(), [`serve --http=${contentPort} --set-path=/ off`], 'nothing is forwarded in the other tailnet, and the leftover forward is turned off');
  assert.equal((await rawGet(port, 'mac')).status, 421, 'the tailnet name is refused while this tailnet is not set up');
  assert.equal((await rawGet(port, local)).status, 200);
  assert.match(await (await fetch(`http://${local}/`)).text(), /data-setup="tailscale-tailnet"/, 'the home page shows the card');
  const plan = (await (await fetch(`http://${local}/api/setup?plan=tailscale`)).json()).plan;
  assert.equal(plan.next, 'http://mac/', 'without certificates the new address is HTTP');
  assert.equal(plan.tailnet, 'tn2.ts.net');
  assert.equal(plan.blocker, null);
  assert.deepEqual(plan.pin, { id: 'TN-2', name: 'someone@example.invalid', suffix: 'tn2.ts.net' });
  const post = (body) => fetch(`http://${local}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: `http://${local}` }, body: JSON.stringify(body) });
  assert.equal((await post({ action: 'tailscale-migrate', tailnet: plan.pin })).status, 409, 'there is no separate device to move from');
  for (const tailnet of [undefined, PIN]) {
    const r = await post({ action: 'tailscale-tailnet', tailnet });
    assert.equal(r.status, 409, 'only the tailnet the dialog showed');
    assert.equal((await r.json()).error, 'tailnet-changed');
  }
  // two taps at once start one setup
  const taps = await Promise.all([1, 2].map(() => post({ action: 'tailscale-tailnet', tailnet: plan.pin })));
  assert.deepEqual(taps.map((r) => r.status).sort(), [200, 409]);
  const last = await until(async () => { try { return (await setup()).tailscale?.last; } catch { return null; } }, 90_000);
  assert.equal(last?.ok, true, JSON.stringify(last));
  assert.equal(last.kind, 'tailnet');
  assert.ok(last.human.some((x) => x.id === 'tailscale-https'), 'the result says HTTPS is off for this tailnet');
  const cfg = JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8'));
  assert.deepEqual(cfg.tailnet, { id: 'TN-2', name: 'someone@example.invalid', suffix: 'tn2.ts.net' });
  assert.equal(TS.serveMap(f.tg, 'mac.tn2.ts.net')[80], ours(port));
  assert.ok(await until(() => srv.exitCode !== null || srv.signalCode !== null), 'the server was really replaced');
  assert.ok(await until(async () => { try { return (await rawGet(port, 'mac')).status === 200; } catch { return false; } }), 'the new server accepts the name in this tailnet');
  assert.equal((await post({ action: 'tailscale-seen' })).status, 200);
  assert.equal((await setup()).tailscale.last.seen, true);
});

// The PID file a plain-process install keeps for its server (the service name carries a hash of the home)
function pidFile(h, pid) {
  const name = `mydash.server-${crypto.createHash('sha1').update(path.resolve(h)).digest('hex').slice(0, 6)}`;
  fs.mkdirSync(path.join(h, 'run'), { recursive: true });
  fs.writeFileSync(path.join(h, 'run', `${name}.pid`), String(pid));
}
// A home that still uses the separate device: its CLI and socket where FolioPier keeps them, plus this computer's own Tailscale
async function legacyHome(t, { node = running('mydash.tn.ts.net'), sys = running('mac.tn.ts.net'), extra = {} } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-switch-'));
  const [port, contentPort] = await freePorts(2);
  const nf = fake(node, {}, path.join(h, 'ts', 'bin'));
  fs.writeFileSync(path.join(h, 'ts', 'tailscaled.sock'), '');
  const sf = fake(sys);
  const conf = { access: 'tailscale-node', service: 'none', office: 'no', lang: 'en', port, contentPort, binDir: path.join(h, 'bin'), hostname: 'mydash', tailnetNames: ['mydash'], allowedHosts: ['mydash'], baseUrl: 'http://mydash', ...extra };
  fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(conf));
  const env = isolated(h, sf.tg.cli);
  t.after(async () => { await runCli(env, 'uninstall'); fs.rmSync(h, { recursive: true, force: true }); });
  const install = async (...a) => lastJson(await runCli(env, 'setup', 'install', '--access', 'tailscale', '--json', ...a));
  // As the home page starts it: a job recorded first, then the install with that job
  const fromPage = async (kind, ...a) => {
    fs.mkdirSync(path.join(h, 'state'), { recursive: true });
    fs.writeFileSync(path.join(h, 'state', 'tailscale-setup.json'), JSON.stringify({ running: { kind, startedAt: new Date().toISOString(), job: 'job-1' } }));
    return install('--from-page', kind, '--job', 'job-1', ...a);
  };
  const state = () => JSON.parse(fs.readFileSync(path.join(h, 'state', 'tailscale-setup.json'), 'utf8'));
  return { h, port, contentPort, nf, sf, env, install, fromPage, state, cfg: () => JSON.parse(fs.readFileSync(path.join(h, 'config.json'), 'utf8')) };
}

test('moving from the separate device to this computer’s Tailscale logs the device out, pins the tailnet and moves public sharing', { ...unix, timeout: 120_000 }, async (t) => {
  const x = await legacyHome(t, { extra: { sharing: { enabled: true, target: 'tailscale-node', publicPort: 8443, publicUrl: 'https://mydash.tn.ts.net:8443' },
    allowedHosts: ['mydash', 'mydash.tn.ts.net', 'mydash.example.invalid'], customBaseUrl: 'http://mydash.tn.ts.net' } });
  const r = await x.fromPage('migrate', '--expect-tailnet', JSON.stringify(PIN));
  const cfg = x.cfg();
  assert.equal(r.ok, true, JSON.stringify(r.error || r.steps?.filter((s) => !s.ok)));
  assert.equal(cfg.access, 'tailscale');
  assert.equal(cfg.baseUrl, 'http://mac', 'HTTP until the HTTPS address answers');
  assert.equal(cfg.httpsUrl, 'https://mac.tn.ts.net');
  assert.deepEqual(cfg.tailnet, PIN);
  assert.equal(cfg.hostname, undefined);
  assert.deepEqual(cfg.allowedHosts, ['mydash.example.invalid', 'mac'], 'the old device name is no longer accepted, short or full');
  assert.deepEqual(cfg.formerNames, ['mydash']);
  assert.equal(cfg.customBaseUrl, undefined, 'an address saved in Settings before 0.4.5 is removed');
  assert.ok(/^logout$/m.test(x.nf.calls()), 'the separate device is logged out');
  const calls = x.sf.calls().split('\n');
  assert.ok(calls.findIndex((c) => c.startsWith(`serve --http=80 `)) < calls.length - 1, 'this computer forwards before the device leaves');
  assert.ok(r.human.some((h) => h.id === 'tailscale-node-remove' && h.message.includes('“mydash”')), 'the user is told to remove the old device');
  assert.equal(cfg.sharing.target, undefined, 'sharing follows the access mode again');
  assert.equal(cfg.sharing.enabled, true, 'existing share links are not revoked');
  assert.ok(r.human.some((h) => h.id === 'sharing-moved' && h.message.includes('“mydash”')));
  const map = TS.serveMap(x.sf.tg, 'mac.tn.ts.net');
  assert.equal(map[80], ours(x.port));
  assert.equal(map[x.contentPort], ours(x.contentPort));
  assert.equal(map[443], ours(x.port));
  const state = x.state();
  assert.equal(state.running, null);
  assert.equal(state.last.ok, true);
  assert.equal(state.last.kind, 'migrate');
  assert.ok(state.last.human.some((h) => h.id === 'tailscale-node-remove'), 'the home page gets the steps left to do');
});

test('the move is refused, changing nothing, when this computer is in another tailnet or the device cannot be logged out', { ...unix, timeout: 120_000 }, async (t) => {
  const elsewhere = await legacyHome(t, { sys: running('mac.tn2.ts.net', true, { StableID: 'TN-2', Name: 'someone@example.invalid', MagicDNSSuffix: 'tn2.ts.net' }) });
  const a = await elsewhere.fromPage('migrate');
  assert.equal(a.ok, false);
  assert.match(a.error, /different tailnet/);
  assert.equal(elsewhere.cfg().access, 'tailscale-node');
  assert.doesNotMatch(elsewhere.nf.calls(), /^logout$/m);
  assert.deepEqual(elsewhere.sf.serveCalls(), []);
  assert.equal(elsewhere.state().last.ok, false, 'the home page hears that it did not work');

  // The tailnet changed after the user confirmed it
  const changed = await legacyHome(t);
  const d = await changed.install('--expect-tailnet', JSON.stringify({ id: 'TN-2', name: 'someone@example.invalid', suffix: 'tn2.ts.net' }));
  assert.equal(d.ok, false);
  assert.match(d.error, /no longer logged in to the tailnet you confirmed/);
  assert.equal(changed.cfg().access, 'tailscale-node');
  assert.deepEqual(changed.sf.serveCalls(), []);
  assert.doesNotMatch(changed.nf.calls(), /^logout$/m);

  // The device cannot be logged out: the forwards just added on this computer are taken away again
  const stuck = await legacyHome(t);
  stuck.nf.set({ logoutFails: true });
  const b = await stuck.install();
  assert.equal(b.ok, false);
  assert.match(b.error, /could not be logged out/);
  assert.equal(stuck.cfg().access, 'tailscale-node');
  assert.deepEqual(TS.serveMap(stuck.sf.tg, 'mac.tn.ts.net'), {});

  // This computer cannot forward (a foreground “tailscale serve” holds the content port): the device stays logged in
  const held = await legacyHome(t);
  held.sf.set({ serve: { Foreground: { s: { TCP: { [held.contentPort]: { HTTP: true } } } } } });
  const e = await held.install();
  assert.equal(e.ok, false);
  assert.match(e.error, /could not forward its ports/);
  assert.doesNotMatch(held.nf.calls(), /^logout$/m, 'the device is not logged out');
  assert.equal(held.cfg().access, 'tailscale-node');
  assert.deepEqual(TS.serveMap(held.sf.tg, 'mac.tn.ts.net'), { [held.contentPort]: '(foreground)' }, 'the HTTP forward added before the check is taken away');

  const off = await legacyHome(t, { sys: { BackendState: 'NeedsLogin' } });
  const c = await off.install();
  assert.equal(c.ok, false);
  assert.match(c.error, /not logged in/);
  assert.equal(off.cfg().access, 'tailscale-node');
});

test('a separate device that does not respond is left only once the user says it is removed; its login state is moved aside', { ...unix, timeout: 120_000 }, async (t) => {
  const x = await legacyHome(t);
  fs.rmSync(path.join(x.h, 'ts', 'tailscaled.sock'));
  fs.mkdirSync(path.join(x.h, 'ts', 'state'), { recursive: true });
  fs.writeFileSync(path.join(x.h, 'ts', 'state', 'tailscaled.state'), '{}');
  const a = await x.install();
  assert.equal(a.ok, false);
  assert.match(a.error, /not responding/);
  assert.equal(x.cfg().access, 'tailscale-node');
  assert.deepEqual(x.sf.serveCalls(), []);
  const b = await x.install('--node-removed');
  assert.equal(b.ok, true, JSON.stringify(b.error || b.steps?.filter((s) => !s.ok)));
  assert.equal(x.cfg().access, 'tailscale');
  assert.equal(fs.existsSync(path.join(x.h, 'ts', 'state')), false);
  assert.ok(fs.readdirSync(path.join(x.h, 'ts')).some((n) => n.startsWith('state.removed-')), 'moved, not deleted');
  assert.ok(b.human.some((h) => h.id === 'tailscale-node-remove' && /moved/.test(h.message)));
});

test('new installs cannot choose the separate device', unix, async () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tailnet-new-'));
  try {
    const [port, contentPort] = await freePorts(2);
    const out = await new Promise((resolve) => {
      const p = spawn(process.execPath, [path.join(ROOT, 'bin/mydash.mjs'), 'setup', 'install', '--access', 'tailscale-node', '--port', String(port), '--content-port', String(contentPort), '--service', 'none', '--office', 'no', '--bin-dir', path.join(h, 'bin'), '--json'], { env: isolated(h, '/nonexistent/tailscale'), stdio: ['ignore', 'pipe', 'pipe'] });
      let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', () => resolve(o));
    });
    assert.match(out, /no longer offered/);
    assert.equal(fs.existsSync(path.join(h, 'config.json')), false, 'nothing was installed');
  } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

// The Tailscale app's own binary is both the window and the CLI. Started by launchd (no terminal), it starts as the
// window unless TAILSCALE_BE_CLI is set, prints "already running" and exits 0, so every check read "unreachable".
test('status asks the Tailscale app for its CLI even without a terminal', { skip: process.platform === 'win32' && 'the fake CLI is a #! script; the app binary that needs this is macOS only' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-tsapp-'));
  const cli = path.join(dir, 'Tailscale');
  fs.writeFileSync(cli, `#!${process.execPath}
if (process.env.TAILSCALE_BE_CLI !== '1') { console.log('The Tailscale GUI failed to start: Cannot run Tailscale GUI. Another instance is already running.'); process.exit(0); }
console.log(JSON.stringify({ BackendState: 'Running', Self: { TailscaleIPs: ['100.64.0.5', 'fd7a:115c:a1e0::5'], DNSName: 'box.example.ts.net.' } }));
`, { mode: 0o755 });
  const saved = process.env.TAILSCALE_BE_CLI; delete process.env.TAILSCALE_BE_CLI;
  try { assert.deepEqual(TS.status({ cli })?.Self.TailscaleIPs, ['100.64.0.5', 'fd7a:115c:a1e0::5']); }
  finally { if (saved !== undefined) process.env.TAILSCALE_BE_CLI = saved; fs.rmSync(dir, { recursive: true, force: true }); }
});
