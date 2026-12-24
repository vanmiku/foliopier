// 全文搜索：每个条目最新版本里能读成文字的文件（Markdown、文本、代码、JSON、表格，网页去掉标签）。
// 文字按条目缓存在内存里，条目更新了才重新读。
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, latest } from './store.mjs';
import { kindOf } from './kinds.mjs';

const TEXT_KINDS = new Set(['md', 'text', 'code', 'json', 'table', 'html']);
const cache = new Map();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function decode(buf) { try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { try { return new TextDecoder('gb18030').decode(buf); } catch { return ''; } } }
function itemText(m) {
  const id = `${m.project}/${m.slug}`; const hit = cache.get(id);
  if (hit && hit.updated === m.updated) return hit;
  const l = latest(m); let text = ''; const parts = []; let budget = 2 * 1024 * 1024;
  for (const f of l.files) {
    if (f.path.startsWith('_') || !TEXT_KINDS.has(kindOf(f.path)) || budget <= 0) continue;
    let s = '';
    try { const fd = fs.openSync(path.join(DATA_DIR, m.project, m.slug, `v${l.v}`, ...f.path.split('/')), 'r'); const buf = Buffer.alloc(Math.min(f.size, 400 * 1024, budget)); fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd); s = decode(buf); } catch { continue; }
    if (kindOf(f.path) === 'html') s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
    s = s.replace(/[ \t]+/g, ' ');
    text += '\n'; parts.push({ from: text.length, to: text.length + s.length, md: kindOf(f.path) === 'md' });
    text += s; budget -= s.length;
  }
  const out = { updated: m.updated, text, low: text.toLowerCase(), parts };
  cache.set(id, out);
  return out;
}

// ---------- 摘要：命中处前后的一小段。Markdown 的记号（#、**、表格的竖线、链接地址……）不露给用户看 ----------
const HIT = '\uE000';   // 占住命中处的位置，去掉记号后照样找得到；私用区字符，正文里不会有（有的话先去掉）
const inlineMd = s => s
  .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1').replace(/!?\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
  .replace(/<(https?:[^>\s]+)>/g, '$1').replace(/<\/?[a-z][^>\n]*>/gi, ' ')
  .replace(/\*\*|~~/g, '').replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, '$1$2').replace(/(^|[^\w])__?(?!\s)([^_\n]+?)__?(?!\w)/g, '$1$2')
  .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1');
const lineMd = s => {
  if (/^\s*(`{3,}|~{3,})/.test(s) || /^\s*([-*_]\s*){3,}$/.test(s) || /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(s)) return '';
  let x = s.replace(/^\s*(>\s?)+/, '').replace(/^\s*#{1,6}\s+/, '').replace(/^\s*[-*+]\s+/, '').replace(/^\s*(\d+[.)]\s+)?\[[ xX]\]\s+/, '$1');
  if (/^\s*\|/.test(x)) x = x.trim().replace(/^\||(?<!\\)\|$/g, '').replace(/\s*(?<!\\)\|\s*/g, ' · ');
  // 行内代码里的字照原样留着，只去掉反引号
  return x.split(/(`[^`\n]+`)/).map((p, i) => (i % 2 ? p.slice(1, -1) : inlineMd(p))).join('');
};
const plain = md => md.replace(/<!--[\s\S]*?(-->|$)/g, ' ').split('\n').map(lineMd).filter(l => l.trim()).join(' ');
const entities = s => s.replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (all, k) => ({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[k]);
const BEFORE = 50, AFTER = 70, AROUND = 300;
// 半个表情（代理对的一半）不留在两头
const cut = (s, a, b) => s.slice(a, b).replace(/^[\uDC00-\uDFFF]/, '').replace(/[\uD800-\uDBFF]$/, '');

function excerpt(it, term) {
  let at = it.low.indexOf(term); const first = at;
  // 命中的可能是链接地址、注释里的字，去掉记号就没了：换下一处；都不行就给第一处的原文
  for (let tries = 0; at >= 0 && tries < 8; tries++, at = it.low.indexOf(term, at + 1)) {
    const part = it.parts.find(p => at >= p.from && at < p.to); if (!part) break;
    let from = Math.max(part.from, at - AROUND), to = Math.min(part.to, at + term.length + AROUND);
    // 从整行开始，不从半个链接、半行表格开始；一行特别长时从空格处开始
    if (from > part.from) { const nl = it.text.indexOf('\n', from), sp = it.text.indexOf(' ', from); if (nl >= 0 && nl < at) from = nl + 1; else if (sp >= 0 && sp < at) from = sp + 1; }
    if (to < part.to) { const nl = it.text.lastIndexOf('\n', to); if (nl > at + term.length) to = nl; }
    const raw = it.text.slice(from, at).replaceAll(HIT, '') + HIT + it.text.slice(at, to).replaceAll(HIT, '');
    const s = entities(part.md ? plain(raw) : raw).replace(/\s+/g, ' ').trim(), i = s.indexOf(HIT);
    if (i < 0 || !s.slice(i + 1).toLowerCase().startsWith(term)) continue;
    const text = s.slice(0, i) + s.slice(i + 1), a = Math.max(0, i - BEFORE), b = Math.min(text.length, i + term.length + AFTER);
    return { text: cut(text, a, b).trim(), before: a > 0 || from > part.from, after: b < text.length || to < part.to };
  }
  const a = Math.max(0, first - BEFORE), b = Math.min(it.text.length, first + term.length + AFTER);
  return { text: cut(it.text, a, b).replace(/\s+/g, ' ').trim(), before: a > 0, after: b < it.text.length };
}

// 返回 [{ m, hits, snippet }]：所有词都出现的条目，按出现次数排
export function search(items, q, { limit = 30 } = {}) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(x => x.length >= 1).slice(0, 6);
  if (!terms.length || terms.join('').length < 2) return [];
  const out = [];
  for (const m of items) {
    const it = itemText(m); const hay = it.low;
    if (!terms.every(w => hay.includes(w))) continue;
    let hits = 0; for (const w of terms) { let i = -1; while ((i = hay.indexOf(w, i + 1)) >= 0 && hits < 999) hits++; }
    const near = excerpt(it, terms[0]);
    let snip = esc(near.text);
    for (const w of terms) snip = snip.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), x => `<mark>${x}</mark>`);
    out.push({ m, hits, snippet: (near.before ? '…' : '') + snip + (near.after ? '…' : '') });
  }
  out.sort((a, b) => b.hits - a.hits || String(b.m.updated).localeCompare(String(a.m.updated)));
  return out.slice(0, limit);
}
