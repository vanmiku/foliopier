// Grok Build（以前的 Cursor 桌面版）：只加 ~/.grok/skills/mydash 这个链接。只做发布和看会话。
// 不写规则：它没有全局规则文件（用户规则存在它的设置数据库里），skill 的说明已经讲了什么时候用。
// 不装钩子：它的钩子答不了自己的提问和计划确认；忙不忙从会话记录里看（lib/grok-store.mjs）。
// 它默认也会跑 Claude Code 的钩子，我们的钩子认得出来、什么都不做（agents.mjs 的 HOOK_HOSTS）。
import path from 'node:path';
import { home } from '../grok-store.mjs';

export default {
  id: 'grok',
  home,
  targets: base => ({ base, skill: path.join(base, 'skills', 'mydash') }),
};
