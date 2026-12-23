// Review regressions, plain Node and temporary storage: node --test test/review-regressions.mjs
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-review-unit-'));
process.env.MYDASH_HOME = home;
// Never the computer's real Tailscale: when this is set, only this (missing) path is used
process.env.MYDASH_TAILSCALE_CLI = path.join(home, 'no-tailscale');
process.env.MYDASH_LANG = 'en';
delete process.env.MYDASH_DATA;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { markdownHtml, renderFile } = await import('../lib/render.mjs');
const { questionsOf, validateAnswers } = await import('../lib/approval.mjs');
const { renderDiff } = await import('../lib/diff.mjs');
const { addApproval, addComment, latestApproval, readResponses } = await import('../lib/responses.mjs');
const { publish } = await import('../lib/publish.mjs');
const { itemDir, readMeta, withLock, writeMetaAtomic } = await import('../lib/store.mjs');
const { missingChineseGlyphs } = await import('../lib/office-pdf.mjs');
const { makePreviews } = await import('../lib/office.mjs');

// The same synthetic Word document exported without CJK fonts on macOS
// (blank glyphs) and Linux (placeholder boxes), then with Noto SC on Linux.
const officeFixture = file => fileURLToPath(new URL(`./fixtures/office-chinese/${file}`, import.meta.url));
test('existing Word previews show readable text when the PDF cannot paint its Chinese glyphs', async () => {
  const ctx = { abs: officeFixture('Chinese.docx'), rel: 'Chinese.docx', project: 'test', slug: 'word', v: 1 };
  for (const pdf of ['missing-glyphs.pdf', 'placeholder-glyphs.pdf']) {
    const previewAbs = officeFixture(pdf);
    assert.equal(await missingChineseGlyphs(previewAbs), true);
    const rendered = await renderFile({ ...ctx, previewAbs, preview: `_preview/${pdf}`, pages: { dir: '_pages/word', total: 1, rendered: 1, sizes: [[600, 800]] } });
    assert.equal(rendered.officeTextFallback, true);
    assert.match(rendered.html, /宋体中文预览 ABC/);
    assert.doesNotMatch(rendered.html, /class="pdf-page/);
  }
  const healthy = officeFixture('embedded-cjk.pdf');
  assert.equal(await missingChineseGlyphs(healthy), false);
  const layout = await renderFile({ ...ctx, preview: '_preview/embedded-cjk.pdf', previewAbs: healthy });
  assert.equal(layout.needs.pdf, true);
});

test('publishing refuses broken Word previews and rebuild writes repaired previews beside old hard links', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(home, 'word-'));
  const converter = path.join(dir, 'soffice');
  fs.writeFileSync(converter, '#!/bin/sh\nwhile [ "$1" != "--outdir" ]; do shift; done\ncp "$FOLIO_TEST_PDF" "$2/Chinese.pdf"\n', { mode: 0o700 });
  fs.copyFileSync(officeFixture('Chinese.docx'), path.join(dir, 'Chinese.docx'));
  const env = { MYDASH_SOFFICE: process.env.MYDASH_SOFFICE, FOLIO_TEST_PDF: process.env.FOLIO_TEST_PDF };
  process.env.MYDASH_SOFFICE = converter;
  const file = { path: 'Chinese.docx', kind: 'docx', sha1: 'same' };
  try {
    process.env.FOLIO_TEST_PDF = officeFixture('missing-glyphs.pdf');
    const broken = await makePreviews(dir, [file]);
    assert.equal(file.preview, undefined);
    assert.match(broken.notes.join('\n'), /missing Chinese characters/);

    const oldPreview = '_preview/Chinese.docx.pdf';
    const oldPath = path.join(dir, oldPreview);
    const oldBytes = fs.readFileSync(process.env.FOLIO_TEST_PDF);
    fs.mkdirSync(path.dirname(oldPath), { recursive: true });
    fs.writeFileSync(oldPath, oldBytes);
    const linked = path.join(dir, 'older-version.pdf');
    fs.linkSync(oldPath, linked);
    file.preview = oldPreview;
    file.pages = { dir: '_pages/Chinese.docx', total: 1, rendered: 1, sizes: [[600, 800]] };
    process.env.FOLIO_TEST_PDF = officeFixture('embedded-cjk.pdf');
    const nextDir = fs.mkdtempSync(path.join(home, 'word-next-'));
    const nextFile = { path: file.path, kind: file.kind, sha1: file.sha1 };
    fs.copyFileSync(officeFixture('Chinese.docx'), path.join(nextDir, nextFile.path));
    const published = await makePreviews(nextDir, [nextFile], { reuseFrom: { dir, files: new Map([[file.path, file]]) } });
    assert.equal(published.nReused, 0);
    assert.equal(published.nOffice, 1);

    const repaired = await makePreviews(dir, [file], { onlyMissing: true });
    assert.equal(repaired.nOffice, 1);
    assert.match(file.preview, /^_preview\/repair-/);
    assert.notEqual(file.pages?.dir, '_pages/Chinese.docx');
    assert.deepEqual(fs.readFileSync(oldPath), oldBytes);
    assert.deepEqual(fs.readFileSync(linked), oldBytes);
    assert.deepEqual(fs.readFileSync(path.join(dir, file.preview)), fs.readFileSync(process.env.FOLIO_TEST_PDF));
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

const block = questions => '```approval\n' + JSON.stringify({ questions }) + '\n```';

const remove = (...args) => spawnSync(process.execPath, ['bin/mydash.mjs', 'rm', ...args], { encoding: 'utf8' });
async function publishNote(slug, text) {
  const source = path.join(home, `${slug}.md`);
  fs.writeFileSync(source, text);
  return publish([source], { slug, 'force-project': 'test', local: true });
}

const reviewCli = (...args) => spawnSync(process.execPath, ['bin/mydash.mjs', ...args], {
  encoding: 'utf8', env: { ...process.env, MYDASH_PORT: '1', MYDASH_REMOTE: '', MYDASH_TOKEN: '' },
});

async function reviewFixture(slug) {
  await publishNote(slug, '# Report\n\nSample text.');
  const [first] = await addComment('test', slug, { v: 1, file: slug + '.md', text: 'Explain the denominator.', quote: 'Sample text.' });
  const [, second] = await addComment('test', slug, { v: 1, file: slug + '.md', text: 'Add a source.' });
  await publishNote(slug, '# Report\n\nSample revised.');
  return { first, second };
}

test('Markdown review CLI saves a batch offline, validates it atomically and returns stable IDs', async () => {
  const slug = 'request-markdown-review', { first, second } = await reviewFixture(slug);
  const send = (...ids) => reviewCli('feedback', 'request-review', 'test/' + slug, '--version', '2', ...ids, '--json');
  const invalid = send(first.id, 'share:foreign:comment');
  assert.notEqual(invalid.status, 0);
  assert.equal(JSON.parse(invalid.stdout).ok, false);
  const missingId = ['c000000', 'c000001', 'c000002'].find(id => id !== first.id && id !== second.id);
  const missing = send(first.id, missingId);
  assert.notEqual(missing.status, 0);
  assert.equal(JSON.parse(missing.stdout).code, 'review-comment-ineligible');
  assert.deepEqual(readResponses('test', slug).commentReviews, []);
  assert.equal(readResponses('test', slug).comments.filter(c => c.status === 'open').length, 2);
  const res = JSON.parse(send(first.id, second.id).stdout);
  assert.equal(res.reviews.length, 2);
  assert.match(res.url, /\/workflow\/test\/comment-review\?slug=request-markdown-review&v=2$/);
  assert.deepEqual(JSON.parse(send(first.id, second.id).stdout).reviews, res.reviews);
  assert.equal(readResponses('test', slug).comments.filter(c => c.resolvedIn === 2).length, 2);
  assert.deepEqual(JSON.parse(reviewCli('feedback', 'test/' + slug, '--json').stdout).open, []);
});

test('Markdown review decisions are exclusive and a returned comment is sent against the next version', async () => {
  const { requestCommentReviews, decideCommentReview } = await import('../lib/comment-reviews.mjs');
  const slug = 'decide-markdown-review', { first, second } = await reviewFixture(slug);
  const [one, two] = (await requestCommentReviews('test', slug, 2, [first.id, second.id])).reviews;
  const approve = { decision: 'confirmed' };
  const revise = { decision: 'changes-requested', note: 'Use paying accounts.' };
  const both = await Promise.allSettled([
    decideCommentReview('test', slug, one.id, approve),
    decideCommentReview('test', slug, one.id, revise),
  ]);
  assert.equal(both.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(both.find(x => x.status === 'rejected').reason.status, 409);
  const winningDecision = both.find(x => x.status === 'fulfilled').value;
  assert.deepEqual(await decideCommentReview('test', slug, one.id, {
    decision: winningDecision.status, note: winningDecision.note,
  }), winningDecision);
  await decideCommentReview('test', slug, two.id, revise);
  const feedback = JSON.parse(reviewCli('feedback', 'test/' + slug, '--json').stdout).open.find(c => c.id === second.id);
  assert.equal(feedback.text, 'Add a source.');
  assert.equal(feedback.review.note, 'Use paying accounts.');
  assert.equal(feedback.review.version, 2);
  await publishNote(slug, '# Revised again');
  const next = (await requestCommentReviews('test', slug, 3, [second.id])).reviews[0];
  assert.equal(next.status, 'pending');
  const saved = readResponses('test', slug).commentReviews;
  assert.equal(saved.find(r => r.id === two.id).status, 'changes-requested');
});

test('only requesting a newer review replaces pending work and prune protects both pinned versions', async () => {
  const { requestCommentReviews, decideCommentReview } = await import('../lib/comment-reviews.mjs');
  const slug = 'review-version-pinning', { first } = await reviewFixture(slug);
  const original = (await requestCommentReviews('test', slug, 2, [first.id])).reviews[0];
  await publishNote(slug, '# Unrelated later version');
  assert.equal(readResponses('test', slug).commentReviews[0].status, 'pending');
  const prune = reviewCli('prune', 'test/' + slug, '--keep', '1', '--json');
  assert.equal(prune.status, 0, prune.stderr);
  assert.deepEqual(readMeta('test', slug).versions.map(v => v.v), [1, 2, 3]);
  const next = (await requestCommentReviews('test', slug, 3, [first.id])).reviews[0];
  await assert.rejects(decideCommentReview('test', slug, original.id, { decision: 'confirmed' }), { status: 409 });
  assert.equal(readResponses('test', slug).commentReviews[0].status, 'superseded');
  assert.equal(remove('test/' + slug, '--version', '3').status, 0);
  await assert.rejects(decideCommentReview('test', slug, next.id, { decision: 'confirmed' }), { status: 409 });
  assert.equal(readResponses('test', slug).commentReviews[1].original.text, 'Explain the denominator.');
  const replacement = await publishNote(slug, '# Recovered after deletion');
  assert.equal(replacement.version, 4);
  const [current] = (await requestCommentReviews('test', slug, replacement.version, [first.id])).reviews;
  const retry = await requestCommentReviews('test', slug, 3, [first.id]);
  assert.equal(retry.created, 0);
  assert.equal(retry.reviews[0].replacedBy, current.id);
  assert.equal((await decideCommentReview('test', slug, current.id, { decision: 'confirmed' })).targetVersion, 4);
});

test('a Markdown review diff targets only a unique original quote', () => {
  const old = 'Head\n\nUnique wording.\n\nEnd';
  assert.match(renderDiff(old, old.replace('Unique wording.', 'New wording.'), { focusQuote: 'Unique wording.' }).html, /id="review-quote"/);
  assert.doesNotMatch(renderDiff(old + '\nUnique wording.', 'New wording.', { focusQuote: 'Unique wording.' }).html, /id="review-quote"/);
});

test('handled Markdown comments can enter review when the target removes their original file', async () => {
  const { requestCommentReviews, decideCommentReview, commentReviewFiles } = await import('../lib/comment-reviews.mjs');
  const slug = 'review-removed-file';
  await publishNote(slug, '# Original file');
  const [comment] = await addComment('test', slug, { v: 1, file: slug + '.md', text: 'Remove this file.' });
  const renamed = path.join(home, 'renamed-review.md');
  fs.writeFileSync(renamed, '# Replacement');
  await publish([renamed], { slug, 'force-project': 'test', local: true, resolves: comment.id });
  assert.deepEqual(readResponses('test', slug).commentReviews, []);
  assert.deepEqual(JSON.parse(reviewCli('feedback', 'test/' + slug, '--json').stdout).open, []);
  const [review] = (await requestCommentReviews('test', slug, 2, [comment.id])).reviews;
  assert.equal(commentReviewFiles(readMeta('test', slug), review).target, null);
  await decideCommentReview('test', slug, review.id, { decision: 'changes-requested' });
  assert.equal(JSON.parse(reviewCli('feedback', 'done', comment.id, '--note', 'Handled separately', '--json').stdout).resolved, 1);
  assert.equal(readResponses('test', slug).commentReviews[0].status, 'changes-requested');
});

test('rm --version N deletes exactly the requested version', async () => {
  const slug = 'remove-version';
  await publishNote(slug, '# Original');
  await publishNote(slug, '# Revision');
  const result = remove(`test/${slug}`, '--version', '2');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readMeta('test', slug).versions.map(entry => entry.v), [1]);
  assert.equal(fs.existsSync(path.join(itemDir('test', slug), 'v2')), false);
  assert.equal(fs.readFileSync(path.join(itemDir('test', slug), 'v1', `${slug}.md`), 'utf8'), '# Original');
});

test('rm refuses missing, invalid and nonexistent versions without removing files', async () => {
  const slug = 'invalid-version';
  await publishNote(slug, '# Original');
  for (const args of [['--version'], ['--version='], ['--version', '0'], ['--version', 'invalid'], ['--version=2']]) {
    assert.notEqual(remove(`test/${slug}`, ...args).status, 0, args.join(' '));
    assert.deepEqual(readMeta('test', slug).versions.map(entry => entry.v), [1]);
  }
});

test('publishing after deleting the newest approval never reuses its answer', async () => {
  const slug = 'retired-approval';
  const approval = option => block([{ id: 'go', type: 'choice', label: 'Publish?', options: [option, 'No'] }]);
  await publishNote(slug, approval('First'));
  await publishNote(slug, approval('Second'));
  const prior = await addApproval('test', slug, { v: 2, answers: { go: 'Second' }, from: 'test' });
  const result = remove(`test/${slug}`, '--version=2');
  assert.equal(result.status, 0, result.stderr);
  const next = await publishNote(slug, approval('Third'));
  assert.equal(next.version, 3);
  assert.equal(latestApproval(readResponses('test', slug), next.version), null);
  assert.equal(latestApproval(readResponses('test', slug), 2).id, prior.id);
  assert.equal(remove(`test/${slug}`, '--version=3').status, 0);
  assert.equal(remove(`test/${slug}`, '--version=1').status, 0);
  // Removing the final version removes the item and all its responses.
  assert.equal(readMeta('test', slug), null);
});

test('legacy metadata skips retired versions still referenced by responses', async () => {
  const slug = 'legacy-retired-approval';
  await publishNote(slug, '# Surviving version');
  const metaPath = path.join(itemDir('test', slug), 'meta.json');
  const legacy = readMeta('test', slug);
  legacy.schema = 1;
  delete legacy.lastVersion;
  fs.writeFileSync(metaPath, JSON.stringify(legacy));
  await addApproval('test', slug, { v: 2, answers: { go: 'Old' }, from: 'test' });
  const next = await publishNote(slug, '# New version');
  assert.equal(next.version, 3);
  assert.equal(latestApproval(readResponses('test', slug), next.version), null);
});

test('publish checks the archived bytes if a source changes while waiting for the item lock', async () => {
  const slug = 'publish-snapshot';
  await publishNote(slug, '# Existing');
  const dir = itemDir('test', slug);
  const source = path.join(home, 'snapshot.txt');
  fs.writeFileSync(source, 'Safe at preflight');
  let result;
  await withLock(dir, async () => {
    result = assert.rejects(publish([source], { slug, 'force-project': 'test', local: true }), /look like secrets or credentials/);
    fs.writeFileSync(source, '-----BEGIN PRIVATE KEY-----\nSynthetic test text only');
  });
  await result;
  assert.deepEqual(readMeta('test', slug).versions.map(entry => entry.v), [1]);
  assert.equal(fs.readdirSync(dir).some(name => name === 'v2' || name.startsWith('.tmp-v')), false);
});

test('publish never substitutes old archive bytes based on a stale checksum', async () => {
  const slug = 'stale-archive-checksum';
  await publishNote(slug, '# Original bytes');
  const dir = itemDir('test', slug);
  // Older releases could record a checksum from before the source was copied.
  fs.writeFileSync(path.join(dir, 'v1', `${slug}.md`), '# Altered bytes!');
  const next = await publishNote(slug, '# Original bytes');
  assert.equal(next.unchangedFiles, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'v2', `${slug}.md`), 'utf8'), '# Original bytes');
});

test('a waiting publish inherits the title and category committed under the item lock', async () => {
  const slug = 'concurrent-title';
  await publishNote(slug, '# Initial heading');
  const dir = itemDir('test', slug);
  let pending;
  await withLock(dir, async () => {
    pending = publishNote(slug, '# New heading');
    const meta = readMeta('test', slug);
    meta.title = 'Pinned title';
    meta.category = 'report';
    Object.assign(meta.versions[0], { title: meta.title, titleSource: 'flag', category: meta.category, categorySource: 'flag' });
    await writeMetaAtomic(dir, meta);
  });
  const next = await pending;
  assert.equal(next.title, 'Pinned title');
  assert.equal(next.category, 'report');
  assert.equal(readMeta('test', slug).versions.at(-1).title, 'Pinned title');
});

test('repeated local Markdown links encode spaces while bundling one copy of the file', async () => {
  const slug = 'repeated-link';
  fs.writeFileSync(path.join(home, 'quarter one.txt'), 'Document text');
  const next = await publishNote(slug, '[First](<quarter one.txt>)\n\n[Second](quarter%20one.txt?ref=second)');
  const abs = path.join(itemDir('test', slug), 'v1', `${slug}.md`);
  const markdown = fs.readFileSync(abs, 'utf8');
  assert.equal(next.files, 2);
  assert.match(markdown, /\[First\]\(<quarter%20one\.txt>\)/);
  assert.match(markdown, /\[Second\]\(quarter%20one\.txt\?ref=second\)/);
  assert.equal((markdownHtml(markdown).match(/<a href=/g) || []).length, 2);
});

async function csvPreview(name, source) {
  const abs = path.join(home, name); fs.writeFileSync(abs, source);
  return (await renderFile({ abs, rel: name, project: 'test', slug: 'csv', v: 1 })).html;
}
test('CSV delimiter detection ignores separators and newlines inside quoted fields', async () => {
  const html = await csvPreview('quoted.csv', 'name,notes\nAlice,"one;two;three;four\nnext|part"\n');
  assert.equal((html.match(/<th[ >]/g) || []).length, 2);
  assert.match(html, /<td>one;two;three;four\nnext\|part<\/td>/);
  const semi = await csvPreview('semicolon.csv', 'name;notes\r\nAlice;"one,two,three,four"\r\n');
  assert.equal((semi.match(/<th[ >]/g) || []).length, 2);
  assert.match(semi, /<td>one,two,three,four<\/td>/);
});

test('CSV preview detects the delimiter across records when a header contains punctuation', async () => {
  const comma = await csvPreview('comma.csv', 'Department; Team; Region,id\nEngineering,001\nSales,002\n');
  assert.match(comma, /<th[^>]*>Department; Team; Region<\/th><th[^>]*>id<\/th>/);
  assert.match(comma, /<td>Engineering<\/td><td[^>]*>001<\/td>/);
  const semi = await csvPreview('semi.csv', 'Department,Team,Region;id\nEngineering;001\nSales;002\n');
  assert.match(semi, /<th[^>]*>Department,Team,Region<\/th><th[^>]*>id<\/th>/);
  const headerOnly = await csvPreview('header-only.csv', 'Department; Team; Region,id\n');
  assert.match(headerOnly, /<th[^>]*>Department; Team; Region<\/th><th[^>]*>id<\/th>/);
});
test('CSV with carriage-return rows preserves escaped quotes and quoted CRLF', async () => {
  const html = await csvPreview('carriage.csv', 'name,notes\rAlice,"says ""hello""\r\nnext"\rBob,end\r');
  assert.equal((html.match(/<tr>/g) || []).length, 3);
  assert.match(html, /says &quot;hello&quot;\r\nnext/);
});
test('CSV decoding supports UTF-8 BOM, UTF-16 LE/BE and existing GBK files', async () => {
  const text = 'name,city\r\nAlice,北京\r\n';
  const le = Buffer.from(text, 'utf16le');
  for (const [name, source] of [
    ['utf8', Buffer.from('\uFEFF' + text)],
    ['utf16le', Buffer.concat([Buffer.from([255, 254]), le])],
    ['utf16be', Buffer.concat([Buffer.from([254, 255]), Buffer.from(le).swap16()])],
    ['gbk', Buffer.concat([Buffer.from('name,city\r\nAlice,'), Buffer.from('b1b1bea9', 'hex'), Buffer.from('\r\n')])],
  ]) {
    const html = await csvPreview(name + '.csv', source);
    assert.match(html, /<td>北京<\/td>/, name);
    assert.equal((html.match(/<tr>/g) || []).length, 2, name);
  }
});
test('CSV separator hints are not shown as headers and ragged columns are retained safely', async () => {
  const html = await csvPreview('ragged.csv', 'sep=;\r\nname;notes\r\nAlice;"<script>alert(1)</script>";extra\r\nBob\r\n');
  assert.equal((html.match(/<th[ >]/g) || []).length, 3);
  assert.equal((html.match(/<td[ >]/g) || []).length, 6);
  assert.match(html, /<td>extra<\/td>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>|<th[^>]*>sep=/);
});
test('approval blocks render the same unique question IDs used to validate answers', () => {
  const md = block([{ type: 'choice', label: 'Publish?', options: ['Yes', 'No'], required: true }]) + '\n\n' +
    block([{ type: 'choice', label: 'Keep the old version?', options: ['Keep', 'Remove'], required: true }]);
  const ids = [...markdownHtml(md).matchAll(/data-q="([^"]+)"/g)].map(m => m[1]);
  const questions = questionsOf(md);
  assert.deepEqual(ids, questions.map(q => q.id));
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(validateAnswers(questions, { [ids[0]]: 'Yes', [ids[1]]: 'Keep' }).answers,
    { [questions[0].id]: 'Yes', [questions[1].id]: 'Keep' });
});

test('explicit duplicate approval IDs also work in nested list blocks', () => {
  const a = block([{ id: 'same', type: 'text', label: 'First' }]);
  const b = block([{ id: 'same', type: 'line', label: 'Second' }]).split('\n').map(x => '  ' + x).join('\n');
  const md = a + '\n\n- Nested question\n\n' + b;
  assert.deepEqual([...markdownHtml(md).matchAll(/data-q="([^"]+)"/g)].map(m => m[1]), questionsOf(md).map(q => q.id));
});

test('extensive differences fall back within a bounded computation budget', () => {
  const a = Array.from({ length: 2500 }, (_, i) => `before_${i}`).join('\n');
  const b = Array.from({ length: 2500 }, (_, i) => `after_${i}`).join('\n');
  const result = renderDiff(a, b, { fromV: 1, toV: 2 });
  assert.equal(result.limited, true, 'entirely rewritten documents must not keep an unbounded trace');
  assert.match(result.html, /compare/i);
});

test('a small change in a long document still has an exact diff', () => {
  const a = Array.from({ length: 12000 }, (_, i) => `line_${i}`);
  const b = [...a]; b[6000] = 'the changed line';
  const result = renderDiff(a.join('\n'), b.join('\n'), { fromV: 1, toV: 2 });
  assert.notEqual(result.limited, true);
  assert.equal(result.added, 1); assert.equal(result.removed, 1);
});

test('concurrent retries save one approval, and a deliberate edit saves a new answer', async () => {
  const payload = { v: 1, answers: { go: 'Yes' }, from: 'test', requestId: 'same-confirmation-1' };
  const [a, b] = await Promise.all([addApproval('test', 'approval', payload), addApproval('test', 'approval', payload)]);
  assert.equal(a.id, b.id);
  assert.equal(readResponses('test', 'approval').approvals.length, 1);
  const edit = await addApproval('test', 'approval', { ...payload, answers: { go: 'No' }, requestId: 'deliberate-edit-2' });
  assert.notEqual(edit.id, a.id);
  assert.equal(readResponses('test', 'approval').approvals.length, 2);
});

test('a node found in a versioned Homebrew Cellar folder is written as the stable link to the same file', { skip: process.platform === 'win32' }, async () => {
  const { nodePath } = await import('../lib/sys.mjs');
  const cellar = path.join(home, 'Cellar', 'node', '25.8.0', 'bin'), bin = path.join(home, 'bin');
  fs.mkdirSync(cellar, { recursive: true }); fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(cellar, 'node'), '#!/bin/sh\n', { mode: 0o755 });
  fs.symlinkSync(path.join(cellar, 'node'), path.join(bin, 'node'));
  const saved = process.env.PATH;
  try {
    process.env.PATH = [cellar, bin].join(path.delimiter);  // 服务里的 PATH：node 所在的 Cellar 目录排在前面
    assert.equal(nodePath(), path.join(bin, 'node'));
    process.env.PATH = cellar;  // 找不到指向同一个文件的固定路径：就用找到的那个
    if (!['/opt/homebrew/bin/node', '/usr/local/bin/node'].some(p => { try { return fs.realpathSync(p) === fs.realpathSync(path.join(cellar, 'node')); } catch { return false; } })) assert.equal(nodePath(), path.join(cellar, 'node'));
  } finally { process.env.PATH = saved; }
});


test('a local URL bypasses Tailscale without changing share URLs or remote clients', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const config = path.join(home, 'config.json');
  const saved = fs.existsSync(config) ? fs.readFileSync(config) : null;
  const env = { ...process.env, MYDASH_HOME: home, MYDASH_ANTIGRAVITY_HOME: path.join(home, 'agy-config'), MYDASH_AGENT_HOMES: path.join(home, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(home, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(home, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(home, 'agy-data') };
  for (const key of ['MYDASH_PORT', 'MYDASH_BASE_URL', 'MYDASH_REMOTE', 'MYDASH_TOKEN']) delete env[key];
  const cli = (...args) => execFileSync(process.execPath, ['bin/mydash.mjs', 'url', ...args], { env, encoding: 'utf8' }).trim();
  try {
    fs.writeFileSync(config, JSON.stringify({ port: 4915, access: 'tailscale-node', baseUrl: 'http://mydash', httpsUrl: 'https://mydash.example.ts.net' }));
    assert.equal(cli('--local'), 'http://127.0.0.1:4915/');
    assert.equal(cli('--local', 'project/article'), 'http://127.0.0.1:4915/p/project/article');
    assert.equal(cli(), 'http://mydash/');
    assert.equal(execFileSync(process.execPath, ['bin/mydash.mjs', 'url', '--local'], { env: { ...env, MYDASH_PORT: '4920' }, encoding: 'utf8' }).trim(), 'http://127.0.0.1:4920/');
    fs.writeFileSync(config, JSON.stringify({ remote: { url: 'https://remote.example', token: 'test-only' } }));
    assert.equal(cli(), 'https://remote.example/');
    const remote = spawnSync(process.execPath, ['bin/mydash.mjs', 'url', '--local'], { env, encoding: 'utf8' });
    assert.notEqual(remote.status, 0);
    assert.match(remote.stderr, /remote/i);
  } finally {
    if (saved) fs.writeFileSync(config, saved); else fs.rmSync(config, { force: true });
  }
});

test('doctor rejects a network address that answers for another installation or a generic HTTP server', async (t) => {
  const http = await import('node:http');
  const { health } = await import('../lib/checks.mjs');
  const { INSTALL_ID } = await import('../lib/store.mjs');
  const config = path.join(home, 'config.json');
  const saved = fs.existsSync(config) ? fs.readFileSync(config) : null;
  let peerId = 'another-installation';
  const server = http.createServer((req, res) => {
    const id = req.url.startsWith('/peer/') ? peerId : INSTALL_ID;
    res.writeHead(200, id ? { 'X-Mydash-Id': id } : {}); res.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r));
    if (saved) fs.writeFileSync(config, saved); else fs.rmSync(config, { force: true }); });
  const port = server.address().port;
  fs.writeFileSync(config, JSON.stringify({ access: 'tailscale-node', service: 'none', office: 'no', port,
    contentPort: port, baseUrl: `http://127.0.0.1:${port}/peer` }));
  const check = async () => (await health()).checks.find((x) => x.id === 'url');
  assert.equal((await check()).ok, false, 'a name pointing at another installation must not pass');
  assert.match((await check()).detail, /this FolioPier AI installation/i);
  peerId = null;
  assert.equal((await check()).ok, false, 'a generic 200 response must not pass');
  peerId = INSTALL_ID;
  assert.equal((await check()).ok, true);
});

test('doctor requires both forwards for a running standalone Tailscale node', { skip: process.platform === 'win32' }, async (t) => {
  const { health } = await import('../lib/checks.mjs');
  const config = path.join(home, 'config.json'), saved = fs.existsSync(config) ? fs.readFileSync(config) : null;
  const bin = path.join(home, 'ts/bin'), map = path.join(home, 'fake-serve.json');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(map, '{}');
  fs.writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\ncase "$*" in *"serve status --json"*) cat '${map}';; *) echo '{"BackendState":"Running","Self":{"DNSName":"mydash-1.example.ts.net."}}';; esac\n`, { mode: 0o755 });
  fs.writeFileSync(config, JSON.stringify({ access: 'tailscale-node', service: 'none', office: 'no', port: 4998, contentPort: 4999, baseUrl: 'http://127.0.0.1:1' }));
  t.after(() => { fs.rmSync(path.join(home, 'ts'), { recursive: true, force: true }); fs.rmSync(map, { force: true });
    if (saved) fs.writeFileSync(config, saved); else fs.rmSync(config, { force: true }); });
  const check = async () => (await health()).checks.find((x) => x.id === 'tailscale-serve');
  assert.equal((await check())?.ok, false, 'Running alone does not make the web service reachable');
  // Tailscale keys forwards by the full name, as the CLI writes them
  fs.writeFileSync(map, JSON.stringify({ Web: { 'mydash-1.example.ts.net:80': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4998' } } } } }));
  assert.equal((await check())?.ok, false, 'the content port must also be forwarded');
  fs.writeFileSync(map, JSON.stringify({ Web: { 'mydash.example.ts.net:80': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4998' } } }, 'mydash.example.ts.net:4999': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4999' } } } } }));
  assert.equal((await check())?.ok, false, 'forwards left under the name before a rename no longer work');
  const both = { 'mydash-1.example.ts.net:80': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4998' } } }, 'mydash-1.example.ts.net:4999': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4999' } } } };
  fs.writeFileSync(map, JSON.stringify({ Web: both }));
  assert.equal((await check())?.ok, false, 'a forward with no listener on its port does not open');
  fs.writeFileSync(map, JSON.stringify({ Web: both, TCP: { 80: { HTTP: true }, 4999: { HTTP: true } } }));
  assert.equal((await check())?.ok, true);
});

test('every /static file a page links with ?b=BUILD is part of the build hash', () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const server = fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
  const hashed = new Set([...(/const BUILD = crypto\.createHash\('sha1'\)\.update\(\[([^\]]*)\]/.exec(server)?.[1] || '').matchAll(/'([^']+)'/g)].map(m => m[1]));
  assert.ok(hashed.size > 10);
  const linked = new Set();
  for (const f of ['server.mjs', ...fs.readdirSync(path.join(root, 'lib')).filter(f => f.endsWith('.mjs')).map(f => `lib/${f}`)])
    for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/\/(static\/[\w./-]+)\?b=\$\{BUILD\}|assetUrl\('(static\/[\w./-]+)'\)/g)) linked.add(m[1] || m[2]);
  assert.ok(linked.has('static/app.js'));
  assert.deepEqual([...linked].filter(f => !hashed.has(f)).sort(), []);
});

// A talk links to its report, and the report has images: publishing the talk
// brings in the report and the report's images, with paths that still work.
// Files the report points at outside the published folder stay out.
test('publish brings in the images of Markdown files it pulls in through links', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-linked-md-'));
  const shared = src + '-shared', base = path.basename(src);
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4boAAAAASUVORK5CYII=', 'base64');
    for (const d of [path.join(src, 'figures'), path.join(src, 'notes'), shared]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(shared, 'diagram.png'), png);
    fs.writeFileSync(path.join(shared, 'budget.csv'), 'item,cost\nlamps,3\n');
    fs.writeFileSync(path.join(src, 'figures', 'orbit.png'), png);
    fs.writeFileSync(path.join(src, 'notes', 'sketch.png'), png);
    // the talk itself may point outside its folder: the agent chose to publish it
    fs.writeFileSync(path.join(src, 'talk.md'), `# Talk\n\n![diagram](../${base}-shared/diagram.png)\n\nSee [the report](notes/report.md).\n`);
    fs.writeFileSync(path.join(src, 'notes', 'report.md'), [
      '# Report', '', '![orbit](../figures/orbit.png)', '', '![sketch](sketch.png)', '',
      `![diagram](../../${base}-shared/diagram.png)`, '', `Costs: [sheet](../../${base}-shared/budget.csv)`, '',
      '![gone](missing/lost.png)', '', '![far](/fp-no-such-dir/far.png)', '', '![again][fig]', '', '<video src="clip-gone.mp4"></video>', '',
      'Sources: [list](sources.md)', '', '[fig]: <gone-ref.png?v=2>', ''].join('\n'));
    fs.writeFileSync(path.join(src, 'notes', 'sources.md'), '# Sources\n\n![orbit again](../figures/orbit.png)\n');
    const r = await publish(['talk.md'], { cwd: src, slug: 'linked-images', 'force-project': 'test', local: true, detected: { name: 'test' } });
    const v = readMeta(r.project, 'linked-images').versions.at(-1), dir = path.join(itemDir(r.project, 'linked-images'), `v${v.v}`);
    assert.deepEqual(v.files.map(f => f.path).sort(), ['_assets/diagram.png', '_assets/orbit.png', 'notes/report.md', 'notes/sketch.png', 'notes/sources.md', 'talk.md']);
    // every image the report points at that was found exists next to it in the published version
    const report = fs.readFileSync(path.join(dir, 'notes', 'report.md'), 'utf8');
    assert.match(report, /!\[diagram\]\(\.\.\/_assets\/diagram\.png\)/);
    for (const m of report.matchAll(/!\[(orbit|sketch|diagram)\]\(([^)]+)\)/g)) assert.ok(fs.existsSync(path.join(dir, 'notes', decodeURIComponent(m[2]))), m[2]);
    // the file linked from the linked report came along too, with its image
    assert.match(fs.readFileSync(path.join(dir, 'notes', 'sources.md'), 'utf8'), /!\[orbit again\]\(\.\.\/_assets\/orbit\.png\)/);
    // the spreadsheet outside the folder stayed out, and the link to it is unchanged
    assert.match(report, new RegExp(`\\[sheet\\]\\(\\.\\./\\.\\./${base}-shared/budget\\.csv\\)`));
    assert.deepEqual(r.outsideRefs, [`../${base}-shared/budget.csv`]);
    // images that are not there are reported (not the video); an absolute path is shown as written
    assert.deepEqual([...r.missingImages].sort(), ['/fp-no-such-dir/far.png', 'notes/gone-ref.png', 'notes/missing/lost.png']);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test('closing comments keeps a late note and names the version only when it came after the comment', async () => {
  const { addComment, closeComments, linkCommentSession, readResponses, resolveComments } = await import('../lib/responses.mjs');
  const add = async text => { await addComment('alpha', 'late-notes', { v: 1, file: 'a.md', quote: '', text }); return readResponses('alpha', 'late-notes').comments.at(-1); };
  const day = n => new Date(Date.now() + n * 86400000).toISOString();
  const meta = (at, session = 'writer-0001') => ({ project: 'alpha', slug: 'late-notes', versions: [{ v: 1, time: day(-2), session: 'writer-0001' }, { v: 2, time: at, session }] });
  const [first, second, third, fourth, fifth] = [await add('One'), await add('Two'), await add('Three'), await add('Four'), await add('Five')];
  await resolveComments('alpha', 'late-notes', [first.id], { v: 2 });
  assert.equal(await closeComments(meta(day(1)), [first.id], 'Reworded'), 1);
  assert.equal(await closeComments(meta(day(1)), [first.id], 'Again'), 0);          // the first note stays
  assert.equal(await closeComments(meta(day(1)), [second.id], 'Done'), 1);
  assert.equal(await closeComments(meta(day(-1)), [third.id]), 1);                  // v2 was already there when the comment was written
  assert.equal(await closeComments(meta(day(1), 'other-0001'), [fourth.id]), 1);    // v2 came from another conversation
  await linkCommentSession('alpha', 'late-notes', fifth.id, 'other-0001', '');
  assert.equal(await closeComments(meta(day(1), 'other-0001'), [fifth.id]), 1);     // the one the comment was handed to
  const by = Object.fromEntries(readResponses('alpha', 'late-notes').comments.map(c => [c.id, c]));
  assert.deepEqual([by[first.id].note, by[first.id].resolvedIn], ['Reworded', 2]);
  assert.deepEqual([by[second.id].note, by[second.id].resolvedIn], ['Done', 2]);
  assert.deepEqual([by[third.id].status, by[third.id].resolvedIn], ['resolved', undefined]);
  assert.deepEqual([by[fourth.id].resolvedIn, by[fifth.id].resolvedIn], [undefined, 2]);
});
