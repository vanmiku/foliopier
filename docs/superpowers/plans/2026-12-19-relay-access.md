# FolioPier 经中转访问 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 让工作台可以放在一个「中转」后面使用：本机上的一个连接程序把远处浏览器的请求转到 127.0.0.1，工作台认出这类请求，给它「远程设备」的权限，页面里的地址、样式脚本和通知链接都换成中转的公开地址。另外补一类通知：从别的设备发给智能体的消息，回复完了推一条。

**做法：**
- 中转先在本机登记（`foliopier relay add`），拿到一个令牌。连接程序每个请求都带上这个令牌，工作台据此把请求归为 `relay` 类。
- `relay` 类和 tailnet 设备权限一样，只有「管这台电脑」的几件事不行：改访问方式、更新、开机启动和安装步骤、在 Finder 中显示、改谁能给会话发消息。
- 样式和脚本改成按文件内容算版本号，并能导出一份，中转方可以自己托管，不必每次都向这台电脑要。

**技术栈：** Node（`node:http`，无新依赖）、原生 JS、`node --test`、`test/smoke.sh`。

**依据：** 中转访问的设计说明（不在本仓库）中写开源部分的那一节。本计划只写开源这一侧，写成通用功能，不出现任何具体中转服务的细节。

## 全局约束

- **工作区。** 从 `origin/main`（v0.4.8 或更新）新开一个 git worktree，建分支 `feat/relay-access`。本地 `main` 上别的会话还有没提交的改动，绝不碰。
- **不推送、不合并、不打标签。** 推到 `main` 会自动发版，一律等用户说「发布」。
- 不加运行时依赖。服务端仍是纯 `node:http`。
- 界面和命令行文字走 `t()` / `T()`，中文写进 `lib/locales/zh.mjs`，跑 `node test/i18n-check.mjs`。
- 命令行给 agent 用的输出要有 `--json`，包含 `ok`、`fix` 提示和 `human` 步骤，并且可以重复运行。
- 不调用只在 Unix 上有的工具。路径都用 `path.join`。
- 测试只用虚构内容。服务器测试照 `test/reveal-server.mjs` 的做法：临时 `MYDASH_HOME`、临时端口、删掉 `MYDASH_*` 环境变量。
- 全部测试要在干净环境里跑：`env -i HOME="$HOME" PATH="$PATH" LANG=en_US.UTF-8 npm test`（会话自带的环境变量会造成假失败）。
- 公开仓库：不写私人姓名、本机路径和真实内容。
- 固定的名字（后面各任务都按这些写）：

| 名字 | 值 |
|---|---|
| 中转令牌请求头 | `X-FolioPier-Relay` |
| 内容地址请求头 | `X-FolioPier-Relay-Content` |
| 令牌格式 | `fpr_` + 32 个随机字节的 base64url |
| 登记文件 | `state/relays.json`，权限 600，先写临时文件再改名 |
| 请求类别 | `req.mydashWhere === 'relay'`，登记信息在 `req.mydashRelay` |
| 留给中转方的路径前缀 | `/_fp/`（工作台永不使用） |
| 按内容定版本的资源前缀 | `/_a/<资源号>/` |
| 回复通知的等待上限 | 2 小时 |

## 重点检查（各任务的测试里都要覆盖）

1. 浏览器自己伪造 `X-FolioPier-Relay`，从 tailnet 或局域网连进来，要回 403，不能被当成中转，也不能当成 tailnet（Task 2）。
2. 令牌有效但 `Host` 是别的名字（如 `evil.example`），仍然回 421（Task 2）。
3. 中转的写请求不带 `Origin`，或者 `Origin` 是内容子域名，都要回 403（Task 2）。
4. `relay rm` 以后，这个中转已经打开的实时刷新连接（`/events`）在 2 秒内断开，后续请求回 401（Task 2）。
5. 经中转拿到的首页、文档页、设置页、会话页里，不出现 `127.0.0.1`、`localUrl()`，也不出现 tailnet 地址（Task 3）。

---

### Task 1：中转登记和命令行

**文件：**
- 新建：`lib/relay.mjs`
- 修改：`bin/mydash.mjs`（`case 'relay'`，HELP 中英文各加一段）、`lib/locales/zh.mjs`
- 测试：`test/relay-access.mjs`（新建，本任务写其中的单元测试部分）

**接口：**
- 产出：
  - `addRelay({ name, origin, accountUrl = '' }) → { name, origin, accountUrl, token }`。参数不合格时抛出 Error，`err.code` 为 `'NAME' | 'ORIGIN' | 'ACCOUNT_URL'`。同名重复登记时替换旧的，等于换了令牌。
  - `listRelays() → [{ name, origin, accountUrl, created, lastUsed? }]`，结果里不带摘要。
  - `removeRelay(name) → number`，返回删掉了几条。
  - `relayFor(token) → { name, origin, accountUrl } | null`。按 sha256 摘要比对；`lastUsed` 最多每小时写一次，做法同 `lib/remote.mjs` 的 `tokenName`。
  - `relayContentOrigin(value) → string | null`
  - `relayLinkOrigin() → string | null`：最后登记的那个中转的 `origin`，没有就是 null。
  - `relaysVersion() → number`：登记文件的修改时间，Task 2 用它判断有没有中转被撤销。
  - 常量 `RELAY_HEADER = 'x-foliopier-relay'`、`RELAY_CONTENT_HEADER = 'x-foliopier-relay-content'`、`RESERVED_PREFIX = '/_fp/'`。
  - `cmdRelay(pos, opts)`
- 校验规则：
  - `name` 要匹配 `/^[a-z0-9][a-z0-9-]{0,39}$/`。
  - `origin` 用 `new URL()` 解析，只能是 `https:`，或者主机为 `127.0.0.1` / `localhost` 的 `http:`（给测试用）；路径只能是 `/`，不能带查询、片段和用户名；存 `u.origin`。
  - `accountUrl` 只能是空，或者以 `/_fp/` 开头、不含 `//` 的路径。
  - `relayContentOrigin` 只接受 `https:`、路径为 `/`、不带端口以外附加部分的地址，返回 `u.origin`；其余返回 null。

- [ ] **Step 1：写失败的测试。** `test/relay-access.mjs` 开头照 `test/lan-access.mjs` 设临时 `MYDASH_HOME`，再 `import('../lib/relay.mjs')`：
  - `test('addRelay returns a token once and stores only its hash')`：`addRelay({ name: 'hosted', origin: 'https://relay.example' })` 的 `token` 以 `fpr_` 开头；`state/relays.json` 的文本里不含这个 token；文件权限 `& 0o777` 为 `0o600`（Windows 上跳过这一句）；`relayFor(token).origin === 'https://relay.example'`；`relayFor('fpr_wrong') === null`。
  - `test('adding the same name rotates the token')`：登记两次，第一次的 token 失效，第二次的有效，`listRelays().length === 1`。
  - `test('origin, name and account URL are validated')`：以下都抛错，`code` 分别为 `ORIGIN`、`ORIGIN`、`ORIGIN`、`NAME`、`ACCOUNT_URL`：
    - `http://relay.example`
    - `https://relay.example/path`
    - `https://u@relay.example`
    - name `Bad Name`
    - accountUrl `/account`

    以下都接受：`http://127.0.0.1:9`、accountUrl `/_fp/account`。
  - `test('relayContentOrigin accepts only a bare https origin')`：`https://abc.relay.example` 原样返回；`https://abc.relay.example/x`、`http://abc.relay.example`、`''`、`undefined` 都返回 null。
  - `test('removeRelay revokes and relayLinkOrigin follows the latest')`：登记 a、b 两个中转后 `relayLinkOrigin()` 是 b 的地址；`removeRelay('b') === 1` 以后变成 a 的地址；再删 a 以后是 null。
- [ ] **Step 2：** 运行 `node --test test/relay-access.mjs`，预期失败（模块不存在）。
- [ ] **Step 3：** 实现 `lib/relay.mjs`。存储的写法照 `lib/remote.mjs` 的 `saveTokens`。
- [ ] **Step 4：** 实现命令行：
  - `foliopier relay add <name> --origin <url> [--account-url <path>] [--json]`：打印令牌，并说明令牌只显示这一次；`--json` 输出 `{ ok, name, origin, accountUrl, token }`。
  - `relay ls [--json]` 和 `relay rm <name> [--json]`。
  - 出错时 `--json` 给出 `{ ok: false, error, fix }`。
- [ ] **Step 5：** 运行 `node --test test/relay-access.mjs` 和 `node test/i18n-check.mjs`，预期通过。
- [ ] **Step 6：提交。** `git commit -m "Relay access: register relays and their tokens (foliopier relay)"`

### Task 2：认出中转请求，划定权限

**文件：**
- 修改：`server.mjs`（`gate()`、`handlePost()` 开头的来源检查、下面列出的各个接口、`/events` 的连接登记）
- 修改：`lib/lan.mjs`（新增导出）
- 修改：`lib/reveal.mjs`（`onThisComputer`）
- 修改：`lib/views.mjs`、`lib/needs.mjs`（隐藏管电脑的入口）
- 测试：`test/relay-access.mjs`（加服务器部分）

**接口：**
- 用到：Task 1 的 `relayFor`、`relayContentOrigin`、`relaysVersion`、`RELAY_HEADER`、`RELAY_CONTENT_HEADER`。
- 产出（`lib/lan.mjs`）：
  - `isRelayRequest() → boolean`
  - `relayOfRequest() → { name, origin, accountUrl, contentOrigin } | null`
  - `isMachineAdminRequest() → boolean`：请求类别是 `local` 或 `tailnet` 时为真；不在请求里（命令行、后台任务）时也为真。
- 产出（`server.mjs` 内部）：
  - `machineAdmin(req) → boolean`
  - `sameOrigin(req) → boolean`：中转请求要求 `Origin` 恰好等于登记的 `origin`；其他请求沿用现在的规则，即没有 `Origin`，或者 `Origin` 的 host 等于 `Host`。

- [ ] **Step 1：写失败的测试。** 在 `test/relay-access.mjs` 里照 `test/reveal-server.mjs` 起一个服务器，先登记一个中转 `hosted`，`origin` 用 `https://relay.example`：
  - `test('a relay request is accepted only from this computer with a valid token')`：
    - 带有效令牌：`GET /` 回 200。
    - 带 `fpr_wrong`：回 401。
    - 有效令牌，但 `Host: evil.example`：回 421。
  - `test('relay writes need the registered origin')`：
    - `POST /api/pin`（照现有写请求的格式）不带 `Origin`：403。
    - `Origin: https://x.relay.example`：403。
    - `Origin: https://relay.example`：200。
  - `test('machine administration is refused through a relay')`：下面每个请求带有效令牌都回 403：
    - `GET /api/access`、`POST /api/access`；
    - `GET /api/setup`、`POST /api/setup`；
    - `GET /api/onboarding`、`POST /api/onboarding`；
    - `GET /api/https-access`；
    - `POST /api/update` 带 `{ action: 'start' }`；
    - `POST /api/reveal`；
    - 修改会话访问权限的那两个写请求（`server.mjs` 里报错文字为 `can change session access` 的两处）。

    同时 `POST /api/update` 带 `{ action: 'check' }` 不回 403。
  - `test('a relay may send to sessions like a tailnet device')`：经中转 `POST /api/sessions/send` 时，发给一个不存在的会话 id，回应不是 403，错误文字也不含 `Only this computer or a trusted Tailscale connection`。局域网请求照旧回这句 403。
  - `test('removing a relay closes its open event streams')`：经中转打开 `/events` 并读到第一段数据；运行 `removeRelay('hosted')`；2 秒内连接结束；随后 `GET /` 回 401。
  - `test('relay pages hide machine administration')`：经中转打开 `/settings`，页面里没有 `mydash-local-url`，没有「Workbench access」一节，也没有 HTTPS 设置；首页没有「Finish setup」。
- [ ] **Step 2：** 运行测试，预期失败。
- [ ] **Step 3：改 `gate()`。** 在拦 Funnel 那一句之后、`classify` 之前加：
  - 请求带 `RELAY_HEADER` 时，来源地址不是本机（`classify(...) !== 'local'`）就回 403；
  - `relayFor` 找不到就回 401；
  - 找到了就设 `req.mydashWhere = 'relay'` 和 `req.mydashRelay = { ...relay, contentOrigin: relayContentOrigin(req.headers[RELAY_CONTENT_HEADER]) }`，返回 `'ok'`。

  工作台端口和内容端口都走这段。
- [ ] **Step 4：来源检查。**
  - `handlePost()` 开头：中转请求在 `sameOrigin(req)` 为假时回 403，并且不再走 `originOk`。
  - 把所有 `origin && new URL(origin).host !== req.headers.host` 换成 `!sameOrigin(req)`（版本清理、Office 预览、workflow、`/api/setup`、`/api/onboarding`、在 Finder 中显示）。
- [ ] **Step 5：管电脑的接口。** 下面这些地方把 `req.mydashWhere === 'lan'` 换成 `!machineAdmin(req)`：
  - `/api/access` 的读和写；
  - `/api/setup` 的读和写；
  - `/api/onboarding` 的读和写；
  - `/api/https-access`；
  - 两处改会话访问权限的检查。

  `/api/update` 的 `start` 新加 `!machineAdmin(req)` 检查，局域网设备也一起挡住，这是顺手修的老问题。`lib/reveal.mjs` 的 `onThisComputer` 第一行：`req?.mydashWhere === 'relay'` 时返回 false。
- [ ] **Step 6：撤销后断开。**
  - 中转请求打开的 `/events` 回应按中转名字登记，做法同现有的 `lanResponses`。
  - 每秒比较一次 `relaysVersion()`；有变化就把名字已经不在 `listRelays()` 里的回应全部 `destroy()`。
- [ ] **Step 7：页面。**
  - `lib/lan.mjs` 加上三个导出。
  - `lib/views.mjs` 里 `mydash-local-url` 的 meta、「Workbench access」一节、`httpsAccessSettings`、「Finish setup」按钮、首页的 `showSetup`，以及 `lib/needs.mjs` 的 `includeSetup`，条件从 `!isLanRequest()` 改成 `isMachineAdminRequest()`。
  - 分享、Office 工具这些仍按 `isLanRequest()` 判断，中转请求照常可用。
- [ ] **Step 8：** 运行 `node --test test/relay-access.mjs test/lan-access.mjs test/reveal-server.mjs test/https-access.mjs test/sessions.mjs`，预期全部通过。
- [ ] **Step 9：提交。** `git commit -m "Relay access: relay requests act as a remote device; machine settings stay on the computer"`

### Task 3：中转请求里的地址

**文件：**
- 修改：`lib/views.mjs`（内容端口的 meta、设置页的中转一节）、`static/app.js`（没有内容地址时的提示）、`server.mjs`（`/_fp/` 一律 404）
- 测试：`test/relay-access.mjs`

**接口：**
- 用到：Task 2 的 `isRelayRequest`、`relayOfRequest`。

- [ ] **Step 1：写失败的测试。**
  - `test('relay pages never point at this computer')`：先发布几份虚构文档，包括一个 HTML 文件和一份 Markdown。经中转取首页、Markdown 文档页、HTML 文档页、`/settings`、`/sessions`，每页的文本都不含 `127.0.0.1`、`localhost`、`localUrl()` 的值，也不含 `baseUrl()` 的值（测试里把 `MYDASH_BASE_URL` 设成 `http://wb.tailnet-test.ts.net:4870` 来检验）。
  - `test('HTML items use the content origin the relay supplies')`：带 `X-FolioPier-Relay-Content: https://c1.relay.example` 时，`mydash-content-port` 这个 meta 的 `data-origin` 是 `https://c1.relay.example`；不带这个头时，meta 上有 `data-relay-none="1"`，并且没有 `data-origin`。
  - `test('the reserved prefix is never served')`：`GET /_fp/anything` 不论是否经中转都回 404；`server.mjs` 的源码里没有 `'/_fp/` 字样。
  - `test('settings show the relay account link')`：登记时 `accountUrl` 为 `/_fp/account`，经中转打开的设置页里有 `href="/_fp/account"`；本机打开时没有。
- [ ] **Step 2：** 运行测试，预期失败。
- [ ] **Step 3：内容地址。**
  - `lib/views.mjs` 生成 `mydash-content-port` meta 时：中转请求有 `contentOrigin` 就把它写进 `data-origin`；没有就写 `data-relay-none="1"`。
  - `static/app.js` 处理 `iframe[data-src]` 和 `a[data-isolated]` 时，看到 `data-relay-none` 就不加载，改为显示 `T('This kind of document opens on the computer running FolioPier AI.')`。
- [ ] **Step 4：设置页加一节。** 只给中转请求显示：标题 `t('Relay')`，正文 `t('You are using this workbench through {name}.')`；登记了 `accountUrl` 时再给一个链接 `t('Relay account')`。
- [ ] **Step 5：`/_fp/` 一律 404。** 在路由最前面判断 `url.pathname.startsWith(RESERVED_PREFIX)`，回 404。
- [ ] **Step 6：** 运行 `node --test test/relay-access.mjs` 和 `node test/i18n-check.mjs`，预期通过。
- [ ] **Step 7：提交。** `git commit -m "Relay access: pages use the relay's addresses"`

### Task 4：样式和脚本按内容定版本

**文件：**
- 新建：`lib/assets.mjs`、`bin/export-assets.mjs`
- 修改：
  - `server.mjs`：把 `VENDOR_FILES`、`PDFJS` 和 `i18nJs` 挪进 `lib/assets.mjs`；新增 `/_a/` 路由。
  - `lib/views.mjs`：资源地址统一走 `assetUrl()`。
  - `static/pdf-view.mjs`：改成相对地址。
  - `static/app.js`：mermaid 改用资源前缀。
- 测试：`test/relay-assets.mjs`（新建）

**接口：**
- 产出（`lib/assets.mjs`）：
  - `vendorFiles(appDir) → Map<string, string>`：网址路径（如 `vendor/mermaid.min.js`）到磁盘路径；pdfjs 按目录展开 `build/`、`cmaps/`、`standard_fonts/`。
  - `clientI18n(appDir, lang) → string`：就是现在的 `i18nJs` 的内容。
  - `assetId(appDir) → string`：12 位十六进制。对以下文件的「相对路径 + 内容」排序后做 sha256：`static/` 下所有文件、`lib/locales/` 下所有文件、`vendorFiles` 列出的全部文件。不看修改时间，也不看界面语言。
  - `exportAssets(appDir, outDir) → { id, files: number }`：写出 `<outDir>/_a/<id>/static/…`、`vendor/…`、`i18n/en.js`、`i18n/zh.js`。
- 产出（`lib/views.mjs`）：`assetUrl(rel) → string`。普通请求返回 `/${rel}?b=${BUILD}`，与现在一致；中转请求返回 `/_a/${ASSET_ID}/${rel}`。`i18n.js` 在中转请求里写成 `/_a/<id>/i18n/<lang>.js`。中转页面另加 `<meta name="mydash-asset-base" content="/_a/<id>">`。
- 不变：`BUILD`，以及 `/manifest.webmanifest`、`/sw.js`、`/favicon.ico` 这几个根路径（`sw.js` 的作用范围必须是根目录，manifest 和界面语言有关）。

- [ ] **Step 1：写失败的测试。** `test/relay-assets.mjs`：
  - `test('assetId depends on content, not on modification times')`：把仓库里 `static/`、`lib/locales/` 和 vendor 文件复制两份到临时目录，第二份用 `fs.utimesSync` 改掉修改时间，两份的 `assetId` 相等；再改第二份 `static/app.css` 的一个字节，`assetId` 就不同了。
  - `test('exported files equal what the server serves')`：先 `exportAssets(repo, tmp)`；起服务器后经中转取 `/_a/<id>/static/ds.css`、`/_a/<id>/static/app.js`、`/_a/<id>/vendor/mermaid.min.js`、`/_a/<id>/vendor/pdfjs/build/pdf.min.mjs`、`/_a/<id>/i18n/zh.js`，字节和导出的文件逐个相同；`Cache-Control` 含 `immutable`。
  - `test('another asset id is not served')`：`/_a/000000000000/static/ds.css` 回 404。
  - `test('relay pages load assets by content id')`：经中转的首页里有 `/_a/<id>/static/ds.css`，没有 `?b=`；本机打开的首页里仍是 `/static/ds.css?b=`。
  - `test('pdf-view imports are relative')`：`static/pdf-view.mjs` 里不再出现 `'/vendor/`。
- [ ] **Step 2：** 运行测试，预期失败。
- [ ] **Step 3：实现 `lib/assets.mjs`。** 服务器启动时算一次 `ASSET_ID`。
- [ ] **Step 4：`/_a/` 路由。** `GET /_a/<id>/<rest>`：
  - `id !== ASSET_ID` 时回 404；
  - `static/…`、`vendor/…` 交给现有的文件处理；
  - `i18n/<lang>.js` 回 `clientI18n`；
  - 都加 `Cache-Control: public, max-age=31536000, immutable`。

  路径照样过 `safePath` 一类的检查。
- [ ] **Step 5：页面里的地址。**
  - `lib/views.mjs` 里所有 `/static/…?b=`、`/vendor/…` 和 `/i18n.js` 都改用 `assetUrl()`（用 grep 找全）。
  - `static/pdf-view.mjs` 改用 `new URL('../vendor/pdfjs/…', import.meta.url)`；顶部的静态 import 改成相对路径 `'../vendor/pdfjs/build/pdf.min.mjs'`。
  - `static/app.js` 加载 mermaid 和 `pdf-view.mjs` 时，有 `mydash-asset-base` 就加上这个前缀，没有时照旧。
- [ ] **Step 6：导出脚本。** `bin/export-assets.mjs <outDir>` 打印 `{ ok, id, files }`。
- [ ] **Step 7：** 运行 `node --test test/relay-assets.mjs test/page-caches.mjs test/share-pdf.mjs`，再跑一遍冒烟测试 `bash test/smoke-parallel.sh`，预期通过。
- [ ] **Step 8：提交。** `git commit -m "Relay access: assets addressed by content, exportable for a relay to host"`

### Task 5：通知链接

**文件：**
- 修改：
  - `lib/notify.mjs`：`sendTo`、`sendPush`，以及 `createNotifier` 里的两处链接；
  - `lib/webpush.mjs`：订阅记下 `origin`，按订阅生成链接；
  - `server.mjs`：各处 `sendPush` 的调用、订阅接口、设置项；
  - `lib/views.mjs`：设置页的链接选项。
- 测试：`test/relay-notify.mjs`（新建）

**接口：**
- 用到：Task 1 的 `relayLinkOrigin`；Task 2 的 `relayOfRequest`。
- 产出：
  - 消息对象新增 `path`（以 `/` 开头）。同时给了 `link` 时以 `link` 为准，兼容旧写法。
  - `linkBase(cfg = readConfig()) → string`：`cfg.notify?.linkBase === 'local'` 时返回 `httpsUrl() || baseUrl()`；否则有中转就返回 `relayLinkOrigin()`，没有就返回 `httpsUrl() || baseUrl()`。
  - `pushLink(sub, path, fallback) → string`：订阅有 `origin` 时返回 `sub.origin + path`，否则返回 `fallback + path`。
  - `addSubscription(sub, { device, origin })`：`origin` 必须等于某个已登记中转的 `origin`，否则不存。
  - 设置项 `notify.linkBase`：`'auto'`（默认）或 `'local'`。

- [ ] **Step 1：写失败的测试。** `test/relay-notify.mjs`：
  - `test('pushLink uses the origin a browser subscribed from')`：`pushLink({ origin: 'https://relay.example' }, '/p/a/b', 'http://127.0.0.1:4870') === 'https://relay.example/p/a/b'`；订阅没有 `origin` 时用 fallback。
  - `test('other channels link to the relay once one is registered')`：
    - 没有中转时，`linkBase()` 等于 `baseUrl()`。
    - `addRelay(...)` 以后等于中转的地址。
    - 写入设置 `notify.linkBase: 'local'` 以后又等于 `baseUrl()`。
  - `test('a generic webhook receives the relay link')`：本地起一个 HTTP 服务当通用 webhook 通道，`sendPush({ title: 'x', path: '/p/a/b' })` 以后，收到的内容里的链接是 `https://relay.example/p/a/b`。
  - `test('the external comment push carries a link')`：现在那处写的是 `url:` 而不是 `link:`，所以链接是空的（老问题）；改成 `path:` 以后链接非空。用同一个 webhook 测。
- [ ] **Step 2：** 运行测试，预期失败。
- [ ] **Step 3：发送一侧。**
  - 实现 `linkBase` 和 `pushLink`。
  - `sendTo` 里网页推送按订阅分别生成链接，其他通道用 `linkBase() + path`。
  - 下面这些调用都改成传 `path`：
    - 等你回答的问题（`/prompts/<id>`）；
    - 更新通知（`/settings#update`）；
    - 评论复核（`commentReviewPath(...)`）；
    - 外部评论；
    - `createNotifier` 里的新发布和每日汇总；
    - 测试通知（`/`）。
- [ ] **Step 4：订阅一侧。** `/api/webpush/subscribe` 收到中转请求时，把 `relayOfRequest().origin` 交给 `addSubscription`。
- [ ] **Step 5：设置页。** 通知一节在有中转登记时显示一个选项：`t('Links in notifications open')`，两个选项分别是 `t('the relay address')` 和 `t('this computer’s address')`。
- [ ] **Step 6：** 运行 `node --test test/relay-notify.mjs` 和 `node test/i18n-check.mjs`，预期通过。
- [ ] **Step 7：提交。** `git commit -m "Notifications open the address the reader can reach"`

### Task 6：「回复完了」通知

**文件：**
- 新建：`lib/reply-notify.mjs`
- 修改：`server.mjs`（`/api/sessions/send` 成功后登记；监视 `state/agents/`）
- 测试：`test/reply-notify.mjs`（新建）

**接口：**
- 用到：Task 5 的 `sendPush({ title, body, path })`。
- 产出：
  - `shouldWatch(where) → boolean`：`where` 为 `relay` 或 `tailnet` 时为真。`lan` 发不了消息，`local` 是人就坐在电脑前，都不需要。
  - `watchReply({ id, agent, project, sentAt = Date.now() })`：写进 `state/reply-watch.json`，最多保留 20 条，同一个 `id` 只留最新的一条。
  - `checkReplies({ now = Date.now(), stateOf, notify }) → number`：返回这次发了几条。参数说明：
    - `stateOf(id) → { state, at } | null`：读 `state/agents/<id>.json`，做法同 `lib/waiting.mjs` 的 `sessionSeen`。
    - `notify(msg) → Promise`

    每条登记的处理规则：
    - 状态为 `idle`，且 `Date.parse(at) > sentAt`：发 `{ title: t('{agent} replied', { agent }), body: project || '', path: '/sessions/' + encodeURIComponent(id) }`，然后删掉这条。
    - 状态为 `ended`：直接删掉。
    - `now - sentAt > 2 * 3600_000`：删掉。
    - 其他情况保留。
  - 通知正文只写项目名，不写消息内容。项目名用会话列表把会话归到项目时用的同一个函数来求（`listSessions(project)` 用的那个）。
  - 静音的项目不发。发送时机和新发布用同一套规则（`lib/notification-rules.mjs` 的 `maySendInstantly('publication', project)`）。

- [ ] **Step 1：写失败的测试。** `test/reply-notify.mjs` 设临时 `MYDASH_HOME`，`stateOf` 和 `notify` 都用假函数：
  - `test('an idle state after the send notifies once')`：`watchReply({ id: 's1', agent: 'claude', project: 'garden', sentAt: 1000 })`，`stateOf` 返回 `{ state: 'idle', at: new Date(2000).toISOString() }`。第一次 `checkReplies` 返回 1，`notify` 收到的 `path` 为 `/sessions/s1`、`body` 为 `garden`；再调一次返回 0。
  - `test('an idle state from before the send does not count')`：`at` 早于 `sentAt`，返回 0，登记还在。
  - `test('busy keeps waiting, ended and expiry drop the watch')`：
    - `busy` 时保留；
    - `ended` 时删掉，并且不发通知；
    - `now` 超过 `sentAt + 2h` 时删掉，也不发。
  - `test('only remote senders are watched')`：`shouldWatch` 对 `relay`、`tailnet` 为真，对 `local`、`lan` 为假。
  - `test('at most 20 watches are kept')`：登记 25 条后只剩最新的 20 条。
- [ ] **Step 2：** 运行测试，预期失败。
- [ ] **Step 3：** 实现 `lib/reply-notify.mjs`。
- [ ] **Step 4：接进服务器。**
  - `/api/sessions/send` 发送成功（回应 `ok` 为真）并且 `shouldWatch(req.mydashWhere)` 时调用 `watchReply`。
  - `fs.watch(state/agents)` 加 500 毫秒防抖，再加一个 30 秒定时器作保底，有登记时才调用 `checkReplies`。
  - `notify` 传 `sendPush`。
- [ ] **Step 5：** 运行 `node --test test/reply-notify.mjs test/sessions.mjs test/terminal-delivery.mjs`，预期通过。
- [ ] **Step 6：提交。** `git commit -m "Notify when an agent replies to a message sent from another device"`

### Task 7：说明文档和发版准备

**文件：**
- 新建：`docs/relay.md`（英文，开源仓库的说明文档用英文）
- 修改：`AGENTS.md`（Layout 表加 `lib/relay.mjs`、`lib/assets.mjs`、`lib/reply-notify.mjs`、`bin/export-assets.mjs` 四行；Conventions 加一条「Relay access」）、`package.json`（`test` 脚本加三个新测试文件）、`CHANGELOG.md`（0.5.0 一节）、`package.json` / `package-lock.json` 版本号改为 0.5.0、`skills/mydash/SKILL.md` 不动

- [ ] **Step 1：写 `docs/relay.md`。** 写给想在工作台前面接自己中转的人，内容包括：
  - 登记命令和令牌；
  - 连接程序必须做的事：
    - 每个请求带令牌；
    - `Host` 写 `127.0.0.1:<端口>`；
    - 去掉浏览器发来的同名头和 `X-Forwarded-*`；
    - 写请求原样转发浏览器的 `Origin`；
  - 中转请求能做和不能做的事；
  - `/_fp/` 和 `/_a/` 两个前缀；
  - `bin/export-assets.mjs`；
  - 中转方自己负责登录。没有登录保护的中转等于把工作台公开到网上，开头就用醒目的话写明。
- [ ] **Step 2：** 更新 `AGENTS.md` 和 `package.json` 的测试列表。
- [ ] **Step 3：写 `CHANGELOG.md` 的 0.5.0 一节**，说明：
  - 新增经中转访问；
  - 「回复完了」通知；
  - 通知链接的变化；
  - 局域网设备不能再触发更新。

  文字用开源仓库现有的风格。用 `npm version 0.5.0 --no-git-tag-version` 改版本号。
- [ ] **Step 4：全部验证。**
  - `env -i HOME="$HOME" PATH="$PATH" LANG=en_US.UTF-8 npm test`：Node 测试 0 失败，冒烟测试「失败 0」，i18n 通过。
  - `node test/e2e.mjs --service none`
  - `python test/ui-review.py`
  - `node --test test/agent-registry.mjs test/design-system.mjs`
- [ ] **Step 5：提交。** `git commit -m "FolioPier AI 0.5.0: relay access"`。**不推送、不合并到 main、不打标签**，等用户说「发布」。
- [ ] **Step 6：安全审查一次。** 这次改动涉及权限和对外开放，按用户的规矩在全部做完后审一次，只审一次。审查范围是 `git diff origin/main...feat/relay-access`，重点看 Task 2 和 Task 3。审出的问题修完以后，自己核对并跑测试，不再复审。
- [ ] **Step 7：汇报。**
  - 用 `foliopier publish` 发一份中文结果报告给用户，写明分支、提交、测试结果和审查结论。
  - 告诉提出这项需求的会话：分支名、最后一个提交，以及导出资源的命令和这一版的资源号。
