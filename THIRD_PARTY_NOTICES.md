# Third-party software

FolioPier AI itself is licensed under the GNU Affero General Public License v3.0 (see LICENSE), with an additional permission for elkjs (see LICENSE-EXCEPTIONS.md). Versions up to 0.4.8 were released under the MIT license. It depends on, or downloads at install time, the following.

## npm dependencies (installed by `npm ci`, not stored in this repository)

| Package | Version | License | Used for |
|---|---|---|---|
| [sanitize-html](https://github.com/apostrophecms/sanitize-html) | 2.18.1 | MIT | allowlist filtering for public document sharing |
| [marked](https://github.com/markedjs/marked) | 18.x | MIT | Markdown rendering |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.x | BSD-3-Clause | code highlighting |
| [mermaid](https://github.com/mermaid-js/mermaid) | 12.x | MIT | diagrams in Markdown |
| [elkjs](https://github.com/kieler/elkjs) | 0.9.x | EPL-2.0 | graph layout; bundled inside `mermaid.min.js`, not loaded on its own. Source: https://github.com/kieler/elkjs |
| [pdfjs-dist](https://github.com/mozilla/pdf.js) | 4.x | Apache-2.0 | in-browser PDF fallback |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | 1.x | BSD-2-Clause | Word text view |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | 2.x | MIT | QR code for opening mydash on the same Wi-Fi |
| [SheetJS Community Edition (xlsx)](https://git.sheetjs.com/sheetjs/sheetjs) | 0.20.x | Apache-2.0 | Excel tables (installed from cdn.sheetjs.com, as SheetJS recommends) |

## Downloaded or used at install time, when the matching option is chosen

| Software | License | When |
|---|---|---|
| [Noto Sans SC / Noto Serif SC](https://github.com/notofonts/noto-cjk) | SIL Open Font License 1.1 | macOS with LibreOffice: copied into mydash's LibreOffice clone so Chinese text survives the PDF conversion |
| [Tailscale](https://github.com/tailscale/tailscale) `tailscale` / `tailscaled` | BSD-3-Clause | `--access tailscale-node`: built from source with Go (macOS) or downloaded from pkgs.tailscale.com (Linux) |
| [LibreOffice](https://www.libreoffice.org/) | MPL-2.0 | used if installed, for Word / PowerPoint previews; never bundled |
| [Poppler](https://poppler.freedesktop.org/) `pdftoppm` | GPL-2.0-or-later | Linux: used if installed, for PDF page images; never bundled |

## Product marks

The interface shows each agent's own mark next to its name so people can tell them apart: the Claude mark, the OpenAI mark for Codex and the Antigravity mark (traced from the Antigravity app icon). The path of the Claude mark comes from [Simple Icons](https://github.com/simple-icons/simple-icons); only the Simple Icons project itself is CC0. Simple Icons states no individual licence for the Claude icon and, in its [DISCLAIMER](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md), disclaims any rights in the icons. The Claude mark is Anthropic's trademark and is used here only to identify the tool. The OpenAI and Antigravity marks likewise belong to OpenAI and Google. FolioPier AI is not affiliated with or endorsed by any of them. WorkBuddy is shown with a drawing of our own, not its mark; the name belongs to Tencent. DeepSeek Harness is likewise shown with a drawing of our own; the name belongs to DeepSeek. OpenCode is also shown with a drawing of our own; the name belongs to its owners. The drawings are in `lib/views.mjs` (`ICON`).
