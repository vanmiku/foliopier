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
const { needsYouItems, needsGroups, openTodoLists, waitingCount, SHELVE_DAYS } = await import('../lib/needs.mjs');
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
});

test('page title and fp-needs meta show the count of what agents wait on, not unread or to-dos', () => {
  const n = waitingCount(items);
  assert.equal(n, 3);   // two questions and the approval form; the to-do is the user's own business
  const html = views.homePage(items);
  assert.match(html, new RegExp(`<title>\\(${n}\\) `));
  assert.match(html, new RegExp(`<meta name="fp-needs" content="${n}">`));
  // alpha/note is unread and alpha/td-open is a to-do, but neither drives the title
  assert.doesNotMatch(html, new RegExp(`<title>\\(${n + 1}\\) `));
  // the waiting card heading shows the same number
  assert.match(html, new RegExp(`Agents waiting for you<em class="fp-wait-n">${n}</em>`));
});

test('needsGroups splits waiting, to-dos and shelved', () => {
  const old = meta('td-old', 'todo'); old.updated = new Date(Date.now() - (SHELVE_DAYS + 6) * 86400000).toISOString();
  todos['td-old'] = [{ key: 'a', done: false }];
  try {
    const g = needsGroups([...items, old]);
    assert.equal(SHELVE_DAYS, 14);
    assert.deepEqual(g.waiting.map(x => x.kind).sort(), ['approval', 'prompt', 'prompt']);
    assert.deepEqual(g.todos.filter(x => x.kind === 'todo').map(x => x.id), ['alpha/td-open']);
    assert.deepEqual(g.shelved.map(x => x.id), ['alpha/td-old']);
    // the rail badge counts the waiting group only
    assert.equal(waitingCount([...items, old]), g.waiting.length);
    // at the cut-off day itself a to-do is still current; one day later it is shelved
    const edge = { ...old, slug: 'td-edge', updated: new Date(Date.now() - (SHELVE_DAYS - 1) * 86400000).toISOString() };
    todos['td-edge'] = [{ key: 'a', done: false }];
    assert.deepEqual(needsGroups([edge]).todos.map(x => x.id), ['alpha/td-edge']);
  } finally { delete todos['td-old']; delete todos['td-edge']; }
});

test('the home section has a bordered waiting card and a folded to-do line with an id', () => {
  const old = meta('td-old', 'todo'); old.updated = new Date(Date.now() - 20 * 86400000).toISOString();
  todos['td-old'] = [{ key: 'a', done: false }];
  try {
    const html = needsSection([...items, old]);
    assert.match(html, /<section data-section="waiting" class="fp-wait-card"/);
    assert.match(html, /<details id="fp-todos" data-section="todos" class="fp-todos">\s*<summary>/);
    assert.doesNotMatch(html, /<details id="fp-todos"[^>]* open/);
    // lists, not single boxes; the shelved one is counted apart, so home, /today, /needs and the project line agree
    assert.match(html, /Your to-dos <em class="fp-todos-n">1<\/em> <b>·<\/b> earliest \d+\/\d+ <b>·<\/b> 1 shelved</);
    assert.equal(openTodoLists([...items, old]), 1);
    const only = needsSection([old]);
    assert.match(only, /<summary><span>Your to-dos <b>·<\/b> 1 shelved<\/span>/, 'only shelved ones left: no zero');
    assert.match(only, /<details id="fp-shelved"/);
    assert.match(html, /<details id="fp-shelved" class="fp-shelved">/);
    assert.equal((html.match(/data-kind="approval"/g) || []).length, 1);
  } finally { delete todos['td-old']; }
});

test('the project line is one line: count, first waiting title, link to everything', () => {
  const line = projectNeedsLine(items, 'alpha');
  assert.match(line, /<div class="fp-needs-line"/);
  assert.match(line, /href="\/needs\?project=alpha"/);
  assert.match(line, /Needs you<em class="fp-wait-n">3<\/em>/);   // the 3 waiting only; the to-do is counted apart, in grey
  assert.match(line, /fp-needs-line-todos">Your to-dos<em class="fp-todos-n">1<\/em>/);
  assert.match(line, /href="\/prompts\/p-new"/);                   // the first waiting item, not the to-do
  assert.equal(projectNeedsLine([items[4]], 'beta'), '');   // nothing in that project: no line
});

test('a session without a readable title shows the project and the newest document it published', () => {
  const doc = { project: 'alpha', slug: 'by-session', title: 'Doc', updated: now, versions: [
    { v: 1, category: 'report', kind: 'md', main: 'a.md', files: ['a.md'], time: '2026-12-01T10:00:00.000Z', title: 'First draft', session: 's-pub' },
    { v: 2, category: 'report', kind: 'md', main: 'a.md', files: ['a.md'], time: '2026-12-02T10:00:00.000Z', title: 'Second draft', session: 's-pub' },
  ] };
  views.setNavSource(() => [...items, doc]);
  try {
    const dated = 'Session updated 12/10, 09:30';
    assert.equal(views.sessionDisplayTitle({ id: 's-pub', title: dated }), 'alpha · Second draft');
    assert.equal(views.sessionDisplayTitle({ id: 's-pub', title: 's-pub' }), 'alpha · Second draft');
    // no published document: today's behaviour (the placeholder, or the id)
    assert.equal(views.sessionDisplayTitle({ id: 's-none', title: dated }), dated);
    assert.equal(views.sessionDisplayTitle({ id: 's-none', title: '' }), 's-none');
    // a readable title always wins
    assert.equal(views.sessionDisplayTitle({ id: 's-pub', title: 'Fix the build' }), 'Fix the build');
  } finally { views.setNavSource(() => items); }
});

test('nothing to do gives an empty list', () => {
  const quiet = [items[4], items[2]];
  assert.deepEqual(needsYouItems(quiet, { project: 'beta', includeSetup: false }), []);
});

// ---------- promptPage stays byte-identical after promptFormHtml was split out (Task 6) ----------
// The fixtures in test/fixtures/prompt-page/ were written by the promptPage that existed before the split
// (UPDATE_PROMPT_SNAPSHOTS=1 node --test test/needs.mjs at 05a1dbf). Only <main> is compared: the shell around it is layout().
const at = '2026-12-10T09:30:00.000Z';
const q1 = { question: 'Which route?', header: 'Route', multiSelect: false, options: [{ label: 'A', description: 'The short one' }, { label: 'B', description: '' }] };
const q2 = { question: 'Which checks?', header: '', multiSelect: true, options: [{ label: 'Lint', description: '' }, { label: 'Tests', description: 'Slow' }] };
const native = { tool: 'request_user_input_async', callId: 'snap-call' };
const SNAPSHOTS = {
  question: { id: 'p0000000001', tool: 'claude', kind: 'question', project: 'alpha', at, status: 'pending', questions: [q1, q2] },
  plan: { id: 'p0000000002', tool: 'claude', kind: 'plan', project: 'alpha', at, status: 'pending', plan: '# Plan\n\n1. First step\n2. Second **step**' },
  permission: { id: 'p0000000003', tool: 'claude', kind: 'permission', project: 'alpha', at, status: 'pending', toolName: 'Bash', description: 'List files', input: 'ls -la <dir>', suggestions: [{ type: 'addRules' }] },
  'native-pending': { id: 'p0000000004', tool: 'codex', kind: 'question', project: 'alpha', at, status: 'pending', both: true, native, questions: [q1] },
  'native-queued': { id: 'p0000000005', tool: 'codex', kind: 'question', project: 'alpha', at, status: 'pending', both: true, native, questions: [q1], nativeDelivery: { state: 'queued', candidate: { answers: { 'Which route?': 'B' } } } },
  'native-failure': { id: 'p0000000006', tool: 'codex', kind: 'question', project: 'alpha', at, status: 'pending', both: true, native, questions: [q1], nativeFailure: { reason: 'app_ipc_offline' } },
  'cli-first-offline': { id: 'p0000000007', tool: 'codex', kind: 'question', project: 'alpha', at, status: 'pending', both: true, native: { ...native, tool: 'request_user_input', turnId: 't1', questionIds: ['q'] }, cliFirst: { delayMs: 60000, revealedAt: 1 }, questions: [q1], nativeFailure: { reason: 'app_ipc_offline' } },
  'app-only': { id: 'p0000000008', tool: 'codex', kind: 'question', project: 'alpha', at, status: 'pending', appOnly: true, questions: [q1] },
  answered: { id: 'p0000000009', tool: 'claude', kind: 'plan', project: 'alpha', at, status: 'answered', answeredAt: at, plan: '# Plan', answer: { approve: false, feedback: 'Shorter, please' } },
};
const SNAP_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'prompt-page');
const mainOf = html => html.slice(html.indexOf('<main id="main"'), html.indexOf('</main>') + 7).replace('<main id="main" tabindex="-1">', '<main id="main">');   // the tab stop belongs to layout() too

test('promptPage output is unchanged for every prompt state', () => {
  views.setViewTimezone('UTC');
  for (const [name, p] of Object.entries(SNAPSHOTS)) {
    const html = mainOf(views.promptPage(structuredClone(p)));
    const file = path.join(SNAP_DIR, `${name}.html`);
    if (process.env.UPDATE_PROMPT_SNAPSHOTS === '1') { fs.mkdirSync(SNAP_DIR, { recursive: true }); fs.writeFileSync(file, html); continue; }
    assert.equal(html, fs.readFileSync(file, 'utf8'), `${name}: promptPage <main> changed`);
  }
});

// ---------- in-place handling: who gets a form, who gets only a link (Task 6) ----------
const { withLanRequest } = await import('../lib/lan.mjs');
const { allPrompts } = await import('../lib/prompts.mjs');
const { needsSection, needsPage, projectNeedsLine } = await import('../lib/arrivals.mjs');

test('canAnswerInline is never looser than the prompt page', () => {
  const q = { ...SNAPSHOTS.question };
  const yes = [q, SNAPSHOTS.plan, SNAPSHOTS['native-pending'], { ...SNAPSHOTS['native-pending'], nativeFailure: { reason: 'app_ipc_offline' } },
    { ...SNAPSHOTS['cli-first-offline'], nativeFailure: undefined }];
  for (const p of yes) assert.equal(views.canAnswerInline(p, { lan: false }), true, p.id);
  const no = [
    SNAPSHOTS.permission, SNAPSHOTS['app-only'], SNAPSHOTS['cli-first-offline'], SNAPSHOTS.answered, SNAPSHOTS['native-queued'],
    ...['dispatching', 'uncertain', 'delivered'].map(state => ({ ...SNAPSHOTS['native-pending'], nativeDelivery: { state } })),
    { ...q, status: 'cancelled' }, null,
  ];
  for (const p of no) assert.equal(views.canAnswerInline(p, { lan: false }), false, p?.id);
  // LAN devices never get a form, whether the flag is passed or read from the request
  assert.equal(views.canAnswerInline(q, { lan: true }), false);
  assert.equal(withLanRequest({ mydashWhere: 'lan' }, () => views.canAnswerInline(q)), false);
  assert.equal(withLanRequest({ mydashWhere: 'local' }, () => views.canAnswerInline(q)), true);
});

test('inline form: the same questions and data as the prompt page, scoped for several on one page', () => {
  const page = views.promptFormHtml(SNAPSHOTS['native-pending']);
  const inline = views.promptFormHtml(SNAPSHOTS['native-pending'], { inline: true });
  assert.deepEqual(inline.data, page.data);
  const fieldsets = html => html.match(/<fieldset[\s\S]*?<\/fieldset>/g);
  assert.deepEqual(fieldsets(inline.html), fieldsets(page.html));
  assert.doesNotMatch(inline.html, /id="pr-connection"/);
  assert.match(inline.html, /data-pr-connection/);
  assert.match(inline.html, /data-pr-status/);
  assert.match(inline.html, /data-act="answer"/);
  assert.match(inline.html, /data-act="reconnect"/);
  assert.doesNotMatch(inline.html, /data-act="release"/);
  const plan = views.promptFormHtml(SNAPSHOTS.plan, { inline: true }).html;
  assert.match(plan, /class="pr-plan fp-plan-peek"/);
  assert.match(plan, /<a href="\/prompts\/p0000000002">View the full plan<\/a>/);
});

test('needs band and /needs embed forms only where answering here is allowed', () => {
  const perm = { id: 'p-perm', tool: 'claude', kind: 'permission', project: 'alpha', at: now, status: 'pending', toolName: 'Bash', description: '', input: 'ls', suggestions: [] };
  allPrompts().push(perm);
  // one needs item: from its <li> to the next item or the end of the list (to-do items have <li>s of their own inside)
  const li = (html, attr) => html.match(new RegExp(`<li class="fp-needs-item[^"]*"[^>]*${attr}[\\s\\S]*?(?=\\n<li class="fp-needs-item[^"]*"|\\n\\s*</ol>)`))?.[0] || '';
  const band = needsSection(items);
  const permLi = li(band, 'data-prompt-id="p-perm"');
  assert.ok(permLi, 'the permission prompt is in the waiting card');
  assert.doesNotMatch(permLi, /fp-needs-form|data-expand/);
  assert.equal(permLi.match(/href="\/prompts\/p-perm"/g).length, 1);
  const q = li(band, 'data-prompt-id="p-new"');
  assert.match(q, /data-inline/);
  assert.match(q, /<form class="fp-needs-form fp-needs-prompt" id="nf-p-new" data-pr="[^"]+" hidden>/);
  assert.match(q, /\[data-expand\]|data-expand aria-expanded="false" aria-controls="nf-p-new"/);
  assert.doesNotMatch(band, /waiting-more/);
  const all = needsPage(items);
  const todo = li(all, 'data-todo-id="alpha/td-open"');
  assert.match(todo, /data-inline/);
  assert.match(todo, /class="fp-needs-form fp-needs-todo" id="nf-alpha_td-open" data-v="1" hidden/);
  assert.equal(todo.match(/type="checkbox"/g).length, 2);
  assert.match(li(all, 'data-approval-id="alpha/ap-1"'), /<a class="fp-needs-link" href="\/p\/alpha\/ap-1">/);
  // LAN: links only, everywhere
  for (const html of withLanRequest({ mydashWhere: 'lan' }, () => [needsSection(items), needsPage(items)])) {
    assert.doesNotMatch(html, /fp-needs-form|data-expand|data-inline/);
    assert.match(html, /href="\/prompts\/p-new"/);
  }
  // filters
  const todos = needsPage(items, { kind: 'todo' });
  assert.deepEqual([...todos.matchAll(/<li class="fp-needs-item[^"]*" data-kind="(\w+)"/g)].map(m => m[1]), ['todo']);
  assert.match(todos, /<a href="\/needs\?kind=todo" aria-current="page" data-kind="todo">/);
  const beta = needsPage(items, { project: 'beta' });
  assert.match(beta, /Nothing is waiting on you right now/);
  assert.doesNotMatch(beta, /class="fp-needs-item[\s"]/);
  assert.match(needsPage(items, { project: 'alpha', kind: 'approval' }), /data-approval-id="alpha\/ap-1"/);
  allPrompts().splice(allPrompts().indexOf(perm), 1);
});

// ---------- final review: LAN devices never get setup actions; inline plan headings never share an id ----------
test('LAN devices never see the setup cards, and their count leaves them out', () => {
  // a running "start at boot" request is enough for setupCards() to show its card (lib/actions.mjs)
  const boot = path.join(home, 'state', 'boot-setup.json');
  fs.writeFileSync(boot, JSON.stringify({ running: true, startedAt: new Date().toISOString() }));
  try {
    const local = needsYouItems(items);
    assert.ok(local.some(x => x.kind === 'setup'), 'this computer gets the setup card');
    assert.match(needsSection(items), /data-setup="boot"/);
    assert.match(needsPage(items), /data-setup="boot"/);
    withLanRequest({ mydashWhere: 'lan' }, () => {
      assert.deepEqual(needsYouItems(items).filter(x => x.kind === 'setup'), []);
      assert.equal(needsYouItems(items).length, local.length - local.filter(x => x.kind === 'setup').length);
      for (const html of [needsSection(items), needsPage(items), views.homePage(items)]) assert.doesNotMatch(html, /data-setup|data-kind="setup"/);
    });
  } finally { fs.rmSync(boot, { force: true }); }
});

test('inline plan headings carry the prompt id, so they never collide with the page or another plan', () => {
  const a = { ...SNAPSHOTS.plan, plan: '# List menu\n\n## Main\n\nText\n\n## Main' };
  const b = { ...a, id: 'p0000000010' };
  const ids = html => [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const ha = views.promptFormHtml(a, { inline: true }).html, hb = views.promptFormHtml(b, { inline: true }).html;
  const ia = ids(ha).filter(x => x.startsWith('p0000000002')), ib = ids(hb);
  assert.deepEqual(ia, ['p0000000002-list-menu', 'p0000000002-main', 'p0000000002-main-1']);
  assert.match(ha, /href="#p0000000002-list-menu"/);
  assert.deepEqual(ia.filter(x => ib.includes(x)), []);
  for (const id of ['list-menu', 'main', 'main-1']) assert.ok(!ids(ha).includes(id), id);
  // /needs with both plans open on one page: every id on the page is unique
  allPrompts().push({ ...a, at: now }, { ...b, at: now });
  try {
    const page = ids(needsPage(items));
    assert.deepEqual(page.filter((x, i) => page.indexOf(x) !== i), []);
  } finally { allPrompts().splice(allPrompts().length - 2, 2); }
});

test('the home waiting card lists at most 5 rows plus a link to the rest; the heading keeps the full number', () => {
  const extra = Array.from({ length: 12 }, (_, i) => prompt('cap-' + i, { project: 'gamma' }));
  const list = allPrompts(); list.push(...extra);
  try {
    const html = needsSection(items);
    const card = html.match(/<section data-section="waiting"[\s\S]*?<\/section>/)[0];
    const total = waitingCount(items);
    assert.ok(total >= 14);
    assert.match(card, new RegExp('fp-wait-n">' + total + '<'));
    assert.equal((card.match(/<li class="fp-needs-item[^"]*"/g) || []).length, 5);
    assert.match(card, new RegExp('<a class="fp-wait-more" href="/needs">' + (total - 5) + ' more'));
    // /needs lists everything
    const wsec = needsPage(items).match(/<section data-section="waiting"[\s\S]*?<\/section>/)[0];
    assert.equal((wsec.match(/<li class="fp-needs-item[^"]*"/g) || []).length, total);
  } finally { for (const x of extra) list.splice(list.indexOf(x), 1); }
  assert.doesNotMatch(needsSection(items), /fp-wait-more/);
});

test('the project line and the /needs sub-line count waiting items only; to-dos get their own grey count', () => {
  const list = allPrompts(), p = prompt('eps-1', { project: 'eps' }); list.push(p);
  const mk = slug => ({ ...meta(slug, 'todo'), project: 'eps' });
  const eps = [mk('eps-a'), mk('eps-b')];
  todos['eps-a'] = todos['eps-b'] = [{ key: 'a', done: false }];
  try {
    const line = projectNeedsLine(eps, 'eps');
    assert.match(line, /Needs you<em class="fp-wait-n">1<\/em>/);
    assert.match(line, /fp-needs-line-todos">Your to-dos<em class="fp-todos-n">2<\/em>/);
    assert.equal((line.match(/fp-wait-n/g) || []).length, 1);
    assert.equal(needsGroups(eps, { project: 'eps' }).waiting.length, 1);
    assert.match(needsPage(eps, { project: 'eps' }), /<span>1 waiting<\/span>/);
    // only to-dos: no orange number at all
    list.splice(list.indexOf(p), 1);
    assert.doesNotMatch(projectNeedsLine(eps, 'eps'), /fp-wait-n/);
    assert.match(projectNeedsLine(eps, 'eps'), /fp-todos-n">2</);
  } finally { delete todos['eps-a']; delete todos['eps-b']; if (list.includes(p)) list.splice(list.indexOf(p), 1); }
});

test('a cancelled prompt does not get the answered-summary class; a one-question answer is not labelled; zh has no space before （', () => {
  const cancelled = views.promptPage(prompt('c-1', { status: 'cancelled', endedAt: now }));
  assert.doesNotMatch(cancelled, /pr-answered-summary/);
  const one = views.promptPage(prompt('a-1', { status: 'answered', answeredAt: now, answer: { answers: { 'Q a-1?': 'a' } } }));
  assert.match(one, /You chose: a \(answered here, /);
  const two = views.promptPage(prompt('a-2', { status: 'answered', answeredAt: now, answer: { answers: { 'Q1?': 'x', 'Q2?': 'y' } } }));
  assert.match(two, /You chose: Q1\?: x; Q2\?: y/);
});
