import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cleanName, itemDir, readMeta } from './store.mjs';
import { updateResponses } from './responses.mjs';
import { exactFile } from './version-review.mjs';
import { kindOf } from './kinds.mjs';
import { t } from './i18n.mjs';

export const isReviewRef = value => typeof value === 'string' && !!value && cleanName(value) === value
  && !/[:\\]/.test(value);
export const isReviewVersion = value => Number.isSafeInteger(value) && value > 0;

export class CommentReviewError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const unavailable = () => new CommentReviewError('review-version-unavailable', t('The review version is unavailable.'), 409);
const conflict = () => new CommentReviewError('review-changed', t('This comment review has already changed.'), 409);
const missingItem = () => new CommentReviewError('review-item-missing', t('The item for this comment review is unavailable.'), 404);

export const commentReviewPath = (project, slug, v, query = {}) =>
  `/workflow/${encodeURIComponent(project)}/comment-review?${new URLSearchParams({ slug, v, ...query })}`;

export function commentReviewFiles(meta, review) {
  if (!meta) return null;
  const { project, slug } = meta;
  const file = review.file;
  const source = exactFile(project, slug, review.sourceVersion, file, meta);
  const targetVersion = meta.versions.find(v => v.v === review.targetVersion);
  if (!source || !targetVersion) return null;
  try {
    if (!fs.statSync(path.join(itemDir(project, slug), `v${targetVersion.v}`)).isDirectory()) return null;
  } catch { return null; }
  const target = exactFile(project, slug, review.targetVersion, file, meta);
  if (!target && targetVersion.files.some(f => f.path === file)) return null;
  return { source, target };
}

function requireItem(project, slug) {
  const meta = isReviewRef(project) && isReviewRef(slug) && readMeta(project, slug);
  if (!meta) throw missingItem();
  return { ...meta, project, slug };
}

export async function requestCommentReviews(project, slug, v, ids) {
  if (!isReviewVersion(v) || !Array.isArray(ids) || !ids.length || ids.length > 100
    || ids.some(id => typeof id !== 'string' || !/^c[0-9a-f]{6}$/.test(id))) {
    throw new CommentReviewError('review-invalid-request', t('Specify a published version and up to 100 internal comment IDs.'));
  }
  requireItem(project, slug);
  return updateResponses(project, slug, r => {
    const meta = requireItem(project, slug);
    const at = new Date().toISOString();
    let created = 0;
    const reviews = [...new Set(ids)].map(id => {
      const previous = r.commentReviews.findLast(review => review.commentId === id);
      const existing = r.commentReviews.find(review => review.commentId === id && review.targetVersion === v);
      if (existing) return existing;
      const comment = r.comments.find(c => c.id === id);
      if (!comment || comment.comparison || typeof comment.file !== 'string' || kindOf(comment.file) !== 'md') {
        throw new CommentReviewError('review-comment-ineligible', t('Comment {id} is not an internal Markdown comment on this item.', { id }));
      }
      if (comment.v >= v || comment.resolvedIn > v || previous?.targetVersion >= v || previous?.status === 'confirmed') throw conflict();
      const review = {
        id: 'r' + crypto.randomBytes(8).toString('hex'), commentId: id, file: comment.file,
        sourceVersion: comment.v, targetVersion: v, status: 'pending', requestedAt: at,
        original: { text: comment.text, quote: comment.quote, heading: comment.heading },
      };
      if (!commentReviewFiles(meta, review)) throw unavailable();
      if (previous?.status === 'pending') Object.assign(previous, { status: 'superseded', endedAt: at, replacedBy: review.id });
      Object.assign(comment, { status: 'resolved', resolvedIn: v, resolvedAt: at });
      r.commentReviews.push(review);
      created++;
      return review;
    });
    return { reviews, created };
  });
}

export async function decideCommentReview(project, slug, id, { decision, note = '', from = '' }) {
  if (!['confirmed', 'changes-requested'].includes(decision) || typeof note !== 'string' || note.length > 2000) {
    throw new CommentReviewError('review-invalid-decision', t('Choose a review result and keep the reason within 2,000 characters.'));
  }
  requireItem(project, slug);
  return updateResponses(project, slug, r => {
    const meta = requireItem(project, slug);
    const review = r.commentReviews.find(x => x.id === id);
    if (!review) throw new CommentReviewError('review-missing', t('This comment review is unavailable.'), 404);
    const reason = decision === 'changes-requested' ? note.trim() : '';
    if (review.status === decision && review.note === reason) return review;
    if (review.status !== 'pending') throw conflict();
    if (!commentReviewFiles(meta, review)) throw unavailable();
    const comment = r.comments.find(c => c.id === review.commentId);
    if (!comment) throw conflict();
    Object.assign(review, { status: decision, note: reason, endedAt: new Date().toISOString(), from });
    if (decision === 'changes-requested') {
      comment.status = 'open';
      delete comment.resolvedAt;
      delete comment.resolvedIn;
      delete comment.note;
      delete comment.agentDelivery; // the reason has to reach the agent: it can be sent again
    }
    return review;
  });
}

export function returnedCommentReview(r, commentId) {
  const latest = r.commentReviews.findLast(review => review.commentId === commentId);
  return latest?.status === 'changes-requested' ? { version: latest.targetVersion, note: latest.note } : null;
}
