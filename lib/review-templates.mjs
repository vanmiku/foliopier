import fs from 'node:fs';
import { sha1File, readMeta, publicationKey, samePublication } from './store.mjs';
import { kindOf } from './kinds.mjs';
import { t } from './i18n.mjs';
import { exactFile } from './version-review.mjs';
import { decodeText } from './text-decode.mjs';
import { changeWorkflow, newWorkflowId, textField, validRef, validRequest, workflowError } from './workflow-state.mjs';

const BUILTIN = 'data-review';
export const materialKinds = ['any', 'table', 'sheet', 'md', 'pdf', 'image', 'text', 'docx'];
const statuses = new Set(['pending', 'passed', 'changes']);
export function builtInTemplate() {
  return { id: BUILTIN, revisions: [{ v: 1, title: t('Data review'), items: [
    { id: 'source', label: t('Source data'), description: t('Link the original records or input table.'), kind: 'table', required: true },
    { id: 'method', label: t('Calculation method'), description: t('Link the rules, assumptions or worked example.'), kind: 'md', required: true },
    { id: 'results', label: t('Results table'), description: t('Link the table that contains the calculated results.'), kind: 'table', required: true },
    { id: 'sample', label: t('Spot-check record'), description: t('Link the cases checked and their outcomes.'), kind: 'md', required: true },
  ] }] };
}
export function allTemplates(state) {
  return [builtInTemplate(), ...state.templates];
}

function revisionItems(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) throw workflowError('TEMPLATE_ITEMS');
  const ids = new Set(), labels = new Set();
  return raw.map(row => {
    const id = validRequest(row.id) ? row.id : newWorkflowId();
    const label = textField(row.label, 160, true);
    if (ids.has(id) || labels.has(label)) throw workflowError('TEMPLATE_ITEMS');
    ids.add(id); labels.add(label);
    return { id, label, description: textField(row.description, 500), kind: materialKinds.includes(row.kind) ? row.kind : 'any', required: row.required === true };
  });
}
export function saveTemplate(project, body) {
  if (!validRequest(body.requestId)) throw workflowError('FIELDS');
  return changeWorkflow(project, state => {
    const prior = state.templates.find(t => t.revisions.some(r => r.requestId === body.requestId));
    if (prior) return prior;
    const existing = body.id ? state.templates.find(t => t.id === body.id) : null;
    if (body.id && (!existing || existing.revisions.at(-1).v !== Number(body.revision))) throw workflowError('TEMPLATE_STALE', 409);
    if ((!existing && state.templates.length >= 150) || existing?.revisions.length >= 100) throw workflowError('CAPACITY', 429);
    const revision = { v: (existing?.revisions.at(-1).v || 0) + 1, title: textField(body.title, 160, true), items: revisionItems(body.items), requestId: body.requestId };
    if (existing) {
      existing.revisions.push(revision);
      return existing;
    }
    const template = { id: newWorkflowId(), revisions: [revision] };
    state.templates.push(template);
    return template;
  });
}
const emptyRow = item => ({ id: item.id, rev: 0, material: null, status: 'pending', note: '', history: [] });
const bindingHash = abs => sha1File(abs);

function checkPassage(abs, path, passage) {
  if (!passage) return true;
  if (!['md','text','table','code','json'].includes(kindOf(path)) || fs.statSync(abs).size > 2 * 1024 * 1024) return false;
  return decodeText(fs.readFileSync(abs)).replace(/\r\n/g, '\n').includes(passage.replace(/\r\n/g, '\n'));
}

export function reviewMatchesVersion(review, slug, version) {
  return review.slug === slug && review.v === version?.v
    && samePublication(version, review.publication, review.appliedAt);
}

export function saveReview(project, body) {
  if (!validRef(body.slug) || !validRequest(body.requestId)) throw workflowError('FIELDS');
  const v = Number(body.v);
  return changeWorkflow(project, state => {
    const meta = readMeta(project, body.slug);
    const ver = meta?.versions.find(x => x.v === v);
    if (!ver) throw workflowError('SOURCE', 409);
    const publication = publicationKey(ver);
    if (body.publication !== undefined && body.publication !== publication) throw workflowError('SOURCE', 409);
    const existing = state.reviews.find(r => reviewMatchesVersion(r, body.slug, ver));
    if (body.action === 'apply') {
      if (existing?.requestId === body.requestId) return existing;
      if (existing) throw workflowError('REVIEW_EXISTS', 409);
      const template = allTemplates(state).find(t => t.id === body.template);
      const tpl = template?.revisions.find(r => r.v === Number(body.templateRevision));
      const previous = state.reviews.filter(r => r.slug === body.slug && r.v < v).sort((a,b) => b.v - a.v)[0];
      const carry = body.carry === '1' && previous;
      if (!carry && !tpl) throw workflowError('SOURCE', 409);
      const chosen = carry ? previous.template : { id: template.id, v: tpl.v, title: tpl.title, items: tpl.items };
      const rows = chosen.items.map(item => {
        const row = emptyRow(item);
        const old = carry && previous.rows.find(x => x.id === item.id)?.material;
        if (old) {
          const src = exactFile(project, body.slug, v, old.file, meta);
          if (src) {
            const digest = bindingHash(src.abs);
            const same = digest === old.digest;
            row.material = { file: old.file, digest, passage: same || checkPassage(src.abs, old.file, old.passage) ? old.passage : '', from: previous.v, changed: !same };
          }
        }
        return row;
      });
      if (state.reviews.length >= 5000) throw workflowError('CAPACITY', 429);
      const review = { slug: body.slug, v, publication, template: chosen, rows, requestId: body.requestId, appliedAt: new Date().toISOString() };
      state.reviews.push(review);
      return review;
    }
    const row = existing?.rows.find(x => x.id === body.entry);
    if (!row) throw workflowError('SOURCE', 409);
    if (row.history.some(event => event.requestId === body.requestId)) return existing;
    if (row.rev !== Number(body.rev)) throw workflowError('REVIEW_STALE', 409);
    if (body.action === 'material') {
      const file = textField(body.file, 1200), passage = textField(body.passage, 1500);
      const src = file && exactFile(project, body.slug, v, file, meta);
      if ((file && !src) || (passage && (!src || !checkPassage(src.abs, file, passage)))) throw workflowError('MATERIAL', 409);
      const digest = src ? bindingHash(src.abs) : '';
      if (file === (row.material?.file || '') && (row.material?.passage || '') === passage && digest === (row.material?.digest || '')) return existing;
      row.material = src ? { file, digest, passage } : null;
      row.status = 'pending';
      row.note = '';
    } else if (body.action === 'verify') {
      if (!statuses.has(body.status)) throw workflowError('FIELDS');
      const requirement = existing.template.items.find(x => x.id === row.id);
      if (body.status === 'passed') {
        const src = row.material && exactFile(project, body.slug, v, row.material.file, meta);
        if ((!src && (row.material || requirement.required)) || (src && bindingHash(src.abs) !== row.material.digest)) throw workflowError('MATERIAL', 409);
      }
      row.status = body.status;
      row.note = textField(body.note, 2000);
    } else throw workflowError('FIELDS');
    row.rev++;
    row.history.push({ action: body.action, by: body.from, at: new Date().toISOString(), requestId: body.requestId, material: row.material, status: row.status, note: row.note });
    return existing;
  });
}
