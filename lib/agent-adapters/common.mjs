// 各家 agent 的接入适配器（claude.mjs、codex.mjs …）和 integrate.mjs 共用的小工具。
// 单独放一个文件，是为了适配器不用反过来 import integrate.mjs（那会成环）。
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from '../store.mjs';
import { nodePath } from '../sys.mjs';
import { agentIds } from '../agents.mjs';

export const APP = path.join(HOME, 'app');
export const STATE = path.join(HOME, 'state', 'integrations.json');

export const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
export const writeState = s => { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); };
export const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// 钩子（--hooks）：
//   agent-state.mjs：用户发消息时记 busy、答完一轮记 idle、会话关了记 ended（审批答复等 agent 答完这一轮再交给它）
//   agent-ask.mjs：选择题、计划确认、权限确认先交给 mydash 答（lib/prompts.mjs）；超时设得很长，用户可能过很久才答
// node 用 PATH 里的固定路径（Homebrew 的 /opt/homebrew/bin/node 升级后路径不变；见 sys.mjs 的 nodePath）
export const nodeBin = () => nodePath();
export const stateCmd = (st, agent) => `"${nodeBin()}" "${path.join(APP, 'bin', 'agent-state.mjs')}" ${st}${agent ? ' ' + agent : ''}`;
export const askCmd = agent => `"${nodeBin()}" "${path.join(APP, 'bin', 'agent-ask.mjs')}" ${agent}`;
export const ASK_TIMEOUT = 86400;

// 只认这一份安装的钩子（命令里是这份安装的 app 目录）：另一份安装（比如试装）卸载时，不会把主安装的钩子一起删掉。
// 命令长什么样：agent-state.mjs 后面跟「事件词」，再跟可选的 agent id；agent-ask.mjs 后面只跟 agent id。
// agent id 取自登记表（agents.mjs），所以新接入一家 agent，它的钩子自动被认出来，不用改这里。
export const isOurHook = h => {
  const cmd = String(h?.command || '');
  if (!cmd.includes(path.join(APP, 'bin') + path.sep)) return false;
  const ids = agentIds().map(id => id.replace(/[^\w-]/g, '\\$&')).join('|');
  return new RegExp(`agent-state\\.mjs"? [a-z][\\w-]*(?: (?:${ids}))?$`).test(cmd) || new RegExp(`agent-ask\\.mjs"? (?:${ids})$`).test(cmd);
};
// 匹配规则、命令（含 node 路径）、超时、提示语都对得上才算装好了：换了版本或换了 node 的位置，就重新写
export const sameHook = (g, x) => (g.matcher || undefined) === (x.matcher || undefined)
  && (g.hooks || []).some(h => h.command === x.command && h.timeout === x.timeout && (h.statusMessage || undefined) === (x.statusMessage || undefined));
export const hasOurHooks = (j, list) => list.every(x => (j.hooks?.[x.event] || []).some(g => sameHook(g, x)));
// 删掉我们的钩子。只删因此变空的组和事件：用户自己原来就空着的组、hooks: {} 都留着
export function dropOurHooks(j, { removeEmptyKey = false } = {}) {
  for (const ev of Object.keys(j.hooks || {})) {
    if (!Array.isArray(j.hooks[ev])) continue;
    const had = j.hooks[ev].some(g => (g.hooks || []).some(isOurHook));
    if (!had) continue;
    j.hooks[ev] = j.hooks[ev].flatMap(g => { const ours = (g.hooks || []).some(isOurHook); const rest = (g.hooks || []).filter(h => !isOurHook(h)); return ours && !rest.length ? [] : [ours ? { ...g, hooks: rest } : g]; });
    if (!j.hooks[ev].length) delete j.hooks[ev];
  }
  if (j.hooks && !Object.keys(j.hooks).length && removeEmptyKey) delete j.hooks;
}
const hookEntry = x => ({ type: 'command', command: x.command, timeout: x.timeout, ...(x.statusMessage ? { statusMessage: x.statusMessage } : {}) });
const hookGroup = x => ({ ...(x.matcher ? { matcher: x.matcher } : {}), hooks: [hookEntry(x)] });
// 写进（或更新）我们的钩子：已经有的组原地替换，不挪位置。Codex 的信任是按「事件:组序号:钩子序号」记的，
// 先删后加会把用户排在后面的钩子挪到前一个位置，信任就对不上了。skip：不要再加回来的（用户自己删掉的）
export function addOurHooks(j, list, { skip = new Set() } = {}) {
  j.hooks = j.hooks || {};
  const events = new Set([...Object.keys(j.hooks), ...list.map(x => x.event)]);
  for (const ev of events) {
    const groups = Array.isArray(j.hooks[ev]) ? j.hooks[ev] : [];
    const want = list.filter(x => x.event === ev && !skip.has(x.event));
    let wi = 0; const out = [];
    for (const g of groups) {
      const ours = (g.hooks || []).filter(isOurHook);
      if (!ours.length) { out.push(g); continue; }
      const rest = (g.hooks || []).filter(h => !isOurHook(h));
      if (!rest.length && wi < want.length) { out.push(hookGroup(want[wi++])); continue; }  // 只装着我们的那个组：原地换成新的
      if (rest.length) out.push({ ...g, hooks: rest });  // 和用户的钩子混在一个组里（很少见）：拿出来，下面单独加一组
    }
    for (; wi < want.length; wi++) out.push(hookGroup(want[wi]));
    if (out.length) j.hooks[ev] = out; else delete j.hooks[ev];
  }
}
// 改 JSON 文件时照原来的缩进和末尾换行写回，卸载后能和原文件一样
export function writeJsonLike(file, obj, raw) {
  const indent = (/\n([ \t]+)"/.exec(raw || '') || [, '  '])[1];
  const tail = raw != null && !raw.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(file, JSON.stringify(obj, null, indent) + tail);
}
