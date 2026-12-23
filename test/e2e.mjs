// End-to-end test that runs on macOS, Linux and Windows (no bash needed):
// install into a temp home → publish → pages and content port → doctor → integrate / remove → one-tap update → uninstall.
// Usage: node test/e2e.mjs [--service none|launchd|systemd|startup] [--port 4890]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const service = arg('--service', 'none');
const port = Number(arg('--port', 4890));
const WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mydash-e2e-'));
const env = { ...process.env, MYDASH_HOME: path.join(tmp, 'home'), MYDASH_CLAUDE_HOME: path.join(tmp, 'claude'), MYDASH_CODEX_HOME: path.join(tmp, 'codex'), MYDASH_ANTIGRAVITY_HOME: path.join(tmp, 'antigravity-config'), MYDASH_AGENT_HOMES: path.join(tmp, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(tmp, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(tmp, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(tmp, 'antigravity-data'), MYDASH_CLAUDE_PROJECTS: path.join(tmp, 'none'), MYDASH_LANG: 'en', MYDASH_TAILSCALE_CLI: path.join(tmp, 'no-tailscale') };
delete env.CLAUDE_CODE_SESSION_ID; delete env.CODEX_THREAD_ID; delete env.MYDASH_PORT; delete env.MYDASH_BASE_URL;
fs.mkdirSync(env.MYDASH_CLAUDE_HOME, { recursive: true }); fs.mkdirSync(env.MYDASH_CODEX_HOME, { recursive: true });
const bin = path.join(tmp, 'bin');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const node = (args, opts = {}) => spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 600_000, ...opts });
// the installed command, the way a user's shell would run it
const mydash = (args, opts = {}) => WIN
  ? spawnSync(path.join(bin, 'foliopier.cmd'), args, { env, encoding: 'utf8', shell: true, timeout: 300_000, ...opts })
  : spawnSync(path.join(bin, 'foliopier'), args, { env, encoding: 'utf8', timeout: 300_000, ...opts });
const json = r => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { ok: false, raw: (r.stdout || '') + (r.stderr || '') }; } };
// node:http instead of fetch: fetch silently ignores a custom Host header
const get = (url, host) => new Promise(resolve => {
  const u = new URL(url);
  const req = http.get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: host ? { Host: host } : {}, timeout: 5000 }, res => {
    let text = ''; res.setEncoding('utf8'); res.on('data', d => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, text, headers: { get: k => res.headers[k.toLowerCase()] } }));
  });
  req.on('error', e => resolve({ status: 0, text: String(e) })); req.on('timeout', () => req.destroy(new Error('timeout')));
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const B = `http://127.0.0.1:${port}`, C = `http://127.0.0.1:${port + 1}`;

console.log(`mydash e2e · ${process.platform} · service=${service} · ${tmp}`);
try {
  console.log('install');
  const ins = json(node([path.join(ROOT, 'bin', 'mydash.mjs'), 'setup', 'install', '--access', 'local', '--port', String(port), '--service', service, '--office', 'no', '--bin-dir', bin, '--lang', 'en', '--json'], { cwd: ROOT }));
  ok('setup install ok', ins.ok, JSON.stringify(ins).slice(0, 400));
  ok('command installed', fs.existsSync(path.join(bin, WIN ? 'mydash.cmd' : 'mydash')));
  ok('primary command installed', fs.existsSync(path.join(bin, WIN ? 'foliopier.cmd' : 'foliopier')));
  const legacy = spawnSync(path.join(bin, WIN ? 'mydash.cmd' : 'mydash'), ['doctor', '--json'], { env, encoding: 'utf8', shell: WIN, timeout: 30000 });
  const legacyDoc = json(legacy);
  ok('legacy command reads the same installation', legacy.status === 0 && legacyDoc.ok && legacyDoc.url === ins.url.replace(/\/$/, ''), JSON.stringify({ result: legacyDoc, exitCode: legacy.status, stderr: legacy.stderr }).slice(0, 1200));
  if (!WIN) ok('config.json is readable only by the user', (fs.statSync(path.join(env.MYDASH_HOME, 'config.json')).mode & 0o777) === 0o600);
  if (WIN) ok('Git Bash command installed too', fs.existsSync(path.join(bin, 'mydash')));
  ok('workbench port answers', (await get(`${B}/healthz`)).status === 200);
  ok('content port answers', (await get(`${C}/healthz`, `127.0.0.1:${port + 1}`)).status === 200);

  console.log('publish');
  const fx = path.join(tmp, 'fx');
  node([path.join(ROOT, 'test', 'fixtures.mjs'), fx]);
  const p1 = json(mydash(['publish', 'plan.md', '-p', 'e2e', '--slug', 'plan', '--json'], { cwd: fx }));
  ok('publish Markdown', p1.ok && p1.version === 1, JSON.stringify(p1).slice(0, 300));
  ok('Markdown image came along', fs.existsSync(path.join(env.MYDASH_HOME, 'data', 'e2e', 'plan', 'v1', 'img', 'chart.png')));
  const p2 = json(mydash(['publish', 'report.pdf', '-p', 'e2e', '--slug', 'pdf', '--json'], { cwd: fx }));
  ok('publish PDF', p2.ok);
  const p3 = json(mydash(['publish', 'site', '-p', 'e2e', '--slug', 'site', '--json'], { cwd: fx }));
  ok('publish an HTML folder', p3.ok);
  const secondPublish = mydash(['publish', 'plan.md', '-p', 'e2e', '--slug', 'plan', '--note', 'second', '--json'], { cwd: fx });
  const p4 = json(secondPublish);
  ok('same slug again makes v2', p4.ok && p4.version === 2,
    JSON.stringify({ result: p4, exitCode: secondPublish.status, stderr: secondPublish.stderr }).slice(0, 1500));
  // Keep failures observable under Windows file watching, not only the first publish.
  for (let v = 3; v <= 12; v++) {
    const command = mydash(['publish', 'plan.md', '-p', 'e2e', '--slug', 'plan', '--note', `revision-${v}`, '--json'], { cwd: fx });
    const result = json(command);
    ok(`repeated publish keeps version ${v}`, result.ok && result.version === v,
      JSON.stringify({ result, exitCode: command.status, stderr: command.stderr }).slice(0, 1500));
  }
  const history = JSON.parse(fs.readFileSync(path.join(env.MYDASH_HOME, 'data/e2e/plan/meta.json'), 'utf8'));
  ok('repeated publishes retain the whole history', history.versions.length === 12 && history.versions.every((v, i) => v.v === i + 1));
  await sleep(400);

  console.log('pages');
  const home = await get(`${B}/`);
  ok('home lists the item', home.status === 200 && home.text.includes('/p/e2e/plan'));
  const item = await get(`${B}/p/e2e/plan`);
  ok('item page renders', item.status === 200 && item.text.includes('class="prose"'));
  const raw = await get(`${C}/f/e2e/site/v1/index.html`, `127.0.0.1:${port + 1}`);
  ok('HTML served from the content port', raw.status === 200 && /<html/i.test(raw.text));
  const sandboxed = await get(`${B}/f/e2e/site/v1/index.html`);
  ok('HTML on the workbench port is sandboxed', /sandbox/.test(sandboxed.headers?.get?.('content-security-policy') || ''));
  ok('wrong Host is refused', (await get(`${B}/`, 'evil.example')).status === 421);

  console.log('doctor');
  const doc = json(mydash(['doctor', '--json']));
  ok('doctor ok', doc.ok, JSON.stringify(doc.checks?.filter(c => !c.ok)).slice(0, 400));

  console.log('integrate');
  fs.writeFileSync(path.join(env.MYDASH_CLAUDE_HOME, 'CLAUDE.md'), '# mine\n');
  mydash(['integrate', 'claude']); mydash(['integrate', 'codex']);
  ok('Claude Code rule added', fs.readFileSync(path.join(env.MYDASH_CLAUDE_HOME, 'CLAUDE.md'), 'utf8').includes('mydash:begin'));
  ok('skill linked', fs.existsSync(path.join(env.MYDASH_CLAUDE_HOME, 'skills', 'mydash', 'SKILL.md')));
  ok('Codex rules written', fs.existsSync(path.join(env.MYDASH_CODEX_HOME, 'rules', 'mydash.rules')));
  const claudePermissions = JSON.parse(fs.readFileSync(path.join(env.MYDASH_CLAUDE_HOME, 'settings.json'), 'utf8')).permissions.allow;
  ok('Claude allows the primary and legacy publish commands', ['Bash(foliopier publish:*)', 'Bash(mydash publish:*)'].every(x => claudePermissions.includes(x)));
  const codexRules = fs.readFileSync(path.join(env.MYDASH_CODEX_HOME, 'rules', 'mydash.rules'), 'utf8');
  ok('Codex allows the primary and legacy publish commands', ['pattern=["foliopier", "publish"]', 'pattern=["mydash", "publish"]'].every(x => codexRules.includes(x)));
  mydash(['integrate', 'claude', '--remove']); mydash(['integrate', 'codex', '--remove']);
  ok('Claude Code rule removed cleanly', fs.readFileSync(path.join(env.MYDASH_CLAUDE_HOME, 'CLAUDE.md'), 'utf8') === '# mine\n');
  ok('Codex rules removed', !fs.existsSync(path.join(env.MYDASH_CODEX_HOME, 'rules', 'mydash.rules')));

  // Antigravity: its data folder decides "installed"; rules, skill and hooks go under its config folder (both are temp folders here)
  console.log('integrate antigravity');
  const agyHome = env.MYDASH_ANTIGRAVITY_HOME, agyHooks = path.join(agyHome, 'hooks.json'), agyDoc = path.join(agyHome, 'GEMINI.md');
  fs.mkdirSync(env.MYDASH_ANTIGRAVITY_DATA, { recursive: true }); fs.mkdirSync(agyHome, { recursive: true });
  const userHooks = JSON.stringify({ mine: { Stop: [{ type: 'command', command: 'other-tool stop', timeout: 3 }] } }, null, 2) + '\n';
  fs.writeFileSync(agyHooks, userHooks); fs.writeFileSync(agyDoc, '# mine\n');
  const agyDry = json(mydash(['integrate', 'antigravity', '--dry-run', '--json']));
  ok('Antigravity dry run lists the changes and writes nothing', agyDry.ok && agyDry.changes.antigravity.some(c => c.action === 'add-hooks') && fs.readFileSync(agyHooks, 'utf8') === userHooks);
  mydash(['integrate', 'antigravity']);
  ok('Antigravity rules added to GEMINI.md', ['mydash:begin', 'mydash:decide:begin', 'ask_question', 'BypassSandbox'].every(x => fs.readFileSync(agyDoc, 'utf8').includes(x)));
  ok('Antigravity skill linked', fs.existsSync(path.join(agyHome, 'skills', 'mydash', 'SKILL.md')));
  const agyJson = JSON.parse(fs.readFileSync(agyHooks, 'utf8'));
  ok('Antigravity hooks go in their own named set and the user\'s set is untouched', JSON.stringify(agyJson.mine) === JSON.stringify(JSON.parse(userHooks).mine) && Object.keys(agyJson.foliopier).sort().join() === 'PreInvocation,PreToolUse,SessionStart,Stop');
  ok('Antigravity PreToolUse is a matcher group, the others are flat lists', agyJson.foliopier.PreToolUse[0].hooks[0].timeout === 600 && agyJson.foliopier.Stop[0].timeout === 5 && agyJson.foliopier.Stop[0].command);
  // every installed command, run for real with a made-up event: nothing on stdout, exit 0 (a printed {} would deny the tool call)
  const agyCmds = [...agyJson.foliopier.SessionStart, ...agyJson.foliopier.PreInvocation, ...agyJson.foliopier.Stop, ...agyJson.foliopier.PreToolUse[0].hooks].map(h => h.command);
  const agyRuns = agyCmds.map(c => spawnSync(c, { env, shell: true, input: JSON.stringify({ hookEventName: 'PreToolUse', conversationId: '00000000-0000-4000-8000-000000000000', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }), encoding: 'utf8', timeout: 60_000 }));
  ok('Antigravity hook commands print nothing and exit 0', agyRuns.length === 4 && agyRuns.every(r => r.status === 0 && r.stdout === ''), JSON.stringify(agyRuns.map(r => [r.status, r.stdout, r.stderr])).slice(0, 300));
  const agyStatus = json(mydash(['doctor', '--json'])).integrations?.antigravity;
  ok('doctor sees Antigravity as integrated, permissions not applicable', agyStatus?.integrated === true && agyStatus.permissions === 'n/a');
  mydash(['integrate', 'antigravity', '--remove']);
  ok('Antigravity user files are byte for byte back', fs.readFileSync(agyHooks, 'utf8') === userHooks && fs.readFileSync(agyDoc, 'utf8') === '# mine\n');
  ok('Antigravity skill link removed, nothing left behind', !fs.existsSync(path.join(agyHome, 'skills')) && fs.readdirSync(agyHome).sort().join() === 'GEMINI.md,hooks.json');

  // One-tap update from the page: the updater must outlive the service restart it causes
  // (Windows taskkill /T, systemd cgroups, launchd). A local repository plays GitHub: the installed
  // code as release vX, and a vX+1 that only bumps the version.
  console.log('update');
  const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', timeout: 120_000 });
  const cur = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const next = cur.replace(/\d+$/, n => String(Number(n) + 1));
  const work = path.join(tmp, 'upd-work'), origin = path.join(tmp, 'upd-origin.git'), usrc = path.join(tmp, 'upd-src');
  fs.cpSync(ROOT, work, { recursive: true, filter: f => !['.git', 'node_modules'].includes(path.basename(f)) });
  git(work, 'init', '-q', '-b', 'main'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'release'); git(work, 'tag', `v${cur}`);
  // name the branch everywhere: a bare repository's default branch follows the machine's git config (master on CI)
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin); git(work, 'push', '-q', origin, 'main', '--tags');
  const cl = git(tmp, 'clone', '-q', '-b', 'main', origin, usrc);
  ok('test repository cloned', cl.status === 0 && git(usrc, 'rev-parse', 'HEAD').status === 0, cl.stderr);
  const pj = path.join(work, 'package.json');
  fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace(`"version": "${cur}"`, `"version": "${next}"`));
  git(work, 'commit', '-q', '-am', 'next release'); git(work, 'tag', `v${next}`); git(work, 'push', '-q', origin, 'main', '--tags');
  const cfgPath = path.join(env.MYDASH_HOME, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, source: usrc, sourceRemote: origin, toolPath: process.env.PATH }, null, 2));
  const post = body => new Promise(resolve => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/api/update', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, timeout: 60_000 }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', d => { text += d; }); res.on('end', () => { try { resolve(JSON.parse(text)); } catch { resolve({ status: res.statusCode, text }); } });
    });
    req.on('error', e => resolve({ error: String(e) })); req.end(JSON.stringify(body));
  });
  const seen = await post({ action: 'check' });
  ok(`sees v${next} in the repository`, seen.available && seen.latest?.version === next, JSON.stringify(seen).slice(0, 300));
  await post({ action: 'start' });
  let st = {}; const stages = new Set();
  for (let i = 0; i < 600; i++) {
    await sleep(500);
    const r = await get(`${B}/api/update`);
    try { st = JSON.parse(r.text); } catch { continue; }
    if (st.running?.stage) stages.add(st.running.stage);
    if (st.current === next && !st.running) break;
  }
  const ulog = (() => { try { return fs.readFileSync(path.join(env.MYDASH_HOME, 'logs', 'update.log'), 'utf8').slice(-1500); } catch { return 'no update.log'; } })();
  ok(`one-tap update installs v${next} and the service comes back`, st.current === next && st.last?.ok === true, JSON.stringify(st).slice(0, 400) + '\n' + ulog);
  ok('page still answers after the update', (await get(`${B}/healthz`)).status === 200);
  ok('the page can show how far the update got', stages.size > 0 && [...stages].every(x => ['fetch', 'switch', 'deps', 'install', 'rollback'].includes(x)), [...stages].join(', ') || 'no stage seen');

  console.log('uninstall');
  const uninstallCommand = mydash(['uninstall', '--purge', '--json']);
  const un = json(uninstallCommand);
  ok('uninstall ok', un.ok, JSON.stringify({ result: un, exitCode: uninstallCommand.status, stderr: uninstallCommand.stderr }).slice(0, 2500));
  ok('primary alias removed', !fs.existsSync(path.join(bin, WIN ? 'foliopier.cmd' : 'foliopier')));
  ok('legacy alias removed', !fs.existsSync(path.join(bin, WIN ? 'mydash.cmd' : 'mydash')));
  await sleep(1500);
  ok('server stopped', (await get(`${B}/healthz`)).status === 0);
  ok('home folder removed', !fs.existsSync(env.MYDASH_HOME));
} finally {
  // make sure nothing is left running even if a step failed
  node([path.join(ROOT, 'bin', 'mydash.mjs'), 'uninstall', '--purge', '--json']);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
