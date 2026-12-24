// Owner-only sharing controls. Public readers never load this script.
(() => {
  if (document.body.dataset.lan === '1') return;
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const T = (key, vars) => {
    let text = window.__T?.[key] || key;
    if (text.includes('|')) text = text.split('|')[vars?.n === 1 ? 0 : 1];
    return vars ? text.replace(/\{(\w+)\}/g, (all, key) => key in vars ? String(vars[key]) : all) : text;
  };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dialog = $('#share-owner-dialog'), settings = $('#internet-sharing');
  if (!dialog && !settings) return;
  let boot = null;
  try { boot = JSON.parse($('#share-owner-data')?.textContent || 'null'); } catch {}
  const form = $('#share-create-form'), result = $('[data-share-result]');
  const manager = $('[data-sharing-management]');
  const managementFold = $('.set-share-management', settings || document);
  const listStatus = $('[data-sharing-list-status]');
  const listRetry = $('[data-sharing-list-retry]');
  const setupPanel = $('[data-sharing-controls]');
  const codes = new Map();
  let network, shareList = [], feedback = [], editingId = '', posting = false, refreshing = false;
  let activeTab = 'create', opener = null;
  let settingUp = false, afterExternalStep = '', networkRequest = 0, listRequest = 0;
  const storage = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { sessionStorage.setItem(k, v); } catch {} } };
  // One draft per item and main file: a draft made while reading another file of the item must not add that file here.
  const draftKey = boot ? `mydash.share.draft:${boot.project}/${boot.slug}:${boot.main}` : '';
  const dateText = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(document.documentElement.lang || undefined, { timeZoneName: 'short' }) : ''; };
  const localDate = value => { const d = new Date(value); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
  const safeReturn = value => { try { const u = new URL(value, location.origin); return u.origin === location.origin && u.pathname.startsWith('/p/') ? u.pathname + u.search : ''; } catch { return ''; } };
  const publicUrl = id => network?.publicUrl ? `${network.publicUrl}/s/${id}` : '';
  function message(text, error = false) {
    const target = $('[data-share-owner-status]') || $('[data-sharing-management-status]');
    if (target) { target.textContent = text; target.classList.toggle('error', error); target.hidden = false; }
  }
  function errorText(code) {
    const messages = {
      SHARING_DISABLED: T('Enable internet sharing in Settings first.'),
      DOCUMENT_UPDATED: T('The document has changed. Open the latest version before creating this share.'),
      NEW_RESOURCES: T('New files or images need explicit approval. Review the latest document first.'),
      ORIGINAL_NOT_CONFIRMED: T('A file has no PDF preview in the shared version, so only its original could go out. Add it from that version of the document, or regenerate its preview first.'),
      SHARE_STORAGE_FULL: T('Sharing storage is full. Existing shares can still be stopped or restricted.'),
      SHARE_PORT_BUSY: T('The dedicated sharing ports are in use. Existing services were kept.'),
      AUTHORIZATION_REQUIRED: T('Approve sharing on the Tailscale page, then come back here. A network administrator may need to approve.'),
      TAILSCALE_MISSING: T('Install Tailscale on the computer running FolioPier AI first.'),
      TAILSCALE_LOGIN: T('Sign in to Tailscale on the computer running FolioPier AI first.'),
      TAILSCALE_UNSUPPORTED: T('This Tailscale client does not support Funnel. Update Tailscale on the sharing computer and try again.'),
      TAILSCALE_PERMISSION: T('Ask the administrator of the sharing computer to allow FolioPier AI to manage Tailscale sharing.'),
      TAILSCALE_OFFLINE: T('Open Tailscale on the computer hosting this document and connect, then check again here.'),
      TAILSCALE_HTTPS_REQUIRED: T('Ask your Tailscale administrator to turn on HTTPS certificates for this network.'),
      TAILSCALE_FUNNEL_POLICY: T('Ask your Tailscale administrator to allow Funnel for this device in Access controls.'),
      TAILSCALE_DEVICE_APPROVAL: T('Ask your Tailscale administrator to approve this computer in Machines.'),
      TAILSCALE_COMMAND_FAILED: T('FolioPier AI could not read or change Tailscale settings. Retry, or copy the diagnostics for your agent.'),
      SHARE_LOCAL_PORT_BUSY: T('The local document sharing port is in use. Copy the diagnostics for your agent.'),
      SHARE_LISTENER_UNAVAILABLE: T('The local document reader did not start. Retry, or copy the diagnostics for your agent.'),
      SHARE_ROUTE_MISSING: T('Tailscale has not opened the public sharing entry. Retry, or copy the diagnostics for your agent.'),
      SHARE_HOST_CHANGED: T('Sharing is still set up under an old name of this computer, which no longer leads here. Press “Retry enabling sharing” to move it to the current name. Your shares stay; links you sent before need to be copied again.'),
      SHARE_OTHER_TAILNET: T('This computer’s Tailscale is signed in to a different tailnet from the one sharing was set up in, so sharing was not moved. Switch Tailscale back to that tailnet. To share from this tailnet instead, turn sharing off and on; that ends the existing shares.'),
      FUNNEL_CLEANUP_FAILED: T('Document access is disabled, but the public entry could not be removed. Retry turning off sharing before uninstalling.'),
      MAGICDNS_REQUIRED: T('Ask your Tailscale administrator to turn on MagicDNS in DNS settings.'),
      SHARING_SETUP_BUSY: T('Sharing setup is already running. Wait a moment, then check again.'),
      SHARE_EDIT_CONFLICT: T('This share changed. Cancel and reopen the editor to review its current settings.'),
      SHARE_APPROVAL_STALE: T('The version to approve has changed. Review the current version before approving.'),
      CLOCK_UNVERIFIED: T('Check the clock on the sharing computer before continuing.'),
      SHARE_UNAVAILABLE: T('This share is no longer available.'),
      INVALID_SHARE_EXPIRATION: T('Choose a future expiry within 30 days.'),
      // 文件本身的问题：说清楚是哪类，不要落到「检查设置」那句通用提示上
      INVALID_FILE: T('A selected file can no longer be shared from this version. Reload the page and select the files again.'),
      INVALID_SHARE_FILES: T('A selected file can no longer be shared from this version. Reload the page and select the files again.'),
      FILE_MISSING: T('A selected file is missing from this version. Publish the document again, then share it.'),
      SOURCE_MISSING: T('A selected file is missing from this version. Publish the document again, then share it.'),
      DOCUMENT_UNAVAILABLE: T('A selected file is missing from this version. Publish the document again, then share it.'),
      TOO_LARGE: T('The selected files are too large to share (200 MB for video and audio, 20 MB for everything else, 2 MB for each text file). Select fewer files.'),
      UNSUPPORTED_FILE: T('This type of file cannot be shared on the internet yet.'),
      SENSITIVE_FILE: T('A selected file looks like it contains a password, key or token, so nothing was shared. Remove it from the document or leave that file out.'),
      INVALID_IMAGE: T('An image in the selected files could not be read, so nothing was shared. Publish the document again with a valid image.'),
      SHARE_LIMIT_REACHED: T('This computer already has 1,000 shares. Stop old shares first.'),
    };
    return messages[code] || '';
  }
  function failure(error) {
    message(errorText(error.code) || error.message || T('Sharing could not be updated. Try again.'), true);
    if (error.code === 'DOCUMENT_UPDATED' && boot) {
      const target = $('[data-share-owner-status]'), link = document.createElement('a');
      link.href = sourceLink(boot); link.textContent = T('Open latest version');
      target.append(document.createTextNode(' '), link);
    }
  }
  async function request(url, body) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), url === '/api/sharing/setup' ? 90_000 : 45_000);
    try {
      const r = await fetch(url, { signal: controller.signal, ...(body === undefined ? {} : { method: 'POST', headers: { 'X-Mydash': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      const data = await r.json();
      if (!r.ok) throw Object.assign(new Error(data.error || T('Sharing could not be updated. Try again.')), { code: data.code, state: data.status });
      return data;
    } finally { clearTimeout(timer); }
  }
  function openDialog(element) {
    if (!element || element.open) return;
    element.showModal();
  }
  function confirmChange(text, action, { manageShares = false } = {}) {
    const confirmation = $('[data-sharing-confirm]');
    if (!confirmation) return Promise.resolve(false);
    $('[data-share-confirm-message]', confirmation).textContent = text;
    const accept = $('[data-share-confirm-accept]', confirmation), cancel = $('[data-share-confirm-cancel]', confirmation);
    const manage = $('[data-share-confirm-manage]', confirmation);
    manage.hidden = !manageShares;
    accept.textContent = action;
    return new Promise(resolve => {
      const end = answer => { confirmation.close(); accept.onclick = cancel.onclick = manage.onclick = null; confirmation.removeEventListener('cancel', onCancel); resolve(answer); };
      const onCancel = e => { e.preventDefault(); end(false); };
      accept.onclick = () => end(true); cancel.onclick = () => end(false);
      manage.onclick = () => { end(false); openShare(); tab('manage'); };
      confirmation.addEventListener('cancel', onCancel); openDialog(confirmation); cancel.focus();
    });
  }
  async function copy(text, host = result || settings) {
    if (!text) return;
    try { if (!await window.__copyText(text)) throw new Error(); message(T('Copied.')); }
    catch {
      let box = $('.share-owner-copybox', host);
      if (!box) { box = document.createElement('textarea'); box.className = 'share-owner-copybox'; box.readOnly = true; box.setAttribute('aria-label', T('Share information to copy')); host.append(box); }
      box.value = text; box.focus(); box.select(); message(T('The text is selected. Use Copy to copy it.'));
    }
  }
  function sharingText(share, code) {
    return `${share.title}\n${publicUrl(share.id)}${code ? `\n${T('Access code')}: ${code}` : ''}\n${T('Expires')}: ${dateText(share.expiresAt)}`;
  }
  function setupLink() {
    const next = safeReturn(location.pathname + location.search);
    if (next) storage.set('mydash.share.return', next);
    return `/settings${next ? '?shareNext=' + encodeURIComponent(next) : ''}#internet-sharing`;
  }
  function phaseText(s) {
    if (s.phase === 'configured') return T('Internet sharing is on.');
    if (s.phase === 'not-installed') return s.target === 'tailscale-node'
      ? T('The FolioPier AI Tailscale node is missing. Copy the diagnostics for your agent.')
      : T('Install and sign in to Tailscale on the computer hosting this document, then return here.');
    if (s.phase === 'login' && s.authUrl) return T('Sign in on the Tailscale page, then come back here.');
    if (s.canConnect) return T('Connect Tailscale to continue setting up sharing.');
    if (s.errorCode || s.phase === 'error') return errorText(s.errorCode) || T('Sharing setup did not finish. You can retry or copy diagnostics.');
    return T('Turn on internet sharing to create a link and access code.');
  }
  function setupMessage(text, error = false) {
    const status = $('[data-sharing-status]');
    if (status) { status.textContent = text; status.classList.toggle('error', error); }
  }
  function renderSetupControls(s) {
    if (!setupPanel) return;
    const ready = s.phase === 'configured';
    setupMessage(phaseText(s), s.phase === 'error');
    const auth = $('[data-sharing-auth]');
    auth.hidden = true;
    auth.removeAttribute('href');
    try {
      const u = new URL(s.authUrl);
      if (!ready && u.protocol === 'https:' && ['login.tailscale.com', 'console.tailscale.com'].includes(u.host) && !u.username && !u.password) {
        auth.href = u.href; auth.hidden = false;
      }
    } catch {}
    auth.textContent = s.phase === 'login' ? T('Sign in to Tailscale') : T('Open Tailscale authorization');
    const install = $('[data-sharing-install]');
    const unsupported = s.errorCode === 'TAILSCALE_UNSUPPORTED';
    install.hidden = s.target === 'tailscale-node' || (!unsupported && s.phase !== 'not-installed');
    install.textContent = unsupported ? T('Update Tailscale') : T('Get Tailscale');
    const admin = $('[data-sharing-admin]');
    const adminPage = s.errorCode === 'TAILSCALE_FUNNEL_POLICY' ? 'acls'
      : s.errorCode === 'TAILSCALE_DEVICE_APPROVAL' ? 'machines'
      : ['TAILSCALE_HTTPS_REQUIRED', 'MAGICDNS_REQUIRED'].includes(s.errorCode) ? 'dns' : '';
    admin.hidden = !adminPage;
    if (adminPage) admin.href = 'https://login.tailscale.com/admin/' + adminPage;
    else admin.removeAttribute('href');
    const connect = $('[data-sharing-connect]');
    connect.hidden = !s.canConnect;
    connect.textContent = s.canRefreshLogin ? T('Get a new Tailscale sign-in link') : T('Connect Tailscale');
    connect.className = auth.hidden ? 'btn' : 'act';
    const enable = $('[data-sharing-enable]');
    enable.hidden = ready || !install.hidden || (s.phase === 'not-installed' && s.target === 'tailscale-node')
      || (auth.hidden && (s.phase === 'login' || s.errorCode === 'TAILSCALE_OFFLINE'));
    enable.textContent = !auth.hidden ? T('I have finished in Tailscale') : s.errorCode ? T('Retry enabling sharing') : T('Enable internet sharing');
    enable.className = auth.hidden && admin.hidden ? 'btn' : 'act';
    $('[data-sharing-check]').hidden = ready || (!enable.hidden && install.hidden);
    const disable = $('[data-sharing-disable]');
    if (disable) {
      disable.hidden = !s.enabled && !s.cleanupPending;
      disable.textContent = s.cleanupPending ? T('Finish disabling sharing') : T('Turn off all sharing');
    }
    $('[data-sharing-actions]').hidden = ready && (!disable || disable.hidden);
    $('[data-sharing-help]').hidden = ready || (!s.errorCode && s.phase === 'off');
    $('[data-sharing-client-help]').hidden = !unsupported || (s.diagnostics?.platform && s.diagnostics.platform !== 'darwin');
  }
  function renderNetwork(s) {
    network = s;
    renderSetupControls(s);
    const submit = $('[data-share-submit]');
    if (submit) submit.disabled = s.phase !== 'configured' || posting;
    const pdf = $('[data-sharing-article-pdf]');
    if (pdf) {
      pdf.hidden = s.pdfReady;
      if (!pdf.hidden) $('a', pdf).href = setupLink();
    }
    if (!settings) return;
    $('[data-sharing-public-url]').textContent = s.phase === 'configured' && s.publicUrl ? `${T('Sharing address')}: ${s.publicUrl}` : '';
    $('[data-sharing-external]').textContent = s.phase !== 'configured' ? '' : s.externalVerified ? T('Internet access was verified from outside this Tailnet.') : T('To verify access, open a share on mobile data with Tailscale disconnected. Local checks do not prove internet access.');
    $('[data-sharing-pdf-help]').hidden = s.pdfReady;
  }
  async function refreshNetwork() {
    if (settingUp) return;
    const id = ++networkRequest;
    try {
      const data = await request('/api/sharing/status');
      if (id === networkRequest && !settingUp) renderNetwork(data);
    } catch {
      if (id !== networkRequest || settingUp) return;
      setupMessage(T('Could not check sharing setup. Try checking again.'), true);
      if (setupPanel) {
        $('[data-sharing-actions]').hidden = false;
        $('[data-sharing-check]').hidden = false;
      }
    }
  }
  function persistDraft() {
    if (!form || !draftKey) return;
    const values = {};
    for (const input of form.elements) if (input.name && input.name !== 'files') values[input.name] = input.type === 'checkbox' ? input.checked : input.value;
    values.files = $$('[name="files"]:checked', form).map(i => i.value);
    storage.set(draftKey, JSON.stringify(values));
  }
  function restoreDraft() {
    if (!form) return;
    try {
      const values = JSON.parse(storage.get(draftKey) || 'null');
      if (values) for (const input of form.elements) {
        if (!input.name) continue;
        if (input.name === 'files') input.checked = input.disabled || values.files?.includes(input.value);
        else if (input.name in values) { if (input.type === 'checkbox') input.checked = values[input.name]; else input.value = values[input.name]; }
      }
    } catch {}
    customExpiry();
    selectionCount();
    optionSummary();
  }
  function selectionCount() {
    if (!form) return;
    $('[data-share-selected-count]', form).textContent = T('{n} file selected|{n} files selected', { n: $$('[name="files"]:checked', form).length });
  }
  // What the folded options are set to, so that nothing visitors may do is out of sight
  function optionSummary() {
    if (!form) return;
    const f = form.elements, title = f.title.value.trim();
    const downloads = f.allowPdf.checked && f.allowOriginal.checked ? T('Downloads allowed') : f.allowPdf.checked ? T('PDF downloads only')
      : f.allowOriginal.checked ? T('Original file downloads only') : T('No downloads');
    $('[data-share-more-sum]', form).textContent = [title === boot.title ? '' : title, f.publisher.value.trim(), f.mode.selectedOptions[0]?.textContent,
      downloads, f.allowComments.checked ? T('Private comments allowed') : T('No comments')].filter(Boolean).join(' · ');
  }
  function customExpiry() {
    if (!form) return;
    const custom = form.elements.duration.value === 'custom';
    $('[data-share-custom-expiry]').hidden = !custom; form.elements.expiresAt.required = custom;
  }
  function formPayload() {
    if (!form?.reportValidity()) throw new Error(T('Complete the sharing options first.'));
    const data = { project: boot.project, slug: boot.slug, version: boot.version, main: boot.main,
      files: $$('[name="files"]:checked', form).map(i => i.value), title: form.elements.title.value.trim(), publisher: form.elements.publisher.value.trim(),
      mode: form.elements.mode.value, allowPdf: form.elements.allowPdf.checked, allowOriginal: form.elements.allowOriginal.checked, allowComments: form.elements.allowComments.checked };
    // The Office files whose row said they go out as originals: the owner's explicit consent.
    data.originals = data.files.filter(path => boot.files?.some(f => f.path === path && f.original));
    if (form.elements.duration.value === 'custom') {
      const until = new Date(form.elements.expiresAt.value).getTime();
      if (!Number.isFinite(until) || until <= Date.now() || until > Date.now() + 30 * 86400_000) throw new Error(T('Choose a future expiry within 30 days.'));
      data.expiresAt = new Date(until).toISOString();
    } else data.expiresInHours = Number(form.elements.duration.value);
    return data;
  }
  function renderResult(data) {
    const share = data.share; codes.set(share.id, data.code);
    result.hidden = false;
    result.innerHTML = `<h3>${esc(T('Share created'))}</h3><a href="${esc(data.url)}" target="_blank" rel="noopener noreferrer">${esc(data.url)}</a><p>${esc(T('Access code'))}<code>${esc(data.code)}</code></p><p>${esc(T('Expires'))}: ${esc(dateText(share.expiresAt))}</p><p class="share-owner-hint">${esc(T('The access code is shown only when created or reset. Keep it before leaving this page.'))}</p><div class="share-owner-actions"><button type="button" class="act" data-result-copy="all">${esc(T('Copy share information'))}</button><button type="button" class="act" data-result-copy="url">${esc(T('Copy link'))}</button><button type="button" class="act" data-result-copy="code">${esc(T('Copy code'))}</button></div>`;
    $$('[data-result-copy]', result).forEach(b => b.onclick = () => copy(b.dataset.resultCopy === 'all' ? sharingText(share, data.code) : b.dataset.resultCopy === 'code' ? data.code : data.url));
    result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function sourceLink(s, version, publication) {
    const parts = [];
    if (s.main) parts.push('f=' + encodeURIComponent(s.main));
    if (version) parts.push('v=' + encodeURIComponent(version), 'exact=1');
    if (publication) parts.push('publication=' + encodeURIComponent(publication));
    return `/p/${encodeURIComponent(s.project)}/${encodeURIComponent(s.slug)}${parts.length ? '?' + parts.join('&') : ''}`;
  }
  function statusLabel(status) { return ({ active: T('Active share'), expired: T('Expired share'), revoked: T('Stopped share'), disabled: T('Sharing is off'), 'clock-unverified': T('Clock needs checking') })[status] || status; }
  function renderManagement() {
    if (!manager || editingId) return;
    if (!shareList.length) { manager.innerHTML = `<p class="share-owner-hint">${esc(T('No shares yet.'))}</p>`; return; }
    manager.innerHTML = shareList.map(s => {
      const comments = feedback.filter(c => c.shareId === s.id);
      return `<article class="share-owner-card" data-share-id="${s.id}"><div class="share-owner-head"><h3>${esc(s.title)}</h3><span class="share-owner-badge">${esc(statusLabel(s.status))}</span></div><p class="share-owner-hint">${esc(s.mode === 'fixed' ? T('Fixed version') : T('Following published updates'))} · v${s.version} · ${esc(T('Expires'))} ${esc(dateText(s.expiresAt))}</p>${s.pendingVersion ? `<p class="share-owner-status">${esc(T('Version {v} needs approval. Visitors still see the previous shared version.', { v: s.pendingVersion }))}</p>${s.reviewPublication ? `<a href="${esc(sourceLink(s, s.pendingVersion, s.reviewPublication))}" target="_blank" rel="noopener">${esc(T('Review version {v}', { v: s.pendingVersion }))}</a>` : ''}` : ''}<div class="share-owner-actions">${publicUrl(s.id) ? `<a class="act" href="${esc(publicUrl(s.id))}" target="_blank" rel="noopener noreferrer">${esc(T('Open share link'))}</a>` : ''}<button type="button" class="act" data-share-action="copy-link">${esc(T('Copy link'))}</button><button type="button" class="act" data-share-action="edit"${s.revoked ? ' disabled' : ''}>${esc(T('Edit share'))}</button>${!s.revoked ? `<button type="button" class="act" data-share-action="extend">${esc(T('Extend 24 hours'))}</button>` : ''}<button type="button" class="act" data-share-action="reset-code"${s.status !== 'active' ? ' disabled' : ''}>${esc(T('Reset access code'))}</button>${s.pendingVersion ? `<button type="button" class="act" data-share-action="approve-version"${s.revoked || !s.reviewPublication ? ' disabled' : ''}>${esc(T('Approve new version'))}</button>` : ''}<button type="button" class="act share-owner-danger" data-share-action="revoke"${s.revoked ? ' disabled' : ''}>${esc(T('Stop share'))}</button></div>${codes.has(s.id) ? `<p>${esc(T('Access code'))}: <code>${esc(codes.get(s.id))}</code> <button type="button" class="act" data-share-action="copy-code">${esc(T('Copy code'))}</button> <button type="button" class="act" data-share-action="copy-information">${esc(T('Copy share information'))}</button></p>` : ''}<div data-share-edit-host></div><details${comments.some(c => c.status === 'open') ? ' open' : ''}><summary class="fp-fold">${esc(T('External comments'))} (${comments.length})</summary>${comments.map(c => `<article class="share-owner-comment"><strong>${esc(c.nickname || T('Anonymous visitor'))}</strong><small>${esc(c.file)} · v${c.version} · ${esc(dateText(c.createdAt))}</small><p>${esc(c.text)}</p>${c.status === 'open' ? `<button type="button" class="act" data-share-resolve="${esc(c.id)}">${esc(T('Mark handled'))}</button>` : `<small>${esc(T('Handled'))}</small>`}</article>`).join('')}</details></article>`;
    }).join('');
  }
  function showEdit(s, card) {
    editingId = s.id;
    // The article may be older than the share. Its bootstrap is an additional
    // source of choices, never an authoritative replacement for selected files.
    const item = boot?.project === s.project && boot?.slug === s.slug ? boot : null;
    const sharedVersion = s.pendingVersion || s.version;
    const reviewVersion = Math.max(sharedVersion, item?.version || 0);
    const reviewPublication = (reviewVersion === sharedVersion && s.reviewPublication) || (item?.version === reviewVersion ? item.publication : '');
    const offered = [...(s.fileMetadata || []), ...(item?.files || []),
      ...s.files.map(path => ({ path })), { path: s.main }];
    const byPath = new Map();
    for (const file of offered) if (!byPath.has(file.path)) byPath.set(file.path, file);
    const candidates = [...byPath.values()];
    const host = $('[data-share-edit-host]', card);
    const original = { title: s.title, mode: s.mode, expiresAt: s.expiresAt, files: s.files,
      allowPdf: Boolean(s.allowPdf), allowOriginal: Boolean(s.allowOriginal), allowComments: Boolean(s.allowComments) };
    host.innerHTML = `<form class="share-owner-edit"><label class="share-owner-field">${esc(T('Public title'))}<input name="title" maxlength="300" value="${esc(s.title)}" required></label><label class="share-owner-field">${esc(T('Expires at (your local time)'))}<input type="datetime-local" name="expiresAt" value="${esc(localDate(s.expiresAt))}" required></label><label class="share-owner-field">${esc(T('Document updates'))}<select name="mode"><option value="latest"${s.mode === 'latest' ? ' selected' : ''}>${esc(T('Follow published updates'))}</option><option value="fixed"${s.mode === 'fixed' ? ' selected' : ''}>${esc(T('Fixed version'))}</option></select></label><fieldset class="share-owner-files"><legend>${esc(T('Files to share'))}</legend>${candidates.map(f => `<label><input type="checkbox" name="files" value="${esc(f.path)}"${s.files.includes(f.path) ? ' checked' : ''}${f.path === s.main ? ' disabled' : ''}><span>${esc(f.path)}${f.original ? ` <small class="share-owner-original">${esc(T('No PDF preview: visitors can only download the original file, with any notes and comments in it'))}</small>` : ''}</span></label>`).join('')}</fieldset><p class="share-owner-hint">${esc(T('To add new files, open the document and review its latest content.'))} <a href="${esc(sourceLink(s))}">${esc(T('Open document'))}</a></p><div class="share-owner-checks"><label><input type="checkbox" name="allowPdf"${s.allowPdf ? ' checked' : ''}>${esc(T('Allow PDF downloads'))}</label><label><input type="checkbox" name="allowOriginal"${s.allowOriginal ? ' checked' : ''}>${esc(T('Allow original file downloads'))}</label><label><input type="checkbox" name="allowComments"${s.allowComments ? ' checked' : ''}>${esc(T('Allow private comments'))}</label><label><input type="checkbox" name="approveVersion"${reviewPublication ? '' : ' disabled'}>${esc(T('Approve resources in version {v} after review', { v: reviewVersion }))}</label></div>${reviewPublication ? `<p class="share-owner-hint"><a href="${esc(sourceLink(s, reviewVersion, reviewPublication))}" target="_blank" rel="noopener">${esc(T('Review version {v}', { v: reviewVersion }))}</a></p>` : ''}<div class="share-owner-actions"><button type="submit" class="btn">${esc(T('Save'))}</button><button type="button" class="act" data-share-edit-cancel>${esc(T('Cancel'))}</button></div></form>`;
    $('[data-share-edit-cancel]', host).onclick = () => { editingId = ''; renderManagement(); };
    $('form', host).onsubmit = async e => {
      e.preventDefault(); const f = e.currentTarget;
      const fields = { title: f.elements.title.value.trim(), mode: f.elements.mode.value,
        files: $$('[name="files"]:checked', f).map(i => i.value),
        allowPdf: f.elements.allowPdf.checked, allowOriginal: f.elements.allowOriginal.checked, allowComments: f.elements.allowComments.checked };
      if (f.elements.expiresAt.value !== localDate(s.expiresAt)) {
        const expiry = new Date(f.elements.expiresAt.value).getTime();
        if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 30 * 86400_000) { message(T('Choose a future expiry within 30 days.'), true); return; }
        fields.expiresAt = new Date(expiry).toISOString();
      }
      const changes = Object.entries(fields).filter(([key, value]) => key === 'files'
        ? JSON.stringify([...value].sort()) !== JSON.stringify([...original.files].sort())
        : value !== (key === 'title' ? original.title.trim() : original[key]));
      const approveVersion = f.elements.approveVersion.checked;
      if (!changes.length && !approveVersion) { editingId = ''; renderManagement(); return; }
      const expected = Object.fromEntries(changes.map(([key]) => [key, original[key]]));
      try {
        $('button[type="submit"]', f).disabled = true;
        const chosen = Object.fromEntries(changes);
        if (chosen.files) chosen.originals = chosen.files.filter(path => candidates.some(c => c.path === path && c.original));
        await request('/api/shares/' + s.id, { action: 'update', ...chosen, expected, ...(approveVersion ? { approveVersion: reviewVersion, publication: reviewPublication } : {}) });
        editingId = ''; message(T('Sharing options saved.')); await refreshList(true);
      } catch (error) {
        failure(error);
        if (['SHARE_EDIT_CONFLICT', 'SHARE_APPROVAL_STALE'].includes(error.code)) {
          // Refresh the list without replacing the open form or its draft.
          await refreshList(true).catch(() => {});
        }
        if (f.isConnected) $('button[type="submit"]', f).disabled = false;
      }
    };
  }
  async function refreshList(forceDetails = false) {
    if (managementFold && !managementFold.open && !forceDetails) return;
    const details = forceDetails || Boolean(settings) || dialog?.open && activeTab === 'manage';
    const params = new URLSearchParams({ details: details ? '1' : '0', ...(boot ? { project: boot.project, slug: boot.slug } : {}) });
    const id = ++listRequest;
    if (listStatus && (!manager.childElementCount || !listRetry.hidden)) {
      listStatus.hidden = false;
      listStatus.classList.remove('error');
      listStatus.textContent = T('Loading shares…');
      listRetry.disabled = true;
    }
    let data;
    try {
      data = await request('/api/shares?' + params);
    } catch (error) {
      if (!listStatus) throw error;
      if (id === listRequest) {
        listStatus.textContent = T('Could not load shares.');
        listStatus.classList.add('error');
        listStatus.hidden = listRetry.hidden = listRetry.disabled = false;
      }
      return;
    }
    if (listStatus) {
      if (id !== listRequest) return;
      listStatus.hidden = listRetry.hidden = true;
      listRetry.disabled = false;
    }
    shareList = data.shares || []; if (details) feedback = data.comments || [];
    if (!network && data.publicUrl) network = { publicUrl: data.publicUrl };
    const pending = shareList.reduce((n, s) => n + (s.commentCount || 0), 0);
    const badge = $('[data-share-unread]'); if (badge) { badge.textContent = String(pending); badge.hidden = !pending; badge.setAttribute('aria-hidden', 'true'); }
    const openerButton = $('[data-share-open]'); if (openerButton) openerButton.title = pending ? T('{n} pending external comments', { n: pending }) : T('Share');
    if ($('[data-share-count]')) $('[data-share-count]').textContent = shareList.length ? `(${shareList.length})` : '';
    if (details) renderManagement();
  }
  manager?.addEventListener('click', async e => {
    const action = e.target.closest('[data-share-action]'), resolve = e.target.closest('[data-share-resolve]');
    const button = action || resolve; if (!button) return;
    const card = button.closest('[data-share-id]'), s = shareList.find(x => x.id === card.dataset.shareId); if (!s) return;
    const kind = action?.dataset.shareAction;
    if (kind === 'edit') { showEdit(s, card); return; }
    if (kind === 'copy-link' || kind === 'copy-information' || kind === 'copy-code') { await copy(kind === 'copy-link' ? publicUrl(s.id) : kind === 'copy-code' ? codes.get(s.id) : sharingText(s, codes.get(s.id)), card); return; }
    if (kind === 'revoke' && !await confirmChange(T('Stop this share now? All visitor sessions and downloads will stop. Saved files cannot be recalled.'), T('Stop share'))) return;
    if (kind === 'reset-code' && !await confirmChange(T('Reset the code? Everyone who unlocked this share must enter the new code.'), T('Reset access code'))) return;
    if (kind === 'approve-version' && !await confirmChange(T('Approve version {v} and its new resources?', { v: s.pendingVersion }), T('Approve new version'))) return;
    button.disabled = true;
    try {
      const payload = { action: resolve ? 'resolve' : kind };
      if (kind === 'approve-version') {
        payload.version = s.pendingVersion;
        payload.publication = s.reviewPublication;
      }
      const data = await request('/api/shares/' + s.id + (resolve ? '/comments/' + resolve.dataset.shareResolve : ''), payload);
      if (data.code) { codes.set(s.id, data.code); message(T('Access code reset. Copy the new code from this share.')); }
      else message(T('Sharing options saved.'));
      await refreshList(true);
    } catch (error) {
      failure(error);
      if (error.code === 'SHARE_APPROVAL_STALE') await refreshList(true).catch(() => {});
      button.disabled = false;
    }
  });
  async function setup(action) {
    if (settingUp) return;
    if (action === 'disable' && !await confirmChange(T('Turn off internet sharing? Every existing share and visitor session will be stopped. Turning sharing on again will not restore these links.'), T('Turn off all sharing'))) return;
    afterExternalStep = '';
    settingUp = true;
    ++networkRequest;
    const controls = $$('[data-sharing-connect], [data-sharing-enable], [data-sharing-check], [data-sharing-disable]');
    controls.forEach(b => b.disabled = true);
    $('[data-sharing-actions]').inert = true;
    setupMessage(action === 'enable' ? T('Turning on internet sharing…') : T('Updating sharing setup…'));
    try {
      renderNetwork(await request('/api/sharing/setup', { action }));
      if (action !== 'check') refreshList().catch(() => {});
    } catch (error) {
      if (error.state && error.code !== 'SHARING_SETUP_BUSY') {
        renderNetwork(error.state);
        if (['connect', 'refresh-login'].includes(action) && errorText(error.code)) setupMessage(errorText(error.code), true);
      }
      else {
        setupMessage(errorText(error.code) || T('Could not check sharing setup. Try checking again.'), true);
        $('[data-sharing-actions]').hidden = false;
        $('[data-sharing-check]').hidden = false;
      }
    } finally {
      settingUp = false;
      $('[data-sharing-actions]').inert = false;
      controls.forEach(b => b.disabled = false);
    }
  }
  $('[data-sharing-connect]')?.addEventListener('click', () => setup(network?.canRefreshLogin ? 'refresh-login' : 'connect'));
  $('[data-sharing-enable]')?.addEventListener('click', () => setup(network?.phase === 'login' ? 'check' : 'enable'));
  $('[data-sharing-check]')?.addEventListener('click', () => setup('check'));
  $('[data-sharing-disable]')?.addEventListener('click', () => setup('disable'));
  $('[data-sharing-auth]')?.addEventListener('click', () => { afterExternalStep = network?.phase === 'login' ? 'check' : 'enable'; });
  $('[data-sharing-admin]')?.addEventListener('click', () => { afterExternalStep = network?.phase === 'login' ? 'check' : 'enable'; });
  $('[data-sharing-install]')?.addEventListener('click', () => { afterExternalStep = 'check'; });
  function resumeSetup() {
    if (document.hidden || !afterExternalStep || settingUp) return;
    setup(afterExternalStep);
  }
  window.addEventListener('focus', resumeSetup);
  document.addEventListener('visibilitychange', resumeSetup);
  $('[data-sharing-copy]')?.addEventListener('click', async () => {
    const s = network;
    if (!s) return;
    const d = s.diagnostics || {};
    const diagnostic = JSON.stringify({
      version: d.version, platform: d.platform, clientVersion: d.clientVersion,
      target: s.target, phase: s.phase, errorCode: s.errorCode,
      checks: s.checks, cleanupPending: s.cleanupPending,
    }, null, 2);
    const status = $('[data-sharing-copy-status]');
    try { if (!await window.__copyText(diagnostic)) throw Error(); status.textContent = T('Copied.'); }
    catch {
      let box = $('[data-sharing-diagnostic-text]');
      if (!box) {
        box = document.createElement('textarea'); box.dataset.sharingDiagnosticText = ''; box.className = 'share-owner-copybox';
        box.readOnly = true; box.setAttribute('aria-label', T('Copy sharing diagnostics')); status.after(box);
      }
      box.value = diagnostic; box.focus(); box.select();
      status.textContent = T('The text is selected. Use Copy to copy it.');
    }
  });
  function tab(name) {
    activeTab = name; $('[data-share-create]').hidden = name !== 'create'; $('[data-share-manage]').hidden = name !== 'manage';
    $$('[data-share-tab]').forEach(b => { const on = b.dataset.shareTab === name; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    if (name === 'manage') refreshList(true).catch(failure);
  }
  $$('[data-share-tab]').forEach(b => b.addEventListener('click', () => tab(b.dataset.shareTab)));
  async function openShare(button) {
    opener = button || $('[data-share-open]'); openDialog(dialog);
    try { await Promise.all([refreshNetwork(), refreshList(activeTab === 'manage')]); } catch (error) { failure(error); }
  }
  $('[data-share-open]')?.addEventListener('click', e => openShare(e.currentTarget));
  // The archive handler awaits this hook before changing the item's list state.
  // Archiving deliberately does not revoke otherwise valid public shares.
  window.mydashBeforeArchive = async () => {
    if (!boot) return true;
    await refreshList();
    const count = shareList.filter(share => share.status === 'active').length;
    if (!count) return true;
    return confirmChange(T('Archiving does not stop the {n} active shares for this document. Visitors can still read them. Manage and stop shares first, or archive anyway.', { n: count }), T('Archive anyway'), { manageShares: true });
  };
  $('[data-share-close]')?.addEventListener('click', () => dialog.close());
  dialog?.addEventListener('close', () => { afterExternalStep = ''; persistDraft(); opener?.focus(); });
  dialog?.addEventListener('click', e => { if (e.target.closest('[data-share-setup-link]')) persistDraft(); });
  if (form) {
    restoreDraft(); form.addEventListener('input', () => { optionSummary(); persistDraft(); }); form.addEventListener('change', () => { customExpiry(); selectionCount(); optionSummary(); persistDraft(); });
    // a field that needs attention must be on screen for the browser to point at it
    form.addEventListener('invalid', e => { const more = e.target.closest('details'); if (more) more.open = true; }, true);
    const selectFiles = all => { $$('[name="files"]', form).forEach(input => { input.checked = input.disabled || all; }); selectionCount(); persistDraft(); };
    $('[data-share-select-all]').onclick = () => selectFiles(true);
    $('[data-share-select-main]').onclick = () => selectFiles(false);
    form.onsubmit = async e => {
      e.preventDefault(); if (posting) return;
      try {
        const data = formPayload(); posting = true; $('[data-share-submit]').disabled = true; message(T('Creating share…'));
        const created = await request('/api/shares', data); renderResult(created); message(T('Share created. Internet access still needs an external check.')); await refreshList();
      } catch (error) { failure(error); }
      finally { posting = false; if ($('[data-share-submit]')) $('[data-share-submit]').disabled = network?.phase !== 'configured'; }
    };
    $('[data-share-preview]').onclick = async e => {
      e.currentTarget.disabled = true;
      try {
        const data = await request('/api/shares/preview', formPayload());
        if (!/^\/share-preview\/[a-f0-9]{32}$/.test(data.url)) throw new Error(T('Preview could not be opened.'));
        $('[data-share-preview-panel]').hidden = false; $('[data-share-preview-frame]').src = data.url;
        $('[data-share-preview-panel]').scrollIntoView({ block: 'start', behavior: 'smooth' });
      } catch (error) { failure(error); }
      finally { $('[data-share-preview]').disabled = false; }
    };
    $('[data-share-preview-close]').onclick = () => { $('[data-share-preview-panel]').hidden = true; $('[data-share-preview-frame]').removeAttribute('src'); };
  }
  if (settings) {
    const next = safeReturn(new URLSearchParams(location.search).get('shareNext') || storage.get('mydash.share.return'));
    if (next) { const link = $('[data-sharing-return]'), url = new URL(next, location.origin); url.searchParams.set('sharing', '1'); link.href = url.pathname + url.search; link.hidden = false; }
    refreshNetwork().catch(failure);
    managementFold?.addEventListener('toggle', () => { if (managementFold.open) refreshList(); });
    listRetry?.addEventListener('click', () => refreshList());
  } else {
    refreshList().catch(() => {});
    const url = new URL(location.href);
    if (url.searchParams.get('sharing') === '1') { url.searchParams.delete('sharing'); history.replaceState(null, '', url.pathname + url.search + url.hash); openShare(); }
  }
  async function poll() {
    if (!document.hidden && !refreshing) {
      refreshing = true;
      try { await refreshList(); if (!settingUp && (settings || dialog?.open)) await refreshNetwork(); } catch {} finally { refreshing = false; }
    }
    setTimeout(poll, 30_000);
  }
  setTimeout(poll, 30_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !refreshing) refreshList().catch(() => {}); });
})();
