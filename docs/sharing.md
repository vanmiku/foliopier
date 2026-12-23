# Temporary document sharing

The host needs FolioPier AI and a Tailscale client that supports Funnel. Visitors need only a browser, a share link and its access code.

## Setup

1. Open the document and select **Share → Enable internet sharing**. You can also start from **Settings → Internet document sharing**.
2. Follow the action shown on the page. If Tailscale is disconnected, select **Connect Tailscale** and sign in if asked. If your link expires, select **Get a new Tailscale sign-in link**. If Tailscale is missing, use the download link to install it on the sharing computer, then return to FolioPier AI.
3. If prompted, select **Open Tailscale authorization** and approve sharing. Setup retries when you return to the tab. You can also select **I have finished in Tailscale**. A managed network may require an administrator to grant Funnel access.
4. In the same dialog, select **Create link and code**. If setup stalls, use **Sharing setup help → Copy sharing diagnostics** to send a summary to support.

FolioPier AI uses a dedicated HTTPS port, 8443 or 10000. It preserves other routes and the private workbench on port 443. Initial DNS propagation may take time. A successful local check does not prove internet reachability; test from a phone with Wi-Fi turned off.

One-click PDF downloads require Chrome, Chromium or Edge on the hosting computer. Reading still works when the PDF browser is missing. The settings page links to browser installation instructions.

## Share and manage

Choose **Share** on any document page. The file you are reading is the main file, whatever its type (Markdown, PDF, spreadsheet, slides, HTML, an image…); choose any additional files yourself. Images an article refers to but that were never published are left out, as they are missing on the workbench too. Videos and recordings a Markdown document plays with `<video>` or `<audio>` go along with it (up to 200 MB in one share); those in a shared web page do not play for visitors. Use the visitor preview to check the public content, then generate a link and 8-digit code. Codes appear only on creation or reset; the store retains salted hashes. Copy the full share information or copy the link and code separately.

Shares default to 24 hours and support 1 hour, 7 days or a custom expiry, up to 30 days. They follow published updates by default, or can remain on the version being viewed. Local file edits are not public until published. Newly referenced resources require owner approval; visitors retain the previous shared version while approval is pending.

Visitors can switch shared files, read tables and diagrams, download allowed PDFs and leave private comments. With **Allow original file downloads**, they can also download Markdown and plain-text files (text, CSV, JSON, code); downloaded Markdown leaves out the front matter and HTML comments, which the page does not show either. Slides and other Office documents are shared through the PDF layout preview made at publishing; the original file stays private, and so do its speaker notes. A file without a PDF preview (no LibreOffice when it was published, or a Keynote file) can still be selected: visitors can then only download the original file, notes and comments included, and the dialog says so next to it. To share the preview instead, install LibreOffice and choose **Regenerate preview** in the file's **⋯** menu, or publish a PDF export. HTML attachments are isolated static previews without document scripts. Agent conversations, internal feedback, approval answers and workbench controls are excluded from the sharing interface. Review the document itself before sharing; secret scanning cannot identify every sensitive passage.

Read comments in the article's share manager, in Settings or through `foliopier feedback`. Comments retain the file and version and are labelled as external, untrusted input. They never send instructions to an Agent. A visitor can see only comments belonging to that browser session.

Extend a share, reset its code, change selected files or stop it from the share manager. Resetting the code invalidates existing visitor sessions. Archiving an article does not stop sharing; the interface warns about active links. Turning off all sharing revokes old links, which do not return when sharing is re-enabled. Saved downloads cannot be recalled.

Keep the host online with FolioPier AI and Tailscale running. There is no cloud copy to serve visitors while the host sleeps or loses connectivity. The device domain appears in public certificate records; certificate issuance does not publish the document body.

See the [official Tailscale Funnel guide](https://tailscale.com/docs/features/tailscale-funnel).
