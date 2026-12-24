import { rememberNames } from './own-links.mjs';
import { BRAND_NAME } from './brand.mjs';
import { writeCliShims, removeCliShims } from './cli-shims.mjs';
// mydash setup check / install / uninstall，以及 mydash update。
// 设计给 agent 用：每一步可重复运行；--json 输出结构化结果；需要用户本人做的步骤放在 human 里，agent 照着请用户去做。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME, DATA_DIR, CONFIG_PATH, INSTALL_ID, readConfig, updateConfig, readMeta } from './store.mjs';
import { environment, allRequiredOk, printChecks, systemTimezone, DEFAULT_BIN_DIR, binDirOnPath, pathFix } from './checks.mjs';
import { serviceManager, installService, removeService, serviceInstalled, SERVICES } from './service.mjs';
import * as TS from './tailscale.mjs';
import { integrate, refresh as refreshIntegration, status as integrationStatus, APP } from './integrate.mjs';
import { findSoffice, MAC_OFFICE_FONTS, macOfficeFontsDir, macOfficeFontsReady, validOfficeFont } from './office.mjs';
import { publish } from './publish.mjs';
import { t, setLang, normLang, lang } from './i18n.mjs';
import { accessCode, resetAccess, prettyCode, lanUrls, loginUrl, qrAscii, deviceCount } from './lan.mjs';
import { remoteGet } from './remote.mjs';
import { sendPush, sendTo, notifyConfig, notifySettings, withChannel, withChannels, badField, maskValue, CHANNELS, CHANNEL_TYPES } from './notify.mjs';
import { which, nodePath, IS_WIN } from './sys.mjs';
import { installedVersion, latestTag, cmpVer, releaseUrl, planMove, toolEnv, readUpdate, writeUpdate } from './update.mjs';
import { ensureDependencies } from './dependencies.mjs';
import {removeClaudeAuthBroker} from './claude-auth.mjs';
import { integratableAgents } from './agents.mjs';

export const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sh = (cmd, args, opts = {}) => { try { return { ok: true, out: execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, ...opts }).toString() }; } catch (e) { return { ok: false, out: String(e.stderr || e.stdout || e.message).trim() }; } };
// Windows 上 npm 是 npm.cmd，Node 20 起执行 .cmd 必须经过 shell
const npm = (args, opts) => (IS_WIN ? sh('npm.cmd', args, { ...opts, shell: true }) : sh('npm', args, opts));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tilde = p => String(p).replace(os.homedir(), '~');
const ACCESS = ['local', 'tailscale', 'tailscale-node'];

async function waitHealthy(port, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(800), headers: { Host: `127.0.0.1:${port}` } }); if (r.ok && r.headers.get('x-mydash-id') === INSTALL_ID) return true; } catch {}
    await sleep(300);
  }
  return false;
}

function writeConfig(cfg) {
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = CONFIG_PATH + '.tmp';
  // 可能存着推送的密码和密钥：只给自己读
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_PATH);
}

// 代码复制到 ~/.mydash/app：服务从这里运行（macOS 不让开机自启的后台进程读 ~/Documents）
function copyApp() {
  if (path.resolve(SRC) === path.resolve(APP)) return 'in-place';
  const skip = new Set(['.git', 'test', 'local', '.DS_Store', '.restart']);
  if (which('rsync')) {
    const ex = [...skip, 'node_modules'].flatMap(x => ['--exclude', x]);
    fs.mkdirSync(APP, { recursive: true });
    const a = sh('rsync', ['-a', '--delete', ...ex, `${SRC}/`, `${APP}/`]);
    const b = sh('rsync', ['-a', '--delete', `${SRC}/node_modules/`, `${APP}/node_modules/`]);
    if (!a.ok || !b.ok) throw new Error(a.out || b.out);
    return 'rsync';
  }
  fs.rmSync(APP, { recursive: true, force: true });
  fs.cpSync(SRC, APP, { recursive: true, filter: src => !skip.has(path.basename(src)) });
  return 'copy';
}

function writeShim(binDir, node) {
  return writeCliShims({ binDir, node, home: HOME, entry: path.join(APP, 'bin', 'mydash.mjs') });
}

// macOS：给后台转换准备一份去掉隔离属性的 LibreOffice 克隆（原版在后台调用会卡在首次启动检查），并放进 Noto 中文字体
async function prepareOffice() {
  if (process.platform !== 'darwin') return findSoffice() ? 'system' : null;
  const appSrc = '/Applications/LibreOffice.app'; if (!fs.existsSync(appSrc)) return null;
  const ver = p => sh('defaults', ['read', path.join(p, 'Contents', 'Info.plist'), 'CFBundleShortVersionString']).out.trim();
  const dst = path.join(HOME, 'lo', 'LibreOffice.app');
  if (!fs.existsSync(dst) || ver(appSrc) !== ver(dst)) {
    fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.rmSync(dst, { recursive: true, force: true });
    const r = sh('cp', ['-cR', appSrc, path.dirname(dst) + '/'], { timeout: 600_000 });
    if (!r.ok) sh('cp', ['-R', appSrc, path.dirname(dst) + '/'], { timeout: 600_000 });
    sh('xattr', ['-cr', dst], { timeout: 300_000 });
  }
  const fontsDir = path.join(HOME, 'fonts'); fs.mkdirSync(fontsDir, { recursive: true });
  const soffice = path.join(dst, 'Contents', 'MacOS', 'soffice');
  const loFonts = macOfficeFontsDir(soffice);
  try { fs.mkdirSync(loFonts, { recursive: true }); } catch { return 'clone'; }
  await Promise.all(MAC_OFFICE_FONTS.map(async f => {
    const name = path.basename(f);
    const local = path.join(fontsDir, name);
    const target = path.join(loFonts, name);
    if (validOfficeFont(target)) return;
    let stage;
    try {
      stage = fs.mkdtempSync(path.join(fontsDir, '.noto-'));
      const download = path.join(stage, name);
      if (!validOfficeFont(local)) {
        const r = await fetch(`https://github.com/notofonts/noto-cjk/raw/main/${f}`, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) return;
        fs.writeFileSync(download, Buffer.from(await r.arrayBuffer()));
        if (!validOfficeFont(download)) return;
        fs.renameSync(download, local);
      }
      fs.copyFileSync(local, download);
      fs.renameSync(download, target);
    } catch { /* doctor reports missing fonts; Word can still use its text preview */ }
    finally { if (stage) fs.rmSync(stage, { recursive: true, force: true }); }
  }));
  return macOfficeFontsReady(soffice) ? 'clone with Chinese fonts' : 'clone';
}

function buildPdfPages() {
  if (process.platform !== 'darwin' || !which('swiftc')) return null;
  const out = path.join(HOME, 'bin', 'pdfpages'); const src = path.join(APP, 'lib', 'pdfpages.swift');
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return 'ok';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return sh('swiftc', ['-O', '-o', out, src], { timeout: 300_000 }).ok ? 'built' : 'failed';
}

// 独立节点的 tailscale / tailscaled：macOS 用 go 现编，Linux 下载官方静态包
// 源码目录和它的远端（检查新版本用远端地址，不用读源码目录：macOS 上后台服务读不了 ~/Documents），
// 以及装的时候的 PATH（服务里的 PATH 很短，从网页更新时要靠它找到 git 和 npm）
function sourceInfo(prev) {
  if (!fs.existsSync(path.join(SRC, '.git'))) return { source: prev.source, sourceRemote: prev.sourceRemote, toolPath: prev.toolPath };
  const remote = sh('git', ['-C', SRC, 'remote', 'get-url', 'origin']);
  return { source: SRC, sourceRemote: remote.ok ? remote.out.trim() : prev.sourceRemote, toolPath: process.env.PATH || prev.toolPath };
}

async function ensureNodeBinaries() {
  if (fs.existsSync(TS.NODE_BIN.cli) && fs.existsSync(TS.NODE_BIN.daemon)) return { ok: true };
  fs.mkdirSync(path.dirname(TS.NODE_BIN.cli), { recursive: true });
  if (process.platform === 'darwin') {
    if (!which('go')) return { ok: false, error: t('Go is needed to build the dedicated Tailscale node: brew install go') };
    const r = sh('go', ['install', `tailscale.com/cmd/tailscale@v${TS.TS_VERSION}`, `tailscale.com/cmd/tailscaled@v${TS.TS_VERSION}`],
      { cwd: os.homedir(), env: { ...process.env, GOBIN: path.dirname(TS.NODE_BIN.cli), GOTOOLCHAIN: 'auto' }, timeout: 1_200_000 });
    return r.ok ? { ok: true } : { ok: false, error: r.out.slice(-600) };
  }
  const arch = { x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386' }[process.arch];
  const url = `https://pkgs.tailscale.com/stable/tailscale_${TS.TS_VERSION}_${arch}.tgz`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-ts-'));
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) return { ok: false, error: `${url}: HTTP ${res.status}` };
    fs.writeFileSync(path.join(tmp, 'ts.tgz'), Buffer.from(await res.arrayBuffer()));
    const x = sh('tar', ['xzf', path.join(tmp, 'ts.tgz'), '-C', tmp]);
    if (!x.ok) return { ok: false, error: x.out };
    const dir = fs.readdirSync(tmp).find(d => d.startsWith('tailscale_'));
    for (const b of ['tailscale', 'tailscaled']) { fs.copyFileSync(path.join(tmp, dir, b), path.join(path.dirname(TS.NODE_BIN.cli), b)); fs.chmodSync(path.join(path.dirname(TS.NODE_BIN.cli), b), 0o755); }
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// --service 写错了要报错，不能悄悄变成普通后台进程（重启后不会自己起来）
const SERVICE_KINDS = { darwin: ['launchd', 'launchd-boot', 'none'], linux: ['systemd', 'none'], win32: ['startup', 'none'] };
function checkService(s) {
  const ok = SERVICE_KINDS[process.platform] || ['none'];
  if (!ok.includes(s)) throw new Error(t('--service must be one of: {list}', { list: ok.join(', ') }));
  return s;
}

function optsFrom(opts, prev, env) {
  const access = opts.access || prev.access || env.recommend.access;
  if (!ACCESS.includes(access)) throw new Error(t('--access must be one of: {list}', { list: ACCESS.join(', ') }));
  if (IS_WIN && access === 'tailscale-node') throw new Error(t('--access tailscale-node is not available on Windows; use --access tailscale'));
  // FolioPier AI 自己的独立 Tailscale 设备只留给早先就这么装的（它们自己决定什么时候迁移）；新装一律用这台电脑的 Tailscale
  if (access === 'tailscale-node' && prev.access !== 'tailscale-node') throw new Error(t('--access tailscale-node is no longer offered: FolioPier AI uses this computer’s own Tailscale (--access tailscale).'));
  const timezone = opts.timezone ?? prev.timezone ?? systemTimezone();
  try { new Intl.DateTimeFormat('en', { timeZone: timezone || undefined }); } catch { throw new Error(t('Unknown timezone: {tz}', { tz: timezone })); }
  const port = Number(opts.port || prev.port || 4870);
  const contentPort = Number(opts['content-port'] || prev.contentPort || port + 1);
  return {
    access, timezone, port, contentPort,
    lang: normLang(opts.lang || prev.lang || env.recommend.lang),
    hostname: String(opts.hostname || prev.hostname || 'foliopier').toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    office: opts.office || prev.office || 'auto',
    binDir: path.resolve(String(opts['bin-dir'] || prev.binDir || DEFAULT_BIN_DIR).replace(/^~(?=\/)/, os.homedir())),
    service: checkService(opts.service || prev.service || serviceManager()),
    lan: opts.lan ? ['on', 'yes', 'true', '1'].includes(String(opts.lan).toLowerCase()) : prev.lan === true,
  };
}

// 只装命令行（--remote <网址> --token <令牌>）：这台机器上的 agent 发布时传到别的机器的 mydash，本机不跑服务
async function installClient(opts) {
  const prev = readConfig();
  const url = String(opts.remote).replace(/\/+$/, ''); const token = String(opts.token || prev.remote?.token || '');
  const steps = []; const human = []; const step = (id, ok, detail) => steps.push({ id, ok, detail });
  if (!/^https?:\/\//.test(url) || !token) return { ok: false, error: t('Usage: ./setup.sh install --remote <url> --token <token>'), steps, human, next: [] };
  let ping = null, err = '';
  try { ping = await remoteGet({ url, token }, '/api/remote/ping'); } catch (e) { err = e.message; }
  step('remote', Boolean(ping), ping ? `${url} · ${ping.host}` : t('Could not connect to {url}: {err}', { url, err }));
  if (!ping) return { ok: false, url, steps, human, next: [] };
  const lang = normLang(opts.lang || prev.lang || guessLangSafe()); setLang(lang);
  const binDir = path.resolve(String(opts['bin-dir'] || prev.binDir || DEFAULT_BIN_DIR).replace(/^~(?=\/)/, os.homedir()));
  step('copy', true, `${tilde(SRC)} → ${tilde(APP)} (${copyApp()})`);
  const shim = writeShim(binDir, nodePath());
  step('cli', true, tilde(shim) + (binDirOnPath(binDir) ? '' : ' · ' + t('not on PATH yet')));
  if (!binDirOnPath(binDir)) human.push({ id: 'path', agent: true, message: pathFix(binDir) });
  writeConfig({ ...prev, lang, binDir, client: true, remote: { url, token }, ...(opts.machine ? { machine: String(opts.machine).slice(0, 40) } : {}), ...sourceInfo(prev), installedVersion: JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version });
  step('config', true, tilde(CONFIG_PATH));
  const integ = Object.fromEntries(integratableAgents().map(a => [a, integrationStatus(a)]));
  const next = []; for (const a of integratableAgents()) if (integ[a].present && !integ[a].integrated) next.push(t('Ask the user, then run: foliopier integrate {a} (preview the changes first with --dry-run)', { a }));
  return { ok: true, url: url + '/', client: true, steps, human, next, integrations: integ };
}
const guessLangSafe = () => (/^zh/i.test(process.env.LANG || '') ? 'zh' : 'en');

// 不再用独立设备之前：这台电脑的 Tailscale 要已经登录、和独立设备在同一个 tailnet（手机才打得开），serve 状态读得到。
// 搬到这台电脑的 Tailscale 时，先在这台电脑的 Tailscale 上把转发配好、读回来确认（这时指向还在跑的旧服务），确认了才让独立设备退出登录。
// 独立设备登录过、这会儿却问不到它（没在运行），退不了登录：要用户先在后台删掉它（nodeRemoved），这时把它的登录状态挪开，免得它哪天又自己上线。
// 任何一步不行就返回错误：这次加上的转发撤掉，其余什么都不改
function leaveNode(prev, o, sysCli, sysSt, { nodeRemoved = false, ports = null } = {}) {
  const nodeSt = TS.nodeReachable() ? TS.status(TS.nodeTarget()) : null;
  const name = TS.names(nodeSt).short || (prev.tailnetNames || [])[0] || prev.hostname || 'foliopier';
  const fail = error => ({ ok: false, error });
  let added = [];
  const undo = () => { for (const e of added) (e.https ? TS.serveHttpsOff : TS.serveOff)({ cli: sysCli }, e.port); };
  if (!nodeSt && TS.nodeHasState() && !nodeRemoved) return fail(t('FolioPier AI’s own Tailscale device “{name}” is not responding, so it cannot be logged out. Remove “{name}” in the Tailscale admin console (Machines → … → Remove), then move again and confirm that it is removed (on the command line: setup install --access tailscale --node-removed). Nothing was changed.', { name }));
  if (o.access === 'tailscale') {
    if (sysSt?.BackendState !== 'Running') return fail(sysCli ? t('Tailscale on this computer is not logged in. Log it in to the same tailnet as “{name}”, then try again. Nothing was changed.', { name }) : t('Tailscale is not installed on this computer. Install it from https://tailscale.com/download, log in to the same tailnet as “{name}”, then try again. Nothing was changed.', { name }));
    if (TS.nodeElsewhere(nodeSt, sysSt)) return fail(t('This computer’s Tailscale is logged in to a different tailnet than “{name}”, so devices that open FolioPier AI now could not reach it. Log this computer in to the same tailnet, then try again. Nothing was changed.', { name }));
    const tg = { cli: sysCli }, fqdn = TS.names(sysSt).fqdn, before = TS.serveEntries(tg, fqdn);
    if (!before) return fail(t('tailscale serve status could not be read on this computer. Nothing was changed.'));
    const logs = []; let res = null;
    TS.tailnetTick({ tg, port: o.port, contentPort: o.contentPort, httpsContentPort: ports.httpsCP, log: m => logs.push(m), onState: x => { res = x; },
      dyn: () => ({ tailnet: TS.tailnetOf(sysSt), publicPort: ports.pub, httpsPort: ports.hp }) });
    const after = TS.serveEntries(tg, fqdn) || [];
    const had = new Set(before.map(e => `${e.port} ${e.target} ${e.https}`));
    added = after.filter(e => [o.port, o.contentPort].some(p => e.target === `http://127.0.0.1:${p}`) && !had.has(`${e.port} ${e.target} ${e.https}`));
    const fwd = (pub, local) => after.some(e => e.port === pub && e.target === `http://127.0.0.1:${local}` && !e.https && e.listening);
    if (res?.state !== 'running' || !fwd(ports.pub, o.port) || !fwd(o.contentPort, o.contentPort)) {
      undo();
      const why = logs.filter(l => /^tailscale serve /.test(l)).join('; ') || res?.state || '?';
      return fail(t('FolioPier AI could not forward its ports on this computer’s Tailscale ({err}), so “{name}” was left as it is. Nothing was changed.', { err: why, name }));
    }
  }
  const plainRemove = { id: 'tailscale-node-remove', message: t('FolioPier AI no longer uses its own Tailscale device “{name}”. Ask the user to remove it in the Tailscale admin console (Machines → … → Remove).', { name }) };
  if (!nodeSt) {
    // 问不到的独立设备：用户说已经在后台删掉了。把它的登录状态挪开（不删），它再启动也只是一台没登录的设备
    if (TS.nodeHasState()) {
      const aside = `${TS.NODE_STATE_DIR}.removed-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { fs.renameSync(TS.NODE_STATE_DIR, aside); } catch (e) { undo(); return fail(t('The login state of “{name}” could not be moved aside ({err}). Nothing was changed.', { name, err: e.message })); }
      return { ok: true, step: { id: 'tailscale-node-state', ok: true, detail: tilde(aside) }, human: { id: 'tailscale-node-remove', message: t('FolioPier AI no longer uses its own Tailscale device “{name}”. Its login state was moved to {dir}. If “{name}” is still listed in the Tailscale admin console (Machines), remove it there.', { name, dir: tilde(aside) }) } };
    }
    return { ok: true, human: plainRemove };
  }
  if (nodeSt.BackendState === 'NeedsLogin') return { ok: true, human: plainRemove };
  // 在运行、或者被停下（tailscale down）的：都退出登录，免得它再上线
  const r = sh(TS.NODE_BIN.cli, [`--socket=${TS.NODE_SOCKET}`, 'logout']);
  if (!r.ok) { undo(); return fail(t('FolioPier AI’s own Tailscale device “{name}” could not be logged out ({err}). Nothing was changed.', { name, err: r.out.trim().split('\n').pop() })); }
  return { ok: true, step: { id: 'tailscale-node-logout', ok: true, detail: name }, human: { id: 'tailscale-node-remove', message: t('FolioPier AI no longer uses its own Tailscale device “{name}” and has logged it out. Ask the user to remove it in the Tailscale admin console (Machines → … → Remove). To keep the old address, rename this computer to “{name}” there afterwards; FolioPier AI follows within a minute.', { name }) } };
}

// HTTPS 地址打得开、证书有效、是这台工作台，内容端口的 HTTPS 地址也一样（页面里的 HTML 预览靠它）：
// 最多等 wait 毫秒（第一次要等 Tailscale 申请证书）；名字解析不了就不等
export async function httpsWorks(url, contentUrl, wait = Number(process.env.MYDASH_HTTPS_WAIT_MS || 25_000)) {
  const end = Date.now() + wait;
  const ok = async (u, workbench) => {
    const r = await fetch(u + '/healthz', { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    r.body?.cancel().catch(() => {});
    return r.status === 200 && r.headers.get('x-mydash-id') === INSTALL_ID && (r.headers.get('x-mydash-side') === 'workbench') === workbench;
  };
  for (;;) {
    try { if (await ok(url, true) && await ok(contentUrl, false)) return true; }
    catch (e) { if (/ENOTFOUND|EAI_AGAIN/.test(e.cause?.code || e.code || '')) return false; }
    if (Date.now() + 2000 > end) return false;
    await sleep(2000);
  }
}

export async function install(opts = {}) {
  if (opts.remote) return installClient(opts);
  // 只装了命令行的机器（mydash update 不带 --remote 调到这里）：照样只更新命令行，不装出一整套本地服务
  { const prev = readConfig(); if (prev.client && prev.remote?.url && !opts.access && !opts.port) return installClient({ ...opts, remote: prev.remote.url }); }
  const env = await environment(opts);
  const required = env.checks.filter(c => c.level === 'required' && !c.ok);
  if (required.length) return { ok: false, error: 'requirements', checks: required };
  const prev = readConfig();
  const o = optsFrom(opts, prev, env);
  setLang(o.lang);
  const steps = []; const human = []; let needsBoot = false;
  const step = (id, ok, detail) => steps.push({ id, ok, detail });
  const node = nodePath();
  const sysCli = o.access === 'tailscale' ? TS.systemCli() : null;
  const sysSt = sysCli ? TS.status({ cli: sysCli }) : null;
  // 首页确认的是哪个 tailnet（--expect-tailnet）：这会儿登录的不是它（确认之后换了账号）就什么都不改
  if (opts['expect-tailnet'] !== undefined && o.access === 'tailscale') {
    let want = null; try { want = JSON.parse(opts['expect-tailnet']); } catch {}
    if (!TS.samePin(want, TS.tailnetOf(sysSt))) return { ok: false, error: t('This computer’s Tailscale is no longer logged in to the tailnet you confirmed. Nothing was changed.'), steps: [], human: [], next: [] };
  }
  const httpsCP = Number(prev.httpsContentPort || o.contentPort + 1);
  // 这台电脑的 Tailscale 上用哪两个公开端口（首页对话框里说的新地址也是这么算的）
  const choose = () => TS.choosePorts(TS.serveEntries({ cli: sysCli }, TS.names(sysSt).fqdn), { port: o.port, contentPort: o.contentPort, httpsContentPort: httpsCP,
    publicPort: opts['public-port'] || prev.publicPort || 80, httpsPort: prev.httpsPort || 443 });
  // 从独立设备搬到这台电脑的 Tailscale：先确认搬得过去、这台电脑的转发配好了，再让独立设备退出登录（不行就什么都不改），最后才改配置
  if (prev.access === 'tailscale-node' && o.access !== 'tailscale-node') {
    const m = leaveNode(prev, o, sysCli, sysSt, { nodeRemoved: opts['node-removed'] === true, ports: o.access === 'tailscale' ? { ...choose(), httpsCP } : null });
    if (!m.ok) return { ok: false, error: m.error, steps: [], human: [], next: [] };
    if (m.step) steps.push(m.step);
    if (m.human) human.push(m.human);
  }

  // Windows 会锁住正在用的文件：先停服务再复制代码
  if (IS_WIN) removeService('server', o.service);
  step('copy', true, `${tilde(SRC)} → ${tilde(APP)} (${copyApp()})`);
  for (const d of ['data', 'state', 'logs', 'bin']) fs.mkdirSync(path.join(HOME, d), { recursive: true });
  const shim = writeShim(o.binDir, node);
  step('cli', true, tilde(shim) + (binDirOnPath(o.binDir) ? '' : ' · ' + t('not on PATH yet')));
  if (!binDirOnPath(o.binDir)) human.push({ id: 'path', agent: true, message: pathFix(o.binDir) });

  if (o.office !== 'no') {
    const r = await prepareOffice();
    // auto 时没装 LibreOffice 只是少一个功能，不算安装失败；明确要了（yes）才算
    step('office', Boolean(r) || o.office !== 'yes', r === 'clone'
      ? t('LibreOffice is available, but some Chinese fonts are missing')
      : r ? t('LibreOffice ready ({how})', { how: r === 'clone with Chinese fonts' ? t('copy with Chinese fonts') : r }) : t('LibreOffice not found: Word / PowerPoint previews are off until it is installed'));
  }
  const pp = buildPdfPages();
  if (pp) step('pdf-pages', pp !== 'failed', pp === 'failed' ? t('building the PDF page renderer failed; PDFs will render in the browser') : t('PDF page renderer {state}', { state: pp }));

  // 访问方式：先算出网址和允许的主机名，写进配置，再启动服务
  const cfg = { ...prev, port: o.port, contentPort: o.contentPort, lang: o.lang, timezone: o.timezone, access: o.access, lan: o.lan, office: o.office, binDir: o.binDir, service: o.service, ...sourceInfo(prev), installedVersion: JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8')).version };
  for (const k of ['publicPort', 'httpsPort', 'hostname', 'tailnetNames', 'tailnetSuffix', 'tailnet', 'httpsRedirect']) delete cfg[k];
  if (o.access !== prev.access || o.access === 'local') delete cfg.httpsUrl;
  let tsTarget = null; let pub = 80; let hp = 443;
  // Tailscale 这会儿用不了、或者先不动：以前就用这台电脑的 Tailscale 的，地址和名字原样留着（比如夜里更新时还没人登录 macOS），不然先给本机地址
  const keepTailnet = () => {
    if (prev.access === 'tailscale' && prev.tailnetNames?.length) { for (const k of ['publicPort', 'httpsPort', 'tailnetNames', 'tailnetSuffix', 'tailnet', 'httpsUrl', 'baseUrl']) if (prev[k] !== undefined) cfg[k] = prev[k]; }
    else cfg.baseUrl = `http://127.0.0.1:${o.port}`;
  };
  if (o.access === 'local') {
    cfg.baseUrl = `http://127.0.0.1:${o.port}`;
  } else if (o.access === 'tailscale') {
    const cli = sysCli, st = sysSt;
    if (!cli || st?.BackendState !== 'Running') {
      keepTailnet();
      human.push({ id: 'tailscale-login', message: cli ? t('Tailscale is installed but not logged in. Ask the user to open Tailscale and log in, then run setup install again.') : t('Tailscale is not installed. Install it from https://tailscale.com/download and log in, then run setup install again.') });
    } else {
      const nm = TS.names(st), here = TS.tailnetOf(st);
      const entries = TS.serveEntries({ cli }, nm.fqdn); // 只看这台电脑现在的名字下的转发（改名前的旧转发已经不生效）；读不到是 null
      const mine = new Set([prev.port, prev.contentPort, o.port, o.contentPort].filter(Boolean).map(p => `http://127.0.0.1:${p}`));
      // 只在这个 tailnet 里转发：第一次选 Tailscale、或者这次明确说了 --access tailscale，就认现在登录的 tailnet；
      // 更新时（没写 --access）只认安装时记下的那个。0.4.3 以前没记的，这个 tailnet 里已经有指向这一套端口的转发就认它
      const known = prev.tailnet ? TS.sameTailnet(prev.tailnet, st) : (entries || []).some(e => mine.has(e.target));
      if (prev.access === 'tailscale' && !opts.access && !known) {
        keepTailnet();
        human.push({ id: 'tailscale-other-tailnet', message: t('This computer’s Tailscale is logged in to {tailnet}, which FolioPier AI was not set up for, so nothing is forwarded there. If that is wrong, log back in to the right tailnet. To use this tailnet, the user taps “Use this tailnet” under Waiting on you on the FolioPier AI home page, or run setup install --access tailscale.', { tailnet: here.suffix || nm.fqdn }) });
      } else {
        tsTarget = { cli, fqdn: nm.fqdn };
        cfg.tailnet = here; cfg.tailnetNames = [nm.short];
        if (here.suffix) cfg.tailnetSuffix = here.suffix;
        ({ pub, hp } = choose()); // 80 被别的服务占着就用工作台自己的端口号；HTTPS 443 被占就换一个
        if (pub !== 80) cfg.publicPort = pub;
        if (hp !== 443) cfg.httpsPort = hp;
        // 已经在用这个 HTTPS 地址就先留着（服务会复查），不然先给 HTTP；HTTPS 验证通过后服务自己换过去
        const httpsHere = `https://${nm.fqdn}${hp === 443 ? '' : ':' + hp}`;
        cfg.baseUrl = prev.baseUrl === httpsHere ? httpsHere : `http://${nm.short}${pub === 80 ? '' : ':' + pub}`;
        if (cfg.httpsUrl !== httpsHere) delete cfg.httpsUrl;
        if (!entries) step('tailscale-serve', false, t('tailscale serve status could not be read, so no forwards were changed; FolioPier AI tries again every minute'));
      }
    }
  } else {
    cfg.hostname = o.hostname;
    // 真实名字要问节点：名字被占用时 Tailscale 会改成 mydash-1；批准之前这个地址打不开，先给本机地址，批准后 server 自动换过去
    const st = fs.existsSync(TS.NODE_BIN.cli) ? TS.status(TS.nodeTarget()) : null;
    const name = st?.BackendState === 'Running' ? TS.names(st).short : null;
    if (name) { cfg.tailnetNames = [name]; cfg.baseUrl = `http://${name}`; }
    else if (!st && prev.access === 'tailscale-node' && prev.baseUrl) { cfg.tailnetNames = prev.tailnetNames || [o.hostname]; cfg.baseUrl = prev.baseUrl; } // 节点这会儿没响应，不等于没批准
    else { cfg.tailnetNames = [o.hostname]; cfg.baseUrl = `http://127.0.0.1:${o.port}`; }
  }
  // 公开分享以前走独立节点、这次不用独立节点了：改走这台电脑的 Tailscale。分享链接里带着设备名，
  // 在设置里点重试：这台电脑在 tailnet 里叫同一个名字时原样接上；名字不同就换到这台电脑的名字上，分享都留着，链接换成新地址
  if (prev.access === 'tailscale-node' && o.access !== 'tailscale-node' && cfg.sharing?.target === 'tailscale-node') {
    cfg.sharing = { ...cfg.sharing }; delete cfg.sharing.target;
    if (cfg.sharing.enabled) human.push({ id: 'sharing-moved', message: t('Public sharing ran on FolioPier AI’s own Tailscale device and now uses this computer’s Tailscale. Press “Retry enabling sharing” in Settings → Access and sharing. If this computer is called “{name}” in the tailnet, existing share links keep working; under another name, sharing moves to this computer’s name and the shares stay, but links you sent before need to be copied again.', { name: (prev.tailnetNames || [])[0] || prev.hostname || 'foliopier' }) });
  }
  // 不再用的 tailnet 名字连同它的完整名字（name.xxx.ts.net）一起不再放行；别的手写主机名照旧
  const dropNames = (prev.tailnetNames || []).filter(n => !(cfg.tailnetNames || []).includes(n)).map(n => String(n).toLowerCase());
  if (dropNames.length) cfg.formerNames = rememberNames(prev, dropNames).formerNames; // links in older documents carry them
  const dropped = h => { const n = String(h).toLowerCase().replace(/:\d+$/, ''); return dropNames.some(d => n === d || (n.startsWith(d + '.') && n.endsWith('.ts.net'))); };
  cfg.allowedHosts = [...new Set([...(prev.allowedHosts || []).filter(h => !dropped(h)), ...(cfg.tailnetNames || [])])];
  // 0.4.5 起网址只跟着 Tailscale 里的名字走，设置里以前存的地址不再用
  delete cfg.customBaseUrl;
  writeConfig(cfg);
  step('config', true, tilde(CONFIG_PATH));
  // 以前用这台电脑的 Tailscale 转发、这次换成别的或换了本机端口：指向旧端口的转发关掉。
  // 配置已经写好，还在跑的旧服务下一次检查时看到访问方式或端口变了，就不会再把它们加回去
  const oldPorts = [prev.port || 4870, prev.contentPort || (prev.port || 4870) + 1].filter(p => o.access !== 'tailscale' || ![o.port, o.contentPort].includes(p));
  if (prev.access === 'tailscale' && oldPorts.length) {
    const cli = TS.systemCli();
    const r = cli ? TS.releaseForwards({ cli }, oldPorts) : { ok: true, ports: [] };
    for (const p of r.ports) step(`serve:${p}`, true, t('stopped forwarding :{port} on Tailscale', { port: p }));
    if (!r.ok) human.push({ id: 'tailscale-release', message: t('FolioPier AI could not check this computer’s Tailscale, so forwards to its old ports may remain. When Tailscale is running, see them with “tailscale serve status” and turn them off with “tailscale serve --http=<port> off” (or --https).') });
  }

  // 服务。换了服务方式（比如从普通进程换成 systemd）：先停掉旧的，免得两份抢同一个端口
  if (prev.service && prev.service !== o.service) {
    for (const k of ['server', 'tailscaled']) removeService(k, prev.service);
    if (prev.service === 'launchd-boot' && (serviceInstalled('server', 'launchd-boot') || serviceInstalled('tailscaled', 'launchd-boot'))) human.push({ id: 'boot-service-off', command: `sudo ${path.join(o.binDir, 'foliopier')} service login`, message: t('FolioPier AI still starts at boot as a system service. The user runs this once to remove it (it asks for their password); then run setup install again.') });
  }
  if (o.access === 'tailscale-node') {
    const b = await ensureNodeBinaries();
    step('tailscale-binaries', b.ok, b.ok ? tilde(path.dirname(TS.NODE_BIN.cli)) : b.error);
    if (b.ok) {
      fs.mkdirSync(path.join(TS.TS_DIR, 'state'), { recursive: true });
      // 开机就启动时也要过一遍：节点在跑（登录后那个）也得把开机版放好；已经是开机版、内容没变就什么都不动
      if (o.service === 'launchd-boot' || !fs.existsSync(TS.NODE_SOCKET) || !TS.status({ cli: TS.NODE_BIN.cli, socket: TS.NODE_SOCKET })) {
        const r = await installService('tailscaled', [TS.NODE_BIN.daemon, '--tun=userspace-networking', `--statedir=${path.join(TS.TS_DIR, 'state')}`, `--socket=${TS.NODE_SOCKET}`, '--port=0'], {}, o.service);
        if (r.needsRoot) needsBoot = true;
        step('tailscaled', r.ok || r.needsRoot, r.ok ? SERVICES_LABEL('tailscaled', o.service) : r.needsRoot ? t('ready to start at boot, after one administrator step') : r.error);
        for (let i = 0; i < 40 && !fs.existsSync(TS.NODE_SOCKET); i++) await sleep(250);
      } else step('tailscaled', true, t('already running'));
    }
  } else {
    removeService('tailscaled', o.service);
    // 开机启动的系统级节点还在：要用户再跑一次 sudo … service boot 把它删掉
    if (o.service === 'launchd-boot' && serviceInstalled('tailscaled', 'launchd-boot')) needsBoot = true;
  }
  const srv = await installService('server', [node, path.join(APP, 'server.mjs')], { MYDASH_HOME: HOME }, o.service);
  if (srv.needsRoot) needsBoot = true;
  step('server', srv.ok || srv.needsRoot, srv.ok ? SERVICES_LABEL('server', o.service) : srv.needsRoot ? t('ready to start at boot, after one administrator step') : srv.error);
  // 开机就启动（launchd-boot）要装进系统目录，只能用户自己用管理员身份跑一次
  if (needsBoot) human.push({ id: 'boot-service', command: `sudo ${path.join(o.binDir, 'foliopier')} service boot`, // sudo 的 PATH 里没有 ~/.local/bin，写全路径
     message: t('To start FolioPier AI at boot, before anyone logs in, the user taps Start at boot under Waiting on you on the FolioPier AI home page while at this Mac (macOS asks for their password), or runs this once. Until then FolioPier AI keeps running the way it did.') });
  let okMain = await waitHealthy(o.port); let okContent = await waitHealthy(o.contentPort, 5000);
  // 再等一会儿复查：有些问题（比如某个端口监听失败）要启动一两秒后才会让服务退出
  if (okMain && okContent) { await sleep(1500); okMain = await waitHealthy(o.port, 3000); okContent = await waitHealthy(o.contentPort, 3000); }
  step('health', okMain && okContent, okMain && okContent ? t('both ports respond ({a}, {b})', { a: o.port, b: o.contentPort }) : t('the service did not come up; see {log}', { log: tilde(path.join(HOME, 'logs')) }));

  // 转发到 tailnet：和服务每分钟做的同一套检查（别的服务在用的端口不碰；有证书就加 HTTPS）
  if (tsTarget) {
    const logs = []; let res = null, httpsUrl = '';
    TS.tailnetTick({ tg: { cli: tsTarget.cli }, port: o.port, contentPort: o.contentPort, httpsContentPort: httpsCP,
      dyn: () => ({ tailnet: cfg.tailnet, publicPort: pub, httpsPort: hp }), log: m => logs.push(m),
      onHttps: u => { httpsUrl = u; }, onHttpsPort: p => { hp = p; updateConfig(c => ({ ...c, httpsPort: p })); }, onState: x => { res = x; } });
    const failed = logs.filter(l => /^tailscale serve (https )?:\d+ -> \d+ /.test(l) && !/ ok$/.test(l));
    const busy = logs.map(l => l.match(/^tailscale serve :(\d+) is already used by (\S+); left alone$/)).filter(Boolean);
    for (const m of busy) step(`serve:${m[1]}`, Number(m[1]) !== pub && Number(m[1]) !== o.contentPort, t('port {port} on this computer’s Tailscale already forwards to {target}; left alone', { port: m[1], target: m[2] }));
    step('tailscale-serve', res?.state === 'running' && !failed.length, failed.length ? failed.join('; ') : `${tsTarget.fqdn}: http :${pub}, :${o.contentPort}${res?.https === 'on' ? ` · https :${hp}, :${httpsCP}` : ''}`);
    if (failed.some(l => /denied|permission|operator/i.test(l))) human.push({ id: 'tailscale-operator', command: `sudo tailscale set --operator=${os.userInfo().username}`, message: t('Tailscale needs permission for this user to run tailscale serve. The user must run the command (it asks for their password), then run setup install again.') });
    if (res?.https === 'off') human.push({ id: 'tailscale-https', url: TS.TAILSCALE_DNS_ADMIN, message: t('HTTPS is off for this tailnet, so FolioPier AI uses {http} for now. Ask the user to open the DNS page of the Tailscale admin console and turn on HTTPS Certificates; within a minute FolioPier AI switches to https://{fqdn}/ by itself.', { http: cfg.baseUrl + '/', fqdn: tsTarget.fqdn }) });
    if (httpsUrl) {
      // 第一次用 HTTPS 时 Tailscale 要先去申请证书：等一会儿，验证通过就直接给 HTTPS 地址；没等到服务会自己换过去
      if (await httpsWorks(httpsUrl, `https://${new URL(httpsUrl).hostname}:${httpsCP}`)) { cfg.baseUrl = httpsUrl; updateConfig(c => ({ ...c, baseUrl: httpsUrl, httpsUrl })); step('https', true, httpsUrl + '/'); }
      else { updateConfig(c => ({ ...c, httpsUrl })); step('https', true, t('getting the certificate; the address switches to {url} within a few minutes', { url: httpsUrl + '/' })); }
    }
  }
  if (o.access === 'tailscale-node' && fs.existsSync(TS.NODE_BIN.cli)) {
    const tg = { cli: TS.NODE_BIN.cli, socket: TS.NODE_SOCKET };
    let st = TS.status(tg);
    if (st && st.BackendState !== 'Running' && !st.AuthURL) { TS.up(tg, o.hostname); await sleep(1500); st = TS.status(tg); }
    const local = `http://127.0.0.1:${o.port}/`;
    let real = o.hostname;
    if (st?.BackendState === 'Running') {
      step('tailscale-node', true, TS.names(st).fqdn || o.hostname);
      real = TS.names(st).short || o.hostname;
      if (cfg.baseUrl !== `http://${real}`) { cfg.baseUrl = `http://${real}`; cfg.tailnetNames = [real]; updateConfig(c => ({ ...c, baseUrl: cfg.baseUrl, tailnetNames: [real], allowedHosts: [...new Set([...(c.allowedHosts || []).filter(h => h !== o.hostname), real])] })); }
      if (real !== o.hostname) human.push({ id: 'tailscale-node-name', message: t('This device is called “{real}” in the tailnet, not “{h}”, usually because another device already has that name. Its address is {url}. To get the name back, remove or rename the other device in the Tailscale admin, then rename this one; FolioPier AI follows within a minute.', { real, h: o.hostname, url: `http://${real}/` }) });
    } else if (st?.AuthURL) human.push({ id: 'tailscale-node-login', url: st.AuthURL, message: t('Ask the user to open this link and approve the new device “{h}” in their tailnet. Until then, FolioPier AI opens at {local}; within a minute after the approval, its address becomes http://{h}/.', { h: o.hostname, local }) });
    else step('tailscale-node', false, st?.BackendState || t('not running'));
    // 独立节点不会把这台电脑本身接进 tailnet：这里要打开短名，还得有系统的 Tailscale
    const sys = TS.systemCli();
    if ((sys ? TS.status({ cli: sys }) : null)?.BackendState !== 'Running') human.push({ id: 'tailscale-this-computer', message: t('This computer does not appear to be connected to the tailnet, so http://{real}/ will not open on it; on this computer use {local}. Other devices with Tailscale can open http://{real}/. To open it here too, install Tailscale on this computer and log in to the same tailnet.', { real, local }) });
  }

  // 欢迎条目：装完在手机上一打开就知道装好了
  if (okMain && !readMeta('mydash', 'welcome') && !readMeta('foliopier', 'welcome')) {
    try {
      const dir = path.join(APP, 'welcome', o.lang);
      if (fs.existsSync(dir)) { await publish([dir], { cwd: dir, slug: 'welcome', 'force-project': 'foliopier', detected: { name: 'foliopier', session: false, agent: null } }); step('welcome', true, 'foliopier/welcome'); }
    } catch (e) { step('welcome', false, e.message); }
  }

  if (o.lan) { accessCode(); step('lan', true, lanUrls(o.port).join('  ')); for (const h of firewallNotes()) human.push(h); }
  // 以前接入过的（规则、放行、钩子）刷新到这个版本：mydash update 也走这里，不然新加的钩子老用户装不上
  for (const a of integratableAgents()) {
    const r = refreshIntegration(a);
    for (const c of r.changes) step(`refresh-${a}`, true, `${tilde(c.file)} · ${c.detail}`);
    if (r.codexTrust) human.push({ id: 'codex-hooks-trust', message: t('Codex runs the FolioPier AI hooks only after the user allows them once: on the FolioPier AI home page, under Waiting on you, tap Allow (or in Codex in a terminal, type /hooks). Until then Codex works as before, without FolioPier AI.') });
  }
  const integ = Object.fromEntries(integratableAgents().map(a => [a, integrationStatus(a)]));
  const next = [];
  for (const a of integratableAgents()) if (integ[a].present && !integ[a].integrated) next.push(t('Ask the user, then run: foliopier integrate {a} (preview the changes first with --dry-run)', { a }));
  const ok = steps.every(s => s.ok);
  return { ok, url: cfg.baseUrl + '/', localUrl: `http://127.0.0.1:${o.port}/`, access: o.access, lang: o.lang, timezone: o.timezone, ...(o.lan ? { lan: { urls: lanUrls(o.port), code: prettyCode(accessCode()) } } : {}), steps, human, next, integrations: integ };
}
// 开局域网访问时，系统防火墙可能要用户点一下"允许"
function firewallNotes() {
  const node = nodePath();
  if (process.platform === 'darwin') {
    const st = sh('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']).out;
    if (/enabled|State = [12]/i.test(st)) return [{ id: 'firewall', command: `sudo /usr/libexec/ApplicationFirewall/socketfilterfw --add "${node}" --unblockapp "${node}"`, message: t('The macOS firewall is on. If it asks whether node may accept incoming connections, choose Allow; or the user runs this command once.') }];
  }
  if (IS_WIN) return [{ id: 'firewall', message: t('Windows may ask whether Node.js may communicate on private networks. Choose Allow (it needs an administrator once).') }];
  return [];
}

// 改了监听方式（局域网开关）后重启服务
export async function restartServer() {
  const cfg = readConfig(); const mgr = cfg.service || serviceManager();
  const r = await installService('server', [nodePath(), path.join(APP, 'server.mjs')], { MYDASH_HOME: HOME }, mgr);
  if (!r.ok || !await waitHealthy(Number(cfg.port || 4870))) return false;
  await sleep(1500);
  return waitHealthy(Number(cfg.port || 4870), 3000);
}

// mydash lan [on|off|reset] [--json]
export async function cmdLan(pos, opts) {
  const sub = pos[0] || 'status';
  if (!fs.existsSync(CONFIG_PATH)) { process.stderr.write(t('no config: FolioPier AI is not installed') + '\n'); process.exitCode = 1; return; }
  const cfg = readConfig(); let restarted = null; const human = [];
  if (sub === 'on' || sub === 'off') {
    const want = sub === 'on';
    if (!want || cfg.lan !== true) resetAccess();
    if (cfg.lan !== want) { writeConfig({ ...cfg, lan: want }); restarted = await restartServer(); }
    if (want) { accessCode(); human.push(...firewallNotes()); }
  } else if (sub === 'reset') resetAccess();
  else if (sub !== 'status') { process.stderr.write(t('Usage: foliopier lan [on|off|reset] [--json]') + '\n'); process.exitCode = 1; return; }
  const now = readConfig();
  const urls = now.lan ? lanUrls(Number(now.port || 4870)) : [];
  const r = { ok: restarted !== false, lan: now.lan === true, urls, code: now.lan ? prettyCode(accessCode()) : null, loginUrl: urls.length ? loginUrl(urls[urls.length - 1]) : null, devices: now.lan ? deviceCount() : 0, human };
  if (opts.json) { process.stdout.write(JSON.stringify(r) + '\n'); return; }
  if (!r.lan) { process.stdout.write(t('LAN access is off. Turn it on with: foliopier lan on') + '\n'); return; }
  process.stdout.write(t('Devices on the same Wi-Fi can open:') + '\n' + urls.map(u => '  ' + u).join('\n') + '\n' + t('Access code: {code} (approve new devices in the web page)', { code: r.code }) + '\n' + t('{n} device logged in.|{n} devices logged in.', { n: r.devices }) + '\n');
  if (r.loginUrl && process.stdout.isTTY) process.stdout.write('\n' + t('Scan to request access:') + '\n' + qrAscii(r.loginUrl) + '\n');
  for (const h of human) process.stdout.write(`→ ${h.message}${h.command ? `\n  ${h.command}` : ''}\n`);
  if (restarted === false) process.stdout.write(t('the service did not come up; see {log}', { log: tilde(path.join(HOME, 'logs')) }) + '\n');
}

function SERVICES_LABEL(key, mgr) { return `${mgr} ${mgr === 'systemd' ? SERVICES[key].systemd : SERVICES[key].launchd}`; }

export async function uninstall({ purge = false } = {}) {
  const cfg = readConfig(); const mgr = cfg.service || serviceManager(); const done = [];
  // A persistent Funnel must not outlive its dedicated listener/code. Refuse a
  // successful uninstall if its owned route could not be verified and removed.
  if(cfg.sharing?.routeOwner||cfg.sharing?.enabled||cfg.sharing?.cleanupPending){
    try{const {configureSharing}=await import('./share-network.mjs');await configureSharing('disable');done.push('owned document sharing stopped');}
    catch{return {ok:false,error:'sharing-cleanup',done,human:[{id:'sharing-cleanup',message:t('Internet sharing could not be fully stopped. Retry from sharing settings before uninstalling.')} ]};}
  }
  // 开机就启动的系统服务要管理员才能删：先让用户删掉，再卸载（不然它会对着删掉的程序一直重启）
  if (process.platform === 'darwin' && ['server', 'tailscaled'].some(k => serviceInstalled(k, 'launchd-boot'))) {
    const shim = path.join(cfg.binDir || DEFAULT_BIN_DIR, 'foliopier');
    return { ok: false, error: 'boot-service', done, human: [{ id: 'boot-service-off', command: `sudo ${shim} service login`, message: t('FolioPier AI starts at boot as a system service. The user runs this once to remove it (it asks for their password); then run uninstall again.') }] };
  }
  for (const a of integratableAgents()) { const plan = integrate(a, { remove: true }); if (plan.length) done.push(`integrate ${a} --remove: ${plan.map(p => p.action).join(', ')}`); }
  await removeClaudeAuthBroker(HOME);
  // 先停服务（它每分钟会补转发），再把系统 Tailscale 上指向这一套端口的转发都关掉
  // （不管现在是哪种访问方式：以前换过方式、或手动加的备用地址，卸载后都只会指向空端口）
  if (removeService('server', mgr)) done.push('server service removed');
  { const cli = TS.systemCli();
    const r = cli ? TS.releaseForwards({ cli }, [cfg.port || 4870, cfg.contentPort || (cfg.port || 4870) + 1]) : { ok: true, ports: [] };
    for (const p of r.ports) done.push(`tailscale serve :${p} off`);
    if (!r.ok) done.push(t('could not check this computer’s Tailscale; see tailscale serve status for forwards that may remain')); }
  if (cfg.access === 'tailscale-node' && fs.existsSync(TS.NODE_BIN.cli) && purge) { sh(TS.NODE_BIN.cli, [`--socket=${TS.NODE_SOCKET}`, 'logout']); done.push('tailscale-node logout'); }
  if (removeService('tailscaled', mgr)) done.push('tailscaled service removed');
  for (const file of removeCliShims({ binDir: cfg.binDir || DEFAULT_BIN_DIR, entry: path.join(APP, 'bin', 'mydash.mjs') })) done.push(tilde(file) + ' removed');
  if (purge) { fs.rmSync(HOME, { recursive: true, force: true }); done.push(tilde(HOME) + ' deleted (data included)'); }
  else { if (!fs.existsSync(path.join(APP, '.git'))) fs.rmSync(APP, { recursive: true, force: true }); done.push(t('kept your data in {dir}; delete it with --purge', { dir: tilde(DATA_DIR) })); }
  return { ok: true, done };
}

// 更新到最新的正式版本（标签 vX.Y.Z）：拉标签、把源码目录挪过去、重装。新版本起不来就退回原来的版本再装一遍。
// 结果记进 state/update.json，网页上能看到（从网页点「更新」时就是这个进程在跑）
// 这两件在首页「等你处理」里有按钮（lib/actions.mjs），更新结果里就不再写成要用户去命令行做的事
const ON_PAGE = new Set(['codex-hooks-trust', 'boot-service', 'tailscale-https', 'tailscale-other-tailnet']);
export async function update({ auto = false } = {}) {
  const cfg = readConfig(); const src = cfg.source; const current = installedVersion();
  const finish = r => { writeUpdate(s => ({ ...s, running: null, ...(r.ok && !r.updated ? {} : { last: { ok: r.ok, at: new Date().toISOString(), from: current, to: r.to || null, error: r.error || null, rolledBack: Boolean(r.rolledBack), human: (r.human || []).filter(h => !h.agent && !ON_PAGE.has(h.id)).map(h => h.message), url: r.releaseUrl || null, seen: false, auto } }) })); return r; };
  if (!src || !fs.existsSync(path.join(src, '.git'))) return finish({ ok: false, error: t('No source checkout recorded. Clone the repository again and run ./setup.sh install from it.') });
  const env = toolEnv(cfg);
  const st = readUpdate();
  if (st.running?.pid && st.running.pid !== process.pid && (() => { try { process.kill(st.running.pid, 0); return true; } catch { return false; } })()) return { ok: false, error: t('An update is already running.') };
  writeUpdate(s => ({ ...s, running: { pid: process.pid, startedAt: s.running?.startedAt || new Date().toISOString(), auto, stage: 'fetch' } }));
  // 走到哪一步记进 running.stage，网页上的进度条看它
  const stage = name => writeUpdate(s => ({ ...s, running: s.running ? { ...s.running, stage: name } : s.running }));
  const git = (...a) => sh('git', ['-C', src, ...a], { env, timeout: 300_000 });
  const f = git('fetch', '--tags', '--force', '--quiet', 'origin');
  if (!f.ok) return finish({ ok: false, error: t('Could not reach the repository: {err}', { err: f.out.trim().split('\n').pop() }) });
  const tag = latestTag(git('tag', '-l', 'v*').out.split('\n'));
  const remote = git('remote', 'get-url', 'origin').out.trim() || cfg.sourceRemote;
  writeUpdate(s => ({ ...s, checkedAt: new Date().toISOString(), error: null, latest: tag ? { version: tag.slice(1), tag, url: releaseUrl(remote, tag) } : s.latest }));
  if (!tag || cmpVer(tag, current) <= 0) return finish({ ok: true, updated: false, version: current, message: t('Already up to date ({v}).', { v: current }) });
  const mv = planMove(git, tag);
  if (!mv.ok) return finish({ ok: false, to: tag.slice(1), error: mv.error === 'ahead' ? t('The checkout in {dir} is already past {tag}: it has newer commits that are not released yet, so it was left alone. To install what it has, run ./setup.sh install there.', { dir: tilde(src), tag })
    : mv.error === 'diverged' ? t('The checkout in {dir} has commits that are not in {tag}, so it was left alone. Update it with git yourself, then run ./setup.sh install there.', { dir: tilde(src), tag }) : mv.error });
  const changes = git('log', '--oneline', `${mv.before}..${mv.target}`).out.trim().split('\n').filter(Boolean);
  stage('switch');
  const fwd = mv.forward();
  if (!fwd.ok) return finish({ ok: false, error: fwd.out.trim() });
  // 装依赖、重装。npm ci 失败时装着的那份还没动，退回源码就行；新版本装上了却起不来，要退回去再装一遍
  const reinstall = (track = true) => {
    if (track) stage('deps');
    const ci = ensureDependencies(src, args => npm(args, { cwd: src, timeout: args[0] === 'ci' ? 600_000 : 30_000, env }));
    if (!ci.ok) return { stage: 'deps', error: t('npm ci failed (no network?)') + '\n' + String(ci.out).slice(-600) };
    if (track) stage('install');
    const r = spawnSync(process.execPath, [path.join(src, 'bin', 'mydash.mjs'), 'setup', 'install', '--json'], { encoding: 'utf8', timeout: 1_800_000, env, windowsHide: true });
    let res; try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { stage: 'install', error: String(r.stderr || r.stdout).slice(-800) }; }
    if (res.steps?.find(s => s.id === 'health')?.ok === false || !res.steps) return { stage: 'install', error: res.error || res.steps?.find(s => s.id === 'health')?.detail, res };
    return { res, dependenciesReused: ci.reused };
  };
  const r = reinstall();
  if (r.error) {
    stage('rollback');
    mv.back();
    if (r.stage === 'install') reinstall(false);
    return finish({ ok: false, rolledBack: true, to: tag.slice(1), error: t('Updating to {tag} failed, so FolioPier AI went back to {v}: {err}', { tag, v: current, err: r.error }) });
  }
  return finish({ ...r.res, ok: true, updated: true, from: current, to: tag.slice(1), changes, dependenciesReused: r.dependenciesReused, releaseUrl: releaseUrl(remote, tag) });
}

// ---------- 命令行 ----------
export function printUninstall(r) {
  for (const d of r.done || []) process.stdout.write(`✓ ${d}\n`);
  for (const h of r.human || []) process.stdout.write(`→ ${t('(needs the user) ')}${h.message}${h.command ? `\n  ${h.command}` : ''}\n`);
}
function printInstall(r) {
  if (r.error === 'requirements') { process.stdout.write(t('Requirements are missing:') + '\n'); printChecks(r.checks); return; }
  for (const s of r.steps) process.stdout.write(`${s.ok ? '✓' : '✗'} ${s.id.padEnd(18)} ${s.detail}\n`);
  for (const h of r.human) process.stdout.write(`→ ${h.agent ? '' : t('(needs the user) ')}${h.message}${h.url ? `\n  ${h.url}` : ''}${h.command ? `\n  ${h.command}` : ''}\n`);
  for (const n of r.next) process.stdout.write(`· ${n}\n`);
  process.stdout.write(`\n${r.url}\n`);
  if (r.localUrl && r.localUrl !== r.url) process.stdout.write(`${t('On this computer: {url}', { url: r.localUrl })}\n`);
}

export async function cmdSetup(pos, opts) {
  const sub = pos[0];
  if (opts.help || !['check', 'install', 'uninstall'].includes(sub)) { process.stdout.write(lang() === 'zh' ? SETUP_HELP_ZH : SETUP_HELP); return; }
  const out = (r, pretty) => { if (opts.json) process.stdout.write(JSON.stringify(r) + '\n'); else pretty(r); if (r.ok === false) process.exitCode = 1; };
  if (sub === 'check') {
    const env = await environment(opts);
    const r = { ok: allRequiredOk(env.checks), checks: env.checks, recommend: env.recommend, questions: questions(env) };
    return out(r, x => { printChecks(x.checks); process.stdout.write('\n' + t('Recommended: {r}', { r: JSON.stringify(x.recommend) }) + '\n'); });
  }
  if (sub === 'install') {
    // 从首页起的：先记下自己的 pid，首页据此知道这次还在跑
    if (opts['from-page']) { const { claimTailscaleSetup } = await import('./actions.mjs'); claimTailscaleSetup(opts.job); }
    let r; try { r = await install(opts); } catch (e) { r = { ok: false, error: e.message, steps: [], human: [], next: [] }; }
    // 从首页的 Tailscale 卡片起的：结果写给首页看
    if (opts['from-page']) { const { finishTailscaleSetup } = await import('./actions.mjs'); finishTailscaleSetup(opts['from-page'], r, opts.job); }
    return out(r, x => (x.steps ? printInstall(x) : process.stdout.write(x.error + '\n')));
  }
  if (sub === 'uninstall') return out(await uninstall({ purge: Boolean(opts.purge) }), printUninstall);
  process.stdout.write(lang() === 'zh' ? SETUP_HELP_ZH : SETUP_HELP);
}

function questions(env) {
  const q = [{
    id: 'access', recommended: env.recommend.access, ask: t('Where should FolioPier AI be reachable?'),
    options: [
      { value: 'local', label: t('Only on this computer') },
      ...(env.tailscale.cli ? [{ value: 'tailscale', label: t('From the user’s other devices (phone included) over this computer’s Tailscale, at https://{name}/ (http://{short}/ also leads there)', { name: env.tailscale.fqdn || '<this-machine>.<tailnet>.ts.net', short: env.tailscale.short || '<this-machine>' }) }] : []),
    ],
  }, {
    id: 'lan', recommended: 'off', ask: t('Also open it from other devices on the same Wi-Fi? They need an access code the first time.'),
    options: [{ value: 'off', label: t('No') }, { value: 'on', label: t('Yes (--lan on)') }],
  }, {
    id: 'lang', recommended: env.recommend.lang, ask: t('Which language should the pages use?'), options: [{ value: 'en', label: 'English' }, { value: 'zh', label: '中文' }],
  }];
  if (!findSoffice()) q.push({ id: 'office', recommended: 'no', ask: t('Install LibreOffice so Word and PowerPoint files get previews? (large download)'), options: [{ value: 'yes', label: t('Yes') }, { value: 'no', label: t('No') }] });
  if (/^(UTC|Etc\/)/.test(env.recommend.timezone)) q.push({ id: 'timezone', recommended: env.recommend.timezone, ask: t('Which timezone is the user in? (the server clock is UTC)'), options: [] });
  return q;
}

const SETUP_HELP = `foliopier setup: install and maintain FolioPier AI (meant to be run by a coding agent; see INSTALL.md)

  ./setup.sh check [--json]                 look at this machine and recommend options
  ./setup.sh install [options] [--json]     install or update in place (safe to re-run)
  ./setup.sh uninstall [--purge] [--json]   remove services and integrations (--purge also deletes data)
  (Windows: setup.cmd instead of ./setup.sh)

install options
  --access local|tailscale                  where it can be opened (default: tailscale if logged in, else local).
                                            tailscale uses this computer's own Tailscale: https://<name>.<tailnet>.ts.net/
                                            once the tailnet has HTTPS certificates on, http://<name>/ until then.
                                            Installs that already use FolioPier AI's own device (tailscale-node) keep it
                                            until they move: --access tailscale
  --lang en|zh                              page language
  --timezone <IANA name>                    e.g. Europe/London (default: the system timezone)
  --office auto|yes|no                      Word / PowerPoint previews with LibreOffice (default: auto)
  --port <n> --content-port <n>             default 4870 and 4871
  --bin-dir <dir>                           where to put the foliopier command (default: ~/.local/bin)
  --service launchd|launchd-boot|systemd|startup|none    default: what this system has (startup = Windows Startup folder;
                                            launchd-boot = macOS, start at boot without logging in; then run sudo foliopier service boot once)
  --lan on|off                              also open on the same Wi-Fi, with an access code (default: off)
  --remote <url> --token <token>            install only the command, and publish to FolioPier AI at <url>
                                            (make the token there with: foliopier remote token --name <this machine>)
  --machine <name>                          with --remote: how this machine is labelled on the pages
`;

const SETUP_HELP_ZH = `foliopier setup：安装和维护 FolioPier AI（给编程 agent 运行，见 INSTALL.md）

  ./setup.sh check [--json]                 检查这台机器，给出推荐选项
  ./setup.sh install [选项] [--json]        安装，或原地更新（可以重复运行）
  ./setup.sh uninstall [--purge] [--json]   移除服务和集成（--purge 连数据一起删）
  （Windows 上用 setup.cmd 代替 ./setup.sh）

install 选项
  --access local|tailscale                  在哪里能打开（默认：Tailscale 已登录就用 tailscale，否则 local）。
                                            tailscale 用这台电脑自己的 Tailscale：tailnet 开了 HTTPS 证书时是
                                            https://<名字>.<tailnet>.ts.net/，没开时先用 http://<名字>/。
                                            早先就用 FolioPier AI 独立设备（tailscale-node）的照旧，
                                            想搬过来时用 --access tailscale
  --lang en|zh                              网页语言
  --timezone <IANA 时区>                    例如 Asia/Shanghai（默认用系统时区）
  --office auto|yes|no                      用 LibreOffice 生成 Word / PPT 预览（默认 auto）
  --port <n> --content-port <n>             默认 4870 和 4871
  --bin-dir <目录>                          FolioPier AI 命令放在哪里（默认 ~/.local/bin）
  --service launchd|launchd-boot|systemd|startup|none    默认用系统自带的（startup = Windows"启动"文件夹；
                                            launchd-boot = macOS 开机就启动、不用登录，之后运行一次 sudo foliopier service boot）
  --lan on|off                              同一 WiFi 下的设备凭访问码也能打开（默认关）
  --remote <网址> --token <令牌>            只装命令行，发布时传到 <网址> 那台机器的 FolioPier AI
                                            （令牌在那台机器上生成：foliopier remote token --name <这台机器>）
  --machine <名字>                          配合 --remote：网页上怎么称呼这台机器
`;

// mydash notify bark <url> [--name 名字] | ntfy <url> | … | remove <编号或名字> | daily <HH:MM|off> | test | off | （不带参数看状态）
// 同一种可以加好几个：目标一样就更新那一个，不一样就新加
// 渠道名（给人看的）
export const channelName = type => ({ bark: 'Bark', ntfy: 'ntfy', telegram: 'Telegram', pushover: 'Pushover', webhook: t('group bot'), email: t('email'), webpush: t('web push') })[type] || type;

export async function cmdNotify(pos, opts) {
  if (!fs.existsSync(CONFIG_PATH)) { process.stderr.write(t('no config: FolioPier AI is not installed') + '\n'); process.exitCode = 1; return; }
  const cfg = readConfig(); const [sub, arg, arg2] = pos;
  const out = r => { if (opts.json) process.stdout.write(JSON.stringify(r) + '\n'); else process.stdout.write(r.message + '\n'); if (!r.ok) process.exitCode = 1; };
  if (CHANNEL_TYPES.includes(sub)) {
    // 几个渠道可以同时开；mydash notify <渠道> off 去掉这一种的全部
    if (arg === 'off') { writeConfig({ ...cfg, notify: withChannel(cfg.notify, sub, null) }); return out({ ok: true, message: t('{svc} notifications are off.', { svc: channelName(sub) }) }); }
    const fields = sub === 'telegram' ? { token: arg, chat: arg2 } : sub === 'pushover' ? { user: arg, token: arg2 }
      : sub === 'email' ? { host: opts.host, port: opts.port, secure: opts.secure, user: opts.user, pass: opts.pass, from: opts.from, to: opts.to }
      : { url: arg, ...(sub === 'webhook' && opts.secret ? { secret: opts.secret } : {}) };
    const ch = { type: sub, ...fields }; const bad = badField(ch);
    if (bad) return out({ ok: false, field: bad, message: t('Missing or invalid “{field}”. Usage: {usage}', { field: bad, usage: NOTIFY_USAGE[sub] }) });
    writeConfig({ ...cfg, notify: withChannel(cfg.notify, sub, fields, { name: typeof opts.name === 'string' ? opts.name : '' }) });
    if (sub === 'email' || sub === 'telegram' || sub === 'pushover' || sub === 'webhook') chmodConfig();
    const r = await sendTo(ch, { title: BRAND_NAME, body: t('Notifications are on.') });
    return out({ ok: r.ok, message: r.ok ? t('Notifications are on; a test was just sent. Only titles and project names go through {svc}; the content stays here.', { svc: channelName(sub) }) : t('Saved, but the test failed: {err}', { err: r.error || r.status }) });
  }
  if (sub === 'daily') {
    const n = notifySettings(cfg);
    if (arg === 'off') { writeConfig({ ...cfg, notify: withChannels({ ...n, daily: '' }, n.channels) }); return out({ ok: true, message: t('Daily summary is off.') }); }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(arg || '')) return out({ ok: false, message: t('Use 24-hour time, e.g. foliopier notify daily 21:00') });
    writeConfig({ ...cfg, notify: withChannels({ ...n, daily: arg }, n.channels) });
    return out({ ok: true, message: t('A summary will be sent every day at {time} ({tz}).', { time: arg, tz: cfg.timezone || systemTimezone() }) });
  }
  if (sub === 'test') { const r = await sendPush({ title: BRAND_NAME, body: t('Test notification') }); return out({ ok: r.ok, results: r.results, message: r.ok ? t('Sent.') + (r.error ? ` (${r.error})` : '') : t('Failed: {err}', { err: r.error || r.status || t('notifications are not set up') }) }); }
  if (sub === 'off') { const c = { ...cfg }; delete c.notify; writeConfig(c); return out({ ok: true, message: t('Notifications are off.') }); }
  if (sub === 'remove') {
    const n = notifySettings(cfg); const hit = n.channels.find(c => c.id === arg || (arg && c.name === arg));
    if (!hit) return out({ ok: false, message: t('No such notification service: {id}. Run foliopier notify to see the list.', { id: arg || '' }) });
    writeConfig({ ...cfg, notify: withChannels(n, n.channels.filter(c => c.id !== hit.id)) });
    return out({ ok: true, message: t('Removed {name}.', { name: hit.name || channelName(hit.type) }) });
  }
  const all = notifySettings(cfg).channels; const n = notifyConfig();
  const line = c => `  ${c.id}  ${channelName(c.type).padEnd(9)} ${c.name ? `${c.name}  ` : ''}${maskValue(c[CHANNELS[c.type].main]) && CHANNELS[c.type].hide ? maskValue(c[CHANNELS[c.type].main]) : c[CHANNELS[c.type].main]}${c.off ? `  (${t('off')})` : ''}`;
  if (opts.json) return out({ ok: true, notify: n && { ...n, channels: all.map(c => ({ id: c.id, type: c.type, name: c.name || '', off: Boolean(c.off) })) } });
  return out({ ok: true, message: all.length ? [t('Notifications · daily summary {daily}', { daily: n?.daily || t('off') }), ...all.map(line)].join('\n') : t('Notifications are off. Set them up on the settings page, or with: foliopier notify bark <url>') });
}
const NOTIFY_USAGE = {
  bark: 'foliopier notify bark https://api.day.app/<key>', ntfy: 'foliopier notify ntfy https://ntfy.sh/<topic>',
  telegram: 'foliopier notify telegram <bot token> <chat id>', pushover: 'foliopier notify pushover <user key> <app token>',
  webhook: 'foliopier notify webhook <url> [--secret <signing secret>]',
  email: 'foliopier notify email --host smtp.example.com --port 465 --secure tls --user me@example.com --pass <password> --to me@example.com',
};
// 推送渠道里有密码、令牌时，配置文件只给自己读
function chmodConfig() { if (process.platform !== 'win32') { try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {} } }
