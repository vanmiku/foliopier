# Changelog

## 0.6.4 (2026-12-24)

- FolioPier AI has a new logo: a tray with one orange pearl. If you added FolioPier AI to a phone's home screen, remove that icon and add it again from the browser to get the new one.
- Pages stay available when the computer is very busy. When the system took too long to list its processes, the session list asked again for every session, and no page opened until it was done. That, the regular Tailscale check and reading Claude Code's sign-in now happen in the background.
- All icons are redrawn in one style.
- Orange now marks only what is unread or waiting for you, and the main button. Each project keeps its own colour, and the update notice is a single line.
- Long approval forms show how many questions are still open and take you to the next one. The Done list shows each question with your answer.
- Tables no longer break names into single letters in narrow columns. A wide table fades at the edge you can scroll towards.
- Sessions are grouped into waiting, working and idle, and can be filtered by project and agent. A message that did not arrive can be put back into the text box.
- Phones have search on every page and the type and source filters. Buttons are easier to tap.
- The share window folds the options you rarely change into one line that says how they are set.
- On a computer with leftover Tailscale forwards from another account, that account's addresses are refused before the forwards are turned off.

## 0.6.3 (2026-12-24)

- On a computer where no agent is connected yet, the empty home page starts with connecting one. It used to give you a sentence to send to an agent that had no way to publish here. The setup strip on the home page names this step too.
- The note about new features no longer covers an empty home page.
- Text boxes and menus have a darker edge, in light and dark mode, so you can see where to type.
- Long button labels wrap on narrow phones instead of running off the screen.
- With a relay added, the link in Settings to its account page is called "Account and sign-in", like the page it opens.

## 0.6.2 (2026-12-24)

- A document finds the conversation that published it, also when the agent ran the publish command in another folder: a subfolder, a temporary folder, or a folder outside the project. The document page used to say that it can't find the session, and sending comments to the agent was refused. This also covers conversations that begin with a very long message. Documents you already have are fixed too.
- Codex conversations are listed under what you asked, not under the project's `AGENTS.md` rules. The rules and the tags Codex puts around pictures are no longer shown as part of your message.
- Links in notifications keep this computer's address after a relay is added, as long as other devices can open it, for example over Tailscale. They used to switch to the relay address without asking. Settings › Notifications now has three choices: chosen automatically, this computer's address, the relay address. If you had saved the relay address there, it stays.
- Links to your own FolioPier AI pages inside documents, conversations and agents' answers open where you are reading. They carry this computer's full address, so opened through a relay they led out of it, and links with a name the computer had before no longer worked. Shared pages leave such links out.
- With a relay added, the line at the bottom of the page also names the browsers signed in through it.

## 0.6.1 (2026-12-23)

- Grok Build, the app that used to be called Cursor, can be connected with `foliopier integrate grok`. It publishes files into the project its conversation was opened in, and its conversations can be read on the page with their titles and state. Archived conversations and subagents are left out. Questions and approvals stay in Grok Build. The command only adds a link to the skill and changes nothing else there.

## 0.6.0 (2026-12-23)

- OpenClaw can be connected with `foliopier integrate openclaw`. It publishes files into the project of the agent workspace it works in, and your conversations with its agents can be read on the page. Scheduled jobs and heartbeats are left out. Questions and approvals stay in OpenClaw. The command only adds a link to the skill and changes nothing else there.
- Lists show one line of what each document is about, or what changed in the new version. Older days are folded, so the home page is much shorter.
- `/today` starts with the few arrivals to read first and says why: revised after your comments, a new version of something you read, from a project you usually read. The daily summary names the first three. This uses fixed rules, not a model.
- Comments: one button sends all open comments on a document to the agent that wrote it. A comment is sent once, even from two tabs or after a lost connection, and it can be sent again when the message was cancelled or you returned the revision. When the agent cannot be reached, the same button copies them. An agent can add a note to a comment it has already closed, and the comment shows the version that dealt with it.
- A conversation that cannot be written to now says why and offers what helps, instead of an input box that does nothing.
- Settings › Sessions and questions starts with one question: where you want to answer. The settings for each agent are under Advanced, and nothing you had set changes.
- Phones: swipe a row left to pin it, mark it as read or archive it. Only pinned rows still show a pin.
- ⌘K shows the sentence that matched. Session titles no longer show text that the tool added by itself. A permission request shows the command without another tap.
- The setup strip on the home page names what is missing, and leaves once one agent is connected and reminders have somewhere to go.
- The empty home page gives you a sentence to send to your agent.
- Decisions, handoff cards, acceptance checklists, templates and delivery packages are no longer in the menus of projects that never used them. Projects that did keep them, and so does an install with `"workflowTools": true` in `config.json`.
- Sharing errors now ask you to give the diagnostics to your own agent.
- Screen readers: the search results and a document's conversation are announced correctly.
- The Sessions page lists all recent conversations again. After many one-off agent runs without a saved conversation, most of the list could be missing.

## 0.5.5 (2026-12-23)

- OpenCode 2 can be connected, the desktop app and the terminal alike: `foliopier integrate opencode`. It publishes files, and its conversations are listed with their state. Its questions and approvals show in OpenCode and on the page at the same time; the first answer counts and the other closes. Text and up to four images can be sent to a conversation, and a message sent while it is working goes out when the current turn ends. If OpenCode uses your `~/.claude/CLAUDE.md` because it has no `AGENTS.md` of its own, FolioPier AI adds only its skill and does not create that file, since your rules would stop applying.
- DeepSeek Harness (`dsh`) can be connected with `foliopier integrate deepseek`. It publishes files, and its conversations can be read on the page. Questions are still answered in its own window.
- A command approval that contains invisible characters, such as zero-width ones or ones that reverse the text, can no longer be allowed from the page, because what you read may not be what would run. The page says to check it in the agent's own window. This also applies to Antigravity.
- When an answer was sent to an agent and nothing came back, the page now says that it is unclear whether it arrived. It used to say that it had not.
- An answer is no longer sent if the device it came from, or the setting that allows answering here, was withdrawn while it was on its way.

## 0.5.4 (2026-12-23)

- WorkBuddy, Tencent's desktop agent, can be connected: `foliopier integrate workbuddy` sets up the Chinese and the international edition, whichever is installed. It publishes files, and its conversations are listed with their titles and state. Its questions to you can be answered on any device: it asks through FolioPier AI in the background and carries on once you answer. Its own choice cards still have to be answered in WorkBuddy, and messages cannot be sent to its conversations from the page yet.
- `foliopier ask`: stopping the command also closes the question on the page.

## 0.5.3 (2026-12-23)

- Internet shares can now play videos and recordings. A shared Markdown document takes along the files it plays with `<video>` or `<audio>`, and a video or audio file can be shared on its own; visitors can play them and skip around on phones and computers. One share can hold up to 200 MB of video and audio, counted apart from the 20 MB for everything else. Videos inside a shared web page (HTML) still do not play for visitors.
- Shares made before this update do not gain videos by themselves. Share the document again, or publish a new version and approve it in the share's settings.
- An image tag that only appears inside a code block no longer sends that image out with the share.
- Agents a project does not use no longer take up space. A document's right pane shows a tab only for agents that have a session in this project or published the version you are reading, and Settings lists only agents found on this computer or connected here.
- Fixed: Antigravity sessions had no agent name in the ⌘K search.

## 0.5.2 (2026-12-23)

- Fixed: a video written into a Markdown document (`<video src="clip.mp4" controls></video>`) was drawn at its own pixel size, so on a phone it ran off the screen and widened the whole page, and on a computer it ran under the right pane. Videos now stay within the text column, and tall ones within the height of the window.

## 0.5.1 (2026-12-19)

- Terminal sessions: on a Mac whose language puts the day before the month (English UK, for example), a Claude Code session in tmux could show as view-only, so messages could not be sent from the web page. FolioPier AI now reads process start times in one format whatever the system language, and sessions recorded by earlier versions are recognised right after the update.

## 0.5.0 (2026-12-19)

- **License change.** From 0.5.0, FolioPier AI is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0-only), with an additional permission under section 7 for elkjs, the EPL-2.0 layout library that Mermaid bundles (see [LICENSE-EXCEPTIONS.md](LICENSE-EXCEPTIONS.md)). Versions 0.4.8 and earlier remain under the MIT license. Installing and using it works as before; if you modify it and let others use your version over a network, the AGPL asks you to offer them its source.
- Relay access: a service of your own can put the workbench at a public HTTPS address. Register it on this computer with `foliopier relay add <name> --origin https://…`; it gets a token that is shown once, and `foliopier relay rm` revokes it at once. Requests through a relay can do what a trusted Tailscale device can, but cannot change how the workbench is reached, start an update, change setup steps or who can message sessions, or use Show in Finder. Their pages contain no local or Tailscale address. A relay without its own login exposes your workbench to the internet; [docs/relay.md](docs/relay.md) explains what a relay's connector must do.
- When you send a message to an agent from another device (through a relay or over Tailscale), FolioPier AI notifies you once the agent has replied. The notification names the project only, never what was said, and opens that session.
- Notification links: web push opens the address the browser subscribed from. Once a relay is registered, links in other channels (Bark, Telegram, email and so on) use the relay's address; Settings → Notifications can switch them back to this computer's address. Notifications about comments left on a shared document now carry a link; they had none before.
- Stylesheets and scripts are versioned by their contents, so the same release gives the same address on every computer, and relays can cache them.
- Devices on the same Wi-Fi can no longer start an update or change the update mode. Like the other machine settings, these now need this computer or a Tailscale connection.

## 0.4.8 (2026-12-19)

- Fixed: in a document's right pane, switching to Comments made the Claude, Codex and Antigravity tabs turn from icons into names, and back again on the next agent tab. The Expand button, which Comments does not have, now keeps its place there, so the row keeps its width and the tabs keep their look.

## 0.4.7 (2026-12-18)

- Fixed: on a Mac where FolioPier AI starts as a service, the check that runs every minute could not read Tailscale's status, so it always saw Tailscale as unreachable. Launched without a terminal, the Tailscale app's own program started as the app instead of answering as a command line. Renames, the HTTPS check and the tailnet check now run again, and Show in Finder now appears when this computer opens FolioPier AI through its Tailscale address.
- The ⋯ menu's link to the published copy is now called 在新标签页中打开 in Chinese, so it is not mistaken for Show in Finder.

## 0.4.6 (2026-12-18)

- Show in Finder: the ⋯ menu of a document can show the file it was published from in Finder (File Explorer on Windows, the file manager on Linux). It appears only in a browser on the computer running FolioPier AI, and only for files published on that computer; when the source file has moved or been deleted, the menu says so. Versions published from now on remember the source of every file, including images a Markdown document pulled in; older versions find the files named on the command line.
- Fixed: removing the old Tailscale device's startup service from the home page could leave FolioPier AI stopped until it was started again by hand. The cleanup also restarted FolioPier AI's own startup service and started it again before macOS had let go of the old one, which fails. Now FolioPier AI's own service is left alone when nothing about it changed, and when it does change, it is started only after the old one has stopped, with a few retries. If you were caught by this, run `sudo launchctl bootstrap system /Library/LaunchDaemons/mydash.server.plist` once.

## 0.4.5 (2026-12-17)

- Settings no longer has Edit address. Links always use the automatic address: this computer's name in Tailscale, or the name of FolioPier AI's own device on older installs, switching to HTTPS once it passes its checks. A changed address only changed the links, so it could send them to a name that did not open the workbench. An address saved there before is ignored from now on, and updating removes it from the configuration.
- When FolioPier AI moves off its own Tailscale device, or the device is renamed, the old name stops working in its full form (`name.tailnet.ts.net`) too, not only as the short name.
- “Retry enabling sharing” now works after FolioPier AI moved to this computer's Tailscale under a different name, or after the computer was renamed. It used to fail every time, and the only way out was to turn sharing off, which ended every share. Sharing now moves to the current name: your shares stay, and links you sent before need to be copied again. Sharing is moved only within the tailnet it was set up in, and only for a sharing entry this installation created.
- Starting at boot is no longer suggested on a Mac that uses the Tailscale app. The app connects only after someone logs in, so starting FolioPier AI earlier did not let other devices reach it. Settings → Access and sharing now says when FolioPier AI starts and that, after a restart, you log in to the Mac once. After moving off FolioPier AI's own Tailscale device, the home page card now says it removes the old device's startup service, and the folded to-do row names it.

## 0.4.4 (2026-12-17)

- Share any page of an item, not only a Markdown document. The page you are reading becomes the main file of the share: a spreadsheet, a PDF, an HTML page, a Word document, an image or code, and slides through their PDF preview. Video, audio and other downloads still stay on your computer.
- A report that an article links to now keeps its images. Publishing used to bring the linked report along without them, and sharing that report then failed with a message about the sharing setup. Republish such an article to get the images. Publishing now also names any image it could not find, and leaves out files that a linked report points to outside the folders you published.
- A share no longer fails because of an image the document refers to but that was never published. The image is left out, as it is on the workbench. When a share cannot be created, the dialog now says which file is the problem and why.
- FolioPier AI uses this computer's own Tailscale for new installs, and its pages use HTTPS. If your tailnet has HTTPS certificates, your address changes to `https://<computer>.<tailnet>.ts.net/` within a minute of updating, and the old `http://` address redirects there. If it has none, the home page asks you to turn on HTTPS Certificates in the Tailscale admin console, and the address switches by itself once you do.
- If FolioPier AI runs as its own device in your tailnet, nothing changes when you update. The home page offers to move to this computer's Tailscale and explains what changes first. Nothing moves until you confirm, and you can ask to be reminded in two weeks.
- FolioPier AI only sets up forwards in the tailnet it was installed in. If this computer later signs in to another tailnet, nothing is exposed there until you confirm on the home page. Ports that another service uses on this computer's Tailscale are left alone.
- Copy buttons work on a workbench opened over plain `http`, for example at a LAN address.
- Edit address saves a network address only once it opens this workbench, and says why when it does not. `foliopier doctor` flags a saved address that stopped working.
- When an agent's sandbox blocks a `foliopier` command, the command says so in one line and asks you to run it outside the sandbox, instead of printing a stack trace or reporting that the service is down.
- Grok Build loads Claude Code's hooks. FolioPier AI's hooks now do nothing when another tool runs them, so its conversations are no longer recorded as Claude Code sessions.
- The agent tabs beside a document stay in one row as more agents are connected. Agents that do not fit appear as icons, then in a More menu.

Update from **Settings → Updates**. If you use FolioPier AI as a separate Tailscale device, move from the home page when it suits you, then remove the old device in the Tailscale admin console.

## 0.4.3 (2026-12-16)

- Share a deck or other Office document that has no PDF preview, for example because LibreOffice was not installed when it was published, or because it is a Keynote file. It used to be missing from the share dialog. It is now listed with a note that visitors can only download the original file, along with any notes and comments in it, and it goes out only if you tick it. A file that has its own PDF preview is still shared as that PDF.
- Once you regenerate the preview of a file you shared as its original, the share switches to the PDF. If a later version of a followed share has a deck without its preview, visitors keep the earlier version. Regenerate the preview, or take the deck out of the share, to move on.
- Delivery packages share Office documents only through their PDF preview.

## 0.4.2 (2026-12-15)

- Share slides and other Office documents (.pptx, .key, .odp, .odt, .pages) once publishing has made their PDF layout preview. Visitors read that PDF and can download it. The original file is never shared, so speaker notes stay on your computer.
- Let visitors download Markdown and plain-text files (text, CSV, JSON, code) with the new **Allow original file downloads** option, which starts out the same as PDF downloads. Downloaded Markdown leaves out what the page does not show either, such as the front matter, HTML comments and links to files you did not share. Shares you already sent keep working as before until you turn the option on.
- Downloads from the workbench keep their names in Safari. Markdown, CSV and code files no longer arrive as `.txt`.
- Visitors can comment on files you add to a share after creating it.
- Articles published from a Claude Code scratchpad folder find their original project conversation again.
- When Claude Code ends its reply by leaving you a decision without a question mark, it is asked to put that decision as a choice question.

## 0.4.1 (2026-12-14)

- The session API for remote connectors gains compact views. `?view=status` reports a session's state without messages, deliveries or a preview. `?view=receipt&nonce=…` reports one message's delivery, and includes the conversation only once that message has been answered.
- Antigravity delivery receipts say whether their state is final and which step of the conversation the message is. Once Antigravity has finished replying, they also carry the reply's text, but only while the conversation's record still shows that same turn. A reply that has scrolled out of the last 2 MB of the record is not included. A message Antigravity turned down reads as final.
- Senders can pin a message to the agent, project and channel they expect. Only that channel is tried. The agent and project are checked against the session as it is at the moment of sending, after the usual checks. If anything no longer matches, nothing is sent and the reply says so. A repeated submit of the same message counts as pinned only under the pin it was first sent with, and only if that first submit was queued or sent.
- Messages sent without a pin work as before, with these corrections:
  - A message identifier must be a string.
  - The same identifier written in another case is a different message, also on disks that ignore case.
  - A refusal that may follow an earlier hand-over of the same message now says so (`uncertain`). This covers a repeated submit of a stored message, a second submit while the first is still being handed over, and a Codex steer that could not be confirmed.
  - A Codex steer that is refused at the last moment leaves no failed entry behind.
  - Claude Remote Control checks permission again right before posting, after its sign-in.
  - In Antigravity, a new user message ends the turn before it even when its content cannot be read.
- A Claude Code turn that stops because the account's usage limit was reached now shows as failed instead of still working.

## 0.4.0 (2026-12-13)

- Use the redesigned workbench. It follows the Mac look with system fonts, keeps the project list beside every page and switches All, Unread and Done in place. Answer questions and tick to-dos on the home page without opening them.
- Read articles with one tab per agent plus Comments in the right pane. When the pane is closed, comments sit in the margin. On a phone, the bottom bar opens Contents, the conversation and the project list, and the field you are typing in stays above the keyboard.
- Connect Antigravity. FolioPier AI lists its conversations and whether they are running. Choice questions and command approvals appear in FolioPier AI and in the app at the same time, and the first answer counts. Plans waiting for review are shown, and you can send text and images to an idle conversation.
- Answer a waiting Codex question directly from FolioPier AI instead of queueing a message.
- Turn comments into an agent handoff card, and let your agent ask you to confirm or return each reply to your comments. Until setup is complete, the home page offers the remaining steps, such as connecting an agent or a reminder channel. Choosing Not now hides it on every device.
- Open articles faster when many conversations are recorded: on a busy Mac, a document page now takes about a tenth of a second instead of more than two seconds. Pages are compressed for phones and other devices, and the home page transfers about a tenth of its previous size.
- See each agent's own mark and colour in session lists, filters and tabs. Session rows and Needs you rows show the agent and the project more clearly, and arrival lists start each row with the agent mark.
- Keep the conversation you chose in the right pane when it briefly drops out of the session list.

Update from **Settings → Updates**. If you use Antigravity, run `foliopier integrate antigravity` once after updating to add the guidance and hooks.

## 0.3.10 (2026-12-06)

- Answer Codex CLI questions from FolioPier while the original turn is waiting. This works with **Ask in Codex and here at the same time** when the CLI is connected to the shared Codex app-server.
- Reconnect to the original Codex desktop conversation when the shared app-server has not loaded it. FolioPier uses a verified desktop connection when available and shows when a message can only be queued.
- Show a desktop question in FolioPier only after Codex accepts it. Rejected questions no longer leave a web form waiting for an answer.

Update from **Settings → Updates**. The [conversation guide](docs/sessions.md) and [中文说明](docs/sessions.zh-CN.md) explain how to enable live desktop answers on macOS.

## 0.3.9 (2026-12-03)

- Edit the network address used in new workbench links, or restore the automatically detected address.
- Set the workbench time zone from Settings. It applies to displayed dates, daily summaries and scheduled updates.
- Set the default expiry, version behavior, PDF downloads and comments for new document shares. Review those choices before creating each link.
- Choose immediate notifications, the daily summary or silence for publications, reviews and questions. Set project rules and quiet hours.
- Check LibreOffice and Chinese fonts from Settings. Regenerate a layout preview from the document page.
- Preview old versions and estimated space before confirming cleanup. Versions with unresolved comments or active share or delivery package references are protected.

Update from **Settings → Updates**.

## 0.3.8 (2026-12-03)

- Browse five settings categories using the desktop sidebar or the category picker on mobile. Existing links still open the relevant setting.
- Save only the setting you changed. If a request times out, the next change can still save, and the original change stays available to retry when you return to Settings in the same tab.
- Review and approve a specific shared publication. When a newer version arrives during review, FolioPier AI asks you to review that version before publishing its new resources.
- Keep other devices’ changes to sharing permissions when editing a title or other settings. Extend a share by 24 hours from its current expiry, and retry a failed share-list load directly from Settings.
- Keep the terminal messaging and daily summary switches in sync with the saved settings. Switching languages from a bookmarked settings link keeps the selected category.

Update from **Settings → Updates**.

## 0.3.7 (2026-12-03)

- Show the Word text when a layout preview is missing Chinese glyphs. This also works for previously published documents. The original Word file remains available for download.
- On macOS, validate the Chinese fonts used by LibreOffice and replace incomplete font files during setup. Once the fonts are available, `foliopier rebuild <project>/<slug>` regenerates affected layout previews for the existing publication.

Update from **Settings → Updates**, then refresh the Word document page.

## 0.3.6 (2026-12-02)

- Answer an active Codex desktop question from FolioPier while keeping it visible in both places. FolioPier checks the original turn and confirms delivery when that turn records the answer. When the live connection is unavailable, eligible answers still go to the original conversation's queue.
- On macOS, use `foliopier codex-live` to open Codex with the private connection for live web answers. The command leaves running Codex tasks alone.

Update from **Settings → Updates**. See the [conversation guide](docs/sessions.md) and [中文说明](docs/sessions.zh-CN.md) for macOS setup.

## 0.3.5 (2026-12-02)

- Keep answering Codex desktop questions in the app or FolioPier AI. If the direct desktop connection is down, FolioPier AI can queue an answer to a verified open question in the original Codex conversation. The web page shows when the answer is waiting for Codex to pick it up.
- Share several documents with one link and access code. Review two versions of a table, image or PDF, and track project decisions, Agent handoffs and acceptance checklists.
- Preserve the selected delivery package when its preview is current. Prevent a replacement publication from inheriting a previous review, and keep decision links pointed at the original approval answer.
- Compare GBK and UTF-16 CSV files correctly, and delete only the specified document version.

Update from **Settings → Updates**, then refresh the question or document page.

## 0.3.4 (2026-11-25)

- Choose **Send after this turn** while Codex is working, or use **Steer now** when the shared Codex app-server can accept input into the active turn.
- Keep the draft if the active turn ends before Codex accepts an immediate message. The web page shows when a connection only supports queued messages.

Update from **Settings → Updates**, then refresh the conversation page. See the [conversation guide](docs/sessions.md) and [中文说明](docs/sessions.zh-CN.md).

## 0.3.3 (2026-11-25)

- On macOS, use the native Codex message queue for eligible desktop conversations when FolioPier AI cannot connect directly. The original conversation picks up the message when it is ready.
- Show when a message is queued in Codex and confirm delivery after the original conversation records it. Keep drafts during reconnects and hide the retry button while a connection is in progress.

Update from **Settings → Updates**, then refresh the document page. See the [conversation guide](docs/sessions.md) and [中文说明](docs/sessions.zh-CN.md).

## 0.3.2 (2026-11-23)

- Enable internet sharing directly from a document's **Share** dialog. After Tailscale authorizes Funnel, return to the dialog to continue and create a link and access code.
- Fix sharing setup on macOS when the background service invokes the Tailscale app. The setup page also offers browser controls to connect, refresh an expired sign-in link, open the relevant administrator settings, or copy diagnostics.
- Preserve existing shares when setup is retried and avoid claiming ports already in use by other applications.

Update from **Settings → Updates**, then open a document and choose **Share → Enable internet sharing**. Tailscale must be installed on the hosting computer. A managed network may require administrator approval. See the [sharing guide](docs/sharing.md) and [中文说明](docs/sharing.zh-CN.md).

## 0.3.1 (2026-11-12)

- Rename the product to **FolioPier AI**, with a new abstract mark, paper companion and updated desktop/mobile icons, workbench labels, notifications and document-share branding.
- Make `foliopier` the primary command while retaining `mydash` as a compatible alias. Existing documents, configuration, service identities, browser state and Agent permissions remain in place. No manual data migration is needed.
- Refresh the English/Chinese product introduction, screenshots, installation and connection guides. The repository moves in place to `vanmiku/foliopier`; old Git URLs continue through GitHub redirects.
- New dedicated Tailscale nodes default to `foliopier`. Existing devices keep their current names and addresses; use the actual address printed by the installer.

## 0.3.0 (2026-11-11)

- Share published Markdown documents and selected attachments through a dedicated Tailscale Funnel reader. Visitors need only a browser, a link and its required 8-digit access code. Links expire after 24 hours by default, support up to 30 days, and can be extended, stopped or given a new code from the share manager.
- Keep the published document's Markdown, tables, images, diagrams and file switching in the public reader. Add real PDF downloads using Chrome, Chromium or Edge on the hosting computer. HTML attachments use isolated, script-free previews.
- Follow published document updates or share a fixed version. Newly referenced resources require owner approval before they become public. Visitors receive a version-update notice while keeping their unfinished comment drafts.
- Let visitors leave private, file- and version-specific comments for the owner. Comments appear in share management and `mydash feedback` as external, untrusted input; they do not send instructions to an Agent.
- Keep Agent conversations, internal feedback, approval answers and workbench APIs outside the public reader. Sharing uses a dedicated Funnel port and preserves the private workbench. Setup and management are opt-in, with visitor preview, expiry controls and access-code reset. Cleanup remains bound to the node that owns the public route.
- Make every file tab reachable on narrow screens with arrow controls and a draggable position bar. Long labels fit the visible strip and retain their full filenames. The workbench and public reader use the same navigation.
- Retry transient Windows LAN authorization lock conflicts within the existing deadline, preserving other devices' authorization and lock ownership.

After updating, refresh open pages. Open **Settings → Internet document sharing** (设置 → 互联网文档分享), complete Tailscale Funnel authorization, then choose **Share** on an article. The host must remain online for visitors to read shared content. Updating preserves existing data, network settings and Agent sending permissions. See the [setup guide](docs/sharing.md) / [中文说明](docs/sharing.zh-CN.md).

## 0.2.9 (2026-11-09)

- Opening a CSV or TSV raw link in a browser now shows a scrollable table, including on the isolated content port. Downloads, programmatic reads and byte-range requests retain the original file. The table-only preview has no scripts or workbench API access; existing access gates still apply.
- Embedded CSV previews preserve the origin needed to include existing authorization cookies when downloading; scripts remain blocked by both CSP and the sandbox, and the content port remains isolated from the workbench API.
- CSV parsing ignores delimiters inside quoted headings and cells, handles CR/CRLF rows and Excel separator hints, and supports UTF-16 BOM files alongside UTF-8 and GBK. Extra cells in ragged rows are retained and missing cells are padded instead of silently dropping columns.
- Existing CSV files benefit after updating and refreshing the page; they do not need to be uploaded or published again. No data migration or permission changes are required.

## 0.2.8 (2026-11-06)

- Press Enter to send an Agent message from an article sidebar or a standalone conversation; Shift+Enter inserts a new line. The input tooltip explains the shortcuts. Refresh an already open page after updating; no settings changes are required.
- Confirming Chinese or other IME composition does not send the message. Held-key repeats, blank messages, unavailable connections and an in-progress submission do not create another delivery. Keyboard sending uses the existing draft, attachment, connection and retry-deduplication flow.

## 0.2.7 (2026-11-05)

- Answering native Codex questions while the original turn is active now uses the correct local steering protocol version and supplies the draft context required by the App, while preserving the original model and permissions. Synchronous question replies also use their correct protocol version. An unanswered question with a live original session and waiting process can be answered later.
- Persist waiting-process heartbeats at a bounded frequency so the file-based Stop guard still recognizes long-running native questions; do not treat a live waiter as stale just because no other prompt changed.
- Add a read-only “Reconnect Codex” action on pending native questions. It refreshes only the original session connection, can load that same original thread on the hosting Mac when necessary, keeps the current selection, and never submits an answer or retries an unconfirmed delivery. Preserve specific safe failure codes and show recovery messages inline instead of only in a short-lived toast.
- Refresh a changed App owner before dispatching a question answer. Only discovery is repeated; the answer itself is sent at most once. Keep bounded failure-stage diagnostics without recording private conversation text.

## 0.2.6 (2026-11-04)

- Keep unanswered native asynchronous questions in the active Codex turn: guidance now waits for the answer before finishing, and a bounded Stop guard catches premature completion that would hide the App controls. First-message and plain-text-question reminders also prefer the asynchronous native tool instead of falling back directly to CLI.
- Codex choice questions now prefer the native question tools, including the desktop asynchronous tool in Default mode. The question stays visible in Codex while mydash shows a mirror; the CLI fallback is used only when neither native tool is available.
- New installations default to asking in both places. Supported desktop connections can submit an answer to the exact original question; existing explicit app-only and mydash-first settings are preserved. Command approvals keep their existing behavior and permissions.
- Native answer delivery checks the project, question, and current owner. Duplicate submissions and uncertain delivery are held for confirmation, and a disconnected connection keeps the user's selection. Multi-question mirrors close after all original questions have been answered.
- Existing installations refresh managed agent guidance on update. User-maintained instructions that explicitly require `mydash ask` may need to be updated to prefer the native asynchronous tool too.

## 0.2.5 (2026-11-04)

- Redirect HTTP Tailnet pages to HTTPS only after native certificate verification and installation-identity checks pass for both the workbench and isolated content origin. Readiness expires and is invalidated by address changes; background checks are shared and bounded so pages remain usable while HTTPS is unavailable. Settings show the actual network address, connection state and an automatic-redirect switch restricted to local/trusted Tailnet access. Access-mode changes discard inherited HTTPS addresses.

- Connect to already loaded original sessions in the newer shared Codex app-server daemon over its private Unix WebSocket, including its protected socket symlink. Verify the project, thread and direct-input capability before enabling send; preserve the original model and permissions. Keep the desktop broker fallback for older installations and never switch transports to retry an unconfirmed submission. Add pinned `ws` for the native WebSocket framing/handshake (no framework or new network listener).

- Classify explicit Codex protocol-version/missing-handler errors as incompatible connections. Add a read-only support probe, compatible with existing 0.2.4 code, that reports App versions, socket checks and per-RPC codes without exposing conversations or starting delivery workers.

- Doctor verifies both Serve forwards for standalone Tailscale nodes and checks the installation identity behind network addresses. A running node, another mydash instance or an unrelated HTTP 200 response no longer hides a broken network setup. The installation guide explains actual addresses, name collisions and MagicDNS prerequisites.

- Completed, cancelled and stopped delivery notices disappear after five seconds; old success notices are not replayed. Each notice can be dismissed without cancelling the message or Agent work. Hidden pending statuses remain accessible, and new errors or confirmation requests can surface again. Article and standalone conversations share this behavior.

- Show saved Codex messages immediately while the native App connection is discovered in the background. Only the selected, visible conversation is opened on the hosting Mac; viewing Contents or closing the mobile panel does not wake it.
- With web messaging enabled on macOS, automatically open an existing original Codex thread through its registered App link. No dummy message, separate executor or permission changes are used. Connection attempts are deduplicated, bounded and rate limited; GUI login and connection failures retain drafts and provide a retry.
- Accept first messages into the durable Codex queue while connecting, with cancellation, retry deduplication, permission revocation checks and the existing 30-minute expiry. Ordinary LAN browsers remain view-only and cannot wake the App. Settings explain the automatic-opening behavior; other platforms retain their existing connection methods.

## 0.2.4 (2026-11-04)

- Discover resumed Codex rollout files with continuation ID suffixes, resolve duplicate files to the newest validated transcript and look up known threads beyond incremental indexing budgets. Active projects no longer fall back to stale copies or the wrong older conversation.
- Locate background Codex App owners through read-only model-settings routing before verifying the exact owner and input capability. Allow the native broker to return its no-owner result before timing out, distinguish an unconnected conversation from a nonresponsive App, and provide a retry action that keeps the draft.

## 0.2.3 (2026-11-03)

- Keep the selected conversation title and automatic/manual target mode visible beside each article. Replace the native select with a searchable, keyboard-accessible conversation picker that shows working/idle/unknown states, latest-project markers, update times, recent message previews, connection sources and short IDs. Opening the picker does not move messages; drafts remain attached to their original target.

## 0.2.2 (2026-11-03)

- Users with conversation viewing off see a dismissible, once-per-browser introduction. Its action opens the exact Terminal sessions settings section; viewing and sending remain independent opt-in choices. The introduction can be replayed in Settings.
- Project identity checks read worktree metadata without spawning Git on each request, and small Codex updates retain unchanged history instead of copying it. Conversation polling pauses while reading contents or when the mobile panel is closed.

- Connect long Codex App conversations with snapshots above 32 MiB. Receive fragmented frames with linear copying, retain a 64 MiB frame bound, and explain oversized histories instead of a generic timeout.
- Use live App turn activity when choosing the current project conversation, so stale transcript timestamps do not keep an older thread selected.

## 0.2.1 (2026-11-03)

Conversation connections are opt-in preview features. Existing settings are preserved; new installations leave conversation viewing and sending off. See [connection setup and limitations](docs/sessions.md) / [中文说明](docs/sessions.zh-CN.md).

- Article companions use one row of Contents / Codex / Claude Code tabs, Agent icons, compact Markdown conversations, independent scrolling, a laptop expansion view and an accessible mobile drawer. Drafts, explicit quotes, images and reading positions stay with their original article version, file, Agent and conversation.
- Codex App can receive text and up to four images directly in the original open local thread. Busy threads queue messages, persist them across service restarts and distinguish delivery from processing/completion. A processing error can recover through the App's continuation turns without resending the question. Every unfinished message has its own cancellation or uncertainty-resolution control.
- Discover existing Codex and native Claude sessions without requiring an earlier mydash hook. Index large histories incrementally, prioritize recent sessions, look up known IDs directly and keep Agent discovery budgets independent. The standalone session list uses the same discovery sources.
- Canonical project directories separate unrelated same-name folders. Articles keep the latest directory association of that article; other articles cannot change its target. Git worktrees continue to share their main project. Missing, ambiguous and remotely-published project contexts are explained.
- Connect verified Claude Code and Codex tmux panes, matching process start identity, TTY and terminal input state. Text is pasted literally, approvals/drafts prevent handoff, and reply receipts use the correct Agent's completion boundaries. A missing optional hook directory no longer causes a false sending failure.
- Claude App Code sessions can connect through their existing Remote Control link and native login. Controller events track the same original thread. Login, policy, connectivity and trusted-device restrictions are shown; mydash does not start another executor, refresh the account itself or change Agent permissions. The macOS boot service can obtain the existing login credential through a private GUI-session helper; uninstall removes it.
- Claude Remote Control accepts native decimal-string sequence numbers and follows client events through worker replies, including quota failures. Busy/approval states pause new remote sends to avoid confusing the prior turn with a new reply. The connection guide uses the App’s actual Remote Control switch.
- Restore unfinished Codex deliveries independently of history display limits, including threads beyond the previous 100-session cutoff. Unconfirmed deliveries never retry automatically.
- Session image storage shows usage and explicit cleanup. Draft removal releases unused uploads; unreferenced uploads expire after 30 days. Queued/active and sent attachments are retained by default. Separately deleting completed attachments requires confirmation because older history images may become unavailable.
- Local/trusted Tailnet connections can send; ordinary authorized LAN browsers remain conversation-view-only, including for delivery management and image storage actions. Viewing sessions exposes their original text to workbench readers; published HTML/SVG remains isolated from write APIs.
- Settings and access panels provide a bookmarkable hosting-computer URL independent of Tailscale. Disconnected pages show recovery instructions without discarding input. `mydash url --local` supports custom ports and refuses to mistake a remote publishing client for a hosting server.
- No new runtime dependencies or published-item data schema migration. Desktop connection protocols are version checked; see the guide for supported platforms and account prerequisites.

## 0.1.6 (2026-11-02)

- **Open on another device** now has a same-Wi-Fi switch. It opens/closes LAN listeners immediately without a terminal or service restart.
- New LAN browsers need both the access code and approval from this computer or a trusted Tailscale connection. Match the pairing code before allowing a device. Approval covers all projects and workbench actions; it is not per-project sharing. Pending devices cannot read projects, files or live updates, or approve other devices.
- Name devices, deny requests, revoke individual devices, log out a borrowed computer, or change the code to disconnect everyone. Switching LAN access off revokes all LAN devices; active streams are disconnected on revocation. Expired requests cannot later be approved.
- Temporary access is limited to 12 hours on the server; **Remember this device** permits 30 days. Installations have independent identities and cookie names. Existing sessions retain trust for at most 30 days from their original sign-in and can be revoked in the device list; use **Change code and disconnect all devices** after updating if old devices should lose access immediately.
- LAN HTTP is still unencrypted. The panel explains the authorization scope and recommends Tailscale with trusted-device access rules on company/shared networks. No content is merged between installations on the same Wi-Fi, and there is no new runtime dependency.

## 0.1.5 (2026-11-02)

- Already-correct Mac boot services refresh obsolete staged plists, so the home page no longer asks for administrator approval again after an update.
- Boot authorization runs in the logged-in user's GUI session through a one-shot LaunchAgent. A system daemon no longer tries to open its own password prompt. Passwords remain in the native macOS authorization dialog.
- Authorization error -60007 is explained as unavailable user interaction instead of a wrong password. Missing GUI sessions and timeouts provide clear recovery steps.

## 0.1.4 (2026-11-02)

- New versions on main are tagged and released automatically after all platform and browser checks pass. CI cancels superseded runs, caches npm/pip downloads and tests the two Windows service modes in parallel.
- Updates reuse an unchanged dependency graph only after checking the previous install's fingerprint and validating the installed packages. Missing dependencies, changed packages or a different Node ABI cause a fresh install. New release checks run about once an hour instead of once a day.
- Publishing on Windows briefly retries metadata replacement when a reader or scanner holds the file, retaining the old metadata until replacement succeeds. This avoids intermittent publish failures and missing entries in version history.
- No more terminal for the two steps after install or update. Under **Waiting on you**, the home page offers **Allow** for the mydash hooks in Codex (mydash records Codex's trust for exactly its own hooks, as `/hooks` would) and, on a Mac set to start at boot, **Set up**, which opens the macOS password prompt on that Mac.
- When mydash rewrites its own Codex hooks during an update, the permission you gave carries over, so Codex keeps using them. `mydash doctor` now checks Codex's fingerprint, not only that one exists.
- The node path written into hooks, services and the `mydash` command is the stable one (`/opt/homebrew/bin/node`), not the versioned Homebrew Cellar path. Before, an update from the page wrote the Cellar path and a terminal install wrote the other, so each rewrote the hooks (Codex then stopped trusting them), a Mac already starting at boot was told to run the administrator step again, and `brew upgrade node` would have broken them.

## 0.1.3 (2026-11-02)

- New versions show as an **Update** button in the top bar of every page, instead of a line on the home page. Tapping it asks first, then shows a progress bar through each step (download, dependencies, restart, check); when it is done, **OK** reloads the page. Settings → Updates opens the same window. The home page still reports the result of a night-time or command-line update.
- When the checkout mydash was installed from already contains the release plus newer, unreleased commits (a development copy), the update now says exactly that and how to install it, instead of a vague "commits that are not in the release". Failed results name the version they were going to.

## 0.1.2 (2026-11-02)

No data migration or new runtime dependencies are needed; the update notice on the home page installs it.

- Multiple approval blocks use consistent question IDs, including omitted or repeated IDs. Confirmation disables while submitting, retries are deduplicated, and pages follow approvals closed or handled from the command line.
- Incoming versions keep comments, questions and approval drafts on their original version while you are editing. Comment drafts survive reloads in the same tab; approval drafts also recover when editing a submitted answer. Leaving unsaved edits shows the browser's warning.
- Full-text results follow the selected type, agent, unread and archive filters. Live list updates preserve search focus, project renaming and expanded controls.
- Extensive file comparisons stop within a memory and work budget and offer links to read each version separately.
- Mobile project switching manages focus and background interaction. Text contrast, approval field labels, summary time and to-do progress names are improved. Notification passwords are masked with an explicit show/hide control.
- Settings explain which changes save automatically, show unsaved notification edits, and fit narrow screens. Waiting lists show three items initially; the rest expand with a remembered choice.
- Item headers separate labeled metadata from version history, file lists and publication details. Expanding details keeps every toggle in place, with keyboard access and Escape to collapse.
- The **Update** button on the home page keeps working after the list refreshes itself, for example when an agent publishes while the page is open; before, it did nothing until you reloaded the page.
- Added Node regressions and isolated browser tests; the browser suite also runs in CI.
- A new README with current screenshots.

## 0.1.1 (2026-10-31)

**If you installed 0.1.0, run `mydash update` once** (or ask your agent to). 0.1.0 cannot look for new versions; from 0.1.1 on, mydash tells you itself.

- Updates follow releases: mydash checks the repository it was installed from once a day and shows "mydash 0.1.2 is available" at the top of the home page, with a one-tap Update button. Settings → Updates switches to installing at night (3–5 am), or off. `mydash update` installs the latest release, `mydash update --check` only looks. Commits on `main` between releases are not offered.
- If the new version does not start, the update goes back to the previous one by itself.
- A phone notification when a new version is available (if notifications are set up), and after an automatic update.
- `mydash doctor` shows the installed version and whether a newer one exists.
- Codex items show the ChatGPT mark in the source badge and filter.
- `--access tailscale-node`: the address now follows the device's real name. If the name is taken (`mydash-1`), mydash uses and accepts that name, and tells you; before it kept giving `http://mydash/` and refused the real name.
- `--access tailscale-node`: before the device is approved, install and `mydash publish` give the local address, and switch within a minute after the approval.
- Install and `mydash doctor` say plainly when this computer is not on the tailnet, and which address to use instead. The install result has a new `localUrl` field.

## 0.1.0 (2026-10)

First public version.

- Publish Markdown, PDF, images, HTML, CSV and Excel, Word and PowerPoint, audio, video and code; read them rendered on a computer or a phone.
- Projects by folder, detected from Claude Code and Codex session records; versions, unread state, pins, search, project renaming, dark mode.
- Shows which tool published each item (Claude Code, Codex, or any tool that sets `MYDASH_AGENT`), with a filter by tool; `mydash rebuild --agents` fills this in for older items.
- Installed by a coding agent: `INSTALL.md`, `setup.sh` / `setup.cmd` with `--json`, `mydash doctor`, `mydash integrate claude|codex` (reversible), `mydash update`, `mydash uninstall`.
- macOS (launchd), Linux (systemd user units) and Windows (Startup folder). Access only on this computer, or over Tailscale.
- HTML and SVG run on a separate port; publishing refuses secrets; English and Chinese interface.
- Comments on items (including on a selected passage) that agents read with `mydash feedback` and close with `--resolves`.
- Item types (plan / report / other) with filters; version comparison; Today page; muting, archiving and automatic archiving.
- Full-text search (`mydash search`); Bark / ntfy notifications; print / save as PDF.
- Publishing from another machine with a token (`mydash remote`, `setup install --remote`).
- Same-Wi-Fi access with an access code (`mydash lan`).
- Unchanged files are hard-linked between versions; `mydash rebuild --dedup` and `mydash prune`.
- Approval forms (```approval blocks), to-do lists the user ticks off (auto-ticked by `<!-- check: -->` commands in explicit to-dos), and "ask about this item" threads; `mydash approvals`, `todos`, `asks`, with `wait` to wake the agent.
- Questions, plan approvals and permission prompts from Claude Code and Codex (CLI and the ChatGPT desktop app) also show in mydash; `mydash ask` for any other tool.
- Notification channels: Bark, ntfy, Telegram, Pushover, group webhooks (WeCom, Feishu, DingTalk, Slack, Discord), email over SMTP and web push; several of each, each with a name and an on/off switch.
- macOS: `--service launchd-boot` starts mydash at boot, before anyone logs in; `mydash forward` passes SSH or Screen Sharing through the dedicated Tailscale node.
- Page language per device; settings save as you change them.
- Each notification channel on the settings page has a step-by-step setup guide (English and Chinese); the email guide fills in the server settings for Gmail, QQ Mail, 163 Mail and iCloud.

Security and robustness, from a code review before release:

- Workbench pages carry a Content Security Policy, and Markdown / Word content can no longer run script there (raw `<script>`, `<base>`, `<meta>` and `javascript:` links are neutralised).
- The LAN login check uses the same normalised path as the router, so a remote-publishing token cannot reach other APIs; path segments with an encoded `/` are refused; the post-login redirect only goes to this site.
- To-do auto-checks run only in explicit to-dos and show their command; a timeout kills the whole process group.
- Item locks are refreshed while held and never removed by someone else; page actions use their own lock; Office conversion no longer blocks the server.
- Uninstalling or updating one install no longer touches another install's rules, hooks or Codex rules; hook updates keep their position (Codex trust is positional); hooks the user removed stay removed; settings files keep their formatting.
- `claude -p` sessions are left alone by the hooks; subagent and parallel permission prompts are matched to the right tool call; the Codex desktop app's `request_user_input_async` is handled.
- `sudo mydash service boot` parses the plists with `plutil` and only touches the caller's own services; uninstalling a boot-time setup asks for that step first.
