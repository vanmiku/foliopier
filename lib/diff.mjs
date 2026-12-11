// 版本对比：按行比较（Myers 算法），改了的行里再按词标出具体改动（中文按字）。
import { t } from './i18n.mjs';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 一次完整对比（含词级高亮）共享预算，不让小而完全不同的文件耗尽 Web 服务内存。
const budgetForDiff = () => ({ bytes: 32 * 1024 * 1024, work: 2_000_000 });
// 返回 [{ op: '=' | '-' | '+', a?: index, b?: index }]；超出预算返回 null。
export function diffSeq(a, b, eq = (x, y) => x === y, budget = budgetForDiff()) {
  const n = a.length, m = b.length, max = n + m;
  const v = new Int32Array(2 * max + 2); const trace = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    if ((budget.bytes -= v.byteLength) < 0) return null;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      if (--budget.work < 0) return null;
      let x = (k === -d || (k !== d && v[k - 1 + max] < v[k + 1 + max])) ? v[k + 1 + max] : v[k - 1 + max] + 1;
      let y = x - k;
      while (x < n && y < m && eq(a[x], b[y])) { if (--budget.work < 0) return null; x++; y++; }
      v[k + max] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  // 回溯出编辑步骤
  const out = []; let x = n, y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vv = trace[d]; const k = x - y;
    const prevK = (k === -d || (k !== d && vv[k - 1 + max] < vv[k + 1 + max])) ? k + 1 : k - 1;
    const px = vv[prevK + max], py = px - prevK;
    while (x > px && y > py) { out.push({ op: '=', a: --x, b: --y }); }
    if (d > 0) { if (x === px) out.push({ op: '+', b: --y }); else out.push({ op: '-', a: --x }); }
  }
  while (x > 0 && y > 0) out.push({ op: '=', a: --x, b: --y });
  return out.reverse();
}

const tokens = s => String(s).match(/\s+|[㐀-鿿豈-﫿]|[A-Za-z0-9_]+|[^\sA-Za-z0-9_㐀-鿿]/g) || [];
// 一对改动的行：标出词级差异
function inline(oldLine, newLine, budget) {
  const a = tokens(oldLine), b = tokens(newLine);
  if (a.length * b.length > 400_000) return [esc(oldLine), esc(newLine)];
  let o = '', n = '';
  const steps = diffSeq(a, b, undefined, budget);
  if (!steps) return [esc(oldLine), esc(newLine)];
  for (const s of steps) {
    if (s.op === '=') { o += esc(a[s.a]); n += esc(b[s.b]); }
    else if (s.op === '-') o += `<del>${esc(a[s.a])}</del>`;
    else n += `<ins>${esc(b[s.b])}</ins>`;
  }
  const merge = x => x.replace(/<\/ins><ins>/g, '').replace(/<\/del><del>/g, '');
  return [merge(o), merge(n)];
}

// 渲染对比视图：context 行上下文，其余没变的折叠起来
export function renderDiff(oldText, newText, { fromV, toV, context = 3, focusQuote = '' } = {}) {
  const old = String(oldText).replace(/\r\n/g, '\n');
  const A = old.split('\n'), Bv = String(newText).replace(/\r\n/g, '\n').split('\n');
  if (A.length + Bv.length > 40_000) return { html: `<p class="diff-big">${t('This file is too large to compare.')}</p>`, added: 0, removed: 0, limited: true };
  const budget = budgetForDiff();
  const steps = diffSeq(A, Bv, undefined, budget);
  if (!steps) return { html: `<p class="diff-big">${t('The changes are too extensive to compare here. Read the two versions separately.')}</p>`, added: 0, removed: 0, limited: true };
  let added = 0, removed = 0;
  const quote = focusQuote.trim().replace(/\r\n/g, '\n');
  const at = quote ? old.indexOf(quote) : -1;
  const focus = at >= 0 && old.indexOf(quote, at + 1) < 0 ? old.slice(0, at).split('\n').length - 1 : -1;
  const rows = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.op === '=') { rows.push({ k: '=', html: esc(A[s.a]), focus: s.a === focus }); continue; }
    // 一段连续的删除 + 新增：成对的行做词级对比
    const dels = [], adds = [];
    while (i < steps.length && steps[i].op !== '=') { (steps[i].op === '-' ? dels : adds).push(steps[i]); i++; }
    i--;
    removed += dels.length; added += adds.length;
    const pairs = Math.min(dels.length, adds.length);
    const changed = dels.slice(0, pairs).map((s, j) => inline(A[s.a], Bv[adds[j].b], budget));
    for (let j = 0; j < dels.length; j++) rows.push({ k: '-', html: j < pairs ? changed[j][0] : esc(A[dels[j].a]), focus: dels[j].a === focus });
    for (let j = 0; j < adds.length; j++) rows.push({ k: '+', html: j < pairs ? changed[j][1] : esc(Bv[adds[j].b]) });
  }
  const near = new Array(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.k !== '=' || r.focus) for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) near[j] = true; });
  const line = r => `<div${r.focus ? ' id="review-quote"' : ''} class="dl dl-${r.k === '+' ? 'add' : r.k === '-' ? 'del' : 'eq'}"><span class="dn">${r.k === '=' ? '' : r.k === '+' ? '+' : '−'}</span><span class="dt">${r.html || ' '}</span></div>`;
  let html = ''; let skip = [];
  const flush = () => { if (!skip.length) return; html += `<details class="diff-skip"><summary>${t('{n} unchanged line|{n} unchanged lines', { n: skip.length })}</summary>${skip.map(line).join('')}</details>`; skip = []; };
  rows.forEach((r, i) => { if (near[i]) { flush(); html += line(r); } else skip.push(r); });
  flush();
  if (!added && !removed) html = `<p class="diff-same">${t('No changes in this file between v{a} and v{b}.', { a: fromV, b: toV })}</p>`;
  return { html: `<div class="diff">${html}</div>`, added, removed, ...(focus >= 0 && (added || removed) ? { focused: true } : {}) };
}
