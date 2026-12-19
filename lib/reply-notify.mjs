// 「回复完了」通知：从别的设备（中转或 tailnet）给 agent 发了消息，agent 这一轮答完（钩子写 idle）后推一条。
// 登记在 state/reply-watch.json，最多 20 条，同一个会话只留最新的一条；agent 的状态在 state/agents/<id>.json。
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from './store.mjs';
import { t } from './i18n.mjs';
import { agentInfo } from './agents.mjs';
import { maySendInstantly } from './notification-rules.mjs';
import { isMuted } from './quiet.mjs';
import { sendPush } from './notify.mjs';

const FILE = path.join(HOME, 'state', 'reply-watch.json');
const AGENTS_DIR = path.join(HOME, 'state', 'agents');
const ID_RE = /^[\w-]{6,100}$/;
const MAX_WATCHES = 20;
const TTL = 2 * 3600_000;

// 只有别的设备发来的才需要通知：lan 发不了消息，local 人就在电脑前
export const shouldWatch = where => where === 'relay' || where === 'tailnet';

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const list = Array.isArray(j) ? j : Array.isArray(j?.watches) ? j.watches : [];
    return list
      .filter(w => w && typeof w.id === 'string' && w.id && Number.isFinite(Number(w.sentAt)))
      .map(w => ({ id: w.id, agent: String(w.agent || ''), project: String(w.project || ''), sentAt: Number(w.sentAt) }));
  } catch { return []; }
}
function save(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ watches: list }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

export function watchReply({ id, agent = '', project = '', sentAt = Date.now() } = {}) {
  if (typeof id !== 'string' || !id) return;
  const at = Number.isFinite(Number(sentAt)) ? Number(sentAt) : Date.now();
  const list = load().filter(w => w.id !== id);
  list.push({ id, agent: String(agent || ''), project: String(project || ''), sentAt: at });
  save(list.slice(-MAX_WATCHES));
}
export const hasWatches = () => load().length > 0;

function readAgentState(id) {
  if (!ID_RE.test(String(id || ''))) return null;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(AGENTS_DIR, `${id}.json`), 'utf8'));
    if (!s || typeof s !== 'object') return null;
    return { state: s.state, at: s.at };
  } catch { return null; }
}

let queue = Promise.resolve();
export function checkReplies(opts = {}) {
  const run = queue.then(() => checkRepliesNow(opts));
  queue = run.then(() => {}, () => {});
  return run;
}
async function checkRepliesNow({ now = Date.now(), stateOf = readAgentState, notify = sendPush } = {}) {
  const list = load();
  if (!list.length) return 0;
  let sent = 0;
  const keep = [], due = [];
  for (const w of list) {
    let st = null;
    try { st = stateOf(w.id); } catch {}
    if (st?.state === 'ended') continue;
    if (now - w.sentAt > TTL) continue;
    if (st?.state === 'idle' && Date.parse(st.at) > w.sentAt) {
      if (!isMuted(w.project) && maySendInstantly('publication', w.project)) due.push(w);
      continue;
    }
    keep.push(w);
  }
  if (keep.length !== list.length) save(keep);
  for (const w of due) {
    const agent = agentInfo(w.agent)?.name || w.agent || t('Agent');
    try {
      await notify({ title: t('{agent} replied', { agent }), body: w.project || '', path: '/sessions/' + encodeURIComponent(w.id) });
      sent++;
    } catch {}
  }
  return sent;
}
