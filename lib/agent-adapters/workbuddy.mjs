// WorkBuddy（腾讯，国内版和国际版）：各自配置目录下的 CODEBUDDY.md、skills/mydash、settings.json。
// 它的内核是 CodeBuddy Code，settings.json 里钩子的写法和 Claude Code 一样。两个版本各接各的（homes），对外是同一家。
//   ~/.workbuddy（国内版）· ~/.workbuddy-ai（国际版）
// 没有提问和权限的钩子：它的选择题先显示、答完才触发钩子，钩子答不了；命令默认在沙盒里直接跑，很少要批准。
// 所以单个选择走后台的 `foliopier ask`：命令结束时 WorkBuddy 会把 agent 叫醒，有后台命令在跑时它也不会收走会话。
import path from 'node:path';
import { t } from '../i18n.mjs';
import { stateCmd } from './common.mjs';
import { editions } from '../workbuddy-store.mjs';

const HOOKS = () => [
  { event: 'UserPromptSubmit', command: stateCmd('busy', 'workbuddy'), timeout: 5 },
  { event: 'Stop', command: stateCmd('idle', 'workbuddy'), timeout: 5 },
  // 空闲半分钟后它会放掉会话进程，这时触发 SessionEnd：会话并没有结束，用户随时能接着说，所以记 idle
  { event: 'SessionEnd', command: stateCmd('idle', 'workbuddy'), timeout: 5 },
];

const DECIDE = {
  en: `## Decisions and to-dos for the user go to FolioPier AI
- When the user has to choose or decide, do not leave it as a question at the end of your reply, and do not use the AskUserQuestion tool: it shows only in this window and does not reach the user's phone. For a short, single choice, write the question and the options in your reply, run \`foliopier ask "<question>" "<option 1>" "<option 2>"\` with the Bash tool and \`run_in_background: true\`, and end your turn (do not wait for it with TaskOutput). When the user answers in FolioPier AI, the command finishes and wakes you; its output is the user's own answer, so act on it. If they answer in the conversation instead, stop that background command, which also closes the question on their page.
- For a long write-up with several decisions, publish a FolioPier AI approval form (format: the \`foliopier\` skill), then run \`foliopier approvals wait <project/slug>\` in the background the same way. If they answer in the conversation instead, close the form: \`foliopier approvals close <project/slug> --note "<what was decided>"\`. After handling an answer from the page: \`foliopier approvals done <answer id>\`.
- Things only the user can do (type a password, log in, click approve in a console) go in a to-do: \`foliopier publish … --type todo\` with a \`- [ ]\` list. If a command can tell whether an item is done, end it with \`<!-- check: <command> -->\` and it ticks itself. When the user says one is done: \`foliopier todos done <project/slug> "<start of the item>"\`. Also run \`foliopier todos wait <project/slug>\` in the background.
- The user can ask about an approval question or a to-do item on the page. When that wakes you, answer in one or two sentences: \`foliopier asks reply <question id> "<answer>"\`.`,
  zh: `## 要用户拍板、动手的事，交给 FolioPier AI
- 要用户做选择或拍板时，不要只在回复末尾用文字问，也不要用 AskUserQuestion 工具：它只显示在这个窗口里，到不了用户的手机。简短的、单个的选择，在回复里写清问题和选项，用 Bash 工具加 \`run_in_background: true\` 运行 \`foliopier ask "<问题>" "<选项 1>" "<选项 2>"\`，然后结束这一轮（不要用 TaskOutput 等着）。用户在 FolioPier AI 上答了，命令就会结束并叫醒你，它输出的就是用户本人的答案，照着做。用户在对话里直接答了，就停掉那条后台命令，网页上的题也会跟着关掉。
- 先写了一大段内容、要连着拍好几个板的，发 FolioPier AI 审批单（写法见 FolioPier AI skill），再用同样的办法在后台跑 \`foliopier approvals wait <项目/slug>\`。用户在对话里直接答了，就关掉网页上那张：\`foliopier approvals close <项目/slug> --note "定了什么"\`；处理完网页上的答复：\`foliopier approvals done <答复 id>\`。
- 只有用户自己能做的事（输密码、登录网站、在后台点批准），发待办：\`foliopier publish … --type todo\`，内容写成 \`- [ ]\` 清单。能用命令判断做没做完的项，末尾加 \`<!-- check: 命令 -->\`，做完会自动勾上。用户说某项做完了：\`foliopier todos done <项目/slug> "<那一项开头几个字>"\`。发完也在后台跑 \`foliopier todos wait <项目/slug>\`。
- 用户会在审批题、待办项上「问一下」。被叫醒后用一两句话回答：\`foliopier asks reply <问题 id> "回答"\`。`,
};

export default {
  id: 'workbuddy',
  home: () => editions()[0].base,
  homes: () => editions().map(({ key, base }) => ({ key, base })),
  targets: base => ({ base, doc: path.join(base, 'CODEBUDDY.md'), skill: path.join(base, 'skills', 'mydash'), hooks: path.join(base, 'settings.json') }),
  hookFile: 'claude-settings',
  hooks: HOOKS,
  hookDetail: () => t('note whether WorkBuddy is busy, and remind it of open approval forms and to-dos'),
  decideText: lang => DECIDE[lang] || DECIDE.en,
  // 没有放行规则要写：它默认不问就能跑 foliopier 命令
  extraStatus: () => ({ permissions: 'n/a' }),
};
