// All / Unread / Done on the home and project pages: the three links (and the type filter inside Done) swap #fp-view in place.
// They stay plain links: without script, with a modifier key, or when the request fails, the browser just follows them.
// history.replaceState keeps the address current without adding a history entry, so Back from a document returns to the same view
// and a reload or a shared link opens it.
(() => {
  'use strict';
  const LINKS = '[data-view-switch] a, [data-done-kind], [data-view-go]';
  let seq = 0;
  const focusTarget = a => (a.dataset.doneKind != null && a.hasAttribute('data-done-kind') ? `[data-done-kind="${CSS.escape(a.dataset.doneKind)}"]`
    : a.dataset.view ? `[data-view-switch] a[data-view="${CSS.escape(a.dataset.view)}"]` : '[data-view-switch] a[aria-current="page"]');

  async function go(a) {
    const href = a.href, mine = ++seq, target = focusTarget(a);
    try {
      const r = await fetch(href, { cache: 'no-store', credentials: 'same-origin' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      if (mine !== seq) return;
      const next = doc.getElementById('fp-view'), cur = document.getElementById('fp-view');
      if (!next || !cur) throw new Error('no list in the response');
      const hadFocus = cur.contains(document.activeElement);
      cur.replaceWith(next);
      // the switch sits inside #fp-view; if a page ever puts it outside, its numbers come along too
      const sw = doc.querySelector('[data-view-switch]'), here = document.querySelector('[data-view-switch]');
      if (sw && here && !next.contains(sw)) here.replaceWith(sw);
      history.replaceState(null, '', href);
      document.dispatchEvent(new CustomEvent('mydash:list-replaced'));
      if (hadFocus) document.querySelector(target)?.focus({ preventScroll: true });
    } catch {
      if (mine === seq) location.href = href;
    }
  }

  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.(LINKS);
    if (!a || !a.href || a.target === '_blank') return;
    if (a.getAttribute('aria-current') === 'page' && a.href === location.href) { e.preventDefault(); return; }
    e.preventDefault();
    go(a);
  });
})();
