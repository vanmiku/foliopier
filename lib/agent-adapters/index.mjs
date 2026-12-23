// 适配器目录：登记表（../agents.mjs）里 integrate: true 的每一家，在这里有一个手写的适配器。
// 适配器是一个对象：
//   id, home()                        配置根目录（尊重 MYDASH_<ID>_HOME 等环境变量）
//   homes?()                          配置目录不止一个时（WorkBuddy 国内版、国际版）：[{ key, base }]，key 是它在 state/integrations.json 里的名字，第一个用 agent 的 id；home() 返回第一个
//   targets(base)                     { base, doc, skill, hooks, ...extra }：要写的文件。不写规则、只链 skill 的（OpenClaw）不给 doc
//   present?(tg)                      这家 agent 装了没有（默认：配置目录 targets.base 在不在；Antigravity 看它的数据目录）
//   targets 里可加 tidyDirs: [路径]   撤销后空了就删的文件夹（skills/ 总是会清理）
//   hookFile                          钩子写在哪种文件里：'claude-settings' | 'codex-hooks' | 'antigravity-hooks'。没有钩子可装的 agent（DeepSeek Harness）不写这一项，targets 里的 hooks、下面的 hooks() 和 hookDetail() 也都不写
//   hooks()                           [{ event, matcher?, command, timeout, statusMessage? }]
//   hookDetail()                      预览里"装钩子"那一行的说明
//   decideText(lang)                  规则里"要用户拍板、动手的事"那一段的文字；不写就没有这一段（只做发布和看会话的）
//   publishNote?(lang)                接在发布规则后面的一条（它的沙盒怎么放行 foliopier 之类）
//   以下都可选：
//   standIn(tg)                         它没有自己的规则文件、正读着别的文件顶替时，返回那个文件（OpenCode 读 ~/.claude/CLAUDE.md）：不新建规则文件
//   trustPending() / trustAction        这家要用户在它自己那边信任钩子（Codex）：还有几条没信任、首页「允许」按钮的 data-setup 名字
//   hookNote()                        装完钩子后额外提醒用户的一句（Codex：要在 Codex 里信任）
//   aroundHooksWrite(tg, j, write)    包住写钩子文件这一步（Codex：写完把用户信任过的换成新指纹）；返回 { changes, trustPending }
//   extraInstall(tg, rec, plan, ctx)  ctx.phase 是 'before-hooks' 或 'after-hooks'，各调用一次；往 plan 里加 { file, action, detail, apply }
//                                     before-hooks 里可设 ctx.skipHooks = true：这个文件有问题，钩子别动它
//                                     ctx.io：这次运行的读法（read / fail / ok）：配置文件都经 io.read 读；读不了、坏了的，这次运行里别的步骤也不再碰
//                                     apply(io) 只做文件操作，不直接改 rec：写成功了返回一个改 rec 的函数（或 true），失败返回 null
//   extraRemove(tg, rec, plan, ctx)   同上，ctx 还有 known（这份安装接入过）
//   extraStatus(tg)                   { <名字>: boolean | 'n/a' }：false 的名字会出现在 status().missing 里；'n/a'（这一项对这家不适用，比如 Antigravity 没有放行规则）不算缺
//   confineWrites                     true：只写自己配置目录（targets.base）里的文件；配置目录本身是解不开的链接、或规则文件 / hooks.json / skills 是指到目录外的链接，就不写，status / doctor 里报出来
//   extraRefresh(tg, rec, done, io)   更新：往 done 里加 { file, detail }；io 同上
//   extraHealth(tg, j)                doctor：{ problems: string[], fix?, ...其他字段 }
import fs from 'node:fs';
import claude from './claude.mjs';
import codex from './codex.mjs';
import antigravity from './antigravity.mjs';
import workbuddy from './workbuddy.mjs';
import opencode from './opencode.mjs';
import deepseek from './deepseek.mjs';
import openclaw from './openclaw.mjs';
import grok from './grok.mjs';

const ADAPTERS = { claude, codex, antigravity, workbuddy, opencode, deepseek, openclaw, grok };
export const adapterFor = id => (Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id] : null);
// 这台电脑上有没有这家 agent（没有适配器的算没有）
export function agentPresent(id) {
  const ad = adapterFor(id);
  if (!ad) return false;
  return (ad.homes ? ad.homes().map(p => p.base) : [ad.home()]).some(base => (ad.present ? ad.present(ad.targets(base)) : fs.existsSync(base)));
}
