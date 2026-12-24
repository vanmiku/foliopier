// Links in documents that carry this workbench's own full address. All names here are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-own-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_BASE_URL', 'MYDASH_PORT', 'MYDASH_DATA']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const config = cfg => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
const CFG = { lang: 'en', access: 'tailscale', port: 4870, baseUrl: 'https://wb.made-up.ts.net', httpsUrl: 'https://wb.made-up.ts.net', tailnetNames: ['wb'], tailnetSuffix: 'made-up.ts.net', allowedHosts: ['wb', 'desk.example:8080'], formerNames: ['old-desk'], sharing: { publicUrl: 'https://wb.made-up.ts.net:8443' } };
config(CFG);
const { DATA_DIR } = await import('../lib/store.mjs');
const { ownPath, rememberNames, withOwnLinks } = await import('../lib/own-links.mjs');
const { renderFile } = await import('../lib/render.mjs');
const { messageRows } = await import('../lib/sessionviews.mjs');
const { resolveShareUrl } = await import('../lib/share-resources.mjs');
const item = (project, slug) => { const d = path.join(DATA_DIR, project, slug); fs.mkdirSync(path.join(d, 'v1'), { recursive: true }); fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ project, slug, versions: [{ v: 1 }] })); return d; };
item('garden', 'beds'); item('garden', '春播');

test('the present address becomes a path, whatever form it has', () => {
  for (const base of ['https://wb.made-up.ts.net', 'http://wb.made-up.ts.net', 'http://wb', 'https://WB.made-up.ts.net:443', 'http://127.0.0.1:4870', 'http://localhost:4870', 'http://desk.example:8080'])
    assert.equal(ownPath(base + '/p/garden/beds?v=2#soil'), '/p/garden/beds?v=2#soil', base);
  assert.equal(ownPath('https://wb.made-up.ts.net'), '/');
  assert.equal(ownPath('https://wb.made-up.ts.net/settings?section=notifications'), '/settings?section=notifications');
  assert.equal(ownPath('https://wb.made-up.ts.net/p/garden/not-here'), '/p/garden/not-here');
});

test('anything else stays as written', () => {
  for (const url of [
    'https://wb.made-up.ts.net:8443/s/abc', 'https://wb.made-up.ts.net:3000/p/garden/beds', 'http://localhost/p/garden/beds', 'http://localhost:3000/p/garden/beds', // other services on this computer
    'https://desk.example/p/garden/beds', 'https://other.made-up.ts.net/p/garden/beds', 'https://wb.another.ts.net/p/garden/beds', 'https://wb.example/p/garden/beds',
    'https://wb.made-up.ts.net/_fp/logout', 'https://wb.made-up.ts.net/api/items', 'https://wb.made-up.ts.net/s/abc', 'https://wb.made-up.ts.net//evil.example/p/x',
    'https://user@wb.made-up.ts.net/p/garden/beds', 'mailto:a@wb', '/p/garden/beds', 'beds.md', '',
  ]) assert.equal(ownPath(url), null, url);
});

test('a former name counts only for a document that is here', () => {
  for (const base of ['http://old-desk', 'https://old-desk.made-up.ts.net', 'http://mydash', 'http://foliopier']) {
    assert.equal(ownPath(base + '/p/garden/beds?v=1'), '/p/garden/beds?v=1', base);
    assert.equal(ownPath(base + '/p/garden'), '/p/garden', base);
    assert.equal(ownPath(base + '/p/garden/' + encodeURIComponent('春播')), '/p/garden/' + encodeURIComponent('春播'), base);
    for (const p of ['/p/garden/elsewhere', '/p/other/beds', '/', '/settings', '/p/garden/%2e%2e', '/p/..%2Fgarden/beds', '/p/%', ':3000/p/garden/beds']) assert.equal(ownPath(base + p), null, base + p);
  }
  assert.equal(ownPath('http://mydash.example/p/garden/beds'), null);
  assert.deepEqual(rememberNames({ formerNames: ['old-desk'], lang: 'en' }, ['WB', 'old-desk']), { formerNames: ['old-desk', 'wb'], lang: 'en' });
});

test('documents, conversations and answers link to the path and keep their text', async () => {
  const abs = path.join(home, 'note.md');
  fs.writeFileSync(abs, 'See [the beds](https://wb.made-up.ts.net/p/garden/beds?v=1&f=a.md), http://mydash/p/garden/beds and [elsewhere](https://example.com/p/garden/beds).\n\n`https://wb.made-up.ts.net/p/garden/beds`\n\n<a href="http://wb/p/garden/beds">raw</a>\n');
  const show = () => renderFile({ abs, rel: 'note.md', project: 'garden', slug: 'beds', v: 1, fileSet: new Set() });
  const { html } = await show();
  assert.match(html, /<a href="\/p\/garden\/beds\?v=1&amp;f=a\.md">the beds<\/a>/);
  assert.match(html, /<a href="\/p\/garden\/beds">http:\/\/mydash\/p\/garden\/beds<\/a>/);
  assert.match(html, /<a href="\/p\/garden\/beds">raw<\/a>/);
  assert.match(html, /href="https:\/\/example\.com\/p\/garden\/beds"/);
  assert.match(html, /<code>https:\/\/wb\.made-up\.ts\.net\/p\/garden\/beds<\/code>/);
  config({ ...CFG, baseUrl: 'http://127.0.0.1:4870', httpsUrl: '', tailnetNames: [], allowedHosts: [] });
  try { assert.match((await show()).html, /href="https:\/\/wb\.made-up\.ts\.net\/p\/garden\/beds\?/, 'a changed address is seen, not the kept rendering'); } finally { config(CFG); }

  assert.match(messageRows([{ kind: 'assistant', text: 'Done: https://wb.made-up.ts.net/p/garden/beds' }]), /<a href="\/p\/garden\/beds" target="_blank"[^>]*>https:\/\/wb/);
  const asks = withOwnLinks([{ id: 'a', reply: { text: 'See http://mydash/p/garden/beds or https://example.com/x' } }, { id: 'b' }]);
  assert.deepEqual(asks[0].reply.links, { 'http://mydash/p/garden/beds': '/p/garden/beds' });
  assert.deepEqual(asks[1], { id: 'b' });
});

test('a shared page shows none of these links, under any name, and its own document only for itself', () => {
  const snapshot = { project: 'garden', slug: 'beds', version: 1, main: 'note.md', files: [{ path: 'note.md' }], resources: ['note.md'] };
  const to = url => resolveShareUrl(url, { snapshot, rel: 'note.md', shareId: 'made-up' });
  for (const base of ['', 'https://wb.made-up.ts.net', 'http://mydash', 'http://old-desk', 'https://old-desk.made-up.ts.net']) {
    assert.equal(to(base + '/p/garden/beds'), '/s/made-up?f=note.md', base);
    for (const p of ['/p/garden/beds-2', '/p/garden/other', '/p/gone/away', '/settings']) assert.equal(to(base + p), '', base + p);
  }
  assert.equal(to('https://example.com/p/garden/other'), 'https://example.com/p/garden/other');
});
