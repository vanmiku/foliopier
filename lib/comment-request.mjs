// One message that hands a document's open comments to its agent: what to change, and how to report back on each.
import { t } from './i18n.mjs';

export const REQUEST_MAX = 11000; // a session message holds 12,000 characters
const quoted = (text, max) => { const s = String(text || '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max) + '…' : s; };
// a session message may hold no control characters except tab and newline
const plain = (text) => String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();

// comments: open comments of this item, in the order they are listed. '' when there are none.
// returned(id): { version, note } when the user sent an earlier revision for this comment back (returnedCommentReview)
export function commentRequest(meta, comments, returned = () => null) {
  if (!comments.length) return '';
  const id = `${meta.project}/${meta.slug}`;
  const head = t('Please revise “{title}” ({id}) for my comment on FolioPier AI.|Please revise “{title}” ({id}) for my {n} comments on FolioPier AI.', { title: quoted(meta.title, 200), id, n: comments.length });
  const back = (c) => { const r = returned(c.id); return r ? `\n${t('v{v} was returned for changes.', { v: r.version })}${r.note ? ' ' + plain(r.note) : ''}` : ''; };
  const row = (c, i) => `${i + 1}. [${c.id}] v${c.v}${c.heading ? ` · ${quoted(c.heading, 120)}` : ''}\n${c.quote ? `> ${quoted(c.quote, 300)}\n` : ''}${plain(c.text)}${back(c)}`;
  const foot = [
    t('Publish the result as a new version under the same slug ({slug}). Then answer every comment by its id, saying what you changed, or why you did not:', { slug: meta.slug }),
    'foliopier feedback done <id> --note "…"',
  ].join('\n');
  const full = [head, ...comments.map(row), foot].join('\n\n');
  if (full.length <= REQUEST_MAX) return full;
  // too long for one message: the agent reads them itself, and only these
  return [head, t('They are too long for one message. Read them with:') + `\nfoliopier feedback ${id} ${comments.map((c) => c.id).join(' ')}`, foot].join('\n\n');
}

// The session that should get them: the newest version published from a session on this computer that `usable` accepts.
export const requestVersion = (meta, usable) =>
  [...meta.versions].sort((a, b) => b.v - a.v).find((v) => v.session && !v.remote && usable(v)) || null;
