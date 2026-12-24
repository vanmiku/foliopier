// 经中转访问：一个连接程序在这台电脑上把远处浏览器的请求转到 127.0.0.1，每个请求带登记时发的令牌。
// 工作台只存令牌的摘要；令牌对上了，请求就按「中转」对待（server.mjs 的 gate），权限同 tailnet 设备，管这台电脑的事除外。
// 登记只能在这台电脑的命令行里做（foliopier relay add），网页上改不了。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME, readConfig, updateConfig } from './store.mjs';
import { t } from './i18n.mjs';

export const RELAY_HEADER = 'x-foliopier-relay';
export const RELAY_CONTENT_HEADER = 'x-foliopier-relay-content';
// 留给中转方放自己页面的路径前缀，工作台永不使用（server.mjs 对它一律回 404）
export const RESERVED_PREFIX = '/_fp/';

const STORE = path.join(HOME, 'state', 'relays.json');
const TOKEN_RE = /^fpr_[A-Za-z0-9_-]{43}$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const fail = (code, message) => Object.assign(new Error(message), { code });

// 登记只由命令行改（加、删、换令牌），每次在锁里重新读再写，两个命令同时跑也不会把删掉的令牌写回来。
// 服务端只读这个文件；「最近使用」另存在 relays-used.json，服务端写它不会碰到登记本身。
const USED = path.join(HOME, 'state', 'relays-used.json');
const LOCK = STORE + '.lock';
function load() { try { const list = JSON.parse(fs.readFileSync(STORE, 'utf8')).relays; return Array.isArray(list) ? list : []; } catch { return []; } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function mutate(fn) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  const start = Date.now();
  for (;;) {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx', mode: 0o600 }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(LOCK); const pid = Number(fs.readFileSync(LOCK, 'utf8'));
        if (!(pid > 0 && pidAlive(pid)) || Date.now() - st.mtimeMs > 30_000) { fs.rmSync(LOCK, { force: true }); continue; }
      } catch (err) { if (err.code === 'ENOENT') continue; }
      if (Date.now() - start > 10_000) throw fail('LOCKED', t('Another relay command is running. Try again in a moment.'));
      pause(50);
    }
  }
  try { const list = load(); const r = fn(list); writeJson(STORE, { relays: list }); return r; }
  finally { fs.rmSync(LOCK, { force: true }); }
}
const usedKey = x => `${x.name}\n${x.created}`;
function loadUsed() { try { const j = JSON.parse(fs.readFileSync(USED, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } }

// 中转的公开地址：只能是 https（测试用的 127.0.0.1 / localhost 可以是 http），不带路径、查询、片段和用户名
function checkOrigin(value) {
  let u; try { u = new URL(String(value || '')); } catch { throw fail('ORIGIN', t('The relay address must be a full https:// address, such as https://relay.example.')); }
  const loopback = u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !loopback) || u.pathname !== '/' || u.search || u.hash || u.username || u.password || /[?#]/.test(String(value)))
    throw fail('ORIGIN', t('The relay address must be a full https:// address, such as https://relay.example.'));
  return u.origin;
}
// 账号页：中转方自己的页面，只能放在保留前缀下面，而且是同一个地址里的路径
function checkAccountUrl(value) {
  const v = String(value || '');
  if (!v) return '';
  if (!v.startsWith(RESERVED_PREFIX) || v.includes('//') || v.includes('..') || !/^[A-Za-z0-9._~\/-]+$/.test(v))
    throw fail('ACCOUNT_URL', t('The account page must be a path under {prefix}, such as {prefix}account.', { prefix: RESERVED_PREFIX }));
  return v;
}

export function addRelay({ name, origin, accountUrl = '' } = {}) {
  const n = String(name || '');
  if (!NAME_RE.test(n)) throw fail('NAME', t('A relay name uses lowercase letters, digits and dashes (at most 40), such as my-relay.'));
  const o = checkOrigin(origin), a = checkAccountUrl(accountUrl);
  const token = 'fpr_' + crypto.randomBytes(32).toString('base64url');
  // 0.6.1 及以前加通知渠道时会顺手存下 linkBase: 'auto'（那时等于「中转地址」）。还没有登记过中转，就不是用户选的：登记第一个时去掉，按自动处理
  if (!load().length && readConfig().notify?.linkBase === 'auto') updateConfig(c => { const { linkBase: _auto, ...notify } = c.notify; return { ...c, notify }; });
  // 同名再登记等于换令牌：旧的那条去掉，新的排在最后（通知链接用最后登记的那个）
  mutate(list => {
    for (let i = list.length - 1; i >= 0; i--) if (list[i]?.name === n) list.splice(i, 1);
    list.push({ name: n, origin: o, accountUrl: a, hash: hash(token), created: new Date().toISOString() });
  });
  return { name: n, origin: o, accountUrl: a, token };
}
export function listRelays() {
  const used = loadUsed();
  return load().map(({ hash: _h, lastUsed: _l, ...x }) => ({ ...x, ...(typeof used[usedKey(x)] === 'string' ? { lastUsed: used[usedKey(x)] } : {}) }));
}
export function removeRelay(name) {
  return mutate(list => { const before = list.length; for (let i = list.length - 1; i >= 0; i--) if (list[i]?.name === name) list.splice(i, 1); return before - list.length; });
}

// 请求头里的令牌 → 登记信息（对不上返回 null）
export function relayFor(token) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null;
  const h = Buffer.from(hash(token), 'hex'); const list = load();
  const hit = list.find(x => typeof x.hash === 'string' && x.hash.length === 64 && crypto.timingSafeEqual(Buffer.from(x.hash, 'hex'), h));
  if (!hit) return null;
  // 最近使用另存（最多每小时写一次），不改登记文件
  const used = loadUsed(), k = usedKey(hit);
  if (!used[k] || Date.now() - Date.parse(used[k]) > 3600_000) {
    const live = new Set(list.map(usedKey)); for (const key of Object.keys(used)) if (!live.has(key)) delete used[key];
    used[k] = new Date().toISOString(); try { writeJson(USED, used); } catch {}
  }
  return { name: hit.name, origin: hit.origin, accountUrl: hit.accountUrl || '', created: hit.created };
}

// 中转在每个请求里带来的网页文档地址（HTML、SVG 在那里运行）：只认不带路径的 https 地址
export function relayContentOrigin(value) {
  if (typeof value !== 'string' || !value) return null;
  let u; try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username || u.password || /[?#]/.test(value)) return null;
  return u.origin;
}
// 通知里的链接用哪个中转：最后登记的那个
export function relayLinkOrigin() { const list = load(); return list.length ? list[list.length - 1].origin : null; }
// 登记文件有没有变（撤销后断开中转已经打开的实时刷新）。每次写都换一个文件（改名），所以 inode 也算上
export function relaysVersion() { try { const s = fs.statSync(STORE); return `${s.mtimeMs}:${s.ino}:${s.size}`; } catch { return 'none'; } }

// ---------- 命令行：foliopier relay add | ls | rm ----------
export function cmdRelay(pos, opts) {
  const sub = pos[0];
  const out = (r, text) => { if (opts.json) process.stdout.write(JSON.stringify(r) + '\n'); else process.stdout.write(text + '\n'); if (r.ok === false) process.exitCode = 1; };
  const usage = t('Usage: foliopier relay add <name> --origin <https://address> [--account-url /_fp/<path>] | ls | rm <name>');
  if (readConfig().remote) return out({ ok: false, error: 'remote-client', fix: t('Run this on the computer that hosts FolioPier AI.') }, t('This is a remote publishing client. Run this on the computer that hosts FolioPier AI.'));
  if (sub === 'add') {
    try {
      const r = addRelay({ name: pos[1], origin: opts.origin, accountUrl: opts['account-url'] || '' });
      return out({ ok: true, ...r, human: [t('Give the token to the relay\'s connector on this computer. It is shown only this once.')] },
        t('Relay “{name}” at {origin}. Its token (shown only once):', r) + `\n  ${r.token}\n` + t('The connector on this computer sends it with every request in the {header} header.', { header: 'X-FolioPier-Relay' }) + '\n' + t('Anyone who can use the relay can use this workbench: make sure the relay asks for a login.'));
    } catch (e) {
      if (!e.code) throw e;
      return out({ ok: false, error: e.code, fix: e.message }, e.message + '\n' + usage);
    }
  }
  if (sub === 'ls' || sub === undefined) {
    const list = listRelays();
    return out({ ok: true, relays: list }, list.length ? list.map(x => `${x.name}  ${x.origin}${x.accountUrl ? '  ' + x.accountUrl : ''}  ${t('created {d}', { d: x.created.slice(0, 10) })}${x.lastUsed ? ' · ' + t('last used {d}', { d: x.lastUsed.slice(0, 16).replace('T', ' ') }) : ''}`).join('\n') : t('No relays. Add one with: foliopier relay add <name> --origin <https://address>'));
  }
  if (sub === 'rm') {
    if (!pos[1]) return out({ ok: false, error: 'NAME', fix: usage }, usage);
    const n = removeRelay(pos[1]);
    return out(n ? { ok: true, removed: n } : { ok: false, error: 'not-found', fix: t('See the names with: foliopier relay ls') }, n ? t('Removed relay “{name}”. Its token no longer works.', { name: pos[1] }) : t('No relay named “{name}”.', { name: pos[1] }));
  }
  return out({ ok: false, error: 'usage', fix: usage }, usage);
}
