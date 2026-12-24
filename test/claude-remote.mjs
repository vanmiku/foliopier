import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { ClaudeRemoteBridge, remoteDeliveryState } from '../lib/claude-remote.mjs';
const binding = { remoteId: 'session_123456789abc', cwd: '/project' };
test('Claude Remote Control checks liveness, authenticates only to Anthropic and sends literal text once', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(
      JSON.stringify(
        url.includes('/events')
          ? opts.method === 'POST'
            ? { results: [{ sequence_num: 17 }] }
            : { data: [] }
          : {
              response_shape: {
                id: binding.remoteId,
                connection_status: 'connected',
                status: 'active',
                worker_status: 'idle',
                security_tier: 'standard',
                environment_kind: 'bridge',
              },
            }
      ),
      { status: 200 }
    );
  };
  const b = new ClaudeRemoteBridge({ credentials: () => ({ accessToken: 'private-test-token' }), fetchImpl });
  assert.equal((await b.observe('local-111', binding)).connected, true);
  await b.start('local-111', binding, {
    text: 'Only my text\n$(literal)',
    clientId: 'user-uuid',
    authorize: () => true,
  });
  assert.equal(calls.filter((x) => x.opts.method === 'POST').length, 1);
  const sent = calls.at(-1);
  assert.equal(new URL(sent.url).origin, 'https://api.anthropic.com');
  assert.equal(sent.opts.redirect, 'error');
  assert.deepEqual(JSON.parse(sent.opts.body).events[0].payload.message, {
    role: 'user',
    content: 'Only my text\n$(literal)',
  });
  assert.equal(sent.opts.headers.Authorization, 'Bearer private-test-token');
  await assert.rejects(() =>
    b.start('local-111', binding, { text: 'no', clientId: 'u2', authorize: () => false })
  );
  assert.equal(calls.filter((x) => x.opts.method === 'POST').length, 1);
});
test('Claude Remote Control refuses trusted-device sessions, offline workers, expired login and malformed IDs', async () => {
  for (const [response, status, reason] of [
    [{}, 401, 'claude_login'],
    [{}, 403, 'claude_forbidden'],
    [
      {
        response_shape: {
          id: binding.remoteId,
          connection_status: 'disconnected',
          status: 'active',
          security_tier: 'standard',
        },
      },
      200,
      'claude_offline',
    ],
    [
      {
        response_shape: {
          id: binding.remoteId,
          connection_status: 'connected',
          status: 'active',
          security_tier: 'trusted',
        },
      },
      200,
      'claude_trusted',
    ],
  ]) {
    const b = new ClaudeRemoteBridge({
      credentials: () => ({ accessToken: 'x' }),
      fetchImpl: async (url) =>
        new Response(JSON.stringify(url.includes('/events') ? { data: [] } : response), { status }),
    });
    assert.equal((await b.observe('local-111', binding)).reason, reason);
  }
  const b = new ClaudeRemoteBridge({
    credentials: () => ({ accessToken: 'x' }),
    fetchImpl: () => {
      throw Error('must not fetch');
    },
  });
  assert.equal(
    (await b.observe('local-111', { ...binding, remoteId: 'https://evil.example/' })).connected,
    false
  );
});
test('remote reply tracking follows the exact UUID and waits for a worker result, not progress text', () => {
  const d = { clientId: 'our-user', createdAt: Date.now() };
  const user = {
    sequence_num: 1,
    source: 'worker',
    payload: { type: 'user', uuid: 'our-user', message: { content: 'Hi' } },
  };
  const progress = {
    sequence_num: 2,
    source: 'worker',
    payload: { type: 'assistant', message: { content: [{ type: 'text', text: 'Working' }] } },
  };
  assert.equal(remoteDeliveryState([], d), 'waiting_receipt');
  assert.equal(remoteDeliveryState([user, progress], d), 'working');
  assert.equal(
    remoteDeliveryState(
      [
        user,
        progress,
        {
          sequence_num: 3,
          source: 'worker',
          payload: { type: 'result', subtype: 'success', is_error: false },
        },
      ],
      d
    ),
    'completed'
  );
  assert.equal(
    remoteDeliveryState(
      [
        user,
        {
          sequence_num: 2,
          source: 'worker',
          payload: { type: 'user', uuid: 'someone-else', message: { content: 'another' } },
        },
      ],
      d
    ),
    'interrupted'
  );
  assert.equal(
    remoteDeliveryState(
      [
        { ...user, source: 'client' },
        { sequence_num: 2, source: 'worker', payload: { type: 'result', subtype: 'success' } },
      ],
      d
    ),
    'completed'
  );
});

// Sanitized shape observed in Claude Desktop 4.4212.0 / Code 2.1.317.
test('native string sequences and client-only user events track the worker reply without resending', async () => {
  let posted = 0;
  const user = {
    sequence_num: '7',
    source: 'client',
    payload: { type: 'user', uuid: 'our-user', message: { content: 'probe' } },
  };
  const result = {
    sequence_num: '11',
    source: 'worker',
    payload: { type: 'result', subtype: 'success', is_error: true },
  };
  const b = new ClaudeRemoteBridge({
    credentials: () => ({ accessToken: 'test-only' }),
    fetchImpl: async (url, opts) =>
      new Response(
        JSON.stringify(
          url.includes('/events')
            ? opts.method === 'POST'
              ? (posted++, { results: [{ sequence_num: '7' }] })
              : {
                  data: [
                    result,
                    user,
                    {
                      sequence_num: '1',
                      source: 'worker',
                      payload: { type: 'assistant', is_meta: true, message: { content: 'private hook' } },
                    },
                  ],
                }
            : {
                response_shape: {
                  id: binding.remoteId,
                  connection_status: 'connected',
                  status: 'active',
                  security_tier: 'standard',
                },
              }
        )
      ),
  });
  assert.deepEqual(
    await b.start('native-111', binding, { text: 'probe', clientId: 'our-user', authorize: () => true }),
    { sequence: 7 }
  );
  const view = await b.observe('native-111', binding, true);
  assert.deepEqual(
    view.events.map((e) => e.sequence_num),
    [1, 7, 11]
  );
  assert.equal(view.events[0].payload.isMeta, true);
  const delivery = { clientId: 'our-user', createdAt: Date.now() };
  assert.equal(remoteDeliveryState(view.events, delivery), 'failed');
  assert.equal(remoteDeliveryState([view.events[1]], delivery), 'waiting_receipt');
  assert.equal(
    remoteDeliveryState(
      [
        view.events[1],
        { ...view.events[2], payload: { type: 'result', subtype: 'success', is_error: false } },
      ],
      delivery
    ),
    'completed'
  );
  assert.equal(
    remoteDeliveryState(
      [
        view.events[1],
        {
          sequence_num: 8,
          source: 'client',
          payload: { type: 'user', uuid: 'other', message: { content: 'other' } },
        },
        view.events[2],
      ],
      delivery
    ),
    'interrupted'
  );
  assert.equal(posted, 1);
});

test('busy Remote Control workers are not given an uncorrelatable message', async () => {
  let posts = 0;
  const bridge = new ClaudeRemoteBridge({
    credentials: () => ({ accessToken: 'test-only' }),
    fetchImpl: async (url, opts) => {
      if (opts.method === 'POST') posts++;
      return new Response(
        JSON.stringify(
          url.includes('/events')
            ? { data: [] }
            : {
                response_shape: {
                  id: binding.remoteId,
                  connection_status: 'connected',
                  status: 'active',
                  security_tier: 'standard',
                  worker_status: 'working',
                },
              }
        )
      );
    },
  });
  await assert.rejects(
    bridge.start('busy-111', binding, { text: 'later', clientId: 'u1', authorize: () => true }),
    (e) => e.beforeSend && e.reason === 'claude_busy'
  );
  assert.equal(posts, 0);
});

test('requests at the same moment share one sign-in, and a refused one is read again', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-claude-login-')),
    before = process.env.MYDASH_CLAUDE_HOME;
  process.env.MYDASH_CLAUDE_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.MYDASH_CLAUDE_HOME;
    else process.env.MYDASH_CLAUDE_HOME = before;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const signIn = (accessToken) =>
    fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken } }), { mode: 0o600 });
  let status = 200,
    seen = [];
  const b = new ClaudeRemoteBridge({
    fetchImpl: async (url, opts) => {
      seen.push(opts.headers.Authorization);
      return new Response('{}', { status });
    },
  });
  const ask = async (n) => {
    seen = [];
    await b.observe('local-' + n, { remoteId: 'session_12345678' + n, cwd: '/project' }).catch(() => {});
    return [...new Set(seen)];
  };
  signIn('made-up-1');
  assert.deepEqual(await Promise.all([1, 2, 3].map(ask)).then(() => [...new Set(seen)]), ['Bearer made-up-1']);
  signIn('made-up-2');
  assert.deepEqual(await ask(4), ['Bearer made-up-1']); // read less than 30 s ago
  status = 401;
  await ask(5);
  status = 200;
  assert.deepEqual(await ask(6), ['Bearer made-up-2']);
});
