// Antigravity state hooks: `bin/agent-state.mjs start|busy|idle antigravity`.
// Real-shaped hook input goes in on stdin; the output is checked byte for byte, because in Antigravity a hook that prints `{}`
// or an unexpected key breaks the user's whole conversation: nothing to say means 0 bytes. Temp folders and invented ids only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = path.join(ROOT, 'bin', 'agent-state.mjs');
const CID = '11111111-2222-4333-8444-555555555555';
const OTHER = '11111111-2222-4333-8444-555555555556';

function sandbox(t, lang = 'en') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-state-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'),
    MYDASH_ANTIGRAVITY_DATA: path.join(root, 'agy'), MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_LANG: lang,
    MYDASH_PORT: '1' }; // a FolioPier that is not running: the hooks only read files and must not care
  for (const k of ['MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'CODEX_HOME', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_AGENT', 'TMUX', 'TMUX_PANE']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  fs.mkdirSync(env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  const ws = path.join(root, 'work', 'demoproj');
  fs.mkdirSync(ws, { recursive: true });
  return { root, env, ws, state: path.join(env.MYDASH_HOME, 'state', 'agents'), data: env.MYDASH_ANTIGRAVITY_DATA };
}
const transcriptOf = (sb, id = CID) => path.join(sb.data, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
function writeTranscript(sb, steps, id = CID) {
  const f = transcriptOf(sb, id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, steps.map(s => JSON.stringify(s)).join('\n') + '\n');
  return f;
}
const user = (i, text) => ({ step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-12T10:00:00Z', content: `<USER_REQUEST>${text}</USER_REQUEST>` });
const reply = (i, content) => ({ step_index: i, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:00:05Z', content });
const toolStep = (i, name, args) => ({ step_index: i, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-12T10:00:03Z', tool_calls: [{ name, args }] });

const payload = (sb, event, extra = {}) => ({ hookEventName: event, conversationId: CID, cwd: sb.ws, workspacePaths: [sb.ws],
  transcriptPath: transcriptOf(sb), lastUserInput: 'hello', artifactDirectoryPath: path.join(sb.root, 'artifacts'), ...extra });
const SC = { start: 'SessionStart', busy: 'PreInvocation', idle: 'Stop' };
const stopInput = (sb, extra = {}) => payload(sb, 'Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false, ...extra });
function hook(sb, event, input, extraEnv = {}) {
  const r = spawnSync(process.execPath, [STATE, event, 'antigravity'], { env: { ...sb.env, ...extraEnv }, input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'nothing on stderr');
  return r.stdout;
}
const stateFile = (sb, id = CID) => path.join(sb.state, `${id}.json`);
const readState = (sb, id = CID) => JSON.parse(fs.readFileSync(stateFile(sb, id), 'utf8'));
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const openItems = (sb, items) => writeJson(path.join(sb.env.MYDASH_HOME, 'state', 'open-items.json'), items);
const config = (sb, c) => writeJson(path.join(sb.env.MYDASH_HOME, 'config.json'), c);
// the one accepted shape for injected context
function injected(out) {
  const j = JSON.parse(out);
  assert.deepEqual(Object.keys(j), ['injectSteps']);
  assert.equal(j.injectSteps.length, 1);
  assert.deepEqual(Object.keys(j.injectSteps[0]), ['systemMessage']);
  assert.deepEqual(Object.keys(j.injectSteps[0].systemMessage), ['systemMessage']);
  assert.equal(typeof j.injectSteps[0].systemMessage.systemMessage, 'string');
  assert.equal(out, JSON.stringify(j), 'exactly one compact JSON value, nothing around it');
  return j.injectSteps[0].systemMessage.systemMessage;
}
const nudged = out => {
  const j = JSON.parse(out);
  assert.deepEqual(Object.keys(j), ['decision', 'reason']);
  assert.equal(j.decision, 'continue');
  assert.match(j.reason, /ask_question/);
  assert.equal(out, JSON.stringify(j));
  return j.reason;
};

// ---------- start ----------
test('start: writes the state file and says the rules once per conversation, as one injectSteps message', t => {
  const sb = sandbox(t);
  const out = hook(sb, 'start', payload(sb, 'SessionStart'));
  const text = injected(out);
  assert.match(text, /ask_question/);
  assert.match(text, /BypassSandbox: true/);
  assert.match(text, /WaitMsBeforeAsync/);
  assert.match(text, /approval form/);
  for (const w of ['approvals', 'todos', 'ask', 'asks', 'feedback', 'doctor']) assert.ok(text.includes(w), w);
  const s = readState(sb);
  assert.equal(s.agent, 'antigravity');
  assert.equal(s.state, 'idle');
  assert.equal(s.workspace, sb.ws);
  assert.equal(s.cwd, sb.ws);
  assert.equal(s.transcript_path, transcriptOf(sb));
  assert.ok(Math.abs(Date.parse(s.at) - Date.now()) < 60_000);
  assert.equal(s.told, true);
  // the second start (a resumed conversation): the state stays, the rules are not repeated
  assert.equal(hook(sb, 'start', payload(sb, 'SessionStart')), '');
  assert.equal(readState(sb).told, true);
});

test('start: the rules come in Chinese when the interface is Chinese; off when prompts are switched off', t => {
  const sb = sandbox(t, 'zh');
  const zh = injected(hook(sb, 'start', payload(sb, 'SessionStart')));
  assert.match(zh, /用户/);
  assert.match(zh, /ask_question/);
  assert.match(zh, /BypassSandbox: true/);
  assert.match(zh, /WaitMsBeforeAsync/);
  const off = sandbox(t);
  config(off, { prompts: { enabled: false } });
  assert.equal(hook(off, 'start', payload(off, 'SessionStart')), '');
  assert.equal(readState(off).agent, 'antigravity', 'the state is still recorded');
});

test('start: workspace is the first non-empty workspace path, else cwd, else not written at all', t => {
  const sb = sandbox(t);
  hook(sb, 'start', payload(sb, 'SessionStart', { workspacePaths: ['', path.join(sb.root, 'second'), sb.ws], cwd: path.join(sb.root, 'cwd') }));
  assert.equal(readState(sb).workspace, path.join(sb.root, 'second'));
  hook(sb, 'start', payload(sb, 'SessionStart', { conversationId: OTHER, workspacePaths: [], cwd: sb.ws }));
  assert.equal(readState(sb, OTHER).workspace, sb.ws);
  hook(sb, 'start', payload(sb, 'SessionStart', { conversationId: '11111111-2222-4333-8444-555555555557', workspacePaths: [''], cwd: '' }));
  const none = readState(sb, '11111111-2222-4333-8444-555555555557');
  assert.ok(!('workspace' in none), 'no folder is better than a made-up one');
  assert.equal(none.cwd, '');
});

test('start: the workspace the hooks recorded is what launchDir() finds', t => {
  const sb = sandbox(t);
  hook(sb, 'start', payload(sb, 'SessionStart'));
  const script = `const { launchDir } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/antigravity-store.mjs')).href)}); console.log(JSON.stringify(launchDir(${JSON.stringify(CID)})));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout), path.resolve(sb.ws));
});

// ---------- busy ----------
test('busy: invocationNum 0 records busy; with nothing open it prints nothing', t => {
  const sb = sandbox(t);
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })), '');
  const s = readState(sb);
  assert.equal(s.agent, 'antigravity');
  assert.equal(s.state, 'busy');
  assert.equal(s.workspace, sb.ws);
  assert.equal(s.transcript_path, transcriptOf(sb));
});

test('busy: any later invocation of the same turn prints nothing and writes nothing', t => {
  const sb = sandbox(t);
  openItems(sb, { 'demoproj/plan': { session: CID, project: 'demoproj', title: 'Plan', kind: 'approval', state: 'pending' } });
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 2 })), '');
  assert.ok(!fs.existsSync(stateFile(sb)), 'no state file for invocation 2');
  // and with a record already there, it is left as it was
  hook(sb, 'idle', stopInput(sb));
  const before = fs.readFileSync(stateFile(sb), 'utf8');
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 1 })), '');
  assert.equal(fs.readFileSync(stateFile(sb), 'utf8'), before);
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation')), '', 'no invocationNum at all: not the first one');
  assert.equal(fs.readFileSync(stateFile(sb), 'utf8'), before);
});

test('busy: reminders for what this conversation published, as one injectSteps message', t => {
  const sb = sandbox(t);
  openItems(sb, {
    'demoproj/plan': { session: CID, project: 'demoproj', title: 'Release plan', kind: 'approval', state: 'pending' },
    'demoproj/answered': { session: CID, project: 'demoproj', title: 'Naming', kind: 'approval', state: 'submitted', answer: 'ans123' },
    'demoproj/list': { session: CID, project: 'demoproj', title: 'Checklist', kind: 'todo' },
    'demoproj/asked': { session: CID, project: 'demoproj', title: 'Design', kind: 'todo', state: 'asked', asks: [{ id: 'q9', label: 'Item two', text: 'What does this mean?' }] },
    'other/theirs': { session: OTHER, project: 'other', title: 'Not mine', kind: 'approval', state: 'pending' },
  });
  const text = injected(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })));
  assert.match(text, /Release plan/);
  assert.match(text, /foliopier approvals close demoproj\/plan/);
  assert.match(text, /foliopier approvals demoproj\/answered/);
  assert.match(text, /foliopier approvals done ans123/);
  assert.match(text, /foliopier todos done demoproj\/list/);
  assert.match(text, /foliopier asks reply q9/);
  assert.ok(!text.includes('Not mine'));
  assert.ok(!/ask_question/.test(text), 'the rules are said at start, not on every turn');
  assert.equal(readState(sb).state, 'busy');
});

test('busy: a conversation whose publisher ended is picked up by a new one in the same project folder', t => {
  const sb = sandbox(t);
  writeJson(stateFile(sb, OTHER), { agent: 'antigravity', state: 'ended', at: new Date().toISOString() });
  openItems(sb, {
    'demoproj/answered': { session: OTHER, project: 'demoproj', title: 'Left behind', kind: 'approval', state: 'submitted', answer: 'ans55' },
    'elsewhere/answered': { session: OTHER, project: 'elsewhere', title: 'Wrong project', kind: 'approval', state: 'submitted', answer: 'ans66' },
  });
  const text = injected(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })));
  assert.match(text, /Left behind/);
  assert.ok(!text.includes('Wrong project'));
});

// ---------- idle ----------
test('idle: recorded on every Stop, fullyIdle false included', t => {
  const sb = sandbox(t);
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  assert.equal(readState(sb).state, 'busy');
  assert.equal(hook(sb, 'idle', stopInput(sb, { fullyIdle: false })), '');
  const s = readState(sb);
  assert.equal(s.state, 'idle', 'a backgrounded wait keeps fullyIdle false; waiting for idle there would never end');
  assert.equal(s.agent, 'antigravity');
  assert.equal(s.workspace, sb.ws);
  // also for a stop that is not a plain end of turn
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  assert.equal(hook(sb, 'idle', stopInput(sb, { terminationReason: 'USER_CANCELED', fullyIdle: false })), '');
  assert.equal(readState(sb).state, 'idle');
});

test('idle: a reply that ends with a plain-text question is nudged to use ask_question, and the state is still idle', t => {
  const sb = sandbox(t);
  writeTranscript(sb, [user(0, 'help'), toolStep(1, 'run_command', { CommandLine: 'ls' }), reply(2, 'I found two options. Which one do you prefer?')]);
  const out = hook(sb, 'idle', stopInput(sb));
  assert.match(nudged(out), /plain text/);
  assert.equal(readState(sb).state, 'idle');
  // Chinese question mark, and the question is in the last 500 characters of a long reply
  writeTranscript(sb, [user(0, 'x'), reply(1, 'a'.repeat(3000) + ' 你想用哪一个？')]);
  nudged(hook(sb, 'idle', stopInput(sb)));
});

test('idle: no nudge in every case the reply is not a question for the user', t => {
  const sb = sandbox(t);
  const ask = steps => { writeTranscript(sb, steps); return hook(sb, 'idle', stopInput(sb)); };
  const askWith = (extra, cfg) => { writeTranscript(sb, [user(0, 'x'), reply(1, 'Which one do you prefer?')]); if (cfg) config(sb, cfg); return hook(sb, 'idle', stopInput(sb, extra)); };
  assert.equal(ask([user(0, 'x'), reply(1, 'Done. Everything is in place.')]), '');
  assert.equal(ask([user(0, 'x'), reply(1, 'Run `what?` or see https://example.com/?q=1 and')]), '', 'question marks in code and links do not count');
  assert.equal(ask([user(0, 'x'), reply(1, 'Check ```\nx = a ? b : c\n``` then it is done.')]), '');
  assert.equal(ask([user(0, 'x'), reply(1, 'Which one do you prefer?'), reply(2, 'Never mind, I picked the first.')]), '', 'only the last reply counts');
  assert.equal(ask([user(0, 'Which one?'), reply(1, 'All done.')]), '', 'what the user wrote does not count');
  assert.equal(ask([user(0, 'x'), reply(1, 'Which one do you prefer?'), toolStep(2, 'run_command', { CommandLine: 'ls' })]), '', 'the last model step has no text');
  assert.equal(askWith({ continuationActive: true }), '', 'a continuation we asked for is never asked again');
  for (const reason of ['MAX_STEPS', 'USER_CANCELED', 'ERROR', 'TOOL_CALL', '']) assert.equal(askWith({ terminationReason: reason }), '', reason);
  assert.equal(askWith({ terminationReason: undefined }), '');
  assert.equal(askWith({}, { prompts: { chat: false } }), '', 'chat nudges switched off');
  assert.equal(askWith({}, { prompts: { enabled: false } }), '', 'prompts switched off');
  config(sb, {});
  // a pending approval form of this very conversation: the question is probably about that
  openItems(sb, { 'demoproj/plan': { session: CID, project: 'demoproj', title: 'Plan', kind: 'approval', state: 'pending' } });
  assert.equal(askWith({}), '');
  // but somebody else's form does not matter
  openItems(sb, { 'demoproj/plan': { session: OTHER, project: 'demoproj', title: 'Plan', kind: 'approval', state: 'pending' } });
  nudged(askWith({}));
  for (const file of [stateFile(sb)]) assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).state, 'idle');
});

test('idle: the reply is read from our own transcript path, never from the path in the payload', t => {
  const sb = sandbox(t);
  const elsewhere = path.join(sb.root, 'elsewhere.jsonl');
  fs.writeFileSync(elsewhere, JSON.stringify(reply(1, 'Which one do you prefer?')) + '\n');
  // no transcript under the data root: the payload's path is not used
  assert.equal(hook(sb, 'idle', stopInput(sb, { transcriptPath: elsewhere })), '');
  assert.equal(readState(sb).transcript_path, transcriptOf(sb), 'and it is not recorded either');
  // a conversation id that is not a UUID gets no path at all
  assert.equal(hook(sb, 'idle', stopInput(sb, { conversationId: '../../etc/passwd', transcriptPath: elsewhere })), '');
  assert.ok(!fs.existsSync(path.join(sb.state, '..', 'passwd.json')));
});

test('idle: only the tail of a big transcript is read', t => {
  const sb = sandbox(t);
  const f = writeTranscript(sb, [user(0, 'x'), reply(1, 'Early question that is long gone?')]);
  const filler = JSON.stringify(toolStep(2, 'run_command', { CommandLine: 'x'.repeat(2000) })) + '\n';
  fs.appendFileSync(f, filler.repeat(Math.ceil(3 * 1024 * 1024 / filler.length)));
  fs.appendFileSync(f, JSON.stringify(reply(99, 'All finished, nothing to ask.')) + '\n');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  fs.appendFileSync(f, JSON.stringify(reply(100, 'Shall I go on?')) + '\n');
  nudged(hook(sb, 'idle', stopInput(sb)));
  // a reply bigger than the whole tail window: the cut line is skipped, not misread
  fs.appendFileSync(f, JSON.stringify(reply(101, 'z'.repeat(3 * 1024 * 1024))) + '\n');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
});

// ---------- anything unexpected: nothing, exit 0 ----------
test('garbage in, nothing out: bad stdin, wrong ids, unknown events, an unwritable state folder', t => {
  const sb = sandbox(t);
  for (const ev of ['start', 'busy', 'idle']) {
    for (const input of ['', 'not json', '{}', '[]', 'null', '"x"', '42', '{"conversationId":42}', '{"conversationId":"not-a-uuid","hookEventName":"Stop"}',
      JSON.stringify({ hookEventName: 'SomethingNew', conversationId: CID, invocationNum: 0 }),
      JSON.stringify({ hookEventName: SC[ev === 'start' ? 'busy' : 'start'], conversationId: CID, invocationNum: 0 }),
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: CID, cwd: sb.ws, last_assistant_message: 'Which one?' })]) {
      assert.equal(hook(sb, ev, input, { ANTIGRAVITY_CONVERSATION_ID: CID }), '', `${ev} <- ${input.slice(0, 50)}`);
    }
  }
  assert.ok(!fs.existsSync(sb.state), 'none of that recorded anything');
  // a stray event name for this agent, and a missing one
  const r = spawnSync(process.execPath, [STATE, 'ended', 'antigravity'], { env: sb.env, input: JSON.stringify(payload(sb, 'SessionEnd')), encoding: 'utf8' });
  assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, '');
  // MYDASH_HOME is a plain file: nothing can be written, nothing is printed, exit code 0
  const blocked = path.join(sb.root, 'blocked'); fs.writeFileSync(blocked, 'x');
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }), { MYDASH_HOME: blocked }), '');
  assert.equal(hook(sb, 'idle', stopInput(sb), { MYDASH_HOME: blocked }), '');
  // with no stdin at all (a closed terminal)
  const n = spawnSync(process.execPath, [STATE, 'busy', 'antigravity'], { env: sb.env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  assert.equal(n.status, 0); assert.equal(n.stdout, ''); assert.equal(n.stderr, '');
});

test('a broken or odd transcript, config and index never produce output or an error', t => {
  const sb = sandbox(t);
  fs.mkdirSync(path.dirname(transcriptOf(sb)), { recursive: true });
  fs.writeFileSync(transcriptOf(sb), 'garbage\n{"type":"PLANNER_RESPONSE","content":5}\n{"type":"PLANNER_RESPONSE"}\n[]\n');
  fs.mkdirSync(sb.env.MYDASH_HOME, { recursive: true });
  fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'config.json'), '{not json');
  fs.mkdirSync(path.join(sb.env.MYDASH_HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'state', 'open-items.json'), '[1,2,3]');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })), '');
  assert.equal(readState(sb).state, 'busy');
  fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'state', 'open-items.json'), JSON.stringify({ a: null, b: 'x', c: { session: CID, title: 5 } }));
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
});

// ---------- the other agents are untouched ----------
test('Claude Code and Codex records keep their shape', t => {
  const sb = sandbox(t);
  const run = (event, agent, input) => spawnSync(process.execPath, [STATE, event, ...(agent ? [agent] : [])], { env: sb.env, input: JSON.stringify(input), encoding: 'utf8' });
  const a = run('busy', undefined, { session_id: 'claude-sess-1', cwd: sb.ws });
  assert.equal(a.status, 0);
  assert.match(a.stdout, /AskUserQuestion/);
  assert.deepEqual(Object.keys(readState(sb, 'claude-sess-1')).sort(), ['at', 'state', 'told']);
  const b = run('idle', 'claude', { session_id: 'claude-sess-1', last_assistant_message: 'Which one?' });
  assert.match(b.stdout, /"hookEventName":"Stop"/);
  assert.equal(readState(sb, 'claude-sess-1').state, 'busy');
  const c = run('busy', 'codex', { session_id: 'codex-sess-1', cwd: sb.ws });
  assert.match(JSON.parse(c.stdout).hookSpecificOutput.additionalContext, /request_user_input/);
  // `start` is Antigravity's; for the others it is not an event at all and means what any unknown event always meant
  const d = run('start', 'codex', { session_id: 'codex-sess-2' });
  assert.equal(d.status, 0);
  assert.equal(readState(sb, 'codex-sess-2').state, 'busy');
});

// ---------- foliopier approvals wait: busy / idle ----------
test('approvals wait sees an Antigravity conversation as busy until its Stop, fullyIdle false or not', t => {
  const sb = sandbox(t);
  const check = (extraEnv = {}) => {
    const script = `const { agentBusy, backgroundSession } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/feedback.mjs')).href)}); console.log(JSON.stringify({ session: backgroundSession(), busy: agentBusy(backgroundSession()) }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: CID, ...extraEnv }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(check(), { session: CID, busy: false }, 'no hooks yet: not busy');
  // only a canonical lowercase UUID is an Antigravity id (ruling P22): anything else is no session at all
  for (const odd of ['5D2E9A41-7C3B-4E8F-A1D6-0B9C8E7F6A52', ` ${CID}`, `${CID}x`, 'not-a-conversation-id']) assert.deepEqual(check({ ANTIGRAVITY_CONVERSATION_ID: odd }), { busy: false }, odd);
  writeTranscript(sb, [user(0, 'go')]);
  hook(sb, 'start', payload(sb, 'SessionStart'));
  assert.equal(check().busy, false, 'started but no turn running');
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  assert.deepEqual(check(), { session: CID, busy: true });
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 1 }));
  assert.equal(check().busy, true, 'still the same turn');
  // the turn ends while a backgrounded wait still runs: fullyIdle is false, but the wait must be able to finish
  hook(sb, 'idle', stopInput(sb, { fullyIdle: false }));
  assert.equal(check().busy, false);
  // a turn that was cut off without a Stop: busy goes stale after 15 minutes without a sign of life
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  const old = new Date(Date.now() - 20 * 60_000);
  fs.utimesSync(stateFile(sb), old, old); fs.utimesSync(transcriptOf(sb), old, old);
  assert.equal(check().busy, false);
  fs.utimesSync(transcriptOf(sb), new Date(), new Date());
  assert.equal(check().busy, true, 'the conversation is still writing');
});

// ---------- fix round 1: failures around an otherwise eligible nudge or injection ----------
const eligibleReply = sb => writeTranscript(sb, [user(0, 'x'), reply(1, 'Which one do you prefer?')]);
const pendingForm = (session = CID) => ({ 'demoproj/plan': { session, project: 'demoproj', title: 'Plan', kind: 'approval', state: 'pending' } });

test('when the state cannot be recorded nothing is said: no rule at start, no reminder, no nudge', t => {
  const sb = sandbox(t);
  // state/agents exists as a plain file, so the record cannot be written; everything else is fine and the reply is a question
  fs.mkdirSync(path.join(sb.env.MYDASH_HOME, 'state'), { recursive: true });
  fs.writeFileSync(sb.state, 'x');
  eligibleReply(sb);
  openItems(sb, pendingForm());
  assert.equal(hook(sb, 'start', payload(sb, 'SessionStart')), '');
  assert.equal(hook(sb, 'start', payload(sb, 'SessionStart')), '', 'and so the rule is not injected a second time either');
  assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })), '');
  openItems(sb, {});
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  // the same inputs with a writable state folder do speak
  fs.rmSync(sb.state);
  injected(hook(sb, 'start', payload(sb, 'SessionStart')));
  nudged(hook(sb, 'idle', stopInput(sb)));
});

test('a damaged approval index cannot stop idle from being recorded, and never makes a nudge', t => {
  const sb = sandbox(t);
  eligibleReply(sb);
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  const index = path.join(sb.env.MYDASH_HOME, 'state', 'open-items.json');
  for (const body of ['{not json', '[1,2,3]', 'null', '"x"']) {
    hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
    fs.writeFileSync(index, body);
    assert.equal(hook(sb, 'idle', stopInput(sb)), '', body);
    assert.equal(readState(sb).state, 'idle', `idle recorded with the index ${body}`);
  }
  // an index that is a folder (unreadable)
  fs.rmSync(index); fs.mkdirSync(index);
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  assert.equal(readState(sb).state, 'idle');
  fs.rmdirSync(index);
  // null / odd entries are ignored: idle is recorded and the question is still nudged; reminders still come
  openItems(sb, { a: null, b: 'x', c: 5, d: [], ...pendingForm(OTHER) });
  hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }));
  nudged(hook(sb, 'idle', stopInput(sb)));
  assert.equal(readState(sb).state, 'idle');
  openItems(sb, { a: null, b: 'x', ...pendingForm() });
  assert.match(injected(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 }))), /Plan/);
});

test('an unreadable config means no nudge (idle still recorded); a missing one is just the defaults', t => {
  const sb = sandbox(t);
  eligibleReply(sb);
  const cfgFile = path.join(sb.env.MYDASH_HOME, 'config.json');
  fs.mkdirSync(sb.env.MYDASH_HOME, { recursive: true });
  for (const body of ['{not json', '[]', 'null', '42', '{"prompts":"off"}', '{"prompts":[]}', '{"prompts":null}', '{"prompts":0}', '{"prompts":false}', '{"prompts":true}']) {
    fs.writeFileSync(cfgFile, body);
    assert.equal(hook(sb, 'idle', stopInput(sb)), '', body);
    assert.equal(readState(sb).state, 'idle');
  }
  fs.rmSync(cfgFile); fs.mkdirSync(cfgFile); // a folder where the file should be
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  fs.rmdirSync(cfgFile);
  nudged(hook(sb, 'idle', stopInput(sb)));
  fs.writeFileSync(cfgFile, '{"prompts":{"enabled":true,"chat":true}}');
  nudged(hook(sb, 'idle', stopInput(sb)));
});

test('a half-written final transcript line means no nudge, not an earlier reply', t => {
  const sb = sandbox(t);
  const f = writeTranscript(sb, [user(0, 'x'), reply(1, 'Which one do you prefer?')]);
  nudged(hook(sb, 'idle', stopInput(sb)));
  fs.appendFileSync(f, '{"step_index":2,"source":"MODEL","type":"PLANNER_RESP');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
  fs.appendFileSync(f, '\n\n  \n');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '', 'trailing blank lines do not hide it');
  assert.equal(readState(sb).state, 'idle');
});

test('the conditions are strict: invocationNum is the number 0, continuationActive is the boolean false', t => {
  const sb = sandbox(t);
  openItems(sb, pendingForm());
  for (const n of ['0', null, undefined, 0.5, -1, false, [], [0], {}, 1]) {
    assert.equal(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: n })), '', JSON.stringify(n));
    assert.ok(!fs.existsSync(stateFile(sb)), `no state write for ${JSON.stringify(n)}`);
  }
  injected(hook(sb, 'busy', payload(sb, 'PreInvocation', { invocationNum: 0 })));
  eligibleReply(sb);
  openItems(sb, {}); // no pending form of this conversation: only continuationActive can decide below
  nudged(hook(sb, 'idle', stopInput(sb)));
  for (const c of [true, null, undefined, 'false', 0, 1, [], {}, '']) {
    const input = stopInput(sb, { continuationActive: c });
    if (c === undefined) delete input.continuationActive;
    assert.equal(hook(sb, 'idle', input), '', `continuationActive ${JSON.stringify(c)}`);
    assert.equal(readState(sb).state, 'idle');
  }
  nudged(hook(sb, 'idle', stopInput(sb, { continuationActive: false })));
});

test('a malformed prompts setting only switches the nudge off: the language and the other settings stay', t => {
  const sb = sandbox(t, '');
  delete sb.env.MYDASH_LANG; // the language comes from config.json here
  const cfgFile = path.join(sb.env.MYDASH_HOME, 'config.json');
  eligibleReply(sb);
  for (const prompts of [null, 'off', [], 0, false]) {
    writeJson(cfgFile, { lang: 'zh', prompts });
    assert.equal(hook(sb, 'idle', stopInput(sb)), '', JSON.stringify(prompts));
    assert.match(injected(hook(sb, 'start', payload(sb, 'SessionStart', { conversationId: OTHER }))), /用户/, 'the rule is still in Chinese');
    fs.rmSync(stateFile(sb, OTHER));
  }
  writeJson(cfgFile, { lang: 'zh' });
  assert.match(nudged(hook(sb, 'idle', stopInput(sb))), /用户/);
  // a config that is not an object at all falls back to the defaults (English), without a nudge
  fs.writeFileSync(cfgFile, '[]');
  assert.equal(hook(sb, 'idle', stopInput(sb)), '');
});

test('the nudge is in the configured language', t => {
  const zh = sandbox(t, 'zh');
  eligibleReply(zh);
  const reason = nudged(hook(zh, 'idle', stopInput(zh)));
  assert.match(reason, /用户/);
  const en = sandbox(t, 'en');
  eligibleReply(en);
  assert.match(nudged(hook(en, 'idle', stopInput(en))), /Your reply ends/);
});

// Round 5 (ruling P22): only a canonical lower-case UUID is an Antigravity conversation id; any other spelling is ignored
test('an upper-case conversation id, from the hook input or the environment, is not an Antigravity id', t => {
  const sb = sandbox(t);
  const UP = 'ABCDEF11-2222-4333-8444-55555555AAAA';
  openItems(sb, { 'demoproj/plan': { session: UP, project: 'demoproj', title: 'Spelled upper', kind: 'approval', state: 'pending' } });
  for (const [event, name] of Object.entries(SC)) assert.equal(hook(sb, event, payload(sb, name, { conversationId: UP, invocationNum: 0 })), '', `${event}: nothing printed`);
  assert.ok(!fs.existsSync(sb.state) || fs.readdirSync(sb.state).length === 0, 'nothing written');
  const script = `const a = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/agents.mjs')).href)}), s = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/antigravity-store.mjs')).href)});
    console.log(JSON.stringify({ agent: a.currentAgent(), current: a.currentSessionId(), launch: s.launchDir(process.env.ANTIGRAVITY_CONVERSATION_ID), path: s.transcriptPath(process.env.ANTIGRAVITY_CONVERSATION_ID) }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: UP }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { agent: 'antigravity', current: null, launch: null, path: null });
});
