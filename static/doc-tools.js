// 文档页工具栏（docs/design/round-2.md 第 5.5 节）：
//   · J / K 跳到下一篇 / 上一篇（[data-doc-step]，链接由服务端按项目列表的顺序给出）；
//   · 三个浮层：标题下文件标签尽头的「全部 N ▾」（.fp-files-all → #fp-files-pop）、元信息里的「v2 ▾」（[data-ver-open] → #fp-ver-pop）、
//     工具栏的「目录」（[data-doc-toc] → #fp-toc-pop）。同一时间只开一个；点外面或按 Esc 关闭，焦点回到按钮；键盘打开时焦点进列表，上下键换项；
//   · 右栏的开合（工具栏的 [data-tool=rail] 和 ] 键）在 article-sessions.js，那里管着整个右栏。
// 单键快捷键在 input、textarea、select、contenteditable 里，以及任何打开着的模态层里都不响应：<dialog open>，
// 也包括不是 <dialog> 的模态（文档页的抽屉是 role=dialog aria-modal=true 的 div；手机上的项目栏弹层 #side 不算，它自己不会开在文档上面）。
(() => {
  const T = (key, vars) => {
    let s = (window.__T && window.__T[key]) || key;
    if (s.includes('@@')) s = s.slice(0, s.indexOf('@@'));
    return vars ? s.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all)) : s;
  };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const typing = el => el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  const modalOpen = () => $$('dialog[open], [aria-modal="true"]:not(#side)').some(d => !d.hidden && d.getClientRects().length > 0);

  // ---------- J / K ----------
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key !== 'j' && key !== 'k') return;
    if (typing(document.activeElement) || modalOpen()) return;
    const step = $(`a[data-doc-step="${key === 'j' ? 'next' : 'prev'}"]`);
    if (!step || !step.getClientRects().length) return;   // 没有邻居（那一格是 span），或者这个宽度上不显示
    e.preventDefault();
    location.assign(step.href);
  });

  // ---------- 三个浮层 ----------
  const pops = [];
  // 手机和平板（<1024px）上浮层是底部弹层，要真的是模态：一块接住点击的遮罩（点它只关弹层，不穿到下面的页面）、页面不跟着滚
  // （html.fp-sheet-open，和 cmdk 的 html.cmdk-open 一样；滚动位置原样留着）、aria-modal（单键快捷键借此失效）、Tab 在弹层里打转
  const sheetMq = matchMedia('(max-width: 1023px)');
  let scrim = null;
  const focusables = pop => $$('a[href], button, [tabindex]:not([tabindex="-1"])', pop).filter(e => !e.disabled && e.getClientRects().length);
  function syncModal() {
    const open = sheetMq.matches ? pops.find(x => x.isOpen()) : null;
    for (const x of pops) { if (x === open) x.pop.setAttribute('aria-modal', 'true'); else x.pop.removeAttribute('aria-modal'); }
    document.documentElement.classList.toggle('fp-sheet-open', Boolean(open));
    if (open && !scrim) {
      scrim = document.createElement('div'); scrim.className = 'fp-sheet-scrim'; scrim.setAttribute('aria-hidden', 'true');
      scrim.addEventListener('click', () => pops.find(x => x.isOpen())?.close(true));
      document.body.append(scrim);
    }
    if (scrim) scrim.hidden = !open;
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || !sheetMq.matches) return;
    const open = pops.find(x => x.isOpen());
    if (!open) return;
    const items = focusables(open.pop), a = document.activeElement, at = items.indexOf(a);
    if (!items.length) { e.preventDefault(); open.pop.focus({ preventScroll: true }); return; }
    // the opener (or the sheet itself) is not in the list: Tab goes to the first control, Shift+Tab to the last
    if (at < 0) { e.preventDefault(); items[e.shiftKey ? items.length - 1 : 0].focus({ preventScroll: true }); return; }
    if (e.shiftKey && at === 0) { e.preventDefault(); items[items.length - 1].focus({ preventScroll: true }); }
    else if (!e.shiftKey && at === items.length - 1) { e.preventDefault(); items[0].focus({ preventScroll: true }); }
  });
  // first：键盘打开时焦点先放在哪（选择器，在浮层里找）；closeOnLink：点了浮层里的链接就关上
  function popover(button, pop, { first = 'a', closeOnLink = false } = {}) {
    if (!button || !pop) return;
    // 浮层是它所在块的子元素（相对它定位）：贴着按钮的左边，放不下就靠右边收
    // 手机和平板（<1024px）：浮层是从底部升起的弹层（doc.css），位置由样式给，不按按钮摆
    const sheet = matchMedia('(max-width: 1023px)');
    const place = () => {
      if (sheet.matches) { pop.style.left = ''; pop.style.top = ''; return; }
      const host = pop.offsetParent || pop.parentElement, h = host.getBoundingClientRect(), b = button.getBoundingClientRect();
      const left = Math.max(0, Math.min(b.left - h.left, h.width - pop.offsetWidth));
      pop.style.left = left + 'px'; pop.style.top = (b.bottom - h.top + 6) + 'px';
    };
    const setOpen = (on, { focus = false, enter = false } = {}) => {
      if (on) for (const other of pops) if (other !== api) other.close();
      pop.hidden = !on; button.setAttribute('aria-expanded', String(on));
      if (on) {
        place();
        // a sheet is modal: the focus goes in whatever opened it (the first control for the keyboard, the sheet itself for a tap)
        if (sheet.matches) { pop.tabIndex = -1; (enter ? $(first, pop) || $('a', pop) || pop : pop).focus({ preventScroll: true }); }
        else if (enter) ($(first, pop) || $('a', pop))?.focus({ preventScroll: true });
      } else if (focus) button.focus({ preventScroll: true });
      syncModal();
    };
    const api = { pop, button, isOpen: () => !pop.hidden, close: (focus = false) => setOpen(false, { focus }) };
    pops.push(api);
    button.addEventListener('click', e => setOpen(pop.hidden, { enter: e.detail === 0 }));
    document.addEventListener('click', e => { if (!pop.hidden && !pop.contains(e.target) && !button.contains(e.target)) setOpen(false); });
    // Tab (or a click on another control) takes the focus out: close without pulling it back; Esc is the one that returns it to the button
    for (const el of [button, pop]) el.addEventListener('focusout', e => {
      const to = e.relatedTarget;
      if (!pop.hidden && to && !pop.contains(to) && !button.contains(to)) setOpen(false);
    });
    pop.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const links = $$('a', pop).filter(a => a.getClientRects().length), at = links.indexOf(document.activeElement);
      if (at < 0) return;
      e.preventDefault(); links[(at + (e.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length].focus();
    });
    if (closeOnLink) pop.addEventListener('click', e => { if (e.target.closest('a')) setOpen(false); });
    window.addEventListener('resize', () => { if (!pop.hidden) place(); syncModal(); });
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const open = pops.find(x => x.isOpen());
    if (!open) return;
    e.preventDefault(); open.close(true);
  });
  popover($('.fp-files-all'), $('#fp-files-pop'));
  popover($('[data-ver-open]'), $('#fp-ver-pop'), { first: 'li[aria-current] [data-ver-view]' });
  popover($('[data-doc-toc]'), $('#fp-toc-pop'), { closeOnLink: true });
})();
