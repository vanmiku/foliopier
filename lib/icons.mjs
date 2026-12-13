// Icons are written into a page once, as <symbol>s in a hidden sprite (spriteHtml(), emitted by layout()), and every use
// is a tiny <svg class="ic"><use href="#…"/></svg>. Before, each use repeated its whole path: the Codex mark alone was
// 1.5 KB x hundreds of rows. Leaf module (no imports from views/shell/arrivals) so all three can register symbols.
//
// The sprite always carries every registered symbol. HTML fragments the browser fetches and swaps in (live refresh,
// in-place list views, the sidebar) use icons the first render may not have needed, and they can only rely on the
// page's own sprite.
import crypto from 'node:crypto';

const REG = new Map();   // id -> { body, vb }
const hashId = (vb, body) => 'fp_' + crypto.createHash('sha1').update(vb + '\0' + body).digest('hex').slice(0, 6);

// Register a symbol and return its id. Same drawing twice gives the same id. `name` gives a readable id for the marks
// other code refers to (agent marks); everything else is named by a hash of its drawing.
export function symbol(body, { vb = '0 0 24 24', name = '' } = {}) {
  const id = name ? `fp_${name}` : hashId(vb, body);
  const prev = REG.get(id);
  if (prev && (prev.body !== body || prev.vb !== vb)) throw new Error(`icon id ${id} registered twice with different drawings`);
  REG.set(id, { body, vb });
  return id;
}

// The <svg> markup for one use. cls is the extra class names (`i-chatgpt`, `pin`); sizing and colour stay in CSS (.ic).
// No viewBox on the outer <svg>: the <symbol> carries it and scales to the size CSS gives the icon.
export function useIcon(id, cls = '') {
  return `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#${id}"/></svg>`;
}
// Register and use in one go, the way the old `svg(d, cls)` helpers worked
export function iconSvg(body, cls = '', opts) {
  const id = symbol(body, opts);
  return useIcon(id, cls);
}

// Ids use an underscore: the Markdown heading slugger (lib/render.mjs) only keeps letters, digits and hyphens, so it can
// never produce `fp_…` and a heading can never collide with a symbol, gradient or mask id in the same document.
//
// Colour rule: UI colours come only from the ds.css variables, and the line icons take currentColor. The one exception is
// brand artwork: the Antigravity mark is a multi-colour logo, so its gradient stops are literal colours below (they are the
// logo's own colours, they do not change with the theme, and nothing else may use them).
// Gradients and the mask the multi-colour Antigravity mark needs live here once, with fixed ids: the mark is a single
// <symbol> however many times a page uses it, so the ids can never collide.
const DEFS = '<linearGradient id="fp_agy_blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3588FE"/><stop offset="1" stop-color="#5BA2F8"/></linearGradient>'
  + '<linearGradient id="fp_agy_rainbow" x1="0" y1="0" x2="1" y2="0"><stop offset=".25" stop-color="#7CC56A"/><stop offset=".4" stop-color="#D9C23A"/><stop offset=".5" stop-color="#F5812C"/><stop offset=".62" stop-color="#F8543C"/><stop offset=".74" stop-color="#E65C64"/><stop offset=".86" stop-color="#8A88D6"/></linearGradient>'
  + '<linearGradient id="fp_agy_fade" x1="0" y1="0" x2="0" y2="1"><stop offset=".02" stop-color="#fff"/><stop offset=".22" stop-color="#fff" stop-opacity=".85"/><stop offset=".42" stop-color="#fff" stop-opacity="0"/></linearGradient>'
  + '<mask id="fp_agy_mask" maskContentUnits="objectBoundingBox" x="0" y="0" width="1" height="1"><rect width="1" height="1" fill="url(#fp_agy_fade)"/></mask>';

let cached = { size: -1, html: '' };
// The hidden sprite. Put it first in <body>. It is sized 0x0 rather than display:none: some browsers do not resolve
// gradients and masks that live inside a display:none <svg>.
export function spriteHtml() {
  if (cached.size !== REG.size) {
    const syms = [...REG].map(([id, { body, vb }]) => `<symbol id="${id}" viewBox="${vb}">${body}</symbol>`).join('');
    cached = { size: REG.size, html: `<svg class="fp-sprite" id="fp_sprite" width="0" height="0" aria-hidden="true" focusable="false"><defs>${DEFS}</defs>${syms}</svg>` };
  }
  return cached.html;
}

// The sprite for one HTML fragment only: the symbols the fragment refers to, with the gradients when it uses the Antigravity mark.
// For a tab opened before icons moved into a sprite (its script cannot fetch one): the fragment brings what it needs. It carries no id,
// so it is never taken for the page's own #fp_sprite.
export function spriteFor(html) {
  const ids = new Set([...String(html).matchAll(/href="#(fp_[A-Za-z0-9_]+)"/g)].map(m => m[1]));
  const syms = [...REG].filter(([id]) => ids.has(id)).map(([id, { body, vb }]) => `<symbol id="${id}" viewBox="${vb}">${body}</symbol>`).join('');
  return syms ? `<svg class="fp-sprite" width="0" height="0" aria-hidden="true" focusable="false"><defs>${DEFS}</defs>${syms}</svg>` : '';
}
