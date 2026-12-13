// The small caches that keep a page from re-reading the disk for every item: they must answer from memory while nothing
// changed, and notice a change at once (the sessions list, the settings, the replies to a document, the process table).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-caches-'));
process.env.MYDASH_HOME = path.join(home, 'app');
process.env.MYDASH_CLAUDE_PROJECTS = path.join(home, 'claude');
process.env.MYDASH_CODEX_HOME = path.join(home, 'codex');
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'antigravity-config');
process.env.MYDASH_ANTIGRAVITY_DATA = path.join(home, 'antigravity-data');
after(() => fs.rmSync(home, { recursive: true, force: true }));
fs.mkdirSync(process.env.MYDASH_HOME, { recursive: true });
const store = await import('../lib/store.mjs');
const responses = await import('../lib/responses.mjs');
const sessions = await import('../lib/sessions.mjs');
const proc = await import('../lib/session-process.mjs');
const { inRequest } = await import('../lib/request-scope.mjs');
const writeConfig = (c) => {
  const tmp = store.CONFIG_PATH + '.t';
  fs.writeFileSync(tmp, JSON.stringify(c));
  fs.renameSync(tmp, store.CONFIG_PATH);
};

test('peekConfig follows a changed settings file at once, frozen, and never keeps a failed read', async () => {
  writeConfig({ autoArchiveDays: 5 });
  assert.equal(store.peekConfig().autoArchiveDays, 5);
  assert.throws(() => {
    store.peekConfig().autoArchiveDays = 9;
  }, TypeError);
  writeConfig({ autoArchiveDays: 7 }); // same size: the new file is a new inode
  assert.equal(store.peekConfig().autoArchiveDays, 7);
  // a file that cannot be read right now is not remembered as empty settings
  fs.writeFileSync(store.CONFIG_PATH + '.t', JSON.stringify({ autoArchiveDays: 8 }));
  fs.renameSync(store.CONFIG_PATH + '.t', store.CONFIG_PATH);
  const canChmod = process.platform !== 'win32' && process.getuid?.() !== 0;
  if (canChmod) {
    fs.chmodSync(store.CONFIG_PATH, 0o000);
    assert.equal(store.peekConfig().autoArchiveDays, undefined);
    fs.chmodSync(store.CONFIG_PATH, 0o600);
  }
  assert.equal(store.peekConfig().autoArchiveDays, 8);
  // inside one request a second look is free, a write by this process shows at once, the next request looks again
  const seen = await inRequest(async () => {
    const first = store.peekConfig().autoArchiveDays;
    writeConfig({ autoArchiveDays: 11 }); // another process writes: this request keeps what it saw
    const second = store.peekConfig().autoArchiveDays;
    store.updateConfig((c) => ({ ...c, autoArchiveDays: 12 })); // this process writes: seen at once
    return [first, second, store.peekConfig().autoArchiveDays];
  });
  assert.deepEqual(seen, [8, 8, 12]);
  writeConfig({ autoArchiveDays: 13 });
  assert.equal(store.peekConfig().autoArchiveDays, 13); // outside a request nothing is remembered but the stat key
});

test('peekResponses reads a file once, sees any change on the next look, and never keeps a failed read', async () => {
  const item = path.join(store.DATA_DIR, 'proj', 'doc');
  fs.mkdirSync(item, { recursive: true });
  const file = path.join(item, 'responses.json');
  assert.deepEqual(responses.peekResponses('proj', 'doc').approvals, []); // no file: empty
  fs.writeFileSync(file, JSON.stringify({ comments: [{ id: 'c1', status: 'open' }] }));
  const first = responses.peekResponses('proj', 'doc');
  assert.equal(first.comments.length, 1);
  assert.equal(responses.peekResponses('proj', 'doc'), first); // same object: nothing re-read
  assert.throws(() => first.comments.push({}), TypeError);
  fs.writeFileSync(file + '.n', JSON.stringify({ comments: [{ id: 'c1' }, { id: 'c2' }] }));
  fs.renameSync(file + '.n', file);
  assert.equal(responses.peekResponses('proj', 'doc').comments.length, 2); // no turn to wait for
  // a read that fails is not remembered as "no replies"
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    fs.chmodSync(file, 0o000);
    assert.equal(responses.peekResponses('proj', 'doc').comments.length, 0);
    fs.chmodSync(file, 0o600);
  }
  assert.equal(responses.peekResponses('proj', 'doc').comments.length, 2);
  // a write made through the module shows in the very next read, also inside a request
  await inRequest(async () => {
    assert.equal(responses.peekResponses('proj', 'doc').approvals.length, 0);
    await responses.addApproval('proj', 'doc', { v: 1, answers: {}, from: 'test' });
    assert.equal(responses.peekResponses('proj', 'doc').approvals.length, 1);
  });
  // readResponses stays a private, mutable copy
  const own = responses.readResponses('proj', 'doc');
  own.comments.push({ id: 'x' });
  assert.equal(responses.peekResponses('proj', 'doc').comments.length, 2);
});

test('the session list snapshot hands out copies and is dropped by a change of settings', () => {
  writeConfig({ terminalSessions: { enabled: true } });
  const one = sessions.listSessionsSnapshot();
  assert.deepEqual(one, []);
  one.push({ id: 'junk' });
  assert.deepEqual(sessions.listSessionsSnapshot(), []);
  // a session appears (a hook file for a transcript): the snapshot is only a moment old, a send/connect/refresh drops it
  const claude = path.join(home, 'claude', 'p');
  fs.mkdirSync(claude, { recursive: true });
  const id = 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa';
  const transcript = path.join(claude, id + '.jsonl');
  const cwd = path.join(home, 'work');
  fs.mkdirSync(cwd);
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'hello there' } }) + '\n');
  fs.mkdirSync(path.join(process.env.MYDASH_HOME, 'state/agents'), { recursive: true });
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', cwd, transcript, state: 'idle', at: new Date().toISOString() })
  );
  assert.equal(sessions.listSessions().length, 1); // the live list sees it now
  writeConfig({ terminalSessions: { enabled: false } });
  assert.deepEqual(sessions.listSessionsSnapshot(), []); // settings changed: not an old answer
  writeConfig({ terminalSessions: { enabled: true } });
  assert.equal(sessions.listSessionsSnapshot().length, 1);
});

test('one ps answers for many pids, a dead pid is dropped at once, fresh skips what was remembered', async () => {
  if (process.platform === 'win32') return;
  const a = proc.processIdentity(process.pid);
  assert.equal(a.pid, process.pid);
  assert.equal(a.command, path.basename(process.execPath));
  assert.match(a.started, /\d{4}$/);
  const child = (await import('node:child_process')).spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    proc.prefetchProcesses([child.pid, process.ppid]);
    const c = proc.processIdentity(child.pid);
    assert.equal(c.command, 'sleep');
    // the same answer as asking ps about that pid alone
    const alone = execFileSync('ps', ['-p', String(child.pid), '-o', 'lstart='], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
      .replace(/\s+/g, ' ');
    assert.equal(c.started, alone);
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    assert.equal(proc.processIdentity(child.pid), null); // remembered, but it is gone
    assert.equal(proc.processIdentity(child.pid, { fresh: true }), null);
  } finally {
    child.kill('SIGKILL');
  }
  assert.equal(proc.processIdentity(0x7ffffff0), null);
  assert.equal(proc.processIdentity('not a pid'), null);
});

test('a file that vanishes between the stat and the read is not remembered as "no replies"', () => {
  const item = path.join(store.DATA_DIR, 'proj', 'racy');
  fs.mkdirSync(item, { recursive: true });
  const file = path.join(item, 'responses.json');
  fs.writeFileSync(file, JSON.stringify({ comments: [{ id: 'c1', status: 'open' }] }));
  const read = fs.readFileSync;
  let failed = 0;
  fs.readFileSync = (f, ...rest) => {
    if (f === file && !failed++) throw Object.assign(new Error('ENOENT: replaced'), { code: 'ENOENT' });
    return read(f, ...rest);
  };
  try {
    assert.equal(responses.peekResponses('proj', 'racy').comments.length, 0); // this one read failed
    assert.equal(responses.peekResponses('proj', 'racy').comments.length, 1); // the next look reads again
  } finally {
    fs.readFileSync = read;
  }
});

test('what a finished request looked at is not kept by callbacks that outlive it, and a live read ignores the request memo', async () => {
  writeConfig({ terminalSessions: { enabled: true, send: true } });
  let later;
  await inRequest(async () => {
    assert.equal(store.peekConfig().terminalSessions.send, true);
    later = new Promise((resolve) =>
      setTimeout(() => {
        writeConfig({ terminalSessions: { enabled: true, send: false } });
        resolve(store.peekConfig().terminalSessions.send);
      }, 20)
    );
  });
  assert.equal(await later, false, 'a timer started in the request must not see its memo after the request is over');
  // an authorisation inside a request, after an await, reads the file itself
  writeConfig({ terminalSessions: { enabled: true, send: true } });
  const result = await inRequest(async () => {
    assert.equal(store.peekConfig().terminalSessions.send, true); // looked at, and remembered for this request
    writeConfig({ terminalSessions: { enabled: true, send: false } }); // switched off from outside
    await new Promise((r) => setTimeout(r, 5));
    return sessions.sendSession('no-such-session-1', { text: 'hello', nonce: 'nonce-aaaaaaaa' });
  });
  assert.equal(result.status, 403);
  assert.match(result.error, /turned off/);
});

// What users see in the running group and the pickers: a session that just appeared, or just changed state, is in the very next
// answer of the snapshot, not up to 1.5 s later. Hooks replace their registry file by rename, which is what is done here.
test('the session list snapshot shows a new session and a state change at once, and is reused while nothing changed', () => {
  writeConfig({ terminalSessions: { enabled: true } });
  const agents = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(agents, { recursive: true });
  const cwd = path.join(home, 'work-snap');
  fs.mkdirSync(cwd, { recursive: true });
  const id = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb';
  const transcript = path.join(home, 'claude', 'p', id + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'an invented first line' } }) + '\n');
  const writeState = (state) => {
    const file = path.join(agents, id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ agent: 'claude', cwd, transcript, state, at: new Date().toISOString() }));
    fs.renameSync(file + '.tmp', file);
  };
  const row = () => sessions.listSessionsSnapshot().find((r) => r.id === id);
  assert.equal(row(), undefined);
  writeState('busy');
  assert.equal(row()?.state, 'busy', 'a new session is in the next answer');
  writeState('idle');
  assert.equal(row()?.state, 'idle', 'a state change is in the next answer');
  // nothing in the registry changed: the same rows are handed out (a transcript's new words may lag by the snapshot's moment)
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'an invented second line' } }) + '\n');
  const before = row();
  assert.ok(before);
  fs.rmSync(path.join(agents, id + '.json'));
  assert.equal(row(), undefined, 'a removed session is gone from the next answer');
});
