// 用户在网页上留给 agent 的回应，存在条目目录的 responses.json：
//   approvals：审批单的答复（每次提交一条，最新的有效）
//   comments： 批注（针对某个版本、可带引用的原文；agent 处理完标记 resolved）
//   commentReviews：对指定新版的 Markdown 批注复核
//   commentSends：把批注发给会话的记录（见 comment-send.mjs）
//   todos：    待办的勾选状态，按待办的 key（见 todo.mjs）：{ key: { done, text, v, at, from } }
//   closures： 审批单没在网页上答就结束了：how = chat（对话里定了，agent 关的）/ superseded（同一个会话发了新的审批单）
//   asks：     用户在某一项待办、某一道审批题上「问一下」：{ id, kind: todo | approval, key, label, v, text, at, from, reply: { text, at } | null }
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { itemDir, withLock, readMeta, samePublication } from './store.mjs';
import { looked, forget } from './request-scope.mjs';

const fileOf = (p, s) => path.join(itemDir(p, s), 'responses.json');
const EMPTY = () => ({ approvals: [], comments: [], todos: {}, closures: [], asks: [], commentReviews: [], commentSends: [] });

export function readResponses(p, s, { strict = false } = {}) {
  try {
    const r = JSON.parse(fs.readFileSync(fileOf(p, s), 'utf8'));
    if (strict && r.comments != null && !Array.isArray(r.comments)) throw new Error('invalid comment history');
    if (strict && r.commentReviews != null && !Array.isArray(r.commentReviews)) throw new Error('invalid comment review history');
    return { approvals: r.approvals || [], comments: r.comments || [], todos: r.todos || {}, closures: r.closures || [], asks: r.asks || [], commentReviews: Array.isArray(r.commentReviews) ? r.commentReviews : [], commentSends: Array.isArray(r.commentSends) ? r.commentSends : [] };
  } catch (error) {
    if (strict && error.code !== 'ENOENT') throw error;
    return EMPTY();
  }
}
// The parsed form of a responses.json body (throws on a bad one)
function parseResponses(text) {
  const r = JSON.parse(text);
  if (r.comments != null && !Array.isArray(r.comments)) throw new Error('invalid comment history');
  if (r.commentReviews != null && !Array.isArray(r.commentReviews)) throw new Error('invalid comment review history');
  return { approvals: r.approvals || [], comments: r.comments || [], todos: r.todos || {}, closures: r.closures || [], asks: r.asks || [], commentReviews: Array.isArray(r.commentReviews) ? r.commentReviews : [], commentSends: Array.isArray(r.commentSends) ? r.commentSends : [] };
}
// 页面渲染用的只读版：首页、需要你、项目栏对每个条目都问一遍（几十次 × 近千个条目），每次解析会占掉大半个请求。
// 按内容认：读出文件的字节，和上一次的一字不差就还上一次解析的结果（不看 inode 和修改时间，Windows 上那两个都靠不住）。只缓存解析
// 成功的结果，读失败下一次重试；没有这个文件就是「没有回复」，什么也不记。同一个 HTTP 请求里问过一次的，请求内不再问盘（request-scope.mjs）。
// 返回冻结的对象（不能改，要改用 readResponses）；最多留这么多个条目，最久没用的先丢。
const PEEK_MAX = 4000;
const peeked = new Map();
const EMPTY_PEEK = Object.freeze({ approvals: Object.freeze([]), comments: Object.freeze([]), todos: Object.freeze({}), closures: Object.freeze([]), asks: Object.freeze([]), commentReviews: Object.freeze([]), commentSends: Object.freeze([]) });
function deepFreeze(o) { if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; }
export function peekResponses(p, s) {
  const file = fileOf(p, s), memo = looked();
  if (memo?.has(file)) return memo.get(file);
  let bytes;
  try { bytes = fs.readFileSync(file); }
  catch (e) {
    peeked.delete(file);
    // no file: no replies (remembered for this request); unreadable right now: empty for this look only, the next look reads again
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') memo?.set(file, EMPTY_PEEK);
    return EMPTY_PEEK;
  }
  const hit = peeked.get(file);
  let value;
  if (hit?.bytes.equals(bytes)) { peeked.delete(file); peeked.set(file, hit); value = hit.value; }
  else {
    try { value = deepFreeze(parseResponses(bytes.toString('utf8'))); }
    catch { peeked.delete(file); return EMPTY_PEEK; } // a failed parse is not remembered, not even within this request
    peeked.delete(file);
    if (peeked.size >= PEEK_MAX) peeked.delete(peeked.keys().next().value);
    peeked.set(file, { bytes, value });
  }
  memo?.set(file, value);
  return value;
}
async function update(p, s, fn) {
  return withLock(itemDir(p, s), async () => {
    const r = readResponses(p, s); const out = fn(r);
    const tmp = fileOf(p, s) + `.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(r, null, 2)); await fsp.rename(tmp, fileOf(p, s)); forget();
    return out;
  }, { name: '.rlock' });
}
export { update as updateResponses };
// 短 ID，方便 agent 在命令里引用
const newId = prefix => prefix + crypto.randomBytes(3).toString('hex');
const now = () => new Date().toISOString();

export const addApproval = (p, s, { v, answers, from, requestId = '' }) => update(p, s, r => {
  // 同一次确认的双击或网络重试沿用一个 ID；主动改答使用新 ID。检查和写入同持 .rlock。
  const prior = requestId && r.approvals.find(a => a.v === v && a.requestId === requestId);
  if (prior) return prior;
  const a = { id: newId('a'), v, answers, submittedAt: now(), from, status: 'submitted', ...(requestId ? { requestId } : {}) };
  r.approvals.push(a); return a;
});
export const markApprovalDone = (p, s, id, note = '') => update(p, s, r => {
  const a = r.approvals.find(x => x.id === id); if (!a) return null;
  a.status = 'done'; a.doneAt = now(); if (note) a.doneNote = note; return a;
});
// 这个版本最新的一次答复
export function latestApproval(r, v) { return [...r.approvals].reverse().find(x => x.v === v) || null; }

export const addClosure = (p, s, { v, how, note = '', by = '', from = '' }) => update(p, s, r => {
  const c = { v, how, note: String(note).slice(0, 2000), ...(by ? { by } : {}), at: now(), ...(from ? { from } : {}) };
  r.closures.push(c); return c;
});
export const latestClosure = (r, v) => [...(r.closures || [])].reverse().find(x => x.v === v) || null;

export const addComment = (p, s, c) => update(p, s, r => {
  if (c.publication || c.comparison) {
    const versions = readMeta(p, s)?.versions || [];
    if (!samePublication(versions.find(v => v.v === c.v), c.comparison?.publication || c.publication)) return null;
    if (c.comparison && !samePublication(versions.find(v => v.v === c.comparison.base), c.comparison.basePublication)) return null;
  }

  const x = { id: newId('c'), v: c.v, file: c.file || '', quote: String(c.quote || '').slice(0, 1000), heading: String(c.heading || '').slice(0, 200), text: String(c.text || '').slice(0, 5000), createdAt: now(), from: c.from, status: 'open' };
  if (c.comparison) {
    const prior = c.requestId && r.comments.find(comment => comment.comparison && comment.requestId === c.requestId);
    if (prior) return prior;
    x.comparison = c.comparison;
    x.requestId = c.requestId;
    r.comments.push(x);
    return x;
  }
  r.comments.push(x); return r.comments;
});
export const deleteComment = (p, s, id) => update(p, s, r => { r.comments = r.comments.filter(x => !(x.id === id && x.status === 'open')); return r.comments; });
// ids：['c1a2b3', …] 或 'all'；v：处理后的新版本号（可选）
export const resolveComments = (p, s, ids, { v = null, note = '' } = {}) => update(p, s, r => {
  let n = 0;
  for (const x of r.comments) {
    if (x.status !== 'open' || (ids !== 'all' && !ids.includes(x.id))) continue;
    x.status = 'resolved'; x.resolvedAt = now(); if (v) x.resolvedIn = v; if (note) x.note = note; n++;
  }
  return n;
});
// `feedback done`: like resolveComments, and it also keeps the note for a comment that publishing with --resolves already closed without one.
// The version is recorded only when something shows that it dealt with the comment: the conversation the comment was handed to (or, when
// it was not sent from here, the one that published the commented version) published it, after the comment was written, handed over and,
// if the user returned an earlier version, after that one.
function answeredIn(x, versions, reviews) {
  const session = x.agentDelivery?.session || versions.find(v => v.v === x.v)?.session;
  if (!session) return null;
  const since = Math.max(Date.parse(x.createdAt), Date.parse(x.agentDelivery?.at) || 0);
  const returned = reviews.findLast(review => review.commentId === x.id && review.status === 'changes-requested')?.targetVersion || 0;
  return versions.findLast(v => v.session === session && v.v > Math.max(x.v, returned) && Date.parse(v.time) > since)?.v || null;
}
const closable = (x, ids, note) => ids.includes(x.id) && (x.status === 'open' || (x.status === 'resolved' && note && !x.note));
export const closeComments = async (meta, ids, note = '') => {
  if (!readResponses(meta.project, meta.slug).comments.some(x => closable(x, ids, note))) return 0;
  return update(meta.project, meta.slug, r => {
    let n = 0;
    for (const x of r.comments) {
      if (!closable(x, ids, note)) continue;
      if (x.status === 'open') {
        x.status = 'resolved'; x.resolvedAt = now();
        const v = answeredIn(x, meta.versions || [], r.commentReviews);
        if (v) x.resolvedIn = v;
      }
      if (note) x.note = note;
      n++;
    }
    return n;
  });
};
export const openComments = r => r.comments.filter(x => x.status === 'open');

export const setTodo = (p, s, key, { done, text, v, from }) => update(p, s, r => {
  r.todos[key] = { done: Boolean(done), text: String(text || '').slice(0, 500), v, at: now(), from };
  return r.todos;
});

// 「问一下」：用户问，agent 用一两句话答（长说明另发文档，回答里放链接）
export const ASK_MAX = 1000, REPLY_MAX = 400;
export const addAsk = (p, s, { kind, key, label, v, text, from }) => update(p, s, r => {
  const a = { id: newId('q'), kind, key, label: String(label || '').slice(0, 200), v, text: String(text).slice(0, ASK_MAX), at: now(), from, reply: null };
  r.asks.push(a); return a;
});
export const replyAsk = (p, s, id, text) => update(p, s, r => {
  const a = r.asks.find(x => x.id === id); if (!a) return null;
  a.reply = { text: String(text).slice(0, REPLY_MAX), at: now() }; return a;
});
export const openAsks = r => (r.asks || []).filter(x => !x.reply);

// Delivery metadata links a document comment to its original session, not a guessed reply.
export const linkCommentSession = (p, s, id, session, marker, nonce) => update(p, s, r => {
  const c = r.comments.find(x => x.id === id);
  if (c) c.agentDelivery = { session, marker, at: now(), ...(nonce ? { nonce } : {}) };
  return c || null;
});
