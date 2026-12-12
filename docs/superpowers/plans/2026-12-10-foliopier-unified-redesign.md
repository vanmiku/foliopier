# FolioPier AI 统一改版（工作台与公网分享页）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 把本地工作台和公网分享阅读页换成规范里的新设计。结构用「码头」：navy L 形外框、泊位条、到达时刻表；文档页用「审稿台」的阅读排版；加上首页原地处理。所有现有功能和权限保持不变。

**做法：**
- 先建一层共享的设计变量和组件样式（`static/ds.css`）。把旧的 CSS 变量指到新变量上，让旧页面先整体换色。
- 再按页面替换外壳和模板。
- 首页原地处理复用现有的回答和待办接口：把提问页的表单和前端逻辑拆成可以挂到任意容器上的模块。
- 不引入框架，不新增运行时依赖。

**技术栈：** Node `node:http`、服务端字符串模板（`lib/*.mjs`）、原生 JS 和 CSS（`static/`）、Python Playwright 界面测试、`node --test` 单元测试。

**规范：** `docs/design/unified-redesign.md`。第 1 个任务从 `http://mydash/p/mydash/redesign-spec` 的第二个文件复制过来。用户 2026-12-10 批准。本计划只覆盖规范第 7 节的第 1–6 步。云端（第 7 步）和官网（第 8 步）各写一份计划。

## 全局约束

- 分支是 `redesign/unified-ui`，从最新的 `origin/main` 开出，放在 worktree `~/Documents/mydash-redesign`。
  - 不碰 `~/Documents/mydash` 当前的分支，也不碰 `~/.codex/worktrees/*`。
- 每个任务提交后都要做：`git fetch origin && git rebase origin/main`，重跑本任务的测试，然后 `git push -u origin redesign/unified-ui`。
  - 用户已授权：在这个分支上可以随时提交和推送。
  - 合并到 main、改 `package.json` 的版本号，必须等用户明确同意。整个计划期间**不改版本号**。
- rebase 冲突时保留 Codex 在 main 上的行为改动，只把新外观套上去。
- 不引入框架，不新增运行时依赖。字体文件是静态资源，不算依赖。
- 界面文字一律走 `t()`（服务端）或 `T()`（浏览器）。中文写进 `lib/locales/zh.mjs`。`node test/i18n-check.mjs` 必须是 0 缺失。
- 新增内联 `<script>` 时，把它的哈希加进 `lib/views.mjs` 的 `PAGE_CSP`。外部脚本只能从 `/static/` 加载。
- 深色模式只用 `:root[data-theme="dark"]`。CSS 里不出现 `prefers-color-scheme`。
- **保留前端挂钩**：现有 JS 和测试依赖的 id、`data-*` 属性、表单字段名，一个都不能删。在 `static/*.js` 和 `test/*.py` 里出现的 class 选择器，只能和它们的使用处一起改。改测试时只能换选择器，不能删断言。
- 颜色、字号、间距只引用 `ds.css` 里的变量，不在页面样式里直接写十六进制颜色。
- 禁止：卡片里套卡片、标题上方的小标签、01/02/03 编号、圆角盒子一侧的彩色竖条、渐变文字、装饰性毛玻璃、emoji 当图标、用等宽字体当装饰。
- 手机输入框字号不小于 16px，触控目标不小于 40px。阅读正文 17px，行高 1.8。
- **每个任务的完成条件**：
  1. 本任务的测试，加上 `node --test test/design-system.mjs`、`bash test/smoke-parallel.sh`、`node test/i18n-check.mjs` 全部通过；
  2. 运行 `python test/design-shots.py` 生成 1440×900 和 390×844、浅色和深色四组截图；
  3. 实现者自己看过截图，没有溢出、截断、对不齐的问题。
- **里程碑**（任务 5、6、9、12 完成时）：用 `foliopier publish <截图目录> --slug redesign-progress` 发同一个条目的新版本给用户看，不传 `--project`。

## 重点检查（实际使用中最可能出问题的情况）

1. **超长名字**：比如项目名 `foliopier-personal-cloud-pilot`、标题「Reading Club 读书会｜春季书单整理与线上活动安排」。在 390px 宽的时刻表、泊位条、项目栏里要么换行，要么截断后用 `title` 显示全名，不能撑出横向滚动。由任务 5 的 `test_long_names_do_not_overflow_on_phone` 覆盖。
2. **数量很多**：430 条产物、20 个项目、11 件需要你处理、12 个会话。泊位条超出时显示「+N」，需要你横带只显示 3 项加「全部 N 项」。由任务 4 的 `test_berth_strip_overflow_shows_more` 和任务 5 的 `test_needs_band_shows_three_and_total` 覆盖。
3. **局域网设备访问**：不能出现原地作答的表单，只给「去处理」；会话入口照常显示，但不能发送。由任务 6 的 `test_lan_device_gets_links_not_inline_forms` 覆盖。
4. **会话功能关着、全新安装、0 条产物、0 件等你处理**：外壳少掉会话相关部分，空状态要说明这里会出现什么。由任务 4 的 `test_shell_without_sessions_feature` 和任务 5 的 `test_empty_install_home` 覆盖。
5. **英文界面加深色模式加 iPhone 安全区**：英文标签更长，不能挤坏图标栏和底部标签栏。底部标签栏不能被 iPhone 底部的 Home 横条盖住，输入框聚焦时不能被标签栏挡住。由任务 4 的 `test_tab_bar_respects_safe_area_and_english_labels` 覆盖。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `docs/design/unified-redesign.md` | 规范（复制进来） |
| `static/ds.css`（新） | 设计变量（浅色和深色）、`@font-face`、基础排版、通用组件 |
| `static/fonts/IBMPlexSans-Variable.woff2`、`SourceSerif4-Variable.woff2`、`noto-serif-sc/*.woff2`、`noto-serif-sc.css`（新） | 自托管字体和中文分片声明；`OFL.txt` 补上版权行 |
| `lib/needs.mjs`（新） | "需要你"的数据：`needsYouItems()`、`needsYouCount()`。首页横带、需要你页、图标栏数字、标题、角标共用这一个来源 |
| `lib/shell.mjs`（新） | 外壳模板：`iconRail()`、`projectColumn()`（从 `sidebar()` 迁来）、`topBand()`、`berthStrip()`、`tabBar()` |
| `lib/arrivals.mjs`（新） | `arrivalsBoard()`（到达时刻表）、`needsBand()`（首页横带）、`needsPage()` |
| `static/prompt-form.js`（新） | `mountPromptForm(root, data, opts)`：提问页和首页共用的回答逻辑 |
| `static/triage.js`（新） | 首页和需要你页的原地处理：展开、待办勾选、键盘操作 |
| `lib/views.mjs` | `layout()` 换成新外壳；`homePage`、`projectPage`、`digestPage`、`itemPage`、`promptPage`、`settingsPage` 改模板；拆出 `promptFormHtml()` |
| `lib/articleviews.mjs` | 文档页左栏（文件、版本、目录、验收清单和交接卡、批注） |
| `static/app.css` | 旧变量指到新变量；去掉框和杂色；各页面样式 |
| `static/app.js`、`static/article-sessions.js` | 提问逻辑改成调用 `mountPromptForm`；角标数字改为需要你；文档页手机底部工具栏 |
| `lib/share-public-views.mjs`、`static/share-public.css` | 公网分享阅读页 |
| `server.mjs` | `/needs` 路由；给外壳提供会话列表 |
| `lib/locales/zh.mjs` | 新增文字的中文 |
| `test/design-system.mjs`（新） | 设计变量完整性、对比度、字体体积 |
| `test/ui-redesign.py`（新） | 改版相关的界面测试，沿用 `test/ui-review.py` 的临时安装做法 |
| `test/design-shots.py`（新） | 截图工具，只生成图片，不做断言 |
| `package.json`、`.github/workflows/test.yml` | 把新测试加进 `npm test` 和 CI |

---

### Task 1：分支、规范进仓库、测试骨架

**Files:**
- Create: `docs/design/unified-redesign.md`, `docs/superpowers/plans/2026-12-10-foliopier-unified-redesign.md`（本计划）, `test/design-system.mjs`, `test/ui-redesign.py`, `test/design-shots.py`
- Modify: `AGENTS.md`（加规范指针，改手机字号约定）, `package.json`（`scripts.test`）, `.github/workflows/test.yml`（第 86 行附近加 `python test/ui-redesign.py`）

**Interfaces:**
- Produces:
  - `test/ui-redesign.py` 里的 `class RedesignUI(unittest.TestCase)`。临时安装的写法照 `test/ui-review.py:23-80`，配置里把 `terminalSessions` 设为 `{enabled: true, send: true}`。另起第二套空的临时安装，地址存在 `cls.base_empty`。
  - 类方法：
    - `publish(slug, text, kind='report', project='test', agent='codex')`，照 `test/ui-review.py:83`；
    - `post(path, data)`，照 `test/ui-review.py:88`；
    - `session_fixture(ident, agent='claude')`，照 `test/ui-review.py:1467`；
    - `add_prompt(project, kind='question', native=False)`，返回提问 id，写法照 `test/ui-review.py` 里现有的提问测试数据；
    - `prompt_status(pid)`，读 `state/prompts` 里这条提问的状态；
    - `needs_count()`，从首页 `<meta name="fp-needs">` 读数字；
    - `sessions(on)`，调用 `POST /api/settings` 切换会话功能，并用 `addCleanup` 恢复成开；
    - `page(width, height, theme='light', lang='en')`，返回一个打开的 Playwright 页面，用完自动关。
  - 测试数据至少包括：
    - 项目 `alpha`、`beta`，以及长名项目 `foliopier-personal-cloud-pilot`；
    - 一条中文长标题「Reading Club 读书会｜春季书单整理与线上活动安排」；
    - 一条置顶条目；
    - 一张待处理的审批单（slug `approval-item`）；
    - 两份没做完的待办；
    - 两条待回答的提问（选择题和计划确认各一条）；
    - 一份有 20 个文件的条目；
    - 一条有 v1、v2 两个版本的条目，它的版本对比链接存在 `cls.compare_href`。
  - `test/design-shots.py` 的用法：`python test/design-shots.py [--out DIR]`。它起一个临时安装，在 1440×900 和 390×844 两种尺寸、浅色和深色两种模式下，截这些页面：`/`、`/needs`、`/p/test`、`/p/test/<slug>`、`/prompts/<id>`、`/settings`、`/sessions`。

- [ ] **Step 1：建 worktree 和分支**

```bash
cd ~/Documents/mydash && git fetch origin
git worktree add ~/Documents/mydash-redesign -b redesign/unified-ui origin/main
cd ~/Documents/mydash-redesign && npm ci
```

- [ ] **Step 2：复制文档**

把规范（`http://mydash/p/mydash/redesign-spec` 的第二个文件，本地在 `/private/tmp/claude-501/-Users-vanmiku-Documents-mydash/26efd8fe-0064-4065-8d7e-cff1a3020425/scratchpad/design/spec/`）复制到 `docs/design/unified-redesign.md`，本计划复制到 `docs/superpowers/plans/`。

- [ ] **Step 3：改 AGENTS.md**

- Conventions 里加一条："界面改动遵守 `docs/design/unified-redesign.md`；颜色、字号、间距只用 `static/ds.css` 的变量。"
- 把 "Keep the mobile type scale: 12.5 / 13.5 / 16 / 23–26 px, 34 px controls" 换成："Mobile type: UI 15 px, reading 17 px/1.8, titles 24–30 px; touch targets ≥ 40 px; inputs ≥ 16 px."

- [ ] **Step 4：写测试骨架**

- `test/design-system.mjs` 先放一个会失败的测试 `ds.css exists and defines tokens`，断言 `static/ds.css` 存在。
- `test/ui-redesign.py` 先放 `test_fixture_serves_home`，断言 `/` 返回 200。

- [ ] **Step 5：运行测试**

```bash
node --test test/design-system.mjs   # 预期：失败，ds.css 不存在
python test/ui-redesign.py           # 预期：通过
```

- [ ] **Step 6：把新测试接进 npm test 和 CI**

- `package.json` 的 `scripts.test` 里，在 `test/workflows.mjs` 后面加 `test/design-system.mjs`。
- `.github/workflows/test.yml` 在 `python test/ui-workflows.py` 后面加 `python test/ui-redesign.py`。

- [ ] **Step 7：提交（这一步先不 rebase，因为刚从 main 开出）**

```bash
git add -A && git commit -m "Add unified redesign spec, plan and test scaffolding"
```

---

### Task 2：设计变量、字体、基础组件

**Files:**
- Create: `static/ds.css`, `static/fonts/IBMPlexSans-Variable.woff2`, `static/fonts/SourceSerif4-Variable.woff2`, `static/fonts/noto-serif-sc/*.woff2`, `static/fonts/noto-serif-sc.css`
- Modify: `static/fonts/OFL.txt`, `lib/views.mjs:285-330`（`layout()` 的 `<head>`）, `static/app.css:5-40`（`:root` 和深色块）, `server.mjs`（静态文件 MIME 和缓存，如果 woff2 已经支持就不用改）, `test/design-system.mjs`

**Interfaces:**
- Produces：`ds.css` 里的变量名，后面所有任务都只用这些名字：
  - 颜色：`--fp-navy`、`--fp-on-navy`、`--fp-on-navy-2`、`--fp-ground`、`--fp-paper`、`--fp-line`、`--fp-ink`、`--fp-ink-2`、`--fp-ink-3`、`--fp-signal`、`--fp-signal-fill`、`--fp-signal-ink`、`--fp-signal-tint`、`--fp-green`、`--fp-green-ink`、`--fp-amber`、`--fp-danger`、`--fp-annot`；
  - 字体：`--fp-font-ui`、`--fp-font-read`、`--fp-font-code`；
  - 字号：`--fp-t-12`、`--fp-t-13`、`--fp-t-14`、`--fp-t-15`、`--fp-t-17`、`--fp-t-19`、`--fp-t-24`、`--fp-t-30`；
  - 间距：`--fp-s-1`…`--fp-s-8`，分别是 4/8/12/16/24/32/48/64；
  - 圆角：`--fp-r-ctl: 6px`、`--fp-r-pop: 10px`、`--fp-r-sheet: 14px`。
- Produces：组件 class：
  - 按钮：`.fp-btn`，修饰类 `--primary`、`--ghost`、`--text`、`--icon`；
  - 其余：`.fp-seg`（分段控件）、`.fp-input`、`.fp-row`（列表行）、`.fp-board`（时刻表）、`.fp-dot`（修饰类 `--busy`、`--idle`、`--signal`、`--muted`）、`.fp-badge`、`.fp-sheet`、`.fp-drawer`、`.fp-toast`、`.fp-empty`、`.fp-skel`、`.fp-annot`。

- [ ] **Step 1：写失败的测试，加到 `test/design-system.mjs`**

```js
test('every light token has a dark value', () => {
  const css = read('static/ds.css');
  const light = tokens(block(css, ':root')), dark = tokens(block(css, ':root[data-theme="dark"]'));
  for (const k of Object.keys(light).filter(k => k.startsWith('--fp-') && /^#/.test(light[k]))) assert.ok(dark[k], k);
});
test('text pairs meet WCAG AA in both themes', () => {
  for (const theme of ['light', 'dark']) for (const [fg, bg] of [['--fp-ink','--fp-ground'],['--fp-ink-2','--fp-ground'],['--fp-ink-3','--fp-ground'],['--fp-ink','--fp-paper'],['--fp-ink-3','--fp-paper'],['--fp-on-navy','--fp-navy'],['--fp-on-navy-2','--fp-navy'],['--fp-signal-ink','--fp-signal-tint'],['--fp-green-ink','--fp-ground']])
    assert.ok(contrast(val(theme, fg), val(theme, bg)) >= 4.5, `${theme} ${fg} on ${bg}`);
});
test('white on signal fill is readable', () => assert.ok(contrast('#ffffff', val('light', '--fp-signal-fill')) >= 4.5));
test('self-hosted fonts stay within 15 MB', () => assert.ok(dirSize('static/fonts') - BASELINE_FONTS_BYTES <= 15 * 1024 * 1024));
test('css never uses prefers-color-scheme', () => { for (const f of ['static/ds.css', 'static/app.css']) assert.doesNotMatch(read(f), /prefers-color-scheme/); });
```

`tokens`、`block`、`val`、`contrast`、`dirSize` 是这个测试文件里的小工具函数。`contrast` 用 WCAG 2 的相对亮度公式。`BASELINE_FONTS_BYTES` 是第 3 步之前 `static/fonts` 的大小，写成常量。

- [ ] **Step 2：运行，确认失败**

运行 `node --test test/design-system.mjs`，预期失败，原因是 ds.css 不存在。

- [ ] **Step 3：取字体**

- 用 `npm pack` 拿三个固定版本的包：`@fontsource-variable/ibm-plex-sans`、`@fontsource-variable/source-serif-4`、`@fontsource/noto-serif-sc`（只要 400 和 600 两个字重）。
- 只复制 woff2 文件，不进 `package.json`。
- 中文字体按包里自带的 `unicode-range` 分片，生成 `static/fonts/noto-serif-sc.css`，路径改成 `/static/fonts/noto-serif-sc/…`。
- 量体积。如果新增超过 15 MB，删掉 Noto Serif SC，`--fp-font-read` 改为 `"Source Serif 4", "Songti SC", serif`，并在规范第 10 节记一句。

- [ ] **Step 4：写 `static/ds.css`**

- 浅色和深色的取值抄规范第 4.1 节的表格。`--fp-annot` 是 #B5321B，深色用 #FF8A73。
- 字体栈抄规范第 4.2 节。
- `.fp-*` 组件每个都要有默认、悬停、按下、焦点、禁用状态；`.fp-btn` 再加一个加载状态 `[aria-busy=true]`。
- 动效 150–250ms ease-out。`@media (prefers-reduced-motion: reduce)` 下去掉位移动画。

- [ ] **Step 5：接入**

- `layout()` 的 `<head>` 里，在 `app.css` 前面引入 `/static/ds.css?b=${BUILD}`。
- 预加载 `IBMPlexSans-Variable.woff2`，去掉 Geist 的预加载。`noto-serif-sc.css` 只在 `page` 等于 `item` 和 `prompt` 时引入。
- `theme-color` 改成 navy。
- `static/app.css` 的 `:root` 和深色块里，旧变量全部改成引用新变量：`--bg` → `var(--fp-ground)`，`--surface` → `var(--fp-paper)`，`--accent` → `var(--fp-signal-fill)`，`--text` → `var(--fp-ink)`，依此类推。
- `--cat-*`、`--ag-*` 先指到墨色系（`--fp-ink-3`），不删。

- [ ] **Step 6：运行测试**

`node --test test/design-system.mjs` 和 `bash test/smoke-parallel.sh` 都要通过。

- [ ] **Step 7：截图自查**

运行 `python test/design-shots.py`，确认旧页面已经整体换上新配色、没有看不清的文字。

- [ ] **Step 8：提交、rebase、推送**

```bash
git add -A && git commit -m "Add FolioPier design tokens, fonts and base components"
git fetch origin && git rebase origin/main && git push -u origin redesign/unified-ui
```

---

### Task 3：需要你的数据来源、标签页标题、主屏角标

**Files:**
- Create: `lib/needs.mjs`
- Modify: `lib/views.mjs`（`waitingSection()` 改成调用新函数；`layout()` 的 `<title>`；`unreadCount` 只留给列表里的"未读"筛选）, `static/app.js:195-205`（角标）, `test/review-regressions.mjs` 或新增 `test/needs.mjs`

**Interfaces:**
- Produces：
  - `needsYouItems(allItems, { project = null, includeSetup = true } = {})`，返回 `NeedsItem[]`。
    - `NeedsItem` 的结构：`{ kind: 'prompt'|'approval'|'todo'|'setup', id, project, title, at, href, left?, prompt? }`。
    - 排序和过滤规则与现在的 `waitingSection()` 完全一样：提问排最前，忽略静音项目和已归档的条目。
  - `needsYouCount()`，返回数字，等于 `needsYouItems(NAV()).length`。
  - 页面上的 `<meta name="fp-needs" content="N">`，让 app.js 拿到这个数字。

- [ ] **Step 1：写失败的测试**

```js
test('needsYouItems keeps the current order and filters', () => {
  // 用 fixtures：1 条待回答提问、1 张待处理审批单、1 份没做完的待办、1 份做完的待办、1 份已归档的待办
  const list = needsYouItems(items);
  assert.deepEqual(list.map(x => x.kind), ['prompt', 'approval', 'todo']);
});
test('page title shows needs-you count, not unread', () => {
  const html = homePage(items);
  assert.match(html, /<title>\(3\) /);
  assert.doesNotMatch(html, /<title>\(\d{2,}\)/); // 未读总数不再出现在标题里
});
```

- [ ] **Step 2：运行，确认失败**

运行 `node --test test/needs.mjs`，预期失败，原因是 `needsYouItems` 未定义。

- [ ] **Step 3：实现 `lib/needs.mjs`**

- 把 `waitingSection()` 里收集条目的逻辑搬过来，`waitingSection()` 改成调用它，输出结构暂时不变。
- `layout()` 的 `<title>` 改用 `needsYouCount()`，并输出 `<meta name="fp-needs">`。
- `app.js` 的角标改成读这个 meta，为 0 时清除角标。

- [ ] **Step 4：运行测试**

`node --test test/needs.mjs`、`bash test/smoke-parallel.sh`、`python test/ui-review.py -k waiting` 都要通过。

- [ ] **Step 5：提交、rebase、推送**

提交说明：`Count only what needs the owner in titles and badges`。

---

### Task 4：外壳——图标栏、项目栏、顶带和泊位条、手机底部标签栏

**Files:**
- Create: `lib/shell.mjs`
- Modify: `lib/views.mjs`（`layout()` 的 `<body>` 外壳部分，`sidebar()` 迁到 `projectColumn()` 后，原导出名留作转发，因为 `server.mjs:42` 引用了它）, `server.mjs`（给 views 设置会话来源）, `static/app.css`（外壳样式）, `static/app.js`（侧栏开关、项目筛选、排序的选择器跟着改）, `lib/views.mjs` 的 `settingsPage`（不再传 `settingsRail`，设置分类放进内容区左列）, `lib/locales/zh.mjs`, `test/ui-redesign.py`

**Interfaces:**
- Consumes：`needsYouCount()`（Task 3）；`.fp-*` 组件（Task 2）。
- Produces：
  - `iconRail({ current, needs, sessionsOn })`，`current` 取 `'arrivals'|'needs'|'sessions'|'projects'|'settings'`。
  - `projectColumn(currentProject)`。
  - `topBand({ sessions, sessionsOn, canSend })`。
  - `berthStrip(sessions, { max = 6 })`：会话排序为在忙在前，再按最近活动；超出 `max` 时最后一格显示「+N」，链接到 `/sessions`。
  - `tabBar({ current, needs, sessionsOn })`。
  - `setSessionsSource(fn)`，挂在 `views.mjs` 上，`server.mjs` 在启动时传入 `() => listSessions()`。
  - `layout()` 新增一个参数 `nav`，取值同 `current`，由各个页面传入。
  - `<body>` 加两个属性：`data-sessions="on|off"`、`data-can-send="1|0"`。
  - 外壳的 class 名：
    - 图标栏 `.fp-rail`，每个入口是 `a[data-nav=arrivals|needs|sessions|projects|settings]`，当前页带 `aria-current="page"`；
    - 项目栏 `.fp-col-project`；
    - 顶带 `.fp-band`，泊位条 `.fp-berths`，每格 `.fp-berth`，溢出格 `.fp-berth-more`；
    - 手机底部标签栏 `.fp-tabbar`。

- [ ] **Step 1：写失败的界面测试，加到 `test/ui-redesign.py`**

```python
def test_rail_has_five_destinations_with_sessions_on(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-rail a').all_inner_texts(), ['Arrivals', 'Needs you', 'Sessions', 'Projects', 'Settings'])
    self.assertEqual(p.locator('.fp-rail [data-nav=needs] .fp-badge').inner_text(), str(self.needs_count))
def test_shell_without_sessions_feature(self):
    self.sessions(False)
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-rail [data-nav=sessions]').count(), 0)
    self.assertEqual(p.locator('.fp-berths').count(), 0)
    p = self.page(390, 844); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-tabbar a').count(), 3)
def test_berth_strip_overflow_shows_more(self):
    for n in range(12): self.session_fixture(f'ui-berth-{n:03d}', 'claude' if n % 2 else 'codex')
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-berth').count(), 6)
    self.assertEqual(p.locator('.fp-berth-more').inner_text(), '+6')
def test_tab_bar_respects_safe_area_and_english_labels(self):
    css = (ROOT / 'static/ds.css').read_text() + (ROOT / 'static/app.css').read_text()
    self.assertRegex(css, r'\.fp-tabbar[^}]*safe-area-inset-bottom')
    p = self.page(390, 844, lang='en'); p.goto(self.base + '/')
    bar = p.locator('.fp-tabbar'); box = bar.bounding_box()
    self.assertLessEqual(box['y'] + box['height'], 844)
    for el in bar.locator('a').all(): self.assertLessEqual(el.evaluate('e => e.scrollWidth - e.clientWidth'), 0)
def test_settings_live_inside_the_shell(self):
    p = self.page(1440, 900); p.goto(self.base + '/settings')
    self.assertEqual(p.locator('.fp-rail [data-nav=settings][aria-current=page]').count(), 1)
```

- [ ] **Step 2：运行，确认失败**

运行 `python test/ui-redesign.py -k "rail or shell or berth or tab_bar or settings_live"`，预期失败，原因是找不到 `.fp-rail`。

- [ ] **Step 3：实现 `lib/shell.mjs` 并接进 `layout()`**

- 1024px 及以上：显示图标栏（64px）加项目栏，项目栏可以收起，沿用现有的 `[` 快捷键。
- 1024px 以下：只显示底部标签栏。项目栏改成从「项目」标签打开的整页列表，沿用现有的手机项目面板以及它的焦点管理。
- 规范第 5.12 节：会话功能关着时，去掉会话入口和泊位条；局域网设备照常显示泊位，但不能发送。
- 更新提示从顶栏按钮移到图标栏底部，变成一个小圆点，弹层里放现有的更新说明和按钮。现有更新按钮的 id 和 `data-*` 保留。

- [ ] **Step 4：跑完整测试**

新测试和 `python test/ui-review.py` 全部通过。`test_mobile_project_sheet_keeps_focus_inside` 和设置页那几个测试只允许改选择器。

- [ ] **Step 5：截图自查，提交、rebase、推送**

提交说明：`Replace sidebar with FolioPier shell, berth strip and tab bar`。

---

### Task 5：首页「今天到达」、/today、项目页

**Files:**
- Create: `lib/arrivals.mjs`
- Modify: `lib/views.mjs`（`homePage`、`digestPage`、`projectPage`、`pinnedSection`、`listTools`、`timeline`）, `static/app.js`（列表筛选、搜索、全部已读的选择器）, `static/app.css`, `lib/locales/zh.mjs`, `test/ui-redesign.py`

**Interfaces:**
- Consumes：`needsYouItems()`（Task 3）、`layout({ nav })`（Task 4）、`.fp-board`（Task 2）。
- Produces：
  - `arrivalsBoard(items, { showProject = true, limitToday = 12 })`：按天分组，今天只显示前 `limitToday` 条，后面放「显示今天更早到达的 N 份」。
  - 每一行是 `<a class="fp-board-row" data-id="project/slug" data-unread="0|1" data-agent data-cat>`，保留现在筛选逻辑依赖的 data 属性。
  - `needsBand(allItems, { project = null })`：首页横带，最多 3 项，加「全部 N 项」链接，链接到 `/needs`。
  - 项目页标签：`projectTabs(project, current)`，`current` 取 `'items'|'decisions'|'packages'|'templates'|'records'`，对应现在的工作流页面链接。输出 `.fp-tabs`，每个标签是一个 `a`。
  - 首页各段落都用 `<section data-section="pinned|needs|arrivals">` 标出。需要你横带里每一项是 `.fp-needs-item`。没有等你处理的事时，横带只剩一行 `.fp-needs-none`。

- [ ] **Step 1：写失败的测试**

```python
def test_home_leads_with_needs_band_then_arrivals(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    order = p.evaluate("[...document.querySelectorAll('main > section')].map(s => s.dataset.section)")
    self.assertEqual(order[:3], ['pinned', 'needs', 'arrivals'] if self.has_pinned else ['needs', 'arrivals'])
def test_needs_band_shows_three_and_total(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('[data-section=needs] .fp-needs-item').count(), 3)
    self.assertIn(str(self.needs_count), p.locator('[data-section=needs] a[href="/needs"]').inner_text())
def test_unread_is_a_dot_not_a_count(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    self.assertEqual(p.locator('.fp-col-project .fp-badge').count(), 0)
    self.assertGreater(p.locator('.fp-board-row[data-unread="1"] .fp-dot--signal').count(), 0)
def test_board_hover_actions(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    row = p.locator('.fp-board-row').first; row.hover()
    self.assertEqual(row.locator('[data-row-act]').count(), 3)  # 置顶、标为未读、归档
def test_long_names_do_not_overflow_on_phone(self):
    p = self.page(390, 844); p.goto(self.base + '/')
    self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 390)
def test_empty_install_home(self):
    p = self.page(1440, 900); p.goto(self.base_empty + '/')
    self.assertEqual(p.locator('[data-section=needs] .fp-needs-item').count(), 0)
    self.assertEqual(p.locator('[data-section=needs] .fp-needs-none').count(), 1)
    self.assertLess(p.locator('[data-section=needs]').bounding_box()['height'], 64)
    self.assertIn('foliopier publish', p.locator('.fp-empty').inner_text())
def test_project_page_tabs_reach_workflows(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha')
    self.assertEqual(p.locator('.fp-tabs a').all_inner_texts(), ['Items', 'Decisions', 'Packages', 'Templates', 'Records'])
def test_today_route_still_works(self):
    p = self.page(1440, 900); p.goto(self.base + '/today')
    self.assertGreater(p.locator('.fp-board-row').count(), 0)
```

测试数据里至少要有：一个超长项目名，一个超长中文标题。`base_empty` 是第三套空的临时安装。

- [ ] **Step 2：运行，确认失败**

- [ ] **Step 3：实现**

- 首页从上到下：
  1. 标题区："今天到达"，加"日期 · N 份新到"；
  2. 置顶分组，有置顶时才显示；
  3. 需要你横带，这个任务里只放链接，不做原地作答；
  4. 筛选行：「全部/未读」分段控件 + 「类型和来源」菜单 + 「⋯」（全部标为已读）；
  5. 到达时刻表。
- 搜索框挪到顶带，`#q` 的 id 不变。
- 去掉首页的项目横滑条和统计行。
- `/today` 换用 `arrivalsBoard` 显示今天的内容。
- 项目页用同一张时刻表，去掉"项目"那一列，标题下加标签页。处理记录和提问记录放进「记录」标签页。改名、静音、归档收进项目标题旁的「⋯」，现有接口和 `data-*` 不变。
- 归档视图（`?archived`）和搜索结果用同一张时刻表。

- [ ] **Step 4：跑测试**

新测试、`python test/ui-review.py`、`python test/ui-workflows.py`、smoke 全部通过。搜索和筛选的那几个测试只允许改选择器。

- [ ] **Step 5：截图，里程碑发给用户，提交、rebase、推送**

提交说明：`Show arrivals board and needs band on home and project pages`。

---

### Task 6：首页原地处理、需要你页

**Files:**
- Create: `static/prompt-form.js`, `static/triage.js`
- Modify: `lib/views.mjs`（从 `promptPage` 拆出 `promptFormHtml`；`needsBand` 里嵌表单）, `lib/arrivals.mjs`（`needsPage`）, `server.mjs`（`GET /needs`）, `static/app.js:933-1000`（提问页改成调用 `mountPromptForm`）, `lib/locales/zh.mjs`, `test/ui-redesign.py`

**Interfaces:**
- Consumes：`needsYouItems()`（Task 3），`needsBand()`（Task 5），现有接口 `POST /api/prompts/:id/answer|reconnect|release`、`GET /api/todos?id=`、`POST /api/todo`（不改动）。
- Produces：
  - `promptFormHtml(p)`：返回 `{ html, data }`，`data` 就是现在 `#pr-data` 里的内容。`promptPage()` 改用它，页面输出保持不变。
  - `canAnswerInline(p, { lan })`，放在 `lib/views.mjs`，返回布尔值。只有同时满足这几条才是真：
    - `p.status === 'pending'`；
    - 类型是 `question` 或 `plan`；
    - 不是 `appOnly`；
    - 不是 `cliFirst`，或者没有 `nativeFailure`；
    - `nativeDelivery` 没有在发送中，也没有处于不确定状态；
    - 不是局域网设备。
  - 浏览器端的 `mountPromptForm(root, data, { onSettled })`：
    - 作用范围只限 `root` 内部，不再全局查找 `.pr-q`；
    - 错误显示在 `root` 里的 `[data-pr-status]`，草稿保留；
    - 返回 202 排队、423 不确定、409 已被别处处理时，在原地显示现在提问页那几句文字，然后调用 `onSettled(state)`；
    - 提问页传入的 `onSettled` 就是 `location.reload`。
  - 首页条目的标记：`.fp-needs-item[data-kind][data-prompt-id|data-todo-id]`。每项有一个展开按钮 `[data-expand]`，展开后表单在 `.fp-needs-form` 里；键盘当前所在的那一项带 `.is-current`。
  - `/needs` 页的筛选：`?project=` 和 `?kind=prompt|approval|todo`，用 `.fp-seg` 和项目下拉框切换。
  - 键盘（只在首页和 `/needs` 生效，焦点在输入框里时不响应）：
    - J/K：在需要你的条目之间移动；
    - Enter：打开；
    - A：展开并聚焦第一个选项；
    - 1–9：选第 N 个选项。

- [ ] **Step 1：写失败的测试**

```python
def test_choice_question_answers_inline_and_disappears(self):
    pid = self.add_prompt('alpha', kind='question')
    p = self.page(1440, 900); p.goto(self.base + '/')
    item = p.locator(f'.fp-needs-item[data-prompt-id="{pid}"]'); item.locator('[data-expand]').click()
    item.locator('.pr-q input[type=radio]').first.check(); item.locator('[data-act=answer]').click()
    p.wait_for_selector(f'.fp-needs-item[data-prompt-id="{pid}"]', state='detached')
    self.assertEqual(self.prompt_status(pid), 'answered')
def test_inline_answer_double_click_sends_once(self):
    # 和 test/ui-review.py 的 test_double_click_is_one_submission 一样，只是换成首页
    ...
    self.assertEqual(self.answer_posts(pid), 1)
def test_inline_error_keeps_choice(self):
    # 拦截 /api/prompts/*/answer，返回 503 和 {error}
    ...
    self.assertTrue(item.locator('.pr-q input:checked').count() == 1)
    self.assertIn('error text', item.locator('[data-pr-status]').inner_text())
def test_permission_and_approval_are_links_only(self):
    pid = self.add_prompt('alpha', kind='permission')
    p = self.page(1440, 900); p.goto(self.base + '/needs')
    self.assertEqual(p.locator(f'[data-prompt-id="{pid}"] .fp-needs-form').count(), 0)
    self.assertEqual(p.locator(f'[data-prompt-id="{pid}"] a[href="/prompts/{pid}"]').count(), 1)
def test_todo_ticks_inline(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    item = p.locator('.fp-needs-item[data-kind=todo]').first; item.locator('[data-expand]').click()
    item.locator('input[type=checkbox]').first.check()
    p.reload(); item = p.locator('.fp-needs-item[data-kind=todo]').first; item.locator('[data-expand]').click()
    self.assertTrue(item.locator('input[type=checkbox]').first.is_checked())
def test_keyboard_triage(self):
    p = self.page(1440, 900); p.goto(self.base + '/needs')
    p.keyboard.press('j'); p.keyboard.press('a'); p.keyboard.press('1')
    self.assertEqual(p.locator('.fp-needs-item.is-current .pr-q input:checked').count(), 1)
def test_lan_device_gets_links_not_inline_forms(self):
    # 用 test/ui-review.py 里 LAN 配对测试的办法，以已批准的局域网设备打开首页
    ...
    self.assertEqual(p.locator('.fp-needs-form').count(), 0)
def test_needs_page_filters_by_project_and_kind(self):
    p = self.page(1440, 900); p.goto(self.base + '/needs?project=alpha&kind=todo')
    kinds = set(p.locator('.fp-needs-item').evaluate_all('es => es.map(e => e.dataset.kind)'))
    self.assertEqual(kinds, {'todo'})
def test_prompt_page_still_answers(self):
    # 原有提问页的作答路径改用 mountPromptForm 以后照样能用
    ...
```

省略号的部分，照 `test/ui-review.py` 里对应的现有测试写法补全。

- [ ] **Step 2：运行，确认失败**

- [ ] **Step 3：服务端**

- 拆出 `promptFormHtml`，`promptPage()` 的输出保持一字不差：写一个快照测试，比对改动前后提问页的 HTML。
- `needsBand`、`needsPage` 只对 `canAnswerInline` 为真的条目嵌入表单，其余只给「去处理」链接。
- 计划确认嵌入时，计划正文放进一个最多 40vh 高、可以滚动的容器，旁边有「查看完整计划」链接。

- [ ] **Step 4：前端**

- `prompt-form.js` 把 `app.js:933-1000` 的逻辑搬进来，按 `root` 限定作用范围。
- 提问页改成调用它，现有 `test/ui-review.py` 里所有提问相关的测试都要原样通过。
- `triage.js` 负责展开和收起、待办勾选（沿用 `app.js:915-926` 的接口用法）、键盘操作。答完之后，等 `/events` 推送的 `mydash-prompt` 事件把这一项移除，或者调用 `onSettled` 移除。

- [ ] **Step 5：跑测试**

`python test/ui-redesign.py`、`python test/ui-review.py`、`node --test test/codex-native-prompts.mjs test/codex-questions.mjs` 全部通过。

- [ ] **Step 6：截图，里程碑发给用户，提交、rebase、推送**

提交说明：`Answer questions and tick to-dos in place from home and Needs you`。

---

### Task 7：会话页

**Files:**
- Modify: `lib/sessionviews.mjs`, `static/sessions.js`（只改选择器）, `static/app.css`, `test/ui-redesign.py`

**Interfaces:**
- Consumes：`berthStrip` 的排序规则（Task 4）、`.fp-row`、`.fp-dot`（Task 2）。
- Produces：会话列表每行是 `.fp-session-row`，最后一句话放在 `.fp-session-last`。会话详情页 `/sessions/<id>` 的结构和 id 不变。

- [ ] **Step 1：写测试**

```python
def test_sessions_list_shows_state_and_last_line(self):
    p = self.page(1440, 900); p.goto(self.base + '/sessions')
    row = p.locator('.fp-session-row').first
    self.assertEqual(row.locator('.fp-dot').count(), 1)
    self.assertTrue(row.locator('.fp-session-last').inner_text())
def test_session_messages_have_no_bordered_bubbles(self):
    p = self.page(1440, 900); p.goto(self.base + f'/sessions/{self.session_id}')
    self.assertEqual(p.locator('.session-messages .msg').first.evaluate('e => getComputedStyle(e).borderTopWidth'), '0px')
```

- [ ] **Step 2：运行确认失败；实现**

会话列表的每一行显示：状态点、工具图标、标题、项目、最后一句话。会话详情页的消息去掉边框：自己的消息用浅底，Agent 的消息不加底。发送、草稿、附图、重试的逻辑和全部 id 不动。

- [ ] **Step 3：跑测试**

新测试和 `python test/ui-review.py` 里会话相关的测试都要通过。

- [ ] **Step 4：提交、rebase、推送**

提交说明：`Restyle sessions list and conversation`。

---

### Task 8：文档页（桌面）——三栏、阅读排版、批注

**Files:**
- Modify: `lib/views.mjs`（`itemPage`、`fileNavigation`）, `lib/articleviews.mjs`, `static/article-sessions.js`（只改布局选择器，不动收发逻辑）, `static/file-nav.js`, `static/app.css`, `lib/locales/zh.mjs`, `test/ui-redesign.py`

**Interfaces:**
- Consumes：`--fp-font-read`、`.fp-annot`、`.fp-drawer`（Task 2）、外壳（Task 4）。
- Produces：
  - `docLeftPane({ files, versions, toc, checklists, handoffs, comments })`：放在 `lib/articleviews.mjs`。
  - 文档页结构：`.fp-doc` 下面是 `.fp-doc-left`、`.fp-doc-main`、`#article-rail`（id 不变，作右栏）。
  - 批注标记：`<mark class="fp-annot" data-comment-id>`，后面跟 `<sup>`。
  - 工具栏 `.fp-doc-tools`，每个按钮带 `data-tool`，取值 `pin|unread|archive|print|share|more`。
  - 选中文字后的浮动工具栏是 `.fp-sel-tools`，里面两个按钮。

- [ ] **Step 1：写测试**

```python
def test_desktop_doc_has_three_panes_and_reading_measure(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha/search-report')
    self.assertEqual(p.locator('.fp-doc-left, .fp-doc-main, #article-rail').count(), 3)
    w = p.locator('.fp-doc-main .prose').evaluate('e => parseFloat(getComputedStyle(e).maxWidth)')
    self.assertTrue(560 <= w <= 680)
    self.assertIn('Serif', p.locator('.fp-doc-main .prose p').first.evaluate('e => getComputedStyle(e).fontFamily'))
def test_toolbar_has_four_icons_share_and_more(self):
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha/search-report')
    self.assertEqual(p.locator('.fp-doc-tools [data-tool]').count(), 6)  # 置顶 未读 归档 打印 分享 ⋯
def test_toc_and_checklists_live_in_left_pane(self):
    ...
    self.assertGreater(p.locator('.fp-doc-left .toc a').count(), 0)
def test_comment_shows_underline_and_margin_note_when_rail_closed(self):
    # 先发一条批注（照 test/ui-review.py 的 test_new_version_preserves_comment_and_its_version）
    ...
    self.assertEqual(p.locator('.fp-doc-main mark.fp-annot').count(), 1)
def test_selection_toolbar_offers_comment_and_ask(self):
    ...
    self.assertEqual(p.locator('.fp-sel-tools button').all_inner_texts(), ['Comment', 'Ask Claude Code'])
def test_rail_hidden_when_sessions_off(self):
    self.sessions(False)
    p = self.page(1440, 900); p.goto(self.base + '/p/alpha/search-report')
    self.assertFalse(p.locator('#article-rail').is_visible())
```

- [ ] **Step 2：运行确认失败；实现**

- 工具栏：置顶、标为未读、归档、打印四个图标按钮，一个「分享」，一个「⋯」。「⋯」里放在新窗口打开、下载、发布详情、重新生成版式预览。现有的 `#detail-publication` 等 id 照样保留。
- 右栏原来的「目录 / Codex / Claude Code / 展开」标签取消：目录挪到左栏，会话改用选择器切换。`[data-article-mode]` 的状态机保留，因为手机端（Task 9）还要用。
- PDF、图片、HTML 预览、表格去掉外层卡片。表格套用 `.fp-board` 的样式。

- [ ] **Step 3：跑测试**

`python test/ui-redesign.py`、`python test/ui-review.py`（重点是文件导航和文章会话那些测试）、`python test/share-owner-ui.py` 全部通过。

- [ ] **Step 4：截图，提交、rebase、推送**

提交说明：`Three-pane document page with reading typography and margin comments`。

---

### Task 9：文档页（手机）

**Files:**
- Modify: `lib/views.mjs`（`itemPage` 的手机结构）, `static/app.css`, `static/article-sessions.js`（底部弹出层的开关逻辑）, `test/ui-redesign.py`

**Interfaces:**
- Consumes：Task 8 的结构、`.fp-sheet`（Task 2）、`[data-article-mode]`。
- Produces：底部工具栏 `.fp-doc-bar`，三个按钮的 `data-sheet` 分别是 `toc`、`comments`、`agent`。弹出层里复用 `#article-rail` 的内容和状态。

- [ ] **Step 1：写测试**

```python
def test_phone_doc_first_screen_shows_first_sentence(self):
    p = self.page(390, 844); p.goto(self.base + '/p/alpha/search-report')
    first = p.locator('.fp-doc-main .prose p').first.bounding_box()
    self.assertLess(first['y'], 844 - 64)  # 在底部工具栏上方
def test_phone_doc_bar_opens_sheets(self):
    ...
    p.locator('.fp-doc-bar [data-sheet=agent]').click()
    self.assertTrue(p.locator('.fp-sheet #article-message').is_visible())
def test_phone_composer_not_hidden_by_keyboard_bar(self):
    ...  # 聚焦 #article-message 以后，它的底边在可视区域内（用 visualViewport 计算）
def test_phone_multi_file_tabs_scroll_horizontally(self):
    ...  # 发一份有 20 个文件的条目；页面不横向溢出，文件标签条可以横向滚动
```

- [ ] **Step 2：运行确认失败；实现**

- 顶栏：返回、截断的标题、「⋯」。正文前只有大标题和一行元信息。
- 置顶和分享收进「⋯」。
- 底部工具栏：目录 · 批注（带数字）· 问 Agent。会话功能关着时，不显示「问 Agent」。
- 「目录」弹出层分两个标签页：「目录」和「清单与交接」。第二个标签页放验收清单和交接卡，见规范第 5.11 节。

- [ ] **Step 3：跑测试**

新测试和 `python test/ui-review.py` 的手机测试都要通过。

- [ ] **Step 4：截图，里程碑发给用户，提交、rebase、推送**

提交说明：`Content-first phone document page with bottom sheets`。

---

### Task 10：其余页面套用

**Files:**
- Modify:
  - `lib/views.mjs`：`promptPage`、`settingsPage`、`loginPage`、`pairPage`、`notFoundPage`、审批和待办的渲染；
  - `lib/version-review-views.mjs`、`lib/workflow-views.mjs`、`lib/template-views.mjs`、`lib/decision-views.mjs`、`lib/handoff-views.mjs`；
  - `lib/share-owner-views.mjs`、`static/share-owner.css`、`static/workflows.css`、`static/app.css`；
  - `welcome/zh/*`、`welcome/en/*`（只改样式说明，不改文字）；
  - `test/ui-redesign.py`。

- [ ] **Step 1：写测试**

```python
def test_forms_use_rows_not_cards(self):
    for path in ['/p/alpha/approval-item', '/prompts/' + self.pid, '/settings']:
        p = self.page(1440, 900); p.goto(self.base + path)
        self.assertEqual(p.locator('.ap-q .ap-q, .card .card, .sheet .sheet').count(), 0)
def test_compare_page_uses_shell(self):
    p = self.page(1440, 900); p.goto(self.base + self.compare_href)  # 用一条有 v1、v2 的条目生成对比链接
    self.assertEqual(p.locator('.fp-rail').count(), 1)
    self.assertEqual(p.locator('.sheet .sheet, .card .card').count(), 0)
def test_agent_names_are_not_coloured_text(self):
    p = self.page(1440, 900); p.goto(self.base + '/')
    colours = set(p.locator('.fp-board-row .fp-col-source').evaluate_all('es => es.map(e => getComputedStyle(e).color)'))
    self.assertEqual(len(colours), 1)
def test_no_category_colours_remain(self):
    css = (ROOT / 'static/app.css').read_text()
    self.assertNotRegex(css, r'--cat-(plan|report|approval|todo):\s*#')
def test_lan_pairing_page_readable_in_dark(self):
    ...  # 深色模式下，配对页的正文颜色和背景对比度 ≥ 4.5（用 getComputedStyle 计算）
```

- [ ] **Step 2：运行确认失败；实现**

- 选择题一个选项一行，选项之间用分隔线，选中时整行变浅橙底。必填标记和错误提示放在统一位置。
- 版本对比、工作流页面、分享对话框和分享管理、欢迎页、错误页、局域网配对页，统一套上外壳和组件样式。
- 删掉 `--cat-*` 和项目头像的随机颜色。`avatar()` 改为输出无色的首字。
- Claude 和 Codex 的名字一律用墨色文字，品牌色只留在它们各自的小图标上。时刻表的"来源"一列是 `.fp-col-source`。

- [ ] **Step 3：跑测试**

`python test/ui-review.py`、`python test/ui-workflows.py`、`python test/ui-sharing.py`、`python test/share-owner-ui.py`、smoke 全部通过。

- [ ] **Step 4：截图，提交、rebase、推送**

提交说明：`Apply the design system to remaining workbench pages`。

---

### Task 11：公网分享阅读页

**Files:**
- Modify: `lib/share-public-views.mjs`, `static/share-public.css`, `static/share-public.js`（只改选择器）, `lib/share-server.mjs`（只在 CSP 需要加载新字体或 ds.css 时改）, `test/share-rendering.mjs`, `test/ui-sharing.py`

**Interfaces:**
- Consumes：`ds.css` 和阅读字体。分享服务器要能提供 `/static/ds.css` 和这些字体文件。这一步必须走分享服务器自己的静态资源白名单，不能借用工作台的路由。
- Produces：页眉是 `.fp-share-mast`，正文沿用 `.prose` 的阅读排版。

- [ ] **Step 1：写测试**

```js
test('share reader has masthead and reading column, no workbench shell', async () => {
  const html = await shareReaderPage({ share, file, nonce: 'n', csrf: 'c', pdfReady: false });
  assert.match(html, /class="fp-share-mast"/);
  assert.doesNotMatch(html, /fp-rail|fp-tabbar|fp-berths/);
});
test('share server serves only whitelisted design assets', async () => {
  // 请求 /static/ds.css 和阅读字体，返回 200
  // 请求 /static/app.js 和 /api/sessions，返回 404
});
```

- [ ] **Step 2：运行确认失败；实现**

- 页面顶部是一条细 navy 页眉：标志、"只读文档"、到期时间。
- 正文用和工作台文档页同一套阅读排版。
- 访客评论入口的权限和提示文字保持不变。

- [ ] **Step 3：跑测试**

`node --test test/share-rendering.mjs test/share-server.mjs` 和 `python test/ui-sharing.py` 都要通过。

- [ ] **Step 4：截图，提交、rebase、推送**

提交说明：`Restyle the public share reader`。

---

### Task 12：收尾、全面验收、请用户批准合并

**Files:**
- Modify: `static/app.css`（删掉已经没用的旧样式）, `README.md` 和 `README.zh-CN.md` 的截图（`docs/readme/*.png`，用合成数据重拍）, `docs/design/unified-redesign.md`（补实施中的取舍）

- [ ] **Step 1：删无用样式**

用 `test/design-shots.py` 截出所有页面，对比删除前后，确认没有变化，再删掉没有任何模板和 JS 引用的旧 class。

- [ ] **Step 2：跑全部测试**

运行 `npm test`、`python test/ui-review.py`、`python test/ui-workflows.py`、`python test/ui-sharing.py`、`python test/share-owner-ui.py`、`python test/ui-redesign.py`、`node test/e2e.mjs --service none`，全部通过。

- [ ] **Step 3：自查设计**

按 impeccable 的 critique 标准（`~/.claude/skills/impeccable/reference/critique.md`）完整走一遍：所有页面，两种尺寸，浅色和深色。P0 和 P1 问题当场修掉，再截一次图。

- [ ] **Step 4：重拍 README 截图**

用合成数据，替换 `docs/readme/` 下的图片。

- [ ] **Step 5：rebase 到最新 main，推送，等 CI 在三个系统上全部通过**

- [ ] **Step 6：交给用户批准**

截图和改动说明发到 `redesign-progress` 的新版本，附一张审批单问"可以合并到 main 并发版吗"。用户同意后：
1. 在分支上写 `CHANGELOG.md` 新版本一节，说明界面全面改版、没有数据迁移；
2. 改 `package.json` 和 `package-lock.json` 的版本号；
3. 开 PR，合并。

用户不同意就按意见改，回到 Step 2。
