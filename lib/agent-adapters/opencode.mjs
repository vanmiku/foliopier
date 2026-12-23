// OpenCode（第 2 版）：~/.config/opencode 下的 AGENTS.md 和 skills/mydash。
// 没有钩子：它的提问和审批、忙不忙，由服务进程直接问它的本地接口（lib/opencode-watch.mjs），接入记录在就开始问。
// 它没有自己的 AGENTS.md 时会改读 ~/.claude/CLAUDE.md。这时新建 AGENTS.md 会让用户写在 CLAUDE.md 里的规则全部失效，所以不建（standIn），
// 只装 skill；用户以后自己写了 AGENTS.md，再接入一次就会加上规则。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configHome } from '../opencode-store.mjs';

const DECIDE = {
  en: `## Decisions and to-dos for the user go to FolioPier AI
- When the user has to choose or decide, do not leave it as a question at the end of your reply. For a short, single choice, use the question tool: it shows in OpenCode and in the user's FolioPier AI at the same time. For a long write-up with several decisions, publish a FolioPier AI approval form (\`foliopier publish\` with an approval code block; format: the \`foliopier\` skill).
- After publishing an approval form, run \`foliopier approvals wait <project/slug>\` with the shell tool and \`background: true\`, and end your turn. When the user submits, the command finishes and wakes you with its output. If they answer in the conversation instead, close the form: \`foliopier approvals close <project/slug> --note "<what was decided>"\`. After handling an answer from the page: \`foliopier approvals done <answer id>\`.
- Things only the user can do (type a password, log in, click approve in a console) go in a to-do: \`foliopier publish … --type todo\` with a \`- [ ]\` list. If a command can tell whether an item is done, end it with \`<!-- check: <command> -->\` and it ticks itself. When the user says one is done: \`foliopier todos done <project/slug> "<start of the item>"\`. Also run \`foliopier todos wait <project/slug>\` in the background the same way.
- The user can ask about an approval question or a to-do item on the page. When that wakes you, answer in one or two sentences: \`foliopier asks reply <question id> "<answer>"\`.`,
  zh: `## 要用户拍板、动手的事，交给 FolioPier AI
- 要用户做选择或拍板时，不要只在回复末尾用文字问。简短的、单个的选择，用 question 工具问：它会同时出现在 OpenCode 和用户的 FolioPier AI 上。先写了一大段内容、要连着拍好几个板的，发 FolioPier AI 审批单（\`foliopier publish\`，内容里放审批单代码块，写法见 FolioPier AI skill）。
- 发完审批单，用 shell 工具加 \`background: true\` 运行 \`foliopier approvals wait <项目/slug>\`，然后结束这一轮。用户提交后命令结束，会带着输出叫醒你。用户在对话里直接答了，就关掉网页上那张：\`foliopier approvals close <项目/slug> --note "定了什么"\`；处理完网页上的答复：\`foliopier approvals done <答复 id>\`。
- 只有用户自己能做的事（输密码、登录网站、在后台点批准），发待办：\`foliopier publish … --type todo\`，内容写成 \`- [ ]\` 清单。能用命令判断做没做完的项，末尾加 \`<!-- check: 命令 -->\`，做完会自动勾上。用户说某项做完了：\`foliopier todos done <项目/slug> "<那一项开头几个字>"\`。发完也用同样的办法在后台跑 \`foliopier todos wait <项目/slug>\`。
- 用户会在审批题、待办项上「问一下」。被叫醒后用一两句话回答：\`foliopier asks reply <问题 id> "回答"\`。`,
};
const claudeRules = () => path.join(process.env.MYDASH_CLAUDE_HOME || path.join(os.homedir(), '.claude'), 'CLAUDE.md');

export default {
  id: 'opencode',
  home: configHome,
  targets: base => ({ base, doc: path.join(base, 'AGENTS.md'), skill: path.join(base, 'skills', 'mydash') }),
  standIn: tg => (!fs.existsSync(tg.doc) && fs.existsSync(claudeRules()) ? claudeRules() : null),
  decideText: lang => DECIDE[lang] || DECIDE.en,
};
