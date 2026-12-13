// Text responses are gzipped when the browser asks, and only then: never an event stream, a range, a download or a small body.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-gzip-'));
const port = 20000 + Math.floor(Math.random() * 20000);
let server;
const bigPort = port + 5; // a second server whose limit for dynamic compression is tiny
let big;
// raw request: no automatic decompression, so what is on the wire can be looked at
const get = (p, headers = {}, method = 'GET', at = port) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: at, path: p, method, headers: { Host: `127.0.0.1:${at}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
before(async () => {
  fs.mkdirSync(path.join(home, 'data'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port, contentPort: port + 1, access: 'local', lang: 'en' }));
  server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, MYDASH_HOME: home, MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(port + 1) }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await get('/healthz')).status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
before(async () => {
  big = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, MYDASH_HOME: home, MYDASH_PORT: String(bigPort), MYDASH_CONTENT_PORT: String(bigPort + 1), MYDASH_GZIP_DYNAMIC_MAX: '5000' }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await get('/healthz', {}, 'GET', bigPort)).status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('second server did not start');
});
after(() => {
  server?.kill();
  big?.kill();
  fs.rmSync(home, { recursive: true, force: true });
});
const GZ = { 'Accept-Encoding': 'gzip, deflate, br' };

test('a page is gzipped for a browser that accepts it, with the right length, Vary and the page CSP', async () => {
  const plain = await get('/');
  const zipped = await get('/', GZ);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(plain.headers.vary || '', /Accept-Encoding/i);
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.match(zipped.headers.vary || '', /Accept-Encoding/i);
  assert.equal(Number(zipped.headers['content-length']), zipped.body.length);
  assert.ok(zipped.body.length < plain.body.length / 2, `${zipped.body.length} vs ${plain.body.length}`);
  assert.equal(zlib.gunzipSync(zipped.body).toString(), plain.body.toString());
  assert.equal(zipped.headers['content-security-policy'], plain.headers['content-security-policy']);
  assert.match(zipped.headers['content-security-policy'] || '', /script-src 'self' 'sha256-/, 'the CSP is kept');
  assert.equal(zipped.headers['content-type'], plain.headers['content-type']);
});

test('no gzip when it is not accepted: absent, identity, q=0', async () => {
  for (const h of [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'gzip;q=0' }, { 'Accept-Encoding': 'br' }]) {
    const r = await get('/', h);
    assert.equal(r.headers['content-encoding'], undefined, JSON.stringify(h));
  }
});

test('CSS and JavaScript are compressed (and their etag follows the form); small bodies and HEAD are not', async () => {
  const js = await get('/static/app.js', GZ);
  assert.equal(js.headers['content-encoding'], 'gzip');
  assert.equal(Number(js.headers['content-length']), js.body.length);
  assert.equal(zlib.gunzipSync(js.body).toString(), fs.readFileSync(path.join(root, 'static/app.js'), 'utf8'));
  const css = await get('/static/app.css', GZ);
  assert.equal(css.headers['content-encoding'], 'gzip');
  assert.match(css.headers['content-type'], /text\/css/);
  const again = await get('/static/app.css', { ...GZ, 'If-None-Match': css.headers.etag });
  assert.equal(again.status, 304); // the compressed form has its own etag, and it is honoured
  const plainCss = await get('/static/app.css');
  assert.equal(plainCss.headers['content-encoding'], undefined);
  assert.notEqual(plainCss.headers.etag, css.headers.etag);
  const small = await get('/healthz', GZ);
  assert.equal(small.headers['content-encoding'], undefined);
  const head = await get('/', GZ, 'HEAD');
  assert.equal(head.headers['content-encoding'], undefined);
});

test('a range request for a static file is answered whole bytes, uncompressed', async () => {
  const r = await get('/static/app.js', { ...GZ, Range: 'bytes=0-99' });
  assert.equal(r.status, 206);
  assert.equal(r.headers['content-encoding'], undefined);
  assert.equal(r.body.length, 100);
  assert.equal(r.headers['content-range']?.startsWith('bytes 0-99/'), true);
});

test('the event stream is never compressed and still delivers events', async () => {
  const got = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/events', headers: { Host: `127.0.0.1:${port}`, ...GZ } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        data += c;
        if (data.includes('prompt-sync')) {
          req.destroy();
          resolve({ headers: res.headers, data });
        }
      });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.setTimeout(5000, () => reject(new Error('no event')));
    req.end();
  });
  assert.equal(got.headers['content-type'], 'text/event-stream');
  assert.equal(got.headers['content-encoding'], undefined);
  assert.match(got.data, /event: prompt-sync/);
});

test('curl --compressed and plain curl both get the same page', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const curl = (args) => spawnSync('curl', ['-s', ...args, `http://127.0.0.1:${port}/`, '-H', `Host: 127.0.0.1:${port}`], { encoding: 'buffer' });
  const probe = spawnSync('curl', ['--version']);
  if (probe.status !== 0) return t.skip('no curl');
  const plain = curl([]);
  const compressed = curl(['--compressed']);
  assert.equal(plain.status, 0);
  assert.equal(compressed.status, 0);
  assert.equal(compressed.stdout.toString(), plain.stdout.toString());
});

test('gzip;q=0 is respected even next to *;q=1, and an explicit q wins over *', async () => {
  for (const h of ['gzip;q=0, *;q=1', 'gzip; q=0.0, *', 'identity', '*;q=0']) {
    const r = await get('/', { 'Accept-Encoding': h });
    assert.equal(r.headers['content-encoding'], undefined, h);
  }
  for (const h of ['*', 'gzip;q=0.5', 'br;q=1, gzip;q=0.1, *;q=0', 'GZIP']) {
    const r = await get('/', { 'Accept-Encoding': h });
    assert.equal(r.headers['content-encoding'], 'gzip', h);
  }
});

test('a request with a Range header, and HEAD for a static file, are not compressed', async () => {
  const ranged = await get('/', { ...GZ, Range: 'bytes=0-9' });
  assert.equal(ranged.headers['content-encoding'], undefined);
  const head = await get('/static/app.js', GZ, 'HEAD');
  assert.equal(head.headers['content-encoding'], undefined);
  assert.equal(head.status, 200);
});

test('a page over the limit for dynamic compression is sent as it is, a small limit being the only difference', async () => {
  const page = await get('/', GZ, 'GET', bigPort);
  assert.ok(page.body.length > 5000, 'the page has to be bigger than the limit set for this server');
  assert.equal(page.headers['content-encoding'], undefined);
  assert.match(page.headers.vary || '', /Accept-Encoding/i);
  const normal = await get('/', GZ);
  assert.equal(normal.headers['content-encoding'], 'gzip');
  // static files have their own limit and still compress
  assert.equal((await get('/static/app.js', GZ, 'GET', bigPort)).headers['content-encoding'], 'gzip');
});

test('many requests for a static file at once all get the same, correct, compressed bytes', async () => {
  const all = await Promise.all(Array.from({ length: 12 }, () => get('/static/doc.css', GZ)));
  const want = fs.readFileSync(path.join(root, 'static/doc.css'), 'utf8');
  for (const r of all) {
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.equal(Number(r.headers['content-length']), r.body.length);
    assert.equal(zlib.gunzipSync(r.body).toString(), want);
  }
});

test('the content port\'s table page for a CSV navigation stays uncompressed, as does the raw file', async () => {
  const dir = path.join(home, 'data', 'proj', 'tables', 'v1');
  fs.mkdirSync(dir, { recursive: true });
  const rows = Array.from({ length: 400 }, (_, i) => `row${i},value ${i},another column ${i}`).join('\n');
  fs.writeFileSync(path.join(dir, 'main.csv'), 'a,b,c\n' + rows);
  fs.writeFileSync(path.join(home, 'data', 'proj', 'tables', 'meta.json'), JSON.stringify({ project: 'proj', slug: 'tables', versions: [{ v: 1, main: 'main.csv', title: 'T', time: new Date().toISOString(), files: [{ path: 'main.csv', kind: 'table', size: rows.length }] }] }));
  for (const at of [port, port + 1]) {
    const nav = await get('/f/proj/tables/v1/main.csv', { ...GZ, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Accept: 'text/html' }, 'GET', at);
    assert.equal(nav.status, 200, 'port ' + at);
    assert.match(nav.body.toString(), /<table/);
    assert.equal(nav.headers['content-encoding'], undefined, 'port ' + at);
    const raw = await get('/f/proj/tables/v1/main.csv', GZ, 'GET', at);
    assert.equal(raw.headers['content-encoding'], undefined);
    assert.ok(raw.body.toString().startsWith('a,b,c'));
  }
});

// sendFile on its own (lib/http-send.mjs), in this process: headers a route sets itself, through `extra` or res.setHeader
const unit = async (handler, headers = {}) => {
  process.env.MYDASH_HOME ||= home;
  const { sendFile } = await import('../lib/http-send.mjs');
  const srv = http.createServer((req, res) => handler(sendFile, req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    return await get('/', headers, 'GET', srv.address().port);
  } finally {
    srv.close();
  }
};
const css = path.join(root, 'static/app.css');
test('a Content-Encoding the route set with res.setHeader is kept: no gzip on top, the plain bytes and their length', async () => {
  const r = await unit((sendFile, req, res) => {
    res.setHeader('Content-Encoding', 'br');
    sendFile(req, res, css, { compress: true });
  }, GZ);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-encoding'], 'br');
  assert.equal(Number(r.headers['content-length']), fs.statSync(css).size);
  assert.deepEqual(r.body, fs.readFileSync(css));
});
test('a conditional GET answers 304 only for a matching ETag; an unconditional GET always gets the body', async () => {
  const lower = (sendFile, req, res) => sendFile(req, res, css, { extra: { etag: '"made-up-tag"' } });
  const plain = await unit(lower);
  assert.equal(plain.status, 200, 'an unconditional GET with a lower-case etag in extra');
  assert.equal(plain.body.length, fs.statSync(css).size);
  assert.equal(plain.headers.etag, '"made-up-tag"');
  assert.equal((await unit(lower, { 'If-None-Match': '"made-up-tag"' })).status, 304);
  assert.equal((await unit(lower, { 'If-None-Match': '"something-else"' })).status, 200);
  // no ETag at all (the route removed it): nothing to compare, never a 304
  const none = (sendFile, req, res) => sendFile(req, res, css, { extra: { etag: '' } });
  assert.equal((await unit(none)).status, 200);
  assert.equal((await unit(none, { 'If-None-Match': '' })).status, 200);
  // compressed: the route's own tag gets the gzip variant, and only one ETag goes out
  const zipped = (sendFile, req, res) => sendFile(req, res, css, { compress: true, extra: { etag: '"made-up-tag"' } });
  const z = await unit(zipped, GZ);
  assert.equal(z.headers['content-encoding'], 'gzip');
  assert.equal(z.headers.etag, '"made-up-tag-gz"');
  assert.equal((await unit(zipped, { ...GZ, 'If-None-Match': '"made-up-tag-gz"' })).status, 304);
});
