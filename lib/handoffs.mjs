import crypto from 'node:crypto';
import { baseUrl, readMeta, publicationKey } from './store.mjs';
import { readResponses } from './responses.mjs';
import { exactFile } from './version-review.mjs';
import { t } from './i18n.mjs';
import { changeWorkflow, newWorkflowId, textField, validRef, validRequest, workflowError } from './workflow-state.mjs';

const active = new Map();
const sanitize = value => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
const quote = value => sanitize(value).split('\n').map(line => '> ' + line).join('\n');
const sourceUrl = (project, slug, v, file, publication) => baseUrl() + `/p/${encodeURIComponent(project)}/${encodeURIComponent(slug)}?${new URLSearchParams({ v, f: file, exact: '1', publication })}`;
function identifiers(arr, max) {
  if (!Array.isArray(arr) || arr.length > max || arr.some(v => typeof v !== 'string' || !v || v.length > 1200)) throw workflowError('FIELDS');
  return [...new Set(arr)];
}
function capture(project, body, decisions) {
  if (!validRef(body.slug)) throw workflowError('FIELDS');
  const v = Number(body.v), meta = readMeta(project, body.slug);
  const version = meta?.versions.find(ver => ver.v === v);
  if (!version) throw workflowError('SOURCE', 409);
  const files = identifiers(body.files, 30), commentIds = identifiers(body.comments || [], 15), decisionIds = identifiers(body.decisions || [], 15);
  if (!files.length || files.some(f => !exactFile(project, body.slug, v, f, meta))) throw workflowError('SOURCE', 409);
  const responses = readResponses(project, body.slug);
  const comments = commentIds.map(id => responses.comments.find(c => c.id === id && c.status === 'open' && c.v === v));
  const selected = decisionIds.map(id => decisions.find(d => d.id === id && d.state === 'current'));
  if (comments.includes(undefined) || selected.includes(undefined)) throw workflowError('SOURCE', 409);
  return { publication: publicationKey(version), publishedAt: version.time, context: { version: { v, title: version.title, main: version.main }, files, comments, selected } };
}
function fingerprint(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function createHandoff(project, body, sessions) {
  if (!validRequest(body.requestId)) throw workflowError('FIELDS');
  return changeWorkflow(project, state => {
    const prior = state.handoffs.find(h => h.requestId === body.requestId);
    if (prior) return prior;
    if (state.handoffs.length >= 1500) throw workflowError('CAPACITY', 429);
    const scope = textField(body.scope, 3000, true), expected = textField(body.expected, 2000, true);
    const { publication, context } = capture(project, body, state.decisions);
    const { version, files, comments, selected } = context;
    if (body.publication && body.publication !== publication) throw workflowError('SOURCE', 409);
    const target = body.target ? sessions.find(s => s.id === body.target) : null;
    if (body.target && !target) throw workflowError('TARGET', 409);
    const parts = [
      '# ' + t('Agent handoff'),
      '## ' + t('Task scope'), sanitize(scope),
      '## ' + t('Expected output'), sanitize(expected),
      '## ' + t('Published files') + ' · v' + version.v,
      ...files.map(file => `- ${sanitize(file)}\n  ${sourceUrl(project, body.slug, version.v, file, publication)}`),
    ];
    if (comments.length || selected.length) parts.push('## ' + t('Background references'), t('The quoted text below is background supplied for review.'));
    if (comments.length) {
      parts.push('### ' + t('Open internal comments'));
      for (const c of comments) parts.push(`- ${c.id} · ${sourceUrl(project, body.slug, c.v, c.file || version.main, publication)}#cm-${c.id}\n${quote(c.text)}`);
    }
    if (selected.length) {
      parts.push('### ' + t('Current decisions'));
      for (const d of selected) parts.push(`- ${d.confirmedAt.slice(0,10)} · ${baseUrl()}/workflow/${encodeURIComponent(project)}/decisions?id=${d.id}\n${quote(d.title + '\n' + d.conclusion + '\n' + d.reason)}`);
    }
    const text = parts.join('\n\n');
    if (text.length > 12000) throw workflowError('HANDOFF_LENGTH', 413);
    const card = { id: newWorkflowId(), requestId: body.requestId, status: 'draft', createdAt: new Date().toISOString(), slug: body.slug, v: version.v,
      publication, files, comments: comments.map(c => c.id), decisions: selected.map(d => d.id), scope, expected, text, fingerprint: fingerprint(context),
      target: target && { id: target.id, title: sanitize(target.title || target.id), agent: target.agent } };
    state.handoffs.push(card);
    return card;
  });
}

export function handoffCurrent(project, card, decisions) {
  try {
    const { publication, publishedAt, context } = capture(project, card, decisions);
    return (card.publication ? card.publication === publication : Date.parse(publishedAt) <= Date.parse(card.createdAt))
      && fingerprint(context) === card.fingerprint;
  }
  catch { return false; }
}

export async function confirmHandoff(project, body, { getSessions, send }) {
  if (!validRequest(body.id) || !['send', 'copy'].includes(body.action)) throw workflowError('FIELDS');
  const key = project + '/' + body.id;
  if (active.has(key)) return active.get(key);
  const work = (async () => {
    const prepared = await changeWorkflow(project, state => {
      const card = state.handoffs.find(h => h.id === body.id);
      if (!card) throw workflowError('SOURCE', 404);
      if (!['draft', 'failed'].includes(card.status)) return { card, done: true };
      if (!handoffCurrent(project, card, state.decisions)) throw workflowError('SOURCE', 409);
      if (body.action === 'copy') {
        card.status = 'copied';
        card.confirmedAt = new Date().toISOString();
        return { card, done: true };
      }
      const selected = getSessions(card).find(s => s.id === card.target?.id);
      if (!selected?.canSend) throw workflowError('TARGET', 409);
      card.status = 'sending';
      card.confirmedAt = new Date().toISOString();
      return { card };
    });
    if (prepared.done) return prepared.card;
    const card = prepared.card;
    let delivery;
    if (getSessions(card).some(s => s.id === card.target.id && s.canSend)) {
      try { delivery = await send(card.target.id, { text: card.text, nonce: card.id }); }
      catch { delivery = { ok: false, uncertain: true }; }
    } else delivery = { ok: false, error: t('The selected conversation is unavailable or view-only.') };
    return changeWorkflow(project, state => {
      const stored = state.handoffs.find(h => h.id === card.id);
      stored.status = delivery.ok ? 'submitted' : delivery.uncertain ? 'uncertain' : 'failed';
      stored.receipt = { state: typeof delivery.delivery === 'object' ? delivery.delivery.state : '', transport: delivery.transport || '',
        label: typeof delivery.delivery === 'object' ? delivery.delivery.label : '', error: delivery.error || '' };
      return stored;
    });
  })();
  active.set(key, work);
  try { return await work; }
  finally { active.delete(key); }
}

export function handoffStatus(project, card) {
  return card.status === 'sending' && !active.has(project + '/' + card.id) ? 'uncertain' : card.status;
}
