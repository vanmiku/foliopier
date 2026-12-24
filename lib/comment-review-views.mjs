import fs from 'node:fs';
import { itemPath } from './store.mjs';
import { esc } from './render.mjs';
import { renderDiff } from './diff.mjs';
import { t } from './i18n.mjs';
import { commentReviewFiles, commentReviewPath } from './comment-reviews.mjs';
import { hidden, jsonBlock, link, statusLine, workflowPage } from './workflow-views.mjs';
const pageIn = (project, title, body, section = t('Comment reviews')) => workflowPage(project, title, body, { section });

const DIFF_LIMIT = 2 * 1024 * 1024;

function diffMarkup(review, files) {
  if (!files?.target) return '';
  let diff;
  try {
    if ([files.source, files.target].some(({ abs }) => fs.statSync(abs).size > DIFF_LIMIT)) {
      diff = { html: `<p>${t('This file is too large to compare.')}</p>` };
    } else {
      diff = renderDiff(fs.readFileSync(files.source.abs, 'utf8'), fs.readFileSync(files.target.abs, 'utf8'), {
        fromV: review.sourceVersion, toV: review.targetVersion, focusQuote: review.original.quote,
      });
    }
  } catch { diff = { html: `<p>${t('The comparison could not read these files.')}</p>` }; }
  return `<div class="comment-review-diff">
    <h3${diff.focused ? '' : ' id="review-quote"'}>${t('Changes from v{a} to v{b}', { a: review.sourceVersion, b: review.targetVersion })}</h3>${diff.html}
  </div>`;
}

function reviewForm(slug, review) {
  return `<form data-work-form="comment-review">
    ${hidden('slug', slug)}${hidden('review', review.id)}
    <div class="workflow-actions"><button class="fp-btn fp-btn--primary" name="decision" value="confirmed" type="submit">${t('Confirm')}</button></div>
    <details><summary class="fp-fold">${t('Still needs changes')}</summary>
      <label>${t('Reason (optional)')}<textarea class="fp-input" name="note" maxlength="2000"></textarea></label>
      <button class="fp-btn" name="decision" value="changes-requested" type="submit">${t('Return for changes')}</button>
    </details>${statusLine}
  </form>`;
}

function reviewCard(meta, review, files, selected) {
  const { project, slug } = meta;
  const v = review.targetVersion, original = review.original;
  const open = version => itemPath(project, slug) + '?' + new URLSearchParams({ v: version, f: review.file, exact: '1' });
  const compare = commentReviewPath(project, slug, v, { change: review.id }) + '#review-quote';
  const status = { pending: t('Awaiting review'), confirmed: t('Confirmed'), 'changes-requested': t('Returned for changes'), superseded: t('Replaced by a newer review') }[review.status];
  const availability = !files ? t('The review version is unavailable.') : !files.target ? t('The new version has no file at this path.') : '';
  const targetVer = meta.versions.find(ver => ver.v === v);
  const replacement = review.replacedBy && meta.reviews.find(row => row.id === review.replacedBy);
  return `<section class="review-row comment-review-item" id="review-${esc(review.id)}" data-comment-review>
    <h2>${esc(review.file)} <small>v${review.sourceVersion} → v${v}</small></h2>
    <p><strong>${status}</strong></p>${availability ? `<p>${availability}</p>` : ''}
    <p class="comment-review-text">${esc(original.text)}</p>
    ${original.quote ? `<blockquote class="comment-review-text">${esc(original.quote)}</blockquote>` : ''}
    ${review.note ? `<p class="comment-review-text">${esc(review.note)}</p>` : ''}
    <div class="workflow-actions">
      ${files ? link(open(review.sourceVersion), t('Open original v{v}', { v: review.sourceVersion })) : ''}
      ${files?.target ? link(open(v), t('Open reviewed v{v}', { v })) : ''}
      ${files && !files.target && targetVer?.main ? link(itemPath(project, slug) + '?' + new URLSearchParams({ v, f: targetVer.main, exact: '1' }), t('Open reviewed v{v}', { v })) : ''}
      ${files?.target ? link(compare, t('View changes')) : ''}
      ${replacement ? link(commentReviewPath(project, slug, replacement.targetVersion) + '#review-' + replacement.id, t('Review v{v}', { v: replacement.targetVersion })) : ''}
    </div>
    ${selected ? diffMarkup(review, files) : ''}
    ${review.status === 'pending' && files ? reviewForm(slug, review) : ''}
  </section>`;
}

export function commentReviewPage(meta, reviews, v, change) {
  const rows = reviews.filter(review => review.targetVersion === v).map(review => ({ review, files: commentReviewFiles(meta, review) }));
  const pending = rows.filter(({ review, files }) => review.status === 'pending' && files).length;
  const history = [...new Set(reviews.map(review => review.targetVersion))].filter(version => version !== v).sort((a, b) => b - a);
  const newer = meta.versions.at(-1).v > v;
  const title = t('Comment review · {title} v{v}', { title: meta.versions.find(ver => ver.v === v)?.title || meta.title, v });
  return pageIn(meta.project, title, `
    <p>${t('{n} comment to review|{n} comments to review', { n: pending })}</p>
    ${newer ? `<p>${t('A newer version has been published. These reviews belong to v{v}.', { v })}</p>` : ''}
    ${history.length ? `<nav class="workflow-actions" aria-label="${t('Comment review history')}">${history.map(version => link(commentReviewPath(meta.project, meta.slug, version), t('Review v{v}', { v: version }))).join('')}</nav>` : ''}
    ${rows.map(({ review, files }) => reviewCard({ ...meta, reviews }, review, files, review.id === change)).join('')}
    ${jsonBlock('workflow-data', { project: meta.project })}`);
}
