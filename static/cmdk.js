// ⌘K 搜索浮层（docs/design/round-2.md 第 4.1 节）。结构在 lib/views.mjs 的 cmdkDialog()，样式在 cmdk.css。
//   · 只读两样东西：项目栏的 #side .side-row（项目），/api/sessions（会话）和 /api/search（文档）；不自己建索引；
//   · 结果里的文字（标题、项目名、会话标题）都当用户内容：一律 textContent，不拼 innerHTML；
//   · 用 <dialog>.showModal()：背景自动 inert，Tab 出不去；Esc 关掉后焦点回到打开前的元素，页面滚动位置不变；
//   · ⌘K / Ctrl+K 在任何地方开关（包括输入框里）；`/` 只在没有文字输入框聚焦时打开；别的对话框开着时都不响应；
//   · 没有脚本（或浏览器没有 showModal）时，[data-search-open] 就是一个去 /search 的普通链接。
(() => {
  const T = (key, vars) => {
    let s = (window.__T && window.__T[key]) || key;
    if (s.includes('@@')) s = s.slice(0, s.indexOf('@@'));
    return vars ? s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all)) : s;
  };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const dlg = $('#cmdk'), input = $('#cmdk-q'), list = $('#cmdk-list');
  if (!dlg || !input || !list || typeof dlg.showModal !== 'function') return;
  const body = document.body;
  const empty = $('.fp-cmdk-empty', dlg);   // 在列表外面：listbox 里只放 group 和 option
  const GROUPS = ['projects', 'sessions', 'docs', 'jump'];
  const box = Object.fromEntries(GROUPS.map(g => [g, $(`[data-cmdk-group="${g}"]`, list)]));
  const LIMIT = { projects: 5, sessions: 5, docs: 8 };
  // the server's registry of agents, written into every page
  const agents = (() => { try { return JSON.parse(document.getElementById('agents-data')?.textContent || '{}'); } catch { return {}; } })();
  const ICON = {
    doc: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
    jump: '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  };

  let q = '';                 // 输入框里的词（去掉首尾空白）
  let sessions = null;        // 打开时请求一次的 /api/sessions；null = 还没回来
  let docs = [];              // /api/search 最后一次请求的结果
  let docsState = 'idle';     // idle（词太短）| pending | done
  let docSeq = 0, docTimer = 0, docCtl = null, sessSeq = 0;
  let opener = null, wanted = '';

  // 站内链接才放行：以 / 开头；`//host`、`/\host`（浏览器把反斜杠当斜杠）、带制表符或换行的写法（解析 URL 时会被删掉）、
  // 以及把这些编码成 %5C %2F 的写法都不放行
  const safe = href => {
    if (typeof href !== 'string' || !href.startsWith('/') || /[\u0000-\u0020\u007f]/.test(href)) return false;
    let decoded; try { decoded = decodeURIComponent(href); } catch { return false; }
    return !/^\/[\\/]/.test(href) && !/^\/[\\/\t\r\n]/.test(decoded);   // 解码后的空格是正常的（项目名里的空格编码成 %20）
  };
  const enc = encodeURIComponent;
  const terms = () => q.toLowerCase().split(/\s+/).filter(Boolean);

  // ---------- 数据：项目（项目栏）、会话、文档 ----------
  function readProjects() {
    return $$('#side .side-row').map(row => {
      const a = $('a.side-proj', row); if (!a) return null;
      const href = a.getAttribute('href') || '';
      let folder = href.replace(/^\/p\//, ''); try { folder = decodeURIComponent(folder); } catch {}
      const name = ($('.side-name', a)?.textContent || folder).trim();
      return { folder, name, href, chip: a.firstElementChild?.classList.contains('fp-pc') ? a.firstElementChild : null,
        search: (row.dataset.search || `${name} ${folder}`).toLowerCase(), pinned: row.dataset.pinned === '1' };
    }).filter(Boolean);
  }
  const shownName = (rows, folder) => rows.find(r => r.folder === folder)?.name || folder;

  const sessionsOn = () => body.dataset.sessions === 'on';
  const startedAt = s => Date.parse(s.startedAt) || 0;
  function loadSessions() {
    sessions = null;
    if (!sessionsOn()) { sessions = []; return; }
    const seq = ++sessSeq;
    fetch('/api/sessions', { cache: 'no-store' }).then(r => r.json()).then(j => { if (seq === sessSeq) { sessions = j.sessions || []; render(); } })
      .catch(() => { if (seq === sessSeq) { sessions = []; render(); } });
  }
  function loadDocs() {
    clearTimeout(docTimer); docCtl?.abort(); docCtl = null;
    const seq = ++docSeq;   // 每次输入都让旧请求作废
    docs = [];
    if (q.length < 2) { docsState = 'idle'; return; }
    docsState = 'pending';
    docTimer = setTimeout(async () => {
      docCtl = new AbortController();
      let hits = [];
      try { hits = await (await fetch(`/api/search?q=${enc(q)}`, { cache: 'no-store', signal: docCtl.signal })).json(); }
      catch (e) { if (e?.name === 'AbortError') return; }
      if (seq !== docSeq) return;
      docs = Array.isArray(hits) ? hits : []; docsState = 'done'; render();
    }, 150);
  }

  // ---------- 每一组的条目 ----------
  function build() {
    const t = terms(), rows = readProjects();
    const hit = s => t.every(w => s.includes(w));
    const out = { projects: [], sessions: [], docs: [], jump: [] };

    // 没输入字：置顶的在前，然后是最近的（项目栏本来就按这个顺序：置顶组在上，最近组按更新时间）
    const pool = t.length ? rows.filter(r => hit(r.search)) : [...rows.filter(r => r.pinned), ...rows.filter(r => !r.pinned)];
    for (const r of pool.slice(0, LIMIT.projects)) out.projects.push({ key: `p:${r.folder}`, label: r.name, href: r.href, chip: r.chip });

    if (sessions) {
      const live = s => s.state === 'busy' || s.state === 'needs_input';
      const mine = (t.length ? sessions.filter(s => hit(`${s.title || ''} ${s.project || ''} ${shownName(rows, s.project)}`.toLowerCase()))
        : sessions.filter(live)).sort((a, b) => Number(!live(a)) - Number(!live(b)) || startedAt(a) - startedAt(b));
      for (const s of mine.slice(0, LIMIT.sessions)) {
        const state = s.state === 'needs_input' ? T('Needs confirmation') : s.state === 'busy' ? T('Working') : '';
        out.sessions.push({ key: `s:${s.id}`, label: s.title || s.id, href: `/sessions/${enc(s.id)}`, state: s.state,
          sub: [s.project ? shownName(rows, s.project) : '', (Object.hasOwn(agents, s.agent) && agents[s.agent].short) || '', state].filter(Boolean).join(' · ') });
      }
    }

    // 已归档的文档也能搜到，但排在最后并标出来（排序是稳定的，其余顺序照 /api/search 的）
    const ranked = docs.filter(h => safe(h.url)).sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)));
    for (const h of ranked.slice(0, LIMIT.docs)) out.docs.push({ key: `d:${h.url}`, label: h.title || h.url, href: h.url, archived: Boolean(h.archived),
      sub: [shownName(rows, h.project), h.archived ? T('Archived') : ''].filter(Boolean).join(' · '), snippet: h.snippet, icon: 'doc' });

    // 跳转到：固定几项，加当前项目和第一个命中的项目各自的决策、打包分享
    const jumps = [{ label: T('Needs you'), href: '/needs' }];
    if (sessionsOn()) jumps.push({ label: T('Sessions'), href: '/sessions' });
    jumps.push({ label: T('Settings'), href: '/settings' }, { label: T('Archived'), href: '/?archived=1' });
    const folders = [];
    if (body.dataset.project) folders.push(body.dataset.project);
    if (t.length && pool[0] && !folders.includes(pool[0].folder)) folders.push(pool[0].folder);
    for (const f of folders) {
      const name = shownName(rows, f);
      jumps.push({ label: T('Done in {project}', { project: name }), href: `/p/${enc(f)}?view=done`, sub: name });
      if (f !== body.dataset.project || body.dataset.workflow !== '1') continue;   // offered only where they are used (views.mjs workflowShown)
      jumps.push({ label: T('{project} decisions', { project: name }), href: `/workflow/${enc(f)}/decisions`, sub: name });
      if (body.dataset.lan !== '1') jumps.push({ label: T('Package and share…'), href: `/workflow/${enc(f)}/packages`, sub: name });
    }
    for (const j of jumps) if (hit(`${j.label} ${j.sub || ''}`.toLowerCase())) out.jump.push({ key: `j:${j.href}`, ...j, icon: 'jump' });
    return out;
  }

  // ---------- 画出来 ----------
  // /api/search 的 snippet 是转义过的文字，只夹着 <mark>：在 <template> 里解析（不运行脚本、不加载图片），再只取文字和 mark 重新拼
  function snippetNodes(html) {
    const tpl = document.createElement('template'); tpl.innerHTML = String(html || '');
    return [...tpl.content.childNodes].map((n, i) => {
      // 一行放不下时先截前文：命中的词要留在看得见的地方
      if (n.nodeName !== 'MARK') return document.createTextNode(i === 0 && n.nextSibling && n.textContent.length > 18 ? '…' + [...n.textContent].slice(-16).join('') : n.textContent);
      const m = document.createElement('mark'); m.textContent = n.textContent; return m;
    });
  }
  let seqId = 0;
  function option(g, it) {
    const el = document.createElement('div');
    el.className = 'fp-cmdk-opt'; el.setAttribute('role', 'option'); el.id = `cmdk-o-${++seqId}`;
    el.setAttribute('aria-selected', 'false'); el.dataset.href = it.href; el.dataset.key = it.key;
    if (it.archived) el.dataset.archived = '1';
    const ic = document.createElement('span'); ic.className = 'fp-cmdk-ic'; ic.setAttribute('aria-hidden', 'true');
    if (it.chip) ic.append(it.chip.cloneNode(true));
    else if (g === 'sessions') { const d = document.createElement('i'); d.className = `fp-dot fp-dot--${it.state === 'needs_input' ? 'signal' : it.state === 'busy' ? 'busy' : 'idle'}`; ic.append(d); }
    else if (it.icon) ic.insertAdjacentHTML('beforeend', ICON[it.icon]);   // 固定的图标字符串，不含用户内容
    const text = document.createElement('span'); text.className = 'fp-cmdk-t'; text.textContent = it.label;
    if (it.snippet) {
      // 命中的那句话，写在标题下面
      const box = document.createElement('span'); box.className = 'fp-cmdk-tx';
      const line = document.createElement('span'); line.className = 'fp-cmdk-sn'; line.append(...snippetNodes(it.snippet));
      box.append(text, line); el.append(ic, box);
    } else el.append(ic, text);
    if (it.sub) { const s = document.createElement('span'); s.className = 'fp-cmdk-s'; s.textContent = it.sub; el.append(s); }
    return el;
  }
  const options = () => $$('.fp-cmdk-opt', list);
  function render() {
    const items = build();
    let any = false;
    for (const g of GROUPS) {
      const holder = $('.fp-cmdk-items', box[g]);
      holder.replaceChildren(...items[g].map(it => option(g, it)));
      box[g].hidden = !items[g].length; any ||= items[g].length > 0;
    }
    const waiting = docsState === 'pending' || sessions === null;   // 文档或会话还在路上时先不说「没有找到」
    empty.hidden = any || waiting;
    $('a', empty).setAttribute('href', q ? `/search?q=${enc(q)}` : '/search');
    const all = options();
    const at = all.findIndex(o => o.dataset.key === wanted);
    select(at >= 0 ? at : 0);
  }
  function select(i) {
    const all = options();
    if (!all.length) { input.removeAttribute('aria-activedescendant'); wanted = ''; return; }
    i = ((i % all.length) + all.length) % all.length;
    all.forEach((o, n) => o.setAttribute('aria-selected', String(n === i)));
    input.setAttribute('aria-activedescendant', all[i].id); wanted = all[i].dataset.key;
    all[i].scrollIntoView({ block: 'nearest' });
  }
  const current = () => options().findIndex(o => o.getAttribute('aria-selected') === 'true');

  // ---------- 开、关 ----------
  function open(from) {
    if (dlg.open) return;
    // Safari 点链接不会给它焦点，所以点搜索入口时直接记下入口本身
    opener = from || (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
    q = ''; input.value = ''; wanted = ''; docs = []; docsState = 'idle';
    dlg.showModal(); document.documentElement.classList.add('cmdk-open');
    input.setAttribute('aria-expanded', 'true');
    loadSessions(); render();
    input.focus({ preventScroll: true });
  }
  function close() { if (dlg.open) { dlg.close(); input.setAttribute('aria-expanded', 'false'); } }   // 'close' 事件是异步的，所以这里先改
  dlg.addEventListener('close', () => {   // 也可能是浏览器自己关的（比如返回键），所以收尾放在事件里
    clearTimeout(docTimer); docCtl?.abort(); docSeq++; sessSeq++;
    document.documentElement.classList.remove('cmdk-open');
    input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
    const back = opener; opener = null;
    if (back && back.isConnected) back.focus({ preventScroll: true });
    // 手机项目栏弹层里点搜索入口时，弹层随点击收起，入口已经看不见、拿不到焦点：交给底部标签栏的「项目」
    if (back && document.activeElement !== back) $('.fp-tabbar [data-nav="projects"]')?.focus({ preventScroll: true });
  });
  function go(el) {
    const href = el?.dataset.href; if (!safe(href)) return;
    close(); location.assign(href);
  }

  input.addEventListener('input', () => { q = input.value.trim(); wanted = ''; loadDocs(); render(); });
  input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;   // 输入法选字时的上下键、回车不算
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); select(current() + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(options()[current()]); }
  });
  list.addEventListener('mousemove', e => { const o = e.target.closest('.fp-cmdk-opt'); if (o && o.getAttribute('aria-selected') !== 'true') select(options().indexOf(o)); });
  list.addEventListener('click', e => { const o = e.target.closest('.fp-cmdk-opt'); if (o) go(o); });
  // 点浮层外的暗处也关；从输入框里拖选、在暗处松手不算（按下的位置也要在暗处）
  let downOnScrim = false;
  dlg.addEventListener('mousedown', e => { downOnScrim = e.target === dlg; });
  dlg.addEventListener('click', e => { if ((e.target === dlg && downOnScrim) || e.target.closest('[data-cmdk-close]')) close(); });

  // ---------- 快捷键 ----------
  const typing = el => el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  // 别的模态层：打开着的 <dialog>，以及不是 <dialog> 的模态（文档页的抽屉 / 弹出层是 role=dialog aria-modal=true 的 div）。
  // 手机上的项目栏弹层也是 aria-modal，但它里面的搜索入口必须能打开浮层，所以 #side 不算
  const otherDialog = () => $$('dialog[open], [aria-modal="true"]').some(d => d !== dlg && d.id !== 'side' && !d.hidden && d.getClientRects().length > 0);
  // Tab 只在浮层里转圈：模态对话框到头以后浏览器会把焦点交给地址栏，这里自己接住
  dlg.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    const stops = $$('input, button, a[href]', dlg).filter(el => !el.closest('[hidden]') && !el.disabled);
    const first = stops[0], last = stops.at(-1);
    if (!stops.length || !dlg.contains(document.activeElement)) { e.preventDefault(); input.focus({ preventScroll: true }); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus({ preventScroll: true }); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus({ preventScroll: true }); }
  });
  // Esc：用捕获阶段先接住，只关浮层，不再传给下面的项目栏弹层、抽屉；搜索框里的 Esc 本来会先清空输入，这里直接关
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && dlg.open) { e.preventDefault(); e.stopPropagation(); close(); } }, true);
  document.addEventListener('keydown', e => {
    if (otherDialog()) return;   // 别的对话框（完成设置、新功能介绍……）开着：不穿过去
    if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault(); if (!e.repeat) (dlg.open ? close : open)();
    } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !dlg.open && !typing(document.activeElement)) {
      e.preventDefault(); open();
    }
  });
  // 项目栏的搜索入口、手机首页顶栏的搜索图标：[data-search-open]。带修饰键（新标签打开）时让链接照常走
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-search-open]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || otherDialog()) return;
    e.preventDefault(); open(a);
  });
})();
