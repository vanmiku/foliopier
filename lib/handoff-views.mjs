import { publicationKey, samePublication } from './store.mjs';
import { t } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { esc } from './render.mjs';
import { handoffCurrent, handoffStatus } from './handoffs.mjs';
import { workflowPage, workflowHref, itemHref, link, option, button, jsonBlock, statusLine, hidden } from './workflow-views.mjs';
const pageIn = (project, title, body, section = t('Agent handoff')) => workflowPage(project, title, body, { section });

export const handoffHref = (project, id) => workflowHref(project, 'handoff', { id });

function checks(label, name, choices, selected) {
  if (!choices.length) return '';
  return `<fieldset><legend>${label}</legend>${choices.map(c => `<label class="workflow-check"><input type="checkbox" name="${name}" value="${esc(c.value)}"${selected.includes(c.value) ? ' checked' : ''}>${esc(c.label)}</label>`).join('')}</fieldset>`;
}
const agentLabel = s => agentInfo(s.agent)?.name || '';
function statusLabel(status) {
  switch (status) {
    case 'draft': return t('Preview');
    case 'copied': return t('Copied. Check the receiving conversation after pasting.');
    case 'sending': return t('Sending…');
    case 'submitted': return t('Submitted to the selected conversation.');
    case 'uncertain': return t('Delivery is unconfirmed. Check the original conversation before sending again.');
    default: return t('The handoff could not be sent. Your preview is saved.');
  }
}

export function handoffPage({ project, meta, version, state, responses, sessions, card, edit, delivery, canSend }) {
  const data = jsonBlock('workflow-data', { project });
  const title = t('Agent handoff');
  const slug = meta?.slug || card?.slug;
  const v = version?.v || card?.v;
  const publication = version ? publicationKey(version) : '';
  const sourceAvailable = version && (!card || samePublication(version, card.publication, card.createdAt));
  const back = `<p>${sourceAvailable ? link(itemHref(project, slug) + '?' + new URLSearchParams({ v, f: version.main, exact: '1', publication }), t('Back to the document')) + ' · ' : ''}v${v}</p>`;
  if (card && !edit) {
    const status = handoffStatus(project, card);
    const target = sessions.find(s => s.id === card.target?.id);
    const current = handoffCurrent(project, card, state.decisions);
    const actions = ['draft','failed'].includes(status);
    const available = current && canSend && target?.canSend;
    const editUrl = workflowHref(project, 'handoff', { id: card.id, edit: '1' });
    return pageIn(project, title, back + `
      <p><strong>${statusLabel(status)}</strong></p>
      ${delivery?.label || card.receipt?.label || card.receipt?.error ? `<p>${esc(delivery?.label || card.receipt.label || card.receipt.error)}</p>` : ''}
      ${card.target ? `<p>${t('Receiving conversation')} · ${agentLabel(card.target)} · ${target ? link('/sessions/' + encodeURIComponent(card.target.id), card.target.title) : esc(card.target.title)}</p>` : ''}
      ${actions && !current ? `<p>${t('The sources changed after this preview. Edit the card to review them again.')}</p>` : ''}
      ${actions && !available && current ? `<p>${t('You can copy the card and paste it into the receiving conversation.')}</p>` : ''}
      <label>${t('Handoff text')}<textarea readonly id="handoff-copy" rows="12">${esc(card.text)}</textarea></label>
      ${actions && current ? `<form data-work-form="handoff-confirm">${hidden('id', card.id)}
        <div class="workflow-actions"><button class="act" type="submit" name="action" value="copy" data-copy-value="handoff-copy">${t('Copy handoff card')}</button>
        ${available ? `<button class="btn" type="submit" name="action" value="send">${t('Send to this conversation')}</button>` : ''}</div>
        <button class="act" type="submit" name="action" value="copy" data-copied-manually hidden>${t('Mark as copied')}</button>${statusLine}</form>` : ''}
      ${actions ? link(editUrl, t('Edit selections'), 'act') : `<div class="workflow-actions"><button type="button" class="act" data-copy-id="handoff-copy">${t('Copy')}</button>${status === 'submitted' ? link(handoffHref(project, card.id), t('Refresh delivery status'), 'act') : ''}</div>`}${data}
      ${jsonBlock('copy-strings', { manual: t('Select and copy the text, then mark it as copied.') })}`);
  }
  const drafts = state.handoffs.filter(h => h.slug === slug && h.v === v).slice().reverse().slice(0, 10);
  return pageIn(project, t('Create a handoff card'), back + `
    <form data-work-form="handoff-preview">${hidden('slug', slug)}${hidden('v', v)}${hidden('publication', publication)}
      ${checks(t('Published files'), 'files', version.files.map(f => ({ value:f.path, label:f.path })), card?.files || [version.main])}
      ${checks(t('Open internal comments'), 'comments', responses.comments.filter(c => c.v === v && c.status === 'open').map(c => ({ value:c.id, label:c.text.slice(0,160) })), card?.comments || [])}
      ${checks(t('Current decisions'), 'decisions', state.decisions.filter(d => d.state === 'current').map(d => ({ value:d.id, label:d.title })), card?.decisions || [])}
      <label>${t('Task scope')}<textarea name="scope" maxlength="3000" required>${esc(card?.scope || '')}</textarea></label>
      <label>${t('Expected output')}<textarea name="expected" maxlength="2000" required>${esc(card?.expected || '')}</textarea></label>
      <label>${t('Receiving conversation')}<select name="target">${option('', t('Choose a conversation (optional for copying)'))}
        ${sessions.map(s => option(s.id, agentLabel(s) + ' · ' + (s.title || s.id) + (canSend && s.canSend ? '' : ' · '+t('View only')), s.id === card?.target?.id)).join('')}</select></label>
      <div>${button(t('Preview handoff'), '', 'btn')}</div>${statusLine}
    </form>${drafts.length ? `<h2>${t('Recent handoffs')}</h2><ul>${drafts.map(d => `<li>${link(handoffHref(project, d.id), d.scope.slice(0,100))} · ${statusLabel(handoffStatus(project, d))}</li>`).join('')}</ul>` : ''}
    ${data}`);
}
