// mydash 前端：实时刷新、搜索、相对时间、Mermaid / PDF 按需加载
(() => {
  // 译文由 /i18n.js 注入（window.__T）；键是英文原文，'a|b' 单复数，'@@xx' 上下文
  const T = (key, vars) => {
    let s = (window.__T && window.__T[key]) || key;
    if (s.includes('@@')) s = s.slice(0, s.indexOf('@@'));
    if (s.includes('|')) { const [one, other] = s.split('|'); s = vars && Number(vars.n) === 1 ? one : other; }
    return vars ? s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all)) : s;
  };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const body = document.body;
  const page = body.className.replace(/^.*page-(\w+).*$/, '$1');

  // ---------- 提示 ----------
  let toastTimer;
  function toast(msg, ms = 2400) {
    const t = $('.toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  window.mydashToast = toast; // static/prompt-form.js、triage.js 共用同一个提示

  // ---------- Conversation attachment storage ----------
  const imageStorage = $('[data-image-storage]');
  if(imageStorage) {
    const label=$('[data-image-storage-status]',imageStorage),buttons=$$('[data-image-clean]',imageStorage);
    const render=x=>{label.textContent=T('{count} images · {used} MB / {limit} MB · {active} in active deliveries',{count:x.count,used:(x.usedBytes/1048576).toFixed(1),limit:Math.round(x.maxBytes/1048576),active:x.inUse});};
    fetch('/api/session-image-storage',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(render).catch(()=>{label.textContent=T('Image storage is unavailable.');});
    imageStorage.addEventListener('click',async event=>{
      const button=event.target.closest('[data-image-clean]');if(!button || button.disabled)return;
      const completed=button.dataset.imageClean==='completed';
      if(!confirm(completed?T('Delete completed image files? Images in earlier conversation history may become unavailable. Queued and active deliveries are kept.'):T('Remove uploads from unsent questions? You may need to attach those images again. Queued and sent images are kept.')))return;
      buttons.forEach(b=>b.disabled=true);
      try{const r=await fetch('/api/session-image-storage',{method:'POST',headers:{'X-Mydash':'1','Content-Type':'application/json'},body:JSON.stringify({action:'clean',includeCompleted:completed})});const data=await r.json();if(!r.ok)throw Error(data.error);render(data);toast(T('Image cleanup finished.'));}
      catch(e){label.textContent=e.message || T('Image cleanup could not finish. Try again.');}
      finally{buttons.forEach(b=>b.disabled=false);}
    });
  }

  // ---------- 相对时间 ----------
  function rel(iso) {
    const d = new Date(iso); const s = (Date.now() - d) / 1000;
    if (s < 45) return T('just now');
    if (s < 3600) return T('{n} minute ago|{n} minutes ago', { n: Math.round(s / 60) });
    if (s < 86400) return T('{n} hour ago|{n} hours ago', { n: Math.round(s / 3600) });
    if (s < 86400 * 7) return T('{n} day ago|{n} days ago', { n: Math.round(s / 86400) });
    return null;
  }
  function tickTimes() {
    for (const t of $$('time[data-rel]')) {
      const r = rel(t.getAttribute('datetime'));
      if (!t.dataset.abs) t.dataset.abs = t.textContent;
      t.textContent = r ? r : t.dataset.abs;
      t.title = t.dataset.abs;
    }
  }
  tickTimes(); setInterval(tickTimes, 30000);

  // ---------- 前端错误回报到服务日志 ----------
  let reported = 0;
  function report(message) {
    if (reported++ > 5) return;
    try { fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify({ page: location.pathname + location.search, message: String(message).slice(0, 500) }) }); } catch {}
  }
  window.mydashReport = report;
  window.addEventListener('error', e => report(`${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', e => report('unhandled: ' + (e.reason?.message || e.reason)));

  // ---------- 本地偏好与请求 ----------
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const dirty = new Set();
  const setDirty = (key, on) => on ? dirty.add(key) : dirty.delete(key);
  const drafts = {
    get(key) { try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; } },
    set(key, value) { try { if (value == null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, JSON.stringify(value)); } catch {} },
  };
  window.addEventListener('beforeunload', e => { if (dirty.size) { e.preventDefault(); e.returnValue = ''; } });
  async function post(url, data) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify(data) });
    let body;
    try { body = await r.json(); } catch (e) { if (r.ok) throw e; body = {}; }
    if (!r.ok) { const error = new Error('HTTP ' + r.status); error.status = r.status; error.body = body; throw error; }
    return body;
  }

  {
    const sp = new URLSearchParams(location.search);
    const show = sp.get('show');
    if (show === 'unread' || show === 'all') {
      store.set('mydash.show', show);
      sp.delete('show');
      history.replaceState(null, '', location.pathname + (sp.toString() ? '?' + sp : '') + location.hash);
    }
  }

  // ---------- 列表筛选：搜索 + 全部/未读 ----------
  function showMode() { return store.get('mydash.show') === 'unread' ? 'unread' : 'all'; }
  // 按来源 agent 筛选：只有列表里有两种以上来源时才有这组按钮
  function agentMode() { const v = store.get('mydash.agent') || 'all'; return $(`.agent-seg button[data-agent="${v}"]`) ? v : 'all'; }
  function catMode() { const v = store.get('mydash.cat') || 'all'; return $(`.cat-seg button[data-cat="${v}"]`) ? v : 'all'; }
  // 到达时刻表（lib/arrivals.mjs）：按天分组的 .fp-day 里一行行 .fp-board-row；置顶分组也是同样的行。
  // 有搜索词或筛选时，今天收起的那些行也参与匹配（.fp-day.is-filtering 让它们照常显示）
  function applyFilter() {
    if (!$('.fp-arrivals')) return;
    const q = $('#q');
    const terms = q ? q.value.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
    const onlyUnread = showMode() === 'unread';
    const am = agentMode();
    const cm = catMode();
    const filtering = terms.length > 0 || onlyUnread || am !== 'all' || cm !== 'all';
    const ok = el => terms.every(t => el.dataset.search.includes(t)) && (!onlyUnread || el.dataset.unread === '1') && (am === 'all' || el.dataset.agent === am) && (cm === 'all' || el.dataset.cat === cm);
    let any = false;
    for (const day of $$('.fp-day')) {
      let vis = 0;
      for (const e of $$('.fp-board-row', day)) { const hit = ok(e); e.hidden = !hit; if (hit) vis++; }
      day.hidden = vis === 0; if (vis) any = true;
      day.classList.toggle('is-filtering', filtering);
    }
    const pins = $$('[data-section="pinned"] .fp-board-row');
    for (const c of pins) c.hidden = !ok(c);
    const ps = $('[data-section="pinned"]'); if (ps) ps.hidden = pins.length > 0 && pins.every(c => c.hidden);
    const nm = $('.no-match'); if (nm) nm.hidden = any || (!terms.length && am === 'all' && cm === 'all');
    const ar = $('.all-read'); if (ar) ar.hidden = any || terms.length > 0 || !onlyUnread || am !== 'all' || cm !== 'all';
    $$('.cat-seg button').forEach(b => b.classList.toggle('on', b.dataset.cat === cm));
    $$('.list-tools [data-show]').forEach(b => { const on = b.dataset.show === showMode(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $$('.agent-seg button').forEach(b => b.classList.toggle('on', b.dataset.agent === am));
    // 「类型和来源」按钮上标出开着几个筛选
    const fb = $('.filter-btn'); if (fb) { const k = (cm !== 'all') + (am !== 'all'); const em = $('em', fb); em.textContent = k; em.hidden = !k; fb.classList.toggle('active', k > 0); }
  }
  // 全文搜索：标题、摘要里没有，但正文里提到了的条目
  let bsTimer = null, bsSeq = 0;
  function bodySearch() {
    clearTimeout(bsTimer);
    const seq = ++bsSeq; // 清空输入或切筛选时立即作废旧请求，不等下一次定时器。
    $('.ft-results')?.remove();
    // 只在正文里找到时（标题、摘要都没对上）：收起空表头和「没有匹配」，只留「正文里提到」这一组，免得两句话互相矛盾
    $('[data-section="arrivals"]')?.removeAttribute('data-ft-only');
    bsTimer = setTimeout(async () => {
      const q = $('#q')?.value.trim() || '';
      let box = $('.ft-results');
      if (q.length < 2) { box?.remove(); return; }
      let hits = [];
      const query = new URLSearchParams({ q, scope: 'list', cat: catMode(), agent: agentMode(), show: showMode() });
      if (body.dataset.project) query.set('project', body.dataset.project);
      if (new URLSearchParams(location.search).has('archived')) query.set('archived', '1');
      try { hits = await (await fetch(`/api/search?${query}`, { cache: 'no-store' })).json(); } catch { return; }
      if (seq !== bsSeq) return;
      const shown = new Set($$('.fp-board-row:not([hidden])').map(e => e.dataset.id));
      const extra = hits.filter(h => !shown.has(h.id));
      if (!extra.length) { box?.remove(); return; }
      if (!box) { box = document.createElement('div'); box.className = 'ft-results'; ($('[data-section="arrivals"] .fp-arrivals') || $('#main').lastElementChild || $('#main')).before(box); }
      $('[data-section="arrivals"]')?.toggleAttribute('data-ft-only', !shown.size);
      box.innerHTML = `<h2 class="fp-sec-h">${T('Mentioned in the text')}<em>${extra.length}</em></h2><ol class="fp-ft-list">${extra.map(h => `<li><a href="${h.url}"><b>${h.title.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</b><span>${h.snippet}</span></a></li>`).join('')}</ol>`;
    }, 280);
  }
  const boundSearch = new WeakSet();
  function bindList() {
    const q = $('#q');
    if (q) {
      try { const saved = sessionStorage.getItem('mydash.q'); if (saved && !q.value) q.value = saved; } catch {}
      if (!boundSearch.has(q)) {
        boundSearch.add(q);
        q.addEventListener('input', () => { applyFilter(); try { sessionStorage.setItem('mydash.q', q.value); } catch {} bodySearch(); });
      }
      if (q.value) bodySearch();
    }
    for (const b of $$('.list-tools [data-show]')) b.addEventListener('click', () => { store.set('mydash.show', b.dataset.show); applyFilter(); bodySearch(); });
    for (const b of $$('.agent-seg button')) b.addEventListener('click', () => { store.set('mydash.agent', b.dataset.agent); applyFilter(); bodySearch(); });
    for (const b of $$('.cat-seg button')) b.addEventListener('click', () => { store.set('mydash.cat', b.dataset.cat); applyFilter(); bodySearch(); });
    // 今天收起的那些：「显示今天更早到达的 N 份」
    for (const b of $$('.fp-board-more')) b.addEventListener('click', () => { const day = b.closest('.fp-day'); day?.removeAttribute('data-collapsed'); b.setAttribute('aria-expanded', 'true'); $('.fp-board-row.is-more', day)?.querySelector('a')?.focus({ preventScroll: true }); });
    const ma = $('.mark-all');
    ma?.addEventListener('click', async () => {
      closeMenus();
      ma.disabled = true;
      try {
        const r = await post('/api/read-all', ma.dataset.ids ? { ids: ma.dataset.ids.split(',') } : { project: ma.closest('.list-tools')?.dataset.project || '' });
        toast(r.marked ? T('Marked {n} item as read|Marked {n} items as read', { n: r.marked }) : T('Everything is already read'));
        await Promise.all([refreshList(), refreshSide()]);
      } catch { ma.disabled = false; toast(T('That did not work. Try again in a moment.')); }
    });
    applyFilter();
  }
  bindList();

  // ---------- 菜单：「类型和来源」、「⋯」、项目页标题旁的「⋯」----------
  // [data-menu] 按钮开合 aria-controls 指的那一块；点菜单外面、按 Esc 收起。点菜单里的筛选不收起，方便连着选
  function closeMenus(except) {
    for (const b of $$('[data-menu][aria-expanded="true"]')) {
      if (b === except) continue;
      b.setAttribute('aria-expanded', 'false');
      const m = document.getElementById(b.getAttribute('aria-controls')); if (m) m.hidden = true;
    }
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-menu]');
    if (b) {
      const m = document.getElementById(b.getAttribute('aria-controls')); if (!m) return;
      const open = b.getAttribute('aria-expanded') !== 'true';
      closeMenus(b); b.setAttribute('aria-expanded', String(open)); m.hidden = !open;
      if (open && e.detail === 0) m.querySelector('button:not(:disabled), a')?.focus({ preventScroll: true });
      return;
    }
    if (!e.target.closest('.fp-menu')) closeMenus();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = $('[data-menu][aria-expanded="true"]'); if (!open) return;
    closeMenus(); open.focus({ preventScroll: true });
  });

  // ---------- 时刻表行尾的操作：标为已读 / 未读、归档（置顶走下面 .pin-btn 那一套）----------
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-row-act="read"], [data-row-act="archive"]'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const id = b.closest('[data-id]')?.dataset.id; if (!id || b.getAttribute('aria-busy') === 'true') return;
    b.setAttribute('aria-busy', 'true');
    try {
      if (b.dataset.rowAct === 'read') {
        const unread = b.dataset.state !== 'unread';
        await post('/api/read', unread ? { id, unread: true } : { id });
        toast(unread ? T('Marked as unread') : T('Marked as read'));
      } else {
        const on = b.dataset.archived !== '1';
        await post('/api/archive', { id, archived: on });
        toast(on ? T('Archived. It no longer shows in the lists.') : T('Back in the lists.'));
      }
      await Promise.all([refreshList(), refreshSide()]);
    } catch { toast(T('That did not work. Try again in a moment.')); }
    finally { if (b.isConnected) b.removeAttribute('aria-busy'); }
  });

  // 标题、主屏幕图标、图标栏和底部标签栏上的数字都是「需要你」的件数（页面上的 fp-needs；项目栏刷新时也带来最新的数）
  function updateBadge() {
    const need = Number(document.querySelector('meta[name="fp-needs"]')?.content || 0);
    const base = document.querySelector('meta[name="mydash-title"]')?.content || document.title;
    document.title = (need ? `(${need}) ` : '') + base;
    for (const b of $$('[data-needs-badge]')) b.textContent = need ? String(need) : '';
    try { if (need && navigator.setAppBadge) navigator.setAppBadge(need); else if (navigator.clearAppBadge) navigator.clearAppBadge(); } catch {}
  }
  updateBadge();

  // ---------- 电脑端收起边栏（按设备记住）----------
  const root = document.documentElement;
  const isCollapsed = () => root.classList.contains('side-collapsed');
  // 收起时项目栏整个让开，顶带左端出现「展开」按钮；焦点原本在项目栏里的，跟到那个按钮上
  function setCollapsed(on) {
    const focusInside = on && $('#side')?.contains(document.activeElement);
    root.classList.toggle('side-collapsed', on);
    store.set('mydash.side', on ? 'collapsed' : 'open');
    $('.side-collapse')?.setAttribute('aria-expanded', String(!on));
    $('.side-expand')?.setAttribute('aria-expanded', String(!on));
    if (focusInside) $('.side-expand')?.focus({ preventScroll: true });
  }

  // ---------- 页面语言：按设备记在 cookie 里，服务端据此出页面（命令行和推送不受影响）----------
  const setLang = l => {
    document.cookie = `mydash_lang=${l}; path=/; max-age=31536000; samesite=lax`;
    const url = new URL(location.href);
    if (!url.searchParams.has('l')) { location.reload(); return; }
    url.searchParams.delete('l');
    location.replace(url);
  };
  $('.lang-btn')?.addEventListener('click', e => setLang(e.currentTarget.dataset.lang));
  window.mydashSetLang = setLang;

  // ---------- 外观：自动 / 浅色 / 深色（按设备记住）----------
  // 实际判断在 <head> 的 window.mydashTheme 里：自动 = 晚上或系统是深色时用深色
  const THEME_NAME = { auto: T('Auto'), light: T('Light'), dark: T('Dark') };
  const themeMode = () => root.dataset.themeMode || 'auto';
  function syncThemeMenu() {
    for (const b of $$('[data-theme-set]')) b.setAttribute('aria-checked', String(b.dataset.themeSet === themeMode()));
    const btn = $('.theme-btn');
    if (btn) btn.title = themeMode() === 'auto' ? T('Appearance: auto (now {mode})', { mode: root.dataset.theme === 'dark' ? T('dark') : T('light') }) : T('Appearance: {mode}', { mode: THEME_NAME[themeMode()] });
  }
  function applyTheme(mode, animate = false) {
    if (!window.mydashTheme) return;
    const before = root.dataset.theme;
    const run = () => window.mydashTheme(mode);
    const vt = animate && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches ? document.startViewTransition(run) : (run(), null);
    Promise.resolve(vt?.updateCallbackDone).catch(() => {}).then(() => {
      syncThemeMenu();
      if (root.dataset.theme !== before) document.dispatchEvent(new CustomEvent('mydash:theme'));
    });
  }
  function openThemeMenu(open, byKeyboard = false) {
    const m = $('#theme-menu'); if (!m) return;
    m.hidden = !open; $('.theme-btn')?.setAttribute('aria-expanded', String(open));
    // 只有用键盘打开时才把焦点移进菜单，手指点开不出现焦点框
    if (open && byKeyboard) (m.querySelector('[aria-checked="true"]') || m.querySelector('button'))?.focus({ preventScroll: true });
  }
  $('.theme-btn')?.addEventListener('click', e => { e.stopPropagation(); openThemeMenu($('#theme-menu')?.hidden, e.detail === 0); });
  for (const b of $$('[data-theme-set]')) b.addEventListener('click', () => {
    const mode = b.dataset.themeSet;
    store.set('mydash.theme', mode);
    applyTheme(mode, true); openThemeMenu(false);
    toast(mode === 'auto' ? T('Appearance: auto (now {mode})', { mode: root.dataset.theme === 'dark' ? T('dark') : T('light') }) : T('Appearance: {mode}', { mode: THEME_NAME[mode] }));
  });
  window.mydashSetThemeMode = mode => { store.set('mydash.theme', mode); applyTheme(mode, true); };
  document.addEventListener('click', e => { if (!e.target.closest('.theme')) openThemeMenu(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#theme-menu')?.hidden) { openThemeMenu(false); $('.theme-btn')?.focus(); } });
  // 自动模式：到点就换（每分钟看一次，切回页面、系统外观变了也重新判断）
  const recheck = () => { if (themeMode() === 'auto') applyTheme('auto', document.visibilityState === 'visible'); };
  setInterval(recheck, 60000);
  document.addEventListener('visibilitychange', recheck);
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', recheck);
  // 别的标签页改了外观，这里也跟着变
  window.addEventListener('storage', e => { if (e.key === 'mydash.theme') applyTheme(e.newValue || 'auto'); });
  syncThemeMenu();

  // 项目页：大标题滚出屏幕后顶栏显示项目名
  let titleIO;
  function bindTitle() {
    titleIO?.disconnect();
    const t = $('.proj-title'); if (!t || !('IntersectionObserver' in window)) return;
    titleIO = new IntersectionObserver(([en]) => body.classList.toggle('title-out', !en.isIntersecting && en.boundingClientRect.top < 80), { rootMargin: '-48px 0px 0px 0px' });
    titleIO.observe(t);
  }
  bindTitle();

  // ---------- 项目栏（≥1024px 在图标栏右边；更窄时是从「项目」标签打开的整页列表）----------
  const narrow = () => innerWidth < 1024;
  let sideTrigger = null;
  function sideSemantics() {
    const side = $('#side'); if (!side) return;
    const modal = narrow() && body.classList.contains('side-open');
    const col = $('.col'), tabs = $('.fp-tabbar'); if (col) col.inert = modal; if (tabs) tabs.inert = modal;
    if (modal) { side.setAttribute('role', 'dialog'); side.setAttribute('aria-modal', 'true'); }
    else { side.removeAttribute('role'); side.removeAttribute('aria-modal'); }
  }
  function openSide(open) {
    if (open) sideTrigger = document.activeElement;
    body.classList.toggle('side-open', open);
    $('.tb-proj')?.setAttribute('aria-expanded', String(open));
    sideSemantics();
    if (open) requestAnimationFrame(() => {
      $('.side-proj.on')?.scrollIntoView({ block: 'nearest' });
      if (narrow()) ($('#pf') || $('.side-close') || $('#side a'))?.focus({ preventScroll: true });
    });
    else if (narrow() && sideTrigger?.isConnected) sideTrigger.focus({ preventScroll: true });
  }
  // 「项目」：手机上打开整页的项目列表；电脑上展开项目栏并把焦点放进去
  document.addEventListener('click', e => {
    const a = e.target.closest('a[data-nav="projects"]'); if (!a || !$('#side')) return;
    e.preventDefault();
    if (narrow()) { openSide(!body.classList.contains('side-open')); return; }
    if (isCollapsed()) setCollapsed(false);
    // 设置页没有项目栏：去首页，在那里把焦点放进项目栏
    if (!$('#side').getClientRects().length) { location.href = '/#side'; return; }
    focusSide();
  });
  const focusSide = () => requestAnimationFrame(() => ($('#pf') || $('.side-proj.on') || $('#side .side-proj') || $('.side-all'))?.focus());
  if (location.hash === '#side' && $('#side')) { if (narrow()) openSide(true); else if ($('#side').getClientRects().length) focusSide(); }
  $('.side-expand')?.addEventListener('click', () => { setCollapsed(false); $('.side-collapse')?.focus({ preventScroll: true }); });
  $('.side-mask')?.addEventListener('click', () => openSide(false));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && body.classList.contains('side-open')) openSide(false); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || !narrow() || !body.classList.contains('side-open')) return;
    const targets = $$('a[href], button:not(:disabled), input:not(:disabled), select, [tabindex="0"]', $('#side')).filter(el => el.getClientRects().length && !el.closest('[hidden]'));
    const first = targets[0], last = targets.at(-1);
    if (e.shiftKey && (document.activeElement === first || !$('#side').contains(document.activeElement))) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !$('#side').contains(document.activeElement))) { e.preventDefault(); first?.focus(); }
  });
  window.addEventListener('resize', () => { if (!narrow() && body.classList.contains('side-open')) openSide(false); else sideSemantics(); });
  function sortSide(mode) {
    for (const list of $$('.side-list')) {
      const rows = $$('.side-row', list);
      rows.sort((a, b) => mode === 'name' ? a.dataset.name.localeCompare(b.dataset.name) : b.dataset.updated.localeCompare(a.dataset.updated));
      rows.forEach(r => list.appendChild(r));
    }
    $$('.side-sort button').forEach(b => b.classList.toggle('on', b.dataset.sort === mode));
  }
  function filterSide() {
    const q = ($('#pf')?.value || '').trim().toLowerCase();
    let vis = 0;
    for (const r of $$('.side-row')) { const ok = !q || r.dataset.search.includes(q); r.hidden = !ok; if (ok) vis++; }
    for (const g of $$('.side-group')) {
      const rows = $$('.side-row', g);
      g.hidden = g.dataset.group === 'pinned' ? !rows.some(r => !r.hidden) : (q && !rows.some(r => !r.hidden));
    }
    const nm = $('.side-nomatch'); if (nm) nm.hidden = vis > 0 || !q;
  }
  function bindSide() {
    sortSide(store.get('mydash.sort') || 'recent');
    for (const b of $$('.side-sort button')) b.addEventListener('click', () => { store.set('mydash.sort', b.dataset.sort); sortSide(b.dataset.sort); });
    $('#pf')?.addEventListener('input', filterSide);
    $('#pf')?.addEventListener('keydown', e => { if (e.key === 'Enter') { const first = $$('.side-row').find(r => !r.hidden); if (first) location.href = first.querySelector('a').href; } });
    for (const a of $$('#side a')) a.addEventListener('click', () => openSide(false));
    $('.side-close')?.addEventListener('click', () => openSide(false));
    // 收起按钮在边栏里，边栏刷新后要重新绑定
    $('.side-collapse')?.addEventListener('click', () => setCollapsed(!isCollapsed()));
    if (isCollapsed()) setCollapsed(true);
    bindSheetDrag();
  }
  // 窄屏底部面板：列表在顶部时往下拉就关闭
  function bindSheetDrag() {
    const side = $('#side'); if (!side) return;
    let y0 = null, dy = 0;
    side.addEventListener('touchstart', e => {
      if (!body.classList.contains('side-open') || !narrow() || $('.side-body', side)?.scrollTop > 0) return;
      y0 = e.touches[0].clientY; dy = 0;
    }, { passive: true });
    side.addEventListener('touchmove', e => {
      if (y0 == null) return;
      dy = e.touches[0].clientY - y0;
      if (dy > 0) { side.style.transition = 'none'; side.style.transform = `translateY(${dy}px)`; }
    }, { passive: true });
    side.addEventListener('touchend', () => {
      if (y0 == null) return;
      side.style.transition = ''; side.style.transform = '';
      if (dy > 90) openSide(false);
      y0 = null; dy = 0;
    });
  }
  bindSide();
  if (!narrow()) $('.side-proj.on')?.scrollIntoView({ block: 'nearest' });
  // 更新计数时保留用户的位置；快照在响应回来后才取，避免覆盖等待期间的新输入。
  function rememberFocus(container) {
    const el = document.activeElement;
    if (!container?.contains(el)) return () => {};
    const attr = ['id', 'name', 'data-show', 'data-cat', 'data-agent', 'data-sort', 'aria-label', 'href'].find(k => el.getAttribute(k));
    if (!attr) return () => {};
    const selector = `${el.tagName.toLowerCase()}[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
    let start = null, end = null; try { start = el.selectionStart; end = el.selectionEnd; } catch {}
    return root => {
      const target = el.isConnected ? el : root?.querySelector(selector);
      if (!target?.getClientRects().length) return;
      if (document.activeElement !== target) target.focus({ preventScroll: true });
      if (start != null) { try { target.setSelectionRange(start, end); } catch {} }
    };
  }
  let sideSeq = 0;
  async function refreshSide() {
    const seq = ++sideSeq;
    const old = $('#side'); if (!old) return;
    const html = await (await fetch('/api/sidebar?current=' + encodeURIComponent(body.dataset.project || ''), { cache: 'no-store' })).text();
    if (seq !== sideSeq || !old.isConnected) return;
    const restore = rememberFocus(old), q = $('#pf')?.value || '', top = $('.side-body', old)?.scrollTop || 0;
    const tpl = document.createElement('template'); tpl.innerHTML = html.trim();
    const fresh = tpl.content.firstElementChild; if (!fresh) return;
    old.replaceWith(fresh); const sb = $('.side-body', fresh); if (sb) sb.scrollTop = top;
    if (fresh.dataset.needs != null) $('meta[name="fp-needs"]')?.setAttribute('content', fresh.dataset.needs);
    const pf = $('#pf'); if (pf && q) pf.value = q;
    bindSide(); filterSide(); updateBadge(); setLive(); sideSemantics(); restore(fresh);
  }

  // ---------- 实时更新 ----------
  let connected = false;
  let disconnectTimer;
  function connectionNotice(show) {
    const notice = $('.connection-notice'); if (!notice) return;
    notice.hidden = !show;
    if (!show || notice.childElementCount) return;
    const title = document.createElement('strong'); title.textContent = T('Cannot connect to FolioPier AI. Reconnecting…');
    const hint = document.createElement('span');
    const local = $('meta[name="mydash-local-url"]');
    const onHost = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
    hint.textContent = !onHost && local?.dataset.tailnet === '1'
      ? T('If you are on the computer running FolioPier AI, use its local address. On other devices, check Tailscale on both computers.')
      : T('Check that the computer running FolioPier AI is awake and its service is running.');
    notice.append(title, hint);
    if (local && !onHost) {
      const link = document.createElement('a'); link.className = 'connection-local';
      // Explicit navigation only: never probe another machine’s localhost or
      // redirect automatically while the user has an unsent question.
      link.href = local.content + location.pathname + location.search + location.hash;
      link.textContent = T('Local address (hosting computer only)');
      link.target = '_blank'; link.rel = 'noopener'; notice.append(link);
    }
  }
  function setLive() { $$('.live').forEach(l => l.classList.toggle('on', connected)); }
  let listSeq = 0;
  async function refreshList(changedId) {
    const seq = ++listSeq;
    const before = new Set($$('.fp-board-row').map(e => e.dataset.id + '@' + e.querySelector('.fp-col-ver')?.textContent));
    const html = await (await fetch(location.href, { cache: 'no-store' })).text();
    if (seq !== listSeq) return;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const fresh = doc.querySelector('#main'); if (!fresh) return;
    const main = $('#main'), restore = rememberFocus(main);
    // 开着的菜单、点开过的「今天更早到达的」在刷新后照旧
    const openMenus = $$('[data-menu][aria-expanded="true"]', main).map(b => b.getAttribute('aria-controls'));
    const openDays = new Set($$('.fp-day:not([data-collapsed])', main).map(d => d.dataset.day));
    const expanded = new Map($$('details[id]', main).map(el => [el.id, el.open]));
    // 「需要你」里展开着的原地表单（草稿、焦点）在刷新后照旧，见 static/triage.js
    const keep = window.mydashTriage?.collect(main);
    const header = $(':scope > .page-head', main), nextHeader = $(':scope > .page-head', fresh);
    if (header && nextHeader) {
      // 搜索框、正在改名的表单不离开 DOM。只刷新页头里的计数与显示名。
      for (const selector of ['.page-sub', '.eyebrow', '.head-actions']) {
        const old = $(selector, header), next = $(selector, nextHeader);
        if (old && next) old.replaceWith(next);
      }
      const display = $('.proj-display', header), nextDisplay = $('.proj-display', nextHeader);
      if (display && nextDisplay) display.textContent = nextDisplay.textContent;
      for (const child of [...main.childNodes]) if (child !== header) child.remove();
      for (const child of [...fresh.childNodes]) if (child !== nextHeader) main.appendChild(child);
    } else main.replaceChildren(...fresh.childNodes);
    window.mydashTriage?.restore(main, keep);
    updateSetupEntry();
    // 顶栏面包屑、网页标题、显示名也跟着更新（项目改名后）
    const nc = doc.querySelector('.crumbs'); if (nc && $('.crumbs')) $('.crumbs').innerHTML = nc.innerHTML;
    const nt = doc.querySelector('meta[name="mydash-title"]'); if (nt) $('meta[name="mydash-title"]')?.setAttribute('content', nt.content);
    const nn = doc.querySelector('meta[name="fp-needs"]'); if (nn) $('meta[name="fp-needs"]')?.setAttribute('content', nn.content);
    if (doc.body.dataset.display) body.dataset.display = doc.body.dataset.display;
    updateBadge(); bindRename(); bindTitle();
    bindList();
    for (const id of openMenus) { const b = $(`[data-menu][aria-controls="${id}"]`, main), m = document.getElementById(id); if (b && m) { b.setAttribute('aria-expanded', 'true'); m.hidden = false; } }
    for (const d of $$('.fp-day[data-collapsed]', main)) if (openDays.has(d.dataset.day)) { d.removeAttribute('data-collapsed'); $('.fp-board-more', d)?.setAttribute('aria-expanded', 'true'); }
    for (const [id, open] of expanded) { const el = document.getElementById(id); if (el) el.open = open; }
    restore(main);
    for (const e of $$('.fp-arrivals:not(.fp-arrivals--flat) .fp-board-row')) {
      const key = e.dataset.id + '@' + e.querySelector('.fp-col-ver')?.textContent;
      if (!before.has(key) || e.dataset.id === changedId) e.classList.add('fresh');
    }
    tickTimes();
  }
  window.mydashRefreshList = () => refreshList(); // triage.js：原地答完、勾完后拉一次最新的
  function showVersionUpdate() {
    if ($('.version-update')) return;
    const banner = document.createElement('div'); banner.className = 'banner version-update'; banner.setAttribute('role', 'status');
    const text = document.createElement('span'); text.textContent = T('A new version is available. Your draft stays with this version.');
    const view = document.createElement('button'); view.type = 'button'; view.className = 'act'; view.textContent = T('View new version');
    view.addEventListener('click', () => { location.href = location.pathname; });
    banner.append(text, view);
    const head = $('.doc-head'); if (head) head.before(banner); else $('#main').prepend(banner);
  }
  let responseSideTimer;
  function connect() {
    if (!window.EventSource) return;
    const es = new EventSource('/events');
    es.onopen = () => { connected = true; setLive(); clearTimeout(disconnectTimer); disconnectTimer = null; connectionNotice(false); };
    es.onerror = () => {
      connected = false; setLive();
      if (!disconnectTimer) disconnectTimer = setTimeout(() => { disconnectTimer = null; if (!connected) connectionNotice(true); }, 2500);
    };
    es.addEventListener('pin', ev => {
      let d; try { d = JSON.parse(ev.data); } catch { return; }
      refreshSide().catch(() => {});
      if (page === 'home' || page === 'project') refreshList().catch(() => {});
      else syncPinButtons(d.kind, d.id, d.pinned);
    });
    es.addEventListener('project', ev => {
      let d; try { d = JSON.parse(ev.data); } catch { return; }
      refreshSide().catch(() => {});
      if (page === 'home' || page === 'project') refreshList().catch(() => {});
      else if (page === 'item' && body.dataset.project === d.project) {
        for (const k of $$('.fp-doc-crumbs a, .doc-meta-proj')) k.textContent = d.name;
        const c = $$('.crumbs a').at(-1); if (c && c.getAttribute('href') !== '/') c.textContent = d.name;
      }
    });
    es.addEventListener('read', () => {
      refreshSide().catch(() => {});
      if (page === 'home' || page === 'project') refreshList().catch(() => {});
    });
    // 审批答复、批注有变化：列表上的状态和计数跟着变。新提问、答复、勾待办也走这个事件：
    // 每一页都要更新「需要你」的数（图标栏、标签栏、网页标题、主屏幕角标），连着来的几个合成一次
    es.addEventListener('response', e => {
      if (page === 'home' || page === 'project' || page === 'needs') refreshList().catch(() => {});
      clearTimeout(responseSideTimer); responseSideTimer = setTimeout(() => refreshSide().catch(() => {}), 150);
      let d = {}; try { d = JSON.parse(e.data); } catch {}
      document.dispatchEvent(new CustomEvent('mydash-response', { detail: d }));
    });
    es.addEventListener('prompt', e => {
      let d = {}; try { d = JSON.parse(e.data); } catch {}
      document.dispatchEvent(new CustomEvent('mydash-prompt', { detail: d }));
    });
    es.addEventListener('prompt-available', e => {
      try { queueCliPrompt(JSON.parse(e.data).id); } catch {}
    });
    es.addEventListener('prompt-sync', e => {
      try { syncCliPrompts(JSON.parse(e.data)); } catch {}
    });
    es.addEventListener('change', ev => {
      let d; try { d = JSON.parse(ev.data); } catch { return; }
      const id = d.project + '/' + d.slug;
      if (page === 'item' && id === body.dataset.id && d.v && d.v <= Number(body.dataset.version)) return;
      refreshSide().catch(() => {});
      if (page === 'home' || page === 'needs' || (page === 'project' && body.dataset.project === d.project)) {
        refreshList(id).catch(() => {});
      } else if (page === 'item' && body.dataset.project === d.project && body.dataset.slug === d.slug && body.dataset.latest === '1') {
        if (dirty.size || $('dialog[open]') || $('.article-rail')) showVersionUpdate();
        else {
          toast(T('New version, reloading…'));
          setTimeout(() => { if (dirty.size || $('dialog[open]') || $('.article-rail')) showVersionUpdate(); else location.reload(); }, 700);
        }
      } else if (page === 'item') {
        toast(T('New in {project}', { project: d.project }));
      }
    });
  }
  connect();

  // ---------- 置顶（条目和项目）----------
  function syncPinButtons(kind, id, on) {
    for (const b of $$(`.pin-btn[data-pin="${kind}"]`)) {
      if (b.dataset.id !== id) continue;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
      b.title = kind === 'project' ? (on ? T('Unpin project') : T('Pin project')) : (on ? T('Unpin') : T('Pin')); b.setAttribute('aria-label', b.title);
      const span = b.querySelector('span'); if (span) span.textContent = on ? T('Pinned@@state') : T('Pin');
    }
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('.pin-btn'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const kind = b.dataset.pin, id = b.dataset.id, on = !b.classList.contains('on');
    syncPinButtons(kind, id, on);
    try {
      await post('/api/pin', { kind, id, pinned: on });
      toast(on ? (kind === 'project' ? T('Project pinned') : T('Pinned@@toast')) : T('Unpinned'));
      await Promise.all([refreshSide(), (page === 'home' || page === 'project') ? refreshList() : null]);
    } catch { syncPinButtons(kind, id, !on); toast(T('That did not work. Try again in a moment.')); }
  });

  // 按 [ 收起 / 展开边栏（电脑端）
  document.addEventListener('keydown', e => {
    // 只在看得见开关的页面上生效（设置页没有项目栏）
    if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey || narrow() || !(isCollapsed() ? $('.side-expand') : $('.side-collapse'))?.getClientRects().length) return;
    if (/input|textarea|select/i.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable) return;
    e.preventDefault(); setCollapsed(!isCollapsed());
  });

  // ---------- 在其他设备上打开：开关、设备申请和逐台撤销 ----------
  document.addEventListener('click', async e => {
    if (e.target.closest('.lan-logout')) {
      try { await post('/api/logout', {}); location.replace('/login'); }
      catch { toast(T('That did not work. Try again in a moment.')); }
      return;
    }
    if (!e.target.closest('.reach-btn')) return;
    let info;
    const get = async () => { const r = await fetch('/api/access', { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); };
    try { info = await get(); } catch { toast(T('Only the computer running FolioPier AI, or your tailnet, can show this.')); return; }
    const dlg = modal(`<h3 id="access-title">${T('Open on another device')}</h3><p class="access-computer"></p>
      <section class="access-local" hidden></section>
      <section class="access-tailnet" hidden></section>
      <section><label class="access-switch"><span>${T('Allow access on the same Wi-Fi')}</span><input id="lan-toggle" type="checkbox" role="switch"></label>
      <p>${T('New devices need an access code and your approval. Turning this off revokes all devices.')}</p></section>
      <p class="access-notice">${T('Approval grants access to all projects and workbench actions on this computer. Only approve devices you trust.')}</p><div class="access-content"></div><p class="access-error" role="status"></p>
      <button type="button" class="ad-close" data-close>${T('Close')}</button>`);
    let busy = false, signature = '', timer, revision = 0;
    dlg.setAttribute('aria-labelledby', 'access-title');
    const toggle = $('#lan-toggle', dlg), content = $('.access-content', dlg);
    const date = iso => new Date(iso).toLocaleString(document.documentElement.lang || 'en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    function render(x) {
      info = x; toggle.checked = x.lan;
      $('.access-computer', dlg).textContent = T('This computer: {name} · {id}', { name: x.computer, id: x.instance });
      const local = $('.access-local', dlg);
      if (x.local) {
        local.hidden = false;
        local.innerHTML = `<h4>${T('On the computer running FolioPier AI:')}</h4><a class="ad-url" href="${escH(x.local)}">${escH(x.local)}</a><p>${T('Save this local address as a bookmark on that computer. It works even when Tailscale is off. It does not open FolioPier AI on other devices.')}</p>`;
      }
      const tail = $('.access-tailnet', dlg);
      if (x.tailnet) { tail.hidden = false; tail.innerHTML = `<h4>${T('Over Tailscale')}</h4><a class="ad-url" href="${escH(x.tailnet)}">${escH(x.tailnet)}</a><p>${T('Devices permitted to reach this node by your Tailscale access rules can open it remotely.')}</p><p>${T('This address needs Tailscale. If you turn it off on the hosting computer, use the local address there instead.')}</p>`; }
      const next = JSON.stringify([x.lan, x.urls, x.code, x.pending, x.authorized]);
      if (next === signature) return; signature = next;
      const focused = document.activeElement, focusId = focused?.dataset.device, focusAction = focused?.dataset.access;
      content.innerHTML = x.lan ? `<section><h4>${T('Waiting for approval')} · ${x.pending.length}</h4>
        ${x.pending.length ? x.pending.map(d => `<div class="access-device"><div><strong>${escH(d.name)}</strong><span class="access-pair-code">${escH(d.pairCode.slice(0, 3) + '-' + d.pairCode.slice(3))}</span><small>${escH(d.ip)}</small></div>
        <div class="access-actions"><button type="button" class="act" data-access="approve" data-device="${d.id}" aria-label="${escH(T('Allow {name}', { name: d.name }))}">${T('Allow')}</button><button type="button" class="act" data-access="reject" data-device="${d.id}">${T('Deny')}</button></div></div>`).join('') : `<p>${T('No devices are waiting.')}</p>`}
      </section><section>
        <h4>${T('Connect a device')}</h4><p>${T('Access code')}: <span class="ad-code">${escH(x.code)}</span></p>
        ${x.qr ? `<div class="ad-qr" role="img" aria-label="${escH(T('Scan to request access'))}">${x.qr}</div>` : ''}
        ${x.urls.length ? x.urls.map(u => `<div><a class="ad-url" href="${escH(u)}">${escH(u)}</a></div>`).join('') : `<p>${T('No LAN address is available. Connect this computer to a local network.')}</p>`}
        <p>${T('Scan or enter the code, then approve the matching request.')}</p>
        <p>${T('On a company or shared network, use Tailscale for encrypted access. Plain HTTP LAN traffic is not encrypted.')}</p>
      </section><section><h4>${T('Authorized devices')} · ${x.authorized.length}</h4>
        ${x.authorized.length ? x.authorized.map(d => `<div class="access-device"><div><strong>${escH(d.name)}</strong><small>${escH(T('Expires {time}', { time: date(d.expires) }))}</small></div><button type="button" class="act" data-access="revoke" data-device="${d.id}" aria-label="${escH(T('Revoke {name}', { name: d.name }))}">${T('Revoke access')}</button></div>`).join('') : `<p>${T('No authorized devices.')}</p>`}
        <button type="button" class="act access-reset" data-access="reset">${T('Change code and disconnect all devices')}</button>
      </section>` : `<p>${T('Only local and Tailscale access remain available. Enable the switch to connect another device on this network.')}</p>`;
      if (focusId && focusAction) content.querySelector(`[data-device="${focusId}"][data-access="${focusAction}"]`)?.focus({ preventScroll: true });
    }
    async function act(data) {
      if (busy) return; busy = true; revision++; toggle.disabled = true; dlg.setAttribute('aria-busy', 'true');
      for (const b of $$('[data-access]', dlg)) b.disabled = true;
      try { render(await post('/api/access', data)); $('.access-error', dlg).textContent = ''; }
      catch { $('.access-error', dlg).textContent = T('That did not work. The list has been refreshed; try again.'); try { render(await get()); } catch { toggle.checked = info.lan; } }
      finally { busy = false; toggle.disabled = false; dlg.removeAttribute('aria-busy'); for (const b of $$('[data-access]', dlg)) b.disabled = false; }
    }
    toggle.addEventListener('change', () => act({ action: 'set', enabled: toggle.checked }));
    content.addEventListener('click', ev => {
      const b = ev.target.closest('[data-access]'); if (!b || busy) return;
      if (b.dataset.access === 'reset') {
        const confirm = modal(`<h3>${T('Change code and disconnect all devices')}</h3><p>${T('Every LAN device will lose access and need approval again.')}</p><button type="button" class="ad-close" data-reset-go>${T('Disconnect all devices')}</button><button type="button" class="ad-close" data-close>${T('Cancel')}</button>`);
        confirm.setAttribute('aria-label', T('Change code and disconnect all devices'));
        $('[data-reset-go]', confirm).addEventListener('click', () => { confirm.close(); act({ action: 'reset' }); });
        return;
      }
      act({ action: b.dataset.access, ...(b.dataset.device ? { id: b.dataset.device } : {}) });
    });
    render(info);
    timer = setInterval(async () => {
      if (busy || !dlg.open) return; const version = revision;
      try { const x = await get(); if (!busy && version === revision && dlg.open) render(x); } catch {}
    }, 2000);
    dlg.addEventListener('close', () => clearInterval(timer), { once: true });
  });

  // 打印 / 存成 PDF：用浏览器自带的打印（手机上从共享菜单里也能存成 PDF）
  $('.print-btn')?.addEventListener('click', e => {
    if (e.currentTarget.getAttribute('aria-disabled') === 'true') { toast(e.currentTarget.getAttribute('aria-label')); return; }
    window.print();
  });

  // ---------- 归档条目、静音项目 ----------
  document.addEventListener('click', async e => {
    const ab = e.target.closest('.arch-btn');
    if (ab) {
      if (ab.dataset.busy === '1') return;
      ab.dataset.busy = '1'; const wasDisabled = ab.disabled; ab.disabled = true;
      const on = ab.dataset.archived !== '1';
      try {
        if (on && window.mydashBeforeArchive && !await window.mydashBeforeArchive()) return;
        await post('/api/archive', { id: body.dataset.id, archived: on });
        ab.dataset.archived = on ? '1' : '0';
        if (ab.dataset.tool) { const label = on ? T('Unarchive') : T('Archive'); ab.setAttribute('aria-label', label); ab.title = label; ab.setAttribute('aria-pressed', String(on)); }
        else ab.textContent = on ? T('Unarchive') : T('Archive');
        toast(on ? T('Archived. It no longer shows in the lists.') : T('Back in the lists.'));
        refreshSide().catch(() => {});
      } catch { toast(T('That did not work. Try again in a moment.')); }
      finally { delete ab.dataset.busy; ab.disabled = wasDisabled; }
      return;
    }
    const mb = e.target.closest('.mute-btn');
    if (mb) {
      const on = mb.getAttribute('aria-pressed') !== 'true';
      try {
        await post('/api/mute', { project: mb.dataset.project, muted: on });
        toast(on ? T('Muted. Its items no longer count as unread.') : T('Unmuted.'));
        await Promise.all([refreshList(), refreshSide()]);
      } catch { toast(T('That did not work. Try again in a moment.')); }
    }
  });

  // ---------- 小工具：弹窗、转义、时间 ----------
  const escH = x => String(x ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function modal(html, { onOpen } = {}) {
    const dlg = document.createElement('dialog'); dlg.className = 'access-dlg md-dlg';
    dlg.innerHTML = `<div class="ad-body">${html}</div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', ev => { if (ev.target === dlg && dlg.getAttribute('aria-busy') !== 'true') dlg.close(); });
    dlg.addEventListener('cancel', ev => { if (dlg.getAttribute('aria-busy') === 'true') ev.preventDefault(); });
    for (const b of $$('[data-close]', dlg)) b.addEventListener('click', () => dlg.close());
    dlg.showModal(); onOpen?.(dlg);
    return dlg;
  }
  const cliPromptQueue = new Set();
  const shownCliPrompts = new Set();
  function queueCliPrompt(id) {
    if (!/^p[0-9a-f]{10}$/.test(id) || page === 'prompt' || shownCliPrompts.has(id)) return;
    cliPromptQueue.add(id);
    openQueuedCliPrompt();
  }
  function syncCliPrompts(ids) {
    const pending = new Set(ids);
    for (const id of cliPromptQueue) if (!pending.has(id)) cliPromptQueue.delete(id);
    const dlg = $('dialog.cli-prompt-dialog[open]');
    if (dlg && !pending.has(dlg.dataset.promptId)) dlg.close();
    for (const id of pending) queueCliPrompt(id);
  }
  function openQueuedCliPrompt() {
    if (document.hidden || $('dialog[open]') || dirty.size) return;
    const id = cliPromptQueue.values().next().value;
    if (!id) return;
    cliPromptQueue.delete(id);
    shownCliPrompts.add(id);
    const title = escH(T('{tool} is asking you', { tool: 'Codex' }));
    const dlg = modal(`<iframe class="cli-prompt-frame" title="${title}" src="/prompts/${id}?embed=1"></iframe><button type="button" class="ad-close" data-close>${escH(T('Close'))}</button>`);
    dlg.classList.add('cli-prompt-dialog');
    dlg.setAttribute('aria-label', T('{tool} is asking you', { tool: 'Codex' }));
    dlg.dataset.promptId = id;
  }
  document.addEventListener('visibilitychange', openQueuedCliPrompt);
  document.addEventListener('close', () => queueMicrotask(openQueuedCliPrompt), true);
  document.addEventListener('mydash-prompt', e => {
    if (!e.detail?.status || e.detail.status === 'pending') return;
    const id = e.detail.id;
    cliPromptQueue.delete(id);
    const dlg = $('dialog.cli-prompt-dialog[open]');
    if (dlg?.dataset.promptId === id) dlg.close();
  });
  // Feature discovery is per browser and feature, not repeated for every update.
  const sessionIntroKey = 'mydash.feature.agent-conversations.v1';
  function showSessionIntro(force = false) {
    if (document.hidden || $('dialog[open]')) return;
    if (!force && (body.dataset.sessionFeature !== 'available' || $('[data-onboard-first]') || store.get(sessionIntroKey) || dirty.size || document.activeElement?.matches('input, textarea, [contenteditable="true"]'))) return;
    const dlg = modal(`<div class="session-feature-intro"><p class="feature-kicker">${escH(T('New in FolioPier AI'))}</p><h3 id="session-intro-title">${escH(T('New: continue the conversation beside your document'))}</h3>
      <div class="feature-tabs"><span>${escH(T('Contents'))}</span><strong>Codex</strong><span>Claude Code</span></div>
      <p>${escH(T('Read a document, check your project’s recent conversation, and message a connected agent without leaving the page.'))}</p>
      <p class="set-hint">${escH(T('Viewing and sending are separate switches. When viewing is on, devices with workbench access can read the original conversation.'))}</p>
      <div class="upd-dlg-acts"><button type="button" class="upd-btn quiet" data-close>${escH(T('Not now'))}</button><a class="upd-btn" href="/settings#terminal-sessions">${escH(T('Go to session settings'))}</a></div></div>`);
    dlg.dataset.sessionIntro = '';
    dlg.setAttribute('aria-labelledby', 'session-intro-title');
    store.set(sessionIntroKey, 'seen');
    dlg.querySelector('a').focus();
  }
  if (body.dataset.sessionFeature === 'enabled') store.set(sessionIntroKey, 'seen');
  setTimeout(() => showSessionIntro(), 200);
  document.addEventListener('visibilitychange', () => showSessionIntro());
  document.addEventListener('close', () => setTimeout(() => showSessionIntro(), 50), true);
  document.addEventListener('click', e => { if (e.target.closest('[data-session-intro-open]')) showSessionIntro(true); });

  const when = iso => { const d = new Date(iso); const p = n => String(n).padStart(2, '0'); return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

  // ---------- 审批单：点选、输入，确认后提交 ----------
  const apForm = $('#ap-form');
  if (apForm) {
    const data = JSON.parse($('#ap-data')?.textContent || '{}');
    const draftKey = `mydash.ap.${apForm.dataset.id}.v${apForm.dataset.v}`;
    const qs = $$('.ap-q');
    const stateBox = $('.ap-state', apForm), sendBtn = $('.ap-send', apForm);
    let submitting = false, stateSeq = 0;
    const OTHER = '__other__';
    function collect() {
      const out = {};
      for (const q of qs) {
        const id = q.dataset.q, type = q.dataset.type, other = () => ({ other: $('.ap-other-text', q)?.value || '' });
        if (type === 'choice') { const c = $('input[type=radio]:checked', q); if (c) out[id] = c.value === OTHER ? other() : c.value; }
        else if (type === 'multi') { const arr = $$('input[type=checkbox]:checked', q).map(c => (c.value === OTHER ? other() : c.value)).filter(x => typeof x === 'string' || x.other.trim()); if (arr.length) out[id] = arr; }
        else { const v = $('textarea:not(.ask-text), input[type=text]:not(.ask-text)', q)?.value || ''; if (v.trim()) out[id] = v; }
      }
      return out;
    }
    function fill(ans) {
      for (const q of qs) {
        const a = ans?.[q.dataset.q];
        const list = a == null ? [] : Array.isArray(a) ? a : [a];
        if (q.dataset.type === 'choice' || q.dataset.type === 'multi') {
          for (const el of $$('input[type=radio], input[type=checkbox]', q)) {
            const o = list.find(x => (x && typeof x === 'object' ? el.value === OTHER : x === el.value));
            el.checked = Boolean(o);
            if (el.value === OTHER) { const ot = $('.ap-other-text', q); if (ot) ot.value = o && typeof o === 'object' ? o.other : ''; }
          }
        } else { const el = $('textarea:not(.ask-text), input[type=text]:not(.ask-text)', q); if (el) el.value = a || ''; }
      }
    }
    const blank = a => a == null || (typeof a === 'object' && !Array.isArray(a) && !String(a.other || '').trim());
    const missing = ans => qs.filter(q => q.dataset.required && blank(ans[q.dataset.q]));
    function lock(on) {
      for (const el of $$('input, textarea', document)) if (el.form === apForm || el.getAttribute('form') === 'ap-form') el.disabled = on;
      apForm.classList.toggle('locked', on); sendBtn.hidden = on;
    }
    const [approvalProject, approvalSlug] = apForm.dataset.id.split('/');
    const decisionLink = sub => `<a class="act" href="/workflow/${encodeURIComponent(approvalProject)}/decisions?${escH(new URLSearchParams({ slug: approvalSlug, type: 'approval', source: sub.id }).toString())}">${T('Record as a decision')}</a>`;
    function showState(kind) {
      const sub = data.submission;
      if (kind === 'submitted' && sub) {
        stateBox.innerHTML = `<p class="ap-ok">${sub.status === 'done' ? T('Your agent has handled this.') : T('Submitted {time}. It is saved in FolioPier AI.', { time: when(sub.submittedAt) })}</p>
          <div class="ap-btns"><button type="button" class="ap-edit">${T('Change my answers')}</button><button type="button" class="ap-copy">${T('Copy answers for the agent')}</button>${decisionLink(sub)}</div>`;
        $('.ap-edit', stateBox).addEventListener('click', () => { lock(false); showState('editing'); });
        $('.ap-copy', stateBox).addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(data.summary || ''); toast(T('Copied. Paste it to your agent.')); }
          catch { modal(`<h3>${T('Copy answers for the agent')}</h3><textarea class="ap-copytext" readonly rows="8">${escH(data.summary)}</textarea><button type="button" class="ad-close" data-close>${T('Close')}</button>`, { onOpen: d => $('textarea', d).select() }); }
        });
      } else if (kind === 'closed') {
        const c = data.closed;
        const msg = c.how === 'chat' ? T('Decided in the conversation {time}, so this form is closed.', { time: when(c.at) })
          : c.how === 'superseded' ? T('Replaced by a newer approval form, so this one is closed.')
          : T('Expired: nobody answered and the session that asked has stopped. If you still want to answer, tell your agent in a new conversation.');
        stateBox.innerHTML = `<p class="ap-closed">${escH(msg)}</p>${c.note ? `<blockquote class="ap-closed-note">${escH(c.note)}</blockquote>` : ''}${dirty.has('approval') ? `<p class="ap-note">${T('Your draft is kept on this version.')}</p>` : ''}${c.by ? `<p><a href="${escH(c.by)}">${T('Open the newer one')}</a></p>` : ''}`;
      } else if (kind === 'editing') stateBox.innerHTML = `<p class="ap-note">${T('Change anything, then submit again. The latest answers count.')}</p>`;
      else if (kind === 'old') stateBox.innerHTML = `<p class="ap-note">${T('This is an older version. Answer on the latest version.')}</p>${sub ? decisionLink(sub) : ''}`;
      else stateBox.innerHTML = '';
      stateBox.hidden = !stateBox.innerHTML;
    }
    let savedDraft = null; try { savedDraft = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch {}
    const hasDraft = savedDraft && Object.keys(savedDraft).length > 0 && JSON.stringify(savedDraft) !== JSON.stringify(data.submission?.answers || {});
    if (data.closed && !data.submission) { if (hasDraft) { fill(savedDraft); setDirty('approval', true); } lock(true); showState('closed'); }
    else if (apForm.dataset.latest !== '1') { fill(savedDraft || data.submission?.answers); lock(true); showState('old'); }
    else if (hasDraft) { fill(savedDraft); setDirty('approval', true); lock(false); showState(data.submission ? 'editing' : 'pending'); }
    else if (data.submission) { fill(data.submission.answers); lock(true); showState('submitted'); }
    async function syncApproval() {
      if (submitting) return;
      const seq = ++stateSeq;
      try {
        const r = await (await fetch(`/api/approval?id=${encodeURIComponent(apForm.dataset.id)}&v=${apForm.dataset.v}`, { cache: 'no-store' })).json();
        if (seq !== stateSeq || submitting || r.version !== Number(apForm.dataset.v)) return;
        const changed = JSON.stringify(r.submission) !== JSON.stringify(data.submission);
        Object.assign(data, r);
        if (data.closed) {
          lock(true); showState('closed');
          $('dialog[data-approval]')?.close();
          $$('.ap-acts').forEach(el => el.hidden = true);
          $$('.ap-q .ask-send').forEach(el => el.disabled = true);
        } else if (changed && data.submission) {
          if (dirty.has('approval')) {
            stateBox.textContent = T('Answers changed elsewhere. Your draft is kept; review it before submitting again.'); stateBox.hidden = false;
          } else { fill(data.submission.answers); lock(true); showState('submitted'); }
        }
      } catch {}
    }
    document.addEventListener('mydash-response', e => { if (!e.detail?.id || e.detail.id === apForm.dataset.id) syncApproval(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncApproval(); });
    function markMissing(list) {
      for (const q of qs) {
        const invalid = list.includes(q);
        q.classList.toggle('ap-missing', invalid);
        let error = $(':scope > .ap-field-error', q);
        if (invalid && !error) {
          error = document.createElement('p'); error.className = 'ap-field-error'; error.id = `ap-error-${q.dataset.q}`;
          // 错误写在题目下面、选项上面（和提问页、局域网登录页同一个位置）
          error.textContent = T('Check this answer before submitting.'); q.insertBefore(error, $(':scope > .ap-body', q));
        }
        if (error) error.hidden = !invalid;
        for (const el of $$('input, textarea', q).filter(el => !el.classList.contains('ask-text'))) {
          if (invalid) { el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', error.id); }
          else { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); }
        }
      }
      if (list.length) { list[0].scrollIntoView({ block: 'center' }); $('input, textarea', list[0])?.focus({ preventScroll: true }); }
    }
    // 改了就存草稿；在"其他"里打字时自动勾上"其他"
    document.addEventListener('input', e => {
      const q = e.target.closest?.('.ap-q'); if (!q || e.target.classList.contains('ask-text')) return;
      if (e.target.classList.contains('ap-other-text')) { const box = $(`input[value="${OTHER}"]`, q); if (box && e.target.value) box.checked = true; }
      q.classList.remove('ap-missing');
      $(':scope > .ap-field-error', q)?.setAttribute('hidden', '');
      for (const el of $$('[aria-invalid]', q)) { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); }
      if (!data.submission || !apForm.classList.contains('locked')) {
        setDirty('approval', JSON.stringify(collect()) !== JSON.stringify(data.submission?.answers || {}));
        try { localStorage.setItem(draftKey, JSON.stringify(collect())); } catch {}
      }
    });
    apForm.addEventListener('submit', e => {
      e.preventDefault();
      if (submitting || apForm.classList.contains('locked') || $('dialog[data-approval]')) return;
      const ans = collect(); const miss = missing(ans);
      markMissing(miss);
      if (miss.length) { toast(T('{n} required question is not answered yet.|{n} required questions are not answered yet.', { n: miss.length })); return; }
      const show = q => { const a = ans[q.dataset.q]; const label = v => (v && typeof v === 'object' ? `${$('.ap-other b', q)?.textContent || T('Other@@option')}: ${v.other}` : ($(`input[value="${CSS.escape(v)}"]`, q)?.closest('label')?.querySelector('b')?.textContent || v)); return a == null ? `<i>${T('(no answer)')}</i>` : escH(Array.isArray(a) ? a.map(label).join('、') : label(a)); };
      const rows = qs.map(q => `<li><b>${escH($('legend', q)?.childNodes[0]?.textContent || q.dataset.q)}</b><span>${show(q)}</span></li>`).join('');
      const requestId = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
      modal(`<h3>${T('Submit these answers?')}</h3><ul class="ap-review">${rows}</ul><p class="ap-note">${T('After you confirm, the answers are saved for your agent. You can still change them later.')}</p><div class="ap-btns"><button type="button" class="ap-confirm">${T('Confirm and submit')}</button><button type="button" data-close>${T('Keep editing')}</button></div>`, {
        onOpen: dlg => { dlg.dataset.approval = '1'; $('.ap-confirm', dlg).addEventListener('click', async () => {
          if (submitting) return;
          submitting = true;
          const button = $('.ap-confirm', dlg); button.textContent = T('Submitting…'); dlg.setAttribute('aria-busy', 'true');
          $$('button', dlg).forEach(b => b.disabled = true);
          try {
            const r = await post('/api/approval', { id: apForm.dataset.id, v: Number(apForm.dataset.v), answers: ans, requestId });
            data.submission = r.submission; data.summary = r.summary;
            try { localStorage.removeItem(draftKey); } catch {}
            setDirty('approval', false); dlg.close(); lock(true); showState('submitted'); toast(T('Submitted'));
          } catch (e) {
            // 409：这张单子已经在对话里定了（或被取代、过期），刷新看结局
            if (e.status === 409) { dlg.close(); toast(T('This form is closed. Your draft is kept.')); }
            else if (e.status === 422) { dlg.close(); markMissing(qs.filter(q => e.body?.missing?.includes(q.dataset.q))); toast(T('Check the highlighted answers.')); }
            else toast(T('That did not work. Try again in a moment.'));
          } finally {
            submitting = false; dlg.removeAttribute('aria-busy'); button.textContent = T('Confirm and submit');
            $$('button', dlg).forEach(b => b.disabled = false); syncApproval();
          }
        }); },
      });
    });
  }

  // ---------- 待办：自己做完一件就勾掉，进度存进 mydash ----------
  const tdBar = $('.td-bar');
  if (tdBar) {
    const state = JSON.parse($('#td-data')?.textContent || '{}');
    const boxes = $$('.sheet .todo-item').map(li => ({ li, k: li.dataset.k, input: $(':scope > .todo-box input', li) })).filter(x => x.input);
    // 做完的默认收起来（按设备记住），没做完的排在眼前；刚勾掉的先留着，免得一点就不见了
    let hideDone = store.get('mydash.td.hide') !== 'show';
    const hideBtn = $('.td-hide', tdBar);
    const sync = () => {
      const total = boxes.length, done = boxes.filter(x => x.input.checked).length;
      for (const b of boxes) b.li.classList.toggle('done', b.input.checked);
      for (const b of boxes) b.li.classList.toggle('has-open', b.input.checked && $$('.todo-item', b.li).some(x => !x.classList.contains('done')));
      $('.sheet')?.classList.toggle('hide-done', hideDone && done > 0 && done < total);
      if (hideBtn) { hideBtn.hidden = !done || done === total; hideBtn.textContent = hideDone ? T('Show the {n} done|Show the {n} done', { n: done }) : T('Hide the done ones'); }
      tdBar.classList.toggle('all', total > 0 && done === total);
      $('.td-txt', tdBar).textContent = done === total ? T('All done') : T('{done} of {total} done', { done, total });
      $('.td-track i', tdBar).style.width = (total ? Math.round(done / total * 100) : 0) + '%';
      $('.td-track', tdBar).setAttribute('aria-valuenow', done);
      return done === total;
    };
    for (const b of boxes) if (b.k in state) b.input.checked = Boolean(state[b.k]);
    sync();
    hideBtn?.addEventListener('click', () => { hideDone = !hideDone; store.set('mydash.td.hide', hideDone ? 'hide' : 'show'); for (const b of boxes) b.li.classList.remove('keep'); sync(); });
    // 别处改了勾选（自动检测、另一台设备、agent 替你勾的）：拉一次最新状态
    document.addEventListener('mydash-response', async e => {
      if (e.detail?.id !== tdBar.dataset.id) return;
      try {
        const j = await (await fetch(`/api/todos?id=${encodeURIComponent(tdBar.dataset.id)}`)).json();
        if (j.v !== Number(tdBar.dataset.v)) return;
        const before = boxes.filter(b => b.input.checked).length;
        for (const b of boxes) if (b.k in j.done) b.input.checked = j.done[b.k];
        if (sync() && boxes.filter(b => b.input.checked).length > before) toast(T('All done'));
      } catch {}
    });
    for (const b of boxes) b.input.addEventListener('change', async () => {
      b.li.classList.add('keep');
      const on = b.input.checked; const all = sync();
      try {
        await post('/api/todo', { id: tdBar.dataset.id, v: Number(tdBar.dataset.v), key: b.k, done: on });
        if (on && all) toast(T('All done'));
      } catch { b.input.checked = !on; sync(); toast(T('That did not work. Try again in a moment.')); }
    });
  }

  // ---------- 终端里的提问：在这里答，答完终端那边接着跑 ----------
  // 表单逻辑在 static/prompt-form.js（首页和 /needs 的原地表单也用它）；这一页答完、别处答了，就整页刷新
  const prData = (() => { try { return JSON.parse($('#pr-data')?.textContent || 'null'); } catch { return null; } })();
  if (prData) window.mountPromptForm?.($('#main'), prData, { onSettled: () => location.reload() });
  // 手机上打字时，提问页底部的按钮条贴着键盘：iPhone 弹出键盘时可见区域变矮、布局视口不变，
  // 按 visualViewport 算出键盘高度写进 --fp-kb（pages.css 用它；做法和 article-sessions.js 的问 Agent 面板一样）
  const prActs = $('.pr-page .pr-acts');
  if (prActs && window.visualViewport) {
    const fitKeyboard = () => {
      const vv = window.visualViewport, keyboard = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      prActs.style.setProperty('--fp-kb', keyboard + 'px');
      prActs.classList.toggle('kb-open', keyboard > 80);
    };
    visualViewport.addEventListener('resize', fitKeyboard);
    visualViewport.addEventListener('scroll', fitKeyboard);
    fitKeyboard();
  }

  // ---------- 新版本：顶栏的「更新」按钮 → 确认 → 进度条 → 结果，点「确定」刷新 ----------
  // 更新进程把走到哪一步记在 running.stage；服务重启那一会儿问不通，算「正在重启」
  const UPD_STAGES = {
    queued: [3, 10, T('Starting…')], fetch: [10, 24, T('Downloading the new version…')], switch: [24, 38, T('Switching to the new version…')],
    deps: [38, 62, T('Installing dependencies…')], install: [62, 80, T('Installing and restarting FolioPier AI…')], restart: [80, 90, T('FolioPier AI is restarting…')],
    check: [90, 97, T('Checking that it works…')], rollback: [70, 95, T('That did not work. Going back to the old version…')],
  };
  const updApi = async (action) => {
    const r = await fetch('/api/update', action ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify({ action }) } : { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  let updDlg = null, updTracking = false, updSince = '', updPct = 0, updStage = 'queued', updTo = '';
  function updDialog(html) {
    if (updDlg?.open) { $('.ad-body', updDlg).innerHTML = html; for (const b of $$('[data-close]', updDlg)) b.addEventListener('click', () => updDlg.close()); }
    else { updDlg = modal(html); updDlg.classList.add('upd-dialog'); }
    return updDlg;
  }
  // 更新按钮有两处：图标栏底部的小点（电脑）和手机顶栏里的按钮，同一个状态
  function updTop(running) {
    for (const b of $$('.upd-top')) { b.classList.toggle('running', running); $('span', b).textContent = running ? T('Updating…') : T('Update'); }
  }
  function updPaint() {
    if (!updDlg?.open) return;
    const bar = $('.upd-prog', updDlg); if (!bar) return;
    bar.setAttribute('aria-valuenow', String(Math.round(updPct))); $('i', bar).style.width = updPct.toFixed(1) + '%';
    $('.upd-stage', updDlg).textContent = UPD_STAGES[updStage][2];
  }
  function updProgress() {
    updDialog(`<div class="upd-dlg"><h3>${escH(T('Updating to {v}', { v: updTo }))}</h3>
      <div class="upd-prog" role="progressbar" aria-label="${escH(T('Update progress'))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div>
      <p class="upd-stage" aria-live="polite"></p><p class="upd-hint">${escH(T('You can close this; the update carries on and this window comes back when it is done.'))}</p>
      <div class="upd-dlg-acts"><button type="button" class="upd-btn quiet" data-close>${escH(T('Hide'))}</button></div></div>`);
    updPaint();
  }
  function updResult(last) {
    const ok = Boolean(last?.ok);
    const notes = ok ? last.human || [] : [last?.error || T('The update stopped without a result. See ~/.mydash/logs/update.log.')];
    const dlg = updDialog(`<div class="upd-dlg ${ok ? 'upd-ok' : 'upd-bad'}" role="status"><h3>${escH(ok ? T('FolioPier AI was updated to {v}.', { v: last.to }) : T('FolioPier AI could not update to {v}.', { v: last?.to || updTo || '?' }))}</h3>
      ${ok ? '<div class="upd-prog done" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100"><i style="width:100%"></i></div>' : ''}
      ${notes.length ? `<ul class="upd-notes">${notes.map(n => `<li>${escH(n)}</li>`).join('')}</ul>` : ''}
      ${ok && last.url ? `<a class="upd-link" href="${escH(last.url)}" target="_blank" rel="noopener">${escH(T('What’s new'))}</a>` : ''}
      <p class="upd-hint">${escH(T('Press OK to reload the page.'))}</p>
      <div class="upd-dlg-acts"><button type="button" class="upd-btn" data-upd-ok>${escH(T('OK@@reload'))}</button></div></div>`);
    // 不管怎么关掉，都记成看过并刷新，换上新版本的页面
    const done = async () => { try { await updApi('seen'); } catch {} location.reload(); };
    $('[data-upd-ok]', dlg).addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', done, { once: true });
  }
  async function updTrack() {
    updTop(true);
    if (updTracking) return; updTracking = true;
    let down = false, idle = 0;
    for (;;) {
      let s = null;
      try { s = await updApi(); } catch { down = true; }
      if (s) {
        if (s.latest?.version) updTo = s.latest.version;
        if (s.running) { idle = 0; const st = s.running.stage || 'queued'; updStage = st === 'install' && down ? 'check' : UPD_STAGES[st] ? st : 'queued'; }
        else if (s.last && s.last.at !== updSince) { updTracking = false; updResult(s.last); return; }
        else if (++idle >= 3) { updTracking = false; updResult(null); return; }
      } else if (updStage !== 'rollback') updStage = 'restart';
      const [a, b] = UPD_STAGES[updStage];
      updPct = Math.max(updPct, a); updPct += (b - updPct) * 0.12;
      updPaint();
      await new Promise(r => setTimeout(r, 1500));
    }
  }
  async function updOpen() {
    if (updDlg?.open) return;
    let s; try { s = await updApi(); } catch { toast(T('That did not work. Try again in a moment.')); return; }
    if (s.latest?.version) updTo = s.latest.version;
    if (s.running) { if (!updTracking) updSince = s.last?.at || ''; updProgress(); updTrack(); return; }
    if (!s.available) { toast(T('FolioPier AI is up to date ({v}).', { v: s.current })); updTop(false); return; }
    const news = s.latest.url ? `<a class="upd-link" href="${escH(s.latest.url)}" target="_blank" rel="noopener">${escH(T('What’s new in {v}', { v: s.latest.version }))}</a>` : '';
    const body = s.canUpdate
      ? `<p>${escH(T('You have {cur}. Updating takes a minute or two and FolioPier AI restarts by itself. If the new version does not start, it goes back to {cur}.', { cur: s.current }))}</p>${news}
        <div class="upd-dlg-acts"><button type="button" class="upd-btn quiet" data-close>${escH(T('Not now'))}</button><button type="button" class="upd-btn" data-upd-go>${escH(T('Update'))}</button></div>`
      : `<p>${escH(T('This copy cannot update itself from the page. On the computer running FolioPier AI, run:'))}</p><pre class="upd-cmd"><code>foliopier update</code></pre>${news}
        <div class="upd-dlg-acts"><button type="button" class="upd-btn quiet" data-close>${escH(T('Close'))}</button></div>`;
    const dlg = updDialog(`<div class="upd-dlg"><h3>${escH(T('Update FolioPier AI to {v}?', { v: s.latest.version }))}</h3>${body}</div>`);
    $('[data-upd-go]', dlg)?.addEventListener('click', async e => {
      const go = e.currentTarget; go.disabled = true;
      updSince = s.last?.at || '';
      try { await updApi('start'); } catch { go.disabled = false; toast(T('That did not work. Try again in a moment.')); return; }
      updPct = 0; updStage = 'queued'; updProgress(); updTrack();
    });
  }
  // 按钮在顶栏、设置页和首页那条里；首页列表实时刷新会换掉那条，所以点击挂在 document 上
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-upd]'); if (!b || b.disabled) return;
    const act = b.dataset.upd;
    if (act === 'open') { updOpen(); return; }
    b.disabled = true;
    try {
      await updApi(act);
      if (act === 'seen') { $('#upd-bar')?.remove(); return; }
      if (act === 'check') location.reload();
    } catch { toast(T('That did not work. Try again in a moment.')); b.disabled = false; }
  });
  // 打开页面时正在更新（夜里自动装、别的设备点的）：后台跟着，装完弹出结果
  if ($('.upd-top.running')) updApi().then(s => { updSince = s.last?.at || ''; if (s.latest?.version) updTo = s.latest.version; if (s.running) updTrack(); }).catch(() => {});

  // ---------- 首页「等你处理」里的两件：允许 Codex 的钩子；开机就启动（弹 macOS 的密码框）----------
  const setupApi = async (action) => {
    const r = await fetch('/api/setup', action ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify({ action }) } : { cache: 'no-store' });
    const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error('HTTP ' + r.status); e.body = j; throw e; }
    return j;
  };
  const setupDialog = (title, text, go) => {
    const dlg = modal(`<div class="upd-dlg"><h3>${escH(title)}</h3>${text.map(p => `<p>${escH(p)}</p>`).join('')}
      <div class="upd-dlg-acts"><button type="button" class="upd-btn quiet" data-close>${escH(T('Not now'))}</button><button type="button" class="upd-btn" data-setup-go>${escH(go)}</button></div></div>`);
    dlg.setAttribute('aria-label', title);
    return dlg;
  };
  function bootResult(dlg, boot) {
    const last = boot.last; const ok = !boot.pending;
    const unavailable = last?.code === 'interaction-unavailable' || /-60007\b/.test(last?.error || '');
    const msg = ok ? T('FolioPier AI now starts at boot, before anyone logs in.') : last?.canceled ? T('Cancelled. Nothing was changed.')
      : unavailable ? T('macOS could not open its authorization prompt. Sign in or unlock this Mac, or run the local command below.')
      : last?.code === 'timeout' ? T('The authorization request timed out. Try again on this Mac.')
      : T('That did not work: {err}', { err: last?.error || '?' });
    $('.ad-body', dlg).innerHTML = `<div class="upd-dlg ${ok ? 'upd-ok' : 'upd-bad'}"><h3>${escH(msg)}</h3>${ok || last?.canceled ? '' : `<p>${escH(T('You can also run this once on the Mac:'))}</p><pre class="upd-cmd"><code>sudo ~/.local/bin/mydash service boot</code></pre>`}
      <div class="upd-dlg-acts"><button type="button" class="upd-btn" data-close>${escH(T('OK@@reload'))}</button></div></div>`;
    $('[data-close]', dlg).addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => location.reload(), { once: true });
  }
  async function bootWait(dlg) {
    // 换成开机启动时服务会重启一下，问不通就接着等
    for (let i = 0; i < 200; i++) {
      await new Promise(r => setTimeout(r, 2000));
      let s; try { s = await setupApi(); } catch { continue; }
      if (s.boot.running) continue;
      bootResult(dlg, s.boot);
      return;
    }
    bootResult(dlg, { pending: true, last: { code: 'timeout' } });
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-setup]'); if (!b || b.disabled) return;
    const act = b.dataset.setup;
    const dlg = act === 'codex-trust'
      ? setupDialog(T('Allow the FolioPier AI hooks in Codex?'), [T('They let Codex send its choice questions and command approvals to FolioPier AI as well, and note when it is busy. New Codex sessions use them; when FolioPier AI updates them later, your permission carries over.')], T('Allow'))
      : setupDialog(T('Start FolioPier AI at boot?'), [T('This needs an administrator. When you continue, macOS shows its password prompt on this Mac’s screen; type your login password there. FolioPier AI never sees it.'), T('Not at the Mac? Use Screen Sharing, or tap this again when you are back.')], T('Continue'));
    $('[data-setup-go]', dlg).addEventListener('click', async ev => {
      const go = ev.currentTarget; go.disabled = true;
      try { await setupApi(act); }
      catch (e) {
        if (act === 'boot' && e.body?.status?.boot?.pending === false) {
          bootResult(dlg, e.body.status.boot);
        } else if (act === 'boot' && e.body?.error === 'interaction-unavailable') {
          bootResult(dlg, { pending: true, last: { code: 'interaction-unavailable' } });
        } else { go.disabled = false; toast(T('That did not work. Try again in a moment.')); }
        return;
      }
      if (act === 'codex-trust') {
        dlg.close();
        toast(T('Allowed. New Codex sessions use FolioPier AI.'));
        document.dispatchEvent(new Event('mydash-setup-change'));
        refreshList().catch(() => {});
        return;
      }
      $('.ad-body', dlg).innerHTML = `<div class="upd-dlg"><h3>${escH(T('Type your password on the Mac'))}</h3><div class="upd-prog" role="progressbar" aria-label="${escH(T('Waiting'))}"><i style="width:100%"></i></div><p>${escH(T('A macOS password prompt is open on this Mac’s screen. FolioPier AI restarts once it is done.'))}</p></div>`;
      dlg.setAttribute('aria-busy', 'true');
      bootWait(dlg).finally(() => dlg.removeAttribute('aria-busy'));
    });
  });

  const officeCheck = $('[data-office-check]');
  officeCheck?.addEventListener('click', async () => {
    const status = $('[data-office-status]');
    officeCheck.disabled = true;
    status.textContent = T('Checking…');
    try {
      const response = await fetch('/api/office-preview', { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const j = await response.json();
      const lines = [
        !j.enabled ? T('Office previews are disabled on this computer.') : j.available ? T('LibreOffice is available.') : T('LibreOffice is missing. Install it to generate Office previews.'),
        j.fonts === 'found' ? T('Chinese fonts detected.') : j.fonts === 'missing' ? T('Chinese fonts are missing. Install a Chinese font such as Noto Sans CJK.') : T('Chinese fonts could not be checked automatically.'),
        j.images ? T('Page image rendering is available.') : T('PDF previews use the browser renderer.'),
      ];
      status.replaceChildren(...lines.map(line => Object.assign(document.createElement('p'), { textContent: line })));
    } catch { status.textContent = T('Could not check the preview setup.'); }
    finally { officeCheck.disabled = false; }
  });

  const officePreview = $('[data-office-preview]');
  // 「重新生成版式预览」在「⋯」里，结果和提示仍写在标题下的 [data-office-preview]
  const regenerate = officePreview && $('[data-office-regenerate]');
  regenerate?.addEventListener('click', async () => {
    const status = $('[data-office-result]', officePreview);
    const reopen = $('[data-office-reopen]', officePreview);
    regenerate.disabled = true;
    reopen.hidden = true;
    status.textContent = T('Regenerating preview…');
    try {
      const j = await post('/api/office-preview', JSON.parse(officePreview.dataset.officePreview));
      status.textContent = [T('Preview regenerated.'), ...j.notes].join(' ');
      reopen.hidden = false;
    } catch (error) { status.textContent = error.body?.error || T('Could not regenerate the preview.'); }
    finally { regenerate.disabled = false; }
  });

  // ---------- First-run setup ----------
  const setupDismissKey = 'mydash.onboarding.dismissed';
  function updateSetupEntry() {
    const entry = $('#finish-setup');
    if (entry) entry.hidden = store.get(setupDismissKey) === '1';
  }
  if ($('#finish-setup')) {
    updateSetupEntry();
    const getSetup = async (query = '') => {
      const response = await fetch('/api/onboarding' + query, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    };
    const failure = () => T('That did not work. Try again in a moment.');
    const openSetup = () => {
      if ($('dialog.onboarding-dialog[open]')) return;
      const dlg = modal(`<h2 id="onboarding-title">${escH(T('Finish setup'))}</h2>
        <section class="onboard-step"><h3>${escH(T('Connect your agents'))}</h3>
          <div data-onboard-agents></div><div data-onboard-preview hidden></div>
          <p data-onboard-agent-status role="status"></p>
          <button type="button" class="fp-btn fp-btn--text" data-onboard-refresh>${escH(T('Check setup again'))}</button>
        </section>
        <section class="onboard-step"><h3>${escH(T('Phone reminders'))}</h3>
          <div data-onboard-notify></div><p data-onboard-notify-status role="status"></p>
          <a href="/settings#set-push">${escH(T('Set up phone reminders'))}</a>
        </section>
        <section class="onboard-step"><h3>${escH(T('Get help with setup'))}</h3>
          <button type="button" class="fp-btn" data-onboard-help>${escH(T('Let my agent help'))}</button>
          <div data-onboard-help-panel hidden></div><p data-onboard-help-error role="status"></p>
        </section>
        <div class="onboard-actions"><button type="button" class="fp-btn" data-close>${escH(T('Close'))}</button></div>`);
      dlg.classList.add('onboarding-dialog');
      dlg.setAttribute('aria-labelledby', 'onboarding-title');
      const agents = $('[data-onboard-agents]', dlg), preview = $('[data-onboard-preview]', dlg);
      const agentStatus = $('[data-onboard-agent-status]', dlg), notify = $('[data-onboard-notify]', dlg);
      const notifyStatus = $('[data-onboard-notify-status]', dlg), help = $('[data-onboard-help-panel]', dlg);
      let destinations = [], plan, testTarget, changingAgent = false;
      const draw = state => {
        agents.innerHTML = state.agents.map(agent => `<div class="onboard-agent" data-onboard-agent="${escH(agent.id)}">
          <div><strong>${escH(agent.name)}</strong><p><span>${escH(!agent.present ? T('Agent not found on this computer.') : agent.integrated ? T('Integrated') : T('Integration incomplete'))}</span>
          ${agent.integrated ? ` · <span>${escH(agent.hooks === 'off' ? T('Hooks are off') : agent.id === 'codex' && state.codexTrust ? T('Hooks need authorization') : agent.id === 'codex' ? T('Hooks trusted') : T('Hooks installed'))}</span>` : ''}</p></div>
          ${agent.present && (!agent.integrated || agent.hooks === 'off') ? `<button class="fp-btn" type="button" data-onboard-integrate="${escH(agent.id)}">${escH(T('Preview setup'))}</button>` : ''}
          ${agent.id === 'codex' && state.codexTrust ? `<button class="fp-btn" type="button" data-setup="codex-trust" data-onboard-trust>${escH(T('Allow hooks'))}</button>` : ''}
        </div>`).join('');
        if (state.agents.some(agent => !agent.present)) {
          const hint = document.createElement('p');
          hint.className = 'set-hint';
          hint.textContent = T('Open this agent on the hosting computer, then check again.');
          agents.append(hint);
        }
        destinations = state.channels;
        notify.innerHTML = destinations.length ? `<label>${escH(T('Notification destination'))}
          <select class="fp-input" data-onboard-target>${destinations.map((item, index) => `<option value="${index}">${escH(item.label)}</option>`).join('')}</select></label>
          <div class="onboard-actions"><button type="button" class="fp-btn" data-onboard-test>${escH(T('Send a test'))}</button>
          <button type="button" class="fp-btn" data-onboard-receive hidden>${escH(T('I received it'))}</button></div>`
          : `<p>${escH(T('Phone reminders are not configured.'))}</p>`;
        testTarget = null;
        notifyStatus.textContent = '';
      };
      const load = async () => {
        const refresh = $('[data-onboard-refresh]', dlg);
        refresh.disabled = true;
        agentStatus.textContent = T('Checking setup…');
        try { draw(await getSetup()); agentStatus.textContent = ''; }
        catch { agentStatus.textContent = failure(); }
        finally { refresh.disabled = false; }
      };
      const changed = () => { if (dlg.open) load(); };
      document.addEventListener('mydash-setup-change', changed);
      dlg.addEventListener('close', () => document.removeEventListener('mydash-setup-change', changed), { once: true });

      async function showPlan(agent) {
        preview.hidden = true;
        plan = null;
        const result = await post('/api/onboarding', { action: 'preview', agent });
        plan = result;
        preview.innerHTML = `<h4>${escH(T('Review the changes'))}</h4><ul>${result.changes.map(change =>
          `<li><code>${escH(change.file)}</code>${change.detail ? `<span>${escH(change.detail)}</span>` : ''}</li>`
        ).join('')}</ul>
          <div class="onboard-actions"><button type="button" class="fp-btn fp-btn--primary" data-onboard-apply>${escH(T('Apply changes'))}</button>
          <button type="button" class="fp-btn fp-btn--text" data-onboard-cancel>${escH(T('Cancel'))}</button></div>`;
        preview.hidden = false;
        $('[data-onboard-apply]', preview).focus();
      }
      const target = () => destinations[Number($('[data-onboard-target]', dlg)?.value)];
      notify.addEventListener('change', () => {
        testTarget = null;
        $('[data-onboard-receive]', dlg).hidden = true;
        notifyStatus.textContent = '';
      });
      async function testReminder() {
        const item = target();
        if (!item) return;
        const select = $('[data-onboard-target]', dlg), confirm = $('[data-onboard-receive]', dlg);
        select.disabled = true;
        confirm.hidden = true;
        testTarget = null;
        notifyStatus.textContent = '';
        try {
          const result = await post('/api/notify-test', item.type ? { type: item.type } : { id: item.id });
          if (!result.ok) throw new Error(result.error || failure());
          if (target() !== item) return;
          testTarget = item;
          notifyStatus.textContent = T('Test sent. Check your phone.');
          confirm.hidden = false;
        } catch (error) {
          notifyStatus.textContent = error.body?.error || (error.message.startsWith('HTTP ') ? failure() : error.message) || failure();
        } finally { select.disabled = false; }
      }

      let setupMessage = '', verified;
      const sent = new Map();
      const helpStatus = text => { $('[data-onboard-help-status]', help).textContent = text; };
      async function loadHelp() {
        const data = await getSetup('?help=1');
        setupMessage = data.message;
        verified = null;
        help.innerHTML = `<p class="set-hint">${escH(!data.send || !data.enabled ? T('Enable session viewing and sending to choose an original conversation.') : !data.sessions.length ? T('Open a conversation in your agent and send a message there, then check again.') : T('Choose the original conversation that should receive this request.'))}</p>
          <a href="/settings#terminal-sessions">${escH(T('Open session settings'))}</a>
          ${data.sessions.length ? `<label>${escH(T('Original session'))}
            <select class="fp-input" data-onboard-session><option value="">${escH(T('Choose a session'))}</option>${data.sessions.map(s => `<option value="${escH(s.id)}">${escH(s.project)} · ${s.agent === 'codex' ? 'Codex' : 'Claude Code'} · ${escH(s.title)} · ${escH(s.id.slice(0, 8))}</option>`).join('')}</select></label>
            <div class="onboard-actions"><button class="fp-btn fp-btn--text" type="button" data-onboard-check-session hidden>${escH(T('Check connection again'))}</button><a data-onboard-session-link hidden>${escH(T('Open original session'))}</a></div>` : ''}
          <label>${escH(T('Setup request'))}<textarea class="fp-input" rows="5" readonly data-onboard-message>${escH(setupMessage)}</textarea></label>
          <div class="onboard-actions"><button class="fp-btn" type="button" data-onboard-copy>${escH(T('Copy setup request'))}</button>
          <button class="fp-btn" type="button" data-onboard-send disabled>${escH(T('Send setup request'))}</button></div>
          <p data-onboard-help-status role="status"></p>`;
        help.hidden = false;
        $('[data-onboard-session]', help)?.addEventListener('change', () => checkSession());
      }
      async function checkSession() {
        const select = $('[data-onboard-session]', help), id = select.value;
        const send = $('[data-onboard-send]', help), check = $('[data-onboard-check-session]', help), link = $('[data-onboard-session-link]', help);
        verified = null;
        send.disabled = true;
        check.hidden = link.hidden = !id;
        if (!id) { helpStatus(''); return; }
        link.href = '/sessions/' + encodeURIComponent(id);
        if (sent.has(id)) { helpStatus(sent.get(id)); return; }
        const assistance = $('[data-onboard-help]', dlg);
        select.disabled = check.disabled = true;
        assistance.disabled = true;
        helpStatus(T('Checking the original session…'));
        try {
          const { session } = await getSetup('?session=' + encodeURIComponent(id));
          if (session?.id === id && session.canSend) {
            verified = id;
            send.disabled = false;
            helpStatus(T('Ready to send to this session.'));
          } else {
            helpStatus(T('This session is read-only. Check its connection in the original session.'));
          }
        } catch (error) { helpStatus(error.message || failure()); }
        finally { select.disabled = check.disabled = assistance.disabled = false; }
      }
      async function sendHelp() {
        const select = $('[data-onboard-session]', help);
        const check = $('[data-onboard-check-session]', help);
        const id = select?.value;
        if (!id || id !== verified) return;
        const key = 'mydash.onboarding.help.' + id;
        const prior = drafts.get(key);
        const nonce = prior?.text === setupMessage ? prior.nonce
          : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        drafts.set(key, { text: setupMessage, nonce });
        const assistance = $('[data-onboard-help]', dlg);
        select.disabled = check.disabled = true;
        assistance.disabled = true;
        try {
          const result = await post('/api/sessions/send', { id, text: setupMessage, nonce });
          verified = null;
          drafts.set(key, null);
          const receipt = result.delivery?.label || T('Setup request sent. Follow it in the original session.');
          sent.set(id, receipt);
          helpStatus(receipt);
        } catch (error) { helpStatus(error.body?.error || T('Check the original session before trying to send again.')); }
        finally { select.disabled = check.disabled = assistance.disabled = false; }
      }
      dlg.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button || button.disabled || button.hasAttribute('data-setup')) return;
        const has = name => button.hasAttribute('data-onboard-' + name);
        const agentAction = ['refresh', 'integrate', 'cancel', 'apply'].some(has);
        if (agentAction && changingAgent) return;
        if (agentAction) changingAgent = true;
        button.disabled = true;
        try {
          if (has('refresh')) await load();
          else if (has('integrate')) await showPlan(button.dataset.onboardIntegrate);
          else if (has('cancel')) { preview.hidden = true; plan = null; }
          else if (has('apply') && plan) {
            const result = await post('/api/onboarding', { action: 'apply', agent: plan.agent, revision: plan.revision });
            plan = null;
            preview.hidden = true;
            draw(result.status);
            agentStatus.textContent = T('Open a new session in this agent to use the new settings.');
            refreshList().catch(() => {});
          } else if (has('test')) await testReminder();
          else if (has('receive') && target() === testTarget) {
            button.hidden = true;
            notifyStatus.textContent = T('Receipt confirmed');
          } else if (has('help')) {
            const error = $('[data-onboard-help-error]', dlg);
            error.textContent = '';
            try { await loadHelp(); } catch { error.textContent = failure(); }
          }
          else if (has('check-session')) await checkSession();
          else if (has('copy')) {
            try { await navigator.clipboard.writeText(setupMessage); helpStatus(T('Copied. Paste it to your agent.')); }
            catch { $('[data-onboard-message]', help).select(); helpStatus(T('Copy the selected text to your agent.')); }
          } else if (has('send')) await sendHelp();
        } catch (error) {
          if (error.body?.status) draw(error.body.status);
          if (has('apply')) { plan = null; preview.hidden = true; }
          agentStatus.textContent = error.body?.error || failure();
        } finally {
          if (agentAction) changingAgent = false;
          button.disabled = has('send') && !verified;
        }
      });
      load();
    };
    document.addEventListener('click', event => {
      if (event.target.closest('#finish-setup [data-onboard-open]')) openSetup();
      if (event.target.closest('#finish-setup [data-onboard-dismiss]')) {
        store.set(setupDismissKey, '1');
        updateSetupEntry();
      }
    });
    const openFromSettings = () => {
      if (location.hash !== '#finish-setup') return;
      history.replaceState(null, '', location.pathname + location.search);
      openSetup();
    };
    openFromSettings();
    window.addEventListener('hashchange', openFromSettings);
  }

  // ---------- 设置页：改了就自动保存；推送渠道可以加好几个，每个单独开关、试发、改、删 ----------
  const setForm = $('#set-form');
  if (setForm) {
    const panels = $$('[data-settings-panel]', setForm);
    const category = $('#settings-category');
    const links = $$('[data-settings-category]');
    const push = $('#set-push');
    if (store.get('mydash.set.push') === 'closed') push.open = false;
    push.addEventListener('toggle', () => store.set('mydash.set.push', push.open ? 'open' : 'closed'));
    let settingsLocation;
    function showSettings() {
      if (settingsLocation === location.href) return;
      const initial = !settingsLocation;
      settingsLocation = location.href;
      const url = new URL(settingsLocation);
      let target;
      try { target = document.getElementById(decodeURIComponent(url.hash.slice(1))); } catch { /* Invalid fragment. */ }
      const targetPanel = target?.closest('[data-settings-panel]');
      const requested = url.searchParams.get('section');
      const selected = targetPanel?.dataset.settingsPanel || (panels.some(panel => panel.dataset.settingsPanel === requested) ? requested : 'general');
      for (const panel of panels) panel.hidden = panel.dataset.settingsPanel !== selected;
      for (const link of links) {
        if (link.dataset.settingsCategory === selected) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
      category.value = selected;
      if (targetPanel) {
        for (let node = target; node !== targetPanel; node = node.parentElement) {
          if (node.tagName === 'DETAILS') node.open = true;
        }
        requestAnimationFrame(() => {
          if (targetPanel.hidden || settingsLocation !== url.href) return;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'start' });
        });
      } else if (!initial) window.scrollTo(0, 0);
    }
    function navigateSettings(section, hash = '') {
      const url = new URL(location.href);
      url.searchParams.set('section', section);
      url.hash = hash;
      if (url.href !== location.href) history.pushState(null, '', url);
      showSettings();
    }
    for (const link of $$('[data-settings-link]')) link.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const url = new URL(link.href);
      navigateSettings(url.searchParams.get('section'), url.hash);
    });
    category.addEventListener('change', () => navigateSettings(category.value));
    window.addEventListener('popstate', showSettings);
    window.addEventListener('hashchange', showSettings);
    showSettings();

    const q = n => setForm.querySelector(`[name="${n}"]`);
    const send = async (url, data, signal) => {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify(data), signal });
      return { ...(await r.json().catch(() => ({}))), status: r.status, httpOk: r.ok };
    };
    const oops = () => toast(T('That did not work. Try again in a moment.'));
    // 这台设备：语言（cookie，刷新页面）、外观
    const themeSel = q('theme');
    if (themeSel) { themeSel.value = root.dataset.themeMode || 'auto'; themeSel.addEventListener('change', () => { window.mydashSetThemeMode?.(themeSel.value); toast(T('Saved')); }); }
    q('lang')?.addEventListener('change', e => window.mydashSetLang?.(e.target.value));
    // 其余选项：改了就存
    const syncDaily = () => { q('daily').disabled = !q('dailyOn').checked; };
    const syncSessions = () => {
      if (!q('sessionsOn')) return;
      q('sessionsSend').disabled = !q('sessionsOn').checked;
      if (!q('sessionsOn').checked) q('sessionsSend').checked = false;
      const link = setForm.querySelector('[data-session-open]'); if (link) link.hidden = !q('sessionsOn').checked;
    };
    const promptKeys = {
      promptsOn: 'enabled', promptsChat: 'chat', promptsMode: 'mode', promptsCodex: 'codexMode',
      promptsPush: 'pushDelay', promptsCliDelay: 'cliDelay', promptsCliBrowser: 'cliOpenBrowser',
    };
    function settingsPatch(el) {
      const { name } = el;
      const value = el.type === 'checkbox' ? el.checked
        : ['autoArchiveDays', 'promptsPush', 'promptsCliDelay', 'shareHours', 'keepVersions'].includes(name) ? Number(el.value) : el.value;
      if (name === 'daily' || name === 'dailyOn') return { daily: q('dailyOn').checked ? q('daily').value : '' };
      if (name === 'sessionsOn') return { terminalSessions: { enabled: value } };
      if (name === 'sessionsSend') return { terminalSessions: { send: value } };
      if (Object.hasOwn(promptKeys, name)) return { prompts: { [promptKeys[name]]: value } };
      return { [name]: value };
    }

    const saveErrors = new Map();
    const saveErrorList = $('[data-settings-save-errors]', setForm);
    const autoFields = $$('[data-auto]', setForm);
    const pendingKey = 'mydash.settings.pending';
    const pendingSaves = new Map();
    const saveKey = name => name === 'dailyOn' ? 'daily' : name;
    function enqueuePatch(name, patch) {
      const key = saveKey(name);
      if (key === 'sessionsOn') {
        if (patch.terminalSessions?.enabled === false) {
          pendingSaves.delete('sessionsSend');
          clearSaveError('sessionsSend');
        } else if (pendingSaves.get(key)?.patch.terminalSessions?.enabled === false) {
          // Retain the permission reset if the two toggles are restored as one edit.
          patch = { terminalSessions: { enabled: true, send: false } };
        }
      } else if (key === 'sessionsSend') {
        const viewing = pendingSaves.get('sessionsOn');
        if (viewing?.patch.terminalSessions?.enabled === true) viewing.patch = { terminalSessions: { enabled: true } };
      }
      const pending = { name, patch };
      pendingSaves.set(key, pending);
      return pending;
    }
    for (const pending of Object.values(drafts.get(pendingKey) || {})) {
      if (pending?.patch && autoFields.some(field => field.name === pending.name)) enqueuePatch(pending.name, pending.patch);
    }
    function rememberPendingSaves() {
      drafts.set(pendingKey, pendingSaves.size ? Object.fromEntries(pendingSaves) : null);
      setDirty(pendingKey, pendingSaves.size > 0);
    }
    function clearSaveError(key) {
      const error = saveErrors.get(key);
      if (!error) return;
      error.field.classList.remove('bad');
      error.notice.remove();
      saveErrors.delete(key);
    }
    function showSaveError(el, key, invalid, restored = false) {
      const field = invalid && key === 'daily' && q('dailyOn').checked ? q('daily') : el;
      const target = field.disabled ? q(key === 'daily' ? 'dailyOn' : 'sessionsOn') : field;
      const panel = target.closest('[data-settings-panel]');
      let error = saveErrors.get(key);
      if (!error) {
        const notice = $('#tpl-settings-save-error').content.firstElementChild.cloneNode(true);
        error = { notice };
        saveErrors.set(key, error);
        saveErrorList.append(notice);
      }
      error.field?.classList.remove('bad');
      error.field = target;
      target.classList.toggle('bad', invalid);
      const vars = { setting: target.getAttribute('aria-label') || target.labels[0]?.textContent.trim(), category: panel.getAttribute('aria-label') };
      $('p', error.notice).textContent = restored ? T('Unsaved change to “{setting}” in {category}.', vars)
        : invalid ? T('Check “{setting}” in {category}.', vars) : T('Could not save “{setting}” in {category}.', vars);
      $('[data-settings-error-open]', error.notice).onclick = () => {
        navigateSettings(panel.dataset.settingsPanel);
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
      };
      const retry = $('[data-settings-error-retry]', error.notice);
      retry.hidden = invalid;
      retry.onclick = async () => {
        const pending = pendingSaves.get(key);
        if (!pending) return;
        retry.disabled = true;
        try { await saveSetting(el, pending.patch); } finally { retry.disabled = false; }
      };
    }

    // 按操作顺序发送，每次只写当前改动。
    let saving = Promise.resolve();
    function saveSetting(el, patch = settingsPatch(el)) {
      const key = saveKey(el.name);
      const pending = enqueuePatch(el.name, patch);
      rememberPendingSaves();
      saving = saving.then(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          const j = await send('/api/settings', pending.patch, controller.signal);
          if (pendingSaves.get(key) !== pending) return;
          if (!j.httpOk || !j.ok) { showSaveError(el, key, j.status === 400 && Boolean(j.field)); return; }
          pendingSaves.delete(key);
          rememberPendingSaves();
          clearSaveError(key);
          if (j.timezone) $('[data-summary-timezone]', setForm).textContent = T('Time zone: {tz}', { tz: j.timezone });
          if (j.terminalSessions) {
            if (!pendingSaves.has('sessionsOn')) q('sessionsOn').checked = j.terminalSessions.enabled;
            if (!pendingSaves.has('sessionsSend')) q('sessionsSend').checked = j.terminalSessions.send;
            syncSessions();
            if (pending.patch.terminalSessions?.send === true && !j.terminalSessions.send) {
              toast(T('Terminal sessions are off. Turn them on before allowing messages.'));
              return;
            }
          }
          toast(T('Saved'));
        } catch {
          if (pendingSaves.get(key) === pending) showSaveError(el, key, false);
        } finally { clearTimeout(timer); }
      });
      return saving;
    }

    for (const [key, pending] of pendingSaves) {
      const el = q(pending.name);
      const { patch } = pending;
      if (key === 'daily') {
        q('dailyOn').checked = Boolean(patch.daily);
        if (patch.daily) q('daily').value = patch.daily;
      } else if (key === 'sessionsOn') {
        el.checked = patch.terminalSessions?.enabled;
        if (patch.terminalSessions?.send === false && !pendingSaves.has('sessionsSend')) q('sessionsSend').checked = false;
      } else if (key === 'sessionsSend') {
        el.checked = patch.terminalSessions?.send;
      } else {
        const value = patch.prompts?.[promptKeys[key]] ?? patch[key];
        if (el.type === 'checkbox') el.checked = Boolean(value);
        else el.value = value;
      }
    }
    syncDaily();
    syncSessions();
    $('[data-cli-first-settings]', setForm).hidden = q('promptsCodex').value !== 'cli-first';
    for (const [key, pending] of pendingSaves) showSaveError(q(pending.name), key, false, true);
    rememberPendingSaves();
    for (const el of autoFields) el.addEventListener('change', () => {
      if (el.name === 'daily' && !el.value) q('dailyOn').checked = false;
      if (el.name === 'dailyOn' && el.checked && !q('daily').value) q('daily').value = q('daily').defaultValue;
      if (el.name === 'dailyOn' || el.name === 'daily') syncDaily();
      if (el.name === 'sessionsOn') syncSessions();
      if (el.name === 'promptsCodex') $('[data-cli-first-settings]', setForm).hidden = el.value !== 'cli-first';
      saveSetting(el);
    });
    const cleanup = $('#set-version-cleanup');
    if (cleanup) {
      const { project, slug, keepVersions } = cleanup.elements;
      const previewButton = $('button[type="submit"]', cleanup);
      const apply = $('[data-prune-apply]', cleanup);
      const status = $('[data-prune-status]', cleanup);
      const result = $('[data-prune-result]', cleanup);
      const lists = $('[data-prune-lists]', cleanup);
      const reasons = { comment: T('Unresolved comment'), share: T('Internet share'), package: T('Delivery package') };
      let token = '';
      const invalidate = () => { token = ''; result.hidden = true; status.textContent = ''; };
      project.addEventListener('change', () => {
        slug.selectedIndex = 0;
        slug.disabled = !project.value;
        for (const option of slug.options) {
          if (option.dataset.project) option.hidden = option.disabled = option.dataset.project !== project.value;
        }
      });
      cleanup.addEventListener('change', invalidate);
      const list = (title, rows) => {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = `${title} (${rows.length})`;
        const ul = document.createElement('ul');
        for (const row of rows) {
          const li = document.createElement('li');
          li.textContent = `${row.title} · v${row.v}${row.reason ? ' · ' + reasons[row.reason] : ''}`;
          ul.append(li);
        }
        details.append(summary, ul);
        return details;
      };
      const loading = busy => {
        previewButton.disabled = apply.disabled = project.disabled = keepVersions.disabled = busy;
        slug.disabled = busy || !project.value;
      };
      const mb = bytes => (bytes / 1048576).toFixed(2);
      cleanup.addEventListener('submit', async event => {
        event.preventDefault();
        if (previewButton.disabled) return;
        invalidate();
        const choice = { action: 'preview', project: project.value, slug: slug.value, keep: Number(keepVersions.value) };
        loading(true);
        status.textContent = T('Checking…');
        try {
          const j = await post('/api/version-cleanup', choice);
          token = j.preview;
          status.textContent = j.versions
            ? T('{n} versions can be deleted. Estimated space freed is {mb} MB.', { n: j.versions, mb: mb(j.bytes) })
            : T('No versions can be deleted with this selection.');
          lists.replaceChildren();
          if (j.candidates.length) {
            const removing = list(T('Versions to delete'), j.candidates);
            removing.open = true;
            lists.append(removing);
          }
          if (j.protectedVersions.length) lists.append(list(T('Protected versions'), j.protectedVersions));
          result.hidden = !lists.children.length;
          apply.hidden = !j.versions;
        } catch (error) { status.textContent = error.body?.error || T('Could not preview cleanup.'); }
        finally { loading(false); }
      });
      apply.addEventListener('click', async () => {
        if (!token || apply.disabled) return;
        loading(true);
        status.textContent = T('Cleaning up versions…');
        try {
          const j = await post('/api/version-cleanup', { action: 'apply', preview: token });
          invalidate();
          status.textContent = [
            T('Removed {n} versions from history. Estimated space freed is {mb} MB.', { n: j.versions, mb: mb(j.bytes) }),
            j.skipped ? T('{n} versions were skipped. Preview again to see why.', { n: j.skipped }) : '',
            j.failed ? T('Some files could not be removed from disk.') : '',
          ].filter(Boolean).join(' ');
        } catch (error) { status.textContent = error.body?.error || T('Could not finish version cleanup. Preview the remaining versions before trying again.'); }
        finally { loading(false); }
      });
    }

    const projectRules = $('#set-notify-project');
    if (projectRules) {
      const { project, mode } = projectRules.elements;
      const save = $('button[type="submit"]', projectRules);
      const status = $('[role="status"]', projectRules);
      project.addEventListener('change', () => {
        mode.value = project.selectedOptions[0]?.dataset.mode || 'default';
        save.disabled = !project.value;
        status.textContent = '';
      });
      projectRules.addEventListener('submit', async event => {
        event.preventDefault();
        if (!project.value || save.disabled) return;
        const option = project.selectedOptions[0];
        const rule = { project: project.value, mode: mode.value };
        save.disabled = project.disabled = mode.disabled = true;
        status.textContent = T('Saving…');
        try {
          const result = await send('/api/settings', { notifyProject: rule });
          if (!result.ok) throw new Error();
          option.dataset.mode = rule.mode;
          status.textContent = T('Saved');
        } catch { status.textContent = T('Not saved. Try again.'); }
        finally { save.disabled = project.disabled = mode.disabled = false; }
      });
    }

    const addressForm = $('#set-network-address');
    if (addressForm) {
      const input = q('customNetworkUrl');
      const link = $('.settings-network', setForm);
      const edit = $('[data-network-edit]', setForm);
      const reset = $('[data-network-reset]', addressForm);
      const status = $('#network-address-status');
      const setStatus = message => { status.hidden = !message; status.textContent = message; };
      const clearInvalid = () => { input.classList.remove('bad'); input.removeAttribute('aria-invalid'); };
      const showEditor = open => {
        addressForm.hidden = !open;
        edit.setAttribute('aria-expanded', String(open));
        clearInvalid();
        setDirty('network-address', false);
        if (open) { input.value = link.textContent; input.focus(); }
        else edit.focus();
      };
      edit.addEventListener('click', () => {
        if (input.disabled) return;
        setStatus('');
        showEditor(addressForm.hidden);
      });
      $('[data-network-cancel]', addressForm).addEventListener('click', () => { setStatus(''); showEditor(false); });
      input.addEventListener('input', () => {
        clearInvalid();
        setStatus('');
        setDirty('network-address', input.value !== link.textContent);
      });
      addressForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (input.disabled) return;
        const customNetworkUrl = event.submitter === reset ? null : input.value.trim();
        for (const el of addressForm.elements) el.disabled = true;
        setStatus(T('Saving…'));
        let invalid = false;
        try {
          const result = await send('/api/settings', { customNetworkUrl });
          if (!result.httpOk) {
            invalid = result.field === input.name;
            setStatus(result.error || T('Not saved. Try again.'));
            return;
          }
          link.href = link.textContent = result.networkUrl + '/';
          reset.hidden = !result.customNetworkUrl;
          showEditor(false);
          setStatus(T('Saved'));
        } catch {
          setStatus(T('Not saved. Try again.'));
        } finally {
          for (const el of addressForm.elements) el.disabled = false;
          if (invalid) { input.classList.add('bad'); input.setAttribute('aria-invalid', 'true'); input.focus(); }
        }
      });
    }
    // Read cached HTTPS readiness without blocking the settings page or editing drafts.
    const httpsState = setForm.querySelector('[data-https-state]');
    let httpsLoading = false, httpsPoll;
    const httpsText = j => j.state === 'ready'
      ? T('HTTPS is ready. Automatic redirection follows your setting.')
      : j.state === 'unconfigured'
        ? T('HTTPS is not configured. HTTP remains available.')
        : j.state === 'invalid'
          ? T('The saved HTTPS address does not match this device. Automatic redirection is paused.')
          : j.state === 'checking'
            ? T('Checking HTTPS. HTTP remains available.')
            : j.reason === 'identity'
              ? T('HTTPS points to a different installation. Automatic redirection is paused.')
              : j.reason === 'certificate'
                ? T('The HTTPS certificate could not be verified. Automatic redirection is paused.')
                : j.reason === 'content'
                  ? T('HTTPS content access is unavailable. Automatic redirection is paused.')
                  : T('HTTPS is unavailable. HTTP remains available.');
    const loadHttps = async (retry = false) => {
      if (!httpsState || httpsLoading || document.hidden) return;
      httpsLoading = true; clearTimeout(httpsPoll);
      const button = setForm.querySelector('[data-https-check]');
      button.disabled = true;
      try {
        const response = await fetch('/api/https-access' + (retry ? '?refresh=1' : ''));
        if (!response.ok) throw Error();
        const j = await response.json(); httpsState.textContent = httpsText(j);
        httpsPoll = setTimeout(() => loadHttps(), j.state === 'checking' ? 2000 : 30000);
      } catch {
        httpsState.textContent = T('The connection check failed. Your saved settings are kept.');
      } finally { httpsLoading = false; button.disabled = false; }
    };
    setForm.querySelector('[data-https-check]')?.addEventListener('click', () => loadHttps(true));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loadHttps(); });
    loadHttps();
    // 推送渠道
    const list = $('#set-chs'), ed = $('#set-ed'), types = $('.set-types', setForm);
    const applyList = j => { if (j.html != null) list.innerHTML = j.html; if (j.summary) $('.set-sum', push).textContent = j.summary; };
    const rowData = row => { try { return JSON.parse($('.set-chdata', row).textContent); } catch { return {}; } };
    const edFields = () => Object.fromEntries($$('.set-edbody [name]', ed).map(el => [el.name, el.value.trim()]));
    const edClear = () => $$('.set-edbody [data-clear]', ed).map(el => el.name);
    let editorBaseline = '';
    const editorValue = () => JSON.stringify({ name: ed.elements.name.value, fields: edFields(), clear: edClear() });
    const editorState = text => { const state = $('.set-ed-state', ed); state.hidden = false; state.textContent = text; };
    const editorChanged = () => {
      const changed = editorValue() !== editorBaseline;
      setDirty('channel', changed);
      editorState(changed ? T('Not saved yet') : T('Use Add or Save to save this notification service.'));
    };
    // 可以单独清掉的已存值（选填的那几个）
    const CLEARABLE = { webhook: ['secret'], email: ['pass'] };
    const markBad = field => { const el = field && ed.querySelector(`[name="${field}"]`); if (el) { el.classList.add('bad'); el.focus(); } };
    function closeEditor() {
      ed.hidden = true; delete ed.dataset.id; types.hidden = true; setDirty('channel', false);
      $('.set-edbody', ed).replaceChildren(); ed.elements.name.value = '';
      $('.set-add', setForm).hidden = false; for (const r of $$('.set-chrow.editing', list)) r.classList.remove('editing');
    }
    // 打开表单：加新的（type）或改已有的（那一行的数据）。密钥和带密钥的网址不回填，只提示存着的样子，留空就不改
    function openEditor(type, cur = null) {
      const tpl = $(`#tpl-${type}`); if (!tpl) return;
      ed.dataset.type = type; if (cur) ed.dataset.id = cur.id; else delete ed.dataset.id;
      $('.set-edh', ed).textContent = cur ? T('Edit {name}', { name: cur.name || tpl.dataset.name }) : T('Add {name}', { name: tpl.dataset.name });
      const body = $('.set-edbody', ed); body.innerHTML = ''; body.append(tpl.content.cloneNode(true));
      ed.elements.name.value = cur?.name || '';
      for (const el of $$('[name]', body)) {
        if (cur?.values?.[el.name] != null) el.value = cur.values[el.name];
        // 邮件的加密方式没存过 = 按 STARTTLS 发（和发信时的默认一致），不能显示成下拉框的第一项
        else if (cur && type === 'email' && el.name === 'secure') el.value = 'starttls';
        if (cur?.masked?.[el.name]) {
          el.placeholder = T('Saved: {value} (leave blank to keep)', { value: cur.masked[el.name] });
          if ((CLEARABLE[type] || []).includes(el.name)) {
            const b = document.createElement('button'); b.type = 'button'; b.className = 'linkish set-clear'; b.textContent = T('Clear the saved one');
            b.addEventListener('click', () => { el.value = ''; el.dataset.clear = '1'; el.placeholder = T('Cleared when you save'); b.remove(); editorChanged(); });
            el.after(b);
          }
        }
      }
      $('.set-save', ed).textContent = cur ? T('Save') : T('Add');
      ed.hidden = false; types.hidden = true; $('.set-add', setForm).hidden = true;
      editorBaseline = editorValue(); editorChanged();
      (cur ? ed.elements.name : $('.set-edbody input', ed))?.focus();
      ed.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    $('.set-add', setForm)?.addEventListener('click', e => { types.hidden = false; e.currentTarget.hidden = true; });
    for (const b of $$('.set-type', setForm)) b.addEventListener('click', () => openEditor(b.dataset.type));
    $('.set-cancel', ed)?.addEventListener('click', closeEditor);
    ed?.addEventListener('input', e => { e.target.classList.remove('bad'); editorChanged(); });
    ed?.addEventListener('change', editorChanged);
    ed?.addEventListener('submit', async e => {
      e.preventDefault();
      const button = $('.set-save', ed); if (button.disabled) return; button.disabled = true;
      const id = ed.dataset.id;
      editorState(T('Saving…'));
      try {
        const j = await send('/api/channels', id ? { op: 'update', id, name: ed.elements.name.value, fields: edFields(), clear: edClear() } : { op: 'add', type: ed.dataset.type, name: ed.elements.name.value, fields: edFields() });
        if (!j.httpOk) { markBad(j.field); editorState(T('Not saved. Check the highlighted field.')); toast(j.status === 409 ? T('That one is already in the list.') : T('Check the highlighted field.')); return; }
        applyList(j); closeEditor(); toast(id ? T('Saved') : T('Added. Tap “Send a test” to check.'));
      } catch { editorState(T('Not saved. Try again.')); oops(); }
      finally { button.disabled = false; }
    });
    $('.set-edtest', ed)?.addEventListener('click', async e => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const j = await send('/api/notify-test', { type: ed.dataset.type, id: ed.dataset.id, fields: edFields(), clear: edClear() });
        if (!j.httpOk) { markBad(j.field); toast(T('Fill in the highlighted field first.')); return; }
        toast(j.ok ? T('Sent. Check your phone.') : T('Failed: {err}', { err: j.error || j.status }));
      } catch { oops(); } finally { b.disabled = false; }
    });
    // 表单里的小工具：ntfy 随机话题、Telegram 找 chat id
    ed?.addEventListener('click', async e => {
      const password = e.target.closest('.set-password');
      if (password) {
        const field = ed.querySelector('[name="pass"]'), show = field.type === 'password';
        field.type = show ? 'text' : 'password'; password.textContent = show ? T('Hide password') : T('Show password');
        password.setAttribute('aria-pressed', String(show)); return;
      }
      // 邮箱教程里的「填入这些设置」：服务器、端口、加密方式
      const fillBtn = e.target.closest('.set-fill');
      if (fillBtn) {
        for (const k of ['host', 'port', 'secure']) { const el = ed.querySelector(`[name="${k}"]`); if (el && fillBtn.dataset[k]) { el.value = fillBtn.dataset[k]; el.classList.remove('bad'); } }
        editorChanged(); ed.querySelector('[name="user"]')?.focus();
        toast(T('Filled in the server, port and encryption.')); return;
      }
      if (e.target.closest('.set-gen')) {
        const a = new Uint8Array(10); crypto.getRandomValues(a);
        ed.querySelector('[name="url"]').value = 'https://ntfy.sh/foliopier-' + [...a].map(x => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join('');
        editorChanged();
      }
      const tg = e.target.closest('.set-tg'); if (!tg) return;
      tg.disabled = true;
      try {
        const j = await send('/api/telegram-chat', { token: ed.querySelector('[name="token"]').value.trim(), id: ed.dataset.id });
        if (!j.httpOk) { markBad('token'); toast(T('Paste the bot token first.')); return; }
        if (j.ok) { ed.querySelector('[name="chat"]').value = j.chat; editorChanged(); toast(j.name ? T('Found: {name}', { name: j.name }) : T('Found it.')); }
        else toast(j.error === 'no messages yet' ? T('Send your bot a message in Telegram first, then try again.') : T('Failed: {err}', { err: j.error }));
      } catch { oops(); } finally { tg.disabled = false; }
    });
    // 每一行：开关、试发、改、删（行是服务端重画的，所以在外层接事件）
    list?.addEventListener('change', async e => {
      const sw = e.target.closest('.set-chon'); if (!sw) return;
      const row = sw.closest('.set-chrow');
      try { const j = await send('/api/channels', { op: 'toggle', id: row.dataset.id, on: sw.checked }); if (!j.httpOk) throw 0; applyList(j); toast(sw.checked ? T('On') : T('Off')); } catch { sw.checked = !sw.checked; oops(); }
    });
    list?.addEventListener('click', async e => {
      const row = e.target.closest('.set-chrow'); if (!row) return;
      if (e.target.closest('.set-edit')) { closeEditor(); row.classList.add('editing'); openEditor(row.dataset.type, rowData(row)); return; }
      if (e.target.closest('.set-del')) {
        if (!confirm(T('Remove “{name}”?', { name: $('.set-chmain b', row).textContent }))) return;
        try { const j = await send('/api/channels', { op: 'remove', id: row.dataset.id }); if (!j.httpOk) throw 0; applyList(j); closeEditor(); toast(T('Removed')); } catch { oops(); }
        return;
      }
      const b = e.target.closest('.set-test'); if (!b) return;
      b.disabled = true;
      try { const j = await send('/api/notify-test', { id: row.dataset.id }); toast(j.ok ? T('Sent. Check your phone.') : T('Failed: {err}', { err: j.error || j.status })); } catch { oops(); } finally { b.disabled = false; }
    });
    // 网页推送：只能在 HTTPS 下订阅；iPhone 还要从主屏幕打开
    const wp = $('.set-wp', setForm);
    if (wp) {
      const state = $('.set-wp-state', wp), on = $('.set-wp-on', wp), off = $('.set-wp-off', wp), badge = $('.set-on', wp);
      const setDevices = n => { badge.hidden = !n; badge.textContent = T('{n} device|{n} devices', { n }); };
      const key = s => { const r = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)); };
      async function refresh() {
        if (!wp.dataset.https) return;
        if (!window.isSecureContext) { state.innerHTML = `${escH(T('Open FolioPier AI over HTTPS to turn this on here:'))} <a href="${escH(wp.dataset.https)}/settings?section=notifications">${escH(wp.dataset.https)}</a>`; return; }
        if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) { state.textContent = T('This browser cannot receive web push. On iPhone, add FolioPier AI to the home screen and open it from there.'); return; }
        const reg = await navigator.serviceWorker.register('/sw.js');
        const sub = await reg.pushManager.getSubscription();
        on.hidden = Boolean(sub); off.hidden = !sub;
        state.textContent = sub ? T('This device receives notifications.') : Notification.permission === 'denied' ? T('Notifications are blocked for this site in the browser settings.') : '';
      }
      refresh().catch(() => {});
      on.addEventListener('click', async () => {
        on.disabled = true;
        try {
          if (await Notification.requestPermission() !== 'granted') { toast(T('Notifications were not allowed.')); return; }
          const reg = await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
          const { publicKey } = await (await fetch('/api/webpush')).json();
          const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(publicKey) });
          const j = await post('/api/webpush/subscribe', { subscription: sub.toJSON() });
          setDevices(j.devices); toast(T('On. Tap “Send a test” to check.'));
        } catch (e) { toast(T('Failed: {err}', { err: e.message })); }
        finally { on.disabled = false; refresh().catch(() => {}); }
      });
      off.addEventListener('click', async () => {
        try {
          const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
          if (sub) { const j = await post('/api/webpush/unsubscribe', { endpoint: sub.endpoint }); setDevices(j.devices); await sub.unsubscribe(); }
        } catch {}
        refresh().catch(() => {});
      });
      $('.set-wp-test', wp)?.addEventListener('click', async e => {
        const b = e.currentTarget; b.disabled = true;
        try { const j = await send('/api/notify-test', { type: 'webpush' }); toast(j.ok ? T('Sent. Check your phone.') : T('Failed: {err}', { err: j.error || j.status })); } catch { oops(); } finally { b.disabled = false; }
      });
    }
  }

  // ---------- 「问一下」：在某一项待办、某一道审批题上问 agent，回答挂在那一项下面 ----------
  // 按钮常显（做完的项不显示）；来回问答不堆在页面上：每一项只摆最新一轮，更早的收起来，做完的项整段收成一行
  const askData = (() => { try { return JSON.parse($('#ask-data')?.textContent || 'null'); } catch { return null; } })();
  if (askData) {
    let asks = askData.asks || [];
    const ICON_ASK = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17.5h-1A1.5 1.5 0 0 1 3 16V7a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M9.6 9.4a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.7-.9 1.3v.3M12 15.4h.01"/></svg>';
    const closed = (() => { try { return Boolean(JSON.parse($('#ap-data')?.textContent || '{}').closed); } catch { return false; } })();
    // 能问的地方：待办的每一项、审批单的每道题
    const spots = [
      ...$$('.sheet .todo-item').map(el => ({ el, kind: 'todo', key: el.dataset.k, host: $(':scope > .todo-body', el), done: () => el.classList.contains('done') })),
      ...$$('.sheet .ap-q').map(el => ({ el, kind: 'approval', key: el.dataset.q, host: el, done: () => Boolean($('#ap-form')?.classList.contains('locked')) })),
    ].filter(x => x.host && x.key);
    const fmt = iso => { try { return new Date(iso).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
    const linkify = x => escH(x).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
    const qa = a => `<p class="ask-q"><span>${escH(T('You asked'))}</span>${escH(a.text)}</p>${a.reply ? `<p class="ask-a">${linkify(a.reply.text)}</p>` : `<p class="ask-wait">${escH(T('Waiting for the agent. It replies after finishing what it is doing.'))}</p>`}`;
    function renderThread(sp) {
      $(':scope > .ask-thread', sp.host)?.remove();
      const mine = asks.filter(a => a.kind === sp.kind && a.key === sp.key);
      sp.el.classList.toggle('has-ask', mine.length > 0);
      if (!mine.length) return;
      const box = document.createElement('div'); box.className = 'ask-thread';
      const last = mine[mine.length - 1], earlier = mine.slice(0, -1);
      const older = earlier.length ? `<details class="ask-older"><summary>${escH(T('Earlier questions · {n}', { n: earlier.length }))}</summary>${earlier.map(a => `<div class="ask-item">${qa(a)}</div>`).join('')}</details>` : '';
      // 这一项已经做完、问题也都答了：整段收成一行
      box.innerHTML = sp.done() && mine.every(a => a.reply)
        ? `<details class="ask-older"><summary>${escH(T('Questions · {n}', { n: mine.length }))}</summary>${mine.map(a => `<div class="ask-item">${qa(a)}</div>`).join('')}</details>`
        : `<div class="ask-item ask-last${last.reply ? '' : ' pending'}">${qa(last)}</div>${older}`;
      sp.host.appendChild(box);
    }
    function openComposer(sp, btn) {
      const old = $(':scope > .ask-new', sp.host); if (old) { old.remove(); return; }
      const key = `mydash.ask.${askData.id}.v${askData.v}.${sp.kind}.${sp.key}`;
      const box = document.createElement('div'); box.className = 'ask-new';
      box.innerHTML = `<textarea class="ask-text" rows="2" maxlength="1000" placeholder="${escH(T('What is unclear, what you cannot do, or where you are stuck?'))}"></textarea><div class="ask-btns"><button type="button" class="ask-send">${escH(T('Send to agent'))}</button><button type="button" class="ask-cancel">${escH(T('Cancel'))}</button></div>`;
      sp.host.appendChild(box);
      const ta = $('textarea', box); ta.value = drafts.get(key) || ''; ta.focus();
      setDirty(key, Boolean(ta.value.trim()));
      ta.addEventListener('input', () => { drafts.set(key, ta.value || null); setDirty(key, Boolean(ta.value.trim())); });
      $('.ask-cancel', box).addEventListener('click', () => { drafts.set(key, null); setDirty(key, false); box.remove(); });
      const send = async () => {
        const text = ta.value.trim(); if (!text) { ta.focus(); return; }
        $('.ask-send', box).disabled = true;
        try {
          const r = await post('/api/ask', { id: askData.id, v: askData.v, kind: sp.kind, key: sp.key, text });
          drafts.set(key, null); setDirty(key, false); asks.push(r.ask); box.remove(); renderThread(sp);
          toast(T('Sent. The agent replies here after finishing what it is doing.'));
        } catch (e) { $('.ask-send', box).disabled = false; toast(/409/.test(e.message) ? T('This form was already closed. Reloading…') : T('That did not work. Try again in a moment.')); }
      };
      $('.ask-send', box).addEventListener('click', send);
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); });
    }
    for (const sp of spots) {
      if (askData.latest && !closed) {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ask-btn';
        btn.title = T('Ask the agent about this'); btn.innerHTML = `${ICON_ASK}<span>${escH(T('Ask'))}</span>`;
        btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openComposer(sp, btn); });
        // 位置固定：待办在那一项文字下面、审批题在选项下面，单独一行操作区（「自动检测」标记也挪进来）
        const acts = document.createElement('div'); acts.className = sp.kind === 'todo' ? 'todo-acts' : 'ap-acts';
        const auto = $(':scope > .todo-auto', sp.host) || $('.todo-auto', sp.host); if (auto && sp.kind === 'todo') acts.appendChild(auto);
        acts.appendChild(btn); sp.host.appendChild(acts);
      }
      renderThread(sp);
    }
    // agent 回答了（或者另一台设备上问了）：拉一次最新的
    document.addEventListener('mydash-response', async e => {
      if (e.detail?.id !== askData.id) return;
      try { const j = await (await fetch(`/api/asks?id=${encodeURIComponent(askData.id)}`)).json(); asks = j.asks || []; spots.forEach(renderThread); } catch {}
    });
    // 勾掉 / 取消勾选时，问答跟着收起或展开
    for (const sp of spots) $(':scope > .todo-box input', sp.el)?.addEventListener('change', () => setTimeout(() => renderThread(sp), 0));
  }

  // ---------- 批注：选中正文写意见，agent 用 mydash feedback 读取 ----------
  const cmPanel = $('.cm-panel');
  if (cmPanel) {
    let comments = JSON.parse($('#cm-data')?.textContent || '[]');
    const prose = cmPanel.dataset.prose === '1' ? $('.sheet .prose') : null;
    const itemId = cmPanel.dataset.id, curV = Number(cmPanel.dataset.v), file = cmPanel.dataset.file;
    const [commentProject, commentSlug] = itemId.split('/');
    const workflowLink = (name, params) => `/workflow/${encodeURIComponent(commentProject)}/${name}?${escH(new URLSearchParams({ slug: commentSlug, ...params }).toString())}`;
    const commentKey = `mydash.comment.${itemId}.v${curV}.${file}`;
    // 正文里被批注的句子：朱红下划线 <mark class="fp-annot" data-comment-id>，后面跟一个小数字 <sup>（序号和左栏的批注列表一致）
    const margin = $('[data-doc-margin]');
    function highlight(open) {
      if (!prose) return;
      for (const m of $$('mark.fp-annot', prose)) { if (m.nextElementSibling?.matches('sup.fp-annot-n')) m.nextElementSibling.remove(); m.replaceWith(...m.childNodes); }
      prose.normalize();
      open.forEach((c, i) => {
        if (!c.quote || (c.file && c.file !== file)) return;
        const needle = c.quote.trim().slice(0, 200);
        const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const at = node.nodeValue.indexOf(needle); if (at < 0) continue;
          const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length);
          const mark = document.createElement('mark'); mark.className = 'fp-annot'; mark.dataset.commentId = c.id;
          range.surroundContents(mark);
          // the number is drawn from data-n (doc.css ::after), so selecting and quoting the sentence never picks it up
          const n = document.createElement('sup'); n.className = 'fp-annot-n'; n.dataset.commentId = c.id; n.dataset.n = String(i + 1);
          mark.after(n); break;
        }
      });
      renderMargin(open);
    }
    // 页边批注：右栏关着（或会话功能关着）、版面又放得下时，批注用朱红小字写在正文右侧，和被批注的句子对齐（doc.css 决定显不显示）
    function renderMargin(open) {
      if (!margin || !prose) return;
      const marks = $$('mark.fp-annot', prose);
      margin.innerHTML = marks.map(m => {
        const i = open.findIndex(c => c.id === m.dataset.commentId); const c = open[i];
        return c ? `<button type="button" class="fp-annot-note" tabindex="-1" style="visibility:hidden" data-comment-id="${escH(c.id)}"><small><b>${i + 1}</b> · ${T('You')} · ${when(c.createdAt)}</small><span>${escH(c.text)}</span></button>` : '';
      }).join('');
      layoutMargin();
    }
    function layoutMargin() {
      if (!margin || !prose || getComputedStyle(margin).display === 'none') return;
      const base = margin.getBoundingClientRect().top;
      let floor = 0;
      for (const note of $$('.fp-annot-note', margin)) {
        const mark = $(`mark.fp-annot[data-comment-id="${CSS.escape(note.dataset.commentId)}"]`, prose);
        const y = Math.max(mark ? mark.getBoundingClientRect().top - base : floor, floor);
        note.style.top = `${Math.round(y)}px`; note.style.visibility = '';  // hidden until it sits beside its sentence
        floor = y + note.offsetHeight + 12;
      }
    }
    if (margin && prose) {
      if (window.ResizeObserver) { const ro = new ResizeObserver(() => layoutMargin()); ro.observe(prose); ro.observe($('.fp-doc-main') || prose); }
      else addEventListener('resize', layoutMargin);
      document.fonts?.ready.then(layoutMargin);
      document.addEventListener('mydash:doc-layout', () => { layoutMargin(); requestAnimationFrame(layoutMargin); });
    }
    // 批注列表（电脑上在左栏，手机上在「批注」弹出层）：序号、内容；点一下跳到正文里那句（找不到原文时跳到下面的批注卡片）。
    // 底部工具栏「批注」后面的数字为 0 时不显示（data-hide-zero）
    function renderLeft(open) {
      const rows = open.map((c, i) => `<li><button type="button" data-comment-id="${escH(c.id)}"><b>${i + 1}</b><span>${escH(c.text)}</span></button></li>`).join('');
      for (const list of $$('[data-doc-comments]')) list.innerHTML = rows;
      for (const n of $$('[data-doc-comments-n]')) n.textContent = open.length || !n.hasAttribute('data-hide-zero') ? String(open.length) : '';
      for (const empty of $$('[data-doc-comments-empty]')) empty.hidden = open.length > 0;
    }
    function showComment(id, { toText = false } = {}) {
      const card = $(`#cm-${CSS.escape(id)}`), mark = prose && $(`mark.fp-annot[data-comment-id="${CSS.escape(id)}"]`, prose);
      const target = toText && mark ? mark : card;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      for (const el of [card, mark]) { el?.classList.add('flash'); setTimeout(() => el?.classList.remove('flash'), 1600); }
    }
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-doc-comments] [data-comment-id], .fp-annot-note'); if (!b) return;
      showComment(b.dataset.commentId, { toText: Boolean(b.closest('[data-doc-comments]')) });
    });
    function render() {
      const open = comments.filter(c => c.status === 'open'), done = comments.filter(c => c.status !== 'open');
      const card = c => `<div class="cm-item${c.status === 'open' ? '' : ' done'}" id="cm-${escH(c.id)}">
        ${c.quote ? `<blockquote>${escH(c.quote)}</blockquote>` : ''}<p>${escH(c.text)}</p>
        <div class="cm-meta"><span>${c.status === 'open' ? `<b class="cm-n-mark">${open.indexOf(c) + 1}</b>` : ''}v${c.v} · ${when(c.createdAt)}</span><span class="cm-st">${c.status === 'open' ? T('Not handled yet') : T('Handled{v}', { v: c.resolvedIn ? ` (v${c.resolvedIn})` : '' })}</span>${c.note ? `<span class="cm-note">${escH(c.note)}</span>` : ''}${body.dataset.sessionSend === '1' && c.status === 'open' ? `<button type="button" class="cm-agent act" data-comment="${escH(c.id)}" data-comment-version="${c.v}" data-comment-file="${escH(c.file || '')}">${T('Send to agent')}</button>` : ''}${c.comparison ? `<a href="${workflowLink('compare', { comment: c.id })}#review-comment-${encodeURIComponent(c.id)}">${T('Open cell change')}</a>` : ''}<a href="${workflowLink('decisions', { type: 'comment', source: c.id })}">${T('Record as a decision')}</a>${c.agentDelivery ? `<a href="/sessions/${encodeURIComponent(c.agentDelivery.session)}">${T('View agent conversation')}</a>` : ''}${c.status === 'open' ? `<button type="button" class="cm-del" data-cid="${escH(c.id)}">${T('Delete')}</button>` : ''}</div></div>`;
      $('.cm-list', cmPanel).innerHTML = open.map(card).join('') + (done.length ? `<details class="cm-done"><summary>${T('{n} handled|{n} handled', { n: done.length })}</summary>${done.map(card).join('')}</details>` : '');
      $('.cm-n', cmPanel).textContent = open.length || '';
      renderLeft(open);
      highlight(open);
    }
    async function save(payload) {
      try { const r = await post(payload.cid ? '/api/comment/delete' : '/api/comment', { id: itemId, ...payload }); comments = r.comments; render(); return true; }
      catch { toast(T('That did not work. Try again in a moment.')); return false; }
    }
    function openEditor(quote = '', heading = '') {
      const saved = drafts.get(commentKey);
      const resume = saved && (!quote || saved.quote === quote);
      if (resume) { quote = saved.quote || ''; heading = saved.heading || ''; }
      modal(`<h3>${quote ? T('Comment on this passage') : T('Add a comment')}</h3>${quote ? `<blockquote class="cm-q">${escH(quote)}</blockquote>` : ''}<textarea class="cm-text" rows="5" placeholder="${escH(T('What should the agent change or know?'))}"></textarea><div class="ap-btns"><button type="button" class="ap-confirm">${T('Save comment')}</button><button type="button" data-close>${T('Cancel')}</button></div>`, {
        onOpen: dlg => {
          const ta = $('.cm-text', dlg); if (resume) ta.value = saved.text || '';
          setDirty(commentKey, Boolean(ta.value.trim())); setTimeout(() => ta.focus(), 50);
          ta.addEventListener('input', () => {
            drafts.set(commentKey, ta.value ? { text: ta.value, quote, heading } : null);
            setDirty(commentKey, Boolean(ta.value.trim()));
          });
          $('[data-close]', dlg).addEventListener('click', () => { drafts.set(commentKey, null); setDirty(commentKey, false); });
          $('.ap-confirm', dlg).addEventListener('click', async () => {
            if (!ta.value.trim()) { ta.focus(); return; }
            const button = $('.ap-confirm', dlg); if (button.disabled) return; button.disabled = true;
            if (await save({ v: curV, file, quote, heading, text: ta.value })) {
              drafts.set(commentKey, null); setDirty(commentKey, false); dlg.close(); toast(T('Saved. Your agent will see it.'));
            } else button.disabled = false;
          });
        },
      });
    }
    $('.cm-add', cmPanel).addEventListener('click', () => openEditor());
    cmPanel.addEventListener('click', e => {
      const del = e.target.closest('.cm-del');
      if (del && confirm(T('Delete this comment?'))) save({ cid: del.dataset.cid });
    });
    // 选中正文 → 浮出一个小工具栏：「评论」「问 Codex」（会话功能关着时没有「问」）
    if (prose) {
      const rail = $('#article-rail');
      const svgIc = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
      const bar = document.createElement('div'); bar.className = 'fp-sel-tools'; bar.hidden = true;
      bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T('Selected text'));
      bar.innerHTML = `<button type="button" data-sel="comment">${svgIc('<path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17.5h-1A1.5 1.5 0 0 1 3 16V7a1.5 1.5 0 0 1 1.5-1.5z"/>')}<span>${T('Comment')}</span></button>${rail ? `<button type="button" data-sel="ask">${svgIc('<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15h4"/>')}<span>${escH(rail.dataset.askLabel || T('Ask agent'))}</span></button>` : ''}`;
      document.body.appendChild(bar);
      let pick = null;
      const headingOf = node => { let el = node.nodeType === 1 ? node : node.parentElement; while (el && el.parentElement !== prose) el = el.parentElement; while (el && !/^H[1-4]$/.test(el.tagName)) el = el.previousElementSibling; return el ? el.textContent.replace(/^#\s*/, '').trim() : ''; };
      document.addEventListener('selectionchange', () => {
        const sel = getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount || !prose.contains(sel.anchorNode)) { bar.hidden = true; return; }
        const text = sel.toString().trim(); if (text.length < 2) { bar.hidden = true; return; }
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        pick = { quote: text.slice(0, 500), ask: text.slice(0, 3000), heading: headingOf(sel.anchorNode) };
        bar.hidden = false;
        const w = bar.offsetWidth, h = bar.offsetHeight;
        const below = rect.bottom + 10 + h < innerHeight;
        bar.style.top = `${(below ? rect.bottom + 10 : rect.top - h - 10) + scrollY}px`;
        bar.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, rect.left + rect.width / 2 - w / 2)) + scrollX}px`;
      });
      bar.addEventListener('pointerdown', e => e.preventDefault());
      bar.addEventListener('click', e => {
        const b = e.target.closest('[data-sel]'); if (!b || !pick) return;
        bar.hidden = true;
        if (b.dataset.sel === 'comment') openEditor(pick.quote, pick.heading);
        else document.dispatchEvent(new CustomEvent('mydash:ask-selection', { detail: { quote: pick.ask, trigger: b } }));
      });
      // 手机上点被批注的句子：打开「批注」弹出层并标出这一条，不跳到页面最下面（读到哪儿还在哪儿）
      prose.addEventListener('click', e => {
        const m = e.target.closest('mark.fp-annot, sup.fp-annot-n'); if (!m) return;
        if (phoneDoc.matches && openDocSheet('comments', $('.fp-doc-bar [data-sheet=comments]'))) {
          const row = $(`#doc-sheet-comments [data-comment-id="${CSS.escape(m.dataset.commentId)}"]`);
          row?.scrollIntoView({ block: 'nearest' }); row?.classList.add('flash'); setTimeout(() => row?.classList.remove('flash'), 1600);
          return;
        }
        showComment(m.dataset.commentId);
      });
    }
    render();
  }

  // ---------- 网页类产物：从独立的内容端口打开（和工作台不同源）----------
  {
    const meta = $('meta[name="mydash-content-port"]');
    // HTTPS 下内容端口是另一个（见 store.mjs 的 httpsContentPort）
    const port = location.protocol === 'https:' ? meta?.dataset.httpsPort || meta?.content : meta?.content;
    const origin = meta?.dataset.origin || (meta ? `${location.protocol}//${location.hostname}:${port}` : '');
    if (origin) {
      for (const f of $$('iframe[data-src]')) f.src = origin + f.dataset.src;
      for (const a of $$('a[data-isolated]')) a.href = origin + a.getAttribute('href');
    }
  }

  // 网页条目全屏查看
  $('.fs-btn')?.addEventListener('click', () => {
    const f = $('.frame'); if (!f) return;
    (f.requestFullscreen || f.webkitRequestFullscreen)?.call(f);
  });

  // 按 / 聚焦搜索框
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || /input|textarea|select/i.test(document.activeElement?.tagName || '')) return;
    const q = $('#q') || $('#pf'); if (q) { e.preventDefault(); q.focus(); }
  });
  // 顶带的全局搜索（⌘K / Ctrl+K）：这页有搜索框就聚焦它，没有就去首页的搜索框
  const openSearch = () => { const q = $('#q'); if (q) { q.focus(); q.select(); return true; } location.href = '/#q'; return false; };
  document.addEventListener('click', e => { if (e.target.closest('[data-search-open]') && $('#q')) { e.preventDefault(); openSearch(); } });
  document.addEventListener('keydown', e => {
    if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    e.preventDefault(); openSearch();
  });
  if (location.hash === '#q' && $('#q')) requestAnimationFrame(() => $('#q')?.focus());

  // ---------- 顶带的泊位条：放不下的格子折到看不见的第二行，算进末尾的「+N」；每隔一会儿刷新在忙、空闲 ----------
  function fitBerths() {
    const strip = $('.fp-berths'); if (!strip) return;
    const items = $$('.fp-berth-list > li', strip), more = $('.fp-berth-more', strip);
    const top = items[0]?.offsetTop ?? 0;
    let hidden = 0;
    for (const li of items) { const out = li.offsetTop > top; li.inert = out; if (out) hidden++; }
    const n = Number(strip.dataset.more || 0) + hidden;
    if (more) { more.textContent = '+' + n; more.hidden = n === 0; }
  }
  let berthSeq = 0, berthHtml = '';
  async function refreshBerths() {
    const old = $('.fp-berths'); if (!old || document.hidden || !old.getClientRects().length) return;
    const seq = ++berthSeq;
    try {
      const r = await fetch('/api/berths', { cache: 'no-store' }); if (!r.ok) return;
      const html = (await r.text()).trim();
      if (seq !== berthSeq || !old.isConnected || !html || html === berthHtml) return;
      if (old.contains(document.activeElement)) return; // 不打断正在用键盘看泊位的人
      const tpl = document.createElement('template'); tpl.innerHTML = html;
      const fresh = tpl.content.firstElementChild; if (!fresh) return;
      berthHtml = html; old.replaceWith(fresh); fitBerths();
    } catch {}
  }
  fitBerths();
  addEventListener('resize', fitBerths);
  document.fonts?.ready.then(fitBerths);
  setInterval(refreshBerths, 15000);
  document.addEventListener('visibilitychange', refreshBerths);

  // ---------- 项目改名：只改网页上的显示名，Claude Code 照常用文件夹名 ----------
  // 「改名」在项目标题旁的「⋯」菜单里，菜单会随列表刷新重画，所以按钮的点击用委托
  let renameOpen = null;
  document.addEventListener('click', e => { if (e.target.closest('.rename') && renameOpen) { e.preventDefault(); closeMenus(); renameOpen(); } });
  function bindRename() {
    const form = $('.rename-form'), title = $('.proj-title');
    if (!form || !title || form.dataset.bound) return;
    form.dataset.bound = '1';
    const input = form.elements.name;
    const open = () => { title.hidden = true; form.hidden = false; input.value = body.dataset.display || ''; input.focus(); input.select(); };
    const close = () => { form.hidden = true; title.hidden = false; setDirty('rename', false); };
    input.addEventListener('input', () => setDirty('rename', input.value !== (body.dataset.display || '')));
    renameOpen = open;
    form.querySelector('.rename-cancel').addEventListener('click', close);
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const save = form.querySelector('.rename-save'); save.disabled = true;
      try {
        const r = await post('/api/project-name', { project: body.dataset.project, name: input.value });
        body.dataset.display = r.name;
        close();
        toast(r.name === body.dataset.project ? T('Back to the folder name') : T('Renamed to “{name}”', { name: r.name }));
        await Promise.all([refreshList(), refreshSide()]);
      } catch { toast(T('Rename failed. Try again in a moment.')); save.disabled = false; }
    });
  }
  bindRename();

  // ---------- 条目详情：按钮固定在面板上方，同一时刻只展开一个 ----------
  const inspector = $('.doc-inspector');
  if (inspector) {
    const toggles = $$('.doc-detail-toggle', inspector);
    function showDetail(active) {
      for (const toggle of toggles) {
        const on = toggle === active;
        toggle.setAttribute('aria-expanded', String(on));
        document.getElementById(toggle.getAttribute('aria-controls')).hidden = !on;
      }
    }
    for (const toggle of toggles) toggle.addEventListener('click', () => {
      showDetail(toggle.getAttribute('aria-expanded') === 'true' ? null : toggle);
    });
    inspector.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const active = toggles.find(toggle => toggle.getAttribute('aria-expanded') === 'true');
      // 电脑上这排按钮藏着（发布详情从「⋯」打开），焦点回到「⋯」
      if (active) { e.preventDefault(); showDetail(null); (active.getClientRects().length ? active : $('.more-btn'))?.focus(); }
    });
    // 「⋯」里的「发布详情」：打开标题下的同一个面板
    for (const b of $$('[data-detail-open]')) b.addEventListener('click', () => {
      const toggle = document.getElementById('detail-toggle-' + b.dataset.detailOpen); if (!toggle) return;
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      showDetail(open ? toggle : null);
      if (!open) return;
      const panel = document.getElementById(toggle.getAttribute('aria-controls'));
      panel?.scrollIntoView({ block: 'nearest' }); panel?.focus({ preventScroll: true });
    });
  }

  // ---------- 文档页左栏（文件、版本、目录、批注）：电脑上可以收起，记在这台设备上（<head> 的脚本首屏就挂上 doc-left-closed）----------
  const leftToggle = $('[data-doc-left-toggle]');
  if (leftToggle) {
    const syncLeft = () => {
      const closed = root.classList.contains('doc-left-closed');
      const label = closed ? T('Show document panel') : T('Hide document panel');
      leftToggle.setAttribute('aria-expanded', String(!closed)); leftToggle.setAttribute('aria-label', label); leftToggle.title = label;
    };
    leftToggle.addEventListener('click', () => {
      const closed = !root.classList.contains('doc-left-closed');
      root.classList.toggle('doc-left-closed', closed); store.set('mydash.doc.left', closed ? 'closed' : 'open');
      syncLeft(); document.dispatchEvent(new Event('mydash:doc-layout'));
    });
    syncLeft();
  }

  // ---------- 文档页顶栏的返回（手机，控制者裁定 R21）：从工作台的哪一页点链接进来，就回到哪一页 ----------
  // 页面设了 no-referrer，看不到 document.referrer。只有「在工作台里点了一个链接」才算有来处：点同源链接时在这个标签页的
  // sessionStorage 里留一个一次性的记号（从哪一页、去哪一页），文档页读到去向是自己就用它，读完就删。
  // 记号指向自己的另一个文件或版本时，沿用这份文档记下的来处（按文档路径存）；刷新、前进后退回到进来的那条历史记录时，
  // 来处在 history.state 里。没有记号（直接输入网址、书签、新标签页）就是直接打开：返回去项目页（链接本身就指向那里，没有脚本时也一样）。
  // 点返回：在进来的那条历史记录上就 history.back()（首页的滚动位置也回来），否则（点过目录锚点、换过文件）直接去那一页。
  {
    const clickKey = 'mydash.nav.click';
    // a path on this workbench only: no protocol-relative "//host", no backslashes (the URL parser reads "/\\host" as another host)
    const inApp = u => {
      if (typeof u !== 'string' || !u.startsWith('/') || u.startsWith('//') || u.includes('\\')) return false;
      try { return new URL(u, location.origin).origin === location.origin; } catch { return false; }
    };
    document.addEventListener('click', e => {
      const a = e.target.closest?.('a[href]');
      if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
      let url; try { url = new URL(a.href, location.href); } catch { return; }
      if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search)) return;
      try { sessionStorage.setItem(clickKey, JSON.stringify({ from: location.pathname + location.search, to: url.pathname, at: Date.now() })); } catch {}
    });
    const back = $('.fp-doc-back');
    if (back) {
      const docKey = 'mydash.back:' + location.pathname;
      const pathOf = u => { try { return new URL(u, location.origin).pathname; } catch { return ''; } };
      let mark = null;
      try { mark = JSON.parse(sessionStorage.getItem(clickKey) || 'null'); sessionStorage.removeItem(clickKey); } catch {}
      const viaLink = mark && mark.to === location.pathname && inApp(mark.from) && Date.now() - mark.at < 60000;
      let from = null;
      // fpBack is kept on every entry of this document (reloads keep it); fpArrival marks the entry it arrived on, the one history.back() leaves to
      if (viaLink && pathOf(mark.from) !== location.pathname) {
        from = mark.from;
        try { sessionStorage.setItem(docKey, from); } catch {}
        history.replaceState({ ...(history.state || {}), fpBack: from, fpArrival: true }, '');
      } else if (viaLink) {
        try { from = sessionStorage.getItem(docKey); } catch {}  // another file or version of this document
        if (inApp(from)) history.replaceState({ ...(history.state || {}), fpBack: from, fpArrival: false }, '');
      } else if (inApp(history.state?.fpBack)) {
        from = history.state.fpBack;  // a reload, or back / forward to the entry it arrived on
      } else {
        try { sessionStorage.removeItem(docKey); } catch {}  // opened directly
      }
      if (!inApp(from)) from = null;
      if (from && pathOf(from) !== pathOf(back.getAttribute('href'))) { back.setAttribute('aria-label', T('Back')); back.title = T('Back'); }
      back.addEventListener('click', e => {
        if (!from || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (history.state?.fpArrival && history.state.fpBack === from && history.length > 1) history.back();
        else location.assign(from);
      });
    }
  }

  // ---------- 手机文档页（<1024px，第 5.6、5.11 节）：底部工具栏打开的弹出层 ----------
  // 「批注」和没有右栏时的「目录」是 <dialog class="fp-sheet">；有右栏时「目录」「问 Agent」打开右栏（article-sessions.js，[data-article-open]）
  const phoneDoc = matchMedia('(max-width: 1023px)');
  function openDocSheet(name, trigger) {
    const dlg = $(`#doc-sheet-${name}`); if (!dlg) return null;
    if (!dlg.open) {
      dlg.showModal(); trigger?.setAttribute('aria-expanded', 'true');
      dlg.addEventListener('close', () => trigger?.setAttribute('aria-expanded', 'false'), { once: true });
    }
    return dlg;
  }
  for (const b of $$('.fp-doc-bar [data-sheet]')) if (!b.hasAttribute('data-article-open')) b.addEventListener('click', () => openDocSheet(b.dataset.sheet, b));
  for (const dlg of $$('.fp-doc-sheet')) {
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-sheet-close]')) dlg.close(); });
    // 选了标题、链接或一条批注：先收起弹出层，页面才能滚到那里
    dlg.addEventListener('click', e => { if (e.target.closest('a, [data-comment-id]')) dlg.close(); }, true);
  }
  $('[data-sheet-add-comment]')?.addEventListener('click', () => { $('#doc-sheet-comments')?.close(); $('.cm-add')?.click(); });
  // 「目录」弹出层的两个标签页：目录 / 清单与交接
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-doc-seg]'); if (!b) return;
    for (const x of $$('[data-doc-seg]', b.closest('.fp-doc-seg'))) {
      x.setAttribute('aria-pressed', String(x === b));
      const panel = document.getElementById(x.getAttribute('aria-controls')); if (panel) panel.hidden = x !== b;
    }
  });

  // ---------- 条目页的「⋯」：低频操作收在菜单里，点外面或选了一项就收起 ----------
  const more = $('.more-btn');
  if (more) {
    const bar = more.closest('.doc-actions');
    const openMore = on => { bar.classList.toggle('open', on); more.setAttribute('aria-expanded', String(on)); };
    more.addEventListener('click', e => { e.stopPropagation(); openMore(!bar.classList.contains('open')); });
    document.addEventListener('click', e => { if (!e.target.closest('.doc-more')) openMore(false); else if (e.target.closest('.act')) setTimeout(() => openMore(false), 150); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') openMore(false); });
  }

  // ---------- 已读：打开条目页即标为已读（页面可见时才算），也能手动切换 ----------
  if (page === 'item' && body.dataset.id) {
    const id = body.dataset.id; const v = Number(body.dataset.version);
    let isRead = Number(body.dataset.seen) >= v;
    const btn = $('.read-toggle');
    const render = () => {
      if (!btn) return;
      const label = isRead ? T('Mark as unread') : T('Mark as read');
      if (btn.dataset.tool) { btn.setAttribute('aria-label', label); btn.title = label; } else btn.textContent = label;
    };
    async function setRead(read) {
      try { await post('/api/read', read ? { id, v } : { id, unread: true }); isRead = read; render(); return true; }
      catch { toast(T('That did not work. Try again in a moment.')); return false; }
    }
    const auto = () => {
      if (isRead || document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', auto);
      setRead(true);
    };
    render();
    if (!isRead) { document.addEventListener('visibilitychange', auto); setTimeout(auto, 600); }
    btn?.addEventListener('click', async () => {
      document.removeEventListener('visibilitychange', auto);
      if (await setRead(!isRead)) toast(isRead ? T('Marked as read') : T('Marked as unread'));
    });
  }

  // ---------- 正文图片点开看原图 ----------
  document.addEventListener('click', e => {
    const img = e.target.closest('.prose img');
    if (img && !img.closest('a')) window.open(img.currentSrc || img.src, '_blank', 'noopener');
  });

  // ---------- 目录高亮 ----------
  const tocLinks = $$('.toc a');
  if (tocLinks.length && 'IntersectionObserver' in window) {
    // 目录可能有两份（电脑左栏、手机抽屉），同一个标题的链接一起高亮
    const map = new Map();
    for (const a of tocLinks) { const id = decodeURIComponent(a.hash.slice(1)); map.set(id, [...(map.get(id) || []), a]); }
    const io = new IntersectionObserver(entries => {
      for (const en of entries) if (en.isIntersecting) {
        tocLinks.forEach(a => a.classList.remove('on'));
        map.get(en.target.id)?.forEach(a => a.classList.add('on'));
      }
    }, { rootMargin: '-60px 0px -70% 0px' });
    for (const id of map.keys()) { const h = document.getElementById(id); if (h) io.observe(h); }
  }

  // ---------- Mermaid ----------
  if (body.dataset.mermaid === '1') {
    const s = document.createElement('script');
    s.src = '/vendor/mermaid.min.js';
    const nodes = $$('pre.mermaid');
    for (const el of nodes) el.dataset.code = el.textContent;
    // 切换深浅色时按新配色重画
    const draw = async () => {
      window.mermaid.initialize({ startOnLoad: false, theme: root.dataset.theme === 'dark' ? 'dark' : 'neutral', securityLevel: 'strict', fontFamily: 'PingFang SC, Noto Sans SC, sans-serif' });
      for (const el of nodes) {
        el.removeAttribute('data-processed'); el.classList.remove('failed'); el.textContent = el.dataset.code;
        try { await window.mermaid.run({ nodes: [el] }); }
        catch (err) { el.classList.add('failed'); el.setAttribute('data-processed', '1'); el.title = String(err?.message || err); }
      }
    };
    s.onload = () => { draw(); document.addEventListener('mydash:theme', draw); };
    document.head.appendChild(s);
  }

  // ---------- PDF（没有逐页图片时才用浏览器渲染）----------
  // 以前只捕获了加载脚本失败，打开/解析 PDF 出错会被吞掉，页面一直停在“正在载入”
  function pdfFallback(el, err) {
    report('pdf: ' + (err?.message || err));
    const src = el.dataset.src;
    const msg = String(err?.message || err).slice(0, 120).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
    el.innerHTML = `<p class="pdf-status">${T('In-page rendering failed ({msg}); using the browser’s own PDF viewer instead.', { msg })}<a href="${src}" target="_blank" rel="noopener">${T('Open in a new window')}</a></p><iframe class="pdf-fallback" src="${src}" title="PDF"></iframe>`;
  }
  if (body.dataset.pdf === '1') {
    const views = $$('.pdf-view:not(.pages)');
    import('/static/pdf-view.mjs')
      .then(m => views.forEach(el => Promise.resolve().then(() => m.mount(el)).catch(err => pdfFallback(el, err))))
      .catch(err => views.forEach(el => pdfFallback(el, err)));
  }
})();
