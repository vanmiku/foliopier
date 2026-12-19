// 「在 Finder 中显示」：找到一个发布的文件在这台电脑上的原文件，交给系统的文件管理器（Finder、资源管理器、Linux 的默认文件管理器）。
// 只认这台电脑上发布的（别的电脑用令牌发来的、或者发布记录里的设备不是这台，路径指的是别处），
// 只给开在这台电脑上的浏览器用：从手机点，Finder 会在没人看的 Mac 上弹出来
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { readConfig } from './store.mjs';
import { which } from './sys.mjs';
import { ownTailscaleIps } from './tailscale.mjs';

const thisMachine = () => readConfig().machine || os.hostname();
const absolute = p => typeof p === 'string' && (path.isAbsolute(p) || path.win32.isAbsolute(p));
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return null; } };

// 这个版本里文件 rel 的原文件绝对路径；找不到就是 null（不保证它现在还在）
export function sourceOf(ver, rel) {
  if (!ver || ver.remote || (ver.host && ver.host !== thisMachine())) return null;
  const files = ver.files || [];
  const file = files.find(f => f.path === rel);
  if (!file) return null;
  if (absolute(file.src)) return file.src;
  // 记了 src 的版本里没有 src 的文件（从标准输入发布的）没有原文件，不去猜
  if (files.some(f => f.src)) return null;
  // 0.4.6 以前的版本只记了命令行上给的路径：一个文件对应同名的那个；文件夹里的按相对路径接上
  const sources = ver.sources || [];
  if (sources.includes('(stdin)') && !rel.includes('/')) return null;
  const local = sources.filter(absolute);
  const base = s => s.split(/[\\/]/).filter(Boolean).pop();
  const join = (dir, sub) => (path.win32.isAbsolute(dir) && !dir.startsWith('/') ? path.win32 : path.posix).join(dir, ...sub.split('/'));
  // 是不是文件夹：还在的看磁盘，不在了的按有没有扩展名猜
  const dir = s => isDir(s) ?? !/\.[^\\/.]+$/.test(base(s));
  if (!rel.includes('/')) for (const s of local) if (base(s) === rel && !dir(s)) return s;
  const dirs = local.filter(dir);
  if (sources.length === 1 && dirs.length === 1) return join(dirs[0], rel);
  // 两个同名文件夹：只认里面真有这个文件的那一个，都有或都没有就不猜
  const hits = dirs.filter(d => rel.startsWith(base(d) + '/')).map(d => join(d, rel.slice(base(d).length + 1)));
  if (hits.length === 1) return hits[0];
  const present = hits.filter(f => fs.existsSync(f));
  return present.length === 1 ? present[0] : null;
}

// 浏览器是不是就开在这台电脑上：
// - 直接连进来的（局域网开关打开时）：来源地址是这台电脑自己的网卡地址；
// - 经 127.0.0.1 进来的：没有 X-Forwarded-For 就是本机；经 Tailscale serve 转进来的看它记下的浏览器地址
//   （最后一个），只认这台电脑自己的 Tailscale 地址（别的网卡可能和别人的 tailnet 地址撞上）。
// 请求头数到了 Node 的上限时，后面的头会被丢掉，X-Forwarded-For 可能就在里面：一律不算本机
function interfaceAddresses() {
  const set = new Set();
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) set.add(bare(a.address));
  return set;
}
const bare = ip => String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '');
const loopback = ip => ip === '::1' || /^127\./.test(ip);
export function onThisComputer(req, { tailscaleIps = ownTailscaleIps(), addresses = interfaceAddresses() } = {}) {
  // 经中转来的请求也是从 127.0.0.1 连进来的，但浏览器在别处
  if (req?.mydashWhere === 'relay') return false;
  const limit = req?.socket?.server?.maxHeadersCount || 2000;
  if ((req?.rawHeaders?.length || 0) / 2 >= limit) return false;
  const remote = bare(req?.socket?.remoteAddress);
  if (!remote) return false;
  if (!loopback(remote)) return addresses.has(remote);
  const raw = req.headers?.['x-forwarded-for'];
  if (raw === undefined) return !req.headers?.['x-forwarded-host'] && !req.headers?.['x-forwarded-proto'];
  const forwarded = String(raw).split(',').map(bare).filter(Boolean);
  const client = forwarded.at(-1);
  return Boolean(client) && new Set([...tailscaleIps].map(bare)).has(client);
}

export function revealCommand(platform, file) {
  // 路径以「-」开头会被当成选项：前面加「--」
  if (platform === 'darwin') return { cmd: '/usr/bin/open', args: ['-R', '--', file] };
  // 资源管理器要 /select,"路径" 原样传过去（Node 自己加的引号它不认）；它成功时也常常返回 1，不看退出码
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [`/select,"${file}"`], verbatim: true, ignoreExit: true };
  return { cmd: 'xdg-open', args: [path.dirname(file)] };
}

// 打开文件管理器并选中这个文件。返回 { ok } 或 { error: 'gone' | 'unsupported' | 'failed' }
export async function reveal(file) {
  if (!absolute(file) || !fs.existsSync(file)) return { error: 'gone' };
  const c = revealCommand(process.platform, file);
  // 测试用：只记下要运行的命令，不真的弹出文件管理器
  if (process.env.MYDASH_TEST_REVEAL_LOG) { fs.appendFileSync(process.env.MYDASH_TEST_REVEAL_LOG, JSON.stringify(c) + '\n'); return { ok: true }; }
  if (process.platform === 'linux' && !which('xdg-open')) return { error: 'unsupported' };
  return await new Promise(resolve => {
    execFile(c.cmd, c.args, { timeout: 15_000, windowsHide: false, windowsVerbatimArguments: Boolean(c.verbatim) }, error => {
      if (error && error.code === 'ENOENT') return resolve({ error: 'unsupported' });
      if (error && !(c.ignoreExit && typeof error.code === 'number')) return resolve({ error: 'failed' });
      resolve({ ok: true });
    });
  });
}
