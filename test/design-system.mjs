// Design-system checks for the unified redesign (docs/design/unified-redesign.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// static/fonts before the redesign fonts were added (Geist, Geist Mono, OFL.txt), in bytes. Geist itself was removed later (Task 12).
const BASELINE_FONTS_BYTES = 145032;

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
function dirSize(rel) {
  let n = 0;
  for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name);
    n += e.isDirectory() ? dirSize(p) : fs.statSync(path.join(ROOT, p)).size;
  }
  return n;
}

test('ds.css exists and defines tokens', () => {
  const file = path.join(ROOT, 'static/ds.css');
  assert.ok(fs.existsSync(file), 'static/ds.css is missing');
  const css = read('static/ds.css'), light = tokens(block(css, ':root'));
  const names = ['navy', 'on-navy', 'on-navy-2', 'ground', 'paper', 'line', 'ink', 'ink-2', 'ink-3', 'signal', 'signal-fill', 'signal-ink', 'signal-tint', 'green', 'green-ink', 'amber', 'danger', 'annot',
    'font-ui', 'font-read', 'font-code', ...[12, 13, 14, 15, 17, 19, 24, 30].map(n => `t-${n}`), ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `s-${n}`), 'r-ctl', 'r-pop', 'r-sheet'];
  for (const n of names) assert.ok(light[`--fp-${n}`], `--fp-${n} is missing`);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(n => light[`--fp-s-${n}`]), ['4px', '8px', '12px', '16px', '24px', '32px', '48px', '64px']);
  assert.deepEqual(['ctl', 'pop', 'sheet'].map(n => light[`--fp-r-${n}`]), ['6px', '10px', '14px']);
  for (const c of ['fp-btn', 'fp-btn--primary', 'fp-btn--ghost', 'fp-btn--text', 'fp-btn--icon', 'fp-seg', 'fp-input', 'fp-row', 'fp-board', 'fp-dot', 'fp-dot--busy', 'fp-dot--idle', 'fp-dot--signal', 'fp-dot--muted', 'fp-badge', 'fp-sheet', 'fp-drawer', 'fp-toast', 'fp-empty', 'fp-skel', 'fp-annot'])
    assert.match(css, new RegExp(`\\.${c}(?![\\w-])`), `.${c} is missing`);
  assert.match(css, /\.fp-btn\[aria-busy=["']?true["']?\]/, '.fp-btn has no loading state');
});
test('every light token has a dark value', () => {
  const css = read('static/ds.css');
  const light = tokens(block(css, ':root')), dark = tokens(block(css, ':root[data-theme="dark"]'));
  for (const k of Object.keys(light).filter(k => k.startsWith('--fp-') && /^#/.test(light[k]))) assert.ok(dark[k], k);
});
test('text pairs meet WCAG AA in both themes', () => {
  for (const theme of ['light', 'dark']) for (const [fg, bg] of [['--fp-ink','--fp-ground'],['--fp-ink-2','--fp-ground'],['--fp-ink-3','--fp-ground'],['--fp-ink','--fp-paper'],['--fp-ink-3','--fp-paper'],['--fp-on-navy','--fp-navy'],['--fp-on-navy-2','--fp-navy'],['--fp-green','--fp-navy'],['--fp-amber','--fp-navy'],['--fp-signal-ink','--fp-signal-tint'],['--fp-green-ink','--fp-ground']])
    assert.ok(contrast(val(theme, fg), val(theme, bg)) >= 4.5, `${theme} ${fg} on ${bg}`);
});
test('white on signal fill is readable', () => assert.ok(contrast('#ffffff', val('light', '--fp-signal-fill')) >= 4.5));
test('self-hosted fonts stay within 15 MB', () => assert.ok(dirSize('static/fonts') - BASELINE_FONTS_BYTES <= 15 * 1024 * 1024));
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
