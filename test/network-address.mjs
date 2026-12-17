// Saving a custom network address: it must already open this workbench.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkNetworkAddress } from '../lib/network-address.mjs';

const ID = 'abc123';
const answer = (status, headers = {}) => async () => new Response(status === 200 ? 'ok' : 'no', { status, headers });
const failure = code => async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) }); };
const check = fetch => checkNetworkAddress('http://made-up-box', { installationId: ID, fetch });

test('the workbench of this installation passes', async () => {
  let asked;
  const fetch = async (url, opts) => { asked = { url, opts }; return answer(200, { 'X-Mydash-Id': ID, 'X-Mydash-Side': 'workbench' })(); };
  assert.equal(await check(fetch), null);
  assert.equal(asked.url, 'http://made-up-box/healthz');
  assert.equal(asked.opts.redirect, 'manual');
});

test('a name nobody can resolve is reported as a name problem', async () => {
  for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME']) assert.equal(await check(failure(code)), 'name');
});

test('refused, timed out and certificate failures are told apart', async () => {
  assert.equal(await check(failure('ECONNREFUSED')), 'unreachable');
  assert.equal(await check(async () => { throw new DOMException('timed out', 'TimeoutError'); }), 'unreachable');
  assert.equal(await check(failure('UNABLE_TO_VERIFY_LEAF_SIGNATURE')), 'unreachable');
  assert.equal(await check(failure('ERR_TLS_CERT_ALTNAME_INVALID')), 'certificate');
});

test('a server that refuses the name, another installation, the content port or a redirect do not pass', async () => {
  assert.equal(await check(answer(421)), 'host');
  assert.equal(await check(answer(200, { 'X-Mydash-Id': 'other', 'X-Mydash-Side': 'workbench' })), 'identity');
  assert.equal(await check(answer(200, { 'X-Mydash-Id': ID })), 'identity');
  assert.equal(await check(answer(200)), 'identity');
  assert.equal(await check(answer(302, { Location: 'https://made-up-box/healthz', 'X-Mydash-Id': ID, 'X-Mydash-Side': 'workbench' })), 'identity');
  assert.equal(await checkNetworkAddress('http://made-up-box', { installationId: '', fetch: answer(200, { 'X-Mydash-Id': '', 'X-Mydash-Side': 'workbench' }) }), 'identity');
});
