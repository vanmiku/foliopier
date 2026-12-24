// Markdown emphasis next to CJK text and punctuation, and links whose address has spaces.
// All sentences here are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-md-cjk-'));
process.env.MYDASH_HOME = home;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const { markdownHtml } = await import('../lib/render.mjs');
const { Marked } = await import('marked');
const { cjkFriendly } = await import('../lib/markdown-cjk.mjs');

const md = src => markdownHtml(src);
// Text a reader sees: tags removed, and anything inside <code> kept as-is.
const visible = html => html.replace(/<a class="anchor"[^>]*>#<\/a>/g, '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const noStars = (html, what) => assert.doesNotMatch(visible(html), /\*/, `${what}: a literal * is still visible in ${html}`);

test('bold closes after CJK punctuation when a CJK letter follows', () => {
  const h = md('**先说清楚。**谁去接这个活要定下来。');
  assert.match(h, /<strong>先说清楚。<\/strong>谁去接这个活要定下来。/);
  noStars(h, 'closing after 。');
  const h2 = md('**建议：**周六先去。');
  assert.match(h2, /<strong>建议：<\/strong>周六先去。/);
  noStars(h2, 'closing after ：');
});

test('bold opens after a CJK letter when CJK punctuation follows', () => {
  const h = md('今天天气不错，大家的**「每周野餐」**照常举办。');
  assert.match(h, /的<strong>「每周野餐」<\/strong>照常举办。/);
  noStars(h, 'opening before 「');
  const h2 = md('图书馆最受欢迎的是**（周末借阅）**这一项。');
  assert.match(h2, /<strong>（周末借阅）<\/strong>这一项/);
  noStars(h2, 'full-width parentheses');
});

test('bold next to every common CJK punctuation mark', () => {
  for (const [open, close] of [['「', '」'], ['『', '』'], ['（', '）'], ['《', '》'], ['【', '】'], ['“', '”'], ['‘', '’']]) {
    const h = md(`前文**${open}重点${close}**后文。`);
    assert.match(h, new RegExp(`前文<strong>${open}重点${close}</strong>后文。`), `${open}${close}`);
  }
  for (const p of ['，', '。', '：', '；', '！', '？', '、']) {
    const h = md(`**这句话说完${p}**接下来另起一句。`);
    assert.match(h, new RegExp(`<strong>这句话说完${p}</strong>接下来另起一句。`), p);
  }
});

test('bold around ASCII punctuation that touches CJK text', () => {
  const h = md('第一站去看**"老图书馆的钟楼"**：一百多年前的建筑。');
  assert.match(h, /看<strong>&quot;老图书馆的钟楼&quot;<\/strong>：/);
  noStars(h, 'ASCII quotes');
  const h2 = md('先处理**(紧急)**事项，再处理其他的。');
  assert.match(h2, /处理<strong>\(紧急\)<\/strong>事项/);
  const h3 = md('**注意:**这里要小心。');
  assert.match(h3, /<strong>注意:<\/strong>这里要小心。/);
});

test('bold followed by a digit or Latin letter after CJK punctuation', () => {
  const h = md('**时间还没定。**上个月的通知给过参照。');
  assert.match(h, /<strong>时间还没定。<\/strong>上个月/);
  const h2 = md('**模型。**Maple 在两个周末上表现不同。');
  assert.match(h2, /<strong>模型。<\/strong>Maple/);
});

test('single * emphasis and ~~ strikethrough behave the same way', () => {
  const h = md('这是*「重点」*的内容。');
  assert.match(h, /这是<em>「重点」<\/em>的内容。/);
  const h2 = md('*说完了。*然后换话题。');
  assert.match(h2, /<em>说完了。<\/em>然后换话题。/);
  const h3 = md('旧方案是~~「先上线」~~已经废弃。');
  assert.match(h3, /旧方案是<del>「先上线」<\/del>已经废弃。/);
  const h4 = md('~~说完了。~~然后继续。');
  assert.match(h4, /<del>说完了。<\/del>然后继续。/);
});

test('nested emphasis', () => {
  const h = md('**外层先说清楚，*里面的「斜体」*再回到外层。**后面接着写。');
  assert.match(h, /<strong>外层先说清楚，<em>里面的「斜体」<\/em>再回到外层。<\/strong>后面接着写。/);
  noStars(h, 'nested');
  const h2 = md('***整句又粗又斜。***接下来。');
  assert.match(h2, /<em><strong>整句又粗又斜。<\/strong><\/em>接下来。/);
  const h3 = md('先看**「*甲方*」**再看**「乙方」**。');
  assert.match(h3, /<strong>「<em>甲方<\/em>」<\/strong>/);
  assert.match(h3, /<strong>「乙方」<\/strong>/);
});

test('two bold runs on one line pair up correctly', () => {
  const h = md('**建议：**先买面包。**提醒：**果汁还没买。');
  assert.match(h, /<strong>建议：<\/strong>先买面包。<strong>提醒：<\/strong>果汁还没买。/);
  noStars(h, 'two runs');
});

test('bold inside list items, headings and blockquotes', () => {
  const h = md('- **要点：**一条\n- 另一条的**「引号」**部分\n\n## 标题里的**「重点」**部分\n\n> 引用里**说完。**再继续\n');
  assert.match(h, /<li><strong>要点：<\/strong>一条<\/li>/);
  assert.match(h, /<li>另一条的<strong>「引号」<\/strong>部分<\/li>/);
  assert.match(h, /标题里的<strong>「重点」<\/strong>部分/);
  assert.match(h, /引用里<strong>说完。<\/strong>再继续/);
  noStars(h, 'blocks');
});

test('tables with CJK bold cells', () => {
  const h = md('| 地点 | 备注 |\n|---|---|\n| **建议：**先去 | 公园的**「草坪」**更大 |\n| 普通 | **结论。**成立 |\n');
  assert.match(h, /<td[^>]*><strong>建议：<\/strong>先去<\/td>/);
  assert.match(h, /<td[^>]*>公园的<strong>「草坪」<\/strong>更大<\/td>/);
  assert.match(h, /<td[^>]*><strong>结论。<\/strong>成立<\/td>/);
  noStars(h, 'table');
});

test('links inside bold', () => {
  const h = md('**详见[说明文档](https://example.com/a)。**然后继续。');
  assert.match(h, /<strong>详见<a href="https:\/\/example.com\/a">说明文档<\/a>。<\/strong>然后继续。/);
  const h2 = md('**[整段是链接](https://example.com/b)**，后面是正文。');
  assert.match(h2, /<strong><a href="https:\/\/example.com\/b">整段是链接<\/a><\/strong>，后面/);
  const h3 = md('[**加粗的链接文字。**接着是链接外](https://example.com/c)');
  assert.match(h3, /<a href="https:\/\/example.com\/c"><strong>加粗的链接文字。<\/strong>接着是链接外<\/a>/);
});

test('code spans and code blocks are left alone', () => {
  const h = md('命令里写 `**建议：**周六` 不是加粗，而这个**「真加粗」**是。');
  assert.match(h, /<code>\*\*建议：\*\*周六<\/code>/);
  assert.match(h, /<strong>「真加粗」<\/strong>/);
  const h2 = md('```\n**建议：**周六\n大家的**「每周野餐」**\n```\n');
  assert.match(h2, /\*\*建议：\*\*周六/);
  assert.doesNotMatch(h2, /<strong>/);
  const h3 = md('转义的 \\*\\*字面星号。\\*\\*后面 和**真的加粗。**后面');
  assert.match(h3, /\*\*字面星号。\*\*/);
  assert.match(h3, /<strong>真的加粗。<\/strong>后面/);
});

test('sanitizing still applies inside CJK emphasis', () => {
  const h = md('**点这里[坏链接](javascript:alert(1))。**然后继续。');
  assert.doesNotMatch(h, /javascript:/i);
  const h2 = md('**说明：**<script>alert(1)</script>然后继续。');
  assert.doesNotMatch(h2, /<script/i);
  assert.match(h2, /<strong>说明：<\/strong>/);
});

// ---- Latin text must keep CommonMark behaviour ----
const plain = new Marked({ gfm: true });
const withCjk = new Marked({ gfm: true }, cjkFriendly());
const forced = new Marked({ gfm: true }, cjkFriendly({ always: true }));

test('Latin sentences render exactly as before', () => {
  for (const s of ['2*3*4', 'snake_case_words and _em_ here', '**bold**text', 'a ** b', 'a * b * c', '**bold**: text', '*em*, text',
    'foo**"bar"**baz', '**“Hello”**world', '~~gone~~ and ~one~', '***both***', '**a *b* c**', 'a_b_c and a__b__c', '**Note.**Next', 'x*y*', '(**a**)', '**(a)**b']) {
    assert.equal(withCjk.parse(s), plain.parse(s), s);
    assert.equal(forced.parse(s), plain.parse(s), `forced: ${s}`);
  }
  assert.match(md('**bold**text'), /<strong>bold<\/strong>text/);
  assert.match(md('a ** b'), /a \*\* b/);
  assert.match(md('snake_case_words'), /snake_case_words/);
  assert.doesNotMatch(md('snake_case_words'), /<em>/);
});

test('wildcards such as name_* in Chinese prose stay literal', () => {
  const h = md('这里剥离 reader_*及其余的 shelf_numbers_reader_*保留字段，别的不动。');
  assert.match(h, /reader_\*及其余的 shelf_numbers_reader_\*保留字段/);
  assert.doesNotMatch(h, /<em>/);
  // path globs are punctuation on both sides, so CommonMark already pairs them with or without CJK text; unchanged
  assert.equal(withCjk.parse('只匹配 src/*.mjs 和 test/*.mjs 两类文件'), plain.parse('只匹配 src/*.mjs 和 test/*.mjs 两类文件'));
});

test('Latin inside a Chinese paragraph keeps CommonMark flanking where CJK is not involved', () => {
  const h = md('中文开头。 a ** b 中文结尾。');
  assert.match(h, /a \*\* b/);
  assert.doesNotMatch(h, /<strong>/);
  assert.match(md('中文里有 snake_case_words 这个词'), /snake_case_words/);
  assert.doesNotMatch(md('中文里有 snake_case_words 这个词'), /<em>/);
  assert.match(md('中文里有 **bold**text 这样写'), /<strong>bold<\/strong>text/);
  assert.match(md('中文里有 foo**"bar"**baz 这样写'), /foo\*\*&quot;bar&quot;\*\*baz/);
});

test('CJK-aware matching is a faithful CommonMark matcher on Latin input (differential fuzz)', () => {
  // mulberry32: a small seeded generator with a long period
  let a = 20261211;
  const rnd = n => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n); };
  const alphabet = ['a', 'b', '1', ' ', ' ', '*', '*', '*', '_', '~', '~', '.', ',', '(', ')', '"', '`', '!', '[', ']', '\\', '<', '>', '«', '£', '-', '&', '#', '\t'];
  let diffs = 0; let first = '';
  for (let i = 0; i < 120000; i++) {
    const len = 1 + rnd(24); let s = '';
    for (let j = 0; j < len; j++) s += alphabet[rnd(alphabet.length)];
    let x, y;
    try { x = plain.parse(s); } catch { continue; }
    try { y = forced.parse(s); } catch (e) { y = 'THROW ' + e.message; }
    if (x !== y) { diffs++; if (!first) first = JSON.stringify(s) + '\n  plain:  ' + x + '\n  forced: ' + y; }
  }
  assert.equal(diffs, 0, `${diffs} differences, first: ${first}`);
});

test('the known quirk cases that once differed from marked now match it', () => {
  for (const s of ['<**>*', 'a*_*,*', '**_*.*', 'x __*__ y*', '*a __b*c__ d*']) assert.equal(forced.parse(s), plain.parse(s), s);
});

// ---- Link addresses with spaces ----
test('a link address containing spaces becomes a link', () => {
  const h = markdownHtml('附件：[书单（PDF）](Reading List — Spring.pdf)；另见 [说明](notes/Two Words.md)。');
  assert.match(h, /<a href="[^"]*Reading%20List%20%E2%80%94%20Spring\.pdf[^"]*">书单（PDF）<\/a>/);
  assert.match(h, /<a href="[^"]*Two%20Words\.md[^"]*">说明<\/a>/);
  assert.doesNotMatch(visible(h), /\]\(/);
});

test('a spaced link address may contain balanced parentheses', () => {
  const h = markdownHtml('见 [合并版](材料/Library — Loan — Branch (list + form).pdf)。');
  assert.match(h, /<a href="[^"]*Branch%20\(list%20(?:\+|%2B)%20form\)\.pdf[^"]*">合并版<\/a>。/);
  assert.doesNotMatch(visible(h), /\]\(/);
});

test('link syntax that already worked is untouched', () => {
  const h = md('[普通](https://example.com/a) 和 [带标题](https://example.com/b "标题") 和 [尖括号](<a b.pdf>)');
  assert.match(h, /<a href="https:\/\/example.com\/a">普通<\/a>/);
  assert.match(h, /<a href="https:\/\/example.com\/b" title="标题">带标题<\/a>/);
  assert.match(h, /<a href="[^"]*a%20b\.pdf[^"]*">尖括号<\/a>/);
  // not links: no closing paren, or a stray quote that would make it a title
  assert.match(md('[不是链接](没有右括号'), /\[不是链接\]\(没有右括号/);
});

test('the spaced-link fallback leaves Latin prose alone, exactly as stock marked renders it', () => {
  for (const x of ['See [TODO](fix later) here', '[1](the second note)', '- [x](a b)', '[see](two words), then [more](and more)', 'x [a](b c d)']) {
    assert.equal(withCjk.parse(x), plain.parse(x), x);
    assert.doesNotMatch(markdownHtml(x), /<a href/, x);
  }
  // also inside a Chinese paragraph
  assert.doesNotMatch(markdownHtml('中文里写 [TODO](fix later) 这样'), /<a href/);
});

test('the spaced-link fallback applies to path-like addresses: with a slash or a file extension', () => {
  for (const [x, re] of [
    ['[a](My File.pdf)', /<a href="[^"]*My%20File\.pdf[^"]*">a<\/a>/],
    ['[a](Two Words.docx)', /Two%20Words\.docx/],
    ['[a](notes Final.md)', /notes%20Final\.md/],
    ['![图](a b.png)', /<img [^>]*src="[^"]*a%20b\.png[^"]*"/],
    ['[a](dir/two words)', /dir\/two%20words/],
  ]) assert.match(markdownHtml(x), re, x);
});

// ---- Timing: nothing here may backtrack badly ----
const ms = fn => { const t = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t) / 1e6; };
// The budget catches a regex blow-up (the original SPACED_LINK bug took ~9 s on 100k blanks) without failing
// on a busy machine: best of two runs, 1 s ceiling. Normal runs take well under 20 ms.
const BUDGET_MS = 1000;
const underBudget = (name, input) => {
  markdownHtml('预热 **一下。**再来 [a](b c.pdf)');
  const took = Math.min(ms(() => markdownHtml(input)), ms(() => markdownHtml(input)));
  assert(took < BUDGET_MS, `${name}: ${took.toFixed(1)} ms`);
};

test('SPACED_LINK: a long run of blanks after "](" does not backtrack quadratically', () => {
  underBudget('100k spaces', '[x](' + ' '.repeat(100000));
  underBudget('100k tabs', '[x](' + '\t'.repeat(100000));
  underBudget('100k spaces in a CJK paragraph', '这一段是中文。[x](' + ' '.repeat(100000));
  underBudget('words', '[x](' + 'a '.repeat(50000));
  underBudget('unbalanced parens', '[x](' + '(a'.repeat(50000));
  underBudget('many open brackets (label part)', '['.repeat(50000));
  underBudget('long label never closed', '[a'.repeat(50000) + '](b c.pdf)');
  underBudget('long label inside a CJK paragraph', '中' + '[a'.repeat(50000));
});

test('emphasis scanners: long runs and alternations stay fast inside CJK text', () => {
  // `*` and `~` runs are matched with a single-class regex (no overlap); marked's own per-delimiter rescan
  // is quadratic, so sizes here are small enough to be well inside the budget while still catching a regex blow-up
  underBudget('* run', '中' + '*'.repeat(3000) + '文');
  underBudget('* alternation', '中 *文 '.repeat(500));
  underBudget('** alternation', '中 **文 '.repeat(500));
  underBudget('~ run', '中' + '~'.repeat(3000) + '文');
  underBudget('~~ alternation', '中 ~~文 '.repeat(500));
  underBudget('__*__ skip pattern', '中' + '__a*b'.repeat(2000));
  underBudget('long Latin text with one CJK char', 'a'.repeat(200000) + '中');
});

// ---- Every place that parses Markdown uses the same rules ----
test('a todo block uses the CJK rules too', () => {
  const h = markdownHtml('```todo\n- [ ] **要做的事。**然后继续 [书单](Reading List.pdf)\n- [ ] 大家的**「每周野餐」**先办\n```\n');
  assert.match(h, /<strong>要做的事。<\/strong>然后继续/);
  assert.match(h, /<a href="[^"]*Reading%20List\.pdf[^"]*">书单<\/a>/);
  assert.match(h, /大家的<strong>「每周野餐」<\/strong>先办/);
  assert.doesNotMatch(visible(h), /\*\*/);
});

test('public share snapshots find images whose address has spaces', async () => {
  const { buildShareSnapshot } = await import('../lib/share-resources.mjs');
  const root = path.join(home, 'data', 'sharep', 'shares', 'v1');
  fs.mkdirSync(root, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4boAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(root, 'main.md'), '# 报告\n\n![图](a b.png)\n\n![另一张](plain.png)\n');
  fs.writeFileSync(path.join(root, 'a b.png'), png);
  fs.writeFileSync(path.join(root, 'plain.png'), png);
  fs.writeFileSync(path.join(root, '..', 'meta.json'), JSON.stringify({ project: 'sharep', slug: 'shares', versions: [{ v: 1, main: 'main.md', title: 'T', time: new Date().toISOString(),
    files: ['main.md', 'a b.png', 'plain.png'].map(p => ({ path: p, size: fs.statSync(path.join(root, p)).size })) }] }));
  const snap = buildShareSnapshot({ project: 'sharep', slug: 'shares', main: 'main.md', files: ['main.md'], version: 1 });
  assert(snap.resources.includes('a b.png'), JSON.stringify(snap.resources));
  assert(snap.resources.includes('plain.png'));
});

test('session message rendering uses the CJK rules too', async () => {
  const sv = await import('../lib/sessionviews.mjs');
  const html = sv.messageRows([{ kind: 'assistant', text: '**建议：**周六先去。' }], 'claude');
  assert.match(html, /<strong>建议：<\/strong>周六先去。/);
});

test('table cells say how much room they need, so a narrow column never breaks a word', () => {
  const h = md('| Tool | Answers | Note |\n|---|:---:|---|\n| Wombat | 能 | 周末先去公园，再决定要不要带伞和水壶，回来以后写一段话。 |\n| Kiwi `a-long-path/inside` | 只提醒，不回答 | x |');
  assert.match(h, /<th>Tool<\/th>/);                                            // headers carry no class
  assert.match(h, /<td class="cell-s">Wombat<\/td>/);                          // one short word stays on one line
  assert.match(h, /<td class="cell-s" align="center">能<\/td>|<td align="center" class="cell-s">能<\/td>/);
  assert.match(h, /<td class="cell-l">周末先去公园/);                            // a sentence gets the widest minimum
  assert.match(h, /<td class="cell-[ml]">Kiwi <code>/);
});
