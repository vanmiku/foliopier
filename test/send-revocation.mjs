// Messaging switched off while a send is waiting: whatever the last wait was (a tmux buffer load, the Codex app being asked), nothing
// is delivered after it, and the API says so. The switch is flipped from inside the mocked wait, i.e. exactly between the last
// wait and the mutation. Every id and text is invented; temp folders only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-revoke-'));
process.env.MYDASH_HOME = path.join(home, 'app');
process.env.MYDASH_CLAUDE_PROJECTS = path.join(home, 'claude');
process.env.MYDASH_CODEX_HOME = path.join(home, 'codex');
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'ag-config'); process.env.MYDASH_AGENT_HOMES = path.join(home, 'agent-homes'); process.env.MYDASH_WORKBUDDY_HOME = path.join(home, 'workbuddy'); process.env.MYDASH_WORKBUDDY_AI_HOME = path.join(home, 'workbuddy-ai');
process.env.MYDASH_ANTIGRAVITY_DATA = path.join(home, 'ag-data');
process.env.LANG = 'C';
process.env.LC_ALL = 'C';
fs.mkdirSync(path.join(process.env.MYDASH_HOME, 'state/agents'), { recursive: true });
// something of the server side may still be writing under home (the app worker's timer): retry instead of failing on ENOTEMPTY
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
const CONFIG = path.join(process.env.MYDASH_HOME, 'config.json');
const setSend = (send) => {
  fs.writeFileSync(CONFIG + '.t', JSON.stringify({ terminalSessions: { enabled: true, send } }));
  fs.renameSync(CONFIG + '.t', CONFIG);
};
setSend(true);
const s = await import('../lib/sessions.mjs');
const { codexConnection } = await import('../lib/codex-connection.mjs');
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';

test('Codex: a message is not stored for delivery when messaging was switched off while the app was being asked', async () => {
  const id = '4f6c0a7e-1111-4222-8333-444455556666';
  const cwd = path.join(home, 'codex-work');
  fs.mkdirSync(cwd);
  const day = path.join(process.env.MYDASH_CODEX_HOME, 'sessions/2026/12/01');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-12-01T00-00-00-${id}.jsonl`), jsonl([{ type: 'session_meta', payload: { id, cwd, source: 'cli' } }]));
  await s.refreshSession(id, { waitForApp: false });
  assert.ok(s.readSession(id), 'the fixture session is known');
  const view = { connected: true, state: 'idle', turns: [], connectionSource: 'daemon' };
  // the app is "asked" (observe) or looked at (peek): the switch is turned off meanwhile
  // once: a call still under way when the test has moved on must not switch messaging off for the tests after it
  let switched = false;
  const switchOff = () => {
    if (!switched) setSend(false);
    switched = true;
  };
  codexConnection.observe = async () => {
    await new Promise((r) => setTimeout(r, 10));
    switchOff();
    return view;
  };
  codexConnection.peek = () => {
    switchOff();
    return view;
  };
  const out = await s.sendSession(id, { text: 'Please carry on', nonce: 'codex-nonce-0001' });
  assert.equal(out.ok, false);
  assert.equal(out.status, 403);
  assert.match(out.error, /turned off/);
  const queued = path.join(process.env.MYDASH_HOME, 'state/app-deliveries', id);
  assert.deepEqual(fs.existsSync(queued) ? fs.readdirSync(queued) : [], [], 'nothing was stored for delivery');
  assert.ok(!(s.readSession(id).deliveries || []).some((d) => d.nonce === 'codex-nonce-0001'), 'the refused message is not shown');
  // switched on again, the same nonce is a fresh attempt: stored for delivery once
  setSend(true);
  codexConnection.observe = async () => view;
  codexConnection.peek = () => view;
  const again = await s.sendSession(id, { text: 'Please carry on', nonce: 'codex-nonce-0001' });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.delivery.nonce, 'codex-nonce-0001');
  assert.equal((s.readSession(id).deliveries || []).filter((d) => d.nonce === 'codex-nonce-0001').length, 1);
});

// A real tmux with a tiny raw-mode program in the pane that records everything it receives, registered as a Claude Code session. It
// keeps running after Enter: a terminal that went away would make a repeated submit fail its liveness checks before the record is
// consulted (that raced the end of the session, and Linux saw the end first), and a live one also shows that a replay types nothing.
// `tmux` on PATH is a wrapper: during a load-buffer it marks "loading" (a file) for 300 ms, so a test can read the session while the
// buffer is being loaded, and, when the file `off-on-load` exists, it switches messaging off right after the load has finished.
async function terminalFixture(t, sid) {
  const { which } = await import('../lib/sys.mjs');
  const tmux = which('tmux'),
    cc = which('cc');
  if (process.platform === 'win32' || !tmux || !cc) return null;
  const dir = path.join(home, 'terminal-' + sid);
  fs.mkdirSync(dir);
  const socket = path.join(dir, 'mux.sock'),
    received = path.join(dir, 'received.txt'),
    c = path.join(dir, 'input.c'),
    exe = path.join(dir, 'claude');
  fs.writeFileSync(
    c,
    `#include <termios.h>\n#include <unistd.h>\n#include <fcntl.h>\n#include <stdio.h>\nint main(int argc,char **argv){struct termios old,raw;tcgetattr(0,&old);raw=old;cfmakeraw(&raw);tcsetattr(0,TCSANOW,&raw);printf("\\033[?2004h❯ ");fflush(stdout);int f=open(argv[1],O_WRONLY|O_CREAT|O_APPEND,0600);char b[8192];while(1){int n=read(0,b,sizeof(b));if(n<=0)break;write(f,b,n);}close(f);tcsetattr(0,TCSANOW,&old);return 0;}`
  );
  await run(cc, [c, '-o', exe]);
  await run(tmux, ['-S', socket, '-f', '/dev/null', 'new-session', '-d', '-x', '100', '-y', '30', 'sleep 0.5; exec ' + exe + ' ' + received]);
  t.after(() => run(tmux, ['-S', socket, 'kill-server']).catch(() => {}));
  const readyBy = Date.now() + 5000;
  while (!fs.existsSync(received) && Date.now() < readyBy) await new Promise((r) => setTimeout(r, 10));
  assert(fs.existsSync(received), 'the fixture did not start');
  const [pane, tty, pid] = (await run(tmux, ['-S', socket, 'display-message', '-p', '#{pane_id}\t#{pane_tty}\t#{pid}'])).stdout.trim().split('\t');
  const panePid = Number((await run(tmux, ['-S', socket, 'display-message', '-p', '#{pane_pid}'])).stdout.trim());
  const { processIdentity } = await import('../lib/session-process.mjs');
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, `project/${sid}.jsonl`);
  const nativeProject = path.join(process.env.MYDASH_CLAUDE_PROJECTS, dir.replace(/[^A-Za-z0-9]/g, '-'));
  const writeTranscript = (rows) => {
    for (const f of [transcript, path.join(nativeProject, sid + '.jsonl')]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, jsonl(rows));
    }
  };
  writeTranscript([{ type: 'user', cwd: dir, message: { content: 'initial' } }]);
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, `state/agents/${sid}.json`),
    JSON.stringify({ agent: 'claude', state: 'idle', cwd: dir, at: new Date().toISOString(), transcript, tmux: { socket, pane, tty, serverPid: Number(pid), process: processIdentity(panePid) } })
  );
  const nativeDir = path.join(path.dirname(process.env.MYDASH_CLAUDE_PROJECTS), 'sessions');
  fs.mkdirSync(nativeDir, { recursive: true });
  const me = processIdentity(panePid);
  fs.writeFileSync(path.join(nativeDir, me.pid + '.json'), JSON.stringify({ pid: me.pid, procStart: me.started, sessionId: sid, cwd: dir, status: 'idle', kind: 'interactive', entrypoint: 'cli' }));
  const bin = path.join(dir, 'bin'),
    loading = path.join(dir, 'loading'),
    offOnLoad = path.join(dir, 'off-on-load');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'tmux'),
    `#!/bin/sh\nload=0\nfor a in "$@"; do [ "$a" = load-buffer ] && load=1; done\n[ $load = 1 ] && : > "${loading}"\n${tmux} "$@"\nrc=$?\nif [ $load = 1 ]; then sleep 0.3; [ -e "${offOnLoad}" ] && echo '{"terminalSessions":{"enabled":true,"send":false}}' > "${CONFIG}.w" && mv "${CONFIG}.w" "${CONFIG}"; rm -f "${loading}"; fi\nexit $rc\n`,
    { mode: 0o755 }
  );
  const savedPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + savedPath;
  t.after(() => {
    process.env.PATH = savedPath;
  });
  setSend(true);
  await s.refreshSession(sid);
  const deliveries = path.join(process.env.MYDASH_HOME, 'state/session-deliveries', sid);
  return {
    tmux,
    socket,
    received,
    writeTranscript,
    loading,
    offOnLoad,
    record: (nonce) => path.join(deliveries, nonce + '.json'),
    receipt: (nonce) => path.join(deliveries, nonce + '.status.json'),
    shown: (nonce) => (s.readSession(sid).deliveries || []).filter((d) => d.nonce === nonce).map((d) => d.state),
    // send, retrying while the guards still refuse because the pane is not ready yet (409, nothing handed over)
    async send(text, nonce) {
      let out;
      for (let i = 0; i < 30; i++) {
        out = await s.sendSession(sid, { text, nonce });
        if (out.ok || out.status !== 409 || out.uncertain) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      return out;
    },
    // what the page would show for `nonce` at every moment the buffer is being loaded; onLoad runs once, at the first such moment
    watchLoad(nonce, onLoad) {
      const seen = [];
      let first = true;
      const timer = setInterval(() => {
        if (!fs.existsSync(loading)) return;
        if (first && onLoad) onLoad();
        first = false;
        seen.push(...this.shown(nonce), 'read');
      }, 10);
      return { seen, stop: () => clearInterval(timer) };
    },
  };
}
const NOT_YET_SENT = (states) => states.filter((x) => x !== 'read' && x !== 'not_sent');

test('tmux: nothing is pasted and no key is sent when messaging was switched off while the buffer was loaded', async (t) => {
  const f = await terminalFixture(t, 'revoke-111');
  if (!f) return t.skip('needs tmux and a C compiler');
  fs.writeFileSync(f.offOnLoad, '');
  const watch = f.watchLoad('tmux-nonce-00001');
  let out;
  try {
    out = await f.send('Hello terminal', 'tmux-nonce-00001');
  } finally {
    watch.stop();
    fs.rmSync(f.offOnLoad, { force: true });
  }
  assert.equal(out.ok, false);
  assert.equal(out.status, 403, JSON.stringify(out));
  assert.match(out.error, /turned off/);
  assert.ok(watch.seen.includes('read'), 'the session was read while the buffer was loaded');
  assert.deepEqual(NOT_YET_SENT(watch.seen), [], 'never shown as sent before it was authorised');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fs.readFileSync(f.received, 'utf8'), '', 'nothing was pasted and Enter was not sent');
  const buffers = (await run(f.tmux, ['-S', f.socket, 'list-buffers']).catch(() => ({ stdout: '' }))).stdout.trim();
  assert.equal(buffers, '', 'the loaded buffer was deleted');
  // what the page shows: the refused message is never "sent", "waiting" or "may have reached it"
  for (const state of f.shown('tmux-nonce-00001')) assert.equal(state, 'not_sent');
  assert.equal(fs.existsSync(f.record('tmux-nonce-00001')), false, 'no delivery record');
  assert.equal(fs.existsSync(f.receipt('tmux-nonce-00001')), false, 'no receipt');
  // switched on again, the unchanged draft with the same nonce is really delivered, once
  setSend(true);
  const again = await f.send('Hello terminal', 'tmux-nonce-00001');
  assert.equal(again.ok, true, JSON.stringify(again));
  const deliveredBy = Date.now() + 3000;
  while (!fs.readFileSync(f.received, 'utf8').includes('\r') && Date.now() < deliveredBy) await new Promise((r) => setTimeout(r, 20));
  const got = fs.readFileSync(f.received, 'utf8');
  assert.equal(got.split('Hello terminal').length - 1, 1, 'delivered exactly once: ' + JSON.stringify(got));
  assert.equal(got.split('\r').length - 1, 1, 'Enter arrived, once: ' + JSON.stringify(got));
  assert.ok(got.indexOf('\r') > got.indexOf('Hello terminal'), 'after the text');
  assert.ok(!f.shown('tmux-nonce-00001').includes('not_sent'), 'the delivered message is no longer shown as not sent');
  // the same submit once more is answered from the record and types nothing
  assert.equal((await s.sendSession('revoke-111', { text: 'Hello terminal', nonce: 'tmux-nonce-00001' })).ok, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(f.received, 'utf8'), got);
});

test('tmux: while the buffer is being loaded, no read of the session reports the message as sent', async (t) => {
  const f = await terminalFixture(t, 'revoke-222');
  if (!f) return t.skip('needs tmux and a C compiler');
  const watch = f.watchLoad('tmux-nonce-00002');
  let out;
  try {
    out = await f.send('A different invented line', 'tmux-nonce-00002');
  } finally {
    watch.stop();
  }
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(watch.seen.includes('read'), 'the session was read while the buffer was loaded');
  assert.deepEqual(NOT_YET_SENT(watch.seen), [], 'nothing is shown before the paste: ' + JSON.stringify(watch.seen));
  assert.deepEqual(f.shown('tmux-nonce-00002'), ['waiting_receipt'], 'after the paste it is shown as sent');
});

test('tmux: a refused attempt leaves no receipt that would mark a later authorised retry as already answered', async (t) => {
  const f = await terminalFixture(t, 'revoke-333');
  if (!f) return t.skip('needs tmux and a C compiler');
  const text = 'An invented question for the stale receipt case';
  fs.writeFileSync(f.offOnLoad, '');
  // while the buffer is loaded the transcript gains an identical, answered turn from 800 ms earlier, and the page reads the session
  const watch = f.watchLoad('tmux-nonce-00003', () => {
    const at = new Date(Date.now() - 800).toISOString();
    f.writeTranscript([
      { type: 'user', uuid: 'old-u1', timestamp: at, message: { content: text } },
      { type: 'assistant', uuid: 'old-a1', parentUuid: 'old-u1', timestamp: at, message: { content: [{ type: 'text', text: 'An earlier invented answer' }] } },
      { type: 'system', subtype: 'turn_duration', uuid: 'old-s1', parentUuid: 'old-a1', timestamp: at },
    ]);
  });
  let out;
  try {
    out = await f.send(text, 'tmux-nonce-00003');
  } finally {
    watch.stop();
    fs.rmSync(f.offOnLoad, { force: true });
  }
  assert.equal(out.status, 403, JSON.stringify(out));
  assert.ok(watch.seen.includes('read'), 'the session was read while the buffer was loaded');
  assert.equal(fs.existsSync(f.receipt('tmux-nonce-00003')), false, 'the refusal leaves no receipt behind');
  // 121 s later, messaging on: the same nonce is really sent, and it waits for its own reply
  setSend(true);
  const realNow = Date.now;
  Date.now = () => realNow() + 121_000;
  try {
    const again = await f.send(text, 'tmux-nonce-00003');
    assert.equal(again.ok, true, JSON.stringify(again));
    const states = f.shown('tmux-nonce-00003');
    assert.equal(states.length, 1);
    assert.ok(['waiting_receipt', 'working'].includes(states[0]), 'shown as ' + states[0]);
  } finally {
    Date.now = realNow;
  }
  const deliveredBy = Date.now() + 3000;
  while (!fs.readFileSync(f.received, 'utf8').includes('\r') && Date.now() < deliveredBy) await new Promise((r) => setTimeout(r, 20));
  const got = fs.readFileSync(f.received, 'utf8');
  assert.equal(got.split(text).length - 1, 1);
  assert.equal(got.split('\r').length - 1, 1, 'Enter arrived, once: ' + JSON.stringify(got));
  assert.ok(got.indexOf('\r') > got.indexOf(text), 'after the text');
});

// Pinned sends: the session's workspace moves to another project while the channel is being readied. The pin is checked against the
// session as it is at the last moment (never a remembered reading), so nothing is stored or sent.
test('Codex: a pinned message is refused when the workspace moves while the app is being asked; a wrong pin never masks a revocation', async () => {
  setSend(true); // on its own: where the terminal tests are skipped (no tmux), nothing before this switches it back on
  const id = '4f6c0a7e-1111-4222-8333-777788889999';
  const cwd = path.join(home, 'pin-work'),
    moved = path.join(home, 'pin-moved');
  fs.mkdirSync(cwd);
  fs.mkdirSync(moved);
  const day = path.join(process.env.MYDASH_CODEX_HOME, 'sessions/2026/12/02');
  fs.mkdirSync(day, { recursive: true });
  const rollout = path.join(day, `rollout-2026-12-02T00-00-00-${id}.jsonl`);
  const writeRollout = (folder) => fs.writeFileSync(rollout, jsonl([{ type: 'session_meta', payload: { id, cwd: folder, source: 'cli' } }]));
  writeRollout(cwd);
  await s.refreshSession(id, { waitForApp: false });
  const expect = { agent: 'codex', project: 'pin-work', transport: 'codex-app' };
  const view = { connected: true, state: 'idle', turns: [], connectionSource: 'daemon' };
  const queued = path.join(process.env.MYDASH_HOME, 'state/app-deliveries', id);
  const stored = () => (fs.existsSync(queued) ? fs.readdirSync(queued).filter((f) => f.endsWith('.json')) : []);
  codexConnection.peek = () => ({ connected: false });
  codexConnection.observe = async () => {
    await new Promise((r) => setTimeout(r, 10));
    writeRollout(moved);
    return view;
  };
  let out = await s.sendSession(id, { text: 'Pinned while moving', nonce: 'codex-pin-moved-1', expect });
  assert.deepEqual([out.ok, out.status, out.code, out.uncertain], [false, 409, 'expect_mismatch', undefined], JSON.stringify(out));
  assert.deepEqual(stored(), [], 'nothing was stored for delivery');
  // revoked while asked, and pinned wrongly too: the revocation is what is reported
  writeRollout(cwd);
  codexConnection.observe = async () => {
    setSend(false);
    return view;
  };
  out = await s.sendSession(id, { text: 'Pinned and revoked', nonce: 'codex-pin-revoke1', expect: { ...expect, project: 'another-project' } });
  setSend(true);
  assert.equal(out.status, 403, JSON.stringify(out));
  // the pin holds: stored, and said so; a retry of that nonce under another pin, or a pin for one stored without, is refused
  codexConnection.observe = async () => view;
  codexConnection.peek = () => view;
  out = await s.sendSession(id, { text: 'Pinned and kept', nonce: 'codex-pin-kept-11', expect });
  assert.deepEqual([out.ok, out.expected], [true, true], JSON.stringify(out));
  out = await s.sendSession(id, { text: 'Pinned and kept', nonce: 'codex-pin-kept-11', expect });
  assert.deepEqual([out.ok, out.expected], [true, true]);
  out = await s.sendSession(id, { text: 'Pinned and kept', nonce: 'codex-pin-kept-11', expect: { ...expect, project: 'another-project' } });
  assert.equal(out.code, 'expect_mismatch');
  assert.equal((await s.sendSession(id, { text: 'Stored unpinned', nonce: 'codex-unpinned-11' })).ok, true);
  out = await s.sendSession(id, { text: 'Stored unpinned', nonce: 'codex-unpinned-11', expect });
  // refused, and uncertain: the stored message (sent without this pin) may already have gone out
  assert.deepEqual([out.ok, out.code, out.expected, out.uncertain], [false, 'expect_mismatch', undefined, true]);
  // only the pinned channel is tried: the App is this session's channel, so a pin on the terminal is refused (never typed instead)
  out = await s.sendSession(id, { text: 'Pinned to the terminal', nonce: 'codex-pin-tmux-11', expect: { ...expect, transport: 'tmux' } });
  assert.equal(out.code, 'expect_mismatch');
  // and when the App cannot take it, a pin on the App is refused rather than tried through the terminal (unpinned: as before)
  const unusable = { connected: false, reason: 'app_incompatible' };
  codexConnection.observe = async () => unusable;
  codexConnection.peek = () => unusable;
  out = await s.sendSession(id, { text: 'App only', nonce: 'codex-pin-noapp-1', expect });
  assert.deepEqual([out.status, out.code], [409, 'expect_mismatch'], JSON.stringify(out));
  out = await s.sendSession(id, { text: 'App only', nonce: 'codex-loose-noap1' });
  assert.equal(out.code, undefined);
  assert.match(out.error, /view-only/);
  assert.ok(!stored().includes('codex-pin-tmux-11.json') && !stored().includes('codex-pin-noapp-1.json'));
  // a nonce that is not a string is refused at the boundary
  assert.equal((await s.sendSession(id, { text: 'Array nonce', nonce: ['codex-array-0001'] })).status, 400);
});

test('tmux: a pinned message is refused when the workspace moves while the buffer is loaded; nothing is pasted', async (t) => {
  const f = await terminalFixture(t, 'revoke-444');
  if (!f) return t.skip('needs tmux and a C compiler');
  const project = s.readSession('revoke-444').project;
  const expect = { agent: 'claude', project, transport: 'tmux' };
  const moved = path.join(home, 'tmux-moved');
  fs.mkdirSync(moved);
  const watch = f.watchLoad('tmux-pin-moved-1', () => f.writeTranscript([{ type: 'user', cwd: moved, message: { content: 'initial' } }]));
  let out;
  try {
    for (let i = 0; i < 30; i++) {
      out = await s.sendSession('revoke-444', { text: 'Pinned while moving', nonce: 'tmux-pin-moved-1', expect });
      if (out.code === 'expect_mismatch' || out.ok || out.status !== 409) break;
      await new Promise((r) => setTimeout(r, 30));
    }
  } finally {
    watch.stop();
  }
  assert.deepEqual([out.ok, out.status, out.code, out.uncertain], [false, 409, 'expect_mismatch', undefined], JSON.stringify(out));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fs.readFileSync(f.received, 'utf8'), '', 'nothing was pasted');
  assert.equal(fs.existsSync(f.record('tmux-pin-moved-1')), false, 'no delivery record');
  // back in its own folder, pinned: delivered once and said so; the same nonce under another pin is refused, and types nothing
  const dir = path.join(home, 'terminal-revoke-444');
  f.writeTranscript([{ type: 'user', cwd: dir, message: { content: 'initial' } }]);
  for (let i = 0; i < 30; i++) {
    out = await s.sendSession('revoke-444', { text: 'Pinned and kept', nonce: 'tmux-pin-kept-11', expect });
    if (out.ok || out.status !== 409 || out.code) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.deepEqual([out.ok, out.expected], [true, true], JSON.stringify(out));
  const deliveredBy = Date.now() + 3000;
  while (!fs.readFileSync(f.received, 'utf8').includes('\r') && Date.now() < deliveredBy) await new Promise((r) => setTimeout(r, 20));
  const got = fs.readFileSync(f.received, 'utf8');
  out = await s.sendSession('revoke-444', { text: 'Pinned and kept', nonce: 'tmux-pin-kept-11', expect: { ...expect, project: 'another-project' } });
  assert.deepEqual([out.code, out.uncertain], ['expect_mismatch', true], 'a replay of a typed message: it did go out');
  assert.equal((await s.sendSession('revoke-444', { text: 'Pinned and kept', nonce: 'tmux-pin-kept-11', expect })).expected, true);
  // a pin on Remote Control (not connected here) is refused, never typed into the terminal instead
  out = await s.sendSession('revoke-444', { text: 'Remote only', nonce: 'tmux-pin-remote-1', expect: { ...expect, transport: 'claude-remote' } });
  assert.equal(out.code, 'expect_mismatch');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(f.received, 'utf8'), got, 'nothing more was typed');
});

test('Codex: a pin names the project as the session shows it: a symlinked or case-different folder pins, another project does not', async () => {
  setSend(true); // on its own: where the terminal tests are skipped (no tmux), nothing before this switches it back on
  const view = { connected: true, state: 'idle', turns: [], connectionSource: 'daemon' };
  codexConnection.observe = async () => view;
  codexConnection.peek = () => view;
  const day = path.join(process.env.MYDASH_CODEX_HOME, 'sessions/2026/12/03');
  fs.mkdirSync(day, { recursive: true });
  const session = async (id, cwd) => {
    fs.writeFileSync(path.join(day, `rollout-2026-12-03T00-00-00-${id}.jsonl`), jsonl([{ type: 'session_meta', payload: { id, cwd, source: 'cli' } }]));
    await s.refreshSession(id, { waitForApp: false });
    return s.readSession(id).project;
  };
  const pinned = (id, project, nonce) =>
    s.sendSession(id, { text: 'Pinned by name', nonce, expect: { agent: 'codex', project, transport: 'codex-app' } });
  // a symlinked folder: shown (and pinned) under the link's name, confirmed by git as the same folder
  const real = path.join(home, 'real-proj'),
    link = path.join(home, 'link-proj');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  const linked = '4f6c0a7e-1111-4222-8333-aaaa00000001';
  assert.equal(await session(linked, link), 'link-proj');
  let out = await pinned(linked, 'link-proj', 'codex-pin-link-01');
  assert.deepEqual([out.ok, out.expected], [true, true], JSON.stringify(out));
  // a folder written in another case than on disk (only where the file system ignores case)
  fs.mkdirSync(path.join(home, 'CaseProj'));
  if (fs.existsSync(path.join(home, 'caseproj'))) {
    const cased = '4f6c0a7e-1111-4222-8333-aaaa00000002';
    const shown = await session(cased, path.join(home, 'caseproj'));
    out = await pinned(cased, shown, 'codex-pin-case-01');
    assert.deepEqual([out.ok, out.expected], [true, true], JSON.stringify(out));
  }
  // a linked worktree: shown as its main checkout's project, and git confirms that; a pin naming the worktree's own folder is
  // another project
  const repo = path.join(home, 'repo-proj'),
    worktree = path.join(home, 'wt-proj');
  fs.mkdirSync(repo);
  const git = (...args) => run('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.invalid', ...args]);
  await git('init', '-q', repo);
  await git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'An invented first commit');
  await git('-C', repo, 'worktree', 'add', '-q', '-b', 'wt-branch', worktree);
  const inRepo = '4f6c0a7e-1111-4222-8333-aaaa00000003';
  assert.equal(await session(inRepo, worktree), 'repo-proj');
  out = await pinned(inRepo, 'wt-proj', 'codex-pin-repo-01');
  assert.deepEqual([out.ok, out.code], [false, 'expect_mismatch']);
  out = await pinned(inRepo, 'repo-proj', 'codex-pin-repo-02');
  assert.deepEqual([out.ok, out.expected], [true, true], JSON.stringify(out));
  // a pinned replay of a message cancelled before it went out is not answered as sent: unconfirmed, and uncertain
  assert.equal(s.cancelAppDelivery(inRepo, 'codex-pin-repo-02'), true);
  out = await pinned(inRepo, 'repo-proj', 'codex-pin-repo-02');
  assert.deepEqual([out.ok, out.status, out.code, out.uncertain], [false, 409, 'unconfirmed', true], JSON.stringify(out));
  // any refusal of a replay says it may have gone out, even an early one (messaging off); a new message's refusal does not
  setSend(false);
  try {
    out = await s.sendSession(inRepo, { text: 'Pinned by name', nonce: 'codex-pin-link-01' });
    assert.equal(out.status, 403);
    out = await s.sendSession(linked, { text: 'Pinned by name', nonce: 'codex-pin-link-01' });
    assert.deepEqual([out.status, out.uncertain], [403, true]);
    out = await s.sendSession(linked, { text: 'A new message', nonce: 'codex-pin-new-001' });
    assert.deepEqual([out.status, out.uncertain], [403, undefined]);
  } finally {
    setSend(true);
  }
});
