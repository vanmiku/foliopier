import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-sessions-'));
process.env.MYDASH_HOME = path.join(home, 'app');
process.env.MYDASH_CLAUDE_PROJECTS = path.join(home, 'claude');
process.env.MYDASH_CODEX_HOME = path.join(home, 'codex');
process.env.MYDASH_ANTIGRAVITY_HOME = path.join(home, 'antigravity-config'); process.env.MYDASH_AGENT_HOMES = path.join(home, 'agent-homes'); process.env.MYDASH_WORKBUDDY_HOME = path.join(home, 'workbuddy'); process.env.MYDASH_WORKBUDDY_AI_HOME = path.join(home, 'workbuddy-ai');
process.env.MYDASH_ANTIGRAVITY_DATA = path.join(home, 'antigravity-data');
after(() => fs.rmSync(home, { recursive: true, force: true }));
const s = await import('../lib/sessions.mjs');
const jsonl = (xs) => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';
test('macOS boot services can find Homebrew tmux without a login-shell PATH', async (t) => {
  if (process.platform !== 'darwin') return t.skip('macOS launchd');
  const expected = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].find((p) => fs.existsSync(p));
  if (!expected) return t.skip('Homebrew tmux not installed');
  const saved = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  try {
    assert.equal((await import('../lib/session-process.mjs')).tmuxBinary(), expected);
  } finally {
    process.env.PATH = saved;
  }
});
test('Claude text and tool summaries are separated from tool output and internal messages', () => {
  const rows = s.parseTranscript(
    jsonl([
      { type: 'user', uuid: 'u', message: { content: 'Why this design?' } },
      {
        type: 'assistant',
        uuid: 'a',
        message: {
          id: 'a1',
          content: [
            { type: 'thinking', thinking: 'private' },
            { type: 'text', text: 'Explanation' },
            { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'secret command' } },
          ],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'secret output' }] },
      },
      { type: 'user', message: { content: '<system-reminder>internal</system-reminder>' } },
    ]),
    'claude'
  );
  assert.deepEqual(
    rows.map((x) => x.kind),
    ['user', 'assistant', 'tools']
  );
  assert.equal(JSON.stringify(rows).includes('secret'), false);
  assert.equal(JSON.stringify(rows).includes('private'), false);
});
test('what Codex adds around a request is not shown, and does not become the title', () => {
  const text = (t) => ({ type: 'input_text', text: t });
  const user = (...content) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content } });
  const picture = (n) => [text(`<image name=[Image #${n}] path="/tmp/example/${n}.png">`), { type: 'input_image', image_url: 'data:,' }, text('</image>')];
  const rules = '<INSTRUCTIONS>\nWater the plants on Mondays.\n</INSTRUCTIONS>', env = text('<environment_context>\n  <cwd>/tmp/example</cwd>\n</environment_context>');
  const rows = (...items) => s.parseTranscript(jsonl(items), 'codex').map((x) => x.text);
  // the project's rules and the environment arrive as two parts of one message
  assert.deepEqual(rows(user(text('# AGENTS.md instructions for /tmp/example\n\n' + rules), env), user(text('Plan the garden'))), ['Plan the garden']);
  assert.deepEqual(rows(user(text('# AGENTS.md instructions\n\n' + rules), env), user(text('Plan the garden'))), ['Plan the garden']);
  assert.deepEqual(rows(user(...picture(1), ...picture(2), text('Which pot is better?'))), ['Which pot is better?']);
  assert.deepEqual(rows(user(...picture(1))), ['1 image']);
  // what the user typed stays, whatever it is about
  for (const typed of ['# AGENTS.md instructions are too long, shorten them', 'Explain <environment_context> to me', 'Close the </image> tag', '</image>', '# AGENTS.md instructions\n\n' + rules + '\nIs this clear?'])
    assert.deepEqual(rows(user(text(typed))), [typed]);
});
test('Codex canonical events are not duplicated by response_item messages', () => {
  const rows = s.parseTranscript(
    jsonl([
      { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] },
      },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'Hi' } },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] },
      },
      {
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', arguments: 'do not expose' },
      },
      { type: 'response_item', payload: { type: 'function_call_output', output: 'do not expose' } },
    ]),
    'codex'
  );
  assert.deepEqual(
    rows.map((x) => x.kind),
    ['user', 'assistant', 'tools']
  );
  assert.equal(JSON.stringify(rows).includes('do not expose'), false);
});
test('partial JSON, secret-bearing messages and repeated streaming IDs are handled safely', () => {
  const text =
    jsonl([
      { type: 'assistant', message: { id: 'stream', content: [{ type: 'text', text: 'first' }] } },
      { type: 'assistant', message: { id: 'stream', content: [{ type: 'text', text: 'complete' }] } },
      { type: 'user', message: { content: 'sk-' + 'x'.repeat(48) } },
    ]) + '{"type":';
  const rows = s.parseTranscript(text, 'claude');
  assert.equal(rows.filter((x) => x.kind === 'assistant').length, 1);
  assert.equal(rows[0].text, 'complete');
  assert.equal(JSON.stringify(rows).includes('x'.repeat(48)), false);
});
test('only opted-in, known local transcripts can be listed and read', () => {
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  const dir = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project');
  fs.mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, 'session-111.jsonl');
  fs.writeFileSync(
    transcript,
    jsonl([{ type: 'user', cwd: path.join(home, 'myproject'), message: { content: 'hello' } }])
  );
  const registry = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(
    path.join(registry, 'session-111.json'),
    JSON.stringify({ state: 'idle', at: new Date().toISOString(), agent: 'claude', transcript })
  );
  assert.deepEqual(s.listSessions('myproject'), []);
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  const list = s.listSessions('myproject');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'session-111');
  assert.equal('transcript' in list[0], false);
  assert.equal(s.readSession('session-111').messages[0].text, 'hello');
  fs.writeFileSync(
    path.join(registry, 'session-222.json'),
    JSON.stringify({ state: 'idle', transcript: cfg, agent: 'claude' })
  );
  assert.equal(s.readSession('session-222'), null);
  assert.equal(s.readSession('../config'), null);
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: false, send: true } }));
  assert.equal(s.readSession('session-111'), null);
});
test('tmux sending refuses drafts, dialogs, unknown screens, recent input and wrong targets', () => {
  const snapshot = {
    pane: '%1',
    tty: '/dev/ttys010',
    command: 'claude',
    inMode: false,
    dead: false,
    synchronized: false,
    bracketed: true,
    lastInput: 0,
    cursorY: 1,
    screen: '╭────────────────────╮\n❯ \n╰────────────────────╯\n? for shortcuts',
  };
  assert.equal(s.guardTmux(snapshot, { pane: '%1', tty: '/dev/ttys010' }, false), null);
  for (const patch of [
    { screen: '❯ half-written draft' },
    { screen: 'Allow this command?\n❯ Yes\n No' },
    { screen: '$ ' },
    { lastInput: Date.now() / 1000 },
    { command: 'zsh' },
    { tty: '/dev/other' },
    { inMode: true },
    { inputOff: true },
    { synchronized: true },
    { bracketed: false },
  ])
    assert.ok(s.guardTmux({ ...snapshot, ...patch }, { pane: '%1', tty: '/dev/ttys010' }, false));
  assert.ok(s.guardTmux(snapshot, { pane: '%1', tty: '/dev/ttys010' }, true));
});

test('a private tmux fixture receives literal bracketed paste once and never executes its content', async (t) => {
  const { which } = await import('../lib/sys.mjs');
  const tmux = which('tmux'),
    cc = which('cc');
  if (process.platform === 'win32' || !tmux || !cc) return t.skip('needs tmux and a C compiler');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const dir = path.join(home, 'terminal');
  fs.mkdirSync(dir);
  const socket = path.join(dir, 'mux.sock'),
    received = path.join(dir, 'received.txt');
  const c = path.join(dir, 'input.c'),
    exe = path.join(dir, 'claude');
  // Stay alive until the private tmux server is stopped. A real session is
  // still connected during the replay checks and would capture a second paste.
  fs.writeFileSync(
    c,
    `#include <termios.h>\n#include <unistd.h>\n#include <fcntl.h>\n#include <stdio.h>\nint main(int argc,char **argv){struct termios old,raw;tcgetattr(0,&old);raw=old;cfmakeraw(&raw);tcsetattr(0,TCSANOW,&raw);printf("\\033[?2004h❯ ");fflush(stdout);int f=open(argv[1],O_WRONLY|O_CREAT|O_APPEND,0600);char b[8192];while(1){int n=read(0,b,sizeof(b));if(n<=0)break;write(f,b,n);}close(f);tcsetattr(0,TCSANOW,&old);return 0;}`
  );
  await run(cc, [c, '-o', exe]);
  await run(tmux, [
    '-S',
    socket,
    '-f',
    '/dev/null',
    'new-session',
    '-d',
    '-x',
    '100',
    '-y',
    '30',
    'sleep 0.5; exec ' + exe + ' ' + received,
  ]);
  t.after(() => run(tmux, ['-S', socket, 'kill-server']).catch(() => {}));
  // tmux can return before its shell execs Claude. Wait for the C fixture to
  // enable bracketed paste and open its output, then register that live process.
  const readyBy = Date.now() + 5000;
  while (!fs.existsSync(received) && Date.now() < readyBy)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert(fs.existsSync(received), 'Claude fixture did not finish starting');
  const { stdout } = await run(tmux, [
    '-S',
    socket,
    'display-message',
    '-p',
    '#{pane_id}\t#{pane_tty}\t#{pid}',
  ]);
  const [pane, tty, pid] = stdout.trim().split('\t');
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/terminal-111.jsonl');
  fs.writeFileSync(transcript, jsonl([{ type: 'user', cwd: dir, message: { content: 'initial' } }]));
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'config.json'),
    JSON.stringify({ terminalSessions: { enabled: true, send: true } })
  );
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents/terminal-111.json'),
    JSON.stringify({
      agent: 'claude',
      state: 'idle',
      cwd: dir,
      at: new Date().toISOString(),
      transcript,
      tmux: {
        socket,
        pane,
        tty,
        serverPid: Number(pid),
        process: (await import('../lib/session-process.mjs')).processIdentity(
          Number((await run(tmux, ['-S', socket, 'display-message', '-p', '#{pane_pid}'])).stdout.trim())
        ),
      },
    })
  );
  const escaped = path.join(dir, 'must-not-exist');
  // Claude's own live registry identifies this exact process, including a
  // newly-created native entry during the discovery cache window.
  const nativeDir = path.join(path.dirname(process.env.MYDASH_CLAUDE_PROJECTS), 'sessions');
  fs.mkdirSync(nativeDir, { recursive: true });
  const nativeProject = path.join(process.env.MYDASH_CLAUDE_PROJECTS, dir.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(nativeProject, { recursive: true });
  fs.copyFileSync(transcript, path.join(nativeProject, 'terminal-111.jsonl'));
  const meta = JSON.parse(
    fs.readFileSync(path.join(process.env.MYDASH_HOME, 'state/agents/terminal-111.json'))
  );
  fs.writeFileSync(
    path.join(nativeDir, meta.tmux.process.pid + '.json'),
    JSON.stringify({
      pid: meta.tmux.process.pid,
      procStart: meta.tmux.process.started,
      sessionId: 'terminal-111',
      cwd: dir,
      status: 'idle',
      kind: 'interactive',
      entrypoint: 'cli',
      bridgeSessionId: 'session_testRemoteControl123',
    })
  );
  // The private socket is deliberately non-default; the existing hook target is
  // retained only when it belongs to this exact native process.
  const connected = await s.refreshSession('terminal-111');
  assert.equal(connected.canSend, true);
  assert.equal(connected.transport, 'tmux');
  assert.equal(connected.appUrl, 'claude://code/session_testRemoteControl123');
  // a pinned send that names another agent, project or channel pastes nothing and records nothing
  const pin = { agent: 'claude', project: connected.project, transport: 'tmux' };
  for (const expect of [{ ...pin, agent: 'codex' }, { ...pin, transport: 'claude-remote' }, { ...pin, project: 'another-project' }]) {
    const refused = await s.sendSession('terminal-111', { text: 'Pinned elsewhere', nonce: 'pinned-wrong-1111', expect });
    assert.deepEqual([refused.ok, refused.status, refused.code], [false, 409, 'expect_mismatch'], JSON.stringify(expect));
  }
  assert.equal(fs.readFileSync(received, 'utf8'), '', 'nothing reached the terminal');
  assert.equal(
    fs.existsSync(path.join(process.env.MYDASH_HOME, 'state/session-deliveries/terminal-111/pinned-wrong-1111.json')),
    false
  );
  const savedLocale = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
  process.env.LANG = 'C';
  process.env.LC_ALL = 'C';
  t.after(() => {
    for (const [k, v] of Object.entries(savedLocale)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const text = '第一行\nsecond $(touch ' + escaped + ')';
  const hooks = path.join(process.env.MYDASH_HOME, 'state/agents'),
    savedHooks = hooks + '.hidden';
  fs.renameSync(hooks, savedHooks);
  t.after(() => {
    if (fs.existsSync(savedHooks)) fs.renameSync(savedHooks, hooks);
  });
  let result;
  for (let i = 0; i < 30; i++) {
    result = await s.sendSession('terminal-111', { text, nonce: 'unique-test-1111', expect: pin });
    if (result.ok) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  fs.renameSync(savedHooks, hooks);
  if (!result.ok) {
    const d = await run(tmux, [
      '-S',
      socket,
      'display-message',
      '-p',
      '#{pane_id}|#{pane_tty}|#{pane_current_command}|#{pane_dead}|#{pane_in_mode}|#{synchronize-panes}|#{bracket_paste_flag}|#{cursor_y}|#{pid}',
    ]);
    console.log('fixture:', d.stdout);
  }
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.expected, true);
  await new Promise((r) => setTimeout(r, 100));
  const output = fs.readFileSync(received, 'utf8');
  assert.equal(output, '\x1b[200~' + text + '\x1b[201~\r');
  assert.equal(fs.existsSync(escaped), false);
  assert.equal((await s.sendSession('terminal-111', { text, nonce: 'unique-test-1111' })).ok, true);
  assert.equal(fs.readFileSync(received, 'utf8'), output);
  assert.equal(
    (await s.sendSession('terminal-111', { text: 'different', nonce: 'unique-test-1111' })).status,
    409
  );
  const liveTranscript = path.join(nativeProject, 'terminal-111.jsonl');
  fs.appendFileSync(
    liveTranscript,
    jsonl([
      {
        type: 'user',
        uuid: 'delivered-user',
        timestamp: new Date().toISOString(),
        message: { content: text },
      },
      {
        type: 'assistant',
        uuid: 'delivered-answer',
        parentUuid: 'delivered-user',
        timestamp: new Date().toISOString(),
        message: { content: [{ type: 'text', text: 'Fixture reply' }], stop_reason: 'end_turn' },
      },
      {
        type: 'system',
        subtype: 'turn_duration',
        uuid: 'done',
        parentUuid: 'delivered-answer',
        timestamp: new Date().toISOString(),
      },
    ])
  );
  assert.equal(s.readSession('terminal-111').deliveries.at(-1).state, 'completed');
  fs.appendFileSync(
    liveTranscript,
    jsonl([
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(3 * 1024 * 1024) }] } },
    ])
  );
  assert.equal(s.readSession('terminal-111').deliveries.at(-1).state, 'completed');
});

test(
  'HTTP gates hide disabled sessions, enforce origin and deny LAN sending/settings',
  { timeout: 25000 },
  async (t) => {
    const { spawn } = await import('node:child_process'),
      { once } = await import('node:events'),
      http = await import('node:http'),
      net = await import('node:net');
    const { fileURLToPath } = await import('node:url');
    const api = path.join(home, 'api');
    fs.mkdirSync(path.join(api, 'state'), { recursive: true });
    fs.cpSync(path.join(process.env.MYDASH_HOME, 'state/agents'), path.join(api, 'state/agents'), {
      recursive: true,
    });
    async function portPair() {
      const a = net.createServer();
      a.listen(0, '127.0.0.1');
      await once(a, 'listening');
      const p = a.address().port;
      await new Promise((r) => a.close(r));
      const b = net.createServer();
      try {
        b.listen(p + 1, '127.0.0.1');
        await once(b, 'listening');
        await new Promise((r) => b.close(r));
        return p;
      } catch {
        return portPair();
      }
    }
    const port = await portPair();
    fs.writeFileSync(
      path.join(api, 'config.json'),
      JSON.stringify({ port, contentPort: port + 1, access: 'local', lang: 'en', update: { mode: 'off' } })
    );
    const env = { ...process.env, MYDASH_HOME: api };
    for (const k of ['MYDASH_PORT', 'MYDASH_DATA', 'MYDASH_CONTENT_PORT', 'MYDASH_BASE_URL']) delete env[k];
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stderr.on('data', (x) => (logs += x));
    child.stdout.on('data', () => {});
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill();
        await once(child, 'exit');
      }
    });
    const request = (route, { host = '127.0.0.1', body, headers = {}, cookie } = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host,
            port,
            path: route,
            method: body === undefined ? 'GET' : 'POST',
            headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
          },
          (res) => {
            let text = '';
            res.on('data', (x) => (text += x));
            res.on('end', () =>
              resolve({ status: res.statusCode, text, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] })
            );
          }
        );
        req.on('error', reject);
        req.end(body);
      });
    const post = (route, body, extra = {}) =>
      request(route, {
        body: JSON.stringify(body),
        headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' },
        ...extra,
      });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await request('/healthz')).status === 200) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 40));
      if (i === 99) throw Error(logs);
    }
    assert.equal((await request('/sessions/session-111')).status, 404);
    assert.deepEqual(JSON.parse((await request('/api/sessions')).text).sessions, []);
    assert.equal(
      (
        await post(
          '/api/settings',
          { terminalSessions: { enabled: true, send: true } },
          { headers: { 'X-Mydash': '1', 'Content-Type': 'application/json', Origin: 'http://evil.example' } }
        )
      ).status,
      403
    );
    assert.equal(
      (await post('/api/settings', { terminalSessions: { enabled: true, send: true } })).status,
      200
    );
    const savedSessions = () => JSON.parse(fs.readFileSync(path.join(api, 'config.json'), 'utf8')).terminalSessions;
    assert.equal((await post('/api/settings', { terminalSessions: { send: false } })).status, 200);
    assert.deepEqual(savedSessions(), { enabled: true, send: false });
    assert.equal((await post('/api/settings', { terminalSessions: { enabled: false } })).status, 200);
    assert.equal((await post('/api/settings', { terminalSessions: { send: true } })).status, 200);
    assert.deepEqual(savedSessions(), { enabled: false, send: false });
    assert.equal((await post('/api/settings', { terminalSessions: {} })).status, 400);
    assert.equal((await post('/api/settings', { terminalSessions: { enabled: true, send: true } })).status, 200);
    const sessions = JSON.parse((await request('/api/sessions?project=myproject')).text).sessions;
    assert.equal(sessions.length, 1);
    assert.equal((await request('/sessions/session-111')).status, 200);
    assert.equal((await request('/p/myproject')).status, 200);
    assert.equal((await request('/sessions')).status, 200);
    assert.equal(
      (await post('/api/sessions/send', { id: 'session-111', text: 'test', nonce: 'api-test-123456' }))
        .status,
      409
    );
    const { execFile } = await import('node:child_process'),
      { promisify } = await import('node:util');
    const cwd = path.join(home, 'myproject');
    fs.mkdirSync(cwd, { recursive: true });
    const doc = path.join(cwd, 'report.md');
    fs.writeFileSync(doc, '# A versioned document\n\nContext.');
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../bin/mydash.mjs', import.meta.url)),
        'publish',
        doc,
        '--force-project',
        'myproject',
        '--slug',
        'session-target',
        '--json',
      ],
      { cwd, env: { ...env, MYDASH_AGENT: 'claude', CLAUDE_CODE_SESSION_ID: 'session-111' } }
    );
    const scoped = JSON.parse(
      (await request('/api/article-sessions?id=myproject%2Fsession-target&v=1')).text
    ).sessions;
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].original, true);
    assert.equal((await request('/p/myproject')).text.includes('data-session-list'), false);
    assert.equal((await request('/p/myproject/session-target')).text.includes('article-session-data'), true);
    const article = { id: 'myproject/session-target', v: 1, file: 'report.md' };
    // A newer publication with the same project name must not change this article's target.
    const peer = path.join(home, 'peer/myproject');
    fs.mkdirSync(peer, { recursive: true });
    const peerLog = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/peer-session-222.jsonl');
    fs.writeFileSync(peerLog, jsonl([{ type: 'user', cwd: peer, message: { content: 'Peer project' } }]));
    fs.writeFileSync(
      path.join(api, 'state/agents/peer-session-222.json'),
      JSON.stringify({ agent: 'claude', cwd: peer, transcript: peerLog, state: 'idle' })
    );
    const peerDoc = path.join(peer, 'peer.md');
    fs.writeFileSync(peerDoc, '# Peer project');
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../bin/mydash.mjs', import.meta.url)),
        'publish',
        peerDoc,
        '--force-project',
        'myproject',
        '--slug',
        'peer-session',
        '--json',
      ],
      { cwd: peer, env: { ...env, MYDASH_AGENT: 'claude' } }
    );
    const wrongTarget = await post('/api/sessions/send', {
      id: 'peer-session-222',
      text: 'Do not send',
      quote: '',
      nonce: 'wrong-root-message-111',
      article,
    });
    assert.equal(wrongTarget.status, 409);
    assert.match(wrongTarget.text, /does not belong/);
    assert.equal((await request('/api/session-image-storage')).status, 200);

    assert.equal(
      (
        await post('/api/sessions/send', {
          id: 'session-111',
          text: 'test',
          quote: '',
          nonce: 'article-test-123',
          article: { ...article, file: 'other.md' },
        })
      ).status,
      409
    );
    const valid = await post('/api/sessions/send', {
      id: 'session-111',
      text: 'test',
      quote: '',
      nonce: 'article-test-123',
      article,
    });
    assert.equal(valid.status, 409);
    assert.match(valid.text, /view-only/);
    const added = JSON.parse(
      (await post('/api/comment', { id: 'myproject/session-target', v: 1, text: 'Why?', quote: 'Context.' }))
        .text
    );
    const cid = added.comments[0].id;
    const comment = await post('/api/sessions/comment', {
      id: 'myproject/session-target',
      cid,
      nonce: 'comment-test-123',
    });
    assert.equal(comment.status, 409);
    assert.match(comment.text, /view-only/);
    const responsesFile = path.join(api, 'data/myproject/session-target/responses.json');
    const responses = JSON.parse(fs.readFileSync(responsesFile, 'utf8'));
    const marker = '[mydash-comment:' + cid + ':comment-test-123]';
    responses.comments[0].agentDelivery = { session: 'session-111', marker };
    fs.writeFileSync(responsesFile, JSON.stringify(responses));
    const source = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/session-111.jsonl');
    fs.appendFileSync(
      source,
      jsonl([
        { type: 'user', message: { content: marker + '\nWhy?' } },
        { type: 'assistant', message: { content: 'A bounded response' } },
      ])
    );
    const previews = await request('/api/session-comment-replies?id=myproject%2Fsession-target');
    assert.equal(previews.status, 200);
    assert.equal(JSON.parse(previews.text).replies[0].text, 'A bounded response');
    const metaFile = path.join(api, 'data/myproject/session-target/meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile));
    meta.versions[0].cwd = path.join(home, 'other-project');
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    // published from another folder by the same session: still that conversation (which is view-only here)
    const moved = await post('/api/sessions/comment', { id: 'myproject/session-target', cid, nonce: 'comment-test-125' });
    assert.equal(moved.status, 409);
    assert.match(moved.text, /view-only/);
    meta.versions[0].agent = 'codex'; // not the agent of that session
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    const wrong = await post('/api/sessions/comment', {
      id: 'myproject/session-target',
      cid,
      nonce: 'comment-test-124',
    });
    assert.equal(wrong.status, 409);
    assert.match(wrong.text, /original local session/);
    const lan = await import('../lib/lan.mjs'),
      ip = lan.lanAddresses()[0];
    if (!ip) return;
    const info = JSON.parse((await post('/api/access', { action: 'set', enabled: true })).text);
    // Binding a LAN address is asynchronous on some Node/platform combinations.
    // Wait for the listener, then exercise authorization rather than a connect race.
    for (let i = 0; i < 100; i++) {
      try {
        if ((await request('/healthz', { host: ip })).status === 200) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (i === 99) throw Error('LAN listener did not become ready: ' + logs);
    }

    assert.equal((await request('/api/sessions', { host: ip })).status, 401);
    const login = await request('/login', {
      host: ip,
      body: new URLSearchParams({ code: info.code }).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    const pending = JSON.parse((await request('/api/access')).text).pending[0];
    await post('/api/access', { action: 'approve', id: pending.id });
    assert.equal((await request('/api/sessions', { host: ip, cookie: login.cookie })).status, 200);
    assert.equal(
      (await request('/api/session-image-storage', { host: ip, cookie: login.cookie })).status,
      403
    );
    assert.equal(
      (await post('/api/session-image-storage', { action: 'clean' }, { host: ip, cookie: login.cookie }))
        .status,
      403
    );
    assert.equal(
      (
        await post(
          '/api/sessions/send',
          { id: 'session-111', text: 'test', nonce: 'api-test-123456' },
          { host: ip, cookie: login.cookie }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await post(
          '/api/settings',
          { terminalSessions: { enabled: false, send: false } },
          { host: ip, cookie: login.cookie }
        )
      ).status,
      403
    );
  }
);

test('comment reply previews require an exact source marker and never cross another user message', () => {
  const marker = '[mydash-comment:c1:nonce]';
  const rows = [
    { kind: 'user', text: marker + '\nquestion' },
    { kind: 'tools', tools: ['Read'] },
    { kind: 'assistant', text: 'The explanation' },
  ];
  assert.equal(s.replyAfter(rows, marker), 'The explanation');
  assert.equal(s.replyAfter([{ kind: 'user', text: 'other question' }, ...rows.slice(1)], marker), null);
  assert.equal(s.replyAfter([rows[0], { kind: 'user', text: 'new topic' }, rows[2]], marker), null);
});

test('a standalone Desktop Code session is discovered and sends through Remote Control without starting another executor', async (t) => {
  const { claudeRemote } = await import('../lib/claude-remote.mjs');
  const oldFetch = claudeRemote.fetchImpl,
    oldCredentials = claudeRemote.credentials;
  t.after(() => {
    claudeRemote.fetchImpl = oldFetch;
    claudeRemote.credentials = oldCredentials;
    claudeRemote.views.clear();
  });
  const cwd = path.join(home, 'desktop-project');
  fs.mkdirSync(cwd);
  const appFolder = path.join(home, 'desktop-sessions/account/org');
  fs.mkdirSync(appFolder, { recursive: true });
  const id = 'desktop-app-111',
    remoteId = 'session_standaloneApp123';
  fs.writeFileSync(
    path.join(appFolder, 'local_desktop-app-111.json'),
    JSON.stringify({
      sessionId: 'local_desktop-app-111',
      cliSessionId: id,
      cwd,
      title: 'A task in Claude App',
      bridgeSessionIds: [remoteId],
    })
  );
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'config.json'),
    JSON.stringify({ terminalSessions: { enabled: true, send: true } })
  );
  const posts = [];
  let events = [],
    postFailure = null;
  claudeRemote.credentials = () => ({ accessToken: 'fake-private-token' });
  claudeRemote.fetchImpl = async (url, opts) => {
    if (opts.method === 'POST') {
      posts.push(JSON.parse(opts.body));
      if (postFailure === 'network') throw Error('Connection lost after dispatch');
      if (postFailure === 'forbidden') return new Response('{}', { status: 403 });
      return new Response(JSON.stringify({ results: [{ sequence_num: 1 }] }));
    }
    return new Response(
      JSON.stringify(
        url.includes('/events')
          ? { data: events }
          : {
              response_shape: {
                id: remoteId,
                status: 'active',
                connection_status: 'connected',
                worker_status: 'idle',
                security_tier: 'standard',
              },
            }
      )
    );
  };
  const before = await s.refreshSession(id);
  assert.equal(before.canSend, true);
  assert.equal(before.transport, 'claude-remote');
  assert.equal(s.articleSessions('desktop-project', { cwd }).find((x) => x.id === id)?.current, true);
  const text = 'Only my question\n$(literal)';
  const nonce = 'desktop-app-message-111';
  // a pinned send naming another channel or agent posts nothing and records nothing
  const pin = { agent: 'claude', project: before.project, transport: 'claude-remote' };
  for (const expect of [{ ...pin, transport: 'tmux' }, { ...pin, agent: 'codex' }, { ...pin, project: 'another-project' }]) {
    const refused = await s.sendSession(id, { text, nonce, expect });
    assert.deepEqual([refused.ok, refused.status, refused.code], [false, 409, 'expect_mismatch'], JSON.stringify(expect));
  }
  assert.equal(posts.length, 0);
  assert.equal(fs.existsSync(path.join(process.env.MYDASH_HOME, 'state/session-deliveries', id, nonce + '.json')), false);
  const pinned = await s.sendSession(id, { text, nonce, expect: pin });
  assert.deepEqual([pinned.ok, pinned.expected, pinned.transport], [true, true, 'claude-remote']);
  // a replay is answered as pinned only under the pin it was stored with, and while that pin holds; unpinned, as before
  for (const expect of [{ ...pin, transport: 'tmux' }, { ...pin, project: 'another-project' }, { ...pin, agent: 'codex' }]) {
    const replayed = await s.sendSession(id, { text, nonce, expect });
    // refused, and uncertain: the stored message was posted
    assert.deepEqual([replayed.code, replayed.uncertain], ['expect_mismatch', true], JSON.stringify(expect));
  }
  assert.equal((await s.sendSession(id, { text, nonce, expect: pin })).expected, true);
  assert.equal((await s.sendSession(id, { text, nonce })).expected, undefined);
  assert.equal((await s.sendSession(id, { text, nonce })).ok, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].events[0].payload.message.content, text);
  assert.equal((await s.sendSession(id, { text: 'different', nonce })).status, 409);
  const uuid = posts[0].events[0].payload.uuid;
  events = [
    {
      sequence_num: 1,
      source: 'worker',
      created_at: new Date().toISOString(),
      payload: { type: 'user', uuid, message: { content: text } },
    },
    {
      sequence_num: 2,
      source: 'worker',
      payload: {
        type: 'assistant',
        uuid: 'answer-111',
        message: {
          content: [
            { type: 'thinking', thinking: 'private' },
            { type: 'text', text: 'The App reply.' },
          ],
        },
      },
    },
    { sequence_num: 3, source: 'worker', payload: { type: 'result', subtype: 'success', is_error: false } },
  ];
  claudeRemote.views.clear();
  const after = await s.refreshSession(id);
  assert.equal(after.deliveries.at(-1).state, 'completed');
  assert.equal(after.messages.at(-1).text, 'The App reply.');
  assert.equal(JSON.stringify(after).includes('private-token'), false);
  assert.equal(JSON.stringify(after.messages).includes('private'), false);
  postFailure = 'network';
  const uncertainNonce = 'desktop-uncertain-222';
  assert.equal(
    (await s.sendSession(id, { text: 'Do not duplicate', nonce: uncertainNonce })).uncertain,
    true
  );
  assert.equal(
    (await s.sendSession(id, { text: 'Do not duplicate', nonce: uncertainNonce })).uncertain,
    true
  );
  assert.equal(posts.length, 2);
  postFailure = 'forbidden';
  const retryNonce = 'desktop-safe-retry-333';
  assert.equal((await s.sendSession(id, { text: 'Retry after login', nonce: retryNonce })).ok, false);
  assert.equal(s.readSession(id).deliveries.at(-1).state, 'not_sent');
  postFailure = null;
  assert.equal((await s.sendSession(id, { text: 'Retry after login', nonce: retryNonce })).ok, true);
  assert.equal(posts[2].events[0].payload.uuid, posts[3].events[0].payload.uuid);
  // The last check comes after the credentials are in hand, immediately before the post. Count the credential reads of one send:
  // the last of them is the post's own.
  let reads = 0;
  claudeRemote.credentials = () => {
    reads++;
    return { accessToken: 'fake-private-token' };
  };
  claudeRemote.views.clear();
  assert.equal((await s.sendSession(id, { text: 'Counting reads', nonce: 'desktop-count-0444', expect: pin })).expected, true);
  const perSend = reads;
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  const duringPostCredentials = (change) => {
    let n = 0;
    claudeRemote.credentials = async () => {
      if (++n === perSend) change();
      return { accessToken: 'fake-private-token' };
    };
  };
  // messaging switched off while the post's credentials are acquired: not posted, kept only as not sent (a definite refusal)
  let sent = posts.length;
  duringPostCredentials(() => fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } })));
  claudeRemote.views.clear();
  let out = await s.sendSession(id, { text: 'Revoked meanwhile', nonce: 'desktop-revoke-0444', expect: pin });
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: true } }));
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.equal(posts.length, sent, 'nothing was posted');
  assert.equal(s.readSession(id).deliveries.find((d) => d.nonce === 'desktop-revoke-0444')?.state, 'not_sent');
  // the session's folder moves meanwhile: not posted, not shown as sent
  const sessionFile = path.join(appFolder, 'local_desktop-app-111.json'),
    savedSession = fs.readFileSync(sessionFile, 'utf8'),
    moved = path.join(home, 'desktop-moved');
  fs.mkdirSync(moved);
  duringPostCredentials(() => fs.writeFileSync(sessionFile, JSON.stringify({ ...JSON.parse(savedSession), cwd: moved })));
  claudeRemote.views.clear();
  out = await s.sendSession(id, { text: 'Moved meanwhile', nonce: 'desktop-moved-0444', expect: pin });
  fs.writeFileSync(sessionFile, savedSession);
  assert.equal(out.ok, false, JSON.stringify(out));
  assert.equal(posts.length, sent, 'nothing was posted');
  assert.ok(['not_sent', undefined].includes(s.readSession(id).deliveries.find((d) => d.nonce === 'desktop-moved-0444')?.state));
  // a pin that is wrong only at that last check: refused as such, and no record is left
  duringPostCredentials(() => {});
  claudeRemote.views.clear();
  out = await s.sendSession(id, { text: 'Wrong pin', nonce: 'desktop-wrong-0444', expect: { ...pin, project: 'another-project' } });
  assert.equal(out.code, 'expect_mismatch');
  assert.equal(fs.existsSync(path.join(process.env.MYDASH_HOME, 'state/session-deliveries', id, 'desktop-wrong-0444.json')), false);
  assert.equal(posts.length, sent);
  assert.equal(posts.length, sent);
});

test('compact views show no transcript text until the asked-for delivery has completed; a receipt must name itself', async () => {
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: true } }));
  const id = 'compact-view-111',
    cwd = path.join(home, 'compact-project');
  fs.mkdirSync(cwd, { recursive: true });
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project', id + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const at = () => new Date().toISOString();
  fs.writeFileSync(
    transcript,
    jsonl([
      { type: 'user', cwd, uuid: 'u0', timestamp: at(), message: { content: 'The first question about zebras' } },
      { type: 'assistant', uuid: 'a0', parentUuid: 'u0', timestamp: at(), message: { content: [{ type: 'text', text: 'PRIVATE-LINE-ZEBRA one' }] } },
    ])
  );
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'idle', cwd, at: at(), transcript })
  );
  const leaks = (x) => JSON.stringify(x).includes('PRIVATE-LINE');
  // cold: the first read of the session is a compact one
  let v = await s.refreshSession(id, { compact: true });
  assert.equal(v.title, 'The first question about zebras');
  assert.equal(leaks(v), false, 'cold status');
  assert.equal('preview' in v, false);
  // warm: after a full read
  assert.equal(s.readSession(id).preview, 'PRIVATE-LINE-ZEBRA one');
  v = await s.refreshSession(id, { compact: true });
  assert.equal(leaks(v), false, 'warm status');
  // changed transcript
  fs.appendFileSync(transcript, jsonl([{ type: 'user', uuid: 'u1', parentUuid: 'a0', timestamp: at(), message: { content: 'PRIVATE-LINE-ZEBRA two' } }]));
  v = await s.refreshSession(id, { compact: true });
  assert.equal(leaks(v), false, 'changed transcript');
  // an incomplete receipt: its own row only, no messages, no preview
  const nonce = 'compact-nonce-0001',
    text = 'An invented compact question';
  const dir = path.join(process.env.MYDASH_HOME, 'state/session-deliveries', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, nonce + '.json'), JSON.stringify({ nonce, text, createdAt: Date.now(), transport: 'tmux', hash: 'x' }));
  v = await s.refreshSession(id, { compact: true, receipt: nonce });
  assert.deepEqual(v.deliveries.map((d) => [d.nonce, d.state]), [[nonce, 'waiting_receipt']]);
  assert.equal(v.messages, undefined);
  assert.equal(leaks(v), false, 'incomplete receipt');
  // another spelling of the nonce opens the same file on a case-insensitive disk: still not this delivery
  v = await s.refreshSession(id, { compact: true, receipt: nonce.toUpperCase() });
  assert.deepEqual(v.deliveries, []);
  assert.equal(leaks(v), false);
  // completed: now the messages come along (a compact view never has a preview)
  fs.appendFileSync(
    transcript,
    jsonl([
      { type: 'user', uuid: 'u2', parentUuid: 'u1', timestamp: at(), message: { content: text } },
      { type: 'assistant', uuid: 'a2', parentUuid: 'u2', timestamp: at(), message: { content: [{ type: 'text', text: 'PRIVATE-LINE-ZEBRA answer' }], stop_reason: 'end_turn' } },
      { type: 'system', subtype: 'turn_duration', uuid: 's2', parentUuid: 'a2', timestamp: at() },
    ])
  );
  v = await s.refreshSession(id, { compact: true, receipt: nonce });
  assert.equal(v.deliveries[0].state, 'completed');
  assert.ok(v.messages.some((m) => m.text === 'PRIVATE-LINE-ZEBRA answer'));
  assert.equal('preview' in v, false);
  // the status view stays without text, also now
  assert.equal(leaks(await s.refreshSession(id, { compact: true })), false);
});

test('a wrong pin never masks an existing refusal: a view-only session says it is view-only', async () => {
  const id = 'compact-view-111';
  const out = await s.sendSession(id, {
    text: 'Pinned to the wrong place',
    nonce: 'viewonly-nonce-01',
    expect: { agent: 'codex', project: 'another-project', transport: 'tmux' },
  });
  assert.equal(out.status, 409);
  assert.equal(out.code, undefined);
  assert.match(out.error, /view-only/);
});

test('article sessions require the actual publishing folder, and identify the original session', () => {
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  fs.mkdirSync(path.join(home, 'myproject'), { recursive: true });
  const ver = { cwd: path.join(home, 'myproject'), session: 'session-111', agent: 'claude' };
  const selected = s.articleSessions('myproject', ver);
  assert.equal(selected[0].id, 'session-111');
  assert.equal(selected[0].original, true);
  const other = path.join(home, 'elsewhere/myproject');
  fs.mkdirSync(other, { recursive: true });
  assert.deepEqual(s.articleSessions('myproject', { ...ver, cwd: other }), []);
  assert.deepEqual(s.articleSessions('myproject', { ...ver, remote: true }), []);
  assert.deepEqual(s.articleSessions('myproject', {}), []);
});

test('a document published after the session moved to another folder keeps its conversation', () => {
  const project = path.join(home, 'myproject'), listed = (ver) => s.articleSessions('myproject', ver).find((x) => x.original)?.id;
  const inside = path.join(project, 'report'), outside = path.join(home, 'elsewhere/report'), gone = path.join(home, 'elsewhere/deleted');
  for (const dir of [inside, outside]) fs.mkdirSync(dir, { recursive: true });
  const own = { v: 1, cwd: project, session: 'session-111', agent: 'claude' };
  for (const cwd of [inside, outside, gone]) {
    const ver = { ...own, cwd };
    for (const display of [true, false]) {
      const at = (v) => s.projectConversationContext('myproject', [{ project: 'myproject', versions: [own, ver] }], v, { display });
      assert.equal(at(ver).sessions.find((x) => x.original)?.id, 'session-111', cwd);
      assert.equal(at(ver).scope, at(own).scope, 'the same project, so the same drafts');
    }
    // comments go to that conversation too
    assert.equal(s.sessionMatches('session-111', cwd, 'claude', 'myproject'), true);
    assert.equal(s.publishedBeside('session-111', { ...ver, session: 'session-111' }, 'myproject'), true);
    // never on the strength of the name alone, from another computer, or for a document of another project
    assert.equal(listed({ ...ver, session: undefined }), undefined);
    assert.equal(listed({ ...ver, remote: true }), undefined);
    assert.deepEqual(s.articleSessions('another-project', ver), []);
    assert.equal(s.sessionMatches('session-111', cwd, 'claude', 'another-project'), false);
    assert.equal(listed({ ...ver, agent: 'codex' }), undefined);
    assert.equal(listed({ ...ver, session: 'unknown-session' }), undefined);
  }
  // a folder inside another project of the same name says which one it is, also when the session has since been resumed here
  for (const cwd of [path.join(home, 'elsewhere/myproject'), path.join(home, 'elsewhere/myproject/report'), path.join(home, 'elsewhere/myproject/deleted')]) {
    if (!cwd.endsWith('deleted')) fs.mkdirSync(cwd, { recursive: true });
    assert.equal(listed({ ...own, cwd }), undefined, cwd);
    assert.equal(s.sessionMatches('session-111', cwd, 'claude', 'myproject'), false, cwd);
  }
});

function scratchpadFixture() {
  const project = path.join(home, 'scratch-project'),
    id = '11111111-2222-4333-8444-555555555555',
    encoded = project.replace(/[^A-Za-z0-9]/g, '-'),
    transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, encoded, id + '.jsonl'),
    registry = path.join(process.env.MYDASH_HOME, 'state/agents');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(path.join(process.env.MYDASH_HOME, 'config.json'), JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  fs.writeFileSync(transcript, jsonl([{ type: 'user', cwd: project, message: { content: 'Review the project' } }]));
  fs.writeFileSync(path.join(registry, id + '.json'), JSON.stringify({ agent: 'claude', state: 'idle', transcript }));
  return { project, id, encoded, transcript };
}

test('articles published from a Claude scratchpad retain their original project conversation', () => {
  const { project, id, encoded } = scratchpadFixture();
  // Old scratchpads may already be gone; native launch metadata remains authoritative.
  const scratchpad = path.join(os.tmpdir(), 'claude-' + (process.getuid?.() ?? 0), encoded, id, 'scratchpad/second/report2');
  const ver = { cwd: scratchpad, session: id, agent: 'claude' };
  const context = s.projectConversationContext('scratch-project', [{ project: 'scratch-project', versions: [ver] }], ver);
  assert.equal(context.sessions.find(x => x.id === id)?.original, true);
  assert.equal(s.sessionMatches(id, scratchpad), true);
  const normal = s.projectConversationContext('scratch-project', [{ project: 'scratch-project', versions: [{ ...ver, cwd: project }] }], { ...ver, cwd: project });
  assert.equal(context.scope, normal.scope);
  assert.deepEqual(s.articleSessions('scratch-project', { ...ver, remote: true }), []);
});

test('a scratchpad cannot borrow a conversation from another encoded project or session', () => {
  const { project, id, encoded } = scratchpadFixture(),
    base = path.join(os.tmpdir(), 'claude-' + (process.getuid?.() ?? 0));
  const wrongProject = path.join(base, (project + '-other').replace(/[^A-Za-z0-9]/g, '-'), id, 'scratchpad/report');
  const wrongSession = path.join(base, encoded, 'unknown-session-222', 'scratchpad/report');
  for (const cwd of [wrongProject, wrongSession]) {
    assert.equal(s.sessionMatches(id, cwd, 'claude', 'scratch-project'), false);
    assert.deepEqual(s.articleSessions('scratch-project', { cwd, session: id, agent: 'claude' }), []);
  }
});

test('a long first message does not hide the folder a session was started in', () => {
  const { id, encoded, project, transcript } = scratchpadFixture();
  const cwd = path.join(os.tmpdir(), 'claude-' + (process.getuid?.() ?? 0), encoded, id, 'scratchpad');
  const ver = { cwd, session: id, agent: 'claude' };
  // the folder is on the first message, which ends well past the first 64 KB
  fs.writeFileSync(transcript, jsonl([{ type: 'mode' }, { type: 'user', message: { content: 'Plan the garden. '.repeat(6000) }, cwd: project }]));
  assert.equal(s.projectConversationContext('scratch-project', [], ver).sessions.find((x) => x.id === id)?.original, true);
});

test('Claude compact scratchpads use the publishing session, never the temporary number or a same-named fallback', () => {
  const { project, id, transcript } = scratchpadFixture();
  const base = path.join(os.tmpdir(), 'claude-' + (process.getuid?.() ?? 0));
  const ver = { cwd: path.join(base, 's', '123456789012', 'scratchpad/preview'), session: id, agent: 'claude' };
  const normal = { ...ver, cwd: project };
  const ctx = (v, display) => s.projectConversationContext('scratch-project',
    [{ project: 'scratch-project', versions: [normal, v] }], v, { display });
  for (const display of [true, false]) {
    assert.equal(ctx(ver, display).scope, ctx(normal, display).scope);
    assert.equal(ctx(ver, display).sessions.find(x => x.id === id)?.original, true);
    assert.equal(s.articleSessions('scratch-project', ver, { display }).find(x => x.id === id)?.original, true);
    assert.deepEqual(ctx({ ...ver, session: 'unknown-id' }, display).sessions, []);
    assert.deepEqual(ctx({ ...ver, session: undefined }, display).sessions, []);
    assert.deepEqual(ctx({ ...ver, remote: true }, display).sessions, []);
  }
  assert.equal(s.sessionMatches(id, ver.cwd), true);
  fs.unlinkSync(transcript);
  assert.equal(ctx(ver, false).scope, null);
  assert.equal(ctx(ver, true).scope, null);
});

test('Claude scratchpad association requires matching transcript, agent, session and project', () => {
  const { id, encoded, transcript } = scratchpadFixture();
  const base = path.join(os.tmpdir(), 'claude-' + (process.getuid?.() ?? 0));
  const ver = { cwd: path.join(base, encoded, id, 'scratchpad'), session: id, agent: 'claude' };
  const ctx = v => s.projectConversationContext('scratch-project', [], v);
  assert.equal(ctx({ ...ver, session: undefined }).sessions.find(x => x.id === id)?.original, true);
  assert.equal(ctx({ ...ver, session: 'different-id' }).scope, null);
  assert.equal(ctx({ ...ver, agent: 'codex' }).scope, null);
  assert.equal(ctx({ ...ver, cwd: ver.cwd + path.sep + '..' + path.sep + 'scratchpad' }).scope, null);
  assert.equal(s.projectConversationContext('another-project', [], ver).scope, null);
  fs.writeFileSync(transcript, jsonl([{ type: 'user', cwd: path.join(home, 'other', 'scratch-project') }]));
  assert.equal(ctx(ver).scope, null);
  fs.writeFileSync(transcript, jsonl([{ type: 'user', message: { content: 'no launch folder' } }]));
  assert.equal(ctx(ver).scope, null);
});

test('sessions without a user title use a readable date label instead of the registry ID', () => {
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/no-title.jsonl');
  fs.writeFileSync(
    transcript,
    jsonl([{ type: 'assistant', cwd: path.join(home, 'myproject'), message: { id: 'a1', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } }])  // no reply text, so no reply title
  );
  const id = 'abc12345-1234-1234-1234-abcdef123456';
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'idle', at: new Date().toISOString(), transcript })
  );
  const session = s.readSession(id);
  assert.equal(session.title.includes(id), false);
  assert.match(session.title, /\d/);
});

test('firstSentence takes the first sentence in Chinese and English', () => {
  assert.equal(s.firstSentence('已经改好了。还需要再跑一次测试'), '已经改好了');
  assert.equal(s.firstSentence('Done. Next I will run the tests.'), 'Done');
  assert.equal(s.firstSentence('**Fixed** the layout\nand more'), 'Fixed the layout');
  assert.equal(s.firstSentence('version 1.2 works fine'), 'version 1.2 works fine');
  assert.equal(s.firstSentence('## [Link](http://x.test) `code` ok!'), 'Link code ok');
  assert.equal(s.firstSentence('字'.repeat(80), 60), '字'.repeat(60) + '…');
  assert.equal(s.firstSentence(''), '');
  // identifiers keep their underscores; HTML tags go; a sentence under 4 characters gives way to the next one
  assert.equal(s.firstSentence('Edit my_var_name and _emphasis_ in file_name.py now'), 'Edit my_var_name and emphasis in file_name.py now');
  assert.equal(s.firstSentence('<b>Done</b> with it'), 'Done with it');
  assert.equal(s.firstSentence('好的！我来看看这个问题'), '我来看看这个问题');
  assert.equal(s.firstSentence('OK. No.'), '');
});
test('a placeholder title falls back to the latest reply, with a start time', () => {
  const cfg = path.join(process.env.MYDASH_HOME, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ terminalSessions: { enabled: true, send: false } }));
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/two-replies.jsonl');
  const reply = (text, at) => ({ type: 'assistant', timestamp: at, cwd: path.join(home, 'myproject'), message: { content: [{ type: 'text', text }] } });
  fs.writeFileSync(transcript, jsonl([reply('First reply. More.', '2026-11-01T08:00:00Z'), reply('Second reply', '2026-11-01T09:00:00Z')]));
  const id = 'bbb12345-1234-1234-1234-abcdef123456';
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'busy', at: new Date().toISOString(), transcript, createdAt: '2026-11-01T07:30:00.000Z' })
  );
  assert.equal(s.readSession(id).title, 'Second reply');
  assert.equal(s.readSession(id).startedAt, '2026-11-01T07:30:00.000Z');
  // without createdAt the transcript file's birth time (or the first message) still gives a valid ISO string
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'busy', at: new Date().toISOString(), transcript })
  );
  assert.ok(Number.isFinite(Date.parse(s.readSession(id).startedAt)));
});

test('an auto-named or user-named title wins over the latest reply', () => {
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/named.jsonl');
  fs.writeFileSync(transcript, jsonl([{ type: 'assistant', cwd: path.join(home, 'myproject'), message: { id: 'n1', content: [{ type: 'text', text: 'Reply that must not become the title.' }] } }]));
  const id = 'ccc12345-1234-1234-1234-abcdef123456';
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'busy', at: new Date().toISOString(), transcript, title: 'Named by the user' })
  );
  assert.equal(s.readSession(id).title, 'Named by the user');
});
test('a flagged reply never becomes a title', () => {
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/flagged.jsonl');
  fs.writeFileSync(transcript, jsonl([{ type: 'assistant', cwd: path.join(home, 'myproject'), message: { id: 'f1', content: [{ type: 'text', text: 'token sk-ant-api03-' + 'a'.repeat(40) }] } }]));
  const id = 'ddd12345-1234-1234-1234-abcdef123456';
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'busy', at: new Date().toISOString(), transcript })
  );
  assert.doesNotMatch(s.readSession(id).title, /hidden|secret|sk-ant/i);
});

test('session Markdown renders structure while keeping HTML, unsafe links and images inert', async () => {
  const { messageRows } = await import('../lib/sessionviews.mjs');
  const html = messageRows([
    {
      kind: 'assistant',
      text: '# Result\n\n**Ready** and `code`\n\n- First\n- Second\n\n> Quoted\n\n```js\nconst n = 1;\n```\n\n| Item | State |\n| --- | --- |\n| A | Done |\n\n[Docs](https://example.com)\n\n[Bad](javascript:alert%281%29)\n\n<img src=x onerror=alert(1)>\n\n![tracking](https://example.com/pixel.png)',
    },
  ]);
  assert.match(html, /<h1>Result<\/h1>/);
  assert.match(html, /<strong>Ready<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<pre/);
  assert.match(html, /<table>/);
  assert.match(html, /href="https:\/\/example.com\/?"/);
  assert.doesNotMatch(html, /<(?:img|script|iframe|form)\b/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;img/);
});

test('large tool output does not crowd recent conversation text out of the read window', () => {
  const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project/large-tool.jsonl');
  fs.writeFileSync(
    transcript,
    jsonl([
      { type: 'user', cwd: path.join(home, 'myproject'), message: { content: 'Retain this question' } },
      { type: 'assistant', message: { content: 'Retain this response' } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(700000) }] } },
    ])
  );
  const id = 'large-tool-123';
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'claude', state: 'idle', at: new Date().toISOString(), transcript })
  );
  const result = s.readSession(id);
  assert.deepEqual(
    result.messages.map((m) => m.text),
    ['Retain this question', 'Retain this response']
  );
});

test('conversation messages identify the actual agent and show valid message times', async () => {
  const { messageRows } = await import('../lib/sessionviews.mjs');
  const html = messageRows(
    [
      { kind: 'user', text: 'Question', at: '2026-11-03T12:00:00Z' },
      { kind: 'assistant', text: 'Answer', at: '2026-11-03T12:01:00Z' },
    ],
    'codex'
  );
  assert.match(html, /class="session-speaker">Codex<\//);
  assert.match(html, /<time datetime="2026-11-03T12:01:00.000Z"/);
  assert.equal((html.match(/class="session-message-meta"/g) || []).length, 2);
});

test('generated attachment envelopes become attachment markers and preserve the actual question', () => {
  const wrapper =
    "# Files mentioned by the user:\n\n## screenshot.png: /Users/person/private/screenshot.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\nPlease explain this design.";
  const rows = s.parseTranscript(jsonl([{ type: 'user', message: { content: wrapper } }]), 'claude');
  assert.equal(rows[0].text, 'Please explain this design.');
  assert.deepEqual(rows[0].attachments, ['screenshot.png']);
  assert.equal(JSON.stringify(rows).includes('/Users/person'), false);
  const ordinary = '## My request:\nKeep this Markdown as written.';
  assert.equal(
    s.parseTranscript(jsonl([{ type: 'user', message: { content: ordinary } }]), 'claude')[0].text,
    ordinary
  );
});

test('project conversations prefer the most recently active session, not the article publisher', () => {
  const cwd = path.join(home, 'live-project');
  fs.mkdirSync(cwd, { recursive: true });
  const ids = ['live-old-111', 'live-new-222'];
  for (const [i, id] of ids.entries()) {
    const at = new Date(Date.now() - 60000 + i * 30000).toISOString();
    const transcript = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project', id + '.jsonl');
    fs.writeFileSync(transcript, jsonl([{ type: 'user', cwd, message: { content: 'Conversation ' + i } }]));
    fs.utimesSync(transcript, new Date(at), new Date(at));
    fs.writeFileSync(
      path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
      JSON.stringify({ agent: 'claude', state: 'idle', at, transcript })
    );
  }
  const sessions = s.articleSessions('live-project', { cwd, session: ids[0] });
  assert.equal(sessions[0].id, ids[1]);
  assert.equal(sessions[0].current, true);
  assert.equal(sessions[1].original, true);
  assert.equal(s.readSession(ids[1]).sendReason, 'disabled');
});

test('project conversation scope uses the latest local project folder across article versions', () => {
  const cwd = path.join(home, 'live-project');
  const old = { v: 1, time: '2025-01-01T00:00:00Z', cwd: path.join(home, 'missing-old-folder') };
  const latest = { v: 2, time: '2026-11-03T12:00:00Z', cwd };
  const articles = [{ project: 'live-project', versions: [old, latest] }];
  // shown (display): the only other folder of the project stands in for the one the old version was published from
  const context = s.projectConversationContext('live-project', articles, old, { display: true });
  assert.equal(context.sessions[0].id, 'live-new-222');
  assert.match(context.scope, /^[a-f0-9]{24}$/);
  assert.equal(s.projectConversationContext('live-project', articles, latest).scope, context.scope);
  // an action (the default) never goes to a different folder than the one the document was published from
  const action = s.projectConversationContext('live-project', articles, old);
  assert.equal(action.scope, null);
  assert.deepEqual(action.sessions, []);
  assert.equal(action.reason, 'project_missing');
  const other = path.join(home, 'elsewhere/live-project');
  fs.mkdirSync(other, { recursive: true });
  const alternative = s.projectConversationContext('live-project', [
    { project: 'live-project', versions: [{ ...latest, cwd: other }] },
  ]);
  assert.notEqual(alternative.scope, context.scope);
  assert.deepEqual(alternative.sessions, []);
});

test('same-named project folders never change an article target to another root', () => {
  const a = path.join(home, 'live-project'),
    b = path.join(home, 'another/live-project');
  fs.mkdirSync(b, { recursive: true });
  const own = { v: 1, cwd: a, time: '2026-11-01T00:00:00Z' };
  const other = { v: 1, cwd: b, time: '2026-11-02T00:00:00Z' };
  const articles = [
    { project: 'live-project', versions: [own] },
    { project: 'live-project', versions: [other] },
  ];
  assert.equal(s.projectConversationContext('live-project', articles, own).sessions[0]?.id, 'live-new-222');
  assert.deepEqual(s.projectConversationContext('live-project', articles, other).sessions, []);
  assert.equal(
    s.projectConversationContext('live-project', articles).scope,
    null,
    'ambiguous roots must not be guessed'
  );
});

test('native discovery also populates the global session list without a hook record', async () => {
  const cwd = path.join(home, 'native-list-project'),
    day = path.join(process.env.MYDASH_CODEX_HOME, 'sessions/2026/11/04');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(day, { recursive: true });
  const id = 'native-list-session-111';
  fs.writeFileSync(
    path.join(day, 'rollout-list-' + id + '.jsonl'),
    jsonl([{ type: 'session_meta', payload: { id, cwd, source: 'cli' } }])
  );
  await s.refreshSession(id);
  assert.equal(s.articleSessions('native-list-project', { cwd }).length, 1);
  assert.equal(
    s.listSessions('native-list-project').some((x) => x.id === id),
    true
  );
});

test('Codex tmux receipts appear beside App deliveries and track their task completion', () => {
  const cwd = path.join(home, 'codex-tmux-project'),
    id = '33333333-3333-4333-8333-333333333333';
  const logs = path.join(process.env.MYDASH_CODEX_HOME, 'sessions/2026/11/05');
  fs.mkdirSync(logs, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const text = 'Codex tmux question',
    timestamp = new Date().toISOString(),
    file = path.join(logs, 'rollout-cli-' + id + '.jsonl');
  fs.writeFileSync(
    file,
    jsonl([
      { type: 'session_meta', payload: { id, cwd, source: 'cli' } },
      ...['task_started', 'user_message', 'agent_message', 'task_complete'].map((type) => ({
        type: 'event_msg',
        timestamp,
        payload: { type, turn_id: 'tmux-turn-111', message: type === 'user_message' ? text : 'Reply' },
      })),
    ])
  );
  fs.writeFileSync(
    path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'),
    JSON.stringify({ agent: 'codex', cwd, transcript: file, state: 'idle' })
  );
  const dir = path.join(process.env.MYDASH_HOME, 'state/session-deliveries', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'codex-tmux-message-111.json'),
    JSON.stringify({ text, nonce: 'codex-tmux-message-111', createdAt: Date.now() - 1000, transport: 'tmux' })
  );
  const delivery = s.readSession(id).deliveries.find((x) => x.nonce === 'codex-tmux-message-111');
  assert.equal(delivery?.state, 'completed');
  assert.match(delivery.label, /Codex/);
  assert.equal(delivery.transport, 'tmux');
});

test('a Claude session is named by its own title, never by a compaction summary', () => {
  const dir = path.join(process.env.MYDASH_CLAUDE_PROJECTS, 'project'),
    cwd = path.join(home, 'titled-project');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const summary = { type: 'user', uuid: 's', cwd, isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { content: 'This session is being continued from an earlier one. Summary: ...' } },
    asked = { type: 'user', uuid: 'u', cwd, message: { content: 'Tidy the garden plan' } },
    ai = (aiTitle) => ({ type: 'ai-title', aiTitle, sessionId: 'x' }),
    custom = { type: 'custom-title', customTitle: 'Garden', sessionId: 'x' };
  const title = (id, records) => {
    const transcript = path.join(dir, id + '.jsonl');
    fs.writeFileSync(transcript, jsonl(records));
    fs.writeFileSync(path.join(process.env.MYDASH_HOME, 'state/agents', id + '.json'), JSON.stringify({ agent: 'claude', cwd, transcript, state: 'idle' }));
    const read = s.readSession(id);
    assert.ok(!read.messages.some((m) => m.text?.includes('being continued')), 'the summary is not shown as something the user said');
    return read.title;
  };
  assert.equal(title('titled-session-111', [summary, asked]), 'Tidy the garden plan');
  assert.equal(title('titled-session-222', [asked, ai('Old name'), summary, ai('Garden plan tidy-up')]), 'Garden plan tidy-up');
  assert.equal(title('titled-session-333', [asked, custom, ai('Garden plan tidy-up')]), 'Garden');
});
