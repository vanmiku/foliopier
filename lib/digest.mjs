// "Read these first" on /today and in the daily summary push: a few of the day's arrivals, each with the reason it was picked.
// Plain rules over what FolioPier already knows (no model call, so it costs nothing and works offline).
export const DIGEST_MAX = 5, DIGEST_MIN = 6;   // a day with fewer arrivals than DIGEST_MIN is short enough to read as it is
const DAY = 86_400_000;

// How much of a project's recent output the user opens: { project: 0..1 }. Projects with fewer than three items say nothing yet.
export function readingHabit(items, { seen, now = Date.now() }) {
  const count = {};
  for (const m of items) {
    if (now - Date.parse(m.updated) > 30 * DAY) continue;
    const c = count[m.project] ||= [0, 0]; c[0]++; if (seen(m) > 0) c[1]++;
  }
  return Object.fromEntries(Object.entries(count).filter(([, [n]]) => n >= 3).map(([p, [n, read]]) => [p, read / n]));
}

// arrivals: the unread items of the period. seen(m): the version read last (0: none). revised(m): the newest version deals with the user's comments.
// → [{ m, why: 'comments' | 'update' | 'plan' | 'project', seen }], best first
export function worthReading(arrivals, { seen, revised, habit = {}, max = DIGEST_MAX }) {
  return arrivals.map(m => {
    const category = m.versions.at(-1).category, had = seen(m), usual = habit[m.project] || 0;
    const reasons = [
      [revised(m), 'comments', 8], [had > 0, 'update', 5], [category === 'plan', 'plan', 3],
      [usual >= .5, 'project', 2 * usual], [category === 'report', '', 1],
    ].filter(([on]) => on);
    return { m, why: reasons[0]?.[1] || '', seen: had, score: reasons.reduce((a, r) => a + r[2], 0) };
  }).filter(x => x.why && x.score >= 2)
    .sort((a, b) => b.score - a.score || Date.parse(b.m.updated) - Date.parse(a.m.updated))
    .slice(0, max).map(({ m, why, seen: had }) => ({ m, why, seen: had }));
}
