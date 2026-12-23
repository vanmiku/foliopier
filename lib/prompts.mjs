// 终端里的提问汇总到 mydash：Claude Code / Codex 弹出选择题、计划确认、权限确认（命令审批）时，
// 钩子（bin/agent-ask.mjs）先把它交给 mydash，在网页上答完再把答案交回去；终端和 Claude App 都不再显示这道题。
// 网页上点「回终端答」、mydash 没开着、或者总开关关了（config.prompts.enabled = false），就照常在终端问。
// 也给别的工具用：mydash ask "问题" --option A --option B。
//   kind：question（选择题，可以一次几道、可以多选）· plan（计划确认）· permission（要不要允许执行）
//   status：pending 等你答 · answered 在 mydash 答了 · terminal 在终端答了 · released 回终端答 · cancelled 终端那边取消了 / 等的进程没了
// 存在 state/prompts.json（最多留 1000 条，等你答的不删）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME, readConfig } from './store.mjs';
import { t } from './i18n.mjs';
import { agentCan, agentCaps, agentInfo } from './agents.mjs';
import { explainPermission } from './explain-command.mjs';
import { isConversationId } from './antigravity-store.mjs';
import { nativeBinding } from './agent-adapters/native-settings.mjs';
import { answerableQuestions, LIMITS } from './antigravity-status.mjs';
import { planFile, trackedConversation } from './antigravity-plans.mjs';
import { hidesText } from './hidden-text.mjs';

const FILE = path.join(HOME, 'state', 'prompts.json');
const KEEP = 1000;
let cache = null;
let lastSavedAt = 0;
function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')).items || []; } catch { cache = []; }
  return cache;
}
function save() {
  const list = load();
  const pending = list.filter(p => p.status === 'pending');
  const rest = list.filter(p => p.status !== 'pending').slice(-KEEP);
  cache = [...rest, ...pending].sort((a, b) => a.at.localeCompare(b.at));
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ items: cache }, null, 1)); fs.renameSync(tmp, FILE); lastSavedAt = Date.now();
}

export const promptsEnabled = () => readConfig().prompts?.enabled !== false;
export const allPrompts = () => load();
export const getPrompt = id => load().find(p => p.id === id) || null;
export const pendingPrompts = () => load().filter(p => p.status === 'pending');
export const promptVisible = p => Boolean(p && (!p.cliFirst || p.cliFirst.revealedAt));
export const cliPromptDelay = value => [30, 60, 120, 300].includes(Number(value)) ? Number(value) : 60;
export const cliPromptDue = p => (p.cliFirst.readyAt ?? Date.parse(p.at)) + p.cliFirst.delayMs;

const str = (x, n) => String(x ?? '').slice(0, n);
// 只留认得的字段，长度都截一下（题目、计划、命令都可能很长）
function cleanPayload(kind, p = {}) {
  if (kind === 'question') {
    const qs = (Array.isArray(p.questions) ? p.questions : []).slice(0, 8).map(q => ({
      question: str(q.question, 2000), header: str(q.header, 60), multiSelect: Boolean(q.multiSelect),
      options: (Array.isArray(q.options) ? q.options : []).slice(0, 12).map(o => (typeof o === 'string' ? { label: str(o, 300), description: '' } : { label: str(o.label, 300), description: str(o.description, 600) })).filter(o => o.label),
    })).filter(q => q.question);
    return qs.length ? { questions: qs } : null;
  }
  if (kind === 'plan') return p.plan ? { plan: str(p.plan, 60_000) } : null;
  if (kind === 'permission') {
    return { toolName: str(p.toolName, 120) || 'tool', description: str(p.description, 2000), input: str(p.input, 8000), suggestions: Array.isArray(p.suggestions) ? p.suggestions.slice(0, 10) : [] };
  }
  return null;
}

// both：终端（或软件）里也同时在问，哪边先答算哪边（Claude Code 默认这样）；页面上就不放「交回」按钮
// appOnly：用户选择仅在原客户端作答，网页显示镜像和提醒。
// remote：Claude Code 开着「远程控制」时的会话号（session_…），只给 claude 的权限确认用：页面据此指向 Claude App
export const REMOTE_SESSION = /^session_[A-Za-z0-9]{8,64}$/;
const mirrorsNatively = (tool, kind) => (kind === 'permission' ? agentCaps(tool).permissions : kind === 'question' ? agentCaps(tool).questions : '') === 'native';
// A copy of a question or permission prompt that the agent's own window shows at the same time (bound to that exact step)
export const mirroredNative = p => Boolean(p?.native && p.native.tool === p.tool && mirrorsNatively(p.tool, p.kind) && typeof p.native[nativeBinding(p.tool)?.keys[0]] === 'string');
// A plan review: a plan an agent hands over for the user to approve or change in its own window (Antigravity: a planning-mode
// conversation writes it with write_file and RequestFeedback). The agent shows plans natively (caps.plans, caps.questions
// 'native'): FolioPier shows the plan and reminds the user to answer there. It never answers for the user, so the card is app-only
// for good. It is bound to the conversation (review.cascadeId), one card per plan version (conversation + file + content hash), and
// the watcher closes it (lib/antigravity-watch.mjs), so the generic reaper leaves it alone.
const reviewsInApp = tool => agentCaps(tool).plans && agentCaps(tool).questions === 'native';
export const isPlanReview = p => Boolean(p && p.kind === 'plan' && p.review && typeof p.review === 'object' && typeof p.review.cascadeId === 'string');
// The same rules as the hook's (lib/antigravity-plans.mjs): a tracked conversation (canonical id, a state file of ours) and a plan file
// confined to its own brain folder; the path is stored in its canonical form, so two spellings of a file are one file.
// base / after (only the server sets them: lib/antigravity-plans.mjs planEvidence): see lib/antigravity-watch.mjs
function cleanReview(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (!isConversationId(r.cascadeId) || typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/.test(r.hash)) return null;
  if (r.stepIndex != null && !(Number.isSafeInteger(r.stepIndex) && r.stepIndex >= 0)) return null;
  const int = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  if (!trackedConversation(r.cascadeId, HOME)) return null;
  const file = planFile(r.path, r.cascadeId);
  if (!file) return null;
  return { cascadeId: r.cascadeId, path: file, hash: r.hash, stepIndex: r.stepIndex ?? null, ...(r.base !== undefined ? { base: int(r.base) } : {}), ...(r.after != null && int(r.after) !== null ? { after: r.after } : {}) };
}
// ---- the versions of each plan file (see createPrompt) ----
const VFILE = path.join(HOME, 'state', 'plan-versions.json');
let versions = null;
function loadVersions() {
  if (versions) return versions;
  try { versions = JSON.parse(fs.readFileSync(VFILE, 'utf8')).records || {}; } catch { versions = {}; }
  return versions;
}
function saveVersions() {
  const all = loadVersions(), keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 1000))) delete all[k]; // the oldest files first
  try {
    fs.mkdirSync(path.dirname(VFILE), { recursive: true });
    const tmp = `${VFILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ records: all })); fs.renameSync(tmp, VFILE);
  } catch {}
}
const versionKey = r => `${r.cascadeId}|${r.path.toLowerCase()}`;
const isStep = v => Number.isSafeInteger(v) && v >= 0;
// the plan's step of a review: the one the hook reported, else the one found by looking for the write; null when neither is known
export const reviewStep = r => (isStep(r?.stepIndex) ? r.stepIndex : isStep(r?.found) ? r.found : null);
// A path's record; when there is none (a missing file, an evicted entry) it is rebuilt from the cards kept for that path
function versionRecord(r) {
  const all = loadVersions(), k = versionKey(r);
  if (all[k]) return all[k];
  const rec = { newest: null, closed: {} };
  for (const x of load()) {
    if (!isPlanReview(x) || x.review.cascadeId !== r.cascadeId || x.review.path.toLowerCase() !== r.path.toLowerCase()) continue;
    const st = reviewStep(x.review);
    if (st !== null && (rec.newest === null || st > rec.newest)) rec.newest = st;
    if (x.status !== 'pending') { const old = rec.closed[x.review.hash]; rec.closed[x.review.hash] = st === null ? (old ?? null) : old == null ? st : Math.max(old, st); }
  }
  return (all[k] = rec);
}
function newest(rec, step) { if (isStep(step) && (rec.newest === null || step > rec.newest)) rec.newest = step; saveVersions(); }
// a card that ended (answered, dismissed or replaced): its content is remembered with the step it was at
function remember(rec, review) { rec.closed[review.hash] = reviewStep(review); }
// a review that was answered in the app or dismissed here: its content is remembered with the step it was at
function noteClosed(p) {
  if (!isPlanReview(p)) return;
  remember(versionRecord(p.review), p.review);
  saveVersions();
}
export const sameStep = (p, n) => Boolean(p?.native && n && p.native.tool === n.tool && nativeBinding(n.tool)?.keys.every(k => p.native[k] === n[k]));
// trustedNative: only an in-process watcher (lib/agent-adapters/native.mjs) may bind a copy to a native step; a binding that comes
// from anywhere else (the HTTP endpoint, a hook, mydash ask) refuses the whole prompt.
// note: 'too_long' — shown for information only, too long to review here (the page says to answer in the agent's window); 'hidden_text' —
// the same because it contains characters one cannot see
// review: { cascadeId, path, hash, stepIndex } of a plan review (see isPlanReview); subtitle: its one-line summary
export function createPrompt({ tool = 'cli', kind, project, session = '', cwd = '', payload, both = false, appOnly = false, native, cliDelay, remote, trustedNative = false, note, review, subtitle }) {
  const data = cleanPayload(kind, payload);
  if (!data) return null;
  // An agent whose plans are approved in its own window: a plan prompt is only ever a review, and a review has to check out
  // (tracked conversation, confined path). Without one there is no plan prompt at all, so none can ever be answerable from here.
  const rv = kind === 'plan' && reviewsInApp(tool) ? cleanReview(review) : null;
  if ((review != null || (kind === 'plan' && reviewsInApp(tool))) && !rv) return null;
  const p = { id: 'p' + crypto.randomBytes(5).toString('hex'), tool: str(tool, 20), kind, project: str(project, 120), session: str(session, 100), cwd: str(cwd, 500), at: new Date().toISOString(), status: 'pending', polledAt: Date.now(), ...(both ? { both: true } : {}), ...(appOnly ? { appOnly: true } : {}), ...(agentCan(tool, 'claude-remote') && kind === 'permission' && typeof remote === 'string' && REMOTE_SESSION.test(remote) ? { remote } : {}), ...data };
  // An agent whose own window asks this kind of thing natively (caps.questions / caps.permissions = 'native'): the copy here is
  // bound to that exact step or request (nativeBinding: its identity keys, each checked, P22), and a step gets
  // one copy only. A binding that does not check out refuses the whole prompt rather than leaving an unbound copy.
  if (native != null && mirrorsNatively(tool, kind)) {
    if (!trustedNative || typeof native !== 'object' || native.tool !== tool) return null;
    const binding = nativeBinding(tool);
    if (!binding?.valid(native)) return null;
    p.native = { tool: p.tool, ...Object.fromEntries(binding.keys.map(k => [k, native[k]])) };
    // what the page shows must be exactly what the agent asks: nothing cut, and (questions) the agent's own option ids kept, so
    // the answer can be checked against the step again right before it is sent (lib/antigravity-questions.mjs)
    if (kind === 'question') {
      const ids = native.optionIds;
      const whole = Array.isArray(payload?.questions) && payload.questions.length === p.questions.length
        && answerableQuestions(payload.questions.map(q => ({ question: q?.question, options: (Array.isArray(q?.options) ? q.options : []).map(o => ({ label: o?.label })) })))
        && p.questions.every((q, i) => q.question === payload.questions[i].question && q.options.length === payload.questions[i].options.length)
        && Array.isArray(ids) && ids.length === p.questions.length
        && ids.every((row, i) => Array.isArray(row) && row.length === p.questions[i].options.length && row.every(id => typeof id === 'string' && id && id.length <= 64));
      if (whole) {
        p.native.optionIds = ids.map(row => [...row]);
        if (Array.isArray(native.fieldKeys)) p.native.fieldKeys = native.fieldKeys.map(k => str(k, 64)); // OpenCode: where each answer goes
      }
      else { delete p.both; p.appOnly = true; } // shown for information only; never answerable from here
    } else {
      const full = typeof payload?.input === 'string' && payload.input === p.input && payload.input.length <= LIMITS.command
        && typeof payload.toolName === 'string' && payload.toolName && payload.toolName === p.toolName;
      const hidden = full && [p.input, p.toolName, p.description].some(hidesText); // what would run is not what one reads
      if (hidden) p.note = 'hidden_text';
      if (!full || hidden) {
        delete p.both; p.appOnly = true;
        if (String(payload?.input ?? '').length > LIMITS.command || String(payload?.toolName ?? '').length > LIMITS.tool) p.note = 'too_long';
      }
    }
    if (note === 'too_long') p.note = 'too_long';
    p.session = binding.session(native, p.session);
    const existing = load().find(item => sameStep(item, p.native));
    if (existing) return existing;
    load().push(p); save();
    return p;
  }
  if (rv) {
    Object.assign(p, { appOnly: true, session: rv.cascadeId, review: rv });
    delete p.both;
    if (typeof subtitle === 'string' && subtitle.trim()) p.subtitle = str(subtitle.trim(), 300);
    if (String(payload?.plan ?? '').length > 60_000) p.note = 'too_long'; // the plan shown is cut
    // The versions of this file seen so far live in their own record (state/plan-versions.json), not in the cards: the newest plan
    // step ever delivered (a duplicate delivery counts too) and the content of every card that was answered or dismissed, with the
    // step it was at. A delivery that is not newer than the newest step, or that replays closed content at a step that is not
    // later, makes nothing: the file's newest card is returned. Paths are compared without regard to case (the brain folder is
    // generated by the app, and two spellings of a file must never be two plans).
    const rec = versionRecord(rv);
    const sibs = load().filter(x => isPlanReview(x) && x.tool === p.tool && x.review.cascadeId === rv.cascadeId && x.review.path.toLowerCase() === rv.path.toLowerCase());
    const latest = () => sibs.slice().sort((x, y) => String(y.at).localeCompare(String(x.at)))[0] || null;
    const pendingSame = sibs.find(x => x.status === 'pending' && x.review.hash === rv.hash);
    if (pendingSame) {
      // the same plan written again: still one card, and it now asks from the later step
      if (rv.stepIndex !== null && !(reviewStep(pendingSame.review) !== null && reviewStep(pendingSame.review) >= rv.stepIndex)) { pendingSame.review = { ...pendingSame.review, stepIndex: rv.stepIndex }; save(); }
      newest(rec, rv.stepIndex);
      return pendingSame;
    }
    if (rv.stepIndex !== null && rec.newest !== null && rv.stepIndex <= rec.newest) return latest(); // a delayed delivery of an older version
    const closedAt = rec.closed[rv.hash];
    if (closedAt !== undefined && (rv.stepIndex === null || closedAt === null || rv.stepIndex <= closedAt)) return latest(); // a replay
    // the same file with new content: the older pending card is replaced by this one
    for (const x of sibs.filter(y => y.status === 'pending')) { Object.assign(x, { status: 'cancelled', closeReason: 'superseded', supersededBy: p.id, endedAt: p.at }); remember(rec, x.review); }
    newest(rec, rv.stepIndex);
    load().push(p); save();
    return p;
  }
  if (agentCaps(tool).nativeQuestions && kind === 'question' && both && !appOnly &&
      ['request_user_input', 'request_user_input_async'].includes(native?.tool) &&
      typeof native.callId === 'string' && native.callId.length > 0 && native.callId.length <= 200 && !/[\x00-\x1f]/.test(native.callId))
    p.native = { tool: native.tool, callId: native.callId };
  if ((cliDelay > 0 || (cliDelay === 0 && native?.turnId)) && p.native?.tool === 'request_user_input') {
    const ids = payload.questions.map(q => q.id);
    if (typeof native.turnId === 'string' && native.turnId.length > 0 && native.turnId.length <= 200
      && ids.length === p.questions.length && ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200)
      && new Set(ids).size === ids.length && new Set(p.questions.map(q => q.question)).size === ids.length) {
      Object.assign(p.native, { turnId: native.turnId, questionIds: ids });
      p.cliFirst = { delayMs: cliDelay * 1000 };
      const existing = load().find(item => item.cliFirst && item.session === p.session && item.cwd === p.cwd
        && item.native?.turnId === p.native.turnId && item.native.callId === p.native.callId);
      if (existing) return existing;
    } else {
      delete p.native;
      delete p.both;
      p.appOnly = true;
    }
  }
  if (p.native?.tool === 'request_user_input_async') {
    const existing = load().find(item => item.session === p.session && item.cwd === p.cwd
      && item.native?.tool === p.native.tool && item.native.callId === p.native.callId);
    if (existing) return existing;
  }
  load().push(p); save();
  return p;
}

export function markCliPromptReady(p) {
  if (p.status !== 'pending' || p.cliFirst.readyAt) return;
  p.cliFirst.readyAt = Date.now();
  save();
}

export function revealCliPrompt(p) {
  const now = Date.now();
  if (p.status !== 'pending' || p.cliFirst.revealedAt || cliPromptDue(p) > now) return false;
  p.cliFirst.revealedAt = now;
  save();
  return true;
}

export function claimCliPromptPush(p, delaySeconds) {
  const now = Date.now();
  if (p.status !== 'pending' || !p.cliFirst.revealedAt || p.cliFirst.pushAt || delaySeconds < 0
    || (p.cliFirst.readyAt ?? Date.parse(p.at)) + delaySeconds * 1000 > now) return false;
  p.cliFirst.pushAt = now;
  save();
  return true;
}

// 网页上的回答，按题型检查：
//   question：{ answers: { 题目原文: "选项" 或 ["选项", …]（多选）或 { other: "自己写的" } } }，每道题都要答
//   plan：{ approve: true } 或 { approve: false, feedback: "要改什么" }
//   permission：{ decision: allow | always | deny, message? }（always 只有给了 suggestions 时才行）
export function validatePromptAnswer(p, input) {
  if (!p) return { ok: false, code: 404, error: 'no such prompt' };
  if (p.status !== 'pending') return { ok: false, code: 409, error: 'already ' + p.status, status: p.status };
  let answer = null;
  if (p.kind === 'question') {
    const out = {};
    for (const q of p.questions) {
      let a = input?.answers?.[q.question];
      if (a && typeof a === 'object' && !Array.isArray(a)) a = String(a.other || '').trim();
      if (Array.isArray(a)) a = a.map(x => (x && typeof x === 'object' ? String(x.other || '').trim() : String(x))).filter(Boolean);
      if (Array.isArray(a) ? !a.length : !String(a || '').trim()) return { ok: false, code: 422, error: 'unanswered', question: q.question };
      out[q.question] = Array.isArray(a) ? (q.multiSelect ? a : a.slice(0, 1)).map(x => str(x, 2000)) : str(a, 2000);
    }
    answer = { answers: out };
  } else if (p.kind === 'plan') {
    answer = input?.approve ? { approve: true } : { approve: false, feedback: str(input?.feedback, 4000) };
  } else {
    const d = ['allow', 'always', 'deny'].includes(input?.decision) ? input.decision : null;
    if (!d || (d === 'always' && !p.suggestions?.length)) return { ok: false, code: 422, error: 'bad decision' };
    answer = { decision: d, ...(input?.message ? { message: str(input.message, 2000) } : {}) };
  }
  return { ok: true, answer };
}
export function setNativeDelivery(id, delivery) {
  const p = getPrompt(id); if (!p?.native) return null;
  if (delivery) p.nativeDelivery = delivery; else delete p.nativeDelivery;
  save(); return p;
}
// A native answer that reached the agent: "delivered" and the answered status in one write (a restart can never see one without
// the other)
export function finishNativeDelivery(id, input, delivery) {
  const p = getPrompt(id), checked = validatePromptAnswer(p, input);
  if (!p?.native) return { ok: false, code: 404, error: 'no such prompt' };
  if (!checked.ok) {
    if (p.status === 'pending') return checked;
    p.nativeDelivery = { ...delivery, state: 'delivered' }; save();
    return { ok: true, prompt: p };
  }
  delete p.nativeFailure;
  Object.assign(p, { nativeDelivery: { ...delivery, state: 'delivered' }, status: 'answered', answer: checked.answer, by: 'web', answeredAt: new Date().toISOString() });
  save();
  return { ok: true, prompt: p };
}
// At start-up, for mirrored native copies left half-way by an earlier server process (owner: this process's id):
// delivered but still pending → answered (with the answer that was delivered); dispatching by another process → uncertain
// (it may or may not have arrived; never sent again). → ids that changed
export function settleNativeRecords(owner) {
  const changed = [];
  for (const p of pendingPrompts().filter(mirroredNative)) {
    const d = p.nativeDelivery;
    if (d?.state === 'delivered') {
      Object.assign(p, { status: 'answered', answer: d.candidate || p.answer || null, by: 'web', answeredAt: new Date(d.at || Date.now()).toISOString() });
      changed.push(p.id);
    } else if (d?.state === 'dispatching' && d.owner !== owner) {
      p.nativeDelivery = { ...d, state: 'uncertain' };
      changed.push(p.id);
    }
  }
  if (changed.length) save();
  return changed;
}
export function answerPrompt(id, input, { by = 'web' } = {}) {
  const p = getPrompt(id), checked = validatePromptAnswer(p, input);
  if (!checked.ok) return checked;
  const answer = checked.answer;
  Object.assign(p, { status: 'answered', answer, by, answeredAt: new Date().toISOString() });
  save();
  return { ok: true, prompt: p };
}

export function setPromptStatus(id, status) {
  const p = getPrompt(id);
  if (!p || p.status !== 'pending') return p;
  Object.assign(p, { status, endedAt: new Date().toISOString() }); save();
  return p;
}
// 等答案的进程每次来问都记一下；太久没来（被终端取消、进程被杀）就算取消了
export function touchPrompt(id) {
  const p = getPrompt(id);
  if (p) {
    p.polledAt = Date.now();
    // The Stop hook reads this file in another process. Keep its heartbeat
    // fresh during long waits, without rewriting the store on every poll.
    if (p.polledAt - lastSavedAt >= 15_000) save();
  }
  return p;
}
export function reapPrompts(maxIdleMs = 45_000) {
  // mirrored native copies and plan reviews have no waiting process: the watcher keeps them, through outages too, and closes them itself
  const gone = pendingPrompts().filter(p => !mirroredNative(p) && !isPlanReview(p) && Date.now() - (p.polledAt || 0) > maxIdleMs);
  for (const p of gone) Object.assign(p, { status: 'cancelled', endedAt: new Date().toISOString() });
  if (gone.length) save();
  return gone;
}

// 权限确认的大白话解读（lib/explain-command.mjs），页面、标题、推送都用它
// An agent that asks in its own window (caps.permissions 'native') gets its own "why", not Claude Code's allow-list text
export const explainPrompt = p => {
  const ex = explainPermission({ toolName: p.toolName, input: p.input, description: p.description, suggestions: p.suggestions, cwd: p.cwd });
  return agentCaps(p.tool).permissions === 'native' ? { ...ex, why: t('{tool} asks before it does this. Allowing it here allows it this once only.', { tool: agentName(p.tool) }) } : ex;
};
// 一句话标题：选择题的第一道题、计划的第一行、权限要做的事（解读出的一句话）
export function promptTitle(p) {
  if (p.kind === 'question') return p.questions[0]?.question || '';
  if (p.kind === 'plan') return (p.plan.split('\n').find(l => l.trim()) || '').replace(/^#+\s*/, '').slice(0, 120);
  try { return explainPrompt(p).summary.slice(0, 200); } catch { return String(p.toolName || ''); }
}

// Keep a bounded diagnostic code, never raw native errors or conversation text.
export function nativeFailureReason(reason) {
  return ['question_rejected', 'question_partial', 'question_not_ready', 'question_project_mismatch', 'question_owner_changed',
    'app_wake_failed', 'app_login_required', 'app_wake_timeout', 'app_wake_busy', 'app_mismatch', 'app_closed', 'app_not_open', 'app_incompatible', 'app_history_limit', 'app_unavailable', 'app_ipc_offline', 'daemon_unavailable', 'daemon_not_loaded', 'daemon_readonly',
    'native_unreachable', 'native_changed'].includes(reason)
    ? reason : 'question_unavailable';
}
// A mirrored native step (mirroredNative): what the page says when the answer did not go through
const agentName = id => agentInfo(id)?.name || t('A tool');
// the answer went out and nothing came back: it may have counted
export const uncertainMessage = tool => t('It is not clear whether this answer reached {tool}. Check there; it will not be sent again from here.', { tool: agentName(tool) });
export const notDeliveredMessage = tool => t('This answer did not reach {tool}. Answer it in the {tool} app.', { tool: agentName(tool) });
export const unreachableMessage = tool => t('FolioPier cannot reach {tool} right now. Answer it in {tool}.', { tool: agentName(tool) });
export const inFlightMessage = tool => t('This answer is being sent to {tool}. It will not be sent twice.', { tool: agentName(tool) });
export const changedMessage = tool => t('This request changed in {tool}, so nothing was sent. Answer it in {tool}.', { tool: agentName(tool) });
export const missingMessage = tool => t('This conversation cannot be found in {tool} right now. When it comes back, you can answer here again.', { tool: agentName(tool) });
// missing, and an earlier answer from here may or may not have arrived: never resent, so no promise of answering here again
// missing, on a copy that is only a reminder (it can never be answered here)
export const missingAppOnlyMessage = tool => t('This conversation cannot be found in {tool} right now. If it comes back, answer it in {tool}.', { tool: agentName(tool) });
export const missingUncertainMessage = tool => t('This conversation cannot be found in {tool} right now. The earlier answer may not have arrived; check it in {tool}.', { tool: agentName(tool) });
// Availability of a mirrored copy's conversation, on its own field (native.availability: 'ok' | 'missing'), independent of
// nativeFailure (the interface) and nativeDelivery (our answer). 'missing': the conversation was not listed; no controls, no
// reminders, Dismiss offered, identity kept, until a successful list shows the conversation again (lib/antigravity-watch.mjs).
export const nativeUnavailable = p => (mirroredNative(p) && p.native.availability === 'missing') || (isPlanReview(p) && p.review.availability === 'missing');
// A plan review's conversation: availability, and the user-input step index first seen when the plan's own step is unknown
export function setReviewState(id, patch) {
  const p = getPrompt(id); if (!isPlanReview(p)) return null;
  const next = { ...p.review };
  if (patch.availability) next.availability = patch.availability === 'missing' ? 'missing' : 'ok';
  // noted once, when the card was made or (if the interface could not be asked then) at the watcher's first look
  if (next.base === undefined && patch.base !== undefined) next.base = Number.isSafeInteger(patch.base) && patch.base >= 0 ? patch.base : null;
  if (next.after === undefined && Number.isSafeInteger(patch.after) && patch.after >= 0) next.after = patch.after;
  // the plan's own step, found by looking for the write (when neither its index nor a baseline from the creation is known)
  const foundNow = next.found === undefined && isStep(patch.found);
  if (foundNow) next.found = patch.found;
  if (JSON.stringify(next) === JSON.stringify(p.review)) return p;
  p.review = next; save();
  if (foundNow && !isStep(next.stepIndex)) { newest(versionRecord(next), next.found); } // a recovered step counts like a reported one
  return p;
}
// A plan review is closed only by the watcher's evidence (the user replied in the app: 'terminal'), by a newer version of the
// plan (superseded), or by the user dismissing it here. Nothing else, and no clock, ends it: a conversation that is away is unavailable.
export function closeReview(id) { const p = getPrompt(id); if (!isPlanReview(p)) return p; const r = setPromptStatus(id, 'terminal'); if (r?.status === 'terminal') noteClosed(r); return r; }
// A mirrored copy the current settings do not let the web answer (lib/antigravity-watch.mjs permissionAnswerable /
// questionAnswerable): an 'away'-mode command copy while someone is at the Mac or presence cannot be read (P36, P25), any copy
// whose mode is now app-only (P40): native.suspended. No controls, no notifications, "answer it in the app"; step identity and any delivery claim are kept, so when
// the user is away again the same copy is answerable again (lib/antigravity-watch.mjs; the answer endpoint checks it too).
export const nativeSuspended = p => mirroredNative(p) && p.native.suspended === true;
// appOnlyMode: anything but an 'away'-mode command copy (then nothing is promised for later)
export const suspendedMessage = (tool, appOnlyMode = false) => appOnlyMode
  ? t('Answer this in {tool}. This page closes by itself once you do.', { tool: agentName(tool) })
  : t('Answer this in {tool} while you are at this Mac. When you are away, you can answer it here again.', { tool: agentName(tool) });
export function setNativeSuspended(id, on) {
  const p = getPrompt(id); if (!mirroredNative(p)) return null;
  if (Boolean(p.native.suspended) === Boolean(on)) return p;
  if (on) p.native.suspended = true; else delete p.native.suspended;
  save(); return p;
}
export function setNativeAvailability(id, value) {
  const p = getPrompt(id); if (!mirroredNative(p)) return null;
  const v = value === 'missing' ? 'missing' : 'ok';
  if ((p.native.availability || 'ok') === v) return p;
  p.native.availability = v; save(); return p;
}
// The user closed it here (Dismiss): its own reason, so the closed page does not suggest the agent cancelled it
export function dismissPrompt(id) {
  const p = getPrompt(id);
  if (!p || p.status !== 'pending') return p;
  Object.assign(p, { status: 'cancelled', closeReason: 'dismissed', endedAt: new Date().toISOString() }); save();
  noteClosed(p);
  return p;
}
export const hiddenTextMessage = tool => t('This request contains invisible characters, so what you read here may not be what would run. Check it in {tool}.', { tool: agentName(tool) });
export const tooLongMessage = tool => t('This request is too long to review here. Answer it in {tool}.', { tool: agentName(tool) });
export function nativeFailureMessage(reason, tool) {
  if (reason === 'native_unreachable') return unreachableMessage(tool);
  if (reason === 'native_changed') return changedMessage(tool);
  if (reason === 'legacy_queued') return t('Codex has not confirmed the earlier web answer. If the original question is still open, answer it in Codex.');
  if (reason === 'question_rejected') return t('Codex could not create this question. Please use the replacement question if one is available.');
  if (['daemon_unavailable', 'daemon_not_loaded', 'daemon_readonly'].includes(reason)) return t('The original Codex CLI question is unavailable. You can still answer in the terminal if it is open.');
  if (reason === 'question_partial') return t('Some questions were answered in Codex. Finish the remaining questions there.');
  if (reason === 'app_mismatch' || reason === 'question_project_mismatch') return t('The Codex project does not match this question. Nothing was sent; reconnect the original session.');
  if (reason === 'question_not_ready') return t('The original question is not in the loaded Codex history. Reconnect the original session; your choice is kept.');
  if (['app_ipc_offline', 'app_closed', 'app_not_open', 'app_unavailable', 'app_login_required',
    'app_wake_failed', 'app_wake_timeout', 'app_wake_busy'].includes(reason))
    return t('The live Codex connection is unavailable. This answer has not been delivered. Answer this question in Codex.');
  if (reason === 'question_owner_changed') return t('The Codex connection changed. Reconnect the original session; your choice is kept.');
  if (reason === 'app_incompatible') return t('This Codex App version cannot accept this answer. Continue in Codex; your choice is kept.');
  if (reason === 'app_history_limit') return t('The Codex session history exceeds the connection limit. Continue in the original Codex session.');
  return t('The native Codex question is not connected yet. Your choice is kept; retry or answer in Codex.');
}
export function setNativeFailure(id, reason, detail = {}) {
  const p = getPrompt(id); if (!p?.native) return null;
  if (reason) p.nativeFailure = { reason: nativeFailureReason(reason), at: Date.now(),
    ...(['observe','owner','dispatch','receipt'].includes(detail.step) ? { step: detail.step } : {}),
    ...(['no-client-found','no-handler-for-request','request-version-mismatch','request-timeout','connection-closed','not-connected'].includes(detail.message) ? { code: detail.message } : {}) };
  else delete p.nativeFailure;
  save(); return p;
}
