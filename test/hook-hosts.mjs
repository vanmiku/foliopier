// Hook files installed for one agent can be run by another tool: Grok Build (Cursor) loads Claude Code's hooks.
// Those calls must do nothing: the conversation, its busy state and its questions belong to that tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { hookHost } from '../lib/agents.mjs';

test('the tool that ran a hook is recognised from its input', () => {
  assert.equal(hookHost('claude', { session_id: 'made-up-session', cursor_version: '9.9.9', hook_event_name: 'Stop' }), 'Grok Build');
  assert.equal(hookHost('codex', { session_id: 'made-up-session', cursor_version: '9.9.9' }), null);
  assert.equal(hookHost('claude', { session_id: 'made-up-session', transcript_path: '/x/y.jsonl', hook_event_name: 'Stop' }), null);
  assert.equal(hookHost('claude', { session_id: 'dsh-made-up' }, { DSH_SESSION_ID: 'dsh-made-up' }), 'DeepSeek Harness');
  assert.equal(hookHost('codex', { session_id: 'dsh-made-up' }, { DSH_SESSION_ID: 'dsh-made-up' }), 'DeepSeek Harness');
  // a Claude Code started from inside another tool keeps its own session id
  assert.equal(hookHost('claude', { session_id: 'claude-made-up' }, { DSH_SESSION_ID: 'dsh-made-up' }), null);
  assert.equal(hookHost('claude', { session_id: '' }, { DSH_SESSION_ID: '' }), null);
  assert.equal(hookHost('claude', { session_id: 'x-made-up' }, {}), null);
  for (const odd of [null, undefined, 'text', [], 7]) assert.equal(hookHost('claude', odd, {}), null);
});

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hook-hosts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), '{}');
  fs.writeFileSync(path.join(home, 'state/open-items.json'), '{}');
  return (word, input) => {
    const r = spawnSync(process.execPath, ['bin/agent-state.mjs', word, 'claude'], {
      env: { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', CLAUDE_CODE_ENTRYPOINT: 'cli' },
      input: JSON.stringify(input), encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const file = path.join(home, 'state/agents', `${input.session_id}.json`);
    return { stdout: r.stdout, state: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).state : null };
  };
}

test('Claude Code hooks run by Grok Build record nothing and say nothing', (t) => {
  const run = fixture(t);
  const deferring = 'The change is ready. Let me know if you want me to deploy it.';
  const grok = { session_id: 'grok-made-up-1', hook_event_name: 'Stop', cursor_version: '9.9.9', workspace_roots: ['/tmp/x'], last_assistant_message: deferring };
  assert.deepEqual(run('idle', grok), { stdout: '', state: null });
  assert.deepEqual(run('busy', { ...grok, hook_event_name: 'UserPromptSubmit' }), { stdout: '', state: null });
  // the same call from Claude Code itself still works
  const claude = run('idle', { session_id: 'claude-made-up-1', hook_event_name: 'Stop', last_assistant_message: deferring });
  assert.match(claude.stdout, /AskUserQuestion/);
  assert.equal(run('busy', { session_id: 'claude-made-up-2', hook_event_name: 'UserPromptSubmit' }).state, 'busy');
});

test('the question hook leaves a Grok Build tool call alone and never contacts FolioPier', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hook-hosts-ask-'));
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.writeHead(503); res.end(); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(home, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: server.address().port, prompts: { mode: 'hold' } }));
  const ask = extra => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/agent-ask.mjs', 'claude'], {
      env: { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', MYDASH_PORT: String(server.address().port), CLAUDE_CODE_ENTRYPOINT: 'cli' },
    });
    let out = ''; child.stdout.on('data', d => { out += d; });
    child.on('error', reject);
    child.on('exit', code => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ session_id: 'made-up-ask', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }] }, ...extra }));
  });
  assert.deepEqual(await ask({ cursor_version: '9.9.9' }), { code: 0, out: '' });
  assert.deepEqual(seen, []);
  // control: the same call from Claude Code itself goes to FolioPier
  await ask({});
  assert.ok(seen.length > 0);
});

test('the state hook does nothing with input that is not a hook\'s, even inside a Claude Code session', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hook-hosts-odd-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'state'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), '{}');
  const env = { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'made-up-parent' };
  for (const input of ['', 'not json', 'null', '[]', '7', '"text"']) {
    const r = spawnSync(process.execPath, ['bin/agent-state.mjs', 'idle', 'claude'], { env, input, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '', `input ${JSON.stringify(input)}`);
  }
  assert.equal(fs.existsSync(path.join(home, 'state/agents/made-up-parent.json')), false);
});

test('a config file holding null or an array neither breaks the hooks nor lets a Grok Build call through', async (t) => {
  for (const config of ['null', '[]']) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hook-hosts-cfg-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.mkdirSync(path.join(home, 'state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'config.json'), config);
    const env = { ...process.env, MYDASH_HOME: home, MYDASH_LANG: 'en', MYDASH_PORT: '9', CLAUDE_CODE_ENTRYPOINT: 'cli' };
    delete env.MYDASH_LANG; // the language comes from the (unusable) config file: it must not throw
    const grok = { session_id: 'grok-made-up-cfg', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cursor_version: '9.9.9',
      tool_input: { questions: [{ question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }] } };
    for (const [script, word] of [['bin/agent-ask.mjs', 'claude'], ['bin/agent-state.mjs', 'idle']]) {
      const args = script.endsWith('agent-ask.mjs') ? [script, word] : [script, word, 'claude'];
      const r = spawnSync(process.execPath, args, { env, input: JSON.stringify(grok), encoding: 'utf8', timeout: 20000 });
      assert.deepEqual({ status: r.status, out: r.stdout, err: r.stderr }, { status: 0, out: '', err: '' }, `${script} with config ${config}`);
    }
    assert.equal(fs.existsSync(path.join(home, 'state/agents/grok-made-up-cfg.json')), false);
    // and Claude Code's own call still records its state
    const own = spawnSync(process.execPath, ['bin/agent-state.mjs', 'busy', 'claude'], { env, input: JSON.stringify({ session_id: 'claude-made-up-cfg', hook_event_name: 'UserPromptSubmit' }), encoding: 'utf8' });
    assert.equal(own.status, 0, own.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'state/agents/claude-made-up-cfg.json'), 'utf8')).state, 'busy');
  }
});
