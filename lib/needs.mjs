// 「需要你」的数据来源：等你答的提问、没处理的审批单、没做完的待办，再加首页上的设置卡。
// 首页的「等你处理」、标签页标题、主屏幕角标都从这里取数，数字永远一致。
// 归档的条目不算；静音项目照样算（等你批的审批单和提问不会因为静音就不用处理）。
import { allPrompts, promptTitle, promptVisible } from './prompts.mjs';
import { itemPath, latest } from './store.mjs';
import { peekResponses } from './responses.mjs';
import { commentReviewFiles, commentReviewPath } from './comment-reviews.mjs';
import { setupCards } from './actions.mjs';
import { isLanRequest, isMachineAdminRequest } from './lan.mjs';
import { readState, approvalState, todoState, navItems } from './views.mjs';

// NeedsItem：{ kind: 'prompt'|'approval'|'todo'|'setup'|'comment-review', id, project, title, at, href, left?, prompt?, m?, agent? } (agent: the tool that asked or published; the rows show it next to the project)
export function needsYouItems(allItems, { project = null, includeSetup = true } = {}) {
  // 顺序：设置卡、终端里的提问（agent 正卡在那里等）、再按条目顺序排审批单和待办。
  // 设置卡（允许 Codex 钩子、开机启动）只能在这台电脑上做：局域网设备看不到，也不算进它的数
  const setup = [];
  if (includeSetup && !project && isMachineAdminRequest()) {
    const sc = setupCards();
    if (sc.codexTrust) setup.push({ kind: 'setup', id: 'codex-trust', project: null, title: 'codex-trust', at: '', href: '/' });
    if (sc.boot) setup.push({ kind: 'setup', id: 'boot', project: null, title: 'boot', at: '', href: '/' });
    for (const id of sc.tailscale || []) setup.push({ kind: 'setup', id, project: null, title: id, at: '', href: '/' });
  }
  const prompts = allPrompts().filter(p => p.status === 'pending' && promptVisible(p) && (!project || p.project === project)).reverse()
    .map(p => ({ kind: 'prompt', id: p.id, project: p.project, title: promptTitle(p), at: p.at, href: `/prompts/${p.id}`, prompt: p, agent: p.tool }));
  const rows = [], reviews = [];
  for (const m of allItems) {
    if (readState(m).archived) continue;
    const pending = new Map();
    for (const review of peekResponses(m.project, m.slug).commentReviews) {
      if (review.status !== 'pending' || !commentReviewFiles(m, review)) continue;
      const v = review.targetVersion;
      pending.set(v, (pending.get(v) || 0) + 1);
    }
    for (const [v, left] of pending) {
      const ver = m.versions.find(version => version.v === v);
      const href = commentReviewPath(m.project, m.slug, v);
      reviews.push({ kind: 'comment-review', id: href, project: m.project, slug: m.slug, title: ver?.title || m.title, v, left, at: ver?.time || m.updated, href, agent: ver?.agent || latest(m).agent });
    }
    const href = itemPath(m.project, m.slug);
    if (approvalState(m) === 'pending') { rows.push({ kind: 'approval', id: `${m.project}/${m.slug}`, project: m.project, title: m.title, at: m.updated, href, m, agent: latest(m).agent }); continue; }
    const st = todoState(m);
    if (st?.left) rows.push({ kind: 'todo', id: `${m.project}/${m.slug}`, project: m.project, title: m.title, at: m.updated, href, left: st.left, m, agent: latest(m).agent });
  }
  return [...setup, ...prompts, ...reviews, ...rows];
}

// ---------- 两组：Agent 在等你 / 你的待办（和搁置的）----------
// waiting：agent 卡在那里等你的事（提问、计划和权限确认、待答的审批单、待复核的批注）。图标栏的角标、标题里的数字只算这一组。
// todos：设置卡，加上 14 天以内的待办；shelved：超过 14 天没动的待办。待办是你自己的事，不催，所以不进角标。
export const SHELVE_DAYS = 14;
const WAITING_KINDS = new Set(['prompt', 'approval', 'comment-review']);

export function needsGroups(allItems, { project = null, includeSetup = true, now = Date.now() } = {}) {
  const all = needsYouItems(allItems, { project, includeSetup });
  const cutoff = now - SHELVE_DAYS * 86400000;
  const waiting = [], todos = [], shelved = [];
  for (const x of all) {
    if (WAITING_KINDS.has(x.kind)) waiting.push(x);
    else if (x.kind === 'todo' && Date.parse(x.at) < cutoff) shelved.push(x);
    else todos.push(x);
  }
  return { waiting, todos, shelved };
}

// 没搁置、没做完的待办有几份：/today 的副标题和每日摘要用，和首页「你的待办 N」同一个数（那里还算上设置卡）
export const openTodoLists = allItems => needsGroups(allItems, { includeSetup: false }).todos.length;

export function waitingCount(items = navItems()) { return needsGroups(items).waiting.length; }

// 项目里还在等用户的条目（待处理审批单、没勾完的待办、待确认的评论审阅），返回 "项目/slug" 的集合。
// 整项目归档会跳过它们，免得它们从「需要你」里消失。判定直接复用 needsYouItems，数字和「需要你」一致。
// 提问（prompt）不是条目，归档不影响它们，所以不在这里。
export function waitingItemIds(allItems, project) {
  const ids = new Set();
  for (const n of needsYouItems(allItems.filter(m => m.project === project), { project, includeSetup: false })) {
    if (n.kind === 'approval' || n.kind === 'todo') ids.add(n.id);
    else if (n.kind === 'comment-review') ids.add(`${n.project}/${n.slug}`);
  }
  return ids;
}
