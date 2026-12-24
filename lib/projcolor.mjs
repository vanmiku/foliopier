// A project's colour chip: one of eight colours (--fp-p0 … --fp-p7 in static/ds.css). A project gets its colour once, when it
// first appears, and keeps it: state/project-colors.json, { "<project>": 0…7 }. A new project takes the colour its name hashes
// to, unless other colours are used by fewer projects; then it takes one of those, so neighbours in a list seldom look alike.
// Without the file (a project with sessions but no items yet, the tests) the colour is the hash.
import fs from 'node:fs';
import path from 'node:path';

const COLORS = 8;
let FILE = '', MAP = new Map();

// FNV-1a, 32 bit, over the UTF-8 bytes of "foliopier:" + name, modulo 8.
export function projectColorIndex(name) {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from('foliopier:' + String(name ?? ''), 'utf8')) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % COLORS;
}

const valid = i => Number.isInteger(i) && i >= 0 && i < COLORS;
export const projectColor = name => MAP.get(name) ?? projectColorIndex(name);

// The server loads the file once; only it writes it.
export function loadProjectColors(file) {
  FILE = file;
  MAP = new Map();
  try { MAP = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))).filter(([, i]) => valid(i))); } catch {}
}

// projects: every project there is now, the most recently used first (the first one keeps its hash colour, the ones after it make way).
// Colours of deleted projects stay in the file, so a project that comes back looks the same, but they do not count as used.
export function assignProjectColors(projects) {
  const all = [...new Set(projects)];
  const fresh = all.filter(p => !MAP.has(p));
  if (!FILE || !fresh.length) return false;
  const used = Array(COLORS).fill(0);
  for (const p of all) if (MAP.has(p)) used[MAP.get(p)]++;
  for (const p of fresh) {
    const least = Math.min(...used);
    let i = projectColorIndex(p);
    while (used[i] !== least) i = (i + 1) % COLORS;
    used[i]++;
    MAP.set(p, i);
  }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(MAP), null, 2));
    fs.renameSync(tmp, FILE);
  } catch {} // a full or read-only disk: the colours hold until the server restarts
  return true;
}

export const projectChip = (name) => `<i class="fp-pc fp-pc-${projectColor(name)}" aria-hidden="true"></i>`;
