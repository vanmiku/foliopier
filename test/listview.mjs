// The "All / Unread / Done" switch (round 2, Task 8): counts, the Done list and the view parameters. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-listview-'));
process.env.MYDASH_HOME = home;
process.env.MYDASH_LANG = 'en';
fs.mkdirSync(path.join(home, 'state', 'workflows'), { recursive: true });
const iso = ms => new Date(Date.now() - ms).toISOString();
const prompt = (id, project, status, ms) => ({ id, tool: 'claude', kind: 'question', project, at: iso(ms), status, questions: [{ question: `Q ${id}?`, options: [{ label: 'a' }] }] });
fs.writeFileSync(path.join(home, 'state', 'prompts.json'), JSON.stringify({ items: [
  { ...prompt('p-ans', 'alpha', 'answered', 5000), answer: { answers: { 'Q p-ans?': 'a' } } }, prompt('p-wait', 'alpha', 'pending', 4000), prompt('p-beta', 'beta', 'terminal', 3000),
] }));
// decisions of alpha: one in force (counts), one withdrawn (does not)
const wf = (project, decisions) => fs.writeFileSync(path.join(home, 'state', 'workflows', crypto.createHash('sha256').update(project).digest('hex') + '.json'),
  JSON.stringify({ schema: 1, project, decisions, handoffs: [], templates: [], reviews: [] }));
wf('alpha', [
  { id: 'd1', state: 'current', title: 'Use route A', conclusion: 'A', reason: '', confirmedAt: iso(2000), source: { type: 'approval', id: 'x', slug: 'ap-done' } },
  { id: 'd2', state: 'withdrawn', title: 'Old idea', conclusion: 'B', reason: '', confirmedAt: iso(9000), source: { type: 'approval', id: 'x', slug: 'ap-done' } },
]);

const views = await import('../lib/views.mjs');
const { parseView, viewCounts, doneEntries, viewSwitch, doneList } = await import('../lib/listview.mjs');
const { setArchived } = await import('../lib/quiet.mjs');

const meta = (project, slug, category, title = slug, ms = 1000) => ({
  project, slug, title, category, updated: iso(ms),
  versions: [{ v: 1, category, kind: 'md', main: 'a.md', files: ['a.md'], time: iso(ms), title }],
});
const items = [
  meta('alpha', 'doc-read', 'report', 'Read document', 1000),
  meta('alpha', 'doc-unread', 'report', 'Unread document', 1100),
  meta('alpha', 'doc-archived', 'report', 'Archived document', 1200),
  meta('alpha', 'ap-done', 'approval', 'Answered form', 1300),
  meta('alpha', 'ap-wait', 'approval', 'Waiting form', 1400),
  meta('alpha', 'td-done', 'todo', 'Finished list', 1500),
  meta('alpha', 'td-open', 'todo', 'Open list', 1600),
  meta('beta', 'doc-beta', 'report', 'Beta document', 1700),
  meta('beta', 'td-beta', 'todo', 'Beta finished list', 1800),
];
const todos = { 'td-done': [{ key: 'a', done: true }], 'td-open': [{ key: 'a', done: false }], 'td-beta': [{ key: 'a', done: true }] };
const responses = {
  'alpha/ap-done': { approvals: [{ v: 1, status: 'submitted', submittedAt: iso(1500), answers: {} }], comments: [], todos: {}, closures: [], asks: [], commentReviews: [] },
  // a comment review the user has confirmed on the read document (ruling R5), and one still waiting (not "done")
  'alpha/doc-read': { approvals: [], comments: [], todos: {}, closures: [], asks: [], commentReviews: [
    { id: 'r1', commentId: 'c1', sourceVersion: 1, targetVersion: 1, status: 'confirmed', requestedAt: iso(8000), endedAt: iso(1800), file: 'a.md' },
    { id: 'r2', commentId: 'c2', sourceVersion: 1, targetVersion: 1, status: 'pending', requestedAt: iso(900), file: 'a.md' },
  ] },
};
views.setNavSource(() => items);
views.setTodosSource(m => todos[m.slug] || []);
views.setResponsesSource((project, slug) => responses[`${project}/${slug}`] || { approvals: [], comments: [], todos: {}, closures: [], asks: [], commentReviews: [] });
const seen = new Date(Date.now() + 60_000).toISOString();
views.setReadSource(() => ({ 'alpha/doc-read': { v: 1, at: seen }, 'beta/doc-beta': { v: 1, at: seen } }));
setArchived('alpha/doc-archived', true);

test('counts follow the spec', () => {
  // alpha: All = the two documents that are not archived (the archived one is left out; forms and to-dos live in Needs you and Done).
  // Unread = of those, the one never read. Done = answered form + finished to-do + answered question + the decision in force + the confirmed review.
  assert.deepEqual(viewCounts(items, { project: 'alpha' }), { all: 2, unread: 1, done: 5 });
  // the whole install adds beta: one read document, a finished to-do, and a question handed back to the terminal
  assert.deepEqual(viewCounts(items), { all: 3, unread: 1, done: 7 });
});

test('done entries are approvals, finished to-dos, answered prompts, decisions and confirmed reviews, newest first', () => {
  const list = doneEntries(items, { project: 'alpha' });
  assert.deepEqual(list.map(e => e.kind).sort(), ['approval', 'decision', 'prompt', 'review', 'todo']);
  assert.deepEqual(list.map(e => e.at), [...list.map(e => e.at)].sort().reverse());
  assert.deepEqual(doneEntries(items, { project: 'alpha', kind: 'todo' }).map(e => e.kind), ['todo']);
  assert.deepEqual(doneEntries(items, { kind: 'prompt' }).map(e => e.id).sort(), ['p-ans', 'p-beta']);
  for (const e of list) for (const k of ['kind', 'id', 'project', 'title', 'at', 'href', 'state', 'label']) assert.ok(e[k], `${e.kind} has ${k}`);
  assert.ok(!list.some(e => e.id === 'p-wait' || e.title === 'Waiting form' || e.title === 'Open list' || e.title === 'Old idea'));
  assert.equal(list.find(e => e.kind === 'decision').href, '/workflow/alpha/decisions?id=d1');
  assert.equal(list.find(e => e.kind === 'approval').state, 'submitted');
});

test('parseView falls back to all', () => {
  assert.deepEqual(parseView(new URLSearchParams('view=nope&kind=x')), { view: 'all', kind: '' });
  assert.deepEqual(parseView(new URLSearchParams('')), { view: 'all', kind: '' });
  assert.deepEqual(parseView(new URLSearchParams('view=done&kind=todo')), { view: 'done', kind: 'todo' });
  assert.deepEqual(parseView(new URLSearchParams('view=unread&kind=todo')), { view: 'unread', kind: '' }, 'kind only means something in Done');
});

test('viewSwitch is three plain links with the counts, the current one marked', () => {
  const html = viewSwitch({ base: '/p/alpha', view: 'done', counts: { all: 2, unread: 0, done: 5 } });
  assert.match(html, /<nav class="fp-seg fp-view-seg" data-view-switch aria-label="Show">/);
  assert.match(html, /<a href="\/p\/alpha" data-view="all">All <em>2<\/em><\/a>/);
  assert.match(html, /<a href="\/p\/alpha\?view=unread" data-view="unread">Unread <em>0<\/em><\/a>/);
  assert.match(html, /<a href="\/p\/alpha\?view=done" data-view="done" aria-current="page">Done <em>5<\/em><\/a>/);
});

test('doneList: kind filter as links, one row per entry, long titles stay in .rec-t', () => {
  const html = doneList(doneEntries(items, { project: 'alpha' }), { kind: '', base: '/p/alpha', showProject: false });
  assert.deepEqual([...html.matchAll(/data-done-kind="([^"]*)"/g)].map(m => m[1]), ['', 'approval', 'todo', 'prompt', 'decision', 'review']);
  assert.match(html, /<a href="\/p\/alpha\?view=done&amp;kind=todo" data-done-kind="todo">To-dos<\/a>/);
  assert.equal([...html.matchAll(/<a class="rec-row"/g)].length, 5);
  assert.match(html, /<span class="rec-t">Answered form<\/span>/);
  assert.match(html, /ap-pill ap-submitted/);
  assert.match(html, /pr-pill pr-answered/);
  // a question's row starts with the question itself (not "Claude Code is asking you: …"); the answer stands on the second line
  const prompt = html.match(/<a class="rec-row"[^>]*data-kind="prompt">.*?<\/a>/s)[0];
  assert.doesNotMatch(prompt, /is asking you|wants/);
  assert.match(prompt, /<span class="rec-meta">.*<span class="rec-answer" title="You chose: [^"]+">You chose: [^<]+<\/span>.*<time /s);
  const empty = doneList([], { kind: '', base: '/p/alpha', showProject: false });
  assert.match(empty, /Answered approval forms, finished to-dos and questions from your AI tools are kept here\./);
});

test('pages: the switch, the wrapper and the counts; the setup entry stays outside the wrapper', () => {
  const home = views.homePage(items, { view: 'unread' });
  assert.match(home, /<div id="fp-view" data-view="unread">/);
  assert.match(home, /data-view="all"[^>]*>All <em>3<\/em>/);
  assert.ok(home.indexOf('id="finish-setup"') < home.indexOf('id="fp-view"'));
  assert.doesNotMatch(home, /data-show=/);
  const unread = home.slice(home.indexOf('id="fp-view"'));
  assert.doesNotMatch(unread, /Read document/);
  const done = views.homePage(items, { view: 'done', kind: 'todo' });
  assert.match(done, /class="rec-row"/);
  assert.match(done, /Beta finished list/);
  assert.doesNotMatch(done, /Answered form/);
  const project = views.projectPage('alpha', items.filter(m => m.project === 'alpha'), { view: 'done' });
  assert.match(project, /data-view="done"[^>]*aria-current="page"/);
  assert.doesNotMatch(project, /fp-tabs|data-tab=/);
  assert.match(project, /Answered form/);
  assert.doesNotMatch(project, /Beta finished list/);
  const none = views.projectPage('alpha', items.filter(m => m.project === 'alpha' && m.slug !== 'doc-unread'), { view: 'unread' });
  assert.match(none, /You have read everything in this project\./);
  assert.match(none, /href="\/p\/alpha\?view=all"/);
});

test('project header: chip, title, sub line, decisions link and the five menu items', () => {
  const html = views.projectPage('alpha', items.filter(m => m.project === 'alpha'));
  const start = html.indexOf('<header class="page-head proj-head">'), head = html.slice(start, html.indexOf('</header>', start));
  assert.match(head, /<h1 class="proj-title"><i class="fp-pc fp-pc-\d" aria-hidden="true"><\/i><span class="proj-display">alpha<\/span><\/h1>/);
  assert.match(head, /<a class="fp-decisions-link" href="\/workflow\/alpha\/decisions">Decisions made 1<\/a>/);   // the withdrawn one does not count
  const menu = head.slice(head.indexOf('id="proj-menu"'));
  const order = ['class="fp-menu-item rename"', 'mute-btn', 'data-proj-act="packages"', 'data-proj-act="templates"', 'data-proj-act="archive"'].map(x => menu.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), order.join());
  assert.match(menu, /data-proj-act="archive" data-count="\d+"/);
  const none = views.projectPage('beta', items.filter(m => m.project === 'beta'));
  assert.doesNotMatch(none, /fp-decisions-link/);
});

test('project menu: no "Package and share" for devices on the LAN', async () => {
  const { withLanRequest } = await import('../lib/lan.mjs');
  const lan = withLanRequest({ mydashWhere: 'lan' }, () => views.projectPage('alpha', items.filter(m => m.project === 'alpha')));
  assert.doesNotMatch(lan, /data-proj-act="packages"/);
  assert.match(lan, /data-proj-act="templates"/);
  assert.match(views.projectPage('alpha', items.filter(m => m.project === 'alpha')), /data-proj-act="packages"/);
});

test('archived project view offers "Unarchive all" and the live view does not', () => {
  const alpha = items.filter(m => m.project === 'alpha');
  assert.match(views.projectPage('alpha', alpha, { showArchived: true }), /data-proj-act="unarchive-all"/);
  assert.doesNotMatch(views.projectPage('alpha', alpha), /unarchive-all/);
});

test('archived view subtitle names the automatic rule', () => {
  const html = views.homePage(items, { showArchived: true });
  assert.match(html, /<span>1 item<\/span><b>·<\/b><span>Items unread for over 14 days are archived automatically<\/span>/);
  assert.doesNotMatch(html, /data-view-switch/);
});
