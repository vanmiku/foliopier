// onboardingStatus().complete: true only when every agent that is present is integrated (hooks not off), no hook trust is
// pending and at least one reminder channel exists. Runs in a child process with temp homes; nothing real is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foliopier-onboard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), MYDASH_HOME: path.join(root, 'mydash'),
    MYDASH_CLAUDE_HOME: path.join(root, 'claude'), MYDASH_CODEX_HOME: path.join(root, 'codex'),
    MYDASH_ANTIGRAVITY_HOME: path.join(root, 'agy-config'), MYDASH_AGENT_HOMES: path.join(root, 'agent-homes'), MYDASH_WORKBUDDY_HOME: path.join(root, 'workbuddy'), MYDASH_WORKBUDDY_AI_HOME: path.join(root, 'workbuddy-ai'), MYDASH_ANTIGRAVITY_DATA: path.join(root, 'agy-data'), MYDASH_LANG: 'en' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'MYDASH_AGENT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID']) delete env[k];
  fs.mkdirSync(env.HOME, { recursive: true });
  return { root, env };
}
function run(sb, script) {
  script = script.replace(/import\('\.\/([^']+)'\)/g, (_, rel) => `import(${JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href)})`);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: sb.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const channel = `const { updateConfig } = await import('./lib/store.mjs');
  updateConfig(c => ({ ...c, notify: { channels: [{ id: 'c1', type: 'ntfy', name: 'Invented phone', url: 'https://ntfy.invalid/invented-topic' }] } }));`;

test('complete needs integrated agents, trusted hooks and a reminder channel', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.env.MYDASH_CLAUDE_HOME, { recursive: true });
  fs.mkdirSync(sb.env.MYDASH_CODEX_HOME, { recursive: true });
  const out = run(sb, `
    const { integrate } = await import('./lib/integrate.mjs');
    const { onboardingStatus } = await import('./lib/onboarding.mjs');
    const { allowCodexHooks } = await import('./lib/actions.mjs');
    const steps = {};
    steps.fresh = onboardingStatus().complete; steps.missingFresh = onboardingStatus().missing;
    integrate('claude'); integrate('codex');
    steps.integratedNoTrustNoChannel = onboardingStatus().complete; steps.missingTrust = onboardingStatus().missing;
    allowCodexHooks();
    steps.trustedNoChannel = onboardingStatus().complete;
    ${channel}
    const done = onboardingStatus();
    steps.all = done.complete; steps.trust = done.codexTrust; steps.channels = done.channels.length; steps.missingAll = done.missing;
    console.log(JSON.stringify(steps));`);
  assert.deepEqual(out, { fresh: false, integratedNoTrustNoChannel: false, trustedNoChannel: false, all: true, trust: 0, channels: 1, missingAll: [],
    missingFresh: ['connecting Claude Code / Codex', 'phone reminders'], missingTrust: ['allowing FolioPier’s hooks in Codex', 'phone reminders'] });
});

test('a pending Codex trust, hooks switched off or a missing integration keep it incomplete', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.env.MYDASH_CLAUDE_HOME, { recursive: true });
  fs.mkdirSync(sb.env.MYDASH_CODEX_HOME, { recursive: true });
  const out = run(sb, `
    const { integrate } = await import('./lib/integrate.mjs');
    const { onboardingStatus } = await import('./lib/onboarding.mjs');
    ${channel}
    const steps = {};
    integrate('claude'); integrate('codex');
    steps.trustPending = onboardingStatus().complete;       // Codex hooks added but not trusted yet
    const { allowCodexHooks } = await import('./lib/actions.mjs');
    allowCodexHooks();
    steps.trusted = onboardingStatus().complete;
    integrate('claude', { hooks: false });
    steps.hooksOff = onboardingStatus().agents.find(a => a.id === 'claude').hooks;
    steps.hooksOffComplete = onboardingStatus().complete;
    integrate('claude', { remove: true });
    steps.removedComplete = onboardingStatus().complete; steps.removedReady = onboardingStatus().ready;
    console.log(JSON.stringify(steps));`);
  assert.equal(out.trustPending, false);
  assert.equal(out.removedReady, true);   // one agent works and reminders have somewhere to go: the home page stops asking
  assert.equal(out.trusted, true);
  assert.equal(out.hooksOff, 'off');
  assert.equal(out.hooksOffComplete, false);
  assert.equal(out.removedComplete, false);
});

test('an agent that is not on this computer does not block completion', t => {
  const sb = sandbox(t);
  fs.mkdirSync(sb.env.MYDASH_CLAUDE_HOME, { recursive: true });
  const out = run(sb, `
    const { integrate } = await import('./lib/integrate.mjs');
    const { onboardingStatus } = await import('./lib/onboarding.mjs');
    ${channel}
    integrate('claude');
    const s = onboardingStatus();
    console.log(JSON.stringify({ present: s.agents.filter(a => a.present).map(a => a.id), complete: s.complete }));`);
  assert.deepEqual(out.present.includes('claude'), true);
  assert.equal(out.complete, out.present.every(id => id === 'claude'));
});

test('the dismissal lives in the settings file and can be taken back', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const { setOnboardingDismissed, onboardingDismissed } = await import('./lib/onboarding.mjs');
    const { readConfig } = await import('./lib/store.mjs');
    const a = onboardingDismissed();
    setOnboardingDismissed(true);
    const b = onboardingDismissed(), saved = readConfig().onboarding;
    setOnboardingDismissed(false);
    console.log(JSON.stringify({ a, b, saved, c: onboardingDismissed() }));`);
  assert.deepEqual(out, { a: false, b: true, saved: { dismissed: true }, c: false });
});

test('a computer without agents is asked to connect one, until something can publish here', t => {
  const sb = sandbox(t);
  const out = run(sb, `
    const { integrate } = await import('./lib/integrate.mjs');
    const { onboardingStatus, canPublish } = await import('./lib/onboarding.mjs');
    const { createToken, revokeToken } = await import('./lib/remote.mjs');
    const fs = await import('node:fs');
    const missing = o => onboardingStatus(o).missing;
    const steps = { none: missing({ published: false }), noneCan: canPublish(), published: missing({ published: true }) };
    createToken('invented-machine');                       // another machine publishes here
    steps.token = missing({ published: false }); steps.tokenCan = canPublish();
    revokeToken('invented-machine');
    fs.mkdirSync(process.env.MYDASH_CLAUDE_HOME, { recursive: true });
    steps.found = missing({ published: false }); steps.foundCan = canPublish();
    integrate('claude');
    steps.connected = missing({ published: false }); steps.connectedCan = canPublish();
    console.log(JSON.stringify(steps));`);
  assert.deepEqual(out, {
    none: ['connecting an agent', 'phone reminders'], noneCan: false, published: ['phone reminders'],
    token: ['phone reminders'], tokenCan: true,
    found: ['connecting Claude Code', 'phone reminders'], foundCan: false,
    connected: ['phone reminders'], connectedCan: true,
  });
});
