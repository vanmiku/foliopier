import { readMeta, publicationKey, samePublication } from './store.mjs';
import { readResponses } from './responses.mjs';
import { changeWorkflow, newWorkflowId, textField, validRef, validRequest, workflowError } from './workflow-state.mjs';

export function decisionSource(project, slug, type, id) {
  if (!validRef(project) || !validRef(slug) || !['approval', 'comment'].includes(type)) return null;
  const meta = readMeta(project, slug);
  if (!meta) return null;
  const responses = readResponses(project, slug);
  const source = (type === 'approval' ? responses.approvals : responses.comments).find(x => x.id === id);
  if (!source) return null;
  const version = meta.versions.find(v => v.v === source.v);
  const recordedAt = source.submittedAt || source.createdAt;
  if (!samePublication(version, null, recordedAt)) return null;
  const quote = type === 'approval' ? JSON.stringify(source.answers).slice(0, 2000) : source.text.slice(0, 2000);
  return { type, id, slug, v: source.v, file: source.file || version.main, title: version.title, quote, publication: publicationKey(version), recordedAt };
}

export function saveDecision(project, body) {
  if (!validRequest(body.requestId)) throw workflowError('FIELDS');
  return changeWorkflow(project, state => {
    const replay = state.decisions.find(d => d.requestId === body.requestId || d.withdrawRequest === body.requestId);
    if (replay) return replay;
    const old = state.decisions.find(d => d.id === body.id);
    if (body.action !== 'create' && (!old || old.state !== 'current')) throw workflowError('DECISION_STALE', 409);
    const now = new Date().toISOString();
    const reason = textField(body.reason, 2000, true);
    if (body.action === 'withdraw') {
      Object.assign(old, { state: 'withdrawn', changedAt: now, changeReason: reason, withdrawRequest: body.requestId });
      return old;
    }
    if (!['create','replace'].includes(body.action)) throw workflowError('FIELDS');
    if (state.decisions.length >= 3000) throw workflowError('CAPACITY', 429);
    const source = body.action === 'create' ? decisionSource(project, body.slug, body.type, body.source) : old.source;
    if (!source || (body.action === 'create' && body.publication && body.publication !== source.publication)) throw workflowError('SOURCE', 409);
    const decision = { id: newWorkflowId(), requestId: body.requestId, state: 'current', source, confirmedAt: now,
      title: textField(body.title, 200, true), conclusion: textField(body.conclusion, 5000, true), reason };
    if (body.action === 'replace') {
      decision.replaces = old.id;
      Object.assign(old, { state: 'replaced', replacedBy: decision.id, changedAt: now, changeReason: reason });
    }
    state.decisions.push(decision);
    return decision;
  });
}
