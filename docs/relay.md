# Relay access

> **A relay without its own login puts your workbench on the internet.** A relay request can read every
> item, answer questions and approvals, and send messages to your agents when session sending is on.
> FolioPier AI trusts the relay to decide who gets through. Put a login in front of it before you
> register it, and remove it (`foliopier relay rm <name>`) the moment you stop trusting it.

A relay is a service of your own that sits in front of the workbench and makes it reachable at a public
HTTPS address, for example behind your own reverse proxy and login. The relay talks to the workbench
through a small connector that runs on the computer hosting FolioPier AI and forwards requests to
`127.0.0.1`. FolioPier AI does not include a relay or a connector; this page describes what a connector
must do.

## Register a relay

Run this on the computer that hosts FolioPier AI:

```bash
foliopier relay add my-relay --origin https://work.example.com [--account-url /_fp/account]
foliopier relay ls
foliopier relay rm my-relay
```

- `--origin` is the public address browsers use: `https://`, no path. `http://` is accepted only for
  `127.0.0.1` and `localhost`, for testing.
- `--account-url` is an optional page of the relay's own, under `/_fp/`. Settings link to it.
- The token (`fpr_…`) is printed once. The workbench keeps only its hash in `state/relays.json`.
  Adding the same name again issues a new token and the old one stops working.
- `relay rm` revokes the token. Open live-update connections from that relay close within a second, and
  later requests get `401`.
- `--json` prints `{ ok, … }` for scripts.

## What the connector must do

For every request it forwards to the workbench port (and the content port, if it serves HTML items):

1. Send the token in `X-FolioPier-Relay`.
2. Set `Host` to `127.0.0.1:<port>`. Any other host gets `421`.
3. Remove `X-FolioPier-Relay`, `X-FolioPier-Relay-Content`, `Forwarded`, `X-Forwarded-*`, `X-Real-IP`
   and `Tailscale-*` headers that came from the browser. A relay header that arrives together with a
   forwarding header (any `X-Forwarded-*` or `Tailscale-*` name counts, even with an empty value) is
   refused with `403` and is never treated as a Tailscale or local request. Keep requests under 200
   headers: a request at that limit gets `431` on both ports.
4. Pass the browser's `Origin` through unchanged on writes. A relay write is accepted only when `Origin`
   is exactly the registered origin; a missing or different `Origin` gets `403`.
5. Optionally send `X-FolioPier-Relay-Content: https://<content address>`, the separate origin where the
   relay serves the content port. HTML and SVG items run there, away from the workbench's origin, so it
   must differ from the registered origin; the same origin is ignored. Without a usable one, HTML items
   are not loaded on relay pages and a note says where they open.

A wrong or unknown token gets `401`. It never falls back to being treated as this computer.

## What relay requests can and cannot do

Relay requests are treated like a trusted Tailscale device: reading, comments, approvals, to-dos,
answering agent questions, sharing documents, notification settings, and sending messages to agents
(only when session sending is turned on, on the computer).

They cannot administer the computer. These stay with the computer itself and the tailnet:

- workbench access (same Wi-Fi, devices, HTTPS) and internet sharing setup;
- starting an update and the update mode;
- setup steps (boot start, agent hooks, Tailscale);
- who can view and message sessions, and cleaning up conversation images;
- Show in Finder / File Explorer.

Pages served to a relay contain no `127.0.0.1`, local or tailnet address. Web push subscriptions made
through a relay remember the relay's address, so their notifications open there. Other channels (Bark,
Telegram and so on) link to the most recently registered relay; Settings → Notifications can switch them
back to this computer's address. When you send a message to an agent from a relay or a tailnet device,
FolioPier AI notifies you once the agent has replied (only the project name is sent, never the text).

## Reserved paths

- `/_fp/` is never used by the workbench and always answers `404`, on both ports. It is the relay's own
  space, for example its login and account pages.
- `/_a/<id>/…` serves the workbench's stylesheets, scripts and other static files under an id computed
  from their contents, so the same release gives the same id on every computer. Relay pages link to
  assets there, and a relay can cache them for good.

## Exporting assets

```bash
node bin/export-assets.mjs <folder>
```

writes the static files to `<folder>/_a/<id>/…`, the same paths the workbench serves, and prints
`{"ok":true,"id":…,"files":…}`. A relay can serve them from its own storage without asking the
computer. The id changes only when the files change.
