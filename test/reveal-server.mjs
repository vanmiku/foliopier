// 「在 Finder 中显示」走一遍真的服务器：菜单项和接口只给这台电脑上的浏览器，路径只从发布记录里取
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reveal-srv-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reveal-work-'));
const log = path.join(home, 'reveal.log');
const port = 5300 + Math.floor(Math.random() * 400) * 2;
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port, contentPort: port + 1, access: 'local', lang: 'en' }));
const env = { ...process.env, MYDASH_HOME: home, MYDASH_DATA: path.join(home, 'data'), MYDASH_LANG: 'en', MYDASH_TEST_REVEAL_LOG: log, MYDASH_TAILSCALE_CLI: path.join(home, 'no-tailscale') };
for (const k of ['MYDASH_PORT', 'MYDASH_BASE_URL', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'CLAUDECODE', 'CODEX_THREAD_ID']) delete env[k];
fs.writeFileSync(path.join(work, 'notes.md'), '# Seed list\n\nBeans, peas.\n');
fs.writeFileSync(path.join(work, 'gone.md'), '# Old list\n');
const cli = (...a) => execFileSync(process.execPath, [path.join(root, 'bin', 'mydash.mjs'), ...a], { cwd: work, env, encoding: 'utf8' });
cli('publish', 'notes.md', '--force-project', 'garden', '--slug', 'seeds');
cli('publish', 'gone.md', '--force-project', 'garden', '--slug', 'old');
fs.rmSync(path.join(work, 'gone.md'));
const server = spawn(process.execPath, [path.join(root, 'server.mjs')], { env, stdio: 'ignore' });
const B = `http://127.0.0.1:${port}`;
for (let i = 0; i < 80; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
test.after(() => { server.kill(); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); });

const page = (slug, headers = {}) => fetch(`${B}/p/garden/${slug}`, { headers }).then(r => r.text());
const post = (body, headers = {}) => fetch(B + '/api/reveal', { method: 'POST', headers: { 'X-Mydash': '1', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
// the menu item carries the request body, including which publication it belongs to
const button = html => JSON.parse(html.match(/data-reveal="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
const seeds = button(await page('seeds'));
const old = button(await page('old'));

test('the menu offers it to a browser on this computer, and not through Tailscale from another device', async () => {
  assert.match(await page('seeds'), /data-reveal=/);
  assert.doesNotMatch(await page('seeds', { 'X-Forwarded-For': '100.101.102.103' }), /data-reveal=/);
  const gone = await page('old');
  assert.match(gone, /data-reveal=[^>]*aria-disabled="true"/);
  assert.match(gone, /no longer at/);
});

test('the request opens the file manager on the recorded original only', async () => {
  fs.rmSync(log, { force: true });
  const r = await post(seeds);
  assert.equal(r.status, 200, await r.text());
  const ran = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(ran.length, 1);
  assert.equal(fs.realpathSync(ran[0].args.at(-1).replace(/^\/select,"|"$/g, '')), fs.realpathSync(process.platform === 'linux' ? work : path.join(work, 'notes.md')));
});

test('other devices, other sites, unknown files and missing originals are refused', async () => {
  fs.rmSync(log, { force: true });
  assert.equal((await post(seeds, { 'X-Forwarded-For': '100.101.102.103' })).status, 403);
  assert.equal((await post(seeds, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post({ ...seeds, file: '../../etc/hosts' })).status, 404);
  assert.equal((await post({ ...seeds, v: 7 })).status, 409);
  assert.equal((await post({ ...seeds, publication: 'a'.repeat(64) })).status, 409, 'a page for a deleted and recreated item');
  assert.equal((await post({ ...seeds, publication: undefined })).status, 409);
  assert.equal((await post({ ...seeds, slug: '../x' })).status, 400);
  const gone = await post(old);
  assert.equal(gone.status, 410);
  assert.match((await gone.json()).error, /no longer at/);
  assert.equal((await fetch(B + '/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(seeds) })).status, 403);
  assert.equal(fs.existsSync(log), false, 'nothing was opened');
});
