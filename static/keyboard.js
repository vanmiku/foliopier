// The on-screen keyboard on phones (iPhone Safari does not shrink the layout viewport when it opens, so anything fixed to the bottom
// or centred ends up behind it). One helper for every page, loaded before app.js:
//   · keeps --fp-kb (the keyboard's height) and --fp-vvh (the visible height) on <html>, and html.fp-kb-open while it is up;
//     CSS that sits at the bottom (the conversation sheet, the action bar of a question) reads them;
//   · when a text field takes focus, or the keyboard changes size, brings the field fully above the keyboard: a field inside a fixed
//     box (a dialog, a sheet) lifts that box with `translate`, a field in the page scrolls the page; a bar that sits above the keyboard
//     (.pr-acts, or anything marked data-kb-bar) is kept clear of the field too;
//   · puts everything back when the keyboard closes.
// window.fpKeyboard = { height(), onChange(fn), reveal(el) }
(() => {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const listeners = new Set();
  const lifted = new Map();   // fixed box -> px it is lifted by
  const MARGIN = 8, MIN = 80;
  let kb = 0;

  const textField = el => el && el.nodeType === 1 && (
    el.isContentEditable || el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|file|color|image|hidden)$/i.test(el.type)));
  const fixedBox = el => { for (let e = el; e && e !== document.body && e !== root; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') return e; return null; };
  const bars = () => [...document.querySelectorAll('.pr-acts, [data-kb-bar]')].filter(b => {
    const s = getComputedStyle(b);
    return (s.position === 'fixed' || s.position === 'sticky') && b.getClientRects().length > 0;
  });

  function measure() {
    // pinching in also shrinks the visual viewport; that is not a keyboard
    const raw = vv && vv.scale <= 1.01 ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
    kb = raw > MIN ? raw : 0;
    if (kb) {
      root.style.setProperty('--fp-kb', kb + 'px');
      root.style.setProperty('--fp-vvh', Math.round(vv.height) + 'px');
    } else { root.style.removeProperty('--fp-kb'); root.style.removeProperty('--fp-vvh'); }
    root.classList.toggle('fp-kb-open', kb > 0);
  }
  function release() {
    for (const box of lifted.keys()) box.style.removeProperty('translate');
    lifted.clear();
  }
  function reveal(field = document.activeElement) {
    if (!kb) { release(); return; }
    if (!textField(field) || !field.isConnected) return;
    field.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const box = fixedBox(field);
    if (box) for (const other of [...lifted.keys()]) if (other !== box) { other.style.removeProperty('translate'); lifted.delete(other); }
    const bottom = vv.offsetTop + vv.height;
    let limit = bottom;
    for (const bar of bars()) if (!bar.contains(field)) { const top = bar.getBoundingClientRect().top; if (top > vv.offsetTop) limit = Math.min(limit, top); }
    const here = box ? lifted.get(box) || 0 : 0;
    if (box) {
      // a box that fits above the keyboard comes up whole (the buttons under the field too); a taller one brings up just the field
      const b = box.getBoundingClientRect();
      const fits = b.height <= bottom - vv.offsetTop - MARGIN;
      const fieldOver = field.getBoundingClientRect().bottom + here - (limit - MARGIN);
      const lift = Math.max(0, Math.round(fits ? Math.max(b.bottom + here - bottom, fieldOver) : fieldOver));
      if (lift || here) { box.style.translate = `0 ${-lift}px`; lifted.set(box, lift); }
    } else {
      // in the page: bring up the field together with the buttons under it (the largest block around it that fits), not just the field
      let target = field;
      for (let e = field.parentElement, n = 0; e && n < 5 && !e.matches('body, main, article, dialog, [role="dialog"]'); e = e.parentElement, n++) {
        if (e.getBoundingClientRect().height <= limit - vv.offsetTop - 3 * MARGIN) target = e;
      }
      const over = Math.max(field.getBoundingClientRect().bottom, target.getBoundingClientRect().bottom) - (limit - MARGIN);
      if (over > 1) scrollBy(0, Math.ceil(over));
    }
  }

  let frame = 0;
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { frame = 0; reveal(); }); };
  function update() {
    const before = kb;
    measure();
    if (kb !== before) for (const fn of listeners) fn(kb);
    if (kb || before) schedule();
  }

  window.fpKeyboard = {
    height: () => kb,
    onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    reveal,
  };
  if (!vv) return;
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  document.addEventListener('focusin', e => { if (textField(e.target)) { update(); if (kb) schedule(); } });
  // a dialog that closes takes its lift with it, so it opens in place next time
  document.addEventListener('close', e => { const box = e.target; if (lifted.has(box)) { box.style.removeProperty('translate'); lifted.delete(box); } }, true);
  update();
})();
