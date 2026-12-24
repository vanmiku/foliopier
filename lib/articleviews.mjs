import { esc, fmtSize } from './render.mjs';
import { t, kindLabel, lang } from './i18n.mjs';
import { fallbackAgent } from './agents.mjs';
import { UI } from './icon-set.mjs';

// 文档页右栏（docs/design/round-2.md 第 5.5 节）：顶上的标签是和这个项目有关的 agent 各一个（在这里有会话的，和发布这一版的；按 AGENTS 的顺序，如「Claude Code | Codex」）再加「批注 N」，右边是收起按钮。
// 别的 agent 的标签带着 hidden 输出：它在这个项目里有了会话，article-sessions.js 就把标签显示出来。
// agent 标签共用同一个会话面板：选哪个就只显示这个 agent 在本项目里的会话（会话卡、选择器和输入框都跟着它走）。
// 电脑上右栏排在正文旁边（≥1200px 宽、≥600px 高），窄一些时是右侧抽屉；手机（<1024px）上它是「问 Agent」打开的底部弹出层（只有会话）。
//   · 会话面板（#article-conversation-pane）只在会话功能开着时有：默认连发布正在看的这一版的那个会话（ver.session），不跟项目里最新的会话；
//     找不到它就写「找不到发布这篇的会话。」，由用户用「选一个会话」自己选，绝不自动改连别的会话；选择器里列出这个项目文件夹里两种工具的全部会话；
//   · 批注面板（#article-comments-pane）总有：正文里的批注按序号列出，点一下跳到那一句；
//   · 目录不在这里：电脑上只有工具栏的「目录」按钮，手机上是底部工具栏打开的独立弹出层（docSheets）。
// 打开右栏：电脑上是工具栏右端的 [data-tool=rail] 和 ] 键（article-sessions.js），手机上是 docBar 里的「问 Codex」。
// sessions 为 null 表示会话功能关着：没有会话标签和会话面板，也不输出 #article-session-data。
// agents：登记表（views.mjs 的 agentsForBrowser()：{ [id]: { name, short, icon, caps } }，顺序就是标签的顺序）
export function articleSidebar({ sessions, review = [], project, slug, ver, file, scope, reason, agents = {}, icons = {}, askLabel, comments = { open: 0, hint: '' } }) {
  const chat = sessions !== null && sessions !== undefined;
  const data = chat ? {
    sessions,
    project,
    scope,
    reason,
    id: `${project}/${slug}`,
    v: ver.v,
    file,
    title: ver.title,
    agent: ver.agent,
    // 发布正在看的这一版的会话：右栏默认连它（article-sessions.js）；远程发布的、手动发的没有可连的会话
    publisher: (sessions || []).find(s => s.original)?.id || ver.session || null, // a subagent publishes for its conversation
    publisherAgent: ver.agent || null,
    remote: Boolean(ver.remote),
    publishedAt: ver.time,
    // 认识的 agent（顺序就是标签的顺序）、它们的名字、图标和能力：article-sessions.js 按它画标签、会话列表里的图标和发送通道
    agents,
    neutralIcon: icons.bot || '',
    defaultAgent: fallbackAgent(),
  } : null;
  // 标签里写全名；放不下时（article-sessions.js 给标签条设 data-fit）换成 AGENTS 里的 short，简称是什么都行，不要求是全名的前缀。
  // 简称和全名一样（Codex）就只写一份
  const agentList = Object.entries(agents).map(([id, a]) => ({ id, ...a }));
  const publishedBy = (sessions || []).find(s => s.original || s.id === ver.session)?.agent || ver.agent;   // 同 article-sessions.js 的 publisherAgent
  const involved = new Set([publishedBy, ...(sessions || []).map(s => s.agent)].filter(id => Object.hasOwn(agents, id)));
  if (!involved.size && agentList.length) involved.add(agentList[0].id);   // 一家都没有时也要有一个标签代表会话面板（和 article-sessions.js 的 initialAgent 一致）
  const tabName = a => (a.short && a.short !== a.name ? `<span class="fp-aside-tab-long">${esc(a.name)}</span><span class="fp-aside-tab-short" aria-hidden="true">${esc(a.short)}</span>` : esc(a.name));
  const agentTab = a => `<button type="button" role="tab" id="aside-tab-${esc(a.id)}" class="fp-aside-tab" data-aside-tab="${esc(a.id)}" data-agent-tab="${esc(a.id)}" aria-selected="false" aria-controls="article-conversation-pane" tabindex="-1"${involved.has(a.id) ? '' : ' hidden'} title="${esc(a.name)}" aria-label="${esc(a.name)}"><span class="article-agent-icon ag-${esc(a.id)}" aria-hidden="true">${a.icon || ''}</span><span class="fp-aside-tab-name">${tabName(a)}</span></button>`;
  const tabs = `<div class="fp-aside-tabs" role="tablist" aria-label="${t('Right pane')}">${chat ? agentList.map(agentTab).join('') : ''}<button type="button" role="tab" id="aside-tab-comments" class="fp-aside-tab" data-aside-tab="comments" aria-selected="false" aria-controls="article-comments-pane" tabindex="-1">${t('Comments')}<em data-doc-comments-n data-hide-zero>${comments.open || ''}</em></button></div>`;
  // 标签放不下时，article-sessions.js 把一部分 agent 标签收进这里（和这个项目无关的不在里面）；菜单项由它按收进去的标签生成。
  // 放在标签条外面：标签条里只能有标签
  const more = chat ? `<div class="fp-menu-wrap article-more-agents" data-more-agents hidden><button type="button" class="article-more-btn" data-menu aria-expanded="false" aria-controls="article-more-agents" aria-label="${t('More agents')}" title="${t('More agents')}">${t('More')}${UI.down}</button><div class="fp-menu fp-menu--end" id="article-more-agents" hidden></div></div>` : '';
  const conversation = chat ? `<section class="article-conversation" id="article-conversation-pane" role="tabpanel" tabindex="0" aria-labelledby="aside-tab-${esc(agentList[0]?.id || 'comments')}">
    <div class="article-chat-panel" id="article-chat-panel"><div class="article-session-picker"><div class="article-session-target"><span class="article-target-icon" data-article-target-icon aria-hidden="true"></span><span class="article-target-copy"><small><span data-article-target-mode></span><span class="article-session-state" role="status"></span></small><strong data-article-target-title></strong></span><span class="article-target-actions"><button type="button" class="act article-session-switch" data-article-switch data-session-id="" aria-haspopup="listbox" aria-expanded="false" aria-controls="article-session">${t('Switch session')}${UI.down}</button><button type="button" class="linkish article-picker-details" data-article-details aria-expanded="false" aria-controls="article-session-detail">${t('Session details')}</button></span></div><div class="article-session-picker-popover" hidden><label class="article-picker-search"><span class="article-session-label">${t('Search conversations')}</span><input type="search" id="article-session-search" placeholder="${t('Search conversations')}" autocomplete="off" aria-controls="article-session"></label><div id="article-session" role="listbox" aria-label="${t('Conversations')}"></div><p class="article-picker-empty set-hint" hidden>${t('No matching conversations.')}</p></div></div>
    <div class="article-missing" data-article-missing hidden><p data-article-missing-text>${t('Can\'t find the session that published this.')}</p><button type="button" class="act" data-article-choose>${t('Choose a session')}</button></div>
    <p class="article-session-note set-hint" data-article-note role="status" hidden></p>
    <p class="article-session-detail" id="article-session-detail" data-article-session-detail hidden></p>
    <div class="article-delivery" role="status" aria-live="polite" hidden><p></p><small></small><button type="button" class="linkish" data-article-cancel-delivery hidden>${t('Cancel queued message')}</button></div>
    <div class="article-messages" role="region" tabindex="0" aria-label="${t('Recent conversation')}"></div>
    <div class="article-selection" hidden><p>${t('Selected from the article')}</p><blockquote></blockquote><div><button type="button" class="act" data-article-quote>${t('Add to question')}</button><button type="button" class="linkish" data-article-clear-selection>${t('Cancel')}</button></div></div>
    <div class="article-compose-bar"><button type="button" class="article-compose-summary linkish" id="article-compose-summary" data-article-send-help aria-expanded="false" aria-controls="article-send-reason"></button><button type="button" class="act" data-article-compose-toggle aria-expanded="false" aria-controls="article-compose" aria-describedby="article-compose-summary">${t('Record a question')}</button></div><p class="article-send-reason set-hint" id="article-send-reason" hidden></p><button type="button" class="linkish article-reconnect" data-article-reconnect hidden>${t('Retry connection')}</button><form class="article-compose" id="article-compose" hidden><div class="article-quote" hidden><p>${t('Attached article passage')}</p><blockquote></blockquote><button type="button" class="linkish" data-article-unquote>${t('Remove quote')}</button></div><label for="article-message">${t('Question to keep for {agent}', { agent: ver.agent || t('Agent') })}</label><textarea id="article-message" maxlength="8000" rows="2" aria-describedby="article-compose-hint"></textarea><div class="article-image-preview" aria-label="${t('Attached images')}" hidden></div><input id="article-image-files" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden><p class="article-send-hint set-hint" id="article-compose-hint"></p><p class="set-hint" data-steer-unavailable hidden>${t('This connection can queue messages. To steer the current turn, use Codex.')}</p><div class="article-compose-actions"><button type="button" class="act" data-article-add-image hidden>${t('Add images')}</button><button type="button" class="act" data-article-copy>${t('Copy question')}</button><button type="submit" class="act" disabled>${t('Send')}</button><button type="button" class="act" data-codex-steer hidden>${t('Steer now')}</button></div></form><p class="article-send-status" role="status" aria-live="polite"></p></div></section>` : '';
  const commentsPane = `<section class="article-comments" id="article-comments-pane" role="tabpanel" tabindex="0" aria-labelledby="aside-tab-comments" hidden><ol class="fp-doc-comments" data-doc-comments></ol><p class="fp-doc-hint" data-doc-comments-empty${comments.open ? ' hidden' : ''}>${esc(comments.hint)}</p>${commentSendBar()}</section>`;
  const rail = `<div class="article-rail-mask" hidden></div><aside class="article-rail" id="article-rail" aria-label="${t('Document companion')}" data-ask-label="${esc(askLabel)}" data-has-chat="${chat ? '1' : '0'}">
    <div class="article-drawer-head"><strong>${t('Document companion')}</strong><button type="button" class="act" data-article-close>${t('Close')}</button></div>
    <div class="article-rail-toolbar">${tabs}${more}${chat ? `<button type="button" class="linkish article-expand" data-article-expand aria-label="${t('Expand conversation')}" title="${t('Expand conversation')}">${icons.expand || ''}<span>${t('Expand')}</span></button>` : ''}<button type="button" class="article-rail-hide" data-rail-toggle aria-controls="article-rail" aria-expanded="true" aria-label="${t('Hide right pane')}" title="${t('Hide right pane')}">${icons.hide || ''}</button></div>
    ${conversation}
    ${commentsPane}
  </aside>${chat ? `<script type="application/json" id="article-session-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>` : ''}`;
  return { rail };
}

// 标题下的文件标签（docs/design/round-2.md 第 5.5 节）。files 是能在页面里看的文件 [{ path, kind, size }]（主文件在最前），
// current 是正在看的文件的 path，hrefOf(file) 给出链接。返回 { tabs, pop }：tabs 交给 fileNavigation() 包起来（手机上可以横向滑动），
// pop 放在它后面（浮层不能放在会滚动的标签条里）。
//   · 文件数不超过 max：全部列成标签；
//   · 超过 max：前 max - 1 个是标签（当前文件一定在里面，不在前面就换到最后一格），最后一格是「全部 N ▾」，
//     点开的 #fp-files-pop 列出 all 里的每一个文件（包括只能下载的），写名字、类型和大小；
//   · all 比标签多（有只能下载的文件）时也有「全部 N ▾」，免得那些文件找不到。开合在 static/doc-tools.js。
export function fileTabs(files, current, { max = 6, hrefOf, all = files } = {}) {
  const tab = f => `<a class="tab${f.path === current ? ' on' : ''}"${f.path === current ? ' aria-current="page"' : ''} title="${esc(f.path)}" href="${esc(hrefOf(f))}"><span class="tab-kind">${esc(kindLabel(f.kind))}</span><span class="tab-name">${esc(f.path)}</span></a>`;
  const over = files.length > max;
  let shown = files;
  if (over) {
    shown = files.slice(0, max - 1);
    const now = files.find(f => f.path === current);
    if (now && !shown.includes(now)) shown = [...shown.slice(0, max - 2), now];
  }
  const menu = over || all.length > files.length;
  const button = menu ? `<button type="button" class="fp-files-all" aria-controls="fp-files-pop" aria-expanded="false">${t('All {n}', { n: all.length })}${UI.down}</button>` : '';
  const pop = menu ? `<div class="fp-pop fp-files-pop" id="fp-files-pop" role="region" aria-label="${t('Files')}" hidden><ul>${all.map(f => `<li><a href="${esc(hrefOf(f))}"${f.path === current ? ' aria-current="page"' : ''} title="${esc(f.path)}"><span class="fp-files-name">${esc(f.path)}</span><small>${esc(kindLabel(f.kind))} · ${esc(fmtSize(f.size))}</small></a></li>`).join('')}</ul></div>` : '';
  return { tabs: shown.map(tab).join('') + button, pop };
}

// ---------- 版本：元信息里的「v2 ▾」和它的浮层（第 5.5 节）----------
// 逐个文件比较两个版本（路径相同，比 sha1；没有 sha1 就比大小）。以下划线开头的是内部文件，不算。
// changed：两版都有、内容不同；added：只有 ver 有；removed：只有 prev 有。changed 和 added 按 ver.files 的顺序。
export function versionChanges(prev, ver) {
  const listed = v => (v?.files || []).filter(f => !String(f.path).startsWith('_'));
  const before = new Map(listed(prev).map(f => [f.path, f]));
  const differs = (a, b) => (a.sha1 && b.sha1 ? a.sha1 !== b.sha1 : a.size !== b.size);
  const changed = [], added = [];
  for (const f of listed(ver)) {
    const old = before.get(f.path);
    if (!old) added.push(f.path);
    else if (differs(old, f)) changed.push(f.path);
  }
  const now = new Set(listed(ver).map(f => f.path));
  return { changed, added, removed: [...before.keys()].filter(path => !now.has(path)) };
}

// 版本对比默认打开的文件：changed 和 added 里，按 ver.files 的顺序，第一个能对比的；没有就是 null。
export function firstChangedFile(prev, ver, isDiffable) {
  const { changed, added } = versionChanges(prev, ver);
  const touched = new Set([...changed, ...added]);
  return (ver?.files || []).map(f => f.path).find(path => touched.has(path) && isDiffable(path)) ?? null;
}

// 「改了：a.md、b.csv」：最多 3 个，再多写「等 N 个」。第一版没有上一版可比，写「文件：…」。
function filesLine(names, first, removed = []) {
  const sep = lang() === 'zh' ? '、' : ', ';
  const list = all => { const shown = all.slice(0, 3).map(esc).join(sep), rest = all.length - 3; return rest > 0 ? t('{files} and {n} more', { files: shown, n: rest }) : shown; };
  const lines = [];
  if (names.length) lines.push(first ? t('Files: {files}', { files: list(names) }) : t('Changed: {files}', { files: list(names) }));
  if (removed.length) lines.push(t('Removed: {files}', { files: list(removed) }));   // a version that only deletes files still says so
  return lines.map(x => `<p class="fp-ver-files">${x}</p>`).join('');
}

// 浮层（#fp-ver-pop）：每个版本一行 li[data-v]：版本号、时间、说明、改了哪些文件，以及两个操作「查看」「和当前对比」。
// 当前看的那一版标 aria-current，没有「和当前对比」。items 从新到旧：
// { v, time, iso, note, files: [路径], removed: [路径], first: 是不是第一版, latest, view: 链接, compare: 链接 | null }（只删文件的版本没有对比链接：对比只能显示改动和新增）
export function versionPopover({ items, current }) {
  const row = x => {
    const here = x.v === current;
    return `<li data-v="${x.v}" class="fp-ver-row${here ? ' on' : ''}"${here ? ' aria-current="true"' : ''}>
      <div class="fp-ver-head"><b>v${x.v}</b>${x.latest ? `<span class="fp-ver-tag">${t('Latest')}</span>` : ''}<time datetime="${esc(x.iso)}">${esc(x.time)}</time></div>
      ${x.note ? `<p class="fp-ver-note">${esc(x.note)}</p>` : ''}${filesLine(x.files, x.first, x.removed)}
      <div class="fp-ver-acts"><a data-ver-view href="${esc(x.view)}"${here ? ' aria-current="page"' : ''}>${t('View')}</a>${!here && x.compare ? `<a data-ver-compare href="${esc(x.compare)}">${t('Compare with current')}</a>` : ''}</div>
    </li>`;
  };
  return `<div class="fp-pop fp-ver-pop" id="fp-ver-pop" role="dialog" aria-label="${t('Versions')}" hidden><ol>${items.map(row).join('')}</ol></div>`;
}

// 目录：工具栏「目录」按钮打开的浮层（#fp-toc-pop）。没有标题就没有浮层。页边不放目录，放批注（R18）。
const tocList = toc => `<ol>${toc.map(x => `<li class="d${x.depth}"><a href="#${esc(x.id)}">${x.text}</a></li>`).join('')}</ol>`;
export function tocPopover(toc) {
  return toc.length ? `<div class="fp-pop fp-toc-pop" id="fp-toc-pop" role="dialog" aria-label="${t('Contents')}" hidden><nav class="toc" aria-label="${t('Contents')}">${tocList(toc)}</nav></div>` : '';
}

// 手机「目录」弹出层里的内容：只有目录这一层（第 5.5 节）。验收清单和交接卡在文档的「⋯」菜单里，这里不再分段。
// 给 docSheets 的 #doc-sheet-toc 用。navId 可以指定 nav 的 id。
export function contentsTabs({ toc = [], prefix, navId = '' }) {
  const tocId = navId || `${prefix}-toc`;
  const links = toc.map(x => `<li class="d${x.depth}"><a href="#${esc(x.id)}">${x.text}</a></li>`).join('');
  return `<nav class="toc" id="${tocId}" aria-label="${t('Contents')}">${links ? `<ol>${links}</ol>` : `<p class="set-hint">${t('This file has no headings.')}</p>`}</nav>`;
}

// 手机底部工具栏（第 5.6 节）：目录 · 批注（带数字）· 问 Agent · 项目（R19）。前三个点开是底部弹出层，会话功能关着时没有「问」（第 5.12 节）；「项目」打开项目列表。
// 它在 .fp-doc-tools 里，只在手机上显示；电脑上的目录是工具栏的「目录」按钮，批注在右栏的「批注」标签里。
// 「目录」和「批注」打开独立的弹出层（docSheets），数字由 app.js 跟着批注更新；「问」打开 #article-rail（[data-article-open] 由 article-sessions.js 接管）。
// ask: { label: 电脑上的「问 Codex」, short: 手机上的短名 } | null
export function docBar({ comments = 0, ask = null, icons = {} }) {
  const button = (name, label, icon, attrs, extra = '') => `<button type="button" class="fp-doc-bar-btn" data-sheet="${name}"${attrs}>${icon || ''}<span class="fp-doc-bar-label">${label}</span>${extra}</button>`;
  return `<nav class="fp-doc-bar" aria-label="${t('Document tools')}">${
    button('toc', esc(t('Contents')), icons.toc, ' aria-controls="doc-sheet-toc" aria-haspopup="dialog"')}${
    button('comments', esc(t('Comments')), icons.comments, ' aria-controls="doc-sheet-comments" aria-haspopup="dialog"', `<b class="fp-doc-bar-n" data-doc-comments-n data-hide-zero>${comments || ''}</b>`)}${
    ask ? button('agent', `<span class="fp-doc-bar-long">${esc(ask.label)}</span><span class="fp-doc-bar-short">${esc(ask.short)}</span>`, icons.ask, ` data-article-open="conversation" aria-controls="article-rail" title="${esc(ask.label)}"`) : ''}${
    // 项目：和项目页的「‹ 项目」同一个列表（#side），在文档上原地打开；没有脚本时跳到首页的项目列表。app.js 接管点击（a[data-side-open]）
    `<a class="fp-doc-bar-btn" href="/#side" data-side-open role="button" aria-controls="side" aria-haspopup="dialog" aria-expanded="false">${icons.projects || ''}<span class="fp-doc-bar-label">${esc(t('Projects'))}</span></a>`}</nav>`;
}

// 批注列表下面的一行：把没发过的批注一次交给 agent。文字由 app.js 按批注数据填（renderSend）；没有批注时不显示。
export const commentSendBar = () => '<div class="fp-cm-send" data-cm-send hidden><button type="button" class="fp-btn fp-btn--primary" data-cm-send-all></button><p data-cm-send-note role="status" aria-live="polite" hidden></p></div>';

// 手机上的独立弹出层（<dialog class="fp-sheet">，app.js 用 showModal() 打开）：「批注」和「目录」都有（批注列表和右栏的「批注」标签一样由 app.js 按批注数据画）。
export function docSheets({ toc = [], comments = { open: 0, hint: '' } }) {
  const close = `<button type="button" class="fp-sheet-close" data-sheet-close>${t('Close')}</button>`;
  const tocSheet = `<dialog class="fp-sheet fp-doc-sheet" id="doc-sheet-toc" aria-labelledby="doc-sheet-toc-h"><header class="fp-sheet-head"><h2 id="doc-sheet-toc-h">${t('Contents')}</h2>${close}</header><div class="fp-doc-sheet-body">${contentsTabs({ toc, prefix: 'doc-sheet-contents' })}</div></dialog>`;
  return `${tocSheet}<dialog class="fp-sheet fp-doc-sheet" id="doc-sheet-comments" aria-labelledby="doc-sheet-comments-h"><header class="fp-sheet-head"><h2 id="doc-sheet-comments-h">${t('Comments')} <em data-doc-comments-n>${comments.open}</em></h2>${close}</header>
  <div class="fp-doc-sheet-body"><ol class="fp-doc-comments" data-doc-comments></ol><p class="fp-doc-hint" data-doc-comments-empty${comments.open ? ' hidden' : ''}>${esc(comments.hint)}</p>${commentSendBar()}</div>
  <footer class="fp-sheet-foot"><button type="button" class="fp-btn" data-sheet-add-comment>${t('Add a comment')}</button><a class="fp-btn fp-btn--text" href="#comments" data-sheet-all-comments>${t('All comments and replies')}</a></footer></dialog>`;
}
