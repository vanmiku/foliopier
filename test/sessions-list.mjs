// /sessions: groups, folds, filters and the last-activity time (lib/sessionviews.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-sesslist-'));
process.env.MYDASH_HOME = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const { sessionFilter, sessionRows, sessionsListPage } = await import('../lib/sessionviews.mjs');

const ago = h => new Date(Date.now() - h * 3600000).toISOString();
const s = (id, state, h, more = {}) => ({ id, state, at: ago(h), startedAt: ago(h + 1), agent: 'claude', project: 'alpha', title: `Title ${id}`, ...more });
const ids = html => [...html.matchAll(/href="\/sessions\/([^"]+)"/g)].map(m => m[1]);
const part = (html, from, to = '$') => html.slice(html.indexOf(from), to === '$' ? undefined : html.indexOf(to));

test('sessions stand in groups: waiting for you, working, idle, ended', () => {
  const html = sessionRows([s('end', 'ended', 5), s('idle', 'idle', 2), s('busy-new', 'busy', 0, { startedAt: ago(1) }), s('ask', 'needs_input', 1), s('busy-old', 'busy', .1, { startedAt: ago(9) }), s('odd', 'unknown', 3)]);
  assert.deepEqual([...html.matchAll(/data-group="(\w+)"/g)].map(m => m[1]), ['waiting', 'busy', 'idle']);
  // the working ones keep the order they were started in, whoever spoke last
  assert.deepEqual(ids(html), ['ask', 'busy-old', 'busy-new', 'idle', 'odd', 'end']);
  assert.match(html, /class="fp-wait-n">1</);
  assert.match(html, /<details class="session-fold session-ended" data-fold="ended"><summary>Ended · 1</);
  assert.equal((html.match(/<time class="fp-session-at" datetime="[^"]+" title="Last activity">/g) || []).length, 6);
});

test('sessions idle for more than a day are folded, unless there is nothing else to show', () => {
  const html = sessionRows([s('now', 'idle', 1), s('old-1', 'idle', 30), s('old-2', 'idle', 90)]);
  assert.match(html, /data-fold="idle"><summary>Idle for more than a day · 2</);
  assert.deepEqual(ids(part(html, 'data-fold="idle"')), ['old-1', 'old-2']);
  assert.match(html, /id="sessions-idle-h">Idle<em>1<\/em>/);
  assert.doesNotMatch(sessionRows([s('old-1', 'idle', 30), s('old-2', 'idle', 90)]), /data-fold/);
  // beside a working session only: the group has its heading and the fold, and no zero
  assert.match(sessionRows([s('busy', 'busy', 0), s('old', 'idle', 30)]), /id="sessions-idle-h">Idle<em><\/em><\/h2><details/);
});

test('the filters offer what is there, keep the choice, and say so when nothing is left', () => {
  const all = [s('a', 'idle', 1), s('b', 'idle', 2, { agent: 'codex', project: 'beta' })];
  const page = sessionsListPage([all[1]], { project: 'beta', agent: 'codex', all });
  assert.match(page, /<select id="sessions-project" name="project"[^>]*data-auto-submit[^>]*><option value="">All projects<\/option><option value="alpha">alpha<\/option><option value="beta" selected>beta</);
  assert.match(page, /<option value="claude">Claude Code<\/option><option value="codex" selected>Codex</);
  assert.match(page, /data-session-list data-project="beta" data-agent="codex"/);
  assert.deepEqual(sessionFilter(all, 'codex').map(x => x.id), ['b']);
  assert.match(sessionsListPage([], { project: 'gone', all }), /No sessions match this filter\./);
  // one project and one agent: nothing to choose
  assert.doesNotMatch(sessionsListPage([all[0]]), /<select id="sessions-/);
  assert.match(sessionsListPage([]), /No sessions have reported here yet/);
});
