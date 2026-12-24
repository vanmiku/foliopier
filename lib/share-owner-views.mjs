import { shareDefaults } from './shares.mjs';
import { t, kindLabel } from './i18n.mjs';
import { esc } from './render.mjs';
import { shareableFile, sharedAsOriginal } from './share-resources.mjs';
import { publicationKey } from './store.mjs';
import { UI, foldIcon } from './icon-set.mjs';

const json = value => JSON.stringify(value).replace(/</g, '\\u003c');

function confirmDialog() {
  return `<dialog class="share-owner-dialog share-owner-confirm" data-sharing-confirm aria-labelledby="share-confirm-title">
    <h2 id="share-confirm-title">${t('Confirm sharing change')}</h2><p data-share-confirm-message></p>
    <div class="share-owner-actions"><button type="button" class="act" data-share-confirm-cancel>${t('Cancel')}</button><button type="button" class="act" data-share-confirm-manage hidden>${t('Manage and stop shares')}</button><button type="button" class="btn" data-share-confirm-accept>${t('Confirm')}</button></div>
  </dialog>`;
}

function setupControls({ settings = false } = {}) {
  return `<div class="share-owner-network" data-sharing-controls>
    <p class="share-owner-status" data-sharing-status role="status" aria-live="polite">${t('Checking sharing setup…')}</p>
    <div class="share-owner-actions" data-sharing-actions hidden>
      <a class="btn" data-sharing-auth hidden target="_blank" rel="noopener noreferrer">${t('Open Tailscale authorization')}</a>
      <a class="btn" data-sharing-install hidden href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">${t('Get Tailscale')}</a>
      <a class="btn" data-sharing-admin hidden target="_blank" rel="noopener noreferrer">${t('Open Tailscale admin settings')}</a>
      <button type="button" class="btn" data-sharing-connect hidden>${t('Connect Tailscale')}</button>
      <button type="button" class="btn" data-sharing-enable hidden>${t('Enable internet sharing')}</button>
      <button type="button" class="act" data-sharing-check hidden>${t('Check again')}</button>
      ${settings ? `<button type="button" class="act share-owner-danger" data-sharing-disable hidden>${t('Turn off all sharing')}</button>` : ''}
    </div>
    <details data-sharing-help hidden><summary>${t('Sharing setup help')}${foldIcon}</summary>
      <div class="share-owner-actions">
        <a href="https://tailscale.com/docs/features/tailscale-funnel" target="_blank" rel="noopener noreferrer">${t('Tailscale Funnel instructions')}</a>
        <a data-sharing-client-help hidden href="https://tailscale.com/docs/concepts/macos-variants" target="_blank" rel="noopener noreferrer">${t('Supported Tailscale clients for macOS')}</a>
        <button type="button" class="act" data-sharing-copy>${t('Copy sharing diagnostics')}</button>
      </div>
      <output data-sharing-copy-status aria-live="polite"></output>
    </details>
  </div>`;
}

// icon / tool：文档页工具栏里的「分享」带图标，并标上 data-tool="share"
export function sharingButton({ icon = '', tool = false } = {}) {
  return `<button type="button" class="act share-action"${tool ? ' data-tool="share"' : ''} data-share-open aria-haspopup="dialog">${icon}<span>${t('Share')}</span><b data-share-unread hidden></b></button>`;
}

export function sharingItemPanel(meta, ver, rel) {
  const defaults = shareDefaults();
  const files = ver.files.filter(f => shareableFile(f) && !f.path.split('/').some(p => p.startsWith('.')) && !f.path.startsWith('_'))
    .map(f => ({ path: f.path, kind: f.kind, size: f.size, ...(sharedAsOriginal(f) ? { original: true } : {}) }));
  // 主文件就是正在看的这一页（任何能分享的类型都行，不只 Markdown）；看的那页不能分享时用条目的主文件，再不行用第一个能分享的。
  // 只能发原文件的 Office 文件（没有 PDF 预览）不当主文件：主文件默认勾上，而原文件要用户自己勾选才发出去
  const pick = p => files.find(f => f.path === p && !f.original)?.path;
  const main = pick(rel) || pick(ver.main) || files.find(f => !f.original)?.path || '';
  const data = { project: meta.project, slug: meta.slug, title: ver.title, version: ver.v, publication: publicationKey(ver), main, files };
  return `<script type="application/json" id="share-owner-data">${json(data)}</script>
  <dialog class="share-owner-dialog" id="share-owner-dialog" aria-labelledby="share-owner-title">
    <header class="share-owner-head"><h2 id="share-owner-title">${t('Share document')}</h2><button type="button" class="fp-close" data-share-close aria-label="${t('Close')}">${UI.close}</button></header>
    <nav class="share-owner-tabs" aria-label="${t('Sharing options')}"><button type="button" class="act on" data-share-tab="create" aria-pressed="true">${t('Create share')}</button><button type="button" class="act" data-share-tab="manage" aria-pressed="false">${t('Manage shares')} <span data-share-count></span></button></nav>
    <p class="share-owner-status" data-share-owner-status role="status" aria-live="polite"></p>
    <div data-share-create>
      <p class="share-owner-hint">${t('Share selected published files with a link and access code. Agent conversations and internal feedback stay private.')}</p>
      ${main ? setupControls() : ''}
      <div data-sharing-article-pdf class="share-owner-hint" hidden>${t('PDF downloads are not ready on the sharing computer. Install Chrome or Edge there before offering PDF downloads.')} <a data-share-setup-link>${t('Set up PDF downloads')}</a></div>
      ${main ? `<form id="share-create-form">
        <fieldset class="share-owner-files"><legend>${t('Files to share')}</legend><p class="share-owner-hint">${t('Share the latest published files. Select only the attachments you want visitors to see.')}</p><div class="share-owner-actions share-owner-selection-tools"><button type="button" class="act" data-share-select-all>${t('Select all files')}</button><button type="button" class="act" data-share-select-main>${t('Main document only')}</button><output data-share-selected-count aria-live="polite">${t('{n} file selected|{n} files selected', { n: 1 })}</output></div><label><input type="checkbox" name="files" value="${esc(main)}" checked disabled><span>${esc(main)} <small>${t('Main document')}</small></span></label>${files.filter(f => f.path !== main).map(f => `<label><input type="checkbox" name="files" value="${esc(f.path)}"><span>${esc(f.path)} <small>${esc(kindLabel(f.kind))}</small>${f.original ? `<small class="share-owner-original">${t('No PDF preview: visitors can only download the original file, with any notes and comments in it')}</small>` : ''}</span></label>`).join('')}</fieldset>
        <div class="share-owner-grid"><label class="share-owner-field">${t('Share duration')}<select name="duration">${durationOptions(defaults.hours)}<option value="custom">${t('Custom expiry')}</option></select></label><label class="share-owner-field" data-share-custom-expiry hidden>${t('Expires at (your local time)')}<input name="expiresAt" type="datetime-local"></label></div>
        <p class="share-owner-hint">${t('Anyone with the link and code can forward them. Stopping a share cannot recall files already saved.')}</p>
        <details class="share-owner-more" data-share-more><summary><b>${t('More options')}</b><small data-share-more-sum></small>${foldIcon}</summary>
          <label class="share-owner-field">${t('Public title')}<input name="title" maxlength="300" value="${esc(ver.title)}" required></label>
          <label class="share-owner-field">${t('Public name (optional)')}<input name="publisher" maxlength="100" autocomplete="off"></label>
          <label class="share-owner-field">${t('Document updates')}<select name="mode">${modeOptions(defaults.mode, ver.v)}</select></label>
          <p class="share-owner-hint">${t('New attachments require your approval. Existing selected documents follow updates unless the version is fixed.')}</p>
          <div class="share-owner-checks"><label><input type="checkbox" name="allowPdf"${defaults.pdf ? ' checked' : ''}>${t('Allow PDF downloads')}</label><label><input type="checkbox" name="allowOriginal"${defaults.pdf ? ' checked' : ''}>${t('Allow original file downloads')}</label><label><input type="checkbox" name="allowComments"${defaults.comments ? ' checked' : ''}>${t('Allow private comments')}</label></div>
        </details>
        <div class="share-owner-actions share-owner-foot"><button type="button" class="act" data-share-preview>${t('Preview as a visitor')}</button><button type="submit" class="btn" data-share-submit disabled>${t('Create link and code')}</button></div>
      </form>` : `<p>${files.length ? t('Office files without a PDF preview can only be added to a share of a page visitors can read, and this item has no such page.') : t('None of these files can be shared on the internet yet. Downloads such as archives stay private.')}</p>`}
      <div class="share-owner-result" data-share-result hidden></div>
      <section class="share-owner-preview" data-share-preview-panel hidden><div class="share-owner-head"><h3>${t('Visitor preview')}</h3><button type="button" class="act" data-share-preview-close>${t('Close preview')}</button></div><p class="share-owner-hint">${t('Private preview only. This does not create a public share.')}</p><iframe title="${t('Visitor preview')}" sandbox="allow-scripts allow-same-origin" data-share-preview-frame></iframe></section>
    </div>
    <section data-share-manage hidden><div data-sharing-management></div></section>
  </dialog>${confirmDialog()}`;
}

function durationOptions(selected) {
  return [[1, t('1 hour')], [24, t('24 hours')], [168, t('7 days')], [720, t('30 days')]]
    .map(([hours, label]) => `<option value="${hours}"${hours === selected ? ' selected' : ''}>${label}</option>`).join('');
}

function modeOptions(selected, version) {
  return [[ 'latest', t('Follow published updates') ], [ 'fixed', version ? t('Fix this version (v{v})', { v: version }) : t('Fix the selected version') ]]
    .map(([mode, label]) => `<option value="${mode}"${mode === selected ? ' selected' : ''}>${label}</option>`).join('');
}

export function shareDefaultsSettings() {
  const defaults = shareDefaults();
  return `<section class="set-sec"><h2>${t('Default sharing rules')}</h2>
    <p class="set-hint">${t('These choices fill in the form for new document shares.')}</p>
    <div class="set-grid2">
      <div class="set-field"><label for="s-share-hours">${t('Share duration')}</label><select id="s-share-hours" name="shareHours" data-auto>${durationOptions(defaults.hours)}</select></div>
      <div class="set-field"><label for="s-share-mode">${t('Document updates')}</label><select id="s-share-mode" name="shareMode" data-auto>${modeOptions(defaults.mode)}</select></div>
    </div>
    <div class="set-field"><label class="set-check"><input type="checkbox" name="sharePdf" data-auto${defaults.pdf ? ' checked' : ''}>${t('Allow PDF downloads')}</label>
      <label class="set-check"><input type="checkbox" name="shareComments" data-auto${defaults.comments ? ' checked' : ''}>${t('Allow private comments')}</label></div>
  </section>`;
}

export function sharingSettingsSection({ lan = false } = {}) {
  if (lan) return `<section class="set-sec" id="internet-sharing" tabindex="-1" aria-labelledby="internet-sharing-title">
    <h2 id="internet-sharing-title">${t('Internet document sharing')}</h2>
    <p class="set-hint">${t('To set up internet sharing, open FolioPier AI on the computer hosting your documents or through its trusted Tailscale address.')}</p>
  </section>`;
  return `<section class="set-sec share-owner-settings" id="internet-sharing" tabindex="-1" aria-labelledby="internet-sharing-title">
    <h2 id="internet-sharing-title">${t('Internet document sharing')}</h2>
    <p class="set-hint">${t('People can read your selected documents using a link and access code, without installing Tailscale.')}</p>
    ${setupControls({ settings: true })}
    <p class="set-hint">${t('Keep this computer online with FolioPier AI and Tailscale running. Your device domain appears in public certificate records.')}</p>
    <p class="set-hint" data-sharing-public-url></p><p class="set-hint" data-sharing-external></p>
    <p class="set-hint" data-sharing-pdf-help hidden>${t('Install Chrome or Edge on the computer running FolioPier AI to enable one-click PDF downloads.')} <a href="https://www.google.com/chrome/" target="_blank" rel="noopener noreferrer">${t('Get Chrome')}</a></p>
    <p><a class="act" data-sharing-return hidden>${t('Return to document and continue sharing')}</a></p>
    <details class="set-share-management">
      <summary class="fp-fold">${t('Manage shares')}</summary>
      <p class="share-owner-status" data-sharing-management-status role="status" hidden></p>
      <p class="share-owner-status" data-sharing-list-status role="status" hidden></p>
      <button type="button" class="act" data-sharing-list-retry hidden>${t('Retry loading shares')}</button>
      <div data-sharing-management></div>
    </details>
  </section>${confirmDialog()}`;
}
