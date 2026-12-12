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
import { APP, STATE, readState, writeState, readText, writeJsonLike, codecFor } from './agent-adapters/common.mjs';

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

const markRe = (b, e) => new RegExp(`\\n?${b}[\\s\\S]*?${e}\\n?`);
const blockRe = markRe(BEGIN, END), decideRe = markRe(DBEGIN, DEND);
// 两段规则：发布；要用户拍板、动手的事。用户自己写过的（own）就不再加
const BLOCKS = agent => [
  { id: 'publish', re: blockRe, own: /(?:mydash|foliopier) publish/, text: () => `${BEGIN}\n${RULE[lang()] || RULE.en}\n${END}\n`,
    detail: () => t('a short rule: publish deliverables with FolioPier AI and report the URL'), ownDetail: () => t('already mentions foliopier publish; left as is') },
  { id: 'decide', re: decideRe, own: /(?:mydash|foliopier) (approvals|ask)\b/, text: () => `${DBEGIN}\n${adapterFor(agent).decideText(lang())}\n${DEND}\n`,
    detail: () => t('a short rule: choices, approval forms and to-dos for the user go through FolioPier AI'), ownDetail: () => t('already mentions foliopier approvals or foliopier ask; left as is') },
];
function blockState(text, b) {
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

export function status(agent) {
  const adapter = adapterFor(agent);
  const tg = targets(agent); const rec = readState()[agent] || {};
  const present = adapter.present ? adapter.present(tg) : fs.existsSync(tg.base); // 默认看配置目录在不在；Antigravity 看它的数据目录
  const text = readText(tg.doc); const [pb, db] = BLOCKS(agent);
  const out = { agent, present, doc: blockState(text, pb), decide: blockState(text, db), skill: linkState(tg.skill) };
  // 这家独有的项（Claude：permissions；Codex：rules）。值是 false 的，名字进 missing
  const extra = adapter.extraStatus ? adapter.extraStatus(tg) : {};
  Object.assign(out, extra);
  let hj = {}; try { hj = JSON.parse(readText(tg.hooks) || '{}'); } catch {}
  out.hooks = rec.noHooks ? 'off' : codecFor(adapter.hookFile).has(hj, wantedHooks(agent, rec, hj)) ? 'ok' : 'missing';
  const has = s => s === 'block' || s === 'own-rule';
  out.missing = [!has(out.doc) && 'publish-rule', !has(out.decide) && 'decide-rule', out.skill !== 'ours' && 'skill', ...Object.keys(extra).filter(k => extra[k] === false), out.hooks === 'missing' && 'hooks'].filter(Boolean);
  out.integrated = !out.missing.length;
  return out;
}

function removeHooksStep(f, rec, codec) {
  return { file: f, action: 'remove-hooks', apply: () => {
    try {
      const raw = readText(f); const j = JSON.parse(raw || '{}'); codec.drop(j, { removeEmptyKey: rec.createdHooksKey });
      if (!Object.keys(j).length && rec.createdHooksFile) fs.rmSync(f, { force: true }); // 文件是我们建的、删完只剩 {}：整个删掉
      else writeJsonLike(f, j, raw);
    } catch {}
    delete rec.hooksAdded; delete rec.createdHooksFile; delete rec.createdHooksKey;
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
    const text0 = readText(tg.doc);
    for (const b of BLOCKS(agent)) {
      const ds = blockState(text0, b);
      if (ds === 'own-rule') { plan.push({ file: tg.doc, action: 'skip', detail: b.ownDetail() }); continue; }
      plan.push({ file: tg.doc, action: ds === 'block' ? 'update-block' : 'append-block', detail: b.detail(), apply: () => {
        if (ds === 'missing-file' && readText(tg.doc) == null) rec.createdDoc = true;
        const cur = readText(tg.doc) || ''; const block = b.text();
        if (cur && !cur.endsWith('\n') && !(rec.blocks || []).length) rec.docNoEol = true; // 原文件末尾没有换行：撤销时照样去掉
        const next = b.re.test(cur) ? cur.replace(b.re, `\n${block}`) : `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${cur ? '\n' : ''}${block}`;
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
      if (!hooks && rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec));
      if (hooks) {
        let hj = {}; let hbad = false; const hraw = readText(tg.hooks);
        if (hraw != null) { try { hj = JSON.parse(hraw); } catch { hbad = true; } }
        if (hbad) plan.push({ file: tg.hooks, action: 'skip', detail: t('not valid JSON; left as is') });
        else if (!codec.usable(hj)) plan.push({ file: tg.hooks, action: 'skip', detail: t('not in the shape FolioPier AI expects; left as is') });
        else if (!codec.has(hj, adapter.hooks())) {
          plan.push({ file: tg.hooks, action: 'add-hooks', detail: adapter.hookDetail(), apply: () => {
            const raw1 = readText(tg.hooks);
            if (raw1 == null) rec.createdHooksFile = true;
            const cur = JSON.parse(raw1 || '{}');
            if (!rec.hooksAdded && !codec.rootKeyExists(cur)) rec.createdHooksKey = true;
            const write = () => { codec.add(cur, adapter.hooks()); fs.mkdirSync(path.dirname(tg.hooks), { recursive: true }); writeJsonLike(tg.hooks, cur, raw1); };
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
    const cur = readText(tg.doc);
    const res = BLOCKS(agent).filter(b => mine.has(b.id)).map(b => b.re);
    if (cur != null && res.some(re => re.test(cur))) plan.push({ file: tg.doc, action: 'remove-block', apply: () => {
      let next = res.reduce((x, re) => x.replace(re, '\n'), cur).replace(/\n+$/, '\n');
      if (rec.docNoEol) next = next.replace(/\n+$/, '');
      if (!next.trim() && rec.createdDoc) fs.rmSync(tg.doc, { force: true }); else fs.writeFileSync(tg.doc, next);
      delete rec.createdDoc; delete rec.blocks; delete rec.docNoEol;
    } });
    if (linkState(tg.skill) === 'ours') plan.push({ file: tg.skill, action: 'unlink', apply: () => fs.rmSync(tg.skill, { force: true }) });
    const ctx = { known };
    ctx.phase = 'before-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
    if (rec.hooksAdded) plan.push(removeHooksStep(tg.hooks, rec, codec));
    delete rec.noHooks; delete rec.hookIds;
    ctx.phase = 'after-hooks'; adapter.extraRemove?.(tg, rec, plan, ctx);
  }
  // 撤销后 skills/ 和这家声明的别的文件夹（targets 的 tidyDirs，比如 Codex 的 rules/）空了就删掉（不删里面还有东西的）
  if (remove && plan.length) plan.push({ file: path.join(tg.base, 'skills'), action: 'tidy', apply: () => {
    for (const d of [path.dirname(tg.skill), ...(tg.tidyDirs || [])]) { try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch {} }
  } });
  if (!remove) { if (hooks) delete rec.noHooks; else rec.noHooks = true; }
  if (!dryRun) {
    for (const step of plan) if (step.apply) step.apply();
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
    const doc = readText(tg.doc); const block = b.text();
    if (doc != null && b.re.test(doc) && !doc.includes(block)) { fs.writeFileSync(tg.doc, doc.replace(b.re, `\n${block}`)); done.push({ file: tg.doc, detail: t('updated the FolioPier AI rule to this version') }); }
  }
  adapter.extraRefresh?.(tg, rec, done);
  let codexTrust = false;
  if (rec.hooksAdded) {
    const f = tg.hooks; const all = adapter.hooks();
    try {
      const raw = readText(f); const j = JSON.parse(raw || '{}');
      const skip = rec.hookIds ? userRemoved(agent, rec, j) : new Set();
      const list = all.filter(x => !skip.has(x.event));
      if (codec.usable(j) && !codec.has(j, list)) {
        const write = () => { codec.add(j, all, { skip }); writeJsonLike(f, j, raw); };
        const after = adapter.aroundHooksWrite ? adapter.aroundHooksWrite(tg, j, write) : (write(), null);
        done.push({ file: f, detail: t('brought the hooks up to date') });
        if (after) { done.push(...after.changes); codexTrust = Boolean(after.trustPending); }
      }
      const ids = [...new Set([...(rec.hookIds || []), ...all.map(x => x.event)])];
      if (JSON.stringify(ids) !== JSON.stringify(rec.hookIds)) { rec.hookIds = ids; if (!done.length) done.push({ file: STATE, detail: t('noted which hooks are installed') }); }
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
  let j = {}; try { j = JSON.parse(readText(tg.hooks) || '{}'); } catch {}
  const complete = codec.has(j, wantedHooks(agent, rec, j));
  const missing = [...new Set(codec.ours(j).flatMap(h => [...h.command.matchAll(/"([^"]+)"/g)].map(m => m[1])).filter(p => !fs.existsSync(p)))];
  const extra = adapter.extraHealth ? adapter.extraHealth(tg, j) : {};
  return { untrusted: null, problems: [], ...extra, complete, missing };
}
