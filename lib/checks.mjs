// 体检：setup check（装之前看环境，给出推荐的安装选项）和 doctor（装之后看是否正常）共用。
// 每一项 { id, ok, level: 'required'|'recommended'|'optional'|'info', detail, fix?, human? }
//   fix 是给 agent 照做的命令或说明；human 为 true 表示这一步必须由用户本人来做（输密码、点授权链接等）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { HOME, DATA_DIR, CONFIG_PATH, INSTALL_ID, readConfig, baseUrl, automaticBaseUrl, customBaseUrl, contentPort, httpsContentPort, accessMode } from './store.mjs';
import { checkNetworkAddress } from './network-address.mjs';
import { status as updateStatus } from './update.mjs';
import { serviceManager, lingerEnabled, serviceInstalled } from './service.mjs';
import * as TS from './tailscale.mjs';
import { findSoffice, pageRenderer, macOfficeFontsReady } from './office.mjs';
import { t, lang } from './i18n.mjs';
import { lanUrls, deviceCount } from './lan.mjs';
import { which, IS_WIN } from './sys.mjs';
import { integratableAgents, agentInfo } from './agents.mjs';
import { adapterFor } from './agent-adapters/index.mjs';

const tilde = p => String(p).replace(os.homedir(), '~');
// Which agents are installed here, by name, straight from the registry: each adapter says where its home is and, where the config folder is not the
// sign of an install (Antigravity: its data folder), how to tell.
export function installedAgentNames() {
  return integratableAgents().filter(id => { const ad = adapterFor(id); return ad.present ? ad.present(ad.targets(ad.home())) : fs.existsSync(ad.home()); }).map(id => agentInfo(id).name);
}
// mydash 命令放哪：Windows 上优先放 npm 的全局目录（装 Node 时就加进 PATH 了），其他系统放 ~/.local/bin
const WIN_NPM_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm');
export const DEFAULT_BIN_DIR = IS_WIN && String(process.env.PATH || process.env.Path || '').split(path.delimiter).some(p => path.resolve(p) === path.resolve(WIN_NPM_DIR))
  ? WIN_NPM_DIR : path.join(os.homedir(), '.local', 'bin');
// 把目录加进 PATH 的说明（给 agent 照做）
export function pathFix(dir) {
  return IS_WIN
    ? t('Add {dir} to the user PATH (PowerShell): {cmd}', { dir, cmd: `[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';${dir}', 'User')` })
    : t('Add {dir} to PATH in the shell profile (~/.zshrc or ~/.bashrc): export PATH="{dir}:$PATH"', { dir });
}

function linuxPkg() { return which('apt-get') ? 'apt' : which('dnf') ? 'dnf' : which('pacman') ? 'pacman' : which('apk') ? 'apk' : null; }
const PKGS = {
  office: { apt: 'sudo apt-get install -y libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress', dnf: 'sudo dnf install -y libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress', pacman: 'sudo pacman -S --noconfirm libreoffice-fresh', apk: 'sudo apk add libreoffice' },
  pdftoppm: { apt: 'sudo apt-get install -y poppler-utils', dnf: 'sudo dnf install -y poppler-utils', pacman: 'sudo pacman -S --noconfirm poppler', apk: 'sudo apk add poppler-utils' },
  cjk: { apt: 'sudo apt-get install -y fonts-noto-cjk', dnf: 'sudo dnf install -y google-noto-sans-cjk-fonts', pacman: 'sudo pacman -S --noconfirm noto-fonts-cjk', apk: 'sudo apk add font-noto-cjk' },
  git: { apt: 'sudo apt-get install -y git', dnf: 'sudo dnf install -y git', pacman: 'sudo pacman -S --noconfirm git', apk: 'sudo apk add git' },
};
const WINGET = { office: 'winget install --id TheDocumentFoundation.LibreOffice -e', pdftoppm: 'winget install --id oschwartz10612.Poppler -e', cjk: '', git: 'winget install --id Git.Git -e' };
const pkgFix = what => process.platform === 'darwin'
  ? { office: 'brew install --cask libreoffice', pdftoppm: 'xcode-select --install', cjk: '', git: 'xcode-select --install' }[what]
  : IS_WIN ? WINGET[what] : (PKGS[what][linuxPkg()] || PKGS[what].apt);

function portState(port) {
  return new Promise(resolve => {
    const s = net.createServer().once('error', () => resolve('busy')).once('listening', () => s.close(() => resolve('free'))).listen(port, '127.0.0.1');
  });
}
// own=true：还要确认回应的是这一套安装（看 X-Mydash-Id），不是同一台机器上的另一套
async function healthProbe(url, ms = 3000, host) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: host ? { Host: host } : {} }); return { reachable: r.ok, own: r.headers.get('x-mydash-id') === INSTALL_ID }; }
  catch { return { reachable: false, own: false }; }
}
async function healthz(url, ms = 3000, host, own = false) {
  const result = await healthProbe(url, ms, host);
  return result.reachable && (!own || result.own);
}

export function systemTimezone() { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
export function guessLang() { return /^zh/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || '') ? 'zh' : 'en'; }
export function binDirOnPath(dir = DEFAULT_BIN_DIR) { return String(process.env.PATH || '').split(path.delimiter).some(p => path.resolve(p) === path.resolve(dir)); }

// ---------- 装之前：环境 ----------
// opts：setup 命令行的选项，用户指定了端口就检查指定的端口
export async function environment(opts = {}) {
  const c = []; const add = x => c.push(x);
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const platformOk = ['darwin', 'linux', 'win32'].includes(process.platform);
  add({ id: 'platform', ok: platformOk, level: 'required', detail: `${process.platform} ${os.arch()}${process.platform === 'linux' ? ` (${linuxPkg() || 'unknown package manager'})` : ''}`, fix: platformOk ? undefined : t('FolioPier AI supports macOS, Linux and Windows.') });
  add({ id: 'node', ok: nodeMajor >= 20, level: 'required', detail: `Node.js ${process.versions.node} (${tilde(which('node') || process.execPath)})`, fix: nodeMajor >= 20 ? undefined : (process.platform === 'darwin' ? 'brew install node' : IS_WIN ? 'winget install --id OpenJS.NodeJS.LTS -e' : t('Install Node.js 20 or newer: https://nodejs.org/en/download')) });
  const git = which('git');
  add({ id: 'git', ok: Boolean(git), level: 'recommended', detail: git ? tilde(git) : t('not found (needed for foliopier update)'), fix: git ? undefined : pkgFix('git') });
  const mgr = serviceManager();
  add({ id: 'service-manager', ok: mgr !== 'none', level: 'recommended', detail: mgr === 'launchd' ? t('launchd (starts when you log in)') : mgr === 'systemd' ? 'systemd --user' : mgr === 'startup' ? t('Windows Startup folder (starts when you sign in, no admin needed)') : t('none: FolioPier AI will run as a background process and will not come back after a reboot') });
  if (mgr === 'systemd') {
    const lg = lingerEnabled();
    add({ id: 'linger', ok: lg !== false, level: 'recommended', human: lg === false, detail: lg ? t('enabled: services keep running after you log out') : t('disabled: FolioPier AI stops when you log out (for example when an SSH session ends)'), fix: lg === false ? `sudo loginctl enable-linger ${os.userInfo().username}` : undefined });
  }
  const sys = TS.systemCli(); const st = sys ? TS.status({ cli: sys }) : null; const nm = TS.names(st);
  add({ id: 'tailscale', ok: st?.BackendState === 'Running', level: 'optional', detail: sys ? `${tilde(sys)} · ${st?.BackendState || t('not running')}${nm.fqdn ? ` · ${nm.fqdn}` : ''}` : t('not installed (only needed to open FolioPier AI from your phone or other devices)'), fix: sys ? (st?.BackendState === 'Running' ? undefined : t('Start Tailscale and log in')) : `https://tailscale.com/download${IS_WIN ? '/windows' : ''}`, human: Boolean(sys) && st?.BackendState !== 'Running' });
  if (process.platform === 'darwin' && readConfig().access === 'tailscale-node') {
    const go = which('go');
    add({ id: 'go', ok: Boolean(go), level: 'optional', detail: go ? tilde(go) : t('not found (only needed for --access tailscale-node on macOS)'), fix: go ? undefined : 'brew install go' });
  }
  const so = findSoffice();
  add({ id: 'libreoffice', ok: Boolean(so), level: 'optional', detail: so ? tilde(so) : t('not found: Word / PowerPoint files can be downloaded but not previewed'), fix: so ? undefined : pkgFix('office') });
  if (process.platform === 'darwin') {
    const sw = which('swiftc') || fs.existsSync(path.join(HOME, 'bin', 'pdfpages'));
    add({ id: 'pdf-pages', ok: Boolean(sw), level: 'optional', detail: sw ? t('swiftc available: PDFs are shown as page images') : t('swiftc not found: PDFs are rendered in the browser instead'), fix: sw ? undefined : pkgFix('pdftoppm') });
  } else {
    const pp = which('pdftoppm') && which('pdfinfo');
    add({ id: 'pdf-pages', ok: Boolean(pp), level: 'optional', detail: pp ? t('pdftoppm available: PDFs are shown as page images') : t('pdftoppm not found: PDFs are rendered in the browser instead'), fix: pp ? undefined : pkgFix('pdftoppm') });
    let cjk = IS_WIN; try { if (!IS_WIN) cjk = execFileSync('fc-list', [':lang=zh'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0; } catch {}
    if (!IS_WIN) add({ id: 'cjk-fonts', ok: cjk, level: 'optional', detail: cjk ? t('CJK fonts installed') : t('no CJK fonts: Chinese / Japanese text in Office previews would be missing'), fix: cjk ? undefined : pkgFix('cjk') });
  }
  const cfg = readConfig();
  // 和安装时（setup.mjs 的 optsFrom）算法一样：查的就是安装真正要用的端口
  const port = Number(opts.port || cfg.port || 4870), cport = Number(opts['content-port'] || cfg.contentPort || port + 1);
  // 每个端口各自看：是自己这套在用，或者是 v0.1 之前的旧版（不带 X-Mydash-Id，同一个家目录里有配置）：安装时会被替换
  const mineOn = async p => {
    if (await healthz(`http://127.0.0.1:${p}/healthz`, 800, undefined, true)) return true;
    if (!fs.existsSync(CONFIG_PATH)) return false;
    try { const r = await fetch(`http://127.0.0.1:${p}/healthz`, { signal: AbortSignal.timeout(800) }); return r.ok && !r.headers.get('x-mydash-id') && (await r.text()) === 'ok'; } catch { return false; }
  };
  for (const [id, p] of [['port', port], ['content-port', cport]]) {
    const s = await portState(p); const mine = s !== 'free' && await mineOn(p);
    add({ id, ok: s === 'free' || mine, level: 'required', detail: s === 'free' ? t('{port} is free', { port: p }) : mine ? t('{port} is used by FolioPier AI itself', { port: p }) : t('{port} is in use by another program', { port: p }), fix: s === 'free' || mine ? undefined : t('Pick other ports with --port and --content-port') });
  }
  add({ id: 'bin-dir', ok: binDirOnPath(), level: 'recommended', detail: binDirOnPath() ? t('{dir} is on PATH', { dir: tilde(DEFAULT_BIN_DIR) }) : t('{dir} is not on PATH', { dir: tilde(DEFAULT_BIN_DIR) }), fix: binDirOnPath() ? undefined : pathFix(DEFAULT_BIN_DIR) });
  const tz = systemTimezone();
  add({ id: 'timezone', ok: !/^(UTC|Etc\/UTC|Etc\/GMT)$/.test(tz), level: 'info', detail: tz, fix: /^(UTC|Etc\/UTC|Etc\/GMT)$/.test(tz) ? t('The system clock is UTC (common on servers). Ask the user for their timezone and pass --timezone, e.g. --timezone Europe/London') : undefined });
  add({ id: 'agents', ok: true, level: 'info', detail: installedAgentNames().join(', ') || t('none found') });
  add({ id: 'existing', ok: true, level: 'info', detail: fs.existsSync(CONFIG_PATH) ? t('already installed: {cfg}', { cfg: JSON.stringify({ access: cfg.access || accessMode(), lang: cfg.lang, url: baseUrl() }) }) : t('not installed yet') });

  const recommend = {
    access: cfg.access || (st?.BackendState === 'Running' ? 'tailscale' : 'local'),
    office: so ? 'yes' : 'no',
    lang: cfg.lang || guessLang(),
    timezone: cfg.timezone || tz,
  };
  return { checks: c, recommend, tailscale: { cli: sys, state: st?.BackendState || null, ...nm } };
}

// 数据目录有多少条目、占多少空间
function dataUsage() {
  let items = 0, bytes = 0;
  const walk = d => { let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of ents) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { if (e.name === 'meta.json') items++; try { bytes += fs.statSync(p).size; } catch {} } } };
  walk(DATA_DIR);
  return { items, bytes };
}

// ---------- 装之后：是否正常 ----------
export async function health() {
  const c = []; const add = x => c.push(x);
  const cfg = readConfig();
  const port = Number(process.env.MYDASH_PORT || cfg.port || 4870), cport = contentPort();
  const mode = accessMode(); const mgr = cfg.service || serviceManager();
  // 只看设备现在的名字下的转发：Tailscale 按「完整名字:端口」找转发，改名前的旧转发已经不生效。返回读到的转发（读不到是 null）
  const has = (entries, p, local, https) => (entries || []).some(e => e.port === p && e.target === `http://127.0.0.1:${local}` && e.https === https && e.listening);
  const checkForwarding = (tg, st) => {
    const entries = tg?.cli && st?.BackendState === 'Running' ? TS.serveEntries(tg, TS.names(st).fqdn) : null;
    const pub = mode === 'tailscale-node' ? 80 : Number(cfg.publicPort || 80);
    if (st?.BackendState === 'Running' && !entries) { add({ id: 'tailscale-serve', ok: false, level: 'required', detail: t('tailscale serve status could not be read'), fix: t('Check that Tailscale is working on this computer (tailscale serve status), then run foliopier doctor again.') }); return null; }
    const ok = has(entries, pub, port, false) && has(entries, cport, cport, false);
    add({ id: 'tailscale-serve', ok, level: 'required', detail: ok ? t('tailscale serve forwards :{pub} and :{cport}', { pub, cport }) : t('tailscale serve is not forwarding :{pub} and :{cport}', { pub, cport }),
      fix: ok ? undefined : t('Run foliopier setup install with the same access mode to restore both Tailscale forwards. Review any permission or device-approval steps it reports.') });
    return entries;
  };
  // tailnet 开了 HTTPS 证书没有；开了的话两个 HTTPS 转发在不在
  const checkHttpsForwards = (st, entries) => {
    if (st?.BackendState !== 'Running' || !entries) return;
    const domain = String(st.CertDomains?.[0] || '').replace(/\.$/, '');
    if (!domain) return add({ id: 'https', ok: false, level: 'recommended', human: true, detail: t('HTTPS is off for this tailnet, so FolioPier AI uses HTTP'), fix: t('The user turns on HTTPS Certificates on the DNS page of the Tailscale admin console ({url}); FolioPier AI switches to HTTPS within a minute.', { url: TS.TAILSCALE_DNS_ADMIN }) });
    const hp = Number(cfg.httpsPort || 443), hcp = httpsContentPort();
    const ok = has(entries, hp, port, true) && has(entries, hcp, cport, true);
    add({ id: 'https', ok, level: 'recommended', detail: ok ? t('HTTPS forwards :{hp} and :{hcp} ({url})', { hp, hcp, url: `https://${domain}${hp === 443 ? '' : ':' + hp}/` }) : t('HTTPS is on for this tailnet, but tailscale serve is not forwarding :{hp} and :{hcp}', { hp, hcp }),
      fix: ok ? undefined : t('While it runs, FolioPier AI adds them within a minute. If they stay missing, another service may be using those ports; see tailscale serve status.') });
  };
  add({ id: 'installed', ok: fs.existsSync(CONFIG_PATH), level: 'required', detail: fs.existsSync(CONFIG_PATH) ? tilde(CONFIG_PATH) : t('no config: FolioPier AI is not installed'), fix: fs.existsSync(CONFIG_PATH) ? undefined : t('Run ./setup.sh install from the FolioPier AI source folder') });
  const up = await healthz(`http://127.0.0.1:${port}/healthz`, 3000, undefined, true);
  add({ id: 'server', ok: up, level: 'required', detail: up ? t('running on 127.0.0.1:{port}', { port }) : t('not responding on 127.0.0.1:{port}', { port }), fix: up ? undefined : t('Check {log}; reinstall with ./setup.sh install', { log: tilde(path.join(HOME, 'logs')) }) });
  const cup = await healthz(`http://127.0.0.1:${cport}/healthz`, 3000, `127.0.0.1:${cport}`, true);
  add({ id: 'content-port', ok: cup, level: 'required', detail: cup ? t('running on 127.0.0.1:{port}', { port: cport }) : t('not responding on 127.0.0.1:{port}', { port: cport }), fix: cup ? undefined : t('Restart the service: foliopier setup install (same options as before)') });
  const installed = mgr !== 'none' && serviceInstalled('server', mgr);
  add({ id: 'service', ok: installed, level: 'recommended', detail: mgr === 'none' ? t('no service manager: started as a background process, will not survive a reboot') : mgr === 'launchd-boot' ? (installed ? `launchd · ${t('starts at boot, before anyone logs in')}` : t('set to start at boot, but the administrator step has not been run yet')) : `${mgr}${mgr === 'launchd' || mgr === 'startup' ? ' · ' + t('starts when you log in') : ''}`, fix: mgr === 'launchd-boot' && !installed ? `sudo ${path.join(cfg.binDir || DEFAULT_BIN_DIR, 'mydash')} service boot` : undefined });
  if (mgr === 'systemd') {
    const lg = lingerEnabled();
    add({ id: 'linger', ok: lg !== false, level: 'recommended', human: lg === false, detail: lg ? t('enabled') : t('disabled: FolioPier AI stops when you log out'), fix: lg === false ? `sudo loginctl enable-linger ${os.userInfo().username}` : undefined });
  }
  const url = automaticBaseUrl(cfg);
  if (mode === 'tailscale-node') {
    const tg = { cli: TS.NODE_BIN.cli, socket: TS.NODE_SOCKET };
    const st = fs.existsSync(tg.cli) ? TS.status(tg) : null;
    const auth = st?.AuthURL || (() => { try { return fs.readFileSync(path.join(TS.TS_DIR, 'auth-url.txt'), 'utf8').trim(); } catch { return ''; } })();
    add({ id: 'tailscale-node', ok: st?.BackendState === 'Running', level: 'required', human: st?.BackendState === 'NeedsLogin', detail: st ? `${st.BackendState}${st.Self?.DNSName ? ' · ' + st.Self.DNSName.replace(/\.$/, '') : ''}` : t('not running'), fix: st?.BackendState === 'NeedsLogin' && auth ? t('The user must open this link and approve the new device: {url}', { url: auth }) : st ? undefined : t('Reinstall with ./setup.sh install --access tailscale-node') });
    const real = st?.BackendState === 'Running' ? TS.names(st).short : null;
    if (st?.BackendState === 'Running') checkHttpsForwards(st, checkForwarding(tg, st));
    add({ id: 'tailscale-node-legacy', ok: true, level: 'info', detail: t('uses FolioPier AI’s own Tailscale device, which new installs no longer get'), fix: t('To use this computer’s own Tailscale instead (one device fewer, same tailnet), tap Move under Waiting on you on the home page, or run foliopier setup install --access tailscale.') });
    if (real && cfg.hostname && real !== cfg.hostname) add({ id: 'tailscale-node-name', ok: true, level: 'info', detail: t('called “{real}” in the tailnet, not “{h}”: another device probably has that name', { real, h: cfg.hostname }) });
  } else if (mode === 'tailscale') {
    const sys = TS.systemCli(); const tg = { cli: sys }; const st = sys ? TS.status(tg) : null;
    // 只在安装时记下的 tailnet 里转发（0.4.3 以前没记的：这个 tailnet 里已经有指向这一套端口的转发就算）
    const mine = st?.BackendState === 'Running' && !cfg.tailnet && (TS.serveEntries(tg, TS.names(st).fqdn) || []).some(e => [port, cport].some(p => e.target === `http://127.0.0.1:${p}`));
    if (st?.BackendState === 'Running' && !(cfg.tailnet ? TS.sameTailnet(cfg.tailnet, st) : mine)) {
      add({ id: 'tailscale-tailnet', ok: false, level: 'required', human: true, detail: t('this computer’s Tailscale is logged in to {tailnet}, which FolioPier AI was not set up for; nothing is forwarded there', { tailnet: TS.tailnetOf(st).suffix || TS.names(st).fqdn || '?' }),
        fix: t('Log back in to the right tailnet. To use this one instead, tap “Use this tailnet” under Waiting on you on the home page, or run foliopier setup install --access tailscale.') });
    } else checkHttpsForwards(st, checkForwarding(tg, st));
  }
  if (mode !== 'local') {
    const probe = await healthProbe(url + '/healthz', 4000);
    const reach = probe.reachable && probe.own;
    const wrongInstallation = probe.reachable && !probe.own;
    const local = `http://127.0.0.1:${port}/`;
    const sys = mode === 'tailscale-node' && !reach && !wrongInstallation ? TS.systemCli() : null;
    const offTailnet = mode === 'tailscale-node' && !reach && !wrongInstallation && (sys ? TS.status({ cli: sys }) : null)?.BackendState !== 'Running';
    add({ id: 'url', ok: reach, level: wrongInstallation ? 'required' : 'recommended',
      detail: wrongInstallation ? t('{url} does not point to this FolioPier AI installation.', { url }) : reach ? t('{url} opens from this machine', { url }) : t('{url} does not open from this machine', { url }),
      fix: reach ? undefined : wrongInstallation ? t('Use {local} on the hosting computer. Check its actual Tailscale machine name and Serve target; do not use another installation’s address.', { local }) : offTailnet ? t('This computer is not connected to the tailnet, so use {local} here. To open {url} here too, install Tailscale on this computer and log in to the same tailnet.', { local, url }) : t('Until this is fixed, use {local} here. Check that Tailscale is running on this machine; MagicDNS must be on for short names.', { local }) });
  }
  // 设置里改过的网络地址：新链接都用它，打不开就得说
  const custom = customBaseUrl(cfg);
  if (custom && custom !== url) {
    const problem = await checkNetworkAddress(custom, { installationId: INSTALL_ID, timeoutMs: 4000 });
    add({ id: 'custom-url', ok: !problem, level: 'recommended',
      detail: problem ? t('{url} (chosen in Settings) does not open this workbench, but new links use it', { url: custom }) : t('{url} (chosen in Settings) opens from this machine', { url: custom }),
      fix: problem ? t('Open Settings → HTTPS access → Edit address and choose “Use automatic address”.') : undefined });
  }
  // 版本：用服务每天查到的结果（doctor 自己不联网）
  const us = updateStatus();
  add({ id: 'update', ok: true, level: 'info', detail: !us.canCheck ? t('{v} · cannot look for new versions (not installed from a git checkout)', { v: us.current }) : us.available ? t('{cur} · version {v} is available', { cur: us.current, v: us.latest.version }) : us.checkedAt ? t('{v} · up to date', { v: us.current }) : t('{v} · not checked yet', { v: us.current }), fix: us.available ? 'mydash update' : undefined });
  if (cfg.lan) add({ id: 'lan', ok: true, level: 'info', detail: t('on: {urls} · {n} device logged in|on: {urls} · {n} devices logged in', { urls: lanUrls(port).join('  '), n: deviceCount() }), fix: t('Access code: foliopier lan') });
  const so = findSoffice(); const pr = pageRenderer();
  // macOS：直接用 /Applications 里的原版，后台转换看不到系统字体，中文会丢；setup 会准备带 Noto 字体的副本
  const rawMacLo = process.platform === 'darwin' && so && so.startsWith('/Applications/');
  const missingMacFonts = process.platform === 'darwin'
    && so === path.join(HOME, 'lo/LibreOffice.app/Contents/MacOS/soffice') && !macOfficeFontsReady(so);
  if (cfg.office === 'no') add({ id: 'office', ok: true, level: 'info', detail: t('Office previews are turned off (--office no)') });
  else add({
    id: 'office', ok: Boolean(so) && !rawMacLo && !missingMacFonts, level: 'optional',
    detail: !so ? t('LibreOffice not found: no Word / PowerPoint previews')
      : missingMacFonts ? t('LibreOffice is available, but some Chinese fonts are missing')
      : rawMacLo ? t('using LibreOffice from /Applications directly: Chinese text in previews may be missing') : tilde(so),
    fix: !so ? pkgFix('office') : rawMacLo || missingMacFonts ? 'foliopier setup install --office yes' : undefined,
  });
  add({ id: 'pdf-pages', ok: Boolean(pr), level: 'optional', detail: pr ? pr : t('no page renderer: PDFs are rendered in the browser'), fix: pr ? undefined : (process.platform === 'darwin' ? 'xcode-select --install && ./setup.sh install' : pkgFix('pdftoppm')) });
  const cli = which('foliopier') || which('mydash');
  add({ id: 'cli', ok: Boolean(cli), level: 'recommended', detail: cli ? tilde(cli) : t('the FolioPier AI command is not on PATH'), fix: cli ? undefined : pathFix(cfg.binDir || DEFAULT_BIN_DIR) });
  let writable = false; try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); writable = true; } catch {}
  const usage = dataUsage();
  add({ id: 'data', ok: writable, level: 'required', detail: `${tilde(DATA_DIR)} · ${t('{n} item|{n} items', { n: usage.items })} · ${(usage.bytes / 1048576).toFixed(0)} MB` });
  return { checks: c, url, access: mode, lang: lang() };
}

// 打印给人看
export function printChecks(checks) {
  const mark = x => x.ok ? '✓' : x.level === 'required' ? '✗' : x.level === 'info' ? '·' : '!';
  for (const x of checks) {
    process.stdout.write(`${mark(x)} ${x.id.padEnd(16)} ${x.detail}\n`);
    if (x.fix && (!x.ok || x.level === 'info')) process.stdout.write(`  ${' '.repeat(16)} → ${x.human ? t('(needs the user) ') : ''}${x.fix}\n`);
  }
}
export const allRequiredOk = checks => checks.every(x => x.ok || x.level !== 'required');
