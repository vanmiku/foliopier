// 「在 Finder 中显示」：找到发布时的原文件，只给开在这台电脑上的浏览器用
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reveal-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
for (const k of ['CLAUDECODE', 'CODEX_THREAD_ID', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_DATA']) delete process.env[k];
const { publish } = await import('../lib/publish.mjs');
const { readMeta, cleanName } = await import('../lib/store.mjs');
const { sourceOf, onThisComputer, revealCommand } = await import('../lib/reveal.mjs');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reveal-src-'));
fs.mkdirSync(path.join(work, 'notes', 'img'), { recursive: true });
fs.writeFileSync(path.join(work, 'notes', 'plan.md'), '# Garden plan\n\n![bed](img/bed.png)\n');
fs.writeFileSync(path.join(work, 'notes', 'img', 'bed.png'), 'not really a png');
fs.writeFileSync(path.join(work, 'list.csv'), 'a,b\n1,2\n');
const here = os.hostname();

test('publishing remembers where each file came from', async () => {
  await publish([path.join(work, 'notes', 'plan.md'), path.join(work, 'list.csv')], { cwd: work, 'force-project': 'garden', slug: 'plan', title: 'Plan' });
  const ver = readMeta('garden', 'plan').versions.at(-1);
  const real = p => fs.realpathSync(p);
  assert.equal(real(sourceOf(ver, 'plan.md')), real(path.join(work, 'notes', 'plan.md')));
  assert.equal(real(sourceOf(ver, 'list.csv')), real(path.join(work, 'list.csv')));
  const img = ver.files.find(f => f.kind === 'image');
  assert.equal(real(sourceOf(ver, img.path)), real(path.join(work, 'notes', 'img', 'bed.png')));
});

test('older versions fall back to the paths they listed', () => {
  const file = { host: here, sources: ['/w/report.md'], files: [{ path: 'report.md' }] };
  assert.equal(sourceOf(file, 'report.md'), '/w/report.md');
  assert.equal(sourceOf(file, 'other.md'), null);
  const dir = { host: here, sources: ['/w/shots'], files: [{ path: 'a.png' }, { path: 'sub/b.png' }] };
  assert.equal(sourceOf(dir, 'sub/b.png'), '/w/shots/sub/b.png');
  const two = { host: here, sources: ['/w/shots', '/w/notes.md'], files: [{ path: 'shots/a.png' }, { path: 'notes.md' }] };
  assert.equal(sourceOf(two, 'shots/a.png'), '/w/shots/a.png');
  assert.equal(sourceOf(two, 'notes.md'), '/w/notes.md');
  assert.equal(sourceOf({ host: here, sources: ['(stdin)'], files: [{ path: 'note.md' }] }, 'note.md'), null);
  assert.equal(sourceOf({ host: here, sources: ['relative.md'], files: [{ path: 'relative.md' }] }, 'relative.md'), null);
  // a file read from stdin has no original, even when a folder of the same publication holds a file of that name
  assert.equal(sourceOf({ host: here, sources: ['/w/shots', '(stdin)'], files: [{ path: 'shots/a.png' }, { path: 'note.md' }] }, 'note.md'), null);
  assert.equal(sourceOf({ host: here, sources: ['/w/shots', '(stdin)'], files: [{ path: 'a.png', src: '/w/shots/a.png' }, { path: 'note.md' }] }, 'note.md'), null);
});

test('older versions look at the disk when the paths alone are ambiguous', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reveal-old-'));
  for (const sub of ['a/shots', 'b/shots', 'export.v1', 'x']) fs.mkdirSync(path.join(d, sub), { recursive: true });
  fs.writeFileSync(path.join(d, 'b', 'shots', 'z.png'), '');
  fs.writeFileSync(path.join(d, 'export.v1', 'e.csv'), '');
  fs.writeFileSync(path.join(d, 'x', 'x'), '');
  const twins = { host: here, sources: [path.join(d, 'a', 'shots'), path.join(d, 'b', 'shots')], files: [{ path: 'shots/z.png' }, { path: 'shots/missing.png' }] };
  assert.equal(sourceOf(twins, 'shots/z.png'), path.join(d, 'b', 'shots', 'z.png'));
  assert.equal(sourceOf(twins, 'shots/missing.png'), null);
  assert.equal(sourceOf({ host: here, sources: [path.join(d, 'export.v1')], files: [{ path: 'e.csv' }] }, 'e.csv'), path.join(d, 'export.v1', 'e.csv'));
  assert.equal(sourceOf({ host: here, sources: [path.join(d, 'x')], files: [{ path: 'x' }] }, 'x'), path.join(d, 'x', 'x'));
  fs.rmSync(d, { recursive: true, force: true });
});

test('names cannot become a parent folder once control characters are removed', () => {
  for (const s of ['\x01..', '.\x01.', '\x7f..', ' ..']) assert.equal(cleanName(s), '');
});

test('files published from another computer have no source here', () => {
  const files = [{ path: 'r.md', src: '/w/r.md' }];
  assert.equal(sourceOf({ host: 'someone-elses-laptop', sources: ['/w/r.md'], files }, 'r.md'), null);
  assert.equal(sourceOf({ host: here, remote: true, sources: ['/w/r.md'], files }, 'r.md'), null);
  assert.equal(sourceOf({ host: here, sources: ['/w/r.md'], files }, 'r.md'), '/w/r.md');
});

test('only a browser on this computer can show a file in Finder', () => {
  const own = Object.values(os.networkInterfaces()).flat().find(a => a && !a.internal && a.family === 'IPv4')?.address;
  const req = (remote, xff) => ({ socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {}, rawHeaders: [] });
  assert.equal(onThisComputer(req('127.0.0.1')), true);
  assert.equal(onThisComputer(req('::1')), true);
  assert.equal(onThisComputer(req('::ffff:127.0.0.1')), true);
  // through Tailscale serve: the browser's address is in X-Forwarded-For
  assert.equal(onThisComputer(req('127.0.0.1', '100.101.102.103')), false);
  assert.equal(onThisComputer(req('127.0.0.1', '127.0.0.1, 100.101.102.103')), false);
  assert.equal(onThisComputer(req('100.101.102.103')), false);
  assert.equal(onThisComputer(req('192.0.2.7')), false);
  // only this computer's own Tailscale addresses count through serve; another interface may overlap a tailnet address
  const ts = { tailscaleIps: new Set(['100.64.0.5', 'fd7a:115c:a1e0::5']) };
  assert.equal(onThisComputer(req('127.0.0.1', '100.64.0.5'), ts), true);
  assert.equal(onThisComputer(req('127.0.0.1', 'FD7A:115C:A1E0::5'), ts), true);
  assert.equal(onThisComputer(req('127.0.0.1', '100.64.0.5, 100.101.102.103'), ts), false);
  assert.equal(onThisComputer(req('127.0.0.1', '100.64.0.9'), { tailscaleIps: new Set(), addresses: new Set(['100.64.0.9']) }), false);
  // headers past Node's limit are dropped, X-Forwarded-For among them
  const full = { ...req('127.0.0.1'), rawHeaders: new Array(4000).fill('x') };
  assert.equal(onThisComputer(full), false);
  assert.equal(onThisComputer({ ...req('127.0.0.1'), headers: { 'x-forwarded-proto': 'https' } }), false);
  if (own) {
    assert.equal(onThisComputer(req('127.0.0.1', own), { tailscaleIps: new Set() }), false);
    assert.equal(onThisComputer(req(own)), true);
  }
});

test('each system gets its own file manager command', () => {
  assert.deepEqual(revealCommand('darwin', '/w/a b.md'), { cmd: '/usr/bin/open', args: ['-R', '--', '/w/a b.md'] });
  const win = revealCommand('win32', 'C:\\w\\a b.md');
  assert.equal(win.cmd, 'explorer.exe');
  assert.deepEqual(win.args, ['/select,"C:\\w\\a b.md"']);
  assert.equal(win.verbatim, true);
  assert.deepEqual(revealCommand('linux', '/w/a b.md'), { cmd: 'xdg-open', args: ['/w'] });
});
