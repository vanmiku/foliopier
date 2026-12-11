import { esc } from './render.mjs';
import { t } from './i18n.mjs';

// 文档页右栏：发布这份文档的 Agent 会话（docs/design/unified-redesign.md 第 5.6 节）。
// 电脑上是右栏；1024–1199px 是右侧抽屉；手机（<1024px）上是底部弹出层（article-sessions.js 给它加 .fp-sheet）。
// 目录在电脑上挪到了左栏（docLeftPane），右栏里的 [data-article-mode=contents] 只在抽屉和手机弹出层里出现：
// 手机底部工具栏的「目录」打开的就是这个模式，里面是「目录 / 清单与交接」两个标签页（contentsTabs，第 5.11 节）。
// 打开会话的按钮在 docBar 里（电脑上是工具栏里的「问 Codex」，手机上是底部工具栏）。
export function articleSidebar({ sessions, toc, review = [], project, slug, ver, file, scope, reason, agentIcons, icons = {}, askLabel }) {
  const data = {
    sessions,
    project,
    scope,
    reason,
    id: `${project}/${slug}`,
    v: ver.v,
    file,
    title: ver.title,
    agent: ver.agent,
  };
  const rail = `<div class="article-rail-mask" hidden></div><aside class="article-rail" id="article-rail" aria-label="${t('Document companion')}" data-ask-label="${esc(askLabel)}">
    <div class="article-drawer-head"><strong>${t('Document companion')}</strong><button type="button" class="act" data-article-close>${t('Close')}</button></div>
    <div class="article-rail-toolbar"><nav class="article-modes" role="tablist" aria-label="${t('Contents')} / ${t('Agents')}"><button type="button" role="tab" id="article-mode-contents" class="act" data-article-mode="contents" aria-selected="false" aria-controls="article-contents-pane" tabindex="-1">${icons.toc || ''}<span class="article-mode-text">${t('Contents')}</span></button><button type="button" class="act" role="tab" id="article-tab-codex" aria-controls="article-conversation-pane" data-article-agent="codex" aria-selected="false" tabindex="-1"><span class="article-agent-icon ag-codex" aria-hidden="true">${agentIcons.codex}</span><span>Codex</span></button><button type="button" class="act" role="tab" id="article-tab-claude" aria-controls="article-conversation-pane" data-article-agent="claude" aria-selected="false" tabindex="-1"><span class="article-agent-icon ag-claude" aria-hidden="true">${agentIcons.claude}</span><span>Claude Code</span></button></nav><button type="button" class="linkish article-expand" data-article-expand aria-label="${t('Expand conversation')}" title="${t('Expand conversation')}">${icons.expand || ''}<span>${t('Expand')}</span></button><button type="button" class="article-rail-hide" data-rail-toggle aria-controls="article-rail" aria-expanded="true" aria-label="${t('Hide conversation')}" title="${t('Hide conversation')}">${icons.hide || ''}</button></div>
    <section class="article-contents" id="article-contents-pane" role="tabpanel" tabindex="0" aria-labelledby="article-mode-contents" hidden>${contentsTabs({ toc, review, prefix: 'article-contents', navId: 'article-toc' })}</section>
    <section class="article-conversation" id="article-conversation-pane" role="tabpanel" tabindex="0" aria-labelledby="article-tab-codex">
    <div class="article-chat-panel" id="article-chat-panel"><div class="article-session-picker"><button type="button" class="article-session-target" data-article-switch aria-label="${t('Switch conversation')}" aria-haspopup="listbox" aria-expanded="false" aria-controls="article-session"><span class="article-target-copy"><small><span data-article-target-mode></span><span aria-hidden="true"> · </span><span class="article-session-state" role="status"></span></small><strong data-article-target-title></strong></span><span aria-hidden="true">⌄</span></button><button type="button" class="linkish article-picker-details" data-article-details aria-expanded="false" aria-controls="article-session-detail">${t('Session details')}</button><div class="article-session-picker-popover" hidden><label class="article-picker-search"><span class="article-session-label">${t('Search conversations')}</span><input type="search" id="article-session-search" placeholder="${t('Search conversations')}" autocomplete="off" aria-controls="article-session"></label><div id="article-session" role="listbox" aria-label="${t('Conversations')}"></div><p class="article-picker-empty set-hint" hidden>${t('No matching conversations.')}</p></div></div><p class="article-session-detail" id="article-session-detail" data-article-session-detail hidden></p>
    <div class="article-session-update" hidden><span></span><button type="button" class="act" data-article-current>${t('Follow current conversation')}</button></div>
    <div class="article-delivery" role="status" aria-live="polite" hidden><p></p><small></small><button type="button" class="linkish" data-article-cancel-delivery hidden>${t('Cancel queued message')}</button></div>
    <div class="article-messages" tabindex="0" aria-label="${t('Recent conversation')}"></div>
    <div class="article-selection" hidden><p>${t('Selected from the article')}</p><blockquote></blockquote><div><button type="button" class="act" data-article-quote>${t('Add to question')}</button><button type="button" class="linkish" data-article-clear-selection>${t('Cancel')}</button></div></div>
    <div class="article-compose-bar"><button type="button" class="article-compose-summary linkish" id="article-compose-summary" data-article-send-help aria-expanded="false" aria-controls="article-send-reason"></button><button type="button" class="act" data-article-compose-toggle aria-expanded="false" aria-controls="article-compose" aria-describedby="article-compose-summary">${t('Record a question')}</button></div><p class="article-send-reason set-hint" id="article-send-reason" hidden></p><button type="button" class="linkish article-reconnect" data-article-reconnect hidden>${t('Retry connection')}</button><button type="button" class="linkish article-switch-codex" data-article-switch-codex hidden>${t('Switch to Codex')}</button><form class="article-compose" id="article-compose" hidden><div class="article-quote" hidden><p>${t('Attached article passage')}</p><blockquote></blockquote><button type="button" class="linkish" data-article-unquote>${t('Remove quote')}</button></div><label for="article-message">${t('Question to keep for {agent}', { agent: ver.agent || t('Agent') })}</label><textarea id="article-message" maxlength="8000" rows="2" aria-describedby="article-compose-hint"></textarea><div class="article-image-preview" aria-label="${t('Attached images')}" hidden></div><input id="article-image-files" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden><p class="article-send-hint set-hint" id="article-compose-hint"></p><p class="set-hint" data-steer-unavailable hidden>${t('This connection can queue messages. To steer the current turn, use Codex.')}</p><div class="article-compose-actions"><button type="button" class="act" data-article-add-image hidden>${t('Add images')}</button><button type="button" class="act" data-article-copy>${t('Copy question')}</button><button type="submit" class="act" disabled>${t('Send')}</button><button type="button" class="act" data-codex-steer hidden>${t('Steer now')}</button></div></form><p class="article-send-status" role="status" aria-live="polite"></p></div></section>
  </aside><script type="application/json" id="article-session-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
  return { rail };
}

// 文档页左栏（电脑上；docs/design/unified-redesign.md 第 5.6、5.11 节）：
// 本条目的文件、版本历史（只有一个版本时「对比版本」不可用并说明原因）、验收清单和交接卡、目录、批注列表。
// files    [{ name, href, meta, current, icon }]
// versions { items: [{ v, href, time, when, note, agent, current }], compare: { href, label } | null, reason }
// toc      [{ depth, id, text }]（text 是渲染好的 HTML）
// checklists / handoffs [{ href, label }]
// comments { open, hint }：列表由 app.js 按批注数据画（和正文里的朱红小数字一一对应）
export function docLeftPane({ files = [], versions = { items: [] }, toc = [], checklists = [], handoffs = [], comments = { open: 0, hint: '' } }) {
  const count = n => `<em>${n}</em>`;
  const fileRows = files.map(f => `<li><a href="${esc(f.href)}"${f.current ? ' aria-current="page"' : ''} title="${esc(f.name)}">${f.icon || ''}<span class="fp-doc-file-name">${esc(f.name)}</span><small>${esc(f.meta)}</small></a></li>`).join('');
  const versionRows = versions.items.map(x => `<li><a href="${esc(x.href)}"${x.current ? ' aria-current="page"' : ''}><b>v${x.v}</b><span class="fp-doc-ver-text"><span>${esc(x.label)}</span><small><time datetime="${esc(x.time)}" title="${esc(x.when)}">${esc(x.when)}</time>${x.agent ? ` · ${esc(x.agent)}` : ''}</small></span></a></li>`).join('');
  const compare = versions.compare
    ? `<a class="fp-doc-compare" data-doc-compare href="${esc(versions.compare.href)}">${esc(versions.compare.label)}</a>`
    : `<button type="button" class="fp-doc-compare" data-doc-compare disabled aria-describedby="doc-compare-why">${t('Compare versions')}</button>`;
  const links = toc.map(x => `<li class="d${x.depth}"><a href="#${esc(x.id)}">${x.text}</a></li>`).join('');
  const review = [...checklists, ...handoffs];
  return `<aside class="fp-doc-left" id="doc-left" aria-label="${t('About this document')}">
  <section class="fp-doc-sec" aria-labelledby="doc-files-h">
    <h2 class="fp-doc-h" id="doc-files-h">${t('Files')} ${count(files.length)}</h2>
    <ul class="fp-doc-files">${fileRows}</ul>
  </section>
  <section class="fp-doc-sec" aria-labelledby="doc-versions-h">
    <div class="fp-doc-h-row"><h2 class="fp-doc-h" id="doc-versions-h">${t('Versions')} ${count(versions.items.length)}</h2>${compare}</div>
    <ol class="fp-doc-versions">${versionRows}</ol>
    ${versions.compare ? '' : `<p class="fp-doc-hint" id="doc-compare-why">${esc(versions.reason)}</p>`}
  </section>
  ${review.length ? `<section class="fp-doc-sec" aria-labelledby="doc-review-h">
    <h2 class="fp-doc-h" id="doc-review-h">${t('Checks and handoff')}</h2>
    <ul class="fp-doc-links">${review.map(x => `<li><a href="${esc(x.href)}">${x.icon || ''}<span>${esc(x.label)}</span></a></li>`).join('')}</ul>
  </section>` : ''}
  <section class="fp-doc-sec" aria-labelledby="doc-toc-h">
    <h2 class="fp-doc-h" id="doc-toc-h">${t('Contents')}</h2>
    ${links ? `<nav class="toc fp-doc-toc" aria-labelledby="doc-toc-h"><ol>${links}</ol></nav>` : `<p class="fp-doc-hint">${t('This file has no headings.')}</p>`}
  </section>
  <section class="fp-doc-sec" aria-labelledby="doc-comments-h">
    <h2 class="fp-doc-h" id="doc-comments-h">${t('Comments')} <em data-doc-comments-n>${comments.open}</em></h2>
    <ol class="fp-doc-comments" data-doc-comments></ol>
    <p class="fp-doc-hint" data-doc-comments-empty${comments.open ? ' hidden' : ''}>${esc(comments.hint)}</p>
  </section>
</aside>`;
}

// 「目录」弹出层的两个标签页（第 5.11 节）：目录 / 清单与交接（验收清单和交接卡）。
// 会话功能开着时放在 #article-rail 的目录模式里（navId = article-toc），关着时放在独立的 dialog 里（docSheets）。
// 两个按钮是 aria-pressed 的分段控件（ds.css .fp-seg），app.js 切换面板；右栏只保留一个 role=tablist。
export function contentsTabs({ toc = [], review = [], prefix, navId = '' }) {
  const tocId = navId || `${prefix}-toc`, reviewId = `${prefix}-review`;
  const links = toc.map(x => `<li class="d${x.depth}"><a href="#${esc(x.id)}">${x.text}</a></li>`).join('');
  return `<div class="fp-doc-seg fp-seg" role="group" aria-label="${t('Contents')}"><button type="button" data-doc-seg="toc" aria-pressed="true" aria-controls="${tocId}">${t('Contents')}</button><button type="button" data-doc-seg="review" aria-pressed="false" aria-controls="${reviewId}">${t('Checks and handoff')}</button></div>
  <nav class="toc fp-doc-seg-panel" id="${tocId}" data-doc-seg-panel="toc" aria-label="${t('Contents')}">${links ? `<ol>${links}</ol>` : `<p class="set-hint">${t('This file has no headings.')}</p>`}</nav>
  <div class="fp-doc-seg-panel" id="${reviewId}" data-doc-seg-panel="review" hidden><ul class="fp-doc-links">${review.map(x => `<li><a href="${esc(x.href)}">${x.icon || ''}<span>${esc(x.label)}</span></a></li>`).join('')}</ul></div>`;
}

// 手机底部工具栏（第 5.6 节）：目录 · 批注（带数字）· 问 Agent，点开都是底部弹出层；会话功能关着时没有「问」（第 5.12 节）。
// 它在 .fp-doc-tools 里：电脑上只显示「问 Codex」（右栏关着或是抽屉时），目录和批注在左栏。
// 有右栏时「目录」和「问」打开 #article-rail 的两个模式（[data-article-open] 由 article-sessions.js 接管）；
// 没有右栏时「目录」打开独立的弹出层。「批注」总是打开独立的弹出层（docSheets），数字由 app.js 跟着批注更新。
// ask: { label: 电脑上的「问 Codex」, short: 手机上的短名 } | null
export function docBar({ rail = false, comments = 0, ask = null, icons = {} }) {
  const button = (name, label, icon, attrs, extra = '') => `<button type="button" class="fp-doc-bar-btn" data-sheet="${name}"${attrs}>${icon || ''}<span class="fp-doc-bar-label">${label}</span>${extra}</button>`;
  return `<nav class="fp-doc-bar" aria-label="${t('Document tools')}">${
    button('toc', esc(t('Contents')), icons.toc, rail ? ' data-article-open="contents" aria-controls="article-rail"' : ' aria-controls="doc-sheet-toc" aria-haspopup="dialog"')}${
    button('comments', esc(t('Comments')), icons.comments, ' aria-controls="doc-sheet-comments" aria-haspopup="dialog"', `<b class="fp-doc-bar-n" data-doc-comments-n data-hide-zero>${comments || ''}</b>`)}${
    ask ? button('agent', `<span class="fp-doc-bar-long">${esc(ask.label)}</span><span class="fp-doc-bar-short">${esc(ask.short)}</span>`, icons.ask, ` data-article-open="conversation" aria-controls="article-rail" title="${esc(ask.label)}"`) : ''}</nav>`;
}

// 手机上的独立弹出层（<dialog class="fp-sheet">，app.js 用 showModal() 打开）：
// 「批注」总有（列表和左栏一样由 app.js 按批注数据画）；「目录」只在没有右栏时有（有右栏时用右栏的目录模式）。
export function docSheets({ toc = null, review = [], comments = { open: 0, hint: '' } }) {
  const close = `<button type="button" class="fp-sheet-close" data-sheet-close>${t('Close')}</button>`;
  const tocSheet = toc ? `<dialog class="fp-sheet fp-doc-sheet" id="doc-sheet-toc" aria-label="${t('Contents')}"><header class="fp-sheet-head">${close}</header><div class="fp-doc-sheet-body">${contentsTabs({ toc, review, prefix: 'doc-sheet-contents' })}</div></dialog>` : '';
  return `${tocSheet}<dialog class="fp-sheet fp-doc-sheet" id="doc-sheet-comments" aria-labelledby="doc-sheet-comments-h"><header class="fp-sheet-head"><h2 id="doc-sheet-comments-h">${t('Comments')} <em data-doc-comments-n>${comments.open}</em></h2>${close}</header>
  <div class="fp-doc-sheet-body"><ol class="fp-doc-comments" data-doc-comments></ol><p class="fp-doc-hint" data-doc-comments-empty${comments.open ? ' hidden' : ''}>${esc(comments.hint)}</p></div>
  <footer class="fp-sheet-foot"><button type="button" class="fp-btn" data-sheet-add-comment>${t('Add a comment')}</button><a class="fp-btn fp-btn--text" href="#comments" data-sheet-all-comments>${t('All comments and replies')}</a></footer></dialog>`;
}
