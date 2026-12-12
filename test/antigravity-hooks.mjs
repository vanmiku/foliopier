// `foliopier integrate antigravity`: rules in GEMINI.md, the skill link and the hooks in hooks.json, reversible like the other agents.
// Everything runs in a child process with a temp HOME, MYDASH_HOME, MYDASH_ANTIGRAVITY_HOME and MYDASH_ANTIGRAVITY_DATA:
// the real ~/.gemini is never touched (these tests also check that Gemini CLI's own files next to the config folder stay alone).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-agy-hooks-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'),
    MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CODEX_HOME: path.join(root, 'codex'),
    MYDASH_ANTIGRAVITY_HOME: path.join(root, 'antigravity-config'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'antigravity-data'), MYDASH_LANG: 'en' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'ANTIGRAVITY_CONVERSATION_ID']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  fs.mkdirSync(env.MYDASH_ANTIGRAVITY_DATA, { recursive: true }); // Antigravity "is installed"
  // the installed copy (HOME/app) is this checkout, so the scripts the hooks name really exist and can be run (a link/junction: removing the temp folder removes only the link)
  fs.mkdirSync(env.MYDASH_HOME, { recursive: true });
  fs.symlinkSync(ROOT, path.join(env.MYDASH_HOME, 'app'), process.platform === 'win32' ? 'junction' : 'dir');
  return { root, env, home: env.MYDASH_ANTIGRAVITY_HOME, hooks: path.join(env.MYDASH_ANTIGRAVITY_HOME, 'hooks.json'), doc: path.join(env.MYDASH_ANTIGRAVITY_HOME, 'GEMINI.md'), app: path.join(env.MYDASH_HOME, 'app') };
}
// Run a snippet (ES module, top-level await) in the sandbox; its stdout must be one JSON value.
function run(sb, script, extraEnv = {}) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', 'nothing on stderr');
  return JSON.parse(r.stdout);
}
const integrate = (sb, opts = {}) => run(sb, `const { integrate } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(integrate('antigravity', ${JSON.stringify(opts)})));`);
const remove = sb => integrate(sb, { remove: true });
const refresh = sb => run(sb, `const { refresh } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(refresh('antigravity')));`);
const status = sb => run(sb, `const { status } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(status('antigravity')));`);
const health = sb => run(sb, `const { hookHealth } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(hookHealth('antigravity')));`);
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const MATCHER = '^(ask_question|run_command|write_file|edit_file)$';
const USER_SET = { mine: { Stop: [{ type: 'command', command: 'other-tool stop', timeout: 3 }], PreToolUse: [{ matcher: '^run_command$', hooks: [{ type: 'command', command: 'other-tool guard', timeout: 9 }] }] } };

test('integrate writes the two rule blocks, the skill link and the four hooks, in the shapes Antigravity reads', t => {
  const sb = sandbox(t);
  integrate(sb);
  const doc = fs.readFileSync(sb.doc, 'utf8');
  assert.equal((doc.match(/<!-- mydash:begin -->/g) || []).length, 1);
  assert.equal((doc.match(/<!-- mydash:decide:begin -->/g) || []).length, 1);
  assert.match(doc, /ask_question/);
  assert.match(doc, /BypassSandbox: true/);
  assert.match(doc, /WaitMsBeforeAsync/);
  const link = path.join(sb.home, 'skills', 'mydash');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(path.resolve(path.dirname(link), fs.readlinkSync(link)), path.join(sb.app, 'skills', 'mydash'));
  const j = readJson(sb.hooks);
  assert.deepEqual(Object.keys(j), ['foliopier'], 'the only top-level key is our named set');
  const set = j.foliopier;
  assert.deepEqual(Object.keys(set).sort(), ['PreInvocation', 'PreToolUse', 'SessionStart', 'Stop']);
  const node = h => h.command.match(/^"([^"]+)" "([^"]+)" (.*)$/);
  const flat = { SessionStart: 'start antigravity', PreInvocation: 'busy antigravity', Stop: 'idle antigravity' };
  for (const [ev, args] of Object.entries(flat)) {
    assert.equal(set[ev].length, 1, ev);
    const h = set[ev][0]; // flat handler list
    assert.equal(h.type, 'command'); assert.equal(h.timeout, 5); assert.equal(h.matcher, undefined); assert.equal(h.hooks, undefined);
    const m = node(h); assert.equal(m[2], path.join(sb.app, 'bin', 'agent-state.mjs')); assert.equal(m[3], args);
  }
  assert.equal(set.PreToolUse.length, 1);
  const g = set.PreToolUse[0]; // { matcher, hooks: [...] }
  assert.equal(g.matcher, MATCHER);
  assert.equal(g.hooks.length, 1);
  assert.equal(g.hooks[0].type, 'command'); assert.equal(g.hooks[0].timeout, 600);
  const m = node(g.hooks[0]); assert.equal(m[2], path.join(sb.app, 'bin', 'agent-ask.mjs')); assert.equal(m[3], 'antigravity');
  assert.ok(fs.readFileSync(sb.hooks, 'utf8').endsWith('\n'));
  assert.equal(status(sb).integrated, true);
});

test('the user\'s own hooks.json and GEMINI.md are kept, and remove brings both back byte for byte', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  // a 4-space indent and no final newline: written back exactly like that
  const userHooks = JSON.stringify(USER_SET, null, 4);
  const userDoc = '# my rules\n\n- be brief';
  fs.writeFileSync(sb.hooks, userHooks); fs.writeFileSync(sb.doc, userDoc);
  const dry = integrate(sb, { dryRun: true }).map(p => p.action);
  assert.equal(fs.readFileSync(sb.hooks, 'utf8'), userHooks, 'a dry run writes nothing');
  assert.ok(!fs.existsSync(path.join(sb.home, 'skills')));
  const plan = integrate(sb).map(p => p.action);
  assert.deepEqual(dry, plan);
  assert.ok(plan.includes('append-block') && plan.includes('link') && plan.includes('add-hooks'));
  const j = readJson(sb.hooks);
  assert.deepEqual(j.mine, USER_SET.mine, 'every other top-level set is untouched');
  assert.deepEqual(Object.keys(j), ['mine', 'foliopier']);
  assert.ok(fs.readFileSync(sb.hooks, 'utf8').includes('\n    "mine"'), 'the file keeps its own indentation');
  assert.ok(!fs.readFileSync(sb.hooks, 'utf8').endsWith('\n'), 'and its missing final newline');
  assert.ok(fs.readFileSync(sb.doc, 'utf8').startsWith(userDoc));
  assert.ok(!integrate(sb).map(p => p.action).includes('add-hooks'), 'a second run adds nothing again');
  const removed = remove(sb).map(p => p.action);
  assert.ok(removed.includes('remove-block') && removed.includes('unlink') && removed.includes('remove-hooks'));
  assert.ok(fs.readFileSync(sb.hooks).equals(Buffer.from(userHooks)), 'hooks.json is back to the original bytes');
  assert.ok(fs.readFileSync(sb.doc).equals(Buffer.from(userDoc)), 'GEMINI.md is back to the original bytes');
  assert.deepEqual(fs.readdirSync(sb.home).sort(), ['GEMINI.md', 'hooks.json'], 'nothing of ours is left, not even the empty skills folder');
  assert.equal(status(sb).integrated, false);
});

test('files we created are deleted again on remove', t => {
  const sb = sandbox(t);
  integrate(sb); remove(sb);
  assert.deepEqual(fs.readdirSync(sb.home), []);
  assert.ok(!fs.existsSync(sb.hooks) && !fs.existsSync(sb.doc));
});

test('a user\'s own "foliopier" hook set, even an empty one, is kept; ours is added next to theirs and only ours removed', t => {
  for (const own of [{}, { Stop: [{ type: 'command', command: 'my-stop.sh', timeout: 2 }] }]) {
    const sb = sandbox(t);
    fs.mkdirSync(sb.home, { recursive: true });
    const user = JSON.stringify({ foliopier: own, other: { SessionStart: [] } }, null, 2) + '\n';
    fs.writeFileSync(sb.hooks, user);
    integrate(sb);
    const set = readJson(sb.hooks).foliopier;
    assert.ok(set.SessionStart && set.PreToolUse);
    if (own.Stop) assert.deepEqual(set.Stop.map(h => h.command).filter(c => !/agent-state/.test(c)), ['my-stop.sh'], 'their handler stays in place');
    remove(sb);
    assert.equal(fs.readFileSync(sb.hooks, 'utf8'), user);
  }
});

test('when the user deletes one of our hooks, refresh does not add it back and doctor does not count it missing', t => {
  const sb = sandbox(t);
  integrate(sb);
  const j = readJson(sb.hooks); delete j.foliopier.Stop; fs.writeFileSync(sb.hooks, JSON.stringify(j, null, 2) + '\n');
  assert.equal(status(sb).hooks, 'ok', 'a hook the user removed is not "missing"');
  assert.equal(health(sb).complete, true);
  const r = refresh(sb);
  assert.deepEqual(r.changes, [], 'nothing to do');
  assert.deepEqual(Object.keys(readJson(sb.hooks).foliopier).sort(), ['PreInvocation', 'PreToolUse', 'SessionStart']);
  // a hook that was never installed is still added on update (a new version brings new hooks)
  const st = path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json');
  const rec = readJson(st); rec.antigravity.hookIds = rec.antigravity.hookIds.filter(e => e !== 'PreInvocation'); fs.writeFileSync(st, JSON.stringify(rec));
  const j2 = readJson(sb.hooks); delete j2.foliopier.PreInvocation; fs.writeFileSync(sb.hooks, JSON.stringify(j2, null, 2) + '\n');
  assert.equal(status(sb).hooks, 'missing');
  assert.ok(refresh(sb).changes.length > 0);
  assert.ok(readJson(sb.hooks).foliopier.PreInvocation, 'the one that was never recorded comes back');
  assert.equal(readJson(sb.hooks).foliopier.Stop, undefined, 'the one the user removed still does not');
});

test('status and hookHealth report five items, permissions are not applicable, and a moved node asks for an update', t => {
  const sb = sandbox(t);
  const before = status(sb);
  assert.deepEqual(Object.keys(before), ['agent', 'present', 'doc', 'decide', 'skill', 'permissions', 'hooks', 'missing', 'integrated']);
  assert.equal(before.present, true);
  assert.equal(before.permissions, 'n/a');
  assert.deepEqual(before.missing, ['publish-rule', 'decide-rule', 'skill', 'hooks'], 'n/a is not counted as missing');
  assert.equal(health(sb), null, 'no hook health before the hooks are installed');
  integrate(sb);
  const s = status(sb);
  assert.equal(s.integrated, true); assert.deepEqual(s.missing, []);
  assert.equal(s.doc, 'block'); assert.equal(s.decide, 'block'); assert.equal(s.skill, 'ours'); assert.equal(s.hooks, 'ok');
  const h = health(sb);
  assert.equal(h.complete, true); assert.deepEqual(h.missing, []); assert.deepEqual(h.problems, []); assert.equal(h.untrusted, null);
  // doctor's "a hook points to a file that no longer exists"
  const j = readJson(sb.hooks);
  j.foliopier.Stop[0].command = j.foliopier.Stop[0].command.replace(/^"[^"]*"/, `"${path.join(sb.root, 'gone', 'node')}"`);
  fs.writeFileSync(sb.hooks, JSON.stringify(j, null, 2) + '\n');
  const moved = health(sb);
  assert.equal(moved.complete, false, 'a different node path means the hooks need updating');
  assert.ok(moved.missing.includes(path.join(sb.root, 'gone', 'node')));
  assert.equal(status(sb).hooks, 'missing');
  const r = refresh(sb);
  assert.ok(r.changes.some(c => c.file === sb.hooks));
  assert.equal(health(sb).complete, true);
  assert.equal(readJson(sb.hooks).foliopier.Stop.length, 1, 'replaced in place, not duplicated');
});

test('"installed" means Antigravity\'s data folder exists, and Gemini CLI\'s own files are never touched', t => {
  const sb = sandbox(t);
  const gem = path.join(sb.env.HOME, '.gemini'); fs.mkdirSync(path.join(gem, 'config'), { recursive: true });
  fs.writeFileSync(path.join(gem, 'GEMINI.md'), '# gemini cli\n'); fs.writeFileSync(path.join(gem, 'settings.json'), '{ "theme": "x" }\n');
  const snap = () => ['GEMINI.md', 'settings.json'].map(f => fs.readFileSync(path.join(gem, f), 'utf8'));
  const before = snap();
  fs.rmSync(sb.env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  assert.equal(status(sb).present, false);
  fs.mkdirSync(sb.env.MYDASH_ANTIGRAVITY_DATA);
  assert.equal(status(sb).present, true);
  // the default config folder is ~/.gemini/config (not ~/.gemini itself)
  const dflt = run(sb, `const { agentHomes } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(agentHomes().antigravity));`, { MYDASH_ANTIGRAVITY_HOME: '' });
  assert.equal(dflt, path.join(gem, 'config'));
  integrate(sb, { }); integrate(sb); remove(sb);
  run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('antigravity'); integrate('antigravity', { remove: true }); console.log('{}');`, { MYDASH_ANTIGRAVITY_HOME: path.join(gem, 'config') });
  assert.deepEqual(snap(), before);
  assert.deepEqual(fs.readdirSync(path.join(gem, 'config')), [], 'and nothing is left in the config folder either');
  assert.ok(!fs.existsSync(path.join(gem, 'config', 'config.json')), 'no permission grants are written');
});

test('--no-hooks installs the rules and skill only; a hooks.json in an unexpected shape is left alone', t => {
  const sb = sandbox(t);
  integrate(sb, { hooks: false });
  assert.ok(!fs.existsSync(sb.hooks));
  assert.equal(status(sb).hooks, 'off');
  remove(sb);
  const sb2 = sandbox(t);
  fs.mkdirSync(sb2.home, { recursive: true });
  for (const body of ['{ not json', '[]', '{ "foliopier": "oops" }']) {
    fs.writeFileSync(sb2.hooks, body);
    const plan = integrate(sb2);
    assert.ok(plan.some(p => p.file === sb2.hooks && p.action === 'skip'), body);
    assert.equal(fs.readFileSync(sb2.hooks, 'utf8'), body);
    remove(sb2);
    assert.equal(fs.readFileSync(sb2.hooks, 'utf8'), body);
  }
});

// The safety rule of this task: in Antigravity a hook that prints `{}` (or any JSON it does not expect) denies every tool call.
// Until the real hooks land, every command we install must print nothing at all and exit 0, whatever the event and whatever stdin holds.
test('every installed hook command prints nothing and exits 0, for any event and any input', t => {
  const sb = sandbox(t);
  integrate(sb);
  const set = readJson(sb.hooks).foliopier;
  const commands = [...set.SessionStart, ...set.PreInvocation, ...set.Stop, ...set.PreToolUse[0].hooks].map(h => h.command);
  assert.equal(commands.length, 4);
  const cid = '11111111-2222-4333-8444-555555555555';
  const inputs = [
    '', 'not json', '{}', '[]', 'null',
    JSON.stringify({ hookEventName: 'SessionStart', conversationId: cid, cwd: sb.root, workspacePaths: [sb.root] }),
    JSON.stringify({ hookEventName: 'PreInvocation', conversationId: cid, invocationNum: 1, lastUserInput: 'hi' }),
    JSON.stringify({ hookEventName: 'Stop', conversationId: cid, terminationReason: 'done', fullyIdle: true, continuationActive: false }),
    JSON.stringify({ hookEventName: 'PreToolUse', conversationId: cid, stepIdx: 3, toolCall: { id: 'a', name: 'ask_question', args: { questions: [{ question: 'Q?', options: ['a', 'b'] }] } } }),
    JSON.stringify({ hookEventName: 'PreToolUse', conversationId: cid, toolCall: { id: 'b', name: 'run_command', args: { CommandLine: 'rm -rf x', BypassSandbox: true } } }),
    JSON.stringify({ hookEventName: 'PreToolUse', conversationId: cid, toolCall: { id: 'c', name: 'write_file', args: { Path: '/x', Content: 'y' } } }),
    JSON.stringify({ hookEventName: 'SomethingNew', conversationId: cid }),
    // the field names the Claude Code / Codex hooks use: without the early exit these would make agent-state.mjs write a reminder and a state file
    JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: cid, cwd: sb.root }),
    JSON.stringify({ hook_event_name: 'Stop', session_id: cid, last_assistant_message: 'Which one?' }),
    JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: cid, tool_name: 'Bash', tool_input: { description: 'x' } }),
  ];
  const env = { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: cid, MYDASH_PORT: '1' }; // a FolioPier that is not running
  for (const command of commands) {
    for (const input of inputs) {
      const r = spawnSync(command, { env, shell: true, input, encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, `${command} <- ${input.slice(0, 40)}: ${r.stderr}`);
      assert.equal(r.stdout, '', `${command} <- ${input.slice(0, 40)}`);
    }
  }
  // and the scripts themselves, called the way the commands call them (also with no stdin at all)
  for (const [script, args] of [['agent-state.mjs', ['start', 'antigravity']], ['agent-state.mjs', ['busy', 'antigravity']], ['agent-state.mjs', ['idle', 'antigravity']], ['agent-ask.mjs', ['antigravity']]]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', script), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, script + args.join(' ') + r.stderr);
    assert.equal(r.stdout, '', script + args.join(' '));
  }
  assert.ok(!fs.existsSync(path.join(sb.env.MYDASH_HOME, 'state', 'agents')), 'and they record nothing yet');
});
