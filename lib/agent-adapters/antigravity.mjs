// Antigravity：~/.gemini/config 下的 GEMINI.md、skills/mydash、hooks.json。
// 只写 ~/.gemini/config/ 里的文件；~/.gemini/GEMINI.md 和 ~/.gemini/settings.json 是 Gemini CLI 的，一个字都不碰。
// 没有放行规则（不动 ~/.gemini/config/config.json）；没有钩子信任，所以首页不需要「允许」那张卡。
// hooks.json 的顶层是一个个钩子组：只有名叫 foliopier 的那一组是我们的（读写见 common.mjs 的 antigravity-hooks codec）。
// 钩子做什么由 bin/agent-state.mjs 和 bin/agent-ask.mjs 决定；它们对不想管的调用必须什么都不输出（输出 {} 会让 Antigravity 拒绝工具调用）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from '../i18n.mjs';
import { stateCmd, askCmd } from './common.mjs';
import { antigravityRoot } from '../antigravity-store.mjs';

// Antigravity 的钩子超时上限是 600 秒
const ASK_TIMEOUT = 600;
const HOOKS = () => [
  { event: 'SessionStart', command: stateCmd('start', 'antigravity'), timeout: 5 },
  { event: 'PreInvocation', command: stateCmd('busy', 'antigravity'), timeout: 5 },
  { event: 'Stop', command: stateCmd('idle', 'antigravity'), timeout: 5 },
  { event: 'PreToolUse', matcher: '^(ask_question|run_command|write_file|edit_file)$', command: askCmd('antigravity'), timeout: ASK_TIMEOUT },
];

// 第二段规则：要用户拍板、动手的事交给 FolioPier AI。Antigravity 有 ask_question，run_command 的沙盒连不上 127.0.0.1
const DECIDE = {
  en: `## Decisions and to-dos for the user go to FolioPier AI
- When the user has to choose or decide, do not leave it as a question at the end of your reply. For a short, single choice, use the ask_question tool: it shows in Antigravity and in the user's FolioPier AI at the same time. For a long write-up with several decisions, publish a FolioPier AI approval form (\`foliopier publish\` with an approval code block; format: the \`foliopier\` skill).
- The Antigravity sandbox cannot reach 127.0.0.1, where FolioPier AI runs. Run every \`foliopier\` command that talks to the service (\`foliopier approvals …\`, \`todos …\`, \`ask\`, \`asks\`, \`feedback\`, \`doctor\`, and \`publish\` if it says it cannot reach the service) with run_command and \`BypassSandbox: true\`.
- After publishing an approval form, run \`foliopier approvals wait <project/slug>\` with run_command, \`BypassSandbox: true\` and a small \`WaitMsBeforeAsync\` (for example 1000), so it moves to the background. When the user submits, the command finishes and Antigravity wakes you with its output. If they answer in the conversation instead, close the form: \`foliopier approvals close <project/slug> --note "<what was decided>"\`. After handling an answer from the page: \`foliopier approvals done <answer id>\`.
- Things only the user can do (type a password, log in, click approve in a console) go in a to-do: \`foliopier publish … --type todo\` with a \`- [ ]\` list. If a command can tell whether an item is done, end it with \`<!-- check: <command> -->\` and it ticks itself. When the user says one is done: \`foliopier todos done <project/slug> "<start of the item>"\`. Also run \`foliopier todos wait <project/slug>\` in the background the same way.
- The user can ask about an approval question or a to-do item on the page. When that wakes you, answer in one or two sentences: \`foliopier asks reply <question id> "<answer>"\`.`,
  zh: `## 要用户拍板、动手的事，交给 FolioPier AI
- 要用户做选择或拍板时，不要只在回复末尾用文字问。简短的、单个的选择，用 ask_question 工具问：它会同时出现在 Antigravity 和用户的 FolioPier AI 上。先写了一大段内容、要连着拍好几个板的，发 FolioPier AI 审批单（\`foliopier publish\`，内容里放审批单代码块，写法见 FolioPier AI skill）。
- Antigravity 的沙盒连不上 127.0.0.1，FolioPier AI 就跑在那里。所有要连 FolioPier AI 服务的 \`foliopier\` 命令（\`foliopier approvals …\`、\`todos …\`、\`ask\`、\`asks\`、\`feedback\`、\`doctor\`，\`publish\` 报连不上服务时也一样），用 run_command 运行，并带上 \`BypassSandbox: true\`。
- 发完审批单，用 run_command 跑 \`foliopier approvals wait <项目/slug>\`，带 \`BypassSandbox: true\` 和很小的 \`WaitMsBeforeAsync\`（比如 1000），让它转到后台。用户提交后命令结束，Antigravity 会带着输出叫醒你。用户在对话里直接答了，就关掉网页上那张：\`foliopier approvals close <项目/slug> --note "定了什么"\`；处理完网页上的答复：\`foliopier approvals done <答复 id>\`。
- 只有用户自己能做的事（输密码、登录网站、在后台点批准），发待办：\`foliopier publish … --type todo\`，内容写成 \`- [ ]\` 清单。能用命令判断做没做完的项，末尾加 \`<!-- check: 命令 -->\`，做完会自动勾上。用户说某项做完了：\`foliopier todos done <项目/slug> "<那一项开头几个字>"\`。发完也用同样的办法在后台跑 \`foliopier todos wait <项目/slug>\`。
- 用户会在审批题、待办项上「问一下」。被叫醒后用一两句话回答：\`foliopier asks reply <问题 id> "回答"\`。`,
};

const home = () => process.env.MYDASH_ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini', 'config');

export default {
  id: 'antigravity',
  home,
  targets: base => ({ base, doc: path.join(base, 'GEMINI.md'), skill: path.join(base, 'skills', 'mydash'), hooks: path.join(base, 'hooks.json') }),
  // 装了 Antigravity = 它的数据目录在（~/.gemini/config 可能是我们接入时才建的）
  present: () => fs.existsSync(antigravityRoot()),
  // 只写自己配置目录里的文件：GEMINI.md、hooks.json 若是指到目录外（比如 Gemini CLI 的规则）的链接，就不顺着它写
  confineWrites: true,
  hookFile: 'antigravity-hooks',
  hooks: HOOKS,
  hookDetail: () => t('note whether Antigravity is busy; bring its questions and command approvals to FolioPier AI. File-edit approvals stay in Antigravity, except with the away option while FolioPier AI cannot reach it'),
  decideText: lang => DECIDE[lang] || DECIDE.en,
  // 没有放行规则可写（沙盒靠 run_command 的 BypassSandbox 绕过）：这一项不适用，不算缺
  extraStatus: () => ({ permissions: 'n/a' }),
};
