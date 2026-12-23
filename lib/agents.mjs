// 认出当前命令在哪个编程 agent 的会话里运行，以及那个会话的启动文件夹。
// 项目 = 会话启动时所在的文件夹：中途 cd 到子目录、进 worktree 都不会把产物分到别的项目。
//   Claude Code：CLAUDE_CODE_SESSION_ID → ~/.claude/projects/<编码后的目录>/<会话ID>.jsonl，第一条带 cwd 的记录
//   Codex：      CODEX_THREAD_ID → ~/.codex/sessions/YYYY/MM/DD/rollout-*-<ID>.jsonl，第一行 session_meta.payload.cwd
//   WorkBuddy：  CODEBUDDY_SESSION_ID（UUID）→ ~/.workbuddy 或 ~/.workbuddy-ai 的 projects/<编码后的目录>/<ID>.jsonl（lib/workbuddy-store.mjs）
//   OpenCode：   OPENCODE_SESSION_ID（ses_…）→ ~/.local/share/opencode/opencode.db 的 session_v2（lib/opencode-store.mjs）；子代理算在用户那个会话上
//   DeepSeek Harness：DSH_SESSION_ID（UUID）→ ~/.dsh/sessions/--<目录>--/<ID>/session.v<N>.jsonl.zstd，第一行带 cwd（lib/deepseek-store.mjs）
//   OpenClaw：   没有会话 ID 变量，只有 OPENCLAW_SHELL=exec；项目是命令所在的那个 agent 工作区（lib/openclaw-store.mjs），不在工作区里就按当前目录认
//   Grok Build： CURSOR_CONVERSATION_ID（UUID）→ 它的会话列表里那个对话的文件夹（lib/grok-store.mjs）；它就是改了名的 Cursor，变量名没改
//   Antigravity：ANTIGRAVITY_CONVERSATION_ID（UUID）→ 钩子记在 state/agents/<ID>.json 的 workspace，再到它的 conversation_summaries.db（lib/antigravity-store.mjs）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { t } from './i18n.mjs';
import { mainFolder } from './gitroot.mjs';
import { launchDir as antigravityLaunchDir, transcriptFiles as antigravityTranscripts } from './antigravity-store.mjs';
import { launchDir as opencodeLaunchDir } from './opencode-store.mjs';
import { launchDir as deepseekLaunchDir } from './deepseek-store.mjs';
import { launchDir as openclawLaunchDir } from './openclaw-store.mjs';
import { launchDir as grokLaunchDir } from './grok-store.mjs';
import { launchDir as workbuddyLaunchDir, transcriptFiles as workbuddyTranscripts } from './workbuddy-store.mjs';

const CLAUDE_PROJECTS = () => process.env.MYDASH_CLAUDE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
const CODEX_HOME = () => process.env.MYDASH_CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
// 认识的 agent：网页上按这里的名字和颜色区分（颜色在 app.css 的 --ag-<id>）。
// 别的工具可以设 MYDASH_AGENT=<名字>（如 cursor、gemini），显示成中性颜色的标签。
//
// 登记表（AGENTS）：每一行是一家 agent 的全部"事实"，别处不要再写 `claude ? … : codex`。
//   id / name / short：识别名和显示名；icon：图标名（views.mjs 的 ICON）
//   sessionEnv：这家 agent 在会话里设的会话 ID 环境变量；shellEnv：没有会话 ID、只说明「这是它跑的命令」的变量 { name, value }（OpenClaw）；processName：它的进程名（父进程里找最近的那家用；匹配小写的进程文件名，Claude 和 Codex 一直是按前缀认的，别加 \b）
//   nodeScript：它是跑在 node 里的脚本（进程名只有 node）时，用整条命令行认
//   sessionIdPattern：会话 ID 长什么样（没写就是 /^[\w-]{6,100}$/）；不符合的当作没有会话 ID
//   integrate：true 表示 `foliopier integrate <id>` 能把它接进来（有 lib/agent-adapters/<id>.mjs）
//   integrateAllNeedsPresence：true 表示 `foliopier integrate all` 只在这家装了（integrate.mjs status().present）时才接；点名接时照接
//   tmuxCommand：它在 tmux 窗格里的进程名（只有 caps.send 含 'tmux' 的才用；网页发消息前核对窗格里跑的是它）
//   fallbackTarget：true 的那一家，是文档页右栏在认不出发布者是谁时，先当成的会话对象（今天是 Codex；至多一家）
//   caps：能力。questions / permissions：'hook'（靠钩子）| 'native'（它自己的界面，FolioPier 镜像）| 'none'；
//         plans：有没有计划确认（Antigravity：它的计划在 App 里批，FolioPier 只显示计划并提醒，见 lib/antigravity-watch.mjs）；send：能把网页上的话送回会话的通道（'tmux'、'claude-remote'、'codex-app'、'antigravity-rpc'、'opencode-api'）；
//         images：网页上能不能给它发图片（Codex App 和 Antigravity 的内部接口收图；Claude Code 走 tmux / 远程控制，不收）；
//         backgroundWait：能不能在后台等审批答复；nativeQuestions：它自己界面里在问的问题，网页上的答案能原样写回那一题
// 具体怎么接入（写哪些文件、装哪些钩子）在 lib/agent-adapters/<id>.mjs，由 integrate.mjs 统一驱动。
export const AGENTS = {
  claude: {
    name: 'Claude Code', short: 'Claude', icon: 'claude', sessionEnv: 'CLAUDE_CODE_SESSION_ID', processName: /^claude/, tmuxCommand: /^claude(?:\.exe)?$/, integrate: true,
    caps: { questions: 'hook', plans: true, permissions: 'hook', send: ['tmux', 'claude-remote'], images: false, backgroundWait: true, nativeQuestions: false },
  },
  codex: {
    name: 'Codex', short: 'Codex', icon: 'chatgpt', sessionEnv: 'CODEX_THREAD_ID', processName: /^codex/, tmuxCommand: /^codex(?:\.exe)?$/, integrate: true, fallbackTarget: true,
    caps: { questions: 'hook', plans: false, permissions: 'hook', send: ['tmux', 'codex-app'], images: true, backgroundWait: false, nativeQuestions: true },
  },
  // integrate、提问和权限（native）、发消息（antigravity-rpc，含图片）都已打开
  antigravity: {
    name: 'Antigravity', short: 'Antigravity', icon: 'antigravity', sessionEnv: 'ANTIGRAVITY_CONVERSATION_ID', processName: /^language_server/, sessionIdPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'native', plans: true, permissions: 'native', send: ['antigravity-rpc'], images: true, backgroundWait: true, nativeQuestions: false },
  },
  // 国内版和国际版是同一家。App 的主进程文件名就叫 Electron。提问走后台的 foliopier ask，它自己的选择题钩子答不了；网页上不能给它发消息
  workbuddy: {
    name: 'WorkBuddy', short: 'WorkBuddy', icon: 'workbuddy', sessionEnv: 'CODEBUDDY_SESSION_ID', processName: /^(?:electron|workbuddy|codebuddy)/, sessionIdPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: true, nativeQuestions: false },
  },
  // 第 2 版：提问、审批、发消息都走它的本地服务（lib/opencode-api.mjs），没有钩子
  opencode: {
    name: 'OpenCode', short: 'OpenCode', icon: 'opencode', sessionEnv: 'OPENCODE_SESSION_ID', processName: /^opencode/, sessionIdPattern: /^ses_[A-Za-z0-9]{6,60}$/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'native', plans: false, permissions: 'native', send: ['opencode-api'], images: true, backgroundWait: true, nativeQuestions: false },
  },
  // 只有发布和看会话：提问、审批在它自己的界面里答
  deepseek: {
    name: 'DeepSeek Harness', short: 'DeepSeek', icon: 'deepseek', sessionEnv: 'DSH_SESSION_ID', processName: /^(?:dsh|deepseek)/, nodeScript: /[\\/]dsh(?:\.[cm]?js)?(?:\s|$)/, sessionIdPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false, nativeQuestions: false },
  },
  // 只有发布和看会话。命令里认不出是它的哪个会话，所以产物不带会话 ID
  openclaw: {
    name: 'OpenClaw', short: 'OpenClaw', icon: 'openclaw', shellEnv: { name: 'OPENCLAW_SHELL', value: 'exec' }, processName: /^openclaw/, nodeScript: /[\\/]openclaw(?:[\\/](?:dist[\\/]\w+\.m?js|openclaw\.mjs))?(?:\s|$)/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false, nativeQuestions: false },
  },
  // 只有发布和看会话。就是改了名的 Cursor：变量和进程名还是老名字，命令在它的后台服务 grok-agents 下面跑
  grok: {
    name: 'Grok Build', short: 'Grok', icon: 'grok', sessionEnv: 'CURSOR_CONVERSATION_ID', processName: /^(?:grok|cursor)/, sessionIdPattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, integrate: true, integrateAllNeedsPresence: true,
    caps: { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false, nativeQuestions: false },
  },
};
// 会去跑别家钩子文件的软件。装给某家的钩子被它们调起时什么都不做：那是它们自己的会话，忙闲、提问、提醒都不归那家。
//   Grok Build（就是 Cursor，同一份代码）：默认加载 ~/.claude/settings.json 和项目 .claude 里的钩子（它的设置
//     thirdPartyExtensibilityEnabled 默认开）。交给钩子的输入里总有 cursor_version。只看输入、不看环境变量：
//     从 Cursor 终端里启动的 Claude Code 可能继承它的环境变量。
//   DeepSeek Harness：实验性的 Claude / Codex 钩子桥，用户在它的配置里指定一个钩子文件才开；输入里的 session_id 是它自己的会话 ID（DSH_SESSION_ID）。
// runs：这家软件会跑谁的钩子文件；match(input, env)：这次调用是不是它发起的
export const HOOK_HOSTS = [
  { name: 'Grok Build', runs: ['claude'], match: input => typeof input.cursor_version === 'string' },
  { name: 'DeepSeek Harness', runs: ['claude', 'codex'], match: (input, env) => typeof input.session_id === 'string' && input.session_id !== '' && input.session_id === env.DSH_SESSION_ID },
];
// 装给 agent 的钩子这次其实是被哪家软件调起的：返回它的名字，是 agent 自己（或认不出）返回 null
export function hookHost(agent, input, env = process.env) {
  const given = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return HOOK_HOSTS.find(h => h.runs.includes(agent) && h.match(given, env))?.name || null;
}
export const AGENT_NAME = Object.fromEntries(Object.entries(AGENTS).map(([k, v]) => [k, v.name]));
const NO_CAPS = { questions: 'none', plans: false, permissions: 'none', send: [], images: false, backgroundWait: false };
export const agentIds = () => Object.keys(AGENTS);
export function agentInfo(id) {
  if (!id) return null;
  return Object.hasOwn(AGENTS, id) ? { id, ...AGENTS[id], caps: agentCaps(id), known: true } : { id, name: id, short: id, known: false };
}
// 没登记的 id（MYDASH_AGENT=cursor 之类）：什么能力都没有。nativeQuestions 这类可选能力没写就是没有（读的人按 falsy 处理）
// 返回副本：调用方改它不会动到登记表
export const agentCaps = id => {
  const c = Object.hasOwn(AGENTS, id) ? AGENTS[id].caps : NO_CAPS;
  return { ...c, send: [...c.send] };
};
// 这家 agent 能不能走某条发送通道（'tmux'、'claude-remote'、'codex-app'…）：别处用它代替 `agent === '<id>'`
export const agentCan = (id, channel) => agentCaps(id).send.includes(channel);
// 走它自己接口送话的（不经终端）：原样送到，正文里不加我们的标记
const EXACT = ['antigravity-rpc', 'opencode-api'];
export const takesExactText = id => agentCaps(id).send.some(c => EXACT.includes(c));
// "Claude Code and Codex" / "Claude Code or Codex", built from the registry so a new agent shows up in every sentence that lists them.
// joiner: 'and' | 'or'; ids: which agents (default all). Pages do not list every agent: they say "your agents", or name the ones involved
export function agentNames(joiner = 'and', ids = agentIds()) {
  const names = ids.filter(id => Object.hasOwn(AGENTS, id)).map(id => AGENTS[id].name);
  if (names.length < 2) return names.join('');
  const last = names.pop(), rest = names.join(t(', @@agent names'));
  return joiner === 'or' ? t('{names} or {last}@@agent names', { names: rest, last }) : t('{names} and {last}@@agent names', { names: rest, last });
}
// 认不出发布者时，文档页右栏先当成哪一家（没有标记就是第一家）
export const fallbackAgent = () => agentIds().find(id => AGENTS[id].fallbackTarget) || agentIds()[0];
export const integratableAgents = () => agentIds().filter(id => AGENTS[id].integrate);
const cleanAgent = s => String(s).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 32);

function readHead(file, bytes = 256 * 1024) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(bytes); const n = fs.readSync(fd, buf, 0, bytes, 0); return buf.subarray(0, n).toString('utf8'); }
  finally { fs.closeSync(fd); }
}

function claudeLaunchDir(sid) {
  if (!sid || !/^[\w-]+$/.test(sid)) return null;
  let dirs = []; try { dirs = fs.readdirSync(CLAUDE_PROJECTS()); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(CLAUDE_PROJECTS(), d, `${sid}.jsonl`);
    if (!fs.existsSync(f)) continue;
    try {
      for (const line of readHead(f).split('\n')) {
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (!o || typeof o.cwd !== 'string' || !path.isAbsolute(o.cwd)) continue;
        // 校验：记录里的目录应当就是会话记录所在的项目目录（或它下面的子目录）
        for (let p = o.cwd; ; p = path.dirname(p)) {
          if (p.replace(/[^A-Za-z0-9]/g, '-') === d) return p;
          if (path.dirname(p) === p) break;
        }
        return o.cwd;
      }
    } catch {}
    // 记录里没读到 cwd：用目录名反推（编码规则是非字母数字都换成 -）
    for (let p = path.resolve(process.cwd()); ; p = path.dirname(p)) {
      if (p.replace(/[^A-Za-z0-9]/g, '-') === d) return p;
      if (path.dirname(p) === p) break;
    }
    return null;
  }
  return null;
}

function codexRollout(tid) {
  const suffix = `-${tid}.jsonl`;
  const root = path.join(CODEX_HOME(), 'sessions');
  const desc = dir => { try { return fs.readdirSync(dir).filter(x => /^\d+$/.test(x)).sort().reverse(); } catch { return []; } };
  for (const y of desc(root)) for (const m of desc(path.join(root, y))) for (const d of desc(path.join(root, y, m))) {
    const day = path.join(root, y, m, d);
    let hit; try { hit = fs.readdirSync(day).find(f => f.endsWith(suffix)); } catch {}
    if (hit) return path.join(day, hit);
  }
  try { const arch = path.join(CODEX_HOME(), 'archived_sessions'); const hit = fs.readdirSync(arch).find(f => f.endsWith(suffix)); if (hit) return path.join(arch, hit); } catch {}
  return null;
}

function codexLaunchDir(tid) {
  if (!tid || !/^[\w-]+$/.test(tid)) return null;
  const f = codexRollout(tid); if (!f) return null;
  try {
    for (const line of readHead(f, 512 * 1024).split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      const cwd = o?.type === 'session_meta' ? o.payload?.cwd : null;
      if (typeof cwd === 'string' && path.isAbsolute(cwd)) return cwd;
    }
  } catch {}
  return null;
}

// 几家的会话变量同时在时（比如从 Claude Code 里启动了 Codex），顺着父进程往上找最近的那个 agent；only：只在这几家里找
function nearestAgentProcess(only = agentIds()) {
  if (process.platform === 'win32') return null; // Windows 没有 ps；这种嵌套情况很少见，调用方按默认那家处理
  let pid = process.ppid;
  for (let i = 0; i < 24 && pid > 1; i++) {
    let out; try { out = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim(); } catch { return null; }
    const m = out.match(/^(\d+)\s+(.+)$/); if (!m) return null;
    const comm = path.basename(m[2]).toLowerCase();
    let hit = only.find(id => AGENTS[id].processName.test(comm));
    if (!hit && /^node(?:\.exe)?$/.test(comm) && only.some(id => AGENTS[id].nodeScript)) {
      let args = ''; try { args = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString(); } catch {}
      hit = only.find(id => AGENTS[id].nodeScript?.test(args.split(/\s+/).slice(0, 4).join(' ')));
    }
    if (hit) return hit;
    pid = Number(m[1]);
  }
  return null;
}

// 这个命令的环境里，这家 agent 给的会话 ID（没有就是空串）；在不在它的会话里另看 shellEnv
const envSession = id => (AGENTS[id].sessionEnv && process.env[AGENTS[id].sessionEnv]) || '';
const inShellOf = id => Boolean(envSession(id)) || Boolean(AGENTS[id].shellEnv && process.env[AGENTS[id].shellEnv.name] === AGENTS[id].shellEnv.value);
export function currentAgent() {
  if (process.env.MYDASH_AGENT) return cleanAgent(process.env.MYDASH_AGENT) || null;
  const here = agentIds().filter(inShellOf);
  if (here.length < 2) return here[0] || null;
  // 不止一家的变量在：最近的 agent 进程说了算；认不出来时，有"兜底"标记的那家（Codex）在其中就是它，否则按登记顺序第一家
  return nearestAgentProcess(here) || (here.includes(fallbackAgent()) ? fallbackAgent() : here[0]);
}

// { agent, dir }：dir 是会话的启动文件夹（找不到记录时为 null）
// 当前会话的 ID（Claude Code 的 session、Codex 的 thread、Antigravity 的 conversation）：审批单、待办记下是哪个会话发的，钩子据此提醒它
const SESSION_ID = /^[\w-]{6,100}$/;
export function currentSessionId() {
  const a = currentAgent();
  if (!a || !Object.hasOwn(AGENTS, a)) return null;
  const id = envSession(a);
  return (AGENTS[a].sessionIdPattern || SESSION_ID).test(id) ? id : null;
}

// 各家：会话 ID → 它启动时所在的文件夹（对应登记表的 id）
const LAUNCH_DIR = { claude: claudeLaunchDir, codex: codexLaunchDir, antigravity: antigravityLaunchDir, workbuddy: workbuddyLaunchDir, opencode: opencodeLaunchDir, deepseek: deepseekLaunchDir, openclaw: openclawLaunchDir, grok: grokLaunchDir };
function launchDirOf(agent, sessionId) {
  const f = Object.hasOwn(LAUNCH_DIR, agent) ? LAUNCH_DIR[agent] : null;
  return f ? f(sessionId) : null;
}

export function detectSession() {
  const agent = currentAgent();
  if (!agent) return null;
  const sid = Object.hasOwn(AGENTS, agent) ? envSession(agent) : '';
  return { agent, dir: launchDirOf(agent, sid) };
}

function gitOut(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
}

// worktree 归回主项目文件夹（读 Git 的标记文件，不起 git 进程；实现在 lib/gitroot.mjs）
export { mainFolder };

function folderProject(dir) {
  if (path.resolve(dir) === os.homedir()) return 'home';
  return path.basename(path.resolve(dir)) || 'misc';
}
const tilde = p => path.resolve(p).replace(os.homedir(), '~');

// 返回 { name, source, agent, session }：session 为 true 表示按会话启动文件夹认的（--project 会被纠正）
// 钩子报上来的会话（Claude Code 的 session、Codex 的 thread）属于哪个项目：会话启动时所在的文件夹；找不到会话记录就按 cwd
export function projectForSession(agent, sessionId, cwd) {
  let dir = null;
  try { dir = launchDirOf(agent, sessionId); } catch {}
  dir = dir || cwd || process.cwd();
  try { return folderProject(mainFolder(dir)); } catch { return folderProject(dir); }
}

export function detectProject(cwd) {
  const s = detectSession();
  if (process.env.MYDASH_PROJECT) return { name: process.env.MYDASH_PROJECT, source: t('environment variable MYDASH_PROJECT'), agent: s?.agent || null, session: false };
  if (s?.dir) {
    const root = mainFolder(s.dir);
    return { name: folderProject(root), source: t('the folder this {agent} session started in: {dir}', { agent: agentInfo(s.agent).name, dir: tilde(root) }), agent: s.agent, session: true };
  }
  try {
    const common = gitOut(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const root = path.basename(common) === '.git' ? path.dirname(common) : common;
    if (root && root !== os.homedir() && root !== '/') return { name: path.basename(root), source: t('git repository {dir}', { dir: tilde(root) }), agent: s?.agent || null, session: false };
  } catch {}
  return { name: folderProject(cwd), source: t('current directory {dir}', { dir: tilde(cwd) }), agent: s?.agent || null, session: false };
}

// ---------- 给旧条目补记来源 agent ----------
// 早期的条目没记 agent。到两家的会话记录里找当时那条 `mydash publish … --slug X` 命令（工具调用），
// 按 slug 和时间（命令在发布前 15 分钟内）对上，补进 meta。只读会话记录，不改它们。
function* jsonlFiles(dir) {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* jsonlFiles(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}
// 旧版（Claude Code、Codex）只认 `mydash publish`，补记来源（rebuild --agents）的结果要和以前一模一样，所以它们的写法不动。
// Antigravity 是新接入的，认 foliopier（旧名 mydash），并且只看每个 run_command 自己的 CommandLine，不看整行记录。
// 记录里的引号可能被转义，所以 slug 前的 \\ 和引号都放过
const PUBLISH_RE = /mydash (?:publish|pub)\b[^\n]{0,600}?(?:--slug|\s-s)(?:=|\s+)\\?["']?([\w.-]+)/g;
const AGY_PUBLISH_RE = /(?:foliopier|mydash) (?:publish|pub)\b[^\n]{0,600}?(?:--slug|\s-s)(?:=|\s+)\\?["']?([\w.-]+)/g;
// 各家的会话记录：files 去哪找文件；wanted 文件里有没有可能有；lineHint 这一行有没有可能有；
// commands(o, line) 这一行（已解析成 o）里 agent 发出的命令文字（没有就空）；time 时间在哪个字段
const TRANSCRIPTS = {
  claude: {
    files: () => jsonlFiles(CLAUDE_PROJECTS()), re: PUBLISH_RE,
    wanted: buf => buf.includes('mydash publish') || buf.includes('mydash pub '), lineHint: line => line.includes('mydash pub'),
    commands: (o, line) => (o.type === 'assistant' ? [line] : []), time: o => o.timestamp,
  },
  codex: {
    files: function* () { yield* jsonlFiles(path.join(CODEX_HOME(), 'sessions')); yield* jsonlFiles(path.join(CODEX_HOME(), 'archived_sessions')); }, re: PUBLISH_RE,
    wanted: buf => buf.includes('mydash publish') || buf.includes('mydash pub '), lineHint: line => line.includes('mydash pub'),
    commands: (o, line) => (o.type === 'response_item' && /call/.test(o.payload?.type || '') ? [line] : []), time: o => o.timestamp,
  },
  // 一行一步；命令在 tool_calls 里 run_command 的 args.CommandLine（args 也可能是 JSON 字符串）；write_file 的内容、用户打的字都不算
  antigravity: {
    files: antigravityTranscripts, re: AGY_PUBLISH_RE,
    wanted: buf => buf.includes('mydash pub') || buf.includes('foliopier pub'), lineHint: line => /(?:foliopier|mydash) pub/.test(line),
    commands: o => (Array.isArray(o.tool_calls) ? o.tool_calls : []).flatMap(c => {
      if (c?.name !== 'run_command') return [];
      let args = c.args; if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return []; } }
      return typeof args?.CommandLine === 'string' ? [args.CommandLine] : [];
    }),
    time: o => o.created_at,
  },
  // 命令在 function_call（Bash）的 arguments 里，是一段 JSON 字符串
  workbuddy: {
    files: workbuddyTranscripts, re: AGY_PUBLISH_RE,
    wanted: buf => buf.includes('mydash pub') || buf.includes('foliopier pub'), lineHint: line => /(?:foliopier|mydash) pub/.test(line),
    commands: o => {
      if (o.type !== 'function_call' || o.name !== 'Bash') return [];
      let args = o.arguments; if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return []; } }
      return typeof args?.command === 'string' ? [args.command] : [];
    },
    time: o => (Number.isFinite(o.timestamp) ? new Date(o.timestamp).toISOString() : ''),
  },
};
// only：只看这一家（登记表的 id）；不给就是所有家
export function publishCalls(only) {
  const calls = [];
  for (const agent of Object.keys(TRANSCRIPTS)) {
    if (only && agent !== only) continue;
    const src = TRANSCRIPTS[agent];
    for (const f of src.files()) {
      let buf; try { buf = fs.readFileSync(f); } catch { continue; }
      if (!src.wanted(buf)) continue;
      for (const line of buf.toString('utf8').split('\n')) {
        if (!src.lineHint(line)) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (!o || typeof o !== 'object') continue;
        const cmds = src.commands(o, line); if (!cmds.length) continue;
        const ts = Date.parse(src.time(o)); if (!ts) continue;
        for (const text of cmds) for (const m of text.matchAll(src.re)) calls.push({ agent, ts, slug: m[1] });
      }
    }
  }
  return calls;
}
export function matchAgent(calls, slug, timeIso) {
  const t0 = Date.parse(timeIso);
  let best = null;
  for (const c of calls) {
    if (c.slug !== slug || c.ts > t0 + 60_000 || c.ts < t0 - 15 * 60_000) continue;
    if (!best || Math.abs(t0 - c.ts) < Math.abs(t0 - best.ts)) best = c;
  }
  return best?.agent || null;
}
