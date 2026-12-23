// DeepSeek Harness（dsh）：~/.dsh（或 DSH_HOME）下的 AGENTS.md 和 skills/mydash。只做发布和看会话。
// 没有钩子可装：它自己的钩子桥是实验功能，要用户在配置里打开，也接不住提问和审批；忙不忙从会话文件里看（lib/deepseek-session.mjs）。
import path from 'node:path';
import { home } from '../deepseek-store.mjs';

// 它的沙盒只管写文件：发布要写 ~/.mydash，会被拦一次；连本地服务不受影响
const NOTE = {
  en: '- `foliopier publish` writes to `~/.mydash`, outside the workspace. If the sandbox denies it, run the same command again with `sandbox_permissions: "danger-full-access"` and a one-sentence `justification`; the user approves it.',
  zh: '- `foliopier publish` 要写 `~/.mydash`，在工作区外面。被沙盒拦住时，把同一条命令再跑一次，带上 `sandbox_permissions: "danger-full-access"` 和一句话的 `justification`，由用户批准。',
};
export default {
  id: 'deepseek',
  home,
  targets: base => ({ base, doc: path.join(base, 'AGENTS.md'), skill: path.join(base, 'skills', 'mydash') }),
  publishNote: lang => NOTE[lang] || NOTE.en,
};
