# Existing-install compatibility

FolioPier AI is the new product name. It continues the same repository, version history and installation; users do not need to migrate documents or grant broader Agent permissions.

- `foliopier` is the primary command. `mydash` remains an equivalent alias, including on Windows. Both use the same configuration and files.
- Existing storage remains under `~/.mydash`, or the configured `MYDASH_HOME`. Service IDs, Agent hook paths/markers, rule filenames, cookies, browser storage and protocol headers retain their legacy identifiers. These identifiers do not create a second installation.
- Existing managed permissions retain the old command and add the equivalent new command only for the same operations. Existing sending/viewing choices and original Agent permissions remain in effect.
- The Antigravity connection is new. An existing install with session viewing on lists Antigravity conversations without running anything (discovery only reads), and if the sending switch is already on, you can send to those conversations too. Its configuration is written only inside `~/.gemini/config` (`GEMINI.md`, `skills/mydash`, `hooks.json`), by `foliopier integrate antigravity`, `foliopier integrate all` or the setup step on the web page (which previews the changes first), and kept up to date by later updates once it has been added; Gemini CLI's own files are never touched. It uses Antigravity's local internal interface, which is not a public API, so an Antigravity update can make it unavailable until FolioPier AI is updated. The hooks then take over questions, and by default approvals stay in Antigravity, as described in [the connection guide](sessions.md#antigravity).
- The WorkBuddy connection is new. An existing install with session viewing on lists WorkBuddy conversations without running anything (discovery only reads). Its configuration is written only as `CODEBUDDY.md`, `skills/mydash` and three hooks in `settings.json` inside `~/.workbuddy` and `~/.workbuddy-ai`, for the editions that are installed, by `foliopier integrate workbuddy` or the setup steps on the page; `--remove` takes out only what was added.
- The GitHub repository is renamed in place to `vanmiku/foliopier`. Older Git URLs continue through GitHub's redirect; installed copies can find new stable tags through their saved source remote. Do not reuse the old repository name for another repository.
- Existing Tailscale devices and URLs keep their actual names. New dedicated nodes default to `foliopier`; the installer reports the actual assigned name when there is a collision. Always use the reported address.
- Notification grouping and existing DingTalk robot keyword compatibility keep their legacy identifiers. This avoids breaking notification subscriptions or group-robot security settings.
- Existing user documents and previous releases are not rewritten. New icons and visible product labels appear after updating; some home-screen launchers may require refreshing or re-adding the shortcut to pick up changed artwork.

## 已有安装

产品现在叫 FolioPier AI，仍沿用同一个仓库、版本记录和安装。`foliopier` 为主要命令，旧的 `mydash` 命令继续可用，两者访问同一份数据与配置。

已有数据目录、服务、Hook 标记、浏览器状态与协议字段保留兼容；不用搬动文件。已有会话查看与发送选择、原 Agent 权限继续生效。Antigravity 是新增的接入。已开启会话查看的现有安装，不用运行任何命令就能看到 Antigravity 的会话（发现会话只读）；如果发送开关本来就开着，也能向这些会话发消息。它的配置只写入 `~/.gemini/config`（`GEMINI.md`、`skills/mydash`、`hooks.json`），由 `foliopier integrate antigravity`、`foliopier integrate all` 或网页上的设置步骤（会先预览改动）写入，加入之后会随后续更新保持最新；Gemini CLI 自己的文件不会动。它依赖 Antigravity 的本机内部接口，该接口不是公开 API，Antigravity 更新后可能暂时用不了，此时由钩子接手提问，确认默认仍留在 Antigravity 里问。原 Tailscale 设备地址也不会被改名，后续以安装器给出的实际地址为准。WorkBuddy 也是新增的接入：已开启会话查看的安装会直接列出它的会话（只读）；配置只写进已安装版本的 `~/.workbuddy`、`~/.workbuddy-ai` 里的 `CODEBUDDY.md`、`skills/mydash` 和 `settings.json` 的三个钩子，由 `foliopier integrate workbuddy` 或网页上的设置步骤写入，`--remove` 只撤掉加进去的部分。

更新不会改写你过去发布的文章。若手机主屏图标仍显示旧画面，可刷新或重新添加快捷方式。
