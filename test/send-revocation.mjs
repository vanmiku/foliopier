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
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'ag-config');
process.env.MYDASH_ANTIGRAVITY_DATA = path.join(home, 'ag-data');
process.env.LANG = 'C';
process.env.LC_ALL = 'C';
fs.mkdirSync(path.join(process.env.MYDASH_HOME, 'state/agents'), { recursive: true });
after(() => fs.rmSync(home, { recursive: true, force: true }));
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
  codexConnection.observe = async () => {
    await new Promise((r) => setTimeout(r, 10));
    setSend(false);
    return view;
  };
  codexConnection.peek = () => {
    setSend(false);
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

test('tmux: nothing is pasted and no key is sent when messaging was switched off while the buffer was loaded', async (t) => {
  const { which } = await import('../lib/sys.mjs');
  const tmux = which('tmux'),
    cc = which('cc');
  if (process.platform === 'win32' || !tmux || !cc) return t.skip('needs tmux and a C compiler');
  const dir = path.join(home, 'terminal');
  fs.mkdirSync(dir);
  const socket = path.join(dir, 'mux.sock'),
    received = path.join(dir, 'received.txt'),
    c = path.join(dir, 'input.c'),
    exe = path.join(dir, 'claude');
  fs.writeFileSync(
    c,
    `#include <termios.h>\n#include <unistd.h>\n#include <fcntl.h>\n#include <stdio.h>\nint main(int argc,char **argv){struct termios old,raw;tcgetattr(0,&old);raw=old;cfmakeraw(&raw);tcsetattr(0,TCSANOW,&raw);printf("\\033[?2004h❯ ");fflush(stdout);int f=open(argv[1],O_WRONLY|O_CREAT|O_APPEND,0600);char b[8192];while(1){int n=read(0,b,sizeof(b));if(n<=0)break;write(f,b,n);int stop=0;for(int i=0;i<n;i++)if(b[i]=='\\r')stop=1;if(stop)break;}close(f);tcsetattr(0,TCSANOW,&old);return 0;}`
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
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/revoke-111.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, jsonl([{ type: 'user', cwd: dir, message: { content: 'initial' } }]));
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents/revoke-111.json'),
    JSON.stringify({ agent: 'claude', state: 'idle', cwd: dir, at: new Date().toISOString(), transcript, tmux: { socket, pane, tty, serverPid: Number(pid), process: processIdentity(panePid) } })
  );
  const nativeDir = path.join(path.dirname(process.env.MYDASH_CLAUDE_PROJECTS), 'sessions');
  fs.mkdirSync(nativeDir, { recursive: true });
  const nativeProject = path.join(process.env.MYDASH_CLAUDE_PROJECTS, dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(nativeProject, { recursive: true });
  fs.copyFileSync(transcript, path.join(nativeProject, 'revoke-111.jsonl'));
  const me = processIdentity(panePid);
  fs.writeFileSync(path.join(nativeDir, me.pid + '.json'), JSON.stringify({ pid: me.pid, procStart: me.started, sessionId: 'revoke-111', cwd: dir, status: 'idle', kind: 'interactive', entrypoint: 'cli' }));
  // a tmux that does what tmux does, and then switches messaging off right after a load-buffer has finished
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'tmux'),
    `#!/bin/sh\n${tmux} "$@"\nrc=$?\nfor a in "$@"; do if [ "$a" = load-buffer ]; then echo '{"terminalSessions":{"enabled":true,"send":false}}' > "${CONFIG}.w" && mv "${CONFIG}.w" "${CONFIG}"; fi; done\nexit $rc\n`,
    { mode: 0o755 }
  );
  const savedPath = process.env.PATH;
  setSend(true);
  await s.refreshSession('revoke-111');
  let out;
  try {
    process.env.PATH = bin + path.delimiter + savedPath;
    for (let i = 0; i < 30; i++) {
      setSend(true);
      out = await s.sendSession('revoke-111', { text: 'Hello terminal', nonce: 'tmux-nonce-00001' });
      if (out.status === 403) break; // the guard checks pass once the fixture is ready; before that they refuse with 409
      await new Promise((r) => setTimeout(r, 30));
    }
  } finally {
    process.env.PATH = savedPath;
  }
  assert.equal(out.ok, false);
  assert.equal(out.status, 403, JSON.stringify(out));
  assert.match(out.error, /turned off/);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fs.readFileSync(received, 'utf8'), '', 'nothing was pasted and Enter was not sent');
  const buffers = (await run(tmux, ['-S', socket, 'list-buffers']).catch(() => ({ stdout: '' }))).stdout.trim();
  assert.equal(buffers, '', 'the loaded buffer was deleted');
  // what the page shows: the refused message is never "sent", "waiting" or "may have reached it"
  const shown = () => (s.readSession('revoke-111').deliveries || []).filter((d) => d.nonce === 'tmux-nonce-00001').map((d) => d.state);
  for (const state of shown()) assert.equal(state, 'not_sent');
  assert.equal(fs.existsSync(path.join(process.env.MYDASH_HOME, 'state/session-deliveries/revoke-111/tmux-nonce-00001.json')), false, 'no delivery record');
  // switched on again (and the real tmux), the unchanged draft with the same nonce is really delivered, once
  setSend(true);
  let again;
  for (let i = 0; i < 30; i++) {
    again = await s.sendSession('revoke-111', { text: 'Hello terminal', nonce: 'tmux-nonce-00001' });
    if (again.ok || again.status !== 409 || again.uncertain) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(again.ok, true, JSON.stringify(again));
  const deliveredBy = Date.now() + 3000;
  while (!fs.readFileSync(received, 'utf8').includes('\r') && Date.now() < deliveredBy) await new Promise((r) => setTimeout(r, 20));
  const got = fs.readFileSync(received, 'utf8');
  assert.equal(got.split('Hello terminal').length - 1, 1, 'delivered exactly once: ' + JSON.stringify(got));
  assert.ok(!shown().includes('not_sent'), 'the delivered message is no longer shown as not sent');
  // the same submit once more is answered from the record and types nothing
  assert.equal((await s.sendSession('revoke-111', { text: 'Hello terminal', nonce: 'tmux-nonce-00001' })).ok, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(received, 'utf8'), got);
});
