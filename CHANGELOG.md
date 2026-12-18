# Changelog

## [0.1.0] - 2026-12-18

- Add `/copy-rendered-md [N]` to copy an assistant reply as rich HTML (CF_HTML) for Microsoft Teams with plain Markdown as the `UnicodeText` fallback.
- Render Markdown with `Bun.markdown.html`, including headings, emphasis, links, code, lists, blockquotes, GFM tables, strikethrough, and task lists.
- Write UTF-8 CF_HTML with byte-accurate offsets to the Windows clipboard through PowerShell on Windows and WSL2.
- Export pure helpers for parsing, reply selection, Markdown rendering, and CF_HTML construction.
