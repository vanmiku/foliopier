// 外壳：左侧图标栏、顶带和泊位条、手机底部标签栏（docs/design/unified-redesign.md 第 5.1、5.12 节）。
// 这里只收参数、不读数据源：项目、「需要你」的数字、会话列表、开关都由 views.mjs 的 layout() 传进来。
// 不 import views.mjs（views 会 import 这里），图标在本文件里自己画，画法和 views.mjs 的 .ic 一样（24 格、描边 1.8）。
import { esc } from './render.mjs';
import { t } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { LOGO, BRAND_NAME } from './brand.mjs';

const svg = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const SHELL_ICON = {
  arrivals: svg('<path d="M21.5 12.5h-5.5l-1.8 2.8h-4.4L8 12.5H2.5"/><path d="M5.4 5.6 2.5 12.5v5.6a2 2 0 0 0 2 2h15a2 2 0 0 0 2-2v-5.6l-2.9-6.9a2 2 0 0 0-1.8-1.2H7.2a2 2 0 0 0-1.8 1.2z"/>'),
  needs: svg('<path d="M6 8.5a6 6 0 0 1 12 0c0 6.5 2.8 8.5 2.8 8.5H3.2S6 15 6 8.5"/><path d="M10.3 20.5a1.9 1.9 0 0 0 3.4 0"/>'),
  sessions: svg('<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="m7.5 9.5 2.5 2.5-2.5 2.5M12.5 15h4"/>'),
  projects: svg('<path d="M3 7a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  panel: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>'),
  archive: svg('<rect x="2.5" y="3.5" width="19" height="5" rx="1"/><path d="M4.5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8.5M10 12.5h4"/>'),
  back: svg('<path d="m15 18-6-6 6-6"/>'),
};

// 会话状态：在忙（琥珀）、等你确认（信号橙，这是「等你处理」）、空闲（海绿）、未知（灰）。文字和 sessionviews.mjs 的 stateLabel 同一套译文
const BUSY = new Set(['busy', 'needs_input']);
const DOT = { busy: 'busy', needs_input: 'signal', idle: 'idle' };
function stateText(state) {
  return state === 'busy' ? t('Working') : state === 'needs_input' ? t('Needs confirmation') : state === 'idle' ? t('Idle') : t('Status unknown');
}

// 泊位排序：在忙（含等你确认）在前，再按最近活动；结束了的不算「正在运行」
export function berthOrder(sessions = []) {
  return sessions.filter(s => s && s.id && s.state !== 'ended')
    .sort((a, b) => (BUSY.has(b.state) - BUSY.has(a.state)) || String(b.at || '').localeCompare(String(a.at || '')));
}

// 泊位条：最多 max 格；超出时末尾一格「+N」，点开是完整的会话页。canSend=false（局域网设备等）照常显示，只是不能发送
export function berthStrip(sessions = [], { max = 6, canSend = true } = {}) {
  const live = berthOrder(sessions);
  const shown = live.slice(0, max), more = live.length - shown.length;
  const viewOnly = canSend ? '' : ` · ${t('View only on this device')}`;
  const berth = s => {
    // 格子很窄：第二行用工具的短名（Claude / Codex），完整名字在悬停提示里
    const info = agentInfo(s.agent), agent = info?.short || s.agent || t('Agent'), full = info?.name || agent;
    const state = stateText(s.state);
    const tip = [s.title, s.project, `${full} · ${state}`].filter(Boolean).join(' · ') + viewOnly;
    return `<li><a class="fp-berth" href="/sessions/${encodeURIComponent(s.id)}" data-state="${esc(s.state || '')}" title="${esc(tip)}"><i class="fp-dot fp-dot--${DOT[s.state] || 'muted'}" aria-hidden="true"></i><span class="fp-berth-txt"><b>${esc(s.title || s.id)}</b><small>${esc(agent)} · <span class="fp-berth-st">${esc(state)}</span></small></span></a></li>`;
  };
  return `<div class="fp-berths" data-can-send="${canSend ? 1 : 0}" data-more="${more}">
    <a class="fp-berths-label" href="/sessions" title="${esc(t('Running agent sessions'))}">${t('Berths')}</a>
    ${shown.length ? `<ul class="fp-berth-list" aria-label="${esc(t('Running agent sessions'))}">${shown.map(berth).join('')}</ul>` : `<span class="fp-berths-none">${t('No agent sessions are running')}</span>`}
    <a class="fp-berth-more" href="/sessions" title="${esc(t('All sessions'))}"${more > 0 ? '' : ' hidden'}>+${more}</a>
  </div>`;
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
// 「项目」在电脑上展开、聚焦项目栏，在手机上打开整页的项目列表（app.js 接管点击；没有脚本时跳到 #side）
const projectAttrs = ' aria-controls="side"';

// 桌面左侧 64px 图标栏。foot 是底部的更新小点、语言、外观（views.mjs 画好传进来），设置固定在最下面
export function iconRail({ current: now = '', needs = 0, sessionsOn = false, foot = '' } = {}) {
  const item = ([id, href, label]) => `<a class="fp-rail-item" data-nav="${id}" href="${href}"${current(id, now)}${id === 'projects' ? projectAttrs : ''}><span class="fp-rail-ico">${SHELL_ICON[id]}${id === 'needs' ? needsBadge(needs) : ''}</span><span class="fp-rail-label">${esc(label)}</span></a>`;
  return `<nav class="fp-rail" aria-label="${t('Main navigation')}">
  <a class="fp-rail-mark" href="/" aria-label="${t('FolioPier AI home')}" title="${BRAND_NAME}">${LOGO}</a>
  ${destinations(sessionsOn).map(item).join('\n  ')}
  <div class="fp-rail-foot">
    ${foot}
    ${item(['settings', '/settings', t('Settings')])}
  </div>
</nav>`;
}

// 顶带：泊位条（会话功能开着时）和全局搜索（⌘K）。lead / crumbs / trail 是 views.mjs 画好的展开按钮、品牌、面包屑和手机上的更新按钮。
// 手机上它是一条浅色的顶栏：只留品牌或返回、面包屑和更新按钮，泊位放进「会话」标签。
// searchField：这一页有可筛选的列表（首页），搜索就是真的输入框 #q（整个工作台只有这一个 #q），手机上也常显；
// 别的页面上是去首页搜索的链接（⌘K 也去那里）
export function topBand({ sessions = [], sessionsOn = false, canSend = false, crumbs = '', lead = '', trail = '', searchField = false } = {}) {
  const label = t('Search titles, projects, summaries');
  const search = searchField
    ? `<label class="fp-band-search fp-band-search--field">${SHELL_ICON.search}<input id="q" type="search" placeholder="${label}" aria-label="${label}" aria-keyshortcuts="Meta+K Control+K /" autocomplete="off" enterkeyhint="search"><kbd>⌘K</kbd></label>`
    : `<a class="fp-band-search" href="/#q" data-search-open aria-keyshortcuts="Meta+K Control+K">${SHELL_ICON.search}<span class="fp-band-search-text">${label}</span><kbd>⌘K</kbd></a>`;
  return `<header class="fp-band">
    ${lead}
    ${crumbs}
    ${sessionsOn ? berthStrip(sessions, { canSend }) : '<span class="fp-band-fill"></span>'}
    ${search}
    ${trail}
  </header>`;
}

// 手机和平板（<1024px）的底部标签栏：到达 / 需要你 /（会话）/ 项目。设置在「项目」列表的右上角。
// 在某个项目里时，「项目」标签显示这个项目的名字（tb-proj-name），点它打开整页的项目列表
export function tabBar({ current: now = '', needs = 0, sessionsOn = false, project = '' } = {}) {
  const tab = ([id, href, label]) => {
    const proj = id === 'projects';
    const text = proj && project ? `<span class="tb-proj-name">${esc(project)}</span>` : `<span class="tb-label">${esc(label)}</span>`;
    return `<a class="tb-item${proj ? ' tb-proj' : ''}" data-nav="${id}" href="${href}"${current(id, now)}${proj ? `${projectAttrs} aria-expanded="false" role="button"${project ? ` title="${esc(project)}"` : ''}` : ''}><span class="tb-ico">${SHELL_ICON[id]}${id === 'needs' ? needsBadge(needs) : ''}</span>${text}</a>`;
  };
  return `<nav class="fp-tabbar" aria-label="${t('Main navigation')}">
  ${destinations(sessionsOn).map(tab).join('\n  ')}
</nav>`;
}
