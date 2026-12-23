import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
const sid = '22222222-2222-4222-8222-222222222222';
async function fixture(t, promptSettings = {}, offlineWithQueue = false) {
  const home = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'md-nq-'));
  fs.chmodSync(home, 0o700);
  const codex = path.join(home, 'codex'),
    project = path.join(home, 'project');
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(codex, 'ipc'), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(codex, 'ipc'), 0o700);
  const rollout = path.join(codex, 'sessions', '2026', '11', '04', 'rollout-' + sid + '.jsonl');
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  fs.writeFileSync(
    rollout,
    JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: project, source: 'vscode' } }) + '\n'
  );
  const free = async () => {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const port = s.address().port;
    await new Promise((r) => s.close(r));
    return port;
  };
  const port = await free(),
    content = await free();
  const env = {
    ...process.env,
    MYDASH_HOME: home,
    MYDASH_PORT: String(port),
    MYDASH_CONTENT_PORT: String(content),
    MYDASH_CODEX_HOME: codex,
    MYDASH_ANTIGRAVITY_HOME: path.join(home, 'antigravity-config'), MYDASH_AGENT_HOMES: path.join(home, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(home, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(home, 'workbuddy-ai'),
    MYDASH_ANTIGRAVITY_DATA: path.join(home, 'antigravity-data'),
    MYDASH_CLAUDE_PROJECTS: path.join(home, 'claude'),
    MYDASH_LANG: 'en',
  };
  delete env.MYDASH_PROMPT_MODE;
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      port,
      contentPort: content,
      access: 'local',
      lang: 'en',
      prompts: { codexMode: 'parallel', ...promptSettings },
    })
  );
  const state = {
      id: sid,
      cwd: project,
      resumeState: 'resumed',
      requests: [],
      threadRuntimeStatus: { type: 'idle' },
      turns: [],
    },
    clients = new Set(),
    writes = [];
  let hook,
    child,
    failures = '',
    onWrite,
    revision = 0;
  const send = (socket, value) => {
    const data = Buffer.from(JSON.stringify(value)),
      head = Buffer.alloc(4);
    head.writeUInt32LE(data.length);
    socket.write(Buffer.concat([head, data]));
  };
  const broadcast = () => {
    for (const socket of clients)
      send(socket, {
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        version: 11,
        sourceClientId: 'owner',
        params: {
          hostId: 'local',
          conversationId: sid,
          change: { type: 'snapshot', revision: ++revision, conversationState: state },
        },
      });
  };
  const native = net.createServer((socket) => {
    clients.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => clients.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
        const len = buffer.readUInt32LE(),
          q = JSON.parse(buffer.subarray(4, len + 4));
        buffer = buffer.subarray(len + 4);
        if (q.type === 'broadcast') {
          if (q.method === 'thread-stream-following-changed' && q.params.following) broadcast();
          continue;
        }
        if (q.type !== 'request') continue;
        // Mirror the native local protocol's version gate, not just its payload.
        const expectedVersion =
          q.method === 'initialize' ? 0 : q.method === 'thread-follower-start-turn' ? 2 : 1;
        if (q.version !== expectedVersion) {
          send(socket, {
            type: 'response',
            requestId: q.requestId,
            resultType: 'error',
            error: 'request-version-mismatch',
          });
          continue;
        }
        (async () => {
          let result = {};
          if (q.method === 'initialize') result = { clientId: 'mydash-client' };
          else if (q.method === 'thread-follower-read-model-settings')
            result = { settings: { resumeState: 'resumed' } };
          else if (q.method === 'thread-owner-discovery') result = { supportsUntrustedAppInput: true };
          else if (q.method === 'thread-follower-start-turn' || q.method === 'thread-follower-steer-turn') {
            if (q.method === 'thread-follower-steer-turn') {
              assert.equal(q.params.restoreMessage.cwd, project);
              assert.ok(q.params.restoreMessage.context);
            }
            writes.push(q);
            if (onWrite) {
              const decision = await onWrite(q);
              if (decision === 'drop') {
                socket.destroy();
                return;
              }
            }
            const input = q.params.turnStart?.request.input || q.params.input;
            state.turns.push({
              turnId: 'response-' + writes.length,
              turnStartedAtMs: Date.now(),
              status: 'completed',
              items: [{ type: 'userMessage', content: input }],
            });
            broadcast();
            result = { result: 'native-answer' };
          }
          send(socket, {
            type: 'response',
            requestId: q.requestId,
            resultType: 'success',
            handledByClientId: 'owner',
            result,
          });
        })().catch((e) => {
          failures += String(e);
          socket.destroy();
        });
      }
    });
  });
  const sock = path.join(codex, 'ipc/ipc.sock');
  await new Promise((r) => native.listen(sock, r));
  fs.chmodSync(sock, 0o600);
  t.after(async () => {
    hook?.kill();
    child?.kill();
    if (child) await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    for (const s of clients) s.destroy();
    await new Promise((r) => native.close(r));
    fs.rmSync(home, { recursive: true, force: true });
  });
  const serverArgs = ['server.mjs'];
  const queueState = path.join(home, 'test-queue.json');
  if (offlineWithQueue) {
    const adapter = path.join(home, 'test-queue.mjs');
    const moduleUrl = new URL('../lib/codex-native-queue.mjs', import.meta.url).href;
    const wakeUrl = new URL('../lib/codex-wake.mjs', import.meta.url).href;
    fs.writeFileSync(queueState, JSON.stringify({ items: [], writes: [] }));
    fs.writeFileSync(adapter, `
      import fs from 'node:fs';
      import { codexNativeQueue } from ${JSON.stringify(moduleUrl)};
      import { CodexWake } from ${JSON.stringify(wakeUrl)};
      const file = ${JSON.stringify(queueState)};
      const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      const save = value => fs.writeFileSync(file, JSON.stringify(value));
      CodexWake.prototype.ensure = async () => ({ state: 'failed', reason: 'app_wake_failed' });
      codexNativeQueue.questionHistory = async () => read().items;
      codexNativeQueue.start = async (id, cwd, submission) => {
        if (!submission.authorize()) throw Error('not authorized');
        const state = read();
        state.writes.push({ id, cwd, text: submission.text, clientId: submission.clientId });
        save(state);
        return { queued: true };
      };
    `);
    // The desktop socket still exists but cannot be reached.
    fs.unlinkSync(sock);
    serverArgs.unshift('--import', adapter);
  }
  child = spawn(process.execPath, serverArgs, { env, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (b) => (failures += String(b)));
  const base = 'http://127.0.0.1:' + port;
  const wait = async (fn) => {
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      try {
        if (await fn()) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error('isolated server/receipt not ready: ' + failures);
  };
  await wait(async () => (await fetch(base + '/healthz')).ok);
  const post = async (url, body) => {
    const r = await fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mydash': '1', Origin: base },
      body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'state/prompts.json'), 'utf8')).items;
  const prompt = async (id) => saved().find((p) => p.id === id);
  let count = 0;
  const ask = async ({ rejected = false } = {}) => {
    const call = 'call_native_' + ++count;
    state.turns = [
      {
        turnId: 'original',
        status: 'completed',
        turnStartedAtMs: Date.now(),
        items: [
          {
            type: 'agentMessage',
            id: call,
            questions: [{ title: 'Choose route ' + count, options: ['A', 'B'] }],
          },
        ],
      },
    ];
    if (offlineWithQueue) {
      const q = JSON.parse(fs.readFileSync(queueState, 'utf8'));
      q.items.push(...state.turns[0].items);
      fs.writeFileSync(queueState, JSON.stringify(q));
    }
    broadcast();
    const input = {
      hook_event_name: 'PreToolUse',
      session_id: sid,
      cwd: project,
      tool_name: 'request_user_input_async',
      tool_use_id: call,
      transcript_path: rollout,
      tool_input: { questions: [{ title: 'Choose route ' + count, options: ['A', 'B'] }] },
    };
    hook = spawn(process.execPath, ['bin/agent-ask.mjs', 'codex'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    hook.stdout.on('data', (x) => (output += x));
    hook.stdin.end(JSON.stringify(input));
    await new Promise((r) => hook.once('exit', r));
    assert.equal(output, '', 'native tool must remain unblocked');
    const before = await (await fetch(base + '/api/prompts')).json();
    assert.ok(before.prompts.every(p => p.title !== 'Choose route ' + count), 'mirror waits for Codex to accept the call');
    fs.appendFileSync(rollout, JSON.stringify({ type: 'response_item', payload: {
      type: 'function_call_output', call_id: call, output: rejected
        ? 'failed to parse function arguments: unknown field `title_unused`, expected `title` or `options`'
        : '{"accepted":true}',
    } }) + '\n');
    if (rejected) return { call, text: 'Choose route ' + count };
    let p;
    await wait(async () => {
      p = saved().find((p) => p.native?.callId === call);
      return !!p;
    });
    assert.equal(p.both, true);
    assert.equal(p.appOnly, undefined);
    return { p, call, text: 'Choose route ' + count };
  };
  return {
    home,
    base,
    post,
    prompt,
    ask,
    state,
    writes,
    broadcast,
    wait,
    setOnWrite: (fn) => (onWrite = fn),
    rollout, queueState,
  };
}
test('CLI-first keeps the web form and answer route hidden during the terminal head start', async (t) => {
  if (process.platform === 'win32') return t.skip('Unix fixtures');
  const f = await fixture(t, { codexMode: 'cli-first', cliDelay: 60, pushDelay: -1 });
  const text = 'Answer on the terminal first?';
  const prompt = {
    tool: 'codex', kind: 'question', session: sid, cwd: path.join(f.home, 'project'), both: true,
    native: { tool: 'request_user_input', callId: 'delayed-cli-call', turnId: 'original-turn' },
    payload: { questions: [{ id: 'choice', question: text, options: ['A', 'B'] }] },
  };
  const created = await f.post('/api/prompts', prompt);
  assert.equal(created.status, 200);
  const { id } = created.data;
  assert.equal((await f.post('/api/prompts', prompt)).data.id, id);
  const list = await (await fetch(f.base + '/api/prompts')).json();
  assert.equal(list.prompts.some(p => p.id === id), false);
  assert.equal((await fetch(f.base + '/prompts/' + id)).status, 404);
  assert.equal((await f.post('/api/prompts/' + id + '/answer', { answers: { [text]: 'A' } })).status, 404);
  assert.equal((await f.post('/api/prompts/' + id + '/cancel', { reason: 'terminal' })).data.prompt.status, 'terminal');
  assert.equal((await fetch(f.base + '/prompts/' + id)).status, 404);
});
test('parallel Codex mode binds a CLI question to its original turn without a head start', async (t) => {
  if (process.platform === 'win32') return t.skip('Unix fixtures');
  const f = await fixture(t, { pushDelay: -1 });
  const data = {
    tool: 'codex', kind: 'question', session: sid, cwd: path.join(f.home, 'project'), both: true,
    native: { tool: 'request_user_input', callId: 'cli-parallel-call', turnId: 'original-turn' },
    payload: { questions: [{ id: 'choice', question: 'Answer from either side?', options: ['A', 'B'] }] },
  };
  const { status, data: { id } } = await f.post('/api/prompts', data);
  assert.equal(status, 200);
  const p = await f.prompt(id);
  assert.equal(p.cliFirst?.delayMs, 0);
  assert.deepEqual(p.native?.questionIds, ['choice']);
  assert.equal(p.native?.turnId, 'original-turn');
  assert.equal((await f.post('/api/prompts', data)).data.id, id);
  await f.wait(async () => (await f.prompt(id)).cliFirst.revealedAt);
  const events = await fetch(f.base + '/events', { signal: AbortSignal.timeout(5000) });
  const reader = events.body.getReader();
  try {
    let initial = '';
    const decoder = new TextDecoder();
    while (!/event: prompt-sync\ndata: [^\n]*\n\n/.test(initial)) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      initial += decoder.decode(value, { stream: true });
    }
    assert.match(initial, /event: prompt-sync\ndata: \[\]/);
  } finally {
    await reader.cancel();
  }
  const { prompts } = await (await fetch(f.base + '/api/prompts')).json();
  assert.ok(prompts.some(question => question.id === id));
});
test('a rejected Codex question does not appear on the web, even if the next question succeeds', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t);
  const rejected = await f.ask({ rejected: true });
  const valid = await f.ask();
  const { prompts } = await (await fetch(f.base + '/api/prompts')).json();
  assert.ok(prompts.some(p => p.id === valid.p.id));
  assert.ok(prompts.every(p => p.title !== rejected.text));
  assert.equal(f.writes.length, 0);
});

test('a legacy mirror for a rejected question closes with its real cause', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t);
  const { call, text } = await f.ask({ rejected: true });
  const { data } = await f.post('/api/prompts', {
    tool: 'codex', kind: 'question', both: true, session: sid,
    // Use the session's actual fixture folder, as the pre-tool hook did.
    cwd: JSON.parse(fs.readFileSync(f.rollout, 'utf8').split('\n')[0]).payload.cwd,
    payload: { questions: [{ question: text, options: [{ label: 'A' }, { label: 'B' }] }] },
    native: { tool: 'request_user_input_async', callId: call },
  });
  const result = await f.post('/api/prompts/' + data.id + '/reconnect', {});
  assert.equal(result.status, 409);
  assert.equal(result.data.status, 'cancelled');
  assert.match(result.data.error, /could not create this question/);
  assert.equal((await f.prompt(data.id)).status, 'cancelled');
  assert.equal(f.writes.length, 0);
});

test('native and mydash both show the question; web receipt wins without a transcript race or duplicate submission', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    { p, text } = await f.ask();
  const page = await (await fetch(f.base + '/prompts/' + p.id)).text();
  assert.match(page, /pr-acts/);
  assert.ok(page.includes('Reconnect Codex'));
  assert.ok(page.includes('Your question is saved.'));
  f.setOnWrite(async () => {
    const cancelled = await f.post('/api/prompts/' + p.id + '/cancel', { reason: 'terminal' });
    assert.equal(cancelled.data.prompt.status, 'pending');
    await new Promise((r) => setTimeout(r, 50));
  });
  const sending = f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  await f.wait(() => f.writes.length === 1);
  const duplicate = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(duplicate.status, 423);
  const receipt = await sending;
  assert.equal(receipt.status, 200);
  assert.equal(receipt.data.prompt.status, 'answered');
  assert.equal(receipt.data.prompt.by, 'web');
  assert.equal(f.writes.length, 1);
});
test('a native answer closes the mirror and a stale web answer cannot create another user message', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    { p, text, call } = await f.ask();
  const reply =
    '<send_user_message_question_reply>' +
    JSON.stringify([
      { questionItemId: JSON.stringify(['request_user_input_async', call, 0]), question: text, answer: 'B' },
    ]) +
    '</send_user_message_question_reply>';
  f.state.turns.push({
    turnId: 'native-first',
    turnStartedAtMs: Date.now() + 1,
    items: [{ type: 'userMessage', content: [{ type: 'text', text: reply }] }],
  });
  f.broadcast();
  const r = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(r.status, 409);
  assert.equal(r.data.status, 'terminal');
  assert.equal(f.writes.length, 0);
});
test('lost native receipt keeps the question unconfirmed and blocks retry instead of falsely marking answered', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    { p, text } = await f.ask();
  f.setOnWrite(async () => 'drop');
  const first = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(first.status, 423);
  assert.equal(first.data.uncertain, true);
  const second = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(second.status, 423);
  const reconnect = await f.post('/api/prompts/' + p.id + '/reconnect', {});
  assert.equal(reconnect.status, 423);
  assert.equal(reconnect.data.uncertain, true);
  assert.equal(f.writes.length, 1);
  const saved = await f.prompt(p.id);
  assert.equal(saved.status, 'pending');
  assert.equal(saved.nativeDelivery.state, 'uncertain');
  const page = await (await fetch(f.base + '/prompts/' + p.id)).text();
  assert.match(page, /awaiting confirmation/);
  assert.doesNotMatch(page, /<div class="pr-acts">/);
});

test('a delayed answer while the original turn is active supplies native restore context', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    { p, text } = await f.ask();
  f.state.turns[0].status = 'inProgress';
  f.state.threadRuntimeStatus = { type: 'active' };
  f.broadcast();
  const r = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(f.writes.length, 1);
  const q = f.writes[0];
  assert.equal(q.method, 'thread-follower-steer-turn');
  assert.equal(q.params.restoreMessage.context.turnTrigger, 'send_user_message_async_question');
  assert.equal(q.params.restoreMessage.id, q.params.clientUserMessageId);
  assert.equal(q.params.restoreMessage.text, q.params.input[0].text);
  assert.equal(q.params.restoreMessage.context.model, undefined);
  assert.equal(q.params.restoreMessage.context.permissions, undefined);
});
test('question reconnect is read-only and a project mismatch has an explicit retained reason', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix IPC adapter');
  const f = await fixture(t),
    { p, text } = await f.ask(),
    cwd = f.state.cwd;
  const r = await f.post('/api/prompts/' + p.id + '/reconnect', {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.state, 'ready');
  assert.equal(f.writes.length, 0);
  assert.equal((await f.prompt(p.id)).status, 'pending');
  f.state.cwd = '/unrelated-project';
  f.broadcast();
  const bad = await f.post('/api/prompts/' + p.id + '/answer', { answers: { [text]: 'A' } });
  assert.equal(bad.status, 503);
  assert.equal(bad.data.reason, 'app_mismatch');
  assert.equal((await f.prompt(p.id)).nativeFailure.reason, 'app_mismatch');
  assert.equal(f.writes.length, 0);
  f.state.cwd = cwd;
  f.broadcast();
  const again = await f.post('/api/prompts/' + p.id + '/reconnect', {});
  assert.equal(again.status, 200);
  assert.equal(again.data.state, 'ready');
  assert.equal((await f.prompt(p.id)).nativeFailure, undefined);
});

test('an offline Codex question directs the user back to the original without queuing a web answer', async (t) => {
  if (process.platform === 'win32') return t.skip('desktop Unix socket');
  const f = await fixture(t, {}, true);
  const { p, text } = await f.ask();
  const route = '/api/prompts/' + p.id;
  const reconnect = await f.post(route + '/reconnect', {});
  assert.equal(reconnect.status, 503);
  assert.match(reconnect.data.error, /Answer this question in Codex/);
  const response = await f.post(route + '/answer', { answers: { [text]: 'A' } });
  assert.equal(response.status, 503);
  assert.match(response.data.error, /Answer this question in Codex/);
  const saved = await f.prompt(p.id);
  assert.equal(saved.status, 'pending');
  assert.equal(saved.nativeDelivery, undefined);
  assert.equal(saved.answer, undefined);
  const page = await (await fetch(f.base + '/prompts/' + p.id)).text();
  assert.match(page, /Answer this question in Codex/);
  assert.doesNotMatch(page, /Your answer is queued/);
  assert.equal((await f.post(route + '/answer', { answers: { [text]: 'B' } })).status, 503);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.queueState, 'utf8')).writes, []);
  assert.equal((await f.post(route + '/cancel', { reason: 'terminal' })).data.prompt.status, 'terminal');
});
