// 中转访问：样式和脚本按内容定版本，/_a/<资源号>/… 与导出给中转方托管的文件一致（只用虚构内容）
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-relay-assets-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
for (const k of ['MYDASH_DATA', 'MYDASH_PORT', 'MYDASH_CONTENT_PORT', 'MYDASH_BASE_URL', 'MYDASH_REMOTE', 'MYDASH_TOKEN']) delete process.env[k];

const { assetId, exportAssets, clientI18n, vendorFiles } = await import('../lib/assets.mjs');
const { withLanRequest } = await import('../lib/lan.mjs');
const views = await import('../lib/views.mjs');

const temps = [home];
const cleanup = () => { for (const d of temps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } };
let server = null, serverHome = null;
after(async () => {
  if (server && server.exitCode === null) { server.kill(); await new Promise(r => server.once('exit', r)); }
  cleanup();
});

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

function copyApp(dst) {
  fs.mkdirSync(dst, { recursive: true });
  fs.cpSync(path.join(repo, 'static'), path.join(dst, 'static'), { recursive: true });
  fs.cpSync(path.join(repo, 'lib', 'locales'), path.join(dst, 'lib', 'locales'), { recursive: true });
  for (const abs of vendorFiles(repo).values()) {
    const rel = path.relative(path.join(repo, 'node_modules'), abs);
    assert.ok(rel && !rel.startsWith('..'), `vendor file under node_modules: ${abs}`);
    const to = path.join(dst, 'node_modules', rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(abs, to);
  }
}

async function freePort() {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise(r => s.close(r));
  return p;
}

async function startServer() {
  if (server) return `http://127.0.0.1:${serverPort}`;
  serverPort = await freePort();
  const content = await freePort();
  serverHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-relay-server-'));
  temps.push(serverHome);
  fs.writeFileSync(path.join(serverHome, 'config.json'), JSON.stringify({
    port: serverPort, contentPort: content, access: 'local', baseUrl: `http://127.0.0.1:${serverPort}`,
    lang: 'en', update: { mode: 'off' }, prompts: { pushDelay: -1 },
  }));
  const env = {
    ...process.env, MYDASH_HOME: serverHome, MYDASH_PORT: String(serverPort), MYDASH_CONTENT_PORT: String(content),
    MYDASH_LANG: 'en', MYDASH_TAILSCALE_CLI: path.join(serverHome, 'no-tailscale'),
    MYDASH_CODEX_HOME: path.join(serverHome, 'codex'),
    MYDASH_ANTIGRAVITY_HOME: path.join(serverHome, 'antigravity-config'), MYDASH_AGENT_HOMES: path.join(serverHome, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(serverHome, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(serverHome, 'workbuddy-ai'),
    MYDASH_ANTIGRAVITY_DATA: path.join(serverHome, 'antigravity-data'),
    MYDASH_CLAUDE_HOME: path.join(serverHome, 'claude'),
  };
  for (const k of ['MYDASH_DATA', 'MYDASH_BASE_URL', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'CLAUDECODE', 'CODEX_THREAD_ID']) delete env[k];
  server = spawn(process.execPath, ['server.mjs'], { cwd: repo, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${serverPort}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(base + '/healthz')).ok) return base; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}
let serverPort = 0;

test('assetId depends on content, not on modification times', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-relay-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-relay-b-'));
  temps.push(a, b);
  copyApp(a);
  copyApp(b);
  const id = assetId(a);
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(assetId(b), id);
  // 改掉第二份每个文件的修改时间，内容没变，资源号也不变
  const past = new Date('2001-02-03T04:05:06Z'), future = new Date('2031-02-03T04:05:06Z');
  for (const f of walk(b)) fs.utimesSync(f, past, future);
  assert.equal(assetId(b), id);
  // 改一个字节，资源号就不同
  const css = path.join(b, 'static', 'app.css');
  const bytes = fs.readFileSync(css);
  bytes[0] ^= 0xff;
  fs.writeFileSync(css, bytes);
  assert.notEqual(assetId(b), id);
});

test('exported files equal what the server serves', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-relay-export-'));
  temps.push(out);
  const exported = exportAssets(repo, out);
  assert.equal(exported.id, assetId(repo));
  assert.match(exported.id, /^[0-9a-f]{12}$/);
  assert.ok(exported.files > 0);
  const base = await startServer();
  for (const rel of ['static/ds.css', 'static/app.js', 'vendor/mermaid.min.js', 'vendor/pdfjs/build/pdf.min.mjs', 'i18n/zh.js']) {
    const res = await fetch(`${base}/_a/${exported.id}/${rel}`, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(res.status, 200, rel);
    assert.match(res.headers.get('cache-control') || '', /immutable/, rel);
    const served = Buffer.from(await res.arrayBuffer());
    const exportedFile = path.join(out, '_a', exported.id, ...rel.split('/'));
    assert.deepEqual(served, fs.readFileSync(exportedFile), rel);
  }
  assert.equal(fs.readFileSync(path.join(out, '_a', exported.id, 'i18n', 'zh.js'), 'utf8'), clientI18n(repo, 'zh'));
  assert.equal(fs.readFileSync(path.join(out, '_a', exported.id, 'i18n', 'en.js'), 'utf8'), clientI18n(repo, 'en'));
});

test('another asset id is not served', async () => {
  const base = await startServer();
  const res = await fetch(`${base}/_a/000000000000/static/ds.css`);
  assert.equal(res.status, 404);
});

test('relay pages load assets by content id', () => {
  const id = assetId(repo);
  views.setAssetId(id);
  const render = req => withLanRequest(req, () => views.notFoundPage('invented page'));
  const relay = render({ mydashWhere: 'relay' });
  assert.ok(relay.includes(`/_a/${id}/static/ds.css`), 'relay page uses the content-addressed stylesheet');
  assert.ok(relay.includes(`<meta name="mydash-asset-base" content="/_a/${id}">`), 'relay page announces the asset base');
  assert.ok(relay.includes(`/_a/${id}/i18n/en.js`), 'relay page loads translations by content id');
  assert.ok(relay.includes(`/_a/${id}/static/app.js`), 'relay page loads scripts by content id');
  assert.equal(relay.includes('?b='), false, 'relay page has no build query');
  const local = render({ mydashWhere: 'local' });
  assert.ok(local.includes('/static/ds.css?b='), 'local page keeps the build query');
  assert.equal(local.includes('mydash-asset-base'), false);
});

test('pdf-view imports are relative', () => {
  const src = fs.readFileSync(path.join(repo, 'static', 'pdf-view.mjs'), 'utf8');
  assert.equal(src.includes("'/vendor/"), false);
  assert.match(src, /from '\.\.\/vendor\/pdfjs\/build\/pdf\.min\.mjs'/);
});
