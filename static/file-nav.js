// Shared file navigation. No workbench APIs, session data or network requests.
(() => {
  for (const root of document.querySelectorAll('[data-file-nav]')) {
    const list = root.querySelector('.tabs');
    const previous = root.querySelector('[data-file-step="-1"]');
    const next = root.querySelector('[data-file-step="1"]');
    const position = root.querySelector('.file-nav-scroll');
    if (!list || !previous || !next || !position) continue;
    root.setAttribute('data-file-ready', '');
    const update = () => {
      if (!root.clientWidth) return;
      // The arrows narrow the strip, and a long name shrinks with it, so "does it fit?" can flip back and forth.
      // Turn the arrows off only when everything fits at full width and no name is cut short.
      const fits = list.scrollWidth <= root.clientWidth + 1;
      const clipped = [...list.querySelectorAll('.tab-name')].some(n => n.scrollWidth > n.clientWidth + 1);
      root.toggleAttribute('data-overflow', root.hasAttribute('data-overflow') ? !(fits && !clipped) : !fits);
      previous.disabled = list.scrollLeft < 2;
      next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 2;
      const max = list.scrollWidth - list.clientWidth;
      position.value = String(max > 0 ? Math.round(list.scrollLeft / max * 1000) : 0);
      position.style.setProperty('--file-thumb-size', `${Math.max(24, list.clientWidth * list.clientWidth / Math.max(1, list.scrollWidth))}px`);
    };
    const move = amount => { list.scrollLeft += amount; update(); };
    previous.addEventListener('click', () => move(-Math.max(120, list.clientWidth * .8)));
    next.addEventListener('click', () => move(Math.max(120, list.clientWidth * .8)));
    position.addEventListener('input', () => {
      list.scrollLeft = Number(position.value) / 1000 * (list.scrollWidth - list.clientWidth);
      update();
    });
    list.addEventListener('scroll', update, { passive: true });
    list.addEventListener('keydown', e => {
      // Links retain normal Tab/Enter behavior. Arrow/Home/End move only this strip.
      const page = Math.max(120, list.clientWidth * .8);
      const amount = { ArrowLeft: -page, ArrowRight: page, Home: -list.scrollWidth, End: list.scrollWidth }[e.key];
      if (amount == null || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault(); move(amount);
    });
    // The workbench's "All N" button is pinned (position: sticky) at the strip's right edge: a tab must end before it, not under it.
    // The public reader has no such button, so then the strip's own edge is the bound.
    const reveal = tab => {
      const pin = list.querySelector('.fp-files-all');
      const a = tab.getBoundingClientRect(), b = list.getBoundingClientRect();
      const right = pin ? Math.min(b.right, pin.getBoundingClientRect().left) : b.right;
      if (a.left < b.left || a.width > right - b.left) move(a.left - b.left);
      else if (a.right > right) move(a.right - right);
    };
    const revealCurrent = () => {
      update();
      const current = list.querySelector('[aria-current="page"]');
      if (current) reveal(current);
    };
    // keyboard: a tab that takes focus is brought clear of the pinned button too
    list.addEventListener('focusin', e => { const tab = e.target.closest('.tab'); if (tab) reveal(tab); });
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(revealCurrent);
      observer.observe(root); observer.observe(list);
    } else window.addEventListener('resize', revealCurrent);
    revealCurrent();
    document.fonts?.ready.then(revealCurrent);
  }
})();
