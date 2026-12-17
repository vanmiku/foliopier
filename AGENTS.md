# Working on mydash

This file is for coding agents changing mydash itself. To install mydash for a user, follow INSTALL.md instead.

## Layout

| Path | What |
|---|---|
| `server.mjs` | Web server, zero framework. Two ports on 127.0.0.1: the workbench (`port`, default 4870) and a read-only content port (`contentPort`, default 4871) where HTML and SVG run, so their scripts cannot reach the workbench API. Browser navigation to CSV/TSV raw links shows an inert table on either port; downloads and programmatic reads retain original bytes |
| `bin/mydash.mjs` | CLI entry point and argument parsing |
| `lib/publish.mjs` | `mydash publish` / `rebuild`: copies files into a new version, pulls in files referenced from Markdown, refuses secrets |
| `lib/agents.mjs` | The agent registry (`AGENTS`: id, name, short name, icon, session variable, process name, capabilities), detecting the Claude Code, Codex or Antigravity session and the folder it started in (the project), `MYDASH_AGENT` for other tools, and the `rebuild --agents` backfill from session logs. `HOOK_HOSTS` / `hookHost()`: other tools that run an agent's hook files (Grok Build loads Claude Code's), recognised from the hook input so both hook entry points exit without doing anything |
| `lib/agent-adapters/` | One adapter per agent that `integrate` can wire up (`claude.mjs`, `codex.mjs`, `antigravity.mjs`): its config files, rule text, hooks and skill link. `common.mjs` holds the shared hook and file helpers, `index.mjs` looks an adapter up by id, `sessions.mjs` hands each agent's transcript reader to the session viewer |
| `lib/antigravity-*.mjs` | Antigravity. `-rpc`: its local internal interface (the token never leaves this file). `-store`, `-discovery`, `-session`: its data folder, the conversation list with each conversation's project, and transcripts for the session viewer. `-watch`, `-questions`: mirror its native questions and approvals into FolioPier and deliver web answers to the exact step. `-ask`, `-status`: the hook fallback and the `config.prompts.antigravity` settings with the interface state. `-plans`: plan reviews (shown, approved only in the app). `-send`, `-receipts`: sending text and images and proving delivery |
| `lib/sessions.mjs` | The session viewer and sending. `GET /api/sessions/<id>` carries `cloudApi: 1` in every view. `?view=status` has no messages, deliveries, preview or HTML and does not reparse a changed transcript. `?view=receipt&nonce=<n>` adds only that delivery (App entry and terminal record read directly by nonce; the stored record must name exactly that nonce) and the messages once it completed. Two scans remain: for Antigravity the delivery folder is listed for the pending set that is settled together (latest ten plus the requested nonce), and for Claude Remote Control `remoteBinding` lists it for sequence numbers. Antigravity delivery rows add `final` (a status settled under the claims lock, or the current attempt's record saying `outcome: 'failed'`; read, never written), `step` (the current attempt's claimed step) and `reply`: the text of the `replyStep` saved with a settled completion, given only when the transcript, read now, proves it (the newest record at `step` is a user input with the claim's text hash and, within a second, its time; the newest at `replyStep` a finished PLANNER_RESPONSE and the turn's last one before the next user input; no user input of any kind in between). Only the last 2 MiB of the transcript are read, so an old reply can be left out. `POST /api/sessions/send` takes an optional `expect: { agent, project, transport }`. Only `expect.transport` is tried, never another channel. Agent and project are checked against a fresh identity (discovery re-read; the project named as the views name it, and confirmed by git as the same folder) as the last step before the hand-over, with nothing awaited in between (Claude Remote Control: after its credentials, right before the post; App queue: at dispatch). A mismatch sends and records nothing and answers 409 `expect_mismatch`, with `uncertain: true` when a delivery of that nonce was already stored. A pinned replay succeeds only for an entry stored under the same pin that was queued or sent; one still `dispatching` gets 409 `in_flight`, and an App entry that ended otherwise 409 `unconfirmed`, both with `uncertain: true`. Any 4xx refusal of a nonce stored before the request carries `uncertain: true`, unless the stored delivery is a different message. Without `expect`, sending is as in 0.4.0, apart from these corrections: a nonce must be a string; a stored record found under another spelling of its nonce (a case-insensitive disk) is refused as a different message; a refusal of a nonce stored before the request, or one that met another hand-over of the same nonce, carries `uncertain: true` (Antigravity's double submit or claimed attempt, the terminal's record created by another process, a same-nonce submit while one is being handed over, an unconfirmed steer); Claude Remote Control re-checks authorisation after its credentials for every send; a steer refused at the App's last check leaves no reservation; and a live Antigravity user input whose content cannot be read still ends the turn before it |
| `lib/office.mjs` | Previews: LibreOffice → PDF, PDF → page images (`pdfpages` on macOS, `pdftoppm` on Linux) |
| `lib/render.mjs`, `lib/views.mjs` | File rendering and page templates |
| `lib/icons.mjs` | Icons are `<symbol>`s in one hidden sprite that `layout()` writes first in `<body>`; every use is `<svg class="ic"><use href="#…"/></svg>`. Register a drawing with `iconSvg(body, cls, { name })`; the sprite always holds all of them, because HTML fragments swapped in later can only rely on the page's own sprite. The Antigravity mark is multi-colour (gradients and mask defined once in this file) and ignores `currentColor` |
| `lib/setup.mjs`, `lib/checks.mjs`, `lib/service.mjs`, `lib/tailscale.mjs` | Install, doctor, launchd / systemd / Windows Startup folder / plain process, Tailscale. New installs offer only `local` and `tailscale` (this computer's own Tailscale); `tailscale-node` (FolioPier's separate device, before 0.4.4) is kept only for installs that already use it and is never chosen or left automatically. For both, the server checks the forwards every minute: HTTP, plus HTTPS when the tailnet has certificates, and the device's current name (the address follows a rename). Once the HTTPS address passes its checks it becomes the address and HTTP pages redirect to it (no switch). Tailscale keys a forward by full name and port, so forwards are always read under the current name; on the computer's own Tailscale a port another service uses is never taken over (HTTPS moves to 4443, 5443, …; 8443 and 10000 stay for sharing), and forwarding happens only in the tailnet pinned in `config.tailnet`. In any other tailnet the server turns off forwards to its own ports (Tailscale keeps forwards per account and restores them when switching back) and refuses the tailnet names until the user chooses that tailnet. Forwards are turned off with `--set-path=/`, so another service's paths on the same port stay; ports a foreground `tailscale serve` holds count as taken. Requests carrying `Tailscale-Funnel-Request` (internet traffic through Funnel; Tailscale strips a forged one) are refused on both ports. Moving from the separate device sets up and reads back this computer's forwards before logging the device out. `MYDASH_TAILSCALE_CLI` points at another `tailscale` (tests use a fake or a missing path; when set, the real one is never used) |
| `lib/network-address.mjs` | Checks that a network address chosen in Settings already opens this workbench (it renames nothing) before it is saved; doctor repeats the check. Only the workbench's `/healthz` carries `X-Mydash-Side: workbench`, so the content port's address is refused |
| `lib/supervise.mjs` | Windows only: started hidden at sign-in, restarts the server if it exits |
| `lib/sys.mjs` | Cross-platform helpers (`which` that understands `PATHEXT`) |
| `lib/integrate.mjs` | Reversible edits to `~/.claude` and `~/.codex`: two rule blocks, the skill link, permissions and sandbox rules, hooks. `refresh()` brings an existing setup up to date on reinstall; `hookHealth()` feeds doctor |
| `lib/categories.mjs` | Item types (plan / report / other, plus approval and to-do) and the title-based guess |
| `lib/responses.mjs`, `lib/feedback.mjs` | Comments the user leaves on items (`responses.json` per item) and `mydash feedback` |
| `lib/approval.mjs`, `lib/waiting.mjs` | Approval forms in Markdown (```approval blocks); their lifecycle (pending / submitted / done / closed in chat / superseded / expired) and `state/open-items.json` |
| `lib/todo.mjs`, `lib/todocheck.mjs` | To-dos: task lists in to-do items, or in ```todo blocks inside any document, that the user ticks off on the page (`mydash todos`); `<!-- check: cmd -->` items tick themselves |
| `lib/prompts.mjs`, `lib/codex-questions.mjs`, `lib/askcli.mjs`, `bin/agent-ask.mjs`, `bin/agent-state.mjs` | Questions from agents: hooks hand Claude Code / Codex choice questions, plan approvals and permission prompts to mydash (`/prompts/<id>`), `mydash ask` for other tools; busy / idle state, the plain-text-question check at Stop, and reminders. Native Codex questions remain visible in the App; supported desktop connections can answer the exact original question from mydash |
| `lib/sandbox.mjs` | Recognises an agent's sandbox blocking a command (EPERM, EACCES, EROFS on the data folder or 127.0.0.1) so the CLI says to run it outside the sandbox instead of printing a stack trace |
| `lib/diff.mjs` | Line and word diff between versions |
| `lib/http-send.mjs` | `send` / `sendFile`: response headers, gzip when the browser accepts it, ETag and Range for files |
| `lib/quiet.mjs` | Muted projects, manual and automatic archive |
| `lib/search.mjs` | Full-text search over the latest versions |
| `lib/notify.mjs`, `lib/pushguide.mjs` | Notification channels (Bark, ntfy, Telegram, Pushover, group webhooks, email, web push) and the daily summary; the step-by-step setup guide for each channel on the settings page |
| `lib/actions.mjs` | The setup steps the home page offers under Waiting on you: allowing the mydash hooks in Codex (`trustCodexHooks()` in `lib/integrate.mjs` writes Codex's fingerprint), starting at boot on macOS (the macOS password prompt runs `mydash service boot`; also shown while a boot daemon from the separate Tailscale device is left over), and the Tailscale cards: turn on HTTPS for the tailnet, move from the separate device, use a newly logged-in tailnet. The last two explain the consequences (`tailscalePlan()`, whose `pin` the page sends back so the install refuses another tailnet) and, once confirmed, run `setup install --access tailscale --from-page <kind> --job <id> --expect-tailnet <pin>` detached; the job records its pid, a job that is gone without a result is shown as failed, and its result lands in `state/tailscale-setup.json` only for that job |
| `lib/update.mjs`, `lib/dependencies.mjs` | Updates: hourly checks against the source repository's release tags, the state in `state/update.json`, validated dependency reuse and starting an update from the page so it outlives the service restart (`runDetached()`, also used by the Tailscale cards). `mydash update` itself is in `lib/setup.mjs` |
| `lib/remote.mjs` | Publishing from another machine with a token (client, token store); server side is `/api/remote/*` in `server.mjs` |
| `lib/lan.mjs`, `static/lan-auth.js` | Same-Wi-Fi switch, access codes, device pairing/approval, expiring sessions and revocation |
| `lib/maintain.mjs` | `rebuild --dedup`, `rebuild --categories`, `prune` |
| `lib/i18n.mjs`, `lib/locales/zh.mjs` | Interface language |
| `static/` | Stylesheets, loaded in this order: `ds.css` (design tokens, the two system font stacks, shared `.fp-*` components; before every other sheet), then `app.css` (base page styles; its old variable names point at `ds.css`), `shell.css` (icon rail, project column, phone bar and tab bar), `arrivals.css` (home and project lists, the needs card), `triage.css` (in-place answers and to-dos), `pages.css` (prompt, approval, settings, workflow and share-dialog pages), `doc.css` and `reading.css` (document page: toolbar, reading column, right pane), `cmdk.css` (⌘K), `sessions.css`, `workflows.css`, `share-owner.css`, `share-public.css` (the public reader; it also takes `ds.css` and `reading.css`). Scripts: `app.js` (live refresh, project column, list actions), `listview.js` (in-place All / Unread / Done), `triage.js`, `cmdk.js`, `doc-tools.js`, `file-nav.js`, `article-sessions.js`, `sessions.js`, `prompt-form.js`, `delivery-ui.js`, `workflows.js`, `share-owner.js`, `share-public.js`, `lan-auth.js`, `pdf-view.mjs`, `sw.js`; plus icons. No web fonts are shipped: type is the two system stacks in `ds.css` |
| `skills/mydash/SKILL.md` | The skill agents get after `mydash integrate` |
| `welcome/<lang>/` | The item published right after install |
| `test/smoke.sh`, `test/smoke-parallel.sh` | Detailed end-to-end test (bash; macOS and Linux) with a temp data folder and temp ports. Its sections are grouped into three parts (`if part N`); `smoke-parallel.sh` runs the parts at once on ports 100 apart (about 1.5 minutes instead of 4), and CI uses it. A new section goes in the part whose sections it depends on; helpers several parts use are defined at the top |
| `test/e2e.mjs` | Install → publish → pages → doctor → integrate → uninstall, plain Node, also runs on Windows |

Item folders have two locks: `.lock` for versions and `meta.json` (publish, `rm --version`, rebuild) and `.rlock` for `responses.json` (ticks, answers, comments), so the page stays usable while a slow Office conversion holds `.lock`. Holders refresh the lock every 15 seconds; a lock whose holder is gone is taken over at once. Pages on the workbench port carry a CSP that allows only mydash's own scripts, so script inside an item never runs there; if you add an inline `<script>` to a page template, add its hash to `PAGE_CSP` in `lib/views.mjs`.

Runtime files live in `~/.mydash` (`app/` code copy, `data/` items, `state/` read / pin / name / quiet / tokens / LAN sessions, `logs/`, `config.json`). Data layout: `data/<project>/<slug>/meta.json`, `responses.json` (comments) and `v<N>/<files>`. Unchanged files between versions are hard links; never modify a published version in place. `meta.json` carries `schema`; bump `SCHEMA` in `lib/store.mjs` and migrate if you change its shape.

## Commands

```bash
npm ci
bash test/smoke-parallel.sh       # must end with 0 failures; never touches ~/.mydash (bash test/smoke.sh runs the same checks one after another)
node test/i18n-check.mjs          # every UI / CLI string has a Chinese translation
node test/e2e.mjs --service none  # cross-platform install test; CI also runs it on Windows
node --test test/lan-access.mjs    # pending/approved/expired devices, concurrent state changes and both-port access gates
node --test test/review-regressions.mjs # approval IDs, retry deduplication, bounded diff
node --test test/update-release.mjs test/boot-setup.mjs # dependency reuse/repair, release gates, hourly checks, boot authorization
node --test test/tailnet-watch.mjs test/https-access.mjs # forwards, renames, tailnet pinning, the move from the separate device, HTTPS
python -m pip install -r test/requirements-ui.txt
python -m playwright install chromium
python test/ui-review.py         # isolated browser regressions; never touches ~/.mydash
SMOKE_PORT=4880 bash test/smoke.sh   # if 4878 is busy
```

To try a real install without touching an existing one, use a temp home and a plain process:

```bash
MYDASH_HOME=/tmp/md-test ./setup.sh install --access local --port 4890 --service none --bin-dir /tmp/md-test/bin
MYDASH_HOME=/tmp/md-test /tmp/md-test/bin/mydash uninstall --purge
```

Services installed outside the default `~/.mydash` get a suffixed name (`mydash.server-1a2b3c`), so they never collide with the real one.

## Releasing

Installed copies only see releases: the tags `vX.Y.Z` (no suffix). A push to `main` reaches nobody until it is tagged; a tag reaches everyone, either as a notice or, for users who chose it, as a night-time install. So tag only what passed CI on all three systems.

The `test` workflow validates pull requests and pushes to `main`. On a push to `main`, after Linux, macOS, both Windows service modes and browser tests all pass, its release job creates the tag and GitHub Release automatically if the package version is newer than every existing stable tag. Keep `package.json`, `package-lock.json` and the matching version section in `CHANGELOG.md` in sync. Release notes come from that section. Existing versions and superseded main commits are skipped; pull requests and manual workflow runs cannot publish. Normal releases only need the version/changelog commit pushed to main. The commands below remain a manual fallback after CI has passed.

```bash
npm version 0.1.2 --no-git-tag-version   # package.json and package-lock.json
# CHANGELOG.md: a section for the version; say if users must do something by hand
git commit -am "mydash 0.1.2" && git push origin main      # wait for CI
git tag -a v0.1.2 -m "mydash 0.1.2" && git push origin v0.1.2
gh release create v0.1.2 --title "mydash 0.1.2" --notes-file <notes>
```

## Conventions

- **Strings.** User-facing text goes through `t('English text')` (server, CLI) or `T('English text')` (browser). Add the Chinese to `lib/locales/zh.mjs` under the same key. `'one|other'` is a plural pair, `{name}` a placeholder, and `'key@@context'` separates two meanings of the same English word. Run `node test/i18n-check.mjs`.
- **Agent-facing output.** Commands an installer agent runs need `--json`, with `ok`, `fix` hints and `human` steps. Keep them re-runnable.
- **No new runtime dependencies** without a strong reason. The server is plain `node:http`. Avoid packages that pull in frameworks; check `npm ls` after installing anything.
- **LAN authorization.** The sidebar switch takes effect without restarting. LAN browsers require a code and approval from local/trusted Tailnet access; pending browsers cannot read content or manage access. Approval covers the entire workbench. Temporary sessions last at most 12 hours, remembered sessions 30 days; turning LAN off rotates the code and revokes all devices. Keep both workbench and content ports behind the same gate. LAN HTTP is unencrypted; company/shared networks should use Tailscale with trusted-device access rules.
- **Security.** The server listens on 127.0.0.1 only and checks the `Host` header. Write APIs require `X-Mydash: 1`, JSON, and a same-origin `Origin`. Anything that can run script (HTML, SVG) is served to the browser from the content port; on the workbench port it gets `Content-Security-Policy: sandbox`.
- **Interface changes** follow `docs/design/round-2.md`, then `docs/design/unified-redesign.md` for anything round 2 does not change; colours, type sizes and spacing come only from the variables in `static/ds.css`.
- **Comments** may be in Chinese or English; match the surrounding code.
- **Windows.** Never shell out to Unix-only tools without a fallback; use `which()` from `lib/sys.mjs`. `.cmd` files need `shell: true`. Line endings are pinned in `.gitattributes`.
- **Adding an agent.** The registry is the only place an agent's facts live; the rest of the code asks it (`agentInfo`, `agentCaps`, `agentCan`, `agentIds`) and never branches on an id.
  1. Add a row to `AGENTS` in `lib/agents.mjs`: `id`, `name`, `short`, `icon` (a key of `ICON` in `lib/views.mjs`), `sessionEnv`, `processName` and `caps` (questions, plans, permissions, send channels, images, backgroundWait). Rows are listed in display order.
  2. If `foliopier integrate <id>` should wire it up (hooks, rule text, a skill link), set `integrate: true` and add an adapter under `lib/agent-adapters/<id>.mjs`, registered in `index.mjs`. Its files must be reversible: record them in `state/integrations.json`, and uninstall removes only what was added.
  3. Give it `--fp-tool-<id>` in `static/ds.css` (light, dark and the print block; at least 4.5:1 on the ground, the side column and its own 12% tint) and `--ag-<id>`, `.ag-<id>` and `.article-agent-icon.ag-<id>` in `static/app.css`. Draw the icon in `ICON` as a single-colour SVG on the 24-unit grid that follows `currentColor`; it must not copy a trademark.
  4. Add the new id to the guard's fixed id alternatives in `test/agent-registry.mjs` (`AGENT_ID`, used by the scanner patterns, and the `allowed` file-name pattern), then run `node --test test/agent-registry.mjs` (the guard: it fails on a hard-coded agent id outside `lib/agents.mjs`, `lib/agent-adapters/`, `lib/locales/`, the two hook entry points and files named `<id>-*.mjs`), `node --test test/design-system.mjs` and `node test/i18n-check.mjs`, and extend the agent-tab and source-filter checks in `test/ui-round2.py`.
  5. Add detection in `currentAgent()` / `detectSession()` in `lib/agents.mjs`.
  6. If the new tool runs another agent's hook files (as Grok Build runs Claude Code's), add it to `HOOK_HOSTS` with a test that its hook input is recognised (`test/hook-hosts.mjs`).
- Mobile type: 12.5 / 13.5 / 16 / 23–26 px; controls drawn 34 px with touch targets ≥ 40 px; inputs ≥ 16 px; reading 16–17 px. Dark mode hangs off `:root[data-theme="dark"]`; do not use `prefers-color-scheme` in CSS.
