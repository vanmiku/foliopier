// Search results show plain text: Markdown's marks never reach the reader, and the hit stays in sight.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-search-'));
process.env.MYDASH_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { DATA_DIR } = await import('../lib/store.mjs');
const { search } = await import('../lib/search.mjs');

let n = 0;
// one published item with these files; returns what search() takes
function item(files) {
  const slug = `doc-${++n}`, dir = path.join(DATA_DIR, 'alpha', slug, 'v1');
  fs.mkdirSync(dir, { recursive: true });
  const list = Object.entries(files).map(([name, text]) => { fs.writeFileSync(path.join(dir, name), text); return { path: name, size: Buffer.byteLength(text) }; });
  return { project: 'alpha', slug, title: slug, updated: `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`, versions: [{ v: 1, files: list }] };
}
const one = (files, q) => search([item(files)], q)[0]?.snippet;

test('headings, emphasis, lists, quotes and links lose their marks', () => {
  assert.equal(one({ 'a.md': '## The **harbour** plan\n\n- [x] Book the *ferry* and [the pier](https://example.com/pier)\n> Quoted ~~old~~ line\n' }, 'ferry'),
    'The harbour plan Book the <mark>ferry</mark> and the pier Quoted old line');
});

test('a table row reads as words, and its separator row is gone', () => {
  const s = one({ 'a.md': '| Port | Berths |\n|:---|---:|\n| Lumen | 12 |\n| Tarn | 7 |\n' }, 'lumen');
  assert.equal(s, 'Port · Berths <mark>Lumen</mark> · 12 Tarn · 7');
});

test('code keeps its own characters, comments and tags do not show', () => {
  const s = one({ 'a.md': '<!-- check: true -->\nRun `make **all**` first, then <b>wait</b>.\n\n```sh\nmake pier\n```\n' }, 'make');
  assert.equal(s, 'Run <mark>make</mark> **all** first, then wait . <mark>make</mark> pier');
});

test('a hit inside a link address gives way to one the reader can see', () => {
  assert.match(one({ 'a.md': 'See [the notes](https://example.com/quay) for more.\n\nThe quay opens in May.\n' }, 'quay'), /The <mark>quay<\/mark> opens in May\./);
  // the only hit is the address: the original text is better than nothing
  assert.match(one({ 'a.md': 'See [the notes](https://example.com/jetty) for more.\n' }, 'jetty'), /example\.com\/<mark>jetty<\/mark>/);
});

test('plain text and code files are shown as they are, and what looks like HTML stays text', () => {
  assert.equal(one({ 'a.txt': '# not a heading: buoy | mast\n' }, 'buoy'), '# not a heading: <mark>buoy</mark> | mast');
  assert.equal(one({ 'a.md': 'The `<script>` tag near the winch &lt;img&gt;\n' }, 'winch'), 'The &lt;script&gt; tag near the <mark>winch</mark> &lt;img&gt;');
});

test('a long document is cut around the hit, with an ellipsis on each cut side', () => {
  const pad = 'A sentence about nothing in particular. '.repeat(40);
  const s = one({ 'a.md': `${pad}\n\n### Where the **lighthouse** stands\n\n${pad}` }, 'lighthouse');
  assert.match(s, /^…/); assert.match(s, /…$/); assert.match(s, /Where the <mark>lighthouse<\/mark> stands/);
  assert.doesNotMatch(s, /[#*]/);
  assert.ok(s.replace(/<\/?mark>/g, '').length <= 50 + 'lighthouse'.length + 70 + 2);
});

test('the excerpt never crosses into the next file', () => {
  assert.equal(one({ 'a.md': 'Only the anchor.\n', 'b.md': '# Second file\n' }, 'anchor'), 'Only the <mark>anchor</mark>.');
});
