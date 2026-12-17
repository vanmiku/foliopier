# Installing FolioPier AI: instructions for coding agents

You are a coding agent (Claude Code, Codex, Antigravity, or similar) and the user asked you to install FolioPier AI. Follow these steps in order. Every command is safe to re-run. Use `--json` and read the results instead of guessing.

**Rules**

- Talk to the user in their language. Keep it short: say what you are about to do, ask the questions in step 3, and report the URL at the end.
- Never type passwords or approve logins for the user. When a step needs the user (marked **user**), show them exactly what to do and wait.
- Ask before you change anything outside the FolioPier AI folders: shell profiles, `~/.claude`, `~/.codex`, `~/.gemini/config`, package installs that need `sudo`.
- Supported: macOS, Linux (including WSL) and Windows 10/11. On Windows, run `setup.cmd` wherever this guide says `./setup.sh` (it works from PowerShell, cmd and Git Bash), and see [Windows notes](#windows-notes).

## 1. Get the code

```bash
git clone https://github.com/vanmiku/foliopier ~/.mydash/src
cd ~/.mydash/src
```

On macOS, keep the checkout out of `~/Documents`, `~/Desktop` and `~/Downloads`: background services cannot read those folders. The installer copies the code to `~/.mydash/app` anyway, so this only matters for `foliopier update`.

Windows (PowerShell):

```powershell
git clone https://github.com/vanmiku/foliopier $HOME\.mydash\src
cd $HOME\.mydash\src
```

## 2. Check the machine

```bash
./setup.sh check --json
```

It needs Node.js 20 or newer. If `node` is missing, the script prints `{"ok":false,"error":"node-missing",...}`: install Node (macOS: `brew install node`; Windows: `winget install --id OpenJS.NodeJS.LTS -e`, then open a new terminal), then run it again.

Read the result:

- `checks`: one entry per item, each with `ok`, `level` (`required`, `recommended`, `optional`, `info`), `detail` and, when something is missing, `fix`. Entries with `"human": true` need the user.
- `recommend`: suggested values for the install options.
- `questions`: what to ask the user in step 3, with the recommended answer.

Fix every failing `required` check before going on. `optional` ones only switch features off (Office previews, PDF page images, Tailscale access); offer to fix them, but do not insist.

## 3. Ask the user

Ask everything in `questions` in one message, with the recommended answers pre-selected. Typically:

1. **Where should it open?**
   - `local`: only on this computer, at `http://127.0.0.1:4870/`.
   - `tailscale`: on their other devices too, phone included, through the Tailscale they already use, at `http://<this-machine>/`. Recommended when `check` shows Tailscale running. When the tailnet has HTTPS certificates turned on, it also gets `https://<this-machine>.<tailnet>.ts.net` within a minute (web push needs it), and if the machine is renamed in Tailscale the address follows within a minute. On macOS the Tailscale app connects only after someone logs in to the computer, so until then this address does not open from other devices.
   - `tailscale-node`: through Tailscale under its own name, `http://foliopier/`. This adds one device to their tailnet and needs one approval click. Every device that opens this address needs Tailscale, this computer included; without it, this computer uses `http://127.0.0.1:4870/`. If the tailnet already has a device called `foliopier` (an old computer, say), Tailscale names this one `foliopier-1`, and that becomes the address. On macOS it builds Tailscale from source, so it needs Go. Not available on Windows.
2. **Same Wi-Fi?** Whether other devices on the same Wi-Fi (or wired network) may open it too. New browsers need an access code and approval from this computer or a trusted Tailscale connection; this computer and the tailnet never need it. Add `--lan on` if yes. Recommend it only on a home network the user trusts.
3. **Language** of the pages: `en` or `zh`. Default to the language the user writes in.
4. **Timezone**, only when the server clock is UTC (common on cloud servers). Use an IANA name such as `Europe/London` or `Asia/Shanghai`.
5. **Office previews**, only if LibreOffice is missing: offer to install it (a large download; on Linux it needs `sudo`).

## 4. Install

```bash
./setup.sh install --access <local|tailscale|tailscale-node> [--lan on] --lang <en|zh> [--timezone <tz>] --json
```

It takes 10–60 seconds. Building the Tailscale node on macOS can take several minutes. The result has:

- `ok`, and `url`: the address to give the user. With `tailscale-node` it is `http://127.0.0.1:<port>/` until the device is approved, then switches to the device's real name on its own.
- `localUrl`: the address on the computer hosting FolioPier AI, independent of Tailscale. Always give this address to the user as well as `url`, and recommend bookmarking it on that computer. Turning Tailscale off makes its network address unavailable even on the hosting computer; `localUrl` still works while the foliopier service is running. Other devices cannot use this loopback address. The address is also in Settings and “Open on another device”; `foliopier url --local` prints it later.
- `steps`: what was done. Any step with `ok: false` has the reason in `detail`.
- `human`: things only the user can do. Show each one to the user, with its `url` or `command`, and wait for them:
  - `tailscale-node-login`: the user opens the link and approves the new device. Forwarding starts automatically within a minute.
  - `tailscale-node-name`: the name was taken, so the device has a different one. Tell the user the real address and how to get the name back.
  - `tailscale-this-computer`: this computer is not on the tailnet. Tell the user to use `localUrl` here, or to install Tailscale on it.
  - `tailscale-node-remove`: switching away from `tailscale-node` logged FolioPier AI's own device out. The user removes it in the Tailscale admin console; until then its name stays taken.
  - `sharing-moved`: public sharing ran on that device and now uses this computer's Tailscale. Share links keep working only once this computer has the old device's name in the tailnet; then the user presses “Retry enabling sharing” in Settings.
  - `tailscale-operator` (Linux): the user runs `sudo tailscale set --operator=$USER`, then you run step 4 again.
  - `tailscale-login`: the user logs in to Tailscale, then you run step 4 again.
  - Entries with `"agent": true` you may do yourself after asking. For example, add `~/.local/bin` to `PATH` in their shell profile.
- `next`: suggested follow-ups, usually step 6.

On Linux with systemd, if `check` reported `linger` as disabled, ask the user to run `sudo loginctl enable-linger $USER`. Without it, FolioPier AI stops when they log out.

On macOS, FolioPier AI starts when the user logs in. For a Mac that should come back after a power cut or restart without anyone logging in (a headless Mac mini, say), install with `--service launchd-boot`; the result then lists a `boot-service` step. The user does it once, without a terminal: at the Mac, the FolioPier AI home page shows **Start FolioPier AI at boot** under Waiting on you, and tapping it opens the macOS password prompt on that screen (the password goes to macOS, not to FolioPier AI). `sudo foliopier service boot` does the same from a terminal. FolioPier AI and its Tailscale node then run at boot, as the user, before login. FileVault must be off for that, because with FileVault on the Mac waits at the unlock screen. `sudo foliopier service login` switches back.

## Address checks for a new installation

Do not assume that `http://foliopier/` is every user's address. Give the exact `url` and `localUrl` printed by installation, and confirm them with `foliopier url` and `foliopier url --local` on the hosting computer.

- With `--access tailscale`, the network address uses the hosting computer's actual Tailscale name and may have a port; it need not be `foliopier`.
- With `--access tailscale-node`, the independent device needs approval. A name collision gives it another actual name, such as `foliopier-1`; the name is unique within that tailnet.
- Short names require MagicDNS and the browsing device's Tailscale DNS settings. The hosting computer's system Tailscale client must also be connected to the correct tailnet to use network names; the independent node does not connect its host's browser automatically. If a device was shared from another tailnet, use its full Tailscale domain name.
- `foliopier doctor --json` checks both main and content-port Serve mappings. The network health check must identify this installation, so a different FolioPier AI instance or unrelated HTTP 200 page does not count as success.
- A failed network lookup does not justify changing access controls or enabling LAN access. Use the local address on the host while checking the actual name, device approval, client DNS and tailnet access rules. Keep the exact browser error for diagnosis.

Settings → **HTTPS access** shows the actual network address and an automatic-redirect switch. A saved HTTPS URL is verified in the background: its certificate and both workbench/content health checks must pass for this installation before HTTP pages redirect. Unavailable, stale, renamed or mismatched endpoints leave HTTP usable. Readiness is cached for at most 30 seconds; a hosting computer unable to reach its own Tailnet HTTPS addresses cannot enable automatic redirection until that connection works. Loopback addresses, API calls and ordinary LAN browsers never redirect. Switching access modes discards inherited HTTPS metadata; the independent node can rediscover its current HTTPS address.

See Tailscale's [MagicDNS guide](https://tailscale.com/docs/features/magicdns), [machine naming rules](https://tailscale.com/docs/concepts/machine-names) and [Serve reference](https://tailscale.com/docs/reference/tailscale-cli/serve).

## 5. Verify

```bash
foliopier doctor --json
```

`ok` must be true. If it is not, follow the `fix` of each failing check, then run doctor again. If `foliopier` is not found, use `~/.local/bin/mydash` and fix `PATH` (step 4).

Then publish something real and show it to the user:

```bash
foliopier publish README.md --title "FolioPier AI is installed" --slug hello --note "test"
```

Give the user the printed URL and ask them to open it on their phone as well, if they chose Tailscale. The install already added a welcome item to the project called `foliopier`.

## 6. Connect the agents (ask first)

This teaches the agent to publish here and to bring the user's decisions and to-dos here:

```bash
foliopier integrate claude --dry-run     # show the user what would change
foliopier integrate claude
foliopier integrate codex --dry-run
foliopier integrate codex
foliopier integrate antigravity --dry-run
foliopier integrate antigravity
```

Run it for each agent the user uses (`check` lists which are installed), after they agree to the dry-run output. What it adds:

- **Two short rules** in the agent's global instructions, each between markers: publish deliverables with `foliopier publish`; and put choices, approval forms and to-dos for the user through FolioPier AI instead of asking in the reply.
- **The `foliopier` skill**, with the details: how to publish, how to write an approval form and a to-do list, how to wait for answers.
- **Permissions** so the FolioPier AI commands neither prompt nor get blocked by the Codex sandbox. Antigravity has no rules to add: its sandbox cannot reach `127.0.0.1`, so the guidance tells it to run the `foliopier` commands that talk to the service with `BypassSandbox: true`.
- **Hooks**:
  - Questions the agent asks also come to FolioPier AI. Claude Code's choice questions, plan approvals and permission prompts show in the terminal and in FolioPier AI at the same time; whichever the user answers first counts and the other closes. Codex native choice questions stay visible in Codex and FolioPier AI at the same time; supported desktop connections let the user answer from either side. If that connection is unavailable, the original Codex question remains usable. Command approvals keep their existing native-window behavior. Use the native asynchronous question tool in Default mode; use `foliopier ask` only when neither native question tool is available. The settings page can switch either agent to asking in FolioPier AI first. The phone is notified if nobody answers within 30 seconds (the settings page changes this or turns it all off).
  - Antigravity's choice questions (`ask_question`) and its command approvals show in Antigravity and in FolioPier AI at the same time, through the local internal interface of the app; whichever the user answers first counts and the other closes. File-edit approvals are asked in Antigravity for now. With the away option in settings, approvals are asked only in the app while the user is at the Mac; once the user is away, a waiting command approval shows in FolioPier AI too, and the first answer counts. That interface is not a public API. When it cannot be reached (Antigravity not running, or an update changed it), the hooks take over: questions go to FolioPier AI when the user is away from the Mac and stay in Antigravity otherwise, approvals stay in Antigravity (with the away option, command and file-edit approvals are held in FolioPier AI while the user is away), and `foliopier doctor` and the settings page say why. A plan waiting for review shows its text in FolioPier AI (cut off past 60,000 characters, with a note) and a reminder to approve it in the app; it cannot be approved from the page.
  - When an agent ends a reply with a question in plain text, it is asked once to put it as a choice question instead.
  - The agent's busy or idle state is noted, so answers submitted on the page wait until it finishes the current turn.
  - Sessions nobody is watching (`claude -p`, the Agent SDK) are left alone: no questions go to FolioPier AI and nothing is re-asked, so batch output does not change.

  Leave the hooks out with `--no-hooks`.

| Agent | Files |
|---|---|
| Claude Code | `~/.claude/CLAUDE.md` (blocks between `<!-- mydash:begin -->` / `<!-- mydash:end -->` and `<!-- mydash:decide:begin -->` / `<!-- mydash:decide:end -->`), `~/.claude/skills/mydash` (a symlink), `~/.claude/settings.json` (allow rules for both `Bash(foliopier …:*)` and the legacy `Bash(mydash …:*)` commands, and hooks on UserPromptSubmit, Stop, StopFailure, SessionEnd, PreToolUse and PermissionRequest) |
| Codex | `~/.codex/AGENTS.md` (the same blocks), `~/.codex/skills/mydash`, `~/.codex/rules/mydash.rules` and `mydash-ask.rules` (the sandbox blocks writing to `~/.mydash` and connecting to `127.0.0.1`; these let the FolioPier AI commands run outside it), `~/.codex/hooks.json` (hooks on UserPromptSubmit, Stop, PreToolUse and PermissionRequest) |
| Antigravity | `~/.gemini/config/GEMINI.md` (the same blocks), `~/.gemini/config/skills/mydash`, `~/.gemini/config/hooks.json` (one hook group named `foliopier`, on SessionStart, PreInvocation, Stop and PreToolUse). Nothing else under `~/.gemini` is written: Gemini CLI's own `GEMINI.md` and `settings.json` are left alone, and a link that points outside `~/.gemini/config` is not followed. `--remove` takes out only what FolioPier AI added, and deletes the files it created. A JSON file such as `hooks.json` is written back reserialised, so its formatting can change. There is no hook-trust step like Codex's. |

If the instructions file already has the user's own rule for one of the blocks (it mentions `foliopier publish`, or `foliopier approvals` / `foliopier ask`), that block is skipped. `--remove` undoes exactly what was added. Updating FolioPier AI brings these up to date. New sessions pick the changes up; the current one may not.

**Codex runs a new hook only after the user allows it** (**user**). After `foliopier integrate codex`, tell the user to open the FolioPier AI home page: under Waiting on you, **Let Codex bring its questions to FolioPier AI** has an **Allow** button. FolioPier AI then records Codex's trust for exactly its own hooks, the same record `/hooks` in Codex writes (a fingerprint of each hook's content in `~/.codex/config.toml`); hooks whose content is not what this version installs are never trusted this way. `/hooks` in Codex in a terminal works too. When an update rewrites the FolioPier AI hooks the user has allowed, the permission carries over. New conversations in the Codex app pick them up. `foliopier doctor` shows whether they are trusted.

## Same Wi-Fi access

The user can open **Open on another device** at the bottom of the sidebar and enable the same-Wi-Fi switch. It takes effect immediately without a command or service restart. `--lan on` / `foliopier lan on` remain available for installers. The service listens on this computer's LAN addresses, for example `http://<name>.local:4870/`.

Scan the QR code or enter the access code, optionally name the device, and submit a request. On this computer (or a trusted Tailscale connection), compare the pairing code and allow or deny it in the same panel. Pending requests expire in 10 minutes and cannot read any projects or files. Approval grants access to **all projects and workbench actions**, so only approve trusted devices. LAN clients cannot manage access codes or authorize other devices.

Temporary access expires on the server after at most 12 hours; **Remember this device** extends it to 30 days. Use **Log out this device** when finished on a borrowed computer. Revoke one device from the owner panel, or change the code to disconnect all devices. Switching LAN access off also revokes all devices; switching it on again requires fresh approval. Existing sessions from versions before 0.1.6 remain trusted for at most 30 days from their original sign-in and appear in the device list; revoke them or change the code if the network is shared.

Installations keep separate data and random instance identities: being on the same Wi-Fi does not combine their content. Plain LAN HTTP is **not encrypted**; use Tailscale for company/shared networks and restrict its access rules to trusted devices. Local and Tailscale access keep their existing trust model; this is personal device pairing, not per-user or per-project permissions. Requests from public addresses are refused. If the install result lists a `firewall` step, the user may have to click Allow once. Tell the user the access code from `foliopier lan --json` only if they ask.


## Agents on another machine

To let an agent on a second machine (for example a cloud server) publish into this FolioPier AI, install only the command there:

```bash
# on the machine that runs FolioPier AI
foliopier remote token --name cloud-server            # prints a token once
# on the other machine
./setup.sh install --remote http://<this machine> --token <token> --machine "cloud server" --json
```

The other machine must reach this one (same tailnet, or `--lan on` on the same network). `foliopier publish`, `ls`, `feedback` and `doctor` there all talk to this FolioPier AI. Files already uploaded are not sent again; previews are made here. `foliopier remote revoke <name>` cuts a machine off.

## Phone notifications (optional, ask first)

The user can set these up on the settings page (`/settings`, the gear at the top), which has a step-by-step setup guide for each kind and a test button. Point them there if they are unsure how to get a key or a topic. From the command line: `foliopier notify bark https://api.day.app/<key>` (iPhone, Bark app), `foliopier notify ntfy https://ntfy.sh/<topic>`, and `telegram`, `pushover`, `webhook <url>` (WeCom, Feishu, DingTalk, Slack and Discord bots, recognised by the URL) and `email`. Several can be on at once, including two of the same kind: `--name` labels one, and `foliopier notify` lists them with their ids for `foliopier notify remove <id>`. Browser push works when FolioPier AI is served over HTTPS. A notification goes out whenever an agent publishes (except for muted projects) and when a question waits for the user. `foliopier notify daily 21:00` adds one summary a day. Only titles and project names go through the push service.

## Other AI tools

FolioPier AI records which tool published each item and shows it on the page (a small mark on each entry, the full name on the item page, and a filter when more than one tool has published). Claude Code, Codex and Antigravity are detected automatically. Any other tool can still publish; to have it labelled, set `MYDASH_AGENT` in its environment, for example `MYDASH_AGENT=gemini foliopier publish …`.

Other tools can also ask the user through FolioPier AI: `foliopier ask "<question>" "<option 1>" "<option 2>"` (`--multi` for several answers) waits until the user answers on the page and prints the answer; exit code 3 means the user wants to answer in the tool itself. Add a line to that tool's instructions telling it to ask this way.

## Windows notes

- Use `setup.cmd` instead of `./setup.sh`. The `foliopier` command goes into npm's global folder (`%APPDATA%\npm`), which the Node installer already put on `PATH`; open a new terminal if `foliopier` is not found. Both `foliopier.cmd` and `mydash.cmd` (PowerShell, cmd) and a `foliopier` script for Git Bash are installed, because Claude Code on Windows runs commands in Git Bash when it is installed and in PowerShell otherwise.
- FolioPier AI starts at sign-in from the Startup folder (`shell:startup`, a small `mydash.server.vbs` that runs it hidden). No administrator rights are needed.
- Optional extras with winget: `winget install --id TheDocumentFoundation.LibreOffice -e` (Word / PowerPoint previews), `winget install --id oschwartz10612.Poppler -e` (PDF page images), and Tailscale from https://tailscale.com/download/windows.
- `--access tailscale-node` is not available; use `--access tailscale` to reach FolioPier AI from a phone.

## Updating

```bash
foliopier update --check --json   # only look: is there a newer release?
foliopier update --json           # install the latest release
```

FolioPier AI follows releases (tags `vX.Y.Z`), not every commit on `main`. `update` fetches the tags into the checkout recorded at install time, moves it to the newest release, reinstalls with the same options, and lists the new commits in `changes`. If the new version does not start, it moves back and reinstalls the old one (`rolledBack: true`). It leaves the checkout alone if it has commits of its own.

The service also checks once a day. By default it only tells the user: an Update button in the top bar of every page (it asks first, then shows the progress and reloads the page when done), and a phone notification if those are set up. In Settings → Updates the user can switch to installing at night (3–5 am in their timezone) or turn it off. `foliopier doctor` shows the version in its `update` line.

## Uninstalling

```bash
foliopier uninstall --json           # services, the command, integrations; keeps published items
foliopier uninstall --purge --json   # also deletes ~/.mydash, including every published item (ask first)
```

If FolioPier AI was set to start at boot (`launchd-boot`), uninstall stops first and returns a `boot-service-off` step: the user runs that `sudo … service login` command once, then you run uninstall again.

## Troubleshooting

| Symptom | What to do |
|---|---|
| `foliopier: command not found` | Use `~/.local/bin/mydash`; add `~/.local/bin` to `PATH` |
| Codex: publish fails with a permission or network error | `foliopier integrate codex`, then start a new Codex session |
| doctor: `server` not responding | Look at `~/.mydash/logs/`; run `./setup.sh install --json` again |
| doctor: `tailscale-node` is `NeedsLogin` | The user opens the link in `fix` and approves the device |
| doctor: `tailscale-serve` not forwarding | Run the command in `fix`. On Linux, the user may first need `sudo tailscale set --operator=$USER` |
| The page opens on this machine but not on the phone | Check that the phone is in the same tailnet with Tailscale on; try the full name `http://<name>.<tailnet>.ts.net/` |
| Word / PowerPoint show no preview | Install LibreOffice (see `check`), run `./setup.sh install` again, then `foliopier rebuild` |
| Chinese text is blank in a Word layout preview | Open **Text view** to read it. On macOS, run `foliopier setup install --office yes` to prepare the Chinese fonts. On Linux, install a CJK font package such as `fonts-noto-cjk` on Debian or Ubuntu. Run `foliopier rebuild <project>/<slug>` on the hosting computer to regenerate affected previews without republishing the Word file. |
| Wrong times on the pages | Reinstall with `--timezone <IANA name>` |
| Ports 4870 / 4871 are taken | Reinstall with `--port <n> --content-port <m>` |

## Optional conversation connections (0.2.1)

Conversation viewing and sending are separately opt-in in Settings; do not enable them without the user's request. Give the user the [connection guide](docs/sessions.md) / [中文教程](docs/sessions.zh-CN.md) and explain which of their clients supports text, images, queues and platform-specific connections. This feature exposes original session text to workbench readers. Approved ordinary LAN clients remain view-only.

Codex App uses a version-checked private local thread connection. CLI handoff requires a verified macOS/Linux tmux process and an empty input prompt. Claude App Code requires the original thread's Remote Control connection and native login; do not change organization policies, Trusted Devices or account permissions. Antigravity uses the local internal interface of its running app and sends only to an idle conversation. The macOS background service may create a private per-install GUI credential helper, which uninstall removes.

After installation, show both `url` and `localUrl`; recommend bookmarking the latter on the hosting computer. If testing conversation sending, use an isolated project and a harmless prompt, verify that the exact original thread received it and that a reply completed, and report any login, quota, locked-screen or unsupported-client limitation accurately. Do not call a simulated protocol test a completed real-client acceptance test.
