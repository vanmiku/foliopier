import fs from 'node:fs';
import { questionsOf, summarize } from './approval.mjs';
import { samePublication, publicationKey } from './store.mjs';
import { t } from './i18n.mjs';
import { esc } from './render.mjs';
import { exactFile, comparisonLink } from './version-review.mjs';
import { readResponses } from './responses.mjs';
import { workflowPage, workflowHref, itemHref, link, option, button, jsonBlock, statusLine, hidden } from './workflow-views.mjs';
const pageIn = (project, title, body, section = t('Decisions')) => workflowPage(project, title, body, { section });

export const decisionHref = (project, id) => workflowHref(project, 'decisions', { id });
export function decisionStatus(state) {
  return state === 'current' ? t('Current decision') : state === 'replaced' ? t('Replaced') : t('Withdrawn');
}

function originalSource(project, source) {
  const responses = readResponses(project, source.slug);
  const rows = source.type === 'approval' ? responses.approvals : responses.comments;
  const record = rows.find(row => row.id === source.id && row.v === source.v);
  const file = exactFile(project, source.slug, source.v, source.file);
  const valid = record && samePublication(file?.ver, source.publication, record.submittedAt || record.createdAt);
  if (!valid) return null;
  const q = new URLSearchParams({ v: source.v, f: source.file, exact: '1', publication: publicationKey(file.ver) });
  return { record, file, document: itemHref(project, source.slug) + '?' + q };
}

function sourceHref(project, source, original) {
  if (!original) return '';
  if (source.type === 'approval') return workflowHref(project, 'decisions', { slug: source.slug, type: source.type, source: source.id, view: 'answer' });
  if (original.record.comparison) return comparisonLink(project, source.slug, original.record.comparison, source.id);
  return original.document + '#cm-' + encodeURIComponent(source.id);
}

function sourceInfo(project, source) {
  const original = originalSource(project, source);
  const label = source.type === 'approval' ? t('Approval answer') : t('Internal comment');
  return `<section class="workflow-source"><h3>${t('Source')}</h3>
    <p>${original ? link(sourceHref(project, source, original), source.title) : esc(source.title)} · v${source.v} · ${label} · <code>${esc(source.id)}</code></p>
    ${!original ? `<p>${t('The source is unavailable. The saved excerpt is shown below.')}</p>` : ''}
    <blockquote>${esc(source.quote)}</blockquote></section>`;
}

function approvalAnswerPage(project, source, nav) {
  const original = originalSource(project, source);
  const title = t('Approval answer');
  if (!original) return pageIn(project, title, nav + sourceInfo(project, source));
  const { record, file, document } = original;
  let questions = [];
  try {
    if (fs.statSync(file.abs).size <= 2 * 1024 * 1024) questions = questionsOf(fs.readFileSync(file.abs, 'utf8'));
  } catch {}
  const text = questions.length ? summarize(source.title, source.v, questions, record.answers) : JSON.stringify(record.answers, null, 2);
  return pageIn(project, title, nav + `<p>${link(document, source.title)} · v${source.v} · <code>${esc(record.id)}</code></p><pre class="workflow-multiline">${esc(text)}</pre>`);
}

function decisionForm({ source, current }) {
  return `<form data-work-form="decision">${hidden('action', current ? 'replace' : 'create')}
    ${current ? hidden('id', current.id) : hidden('slug', source.slug) + hidden('type', source.type) + hidden('source', source.id) + hidden('publication', source.publication)}
    <label>${t('Title')}<input name="title" value="${esc(current?.title || '')}" maxlength="200" required></label>
    <label>${t('Decision')}<textarea name="conclusion" maxlength="5000" required></textarea></label>
    <label>${current ? t('Reason for replacement') : t('Reason for the decision')}<textarea name="reason" maxlength="2000" required></textarea></label>
    <div>${button(current ? t('Replace decision') : t('Save decision'), '', 'btn')}</div>${statusLine}</form>`;
}

export function decisionsPage(project, state, q, source) {
  const home = workflowHref(project, 'decisions');
  const nav = `<p>${link(home, t('Project decisions'))}</p>`;
  const title = t('Project decisions'), data = jsonBlock('workflow-data', { project });
  if (source) {
    if (source.type === 'approval' && q.get('view') === 'answer') return approvalAnswerPage(project, source, nav);
    const n = state.decisions.filter(d => d.source.id === source.id && d.source.slug === source.slug && d.source.type === source.type).length;
    return pageIn(project, t('Record as a decision'), nav + sourceInfo(project, source)
      + (n ? `<p>${t('{n} decision already uses this source.|{n} decisions already use this source.', { n })}</p>` : '')
      + decisionForm({ source }) + data);
  }
  const current = state.decisions.find(d => d.id === q.get('id'));
  if (current) {
    const plain = [current.title, decisionStatus(current.state) + ' · ' + current.confirmedAt, current.conclusion, current.reason,
      sourceHref(project, current.source, originalSource(project, current.source))].join('\n\n');
    return pageIn(project, current.title, nav + `<p>${decisionStatus(current.state)} · <time datetime="${current.confirmedAt}">${current.confirmedAt.slice(0, 10)}</time></p>
      <p class="workflow-multiline">${esc(current.conclusion)}</p><h2>${t('Reason for the decision')}</h2><p class="workflow-multiline">${esc(current.reason)}</p>
      ${current.replaces ? `<p>${link(decisionHref(project, current.replaces), t('Previous decision'))}</p>` : ''}
      ${current.replacedBy ? `<p>${link(decisionHref(project, current.replacedBy), t('Replacement decision'))}</p>` : ''}
      ${current.changeReason ? `<p class="workflow-multiline">${esc(current.changeReason)}</p>` : ''}
      ${sourceInfo(project, current.source)}
      <details><summary class="fp-fold">${t('Copy decision')}</summary><textarea readonly id="decision-copy" aria-label="${t('Decision')}">${esc(plain)}</textarea><button type="button" class="act" data-copy-id="decision-copy">${t('Copy')}</button></details>
      ${current.state === 'current' ? `<details><summary class="fp-fold">${t('Replace decision')}</summary>${decisionForm({ current })}</details>
      <details><summary class="fp-fold">${t('Withdraw decision')}</summary><form data-work-form="decision">${hidden('action','withdraw')}${hidden('id', current.id)}
        <label>${t('Reason for withdrawal')}<textarea name="reason" maxlength="2000" required></textarea></label><div>${button(t('Withdraw decision'))}</div>${statusLine}</form></details>` : ''}` + data);
  }
  const search = (q.get('search') || '').slice(0, 200);
  const history = q.get('show') === 'history';
  const needle = search.toLocaleLowerCase();
  const list = state.decisions.slice().reverse().filter(d => (history || d.state === 'current') && [d.title, d.conclusion, d.reason].some(value => value.toLocaleLowerCase().includes(needle)));
  return pageIn(project, title, `<form method="get"><div class="workflow-row"><label>${t('Search decisions')}<input name="search" value="${esc(search)}" maxlength="200"></label>
    <label>${t('Show')}<select name="show">${option('', t('Current decisions'), !history)}${option('history', t('Decision history'), history)}</select></label>${button(t('Search'))}</div></form>
    ${list.length ? `<ul>${list.map(d => `<li><p>${link(decisionHref(project, d.id), d.title)} · ${decisionStatus(d.state)} · ${d.confirmedAt.slice(0, 10)}</p></li>`).join('')}</ul>` : `<p>${t('No decisions found. Use Record as a decision on an approval answer or internal comment.')}</p>`}`);
}
