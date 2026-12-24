// 「全部 / 未读 / 已处理」三档（第二轮改版第 5.1、5.4、6 节）：首页和项目页共用。
// parseView 读 ?view= 和 ?kind=；viewCounts 是三个数字（口径见规范第 6 节）；doneEntries 收集「已处理」里的东西；
// viewSwitch 和 doneList 出 HTML。三档都是普通链接，没有脚本也能用；static/listview.js 把点击改成原地换掉 #fp-view。
// 和 arrivals.mjs 一样：views.mjs 也 import 这里，两边都只在函数被调用时才取对方的东西，模块顶层不碰对方的导出。
import { esc } from './render.mjs';
import { t } from './i18n.mjs';
import { itemPath, latest } from './store.mjs';
import { agentInfo } from './agents.mjs';
import { allPrompts, promptTitle, promptVisible } from './prompts.mjs';
import { approvalStatus } from './waiting.mjs';
import { readWorkflow } from './workflow-state.mjs';
import { commentReviewPath } from './comment-reviews.mjs';
import { projectChip } from './projcolor.mjs';
import { UI } from './icon-set.mjs';
import {
  isAction, splitArchived, readState, unreadCount, responsesOf, todoState, apLabel, monthDay, dname, promptVerdict,
} from './views.mjs';

export const VIEWS = ['all', 'unread', 'done'];
// 「已处理」里的类型：审批单、待办、提问、决策，加上批注复核（裁定 R5：确认过、退回过的复核也是你处理过的事）
export const DONE_KINDS = ['approval', 'todo', 'prompt', 'decision', 'review'];
const DONE_CAP = 300;

export function parseView(params) {
  const view = VIEWS.includes(params?.get?.('view')) ? params.get('view') : 'all';
  const kind = view === 'done' && DONE_KINDS.includes(params?.get?.('kind')) ? params.get('kind') : '';
  return { view, kind };
}

const toolName = id => agentInfo(id)?.name || t('A tool');
const promptLabel = p => ({ answered: t('Answered here'), terminal: t('Answered in {tool}', { tool: toolName(p.tool) }), released: t('Sent back to {tool}', { tool: toolName(p.tool) }), cancelled: t('Cancelled') })[p.status] || p.status;
const reviewLabel = status => (status === 'confirmed' ? t('Confirmed') : t('Returned for changes'));

// DoneEntry: { kind, id, project, title, at, href, state, label, answer? }
//   answer 是提问的答案（选了什么、批准还是拒绝），写在第二行
//   state 是胶囊的后缀：审批单取 approvalStatus 的状态，提问取 p.status，决策 decided，复核 confirmed / returned
export function doneEntries(allItems, { project = null, kind = '' } = {}) {
  const want = k => !kind || kind === k;
  const out = [];
  const scoped = project ? allItems.filter(m => m.project === project) : allItems;
  if (want('approval') || want('todo') || want('review')) {
    for (const m of scoped) {
      if (readState(m).archived) continue;
      const href = itemPath(m.project, m.slug), id = `${m.project}/${m.slug}`;
      if (isAction(m)) {
        const ap = approvalStatus(m, responsesOf(m));
        if (ap) {
          if (want('approval') && ap.state !== 'pending') out.push({ kind: 'approval', id, project: m.project, title: m.title, at: ap.at || m.updated, href, state: ap.state, label: apLabel(ap.state) });
          continue;
        }
        const td = todoState(m);
        if (want('todo') && td && !td.left) out.push({ kind: 'todo', id, project: m.project, title: m.title, at: m.updated, href, state: 'all-done', label: t('All done') });
      }
      if (want('review')) {
        for (const r of responsesOf(m).commentReviews || []) {
          if (r.status !== 'confirmed' && r.status !== 'changes-requested') continue;
          const ver = m.versions?.find(x => x.v === r.targetVersion);
          out.push({ kind: 'review', id: `${id}#${r.id}`, project: m.project, title: `${ver?.title || m.title} · v${r.targetVersion}`, at: r.endedAt || r.requestedAt || m.updated,
            href: commentReviewPath(m.project, m.slug, r.targetVersion), state: r.status === 'confirmed' ? 'confirmed' : 'returned', label: reviewLabel(r.status) });
        }
      }
    }
  }
  if (want('prompt')) {
    for (const p of allPrompts()) {
      if (p.status === 'pending' || !promptVisible(p) || (project && p.project !== project)) continue;
      out.push({ kind: 'prompt', id: p.id, project: p.project, title: promptTitle(p), at: p.at, href: `/prompts/${p.id}`, state: p.status, label: promptLabel(p), answer: promptVerdict(p) });
    }
  }
  if (want('decision')) {
    const projects = project ? [project] : [...new Set(allItems.map(m => m.project))];
    for (const name of projects) {
      let decisions = [];
      try { decisions = readWorkflow(name).decisions || []; } catch { continue; }
      for (const d of decisions) {
        if (d.state !== 'current') continue; // 撤回的、被取代的不算「已定」
        out.push({ kind: 'decision', id: d.id, project: name, title: d.title, at: d.confirmedAt, href: `/workflow/${encodeURIComponent(name)}/decisions?id=${encodeURIComponent(d.id)}`, state: 'decided', label: t('Decided') });
      }
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// 三个数字。全部 = 这个范围里没归档的条目（审批单和待办不进时间线，在「需要你」和「已处理」里，所以也不算在这里，和列表里看到的行数一致）；
// 未读 = 其中没读过的；已处理 = doneEntries 的条数
export function viewCounts(allItems, { project = null } = {}) {
  const scoped = project ? allItems.filter(m => m.project === project) : allItems;
  const { shown } = splitArchived(scoped, false);
  return { all: shown.length, unread: unreadCount(shown), done: doneEntries(allItems, { project }).length };
}

const href = (base, query) => { const q = new URLSearchParams(query).toString(); return `${base}${q ? `?${q}` : ''}`; };

export function viewSwitch({ base, view, counts }) {
  const tabs = [['all', t('All@@view')], ['unread', t('Unread')], ['done', t('Done@@view')]];
  return `<nav class="fp-seg fp-view-seg" data-view-switch aria-label="${t('Show')}">${tabs.map(([id, label]) =>
    `<a href="${esc(href(base, id === 'all' ? {} : { view: id }))}" data-view="${id}"${id === view ? ' aria-current="page"' : ''}>${label} <em>${counts[id]}</em></a>`).join('')}</nav>`;
}

const KIND_ICON = () => ({ approval: UI.stamp, todo: UI.todo, prompt: UI.ask, decision: UI.ok, review: UI.comment });
const KIND_LABEL = () => ({ '': t('All'), approval: t('Approvals@@done'), todo: t('To-dos@@done'), prompt: t('Questions@@done'), decision: t('Decisions@@done'), review: t('Reviews@@done') });

export function doneList(entries, { kind = '', base, showProject = false } = {}) {
  if (!entries.length && !kind) return `<div class="fp-empty fp-empty--inline" data-empty="done"><p>${t('Answered approval forms, finished to-dos and questions from your AI tools are kept here.')}</p></div>`;
  const nav = `<nav class="fp-done-kinds" aria-label="${t('Filter by type')}">${Object.entries(KIND_LABEL()).map(([k, label]) =>
    `<a href="${esc(href(base, k ? { view: 'done', kind: k } : { view: 'done' }))}" data-done-kind="${k}"${k === kind ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const shown = entries.slice(0, DONE_CAP);
  const icons = KIND_ICON();
  // 第一行是题目或标题（最多两行），第二行是状态、答案、项目和日期
  const row = e => {
    const pill = e.kind === 'prompt' ? `<span class="ap-pill pr-pill pr-${esc(e.state)}">${esc(e.label)}</span>`
      : e.kind === 'todo' ? `<span class="td-pill td-all">${esc(e.label)}</span>`
        : `<span class="ap-pill ap-${esc(e.state)}">${esc(e.label)}</span>`;
    const answer = e.answer ? `<span class="rec-answer" title="${esc(e.answer)}">${esc(e.answer)}</span>` : '';
    const proj = showProject && e.project ? `<span class="rec-proj" title="${esc(dname(e.project))}">${projectChip(e.project)}<span>${esc(dname(e.project))}</span></span>` : '';
    return `<a class="rec-row" href="${esc(e.href)}" data-kind="${e.kind}">${icons[e.kind]}<span class="rec-main"><span class="rec-t">${esc(e.title)}</span><span class="rec-meta">${pill}${answer}${proj}<time datetime="${esc(e.at)}">${monthDay(e.at)}</time></span></span></a>`;
  };
  return `${nav}
${shown.length ? `<div class="rec-rows">${shown.map(row).join('')}</div>` : `<div class="fp-empty fp-empty--inline" data-empty="kind"><p>${t('Nothing of this kind yet.')}</p></div>`}
${entries.length > shown.length ? `<p class="more">${t('Showing the newest {n}.', { n: shown.length })}</p>` : ''}`;
}
