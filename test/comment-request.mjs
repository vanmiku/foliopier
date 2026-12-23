import test from 'node:test';
import assert from 'node:assert/strict';
import { commentRequest, requestVersion, REQUEST_MAX } from '../lib/comment-request.mjs';

const meta = { project: 'harbour', slug: 'plan', title: 'Harbour plan', versions: [{ v: 1, session: 'a' }, { v: 2, session: 'b', remote: true }, { v: 3 }, { v: 4, session: 'gone' }] };
const comment = (id, extra = {}) => ({ id, v: 1, heading: '', quote: '', text: 'Say who pays.', status: 'open', ...extra });

test('every comment is in the message with its id, passage and how to answer it', () => {
  const text = commentRequest(meta, [comment('c1', { heading: 'Costs', quote: 'The pier\n costs more' }), comment('c2', { text: 'Shorter.' })]);
  assert.match(text, /harbour\/plan/);
  assert.match(text, /1\. \[c1\] v1 · Costs\n> The pier costs more\nSay who pays\./);
  assert.match(text, /2\. \[c2\] v1\nShorter\./);
  assert.match(text, /foliopier feedback done <id> --note/);
  assert.equal(commentRequest(meta, []), '');
  // sent back after a review: the reason goes along
  assert.match(commentRequest(meta, [comment('c1')], () => ({ version: 3, note: 'Still too long' })), /Say who pays\.\n.*v3.*Still too long/);
});

test('comments that do not fit one message are read by the agent itself, never cut off', () => {
  const text = commentRequest(meta, Array.from({ length: 5 }, (_, i) => comment('c' + i, { text: 'x'.repeat(4000) })));
  assert.ok(text.length < REQUEST_MAX);
  assert.match(text, /foliopier feedback harbour\/plan c0 c1 c2 c3 c4\n/); // only these, not every open comment
  assert.doesNotMatch(text, /xxxx/);
});

test('they go to the newest version that a usable local session published', () => {
  assert.equal(requestVersion(meta, (v) => v.session !== 'gone').v, 1);
  assert.equal(requestVersion(meta, () => false), null);
});
