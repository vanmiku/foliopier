// Small shared pieces of the Antigravity question / permission bridge, light enough for the hook (bin/agent-ask.mjs) to load:
//   · the settings  config.prompts.antigravity = { ask, permissions, idleMinutes }
//   · the internal-interface state file  state/antigravity-rpc.json = { ok, at, version?, reason? }, written by the watcher in the
//     FolioPier server every round (lib/antigravity-watch.mjs) and read by the hook: only a fresh (≤ 10 s) ok:true counts as usable.
//     It never holds a token, a port, a conversation id or any conversation text.
//   · which tracked conversations have a step waiting for the user right now (the watcher fills it, the session list reads it;
//     both run in the server process)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = () => path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash'));
export const rpcStateFile = () => path.join(home(), 'state', 'antigravity-rpc.json');

export const ASK_MODES = ['parallel', 'auto', 'web', 'app'];
export const PERMISSION_MODES = ['parallel', 'app', 'away'];
export const IDLE_MINUTES = [1, 2, 5, 10, 15, 30];
// Anything unknown or malformed is the default: { ask: 'parallel', permissions: 'parallel', idleMinutes: 5 }
export function promptSettings(prompts) {
  const a = prompts && typeof prompts === 'object' && prompts.antigravity && typeof prompts.antigravity === 'object' ? prompts.antigravity : {};
  return {
    ask: ASK_MODES.includes(a.ask) ? a.ask : 'parallel',
    permissions: PERMISSION_MODES.includes(a.permissions) ? a.permissions : 'parallel',
    idleMinutes: IDLE_MINUTES.includes(Number(a.idleMinutes)) ? Number(a.idleMinutes) : 5,
  };
}

const CODE = /^(no_hub|refused|timeout|bad_json|bad_request|http_\d{3})$/;
// Written atomically (temp file + rename). A failed write is swallowed: the hook then treats the interface as unusable.
export function writeRpcState({ ok, version, reason }) {
  const out = { ok: ok === true, at: new Date().toISOString() };
  if (ok === true && typeof version === 'string' && /^[\w.+-]{1,40}$/.test(version)) out.version = version;
  if (ok !== true) out.reason = CODE.test(String(reason)) ? String(reason) : 'refused';
  const file = rpcStateFile(), tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(out));
    fs.renameSync(tmp, file);
  } catch { try { fs.rmSync(tmp, { force: true }); } catch {} }
  return out;
}
export function readRpcState() {
  try {
    const j = JSON.parse(fs.readFileSync(rpcStateFile(), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch { return null; }
}
// Usable = written in the last 10 seconds (and not from the future) with ok: true
export function rpcUsable(state = readRpcState(), now = Date.now()) {
  const at = Date.parse(state?.at);
  return Boolean(state && state.ok === true && Number.isFinite(at) && now - at <= 10_000 && at - now <= 2_000);
}

// Conversation ids with a step waiting for the user, as of the watcher's last good round (empty when it could not tell)
export const waitingConversations = new Set();
