# Changelog

## [0.3.0] - 2026-12-18

- Replace the simple TUI `ui.select` picker with a faithful port of Oh My Pi's built-in full-screen `/copy` `CopySelector`: turn timeline, outlined selection, side preview, block browser, earlier-turns loading, link opening, `Ctrl+O` expansion, and mouse support, rendered with the host's `omp.copy` look.
- Enter and click now perform **Copy HTML**, converting the picked message or block to rendered HTML (CF_HTML) for Teams while keeping the picked text unchanged as the plain Markdown fallback.
- Render whole prose messages as Markdown, code/commands/tool output as safe fenced code blocks, quotes as blockquotes, and link blocks as escaped anchors.
- Open link blocks through a cross-platform opener (Windows/WSL PowerShell `Start-Process`, `cmd.exe` fallback, `open`/`xdg-open`) with non-throwing error notifications.
- Add a lightweight vendored `TurnViews` that draws turns with pi-tui `<md>`/`<code>`/`<text>` nodes instead of pulling in Oh My Pi's full transcript renderer closure.
- Add `@oh-my-pi/pi-tui` 19.8.2 as a peer/dev dependency and enable TSX compilation for the vendored picker.
- Keep non-TUI and explicit `[N]` behavior deterministic and unchanged.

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
