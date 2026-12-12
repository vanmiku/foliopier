// The agent registry (lib/agents.mjs) and the per-agent adapters (lib/agent-adapters/<id>.mjs):
// one table of agents, one hand-written adapter per integratable agent, and integrate / refresh / doctor driven by them.
// Everything runs in a child process with a temp HOME, MYDASH_HOME and agent homes: nothing outside the temp folder is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'), MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CODEX_HOME: path.join(root, 'codex'), MYDASH_LANG: 'en' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  return { root, env };
}
// Run a snippet (ES module, top-level await) in the sandbox; its stdout must be one JSON value.
function run(sb, script, extraEnv = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: { ...sb.env, ...extraEnv }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the registry lists claude and codex, in display order, and knows nothing else', t => {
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
  assert.deepEqual(out.ids, ['claude', 'codex']);
  assert.deepEqual(out.integratable, ['claude', 'codex']);
  assert.equal(out.name, 'Claude Code');
  assert.equal(out.known, true);
  assert.deepEqual(out.cursor, { id: 'cursor', name: 'cursor', short: 'cursor', known: false });
  assert.equal(out.none, null);
  assert.deepEqual(out.names, { claude: 'Claude Code', codex: 'Codex' });
  assert.equal(out.caps.questions, 'hook');
  assert.equal(out.caps.plans, true);
  assert.deepEqual(out.unknownCaps, { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false, nativeQuestions: false });
  assert.deepEqual(out.protoCaps, out.unknownCaps);
  assert.deepEqual(out.rows, {
    claude: { icon: 'spark', sessionEnv: 'CLAUDE_CODE_SESSION_ID', process: '^claude\\b', integrate: true },
    codex: { icon: 'chatgpt', sessionEnv: 'CODEX_THREAD_ID', process: '^codex\\b', integrate: true },
  });
});

test('every integratable agent has an adapter whose targets sit under its home', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const { integratableAgents } = await import('./lib/agents.mjs');
    const { adapterFor } = await import('./lib/agent-adapters/index.mjs');
    const base = process.env.MYDASH_TEST_BASE;
    console.log(JSON.stringify(integratableAgents().map(id => {
      const ad = adapterFor(id), tg = ad.targets(base);
      return { id, adapterId: ad.id, tg, hookFile: ad.hookFile, hooks: ad.hooks(), decide: { en: ad.decideText('en'), zh: ad.decideText('zh') }, detail: ad.hookDetail() };
    })));`, { MYDASH_TEST_BASE: path.join(sb.root, 'some-base') });
  const base = path.join(sb.root, 'some-base');
  assert.deepEqual(out.map(r => r.id), ['claude', 'codex']);
  for (const r of out) {
    assert.equal(r.adapterId, r.id);
    assert.equal(r.tg.base, base);
    for (const k of ['doc', 'skill', 'hooks']) assert.ok(r.tg[k].startsWith(base + path.sep), `${r.id}.${k} is under the base: ${r.tg[k]}`);
    assert.ok(['claude-settings', 'codex-hooks', 'antigravity-hooks'].includes(r.hookFile));
    assert.ok(r.hooks.length >= 4);
    for (const h of r.hooks) { assert.equal(typeof h.event, 'string'); assert.equal(typeof h.command, 'string'); assert.equal(typeof h.timeout, 'number'); }
    assert.match(r.decide.en, /^## Decisions and to-dos/);
    assert.match(r.decide.zh, /^## 要用户拍板/);
    assert.equal(typeof r.detail, 'string');
  }
  assert.equal(path.basename(out[0].tg.hooks), 'settings.json'); // Claude keeps permissions and hooks in one file
  assert.equal(path.basename(out[0].tg.doc), 'CLAUDE.md');
  assert.equal(path.basename(out[1].tg.doc), 'AGENTS.md');
  assert.equal(path.basename(out[1].tg.hooks), 'hooks.json');
});

test('agentHomes keeps returning claude and codex with the old environment precedence', t => {
  const sb = sandbox(t);
  const homes = env => run(sb, `const { agentHomes } = await import('./lib/integrate.mjs'); console.log(JSON.stringify(agentHomes()));`, env);
  const h1 = homes({});
  assert.deepEqual(Object.keys(h1), ['claude', 'codex']);
  assert.equal(h1.claude, sb.env.MYDASH_CLAUDE_HOME);
  assert.equal(h1.codex, sb.env.MYDASH_CODEX_HOME);
  const x = path.join(sb.root, 'x');
  const h2 = homes({ MYDASH_CLAUDE_HOME: '', CLAUDE_CONFIG_DIR: path.join(x, 'cfg'), MYDASH_CODEX_HOME: '', CODEX_HOME: path.join(x, 'cx') });
  assert.deepEqual(h2, { claude: path.join(x, 'cfg'), codex: path.join(x, 'cx') });
  const h3 = homes({ MYDASH_CLAUDE_HOME: '', CLAUDE_CONFIG_DIR: '', MYDASH_CODEX_HOME: '', CODEX_HOME: '' });
  assert.deepEqual(h3, { claude: path.join(sb.env.HOME, '.claude'), codex: path.join(sb.env.HOME, '.codex') });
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
    const mine = (script, args) => ({ command: '"/usr/bin/node" "' + c.APP + '/bin/' + script + '" ' + args });
    const other = { command: '"/usr/bin/node" "/elsewhere/app/bin/agent-state.mjs" busy' };
    const own = a.integratableAgents().flatMap(id => adapterFor(id).hooks()).map(h => c.isOurHook(h));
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
  assert.match(bad.stderr, /Usage: foliopier integrate claude\|codex\|all \[--dry-run\] \[--remove\]/);
  const help = cli(['--help']);
  assert.match(help.stdout, /foliopier integrate claude\|codex\|all \[--dry-run\] \[--remove\] \[--no-hooks\]   teach Claude Code \/ Codex to use FolioPier AI/);
  const all = cli(['integrate', 'all', '--dry-run', '--json']);
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(Object.keys(JSON.parse(all.stdout).changes), ['claude', 'codex']);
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
  assert.deepEqual(out.onboarding, [['claude', 'Claude Code', true, true], ['codex', 'Codex', true, true]]);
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

test('no hard-coded agent ids outside agent-specific files', () => {
  // 允许：登记表本身、各家适配对象、各家专属模块（文件名以 Agent id 开头），以及两个钩子入口
  // （agent-ask / agent-state 天生按 Agent 分派，但它们校验 Agent 名时也要用 agentIds()）
  const allowed = f => /^lib\/agents\.mjs$|^lib\/agent-adapters\/|^lib\/locales\/|^bin\/agent-(ask|state)\.mjs$|(^|\/)(claude|codex|antigravity)-[^/]+\.m?js$/.test(f);
  const bad = /(['"])(claude|codex|antigravity)\1\s*(===|!==)|(===|!==)\s*(['"])(claude|codex|antigravity)\5|\[\s*(['"])(claude|codex|antigravity)\7\s*,/;
  const hits = [];
  for (const f of listFiles(['lib', 'bin', 'static'], /\.m?js$/).concat(['server.mjs'])) {
    if (allowed(f)) continue;
    read(f).split('\n').forEach((line, i) => { if (bad.test(line)) hits.push(`${f}:${i + 1}`); });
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
  assert.deepEqual(out.names, ['Claude Code and Codex', 'Claude Code or Codex', 'Claude Code']);
  assert.equal(out.unknownTwice, false);
});

test('pages hand the browser the registry: names, inline icons and caps, in registry order', t => {
  const out = run(sandbox(t), `
    const v = await import('./lib/views.mjs');
    const a = v.agentsForBrowser();
    console.log(JSON.stringify({ ids: Object.keys(a), claude: { ...a.claude, icon: a.claude.icon.slice(0, 4) }, icons: Object.values(a).map(x => x.icon.startsWith('<svg')), bare: Object.keys(v.agentsForBrowser({ icons: false }).codex),
      cursorIcon: v.agentIcon('cursor') === v.ICON.bot, codexIcon: v.agentIcon('codex') === v.ICON.chatgpt }));`);
  assert.deepEqual(out.ids, ['claude', 'codex']);
  assert.equal(out.claude.name, 'Claude Code');
  assert.equal(out.claude.short, 'Claude');
  assert.equal(out.claude.caps.images, false);
  assert.deepEqual(out.icons, [true, true]);
  assert.deepEqual(out.bare, ['name', 'short', 'caps']);
  assert.equal(out.cursorIcon, true);
  assert.equal(out.codexIcon, true);
});

test('the hook entry points read the agent name from the registry and default to Claude Code', t => {
  const sb = sandbox(t);
  const run1 = (file, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', file), ...args], { cwd: ROOT, env: { ...sb.env, MYDASH_PORT: '9' }, input: '{}', encoding: 'utf8' });
  // an unknown agent name behaves like no name at all (Claude Code), and prints nothing: nothing is running to ask
  for (const [file, args] of [['agent-state.mjs', ['busy', 'nobody']], ['agent-state.mjs', ['busy']], ['agent-state.mjs', ['busy', 'codex']], ['agent-ask.mjs', ['nobody']], ['agent-ask.mjs', []], ['agent-ask.mjs', ['codex']]]) {
    const r = run1(file, args);
    assert.equal(r.status, 0, file + ' ' + args + ': ' + r.stderr);
    assert.equal(r.stdout, '', file + ' ' + args);
  }
});

test('the source filter lists agents in registry order, then Other, and reads names and icons from the registry', t => {
  const out = run(sandbox(t), `
    const v = await import('./lib/views.mjs');
    const item = (slug, agent, at) => ({ project: 'demo', slug, title: slug, updated: at, created: at, versions: [{ v: 1, title: slug, agent, time: at, files: [{ path: 'a.md', size: 1, kind: 'md' }], main: 'a.md' }] });
    const html = v.homePage([item('a', 'codex', '2026-12-01T10:00:00Z'), item('b', 'cursor', '2026-12-02T10:00:00Z'), item('c', 'claude', '2026-12-03T10:00:00Z')]);
    const seg = html.match(/<div class="seg agent-seg"[\\s\\S]*?<\\/div>/)[0];
    console.log(JSON.stringify({ keys: [...seg.matchAll(/data-agent="([^"]+)"/g)].map(m => m[1]), shorts: [...seg.matchAll(/<span>([^<]+)<\\/span>/g)].map(m => m[1]), svgs: (seg.match(/<svg/g) || []).length,
      footer: /deliverables from Claude Code and Codex</.test(html) }));`);
  assert.deepEqual(out.keys, ['all', 'claude', 'codex', 'other']);
  assert.deepEqual(out.shorts, ['Claude', 'Codex', 'Other']);
  assert.equal(out.svgs, 3);
  assert.equal(out.footer, true);
});
