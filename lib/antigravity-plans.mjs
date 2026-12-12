// Plan reviews of Antigravity's planning mode, the pieces both the hook (lib/antigravity-ask.mjs) and the server (lib/prompts.mjs,
// server.mjs) use, so the hook and the creation endpoint apply the very same rules. Light on purpose: the hook loads it.
//
// A plan is a write_file whose ArtifactMetadata.RequestFeedback is true. It counts as this conversation's plan only if
//   · the conversation is one FolioPier tracks (a hook state file of ours, canonical lower-case UUID),
//   · the path is absolute, ends in .md, has no '..' segment, and lies inside <data root>/brain/<exact conversation id>/ (not in a
//     hidden sub-folder), with nothing from `brain` down being a symlink. The data root itself may be a link (it is resolved). The
//     path must name the root by the configured spelling or one of its real paths (native: Windows 8.3 names expanded; JS), with
//     the same namespace (drive, share, \\?\ prefix); this is decided from the path alone, before any file-system call.
// The file's identity is its canonical path: the native real path of the deepest part that exists + the rest, checked again after
// it is resolved (still the same files, still inside brain/<id>), so two spellings of one file can never make two cards. The hook sends that path; the server checks it again.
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

// File-system calls go through F, so tests can watch them or change the disk between two calls (a race, made deterministic)
let F = fs;
export const setPlanFsForTests = x => { F = x || fs; };

const FOLD = process.platform === 'win32' || process.platform === 'darwin'; // file systems that usually ignore case
const fileId = st => `${st.dev}:${st.ino}`;
const big = { bigint: true };
// segment-wise comparison of two absolute paths of this platform (case-folded where the file system usually ignores case)
const segs = p => p.split(path.sep).filter(Boolean);
const sameSeg = (a, b) => a === b || (FOLD && a.toLowerCase() === b.toLowerCase());
const samePath = (a, b) => { const x = segs(a), y = segs(b); return x.length === y.length && x.every((s, i) => sameSeg(s, y[i])); };
const within = (p, dir) => { const x = segs(p), y = segs(dir); return x.length > y.length && y.every((s, i) => sameSeg(s, x[i])); };

// Where in the data root is this file, by the path alone (no file-system call)? roots: spellings of the configured root (each made
// from the configured root only). The file must be in the same namespace as the root (path.parse root: the same drive, the same
// \\server\share, the same \\?\ or \\.\ prefix, compared without case on Windows) and below it by whole segments. → { parts: the
// segments below the root, prefix: the file's own spelling of the root, exact: false when only a case-folded match was found }
// or null. p / fold: the path module and case rule (tests pass path.win32 to simulate Windows paths on any system).
export function lexicalParts(file, roots, { p = path, fold = FOLD } = {}) {
  const ci = p.sep === '\\';
  const eq = (a, b, f) => a === b || (f && a.toLowerCase() === b.toLowerCase());
  const f = p.resolve(file), nsF = p.parse(f).root, segF = f.slice(nsF.length).split(p.sep).filter(Boolean);
  let folded = null;
  for (const r of roots) {
    if (typeof r !== 'string' || !r || !p.isAbsolute(r)) continue;
    const rr = p.resolve(r), nsR = p.parse(rr).root, segR = rr.slice(nsR.length).split(p.sep).filter(Boolean);
    if (!eq(nsF, nsR, ci) || segF.length <= segR.length) continue;
    if (!segR.every((x, i) => eq(segF[i], x, fold || ci))) continue;
    const exact = nsF === nsR && segR.every((x, i) => segF[i] === x);
    const hit = { parts: segF.slice(segR.length), prefix: nsF + segF.slice(0, segR.length).join(p.sep), exact };
    if (exact) return hit;
    folded ??= hit;
  }
  return folded;
}

// The spellings the data root may be named by: the configured one and its real paths (native and JS). The configured spelling's
// namespace (path.parse root: drive, \\server\share, \\?\ or \\.\ prefix; without case on Windows) is binding: when either real
// path lies in another namespace (C:\agy resolving to D:\data, \\?\UNC\… to plain \\server\…) the configuration is refused as a
// whole (null: no plan is recognised), rather than matching files by the other namespace. realJs may be null (not resolvable).
export function rootSpellings(root, realNative, realJs, { p = path } = {}) {
  const ci = p.sep === '\\';
  const ns = x => { const r = p.parse(p.resolve(x)).root; return ci ? r.toLowerCase() : r; };
  const want = ns(root), out = [root];
  for (const x of [realNative, realJs]) {
    if (x == null) continue;
    if (typeof x !== 'string' || !p.isAbsolute(x) || ns(x) !== want) return null;
    out.push(x);
  }
  return out;
}

// Case: the file systems Antigravity runs on (macOS, Windows) ignore it, and the brain folder is generated by the app, so plan paths
// are compared without regard to case everywhere (lib/prompts.mjs does the same). Both sides come from planFile.
export const samePlanPath = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

// → the canonical path of the plan file, or null (see the header)
export function planFile(raw, conversationId) {
  if (!isConversationId(conversationId)) return null;
  if (typeof raw !== 'string' || !raw || raw.length > 1000 || raw.includes('\0') || !path.isAbsolute(raw) || !/\.md$/i.test(raw)) return null;
  if (raw.split(/[\\/]/).includes('..')) return null;
  // The configured root and its real spellings: native (expands Windows 8.3 names, resolves junctions) and the JS one (keeps the
  // spelling a link's target was written with). Only the configured root is looked up here.
  const root = antigravityRoot();
  let realRoot, rootId, spellings;
  try {
    realRoot = F.realpathSync.native(root);
    const st = F.statSync(realRoot, big); if (!st.isDirectory()) return null; rootId = fileId(st);
    let realJs = null; try { realJs = F.realpathSync(root); } catch {}
    spellings = rootSpellings(root, realRoot, realJs);
  } catch { return null; }
  if (!spellings) return null; // the root resolves into another namespace: refused
  // 1. By the path alone: is the file below one of those spellings? Nothing outside the root is ever looked up.
  const hit = lexicalParts(raw, spellings);
  if (!hit) return null;
  const { parts } = hit;
  // brain/<the exact id>/<file or sub-folders…>: no case-insensitive match, no hidden folder
  if (parts.length < 3 || parts[0] !== 'brain' || parts[1] !== conversationId || parts.slice(2).some(x => !x || x.startsWith('.'))) return null;
  // a match that differs in case only counts if that spelling is the very root folder (a case-sensitive volume has two)
  if (!hit.exact) { try { if (fileId(F.statSync(hit.prefix, big)) !== rootId) return null; } catch { return null; } }
  // 2. From the real root down: no link, folders all the way, the file (or a new sub-folder) need not exist yet. Note what was seen.
  const chain = [];
  try { const st = F.lstatSync(realRoot, big); if (st.isSymbolicLink() || fileId(st) !== rootId) return null; chain.push([realRoot, fileId(st)]); } catch { return null; }
  for (let i = 0, cur = realRoot; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let st;
    try { st = F.lstatSync(cur, big); } catch (e) { if (e?.code === 'ENOENT' && i >= 2) break; return null; }
    if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory())) return null;
    chain.push([cur, fileId(st)]);
  }
  // 3. The real spelling of the deepest part that exists. It must be that same part (no link followed, the same file id), every
  // part checked must still be what it was, and the result must lie in the conversation's folder; otherwise nothing is returned.
  const [deepest, deepestId] = chain[chain.length - 1];
  let real;
  try { real = F.realpathSync.native(deepest); } catch { return null; }
  if (!samePath(real, deepest)) return null;
  try { if (fileId(F.lstatSync(real, big)) !== deepestId) return null; } catch { return null; }
  for (const [p, id] of chain) { try { const st = F.lstatSync(p, big); if (st.isSymbolicLink() || fileId(st) !== id) return null; } catch { return null; } }
  // 4. The parts that did not exist are looked at again, from the first one down: whatever appeared meanwhile must be a real folder
  // (a regular file for the last segment), no link, resolving to itself inside the conversation's folder. Still missing: fine.
  const conv = path.join(realRoot, 'brain', conversationId);
  let base = real, k = chain.length - 1;
  for (let cur = deepest; k < parts.length; k++) {
    cur = path.join(cur, parts[k]);
    let st;
    try { st = F.lstatSync(cur, big); } catch (e) { if (e?.code === 'ENOENT') break; return null; }
    if (st.isSymbolicLink() || (k < parts.length - 1 ? !st.isDirectory() : !st.isFile())) return null;
    let r; try { r = F.realpathSync.native(cur); } catch { return null; }
    if (!samePath(r, cur) || !within(r, conv)) return null;
    try { if (fileId(F.lstatSync(r, big)) !== fileId(st)) return null; } catch { return null; }
    base = r;
  }
  const out = path.join(base, ...parts.slice(k));
  if (!within(out, conv)) return null;
  return out;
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
    const isStep = v => Number.isSafeInteger(v) && v >= 0;
    const after = isStep(stepIndex) ? stepIndex + 1 : c.stepTotal;
    return { base: isStep(c.lastUserInput) ? c.lastUserInput : null, ...(isStep(after) ? { after } : {}) };
  } catch { return {}; }
}

// The index of the step in which the conversation wrote this review's plan: a write_file step (metadata.toolCall.name) whose Path is
// this card's file (canonical path, without regard to case) AND whose Content hashes to the card's. A write without content, or with
// other content, is not the plan's step. → the step index, 'ambiguous' when several steps wrote exactly this (the card stays open),
// or null when there is none. steps: the app's raw steps; offset: the index of the first one (when a step has no index of its own).
export function planStepOf(steps, review, offset = 0) {
  // the card's own path goes through the same checks: a link put in its place after the card was made gives it no other identity
  const want = planFile(review?.path, review?.cascadeId);
  if (!want) return null;
  const hits = [];
  (Array.isArray(steps) ? steps : []).forEach((x, i) => {
    const call = x?.metadata?.toolCall;
    if (call?.name !== 'write_file' || typeof call.argumentsJson !== 'string') return;
    let a; try { a = JSON.parse(call.argumentsJson); } catch { return; }
    if (typeof a?.Content !== 'string' || planHash(a.Content) !== review.hash) return;
    const file = planFile(a.Path, review.cascadeId);
    if (!file || !samePlanPath(file, want)) return;
    const at = x?.metadata?.sourceTrajectoryStepInfo?.stepIndex;
    if (Number.isSafeInteger(at) && at < 0) return; // a negative index is not a step: not the plan's step, and not replaced by a guess
    const st = Number.isSafeInteger(at) ? at : offset + i;
    if (Number.isSafeInteger(st) && st >= 0) hits.push(st);
  });
  return hits.length === 1 ? hits[0] : hits.length ? 'ambiguous' : null;
}
