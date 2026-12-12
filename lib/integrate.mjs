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
import { integratableAgents } from './agents.mjs';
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
function targets(agent) {
  const adapter = adapterFor(agent);
  return adapter.targets(adapter.home());
}

const markRe = (b, e) => new RegExp(`(?:\\r?\\n)?${b}[\\s\\S]*?${e}(?:\\r?\\n)?`);
const blockRe = markRe(BEGIN, END), decideRe = markRe(DBEGIN, DEND);
// 精确版：只含标记块本身和它后面的一个换行（LF 或 CRLF）；前面的分隔符另外记（rec.docSeps），撤销时原样拿掉
const exactRe = (b, e) => new RegExp(`${b}[\\s\\S]*?${e}(?:\\r?\\n)?`);
// 没记前面补的分隔符（rec.docSeps）的规则段，都是升级前接入的（不管有没有记 blocks）：规则文件照老办法改和撤，不把老的 LF 段改成 CRLF
const hasSep = (rec, b) => Boolean(rec.docSeps) && b.id in rec.docSeps;
const docLegacy = rec => (rec.blocks || []).some(id => !(rec.docSeps && id in rec.docSeps));
const eolOf = s => (s.includes('\r\n') ? '\r\n' : '\n');
const withEol = (text, eol) => (eol === '\n' ? text : text.replace(/\n/g, eol));
// 两段规则：发布；要用户拍板、动手的事。用户自己写过的（own）就不再加
const BLOCKS = agent => [
  { id: 'publish', re: blockRe, ex: exactRe(BEGIN, END), own: /(?:mydash|foliopier) publish/, text: () => `${BEGIN}\n${RULE[lang()] || RULE.en}\n${END}\n`,
    detail: () => t('a short rule: publish deliverables with FolioPier AI and report the URL'), ownDetail: () => t('already mentions foliopier publish; left as is') },
  { id: 'decide', re: decideRe, ex: exactRe(DBEGIN, DEND), own: /(?:mydash|foliopier) (approvals|ask)\b/, text: () => `${DBEGIN}\n${adapterFor(agent).decideText(lang())}\n${DEND}\n`,
    detail: () => t('a short rule: choices, approval forms and to-dos for the user go through FolioPier AI'), ownDetail: () => t('already mentions foliopier approvals or foliopier ask; left as is') },
];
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
function linkEscapes(file, base) {
  let root; try { root = fs.realpathSync(base); } catch { root = path.resolve(base); }
  const inside = real => { const rel = path.relative(root, real); return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)); };
  for (let p = file; ; p = path.dirname(p)) {
    const rel = path.relative(path.resolve(base), p);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false; // 到配置目录了
    let st; try { st = fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; return true; } // 不存在：看上一级；别的错误：不动它
    if (st.isSymbolicLink()) { let real; try { real = fs.realpathSync(p); } catch { return true; } if (!inside(real)) return true; }
  }
}
const unsafeFile = (adapter, tg, file) => Boolean(adapter.confineWrites) && linkEscapes(file, tg.base);
const linkWhy = tg => t('is a link that does not lead to a file inside {dir}, so FolioPier AI does not write through it', { dir: tg.base });
// 钩子文件现在是什么样：missing 没有这个文件 · ok · unparseable 不是合法 JSON（带 BOM 的也能读）· unusable 结构和我们要的对不上 · unreadable 读的时候出错（权限、是个目录…）
function readHooks(codec, f, list) {
  const rd = readConfigFile(f);
  if (rd.state === 'missing') return { raw: null, j: {}, kind: 'missing' };
  if (rd.state === 'unreadable') return { raw: null, j: {}, kind: 'unreadable' };
  const raw = rd.text;
  let j; try { j = parseJsonFile(raw); } catch { return { raw, j: {}, kind: 'unparseable' }; }
  return { raw, j, kind: codec.usable(j, list) ? 'ok' : 'unusable' };
}
const isBroken = kind => kind !== 'ok' && kind !== 'missing';
const brokenDetail = kind => (kind === 'unparseable' ? t('not valid JSON; left as is') : kind === 'unreadable' ? t('could not be read; left as is') : t('not in the shape FolioPier AI expects; left as is'));

export function status(agent) {
  const adapter = adapterFor(agent);
  const tg = targets(agent); const rec = readState()[agent] || {};
  const present = adapter.present ? adapter.present(tg) : fs.existsSync(tg.base); // 默认看配置目录在不在；Antigravity 看它的数据目录
  const rdDoc = readConfigFile(tg.doc); const text = rdDoc.state === 'unreadable' ? undefined : rdDoc.text ?? null; const [pb, db] = BLOCKS(agent);
  const out = { agent, present, doc: blockState(text, pb), decide: blockState(text, db), skill: linkState(tg.skill) };
  // 这家独有的项（Claude：permissions；Codex：rules）。值是 false 的，名字进 missing
  const extra = adapter.extraStatus ? adapter.extraStatus(tg) : {};
  Object.assign(out, extra);
  const codec = codecFor(adapter.hookFile);
  const hf = readHooks(codec, tg.hooks, adapter.hooks());
  const broken = isBroken(hf.kind);
  // 读不了的文件：以前装过就说读不了（不是「用户删了我们的钩子」）；没装过就只是还没装
  out.hooks = rec.noHooks ? 'off' : broken ? (rec.hooksAdded ? 'unreadable' : 'missing') : codec.has(hf.j, wantedHooks(agent, rec, hf.j)) ? 'ok' : 'missing';
  const has = s => s === 'block' || s === 'own-rule';
  out.missing = [!has(out.doc) && 'publish-rule', !has(out.decide) && 'decide-rule', out.skill !== 'ours' && 'skill', ...Object.keys(extra).filter(k => extra[k] === false), (out.hooks === 'missing' || out.hooks === 'unreadable') && 'hooks'].filter(Boolean);
  // 只准写自己目录的 agent：指到目录外的链接不写，这里写明是哪个、为什么
  const blocked = [tg.doc, tg.hooks].filter(f => unsafeFile(adapter, tg, f)).map(file => ({ file, why: linkWhy(tg) }));
  out.integrated = !out.missing.length && !blocked.length;
  if (blocked.length) out.blocked = blocked;
  return out;
}

// 撤钩子。文件读不了（不是合法 JSON、结构不对）或指到目录外：不碰它，也不清掉「装过钩子」的记录，等文件修好以后还能再撤
// full：整个撤销（连 noHooks / hookIds 一起清）；--no-hooks 只撤钩子
function removeHooksStep(f, rec, codec, list, { full = false, why } = {}) {
  if (why) return { file: f, action: 'skip', detail: why };
  const hf = readHooks(codec, f, list); // 和装的时候一样检查结构（我们要用的事件，值不是列表就不动）
  if (isBroken(hf.kind)) return { file: f, action: 'skip', detail: brokenDetail(hf.kind) };
  return { file: f, action: 'remove-hooks', apply: () => {
    try {
      const rd = readConfigFile(f);
      if (rd.state === 'unreadable') return; // 这一步读不了：不写，记录留着
      const raw = rd.text ?? null;
      if (raw != null) {
        const j = parseJsonFile(raw); codec.drop(j, { removeEmptyKey: rec.createdHooksKey, createdEvents: rec.createdHookEvents, events: [...new Set([...list.map(x => x.event), ...(rec.hookIds || [])])] });
        if (!Object.keys(j).length && rec.createdHooksFile) fs.rmSync(f, { force: true }); // 文件是我们建的、删完只剩 {}：整个删掉
        else writeJsonLike(f, j, raw);
      }
    } catch { return; } // 这一步里读不了：记录留着
    delete rec.hooksAdded; delete rec.createdHooksFile; delete rec.createdHooksKey; delete rec.createdHookEvents;
    if (full) { delete rec.noHooks; delete rec.hookIds; }
  } };
}
// 用户自己删掉的：以前装过（rec.hookIds）、现在文件里没有了。更新时不再加回来，doctor 也不算缺
const userRemoved = (agent, rec, j) => { const have = codecFor(adapterFor(agent).hookFile).events(j); return new Set((rec.hookIds || []).filter(ev => !have.has(ev))); };
const wantedHooks = (agent, rec, j) => { const skip = userRemoved(agent, rec, j); return adapterFor(agent).hooks().filter(x => !skip.has(x.event)); };

// 返回计划要做的改动；dryRun 时只返回不执行
// hooks：钩子默认装；false（--no-hooks）不装，以前装过的也撤掉
// 只撤这一份安装装过的东西（state/integrations.json 里有记录的）：另一个 MYDASH_HOME 的试装卸载时，不会动主安装写进去的规则段和规则文件
export function integrate(agent, { remove = false, dryRun = false, hooks = true } = {}) {
  const adapter = adapterFor(agent); const codec = codecFor(adapter.hookFile);
  const tg = targets(agent); const plan = []; const state = readState();
  const known = Boolean(state[agent]);
  const rec = state[agent] || {};
  if (!remove) {
    const rd0 = readConfigFile(tg.doc);
    const text0 = rd0.state === 'unreadable' ? undefined : rd0.text ?? null;
    const docUnsafe = unsafeFile(adapter, tg, tg.doc);
    for (const b of BLOCKS(agent)) {
      const ds = blockState(text0, b);
      if (ds === 'unreadable') { plan.push({ file: tg.doc, action: 'skip', detail: brokenDetail('unreadable') }); continue; }
      if (ds === 'own-rule') { plan.push({ file: tg.doc, action: 'skip', detail: b.ownDetail() }); continue; }
      if (docUnsafe) { plan.push({ file: tg.doc, action: 'skip', detail: linkWhy(tg) }); continue; }
      plan.push({ file: tg.doc, action: ds === 'block' ? 'update-block' : 'append-block', detail: b.detail(), apply: () => {
        const rd = readConfigFile(tg.doc);
        if (rd.state === 'unreadable') return; // 这一步读不了：不写，记录不动
        if (rd.state === 'missing') rec.createdDoc = true;
        const cur = rd.text ?? '';
        let next;
        if (b.ex.test(cur) ? !hasSep(rec, b) : docLegacy(rec)) {
          // 老记录（没记分隔符）：老办法
          const block = b.text();
          next = b.re.test(cur) ? cur.replace(b.re, `\n${block}`) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${block}`;
        } else if (b.ex.test(cur)) { // 已有（记过分隔符的）：原地换成新文字，前后一个字节不动
          const eol = eolOf(cur); const block = withEol(b.text(), eol);
          next = cur.replace(b.ex, () => block);
        } else {
          const eol = eolOf(cur); const block = withEol(b.text(), eol);
          // 接在末尾：前面补的换行（原文件末尾没有换行就先补一个，再空一行）记下来，撤销时原样拿掉
          const sep = cur ? (cur.endsWith('\n') ? '' : eol) + eol : '';
          next = cur + sep + block; rec.docSeps = { ...(rec.docSeps || {}), [b.id]: sep };
        }
        fs.mkdirSync(path.dirname(tg.doc), { recursive: true }); fs.writeFileSync(tg.doc, next);
        rec.blocks = [...new Set([...(rec.blocks || []), b.id])];
      } });
    }
    const ls = linkState(tg.skill);
    if (ls === 'other') plan.push({ file: tg.skill, action: 'skip', detail: t('a different FolioPier AI skill already exists there; left as is') });
    else plan.push({ file: tg.skill, action: 'link', detail: `→ ${path.join(APP, 'skills', 'mydash')}`, apply: () => {
      fs.mkdirSync(path.dirname(tg.skill), { recursive: true }); fs.rmSync(tg.skill, { force: true });
      fs.symlinkSync(path.join(APP, 'skills', 'mydash'), tg.skill, process.platform === 'win32' ? 'junction' : 'dir'); // Windows 上 junction 不需要管理员
    } });
    const ctx = { hooks, known, skipHooks: false };
    ctx.phase = 'before-hooks'; adapter.extraInstall?.(tg, rec, plan, ctx);
    if (!ctx.skipHooks) {
      const hookWhy = unsafeFile(adapter, tg, tg.hooks) ? linkWhy(tg) : undefined;
      if (!hooks && rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec, adapter.hooks(), { why: hookWhy }));
      if (hooks) {
        const hf = readHooks(codec, tg.hooks, adapter.hooks());
        if (hookWhy) plan.push({ file: tg.hooks, action: 'skip', detail: hookWhy });
        else if (isBroken(hf.kind)) plan.push({ file: tg.hooks, action: 'skip', detail: brokenDetail(hf.kind) });
        else if (!codec.has(hf.j, adapter.hooks())) {
          plan.push({ file: tg.hooks, action: 'add-hooks', detail: adapter.hookDetail(), apply: () => {
            const rd1 = readConfigFile(tg.hooks);
            if (rd1.state === 'unreadable') return; // 这一步读不了：不写，记录不动
            const raw1 = rd1.text ?? null;
            if (raw1 == null) rec.createdHooksFile = true;
            const cur = parseJsonFile(raw1 || '{}');
            if (!rec.hooksAdded && !codec.rootKeyExists(cur)) rec.createdHooksKey = true;
            const write = () => {
              const made = codec.add(cur, adapter.hooks());
              if (Array.isArray(made)) rec.createdHookEvents = [...new Set([...(rec.createdHookEvents || []), ...made])]; // 空也记：事件键原来就有的，撤销时不删
              fs.mkdirSync(path.dirname(tg.hooks), { recursive: true }); writeJsonLike(tg.hooks, cur, raw1);
            };
            if (adapter.aroundHooksWrite) adapter.aroundHooksWrite(tg, cur, write); else write();
            rec.hooksAdded = true; rec.hookIds = [...new Set([...(rec.hookIds || []), ...adapter.hooks().map(x => x.event)])];
          } });
          if (adapter.hookNote) plan.push({ file: tg.hooks, action: 'note', detail: adapter.hookNote() });
        }
      }
    }
    ctx.phase = 'after-hooks'; adapter.extraInstall?.(tg, rec, plan, ctx);
  } else {
    // 规则段：只撤这一份安装加过的（老记录里没写是哪几段，就当两段都是）
    const mine = known ? new Set(rec.blocks || ['publish', 'decide']) : new Set();
    const rdc = readConfigFile(tg.doc);
    const mineBlocks = BLOCKS(agent).filter(b => mine.has(b.id));
    if (rdc.state === 'unreadable' && mineBlocks.length) plan.push({ file: tg.doc, action: 'skip', detail: brokenDetail('unreadable') });
    else if (rdc.state === 'ok' && mineBlocks.some(b => b.re.test(rdc.text))) {
      if (unsafeFile(adapter, tg, tg.doc)) plan.push({ file: tg.doc, action: 'skip', detail: linkWhy(tg) });
      else plan.push({ file: tg.doc, action: 'remove-block', apply: () => {
        const rd = readConfigFile(tg.doc); // 现在再读一次（计划和执行之间文件可能变过）；读不了就不写、记录留着
        if (rd.state === 'unreadable') return;
        if (rd.state === 'ok') {
          const cur = rd.text;
          // 新记录（docSeps）：一个字节不差地拿掉「我们加的分隔符 + 标记块」。老记录（升级前接入的，没记分隔符）：照旧
          const exact = rec.docSeps && mineBlocks.every(b => b.id in rec.docSeps);
          let next;
          if (exact) {
            next = cur;
            for (const b of mineBlocks) {
              const m = b.ex.exec(next); if (!m) continue;
              let start = m.index; const end = start + m[0].length; const sep = rec.docSeps[b.id] || '';
              if (sep && next.slice(start - sep.length, start) === sep) start -= sep.length;
              next = next.slice(0, start) + next.slice(end);
            }
          } else {
            next = mineBlocks.map(b => b.re).reduce((x, re) => x.replace(re, '\n'), cur).replace(/\n+$/, '\n');
            if (rec.docNoEol) next = next.replace(/\n+$/, '');
          }
          if (!next.trim() && rec.createdDoc) fs.rmSync(tg.doc, { force: true }); else fs.writeFileSync(tg.doc, next);
        }
        delete rec.createdDoc; delete rec.blocks; delete rec.docNoEol; delete rec.docSeps;
      } });
    }
    if (linkState(tg.skill) === 'ours') plan.push({ file: tg.skill, action: 'unlink', apply: () => fs.rmSync(tg.skill, { force: true }) });
    const ctx = { known };
    ctx.phase = 'before-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
    if (rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec, adapter.hooks(), { full: true, why: unsafeFile(adapter, tg, tg.hooks) ? linkWhy(tg) : undefined }));
    else { delete rec.noHooks; delete rec.hookIds; }
    ctx.phase = 'after-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
  }
  // 撤销后 skills/ 和这家声明的别的文件夹（targets 的 tidyDirs，比如 Codex 的 rules/）空了就删掉（不删里面还有东西的）
  if (remove && plan.length) plan.push({ file: path.join(tg.base, 'skills'), action: 'tidy', apply: () => {
    for (const d of [path.dirname(tg.skill), ...(tg.tidyDirs || [])]) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch {} }
  } });
  if (!dryRun) {
    for (const step of plan) if (step.apply) step.apply();
    // --no-hooks：钩子真的撤掉了才记「关了」；文件读不了、撤不掉的话先不记，状态和文件里实际装着的保持一致（修好后再跑一次就撤掉）
    if (!remove) { if (hooks) delete rec.noHooks; else if (!rec.hooksAdded) rec.noHooks = true; }
    state[agent] = rec; if (remove && !Object.keys(rec).length) delete state[agent];
    writeState(state);
  }
  return plan.map(({ apply, ...x }) => x);
}

// 更新时调用：把以前装过的接入刷新到当前版本（规则段落的文字、放行规则、沙盒规则、钩子）。
// 只动这一份安装以前装过的东西：没接入过（比如试装）、用户自己写了规则、已经撤掉的、用户自己删掉的钩子和放行，都不加回来。
// 返回改了哪些，Codex 的钩子改了要用户重新信任（codexTrust）
export function refresh(agent) {
  const adapter = adapterFor(agent); const codec = codecFor(adapter.hookFile);
  const tg = targets(agent); const state = readState(); const done = [];
  if (!state[agent]) return { changes: done, codexTrust: false };
  const rec = state[agent];
  const mine = new Set(rec.blocks || ['publish', 'decide']);
  for (const b of BLOCKS(agent)) {
    if (!mine.has(b.id)) continue;
    const rdd = readConfigFile(tg.doc);
    if (rdd.state !== 'ok' || unsafeFile(adapter, tg, tg.doc)) continue; // 没有或读不了：不动
    const doc = rdd.text;
    if (!hasSep(rec, b)) { // 老记录（没记分隔符）：老办法，不把老的 LF 段改成 CRLF
      const block = b.text();
      if (b.re.test(doc) && !doc.includes(block)) { fs.writeFileSync(tg.doc, doc.replace(b.re, `\n${block}`)); done.push({ file: tg.doc, detail: t('updated the FolioPier AI rule to this version') }); }
      continue;
    }
    const block = withEol(b.text(), eolOf(doc));
    if (b.ex.test(doc) && !doc.includes(block)) { fs.writeFileSync(tg.doc, doc.replace(b.ex, () => block)); done.push({ file: tg.doc, detail: t('updated the FolioPier AI rule to this version') }); }
  }
  adapter.extraRefresh?.(tg, rec, done);
  let codexTrust = false;
  if (rec.hooksAdded && !unsafeFile(adapter, tg, tg.hooks)) {
    const f = tg.hooks; const all = adapter.hooks();
    try {
      const hf = readHooks(codec, f, all);
      // 读不了的文件不重写（也不当成「用户把钩子都删了」）；doctor 会报出来
      if (hf.kind === 'ok') {
        const { raw, j } = hf;
        const skip = rec.hookIds ? userRemoved(agent, rec, j) : new Set();
        const list = all.filter(x => !skip.has(x.event));
        if (!codec.has(j, list)) {
          const write = () => {
            const made = codec.add(j, all, { skip });
            if (Array.isArray(made)) rec.createdHookEvents = [...new Set([...(rec.createdHookEvents || []), ...made])];
            writeJsonLike(f, j, raw);
          };
          const after = adapter.aroundHooksWrite ? adapter.aroundHooksWrite(tg, j, write) : (write(), null);
          done.push({ file: f, detail: t('brought the hooks up to date') });
          if (after) { done.push(...after.changes); codexTrust = Boolean(after.trustPending); }
        }
        const ids = [...new Set([...(rec.hookIds || []), ...all.map(x => x.event)])];
        if (JSON.stringify(ids) !== JSON.stringify(rec.hookIds)) { rec.hookIds = ids; if (!done.length) done.push({ file: STATE, detail: t('noted which hooks are installed') }); }
      }
    } catch {}
  }
  if (done.length) { state[agent] = rec; writeState(state); }
  return { changes: done, codexTrust };
}

// doctor 用：装过钩子才查。钩子齐不齐、指向的 node 和脚本还在不在，加上这家独有的（Codex：信任了几条，读 config.toml 的 hooks.state，只读）
// 返回 { complete, missing, problems, fix, ...extraHealth 的其他字段（Codex 的 untrusted）}
export function hookHealth(agent) {
  const adapter = adapterFor(agent); const codec = codecFor(adapter.hookFile);
  const tg = targets(agent); const rec = readState()[agent] || {};
  if (!rec.hooksAdded) return null;
  const bad = (problem, fix) => ({ untrusted: null, problems: [problem], fix, blocked: true, complete: false, missing: [] });
  if (unsafeFile(adapter, tg, tg.hooks)) return bad(`${tg.hooks} ${linkWhy(tg)}`, t('Replace the link with a real file inside that folder, or remove the link'));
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
