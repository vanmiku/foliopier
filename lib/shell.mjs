// 外壳：左侧带字的图标栏、手机顶栏和底部标签栏（docs/design/round-2.md 第 4 节）。电脑上没有顶栏。
// 这里只收参数、不读数据源：项目、「需要你」的数字、会话列表、开关都由 views.mjs 的 layout() 传进来。
// 不 import views.mjs（views 会 import 这里）。图标都在 icon-set.mjs。
import { esc } from './render.mjs';
import { t } from './i18n.mjs';
import { BRAND_NAME } from './brand.mjs';
import { agentInfo } from './agents.mjs';
import { UI, destinationIcon } from './icon-set.mjs';

// 会话排序：在忙（含等你确认）在前，再按最近活动；结束了的不算「正在运行」
const BUSY = new Set(['busy', 'needs_input']);
export function sessionOrder(sessions = []) {
  return sessions.filter(s => s && s.id && s.state !== 'ended')
    .sort((a, b) => (BUSY.has(b.state) - BUSY.has(a.state)) || String(b.at || '').localeCompare(String(a.at || '')));
}

// 「运行中」：项目栏顶上的一组，只列在忙和等你确认的会话。按开始时间从早到晚排（相同时按 id），
// 新开的会话接在最后，已有会话的位置不会因为谁刚说了话而跳动。
const RUNNING = new Set(['busy', 'needs_input']);
const startOf = s => Date.parse(s.startedAt) || 0;
export function runningOrder(sessions = []) {
  return sessions.filter(s => s && s.id && RUNNING.has(s.state))
    .sort((a, b) => (startOf(a) - startOf(b)) || String(a.id).localeCompare(String(b.id)));
}
// sessions 里的每一项是 listSessions() 的记录；projectLabel 是 views.mjs 算好的项目显示名（没有就用 project）。
// max 是最多列几行，total 是「全部」链接里的会话总数。没有在跑的会话时只剩标题那一行
export function runningGroup(sessions = [], { max = 5, total = 0 } = {}) {
  const all = runningOrder(sessions);
  const busy = all.filter(s => s.state === 'busy').length;
  const row = s => {
    const waiting = s.state === 'needs_input';
    const proj = s.projectLabel ?? s.project ?? '';
    const title = s.title || s.id;
    return `<a class="fp-run-row ag-${esc(agentInfo(s.agent)?.known ? s.agent : 'other')}" href="/sessions/${encodeURIComponent(s.id)}" data-state="${esc(s.state)}"><span class="fp-run-title" title="${esc(title)}">${esc(title)}</span><span class="fp-run-meta">${proj ? `<span class="fp-run-proj" title="${esc(proj)}">${esc(proj)}</span>` : ''}<span class="fp-run-tail">${proj ? ' · ' : ''}<b class="fp-run-agent">${esc(agentInfo(s.agent)?.short || s.agent || '')}</b> · <i class="fp-dot fp-dot--${waiting ? 'signal' : 'busy'}" aria-hidden="true"></i>${waiting ? t('Needs you@@running') : t('Working')}</span></a>`;
  };
  return `<section class="fp-running" data-running data-busy="${busy}" data-n="${all.length}" aria-label="${t('Running agent sessions')}">
  <div class="fp-running-head"><h2 class="side-h" title="${t('Running agent sessions')}">${t('Running')}<span class="fp-running-n">${all.length}</span></h2>${total > 0 ? `<a class="fp-running-all" href="/sessions">${t('All {n}', { n: total })}${UI.right}</a>` : ''}</div>
  ${all.slice(0, max).map(row).join('\n  ')}
</section>`;
}

// 主导航的入口，图标栏和底部标签栏共用。会话功能关着时没有「会话」（第 5.12 节）
function destinations(sessionsOn) {
  return [
    ['arrivals', '/', t('Arrivals')],
    ['needs', '/needs', t('Needs you')],
    ...(sessionsOn ? [['sessions', '/sessions', t('Sessions')]] : []),
    ['projects', '#side', t('Projects')],
  ];
}
// 「需要你」的数字徽标：唯一醒目的数字；为 0 时留空，ds.css 的 .fp-badge:empty 把它藏起来。app.js 实时改这里
const needsBadge = n => `<b class="fp-badge" data-needs-badge>${n > 0 ? n : ''}</b>`;
const current = (id, now) => (id === now ? ' aria-current="page"' : '');
// 「项目」在电脑上收起和展开项目栏，在手机上打开整页的项目列表（app.js 接管点击；没有脚本时跳到 #side）
const projectAttrs = ' aria-controls="side"';

// 桌面左侧 64px 图标栏，每项图标下面带小字。从上到下：logo、到达、需要你、（会话）、项目，底部只有设置。
// 会话项里的 b.fp-busy-n 留给「在忙」的数字（空着就藏起来）；updateDot 为真时设置项右上角有一个中性色小点（有新版本或正在更新），正在更新时小点带 data-upd-running，app.js 据此在每一页跟着更新
export function iconRail({ current: now = '', needs = 0, busy = 0, sessionsOn = false, updateDot = false, updateRunning = false, logo = '' } = {}) {
  const extra = id => id === 'needs' ? needsBadge(needs)
    : id === 'sessions' ? `<b class="fp-busy-n" data-busy-n>${busy > 0 ? busy : ''}</b>`
    : id === 'settings' && updateDot ? `<i class="fp-update-dot"${updateRunning ? ' data-upd-running' : ''} aria-hidden="true"></i>` : '';
  const item = ([id, href, label]) => `<a class="fp-rail-item" data-nav="${id}" href="${href}"${current(id, now)}${id === 'projects' ? projectAttrs : ''}><span class="fp-rail-ico">${destinationIcon(id)}${extra(id)}</span><span class="fp-rail-label">${esc(label)}</span></a>`;
  return `<nav class="fp-rail" aria-label="${t('Main navigation')}">
  <a class="fp-rail-mark" href="/" aria-label="${t('FolioPier AI home')}" title="${BRAND_NAME}">${logo}</a>
  ${destinations(sessionsOn).map(item).join('\n  ')}
  <div class="fp-rail-foot">
    ${item(['settings', '/settings', t('Settings')])}
  </div>
</nav>`;
}

// 手机和平板（<1024px）的顶栏，电脑上不显示。back 是 { href, label }：有就在左边画「‹ label」，没有就画品牌；
// title 是居中的短标题（可空）；trail 是右侧按钮的 HTML（views.mjs 画好传进来）；back.attrs 是返回链接上的固定属性（项目页的 data-side-open）。
// 文档页的顶栏不是这个函数画的：itemPage 的工具栏同时是它的手机顶栏（class fp-phonebar），layout 里 phone: false
export function phoneBar({ back = null, title = '', trail = '', logo = '' } = {}) {
  const lead = back
    ? `<a class="fp-phonebar-back" href="${esc(back.href)}"${back.attrs ? " " + back.attrs : ""}>${UI.back}<span>${esc(back.label)}</span></a>`
    : `<a class="fp-phonebar-brand" href="/" aria-label="${t('FolioPier AI home')}">${logo}<span class="brand-name">${BRAND_NAME}</span></a>`;
  return `<header class="fp-phonebar">
  ${lead}
  ${title ? `<span class="fp-phonebar-title">${esc(title)}</span>` : '<span class="fp-phonebar-fill"></span>'}
  <span class="fp-phonebar-trail">${trail}</span>
</header>`;
}

// 手机和平板（<1024px）的底部标签栏：到达 / 需要你 /（会话）/ 项目。设置是手机顶栏右上角的齿轮。
// 在某个项目里时，「项目」标签显示这个项目的名字（tb-proj-name），点它打开整页的项目列表
export function tabBar({ current: now = '', needs = 0, sessionsOn = false, project = '' } = {}) {
  const tab = ([id, href, label]) => {
    const proj = id === 'projects';
    const text = proj && project ? `<span class="tb-proj-name">${esc(project)}</span>` : `<span class="tb-label">${esc(label)}</span>`;
    return `<a class="tb-item${proj ? ' tb-proj' : ''}" data-nav="${id}" href="${href}"${current(id, now)}${proj ? `${projectAttrs} aria-expanded="false" role="button"${project ? ` title="${esc(project)}"` : ''}` : ''}><span class="tb-ico">${destinationIcon(id)}${id === 'needs' ? needsBadge(needs) : ''}</span>${text}</a>`;
  };
  return `<nav class="fp-tabbar" aria-label="${t('Main navigation')}">
  ${destinations(sessionsOn).map(tab).join('\n  ')}
</nav>`;
}
