import { ownPath } from './own-links.mjs';
import { sendHelp } from './send-help.mjs';
import { Marked } from 'marked';
import { cjkFriendly } from './markdown-cjk.mjs';
import hljs from 'highlight.js';
import { esc } from './render.mjs';
import { t, locale } from './i18n.mjs';
import { layout, agentIcon, sessionDisplayTitle, dname } from './views.mjs';
import { agentInfo, agentCaps } from './agents.mjs';
import { sessionOrder } from './shell.mjs';
import { agentNameHtml, projectPillHtml } from './agentmeta.mjs';
const STATE_DOT = { busy: 'busy', needs_input: 'signal', idle: 'idle' };
// 在忙（含等你确认）在前，再按最近活动；已结束的收在底下
export function sessionRows(sessions) {
  if (!sessions.length)
    return `<p class="set-hint">${t('No sessions have reported here yet. Send a message in your terminal to register it.')}</p>`;
  const row = (s) => {
    const info = agentInfo(s.agent), name = info?.name || s.agent || '';
    const dot = STATE_DOT[s.state] || 'muted';
    return `<a class="fp-row fp-session-row ag-${esc(s.agent || 'other')}" href="/sessions/${encodeURIComponent(s.id)}" data-state="${esc(s.state || '')}"><i class="fp-dot fp-dot--${dot}" aria-hidden="true"></i><span class="fp-session-tool ag-${esc(s.agent || 'other')}" title="${esc(name)}" aria-hidden="true">${agentIcon(info?.known ? s.agent : '')}</span><span class="fp-row-main"><span class="fp-row-title">${esc(sessionDisplayTitle(s))}</span><span class="fp-row-meta">${agentNameHtml(name)}${projectPillHtml(s.project, dname(s.project))}<span class="session-state state-${esc(s.state)}">${stateLabel(s.state)}</span></span>${s.preview ? `<span class="fp-session-last">${esc(s.preview)}</span>` : ''}</span></a>`;
  };
  const active = sessionOrder(sessions),
    ended = sessions.filter((s) => s.state === 'ended');
  return (
    active.map(row).join('') +
    (ended.length
      ? `<details class="session-ended"><summary>${t('Ended')} · ${ended.length}</summary>${ended.map(row).join('')}</details>`
      : '')
  );
}
export function sessionSection(sessions, project = '') {
  return `<details class="session-section" open><summary>${t('Terminal sessions')} · ${sessions.length}</summary><div data-session-list data-project="${esc(project)}">${sessionRows(sessions)}</div></details>`;
}
// /sessions: the session list on its own page (spec 5.4), nothing from the arrivals home
export function sessionsListPage(sessions) {
  const body = `<header class="page-head fp-head"><div class="page-id"><h1 class="page-title">${t('Sessions')}</h1><p class="page-sub">${t('Terminal sessions')} · ${sessions.filter((s) => s.state !== 'ended').length}</p></div></header>
<section class="session-section session-page-list" data-section="sessions" aria-label="${t('Sessions')}"><div data-session-list data-project="">${sessionRows(sessions)}</div></section>`;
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
        return `<details class="session-tools"><summary>${t('{n} tool call|{n} tool calls', { n: m.tools.length })}</summary><p>${esc(m.tools.join(' · '))}</p></details>`;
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
 <div class="session-deliveries article-delivery" hidden role="status" aria-live="polite"></div><form id="session-send"><div data-session-compose${help && !help.passing ? ' hidden' : ''}><label for="session-text">${t('Message this session')}</label><textarea id="session-text" name="message" maxlength="12000" rows="4" required${help ? ' disabled' : ''}></textarea><button class="act" type="submit"${help ? ' disabled' : ''}>${t('Send')}</button><button type="button" class="act" data-codex-steer hidden>${t('Steer now')}</button><p class="set-hint" data-steer-unavailable hidden>${t('This connection can queue messages. To steer the current turn, use Codex.')}</p></div><p class="set-hint" data-session-send-hint>${esc(sendHint)}</p><p class="session-send-fix" data-session-fix${help?.label ? '' : ' hidden'}>${sendFix(help)}</p><button type="button" class="linkish" data-session-connect hidden>${t('Retry connection')}</button><p class="session-send-status" role="status" aria-live="polite"></p></form></div>`;
  return layout({ title: t('Terminal sessions'), page: 'session', nav: 'sessions', body, data: { project: s.project }, crumbs: [{ text: t('Sessions'), href: '/sessions' }, { text: shownTitle }], phone: { back: { href: '/sessions', label: t('Sessions') }, title: shownTitle } });
}
