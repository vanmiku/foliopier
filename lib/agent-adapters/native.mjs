// The agents whose own window asks questions and approvals (caps 'native'), as the server uses them:
//   createWatch({ owner, onChange, onCreated, log })   mirrors what waits there: { start, stop, tick, ending(p), outage() }
//   deliver(p, answer, { authorize })                  one web answer to that exact request: { source: 'web' | 'native' | 'changed' | 'missing', ended? } or throws { reason, sent, code }
import { createAntigravityWatch } from '../antigravity-watch.mjs';
import { deliver as antigravityDeliver } from '../antigravity-questions.mjs';
import { createOpencodeWatch } from '../opencode-watch.mjs';
import { deliver as opencodeDeliver } from '../opencode-questions.mjs';

const BRIDGES = {
  antigravity: { createWatch: createAntigravityWatch, deliver: antigravityDeliver },
  opencode: { createWatch: createOpencodeWatch, deliver: opencodeDeliver },
};
export function startNativeWatches(options) {
  const watches = Object.fromEntries(Object.entries(BRIDGES).map(([id, b]) => [id, b.createWatch(options)]));
  for (const w of Object.values(watches)) w.start();
  return watches;
}
export const nativeDeliver = tool => BRIDGES[tool].deliver;
