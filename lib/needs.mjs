// 「需要你」的数据来源：等你答的提问、没处理的审批单、没做完的待办，再加首页上的设置卡。
// 首页的「等你处理」、标签页标题、主屏幕角标都从这里取数，数字永远一致。
// 静音项目和归档的条目不算（和 views.mjs 里原来的 waitingSection 一样）。
import { allPrompts, promptTitle, promptVisible } from './prompts.mjs';
import { itemPath } from './store.mjs';
import { readResponses } from './responses.mjs';
import { commentReviewFiles, commentReviewPath } from './comment-reviews.mjs';
import { setupCards } from './actions.mjs';
import { isLanRequest } from './lan.mjs';
import { readState, approvalState, todoState, navItems } from './views.mjs';

// NeedsItem：{ kind: 'prompt'|'approval'|'todo'|'setup'|'comment-review', id, project, title, at, href, left?, prompt?, m? }
export function needsYouItems(allItems, { project = null, includeSetup = true } = {}) {
  // 顺序：设置卡、终端里的提问（agent 正卡在那里等）、再按条目顺序排审批单和待办。
  // 设置卡（允许 Codex 钩子、开机启动）只能在这台电脑上做：局域网设备看不到，也不算进它的数
  const setup = [];
  if (includeSetup && !project && !isLanRequest()) {
    const sc = setupCards();
    if (sc.codexTrust) setup.push({ kind: 'setup', id: 'codex-trust', project: null, title: 'codex-trust', at: '', href: '/' });
    if (sc.boot) setup.push({ kind: 'setup', id: 'boot', project: null, title: 'boot', at: '', href: '/' });
  }
  const prompts = allPrompts().filter(p => p.status === 'pending' && promptVisible(p) && (!project || p.project === project)).reverse()
    .map(p => ({ kind: 'prompt', id: p.id, project: p.project, title: promptTitle(p), at: p.at, href: `/prompts/${p.id}`, prompt: p }));
  const rows = [], reviews = [];
  for (const m of allItems) {
    if (readState(m).archived) continue;
    const pending = new Map();
    for (const review of readResponses(m.project, m.slug).commentReviews) {
      if (review.status !== 'pending' || !commentReviewFiles(m, review)) continue;
      const v = review.targetVersion;
      pending.set(v, (pending.get(v) || 0) + 1);
    }
    for (const [v, left] of pending) {
      const ver = m.versions.find(version => version.v === v);
      const href = commentReviewPath(m.project, m.slug, v);
      reviews.push({ kind: 'comment-review', id: href, project: m.project, title: ver?.title || m.title, v, left, at: ver?.time || m.updated, href });
    }
    const href = itemPath(m.project, m.slug);
    if (approvalState(m) === 'pending') { rows.push({ kind: 'approval', id: `${m.project}/${m.slug}`, project: m.project, title: m.title, at: m.updated, href, m }); continue; }
    const st = todoState(m);
    if (st?.left) rows.push({ kind: 'todo', id: `${m.project}/${m.slug}`, project: m.project, title: m.title, at: m.updated, href, left: st.left, m });
  }
  return [...setup, ...prompts, ...reviews, ...rows];
}

export function needsYouCount(items = navItems()) { return needsYouItems(items).length; }
