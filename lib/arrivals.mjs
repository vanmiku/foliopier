// 到达时刻表、「需要你」横带、项目页标签（docs/design/unified-redesign.md 第 5.2、5.5、5.11 节）。
// 首页、/today、项目页、归档视图共用同一张时刻表。
// 读状态、置顶、类型、时间这些小工具在 views.mjs 里；views.mjs 也 import 这里。两边都只在函数被调用时才取对方的东西，
// 模块顶层不碰对方的导出，所以循环引用是安全的（和 needs.mjs 一样）。
import { esc } from './render.mjs';
import { t } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { itemPath, projectPath, latest } from './store.mjs';
import { promptTitle } from './prompts.mjs';
import { isLanRequest } from './lan.mjs';
import { needsYouItems } from './needs.mjs';
import { SHELL_ICON } from './shell.mjs';
import { BRAND_NAME } from './brand.mjs';
import {
  readState, dname, hm, ICON, idOf, isPinnedItem, catOf, typeLabel, searchText, agentFilterKey,
  tdPill, cmPill, shortDate, dayKey, dayLabel, promptHead, hostTag, todoState, layout, canAnswerInline, promptFormHtml,
} from './views.mjs';

// 本文件新增的图标，画法和 views.mjs 的 .ic 一样（24 格、描边 1.8）
const svg = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const BOARD_ICON = {
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>'),
  mailOpen: svg('<path d="M3 10 12 4.5 21 10v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="m3.5 10.5 8.5 5.5 8.5-5.5"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  right: svg('<path d="m9 6 6 6-6 6"/>'),
  ask: svg('<path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3.5 20.5l1.4-4.9A8.5 8.5 0 1 1 21 11.5z"/><path d="M10 9.5a2.2 2.2 0 1 1 3 2c-.6.3-1 .8-1 1.5v.3"/><path d="M12 16.2h.01"/>'),
  ok: svg('<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.6-4.9"/>'),
};

// ---------- 到达时刻表 ----------
// 五列：时间 | 项目 | 标题（后跟类型，下面一行灰色摘要）| 版本 | 来源。项目页省掉「项目」那一列。
// 每一行是 li.fp-board-row（带筛选要用的 data-*），里面一个链接占满整行，行尾是悬停才出现的三个操作按钮。
// 按钮不能放进链接里（链接里不能套可以点的东西），所以行本身不是 <a>，链接是 .fp-board-link。
// ≤640px 变成两层：时间和标题一行，「项目 · 版本 · 来源」一行（.fp-board-meta 只在手机上显示，桌面上那三列不显示它）。
function boardHead(showProject) {
  return `<div class="fp-board-head" aria-hidden="true"><span class="fp-col-time">${t('Time')}</span>${showProject ? `<span class="fp-col-proj">${t('Project')}</span>` : ''}<span class="fp-col-title">${t('Title')}</span><span class="fp-col-ver">${t('Version')}</span><span class="fp-col-source">${t('Source@@arrivals')}</span></div>`;
}

function rowActions(rs, pinned, id) {
  const pinText = pinned ? t('Unpin') : t('Pin');
  const readText = rs.unread ? t('Mark as read') : t('Mark as unread');
  const archText = rs.archived ? t('Unarchive') : t('Archive');
  return `<span class="fp-row-acts">
    <button type="button" class="fp-row-act pin-btn${pinned ? ' on' : ''}" data-row-act="pin" data-pin="item" data-id="${esc(id)}" aria-pressed="${pinned}" title="${pinText}" aria-label="${pinText}">${ICON.pin}</button>
    <button type="button" class="fp-row-act" data-row-act="read" data-state="${rs.unread ? 'unread' : 'read'}" title="${readText}" aria-label="${readText}">${rs.unread ? BOARD_ICON.mailOpen : BOARD_ICON.mail}</button>
    <button type="button" class="fp-row-act" data-row-act="archive" data-archived="${rs.archived ? 1 : 0}" title="${archText}" aria-label="${archText}">${SHELL_ICON.archive}</button>
  </span>`;
}

// flat：不按天分组的列表（置顶分组、有批注的），时间一栏写日期（今天的写时刻）
function boardRow(m, { showProject = true, more = false, flat = false } = {}) {
  const l = latest(m), rs = readState(m), pinned = isPinnedItem(m), id = idOf(m);
  const agent = agentInfo(l.agent);
  const source = agent ? esc(agent.name) : '';
  const proj = esc(dname(m.project));
  const ex = l.note || l.excerpt || '';
  const cls = ['fp-board-row', rs.unread ? 'is-unread' : 'is-read', pinned ? 'is-pinned' : '', more ? 'is-more' : ''].filter(Boolean).join(' ');
  const when = flat ? shortDate(m.updated) : hm(m.updated);
  const meta = [showProject ? `<span>${proj}</span>` : '', `<span>v${l.v}</span>`, source ? `<span>${source}</span>` : ''].filter(Boolean).join('<b>·</b>');
  return `<li class="${cls}" data-id="${esc(id)}" data-search="${esc(searchText(m))}" data-unread="${rs.unread ? 1 : 0}" data-agent="${esc(agentFilterKey(l.agent))}" data-cat="${catOf(m)}">
  <a class="fp-board-link" href="${esc(itemPath(m.project, m.slug))}">
    <span class="fp-col-time">${rs.unread ? `<i class="fp-dot fp-dot--signal" role="img" aria-label="${t('Unread')}"></i>` : ''}<time datetime="${esc(m.updated)}">${when}</time></span>
    ${showProject ? `<span class="fp-col-proj" title="${proj}">${proj}</span>` : ''}
    <span class="fp-col-title"><span class="fp-board-t"><b class="fp-board-name" title="${esc(m.title)}">${esc(m.title)}</b>${rs.updated ? `<span class="new-ver">${t('New version')}</span>` : ''}<span class="fp-board-type">${typeLabel(catOf(m), l.kind)}</span>${tdPill(m)}${cmPill(m)}</span>${ex ? `<span class="fp-board-ex">${esc(ex)}</span>` : ''}<span class="fp-board-meta">${meta}${hostTag(l.host) ? `<b>·</b>${hostTag(l.host)}` : ''}</span></span>
    <span class="fp-col-ver">v${l.v}</span>
    <span class="fp-col-source">${source ? `<span>${source}</span>` : ''}${hostTag(l.host)}</span>
  </a>
  ${rowActions(rs, pinned, id)}
</li>`;
}

// arrivalsBoard(items, { showProject, limitToday })：按天分组。今天只显示前 limitToday 条，后面是「显示今天更早到达的 N 份」
// （行还在页面上，只是收着，搜索和筛选时照样能找到）。todayHeading=false 时今天那组不写小标题（首页的大标题已经是「今天到达」）。
// flat=true 时不分组，也不画表头（置顶分组）。
export function arrivalsBoard(items, { showProject = true, limitToday = 12, todayHeading = true, flat = false } = {}) {
  const cls = `fp-board fp-arrivals${showProject ? '' : ' fp-arrivals--no-proj'}${flat ? ' fp-arrivals--flat' : ''}`;
  if (flat) return `<div class="${cls}"><ol class="fp-board-rows">${items.map(m => boardRow(m, { showProject, flat: true })).join('')}</ol></div>`;
  const today = dayKey(new Date().toISOString());
  const groups = new Map();
  for (const m of items) { const k = dayKey(m.updated); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const days = [...groups].map(([key, list]) => {
    const isToday = key === today;
    const limit = isToday ? limitToday : Infinity;
    const extra = Math.max(0, list.length - limit);
    const { name, sub } = dayLabel(key);
    const heading = isToday && !todayHeading ? '' : `<h2 class="fp-day-h"><span>${esc(name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</h2>`;
    const more = extra ? `<div class="fp-board-morebar"><button type="button" class="fp-board-more" aria-expanded="false">${BOARD_ICON.down}<span>${t('Show {n} earlier arrival today|Show {n} earlier arrivals today', { n: extra })}</span></button></div>` : '';
    return `<div class="fp-day" data-day="${key}"${extra ? ' data-collapsed' : ''}>${heading}<ol class="fp-board-rows">${list.map((m, i) => boardRow(m, { showProject, more: i >= limit })).join('')}</ol>${more}</div>`;
  }).join('');
  return `<div class="${cls}">${boardHead(showProject)}${days}</div>`;
}

// ---------- 「需要你」横带、/needs 页（第 5.2、5.3 节）----------
// 首页最多 3 项，标题右边是「全部 N 项」，去 /needs。一件都没有时只剩一行 .fp-needs-none；项目页传 hideEmpty，没有就整段不出现。
// 原地处理：选择题、计划确认（canAnswerInline 为真时）和待办，在条目里展开 .fp-needs-form 直接答、直接勾；
// 审批单、权限确认、局域网设备上的一切，只给「去处理」链接，进原页面。
// 每项 li.fp-needs-item[data-kind] 带 data-prompt-id / data-todo-id / data-approval-id / data-setup-id；能原地处理的带 data-inline
// 和展开按钮 [data-expand]。展开、勾选、键盘、答完移除都在 static/triage.js，提问表单的提交在 static/prompt-form.js。
const PROMPT_KIND = () => ({ question: t('Choice question'), plan: t('Plan approval'), permission: t('Permission') });
const NEEDS_KIND = () => ({ prompt: t('Questions@@needs'), approval: t('Approvals@@needs'), todo: t('To-dos@@needs'), 'comment-review': t('Comment reviews') });
const TODO_SHOWN = 8;
// 待办的一行文字是 Markdown 原文的第一行：去掉加粗、代码、链接这些记号，只留字
const plainMd = s => String(s ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '');
const formId = x => `nf-${String(x.id).replace(/[^\w-]/g, '_')}`;
const expandBtn = (fid, label, quiet) => `<button type="button" class="fp-needs-go${quiet ? ' fp-needs-go--quiet' : ''}" data-expand aria-expanded="false" aria-controls="${esc(fid)}"><span>${label}</span>${BOARD_ICON.down}</button>`;

function todoForm(x, fid) {
  const m = x.m, st = todoState(m);
  const items = st?.items || [];
  const shown = items.length <= TODO_SHOWN ? items : items.filter(i => !i.done).slice(0, TODO_SHOWN);
  const rest = items.length - shown.length;
  return `<div class="fp-needs-form fp-needs-todo" id="${esc(fid)}" data-v="${latest(m).v}" hidden><ul class="fp-todo-list">${shown.map(i => `<li><label class="fp-todo-row"><input type="checkbox" data-k="${esc(i.key)}"${i.done ? ' checked' : ''}><span>${esc(plainMd(i.text))}</span></label></li>`).join('')}</ul>${rest ? `<p class="fp-todo-rest"><span>${t('And {n} more', { n: rest })}</span><b>·</b><a href="${esc(x.href)}">${t('Open the list')}</a></p>` : ''}<p class="fp-needs-msg" data-pr-status role="status" aria-live="polite" hidden></p></div>`;
}

function needsRow(x, cls, { showProject, lan }) {
  const where = showProject && x.project ? `<span>${esc(dname(x.project))}</span><b>·</b>` : '';
  const txt = (title, small, href) => `<span class="fp-needs-txt">${href ? `<a class="fp-needs-title" href="${esc(href)}"><b title="${esc(title)}">${esc(title)}</b></a>` : `<b title="${esc(title)}">${esc(title)}</b>`}<small>${small}</small></span>`;
  if (x.kind === 'setup') {
    const trust = x.id === 'codex-trust';
    return `<li class="${cls}" data-kind="setup" data-setup-id="${esc(x.id)}"><div class="fp-needs-link">${trust ? ICON.chatgpt : ICON.power}${txt(trust ? t('Let Codex bring its questions to FolioPier AI') : t('Start FolioPier AI at boot'), esc(trust ? t('Codex asks you once to allow the FolioPier AI hooks') : t('So it comes back after a restart without anyone logging in')))}<button type="button" class="fp-needs-go" data-setup="${esc(x.id)}">${trust ? t('Allow') : t('Set up')}</button></div></li>`;
  }
  if (x.kind === 'prompt') {
    const p = x.prompt, href = `/prompts/${p.id}`, title = t('{head}: {title}', { head: promptHead(p), title: promptTitle(p) });
    const state = p.nativeDelivery?.state === 'queued' ? t('Answer queued') : p.nativeDelivery ? t('Awaiting confirmation') : '';
    const small = `${where}<time datetime="${esc(p.at)}">${shortDate(p.at)}</time><b>·</b><span>${esc(PROMPT_KIND()[p.kind] || '')}</span>${state ? `<b>·</b><span>${esc(state)}</span>` : ''}`;
    if (canAnswerInline(p, { lan })) {
      const fid = formId(x), { html, data } = promptFormHtml(p, { inline: true });
      return `<li class="${cls}" data-kind="prompt" data-prompt-id="${esc(p.id)}" data-prompt-kind="${esc(p.kind)}" data-inline><div class="fp-needs-link">${BOARD_ICON.ask}${txt(title, small, href)}${expandBtn(fid, p.kind === 'plan' ? t('Review plan') : t('Answer@@submit'))}</div><form class="fp-needs-form fp-needs-prompt" id="${esc(fid)}" data-pr="${esc(JSON.stringify(data))}" hidden>${html}</form></li>`;
    }
    return `<li class="${cls}" data-kind="prompt" data-prompt-id="${esc(p.id)}" data-prompt-kind="${esc(p.kind)}"><a class="fp-needs-link" href="${esc(href)}">${BOARD_ICON.ask}${txt(title, small)}<span class="fp-needs-go">${t('Open@@needs')}</span></a></li>`;
  }
  if (x.kind === 'comment-review') {
    const small = `${where}<time datetime="${esc(x.at)}">${shortDate(x.at)}</time><b>·</b><span>${t('{n} comment to review|{n} comments to review', { n: x.left })}</span>`;
    return `<li class="${cls}" data-kind="comment-review"><a class="fp-needs-link" href="${esc(x.href)}">${ICON.comment}${txt(x.title + ' · v' + x.v, small)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  }
  const m = x.m;
  const time = `<time datetime="${esc(m.updated)}">${shortDate(m.updated)}</time>`;
  if (x.kind === 'approval') return `<li class="${cls}" data-kind="approval" data-approval-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${ICON.stamp}${txt(m.title, `${where}${time}<b>·</b><span>${t('Approval form')}</span>`)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  const small = `${where}${time}<b>·</b><span>${t('{n} left', { n: x.left })}</span>`;
  if (lan) return `<li class="${cls}" data-kind="todo" data-todo-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${ICON.todo}${txt(m.title, small)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  const fid = formId(x);
  return `<li class="${cls}" data-kind="todo" data-todo-id="${esc(x.id)}" data-inline><div class="fp-needs-link">${ICON.todo}${txt(m.title, small, x.href)}${expandBtn(fid, t('Tick off'), true)}</div>${todoForm(x, fid)}</li>`;
}

// 快捷键提示：弱色，写在标题旁；触屏和窄屏上不显示（triage.js 也只在首页和 /needs 上响应）
const keyHints = () => `<p class="fp-keys" aria-label="${t('Keyboard shortcuts')}"><kbd>J</kbd><kbd>K</kbd><span>${t('Move@@keys')}</span><kbd>⏎</kbd><span>${t('Open@@keys')}</span><kbd>A</kbd><span>${t('Answer@@keys')}</span></p>`;

export function needsBand(allItems, { project = null, hideEmpty = false, keys = false } = {}) {
  const need = needsYouItems(allItems, { project });
  if (!need.length) {
    if (hideEmpty) return '';
    return `<section data-section="needs" class="fp-needs fp-needs--none" aria-label="${t('Needs you')}"><p class="fp-needs-none">${BOARD_ICON.ok}<span>${t('Nothing is waiting on you right now')}</span></p></section>`;
  }
  const n = need.length, opts = { showProject: !project, lan: isLanRequest() };
  const all = project ? `/needs?project=${encodeURIComponent(project)}` : '/needs';
  return `<section data-section="needs" class="fp-needs" aria-labelledby="fp-needs-h">
  <div class="fp-needs-head"><h2 class="fp-needs-h" id="fp-needs-h">${t('Needs you')}<em class="fp-needs-n">${n}</em></h2>${keys ? keyHints() : ''}<a class="fp-needs-all" href="${esc(all)}">${t('All {n} item|All {n} items', { n })}${BOARD_ICON.right}</a></div>
  <ol class="fp-needs-list">
${need.slice(0, 3).map(x => needsRow(x, 'fp-needs-item', opts)).join('\n')}
  </ol>
</section>`;
}

// /needs：所有等你处理的事排成一列，每项都能像首页横带那样原地处理；按类型（分段控件）和项目（原生下拉框）筛选
export function needsPage(allItems, { project = '', kind = '' } = {}) {
  const kinds = NEEDS_KIND();
  const k = kinds[kind] ? kind : '';
  const proj = String(project || '');
  // needsYouItems 只按项目筛提问；审批单和待办要先按项目筛好条目再交给它（和项目页一样）
  const scoped = needsYouItems(proj ? allItems.filter(m => m.project === proj) : allItems, { project: proj || null });
  const list = k ? scoped.filter(x => x.kind === k) : scoped;
  const projects = [...new Set(needsYouItems(allItems, { includeSetup: false }).map(x => x.project).filter(Boolean).concat(proj ? [proj] : []))]
    .sort((a, b) => dname(a).localeCompare(dname(b)));
  const href = (kk, pp) => { const q = new URLSearchParams(); if (pp) q.set('project', pp); if (kk) q.set('kind', kk); const s = q.toString(); return `/needs${s ? `?${s}` : ''}`; };
  const seg = [['', t('All')], ...Object.entries(kinds)].map(([id, label]) => `<a href="${esc(href(id, proj))}"${id === k ? ' aria-current="page"' : ''} data-kind="${id || 'all'}">${esc(label)}</a>`).join('');
  const select = `<form class="fp-needs-proj" method="get" action="/needs">${k ? `<input type="hidden" name="kind" value="${esc(k)}">` : ''}<select id="needs-project" name="project" class="fp-input" data-needs-project aria-label="${t('Project')}"><option value="">${t('All projects')}</option>${projects.map(x => `<option value="${esc(x)}"${x === proj ? ' selected' : ''}>${esc(dname(x))}</option>`).join('')}</select><noscript><button type="submit" class="fp-btn">${t('Show')}</button></noscript></form>`;
  const opts = { showProject: !proj, lan: isLanRequest() };
  const empty = scoped.length || k
    ? `<div class="fp-empty fp-empty--inline fp-needs-empty"><p>${t('Nothing of this kind is waiting.')}</p><p><a href="/needs">${t('Show everything')}</a></p></div>`
    : `<div class="fp-empty fp-needs-empty"><p class="fp-needs-none">${BOARD_ICON.ok}<span>${t('Nothing is waiting on you right now')}</span></p><p>${t('Questions from your agents, approval forms and to-dos that wait on you gather here. Agents add them when they need a decision or something only you can do.')}</p></div>`;
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${t('Needs you')}</h1>
    <p class="page-sub"><span>${t('{n} waiting|{n} waiting', { n: list.length })}</span></p>
  </div>
</header>
<section data-section="needs-all" class="fp-needs-page" aria-label="${t('Needs you')}">
  <div class="fp-needs-filters"><nav class="fp-seg" aria-label="${t('Filter by type')}">${seg}</nav>${select}${keyHints()}</div>
  ${list.length ? `<ol class="fp-needs-list fp-needs-list--page">
${list.map(x => needsRow(x, 'fp-needs-item', opts)).join('\n')}
  </ol>` : empty}
</section>`;
  return layout({ title: `${t('Needs you')} · ${BRAND_NAME}`, body, page: 'needs', nav: 'needs' });
}

// ---------- 项目页标签：产物 / 决策 / 交付包 / 模板 / 记录 ----------
// 前四个对应现有页面；「记录」是项目页的 ?tab=records（处理记录和提问记录）。局域网设备看不到交付包（和原来一样）
export function projectTabs(project, current = 'items') {
  const p = encodeURIComponent(project);
  const tabs = [
    ['items', projectPath(project), t('Items')],
    ['decisions', `/workflow/${p}/decisions`, t('Decisions')],
    ...(isLanRequest() ? [] : [['packages', `/workflow/${p}/packages`, t('Packages')]]),
    ['templates', `/workflow/${p}/templates`, t('Templates')],
    ['records', `${projectPath(project)}?tab=records`, t('Records')],
  ];
  return `<nav class="fp-tabs" aria-label="${t('Project sections')}">${tabs.map(([id, href, label]) => `<a href="${esc(href)}" data-tab="${id}"${id === current ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>`;
}
