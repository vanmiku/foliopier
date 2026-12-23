// node --test test/digest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readingHabit, worthReading } from '../lib/digest.mjs';

const at = h => new Date(Date.UTC(2026, 0, 10, 12) - h * 3600_000).toISOString();
const item = (project, slug, category, hours = 1) => ({ project, slug, updated: at(hours), versions: [{ v: 2, category }] });
const pick = (items, o = {}) => worthReading(items, { seen: () => 0, revised: () => false, ...o }).map(x => [x.m.slug, x.why]);

test('comments that were dealt with come first, then new versions of what was read, then plans', () => {
  const items = [item('a', 'notes', 'other'), item('a', 'plan', 'plan'), item('a', 'again', 'other'), item('a', 'fixed', 'report', 9)];
  assert.deepEqual(pick(items, { seen: m => m.slug === 'again' ? 1 : 0, revised: m => m.slug === 'fixed' }), [['fixed', 'comments'], ['again', 'update'], ['plan', 'plan']]);
});
test('a report counts only in a project that is usually read', () => {
  const items = [item('read', 'one', 'report'), item('ignored', 'two', 'report')];
  assert.deepEqual(pick(items), []);
  assert.deepEqual(pick(items, { habit: { read: .8, ignored: .1 } }), [['one', 'project']]);
});
test('at most five, newest first when they weigh the same', () => {
  const items = [5, 3, 8, 1, 2, 7, 4].map(h => item('a', 'h' + h, 'plan', h));
  assert.deepEqual(pick(items).map(x => x[0]), ['h1', 'h2', 'h3', 'h4', 'h5']);
});
test('reading habits need three recent items', () => {
  const now = Date.parse(at(0)), items = [item('a', '1', 'other'), item('a', '2', 'other'), item('a', '3', 'other'), item('b', '1', 'other'), item('a', 'old', 'other', 24 * 40)];
  assert.deepEqual(readingHabit(items, { seen: m => m.slug === '1' ? 2 : 0, now }), { a: 1 / 3 });
});
