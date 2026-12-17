#!/usr/bin/env node
// 钩子用：Claude Code / Codex 弹出选择题、计划确认、权限确认（命令审批）之前，先把它交给 mydash，
// 等用户在网页上答完，再把答案按各自的格式交回去（见 lib/prompts.mjs）。
//   Claude Code：PreToolUse（AskUserQuestion、ExitPlanMode）和 PermissionRequest
//   Codex（命令行和 ChatGPT 桌面版里的 Codex 都走这里）：PreToolUse（request_user_input；桌面版用 request_user_input_async）和 PermissionRequest
//   没人看着的会话（claude -p、SDK）不接：那里的权限请求本来就该马上被拒，不能等一天
//   用法：node agent-ask.mjs claude | codex（钩子的超时要设得很长，用户可能过很久才答）
//   Codex 默认两边同时提问：钩子不拦原生卡片，mydash 按原会话、原问题回传答案。
//   后台 watch 盯着原生答复，另一边答完就关闭镜像；不支持回传的连接仍可在 Codex 作答。
// 任何一步不顺（mydash 没开、总开关关了、用户点了「回 … 里答」、看不懂这次的输入）都什么也不输出、正常退出：那边照常问。
// Antigravity (PreToolUse on ask_question / run_command / write_file / edit_file): only the fallback for when FolioPier cannot reach
// its internal interface, or a mode that holds (lib/antigravity-ask.mjs). It prints one of its two deny objects or nothing at all:
// any other output would make Antigravity deny the tool call. antigravity-remind is the detached keeper of a reminder it leaves.
// This file has no static imports: they would be loaded before this branch runs (ES imports are hoisted), so a module that ever
// printed something on load would turn every Antigravity tool call into a denial. Only Antigravity code loads on this path.
if (process.argv[2] === 'antigravity' || process.argv[2] === 'antigravity-remind') {
  try { await (await import('../lib/antigravity-ask.mjs')).antigravityHook(process.argv[2]); } catch {}
  process.exit(0);
}
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { spawn, execFileSync } = await import('node:child_process');
const { StringDecoder } = await import('node:string_decoder');
const { asyncQuestionResult, cliQuestionResult } = await import('../lib/codex-question-result.mjs');
const { parentAgent } = await import('../lib/session-process.mjs');
const { agentIds, hookHost } = await import('../lib/agents.mjs');

// The agent named by the hook command (registered ids only); anything else, or nothing, is Claude Code, as installed hooks have always meant
const agent = agentIds().includes(process.argv[2]) ? process.argv[2] : 'claude';
const mirroring = process.argv[2] === 'mirror-async';
const watching = process.argv[2] === 'watch' || mirroring;
const watchingClaudePermission = process.argv[2] === 'watch-claude-permission';
if (!watching && agent === 'claude' && /^sdk/.test(process.env.CLAUDE_CODE_ENTRYPOINT || '')) process.exit(0);
// The hook's input, read before anything else (the background watchers started below get none): when another tool ran this hook
// file (Grok Build loads Claude Code's hooks) nothing else may run, not even reading the configuration; it asks its own questions
let input = {};
if (!watching && !watchingClaudePermission) {
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
  if (!input || typeof input !== 'object' || Array.isArray(input) || hookHost(agent, input)) process.exit(0);
}
const HOME = path.resolve(process.env.MYDASH_HOME || path.join(os.homedir(), '.mydash'));
let cfg = {}; try { const c = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')); if (c && typeof c === 'object' && !Array.isArray(c)) cfg = c; } catch {}
if (cfg.prompts?.enabled === false) process.exit(0);
const BASE = `http://127.0.0.1:${process.env.MYDASH_PORT || cfg.port || 4870}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const post = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mydash': '1' }, body: JSON.stringify(b), signal: AbortSignal.timeout(5000) })
  .then(r => (r.ok ? r.json() : null)).catch(() => null);

// 只读新追加的内容（每次最多 8 MB）；解码器保留跨块的 UTF-8 字节，watch 自己接上未完成的记录。
function reader(file, pos) {
  let decoder = new StringDecoder('utf8');
  return () => {
    try {
      const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size;
      if (size < pos) { pos = 0; decoder = new StringDecoder('utf8'); }
      const len = Math.min(size - pos, 8 * 1024 * 1024); const b = Buffer.alloc(Math.max(0, len));
      if (len > 0) fs.readSync(fd, b, 0, len, pos); fs.closeSync(fd); pos += Math.max(0, len);
      return decoder.write(b);
    } catch { return ''; }
  };
}
const alive = pid => { if (!(pid > 1)) return true; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 终端（或 Codex 软件）里批准了一条要跑很久的命令：结果要等它跑完才写进会话记录，可批准的那一刻就会起一个子进程来跑它。
// 所以看 Claude Code / Codex 进程底下新起的子进程里有没有这条命令：
//   Claude Code：<shell> -c "source … && eval '<命令>' < /dev/null && pwd -P >| …"（单引号写成 '"'"'，ps 里换行显示成 \012）
//   Codex：<shell> -lc <命令>
// 比的时候去掉引号、反斜杠和空白；只认钩子开始之后才出现的进程，同一条命令早就在跑的不算。Windows 上不看（只靠会话记录）
const squash = s => String(s).replace(/\\0[0-7]{2}/g, ' ').replace(/[\s'"\\]/g, '');
function procList() {
  const out = [];
  if (process.platform === 'linux') {
    let ids = []; try { ids = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d)); } catch {}
    for (const d of ids) {
      try { const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8'); out.push({ pid: Number(d), ppid: Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]), cmd: fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ') }); } catch {}
    }
    return out;
  }
  if (process.platform === 'win32') return out;
  try { for (const l of execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 3000, maxBuffer: 32 * 1024 * 1024 }).split('\n')) { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l); if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3] }); } } catch {}
  return out;
}
const runsCommand = (cmd, want) => {
  const i = cmd.lastIndexOf(' eval ');
  if (i >= 0) { const j = cmd.indexOf(' < /dev/null', i); return squash(cmd.slice(i + 6, j > 0 ? j : undefined)) === want; }
  return squash(cmd).endsWith(want);
};
// owners：这些进程底下起的才算（Claude Code 本身；钩子可能隔着一层 shell，所以连父进程的父进程也算上）
function commandStarted(command, owners) {
  if (process.platform === 'win32' || typeof command !== 'string') return null;
  const want = squash(command); if (!want) return null;
  const list0 = procList(); if (!list0.length) return null;
  if (!owners) { const pp = list0.find(p => p.pid === process.ppid)?.ppid; owners = new Set([process.ppid, ...(pp > 1 ? [pp] : [])]); }
  const before = new Set(list0.map(p => p.pid));
  return () => procList().some(p => owners.has(p.ppid) && !before.has(p.pid) && runsCommand(p.cmd, want));
}

// watch <id> <会话记录> <call_id> <起始位置> <工具名> <Codex 的进程号>：Codex 软件里那道题答了，就把 mydash 上那份标成「在 Codex 里答了」。
//   request_user_input：记录里出现这道题的输出，或者这一轮结束、被打断了
//   request_user_input_async（桌面版）：工具马上就返回，答案是之后用户发来的一条消息（send_user_message_question_reply，带着 call_id）；
//     只认原问题的用户答复；多题要全部答完，不用无关消息推断已回答
//   Codex 进程没了（软件崩了、退出了），题也就没了。同时每 25 秒来问一次，免得被当成没人等了收掉。最多等一天
if (watching || watchingClaudePermission) {
  let [, , , id, file, callId, from, toolName, ownerPid, questionCount, turnId] = process.argv;
  const t0 = Date.now();
  let request, toolInput;
  const sessionGone = () => !alive(Number(ownerPid)) || (watchingClaudePermission && claudeSessionEnded(request.session));
  if (watchingClaudePermission) {
    try { ({ request, toolInput, file, ownerPid } = JSON.parse(fs.readFileSync(0, 'utf8'))); } catch { process.exit(0); }
    toolName = request.payload.toolName;
    // The main transcript is matched exactly on purpose: if Claude Code's hook input ever differs from what it writes, or two identical calls
    // are open, there is no mirror and no reminder. That is silent but safe (the hook prints nothing either way).
    // Claude can start the hook before writing the subagent's tool call to disk.
    let pending;
    while (Date.now() - t0 < 4000 && !sessionGone()) {
      pending = findToolUse(file, toolName, toolInput, true);
      if (pending) break;
      await sleep(100);
    }
    if (!pending) process.exit(0);
    ({ id: callId, offset: from } = pending);
  } else if (mirroring) {
    let job;
    try { job = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
    ({ file, from, ownerPid } = job);
    ({ callId, tool: toolName } = job.binding);
    questionCount = job.request.payload.questions.length;
    const read = reader(file, from);
    let seen = '', result;
    do {
      seen = (seen + read()).slice(-2 * 1024 * 1024);
      result = asyncQuestionResult(seen, callId);
      if (result) break;
      await sleep(150);
    } while (Date.now() - t0 < 15_000);
    if (!result?.accepted) process.exit(0);
    id = (await post('/api/prompts', job.request))?.id;
    if (!id) process.exit(0);
  }
  const isAsync = toolName === 'request_user_input_async';
  const next = reader(file, Number(from) || 0); let seen = ''; const answered = new Set();
  // The terminal (or the Claude app) approved a long command: its result is only written when it finishes, but the shell it started shows up at once.
  // Claude: the snapshot is taken here, before anyone can answer, and only new children of Claude Code count.
  const started = watching && process.env.MYDASH_WATCH_CMD ? commandStarted(process.env.MYDASH_WATCH_CMD, new Set([Number(ownerPid)]))
    : watchingClaudePermission && toolName === 'Bash' && typeof toolInput?.command === 'string' && Number(ownerPid) > 1 ? commandStarted(toolInput.command, new Set([Number(ownerPid)])) : null;
  const done = () => {
    if (started?.()) return true;
    const chunk = next(); if (!chunk) return false;
    if (watchingClaudePermission) {
      const lines = (seen + chunk).split('\n');
      seen = lines.pop().slice(-8 * 1024 * 1024);
      return lines.some(line => {
        if (!line.includes(callId)) return false;
        try {
          const row = JSON.parse(line);
          return row.type === 'user' && row.message?.content?.some(c => c.type === 'tool_result' && c.tool_use_id === callId);
        } catch { return false; }
      });
    }
    seen = (seen + chunk).slice(-2 * 1024 * 1024);
    if (turnId) {
      const result = cliQuestionResult(seen, callId, turnId);
      if (!result?.answers) return result;
      const count = Object.values(result.answers).filter(answer =>
        Array.isArray(answer?.answers) && answer.answers.some(value => typeof value === 'string' && value.trim())).length;
      return count >= (Number(questionCount) || 1) ? result : { cancelled: true };
    }
    if (isAsync) {
      for (const line of seen.split('\n')) {
        try {
          const row = JSON.parse(line), p = row.payload;
          if (row.type !== 'response_item' || p?.type !== 'message' || p.role !== 'user') continue;
          const text = (p.content || []).filter(x => x.type === 'input_text' || x.type === 'text').map(x => x.text || '').join('\n').trim();
          const m = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(text);
          if (!m) continue;
          const replies = JSON.parse(m[1]);
          for (const r of Array.isArray(replies) ? replies : [replies]) {
            const id = JSON.parse(r.questionItemId);
            if (Array.isArray(id) && id[0] === toolName && id[1] === callId && Number.isInteger(id[2]) && typeof r.answer === 'string') answered.add(id[2]);
          }
        } catch {}
      }
      return Array.from({ length: Number(questionCount) || 1 }, (_, i) => i).every(i => answered.has(i));
    }
    return (callId ? seen.includes(`"call_id":"${callId}"`) : /"type":"(function_call_output|custom_tool_call_output)"/.test(seen)) || /"type":"(task_complete|turn_aborted)"/.test(seen);
  };
  if (watchingClaudePermission) {
    if (sessionGone() || done()) process.exit(0);
    id = (await post('/api/prompts', request))?.id;
    if (!id) process.exit(0);
  }
  let result;
  setInterval(async () => {
    result ||= done();
    const stopped = sessionGone() || Date.now() - t0 > 86400_000;
    if (result || stopped) {
      const reason = result && !result.cancelled ? 'terminal' : 'cancelled';
      const r = await post(`/api/prompts/${id}/cancel`, { reason });
      if (stopped || r && r.prompt?.status !== 'pending') process.exit(0);
    }
  }, 2000);
  for (;;) {
    let r = null; try { const res = await fetch(`${BASE}/api/prompts/${id}/wait`, { signal: AbortSignal.timeout(40_000) }); r = res.ok ? await res.json() : null; } catch {}
    if (r && r.status !== 'pending') process.exit(0);
    if (!r) await sleep(3000);
  }
}

const event = input.hook_event_name; const tool = String(input.tool_name || ''); const ti = input.tool_input || {};
// Claude Code 的选择题、计划确认有两种接法：
//   parallel（默认）：终端照常马上弹出，mydash 上同时出一份，哪边先答算哪边（走 PermissionRequest，和终端的对话框同时开着）
//   hold：PreToolUse 先拦下，终端什么都不显示，等 mydash 答了或点「交回」才在终端问（config.prompts.mode = 'hold'）
const parallel = agent === 'claude' && (process.env.MYDASH_PROMPT_MODE || cfg.prompts?.mode || 'parallel') !== 'hold';
// Codex：parallel（默认，两边同时问）· app（软件问，网页提醒）· hold（网页先答）
const codexMode = process.env.MYDASH_PROMPT_MODE || cfg.prompts?.codexMode || 'parallel';
const codexApp = agent === 'codex' && codexMode !== 'hold';

let kind, payload;
if (event === 'PreToolUse' && (tool === 'AskUserQuestion' || tool === 'ExitPlanMode') && parallel) process.exit(0);
if (event === 'PreToolUse' && tool === 'AskUserQuestion') { kind = 'question'; payload = { questions: ti.questions }; }
// Codex 的选择题：每道题有 id、header、question、options（label、description），都是单选，它自己会加「以上都不是」。
// 桌面版的 request_user_input_async：每道题是 { title, options: [文字] }，没有选项的是让用户自己写
else if (event === 'PreToolUse' && tool === 'request_user_input' && agent === 'codex') { kind = 'question'; payload = { questions: ti.questions }; }
else if (event === 'PreToolUse' && tool === 'request_user_input_async' && agent === 'codex') {
  kind = 'question';
  payload = { questions: (Array.isArray(ti.questions) ? ti.questions : []).map((q, i) => ({ id: q.id || `q${i + 1}`, header: q.header || '', question: q.question || q.title || '', options: (Array.isArray(q.options) ? q.options : []).map(o => (typeof o === 'string' ? { label: o, description: '' } : o)) })) };
}
else if (event === 'PreToolUse' && tool === 'ExitPlanMode') { kind = 'plan'; payload = { plan: ti.plan }; }
// 选择题、计划确认的「权限」那一步：hold 时它们已经在 PreToolUse 交给过 mydash（或者用户点了交回），不管；parallel 时就在这一步接
else if (event === 'PermissionRequest' && tool === 'AskUserQuestion') { if (!parallel) process.exit(0); kind = 'question'; payload = { questions: ti.questions }; }
else if (event === 'PermissionRequest' && tool === 'ExitPlanMode') { if (!parallel) process.exit(0); kind = 'plan'; payload = { plan: ti.plan }; }
else if (event === 'PermissionRequest') {
  kind = 'permission';
  payload = { toolName: tool, description: String(ti.description || ''), input: typeof ti.command === 'string' ? ti.command : JSON.stringify(ti, null, 2), suggestions: agent === 'claude' ? input.permission_suggestions || [] : [] };
} else process.exit(0);

const print = o => process.stdout.write(JSON.stringify(o));

const transcript0 = typeof input.transcript_path === 'string' ? input.transcript_path : '';
if (codexApp && !transcript0) process.exit(0); // 没有会话记录就没法知道答没答，干脆只在软件里问
if (agent === 'codex' && kind === 'question' && ti.questions?.some(q => q.isSecret)) process.exit(0);
const cliQuestion = ['parallel', 'cli-first'].includes(codexMode) && tool === 'request_user_input'
  && typeof input.turn_id === 'string' && input.turn_id.length > 0;
const codexBoth = codexApp && (codexMode === 'parallel' || cliQuestion || (codexMode === 'cli-first' && tool === 'request_user_input_async'))
  && kind === 'question' && typeof input.tool_use_id === 'string' && input.tool_use_id.length > 0;
// Claude Code 开着「远程控制」时，钩子环境里有 CLAUDE_CODE_BRIDGE_SESSION_ID（session_…，对应 https://claude.ai/code/<它>）。
// 只认长得对的值，别的都当没有。只管权限确认；选择题和计划确认不动。
const bridge = process.env.CLAUDE_CODE_BRIDGE_SESSION_ID;
const remote = agent === 'claude' && kind === 'permission' && typeof bridge === 'string' && /^session_[A-Za-z0-9]{8,64}$/.test(bridge) ? bridge : '';
const request = { tool: agent, kind, session: input.session_id || '', cwd: input.cwd || '', payload, both: (agent === 'claude' && event === 'PermissionRequest') || codexBoth, appOnly: codexApp && !codexBoth, ...(remote ? { remote } : {}), ...(codexBoth ? { native: { tool, callId: input.tool_use_id, ...(cliQuestion ? { turnId: input.turn_id } : {}) } } : {}) };
if (codexApp && tool === 'request_user_input_async') {
  if (typeof input.tool_use_id !== 'string' || !input.tool_use_id) process.exit(0);
  // PreToolUse sees arguments before Codex validates them. Let Codex finish
  // creating its card, then mirror only the successfully created question.
  let from = 0;
  try { from = fs.statSync(transcript0).size; } catch {}
  const worker = spawn(process.execPath, [process.argv[1], 'mirror-async'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  await new Promise(resolve => {
    worker.on('error', resolve);
    worker.stdin.on('error', resolve);
    worker.stdin.end(JSON.stringify({ file: transcript0, from, ownerPid: process.ppid, binding: { tool, callId: input.tool_use_id }, request }), resolve);
  });
  worker.unref();
  process.exit(0);
}
const sub = typeof input.agent_transcript_path === 'string' && input.agent_transcript_path || (input.agent_id && transcript0 ? path.join(path.dirname(transcript0), String(input.session_id || ''), 'subagents', `agent-${input.agent_id}.jsonl`) : '');
const transcript = sub && fs.existsSync(sub) ? sub : input.agent_id ? '' : transcript0;

// Claude 的后台子 Agent 会等 PermissionRequest 结束，才把审批框交给主会话。
// 只在明确是前台子 Agent 时保留双端作答。其余请求立刻交回终端，网页由后台进程镜像。
// 后台进程盯着会话记录里这次调用的结果，在网页上建一条只读的镜像（带提醒），批准或会话结束就自己关掉。
// 任何一步出错都只是没有镜像：钩子照样什么都不输出，Claude Code 自己问。
async function mirrorPermission(file, { remote: keepRemote = false } = {}) {
  try {
    const ownerPid = parentAgent('claude')?.pid || 0;
    const worker = spawn(process.execPath, [process.argv[1], 'watch-claude-permission'], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    worker.unref();
    await new Promise(resolve => {
      worker.once('error', resolve);
      worker.stdin.once('error', resolve);
      // A background subagent's request can only be answered in the main Claude Code session, so it carries no Claude app link or "answer here" setting.
      const { remote: _drop, ...plain } = request;
      worker.stdin.end(JSON.stringify({ request: { ...(keepRemote ? request : plain), both: false, appOnly: true }, toolInput: ti, file, ownerPid }), resolve);
    });
  } catch {}
}
if (agent === 'claude' && kind === 'permission' && input.agent_id && !foregroundSubagent(sub)) {
  if (sub) await mirrorPermission(sub);
  // Do not send a permission decision. Claude Code opens the original approval.
  process.exit(0);
}
// 连着 Claude App（远程控制）的会话：默认不挂住确认框，交回 Claude Code，远程控制才会把它转到 App；
// 网页上只留一条提醒和「在 Claude 里打开」。设置里选了「在这里答」（config.prompts.remote = 'here'）才走下面照旧挂住等网页答复的路。
// 读不到配置、解析不了、后台进程起不来，都落在这条：什么都不输出、直接退出，绝不当成允许。
if (remote && cfg.prompts?.remote !== 'here') {
  if (transcript) await mirrorPermission(transcript, { remote: true });
  process.exit(0);
}

const created = await post('/api/prompts', request);
if (!created?.id) process.exit(0);
if (codexApp) {
  let size = 0; try { size = fs.statSync(transcript0).size; } catch {}
  const env = { ...process.env, ...(kind === 'permission' && typeof ti.command === 'string' ? { MYDASH_WATCH_CMD: ti.command } : {}) };
  const ownerPid = cliQuestion ? parentAgent('codex')?.pid || 0 : process.ppid;
  spawn(process.execPath, [process.argv[1], 'watch', created.id, transcript0, String(input.tool_use_id || ''), String(size), tool, String(ownerPid), String(payload.questions?.length || 0), cliQuestion ? input.turn_id : ''], { detached: true, stdio: 'ignore', windowsHide: true, env }).unref();
  process.exit(0); // 不输出：Codex 照常在软件里弹出
}

// 终端那边先答了：权限确认的对话框和这个钩子是同时开着的，用户在终端答完，Claude Code 不会结束钩子。
// 所以盯着会话记录：开始时找到这次工具调用的 id，之后记录里出现它的结果，就是终端那边已经答了。
//   子 agent 里的请求看子 agent 自己的记录（subagents/agent-<id>.jsonl）；
//   同名的调用按输入对上（同一条消息里并行的两个 Bash 靠命令区分），已经有结果的不算
const pending = findToolUse(transcript, tool, ti);
if (pending) {
  const next = reader(transcript, pending.offset); const needle = `"tool_use_id":"${pending.id}"`;
  setInterval(async () => {
    if (!next().includes(needle)) return;
    await post(`/api/prompts/${created.id}/cancel`, { reason: 'terminal' }); process.exit(0);
  }, 2000).unref();
}
// 命令已经开始跑了（终端那边批准了）：不用等它跑完、结果写进记录
const started = kind === 'permission' ? commandStarted(ti.command) : null;
if (started) setInterval(async () => {
  if (!started()) return;
  await post(`/api/prompts/${created.id}/cancel`, { reason: 'terminal' }); process.exit(0);
}, 2000).unref();
// Claude Code 退出了却没结束这个钩子（父进程没了）：作废这道题，别一直挂着
const parent = process.ppid;
setInterval(async () => { if (process.platform !== 'win32' && (process.ppid !== parent || !alive(parent))) { await post(`/api/prompts/${created.id}/cancel`, {}); process.exit(0); } }, 5000).unref();

// 终端那边取消了（Esc、Ctrl+C）或钩子超时：告诉 mydash 这道题作废了
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, async () => { if (stopping) return; stopping = true; await post(`/api/prompts/${created.id}/cancel`, {}); process.exit(0); });

let answer = null;
for (let fails = 0; ;) {
  let r = null;
  try { const res = await fetch(`${BASE}/api/prompts/${created.id}/wait`, { signal: AbortSignal.timeout(40_000) }); r = res.ok ? await res.json() : null; } catch {}
  if (!r) { if (++fails > 40) process.exit(0); await sleep(3000); continue; }  // mydash 在重启：等一会儿；一直连不上就交回终端
  fails = 0;
  if (r.status === 'pending') continue;
  if (r.status !== 'answered') process.exit(0);  // 回终端答 / 取消了
  answer = r.answer; break;
}

if (kind === 'question' && agent === 'codex') {
  // Codex 的钩子没法替 request_user_input 填答案，只能拦下这次调用、把答案写进理由里：模型看得到理由，界面上显示「Blocked by hook」和答案
  const lines = (payload.questions || []).map(q => {
    const v = answer.answers?.[q.question];
    return `- ${q.question}${q.id ? ` (id: ${q.id})` : ''}: ${Array.isArray(v) ? v.join(', ') : String(v ?? '')}`;
  });
  print({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `The user already answered these questions in mydash, so they were not shown here. Their answers:\n${lines.join('\n')}\nTreat these as the user's answers to request_user_input and continue. Do not ask them again.` } });
} else if (kind === 'question') {
  const answers = Object.fromEntries(Object.entries(answer.answers || {}).map(([q, v]) => [q, Array.isArray(v) ? v.join(', ') : String(v)]));
  print(event === 'PermissionRequest'
    ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { ...ti, answers } } } }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Answered in mydash', updatedInput: { ...ti, answers } } });
} else if (kind === 'plan' && event === 'PermissionRequest') {
  print({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: answer.approve ? { behavior: 'allow', updatedInput: ti } : { behavior: 'deny', message: `The user reviewed this plan in mydash and wants changes before you go ahead: ${answer.feedback || '(no details given; ask what to change)'}` } } });
} else if (kind === 'plan') {
  print(answer.approve
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'Plan approved in mydash', updatedInput: ti } }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `The user reviewed this plan in mydash and wants changes before you go ahead: ${answer.feedback || '(no details given; ask what to change)'}` } });
} else {
  const d = answer.decision;
  const decision = d === 'deny' ? { behavior: 'deny', message: answer.message || 'The user denied this in mydash.' }
    : { behavior: 'allow', ...(d === 'always' && agent === 'claude' && payload.suggestions.length ? { updatedPermissions: payload.suggestions } : {}) };
  print({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
}
process.exit(0);

function foregroundSubagent(file) {
  if (!file.endsWith('.jsonl')) return false;
  try { return JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')).requestShape === 'foreground'; }
  catch { return false; }
}

function claudeSessionEnded(id) {
  if (typeof id !== 'string' || !/^[\w-]{6,100}$/.test(id)) return false;
  try { return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'agents', `${id}.json`), 'utf8')).state === 'ended'; }
  catch { return false; }
}

function findToolUse(file, tool, requestedInput, exact = false) {
  if (!file) return null;
  let offset, tail;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      offset = fs.fstatSync(fd).size;
      const len = Math.min(offset, 4 * 1024 * 1024);
      const bytes = Buffer.alloc(len);
      fs.readSync(fd, bytes, 0, len, offset - len);
      tail = bytes.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  const lines = tail.split('\n');
  const answered = new Set();
  for (const l of lines) for (const match of l.matchAll(/"tool_use_id"\s*:\s*"([^"]+)"/g)) answered.add(match[1]);
  const open = [];
  for (const l of lines) {
    if (!l.includes('"tool_use"')) continue;
    try { for (const c of JSON.parse(l).message?.content || []) if (c.type === 'tool_use' && c.name === tool && !answered.has(c.id)) open.push(c); } catch {}
  }
  const canon = value => JSON.stringify(value, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v));
  const want = canon(requestedInput);
  const matches = open.filter(c => canon(c.input) === want);
  const call = exact ? (matches.length === 1 ? matches[0] : null) : matches.at(-1) || (open.length === 1 ? open[0] : null);
  return call?.id ? { id: call.id, offset } : null;
}
