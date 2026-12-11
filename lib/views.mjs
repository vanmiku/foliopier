import { notificationRules } from './notification-rules.mjs';
import { BRAND_NAME, LOGO, THEME_COLOR } from './brand.mjs';
import { articleSidebar, docLeftPane, docBar, docSheets } from './articleviews.mjs';
import { sharingButton, sharingItemPanel, sharingSettingsSection, shareDefaultsSettings } from './share-owner-views.mjs';
// 页面模板
import os from 'node:os';
import crypto from 'node:crypto';
import { esc, fmtSize, markdownHtml } from './render.mjs';
import { kindOf, VIEWABLE, OFFICE_CONVERT } from './kinds.mjs';
import { itemPath, projectPath, rawPath, latest, publicationKey, readConfig, accessMode, localUrl, baseUrl, contentPort, httpsContentPort } from './store.mjs';
import { t, lang, htmlLang, locale, kindLabel } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { CATEGORY_LABEL } from './categories.mjs';
import { latestApproval, openComments } from './responses.mjs';
import { commentReviewPath } from './comment-reviews.mjs';
import { submitLabel } from './approval.mjs';
import { todoProgress } from './todo.mjs';
import { approvalStatus } from './waiting.mjs';
import { allPrompts, promptTitle, nativeFailureMessage, promptVisible, cliPromptDelay } from './prompts.mjs';
import { isMuted, isArchived, autoArchiveDays } from './quiet.mjs';
import { publicChannel } from './notify.mjs';
import { pushGuide, webpushGuide } from './pushguide.mjs';
import { status as updateStatus } from './update.mjs';
import { needsYouCount } from './needs.mjs';
import { arrivalsBoard, needsBand, projectTabs } from './arrivals.mjs';
import { iconRail, topBand, tabBar, berthStrip, SHELL_ICON } from './shell.mjs';
import { isLanRequest, instanceId } from './lan.mjs';

const CFG = readConfig();

// CSV raw links can be opened on the isolated content origin as well. Keep
// this preview self-contained: escaped table content, no scripts or API calls.
export function tableFilePage(name, html, raw) {
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(name)} · ${BRAND_NAME}</title><style>
html{color-scheme:light dark}body{margin:0;padding:20px;font:16px/1.5 system-ui,sans-serif;color:CanvasText;background:Canvas}header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:16px}h1{font-size:23px;margin:0;overflow-wrap:anywhere}a{color:LinkText}header a{min-height:34px;display:inline-flex;align-items:center}.table-info{font-size:13.5px}.table-wrap{overflow:auto;max-height:78vh;border:1px solid GrayText;border-radius:8px}table{border-collapse:collapse;min-width:100%;font-size:13.5px}th,td{padding:10px 14px;border-bottom:1px solid GrayText;text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}th{position:sticky;top:0;background:Canvas;font-weight:600;white-space:nowrap}td.num{text-align:right;font-variant-numeric:tabular-nums}.trunc{font-size:13.5px}.trunc a{margin-left:8px}
</style></head><body><header><h1>${esc(name)}</h1><a href="${esc(raw)}?dl=1" download>${t('Download the full file')}</a></header><main>${html}</main></body></html>`;
}
// 这台机器自己的名字：别的机器传来的条目才标出机器名
const THIS_HOST = new Set([os.hostname(), CFG.machine].filter(Boolean));
export const hostTag = h => (h && !THIS_HOST.has(h) ? `<span class="host-tag" title="${esc(t('Published from {host}', { host: h }))}">${ICON.server}${esc(h)}</span>` : '');

// ---------- 数据源（由服务端注入）----------
let NAV = () => [];                 // 全部条目
let READ = () => ({});              // 已读：{ "项目/slug": { v } }
let NAMES = () => ({});             // 项目显示名：{ 项目: { name } }
let PINS = () => ({ items: {}, projects: {} });
let RESP = () => ({ approvals: [], comments: [] });  // 条目的审批答复和批注
export function setResponsesSource(fn) { RESP = fn; }
let TODOS = () => [];                // 条目最新版本里的待办（todo.mjs 的 versionTodos）
export function setTodosSource(fn) { TODOS = fn; }
export function setNavSource(fn) { NAV = fn; }
export const navItems = () => NAV();
export function setReadSource(fn) { READ = fn; }
export function setNamesSource(fn) { NAMES = fn; }
export function setPinsSource(fn) { PINS = fn; }
let SESSIONS = () => [];             // 正在运行的终端会话（server.mjs 传入 listSessions），给顶带的泊位条用
export function setSessionsSource(fn) { SESSIONS = fn; }

let BUILD = '1';
export function setBuild(b) { BUILD = b; }
export const buildStamp = () => BUILD;

export function dname(project) { return NAMES()[project]?.name || project; }
export const idOf = m => `${m.project}/${m.slug}`;

// 静音项目里的条目不算未读；归档的也不算
// 审批单、待办（类型）不进时间线、不算未读、不自动归档：它们在最上面的「等你处理」里，结束了进「处理记录」
const isAction = m => ['approval', 'todo'].includes(latest(m).category || m.category);
export function readState(m, map = READ()) {
  const e = map[idOf(m)]; const l = latest(m);
  const v = l.v;
  // 读过的版本被删掉、又用同一个版本号重发：按没读过算（读的时间早于这一版的发布时间）
  const seen = e?.v === v && e.at && l.time && e.at < l.time ? v - 1 : e?.v || 0;
  const action = isAction(m);
  const raw = seen < v && !action;
  const archived = isArchived(m, raw);
  const quiet = archived || isMuted(m.project);
  return { unread: raw && !quiet, seen, updated: !quiet && !action && seen > 0 && seen < v, archived, muted: isMuted(m.project) };
}
export function unreadCount(items, map = READ()) { let n = 0; for (const m of items) if (readState(m, map).unread) n++; return n; }
// 列表默认不显示归档的；?archived=1 只看归档的
function splitArchived(items, showArchived) {
  const map = READ(); const live = [], arch = [];
  for (const m of items) if (!isAction(m)) (readState(m, map).archived ? arch : live).push(m);
  return { shown: showArchived ? arch : live, archivedCount: arch.length };
}
function archivedNote(n, showArchived, base) {
  if (showArchived) return `<p class="arch-note"><a href="${esc(base)}">${t('Back to the list')}</a></p>`;
  if (!n) return '';
  const days = autoArchiveDays();
  return `<p class="arch-note">${t('{n} archived item|{n} archived items', { n })}${days ? ` · ${t('unread items older than {d} days are archived automatically', { d: days })}` : ''} · <a href="${esc(base)}?archived=1">${t('Show')}</a></p>`;
}
export const isPinnedItem = m => Boolean(PINS().items[idOf(m)]);
const isPinnedProject = p => Boolean(PINS().projects[p]);

// ---------- 图标 ----------
const svg = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const PIN_D = '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>';
export const ICON = {
  pin: svg(PIN_D, 'pin'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  filter: svg('<path d="M4 6h16M7 12h10M10 18h4"/>'),
  dots: svg('<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>'),
  menu: svg('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  all: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
  ext: svg('<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  down: svg('<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>'),
  dot: svg('<circle cx="12" cy="12" r="4"/>'),
  panel: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>'),
  expand: svg('<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  up: svg('<path d="m7 14 5-5 5 5"/>'),
  inbox: svg('<path d="M4 13h4l1.5 2.5h5L16 13h4"/><path d="M5.5 5h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/>'),
  doc: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.5 12h2M19.5 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 'i-light'),
  moon: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>', 'i-dark'),
  auto: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>', 'i-auto'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 'i-check'),
  upd: svg('<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4.5h-4.5"/>', 'i-upd'),
  image: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/>'),
  globe: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5z"/>'),
  table: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 15h18M9.5 9.5V20"/>'),
  slides: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>'),
  play: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m10 9 5 3-5 3z"/>'),
  code: svg('<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>'),
  comment: svg('<path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17.5h-1A1.5 1.5 0 0 1 3 16V7a1.5 1.5 0 0 1 1.5-1.5z"/>', 'i-comment'),
  stamp: svg('<path d="M9 4h6l-1 6h3.5a1.5 1.5 0 0 1 1.5 1.5V14H5v-2.5A1.5 1.5 0 0 1 6.5 10H10z"/><path d="M5 17h14M7 20h10"/>', 'i-stamp'),
  todo: svg('<rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/>', 'i-todo'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68 1.65 1.65 0 0 0 10 3.17V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 'i-gear'),
  inbox2: svg('<path d="M4 13.5 6.5 5h11l2.5 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z"/><path d="M4 13.5h4.5l1.2 2h4.6l1.2-2H20"/>', 'i-inbox2'),
  spark: svg('<path d="M12 3.5v17M3.5 12h17M6 6l12 12M18 6 6 18"/>', 'i-spark'),
  term: svg('<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15h4"/>', 'i-term'),
  power: svg('<path d="M12 3.5v7.5"/><path d="M7 6.2a7.5 7.5 0 1 0 10 0"/>', 'i-power'),
  chatgpt: svg('<path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>', 'i-chatgpt'),
  bot: svg('<rect x="4.5" y="8" width="15" height="11" rx="3"/><path d="M12 4.5V8M9.5 13.2v.6M14.5 13.2v.6"/>', 'i-bot'),
  printer: svg('<path d="M7 9V4h10v5"/><rect x="3.5" y="9" width="17" height="8" rx="2"/><path d="M7 14h10v6H7z"/>'),
  server: svg('<rect x="4" y="4" width="16" height="7" rx="1.5"/><rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M8 7.5h.01M8 16.5h.01"/>', 'i-server'),
  devices: svg('<rect x="2.5" y="5" width="13" height="9.5" rx="1.8"/><path d="M1.5 17.5h15"/><rect x="16.5" y="9" width="6" height="11" rx="1.6"/>'),
  // 文档页工具栏：标为未读、归档、分享、收起右栏、验收清单、交接卡
  mail: svg('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m3.5 7.5 8.5 6 8.5-6"/>', 'i-mail'),
  archive: svg('<rect x="2.5" y="3.5" width="19" height="5" rx="1"/><path d="M4.5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8.5M10 12.5h4"/>', 'i-archive'),
  share: svg('<path d="M12 14.5V3.5"/><path d="m7.5 8 4.5-4.5L16.5 8"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/>', 'i-share'),
  panelRight: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>', 'i-panel-right'),
  checklist: svg('<path d="m4 7 1.8 1.8L9 5.5M4 15l1.8 1.8L9 13.5"/><path d="M12.5 7.5H20M12.5 15.5H20"/>', 'i-checklist'),
  handoff: svg('<path d="M4 12h12.5"/><path d="m12.5 7 5 5-5 5"/><path d="M20.5 5v14"/>', 'i-handoff'),
  // 手机底部工具栏：目录
  toc: svg('<path d="M9 6.5h11M9 12h11M9 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>', 'i-toc'),
};
// 会运行脚本的文件（网页、SVG）只从独立的内容端口打开，不和工作台同源
export const ACTIVE_RE = /\.(html?|xhtml|svg)$/i;
export { LOGO };

// ---------- 项目头像：显示名的首字，无色（第 4.1 节去掉了项目随机色）----------
export function avText(name) {
  const first = [...name][0] || '?';
  if (/\p{Script=Han}/u.test(first)) return first;
  const parts = name.split(/[-_.\s]+/).filter(Boolean);
  // 中英混排（如「Acme 官网」）只取拉丁字母，不拼成「A官」
  const second = parts[1] && /\p{Script=Han}/u.test(parts[1][0]) ? '' : parts[1]?.[0] || '';
  const s = parts.length >= 2 ? parts[0][0] + second : name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2);
  return (s || first).toUpperCase();
}
export function avatar(project, cls = '') {
  return `<span class="av ${cls}" aria-hidden="true">${esc(avText(dname(project)))}</span>`;
}

function pinButton(kind, id, on, { label = false, small = false, attrs = '' } = {}) {
  const text = kind === 'project' ? (on ? t('Unpin project') : t('Pin project')) : (on ? t('Unpin') : t('Pin'));
  return `<button type="button" class="pin-btn${label ? ' label' : ''}${small ? ' sm' : ''}${on ? ' on' : ''}" data-pin="${kind}" data-id="${esc(id)}"${attrs} aria-pressed="${on}" title="${text}" aria-label="${text}">${ICON.pin}${label ? `<span>${on ? t('Pinned@@state') : t('Pin')}</span>` : ''}</button>`;
}

// ---------- 时间：按配置的时区（config.timezone，服务器常是 UTC）和界面语言 ----------
const pad = n => String(n).padStart(2, '0');
const dateParts = timezone => new Intl.DateTimeFormat('en-US', { timeZone: timezone || undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', weekday: 'short' });
let PARTS = dateParts(CFG.timezone);
export function setViewTimezone(timezone) { PARTS = dateParts(timezone); }
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function parts(x) {
  const o = {}; for (const p of PARTS.formatToParts(new Date(x))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, H: +o.hour % 24, M: +o.minute, wd: WD.indexOf(o.weekday) };
}
export function hm(iso) { const p = parts(iso); return `${pad(p.H)}:${pad(p.M)}`; }
export function fullTime(iso) { const p = parts(iso); return `${p.y}-${pad(p.m)}-${pad(p.d)} ${hm(iso)}`; }
const sameDay = (a, b) => a.y === b.y && a.m === b.m && a.d === b.d;
export function shortDate(iso) {
  const p = parts(iso), now = parts(Date.now());
  if (sameDay(p, now)) return hm(iso);
  return new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', month: 'numeric', day: 'numeric', ...(p.y !== now.y ? { year: 'numeric' } : {}) }).format(Date.UTC(p.y, p.m - 1, p.d, 12));
}
export function dayKey(iso) { const p = parts(iso); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; }
const ZH_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function dateText(y, m, d, withYear) {
  if (lang() === 'zh') return `${withYear ? y + '年' : ''}${m}月${d}日 ${ZH_WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
  return new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) }).format(Date.UTC(y, m - 1, d, 12));
}
export function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const now = parts(Date.now());
  const diff = Math.round((Date.UTC(now.y, now.m - 1, now.d) - Date.UTC(y, m - 1, d)) / 86400000);
  const date = dateText(y, m, d, y !== now.y);
  const name = diff === 0 ? t('Today') : diff === 1 ? t('Yesterday') : diff === 2 && lang() === 'zh' ? '前天' : null;
  return { name: name || date, sub: name ? date : '' };
}
// 页脚的访问范围说明
function reachNote() {
  if (readConfig().lan) return accessMode() === 'local' ? t('This computer, and approved devices on this Wi-Fi') : t('This computer, your tailnet, and approved devices on this Wi-Fi');
  return accessMode() === 'local' ? t('Only this computer can open this page') : t('This computer and devices on your tailnet can open this page');
}
const shortHome = p => String(p).replace(os.homedir(), '~').replace(/^\/(Users|home)\/[^/]+/, '~');
// ---------- 来源 agent：小图标加名字，条目页写全名，可按 agent 筛选 ----------
const agentCls = id => (agentInfo(id)?.known ? id : 'other');
export function agentIcon(id) { return id === 'claude' ? ICON.spark : id === 'codex' ? ICON.chatgpt : ICON.bot; }
function agentTag(id, full = false, iconOnly = false) {
  const a = agentInfo(id); if (!a) return '';
  const title = esc(t('Published by {agent}', { agent: a.name }));
  return `<span class="agent ag-${agentCls(id)}" title="${title}"${iconOnly ? ` aria-label="${title}"` : ''}>${agentIcon(a.known ? id : '')}${iconOnly ? '' : `<span>${esc(full ? a.name : a.short)}</span>`}</span>`;
}

// ---------- 边栏 ----------
export function projectSummary(items) {
  const map = new Map();
  for (const m of items) {
    const p = map.get(m.project) || { name: m.project, count: 0, updated: m.updated };
    if (!isAction(m)) p.count++;
    if (m.updated > p.updated) p.updated = m.updated; map.set(m.project, p);
  }
  return [...map.values()].sort((a, b) => b.updated.localeCompare(a.updated));
}

// 项目栏（桌面在图标栏右边，可以收起；手机上从「项目」标签打开的整页列表）。按「置顶 → 最近」排，项目名后面是弱色的普通数字：
// 有未读时是未读数，没有时是条目数。顶部那条和顶带连在一起（深色），底部是「已归档」和「在其他设备上打开」。
// 返回的整块 HTML 也是 /api/sidebar 的内容，app.js 实时刷新时整块换掉；data-needs 顺带把「需要你」的最新数字带给图标栏和标签栏
export function projectColumn(current = '', { needs } = {}) {
  const items = NAV();
  const projects = projectSummary(items);
  const map = READ();
  const unreadBy = new Map(); let unreadAll = 0;
  for (const m of items) if (readState(m, map).unread) { unreadBy.set(m.project, (unreadBy.get(m.project) || 0) + 1); unreadAll++; }
  const count = (u, n) => `${u ? `<b class="side-unread" title="${esc(t('{n} unread', { n: u }))}">${u}</b>` : ''}<em>${n}</em>`;
  const row = p => {
    const dn = dname(p.name); const u = unreadBy.get(p.name) || 0; const pinned = isPinnedProject(p.name);
    return `<div class="side-row" data-name="${esc(dn.toLowerCase())}" data-search="${esc((dn + ' ' + p.name).toLowerCase())}" data-updated="${esc(p.updated)}" data-pinned="${pinned ? 1 : 0}">
<a class="side-proj${p.name === current ? ' on' : ''}" href="${esc(projectPath(p.name))}"${p.name === current ? ' aria-current="page"' : ''} title="${esc(dn !== p.name ? `${dn} · ${t('Folder: {name}', { name: p.name })}` : dn)}"><span class="side-name">${esc(dn)}</span>${pinned ? `<span class="side-pin" aria-label="${t('Pinned')}">${ICON.pin}</span>` : ''}${count(u, p.count)}</a>${pinButton('project', p.name, pinned, { small: true })}</div>`;
  };
  const pinnedRows = projects.filter(p => isPinnedProject(p.name));
  const restRows = projects.filter(p => !isPinnedProject(p.name));
  return `<aside id="side" class="side fp-col-project" aria-label="${t('Project list')}" data-unread="${unreadAll}" data-needs="${needs ?? needsYouCount(items)}">
  <div class="side-top">
    <span class="side-title">${t('Projects')}</span>
    <span class="side-sort" role="group" aria-label="${t('Sort')}"><button type="button" data-sort="recent" class="on">${t('Recent')}</button><button type="button" data-sort="name">${t('Name')}</button></span>
    <a class="set-link" href="/settings" aria-label="${t('Settings')}" title="${t('Settings')}">${ICON.gear}</a>
    <button type="button" class="side-collapse" aria-label="${t('Collapse sidebar')}" title="${t('Collapse sidebar (shortcut: [)')}">${ICON.panel}</button>
    <button type="button" class="side-close" aria-label="${t('Close project list')}">${ICON.close}</button>
  </div>
  <div class="side-body">
  ${projects.length > 6 ? `<label class="side-filter">${ICON.search}<input id="pf" type="search" placeholder="${t('Filter projects')}" aria-label="${t('Filter projects')}" autocomplete="off" enterkeyhint="search"></label>` : ''}
  <a class="side-all${current ? '' : ' on'}" href="/"${current ? '' : ' aria-current="page"'} title="${t('All projects')}"><span class="side-name">${t('All projects')}</span>${count(unreadAll, items.length)}</a>
  <div class="side-group" data-group="pinned"${pinnedRows.length ? '' : ' hidden'}>
    <div class="side-list pinned">${pinnedRows.map(row).join('')}</div>
  </div>
  <div class="side-group" data-group="rest">
    <div class="side-list rest">${restRows.map(row).join('') || (projects.length ? '' : `<p class="side-none">${t('No projects yet')}</p>`)}</div>
  </div>
  <p class="side-none side-nomatch" hidden>${t('No matching projects')}</p>
  <a class="side-arch" href="/?archived=1">${SHELL_ICON.archive}<span>${t('Archived')}</span></a>
  <div class="side-foot"><span class="live" title="${t('Live updates')}"><i></i></span><button type="button" class="reach-btn" title="${esc(reachNote())}">${ICON.devices}<span>${t('Open on another device')}</span></button></div>
  </div>
</aside>`;
}
// 旧名字：server.mjs 的 /api/sidebar 还用它
export function sidebar(current = '') { return projectColumn(current); }

// ---------- 外观：自动 / 浅色 / 深色 ----------
// 自动：晚上 NIGHT[0] 点到早上 NIGHT[1] 点用深色；系统本身是深色时也用深色。
// 在 <head> 里同步执行，首屏就是对的颜色，不会先白一下再变黑。app.js 切换时也调它。
export const NIGHT = [19, 7];
const THEME_JS = `window.mydashTheme=function(m){var d=document.documentElement;if(!m){try{m=localStorage.getItem('mydash.theme')}catch(e){}}if(m!=='light'&&m!=='dark')m='auto';var h=new Date().getHours(),t=m!=='auto'?m:(h>=${NIGHT[0]}||h<${NIGHT[1]}||matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';d.dataset.theme=t;d.dataset.themeMode=m;var a=document.getElementById('hl-light'),b=document.getElementById('hl-dark'),c=document.querySelector('meta[name=theme-color]');if(a)a.media=t==='dark'?'not all':'all';if(b)b.media=t==='dark'?'all':'not all';if(c)c.content=t==='dark'?'#060C13':'${THEME_COLOR}';return t};mydashTheme();`;
// 页面里的内联脚本只有这两段（首屏配色、边栏收起状态）。CSP 只放行它们的哈希和本站的脚本文件：
// 产物正文（Markdown、Word）里夹带的脚本、事件属性、javascript: 链接在工作台上一律不运行
// 文档页左栏和右栏收起的状态也在这里先挂到 <html> 上（doc-left-closed / doc-rail-closed），首屏就是对的布局
const HEAD_JS = `${THEME_JS}try{if(localStorage.getItem('mydash.side')==='collapsed')document.documentElement.classList.add('side-collapsed');if(localStorage.getItem('mydash.doc.left')==='closed')document.documentElement.classList.add('doc-left-closed');if(localStorage.getItem('mydash.doc.rail')==='closed')document.documentElement.classList.add('doc-rail-closed')}catch(e){}`;
// 中文衬线的分片表（noto-serif-sc.css，约 190 KB 的 @font-face）不能挡住首屏：<head> 里只 preload，
// 这段脚本再把它挂成样式表。脚本插入的样式表不阻塞渲染；没有脚本时 <noscript> 里照常链接
const READ_FONT_JS = `(function(){var p=document.getElementById('fp-read-font');if(!p)return;var l=document.createElement('link');l.rel='stylesheet';l.href=p.href;document.head.appendChild(l)})()`;
const sha256 = s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
export const PAGE_CSP = `script-src 'self' ${sha256(HEAD_JS)} ${sha256(THEME_JS)} ${sha256(READ_FONT_JS)}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`;
function themeMenu() {
  const opt = (mode, icon, name, sub = '') => `<button type="button" role="menuitemradio" aria-checked="false" data-theme-set="${mode}">${icon}<span class="tm-text"><b>${name}</b>${sub ? `<small>${sub}</small>` : ''}</span>${ICON.check}</button>`;
  return `<div class="theme">
      <button type="button" class="theme-btn" aria-haspopup="true" aria-expanded="false" aria-controls="theme-menu" aria-label="${t('Appearance')}" title="${t('Appearance: auto / light / dark')}">${ICON.auto}${ICON.sun}${ICON.moon}</button>
      <div class="theme-menu" id="theme-menu" role="menu" aria-label="${t('Appearance')}" hidden>
        <p class="tm-h">${t('Appearance')}</p>
        ${opt('auto', ICON.auto, t('Auto'), t('Dark from {a}:00 to {b}:00, or whenever the system is dark', { a: pad(NIGHT[0]), b: pad(NIGHT[1]) }))}
        ${opt('light', ICON.sun, t('Light'))}
        ${opt('dark', ICON.moon, t('Dark'))}
      </div>
    </div>`;
}

// ---------- 整体框架 ----------
// 会话开关和泊位数据：layout() 和 /api/berths（顶带泊位条的实时刷新）共用
function shellSessions() {
  const cfg = readConfig().terminalSessions || {};
  const on = cfg.enabled === true;
  let sessions = [];
  if (on) { try { sessions = SESSIONS() || []; } catch { sessions = []; } }
  return { on, canSend: on && cfg.send === true && !isLanRequest(), sessions };
}
export function berthsFragment() {
  const { on, canSend, sessions } = shellSessions();
  return on ? berthStrip(sessions, { canSend }) : '';
}

// nav：图标栏和底部标签栏里哪一项是当前页，取 'arrivals' | 'needs' | 'sessions' | 'projects' | 'settings'，由各个页面传入
// search：这一页有可以筛选的列表（首页、归档视图），顶带的搜索就是真的输入框 #q；别的页面上它是去首页搜索的链接
export function layout({ title, body, page, nav = '', crumbs = [], data = {}, head = '', search = false }) {
  const dataAttrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');
  const crumbHtml = crumbs.map(c => c.href ? `<a href="${esc(c.href)}">${esc(c.text)}</a>` : `<span>${esc(c.text)}</span>`).join('<i>/</i>');
  const needs = needsYouCount();
  // 会话功能关着：没有「会话」入口和泊位条（第 5.12 节）。局域网设备照常看到泊位，但不能发送
  const { on: sessionsOn, canSend, sessions } = shellSessions();
  return `<!doctype html>
<html lang="${htmlLang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${THEME_COLOR}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${BRAND_NAME}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<title>${needs ? `(${needs}) ` : ''}${esc(title)}</title>
<meta name="fp-needs" content="${needs}">
<meta name="mydash-title" content="${esc(title)}">
<meta name="mydash-content-port" content="${contentPort()}" data-https-port="${httpsContentPort()}"${CFG.contentOrigin ? ` data-origin="${esc(CFG.contentOrigin)}"` : ''}>
${!isLanRequest() ? `<meta name="mydash-local-url" content="${esc(localUrl())}" data-tailnet="${accessMode() !== 'local' ? '1' : '0'}">` : ''}
<link rel="manifest" href="/manifest.webmanifest?b=${BUILD}">
<link rel="icon" href="/favicon.ico?b=${BUILD}" sizes="32x32">
<link rel="icon" href="/static/icon.svg?b=${BUILD}" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/icon-180.png?b=${BUILD}">
<link rel="preload" href="/static/fonts/IBMPlexSans-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" id="hl-light" href="/vendor/hljs/github.min.css">
<link rel="stylesheet" id="hl-dark" href="/vendor/hljs/github-dark.min.css" media="not all">
<link rel="stylesheet" href="/static/ds.css?b=${BUILD}">
${page === 'item' || page === 'prompt' ? `<link rel="preload" as="style" id="fp-read-font" href="/static/fonts/noto-serif-sc.css?b=${BUILD}">\n<script>${READ_FONT_JS}</script>\n<noscript><link rel="stylesheet" href="/static/fonts/noto-serif-sc.css?b=${BUILD}"></noscript>\n` : ''}<link rel="stylesheet" href="/static/app.css?b=${BUILD}">
<link rel="stylesheet" href="/static/shell.css?b=${BUILD}">
<link rel="stylesheet" href="/static/arrivals.css?b=${BUILD}">
<link rel="stylesheet" href="/static/triage.css?b=${BUILD}">
<link rel="stylesheet" href="/static/share-owner.css?b=${BUILD}">
<link rel="stylesheet" href="/static/sessions.css?b=${BUILD}">
${page === 'item' ? `<link rel="stylesheet" href="/static/reading.css?b=${BUILD}">\n<link rel="stylesheet" href="/static/doc.css?b=${BUILD}">\n` : ''}<script>${HEAD_JS}</script>
${head}
<link rel="stylesheet" href="/static/pages.css?b=${BUILD}">
</head>
<body class="page-${page}" data-nav="${esc(nav)}" data-sessions="${sessionsOn ? 'on' : 'off'}" data-can-send="${canSend ? 1 : 0}" data-lan="${isLanRequest() ? '1' : '0'}"${!isLanRequest() ? ` data-session-feature="${sessionsOn ? 'enabled' : ['home', 'project', 'item'].includes(page) ? 'available' : 'settings'}"` : ''}${dataAttrs}>
<div class="app">
${iconRail({ current: nav, needs, sessionsOn, foot: `${updateButton()}
    <button type="button" class="lang-btn" data-lang="${lang() === 'zh' ? 'en' : 'zh'}" title="${t('Language on this device')}" aria-label="${lang() === 'zh' ? 'Switch to English' : '切换到中文'}">${lang() === 'zh' ? 'EN' : '中'}</button>
    ${themeMenu()}` })}
${projectColumn(data.project || '', { needs })}
<div class="side-mask"></div>
<div class="col">
  ${topBand({ sessions, sessionsOn, canSend, searchField: search,
    lead: `<button type="button" class="side-expand" aria-controls="side" aria-label="${t('Expand sidebar')}" title="${t('Expand sidebar (shortcut: [)')}">${ICON.panel}</button>
    <a class="brand brand-m" href="/" aria-label="${t('FolioPier AI home')}">${LOGO}<span class="brand-name">${BRAND_NAME}</span></a>`,
    crumbs: `<nav class="crumbs" aria-label="${t('Breadcrumb')}">${crumbHtml}</nav>`,
    trail: updateButton() })}
  <aside class="connection-notice" role="status" hidden></aside>
  <main id="main">
${body}
  </main>
  <footer class="foot"><span>${t('FolioPier AI · deliverables from Claude Code and Codex')}</span><span>${reachNote()}${isLanRequest() ? ` <button type="button" class="lan-logout">${t('Log out this device')}</button>` : ''}</span></footer>
</div>
</div>
${tabBar({ current: nav, needs, sessionsOn, project: data.project ? dname(data.project) : '' })}
<div class="toast" role="status" aria-live="polite"></div>
<script src="/i18n.js?l=${lang()}&b=${BUILD}"></script>
<script src="/static/prompt-form.js?b=${BUILD}" defer></script>
<script src="/static/app.js?b=${BUILD}" defer></script>
<script src="/static/triage.js?b=${BUILD}" defer></script>
<script src="/static/file-nav.js?b=${BUILD}" defer></script>
<script src="/static/share-owner.js?b=${BUILD}" defer></script>
<script src="/static/delivery-ui.js?b=${BUILD}" defer></script>
<script src="/static/sessions.js?b=${BUILD}" defer></script>
<script src="/static/article-sessions.js?b=${BUILD}" defer></script>
</body>
</html>`;
}

// ---------- 列表 ----------
// 首页、/today、项目页都用 lib/arrivals.mjs 的到达时刻表；这里是它们的页面骨架、筛选行和置顶分组
export function searchText(m) {
  const l = latest(m);
  return [m.title, m.project, dname(m.project), m.slug, l.note, l.excerpt, kindLabel(l.kind), catLabel(catOf(m)), agentInfo(l.agent)?.name || ''].join(' ').toLowerCase();
}

// 置顶分组：到达时刻表上方，没有置顶时不出现（第 5.11 节）。行和时刻表一样，只是不分天
function pinnedSection(items, { showProject = true } = {}) {
  const pinned = items.filter(isPinnedItem).sort((a, b) => String(PINS().items[idOf(b)]).localeCompare(String(PINS().items[idOf(a)])));
  if (!pinned.length) return '';
  return `<section class="pinned-sec" data-section="pinned" aria-labelledby="fp-pinned-h"><h2 class="fp-sec-h" id="fp-pinned-h">${ICON.pin}<span>${t('Pinned')}</span><em>${pinned.length}</em></h2>
${arrivalsBoard(pinned, { showProject, flat: true })}
</section>`;
}

// ---------- 类型：审批 / 方案 / 汇报 / 其他 ----------
export const catOf = m => latest(m).category || m.category || 'other';
const catLabel = c => t(CATEGORY_LABEL[c] || 'Other');
// 列表里的类型 + 格式：Markdown 文档直接写类型；其他格式写"类型 · 格式"；"其他"就只写格式
export function typeLabel(cat, kind) {
  if (cat === 'other') return `<span>${esc(kindLabel(kind))}</span>`;
  return `<span class="cat cat-${cat}">${esc(catLabel(cat))}</span>${kind !== 'md' ? `<b>·</b><span>${esc(kindLabel(kind))}</span>` : ''}`;
}
function catSeg(items) {
  const counts = new Map();
  for (const m of items) { const k = catOf(m); counts.set(k, (counts.get(k) || 0) + 1); }
  if (counts.size < 2) return '';
  const order = ['approval', 'todo', 'plan', 'report', 'other'].filter(k => counts.has(k));
  return `<div class="seg cat-seg" role="group" aria-label="${t('Type')}"><button type="button" data-cat="all" class="on">${t('Any type')}</button>${order.map(k => `<button type="button" data-cat="${k}" class="cat-${k}"><i></i>${esc(catLabel(k))} <em>${counts.get(k)}</em></button>`).join('')}</div>`;
}

// ---------- 审批状态、待办进度、未处理的批注数 ----------
// 审批状态只看最新版本，见 waiting.mjs：pending / submitted / done / chat / superseded / expired
export function approvalState(m) { return approvalStatus(m, RESP(m.project, m.slug))?.state || null; }
const apLabel = st => ({ pending: t('Awaiting you'), submitted: t('Submitted'), done: t('Handled'), chat: t('Decided in the conversation'), superseded: t('Replaced'), expired: t('Expired') })[st] || t('Handled');
// 待办进度：待办类条目，或者文档里嵌了 ```todo 块的条目。{ total, done, left, items } 或 null
export function todoState(m) {
  const list = TODOS(m);
  return list.length ? todoProgress(list, RESP(m.project, m.slug).todos) : null;
}
export function tdPill(m) {
  const st = todoState(m); if (!st) return '';
  return st.left ? `<span class="td-pill" title="${esc(t('{done} of {total} done', st))}">${ICON.todo}${st.done}/${st.total}</span>` : `<span class="td-pill td-all">${ICON.todo}${t('All done')}</span>`;
}
// 项目页「记录」标签：结束了的审批单（答了 / 对话里定了 / 被取代 / 过期）和勾完了的待办
function recordsSection(items) {
  const rows = items.filter(isAction).map(m => {
    const ap = approvalStatus(m, RESP(m.project, m.slug));
    if (ap) return ap.state === 'pending' ? null : { m, kind: 'ap', st: ap.state, at: ap.at || m.updated };
    const td = todoState(m); return td && !td.left ? { m, kind: 'td', at: m.updated } : null;
  }).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!rows.length) return '';
  const row = x => `<a class="rec-row" href="${esc(itemPath(x.m.project, x.m.slug))}">${x.kind === 'ap' ? ICON.stamp : ICON.todo}<span class="rec-t">${esc(x.m.title)}</span>${x.kind === 'ap' ? `<span class="ap-pill ap-${x.st}">${apLabel(x.st)}</span>` : `<span class="td-pill td-all">${t('All done')}</span>`}<time datetime="${esc(x.at)}">${shortDate(x.at)}</time></a>`;
  return `<section class="rec-sec" data-section="records"><h2 class="fp-sec-h">${ICON.stamp}<span>${t('Approvals and to-dos')}</span><em>${rows.length}</em></h2><div class="rec-rows">${rows.map(row).join('')}</div></section>`;
}
export function cmPill(m) { const n = openComments(RESP(m.project, m.slug)).length; return n ? `<span class="cm-pill" title="${esc(t('{n} open comment|{n} open comments', { n }))}">${ICON.comment}${n}</span>` : ''; }
const toolName = id => agentInfo(id)?.name || t('A tool');
export const promptHead = p => ({ question: t('{tool} is asking you', { tool: toolName(p.tool) }), plan: t('{tool} wants a plan approved', { tool: toolName(p.tool) }), permission: t('{tool} wants permission', { tool: toolName(p.tool) }) })[p.kind];
// 项目页「记录」标签：终端里问过的（答了、交回终端、取消了的）
function promptRecords(project) {
  const list = allPrompts().filter(p => p.project === project && p.status !== 'pending' && promptVisible(p)).reverse().slice(0, 30);
  if (!list.length) return '';
  const label = p => ({ answered: t('Answered here'), terminal: t('Answered in {tool}', { tool: toolName(p.tool) }), released: t('Sent back to {tool}', { tool: toolName(p.tool) }), cancelled: t('Cancelled') })[p.status] || p.status;
  return `<section class="rec-sec" data-section="questions"><h2 class="fp-sec-h">${ICON.term}<span>${t('Questions from your AI tools')}</span><em>${list.length}</em></h2><div class="rec-rows">${list.map(p => `<a class="rec-row" href="/prompts/${esc(p.id)}">${ICON.term}<span class="rec-t">${esc(t('{head}: {title}', { head: promptHead(p), title: promptTitle(p) }))}</span><span class="ap-pill pr-pill pr-${esc(p.status)}">${esc(label(p))}</span><time datetime="${esc(p.at)}">${shortDate(p.at)}</time></a>`).join('')}</div></section>`;
}

// 按来源筛选的键：认识的 agent 用 id，别的工具（MYDASH_AGENT 报了名字的）归到 other；
// 没有来源记录的（安装时的欢迎条目、在终端里手动发的）不是哪个工具发的，不算进来源筛选，只在「全部来源」里出现
export function agentFilterKey(id) { return !id ? '' : agentInfo(id).known ? id : 'other'; }
function agentSeg(items) {
  const counts = new Map();
  for (const m of items) { const k = agentFilterKey(latest(m).agent); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
  if (counts.size < 2) return '';
  const order = ['claude', 'codex', 'other'].filter(k => counts.has(k));
  const label = k => (k === 'other' ? `${ICON.bot}<span>${t('Other')}</span>` : `${agentIcon(k)}<span>${esc(agentInfo(k).short)}</span>`);
  return `<div class="seg agent-seg" role="group" aria-label="${t('Published by')}"><button type="button" data-agent="all" class="on">${t('Any tool')}</button>${order.map(k => `<button type="button" data-agent="${k}" class="ag-${k}">${label(k)} <em>${counts.get(k)}</em></button>`).join('')}</div>`;
}
// 筛选行（第 5.2 节）：「全部 / 未读」分段控件，「类型和来源」菜单（原来的类型、来源两组筛选），「⋯」里是全部标为已读。
// 菜单用 [data-menu] 按钮开合（app.js），点菜单里的筛选不收起，方便连着选
function listTools(items, project = '', { ids = null, markLabel = t('Mark all as read') } = {}) {
  const n = ids ? ids.length : unreadCount(items);
  const cs = catSeg(items), as = agentSeg(items);
  const filters = cs || as ? `<div class="fp-menu-wrap">
    <button type="button" class="filter-btn fp-btn fp-btn--ghost" data-menu aria-expanded="false" aria-controls="list-more">${ICON.filter}<span>${t('Type and source')}</span><em hidden></em></button>
    <div class="list-more fp-menu fp-menu--end" id="list-more" hidden>${cs ? `<p class="fp-menu-h">${t('Type')}</p>${cs}` : ''}${as ? `<p class="fp-menu-h">${t('Published by')}</p>${as}` : ''}</div>
  </div>` : '';
  return `<div class="list-tools" data-project="${esc(project)}">
  <div class="fp-seg show-seg" role="group" aria-label="${t('Show')}"><button type="button" data-show="all" class="on">${t('All')}</button><button type="button" data-show="unread">${t('Unread')}</button></div>
  ${filters}
  <div class="fp-menu-wrap list-menu-wrap">
    <button type="button" class="list-menu-btn fp-btn fp-btn--icon" data-menu aria-expanded="false" aria-controls="list-menu" aria-label="${t('More')}" title="${t('More')}">${ICON.dots}</button>
    <div class="fp-menu fp-menu--end" id="list-menu" hidden><button type="button" class="mark-all fp-menu-item"${ids ? ` data-ids="${esc(ids.join(','))}"` : ''}${n ? '' : ' disabled'}>${ICON.check}<span>${markLabel}</span></button></div>
  </div>
</div>`;
}
// 搜索、筛选后什么都不剩时的两句话（app.js 的 applyFilter 开关它们）
const filterNotes = () => `<p class="no-match" hidden>${t('Nothing matches.')}</p><p class="all-read" hidden>${t('All caught up.')}</p>`;

// 归档视图里一份都没有时：说清楚归档的东西从哪来
const archivedEmpty = () => `<div class="fp-empty"><h2>${t('Nothing is archived yet')}</h2><p>${t('Items you archive from a list or a document page move here, out of the way but still searchable.')}</p></div>`;

// 空状态：说清楚这里会出现什么、怎么来
function emptyState() {
  return `<div class="fp-empty fp-empty--home">
  ${LOGO}
  <h2>${t('Deliverables from your agents arrive here')}</h2>
  <p>${t('Ask Claude Code or Codex, in any project, to run the command below. What it publishes shows up here, grouped by project.')}</p>
  <pre class="code"><code>${esc(t('foliopier publish plan.md --title "Launch plan" --slug launch-plan'))}</code></pre>
</div>`;
}

// ---------- 首页「今天到达」（第 5.2 节）----------
// 从上到下：标题区（日期 · N 份新到）、需要你横带（先回答「什么在等我」）、置顶分组（紧贴在时刻表上方）、筛选行、到达时刻表。搜索框在顶带（#q）。
// 每一段都是 <section data-section="pinned|needs|arrivals">。?archived=1 是同一张时刻表，只列归档的
export function homePage(allItems, { showArchived = false } = {}) {
  const showSetup = !isLanRequest() && !showArchived;
  const firstUse = showSetup && allItems.length === 1 && allItems[0].slug === 'welcome'
    && ['foliopier', 'mydash'].includes(allItems[0].project);
  const { shown: items, archivedCount } = splitArchived(allItems, showArchived);
  const shown = items.slice(0, 300);
  const now = parts(Date.now()), todayKey = dayKey(new Date().toISOString());
  const today = items.filter(m => dayKey(m.updated) === todayKey).length;
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${showArchived ? t('Archived') : t('Today’s arrivals')}</h1>
    <p class="page-sub"><span>${esc(dateText(now.y, now.m, now.d, false))}</span><b>·</b>${showArchived ? `<span>${t('{n} item|{n} items', { n: items.length })}</span>` : `<a class="digest-link" href="/today">${t('{n} arrived today|{n} arrived today', { n: today })}</a>`}</p>
  </div>
</header>
${showSetup ? `<section class="onboard-entry" id="finish-setup"${firstUse ? ' data-onboard-first' : ''}>
  <p>${t('Connect your agents and make sure reminders reach you.')}</p>
  <button type="button" class="fp-btn fp-btn--primary" data-onboard-open aria-haspopup="dialog">${t('Finish setup')}</button>
  <button type="button" class="fp-btn fp-btn--text" data-onboard-dismiss>${t('Not now')}</button>
</section>` : ''}
${showArchived ? '' : updateBar()}
${showArchived ? '' : needsBand(allItems, { keys: true })}
${showArchived ? '' : pinnedSection(items)}
<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${t('Arrivals')}">
${items.length ? listTools(items) + arrivalsBoard(shown, { todayHeading: false }) + filterNotes() : showArchived ? archivedEmpty() : allItems.length ? '' : emptyState()}
${items.length > shown.length ? `<p class="more">${t('The {n} older items are on their project pages.', { n: items.length - shown.length })}</p>` : ''}
${archivedNote(archivedCount, showArchived, '/')}
</section>`;
  return layout({ title: BRAND_NAME, body, page: 'home', nav: 'arrivals', search: true });
}

// ---------- /today：每日摘要推送的链接。首页筛选到今天的时刻表，加上还有未处理批注的条目（第 5.11 节）----------
export function digestPage(allItems, { since = 0 } = {}) {
  const heading = since ? t('Recent activity') : t('Today');
  const today = dayKey(new Date().toISOString());
  const map = READ();
  const todays = allItems.filter(m => (since ? Date.parse(m.updated) > since : dayKey(m.updated) === today) && !isAction(m) && !readState(m, map).archived);
  const pending = allItems.filter(m => approvalState(m) === 'pending');
  const withComments = allItems.filter(m => openComments(RESP(m.project, m.slug)).length);
  const todoLeft = allItems.reduce((a, m) => a + (readState(m, map).archived ? 0 : todoState(m)?.left || 0), 0);
  const unreadIds = todays.filter(m => readState(m, map).unread).map(idOf);
  const now = parts(Date.now());
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${heading}</h1>
    <p class="page-sub"><span>${esc(dateText(now.y, now.m, now.d, false))}</span><b>·</b><span>${(since ? t('{n} new item|{n} new items', { n: todays.length }) : t('{n} item today|{n} items today', { n: todays.length }))}</span>${unreadIds.length ? `<b>·</b><span>${t('{n} unread', { n: unreadIds.length })}</span>` : ''}${pending.length ? `<b>·</b><span>${t('{n} awaiting your approval', { n: pending.length })}</span>` : ''}${todoLeft ? `<b>·</b><span>${t('{n} to-do left|{n} to-dos left', { n: todoLeft })}</span>` : ''}${withComments.length ? `<b>·</b><span>${t('{n} with open comments', { n: withComments.length })}</span>` : ''}</p>
  </div>
</header>
${needsBand(allItems)}
<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${heading}">
${todays.length ? listTools(todays, '', { ids: unreadIds, markLabel: since ? t('Mark these items as read') : t('Mark today’s items as read') }) + arrivalsBoard(todays, { limitToday: Infinity, todayHeading: Boolean(since) }) + filterNotes()
    : `<p class="fp-empty fp-empty--inline">${since ? t('No new items in this period.') : t('Nothing new today yet.')}</p>`}
</section>
${withComments.length ? `<section data-section="comments" class="fp-comments-sec"><h2 class="fp-sec-h">${ICON.comment}<span>${t('Open comments')}</span><em>${withComments.length}</em></h2>
${arrivalsBoard(withComments, { flat: true })}
</section>` : ''}`;
  return layout({ title: `${heading} · ${BRAND_NAME}`, body, page: 'today', nav: 'arrivals' });
}

// ---------- 项目页（第 5.5 节）----------
// 同一张到达时刻表，省掉「项目」那一列；标题下是标签页（产物 / 决策 / 交付包 / 模板 / 记录）。
// 改名、静音、看归档收进标题旁的「⋯」，置顶项目照常在外面；接口和 data-* 都没变（app.js bindRename、.mute-btn）
export function projectPage(project, allItems, { showArchived = false, tab = 'items' } = {}) {
  const { shown: items0, archivedCount } = splitArchived(allItems, showArchived);
  const items = items0.length ? items0 : allItems.slice(0, 0);
  const pinned = isPinnedProject(project);
  const muted = isMuted(project);
  const records = tab === 'records';
  const recordRows = records ? recordsSection(allItems) + promptRecords(project) : '';
  const body = `
<header class="page-head proj-head">
  <div class="proj-id">
    ${avatar(project, 'av-lg')}
    <div class="proj-text">
      <h1 class="proj-title"><span class="proj-display">${esc(dname(project))}</span></h1>
      <form class="rename-form" hidden><input name="name" maxlength="60" value="${esc(dname(project))}" placeholder="${esc(project)}" autocomplete="off" enterkeyhint="done" aria-label="${t('Project display name')}"><button type="submit" class="rename-save">${t('Save')}</button><button type="button" class="rename-cancel">${t('Cancel')}</button></form>
      <p class="page-sub">${dname(project) !== project ? `<span>${t('Folder')} <code>${esc(project)}</code></span><b>·</b>` : ''}<span>${t('{n} item|{n} items@@project', { n: allItems.filter(m => !isAction(m)).length })}</span><b>·</b><span>${t('Updated')} <time data-rel datetime="${esc(allItems[0]?.updated || new Date().toISOString())}">${fullTime(allItems[0]?.updated || new Date().toISOString())}</time></span>${muted ? `<b>·</b><span class="muted-tag">${t('Muted')}</span>` : ''}</p>
    </div>
  </div>
  <div class="head-actions">${pinButton('project', project, pinned, { label: true })}<div class="fp-menu-wrap">
    <button type="button" class="proj-menu-btn fp-btn fp-btn--icon" data-menu aria-expanded="false" aria-controls="proj-menu" aria-label="${t('More')}" title="${t('More')}">${ICON.dots}</button>
    <div class="fp-menu fp-menu--end" id="proj-menu" hidden>
      <button type="button" class="fp-menu-item rename" title="${t('Rename (display only; agents keep publishing under the folder name)')}">${ICON.edit}<span>${t('Rename project')}</span></button>
      <button type="button" class="fp-menu-item mute-btn${muted ? ' on' : ''}" data-project="${esc(project)}" aria-pressed="${muted}" title="${esc(muted ? t('Unmute: count its items as unread again') : t('Mute: its items no longer count as unread'))}">${SHELL_ICON.needs}<span>${muted ? t('Unmute') : t('Mute')}</span></button>
      <a class="fp-menu-item" href="${esc(projectPath(project))}?archived=1">${SHELL_ICON.archive}<span>${t('Archived items')}</span><em>${archivedCount}</em></a>
    </div>
  </div></div>
</header>
${projectTabs(project, records ? 'records' : 'items')}
${records ? (recordRows || `<div class="fp-empty"><h2>${t('No records yet')}</h2><p>${t('Answered approval forms, finished to-dos and questions from your AI tools are kept here.')}</p></div>`) : `${showArchived ? '' : needsBand(allItems, { project, hideEmpty: true })}
${showArchived ? '' : pinnedSection(items, { showProject: false })}
<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${t('Items')}">
${items.length ? listTools(items, project) + arrivalsBoard(items, { showProject: false }) + filterNotes() : showArchived ? archivedEmpty() : ''}
${archivedNote(archivedCount, showArchived, projectPath(project))}
</section>`}`;
  return layout({ title: `${dname(project)} · ${BRAND_NAME}`, body, page: 'project', nav: 'projects', crumbs: [{ text: dname(project) }], data: { project, display: dname(project) } });
}

// 局域网设备的登录页：单独一页，不带边栏（还没登录的人不能看到项目名）
function lanAuthPage(title, content) {
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="same-origin">
<title>${esc(title)} · ${BRAND_NAME}</title><meta name="color-scheme" content="light dark"><meta name="theme-color" content="${THEME_COLOR}"><link rel="icon" href="/favicon.ico?b=${BUILD}"><script>${THEME_JS}</script><link rel="stylesheet" href="/static/ds.css?b=${BUILD}"><link rel="stylesheet" href="/static/app.css?b=${BUILD}"><link rel="stylesheet" href="/static/pages.css?b=${BUILD}"><script src="/static/lan-auth.js?b=${BUILD}" defer></script></head>
<body class="page-login"><header class="fp-lan-head">${LOGO}<span class="brand-name">${BRAND_NAME}</span></header><main class="login"><div class="login-card"><h1>${esc(title)}</h1>${content}</div></main></body></html>`;
}
export function loginPage({ next = '/', error = '' } = {}) {
  return lanAuthPage(t('Enter the access code'), `
    <p>${t('Connecting to {computer}', { computer: `<b>${esc(os.hostname())}</b>` })} <small>· ${esc(instanceId().slice(0, 8))}</small></p>
    <p>${t('New devices need this computer’s approval before they can see any content.')}</p>
    <form method="post" action="/login" id="lan-login">
      <input type="hidden" name="next" value="${esc(next)}">
      <label for="lan-code">${t('Access code')}<i class="ap-req" aria-hidden="true">*</i></label><input id="lan-code" class="fp-input" name="code" autocapitalize="characters" autocomplete="one-time-code" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX" maxlength="12" required${error ? ' aria-invalid="true" aria-describedby="lan-err"' : ''}>
      ${error ? `<p class="login-err ap-field-error" id="lan-err" role="alert">${esc(error)}</p>` : ''}
      <label for="lan-device">${t('Device name (optional)')}</label><input id="lan-device" class="fp-input" name="device" autocomplete="off" maxlength="60" placeholder="${t('e.g. my phone')}">
      <label class="lan-remember"><input type="checkbox" name="remember">${t('Remember this device for 30 days')}</label>
      <p class="login-hint">${t('For a borrowed computer, leave this unchecked and log out when finished. Temporary access expires after 12 hours.')}</p>
      <button type="submit" class="fp-btn fp-btn--primary">${t('Request access')}</button>
    </form><p class="login-hint">${t('The access code is shown under “Open on another device” on the computer running FolioPier AI.')}</p>`);
}
export function pairPage({ status, next = '/', computer }) {
  return lanAuthPage(t('Waiting for approval'), `<div id="lan-pair" data-next="${esc(next)}" data-state="${esc(status.state)}">
    <p>${t('On {computer}, open “Open on another device” and approve the matching code.', { computer: `<b>${esc(computer)}</b>` })}</p>
    <p class="pair-code">${esc(status.pairCode ? status.pairCode.slice(0, 3) + '-' + status.pairCode.slice(3) : '—')}</p>
    <p data-pair="pending">${t('Keep this page open. This request expires in 10 minutes.')}</p>
    <p data-pair="denied" hidden role="status">${t('This request was not approved.')}</p>
    <p data-pair="expired" hidden role="status">${t('This request expired or access was revoked.')}</p>
    <p data-pair="offline" hidden role="status">${t('The computer is offline or LAN access was turned off.')}</p>
    <button type="button" id="pair-cancel" class="fp-btn">${t('Back to sign in')}</button>
  </div>`);
}

// 首屏与实时状态接口用同一份数据，关单、改答和处理完成不会出现两套判断。
export function approvalData(meta, ver, responses, summary = '') {
  const sub = latestApproval(responses, ver.v);
  // 没在网页上答就结束了的（对话里定了 / 被取代 / 过期）：锁住，写明怎么结束的
  const st = ver.v === latest(meta).v ? approvalStatus(meta, responses) : null;
  const closed = st && ['chat', 'superseded', 'expired'].includes(st.state)
    ? { how: st.state, at: st.at, note: st.closure?.note || '', by: st.closure?.by ? itemPath(...st.closure.by.split('/')) : '' } : null;
  return { submission: sub, summary, title: ver.title, closed, version: ver.v, latestVersion: latest(meta).v };
}

function approvalForm(meta, ver, isLatest, responses, summary, mdText) {
  return `<form id="ap-form" class="ap-submit" data-id="${esc(`${meta.project}/${meta.slug}`)}" data-v="${ver.v}" data-latest="${isLatest ? 1 : 0}" novalidate>
  <div class="ap-state" hidden></div>
  <div class="ap-actions"><button type="submit" class="ap-send fp-btn fp-btn--primary">${esc(submitLabel(mdText) || t('Submit'))}</button></div>
</form>
<script type="application/json" id="ap-data">${jsonData(approvalData(meta, ver, responses, summary))}</script>`;
}

// 待办进度条：勾选在 app.js 里处理，状态（含文档里写的 [x]）放在 #td-data
function todoBar(meta, ver, st) {
  const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
  return `<div class="td-bar${st.left ? '' : ' all'}" data-id="${esc(`${meta.project}/${meta.slug}`)}" data-v="${ver.v}">
  <p>${ICON.todo}<span class="td-txt">${st.left ? t('{done} of {total} done', st) : t('All done')}</span><small>${t('Tick them off here as you go.')}</small></p>
  <div class="td-track" role="progressbar" aria-label="${t('To-do progress')}" aria-valuemin="0" aria-valuemax="${st.total}" aria-valuenow="${st.done}"><i style="width:${pct}%"></i></div>
  <button type="button" class="linkish td-hide" hidden></button>
</div>
<script type="application/json" id="td-data">${jsonData(Object.fromEntries(st.items.map(x => [x.key, x.done])))}</script>`;
}

function commentsPanel(meta, ver, rel, responses, prose) {
  const open = openComments(responses).length;
  return `<section class="cm-panel" id="comments" data-id="${esc(`${meta.project}/${meta.slug}`)}" data-v="${ver.v}" data-file="${esc(rel)}"${prose ? ' data-prose="1"' : ''}>
  <div class="cm-head"><h2>${ICON.comment}<span>${t('Comments')}</span><em class="cm-n">${open || ''}</em></h2><button type="button" class="cm-add">${t('Add a comment')}</button></div>
  <div class="cm-list"></div>
  <p class="cm-tip">${prose ? t('Select any text in the document to comment on that passage. Your agent reads open comments the next time it works on this.') : t('Your agent reads open comments the next time it works on this.')}</p>
</section>
<script type="application/json" id="cm-data">${jsonData(responses.comments)}</script>`;
}

// ---------- 设置：自动归档、推送、每日摘要（存进 config.json，马上生效）----------
// 推送渠道的名字（给人看的）
const CH_NAME = () => ({ bark: 'Bark', ntfy: 'ntfy', telegram: 'Telegram', pushover: 'Pushover', webhook: t('Group bot'), email: t('Email') });
// 收起时标题旁写着开了哪些
export function pushSummary(channels, devices = 0) {
  const on = [...channels.filter(c => !c.off).map(c => c.name || CH_NAME()[c.type] || c.type), ...(devices ? [t('Web push')] : [])];
  return on.length ? t('On: {list}', { list: on.join(lang() === 'zh' ? '、' : ', ') }) : t('None turned on yet');
}
// 已加的渠道，一行一个：名字、类型和目标（密钥遮住）、开关、试发、改、删
export function channelRows(channels) {
  if (!channels.length) return `<p class="set-empty">${t('No notification service yet. Add one below; you can add several, even two of the same kind.')}</p>`;
  return channels.map(ch => {
    const pc = publicChannel(ch); const kind = CH_NAME()[ch.type] || ch.type;
    const target = pc.masked.url || (ch.type === 'telegram' ? `chat ${pc.values.chat}` : ch.type === 'pushover' ? pc.values.user : ch.type === 'email' ? pc.values.to : '');
    return `<div class="set-chrow${ch.off ? ' off' : ''}" data-id="${esc(ch.id)}" data-type="${esc(ch.type)}">
      <div class="set-chmain"><b>${esc(pc.name || kind)}</b><small>${pc.name ? `${esc(kind)} · ` : ''}${esc(target)}</small></div>
      <label class="set-switch" title="${esc(t('On / off'))}"><input type="checkbox" class="set-chon" aria-label="${esc(t('{name} on', { name: pc.name || kind }))}"${ch.off ? '' : ' checked'}><span></span></label>
      <div class="set-chacts"><button type="button" class="act set-test">${t('Send a test')}</button><button type="button" class="act set-edit">${t('Edit')}</button><button type="button" class="linkish set-del">${t('Remove')}</button></div>
      <script type="application/json" class="set-chdata">${jsonData(pc)}</script>
    </div>`;
  }).join('');
}
// ---------- 新版本（lib/update.mjs）----------
// 顶栏的按钮：有新版本时显示「更新」，正在更新时转圈；点开是确认和进度的弹窗（app.js）
function updateButton() {
  const s = updateStatus();
  if (s.running) return `<button type="button" class="upd-top running" data-upd="open" aria-haspopup="dialog" title="${t('Updating FolioPier AI…')}">${ICON.upd}<span>${t('Updating…')}</span></button>`;
  if (!s.available || s.mode === 'off') return '';
  return `<button type="button" class="upd-top" data-upd="open" aria-haspopup="dialog" title="${esc(t('FolioPier AI {v} is available (you have {cur}).', { v: s.latest.version, cur: s.current }))}">${ICON.upd}<span>${t('Update')}</span><i class="upd-dot" aria-hidden="true"></i></button>`;
}
// 首页标题下的一条：上次更新的结果（夜里自动装的、命令行装的），点「知道了」收起。
// 「有新版本」不在这里，在图标栏底部的小点（updateButton）
function updateBar() {
  const s = updateStatus();
  const last = s.last && !s.last.seen && !s.running ? s.last : null;
  if (!last) return '';
  const cls = last.ok ? 'done' : 'failed';
  const text = last.ok ? t('FolioPier AI was updated to {v}.', { v: last.to }) : t('FolioPier AI could not update to {v}.', { v: last.to || '?' });
  const notes = last.ok ? last.human || [] : [last.error].filter(Boolean);
  const more = notes.length ? `<ul class="upd-notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
  const btns = `${last.ok && last.url ? `<a class="upd-link" href="${esc(last.url)}" target="_blank" rel="noopener">${t('What’s new')}</a>` : ''}<button type="button" class="upd-btn quiet" data-upd="seen">${t('OK')}</button>`;
  return `<div class="upd-bar upd-${cls}" id="upd-bar" role="status">${ICON.upd}<div class="upd-main"><span class="upd-t">${text}</span>${more}</div><div class="upd-acts">${btns}</div></div>`;
}

function versionCleanupSection() {
  const items = NAV();
  const projects = [...new Set(items.map(m => m.project))].sort((a, b) => dname(a).localeCompare(dname(b)));
  const keep = Number(readConfig().keepVersions || 5);
  return `<section class="set-sec" id="version-cleanup" tabindex="-1">
    <h2>${t('Version retention and cleanup')}</h2>
    <p class="set-hint">${t('Preview the versions and estimated space before deleting old versions. Cleanup runs only when you confirm it.')}</p>
    <form id="set-version-cleanup">
      <div class="set-grid2">
        <div class="set-field"><label for="s-cleanup-project">${t('Project')}</label><select id="s-cleanup-project" name="project" required><option value="">${t('Select a project')}</option>${projects.map(project => `<option value="${esc(project)}">${esc(dname(project))}</option>`).join('')}</select></div>
        <div class="set-field"><label for="s-cleanup-item">${t('Item')}</label><select id="s-cleanup-item" name="slug" disabled><option value="">${t('All items in the project')}</option>${items.map(m => `<option value="${esc(m.slug)}" data-project="${esc(m.project)}" hidden disabled>${esc(m.title)}</option>`).join('')}</select></div>
      </div>
      <div class="set-field"><label for="s-keep-versions">${t('Recent versions to keep per item')}</label><input type="number" id="s-keep-versions" name="keepVersions" min="1" max="10000" value="${esc(keep)}" data-auto required></div>
      <div class="set-actions"><button type="submit" class="act">${t('Preview cleanup')}</button></div>
      <p class="set-hint" role="status" data-prune-status></p>
      <div data-prune-result hidden>
        <div data-prune-lists></div>
        <button type="button" class="act" data-prune-apply>${t('Delete reviewed versions')}</button>
      </div>
    </form>
  </section>`;
}

function officePreviewSection() {
  return `<section class="set-sec" id="office-preview" tabindex="-1">
    <h2>${t('Office previews')}</h2>
    <p class="set-hint">${t('Check the preview tools and Chinese fonts on this computer. To rebuild a preview, open the document and choose Regenerate preview.')}</p>
    <button type="button" class="act" data-office-check>${t('Check preview setup')}</button>
    <div role="status" data-office-status class="set-hint"></div>
  </section>`;
}

function updateSection() {
  const s = updateStatus();
  const state = !s.canCheck ? t('FolioPier AI was not installed from a git checkout, so it cannot look for new versions. Reinstall from a clone to get updates.')
    : s.running ? t('Updating…')
    : s.available ? t('Version {v} is available.', { v: s.latest.version })
    : s.error ? t('Could not check: {err}', { err: s.error })
    : s.checkedAt ? t('Up to date. Last checked {when}.', { when: shortDate(s.checkedAt) }) : t('Not checked yet.');
  return `<section class="set-sec" id="update" tabindex="-1">
    <h2>${ICON.upd}${t('Updates')}</h2>
    <p class="set-hint">${t('FolioPier AI follows its official releases. About once an hour it asks the repository it was installed from whether there is a new one; nothing about you or your items is sent.')}</p>
    <p class="set-upd-state">${t('Installed: {v}', { v: esc(s.current) })} · <span>${esc(state)}</span>${s.available && s.latest.url ? ` <a href="${esc(s.latest.url)}" target="_blank" rel="noopener">${t('What’s new')}</a>` : ''}</p>
    <div class="set-field"><label for="s-umode">${t('When a new version comes out')}</label><select id="s-umode" name="updateMode" data-auto>${[['notify', t('Tell me; I update with one tap')], ['auto', t('Install it at night, between 3 and 5 am')], ['off', t('Do nothing')]].map(([v, l]) => `<option value="${v}"${s.mode === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    ${s.canCheck ? `<div class="set-upd-btns"><button type="button" class="act" data-upd="check"${s.running ? ' disabled' : ''}>${t('Check now')}</button>${s.available && s.canUpdate && !s.running ? `<button type="button" class="act upd-go" data-upd="open" aria-haspopup="dialog">${t('Update now')}</button>` : ''}</div>` : ''}
  </section>`;
}

function httpsAccessSettings({ networkUrl = baseUrl(), customNetworkUrl, networkUrlLocked, redirectEnabled }) {
  const address = esc(networkUrl + '/');
  return `<section class="set-sec" id="https-access" tabindex="-1" aria-labelledby="https-access-title">
    <h2 id="https-access-title">${t('HTTPS access')}</h2>
    <p>${t('Network address:')} <a class="settings-network" href="${address}">${address}</a>
      ${networkUrlLocked ? '' : `<button type="button" class="linkish" data-network-edit aria-controls="set-network-address" aria-expanded="false">${t('Edit address')}</button>`}
    </p>
    ${networkUrlLocked ? `<p class="set-hint">${t('The network address is managed by the server configuration.')}</p>` : `
    <form id="set-network-address" class="set-field" hidden>
      <label for="network-address">${t('Network address:')}</label>
      <input id="network-address" name="customNetworkUrl" type="url" inputmode="url" maxlength="2048" required autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="network-address-help network-address-status" value="${address}">
      <small id="network-address-help">${t('Use an address where you can already open this workbench. FolioPier AI will use it in new workbench links.')}</small>
      <div class="set-actions">
        <button type="submit" class="set-save">${t('Save')}</button>
        <button type="submit" class="act" data-network-reset formnovalidate${customNetworkUrl ? '' : ' hidden'}>${t('Use automatic address')}</button>
        <button type="button" class="act" data-network-cancel>${t('Cancel')}</button>
      </div>
    </form>
    <p class="set-hint" id="network-address-status" role="status" hidden></p>`}
    <label class="set-check"><input type="checkbox" name="httpsRedirect" data-auto${redirectEnabled !== false ? ' checked' : ''}>${t('Automatically use HTTPS when it is ready')}</label>
    <p class="set-hint">${t('HTTPS is used only after its certificate and both page and content connections pass verification. Otherwise your HTTP address stays available.')}</p>
    <p class="set-hint" data-https-state role="status">${t('Checking HTTPS. HTTP remains available.')}</p>
    <button type="button" class="act" data-https-check>${t('Retry connection')}</button>
  </section>`;
}

function notificationRulesSection() {
  const rules = notificationRules();
  const projects = [...new Set(NAV().map(m => m.project))].sort((a, b) => dname(a).localeCompare(dname(b)));
  const options = (selected, project = false) => [
    ...(project ? [['default', t('Follow event rules')]] : []),
    ['instant', t('Notify immediately')], ['summary', t('Daily summary only')], ['off', t('Off')],
  ].map(([mode, label]) => `<option value="${mode}"${mode === selected ? ' selected' : ''}>${label}</option>`).join('');
  return `<section class="set-sec">
    <h2>${t('Notification rules')}</h2>
    ${[['Publication', t('New documents and versions'), 'publication'], ['Review', t('Approvals and to-dos'), 'review'], ['Question', t('Unanswered questions'), 'question']]
      .map(([key, label, rule]) => `<div class="set-field"><label for="s-notify-${key}">${label}</label><select id="s-notify-${key}" name="notify${key}" data-auto>${options(rules[rule])}</select></div>`).join('')}
    <p class="set-hint">${t('Summary-only events appear in the daily summary when it is enabled below.')}</p>
    ${projects.length ? `<details class="set-project-notifications"><summary>${t('Rules by project')}</summary>
      <form id="set-notify-project">
        <div class="set-grid2">
          <div class="set-field"><label for="s-notify-project">${t('Project')}</label><select id="s-notify-project" name="project" required><option value="">${t('Select a project')}</option>${projects.map(project => `<option value="${esc(project)}" data-mode="${Object.hasOwn(rules.projects, project) ? rules.projects[project] : 'default'}">${esc(dname(project))}</option>`).join('')}</select></div>
          <div class="set-field"><label for="s-notify-project-mode">${t('Project notifications')}</label><select id="s-notify-project-mode" name="mode">${options('default', true)}</select></div>
        </div>
        <p class="set-hint">${t('Events turned off above stay off for all projects.')}</p>
        <button type="submit" class="act" disabled>${t('Save')}</button>
        <span class="set-hint" role="status"></span>
      </form>
    </details>` : ''}
  </section>
  <section class="set-sec">
    <h2>${t('Quiet hours')}</h2>
    <p class="set-hint">${t('Pause immediate notifications in the workbench time zone. Set two different times to enable quiet hours.')}</p>
    <div class="set-grid2">
      <div class="set-field"><label for="s-quiet-start">${t('Quiet hours start')}</label><input type="time" id="s-quiet-start" name="notifyQuietStart" value="${rules.quietStart}" data-auto></div>
      <div class="set-field"><label for="s-quiet-end">${t('Quiet hours end')}</label><input type="time" id="s-quiet-end" name="notifyQuietEnd" value="${rules.quietEnd}" data-auto></div>
    </div>
    <div class="set-field"><label class="set-check"><input type="checkbox" name="notifyQuietUrgent" data-auto${rules.quietUrgent ? ' checked' : ''}>${t('Allow questions, approvals and to-dos during quiet hours')}</label></div>
  </section>`;
}

export function settingsPage({ archiveDays, notify, timezone, configuredTimezone = '', webpush = { httpsUrl: '', devices: 0 }, prompts = {}, terminalSessions = {}, sessionOwner = true, networkAccess = {}, section }) {
  const dayOpts = [3, 7, 14, 30, 60, 90];
  if (archiveDays && !dayOpts.includes(archiveDays)) dayOpts.push(archiveDays);
  const opts = dayOpts.sort((a, b) => a - b).map(d => `<option value="${d}"${d === archiveDays ? ' selected' : ''}>${t('{n} day|{n} days', { n: d })}</option>`).join('') + `<option value="0"${archiveDays ? '' : ' selected'}>${t('Never archive automatically')}</option>`;
  // 添加、修改渠道用的表单（每种一个模板，页面上点「添加」或「改」时拿来用）。字段名就是 notify.mjs 里 CHANNELS 的字段
  const fld = (key, label, { kind = 'text', ph = '', short = false } = {}) => `<label class="set-sub${short ? ' short' : ''}"><span>${label}</span><input name="${key}" type="${kind}" ${kind === 'url' ? 'inputmode="url" ' : ''}autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(ph)}"></label>`;
  const sel = (key, label, options) => `<label class="set-sub short"><span>${label}</span><select name="${key}">${options.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></label>`;
  // 每种渠道的表单末尾带一份「怎么设置」的教程（lib/pushguide.mjs），点开才显示
  const tpl = (type, sub, fields, help, extra = '') => `<template id="tpl-${type}" data-name="${esc(CH_NAME()[type])}" data-sub="${esc(sub)}"><div class="set-edfields">${fields}</div><div class="set-edextra">${extra}</div><small class="set-help">${help}</small>${pushGuide(type)}</template>`;
  const TYPES = [['bark', t('iPhone app')], ['ntfy', t('iPhone and Android app')], ['telegram', t('a bot messages you')], ['pushover', t('iPhone and Android app, one-off purchase')], ['webhook', t('WeCom, Feishu, DingTalk, Slack or Discord')], ['email', t('through your own mailbox (SMTP)')]];
  const sub = Object.fromEntries(TYPES);
  const groups = [
    ['general', t('General'), ICON.gear],
    ['access', t('Access and sharing'), ICON.devices],
    ['sessions', t('Sessions and questions'), ICON.term],
    ['notifications', t('Notifications'), ICON.inbox],
    ['updates', t('Updates'), ICON.upd],
  ];
  const active = groups.some(([id]) => id === section) ? section : 'general';
  const categoryLabel = t('Settings category');
  const panel = (id, content) => `<section class="set-panel" data-settings-panel="${id}" aria-label="${esc(groups.find(([key]) => key === id)[1])}"${active === id ? '' : ' hidden'}>${content}</section>`;
  // 设置在同一个外壳里（图标栏的「设置」进入），五个分类放在内容区的左列；手机上换成下面的分类选择框
  const settingsRail = `<div class="settings-rail">
    <a class="settings-back" href="/">${SHELL_ICON.back}<span>${t('Back to workbench')}</span></a>
    <nav aria-label="${categoryLabel}">${groups.map(([id, label, icon]) => `<a data-settings-link data-settings-category="${id}" href="/settings?section=${id}"${active === id ? ' aria-current="page"' : ''}>${icon}<span>${label}</span></a>`).join('')}</nav>
  </div>`;
  const body = `<div class="settings-shell">
${settingsRail}
<div class="settings-main">
<header class="page-head"><div class="page-id"><h1 class="page-title">${t('Settings')}</h1></div></header>
<div class="set-form" id="set-form">
  <div class="settings-mobile set-field">
    <label for="settings-category">${categoryLabel}</label>
    <select id="settings-category">${groups.map(([id, label]) => `<option value="${id}"${id === active ? ' selected' : ''}>${label}</option>`).join('')}</select>
  </div>
  <div data-settings-save-errors></div>
  <template id="tpl-settings-save-error"><div class="set-save-error">
    <p role="status"></p>
    <button type="button" class="act" data-settings-error-open>${t('Go to setting')}</button>
    <button type="button" class="act" data-settings-error-retry>${t('Retry saving')}</button>
  </div></template>
${panel('general', `
  <p class="set-hint set-general-hint">${t('Changes save automatically.')}</p>
  <section class="set-sec">
    <h2>${ICON.devices}${t('This device')}</h2>
    <p class="set-hint">${t('Only for this browser. The command line and notifications keep the language chosen at install.')}</p>
    <div class="set-grid2">
      <div class="set-field"><label for="s-lang">${t('Language')}</label><select id="s-lang" name="lang">${[['zh', '中文'], ['en', 'English']].map(([v, l]) => `<option value="${v}"${lang() === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="set-field"><label for="s-theme">${t('Appearance')}</label><select id="s-theme" name="theme">${[['auto', t('Auto')], ['light', t('Light')], ['dark', t('Dark')]].map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
    </div>
  </section>
  ${sessionOwner ? `<section class="set-sec">
    <h2>${t('Workbench time zone')}</h2>
    <p class="set-hint">${t('Used for dates, daily summaries and scheduled updates.')}</p>
    <div class="set-field"><label for="s-timezone">${t('Time zone')}</label><select id="s-timezone" name="timezone" data-auto>
      <option value="">${t('Follow the hosting computer')}</option>
      ${[...new Set(['UTC', ...Intl.supportedValuesOf('timeZone'), ...(configuredTimezone ? [configuredTimezone] : [])])].sort().map(zone => `<option value="${esc(zone)}"${zone === configuredTimezone ? ' selected' : ''}>${esc(zone)}</option>`).join('')}
    </select></div>
  </section>` : ''}
  <section class="set-sec">
    <h2>${ICON.inbox}${t('Auto-archive')}</h2>
    <p class="set-hint">${t('Unread items older than this move to the archive and stop counting as unread. Nothing is deleted; archived items are one tap away.')}</p>
    <div class="set-field"><label for="s-days">${t('Archive unread items after')}</label><select id="s-days" name="autoArchiveDays" data-auto>${opts}</select></div>
  </section>
`)}
${panel('access', `
${isLanRequest() ? sharingSettingsSection({ lan: true }) : sessionOwner ? sharingSettingsSection() + shareDefaultsSettings() : ''}
${!isLanRequest() ? `<section class="set-sec"><h2>${ICON.devices}${t('Workbench access')}</h2><p>${t('On the computer running FolioPier AI:')} <a class="settings-local" href="${esc(localUrl())}/">${esc(localUrl())}/</a></p><p class="set-hint">${t('Save this local address as a bookmark on that computer. It works even when Tailscale is off. It does not open FolioPier AI on other devices.')}</p><p><button type="button" class="act reach-btn settings-access">${ICON.devices}<span>${t('Open on another device')}</span></button></p></section>` : ''}
${!isLanRequest() ? httpsAccessSettings(networkAccess) : ''}

`)}
${panel('sessions', `
  ${sessionOwner && !isLanRequest() ? `<p><a class="fp-btn" href="/#finish-setup">${t('Finish setup')}</a></p>` : ''}
  <section class="set-sec">
    <h2>${ICON.term}${t('Questions from your AI tools')}</h2>
    <p class="set-hint">${t('Connected agents can bring questions and approvals here. Where you can answer depends on the agent, its connection and the mode below. Phone reminders need a notification destination.')}</p>
    ${!notify.channels.some(channel => !channel.off) && !webpush.devices ? `<p class="set-hint">${t('Phone reminders are not configured.')} <a data-settings-link href="/settings?section=notifications#set-push">${t('Set up phone reminders')}</a></p>` : ''}
    <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsOn" data-auto${prompts.enabled !== false ? ' checked' : ''}><span>${t('Bring questions from your AI tools to FolioPier AI')}</span></label></div>
    <div class="set-field"><label for="s-pmode">${t('Claude Code choice questions and plan approvals')}</label><select id="s-pmode" name="promptsMode" data-auto>${[['parallel', t('Ask in the terminal and here at the same time')], ['hold', t('Ask here first; the terminal waits')]].map(([v, l]) => `<option value="${v}"${(prompts.mode || 'parallel') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div class="set-field"><label for="s-pcodex">${t('Codex choice questions')}</label><select id="s-pcodex" name="promptsCodex" data-auto>${[['parallel', t('Ask in Codex and here at the same time')], ['app', t('Ask in Codex first; remind me here if I do not answer')], ['hold', t('Ask here first; Codex waits')], ['cli-first', t('Ask in the Codex terminal first, then let me answer in either place')]].map(([v, l]) => `<option value="${v}"${(prompts.codexMode || 'parallel') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><p class="set-hint">${t('Use Codex native question tools. Supported desktop connections let you answer here too; if the connection is unavailable, keep answering in Codex.')}</p></div>
    <div data-cli-first-settings${prompts.codexMode === 'cli-first' ? '' : ' hidden'}>
      <div class="set-field"><label for="s-pcliwait">${t('Give the Codex terminal a head start')}</label><select id="s-pcliwait" name="promptsCliDelay" data-auto>${[30, 60, 120, 300].map(n => `<option value="${n}"${cliPromptDelay(prompts.cliDelay) === n ? ' selected' : ''}>${t('{n} seconds', { n })}</option>`).join('')}</select><p class="set-hint">${t('This applies to native choice questions in a supported Codex CLI session. The terminal stays open while the question is available here.')}</p></div>
      <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsCliBrowser" data-auto${prompts.cliOpenBrowser ? ' checked' : ''}><span>${t('Open the unanswered question in the default browser on this computer')}</span></label></div>
    </div>
    <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsChat" data-auto${prompts.chat !== false ? ' checked' : ''}><span>${t('Remind agents to use choice questions for decisions')}</span></label><p class="set-hint">${t('Claude Code can re-ask a question left in reply text. Codex gets a reminder before each turn.')}</p></div>
    <p class="set-hint"><a data-settings-link href="/settings?section=notifications#s-ppush">${t('Set phone reminders for unanswered questions')}</a></p>
  </section>
${sessionOwner ? `<section class="set-sec" id="terminal-sessions" tabindex="-1" aria-labelledby="terminal-sessions-title"><h2 id="terminal-sessions-title">${t('Terminal sessions')}</h2><p class="set-hint">${t('Private preview. Off by default. Conversation text is visible to devices that can open this workbench.')}</p><button type="button" class="linkish session-intro-replay" data-session-intro-open>${t('Learn about conversations')}</button><label class="set-check"><input type="checkbox" name="sessionsOn" data-auto${terminalSessions.enabled ? ' checked' : ''}>${t('Show terminal sessions')}</label><label class="set-check"><input type="checkbox" name="sessionsSend" data-auto${terminalSessions.send ? ' checked' : ''}>${t('Allow messages to connected agents')}</label><p class="set-hint">${t('Messages continue the original conversation using its existing command permissions.')}</p><p class="set-hint">${t('On macOS, allowing messages also lets FolioPier AI open the selected Codex conversation on this Mac. No message is sent until you press Send.')}</p><p data-session-open${terminalSessions.enabled ? '' : ' hidden'}><a href="/sessions">${t('Open session list')}</a></p></section>` : ''}
${sessionOwner ? `<section class="set-sec" data-image-storage><h2>${t('Conversation images')}</h2><p class="set-hint" data-image-storage-status>${t('Loading image storage…')}</p><p class="set-hint">${t('Queued and active deliveries are protected. Unused uploads expire after 30 days.')}</p><button type="button" class="act" data-image-clean="unused">${t('Clean unused uploads')}</button><details><summary>${t('Completed conversation images')}</summary><p class="set-hint">${t('Deleting completed attachments also removes their local files from conversation history. Active deliveries are kept.')}</p><button type="button" class="act" data-image-clean="completed">${t('Delete completed attachments')}</button></details></section>` : ''}
`)}
${panel('notifications', `
  <details class="set-sec set-fold" id="set-push" tabindex="-1" open>
    <summary><h2>${ICON.devices}${t('Notifications on your phone')}</h2><span class="set-sum">${esc(pushSummary(notify.channels, webpush.devices))}</span></summary>
    <div class="set-fold-body">
    <p class="set-hint">${t('A notification when an agent publishes something new or a question waits for you. Only titles and project names go through the push service; the content stays here. Add as many as you like.')}</p>
    <div class="set-chs" id="set-chs">${channelRows(notify.channels)}</div>
    <form class="set-ed" id="set-ed" hidden novalidate>
      <h3 class="set-edh"></h3>
      <p class="set-ed-state" role="status" aria-live="polite" hidden></p>
      <label class="set-sub"><span>${t('Name (optional)')}</span><input name="name" type="text" maxlength="40" autocomplete="off" placeholder="${esc(t('e.g. My iPhone'))}"></label>
      <div class="set-edbody"></div>
      <div class="set-ch-acts"><button type="submit" class="set-save">${t('Save')}</button><button type="button" class="act set-edtest">${t('Send a test')}</button><button type="button" class="linkish set-cancel">${t('Cancel')}</button></div>
    </form>
    <div class="set-adder"><button type="button" class="act set-add">+ ${t('Add a notification service')}</button>
      <div class="set-types" hidden><p class="set-hint">${t('Which one?')}</p>${TYPES.map(([type, s2]) => `<button type="button" class="set-type" data-type="${type}"><b>${esc(CH_NAME()[type])}</b><small>${esc(s2)}</small></button>`).join('')}</div>
    </div>
    ${tpl('bark', sub.bark, fld('url', t('Bark URL'), { kind: 'url', ph: 'https://api.day.app/…' }), t('iPhone: install the Bark app, copy the URL from its home screen, paste it here.'))}
    ${tpl('ntfy', sub.ntfy, fld('url', t('Topic URL'), { kind: 'url', ph: 'https://ntfy.sh/…' }), t('Install the ntfy app and subscribe to the same topic. Anyone who knows the topic can read it, so use a random one.'), `<button type="button" class="linkish set-gen">${t('Make a random topic')}</button>`)}
    ${tpl('telegram', sub.telegram, fld('token', t('Bot token'), { ph: '123456:ABC…' }) + fld('chat', t('Chat ID'), { ph: t('Fill in with the button below') }), t('In Telegram, message @BotFather, send /newbot and paste the token it gives you. Then send your new bot any message and tap “Find my chat ID”.'), `<button type="button" class="act set-tg">${t('Find my chat ID')}</button>`)}
    ${tpl('pushover', sub.pushover, fld('user', t('User key')) + fld('token', t('App API token')), t('Sign in at pushover.net: the User Key is on the front page; create an Application to get its API token.'))}
    ${tpl('webhook', sub.webhook, fld('url', t('Webhook URL'), { kind: 'url', ph: 'https://…' }) + fld('secret', t('Signing secret (optional)')), t('Add a bot to a group and paste its webhook URL; the service is recognised from the URL. If Feishu or DingTalk signing is on, paste the secret too. For a DingTalk keyword, use FolioPier AI.'))}
    ${tpl('email', sub.email, `<div class="set-grid">${fld('host', t('SMTP server'), { ph: 'smtp.gmail.com' })}${fld('port', t('Port'), { kind: 'number', ph: '465', short: true })}${sel('secure', t('Encryption'), [['tls', 'TLS (465)'], ['starttls', 'STARTTLS (587)']])}</div>${fld('user', t('Account'), { kind: 'email', ph: 'me@gmail.com' })}${fld('pass', t('Password'), { kind: 'password' })}<button type="button" class="linkish set-password" aria-pressed="false">${t('Show password')}</button>${fld('to', t('Send to'), { kind: 'email', ph: 'me@gmail.com' })}${fld('from', t('From (optional, defaults to the account)'), { kind: 'email' })}`, t('Sends from your own mailbox. Most mailboxes need an app password or authorisation code here, not your normal password; the guide below has the steps for Gmail, QQ, 163 and iCloud.'))}
    <details class="set-ch set-wp" data-type="webpush" data-https="${esc(webpush.httpsUrl)}"${webpush.devices ? ' open' : ''}>
      <summary><span class="set-ch-name">${t('Web push')}</span><span class="set-on"${webpush.devices ? '' : ' hidden'}>${t('{n} device|{n} devices', { n: webpush.devices })}</span><small>${t('no app needed; the browser shows it')}</small></summary>
      <div class="set-ch-body">
        <p class="set-wp-state">${webpush.httpsUrl ? '' : t('Needs HTTPS: turn it on for your tailnet in the Tailscale admin (DNS → HTTPS Certificates). FolioPier AI picks it up within a minute.')}</p>
        <div class="set-ch-acts"><button type="button" class="act set-wp-on" hidden>${t('Turn on for this device')}</button><button type="button" class="act set-wp-off" hidden>${t('Turn off for this device')}</button><button type="button" class="act set-wp-test">${t('Send a test')}</button></div>
        <small class="set-help">${t('iPhone: open the HTTPS address in Safari, Share → Add to Home Screen, open FolioPier AI from the home screen, then turn it on here.')}${webpush.httpsUrl ? ` <a href="${esc(webpush.httpsUrl)}/settings?section=notifications">${esc(webpush.httpsUrl)}</a>` : ''}</small>
        ${webpushGuide()}
      </div>
    </details>
    </div>
  </details>
  ${sessionOwner ? notificationRulesSection() : ''}
  <section class="set-sec">
    <h2>${t('Question reminders')}</h2>
    <div class="set-field"><label for="s-ppush">${t('When nobody answers, remind me on my phone')}</label><select id="s-ppush" name="promptsPush" data-auto>${[[0, t('Right away')], [30, t('After 30 seconds without an answer')], [60, t('After a minute without an answer')], [-1, t('Never')]].map(([v, l]) => `<option value="${v}"${Number(prompts.pushDelay ?? 30) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
  </section>
  <section class="set-sec">
    <h2>${ICON.todo}${t('Daily summary')}</h2>
    <p class="set-hint">${t('Once a day: how many new items, and what is waiting on you. Needs a notification service above.')}</p>
    <div class="set-field set-daily"><label class="set-check"><input type="checkbox" name="dailyOn" data-auto${notify.daily ? ' checked' : ''}><span>${t('Send every day at')}</span></label><input type="time" name="daily" aria-label="${t('Daily summary time')}" data-auto value="${esc(notify.daily || '21:00')}" step="60"><small data-summary-timezone>${esc(t('Time zone: {tz}', { tz: timezone }))}</small></div>
  </section>
`)}
${panel('updates', updateSection() + (sessionOwner ? officePreviewSection() + versionCleanupSection() : ''))}
</div>
</div>
</div>`;
  return layout({ title: `${t('Settings')} · ${BRAND_NAME}`, page: 'settings', nav: 'settings', body, crumbs: [{ text: t('Settings') }] });
}

// ---------- 终端里的提问：在这里答（见 lib/prompts.mjs、bin/agent-ask.mjs）----------
// 能不能在首页、/needs 上原地答：只放选择题和计划确认，而且只在提问页本身也能答的时候（第 5.2 节）。
// 局域网设备、只能在原客户端答的、原生 Codex 的答案正在投递或者等确认的、终端优先又连不上的，一律只给「去处理」链接。
// 这里只会比提问页更严，不会更松：答案照样走 POST /api/prompts/:id/answer 和它的全部检查。
export function canAnswerInline(p, { lan = isLanRequest() } = {}) {
  return Boolean(p && p.status === 'pending' && (p.kind === 'question' || p.kind === 'plan') && !p.appOnly
    && !(p.cliFirst && p.nativeFailure) && !p.nativeDelivery && !lan);
}

// 提问的表单部分：题目（或计划、命令）、连接提示、按钮和说明。提问页和首页的原地表单共用。
// 返回 { html, data }，data 就是提问页 #pr-data 里的内容（static/prompt-form.js 的 mountPromptForm 用它）。
// inline：首页 / needs 上的版本，计划放进限高的滚动框、旁边是「查看完整计划」，按钮用 ds.css 的样式，
// 连接提示不用 id（一页上可能有好几份），不放「改在终端里答」（完整页面上有）。
export function promptFormHtml(p, { inline = false } = {}) {
  const pending = p.status === 'pending';
  const nativeNotice = p.native && pending ? isLanRequest()
    ? t('Answer this native Codex question on the hosting computer or a trusted Tailscale connection.')
    : p.nativeDelivery?.state === 'queued'
      ? t('Your answer is queued. Codex will receive it when the original conversation is ready.')
      : p.nativeDelivery?.state === 'uncertain' || p.nativeDelivery?.state === 'dispatching'
      ? t('This answer is being sent or awaiting confirmation. Check the original Codex question; it will not be sent again automatically.')
      : '' : '';
  if (nativeNotice) p = { ...p, appOnly: true, answer: p.nativeDelivery?.candidate || p.answer };

  const cliOffline = p.cliFirst && p.nativeFailure;
  const dis = pending && !p.appOnly && !cliOffline ? '' : ' disabled'; // 只能在那边答的：题目照样显示，选项不能点
  let body = '';
  if (p.kind === 'question') {
    const ans = p.answer?.answers || {};
    body = p.questions.map((q, i) => {
      const a = ans[q.question]; const picked = new Set([].concat(a ?? []).map(String));
      const other = a != null ? [...picked].find(x => !q.options.some(o => o.label === x)) : '';
      const type = q.multiSelect ? 'checkbox' : 'radio';
      return `<fieldset class="ap-q pr-q" data-multi="${q.multiSelect ? 1 : 0}"><legend>${q.header ? `<span class="pr-chip">${esc(q.header)}</span>` : ''}${esc(q.question)}${q.multiSelect ? `<small class="pr-multi">${t('Pick any number')}</small>` : ''}</legend><div class="ap-body">${q.options.map(o => `<label class="ap-opt"><input type="${type}" name="q${i}" value="${esc(o.label)}"${picked.has(o.label) ? ' checked' : ''}${dis}><span class="ap-mark"></span><span class="ap-text"><b>${esc(o.label)}</b>${o.description ? `<small>${esc(o.description)}</small>` : ''}</span></label>`).join('')}<label class="ap-opt ap-other"><input type="${type}" name="q${i}" value="__other__"${other ? ' checked' : ''}${dis}><span class="ap-mark"></span><span class="ap-text"><b>${t('Other@@option')}</b><input type="text" class="ap-other-text" placeholder="${esc(t('Write your own answer'))}" value="${esc(other || '')}" autocomplete="off"${dis}></span></label></div></fieldset>`;
    }).join('');
  } else if (p.kind === 'plan') {
    const plan = inline ? `<div class="pr-plan fp-plan-peek" tabindex="0" role="region" aria-label="${esc(t('Plan'))}">${markdownHtml(p.plan, { idPrefix: `${p.id}-` })}</div><p class="fp-plan-full"><a href="/prompts/${esc(p.id)}">${t('View the full plan')}</a></p>` : `<div class="pr-plan">${markdownHtml(p.plan)}</div>`;
    body = `${plan}${pending ? `<label class="pr-fb"><span>${t('Want changes? Say what, then press “Ask for changes”.')}</span><textarea class="pr-feedback" rows="3"></textarea></label>` : p.answer?.feedback ? `<blockquote class="ap-closed-note">${esc(p.answer.feedback)}</blockquote>` : ''}`;
  } else {
    body = `${p.description ? `<p class="pr-desc">${esc(p.description)}</p>` : ''}<pre class="code pr-input"><code>${esc(p.input)}</code></pre>${pending && !p.appOnly ? `<label class="pr-fb"><span>${t('Reason, if you deny (optional)')}</span><textarea class="pr-reason" rows="2"></textarea></label>` : ''}`;
  }
  const tool = toolName(p.tool);
  const data = { id: p.id, kind: p.kind, status: p.status, native: Boolean(p.native), cliFirst: Boolean(p.cliFirst), questions: p.kind === 'question' ? p.questions.map(q => q.question) : [] };
  if (inline) {
    const btn = (cls, act, text, off = '') => `<button type="button" class="fp-btn${cls}" data-act="${act}"${off}>${text}</button>`;
    const btns = p.kind === 'question' ? `${btn(' fp-btn--primary', 'answer', t('Answer@@submit'), cliOffline ? ' disabled' : '')}${p.native ? btn('', 'reconnect', t('Reconnect Codex')) : ''}`
      : p.kind === 'plan' ? `${btn(' fp-btn--primary', 'approve', t('Go ahead with this plan'))}${btn('', 'revise', t('Ask for changes'))}`
      : ''; // 权限确认从不原地答（canAnswerInline），只给链接
    const note = p.cliFirst ? t('Codex is waiting for your answer in the terminal. The first answer accepted by Codex closes the question in both places.')
      : p.native ? t('Your question is saved. Reconnecting can open the original session on the hosting Mac; it never submits your choice.')
      : p.both ? t('{tool} is asking this in its own window at the same time. Answer wherever is handy; the other one closes.', { tool })
      : t('{tool} carries on as soon as you answer.', { tool });
    const connection = pending && p.native && !p.appOnly ? `<p class="pr-connection" data-pr-connection role="status" aria-live="polite"${p.nativeFailure ? '' : ' hidden'}>${p.nativeFailure ? esc(nativeFailureMessage(p.nativeFailure.reason)) : ''}</p><p class="pr-connection" data-pr-web-first${p.nativeFailure?.reason === 'app_ipc_offline' ? '' : ' hidden'}><a href="/settings#s-pcodex">${t('Set up web-first answers for future questions')}</a></p>` : '';
    return { html: `<div class="fp-pr-body">${body}</div>${connection}<p class="fp-needs-msg" data-pr-status role="status" aria-live="polite" hidden></p><div class="pr-acts fp-pr-acts">${btns}<small class="fp-pr-note">${esc(note)}</small></div>`, data };
  }
  const btns = p.kind === 'question' ? `<button type="button" class="pr-go" data-act="answer"${cliOffline ? ' disabled' : ''}>${t('Submit')}</button>${p.native ? `<button type="button" class="pr-alt" data-act="reconnect">${t('Reconnect Codex')}</button>` : ''}`
    : p.kind === 'plan' ? `<button type="button" class="pr-go" data-act="approve">${t('Go ahead with this plan')}</button><button type="button" class="pr-alt" data-act="revise">${t('Ask for changes')}</button>`
    : `<button type="button" class="pr-go" data-act="allow">${t('Allow')}</button>${p.suggestions?.length ? `<button type="button" class="pr-alt" data-act="always">${t('Always allow this')}</button>` : ''}<button type="button" class="pr-alt pr-deny" data-act="deny">${t('Deny')}</button>`;
  const html = `<div class="sheet pr-sheet"><article class="prose">${body}</article></div>
${pending && p.native && !p.appOnly ? `<p id="pr-connection" class="pr-connection" role="status" aria-live="polite"${p.nativeFailure ? '' : ' hidden'}>${p.nativeFailure ? esc(nativeFailureMessage(p.nativeFailure.reason)) : ''}</p><p class="pr-connection" data-pr-web-first${p.nativeFailure?.reason === 'app_ipc_offline' ? '' : ' hidden'}><a href="/settings#s-pcodex">${t('Set up web-first answers for future questions')}</a></p>` : ''}
${pending ? (nativeNotice ? `<p class="pr-note pr-app" role="status">${esc(nativeNotice)}</p>` : p.appOnly ? `<p class="pr-note pr-app">${p.tool === 'claude' && p.kind === 'permission' ? t('Approve or deny this request in the main Claude Code session.') : t('{tool} is asking this in its own window. Answer it there; this page closes by itself once you do. ({tool} cannot take an answer from here.)', { tool })}</p>`
  : p.both ? `<div class="pr-acts">${btns}</div><p class="pr-note">${p.cliFirst ? t('Codex is waiting for your answer in the terminal. The first answer accepted by Codex closes the question in both places.') : p.native ? t('Your question is saved. Reconnecting can open the original session on the hosting Mac; it never submits your choice.') : t('{tool} is asking this in its own window at the same time. Answer wherever is handy; the other one closes.', { tool })}</p>`
  : `<div class="pr-acts">${btns}<button type="button" class="pr-back" data-act="release">${t('Answer in {tool} instead', { tool })}</button></div><p class="pr-note">${t('Until you answer here, {tool} waits. “Answer in {tool} instead” hands the question back to it.', { tool })}</p>`) : ''}`;
  return { html, data };
}

export function promptPage(p, { embedded = false } = {}) {
  const { html, data } = promptFormHtml(p);
  const pending = p.status === 'pending';
  const when = iso => `<time datetime="${esc(iso)}">${fullTime(iso)}</time>`;
  const tool = toolName(p.tool);
  const done = p.answer ? (p.kind === 'plan' ? (p.answer.approve ? t('approved the plan') : t('asked for changes')) : p.kind === 'permission' ? ({ allow: t('allowed it'), always: t('allowed it from now on'), deny: t('denied it') })[p.answer.decision] : '') : '';
  const status = pending ? '' : `<div class="pr-status pr-${esc(p.status)}">${p.status === 'answered' ? `${t('Answered here')} · ${when(p.answeredAt)}${done ? ` · ${esc(done)}` : ''}` : p.status === 'released' ? `${t('Sent back to {tool}', { tool })} · ${when(p.endedAt)}` : p.status === 'terminal' ? `${t('Answered in {tool}', { tool })} · ${when(p.endedAt)}` : `${p.nativeFailure?.reason === 'question_rejected' ? esc(nativeFailureMessage('question_rejected')) : t('Cancelled in {tool}, or it stopped waiting', { tool })} · ${when(p.endedAt)}`}</div>`;
  const page = `<div class="pr-page">
<header class="page-head pr-head">
  <div class="page-id">
    <h1 class="page-title">${esc(promptHead(p))}</h1>
    <p class="pr-meta"><a href="${esc(projectPath(p.project))}">${esc(dname(p.project))}</a><b aria-hidden="true">·</b>${agentTag(p.tool, true)}<b aria-hidden="true">·</b>${when(p.at)}</p>
  </div>
</header>
${status}
${html}
</div>
<script type="application/json" id="pr-data">${jsonData(data)}</script>`;
  return layout({ title: `${promptHead(p)} · ${BRAND_NAME}`, page: 'prompt', nav: 'needs', body: page, crumbs: [{ text: dname(p.project), href: projectPath(p.project) }, { text: t('Question from {tool}', { tool }) }], data: { project: p.project, ...(embedded ? { 'cli-prompt-embed': '1' } : {}) } });
}

export function notFoundPage(msg = t('Page not found.')) {
  return layout({ title: `${t('Not found')} · ${BRAND_NAME}`, page: 'missing', body: `<section class="fp-empty fp-missing">${ICON.doc}<h2>${esc(msg)}</h2><a class="fp-btn" href="/">${t('Back to home')}</a></section>` });
}

// ---------- 条目页 ----------
// 目录：电脑上在左栏（articleviews.mjs 的 docLeftPane），手机上在底部工具栏「目录」打开的弹出层里（contentsTabs）

// JSON 放进 <script type="application/json">，防止 </script> 截断
const jsonData = o => JSON.stringify(o).replace(/</g, '\\u003c');

// 正文第一个大标题和页面标题说的是一回事就不再显示：去掉标点空格后一样、一个包含另一个，或者大部分字相同（agent 常常多写个前缀、换个标点）。
// 工作台文档页和公网分享阅读页共用；分享页给正文锚点加了 idPrefix（shared-），目录项里的 id 没有前缀
export function withoutRepeatedTitle(rendered, title, idPrefix = '') {
  const norm = x => String(x).replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const pairs = x => { const out = new Map(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); out.set(k, (out.get(k) || 0) + 1); } return out; };
  // a 是正文标题、b 是页面标题：正文标题比页面标题长很多时（多写了内容）就留着
  const similar = (a, b) => { if (!a || !b) return false; if (a === b || (b.includes(a) && a.length >= b.length * 0.6) || (a.includes(b) && a.length <= b.length + 8)) return true; const A = pairs(a), B = pairs(b); let n = 0; for (const [k, c] of A) n += Math.min(c, B.get(k) || 0); return (2 * n) / (Math.max(1, a.length - 1) + Math.max(1, b.length - 1)) >= 0.75; };
  const m = rendered.html.match(/^(<article class="prose">(?:<details class="frontmatter">[\s\S]*?<\/details>)?)<h1 id="([^"]*)">([\s\S]*?)<\/h1>\n?/);
  if (!m || !similar(norm(m[3]), norm(title))) return rendered;
  return { ...rendered, html: m[1] + rendered.html.slice(m[0].length), toc: rendered.toc.filter((x, i) => !(i === 0 && x.depth === 1 && idPrefix + x.id === m[2])) };
}

// The public reader can use this same shell with its approved file links only.
export function fileNavigation(tabs, id = 'document-files') {
  return `<div class="file-nav" data-file-nav>
    <button type="button" class="file-nav-step" data-file-step="-1" aria-controls="${esc(id)}" aria-label="${t('Previous files')}"><span aria-hidden="true">‹</span></button>
    <nav class="tabs" id="${esc(id)}" tabindex="0" aria-label="${t('Files')}">${tabs}</nav>
    <button type="button" class="file-nav-step" data-file-step="1" aria-controls="${esc(id)}" aria-label="${t('Next files')}"><span aria-hidden="true">›</span></button>
    <input type="range" class="file-nav-scroll" min="0" max="1000" value="0" step="1" aria-controls="${esc(id)}" aria-label="${t('File navigation position')}">
  </div>`;
}

export function itemPage(meta, ver, rel, rendered, gallery, { fileEntry, mode, responses = { approvals: [], comments: [] }, approvalSummary = '', mdText = '', diff = null, diffable = false, todos = null, articleSessions = null, conversationScope = null, conversationReason = null } = {}) {
  const l = latest(meta);
  const isLatest = ver.v === l.v;
  const p = meta.project, s = meta.slug;
  const reviewVersions = (responses.commentReviews || []).map(review => review.targetVersion);
  const reviewVersion = reviewVersions.includes(ver.v) ? ver.v : reviewVersions.reduce((max, v) => Math.max(max, v), 0);
  const files = ver.files;
  const vq = isLatest ? '' : `v=${ver.v}&`;
  const DOC_KINDS = new Set(['md', 'pdf', 'html', 'docx', 'doc', 'slides', 'sheet', 'table']);
  const viewable = files.filter(f => VIEWABLE.has(f.kind) && !f.path.startsWith('_') && (f.path === ver.main || !f.path.includes('/') || DOC_KINDS.has(f.kind)))
    .sort((a, b) => (b.path === ver.main) - (a.path === ver.main));
  const tabs = viewable.length > 1 && !gallery
    ? viewable.map(f => `<a class="tab${f.path === rel ? ' on' : ''}"${f.path === rel ? ' aria-current="page"' : ''} title="${esc(f.path)}" href="${esc(itemPath(p, s))}?${vq}f=${encodeURIComponent(f.path)}"><span class="tab-kind">${esc(kindLabel(f.kind))}</span><span class="tab-name">${esc(f.path)}</span></a>`).join('')
    : '';
  const raw = rawPath(p, s, ver.v, rel);
  const allFiles = files.length > 1 ? `<ul class="files">${files.map(f => {
    const href = VIEWABLE.has(f.kind) && f.kind !== 'image' ? `${itemPath(p, s)}?${vq}f=${encodeURIComponent(f.path)}` : rawPath(p, s, ver.v, f.path);
    return `<li><a href="${esc(href)}">${esc(f.path)}</a><span>${fmtSize(f.size)}</span></li>`;
  }).join('')}</ul>` : '';
  const mixedAgents = new Set(meta.versions.map(x => x.agent || '')).size > 1;
  const prevOf = x => { const i = meta.versions.findIndex(y => y.v === x.v); return i > 0 ? meta.versions[i - 1] : null; };
  const versionReview = ['table','sheet','image','pdf'].includes(kindOf(rel));
  const compareLink = (a, b) => versionReview
    ? `/workflow/${encodeURIComponent(p)}/compare?${new URLSearchParams({ slug: s, file: rel, v: b.v, base: a.v }).toString().replaceAll('&', '&amp;')}`
    : `${esc(itemPath(p, s))}?v=${b.v}&amp;diff=${a.v}&amp;f=${encodeURIComponent(rel)}`;
  const versions = meta.versions.length > 1 ? `<ol class="versions">${[...meta.versions].reverse().map(x => `<li class="${x.v === ver.v ? 'on' : ''}"><a href="${esc(itemPath(p, s))}${x.v === l.v ? '' : `?v=${x.v}`}"><b>v${x.v}</b><time>${fullTime(x.time)}</time><span>${esc(x.note || x.title)}</span>${mixedAgents ? agentTag(x.agent) : ''}</a>${(diffable || versionReview) && prevOf(x) ? `<a class="vd" href="${compareLink(prevOf(x), x)}">${t('Compare')}</a>` : ''}</li>`).join('')}</ol>` : '';
  const oldBanner = isLatest ? '' : `<div class="banner old-banner">${t('You are viewing an old version, v{v}.', { v: ver.v })}<a href="${esc(itemPath(p, s))}">${t('See the latest, v{v}', { v: l.v })}</a></div>`;
  // 上次看过旧版本：告诉你之后改了什么，并能一键回去对比
  const rs = readState(meta);
  const since = isLatest && rs.updated ? meta.versions.filter(x => x.v > rs.seen) : [];
  const seenBanner = since.length ? `<div class="banner seen-banner"><p>${t('You last saw {v}. It has changed {n} time since.|You last saw {v}. It has changed {n} times since.', { v: `<b>v${rs.seen}</b>`, n: since.length })}${diffable && meta.versions.some(x => x.v === rs.seen) ? `<a href="${esc(itemPath(p, s))}?diff=${rs.seen}&amp;f=${encodeURIComponent(rel)}">${t('See what changed')}</a>` : ''}${meta.versions.some(x => x.v === rs.seen) ? `<a href="${esc(itemPath(p, s))}?v=${rs.seen}">${t('Back to v{v}', { v: rs.seen })}</a>` : ''}</p>${since.some(x => x.note) ? `<ul>${since.map(x => `<li><b>v${x.v}</b>${esc(x.note || x.title)}</li>`).join('')}</ul>` : ''}</div>` : '';
  const label = kindLabel(kindOf(rel));
  const fq = `${esc(itemPath(p, s))}?${vq}f=${encodeURIComponent(rel)}`;
  const modeSwitch = fileEntry?.preview && kindOf(rel) === 'docx' && !rendered?.officeTextFallback
    ? `${mode === 'text' ? `<a href="${fq}">${t('Layout view')}</a>` : `<a href="${fq}&amp;mode=text">${t('Text view')}</a>`}`
    : '';
  // 「重新生成版式预览」在工具栏的「⋯」里（第 5.6 节）；这里只留问题说明、设置入口和重新生成的结果
  const previewMaintenance = !isLanRequest() && OFFICE_CONVERT.has(fileEntry?.kind) ? `<div class="doc-preview-maintenance"
    data-office-preview="${esc(JSON.stringify({ project: p, slug: s, v: ver.v, file: rel, publication: publicationKey(ver) }))}">
    ${rendered?.officeTextFallback ? `<p class="set-hint">${t('The layout preview could not show this document correctly.')}</p>` : !fileEntry.preview ? `<p class="set-hint">${t('No layout preview is available for this file.')}</p>` : ''}
    <a href="/settings?section=updates#office-preview">${t('Preview setup')}</a>
    <span class="set-hint" role="status" data-office-result></span>
    <a href="${esc(itemPath(p, s))}?v=${ver.v}&amp;f=${encodeURIComponent(rel)}" data-office-reopen hidden>${t('Open updated preview')}</a>
  </div>` : '';
  const publication = `<dl class="publication-details">
    <div><dt>${t('Content type')}</dt><dd>${esc(catLabel(ver.category || 'other'))}</dd></div>
    <div><dt>${t('File format')}</dt><dd>${gallery ? t('{n} image|{n} images', { n: files.filter(f => f.kind === 'image').length }) : esc(label)}</dd></div>
    ${ver.host ? `<div><dt>${t('Publishing device')}</dt><dd>${esc(ver.host)}</dd></div>` : ''}
    ${ver.cwd ? `<div><dt>${t('Published from')}</dt><dd><code>${esc(shortHome(ver.cwd))}</code></dd></div>` : ''}
    ${ver.sources?.length ? `<div><dt>${t('Original paths')}</dt><dd><ul class="sources">${ver.sources.map(x => `<li><code>${esc(shortHome(x))}</code></li>`).join('')}</ul></dd></div>` : ''}
  </dl>`;
  // 控件始终留在同一行组，展开内容统一排在下面，避免点开后按钮跳行。
  const panels = [
    ...(versions ? [{ id: 'versions', label: t('Version history'), count: meta.versions.length, html: versions }] : []),
    ...(allFiles ? [{ id: 'files', label: t('File list'), count: files.length, html: allFiles }] : []),
    { id: 'publication', label: t('Publication details'), html: publication },
  ];
  const inspector = `<div class="doc-inspector"><div class="doc-detail-controls" role="group" aria-label="${t('Document details')}">${panels.map(x => `<button type="button" class="doc-detail-toggle" id="detail-toggle-${x.id}" aria-controls="detail-${x.id}" aria-expanded="${!isLatest && x.id === 'versions'}">${x.label}${x.count ? ` <span class="detail-count">${x.count}</span>` : ''}</button>`).join('')}</div>${panels.map(x => `<section class="doc-detail-panel" tabindex="0" id="detail-${x.id}" aria-labelledby="detail-toggle-${x.id}"${!isLatest && x.id === 'versions' ? '' : ' hidden'}>${x.html}</section>`).join('')}</div>`;
  if (rendered && !gallery && rendered.kind === 'md') rendered = withoutRepeatedTitle(rendered, ver.title);
  const tocItems = rendered && !gallery && !diff ? rendered.toc : [];
  // 「问 Codex」这类说法跟着发布这份文档的 Agent 走；不认识的工具就叫 Agent
  const askLabel = t('Ask {agent}', { agent: agentInfo(ver.agent)?.known ? agentInfo(ver.agent).name : t('Agent') });
  const acceptanceHref = `/workflow/${encodeURIComponent(p)}/acceptance?slug=${encodeURIComponent(s)}&v=${ver.v}`;
  const handoffHref = `/workflow/${encodeURIComponent(p)}/handoff?slug=${encodeURIComponent(s)}&v=${ver.v}`;
  const review = [{ href: acceptanceHref, label: t('Acceptance checklist'), icon: ICON.checklist }, { href: handoffHref, label: t('Create a handoff card'), icon: ICON.handoff }];
  const companion = articleSessions !== null ? articleSidebar({ sessions: articleSessions, toc: tocItems, review, project: p, slug: s, ver, file: rel, scope: conversationScope, reason:conversationReason, agentIcons: { codex: agentIcon('codex'), claude: agentIcon('claude') }, icons: { toc: ICON.toc, expand: ICON.expand, hide: ICON.panelRight }, askLabel }) : null;
  // 版本对比按行排，用满正文栏的宽度，不受阅读栏宽限制
  const wide = gallery || rendered?.wide || Boolean(diff);
  const bare = gallery || rendered?.bare;
  const content = diff
    ? `<div class="diff-head"><span>${t('Changes from v{a} to v{b}', { a: diff.fromV, b: diff.toV })}</span>${diff.limited ? '' : `<b class="diff-n add">+${diff.added}</b><b class="diff-n del">−${diff.removed}</b>`}<a href="${esc(itemPath(p, s))}${isLatest ? '' : `?v=${ver.v}`}">${t('Back to the document')}</a></div>${diff.html}${diff.limited ? `<p class="diff-versions">${[diff.fromV, diff.toV].map(v => `<a class="act" href="${esc(itemPath(p, s))}?v=${v}&amp;f=${encodeURIComponent(rel)}">${t('Read v{v}', { v })}</a>`).join(' ')}</p>` : ''}`
    : gallery
    ? `<div class="gallery">${files.filter(f => f.kind === 'image').map(f => { const u = rawPath(p, s, ver.v, f.path); return `<figure class="shot"><a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="${esc(f.path)}" loading="lazy" decoding="async"></a><figcaption>${esc(f.path)}</figcaption></figure>`; }).join('')}</div>`
    : rendered.html;
  const needs = rendered?.needs || {};
  const pinned = Boolean(PINS().items[`${p}/${s}`]);
  // 对比版本：先和上一版比；看的是第一版时和下一版比
  const vIndex = meta.versions.findIndex(x => x.v === ver.v);
  const comparePair = !(diffable || versionReview) ? null : prevOf(ver) ? [prevOf(ver), ver] : meta.versions[vIndex + 1] ? [ver, meta.versions[vIndex + 1]] : null;
  const compareTo = comparePair && (comparePair[0] === ver ? comparePair[1] : comparePair[0]);
  // 工具栏（第 5.6 节）：置顶、标为未读、归档、打印四个图标，一个「分享」，一个「⋯」。
  // 「⋯」里是低频操作；电脑上左栏已有的（版本记录、文件列表、对比）在菜单里只给手机用（.fp-phone-only）。
  // 手机上置顶和「分享」仍是顶栏里的图标，一下就能点到（第 5.11 节）；标为未读、归档、打印收进「⋯」：
  // doc.css 把 .fp-doc-acts 画成「⋯」下面的菜单，这三个按钮是菜单的前几行，置顶、分享和「⋯」固定在顶栏右侧
  // （验收清单和交接卡在手机上是「目录」弹出层的第二个标签页，第 5.11 节）
  const printable = !gallery && ['md', 'docx', 'text', 'code', 'json', 'table'].includes(rendered?.kind);
  const tool = (name, cls, label, icon, extra = '') => `<button type="button" class="act icon ${cls}" data-tool="${name}" aria-label="${esc(label)}" title="${esc(label)}"${extra}>${icon}</button>`;
  const officeTools = !isLanRequest() && OFFICE_CONVERT.has(fileEntry?.kind);
  const actions = `<div class="doc-actions fp-doc-acts" role="group" aria-label="${t('Document actions')}">
    ${pinButton('item', `${p}/${s}`, pinned, { attrs: ' data-tool="pin"' })}
    ${tool('unread', 'read-toggle', t('Mark as unread'), ICON.mail)}
    ${tool('archive', 'arch-btn', rs.archived ? t('Unarchive') : t('Archive'), ICON.archive, ` data-archived="${rs.archived ? 1 : 0}" aria-pressed="${rs.archived ? 'true' : 'false'}"`)}
    ${tool('print', 'print-btn', printable ? t('Print or save as PDF') : t('This file type cannot be printed here. Open the original file to print it.'), ICON.printer, printable ? '' : ' aria-disabled="true"')}
    ${!isLanRequest() ? sharingButton({ icon: ICON.share, tool: true }) : ''}
    <button type="button" class="act icon more-btn" data-tool="more" aria-label="${t('More')}" title="${t('More')}" aria-haspopup="true" aria-expanded="false" aria-controls="doc-more">${ICON.dots}</button>
    <div class="doc-more" id="doc-more">
    ${reviewVersion ? `<a class="act" href="${esc(commentReviewPath(p, s, reviewVersion))}">${ICON.comment}<span>${t('Comment reviews')}</span></a>` : ''}
    ${rendered?.kind === 'html' ? `<button type="button" class="act fs-btn" title="${t('Full screen (Esc to exit)')}">${ICON.expand}<span>${t('Full screen')}</span></button>` : ''}
    ${gallery ? '' : `<a class="act" href="${esc(raw)}"${ACTIVE_RE.test(rel) ? ' data-isolated' : ''} target="_blank" rel="noopener">${ICON.ext}<span>${t('Open original file')}</span></a><a class="act" href="${esc(raw)}" download>${ICON.down}<span>${t('Download')}</span></a>`}
    ${panels.filter(x => x.id !== 'publication').map(x => `<button type="button" class="act fp-phone-only" data-detail-open="${x.id}" aria-controls="detail-${x.id}">${x.id === 'versions' ? ICON.upd : ICON.folder}<span>${x.label}</span><em>${x.count}</em></button>`).join('')}
    <button type="button" class="act" data-detail-open="publication" aria-controls="detail-publication">${ICON.doc}<span>${t('Publication details')}</span></button>
    ${officeTools ? `<button type="button" class="act" data-office-regenerate>${ICON.upd}<span>${t('Regenerate preview')}</span></button>` : ''}
    ${comparePair && !diff ? `<a class="act fp-phone-only" href="${compareLink(...comparePair)}">${ICON.code}<span>${t('Compare with v{v}', { v: compareTo.v })}</span></a>` : ''}
    </div>
  </div>`;
  const kindIcon = k => ({ table: ICON.table, sheet: ICON.table, image: ICON.image, html: ICON.globe, code: ICON.code, json: ICON.code, slides: ICON.slides, video: ICON.play, audio: ICON.play })[k] || ICON.doc;
  const openCount = openComments(responses).length;
  const commentHint = companion ? t('No comments yet. Select a passage in the document to comment on it or send it to {agent}.', { agent: agentInfo(ver.agent)?.known ? agentInfo(ver.agent).name : t('your agent') }) : t('No comments yet. Select a passage in the document to comment on it.');
  const left = docLeftPane({
    files: files.filter(f => !f.path.startsWith('_')).map(f => ({
      name: f.path, icon: kindIcon(f.kind), meta: `${kindLabel(f.kind)} · ${fmtSize(f.size)}`, current: !gallery && f.path === rel,
      href: VIEWABLE.has(f.kind) && f.kind !== 'image' ? `${itemPath(p, s)}?${vq}f=${encodeURIComponent(f.path)}` : rawPath(p, s, ver.v, f.path),
    })),
    versions: {
      items: [...meta.versions].reverse().map(x => ({ v: x.v, href: `${itemPath(p, s)}${x.v === l.v ? '' : `?v=${x.v}`}`, time: x.time, when: fullTime(x.time), label: x.note || x.title, agent: x.agent ? toolName(x.agent) : '', current: x.v === ver.v })),
      compare: comparePair ? { href: compareLink(...comparePair).replaceAll('&amp;', '&'), label: t('Compare with v{v}', { v: compareTo.v }) } : null,
      reason: meta.versions.length > 1 ? t('This file type cannot be compared between versions.') : t('Only one version, so there is nothing to compare yet. When the agent publishes again, v2 appears here with a comparison.'),
    },
    toc: tocItems,
    checklists: [review[0]],
    handoffs: [review[1]],
    comments: { open: openCount, hint: commentHint },
  });
  // 手机：底部工具栏和它打开的弹出层（第 5.6、5.11、5.12 节）
  const short = agentInfo(ver.agent)?.known ? (agentInfo(ver.agent).short || agentInfo(ver.agent).name) : t('Agent');
  const bar = docBar({ rail: Boolean(companion), comments: openCount, ask: companion ? { label: askLabel, short: t('Ask {agent}', { agent: short }) } : null, icons: { toc: ICON.toc, comments: ICON.edit, ask: ICON.comment } });
  const sheets = docSheets({ toc: companion ? null : tocItems, review, comments: { open: openCount, hint: commentHint } });
  const crumbs = `<nav class="fp-doc-crumbs" aria-label="${t('Breadcrumb')}"><a href="${esc(projectPath(p))}">${esc(dname(p))}</a><i aria-hidden="true">/</i><span>${esc(ver.title)}</span></nav>`;
  const metaSep = '<i class="doc-meta-sep" aria-hidden="true">·</i>';
  const body = `
<div class="fp-doc fp-read doc-page${companion ? ' has-companion' : ''}${wide ? ' wide' : ''}">
  ${left}
  <div class="fp-doc-main doc-main">
    <div class="fp-doc-tools">
      <a class="fp-doc-back" href="${esc(projectPath(p))}" aria-label="${esc(t('Back to {project}', { project: dname(p) }))}" title="${esc(t('Back to {project}', { project: dname(p) }))}">${SHELL_ICON.back}</a>
      <button type="button" class="fp-doc-left-toggle" data-doc-left-toggle aria-controls="doc-left" aria-expanded="true" aria-label="${t('Hide document panel')}" title="${t('Hide document panel')}">${ICON.panel}</button>
      ${crumbs}
      ${actions}
      ${bar}
    </div>
    <article class="fp-doc-paper">
    <header class="doc-head">
      <h1 class="doc-title">${esc(ver.title)}</h1>
      <div class="doc-meta"><a class="doc-meta-proj" href="${esc(projectPath(p))}">${esc(dname(p))}</a>${metaSep}<span class="doc-meta-field"><span class="fp-vh">${t('Version')}</span><span class="ver-badge${isLatest ? '' : ' old'}">v${ver.v}</span></span>${metaSep}<span class="doc-meta-field"><span class="fp-vh">${t('Published')}</span><time data-rel datetime="${esc(ver.time)}" title="${esc(fullTime(ver.time))}">${fullTime(ver.time)}</time></span>${ver.agent ? `${metaSep}<span class="doc-meta-field"><span class="fp-vh">${t('Publishing tool')}</span>${agentTag(ver.agent, true)}</span>` : ''}${modeSwitch ? `${metaSep}${modeSwitch}` : ''}</div>
      ${inspector}
      ${previewMaintenance}
      ${ver.note || oldBanner || seenBanner || tabs ? `<div class="doc-rest">
        ${ver.note ? `<p class="doc-note">${esc(ver.note)}</p>` : ''}
        ${oldBanner}${seenBanner}
        ${tabs ? fileNavigation(tabs) : ''}
      </div>` : ''}
    </header>
    ${!isLanRequest() ? sharingItemPanel(meta, ver, rel) : ''}
    ${todos ? todoBar(meta, ver, todos) : ''}
    <div class="sheet kind-${gallery ? 'gallery' : esc(rendered.kind)}${bare ? ' bare' : ''}">${content}</div>
    <div class="fp-doc-margin" data-doc-margin aria-hidden="true"></div>
    ${needs.approval && rel === ver.main ? approvalForm(meta, ver, isLatest, responses, approvalSummary, mdText) : ''}
    ${(todos || needs.approval) && rel === ver.main ? `<script type="application/json" id="ask-data">${jsonData({ id: `${p}/${s}`, v: ver.v, latest: isLatest, asks: (responses.asks || []).filter(a => a.v <= ver.v) })}</script>` : ''}
    ${commentsPanel(meta, ver, rel, responses, rendered?.kind === 'md')}
    </article>
  </div>
  ${companion ? companion.rail : ''}
  ${sheets}
</div>`;
  return layout({
    title: `${ver.title} · ${dname(p)} · ${BRAND_NAME}`, body, page: 'item', nav: isAction(meta) ? 'needs' : 'arrivals',
    crumbs: [{ text: dname(p), href: projectPath(p) }, { text: ver.title }],
    data: { project: p, slug: s, id: `${p}/${s}`, seen: rs.seen, version: ver.v, latest: isLatest ? '1' : '0', 'session-send': readConfig().terminalSessions?.enabled && readConfig().terminalSessions?.send && !isLanRequest() ? '1' : '0', mermaid: needs.mermaid ? '1' : '0', pdf: needs.pdf ? '1' : '0' },
  });
}
