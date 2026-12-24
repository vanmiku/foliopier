// 安装、更新后要用户点头的事，放到首页「等你处理」里点一下就做，不用去命令行：
//   codex-trust：Codex 只运行用户信任过的钩子。点「允许」由 mydash 给自己的那几条记上信任（lib/integrate.mjs）
//   boot：开机就启动要管理员权限。点了由 macOS 自己弹出密码框（osascript … with administrator privileges），
//         密码只在系统的框里输，不经过 mydash；框出现在这台 Mac 的屏幕上
//   tailscale-*：tailnet 没开 HTTPS（给后台的链接）；早先用独立设备的搬到这台电脑的 Tailscale；
//         这台电脑的 Tailscale 换了 tailnet 后要不要在新的 tailnet 里用。后两件在后台跑 setup install --access tailscale，
//         结果写进 state/tailscale-setup.json，首页上看
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HOME, readConfig, baseUrl } from './store.mjs';
import * as TS from './tailscale.mjs';
import { runDetached } from './update.mjs';
import { listTokens } from './remote.mjs';
import { codexTrustPending, trustCodexHooks } from './integrate.mjs';
import { SERVICES, DAEMON_DIR } from './service.mjs';
import { nodePath } from './sys.mjs';
import { t } from './i18n.mjs';

const APP = path.join(HOME, 'app');
const BOOT_STATE = path.join(HOME, 'state', 'boot-setup.json');
const LOG = path.join(HOME, 'logs', 'boot-setup.log');

// 开机服务要管理员再做一次：安装程序放在 state/boot/ 里、还没装进系统（或者装着的和它不一样）的，
// 或者系统里还装着、这一套已经不要了的（比如搬到这台电脑的 Tailscale 后，独立设备的开机服务）
// install：有要装进去（或者要换掉）的；leftover：有要拿掉的
export function bootWork() {
  const work = { install: false, leftover: false };
  if (process.platform !== 'darwin' || readConfig().service !== 'launchd-boot') return work;
  const user = os.userInfo().username;
  for (const k of ['server', 'tailscaled']) {
    const label = SERVICES[k].launchd;
    let have = null; try { have = fs.readFileSync(path.join(DAEMON_DIR, `${label}.plist`), 'utf8'); } catch {}
    let want; try { want = fs.readFileSync(path.join(HOME, 'state', 'boot', `${label}.plist`), 'utf8'); }
    catch { if (have !== null && have.match(/<key>UserName<\/key>\s*<string>([^<]*)<\/string>/)?.[1] === user) work.leftover = true; continue; }
    if (have !== want) work.install = true;
  }
  return work;
}
export function bootPending() { const w = bootWork(); return w.install || w.leftover; }
// 首页卡片和弹窗按这件事实际做什么来说：
//   leftover：只剩独立设备留下的开机服务要拿掉；
//   boot：还在用独立设备的，开机就启动、不用登录也连得上（设备是自己的 tailscaled，登录前就在跑）；
//   update：用这台电脑的 Tailscale 或只在本机用的。Tailscale 的 Mac 应用要登录后才连网，开机启动换不来登录前的访问，只说要更新
export function bootKind(w = bootWork(), access = readConfig().access) {
  if (!w.install) return 'leftover';
  return access === 'tailscale-node' ? 'boot' : 'update';
}
const readBoot = () => { try { return JSON.parse(fs.readFileSync(BOOT_STATE, 'utf8')); } catch { return {}; } };
const writeBoot = x => { fs.mkdirSync(path.dirname(BOOT_STATE), { recursive: true }); fs.writeFileSync(BOOT_STATE, JSON.stringify(x, null, 2)); };
function bootRunning(s) { return Boolean(s.running && Date.now() - Date.parse(s.startedAt || 0) < 5 * 60_000); }

export function setupStatus() {
  const b = readBoot(), ts = settleStale();
  const w = bootWork();
  return { codexTrust: codexTrustPending(), boot: { pending: w.install || w.leftover, kind: bootKind(w), running: bootRunning(b), last: b.last || null },
    tailscale: { running: tsRunning(ts) ? ts.running.kind : null, last: ts.last || null, cards: tailscaleCards() } };
}
// 首页「等你处理」里的卡片要不要出现
export function setupCards() {
  const s = setupStatus();
  return { codexTrust: s.codexTrust > 0, boot: s.boot.pending || s.boot.running, tailscale: s.tailscale.cards };
}

// ---------- Tailscale ----------
const CODE = fileURLToPath(new URL('..', import.meta.url));
const TS_STATE = path.join(HOME, 'state', 'tailscale-setup.json');
const TS_LOG = path.join(HOME, 'logs', 'tailscale-setup.log');
export const readTailscaleSetup = () => { try { return JSON.parse(fs.readFileSync(TS_STATE, 'utf8')); } catch { return {}; } };
function writeTailscaleSetup(fn) {
  const next = fn(readTailscaleSetup());
  fs.mkdirSync(path.dirname(TS_STATE), { recursive: true });
  fs.writeFileSync(TS_STATE, JSON.stringify(next, null, 2));
  return next;
}
// 后台那次安装还在不在跑：它一开始就写下自己的 pid，看这个进程还在不在；pid 还没写下的，起步两分钟内算在跑。
// 最多算 30 分钟（pid 被别的进程重用也不至于一直卡着）
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function tsRunning(s) {
  const r = s.running; if (!r) return false;
  const age = Date.now() - Date.parse(r.startedAt || 0);
  if (!(age < 30 * 60_000)) return false;
  return Number.isInteger(r.pid) ? alive(r.pid) : age < 2 * 60_000;
}
// 记着在跑、其实已经不在了（进程没写结果就没了，或者根本没起来）：当成失败，首页给出结果卡片
function settleStale() {
  const s = readTailscaleSetup();
  if (!s.running || tsRunning(s)) return s;
  return writeTailscaleSetup(x => (x.running?.job !== s.running.job ? x : { ...x, running: null,
    last: { ok: false, kind: s.running.kind, at: new Date().toISOString(), seen: false, url: null, human: [],
      error: t('The setup stopped before it finished. Nothing more was changed; see {log}.', { log: TS_LOG.replace(os.homedir(), '~') }) } }));
}
// 服务每分钟看到的 tailnet 状态（server.mjs 交进来；别的进程里是 null）
let tailnetInfo = () => null;
export function setTailnetInfo(fn) { tailnetInfo = fn; }
const TS_KINDS = ['migrate', 'tailnet'];

export function tailscaleCards() {
  const c = readConfig(), info = tailnetInfo(), s = settleStale(), out = [];
  if (s.last && !s.last.seen) out.push('tailscale-result');
  else if (tsRunning(s)) out.push('tailscale-running');
  else {
    if (c.access === 'tailscale-node' && !(Date.parse(s.snoozedUntil || 0) > Date.now())) out.push('tailscale-migrate');
    if (c.access === 'tailscale' && ['other-tailnet', 'unpinned'].includes(info?.state)) out.push('tailscale-tailnet');
  }
  if ((c.access === 'tailscale' || c.access === 'tailscale-node') && info?.https === 'off') out.push('tailscale-https');
  return out;
}

// 对话框要说清楚的：现在的地址、之后的地址（端口和安装程序选的一样）、要用户做的事；blocker 是做不了的原因。
// pin 是对话框里说的这个 tailnet：页面确认时原样交回来，安装前核对，中途换了账号就不做
export async function tailscalePlan() {
  const c = readConfig();
  const cli = TS.systemCli(), st = cli ? await TS.statusLater({ cli }) : null, nm = TS.names(st);
  const running = st?.BackendState === 'Running', https = Boolean(st?.CertDomains?.length);
  let node = null, blocker = running ? null : cli ? 'logged-out' : 'not-installed';
  if (c.access === 'tailscale-node') {
    const ns = TS.nodeReachable() ? await TS.statusLater(TS.nodeTarget()) : null;
    node = TS.names(ns).short || (c.tailnetNames || [])[0] || c.hostname || 'foliopier';
    if (!blocker && !ns && TS.nodeHasState()) blocker = 'node-unreachable';
    if (!blocker && TS.nodeElsewhere(ns, st)) blocker = 'other-tailnet';
  }
  let next = null;
  if (running) {
    const port = Number(c.port || 4870), contentPort = Number(c.contentPort || port + 1);
    const { pub, hp } = TS.choosePorts(TS.serveEntries({ cli }, nm.fqdn, await TS.serveConfigLater({ cli })), { port, contentPort, httpsContentPort: Number(c.httpsContentPort || contentPort + 1),
      publicPort: c.publicPort || 80, httpsPort: c.httpsPort || 443 });
    next = https ? `https://${nm.fqdn}${hp === 443 ? '' : ':' + hp}/` : `http://${nm.short}${pub === 80 ? '' : ':' + pub}/`;
  }
  return { access: c.access, current: baseUrl(c) + '/', next, pin: running ? TS.tailnetOf(st) : null,
    name: nm.short, tailnet: TS.tailnetOf(st).suffix || null, https, node, blocker,
    mac: process.platform === 'darwin', sharing: Boolean(c.sharing?.enabled), remoteClients: listTokens().length };
}

// 在后台跑 setup install --access tailscale（它会重启服务，所以和服务脱开）。kind：migrate（从独立设备搬过来）、tailnet（在现在的 tailnet 里用）。
// expect.tailnet：用户在对话框里看到并确认的 tailnet（plan.pin），和现在登录的不一样就不做，安装程序动手前再核对一次；
// expect.nodeRemoved：独立设备没响应、用户确认已经在后台删掉了它
let startingTailscale = false; // 问 Tailscale 的这会儿又点了一次：第二次不做
export async function startTailscaleSetup(kind, expect = {}) {
  if (startingTailscale) return { ok: false, error: 'running' };
  startingTailscale = true;
  try { return await beginTailscaleSetup(kind, expect); }
  finally { startingTailscale = false; }
}
async function beginTailscaleSetup(kind, expect) {
  if (!TS_KINDS.includes(kind)) return { ok: false, error: 'kind' };
  const c = readConfig();
  if (kind === 'migrate' ? c.access !== 'tailscale-node' : !(c.access === 'tailscale' && ['other-tailnet', 'unpinned'].includes(tailnetInfo()?.state))) return { ok: false, error: 'nothing to do' };
  if (tsRunning(settleStale())) return { ok: false, error: 'running' };
  const plan = await tailscalePlan();
  if (plan.blocker && !(plan.blocker === 'node-unreachable' && expect.nodeRemoved === true)) return { ok: false, error: plan.blocker, plan };
  const want = expect.tailnet && typeof expect.tailnet === 'object' ? { id: expect.tailnet.id || null, name: expect.tailnet.name || null, suffix: expect.tailnet.suffix || null } : null;
  if (!TS.samePin(want, plan.pin)) return { ok: false, error: 'tailnet-changed', plan };
  const at = new Date().toISOString(), job = crypto.randomUUID();
  writeTailscaleSetup(s => ({ ...s, running: { kind, startedAt: at, job }, last: null }));
  const fail = msg => finishTailscaleSetup(kind, { ok: false, error: msg }, job);
  try {
    fs.mkdirSync(path.dirname(TS_LOG), { recursive: true });
    fs.appendFileSync(TS_LOG, `${at} setup install --access tailscale (${kind}, job ${job})\n`);
    runDetached([path.join(CODE, 'bin', 'mydash.mjs'), 'setup', 'install', '--access', 'tailscale', '--json', '--from-page', kind, '--job', job,
      '--expect-tailnet', JSON.stringify(want), ...(plan.blocker === 'node-unreachable' ? ['--node-removed'] : [])], TS_LOG,
    { cfg: c, unit: 'tailscale', onFail: e => fail(t('The setup could not be started ({err}). Nothing was changed.', { err: e })) });
  } catch (e) {
    fail(t('The setup could not be started ({err}). Nothing was changed.', { err: e.message }));
    return { ok: false, error: e.message };
  }
  return { ok: true, plan };
}
// setup install --from-page 一开始记下自己的 pid（首页靠它知道还在不在跑）；不是这一次的就不记
export function claimTailscaleSetup(job) {
  writeTailscaleSetup(s => (job && s.running?.job === job ? { ...s, running: { ...s.running, pid: process.pid } } : s));
}
// setup install --from-page 跑完写结果（首页的结果卡片看它）。只写给自己这一次：已经被当成失败、或者又起了一次的，不覆盖
export function finishTailscaleSetup(kind, r, job) {
  if (!TS_KINDS.includes(kind)) return;
  const failed = (r.steps || []).filter(x => !x.ok).map(x => `${x.id}: ${x.detail}`).join('; ');
  writeTailscaleSetup(s => (!job || s.running?.job !== job ? s : { ...s, running: null, last: { ok: Boolean(r.ok), kind, at: new Date().toISOString(), seen: false, url: r.url || null,
    error: r.ok ? null : r.error || failed || 'failed',
    human: (r.human || []).filter(h => !h.agent).map(h => ({ id: h.id, message: h.message, ...(h.url ? { url: h.url } : {}), ...(h.command ? { command: h.command } : {}) })) } }));
}
export function tailscaleSeen() { writeTailscaleSetup(s => ({ ...s, last: s.last ? { ...s.last, seen: true } : null })); return { ok: true }; }
export function tailscaleLater(days = 14) { writeTailscaleSetup(s => ({ ...s, snoozedUntil: new Date(Date.now() + days * 86400_000).toISOString() })); return { ok: true }; }

export function allowCodexHooks() { return trustCodexHooks(); }

export function bootOutcome(err, text) {
  const canceled = Boolean(err && /-128\b|-60006\b|cancel/i.test(text));
  const code = !err ? null : canceled ? 'canceled' : /-60007\b/.test(text) ? 'interaction-unavailable'
    : /-60005\b/.test(text) ? 'denied' : err.killed ? 'timeout' : 'failed';
  return { ok: !err, canceled, code, error: err ? text.slice(-300) : null, at: new Date().toISOString() };
}

// A one-shot LaunchAgent owns the GUI/audit session; detaching a process from a
// system daemon alone does not make macOS authorization UI available (-60007).
export function bootAgent({ uid, script, node = nodePath() }) {
  if (!Number.isInteger(uid) || uid <= 0) throw new Error('A logged-in user is required.');
  const label = `${SERVICES.server.launchd}.boot-setup`;
  const runner = `const{execFile}=require("child_process"),fs=require("fs");const[state,log,script]=process.argv.slice(1);
execFile("/usr/bin/osascript",["-e",script],{timeout:300000},(err,out,errOut)=>{
  const text=String(errOut||out||"").trim();fs.appendFileSync(log,new Date().toISOString()+" "+(err?"failed: ":"ok: ")+text+"\\n");
  fs.writeFileSync(state,JSON.stringify({running:false,last:(${bootOutcome.toString()})(err,text)},null,2));});`;
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const args = [node, '-e', runner, BOOT_STATE, LOG, script];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${esc(label)}</string>
<key>ProgramArguments</key><array>${args.map(a => `<string>${esc(a)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${esc(HOME)}</string>
<key>EnvironmentVariables</key><dict><key>MYDASH_HOME</key><string>${esc(HOME)}</string><key>HOME</key><string>${esc(os.userInfo().homedir)}</string></dict>
<key>RunAtLoad</key><true/><key>LimitLoadToSessionType</key><string>Aqua</string>
<key>ProcessType</key><string>Interactive</string></dict></plist>\n`;
  return { label, domain: `gui/${uid}`, xml };
}

// Launch in the existing GUI session, without changing user identity or storing
// credentials. The separate agent survives the server restart it authorizes.
export function startBootSetup() {
  if (!bootPending()) return { ok: false, error: 'nothing to do' };
  if (bootRunning(readBoot())) return { ok: false, error: 'running' };
  const uid = process.getuid();
  try {
    if (fs.statSync('/dev/console').uid !== uid) return { ok: false, error: 'interaction-unavailable' };
    execFileSync('/bin/launchctl', ['print', `gui/${uid}`], { stdio: 'ignore', timeout: 3000 });
  } catch { return { ok: false, error: 'interaction-unavailable' }; }
  const user = os.userInfo().username;
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const cmd = `/usr/bin/env SUDO_USER=${q(user)} MYDASH_HOME=${q(HOME)} ${q(nodePath())} ${q(path.join(APP, 'bin', 'mydash.mjs'))} service boot`;
  const as = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const script = `do shell script ${as(cmd)} with prompt ${as(t('FolioPier AI wants to start at boot, before anyone logs in.'))} with administrator privileges`;
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const plan = bootAgent({ uid, script });
  const plist = path.join(HOME, 'state', 'boot-setup-agent.plist');
  fs.writeFileSync(plist, plan.xml, { mode: 0o600 });
  writeBoot({ ...readBoot(), running: true, startedAt: new Date().toISOString() });
  try {
    try { execFileSync('/bin/launchctl', ['bootout', `${plan.domain}/${plan.label}`], { stdio: 'ignore', timeout: 3000 }); } catch {}
    execFileSync('/bin/launchctl', ['bootstrap', plan.domain, plist], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
  } catch (e) {
    writeBoot({ running: false, last: { ...bootOutcome(e, String(e.stderr || e.message)), code: 'interaction-unavailable' } });
    return { ok: false, error: 'interaction-unavailable' };
  }
  return { ok: true };
}
