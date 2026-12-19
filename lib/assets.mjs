// 样式和脚本：按内容算一个稳定的资源号，供经中转打开的页面按 /_a/<资源号>/… 取用，也能导出给中转方自己托管。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { clientDict } from './i18n.mjs';

const PDFJS_DIRS = ['build', 'cmaps', 'standard_fonts'];
const CLIENT_FILES = ['app.js', 'prompt-form.js', 'triage.js', 'sessions.js', 'delivery-ui.js', 'article-sessions.js', 'cmdk.js', 'doc-tools.js', 'pdf-view.mjs', 'share-owner.js'];

function filesUnder(root, rel = '') {
  const dir = rel ? path.join(root, rel) : root;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(root, r));
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

// 网址路径（vendor/…）到磁盘路径；第三方库只列白名单里的文件，pdfjs 展开三个目录
export function vendorFiles(appDir) {
  const nm = path.join(appDir, 'node_modules');
  const map = new Map([
    ['vendor/mermaid.min.js', path.join(nm, 'mermaid/dist/mermaid.min.js')],
    ['vendor/hljs/github.min.css', path.join(nm, 'highlight.js/styles/github.min.css')],
    ['vendor/hljs/github-dark.min.css', path.join(nm, 'highlight.js/styles/github-dark.min.css')],
  ]);
  const pdfjs = path.join(nm, 'pdfjs-dist');
  for (const dir of PDFJS_DIRS) {
    for (const rel of filesUnder(pdfjs, dir)) map.set(`vendor/pdfjs/${rel}`, path.join(pdfjs, ...rel.split('/')));
  }
  return map;
}

// 浏览器端用到的译文：只挑客户端脚本里 T('...') 用到的
export function clientI18n(appDir, l) {
  return `window.__LANG=${JSON.stringify(l)};window.__T=${JSON.stringify(clientDict(CLIENT_FILES.map(f => path.join(appDir, 'static', f)), l))};`;
}

// 资源号：static/ 全部文件、lib/locales/ 全部文件、vendorFiles 列出的文件，按相对路径排序，路径 + 原始字节一起做 sha256
export function assetId(appDir) {
  const entries = [];
  const staticDir = path.join(appDir, 'static');
  for (const rel of filesUnder(staticDir)) entries.push([`static/${rel}`, path.join(staticDir, ...rel.split('/'))]);
  const localesDir = path.join(appDir, 'lib', 'locales');
  for (const rel of filesUnder(localesDir)) entries.push([`lib/locales/${rel}`, path.join(localesDir, ...rel.split('/'))]);
  for (const [rel, abs] of vendorFiles(appDir)) entries.push([rel, abs]);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = crypto.createHash('sha256');
  // 缺的文件（比如某个第三方库没装）跳过，不让服务因此起不来
  for (const [rel, abs] of entries) {
    let bytes; try { bytes = fs.readFileSync(abs); } catch { continue; }
    hash.update(rel + '\0');
    hash.update(bytes);
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

// 写出中转方可以直接托管的目录：<_a/<资源号>/static/…、vendor/…、i18n/en.js、i18n/zh.js
export function exportAssets(appDir, outDir) {
  const id = assetId(appDir);
  const base = path.join(outDir, '_a', id);
  let files = 0;
  const write = (rel, bytes) => {
    const to = path.join(base, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (Buffer.isBuffer(bytes)) fs.writeFileSync(to, bytes);
    else if (fs.existsSync(bytes)) fs.copyFileSync(bytes, to);
    else return;
    files++;
  };
  const staticDir = path.join(appDir, 'static');
  for (const rel of filesUnder(staticDir)) write(`static/${rel}`, path.join(staticDir, ...rel.split('/')));
  for (const [rel, abs] of vendorFiles(appDir)) write(rel, abs);
  for (const l of ['en', 'zh']) write(`i18n/${l}.js`, Buffer.from(clientI18n(appDir, l), 'utf8'));
  return { id, files };
}
