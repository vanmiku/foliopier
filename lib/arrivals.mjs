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
import {
  readState, dname, hm, ICON, idOf, isPinnedItem, catOf, typeLabel, searchText, agentFilterKey,
  tdPill, cmPill, shortDate, dayKey, dayLabel, promptHead, hostTag,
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

// ---------- 「需要你」横带 ----------
// 首页最多 3 项，标题右边是「全部 N 项」，去 /needs。这里只放链接，原地作答是下一步（Task 6）。
// 超过 3 项时，其余的收在横带底部的 #waiting-more 里（记住开合，app.js bindWaiting），列表行是 .fp-needs-extra。
// 一件都没有时只剩一行 .fp-needs-none；项目页传 hideEmpty，没有就整段不出现。
const PROMPT_KIND = () => ({ question: t('Choice question'), plan: t('Plan approval'), permission: t('Permission') });
function needsRow(x, cls, { showProject }) {
  const where = showProject && x.project ? `<span>${esc(dname(x.project))}</span><b>·</b>` : '';
  const txt = (title, small) => `<span class="fp-needs-txt"><b title="${esc(title)}">${esc(title)}</b><small>${small}</small></span>`;
  if (x.kind === 'setup') {
    const trust = x.id === 'codex-trust';
    return `<li class="${cls}" data-kind="setup" data-setup-id="${esc(x.id)}"><div class="fp-needs-link">${trust ? ICON.chatgpt : ICON.power}${txt(trust ? t('Let Codex bring its questions to FolioPier AI') : t('Start FolioPier AI at boot'), esc(trust ? t('Codex asks you once to allow the FolioPier AI hooks') : t('So it comes back after a restart without anyone logging in')))}<button type="button" class="fp-needs-go" data-setup="${esc(x.id)}">${trust ? t('Allow') : t('Set up')}</button></div></li>`;
  }
  if (x.kind === 'prompt') {
    const p = x.prompt;
    return `<li class="${cls}" data-kind="prompt" data-prompt-id="${esc(p.id)}"><a class="fp-needs-link" href="/prompts/${esc(p.id)}">${BOARD_ICON.ask}${txt(`${promptHead(p)}：${promptTitle(p)}`, `${where}<time datetime="${esc(p.at)}">${shortDate(p.at)}</time><b>·</b><span>${esc(PROMPT_KIND()[p.kind] || '')}</span>`)}<span class="fp-needs-go">${t('Answer')}</span></a></li>`;
  }
  const m = x.m;
  const time = `<time datetime="${esc(m.updated)}">${shortDate(m.updated)}</time>`;
  if (x.kind === 'approval') return `<li class="${cls}" data-kind="approval" data-approval-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${ICON.stamp}${txt(m.title, `${where}${time}<b>·</b><span>${t('Approval form')}</span>`)}<span class="fp-needs-go fp-needs-go--quiet">${t('Review')}</span></a></li>`;
  return `<li class="${cls}" data-kind="todo" data-todo-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${ICON.todo}${txt(m.title, `${where}${time}<b>·</b><span>${t('{n} left', { n: x.left })}</span>`)}</a></li>`;
}

export function needsBand(allItems, { project = null, hideEmpty = false } = {}) {
  const need = needsYouItems(allItems, { project });
  if (!need.length) {
    if (hideEmpty) return '';
    return `<section data-section="needs" class="fp-needs fp-needs--none" aria-label="${t('Needs you')}"><p class="fp-needs-none">${BOARD_ICON.ok}<span>${t('Nothing is waiting on you right now')}</span></p></section>`;
  }
  const n = need.length, opts = { showProject: !project };
  const all = project ? `/needs?project=${encodeURIComponent(project)}` : '/needs';
  const top = need.slice(0, 3), rest = need.slice(3);
  return `<section data-section="needs" class="fp-needs" aria-labelledby="fp-needs-h">
  <div class="fp-needs-head"><h2 class="fp-needs-h" id="fp-needs-h">${t('Needs you')}<em class="fp-needs-n">${n}</em></h2><a class="fp-needs-all" href="${esc(all)}">${t('All {n} item|All {n} items', { n })}${BOARD_ICON.right}</a></div>
  <ol class="fp-needs-list">
${top.map(x => needsRow(x, 'fp-needs-item', opts)).join('\n')}
  </ol>${rest.length ? `
  <details class="fp-needs-more" id="waiting-more"><summary><span class="when-closed">${t('Show {n} more waiting item|Show {n} more waiting items', { n: rest.length })}</span><span class="when-open">${t('Show fewer')}</span></summary><ol class="fp-needs-list">
${rest.map(x => needsRow(x, 'fp-needs-extra', opts)).join('\n')}
  </ol></details>` : ''}
</section>`;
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
