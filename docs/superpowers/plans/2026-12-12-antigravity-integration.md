# FolioPier 接入 Antigravity 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** Claude Code 和 Codex 在 FolioPier 里有的功能，Google Antigravity 都要有，体验一样。先把散在各处的「不是 Claude 就是 Codex」收成一张 Agent 登记表，再把 Antigravity 作为第三行加进去。

**做法：**
- 先建登记表（Task 1–2）：每家 Agent 一行，写清名字、颜色、图标、配置位置、认会话的环境变量、能力。通用代码只查表；每家不同的具体做法仍然一家一家手写，挂在这一行的适配对象上。一个守门测试保证以后没人在表外写死 Agent 名字。Claude 和 Codex 的行为一点不变。
- 再加 Antigravity（Task 3–11）：官方钩子负责识别、状态、提醒、拦截；Antigravity 的内部接口（language_server 的 HTTP RPC）负责从网页答题、批准命令，做到「App 里照常弹、FolioPier 和手机同时出一份、先答先赢」。内部接口不通时自动退回钩子方案。

**技术栈：** Node（`node:http`，无新依赖；读 Antigravity 的 SQLite 用内置 `node:sqlite`，Node 低于 22.13 时这一项降级）、原生 JS/CSS、Python Playwright 界面测试、`node --test`、`test/smoke.sh`。

**依据：**
- 已批准的规划：工作台条目 `mydash/antigravity-plan`（v2，审批单 acebcc8 的答复）。
- 2026-12-12 用户的两个决定：先做 Agent 登记表；用 Antigravity 内部接口，接口不通时自动退回（见 progress.md 和 memory）。
- 实测记录：`~/.cache/foliopier-probe/agy/findings-2.md`（2.40.0）和 `mydash/antigravity-plan` 附件 `findings.md`（2.39.0）。下面「Antigravity 事实」一节是从中摘出的、实现要用的部分。
- 仓库规则：`AGENTS.md`；界面规范：`docs/design/round-2.md`。

## Antigravity 事实（实现只依赖这些；没列的先别假设）

| 事项 | 事实 |
|---|---|
| 认会话 | `run_command` 的子进程有 `ANTIGRAVITY_CONVERSATION_ID`（= 对话 id）和 `ANTIGRAVITY_AGENT=1`；钩子进程只有前者 |
| 定制根目录 | `~/.gemini/config/`（`MYDASH_ANTIGRAVITY_HOME` 可改，测试用） |
| 全局规则 | `~/.gemini/config/GEMINI.md`（实测会加载） |
| 技能 | `~/.gemini/config/skills/<名字>/SKILL.md`，新对话立即生效 |
| 钩子 | `~/.gemini/config/hooks.json`。**顶层键是钩子组名**（实测：事件直接放在顶层不会触发），组里才是事件：`{"foliopier": {"SessionStart": [...], "PreToolUse": [...]}}`。`PreToolUse`/`PostToolUse`：`[{ "matcher": "<正则>", "hooks": [{ "type": "command", "command": "…", "timeout": <秒> }] }]`；`SessionStart`/`PreInvocation`/`PostInvocation`/`Stop`：扁平的 handler 列表。工作目录是 hooks.json 所在目录 |
| 钩子输入（stdin） | 公共字段 `conversationId`、`cwd`、`workspacePaths`、`transcriptPath`、`hookEventName`、`lastUserInput`、`artifactDirectoryPath`；`PreToolUse` 另有 `stepIdx`、`toolCall{id,name,args}`；`PreInvocation` 有 `invocationNum`；`Stop` 有 `terminationReason`、`fullyIdle`、`continuationActive` |
| 钩子输出 | **什么都不输出 = 放行**；`{"decision":"allow"|"deny"|"ask"|"force_ask","reason"}`；**`{}` 会被当成拒绝**；超时、出错、非 0 退出码都放行（fail open）；`PreInvocation`/`SessionStart` 用 `{"injectSteps":[{"systemMessage":{"systemMessage":"…"}}]}` 注入上下文（未知顶层键会让整个输出作废）；`Stop` 用 `{"decision":"continue","reason":"…"}` 让它继续，`continuationActive` 防循环。超时上限 600 秒 |
| 对话记录 | `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript_full.jsonl`，每行一步：`step_index`、`source`（USER_EXPLICIT/MODEL/SYSTEM）、`type`（USER_INPUT/PLANNER_RESPONSE/GENERIC/SYSTEM_MESSAGE）、`status`、`created_at`、`content` 或 `tool_calls[{name,args}]`；用户输入包在 `<USER_REQUEST>…</USER_REQUEST>` 里 |
| 对话列表和忙闲 | `~/.gemini/antigravity/conversation_summaries.db`，表 `conversation_summaries`：`conversation_id`、`title`、`step_count`、`last_modified_time`、`workspace_uris`、`status`（`CASCADE_RUN_STATUS_IDLE`/`…_RUNNING`）、`not_fully_idle`、`killed`。只读打开：`file:<路径>?mode=ro` |
| 工具名 | 改动类：`run_command`（参数 `CommandLine`、`WaitMsBeforeAsync`、`BypassSandbox`）、`write_file`（`Path`、`Content`、`ArtifactMetadata{RequestFeedback,UserFacing,Summary}`）、`edit_file`；提问：`ask_question`（`questions[{question, options[], is_multi_select}]`） |
| 沙箱 | 能写 `~/.mydash`；**连不上 127.0.0.1**，除非 `run_command` 带 `BypassSandbox:true` |
| 后台命令 | `WaitMsBeforeAsync` 很小时命令转后台；跑完会自动出现一条带输出的系统消息，Agent 自己开新一轮 |
| 发消息 | `~/.gemini/antigravity/bin/agentapi send-message <id> "<文字>"` 能让空闲对话开新一轮，显示为系统消息；`--as-user` 不可用 |
| 和 Gemini CLI 的边界 | Gemini CLI 用 `~/.gemini/settings.json` 和 `~/.gemini/GEMINI.md`。**我们只写 `~/.gemini/config/` 下的文件**，不碰这两个，免得影响 Gemini CLI。判断「装了 Antigravity」看 `~/.gemini/antigravity/` 在不在 |
| 钩子联网 | 钩子进程能连 127.0.0.1（2026-12-12 实测 curl、node 都 200），也能写 `~/.mydash` |
| 内部接口 | hub 文件 `~/.gemini/antigravity/daemon/hub_*.json`（`pid`、`httpPort`、`lsVersion`、`csrfToken`）。`POST http://127.0.0.1:<httpPort>/exa.language_server_pb.LanguageServerService/<Method>`，头 `Content-Type: application/json`、`Connect-Protocol-Version: 1`、`x-codeium-csrf-token: <csrfToken>`。`GetCascadeTrajectorySteps {"cascadeId"}` 看得到 `WAITING` 步骤和 `requestedInteraction`；`HandleCascadeUserInteraction {"cascadeId","interaction":{"trajectoryId","stepIndex", "permission":{"allow":true,"scope":"PERMISSION_SCOPE_ONCE"} 或 "askQuestion":{"responses":[{"question":"<原题文本>","selectedOptionIds":["<id>"]}]}}}` 能批准命令、回答问题。字段写错会被静默当成空答案。拒绝的字段没测过 |

## 全局约束

- 中文界面：所有可见文字走 `t()` / `T()`，中文进 `lib/locales/zh.mjs`，`node test/i18n-check.mjs` 0 缺失。
- 不加运行时依赖。`node:sqlite` 用 `createRequire(import.meta.url)('node:sqlite')` 在 try/catch 里同步加载，失败就降级，不能让 Node 20 上的安装报错；加载时的 ExperimentalWarning 不能出现在任何 CLI 输出里（测试断言 stderr 干净）。
- **csrfToken 和任何令牌绝不打印、记日志、写进 state、出现在错误信息或测试快照里。** 只在发请求的那个函数里读、用完即弃。
- **任何 Antigravity 钩子对不想管的调用必须什么都不输出。** 输出 `{}` 会让用户所有对话的工具调用被拒。
- Claude 和 Codex 的现有行为一点不变；它们的现有测试必须原样通过（只允许因为登记表改了函数名而改调用）。
- 写别的软件的配置文件（`~/.gemini/config/*`）要和 Claude/Codex 一样可逆：记在 `state/integrations.json`，卸载只删自己加的，文件是我们建的且删空就删掉，缩进和末尾换行保持原样。
- 测试一律用临时 `MYDASH_HOME`、临时 `MYDASH_ANTIGRAVITY_HOME` 和假的 hub/RPC 服务；绝不碰真实的 `~/.gemini`、`~/.mydash`。真机检查列在 Task 12 的待办里，由用户做。
- 测试分工（2026-12-12 用户定）：实现者只跑自己写或改的测试，加 `i18n-check`；整套测试每个任务由 Codex 在快照工作树上跑一次；审查者不跑整套。
- 界面改动照 `docs/design/round-2.md`，颜色和字号只用 `static/ds.css` 的变量，深色只挂 `:root[data-theme="dark"]`。
- 公开仓库：测试、文档、提交说明里不放用户的真实对话、标题、项目名。

## 重点检查（各任务的测试里要覆盖）

1. **钩子输出 `{}` 或多余内容**：任何不处理的事件、不认识的工具、读 stdin 失败、FolioPier 没在跑，钩子都必须 0 字节输出、退出码 0。（Task 4 的测试逐个事件断言 stdout 为空。）
2. **内部接口变了或连不上**：Antigravity 升级、没在运行、hub 文件不存在或有多个、端口拒绝、返回 4xx/5xx/非 JSON：提问和权限要自动退回钩子方案，网页上的题写明「请在 Antigravity 里回答」，doctor 显示原因；绝不把一个没送达的答案当成已送达。（Task 7、8。）
3. **网页答完和 App 里答完同时发生**：两边都答了、或 App 里先答，网页那份要关成「已在 Antigravity 里回答」，不能再调一次 `HandleCascadeUserInteraction` 把答案送两次。（Task 8。）
4. **用户没开工作区、或对话在 `/` 下**：`cwd` 为空串、`workspacePaths` 为 `[]` 时，项目落到 `conversation_summaries.db` 的 `workspace_uris`，再不行就是命令的当前目录；不能把产物都发进一个叫 `/` 的项目。（Task 3。）
5. **用户自己的 hooks.json / GEMINI.md 里已有内容**：合并不覆盖；卸载后逐字节恢复；用户删掉我们的某个钩子，更新时不加回来。（Task 4。）

---

### Task 0：工作树和基线（控制者做）

- [ ] 在 `~/Documents/mydash` 的 main（4708854 或更新）上建工作树 `~/Documents/mydash-agy`，分支 `antigravity/integration`。复制 `node_modules`。
- [ ] 建 SDD 账本 `.superpowers/sdd/2026-12-12-antigravity-integration/`（progress.md、global-constraints.md 摘自本文件「全局约束」）。
- [ ] 让 Codex 在基线上跑一次整套测试（`~/.cache/foliopier-test/codex-gate.sh`），记下基线数字。

---

### Task 1：Agent 登记表（服务端：接入、卸载、体检、安装流程）

**Files:**
- Modify：`lib/agents.mjs`（`AGENTS` 扩成登记表，加查询函数）
- Create：`lib/agent-adapters/claude.mjs`、`lib/agent-adapters/codex.mjs`（把 `lib/integrate.mjs` 里两家各自的目标路径、钩子清单、额外步骤搬进来，代码照搬不改行为）
- Modify：`lib/integrate.mjs`（`targets()`、`status()`、`integrate()`、`refresh()`、`hookHealth()` 改成调适配对象）、`lib/setup.mjs`（4 处 `['claude','codex']` 循环）、`bin/mydash.mjs`（doctor 和 `integrate` 子命令）、`lib/onboarding.mjs`
- Test：`test/agent-registry.mjs`（新建）、现有 `test/e2e.mjs`、`test/smoke.sh` 里 integrate 的几节

**Interfaces:**
- Produces（后面所有任务用）：

```js
// lib/agents.mjs —— 登记表的一行
// { id, name, short, icon: 'spark'|'chatgpt'|'<新图标名>', sessionEnv: 'CLAUDE_CODE_SESSION_ID',
//   processName: /^claude\b/, integrate: true,
//   caps: { questions: 'hook'|'native'|'none', plans: bool, permissions: 'hook'|'native'|'none',
//           send: string[] /* 'tmux','claude-remote','codex-app','antigravity-agentapi' */, images: bool, backgroundWait: bool } }
export const AGENTS;                       // 按显示顺序：claude, codex（Task 3 加 antigravity）
export function agentIds(): string[];      // Object.keys(AGENTS)
export function agentInfo(id): object|null // 不变：未登记的 id 仍返回 known:false 的中性条目
export function agentCaps(id): object      // 未登记的 id 返回全 false/空
export function integratableAgents(): string[] // integrate:true 的 id
```

```js
// lib/agent-adapters/<id>.mjs —— 每家一个，默认导出
// { home(): string,                         // 配置根目录（尊重 MYDASH_<ID>_HOME 等现有环境变量）
//   targets(base): { base, doc, skill, hooks, ...extra },
//   hooks(): [{ event, matcher?, command, timeout, statusMessage? }],
//   hookFile: 'claude-settings'|'codex-hooks'|'antigravity-hooks',
//   decideText(lang): string,                // DECIDE 段的文字
//   extraInstall?(tg, rec, plan), extraRemove?(tg, rec, plan), extraStatus?(tg): object, extraHealth?(tg): string[] }
export function adapterFor(id)             // lib/agent-adapters/index.mjs
```

- [ ] **Step 1：写失败的测试** `test/agent-registry.mjs`：
  - `agentIds()` 等于 `['claude','codex']`；`agentInfo('claude').name === 'Claude Code'`；`agentInfo('cursor')` 是 `known:false`。
  - 对每个 `integratableAgents()`，`adapterFor(id).targets(tmpBase)` 的 `doc`、`skill`、`hooks` 都在 `tmpBase` 下。
  - 在临时 home 里 `integrate(id)` 再 `integrate(id,{remove:true})`，配置文件逐字节回到原样（先放一个用户自己的 CLAUDE.md / AGENTS.md / settings.json / hooks.json 再测）。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现。** 把 `integrate.mjs` 里所有 `agent === 'claude' ? … : …` 换成 `adapterFor(agent)` 的字段或方法；Codex 的钩子信任（`trustCodexHooks` 等）、规则文件放进 `codex.mjs` 的 `extraInstall/extraRemove/extraStatus/extraHealth`。`setup.mjs`、`bin/mydash.mjs`、`onboarding.mjs` 的循环改成 `integratableAgents()`；`foliopier integrate <id>|all` 的合法值来自登记表。
- [ ] **Step 4：跑本任务的测试、`test/e2e.mjs`、smoke.sh 里 integrate/refresh/uninstall 那几节（手动跑对应节），全部通过；`node test/i18n-check.mjs`。**
- [ ] **Step 5：提交** `Agent registry: one table for the agents FolioPier knows; integrate through per-agent adapters`

---

### Task 2：登记表（会话、页面、浏览器端）和守门测试

**Files:**
- Modify：`lib/sessions.mjs`（`record()` 的 `['claude','codex'].includes`、按 Agent 选传输方式和标签的分支改成查 `agentCaps(id).send` 和适配对象）、`lib/session-discovery.mjs`（发现器按登记表注册：`discoverers = { claude, codex }`）、`lib/views.mjs`（`agentIcon()`、筛选顺序 `['claude','codex','other']`、页脚和空状态文案）、`lib/handoff-views.mjs`（`agentLabel`）、`bin/agent-state.mjs` 和 `bin/agent-ask.mjs`（`process.argv` 里的 Agent 名按登记表校验）、`lib/feedback.mjs`（`agentBusy()` 用登记表的 `sessionEnv`，不再只看 `CLAUDE_CODE_SESSION_ID`）、`static/article-sessions.js`（Agent 名和图标、能力从服务端给的 `data.agents` 取，不再写死）、`static/app.js`（引导卡片里的 Agent 判断）
- Test：`test/agent-registry.mjs`（加守门测试）、受影响的现有测试

**Interfaces:**
- Consumes：Task 1 的 `AGENTS`、`agentIds()`、`agentInfo()`、`agentCaps()`。
- Produces：页面给浏览器的 `data.agents = { [id]: { name, short, icon /* 内联 SVG */, caps } }`（文档页右栏、会话页用）。

- [ ] **Step 1：写失败的守门测试**（加进 `test/agent-registry.mjs`）：

```js
test('no hard-coded agent ids outside agent-specific files', () => {
  // 允许：登记表本身、各家适配对象、各家专属模块（文件名以 Agent id 开头），以及两个钩子入口
  // （agent-ask / agent-state 天生按 Agent 分派，但它们校验 Agent 名时也要用 agentIds()）
  const allowed = f => /^lib\/agents\.mjs$|^lib\/agent-adapters\/|^lib\/locales\/|^bin\/agent-(ask|state)\.mjs$|(^|\/)(claude|codex|antigravity)-[^/]+\.m?js$/.test(f);
  const bad = /(['"])(claude|codex|antigravity)\1\s*(===|!==)|(===|!==)\s*(['"])(claude|codex|antigravity)\5|\[\s*(['"])(claude|codex|antigravity)\7\s*,/;
  const hits = [];
  for (const f of listFiles(['lib', 'bin', 'static'], /\.m?js$/).concat(['server.mjs'])) {
    if (allowed(f)) continue;
    read(f).split('\n').forEach((line, i) => { if (bad.test(line)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});
```

- [ ] **Step 2：跑，确认失败**（列出约 40 处）。
- [ ] **Step 3：逐处改成查登记表或能力。** Agent 专属的模块（`codex-*.mjs`、`claude-*.mjs`）里不用改。按能力分支的地方用 `agentCaps(id)` 的字段名表达意图（例如 `caps.images`，而不是 `agent === 'codex'`）。
- [ ] **Step 4：跑守门测试、`test/sessions.mjs`、`test/session-discovery.mjs`、`test/ui-round2.py` 里 Agent 筛选和颜色相关的几个、`ui-review.py` 里文档页「问 Agent」相关的几个；`i18n-check`。全部通过。**
- [ ] **Step 5：提交** `Agent registry everywhere: sessions, pages and the browser read the table; guard test`

---

### Task 3：Antigravity 这一行：认出会话、项目、发布者

**Files:**
- Modify：`lib/agents.mjs`（加 `antigravity` 行；`currentAgent()`、`currentSessionId()`、`detectSession()`、`publishCalls()`）
- Create：`lib/antigravity-store.mjs`（读 `conversation_summaries.db` 和对话记录；只读）
- Test：`test/agent-registry.mjs`、新建 `test/antigravity-store.mjs`（用测试里生成的假数据库和假 brain 目录）

**Interfaces:**
- Produces：

```js
// AGENTS.antigravity
{ id: 'antigravity', name: 'Antigravity', short: 'Antigravity', icon: 'antigravity', sessionEnv: 'ANTIGRAVITY_CONVERSATION_ID',
  processName: /language_server/, integrate: true,
  caps: { questions: 'native', plans: false /* Task 9 打开 */, permissions: 'native', send: ['antigravity-agentapi'], images: false, backgroundWait: true } }

// lib/antigravity-store.mjs
export function antigravityRoot(): string                       // MYDASH_ANTIGRAVITY_DATA || ~/.gemini/antigravity
export function conversations({ ids } = {}): Array<{ id, title, status: 'busy'|'idle', stepCount, updated: ISO, workspaces: string[] }> // 同步；node:sqlite 不可用时返回 []
export function transcriptPath(id): string|null                 // 只允许 <root>/brain/<id>/.system_generated/logs/transcript_full.jsonl，id 必须是 UUID
export function launchDir(id): string|null                      // 同步（detectSession() 是同步的）：state/agents/<id>.json 的 workspace → 数据库 workspace_uris 第一项 → null
```

- [ ] **Step 1：写失败的测试：**
  - `currentAgent()`：只有 `ANTIGRAVITY_CONVERSATION_ID`（UUID）时是 `'antigravity'`；同时有 `CLAUDE_CODE_SESSION_ID` 时按 `nearestAgentProcess()` 决定（测试里替换进程查找函数）。
  - `currentSessionId()` 对 antigravity 返回那个 UUID；非 UUID 返回 null。
  - `launchDir()`：state 文件里有 workspace 就用它；没有就用假数据库的 `workspace_uris`（`file:///Users/x/proj` → `/Users/x/proj`）；都没有返回 null，`detectProject()` 退回当前目录，**不会是 `/`**（重点检查 4）。
  - `conversations()`：假数据库里 `CASCADE_RUN_STATUS_RUNNING`+`not_fully_idle=1` → `busy`；`IDLE` → `idle`；`killed=1` 不出现。`node:sqlite` 加载失败（测试里注入）时返回 `[]` 不抛错。
  - `transcriptPath('../x')` 为 null。
  - `publishCalls('antigravity')`：假 transcript 里 `run_command` 的 `CommandLine` 含 `foliopier publish … --slug demo` 时被认出（`rebuild --agents` 用）。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现。** 打开数据库用 `new DatabaseSync('file:' + p + '?mode=ro', { readOnly: true })`；读完立即关；出错都降级。
- [ ] **Step 4：跑本任务测试；`foliopier doctor` 在临时 home 里显示「会发到哪个项目、依据是什么」时 antigravity 的依据文字有中文。**
- [ ] **Step 5：提交** `Antigravity: recognise its conversations, their project folder and who published`

---

### Task 4：接入、卸载、更新、体检（规则、技能、钩子）

**Files:**
- Create：`lib/agent-adapters/antigravity.mjs`
- Modify：`lib/integrate.mjs`（`antigravity-hooks` 文件格式的读写和合并）、`skills/mydash/SKILL.md`（Antigravity 一段）、`bin/mydash.mjs` doctor 文案
- Test：`test/agent-registry.mjs`、新建 `test/antigravity-hooks.mjs`

**Interfaces:**
- Consumes：Task 1 的适配接口。
- Produces：`~/.gemini/config/hooks.json` 里我们的钩子（全部指向本安装的 `app/bin`）：

全部放在组名 `foliopier` 下（`{"foliopier": {…}}`）；接入、更新、卸载只动这一个键，别的组逐字节不变。

| 事件 | matcher | 命令 | timeout |
|---|---|---|---|
| `SessionStart` | — | `agent-state.mjs start antigravity` | 5 |
| `PreInvocation` | — | `agent-state.mjs busy antigravity` | 5 |
| `Stop` | — | `agent-state.mjs idle antigravity` | 5 |
| `PreToolUse` | `^(ask_question|run_command|write_file|edit_file)$` | `agent-ask.mjs antigravity` | 600 |

- 规则：`~/.gemini/config/GEMINI.md` 加和别家一样的两段（`mydash:begin`、`mydash:decide:begin`）。Antigravity 的 decide 文字要点（中英文各一份，照 Claude 那段的写法）：简短单选用 `ask_question`；多项拍板发审批单；**`foliopier approvals wait`、`todos wait`、`ask`、`asks`、`feedback`、`doctor` 这些要连 FolioPier 服务的命令，`run_command` 必须带 `BypassSandbox: true`**；等答复的命令用很小的 `WaitMsBeforeAsync` 转到后台，跑完会自动叫醒你。
- 技能：`~/.gemini/config/skills/mydash` → `~/.mydash/app/skills/mydash` 的链接（和别家一样）。

- [ ] **Step 0（控制者，真机）：** 装一个临时钩子（`SessionStart`，命令是 `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4870/ > ~/.cache/foliopier-probe/agy/hook-net.txt`），在测试对话里触发一次，看结果是不是 200，然后删掉钩子。**不是 200**：钩子和 FolioPier 之间改用文件交换（钩子写 `~/.mydash/state/agy-inbox/<id>.json`、服务端监视这个目录、答案写回 `agy-outbox/`），Task 5、8 照此调整，写进 progress.md 再派实现者。
- [ ] **Step 1：写失败的测试** `test/antigravity-hooks.mjs`：
  - 在临时 `MYDASH_ANTIGRAVITY_HOME` 里 `integrate('antigravity')`：GEMINI.md 有两段；技能链接对；hooks.json 有上表四个事件，`PreToolUse` 是 `{matcher, hooks:[…]}` 结构、另外三个是扁平列表。
  - 预先放一个用户自己的 hooks.json（含别的钩子）和 GEMINI.md：接入后用户的内容原样保留；`remove` 后两个文件逐字节恢复；原来没有的文件被删除。
  - 用户删掉我们的 `Stop` 钩子后 `refresh('antigravity')` 不加回来。
  - `status('antigravity')` / `hookHealth('antigravity')` 报告五项；`node` 路径变了时报告需要更新。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现适配对象和 hooks.json 的合并/删除（照 Codex 那份的写法，事件结构不同）。Antigravity 没有钩子信任，不需要首页「允许」卡。**
- [ ] **Step 4：跑本任务测试；`test/e2e.mjs` 加一轮 antigravity（临时 home）；`i18n-check`。**
- [ ] **Step 5：提交** `Antigravity: integrate, update, remove and check rules, skill and hooks`

---

### Task 5：状态钩子：忙闲、提醒、回复末尾用文字提问

**Files:**
- Modify：`bin/agent-state.mjs`（新事件 `start`；antigravity 的输入字段和输出格式）、`lib/feedback.mjs`（`agentBusy()` 认 antigravity）
- Test：`test/smoke.sh`（照现有 `agent-state.mjs` 那几节加 antigravity 的几条）或新建 `test/antigravity-state.mjs`

**Interfaces:**
- Consumes：Task 3 的 `launchDir()`、登记表。
- Produces：`state/agents/<conversationId>.json` 写 `{ agent:'antigravity', state, at, transcript_path, workspace, cwd }`（`workspace` = `workspacePaths[0]` 或 `cwd`，空串不写）。

行为：
- `start`（SessionStart）：写 workspace 和 transcript，输出规则提醒（只在第一次）用 `injectSteps`。
- `busy`（PreInvocation）：**只在 `invocationNum === 0` 时**处理（每回合一次），状态记 busy；要提醒的内容（还开着的审批单、没勾完的待办、有人「问一下」、发单会话结束后的接手）照 Claude 的清单生成，用 `{"injectSteps":[{"systemMessage":{"systemMessage":"…"}}]}` 输出；没东西要提醒就 0 字节输出。
- `idle`（Stop）：`fullyIdle` 为 true 才记 idle；回复末尾用文字提问（复用 `asksInText()`）、这个会话没有开着的审批单、`continuationActive` 为 false 时，输出 `{"decision":"continue","reason":"<请改用 ask_question 再问一遍>"}`；否则 0 字节。
- `foliopier approvals wait` 等待时，如果对应会话在忙（state busy 且对话记录 15 分钟内有动静），等它闲下来再退出（和 Claude 一样）。

- [ ] **Step 1：写失败的测试：** 每个事件喂一份真实形状的 stdin（照「Antigravity 事实」一节），断言：`invocationNum: 2` 时 stdout 为空；没提醒时为空；有开着的审批单时输出合法 JSON 且只有 `injectSteps` 一个顶层键；Stop 文字提问时输出 `decision: continue`，`continuationActive: true` 时为空；任何异常（stdin 不是 JSON、FolioPier 没在跑）都是空输出、退出码 0（重点检查 1）。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现。**
- [ ] **Step 4：跑本任务测试和 Claude/Codex 原有的 agent-state 用例；`i18n-check`。**
- [ ] **Step 5：提交** `Antigravity: busy and idle, reminders and the plain-text-question nudge through its hooks`

---

### Task 6：会话列表、对话内容、「运行中」

**Files:**
- Modify：`lib/session-discovery.mjs`（加 antigravity 发现器：`conversations()` + state 文件）、`lib/sessions.mjs`（`parseTranscript(text,'antigravity')`、`allowedTranscript` 允许 `transcriptPath()` 给的路径）、`lib/shell.mjs` / `lib/sessionviews.mjs` 按登记表显示
- Test：`test/sessions.mjs`、`test/session-discovery.mjs`、`test/ui-round2.py`（一条：项目栏「运行中」出现 Antigravity 会话，颜色和图标对）

**Interfaces:**
- Consumes：Task 3 的 `conversations()`、`transcriptPath()`；Task 5 的 state 文件。
- Produces：会话记录里 `agent: 'antigravity'`，`state` 取 busy / idle / needs_input（数据库 RUNNING + 有 WAITING 步骤时 needs_input，由 Task 7 的接口给；接口不通就只有 busy/idle）。

- [ ] **Step 1：写失败的测试：** `parseTranscript` 对一份假 transcript：`<USER_REQUEST>` 包装去掉；`SYSTEM_MESSAGE` 类型不当成用户说的话，但 FolioPier 发过去的消息（Task 10 带标记）显示成「你从 FolioPier 发的」；工具调用只留名字；`findSecrets` 命中的整条隐藏；最多 100 行、只读文件尾 2 MB（和别家一致）。发现器：数据库里两个对话、其中一个 workspace 在 `/Users/x/proj`，`listSessions('proj')` 只给那一个。
- [ ] **Step 2–4：实现并跑通；`i18n-check`。**
- [ ] **Step 5：提交** `Antigravity conversations in the session list, the running group and the conversation view`

---

### Task 7：内部接口客户端

**Files:**
- Create：`lib/antigravity-rpc.mjs`
- Modify：`bin/mydash.mjs` doctor（加 `antigravity-rpc` 一项：能不能连、版本号）
- Test：新建 `test/antigravity-rpc.mjs`（起一个假的 Connect 服务和假的 hub 文件）

**Interfaces:**
- Produces：

```js
export function hub(): { pid, httpPort, lsVersion } | null      // 读 hub_*.json；多个文件时取 pid 还活着、修改时间最新的；不返回 token
export async function call(method, body, { timeoutMs = 4000 } = {}): Promise<object>   // 失败抛 RpcError{ code: 'no_hub'|'refused'|'http_<n>'|'bad_json'|'timeout' }，错误信息里不含 token
export async function waitingSteps(cascadeId): Promise<Array<{ trajectoryId, stepIndex, kind: 'question'|'permission'|'other', questions?: [{ question, options: [{ id, label }], multi }], command?: string, tool?: string }>>
export async function answerQuestion(cascadeId, step, answers /* [{question, optionIds}] */): Promise<void>
export async function approve(cascadeId, step, allow /* bool */): Promise<void>   // allow=false 的字段先探测；探测不到就抛 RpcError('deny_unsupported')
export async function health(): Promise<{ ok, version?, reason? }>
```

- [ ] **Step 1：写失败的测试：** 假服务检查请求路径、两个请求头、body；`call` 的各种失败映射成上面的 code；**任何错误对象、日志行里都不出现假 token 字符串**（测试里 token 用一个特殊字符串，断言 `JSON.stringify(err)` 和 stderr 里没有它）；`waitingSteps` 把假的 `requestedInteraction` 映射成 question/permission，选项 id 原样保留；`answerQuestion` 的 body 字段名逐字等于「Antigravity 事实」一节（防止静默空答案）。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现。先用 `~/.cache/foliopier-probe/agy/rpc.py` 的探测方式在一个测试对话里确认三件事并写进测试的假数据：`requestedInteraction` 里问题和选项的确切字段名；选项 id 的取值；拒绝命令的字段。**拒绝字段确认不了就不做网页拒绝**：网页上那份只给「允许」和「去 Antigravity 里拒绝」。
- [ ] **Step 4：跑通；`foliopier doctor --json` 在没有 hub 时给出 `fix`：「打开 Antigravity」。**
- [ ] **Step 5：提交** `Antigravity internal interface client (read waiting steps, answer, approve), with a doctor check`

---

### Task 8：提问和权限确认：两边同时问、先答先赢；接口不通时退回

**Files:**
- Modify：`bin/agent-ask.mjs`（antigravity 分支和后台观察进程 `watch-antigravity`）、`lib/prompts.mjs`（`native` 支持 `{ tool:'antigravity', cascadeId, trajectoryId, stepIndex }`）、`server.mjs`（网页答复时调 Task 7 的 `answerQuestion` / `approve`）、新建 `lib/antigravity-questions.mjs`（照 `codex-questions.mjs` 的职责：只对完全对得上的原生步骤送答案，送达状态和失败原因）、`lib/views.mjs` 设置页、`static/app.js` 设置字段映射
- Test：新建 `test/antigravity-questions.mjs`；`test/smoke.sh` 加钩子端到端几条；`test/ui-round2.py` 两条

**Interfaces:**
- Consumes：Task 7 全部；12b 的 `explainPermission()`（把 `run_command` 的 `CommandLine`、`write_file`/`edit_file` 的 `Path` 交给它）。
- Produces：设置 `config.prompts.antigravity = { ask: 'parallel'|'auto'|'web'|'app', permissions: 'parallel'|'app'|'away', idleMinutes: 5 }`，默认 `{ ask:'parallel', permissions:'parallel', idleMinutes:5 }`。**选了 parallel 但接口不可用时：提问按 `auto` 走，权限按 `app` 走**（这就是用户定的「自动退回」）。

行为：
- **parallel（默认，接口可用时）**：`PreToolUse` 钩子 0 字节输出、立刻放行；如果这个对话还没有观察进程，就起一个 `agent-ask.mjs watch-antigravity <conversationId>`（每个对话最多一个，pid 记在 `state/agy-watch/<id>.pid`；对话回到空闲且没有 WAITING 步骤时退出，最长 24 小时）。它每秒调一次 `waitingSteps(conversationId)`：
  - 出现 `question` 步骤 → `POST /api/prompts`（`kind:'question'`，`both:true`，`native` 带三项定位）。网页答复 → 服务端 `answerQuestion` → 成功记 delivered。App 里先答了（步骤不再 WAITING）→ 作废网页那份，原因 terminal（重点检查 3）。
  - 出现 `permission` 步骤 → 镜像成 `kind:'permission'`（只有 Antigravity 真要问的才会出现）。网页「允许」→ `approve(…, true)`；「拒绝」按 Task 7 的结论。
  - 工具调用没变成 WAITING（Antigravity 自己放行了）→ 什么都不发。同一个 WAITING 步骤（`trajectoryId`+`stepIndex`）只镜像一次。
- **接口不可用**（`health()` 失败、或送答案时报错）→ 退回钩子方案，按设置的 `ask` / `permissions`：
  - `ask: auto`：Mac 有人在用（`ioreg -c IOHIDSystem` 的 `HIDIdleTime` < `idleMinutes`）→ 0 字节输出、在 App 里问，FolioPier 出一张「去 Antigravity 回答」的提醒，App 里答完自动消失；没人在用 → 钩子挂住，把题发到 FolioPier，最多等 590 秒；拿到答案输出 `{"decision":"deny","reason":"<用户在 FolioPier 选了：…>"}`；超时 0 字节输出（App 里照常问）。`web` 总是挂住；`app` 总是放行加提醒。
  - `permissions: away`：Mac 没人在用时，`run_command`/`write_file`/`edit_file` 先挂住发到手机（用 12b 的大白话），允许 → 0 字节；拒绝 → `deny`；超时 → 0 字节。`app`：从不挂住。
  - 已经发出、但没确认送达的网页答案，状态写「没送进 Antigravity，请在 App 里回答」，不自动重送（重点检查 2）。
- 设置页「Antigravity」一组：提问方式、权限确认方式、多久没动算离开；接口不可用时这一组上方显示原因。

- [ ] **Step 1：写失败的测试：**
  - `test/antigravity-questions.mjs`：假 RPC 服务 + 假 FolioPier：parallel 下题目出现 → 网页答 → 假服务收到一次 `HandleCascadeUserInteraction`，body 正确；App 先答 → 网页那份作废、假服务一次都没收到；两边几乎同时 → 最多送一次；送答案返回 5xx → 状态 uncertain、文案正确、不重试。
  - 钩子本身在所有分支都满足重点检查 1（stdout 为空，除了 fallback 下明确的 deny）。
  - fallback：注入「接口不可用」，`ask:auto` 时用假的 idle 读数分别走两条路；`permissions:away` 时 `run_command` 被挂住、网页允许后 0 字节放行。
  - `ui-round2.py`：设置页 Antigravity 一组能保存并在刷新后保持；接口不可用时显示原因。
- [ ] **Step 2：跑，确认失败。**
- [ ] **Step 3：实现。** 观察进程照 `agent-ask.mjs` 里 Codex 的 `watch` 写法（脱离父进程、会话没了就退、24 小时上限）。
- [ ] **Step 4：跑本任务测试和 Claude/Codex 的提问用例；`i18n-check`。**
- [ ] **Step 5：提交** `Antigravity questions and permission prompts in both places at once, with a hook fallback`

---

### Task 9：计划确认（先实测再做）

**Files:** 视实测结果，主要是 `bin/agent-ask.mjs`、`lib/antigravity-questions.mjs`、`lib/agents.mjs`（`caps.plans`）

- [ ] **Step 1（要用户配合）：** 发待办请用户在 Antigravity App 里用规划模式开一个对话，让它写一份小计划请你审。控制者用 `~/.cache/foliopier-probe/agy/` 的脚本记录：钩子里出现的工具（`notify_user`、`plan_input`、带 `RequestFeedback:true` 的 `write_file`），以及 `waitingSteps()` 里这一步的 `requestedInteraction` 字段。
- [ ] **Step 2：按实测选一条路写测试并实现：**
  - 有可回答的原生「审阅计划」步骤 → 和 Task 8 一样镜像成 `kind:'plan'`，批准/要修改通过内部接口回答；
  - 只有带 `RequestFeedback:true` 的 `write_file` → 镜像成 `kind:'plan'`、`appOnly:true`（网页上看计划全文，提醒去 App 里批），不冒充用户回答。
- [ ] **Step 3：`caps.plans` 设为 true，跑测试，提交** `Antigravity plan reviews on FolioPier`

---

### Task 10：从网页发消息、文档页「问 Agent」、批注发回、交接

**Files:**
- Create：`lib/antigravity-send.mjs`
- Modify：`lib/sessions.mjs`（`sendSession()` 走登记表的 `send` 能力）、`lib/terminal-delivery.mjs` 或新的 `antigravityDeliveryState()`、`static/article-sessions.js`、`lib/handoffs.mjs`
- Test：新建 `test/antigravity-send.mjs`；`test/ui-review.py` 一条（文档页右栏选到 Antigravity 会话，按钮写「问 Antigravity」）

**Interfaces:**
- Produces：

```js
export async function sendText(conversationId, text, { nonce }): Promise<{ ok, reason? }>   // 'busy'|'no_hub'|'agentapi_failed'
export function deliveryState(conversationId, { nonce, sentAt }): 'waiting_receipt'|'working'|'completed'|'failed'|'uncertain'
```

- 发送：空闲时用 `agentapi send-message <id> "<文字>"`；`ANTIGRAVITY_LS_ADDRESS` 和 csrf 只放进这次子进程的环境（不进日志）；文字前加 `[foliopier:<nonce>]` 标记，便于回执和显示。忙时不发，按钮写「Antigravity 正在回复，等这一轮结束再发」（和 Claude 的 tmux 路径一样不自动排队）。
- 先探测（Step 1 前）：内部接口有没有能以「用户」身份发消息的方法（在二进制里找 `SendUserCascadeMessage` 一类方法名，测试对话里试一次）。**能就用它**，消息在 App 里显示成你说的话；不能就用 `agentapi`，显示为系统消息（用户已接受）。结果写进 progress.md。
- 回执：对话记录里出现带同一 nonce 的 `SYSTEM_MESSAGE`（或用户消息）= 已送达；之后出现 `PLANNER_RESPONSE` = 正在回复；数据库状态回到 IDLE = 完成；120 秒没回执 = uncertain。
- 批注发回原会话、交接卡，按登记表的 `send` 能力走同一个 `sendText`。
- 图片：第一版不支持（`caps.images:false`，和 Claude 一样，按钮不出现）。Step 1 前的探测顺带看内部接口能不能带图片，能的话记进 progress.md，作为以后的增强。

- [ ] **Step 1：写失败的测试**（假 agentapi 可执行文件：记录参数和环境、可模拟失败；假 transcript 推进各个状态）：参数里没有 token、环境里的 token 只在子进程里；忙时拒发；四种回执状态；nonce 标记的消息在会话页显示成「你从 FolioPier 发的」。
- [ ] **Step 2–4：实现，跑通，`i18n-check`。**
- [ ] **Step 5：提交** `Send to Antigravity conversations from FolioPier: Ask Antigravity, comments, handoffs`

---

### Task 11：颜色、图标、设置、文档

**Files:**
- Modify：`static/ds.css`（`--fp-tool-antigravity` 浅色、深色各一，和现有两家同一明度带，过 AA）、`static/app.css`（`--ag-antigravity`、`.ag-antigravity`、`.article-agent-icon.ag-antigravity`）、`lib/views.mjs`（图标 SVG，单色、跟随 `currentColor`；不复制 Google 的商标图形，用一个中性的「上升箭头/轨道」图形）、`lib/locales/zh.mjs`、`INSTALL.md`、`README.md`、`README.zh-CN.md`、`docs/sessions.md`、`docs/sessions.zh-CN.md`（连接能力表加一列）、`docs/compatibility.md`、`AGENTS.md`（「Adding an agent」一条改成：在登记表加一行，补齐适配对象，跑守门测试）
- Test：`test/ui-round2.py`（筛选里有 Antigravity，颜色取自变量，两种主题过 AA）；`test/design-system.mjs`（新变量存在）

- [ ] **Step 1–4：写测试、实现、跑通、`i18n-check`。**
- [ ] **Step 5：提交** `Antigravity colour, icon and docs; how to add an agent`

---

### Task 12：整体验收（控制者主持）

- [ ] Codex 在最终快照上跑整套测试。
- [ ] Opus high 对整个分支做终审：重点检查五条、令牌不外泄、钩子空输出、Claude/Codex 不变、守门测试有效、隐私。
- [ ] 发合并审批单，附给用户的待办：

```todo
- [ ] 在 Antigravity 里让它问你一道选择题：App 里照常弹出，FolioPier 和手机上同时出现；在手机上答，App 里的题自动关掉
- [ ] 让它跑一条 Antigravity 会弹确认的命令：手机上能批准
- [ ] 在 FolioPier 文档页右栏给一个 Antigravity 对话发一句话，App 里能看到并回复
- [ ] 关掉 Antigravity 再让 FolioPier 发一道题：网页上写明「请在 Antigravity 里回答」，体检里有原因
```

---

## 不在本计划里

- **云端（FolioPier Cloud）手机底栏合成一格「会话」**：用户已定，放在云端改版的计划里做（`~/Documents/mydash-cloud-ui`），那边接 Antigravity 时直接用本计划的登记表。
- **WorkBuddy**：暂停中；本计划做完后，它就是登记表的第四行。
- **从网页给 Antigravity 发图片**：见 Task 10。

## 自查记录

- 规划里的七步都有任务：识别和接入（3、4）、会话（6）、提问和提醒（5、8）、发消息（10）、计划确认（9）、设置/颜色/中英文（8、11）、验收（12）；登记表（1、2）是用户 2026-12-12 新加的要求；内部接口（7、8）是同日的决定。
- 先探测再写的只有三处，都写明了确认不了时怎么退：拒绝命令的字段（Task 7）、计划确认（Task 9）、以用户身份发消息（Task 10）。
- 名字一致性：`agentCaps()`、`adapterFor()`、`conversations()`、`launchDir()`、`transcriptPath()`、`waitingSteps()`、`answerQuestion()`、`approve()`、`sendText()` 在定义它的任务和使用它的任务里写法一致。
