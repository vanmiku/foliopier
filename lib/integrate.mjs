// 把 mydash 接进 Claude Code / Codex 等 agent，让以后的会话自己会发布：
//   1. 全局说明（~/.claude/CLAUDE.md、~/.codex/AGENTS.md）里加两小段规则：发布（mydash:begin/end）和
//      要用户拍板、动手的事交给 mydash（mydash:decide:begin/end：选择题、审批单、待办、提问）。用户自己写过的就不加
//   2. skill：链接到安装目录里的 skills/mydash
//   3. 权限：Claude Code 的 settings.json 放行 mydash 的几条只读/发布命令；Codex 用 rules 让它们在沙盒外运行
//      （Codex 默认沙盒不让写 ~/.mydash、也不让连 127.0.0.1，不放行的话每次发布都会失败）
//   4. 钩子（默认装，--no-hooks 不装）：记下 agent 忙不忙、回复末尾用文字提问时让它改用选择题（bin/agent-state.mjs），
//      选择题、计划确认、权限确认交给 mydash（bin/agent-ask.mjs）
// 全部可撤销：--remove 只删自己加的东西（settings.json 里加了哪几条记在 state/integrations.json）。
// 更新（setup install）时 refresh() 把以前装过的这些刷新到当前版本；doctor 用 hookHealth() 查钩子齐不齐、Codex 信任了没有。
//
// 这个文件只管"所有 agent 都一样"的流程；每家不一样的东西（目标路径、钩子清单、放行规则、Codex 的钩子信任）
// 在 lib/agent-adapters/<id>.mjs，登记表在 agents.mjs。这里不再有 `claude ? … : codex`。
import fs from 'node:fs';
import path from 'node:path';
import { t, lang } from './i18n.mjs';
import { integratableAgents, agentInfo } from './agents.mjs';
import { adapterFor } from './agent-adapters/index.mjs';
import { APP, STATE, readState, writeState, readConfigFile, writeJsonLike, parseJsonFile, codecFor } from './agent-adapters/common.mjs';

export { APP };
// Codex 钩子的信任（网页上的「允许」、首页的待办数、指纹算法）：给别的文件 import 用
export { codexHookHash, trustCodexHooks, codexTrustPending } from './agent-adapters/codex.mjs';
const BEGIN = '<!-- mydash:begin -->', END = '<!-- mydash:end -->';
const DBEGIN = '<!-- mydash:decide:begin -->', DEND = '<!-- mydash:decide:end -->';

const RULE = {
  en: `## Publish deliverables to FolioPier AI
When you produce something the user should look at (a plan, report, comparison, screenshots, charts, tables, PDFs, HTML previews, Word or Excel files), publish it with \`foliopier publish\` and put the URL it prints in your reply, instead of only giving a local path. Details: the \`foliopier\` skill, or \`foliopier publish --help\`.
- Changed it and publishing again: reuse its \`--slug\` (it becomes v2, v3). Different things get different slugs.
- Do not pass \`--project\`: the project is the folder the session started in, detected automatically.
- Before revising something you published, run \`foliopier feedback\` for the user's comments; publish the fix with \`--resolves <id>\`.`,
  zh: `## 中间产物发到 FolioPier AI
生成了需要用户看的东西（方案、报告、对比分析、截图、图表、表格、PDF、网页预览、Word / Excel 等），用 \`foliopier publish\` 发布，汇报时附上它打印的网址，不要只给本地路径。详细用法见 FolioPier AI skill 或 \`foliopier publish --help\`。
- 同一个东西改了再发，用同一个 \`--slug\`（会变成 v2、v3）；不同的东西用不同的 slug。
- 不要传 \`--project\`：项目 = 会话启动时所在的文件夹，会自动识别。
- 改已经发布过的东西之前，先运行 \`foliopier feedback\` 看用户的批注；改完发布时加 \`--resolves <id>\`。`,
};

export function agentHomes() {
  return Object.fromEntries(integratableAgents().map(id => [id, adapterFor(id).home()]));
}
// 这家 agent 要接入的每个配置目录。大多数只有一个；adapter.homes() 给出好几个的（WorkBuddy 国内版和国际版各有一个），每个目录各走一遍
// 同样的流程，记录也各存各的（state/integrations.json 里的 key，第一个就是 agent 的 id）。对外只有一家：下面几个导出函数把结果合起来
export const agentPlaces = agent => { const adapter = adapterFor(agent); return adapter.homes ? adapter.homes() : [{ key: agent, base: adapter.home() }]; };
const targetsAt = (agent, place) => adapterFor(agent).targets(place.base);
// 默认看配置目录在不在；Antigravity 看它的数据目录
const presentAt = (adapter, tg) => (adapter.present ? adapter.present(tg) : fs.existsSync(tg.base));
// 装了的那几处；一处都没装，就当是第一处（用户点名要接的时候照接）
function livePlaces(agent) {
  const all = agentPlaces(agent), adapter = adapterFor(agent);
  if (all.length < 2) return all;
  const here = all.filter(p => presentAt(adapter, targetsAt(agent, p)));
  return here.length ? here : all.slice(0, 1);
}

const markRe = (b, e) => new RegExp(`(?:\\r?\\n)?${b}[\\s\\S]*?${e}(?:\\r?\\n)?`);
const blockRe = markRe(BEGIN, END), decideRe = markRe(DBEGIN, DEND);
// 精确版：只含标记块本身和它后面的一个换行（LF 或 CRLF）；前面的分隔符另外记（rec.docSeps），撤销时原样拿掉
const exactRe = (b, e) => new RegExp(`${b}[\\s\\S]*?${e}(?:\\r?\\n)?`);
// 老段（legacy）只有一个判断，接入、更新、撤销都用它：这一段前面补的分隔符没记在 rec.docSeps 里（不管记录里有没有 blocks），
// 就是升级前接入的，照老办法改和撤（LF，不改成 CRLF）。往文件里补一段时，文件里已经有老段的，补的这段也照老办法
const legacyBlock = (rec, id) => !(rec.docSeps && Object.hasOwn(rec.docSeps, id));
const hasLegacyBlock = (rec, text) => [['publish', blockRe], ['decide', decideRe]].some(([id, re]) => re.test(text) && legacyBlock(rec, id));
const eolOf = s => (s.includes('\r\n') ? '\r\n' : '\n');
const withEol = (text, eol) => (eol === '\n' ? text : text.replace(/\n/g, eol));
// 两段规则：发布；要用户拍板、动手的事（只做发布和看会话的 agent 没有这一段）。用户自己写过的（own）就不再加
// tg.doc 没有的（OpenClaw、Grok Build：只链 skill，不写规则）：一段也没有，规则这一项记 'n/a'
const BLOCKS = (agent, tg) => !tg.doc ? [] : [
  { id: 'publish', re: blockRe, ex: exactRe(BEGIN, END), own: /(?:mydash|foliopier) publish/, text: () => `${BEGIN}\n${RULE[lang()] || RULE.en}${adapterFor(agent).publishNote ? `\n${adapterFor(agent).publishNote(lang())}` : ''}\n${END}\n`,
    detail: () => t('a short rule: publish deliverables with FolioPier AI and report the URL'), ownDetail: () => t('already mentions foliopier publish; left as is') },
  { id: 'decide', re: decideRe, ex: exactRe(DBEGIN, DEND), own: /(?:mydash|foliopier) (approvals|ask)\b/, text: () => `${DBEGIN}\n${adapterFor(agent).decideText(lang())}\n${DEND}\n`,
    detail: () => t('a short rule: choices, approval forms and to-dos for the user go through FolioPier AI'), ownDetail: () => t('already mentions foliopier approvals or foliopier ask; left as is') },
].filter(b => b.id !== 'decide' || adapterFor(agent).decideText);
// 没有钩子可装的 agent（adapter 没写 hookFile）：一个钩子也没有，状态是 'n/a'
const hookless = adapter => !adapter.hookFile;
function blockState(text, b) {
  if (text === undefined) return 'unreadable';
  if (text == null) return 'missing-file';
  if (b.re.test(text)) return 'block';
  if (b.own.test(text.replace(blockRe, '').replace(decideRe, ''))) return 'own-rule'; // 用户自己写过：不再重复加
  return 'none';
}
function linkState(link) {
  let st; try { st = fs.lstatSync(link); } catch { return 'none'; }
  if (!st.isSymbolicLink()) return 'other';
  const ours = path.join(APP, 'skills', 'mydash');
  // 先比链接本身写的目标：安装目录已经删了、链接断了，也认得出是我们的
  if (path.resolve(path.dirname(link), fs.readlinkSync(link)) === ours) return 'ours';
  try { return fs.realpathSync(link) === fs.realpathSync(ours) ? 'ours' : 'other'; } catch { return 'other'; }
}

// 这家 agent 只准写自己配置目录里的文件时（adapter.confineWrites）：文件是指到目录外面的链接（比如 GEMINI.md 链到 Gemini CLI 的规则）就不顺着它写
// 路径上从目标一直到配置目录的每一级：只要是链接，就必须能解开（realpath 成功）、解开后在配置目录里面；解不开的（断了的、绕圈的、经过别的目录链接绕出去的）一律不写。
// 不用路径字符串去推测（'sub/../new' 这类写法在 sub 是链接时意思完全不同）。没有链接、文件还不存在：没问题，照常新建
// 配置目录本身也算：它（或者它路径上最近的、已经存在的那一级）是解不开的链接（断了、绕圈、读不了），就什么都不写；解得开，就拿它的真实路径来比
// 返回配置目录的真实路径；解不开返回 null。还不存在的部分（没有链接）照字面接在后面
function realHome(base) {
  const rest = [];
  for (let p = path.resolve(base); ; p = path.dirname(p)) {
    try { fs.lstatSync(p); } catch (e) {
      if ((e.code === 'ENOENT' || e.code === 'ENOTDIR') && path.dirname(p) !== p) { rest.unshift(path.basename(p)); continue; }
      return null;
    }
    try { return path.join(fs.realpathSync(p), ...rest); } catch { return null; }
  }
}
function linkEscapes(file, base, root) {
  const inside = real => { const rel = path.relative(root, real); return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)); };
  for (let p = file; ; p = path.dirname(p)) {
    const rel = path.relative(path.resolve(base), p);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false; // 到配置目录了（配置目录本身在 realHome 里查过）
    let st; try { st = fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; return true; } // 不存在：看上一级；别的错误：不动它
    if (st.isSymbolicLink()) { let real; try { real = fs.realpathSync(p); } catch { return true; } if (!inside(real)) return true; }
  }
}
// 这个文件为什么不能写（null：可以写）。只对 adapter.confineWrites 的 agent（Antigravity）查；Claude / Codex 的用户常把 CLAUDE.md、AGENTS.md 链到自己的 dotfiles，照旧
function blockWhy(adapter, tg, file) {
  if (!adapter.confineWrites) return null;
  const root = realHome(tg.base);
  if (root == null) return t('is a link that cannot be resolved, so FolioPier AI does not write anything inside it');
  return linkEscapes(file, tg.base, root) ? t('is a link that does not lead to a file inside {dir}, so FolioPier AI does not write through it', { dir: tg.base }) : null;
}
// status / doctor 里列出来的：配置目录本身解不开就只列它；不然列指到目录外的那几个（规则文件、钩子文件、放技能的文件夹）
function blockedFiles(adapter, tg) {
  if (!adapter.confineWrites) return [];
  if (realHome(tg.base) == null) return [{ file: tg.base, why: blockWhy(adapter, tg, tg.base) }];
  return [tg.doc, tg.hooks, path.dirname(tg.skill)].filter(Boolean).map(file => ({ file, why: blockWhy(adapter, tg, file) })).filter(x => x.why);
}

// 一次接入 / 撤销 / 更新（一次运行）里所有配置文件都经这里读。某个文件读不了（或者在要紧的地方坏了：不是合法 JSON、结构不对），
// 这次运行剩下的步骤就再也不碰它：之后对它的每次读都当成读不了，写它的步骤不执行，依赖它的记录也不改。
// 每一步的 apply(io) 只做文件操作：成功时返回一个改记录的函数（或者 true），失败返回 null；记录只在这一步真的写成功以后才改
function runIO() {
  const failed = new Set(); const key = f => path.resolve(f);
  return {
    read(f) {
      if (failed.has(key(f))) return { state: 'unreadable', error: 'failed earlier in this run' };
      const rd = readConfigFile(f); if (rd.state === 'unreadable') failed.add(key(f)); return rd;
    },
    fail(f) { failed.add(key(f)); },
    ok: f => !failed.has(key(f)),
  };
}
// 每一步自己兜住自己的失败：读不了、坏了（返回 null）或者写的时候出错（抛出，比如 EACCES），这个文件这次运行里就不再碰，
// 这一步也不改记录；别的步骤照常做，做成了的记录最后照样存下来。没有异常会跑出某一步。
// 没做成的步骤在返回的计划里改成 skip，写明「读写失败，原样留着」
function runSteps(plan, io) {
  for (const step of plan) {
    if (!step.apply) continue;
    let done = null; // null：没做成；undefined / true：做成了、不用改记录；函数：做成了，改记录
    if (!step.file || io.ok(step.file)) { // 这次运行里这个文件已经出过问题：不再碰
      try { done = step.apply(io); } catch { done = null; }
    }
    if (done === null) {
      if (step.file) io.fail(step.file);
      step.action = 'skip'; step.detail = t('could not be read or written; left as is');
      continue;
    }
    if (typeof done === 'function') done();
  }
}
// 钩子文件现在是什么样：missing 没有这个文件 · ok · unparseable 不是合法 JSON（带 BOM 的也能读）· unusable 结构和我们要的对不上 · unreadable 读的时候出错（权限、是个目录…）
// io：一次运行里读（读不了、坏了的都记成这次不再碰）；status / doctor 不传，直接读
function readHooks(codec, f, list, io) {
  const rd = io ? io.read(f) : readConfigFile(f);
  const bad = kind => { io?.fail(f); return kind; };
  if (rd.state === 'missing') return { raw: null, j: {}, kind: 'missing' };
  if (rd.state === 'unreadable') return { raw: null, j: {}, kind: 'unreadable' };
  const raw = rd.text;
  let j; try { j = parseJsonFile(raw); } catch { return { raw, j: {}, kind: bad('unparseable') }; }
  return { raw, j, kind: codec.usable(j, list) ? 'ok' : bad('unusable') };
}
const isBroken = kind => kind !== 'ok' && kind !== 'missing';
const brokenDetail = kind => (kind === 'unparseable' ? t('not valid JSON; left as is') : kind === 'unreadable' ? t('could not be read; left as is') : t('not in the shape FolioPier AI expects; left as is'));

// 好几个配置目录的：缺的取并集，装了的每一处都齐了才算接好；各项的值取第一个还没接好的那一处的
export function status(agent) {
  const all = livePlaces(agent).map(place => statusAt(agent, place));
  if (all.length === 1) return all[0];
  const blocked = all.flatMap(x => x.blocked || []);
  const worst = all.find(x => !x.integrated) || all[0];
  const hooks = ['unreadable', 'missing', 'off', 'ok', 'n/a'].find(k => all.some(x => x.hooks === k));
  const out = { ...worst, hooks, present: all.some(x => x.present), missing: [...new Set(all.flatMap(x => x.missing))], integrated: all.every(x => x.integrated) };
  delete out.blocked; if (blocked.length) out.blocked = blocked;
  return out;
}
// 这家没有自己的规则文件、正读着别的文件顶替（adapter.standIn，OpenCode）：不替它新建，规则这一项记 'n/a'
const standInOf = (adapter, tg) => adapter.standIn?.(tg) || null;
function statusAt(agent, place) {
  const adapter = adapterFor(agent);
  const tg = targetsAt(agent, place); const rec = readState()[place.key] || {};
  const present = presentAt(adapter, tg);
  const rdDoc = tg.doc ? readConfigFile(tg.doc) : { state: 'missing' }; const text = rdDoc.state === 'unreadable' ? undefined : rdDoc.text ?? null; const [pb, db] = BLOCKS(agent, tg);
  const out = { agent, present, doc: pb ? blockState(text, pb) : 'n/a', decide: db ? blockState(text, db) : 'n/a', skill: linkState(tg.skill) };
  if (text === null && standInOf(adapter, tg)) out.doc = out.decide = 'n/a';
  // 这家独有的项（Claude：permissions；Codex：rules）。值是 false 的，名字进 missing
  const extra = adapter.extraStatus ? adapter.extraStatus(tg) : {};
  Object.assign(out, extra);
  const codec = hookless(adapter) ? null : codecFor(adapter.hookFile);
  const hf = codec && readHooks(codec, tg.hooks, adapter.hooks());
  const broken = codec && isBroken(hf.kind);
  // 读不了的文件：以前装过就说读不了（不是「用户删了我们的钩子」）；没装过就只是还没装
  out.hooks = !codec ? 'n/a' : rec.noHooks ? 'off' : broken ? (rec.hooksAdded ? 'unreadable' : 'missing') : codec.has(hf.j, wantedHooks(agent, rec, hf.j)) ? 'ok' : 'missing';
  const has = s => s === 'block' || s === 'own-rule' || s === 'n/a';
  out.missing = [!has(out.doc) && 'publish-rule', !has(out.decide) && 'decide-rule', out.skill !== 'ours' && 'skill', ...Object.keys(extra).filter(k => extra[k] === false), (out.hooks === 'missing' || out.hooks === 'unreadable') && 'hooks'].filter(Boolean);
  // 只准写自己目录的 agent：配置目录解不开、或者指到目录外的链接不写，这里写明是哪个、为什么
  const blocked = blockedFiles(adapter, tg);
  out.integrated = !out.missing.length && !blocked.length;
  if (blocked.length) out.blocked = blocked;
  return out;
}

// 撤钩子。文件读不了（不是合法 JSON、结构不对）或指到目录外：不碰它，也不清掉「装过钩子」的记录，等文件修好以后还能再撤
// full：整个撤销（连 noHooks / hookIds 一起清）；--no-hooks 只撤钩子
function removeHooksStep(f, rec, codec, list, io, { full = false, why } = {}) {
  if (why) return { file: f, action: 'skip', detail: why };
  const hf = readHooks(codec, f, list, io); // 和装的时候一样检查结构（我们要用的事件，值不是列表就不动）
  if (isBroken(hf.kind)) return { file: f, action: 'skip', detail: brokenDetail(hf.kind) };
  return { file: f, action: 'remove-hooks', apply: io => {
    const now = readHooks(codec, f, list, io); // 现在再读一次（计划和执行之间文件可能变过）
    if (isBroken(now.kind)) return null; // 读不了、坏了：不写，记录留着
    if (now.kind === 'ok') {
      const j = now.j; codec.drop(j, { removeEmptyKey: rec.createdHooksKey, createdEvents: rec.createdHookEvents, events: [...new Set([...list.map(x => x.event), ...(rec.hookIds || [])])] });
      if (!Object.keys(j).length && rec.createdHooksFile) fs.rmSync(f, { force: true }); // 文件是我们建的、删完只剩 {}：整个删掉
      else writeJsonLike(f, j, now.raw);
    }
    return () => {
      delete rec.hooksAdded; delete rec.createdHooksFile; delete rec.createdHooksKey; delete rec.createdHookEvents;
      if (full) { delete rec.noHooks; delete rec.hookIds; }
    };
  } };
}
// 用户自己删掉的：以前装过（rec.hookIds）、现在文件里没有了。更新时不再加回来，doctor 也不算缺
const userRemoved = (agent, rec, j) => { const have = codecFor(adapterFor(agent).hookFile).events(j); return new Set((rec.hookIds || []).filter(ev => !have.has(ev))); };
const wantedHooks = (agent, rec, j) => { const skip = userRemoved(agent, rec, j); return adapterFor(agent).hooks().filter(x => !skip.has(x.event)); };

// 返回计划要做的改动；dryRun 时只返回不执行
// hooks：钩子默认装；false（--no-hooks）不装，以前装过的也撤掉
// 只撤这一份安装装过的东西（state/integrations.json 里有记录的）：另一个 MYDASH_HOME 的试装卸载时，不会动主安装写进去的规则段和规则文件
export function integrate(agent, opts = {}) {
  // 撤销：每一处都看（软件卸载了、目录还留着的也撤）；接入：只接装了的那几处
  return (opts.remove ? agentPlaces(agent) : livePlaces(agent)).flatMap(place => integrateAt(agent, place, opts));
}
function integrateAt(agent, place, { remove = false, dryRun = false, hooks = true } = {}) {
  const adapter = adapterFor(agent); const noHooks = hookless(adapter); const codec = noHooks ? null : codecFor(adapter.hookFile);
  const tg = targetsAt(agent, place); const plan = []; const state = readState();
  const known = Boolean(state[place.key]);
  const rec = state[place.key] || {};
  const io = runIO();
  let hooksOk = false; // 钩子装好了（本来就齐、或者这次写成功了）：这时才清掉 noHooks
  if (!remove) {
    const rd0 = tg.doc ? io.read(tg.doc) : { state: 'missing' };
    const text0 = rd0.state === 'unreadable' ? undefined : rd0.text ?? null;
    const docWhy = tg.doc ? blockWhy(adapter, tg, tg.doc) : null;
    // 这份记录已经拥有的段：记了 blocks 就是它；最老的记录（接入过、没记 blocks）拥有的是文件里现在就有的那几段（读不了就当两段都是）。
    // 记新的段时从这里接着加，某一步读失败、没做成，也不会因此把别的段的所有权丢掉
    const owned = rec.blocks || (known ? BLOCKS(agent, tg).filter(b => text0 === undefined || (text0 != null && b.re.test(text0))).map(b => b.id) : []);
    const standIn = text0 === null ? standInOf(adapter, tg) : null;
    if (standIn) plan.push({ file: tg.doc, action: 'skip', detail: t('not created: {agent} reads {file} while this file does not exist, and would stop reading it', { agent: agentInfo(agent).name, file: standIn }) });
    for (const b of standIn ? [] : BLOCKS(agent, tg)) {
      const ds = blockState(text0, b);
      if (ds === 'unreadable') { plan.push({ file: tg.doc, action: 'skip', detail: brokenDetail('unreadable') }); continue; }
      if (ds === 'own-rule') { plan.push({ file: tg.doc, action: 'skip', detail: b.ownDetail() }); continue; }
      if (docWhy) { plan.push({ file: tg.doc, action: 'skip', detail: docWhy }); continue; }
      plan.push({ file: tg.doc, action: ds === 'block' ? 'update-block' : 'append-block', detail: b.detail(), apply: io => {
        const rd = io.read(tg.doc);
        if (rd.state === 'unreadable') return null; // 这一步读不了：不写，记录不动
        const cur = rd.text ?? '';
        let next; let sep; let noEol = false;
        if (b.re.test(cur) ? legacyBlock(rec, b.id) : hasLegacyBlock(rec, cur)) {
          // 老段（没记分隔符）：老办法，LF
          const block = b.text();
          if (cur && !cur.endsWith('\n') && !(rec.blocks || []).length) noEol = true; // 原文件末尾没有换行：撤销时照样去掉
          next = b.re.test(cur) ? cur.replace(b.re, `\n${block}`) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${block}`;
        } else if (b.ex.test(cur)) { // 已有（记过分隔符的）：原地换成新文字，前后一个字节不动
          const eol = eolOf(cur); const block = withEol(b.text(), eol);
          next = cur.replace(b.ex, () => block);
        } else {
          const eol = eolOf(cur); const block = withEol(b.text(), eol);
          // 接在末尾：前面补的换行（原文件末尾没有换行就先补一个，再空一行）记下来，撤销时原样拿掉
          sep = cur ? (cur.endsWith('\n') ? '' : eol) + eol : '';
          next = cur + sep + block;
        }
        fs.mkdirSync(path.dirname(tg.doc), { recursive: true }); fs.writeFileSync(tg.doc, next);
        return () => {
          if (rd.state === 'missing') rec.createdDoc = true;
          if (noEol) rec.docNoEol = true;
          if (sep !== undefined) rec.docSeps = { ...(rec.docSeps || {}), [b.id]: sep };
          rec.blocks = [...new Set([...(rec.blocks || owned), b.id])];
        };
      } });
    }
    // 第一次接入就一段都没写（借用着别家的规则，或用户自己写了）：记下来，不然以后会被当成没记 blocks 的老记录，把用户自己放进去的段当成我们的
    if (!known && !rec.blocks && (standIn || BLOCKS(agent, tg).every(b => blockState(text0, b) === 'own-rule'))) rec.blocks = [];
    const ls = linkState(tg.skill); const skillWhy = blockWhy(adapter, tg, path.dirname(tg.skill));
    if (ls === 'other') plan.push({ file: tg.skill, action: 'skip', detail: t('a different FolioPier AI skill already exists there; left as is') });
    else if (skillWhy) plan.push({ file: tg.skill, action: 'skip', detail: skillWhy });
    else plan.push({ file: tg.skill, action: 'link', detail: `→ ${path.join(APP, 'skills', 'mydash')}`, apply: () => {
      fs.mkdirSync(path.dirname(tg.skill), { recursive: true }); fs.rmSync(tg.skill, { force: true });
      fs.symlinkSync(path.join(APP, 'skills', 'mydash'), tg.skill, process.platform === 'win32' ? 'junction' : 'dir'); // Windows 上 junction 不需要管理员
      return true;
    } });
    const ctx = { hooks, known, skipHooks: noHooks, io };
    ctx.phase = 'before-hooks'; adapter.extraInstall?.(tg, rec, plan, ctx);
    if (!ctx.skipHooks) {
      const hookWhy = blockWhy(adapter, tg, tg.hooks) || undefined;
      if (!hooks && rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec, adapter.hooks(), io, { why: hookWhy }));
      if (hooks) {
        const hf = hookWhy ? null : readHooks(codec, tg.hooks, adapter.hooks(), io);
        if (hookWhy) plan.push({ file: tg.hooks, action: 'skip', detail: hookWhy });
        else if (isBroken(hf.kind)) plan.push({ file: tg.hooks, action: 'skip', detail: brokenDetail(hf.kind) });
        else if (codec.has(hf.j, adapter.hooks())) hooksOk = true;
        else {
          plan.push({ file: tg.hooks, action: 'add-hooks', detail: adapter.hookDetail(), apply: io => {
            const now = readHooks(codec, tg.hooks, adapter.hooks(), io); // 现在再读一次；读不了、坏了：不写，记录不动
            if (isBroken(now.kind)) return null;
            const raw1 = now.raw; const cur = now.j;
            const createdKey = !rec.hooksAdded && !codec.rootKeyExists(cur);
            let made; let wrote = false;
            const write = () => {
              made = codec.add(cur, adapter.hooks());
              fs.mkdirSync(path.dirname(tg.hooks), { recursive: true }); writeJsonLike(tg.hooks, cur, raw1); wrote = true;
            };
            // 钩子文件写成功以后别的地方出错（Codex：config.toml 的信任写不进）：钩子已经装上了，照样记下来，撤销时才撤得掉
            try { if (adapter.aroundHooksWrite) adapter.aroundHooksWrite(tg, cur, write); else write(); } catch (e) { if (!wrote) throw e; }
            return () => {
              if (raw1 == null) rec.createdHooksFile = true;
              if (createdKey) rec.createdHooksKey = true;
              if (Array.isArray(made)) rec.createdHookEvents = [...new Set([...(rec.createdHookEvents || []), ...made])]; // 空也记：事件键原来就有的，撤销时不删
              rec.hooksAdded = true; rec.hookIds = [...new Set([...(rec.hookIds || []), ...adapter.hooks().map(x => x.event)])];
              hooksOk = true;
            };
          } });
          if (adapter.hookNote) plan.push({ file: tg.hooks, action: 'note', detail: adapter.hookNote() });
        }
      }
    }
    ctx.phase = 'after-hooks'; adapter.extraInstall?.(tg, rec, plan, ctx);
  } else {
    // 规则段：只撤这一份安装加过的（老记录里没写是哪几段，就当两段都是）
    const mine = known ? new Set(rec.blocks || ['publish', 'decide']) : new Set();
    const rdc = tg.doc ? io.read(tg.doc) : { state: 'missing' };
    const mineBlocks = BLOCKS(agent, tg).filter(b => mine.has(b.id));
    const docWhy = tg.doc ? blockWhy(adapter, tg, tg.doc) : null;
    if (rdc.state === 'unreadable' && mineBlocks.length) plan.push({ file: tg.doc, action: 'skip', detail: brokenDetail('unreadable') });
    else if (rdc.state === 'ok' && mineBlocks.some(b => b.re.test(rdc.text))) {
      if (docWhy) plan.push({ file: tg.doc, action: 'skip', detail: docWhy });
      else plan.push({ file: tg.doc, action: 'remove-block', apply: io => {
        const rd = io.read(tg.doc); // 现在再读一次（计划和执行之间文件可能变过）；读不了就不写、记录留着
        if (rd.state === 'unreadable') return null;
        if (rd.state === 'ok') {
          // 每一段各看各的：记过分隔符的，一个字节不差地拿掉「我们加的分隔符 + 标记块」；老段（没记分隔符，升级前接入的）照老办法
          let next = rd.text; let legacy = false;
          for (const b of mineBlocks) {
            if (legacyBlock(rec, b.id)) { next = next.replace(b.re, '\n'); legacy = true; continue; }
            const m = b.ex.exec(next); if (!m) continue;
            let start = m.index; const end = start + m[0].length; const sep = rec.docSeps[b.id] || '';
            if (sep && next.slice(start - sep.length, start) === sep) start -= sep.length;
            next = next.slice(0, start) + next.slice(end);
          }
          if (legacy) { next = next.replace(/\n+$/, '\n'); if (rec.docNoEol) next = next.replace(/\n+$/, ''); }
          if (!next.trim() && rec.createdDoc) fs.rmSync(tg.doc, { force: true }); else fs.writeFileSync(tg.doc, next);
        }
        return () => { delete rec.createdDoc; delete rec.blocks; delete rec.docNoEol; delete rec.docSeps; };
      } });
    }
    if (linkState(tg.skill) === 'ours') {
      const skillWhy = blockWhy(adapter, tg, path.dirname(tg.skill));
      if (skillWhy) plan.push({ file: tg.skill, action: 'skip', detail: skillWhy });
      else plan.push({ file: tg.skill, action: 'unlink', apply: () => { fs.rmSync(tg.skill, { force: true }); return true; } });
    }
    const ctx = { known, io };
    ctx.phase = 'before-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
    if (rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec, adapter.hooks(), io, { full: true, why: blockWhy(adapter, tg, tg.hooks) || undefined }));
    ctx.phase = 'after-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
  }
  // 撤销后 skills/ 和这家声明的别的文件夹（targets 的 tidyDirs，比如 Codex 的 rules/）空了就删掉（不删里面还有东西的）
  // 只准写自己目录的 agent，配置目录本身解不开时：什么都不碰
  const homeBad = Boolean(adapter.confineWrites) && realHome(tg.base) == null;
  if (remove && plan.length && !homeBad) plan.push({ file: path.join(tg.base, 'skills'), action: 'tidy', apply: () => {
    for (const d of [path.dirname(tg.skill), ...(tg.tidyDirs || [])]) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch {} }
    return true;
  } });
  if (!dryRun) {
    runSteps(plan, io);
    // --no-hooks：钩子真的撤掉了才记「关了」；文件读不了、撤不掉的话先不记，状态和文件里实际装着的保持一致（修好后再跑一次就撤掉）
    // 装钩子：钩子真的齐了（本来就齐、或这次写成功）才清掉「关了」
    if (noHooks) { /* 没有钩子的记录要改 */ }
    else if (!remove) { if (hooks) { if (hooksOk) delete rec.noHooks; } else if (!rec.hooksAdded) rec.noHooks = true; }
    // 撤销、没装着钩子的（--no-hooks 关掉的）：「关了」的记录跟着钩子文件走，这次运行里钩子文件读写失败（Claude 的 settings.json）就留着
    else if (!rec.hooksAdded && io.ok(tg.hooks)) { delete rec.noHooks; delete rec.hookIds; }
    if (remove && rec.blocks && !rec.blocks.length) delete rec.blocks;
    state[place.key] = rec; if (remove && !Object.keys(rec).length) delete state[place.key];
    writeState(state);
  }
  return plan.map(({ apply, ...x }) => x);
}

// 更新时调用：把以前装过的接入刷新到当前版本（规则段落的文字、放行规则、沙盒规则、钩子）。
// 只动这一份安装以前装过的东西：没接入过（比如试装）、用户自己写了规则、已经撤掉的、用户自己删掉的钩子和放行，都不加回来。
// 返回改了哪些，Codex 的钩子改了要用户重新信任（codexTrust）
export function refresh(agent) {
  const all = agentPlaces(agent).map(place => refreshAt(agent, place));
  return { changes: all.flatMap(x => x.changes), codexTrust: all.some(x => x.codexTrust) };
}
function refreshAt(agent, place) {
  const adapter = adapterFor(agent); const codec = hookless(adapter) ? null : codecFor(adapter.hookFile);
  const tg = targetsAt(agent, place); const state = readState(); const done = [];
  if (!state[place.key]) return { changes: done, codexTrust: false };
  const rec = state[place.key];
  const io = runIO(); // 一次运行：某个文件读不了，这次就不再碰它（见 runIO）
  const mine = new Set(rec.blocks || ['publish', 'decide']);
  const docWhy = tg.doc ? blockWhy(adapter, tg, tg.doc) : null;
  for (const b of BLOCKS(agent, tg)) {
    if (!mine.has(b.id) || docWhy) continue;
    const rdd = io.read(tg.doc);
    if (rdd.state !== 'ok') continue; // 没有或读不了：不动
    const doc = rdd.text;
    const legacy = legacyBlock(rec, b.id); // 老段（没记分隔符）：老办法，不把老的 LF 段改成 CRLF
    const block = legacy ? b.text() : withEol(b.text(), eolOf(doc));
    const re = legacy ? b.re : b.ex;
    if (re.test(doc) && !doc.includes(block)) {
      try { fs.writeFileSync(tg.doc, legacy ? doc.replace(re, `\n${block}`) : doc.replace(re, () => block)); } catch { io.fail(tg.doc); continue; } // 写不进：这次不再碰它
      done.push({ file: tg.doc, detail: t('updated the FolioPier AI rule to this version') });
    }
  }
  try { adapter.extraRefresh?.(tg, rec, done, io); } catch {} // 这家自己的部分出错不连累别的；读不了、坏了的文件它会用 io.fail 记下
  let codexTrust = false;
  if (codec && rec.hooksAdded && !blockWhy(adapter, tg, tg.hooks) && io.ok(tg.hooks)) {
    const f = tg.hooks; const all = adapter.hooks();
    let wrote = false;
    try {
      const hf = readHooks(codec, f, all, io);
      // 读不了的文件不重写（也不当成「用户把钩子都删了」）；doctor 会报出来
      if (hf.kind === 'ok') {
        const { raw, j } = hf;
        const skip = rec.hookIds ? userRemoved(agent, rec, j) : new Set();
        const list = all.filter(x => !skip.has(x.event));
        if (!codec.has(j, list)) {
          const write = () => {
            const made = codec.add(j, all, { skip });
            writeJsonLike(f, j, raw); wrote = true; // 先写，写成功了才记
            if (Array.isArray(made)) rec.createdHookEvents = [...new Set([...(rec.createdHookEvents || []), ...made])];
            done.push({ file: f, detail: t('brought the hooks up to date') });
          };
          const after = adapter.aroundHooksWrite ? adapter.aroundHooksWrite(tg, j, write) : (write(), null);
          if (after) { done.push(...after.changes); codexTrust = Boolean(after.trustPending); }
        }
        const ids = [...new Set([...(rec.hookIds || []), ...all.map(x => x.event)])];
        if (JSON.stringify(ids) !== JSON.stringify(rec.hookIds)) { rec.hookIds = ids; if (!done.length) done.push({ file: STATE, detail: t('noted which hooks are installed') }); }
      }
    } catch { if (!wrote) io.fail(f); } // 写不进：这次不再碰；钩子文件已经写好、后面（Codex 的信任）出错：钩子照样算更新了
  }
  if (done.length) { state[place.key] = rec; writeState(state); }
  return { changes: done, codexTrust };
}

// doctor 用：装过钩子才查。钩子齐不齐、指向的 node 和脚本还在不在，加上这家独有的（Codex：信任了几条，读 config.toml 的 hooks.state，只读）
// 返回 { complete, missing, problems, fix, ...extraHealth 的其他字段（Codex 的 untrusted）}
export function hookHealth(agent) {
  const all = agentPlaces(agent).map(place => hookHealthAt(agent, place)).filter(Boolean);
  if (all.length < 2) return all[0] || null;
  const worst = all.find(x => x.problems.length || !x.complete || x.missing.length) || all[0];
  return { ...worst, complete: all.every(x => x.complete), missing: [...new Set(all.flatMap(x => x.missing))], problems: all.flatMap(x => x.problems) };
}
function hookHealthAt(agent, place) {
  const adapter = adapterFor(agent); if (hookless(adapter)) return null;
  const codec = codecFor(adapter.hookFile);
  const tg = targetsAt(agent, place); const rec = readState()[place.key] || {};
  if (!rec.hooksAdded) return null;
  const bad = (problem, fix) => ({ untrusted: null, problems: [problem], fix, blocked: true, complete: false, missing: [] });
  const hookBlock = blockedFiles(adapter, tg).find(x => x.file === tg.hooks || x.file === tg.base);
  if (hookBlock) return bad(`${hookBlock.file} ${hookBlock.why}`, hookBlock.file === tg.base ? t('Make that link point to an existing folder, or replace it with a real folder') : t('Replace the link with a real file inside that folder, or remove the link'));
  const hf = readHooks(codec, tg.hooks, adapter.hooks());
  if (hf.kind === 'unparseable') return bad(t('{file} is not valid JSON, so FolioPier AI cannot check or update its hooks there', { file: tg.hooks }), t('Fix the JSON in that file by hand; FolioPier AI does not change it while it cannot be read'));
  if (hf.kind === 'unreadable') return bad(t('{file} cannot be read, so FolioPier AI cannot check or update its hooks there', { file: tg.hooks }), t('Fix the permissions of that file; FolioPier AI does not change it while it cannot be read'));
  if (hf.kind === 'unusable') return bad(t('{file} is not in the shape FolioPier AI expects, so its hooks there are left as they are', { file: tg.hooks }), t('Fix that file by hand; FolioPier AI does not change it while its shape is unexpected'));
  const j = hf.j;
  const complete = codec.has(j, wantedHooks(agent, rec, j));
  const missing = [...new Set(codec.ours(j).flatMap(h => [...h.command.matchAll(/"([^"]+)"/g)].map(m => m[1])).filter(p => !fs.existsSync(p)))];
  const extra = adapter.extraHealth ? adapter.extraHealth(tg, j) : {};
  return { untrusted: null, problems: [], ...extra, complete, missing };
}
