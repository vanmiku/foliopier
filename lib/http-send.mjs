// Sending a response: text bodies (send) and files (sendFile), gzipped when the browser accepts it. Moved out of server.mjs
// unchanged so that the header rules can be tested without starting a server.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream';
import { mimeOf } from './kinds.mjs';
import { PAGE_CSP } from './views.mjs';

// ---------- 压缩 ----------
// 文本类响应（页面、JSON、CSS、JS）超过 1 KB 且浏览器说得了 gzip 时压缩。手机走 Tailscale，首页 1.7 MB → 约 0.2 MB。
// 不压：SSE（text/event-stream）、范围/部分响应（Range 请求头也不压）、HEAD、已带 Content-Encoding 的（含 res.setHeader 设过的）、
// 超过 2 MiB 的动态响应（低级别也要几百毫秒 CPU）、内容端口的原始文件下载和 CSV 导航页。
// 用低压缩级别省 CPU；压缩在线程池里做，不堵事件循环。
const COMPRESSIBLE = /^(?:text\/html|application\/json|text\/css|(?:application|text)\/javascript)\b/i;
const GZIP_MIN = 1024;
const GZIP_DYNAMIC_MAX = Number(process.env.MYDASH_GZIP_DYNAMIC_MAX) || 2 * 1024 * 1024; // the variable is for the tests
export const NO_GZIP = Symbol('no gzip');
// gzip 的 q 值：明说的 gzip 优先于 *；q=0 就是不要
function acceptsGzip(req) {
  let gzip = null, star = null;
  for (const part of String(req?.headers?.['accept-encoding'] || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map(x => /^\s*q\s*=\s*(\d+(?:\.\d*)?|\.\d+)\s*$/.exec(x)).find(Boolean);
    const value = q ? Number(q[1]) : 1;
    if (name.trim() === 'gzip') gzip = value; else if (name.trim() === '*') star = value;
  }
  return (gzip ?? star ?? 0) > 0;
}
const hasHeader = (headers, name) => Object.keys(headers).some(k => k.toLowerCase() === name);
const dropHeader = (headers, name) => Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== name));
const withVary = headers => {
  const key = Object.keys(headers).find(k => k.toLowerCase() === 'vary');
  const current = key ? String(headers[key]) : '';
  if (/(^|,)\s*(accept-encoding|\*)\s*(,|$)/i.test(current)) return headers;
  return { ...headers, [key || 'Vary']: current ? current + ', Accept-Encoding' : 'Accept-Encoding' };
};
export function send(res, status, body, type = 'text/html; charset=utf-8', extraWithFlag = {}) {
  const { [NO_GZIP]: skip, ...extra } = extraWithFlag;
  const csp = type.startsWith('text/html') ? { 'Content-Security-Policy': PAGE_CSP } : {};
  let headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...csp, ...extra };
  const req = res.req;
  const eligible = !skip && COMPRESSIBLE.test(type) && ![204, 206, 304].includes(status)
    && !hasHeader(headers, 'content-encoding') && !res.hasHeader('content-encoding')
    && !hasHeader(headers, 'content-range') && !res.hasHeader('content-range');
  if (!eligible) { res.writeHead(status, headers); return res.end(body); }
  headers = withVary(headers);
  if (req?.method === 'HEAD' || req?.headers?.range || !acceptsGzip(req)) { res.writeHead(status, headers); return res.end(body); }
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  if (raw.length <= GZIP_MIN || raw.length > GZIP_DYNAMIC_MAX) { res.writeHead(status, headers); return res.end(body); }
  // one Content-Length, whatever its case or where it was set
  headers = dropHeader(headers, 'content-length'); res.removeHeader('content-length');
  zlib.gzip(raw, { level: 4 }, (err, gz) => {
    if (res.destroyed || res.writableEnded || res.headersSent) return;
    if (err || gz.length >= raw.length) { res.writeHead(status, { ...headers, 'Content-Length': raw.length }); return res.end(raw); }
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
    res.end(gz);
  });
}
// 静态文件（样式、脚本）的压缩结果按文件和版本记着，不用每次重压；总量和条数都有上限；同一个文件同时来几个请求只压一次
const gzFiles = new Map(), gzPending = new Map(); let gzBytes = 0;
const GZ_MAX_BYTES = 24 * 1024 * 1024, GZ_MAX_FILE = 8 * 1024 * 1024;
function gzipFile(abs, tag) {
  const key = abs + '|' + tag, hit = gzFiles.get(key);
  if (hit) { gzFiles.delete(key); gzFiles.set(key, hit); return Promise.resolve(hit); }
  if (gzPending.has(key)) return gzPending.get(key);
  const task = new Promise((resolve, reject) => zlib.gzip(fs.readFileSync(abs), { level: 5 }, (e, out) => e ? reject(e) : resolve(out)))
    .then(gz => {
      while (gzFiles.size && gzBytes + gz.length > GZ_MAX_BYTES) { const [k, v] = gzFiles.entries().next().value; gzFiles.delete(k); gzBytes -= v.length; }
      if (!gzFiles.has(key)) { gzFiles.set(key, gz); gzBytes += gz.length; }
      return gz;
    })
    .finally(() => gzPending.delete(key));
  gzPending.set(key, task);
  return task;
}

export async function sendFile(req, res, abs, { cache = 'no-cache', download = false, extra = {}, compress = false, handle = null } = {}) {
  // handle: an open file (a FileHandle) to send instead of opening `abs` again; closed here in every case
  const close = () => { handle?.close().catch(() => {}); };
  const stream = opts => handle ? handle.createReadStream(opts) : fs.createReadStream(abs, opts);
  let st;
  try { st = await (handle ? handle.stat() : fsp.stat(abs)); } catch { close(); return send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
  if (!st.isFile()) { close(); return send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  // a header in `extra` replaces ours of the same name whatever its case (one Content-Type, one Content-Length)
  const mine = {
    'Content-Type': mimeOf(abs), 'Cache-Control': cache, ETag: etag, 'Last-Modified': st.mtime.toUTCString(),
    'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
  const theirs = new Set(Object.keys(extra).map(k => k.toLowerCase()));
  const headers = { ...Object.fromEntries(Object.entries(mine).filter(([k]) => !theirs.has(k.toLowerCase()))), ...extra };
  if (download) {
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`;
    // Safari adds ".txt" to any text/plain download (notes.md -> notes.md.txt).
    // A download is only bytes to save, so other text files go out untyped.
    if (headers['Content-Type'] === 'text/plain; charset=utf-8' && !/\.txt$/i.test(abs)) headers['Content-Type'] = 'application/octet-stream';
  }
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  // 只有明说 compress 的（样式、脚本）才压；范围请求、下载、已带 Content-Encoding 的（含 extra 里任何大小写）不压
  let gzipped = false;
  if (compress && !download && !range && !req.headers.range && req.method !== 'HEAD' && COMPRESSIBLE.test(Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '') && !hasHeader(headers, 'content-encoding') && !res.hasHeader('content-encoding')) {
    Object.assign(headers, withVary(headers));
    if (st.size > GZIP_MIN && st.size <= GZ_MAX_FILE && acceptsGzip(req)) {
      gzipped = true;
      headers['Content-Encoding'] = 'gzip';
      // the compressed form has its own tag, made from whichever ETag goes out (ours or the route's, in any case)
      const key = Object.keys(headers).find(k => k.toLowerCase() === 'etag'), tag = key ? String(headers[key] ?? '') : '';
      if (tag) headers[key] = tag.endsWith('"') ? tag.slice(0, -1) + '-gz"' : tag + '-gz';
    }
  }
  // 304 only when the request names a tag and it is the one this response carries: an unconditional GET always gets the body
  const inm = req.headers['if-none-match'], tagKey = Object.keys(headers).find(k => k.toLowerCase() === 'etag'),
    tag = tagKey ? headers[tagKey] : undefined;
  if (inm && tag && inm === String(tag)) { close(); res.writeHead(304, headers); return res.end(); }
  if (gzipped) {
    let gz;
    // the cache of compressed bytes is keyed by the file's own size and time, never by a tag a route chose
    try { gz = await gzipFile(abs, etag + '-gz'); } catch { return send(res, 500, 'Server error', 'text/plain; charset=utf-8'); }
    res.writeHead(200, { ...dropHeader(headers, 'content-length'), 'Content-Length': gz.length });
    return res.end(gz);
  }
  if (range) {
    let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
    if (!range[1]) end = st.size - 1;
    if (start < 0) start = 0;
    if (start >= st.size || end < start) { close(); res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...dropHeader(headers, 'content-length'), 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') { close(); return res.end(); }
    return pipeline(stream({ start, end }), res, () => {});
  }
  res.writeHead(200, { ...dropHeader(headers, 'content-length'), 'Content-Length': st.size });
  if (req.method === 'HEAD') { close(); return res.end(); }
  pipeline(stream({}), res, () => {});
}
