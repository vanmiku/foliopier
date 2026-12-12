// Plan reviews of Antigravity's planning mode, the pieces both the hook (lib/antigravity-ask.mjs) and the server (lib/prompts.mjs,
// server.mjs) use, so the hook and the creation endpoint apply the very same rules. Light on purpose: the hook loads it.
//
// A plan is a write_file whose ArtifactMetadata.RequestFeedback is true. It counts as this conversation's plan only if
//   · the conversation is one FolioPier tracks (a hook state file of ours, canonical lower-case UUID),
//   · the path is absolute, ends in .md, has no '..' segment, and lies inside <data root>/brain/<exact conversation id>/ (not in a
//     hidden sub-folder), with nothing from `brain` down being a symlink. The data root itself may be a link (it is resolved).
// The file's identity is its canonical path: the real data root + the exact segments (+ the real spelling when the file exists), so
// two spellings of one file can never make two cards. The hook sends that path; the server checks it again.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isConversationId, antigravityRoot } from './antigravity-store.mjs';

export const PLAN_LIMIT = 60_000; // lib/prompts.mjs keeps this much of a plan; one more character tells it the plan was cut

// Does this write_file ask for feedback (whatever else is wrong with it)? Such a write is never held for approval by the hook.
export const wantsFeedback = args => Boolean(args && typeof args === 'object' && args.ArtifactMetadata && typeof args.ArtifactMetadata === 'object' && args.ArtifactMetadata.RequestFeedback);
export const isPlanWrite = args => wantsFeedback(args) && args.ArtifactMetadata.RequestFeedback === true;
export const planHash = content => crypto.createHash('sha256').update(content).digest('hex');

// Is this conversation one of ours: <home>/state/agents/<id>.json written by our hooks for an Antigravity conversation
export function trackedConversation(id, home) {
  if (!isConversationId(id)) return false;
  try { return JSON.parse(fs.readFileSync(path.join(home, 'state', 'agents', `${id}.json`), 'utf8'))?.agent === 'antigravity'; } catch { return false; }
}

// → the canonical path of the plan file, or null (see the header)
export function planFile(raw, conversationId) {
  if (!isConversationId(conversationId)) return null;
  if (typeof raw !== 'string' || !raw || raw.length > 1000 || raw.includes('\0') || !path.isAbsolute(raw) || !/\.md$/i.test(raw)) return null;
  if (raw.split(/[\\/]/).includes('..')) return null;
  const root = antigravityRoot();
  let realRoot;
  try { realRoot = fs.realpathSync.native(root); if (!fs.statSync(realRoot).isDirectory()) return null; } catch { return null; }
  const file = path.resolve(raw);
  let parts = null;
  for (const base of [root, realRoot]) {
    const rel = path.relative(base, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { parts = rel.split(path.sep); break; }
  }
  // brain/<the exact id>/<file or sub-folders…>: no case-insensitive match, no hidden folder
  if (!parts || parts.length < 3 || parts[0] !== 'brain' || parts[1] !== conversationId || parts.slice(2).some(x => x.startsWith('.'))) return null;
  let cur = realRoot;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try { st = fs.lstatSync(cur); } catch (e) { if (e?.code === 'ENOENT' && i >= 2) break; return null; } // the file (or a new sub-folder) need not exist yet
    if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory())) return null;
  }
  let canonical = path.join(realRoot, ...parts);
  try { canonical = fs.realpathSync.native(canonical); } catch {} // the real spelling, when it exists
  return canonical;
}

// What the server notes about the conversation when a plan card is made: the user-input index and the step count, so a reply that
// comes before the watcher's first look still counts. → { base, after } (base: lastUserInputStepIndex or null when not reported;
// after: the first step index a reply can have, absent when the app did not report a step count: unknown stays unknown) or {} when the interface cannot be asked. Dynamic import: the hook never loads the rpc module.
export async function planEvidence(cascadeId, stepIndex) {
  try {
    const { overview } = await import('./antigravity-rpc.mjs');
    const all = await Promise.race([overview(), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 2500).unref())]);
    const c = all.get(cascadeId);
    if (!c) return {};
    const after = stepIndex != null ? stepIndex + 1 : c.stepTotal;
    return { base: Number.isSafeInteger(c.lastUserInput) ? c.lastUserInput : null, ...(Number.isSafeInteger(after) ? { after } : {}) };
  } catch { return {}; }
}

// The index of the step in which the conversation wrote this review's plan: a write_file step (metadata.toolCall.name) whose Path is
// this card's file (compared by canonical path, without regard to case) and, when the step carries the content, whose content is
// the card's. → the step index, or null when it cannot be told for certain (none found, or several with nothing to tell them apart).
// steps: the app's raw steps; offset: the index of the first one (when a step has no index of its own).
export function planStepOf(steps, review, offset = 0) {
  const hits = [];
  (Array.isArray(steps) ? steps : []).forEach((x, i) => {
    const call = x?.metadata?.toolCall;
    if (call?.name !== 'write_file' || typeof call.argumentsJson !== 'string') return;
    let a; try { a = JSON.parse(call.argumentsJson); } catch { return; }
    const at = x?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
    const file = planFile(a?.Path, review.cascadeId);
    if (!file || file.toLowerCase() !== review.path.toLowerCase()) return;
    hits.push({ index: Number.isSafeInteger(at) ? at : offset + i, same: typeof a.Content === 'string' ? planHash(a.Content) === review.hash : null });
  });
  const exact = hits.filter(h => h.same === true);
  if (exact.length) return exact.at(-1).index;           // the newest write of exactly this content
  if (hits.some(h => h.same === false)) return null;     // the file was written, but never with this content
  return hits.length === 1 ? hits[0].index : null;       // no content to compare: only if there is no doubt
}
