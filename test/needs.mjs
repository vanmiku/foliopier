// The "needs you" data source: one list behind the home section, the tab title and the app badge.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-needs-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
fs.mkdirSync(path.join(home, 'state'), { recursive: true });
const now = new Date().toISOString();
const prompt = (id, extra = {}) => ({ id, tool: 'claude', kind: 'question', project: 'alpha', at: now, status: 'pending', questions: [{ question: `Q ${id}?`, options: [{ label: 'a' }] }], ...extra });
fs.writeFileSync(path.join(home, 'state', 'prompts.json'), JSON.stringify({ items: [
  prompt('p-old'), prompt('p-new'), prompt('p-done', { status: 'answered' }),
] }));

const views = await import('../lib/views.mjs');
const { needsYouItems, needsYouCount } = await import('../lib/needs.mjs');
const { setArchived } = await import('../lib/quiet.mjs');

const meta = (slug, category, title = slug) => ({
  project: 'alpha', slug, title, category, updated: now,
  versions: [{ v: 1, category, kind: 'md', main: 'a.md', files: ['a.md'], time: now }],
});
const items = [
  meta('ap-1', 'approval'),
  meta('td-open', 'todo'),
  meta('td-done', 'todo'),
  meta('td-archived', 'todo'),
  meta('note', 'report'),
];
const todos = { 'td-open': [{ key: 'a', done: false }, { key: 'b', done: true }], 'td-done': [{ key: 'a', done: true }], 'td-archived': [{ key: 'a', done: false }] };
views.setNavSource(() => items);
views.setTodosSource(m => todos[m.slug] || []);
views.setResponsesSource(() => ({ approvals: [], comments: [], todos: {} }));
setArchived('alpha/td-archived', true);

test('needsYouItems keeps the current order and filters', () => {
  const list = needsYouItems(items, { includeSetup: false });
  assert.deepEqual(list.map(x => x.kind), ['prompt', 'prompt', 'approval', 'todo']);
  assert.deepEqual(list.map(x => x.id), ['p-new', 'p-old', 'alpha/ap-1', 'alpha/td-open']);
  assert.equal(list[3].left, 1);
  assert.equal(list[0].href, '/prompts/p-new');
  assert.equal(list[2].href, '/p/alpha/ap-1');
  assert.ok(list.every(x => x.project === 'alpha' && x.title && x.at));
});

test('project filter narrows prompts and hides setup cards', () => {
  assert.equal(needsYouItems(items, { project: 'beta' }).filter(x => x.kind === 'prompt').length, 0);
  assert.equal(needsYouItems(items, { project: 'alpha' }).filter(x => x.kind === 'setup').length, 0);
});

test('setup cards are counted unless excluded', () => {
  const all = needsYouItems(items), bare = needsYouItems(items, { includeSetup: false });
  assert.equal(all.length - bare.length, all.filter(x => x.kind === 'setup').length);
  assert.equal(needsYouCount(), all.length);
});

test('page title and fp-needs meta show the needs-you count, not unread', () => {
  const n = needsYouItems(items).length;
  const html = views.homePage(items);
  assert.match(html, new RegExp(`<title>\\(${n}\\) `));
  assert.match(html, new RegExp(`<meta name="fp-needs" content="${n}">`));
  // alpha/note is unread, but unread no longer drives the title
  assert.doesNotMatch(html, new RegExp(`<title>\\(${n + 1}\\) `));
  // the needs band heading shows the same number
  assert.match(html, new RegExp(`Needs you<em class="fp-needs-n">${n}</em>`));
});

test('nothing to do gives an empty list', () => {
  const quiet = [items[4], items[2]];
  assert.deepEqual(needsYouItems(quiet, { project: 'beta', includeSetup: false }), []);
});
