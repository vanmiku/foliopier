// 检查译文是否齐全：代码里每个 t('...') / T('...') 的键都要在 lib/locales/zh.mjs 里有翻译；也列出没人用的旧键。
// 用法：node test/i18n-check.mjs [--missing-only]；有缺失时退出码为 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zh from '../lib/locales/zh.mjs';
import { KIND_LABEL } from '../lib/kinds.mjs';
import { CATEGORY_LABEL } from '../lib/categories.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ...['lib', 'lib/agent-adapters', 'bin'].flatMap(d => fs.readdirSync(path.join(ROOT, d)).filter(f => f.endsWith('.mjs')).map(f => path.join(ROOT, d, f))),
  path.join(ROOT, 'server.mjs'), path.join(ROOT, 'static', 'app.js'), path.join(ROOT, 'static', 'prompt-form.js'), path.join(ROOT, 'static', 'triage.js'), path.join(ROOT, 'static', 'sessions.js'), path.join(ROOT, 'static', 'delivery-ui.js'), path.join(ROOT, 'static', 'article-sessions.js'), path.join(ROOT, 'static', 'cmdk.js'), path.join(ROOT, 'static', 'pdf-view.mjs'), path.join(ROOT, 'static', 'share-owner.js'), path.join(ROOT, 'static', 'share-public.js'),
];
const used = new Map();
let leaks = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  // 浏览器脚本各有一份 T：用了带 '@@上下文' 的键，就得在显示前去掉它，否则英文界面会把整个键露出来
  if (f.includes(`${path.sep}static${path.sep}`) && /\bT\(\s*'[^'\n]*@@/.test(src) && !/indexOf\('@@'\)|replace\(\/@@/.test(src)) { leaks++; console.log(`context  ${path.relative(ROOT, f)}  T() shows the '@@' part of a key`); }
  for (const m of src.matchAll(/\b[tT]\(\s*'((?:[^'\\]|\\.)*)'/g)) if (m[1] !== '...') used.set(m[1].replace(/\\'/g, "'"), path.relative(ROOT, f));
}
for (const v of Object.values(KIND_LABEL)) used.set(v, 'lib/kinds.mjs');
for (const v of Object.values(CATEGORY_LABEL)) used.set(v, 'lib/categories.mjs');
const missing = [...used].filter(([k]) => !(k in zh));
const unused = Object.keys(zh).filter(k => !used.has(k));
for (const [k, f] of missing) console.log(`missing  ${f}  ${JSON.stringify(k)}`);
if (!process.argv.includes('--missing-only')) for (const k of unused) console.log(`unused   ${JSON.stringify(k)}`);
console.log(`${used.size} keys used, ${missing.length} missing, ${unused.length} unused`);
process.exit(missing.length || leaks ? 1 : 0);
