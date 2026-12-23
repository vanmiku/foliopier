import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-comment-send-'));
process.env.MYDASH_HOME = home;
delete process.env.MYDASH_DATA;
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const { addComment, readResponses, updateResponses } = await import('../lib/responses.mjs');
const { claimComments, settleComments, shownComments } = await import('../lib/comment-send.mjs');
const { AppDeliveryQueue, neverSent } = await import('../lib/app-delivery.mjs');
const { decideCommentReview } = await import('../lib/comment-reviews.mjs');
const P = 'harbour', S = 'plan', SID = '11111111-1111-4111-8111-111111111111';
const folder = path.join(home, 'data', P, S);
fs.mkdirSync(folder, { recursive: true });

const add = async (text) => (await addComment(P, S, { v: 1, file: 'a.md', quote: '', text })).at(-1).id;
const build = (comments) => ({ session: SID, text: comments.map((c) => c.text).join('\n') });
const how = (fate) => ({ fate: () => fate });

test('a comment waiting for the Codex App is open again when the message is cancelled, and only then', async () => {
  const told = [];
  const queue = new AppDeliveryQueue({ dir: path.join(home, 'queue'), bridge: {}, enabled: () => true, resolve: () => null, unsent: (row) => told.push(row.nonce) });
  const live = { fate: (id, nonce) => { const row = queue.entry(id, nonce); return !row ? 'none' : neverSent(row) ? 'unsent' : 'stored'; } }, cid = await add('Say who pays');
  const claim = await claimComments(P, S, { nonce: 'nonce-000000001', cids: [cid] }, build, live);
  queue.enqueue(claim.send.session, { text: claim.send.text, nonce: claim.send.nonce });
  await settleComments(P, S, 'nonce-000000001', 'sent');
  assert.ok(shownComments(readResponses(P, S), live)[0].agentDelivery);
  assert.equal((await claimComments(P, S, { nonce: 'nonce-000000002', cids: [cid] }, build, live)).refused, 'sent');
  assert.equal(queue.cancel(SID, 'nonce-000000001'), true);
  assert.deepEqual(told, ['nonce-000000001']);
  assert.equal(shownComments(readResponses(P, S), live)[0].agentDelivery, undefined);
  assert.equal((await claimComments(P, S, { nonce: 'nonce-000000001', cids: [cid] }, build, live)).refused, 'changed'); // the cancelled message stays cancelled
  assert.ok((await claimComments(P, S, { nonce: 'nonce-000000003', cids: [cid] }, build, live)).send);
});

test('a retry repeats the stored message to the stored conversation; an unclear one keeps its comments', async () => {
  const cid = await add('Shorter');
  const first = await claimComments(P, S, { nonce: 'nonce-000000011', cids: [cid] }, build, how('none'));
  const retry = await claimComments(P, S, { nonce: 'nonce-000000011', cids: [cid] }, () => ({ session: 'another-session', text: 'other' }), how('none'));
  assert.equal(retry.replay, true); assert.deepEqual([retry.send.session, retry.send.text], [first.send.session, first.send.text]);
  await settleComments(P, S, 'nonce-000000011', 'uncertain');
  const row = () => shownComments(readResponses(P, S), how('stored')).find((c) => c.id === cid);
  assert.equal(row().agentDelivery.uncertain, true);
  assert.equal((await claimComments(P, S, { nonce: 'nonce-000000012', cids: [cid] }, build, how('stored'))).refused, 'sent');
  await settleComments(P, S, 'nonce-000000011', 'refused');
  assert.equal(readResponses(P, S).comments.find((c) => c.id === cid).agentDelivery, undefined);
});

test('a comment sent back after a review can be sent to the agent again', async () => {
  const cid = await add('Name the pier');
  const files = [{ path: 'a.md', size: 1, sha1: 'a'.repeat(40) }], time = new Date().toISOString();
  for (const v of [1, 2]) { fs.mkdirSync(path.join(folder, 'v' + v), { recursive: true }); fs.writeFileSync(path.join(folder, 'v' + v, 'a.md'), '# A\n'); }
  fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ project: P, slug: S, title: 'Plan', versions: [1, 2].map((v) => ({ v, time, title: 'Plan', main: 'a.md', files })) }));
  await updateResponses(P, S, (r) => {
    Object.assign(r.comments.find((c) => c.id === cid), { status: 'resolved', resolvedIn: 2, agentDelivery: { session: SID, marker: '', nonce: 'nonce-000000021' } });
    r.commentReviews.push({ id: 'r' + '0'.repeat(16), commentId: cid, file: 'a.md', sourceVersion: 1, targetVersion: 2, status: 'pending', requestedAt: time, original: { text: 'Name the pier', quote: '', heading: '' } });
  });
  await decideCommentReview(P, S, 'r' + '0'.repeat(16), { decision: 'changes-requested', note: 'Still no name' });
  const c = readResponses(P, S).comments.find((x) => x.id === cid);
  assert.deepEqual([c.status, c.agentDelivery], ['open', undefined]);
});
