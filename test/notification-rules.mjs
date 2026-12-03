import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-summary-test-'));
process.env.MYDASH_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { maySendInstantly, notificationMode, notificationRules } = await import('../lib/notification-rules.mjs');

test('notification rules apply event, project and cross-midnight quiet hours in the workbench timezone', () => {
  const cfg = { timezone: 'Asia/Shanghai', notificationRules: {
    publication: 'summary', review: 'off', projects: { urgent: 'instant', muted: 'off' },
    quietStart: '23:00', quietEnd: '08:00', quietUrgent: true,
  } };
  const rules = notificationRules(cfg);
  const at = (time, event, project) => maySendInstantly(event, project, { cfg, now: new Date(time) });
  assert.equal(notificationMode(rules, 'publication', 'ordinary'), 'summary');
  assert.equal(notificationMode(rules, 'review', 'urgent'), 'off');
  assert.equal(at('2026-12-03T14:59:00Z', 'publication', 'urgent'), true);
  assert.equal(at('2026-12-03T15:00:00Z', 'publication', 'urgent'), false);
  assert.equal(at('2026-12-03T23:59:00Z', 'publication', 'urgent'), false);
  assert.equal(at('2026-12-04T00:00:00Z', 'publication', 'urgent'), true);
  assert.equal(at('2026-12-03T17:00:00Z', 'question', 'urgent'), true);
  assert.equal(at('2026-12-03T17:00:00Z', 'question', 'muted'), false);
});

test('daily summary keeps the previous send time across a restart and skips duplicate sends', async t => {
  const inbox = [];
  const sink = http.createServer(async (req, res) => {
    let body = '';
    for await (const buf of req) body += buf;
    inbox.push(body);
    res.end('{}');
  });
  await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
  t.after(() => sink.close());
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ notify: {
    channels: [{ type: 'ntfy', url: `http://127.0.0.1:${sink.address().port}/summary` }], daily: '21:00',
  } }));
  const { createNotifier } = await import('../lib/notify.mjs');
  const build = () => createNotifier({ items: () => [], describe: () => ({}) });
  const first = new Date('2026-12-03T13:00:00Z');
  const second = new Date('2026-12-04T13:00:00Z');
  const message = { title: 'Summary', body: 'Recent work' };
  await build().tick(() => message, 'Asia/Shanghai', first);
  assert.equal(inbox.length, 1);
  const afterRestart = build();
  await afterRestart.tick(() => message, 'Asia/Shanghai', first);
  assert.equal(inbox.length, 1);
  await afterRestart.tick(since => {
    assert.equal(since, +first);
    return message;
  }, 'Asia/Shanghai', second);
  assert.equal(inbox.length, 2);
});
