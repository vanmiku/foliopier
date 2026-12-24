import { ownPath } from './own-links.mjs';
import { sendHelp } from './send-help.mjs';
import { Marked } from 'marked';
import { cjkFriendly } from './markdown-cjk.mjs';
import hljs from 'highlight.js';
import { esc } from './render.mjs';
import { t, locale } from './i18n.mjs';
import { layout, agentIcon, sessionDisplayTitle, dname, shortDate } from './views.mjs';
import { agentInfo, agentIds } from './agents.mjs';
import { runningOrder, sessionOrder } from './shell.mjs';
import { agentNameHtml, projectPillHtml } from './agentmeta.mjs';
import { foldIcon } from './icon-set.mjs';
const STATE_DOT = { busy: 'busy', needs_input: 'signal', idle: 'idle' };
const DAY = 86400000;
// 分四组：等你确认、在忙、空闲、已结束。前两组按开始时间排（和左栏「运行中」一样，谁刚说了话不会跳到前面），后两组按最近活动排。
// 空闲超过一天的、已结束的各收进一个折叠里（data-fold 是它的名字：sessions.js 每次换新列表时照原样开合）
export function sessionRows(sessions, { filtered = false } = {}) {
  if (!sessions.length)
    return `<p class="set-hint">${filtered ? t('No sessions match this filter.') : t('No sessions have reported here yet. Send a message in your terminal to register it.')}</p>`;
  const row = (s) => {
    const info = agentInfo(s.agent), name = info?.name || s.agent || '';
    const dot = STATE_DOT[s.state] || 'muted';
    return `<a class="fp-row fp-session-row ag-${esc(s.agent || 'other')}" href="/sessions/${encodeURIComponent(s.id)}" data-state="${esc(s.state || '')}"><i class="fp-dot fp-dot--${dot}" aria-hidden="true"></i><span class="fp-session-tool ag-${esc(s.agent || 'other')}" title="${esc(name)}" aria-hidden="true">${agentIcon(info?.known ? s.agent : '')}</span><span class="fp-row-main"><span class="fp-row-title">${esc(sessionDisplayTitle(s))}</span><span class="fp-row-meta">${agentNameHtml(name)}${projectPillHtml(s.project, dname(s.project))}<span class="session-state state-${esc(s.state)}">${stateLabel(s.state)}</span></span>${s.preview ? `<span class="fp-session-last">${esc(s.preview)}</span>` : ''}</span>${Number.isFinite(Date.parse(s.at)) ? `<time class="fp-session-at" datetime="${esc(s.at)}" title="${t('Last activity')}">${shortDate(s.at)}</time>` : ''}</a>`;
  };
  const group = (id, label, list, more = '') => list.length || more
    ? `<section class="fp-session-group" data-group="${id}" aria-labelledby="sessions-${id}-h"><h2 class="fp-sec-h" id="sessions-${id}-h">${label}<em${id === 'waiting' ? ' class="fp-wait-n"' : ''}>${list.length || ''}</em></h2>${list.map(row).join('')}${more}</section>` : '';
  const fold = (id, label, list) => list.length
    ? `<details class="session-fold${id === 'ended' ? ' session-ended' : ''}" data-fold="${id}"><summary>${label} · ${list.length}${foldIcon}</summary>${list.map(row).join('')}</details>` : '';
  const running = runningOrder(sessions), waiting = running.filter((s) => s.state === 'needs_input'), busy = running.filter((s) => s.state !== 'needs_input');
  const rest = sessionOrder(sessions).filter((s) => !running.includes(s)), old = rest.filter((s) => Date.now() - Date.parse(s.at) > DAY);
  // 除了放了一天以上的什么都没有时，就直接列出来，不让人对着一个折叠的空页
  const foldOld = old.length && old.length < running.length + rest.length;
  return group('waiting', stateLabel('needs_input'), waiting)
    + group('busy', stateLabel('busy'), busy)
    + group('idle', stateLabel('idle'), foldOld ? rest.filter((s) => !old.includes(s)) : rest, foldOld ? fold('idle', t('Idle for more than a day'), old) : '')
    + fold('ended', t('Ended'), sessions.filter((s) => s.state === 'ended'));
}
export const sessionFilter = (sessions, agent) => (agent ? sessions.filter((s) => s.agent === agent) : sessions);
// /sessions：会话列表自己的一页（spec 5.4），不带首页的东西。sessions 是筛过项目的列表，all 是全部（下拉框里的选项从它来）
export function sessionsListPage(sessions, { project = '', agent = '', all = sessions } = {}) {
  const shown = sessionFilter(sessions, agent);
  const select = (name, value, label, every, options) => (options.length > 1 || value
    ? `<select id="sessions-${name}" name="${name}" class="fp-input" data-auto-submit aria-label="${label}"><option value="">${every}</option>${options.map(([id, text]) => `<option value="${esc(id)}"${id === value ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>` : '');
  const projects = [...new Set(all.map((s) => s.project).concat(project).filter(Boolean))].map((id) => [id, dname(id)]).sort((a, b) => a[1].localeCompare(b[1]));
  const present = new Set(all.map((s) => s.agent).concat(agent).filter(Boolean));
  const agents = [...agentIds().filter((id) => present.has(id)), ...[...present].filter((id) => !agentIds().includes(id))].map((id) => [id, agentInfo(id)?.name || id]);
  const selects = select('project', project, t('Project'), t('All projects'), projects) + select('agent', agent, t('Agent'), t('All agents'), agents);
  const body = `<header class="page-head fp-head"><div class="page-id"><h1 class="page-title">${t('Sessions')}</h1><p class="page-sub">${t('Terminal sessions')} · ${shown.filter((s) => s.state !== 'ended').length}</p></div></header>
${selects ? `<form class="fp-needs-proj fp-sessions-filter" method="get" action="/sessions">${selects}<noscript><button type="submit" class="fp-btn">${t('Show')}</button></noscript></form>\n` : ''}<section class="session-section session-page-list" data-section="sessions" aria-label="${t('Sessions')}"><div data-session-list data-project="${esc(project)}" data-agent="${esc(agent)}">${sessionRows(shown, { filtered: Boolean(project || agent) })}</div></section>`;
  return layout({ title: t('Sessions'), page: 'sessions', nav: 'sessions', body });
}
export function stateLabel(state) {
  if (state === 'needs_input') return t('Needs confirmation');
  return state === 'busy'
    ? t('Working')
    : state === 'idle'
      ? t('Idle')
      : state === 'ended'
        ? t('Ended')
        : t('Status unknown');
}
// Conversations render Markdown, but never document forms, executable HTML or remote images.
function safeMessageUrl(href) {
  try {
    const url = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? ownPath(url.href) || url.href : null;
  } catch {
    return null;
  }
}
const messageMarkdown = new Marked(cjkFriendly(), {
  gfm: true,
  renderer: {
    html({ text }) {
      return esc(text);
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens),
        url = safeMessageUrl(href);
      return url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    },
    image({ href, text }) {
      const label = esc(text || href),
        url = safeMessageUrl(href);
      return url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    },
    code({ text, lang }) {
      const language = (lang || '').split(/\s+/)[0];
      const code =
        language && hljs.getLanguage(language)
          ? hljs.highlight(text, { language, ignoreIllegals: true }).value
          : esc(text);
      return `<pre><code class="hljs">${code}</code></pre>`;
    }
  }
});
function renderMessage(text) {
  return messageMarkdown
    .parse(String(text || ''))
    .replace(/<table>/g, '<div class="session-table"><table>')
    .replace(/<\/table>/g, '</table></div>');
}
export function messageRows(rows, agent = '') {
  return rows
    .map((m) => {
      if (m.kind === 'tools')
        return `<details class="session-tools"><summary class="fp-fold">${t('{n} tool call|{n} tool calls', { n: m.tools.length })}</summary><p>${esc(m.tools.join(' · '))}</p></details>`;
      const date = m.at ? new Date(m.at) : null;
      const time =
        date && Number.isFinite(date.getTime())
          ? `<time datetime="${date.toISOString()}" title="${esc(date.toLocaleString(locale()))}">${esc(date.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }))}</time>`
          : '';
      const speaker = m.kind === 'user' ? t('You') : agentInfo(agent)?.name || t('Agent');
      return `<article class="session-message session-bubble ${m.kind === 'user' ? 'user' : 'assistant'}" data-agent="${esc(agent)}"><header class="session-message-meta"><strong class="session-speaker">${esc(speaker)}</strong>${time}</header>${m.attachments?.length ? `<p class="session-attachments">${t('{n} attachment|{n} attachments', { n: m.attachments.length })}</p>` : ''}<div class="session-markdown">${renderMessage(m.text)}</div></article>`;
    })
    .join('');
}
// the one thing that helps when a message cannot be sent (lib/send-help.mjs); static/sessions.js draws the same
const sendFix = (help) => !help?.label ? '' : help.copy
  ? `<code>${esc(help.copy)}</code><button type="button" class="act" data-session-copy="${esc(help.copy)}">${esc(help.label)}</button>`
  : `<a class="act" href="${esc(help.href)}">${esc(help.label)}</a>`;
export function sessionPage(s) {
  const help = sendHelp(s);
  const sendHint = help ? help.text : s.canSend && s.connectionSource === 'queue'
    ? t('Codex message queue available')
    : s.canSend
      ? s.transport === 'codex-app'
        ? s.connectionSource === 'daemon' ? t('Connected to the original Codex session') : t('Connected to Codex App')
        : s.transport === 'claude-remote' ? t('Connected to Claude Remote Control') : ['antigravity-rpc', 'opencode-api'].includes(s.transport) ? t('Connected to {agent}', { agent: agentInfo(s.agent)?.name || '' }) : t('Connected to the original tmux session')
      : t('Sending is unavailable. Check the connection or messaging settings.');
  // the title is the session's own title (Task 3); the meta line is tool · project · state, and the phone bar leads back to the list
  const name = agentInfo(s.agent)?.name || s.agent;
  const shownTitle = sessionDisplayTitle(s) || name;
  const body = `<header class="page-head fp-head"><div class="page-id"><h1 class="page-title">${esc(shownTitle)}</h1><p class="page-sub"><span>${esc(name)}</span>${s.project ? `<b>·</b><a href="/p/${encodeURIComponent(s.project)}">${esc(dname(s.project))}</a>` : ''}<b>·</b><span data-session-state>${stateLabel(s.state)}</span></p></div></header>
 <div id="session-chat" data-session-id="${esc(s.id)}"><p class="set-hint">${t('Recent conversation only. Tool output and internal reasoning are not shown.')}</p><div class="session-messages" id="session-messages">${messageRows(s.messages, s.agent)}</div>
 <div class="session-deliveries article-delivery" hidden role="status" aria-live="polite"></div><form id="session-send"><div data-session-compose${help && !help.passing ? ' hidden' : ''}><label for="session-text">${t('Message this session')}</label><textarea id="session-text" name="message" maxlength="12000" rows="4" required${help ? ' disabled' : ''}></textarea><p class="set-hint" data-steer-unavailable hidden>${t('This connection can queue messages. To steer the current turn, use Codex.')}</p><div class="session-compose-actions"><button class="act" type="submit"${help ? ' disabled' : ''}>${t('Send')}</button><button type="button" class="act" data-codex-steer hidden>${t('Steer now')}</button></div></div><p class="set-hint" data-session-send-hint>${esc(sendHint)}</p><p class="session-send-fix" data-session-fix${help?.label ? '' : ' hidden'}>${sendFix(help)}</p><button type="button" class="linkish" data-session-connect hidden>${t('Retry connection')}</button><p class="session-send-status" role="status" aria-live="polite"></p></form></div>`;
  return layout({ title: t('Terminal sessions'), page: 'session', nav: 'sessions', body, data: { project: s.project }, crumbs: [{ text: t('Sessions'), href: '/sessions' }, { text: shownTitle }], phone: { back: { href: '/sessions', label: t('Sessions') }, title: shownTitle } });
}
