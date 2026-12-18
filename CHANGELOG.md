# Changelog

## [0.2.0] - 2026-12-18

- Add an interactive TUI message picker for `/copy-rendered-md` without arguments: chronological user and assistant messages, newest selected by default, role-labeled single-line previews with newest-first ordinals, Enter to copy, and Esc to cancel silently.
- Include user messages alongside assistant messages in selection and `[N]` ordinals; ignore non-text blocks and empty messages.
- Keep non-TUI behavior deterministic: omitting `N` copies the newest selectable message without opening a picker.
- Include the selected message role and ordinal/total in the copy confirmation.
- Export helpers for extracting message text, collecting/selecting messages, previewing text, and building picker options.

## [0.1.0] - 2026-12-18

- Add `/copy-rendered-md [N]` to copy an assistant reply as rich HTML (CF_HTML) for Microsoft Teams with plain Markdown as the `UnicodeText` fallback.
- Render Markdown with `Bun.markdown.html`, including headings, emphasis, links, code, lists, blockquotes, GFM tables, strikethrough, and task lists.
- Write UTF-8 CF_HTML with byte-accurate offsets to the Windows clipboard through PowerShell on Windows and WSL2.
- Export pure helpers for parsing, reply selection, Markdown rendering, and CF_HTML construction.
