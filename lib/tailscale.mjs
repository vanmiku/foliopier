// Tailscale：系统自带的 tailscale（access=tailscale），或 mydash 自己的独立节点（access=tailscale-node，
// 用户态网络、不需要 root，状态在 ~/.mydash/ts）。两种都用 tailscale serve 把本机端口转发到 tailnet：
// HTTP 一直有；tailnet 开了 HTTPS（后台 DNS → HTTPS Certificates）时再加一份 HTTPS。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { HOME } from './store.mjs';
import { which, IS_WIN } from './sys.mjs';

export const TS_DIR = path.join(HOME, 'ts');
export const NODE_SOCKET = path.join(TS_DIR, 'tailscaled.sock');
export const NODE_BIN = { cli: path.join(TS_DIR, 'bin', 'tailscale'), daemon: path.join(TS_DIR, 'bin', 'tailscaled') };
export const TS_VERSION = process.env.MYDASH_TS_VERSION || '1.104.1';


export function systemCli() {
  // 装在别处的 tailscale（也给测试用：设了就只用它，绝不退回去用这台电脑真正的 Tailscale）
  if (process.env.MYDASH_TAILSCALE_CLI) return fs.existsSync(process.env.MYDASH_TAILSCALE_CLI) ? process.env.MYDASH_TAILSCALE_CLI : null;
  const win = process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : null;
  for (const c of [which('tailscale'), '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale', win]) if (c && fs.existsSync(c)) return c;
  return null;
}

// target: { cli, socket? }
const sockArgs = tg => (tg.socket ? [`--socket=${tg.socket}`] : []);
function ts(tg, args, timeout = 15_000) {
  try { return { ok: true, out: execFileSync(tg.cli, [...sockArgs(tg), ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout }).toString() }; }
  catch (e) { return { ok: false, out: String(e.stderr || e.stdout || e.message).trim() }; }
}

export function status(tg) {
  const r = ts(tg, ['status', '--json'], 8000);
  if (!r.ok) return null;
  try { return JSON.parse(r.out); } catch { return null; }
}

// 节点的短名和完整域名
export function names(st) {
  const fqdn = String(st?.Self?.DNSName || '').replace(/\.$/, '');
  return { short: fqdn.split('.')[0] || null, fqdn: fqdn || null, suffix: st?.MagicDNSSuffix || fqdn.split('.').slice(1).join('.') || null };
}

// 已有的 serve 配置：每个端口一条 { port, target, https }。
// 给了 fqdn 就只看这个名字下的转发：Tailscale 按「完整名字:端口」找转发，设备改名后，旧名字下的转发不再生效。
export function serveEntries(tg, fqdn = null) {
  const r = ts(tg, ['serve', 'status', '--json'], 8000);
  const out = [];
  if (!r.ok) return out;
  let j; try { j = JSON.parse(r.out || '{}'); } catch { return out; }
  const want = fqdn ? String(fqdn).toLowerCase().replace(/\.$/, '') : null;
  const tcp = j.TCP || {}, seen = new Set();
  for (const [hostPort, web] of Object.entries(j.Web || {})) {
    const i = hostPort.lastIndexOf(':'), host = hostPort.slice(0, i).toLowerCase(), port = Number(hostPort.slice(i + 1));
    if (!port || seen.has(port) || (want && host !== want)) continue;
    seen.add(port);
    out.push({ port, target: web?.Handlers?.['/']?.Proxy || '(other)', https: Boolean(tcp[port]?.HTTPS) });
  }
  for (const [p, h] of Object.entries(tcp)) {
    const port = Number(p);
    if (!seen.has(port) && !h.HTTP && !h.HTTPS) { seen.add(port); out.push({ port, target: h.TCPForward ? `tcp://${h.TCPForward}` : '(tcp)', https: false }); }
  }
  return out;
}
// { 端口号: 目标 }（只看 HTTP 根路径）
export function serveMap(tg, fqdn = null) { return Object.fromEntries(serveEntries(tg, fqdn).map(e => [e.port, e.target])); }

export function serve(tg, publicPort, localPort) {
  return ts(tg, ['serve', '--bg', `--http=${publicPort}`, `http://127.0.0.1:${localPort}`]);
}
export function serveOff(tg, publicPort) { return ts(tg, ['serve', `--http=${publicPort}`, 'off']); }
// HTTPS 转发（tailnet 在后台开了 HTTPS 才行；第一次访问时 tailscaled 自己去申请证书）
export function serveHttps(tg, publicPort, localPort) {
  return ts(tg, ['serve', '--bg', `--https=${publicPort}`, `http://127.0.0.1:${localPort}`]);
}
export function serveHttpsOff(tg, publicPort) { return ts(tg, ['serve', `--https=${publicPort}`, 'off']); }

// 关掉指向这一套本机端口的转发（HTTP 和 HTTPS），别的服务的转发不碰；返回关掉的端口
export function releaseForwards(tg, localPorts) {
  const ours = new Set(localPorts.map(p => `http://127.0.0.1:${p}`));
  const done = [];
  for (const e of serveEntries(tg, names(status(tg)).fqdn)) {
    if (ours.has(e.target) && (e.https ? serveHttpsOff : serveOff)(tg, e.port).ok) done.push(e.port);
  }
  return done;
}

// 原样转发 TCP（独立节点上转发屏幕共享 5900、SSH 22：重启后还没人登录时，也能从 tailnet 连进来登录这台机器）
export function serveTcp(tg, p) { return ts(tg, ['serve', '--bg', `--tcp=${p}`, `tcp://127.0.0.1:${p}`]); }
export function serveTcpOff(tg, p) { return ts(tg, ['serve', `--tcp=${p}`, 'off']); }
export const nodeTarget = () => ({ cli: NODE_BIN.cli, socket: NODE_SOCKET });

export function up(tg, hostname) {
  return ts(tg, ['up', `--hostname=${hostname}`, '--accept-dns=false', '--timeout=10s'], 20_000);
}

// 看一次 tailnet 上的转发（server 进程里每分钟一次）：HTTP publicPort（默认 80）→ 工作台，内容端口 → 内容端口；
// tailnet 开了 HTTPS 时再加 443 → 工作台、httpsContentPort → 内容端口，都好了就把 HTTPS 网址报给 server。
// 设备在 tailnet 里的真实名字也在这里报给 server：被占用时 Tailscale 会自动改名（mydash-1），用户也可能在后台改名。
// owned：独立节点整台都是我们的，转发被改掉了就改回来；系统 Tailscale 上别的服务已经在用的端口一律不碰。
export function tailnetTick({ tg, owned = false, publicPort = 80, port, contentPort, httpsContentPort, tcp = [], authFile = null, log = () => {}, onHttps = () => {}, onName = () => {}, warned = new Set() }) {
  const st = status(tg); if (!st) return;
  if (st.BackendState !== 'Running') {
    if (authFile && st.BackendState === 'NeedsLogin' && st.AuthURL) { try { fs.writeFileSync(authFile, st.AuthURL); } catch {} }
    return;
  }
  if (authFile) fs.rmSync(authFile, { force: true });
  const { short, fqdn } = names(st);
  if (short) onName(short);
  const have = serveMap(tg, fqdn);
  const put = (pub, local, how, label) => {
    const want = `http://127.0.0.1:${local}`;
    if (have[pub] === want) return true;
    if (have[pub] && !owned) {
      const key = `${pub} ${have[pub]}`;
      if (!warned.has(key)) { warned.add(key); log(`tailscale serve ${label}:${pub} is already used by ${have[pub]}; left alone`); }
      return false;
    }
    const r = how(tg, pub, local); log(`tailscale serve ${label}:${pub} -> ${local} ${r.ok ? 'ok' : r.out}`);
    return r.ok;
  };
  put(publicPort, port, serve, '');
  put(contentPort, contentPort, serve, '');
  for (const p of tcp) if (have[p] !== `tcp://127.0.0.1:${p}`) { const r = serveTcp(tg, p); log(`tailscale serve tcp :${p} ${r.ok ? 'ok' : r.out}`); }
  const domain = st.CertDomains?.[0];
  if (domain && httpsContentPort) {
    const a = put(443, port, serveHttps, 'https '), b = put(httpsContentPort, contentPort, serveHttps, 'https ');
    if (a && b) onHttps(`https://${domain}`);
  }
}

function watch(target, opts) {
  const warned = new Set();
  const tick = () => { const tg = target(); if (tg) tailnetTick({ ...opts, tg, tcp: opts.tcp?.() || [], warned }); };
  setTimeout(tick, 3000).unref();
  setInterval(tick, 60_000).unref();
}
// 独立节点：登录批准之前把登录链接写进 auth-url.txt（doctor 和页面要用）
export function watchNode(opts) {
  watch(() => (fs.existsSync(NODE_SOCKET) && fs.existsSync(NODE_BIN.cli) ? nodeTarget() : null), { ...opts, owned: true, authFile: path.join(TS_DIR, 'auth-url.txt') });
}
// 系统 Tailscale：这台电脑登录 Tailscale 之后才连得上（macOS 上的应用要有人登录电脑），连上了再补转发
export function watchSystem(opts) {
  watch(() => { const cli = systemCli(); return cli ? { cli } : null; }, { ...opts, owned: false });
}
