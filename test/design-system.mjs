// Design-system checks for the unified redesign (docs/design/unified-redesign.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// Every top-level rule whose selector is exactly `selector`, joined.
function block(css, selector) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[};])\\s*${esc}\\s*\\{([^}]*)\\}`, 'g');
  return [...src.matchAll(re)].map(m => m[1]).join(';');
}
// Custom properties declared in a rule body: { '--name': 'value' }.
function tokens(body) {
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) out[m[1]] = m[2].trim();
  return out;
}
// A token's value in a theme, following var() references, from static/ds.css.
function val(theme, name, seen = new Set()) {
  const css = read('static/ds.css');
  const light = tokens(block(css, ':root'));
  const all = theme === 'dark' ? { ...light, ...tokens(block(css, ':root[data-theme="dark"]')) } : light;
  const v = all[name];
  assert.ok(v, `${theme}: ${name} is not defined`);
  assert.ok(!seen.has(name), `${theme}: ${name} refers to itself`);
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  return ref ? val(theme, ref[1], seen.add(name)) : v;
}
// WCAG 2 contrast ratio between two #rgb / #rrggbb colours.
function contrast(a, b) {
  const lum = hex => {
    let h = hex.replace('#', '');
    assert.match(h, /^([0-9a-f]{3}|[0-9a-f]{6})$/i, `not a hex colour: ${hex}`);
    if (h.length === 3) h = [...h].map(c => c + c).join('');
    const [r, g, bl] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
      .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('ds.css exists and defines tokens', () => {
  const file = path.join(ROOT, 'static/ds.css');
  assert.ok(fs.existsSync(file), 'static/ds.css is missing');
  const css = read('static/ds.css'), light = tokens(block(css, ':root'));
  const names = ['ground', 'paper', 'line', 'line-strong', 'hover', 'sel', 'ink', 'ink-2', 'ink-3',
    'signal', 'signal-fill', 'signal-fill-hover', 'signal-ink', 'on-signal',
    'amber', 'busy-tint', 'busy-ink', 'idle', 'green', 'green-ink', 'danger', 'annot',
    'rail', 'rail-hover', 'rail-sel', 'side', 'field', 'field-line', 'track', 'thumb', 'thumb-shadow', 'bubble', 'code-bg',
    'tool-claude', 'tool-codex', 'tool-antigravity', 'tool-workbuddy', 'tool-opencode', 'tool-deepseek', 'tool-openclaw', 'tool-grok', ...[0, 1, 2, 3, 4, 5, 6, 7].map(n => `p${n}`), 'shadow-pop', 'scrim',
    'font-ui', 'font-read', 'font-code', 'pop-bg', ...[12, 13, 14, 15, 17, 20, 22, 26].map(n => `t-${n}`),
    'tm-meta', 'tm-ui', 'tm-body', 'tm-title', 'read-size', 'read-lh', 'read-w',
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `s-${n}`), 'r-ctl', 'r-pop', 'r-sheet'];
  for (const n of names) assert.ok(light[`--fp-${n}`], `--fp-${n} is missing`);
  assert.deepEqual(['tm-meta', 'tm-ui', 'tm-body', 'tm-title', 'read-size', 'read-lh', 'read-w'].map(n => light[`--fp-${n}`]), ['12.5px', '13.5px', '16px', '24px', '17px', '1.85', '680px']);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(n => light[`--fp-s-${n}`]), ['4px', '8px', '12px', '16px', '24px', '32px', '48px', '64px']);
  assert.deepEqual(['ctl', 'pop', 'sheet'].map(n => light[`--fp-r-${n}`]), ['6px', '10px', '14px']);
  assert.equal(light['--fp-signal-tint'], undefined, '--fp-signal-tint is gone: selection is grey (--fp-sel)');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /--fp-signal-tint/);
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    assert.doesNotMatch(read('static/' + f), /--fp-signal-tint/, `${f} still uses --fp-signal-tint`);
  assert.equal(val('light', '--fp-paper'), val('light', '--fp-ground'));
  for (const c of ['fp-btn', 'fp-btn--primary', 'fp-btn--ghost', 'fp-btn--text', 'fp-btn--icon', 'fp-seg', 'fp-input', 'fp-row', 'fp-board', 'fp-dot', 'fp-dot--busy', 'fp-dot--idle', 'fp-dot--signal', 'fp-dot--muted', 'fp-badge', 'fp-pc', ...[0, 1, 2, 3, 4, 5, 6, 7].map(n => `fp-pc-${n}`), 'fp-pop', 'fp-sheet', 'fp-drawer', 'fp-toast', 'fp-empty', 'fp-skel', 'fp-annot'])
    assert.match(css, new RegExp(`\\.${c}(?![\\w-])`), `.${c} is missing`);
  assert.match(css, /\.fp-btn\[aria-busy=["']?true["']?\]/, '.fp-btn has no loading state');
  // the busy dot breathes, and stops under reduced motion
  assert.match(css, /@keyframes fp-breathe/);
  assert.match(css, /\.fp-dot--busy\s*\{[^}]*animation:[^;}]*fp-breathe/);
  assert.match(css, /prefers-reduced-motion:\s*reduce\)\s*\{[^]*?\.fp-dot--busy\s*\{\s*animation:\s*none/);
});
test('navy tokens are gone', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => /\.(css|js)$/.test(f)))
    assert.doesNotMatch(read('static/' + f), /--fp-(?:on-)?navy|--fp-ground-2|--fp-raised/, f);
});
// A var(--fp-x) with no definition is dropped at computed-value time, so a `font` shorthand or a border using it silently disappears.
test('every var(--fp-…) used in static css is defined', () => {
  const files = fs.readdirSync(path.join(ROOT, 'static')).filter(f => /\.(css|js)$/.test(f));
  const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const defined = new Set();
  for (const f of files) {
    const src = strip(read('static/' + f));
    for (const m of src.matchAll(/(--fp-[\w-]+)\s*:/g)) defined.add(m[1]);                 // css declarations
    for (const m of src.matchAll(/setProperty\(\s*['"](--fp-[\w-]+)['"]/g)) defined.add(m[1]);   // set from script
  }
  const missing = [];
  for (const f of files.filter(f => f.endsWith('.css')))
    for (const m of strip(read('static/' + f)).matchAll(/var\(\s*(--fp-[\w-]+)\s*[,)]/g)) if (!defined.has(m[1])) missing.push(`${f} ${m[1]}`);
  assert.deepEqual([...new Set(missing)], []);
});
test('type sizes in use are the round-2 scale', () => {
  const light = tokens(block(read('static/ds.css'), ':root'));
  const sizes = Object.keys(light).filter(k => /^--fp-t-\d+$/.test(k)).map(k => k.slice(7)).sort((a, b) => a - b);
  // 12 meta, 13 controls, 14 list titles, 15 the phone body, 17 reading, 20 / 22 / 26 headings (spec 3.2); nothing else
  assert.deepEqual(sizes, ['12', '13', '14', '15', '17', '20', '22', '26']);
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    for (const m of read('static/' + f).matchAll(/var\(--fp-t-(\d+)\)/g)) assert.ok(sizes.includes(m[1]), `${f} uses --fp-t-${m[1]}`);
});
test('font stacks match the spec verbatim', () => {
  assert.equal(val('light', '--fp-font-ui'), '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif');
  assert.equal(val('light', '--fp-font-code'), 'ui-monospace, "SF Mono", Menlo, monospace');
  assert.equal(val('light', '--fp-font-read'), val('light', '--fp-font-ui'));
});
test('only weights 400, 500 and 600', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    assert.doesNotMatch(read('static/' + f).replace(/\/\*[\s\S]*?\*\//g, ''), /font-weight:\s*(?:\d{3}(?<!400)(?<!500)(?<!600)\b|bold|bolder|lighter)|font:\s*(?:\d{3}(?<!400)(?<!500)(?<!600)|bold)\s/, f);
});
test('project colour is stable and spread over eight', async () => {
  const { projectColorIndex, projectChip } = await import('../lib/projcolor.mjs');
  assert.equal(projectColorIndex('alpha'), projectColorIndex('alpha'));
  assert.ok(new Set(['alpha', 'beta', 'test', 'gamma', 'delta', 'omega', 'kappa', 'sigma', 'zeta', 'eta'].map(projectColorIndex)).size >= 5);
  for (const n of ['alpha', '项目', '', 'x'.repeat(300)]) assert.ok(Number.isInteger(projectColorIndex(n)) && projectColorIndex(n) >= 0 && projectColorIndex(n) < 8);
  // fixed expected values, so that changing the algorithm cannot pass by changing the test in step (checked with an independent Python FNV-1a)
  for (const [n, i] of [['alpha', 0], ['beta', 6], ['test', 0], ['gamma', 5], ['项目', 7]]) assert.equal(projectColorIndex(n), i, n);
  // FNV-1a 32 bit over the UTF-8 bytes of "foliopier:" + name, modulo 8
  const fnv = s => { let h = 0x811c9dc5; for (const b of Buffer.from(s, 'utf8')) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; } return h; };
  for (const n of ['alpha', 'beta', '项目']) assert.equal(projectColorIndex(n), fnv('foliopier:' + n) % 8, n);
  assert.match(projectChip('alpha'), /^<i class="fp-pc fp-pc-[0-7]" aria-hidden="true"><\/i>$/);
});
test('a new project takes the colour the fewest projects use, and keeps it', async () => {
  const { projectColorIndex, projectColor, projectChip, loadProjectColors, assignProjectColors } = await import('../lib/projcolor.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-colours-')), file = path.join(dir, 'state', 'project-colors.json');
  try {
    assert.equal(assignProjectColors(['alpha', 'test']), false, 'nothing is stored before a file is named');
    assert.equal(projectColor('test'), projectColorIndex('test'));
    loadProjectColors(file);
    // alpha and test hash to the same colour: the more recent one keeps it, the other makes way
    assert.equal(projectColorIndex('alpha'), projectColorIndex('test'));
    assert.equal(assignProjectColors(['alpha', 'test']), true);
    assert.equal(projectColor('alpha'), 0); assert.equal(projectColor('test'), 1); assert.match(projectChip('test'), /fp-pc-1"/);
    // eight projects, eight colours; sixteen, each colour twice
    const names = ['alpha', 'test', ...Array.from({ length: 14 }, (_, i) => 'invented-' + i)];
    assignProjectColors(names.slice(0, 8)); assert.equal(new Set(names.slice(0, 8).map(projectColor)).size, 8);
    assignProjectColors(names);
    for (let c = 0; c < 8; c++) assert.equal(names.filter(n => projectColor(n) === c).length, 2, 'colour ' + c);
    // the order of the list never changes a colour that is given, and a restart reads the same ones
    const before = names.map(projectColor);
    assert.equal(assignProjectColors([...names].reverse()), false);
    loadProjectColors(file); assert.deepEqual(names.map(projectColor), before);
    // deleted projects do not count as used, but get their colour back when they return
    assignProjectColors(['alpha', 'newcomer']);
    assert.notEqual(projectColor('newcomer'), projectColor('alpha')); assert.equal(projectColor('newcomer'), projectColorIndex('newcomer') === 0 ? 1 : projectColorIndex('newcomer'));
    assert.deepEqual(names.map(projectColor), before);
    // a broken file and broken values fall back to the hash
    fs.writeFileSync(file, '{"alpha": 11, "beta": "2", "gamma": 3}'); loadProjectColors(file);
    assert.equal(projectColor('alpha'), projectColorIndex('alpha')); assert.equal(projectColor('beta'), projectColorIndex('beta')); assert.equal(projectColor('gamma'), 3);
    fs.writeFileSync(file, 'not json'); loadProjectColors(file); assert.equal(projectColor('gamma'), projectColorIndex('gamma'));
  } finally { loadProjectColors(''); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('no project colour looks like the signal orange', () => {
  const hue = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    return { h: d ? 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) : 0, s: max ? d / max : 0 }; };
  for (const theme of ['light', 'dark']) for (let i = 0; i < 8; i++) {
    const signal = hue(val(theme, '--fp-signal')), c = hue(val(theme, '--fp-p' + i));
    assert.ok(Math.abs(c.h - signal.h) > 15 || c.s < .55, `${theme} --fp-p${i}`);
  }
});
test('browser chrome colours follow the ground and the dark ground', async () => {
  const brand = await import('../lib/brand.mjs');
  assert.equal(brand.THEME_COLOR, '#FFFFFF');
  assert.equal(brand.GROUND_COLOR, '#FFFFFF');
  assert.equal(brand.THEME_COLOR_DARK, '#151516');
  assert.equal(brand.THEME_COLOR.toLowerCase(), val('light', '--fp-ground').toLowerCase());
  assert.equal(brand.THEME_COLOR_DARK.toLowerCase(), val('dark', '--fp-ground').toLowerCase());
  assert.doesNotMatch(read('lib/views.mjs'), /#060C13/i);
});
test('the mark: every icon file that is named exists, and the notification badge is a shape, not a filled square', () => {
  const named = [...(read('server.mjs') + read('lib/views.mjs') + read('static/sw.js')).matchAll(/static\/((?:icon|badge)[\w-]*\.(?:png|svg))/g)].map(m => m[1]);
  for (const f of ['icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'badge-96.png']) assert.ok(named.includes(f), `${f} is used`);
  for (const f of named) assert.ok(fs.statSync(new URL('../static/' + f, import.meta.url)).size > 500, f);
  assert.equal(read('static/icon.svg'), read('docs/brand/mark.svg'), 'the tab icon is the mark');
  assert.match(read('static/sw.js'), /badge: '\/static\/badge-96\.png'/);
  // Android paints the badge's opaque part in one colour: the drawing behind it must have no ground
  assert.match(read('docs/brand/mark-monochrome.svg'), /fill="none"/);
  for (const f of ['icon-180.png', 'icon-maskable-512.png']) assert.match(read('tools/brand-assets.py'), new RegExp(f.replace('.png', '')));
});
test('every light token has a dark value', () => {
  const css = read('static/ds.css');
  const light = tokens(block(css, ':root')), dark = tokens(block(css, ':root[data-theme="dark"]'));
  for (const k of Object.keys(light).filter(k => k.startsWith('--fp-') && /^#/.test(light[k]))) assert.ok(dark[k], k);
});
test('text pairs meet WCAG AA in both themes', () => {
  const pairs = [];
  for (const fg of ['--fp-ink', '--fp-ink-2']) for (const bg of ['--fp-ground', '--fp-side', '--fp-rail', '--fp-hover', '--fp-sel', '--fp-track']) pairs.push([fg, bg]);
  // ink-3 is for the content ground and the project column only; on the rail, hover and selection it reaches just 4.06-4.41 in light
  for (const bg of ['--fp-ground', '--fp-side']) pairs.push(['--fp-ink-3', bg]);
  for (const bg of ['--fp-ground', '--fp-side', '--fp-sel']) pairs.push(['--fp-signal-ink', bg]);
  pairs.push(['--fp-on-signal', '--fp-signal-fill'], ['--fp-on-signal', '--fp-signal-fill-hover'], ['--fp-busy-ink', '--fp-busy-tint'], ['--fp-green-ink', '--fp-ground']);
  // the popover surface carries text too; the grey hover and selected rows must not take the third ink
  for (const fg of ['--fp-ink', '--fp-ink-2', '--fp-ink-3']) pairs.push([fg, '--fp-pop-bg']);
  for (const theme of ['light', 'dark']) for (const [fg, bg] of pairs)
    assert.ok(contrast(val(theme, fg), val(theme, bg)) >= 4.5, `${theme} ${fg} on ${bg}`);
});
// The three tool marks sit on the content ground, the side column and their own 10-12% tint (agent tabs, session tags, source filter);
// Antigravity's blue is held to AA (4.5:1) on all of them in both themes, and differs clearly from the two older marks.
test('the edge of a field stands out from what is around it in both themes', () => {
  for (const theme of ['light', 'dark']) for (const on of ['--fp-ground', '--fp-paper', '--fp-side', '--fp-field'])
    assert.ok(contrast(val(theme, '--fp-field-line'), val(theme, on)) >= 3, `${theme}: --fp-field-line on ${on} is ${contrast(val(theme, '--fp-field-line'), val(theme, on)).toFixed(2)}:1`);
});

test('the Antigravity tool colour exists in both themes, passes AA and differs from the other two', () => {
  const mixOn = (fg, bg, p) => '#' + [1, 3, 5].map(i => Math.round(parseInt(fg.slice(i, i + 2), 16) * p + parseInt(bg.slice(i, i + 2), 16) * (1 - p)).toString(16).padStart(2, '0')).join('');
  for (const theme of ['light', 'dark']) {
    const fg = val(theme, '--fp-tool-antigravity');
    assert.match(fg, /^#[0-9a-f]{6}$/i, theme);
    for (const bgName of ['--fp-ground', '--fp-side']) {
      const bg = val(theme, bgName);
      assert.ok(contrast(fg, bg) >= 4.5, `${theme} on ${bgName}`);
      assert.ok(contrast(fg, mixOn(fg, bg, 0.12)) >= 4.5, `${theme} on its 12% tint over ${bgName}`);
    }
    assert.notEqual(fg.toLowerCase(), val(theme, '--fp-tool-claude').toLowerCase());
    assert.notEqual(fg.toLowerCase(), val(theme, '--fp-tool-codex').toLowerCase());
  }
  const css = read('static/app.css');
  for (const id of ['workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']) {
    for (const theme of ['light', 'dark']) {
      const fg = val(theme, `--fp-tool-${id}`);
      for (const bgName of ['--fp-ground', '--fp-side']) {
        const bg = val(theme, bgName);
        assert.ok(contrast(fg, bg) >= 4.5, `${theme} ${id} on ${bgName}`);
        assert.ok(contrast(fg, mixOn(fg, bg, 0.12)) >= 4.5, `${theme} ${id} on its 12% tint over ${bgName}`);
      }
    }
    assert.match(css, new RegExp(`--ag-${id}:\\s*var\\(--fp-tool-${id}\\)`));
    assert.match(css, new RegExp(`\\.ag-${id}\\s*\\{\\s*--ag:\\s*var\\(--ag-${id}\\)`));
    assert.match(css, new RegExp(`\\.article-agent-icon\\.ag-${id}\\s*\\{[^}]*var\\(--ag-${id}\\)`));
  }
  assert.match(css, /--ag-antigravity:\s*var\(--fp-tool-antigravity\)/);
  assert.match(css, /\.ag-antigravity\s*\{\s*--ag:\s*var\(--ag-antigravity\)/);
  assert.match(css, /\.article-agent-icon\.ag-antigravity\s*\{[^}]*var\(--ag-antigravity\)/);
});
test('white on signal fill is readable, also pressed and hovered', () => {
  // --fp-signal-fill-down is 78% of the fill mixed with black (ds.css, and .fp-badge:active)
  const down = hex => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.78).toString(16).padStart(2, '0')).join('');
  assert.match(block(read('static/ds.css'), ':root'), /--fp-signal-fill-down:\s*color-mix\(in srgb, var\(--fp-signal-fill\) 78%, #000\)/);
  for (const theme of ['light', 'dark']) for (const name of ['--fp-signal-fill', '--fp-signal-fill-hover'])
    assert.ok(contrast(val(theme, '--fp-on-signal'), val(theme, name)) >= 4.5, `${theme} ${name}`);
  for (const theme of ['light', 'dark']) assert.ok(contrast(val(theme, '--fp-on-signal'), down(val(theme, '--fp-signal-fill'))) >= 4.5, `${theme} pressed`);
});
test('popover surfaces lift in dark mode and the keys hint stays readable', () => {
  assert.equal(val('light', '--fp-pop-bg'), val('light', '--fp-ground'));
  assert.equal(val('dark', '--fp-pop-bg').toLowerCase(), val('dark', '--fp-bubble').toLowerCase());
  assert.notEqual(val('dark', '--fp-pop-bg').toLowerCase(), val('dark', '--fp-ground').toLowerCase());
  // ink-3 falls to 4.06:1 on --fp-sel, so text placed on selected or hovered grey uses ink-2
  assert.match(read('static/triage.css'), /\.fp-keys \{[^}]*inline-flex[^}]*color:\s*var\(--fp-ink-2\)/);
  assert.match(read('static/triage.css'), /\.fp-keys kbd \{[^}]*color:\s*var\(--fp-ink-2\)/);
  assert.match(read('static/doc.css'), /\.fp-files-pop a:is\(:hover, \[aria-current="page"\]\) small \{ color: var\(--fp-ink-2\)/);
});
test('icon button tips show at once on hover and keyboard focus', () => {
  const css = read('static/ds.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\[data-tip\]:is\(:hover, :focus-visible\)::after \{[^}]*content: attr\(data-tip\)[^}]*transition: none/);
  assert.match(css, /\[data-tip\]\[data-tip-align="end"\]:is\(:hover, :focus-visible\)::after \{ left: auto; right: 0/);
});
test('no web fonts ship with the app', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'static/fonts')), 'static/fonts still exists');
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    assert.doesNotMatch(read('static/' + f), /@font-face/, f);
});
test('css never uses prefers-color-scheme', () => { for (const f of ['static/ds.css', 'static/app.css', 'static/shell.css']) assert.doesNotMatch(read(f), /prefers-color-scheme/); });
// Printing from dark mode: one @media print block in ds.css puts every light colour token back, for both the workbench and
// the share reader (reading.css, doc.css and ds.css colour text with --fp-ink* directly, not the old --text names).
test('print uses the light colour tokens in both themes', () => {
  const css = read('static/ds.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const m = /@media print\s*\{\s*:root,\s*:root\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(m, 'ds.css has @media print { :root, :root[data-theme="dark"] { … } }');
  const light = tokens(block(read('static/ds.css'), ':root')), dark = tokens(block(read('static/ds.css'), ':root[data-theme="dark"]')), print = tokens(m[1]);
  for (const k of Object.keys(dark)) assert.equal(print[k], light[k], `print ${k} is the light value`);
  assert.match(m[1], /color-scheme:\s*light/);
  // it comes after the dark block, so it wins in dark mode
  assert.ok(m.index > css.indexOf(':root[data-theme="dark"] {'));
});
test('no berth vocabulary outside docs and tests', () => {
  const hits = [];
  const walk = rel => { for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name);
    if (e.isDirectory()) { if (!['node_modules', 'vendor'].includes(e.name)) walk(p); }
    else if (/\.(mjs|js|css|md|json)$/.test(e.name) && /泊位|\bberths?\b/i.test(read(p))) hits.push(p);
  } };
  for (const d of ['lib', 'static', 'bin', 'skills', 'welcome']) walk(d);
  if (/泊位|\bberths?\b/i.test(read('server.mjs'))) hits.push('server.mjs');
  assert.deepEqual(hits, []);
});
// lib/icon-set.mjs is the only place for line icons: every name used exists, nothing sets its own line width, no character plays an icon.
test('interface icons come from one set', async () => {
  const { DRAWING, UI, destinationIcon } = await import('../lib/icon-set.mjs');
  const { spriteHtml } = await import('../lib/icons.mjs');
  const files = [...fs.readdirSync(path.join(ROOT, 'lib')).filter(f => f.endsWith('.mjs')).map(f => `lib/${f}`),
    ...fs.readdirSync(path.join(ROOT, 'static')).filter(f => /\.(js|css)$/.test(f)).map(f => `static/${f}`)];
  const missing = [], used = new Set();
  for (const f of files) for (const m of read(f).matchAll(/\bUI\.([A-Za-z]+)|#fp_i_([A-Za-z]+)|\b(?:destinationIcon|inlineIcon|uiIcon)\('([A-Za-z]+)'\)/g)) {
    const name = m[1] || m[2] || m[3];
    used.add(name);
    if (!Object.hasOwn(DRAWING, name)) missing.push(`${f}: ${name}`);
  }
  assert.deepEqual(missing, []);
  for (const name of ['arrivals', 'needs', 'sessions', 'projects', 'settings']) { used.add(name); assert.match(destinationIcon(name), new RegExp(`#fp_i_${name}".*#fp_i_${name}_on"`)); }
  assert.deepEqual(Object.keys(DRAWING).filter(name => !used.has(name)), [], 'no drawing without a use');
  for (const [name, body] of Object.entries(DRAWING)) { assert.doesNotMatch(body, /stroke-width/, name); assert.match(UI[name], new RegExp(`#fp_i_${name}"`)); }
  assert.match(spriteHtml(), /id="fp_i_search"/);
  const css = files.filter(f => f.endsWith('.css')).map(f => [f, read(f).replace(/\/\*[\s\S]*?\*\//g, '')]);
  for (const [f, text] of css) {
    assert.doesNotMatch(text, /content:\s*"[‹›▾▸×✓]/, `${f}: a character stands in for an icon`);
    assert.equal((text.match(/stroke-width/g) || []).length, f === 'static/app.css' ? 1 : 0, `${f}: line width is set in .ic only`);
  }
});
