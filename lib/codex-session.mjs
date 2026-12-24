// Codex's side of the session viewer: where its rollouts live, how a rollout line becomes a chat row, and how a message
// sent through its terminal is matched back to the rollout. lib/agent-adapters/sessions.mjs hands this module to lib/sessions.mjs.
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n.mjs';

export const transcriptRoot = () =>
  path.join(process.env.MYDASH_CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');

// A transcript file that is recognisably this agent's (used when a session record does not say which agent it is)
export const ownsTranscript = (file) => /rollout-/.test(file || '');

// Codex puts the project's rules and the environment in front of the first request, as parts of one user message, and a picture
// between two tags that name a local file. None of it was typed by the user. Each is a whole part of its own: a part with anything
// else in it, or a tag without its picture, is the user's text and stays.
const RULES = /^\s*# AGENTS\.md instructions(?: for [^\n]*)?\s*\n\s*<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>\s*$/;
const ENVIRONMENT = /^\s*<environment_context>[\s\S]*<\/environment_context>\s*$/;
function typed(content, parts) {
  if (!Array.isArray(content)) return parts(content);
  const picture = (i) => content[i]?.type === 'input_image';
  const text = parts(content.filter((c, i) => {
    const s = c?.text || '';
    return !(RULES.test(s) || ENVIRONMENT.test(s) || (picture(i + 1) && /^\s*<image name=[^\n]*>\s*$/.test(s)) || (picture(i - 1) && /^\s*<\/image>\s*$/.test(s)));
  }));
  const images = content.filter((_, i) => picture(i)).length;
  return text.trim() || !images ? text : t('{n} image|{n} images', { n: images }); // pictures alone still are a message
}

// Returns the per-line reader for parseTranscript(). ctx: { add(kind, body, id, at), tool(name), parts(content) }
export function transcriptReader(records, { add, tool, parts }) {
  const canonical = records.some(
    (x) => x.type === 'event_msg' && ['user_message', 'agent_message'].includes(x.payload?.type)
  );
  return (x) => {
    const p = x.payload || {};
    if (x.type === 'event_msg' && p.type === 'user_message') add('user', p.message, null, x.timestamp);
    if (x.type === 'event_msg' && p.type === 'agent_message') add('assistant', p.message, p.id, x.timestamp);
    if (x.type === 'response_item' && p.type === 'function_call') tool(p.name);
    if (!canonical && x.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(p.role))
      add(p.role, p.role === 'user' ? typed(p.content, parts) : parts(p.content), p.id, x.timestamp);
  };
}

export function terminalState(records, delivery) {
  const matches = records.flatMap((r, i) =>
    r.type === 'event_msg' &&
    r.payload?.type === 'user_message' &&
    r.payload.message === delivery.text &&
    Date.parse(r.timestamp) >= delivery.createdAt - 1000
      ? [i]
      : []
  );
  if (!matches.length) return Date.now() - delivery.createdAt > 120000 ? 'uncertain' : 'waiting_receipt';
  if (matches.length !== 1) return 'uncertain';
  const start = matches[0];
  const task = records
    .slice(0, start + 1)
    .findLast((r) => r.type === 'event_msg' && r.payload?.type === 'task_started')?.payload.turn_id;
  for (const r of records.slice(start + 1)) {
    if (r.type !== 'event_msg') continue;
    const p = r.payload || {};
    if (p.type === 'user_message') return 'interrupted';
    if (task && p.turn_id !== task && p.root_turn_id !== task) continue;
    if (p.type === 'turn_aborted') return 'interrupted';
    if (p.type === 'task_complete') return p.error ? 'failed' : 'completed';
  }
  return 'working';
}

// Wording for a message typed into Codex's terminal; the app queue's own wording (ctx.deliveryLabel) covers the rest
export const terminalLabel = (state, { deliveryLabel }) =>
  state === 'failed'
    ? t('Codex stopped with an error. Check the original terminal.')
    : state === 'uncertain'
      ? t('The session has not confirmed this message. Check the original session before retrying.')
      : deliveryLabel(state);
// the command that opens an ended conversation again; null for an id that is not one of this agent's
export const resumeCommand = (id) => (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? 'codex resume ' + id : null);
