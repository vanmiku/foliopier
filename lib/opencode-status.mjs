// OpenCode's question and approval settings: config.prompts.opencode = { ask, permissions, idleMinutes }. It has no hooks, so nothing
// here can hold a question back: it asks in its own window, and the copy here is answerable ('parallel') or only a reminder ('app').
import { IDLE_MINUTES, PERMISSION_MODES } from './antigravity-status.mjs';
import { isServiceName, isSessionId } from './opencode-store.mjs';
import { readState as readIntegrations } from './agent-adapters/common.mjs';

// `foliopier integrate opencode` was run and not undone. Without it its service is neither asked nor sent anything. Read every time
export const connected = () => Object.hasOwn(readIntegrations(), 'opencode');

export const ASK_MODES = ['parallel', 'app'];
export function promptSettings(prompts) {
  const a = prompts && typeof prompts === 'object' && prompts.opencode && typeof prompts.opencode === 'object' ? prompts.opencode : {};
  return {
    ask: ASK_MODES.includes(a.ask) ? a.ask : 'parallel',
    permissions: PERMISSION_MODES.includes(a.permissions) ? a.permissions : 'parallel',
    idleMinutes: IDLE_MINUTES.includes(Number(a.idleMinutes)) ? Number(a.idleMinutes) : 5,
  };
}
// What a mirrored copy is bound to: one request of one session of one service. It shows under the conversation the user is in (a
// subagent's request under its root session), so the prompt keeps the session it was given.
export const nativeBinding = {
  keys: ['service', 'sessionId', 'requestId'],
  valid: n => isServiceName(n.service) && isSessionId(n.sessionId) && typeof n.requestId === 'string' && /^[\w-]{4,100}$/.test(n.requestId),
  session: (n, given) => given,
};
