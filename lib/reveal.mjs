// 「在 Finder 中显示」：找到一个发布的文件在这台电脑上的原文件，交给系统的文件管理器（Finder、资源管理器、Linux 的默认文件管理器）。
// 只认这台电脑上发布的（别的电脑用令牌发来的、或者发布记录里的设备不是这台，路径指的是别处），
// 只给开在这台电脑上的浏览器用：从手机点，Finder 会在没人看的 Mac 上弹出来
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readConfig } from './store.mjs';
import { which } from './sys.mjs';

const thisMachine = () => readConfig().machine || os.hostname();
const absolute = p => typeof p === 'string' && (path.isAbsolute(p) || path.win32.isAbsolute(p));

// 这个版本里文件 rel 的原文件绝对路径；找不到就是 null（不保证它现在还在）
export function sourceOf(ver, rel) {
  if (!ver || ver.remote || (ver.host && ver.host !== thisMachine())) return null;
  const file = (ver.files || []).find(f => f.path === rel);
  if (!file) return null;
  if (absolute(file.src)) return file.src;
  // 0.4.6 以前的版本只记了命令行上给的路径：一个文件对应同名的那个；文件夹里的按相对路径接上
  const sources = (ver.sources || []).filter(absolute);
  const base = s => s.split(/[\\/]/).filter(Boolean).pop();
  const join = (dir, sub) => (path.win32.isAbsolute(dir) && !dir.startsWith('/') ? path.win32 : path.posix).join(dir, ...sub.split('/'));
  for (const s of sources) if (base(s) === rel && !rel.includes('/')) return s;
  const looksLikeDir = s => !/\.[^\\/.]+$/.test(base(s));
  const dirs = sources.filter(looksLikeDir);
  if (sources.length === 1 && dirs.length === 1) return join(dirs[0], rel);
  for (const d of dirs) if (rel.startsWith(base(d) + '/')) return join(d, rel.slice(base(d).length + 1));
  return null;
}

// 浏览器是不是就开在这台电脑上：直接连 127.0.0.1，或者经 Tailscale serve 转进来、而它记下的浏览器地址（X-Forwarded-For 的最后一个）是这台电脑自己的
function ownAddresses() {
  const set = new Set(['127.0.0.1', '::1']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) set.add(a.address.toLowerCase().replace(/%.*$/, ''));
  return set;
}
const bare = ip => String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '');
const loopback = ip => ip === '::1' || /^127\./.test(ip);
export function onThisComputer(req) {
  const remote = bare(req?.socket?.remoteAddress);
  const own = ownAddresses();
  if (!loopback(remote)) return own.has(remote);
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',').map(bare).filter(Boolean);
  if (!forwarded.length) return true;
  const client = forwarded.at(-1);
  return loopback(client) || own.has(client);
}

export function revealCommand(platform, file) {
  if (platform === 'darwin') return { cmd: '/usr/bin/open', args: ['-R', file] };
  // 资源管理器要 /select,"路径" 原样传过去（Node 自己加的引号它不认）
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [`/select,"${file}"`], verbatim: true };
  return { cmd: 'xdg-open', args: [path.dirname(file)] };
}

// 打开文件管理器并选中这个文件。返回 { ok } 或 { error: 'gone' | 'unsupported' }
export function reveal(file) {
  if (!absolute(file) || !fs.existsSync(file)) return { error: 'gone' };
  const c = revealCommand(process.platform, file);
  // 测试用：只记下要运行的命令，不真的弹出文件管理器
  if (process.env.MYDASH_TEST_REVEAL_LOG) { fs.appendFileSync(process.env.MYDASH_TEST_REVEAL_LOG, JSON.stringify(c) + '\n'); return { ok: true }; }
  if (process.platform === 'linux' && !which('xdg-open')) return { error: 'unsupported' };
  try {
    const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: Boolean(c.verbatim) });
    child.on('error', () => {});
    child.unref();
    return { ok: true };
  } catch { return { error: 'unsupported' }; }
}
