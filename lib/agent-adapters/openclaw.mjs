// OpenClaw：只加 ~/.openclaw（或 OPENCLAW_STATE_DIR）/skills/mydash 这个链接，它的每个 agent 都读得到。只做发布和看会话。
// 不写规则：它的规则文件（AGENTS.md）每个 agent 的工作区各有一份，是用户和 agent 一起在改的，skill 的说明已经讲了什么时候用。
// 没有钩子可装：它的钩子是跑在它自己进程里的插件；提问和审批在它的聊天里答，忙不忙从它的会话列表里看（lib/openclaw-store.mjs）。
import path from 'node:path';
import { home } from '../openclaw-store.mjs';

export default {
  id: 'openclaw',
  home,
  targets: base => ({ base, skill: path.join(base, 'skills', 'mydash') }),
};
