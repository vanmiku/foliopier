import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const api = await import('../lib/codex-app.mjs').catch(() => ({}));
const sid = '11111111-1111-4111-8111-111111111111';
async function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ipc-'));
  fs.chmodSync(dir, 0o700);
  fs.mkdirSync(path.join(dir, 'ipc'), { mode: 0o700 });
  const socketPath = path.join(dir, 'ipc/ipc.sock'),
    calls = [],
    sockets = new Set();
  let revision = 0;
  const broadcast = () => {
    const m = {
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      version: options.version ?? 11,
      sourceClientId: 'owner',
      params: {
        hostId: 'local',
        conversationId: sid,
        change: { type: 'snapshot', revision: ++revision, conversationState: state },
      },
    };
    const b = Buffer.from(JSON.stringify(m)),
      h = Buffer.alloc(4);
    h.writeUInt32LE(b.length);
    for (const socket of sockets) socket.write(Buffer.concat([h, b]));
  };
  const state = {
    id: sid,
    cwd: dir,
    resumeState: 'resumed',
    threadRuntimeStatus: { type: 'idle' },
    requests: [],
    turns: [],
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let buf = Buffer.alloc(0);
    const send = (obj) => {
      const b = Buffer.from(JSON.stringify(obj)),
        h = Buffer.alloc(4);
      h.writeUInt32LE(b.length);
      socket.write(h.subarray(0, 2));
      socket.write(Buffer.concat([h.subarray(2), b]));
    };
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE()) {
        const n = buf.readUInt32LE(),
          m = JSON.parse(buf.subarray(4, n + 4));
        buf = buf.subarray(n + 4);
        calls.push(m);
        if (m.type === 'broadcast') {
          if (m.method === 'thread-stream-following-changed' && m.params.following)
            send({
              type: 'broadcast',
              method: 'thread-stream-state-changed',
              version: options.version ?? 11,
              sourceClientId: 'owner',
              params: {
                hostId: 'local',
                conversationId: m.params.conversationId,
                change: {
                  type: 'snapshot',
                  revision: 1,
                  conversationState: options.multi ? { ...state, id: m.params.conversationId } : state,
                },
              },
            });
          continue;
        }
        if (m.type !== 'request') continue;
        if (options.rpcError?.[m.method]) {
          send({
            type: 'response',
            requestId: m.requestId,
            resultType: 'error',
            error: options.rpcError[m.method],
          });
          continue;
        }
        if (
          (options.noOwner &&
            ['thread-owner-discovery', 'thread-follower-read-model-settings'].includes(m.method)) ||
          (options.blindDiscovery && m.method === 'thread-owner-discovery' && !m.targetClientId)
        ) {
          setTimeout(
            () =>
              send({
                type: 'response',
                requestId: m.requestId,
                resultType: 'error',
                error: 'no-client-found',
              }),
            options.ownerDelayMs || 0
          );
          continue;
        }
        const result =
          m.method === 'initialize'
            ? { clientId: 'mydash-client' }
            : m.method === 'thread-owner-discovery'
              ? { supportsUntrustedAppInput: true }
              : m.method === 'thread-follower-read-model-settings'
                ? { settings: { resumeState: 'resumed', model: 'same-model' } }
                : { result: 'new-turn' };
        if (m.method === 'thread-follower-start-turn' && options.dropSend) {
          socket.destroy();
          continue;
        }
        if (m.method === 'thread-follower-start-turn' && options.mirrorTurn) {
          const r = m.params.turnStart.request;
          result.result = 'new-turn-' + (state.turns.length + 1);
          state.turns.push({
            turnId: result.result,
            status: 'inProgress',
            turnStartedAtMs: Date.now(),
            items: [{ type: 'userMessage', clientId: r.clientUserMessageId, content: r.input }],
          });
          state.threadRuntimeStatus = { type: 'active' };
          broadcast();
        }
        const reply = () =>
          send({
            type: 'response',
            requestId: m.requestId,
            resultType: 'success',
            method: m.method,
            handledByClientId: 'owner',
            result,
          });
        if (options.settingsDelayMs && m.method === 'thread-follower-read-model-settings')
          setTimeout(reply, options.settingsDelayMs);
        else reply();
      }
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  fs.chmodSync(socketPath, 0o600);
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, socketPath, calls, state, broadcast };
}
test('native App bridge binds the actual owner and snapshots, sends literal text without overriding permissions', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  assert.equal(typeof api.CodexAppBridge, 'function', 'native App adapter must exist');
  const f = await fixture(t),
    b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 300 });
  t.after(() => b.close());
  const view = await b.observe(sid, f.dir);
  assert.equal(view.connected, true);
  assert.equal(view.state, 'idle');
  const text = 'Do not execute: $(touch /tmp/nope)\n`literal`';
  await b.start(sid, f.dir, { text, clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  const m = f.calls.find((x) => x.method === 'thread-follower-start-turn');
  assert.equal(m.version, 2);
  assert.equal(m.targetClientId, 'owner');
  assert.equal(m.params.conversationId, sid);
  assert.equal(m.params.turnStart.request.threadId, sid);
  assert.equal(m.params.turnStart.request.input[0].text, text);
  for (const key of ['model', 'approvalPolicy', 'sandboxPolicy', 'permissions', 'cwd'])
    assert.equal(key in m.params.turnStart.request, false);
  assert.equal(m.params.turnStart.context.inheritThreadSettings, true);
});

test('explicit App protocol errors are compatibility failures rather than misleading nonresponse', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  for (const error of ['request-version-mismatch', 'no-handler-for-request']) {
    const f = await fixture(t, { rpcError: { 'thread-follower-read-model-settings': error } });
    const b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 200 });
    t.after(() => b.close());
    assert.equal((await b.observe(sid, f.dir)).reason, 'app_incompatible');
    assert.equal(
      f.calls.some((x) => x.method === 'thread-follower-start-turn'),
      false
    );
  }
});

test('a private desktop socket without a listener is reported as offline', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t);
  const b = new api.CodexAppBridge({ socketPath: f.socketPath });
  b.connect = async () => {
    throw Object.assign(Error('connection refused'), { code: 'ECONNREFUSED' });
  };
  assert.deepEqual(await b.observe(sid, f.dir), { connected: false, reason: 'app_ipc_offline' });
  assert.equal(b.peek(sid, f.dir).reason, 'app_ipc_offline');
  assert.deepEqual(f.calls, []);
});

test('a read-only diagnostic identifies the failed RPC without including conversations or sending input', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const broken of [false, true]) {
    const f = await fixture(
      t,
      broken ? { rpcError: { 'thread-follower-read-model-settings': 'request-version-mismatch' } } : {}
    );
    fs.mkdirSync(path.join(f.dir, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(f.dir, 'sessions', 'rollout-2026-11-04T10-00-00-' + sid + '.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: f.dir } }) + '\n'
    );
    f.state.turns.push({
      turnId: 'private',
      status: 'completed',
      items: [{ type: 'agentMessage', text: 'DO_NOT_INCLUDE_THIS_CONVERSATION' }],
    });
    const child = spawn(
      process.execPath,
      [path.join(root, 'bin/diagnose-codex.mjs'), '--session', sid, '--app-dir', root],
      {
        env: { ...process.env, MYDASH_CODEX_HOME: f.dir, MYDASH_ANTIGRAVITY_HOME: path.join(f.dir, 'agy-config'), MYDASH_AGENT_HOMES: path.join(f.dir, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(f.dir, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(f.dir, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(f.dir, 'agy-data'), MYDASH_HOME: path.join(f.dir, 'mydash') },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    const code = await new Promise((r) => child.once('close', r));
    assert.equal(code, broken ? 1 : 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, !broken);
    assert.equal(result.readOnly, true);
    assert.equal(result.connected, !broken);
    assert.equal(stdout.includes(f.dir), false);
    assert.equal(stdout.includes('DO_NOT_INCLUDE_THIS_CONVERSATION'), false);
    assert.equal(
      f.calls.some((x) => x.method === 'thread-follower-start-turn'),
      false
    );
    if (broken)
      assert.ok(
        result.rpc.some(
          (x) => x.method === 'thread-follower-read-model-settings' && x.code === 'request-version-mismatch'
        )
      );
  }
});
test('wrong project, insecure socket and unsupported stream protocol never permit sending', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  assert.equal(typeof api.CodexAppBridge, 'function', 'native App adapter must exist');
  const f = await fixture(t),
    b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 150 });
  t.after(() => b.close());
  assert.equal((await b.observe(sid, os.homedir())).connected, false);
  await assert.rejects(b.start(sid, os.homedir(), { text: 'no', clientId: 'a' }));
  assert.equal(
    f.calls.some((x) => x.method === 'thread-follower-start-turn'),
    false
  );
  fs.chmodSync(f.socketPath, 0o666);
  b.close();
  assert.equal((await b.observe(sid, f.dir)).connected, false);
  const g = await fixture(t, { version: 99 }),
    c = new api.CodexAppBridge({ socketPath: g.socketPath, timeoutMs: 150 });
  t.after(() => c.close());
  assert.equal((await c.observe(sid, g.dir)).connected, false);
});
test('App history supports paginated turns, preserves markdown and never exposes tools or reasoning', () => {
  assert.equal(typeof api.appView, 'function', 'App view projection must exist');
  const turn = {
    turnId: 't1',
    status: 'inProgress',
    turnStartedAtMs: 12345,
    items: [
      { type: 'userMessage', clientId: 'c', content: [{ type: 'text', text: 'Question' }] },
      { type: 'reasoning', content: 'private' },
      { type: 'commandExecution', aggregatedOutput: 'secret' },
      { type: 'agentMessage', id: 'a', text: '**Working**', phase: 'commentary' },
    ],
  };
  const state = {
    cwd: '/p',
    resumeState: 'resumed',
    threadRuntimeStatus: { type: 'active' },
    requests: [],
    turnHistory: { history: { entitiesByKey: { t: turn } } },
  };
  const view = api.appView(state);
  assert.equal(view.state, 'busy');
  assert.equal(view.turns[0].status, 'inProgress');
  assert.deepEqual(
    view.messages.map((x) => x.text),
    ['Question', '**Working**']
  );
  assert.equal(JSON.stringify(view).includes('private'), false);
  assert.equal(JSON.stringify(view).includes('secret'), false);
  turn.status = 'completed';
  turn.items.push({ type: 'agentMessage', text: 'Done', phase: 'final_answer' });
  state.threadRuntimeStatus = { type: 'idle' };
  assert.equal(api.appView(state).turns[0].status, 'completed');
  assert.equal(api.appView({ ...state, requests: [{ type: 'approval' }] }).state, 'needs_input');
});
test('stream patches reject unsafe paths and missing revisions instead of guessing completion', () => {
  assert.equal(typeof api.applyAppChange, 'function', 'validated stream patch handling must exist');
  const snapshot = { revision: 1, state: { turns: [{ status: 'inProgress' }] } };
  const next = api.applyAppChange(snapshot, {
    type: 'patches',
    baseRevision: 1,
    revision: 2,
    patches: [{ op: 'replace', path: ['turns', 0, 'status'], value: 'completed' }],
  });
  assert.equal(next.state.turns[0].status, 'completed');
  assert.throws(() =>
    api.applyAppChange(next, { type: 'patches', baseRevision: 1, revision: 3, patches: [] })
  );
  assert.throws(() =>
    api.applyAppChange(next, {
      type: 'patches',
      baseRevision: 2,
      revision: 3,
      patches: [{ op: 'add', path: ['__proto__', 'polluted'], value: true }],
    })
  );
  assert.equal({}.polluted, undefined);
});

test('durable App queue waits for idle, deduplicates retries and waits for the final turn status', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs').catch(() => ({}));
  assert.equal(typeof AppDeliveryQueue, 'function', 'durable delivery queue must exist');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const views = { connected: true, state: 'busy', turns: [] };
  let sends = 0;
  const bridge = {
    observe: async () => views,
    start: async (id, cwd, msg) => {
      sends++;
      views.turns.push({
        id: 'reply-turn',
        status: 'inProgress',
        inputs: [{ text: msg.text, clientId: msg.clientId }],
        answer: '',
      });
      return { turnId: 'reply-turn' };
    },
  };
  const queue = new AppDeliveryQueue({ dir, bridge, enabled: () => true, resolve: () => ({ cwd: dir }) });
  const nonce = 'aaaaaaaaaaaaaaaa';
  const first = queue.enqueue(sid, { text: 'Question', nonce });
  assert.equal(first.state, 'queued');
  queue.enqueue(sid, { text: 'Question', nonce });
  assert.throws(() => queue.enqueue(sid, { text: 'Different', nonce }));
  await queue.tick();
  assert.equal(sends, 0);
  views.state = 'idle';
  await queue.tick();
  assert.equal(sends, 1);
  assert.equal(queue.list(sid)[0].state, 'working');
  views.turns[0].answer = 'An intermediate sentence';
  await queue.tick();
  assert.equal(queue.list(sid)[0].state, 'working');
  views.turns[0].status = 'completed';
  await queue.tick();
  assert.equal(queue.list(sid)[0].state, 'completed');
  const restarted = new AppDeliveryQueue({ dir, bridge, enabled: () => true, resolve: () => ({ cwd: dir }) });
  restarted.enqueue(sid, { text: 'Question', nonce });
  await restarted.tick();
  assert.equal(sends, 1);
});
test('a pinned queue entry leaves only through the App, and only while the session still matches', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let sends = 0,
    project = 'demo';
  const bridge = {
    observe: async () => ({ connected: false, state: 'idle', turns: [] }),
    start: async (id, cwd, msg) => {
      // as the real bridge: the caller's last check comes right before the turn is asked for
      if (!msg.authorize()) throw Error('app-not-idle');
      sends++;
      return { turnId: 'pinned-turn' };
    },
  };
  const admit = (row) => row.expect.project === project;
  const opts = { dir, bridge, enabled: () => true, resolve: () => ({ cwd: dir }), admit };
  const queue = new AppDeliveryQueue(opts);
  const expect = { agent: 'codex', project: 'demo', transport: 'codex-app' };
  queue.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111', expect });
  queue.enqueue(sid, { text: 'Loose question', nonce: 'loose-nonce-11111' });
  assert.deepEqual(queue.entry(sid, 'pinned-nonce-1111').expect, expect);
  assert.equal(queue.entry(sid, 'loose-nonce-11111').expect, undefined);
  assert.equal(queue.entry(sid, 'unknown-nonce-111'), null);
  assert.equal(queue.entry(sid, ['pinned-nonce-1111']), null, 'a nonce that is not a string is nothing');
  // replays: the same pin, or none, is answered; a pin the entry was not stored under is refused, from memory and from disk
  const restarted = new AppDeliveryQueue(opts);
  for (const q of [queue, restarted]) {
    assert.equal(q.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111', expect }).nonce, 'pinned-nonce-1111');
    assert.equal(q.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111' }).nonce, 'pinned-nonce-1111');
    assert.throws(() => q.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111', expect: { ...expect, project: 'other' } }), /replay-mismatch/);
    assert.throws(() => q.enqueue(sid, { text: 'Loose question', nonce: 'loose-nonce-11111', expect }), /replay-mismatch/);
  }
  assert.deepEqual(restarted.entry(sid, 'pinned-nonce-1111').expect, expect, 'the pin survives a restart');
  assert.throws(() => queue.enqueue(sid, { text: 'Array nonce', nonce: ['array-nonce-11111'] }), /invalid-message/);
  // the App comes back, but the session now belongs to another project: refused before the claim, nothing sent, said so
  project = 'elsewhere';
  bridge.observe = async () => ({ connected: true, state: 'idle', turns: [] });
  await queue.tick();
  assert.equal(sends, 0);
  let pinned = queue.list(sid).find((x) => x.nonce === 'pinned-nonce-1111');
  assert.deepEqual([pinned.state, pinned.error], ['failed', 'expect-mismatch']);
  // a pinned replay of it now is not answered as sent or queued (unpinned, the row is shown as before)
  assert.throws(() => queue.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111', expect }), /replay-unsent/);
  assert.equal(queue.enqueue(sid, { text: 'Pinned question', nonce: 'pinned-nonce-1111' }).state, 'failed');
  // the entry without a pin is unaffected
  await queue.tick();
  assert.equal(sends, 1);
  assert.equal(queue.list(sid).find((x) => x.nonce === 'loose-nonce-11111').state, 'working');
  // a pin that still holds at the claim but not at the App's last check: refused there, not sent, an explicit expect-mismatch
  const late = new AppDeliveryQueue({ ...opts, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-')) });
  t.after(() => fs.rmSync(late.dir, { recursive: true, force: true }));
  project = 'demo';
  let asked = 0;
  late.admit = (row) => ++asked === 1 && row.expect.project === project;
  late.enqueue(sid, { text: 'Late question', nonce: 'late-nonce-111111', expect });
  await late.tick();
  assert.equal(sends, 1);
  pinned = late.list(sid)[0];
  assert.deepEqual([pinned.state, pinned.error], ['failed', 'expect-mismatch']);
});
test('a pinned steer that stops matching at the App\'s last check is refused and leaves no reservation', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let sends = 0,
    holds = false;
  const bridge = {
    observe: async () => ({ connected: true, state: 'busy', turns: [] }),
    start: async (id, cwd, msg) => {
      if (!msg.authorize()) throw Error('app-not-idle');
      sends++;
      return { turnId: 'steered-turn' };
    },
  };
  const queue = new AppDeliveryQueue({ dir, bridge, enabled: () => true, resolve: () => ({ cwd: dir }), admit: () => holds });
  const expect = { agent: 'codex', project: 'demo', transport: 'codex-app' };
  const input = { text: 'Steer this', nonce: 'steer-nonce-11111', expectedTurnId: '22222222-2222-4222-8222-222222222222', expect };
  await assert.rejects(queue.steer(sid, dir, input), /expect-mismatch/);
  assert.equal(sends, 0);
  assert.equal(queue.entry(sid, 'steer-nonce-11111'), null, 'the tentative reservation is gone');
  assert.equal(fs.existsSync(path.join(dir, sid, 'steer-nonce-11111.json')), false);
  holds = true;
  assert.equal((await queue.steer(sid, dir, input)).state, 'working', 'the same nonce can be sent once the pin holds');
  assert.equal(sends, 1);
});
test('a pinned replay of a steer still being handed over is told so, never answered as sent; a refused steer leaves nothing behind', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let release,
    cwd = dir,
    sends = 0;
  const gate = new Promise((r) => (release = r));
  const bridge = {
    observe: async () => ({ connected: true, state: 'busy', turns: [] }),
    start: async (id, folder, msg) => {
      await gate;
      if (!msg.authorize()) throw Error('app-not-idle');
      sends++;
      return { turnId: 'steered-turn' };
    },
  };
  const queue = new AppDeliveryQueue({ dir, bridge, enabled: () => true, resolve: () => ({ cwd }), admit: () => true });
  const expect = { agent: 'codex', project: 'demo', transport: 'codex-app' };
  const input = { text: 'Steer once', nonce: 'steer-flight-1111', expectedTurnId: '22222222-2222-4222-8222-222222222222', expect };
  // another process's queue, started before this steer: it knows the entry only from its file
  const other = new AppDeliveryQueue({ dir, bridge, enabled: () => true, resolve: () => ({ cwd }) });
  const first = queue.steer(sid, dir, input);
  // the same pinned steer while the first is still with the App: refused as in flight, from memory and from the saved file
  await assert.rejects(queue.steer(sid, dir, input), /in-flight/);
  await assert.rejects(other.steer(sid, dir, input), /in-flight/);
  // the first one then meets another folder at the App's last check: nothing sent, the reservation is gone, said so
  cwd = path.join(dir, 'elsewhere');
  release();
  await assert.rejects(first, /steer-refused/);
  assert.equal(sends, 0);
  assert.equal(queue.entry(sid, 'steer-flight-1111'), null);
  assert.equal(fs.existsSync(path.join(dir, sid, 'steer-flight-1111.json')), false);
  // back in its folder, the same nonce goes through, once, and a pinned replay of the finished steer is answered
  cwd = dir;
  assert.equal((await queue.steer(sid, dir, input)).state, 'working');
  assert.equal((await queue.steer(sid, dir, input)).state, 'working');
  assert.equal(sends, 1);
});
test('receipts look an App entry up directly: an old one is still found, another spelling of its name is not', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const queue = new AppDeliveryQueue({ dir, bridge: { observe: async () => ({}) }, enabled: () => true, resolve: () => ({ cwd: dir }) });
  const nonces = Array.from({ length: 25 }, (_, i) => 'history-nonce-' + String(i).padStart(4, '0'));
  for (const nonce of nonces) {
    queue.enqueue(sid, { text: 'Old question ' + nonce, nonce });
    queue.cancel(sid, nonce);
  }
  assert.equal(queue.list(sid).some((x) => x.nonce === nonces[0]), false, 'the recent list no longer shows the oldest');
  const restarted = new AppDeliveryQueue({ dir, bridge: { observe: async () => ({}) }, enabled: () => true, resolve: () => ({ cwd: dir }) });
  for (const q of [queue, restarted]) assert.equal(q.get(sid, nonces[0])?.text, 'Old question ' + nonces[0]);
  // a case-insensitive disk opens history-nonce-0000.json for HISTORY-NONCE-0000: not this entry
  assert.equal(restarted.get(sid, nonces[0].toUpperCase()), null);
  // a file that cannot be read counts as taken, and is never shown
  fs.writeFileSync(path.join(dir, sid, 'garbled-nonce-1111.json'), '{ not json');
  assert.equal(restarted.entry(sid, 'garbled-nonce-1111'), 'unreadable');
  assert.equal(restarted.get(sid, 'garbled-nonce-1111'), null);
});
test('queue cancellation, flag revocation and uncertain delivery never silently send or retry', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs').catch(() => ({}));
  assert.equal(typeof AppDeliveryQueue, 'function', 'durable delivery queue must exist');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let enabled = true,
    sends = 0;
  const bridge = {
    observe: async () => ({ connected: true, state: 'idle', turns: [] }),
    start: async () => {
      sends++;
      const e = Error('lost');
      e.uncertain = true;
      throw e;
    },
  };
  const opts = { dir, bridge, enabled: () => enabled, resolve: () => ({ cwd: dir }) };
  const queue = new AppDeliveryQueue(opts);
  queue.enqueue(sid, { text: 'Cancel', nonce: 'aaaaaaaaaaaaaaaa' });
  assert.equal(queue.cancel(sid, 'aaaaaaaaaaaaaaaa'), true);
  await queue.tick();
  assert.equal(sends, 0);
  queue.enqueue(sid, { text: 'Pause', nonce: 'bbbbbbbbbbbbbbbb' });
  enabled = false;
  await queue.tick();
  assert.equal(sends, 0);
  enabled = true;
  await queue.tick();
  assert.equal(sends, 1);
  assert.equal(queue.list(sid).find((x) => x.nonce === 'bbbbbbbbbbbbbbbb').state, 'uncertain');
  const restarted = new AppDeliveryQueue(opts);
  await restarted.tick();
  assert.equal(sends, 1);
  assert.equal(restarted.cancel(sid, 'bbbbbbbbbbbbbbbb'), false);
  assert.equal(restarted.cancel(sid, 'bbbbbbbbbbbbbbbb', true), true);
  assert.equal(restarted.list(sid).find((x) => x.nonce === 'bbbbbbbbbbbbbbbb').state, 'stopped');
  await restarted.tick();
  assert.equal(sends, 1);
});

test('delivered Codex messages follow no-input retries after a processing error, including persisted failures', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-retry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let sends = 0,
    client;
  const view = { connected: true, state: 'idle', turns: [] };
  const bridge = {
    observe: async () => view,
    start: async (id, cwd, msg) => {
      sends++;
      client = msg.clientId;
      return { turnId: 'original-turn' };
    },
  };
  const opts = { dir, bridge, enabled: () => true, resolve: () => ({ cwd: dir }) };
  const q = new AppDeliveryQueue(opts),
    nonce = 'retry-message-111';
  q.enqueue(sid, { text: 'Continue working', nonce });
  await q.tick();
  view.turns = [
    {
      id: 'original-turn',
      status: 'failed',
      error: true,
      startedAt: Date.now(),
      inputs: [{ text: 'Continue working', clientId: client }],
    },
  ];
  await q.tick();
  assert.equal(q.list(sid)[0].state, 'processing_failed');
  // Simulate an old release having frozen the processing error as delivery failure.
  const file = path.join(dir, sid, nonce + '.json'),
    saved = JSON.parse(fs.readFileSync(file));
  saved.state = 'failed';
  saved.error = 'app-turn-failed';
  fs.writeFileSync(file, JSON.stringify(saved));
  const restarted = new AppDeliveryQueue(opts);
  view.state = 'busy';
  view.turns.push(
    { id: 'retry-1', status: 'failed', error: true, startedAt: Date.now() + 1, inputs: [] },
    { id: 'retry-2', status: 'inProgress', error: false, startedAt: Date.now() + 2, inputs: [] }
  );
  await restarted.tick();
  assert.equal(restarted.list(sid)[0].state, 'working');
  assert.equal(restarted.list(sid)[0].turnId, 'retry-2');
  assert.equal(restarted.list(sid)[0].error, null);
  await restarted.tick();
  assert.equal(restarted.list(sid)[0].state, 'working');
  view.turns.at(-1).status = 'interrupted';
  await restarted.tick();
  assert.equal(restarted.list(sid)[0].state, 'interrupted');
  view.turns.push({
    id: 'retry-3',
    status: 'inProgress',
    error: false,
    startedAt: Date.now() + 3,
    inputs: [],
  });
  await restarted.tick();
  assert.equal(restarted.list(sid)[0].state, 'working');
  view.turns.at(-1).status = 'completed';
  view.state = 'idle';
  await restarted.tick();
  assert.equal(restarted.list(sid)[0].state, 'completed');
  assert.equal(restarted.list(sid)[0].delivered, true);
  assert.equal(sends, 1);
});

test('a processing failure does not block the next queued message or attach to another user turn', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-boundary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let client,
    sends = 0;
  const view = { connected: true, state: 'idle', turns: [] };
  const q = new AppDeliveryQueue({
    dir,
    enabled: () => true,
    resolve: () => ({ cwd: dir }),
    bridge: {
      observe: async () => view,
      start: async (id, cwd, msg) => {
        sends++;
        client = msg.clientId;
        return { turnId: 'sent-' + sends };
      },
    },
  });
  q.enqueue(sid, { text: 'First question', nonce: 'first-message-111' });
  await q.tick();
  view.turns = [
    {
      id: 'sent-1',
      status: 'failed',
      error: true,
      startedAt: Date.now(),
      inputs: [{ text: 'First question', clientId: client }],
    },
    {
      id: 'other-user',
      status: 'completed',
      startedAt: Date.now() + 1,
      inputs: [{ text: 'A different task', clientId: 'other-user' }],
    },
    { id: 'unrelated-continuation', status: 'inProgress', startedAt: Date.now() + 2, inputs: [] },
  ];
  view.state = 'busy';
  await q.tick();
  assert.equal(q.list(sid)[0].state, 'processing_failed');
  view.state = 'idle';
  q.enqueue(sid, { text: 'Second question', nonce: 'second-message-222' });
  await q.tick();
  assert.equal(sends, 2);
});

test('a stale acknowledged turn ID cannot override a different client message identity', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-app-stale-id-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const view = {
    connected: true,
    state: 'idle',
    turns: [
      {
        id: 'old-turn',
        status: 'completed',
        startedAt: Date.now(),
        inputs: [{ clientId: 'another-client', text: 'Continue' }],
      },
    ],
  };
  let sends = 0;
  const q = new AppDeliveryQueue({
    dir,
    enabled: () => true,
    resolve: () => ({ cwd: dir }),
    bridge: {
      observe: async () => view,
      start: async () => {
        sends++;
        return { turnId: 'old-turn' };
      },
    },
  });
  q.enqueue(sid, { text: 'Continue', nonce: 'stale-ack-message-111' });
  await q.tick();
  await q.tick();
  assert.notEqual(q.list(sid)[0].state, 'completed');
  assert.equal(sends, 1);
});

test('HTTP send travels through the native socket and exposes completion only for its own turn', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { mirrorTurn: true, settingsDelayMs: 1500 });
  const appHome = path.join(f.dir, 'mydash'),
    registry = path.join(appHome, 'state/agents'),
    sessions = path.join(f.dir, 'sessions');
  fs.mkdirSync(registry, { recursive: true });
  fs.mkdirSync(sessions);
  const transcript = path.join(sessions, 'rollout-' + sid + '.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'session_meta', payload: { cwd: f.dir } }) + '\n');
  fs.writeFileSync(
    path.join(registry, sid + '.json'),
    JSON.stringify({ agent: 'codex', state: 'idle', at: new Date().toISOString(), transcript, cwd: f.dir })
  );
  async function freePort() {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const p = s.address().port;
    await new Promise((r) => s.close(r));
    return p;
  }
  const port = await freePort(),
    contentPort = await freePort(),
    base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(
    path.join(appHome, 'config.json'),
    JSON.stringify({
      port,
      contentPort,
      baseUrl: base,
      lang: 'en',
      access: 'local',
      terminalSessions: { enabled: true, send: true },
      update: { mode: 'off' },
    })
  );
  const { spawn } = await import('node:child_process');
  const launch = () =>
    spawn(process.execPath, ['server.mjs'], {
      cwd: path.resolve(new URL('..', import.meta.url).pathname),
      env: {
        ...process.env,
        MYDASH_HOME: appHome,
        MYDASH_CODEX_HOME: f.dir,
        MYDASH_CLAUDE_HOME: path.join(f.dir, 'claude'),
        MYDASH_CLAUDE_PROJECTS: path.join(f.dir, 'claude', 'projects'),
        MYDASH_ANTIGRAVITY_HOME: path.join(f.dir, 'agy-config'), MYDASH_AGENT_HOMES: path.join(f.dir, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(f.dir, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(f.dir, 'workbuddy-ai'),
        MYDASH_ANTIGRAVITY_DATA: path.join(f.dir, 'agy-data'),
        MYDASH_PORT: String(port),
        MYDASH_CONTENT_PORT: String(contentPort),
      },
      stdio: 'ignore',
    });
  let child = launch();
  t.after(async () => {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  });
  async function until(fn) {
    for (let i = 0; i < 100; i++) {
      try {
        const value = await fn();
        if (value) return value;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error('condition timeout');
  }
  await until(async () => (await fetch(base + '/healthz')).ok);
  const get = async (query = '') => (await fetch(base + '/api/sessions/' + sid + query)).json();
  const post = async (route, body) => {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'X-Mydash': '1', 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(body),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const historyAt = Date.now();
  const initial = await get();
  assert.ok(Date.now() - historyAt < 1200, 'saved history must not wait for App owner discovery');
  assert.equal(initial.session.canSend, false);
  await until(async () => (await get()).session.canSend);
  const project = path.basename(f.dir),
    item = path.join(appHome, 'data', project, 'article');
  fs.mkdirSync(item, { recursive: true });
  fs.writeFileSync(
    path.join(item, 'meta.json'),
    JSON.stringify({
      project,
      slug: 'article',
      versions: [
        {
          v: 1,
          title: 'Article title',
          main: 'REPORT.md',
          cwd: f.dir,
          time: new Date().toISOString(),
          files: [{ path: 'REPORT.md', kind: 'md' }],
        },
      ],
    })
  );
  const body = {
    id: sid,
    text: '**Explain** the article',
    nonce: 'http-native-1111',
    quote: '',
    article: { id: project + '/article', v: 1, file: 'REPORT.md' },
  };
  assert.equal(
    (await post('/api/sessions/connect', { id: sid, article: { ...body.article, file: 'wrong.md' } })).status,
    409
  );
  if (process.platform === 'darwin') {
    assert.equal((await post('/api/sessions/connect', { id: sid, article: body.article })).status, 202);
    assert.equal(f.calls.filter((x) => x.method === 'thread-follower-start-turn').length, 0);
  }
  assert.equal((await post('/api/sessions/send', body)).status, 202);
  assert.equal((await post('/api/sessions/send', body)).status, 202);
  await until(async () => (await get()).session.deliveries[0]?.state === 'working');
  assert.equal(f.calls.filter((x) => x.method === 'thread-follower-start-turn').length, 1);
  assert.ok((await get()).html.includes('Explain'));
  assert.equal(
    (await get()).session.at,
    new Date(f.state.turns[0].turnStartedAtMs).toISOString(),
    'live App activity outranks stale transcript timestamps'
  );
  assert.equal(
    f.calls.find((x) => x.method === 'thread-follower-start-turn').params.turnStart.request.input[0].text,
    body.text
  );
  f.state.turns[0].items.push({ type: 'agentMessage', text: 'Intermediate progress', phase: 'commentary' });
  f.broadcast();
  assert.equal((await get()).session.deliveries[0].state, 'working');
  f.state.turns[0].items.push({ type: 'agentMessage', text: '**Final reply**', phase: 'final_answer' });
  f.state.turns[0].status = 'completed';
  f.state.threadRuntimeStatus = { type: 'idle' };
  f.broadcast();
  await until(async () => (await get()).session.deliveries[0].state === 'completed');
  assert.ok((await get()).html.includes('<strong>Final reply</strong>'));
  const compact = await get('?view=status');
  assert.equal(compact.html, undefined);
  assert.equal(compact.session.messages, undefined);
  assert.equal(compact.session.deliveries, undefined);
  const exactReceipt = await get('?view=receipt&nonce=' + body.nonce);
  assert.equal(exactReceipt.html, undefined);
  assert.deepEqual(exactReceipt.session.deliveries.map((item) => item.nonce), [body.nonce]);
  assert(exactReceipt.session.messages.some((item) => item.text === '**Final reply**'));
  assert.equal((await get()).session.cloudApi, 1);
  assert.equal(compact.session.cloudApi, 1);
  assert.equal(exactReceipt.session.cloudApi, 1);
  // pinned sends: a malformed pin is refused; a pin naming another channel sends nothing and records nothing
  const pin = { agent: 'codex', project: compact.session.project, transport: 'codex-app' };
  for (const expect of [null, 'codex', { agent: 'codex' }, { ...pin, transport: '' }, { ...pin, project: 'x'.repeat(201) }, { ...pin, extra: 'x' }])
    assert.equal((await post('/api/sessions/send', { id: sid, text: 'Malformed pin', nonce: 'http-expect-bad1', expect })).status, 400, JSON.stringify(expect));
  for (const expect of [{ ...pin, transport: 'tmux' }, { ...pin, agent: 'claude' }, { ...pin, project: 'another-project' }]) {
    const refused = await post('/api/sessions/send', { id: sid, text: 'Pinned elsewhere', nonce: 'http-expect-wrong', expect });
    assert.equal(refused.status, 409, JSON.stringify(expect));
    assert.equal(refused.code, 'expect_mismatch');
    assert.equal(refused.ok, false);
    assert.match(refused.error, /Nothing was sent/);
  }
  assert.equal(f.calls.filter((x) => x.method === 'thread-follower-start-turn').length, 1);
  assert.equal((await get()).session.deliveries.some((item) => item.nonce === 'http-expect-wrong'), false);

  f.state.threadRuntimeStatus = { type: 'active' };
  f.broadcast();
  const pinnedSend = await post('/api/sessions/send', { id: sid, text: 'Do not dispatch', nonce: 'http-cancel-1111', expect: pin });
  assert.equal(pinnedSend.status, 202);
  assert.equal(pinnedSend.expected, true);
  assert.equal(pinnedSend.transport, 'codex-app');
  assert.equal((await post('/api/sessions/cancel', { id: sid, nonce: ['http-cancel-1111'] })).ok, false, 'an array nonce is not coerced');
  assert.equal((await post('/api/sessions/cancel', { id: sid, nonce: 'http-cancel-1111' })).ok, true);
  assert.equal((await get()).session.deliveries.at(-1).state, 'cancelled');
  assert.equal(f.calls.filter((x) => x.method === 'thread-follower-start-turn').length, 1);
  await post('/api/sessions/send', { id: sid, text: 'Survive service restart', nonce: 'http-restart-111' });
  await new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill();
  });
  f.state.threadRuntimeStatus = { type: 'idle' };
  child = launch();
  await until(async () => f.calls.filter((x) => x.method === 'thread-follower-start-turn').length === 2);
  assert.equal((await get()).session.deliveries.at(-1).text, 'Survive service restart');
  f.state.turns.at(-1).status = 'completed';
  f.state.threadRuntimeStatus = { type: 'idle' };
  f.broadcast();
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZfoAAAAASUVORK5CYII=';
  const largePng =
    'data:image/png;base64,' +
    Buffer.concat([Buffer.from(png.split(',')[1], 'base64'), Buffer.alloc(900 * 1024)]).toString('base64');
  const upload = await post('/api/sessions/images', { id: sid, name: 'screen.png', data: largePng });
  assert.equal(upload.status, 200);
  assert.equal('path' in upload.image, false);
  assert.equal((await fetch(base + upload.image.url)).status, 200);
  const imageBody = { ...body, text: '', images: [upload.image.id], nonce: 'http-images-1111' };
  assert.equal((await post('/api/sessions/send', imageBody)).status, 202);
  const cleaned = await post('/api/session-image-storage', { action: 'clean', includeCompleted: true });
  assert.equal(
    cleaned.removed,
    0,
    'queued or active images cannot be cleaned even with completed cleanup enabled'
  );
  assert.equal((await fetch(base + upload.image.url)).status, 200);
  assert.equal((await post('/api/sessions/send', imageBody)).status, 202);
  await until(async () => f.calls.filter((x) => x.method === 'thread-follower-start-turn').length === 3);
  const imageInput = f.calls.filter((x) => x.method === 'thread-follower-start-turn').at(-1).params.turnStart
    .request.input;
  assert.equal(imageInput.length, 1);
  assert.equal(imageInput[0].type, 'localImage');
  assert.equal(fs.existsSync(imageInput[0].path), true);
  assert.equal(
    (await post('/api/sessions/send', { ...imageBody, nonce: 'bad-image-11111', images: ['../../config'] }))
      .status,
    400
  );
});

test('an older version of an article sends to that version’s own publishing session, not to the latest version’s', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { mirrorTurn: true });
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ipc-other-')),
    otherSid = '22222222-2222-4222-8222-222222222222';
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  const appHome = path.join(f.dir, 'mydash'),
    registry = path.join(appHome, 'state/agents'),
    sessions = path.join(f.dir, 'sessions');
  fs.mkdirSync(registry, { recursive: true });
  fs.mkdirSync(sessions);
  // v1 was published by the live Codex session (folder f.dir); v2 by another session in another folder
  for (const [id, cwd] of [[sid, f.dir], [otherSid, other]]) {
    const transcript = path.join(sessions, 'rollout-' + id + '.jsonl');
    fs.writeFileSync(transcript, JSON.stringify({ type: 'session_meta', payload: { cwd } }) + '\n');
    fs.writeFileSync(
      path.join(registry, id + '.json'),
      JSON.stringify({ agent: 'codex', state: 'idle', at: new Date().toISOString(), transcript, cwd })
    );
  }
  async function freePort() {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const p = s.address().port;
    await new Promise((r) => s.close(r));
    return p;
  }
  const port = await freePort(),
    contentPort = await freePort(),
    base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(
    path.join(appHome, 'config.json'),
    JSON.stringify({ port, contentPort, baseUrl: base, lang: 'en', access: 'local', terminalSessions: { enabled: true, send: true }, update: { mode: 'off' } })
  );
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: path.resolve(new URL('..', import.meta.url).pathname),
    env: { ...process.env, MYDASH_HOME: appHome, MYDASH_CODEX_HOME: f.dir, MYDASH_ANTIGRAVITY_HOME: path.join(f.dir, 'agy-config'), MYDASH_AGENT_HOMES: path.join(f.dir, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(f.dir, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(f.dir, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(f.dir, 'agy-data'), MYDASH_PORT: String(port), MYDASH_CONTENT_PORT: String(contentPort) },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    await new Promise((r) => child.once('exit', r));
  });
  async function until(fn) {
    for (let i = 0; i < 100; i++) {
      try {
        const value = await fn();
        if (value) return value;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error('condition timeout');
  }
  await until(async () => (await fetch(base + '/healthz')).ok);
  const post = async (route, body) => {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'X-Mydash': '1', 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(body),
    });
    return { status: response.status, ...(await response.json()) };
  };
  await until(async () => (await (await fetch(base + '/api/sessions/' + sid)).json()).session.canSend);
  const project = path.basename(f.dir),
    item = path.join(appHome, 'data', project, 'article');
  fs.mkdirSync(item, { recursive: true });
  const version = (v, cwd, session) => ({
    v, title: 'Article title', main: 'REPORT.md', cwd, session, time: new Date().toISOString(), files: [{ path: 'REPORT.md', kind: 'md' }],
  });
  fs.writeFileSync(
    path.join(item, 'meta.json'),
    JSON.stringify({ project, slug: 'article', versions: [version(1, f.dir, sid), version(2, other, otherSid)] })
  );
  const article = (v) => ({ id: project + '/article', v, file: 'REPORT.md' });
  const notMember = 'The selected session does not belong to this document’s project.';
  const turns = () => f.calls.filter((x) => x.method === 'thread-follower-start-turn');
  // the page of v1 lists v1's publisher, the page of v2 lists v2's
  const listed = async (v) => (await (await fetch(base + '/api/article-sessions?id=' + project + '/article&v=' + v)).json()).sessions.map((x) => x.id);
  assert.ok((await listed(1)).includes(sid) && !(await listed(1)).includes(otherSid));
  assert.ok((await listed(2)).includes(otherSid) && !(await listed(2)).includes(sid));
  // v2's session is not v1's, and v1's session is not v2's: nothing reaches the fake App
  const wrong = await post('/api/sessions/send', { id: otherSid, text: 'Wrong session', nonce: 'route-wrong-1111', quote: '', article: article(1) });
  assert.deepEqual([wrong.status, wrong.error], [409, notMember]);
  const stale = await post('/api/sessions/send', { id: sid, text: 'Wrong version', nonce: 'route-stale-1111', quote: '', article: article(2) });
  assert.deepEqual([stale.status, stale.error], [409, notMember]);
  assert.equal(turns().length, 0);
  // the old version's publisher accepts the message from the old version's page, and the turn lands in that session
  const ok = await post('/api/sessions/send', { id: sid, text: 'Question about v1', nonce: 'route-right-1111', quote: '', article: article(1) });
  assert.equal(ok.status, 202);
  await until(async () => turns().length === 1);
  assert.equal(turns()[0].params.conversationId, sid);
  assert.equal(turns()[0].params.turnStart.request.input[0].text, 'Question about v1');
});

test('native image-only messages use structured localImage inputs, not filenames in text', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 300 });
  t.after(() => b.close());
  const image = path.join(f.dir, 'image.png');
  fs.writeFileSync(image, 'fixture');
  await b.observe(sid, f.dir);
  await b.start(sid, f.dir, {
    text: '',
    images: [{ path: image }],
    clientId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  const m = f.calls.find((x) => x.method === 'thread-follower-start-turn');
  assert.deepEqual(m.params.turnStart.request.input, [{ type: 'localImage', path: image }]);
});

test('four recently viewed App conversations stay connected instead of silently evicting the first', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { multi: true }),
    b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 300 });
  t.after(() => b.close());
  const ids = [1, 2, 3, 4].map((n) => String(n).repeat(8) + '-1111-4111-8111-111111111111');
  for (const id of ids) assert.equal((await b.observe(id, f.dir)).connected, true);
  for (const id of ids)
    assert.equal(
      b.peek(id, f.dir).connected,
      true,
      'a fourth project must not turn another active project view-only'
    );
});
test('connection failures distinguish an unopened conversation from a project mismatch', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { noOwner: true }),
    b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 150 });
  t.after(() => b.close());
  assert.equal((await b.observe(sid, f.dir)).reason, 'app_not_open');
  const g = await fixture(t),
    c = new api.CodexAppBridge({ socketPath: g.socketPath, timeoutMs: 150 });
  t.after(() => c.close());
  assert.equal((await c.observe(sid, os.homedir())).reason, 'app_mismatch');
});

test('queue restart restores unfinished tasks beyond history limits and across all sessions', async (t) => {
  const { AppDeliveryQueue } = await import('../lib/app-delivery.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-queue-restore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { dir, bridge: {}, enabled: () => true, resolve: () => null };
  const queue = new AppDeliveryQueue(options);
  let last;
  for (let i = 0; i < 101; i++) {
    last = '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
    queue.enqueue(last, { text: 'Queued task', nonce: 'restart-boundary-111' });
    if (i < 100) queue.cancel(last, 'restart-boundary-111');
  }
  for (let i = 0; i < 55; i++) {
    const nonce = 'history-message-' + String(i).padStart(3, '0');
    queue.enqueue(last, { text: 'History', nonce });
    queue.cancel(last, nonce);
  }
  const restored = new AppDeliveryQueue(options);
  assert.equal(restored.list(last).find((x) => x.nonce === 'restart-boundary-111')?.state, 'queued');
});

test('long App conversations above 32 MiB connect without exposing tool output', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t);
  f.state.turns = [
    {
      turnId: 'long-turn',
      status: 'completed',
      turnStartedAtMs: Date.now(),
      items: [
        { type: 'commandExecution', aggregatedOutput: 'x'.repeat(37 * 1024 * 1024) },
        { type: 'agentMessage', text: '**Original conversation reply**', phase: 'final_answer' },
      ],
    },
  ];
  // This is a framing/privacy regression, not a 3-second performance SLA.
  // Shared Intel CI runners must get the same bounded budget as production.
  const b = new api.CodexAppBridge({ socketPath: f.socketPath });
  t.after(() => b.close());
  const view = await b.observe(sid, f.dir);
  assert.equal(view.connected, true, view.reason);
  assert.equal(view.messages.at(-1).text, '**Original conversation reply**');
  assert.ok(JSON.stringify(view).length < 10000, 'tool output stays inside the private protocol state');
  assert.equal(
    f.calls.some((x) => x.method === 'thread-follower-start-turn'),
    false
  );
});

test('App framing accepts split headers and several frames in one chunk, and bounds oversized input', () => {
  const bridge = new api.CodexAppBridge(),
    seen = [],
    closed = [];
  bridge.handle = (m) => seen.push(m);
  bridge.close = (reason) => closed.push(reason);
  const frame = (m) => {
    const b = Buffer.from(JSON.stringify(m)),
      h = Buffer.alloc(4);
    h.writeUInt32LE(b.length);
    return Buffer.concat([h, b]);
  };
  const a = frame({ one: 'hello' }),
    b = frame({ two: '世界' });
  bridge.read(a.subarray(0, 1));
  bridge.read(a.subarray(1, 3));
  bridge.read(Buffer.concat([a.subarray(3), b]));
  assert.deepEqual(seen, [{ one: 'hello' }, { two: '世界' }]);
  assert.deepEqual(closed, []);
  const tooLarge = Buffer.alloc(4);
  tooLarge.writeUInt32LE(64 * 1024 * 1024 + 1);
  bridge.read(tooLarge);
  assert.deepEqual(closed, ['app_history_limit']);
});

test('small App patches retain unrelated large history while preserving the prior state', () => {
  const history = { turns: [{ output: 'private tool output'.repeat(100000) }] };
  const prior = {
    revision: 1,
    state: { history, nested: { status: 'idle' }, items: [{ value: 1 }, { value: 2 }] },
  };
  const next = api.applyAppChange(prior, {
    type: 'patches',
    baseRevision: 1,
    revision: 2,
    patches: [
      { op: 'replace', path: ['nested', 'status'], value: 'active' },
      { op: 'replace', path: ['items', 0, 'value'], value: 3 },
    ],
  });
  assert.equal(prior.state.nested.status, 'idle');
  assert.equal(prior.state.items[0].value, 1);
  assert.equal(next.state.nested.status, 'active');
  assert.equal(next.state.items[0].value, 3);
  assert.ok(
    next.state.history === history,
    'an unrelated large transcript must not be copied for a small status patch'
  );
});

test('owner discovery waits for the native no-owner response instead of misreporting an App timeout', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { noOwner: true, ownerDelayMs: 90 });
  const b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 40 });
  t.after(() => b.close());
  assert.equal((await b.observe(sid, f.dir)).reason, 'app_not_open');
});

test('an existing App owner connects when broadcast owner discovery misses a background conversation', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { blindDiscovery: true });
  const b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 300 });
  t.after(() => b.close());
  assert.equal((await b.observe(sid, f.dir)).connected, true);
  assert.equal(
    f.calls.some((x) => x.method === 'thread-follower-start-turn'),
    false
  );
});

test('refresh rediscovers only the selected native owner and leaves other projects connected', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t, { multi: true });
  const b = new api.CodexAppBridge({ socketPath: f.socketPath, timeoutMs: 300 });
  t.after(() => b.close());
  const other = '22222222-2222-4222-8222-222222222222';
  await b.observe(sid, f.dir);
  await b.observe(other, f.dir);
  const reads = f.calls.filter(
    (x) => x.method === 'thread-follower-read-model-settings' && x.params.conversationId === sid
  ).length;
  assert.equal((await b.refresh(sid, f.dir)).connected, true);
  assert.equal(b.peek(other, f.dir).connected, true);
  assert.equal(
    f.calls.filter(
      (x) => x.method === 'thread-follower-read-model-settings' && x.params.conversationId === sid
    ).length,
    reads + 1
  );
  assert.equal(f.calls.filter((x) => /submit|steer|start-turn/.test(x.method || '')).length, 0);
});
