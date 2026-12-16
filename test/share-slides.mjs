// Slides and other Office documents that are shown through their PDF layout
// preview can be shared. Visitors get the preview PDF; the original file is
// never part of the public snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-share-slides-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
const { buildShareSnapshot, shareResourcePath, sharedAsOriginal } = await import('../lib/share-resources.mjs');
const { sharingItemPanel } = await import('../lib/share-owner-views.mjs');
const { renderSharedFile, shareReaderPage } = await import('../lib/share-public-views.mjs');

const root = path.join(home, 'data', 'proj', 'deck', 'v1');
fs.mkdirSync(path.join(root, '_preview'), { recursive: true });
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const write = (rel, bytes) => { fs.writeFileSync(path.join(root, rel), bytes); return { path: rel, size: Buffer.byteLength(bytes) }; };
const files = [
  { ...write('notes.md', '# Quarterly plan\n\nSee [the deck](plan.pptx).'), kind: 'md' },
  { ...write('plan.pptx', 'PK fake slides with speaker notes'), kind: 'slides', preview: '_preview/plan.pptx.pdf' },
  { ...write('old.pptx', 'PK fake slides without a preview'), kind: 'slides' },
  { ...write('summary.odt', 'PK fake text document'), kind: 'doc', preview: '_preview/summary.odt.pdf' },
];
const long = 'a'.repeat(112) + '.pptx'; // its preview name would be one character too long
const uuid = '0f8e2c1a-5b7d-4e6f-9a3b-2c4d6e8f0a1b';
files.push(
  { ...write('borrowed.pptx', 'PK claims another file\'s preview'), kind: 'slides', preview: '_preview/plan.pptx.pdf' },
  { ...write('fixed.pptx', 'PK preview rebuilt in a repair folder'), kind: 'slides', preview: `_preview/repair-${uuid}/fixed.pptx.pdf` },
  { ...write(long, 'PK long name'), kind: 'slides', preview: `_preview/${long}.pdf` },
);
fs.mkdirSync(path.join(root, '_preview', `repair-${uuid}`));
write('_preview/plan.pptx.pdf', pdf);
write('_preview/summary.odt.pdf', pdf);
write(`_preview/repair-${uuid}/fixed.pptx.pdf`, pdf);
const ver = { v: 1, main: 'notes.md', title: 'Quarterly plan', time: new Date().toISOString(), files };
fs.writeFileSync(path.join(root, '..', 'meta.json'), JSON.stringify({ project: 'proj', slug: 'deck', versions: [ver] }));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const args = { project: 'proj', slug: 'deck', main: 'notes.md', version: 1 };

test('the share dialog offers slides and documents, with or without a PDF preview', () => {
  const html = sharingItemPanel({ project: 'proj', slug: 'deck' }, ver, 'notes.md');
  const offered = JSON.parse(html.match(/id="share-owner-data">([\s\S]*?)<\/script>/)[1]).files;
  assert.deepEqual(offered.map(f => f.path), ['notes.md', 'plan.pptx', 'old.pptx', 'summary.odt', 'borrowed.pptx', 'fixed.pptx', long]);
  // Without its own valid PDF preview a deck is offered as the original file, and says so.
  assert.deepEqual(offered.filter(f => f.original).map(f => f.path), ['old.pptx', 'borrowed.pptx', long]);
  assert.equal(sharedAsOriginal(files[1]), false);
  assert.match(html, /old\.pptx <small>[^<]*<\/small><small class="share-owner-original">No PDF preview: visitors can only download the original file/);
});

test('a shared deck carries its preview PDF and never the original file', () => {
  const s = buildShareSnapshot({ ...args, files: ['notes.md', 'plan.pptx'] });
  assert.deepEqual(s.files.map(f => [f.path, f.kind, f.preview]), [['notes.md', 'md', undefined], ['plan.pptx', 'slides', '_preview/plan.pptx.pdf']]);
  assert(s.resources.includes('_preview/plan.pptx.pdf'));
  assert(!s.resources.includes('plan.pptx'));
  assert.equal(shareResourcePath(s, 'plan.pptx'), null);
  assert(shareResourcePath(s, '_preview/plan.pptx.pdf'));
});

test('the preview of a selected file needs no separate approval, a deck without one goes as its original', () => {
  const s = buildShareSnapshot({ ...args, files: ['notes.md', 'plan.pptx'], approvedResources: [] });
  assert(s.resources.includes('_preview/plan.pptx.pdf'));
  // Sharing an original needs consent: when a deck shared as its PDF loses the preview, the owner approves again.
  assert.throws(() => buildShareSnapshot({ ...args, files: ['notes.md', 'old.pptx'] }), { code: 'ORIGINAL_NOT_CONFIRMED' }, 'only with the owner\'s explicit choice');
  assert.throws(() => buildShareSnapshot({ ...args, files: ['notes.md', 'old.pptx'], originals: ['old.pptx'], approvedResources: ['notes.md', '_preview/old.pptx.pdf'] }), { code: 'NEW_RESOURCES' });
  const old = buildShareSnapshot({ ...args, files: ['notes.md', 'old.pptx'], originals: ['old.pptx'], approvedResources: ['notes.md', 'old.pptx'] });
  assert.deepEqual(old.files[1], { path: 'old.pptx', kind: 'slides', size: files[2].size, original: true });
  assert(old.resources.includes('old.pptx'));
  const borrowed = buildShareSnapshot({ ...args, files: ['notes.md', 'borrowed.pptx'], originals: ['borrowed.pptx'] });
  assert(!borrowed.resources.includes('_preview/plan.pptx.pdf'), 'never another file\'s preview');
  assert.equal(borrowed.files[1].original, true);
  assert(buildShareSnapshot({ ...args, files: ['notes.md', 'fixed.pptx'] }).resources.includes(`_preview/repair-${uuid}/fixed.pptx.pdf`));
});

const share = extra => ({ id: 'e'.repeat(32), project: 'proj', slug: 'deck', title: 'Quarterly plan', createdAt: ver.time,
  expiresAt: '2030-01-02T03:04:05.000Z', allowComments: false, allowPdf: true, main: 'notes.md',
  snapshot: buildShareSnapshot({ ...args, files: ['notes.md', 'plan.pptx'] }), ...extra });

test('visitors read the deck through the PDF viewer and can download that PDF', async () => {
  const r = share();
  const rendered = await renderSharedFile(r, 'plan.pptx');
  assert.match(rendered.html, /class="pdf-view" data-src="\/s\/e{32}\/asset\?file=_preview%2Fplan\.pptx\.pdf&amp;v=1"/);
  const page = await shareReaderPage({ share: r, file: 'plan.pptx', nonce: 'n', csrf: 'c', pdfReady: false });
  assert.match(page, /"pdf":true/);
  assert.match(page, /<button type="button" class="act" data-share-pdf>/, 'the preview downloads without a PDF browser');
  const notes = await renderSharedFile(r, 'notes.md');
  assert.match(notes.html, /href="\/s\/e{32}\?f=plan\.pptx"/, 'a link to the shared deck still opens it');
});

test('the public listener serves the preview, its PDF download, and never the original', async () => {
  const http = await import('node:http');
  const { updateConfig } = await import('../lib/store.mjs');
  updateConfig(c => ({ ...c, sharing: { enabled: true } }));
  const { createShare } = await import('../lib/shares.mjs');
  const { createShareHandler } = await import('../lib/share-server.mjs');
  const server = http.createServer(createShareHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const { share, code } = await createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md', 'plan.pptx'], title: 'Quarterly plan', allowPdf: true });
    const route = '/s/' + share.id;
    const login = await fetch(base + route + '/unlock', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Mydash-Share': '1' }, body: JSON.stringify({ code }) });
    const cookie = login.headers.get('set-cookie').split(';')[0], get = u => fetch(base + route + u, { headers: { Cookie: cookie } });
    const page = await get('?f=plan.pptx');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /_preview%2Fplan\.pptx\.pdf/);
    const asset = await get('/asset?file=_preview%2Fplan.pptx.pdf&v=1');
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'application/pdf');
    const download = await get('/pdf?file=plan.pptx&v=1');
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
    assert.match(download.headers.get('content-disposition'), /plan\.pdf/);
    assert.equal((await get('/asset?file=plan.pptx&v=1')).status, 404);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('a deck added to an existing share can be commented on', async () => {
  const { updateConfig } = await import('../lib/store.mjs');
  updateConfig(c => ({ ...c, sharing: { enabled: true } }));
  const shares = await import('../lib/shares.mjs');
  const { share, code } = await shares.createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md'], title: 'Quarterly plan', allowComments: true });
  await shares.updateShare(share.id, { files: ['notes.md', 'plan.pptx'] });
  const visitor = await shares.unlockShare(share.id, code, { clientKey: 'deck-reader' });
  const c = await shares.addShareComment(share.id, visitor.visitorId, { file: 'plan.pptx', version: 1, text: 'Slide two needs the opening hours.' });
  assert.equal(c.file, 'plan.pptx');
});

test('a deck without a PDF preview reaches visitors only as a download of the original', async () => {
  const http = await import('node:http');
  const { updateConfig } = await import('../lib/store.mjs');
  updateConfig(c => ({ ...c, sharing: { enabled: true } }));
  const { createShare } = await import('../lib/shares.mjs');
  const { createShareHandler } = await import('../lib/share-server.mjs');
  const server = http.createServer(createShareHandler());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // Original downloads stay off: choosing the deck is what shares it.
    const { share, code } = await createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md', 'old.pptx'], originals: ['old.pptx'], allowPdf: true, allowOriginal: false });
    const route = '/s/' + share.id;
    const login = await fetch(base + route + '/unlock', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Mydash-Share': '1' }, body: JSON.stringify({ code }) });
    const cookie = login.headers.get('set-cookie').split(';')[0], get = u => fetch(base + route + u, { headers: { Cookie: cookie } });
    const page = await (await get('?f=old.pptx')).text();
    assert.match(page, /This file has no web preview\. Use Download original file to open it\./);
    assert.match(page, /href="\/s\/[a-f0-9]{32}\/original\?file=old\.pptx&amp;v=1" download>Download original file</);
    assert.doesNotMatch(page, /data-share-pdf|class="pdf-view"/);
    assert.doesNotMatch(await (await get('?f=notes.md')).text(), /\/original\?file=notes\.md/, 'the Markdown still follows its own option');
    const r = await get('/original?file=old.pptx&v=1');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-disposition'), "attachment; filename*=UTF-8''old.pptx");
    assert.equal(await r.text(), 'PK fake slides without a preview');
    assert.equal((await get('/pdf?file=old.pptx&v=1')).status, 400);
    assert.equal((await get('/asset?file=old.pptx&v=1')).status, 404);
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('regenerating a preview replaces the original in existing shares, and packages never carry originals', async () => {
  const { updateConfig } = await import('../lib/store.mjs');
  updateConfig(c => ({ ...c, sharing: { enabled: true } }));
  const shares = await import('../lib/shares.mjs');
  await assert.rejects(shares.createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md', 'old.pptx'], mode: 'fixed', version: 1 }), { code: 'ORIGINAL_NOT_CONFIRMED' });
  const { share } = await shares.createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md', 'old.pptx'], originals: ['old.pptx'], mode: 'fixed', version: 1 });
  assert.equal((await shares.currentShare(share.id)).snapshot.files[1].original, true);
  // The owner installs LibreOffice and regenerates the preview: same version, new metadata.
  fs.writeFileSync(path.join(root, '_preview', 'old.pptx.pdf'), pdf);
  const metaFile = path.join(root, '..', 'meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  meta.versions[0].files.find(f => f.path === 'old.pptx').preview = '_preview/old.pptx.pdf';
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  const now = await shares.currentShare(share.id);
  assert.deepEqual(now.snapshot.files[1], { path: 'old.pptx', kind: 'slides', size: files[2].size, preview: '_preview/old.pptx.pdf' });
  assert(!now.snapshot.resources.includes('old.pptx'));
  // Undo for the tests after this one.
  delete meta.versions[0].files.find(f => f.path === 'old.pptx').preview; fs.writeFileSync(metaFile, JSON.stringify(meta));
  fs.rmSync(path.join(root, '_preview', 'old.pptx.pdf'));
  const { packageCandidate } = await import('../lib/package-snapshots.mjs');
  assert.throws(() => packageCandidate('proj', [{ slug: 'deck', version: 1, main: 'notes.md', files: ['notes.md', 'old.pptx'] }]), { code: 'ORIGINAL_NOT_CONFIRMED' });
});

test('a followed share whose deck loses its PDF preview waits for the owner instead of sending the original', async () => {
  const { updateConfig } = await import('../lib/store.mjs');
  updateConfig(c => ({ ...c, sharing: { enabled: true } }));
  const shares = await import('../lib/shares.mjs');
  const { share } = await shares.createShare({ project: 'proj', slug: 'deck', main: 'notes.md', files: ['notes.md', 'plan.pptx'], mode: 'latest' });
  // Version 2 publishes the same deck, but this time no preview was made.
  const v2 = path.join(root, '..', 'v2');
  fs.cpSync(root, v2, { recursive: true });
  fs.rmSync(path.join(v2, '_preview', 'plan.pptx.pdf'));
  const metaFile = path.join(root, '..', 'meta.json'), meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  meta.versions.push({ ...ver, v: 2, time: new Date(Date.now() + 1000).toISOString(), files: ver.files.map(f => f.path === 'plan.pptx' ? { path: f.path, kind: f.kind, size: f.size } : f) });
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  const now = await shares.currentShare(share.id);
  assert.equal(now.snapshot.version, 1, 'visitors keep the version shared as PDF');
  assert.equal(now.pendingVersion, 2);
  assert.equal(now.pendingReason, 'ORIGINAL_NOT_CONFIRMED');
  assert(!now.snapshot.resources.includes('plan.pptx'));
});
