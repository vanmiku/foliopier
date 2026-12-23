// Videos and audio in internet shares: they go out with the document that embeds them, are streamed with ranges, and nothing else opens up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-share-media-'));
process.env.MYDASH_HOME = home; process.env.MYDASH_LANG = 'en';
const { updateConfig } = await import('../lib/store.mjs');
updateConfig(() => ({ sharing: { enabled: true } }));
const { buildShareSnapshot, shareResourcePath, openShareMedia, shareOriginalBytes } = await import('../lib/share-resources.mjs');
const { createShare, updateShare, revokeShare, currentShare, getShare } = await import('../lib/shares.mjs');
const { createShareHandler } = await import('../lib/share-server.mjs');
const { shareReaderPage, sharePdfHtml } = await import('../lib/share-public-views.mjs');

const clip = crypto.randomBytes(300_000), song = crypto.randomBytes(5000);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const MD = `# Clips

<video src="media/one.mp4" poster="media/cover.png" controls autoplay onplay="steal()"></video>

<video controls><source src="media/two.webm" type="video/webm"></video>

<audio src="media/song.mp3"></audio>

<video src="media/never-published.mp4" controls></video>

<video src="https://tracker.invalid/far.mp4" controls></video>

![not a picture](media/unused.mp4)

After the clips.
`;
function item(slug, versions) {
  const dir = path.join(home, 'data', 'p', slug);
  versions.forEach((files, i) => {
    for (const [rel, bytes] of Object.entries(files)) {
      const abs = path.join(dir, `v${i + 1}`, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, bytes);
    }
  });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ project: 'p', slug, versions: versions.map((files, i) => ({
    v: i + 1, main: Object.keys(files)[0], title: slug, time: new Date(Date.now() + i * 1000).toISOString(),
    files: Object.entries(files).map(([rel, b]) => ({ path: rel, kind: { md: 'md', html: 'html', png: 'image', mp3: 'audio' }[rel.split('.').pop()] || 'video', size: b.length })) })) }));
}
const media = { 'media/one.mp4': clip, 'media/two.webm': clip.subarray(0, 9000), 'media/song.mp3': song, 'media/cover.png': png, 'media/unused.mp4': clip.subarray(0, 100), 'media/other.mp4': clip.subarray(0, 200) };
item('clips', [{ 'main.md': MD, ...media }]);
item('page', [{ 'page.html': '<h1>Page</h1><video src="media/one.mp4"></video>', ...media }]);

const server = http.createServer(createShareHandler());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(async () => { await new Promise(r => server.close(r)); fs.rmSync(home, { recursive: true, force: true }); });
async function visitor(share, code) {
  const r = await fetch(`${base}/s/${share.id}/unlock`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Mydash-Share': '1' }, body: JSON.stringify({ code }) });
  assert.equal(r.status, 200);
  const Cookie = r.headers.get('set-cookie').split(';')[0];
  return (suffix = '', headers = {}, method = 'GET') => fetch(`${base}/s/${share.id}${suffix}`, { method, headers: { Cookie, ...headers } });
}
const srcOf = (html, name) => (html.match(new RegExp(`src="([^"]*file=[^"]*${name}[^"]*)"`)) || [])[1]?.replaceAll('&amp;', '&');

test('a document brings along the videos and audio it embeds, and only those', () => {
  const s = buildShareSnapshot({ project: 'p', slug: 'clips', main: 'main.md', files: ['main.md'], version: 1 });
  assert.deepEqual([...s.resources].sort(), ['main.md', 'media/cover.png', 'media/one.mp4', 'media/song.mp3', 'media/two.webm']);
  assert.equal(s.digests['media/one.mp4'], crypto.createHash('sha256').update(clip).digest('hex'));
  // a web page is shown in a frame that cannot load files: its video is not sent out for nothing
  assert.deepEqual(buildShareSnapshot({ project: 'p', slug: 'page', main: 'page.html', files: ['page.html'], version: 1 }).resources, ['page.html']);
});

test('visitors can play and seek; everything else stays closed', async () => {
  const { share, code } = await createShare({ project: 'p', slug: 'clips', main: 'main.md', files: ['main.md'], title: 'Clips' });
  const get = await visitor(share, code);
  const page = await get(), html = await page.text();
  assert.match(page.headers.get('content-security-policy'), /media-src 'self'/);
  assert.equal((html.match(/<video\b/g) || []).length, 2); assert.equal((html.match(/<audio\b/g) || []).length, 1);
  assert.match(html, /<video[^>]* playsinline/); assert.match(html, /poster="[^"]*cover\.png/);
  for (const bad of ['autoplay', 'steal()', 'tracker.invalid', 'never-published', 'unused.mp4']) assert(!html.includes(bad), bad);
  assert.equal(html.split('This video is not included in the share.').length - 1, 2);

  const one = srcOf(html, 'one.mp4').replace(`/s/${share.id}`, '');
  const whole = await get(one);
  assert.equal(whole.status, 200); assert.equal(whole.headers.get('content-type'), 'video/mp4'); assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal(whole.headers.get('cache-control'), 'no-store, private'); assert.equal(whole.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(whole.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), clip);
  // the first thing an iPhone asks for, then a seek
  const probe = await get(one, { Range: 'bytes=0-1' });
  assert.equal(probe.status, 206); assert.equal(probe.headers.get('content-range'), `bytes 0-1/${clip.length}`);
  assert.deepEqual(Buffer.from(await probe.arrayBuffer()), clip.subarray(0, 2));
  assert.deepEqual(Buffer.from(await (await get(one, { Range: 'bytes=250000-' })).arrayBuffer()), clip.subarray(250000));
  const head = await get(one, {}, 'HEAD'); assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), String(clip.length));
  assert.equal((await get(srcOf(html, 'song.mp3').replace(`/s/${share.id}`, ''))).headers.get('content-type'), 'audio/mpeg');

  for (const rel of ['media/other.mp4', 'media/unused.mp4', '../meta.json']) assert.equal((await get(`/asset?file=${encodeURIComponent(rel)}&v=1`)).status, 404, rel);
  assert.equal((await get(one.replace('v=1', 'v=2'))).status, 409);
  assert.equal((await fetch(`${base}/s/${share.id}${one}`, { headers: { Range: 'bytes=0-1' } })).status, 401);   // no code, no video
  await revokeShare(share.id);
  assert.equal((await get(one, { Range: 'bytes=0-1' })).status, 410);
});

test('a video changed on disk after it was shared is not served', () => {
  item('swap', [{ 'main.md': '<video src="a.mp4"></video>', 'a.mp4': clip }]);
  const s = buildShareSnapshot({ project: 'p', slug: 'swap', main: 'main.md', files: ['main.md'], version: 1 });
  assert(shareResourcePath(s, 'a.mp4'));
  const abs = path.join(home, 'data', 'p', 'swap', 'v1', 'a.mp4'), before = fs.statSync(abs), other = Buffer.from(clip); other[7] ^= 1;
  fs.writeFileSync(abs, other); fs.utimesSync(abs, before.atime, before.mtime);   // same size and time, other content
  assert.equal(shareResourcePath(s, 'a.mp4'), null);
});

test('a video can be shared on its own', async () => {
  const { share, code } = await createShare({ project: 'p', slug: 'clips', main: 'media/one.mp4', files: ['media/one.mp4'], title: 'One' });
  const get = await visitor(share, code), html = await (await get()).text();
  assert.match(html, /<video class="media"/);
  assert.equal((await get(srcOf(html, 'one.mp4').replace(`/s/${share.id}`, ''), { Range: 'bytes=0-1' })).status, 206);
});

test('a new video in an update waits for approval, like a new image', async () => {
  item('grow', [{ 'main.md': '# One' }, { 'main.md': '# Two\n\n<video src="a.mp4"></video>', 'a.mp4': clip }]);
  const meta = path.join(home, 'data', 'p', 'grow', 'meta.json'), both = JSON.parse(fs.readFileSync(meta, 'utf8'));
  fs.writeFileSync(meta, JSON.stringify({ ...both, versions: both.versions.slice(0, 1) }));
  const { share } = await createShare({ project: 'p', slug: 'grow', main: 'main.md', files: ['main.md'], mode: 'latest' });
  fs.writeFileSync(meta, JSON.stringify(both));
  const r = await currentShare(share.id);
  assert.equal(r.snapshot.version, 1); assert.equal(r.pendingVersion, 2);
});

test('a share made before videos were supported keeps working as it was', async () => {
  const { share, code } = await createShare({ project: 'p', slug: 'clips', main: 'main.md', files: ['main.md'], title: 'Old' });
  const file = path.join(home, 'state', 'shares.json'), state = JSON.parse(fs.readFileSync(file, 'utf8')), old = state.shares[share.id];
  // as version 0.5.2 wrote it: the document alone, no players' files and no cover picture
  const { media, ...snapshot } = old.snapshot;
  old.snapshot = { ...snapshot, resources: ['main.md'], digests: { 'main.md': snapshot.digests['main.md'] } };
  fs.writeFileSync(file, JSON.stringify(state));
  const get = await visitor(share, code), html = await (await get()).text();
  assert(!html.includes('<video')); assert.match(html, /This video is not included in the share\./);
  assert.equal((await get('/asset?file=media%2Fone.mp4&v=1')).status, 404);
  // editing it neither fails nor adds the videos without a word
  await updateShare(share.id, { mode: 'fixed' });
  assert.deepEqual(getShare(share.id).snapshot.resources, ['main.md']);
});

test('the owner preview points at the preview address, the PDF names the video, the Markdown download keeps what is shown', async () => {
  const { share } = await createShare({ project: 'p', slug: 'clips', main: 'main.md', files: ['main.md'], title: 'Clips' });
  const r = getShare(share.id);
  const preview = await shareReaderPage({ share: r, file: 'main.md', nonce: 'n', csrf: '', pdfReady: true, preview: true });
  assert(srcOf(preview, 'one.mp4').startsWith(`/share-preview/${share.id}/asset?`));
  const pdf = await sharePdfHtml(r, 'main.md');
  assert.match(pdf, /\[Video · one\.mp4\]/); assert.match(pdf, /\[Audio · song\.mp3\]/); assert(!/<(?:video|audio)\b/.test(pdf)); assert.match(pdf, /After the clips/);
  const md = shareOriginalBytes(r.snapshot, r.snapshot.files[0]).toString();
  assert.match(md, /<video src="media\/one\.mp4"/); assert(!md.includes('steal')); assert(!md.includes('tracker.invalid')); assert(!md.includes('never-published'));
});

test('videos and audio have their own size limit', () => {
  item('big', [{ 'main.md': '<video src="a.mp4"></video>', 'a.mp4': clip }]);
  const abs = path.join(home, 'data', 'p', 'big', 'v1', 'a.mp4'), build = () => buildShareSnapshot({ project: 'p', slug: 'big', main: 'main.md', files: ['main.md'], version: 1 });
  fs.truncateSync(abs, 25 * 1024 * 1024); assert(build().resources.includes('a.mp4'));   // over the 20 MB for documents
  fs.truncateSync(abs, 200 * 1024 * 1024 + 1); assert.throws(build, { code: 'TOO_LARGE' });
});

test('only players on the page count: not code, not a stray <source>, not a file in the wrong place', () => {
  const doc = '```html\n<video src="a.mp4"></video>\n<img src="c.png">\n```\n\nInline `<audio src="b.mp3">` too.\n\n<source src="b.mp3">\n\n<!-- <video src="a.mp4"></video> -->\n\n<video poster="a.mp4"></video>\n';
  item('tutorial', [{ 'main.md': doc, 'a.mp4': clip, 'b.mp3': song, 'c.png': png }, { 'main.md': '```todo\n- [ ] Watch <video src="a.mp4"></video>\n```\n', 'a.mp4': clip }]);
  const build = version => buildShareSnapshot({ project: 'p', slug: 'tutorial', main: 'main.md', files: ['main.md'], version }).resources;
  assert.deepEqual(build(1), ['main.md']);
  assert.deepEqual(build(2), ['main.md', 'a.mp4']);   // a to-do block is part of the page
});

test('a link to a video never copies it into a PDF', async () => {
  item('linked', [{ 'main.md': '<video src="a.mp4"></video>\n\n[Download](a.mp4) [again](a.mp4)\n', 'a.mp4': clip }]);
  const { share } = await createShare({ project: 'p', slug: 'linked', main: 'main.md', files: ['main.md'] });
  const pdf = await sharePdfHtml(getShare(share.id), 'main.md');
  assert(!pdf.includes('data:video')); assert(!pdf.includes(clip.subarray(0, 30).toString('base64')));
});

test('a video replaced on disk stays closed when the share is edited, until the owner shares it again', async () => {
  item('replaced', [{ 'main.md': '<video src="a.mp4"></video>', 'a.mp4': clip }]);
  const { share, code } = await createShare({ project: 'p', slug: 'replaced', main: 'main.md', files: ['main.md'], mode: 'latest' });
  const get = await visitor(share, code), one = '/asset?file=a.mp4&v=1';
  assert.equal((await get(one)).status, 200);
  fs.writeFileSync(path.join(home, 'data', 'p', 'replaced', 'v1', 'a.mp4'), song);
  assert.equal((await get(one)).status, 404);
  await updateShare(share.id, { mode: 'fixed' });
  assert.equal((await get(one)).status, 404);
});

test('what is streamed is the file that was checked, and a crowd of requests checks it once', async () => {
  item('race', [{ 'main.md': '<video src="a.mp4"></video>', 'a.mp4': clip }]);
  const s = buildShareSnapshot({ project: 'p', slug: 'race', main: 'main.md', files: ['main.md'], version: 1 });
  const abs = path.join(home, 'data', 'p', 'race', 'v1', 'a.mp4'), later = new Date(Date.now() + 5000);
  fs.utimesSync(abs, later, later);   // another identity: the remembered hash no longer applies
  const files = await Promise.all(Array.from({ length: 12 }, () => openShareMedia(s, 'a.mp4')));
  const swap = () => { fs.writeFileSync(abs + '.new', song); fs.renameSync(abs + '.new', abs); }, windows = process.platform === 'win32';
  if (!windows) swap();   // Windows does not let another file take the place of an open one
  try { for (const f of files) assert.deepEqual(await f.handle.readFile(), clip); } finally { for (const f of files) await f.handle.close(); }
  if (windows) swap();
  assert.equal(await openShareMedia(s, 'a.mp4'), null);
  assert.equal(await openShareMedia(s, 'main.md'), null); assert.equal(await openShareMedia(s, 'other.mp4'), null);
});

test('text hidden inside a player leaves neither with the page nor with the Markdown', async () => {
  const doc = 'Before.\n\n<audio src="b.mp3?draft=7#t=9">Private transcript</audio>\n\n<video controls>\n\nSecret **notes** [x](https://example.org)\n\n```\nsecret code\n```\n\n<source src="a.mp4" type="video/mp4">\n</video>\n\nInline <video src="gone.mp4">Private words</video> after.\n\nLast line.\n';
  item('hidden', [{ 'main.md': doc, 'a.mp4': clip, 'b.mp3': song }]);
  const { share, code } = await createShare({ project: 'p', slug: 'hidden', main: 'main.md', files: ['main.md'] });
  const r = getShare(share.id), md = shareOriginalBytes(r.snapshot, r.snapshot.files[0]).toString();
  const html = await (await (await visitor(share, code))()).text();
  for (const out of [md, html]) {
    for (const hidden of ['Private', 'Secret', 'secret code', 'draft=7', 'gone.mp4']) assert(!out.includes(hidden), hidden);
    for (const shown of ['Before.', 'b.mp3', 'a.mp4', 'after.', 'Last line.']) assert(out.includes(shown), shown);
  }
});
