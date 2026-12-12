// A project's colour chip: one of eight colours (--fp-p0 … --fp-p7 in static/ds.css), chosen from the project name so it
// stays the same on every page, device and restart. FNV-1a, 32 bit, over the UTF-8 bytes of "foliopier:" + name, modulo 8.
export function projectColorIndex(name) {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from('foliopier:' + String(name ?? ''), 'utf8')) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 8;
}

export const projectChip = (name) => `<i class="fp-pc fp-pc-${projectColorIndex(name)}" aria-hidden="true"></i>`;
