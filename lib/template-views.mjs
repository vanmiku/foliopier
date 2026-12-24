import { publicationKey } from './store.mjs';
import { t, kindLabel } from './i18n.mjs';
import { esc } from './render.mjs';
import { exactFile } from './version-review.mjs';
import { allTemplates, materialKinds } from './review-templates.mjs';
import { workflowPage, workflowHref, itemHref, link, option, button, jsonBlock, statusLine, hidden } from './workflow-views.mjs';
const pageIn = (project, title, body, section = t('Templates')) => workflowPage(project, title, body, { section });

export const templateHref = (project, id = '') => workflowHref(project, 'templates', id ? { id } : {});
export const acceptanceHref = (project, slug, v, review = '') => workflowHref(project, 'acceptance', { slug, v, ...(review ? { review } : {}) });
const kindName = kind => kind === 'any' ? t('Any file type') : kindLabel(kind);
const reviewStatuses = () => ({ pending: t('Needs review'), passed: t('Passed'), changes: t('Changes requested') });

function templateItem(item = {}) {
  return `<fieldset data-template-item>
    ${hidden('item-id', item.id)}
    <label>${t('Requirement name')}<input name="item-label" maxlength="160" value="${esc(item.label || '')}" required></label>
    <label>${t('Description')}<input name="item-description" maxlength="500" value="${esc(item.description || '')}"></label>
    <label>${t('Suggested file type')}<select name="item-kind">${materialKinds.map(k => option(k, kindName(k), k === item.kind)).join('')}</select></label>
    <label class="workflow-check"><input name="item-required" type="checkbox"${item.required === false ? '' : ' checked'}>${t('Required')}</label>
    <div>${button(t('Remove'), 'remove-template-item')}</div>
  </fieldset>`;
}

export function templatesPage(project, state, q) {
  const templates = allTemplates(state);
  const selected = templates.find(t => t.id === q.get('id'));
  const version = selected?.revisions.find(x => x.v === Number(q.get('rev'))) || selected?.revisions.at(-1);
  const create = q.has('new') || q.has('copy'), edit = create || q.has('edit');
  const nav = `<p>${link(templateHref(project), t('Review templates'))}</p>`;
  const title = t('Review templates');
  if (!edit && !selected) {
    return pageIn(project, title, nav + `<p>${link(workflowHref(project, 'templates', { new: '1' }), t('Create template'), 'act')}</p>
      <ul>${templates.map(tpl => `<li>${link(templateHref(project, tpl.id), tpl.revisions.at(-1).title)} · ${t('Revision {n}', { n: tpl.revisions.at(-1).v })}</li>`).join('')}</ul>`);
  }
  if (!edit) {
    return pageIn(project, version.title, nav + `<p>${t('Revision {n}', { n: version.v })}</p>
      <div class="workflow-actions">${link(workflowHref(project, 'templates', { id: selected.id, rev: version.v, copy: '1' }), t('Copy template'), 'act')}
      ${selected.id !== 'data-review' ? link(workflowHref(project, 'templates', { id: selected.id, edit: '1' }), t('Edit template'), 'act') : ''}</div>
      <ul>${version.items.map(item => `<li><strong>${esc(item.label)}</strong> · ${item.required ? t('Required') : t('Optional')} · ${esc(kindName(item.kind))}<p>${esc(item.description)}</p></li>`).join('')}</ul>
      ${selected.revisions.length > 1 ? `<h2>${t('Template history')}</h2><ul>${selected.revisions.map(r => `<li>${link(workflowHref(project, 'templates', { id:selected.id, rev:r.v }), t('Revision {n}', {n:r.v}))}</li>`).join('')}</ul>` : ''}`);
  }
  const items = version?.items || [{}];
  return pageIn(project, create ? t('Create template') : t('Edit template'), nav + `<form data-work-form="template">
    ${create ? '' : hidden('id', selected.id) + hidden('revision', version.v)}
    <label>${t('Title')}<input name="title" value="${esc(version?.title || '')}" maxlength="160" required></label>
    <div data-template-items>${items.map(templateItem).join('')}</div>
    <div class="workflow-actions">${button(t('Add requirement'), 'add-template-item')}${button(t('Save template'), '', 'btn')}</div>
    ${statusLine}</form><template id="template-item-template">${templateItem()}</template>${jsonBlock('workflow-data', { project })}`);
}

export function acceptancePage(project, slug, v, version, state, current) {
  const title = t('Acceptance checklist');
  const publication = version ? publicationKey(version) : '';
  const nav = `<p>${version ? link(itemHref(project, slug) + '?' + new URLSearchParams({v, f:version.main, exact:'1', publication}), t('Back to the document')) + ' · ' : ''}v${v} · ${link(templateHref(project), t('Review templates'))}</p>`;
  const data = jsonBlock('workflow-data', { project });
  const templates = allTemplates(state);
  const reviews = state.reviews.filter(r => r.slug === slug);
  const previous = reviews.filter(r => r.v < v).sort((a,b) => b.v - a.v)[0];
  const history = reviews.filter(r => r !== current).map(r => link(acceptanceHref(project, slug, r.v, r.requestId), 'v' + r.v + ' · ' + r.appliedAt.slice(0, 10)));
  const historyRows = history.length ? `<p>${t('Review history')} · ${history.join(' · ')}</p>` : '';
  const apply = `<form data-work-form="review">${hidden('action','apply')}${hidden('slug',slug)}${hidden('v',v)}${hidden('publication',publication)}
    <label>${t('Template')}<select name="template" data-template-picker>${templates.map(tpl => {
      const r = tpl.revisions.at(-1);
      return option(tpl.id + ':' + r.v, r.title);
    }).join('')}</select></label>
    ${previous ? `<label class="workflow-check"><input type="checkbox" name="carry" value="1">${t('Reuse the template and material links from v{v}', { v: previous.v })}</label>` : ''}
    <div>${button(t('Apply template'), '', 'btn')}</div>${statusLine}</form>`;
  return pageIn(project, title, nav + historyRows + (current ? `<p><strong>${esc(current.template.title)}</strong> · ${t('Revision {n}', {n:current.template.v})}</p>
    ${!version ? `<p>${t('This source version is unavailable. You can still read the saved review.')}</p>` : ''}
    ${current.template.items.map(item => reviewRow(project, slug, v, version, item, current.rows.find(r => r.id === item.id))).join('')}` : apply) + data, t('Acceptance checklist'));
}

function reviewRow(project, slug, v, version, item, row) {
  const material = row.material;
  const source = version && material && exactFile(project, slug, v, material.file);
  const labels = reviewStatuses();
  const fields = hidden('slug', slug) + hidden('v', v) + hidden('entry', item.id) + hidden('rev', row.rev) + hidden('publication', version ? publicationKey(version) : '');
  const historical = row.history || [];
  const current = `<p>${source ? `${t('Material linked')} · ${link(source.url, material.file)}` : material ? `${t('Material unavailable')} · ${esc(material.file)}` : t('Material missing')}
     · <strong>${labels[row.status]}</strong></p>`;
  return `<section id="requirement-${esc(item.id)}" class="review-row"><h2>${esc(item.label)}</h2>
    <p>${item.required ? t('Required') : t('Optional')} · ${esc(kindName(item.kind))}${item.description ? ' · ' + esc(item.description) : ''}</p>${current}
    ${material?.changed ? `<p>${t('The linked file changed since v{v}. Review it again.', { v: material.from })}</p>`
      : material?.from ? `<p>${t('Material link reused from v{v}.', { v: material.from })}</p>` : ''}
    ${material?.passage ? `<blockquote class="workflow-multiline">${esc(material.passage)}</blockquote>` : ''}
    ${row.note ? `<p class="workflow-multiline">${esc(row.note)}</p>` : ''}
    ${version ? `<details><summary class="fp-fold">${t('Link material')}</summary><form data-work-form="review">${fields}${hidden('action','material')}
      <label>${t('File')}<select name="file">${option('', t('Choose a file'))}${version.files.map(f => option(f.path, f.path, f.path === material?.file)).join('')}</select></label>
      <label>${t('Passage from the selected file (optional)')}<textarea name="passage" maxlength="1500">${esc(material?.passage || '')}</textarea></label>
      <div>${button(t('Save material link'))}</div>${statusLine}</form></details>
    <details><summary class="fp-fold">${t('Record review result')}</summary><form data-work-form="review">${fields}${hidden('action','verify')}
      <label>${t('Review status')}<select name="status">${Object.entries(labels).map(([key, name]) => option(key,name,key === row.status)).join('')}</select></label>
      <label>${t('Review note')}<textarea name="note" maxlength="2000">${esc(row.note)}</textarea></label>
      <div>${button(t('Save review'))}</div>${statusLine}</form></details>` : ''}
    ${historical.length ? `<details><summary class="fp-fold">${t('Review activity')}</summary><ul>${historical.slice().reverse().map(r => `<li><time datetime="${r.at}">${r.at.replace('T', ' ').slice(0,16)} UTC</time> · ${labels[r.status]}${r.material ? ' · '+esc(r.material.file) : ''}${r.note ? `<p class="workflow-multiline">${esc(r.note)}</p>` : ''}</li>`).join('')}</ul></details>` : ''}</section>`;
}
