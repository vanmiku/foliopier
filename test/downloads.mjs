// Downloads keep their file name in every browser. Safari appends ".txt" to
// anything served as text/plain, so a downloaded notes.md became notes.md.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-downloads-'));
process.env.MYDASH_HOME = dir;
const { sendFile } = await import('../lib/http-send.mjs');
const files = { 'notes.md': '# Shopping list\n', 'rows.csv': 'a,b\n1,2\n', 'tool.py': 'print(1)\n', 'log.txt': 'started\n', 'page.pdf': '%PDF-1.4\n' };
for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  sendFile(req, res, path.join(dir, path.basename(url.pathname)), { download: url.searchParams.has('dl') });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
test.after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('text files download untyped under their own name and keep their bytes', async () => {
  for (const name of ['notes.md', 'rows.csv', 'tool.py']) {
    const r = await fetch(base + name + '?dl=1');
    assert.equal(r.headers.get('content-type'), 'application/octet-stream', name);
    assert.equal(r.headers.get('content-disposition'), `attachment; filename*=UTF-8''${name}`);
    assert.equal(await r.text(), files[name]);
  }
});

test('opening a file, a .txt download and typed files keep their type', async () => {
  assert.equal((await fetch(base + 'notes.md')).headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal((await fetch(base + 'log.txt?dl=1')).headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal((await fetch(base + 'page.pdf?dl=1')).headers.get('content-type'), 'application/pdf');
});
