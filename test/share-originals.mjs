// Visitors can download Markdown and plain-text originals when the share
// allows it. The Markdown they get matches the page: no front matter, no
// HTML comments.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-share-originals-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
const { updateConfig } = await import('../lib/store.mjs');
updateConfig(c => ({ ...c, sharing: { enabled: true } }));
const { publicMarkdown } = await import('../lib/share-resources.mjs');
const shares = await import('../lib/shares.mjs');
const { createShareHandler } = await import('../lib/share-server.mjs');
const { sharingItemPanel } = await import('../lib/share-owner-views.mjs');

const root = path.join(home, 'data', 'garden', 'plan', 'v1');
fs.mkdirSync(path.join(root, '_preview'), { recursive: true });
const md = [
  '---', 'cwd: /home/someone/private-folder', 'session: abc123', '---',
  '# Spring planting', '', 'Tomatoes go in after the last frost.', '<!-- ask the neighbour about the fence -->', '',
  '- [ ] Buy seeds <!-- check: test -f seeds.txt -->', '',
  '```html', '<!-- this comment is part of the example -->', '```', '',
  'Water twice a week.', '',
].join('\n');
const csv = 'plant,weeks\ntomato,8\n';
const write = (rel, body) => { fs.writeFileSync(path.join(root, rel), body); return { path: rel, size: Buffer.byteLength(body) }; };
const files = [
  { ...write('plan.md', md), kind: 'md' },
  { ...write('timing.csv', csv), kind: 'table' },
  { ...write('beds.pptx', 'PK slides'), kind: 'slides', preview: '_preview/beds.pptx.pdf' },
];
write('_preview/beds.pptx.pdf', '%PDF-1.4\n%%EOF\n');
const ver = { v: 1, main: 'plan.md', title: 'Spring planting', time: new Date().toISOString(), files };
fs.writeFileSync(path.join(root, '..', 'meta.json'), JSON.stringify({ project: 'garden', slug: 'plan', versions: [ver] }));
const server = http.createServer(createShareHandler());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(async () => { await new Promise(r => server.close(r)); fs.rmSync(home, { recursive: true, force: true }); });

async function visit(opts) {
  const { share, code } = await shares.createShare({ project: 'garden', slug: 'plan', main: 'plan.md', files: ['plan.md', 'timing.csv', 'beds.pptx'], title: 'Spring planting', ...opts });
  const login = await fetch(`${base}/s/${share.id}/unlock`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Mydash-Share': '1' }, body: JSON.stringify({ code }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { share, get: u => fetch(`${base}/s/${share.id}${u}`, { headers: { Cookie: cookie } }) };
}

test('the downloaded Markdown leaves out what the page never shows', () => {
  const out = publicMarkdown(md);
  assert.doesNotMatch(out, /private-folder|abc123|neighbour|check: test/);
  assert.match(out, /^# Spring planting\n/);
  assert.match(out, /Tomatoes go in after the last frost\./);
  assert.match(out, /- \[ \] Buy seeds \n/);
  assert.match(out, /```html\n<!-- this comment is part of the example -->\n```/);
  assert.match(out, /Water twice a week\./);
  assert.equal(publicMarkdown('Visible\n<!-- never closed\nhidden line\n'), 'Visible\n');
  assert.equal(publicMarkdown('~~~~\n<!-- kept -->\n~~~\nstill code <!-- kept -->\n~~~~\n'), '~~~~\n<!-- kept -->\n~~~\nstill code <!-- kept -->\n~~~~\n');
});

test('visitors download the Markdown and plain-text originals when allowed', async () => {
  const { get } = await visit({ allowOriginal: true });
  const page = await (await get('?f=plan.md')).text();
  assert.match(page, /href="\/s\/[a-f0-9]{32}\/original\?file=plan\.md&amp;v=1" download>Download original file</);
  const r = await get('/original?file=plan.md&v=1');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.equal(r.headers.get('content-disposition'), "attachment; filename*=UTF-8''plan.md");
  assert.equal(await r.text(), publicMarkdown(md));
  const table = await get('/original?file=timing.csv&v=1');
  assert.equal(await table.text(), csv);
  assert.equal((await get('/original?file=beds.pptx&v=1')).status, 404, 'Office originals stay private');
  assert.doesNotMatch(await (await get('?f=beds.pptx')).text(), /Download original file/);
  assert.equal((await get('/original?file=plan.md&v=2')).status, 409);
});

test('without permission there is no link and no download, and the owner can turn it off later', async () => {
  const off = await visit({ allowOriginal: false });
  assert.doesNotMatch(await (await off.get('?f=plan.md')).text(), /Download original file/);
  assert.equal((await off.get('/original?file=plan.md&v=1')).status, 403);
  const on = await visit({ allowOriginal: true });
  await shares.updateShare(on.share.id, { allowOriginal: false });
  assert.equal((await on.get('/original?file=plan.md&v=1')).status, 403);
});

test('the dialog offers the choice and new shares follow the PDF default', async () => {
  assert.match(sharingItemPanel({ project: 'garden', slug: 'plan' }, ver, 'plan.md'), /name="allowOriginal"[^>]*>Allow original file downloads/);
  const { share } = await shares.createShare({ project: 'garden', slug: 'plan', main: 'plan.md', files: ['plan.md'] });
  assert.equal(share.allowOriginal, shares.shareDefaults().pdf);
});
