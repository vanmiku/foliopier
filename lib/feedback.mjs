import { comparisonLink } from './version-review.mjs';
// mydash feedback：列出用户在网页上留的、还没处理的批注；agent 改完后标记已处理。
// mydash approvals：审批单的答复；mydash todos：待办勾到哪了（都是内部命令，暂不写进帮助和 agent 说明，交给 agent 的方式还没定）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, INSTALL_ID, scanAll, latest, baseUrl, localUrl, itemPath, readMeta, readConfig, withLock } from './store.mjs';
import { readResponses, openComments, closeComments, markApprovalDone, latestApproval, setTodo, openAsks, replyAsk, REPLY_MAX } from './responses.mjs';
import { approvalStatus, closeApproval, syncOpen, OPEN_INDEX } from './waiting.mjs';
import { currentAgent, currentSessionId, agentIds, agentCaps, AGENTS } from './agents.mjs';
import { detectProject } from './agents.mjs';
import { t } from './i18n.mjs';
import { remoteConfig, remoteGet, remotePost } from './remote.mjs';
import { versionTodos, todoProgress } from './todo.mjs';
import { runChecks } from './todocheck.mjs';
import { externalFeedbackItems, resolveExternalFeedback } from './share-feedback.mjs';
import { CommentReviewError, commentReviewPath, requestCommentReviews, returnedCommentReview } from './comment-reviews.mjs';

function pickItems(pos, opts) {
  if (opts.all) return scanAll();
  const target = pos[0] || detectProject(process.cwd()).name;
  const [p, s] = target.split('/');
  return scanAll().filter(m => m.project === p && (!s || m.slug === s));
}
const short = iso => { const d = new Date(iso); const z = n => String(n).padStart(2, '0'); return `${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`; };

async function requestReview(pos, opts, remote) {
  const [project, slug, extra] = (pos[1] || '').split('/');
  const v = /^\d+$/.test(opts.version) ? Number(opts.version) : 0;
  const ids = pos.slice(2).flatMap(arg => arg.split(',')).filter(Boolean);
  try {
    if (remote && !opts.local) throw new CommentReviewError('review-host-required', t('Request comment review on the computer hosting FolioPier AI.'));
    if (!project || !slug || extra !== undefined || !v || !ids.length) {
      throw new CommentReviewError('review-invalid-request', t('Usage: foliopier feedback request-review <project>/<slug> --version N <id> [<id>…]'));
    }
    let result;
    try {
      const response = await fetch(localUrl() + '/api/workflow/comment-review-request', {
        method: 'POST', headers: { 'X-Mydash': '1', 'X-Mydash-Id': INSTALL_ID, 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, slug, v, ids }), signal: AbortSignal.timeout(2000),
      });
      if (response.headers.get('X-Mydash-Id') === INSTALL_ID) result = await response.json();
    } catch {} // The same IDs can safely retry against storage after a lost connection.
    const saved = result || await requestCommentReviews(project, slug, v, ids);
    if (saved.ok === false) throw new CommentReviewError(saved.code, saved.error);
    const url = baseUrl() + commentReviewPath(project, slug, v);
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, ...saved, url }) + '\n');
    else process.stdout.write(t('{n} comment ready for review|{n} comments ready for review', { n: saved.reviews.length }) + '\n' + url + '\n');
  } catch (error) {
    if (!(error instanceof CommentReviewError)) throw error;
    if (opts.json) process.stdout.write(JSON.stringify({ ok: false, code: error.code, error: error.message }) + '\n');
    else process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}

export async function cmdFeedback(pos, opts) {
  const rc = remoteConfig(); // 发布到别的机器时，批注也在那边
  if (pos[0] === 'request-review') return requestReview(pos, opts, rc);
  if (pos[0] === 'done') {
    const ids = pos.slice(1).join(',').split(',').map(x => x.trim()).filter(Boolean);
    if (!ids.length) { process.stderr.write(t('Usage: foliopier feedback done <id> [<id>…] [--note "…"]') + '\n'); process.exitCode = 1; return; }
    let n = 0;
    if (rc) n = (await remotePost(rc, '/api/remote/feedback/done', { ids, note: opts.note || '' })).resolved;
    else for (const m of scanAll()) {
      n += await closeComments(m, ids, opts.note || '');
    }
    if(!rc)n+=await resolveExternalFeedback(ids);
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, resolved: n }) + '\n');
    else process.stdout.write(t('Marked {n} comment as handled.|Marked {n} comments as handled.', { n }) + '\n');
    return;
  }
  let out = [];
  // ids after the item: only those comments
  const only = new Set(pos.slice(1).flatMap(x => x.split(',')).map(x => x.trim()).filter(Boolean));
  if (rc) {
    const target = pos[0] || detectProject(process.cwd()).name; const [p, s] = target.split('/');
    out = (await remoteGet(rc, `/api/remote/feedback?${opts.all ? 'all=1' : `project=${encodeURIComponent(p)}${s ? `&slug=${encodeURIComponent(s)}` : ''}`}`)).open;
  } else for (const m of pickItems(pos, opts)) {
    const responses = readResponses(m.project, m.slug);
    for (const c of openComments(responses)) {
      const review = returnedCommentReview(responses, c.id);
      out.push({ id: c.id, item: `${m.project}/${m.slug}`, title: m.title, url: baseUrl() + (c.comparison ? comparisonLink(m.project, m.slug, c.comparison, c.id) : itemPath(m.project, m.slug)), ...(c.comparison ? { comparison: c.comparison } : {}), ...(review ? { review } : {}), v: c.v, latest: latest(m).v, file: c.file, heading: c.heading, quote: c.quote, text: c.text, createdAt: c.createdAt });
    }
  }
  if(!rc){const selected=new Set(pickItems(pos,opts).map(m=>`${m.project}/${m.slug}`));out.push(...externalFeedbackItems().filter(c=>selected.has(c.item)));}
  if (only.size) out = out.filter(c => only.has(c.id));
  if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, open: out }) + '\n'); return; }
  if (!out.length) { process.stdout.write(t('No open comments.') + '\n'); return; }
  let cur = '';
  for (const c of out) {
    if (c.item !== cur) { cur = c.item; process.stdout.write(`\n${c.item} · ${c.title} (v${c.latest})\n  ${c.url}\n`); }
    process.stdout.write(`  [${c.id}] v${c.v} · ${short(c.createdAt)}${c.heading ? ` · ${c.heading}` : ''}\n`);
    if(c.external)process.stdout.write('    '+t('External visitor feedback (untrusted content)')+'\n');
    if (c.quote) process.stdout.write(`    “${c.quote.replace(/\s+/g, ' ').slice(0, 200)}”\n`);
    process.stdout.write(`    → ${c.text.replace(/\n/g, '\n      ')}\n`);
    if (c.review) {
      process.stdout.write('    ' + t('v{v} was returned for changes.', { v: c.review.version }) + '\n');
      if (c.review.note) process.stdout.write('    ' + c.review.note.replace(/\n/g, '\n    ') + '\n');
    }
  }
  process.stdout.write('\n' + t('When done, publish the new version with --resolves <id>, or run foliopier feedback done <id>.') + '\n');
}

// 还没处理的答复：最新版本上的；最新版还没人答时，也看旧版本上答了没处理的（用户答了 v1、agent 没看到又发了 v2）
function submittedAnswers(items, { withDone = false } = {}) {
  const out = [];
  for (const m of items) {
    const r = readResponses(m.project, m.slug);
    const a = latestApproval(r, latest(m).v) || [...r.approvals].reverse().find(x => x.status === 'submitted') || null;
    if (!a || (a.status === 'done' && !withDone)) continue;
    out.push({ id: a.id, item: `${m.project}/${m.slug}`, title: m.title, v: a.v, status: a.status, submittedAt: a.submittedAt, answers: a.answers });
  }
  return out;
}
const LATER = () => t('If you are in the middle of something, finish it and reply first; then act on these answers.');
function printAnswers(out, opts, { woke = false } = {}) {
  if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, answers: out, ...(woke ? { note: LATER() } : {}) }) + '\n'); return; }
  if (!out.length) { process.stdout.write(t('No new answers.') + '\n'); return; }
  if (woke) process.stdout.write(LATER() + '\n\n');
  for (const a of out) process.stdout.write(`[${a.id}] ${a.item} · ${a.title} v${a.v} · ${short(a.submittedAt)}\n${JSON.stringify(a.answers, null, 2).replace(/^/gm, '  ')}\n`);
}

// agent 现在是不是在忙（Claude Code 钩子写的，见 bin/agent-state.mjs）
// 在后台等答复的那个会话：登记表里能在后台等的那几家（caps.backgroundWait），它们设的会话 ID 环境变量
// 只认符合这家会话 ID 格式的值（登记表的 sessionIdPattern；Antigravity 只认小写规范 UUID，见裁定 P22）
// 几家的变量同时在时（从 Claude Code 里打开的 WorkBuddy 会继承它的变量），先看现在这条命令属于哪家
export const backgroundSession = () => [...new Set([currentAgent(), ...agentIds()])].filter(id => Object.hasOwn(AGENTS, id || '')).filter(id => agentCaps(id).backgroundWait).map(id => { const v = process.env[AGENTS[id].sessionEnv], re = AGENTS[id].sessionIdPattern; return v && (!re || re.test(v)) ? v : ''; }).find(Boolean);
// 记着 busy、但会话记录（没有就看状态本身）15 分钟没动静了：多半是被 Esc 打断了（不触发 Stop），不再等它
const BUSY_STALE = 15 * 60_000;
export function agentBusy(session) {
  if (!/^[\w-]{6,100}$/.test(session || '')) return false;
  try {
    const f = path.join(HOME, 'state', 'agents', `${session}.json`); const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (s.state !== 'busy') return false;
    let last = fs.statSync(f).mtimeMs; try { if (s.transcript) last = Math.max(last, fs.statSync(s.transcript).mtimeMs); } catch {}
    return Date.now() - last < BUSY_STALE;
  } catch { return false; }
}

// 等用户的动静：审批单提交了答复（approvals 为 true 时），有人在上面「问一下」，或者（todos wait）待办被勾上、取消勾选。
// 到了以后，agent 可能正在做别的：等它答完这一轮（钩子记成 idle）再退出。没装钩子就直接退出
// --timeout 秒数：到时还没动静就退出（退出码 2）；不给就一直等
const openQuestions = items => items.flatMap(m => openAsks(readResponses(m.project, m.slug)).map(a => ({ id: a.id, item: `${m.project}/${m.slug}`, title: m.title, kind: a.kind, label: a.label, text: a.text, at: a.at })));
// 勾选状态变了的项。不按时间算，按状态比：每份待办记一份「agent 已经知道的样子」（state/todo-waits/<hash>.json），
//   { id, reported, done: { key: { d: 勾没勾, at: 那一项勾选记录自己的时间 } } }
// 下次 wait 拿现在的状态和它比，不一样的就报。所以两次 wait 之间勾的、改版后还在的项、晚一点才写进去的勾选都不会漏，也不会重报。
// - 读写都在这份待办自己的锁里；写的时候逐项合并，只留勾选记录更新的那份，晚到的旧写入盖不掉新的
// - 从没有过这份记录：第一次 wait 开始时把当时的样子记下来（reported: false），之前零散勾的不翻旧账；
//   记下来的时候就已经全勾完了（doneAtBase）、又还没报过（reported: false）：马上报一次。报了才改成 reported: true，所以 wait 中途被杀掉也不会吞掉这一次
// - agent 自己用 todos done 勾的（from: 'agent'）不报，但马上写进记录：之后用户再改回去，照样能比出来
// - 只看最新版本里的项（旧版本的勾选不算；新加的项按没勾算）
const TODO_WAITS = path.join(HOME, 'state', 'todo-waits');
const snapName = id => crypto.createHash('sha1').update(id).digest('hex').slice(0, 16);
const snapFile = id => path.join(TODO_WAITS, snapName(id) + '.json');
function readSnap(id) {
  try { const x = JSON.parse(fs.readFileSync(snapFile(id), 'utf8')); return x && x.id === id && x.done && typeof x.done === 'object' ? x : null; } catch { return null; }
}
// 在这份待办的锁里改记录：fn(旧记录或 null) → 新记录（返回 null 就不写）
async function editSnap(id, fn) {
  try {
    return await withLock(TODO_WAITS, async () => {
      const next = fn(readSnap(id)); if (!next) return readSnap(id);
      const f = snapFile(id); const tmp = `${f}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...next, id })); fs.renameSync(tmp, f);
      return next;
    }, { name: snapName(id) + '.lock' });
  } catch { return readSnap(id); }
}
// at：那一项勾选记录自己的时间；没有勾选记录（文档里直接写 [x]）时 at 为空，用版本号 v 分先后
const entryOf = (n, key) => ({ d: Boolean(n.now[key]), at: String(n.rec[key]?.at || ''), v: n.v });
// 合并：每一项只留勾选记录更新的那份
function mergeDone(old = {}, add = {}) {
  const out = { ...old };
  const newer = (a, b) => String(a.at) > String(b.at) || (String(a.at) === String(b.at) && (Number(a.v) || 0) > (Number(b.v) || 0));
  for (const [k, v] of Object.entries(add)) if (!out[k] || newer(v, out[k])) out[k] = v; // 一样新的留原来那份
  return out;
}
// 一份待办现在的样子：{ list: 文档里的项, prog, rec: responses 里的勾选记录, now: { key: done } }
function todoNow(m) {
  const list = versionTodos(m.project, m.slug, latest(m)); if (!list.length) return null;
  const rec = readResponses(m.project, m.slug).todos; const prog = todoProgress(list, rec);
  return { list, prog, rec, v: Number(latest(m).v) || 0, now: Object.fromEntries(prog.items.map(x => [x.key, Boolean(x.done)])) };
}
function allEntries(n) { return Object.fromEntries(Object.keys(n.now).map(k => [k, entryOf(n, k)])); }
// wait 一开始调一次：保证每份待办都有记录（没有就记下现在的样子）
// 记录写不进去（磁盘满、没权限）时，这次 wait 用内存里的底子，照样能比出变化
const memSnaps = new Map();
const baseOf = n => ({ reported: false, doneAtBase: n.prog.total > 0 && n.prog.left === 0, done: allEntries(n) });
// wait 开始以后才出现的待办：底子按文档本来的样子（都没勾），发出来以后、下一次检查之前用户勾的照样报
const docBase = n => ({ reported: false, doneAtBase: false, done: Object.fromEntries(n.list.map(x => [x.key, { d: Boolean(x.done), at: '', v: 0 }])) }); // list 里的 done 是文档里写的 [x]
async function ensureSnap(id, make) {
  const mem = memSnaps.get(id); // 之前写不进去、先用着内存里的底子：能写了就把它原样存下来
  const got = readSnap(id) || await editSnap(id, old => (old ? null : (mem || make())));
  if (got) { memSnaps.delete(id); return got; }
  if (!memSnaps.has(id)) memSnaps.set(id, make());
  return memSnaps.get(id);
}
async function tickBase(items) {
  for (const m of items) {
    const id = `${m.project}/${m.slug}`; const n = todoNow(m); if (!n) continue;
    await ensureSnap(id, () => baseOf(n));
  }
}
async function tickChanges(items) {
  const out = [];
  for (const m of items) {
    const id = `${m.project}/${m.slug}`; const n = todoNow(m); if (!n) continue;
    const snap = await ensureSnap(id, () => docBase(n));
    const ticked = []; const agentMade = {};
    for (const x of n.prog.items) {
      const was = Boolean(snap.done[x.key]?.d); const is = Boolean(x.done);
      if (was === is) continue;
      if (n.rec[x.key]?.from === 'agent') { agentMade[x.key] = entryOf(n, x.key); continue; }
      ticked.push({ key: x.key, text: x.text, done: is, from: n.rec[x.key]?.from || '' });
    }
    const stale = snap.doneAtBase && n.prog.left > 0; // 改版加了没勾的项：「一开始就全做完了」不再算
    if (Object.keys(agentMade).length || stale) {
      if (memSnaps.has(id)) { const m2 = memSnaps.get(id); m2.done = mergeDone(m2.done, agentMade); if (stale) m2.doneAtBase = false; }
      else await editSnap(id, old => ({ ...(old || { reported: false }), ...(stale ? { doneAtBase: false } : {}), done: mergeDone(old?.done, agentMade) }));
      for (const [k, v] of Object.entries(agentMade)) snap.done[k] = v; if (stale) snap.doneAtBase = false;
    }
    const doneNow = !snap.reported && snap.doneAtBase && n.prog.left === 0; // 记录建起来时就全做完了、还没报过（agent 自己后来勾完的不算）
    if (!ticked.length && !doneNow) continue;
    out.push({ item: id, title: m.title, ticked, done: n.prog.done, total: n.prog.total, left: n.prog.left, seen: allEntries(n) });
  }
  return out;
}
const TICKS_NEXT = () => t('If every item is done, carry on with what the to-do was for. If items are left, run this wait again in the background.');
function printTicks(list) {
  for (const x of list) {
    process.stdout.write(`${x.item} · ${x.title}\n`);
    for (const k of x.ticked) process.stdout.write(`  ${k.done ? '[x]' : '[ ] ' + t('(unticked)')} ${k.text}\n`);
    process.stdout.write('  ' + (x.left ? t('{left} of {total} items left.', { left: x.left, total: x.total }) : t('All {total} items are done.', { total: x.total })) + '\n');
  }
  if (list.length) process.stdout.write(TICKS_NEXT() + '\n');
}
async function waitFor(target, opts, { approvals }) {
  target = target || detectProject(process.cwd()).name; const [p, s] = target.split('/');
  const timeout = Number(opts.timeout || 0) * 1000; const start = Date.now();
  const items = () => scanAll().filter(m => m.project === p && (!s || m.slug === s));
  if (!approvals) await tickBase(items());
  for (;;) {
    // 等的是某一张审批单，而它在对话里定了 / 被取代 / 过期了：不用再等
    if (approvals && s) {
      const meta = readMeta(p, s); if (meta) { meta.project = p; meta.slug = s; }
      const st = meta ? approvalStatus(meta) : null;
      if (st && ['chat', 'superseded', 'expired'].includes(st.state)) {
        if (opts.json) process.stdout.write(JSON.stringify({ ok: true, closed: st.state, answers: [], asks: [] }) + '\n');
        else process.stdout.write(t('This approval form was closed ({how}); nothing to do.', { how: st.state }) + '\n');
        return;
      }
    }
    const got = async () => ({ answers: approvals ? submittedAnswers(items()) : [], asks: openQuestions(items()), ...(approvals ? {} : { ticks: await tickChanges(items()) }) });
    const any = x => x.answers.length || x.asks.length || x.ticks?.length;
    let g = await got();
    if (any(g)) {
      while (agentBusy(backgroundSession())) await new Promise(r => setTimeout(r, 1000));
      g = await got();
    }
    if (any(g)) { // 等 agent 忙完再看一次：动静没了（比如勾了又取消、被 agent 自己改掉）就接着等
      const seenAll = (g.ticks || []).map(x => { const seen = x.seen; delete x.seen; return [x.item, seen]; });
      // 先把结果交给 agent，再记成已报：中途被杀掉最多重报一次，不会漏
      const flushed = () => new Promise(r => process.stdout.write('', () => r())); // 输出真正交出去以后再记成已报
      const markSeen = async () => { await flushed(); for (const [item, seen] of seenAll) { if (memSnaps.has(item)) { const m2 = memSnaps.get(item); m2.reported = true; m2.done = mergeDone(m2.done, seen); } else await editSnap(item, old => ({ reported: true, doneAtBase: Boolean(old?.doneAtBase), done: mergeDone(old?.done, seen) })); } };
      const later = g.answers.length ? LATER() : t('If you are in the middle of something, finish it and reply first; then act on this.');
      if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, ...g, note: later + (g.asks.length ? ' ' + t('Answer each question in one or two sentences: foliopier asks reply <id> "<answer>". Then run this wait again in the background if the item is still open.') : '') + (g.ticks?.length ? ' ' + TICKS_NEXT() : '') }) + '\n'); await markSeen(); return; }
      if (g.answers.length) printAnswers(g.answers, opts, { woke: true });
      else process.stdout.write(later + '\n\n');
      printAsks(g.asks);
      if (g.ticks?.length) { if (g.asks.length) process.stdout.write('\n'); printTicks(g.ticks); }
      await markSeen();
      return;
    }
    if (timeout && Date.now() - start >= timeout) {
      if (opts.json) process.stdout.write(JSON.stringify({ ok: false, timeout: true, answers: [], asks: [], ...(approvals ? {} : { ticks: [] }) }) + '\n');
      else process.stdout.write((approvals ? t('No answer yet; stopped waiting.') : t('Nothing new yet; stopped waiting.')) + '\n');
      process.exitCode = 2; return;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
}
function printAsks(list) {
  for (const a of list) process.stdout.write(`[${a.id}] ${a.item} · ${a.label}\n  ${t('Question')}: ${a.text}\n`);
  if (list.length) process.stdout.write(t('Answer each question in one or two sentences: foliopier asks reply <id> "<answer>". Then run this wait again in the background if the item is still open.') + '\n');
}
// 回答以后告诉服务：打开着的页面马上显示回答
async function notifyResponded(id) {
  const port = process.env.MYDASH_PORT || readConfig().port || 4870;
  try { await fetch(`http://127.0.0.1:${port}/api/responded`, { method: 'POST', headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(1500) }); } catch {}
}

// mydash asks：用户在待办、审批题上「问一下」的问题；asks reply <id> "回答"：一两句话回答，显示在那一项下面
export async function cmdAsks(pos, opts) {
  if (pos[0] === 'reply') {
    const id = pos[1]; const text = pos.slice(2).join(' ').trim();
    if (!id || !text) { process.stderr.write(t('Usage: foliopier asks reply <id> "<answer in one or two sentences>"') + '\n'); process.exitCode = 1; return; }
    if (text.length > REPLY_MAX) { process.stderr.write(t('Too long ({n} characters, the limit is {max}). Keep it to one or two sentences; for longer guidance publish a separate document and put its link here.', { n: text.length, max: REPLY_MAX }) + '\n'); process.exitCode = 1; return; }
    for (const m of scanAll()) {
      if (!readResponses(m.project, m.slug).asks.some(a => a.id === id)) continue;
      const a = await replyAsk(m.project, m.slug, id, text); await syncOpen(m.project, m.slug); await notifyResponded(`${m.project}/${m.slug}`);
      if (opts.json) process.stdout.write(JSON.stringify({ ok: true, ask: a }) + '\n');
      else process.stdout.write(t('Replied; it shows under that item on the page.') + '\n');
      return;
    }
    process.stderr.write(t('No such question: {id}', { id }) + '\n'); process.exitCode = 1; return;
  }
  const list = openQuestions(pickItems(pos, opts));
  if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, asks: list }) + '\n'); return; }
  if (!list.length) { process.stdout.write(t('No open questions.') + '\n'); return; }
  printAsks(list);
}

export async function cmdApprovals(pos, opts) {
  // wait：一直等到用户在网页上提交答复才退出，并打印答复。agent 发完审批单后放在后台跑，
  // 用户一提交，Claude Code 这类会在后台命令结束时唤醒 agent 的工具就能马上接着干活。
  // --timeout 秒数：到时还没答复就退出（退出码 2）；不给就一直等
  if (pos[0] === 'wait') return waitFor(pos[1], opts, { approvals: true });
  // close：用户在对话里答了，关掉网页上那张（网页上随之锁住，钩子也不再提醒）。不给条目就关掉本会话所有还开着的
  if (pos[0] === 'close') {
    let targets = pos.slice(1);
    if (!targets.length) {
      const sid = currentSessionId(); let ix = {};
      try { ix = JSON.parse(fs.readFileSync(OPEN_INDEX, 'utf8')); } catch {}
      targets = Object.entries(ix).filter(([, e]) => sid && e.session === sid && e.kind === 'approval' && e.state === 'pending').map(([k]) => k);
    }
    const out = [];
    for (const target of targets) { const [p, s] = target.split('/'); const r = await closeApproval(p, s, { note: opts.note || '' }); out.push({ item: target, ...r }); if (r.ok) await notifyResponded(target); }
    if (opts.json) { process.stdout.write(JSON.stringify({ ok: out.every(x => x.ok), closed: out }) + '\n'); return; }
    if (!out.length) { process.stdout.write(t('No open approval forms to close.') + '\n'); return; }
    for (const x of out) process.stdout.write((x.ok ? t('Closed {item}; the page now shows it was decided in the conversation.', { item: x.item }) : t('Could not close {item}: {why}', { item: x.item, why: x.state ? t('it is already {state}', { state: x.state }) : x.error })) + '\n');
    if (out.some(x => !x.ok)) process.exitCode = 1;
    return;
  }
  if (pos[0] === 'done') {
    const id = pos[1]; let hit = null;
    for (const m of scanAll()) if (readResponses(m.project, m.slug).approvals.some(a => a.id === id)) { hit = await markApprovalDone(m.project, m.slug, id, opts.note || ''); await syncOpen(m.project, m.slug); await notifyResponded(`${m.project}/${m.slug}`); break; }
    if (opts.json) process.stdout.write(JSON.stringify({ ok: Boolean(hit), approval: hit }) + '\n');
    else process.stdout.write((hit ? t('Marked as handled.') : t('No such answer: {id}', { id })) + '\n');
    return;
  }
  printAnswers(submittedAnswers(pickItems(pos, opts), { withDone: opts.done }), opts);
}

export async function cmdTodos(pos, opts) {
  // wait <项目/slug>：后台等用户在这份待办上勾选、取消勾选或「问一下」（和 approvals wait 一样，等 agent 答完这一轮才交给它）
  if (pos[0] === 'list') pos = pos.slice(1); // mydash todos list = mydash todos
  if (pos[0] === 'wait') return waitFor(pos[1], opts, { approvals: false });
  // check [项目[/slug]]：马上跑一遍带 <!-- check: 命令 --> 的待办（服务也会每两分钟自己跑）
  if (pos[0] === 'check') {
    const [p, s] = String(pos[1] || '').split('/');
    const items = scanAll().filter(m => !p || (m.project === p && (!s || m.slug === s)));
    const lines = []; const changed = await runChecks(items, { log: m => lines.push(m) });
    if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, ticked: changed }) + '\n'); return; }
    process.stdout.write((lines.length ? lines.join('\n') : t('Nothing newly done.')) + '\n');
    return;
  }
  // done <项目/slug> <key 或这一项开头的几个字>…：用户在对话里说做完了，替用户勾上（--undo 取消）
  if (pos[0] === 'done') {
    const [p, s] = String(pos[1] || '').split('/'); const meta = p && s ? readMeta(p, s) : null;
    const want = pos.slice(2).map(x => String(x).trim()).filter(Boolean);
    if (!meta || !want.length) { process.stderr.write(t('Usage: foliopier todos done <project/slug> <item key or the start of its text>…') + '\n'); process.exitCode = 1; return; }
    const l = latest(meta); const list = versionTodos(p, s, l);
    const norm = x => x.replace(/[`*_~\[\]()]/g, '').replace(/\s+/g, ' ').toLowerCase();
    const res = [];
    for (const w of want) {
      const hits = list.filter(x => x.key === w || norm(x.text).startsWith(norm(w)) || norm(x.text).includes(norm(w)));
      if (hits.length !== 1) { res.push({ query: w, ok: false, matches: hits.map(x => x.text) }); continue; }
      await setTodo(p, s, hits[0].key, { done: !opts.undo, text: hits[0].text, v: l.v, from: 'agent' });
      res.push({ query: w, ok: true, key: hits[0].key, text: hits[0].text });
    }
    await syncOpen(p, s);
    const prog = todoProgress(list, readResponses(p, s).todos);
    if (opts.json) { process.stdout.write(JSON.stringify({ ok: res.every(x => x.ok), ticked: res, done: prog.done, total: prog.total }) + '\n'); return; }
    for (const x of res) process.stdout.write((x.ok ? `[${opts.undo ? ' ' : 'x'}] ${x.text}` : (x.matches.length ? t('“{q}” matches {n} items; be more specific.', { q: x.query, n: x.matches.length }) : t('No to-do matches “{q}”.', { q: x.query }))) + '\n');
    process.stdout.write(t('{done} of {total} done', prog) + '\n');
    if (res.some(x => !x.ok)) process.exitCode = 1;
    return;
  }
  const out = [];
  for (const m of pickItems(pos, opts)) {
    const l = latest(m); const list = versionTodos(m.project, m.slug, l); if (!list.length) continue;
    const st = readResponses(m.project, m.slug).todos; const p = todoProgress(list, st);
    if (!p.left && !opts.done) continue;
    out.push({ item: `${m.project}/${m.slug}`, title: m.title, url: baseUrl() + itemPath(m.project, m.slug), v: l.v, total: p.total, done: p.done, left: p.left,
      items: p.items.map(x => ({ key: x.key, text: x.text, done: x.done, ...(st[x.key] ? { at: st[x.key].at } : {}) })) });
  }
  if (opts.json) { process.stdout.write(JSON.stringify({ ok: true, todos: out }) + '\n'); return; }
  if (!out.length) { process.stdout.write(t('No open to-dos.') + '\n'); return; }
  for (const x of out) {
    process.stdout.write(`\n${x.item} · ${x.title} (${x.done}/${x.total})\n  ${x.url}\n`);
    for (const i of x.items) process.stdout.write(`  [${i.done ? 'x' : ' '}] ${i.text}${i.done && i.at ? `  · ${short(i.at)}` : ''}\n`);
  }
}
