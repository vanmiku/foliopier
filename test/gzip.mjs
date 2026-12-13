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
// raw request: no automatic decompression, so what is on the wire can be looked at
const get = (p, headers = {}, method = 'GET') =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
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
after(() => {
  server?.kill();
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
