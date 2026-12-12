# FolioPier AI 第二轮改版实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 按第二轮设计说明，把工作台和公网分享阅读页换成 v2 设计。具体是：
- 浅色、几乎无框的 Mac 原生风格，只用系统字体；
- 去掉顶栏和「泊位」，项目栏每页都在、可以收起；
- 加 ⌘K 浮层；拆掉文档页自己的左栏；
- 项目页「全部 / 未读 / 已处理」原地切换；
- 会话栏默认连发布者；
- 修好「记录」页撑宽。

所有现有功能、接口和权限保持不变。

**做法：**
- 先改设计变量（`static/ds.css`），旧变量名暂时指到新值，让全站先整体换色。
- 再按「外壳 → 搜索 → 文档页 → 列表 → 项目页 → 需要你 → 手机 → 分享页」逐块替换模板。
- 最后删掉网络字体和旧样式，做全面验收。
- 新的交互都用服务端字符串模板加原生 JS，没有脚本时退化成普通链接。

**技术栈：**
- 服务端：Node `node:http`、服务端字符串模板（`lib/*.mjs`）；
- 前端：原生 JS 和 CSS（`static/`）；
- 测试：Python Playwright 界面测试（`test/ui-*.py`）、`node --test` 单元测试、`test/smoke.sh`。

**规范：**
- 本轮：`docs/design/round-2.md`。Task 1 从控制者的草稿目录（不在仓库里）复制过来，并按 Task 1 的要求去掉真实数据。它由用户 2026-12-11 的审批单 a7f7056 和 aed2a47 批准。
- 上一轮：`docs/design/unified-redesign.md`。本轮没提到的规则都照它，两份冲突时以本轮为准。
- 视觉参考：视觉稿目录（不在仓库里；含 `tokens.css`、`layout.css`、`shots/` 下 12 张图）。它含用户真实数据，**只看、不复制进仓库**；只有 `tokens.css` 和 `layout.css` 的样式规则可以照抄。
- 走查报告：不在仓库里。

**本计划最初基于 main 1a66045，Task 0 已核对到 c9b6c80**（Codex 合并了 4 个提交：引导设置、批注复核、直接回复 Codex 提问等；29 个文件）。核对结果见下面三节：核对记录、预检发现、基线。文中只写文件名和函数名，不写行号。

## Task 0 核对记录（c9b6c80）

**结论：** Task 0 Step 3 点名的 41 个函数和挂钩名在 c9b6c80 上全部还在，签名没变；`/api/berths`、`mydash.doc.left`、`latestFor(`、`docLeftPane(` 等要删的东西也都还在原处。新加的东西有两块和本计划有交集：首页的「完成设置」引导（`lib/onboarding.mjs`、`app.js`、`app.css`），和「批注复核」（`lib/comment-reviews.mjs`、`lib/comment-review-views.mjs`、`needs.mjs` 里新的 `comment-review` 类型）。其余改动（`agent-ask.mjs`、`codex-questions.mjs`、`prompt-form.js`、`diff.mjs`、`feedback.mjs`、`maintain.mjs`、`responses.mjs` 等）和本计划没有交集。新增的字符串里没有「泊位 / Berth」。

**改动清单（每条写了改在哪、为什么）。** 动过的任务共 12 个：Task 0、1、2、4、5、6、7、8、9、10、11、13。Task 3 和 12 没改，Task 14 没改。

1. **全局约束·完成条件：** 加一条「浏览器测试的运行环境见基线一节」，并写明基线除 tmux 老失败外全绿（Task 1 修好 `ui-redesign.py` 里那一条）。原因：本机的 `python` 是 anaconda 3.9 加 Playwright 1.58，它要的 Chromium 修订版没装，只有 `test/ui-redesign.py` 有备用路径，其余界面测试直接起不来。
2. **全局约束·快捷键：** 新增一条「`[`、`]`、J/K、`/` 在输入框和任何 `dialog[open]` 里都不响应」。原因：c9b6c80 新增的「完成设置」对话框（`dialog.onboarding-dialog`，由 `modal()` 打开）里有输入框和列表，按键会穿到后面的页面。这是一条新规则，不同意可以整条删（预检发现 #7）。
3. **全局约束·保留前端挂钩：** 补上 c9b6c80 新增的挂钩：`#finish-setup`、`[data-onboard-*]`、`window.mydashRefreshList`、`[data-comment-review]`、`[data-work-form=comment-review]`、`#review-quote`。原因：`ui-review.py` 新增的 5 个测试在用它们。
4. **Task 1：**
   - `RedesignBase` 要带上 `launch()` 和备用 Chromium 路径；`page()` 新增 `onboarding=False`，默认写入 `mydash.onboarding.dismissed`，把首页「完成设置」条收起来；新增工具方法 `comment_review(project, slug)`（Task 5、9、10、13 都用，造一条待复核的批注并在测试结束时确认掉）。
   - Step 2 顺手修好基线里唯一的界面测试失败 `test_home_leads_with_needs_band_then_arrivals`，并加 `test_onboarding_entry_is_dismissible` 守住 `mydash.onboarding.dismissed`。原因：首页新增了没有 `data-section` 的 `section.onboard-entry`，`main > section` 的顺序断言在 c9b6c80 上已经是红的；不修的话，Task 2–9 的「全部通过」门槛一开始就过不了。
5. **Task 2：**
   - 加「完成设置」的约束：`section.onboard-entry` 留在 `<main>` 里不进外壳；设置页「会话」分类顶上的 `/#finish-setup` 链接，以及 `#set-push`、`#terminal-sessions`、`#s-pcodex`、`?section=notifications` 这些锚点，在改设置页布局时必须继续有效。
   - 加「注释里的泊位也要清掉」。原因：`lib/sessionviews.mjs`、`lib/shell.mjs`、`lib/views.mjs`、`server.mjs`、`static/app.js`、`static/doc.css`、`static/shell.css`、`lib/locales/zh.mjs` 的注释里都有「泊位 / berth」，而 Task 2 的新测试 `no berth vocabulary` 会扫这些文件，只删代码和翻译键会失败。
   - `[` 键加「`dialog[open]` 时不响应」。
6. **Task 4：** 加 `/` 在 `dialog[open]` 里不响应的实现要求，和测试 `test_shortcuts_ignore_open_dialog`。原因：同第 2 条。
7. **Task 5：**
   - `⋯` 菜单多一项「批注复核」（有复核记录的文档才有），放在最前面，编号 0；加测试 `test_more_menu_has_comment_review_link_only_with_reviews`（用 Task 1 的 `comment_review()`）。原因：c9b6c80 的 `itemPage` 在 `#doc-more` 最前面新加了 `a.act` 指向 `/workflow/<项目>/comment-review?...`。
   - J/K 加「`dialog[open]` 时不响应」。
8. **Task 6：**
   - 明确批注复核**不**并进右栏的「批注」标签：复核在单独的工作流页，被复核的批注状态是 `resolved`，不在「批注 N」的计数里；入口只在 `⋯` 菜单。
   - Step 2 补一份旧测试清单：`ui-review.py` 有 17 个测试、`ui-redesign.py` 有 2 个测试直接用 `data-article-agent`、`data-article-mode`、`.article-modes`（约 30 处），其中有键盘漫游（方向键、Home）、图标可见、轮询暂停这类没有一一对应物的断言。原计划写的「点标签改成点 `[data-aside-tab=chat]`」不够。
9. **Task 7：**
   - Files 里 `server.mjs` 一条重写：`projectConversationContext` 有五处调用，四处传 `latest(meta)`（`itemPage`、`GET /api/article-sessions`、`POST /api/sessions/connect`、`POST /api/sessions/send`），要一起改成正在看的版本。原计划只写了 `itemPage` 一处，那样看旧版本（`?v=1`）时发布者会话在轮询结果里找不到，连接和发送会返回 409。加一条旧版本发送返回 200 的测试要求。
   - Step 2 补充：四个测「跟随当前会话」「按项目共享」这些被删行为的测试，要换成测新行为的测试，不能只改点击。
10. **Task 8：** `homePage` 的现有签名写成 `{ showArchived, view, kind }`，并保留函数开头新增的 `showSetup` / `firstUse`；写明 `onboard-entry` 在 `#fp-view` 之外，原地切换不会换掉它；`updateSetupEntry()` 和 `window.mydashRefreshList` 保留；「已处理」档不含批注复核（待裁定）。已核对：`refreshList()` 取的是 `location.href`，`replaceState` 以后刷新仍留在同一档，无需改。
11. **Task 9：** `lib/comment-review-views.mjs` 加进 Files（它调 `workflowPage()`，路由 `/workflow/<项目>/comment-review` 是 c9b6c80 新加的）；新增测试 `test_comment_review_page_wears_the_project_shell`；`test_workflow_urls_still_work` 加复核页。
12. **Task 10：**
    - `needsGroups` 要处理新的 `comment-review` 类型：暂按 `waiting` 写，**待控制者裁定**（预检发现 #5）；新增界面测试 `test_comment_review_is_listed_with_agents_waiting`。
    - `needsPage` 外层 `section[data-section=needs-all]` 的 `aria-label="Needs you"`（region 名）要保留，`/needs?kind=comment-review` 的类型筛选也要保留；`test_needs_page_groups` 加 region 断言。原因：`ui-review.py` 新增的两个批注复核测试用 `get_by_role('region', name='Needs you')` 找复核链接。
    - 两个新的 `<details>` 加 `id`（`fp-todos`、`fp-shelved`）。原因：`refreshList()` 靠 `details[id]` 保住展开状态，没有 id 的话每次原地勾选后刷新，折叠行会自己合上。
    - `test_home_leads_with_needs_band_then_arrivals` 的改写说明里保留 `.filter(Boolean)`，因为 `onboard-entry` 没有 `data-section` 且排在最前。
    - `test/needs.mjs` 的说明里补一句：`needsYouItems` 里的复核是直接 `readResponses()` 读盘，不走 `setResponsesSource`，内存数据造不出复核。
    - Step 2 补上：`ui-review.py` 的两个复核测试不用改但必须通过。
13. **Task 11：** 加 `test_phone_onboarding_entry_and_dialog_fit`，Interfaces 里补一条「完成设置」条和对话框在手机上套同一组字号和控件规则。原因：新对话框里有 `select` 和 `textarea`，手机上输入框不能小于 16px、页面不能横向溢出。
14. **Task 13：**
    - 删字号变量前先保住在用的：`--fp-t-14`、`--fp-t-17` 被新增的 `app.css`、`workflows.css` 在用；`.onboarding-dialog h2` 用的 `--fp-t-24` 不在规范字号表里，改成 `--fp-t-20` 后再删 24。
    - 新增测试 `test_rendered_text_meets_aa_in_dialogs_and_review_page`：首页打开「完成设置」对话框、批注复核页，两个主题、两个宽度都要过 AA。
    - 和视觉稿对照的 12 张图先收起「完成设置」条（视觉稿里没有它），另拍两张带它的图，只放进对照页，不和视觉稿比。
15. **Task 0：** 步骤打了勾，写明偏差：`npm test` 拆成三条各自单独跑；界面测试带垫片跑；`mydash publish` 发布计划留给控制者。

**没有改计划的地方（核对过，不用动）：** Task 3（会话标题和「运行中」依赖的 `lib/sessions.mjs`、`lib/shell.mjs` 在合并里没有改）；Task 12（分享页相关文件在合并里没有改）；`docs/design/round-2.md` 的内容。Task 10 里「只有 `answered.html` 会变、其余八个快照不变」仍然成立：`test/fixtures/prompt-page/` 有 9 个文件，`native-queued.html` 是合并里改过的，但已经按新文案提交，当前基线下 `test/needs.mjs` 是绿的。测试名：计划里新增的 71 个 Python 测试名和 13 个 mjs 测试名，彼此不重名，也和仓库现有的不重名。

## 预检发现

下面是跨任务的冲突，**设计上要拍板的我没有替控制者定**，只写了建议。「高」会让某个任务的完成条件过不了，「中」会返工，「低」是顺手能避开的。

| 任务 | 问题 | 建议 |
|---|---|---|
| #1 · 1（影响 2–9 的门槛） | 【高】基线上 `ui-redesign.py` 已有 1 个失败：`test_home_leads_with_needs_band_then_arrivals` 得到 `[None, 'needs', 'pinned']`，因为首页新增的 `section.onboard-entry` 没有 `data-section`。每个任务的完成条件都要求 `ui-redesign.py` 全过。 | Task 1 Step 2 里把那句 `map(s => s.dataset.section)` 后面加 `.filter(Boolean)`（已写进 Task 1）。若更想让引导条参与排序，可以给它加 `data-section="setup"`，那样 Task 10 的顺序断言要写成 `['setup','waiting','todos','pinned','arrivals']`。 |
| #2 · 6 → 7 | 【高】Task 6 删掉 Codex / Claude / 目录三个标签（`data-article-agent`、`data-article-mode`），新的会话选择器要到 Task 7 才有。但 `ui-review.py` 里 17 个测试、`ui-redesign.py` 里 2 个测试要点这些标签（含方向键 / Home 键盘漫游、图标可见、轮询暂停），Task 6 的完成条件过不了。原计划只说「点标签改成点 `[data-aside-tab=chat]`」，对「切换 Codex 和 Claude」的测试不成立。 | 二选一：① Task 6 先保留工具切换按钮（放在会话面板头部），Task 7 再换成选择器并删掉；② 把 6 和 7 并成一个任务。两种做法都要把 Task 6 / 7 Step 2 的测试清单算进工作量，键盘漫游那几条要重写、不能只改选择器。 |
| #3 · 7 | 【高】`server.mjs` 里 `projectConversationContext` 有五处调用，四处传 `latest(meta)`：`itemPage`、`GET /api/article-sessions`、`POST /api/sessions/connect`、`POST /api/sessions/send`。原 Task 7 只让 `itemPage` 改传「正在看的版本」时，`?v=1` 页面轮询会拿到最新版的会话列表，旧版本的发布者可能不在里面，被判成「找不到」，连接和发送也会 409。 | 四处统一用被查看的那一版（第五处 `handoffSessions` 已经是这样）。已写进 Task 7 Files；请审查者重点看。 |
| #4 · 5 vs 11 | 【中】手机顶栏 `phoneBar` 里的 `[data-tool=share]`、`[data-tool=more]`，和桌面文档工具栏里的同名按钮，如果是两份 DOM，页面上就有两个 `[data-tool=more]` 和重复的 `aria-controls="doc-more"`；Task 5 的 `p.locator('[data-tool=more]').click()` 会因为命中两个元素报 strict mode 错。Task 11 的写法两种都读得通。 | 控制者定：同一份 DOM 用 CSS 变形（推荐，菜单只有一份），还是两份。无论哪种，Task 5 的选择器都加 `.fp-doc-tools` 前缀最稳。 |
| #5 · 10（和 8） | 【中】`comment-review` 类型怎么归类，规范没写：算不算「Agent 在等你」、算不算图标栏角标、确认或退回以后算不算「已处理」。现在 `needsYouCount` 把它算进角标。 | 建议：待复核的算 `waiting`（它是 agent 发起、等你确认的），角标跟着算；已确认和已退回的不进「已处理」（规范第 6 节没列它）。Task 10 先按这个写，你改口径的话改 `needsGroups` 一处和 Task 8 的 `doneEntries` 一处。 |
| #6 · 2 / 13 | 【中】Task 2 的 `i.fp-update-dot`（设置项上的更新小圆点）颜色没定。全局约束里橙色只有三处加两个例外，更新点不在其中；Task 13 的 `test_orange_only_marks_unread_needs_and_primary` 白名单里也没有它。 | 建议用中性色（`--fp-ink-2`）；要用橙色的话，把它加进全局约束的例外和白名单。 |
| #7 · 2、4、5 | 【中】⌘K 在「完成设置」这类模态对话框打开时怎么办，规范只说「在任何页面都能开关」。本轮只定了 `[`、`]`、J/K、`/` 在对话框里不响应（全局约束）。 | 建议 ⌘K 在别的模态对话框打开时也不响应，免得叠两层模态；你要它照样能开就删掉这句。 |
| #8 · 4 → 8 | 【低】Task 4 的「跳转到」里有「<项目> 的已处理 → `?view=done`」，这个参数到 Task 8 才有；中间几个任务里点进去只是整页列表。 | Task 4 的测试不要去点它；或者把这一项挪到 Task 8 再加。 |
| #9 · 6 | 【低】「会话功能关着且没存过状态时右栏默认关着」需要首屏就对，否则一闪。`HEAD_JS` 现在只认 `mydash.doc.rail === 'closed'`，没存值时右栏是开的；Task 5 本来就要改 `HEAD_JS`。 | Task 6 实现时：会话功能关着时，由服务端在 `<html>` 上直接写 `doc-rail-closed`，除非存的是 `open`（`HEAD_JS` 要多认一个 `'open'` 值把这个 class 摘掉）。Task 5 反正要改 `HEAD_JS`，可以在 Task 5 里一并改，`PAGE_CSP` 里的哈希是启动时按 `HEAD_JS` 现算的，不用手改。 |
| #10 · 6 / 7 | 【低】`static/app.js` 里的「新功能介绍」对话框（`showSessionIntro`）画了一排假标签「目录 / Codex / Claude Code」（`.feature-tabs`），Task 6 之后这排标签不存在了。 | Task 6 顺手改成「会话 \| 批注」；`ui-redesign.py` 的 `page()` 已经写了 `agent-conversations.v1=seen`，测试里看不到它，所以只能靠截图或手工发现。 |
| #11 · 12 | 【中】Task 12 的完成条件要求 `python test/ui-sharing.py` 通过，而基线上它的 `test_real_owner_create_public_unlock_private_feedback_pdf_and_revoke` 在这台机器上就过不去（PDF 打不出来）。Task 12 恰好改了分享 PDF 里内嵌的字体，这是最需要这条测试的任务。 | 控制者定：在能出 PDF 的环境（例如先关掉日常 Chrome，或换一台机器）里单独跑一次这一条，作为 Task 12 的验收；其余 `ui-sharing.py` 用例照常要求通过。 |
| #12 · 12 | 【低】`test/ui-sharing.py` 和 `test/share-rendering.mjs` 里「分享页没有工作台外壳」的断言只列了旧类名（`.fp-berths`、`.fp-band` 等），删掉泊位以后它们就失去意义。 | 把 `fp-running`、`fp-phonebar`、`fp-doc-tools`、`cmdk` 加进两处的列表。 |

## 基线（c9b6c80）

工作树 `~/Documents/mydash-round2`，分支 `redesign/round-2`，干净。每项单独跑，没有并行。

| 检查 | 结果 |
|---|---|
| `bash test/smoke-parallel.sh` | 通过。三份合计：通过 570，失败 0（475 + 34 + 61）；用时约 1 分 47 秒 |
| `node test/i18n-check.mjs` | 通过。1819 个键，0 缺失，0 未用 |
| `node --test`（`npm test` 里 `&&` 前面的 32 个文件，含 AGENTS.md 列的 `lan-access`、`review-regressions`、`update-release`、`boot-setup`、`design-system`、`needs`） | 283 个测试，282 通过，**1 个失败**：`test/sessions.mjs` 的「a private tmux fixture receives literal bracketed paste once and never executes its content」（409，tmux 终端校验），就是已知的老失败 |
| `test/ui-review.py` | 108 个测试，全部通过（约 5 分 50 秒） |
| `test/ui-workflows.py` | 8 个测试，全部通过 |
| `test/ui-sharing.py` | 6 个测试，5 个通过，**1 个不过**：`test_real_owner_create_public_unlock_private_feedback_pdf_and_revoke`。第一次整份跑，它卡在 PDF 那一步 13 分钟没有结果，我手动结束了；单独再跑一次，是 `Timeout 30000ms exceeded while waiting for event "response"`（等 `/pdf?` 响应，`test/ui-sharing.py` 第 92 行）。这个用例用本机的 `/Applications/Google Chrome.app` 打 PDF，而这台机器上用户的日常 Chrome 正开着，判断是环境问题，不是 c9b6c80 引入的；没有拿到「绿」的对照，后面任务只对**新出现**的别的失败负责，这一条另行对待（Task 12 改到分享 PDF 时必须在能出 PDF 的环境里跑一次） |
| `test/share-owner-ui.py` | 15 个测试，全部通过（约 25 秒） |
| `test/ui-redesign.py` | 73 个测试，**1 个失败**：`test_home_leads_with_needs_band_then_arrivals`（`[None, 'needs', 'pinned']` 不等于 `['needs', 'pinned', 'arrivals']`），原因见预检发现第一行 |

**怎么跑的（给后面的实现者）：**
- `python` 和 `python3` 在这台机器上不是同一个。能 `import playwright` 的是 `~/opt/anaconda3/bin/python3`（Python 3.9，Playwright 1.58.0）。`requirements-ui.txt` 写的是 1.60.0，没装。
- Playwright 1.58 要的 `chromium_headless_shell-1208` 没装；已装的是 1248。`ui-redesign.py` 有备用路径，其余测试文件没有。`FOLIOPIER_TEST_CHROME` 这个环境变量在仓库里没有任何地方读它，`chromium_headless_shell-1255` 也不存在。
- 我用的办法（不改仓库、不改 `~/Library`）：在 scratchpad 里放一个 `sitecustomize.py`，把 `BrowserType.launch` 的 `executable_path` 默认指向 1248，然后 `PYTHONPATH=<目录> ~/opt/anaconda3/bin/python3 test/ui-review.py`。垫片文件放在控制者的草稿目录里（不在仓库里）。Task 1 搬 `launch()` 时，可以顺手让 `ui-review.py` 那一处也走同样的备用路径（一行改动），这样不用垫片；不做也行，实现者自己带垫片跑。
- `ui-workflows.py`、`ui-sharing.py`、`share-owner-ui.py` 都是借 `ui-review.py` 的 `setUpClass` 起浏览器，所以整个界面测试里只有 `ui-review.py` 那一处 `chromium.launch` 没有备用路径。在 Python 3.9 上这些测试没有遇到语法或版本问题。

## 全局约束

- **分支和工作树**
  - 分支 `redesign/round-2`，从 Codex 合并以后的本地 `main` 开出，工作树放在 `~/Documents/mydash-round2`。
  - 只在本地提交，**不推送**。合进 main 必须等用户在审批单上点头（Task 14）。
- **不碰 `~/Documents/mydash` 的工作树**：对它只能执行 `git -C ~/Documents/mydash log|show|diff|grep|worktree add`。
- **不发版**：不改 `package.json` / `package-lock.json` 的版本号，不写 `CHANGELOG.md` 的新版本一节。
- **界面文字**：一律走 `t()`（服务端）或 `T()`（浏览器）。中文写进 `lib/locales/zh.mjs`，`node test/i18n-check.mjs` 必须 0 缺失。
- **CSP**：新增内联 `<script>` 时，把它的哈希加进 `lib/views.mjs` 的 `PAGE_CSP`。新脚本一律放成 `/static/*.js` 外部文件。分享页继续用现有的 nonce CSP。
- **深色模式**：只挂在 `:root[data-theme="dark"]` 上，CSS 里不出现 `prefers-color-scheme`。
- **写接口**：保持 `X-Mydash: 1`、JSON、同源 `Origin` 三项检查。新增的写接口（Task 9 的整项目归档）照这个做法。
- **依赖**：不新增运行时依赖。
- **颜色、字号、间距**：只用 `static/ds.css` 里的 `--fp-*` 变量，页面样式里不写十六进制颜色。
- **品牌橙只出现在三处**：
  - 未读圆点；
  - 「需要你 / Agent 在等你」的数字；
  - 主按钮。

  另外两处例外：「等你确认」的状态点，以及键盘焦点环。选中态用灰（`--fp-sel`）。已答的单子不用橙。数字写成文字时用 `--fp-signal-ink`；`--fp-signal` 只画点和块，不当文字色。
- **字体**：全站只用两组系统字体栈，原样照抄：
  - 界面和正文：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`；
  - 代码：`ui-monospace, "SF Mono", Menlo, monospace`。
- **字重和数字**：字重只用 400、500、600；时间和数字用 `font-variant-numeric: tabular-nums`。
- **电脑字号**：
  - 12：元信息；
  - 13：项目栏、标签、按钮；
  - 14：列表标题；
  - 17：阅读正文，行高 1.85，阅读栏最宽 680px；
  - 20：文档二级标题；
  - 22：页面标题；
  - 26：文档标题。
- **手机字号**：12.5 / 13.5 / 16 / 23–26，阅读正文 16–17px，输入框不小于 16px。
  - 控件**画成** 34px 高，**点按区域**仍不小于 40px（用透明内边距或 `::after` 扩大）。这样现有的 40px 触控测试不用删。
- **形状和阴影**：圆角是控件 6、浮层 10、手机底部弹层 14。阴影只给浮层（⌘K、菜单、弹出列表、版本列表），列表行之间只有细分隔线。
- **动效**：唯一常驻的动效是「在忙」圆点的呼吸，`prefers-reduced-motion` 时关掉。其余只在状态变化时有，150–250ms，ease-out。
- **隐私**：仓库是公开的。
  - 测试、截图、文档、提交说明里只用合成数据（`alpha`、`beta`、`test`、`foliopier-personal-cloud-pilot` 这类）。
  - 不要从视觉稿或走查报告里抄标题、项目名、会话标题或计数。
- **快捷键**：`[`、`]`、J/K、`/` 在 `input`、`textarea`、`select`、`contenteditable` 里，以及任何 `dialog[open]` 里（例如首次设置的「完成设置」对话框、新功能介绍）都不响应。⌘K 的规则见规范 4.1，不受这条影响。
- **保留前端挂钩**：
  - 现有 JS 和测试依赖的 id、`data-*`、表单字段名，除非本计划明确说删，否则不能删。c9b6c80 新增的也算：`#finish-setup`、`[data-onboard-*]`、`window.mydashRefreshList`、`[data-comment-review]`、`[data-work-form=comment-review]`、`#review-quote`。
  - 删掉一个功能时，它的测试在同一个任务里**换成**测新行为的测试。每个任务的 Step 里写明换掉哪几个，不能悄悄删断言。
- **每个任务的完成条件**：
  1. 本任务新写的测试通过，下面这些也都通过：
     - `node --test test/design-system.mjs test/needs.mjs`
     - `bash test/smoke-parallel.sh`
     - `node test/i18n-check.mjs`
     - `python test/ui-redesign.py`
     - `python test/ui-round2.py`
     - 本任务改到的页面还有自己的测试文件，例如 `ui-review.py`、`ui-workflows.py`、`ui-sharing.py`、`share-owner-ui.py`，也要通过。
     - 浏览器测试在这台机器上怎么跑，见上面「基线」一节（`python` 要用装了 Playwright 的那个，并带上 Chromium 垫片）。基线上有两个已知的老失败可以不管：`test/sessions.mjs` 的 tmux 用例，和 `test/ui-sharing.py` 的 `test_real_owner_create_public_unlock_private_feedback_pdf_and_revoke`（本机出不了 PDF，见基线）；另外 `ui-redesign.py` 里有一条是红的，Task 1 会修好。除此之外全绿。
  2. 运行 `python test/design-shots.py --out <scratchpad>/shots-task-N`，生成 1440×900 和 390×844、浅色和深色四组截图。实现者自己看过截图：没有溢出、截断、对不齐，也没有看不清的字。
  3. 提交。提交说明用英文，末尾按会话要求加署名行。
- **里程碑**：Task 2、7、10、13 完成时，把截图发给用户看。
  - 命令：`mydash publish <截图目录> --title "第二轮改版进度" --slug redesign-round2-progress --note "<这次改了什么>"`。
  - 不传 `--project`，每次用同一个 slug。

## 模型分配

- 实现：一律用 Sonnet。
  - 用 high effort 的任务：2、3、4、5、6、7、8、10、11、12；
  - 其余（1、9、13）用默认 effort。
- 审查：每个任务做完后派一个新的审查。
  - Opus high：Task 2、6、7、8、10、12、14，这几个风险高；
  - Sonnet high：其余任务。
- 控制者：Task 0 和 Task 14 由控制者自己做。

## 重点检查（实际使用中最可能出问题的情况）

1. **找不到发布者会话的几种情况**：
   - 远程发布的（`ver.remote`）；
   - 在终端里手动发的（没有 `ver.session`）；
   - 发布它的会话已经结束；
   - 看的是旧版本（`?v=1` 的发布者和最新版不同）；
   - 局域网设备。

   这几种情况都不能自动连到别的会话。要写「找不到发布这篇的会话。」，旧版本则连它自己那一版的发布者。
   → Task 7 `test_publisher_missing_cases`。
2. **快捷键在输入框里不能触发**：`[`、`]`、J/K、`/` 在会话输入框 `#article-message`、审批单文本框、⌘K 输入框里一律不起作用；⌘K 在哪里都能开关浮层。
   → Task 5 `test_shortcuts_ignore_text_fields`、Task 4 `test_slash_does_not_open_in_text_fields`。
3. **1024–1199 宽，项目栏展开、右栏打开**：正文不足 600px 时右栏变成抽屉，页面不横向滚动；项目栏收起后，悬停「项目」浮出列表。
   → Task 6 `test_narrow_desktop_doc_has_no_overflow`、Task 2 `test_rail_projects_toggles_and_peeks_when_collapsed`。
4. **没有脚本、返回键、刷新**：
   - 三档开关和「已处理」的类型筛选是普通链接；
   - 搜索入口去 `/search`；
   - 原地切换以后，点进文档再按返回，回到同一档；
   - 刷新以后还是同一档。

   → Task 8 `test_view_switch_works_without_script`、`test_view_survives_reload_and_back`；Task 4 `test_search_page_without_script`。
5. **量大和长名字**：
   - 12 个在跑的会话，「运行中」只列 5 个，并带「全部 M ›」；
   - 长会话标题和长项目名在 240px 的项目栏里截断，悬停看全名，不撑宽；
   - 390 宽的列表和「已处理」不横向滚动。

   → Task 3 `test_running_group_is_ordered_by_start_and_caps_at_five`、Task 8 `test_done_view_has_no_horizontal_scroll`。

## 用户四点和两个高危问题对应的回归测试

| 问题 | 测试（文件 · 名字） | 所在任务 |
|---|---|---|
| 风格和字体都不好 | `test/ui-round2.py` · `test_every_page_uses_the_system_font_stack`；`test_no_webfont_is_requested`；`test/design-system.mjs` · `font stacks match the spec verbatim` | 1、12 |
| 顶栏多余，看不懂「泊位」 | `test/ui-round2.py` · `test_no_top_band_or_berth_words`；`test/design-system.mjs` · `no berth vocabulary outside docs and tests` | 2 |
| 进了文档就看不到别的项目，想要能收起的项目栏 | `test/ui-round2.py` · `test_doc_page_keeps_project_column_and_collapse_is_shared` | 2（Task 5 加工具栏按钮的断言） |
| 项目页标签整页跳走 | `test/ui-round2.py` · `test_project_view_switch_is_in_place` | 8 |
| 高危：会话栏默认连到项目里最新的会话 | `test/ui-round2.py` · `test_doc_rail_defaults_to_publisher_session` | 7 |
| 高危：「记录」页把页面撑宽 | `test/ui-round2.py` · `test_done_view_has_no_horizontal_scroll` | 8 |

## 和建议顺序的不同（以及原因）

- **会话标题提前到 Task 3，和「运行中」一起做。** 「运行中」每行第一行就是会话标题，占位标题要换成最新回复的第一句，所以两件事共用 `lib/sessions.mjs` 的同一处改动。
- **第二批的小项分进各自的代码所在的任务，不单独做一个任务：**
  - 版本对比默认打开有改动的文件，和版本浮层同在 `itemPage` 和 `server.mjs` 的对比链接里，所以放 Task 6；
  - 会话栏报错改写，和默认连发布者同在 `article-sessions.js`，放 Task 7；
  - 上一篇 / 下一篇，在文档工具栏里，放 Task 5；
  - 已答的样式，属于「需要你」那批单子答完以后的样子，放 Task 10。
- **文档页拆成三个任务**（5 工具栏和布局、6 浮层和右栏、7 会话默认）。`itemPage` 加 `article-sessions.js` 一次改完，一个 Sonnet 做不完，也不好审。
- **首页也用 `?view=` 原地切换**（Task 8）。规范说首页和项目页「同一套用法」，首页的「已处理」也要数据，所以两页共用 `lib/listview.mjs`。原来按设备记在 `mydash.show` 里的「全部 / 未读」随之删掉。
- **分享阅读页和删网络字体合成一个任务**（Task 12）。删字体必须同时改分享服务器的静态白名单、分享页的字体预加载和分享 PDF 里嵌的字体。分开做会让中间那个提交的分享页坏掉。
- **项目页的五个标签留到 Task 9 才删。** Task 8 只把「记录」标签改指 `?view=done`，免得 Task 8 和 Task 9 之间决策、交付包、模板没有入口（`test/ui-workflows.py` 还要点它们）。

---

## 文件结构

| 文件 | 职责 | 任务 |
|---|---|---|
| `docs/design/round-2.md`（新） | 本轮规范，去掉真实数据后的副本 | 1 |
| `docs/superpowers/plans/2026-12-11-foliopier-round-2.md`（新） | 本计划 | 1 |
| `static/ds.css` | v2 设计变量（浅色和深色）、系统字体栈、`.fp-*` 基础组件、项目色 `.fp-pc-*` | 1、12、13 |
| `lib/projcolor.mjs`（新） | 项目色：`projectColorIndex()`、`projectChip()` | 1 |
| `lib/brand.mjs` | 浏览器外框颜色（`theme-color`、清单底色）换成新值 | 1 |
| `lib/shell.mjs` | 图标栏、手机顶栏 `phoneBar()`、手机底部标签栏、「运行中」组 | 2、3、11 |
| `lib/views.mjs` | `layout()` 去顶栏；`projectColumn()` 新结构；`settingsPage()` 加语言和外观；`itemPage()`；`homePage()`、`projectPage()`、`promptPage()`、`approvalForm()`；新增 `cmdkDialog()`、`searchPage()`、`docNeighbors()`、`monthDay()` | 2–10 |
| `lib/sessions.mjs` | `publicRecord()` 的标题回退和 `startedAt`；`firstSentence()` | 3 |
| `lib/sessionviews.mjs` | 会话页大标题用会话标题；`sessionOrder()` 改名 | 2、3 |
| `static/cmdk.js`、`static/cmdk.css`（新） | ⌘K 浮层 | 4 |
| `lib/articleviews.mjs` | 删掉 `docLeftPane()`；新增 `fileTabs()`、`versionChanges()`、`firstChangedFile()`、`versionPopover()`；右栏标签「会话 \| 批注」 | 5、6、7、11 |
| `static/doc-tools.js`（新） | 文档页：J/K 换篇，版本、目录、文件浮层的开合 | 5、6 |
| `static/article-sessions.js` | 右栏开合（有没有会话功能都接管）；默认连发布者；不分工具的会话选择器；报错改写；文档引用 | 6、7 |
| `static/doc.css` | 文档页布局、工具栏、浮层、页边目录、手机文档页 | 5、6、11 |
| `lib/listview.mjs`（新） | `parseView()`、`viewCounts()`、`doneEntries()`、`viewSwitch()`、`doneList()` | 8 |
| `static/listview.js`（新） | 原地切换：fetch、换列表、`history.replaceState` | 8 |
| `lib/arrivals.mjs` | 到达时刻表的行样式和日分组份数；「Agent 在等你」卡片、「你的待办」折叠行；`/needs` 分组；删掉 `projectTabs()` | 8、9、10 |
| `lib/needs.mjs` | `needsGroups()`、`waitingCount()`、`SHELVE_DAYS` | 10 |
| `lib/workflow-views.mjs`、`lib/decision-views.mjs`、`lib/template-views.mjs`、`lib/handoff-views.mjs`、`lib/version-review-views.mjs` | 套上项目外壳；交付包页先列表、后「新建」 | 9 |
| `lib/share-public-views.mjs`、`static/share-public.css`、`lib/share-server.mjs` | 分享阅读页换新变量和系统字体，删字体白名单和 PDF 内嵌字体 | 12 |
| `static/fonts/`（删） | 整个目录删掉，包括许可证文件 | 12 |
| `static/shell.css`、`static/arrivals.css`、`static/pages.css`、`static/triage.css`、`static/workflows.css`、`static/app.css` | 各页样式；Task 13 删死样式 | 2–13 |
| `static/app.js` | 收起和浮出项目栏；`[` 键；「运行中」刷新；删顶栏、泊位、`#q` 相关代码 | 2、3、4、8、10 |
| `server.mjs` | `/api/running`（替换 `/api/berths`）、`/search`、`?tab=records` 重定向、`?view=`、`?diff=` 默认文件、整项目归档、交付包 `?new=1` | 2–9 |
| `lib/locales/zh.mjs` | 新文字的中文；删掉泊位一组 | 每个任务 |
| `test/redesign_fixture.py`（新） | 从 `test/ui-redesign.py` 抽出来的临时安装底座 `RedesignBase` | 1 |
| `test/ui-round2.py`（新） | 本轮的界面测试 `Round2UI(RedesignBase)` | 1–13 |
| `test/listview.mjs`（新） | 计数口径和「已处理」条目的单元测试 | 8 |
| `test/design-system.mjs`、`test/needs.mjs`、`test/sessions.mjs`、`test/share-*.mjs`、`test/smoke.sh`、`test/design-shots.py` | 跟着改 | 各任务 |
| `.github/workflows/test.yml` | 在 `python test/ui-redesign.py` 后加 `python test/ui-round2.py` | 1 |
| `AGENTS.md` | 规范指针、`static/` 一行、手机字号一行 | 1、12、13 |

---

### Task 0：rebase 核对（控制者做，不写代码）

**状态：已完成（由一个子代理代做，结果在文件开头的三节：核对记录、预检发现、基线）。** Step 1 的结果：`codex/direct-question-replies` 和 `codex/sharing-browser-setup` 都在 `branch --merged main` 里，1a66045 之后 main 上有 4 个提交（ff45f16、e79c453、4809b83、c9b6c80）。偏差：Step 4 里「发给用户」留给控制者；Step 5 的工作树已由控制者开好；`npm test` 拆成三条（`node --test`、`smoke-parallel.sh`、`i18n-check.mjs`）各自单独跑，界面测试带垫片跑，都不并行。下面的原文保留，当作清单。

**目的：** 本计划基于 main 1a66045 写成。Codex 会把 `codex/sharing-browser-setup` 和 `codex/direct-question-replies` 合进 main，这两个分支改过 `lib/views.mjs`、`static/app.js`、`lib/share-public-views.mjs` 等文件。开工前要核对计划里点名的函数和挂钩还在不在、签名有没有变。

- [x] **Step 1：确认 Codex 已经合并完**

```bash
git -C ~/Documents/mydash log --oneline main -15
git -C ~/Documents/mydash branch --merged main | grep -E 'codex/(sharing-browser-setup|direct-question-replies)'
```

预期：两个分支都在 `--merged` 列表里。不在的话停下，告诉用户还在等 Codex。

- [x] **Step 2：列出合并改了本计划点名的哪些文件**

```bash
git -C ~/Documents/mydash diff --stat 1a66045 main -- lib/views.mjs lib/shell.mjs lib/arrivals.mjs lib/needs.mjs lib/articleviews.mjs lib/sessions.mjs lib/sessionviews.mjs lib/share-public-views.mjs lib/share-server.mjs lib/workflow-views.mjs lib/decision-views.mjs lib/handoff-views.mjs lib/template-views.mjs lib/version-review-views.mjs server.mjs static/app.js static/article-sessions.js static/ds.css static/shell.css static/doc.css static/arrivals.css static/pages.css static/reading.css static/share-public.css test/ui-redesign.py test/ui-review.py test/smoke.sh test/needs.mjs test/design-system.mjs
```

- [x] **Step 3：逐个核对挂钩**

对下面每个名字执行 `git -C ~/Documents/mydash grep -n "<名字>" main -- lib static server.mjs`，确认它还在，签名和本计划写的一致：

`layout(`、`projectColumn(`、`sidebar(`、`topBand(`、`berthStrip(`、`berthOrder(`、`berthsFragment`、`iconRail(`、`tabBar(`、`homePage(`、`projectPage(`、`projectTabs(`、`recordsSection(`、`promptRecords(`、`needsBand(`、`needsPage(`、`needsYouItems(`、`needsYouCount(`、`itemPage(`、`docLeftPane(`、`contentsTabs(`、`docBar(`、`docSheets(`、`articleSidebar(`、`fileNavigation(`、`promptPage(`、`approvalForm(`、`settingsPage(`、`workflowPage(`、`packageOwnerPage(`、`publicRecord`、`projectConversationContext(`、`articleSessions(`、`shareReaderPage`、`sharePdfHtml(`、`setCollapsed(`、`latestFor(`、`choose(`、`mydash.doc.left`、`/api/berths`、`/api/search`。

- [x] **Step 4：改计划**（发布给用户那一条未做，留给控制者）

- 名字或签名变了的，直接在本计划里改成新的。
- 合并新加的页面、挂钩、测试和本计划冲突的（例如新加了一个依赖顶栏的测试），写进对应任务的 Step 里。
- 在计划末尾加一节「Task 0 记录」，写清：合并后的 main 提交号，改了计划的哪几处，以及为什么。
- 把改过的计划发给用户：`mydash publish <计划> --title "第二轮改版实施计划" --slug redesign-round2-plan --note "Task 0 核对后的版本"`。

- [x] **Step 5：开工作树，跑基线**

```bash
git -C ~/Documents/mydash worktree add ~/Documents/mydash-round2 -b redesign/round-2 main
cd ~/Documents/mydash-round2 && npm ci
npm test
python test/ui-redesign.py && python test/ui-review.py && python test/ui-workflows.py && python test/ui-sharing.py && python test/share-owner-ui.py
```

预期：全部通过。如果有测试在新 main 上本来就失败，记进「Task 0 记录」，作为基线。后面任务只对新出现的失败负责。

---

### Task 1：规范进仓库、测试底座、设计变量 v2

**模型：** 实现 Sonnet；审查 Sonnet high。

**Files:**
- Create: `docs/design/round-2.md`, `docs/superpowers/plans/2026-12-11-foliopier-round-2.md`, `lib/projcolor.mjs`, `test/redesign_fixture.py`, `test/ui-round2.py`
- Modify:
  - 样式：`static/ds.css`，以及 `static/*.css` 里所有 `font-weight` 为 700 或 `bold` 的地方，和所有 `--fp-signal-tint` 的用处；
  - 代码：`lib/brand.mjs`、`lib/views.mjs` 里 `THEME_JS` 的深色 `theme-color`；
  - 测试：`test/design-system.mjs`、`test/ui-redesign.py`（改成继承底座）；
  - 其他：`.github/workflows/test.yml`、`AGENTS.md`（Conventions 里的规范指针）。

**Interfaces:**
- Produces（变量名，后面所有任务只用这些）：
  - 保留并换值：`--fp-ground`（内容底）、`--fp-paper`（等于 `var(--fp-ground)`）、`--fp-line`、`--fp-line-strong`、`--fp-hover`、`--fp-sel`、`--fp-ink`、`--fp-ink-2`、`--fp-ink-3`。
  - 品牌橙一组：
    - `--fp-signal`：点和角标底；
    - `--fp-signal-fill`：主按钮底；
    - `--fp-signal-fill-hover`；
    - `--fp-signal-ink`：橙色文字；
    - `--fp-on-signal`：白。
  - 状态色：
    - `--fp-amber`：在忙；
    - `--fp-busy-tint`、`--fp-busy-ink`：淡琥珀数字的底和字；
    - `--fp-idle`：空闲；
    - `--fp-green`：完成；
    - `--fp-green-ink`、`--fp-danger`、`--fp-annot` 不变。
  - 新增：
    - 外壳：`--fp-rail`、`--fp-rail-hover`、`--fp-rail-sel`、`--fp-side`；
    - 输入和分段开关：`--fp-field`、`--fp-field-line`、`--fp-track`、`--fp-thumb`、`--fp-thumb-shadow`；
    - 气泡和代码：`--fp-bubble`、`--fp-code-bg`；
    - 工具色：`--fp-tool-claude`、`--fp-tool-codex`；
    - 项目色：`--fp-p0`…`--fp-p7`；
    - 浮层：`--fp-shadow-pop`、`--fp-scrim`。

    取值一律照视觉稿 `tokens.css` 同名项（`--rail`→`--fp-rail`，`--hover-rail`→`--fp-rail-hover`，`--orange`→`--fp-signal`，`--primary`→`--fp-signal-fill`，`--orange-text`→`--fp-signal-ink`，`--busy-pill-bg/fg`→`--fp-busy-tint/ink`，依此类推）。
  - 字号：新增 `--fp-t-20`、`--fp-t-22`、`--fp-t-26`；手机用 `--fp-tm-meta: 12.5px`、`--fp-tm-ui: 13.5px`、`--fp-tm-body: 16px`、`--fp-tm-title: 24px`。阅读排版用 `--fp-read-size: 17px`、`--fp-read-lh: 1.85`、`--fp-read-w: 680px`。
  - 字体：
    - `--fp-font-ui` 是全局约束里那组界面字体栈；
    - `--fp-font-read: var(--fp-font-ui)`；
    - `--fp-font-code` 是代码字体栈。
  - **临时别名，Task 13 删除：**
    - `--fp-navy: var(--fp-rail)`、`--fp-on-navy: var(--fp-ink)`、`--fp-on-navy-2: var(--fp-ink-2)`；
    - `--fp-navy-2: var(--fp-rail-hover)`、`--fp-navy-3: var(--fp-rail-sel)`、`--fp-navy-line: var(--fp-line)`；
    - `--fp-ground-2: var(--fp-side)`、`--fp-raised: var(--fp-ground)`。
  - **删掉：** `--fp-signal-tint`。原来用它画选中态的地方一律改成 `--fp-sel`，规范 3.1 说「选中态用灰色块」。
- Produces（组件）：
  - `.fp-seg`：macOS 分段开关。轨道 `--fp-track`，选中格 `--fp-thumb` 加 `--fp-thumb-shadow`，没选中那几格的数字用 `--fp-ink-2`。
  - `.fp-badge`：实心 `--fp-signal-fill`，白字。
  - `.fp-dot--busy`：`--fp-amber`，呼吸动效 `@keyframes fp-breathe`，`prefers-reduced-motion: reduce` 时 `animation: none`。
  - `.fp-dot--signal`：`--fp-signal`。
  - `.fp-dot--idle`：`--fp-idle`。
  - `.fp-pc`：8×8、圆角 2px 的项目色块；`.fp-pc-0`…`.fp-pc-7` 分别设 `--fp-pc: var(--fp-pN)`。
  - `.fp-pop`：浮层，圆角 `--fp-r-pop`，阴影 `--fp-shadow-pop`。
- Produces（`lib/projcolor.mjs`）：
  - `projectColorIndex(name: string): number`，返回 0–7。算法是对 UTF-8 编码的 `'foliopier:' + name` 做 FNV-1a 32 位哈希，再 `% 8`。
  - `projectChip(name: string): string`，返回 `<i class="fp-pc fp-pc-N" aria-hidden="true"></i>`。
- Produces（`lib/brand.mjs`）：`THEME_COLOR = '#FFFFFF'`，新增 `THEME_COLOR_DARK = '#151516'`，`GROUND_COLOR = '#FFFFFF'`。`THEME_JS` 的深色分支改用 `THEME_COLOR_DARK`。
- Produces（`test/redesign_fixture.py`）：`class RedesignBase(unittest.TestCase)`。
  - 从 `test/ui-redesign.py` 的 `RedesignUI` 原样搬过来：`make_install`、`start_server`、`stop_install`、`setUpClass`（数据和现在一样）、`cleanup`、`cli`、`publish`、`publish_many`、`post`、`approval`、`add_prompt`、`prompt_status`、`needs_count`、`sessions`、`page`、`conversation_doc`，以及常量 `ROOT`、`LONG_PROJECT`、`LONG_TITLE`、`SEARCH_REPORT`。
  - `RedesignUI` 改成 `class RedesignUI(RedesignBase)`，只留它自己的测试和专用工具方法。
  - 新增或扩展的工具方法：
    - `session_fixture(ident, agent='claude', at='2026-11-03T12:00:00Z', state='idle', created=None, user='Why this design?', reply='A clear explanation.', project='test')`：
      - 转录文件每行带 `timestamp`，并用 `os.utime` 把它的修改时间设成 `at`；
      - 注册文件写 `state`、`at`、`createdAt`（`created` 或 `at`）；
      - `user=None` 时不写用户消息，用来测占位标题。
    - `publisher_doc(slug, session_id, project='test', text=None, remote=False)`：发布一篇文档，把 `meta.json` 最后一版的 `session` 和 `cwd` 改成指定会话和项目文件夹（`remote=True` 时写 `remote: true` 并删掉 `cwd`），返回路由。
    - `get(path, follow=True)`：返回 `(status, headers, text)`。`follow=False` 时不跟随 302。
    - `no_js_page(width, height)`：`java_script_enabled=False` 的页面。
    - `overflow_x(p)`：返回 `document.documentElement.scrollWidth - innerWidth`。
    - `comment_review(project, slug)`（Task 0 新增，Task 5、9、10 用）：造一条待复核的批注复核，返回 `{ 'review': <复核 id>, 'href': <复核页路径>, 'route': <文档路由> }`。做法：发布 v1（一段带引用文字的 Markdown）→ `POST /api/comment` 在 v1 上加一条批注 → 发布 v2 → `cli('feedback', 'request-review', f'{project}/{slug}', '--version', '2', <批注 id>, '--json')`。并注册 `addCleanup`：对 `POST /api/workflow/comment-review` 提交 `{project, slug, review, decision: 'confirmed'}`，让这条复核在测试结束时不再算「需要你」。用专用项目名（`zeta`），不要用 `test`、`alpha`，免得待复核条目改变别的测试里的计数。
    - `page()` 新增参数 `motion='reduce'` 和 `onboarding=False`：默认在 init script 里加一句 `localStorage.setItem('mydash.onboarding.dismissed','1')`，把 c9b6c80 新增的首页「完成设置」条（`section.onboard-entry#finish-setup`）收起来，免得它挤占首页布局、干扰各任务的位置断言和截图；要测它的测试传 `onboarding=True`。
    - `launch(pw)` 和 `FALLBACK_CHROMIUM`（备用的已装 Chromium 路径）一起搬进来；基线上 Playwright 要的 Chromium 版本没装，只有这条备用路径能起浏览器。
  - 常量 `DOC = '/p/alpha/search-report'`。

- [ ] **Step 1：复制规范和计划，去掉真实数据**

- 复制 `round-2.md` 到 `docs/design/round-2.md`，再做这些替换：
  - 把视觉稿里的示例文档标题、示例作答结论换成合成的通用说法（例如「发布计划 · v2 · 正在看」「你选了：方案 A」），不在这里引用原文；
  - 所有指向内网工作台的链接和本机临时目录的绝对路径，换成一句「视觉稿和走查报告不在仓库里」；
  - 所有真实的标题、作答内容和数量一律换成合成的说法或 `N`。
- 本计划复制到 `docs/superpowers/plans/2026-12-11-foliopier-round-2.md`。
- 在 `AGENTS.md` 的 Conventions 里，把规范指针改成：「Interface changes follow `docs/design/round-2.md`, then `docs/design/unified-redesign.md` for anything round 2 does not change」。
- 提交前检查：在暂存区 diff 里搜内网工作台链接和本机临时目录的绝对路径，必须没有输出。

- [ ] **Step 2：抽出测试底座**

建 `test/redesign_fixture.py`，按上面 Produces 搬代码；建 `test/ui-round2.py`，里面是 `class Round2UI(RedesignBase)` 和 `if __name__ == '__main__': unittest.main()`。

运行 `python test/ui-redesign.py`。预期：和改之前一样，搬代码不改变任何行为。

**基线上有 1 个已有的失败，本步一起修好（Task 0 发现，见预检发现第一行）：** `test_home_leads_with_needs_band_then_arrivals` 里 `[...document.querySelectorAll('main > section')].map(s => s.dataset.section)` 会把没有 `data-section` 的 `section.onboard-entry` 排在最前面，得到 `[None, 'needs', 'pinned']`。把这句改成 `.map(s => s.dataset.section).filter(Boolean)`，断言不变。Task 10 重写这条测试时沿用这个 `filter(Boolean)`。

再加一个小测试 `test_onboarding_entry_is_dismissible`（放进 `test/ui-round2.py`，用 `page(1440, 900, onboarding=True)`）：首页有 `#finish-setup` 且可见；点「Not now」后不可见；刷新后仍不可见。这条守住 `mydash.onboarding.dismissed` 这个存储键，免得后面的任务改首页时把它弄丢。

- [ ] **Step 3：写失败的测试**

`test/design-system.mjs`：

- 把 `ds.css exists and defines tokens` 的名字表换成本任务 Produces 的新名字表，包括 `rail`、`side`、`p0`…`p7`、`t-20`、`t-22`、`t-26`、`busy-tint`、`busy-ink`、`idle`。并断言 `--fp-signal-tint` 已经不存在。
- 改写 `text pairs meet WCAG AA in both themes` 的配对表。下面每一对在浅色和深色下都要 ≥4.5：
  - `--fp-ink`、`--fp-ink-2` 在 `--fp-ground`、`--fp-side`、`--fp-rail`、`--fp-hover`、`--fp-sel`、`--fp-track` 上；
  - `--fp-ink-3` 只在 `--fp-ground`、`--fp-side` 上（浅色 `#6E6E73` 在 `--fp-rail`、`--fp-hover`、`--fp-sel` 上只有 4.06–4.41，所以这几处一律用 `--fp-ink-2`，见 Step 5）；
  - `--fp-signal-ink` 在 `--fp-ground`、`--fp-side`、`--fp-sel` 上；
  - `--fp-on-signal` 在 `--fp-signal-fill` 上；
  - `--fp-busy-ink` 在 `--fp-busy-tint` 上；
  - `--fp-green-ink` 在 `--fp-ground` 上。

  删掉 `--fp-on-navy` / `--fp-navy` 那几对。
- 改写 `white on signal fill is readable`，浅色和深色都要测。

```js
test('font stacks match the spec verbatim', () => {
  assert.equal(val('light', '--fp-font-ui'), '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif');
  assert.equal(val('light', '--fp-font-code'), 'ui-monospace, "SF Mono", Menlo, monospace');
  assert.equal(val('light', '--fp-font-read'), val('light', '--fp-font-ui'));
});
test('only weights 400, 500 and 600', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    assert.doesNotMatch(read('static/' + f).replace(/\/\*[\s\S]*?\*\//g, ''), /font-weight:\s*(?:[1-37-9]00|bold|bolder|lighter)\b|font:\s*(?:[1-37-9]00|bold)\s/, f);
});
test('project colour is stable and spread over eight', async () => {
  const { projectColorIndex, projectChip } = await import('../lib/projcolor.mjs');
  assert.equal(projectColorIndex('alpha'), projectColorIndex('alpha'));
  assert.ok(new Set(['alpha', 'beta', 'test', 'gamma', 'delta', 'omega', 'kappa', 'sigma', 'zeta', 'eta'].map(projectColorIndex)).size >= 5);
  assert.match(projectChip('alpha'), /^<i class="fp-pc fp-pc-[0-7]" aria-hidden="true"><\/i>$/);
});
```

`test/ui-round2.py`：

```python
def test_every_page_uses_the_system_font_stack(self):
    for route in ('/', '/p/alpha', self.DOC, '/settings', '/sessions', '/needs'):
        p = self.page(1440, 900); p.goto(self.base + route)
        self.assertTrue(p.evaluate('getComputedStyle(document.body).fontFamily').startswith('-apple-system'), route)
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    self.assertTrue(p.locator('.prose p').first.evaluate('e => getComputedStyle(e).fontFamily').startswith('-apple-system'))
    self.assertTrue(p.locator('.prose code, .prose pre').first.evaluate('e => getComputedStyle(e).fontFamily').startswith('ui-monospace'))
```

`SEARCH_REPORT` 里没有代码的话，在 `RedesignBase.setUpClass` 里给它补一段行内代码。

- [ ] **Step 4：运行，确认失败**

```bash
node --test test/design-system.mjs   # 预期：新名字缺失、字体栈不符、字重有 700
python test/ui-round2.py             # 预期：字体以 "IBM Plex Sans" 开头
```

- [ ] **Step 5：实现**

- 按 Produces 改 `static/ds.css` 的浅色块、深色块和 `@media print` 块。print 块仍要把每个深色变量还原成浅色值，现有测试会查。
- 写 `lib/projcolor.mjs`，改 `lib/brand.mjs`。
- 把 `static/*.css` 里的 700 和 `bold` 改成 600，`--fp-signal-tint` 的用处改成 `--fp-sel`。
- 外壳、悬停、选中、轨道上原来用 `--fp-ink-3` 的文字改成 `--fp-ink-2`。用 `grep -n "ink-3" static/shell.css static/arrivals.css` 找出来逐个看。
- `.fp-seg`、`.fp-badge`、`.fp-dot--*`、`.fp-pc`、`.fp-pop` 按 Produces 写。
- `.fp-btn--primary` 用 `--fp-signal-fill` 和 `--fp-signal-fill-hover`。
- `@font-face` 和字体文件这一步先不动，Task 12 删。
- 在 `.github/workflows/test.yml` 的 `python test/ui-redesign.py` 后加 `python test/ui-round2.py`。

- [ ] **Step 6：跑测试，看截图**

按全局约束的完成条件跑完全部测试，再运行 `python test/design-shots.py --out <scratchpad>/shots-task-1`。

这时全站已经换成浅色和系统字体，外壳暂时是浅灰的图标栏加旧结构，这是预期的。重点看有没有文字看不清。

`test/ui-redesign.py` 里如果有断言写死了旧颜色或衬线字体（例如 `test_desktop_doc_has_three_panes_and_reading_measure` 里查 `Serif` 的那句），改成系统字体，别的断言保留。

- [ ] **Step 7：提交**

```bash
git add -A && git commit -m "Round 2: design tokens v2, system font stack, project colours and test base"
```

---

### Task 2：外壳——去掉顶栏和泊位，图标栏带字，项目栏每页都在、可以收起

**模型：** 实现 Sonnet high；审查 Opus high。

**Files:**
- Modify:
  - 服务端：
    - `lib/shell.mjs`：删 `topBand`、`berthStrip`；`berthOrder` 改名 `sessionOrder`；新增 `phoneBar`；
    - `lib/views.mjs`：`layout()`、`projectColumn()`、`sidebar()`、`settingsPage()`、`itemPage()` 的 `nav`；删 `berthsFragment`、`shellSessions` 里泊位那部分；
    - `lib/sessionviews.mjs`：`sessionRows` 改用 `sessionOrder`；
    - `server.mjs`：删 `/api/berths` 路由和 `berthsFragment` 的导入。
  - 前端：
    - `static/app.js`：删 `fitBerths`、`refreshBerths`；改 `setCollapsed`、`[` 键、`a[data-nav=projects]` 的点击，新增浮出；
    - `static/shell.css`：删 `.fp-band*`、`.fp-berth*`、`.side-expand`；写新外壳；
    - `static/doc.css`：删掉把 `#side` 和 `.side-expand` 藏起来的那条规则，以及 `.page-item .fp-band` 那几条；
    - `static/pages.css`：设置页的语言和外观；
    - `lib/locales/zh.mjs`。
  - 测试：
    - `test/ui-round2.py`、`test/ui-redesign.py`；
    - `test/ui-review.py`（`test_settings_categories_restore_history_and_keep_notification_drafts`）；
    - `test/smoke.sh`（「首页边栏高亮全部」「顶栏有外观按钮和三个选项」「这台设备的语言」「边栏有在其他设备上打开」「顶栏出现「更新」按钮，每个页面都有」「选了「什么都不做」：顶栏不显示更新按钮」「首页显示更新失败，顶栏不再转圈」）；
    - `test/design-system.mjs`。

**Interfaces:**
- Consumes：Task 1 的变量、`projectChip()`。
- Produces：
  - `iconRail({ current = '', needs = 0, busy = 0, sessionsOn = false, updateDot = false })`：
    - 从上到下是 logo、到达、需要你、（会话）、项目，底部只有设置；
    - 每一项是 `a.fp-rail-item[data-nav]`，图标下面是 `.fp-rail-label` 小字；
    - `updateDot` 为真时，设置项里多一个 `i.fp-update-dot`；
    - 会话项里预留 `b.fp-busy-n[data-busy-n]`，由 Task 3 填数。
  - `phoneBar({ back = null, title = '', trail = '' })`：
    - `back` 的形状是 `{ href, label }`；
    - 输出 `<header class="fp-phonebar">`，只在 <1024px 显示；
    - `back` 为空时左边是品牌，否则是 `a.fp-phonebar-back`，文字为「‹ label」；
    - `trail` 是右侧按钮的 HTML。
  - `sessionOrder(sessions)`：就是原来的 `berthOrder`，改了名字，行为不变。
  - `layout({ …, phone })`：新参数 `phone = { back, title, trail }`。不传时这样推：
    - 有 `crumbs` 时，`back` 指向 `crumbs[0]`，`title` 取最后一个 crumb；
    - 否则没有 `back`。
  - `projectColumn(current = '', { needs, running = '' } = {})`：`<aside id="side" class="side fp-col-project">` 里从上到下是：
    1. `a.side-search[href="/#q"][data-search-open]`：文字「搜索…」，后面跟 `<kbd>⌘K</kbd>`。href 在 Task 4 改成 `/search`。
    2. `<div class="side-running" data-running-slot>${running}</div>`：Task 3 填内容。
    3. `.side-group[data-group=pinned]`：标题「置顶」，没有置顶时 `hidden`。
    4. `.side-group[data-group=recent]`：标题「最近」。每行 `.side-row > a.side-proj`，里面是 `projectChip(name)`、`span.side-name`，以及只在有未读时才出现的 `b.side-unread`（只显示未读数）。行尾的置顶按钮保留。
    5. `.side-foot`：`a.side-arch[href="/?archived=1"]`（「已归档」），加 `button.side-collapse[data-side-toggle][aria-controls=side]`（「收起」加 `<kbd>[</kbd>`）。

    删掉的部分：`side-all`、排序开关、`#pf` 筛选框、设置齿轮、`reach-btn`（设置页的「访问」里已经有）、`.live` 小点。手机上关闭列表用的 `.side-close` 保留。
  - 设置页「通用」分类里，新增 `<section class="set-sec" id="appearance">`：
    - 语言：两个按钮 `button.lang-btn[data-lang=zh|en]`，当前语言那个带 `aria-pressed=true`；
    - 外观：三个按钮 `button[data-theme-set=auto|light|dark]`，用 `.fp-seg` 样式。

    `.settings-back`（「返回工作台」）删掉。
  - `body[data-nav]`：文档页一律是 `projects`。
  - 收起状态只用 `localStorage['mydash.side']` 和 `html.side-collapsed`。浮出时 `html` 上加 `side-peek`。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def test_no_top_band_or_berth_words(self):
    for lang in ('en', 'zh'):
        for route in ('/', '/p/alpha', self.DOC, '/sessions', '/settings', '/needs'):
            p = self.page(1440, 900, lang=lang); p.goto(self.base + route)
            self.assertEqual(p.locator('.fp-band, [class*=berth]').count(), 0, route)
            self.assertNotRegex(p.content(), r'泊位|Berths?\b', route)
    self.assertEqual(self.get('/api/berths')[0], 404)

def test_doc_page_keeps_project_column_and_collapse_is_shared(self):
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    side = p.locator('#side')
    self.assertTrue(side.is_visible())
    self.assertEqual(side.locator('.side-proj[aria-current=page] .side-name').inner_text(), 'alpha')
    p.keyboard.press('[')
    expect(side).to_be_hidden()
    p.reload(); expect(p.locator('#side')).to_be_hidden()
    p.goto(self.base + '/'); expect(p.locator('#side')).to_be_hidden()   # 首页和文档页共用一个状态
    p.keyboard.press('['); p.goto(self.base + self.DOC); expect(p.locator('#side')).to_be_visible()
    self.assertIsNone(p.evaluate("localStorage.getItem('mydash.doc.left')"))

def test_rail_marks_one_current_item(self):
    for route, nav in ((self.DOC, 'projects'), ('/p/test/approval-item', 'projects'), ('/', 'arrivals'), ('/settings', 'settings')):
        p = self.page(1440, 900); p.goto(self.base + route)
        self.assertEqual(p.locator('.fp-rail [aria-current=page]').evaluate_all('es => es.map(e => e.dataset.nav)'), [nav], route)
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-rail-foot a').evaluate_all('es => es.map(e => e.dataset.nav)'), ['settings'])
    self.assertEqual(p.locator('.fp-rail .lang-btn, .fp-rail .theme-btn').count(), 0)

def test_rail_projects_toggles_and_peeks_when_collapsed(self):
    p = self.page(1100, 800); p.goto(self.base + self.DOC); url = p.url
    p.locator('.fp-rail [data-nav=projects]').click()
    self.assertEqual(p.url, url); expect(p.locator('#side')).to_be_hidden()
    p.locator('.fp-rail [data-nav=projects]').hover()
    expect(p.locator('#side')).to_be_visible()
    self.assertTrue(p.evaluate("document.documentElement.classList.contains('side-peek')"))
    p.mouse.move(900, 400); expect(p.locator('#side')).to_be_hidden()
    self.assertLessEqual(self.overflow_x(p), 0)

def test_settings_and_archived_have_the_project_column(self):
    for route in ('/settings', '/?archived=1'):
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('#side')).to_be_visible()
    p = self.page(1440, 900); p.goto(self.base + '/settings')
    self.assertEqual(p.locator('#appearance [data-theme-set]').count(), 3)
    self.assertEqual(p.locator('#appearance .lang-btn').count(), 2)
    self.assertEqual(p.get_by_text('Back to workbench').count(), 0)

def test_shell_tops_line_up(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    mid = lambda s: (lambda b: b['y'] + b['height'] / 2)(p.locator(s).first.bounding_box())
    for s in ('.fp-rail-mark', '.side-search', 'main .page-title'):
        self.assertAlmostEqual(mid(s), 28, delta=3, msg=s)
```

再加到 `test/design-system.mjs`：

```js
test('no berth vocabulary outside docs and tests', () => {
  const hits = [];
  const walk = rel => { for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name);
    if (e.isDirectory()) { if (!['node_modules', 'fonts', 'vendor'].includes(e.name)) walk(p); }
    else if (/\.(mjs|js|css|md|json)$/.test(e.name) && /泊位|\bberths?\b/i.test(read(p))) hits.push(p);
  } };
  for (const d of ['lib', 'static', 'bin', 'skills', 'welcome']) walk(d);
  if (/泊位|\bberths?\b/i.test(read('server.mjs'))) hits.push('server.mjs');
  assert.deepEqual(hits, []);
});
```

- [ ] **Step 2：运行，确认失败**

运行 `python test/ui-round2.py -k "band or rail or collapse or settings_and or tops"` 和 `node --test test/design-system.mjs`。预期：找到 `.fp-band`、文档页 `#side` 被藏起来、出现泊位字样。

- [ ] **Step 3：服务端**

- `layout()`：
  - `.col` 里不再有 `topBand`，最上面是 `phoneBar(...)`，再往下是 `<main>`；
  - 图标栏用新的 `iconRail`，`updateDot` 取值 `updateStatus().running || (updateStatus().available && updateStatus().mode !== 'off')`；
  - 语言和外观按钮从图标栏底部移走；
  - `themeMenu()` 不再用的话删掉，app.js 里 `[data-theme-set]` 的处理照常可用。
- 首页的 `#q` 筛选框搬进 `listTools()` 的最前面（`label.list-filter > input#q`），id 不变。这是为了 Task 2–3 期间正文搜索的测试照常可用，Task 4 删掉它。
- `updateButton()`（`.upd-top`，`data-upd="open"`）挪到设置页「更新」分类的顶部，id 和 data 属性都不变。首页的 `updateBar()` 不动。
- `itemPage()` 的 `nav` 一律是 `'projects'`。`workflowPage()` 已经是了。`promptPage()` 仍然是 `'needs'`。
- 删掉 `berthsFragment`、`/api/berths`，以及 `lib/locales/zh.mjs` 里只有泊位条在用的那几个键：`'Berths'`、`'No agent sessions are running'`、`'All sessions'`、`'View only on this device'`。删每个键之前先用 `git grep -n "<键>" lib static server.mjs` 确认已经没有别的调用。
- `'Running agent sessions'` 留给 Task 3。
- **注释里的「泊位 / berth」也要清掉。** `test/design-system.mjs` 的 `no berth vocabulary` 会扫 `lib`、`static`、`bin`、`skills`、`welcome` 和 `server.mjs` 里的文字，包括注释。c9b6c80 上有这些文件带着：`lib/sessionviews.mjs`、`lib/shell.mjs`、`lib/views.mjs`、`server.mjs`、`static/app.js`、`static/doc.css`、`static/shell.css`、`lib/locales/zh.mjs`（第 757 行的分组注释）。改完用 `git grep -niE '泊位|berth' -- lib static server.mjs bin skills welcome` 确认没有输出。`test/` 和 `docs/` 里的不动。
- **c9b6c80 新增的「完成设置」要保住（Task 0 发现）：**
  - 首页的 `section.onboard-entry#finish-setup` 是 `<main>` 里的内容，不进外壳；外壳的改动不要动它，也不要让 `layout()` 因为它改结构。点击打开的 `dialog.onboarding-dialog` 由 `app.js` 的 `modal()` 创建，不属于 `cmdkDialog()`，两者互不依赖。
  - 设置页「会话」分类顶上有 `a.fp-btn[href="/#finish-setup"]`（只在本机显示），设置页里还有指向 `/settings?section=notifications#set-push`、`/settings#terminal-sessions`、`/settings#s-pcodex` 的链接。改设置页的分类列布局时，这些锚点和 `?section=` 参数必须继续有效。
  - `ui-review.py` 里新增的三个 `test_finish_setup_*` 不用改，但必须一直通过。

- [ ] **Step 4：前端**

- `[`：在任何宽度 ≥1024 的页面上都能用，焦点在 `input`、`textarea`、`select`、`contenteditable` 里时不响应，页面上有 `dialog[open]` 时也不响应（全局约束「快捷键」）。不再检查「看不看得见开关」。
- `[data-side-toggle]`：所有这类按钮都调 `setCollapsed(!isCollapsed())`，Task 5 会在文档工具栏里再加一个。
- 图标栏「项目」，宽度 ≥1024 时：
  - 点它就切换收起和展开，`preventDefault`，不跳页；
  - 项目栏收起时，悬停或聚焦它 150ms 后，`html` 加 `side-peek`，`#side` 浮在内容上（`position: fixed`，阴影 `--fp-shadow-pop`）；
  - 鼠标离开图标栏这一项和 `#side`，或者焦点移走，200ms 后收回；按 Esc 也收回。
- 手机上「项目」的行为不变（`openSide`）。
- 删掉 `.side-expand` 以及 `setCollapsed` 里对它的处理。焦点原本在项目栏里时，收起后焦点移到图标栏的「项目」上。
- `shell.css`：图标栏 64px 宽，底色 `--fp-rail`，标签 12px、`--fp-ink-2`；当前项用 `--fp-rail-sel` 底加 `--fp-ink`。项目栏 240px，底色 `--fp-side`。中线对齐 y=28：图标栏 logo 的格子和 `.side-search` 都是 56px 高，页面标题区上内边距跟着调。手机顶栏样式照视觉稿 `layout.css` 的 `.m-top`。
- 设置页：
  - `.settings-rail` 去掉「返回」；
  - 项目栏和设置分类左列同时出现，分类列移进内容区左边；
  - 1024–1279 宽时，分类换成内容区顶上一排横向链接，页面不横向滚动。

- [ ] **Step 5：改旧测试（只能换成新行为的测试，不能只删）**

- `test/ui-redesign.py`：
  - `test_berth_strip_overflow_shows_more` 删掉，由 Task 3 的 `test_running_group_is_ordered_by_start_and_caps_at_five` 接替，本任务先在 `test_shell_without_sessions_feature` 里补一句 `[data-running]` 为 0；
  - `test_shell_without_sessions_feature` 里的 `.fp-berths` 换成 `[data-running]`；
  - 有 `.fp-band` 的那句（「the document top bar takes the band’s place」）改成断言 `.fp-band` 的数量为 0；
  - `test_closed_phone_project_list_shows_nothing` 保留。
- `test/ui-review.py` 的 `test_settings_categories_restore_history_and_keep_notification_drafts`：
  - 开头改成断言 `#side` 可见，以及「Back to workbench」链接的数量为 0；
  - 第一次按 `[` 改成断言收起；
  - 末尾点「Back to workbench」那段，改成点图标栏的「到达」，再按 `[` 展开。
- `test/smoke.sh`：
  - 「首页边栏高亮全部」改成「首页没有项目高亮」：`! grep 'side-proj[^"]*" aria-current'`；
  - 外观、语言、`reach-btn` 三条改查 `/settings`；
  - 「更新」三条改成：每页的图标栏设置项都有 `fp-update-dot`，`/settings` 有 `class="upd-top"`；选了「什么都不做」以后两样都没有；更新失败时 `/` 有 `upd-failed`，`/settings` 没有 `upd-top running`。

- [ ] **Step 6：跑测试**

按全局约束跑完全部测试，`python test/ui-review.py` 要全部通过。截图自查时重点看：首页、文档页（这时项目栏、旧的文档左栏、正文、右栏四块并排，正文窄，这是预期的，Task 5 会拆掉左栏）、设置页、手机首页。

- [ ] **Step 7：提交，发里程碑**

```bash
git add -A && git commit -m "Round 2 shell: drop the top band and berths, labelled rail, project column on every page"
mydash publish <scratchpad>/shots-task-2 --title "第二轮改版进度" --slug redesign-round2-progress --note "外壳：去顶栏和泊位、项目栏每页都在"
```

---

### Task 3：项目栏「运行中」和会话标题

**模型：** 实现 Sonnet high；审查 Sonnet high。

**Files:**
- Modify:
  - 服务端：
    - `lib/sessions.mjs`：`publicRecord` 的 `title`，新增 `startedAt`、`firstSentence`；
    - `lib/shell.mjs`：新增 `runningOrder`、`runningGroup`；`iconRail` 的会话数字；
    - `lib/views.mjs`：`layout()` 传 `running` 和 `busy`；新增 `runningFragment()`；
    - `lib/sessionviews.mjs`：`sessionPage` 的标题；
    - `server.mjs`：新增 `/api/running`。
  - 前端：`static/app.js`（`refreshRunning`）、`static/shell.css`、`lib/locales/zh.mjs`。
  - 测试：`test/sessions.mjs`、`test/ui-round2.py`，以及 `test/ui-redesign.py` 的 `test_phone_sessions_tab_lists_berths_in_berth_order`（只改名字和函数名，断言不变）。

**Interfaces:**
- Consumes：`projectColumn(current, { running })`、`iconRail({ busy })`（Task 2）。
- Produces：
  - `firstSentence(text: string, max = 60): string`，放在 `lib/sessions.mjs`：
    - 先去掉 Markdown 记号，取第一句；
    - 断句符是 `。！？!?`、换行，以及后面跟空白的 `.`；
    - 超过 `max` 个字时截断，末尾加 `…`。
  - `publicRecord()`：
    - `r.title === r.id`（也就是占位标题）而且有助手回复时，`title` 取最新一条助手回复的 `firstSentence`；没有回复时仍是「会话更新于 …」。
    - 新增 `startedAt`（ISO 字符串），按这个顺序取第一个有的：`meta.createdAt`、转录文件的 `birthtimeMs`（大于 0 时）、第一条消息的 `at`、`at`。
  - `runningOrder(sessions)`：
    - 只留 `state` 是 `busy` 或 `needs_input` 的会话；
    - 按 `startedAt` 从早到晚排，相同时按 `id` 排。这样新开的会话接在最后，已有会话的位置不会跳。
  - `runningGroup(sessions, { max = 5, total = 0 } = {})`，输出 `<section class="fp-running" data-running data-busy="B" data-n="N">`：
    - 组标题：「运行中 N」，鼠标提示「正在运行的 Agent 会话」；右边是 `a.fp-running-all[href=/sessions]`，文字「全部 M ›」，M 等于 `total`。
    - 每一行是 `a.fp-run-row[href=/sessions/<id>][data-state]`：
      - 第一行 `.fp-run-title`：会话标题，只在栏宽处截断，`title` 属性写全名；
      - 第二行 `.fp-run-meta`：「项目 · Claude/Codex · 在忙/等你确认」，状态前面是 `.fp-dot--busy` 或 `.fp-dot--signal`。
    - 没有在跑的会话时只剩组标题那一行。
    - 会话功能关着时，`layout()` 不调用这个函数。
  - `runningFragment(): string`：等于 `runningGroup(...)`，会话功能关着时返回空字符串。`GET /api/running` 返回它，带 `Cache-Control: no-store`。
  - 图标栏的 `b.fp-busy-n[data-busy-n]`：在忙（`state === 'busy'`）的会话数，用淡琥珀色（`--fp-busy-tint` 底、`--fp-busy-ink` 字），0 时为空、不显示。
  - 会话页：`h1.page-title` 是会话标题，`p.page-sub` 是「工具名 · 项目 · 状态」。手机顶栏是 `phoneBar({ back: { href: '/sessions', label: t('Sessions') }, title })`。

- [ ] **Step 1：写失败的测试**

`test/sessions.mjs`，沿用文件里现有的临时目录写法：

```js
test('firstSentence takes the first sentence in Chinese and English', () => {
  assert.equal(firstSentence('已经改好了。还需要再跑一次测试'), '已经改好了');
  assert.equal(firstSentence('Done. Next I will run the tests.'), 'Done');
  assert.equal(firstSentence('**Fixed** the layout\nand more'), 'Fixed the layout');
  assert.equal(firstSentence('字'.repeat(80), 60), '字'.repeat(60) + '…');
});
test('a placeholder title falls back to the latest reply', () => {
  // 注册一个没有用户消息、有两条助手回复的会话
  assert.equal(readSession(id).title, 'Second reply');
});
```

`test/ui-round2.py`：

```python
def test_running_group_lists_busy_and_waiting_only(self):
    self.session_fixture('run-busy-001', state='busy', created='2026-11-01T08:00:00Z')
    self.session_fixture('run-wait-002', agent='codex', state='needs_input', created='2026-11-01T09:00:00Z')
    self.session_fixture('run-idle-003', state='idle')
    p = self.page(1440, 900); p.goto(self.base + '/')
    rows = p.locator('#side .fp-run-row')
    self.assertEqual(rows.evaluate_all('es => es.map(e => e.getAttribute("href"))'), ['/sessions/run-busy-001', '/sessions/run-wait-002'])
    self.assertRegex(rows.nth(1).locator('.fp-run-meta').inner_text(), r'test · Codex · Needs confirmation')
    self.assertEqual(p.locator('.fp-rail [data-busy-n]').inner_text(), '1')

def test_running_group_is_ordered_by_start_and_caps_at_five(self):
    for n in range(12):
        self.session_fixture(f'run-many-{n:03d}', state='busy', created=f'2026-11-02T{n:02d}:00:00Z',
                             at=f'2026-12-0{1 + n % 9}T00:00:00Z', user='Long session title ' * 6)
    p = self.page(1440, 900); p.goto(self.base + '/')
    hrefs = p.locator('#side .fp-run-row').evaluate_all('es => es.map(e => e.getAttribute("href"))')
    self.assertEqual(hrefs, [f'/sessions/run-many-{n:03d}' for n in range(5)])
    self.assertRegex(p.locator('.fp-running-all').inner_text(), r'All \d+')
    self.assertLessEqual(p.locator('#side').evaluate('e => e.scrollWidth - e.clientWidth'), 0)

def test_running_group_absent_when_sessions_off(self):
    self.sessions(False)
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('[data-running], .fp-rail [data-nav=sessions]').count(), 0)

def test_busy_dot_breathes_unless_reduced_motion(self):
    self.session_fixture('run-breathe-001', state='busy')
    for motion, expected in (('no-preference', 'fp-breathe'), ('reduce', 'none')):
        p = self.page(1440, 900, motion=motion); p.goto(self.base + '/')
        self.assertEqual(p.locator('#side .fp-dot--busy').first.evaluate('e => getComputedStyle(e).animationName'), expected)

def test_session_page_title_is_the_session_title(self):
    self.session_fixture('title-page-001', user='Plan the release notes')
    p = self.page(1440, 900); p.goto(self.base + '/sessions/title-page-001')
    self.assertEqual(p.locator('main .page-title').inner_text(), 'Plan the release notes')
    self.assertIn('Claude Code', p.locator('main .page-sub').inner_text())

def test_placeholder_title_uses_latest_reply(self):
    self.session_fixture('title-reply-001', user=None, reply='Finished the migration. All tests pass.')
    p = self.page(1440, 900); p.goto(self.base + '/sessions')
    self.assertIn('Finished the migration', p.locator('a[href="/sessions/title-reply-001"]').inner_text())
```

每个造了会话的测试都要用 `addCleanup` 删掉自己写的注册文件，免得影响别的测试里的计数。

- [ ] **Step 2：运行，确认失败**

- [ ] **Step 3：实现**

- 按 Interfaces 改 `lib/sessions.mjs` 和 `lib/shell.mjs`。
- `layout()` 只在会话功能开着时调用 `runningGroup`，把结果传给 `projectColumn({ running })`；`iconRail` 的 `busy` 也一起传。`/api/sidebar` 返回的整块项目栏里同样带上「运行中」。
- `app.js` 新增 `refreshRunning()`：
  - 每 15 秒，以及页面重新可见时，请求 `/api/running`；
  - 内容有变化才换掉 `[data-running]`，并把它的 `data-busy` 写进 `[data-busy-n]`；
  - 页面不可见、或者 `#side` 不可见时不请求；
  - 换内容时，焦点在被换掉的元素里的话，按 `href` 找回同一行并聚焦。
- 呼吸动效写在 `ds.css` 的 `.fp-dot--busy`：2.4s 一个周期，透明度在 .55 和 1 之间。

- [ ] **Step 4：跑测试，提交**

按全局约束跑完测试。

```bash
git add -A && git commit -m "Running sessions group in the project column; readable session titles"
```

---

### Task 4：⌘K 搜索浮层

**模型：** 实现 Sonnet high；审查 Sonnet high。

**Files:**
- Create: `static/cmdk.js`、`static/cmdk.css`
- Modify:
  - 服务端：
    - `lib/views.mjs`：新增 `cmdkDialog()`、`searchPage()`；`layout()` 引入 cmdk 的 css 和 js；`projectColumn()` 的搜索入口 href；删掉 `listTools()` 里的 `#q`；
    - `server.mjs`：新增 `GET /search`。
  - 前端：`static/app.js`，删掉 `bodySearch`、`openSearch`、`mydash.q`、`#q` 的绑定、`/` 键聚焦 `#q`、`location.hash === '#q'` 那几处。
  - `lib/locales/zh.mjs`。
  - 测试：`test/ui-round2.py`、`test/ui-redesign.py`（`test_body_only_search_shows_the_text_hits_alone`）、`test/ui-review.py`（首页 `#q` 的正文搜索那三个测试）、`test/design-shots.py`（搜索那一步）。

**Interfaces:**
- Consumes：`#side .side-row`（Task 2，自带 `data-search` 和链接）、`GET /api/sessions`（现有）、`GET /api/search?q=`（现有，不改）。
- Produces：
  - `cmdkDialog()`：由 `layout()` 每页输出一次，结构如下：
    - 外层：`<dialog class="fp-cmdk" id="cmdk" aria-label="搜索">`；
    - 输入框：`<input id="cmdk-q" type="search" role="combobox" aria-controls="cmdk-list" aria-expanded="false" aria-autocomplete="list" placeholder="搜索项目、会话和文档">`；
    - 列表：`<div id="cmdk-list" role="listbox">`；
    - 底部一行快捷键提示：↑↓ 选择，⏎ 打开，Esc 关闭。
  - 结果分四组，顺序固定：`[data-cmdk-group=projects|sessions|docs|jump]`，组名分别是「项目」「会话」「文档」「跳转到」。每一项是 `div.fp-cmdk-opt[role=option][id][data-href]`，当前项带 `aria-selected=true`。
  - 打开时还没输入字：项目给项目栏「最近」的前 5 个，会话给「运行中」的会话，文档组为空，跳转到给固定的几项。
  - 有输入时：
    - 项目：用项目栏 `.side-row` 的 `data-search` 筛选，最多 5 个；
    - 会话：打开浮层时请求一次 `/api/sessions`，用标题和项目名筛选，最多 5 个；
    - 文档：至少 2 个字时，等停止输入 150ms 再请求 `/api/search?q=`；只用最后一次请求的结果；最多 8 个，每项写标题和项目；
    - 跳转到：
      - 固定几项：「需要你」→ `/needs`，「会话」→ `/sessions`，「设置」→ `/settings`，「已归档」→ `/?archived=1`；
      - 当前页面有项目（`body.dataset.project`）时，再加该项目的三项：「<项目> 的已处理」→ `/p/<p>?view=done`，「<项目> 的决策」→ `/workflow/<p>/decisions`，「打包分享…」→ `/workflow/<p>/packages`（局域网设备没有这一项）；
      - 查询词命中某个项目时，给第一个命中的项目也加这三项；
      - 所有条目再按标签文字筛一遍。
  - 键盘：
    - ⌘K 或 Ctrl+K 在任何地方都能开关浮层，包括焦点在输入框里的时候；
    - 焦点不在文字输入框里时，`/` 打开浮层；
    - ↑↓ 在所有组之间循环移动；Enter 跳到 `data-href`；
    - Esc 关闭，焦点回到打开前的元素，页面滚动位置不变。
  - 点 `[data-search-open]` 打开浮层并 `preventDefault`。有这个属性的是项目栏搜索入口，以及 Task 11 首页手机顶栏的搜索图标。
  - <1024px 时浮层铺满全屏；≥1024px 时是 640px 宽的面板，离顶 12vh，背景用 `--fp-scrim`。
  - `searchPage(q, { hits, projects })`：给没有脚本时用。`GET /search?q=` 返回一页，上面是 `<form method="get" action="/search">`，下面是项目匹配和 `search()` 的结果（标题、项目、片段）。`layout({ nav: '' })`。
  - 项目栏的搜索入口改成 `href="/search"`。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def test_cmdk_opens_over_doc_and_escape_returns(self):
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    p.mouse.wheel(0, 600); y = p.evaluate('scrollY'); url = p.url
    p.keyboard.press('Meta+k')
    expect(p.locator('#cmdk')).to_be_visible(); expect(p.locator('#cmdk-q')).to_be_focused()
    p.keyboard.press('Escape')
    expect(p.locator('#cmdk')).to_be_hidden()
    self.assertEqual((p.url, p.evaluate('scrollY')), (url, y))

def test_cmdk_groups_and_keyboard_open(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    p.locator('#side .side-search').click()
    p.locator('#cmdk-q').fill('alpha')
    groups = p.locator('#cmdk-list [data-cmdk-group]:not([hidden])').evaluate_all('es => es.map(e => e.dataset.cmdkGroup)')
    self.assertEqual(groups[0], 'projects'); self.assertIn('jump', groups)
    expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt').first).to_contain_text('Alpha')
    p.keyboard.press('Enter'); p.wait_for_url('**/p/alpha')

def test_cmdk_full_text_hit(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/beta')
    p.keyboard.press('Control+k'); p.locator('#cmdk-q').fill('sea-stone')
    expect(p.locator('[data-cmdk-group=docs] .fp-cmdk-opt')).to_contain_text(['Search report'])

def test_search_page_without_script(self):
    p = self.no_js_page(1440, 900); p.goto(self.base + '/')
    p.locator('#side .side-search').click(); p.wait_for_url('**/search')
    p.locator('form[action="/search"] input[name=q]').fill('sea-stone'); p.keyboard.press('Enter')
    expect(p.locator('main a[href="/p/alpha/search-report"]')).to_be_visible()

def test_slash_does_not_open_in_text_fields(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-item')
    field = p.locator('.ap-q textarea, .ap-q input[type=text]').first
    if field.count():
        field.click(); p.keyboard.press('/')
        expect(p.locator('#cmdk')).to_be_hidden()
    p.locator('body').click(position={'x': 5, 'y': 5}); p.keyboard.press('/')
    expect(p.locator('#cmdk')).to_be_visible()
```

如果 `approval-item` 这条测试数据里没有文本题，在底座的 `setUpClass` 里补一张带 `text` 题的审批单。

再加一条（Task 0 新增，对应全局约束「快捷键」）：c9b6c80 的「完成设置」对话框打开时，`/` 和 `[` 不能穿到后面的页面。

```python
def test_shortcuts_ignore_open_dialog(self):
    p = self.page(1440, 900, onboarding=True); p.goto(self.base + '/')
    p.get_by_role('button', name='Finish setup').click()
    expect(p.get_by_role('dialog', name='Finish setup')).to_be_visible()
    for key in ('/', '[', ']', 'j', 'k'): p.keyboard.press(key)
    expect(p.locator('#cmdk')).to_be_hidden()
    expect(p.locator('#side')).to_be_visible()
```

- [ ] **Step 2：改旧测试**

- `test/ui-redesign.py` 的 `test_body_only_search_shows_the_text_hits_alone` 删掉，由 `test_cmdk_full_text_hit` 接替。
- `test/ui-review.py` 里在首页 `#q` 输入 `sea-stone`、`search` 那几个测试：
  - 断言 `.ft-results` 的部分改成在 ⌘K 的文档组里找同样的链接，链接顺序的断言保留；
  - 直接调 `/api/search` 的那段不动。
- `test/design-shots.py` 的 `search` 步骤改成按 ⌘K 后输入。

- [ ] **Step 3：运行，确认新测试失败**

- [ ] **Step 4：实现**

按 Interfaces 写。`/` 的处理在 `dialog[open]`（⌘K 自己的 `#cmdk` 除外）存在时直接返回。`cmdk.js` 只读 DOM 和这两个接口，不新增索引。组里没有结果时，整组 `hidden`。四组全空时显示「没有找到」，下面跟一个链接，去 `/search?q=<词>` 看完整结果。

- [ ] **Step 5：跑测试，提交**

```bash
git add -A && git commit -m "Command-K search overlay with a no-script search page"
```

---

### Task 5：文档页（一）——拆掉左栏、工具栏、上一篇和下一篇、⋯ 菜单、文件标签

**模型：** 实现 Sonnet high；审查 Sonnet high。

**Files:**
- Create: `static/doc-tools.js`
- Modify:
  - 服务端：
    - `lib/views.mjs`：`itemPage()` 的工具栏、⋯ 菜单和标题区；`HEAD_JS` 删掉 `mydash.doc.left`；新增 `docNeighbors()`；`ICON` 新增 `dot`；
    - `lib/articleviews.mjs`：删掉 `docLeftPane`，新增 `fileTabs`。
  - 前端：
    - `static/app.js`：删掉文档左栏开合那一段（`[data-doc-left-toggle]`、`mydash.doc.left`）；
    - `static/doc.css`：删掉 `.fp-doc-left*` 和 `.fp-doc-left-toggle`；写新工具栏；
    - `lib/locales/zh.mjs`。
  - 测试：
    - `test/ui-round2.py`；
    - `test/ui-redesign.py`：`test_desktop_doc_has_three_panes_and_reading_measure`、`test_toolbar_has_four_icons_share_and_more`、`test_toc_and_checklists_live_in_left_pane`、`test_left_pane_versions_and_files`；
    - `test/ui-review.py`：查 `.fp-doc-left .fp-doc-versions` 和 `.fp-doc-files li` 的那两句。

**Interfaces:**
- Consumes：`projectChip()`（Task 1）、`[data-side-toggle]` 和 `setCollapsed`（Task 2）。
- Produces：
  - `docNeighbors(meta, allItems): { prev: { href, title } | null, next: { href, title } | null }`，放在 `lib/views.mjs`：
    - 在同一项目、没有归档的条目里，按项目页列表的顺序（`updated` 从新到旧）找邻居；
    - `prev` 是列表里排在它上面的那篇（更新），`next` 是下面那篇（更旧）。
  - 工具栏 `.fp-doc-tools`。
    - 左边，从左到右：
      - `button.fp-btn--icon[data-side-toggle][data-tip]`：收起或展开项目栏；
      - `nav.fp-doc-crumbs`：`projectChip` 加项目链接，然后是 `/` 和标题；
      - `.fp-doc-step` 里的 `a[data-doc-step=prev]`、`a[data-doc-step=next]`：没有邻居时换成 `span[aria-disabled=true]`；
      - `button[data-doc-toc]`：文字是「目录」，Task 6 接上浮层。本任务先输出，`hidden`。
    - 右边 `.fp-doc-acts`：
      - `[data-tool=pin]`；
      - `[data-tool=unread]`：图标改成小圆点 `ICON.dot`，不再用信封；
      - `[data-tool=share]`：带文字的「分享」按钮；
      - `[data-tool=more]`：「⋯」；
      - `[data-tool=rail]`：展开或收起右栏，Task 6 接上。
  - 工具栏里的图标按钮一律带 `.fp-btn--icon`，每个都有 `aria-label` 和 `data-tip`（同样的文字）。`ds.css` 的 `[data-tip]:hover::after, [data-tip]:focus-visible::after` 立刻显示提示，没有延迟；屏幕边缘的提示要往里靠。「分享」是带文字的按钮，不算图标按钮。
  - 正文排版（规范 5.5）：标题 `h1.doc-title` 26px / 600；文档里的二级标题 20px；正文 17px、行高 1.85、最宽 680px。
  - ⋯ 菜单 `#doc-more` 依次是：
    0. 批注复核（c9b6c80 新增，现有代码已经在菜单最前面）：这篇文档有批注复核记录时才有，`a.act` 指向 `commentReviewPath(项目, slug, 版本)`（`/workflow/<p>/comment-review?slug=…&v=…`），文字「批注复核」。版本取「正在看的这一版有复核就用它，否则取最大的有复核的版本」，这个取法照现有 `itemPage` 的 `reviewVersion`，不要改；
    1. 全屏（只有 HTML 文件才有）；
    2. 在新窗口打开、下载；
    3. 归档（`.arch-btn`，`data-archived` 不变）；
    4. 打印（`.print-btn`）；
    5. 验收清单（链到 `/workflow/<p>/acceptance?...`）；
    6. 创建交接卡（链到 `/workflow/<p>/handoff?...`）；
    7. 发布详情（`data-detail-open="publication"`）；
    8. 重新生成版式预览（Office 文件才有）。

    原来只给手机用的「版本记录 / 文件列表 / 对比」那几项（`.fp-phone-only`）删掉。
  - 标题区：
    - `.doc-inspector` 的切换按钮删掉；
    - `#detail-publication` 面板保留，只从 ⋯ 打开；
    - 「文件列表」「版本记录」两个面板删掉，版本记录由 Task 6 接替。
  - 元信息那一行：「项目 · v2 · 1 小时前 · Claude Code」。v2 这一格本任务保持现状，Task 6 换成按钮。有发布说明时，下面一行写 `p.doc-note`「这一版：…」。
  - `fileTabs(files, current, { max = 6, hrefOf })`，放在 `lib/articleviews.mjs`：
    - 文件数不超过 `max` 时，全部列成标签；
    - 超过时，列出前 `max - 1` 个（当前文件一定在里面，不在前面就换到最后一格），最后一格是 `button.fp-files-all[aria-controls=fp-files-pop][aria-expanded]`，文字「全部 N ▾」；
    - `#fp-files-pop.fp-pop[hidden]` 列出每一个文件，包括只能下载的那些，写名字、类型、大小；
    - 外层仍然用 `fileNavigation()` 包着，手机上可以横向滑动。
  - `doc-tools.js`：
    - J 键跳到 `[data-doc-step=next]`，K 键跳到 `[data-doc-step=prev]`；
    - 带修饰键时、焦点在 `input`、`textarea`、`select`、`contenteditable` 里时、页面上有 `dialog[open]` 时，都不响应；
    - 负责 `.fp-files-all` 和它的浮层的开合：点外面或按 Esc 关闭，焦点回到按钮。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def test_doc_toolbar_layout_and_tips(self):
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    tools = p.locator('.fp-doc-tools')
    self.assertEqual(tools.locator('.fp-doc-acts > [data-tool]').evaluate_all('es => es.map(e => e.dataset.tool)'),
                     ['pin', 'unread', 'share', 'more', 'rail'])
    for b in tools.locator('.fp-btn--icon').all():
        self.assertTrue(b.get_attribute('aria-label') and b.get_attribute('data-tip'), b.evaluate('e => e.outerHTML'))
    self.assertEqual(p.locator('.fp-doc-left, [data-doc-left-toggle]').count(), 0)
    tools.locator('[data-side-toggle]').click(); expect(p.locator('#side')).to_be_hidden()
    p.reload(); expect(p.locator('#side')).to_be_hidden()
    self.assertAlmostEqual((lambda b: b['y'] + b['height'] / 2)(tools.bounding_box()), 28, delta=3)

def test_prev_next_follow_the_project_list_and_keys(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
    order = p.locator('.fp-board-row .fp-board-link').evaluate_all('es => es.map(e => e.getAttribute("href"))')
    p.goto(self.base + order[1])
    self.assertEqual(p.locator('[data-doc-step=prev]').get_attribute('href'), order[0])
    p.keyboard.press('j'); p.wait_for_url('**' + order[2])
    p.keyboard.press('k'); p.wait_for_url('**' + order[1])
    p.goto(self.base + order[0]); self.assertEqual(p.locator('span[data-doc-step=prev][aria-disabled=true]').count(), 1)

def test_more_menu_has_checklist_handoff_archive_print(self):
    p = self.page(1440, 900); p.goto(self.base + self.DOC); p.locator('[data-tool=more]').click()
    menu = p.locator('#doc-more')
    for sel in ('.arch-btn', '.print-btn', 'a[href*="/acceptance?"]', 'a[href*="/handoff?"]', '[data-detail-open=publication]'):
        expect(menu.locator(sel)).to_be_visible()
    # 「批注复核」是条件项，见 test_more_menu_has_comment_review_link_only_with_reviews

def test_more_menu_has_comment_review_link_only_with_reviews(self):
    # c9b6c80 新增：只有发起过批注复核的文档，⋯ 菜单最前面才有「批注复核」
    p = self.page(1440, 900); p.goto(self.base + self.DOC); p.locator('[data-tool=more]').click()
    self.assertEqual(p.locator('#doc-more a[href*="/comment-review?"]').count(), 0)
    made = self.comment_review('zeta', 'review-link-doc')      # 底座里的工具方法，见 Task 1
    p = self.page(1440, 900); p.goto(self.base + made['route']); p.locator('[data-tool=more]').click()
    link = p.locator('#doc-more a[href*="/comment-review?"]')
    expect(link).to_be_visible()
    self.assertTrue(link.evaluate('e => e.parentElement.firstElementChild === e'))   # 菜单第一项

def test_file_tabs_overflow_into_all_menu(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test/twenty-files')
    nav = p.locator('[data-file-nav] .tabs')
    self.assertEqual(nav.locator('a.tab').count(), 5)
    nav.locator('.fp-files-all').click()
    self.assertEqual(p.locator('#fp-files-pop li').count(), 20)
    p.locator('#fp-files-pop a').nth(15).click()
    expect(p.locator('[data-file-nav] a.tab[aria-current=page]')).to_have_count(1)

def test_shortcuts_ignore_text_fields(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test/approval-item'); url = p.url
    field = p.locator('.ap-q textarea, .ap-q input[type=text]').first
    field.click()
    for key in ('[', ']', 'j', 'k'): p.keyboard.press(key)
    self.assertEqual(p.url, url)
    expect(p.locator('#side')).to_be_visible()
```

- [ ] **Step 2：改旧测试**

- `test/ui-redesign.py`：
  - `test_desktop_doc_has_three_panes_and_reading_measure` 改成「项目栏 + 正文 + 右栏」三块，阅读栏的最大宽度 ≤680、字号 17px、行高约 1.85（`lineHeight / fontSize` 在 1.8–1.9 之间）；
  - `test_toolbar_has_four_icons_share_and_more` 删掉，由 `test_doc_toolbar_layout_and_tips` 接替；
  - `test_toc_and_checklists_live_in_left_pane` 里验收清单的部分，由 `test_more_menu_has_checklist_handoff_archive_print` 接替，目录的部分由 Task 6 的 `test_toc_button_and_margin_toc` 接替；本任务先删掉目录的断言，并在 Task 6 的 Step 里写明补回；
  - `test_left_pane_versions_and_files` 里文件的部分，改成 `fileTabs` 的断言（20 个文件、当前文件可见）；版本的部分移到 Task 6。
- `test/ui-review.py` 里 `.fp-doc-left .fp-doc-files li` 数到 12 的那句，改成在 `#fp-files-pop li` 里数 12；`.fp-doc-versions` 可见的那句，改成断言 `.doc-meta` 里有 `v` 加数字（Task 6 再换成版本浮层）。

- [ ] **Step 3：运行，确认新测试失败；实现；跑全部测试**

- [ ] **Step 4：提交**

```bash
git add -A && git commit -m "Document page: drop the document side pane, new toolbar with prev/next, file tab overflow"
```

---

### Task 6：文档页（二）——版本浮层、目录、右栏「会话 | 批注」、对比默认有改动的文件

**模型：** 实现 Sonnet high；审查 Opus high。

**Files:**
- Modify:
  - 服务端：
    - `lib/articleviews.mjs`：新增 `versionChanges`、`firstChangedFile`、`versionPopover`；改 `articleSidebar` 的头部和标签；
    - `lib/views.mjs`：`itemPage()` 的元信息版本按钮、目录按钮和浮层、页边目录、右栏无论有没有会话功能都输出、`compareLink` 用第一个有改动的文件；
    - `server.mjs`：`?diff=N` 没带 `f` 时取第一个有改动的文件；会话功能关着时也给 `itemPage` 传右栏需要的东西。
  - 前端：
    - `static/article-sessions.js`：`#article-rail` 存在就接管开合；会话部分只在 `#article-session-data` 存在时初始化；删掉「目录」模式、`.article-modes` 里的 Codex / Claude 标签；新增 `]`；
    - `static/doc-tools.js`：版本和目录浮层；
    - `static/app.js`：批注列表画进右栏的「批注」面板；点 `mark.fp-annot` 打开右栏的批注标签；
    - `static/doc.css`、`lib/locales/zh.mjs`。
  - 测试：
    - `test/ui-round2.py`；
    - `test/ui-redesign.py`：`test_comment_shows_underline_and_margin_note_when_rail_closed`、`test_rail_hidden_when_sessions_off`，以及 Task 5 里留下的目录断言。

**Interfaces:**
- Consumes：工具栏里的 `button[data-doc-toc]` 和 `[data-tool=rail]`（Task 5）。
- Produces：
  - `versionChanges(prev, ver): { changed: string[], added: string[], removed: string[] }`：按文件路径比较 `sha1`；没有 `sha1` 时比较 `size`。
  - `firstChangedFile(prev, ver, isDiffable: (path) => boolean): string | null`：在 `changed` 和 `added` 里，按 `ver.files` 的顺序，返回第一个能对比的文件。
  - 版本按钮和浮层：
    - 元信息里的 v2 换成 `button.fp-ver-btn[data-ver-open][aria-controls=fp-ver-pop][aria-expanded]`，文字「v2 ▾」，旧版本时另加 `.old`；
    - `versionPopover({ items, current })` 输出 `#fp-ver-pop.fp-pop[role=dialog][hidden]`；
    - 每一行是 `li[data-v]`，写时间、说明、`.fp-ver-files`（「改了：a.md、b.csv」，最多 3 个，再多写「等 N 个」），以及两个操作：`a[data-ver-view]`（查看）和 `a[data-ver-compare]`（和当前对比）。当前看的那一版没有「和当前对比」。
  - 「和当前对比」和以前的对比链接，都指向 `firstChangedFile` 找到的文件。表格、图片、PDF 照旧去 `/workflow/<p>/compare`。
  - 目录：
    - `button[data-doc-toc]` 打开 `#fp-toc-pop.fp-pop`，里面是 `nav.toc`；
    - 页边目录 `nav.fp-doc-margin-toc.toc` 只在两个条件同时满足时显示：右栏关着；`.fp-doc-main` 的容器宽度不小于 1040px（680 的阅读栏、两边留白、220 的目录）。用 `@container` 判断；
    - 没有标题的文件，不出现目录按钮，也不出现页边目录；
    - 原来页边上的批注卡片（`.fp-doc-margin` 的批注）删掉。正文里的 `mark.fp-annot` 和上标保留。
  - 右栏 `#article-rail`：只要是文档页（≥1024px）就输出。
    - 头部是 `div.fp-aside-tabs[role=tablist]`，里面两个标签：
      - `button[role=tab][data-aside-tab=chat]`「会话」：只有会话功能开着才有；
      - `button[role=tab][data-aside-tab=comments]`「批注」，后面跟 `<em data-doc-comments-n>N</em>`。

      头部右边是关闭按钮 `[data-rail-toggle]`。
    - 面板：`#article-conversation-pane`（只有会话功能开着才有），以及 `#article-comments-pane`。批注面板里是 `ol.fp-doc-comments[data-doc-comments]` 和空状态提示。
    - 标签记在 `sessionStorage['mydash.doc.aside']`，默认是「会话」，没有会话功能时是「批注」。
    - 开合：
      - `]` 键和工具栏的 `[data-tool=rail]` 都能开合；
      - 状态记在 `localStorage['mydash.doc.rail']`；
      - 会话功能关着、又没有存过状态时，默认关着；
      - 1200px 以上、而且正文不少于 600px 时，右栏排在正文旁边，否则变成从右边滑出的抽屉，抽屉的现有做法不变。
    - 点正文里的 `mark.fp-annot`：打开右栏，切到「批注」，滚到对应那条。
    - **批注复核（c9b6c80 新增）不并进「批注」标签。** 复核在单独的工作流页 `/workflow/<p>/comment-review`，入口只在 `⋯` 菜单（Task 5 第 0 项）。被提请复核的批注状态是 `resolved`，所以不在「批注 N」的计数里，也不出现在 `ol.fp-doc-comments` 里。如果以后想在「批注」标签顶上放一行「N 条待复核 ›」，那是新需求，本轮不做。
  - `contentsTabs` 只留给手机的目录弹层用，Task 11 再简化。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

测试数据：在底座里加一条 `two-files`。v1 有 `main.md` 和 `notes.md`，v2 只改 `notes.md`。

```python
def test_version_popover_lists_changes_and_compare(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test/two-files')
    p.locator('[data-ver-open]').click()
    pop = p.locator('#fp-ver-pop'); expect(pop).to_be_visible()
    self.assertEqual(pop.locator('li[data-v]').count(), 2)
    self.assertIn('notes.md', pop.locator('li[data-v="2"] .fp-ver-files').inner_text())
    pop.locator('li[data-v="1"] [data-ver-compare]').click()
    self.assertIn('f=notes.md', p.url)
    self.assertGreater(p.locator('.diff-n.add, .diff-n.del').count(), 0)

def test_compare_opens_first_changed_file(self):
    status, _, html = self.get('/p/test/two-files?diff=1')
    self.assertEqual(status, 200); self.assertIn('notes.md', html); self.assertNotIn('This file has not changed', html)

def test_toc_button_and_margin_toc(self):
    p = self.page(1600, 900); p.goto(self.base + self.DOC)
    p.keyboard.press(']')                     # 关掉右栏
    expect(p.locator('.fp-doc-margin-toc')).to_be_visible()
    p.keyboard.press(']'); expect(p.locator('.fp-doc-margin-toc')).to_be_hidden()
    p.locator('[data-doc-toc]').click()
    self.assertGreater(p.locator('#fp-toc-pop a').count(), 1)

def test_right_pane_tabs_chat_and_comments(self):
    route = self.conversation_doc('doc-tabs')
    # 照 test_comment_shows_underline_and_margin_note_when_rail_closed 的做法在这篇上加一条批注
    p = self.page(1440, 900); p.goto(self.base + route)
    tabs = p.locator('#article-rail [role=tab]')
    self.assertEqual(tabs.evaluate_all('es => es.map(e => e.dataset.asideTab)'), ['chat', 'comments'])
    self.assertEqual(p.locator('#article-rail [data-aside-tab=comments] [data-doc-comments-n]').inner_text(), '1')
    p.locator('mark.fp-annot').first.click()
    expect(p.locator('#article-comments-pane')).to_be_visible()

def test_sessions_off_right_pane_has_only_comments(self):
    self.sessions(False)
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    expect(p.locator('#article-rail')).to_be_hidden()          # 没有会话功能时默认关着
    p.keyboard.press(']')
    self.assertEqual(p.locator('#article-rail [role=tab]').evaluate_all('es => es.map(e => e.dataset.asideTab)'), ['comments'])

def test_bracket_toggles_right_pane_and_persists(self):
    p = self.page(1440, 900); p.goto(self.base + self.DOC)
    expect(p.locator('#article-rail')).to_be_visible()
    p.keyboard.press(']'); expect(p.locator('#article-rail')).to_be_hidden()
    p.reload(); expect(p.locator('#article-rail')).to_be_hidden()

def test_narrow_desktop_doc_has_no_overflow(self):
    p = self.page(1100, 800); p.goto(self.base + self.DOC)
    expect(p.locator('#side')).to_be_visible()
    p.locator('[data-tool=rail]').click()
    self.assertTrue(p.locator('#article-rail').evaluate("e => e.classList.contains('is-open')"))   # 抽屉
    self.assertLessEqual(self.overflow_x(p), 0)
    self.assertGreaterEqual(p.locator('.fp-doc-main').bounding_box()['width'], 600)
```

- [ ] **Step 2：改旧测试**

- `test_comment_shows_underline_and_margin_note_when_rail_closed`：「页边批注」那半删掉。下划线和上标的断言保留，再加上 `test_right_pane_tabs_chat_and_comments` 里「点标记打开批注标签」的断言。
- `test_rail_hidden_when_sessions_off`：由 `test_sessions_off_right_pane_has_only_comments` 接替。
- Task 5 删掉的目录断言，在 `test_toc_button_and_margin_toc` 里补回。
- `test/ui-review.py` 里 Task 5 改成 `.doc-meta` 的那句，换成断言 `[data-ver-open]` 可见。
- 现有测试里用到 `[data-article-mode=contents]` 或 `.article-modes [data-article-agent]` 的，用 `git grep -n "data-article-mode\|data-article-agent\|article-tab-" test/` 找出来：
  - 手机目录相关的，改成 `[data-sheet=toc]`；
  - 电脑上切换 Codex / Claude 的，改由 Task 7 的选择器接替。本任务先在测试里点 `[data-aside-tab=chat]`。
- **Task 0 查到的清单（c9b6c80）：共 19 个测试，约 30 处用到这几类选择器（`data-article-agent`、`data-article-mode`、`article-tab-`、`.article-modes`）。** 其中有的只是点一下标签，有的在测标签本身（方向键漫游、Home 键、图标可见、选中态、目录模式暂停轮询），后者在新结构里没有一一对应物，要**换成**测「会话 | 批注」这一对标签的同类行为，并在提交说明里写清换了哪几个，不能悄悄删断言：
  - `test/ui-review.py`（17 个）：`test_article_agent_tabs_isolate_drafts_quotes_sessions_and_versions`（5 处）、`test_article_modes_share_full_height_and_agent_icons_are_visible`（6 处，含图标可见和方向键）、`test_article_contents_anchor_composer_and_mobile_focus`、`test_article_has_one_flat_tab_row_and_migrates_existing_drafts`、`test_article_markdown_renders_without_running_html_or_loading_images`、`test_busy_codex_distinguishes_steer_from_send_after_the_turn`、`test_claude_app_remote_control_has_a_send_composer_and_explains_protected_sessions`、`test_claude_tmux_send_tracks_receipt_and_reply_and_exposes_only_a_valid_app_link`、`test_codex_conversation_without_a_mydash_hook_entry_is_discovered_for_the_article`、`test_contents_mode_pauses_conversation_polling`（目录模式暂停轮询：新结构里换成「切到批注标签时暂停」）、`test_conversation_picker_keyboard_and_mobile_dismissal`、`test_mobile_can_set_web_first_and_answer_without_codex_ipc`、`test_mobile_closed_panel_and_contents_do_not_wake_codex`、`test_project_current_conversation_is_shared_across_articles`、`test_readonly_claude_explains_why_and_switches_to_codex_without_sending`、`test_shared_codex_daemon_exposes_its_actual_source_and_readonly_reason`、`test_short_laptop_readonly_prioritizes_messages_and_keeps_folded_draft`；
  - `test/ui-redesign.py`（2 个）：`test_phone_toc_sheet_sizes_to_its_list`、`test_toc_and_checklists_live_in_left_pane`（后者 Task 5 已处理一半）。
  - 其中凡是在 Codex 和 Claude 之间切换的，要等 Task 7 的选择器；见预检发现第二行，控制者要先定 Task 6 是保留工具切换按钮过渡，还是把 6 和 7 合并。

- [ ] **Step 3：运行，确认新测试失败；实现；跑全部测试**

`article-sessions.js` 的拆法：
- 文件开头改成：先找 `#article-rail`，没有就退出；开合、抽屉、手机弹层、键盘适配这些逻辑照常初始化。
- 只有存在 `#article-session-data` 时才初始化会话部分（`choose`、`pollChat`，以及发送那一套）。
- 原来按 Codex / Claude 两个标签切换的 `syncTabs` 和 `activate`，改成切换「会话 / 批注」。工具（agent）的切换交给 Task 7。本任务先让会话面板沿用发布者的工具，或者 `choices.agent`。

- [ ] **Step 4：提交**

```bash
git add -A && git commit -m "Document page: version popover, contents popover and margin, comments tab, diff opens the changed file"
```

---

### Task 7：会话栏默认连发布这篇的会话

**模型：** 实现 Sonnet high；审查 Opus high。

**Files:**
- Modify:
  - `lib/views.mjs`：`itemPage()` 给 `article-session-data` 加字段；
  - `lib/articleviews.mjs`：会话头部的文字和按钮，「找不到」那一块；
  - `server.mjs`：`projectConversationContext(...)` 在 `server.mjs` 里有五处调用，**其中四处传的是 `latest(meta)`**，要一起改成正在看的那一版（第五处 `handoffSessions` 已经是这样），否则 `?v=1` 的页面会拿最新版的会话范围去找旧版的发布者：
    - `itemPage` 那一处（原来只写了这一处）；
    - `GET /api/article-sessions`：请求里已经带了 `v`，现在却忽略它，用 `latest(meta)`；
    - `POST /api/sessions/connect` 和 `POST /api/sessions/send` 里 `body.article` 的校验，同样用 `latest(meta)` 判断「这个会话属于这篇文档的项目」；
    - 新增的测试里要有一条旧版本的发送：`?v=1` 页面向 v1 的发布者会话发消息返回 200，不是 409；
  - `static/article-sessions.js`；
  - `lib/locales/zh.mjs`；
  - `test/ui-round2.py`；
  - 现有测试里依赖「跟随最新会话」的断言（`git grep -n "Follow current conversation\|Following latest\|article-session-update\|latestFor" test/`）。

**Interfaces:**
- Consumes：Task 6 的右栏结构。`articleSessions()` 已经会把 `ver.session` 那个会话放进列表并标上 `original`。本任务把传进去的版本从最新版改成正在看的版本。
- Produces：
  - `article-session-data` 新增四个字段：
    - `publisher`：`ver.session || null`；
    - `publisherAgent`：`ver.agent || null`；
    - `remote`：`Boolean(ver.remote)`；
    - `publishedAt`：`ver.time`。
  - 选哪个会话，按顺序判断：
    1. 这篇文档存过手动选择的话，用它。选择存在 `sessionStorage['mydash.article-chat.' + data.id]` 的 `{ id }` 里，每篇文档单独记，不再按项目记。
    2. 否则，`publisher` 在会话列表里、而且状态不是 `ended` 的话，用它。
    3. 否则不选任何会话（`id = ''`），显示「找不到」那一块。**绝不自动改连别的会话。**
  - 删掉的东西：`latestFor()`；选择器里的「跟随当前会话」选项；「Following latest」「Follow current conversation」这两句；`.article-session-update` 横条；`mydash.project-chat.*` 里记的 `pins` 和 `agent`。
  - 会话头部：
    - `[data-article-target-mode]`：连的是发布者时写「发布它的会话」，手动选的写「你选的会话」；
    - `[data-article-target-title]`：「Claude Code · 标题 · 在忙」；
    - `button[data-article-switch][data-session-id="<id>"]`：文字「换一个会话 ▾」。
  - 选择器：
    - 列出这个项目文件夹里两种工具的全部会话；
    - 每行前面是工具的小图标，写标题、状态、更新时间，发布者那一行标「发布这篇的会话」；
    - 选了哪个会话，`agent` 就跟着它变。
  - 「找不到」那一块 `[data-article-missing]`：
    - 写「找不到发布这篇的会话。」，下面是 `button[data-article-choose]`「选一个会话」，点了打开选择器；
    - 这时发送按钮不可用。
    - 原因写进「会话详情」（`[data-article-session-detail]`），可能是：
      - 没有记录发布会话；
      - 远程发布；
      - 会话已结束；
      - `project_ambiguous`：原来那句「此项目名对应多个文件夹……」挪到这里；
      - `project_missing`；
      - `discovering`。
  - 文档引用：
    - 只在连着发布者会话时才挂；
    - 渲染完消息以后，在发布那条消息后面插入 `a.fp-doc-ref[href=<本篇>]`，文字「<标题> · v<v> · 正在看」；
    - 「发布那条消息」指 `publishedAt` 之后 30 分钟以内的第一条助手消息；找不到时，取 `publishedAt` 之前的最后一条助手消息；按每条消息里 `time[datetime]` 的时间判断；
    - 每次轮询换掉消息列表以后重新插入。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def publisher_pair(self, slug):
    self.session_fixture('pub-old-' + slug[-6:], at='2026-11-01T09:00:00Z')
    self.session_fixture('newer-' + slug[-6:], at='2026-12-01T09:00:00Z', state='busy')
    return self.publisher_doc(slug, 'pub-old-' + slug[-6:])

def test_doc_rail_defaults_to_publisher_session(self):
    route = self.publisher_pair('doc-pub-000001')
    p = self.page(1440, 900); p.goto(self.base + route)
    switch = p.locator('#article-rail [data-article-switch]')
    expect(switch).to_have_attribute('data-session-id', 'pub-old-000001')
    expect(p.locator('[data-article-target-mode]')).to_have_text('Published from this session')
    self.assertEqual(p.locator('#article-rail').get_by_text('Follow current conversation').count(), 0)
    p.reload(); expect(switch).to_have_attribute('data-session-id', 'pub-old-000001')

def test_choosing_another_session_sticks_to_this_document_only(self):
    a = self.publisher_pair('doc-pub-000002'); b = self.publisher_doc('doc-pub-other', 'pub-old-000002')
    p = self.page(1440, 900); p.goto(self.base + a)
    p.locator('[data-article-switch]').click(); p.locator('[role=option][data-value="newer-000002"]').click()
    expect(p.locator('[data-article-target-mode]')).to_have_text('Session you chose')
    p.goto(self.base + b)
    expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-old-000002')

def test_publisher_missing_cases(self):
    self.session_fixture('busy-elsewhere-01', state='busy')
    cases = {
        'no-session': self.publish_and_route('doc-nosession'),          # 手动发布，没有 ver.session
        'ended': self.publisher_doc('doc-ended', self.session_fixture('pub-ended-0001', state='ended')),
        'remote': self.publisher_doc('doc-remote', 'busy-elsewhere-01', remote=True),
    }
    for name, route in cases.items():
        p = self.page(1440, 900); p.goto(self.base + route)
        expect(p.locator('[data-article-missing]')).to_contain_text("Can't find the session that published this.")
        expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', '')
        expect(p.locator('#article-compose [type=submit]')).to_be_disabled()
    # 旧版本连它自己那一版的发布者
    self.session_fixture('pub-v1-000001'); self.session_fixture('pub-v2-000001')
    route = self.publisher_doc('doc-two-pubs', 'pub-v1-000001'); self.publisher_doc('doc-two-pubs', 'pub-v2-000001')
    p = self.page(1440, 900); p.goto(self.base + route + '?v=1')
    expect(p.locator('[data-article-switch]')).to_have_attribute('data-session-id', 'pub-v1-000001')

def test_publishing_message_has_doc_reference(self):
    route = self.publisher_pair('doc-pub-000003')
    p = self.page(1440, 900); p.goto(self.base + route)
    ref = p.locator('#article-rail .article-messages a.fp-doc-ref')
    expect(ref).to_have_count(1); self.assertIn('viewing now', ref.inner_text())

def test_project_ambiguous_shows_plain_message(self):
    # 同一个项目名、两个不同文件夹各发一篇（照 projectConversationContext 的 project_ambiguous 条件造数据）
    ...
    expect(p.locator('[data-article-missing]')).to_contain_text("Can't find the session that published this.")
    p.locator('[data-article-details]').click()
    expect(p.locator('[data-article-session-detail]')).to_contain_text('folder')
```

需要在底座里补两个工具方法：
- `publish_and_route(slug)`：照常发布，返回路由；
- `publisher_doc` 对同一个 slug 第二次调用时，发的是 v2，并把 v2 的 `session` 写成新给的会话。

- [ ] **Step 2：运行，确认失败；实现；跑全部测试**

`test/ui-review.py`、`test/ui-redesign.py` 里文章会话那些测试（发送、草稿、附图、重试、Codex 引导）必须全部原样通过，只允许把「点 Codex / Claude 标签」改成「通过 `[data-article-switch]` 选会话」。

**Task 0 补充：以下四个测试测的就是被删掉的行为，不能只改点击，要换成测新行为的测试**（提交说明里写清换了哪几个）：
- `test_project_current_conversation_is_shared_across_articles`：按项目共享当前会话，现在改成按文档记，换成 `test_choosing_another_session_sticks_to_this_document_only`（本任务 Step 1 已有）；
- `test_project_auto_follows_current_without_retargeting_an_edited_question`：「自动跟随」整个删掉，换成「发布者会话不变，编辑中的问题不会被改目标」；
- `test_conversation_picker_shows_target_and_detailed_live_options`、`test_open_conversation_picker_keeps_target_and_keyboard_focus_during_live_updates`：「跟随当前会话」那个选项没了，选择器里的断言改成发布者那一行加其余会话，焦点和实时更新的断言保留。
- 另有十几个测试只是点 `[data-article-agent]` 切工具（清单见 Task 6 Step 2），在 Task 7 里接上选择器以后改成选会话。

- [ ] **Step 3：提交，发里程碑**

```bash
git add -A && git commit -m "Document conversation defaults to the publishing session; plain missing-session message"
mydash publish <scratchpad>/shots-task-7 --title "第二轮改版进度" --slug redesign-round2-progress --note "文档页：项目栏、工具栏、版本浮层、会话栏默认连发布者"
```

---

### Task 8：列表——行样式、「全部 / 未读 / 已处理」原地切换、「已处理」视图、修撑宽

**模型：** 实现 Sonnet high；审查 Opus high。

**Files:**
- Create: `lib/listview.mjs`、`static/listview.js`、`test/listview.mjs`
- Modify:
  - 服务端：
    - `lib/views.mjs`：`homePage`、`projectPage` 接受 `{ view, kind }`；`listTools` 里的 `[data-show]` 按钮换成 `viewSwitch`；`recordsSection`、`promptRecords` 并进 `doneList`；`typeLabel` 改成纯灰字；归档视图的副标题；新增 `monthDay`；
    - `lib/arrivals.mjs`：`boardRow`、`boardHead`、`arrivalsBoard` 的日分组标题；`projectTabs` 里「记录」改指 `?view=done`；
    - `server.mjs`：`/` 和 `/p/<project>` 解析 `?view=` 和 `?kind=`；`?tab=records` 返回 302 到 `?view=done`。
  - 前端：
    - `static/app.js`：删掉 `showMode`、`mydash.show`，以及 `[data-show]` 的绑定；`applyFilter` 只管类型和来源；监听 `mydash:list-replaced` 事件，重新绑定列表；
    - `static/arrivals.css`、`lib/locales/zh.mjs`。
  - 测试：
    - `test/ui-round2.py`、`test/listview.mjs`；
    - `package.json` 的 `scripts.test`：在 `test/needs.mjs` 后面加 `test/listview.mjs`；
    - `test/smoke.sh`：五处 `?tab=records` 改成 `?view=done`；
    - `test/design-shots.py`：`project-records` 改成 `/p/test?view=done`；
    - `test/ui-redesign.py`：`test_unread_is_a_dot_not_a_count` 里的选择器。

**Interfaces:**
- Consumes：`projectChip()`（Task 1）。
- Produces（`lib/listview.mjs`）：
  - `parseView(searchParams): { view: 'all'|'unread'|'done', kind: ''|'approval'|'todo'|'prompt'|'decision' }`。认不出的值一律回到 `all` 和空字符串。
  - `viewCounts(allItems, { project = null } = {}): { all, unread, done }`，口径按规范第 6 节：
    - `all`：这个范围里没有归档的条目数；
    - `unread`：没有归档、而且没读过的条目数；
    - `done`：下面 `doneEntries` 的条数。
  - `doneEntries(allItems, { project = null, kind = '' } = {}): DoneEntry[]`：
    - `DoneEntry` 的结构是 `{ kind, id, project, title, at, href, state, label }`；
    - 包括四类：
      - 状态不是 `pending` 的审批单（`state` 取 `approvalStatus` 的状态）；
      - 全部勾完的待办；
      - 状态不是 `pending`、而且 `promptVisible` 的提问；
      - `readWorkflow(project).decisions` 里的决策（首页时汇总全部项目）；
    - 按 `at` 从新到旧排。
  - `viewSwitch({ base, view, counts }): string`：
    - 输出 `<nav class="fp-seg fp-view-seg" data-view-switch aria-label="显示">`；
    - 里面三个 `a[data-view=all|unread|done][href]`，当前那个带 `aria-current="page"`；
    - 每个后面跟 `<em>` 数字。「未读」为 0 时数字也照样显示，保持位置不动。
  - `doneList(entries, { kind, base, showProject }): string`：
    - 上面是类型筛选：`a[data-done-kind=''|approval|todo|prompt|decision]`，文字「全部 / 审批 / 待办 / 提问 / 决策」；
    - 下面每一行是 `a.rec-row[href]`，里面是图标、`span.rec-t`（`min-width: 0`，单行省略号）、状态胶囊（`ap-pill ap-<state>`，或提问用的 `pr-pill pr-<status>`），以及 `time`。
- Produces（页面）：
  - 首页和项目页的列表都包在 `<div id="fp-view" data-view>` 里，`viewSwitch` 放在 `.list-tools` 的最前面。
  - `homePage(allItems, { showArchived = false, view = 'all', kind = '' } = {})`：保留现有的 `showArchived`，以及函数开头 c9b6c80 新增的 `showSetup` / `firstUse`（它们决定要不要输出 `section.onboard-entry#finish-setup`，只在本机、非归档视图输出）。`onboard-entry` 在 `#fp-view` **之外**，所以原地切换不会换掉它；`app.js` 的 `refreshList()` 刷新后会调 `updateSetupEntry()` 重新套上「已收起」，这个调用和 `window.mydashRefreshList` 都不能删（`ui-review.py` 的三个 `test_finish_setup_*` 在调它们）。
  - 「已处理」档的四类里**不含**批注复核（c9b6c80 新增的 `comment-review`）：规范第 6 节的口径没有列它。要不要算，等控制者裁定（预检发现第五行）。
  - 「未读」档由服务端筛好，只输出未读的行。
  - 「已处理」档输出 `doneList`。
  - 空状态：
    - 「已处理」为 0：「答完的审批单、做完的待办、Agent 问过你的问题会收在这里。」
    - 项目页「未读」为 0：「这个项目都看过了。」，下面是一个按钮链接「看全部」，指向 `?view=all`；
    - 首页「未读」为 0：沿用 `All caught up.`。
- Produces（`static/listview.js`）：
  - 拦下 `[data-view-switch] a` 和 `[data-done-kind]` 的点击（只拦不带修饰键的左键）；
  - 用 `fetch(href)` 取整页，DOMParser 解析后，换掉 `#fp-view` 和 `[data-view-switch]`（数字可能变了）；
  - 用 `history.replaceState(null, '', href)` 改地址，不新增浏览记录；
  - 派发 `mydash:list-replaced` 事件；
  - 请求失败时直接 `location.href = href`。
- Produces（行样式，规范 5.1）：
  - 未读的行：链接的第一个子元素是 `i.fp-unread-dot`，画在左边的空白里，不占时间那一列；
  - 时间：`tabular-nums`；
  - 项目：`.fp-col-proj` 是 `projectChip` 加名字；
  - 标题：`.fp-board-name`，未读的行用 600 字重；
  - 类型：`.fp-board-type` 是纯灰字（方案 / 汇报 / 文档），没有 `.cat` 的颜色；
  - 版本：`.fp-col-ver` 是灰字；
  - 来源：`.fp-col-source` 是 14px 的工具图标，加 `.fp-vh` 的工具全名，`title` 也写全名；
  - 摘要行 `.fp-board-ex` 不再显示，内容仍留在 `data-search` 里；
  - 日分组标题：`h2.fp-day-h` 写「今天 12月11日 周五」，右边 `em.fp-day-n` 写份数。首页今天那一组也有标题。
- 归档视图（`/?archived=1`）的副标题：
  - 写「N 份 · 超过 D 天没看的会自动归档」，D 取 `autoArchiveDays()`；
  - D 为 0 时只写「N 份」。

- [ ] **Step 1：写失败的单元测试 `test/listview.mjs`**

照 `test/needs.mjs` 的写法，用临时 `MYDASH_HOME` 和 `setNavSource`、`setTodosSource`、`setResponsesSource`、`setReadSource` 造数据：
- 2 篇普通文档，1 篇已读、1 篇未读；
- 1 篇已归档、未读的文档；
- 1 张已提交的审批单，1 张待处理的审批单；
- 1 份全勾完的待办，1 份没勾完的待办；
- 1 条已答的提问，1 条待答的提问；
- 写一个 workflows 状态文件，里面有 1 条决策。

```js
test('counts follow the spec', () => {
  assert.deepEqual(viewCounts(items, { project: 'alpha' }), { all: 6, unread: 3, done: 4 });
});
test('done entries are approvals, finished to-dos, answered prompts and decisions, newest first', () => {
  assert.deepEqual(doneEntries(items, { project: 'alpha' }).map(e => e.kind).sort(), ['approval', 'decision', 'prompt', 'todo']);
  assert.deepEqual(doneEntries(items, { project: 'alpha', kind: 'todo' }).map(e => e.kind), ['todo']);
});
test('parseView falls back to all', () => {
  assert.deepEqual(parseView(new URLSearchParams('view=nope&kind=x')), { view: 'all', kind: '' });
});
```

上面这组数据里，`all` 不算已归档的那 1 篇，算上其余 6 条；`unread` 的 3 是没读过的普通文档和两张单子。实现者按实际造出的数据核对这两个数，并在测试里写一行注释说明怎么算出来的。

- [ ] **Step 2：写失败的界面测试，加到 `test/ui-round2.py`**

```python
def test_project_view_switch_is_in_place(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test')
    p.evaluate("window.__noReload = 1; document.querySelector('#side').dataset.keep = '1'")
    n = p.evaluate('history.length')
    p.locator('[data-view-switch] a[data-view=done]').click()
    p.wait_for_function("location.search === '?view=done'")
    self.assertEqual(p.evaluate('history.length'), n)
    self.assertEqual(p.evaluate('window.__noReload'), 1)
    self.assertEqual(p.locator('#side[data-keep="1"]').count(), 1)
    self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')
    self.assertGreater(p.locator('#fp-view .rec-row').count(), 0)

def test_view_survives_reload_and_back(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/test')
    p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
    p.locator('#fp-view .rec-row').first.click(); p.wait_for_load_state()
    p.go_back(); p.wait_for_url('**/p/test?view=done')
    self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')
    p.reload(); self.assertEqual(p.locator('[data-view-switch] [aria-current=page]').get_attribute('data-view'), 'done')

def test_home_view_switch_counts_and_in_place(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    nums = p.locator('[data-view-switch] a em').all_inner_texts()
    self.assertEqual(len(nums), 3); self.assertTrue(all(x.isdigit() for x in nums))
    p.locator('[data-view-switch] a[data-view=unread]').click(); p.wait_for_url('**/?view=unread')
    self.assertEqual(p.locator('#fp-view .fp-board-row[data-unread="0"]').count(), 0)

def test_done_view_has_no_horizontal_scroll(self):
    self.publish('records-long', '# ' + LONG_TITLE * 4 + '\n\n- [x] Done', 'todo', 'test')
    for w, h in ((390, 844), (1440, 900)):
        p = self.page(w, h); p.goto(self.base + '/p/test?view=done')
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), w)
        expect(p.locator('.rec-row', has_text=LONG_TITLE).first).to_be_visible()

def test_view_switch_works_without_script(self):
    p = self.no_js_page(1440, 900); p.goto(self.base + '/p/test')
    p.locator('[data-view-switch] a[data-view=done]').click(); p.wait_for_url('**?view=done')
    p.locator('[data-done-kind=todo]').click(); p.wait_for_url('**kind=todo')
    self.assertGreater(p.locator('.rec-row').count(), 0)

def test_records_tab_redirects_to_done(self):
    status, headers, _ = self.get('/p/test?tab=records', follow=False)
    self.assertEqual((status, headers['Location']), (302, '/p/test?view=done'))

def test_unread_empty_state_offers_see_all(self):
    self.publish('all-read-1', '# All read', 'report', 'delta')      # 专用项目，不影响别的测试里的未读数
    self.post('/api/read-all', {'project': 'delta'})
    p = self.page(1440, 900); p.goto(self.base + '/p/delta?view=unread')
    expect(p.locator('#fp-view')).to_contain_text('You have read everything in this project.')
    p.locator('#fp-view a[href$="?view=all"]').click(); p.wait_for_url('**view=all')

def test_rows_follow_the_spec(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    row = p.locator('.fp-board-row').first
    self.assertEqual(row.locator('.fp-col-proj .fp-pc').count(), 1)
    self.assertEqual(p.locator('.fp-board-row .cat, .fp-board-ex:visible').count(), 0)
    self.assertEqual(row.locator('.fp-col-source svg').count(), 1)
    self.assertRegex(p.locator('.fp-day-h').first.inner_text(), r'Today')
    self.assertTrue(p.locator('.fp-day-n').first.inner_text().isdigit())
```

- [ ] **Step 3：运行，确认失败；实现**

- 用 `projectTabs` 的项目页，这一任务里标签照旧，只把「记录」的 href 改成 `?view=done`，`current` 跟着 `view === 'done'`。
- `recordsSection` 和 `promptRecords` 的内容并进 `doneEntries` 和 `doneList`。状态胶囊的 class 名不变，smoke 里查 `ap-pill ap-submitted` 这几条的语义不变，只换网址。
- 局域网设备看到的 `doneList` 和本机一样，都只是链接。

- [ ] **Step 4：跑全部测试，提交**

```bash
git add -A && git commit -m "All / Unread / Done switch in place on home and project pages; rows per round 2; fix wide records"
```

---

### Task 9：项目页标题区和 ⋯ 菜单；决策、交付包、模板套上项目外壳

**模型：** 实现 Sonnet；审查 Sonnet high。

**Files:**
- Modify:
  - 服务端：
    - `lib/views.mjs`：`projectPage` 的标题区和菜单；
    - `lib/arrivals.mjs`：删掉 `projectTabs`；
    - `lib/workflow-views.mjs`：`workflowPage`、`packageOwnerPage`；
    - `lib/decision-views.mjs`、`lib/template-views.mjs`、`lib/handoff-views.mjs`、`lib/version-review-views.mjs`：删掉「返回项目」链接，改传 `section`；
    - `lib/comment-review-views.mjs`（c9b6c80 新增）：`commentReviewPage()` 也调 `workflowPage()`，对应路由 `GET /workflow/<项目>/comment-review?slug=&v=`（带可选的 `change=`）。它没有「返回项目」链接，只要传 `section: t('Comment reviews')`；`workflowPage` 的签名向后兼容（第四个参数可选），不用改它的调用方式，也不要动页面里的 `[data-comment-review]`、`[data-work-form=comment-review]`、`#review-quote`；
    - `server.mjs`：`/api/archive` 支持整项目；交付包路由传 `q.get('new')`。
  - 前端：`static/app.js`（整项目归档的确认）、`static/pages.css`、`static/workflows.css`、`lib/locales/zh.mjs`。
  - 测试：`test/ui-round2.py`、`test/ui-workflows.py`（第 112、148 行附近点 `.fp-tabs` 的地方）、`test/ui-redesign.py`（`test_project_page_tabs_reach_workflows`）、`test/smoke.sh`（整项目归档加一条）。

**Interfaces:**
- Consumes：`projectChip()`、`viewSwitch()`（Task 8）、`readWorkflow()`（现有）。
- Produces：
  - 项目页标题区 `.proj-head`：
    - 左边：`projectChip` 加 `h1.proj-title`。
    - 下面一行 `p.page-sub`：
      - 「N 份 · 最近更新 <time data-rel>」；
      - 有生效的决策时，加 `a.fp-decisions-link[href=/workflow/<p>/decisions]`，文字「已定决策 N」，N 为 0 时不出现；
      - 已静音时加「已静音」。
    - 右边：置顶按钮，加「⋯」`#proj-menu`。菜单依次是：
      1. 改名（`.rename`）；
      2. 静音（`.mute-btn`）；
      3. `a[data-proj-act=packages][href=/workflow/<p>/packages]`「打包分享…」，局域网设备没有；
      4. `a[data-proj-act=templates][href=/workflow/<p>/templates]`「验收模板」；
      5. `button[data-proj-act=archive]`「归档项目」。
  - `POST /api/archive` 新增一种请求体 `{ project, archived }`：
    - 对这个项目的每一个条目调用 `setArchived`，返回 `{ ok, archived, count }`；
    - 安全检查和现有写接口一样，项目不存在时返回 404。
  - 「归档项目」：先弹确认框「归档 <项目> 的 N 份？可以在已归档里找回。」，确认后调这个接口，然后跳到首页。项目的归档视图 `?archived=1` 底部加一个「全部取消归档」，用同一个接口、`archived: false`。
  - `workflowPage(project, title, body, { section = '' } = {})`：
    - `layout()` 传 `data: { project, display: dname(project) }`，让项目栏高亮当前项目；`nav: 'projects'`；
    - `phone: { back: { href: projectPath(project), label: dname(project) } }`；
    - 页面头部 `.wf-head` 里是面包屑 `nav.wf-crumbs`（`projectChip` 加项目链接，然后 `›` 和 section 名），下面是 `h1`。
  - 各工作流页面里的「返回项目」链接删掉。
  - 交付包页 `packageOwnerPage(..., { creating })`：
    - 先列出已有的交付包；
    - 列表上方是 `a.fp-btn[href=?new=1]`「新建交付包」；
    - 只有 `creating`（`?new=1`）或者 `current`（`?id=`）时才输出表单；
    - 没有交付包时，空状态写一句说明，下面放「新建交付包」按钮。
  - `projectTabs` 和 `.fp-tabs` 删掉。`/workflow/<project>/…` 的地址照旧能用。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def test_project_header_and_menu(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
    self.assertEqual(p.locator('.proj-head .fp-pc').count(), 1)
    self.assertRegex(p.locator('.proj-head .page-sub').inner_text(), r'\d+ items? · Updated')
    self.assertEqual(p.locator('.fp-tabs').count(), 0)
    p.locator('.proj-menu-btn').click()
    self.assertEqual(p.locator('#proj-menu > *').evaluate_all('es => es.map(e => e.textContent.trim())'),
                     ['Rename project', 'Mute', 'Package and share…', 'Acceptance templates', 'Archive project'])

def test_decisions_link_only_when_there_are_decisions(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/beta'); self.assertEqual(p.locator('.fp-decisions-link').count(), 0)
    # 照 test/ui-workflows.py 的 test_decision_from_comment_and_history，在 beta 上记一条决策
    ...
    p.goto(self.base + '/p/beta'); expect(p.locator('.fp-decisions-link')).to_have_text(re.compile(r'1'))

def test_workflow_pages_wear_the_project_shell(self):
    for name in ('decisions', 'packages', 'templates'):
        p = self.page(1440, 900); p.goto(self.base + f'/workflow/alpha/{name}')
        expect(p.locator('#side .side-proj[aria-current=page] .side-name')).to_have_text('alpha')
        expect(p.locator('.wf-crumbs a').first).to_have_text('alpha')
        self.assertEqual(p.get_by_text('Back to project').count(), 0)

def test_comment_review_page_wears_the_project_shell(self):
    # c9b6c80 新增的 /workflow/<项目>/comment-review，同样套项目外壳，面包屑带「批注复核」
    made = self.comment_review('zeta', 'review-shell-doc')
    p = self.page(1440, 900); p.goto(self.base + made['href'])
    expect(p.locator('#side .side-proj[aria-current=page] .side-name')).to_have_text('zeta')
    expect(p.locator('.wf-crumbs a').first).to_have_text('zeta')
    expect(p.locator('.wf-crumbs')).to_contain_text('Comment reviews')
    expect(p.locator('[data-comment-review]')).to_have_count(1)
    p.get_by_role('button', name='Confirm', exact=True).click()      # 页面里的表单照常能用
    p.get_by_text('Confirmed', exact=True).wait_for()

def test_packages_lists_first_new_is_a_button(self):
    p = self.page(1440, 900); p.goto(self.base + '/workflow/alpha/packages')
    self.assertEqual(p.locator('form[data-work-form=package]').count(), 0)
    p.get_by_role('link', name='New delivery package').click(); p.wait_for_url('**new=1')
    expect(p.locator('form[data-work-form=package]')).to_be_visible()

def test_archive_project_from_menu(self):
    self.publish('arch-1', '# One', 'report', 'gamma'); self.publish('arch-2', '# Two', 'report', 'gamma')
    p = self.page(1440, 900); p.goto(self.base + '/p/gamma')
    p.once('dialog', lambda d: d.accept())
    p.locator('.proj-menu-btn').click(); p.locator('[data-proj-act=archive]').click()
    p.wait_for_url(self.base + '/')
    p.goto(self.base + '/p/gamma?archived=1'); self.assertEqual(p.locator('.fp-board-row').count(), 2)
```

`test_workflow_urls_still_work`：用 `self.get` 请求 `/workflow/alpha/decisions`、`/packages`、`/templates`、`/handoff`，以及一个 `compare` 链接和 `comment_review()` 造出来的复核页（`made['href']`），都要返回 200。

- [ ] **Step 2：改旧测试**

- `test/ui-workflows.py` 里点 `.fp-tabs` 的「Packages」的地方，改成：先点 `.proj-menu-btn`，再点「Package and share…」，然后点「New delivery package」。后面的断言不变。
- `test/ui-redesign.py` 的 `test_project_page_tabs_reach_workflows` 删掉，由 `test_project_header_and_menu` 和 `test_workflow_pages_wear_the_project_shell` 接替。
- `test/smoke.sh` 加一条：`POST /api/archive {project}` 不带 `X-Mydash` 时返回 403。

- [ ] **Step 3：运行，确认失败；实现；跑全部测试，提交**

```bash
git add -A && git commit -m "Project header and menu; decisions, packages and templates inside the project shell"
```

---

### Task 10：「需要你」拆成两组、角标口径、已答的单子

**模型：** 实现 Sonnet high；审查 Opus high。

**Files:**
- Modify:
  - 服务端：
    - `lib/needs.mjs`：新增 `needsGroups`、`waitingCount`、`SHELVE_DAYS`；
    - `lib/arrivals.mjs`：`needsBand` 换成 `needsSection`，新增 `projectNeedsLine`，`needsPage` 分组；
    - `lib/views.mjs`：`layout()` 的标题、`fp-needs` 和角标改用 `waitingCount`；`projectColumn` 的 `data-needs`；`homePage`、`projectPage` 调新函数；`approvalForm` 已答的样子；`promptPage` 已答的样子；新增 `monthDay`，如果 Task 8 没加的话。
  - 前端：
    - `static/triage.js`：J/K 只在「Agent 在等你」和展开了的待办之间移动；
    - `static/triage.css`、`static/app.css`（审批单已答的样式）、`lib/locales/zh.mjs`。
  - 测试：
    - `test/needs.mjs`、`test/ui-round2.py`；
    - `test/fixtures/prompt-page/answered.html`：用 `UPDATE_PROMPT_SNAPSHOTS=1` 重新生成，**只允许这一个文件变**；
    - `test/ui-redesign.py`：`test_home_leads_with_needs_band_then_arrivals`、`test_needs_band_shows_three_and_total`、`test_empty_install_home`、`test_home_band_links_to_needs_with_everything`、`test_keyboard_triage`；
    - `test/smoke.sh`：查 `class="fp-needs-h"` 的那几条。

**Interfaces:**
- Consumes：`needsYouItems()`（现有，`/needs` 的筛选仍然用它）、`canAnswerInline`、`promptFormHtml`（现有）。
- Produces：
  - `SHELVE_DAYS = 14`。
  - `needsGroups(allItems, { project = null, now = Date.now() } = {}): { waiting, todos, shelved }`，三组都是 `NeedsItem[]`：
    - `waiting`：提问（问题、计划确认、权限确认）、待处理的审批单，以及待复核的批注（`kind: 'comment-review'`，c9b6c80 新增，`needsYouItems` 已经会产出它，`NEEDS_KIND` 里也有）。**批注复核归 `waiting` 是 Task 0 暂定的写法，待控制者裁定**（预检发现第五行）：它是 agent 改完请你确认的，和审批单同类。要改归 `todos` 的话，只改这一处，再把下面 `waitingCount` 的数字和 `test_comment_review_is_listed_with_agents_waiting` 里的位置跟着改；
    - `todos`：设置卡，加上 `at` 在 14 天以内的待办；
    - `shelved`：`at` 超过 14 天的待办。
  - `waitingCount(items = navItems()): number` 等于 `needsGroups(items).waiting.length`。下面这些数字都改用它：
    - 页面 `<title>` 的「(N)」；
    - `<meta name="fp-needs">`；
    - 图标栏和底部标签栏的角标；
    - 主屏幕图标的角标；
    - `#side[data-needs]`。
  - `needsSection(allItems, { keys = false } = {})`，放在首页：
    - 两组都是 0 时返回空字符串，整块不显示；
    - 「Agent 在等你」：`<section data-section="waiting" class="fp-wait-card">`。
      - 标题是「Agent 在等你」，后面跟 `em.fp-wait-n`（橙色文字 `--fp-signal-ink`）；
      - 列表沿用 `needsRow`，能原地作答的照旧可以原地作答；
      - 这是首页唯一一张带边框的卡片。
    - 「你的待办」：`<details id="fp-todos" data-section="todos" class="fp-todos">`，默认折叠。**必须带 `id`**：`app.js` 的 `refreshList()` 靠 `details[id]` 记住展开状态，每次原地勾选后都会刷新，没有 id 的话折叠行会自己合上。
      - `summary` 写「你的待办 N · 最早 10/28 ›」，日期用 `monthDay` 输出 M/D，取 `todos` 和 `shelved` 里最早的那个；
      - 展开后是待办行，可以原地勾选，沿用现有的 `todoForm`；
      - 最后是嵌套的 `<details id="fp-shelved" class="fp-shelved">`「搁置 N」。
  - `projectNeedsLine(allItems, project)`：项目页上只占一行的 `div.fp-needs-line`。
    - 写「需要你 N」、第一项的标题链接（优先取 `waiting`），以及 `a[href=/needs?project=<p>]`「全部 ›」；
    - N 为 0 时返回空字符串。
  - `needsPage`：分成「Agent 在等你」「你的待办」「搁置」三个 `section[data-section=waiting|todos|shelved]`，各自带 `h2` 和数字。三组总是都输出，空的那组只写一行「没有」。现有的类型筛选、项目筛选和快捷键保留。
  - **外层 `section[data-section=needs-all]` 和它的 `aria-label="Needs you"`（region 名）保留**，三个分组 section 放在它里面。`ui-review.py` 里 c9b6c80 新增的两个批注复核测试用 `get_by_role('region', name='Needs you')` 找「N comments to review」链接。
  - 类型筛选的 `kind=comment-review` 保留（`NEEDS_KIND`），两个测试走的是 `/needs?project=<p>&kind=comment-review`；筛选后三个分组照常输出，只是内容被筛过。
  - 批注复核那一行沿用 `needsRow` 的 `comment-review` 分支（只是链接，不能原地处理，也没有 `data-inline`）。
  - 已答的审批单（`approvalState` 不是 `pending`）：
    - 表单最上面是 `p.ap-answered`：「你在 12/10 答了」，日期用 `monthDay`；
    - 选中的项带 `.is-chosen`：中性底色 `--fp-sel`，前面一个勾号图标，不用任何 `--fp-signal*`。
  - 已答的提问（`p.status !== 'pending'`）：
    - 页面上半部分是 `p.pr-answered-summary`，写成一句结论：
      - 有选择题答案时：「你选了：<答案>（在 <工具> 里答的，14:06）」，`status === 'answered'` 时把「在 <工具> 里」换成「在这里」；
      - 计划确认和权限确认，沿用现有的那几句（批准了计划、要求修改、允许了、拒绝了）；
    - 原来的表单放进 `<details class="pr-original"><summary>原题</summary>…</details>`，默认折叠。

- [ ] **Step 1：写失败的测试**

`test/needs.mjs`：

```js
test('needsGroups splits waiting, to-dos and shelved', () => {
  const old = meta('td-old', 'todo'); old.updated = new Date(Date.now() - 20 * 86400000).toISOString();
  todos['td-old'] = [{ key: 'a', done: false }];
  const g = needsGroups([...items, old]);
  assert.deepEqual(g.waiting.map(x => x.kind).sort(), ['approval', 'prompt', 'prompt']);
  assert.deepEqual(g.todos.filter(x => x.kind === 'todo').map(x => x.id), ['alpha/td-open']);
  assert.deepEqual(g.shelved.map(x => x.id), ['alpha/td-old']);
});
test('title and badge count only what agents wait on', () => {
  assert.equal(waitingCount(items), 3);
  assert.match(views.homePage(items), /<title>\(3\) /);
  assert.match(views.homePage(items), /<meta name="fp-needs" content="3">/);
});
```

`test/ui-round2.py`：

```python
def test_home_needs_split_card_and_collapsed_todos(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    card = p.locator('[data-section=waiting]'); expect(card).to_be_visible()
    todos = p.locator('details[data-section=todos]')
    self.assertFalse(todos.evaluate('e => e.open'))
    self.assertRegex(todos.locator('summary').inner_text(), r'Your to-dos \d+ · earliest \d+/\d+')
    bordered = p.evaluate("""() => [...document.querySelectorAll('#main *')].filter(e => {
        if (e.closest('button, input, select, textarea, kbd, code, pre, dialog, .fp-pop')) return false;
        const s = getComputedStyle(e); return ['Top','Right','Bottom','Left'].every(k => parseFloat(s['border' + k + 'Width']) > 0) && parseFloat(s.borderRadius) > 0;
      }).map(e => e.dataset.section || e.className)""")
    self.assertEqual(bordered, ['waiting'])

def test_todos_tick_inline_inside_the_collapsed_row(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    p.locator('details[data-section=todos] > summary').click()
    item = p.locator('[data-section=todos] .fp-needs-item[data-kind=todo]').first
    item.locator('[data-expand]').click(); item.locator('input[type=checkbox]').first.check()
    p.reload(); p.locator('details[data-section=todos] > summary').click()
    item = p.locator('[data-section=todos] .fp-needs-item[data-kind=todo]').first; item.locator('[data-expand]').click()
    self.assertTrue(item.locator('input[type=checkbox]').first.is_checked())

def test_needs_section_absent_when_nothing_waits(self):
    p = self.page(1440, 900); p.goto(self.base_empty + '/')
    self.assertEqual(p.locator('[data-section=waiting], [data-section=todos]').count(), 0)

def test_rail_badge_counts_agent_waiting_only(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    waiting = p.locator('[data-section=waiting] .fp-needs-item').count()
    self.assertEqual(p.locator('.fp-rail [data-needs-badge]').inner_text(), str(waiting))

def test_needs_page_groups(self):
    p = self.page(1440, 900); p.goto(self.base + '/needs')
    self.assertEqual(p.locator('main section[data-section] h2').count(), 3)
    expect(p.get_by_role('region', name='Needs you')).to_be_visible()      # c9b6c80 的测试靠这个 region 名

def test_comment_review_is_listed_with_agents_waiting(self):
    made = self.comment_review('zeta', 'review-needs-doc')
    p = self.page(1440, 900); p.goto(self.base + '/needs?project=zeta&kind=comment-review')
    row = p.get_by_role('region', name='Needs you').locator('[data-section=waiting] [data-kind=comment-review]')
    expect(row).to_have_count(1); expect(row.get_by_role('link')).to_contain_text('comment to review')
    row.get_by_role('link').click(); p.wait_for_url('**/comment-review?**')

def test_answered_approval_is_neutral(self):
    self.publish('approval-answered', '# Answered\n\n' + self.approval(), 'approval', 'test')
    # 照 test/ui-review.py 里提交审批单的写法答完它（不要动 approval-item，Task 4、5 的测试还要用它的文本框）
    ...
    p.goto(self.base + '/p/test/approval-answered')
    expect(p.locator('.ap-answered')).to_contain_text('You answered on')
    chosen = p.locator('.is-chosen').first
    bg = chosen.evaluate('e => getComputedStyle(e).backgroundColor')
    self.assertNotIn(bg, ('rgb(238, 90, 36)', 'rgb(194, 65, 12)', 'rgb(180, 64, 15)'))

def test_answered_prompt_collapses_to_a_sentence(self):
    pid = self.add_prompt('test', 'question')
    self.post(f'/api/prompts/{pid}/answer', {'answers': {'Which route?': 'A'}})
    p = self.page(1440, 900); p.goto(self.base + f'/prompts/{pid}')
    expect(p.locator('.pr-answered-summary')).to_contain_text('You chose: A')
    self.assertFalse(p.locator('details.pr-original').evaluate('e => e.open'))
```

- [ ] **Step 2：改旧测试**

- `test/ui-redesign.py`：
  - `test_home_leads_with_needs_band_then_arrivals`：顺序改成 `['waiting', 'todos', 'pinned', 'arrivals']`，没有的段不算。取顺序的 `map(s => s.dataset.section)` 后面保留 Task 1 加的 `.filter(Boolean)`：首页的 `section.onboard-entry` 没有 `data-section`，而且它在这些段之前；
  - `test_needs_band_shows_three_and_total`：由 `test_home_needs_split_card_and_collapsed_todos` 接替；
  - `test_empty_install_home`：`.fp-needs-none` 的那几句，改成断言整块不存在，空状态 `.fp-empty` 的断言保留；
  - `test_home_band_links_to_needs_with_everything`：改成「Agent 在等你」标题里的链接；
  - `test_keyboard_triage`：J/K 的断言保留，作用范围换成「Agent 在等你」。
- `test/smoke.sh` 里查 `class="fp-needs-h"` 的，改成查 `data-section="waiting"`。
- `test/needs.mjs` 里 `page title shows needs-you count, not unread` 的预期数字，改成 `waitingCount`。注意这个文件里 `needsYouItems` 对批注复核是直接 `readResponses()` 读盘，**不走** `views.setResponsesSource`，所以单元测试里没法用内存数据造复核；复核的归类只用上面的界面测试 `test_comment_review_is_listed_with_agents_waiting` 来测。
- `test/ui-review.py` 里 c9b6c80 新增的 `test_markdown_comment_reviews_close_the_loop_across_versions` 和 `test_markdown_review_notification_is_once_per_batch_and_failure_keeps_it_actionable`：不用改，但本任务做完必须通过（它们依赖上面说的 region 名、`kind=comment-review` 筛选、行里的「N comments to review」链接文字）。

- [ ] **Step 3：运行，确认失败；实现**

改完 `promptPage` 以后，运行：

```bash
UPDATE_PROMPT_SNAPSHOTS=1 node --test test/needs.mjs && git diff --stat test/fixtures/prompt-page/
```

预期：只有 `answered.html` 变了。其余八个快照有任何变化，都说明改动影响了待答的提问页，要先修好。

- [ ] **Step 4：跑全部测试，提交，发里程碑**

`python test/ui-review.py` 和 `node --test test/codex-native-prompts.mjs test/codex-questions.mjs` 也要通过。

```bash
git add -A && git commit -m "Needs you split into agents waiting and your to-dos; neutral answered forms"
mydash publish <scratchpad>/shots-task-10 --title "第二轮改版进度" --slug redesign-round2-progress --note "首页和项目页：原地切换、需要你拆两组"
```

---

### Task 11：手机

**模型：** 实现 Sonnet high；审查 Sonnet high。

**Files:**
- Modify:
  - `lib/views.mjs`：`homePage`、`projectPage`、`itemPage`、`settingsPage` 的 `phone` 参数；
  - `lib/articleviews.mjs`：`contentsTabs` 只留目录一层，`docSheets`；
  - `lib/shell.mjs`：`tabBar` 的颜色；
  - `static/shell.css`、`static/doc.css`、`static/arrivals.css`、`static/doc-tools.js`（<1024px 时版本浮层用底部弹层）、`lib/locales/zh.mjs`；
  - 测试：
    - `test/ui-round2.py`；
    - `test/ui-redesign.py` 的手机测试：`test_phone_top_bar_back_title_and_more`、`test_phone_top_bar_keeps_pin_and_share`、`test_phone_toc_sheet_sizes_to_its_list`、`test_phone_doc_bar_opens_sheets`、`test_phone_touch_targets_are_at_least_40px`、`test_touch_rows_keep_a_one_tap_pin`。

**Interfaces:**
- Consumes：`phoneBar()`（Task 2）、`#cmdk`（Task 4）、`#fp-ver-pop`（Task 6）、`#proj-menu`（Task 9）。
- Produces：
  - 各页的手机顶栏：
    - 首页：左边是品牌，右边 `a.fp-phone-search[href=/search][data-search-open]`（搜索图标）；
    - 项目页：`back` 是「‹ 项目」，指向 `/#side`（打开项目列表），右边是置顶按钮和「⋯」。项目菜单只输出一份，手机上的「⋯」用 `aria-controls=proj-menu` 打开同一个菜单；
    - 文档页：`back` 是「‹ <项目名>」，右边是 `[data-tool=share]` 和 `[data-tool=more]`；工具栏里其他按钮在手机上不显示；
    - 工作流页：`back` 是「‹ <项目名>」（Task 9 已经给了）；
    - 会话页：Task 3 已经给了。
  - 底部标签栏：到达、需要你、会话、项目四格（会话功能关着时三格），用新颜色：底 `--fp-side`，当前格 `--fp-ink`，其余 `--fp-ink-2`。
  - 首页和项目页的列表行，在 <1024px 时排成两行：
    - 第一行是标题；
    - 第二行是 `projectChip`、项目、`v2`、来源，时间靠右；
    - 行尾的图钉保留，和标题之间至少隔 12px。
  - 文档页：
    - 底部工具栏 `.fp-doc-bar` 三格：目录、批注、问 <工具>；
    - 目录弹层只有一层，`contentsTabs` 不再输出「清单与交接」那个分段，验收清单和交接卡在「⋯」里；
    - 点元信息的「v2 ▾」，从底部弹出 `#fp-ver-pop`（`.fp-sheet` 样式，圆角 14）。
  - 「完成设置」条和对话框（`static/app.css` 里的 `.onboard-entry`、`.onboarding-dialog`，c9b6c80 新增）：<1024px 时同样套这一组字号和 34 / 40px 控件规则，不新增样式文件；对话框里的 `select`、`textarea` 不小于 16px。
  - 字号：
    - 正文界面 `--fp-tm-ui`（13.5）、元信息 `--fp-tm-meta`（12.5）、列表标题和输入框 `--fp-tm-body`（16）、页面标题 `--fp-tm-title`（24）、阅读正文 17px；
    - 控件画成 34px 高，点按区域不小于 40px。

- [ ] **Step 1：写失败的测试，加到 `test/ui-round2.py`**

```python
def test_phone_doc_top_bar(self):
    p = self.page(390, 844); p.goto(self.base + self.DOC)
    bar = p.locator('.fp-phonebar')
    expect(bar.locator('.fp-phonebar-back')).to_contain_text('alpha')
    for tool in ('share', 'more'): expect(bar.locator(f'[data-tool={tool}]')).to_be_visible()
    self.assertEqual(p.locator('#side:visible').count(), 0)

def test_phone_project_top_bar(self):
    p = self.page(390, 844); p.goto(self.base + '/p/alpha')
    bar = p.locator('.fp-phonebar')
    expect(bar.locator('.fp-phonebar-back')).to_contain_text('Projects')
    expect(bar.locator('.pin-btn')).to_be_visible(); bar.locator('[aria-controls=proj-menu]').click()
    expect(p.locator('#proj-menu')).to_be_visible()

def test_phone_home_search_icon_opens_full_screen_search(self):
    p = self.page(390, 844); p.goto(self.base + '/')
    p.locator('.fp-phonebar .fp-phone-search').click()
    box = p.locator('#cmdk').bounding_box()
    self.assertGreaterEqual(box['width'], 390 - 1); self.assertGreaterEqual(box['height'], 844 - 1)

def test_phone_rows_two_lines_time_right(self):
    p = self.page(390, 844); p.goto(self.base + '/')
    row = p.locator('.fp-board-row').first
    t, title = row.locator('time').bounding_box(), row.locator('.fp-board-name').bounding_box()
    self.assertGreater(t['y'], title['y'] + title['height'] - 2)   # 时间在第二行
    self.assertGreater(t['x'], 390 / 2)                            # 靠右
    self.assertLessEqual(self.overflow_x(p), 0)

def test_phone_toc_sheet_has_one_layer(self):
    p = self.page(390, 844); p.goto(self.base + self.DOC)
    p.locator('.fp-doc-bar [data-sheet=toc]').click()
    self.assertEqual(p.locator('.fp-doc-seg:visible, [data-doc-seg]:visible').count(), 0)

def test_phone_version_sheet_from_meta(self):
    p = self.page(390, 844); p.goto(self.base + '/p/test/two-versions')
    p.locator('[data-ver-open]').click()
    box = p.locator('#fp-ver-pop').bounding_box()
    self.assertAlmostEqual(box['y'] + box['height'], 844, delta=2)

def test_phone_onboarding_entry_and_dialog_fit(self):
    # c9b6c80 新增的首页「完成设置」条和对话框：手机上不溢出，输入控件不小于 16px（iOS 否则会放大页面）
    p = self.page(390, 844, onboarding=True); p.goto(self.base + '/')
    expect(p.locator('#finish-setup')).to_be_visible()
    self.assertLessEqual(self.overflow_x(p), 0)
    p.get_by_role('button', name='Finish setup').click()
    dlg = p.get_by_role('dialog', name='Finish setup'); expect(dlg).to_be_visible()
    box = dlg.bounding_box(); self.assertGreaterEqual(box['x'], 0); self.assertLessEqual(box['x'] + box['width'], 390)
    dlg.get_by_role('button', name='Let my agent help').click()      # 展开带 select 和 textarea 的面板
    expect(dlg.locator('textarea[data-onboard-message]')).to_be_visible()
    sizes = dlg.locator('textarea, select, input').evaluate_all('es => es.filter(e => e.getClientRects().length).map(e => parseFloat(getComputedStyle(e).fontSize))')
    self.assertTrue(sizes and min(sizes) >= 16, sizes)
    self.assertLessEqual(self.overflow_x(p), 0)

def test_phone_type_scale(self):
    p = self.page(390, 844); p.goto(self.base + '/')
    px = lambda s: p.locator(s).first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
    self.assertEqual(px('.fp-board-name'), 16); self.assertEqual(px('.fp-board-row time'), 12.5)
    self.assertTrue(23 <= px('main .page-title') <= 26)
```

- [ ] **Step 2：改旧测试**

- `test_phone_top_bar_back_title_and_more` 和 `test_phone_top_bar_keeps_pin_and_share`：选择器改成 `.fp-phonebar`。断言改成：文档页有返回、分享、「⋯」；置顶在「⋯」里。
- `test_phone_toc_sheet_sizes_to_its_list`：尺寸的断言保留，「两个分段」的断言由 `test_phone_toc_sheet_has_one_layer` 接替。
- `test_phone_touch_targets_are_at_least_40px`：保留，它测的就是点按区域。
- `test_touch_rows_keep_a_one_tap_pin`：保留，再加一句图钉和标题之间至少 12px。

- [ ] **Step 3：运行，确认失败；实现；跑全部测试，提交**

```bash
git add -A && git commit -m "Phone pass: top bars, two-line rows, one-layer contents sheet, version sheet, type scale"
```

---

### Task 12：分享阅读页换新样式，删掉网络字体

**模型：** 实现 Sonnet high；审查 Opus high（分享服务器的白名单是对公网的）。

**Files:**
- Delete: `static/fonts/` 整个目录，包括 `IBMPlexSans-Variable.woff2`、`SourceSerif4-Variable.woff2`、`GeistMono-Variable.woff2`、`noto-serif-sc.css`、`noto-serif-sc/*.woff2`、`OFL.txt`，以及目录里其他的许可证文件。
- Modify:
  - 样式：`static/ds.css`（删掉 `@font-face`）、`static/share-public.css`（页眉从 navy 换成浅色，阅读排版和工作台一样）、`static/reading.css`（如果有指向字体的规则）；
  - 工作台：`lib/views.mjs`：
    - `layout()` 删掉 `IBMPlexSans-Variable.woff2` 的预加载，以及 `noto-serif-sc.css` 的那三行；
    - 删掉 `READ_FONT_JS`，`PAGE_CSP` 里去掉它的哈希；
    - `lanAuthPage` 如果引了字体，一并删；
  - 分享页：
    - `lib/share-public-views.mjs`：删掉 `READ_FONT`、`CJK` 的字体判断、`skeleton({ readFont })` 参数、`HEAD_JS` 里挂字体的那段；`sharePdfHtml` 删掉内嵌的 `@font-face`；
    - `lib/share-server.mjs`：静态白名单里删掉 `static/fonts/` 三条正则，以及 `noto-serif-sc.css` 的地址改写；
  - 文档：`AGENTS.md` 的 `static/` 一行删掉字体说明；
  - 测试：
    - `test/share-rendering.mjs`（`fp-read-font` 那两句）；
    - `test/share-server.mjs`（字体能下载的那几句，改成断言全部 404）；
    - `test/ui-sharing.py`（`test_public_reader_masthead_and_reading_column` 里查 Source Serif 和 noto 的两句）；
    - `test/design-system.mjs`（`self-hosted fonts stay within 15 MB`）；
    - `test/smoke.sh`（「网页字体本地加载」「设计变量和界面字体先于 app.css 加载」「中文衬线分片只在文档页加载」）；
    - `test/ui-redesign.py`（`test_reading_font_sheet_does_not_block_first_paint`）；
    - `test/ui-round2.py`。

**Interfaces:**
- Consumes：Task 1 的变量和字体栈。
- Produces：
  - 分享阅读页：
    - 结构不变：`.fp-share-mast` 页眉、只读、没有工作台外壳、nonce CSP；
    - 页眉用 `--fp-side` 底、`--fp-ink` 字、底边一条 `--fp-line`；
    - 正文 17px、行高 1.85、最宽 680px，系统字体。
  - 删掉以后，`git grep -nE "IBM Plex|Source Serif|Geist|Noto Serif|noto-serif-sc|fonts/|OFL" -- . ':!docs' ':!CHANGELOG.md' ':!node_modules' ':!lib/lo-fonts.xcu' ':!lib/setup.mjs' ':!lib/office.mjs'` 应该没有输出。`lo-fonts.xcu`、`setup.mjs`、`office.mjs` 管的是 LibreOffice 的中文字体，和网页无关，不动。

- [ ] **Step 1：写失败的测试**

`test/ui-round2.py`：

```python
def test_no_webfont_is_requested(self):
    for route in ('/', self.DOC, '/prompts/' + self.question_id):
        p = self.page(1440, 900); urls = []
        p.on('request', lambda r: urls.append(r.url))
        p.goto(self.base + route); p.wait_for_load_state('networkidle')
        self.assertEqual([u for u in urls if '/fonts/' in u or u.endswith(('.woff2', '.woff', '.ttf'))], [], route)
        self.assertEqual(p.evaluate('document.fonts.size'), 0, route)
```

`test/design-system.mjs`，替换字体体积那条：

```js
test('no web fonts ship with the app', () => {
  assert.ok(!fs.existsSync(path.join(ROOT, 'static/fonts')), 'static/fonts still exists');
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => f.endsWith('.css')))
    assert.doesNotMatch(read('static/' + f), /@font-face/, f);
});
```

`test/share-rendering.mjs`：

```js
assert.doesNotMatch(html, /fp-read-font|noto-serif-sc|\.woff2/);
```

`test/share-server.mjs`：原来断言字体能下载（200）的地址，全部改成断言 404。旧的 404 列表和防目录穿越的那段保留。

`test/ui-sharing.py`：查 `document.fonts.check("17px 'Source Serif 4'")` 和 noto 样式表的那两句，改成：正文 `fontFamily` 以 `-apple-system` 开头、字号 17px、页眉背景不是 navy。

- [ ] **Step 2：运行，确认失败**

- [ ] **Step 3：实现**

照 Files 删改。分享 PDF 的 `<style>` 里，`font-family` 改用 `var(--fp-font-ui)`。

- [ ] **Step 4：跑测试**

`npm test`（包括 share-* 那几个文件）、`python test/ui-sharing.py`、`python test/share-owner-ui.py`，以及全局完成条件里的那些，都要通过。

- [ ] **Step 5：提交**

```bash
git add -A && git commit -m "Share reader on the v2 tokens; remove self-hosted web fonts"
```

---

### Task 12b：权限确认——连着 Claude App 的会话交给 App；命令写成大白话

**来源：** 用户 2026-12-11 反馈（账本 R13）：「这种问题我在 Claude 里看不到，但是在 foliopier 里能看到，而且问题是什么我还看不懂」。用户选了「放进设置让我选」。

**模型：** 实现 Sonnet high；审查 Opus high（钩子输出错一个字段就可能自动放行或把确认框吞掉）。

**背景：**
- Claude Code 会话开着「远程控制」时，钩子环境里有 `CLAUDE_CODE_BRIDGE_SESSION_ID`，值形如 `session_01…`；对应的网页是 `https://claude.ai/code/<这个值>`，手机上会打开 Claude App。
- FolioPier 的 `PermissionRequest` 钩子（`bin/agent-ask.mjs`）在等网页答复时，Claude Code 不会把这个确认框转给 Claude App，用户在手机上就看不到。
- 钩子**什么都不输出、直接退出**时，Claude Code 照常弹自己的确认框（后台子 Agent 那条路已经这么做：`watch-claude-permission`）。
- 权限页现在只给原始命令（`<pre class="code pr-input">`），用户看不懂。

**Files:**
- Create：
  - `lib/explain-command.mjs`：按规则把一次权限请求解读成大白话（不调任何模型）；
  - `test/explain-command.mjs`：解读规则的表格测试。
- Modify：
  - `bin/agent-ask.mjs`：识别远程控制会话；「交给 Claude App」时走 `watch-claude-permission` 镜像后直接退出；
  - `lib/prompts.mjs`：`createPrompt` 收 `remote`；`promptTitle` 的权限分支改用解读出的一句话；
  - `lib/views.mjs`：`promptFormHtml` 的权限分支（整页和「需要你」里的内嵌版）；`settingsPage` 加一个选项；
  - `server.mjs`：`/api/settings` 的 `prompts` 白名单加 `remote`；`POST /api/prompts` 把 `remote` 传给 `createPrompt`；
  - `static/app.js`：设置表单字段映射加 `promptsRemote: 'remote'`；
  - `static/pages.css`（或权限页现在所在的样式文件）：解读块和折叠的原始命令；
  - `lib/locales/zh.mjs`；
  - 测试：`test/ui-round2.py`、`test/smoke.sh`（钩子那几节旁边加远程控制的两条）。
- Consumes：`watch-claude-permission`（现有）、`parentAgent('claude')`（现有）、`findToolUse`（现有）。
- Produces：
  - 配置 `config.prompts.remote`：`'app'`（默认）或 `'here'`；
  - 提示记录多一个可选字段 `remote`（`session_…`，校验过）；
  - `explainPermission({ toolName, input, description, suggestions, cwd })` → `{ summary, steps, files, risks, why }`。

**行为：**

1. **识别。** 只在 `agent === 'claude'`、`kind === 'permission'`，并且 `CLAUDE_CODE_BRIDGE_SESSION_ID` 匹配 `/^session_[A-Za-z0-9]{8,64}$/` 时，算远程控制会话；不匹配就当没有，照旧。选择题和计划确认这次不动（R13 只说权限确认）。
2. **交给 Claude App（`remote` 不是 `'here'`，默认）：**
   - 钩子不输出任何东西、直接退出，Claude Code 弹自己的确认框，远程控制会把它转到 App；
   - 退出前起 `watch-claude-permission` 后台进程（和后台子 Agent 同一条路），传 `{ request: { ...request, both: false, appOnly: true, remote }, toolInput: ti, file: <子 Agent 记录或主会话记录>, ownerPid: parentAgent('claude')?.pid || 0 }`；它在记录里找到这次调用后才在网页上建一条，看到结果或会话结束就自己关掉；
   - 网页上这条：顶部是解读，下面一句「这条要在 Claude App 里批准，批准后这里会自动关掉。」，一个主按钮「在 Claude 里打开」（`https://claude.ai/code/<remote>`，`rel="noopener"`），一个小链接「改成在这里答」指向 `/settings#s-premote`；没有允许/拒绝按钮；
   - 推送照常发，正文是解读的一句话。
3. **在这里答（`'here'`）：** 和现在一样挂住等网页答复（`both: true`），请求里带上 `remote`；页面在按钮下面加一句「这条在 Claude App 里看不到，只能在这里或电脑终端里答。」和「改成交给 Claude App」的设置链接。
4. **没连远程控制的会话：** 完全照旧。
5. **安全底线：** 任何分支都不能输出 `behavior: 'allow'`，除非用户在网页上点了允许。解析失败、配置读不到、后台进程起不来，一律退回「什么都不输出、直接退出」（Claude Code 自己问），绝不当成允许。

**设置页：** 在「Claude Code 选择题和计划确认」下面加一项：
- 标签：`t('Claude Code permission prompts in sessions connected to the Claude app')`；
- 选项：`['app', t('Ask in the Claude app; just remind me here')]`、`['here', t('Ask here; the Claude app will not show them')]`；
- 说明：`t('For sessions started with Remote Control. While FolioPier holds a permission prompt, Claude Code does not pass it to the Claude app.')`；
- `id="s-premote" name="promptsRemote" data-auto`。

**大白话解读（`lib/explain-command.mjs`）：** 纯规则，输入是工具名和参数，输出：
- `summary`：一句话，「要做什么」，比如「提交 git 改动，然后推送到 GitHub」；
- `steps`：命令有多段（`&&`、`;`、`|`、换行）时每段一句，最多 6 段，多的写「还有 N 步」；
- `files`：看起来像路径的参数，去重，最多 8 个；项目文件夹（`cwd`）以外的标出来；
- `risks`：`{ level: 'high' | 'note', text }`；
- `why`：为什么问你。

规则至少覆盖：
- 开头的 `cd X &&` 变成「在 X 里」；去掉 `FOO=bar`、`timeout N`、`nohup`、`env`；`sudo` 记一条高风险。
- `git`：status、log、diff、show 是「查看」；add、commit 是「提交」；push 是「推送到远程」（风险：对外可见）；`push --force`、`push -f`、`reset --hard`、`clean -f`、`branch -D` 是高风险；pull、fetch、merge、rebase、checkout、switch、tag、worktree 各一句。
- 删除和移动：`rm`（带 `-r` 或 `-f`，或者有通配符，是高风险）、`mv`、`cp`、`mkdir`、`touch`、`ln`、`chmod`、`chown`（`-R 777` 是高风险）。
- 只读的：`cat`、`head`、`tail`、`less`、`grep`、`rg`、`find`、`ls`、`wc`、`sed -n`、`awk`、`jq`、`stat`、`du`、`ps`，都是「查看」或「查找」。`find … -delete` 和 `find … -exec rm` 是高风险。
- 改文件：`sed -i`、`perl -pi`、`tee`、`>` 和 `>>` 重定向写文件。
- 运行：`node`、`python`、`python3`、`bash`、`sh`、`zsh`、`npm`、`pnpm`、`yarn`、`npx`（`install` 是「安装依赖」，`publish` 是对外的高风险）、`make`、`brew install`、`docker`、`uv`、`pip install`。heredoc（`<<'EOF'`）写成「运行一段 X 脚本」，不展开脚本内容。
- 联网：`curl`、`wget`、`ssh`、`scp`、`rsync`（远程）、`gh` 写出主机名（风险：会联网）；`curl … | sh` 或 `| bash` 是高风险；`gh pr create`、`gh release`、`gh issue comment` 是对外可见。
- 进程和系统：`kill`、`pkill`、`killall`（后两个是高风险）、`launchctl`、`defaults write`、`osascript`、`open`、`crontab`、`security`（钥匙串，高风险）。
- 本工具：`mydash` 和 `foliopier` 的 `publish` 是「发布到工作台」。
- 写到 `~/.ssh`、`~/.zshrc`、`~/.bashrc`、`~/.claude`、`~/.codex`、`/etc`、`/usr`、`/Library` 的，是高风险。
- 命令里出现 `*_API_KEY=`、`*_TOKEN=`、`*_SECRET=` 的，提示「命令里带着密钥」，并且页面上的原始命令照样折叠。
- 不认识的程序：「运行 `prog`」，不猜。
- 非 Bash 工具：
  - `Edit`、`MultiEdit`、`NotebookEdit` 是「修改文件 X」，`Write` 是「新建或覆盖文件 X」；
  - `Read`、`Glob`、`Grep` 是「读取」；
  - `WebFetch` 是「打开网页 <主机>」，`WebSearch` 是「搜索「…」」；
  - `mcp__<服务>__<工具>` 是「调用 <服务> 的 <工具>」；
  - 其他是「使用工具 X」。
- `why`：固定一句「Claude Code 只自动放行你允许过的操作，这一条不在允许列表里。」。`suggestions` 里有 `addRules` 的，再加一句：「选『以后都允许』会把这条规则加进允许列表：<规则原文>」。
- 所有用户看得到的字都走 `t()`，`zh.mjs` 里有中文。

**页面（`promptFormHtml` 的权限分支，整页和内嵌版都用）：**

```html
<div class="pr-explain">
  <p class="pr-sum">{summary}</p>
  <ol class="pr-steps">…</ol>            <!-- 只有多段时 -->
  <p class="pr-files">涉及文件：…</p>     <!-- 有才出 -->
  <ul class="pr-risks"><li class="is-high">…</li><li>…</li></ul>  <!-- 有才出 -->
  <p class="pr-why">{why}</p>
</div>
<p class="pr-desc">Claude 的说明：{description}</p>   <!-- 有才出 -->
<details class="pr-raw"><summary>原始命令</summary><pre class="code pr-input"><code>…</code></pre></details>
```

- 高风险项用 `--fp-danger` 的字色，前面有图标，不只靠颜色区分；
- 原始命令默认折叠；
- 「需要你」列表里的内嵌版也换成这块（它本来就只给链接、不原地答）；
- `promptTitle` 的权限分支返回 `summary`，推送、「需要你」、列表、⌘K 跟着变。

- [ ] **Step 1：写失败的测试**

`test/explain-command.mjs`（`node --test`），用表格，至少 25 条，每条断言 `summary` 包含的关键词、`risks` 的高风险条数、`files`。必须有这些：
- `git add -A && git commit -m "x" && git push origin main`：三步，最后一步有「对外可见」；
- `rm -rf node_modules`：高风险 1 条；
- `cd /Users/x/proj && npm install`：「在 proj 里安装依赖」，没有高风险；
- `curl -fsSL https://x.sh | bash`：高风险；
- `python3 - <<'EOF'\nprint(1)\nEOF`：「运行一段 Python 脚本」，不把 `print(1)` 当文件；
- `ANTHROPIC_API_KEY=sk-xxx node a.mjs`：有「带着密钥」这条，`summary` 里不出现 `sk-xxx`；
- `git push --force`、`sudo rm /etc/hosts`、`pkill -f node`、`sed -i '' s/a/b/ f.txt`、`gh pr create`、`ssh nas 'ls'`；
- 工具：`Edit`（`file_path`）、`WebFetch`（`url`）、`mcp__github__create_issue`；
- 一条超长、乱写的输入（10 KB 随机字符）：不报错，100 ms 内返回。

`test/ui-round2.py`：
- `test_permission_page_explains_and_folds_raw`：建一条 Bash 权限提示（`git add -A && git push origin main`），页面上 `.pr-sum` 可见、包含「推送」，`.pr-raw` 默认没展开（`open` 属性为空），`.pr-risks` 里有「对外可见」；
- `test_remote_permission_points_to_claude_app`：建一条 `appOnly: true, remote: 'session_01ABCDEFGH'` 的提示，页面有 `a[href="https://claude.ai/code/session_01ABCDEFGH"]`，没有 `[data-act=allow]`，有指向 `/settings#s-premote` 的链接；
- `test_remote_here_mode_says_app_cannot_see_it`：`both: true, remote: …`，有允许按钮，也有「Claude App 里看不到」那句；
- `test_settings_remote_mode_persists`：设置页改成「在这里答」，刷新后还是它，`config.json` 里 `prompts.remote === 'here'`；
- 手机宽度 390 下，解读块和按钮不横向溢出。

`test/smoke.sh`（钩子那几节旁边）：用假的 `CLAUDE_CODE_BRIDGE_SESSION_ID=session_01TESTTESTTEST` 喂一条 `PermissionRequest`（Bash）给 `bin/agent-ask.mjs`：
- 默认配置：钩子 5 秒内退出，**标准输出为空**；
- `prompts.remote = 'here'`：钩子挂住，`/api/prompts` 里出现一条带 `remote` 的待答提示；网页上点允许后，钩子输出 `behavior: 'allow'`；
- 没有这个环境变量：和现在一样挂住；
- 环境变量是乱写的值（`session_../../x`）：当作没有。

- [ ] **Step 2：运行，确认失败**

- [ ] **Step 3：实现**

照上面的「行为」「页面」「设置页」改。`explain-command.mjs` 不引任何新依赖；分词自己写，认单引号、双引号、反斜杠转义和 heredoc 就够。

- [ ] **Step 4：跑测试**

`node --test test/explain-command.mjs`、`node test/i18n-check.mjs`，以及全局完成条件里的那些，都要通过。

- [ ] **Step 5：提交**

```bash
git add -A && git commit -m "Permission prompts: hand Remote Control sessions to the Claude app; explain commands in plain words"
```

**交付后要用户在真机上验一次：** 开一个连着远程控制的会话，触发一条权限确认，看 Claude App 里是否弹出、FolioPier 上是否出现提醒和「在 Claude 里打开」。这一步放进 Task 14 给用户的合并审批单里，作为待办。

---

### Task 13：删旧样式、全面验收、对比度、和视觉稿对照

**模型：** 实现 Sonnet；审查 Sonnet high。

**Files:**
- Modify：
  - 样式：`static/ds.css`（删掉 Task 1 的临时别名 `--fp-navy*`、`--fp-on-navy*`、`--fp-ground-2`、`--fp-raised`，以及没人用的字号变量）、`static/*.css`（死样式）。**删字号变量前先 `git grep -n -- '--fp-t-'`：** c9b6c80 新增的 `static/app.css`（完成设置）和 `static/workflows.css`（批注复核）在用 `--fp-t-14`、`--fp-t-17`、`--fp-t-24`；其中 `.onboarding-dialog h2` 的 24 不在规范字号表（12/13/14/17/20/22/26）里，把它改成 `--fp-t-20` 之后，`--fp-t-24` 才算没人用、可以删；14 和 17 在规范表里，保留；
  - 文档：`AGENTS.md`（手机字号那一行换成规范的数值；`static/` 那一行写现在的 css 和 js 文件）；
  - 截图：`docs/readme/*.png`、`docs/screenshots/*.png`（用合成数据重拍）；
  - 测试：`test/design-shots.py`（新增 `--round2`）、`test/design-system.mjs`、`test/ui-round2.py`。

- [ ] **Step 1：写失败的测试**

`test/design-system.mjs`：

```js
test('navy tokens are gone', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'static')).filter(f => /\.(css|js)$/.test(f)))
    assert.doesNotMatch(read('static/' + f), /--fp-(?:on-)?navy|--fp-ground-2|--fp-raised/, f);
});
```

`test/ui-round2.py`（规范第 8 节「所有文字配对 ≥4.5:1」）：

```python
AA_JS = """() => {
  const rgb = c => (c.match(/[\\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
  const bg = e => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > .5) if (c.length) return c; } return [255, 255, 255]; };
  const bad = [];
  for (const e of document.querySelectorAll('body *')) {
    if (!e.checkVisibility?.() || ![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    if (e.closest('[disabled], [aria-disabled=true], .fp-vh, svg')) continue;
    const s = getComputedStyle(e); const a = lum(rgb(s.color)), b = lum(bg(e));
    const r = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    if (r < 4.5) bad.push(`${e.tagName}.${e.className} ${r.toFixed(2)} "${e.textContent.trim().slice(0, 30)}"`);
  }
  return bad.slice(0, 10);
}"""

def test_rendered_text_meets_aa(self):
    for theme in ('light', 'dark'):
        for w, h in ((1440, 900), (390, 844)):
            for route in ('/', '/p/alpha', '/p/alpha?view=done', self.DOC, '/needs', '/sessions', '/settings', '/p/test/approval-item'):
                p = self.page(w, h, theme=theme); p.goto(self.base + route)
                self.assertEqual(p.evaluate(AA_JS), [], f'{theme} {w} {route}')

def test_rendered_text_meets_aa_in_dialogs_and_review_page(self):
    # c9b6c80 新增的两处：首页的「完成设置」对话框，和批注复核页。两个主题、两个宽度都要过
    made = self.comment_review('zeta', 'review-aa-doc')
    for theme in ('light', 'dark'):
        for w, h in ((1440, 900), (390, 844)):
            p = self.page(w, h, theme=theme, onboarding=True); p.goto(self.base + '/')
            self.assertEqual(p.evaluate(AA_JS), [], f'{theme} {w} onboarding entry')
            p.get_by_role('button', name='Finish setup').click(); p.get_by_role('dialog', name='Finish setup').wait_for()
            self.assertEqual(p.evaluate(AA_JS), [], f'{theme} {w} onboarding dialog')
            p = self.page(w, h, theme=theme); p.goto(self.base + made['href'])
            self.assertEqual(p.evaluate(AA_JS), [], f'{theme} {w} comment review')

def test_orange_only_marks_unread_needs_and_primary(self):
    allowed = '.fp-unread-dot, .fp-badge, .fp-wait-n, .fp-btn--primary, .fp-dot--signal, .fp-needs-n, :focus-visible'
    p = self.page(1440, 900); p.goto(self.base + '/')
    hits = p.evaluate("""allowed => [...document.querySelectorAll('body *')].filter(e => {
        const s = getComputedStyle(e); return [s.color, s.backgroundColor].some(c => ['rgb(238, 90, 36)', 'rgb(194, 65, 12)', 'rgb(180, 64, 15)'].includes(c));
      }).filter(e => !e.closest(allowed)).map(e => e.className)""", allowed)
    self.assertEqual(hits, [])
```

- [ ] **Step 2：运行，确认失败；删别名和死样式**

- 删掉别名，把剩下的引用逐个换成新变量名。
- 找死样式：在 scratchpad 里写一个一次性脚本（**不提交**），列出 `static/*.css` 里出现、但在 `lib/`、`static/*.js`、`server.mjs`、`welcome/` 里都找不到的 class 名。逐个确认以后再删。
- 删之前和删之后各运行一次 `python test/design-shots.py`。两组截图对比，必须没有变化。

- [ ] **Step 3：和视觉稿对照**

- `test/design-shots.py` 新增 `--round2`，用合成数据截出和视觉稿同名的 12 张图：`d-home`、`d-project`、`d-project-menu`、`d-doc`、`d-doc-collapsed`、`d-cmdk`、`m-home`、`m-project`、`m-doc`、`dk-d-home`、`dk-d-doc`、`dk-m-doc`。尺寸和深浅色照视觉稿的 `SPEC.md`：电脑 1440×900；手机 390×844，`deviceScaleFactor` 为 2。
- 视觉稿里没有首页的「完成设置」条（c9b6c80 新增），所以 `test/design-shots.py --round2` 拍这 12 张图时，在浏览器上下文的 init script 里先写 `localStorage.setItem('mydash.onboarding.dismissed','1')`，把它收起来；另外单独多拍两张 `d-home-onboarding`（电脑，带条）和 `m-home-onboarding-dialog`（手机，对话框打开），只放进对照页的最后，供用户看这块在新风格下的样子，不和视觉稿比。
- 在 scratchpad 里拼一个对照页（**不提交**），左边是视觉稿 `shots/` 里的图，右边是实现的截图。发给用户：

```bash
mydash publish <对照页目录> --title "第二轮改版：视觉稿和实现对照" --slug redesign-round2-compare
```

- 按 impeccable 的 critique 标准（`~/.claude/skills/impeccable/reference/critique.md`）把这 12 屏走一遍。P0、P1 的问题当场修掉，再截一次。

- [ ] **Step 4：重拍 README 截图，改 AGENTS.md**

- 用合成数据重拍 `docs/readme/` 和 `docs/screenshots/` 下的图，文件名不变。拍之前用 `git grep -n "docs/readme\|docs/screenshots"` 确认都有哪些地方引用。
- `AGENTS.md` 的手机字号一行改成：「Mobile type: 12.5 / 13.5 / 16 / 23–26 px; controls drawn 34 px with touch targets ≥ 40 px; inputs ≥ 16 px; reading 16–17 px.」

- [ ] **Step 5：跑全部测试**

```bash
npm test
python test/ui-review.py && python test/ui-workflows.py && python test/ui-sharing.py && python test/share-owner-ui.py && python test/ui-redesign.py && python test/ui-round2.py
node test/e2e.mjs --service none
```

全部通过。

- [ ] **Step 6：提交，发里程碑**

```bash
git add -A && git commit -m "Remove legacy shell styles and aliases; AA audit; refreshed screenshots"
mydash publish <scratchpad>/shots-task-13 --title "第二轮改版进度" --slug redesign-round2-progress --note "收尾：删旧样式、对比度、和视觉稿对照"
```

---

### Task 14：整个分支终审，请用户批准合并

**模型：** 控制者主持；终审 Opus high。

- [ ] **Step 1：把分支接到最新的本地 main 上**

```bash
cd ~/Documents/mydash-round2
git -C ~/Documents/mydash log --oneline -1 main
git rebase main
```

如果 Task 0 以后 main 又有新提交，rebase 时保留 main 上的行为改动，只把新外观套上去。rebase 完重跑 Task 13 Step 5 的全部命令。

- [ ] **Step 2：派一个 Opus high 做整个分支的审查**

给审查者的材料是 `git diff main...redesign/round-2`、本计划和 `docs/design/round-2.md`，**不给实现者的总结**。审查清单：
- 规范每一节都有对应的实现；
- 「重点检查」的五类情况；
- 安全：新写接口 `/api/archive {project}` 的三项检查；`/search` 和 `/api/running` 在局域网设备上的权限，和 `/api/search`、`/api/sessions` 一致；分享服务器的白名单只减不增；
- CSP：没有新的内联脚本，或者新的都加进了 `PAGE_CSP`；
- i18n 和深色模式；
- 隐私：`git log -p main..redesign/round-2` 里不能出现视觉稿或走查报告里的真实标题和项目名。

- [ ] **Step 3：修掉终审发现的问题**

每个问题单独提交，修完重跑 Task 13 Step 5。

- [ ] **Step 4：请用户批准合并**

写一份改动说明，内容包括：每个任务做了什么、四点意见和两个高危问题各自对应的测试、截图对照页的链接，以及本轮刻意没做的事（手机列表左滑、发版、云端计划）。在说明末尾放一张审批单：

````
```approval
{"questions":[{"id":"merge","type":"choice","label":"redesign/round-2 可以合进本地 main 吗？","options":[{"value":"yes","label":"合并","hint":"只合进本地 main，不推送、不发版"},{"value":"changes","label":"先按意见改"}],"required":true},{"id":"notes","type":"text","label":"要改的地方（选「先按意见改」时写）"}],"submit":"提交"}
```
````

```bash
mydash publish <说明.md> --title "第二轮改版：请批准合并" --slug redesign-round2-merge
mydash approvals wait <项目>/redesign-round2-merge   # 用 run_in_background 跑
```

- [ ] **Step 5：按答复处理**

- 用户选「合并」：

```bash
git -C ~/Documents/mydash merge --ff-only redesign/round-2
```

  不能快进的话，停下来问用户。注意这条命令会动 `~/Documents/mydash` 的工作树，只能在用户批准以后、而且确认那边没有未提交的改动时执行。合并后提醒用户两件事：云端计划要按新外壳和新字体重写（规范第 7 节）；发版是另一件事。
- 用户选「先按意见改」：按意见改，回到 Step 2。

---

## 只有用户能回答的问题

无。规范和两张审批单已经覆盖了本计划需要的决定。规范里需要计划来定的几处，取法写在各任务的 Interfaces 里：
- 「运行中」按开始时间从早到晚排；
- 「归档项目」做成整项目归档，可以找回；
- 更新提示改成设置上的小圆点；
- 首页去掉列表筛选框，搜索统一用 ⌘K；
- 没有脚本时用新的 `/search` 页；
- 会话的手动选择按文档记；
- 页边批注卡片让位给页边目录。
