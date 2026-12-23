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
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'antigravity-config'); process.env.MYDASH_AGENT_HOMES = path.join(home, 'agent-homes'); process.env.MYDASH_WORKBUDDY_HOME = path.join(home, 'workbuddy'); process.env.MYDASH_WORKBUDDY_AI_HOME = path.join(home, 'workbuddy-ai');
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
    // the same answer as asking ps about that pid alone (in the C locale, as processIdentity does)
    const alone = execFileSync('ps', ['-p', String(child.pid), '-o', 'lstart='], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' } })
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

test('a read that fails once is not remembered as "no replies"', () => {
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

// What users see in the running group and the pickers: nothing about the session list is kept for a while. A new session, a state
// change (by rename, as the hooks write, or in place) and a removal are in the very next answer. The parsed transcript is kept, keyed by
// its content (path, inode, size, mtime): an unchanged one is not read again, a changed one is read at once.
test('the session list follows the registry and the transcript at once, and reads an unchanged transcript only once', () => {
  writeConfig({ terminalSessions: { enabled: true } });
  const agents = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(agents, { recursive: true });
  const cwd = path.join(home, 'work-list');
  fs.mkdirSync(cwd, { recursive: true });
  const id = 'bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb';
  const transcript = path.join(home, 'claude', 'p', id + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const line = (text) => JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: text } }) + '\n';
  fs.writeFileSync(transcript, line('an invented first line'));
  const file = path.join(agents, id + '.json');
  const writeState = (state, { rename = true } = {}) => {
    const body = JSON.stringify({ agent: 'claude', cwd, transcript, state, at: new Date().toISOString() });
    if (!rename) return fs.writeFileSync(file, body);
    fs.writeFileSync(file + '.tmp', body);
    fs.renameSync(file + '.tmp', file);
  };
  const row = () => sessions.listSessions().find((r) => r.id === id);
  assert.equal(row(), undefined);
  writeState('busy');
  assert.equal(row()?.state, 'busy', 'a new session is in the next answer');
  writeState('idle');
  assert.equal(row()?.state, 'idle', 'a state change by rename is in the next answer');
  writeState('busy', { rename: false });
  assert.equal(row()?.state, 'busy', 'a state change written in place is in the next answer');
  // the transcript: read once while it is unchanged, read again as soon as it changes
  const opened = [], real = fs.realpathSync(transcript);
  const open = fs.openSync;
  fs.openSync = (f, ...a) => {
    if (f === transcript || f === real) opened.push(f);
    return open(f, ...a);
  };
  try {
    fs.writeFileSync(transcript, line('an invented, changed first line'));
    assert.equal(row()?.title, 'an invented, changed first line');
    assert.ok(opened.length > 0, 'a changed transcript is read');
    opened.length = 0;
    row();
    row();
    assert.equal(opened.length, 0, 'an unchanged transcript is not read again');
    fs.writeFileSync(transcript, line('an invented, longer second line'));
    assert.equal(row()?.title, 'an invented, longer second line', 'new words are in the next answer');
    assert.ok(opened.length > 0);
  } finally {
    fs.openSync = open;
  }
  fs.rmSync(file);
  assert.equal(row(), undefined, 'a removed session is gone from the next answer');
});

// The 24-hour expiry is worked out on every read: a parse kept from when the session was busy must not keep it busy (or sendable)
// after it has expired. The clock is moved forward; the transcript and the registry do not change, so the parse is a cache hit.
test('a kept parse does not keep a session busy past its 24-hour expiry', () => {
  writeConfig({ terminalSessions: { enabled: true } });
  const agents = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(agents, { recursive: true });
  const cwd = path.join(home, 'work-expiry');
  fs.mkdirSync(cwd, { recursive: true });
  const id = 'cccccccc-3333-4ccc-8ccc-cccccccccccc';
  const transcript = path.join(home, 'claude', 'p', id + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'an invented busy task' } }) + '\n');
  fs.writeFileSync(path.join(agents, id + '.json'), JSON.stringify({ agent: 'claude', cwd, transcript, state: 'busy', at: new Date().toISOString() }));
  assert.equal(sessions.readSession(id)?.state, 'busy');
  assert.equal(sessions.listSessions().find((r) => r.id === id)?.state, 'busy');
  const realNow = Date.now;
  Date.now = () => realNow() + 86_400_000 + 60_000;
  try {
    assert.equal(sessions.readSession(id)?.state, 'ended', 'readSession after the expiry');
    assert.equal(sessions.listSessions().find((r) => r.id === id)?.state, 'ended', 'the list after the expiry');
  } finally {
    Date.now = realNow;
  }
  assert.equal(sessions.readSession(id)?.state, 'busy', 'and back on the real clock');
  fs.rmSync(path.join(agents, id + '.json'));
});

// The kept parse holds wording in the reader's language (a message hidden because it may contain a secret says so in that
// language): an English reader's parse is never shown to a Chinese reader, and the other way round.
test('a kept parse never hands one language\'s wording to a reader of the other', async () => {
  writeConfig({ terminalSessions: { enabled: true } });
  const { withLang, t } = await import('../lib/i18n.mjs');
  const agents = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(agents, { recursive: true });
  const cwd = path.join(home, 'work-lang');
  fs.mkdirSync(cwd, { recursive: true });
  const id = 'dddddddd-4444-4ddd-8ddd-dddddddddddd';
  const transcript = path.join(home, 'claude', 'p', id + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const invented = 'sk-' + 'q'.repeat(48);
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', cwd, uuid: 'u', message: { content: 'an invented note with ' + invented } }) + '\n');
  fs.writeFileSync(path.join(agents, id + '.json'), JSON.stringify({ agent: 'claude', cwd, transcript, state: 'idle', at: new Date().toISOString() }));
  const hiddenIn = (l) => withLang(l, () => t('Message hidden because it may contain a secret.'));
  assert.notEqual(hiddenIn('en'), hiddenIn('zh'));
  const shown = (l) => withLang(l, () => sessions.readSession(id)?.messages?.find((m) => m.kind === 'user')?.text);
  assert.equal(shown('en'), hiddenIn('en'));
  assert.equal(shown('zh'), hiddenIn('zh'), 'the Chinese reader gets the Chinese wording, not the kept English parse');
  assert.equal(shown('en'), hiddenIn('en'));
  assert.equal(withLang('zh', () => sessions.listSessions().find((r) => r.id === id)?.title), hiddenIn('zh'));
  fs.rmSync(path.join(agents, id + '.json'));
});

// The settings and replies caches go by the file's bytes, not by its inode or times (on Windows an NTFS file id above 2^53 loses
// precision as a Number, and the mtime tick is coarse): a same-size change is seen even when every stat field looks the same.
test('settings and replies changed in place with the same size and the same times are seen on the next look', () => {
  writeConfig({ autoArchiveDays: 3 });
  assert.equal(store.peekConfig().autoArchiveDays, 3);
  const item = path.join(store.DATA_DIR, 'proj', 'same-size');
  fs.mkdirSync(item, { recursive: true });
  const file = path.join(item, 'responses.json');
  fs.writeFileSync(file, JSON.stringify({ comments: [{ id: 'c1' }] }));
  assert.equal(responses.peekResponses('proj', 'same-size').comments[0].id, 'c1');
  const stat = fs.statSync;
  const frozen = new Map([store.CONFIG_PATH, file].map((f) => [f, stat(f)]));
  fs.statSync = (f, ...a) => frozen.get(f) || stat(f, ...a); // every stat field stays what it was
  try {
    for (const [f, body] of [[store.CONFIG_PATH, JSON.stringify({ autoArchiveDays: 4 })], [file, JSON.stringify({ comments: [{ id: 'c2' }] })]]) {
      const before = stat(f);
      fs.writeFileSync(f, body); // in place: same inode, same size
      fs.utimesSync(f, before.atime, before.mtime);
    }
    assert.equal(store.peekConfig().autoArchiveDays, 4);
    assert.equal(responses.peekResponses('proj', 'same-size').comments[0].id, 'c2');
  } finally {
    fs.statSync = stat;
  }
});

// Within one request, a reply file that could not be read or parsed is not remembered either: the next look reads it again
test('a failed read or parse of replies is not remembered within a request', async () => {
  const item = path.join(store.DATA_DIR, 'proj', 'flaky');
  fs.mkdirSync(item, { recursive: true });
  const file = path.join(item, 'responses.json');
  fs.writeFileSync(file, '{ not json');
  await inRequest(async () => {
    assert.equal(responses.peekResponses('proj', 'flaky').comments.length, 0); // a bad parse
    fs.writeFileSync(file, JSON.stringify({ comments: [{ id: 'c1' }] }));
    assert.equal(responses.peekResponses('proj', 'flaky').comments.length, 1, 'read again in the same request');
  });
  const read = fs.readFileSync;
  let failed = 0;
  fs.readFileSync = (f, ...rest) => {
    if (f === file && !failed++) throw Object.assign(new Error('EIO: invented failure'), { code: 'EIO' });
    return read(f, ...rest);
  };
  try {
    await inRequest(async () => {
      assert.equal(responses.peekResponses('proj', 'flaky').comments.length, 0); // this read failed
      assert.equal(responses.peekResponses('proj', 'flaky').comments.length, 1, 'read again in the same request');
    });
  } finally {
    fs.readFileSync = read;
  }
});
