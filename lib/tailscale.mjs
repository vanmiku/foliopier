// Tailscale：远程访问用这台电脑自己的 Tailscale（access=tailscale）。早先的安装可能还在用 FolioPier AI 自己的独立设备
// （access=tailscale-node，用户态网络、不需要 root，状态在 ~/.mydash/ts）：照旧能用，新装不再提供，首页有卡片引导迁移。
// 两种都用 tailscale serve 把本机端口转发到 tailnet。tailnet 开了 HTTPS 证书时网址是 HTTPS，HTTP 只用来跳过去；
// 没开时临时用 HTTP，首页、设置和 doctor 提示去后台打开。
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { HOME } from './store.mjs';
import { which, IS_WIN } from './sys.mjs';

export const TS_DIR = path.join(HOME, 'ts');
export const NODE_SOCKET = path.join(TS_DIR, 'tailscaled.sock');
export const NODE_BIN = { cli: path.join(TS_DIR, 'bin', 'tailscale'), daemon: path.join(TS_DIR, 'bin', 'tailscaled') };
export const NODE_STATE_DIR = path.join(TS_DIR, 'state');
// 早先的独立设备：程序和套接字都在才问得到它；登录过的会在 state 里留下 tailscaled.state
export const nodeReachable = () => fs.existsSync(NODE_SOCKET) && fs.existsSync(NODE_BIN.cli);
export const nodeHasState = () => fs.existsSync(path.join(NODE_STATE_DIR, 'tailscaled.state'));
// 独立设备在线、却和这台电脑的 Tailscale 不在同一个 tailnet（搬过去手机就打不开了）
export const nodeElsewhere = (nodeSt, sysSt) => nodeSt?.BackendState === 'Running' && !sameTailnet(tailnetOf(nodeSt), sysSt);
export const TS_VERSION = process.env.MYDASH_TS_VERSION || '1.104.1';
// 在这里给 tailnet 打开 HTTPS 证书（DNS 页 → HTTPS Certificates → Enable）
export const TAILSCALE_DNS_ADMIN = 'https://login.tailscale.com/admin/dns';


export function systemCli() {
  // 装在别处的 tailscale（也给测试用：设了就只用它，绝不退回去用这台电脑真正的 Tailscale）
  if (process.env.MYDASH_TAILSCALE_CLI) return fs.existsSync(process.env.MYDASH_TAILSCALE_CLI) ? process.env.MYDASH_TAILSCALE_CLI : null;
  const win = process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : null;
  for (const c of [which('tailscale'), '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale', win]) if (c && fs.existsSync(c)) return c;
  return null;
}

// target: { cli, socket? }
const sockArgs = tg => (tg.socket ? [`--socket=${tg.socket}`] : []);
// macOS 的 Tailscale 应用本体既是界面也是命令行：没有终端的环境（launchd 起的服务）里它会当成要启动界面，报「已在运行」退出。
// TAILSCALE_BE_CLI=1 让它总是当命令行用（分享那边早就这样调用）
const tsEnv = () => ({ ...process.env, TAILSCALE_BE_CLI: '1' });
const tsFailed = e => ({ ok: false, out: String(e.stderr || e.stdout || e.message).trim() });
// 等命令返回：安装、doctor 这些命令行用。服务里不用它——电脑很忙时一条命令要等好几秒，这段时间所有页面都打不开
function ts(tg, args, timeout = 15_000) {
  try { return { ok: true, out: execFileSync(tg.cli, [...sockArgs(tg), ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout, env: tsEnv() }).toString() }; }
  catch (e) { return tsFailed(e); }
}
// 在后台等：服务里用
const tsLater = (tg, args, timeout = 15_000) => new Promise(resolve => {
  try {
    const child = execFile(tg.cli, [...sockArgs(tg), ...args], { timeout, windowsHide: true, env: tsEnv() },
      (e, stdout, stderr) => resolve(e ? tsFailed(Object.assign(e, { stdout, stderr })) : { ok: true, out: stdout }));
    child.stdin?.end();
  } catch (e) { resolve(tsFailed(e)); }
});
// 要跑几条命令的步骤只写一份（生成器，每次 yield 一条命令的参数 [args, timeout]，拿回 { ok, out }），两种等法都能跑
function runSteps(tg, steps) {
  let x = steps.next();
  while (!x.done) x = steps.next(ts(tg, ...x.value));
  return x.value;
}
async function runStepsLater(tg, steps) {
  let x = steps.next();
  while (!x.done) x = steps.next(await tsLater(tg, ...x.value));
  return x.value;
}

// 这台电脑在 tailnet 里的地址（每分钟随状态更新）：判断经 Tailscale serve 转进来的浏览器是不是就是这台电脑
let SELF_IPS = new Set();
export const ownTailscaleIps = () => SELF_IPS;
const STATUS = [['status', '--json'], 8000];
function parseStatus(r) {
  if (!r.ok) return null;
  try { return JSON.parse(r.out); } catch { return null; }
}
export const status = tg => parseStatus(ts(tg, ...STATUS));
export const statusLater = async tg => parseStatus(await tsLater(tg, ...STATUS));

// 节点的短名和完整域名
export function names(st) {
  const fqdn = String(st?.Self?.DNSName || '').replace(/\.$/, '');
  return { short: fqdn.split('.')[0] || null, fqdn: fqdn || null, suffix: st?.MagicDNSSuffix || fqdn.split('.').slice(1).join('.') || null };
}

// 这台设备登录的是哪个 tailnet。StableID 不随 tailnet 改名而变；老版本的 Tailscale 没有它时退回名字、再退回 DNS 后缀
export function tailnetOf(st) {
  const c = st?.CurrentTailnet || {};
  return { id: c.StableID || null, name: c.Name || null, suffix: c.MagicDNSSuffix || st?.MagicDNSSuffix || null };
}
export function sameTailnet(pin, st) {
  if (!pin || !st) return false;
  const t = tailnetOf(st);
  if (pin.id && t.id) return pin.id === t.id;
  if (pin.name && t.name) return pin.name === t.name;
  return Boolean(pin.suffix && pin.suffix === t.suffix);
}
// 确实是另一个 tailnet（StableID 或名字对得上号却不同）。只凭 DNS 后缀、或者读不到这些信息时不算：后缀可以在后台改
export function otherTailnet(pin, st) {
  if (!pin || !st) return false;
  const t = tailnetOf(st);
  if (pin.id && t.id) return pin.id !== t.id;
  return Boolean(pin.name && t.name && pin.name !== t.name);
}
// 两条记下的 tailnet 是不是同一个（页面上确认的和现在的比）
export function samePin(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id) return a.id === b.id;
  if (a.name && b.name) return a.name === b.name;
  return Boolean(a.suffix && a.suffix === b.suffix);
}

// serve 的整份配置。读不到（超时、出错、不是 JSON）返回 null：这时不能当成「没有转发」，否则会盖掉别人的端口
const SERVE_STATUS = [['serve', 'status', '--json'], 8000];
function parseServe(r) {
  if (!r.ok) return null;
  try { const j = JSON.parse(r.out.trim() || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
export const serveConfig = tg => parseServe(ts(tg, ...SERVE_STATUS));
export const serveConfigLater = async tg => parseServe(await tsLater(tg, ...SERVE_STATUS));

// 已有的转发：每个端口一条 { port, target, https, listening }；读不到返回 null。
// 给了 fqdn 就只看这个名字下的网页转发：Tailscale 按「完整名字:端口」找转发，设备改名后旧名字下的转发不再生效
// （那个端口上只剩一个 HTTP/HTTPS 监听、没有这个名字的网页转发，就不算被占）。原样转发的 TCP 端口算被占。
// listening：这个端口上真的开着对应的监听（只剩网页转发、没有监听的打不开）。funnel：这个转发开着 Funnel（公网能进来）。
// 前台跑着的 tailscale serve（没加 --bg）占着的端口也算被占：后台转发加不上去
export function serveEntries(tg, fqdn = null, conf = serveConfig(tg)) {
  if (!conf) return null;
  const want = fqdn ? String(fqdn).toLowerCase().replace(/\.$/, '') : null;
  const tcp = conf.TCP || {}, out = [], seen = new Set();
  for (const fg of Object.values(conf.Foreground || {})) for (const p of Object.keys(fg?.TCP || {})) {
    const port = Number(p);
    if (port && !seen.has(port)) { seen.add(port); out.push({ port, target: '(foreground)', https: false, listening: true, funnel: false }); }
  }
  for (const [hostPort, web] of Object.entries(conf.Web || {})) {
    const i = hostPort.lastIndexOf(':'), host = hostPort.slice(0, i).toLowerCase(), port = Number(hostPort.slice(i + 1));
    if (!port || seen.has(port) || (want && host !== want)) continue;
    seen.add(port);
    const l = tcp[port];
    out.push({ port, target: web?.Handlers?.['/']?.Proxy || '(other)', https: Boolean(l?.HTTPS), listening: Boolean(l?.HTTP || l?.HTTPS), funnel: conf.AllowFunnel?.[hostPort] === true });
  }
  for (const [p, h] of Object.entries(tcp)) {
    const port = Number(p);
    if (!seen.has(port) && !h?.HTTP && !h?.HTTPS) { seen.add(port); out.push({ port, target: h?.TCPForward ? `tcp://${h.TCPForward}` : '(tcp)', https: false, listening: true, funnel: false }); }
  }
  return out;
}
// { 端口号: 目标 }（只看 HTTP 根路径）；读不到返回 null
export function serveMap(tg, fqdn = null) { const e = serveEntries(tg, fqdn); return e && Object.fromEntries(e.map(x => [x.port, x.target])); }

// 加、关一个转发的命令。
// 关只关根路径「/」这一条：不带 --set-path 时 Tailscale 会把这个端口下所有路径（可能是别的服务挂的）一起删掉。
// HTTPS 转发要 tailnet 在后台开了 HTTPS 才行；第一次访问时 tailscaled 自己去申请证书
const forward = (kind, publicPort, localPort) => [['serve', '--bg', `--${kind}=${publicPort}`, `http://127.0.0.1:${localPort}`]];
const unforward = (kind, publicPort) => [['serve', `--${kind}=${publicPort}`, '--set-path=/', 'off']];
const forwardTcp = p => [['serve', '--bg', `--tcp=${p}`, `tcp://127.0.0.1:${p}`]];
export const serve = (tg, publicPort, localPort) => ts(tg, ...forward('http', publicPort, localPort));
export const serveOff = (tg, publicPort) => ts(tg, ...unforward('http', publicPort));
export const serveHttps = (tg, publicPort, localPort) => ts(tg, ...forward('https', publicPort, localPort));
export const serveHttpsOff = (tg, publicPort) => ts(tg, ...unforward('https', publicPort));

// 关掉指向这一套本机端口的转发（HTTP 和 HTTPS），别的服务的转发不碰；读不到状态或配置就什么都不动。
// 关完再读一遍核对。返回 { ok, ports }：ports 是确实关掉的；ok=false 说明没能检查，或者还有没关掉的
export function releaseForwards(tg, localPorts) {
  const st = status(tg);
  if (st?.BackendState !== 'Running') return { ok: false, ports: [] };
  const fqdn = names(st).fqdn, entries = serveEntries(tg, fqdn);
  if (!entries) return { ok: false, ports: [] };
  const ours = new Set(localPorts.map(p => `http://127.0.0.1:${p}`)), had = entries.filter(e => ours.has(e.target));
  if (!had.length) return { ok: true, ports: [] };
  for (const e of had) (e.https ? serveHttpsOff : serveOff)(tg, e.port);
  const after = serveEntries(tg, fqdn), left = after ? new Set(after.filter(e => ours.has(e.target)).map(e => e.port)) : null;
  return { ok: Boolean(left) && left.size === 0, ports: left ? had.map(e => e.port).filter(p => !left.has(p)) : [] };
}

// HTTPS 用哪个端口：443 没被别的服务占就用 443，占了换一个没人用的（8443、10000 留给公开分享）
export const HTTPS_PORTS = [443, 4443, 5443, 6443, 7443, 9443];
export const SHARING_PORTS = [8443, 10000];
export function pickHttpsPort(entries, { local, prefer = null, avoid = [] }) {
  const want = `http://127.0.0.1:${local}`;
  const free = p => !avoid.includes(p) && !SHARING_PORTS.includes(p) && !entries.some(e => e.port === p && e.target !== want);
  return [prefer, ...HTTPS_PORTS].find(p => Number.isInteger(p) && p > 0 && p < 65536 && free(p)) || null;
}
// 这台电脑的 Tailscale 上用哪两个公开端口：HTTP publicPort（默认 80，被别的服务占了就用工作台自己的端口号）和 HTTPS（见上）。
// 安装程序和首页的说明都用它，对话框里写的新地址和装出来的一致
export function choosePorts(entries, { port, contentPort, httpsContentPort, publicPort = 80, httpsPort = 443 }) {
  const ours = `http://127.0.0.1:${port}`, list = entries || [];
  let pub = Number(publicPort || 80);
  if (list.some(e => e.port === pub && !(e.target === ours && !e.https))) pub = port;
  const hp = (entries && pickHttpsPort(list, { local: port, prefer: Number(httpsPort || 443), avoid: [pub, contentPort, httpsContentPort] })) || Number(httpsPort || 443);
  return { pub, hp };
}

// 原样转发 TCP（独立节点上转发屏幕共享 5900、SSH 22：重启后还没人登录时，也能从 tailnet 连进来登录这台机器）
export const serveTcp = (tg, p) => ts(tg, ...forwardTcp(p));
export function serveTcpOff(tg, p) { return ts(tg, ['serve', `--tcp=${p}`, 'off']); }
export const nodeTarget = () => ({ cli: NODE_BIN.cli, socket: NODE_SOCKET });

export function up(tg, hostname) {
  return ts(tg, ['up', `--hostname=${hostname}`, '--accept-dns=false', '--timeout=10s'], 20_000);
}

// 看一次 tailnet 上的转发（server 进程里每分钟一次）：
//   HTTP publicPort（默认 80）→ 工作台、内容端口 → 内容端口：没开 HTTPS 时就用它们，开了以后 HTTP 只用来跳到 HTTPS。
//   tailnet 开了 HTTPS 证书：httpsPort（默认 443）→ 工作台、httpsContentPort → 内容端口，都好了把 HTTPS 网址报给 server。
// 设备在 tailnet 里的名字也在这里报：被占用时 Tailscale 会自动改名（foliopier-1），用户也可能在后台改名。
// owned：独立设备整台都是我们的，转发被改掉了就改回来。这台电脑自己的 Tailscale 上：别的服务在用的端口一律不碰，
// 而且只在安装时记下的那个 tailnet 里转发——电脑切到别的账号、别的 tailnet 时什么都不做，免得把工作台开给别人。
// 读不到 serve 配置时也什么都不改。dyn() 每次现读配置：换了访问方式或端口（安装程序正在改），旧进程就不再动转发。
// 0.4.3 及以前装的没记 tailnet：这个 tailnet 里、这台设备现在的名字下已经有指向本机这套端口的转发（那就是当初装进去的），
// 就认它并记下（onTailnet）；没有就什么都不做，等用户再跑一次 setup install。
// tailnetTick 等每条命令返回（安装程序用）；tailnetTickLater 在后台等，服务照常回应页面
export const tailnetTick = opts => runSteps(opts.tg, tailnetSteps(opts));
export const tailnetTickLater = opts => runStepsLater(opts.tg, tailnetSteps(opts));
function* tailnetSteps({ owned = false, port, contentPort, httpsContentPort, authFile = null, dyn = () => ({}),
  log = () => {}, onHttps = () => {}, onName = () => {}, onHttpsPort = () => {}, onTailnet = () => {}, onState = () => {}, warned = new Set() }) {
  const d = { active: true, tailnet: null, publicPort: 80, httpsPort: 443, tcp: [], ...dyn() };
  if (!d.active) return;
  const once = (key, msg) => { if (!warned.has(key)) { warned.add(key); log(msg); } };
  const st = parseStatus(yield STATUS);
  if (!st) return onState({ state: 'unreachable' });
  if (st.BackendState !== 'Running') {
    if (authFile && st.BackendState === 'NeedsLogin' && st.AuthURL) { try { fs.writeFileSync(authFile, st.AuthURL); } catch {} }
    return onState({ state: st.BackendState === 'NeedsLogin' ? 'logged-out' : 'stopped' });
  }
  if (authFile) fs.rmSync(authFile, { force: true });
  SELF_IPS = new Set((st.Self?.TailscaleIPs || []).map(ip => String(ip).toLowerCase()));
  const { short, fqdn } = names(st);
  // 登录的是别的 tailnet：先报上去（服务马上不再认 tailnet 的名字），再去读转发、关转发，这几步要等命令
  const away = !owned && Boolean(d.tailnet) && !sameTailnet(d.tailnet, st);
  if (away) onState({ state: 'other-tailnet', name: short, fqdn });
  const entries = serveEntries(null, fqdn, parseServe(yield SERVE_STATUS));
  if (!entries && away) return;
  if (!entries) { once('serve-status', 'tailscale serve status could not be read; forwards left as they are'); return onState({ state: 'unreadable' }); }
  warned.delete('serve-status');
  if (!owned && !sameTailnet(d.tailnet, st)) {
    const mine = new Set([port, contentPort].map(p => `http://127.0.0.1:${p}`)), left = entries.filter(e => mine.has(e.target));
    // 确实是另一个 tailnet、里面还有指向这一套端口的转发：那是以前留下的（Tailscale 按账号分别保存转发，切回旧账号会原样恢复），关掉
    if (otherTailnet(d.tailnet, st)) for (const e of left) {
      const r = yield unforward(e.https ? 'https' : 'http', e.port);
      log(`tailscale serve :${e.port} in a tailnet FolioPier AI is not set up for: ${r.ok ? 'turned off' : r.out}`);
    }
    if (d.tailnet || !left.length) {
      once(`tailnet ${JSON.stringify(tailnetOf(st))}`, d.tailnet ? 'this computer’s Tailscale is logged in to another tailnet than the one FolioPier AI was set up for; nothing is forwarded there'
        : 'FolioPier AI has not been set up for the tailnet this computer’s Tailscale is logged in to; nothing is forwarded there until setup install runs');
      return away ? undefined : onState({ state: 'unpinned', name: short, fqdn });
    }
    onTailnet(tailnetOf(st));
    log(`tailnet recorded: ${tailnetOf(st).suffix || '?'}`);
  }
  if (short) onName(short, fqdn, tailnetOf(st).suffix);
  // 有人给指向工作台的转发开了 Funnel：公网请求会带 Tailscale-Funnel-Request，服务器一律拒绝（这里只提一句，不替用户关）
  const mineAll = new Set([port, contentPort].map(p => `http://127.0.0.1:${p}`));
  for (const e of entries) if (e.funnel && mineAll.has(e.target)) once(`funnel ${e.port}`, `tailscale funnel sends :${e.port} from the internet to FolioPier AI; those requests are refused`);
  // 前面几步等了一会儿，要加转发时再看一眼：这会儿电脑换了 tailnet 就不加
  const stillHere = function* () { return owned || sameTailnet(tailnetOf(st), parseStatus(yield STATUS)); };
  // 'ok'：转发在、监听也在；'busy'：端口被别的服务占着（不碰）；'failed'：命令没成功（下一分钟再试）
  const put = function* (pub, local, https) {
    const want = `http://127.0.0.1:${local}`, e = entries.find(x => x.port === pub);
    if (e && e.target === want && e.https === https && e.listening) return 'ok';
    if (e && e.target !== want && !owned) { once(`${pub} ${e.target}`, `tailscale serve :${pub} is already used by ${e.target}; left alone`); return 'busy'; }
    if (!(yield* stillHere())) return 'failed';
    if (e && e.target === want && e.https !== https) yield unforward(e.https ? 'https' : 'http', pub); // 同一个端口换协议：先关掉旧的
    const r = yield forward(https ? 'https' : 'http', pub, local);
    log(`tailscale serve ${https ? 'https ' : ''}:${pub} -> ${local} ${r.ok ? 'ok' : r.out}`);
    return r.ok ? 'ok' : 'failed';
  };
  yield* put(d.publicPort, port, false);
  yield* put(contentPort, contentPort, false);
  for (const p of d.tcp) if (!entries.some(e => e.port === p && e.target === `tcp://127.0.0.1:${p}`)) { const r = yield forwardTcp(p); log(`tailscale serve tcp :${p} ${r.ok ? 'ok' : r.out}`); }
  const domain = String(st.CertDomains?.[0] || '').toLowerCase().replace(/\.$/, '');
  const base = { state: 'running', name: short, fqdn };
  if (!domain || !httpsContentPort) { onHttps(''); return onState({ ...base, https: 'off' }); }
  let hp = d.httpsPort;
  const atHp = entries.find(e => e.port === hp);
  if (!owned && atHp && atHp.target !== `http://127.0.0.1:${port}`) {
    const alt = pickHttpsPort(entries, { local: port, avoid: [d.publicPort, contentPort, httpsContentPort, ...SHARING_PORTS] });
    if (!alt) { once('https-port', 'no free port for HTTPS on this computer’s Tailscale'); onHttps(''); return onState({ ...base, https: 'busy' }); }
    log(`tailscale serve https :${hp} is used by ${atHp.target}; using :${alt}`);
    hp = alt; onHttpsPort(hp);
  }
  const a = yield* put(hp, port, true), b = yield* put(httpsContentPort, contentPort, true);
  if (a === 'ok' && b === 'ok') { onHttps(`https://${domain}${hp === 443 ? '' : ':' + hp}`); return onState({ ...base, https: 'on' }); }
  if (a === 'busy' || b === 'busy') { onHttps(''); return onState({ ...base, https: 'busy' }); }
  onState({ ...base, https: 'pending' }); // 命令失败：网址先不动，下一分钟再试
}

function watch(target, opts) {
  const warned = new Set();
  let busy = false; // 上一次还没看完（命令很慢）就不再起一次
  const tick = async () => {
    const tg = target();
    if (!tg || busy) return;
    busy = true;
    try { await tailnetTickLater({ ...opts, tg, warned }); }
    catch (e) { (opts.log || console.error)(`tailscale check failed: ${e.message}`); }
    finally { busy = false; }
  };
  setTimeout(tick, 3000).unref();
  setInterval(tick, 60_000).unref();
}
// 独立设备（早先的安装）：登录批准之前把登录链接写进 auth-url.txt（doctor 和页面要用）
export function watchNode(opts) {
  watch(() => (fs.existsSync(NODE_SOCKET) && fs.existsSync(NODE_BIN.cli) ? nodeTarget() : null), { ...opts, owned: true, authFile: path.join(TS_DIR, 'auth-url.txt') });
}
// 这台电脑自己的 Tailscale：登录之后才连得上（macOS 上的应用要有人登录电脑），连上了再补转发
export function watchSystem(opts) {
  watch(() => { const cli = systemCli(); return cli ? { cli } : null; }, { ...opts, owned: false });
}
