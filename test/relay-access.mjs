// 经中转访问：登记中转和令牌，认出中转请求，管这台电脑的事只能在电脑上做（只用虚构内容）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-relay-'));
process.env.MYDASH_HOME = home;
for (const k of ['MYDASH_DATA', 'MYDASH_REMOTE', 'MYDASH_TOKEN', 'MYDASH_PORT', 'MYDASH_BASE_URL']) delete process.env[k];
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const relay = await import('../lib/relay.mjs');
const STORE = path.join(home, 'state', 'relays.json');
const codeOf = fn => { try { fn(); } catch (e) { return e.code; } return null; };

test('addRelay returns a token once and stores only its hash', () => {
  const r = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  assert.match(r.token, /^fpr_[A-Za-z0-9_-]{43}$/);
  assert.equal(fs.readFileSync(STORE, 'utf8').includes(r.token), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(STORE).mode & 0o777, 0o600);
  assert.equal(relay.relayFor(r.token).origin, 'https://relay.example');
  assert.equal(relay.relayFor('fpr_wrong'), null);
  assert.equal(relay.relayFor(''), null);
  assert.equal(relay.relayFor(undefined), null);
  assert.equal(JSON.stringify(relay.listRelays()).includes('hash'), false);
  relay.removeRelay('hosted');
});

test('adding the same name rotates the token', () => {
  const a = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  const b = relay.addRelay({ name: 'hosted', origin: 'https://relay.example' });
  assert.equal(relay.relayFor(a.token), null);
  assert.equal(relay.relayFor(b.token).name, 'hosted');
  assert.equal(relay.listRelays().length, 1);
  relay.removeRelay('hosted');
});

test('origin, name and account URL are validated', () => {
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'http://relay.example' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example/path' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://u@relay.example' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example/?x=1' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'not a url' })), 'ORIGIN');
  assert.equal(codeOf(() => relay.addRelay({ name: 'Bad Name', origin: 'https://relay.example' })), 'NAME');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/account' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/_fp//evil.example' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'a', origin: 'https://relay.example', accountUrl: '/_fp/a"b' })), 'ACCOUNT_URL');
  assert.equal(codeOf(() => relay.addRelay({ name: 'local', origin: 'http://127.0.0.1:9' })), null);
  assert.equal(codeOf(() => relay.addRelay({ name: 'acct', origin: 'https://relay.example', accountUrl: '/_fp/account' })), null);
  assert.equal(relay.listRelays().find(r => r.name === 'acct').accountUrl, '/_fp/account');
  relay.removeRelay('local'); relay.removeRelay('acct');
});

test('relayContentOrigin accepts only a bare https origin', () => {
  assert.equal(relay.relayContentOrigin('https://abc.relay.example'), 'https://abc.relay.example');
  assert.equal(relay.relayContentOrigin('https://abc.relay.example/x'), null);
  assert.equal(relay.relayContentOrigin('http://abc.relay.example'), null);
  assert.equal(relay.relayContentOrigin('https://u@abc.relay.example'), null);
  assert.equal(relay.relayContentOrigin('https://abc.relay.example?x'), null);
  assert.equal(relay.relayContentOrigin(''), null);
  assert.equal(relay.relayContentOrigin(undefined), null);
});

test('removeRelay revokes and relayLinkOrigin follows the latest', () => {
  assert.equal(relay.relayLinkOrigin(), null);
  const a = relay.addRelay({ name: 'a', origin: 'https://a.relay.example' });
  relay.addRelay({ name: 'b', origin: 'https://b.relay.example' });
  assert.equal(relay.relayLinkOrigin(), 'https://b.relay.example');
  assert.equal(relay.removeRelay('b'), 1);
  assert.equal(relay.relayLinkOrigin(), 'https://a.relay.example');
  const before = relay.relaysVersion();
  assert.equal(relay.removeRelay('a'), 1);
  assert.equal(relay.relayFor(a.token), null);
  assert.equal(relay.relayLinkOrigin(), null);
  assert.equal(relay.removeRelay('a'), 0);
  assert.notEqual(relay.relaysVersion(), before);
});
