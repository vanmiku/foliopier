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
    MYDASH_ANTIGRAVITY_HOME: path.join(root, 'antigravity-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'antigravity-data'), MYDASH_LANG: 'en' };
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
  run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('antigravity'); integrate('antigravity', { remove: true }); console.log('{}');`, { MYDASH_ANTIGRAVITY_HOME: path.join(gem, 'config'), MYDASH_AGENT_HOMES: path.join(gem, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(gem, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(gem, 'workbuddy-ai') });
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
// Every command we install must print nothing at all and exit 0, whatever the event and whatever stdin holds. The one exception is the
// state hook's own SessionStart, which says the rules once as a single injectSteps message (test/antigravity-state.mjs covers the rest).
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
    // the field names the Claude Code / Codex hooks use: for an Antigravity hook these are not its input at all
    JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: cid, cwd: sb.root }),
    JSON.stringify({ hook_event_name: 'Stop', session_id: cid, last_assistant_message: 'Which one?' }),
    JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: cid, tool_name: 'Bash', tool_input: { description: 'x' } }),
  ];
  const env = { ...sb.env, ANTIGRAVITY_CONVERSATION_ID: cid, MYDASH_PORT: '1' }; // a FolioPier that is not running
  for (const command of commands) {
    for (const input of inputs) {
      const r = spawnSync(command, { env, shell: true, input, encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, `${command} <- ${input.slice(0, 40)}: ${r.stderr}`);
      const rules = /agent-state\.mjs"? start antigravity/.test(command) && input.includes('"SessionStart"') && input.includes('"conversationId"');
      if (!rules) assert.equal(r.stdout, '', `${command} <- ${input.slice(0, 40)}`);
      else assert.deepEqual(Object.keys(JSON.parse(r.stdout)), ['injectSteps'], 'the rules, once, in the one accepted shape');
    }
  }
  // and the scripts themselves, called the way the commands call them (also with no stdin at all)
  for (const [script, args] of [['agent-state.mjs', ['start', 'antigravity']], ['agent-state.mjs', ['busy', 'antigravity']], ['agent-state.mjs', ['idle', 'antigravity']], ['agent-ask.mjs', ['antigravity']]]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', script), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, script + args.join(' ') + r.stderr);
    assert.equal(r.stdout, '', script + args.join(' '));
  }
});

// ---------- fix round 1 ----------
const stateOf = sb => readJson(path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json'));
const trySymlink = (target, file) => { try { fs.symlinkSync(target, file); return true; } catch { return false; } };

test('other top-level hook sets stay equal (deep) through install, refresh and remove, even in unusual formatting', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const other = { mine: { Stop: [{ type: 'command', command: 'other-tool stop', timeout: 3 }] }, zzz: { PreToolUse: [{ matcher: '^x$', hooks: [{ type: 'command', command: 'z' }] }], Odd: 'text', N: null } };
  // 4-space indent, a compact inner set on one line, CRLF line ends, a BOM: none of it is what JSON.stringify would pick
  const raw = '﻿{\r\n    "mine": {"Stop":[{"type":"command","command":"other-tool stop","timeout":3}]},\r\n    "zzz": ' + JSON.stringify(other.zzz) + '\r\n}\r\n';
  fs.writeFileSync(sb.hooks, raw);
  integrate(sb);
  const after = fs.readFileSync(sb.hooks, 'utf8');
  assert.ok(after.startsWith('﻿'), 'the BOM is kept');
  assert.ok(after.includes('\r\n') && !/[^\r]\n/.test(after), 'CRLF line ends are kept');
  assert.ok(after.includes('\n    "mine"'), 'the 4-space indent is kept');
  const parse = s => JSON.parse(s.replace(/^﻿/, ''));
  assert.deepEqual({ mine: parse(after).mine, zzz: parse(after).zzz }, other);
  // an older version's hook (different node path) gets refreshed in place
  const j = parse(after); j.foliopier.Stop[0].command = j.foliopier.Stop[0].command.replace(/^"[^"]*"/, '"/old/node"');
  fs.writeFileSync(sb.hooks, '﻿' + JSON.stringify(j, null, 4).replace(/\n/g, '\r\n') + '\r\n');
  assert.ok(refresh(sb).changes.length > 0);
  assert.deepEqual({ mine: parse(fs.readFileSync(sb.hooks, 'utf8')).mine, zzz: parse(fs.readFileSync(sb.hooks, 'utf8')).zzz }, other);
  remove(sb);
  const gone = fs.readFileSync(sb.hooks, 'utf8');
  assert.deepEqual(parse(gone), other, 'after remove the file holds exactly the user\'s sets');
  assert.ok(gone.startsWith('﻿'));
});

test('events in our set that are not ours survive install, refresh and remove, and only event keys we created are deleted', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  // PostInvocation: [] is theirs and empty; Stop: [] is theirs and is also an event we install into; Custom is not even a list
  const user = { foliopier: { PostInvocation: [], Stop: [], Custom: 'text', Other: { a: 1 } } };
  fs.writeFileSync(sb.hooks, JSON.stringify(user, null, 2) + '\n');
  integrate(sb);
  let set = readJson(sb.hooks).foliopier;
  assert.deepEqual([set.PostInvocation, set.Custom, set.Other], [[], 'text', { a: 1 }], 'their events are untouched');
  assert.equal(set.Stop.length, 1);
  assert.deepEqual(stateOf(sb).antigravity.createdHookEvents.sort(), ['PreInvocation', 'PreToolUse', 'SessionStart'], 'Stop existed, so it is not ours to delete');
  const j = readJson(sb.hooks); j.foliopier.Stop[0].command = j.foliopier.Stop[0].command.replace(/^"[^"]*"/, '"/old/node"'); fs.writeFileSync(sb.hooks, JSON.stringify(j, null, 2) + '\n');
  refresh(sb);
  set = readJson(sb.hooks).foliopier;
  assert.deepEqual([set.PostInvocation, set.Custom, set.Other], [[], 'text', { a: 1 }]);
  remove(sb);
  assert.deepEqual(readJson(sb.hooks), user, 'back to exactly what the user had, including their empty Stop list');
});

test('a user-added event survives a moved-node refresh, and a user handler in our matcher group survives', t => {
  const sb = sandbox(t);
  integrate(sb);
  const j = readJson(sb.hooks);
  j.foliopier.PostInvocation = [{ type: 'command', command: 'my-post.sh', timeout: 2 }];
  // a user's handler in the very same matcher group as ours
  j.foliopier.PreToolUse[0].hooks.push({ type: 'command', command: 'my-guard.sh', timeout: 9 });
  j.foliopier.Stop[0].command = j.foliopier.Stop[0].command.replace(/^"[^"]*"/, '"/old/node"');
  fs.writeFileSync(sb.hooks, JSON.stringify(j, null, 2) + '\n');
  assert.ok(refresh(sb).changes.length > 0);
  let set = readJson(sb.hooks).foliopier;
  assert.deepEqual(set.PostInvocation, [{ type: 'command', command: 'my-post.sh', timeout: 2 }]);
  assert.ok(!set.Stop[0].command.includes('/old/node'));
  const guards = set.PreToolUse.flatMap(g => g.hooks).map(h => h.command);
  assert.ok(guards.includes('my-guard.sh'), 'their handler is still there');
  assert.equal(guards.filter(c => /agent-ask/.test(c)).length, 1, 'ours is there exactly once');
  assert.equal(health(sb).complete, true);
  remove(sb);
  set = readJson(sb.hooks).foliopier;
  assert.deepEqual(set.PostInvocation, [{ type: 'command', command: 'my-post.sh', timeout: 2 }]);
  assert.deepEqual(set.PreToolUse.flatMap(g => g.hooks).map(h => h.command), ['my-guard.sh']);
  assert.deepEqual(Object.keys(set).sort(), ['PostInvocation', 'PreToolUse'], 'only the events we created and emptied are gone');
});

test('an event of ours with an incompatible shape leaves the file untouched and is reported, not thrown', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const body = JSON.stringify({ foliopier: { Stop: 'not a list' }, mine: { Stop: [] } }, null, 2) + '\n';
  fs.writeFileSync(sb.hooks, body);
  const plan = integrate(sb);
  assert.ok(plan.some(p => p.file === sb.hooks && p.action === 'skip'), JSON.stringify(plan));
  assert.ok(!plan.some(p => p.action === 'add-hooks'));
  assert.equal(fs.readFileSync(sb.hooks, 'utf8'), body);
  assert.equal(status(sb).hooks, 'missing');
  assert.equal(refresh(sb).changes.length, 0);
});

test('a hooks.json that cannot be read after install is reported, never rewritten, and keeps the records so a later remove still cleans up', t => {
  const sb = sandbox(t);
  integrate(sb);
  const good = fs.readFileSync(sb.hooks, 'utf8');
  for (const broken of ['{ "foliopier": { ', '[]', '{"foliopier": 5}']) {
    fs.writeFileSync(sb.hooks, broken);
    const s = status(sb);
    assert.equal(s.hooks, 'unreadable', broken);
    assert.equal(s.integrated, false);
    assert.ok(s.missing.includes('hooks'));
    const h = health(sb);
    assert.equal(h.complete, false, broken);
    assert.equal(h.blocked, true);
    assert.match(h.problems[0], /not valid JSON|not in the shape/);
    assert.deepEqual(refresh(sb).changes.filter(c => c.file === sb.hooks), []);
    assert.equal(fs.readFileSync(sb.hooks, 'utf8'), broken, 'refresh does not rewrite it');
    const plan = remove(sb);
    assert.ok(plan.some(p => p.file === sb.hooks && p.action === 'skip'), 'remove skips it');
    assert.equal(fs.readFileSync(sb.hooks, 'utf8'), broken);
    const rec = stateOf(sb).antigravity;
    assert.equal(rec.hooksAdded, true, 'the ownership record is kept');
    assert.ok(rec.hookIds && rec.createdHookEvents);
    // the rules and skill were removed by that remove; put everything back so the next round starts from a full install
    integrate(sb, { hooks: false }); fs.writeFileSync(sb.hooks, good);
    integrate(sb);
  }
  // once the file is fixed, a remove cleans up for real
  fs.writeFileSync(sb.hooks, '{ nope');
  remove(sb);
  fs.writeFileSync(sb.hooks, good);
  remove(sb);
  assert.deepEqual(fs.readdirSync(sb.home), [], 'everything we wrote is gone');
  assert.equal(stateOf(sb).antigravity, undefined);
});

test('a hooks.json with a UTF-8 BOM is read, edited with the BOM kept, and restored byte for byte', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const raw = '﻿' + JSON.stringify(USER_SET, null, 4) + '\n';
  fs.writeFileSync(sb.hooks, raw);
  assert.ok(integrate(sb).some(p => p.action === 'add-hooks'), 'a BOM is not "not valid JSON"');
  assert.ok(fs.readFileSync(sb.hooks, 'utf8').startsWith('﻿{'));
  assert.equal(status(sb).hooks, 'ok');
  assert.equal(health(sb).complete, true);
  remove(sb);
  assert.ok(fs.readFileSync(sb.hooks).equals(Buffer.from(raw)));
});

// Rules-file round trips (generic code shared by Claude Code, Codex and Antigravity): our blocks come out leaving the file's own bytes.
const DOC_CASES = {
  'empty file': '',
  'one final newline': '# mine\n',
  'several final newlines': '# mine\n\n',
  'many final newlines': '# mine\n\n\n\n',
  'no final newline': '# mine',
  'CRLF': '# mine\r\n\r\n- be brief\r\n',
  'CRLF without a final newline': '# mine\r\n- be brief',
  'only blank lines': '\n\n',
};
for (const [agent, homeVar, docName] of [['antigravity', 'MYDASH_ANTIGRAVITY_HOME', 'GEMINI.md'], ['claude', 'MYDASH_CLAUDE_HOME', 'CLAUDE.md'], ['codex', 'MYDASH_CODEX_HOME', 'AGENTS.md']]) {
  test(`${agent}: ${docName} comes back byte for byte, whatever its ending (empty, several final newlines, CRLF, no final newline)`, t => {
    for (const [name, body] of Object.entries(DOC_CASES)) {
      const sb = sandbox(t);
      const home = sb.env[homeVar]; fs.mkdirSync(home, { recursive: true });
      const doc = path.join(home, docName);
      fs.writeFileSync(doc, body);
      const go = opts => run(sb, `const { integrate } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(integrate('${agent}', ${JSON.stringify(opts)})));`);
      go({}); go({}); // a second run changes nothing
      const mid = fs.readFileSync(doc, 'utf8');
      assert.ok(mid.startsWith(body), name);
      assert.equal((mid.match(/mydash:begin/g) || []).length, 1, name);
      assert.equal((mid.match(/mydash:decide:begin/g) || []).length, 1, name);
      if (body.includes('\r\n')) assert.ok(!/[^\r]\n/.test(mid), `${name}: our blocks use CRLF too`);
      go({ remove: true });
      assert.ok(fs.readFileSync(doc).equals(Buffer.from(body)), `${agent} ${name}: ${JSON.stringify(fs.readFileSync(doc, 'utf8'))}`);
    }
  });
}

test('a rules file we updated in place (refresh) still comes back byte for byte', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const body = '# mine\r\n\r\n';
  fs.writeFileSync(sb.doc, body);
  integrate(sb);
  fs.writeFileSync(sb.doc, fs.readFileSync(sb.doc, 'utf8').replace('ask_question', 'ask_question_OLD'));
  assert.ok(refresh(sb).changes.some(c => c.file === sb.doc));
  assert.ok(!fs.readFileSync(sb.doc, 'utf8').includes('_OLD'));
  remove(sb);
  assert.ok(fs.readFileSync(sb.doc).equals(Buffer.from(body)));
});

test('GEMINI.md and hooks.json that are links to files outside the Antigravity folder are not written through, and doctor says so', t => {
  for (const which of ['GEMINI.md', 'hooks.json']) {
    const sb = sandbox(t);
    fs.mkdirSync(sb.home, { recursive: true });
    // Gemini CLI's own file, next to the config folder
    const outside = path.join(sb.root, 'gemini-cli-' + which); const body = which === 'hooks.json' ? '{ "theirs": {} }\n' : '# gemini cli rules\n';
    fs.writeFileSync(outside, body);
    if (!trySymlink(path.join('..', path.basename(outside)), path.join(sb.home, which))) { t.skip('symlinks are not available here'); return; }
    const plan = integrate(sb);
    const skipped = plan.filter(p => p.file === path.join(sb.home, which));
    assert.ok(skipped.length && skipped.every(p => p.action === 'skip' && /link that does not lead to a file inside/.test(p.detail)), JSON.stringify(plan));
    assert.equal(fs.readFileSync(outside, 'utf8'), body, 'the file behind the link is untouched');
    assert.ok(fs.lstatSync(path.join(sb.home, which)).isSymbolicLink(), 'and the link is still a link');
    const s = status(sb);
    assert.equal(s.integrated, false);
    assert.deepEqual(s.blocked.map(b => b.file), [path.join(sb.home, which)]);
    assert.match(s.blocked[0].why, /inside .*so FolioPier AI does not write through it/);
    const doc = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mydash.mjs'), 'doctor'], { cwd: ROOT, env: sb.env, encoding: 'utf8' });
    assert.match(doc.stdout, /Antigravity cannot be set up completely: .*does not write through it/);
    // refresh and remove do not write through it either (pretend an earlier install had been recorded)
    const st = path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json');
    fs.writeFileSync(st, JSON.stringify({ antigravity: { blocks: ['publish', 'decide'], hooksAdded: true, hookIds: ['Stop'] } }));
    refresh(sb); remove(sb);
    assert.equal(fs.readFileSync(outside, 'utf8'), body);
    // a link that stays inside the folder is fine
  }
  const sb = sandbox(t);
  fs.mkdirSync(path.join(sb.home, 'real'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'real', 'GEMINI.md'), '# inside\n');
  if (!trySymlink(path.join('real', 'GEMINI.md'), sb.doc)) return;
  assert.ok(integrate(sb).some(p => p.file === sb.doc && p.action === 'append-block'));
  assert.ok(fs.readFileSync(path.join(sb.home, 'real', 'GEMINI.md'), 'utf8').includes('mydash:begin'));
});

test('an existing user skill folder named mydash is skipped, left untouched and reported', t => {
  const sb = sandbox(t);
  const skill = path.join(sb.home, 'skills', 'mydash'); fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '# my own skill\n');
  const plan = integrate(sb);
  const p = plan.find(x => x.file === skill);
  assert.equal(p.action, 'skip'); assert.match(p.detail, /different FolioPier AI skill already exists/);
  assert.equal(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), '# my own skill\n');
  assert.equal(status(sb).skill, 'other');
  assert.ok(status(sb).missing.includes('skill'));
  remove(sb);
  assert.equal(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), '# my own skill\n', 'remove leaves it alone too');
});

test('an install recorded before exact separators were kept (no docSeps) still removes cleanly the old way', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  fs.writeFileSync(sb.doc, '# mine\n');
  integrate(sb);
  const st = path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json');
  const rec = readJson(st); delete rec.antigravity.docSeps; fs.writeFileSync(st, JSON.stringify(rec));
  remove(sb);
  assert.equal(fs.readFileSync(sb.doc, 'utf8'), '# mine\n');
});

// ---------- fix round 2 ----------
// An install recorded by an older version: the blocks laid out the old way (LF blocks, one blank line before the first),
// the state knows which blocks but no separators. Built by hand, the way the old code wrote it.
function legacyInstall(t, sb, agent, orig, oldest = false) {
  const home = sb.env[`MYDASH_${agent.toUpperCase()}_HOME`]; fs.mkdirSync(home, { recursive: true });
  const docName = agent === 'claude' ? 'CLAUDE.md' : agent === 'codex' ? 'AGENTS.md' : 'GEMINI.md';
  const doc = path.join(home, docName);
  // the two block texts exactly as this version writes them, taken from a scratch install into an empty file
  const scratch = sandbox(t);
  const sh = scratch.env[`MYDASH_${agent.toUpperCase()}_HOME`]; fs.mkdirSync(sh, { recursive: true });
  run(scratch, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}', { hooks: false }); console.log('{}');`);
  const both = fs.readFileSync(path.join(sh, docName), 'utf8'); // publish block + "\n" + decide block (LF)
  const old = orig + (orig && !orig.endsWith('\n') ? '\n' : '') + (orig ? '\n' : '') + both;
  fs.writeFileSync(doc, old);
  fs.mkdirSync(path.join(sb.env.MYDASH_HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json'), JSON.stringify({ [agent]: oldest ? {} : { blocks: ['publish', 'decide'], ...(orig && !orig.endsWith('\n') ? { docNoEol: true } : {}) } })); // oldest: a record that says nothing about the rules at all
  return doc;
}

for (const agent of ['claude', 'codex']) {
  test(`${agent}: a legacy install (no recorded separators, with or without a recorded block list) of a CRLF or unterminated file survives refresh and remove`, t => {
    for (const [orig, oldest] of ['# mine\r\n', '# mine\r\n- be brief', '# mine', '# mine\n'].flatMap(o => [[o, false], [o, true]])) {
      const sb = sandbox(t);
      const doc = legacyInstall(t, sb, agent, orig, oldest);
      fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('foliopier publish', 'foliopier publish OLD')); // an older rule text, so refresh has work to do
      const r = run(sb, `const { refresh } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(refresh('${agent}')));`);
      assert.ok(r.changes.some(c => c.file === doc), JSON.stringify(orig));
      assert.ok(!fs.readFileSync(doc, 'utf8').includes('OLD'));
      assert.ok(!/\r\n(?:mydash|<!-- mydash)/.test(fs.readFileSync(doc, 'utf8').split(orig)[1] || ''), 'refresh does not turn the old LF blocks into CRLF');
      run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}', { remove: true }); console.log('{}');`);
      // an install whose record never said whether the file had a final newline can leave one newline at the end, as before; nothing else may change
      assert.equal(JSON.stringify(fs.readFileSync(doc, 'utf8')), JSON.stringify(oldest && !orig.endsWith('\n') ? orig + '\n' : orig));
    }
  });
}

test('--no-hooks whose cleanup fails keeps the state consistent: noHooks is only recorded once the hooks are really gone', t => {
  const sb = sandbox(t);
  integrate(sb);
  const good = fs.readFileSync(sb.hooks, 'utf8');
  fs.writeFileSync(sb.hooks, '{ broken');
  const plan = integrate(sb, { hooks: false });
  assert.ok(plan.some(p => p.file === sb.hooks && p.action === 'skip'));
  const rec = stateOf(sb).antigravity;
  assert.equal(rec.hooksAdded, true);
  assert.equal(rec.noHooks, undefined, 'not "off" while the hooks are still installed');
  assert.equal(status(sb).hooks, 'unreadable');
  // repaired: refresh still sees installed hooks and keeps them current, status agrees with the file
  fs.writeFileSync(sb.hooks, good);
  assert.equal(status(sb).hooks, 'ok');
  // run it again and the cleanup now succeeds and "off" is recorded
  integrate(sb, { hooks: false });
  assert.equal(status(sb).hooks, 'off');
  assert.equal(stateOf(sb).antigravity.hooksAdded, undefined);
  assert.ok(!fs.existsSync(sb.hooks) || !JSON.stringify(readJson(sb.hooks)).includes('agent-ask'));
  assert.equal(refresh(sb).changes.filter(c => c.file === sb.hooks).length, 0, 'refresh does not bring hooks back that were switched off');
});

test('event keys that already existed (even empty) before install are not deleted on remove', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const user = { foliopier: { SessionStart: [], PreInvocation: [], Stop: [], PreToolUse: [] } };
  fs.writeFileSync(sb.hooks, JSON.stringify(user, null, 2) + '\n');
  integrate(sb);
  assert.deepEqual(stateOf(sb).antigravity.createdHookEvents, [], 'recorded as "none created", not left out');
  assert.equal(Object.values(readJson(sb.hooks).foliopier).every(l => l.length === 1), true);
  remove(sb);
  assert.deepEqual(readJson(sb.hooks), user);
});

test('remove checks the shape like install does, and only looks inside our own events', t => {
  const sb = sandbox(t);
  integrate(sb);
  // a handler that looks like ours inside an event we never install into is not ours to remove
  const j = readJson(sb.hooks);
  const ourStop = j.foliopier.Stop[0];
  j.foliopier.PostInvocation = [ourStop];
  fs.writeFileSync(sb.hooks, JSON.stringify(j, null, 2) + '\n');
  remove(sb);
  assert.deepEqual(readJson(sb.hooks).foliopier.PostInvocation, [ourStop], 'unrelated events are not traversed');
  // an incompatible value in one of OUR events, introduced after install: removal skips and keeps the records
  const sb2 = sandbox(t);
  integrate(sb2);
  const j2 = readJson(sb2.hooks); j2.foliopier.PreInvocation = 'oops';
  const bad = JSON.stringify(j2, null, 2) + '\n'; fs.writeFileSync(sb2.hooks, bad);
  const plan = remove(sb2);
  assert.ok(plan.some(p => p.file === sb2.hooks && p.action === 'skip'));
  assert.equal(fs.readFileSync(sb2.hooks, 'utf8'), bad);
  assert.equal(stateOf(sb2).antigravity.hooksAdded, true);
});

test('a hooks.json that cannot be read (permissions) is "unreadable", not "missing": reported, not written, records kept', t => {
  if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) { t.skip('needs a non-root POSIX user'); return; }
  const sb = sandbox(t);
  integrate(sb);
  const good = fs.readFileSync(sb.hooks, 'utf8');
  fs.chmodSync(sb.hooks, 0o000);
  try {
    assert.equal(status(sb).hooks, 'unreadable');
    const h = health(sb);
    assert.equal(h.complete, false); assert.equal(h.blocked, true);
    assert.match(h.problems[0], /cannot be read/);
    assert.deepEqual(refresh(sb).changes.filter(c => c.file === sb.hooks), []);
    const plan = remove(sb);
    assert.ok(plan.some(p => p.file === sb.hooks && p.action === 'skip' && /could not be read/.test(p.detail)));
    assert.equal(stateOf(sb).antigravity.hooksAdded, true, 'ownership records kept');
  } finally { fs.chmodSync(sb.hooks, 0o644); }
  assert.equal(fs.readFileSync(sb.hooks, 'utf8'), good);
  remove(sb);
  assert.deepEqual(fs.readdirSync(sb.home), [], 'and once it can be read again, remove cleans up');
});

test('a dangling link whose path goes through a directory link to the outside is refused before anything is created', t => {
  for (const which of ['GEMINI.md', 'hooks.json']) {
    const sb = sandbox(t);
    fs.mkdirSync(sb.home, { recursive: true });
    const outsideDir = path.join(sb.root, 'gemini-cli-dir'); fs.mkdirSync(outsideDir);
    if (!trySymlink(path.join('..', 'gemini-cli-dir'), path.join(sb.home, 'sub'))) { t.skip('symlinks are not available here'); return; }
    assert.ok(trySymlink(path.join('sub', which), path.join(sb.home, which))); // dangling: nothing at gemini-cli-dir/<which> yet
    const plan = integrate(sb);
    assert.ok(plan.filter(p => p.file === path.join(sb.home, which)).every(p => p.action === 'skip'), JSON.stringify(plan));
    assert.deepEqual(fs.readdirSync(outsideDir), [], 'nothing was created outside');
    assert.equal(status(sb).blocked?.[0]?.file, path.join(sb.home, which));
  }
});

// ---------- fix round 3 ----------
// A hooks file or rules file that cannot be read is never "missing": no write, records kept, noHooks not set.
const withReader = (sb, file, nth, body) => run(sb, `
  const c = await import('./lib/agent-adapters/common.mjs'); const { integrate } = await import('./lib/integrate.mjs');
  let n = 0; c.setConfigReaderForTests((f, real) => (f === ${JSON.stringify(file)} && ++n >= ${nth} ? { state: 'unreadable', error: 'EACCES' } : real(f)));
  ${body}`);

test('ENOTDIR on the config folder is "unreadable", not "missing": reported, never written, records kept', t => {
  const sb = sandbox(t);
  integrate(sb);
  fs.rmSync(sb.home, { recursive: true }); fs.writeFileSync(sb.home, 'a file where the config folder was');
  const s = status(sb);
  assert.equal(s.hooks, 'unreadable'); assert.equal(s.doc, 'unreadable'); assert.equal(s.integrated, false);
  const h = health(sb); assert.equal(h.complete, false); assert.match(h.problems[0], /cannot be read/);
  assert.deepEqual(refresh(sb).changes.filter(c => c.file === sb.hooks || c.file === sb.doc), []);
  const plan = remove(sb);
  assert.ok(plan.filter(p => p.file === sb.hooks || p.file === sb.doc).every(p => p.action === 'skip'), JSON.stringify(plan));
  const rec = stateOf(sb).antigravity;
  assert.equal(rec.hooksAdded, true); assert.ok(rec.blocks && rec.docSeps, 'rules and hooks records are kept');
  assert.equal(fs.readFileSync(sb.home, 'utf8'), 'a file where the config folder was');
});

// Windows reports ENOENT, not ENOTDIR, for a path below a file. The same case everywhere: every read below the config folder fails
// with ENOENT, as on Windows, while the config folder is a file. Still "unreadable": never "missing", never "ok".
test('ENOENT below a file (what Windows reports instead of ENOTDIR) is "unreadable" too', t => {
  const sb = sandbox(t);
  integrate(sb);
  fs.rmSync(sb.home, { recursive: true }); fs.writeFileSync(sb.home, 'a file where the config folder was');
  const asOnWindows = body => run(sb, `
    const fs = (await import('node:fs')).default; const real = fs.readFileSync;
    fs.readFileSync = (f, ...a) => { if (typeof f === 'string' && f.startsWith(${JSON.stringify(sb.home + path.sep)})) { const e = new Error('ENOENT: no such file or directory (as on Windows)'); e.code = 'ENOENT'; throw e; } return real(f, ...a); };
    ${body}`);
  const s = asOnWindows(`const { status } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(status('antigravity')));`);
  assert.equal(s.hooks, 'unreadable'); assert.equal(s.doc, 'unreadable'); assert.equal(s.integrated, false);
  const h = asOnWindows(`const { hookHealth } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(hookHealth('antigravity')));`);
  assert.equal(h.complete, false); assert.match(h.problems[0], /cannot be read/);
  const plan = asOnWindows(`const { integrate } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(integrate('antigravity', { remove: true })));`);
  assert.ok(plan.filter(p => p.file === sb.hooks || p.file === sb.doc).every(p => p.action === 'skip'), JSON.stringify(plan));
  assert.equal(stateOf(sb).antigravity.hooksAdded, true, 'the records are kept');
  assert.equal(fs.readFileSync(sb.home, 'utf8'), 'a file where the config folder was');
  // a file that is really absent (its folder exists) is still "missing"
  fs.rmSync(sb.home); fs.mkdirSync(sb.home);
  const c = run(sb, `const c = await import('./lib/agent-adapters/common.mjs'); console.log(JSON.stringify([c.readConfigFile(${JSON.stringify(sb.hooks)}), c.readConfigFile(${JSON.stringify(path.join(sb.home, 'not-yet', 'deeper', 'hooks.json'))})]));`);
  assert.deepEqual(c, [{ state: 'missing' }, { state: 'missing' }]);
});

test('a read that fails (EACCES) on the SECOND read, during remove, keeps the records and writes nothing', t => {
  for (const [file, key] of [['hooks', 'hooksAdded'], ['doc', 'blocks']]) {
    const sb = sandbox(t);
    integrate(sb);
    const before = fs.readFileSync(sb[file], 'utf8');
    // the 1st read plans the step, the 2nd (inside the step) fails; the other file is still cleaned up normally
    withReader(sb, sb[file], 2, `integrate('antigravity', { remove: true }); console.log('{}');`);
    assert.equal(fs.readFileSync(sb[file], 'utf8'), before, 'the file that could not be read was not written');
    assert.ok(stateOf(sb).antigravity[key], `${key} is still recorded`);
    remove(sb); // later, readable again: cleans up for real
    assert.deepEqual(fs.readdirSync(sb.home), []);
    assert.equal(stateOf(sb).antigravity, undefined);
  }
});

test('--no-hooks whose cleanup hits EACCES on the second read keeps hooksAdded and does not set noHooks', t => {
  const sb = sandbox(t);
  integrate(sb);
  const before = fs.readFileSync(sb.hooks, 'utf8');
  withReader(sb, sb.hooks, 2, `integrate('antigravity', { hooks: false }); console.log('{}');`);
  assert.equal(fs.readFileSync(sb.hooks, 'utf8'), before);
  const rec = stateOf(sb).antigravity;
  assert.equal(rec.hooksAdded, true); assert.equal(rec.noHooks, undefined);
  assert.equal(status(sb).hooks, 'ok', 'state and file agree: the hooks are still installed');
  integrate(sb, { hooks: false });
  assert.equal(status(sb).hooks, 'off');
});

test('install does not write when the rules file turns unreadable between planning and writing', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true }); fs.writeFileSync(sb.doc, '# mine\n');
  withReader(sb, sb.doc, 2, `integrate('antigravity'); console.log('{}');`);
  assert.equal(fs.readFileSync(sb.doc, 'utf8'), '# mine\n');
  assert.equal(stateOf(sb).antigravity.blocks, undefined, 'no ownership recorded for what was not written');
});

test('links that cannot be resolved are refused, whatever the link text says', t => {
  const cases = {
    'dangling "sub/../new" with sub linked outside': (sb, which) => trySymlink(path.join('..', 'gemini-cli-dir'), path.join(sb.home, 'sub')) && trySymlink('sub/../new', path.join(sb.home, which)),
    'dangling link inside the config folder': (sb, which) => trySymlink('nowhere-inside.txt', path.join(sb.home, which)),
    'a link that loops': (sb, which) => trySymlink(which, path.join(sb.home, which)),
  };
  for (const [name, make] of Object.entries(cases)) {
    for (const which of ['GEMINI.md', 'hooks.json']) {
      const sb = sandbox(t);
      fs.mkdirSync(sb.home, { recursive: true });
      const outsideDir = path.join(sb.root, 'gemini-cli-dir'); fs.mkdirSync(outsideDir);
      if (!make(sb, which)) { t.skip('symlinks are not available here'); return; }
      const plan = integrate(sb);
      assert.ok(plan.filter(p => p.file === path.join(sb.home, which)).every(p => p.action === 'skip'), `${name} ${which}: ${JSON.stringify(plan)}`);
      assert.deepEqual(fs.readdirSync(outsideDir), [], `${name}: nothing created outside`);
      assert.ok(!fs.existsSync(path.join(sb.root, 'new')) && !fs.existsSync(path.join(sb.home, 'nowhere-inside.txt')), `${name}: nothing created at the link's target`);
      assert.equal(status(sb).blocked?.[0]?.file, path.join(sb.home, which), name);
    }
  }
});

test('a plain target that does not exist yet is simply created', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.home, { recursive: true });
  const plan = integrate(sb);
  assert.ok(plan.some(p => p.file === sb.doc && p.action === 'append-block') && plan.some(p => p.file === sb.hooks && p.action === 'add-hooks'));
  assert.ok(fs.existsSync(sb.doc) && fs.existsSync(sb.hooks));
  assert.equal(status(sb).blocked, undefined);
});

// ---------- fix round 4 ----------
// Class 1: one failed read anywhere in a run stops the whole run from touching that file.
// The harness fails exactly the n-th read of ONE file (n = 1, 2, ... until the run reads that file fewer than n times; later reads
// of it succeed again) and watches every write to that file. For each n:
//   - nothing writes that file after the failed read;
//   - if the run wrote nothing to it, no record that depends on it changed;
//   - records and files still agree: a normal remove afterwards brings every file back byte for byte and leaves no state.
const DEP_KEYS = {
  doc: ['createdDoc', 'blocks', 'docSeps', 'docNoEol'],
  hooks: ['hooksAdded', 'hookIds', 'createdHooksFile', 'createdHooksKey', 'createdHookEvents', 'noHooks'],
  settings: ['hooksAdded', 'hookIds', 'createdHooksFile', 'createdHooksKey', 'createdHookEvents', 'noHooks', 'permissionsAdded', 'permissionsSkipped', 'createdSettings', 'createdPermissions', 'createdAllow'],
};
const failOneRead = (sb, file, nth, call) => run(sb, `
  const fs = (await import('node:fs')).default; const path = (await import('node:path')).default;
  const c = await import('./lib/agent-adapters/common.mjs'); const m = await import('./lib/integrate.mjs');
  const target = path.resolve(${JSON.stringify(file)});
  let n = 0, failed = false; const before = [], after = [];
  c.setConfigReaderForTests((f, real) => { if (path.resolve(f) !== target) return real(f); if (++n === ${nth}) { failed = true; return { state: 'unreadable', error: 'EACCES' }; } return real(f); });
  for (const name of ['writeFileSync', 'rmSync', 'renameSync', 'unlinkSync', 'copyFileSync', 'symlinkSync']) {
    const orig = fs[name];
    fs[name] = (...a) => { if (a.slice(0, 2).some(p => typeof p === 'string' && path.resolve(p) === target)) (failed ? after : before).push(name); return orig.apply(fs, a); };
  }
  ${call};
  console.log(JSON.stringify({ reads: n, failed, before, after }));`);
// An installed agent next to the user's own files; "stale" makes every step of a refresh / install have work to do
function installedAgent(t, agent, { settings = true } = {}) {
  const sb = sandbox(t);
  const home = sb.env[`MYDASH_${agent.toUpperCase()}_HOME`]; fs.mkdirSync(home, { recursive: true });
  const files = agent === 'claude' ? { doc: path.join(home, 'CLAUDE.md'), settings: path.join(home, 'settings.json') } : { doc: sb.doc, hooks: sb.hooks };
  const originals = { [files.doc]: '# mine\n' };
  if (agent === 'claude') originals[files.settings] = settings ? JSON.stringify({ model: 'x' }, null, 2) + '\n' : null;
  else originals[files.hooks] = JSON.stringify(USER_SET, null, 2) + '\n';
  for (const [f, text] of Object.entries(originals)) if (text != null) fs.writeFileSync(f, text);
  run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}'); console.log('{}');`);
  const doc = fs.readFileSync(files.doc, 'utf8');
  fs.writeFileSync(files.doc, doc.replace('<!-- mydash:begin -->\n', '<!-- mydash:begin -->\nOLD\n').replace('<!-- mydash:decide:begin -->\n', '<!-- mydash:decide:begin -->\nOLD\n'));
  const hf = files.hooks || files.settings; const j = readJson(hf);
  if (agent === 'claude') {
    j.hooks.Stop[0].hooks[0].timeout = 7;
    j.permissions.allow = j.permissions.allow.filter(p => p !== 'Bash(mydash ls:*)');
    const st = stateOf(sb); st.claude.permissionsAdded = st.claude.permissionsAdded.filter(p => p !== 'Bash(mydash ls:*)');
    fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json'), JSON.stringify(st, null, 2));
  } else j.foliopier.Stop[0].timeout = 7;
  fs.writeFileSync(hf, JSON.stringify(j, null, 2) + '\n');
  return { sb, files, originals };
}
const OPS = {
  remove: agent => `m.integrate('${agent}', { remove: true })`,
  'no-hooks': agent => `m.integrate('${agent}', { hooks: false })`,
  refresh: agent => `m.refresh('${agent}')`,
  install: agent => `m.integrate('${agent}')`,
};
for (const [agent, variant] of [['antigravity', {}], ['claude', {}], ['claude', { settings: false }]]) {
  for (const op of Object.keys(OPS)) {
    if (variant.settings === false && op !== 'remove' && op !== 'no-hooks') continue; // the variant exists for the "tidy settings.json we created" step
    test(`${agent}${variant.settings === false ? ' (settings.json created by us)' : ''}: ${op} with one failed read of one file never touches that file again`, t => {
      const keys = agent === 'claude' ? ['doc', 'settings'] : ['doc', 'hooks'];
      for (const key of keys) {
        for (let nth = 1; ; nth++) {
          const { sb, files, originals } = installedAgent(t, agent, variant);
          const recBefore = stateOf(sb)[agent];
          const r = failOneRead(sb, files[key], nth, OPS[op](agent));
          if (!r.failed) { assert.ok(nth > 1, `${op} reads ${key} at least once`); break; }
          const where = `${op}, ${key}, read #${nth} of ${r.reads}`;
          assert.deepEqual(r.after, [], `${where}: no write after the failed read`);
          const recAfter = stateOf(sb)[agent] || {};
          if (!r.before.length) for (const k of DEP_KEYS[key]) assert.deepEqual(recAfter[k], recBefore[k], `${where}: ${k} unchanged`);
          run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}', { remove: true }); console.log('{}');`);
          for (const [f, text] of Object.entries(originals)) {
            if (text == null) assert.ok(!fs.existsSync(f), `${where}: ${f} removed again`);
            else assert.equal(fs.readFileSync(f, 'utf8'), text, `${where}: ${path.basename(f)} back byte for byte`);
          }
          assert.equal(stateOf(sb)[agent], undefined, `${where}: no records left`);
        }
      }
    });
  }
}

// Class 2: the config home itself is part of the confinement check
test('a config home that is a link that cannot be resolved: no step writes, status and doctor report the home', t => {
  const cases = {
    'the home is a dangling link': (sb) => trySymlink(path.join(sb.root, 'nowhere'), sb.home),
    'the home is a link that loops': (sb) => trySymlink(path.basename(sb.home), sb.home),
    'the home is inside a dangling link': (sb) => { const p = path.join(sb.root, 'gemini'); sb.env.MYDASH_ANTIGRAVITY_HOME = sb.home = path.join(p, 'config'); return trySymlink(path.join(sb.root, 'nowhere'), p); },
  };
  for (const [name, make] of Object.entries(cases)) {
    for (const installedFirst of [false, true]) {
      const sb = sandbox(t);
      if (installedFirst) { integrate(sb); fs.rmSync(sb.home, { recursive: true }); }
      if (!make(sb)) { t.skip('symlinks are not available here'); return; }
      const what = `${name}${installedFirst ? ' (after install)' : ''}`;
      const before = installedFirst ? stateOf(sb).antigravity : undefined;
      const plan = integrate(sb);
      assert.ok(plan.length && plan.every(p => p.action === 'skip'), `${what}: ${JSON.stringify(plan)}`);
      assert.ok(!fs.existsSync(path.join(sb.root, 'nowhere')), `${what}: nothing created at the link target`);
      const s = status(sb);
      assert.deepEqual(s.blocked?.map(x => x.file), [sb.home], what);
      assert.match(s.blocked[0].why, /cannot be resolved/);
      assert.equal(s.integrated, false);
      assert.deepEqual(refresh(sb).changes, [], what);
      const rplan = remove(sb);
      assert.ok(rplan.every(p => p.action === 'skip'), `${what}: ${JSON.stringify(rplan)}`);
      assert.ok(!fs.existsSync(path.join(sb.root, 'nowhere')));
      if (installedFirst) {
        const rec = stateOf(sb).antigravity;
        assert.deepEqual(rec, before, `${what}: records kept, so a later remove still cleans up`);
        const h = health(sb); assert.equal(h.blocked, true); assert.match(h.problems[0], /cannot be resolved/);
      }
    }
  }
});

test('a config home that is a link that resolves is confined to its real folder', t => {
  const sb = sandbox(t);
  const real = path.join(sb.root, 'real-config'); fs.mkdirSync(real);
  if (!trySymlink(real, sb.home)) { t.skip('symlinks are not available here'); return; }
  fs.writeFileSync(path.join(real, 'shared.md'), '# mine\n');
  assert.ok(trySymlink(path.join(real, 'shared.md'), sb.doc)); // a link whose target is inside the home's real folder
  const plan = integrate(sb);
  assert.ok(plan.some(p => p.file === sb.doc && p.action === 'append-block') && plan.some(p => p.file === sb.hooks && p.action === 'add-hooks'), JSON.stringify(plan));
  assert.equal(status(sb).blocked, undefined);
  assert.ok(fs.readFileSync(path.join(real, 'shared.md'), 'utf8').includes('mydash:begin'));
  remove(sb);
  assert.equal(fs.readFileSync(path.join(real, 'shared.md'), 'utf8'), '# mine\n');
});

// Class 3: one legacy predicate everywhere. An oldest-format record ({}: neither blocks nor docSeps) whose rules file has only one
// of the two blocks: install-update, refresh and remove do exactly what the code before exact separators did (lib/integrate.mjs at
// 4708854, re-stated below), so no \r and no blank line is added.
const PRE = {
  re: (b, e) => new RegExp(`\\n?${b}[\\s\\S]*?${e}\\n?`),
  install(cur, rec, blocks) {
    for (const [, re, text] of blocks) {
      if (cur && !cur.endsWith('\n') && !(rec.blocks || []).length) rec.docNoEol = true;
      cur = re.test(cur) ? cur.replace(re, `\n${text}`) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${text}`;
      rec.blocks = [...(rec.blocks || []), 'x'];
    }
    return cur;
  },
  remove(cur, rec, blocks) {
    let next = blocks.reduce((x, [, re]) => x.replace(re, '\n'), cur).replace(/\n+$/, '\n');
    if (rec.docNoEol) next = next.replace(/\n+$/, '');
    return next;
  },
};
for (const agent of ['claude', 'codex']) {
  test(`${agent}: an oldest-format record with only one block in the file goes through install-update, refresh and remove exactly as before`, t => {
    // the two block texts as this version writes them
    const scratch = sandbox(t);
    const sh = scratch.env[`MYDASH_${agent.toUpperCase()}_HOME`]; fs.mkdirSync(sh, { recursive: true });
    const docName = agent === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
    run(scratch, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}', { hooks: false }); console.log('{}');`);
    const both = fs.readFileSync(path.join(sh, docName), 'utf8');
    const at = both.indexOf('<!-- mydash:decide:begin -->');
    const P = both.slice(0, at - 1), D = both.slice(at); // both = P + "\n" + D
    const blocks = [['publish', PRE.re('<!-- mydash:begin -->', '<!-- mydash:end -->'), P], ['decide', PRE.re('<!-- mydash:decide:begin -->', '<!-- mydash:decide:end -->'), D]];
    for (const orig of ['# mine\n', '# mine\r\n', '# mine\r\n- be brief', '# mine']) {
      for (const only of ['publish', 'decide']) {
        const sb = sandbox(t);
        const home = sb.env[`MYDASH_${agent.toUpperCase()}_HOME`]; fs.mkdirSync(home, { recursive: true });
        const doc = path.join(home, docName);
        const kept = only === 'publish' ? P : D;
        const start = orig + (orig && !orig.endsWith('\n') ? '\n' : '') + '\n' + kept; // the old layout, the other block deleted by the user
        fs.writeFileSync(doc, start);
        fs.mkdirSync(path.join(sb.env.MYDASH_HOME, 'state'), { recursive: true });
        fs.writeFileSync(path.join(sb.env.MYDASH_HOME, 'state', 'integrations.json'), JSON.stringify({ [agent]: {} }));
        const where = `${JSON.stringify(orig)}, only ${only}`;
        const crs = s => (s.match(/\r/g) || []).length;
        const preRec = {};
        const afterInstall = PRE.install(start, preRec, blocks);
        run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}'); console.log('{}');`);
        const got = fs.readFileSync(doc, 'utf8');
        assert.equal(JSON.stringify(got), JSON.stringify(afterInstall), `${where}: install-update as before`);
        assert.equal(crs(got), crs(orig), `${where}: no \\r added`);
        const rec = stateOf(sb)[agent];
        assert.deepEqual([rec.blocks.slice().sort(), rec.docSeps], [['decide', 'publish'], undefined], `${where}: both blocks recorded as legacy`);
        run(sb, `const { refresh } = await import('./lib/integrate.mjs'); refresh('${agent}'); console.log('{}');`);
        assert.equal(fs.readFileSync(doc, 'utf8'), afterInstall, `${where}: refresh changes nothing`);
        run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${agent}', { remove: true }); console.log('{}');`);
        assert.equal(JSON.stringify(fs.readFileSync(doc, 'utf8')), JSON.stringify(PRE.remove(afterInstall, preRec, blocks)), `${where}: remove as before`);
      }
    }
  });
}

// ---------- fix round 5 ----------
// Every step contains its own failures: a write that throws (EACCES) marks that file failed for the run and changes no record,
// while the steps that did succeed are still recorded; nothing escapes as an exception.
const runAgent = (sb, agent, call) => run(sb, `const m = await import('./lib/integrate.mjs'); console.log(JSON.stringify(${call.replace(/AGENT/g, JSON.stringify(agent))}));`);
const agentFiles = (sb, agent) => {
  const home = sb.env[`MYDASH_${agent.toUpperCase()}_HOME`];
  return agent === 'claude' ? { home, doc: path.join(home, 'CLAUDE.md'), hooks: path.join(home, 'settings.json') } : { home, doc: path.join(home, 'AGENTS.md'), hooks: path.join(home, 'hooks.json') };
};
for (const agent of ['claude', 'codex']) {
  test(`${agent}: a hooks/settings write that fails (EACCES) after the rules were removed keeps what was done, and a retry ends clean`, t => {
    if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) { t.skip('needs a non-root POSIX user'); return; }
    const sb = sandbox(t); const f = agentFiles(sb, agent); fs.mkdirSync(f.home, { recursive: true });
    const origHooks = JSON.stringify({ model: 'x' }, null, 2) + '\n';
    fs.writeFileSync(f.doc, '# mine\n'); fs.writeFileSync(f.hooks, origHooks);
    runAgent(sb, agent, `m.integrate(AGENT)`);
    const installed = fs.readFileSync(f.hooks, 'utf8');
    fs.chmodSync(f.hooks, 0o444); // readable, not writable
    let plan;
    try { plan = runAgent(sb, agent, `m.integrate(AGENT, { remove: true })`); } finally { fs.chmodSync(f.hooks, 0o644); }
    assert.ok(plan.some(p => p.file === f.hooks && p.action === 'skip'), JSON.stringify(plan));
    assert.equal(fs.readFileSync(f.doc, 'utf8'), '# mine\n', 'the rules were removed');
    assert.equal(fs.readFileSync(f.hooks, 'utf8'), installed, 'the file that could not be written is as it was');
    const rec = stateOf(sb)[agent];
    for (const k of ['blocks', 'docSeps', 'createdDoc']) assert.equal(rec[k], undefined, `${k}: the completed rules removal is recorded`);
    assert.equal(rec.hooksAdded, true, 'the hooks that are still there are still recorded');
    runAgent(sb, agent, `m.integrate(AGENT, { remove: true })`);
    assert.equal(stateOf(sb)[agent], undefined, 'retry after repair: no records left');
    assert.equal(fs.readFileSync(f.doc, 'utf8'), '# mine\n');
    assert.equal(fs.readFileSync(f.hooks, 'utf8'), origHooks);
  });
}

test('claude: a malformed permissions.allow is reported, never thrown, and the file is left alone by remove and refresh', t => {
  for (const op of ['remove', 'refresh', 'install', 'status']) {
    const sb = sandbox(t); const f = agentFiles(sb, 'claude'); fs.mkdirSync(f.home, { recursive: true });
    fs.writeFileSync(f.doc, '# mine\n'); fs.writeFileSync(f.hooks, JSON.stringify({ model: 'x' }, null, 2) + '\n');
    runAgent(sb, 'claude', `m.integrate(AGENT)`);
    const j = readJson(f.hooks); j.permissions.allow = { 'Bash(mydash publish:*)': true }; j.hooks.Stop[0].hooks[0].timeout = 7; // malformed allow, and a stale hook the hooks step would rewrite
    const bad = JSON.stringify(j, null, 2) + '\n'; fs.writeFileSync(f.hooks, bad);
    const before = stateOf(sb).claude;
    const out = runAgent(sb, 'claude', op === 'remove' ? `m.integrate(AGENT, { remove: true })` : op === 'refresh' ? `m.refresh(AGENT)` : op === 'install' ? `m.integrate(AGENT)` : `m.status(AGENT)`);
    assert.equal(fs.readFileSync(f.hooks, 'utf8'), bad, `${op}: settings.json untouched`);
    if (op === 'remove' || op === 'install') assert.ok(out.some(p => p.file === f.hooks && p.action === 'skip' && /shape/.test(p.detail)), `${op}: ${JSON.stringify(out)}`);
    if (op === 'status') assert.equal(out.permissions, false);
    const rec = stateOf(sb).claude;
    for (const k of DEP_KEYS.settings) assert.deepEqual(rec[k], before[k], `${op}: ${k} kept`);
    if (op === 'remove') assert.equal(fs.readFileSync(f.doc, 'utf8'), '# mine\n', 'the rules file is still cleaned up');
  }
});

// Ownership is never dropped because a read failed: a failed read means "unknown"
test('claude: an oldest-format record keeps owning both blocks when one rules-file read fails during install', t => {
  for (let nth = 1; ; nth++) {
    const sb = sandbox(t);
    const doc = legacyInstall(t, sb, 'claude', '# mine\n', true); // record {}, both blocks in the file
    const r = failOneRead(sb, doc, nth, `m.integrate('claude')`);
    if (!r.failed) { assert.ok(nth > 3); break; }
    const rec = stateOf(sb).claude;
    assert.ok(!rec.blocks || ['publish', 'decide'].every(id => rec.blocks.includes(id)), `read #${nth}: ownership kept (${JSON.stringify(rec.blocks)})`);
    runAgent(sb, 'claude', `m.integrate(AGENT, { remove: true })`);
    assert.ok(!/mydash:/.test(fs.readFileSync(doc, 'utf8')), `read #${nth}: a later remove takes both blocks out`);
    assert.equal(stateOf(sb).claude, undefined);
  }
});

test('claude: a recorded noHooks survives a remove whose settings.json read fails', t => {
  for (let nth = 1; ; nth++) {
    const sb = sandbox(t); const f = agentFiles(sb, 'claude'); fs.mkdirSync(f.home, { recursive: true });
    const orig = JSON.stringify({ model: 'x' }, null, 2) + '\n';
    fs.writeFileSync(f.doc, '# mine\n'); fs.writeFileSync(f.hooks, orig);
    runAgent(sb, 'claude', `m.integrate(AGENT, { hooks: false })`);
    assert.equal(stateOf(sb).claude.noHooks, true);
    const r = failOneRead(sb, f.hooks, nth, `m.integrate('claude', { remove: true })`);
    if (!r.failed) { assert.ok(nth > 1); break; }
    assert.deepEqual(r.after, []);
    const rec = stateOf(sb).claude;
    assert.equal(rec.noHooks, true, `read #${nth}: noHooks kept`);
    assert.ok(rec.permissionsAdded?.length, `read #${nth}: permissions still recorded`);
    runAgent(sb, 'claude', `m.integrate(AGENT, { remove: true })`);
    assert.equal(stateOf(sb).claude, undefined);
    assert.equal(fs.readFileSync(f.hooks, 'utf8'), orig);
  }
});
