#!/usr/bin/env node
// Claude Code / Codex 钩子用：记下 agent 现在忙不忙。UserPromptSubmit（用户发了消息，或后台任务把 agent 叫醒）记 busy，
// Stop（答完一轮）记 idle，SessionEnd（会话关了）记 ended。用法：agent-state.mjs busy|idle|ended [claude|codex]
// Claude Code 的 Stop 钩子会提醒补问，Codex 在每轮开始前收到选择题提醒。
// 原生选择题通过 bin/agent-ask.mjs 送到 FolioPier AI。
// mydash approvals wait 拿到审批答复后，等 agent 闲下来才退出，免得 agent 做到一半时把答复塞进去。
// 用户发消息时（busy），如果这个会话发的审批单、待办还开着、或者有人在上面提问（state/open-items.json，见 lib/waiting.mjs），
// 就输出几行提醒：UserPromptSubmit 钩子的输出会进 agent 的上下文，agent 就不会忘了关单、勾掉、回答。
// 发单的会话已经结束时，等 agent 处理的（答了的审批、提问）提醒给同一个项目（当前目录路径里有这个项目名）里的新会话接手。
// StopFailure（这一轮因为 API 出错、额度用完而结束）也记 idle。没人看着的会话（claude -p、SDK）什么都不做：不提醒、不拦，免得改了批量任务的输出。
// 故意写得很小、不引入别的模块（每次发消息都会跑一次）；没有要提醒的就什么都不输出；永远成功退出，出了错也不能挡住用户。
// Antigravity（start = SessionStart、busy = PreInvocation、idle = Stop）：输入是 conversationId / invocationNum / terminationReason 这些字段，
// 输出要么 0 字节，要么恰好一个 JSON：提醒 {"injectSteps":[{"systemMessage":{"systemMessage":"…"}}]}，或 Stop 的 {"decision":"continue","reason":"…"}。
// 它的钩子输出 `{}` 或带别的顶层键会让整个输出作废（`{}` 还会被当成拒绝），所以没话说、读不懂、出了任何错都是 0 字节、退出码 0。
// 每一轮只在 invocationNum 为 0 时处理一次；Stop 一律记 idle（后台等答复的命令会让 fullyIdle 一直是 false，等它闲下来就永远等不到）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parentAgent } from '../lib/session-process.mjs';
import { agentIds, hookHost } from '../lib/agents.mjs';
import { isConversationId, transcriptPath } from '../lib/antigravity-store.mjs';
import { t } from '../lib/i18n.mjs';

// Registered ids only; anything else, or nothing, is Claude Code, as installed hooks have always meant
const agent = agentIds().includes(process.argv[3]) ? process.argv[3] : 'claude';
const AGY = agent === 'antigravity';
if (AGY) process.on('uncaughtException', () => process.exit(0));
const event = AGY ? ['start', 'busy', 'idle'].find(e => e === process.argv[2]) : ['idle', 'ended'].includes(process.argv[2]) ? process.argv[2] : 'busy';
if (!event) process.exit(0);
let state = event;
if (agent === 'claude' && /^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT || '')) process.exit(0);
let input = {};
// A hook always hands over one JSON object. Anything else piped in (nothing, broken JSON, null, an array) is not a hook call for
// this agent's session and does nothing; only a run by hand at a terminal (no input) falls back to the session variable
if (!process.stdin.isTTY) {
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) process.exit(0);
}
// Another tool ran this hook file (Grok Build loads Claude Code's hooks): its conversation is not this agent's
if (hookHost(agent, input)) process.exit(0);
// Antigravity names the conversation in the input only (a UUID); the environment is not consulted, so another tool's input cannot be taken for it
const id = AGY ? (isConversationId(input?.conversationId) ? input.conversationId : '') : String(input.session_id || process.env.CLAUDE_CODE_SESSION_ID || '');
if (AGY) {
  const expected = { start: 'SessionStart', busy: 'PreInvocation', idle: 'Stop' }[event];
  if (!id || (typeof input.hookEventName === 'string' && input.hookEventName !== expected)) process.exit(0);
  if (event === 'busy' && input.invocationNum !== 0) process.exit(0); // once per turn: the number 0, nothing else
}
const HOME = path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash'));
const AGENTS = path.join(HOME, 'state', 'agents');
let cfg = {}; let cfgBad = false; // cfgBad: a config that exists but cannot be read; Antigravity then makes no nudge (a missing one is just the defaults)
try { cfg = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')); } catch (e) { cfgBad = AGY && e?.code !== 'ENOENT'; }
if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { cfgBad = AGY; cfg = {}; } // null or an array: the defaults (Antigravity then makes no nudge)
// malformed prompt settings (null, a string, a list...) switch the nudge off but leave the rest of the config (the language) alone
else if (AGY && 'prompts' in cfg && (!cfg.prompts || typeof cfg.prompts !== 'object' || Array.isArray(cfg.prompts))) { cfgBad = true; cfg = { ...cfg, prompts: {} }; }
const lang = process.env.MYDASH_LANG ? (process.env.MYDASH_LANG === 'zh' ? 'zh' : 'en') : cfg.lang === 'zh' ? 'zh' : 'en';
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const valid = /^[\w-]{6,100}$/.test(id);
const file = path.join(AGENTS, `${id}.json`);
const prev = valid ? readJson(file) || {} : {};
// start does not begin a turn: keep what is there (a resumed conversation may be mid-turn), else idle
if (AGY && event === 'start') state = prev.state === 'busy' ? 'busy' : 'idle';
const nonEmpty = x => typeof x === 'string' && x.trim() ? x : '';
// the folder the conversation started in: the first workspace, else cwd; once recorded it stays
const agyWorkspace = () => prev.workspace || (Array.isArray(input.workspacePaths) ? input.workspacePaths.map(nonEmpty).find(Boolean) : '') || nonEmpty(input.cwd) || '';

// Claude 也会用「你确认后我再做」等陈述句等待决定。忽略示例、引用和链接。
function asksInText(msg, detectChoices = false) {
  let text = String(msg || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  if (detectChoices) {
    text = text.replace(/~~~[\s\S]*?~~~/g, ' ').replace(/^[ \t]*>.*$/gm, ' ')
      .replace(/\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
      .replace(/“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g, ' ');
  }
  const tail = text.replace(/https?:\/\/\S+/g, ' ').trim().slice(-500);
  if (/[?？]/.test(tail)) return true;
  if (!detectChoices) return false;
  return /(?:你|您)(?:说|确认|同意|批准|点头|决定|选好)[^。！？\n]{0,30}(?:我再|才(?:会)?继续)/.test(tail)
    || /(?:要|想|需要)[^。！？\n]{0,40}(?:的话|就)[^。！？\n]{0,16}(?:说一声|告诉我|确认一下)/.test(tail)
    || /请(?:你|您)?(?:选择|决定|拍板|确认(?:是否|要不要|要|我))/.test(tail)
    || /\b(?:let me know|tell me)\s+(?:if|whether|which)\b|\bplease\s+(?:confirm|choose|decide|select)\b/i.test(tail);
}
// 这个会话有一张审批单在等用户答：回复里的问题多半就是在说它，不拦
const waitingForm = () => Object.values(readJson(path.join(HOME, 'state', 'open-items.json')) || {}).some(x => x.session === id && x.kind === 'approval' && x.state === 'pending');
const AGY_REASK = {
  en: 'Your reply ends by asking the user something in plain text. If it is a choice or decision for them, ask it again with the ask_question tool (2–4 options; they can also write their own answer) and do not repeat the rest of your reply. If it needs no decision from them (a rhetorical question, something only they can go and do, or a question you already asked with a tool and got the answer to), end your turn without replying to this note.',
  zh: '你的回复末尾在用文字问用户问题。如果这是要用户选择或拍板的事，请改用 ask_question 工具再问一遍（2–4 个选项，用户也可以自己写答案），不要重复回复的其余部分。如果不需要用户决定（反问、只有用户自己能去做的事，或者你已经用工具问过并且拿到了答案），直接结束这一轮，不用回复这条提示。',
};
// Antigravity: a form waiting for the user, or anything about the index that cannot be read properly, means no nudge
const agyFormWaiting = () => {
  let raw; try { raw = fs.readFileSync(path.join(HOME, 'state', 'open-items.json'), 'utf8'); } catch (e) { return e?.code !== 'ENOENT'; }
  try {
    const ix = JSON.parse(raw);
    if (!ix || typeof ix !== 'object' || Array.isArray(ix)) return true;
    return Object.values(ix).some(x => x && typeof x === 'object' && x.session === id && x.kind === 'approval' && x.state === 'pending');
  } catch { return true; }
};
// Antigravity's Stop input has no reply text: the last PLANNER_RESPONSE in our own copy of the path (never the payload's), tail only
function agyLastReply() {
  const f = transcriptPath(id); if (!f) return '';
  const fd = fs.openSync(f, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (size > len) { const nl = text.indexOf('\n'); text = nl < 0 ? '' : text.slice(nl + 1); } // the first line is cut
    const lines = text.split('\n');
    let final = true; // the final non-empty line must parse: a half-written one means the reply is not readable yet, and an earlier reply is not it
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      let step; try { step = JSON.parse(lines[i]); } catch { if (final) return ''; continue; }
      final = false;
      if (step?.type === 'PLANNER_RESPONSE') return typeof step.content === 'string' ? step.content : '';
    }
    return '';
  } finally { fs.closeSync(fd); }
}
const CLAUDE_REASK = 'Your reply ends by asking the user something in plain text, which does not reach them in FolioPier AI. If it is a choice or decision for them, ask it again with the AskUserQuestion tool (2–4 options; they can also write their own answer) and do not repeat the rest of your reply. If it needs no decision from them (a rhetorical question, something only they can go and do, or a question you already asked with a tool and got the answer to), end your turn without replying to this note.';
// The App only keeps asynchronous question controls for an active turn. A
// successful native tool call is not proof that its card survives turn completion.
// Guard once; interruptions, errors, stale watchers and explicit modes fail open.
const nativeQuestionWaiting = () => {
  try {
    if (!valid || agent !== 'codex' || cfg.prompts?.enabled === false || !['parallel', 'cli-first'].includes(cfg.prompts?.codexMode || 'parallel')) return false;
    return (readJson(path.join(HOME, 'state', 'prompts.json'))?.items || []).some(p =>
      p.tool === 'codex' && p.kind === 'question' && p.session === id && p.status === 'pending'
      && p.both === true && !p.appOnly && p.native?.tool === 'request_user_input_async'
      && typeof p.polledAt === 'number' && Date.now() - p.polledAt < 45_000);
  } catch { return false; }
};
let block = null;
if (state === 'idle' && (input.hook_event_name || 'Stop') === 'Stop' && !input.stop_hook_active && nativeQuestionWaiting()) {
  // Codex displays the continuation reason in the conversation.
  block = t('Waiting for your answer to the open question.');
  state = 'busy';
}
if (agent === 'claude' && state === 'idle' && (input.hook_event_name || 'Stop') === 'Stop' && !input.stop_hook_active && cfg.prompts?.enabled !== false && cfg.prompts?.chat !== false
  && asksInText(input.last_assistant_message, true) && !waitingForm()) {
  block = CLAUDE_REASK; state = 'busy'; // 还要接着问，不算闲下来
}

let persisted = false;
if (valid) {
  try {
    fs.mkdirSync(AGENTS, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    // transcript：会话记录的位置。按 Esc 打断时不触发 Stop，状态会停在 busy；等答复的一方看记录多久没动了，判断是不是真的还在忙
    const tp = AGY ? transcriptPath(id) : typeof input.transcript_path === 'string' ? input.transcript_path : prev.transcript;
    let sessionMeta = {};
    if (cfg.terminalSessions?.enabled === true && !AGY) {
      let tmux = null;
      if (process.env.TMUX && /^%\d+$/.test(process.env.TMUX_PANE || '')) try {
        const socket = process.env.TMUX.split(',')[0];
        const output = execFileSync(process.platform === 'darwin' && fs.existsSync('/opt/homebrew/bin/tmux') ? '/opt/homebrew/bin/tmux' : 'tmux', ['-u','-S', socket, 'display-message', '-p', '-t', process.env.TMUX_PANE, '#{pane_tty}|#{pid}'], { timeout: 700, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('|');
        if (output[0] && output[1]) tmux = { socket, pane: process.env.TMUX_PANE, tty: output[0], serverPid: Number(output[1]), process: parentAgent(agent) };
      } catch {}
      sessionMeta = { agent, cwd: input.cwd || prev.cwd || '', tmux };
    }
    const record = AGY
      ? { agent, state, at: new Date().toISOString(), ...(prev.told || event === 'start' ? { told: true } : {}), ...(tp ? { transcript_path: tp, transcript: tp } : {}), ...(agyWorkspace() ? { workspace: agyWorkspace() } : {}), cwd: nonEmpty(input.cwd) || prev.cwd || '' }
      : { ...sessionMeta, state, at: new Date().toISOString(), ...(prev.told || event === 'busy' ? { told: true } : {}), ...(tp ? { transcript: tp } : {}) };
    fs.writeFileSync(tmp, JSON.stringify(record)); fs.renameSync(tmp, file); persisted = true;
    // 偶尔顺手清掉一周没动过的
    if (Math.random() < 0.05) for (const f of fs.readdirSync(AGENTS)) { try { const p = path.join(AGENTS, f); if (Date.now() - fs.statSync(p).mtimeMs > 7 * 86400_000) fs.rmSync(p, { force: true }); } catch {} }
  } catch {}
}

// Antigravity: nothing is said for an event whose state could not be recorded (the rules would repeat for ever, a nudge would follow a missing idle).
// Idle is on disk first; only then is the nudge worked out, and any doubt about the data it rests on means no nudge.
if (AGY) {
  if (!persisted) process.exit(0);
  if (event === 'idle' && input.terminationReason === 'NO_TOOL_CALL' && input.continuationActive === false && !cfgBad && cfg.prompts?.enabled !== false && cfg.prompts?.chat !== false) {
    try { if (!agyFormWaiting() && asksInText(agyLastReply())) block = AGY_REASK[lang]; } catch {}
  }
}

const TEXT = {
  en: {
    head: 'FolioPier AI: things you published are still open on the user\'s page:',
    pickup: 'FolioPier AI: the session that published these has ended; they are waiting in this project for you to pick up:',
    pending: (x, k) => `- Approval form “${x.title}” (${k}) is waiting for the user. If their message answers it, close it: foliopier approvals close ${k} --note "<what was decided>"`,
    submitted: (x, k) => `- The user answered approval form “${x.title}” (${k}) on the page. Read it: foliopier approvals ${k}; when handled: foliopier approvals done ${x.answer || '<id>'}`,
    todo: (x, k) => `- To-do list “${x.title}” (${k}) has unticked items. If the user says one is done: foliopier todos done ${k} "<start of the item>"`,
    ask: (x, a) => `- On “${x.title}”, item “${a.label}”, the user asks: ${a.text} — answer in one or two sentences: foliopier asks reply ${a.id} "<answer>"`,
  },
  zh: {
    head: 'FolioPier AI：你发的这些东西在用户的页面上还开着：',
    pickup: 'FolioPier AI：发这些东西的会话已经结束了，它们在这个项目里等你接手：',
    pending: (x, k) => `- 审批单「${x.title}」（${k}）在等用户答。如果用户这条消息答了它，就关掉它：foliopier approvals close ${k} --note "<定了什么>"`,
    submitted: (x, k) => `- 用户已经在网页上答了审批单「${x.title}」（${k}）。读答复：foliopier approvals ${k}；处理完：foliopier approvals done ${x.answer || '<id>'}`,
    todo: (x, k) => `- 待办「${x.title}」（${k}）还有没勾的。用户说某项做完了，就替用户勾上：foliopier todos done ${k} "<那一项开头几个字>"`,
    ask: (x, a) => `- 用户在「${x.title}」的「${a.label}」上问：${a.text}　用一两句话回答：foliopier asks reply ${a.id} "<回答>"`,
  },
};
const RULE = {
  en: {
    antigravity: 'FolioPier AI: when the user has to choose or decide something, ask with the ask_question tool; for a long write-up with several decisions, publish a FolioPier AI approval form. Run FolioPier service commands (foliopier approvals, todos, ask, asks, feedback, doctor) with BypassSandbox: true, since the sandbox cannot reach the local server; put waits (foliopier approvals wait, foliopier todos wait) in the background with a small WaitMsBeforeAsync. Do not leave the choice as a question at the end of your reply.',
    workbuddy: 'FolioPier AI: when the user has to choose or decide something, do not use the AskUserQuestion tool (it stays in this window). Write the question and options in your reply, run `foliopier ask "<question>" "<option>" …` with the Bash tool and run_in_background: true (it reaches them in FolioPier AI and on their phone), and end your turn; the command wakes you with the user\'s own answer. For a long write-up with several decisions, publish a FolioPier AI approval form. Do not leave the choice as a question at the end of your reply.',
    claude: 'FolioPier AI: when the user has to choose or decide something, ask with the AskUserQuestion tool (it reaches them in FolioPier AI and on their phone); for a long write-up with several decisions, publish a FolioPier AI approval form. Do not leave the choice as a question at the end of your reply.',
    codex: 'FolioPier AI: when the user has to choose or decide something, ask with request_user_input when available in the current mode, otherwise request_user_input_async. Wait for its answer before finishing the turn so the native App card stays visible; do not re-ask it. Only if neither native tool is available, show the question and choices, then use `foliopier ask "<question>" "<option>" …` (both reach them in FolioPier AI and on their phone). Do not leave the choice as a question at the end of your reply.',
  },
  zh: {
    antigravity: 'FolioPier AI：要用户做选择或拍板时，用 ask_question 工具问；内容多、要连着拍好几个板的，发 FolioPier AI 审批单。运行 FolioPier 服务命令（foliopier approvals、todos、ask、asks、feedback、doctor）要带 BypassSandbox: true，沙箱连不上本地服务；等答复的命令（foliopier approvals wait、foliopier todos wait）放到后台，WaitMsBeforeAsync 设小一点。不要只在回复末尾用文字问。',
    workbuddy: 'FolioPier AI：要用户做选择或拍板时，不要用 AskUserQuestion 工具（它只留在这个窗口里）。在回复里写清问题和选项，用 Bash 工具加 run_in_background: true 运行 `foliopier ask "问题" "选项" …`（会到用户的 FolioPier AI 和手机上），然后结束这一轮；命令会带着用户本人的答案叫醒你。内容多、要连着拍好几个板的，发 FolioPier AI 审批单。不要只在回复末尾用文字问。',
    claude: 'FolioPier AI：要用户做选择或拍板时，用 AskUserQuestion 选择题问（会到用户的 FolioPier AI 和手机上）；内容多、要连着拍好几个板的，发 FolioPier AI 审批单。不要只在回复末尾用文字问。',
    codex: 'FolioPier AI：要用户做选择或拍板时，当前模式能用 request_user_input 时用它问，否则优先用 request_user_input_async。异步问题未答时保持本轮等待，不要结束本轮或重新提问，避免 App 收起卡片。只有两个原生工具都不可用时，先在会话里显示问题和选项，再运行 `foliopier ask "问题" "选项" …`（都会到用户的 FolioPier AI 和手机上）。不要只在回复末尾用文字问。',
  },
};
// 发单的会话结束了（或者一天没动静、或者根本没记会话）
function ended(session) {
  if (!session) return true;
  try {
    const f = path.join(AGENTS, `${session}.json`);
    if (JSON.parse(fs.readFileSync(f, 'utf8')).state === 'ended') return true;
    return Date.now() - fs.statSync(f).mtimeMs > 86400_000;
  } catch { return true; }
}
// Claude 的补问作为附加上下文传入。Codex 只在真实的原生题等待答复时发出简短状态。
if (block) process.stdout.write(JSON.stringify(AGY ? { decision: 'continue', reason: block } : agent === 'claude' ? { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: block } } : { decision: 'block', reason: block }));
const out = [];
// Codex 每轮开始前收到提醒，Claude 只在会话首条消息时提醒。
if (valid && cfg.prompts?.enabled !== false && (AGY ? event === 'start' && !prev.told
  : event === 'busy' && (agent === 'codex' ? cfg.prompts?.chat !== false : !prev.told))) out.push(RULE[lang][agent]);
if (event === 'busy' && id) {
  try {
    const all = Object.entries(JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'open-items.json'), 'utf8'))).filter(([, x]) => !AGY || (x && typeof x === 'object'));
    const segs = new Set(String(AGY ? agyWorkspace() : input.cwd || process.cwd()).split(/[\\/]+/).filter(Boolean));
    const mine = all.filter(([, x]) => x.session === id);
    const pick = all.filter(([, x]) => x.session !== id && segs.has(x.project) && (x.state === 'submitted' || x.asks?.length) && ended(x.session));
    if (mine.length || pick.length) {
      const T = TEXT[lang];
      const lines = (list, agentOnly) => list.flatMap(([k, x]) => [
        ...(x.state === 'submitted' ? [T.submitted(x, k)] : agentOnly ? [] : x.state === 'pending' ? [T.pending(x, k)] : x.kind === 'todo' && x.state !== 'asked' ? [T.todo(x, k)] : []),
        ...(x.asks || []).slice(0, 3).map(a => T.ask(x, a)),
      ]);
      if (mine.length) out.push(T.head, ...lines(mine, false));
      if (pick.length) out.push(T.pickup, ...lines(pick, true));
    }
  } catch {}
}
if (out.length) {
  const context = out.join('\n');
  process.stdout.write(AGY ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] })
    : agent === 'codex'
    ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } })
    : context + '\n');
}
