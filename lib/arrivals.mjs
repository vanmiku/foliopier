// 到达时刻表、「需要你」横带、项目页标签（docs/design/unified-redesign.md 第 5.2、5.5、5.11 节）。
// 首页、/today、项目页、归档视图共用同一张时刻表。
// 读状态、置顶、类型、时间这些小工具在 views.mjs 里；views.mjs 也 import 这里。两边都只在函数被调用时才取对方的东西，
// 模块顶层不碰对方的导出，所以循环引用是安全的（和 needs.mjs 一样）。
import { esc } from './render.mjs';
import { t } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { itemPath, latest } from './store.mjs';
import { promptTitle, nativeSuspended } from './prompts.mjs';
import { isLanRequest } from './lan.mjs';
import { needsYouItems, needsGroups } from './needs.mjs';
import { SHELL_ICON } from './shell.mjs';
import { iconSvg } from './icons.mjs';
import { BRAND_NAME } from './brand.mjs';
import { readTailscaleSetup, bootKind } from './actions.mjs';
import { TAILSCALE_DNS_ADMIN } from './tailscale.mjs';
import { projectChip } from './projcolor.mjs';
import { rowAgent, agentNameHtml, projectPillHtml, agentTile } from './agentmeta.mjs';
import {
  readState, dname, hm, ICON, idOf, isPinnedItem, catOf, typeLabel, searchText, agentFilterKey, agentIcon,
  tdPill, cmPill, shortDate, monthDay, dayKey, dayLabel, promptHead, hostTag, todoState, layout, canAnswerInline, promptFormHtml,
} from './views.mjs';

// 本文件新增的图标，画法和 views.mjs 的 .ic 一样（24 格、描边 1.8）
const svg = d => iconSvg(d);
const BOARD_ICON = {
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>'),
  mailOpen: svg('<path d="M3 10 12 4.5 21 10v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="m3.5 10.5 8.5 5.5 8.5-5.5"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  right: svg('<path d="m9 6 6 6-6 6"/>'),
  ask: svg('<path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3.5 20.5l1.4-4.9A8.5 8.5 0 1 1 21 11.5z"/><path d="M10 9.5a2.2 2.2 0 1 1 3 2c-.6.3-1 .8-1 1.5v.3"/><path d="M12 16.2h.01"/>'),
  ok: svg('<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.6-4.9"/>'),
};

// ---------- 到达时刻表 ----------
// 五列：来源（小图标，全名只给读屏和悬停；没有 agent 的行留一格空的，列照样对齐）| 时间 | 项目（色块加名字）| 标题（后跟灰色的类型）| 版本。项目页省掉「项目」那一列。标题下面一行是摘要（rowSummary），不点开也知道说了什么。
// 未读的行：链接的第一个子元素是 i.fp-unread-dot，画在左边的空白里，不占时间那一列。
// 每一行是 li.fp-board-row（带筛选要用的 data-*），里面一个链接占满整行，行尾是悬停才出现的三个操作按钮。
// 按钮不能放进链接里（链接里不能套可以点的东西），所以行本身不是 <a>，链接是 .fp-board-link。
// ≤640px 变成两层：标题一行，「项目 · 版本 · 来源名」一行，时间在第二行右边，来源的小图标还在最左一格，纵跨两行（.fp-board-meta 只在手机上显示，桌面上那三列不显示它）。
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

// 一行摘要：第一版写正文开头；之后的版本先写「这一版改了什么」（发布时的说明），没有才写正文开头。和标题一样的不重复写。
function rowSummary(m) {
  const l = latest(m);
  const text = String((l.v > 1 && l.note) || l.excerpt || l.note || '').replace(/\s+/g, ' ').trim();
  return text === String(m.title || '').trim() ? '' : text.slice(0, 220);
}

// flat：不按天分组的列表（置顶分组、有批注的），时间一栏写日期（今天的写时刻）
function boardRow(m, { showProject = true, more = false, flat = false, why = '' } = {}) {
  const l = latest(m), rs = readState(m), pinned = isPinnedItem(m), id = idOf(m);
  const agent = agentInfo(l.agent);
  const source = agent ? esc(agent.name) : '';
  const proj = esc(dname(m.project));
  const cls = ['fp-board-row', rs.unread ? 'is-unread' : 'is-read', pinned ? 'is-pinned' : '', more ? 'is-more' : ''].filter(Boolean).join(' ');
  const sum = rowSummary(m);
  const when = flat ? shortDate(m.updated) : hm(m.updated);
  const meta = [showProject ? `<span class="fp-meta-proj">${projectChip(m.project)}<span>${proj}</span></span>` : '', `<span>v${l.v}</span>`, source ? `<span class="fp-meta-src" aria-hidden="true">${source}</span>` : ''].filter(Boolean).join('<b>·</b>');
  return `<li class="${cls}" data-id="${esc(id)}" data-search="${esc(searchText(m))}" data-unread="${rs.unread ? 1 : 0}" data-agent="${esc(agentFilterKey(l.agent))}" data-cat="${catOf(m)}">
  <a class="fp-board-link" href="${esc(itemPath(m.project, m.slug))}">${rs.unread ? `<i class="fp-unread-dot fp-dot fp-dot--signal" role="img" aria-label="${t('Unread')}"></i>` : ''}
    <span class="fp-col-source${source ? ` ag-${esc(agentFilterKey(l.agent))}` : ''}"${source ? ` title="${source}"` : ''}>${source ? `${agentIcon(l.agent)}<span class="fp-vh">${source}</span>` : ''}${hostTag(l.host)}</span>
    <span class="fp-col-time"><time datetime="${esc(m.updated)}">${when}</time></span>
    ${showProject ? `<span class="fp-col-proj" title="${proj}">${projectChip(m.project)}<span>${proj}</span></span>` : ''}
    <span class="fp-col-title"><span class="fp-board-t"><b class="fp-board-name" title="${esc(m.title)}">${esc(m.title)}</b>${rs.updated ? `<span class="new-ver">${t('New version')}</span>` : ''}<span class="fp-board-type">${typeLabel(catOf(m), l.kind)}</span>${tdPill(m)}${cmPill(m)}</span>${sum || why ? `<span class="fp-board-sum">${why ? `<b class="fp-board-why">${esc(why)}</b>${sum ? ' · ' : ''}` : ''}${esc(sum)}</span>` : ''}<span class="fp-board-meta">${meta}${hostTag(l.host) ? `<b>·</b>${hostTag(l.host)}` : ''}</span></span>
    <span class="fp-col-ver">v${l.v}</span>
  </a>
  ${rowActions(rs, pinned, id)}
</li>`;
}

// arrivalsBoard(items, { showProject, limitToday, limitDay })：按天分组。今天只显示前 limitToday 条，其他天前 limitDay 条，后面是「显示…更早到达的 N 份」
// （行还在页面上，只是收着，搜索和筛选时照样能找到）。todayHeading=false 时今天那组不写小标题（首页的大标题已经是「今天到达」）。
// flat=true 时不分组，也不画表头（置顶分组）；这时可以给 why（条目 → 为什么先看它，每日摘要用）。
export function arrivalsBoard(items, { showProject = true, limitToday = 12, limitDay = 6, todayHeading = true, flat = false, why = null } = {}) {
  const cls = `fp-board fp-arrivals${showProject ? '' : ' fp-arrivals--no-proj'}${flat ? ' fp-arrivals--flat' : ''}`;
  if (flat) return `<div class="${cls}"><ol class="fp-board-rows">${items.map(m => boardRow(m, { showProject, flat: true, why: why?.get(m) })).join('')}</ol></div>`;
  const today = dayKey(new Date().toISOString());
  const groups = new Map();
  for (const m of items) { const k = dayKey(m.updated); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const days = [...groups].map(([key, list]) => {
    const isToday = key === today;
    const limit = isToday ? limitToday : limitDay;
    const extra = Math.max(0, list.length - limit);
    const { name, sub } = dayLabel(key);
    const heading = isToday && !todayHeading ? '' : `<h2 class="fp-day-h"><span>${esc(name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}<em class="fp-day-n" data-unit="${esc(t('{n} item|{n} items', { n: list.length }).replace(/^\s*\d+\s*/, ''))}">${list.length}</em></h2>`;
    const more = extra ? `<div class="fp-board-morebar"><button type="button" class="fp-board-more" aria-expanded="false">${BOARD_ICON.down}<span>${isToday ? t('Show {n} earlier arrival today|Show {n} earlier arrivals today', { n: extra }) : t('Show {n} more from this day|Show {n} more from this day', { n: extra })}</span></button></div>` : '';
    return `<div class="fp-day" data-day="${key}"${extra ? ' data-collapsed' : ''}>${heading}<ol class="fp-board-rows">${list.map((m, i) => boardRow(m, { showProject, more: i >= limit })).join('')}</ol>${more}</div>`;
  }).join('');
  return `<div class="${cls}">${days}</div>`;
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

// 每行的开头：知道是哪个 agent 就画它的标记（和会话列表同一块底色），不知道就画这一类事的图标，占同样宽，文字对得齐。
// 首页的设置卡：图标、标题、一句说明、按钮（link：按钮是去别处的链接）
function setupCard(id) {
  if (id === 'codex-trust') return { icon: ICON.chatgpt, title: t('Let Codex bring its questions to FolioPier AI'), small: t('Codex asks you once to allow the FolioPier AI hooks'), go: t('Allow') };
  if (id === 'boot') {
    const kind = bootKind();
    if (kind === 'leftover') return { icon: ICON.power, kind, title: t('Remove the old Tailscale device’s startup service'), small: t('FolioPier AI now uses this computer’s Tailscale. The old device still starts with this Mac and is no longer needed.'), go: t('Remove') };
    if (kind === 'update') return { icon: ICON.power, kind, title: t('Finish updating FolioPier AI’s startup service'), small: t('Needs this Mac’s administrator password once.'), go: t('Continue') };
    return { icon: ICON.power, kind, title: t('Start FolioPier AI at boot'), small: t('So it comes back after a restart without anyone logging in'), go: t('Continue') };
  }
  if (id === 'tailscale-https') return { icon: ICON.globe, title: t('Turn on HTTPS for your tailnet'), small: t('In the Tailscale admin console, DNS page: HTTPS Certificates. FolioPier AI uses HTTP until then and switches by itself.'), go: t('Open Tailscale'), link: TAILSCALE_DNS_ADMIN };
  if (id === 'tailscale-migrate') return { icon: ICON.devices, title: t('Use this computer’s Tailscale'), small: t('FolioPier AI still runs as a separate device in your tailnet. This computer’s own Tailscale can serve it, with HTTPS.'), go: t('Move…') };
  if (id === 'tailscale-tailnet') return { icon: ICON.devices, title: t('Tailscale is logged in to another tailnet'), small: t('FolioPier AI is not reachable from your other devices until you decide.'), go: t('Review') };
  if (id === 'tailscale-running') return { icon: ICON.devices, title: t('Setting up Tailscale…'), small: t('This takes about a minute. FolioPier AI restarts once, and its address may change.'), go: null };
  const last = readTailscaleSetup().last || {};
  return { icon: ICON.devices, title: last.ok ? (last.kind === 'migrate' ? t('FolioPier AI now uses this computer’s Tailscale') : t('FolioPier AI is set up in this tailnet')) : t('Setting up Tailscale did not work'),
    small: last.ok ? (last.url ? t('Address: {url}', { url: last.url }) : '') + (last.human?.length ? ` · ${t('{n} thing left to do|{n} things left to do', { n: last.human.length })}` : '') : String(last.error || '').slice(0, 160), go: t('Details') };
}

// 元信息行：agent 名（粗体、agent 的颜色）、项目色块加名字，再接时间和细节；agent 不明时只有项目，不留空位。
// agent 的颜色靠行上的 .ag-<id>（--ag），和会话行一样。
function needsRow(x, cls, { showProject, lan }) {
  const a = rowAgent(x.agent);
  if (a) cls += ` ${a.cls}`;
  const lead = kindIcon => (a ? agentTile(a) : `<span class="fp-needs-mark" aria-hidden="true">${kindIcon}</span>`);
  const whoHtml = `${a ? agentNameHtml(a.name) : ''}${showProject && x.project ? projectPillHtml(x.project, dname(x.project)) : ''}`;
  const who = whoHtml ? `<span class="fp-needs-who">${whoHtml}</span>` : '';
  // time · kind · state travel together: when the line wraps, the group moves down whole, never leaving a dot at the end of a line
  const det = html => `<span class="fp-needs-det">${html}</span>`;
  const txt = (title, small, href) => `<span class="fp-needs-txt">${href ? `<a class="fp-needs-title" href="${esc(href)}"><b title="${esc(title)}">${esc(title)}</b></a>` : `<b title="${esc(title)}">${esc(title)}</b>`}<small>${small}</small></span>`;
  if (x.kind === 'setup') {
    const c = setupCard(x.id);
    const go = c.link ? `<a class="fp-needs-go" href="${esc(c.link)}" target="_blank" rel="noopener">${esc(c.go)}</a>`
      : c.go ? `<button type="button" class="fp-needs-go" data-setup="${esc(x.id)}"${c.kind ? ` data-boot-kind="${esc(c.kind)}"` : ''}>${esc(c.go)}</button>` : '';
    return `<li class="${cls}" data-kind="setup" data-setup-id="${esc(x.id)}"><div class="fp-needs-link">${c.icon}${txt(c.title, esc(c.small))}${go}</div></li>`;
  }
  if (x.kind === 'prompt') {
    const p = x.prompt, href = `/prompts/${p.id}`, title = t('{head}: {title}', { head: promptHead(p), title: promptTitle(p) });
    const state = p.nativeDelivery?.state === 'queued' ? t('Answer queued') : p.nativeDelivery ? t('Awaiting confirmation') : nativeSuspended(p) ? t('Answer in {tool} instead', { tool: agentInfo(p.tool)?.name || p.tool }) : '';
    const small = `${who}${det(`<time datetime="${esc(p.at)}">${shortDate(p.at)}</time><b>·</b><span>${esc(PROMPT_KIND()[p.kind] || '')}</span>${state ? `<b>·</b><span>${esc(state)}</span>` : ''}`)}`;
    if (canAnswerInline(p, { lan })) {
      const fid = formId(x), { html, data } = promptFormHtml(p, { inline: true });
      return `<li class="${cls}" data-kind="prompt" data-prompt-id="${esc(p.id)}" data-prompt-kind="${esc(p.kind)}" data-inline><div class="fp-needs-link">${lead(BOARD_ICON.ask)}${txt(title, small, href)}${expandBtn(fid, p.kind === 'plan' ? t('Review plan') : t('Answer@@submit'))}</div><form class="fp-needs-form fp-needs-prompt" id="${esc(fid)}" data-pr="${esc(JSON.stringify(data))}" hidden>${html}</form></li>`;
    }
    return `<li class="${cls}" data-kind="prompt" data-prompt-id="${esc(p.id)}" data-prompt-kind="${esc(p.kind)}"><a class="fp-needs-link" href="${esc(href)}">${lead(BOARD_ICON.ask)}${txt(title, small)}<span class="fp-needs-go">${t('Open@@needs')}</span></a></li>`;
  }
  if (x.kind === 'comment-review') {
    const small = `${who}${det(`<time datetime="${esc(x.at)}">${shortDate(x.at)}</time><b>·</b><span>${t('{n} comment to review|{n} comments to review', { n: x.left })}</span>`)}`;
    return `<li class="${cls}" data-kind="comment-review"><a class="fp-needs-link" href="${esc(x.href)}">${lead(ICON.comment)}${txt(x.title + ' · v' + x.v, small)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  }
  const m = x.m;
  const time = `<time datetime="${esc(m.updated)}">${shortDate(m.updated)}</time>`;
  if (x.kind === 'approval') return `<li class="${cls}" data-kind="approval" data-approval-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${lead(ICON.stamp)}${txt(m.title, `${who}${det(`${time}<b>·</b><span>${t('Approval form')}</span>`)}`)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  const small = `${who}${det(`${time}<b>·</b><span>${t('{n} left', { n: x.left })}</span>`)}`;
  if (lan) return `<li class="${cls}" data-kind="todo" data-todo-id="${esc(x.id)}"><a class="fp-needs-link" href="${esc(x.href)}">${lead(ICON.todo)}${txt(m.title, small)}<span class="fp-needs-go fp-needs-go--quiet">${t('Open@@needs')}</span></a></li>`;
  const fid = formId(x);
  return `<li class="${cls}" data-kind="todo" data-todo-id="${esc(x.id)}" data-inline><div class="fp-needs-link">${lead(ICON.todo)}${txt(m.title, small, x.href)}${expandBtn(fid, t('Tick off'), true)}</div>${todoForm(x, fid)}</li>`;
}

// 快捷键提示：弱色，写在标题旁；触屏和窄屏上不显示（triage.js 也只在首页和 /needs 上响应）
const keyHints = () => `<p class="fp-keys" aria-label="${t('Keyboard shortcuts')}"><kbd>J</kbd><kbd>K</kbd><span>${t('Move@@keys')}</span><kbd>⏎</kbd><span>${t('Open@@keys')}</span><kbd>A</kbd><span>${t('Answer@@keys')}</span></p>`;

// 首页的「需要你」分两块（docs/design/round-2.md 5.1）：
//   · 「Agent 在等你 N」：一张带边框的卡片，列出所有等你的提问、计划和权限确认、审批单、待复核的批注，能原地答的照旧原地答；
//   · 「你的待办 N · 最早 10/28 ›」：只占一行，默认折叠；展开后是待办（可以原地勾选），超过 14 天的再收进嵌套的「搁置 N」。
// 两块都是空的时整段不出现。details 必须带 id：app.js 的 refreshList() 靠 details[id] 记住展开状态，原地勾选后列表会刷新。
const needsList = (list, opts, cls = 'fp-needs-list fp-needs-list--page') => `<ol class="${cls}">
${list.map(x => needsRow(x, 'fp-needs-item', opts)).join('\n')}
  </ol>`;

// 待办的总数和最早的日期（设置卡没有日期，不参与）
function todoSummary(g) {
  const all = [...g.todos, ...g.shelved];
  const dated = all.filter(x => x.kind === 'todo' && x.at).map(x => x.at).sort();
  return { n: all.length, earliest: dated[0] || '' };
}

// 首页卡片最多列 5 行，其余用「还有 M 个 ›」指向 /needs；标题上的数字仍是全部
const WAIT_CARD_MAX = 5;

export function needsSection(allItems, { keys = false } = {}) {
  const g = needsGroups(allItems);
  const { n: todoN, earliest } = todoSummary(g);
  if (!g.waiting.length && !todoN) return '';
  const opts = { showProject: true, lan: isLanRequest() };
  const waiting = g.waiting.length ? `<section data-section="waiting" class="fp-wait-card" aria-labelledby="fp-wait-h">
  <div class="fp-needs-head"><h2 class="fp-needs-h" id="fp-wait-h">${t('Agents waiting for you')}<em class="fp-wait-n">${g.waiting.length}</em></h2>${keys ? keyHints() : ''}<a class="fp-needs-all" href="/needs">${t('All {n} item|All {n} items', { n: g.waiting.length })}${BOARD_ICON.right}</a></div>
  ${needsList(g.waiting.slice(0, WAIT_CARD_MAX), opts)}
  ${g.waiting.length > WAIT_CARD_MAX ? `<a class="fp-wait-more" href="/needs">${t('{n} more', { n: g.waiting.length - WAIT_CARD_MAX })}${BOARD_ICON.right}</a>` : ''}
</section>` : '';
  // 折叠着也要看得见这台电脑上要你做的设置：有设置卡时这一行写它的标题，不写最早日期
  const setupFirst = g.todos.find(x => x.kind === 'setup');
  const hint = setupFirst ? esc(setupCard(setupFirst.id).title) : earliest ? t('earliest {date}', { date: monthDay(earliest) }) : '';
  const todos = todoN ? `<details id="fp-todos" data-section="todos" class="fp-todos">
  <summary><span>${t('Your to-dos')} <em class="fp-todos-n">${todoN}</em>${hint ? ` <b>·</b> ${hint}` : ''}</span>${BOARD_ICON.right}</summary>
  ${g.todos.length ? needsList(g.todos, opts) : ''}
  ${g.shelved.length ? `<details id="fp-shelved" class="fp-shelved"><summary><span>${t('Shelved')} <em class="fp-todos-n">${g.shelved.length}</em></span>${BOARD_ICON.right}</summary>
  ${needsList(g.shelved, opts)}</details>` : ''}
</details>` : '';
  return `${waiting}\n${todos}`;
}

// 项目页上只占一行：「需要你 N · 第一项的标题 · 全部 ›」。第一项优先取 Agent 在等你的那组
export function projectNeedsLine(allItems, project) {
  const g = needsGroups(allItems, { project });
  // 橙色数字只数 Agent 在等你的事（和角标同一个数）；待办用灰色单独数，搁置的不算
  const todos = g.todos.filter(x => x.kind === 'todo');
  const list = [...g.waiting, ...todos];
  if (!list.length) return '';
  const first = list[0];
  const title = first.kind === 'prompt' ? t('{head}: {title}', { head: promptHead(first.prompt), title: promptTitle(first.prompt) }) : first.title;
  const count = `${g.waiting.length ? `<span class="fp-needs-line-h">${t('Needs you')}<em class="fp-wait-n">${g.waiting.length}</em></span>` : ''}${todos.length ? `<span class="fp-needs-line-todos">${t('Your to-dos')}<em class="fp-todos-n">${todos.length}</em></span>` : ''}`;
  return `<div class="fp-needs-line" data-needs-line>${count}<a class="fp-needs-line-t" href="${esc(first.href)}" title="${esc(title)}">${esc(title)}</a><a class="fp-needs-all" href="/needs?project=${encodeURIComponent(project)}">${t('All')}${BOARD_ICON.right}</a></div>`;
}

// /needs：所有等你处理的事排成一列，每项都能像首页横带那样原地处理；按类型（分段控件）和项目（原生下拉框）筛选
export function needsPage(allItems, { project = '', kind = '' } = {}) {
  const kinds = NEEDS_KIND();
  const k = kinds[kind] ? kind : '';
  const proj = String(project || '');
  // needsYouItems 只按项目筛提问；审批单和待办要先按项目筛好条目再交给它（和项目页一样）
  const g0 = needsGroups(proj ? allItems.filter(m => m.project === proj) : allItems, { project: proj || null });
  const g = { waiting: g0.waiting, todos: g0.todos, shelved: g0.shelved };
  if (k) for (const key of Object.keys(g)) g[key] = g[key].filter(x => x.kind === k);
  const total = g.waiting.length;
  const scopedTotal = g0.waiting.length + g0.todos.length + g0.shelved.length;
  const projects = [...new Set(needsYouItems(allItems, { includeSetup: false }).map(x => x.project).filter(Boolean).concat(proj ? [proj] : []))]
    .sort((a, b) => dname(a).localeCompare(dname(b)));
  const href = (kk, pp) => { const q = new URLSearchParams(); if (pp) q.set('project', pp); if (kk) q.set('kind', kk); const s = q.toString(); return `/needs${s ? `?${s}` : ''}`; };
  const seg = [['', t('All')], ...Object.entries(kinds)].map(([id, label]) => `<a href="${esc(href(id, proj))}"${id === k ? ' aria-current="page"' : ''} data-kind="${id || 'all'}">${esc(label)}</a>`).join('');
  const select = `<form class="fp-needs-proj" method="get" action="/needs">${k ? `<input type="hidden" name="kind" value="${esc(k)}">` : ''}<select id="needs-project" name="project" class="fp-input" data-needs-project aria-label="${t('Project')}"><option value="">${t('All projects')}</option>${projects.map(x => `<option value="${esc(x)}"${x === proj ? ' selected' : ''}>${esc(dname(x))}</option>`).join('')}</select><noscript><button type="submit" class="fp-btn">${t('Show')}</button></noscript></form>`;
  const opts = { showProject: !proj, lan: isLanRequest() };
  const empty = scopedTotal || k
    ? ''
    : `<div class="fp-empty fp-needs-empty"><p class="fp-needs-none">${BOARD_ICON.ok}<span>${t('Nothing is waiting on you right now')}</span></p><p>${t('Questions from your agents, approval forms and to-dos that wait on you gather here. Agents add them when they need a decision or something only you can do.')}</p></div>`;
  const group = (id, label, list, signal = false) => `<section data-section="${id}" class="fp-needs-group" aria-labelledby="needs-${id}-h"><h2 class="fp-sec-h" id="needs-${id}-h">${label}<em${signal ? ' class="fp-wait-n"' : ''}>${list.length}</em></h2>${list.length ? `<ol class="fp-needs-list fp-needs-list--page">
${list.map(x => needsRow(x, 'fp-needs-item', opts)).join('\n')}
  </ol>` : `<p class="fp-needs-nothing">${t('None@@needs')}</p>`}</section>`;
  const body = `
<header class="page-head fp-head">
  <div class="page-id">
    <h1 class="page-title">${t('Needs you')}</h1>
    <p class="page-sub"><span>${t('{n} waiting|{n} waiting', { n: total })}</span></p>
  </div>
</header>
<section data-section="needs-all" class="fp-needs-page" aria-label="${t('Needs you')}">
  <div class="fp-needs-filters"><nav class="fp-seg" aria-label="${t('Filter by type')}">${seg}</nav>${select}${keyHints()}</div>
  ${group('waiting', t('Agents waiting for you'), g.waiting, true)}
  ${group('todos', t('Your to-dos'), g.todos)}
  ${group('shelved', t('Shelved'), g.shelved)}
  ${empty}
</section>`;
  return layout({ title: `${t('Needs you')} · ${BRAND_NAME}`, body, page: 'needs', nav: 'needs' });
}
