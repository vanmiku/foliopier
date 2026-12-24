import { notificationRules } from './notification-rules.mjs';
import { iconSvg, spriteHtml } from './icons.mjs';
import { BRAND_NAME, LOGO, THEME_COLOR, THEME_COLOR_DARK } from './brand.mjs';
import { articleSidebar, fileTabs, docBar, docSheets, commentSendBar, versionChanges, firstChangedFile, versionPopover, tocPopover } from './articleviews.mjs';
import { sharingButton, sharingItemPanel, sharingSettingsSection, shareDefaultsSettings } from './share-owner-views.mjs';
// 页面模板
import os from 'node:os';
import crypto from 'node:crypto';
import { esc, fmtSize, markdownHtml } from './render.mjs';
import { kindOf, VIEWABLE, OFFICE_CONVERT, DIFFABLE, REVIEW_COMPARE } from './kinds.mjs';
import { itemPath, projectPath, rawPath, latest, publicationKey, readConfig, peekConfig, accessMode, localUrl, baseUrl, contentPort, httpsContentPort } from './store.mjs';
import { t, lang, htmlLang, locale, kindLabel } from './i18n.mjs';
import { agentInfo, agentIds, agentCan, agentCaps } from './agents.mjs';
import { agentPresent } from './agent-adapters/index.mjs';
import { readState as readIntegrations } from './agent-adapters/common.mjs';
import { nativeSettings } from './agent-adapters/native-settings.mjs';
import { serviceUp as opencodeUp } from './opencode-api.mjs';
import { readRpcState, rpcUsable, IDLE_MINUTES } from './antigravity-status.mjs';
import { reasonText as rpcReasonText } from './antigravity-rpc.mjs';
import { CATEGORY_LABEL } from './categories.mjs';
import { latestApproval, openComments } from './responses.mjs';
import { commentReviewPath } from './comment-reviews.mjs';
import { submitLabel } from './approval.mjs';
import { todoProgress } from './todo.mjs';
import { approvalStatus } from './waiting.mjs';
import { allPrompts, promptTitle, nativeFailureMessage, promptVisible, cliPromptDelay, explainPrompt, mirroredNative, uncertainMessage, inFlightMessage, tooLongMessage, hiddenTextMessage, missingMessage, missingUncertainMessage, missingAppOnlyMessage, nativeUnavailable, isPlanReview, nativeSuspended, suspendedMessage } from './prompts.mjs';
import { isMuted, isArchived, autoArchiveDays } from './quiet.mjs';
import { publicChannel } from './notify.mjs';
import { listRelays } from './relay.mjs';
import { withOwnLinks } from './own-links.mjs';
import { pushGuide, webpushGuide } from './pushguide.mjs';
import { status as updateStatus } from './update.mjs';
import { TAILSCALE_DNS_ADMIN } from './tailscale.mjs';
import { waitingCount, waitingItemIds } from './needs.mjs';
import { arrivalsBoard, needsSection, projectNeedsLine } from './arrivals.mjs';
import { readingHabit, worthReading, DIGEST_MIN } from './digest.mjs';
import { viewCounts, viewSwitch, doneEntries, doneList } from './listview.mjs';
import { iconRail, phoneBar, tabBar, runningGroup, SHELL_ICON } from './shell.mjs';
import { projectChip } from './projcolor.mjs';
import { readWorkflow } from './workflow-state.mjs';
import { listShares } from './shares.mjs';
import { PROMPT_PRESETS, currentPreset } from './prompt-presets.mjs';
import { isLanRequest, isMachineAdminRequest, isRelayRequest, relayOfRequest, instanceId, currentRequest } from './lan.mjs';
import { sourceOf, onThisComputer } from './reveal.mjs';
import fs from 'node:fs';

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
export const responsesOf = m => RESP(m.project, m.slug);
let TODOS = () => [];                // 条目最新版本里的待办（todo.mjs 的 versionTodos）
export function setTodosSource(fn) { TODOS = fn; }
export function setNavSource(fn) { NAV = fn; }
export const navItems = () => NAV();
export function setReadSource(fn) { READ = fn; }
export function setNamesSource(fn) { NAMES = fn; }
export function setPinsSource(fn) { PINS = fn; }
let SESSIONS = () => [];             // 终端会话（server.mjs 传入 listSessions），项目栏的「运行中」用
export function setSessionsSource(fn) { SESSIONS = fn; }

let BUILD = '1';
export function setBuild(b) { BUILD = b; }
export const buildStamp = () => BUILD;
let ASSET_ID = '1';
export function setAssetId(id) { ASSET_ID = id; }
// 经中转打开的页面从 /_a/<资源号>/… 取样式和脚本（可由中转方自己托管；资源号按内容算）；本机照旧带 ?b=
export function assetUrl(rel) {
  if (isRelayRequest()) {
    if (rel === 'i18n.js') return `/_a/${ASSET_ID}/i18n/${lang()}.js`;
    return `/_a/${ASSET_ID}/${rel}`;
  }
  if (rel === 'i18n.js') return `/i18n.js?l=${lang()}&b=${BUILD}`;
  return `/${rel}?b=${BUILD}`;
}
const rootAssetUrl = p => (isRelayRequest() ? p : `${p}?b=${BUILD}`);

export function dname(project) { return NAMES()[project]?.name || project; }
export const idOf = m => `${m.project}/${m.slug}`;

// 静音项目里的条目不算未读；归档的也不算
// 审批单、待办（类型）不进时间线、不算未读、不自动归档：它们在最上面的「等你处理」里，结束了进「处理记录」
export const isAction = m => ['approval', 'todo'].includes(latest(m).category || m.category);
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
export function splitArchived(items, showArchived) {
  const map = READ(); const live = [], arch = [];
  for (const m of items) if (!isAction(m)) (readState(m, map).archived ? arch : live).push(m);
  return { shown: showArchived ? arch : live, archivedCount: arch.length };
}
function archivedNote(n, showArchived, base, { project = '' } = {}) {
  if (showArchived) return `<p class="arch-note"><a href="${esc(base)}">${t('Back to the list')}</a>${project && n ? ` · <button type="button" class="linkish" data-proj-act="unarchive-all" data-count="${n}">${t('Unarchive all')}</button>` : ''}</p>`;
  if (!n) return '';
  const days = autoArchiveDays();
  return `<p class="arch-note">${t('{n} archived item|{n} archived items', { n })}${days ? ` · ${t('unread items older than {d} days are archived automatically', { d: days })}` : ''} · <a href="${esc(base)}?archived=1">${t('Show')}</a></p>`;
}
export const isPinnedItem = m => Boolean(PINS().items[idOf(m)]);
const isPinnedProject = p => Boolean(PINS().projects[p]);

// ---------- 图标 ----------
const svg = (d, cls = '', opts) => iconSvg(d, cls, opts);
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
  dot: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>', 'i-dot'),
  arrowUp: svg('<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>', 'i-arrow-up'),
  arrowDown: svg('<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>', 'i-arrow-down'),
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
  // Official product marks (the marks are their owners' trademarks; see THIRD_PARTY_NOTICES.md). Claude follows --ag-claude through currentColor like Codex follows --ag-codex.
  claude: svg('<path fill="currentColor" stroke="none" d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/>', 'i-claude', { name: 'claude' }),
  term: svg('<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15h4"/>', 'i-term'),
  power: svg('<path d="M12 3.5v7.5"/><path d="M7 6.2a7.5 7.5 0 1 0 10 0"/>', 'i-power'),
  chatgpt: svg('<path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>', 'i-chatgpt', { name: 'chatgpt' }),
  // Antigravity's mark is multi-colour and does not follow currentColor: one blue fill, then the rainbow fill faded out over the top of the arch (gradients and mask: lib/icons.mjs)
  antigravity: svg('<defs><path id="fp_agy_arch" d="M1.50 21.00 1.84 20.32 2.73 19.36 3.55 18.20 4.50 16.30 5.45 13.64 6.75 9.07 7.50 6.75 8.32 4.91 8.93 3.95 9.27 3.55 9.89 3.00 10.77 2.52 11.18 2.45 11.25 2.39 11.52 2.39 11.59 2.32 12.48 2.32 12.55 2.39 13.09 2.45 13.77 2.73 14.18 3.00 14.80 3.55 15.55 4.57 16.02 5.45 16.57 6.75 17.18 8.59 18.55 13.43 19.50 16.16 20.52 18.20 21.34 19.36 22.09 20.11 22.36 20.52 22.50 20.86 22.50 21.20 22.36 21.48 21.95 21.68 21.41 21.68 21.34 21.61 20.93 21.55 20.18 21.07 18.82 19.84 17.73 18.48 16.70 16.84 16.02 15.61 15.14 14.32 14.32 13.50 13.50 13.02 13.36 13.02 13.09 12.89 12.89 12.89 12.82 12.82 11.86 12.75 11.80 12.82 11.25 12.82 11.18 12.89 10.98 12.89 10.02 13.30 8.93 14.32 8.18 15.41 6.89 17.66 6.20 18.68 5.32 19.77 4.23 20.80 3.27 21.48 3.14 21.48 2.73 21.68 1.98 21.68 1.91 21.61 1.77 21.61 1.57 21.41 1.50 21.20Z"/></defs><use href="#fp_agy_arch" fill="url(#fp_agy_blue) #3588FE" stroke="none"/><use href="#fp_agy_arch" fill="url(#fp_agy_rainbow) none" stroke="none" mask="url(#fp_agy_mask)"/>', 'i-antigravity', { name: 'antigravity' }),
  // WorkBuddy: a drawing of our own (a briefcase with a face), not the product's mark
  workbuddy: svg('<rect x="3" y="7.5" width="18" height="12" rx="3.5"/><path d="M8.5 7.5V6A1.5 1.5 0 0 1 10 4.5h4A1.5 1.5 0 0 1 15.5 6v1.5M9 12v.8M15 12v.8M10 15.6c1.2.8 2.8.8 4 0"/>', 'i-workbuddy'),
  // OpenCode: a drawing of our own (a dot between two angle brackets), not the product's mark
  opencode: svg('<path d="M8.5 6.5 3 12l5.5 5.5M15.5 6.5 21 12l-5.5 5.5"/><circle cx="12" cy="12" r="1.7"/>', 'i-opencode'),
  // DeepSeek Harness: a drawing of our own (a sounding line under the waves), not the product's mark
  deepseek: svg('<path d="M3.5 7.5c1.4-1.4 2.8-1.4 4.25 0s2.85 1.4 4.25 0 2.85-1.4 4.25 0 2.85 1.4 4.25 0M12 11.5v4.2"/><circle cx="12" cy="18" r="2.3"/>', 'i-deepseek'),
  // OpenClaw: a drawing of our own (three claw marks), not the product's mark
  openclaw: svg('<path d="M8.5 4c.6 5.2-.6 10.4-4 15M13.8 4c.7 5.8-.7 11.2-4.3 16M19 5c.6 5-.6 9.8-3.8 14"/>', 'i-openclaw'),
  // Grok Build: a drawing of our own (three building blocks), not the product's mark
  grok: svg('<rect x="3.5" y="13" width="7.7" height="6.5" rx="1.4"/><rect x="12.8" y="13" width="7.7" height="6.5" rx="1.4"/><rect x="8.15" y="4.5" width="7.7" height="6.5" rx="1.4"/>', 'i-grok'),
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

function pinButton(kind, id, on, { label = false, small = false, attrs = '', cls = '' } = {}) {
  const text = kind === 'project' ? (on ? t('Unpin project') : t('Pin project')) : (on ? t('Unpin') : t('Pin'));
  const name = attrs.includes('data-tip') ? '' : ` title="${text}"`;   // 带 data-tip 的按钮用自己的即时提示，不再叠一个原生的
  return `<button type="button" class="pin-btn${label ? ' label' : ''}${small ? ' sm' : ''}${on ? ' on' : ''}${cls ? ' ' + cls : ''}" data-pin="${kind}" data-id="${esc(id)}"${attrs} aria-pressed="${on}"${name} aria-label="${text}">${ICON.pin}${label ? `<span>${on ? t('Pinned@@state') : t('Pin')}</span>` : ''}</button>`;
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
// "12/10": month and day only (the year too when it is not this year), never a clock time, for rows of finished things
export function monthDay(iso) {
  const p = parts(iso), now = parts(Date.now());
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
  if (listRelays().length) { // 登记了中转：经它登录的浏览器也能打开
    if (readConfig().lan) return accessMode() === 'local' ? t('This computer, approved devices on this Wi-Fi, and browsers signed in through the relay') : t('This computer, your tailnet, approved devices on this Wi-Fi, and browsers signed in through the relay');
    return accessMode() === 'local' ? t('This computer, and browsers signed in through the relay') : t('This computer, your tailnet, and browsers signed in through the relay');
  }
  if (readConfig().lan) return accessMode() === 'local' ? t('This computer, and approved devices on this Wi-Fi') : t('This computer, your tailnet, and approved devices on this Wi-Fi');
  return accessMode() === 'local' ? t('Only this computer can open this page') : t('This computer and devices on your tailnet can open this page');
}
const shortHome = p => String(p).replace(os.homedir(), '~').replace(/^\/(Users|home)\/[^/]+/, '~');
// ---------- 来源 agent：小图标加名字，条目页写全名，可按 agent 筛选 ----------
const agentCls = id => (agentInfo(id)?.known ? id : 'other');
// The registry names the icon (agents.mjs `icon`); an agent nobody registered gets the neutral bot
export function agentIcon(id) { return ICON[agentInfo(id)?.icon] || ICON.bot; }
// What the browser's document pane and sessions page need to know about each agent: { [id]: { name, short, icon: inline SVG, caps } }
export function agentsForBrowser({ icons = true } = {}) {
  return Object.fromEntries(agentIds().map(id => { const a = agentInfo(id); return [id, { name: a.name, short: a.short, ...(icons ? { icon: agentIcon(id) } : {}), caps: a.caps }]; }));
}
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

// 项目栏（桌面在图标栏右边，每一页都在，可以收起；手机上从「项目」标签打开的整页列表）。
// 从上到下：搜索入口、「运行中」槽位（Task 3 填）、置顶、最近、底部的「已归档」和「收起」。项目名前是项目色块，右边只写未读数。
// 返回的整块 HTML 也是 /api/sidebar 的内容，app.js 实时刷新时整块换掉；data-needs 顺带把「需要你」的最新数字带给图标栏和标签栏
export function projectColumn(current = '', { needs, running = '' } = {}) {
  const items = NAV();
  const projects = projectSummary(items);
  const map = READ();
  const unreadBy = new Map(); let unreadAll = 0;
  for (const m of items) if (readState(m, map).unread) { unreadBy.set(m.project, (unreadBy.get(m.project) || 0) + 1); unreadAll++; }
  const row = p => {
    const dn = dname(p.name); const u = unreadBy.get(p.name) || 0; const pinned = isPinnedProject(p.name);
    return `<div class="side-row" data-name="${esc(dn.toLowerCase())}" data-search="${esc(`${dn} ${p.name}`.toLowerCase())}" data-updated="${esc(p.updated)}" data-pinned="${pinned ? 1 : 0}">
<a class="side-proj${p.name === current ? ' on' : ''}" href="${esc(projectPath(p.name))}"${p.name === current ? ' aria-current="page"' : ''} title="${esc(dn !== p.name ? `${dn} · ${t('Folder: {name}', { name: p.name })}` : dn)}">${projectChip(p.name)}<span class="side-name">${esc(dn)}</span>${u ? `<b class="side-unread" title="${esc(t('{n} unread', { n: u }))}">${u}</b>` : ''}</a>${pinButton('project', p.name, pinned, { small: true })}</div>`;
  };
  const pinnedRows = projects.filter(p => isPinnedProject(p.name));
  const restRows = projects.filter(p => !isPinnedProject(p.name));
  return `<aside id="side" class="side fp-col-project" aria-label="${t('Project list')}" data-unread="${unreadAll}" data-needs="${needs ?? waitingCount(items)}">
  <div class="side-top">
    <a class="side-search" href="/search" data-search-open aria-keyshortcuts="Meta+K Control+K">${SHELL_ICON.search}<span class="side-search-text">${t('Search…')}</span><kbd>⌘K</kbd></a>
    <button type="button" class="side-close" aria-label="${t('Close project list')}">${ICON.close}</button>
  </div>
  <div class="side-body">
  <div class="side-running" data-running-slot>${running}</div>
  <div class="side-group" data-group="pinned"${pinnedRows.length ? '' : ' hidden'}>
    <h2 class="side-h">${t('Pinned')}</h2>
    <div class="side-list pinned">${pinnedRows.map(row).join('')}</div>
  </div>
  <div class="side-group" data-group="recent">
    <h2 class="side-h">${t('Recent')}</h2>
    <div class="side-list recent">${restRows.map(row).join('') || (projects.length ? '' : `<p class="side-none">${t('No projects yet')}</p>`)}</div>
  </div>
  </div>
  <div class="side-foot">
    <a class="side-arch" href="/?archived=1">${SHELL_ICON.archive}<span>${t('Archived')}</span></a>
    <button type="button" class="side-collapse" data-side-toggle aria-controls="side" title="${esc(t('Collapse sidebar (shortcut: [)'))}">${ICON.panel}<span>${t('Collapse')}</span><kbd>[</kbd></button>
  </div>
</aside>`;
}
// 旧名字：server.mjs 的 /api/sidebar 还用它
export function sidebar(current = '') { return projectColumn(current, { running: runningFragment() }); }
// 会话行上显示的标题。会话没有可读标题时（lib/sessions.mjs 给的是 id 或「会话更新于 …」的日期标签），
// 改写成「<项目> · <这个会话最近发布的文档标题>」；它没发布过文档就照旧。这是显示层的事，不改 lib/sessions.mjs。
export function sessionDisplayTitle(s) {
  const title = s.title || s.id;
  const mark = '\u0001', [pre, post] = t('Session updated {time}', { time: mark }).split(mark);
  const placeholder = title === s.id || (title.startsWith(pre) && title.endsWith(post));
  if (!placeholder) return title;
  let best = null;
  for (const m of NAV()) for (const v of m.versions || []) if (v.session === s.id && (!best || String(v.time) > String(best.v.time))) best = { m, v };
  return best ? `${dname(best.m.project)} · ${best.v.title || best.m.title}` : title;
}
// 「运行中」一组：会话功能关着时是空字符串。layout() 和 /api/running、/api/sidebar 共用
function runningHtml(sessions) {
  const live = sessions.filter(s => s.state !== 'ended');
  return runningGroup(live.map(s => ({ ...s, title: sessionDisplayTitle(s), projectLabel: s.project ? dname(s.project) : '' })), { total: live.length });
}
export function runningFragment() {
  const { on, sessions } = shellSessions();
  return on ? runningHtml(sessions) : '';
}

// ---------- 外观：自动 / 浅色 / 深色 ----------
// 自动：晚上 NIGHT[0] 点到早上 NIGHT[1] 点用深色；系统本身是深色时也用深色。
// 在 <head> 里同步执行，首屏就是对的颜色，不会先白一下再变黑。app.js 切换时也调它。
export const NIGHT = [19, 7];
const THEME_JS = `window.mydashTheme=function(m){var d=document.documentElement;if(!m){try{m=localStorage.getItem('mydash.theme')}catch(e){}}if(m!=='light'&&m!=='dark')m='auto';var h=new Date().getHours(),t=m!=='auto'?m:(h>=${NIGHT[0]}||h<${NIGHT[1]}||matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';d.dataset.theme=t;d.dataset.themeMode=m;var a=document.getElementById('hl-light'),b=document.getElementById('hl-dark'),c=document.querySelector('meta[name=theme-color]');if(a)a.media=t==='dark'?'not all':'all';if(b)b.media=t==='dark'?'all':'not all';if(c)c.content=t==='dark'?'${THEME_COLOR_DARK}':'${THEME_COLOR}';return t};mydashTheme();`;
// 页面里的内联脚本只有这两段（首屏配色、边栏收起状态）。CSP 只放行它们的哈希和本站的脚本文件：
// 产物正文（Markdown、Word）里夹带的脚本、事件属性、javascript: 链接在工作台上一律不运行
// 文档页右栏收起的状态也在这里先挂到 <html> 上（doc-rail-closed），首屏就是对的布局。会话功能关着、又没存过状态时右栏默认关着：
// 这一条由服务端直接把 doc-rail-closed 写在 <html> 上（itemPage 的 htmlClass），不改这段脚本（改了 PAGE_CSP 的哈希就要跟着变）；存的是 open 时由 article-sessions.js 摘掉
const HEAD_JS = `${THEME_JS}try{if(localStorage.getItem('mydash.side')==='collapsed')document.documentElement.classList.add('side-collapsed');if(localStorage.getItem('mydash.doc.rail')==='closed')document.documentElement.classList.add('doc-rail-closed')}catch(e){}`;
const sha256 = s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
export const PAGE_CSP = `script-src 'self' ${sha256(HEAD_JS)} ${sha256(THEME_JS)}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`;
// ---------- ⌘K 搜索浮层（static/cmdk.js 填内容）和没有脚本时的 /search 页 ----------
// 浮层是一个 <dialog>，每页输出一次；结果分四组，组里的 .fp-cmdk-opt 由脚本生成。没有脚本时 dialog 一直关着，搜索入口直接去 /search
export function cmdkDialog() {
  const groups = [['projects', t('Projects')], ['sessions', t('Sessions')], ['docs', t('Documents')], ['jump', t('Jump to')]];
  return `<dialog class="fp-cmdk" id="cmdk" aria-label="${t('Search')}">
  <div class="fp-cmdk-box">
    <div class="fp-cmdk-field">${SHELL_ICON.search}<input id="cmdk-q" type="search" role="combobox" aria-controls="cmdk-list" aria-expanded="false" aria-autocomplete="list" aria-label="${t('Search')}" placeholder="${t('Projects, sessions, documents')}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><button type="button" class="fp-cmdk-close" data-cmdk-close aria-label="${t('Close')}">${ICON.close}</button></div>
    <p class="fp-cmdk-empty" role="status" hidden><span>${t('Nothing found.')}</span> <a href="/search">${t('See the full search')}</a></p>
    <div id="cmdk-list" role="listbox" aria-label="${t('Search results')}">
${groups.map(([id, label]) => `      <div class="fp-cmdk-group" data-cmdk-group="${id}" role="group" aria-labelledby="cmdk-h-${id}" hidden><div class="fp-cmdk-h" id="cmdk-h-${id}" role="presentation">${label}</div><div class="fp-cmdk-items"></div></div>`).join('\n')}
    </div>
    <p class="fp-cmdk-hint" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> ${t('Select')}</span><span><kbd>⏎</kbd> ${t('Open')}</span><span><kbd>Esc</kbd> ${t('Close')}</span></p>
  </div>
</dialog>`;
}
// GET /search?q=：项目匹配（项目名或文件夹名里有这个词）加全文搜索的结果（标题、项目、片段）。hits 是 lib/search.mjs 的返回值
export function searchPage(q = '', { hits = [], projects = [] } = {}) {
  const query = String(q || '').trim();
  const projectRows = projects.map(name => `<li><a class="fp-search-row" href="${esc(projectPath(name))}">${projectChip(name)}<b>${esc(dname(name))}</b></a></li>`).join('');
  // 已归档的文档也列出来，但排在最后并标出来（排序是稳定的：其余顺序照 search() 的）
  const marked = hits.map(h => ({ h, archived: Boolean(readState(h.m).archived) })).sort((a, b) => Number(a.archived) - Number(b.archived));
  const hitRows = marked.map(({ h, archived }) => `<li><a class="fp-search-row fp-search-hit" href="${esc(itemPath(h.m.project, h.m.slug))}"${archived ? ' data-archived="1"' : ''}><b>${esc(h.m.title)}</b><small>${esc(dname(h.m.project))}${archived ? ` · ${t('Archived')}` : ''}</small><span>${h.snippet}</span></a></li>`).join('');
  const body = `
<header class="page-head fp-head">
  <div class="page-id"><h1 class="page-title">${t('Search')}</h1></div>
</header>
<form class="fp-search-form" method="get" action="/search" role="search">
  <input name="q" type="search" value="${esc(query)}" aria-label="${t('Search')}" placeholder="${t('Projects, sessions, documents')}" autocomplete="off" enterkeyhint="search"${query ? '' : ' autofocus'}>
  <button type="submit" class="fp-btn fp-btn--primary">${t('Search')}</button>
</form>
${query ? `${projectRows ? `<section class="fp-search-sec" aria-label="${t('Projects')}"><h2 class="fp-sec-h">${t('Projects')}<em>${projects.length}</em></h2><ul class="fp-search-list">${projectRows}</ul></section>` : ''}
${hitRows ? `<section class="fp-search-sec" aria-label="${t('Documents')}"><h2 class="fp-sec-h">${t('Mentioned in the text')}<em>${hits.length}</em></h2><ul class="fp-search-list">${hitRows}</ul></section>` : ''}
${!projectRows && !hitRows ? `<div class="fp-empty fp-empty--inline"><p>${t('Nothing found.')}</p>${[...query].length < 2 ? `<p>${t('Type at least two characters to search the text of documents.')}</p>` : ''}</div>` : ''}` : `<div class="fp-empty fp-empty--inline"><p>${t('Search the names of projects and the text of documents.')}</p></div>`}`;
  return layout({ title: `${query ? `${query} · ` : ''}${t('Search')} · ${BRAND_NAME}`, body, page: 'search', nav: '' });
}

// ---------- 整体框架 ----------
// 网页类产物在哪个地址打开：经中转来的用中转在请求头里给的内容地址，没给就不加载（data-relay-none）；其余照旧
function contentOriginAttr() {
  if (isRelayRequest()) { const o = relayOfRequest()?.contentOrigin; return o ? ` data-origin="${esc(o)}"` : ' data-relay-none="1"'; }
  return CFG.contentOrigin ? ` data-origin="${esc(CFG.contentOrigin)}"` : '';
}

// 设置页「中转」一节：只给经中转打开的页面
function relaySettingsSection() {
  const relay = relayOfRequest();
  if (!relay) return '';
  return `<section class="set-sec" id="relay" tabindex="-1"><h2>${t('Relay')}</h2>
    <p class="set-hint">${t('You are using this workbench through {name}.', { name: esc(relay.name) })}</p>
    ${relay.accountUrl ? `<p><a class="act" href="${esc(relay.accountUrl)}">${t('Account and sign-in')}</a></p>` : ''}
  </section>`;
}

// 会话开关和会话列表：layout() 用来决定图标栏里有没有「会话」，项目栏的「运行中」也从这里取数据
function shellSessions() {
  const cfg = readConfig().terminalSessions || {};
  const on = cfg.enabled === true;
  let sessions = [];
  if (on) { try { sessions = SESSIONS() || []; } catch { sessions = []; } }
  return { on, canSend: on && cfg.send === true && !isLanRequest(), sessions };
}

// nav：图标栏和底部标签栏里哪一项是当前页，取 'arrivals' | 'needs' | 'sessions' | 'projects' | 'settings'，由各个页面传入
// phone：手机顶栏 { back: { href, label }, title, trail, search, noGear }。不传时从 crumbs 推：第一个有链接的 crumb 是返回，最后一个 crumb 是标题；
// search 在设置齿轮前加搜索图标（首页），noGear 去掉齿轮（设置页自己）；false 表示页面自带顶栏（文档页）
export function layout({ title, body, page, nav = '', crumbs = [], data = {}, head = '', phone = null, htmlClass = '' }) {
  const dataAttrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');
  const needs = waitingCount();
  // 会话功能关着：没有「会话」入口
  const shell = shellSessions(), { on: sessionsOn, canSend } = shell;
  const shellSessionsBusy = sessionsOn ? shell.sessions.filter(s => s.state === 'busy').length : 0;
  const us = updateStatus();
  const updateDot = Boolean(us.running || (us.available && us.mode !== 'off'));
  // phone === false：页面自己带手机顶栏（文档页的工具栏同时是它的顶栏，见 itemPage），这里不再输出一条
  const ph = phone || {
    back: crumbs[0]?.href ? { href: crumbs[0].href, label: crumbs[0].text } : null,
    title: crumbs.length ? crumbs.at(-1).text : '',
  };
  // 手机顶栏右侧：设置，有新版本时带一个小点；ph.search 时（首页）前面加搜索图标，指向 /search，有脚本时 cmdk.js 接管成全屏搜索
  const gear = `<a class="fp-phonebar-btn set-link" href="/settings" aria-label="${t('Settings')}" title="${t('Settings')}">${ICON.gear}${updateDot ? `<i class="fp-update-dot"${us.running ? ' data-upd-running' : ''} aria-hidden="true"></i>` : ''}</a>`;
  const searchIcon = `<a class="fp-phonebar-btn fp-phone-search" href="/search" data-search-open aria-label="${t('Search')}" title="${t('Search')}">${ICON.search}</a>`;
  const phoneTrail = ph.trail ?? `${ph.search ? searchIcon : ''}${ph.noGear ? '' : gear}`;
  return `<!doctype html>
<html lang="${htmlLang()}"${htmlClass ? ` class="${esc(htmlClass)}"` : ''}>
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
<meta name="mydash-content-port" content="${contentPort()}" data-https-port="${httpsContentPort()}"${contentOriginAttr()}>
${isRelayRequest() ? `<meta name="mydash-asset-base" content="/_a/${ASSET_ID}">` : ''}
${isMachineAdminRequest() ? `<meta name="mydash-local-url" content="${esc(localUrl())}" data-tailnet="${accessMode() !== 'local' ? '1' : '0'}">` : ''}
<link rel="manifest" href="${rootAssetUrl('/manifest.webmanifest')}">
<link rel="icon" href="${rootAssetUrl('/favicon.ico')}" sizes="32x32">
<link rel="icon" href="${assetUrl('static/icon.svg')}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${assetUrl('static/icon-180.png')}">
<link rel="stylesheet" id="hl-light" href="${assetUrl('vendor/hljs/github.min.css')}">
<link rel="stylesheet" id="hl-dark" href="${assetUrl('vendor/hljs/github-dark.min.css')}" media="not all">
<link rel="stylesheet" href="${assetUrl('static/ds.css')}">
<link rel="stylesheet" href="${assetUrl('static/app.css')}">
<link rel="stylesheet" href="${assetUrl('static/shell.css')}">
<link rel="stylesheet" href="${assetUrl('static/arrivals.css')}">
<link rel="stylesheet" href="${assetUrl('static/triage.css')}">
<link rel="stylesheet" href="${assetUrl('static/share-owner.css')}">
<link rel="stylesheet" href="${assetUrl('static/sessions.css')}">
<link rel="stylesheet" href="${assetUrl('static/cmdk.css')}">
${page === 'item' ? `<link rel="stylesheet" href="${assetUrl('static/reading.css')}">\n<link rel="stylesheet" href="${assetUrl('static/doc.css')}">\n` : ''}<script>${HEAD_JS}</script>
${head}
<link rel="stylesheet" href="${assetUrl('static/pages.css')}">
</head>
<body class="page-${page}" data-nav="${esc(nav)}" data-sessions="${sessionsOn ? 'on' : 'off'}" data-can-send="${canSend ? 1 : 0}" data-lan="${isLanRequest() ? '1' : '0'}"${!isLanRequest() ? ` data-session-feature="${sessionsOn ? 'enabled' : ['home', 'project', 'item'].includes(page) ? 'available' : 'settings'}"` : ''}${dataAttrs}>
${spriteHtml()}
<div class="app">
${iconRail({ current: nav, needs, busy: shellSessionsBusy, sessionsOn, updateDot, updateRunning: Boolean(us.running) })}
${projectColumn(data.project || '', { needs, running: sessionsOn ? runningHtml(shell.sessions) : '' })}
<div class="side-mask"></div>
<div class="col">
  ${phone === false ? '' : phoneBar({ back: ph.back, title: ph.title, trail: phoneTrail })}
  <aside class="connection-notice" role="status" hidden></aside>
  <main id="main">
${body}
  </main>
  <footer class="foot"><span>${t('FolioPier AI · deliverables from your agents')}</span><span>${reachNote()}${isLanRequest() ? ` <button type="button" class="lan-logout">${t('Log out this device')}</button>` : ''}</span></footer>
</div>
</div>
${tabBar({ current: nav, needs, sessionsOn, project: data.project ? dname(data.project) : '' })}
${cmdkDialog()}
<div class="toast" role="status" aria-live="polite"></div>
<script type="application/json" id="agents-data">${JSON.stringify(agentsForBrowser()).replace(/</g, '\\u003c')}</script>
<script src="${assetUrl('i18n.js')}"></script>
<script src="${assetUrl('static/keyboard.js')}" defer></script>
<script src="${assetUrl('static/prompt-form.js')}" defer></script>
<script src="${assetUrl('static/app.js')}" defer></script>
${page === 'home' || page === 'project' ? `<script src="${assetUrl('static/listview.js')}" defer></script>\n` : ''}<script src="${assetUrl('static/triage.js')}" defer></script>
<script src="${assetUrl('static/file-nav.js')}" defer></script>
<script src="${assetUrl('static/share-owner.js')}" defer></script>
<script src="${assetUrl('static/delivery-ui.js')}" defer></script>
<script src="${assetUrl('static/sessions.js')}" defer></script>
<script src="${assetUrl('static/article-sessions.js')}" defer></script>
<script src="${assetUrl('static/cmdk.js')}" defer></script>
${page === 'item' ? `<script src="${assetUrl('static/doc-tools.js')}" defer></script>\n` : ''}</body>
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
  return `<span>${esc(catLabel(cat))}</span>${kind !== 'md' ? `<b>·</b><span>${esc(kindLabel(kind))}</span>` : ''}`;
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
export const apLabel = st => ({ pending: t('Awaiting you'), submitted: t('Submitted'), done: t('Handled'), chat: t('Decided in the conversation'), superseded: t('Replaced'), expired: t('Expired') })[st] || t('Handled');
// 待办进度：待办类条目，或者文档里嵌了 ```todo 块的条目。{ total, done, left, items } 或 null
export function todoState(m) {
  const list = TODOS(m);
  return list.length ? todoProgress(list, RESP(m.project, m.slug).todos) : null;
}
export function tdPill(m) {
  const st = todoState(m); if (!st) return '';
  return st.left ? `<span class="td-pill" title="${esc(t('{done} of {total} done', st))}">${ICON.todo}${st.done}/${st.total}</span>` : `<span class="td-pill td-all">${ICON.todo}${t('All done')}</span>`;
}
export function cmPill(m) { const n = openComments(RESP(m.project, m.slug)).length; return n ? `<span class="cm-pill" title="${esc(t('{n} open comment|{n} open comments', { n }))}">${ICON.comment}${n}</span>` : ''; }
const toolName = id => agentInfo(id)?.name || t('A tool');
export const promptHead = p => ({ question: t('{tool} is asking you', { tool: toolName(p.tool) }), plan: isPlanReview(p) ? t('{tool} has a plan for you to review', { tool: toolName(p.tool) }) : t('{tool} wants a plan approved', { tool: toolName(p.tool) }), permission: t('{tool} wants permission', { tool: toolName(p.tool) }) })[p.kind];
// 按来源筛选的键：认识的 agent 用 id，别的工具（MYDASH_AGENT 报了名字的）归到 other；
// 没有来源记录的（安装时的欢迎条目、在终端里手动发的）不是哪个工具发的，不算进来源筛选，只在「全部来源」里出现
export function agentFilterKey(id) { return !id ? '' : agentInfo(id).known ? id : 'other'; }
function agentSeg(items) {
  const counts = new Map();
  for (const m of items) { const k = agentFilterKey(latest(m).agent); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
  if (counts.size < 2) return '';
  const order = [...agentIds(), 'other'].filter(k => counts.has(k));
  const label = k => (k === 'other' ? `${ICON.bot}<span>${t('Other')}</span>` : `${agentIcon(k)}<span>${esc(agentInfo(k).short)}</span>`);
  return `<div class="seg agent-seg" role="group" aria-label="${t('Published by')}"><button type="button" data-agent="all" class="on">${t('Any tool')}</button>${order.map(k => `<button type="button" data-agent="${k}" class="ag-${k}">${label(k)} <em>${counts.get(k)}</em></button>`).join('')}</div>`;
}
// 筛选行（第 5.2 节）：「全部 / 未读 / 已处理」三个链接（lib/listview.mjs 的 viewSwitch，首页和项目页才有），「类型和来源」菜单（原来的类型、来源两组筛选），「⋯」里是全部标为已读。
// 菜单用 [data-menu] 按钮开合（app.js），点菜单里的筛选不收起，方便连着选
function listTools(items, project = '', { ids = null, markLabel = t('Mark all as read'), vswitch = '' } = {}) {
  const n = ids ? ids.length : unreadCount(items);
  const cs = catSeg(items), as = agentSeg(items);
  const filters = cs || as ? `<div class="fp-menu-wrap">
    <button type="button" class="filter-btn fp-btn fp-btn--ghost" data-menu aria-expanded="false" aria-controls="list-more">${ICON.filter}<span>${t('Type and source')}</span><em hidden></em></button>
    <div class="list-more fp-menu fp-menu--end" id="list-more" hidden>${cs ? `<p class="fp-menu-h">${t('Type')}</p>${cs}` : ''}${as ? `<p class="fp-menu-h">${t('Published by')}</p>${as}` : ''}</div>
  </div>` : '';
  return `<div class="list-tools" data-project="${esc(project)}">
  ${vswitch}
  ${filters}
  <div class="fp-menu-wrap list-menu-wrap">
    <button type="button" class="list-menu-btn fp-btn fp-btn--icon" data-menu aria-expanded="false" aria-controls="list-menu" aria-label="${t('More')}" title="${t('More')}">${ICON.dots}</button>
    <div class="fp-menu fp-menu--end" id="list-menu" hidden><button type="button" class="mark-all fp-menu-item"${ids ? ` data-ids="${esc(ids.join(','))}"` : ''}${n ? '' : ' disabled'}>${ICON.check}<span>${markLabel}</span></button></div>
  </div>
</div>`;
}
// 搜索、筛选后什么都不剩时的两句话（app.js 的 applyFilter 开关它们）
const filterNotes = () => `<p class="no-match" hidden>${t('Nothing matches.')}</p>`;

// 归档视图里一份都没有时：说清楚归档的东西从哪来
const archivedEmpty = () => `<div class="fp-empty"><h2>${t('Nothing is archived yet')}</h2><p>${t('Items you archive from a list or a document page move here, out of the way but still searchable.')}</p></div>`;

// 空状态：说清楚这里会出现什么、怎么来
// Decisions, handoff cards, acceptance checklists, templates and delivery packages are not offered in the menus: hardly anyone uses
// them. A project that already has any keeps every entry, and so does an install with "workflowTools": true in config.json.
function workflowShown(project) {
  if (peekConfig().workflowTools === true) return true;
  try {
    const w = readWorkflow(project);
    if (['decisions', 'handoffs', 'templates', 'reviews'].some(k => w[k]?.length)) return true;
  } catch {}
  try { return listShares({ project, packages: true }).length > 0; } catch { return false; }
}

// connect：还没有任何 Agent 能往这里发（没接入，也没有给别的机器发过令牌）。那句话 Agent 听不懂，所以先接入；设置窗口只有管理这台电脑的人能开
function emptyState(connect = false) {
  const sentence = t('Publish the plan you just wrote to FolioPier, titled “Launch plan”.');
  const byHand = `<details><summary>${t('Or run the command yourself')}</summary><pre class="code" tabindex="0"><code>${esc(t('foliopier publish plan.md --title "Launch plan" --slug launch-plan'))}</code></pre></details>`;
  if (connect) return `<div class="fp-empty fp-empty--home" data-empty="connect">
  ${LOGO}
  <h2>${t('Connect an agent first')}</h2>
  ${isMachineAdminRequest() ? `<p>${t('You see every change before it is made. After that, what your agent publishes shows up here, grouped by project.')}</p>
  <button type="button" class="fp-btn fp-btn--primary" data-onboard-open aria-haspopup="dialog">${t('Connect an agent')}</button>
  ${byHand}` : `<p>${t('Open FolioPier AI on the computer that runs it and connect an agent there. What it publishes shows up here, grouped by project.')}</p>`}
</div>`;
  return `<div class="fp-empty fp-empty--home">
  ${LOGO}
  <h2>${t('Deliverables from your agents arrive here')}</h2>
  <p>${t('Say this to your agent, in any project. What it publishes shows up here, grouped by project.')}</p>
  <blockquote class="fp-empty-say">${esc(sentence)}</blockquote>
  <button type="button" class="fp-btn" data-say="${esc(sentence)}">${t('Copy the sentence')}</button>
  ${byHand}
</div>`;
}

// ---------- 首页「今天到达」（第 5.2 节）----------
// 从上到下：标题区（日期 · N 份新到）、需要你横带、完成设置入口、#fp-view。#fp-view 里是：置顶分组（紧贴在时刻表上方）、筛选行（全部 / 未读 / 已处理三个链接，加类型和来源菜单）、到达时刻表。
// 搜索在 ⌘K 浮层里（cmdk.js），没有脚本时去 /search。每一段都是 <section data-section="pinned|needs|arrivals|done">。
// ?view=unread / ?view=done[&kind=] 是同一个页面的另外两档，服务端出好，static/listview.js 原地换掉 #fp-view；?archived=1 是同一张时刻表，只列归档的。
// 完成设置入口（#finish-setup）在 #fp-view 外面，原地切换不会换掉它。
const archivedSub = n => {
  const d = autoArchiveDays();
  return `<span>${t('{n} item|{n} items', { n })}</span>${d ? `<b>·</b><span>${t('Items unread for over {d} days are archived automatically', { d })}</span>` : ''}`;
};
// 一档里没有东西时的一句话
const viewEmpty = (text, again = '') => `<div class="fp-empty fp-empty--inline" data-empty="view"><p>${text}</p>${again}</div>`;
// 「已处理」档的外壳：只有三个链接的筛选行，下面是分类筛选和列表
const doneSection = (vswitch, entries, opts) => `<section data-section="done" class="fp-arrivals-sec fp-done-sec" aria-label="${t('Done')}">
<div class="list-tools">${vswitch}</div>
${doneList(entries, opts)}
</section>`;

export function homePage(allItems, { showArchived = false, view = 'all', kind = '', connect = false } = {}) {
  const showSetup = isMachineAdminRequest() && !showArchived;
  const firstUse = showSetup && allItems.length === 1 && allItems[0].slug === 'welcome'
    && ['foliopier', 'mydash'].includes(allItems[0].project);
  const v = showArchived ? 'all' : view;
  const { shown: items, archivedCount } = splitArchived(allItems, showArchived);
  const map = READ();
  const rows = v === 'unread' ? items.filter(m => readState(m, map).unread) : items;
  const shown = rows.slice(0, 300);
  const now = parts(Date.now()), todayKey = dayKey(new Date().toISOString());
  const today = items.filter(m => dayKey(m.updated) === todayKey).length;
  const vswitch = showArchived || !allItems.length ? '' : viewSwitch({ base: '/', view: v, counts: viewCounts(allItems) });
  let main;
  if (showArchived) main = items.length ? listTools(items) + arrivalsBoard(shown, { todayHeading: true }) + filterNotes() : archivedEmpty();
  else if (!allItems.length) main = emptyState(connect);
  else if (v === 'done') main = '';
  else main = listTools(rows, '', { vswitch }) + (rows.length ? arrivalsBoard(shown, { todayHeading: true }) + filterNotes() : v === 'unread' ? `<p class="all-read">${t('All caught up.')}</p>` : '');
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${showArchived ? t('Archived') : t('Today’s arrivals')}</h1>
    <p class="page-sub"><span>${esc(dateText(now.y, now.m, now.d, false))}</span><b>·</b>${showArchived ? archivedSub(items.length) : `<a class="digest-link" href="/today">${t('{n} arrived today|{n} arrived today', { n: today })}</a>`}</p>
  </div>
</header>
${showSetup ? `<section class="onboard-entry" id="finish-setup"${firstUse ? ' data-onboard-first' : ''}${connect && !allItems.length ? ' data-onboard-quiet' : ''}${peekConfig().onboarding?.dismissed === true ? ' data-onboard-dismissed="1"' : ''}${firstUse && peekConfig().onboarding?.dismissed !== true ? '' : ' hidden'}>
  <p data-onboard-missing>${t('Connect your agents and make sure reminders reach you.')}</p>
  <button type="button" class="fp-btn fp-btn--primary" data-onboard-open aria-haspopup="dialog">${t('Finish setup')}</button>
  <button type="button" class="fp-btn fp-btn--text" data-onboard-dismiss>${t('Not now')}</button>
</section>` : ''}
${showArchived ? '' : updateBar()}
${showArchived ? '' : needsSection(allItems, { keys: true })}
<div id="fp-view" data-view="${v}">
${showArchived || v === 'done' ? '' : pinnedSection(rows)}
${v === 'done' ? doneSection(vswitch, doneEntries(allItems, { kind }), { kind, base: '/', showProject: true }) : `<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${t('Arrivals')}">
${main}
${rows.length > shown.length ? `<p class="more">${t('The {n} older items are on their project pages.', { n: rows.length - shown.length })}</p>` : ''}
${archivedNote(archivedCount, showArchived, '/')}
</section>`}
</div>`;
  return layout({ title: BRAND_NAME, body, page: 'home', nav: 'arrivals', phone: { search: true } });
}

// ---------- /today：每日摘要推送的链接。首页筛选到今天的时刻表，加上还有未处理批注的条目（第 5.11 节）----------
// The few to read first among these arrivals (lib/digest.mjs); none when there are too few arrivals to need it. The daily push names them too
export function digestPicks(arrivals, allItems) {
  if (arrivals.length < DIGEST_MIN) return [];
  const map = READ(), seen = m => readState(m, map).seen;
  return worthReading(arrivals.filter(m => readState(m, map).unread), {
    seen, habit: readingHabit(allItems.filter(m => !isAction(m)), { seen }),
    revised: m => RESP(m.project, m.slug).comments.some(c => c.status === 'resolved' && c.resolvedIn === latest(m).v),
  });
}
// a plan needs no reason of its own: the row already says it is one
const digestWhy = ({ why, seen }) => ({ comments: t('Revised after your comments'), update: t('New version of something you read (v{n})', { n: seen }), project: t('From a project you usually read') })[why];

export function digestPage(allItems, { since = 0 } = {}) {
  const heading = since ? t('Recent activity') : t('Today');
  const today = dayKey(new Date().toISOString());
  const map = READ();
  const todays = allItems.filter(m => (since ? Date.parse(m.updated) > since : dayKey(m.updated) === today) && !isAction(m) && !readState(m, map).archived);
  const pending = allItems.filter(m => approvalState(m) === 'pending');
  const withComments = allItems.filter(m => openComments(RESP(m.project, m.slug)).length);
  const todoLeft = allItems.reduce((a, m) => a + (readState(m, map).archived ? 0 : todoState(m)?.left || 0), 0);
  const unreadIds = todays.filter(m => readState(m, map).unread).map(idOf);
  const picks = digestPicks(todays, allItems), picked = new Set(picks.map(x => x.m)), others = todays.filter(m => !picked.has(m));
  const now = parts(Date.now());
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${heading}</h1>
    <p class="page-sub"><span>${esc(dateText(now.y, now.m, now.d, false))}</span><b>·</b><span>${(since ? t('{n} new item|{n} new items', { n: todays.length }) : t('{n} item today|{n} items today', { n: todays.length }))}</span>${unreadIds.length ? `<b>·</b><span>${t('{n} unread', { n: unreadIds.length })}</span>` : ''}${pending.length ? `<b>·</b><span>${t('{n} awaiting your approval', { n: pending.length })}</span>` : ''}${todoLeft ? `<b>·</b><span>${t('{n} to-do left|{n} to-dos left', { n: todoLeft })}</span>` : ''}${withComments.length ? `<b>·</b><span>${t('{n} with open comments', { n: withComments.length })}</span>` : ''}</p>
  </div>
</header>
${needsSection(allItems)}
${picks.length ? `<section data-section="worth"><h2 class="fp-sec-h">${ICON.doc}<span>${t('Read these first')}</span><em>${picks.length}</em></h2>
${arrivalsBoard(picks.map(x => x.m), { flat: true, why: new Map(picks.map(x => [x.m, digestWhy(x)])) })}
</section>` : ''}
<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${heading}">
${picks.length ? `<h2 class="fp-sec-h"><span>${t('The other arrivals')}</span><em>${others.length}</em></h2>` : ''}
${todays.length ? listTools(todays, '', { ids: unreadIds, markLabel: since ? t('Mark these items as read') : t('Mark today’s items as read') }) + arrivalsBoard(others, { limitToday: Infinity, todayHeading: Boolean(since) }) + filterNotes()
    : `<p class="fp-empty fp-empty--inline">${since ? t('No new items in this period.') : t('Nothing new today yet.')}</p>`}
</section>
${withComments.length ? `<section data-section="comments" class="fp-comments-sec"><h2 class="fp-sec-h">${ICON.comment}<span>${t('Open comments')}</span><em>${withComments.length}</em></h2>
${arrivalsBoard(withComments, { flat: true })}
</section>` : ''}`;
  return layout({ title: `${heading} · ${BRAND_NAME}`, body, page: 'today', nav: 'arrivals' });
}

// ---------- 项目页（第 5.5 节）----------
// 同一张到达时刻表，省掉「项目」那一列。标题区：项目色块 + 项目名，下面一行「N 份 · 最近更新 …」（有生效的决策时再加「已定决策 N」），
// 右边是置顶和「⋯」（改名、静音、打包分享、验收模板、归档项目）。决策、交付包、模板不再是标签，是 /workflow/<项目>/… 的页面，套着项目外壳。
// 全部 / 未读 / 已处理 三档和首页一样在 #fp-view 里，原地切换（static/listview.js）；标题区不随档位变，所以不在 #fp-view 里重画。
// 改名、静音照旧用 data-* 和 app.js（bindRename、.mute-btn）；整项目归档在 app.js 的 [data-proj-act=archive]
export function projectPage(project, allItems, { showArchived = false, view = 'all', kind = '' } = {}) {
  const { shown: items0, archivedCount } = splitArchived(allItems, showArchived);
  const items = items0.length ? items0 : allItems.slice(0, 0);
  const pinned = isPinnedProject(project);
  const muted = isMuted(project);
  const v = showArchived ? 'all' : view;
  const base = projectPath(project);
  const map = READ();
  const rows = v === 'unread' ? items.filter(m => readState(m, map).unread) : items;
  const vswitch = showArchived ? '' : viewSwitch({ base, view: v, counts: viewCounts(allItems, { project }) });
  const unreadEmpty = viewEmpty(t('You have read everything in this project.'), `<p><a class="fp-btn" data-view-go href="${esc(base)}?view=all">${t('Show all')}</a></p>`);
  // 工作流状态读不出来（项目名不合法、文件损坏）时不要让项目页 500：当作没有决策
  let decisions = 0;
  try { decisions = readWorkflow(project).decisions.filter(d => d.state === 'current').length; } catch {}
  // 归档项目会跳过还在等用户的条目，对话框里的数字只数真正会被归档的
  const waiting = waitingItemIds(allItems, project);
  const liveCount = (showArchived ? splitArchived(allItems, false).shown : items0).filter(m => !waiting.has(`${m.project}/${m.slug}`)).length;
  const p = encodeURIComponent(project), workflow = workflowShown(project);
  const body = `
<header class="page-head proj-head">
  <div class="proj-id">
    <div class="proj-text">
      <h1 class="proj-title">${projectChip(project)}<span class="proj-display">${esc(dname(project))}</span></h1>
      <form class="rename-form" hidden><input name="name" maxlength="60" value="${esc(dname(project))}" placeholder="${esc(project)}" autocomplete="off" enterkeyhint="done" aria-label="${t('Project display name')}"><button type="submit" class="rename-save">${t('Save')}</button><button type="button" class="rename-cancel">${t('Cancel')}</button></form>
      <p class="page-sub">${dname(project) !== project ? `<span>${t('Folder')} <code>${esc(project)}</code></span><b>·</b>` : ''}<span>${t('{n} item|{n} items@@project', { n: allItems.filter(m => !isAction(m)).length })}</span><b>·</b><span>${t('Updated')} <time data-rel datetime="${esc(allItems[0]?.updated || new Date().toISOString())}">${fullTime(allItems[0]?.updated || new Date().toISOString())}</time></span>${decisions ? `<b>·</b><a class="fp-decisions-link" href="/workflow/${p}/decisions">${t('Decisions made {n}', { n: decisions })}</a>` : ''}${muted ? `<b>·</b><span class="muted-tag">${t('Muted')}</span>` : ''}</p>
    </div>
  </div>
  <div class="head-actions">${pinButton('project', project, pinned, { label: true })}<div class="fp-menu-wrap">
    <button type="button" class="proj-menu-btn fp-btn fp-btn--icon" data-menu aria-expanded="false" aria-controls="proj-menu" aria-label="${t('More')}" title="${t('More')}">${ICON.dots}</button>
    <div class="fp-menu fp-menu--end" id="proj-menu" hidden>
      <button type="button" class="fp-menu-item rename" title="${t('Rename (display only; agents keep publishing under the folder name)')}">${ICON.edit}<span>${t('Rename project')}</span></button>
      <button type="button" class="fp-menu-item mute-btn${muted ? ' on' : ''}" data-project="${esc(project)}" aria-pressed="${muted}" title="${esc(muted ? t('Unmute: count its items as unread again') : t('Mute: its items no longer count as unread'))}">${SHELL_ICON.needs}<span>${muted ? t('Unmute') : t('Mute')}</span></button>
      ${isLanRequest() || !workflow ? '' : `<a class="fp-menu-item" data-proj-act="packages" href="/workflow/${p}/packages">${ICON.share}<span>${t('Package and share…')}</span></a>`}
      ${workflow ? `<a class="fp-menu-item" data-proj-act="templates" href="/workflow/${p}/templates">${ICON.checklist}<span>${t('Acceptance templates')}</span></a>` : ''}
      <button type="button" class="fp-menu-item" data-proj-act="archive" data-count="${liveCount}"${liveCount ? '' : ' disabled'}>${SHELL_ICON.archive}<span>${t('Archive project')}</span></button>
    </div>
  </div></div>
</header>
${showArchived ? '' : projectNeedsLine(allItems, project)}
<div id="fp-view" data-view="${v}">
${showArchived || v === 'done' ? '' : pinnedSection(rows, { showProject: false })}
${v === 'done' ? doneSection(vswitch, doneEntries(allItems, { project, kind }), { kind, base, showProject: false }) : `<section data-section="arrivals" class="fp-arrivals-sec" aria-label="${t('Items')}">
${showArchived ? (items.length ? listTools(items, project) + arrivalsBoard(items, { showProject: false }) + filterNotes() : archivedEmpty())
    : listTools(rows, project, { vswitch }) + (rows.length ? arrivalsBoard(rows, { showProject: false }) + filterNotes() : v === 'unread' ? unreadEmpty : '')}
${archivedNote(archivedCount, showArchived, base, { project })}
</section>`}
</div>`;
  // 手机顶栏：「‹ 项目」打开项目列表（没有脚本时是 /#side），右边是置顶和「⋯」。菜单 #proj-menu 只有一份（在标题区），顶栏的「⋯」用同一个 aria-controls 打开它
  const phoneTrail = `${pinButton('project', project, pinned, { cls: 'fp-phonebar-btn' })}<button type="button" class="fp-phonebar-btn proj-bar-more" data-menu aria-expanded="false" aria-controls="proj-menu" aria-label="${t('More')}" title="${t('More')}">${ICON.dots}</button>`;
  return layout({ title: `${dname(project)} · ${BRAND_NAME}`, body, page: 'project', nav: 'projects', crumbs: [{ text: dname(project) }], data: { project, display: dname(project), workflow: workflow ? '1' : '0' },
    phone: { back: { href: '/#side', label: t('Projects'), attrs: 'data-side-open' }, title: dname(project), trail: phoneTrail } });
}

// 局域网设备的登录页：单独一页，不带边栏（还没登录的人不能看到项目名）
function lanAuthPage(title, content) {
  return `<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="same-origin">
<title>${esc(title)} · ${BRAND_NAME}</title><meta name="color-scheme" content="light dark"><meta name="theme-color" content="${THEME_COLOR}">${isRelayRequest() ? `<meta name="mydash-asset-base" content="/_a/${ASSET_ID}">` : ''}<link rel="icon" href="${rootAssetUrl('/favicon.ico')}"><script>${THEME_JS}</script><link rel="stylesheet" href="${assetUrl('static/ds.css')}"><link rel="stylesheet" href="${assetUrl('static/app.css')}"><link rel="stylesheet" href="${assetUrl('static/pages.css')}"><script src="${assetUrl('static/lan-auth.js')}" defer></script></head>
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

// 答过的单子：第一道题上面一句「你在 12/10 答了」，选中的项由 app.js 加 .is-chosen（灰底加勾，不用橙）
function answeredLine(responses, ver) {
  const answered = latestApproval(responses, ver.v);
  return answered ? `<p class="ap-answered">${t('You answered on {date}', { date: monthDay(answered.submittedAt) })}</p>` : '';
}

function approvalForm(meta, ver, isLatest, responses, summary, mdText) {
  return `<form id="ap-form" class="ap-submit" data-id="${esc(`${meta.project}/${meta.slug}`)}" data-v="${ver.v}" data-latest="${isLatest ? 1 : 0}" novalidate>
  <div class="ap-state"><p class="ap-note ap-loading" role="status">${t('Getting this form ready. If this stays, reload the page.')}</p></div>
  <div class="ap-actions"><button type="submit" class="ap-send fp-btn fp-btn--primary" disabled>${esc(submitLabel(mdText) || t('Submit'))}</button></div>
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
  ${commentSendBar()}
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
// 设置页「更新」分类顶部的按钮：有新版本时显示「更新」，正在更新时转圈；点开是确认和进度的弹窗（app.js）。图标栏的设置项上有同一个状态的小点
function updateButton() {
  const s = updateStatus();
  if (s.running) return `<button type="button" class="upd-top running" data-upd="open" aria-haspopup="dialog" title="${t('Updating FolioPier AI…')}">${ICON.upd}<span>${t('Updating…')}</span></button>`;
  // 开始更新是管这台电脑的事：局域网设备和经中转打开的页面只看状态
  if (!s.available || s.mode === 'off' || !isMachineAdminRequest()) return '';
  return `<button type="button" class="upd-top" data-upd="open" aria-haspopup="dialog" title="${esc(t('FolioPier AI {v} is available (you have {cur}).', { v: s.latest.version, cur: s.current }))}">${ICON.upd}<span>${t('Update')}</span><i class="upd-dot" aria-hidden="true"></i></button>`;
}
// 首页标题下的一条：上次更新的结果（夜里自动装的、命令行装的），点「知道了」收起。
// 「有新版本」不在这里：图标栏的设置项上有小点，设置页「更新」分类顶部有按钮（updateButton）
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
    ${isMachineAdminRequest() ? `<div class="set-field"><label for="s-umode">${t('When a new version comes out')}</label><select id="s-umode" name="updateMode" data-auto>${[['notify', t('Tell me; I update with one tap')], ['auto', t('Install it at night, between 3 and 5 am')], ['off', t('Do nothing')]].map(([v, l]) => `<option value="${v}"${s.mode === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>` : ''}
    ${s.canCheck ? `<div class="set-upd-btns"><button type="button" class="act" data-upd="check"${s.running ? ' disabled' : ''}>${t('Check now')}</button>${s.available && s.canUpdate && !s.running && isMachineAdminRequest() ? `<button type="button" class="act upd-go" data-upd="open" aria-haspopup="dialog">${t('Update now')}</button>` : ''}</div>` : ''}
  </section>`;
}

// 什么时候启动。Tailscale 的 Mac 应用要有人登录后才连网，所以只有 FolioPier AI 自己的设备（tailscale-node）能在登录前连上
function startupNote(c = readConfig()) {
  if (process.platform !== 'darwin') return '';
  // 只在本机用的：没有别的设备要连，只说什么时候启动
  const local = c.access === 'local';
  const text = local && c.service === 'launchd' ? t('FolioPier AI starts when you log in to this Mac.')
    : local && c.service === 'launchd-boot' ? t('FolioPier AI starts with this Mac, before anyone logs in. With FileVault on, a restarted Mac waits at its unlock screen until someone logs in.')
    : c.service === 'launchd' ? t('FolioPier AI starts when you log in to this Mac. After the Mac restarts, log in to it once; your other devices connect after that.')
    : c.service === 'launchd-boot' ? (c.access === 'tailscale-node'
      ? t('FolioPier AI starts with this Mac, before anyone logs in. With FileVault on, a restarted Mac waits at its unlock screen until someone logs in.')
      : t('FolioPier AI starts with this Mac, but Tailscale connects only after someone logs in to it. After the Mac restarts, log in to it once; your other devices connect after that.'))
    : t('FolioPier AI is not set up to start on its own. After a restart it stays off until it is started again.');
  return `<p class="set-hint" data-startup>${text}</p>`;
}

function httpsAccessSettings({ networkUrl = baseUrl(), networkUrlLocked }) {
  const address = esc(networkUrl + '/');
  return `<section class="set-sec" id="https-access" tabindex="-1" aria-labelledby="https-access-title">
    <h2 id="https-access-title">${t('HTTPS access')}</h2>
    <p>${t('Network address:')} <a class="settings-network" href="${address}">${address}</a></p>
    ${networkUrlLocked ? `<p class="set-hint">${t('The network address is managed by the server configuration.')}</p>` : ''}
    <p class="set-hint">${t('Once its certificate and both page and content connections pass verification, FolioPier AI uses HTTPS and HTTP addresses open the HTTPS page. Until then your HTTP address stays available.')}</p>
    <p class="set-hint" data-https-state role="status">${t('Checking HTTPS. HTTP remains available.')}</p>
    <p class="set-hint" data-https-admin hidden><a href="${esc(TAILSCALE_DNS_ADMIN)}" target="_blank" rel="noopener">${t('Open the DNS page of the Tailscale admin console')}</a></p>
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

// An agent's own settings show only when it is found on this computer, or was connected here (its config folder may be one only the user's
// shell knows about). The fields stay in the form (hidden), so saving keeps their values.
// channel: the send channel only that agent has, which is how a group of fields says whose it is
const hiddenUnlessHere = channel => (agentIds().some(id => agentCan(id, channel) && (agentPresent(id) || Object.hasOwn(readIntegrations(), id))) ? '' : ' hidden');

// one select of an agent's own group, config.prompts.<agent>.<key> (static/app.js reads both from the data attributes)
const nativeSelect = agent => (id, name, key, value, options) => `<select id="${id}" name="${name}" data-auto data-native="${agent}" data-native-key="${key}">${options.map(([v, l]) => `<option value="${v}"${value === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const awayOptions = () => IDLE_MINUTES.map(n => [String(n), t('{n} minute without input|{n} minutes without input', { n })]);

// Antigravity's questions and approvals (config.prompts.antigravity, lib/antigravity-status.mjs). Above the fields: why the
// internal interface cannot be used right now, from the watcher's last round (state/antigravity-rpc.json).
function nativePromptFields(prompts) {
  const s = nativeSettings('antigravity', prompts);
  const st = readRpcState();
  // no state file yet (no Antigravity data folder, or the watcher has not run): treated as "not running"
  const reason = !st ? rpcReasonText('no_hub') : !rpcUsable(st) ? (st.ok === true ? t('no recent check') : rpcReasonText(st.reason || 'refused')) : '';
  // what happens meanwhile, for the modes chosen: "at the same time" and "away" depend on the interface (ruling P36). All four sentences are on the
  // page; static/app.js shows the ones that fit as soon as a mode changes.
  const both = s.ask !== 'parallel' && s.permissions === 'app';
  const meanwhile = `<span data-agy-meanwhile="ask"${s.ask === 'parallel' ? '' : ' hidden'}>${t('Until it can, questions are asked here when you are away from this Mac, otherwise in Antigravity.')}</span> <span data-agy-meanwhile="perm"${s.permissions === 'parallel' ? '' : ' hidden'}>${t('Until it can, approvals stay in Antigravity.')}</span> <span data-agy-meanwhile="away"${s.permissions === 'away' ? '' : ' hidden'}>${t('Until it can, command and file-edit approvals are held here while you are away from this Mac.')}</span> <span data-agy-meanwhile="none"${both ? '' : ' hidden'}>${t('The modes you chose below do not depend on it.')}</span>`;
  const select = nativeSelect('antigravity');
  return `<div class="set-agy" id="s-agy"${hiddenUnlessHere('antigravity-rpc')}>
    ${reason ? `<p class="set-hint" data-agy-reason role="status">${t('FolioPier cannot reach Antigravity right now ({reason}).', { reason: esc(reason) })} ${meanwhile}</p>` : ''}
    <div class="set-field"><label for="s-pagyask">${t('Antigravity choice questions')}</label>${select('s-pagyask', 'promptsAgyAsk', 'ask', s.ask, [['parallel', t('Ask in Antigravity and here at the same time')], ['auto', t('Ask here when I am away from this Mac, otherwise in Antigravity')], ['web', t('Ask here first; Antigravity waits')], ['app', t('Ask in Antigravity; just remind me here')]])}</div>
    <div class="set-field"><label for="s-pagyperm">${t('Antigravity command approvals')}</label>${select('s-pagyperm', 'promptsAgyPerm', 'permissions', s.permissions, [['parallel', t('Ask in Antigravity and here at the same time')], ['app', t('Only in Antigravity')], ['away', t('Ask in Antigravity, and here too when I am away from this Mac')]])}<p class="set-hint">${t('Allowing a command here allows it once. There is no “always allow” from FolioPier.')} ${t('File-edit approvals are asked in Antigravity. The last option holds them here only while you are away from this Mac and FolioPier cannot reach Antigravity.')}</p></div>
    <div class="set-field"><label for="s-pagyidle">${t('Count me as away from this Mac after')}</label>${select('s-pagyidle', 'promptsAgyIdle', 'idleMinutes', String(s.idleMinutes), awayOptions())}</div>
  </div>`;
}

// OpenCode's (config.prompts.opencode, lib/opencode-status.mjs). It has no hooks: nothing is ever held here, so only these modes exist
function opencodePromptFields(prompts) {
  const s = nativeSettings('opencode', prompts), select = nativeSelect('opencode');
  return `<div id="s-opencode"${hiddenUnlessHere('opencode-api')}>
    ${opencodeUp() === false ? `<p class="set-hint" role="status">${t('FolioPier cannot reach OpenCode right now. Until it can, questions and approvals stay in OpenCode.')}</p>` : ''}
    <div class="set-field"><label for="s-pocask">${t('OpenCode choice questions')}</label>${select('s-pocask', 'promptsOcAsk', 'ask', s.ask, [['parallel', t('Ask in OpenCode and here at the same time')], ['app', t('Ask in OpenCode; just remind me here')]])}</div>
    <div class="set-field"><label for="s-pocperm">${t('OpenCode approvals')}</label>${select('s-pocperm', 'promptsOcPerm', 'permissions', s.permissions, [['parallel', t('Ask in OpenCode and here at the same time')], ['app', t('Only in OpenCode')], ['away', t('Ask in OpenCode, and here too when I am away from this Mac')]])}<p class="set-hint">${t('Allowing a command here allows it once. There is no “always allow” from FolioPier.')}</p></div>
    <div class="set-field"><label for="s-pocidle">${t('Count me as away from this Mac after')}</label>${select('s-pocidle', 'promptsOcIdle', 'idleMinutes', String(s.idleMinutes), awayOptions())}</div>
  </div>`;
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
  <section class="set-sec" id="appearance">
    <h2>${ICON.devices}${t('This device')}</h2>
    <p class="set-hint">${t('Only for this browser. The command line and notifications keep the language chosen at install.')}</p>
    <div class="set-grid2">
      <div class="set-field"><span class="set-label" id="s-lang-l">${t('Language')}</span><div class="fp-seg" id="s-lang" role="group" aria-labelledby="s-lang-l">${[['zh', '中文'], ['en', 'English']].map(([v, l]) => `<button type="button" class="lang-btn" data-lang="${v}" aria-pressed="${lang() === v}">${l}</button>`).join('')}</div></div>
      <div class="set-field"><span class="set-label" id="s-theme-l">${t('Appearance')}</span><div class="fp-seg" id="s-theme" role="group" aria-labelledby="s-theme-l">${[['auto', t('Auto')], ['light', t('Light')], ['dark', t('Dark')]].map(([v, l]) => `<button type="button" data-theme-set="${v}" aria-pressed="false">${esc(l)}</button>`).join('')}</div></div>
    </div>
    <p class="set-hint">${t('Dark from {a}:00 to {b}:00, or whenever the system is dark', { a: pad(NIGHT[0]), b: pad(NIGHT[1]) })}</p>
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
${relaySettingsSection()}
${isLanRequest() ? sharingSettingsSection({ lan: true }) : !isMachineAdminRequest() ? sharingSettingsSection({ lan: true }) + shareDefaultsSettings() : sessionOwner ? sharingSettingsSection() + shareDefaultsSettings() : ''}
${isMachineAdminRequest() ? `<section class="set-sec"><h2>${ICON.devices}${t('Workbench access')}</h2><p>${t('On the computer running FolioPier AI:')} <a class="settings-local" href="${esc(localUrl())}/">${esc(localUrl())}/</a></p><p class="set-hint">${t('Save this local address as a bookmark on that computer. It works even when Tailscale is off. It does not open FolioPier AI on other devices.')}</p>${startupNote()}<p><button type="button" class="act reach-btn settings-access">${ICON.devices}<span>${t('Open on another device')}</span></button></p></section>` : ''}
${isMachineAdminRequest() ? httpsAccessSettings(networkAccess) : ''}

`)}
${panel('sessions', `
  ${sessionOwner && isMachineAdminRequest() ? `<p><a class="fp-btn" href="/#finish-setup">${t('Finish setup')}</a></p>` : ''}
  <section class="set-sec">
    <h2>${ICON.term}${t('Questions from your AI tools')}</h2>
    <p class="set-hint">${t('Connected agents can bring questions and approvals here. Where you can answer depends on the agent, its connection and the mode below. Phone reminders need a notification destination.')}</p>
    ${!notify.channels.some(channel => !channel.off) && !webpush.devices ? `<p class="set-hint">${t('Phone reminders are not configured.')} <a data-settings-link href="/settings?section=notifications#set-push">${t('Set up phone reminders')}</a></p>` : ''}
    <div class="set-field"><label for="s-pwhere">${t('Where do you answer questions and approvals?')}</label><select id="s-pwhere" data-presets="${esc(JSON.stringify(PROMPT_PRESETS))}">${[['both', t('In the original app and here')], ['app', t('Only in the original app')], ['here', t('Here first; agents that can wait do')], ['custom', t('Set per agent')]].map(([v, l]) => `<option value="${v}"${currentPreset(prompts) === v ? ' selected' : ''}${v === 'custom' ? ' disabled hidden' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <p class="set-hint"><a data-settings-link href="/settings?section=notifications#s-ppush">${t('Set phone reminders for unanswered questions')}</a></p>
    <details class="set-adv" id="s-padvanced"><summary>${t('Advanced: set each agent')}</summary>
    <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsOn" data-auto${prompts.enabled !== false ? ' checked' : ''}><span>${t('Bring questions from your AI tools to FolioPier AI')}</span></label></div>
    <div class="set-field"${hiddenUnlessHere('claude-remote')}><label for="s-pmode">${t('Claude Code choice questions and plan approvals')}</label><select id="s-pmode" name="promptsMode" data-auto>${[['parallel', t('Ask in the terminal and here at the same time')], ['hold', t('Ask here first; the terminal waits')]].map(([v, l]) => `<option value="${v}"${(prompts.mode || 'parallel') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div class="set-field"${hiddenUnlessHere('claude-remote')}><label for="s-premote">${t('Claude Code permission prompts in sessions connected to the Claude app')}</label><select id="s-premote" name="promptsRemote" data-auto>${[['app', t('Ask in the Claude app; just remind me here')], ['here', t('Ask here; the Claude app will not show them')]].map(([v, l]) => `<option value="${v}"${(prompts.remote === 'here' ? 'here' : 'app') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><p class="set-hint">${t('For sessions started with Remote Control. While FolioPier holds a permission prompt, Claude Code does not pass it to the Claude app.')}</p></div>
    <div class="set-field"${hiddenUnlessHere('codex-app')}><label for="s-pcodex">${t('Codex choice questions')}</label><select id="s-pcodex" name="promptsCodex" data-auto>${[['parallel', t('Ask in Codex and here at the same time')], ['app', t('Ask in Codex first; remind me here if I do not answer')], ['hold', t('Ask here first; Codex waits')], ['cli-first', t('Ask in the Codex terminal first, then let me answer in either place')]].map(([v, l]) => `<option value="${v}"${(prompts.codexMode || 'parallel') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><p class="set-hint">${t('Use Codex native question tools. Supported desktop connections let you answer here too; if the connection is unavailable, keep answering in Codex.')}</p></div>
    <div${hiddenUnlessHere('codex-app')}><div data-cli-first-settings${prompts.codexMode === 'cli-first' ? '' : ' hidden'}>
      <div class="set-field"><label for="s-pcliwait">${t('Give the Codex terminal a head start')}</label><select id="s-pcliwait" name="promptsCliDelay" data-auto>${[30, 60, 120, 300].map(n => `<option value="${n}"${cliPromptDelay(prompts.cliDelay) === n ? ' selected' : ''}>${t('{n} seconds', { n })}</option>`).join('')}</select><p class="set-hint">${t('This applies to native choice questions in a supported Codex CLI session. The terminal stays open while the question is available here.')}</p></div>
      <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsCliBrowser" data-auto${prompts.cliOpenBrowser ? ' checked' : ''}><span>${t('Open the unanswered question in the default browser on this computer')}</span></label></div>
    </div></div>
    ${nativePromptFields(prompts)}
    ${opencodePromptFields(prompts)}
    <div class="set-field"><label class="set-check"><input type="checkbox" name="promptsChat" data-auto${prompts.chat !== false ? ' checked' : ''}><span>${t('Remind agents to use choice questions for decisions')}</span></label><p class="set-hint">${t('Claude Code can re-ask a question left in reply text. Codex gets a reminder before each turn.')}</p></div>
    </details>
  </section>
${sessionOwner && isMachineAdminRequest() ? `<section class="set-sec" id="terminal-sessions" tabindex="-1" aria-labelledby="terminal-sessions-title"><h2 id="terminal-sessions-title">${t('Terminal sessions')}</h2><p class="set-hint">${t('Private preview. Off by default. Conversation text is visible to devices that can open this workbench.')}</p><button type="button" class="linkish session-intro-replay" data-session-intro-open>${t('Learn about conversations')}</button><label class="set-check"><input type="checkbox" name="sessionsOn" data-auto${terminalSessions.enabled ? ' checked' : ''}>${t('Show terminal sessions')}</label><label class="set-check"><input type="checkbox" name="sessionsSend" data-auto${terminalSessions.send ? ' checked' : ''}>${t('Allow messages to connected agents')}</label><p class="set-hint">${t('Messages continue the original conversation using its existing command permissions.')}</p><p class="set-hint">${t('On macOS, allowing messages also lets FolioPier AI open the selected Codex conversation on this Mac. No message is sent until you press Send.')}</p><p data-session-open${terminalSessions.enabled ? '' : ' hidden'}><a href="/sessions">${t('Open session list')}</a></p></section>` : ''}
${sessionOwner && isMachineAdminRequest() ? `<section class="set-sec" data-image-storage><h2>${t('Conversation images')}</h2><p class="set-hint" data-image-storage-status>${t('Loading image storage…')}</p><p class="set-hint">${t('Queued and active deliveries are protected. Unused uploads expire after 30 days.')}</p><button type="button" class="act" data-image-clean="unused">${t('Clean unused uploads')}</button><details><summary>${t('Completed conversation images')}</summary><p class="set-hint">${t('Deleting completed attachments also removes their local files from conversation history. Active deliveries are kept.')}</p><button type="button" class="act" data-image-clean="completed">${t('Delete completed attachments')}</button></details></section>` : ''}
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
  ${listRelays().length ? `<section class="set-sec" id="notify-link-base" tabindex="-1"><div class="set-field"><label for="s-notify-link-base">${t('Links in notifications open')}</label><select id="s-notify-link-base" name="notifyLinkBase" data-auto>${[['auto', t('chosen automatically')], ['local', t('this computer’s address')], ['relay', t('the relay address')]].map(([v, l]) => `<option value="${v}"${(notify.linkBase || 'auto') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><small>${t('Chosen automatically: this computer’s address when other devices can open it, for example over Tailscale; otherwise the relay address.')}</small></div></section>` : ''}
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
${panel('updates', `<div class="set-upd-top">${updateButton()}</div>` + updateSection() + (sessionOwner ? officePreviewSection() + versionCleanupSection() : ''))}
</div>
</div>
</div>`;
  return layout({ title: `${t('Settings')} · ${BRAND_NAME}`, page: 'settings', nav: 'settings', body, crumbs: [{ text: t('Settings') }], phone: { back: { href: '/', label: t('Arrivals') }, title: t('Settings'), noGear: true } });
}

// ---------- 终端里的提问：在这里答（见 lib/prompts.mjs、bin/agent-ask.mjs）----------
// 能不能在首页、/needs 上原地答：只放选择题和计划确认，而且只在提问页本身也能答的时候（第 5.2 节）。
// 局域网设备、只能在原客户端答的、原生 Codex 的答案正在投递或者等确认的、终端优先又连不上的、眼下设置不让网页答的镜像（暂停），一律只给「去处理」链接。
// 这里只会比提问页更严，不会更松：答案照样走 POST /api/prompts/:id/answer 和它的全部检查。
export function canAnswerInline(p, { lan = isLanRequest() } = {}) {
  return Boolean(p && p.status === 'pending' && (p.kind === 'question' || p.kind === 'plan') && !p.appOnly
    && !(p.cliFirst && p.nativeFailure) && !p.nativeDelivery && !nativeUnavailable(p) && !nativeSuspended(p) && !lan);
}

// 权限确认：大白话解读（lib/explain-command.mjs）放在最上面，原始命令接在下面、默认展开（批准的是命令，不是解读；太长时框里滚动），可以自己收起。整页和首页的内嵌版共用。
const RISK_ICON = '<svg class="pr-risk-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M8 1.8 15 14H1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.2v3.6M8 11.6v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
export function permissionBodyHtml(p) {
  const ex = explainPrompt(p);
  const steps = ex.steps.length ? `<ol class="pr-steps">${ex.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : '';
  const files = ex.files.length ? `<p class="pr-files"><span>${t('Files involved:')}</span> ${ex.files.map(f => `<code>${esc(f.path)}</code>${f.outside ? ` <small class="pr-out">${t('outside this project')}</small>` : ''}`).join(' ')}</p>` : '';
  const risks = ex.risks.length ? `<ul class="pr-risks">${ex.risks.map(r => r.level === 'high' ? `<li class="is-high">${RISK_ICON}<b>${t('High risk')}</b> ${esc(r.text)}</li>` : `<li>${esc(r.text)}</li>`).join('')}</ul>` : '';
  const shell = /^(bash|shell|sh|exec_command|local_shell|run_command)$/i.test(p.toolName || '');
  return `<div class="pr-explain"><p class="pr-sum">${esc(ex.summary)}</p>${steps}${files}${risks}<p class="pr-why">${esc(ex.why)}</p></div>${p.description ? `<p class="pr-desc">${t('Note from {tool}: {text}', { tool: esc(toolName(p.tool)), text: esc(p.description) })}</p>` : ''}<details class="pr-raw" open><summary>${shell ? t('Original command') : t('Original request')}</summary><pre class="code pr-input"><code>${esc(p.input)}</code></pre></details>${p.status === 'pending' && !p.appOnly ? `<label class="pr-fb"><span>${t('Reason, if you deny (optional)')}</span><textarea class="pr-reason" rows="2"></textarea></label>` : ''}`;
}

// 提问的表单部分：题目（或计划、命令）、连接提示、按钮和说明。提问页和首页的原地表单共用。
// 返回 { html, data }，data 就是提问页 #pr-data 里的内容（static/prompt-form.js 的 mountPromptForm 用它）。
// inline：首页 / needs 上的版本，计划放进限高的滚动框、旁边是「查看完整计划」，按钮用 ds.css 的样式，
// 连接提示不用 id（一页上可能有好几份），不放「改在终端里答」（完整页面上有）。
export function promptFormHtml(p, { inline = false } = {}) {
  const pending = p.status === 'pending';
  // mirrored: a copy of a step the agent's own window asks at the same time (Antigravity, OpenCode); its answers go to that exact step
  const mirrored = mirroredNative(p);
  const unavailable = pending && nativeUnavailable(p);
  // unavailable (conversation missing) wins whatever the interface state. Only a copy with no answer from here may promise
  // answering here again; an uncertain answer is never resent (check it in the agent), one in flight says so
  const review = isPlanReview(p); // a plan the agent's own window asks to approve: shown here, answered there, never from here
  const nativeNotice = review && pending ? (unavailable ? missingAppOnlyMessage(p.tool) : '') : mirrored && pending ? (unavailable ? (p.nativeDelivery?.state === 'uncertain' ? missingUncertainMessage(p.tool) : p.nativeDelivery ? inFlightMessage(p.tool) : p.appOnly ? missingAppOnlyMessage(p.tool) : missingMessage(p.tool)) : p.nativeDelivery?.state === 'uncertain' ? uncertainMessage(p.tool)
      : p.nativeDelivery ? inFlightMessage(p.tool) : nativeSuspended(p) ? suspendedMessage(p.tool, !(p.kind === 'permission' && nativeSettings(p.tool, readConfig().prompts).permissions === 'away')) : '')
    : p.native && pending ? isLanRequest()
    ? t('Answer this native Codex question on the hosting computer or a trusted Tailscale connection.')
    : p.nativeDelivery?.state === 'queued'
      ? nativeFailureMessage('legacy_queued')
      : p.nativeDelivery?.state === 'uncertain' || p.nativeDelivery?.state === 'dispatching'
      ? t('This answer is being sent or awaiting confirmation. Check the original Codex question; it will not be sent again automatically.')
      : '' : '';
  if (nativeNotice) p = { ...p, appOnly: true, answer: p.nativeDelivery?.candidate || p.answer };

  const cliOffline = p.cliFirst && p.nativeFailure;
  const remoteApp = pending && p.kind === 'permission' && p.appOnly && agentCan(p.tool, 'claude-remote') && typeof p.remote === 'string' && /^session_[A-Za-z0-9]{8,64}$/.test(p.remote) ? `https://claude.ai/code/${p.remote}` : '';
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
    const sub = review && p.subtitle ? `<p class="pr-sub">${esc(p.subtitle)}</p>` : '';
    const cut = review && p.note === 'too_long' ? `<p class="pr-note">${t('Only the first part of this plan is shown here.')}</p>` : '';
    body = `${sub}${plan}${cut}${pending && !p.appOnly ? `<label class="pr-fb"><span>${t('Want changes? Say what, then press “Ask for changes”.')}</span><textarea class="pr-feedback" rows="3"></textarea></label>` : p.answer?.feedback ? `<blockquote class="ap-closed-note">${esc(p.answer.feedback)}</blockquote>` : ''}`;
  } else {
    body = permissionBodyHtml({ ...p, status: pending ? 'pending' : p.status });
  }
  const tool = toolName(p.tool);
  const data = { id: p.id, kind: p.kind, status: p.status, native: Boolean(p.native), cliFirst: Boolean(p.cliFirst), questions: p.kind === 'question' ? p.questions.map(q => q.question) : [],
    // drawn while a web answer is being sent to the agent's own window: the page checks back until the send is over
    ...(mirrored && pending && p.nativeDelivery?.state === 'dispatching' ? { inFlight: true } : {}) };
  if (inline) {
    const btn = (cls, act, text, off = '') => `<button type="button" class="fp-btn${cls}" data-act="${act}"${off}>${text}</button>`;
    const btns = p.kind === 'question' ? `${btn(' fp-btn--primary', 'answer', t('Answer@@submit'), cliOffline ? ' disabled' : '')}${p.native && !mirrored ? btn('', 'reconnect', t('Reconnect Codex')) : ''}`
      : p.kind === 'plan' ? `${btn(' fp-btn--primary', 'approve', t('Go ahead with this plan'))}${btn('', 'revise', t('Ask for changes'))}`
      : remoteApp ? `<a class="fp-btn fp-btn--primary" href="${esc(remoteApp)}" target="_blank" rel="noopener">${t('Open in Claude')}</a>` : ''; // 权限确认从不原地答（canAnswerInline），只给链接
    const note = remoteApp ? t('Approve this one in the Claude app. This page closes by itself once you do.') : p.cliFirst ? t('Codex is waiting for your answer in the terminal. The first answer accepted by Codex closes the question in both places.')
      : p.native && !mirrored ? t('Your question is saved. Reconnecting can open the original session on the hosting Mac; it never submits your choice.')
      : p.both ? t('{tool} is asking this in its own window at the same time. Answer wherever is handy; the other one closes.', { tool })
      : t('{tool} carries on as soon as you answer.', { tool });
    const connection = pending && p.native && !p.appOnly ? `<p class="pr-connection" data-pr-connection role="status" aria-live="polite"${p.nativeFailure ? '' : ' hidden'}>${p.nativeFailure ? esc(nativeFailureMessage(p.nativeFailure.reason, p.tool)) : ''}</p><p class="pr-connection" data-pr-web-first${p.nativeFailure?.reason === 'app_ipc_offline' ? '' : ' hidden'}><a href="/settings#s-pcodex">${t('Set up web-first answers for future questions')}</a></p>` : '';
    return { html: `<div class="fp-pr-body">${body}</div>${connection}<p class="fp-needs-msg" data-pr-status role="status" aria-live="polite" hidden></p><div class="pr-acts fp-pr-acts">${btns}<small class="fp-pr-note">${esc(note)}</small></div>`, data };
  }
  const btns = p.kind === 'question' ? `<button type="button" class="pr-go" data-act="answer"${cliOffline ? ' disabled' : ''}>${t('Submit')}</button>${p.native && !mirrored ? `<button type="button" class="pr-alt" data-act="reconnect">${t('Reconnect Codex')}</button>` : ''}`
    : p.kind === 'plan' ? `<button type="button" class="pr-go" data-act="approve">${t('Go ahead with this plan')}</button><button type="button" class="pr-alt" data-act="revise">${t('Ask for changes')}</button>`
    : `<button type="button" class="pr-go" data-act="allow">${t('Allow')}</button>${p.suggestions?.length ? `<button type="button" class="pr-alt" data-act="always">${t('Always allow this')}</button>` : ''}<button type="button" class="pr-alt pr-deny" data-act="deny">${t('Deny')}</button>`;
  // a plan review says where to answer first: the plan can be long
  const reviewNote = pending && review && !unavailable ? `<p class="pr-note pr-app" role="status">${t('Approve the plan or ask for changes in {tool}. This page closes by itself once you do.', { tool })}</p>` : '';
  const html = `${reviewNote}<div class="sheet pr-sheet"><article class="prose">${body}</article></div>
${pending && p.native && !p.appOnly ? `<p id="pr-connection" class="pr-connection" role="status" aria-live="polite"${p.nativeFailure ? '' : ' hidden'}>${p.nativeFailure ? esc(nativeFailureMessage(p.nativeFailure.reason, p.tool)) : ''}</p><p class="pr-connection" data-pr-web-first${p.nativeFailure?.reason === 'app_ipc_offline' ? '' : ' hidden'}><a href="/settings#s-pcodex">${t('Set up web-first answers for future questions')}</a></p>` : ''}
${pending ? (nativeNotice ? `<p class="pr-note pr-app" role="status">${esc(nativeNotice)}</p>${unavailable && p.nativeDelivery?.state !== 'dispatching' ? `<div class="pr-acts"><button type="button" class="pr-alt" data-act="dismiss">${t('Dismiss')}</button></div>` : ''}` : remoteApp ? `<p class="pr-note pr-app" role="status">${t('Approve this one in the Claude app. This page closes by itself once you do.')}</p><div class="pr-acts pr-open-acts"><a class="pr-go" href="${esc(remoteApp)}" target="_blank" rel="noopener">${t('Open in Claude')}</a><a class="pr-back" href="/settings?section=sessions#s-premote">${t('Answer here instead')}</a></div>` : p.appOnly && review ? '' : p.appOnly ? `<p class="pr-note pr-app">${agentCan(p.tool, 'claude-remote') && p.kind === 'permission' ? t('Approve or deny this request in the main Claude Code session.') : p.note === 'too_long' ? esc(tooLongMessage(p.tool)) : p.note === 'hidden_text' ? esc(hiddenTextMessage(p.tool)) : agentCaps(p.tool).questions === 'native' ? t('Answer this in {tool}. This page closes by itself once you do.', { tool }) : t('{tool} is asking this in its own window. Answer it there; this page closes by itself once you do. ({tool} cannot take an answer from here.)', { tool })}</p>`
  : p.both ? `<div class="pr-acts">${btns}</div><p class="pr-note">${p.cliFirst ? t('Codex is waiting for your answer in the terminal. The first answer accepted by Codex closes the question in both places.') : p.native && !mirrored ? t('Your question is saved. Reconnecting can open the original session on the hosting Mac; it never submits your choice.') : t('{tool} is asking this in its own window at the same time. Answer wherever is handy; the other one closes.', { tool })}</p>`
    + (p.remote && p.kind === 'permission' ? `<p class="pr-note pr-remote-note">${t('This one will not show in the Claude app. You can only answer it here, or in the terminal on your computer.')} <a href="/settings?section=sessions#s-premote">${t('Hand these to the Claude app instead')}</a></p>` : '')
  : `<div class="pr-acts">${btns}<button type="button" class="pr-back" data-act="release">${t('Answer in {tool} instead', { tool })}</button></div><p class="pr-note">${t('Until you answer here, {tool} waits. “Answer in {tool} instead” hands the question back to it.', { tool })}</p>`) : ''}`;
  return { html, data };
}

export function promptPage(p, { embedded = false } = {}) {
  const { html, data } = promptFormHtml(p);
  const pending = p.status === 'pending';
  const when = iso => `<time datetime="${esc(iso)}">${fullTime(iso)}</time>`;
  const tool = toolName(p.tool);
  const done = p.answer ? (p.kind === 'plan' ? (p.answer.approve ? t('approved the plan') : t('asked for changes')) : p.kind === 'permission' ? ({ allow: t('allowed it'), always: t('allowed it from now on'), deny: t('denied it') })[p.answer.decision] : '') : '';
  // 答完（或结束）的提问：上半部分一句结论，原来的整张表单收进「原题」。
  const pairs = p.kind === 'question' && p.answer?.answers ? Object.entries(p.answer.answers).map(([q, a]) => [q, [].concat(a ?? []).map(String).join(', ')]).filter(([, a]) => a) : [];
  const choice = pairs.map(([q, a]) => pairs.length > 1 ? t('{question}: {answer}', { question: q, answer: a }) : a).join('; ');
  const where = p.status === 'answered' ? t('answered here') : p.status === 'terminal' ? t('answered in {tool}', { tool }) : '';
  const stamp = p.answeredAt || p.endedAt;
  const verdict = choice ? t('You chose: {answer}', { answer: choice }) : p.status === 'answered' && done ? t('You {what}', { what: done }) : '';
  const detailText = where ? t('({detail})', { detail: stamp ? t('{where}, {time}', { where, time: hm(stamp) }) : where }) : '';
  const summary = verdict ? `<p class="pr-status pr-${esc(p.status)} pr-answered-summary">${esc(verdict)}${where ? `${detailText.startsWith('（') ? '' : ' '}${esc(detailText)}` : ''}</p>` : '';
  const status = pending || summary ? summary : `<div class="pr-status pr-${esc(p.status)}${p.status === 'answered' || p.status === 'terminal' ? ' pr-answered-summary' : ''}">${p.status === 'answered' ? `${t('Answered here')} · ${when(p.answeredAt)}${done ? ` · ${esc(done)}` : ''}` : p.status === 'released' ? `${t('Sent back to {tool}', { tool })} · ${when(p.endedAt)}` : p.status === 'terminal' ? `${mirroredNative(p) || isPlanReview(p) ? t('Already answered in {tool}', { tool }) : t('Answered in {tool}', { tool })} · ${when(p.endedAt)}` : `${p.closeReason === 'dismissed' ? t('You dismissed this in FolioPier') : p.closeReason === 'superseded' ? t('Replaced by a newer version of this plan') : p.nativeFailure?.reason === 'question_rejected' ? esc(nativeFailureMessage('question_rejected')) : p.nativeFailure?.reason === 'native_changed' ? esc(nativeFailureMessage('native_changed', p.tool)) : t('Cancelled in {tool}, or it stopped waiting', { tool })} · ${when(p.endedAt)}`}</div>`;
  const page = `<div class="pr-page">
<header class="page-head pr-head">
  <div class="page-id">
    <h1 class="page-title">${esc(promptHead(p))}</h1>
    <p class="pr-meta"><a href="${esc(projectPath(p.project))}">${esc(dname(p.project))}</a><b aria-hidden="true">·</b>${agentTag(p.tool, true)}<b aria-hidden="true">·</b>${when(p.at)}</p>
  </div>
</header>
${status}
${pending ? html : `<details class="pr-original"><summary>${t('Original question')}</summary>${html}</details>`}
</div>
<script type="application/json" id="pr-data">${jsonData(data)}</script>`;
  return layout({ title: `${promptHead(p)} · ${BRAND_NAME}`, page: 'prompt', nav: 'needs', body: page, crumbs: [{ text: dname(p.project), href: projectPath(p.project) }, { text: t('Question from {tool}', { tool }) }], data: { project: p.project, ...(embedded ? { 'cli-prompt-embed': '1' } : {}) } });
}

export function notFoundPage(msg = t('Page not found.')) {
  return layout({ title: `${t('Not found')} · ${BRAND_NAME}`, page: 'missing', body: `<section class="fp-empty fp-missing">${ICON.doc}<h2>${esc(msg)}</h2><a class="fp-btn" href="/">${t('Back to home')}</a></section>` });
}

// ---------- 条目页 ----------
// 目录：电脑上只有工具栏的「目录」按钮（浮层），页边不放目录（R18：页边是批注），手机上是底部工具栏「目录」打开的弹出层里（contentsTabs）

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

// 上一篇 / 下一篇：同一个项目里没有归档的条目，顺序和项目页的列表一样（updated 从新到旧）。
// prev 是列表里排在它上面的那篇（更新），next 是下面那篇（更旧）。审批单和待办不在项目列表里，也不算邻居；
// 正在看的这篇自己是归档的或是审批单、待办时，按它的 updated 插进列表再找邻居。
export function docNeighbors(meta, allItems = []) {
  const map = READ();
  const list = allItems.filter(m => m.project === meta.project && (m.slug === meta.slug || (!isAction(m) && !readState(m, map).archived)))
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));   // 稳定排序：updated 相同时保持项目页里的先后
  const at = list.findIndex(m => m.slug === meta.slug);
  const link = m => m ? { href: itemPath(m.project, m.slug), title: latest(m).title } : null;
  return at < 0 ? { prev: null, next: null } : { prev: link(list[at - 1]), next: link(list[at + 1]) };
}

// 「在 Finder 中显示」：只在开在这台电脑上的浏览器里出现，只给这台电脑上发布的文件；原文件不在了就灰掉并说明
function revealItem(ver, rel, { p, s }) {
  const req = currentRequest();
  if (!rel || !req || !onThisComputer(req)) return '';
  const src = sourceOf(ver, rel);
  if (!src) return '';
  const label = process.platform === 'darwin' ? t('Show in Finder') : process.platform === 'win32' ? t('Show in File Explorer') : t('Open containing folder');
  const gone = !fs.existsSync(src);
  // publication：删掉再用同名重发的条目版本号会重复，旧页面上的按钮不能打开新条目的原文件
  const data = esc(JSON.stringify({ project: p, slug: s, v: ver.v, file: rel, publication: publicationKey(ver) }));
  return `<button type="button" class="act" data-reveal="${data}" title="${esc(src)}"${gone ? ` aria-disabled="true" data-why="${esc(t('The source file is no longer at {path}.', { path: shortHome(src) }))}"` : ''}>${ICON.folder}<span>${label}</span></button>`;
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
  // 标题下的文件标签（第 5.5 节）：能在页面里看的文件做标签，超过 6 个就收成前 5 个加「全部 N ▾」；全部文件（含只能下载的）在那个浮层里；只有一个能看的文件但带着附件时也有这一行
  const hrefOfFile = f => VIEWABLE.has(f.kind) && f.kind !== 'image' ? `${itemPath(p, s)}?${vq}f=${encodeURIComponent(f.path)}` : rawPath(p, s, ver.v, f.path);
  const listedFiles = files.filter(f => !f.path.startsWith('_'));
  const fileRow = !gallery && (viewable.length > 1 || listedFiles.length > viewable.length) ? fileTabs(viewable, rel, { max: 6, hrefOf: hrefOfFile, all: listedFiles }) : { tabs: '', pop: '' };
  const raw = rawPath(p, s, ver.v, rel);
  const oldBanner = isLatest ? '' : `<div class="banner old-banner">${t('You are viewing an old version, v{v}.', { v: ver.v })}<a href="${esc(itemPath(p, s))}">${t('See the latest, v{v}', { v: l.v })}</a></div>`;
  // 上次看过旧版本：告诉你之后改了什么，并能一键回去对比
  const rs = readState(meta);
  const since = isLatest && rs.updated ? meta.versions.filter(x => x.v > rs.seen) : [];
  const seenVer = since.length ? meta.versions.find(x => x.v === rs.seen) : null;
  const seenFile = seenVer ? firstChangedFile(seenVer, l, path => DIFFABLE.has(kindOf(path))) : null;
  const seenBanner = since.length ? `<div class="banner seen-banner"><p>${t('You last saw {v}. It has changed {n} time since.|You last saw {v}. It has changed {n} times since.', { v: `<b>v${rs.seen}</b>`, n: since.length })}${seenFile ? `<a href="${esc(itemPath(p, s))}?diff=${rs.seen}&amp;f=${encodeURIComponent(seenFile)}">${t('See what changed')}</a>` : ''}${meta.versions.some(x => x.v === rs.seen) ? `<a href="${esc(itemPath(p, s))}?v=${rs.seen}">${t('Back to v{v}', { v: rs.seen })}</a>` : ''}</p>${since.some(x => x.note) ? `<ul>${since.map(x => `<li><b>v${x.v}</b>${esc(x.note || x.title)}</li>`).join('')}</ul>` : ''}</div>` : '';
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
    ${ver.host && isMachineAdminRequest() ? `<div><dt>${t('Publishing device')}</dt><dd>${esc(ver.host)}</dd></div>` : ''}
    ${ver.cwd && isMachineAdminRequest() ? `<div><dt>${t('Published from')}</dt><dd><code>${esc(shortHome(ver.cwd))}</code></dd></div>` : ''}
    ${ver.sources?.length && isMachineAdminRequest() ? `<div><dt>${t('Original paths')}</dt><dd><ul class="sources">${ver.sources.map(x => `<li><code>${esc(shortHome(x))}</code></li>`).join('')}</ul></dd></div>` : ''}
  </dl>`;
  // 发布详情：只从「⋯」打开，面板放在标题下面（版本记录由元信息里的版本按钮接替，文件由标题下的文件标签接替）
  const inspector = `<div class="doc-inspector"><section class="doc-detail-panel" tabindex="0" id="detail-publication" aria-label="${t('Publication details')}" hidden>${publication}</section></div>`;
  if (rendered && !gallery && rendered.kind === 'md') rendered = withoutRepeatedTitle(rendered, ver.title);
  const tocItems = rendered && !gallery && !diff ? rendered.toc : [];
  // 右栏按 agent 分标签页，跟谁说话由标签页决定，不一定是发布这份文档的那个，所以入口一律叫「问 Agent」
  const askLabel = t('Ask agent');
  const acceptanceHref = `/workflow/${encodeURIComponent(p)}/acceptance?slug=${encodeURIComponent(s)}&v=${ver.v}`;
  const handoffHref = `/workflow/${encodeURIComponent(p)}/handoff?slug=${encodeURIComponent(s)}&v=${ver.v}`;
  const workflow = workflowShown(p);
  const review = [{ href: acceptanceHref, label: t('Acceptance checklist'), icon: ICON.checklist }, { href: handoffHref, label: t('Create a handoff card'), icon: ICON.handoff }];
  // 右栏每个文档页都有（第 5.5 节）：会话功能关着时只有「批注」标签，没有会话面板，也没有 #article-session-data
  const chat = articleSessions !== null;
  const openCount = openComments(responses).length;
  const commentHint = chat ? t('No comments yet. Select a passage in the document to comment on it or send it to {agent}.', { agent: agentInfo(ver.agent)?.known ? agentInfo(ver.agent).name : t('your agent') }) : t('No comments yet. Select a passage in the document to comment on it.');
  const companion = articleSidebar({ sessions: articleSessions, review, project: p, slug: s, ver, file: rel, scope: conversationScope, reason: conversationReason, agents: agentsForBrowser(), icons: { expand: ICON.expand, hide: ICON.panelRight, bot: ICON.bot }, askLabel, comments: { open: openCount, hint: commentHint } });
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
  // 文档工具栏（第 5.5 节）：左边是收起项目栏、面包屑、上一篇 / 下一篇、目录；右边是置顶、标为未读（小圆点）、分享、「⋯」、右栏。
  // 一份 DOM：手机上由 doc.css 重新排列（置顶、分享和「⋯」固定在顶栏右侧，标为未读是「⋯」面板的第一行，右栏按钮不显示）。
  // 图标按钮一律是 .fp-btn--icon，aria-label 和 data-tip 是同一句话（ds.css 的 [data-tip] 立刻显示提示）。
  // 「⋯」菜单 #doc-more 里是低频操作；「分享」是带文字的按钮，不算图标按钮。
  const printable = !gallery && ['md', 'docx', 'text', 'code', 'json', 'table'].includes(rendered?.kind);
  const iconBtn = (tool, cls, label, icon, extra = '') => `<button type="button" class="fp-btn fp-btn--icon ${cls}" data-tool="${tool}" aria-label="${esc(label)}" data-tip="${esc(label)}"${extra}>${icon}</button>`;
  const officeTools = !isLanRequest() && OFFICE_CONVERT.has(fileEntry?.kind);
  const menuItem = (inner, attrs = '', tag = 'button') => tag === 'a' ? `<a class="act"${attrs}>${inner}</a>` : `<button type="button" class="act"${attrs}>${inner}</button>`;
  const menuGroups = [
    [
      reviewVersion ? menuItem(`${ICON.comment}<span>${t('Comment reviews')}</span>`, ` href="${esc(commentReviewPath(p, s, reviewVersion))}"`, 'a') : '',
      rendered?.kind === 'html' ? `<button type="button" class="act fs-btn" title="${t('Full screen (Esc to exit)')}">${ICON.expand}<span>${t('Full screen')}</span></button>` : '',
      gallery ? '' : menuItem(`${ICON.ext}<span>${t('Open original file@@menu')}</span>`, ` href="${esc(raw)}"${ACTIVE_RE.test(rel) ? ' data-isolated' : ''} target="_blank" rel="noopener"`, 'a'),
      gallery ? '' : menuItem(`${ICON.down}<span>${t('Download')}</span>`, ` href="${esc(raw)}?dl=1" download`, 'a'),
      revealItem(ver, gallery ? files.find(f => f.kind === 'image')?.path : rel, { p, s }),
    ],
    [
      `<button type="button" class="act arch-btn" data-archived="${rs.archived ? 1 : 0}">${ICON.archive}<span>${rs.archived ? t('Unarchive') : t('Archive')}</span></button>`,
      `<button type="button" class="act print-btn"${printable ? '' : ` aria-disabled="true" data-why="${esc(t('This file type cannot be printed here. Open the original file to print it.'))}" title="${esc(t('This file type cannot be printed here. Open the original file to print it.'))}"`}>${ICON.printer}<span>${t('Print or save as PDF')}</span></button>`,
    ],
    workflow ? [
      menuItem(`${ICON.checklist}<span>${t('Acceptance checklist')}</span>`, ` href="${esc(acceptanceHref)}"`, 'a'),
      menuItem(`${ICON.handoff}<span>${t('Create a handoff card')}</span>`, ` href="${esc(handoffHref)}"`, 'a'),
    ] : [],
    [
      `<button type="button" class="act" data-detail-open="publication" aria-controls="detail-publication" aria-expanded="false">${ICON.doc}<span>${t('Publication details')}</span></button>`,
      officeTools ? `<button type="button" class="act" data-office-regenerate>${ICON.upd}<span>${t('Regenerate preview')}</span></button>` : '',
    ],
  ].map(g => g.filter(Boolean).join('\n    ')).filter(Boolean);
  const actions = `<div class="doc-actions fp-doc-acts" role="group" aria-label="${t('Document actions')}">
    ${pinButton('item', `${p}/${s}`, pinned, { attrs: ` data-tool="pin" data-tip="${esc(pinned ? t('Unpin') : t('Pin'))}"`, cls: 'fp-btn fp-btn--icon' })}
    ${iconBtn('unread', 'read-toggle', t('Mark as unread'), ICON.dot)}
    ${!isLanRequest() ? sharingButton({ icon: ICON.share, tool: true }) : ''}
    ${iconBtn('more', 'more-btn', t('More'), ICON.dots, ' aria-haspopup="true" aria-expanded="false" aria-controls="doc-more" data-tip-align="end"')}
    ${iconBtn('rail', 'rail-btn', t('Hide right pane (])'), ICON.panelRight, ' aria-expanded="true" aria-controls="article-rail" data-tip-align="end"')}
    <div class="doc-more" id="doc-more">
    ${menuGroups.join('\n    <hr class="doc-more-sep">\n    ')}
    </div>
  </div>`;
  // 手机：底部工具栏和它打开的弹出层（第 5.6、5.11、5.12 节）
  const bar = docBar({ comments: openCount, ask: chat ? { label: askLabel, short: askLabel } : null, icons: { toc: ICON.toc, comments: ICON.edit, ask: ICON.comment, projects: SHELL_ICON.projects } });
  const sheets = docSheets({ toc: tocItems, comments: { open: openCount, hint: commentHint } });
  const crumbs = `<nav class="fp-doc-crumbs" aria-label="${t('Breadcrumb')}">${projectChip(p)}<a href="${esc(projectPath(p))}">${esc(dname(p))}</a><i aria-hidden="true">/</i><span title="${esc(ver.title)}">${esc(ver.title)}</span></nav>`;
  const nb = docNeighbors(meta, NAV());
  const stepBtn = (dir, to, icon, label) => to
    ? `<a class="fp-btn fp-btn--icon" data-doc-step="${dir}" href="${esc(to.href)}" aria-label="${esc(label)}" data-tip="${esc(label)}">${icon}</a>`
    : `<span class="fp-btn fp-btn--icon" data-doc-step="${dir}" role="link" aria-disabled="true" aria-label="${esc(label)}" data-tip="${esc(label)}">${icon}</span>`;
  const steps = `<span class="fp-doc-step" role="group" aria-label="${t('Previous and next document')}">${stepBtn('prev', nb.prev, ICON.arrowUp, t('Previous document (K)'))}${stepBtn('next', nb.next, ICON.arrowDown, t('Next document (J)'))}</span>`;
  const sideToggle = `<button type="button" class="fp-btn fp-btn--icon fp-doc-side" data-side-toggle aria-controls="side" aria-expanded="true" aria-label="${t('Show or hide the project list')}" data-tip="${t('Show or hide the project list')}" data-tip-align="start">${ICON.panel}</button>`;
  // 目录：没有标题的文件（或正在看对比）没有按钮；按钮打开 #fp-toc-pop（doc-tools.js），浮层放在工具栏里紧跟着按钮
  const tocButton = tocItems.length ? `<button type="button" class="fp-btn fp-btn--ghost fp-doc-toc-btn" data-doc-toc aria-haspopup="dialog" aria-expanded="false" aria-controls="fp-toc-pop">${ICON.toc}<span>${t('Contents')}</span></button>${tocPopover(tocItems)}` : '';
  // 版本：只有一个版本时「v1」是普通文字（没有 ▾，也没有浮层）；多个版本时是按钮，浮层列出每个版本（改了哪些文件、查看、和当前对比）
  const comparable = path => DIFFABLE.has(kindOf(path)) || REVIEW_COMPARE.has(kindOf(path));
  const compareHref = (x) => {
    const [older, newer] = x.v < ver.v ? [x, ver] : [ver, x];
    const file = firstChangedFile(older, newer, comparable);
    if (!file) return null;
    return REVIEW_COMPARE.has(kindOf(file))
      ? `/workflow/${encodeURIComponent(p)}/compare?${new URLSearchParams({ slug: s, file, v: newer.v, base: older.v })}`
      : `${itemPath(p, s)}?v=${newer.v}&diff=${older.v}&f=${encodeURIComponent(file)}`;
  };
  const versionItems = meta.versions.map((x, i) => {
    const before = meta.versions[i - 1];
    const ch = versionChanges(before, x);
    const keepFile = x.files.some(f => f.path === rel) && rel !== x.main ? `f=${encodeURIComponent(rel)}` : '';
    const view = x.v === l.v ? `${itemPath(p, s)}${keepFile ? `?${keepFile}` : ''}` : `${itemPath(p, s)}?v=${x.v}${keepFile ? `&${keepFile}` : ''}`;
    return { v: x.v, time: fullTime(x.time), iso: x.time, note: x.note || '', first: !before, latest: x.v === l.v, files: [...ch.changed, ...ch.added], removed: ch.removed, view, compare: x.v === ver.v ? null : compareHref(x) };
  }).reverse();
  const versionMark = meta.versions.length > 1
    ? `<button type="button" class="fp-ver-btn${isLatest ? '' : ' old'}" data-ver-open aria-label="${esc(`${t('Version')} v${ver.v}`)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="fp-ver-pop"><span class="ver-badge${isLatest ? '' : ' old'}">v${ver.v}</span> <span aria-hidden="true">▾</span></button>`
    : `<span class="fp-vh">${t('Version')}</span><span class="ver-badge${isLatest ? '' : ' old'}">v${ver.v}</span>`;
  const versionPop = meta.versions.length > 1 ? versionPopover({ items: versionItems, current: ver.v }) : '';
  const metaSep = '<i class="doc-meta-sep" aria-hidden="true">·</i>';
  const body = `
<div class="fp-doc fp-read doc-page has-companion${wide ? ' wide' : ''}">
  <div class="fp-doc-main doc-main">
    <div class="fp-doc-tools fp-phonebar">
      <a class="fp-doc-back fp-phonebar-back" href="${esc(projectPath(p))}" aria-label="${esc(t('Back to {project}', { project: dname(p) }))}" title="${esc(t('Back to {project}', { project: dname(p) }))}">${SHELL_ICON.back}<span class="fp-doc-back-label">${esc(dname(p))}</span></a>
      ${sideToggle}
      ${crumbs}
      ${steps}
      ${tocButton}
      <span class="fp-doc-fill" aria-hidden="true"></span>
      ${actions}
      ${bar}
    </div>
    <article class="fp-doc-paper">
    <header class="doc-head">
      <h1 class="doc-title">${esc(ver.title)}</h1>
      <div class="doc-meta"><a class="doc-meta-proj" href="${esc(projectPath(p))}">${esc(dname(p))}</a>${metaSep}<span class="doc-meta-field">${versionMark}</span>${metaSep}<span class="doc-meta-field"><span class="fp-vh">${t('Published')}</span><time data-rel datetime="${esc(ver.time)}" title="${esc(fullTime(ver.time))}">${fullTime(ver.time)}</time></span>${ver.agent ? `${metaSep}<span class="doc-meta-field"><span class="fp-vh">${t('Publishing tool')}</span>${agentTag(ver.agent, true)}</span>` : ''}${modeSwitch ? `${metaSep}${modeSwitch}` : ''}</div>
      ${versionPop}
      ${inspector}
      ${previewMaintenance}
      ${ver.note || oldBanner || seenBanner || fileRow.tabs ? `<div class="doc-rest">
        ${ver.note ? `<p class="doc-note">${t('This version: {note}', { note: esc(ver.note) })}</p>` : ''}
        ${oldBanner}${seenBanner}
        ${fileRow.tabs ? fileNavigation(fileRow.tabs) + fileRow.pop : ''}
      </div>` : ''}
    </header>
    ${!isLanRequest() ? sharingItemPanel(meta, ver, rel) : ''}
    ${todos ? todoBar(meta, ver, todos) : ''}
    ${needs.approval && rel === ver.main ? answeredLine(responses, ver) : ''}
    <div class="sheet kind-${gallery ? 'gallery' : esc(rendered.kind)}${bare ? ' bare' : ''}">${content}</div>
    <div class="fp-doc-margin" data-doc-margin aria-hidden="true"></div>
    ${needs.approval && rel === ver.main ? approvalForm(meta, ver, isLatest, responses, approvalSummary, mdText) : ''}
    ${(todos || needs.approval) && rel === ver.main ? `<script type="application/json" id="ask-data">${jsonData({ id: `${p}/${s}`, v: ver.v, latest: isLatest, asks: withOwnLinks((responses.asks || []).filter(a => a.v <= ver.v)) })}</script>` : ''}
    ${commentsPanel(meta, ver, rel, responses, rendered?.kind === 'md')}
    </article>
  </div>
  ${companion.rail}
  ${sheets}
</div>`;
  return layout({
    title: `${ver.title} · ${dname(p)} · ${BRAND_NAME}`, body, page: 'item', nav: 'projects', htmlClass: chat ? '' : 'doc-rail-closed', phone: false,
    crumbs: [{ text: dname(p), href: projectPath(p) }, { text: ver.title }],
    data: { project: p, slug: s, id: `${p}/${s}`, workflow: workflow ? '1' : '0', seen: rs.seen, version: ver.v, latest: isLatest ? '1' : '0', 'session-send': readConfig().terminalSessions?.enabled && readConfig().terminalSessions?.send && !isLanRequest() ? '1' : '0', mermaid: needs.mermaid ? '1' : '0', pdf: needs.pdf ? '1' : '0' },
  });
}
