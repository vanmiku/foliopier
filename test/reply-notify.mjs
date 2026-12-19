// 从别的设备给 agent 发消息，agent 答完后通知一条（只用虚构内容）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reply-notify-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_DATA', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_PORT', 'MYDASH_BASE_URL']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const replies = await import('../lib/reply-notify.mjs');
const WATCH_FILE = path.join(home, 'state', 'reply-watch.json');
const reset = () => fs.rmSync(WATCH_FILE, { force: true });

test('an idle state after the send notifies once', async () => {
  reset();
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 });
  const sent = [];
  const stateOf = id => (id === 's1' ? { state: 'idle', at: new Date(2000).toISOString() } : null);
  const notify = async msg => { sent.push(msg); };
  assert.equal(await replies.checkReplies({ now: 3000, stateOf, notify }), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, '/sessions/s1');
  assert.equal(sent[0].body, 'garden');
  assert.match(sent[0].title, /Claude Code.*replied/);
  assert.equal(await replies.checkReplies({ now: 4000, stateOf, notify }), 0);
  assert.equal(sent.length, 1);
});

test('an idle state from before the send does not count', async () => {
  reset();
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 2000 });
  const sent = [];
  const notify = async msg => { sent.push(msg); };
  assert.equal(await replies.checkReplies({ now: 2500, stateOf: () => ({ state: 'idle', at: new Date(1000).toISOString() }), notify }), 0);
  assert.equal(sent.length, 0);
  // still registered: a later idle state does produce the notification
  assert.equal(await replies.checkReplies({ now: 4000, stateOf: () => ({ state: 'idle', at: new Date(3000).toISOString() }), notify }), 1);
  assert.equal(sent.length, 1);
});

test('busy keeps waiting, ended and expiry drop the watch', async () => {
  const sent = [];
  const notify = async msg => { sent.push(msg); };
  reset();
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 });
  assert.equal(await replies.checkReplies({ now: 3000, stateOf: () => ({ state: 'busy', at: new Date(2000).toISOString() }), notify }), 0);
  assert.equal(sent.length, 0);
  assert.equal(await replies.checkReplies({ now: 4000, stateOf: () => ({ state: 'idle', at: new Date(3000).toISOString() }), notify }), 1);
  assert.equal(sent.length, 1);

  reset();
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 });
  assert.equal(await replies.checkReplies({ now: 3000, stateOf: () => ({ state: 'ended', at: new Date(2000).toISOString() }), notify }), 0);
  assert.equal(await replies.checkReplies({ now: 4000, stateOf: () => ({ state: 'idle', at: new Date(3000).toISOString() }), notify }), 0);
  assert.equal(sent.length, 1);

  reset();
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 });
  const later = 1000 + 2 * 3600_000 + 1;
  assert.equal(await replies.checkReplies({ now: later, stateOf: () => ({ state: 'busy', at: new Date(2000).toISOString() }), notify }), 0);
  assert.equal(await replies.checkReplies({ now: 4000, stateOf: () => ({ state: 'idle', at: new Date(3000).toISOString() }), notify }), 0);
  assert.equal(sent.length, 1);
});

test('only remote senders are watched', () => {
  assert.equal(replies.shouldWatch('relay'), true);
  assert.equal(replies.shouldWatch('tailnet'), true);
  assert.equal(replies.shouldWatch('local'), false);
  assert.equal(replies.shouldWatch('lan'), false);
});

test('at most 20 watches are kept', async () => {
  reset();
  for (let i = 0; i < 25; i++) replies.watchReply({ id: `s${i}`, agent: 'claude', project: 'garden', sentAt: 1000 + i });
  const sent = [];
  const stateOf = id => ({ state: 'idle', at: new Date(Number(id.slice(1)) + 1001).toISOString() });
  const notify = async msg => { sent.push(msg); };
  assert.equal(await replies.checkReplies({ now: 5000, stateOf, notify }), 20);
  assert.deepEqual(sent.map(m => m.path).sort(), Array.from({ length: 20 }, (_, i) => `/sessions/s${i + 5}`).sort());
});

test('notification rules stop and drop a watch without sending', async () => {
  reset();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ notificationRules: { publication: 'off' } }));
  replies.watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 });
  const sent = [];
  const notify = async msg => { sent.push(msg); };
  assert.equal(await replies.checkReplies({ now: 3000, stateOf: () => ({ state: 'idle', at: new Date(2000).toISOString() }), notify }), 0);
  assert.equal(sent.length, 0);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({}));
  assert.equal(await replies.checkReplies({ now: 4000, stateOf: () => ({ state: 'idle', at: new Date(3000).toISOString() }), notify }), 0);
});
