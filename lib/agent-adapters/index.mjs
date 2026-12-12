// 适配器目录：登记表（../agents.mjs）里 integrate: true 的每一家，在这里有一个手写的适配器。
// 适配器是一个对象：
//   id, home()                        配置根目录（尊重 MYDASH_<ID>_HOME 等环境变量）
//   targets(base)                     { base, doc, skill, hooks, ...extra }：要写的文件
//   hookFile                          钩子写在哪种文件里：'claude-settings' | 'codex-hooks' | 'antigravity-hooks'
//   hooks()                           [{ event, matcher?, command, timeout, statusMessage? }]
//   hookDetail()                      预览里"装钩子"那一行的说明
//   decideText(lang)                  规则里"要用户拍板、动手的事"那一段的文字
//   以下都可选：
//   trustPending() / trustAction        这家要用户在它自己那边信任钩子（Codex）：还有几条没信任、首页「允许」按钮的 data-setup 名字
//   hookNote()                        装完钩子后额外提醒用户的一句（Codex：要在 Codex 里信任）
//   aroundHooksWrite(tg, j, write)    包住写钩子文件这一步（Codex：写完把用户信任过的换成新指纹）；返回 { changes, trustPending }
//   extraInstall(tg, rec, plan, ctx)  ctx.phase 是 'before-hooks' 或 'after-hooks'，各调用一次；往 plan 里加 { file, action, detail, apply }
//                                     before-hooks 里可设 ctx.skipHooks = true：这个文件有问题，钩子别动它
//   extraRemove(tg, rec, plan, ctx)   同上，ctx 还有 known（这份安装接入过）
//   extraStatus(tg)                   { <名字>: boolean }：false 的名字会出现在 status().missing 里
//   extraRefresh(tg, rec, done)       更新：往 done 里加 { file, detail }
//   extraHealth(tg, j)                doctor：{ problems: string[], fix?, ...其他字段 }
import claude from './claude.mjs';
import codex from './codex.mjs';

const ADAPTERS = { claude, codex };
export const adapterFor = id => (Object.hasOwn(ADAPTERS, id) ? ADAPTERS[id] : null);
