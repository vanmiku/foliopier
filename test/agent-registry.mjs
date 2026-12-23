// The agent registry (lib/agents.mjs) and the per-agent adapters (lib/agent-adapters/<id>.mjs):
// one table of agents, one hand-written adapter per integratable agent, and integrate / refresh / doctor driven by them.
// Everything runs in a child process with a temp HOME, MYDASH_HOME and agent homes: nothing outside the temp folder is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_ANTIGRAVITY_HOME: path.join(root, 'antigravity-config'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'antigravity-data'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_LANG: 'en', MYDASH_TAILSCALE_CLI: path.join(root, 'no-tailscale') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_BRIDGE_SESSION_ID']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  return { root, env };
}
// Run a snippet (ES module, top-level await) in the sandbox; its stdout must be one JSON value.
function run(sb, script, extraEnv = {}) {
  // snippets import './lib/x.mjs'; hand the child file URLs so the same code runs on every platform
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the registry lists claude, codex, antigravity, workbuddy, opencode, deepseek, openclaw and grok, in display order, and knows nothing else', t => {
  const out = run(sandbox(t), `
    const a = await import('./lib/agents.mjs');
    console.log(JSON.stringify({
      ids: a.agentIds(), integratable: a.integratableAgents(),
      name: a.agentInfo('claude').name, known: a.agentInfo('claude').known,
      cursor: a.agentInfo('cursor'), none: a.agentInfo(''),
      names: a.AGENT_NAME,
      caps: a.agentCaps('claude'), unknownCaps: a.agentCaps('cursor'), protoCaps: a.agentCaps('constructor'),
      rows: Object.fromEntries(Object.entries(a.AGENTS).map(([id, r]) => [id, { icon: r.icon, sessionEnv: r.sessionEnv, process: r.processName.source, integrate: r.integrate }])),
    }));`);
  assert.deepEqual(out.ids, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.deepEqual(out.integratable, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.equal(out.name, 'Claude Code');
  assert.equal(out.known, true);
  assert.deepEqual(out.cursor, { id: 'cursor', name: 'cursor', short: 'cursor', known: false });
  assert.equal(out.none, null);
  assert.deepEqual(out.names, { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', workbuddy: 'WorkBuddy', opencode: 'OpenCode', deepseek: 'DeepSeek Harness', openclaw: 'OpenClaw', grok: 'Grok Build' });
  assert.equal(out.caps.questions, 'hook');
  assert.equal(out.caps.plans, true);
  assert.deepEqual(out.unknownCaps, { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false });
  assert.deepEqual(out.protoCaps, out.unknownCaps);
  assert.deepEqual(out.rows, {
    claude: { icon: 'claude', sessionEnv: 'CLAUDE_CODE_SESSION_ID', process: '^claude', integrate: true },
    codex: { icon: 'chatgpt', sessionEnv: 'CODEX_THREAD_ID', process: '^codex', integrate: true },
    antigravity: { icon: 'antigravity', sessionEnv: 'ANTIGRAVITY_CONVERSATION_ID', process: '^language_server', integrate: true },
    workbuddy: { icon: 'workbuddy', sessionEnv: 'CODEBUDDY_SESSION_ID', process: '^(?:electron|workbuddy|codebuddy)', integrate: true },
    opencode: { icon: 'opencode', sessionEnv: 'OPENCODE_SESSION_ID', process: '^opencode', integrate: true },
    deepseek: { icon: 'deepseek', sessionEnv: 'DSH_SESSION_ID', process: '^(?:dsh|deepseek)', integrate: true },
    openclaw: { icon: 'openclaw', process: '^openclaw', integrate: true }, // no session variable: OPENCLAW_SHELL only says that it runs the command
    grok: { icon: 'grok', sessionEnv: 'CURSOR_CONVERSATION_ID', process: '^(?:grok|cursor)', integrate: true },
  });
});

test('the installer check lists the agents found here, from the registry, Antigravity included', t => {
  const sb = sandbox(t);
  const probe = `
    const { environment, installedAgentNames } = await import('./lib/checks.mjs');
    const env = await environment({});
    console.log(JSON.stringify({ names: installedAgentNames(), detail: env.checks.find(c => c.id === 'agents').detail }));`;
  // nothing installed: the sandbox points every agent home at a folder that does not exist
  const none = run(sb, probe);
  assert.deepEqual(none.names, []);
  assert.equal(none.detail, 'none found');
  // only Antigravity's data folder exists (a temp one; the real ~/.gemini is never read)
  fs.mkdirSync(sb.env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  const agy = run(sb, probe);
  assert.deepEqual(agy.names, ['Antigravity']);
  assert.equal(agy.detail, 'Antigravity');
  // all of them, in the registry's order; one of WorkBuddy's two editions is enough
  fs.mkdirSync(sb.env.MYDASH_WORKBUDDY_AI_HOME, { recursive: true }); for (const d of [['dsh'], ['opencode', 'config']]) fs.mkdirSync(path.join(sb.env.MYDASH_AGENT_HOMES, ...d), { recursive: true });
  fs.mkdirSync(sb.env.MYDASH_CLAUDE_HOME, { recursive: true }); fs.mkdirSync(sb.env.MYDASH_CODEX_HOME, { recursive: true });
  const all = run(sb, probe);
  assert.deepEqual(all.names, ['Claude Code', 'Codex', 'Antigravity', 'WorkBuddy', 'OpenCode', 'DeepSeek Harness']);
  assert.equal(all.detail, 'Claude Code, Codex, Antigravity, WorkBuddy, OpenCode, DeepSeek Harness');
});

test('every integratable agent has an adapter whose targets sit under its home', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const { integratableAgents } = await import('./lib/agents.mjs');
    const { adapterFor } = await import('./lib/agent-adapters/index.mjs');
    const base = process.env.MYDASH_TEST_BASE;
    console.log(JSON.stringify(integratableAgents().map(id => {
      const ad = adapterFor(id), tg = ad.targets(base);
      return { id, adapterId: ad.id, tg, hookFile: ad.hookFile, hooks: ad.hooks?.(), decide: ad.decideText && { en: ad.decideText('en'), zh: ad.decideText('zh') }, detail: ad.hookDetail?.() };
    })));`, { MYDASH_TEST_BASE: path.join(sb.root, 'some-base') });
  const base = path.join(sb.root, 'some-base');
  assert.deepEqual(out.map(r => r.id), ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  const skillOnly = id => ['openclaw', 'grok'].includes(id);
  for (const r of out) {
    assert.equal(r.adapterId, r.id);
    assert.equal(r.tg.base, base);
    for (const k of [...(skillOnly(r.id) ? [] : ['doc']), 'skill', ...(r.hookFile ? ['hooks'] : [])]) assert.ok(r.tg[k].startsWith(base + path.sep), `${r.id}.${k} is under the base: ${r.tg[k]}`);
    if (skillOnly(r.id)) { assert.equal(r.tg.doc ?? r.hookFile ?? r.hooks ?? r.decide ?? r.tg.hooks, undefined); continue; } // the skill link only
    if (r.id === 'deepseek') { assert.equal(r.hookFile ?? r.hooks ?? r.decide ?? r.tg.hooks, undefined); continue; } // publishing and reading only: no hooks, no rule for decisions
    if (r.id === 'opencode') { assert.equal(r.hookFile ?? r.hooks ?? r.tg.hooks, undefined); assert.match(r.decide.en, /^## Decisions and to-dos/); assert.match(r.decide.zh, /^## 要用户拍板/); continue; } // its questions and approvals come through its local service
    assert.ok(['claude-settings', 'codex-hooks', 'antigravity-hooks'].includes(r.hookFile));
    assert.ok(r.hooks.length >= 3);
    for (const h of r.hooks) { assert.equal(typeof h.event, 'string'); assert.equal(typeof h.command, 'string'); assert.equal(typeof h.timeout, 'number'); }
    assert.match(r.decide.en, /^## Decisions and to-dos/);
    assert.match(r.decide.zh, /^## 要用户拍板/);
    assert.equal(typeof r.detail, 'string');
  }
  assert.equal(path.basename(out[0].tg.hooks), 'settings.json'); // Claude keeps permissions and hooks in one file
  assert.equal(path.basename(out[0].tg.doc), 'CLAUDE.md');
  assert.equal(path.basename(out[1].tg.doc), 'AGENTS.md');
  assert.equal(path.basename(out[1].tg.hooks), 'hooks.json');
  assert.equal(path.basename(out[2].tg.doc), 'GEMINI.md'); // Gemini CLI's own GEMINI.md is one folder up and is never ours
  assert.equal(path.basename(out[2].tg.hooks), 'hooks.json');
  assert.equal(out[2].hookFile, 'antigravity-hooks');
  assert.equal(path.basename(out[3].tg.doc), 'CODEBUDDY.md');
  assert.equal(path.basename(out[3].tg.hooks), 'settings.json'); // WorkBuddy's core reads Claude Code's hook format
  assert.equal(path.basename(out[4].tg.doc), 'AGENTS.md');
  assert.equal(path.basename(out[5].tg.doc), 'AGENTS.md');
});

test('agentHomes keeps the old environment precedence for claude and codex, and adds the later agents', t => {
  const sb = sandbox(t);
  const homes = env => run(sb, `const { agentHomes } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(agentHomes()));`, env);
  const h1 = homes({});
  assert.deepEqual(Object.keys(h1), ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.equal(h1.claude, sb.env.MYDASH_CLAUDE_HOME);
  assert.equal(h1.codex, sb.env.MYDASH_CODEX_HOME);
  assert.equal(h1.antigravity, sb.env.MYDASH_ANTIGRAVITY_HOME);
  const x = path.join(sb.root, 'x');
  const h2 = homes({ MYDASH_CLAUDE_HOME: '', CLAUDE_CONFIG_DIR: path.join(x, 'cfg'), MYDASH_CODEX_HOME: '', CODEX_HOME: path.join(x, 'cx') });
  assert.deepEqual(h2, { claude: path.join(x, 'cfg'), codex: path.join(x, 'cx'), antigravity: sb.env.MYDASH_ANTIGRAVITY_HOME, workbuddy: sb.env.MYDASH_WORKBUDDY_HOME, opencode: path.join(sb.env.MYDASH_AGENT_HOMES, 'opencode', 'config'), deepseek: path.join(sb.env.MYDASH_AGENT_HOMES, 'dsh'), openclaw: path.join(sb.env.MYDASH_AGENT_HOMES, 'openclaw'), grok: path.join(sb.env.MYDASH_AGENT_HOMES, 'grok') });
  const h3 = homes({ MYDASH_CLAUDE_HOME: '', CLAUDE_CONFIG_DIR: '', MYDASH_CODEX_HOME: '', CODEX_HOME: '' });
  assert.deepEqual(h3, { claude: path.join(sb.env.HOME, '.claude'), codex: path.join(sb.env.HOME, '.codex'), antigravity: sb.env.MYDASH_ANTIGRAVITY_HOME, workbuddy: sb.env.MYDASH_WORKBUDDY_HOME, opencode: path.join(sb.env.MYDASH_AGENT_HOMES, 'opencode', 'config'), deepseek: path.join(sb.env.MYDASH_AGENT_HOMES, 'dsh'), openclaw: path.join(sb.env.MYDASH_AGENT_HOMES, 'openclaw'), grok: path.join(sb.env.MYDASH_AGENT_HOMES, 'grok') });
  const h4 = homes({ MYDASH_ANTIGRAVITY_HOME: '' });
  assert.equal(h4.antigravity, path.join(sb.env.HOME, '.gemini', 'config'), 'the default is Antigravity\'s own config folder, never Gemini CLI\'s ~/.gemini');
});

// Put the user's own files in place, integrate, check our changes are there, remove, and compare byte for byte.
const USER_FILES = {
  claude: {
    'CLAUDE.md': '# my rules\n\n- use Chinese\n',
    // JSON files are written back in their own indentation, so the fixtures are in that same shape
    'settings.json': JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool stop' }] }] }, theme: 'dark' }, null, 4) + '\n',
  },
  codex: {
    'AGENTS.md': '# my rules\n\n- be brief\n',
    'hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool stop' }] }] } }, null, 2) + '\n',
    'config.toml': 'model = "x"\n',
  },
};
for (const id of ['claude', 'codex']) {
  test(`${id}: integrate then remove returns the user's own files byte for byte`, t => {
    const sb = sandbox(t);
    const home = sb.env[`MYDASH_${id.toUpperCase()}_HOME`];
    fs.mkdirSync(home, { recursive: true });
    for (const [f, body] of Object.entries(USER_FILES[id])) fs.writeFileSync(path.join(home, f), body);
    const before = Object.fromEntries(Object.keys(USER_FILES[id]).map(f => [f, fs.readFileSync(path.join(home, f))]));
    const out = run(sb, `
      const { integrate, status } = await import('./lib/integrate.mjs');
      const dry = integrate('${id}', { dryRun: true }).map(p => p.action);
      const plan = integrate('${id}').map(p => p.action);
      const again = integrate('${id}').map(p => p.action);
      const s = status('${id}');
      const removed = integrate('${id}', { remove: true }).map(p => p.action);
      console.log(JSON.stringify({ dry, plan, again, s, removed, after: status('${id}') }));`);
    assert.ok(out.plan.includes('append-block') && out.plan.includes('link') && out.plan.includes('add-hooks'));
    assert.deepEqual(out.dry, out.plan, 'a dry run lists what the real run does');
    assert.ok(!out.again.includes('add-hooks'), 'a second run does not add the hooks again');
    assert.equal(out.s.integrated, true, JSON.stringify(out.s));
    assert.ok(out.removed.includes('remove-block') && out.removed.includes('unlink') && out.removed.includes('remove-hooks'));
    assert.equal(out.after.integrated, false);
    for (const [f, buf] of Object.entries(before)) assert.ok(fs.readFileSync(path.join(home, f)).equals(buf), `${f} is back to the original bytes`);
    assert.deepEqual(fs.readdirSync(home).sort(), Object.keys(USER_FILES[id]).sort(), 'nothing of ours is left behind');
  });

  test(`${id}: files we created are deleted again on remove`, t => {
    const sb = sandbox(t);
    const home = sb.env[`MYDASH_${id.toUpperCase()}_HOME`];
    fs.mkdirSync(home, { recursive: true });
    run(sb, `const { integrate } = await import('./lib/integrate.mjs'); integrate('${id}'); integrate('${id}', { remove: true }); console.log('{}');`);
    assert.deepEqual(fs.readdirSync(home), []);
  });
}

test('status keeps its keys: Claude reports permissions, Codex reports rules', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const { status } = await import('./lib/integrate.mjs');
    console.log(JSON.stringify({ c: Object.keys(status('claude')), x: Object.keys(status('codex')), cm: status('claude').missing, xm: status('codex').missing }));`);
  assert.deepEqual(out.c, ['agent', 'present', 'doc', 'decide', 'skill', 'permissions', 'hooks', 'missing', 'integrated']);
  assert.deepEqual(out.x, ['agent', 'present', 'doc', 'decide', 'skill', 'rules', 'hooks', 'missing', 'integrated']);
  assert.deepEqual(out.cm, ['publish-rule', 'decide-rule', 'skill', 'permissions', 'hooks']);
  assert.deepEqual(out.xm, ['publish-rule', 'decide-rule', 'skill', 'rules', 'hooks']);
});

test('hooks that belong to this install are recognised from the registry, not from a fixed list', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const a = await import('./lib/agents.mjs');
    const c = await import('./lib/agent-adapters/common.mjs');
    const { adapterFor } = await import('./lib/agent-adapters/index.mjs');
    const path = (await import('node:path')).default;
    const mine = (script, args) => ({ command: '"/usr/bin/node" "' + path.join(c.APP, 'bin', script) + '" ' + args });
    const other = { command: '"/usr/bin/node" "/elsewhere/app/bin/agent-state.mjs" busy' };
    const own = a.integratableAgents().flatMap(id => adapterFor(id).hooks?.() || []).map(h => c.isOurHook(h));
    const before = c.isOurHook(mine('agent-state.mjs', 'start tomorrow-agent'));
    a.AGENTS['tomorrow-agent'] = { name: 'Tomorrow', short: 'Tomorrow', integrate: false, caps: {} };
    const after = { start: c.isOurHook(mine('agent-state.mjs', 'start tomorrow-agent')), ask: c.isOurHook(mine('agent-ask.mjs', 'tomorrow-agent')) };
    delete a.AGENTS['tomorrow-agent'];
    console.log(JSON.stringify({ own, before, after,
      otherInstall: c.isOurHook(other), user: c.isOurHook({ command: 'other-tool stop' }), nothing: c.isOurHook(undefined),
      unknownId: c.isOurHook(mine('agent-ask.mjs', 'nobody')), ours: c.isOurHook(mine('agent-state.mjs', 'idle codex')) }));`);
  assert.ok(out.own.length >= 8 && out.own.every(Boolean), 'every hook an adapter installs is recognised as ours');
  assert.equal(out.before, false);
  assert.deepEqual(out.after, { start: true, ask: true });
  assert.equal(out.otherInstall, false, 'a hook that points into another install is not ours');
  assert.equal(out.user, false);
  assert.equal(out.nothing, false);
  assert.equal(out.unknownId, false);
  assert.equal(out.ours, true);
});

test('foliopier integrate takes its valid values from the registry', t => {
  const sb = sandbox(t);
  const cli = args => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mydash.mjs'), ...args], { cwd: ROOT, env: sb.env, encoding: 'utf8' });
  const bad = cli(['integrate', 'cursor']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Usage: foliopier integrate claude\|codex\|antigravity\|workbuddy\|opencode\|deepseek\|openclaw\|grok\|all \[--dry-run\] \[--remove\]/);
  const help = cli(['--help']);
  assert.match(help.stdout, /foliopier integrate claude\|codex\|antigravity\|workbuddy\|opencode\|deepseek\|openclaw\|grok\|all \[--dry-run\] \[--remove\] \[--no-hooks\]   teach Claude Code \/ Codex \/ Antigravity \/ WorkBuddy \/ OpenCode \/ DeepSeek Harness \/ OpenClaw \/ Grok Build to use FolioPier AI/);
  // `all` skips an agent that is not there only when its registry row asks for it (Antigravity): Claude Code and Codex are set up
  // by `all` as before, even when their folders do not exist yet (the sandbox has none)
  const all = cli(['integrate', 'all', '--dry-run', '--json']);
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(Object.keys(JSON.parse(all.stdout).changes), ['claude', 'codex']);
  fs.mkdirSync(sb.env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  const present = cli(['integrate', 'all', '--dry-run', '--json']);
  assert.equal(present.status, 0, present.stderr);
  assert.deepEqual(Object.keys(JSON.parse(present.stdout).changes), ['claude', 'codex', 'antigravity']);
  // naming it still sets it up; and removing with `all` still covers every agent
  fs.rmSync(sb.env.MYDASH_ANTIGRAVITY_DATA, { recursive: true });
  const named = cli(['integrate', 'antigravity', '--dry-run', '--json']);
  assert.deepEqual(Object.keys(JSON.parse(named.stdout).changes), ['antigravity']);
  const remove = cli(['integrate', 'all', '--remove', '--dry-run', '--json']);
  assert.deepEqual(Object.keys(JSON.parse(remove.stdout).changes), ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  const flags = run(sb, `const a = await import('./lib/agents.mjs'); console.log(JSON.stringify(Object.fromEntries(a.agentIds().map(id => [id, a.AGENTS[id].integrateAllNeedsPresence === true]))));`);
  assert.deepEqual(flags, { claude: false, codex: false, antigravity: true, workbuddy: true, opencode: true, deepseek: true, openclaw: true, grok: true });
});

test('doctor and install-time lists use the registry and keep their per-agent checks', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.env.MYDASH_CLAUDE_HOME, { recursive: true });
  fs.mkdirSync(sb.env.MYDASH_CODEX_HOME, { recursive: true });
  const out = run(sb, `
    const { integrate, hookHealth, status } = await import('./lib/integrate.mjs');
    const { onboardingStatus } = await import('./lib/onboarding.mjs');
    integrate('claude'); integrate('codex');
    const h = { claude: hookHealth('claude'), codex: hookHealth('codex') };
    console.log(JSON.stringify({ h, onboarding: onboardingStatus().agents.map(a => [a.id, a.name, a.present, a.integrated]) }));`);
  assert.equal(out.h.claude.untrusted, null);
  assert.deepEqual(out.h.claude.problems, []);
  assert.equal(out.h.codex.untrusted, 4, 'fresh Codex hooks are not trusted yet');
  assert.match(out.h.codex.problems[0], /4 FolioPier AI hooks are not trusted in Codex yet/);
  assert.match(out.h.codex.fix, /type \/hooks/);
  // Antigravity counts as installed only when its data folder exists (the sandbox has none)
  assert.deepEqual(out.onboarding, [['claude', 'Claude Code', true, true], ['codex', 'Codex', true, true], ['antigravity', 'Antigravity', false, false], ['workbuddy', 'WorkBuddy', false, false], ['opencode', 'OpenCode', false, false], ['deepseek', 'DeepSeek Harness', false, false], ['openclaw', 'OpenClaw', false, false], ['grok', 'Grok Build', false, false]]);
});

function listFiles(dirs, re) {
  const out = [];
  const walk = d => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = `${d}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (re.test(e.name)) out.push(rel);
    }
  };
  for (const d of dirs) walk(d);
  return out;
}
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// The scanner: one line at a time, an agent id as a quoted string (' " or a template literal) in a position that decides behaviour.
// Not flagged on purpose: transport names ('codex-app', 'claude-remote'), CSS classes ('ag-claude') and object keys (claude: ...).
const AGENT_ID = '(claude|codex|antigravity|workbuddy|opencode|deepseek|openclaw|grok)';
const BAD_AGENT_LITERAL = [
  new RegExp(`(['"\`])${AGENT_ID}\\1\\s*(?:===?|!==?)`), // 'codex' === x
  new RegExp(`(?:===?|!==?)\\s*(['"\`])${AGENT_ID}\\1`), // x !== 'codex', x === \`codex\`
  new RegExp(`\\bcase\\s*(['"\`])${AGENT_ID}\\1\\s*:`), // case 'claude':
  new RegExp(`\\.(?:includes|startsWith|endsWith|indexOf)\\s*\\(\\s*(['"\`])${AGENT_ID}\\1`), // s.includes('codex')
  new RegExp(`\\[[^\\n]*(['"\`])${AGENT_ID}\\1[^\\n]*\\]`), // an id literal anywhere between [ and ] on one line: any element position, whatever precedes it (['claude'] lookups too)
];
const hardCodesAgent = line => BAD_AGENT_LITERAL.some(re => re.test(line));

test('the guard scanner flags hard-coded agent ids and leaves transport names, CSS classes and object keys alone', () => {
  for (const line of [
    "if (r.agent === 'codex') {", "if ('claude' !== agent) return;", 'if (a == "codex")', 'x != "antigravity"', 'return which === `codex`;',
    "case 'claude':", 'case "codex": return 1;', "if (name.includes('codex')) {", "agent.startsWith('claude')",
    "['claude', 'codex'].includes(id)", "const ids = ['codex'];", "const ids = ['x', 'y', 'antigravity'];", 'const l = [`claude`, 1];', "AGENTS['codex'].name", "const ids = [agentIds()[0], 'codex'];", "tools.includes ('claude')", "case'codex':", "if (list.indexOf  ( 'codex' ) >= 0)", "x ===  'codex'", "x\t!==\t'claude'",
  ]) assert.equal(hardCodesAgent(line), true, line);
  for (const line of [
    "transport === 'codex-app'", "const c = 'claude-remote';", "['codex-app', 'claude-remote'].includes(t)", "icon.className = 'ag-claude';",
    "const m = { claude: 1, codex: 2 };", "claude: { name: 'Claude Code' },", "const k = 'ag-' + id;", "s.includes('claude-remote')", "x.startsWith('antigravity-agentapi')",
    "// the Claude Code and Codex agents", "const y = agentIds()[0];", "const t = ['codex-app', 'tmux'];", "const t = [first[0], 'claude-remote', 'tmux'];", "const u = ['ag-claude', 'ag-codex'];",
  ]) assert.equal(hardCodesAgent(line), false, line);
});

test('no hard-coded agent ids outside agent-specific files', () => {
  // 允许：登记表本身、各家适配对象、各家专属模块（文件名以 Agent id 开头），以及两个钩子入口
  // （agent-ask / agent-state 天生按 Agent 分派，但它们校验 Agent 名时也要用 agentIds()）
  const allowed = f => /^lib\/agents\.mjs$|^lib\/agent-adapters\/|^lib\/locales\/|^bin\/agent-(ask|state)\.mjs$|(^|\/)(claude|codex|antigravity|workbuddy|opencode|deepseek|openclaw|grok)-[^/]+\.m?js$/.test(f);
  const hits = [];
  for (const f of listFiles(['lib', 'bin', 'static'], /\.m?js$/).concat(['server.mjs'])) {
    if (allowed(f)) continue;
    read(f).split('\n').forEach((line, i) => { if (hardCodesAgent(line)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});

test('capabilities match what each agent really does today, and callers cannot change the registry', t => {
  const out = run(sandbox(t), `
    const a = await import('./lib/agents.mjs');
    const c = a.agentCaps('claude'); c.send.push('smoke-signal'); c.images = true; c.questions = 'none';
    const i = a.agentInfo('codex'); i.caps.send.length = 0; i.caps.plans = true;
    console.log(JSON.stringify({
      claude: a.agentCaps('claude'), codex: a.agentCaps('codex'),
      can: [a.agentCan('claude', 'claude-remote'), a.agentCan('claude', 'codex-app'), a.agentCan('codex', 'codex-app'), a.agentCan('codex', 'claude-remote'), a.agentCan('cursor', 'tmux'), a.agentCan('claude', 'tmux')],
      fallback: a.fallbackAgent(), names: [a.agentNames('and'), a.agentNames('or'), a.agentNames('or', ['claude'])],
      unknownTwice: a.agentCaps('cursor').send === a.agentCaps('cursor').send,
    }));`);
  // images reach only the Codex app today; Claude Code is reached by tmux and Remote Control; only Codex has native questions
  assert.deepEqual(out.claude, { questions: 'hook', plans: true, permissions: 'hook', send: ['tmux', 'claude-remote'], images: false, backgroundWait: true, nativeQuestions: false });
  assert.deepEqual(out.codex, { questions: 'hook', plans: false, permissions: 'hook', send: ['tmux', 'codex-app'], images: true, backgroundWait: false, nativeQuestions: true });
  assert.deepEqual(out.can, [true, false, true, false, false, true]);
  assert.equal(out.fallback, 'codex');
  assert.deepEqual(out.names, ['Claude Code, Codex, Antigravity, WorkBuddy, OpenCode, DeepSeek Harness, OpenClaw and Grok Build', 'Claude Code, Codex, Antigravity, WorkBuddy, OpenCode, DeepSeek Harness, OpenClaw or Grok Build', 'Claude Code']);
  assert.equal(out.unknownTwice, false);
});

test('pages hand the browser the registry: names, inline icons and caps, in registry order', t => {
  const out = run(sandbox(t), `
    const v = await import('./lib/views.mjs');
    const a = v.agentsForBrowser();
    console.log(JSON.stringify({ ids: Object.keys(a), claude: { ...a.claude, icon: a.claude.icon.slice(0, 4) }, icons: Object.values(a).map(x => x.icon.startsWith('<svg')), bare: Object.keys(v.agentsForBrowser({ icons: false }).codex),
      cursorIcon: v.agentIcon('cursor') === v.ICON.bot, codexIcon: v.agentIcon('codex') === v.ICON.chatgpt }));`);
  assert.deepEqual(out.ids, ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  assert.equal(out.claude.name, 'Claude Code');
  assert.equal(out.claude.short, 'Claude');
  assert.equal(out.claude.caps.images, false);
  assert.deepEqual(out.icons, [true, true, true, true, true, true, true, true]);
  assert.deepEqual(out.bare, ['name', 'short', 'caps']);
  assert.equal(out.cursorIcon, true);
  assert.equal(out.codexIcon, true);
});

test('the hook entry points act for the agent they are told about: registered id, omitted (Claude Code), unknown (Claude Code)', async t => {
  const sb = sandbox(t);
  // agent-ask: a real permission event; a fake FolioPier on a local port records which tool the request names
  const seen = [];
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/prompts') { seen.push(JSON.parse(body)); res.end(JSON.stringify({ id: 'p1' })); }
      else res.end(JSON.stringify({ status: 'cancelled' })); // wait: the question is gone, the hook ends quietly
    });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  t.after(() => fake.close());
  const event = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { description: 'list files' }, session_id: 'sess-hook-0001', cwd: sb.root };
  const ask = args => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'agent-ask.mjs'), ...args], { cwd: ROOT, env: { ...sb.env, MYDASH_PORT: String(fake.address().port), MYDASH_PROMPT_MODE: 'hold' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { err += c; });
    child.on('close', status => resolve({ status, out, err }));
    child.stdin.end(JSON.stringify(event));
  });
  const asked = {};
  for (const [name, args] of [['codex', ['codex']], ['claude', ['claude']], ['omitted', []], ['unknown', ['nobody']]]) {
    seen.length = 0;
    const r = await ask(args);
    assert.equal(r.status, 0, name + ': ' + r.err);
    assert.equal(seen.length, 1, name + ' sent one request');
    asked[name] = { tool: seen[0].tool, both: seen[0].both };
  }
  // Claude Code questions at the terminal and in FolioPier at once (both); Codex's permission asks do not
  assert.deepEqual(asked, { codex: { tool: 'codex', both: false }, claude: { tool: 'claude', both: true }, omitted: { tool: 'claude', both: true }, unknown: { tool: 'claude', both: true } });

  // agent-state: a real "user sent a message" event; the rule it hands back is each agent's own
  const state = args => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'agent-state.mjs'), 'busy', ...args], { cwd: ROOT, env: sb.env, input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-hook-0002', cwd: sb.root }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const codexOut = state(['codex']);
  assert.match(JSON.parse(codexOut).hookSpecificOutput.additionalContext, /request_user_input/);
  for (const args of [['claude'], [], ['nobody']]) {
    fs.rmSync(path.join(sb.env.MYDASH_HOME, 'state'), { recursive: true, force: true }); // each run is a first message again
    const out = state(args);
    assert.match(out, /AskUserQuestion/, JSON.stringify(args));
    assert.doesNotMatch(out, /request_user_input/, JSON.stringify(args));
  }
});

test('the source filter lists agents in registry order, then Other, and reads names and icons from the registry', t => {
  const out = run(sandbox(t), `
    const v = await import('./lib/views.mjs');
    const item = (slug, agent, at) => ({ project: 'demo', slug, title: slug, updated: at, created: at, versions: [{ v: 1, title: slug, agent, time: at, files: [{ path: 'a.md', size: 1, kind: 'md' }], main: 'a.md' }] });
    // Recent times: unread items older than the auto-archive window (14 days) leave the list.
    const at = hours => new Date(Date.now() - hours * 3600_000).toISOString();
    const html = v.homePage([item('a', 'codex', at(3)), item('b', 'cursor', at(2)), item('c', 'claude', at(1))]);
    const seg = html.match(/<div class="seg agent-seg"[\\s\\S]*?<\\/div>/)[0];
    console.log(JSON.stringify({ keys: [...seg.matchAll(/data-agent="([^"]+)"/g)].map(m => m[1]), shorts: [...seg.matchAll(/<span>([^<]+)<\\/span>/g)].map(m => m[1]), svgs: (seg.match(/<svg/g) || []).length,
      footer: /deliverables from your agents</.test(html),
      pageAgents: JSON.parse(html.split('id="agents-data">')[1].split('</script>')[0]) }));`);
  assert.deepEqual(out.keys, ['all', 'claude', 'codex', 'other']);
  assert.deepEqual(out.shorts, ['Claude', 'Codex', 'Other']);
  assert.equal(out.svgs, 3);
  assert.equal(out.footer, true);
  // the data every page hands the browser (app.js, sessions.js): { name, short, icon: inline SVG, caps } per agent, registry order
  assert.deepEqual(Object.keys(out.pageAgents), ['claude', 'codex', 'antigravity', 'workbuddy', 'opencode', 'deepseek', 'openclaw', 'grok']);
  for (const a of Object.values(out.pageAgents)) {
    assert.deepEqual(Object.keys(a).sort(), ['caps', 'icon', 'name', 'short']);
    assert.match(a.icon, /^<svg/);
    assert.ok(Array.isArray(a.caps.send));
  }
});
