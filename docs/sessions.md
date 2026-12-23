# Conversations beside an article

[中文](sessions.zh-CN.md)

In Settings, enable **Show terminal sessions** to read recent project conversations. Enable **Allow messages to connected agents** separately to send. Both settings are off by default on a new installation. Turning viewing on exposes original conversation text to browsers authorized to open this workbench, including approved LAN devices.

If viewing is off, the new-feature introduction appears once in this browser. **Go to session settings** opens the exact settings section; the viewing and sending switches remain your choice. **Learn about conversations** in Settings reopens the introduction. Reading Contents or closing the mobile conversation panel pauses its polling; opening it resumes updates.

Each article has one row of tabs: **Claude Code / Codex / Antigravity / WorkBuddy / OpenCode / DeepSeek / OpenClaw / Grok / Comments**, showing only the agents this project uses. Articles with the same canonical project folder share the current Agent choice and manually selected conversation in this browser tab. Two unrelated folders with the same name do not share a conversation. Worktrees resolve to their main project folder. Republishing an article from its current folder updates that article's project association; missing or ambiguous folders are explained instead of guessed.

Resumed Codex rollout files may include a continuation ID suffix. FolioPier AI validates the original thread ID in the launch header and selects the newest valid transcript. Background App owners are located through read-only routing, then their exact ownership and input capability are verified. Saved Codex messages appear before App discovery finishes. With web messaging enabled on macOS, opening a visible Codex conversation panel automatically opens that existing thread on the hosting Mac in the background. This works from a trusted Tailnet phone too; the phone does not launch its own App. No placeholder message is sent. Contents, closed mobile panels, hidden pages and view-only access do not wake the App. Attempts are deduplicated and rate limited, and open only the selected thread. The hosting Mac needs a logged-in GUI session with Codex installed; sign-in and App permission prompts still require that user's interaction. Retry connection retains the draft. Other platforms retain their existing connection methods.


Newer Codex clients can instead use the shared app-server daemon. FolioPier AI connects to its existing private Unix WebSocket, verifies the original thread and project, and enables sending only when Codex explicitly permits direct input. An already loaded session needs no Desktop App wake or preliminary message. If the shared daemon has not loaded the thread, FolioPier AI checks the original desktop connection and the Codex message queue. Protected threads stay view-only. The page shows which connection it verified.

On macOS, if neither direct connection is available and the bundled Codex CLI supports the native message queue, eligible desktop conversations show **Codex message queue available**. FolioPier AI checks the saved conversation and project before adding the message. The original Codex conversation picks it up when it is ready. If it is closed or its queue is paused, open the conversation in Codex to continue. The page keeps the message marked as queued until the original conversation records its message ID.

While Codex is working, **Send after this turn** queues the message. **Steer now** is available when the shared app-server can accept input into the current turn. If that turn ends before Codex accepts the message, the draft stays in the composer.
## Connection capabilities

| Connection | Read recent messages | Send text | Send images | Delivery behavior |
|---|---|---|---|---|
| Codex App, local IPC adapter | Yes | Yes, to the original thread; macOS can open it automatically | PNG, JPEG, WebP, GIF | Up to five unfinished messages per thread; queued while busy; durable recovery after service restart |
| Codex CLI in a verified tmux pane | Yes | Yes, when the terminal input is confirmed empty | No | Matches the transcript's user receipt and task completion; no automatic resend |
| Antigravity app, local internal interface | Yes | Yes, only to an idle conversation with nothing waiting for you; a busy one is refused, nothing is queued | PNG, JPEG, WebP, GIF | Matched to the conversation's own steps; replies and error replies are followed; no automatic resend |
| Claude Code in a verified tmux pane | Yes | Yes, when the terminal input is confirmed empty | No | Matches the original receipt and reply boundary; no automatic resend |
| WorkBuddy, both editions | Yes | Not yet | No | None |
| OpenCode 2, its local service | Yes | Yes; a message sent while it works waits in OpenCode's own queue until the turn ends | PNG, JPEG, WebP, GIF | Each message has a fixed ID, so a repeated send cannot arrive twice; followed to the end of its turn |
| DeepSeek Harness (`dsh`) | Yes | No | No | None |
| OpenClaw | Yes | No | No | None |
| Grok Build | Yes | No | No | None |
| Claude App Code session with Remote Control | Yes, when linked | Yes, when idle, connected and permitted by the account | No in FolioPier AI 0.2.1 | Uses the same Remote Control thread; matches its client event to the subsequent worker response and result |

The workbench runs on macOS, Linux and Windows. The direct Codex App connector currently requires a private local Unix socket and is not implemented on Windows. Automatic CLI process-to-tmux matching requires macOS or Linux. Claude App Code discovery is implemented for its native per-account session directory, with remote/cloud, SSH and WSL sessions excluded. The Antigravity connection needs the Antigravity app running on the computer that hosts FolioPier AI. These connection adapters are opt-in preview features; their platform coverage is narrower than the workbench's.

The Codex adapter checks the App's local protocol versions (stream 11, start-turn 2), local ownership and canonical project folder. An incompatible App pauses sending. It does not start another CLI or change the original Agent's permissions, model or sandbox.

## Connect and send

1. Open the project in the original Agent and keep its conversation running. Older Codex sessions can be discovered without previously installed FolioPier AI hooks. Large histories are indexed incrementally; a known thread ID can be read directly.
2. For Codex App on macOS, enable web messaging and open its tab beside the article; FolioPier AI can wake the existing original thread without a preliminary message. On other supported IPC environments, open the original local thread. For Claude App Code, open the session details and enable **Remote Control**, then keep the session connected. The `/remote-control` command is for supported CLI environments and can be unavailable inside the App. Use your existing signed-in Claude account. Account eligibility, organization policy, Trusted Devices and usage limits still apply. See [Anthropic's Remote Control guide](https://code.claude.com/docs/en/remote-control).
3. For a CLI, run it inside tmux. FolioPier AI validates the process start time, session, TTY and pane. A prompt with a draft, an approval, recent terminal typing or an unrecognized screen prevents sending. FolioPier AI never types into an arbitrary shell.
4. Select the Agent tab. The conversation title and automatic/manual target mode stay visible. Click the title to open the searchable conversation picker, showing work state, latest-project marker, update time, recent message preview, connection source and short ID. The list overlays messages without moving them. Opening a newer thread does not silently retarget an edited question, an outstanding delivery or a conversation you are reading back through.
5. Write a message. Only your text is sent by default. Attach an article passage explicitly. On a Codex App connection, choose **Add images** or paste an image; up to four images, 5 MB each. Images may be sent without text.

Sending is available on the hosting computer and trusted Tailnet connections. Approved ordinary LAN browsers can read conversations but cannot send, upload/read attachment files, manage deliveries or change session settings.

## Queues, errors and recovery

Every unfinished delivery has its own card and action. Completed, cancelled and stopped notices automatically disappear after five seconds; old successes are not replayed when opening another article or refreshing. Use the × button to dismiss a notice while keeping the message and Agent work. Hidden pending messages remain accessible through **Show message status** so you can still cancel or resolve them. New errors, unconfirmed delivery or confirmation requests can surface again; errors are not automatically dismissed. These preferences apply to this browser tab and original conversation. Undispatched Codex App messages expire after 30 minutes instead of sending much later. You can cancel an undispatched Codex App message. For an unconfirmed delivery, inspect the original App first and use **I checked Codex App. Stop waiting.** to unblock the queue. This does not stop work already executing in Codex.

Claude Remote Control currently accepts messages from FolioPier AI only while idle; it does not queue them during a running turn or approval. This avoids attributing the previous task’s completion to a new message. Claude App may label a Remote Control message as coming from another session and apply its existing permission protections. Account quota errors appear in the conversation and end the reply wait; they do not mean the message was never delivered.

“Delivered” and “completed” are separate states. An Agent processing error does not imply a failed send. Codex App retries that continue the same task are followed without resubmitting the user message. Uncertain delivery is never automatically repeated. Conversation or approval prompts still need the original Agent's existing confirmation flow.

If a connection is unavailable, the article's question can remain as a draft. On macOS, **Connect and send** first persists the message in the durable queue and wakes the original App thread. It waits for that thread to connect and become idle; you can cancel before dispatch. Other unavailable connections keep the question as a draft; **Record a question** does not submit it. Drafts, quotes, attachment references and reading positions are kept in this browser tab and separated by article version, file, Agent and conversation. Private mode or clearing browser storage can remove them. Messages show a recent bounded window, rather than the entire transcript; tool output and internal reasoning are omitted. There is no “all history” search in this release.

## Antigravity

Antigravity is connected through the local internal interface of its desktop app (its language server on this computer). That interface is not a public API: if an update changes it, or Antigravity is not running, FolioPier AI says why in **Settings → Questions from your AI tools** and in `foliopier doctor`, and the features below fall back as described. Run `foliopier integrate antigravity` once to add the guidance and hooks.

- **Questions and approvals.** Antigravity's choice questions and its command approvals appear in FolioPier AI and in the app at the same time. The first answer counts; the other side closes and says it was answered. File-edit approvals are asked in Antigravity for now. The approvals setting also has an away option: while you are at this Mac, approvals are asked only in the app; once you have been away for the minutes you set, a command approval that is still waiting also shows here, and the first answer counts. Allowing a command here allows it once; there is no "always allow" from FolioPier AI. Devices you approved on the same Wi-Fi can answer these Antigravity approvals too, commands included.
- **When the interface is unavailable**, hooks take over. With the default settings, a question is asked in FolioPier AI when you are away from this Mac and in Antigravity otherwise, and approvals stay in Antigravity. With the away option, command and file-edit approvals are held here while you are away from this Mac, for up to about 10 minutes; if you have not answered by then, Antigravity asks in its own window. A question that stays in the app says so on the page. Nothing that was not delivered is ever shown as delivered.
- **Plans.** A plan that needs your review shows its text in FolioPier AI, with a reminder to approve it in the app. A plan over 60,000 characters is cut off, and the card says so. The approval is given in Antigravity only.
- **Messages and images.** The article's Antigravity tab can send text and up to four images (5 MB each) to the selected conversation, once sending is enabled. The conversation must be idle and not waiting for you. Delivery shows as sent, working and completed; if the app answers with an error, the page shows a short excerpt of it. If the conversation was rewritten in the app, the page says the message cannot be confirmed instead of guessing.
- **Sessions.** Conversations are listed with their running state, and each is filed under the folder you opened in Antigravity.
- **Settings.** The Antigravity fields in **Settings → Questions from your AI tools** set how questions and approvals are asked and after how many idle minutes you count as away.

## Image storage

Settings → **Conversation images** shows the local storage size and cleanup actions. Removing an unused image from a draft releases its upload. Unreferenced uploads expire 30 days after upload or their latest read; cleanup runs when another image is uploaded, and the settings page provides explicit cleanup.

**Clean unused uploads** can remove attachments from unsent drafts, so they may need to be attached again. Queued, active and sent delivery references are retained. **Delete completed attachments** additionally removes files retained for completed conversations, after explicit confirmation. This may make older history images unavailable. Queued and active deliveries remain protected. The upload store is capped at 256 MB (including manifests) and roughly 1024 image pairs; cleanup provides a way to reclaim capacity. Text delivery records remain as private local files for retry deduplication and history, independently of image cleanup.

## Answering Codex desktop questions from the web

Keep **Ask in Codex and here at the same time** in **Settings → Codex choice questions**. With an active desktop connection, FolioPier AI submits directly to the original question and confirms when Codex records the reply. If the connection is unavailable, open the original question in Codex and answer it there. **Reconnect Codex** can check the connection before you submit again.

On macOS, if Codex is using a private desktop process that FolioPier cannot reach, wait for running tasks to finish and quit Codex. On the Mac hosting FolioPier, run `foliopier codex-live` to reopen Codex with a private connection for web answers. Use this launcher whenever you want to enable that connection after quitting Codex. Open Codex as usual to use its standard connection. FolioPier checks that the question belongs to the active turn and waits for the original turn to record the answer.

Pending questions appear under **Waiting on you**. By default, FolioPier sends a phone reminder only if the question is still unanswered after 30 seconds. You can change that delay in **Settings → When nobody answers, remind me on my phone**.

## Answering Codex CLI questions from the web

With **Ask in Codex and here at the same time**, a CLI session connected to the shared Codex app-server can receive your web answer while the original turn waits. If the CLI is running without that connection, answer in the terminal. Choose **Ask in the Codex terminal first, then let me answer in either place** if you want the terminal to have a head start.

## Local access and troubleshooting

On the hosting computer, bookmark `http://127.0.0.1:4870/`, or run `foliopier url --local` for a custom port. It works while the foliopier service is running even if Tailscale is off. Other devices need Tailscale or approved LAN access. A fully unloaded Tailscale URL cannot show an in-page warning; use the saved local address. An already-open page shows a recovery notice on disconnect without reloading an unsent question.

For Claude login errors, sign in in the original Claude client. For an account/usage limit or Trusted Devices requirement, resolve it in Claude; FolioPier AI does not change these restrictions. If the App or terminal cannot confirm delivery, inspect the original session before retrying. For an unsupported App protocol, update FolioPier AI or continue in the original App.

See [SECURITY.md](../SECURITY.md) for trust boundaries, credential handling and retained data. The macOS GUI credential helper only reads the existing unlocked login keychain for the background service; it is removed by `foliopier uninstall`.

## Read-only Codex connection diagnostics

If Codex App and the exact thread are open but the connection remains unavailable, run the support probe on the computer hosting FolioPier AI:

```sh
node ~/.mydash/app/bin/diagnose-codex.mjs --session <thread-UUID>
```

A separately supplied copy of `diagnose-codex.mjs` can also inspect an existing 0.2.4 installation. It loads that installation's App bridge and session metadata, without importing the delivery worker. Only read-only initialization, settings, owner discovery and state-following traffic is allowed. The JSON output includes App/FolioPier AI versions, socket security checks and per-RPC error codes; it omits conversation text, model settings and user file paths. It neither opens a thread nor submits a prompt. A successful terminal probe does not prove that the background service has the same environment or permissions.

Explicit protocol-version and missing-handler errors indicate an incompatible connection rather than an unresponsive App. Keep the App's existing permissions; do not remove socket protection to make it connect.

## WorkBuddy

Both editions work, the Chinese one (`~/.workbuddy`) and the international one (`~/.workbuddy-ai`). Run `foliopier integrate workbuddy` once; it sets up whichever is installed.

- **Publishing.** Files published from a conversation go to the folder you chose for it. Conversations without a chosen folder share one project, **WorkBuddy** (**WorkBuddy-AI** in the international edition).
- **Questions.** WorkBuddy's own choice cards can only be answered in its window; the session shows as waiting for you here. The guidance tells WorkBuddy to ask through FolioPier AI instead, in the background: you answer on any device, and the answer starts WorkBuddy again. This needs the app to stay open.
- **Sessions.** Conversations are listed with their titles and running state. You can read them here, but not send messages to them yet.
- **Command approvals** stay in WorkBuddy. By default it runs commands in its own sandbox and rarely asks.

## OpenCode

Works with OpenCode 2, the desktop app or the terminal; sessions of version 1 are not listed. Run `foliopier integrate opencode` once. It adds the rules and the skill, and no hooks: while OpenCode is running, FolioPier AI talks to its local service on this computer.

- **Your own rules.** OpenCode reads `~/.claude/CLAUDE.md` as long as it has no `~/.config/opencode/AGENTS.md`. FolioPier AI does not create that file then, because your rules in `CLAUDE.md` would stop applying; it adds only the skill. Once you have written an `AGENTS.md`, run the command again to add the rules there.
- **Questions and approvals** show in OpenCode and here at the same time; the first answer counts and the other closes. Allowing a command here allows it once. The folder and other settings a command runs with are shown next to it. A request that is too long to show in full, contains invisible characters, or is of a kind FolioPier AI does not recognise is only a reminder: answer it in OpenCode. **Settings** can turn questions into reminders, and approvals off or on only while you are away from the computer.
- **Sending.** Text and up to four images. If OpenCode is working, the message waits in its queue and goes out when the turn ends; you can remove it there. When it is unclear whether a message arrived, the page says so. Sending needs `foliopier integrate opencode`; a conversation is only ever sent to through the OpenCode release whose database holds it.
- **Sessions** are listed with their titles and running state, read from its database. What a subagent asks or publishes shows under the conversation you are in. Reading the database needs a Node.js version with `node:sqlite` (22.13 or later).
- **When it cannot be reached** (OpenCode not running, or changed by an update), questions stay in OpenCode and sending is off. `foliopier doctor` shows the connection while OpenCode is running.

## DeepSeek Harness

Run `foliopier integrate deepseek` once. It adds the publishing rule and the skill, and no hooks.

- **Publishing.** Files go to the project of the folder the session was started in. The sandbox of DeepSeek Harness limits where a command may write, so it may ask you to approve `foliopier publish`.
- **Sessions.** Sessions are listed with their titles and running state, read from its session files. Subagents, side conversations and sessions without a message from you are left out. Reading the compressed session files needs a Node.js version with zstd (22.15 or later, or 23.8 or later).
- **Questions and approvals** stay in its own window; a session that waits for you shows as waiting here. Messages cannot be sent to its sessions from the page.

## OpenClaw

Run `foliopier integrate openclaw` once. It adds a link to the skill in `~/.openclaw/skills`, where all of its agents find it, and changes nothing else in OpenClaw.

- **Publishing.** Files go to the project of the agent workspace the command runs in, for example **workspace** for the main agent. In another folder, they go to that folder's project. OpenClaw does not tell a command which conversation started it, so the page does not link a file to one.
- **Conversations.** Your conversations with its agents are listed under their workspace, whichever chat app they came from. Scheduled jobs, heartbeats and helpers it starts itself are left out, and so are the notes it adds around your messages. The newer database format needs a Node.js version with `node:sqlite` (22.13 or later) and zstd (22.15 or later, or 23.8 or later).
- **Questions, approvals and messages** stay in OpenClaw.

## Grok Build

Run `foliopier integrate grok` once. It adds a link to the skill in `~/.grok/skills` and changes nothing else in Grok Build, the app that used to be called Cursor.

- **Publishing.** Files go to the project of the folder the conversation was opened in. Its sandbox limits what a command may write and reach, so it may ask you to approve `foliopier publish`.
- **Conversations.** The conversations in its own list are shown here with their titles and whether they are running. Archived ones, subagents and conversations on another computer are left out. The app writes a time only on your messages, to the minute. Full titles and archived marks need a Node.js version with `node:sqlite` (22.13 or later).
- **Questions, approvals and messages** stay in Grok Build.
