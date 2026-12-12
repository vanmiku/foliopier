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
// 读我们要改的配置文件（规则文件、hooks.json、Claude 的 settings.json）只用这一个：只有 ENOENT 算「没有这个文件」，
// 其余任何错误（权限、是个目录、路径中间不是目录、链接绕圈…）都是 unreadable：不能当成空文件、也不能当成「没有」。
// 返回 { state: 'missing' | 'ok' | 'unreadable', text?, error? }；unreadable 的文件这一步不写、记录留着
let configReader = null;
export const setConfigReaderForTests = fn => { configReader = fn; }; // 测试里让某一次读失败：fn(file, realRead) → 读取结果；null 还原
// 光有 ENOENT 还不能说明文件只是「没有」：Windows 读 <某个文件>\hooks.json 报的是 ENOENT，不是 ENOTDIR。
// 所以 ENOENT 时再看路径上最近的、存在的那一级：是目录才算 missing；是文件（或者看不了）就是 unreadable
function blockedAncestor(file) {
  for (let p = path.dirname(path.resolve(file)); ; p = path.dirname(p)) {
    let st;
    try { st = fs.statSync(p); } catch (e) {
      if (e.code === 'ENOENT' && path.dirname(p) !== p) continue; // 这一级也没有：再往上看
      return e.code || 'unreadable';
    }
    return st.isDirectory() ? null : 'ENOTDIR';
  }
}
function realRead(file) {
  try { return { state: 'ok', text: fs.readFileSync(file, 'utf8') }; } catch (e) {
    const error = e.code === 'ENOENT' ? blockedAncestor(file) : e.code || String(e.message);
    return error ? { state: 'unreadable', error } : { state: 'missing' };
  }
}
export const readConfigFile = file => (configReader ? configReader(file, realRead) : realRead(file));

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
// 开头有 UTF-8 BOM 的文件照样能读（JSON.parse 自己不认 BOM），写回时 BOM 和换行风格（CRLF）都保留
export const parseJsonFile = raw => JSON.parse(String(raw).replace(/^\uFEFF/, ''));
export function writeJsonLike(file, obj, raw) {
  const bom = raw != null && raw.charCodeAt(0) === 0xFEFF ? '\uFEFF' : '';
  const body = raw == null ? raw : raw.slice(bom.length);
  const indent = (/\n([ \t]+)"/.exec(body || '') || [, '  '])[1];
  const tail = body != null && !body.endsWith('\n') ? '' : '\n';
  let out = JSON.stringify(obj, null, indent) + tail;
  if (body && body.includes('\r\n')) out = out.replace(/\n/g, '\r\n');
  fs.writeFileSync(file, bom + out);
}

// ---------- 钩子文件的读写方式（codec），按适配器的 hookFile 选 ----------
// integrate.mjs 只通过 codec 看钩子文件，不关心里面的形状：
//   has(j, list)                 list 里的钩子是不是都已经装好
//   add(j, list, { skip })       写进（或更新）我们的钩子；skip：不要再加回来的事件（用户自己删掉的）
//   drop(j, { removeEmptyKey })  只删我们的；removeEmptyKey：删空后连放钩子的那个键一起删（那个键是我们新建的）
//   ours(j)                      文件里我们的每一条钩子（handler 对象），doctor 查它指向的文件还在不在
//   events(j)                    文件里现在有我们钩子的事件名（Set）
//   rootKeyExists(j)             放钩子的那个键原来有没有（没有的话是我们建的，撤销时要删）
//   usable(j, list)              形状对得上，我们能放心写（list：要装的钩子；我们要用的事件，值不是列表的话就不动这个文件）
//   drop 的 events：只在这些事件里找我们的钩子
//   add 返回这次新建的事件名（没有这个概念的 codec 返回 undefined）；drop 的 createdEvents：只删这些事件，删空才删
// claude-settings 和 codex-hooks 是同一种形状：{ hooks: { 事件: [ { matcher?, hooks: [ … ] } ] } }（上面几个函数，一字没改）。
// antigravity-hooks：顶层是一个个钩子组的名字，只有 "foliopier" 这一组是我们的，别的组一字不动：
//   { foliopier: { SessionStart: [ handler ], PreToolUse: [ { matcher, hooks: [ handler ] } ] } }
//   SessionStart / PreInvocation / PostInvocation / Stop 是扁平的 handler 列表，PreToolUse / PostToolUse 是 { matcher, hooks } 的列表
const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const nestedCodec = {
  has: hasOurHooks,
  add: addOurHooks,
  drop: dropOurHooks,
  ours: j => Object.values(j.hooks || {}).flatMap(groups => (Array.isArray(groups) ? groups : []).flatMap(g => (g.hooks || []).filter(isOurHook))),
  events: j => new Set(Object.entries(j.hooks || {}).filter(([, gs]) => Array.isArray(gs) && gs.some(g => (g.hooks || []).some(isOurHook))).map(([ev]) => ev)),
  rootKeyExists: j => Boolean(j.hooks),
  usable: j => isObj(j),
};

export const NAMED_SET = 'foliopier';
const GROUPED_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const setOf = j => (isObj(j) && isObj(j[NAMED_SET]) ? j[NAMED_SET] : {});
const listOf = (set, ev) => (Array.isArray(set[ev]) ? set[ev] : []);
// 一条列表项里的 handler：分组事件是 { matcher, hooks: [...] }，其余事件列表项本身就是 handler
const handlersOf = (ev, e) => (GROUPED_EVENTS.has(ev) ? (isObj(e) && Array.isArray(e.hooks) ? e.hooks : []) : [e]);
const hasOurs = (ev, e) => handlersOf(ev, e).some(h => isOurHook(h));
const sameFlat = (e, x) => isObj(e) && e.command === x.command && e.timeout === x.timeout && (e.statusMessage || undefined) === (x.statusMessage || undefined);
const entryFor = x => (GROUPED_EVENTS.has(x.event) ? hookGroup(x) : hookEntry(x));
const namedCodec = {
  has: (j, list) => list.every(x => listOf(setOf(j), x.event).some(e => (GROUPED_EVENTS.has(x.event) ? isObj(e) && sameHook(e, x) : sameFlat(e, x)))),
  add(j, list, { skip = new Set() } = {}) {
    const createdSet = !isObj(j[NAMED_SET]);
    const set = createdSet ? (j[NAMED_SET] = {}) : j[NAMED_SET];
    const createdEvents = [];
    // 只动我们要装的事件；组里用户自己的别的事件（哪怕是空列表）原样不动
    for (const ev of new Set(list.map(x => x.event))) {
      const had = Object.hasOwn(set, ev);
      const entries = listOf(set, ev);
      const want = list.filter(x => x.event === ev && !skip.has(x.event));
      let wi = 0; const out = [];
      for (const e of entries) {
        if (!hasOurs(ev, e)) { out.push(e); continue; }
        if (!GROUPED_EVENTS.has(ev)) { if (wi < want.length) out.push(entryFor(want[wi++])); continue; } // 扁平列表里我们的那条：原地换成新的，多出来的删掉
        const rest = e.hooks.filter(h => !isOurHook(h));
        if (!rest.length && wi < want.length) { out.push(entryFor(want[wi++])); continue; }
        if (rest.length) out.push({ ...e, hooks: rest }); // 和用户的钩子混在一个组里（很少见）：拿出来，下面单独加一组
      }
      for (; wi < want.length; wi++) out.push(entryFor(want[wi]));
      if (out.length || had) set[ev] = out; // 原来就有的事件键留着（哪怕空了）；是不是我们新建的，记在 createdEvents 里
      if (out.length && !had) createdEvents.push(ev);
    }
    if (createdSet && !Object.keys(set).length) delete j[NAMED_SET];
    return createdEvents;
  },
  drop(j, { removeEmptyKey = false, createdEvents, events } = {}) {
    if (!isObj(j) || !isObj(j[NAMED_SET])) return;
    const set = j[NAMED_SET];
    // events：只看我们装过的那些事件（组里别的事件连看都不看）
    for (const ev of Object.keys(set)) {
      if (Array.isArray(events) && !events.includes(ev)) continue;
      if (!Array.isArray(set[ev]) || !set[ev].some(e => hasOurs(ev, e))) continue;
      set[ev] = GROUPED_EVENTS.has(ev)
        ? set[ev].flatMap(g => { if (!hasOurs(ev, g)) return [g]; const rest = g.hooks.filter(h => !isOurHook(h)); return rest.length ? [{ ...g, hooks: rest }] : []; })
        : set[ev].filter(e => !isOurHook(e));
      // 删空的事件键：只删这份安装新建的（记录里没有这个名单的老记录，照旧都删）
      if (!set[ev].length && (!Array.isArray(createdEvents) || createdEvents.includes(ev))) delete set[ev];
    }
    if (!Object.keys(set).length && removeEmptyKey) delete j[NAMED_SET];
  },
  ours: j => Object.entries(setOf(j)).flatMap(([ev, entries]) => (Array.isArray(entries) ? entries : []).flatMap(e => handlersOf(ev, e).filter(h => isOurHook(h)))),
  events: j => new Set(Object.entries(setOf(j)).filter(([ev, es]) => Array.isArray(es) && es.some(e => hasOurs(ev, e))).map(([ev]) => ev)),
  rootKeyExists: j => isObj(j) && isObj(j[NAMED_SET]),
  usable: (j, list = []) => isObj(j) && (!(NAMED_SET in j) || (isObj(j[NAMED_SET]) && list.every(x => !Object.hasOwn(j[NAMED_SET], x.event) || Array.isArray(j[NAMED_SET][x.event])))),
};
const CODECS = { 'claude-settings': nestedCodec, 'codex-hooks': nestedCodec, 'antigravity-hooks': namedCodec };
export const codecFor = hookFile => {
  if (!Object.hasOwn(CODECS, hookFile)) throw new Error(`unknown hook file kind: ${hookFile}`);
  return CODECS[hookFile];
};
