# OMP Copy Rendered Markdown

Oh My Pi extension adding `/copy-rendered-md [N]`, which copies a message or block to the Windows clipboard as rich HTML (CF_HTML) for Microsoft Teams, with the original Markdown as the plain-text fallback.

The command renders Markdown with `Bun.markdown.html` (GFM tables, strikethrough, and task lists enabled) and writes both `HTML Format` and `UnicodeText` through Windows PowerShell. It supports WSL2 and native Windows.

In the TUI, `/copy-rendered-md` without arguments opens a full-screen picker ported from Oh My Pi's built-in `/copy` `CopySelector`: a timeline of the session's turns, an outlined selected turn, a side preview, and a block browser for code, quotes, links, commands, and tool output. Pressing Enter (or clicking the action) copies the picked content as rendered HTML instead of plain text.

## Usage

```text
/copy-rendered-md      # TUI: open the full-screen picker; non-TUI: copy the newest text message
/copy-rendered-md 2    # copy the second-most-recent text message directly
```

### TUI picker

The picker uses Oh My Pi's `omp.copy` full-screen look and mouse support:

- `↑`/`↓` (or wheel/click) move between turns; the selected turn is outlined and previewed on the side.
- `→` or `Blocks` descends into the selected turn's blocks (fenced code, quotes, links, bash/eval commands, tool output).
- When descended, `↑`/`↓` move between blocks, `←` or `Esc` goes back, and Enter copies the focused block.
- `Enter` or clicking a preview section performs the primary action, **Copy HTML**: it renders the whole message or block as rich HTML (CF_HTML) with the picked text unchanged as the plain-text fallback.
- `o` opens a link block in the default browser through Windows PowerShell (`Start-Process`) on Windows/WSL, `cmd.exe /c start` fallback, or `open`/`xdg-open` elsewhere.
- `a` loads earlier turns in long sessions; `Ctrl+O` expands tool output and thinking.
- `Esc` closes the picker or backs out of the block view without copying.

Picked content is converted for Teams as follows:

- Whole prose messages, summaries, and custom prose messages render as Markdown.
- Code blocks, commands, tool results, bash/Python output, and prose-less whole turns render as fenced code blocks (with the language when known and a fence longer than any backtick run inside).
- Quotes render as Markdown blockquotes; link blocks render as escaped anchors.
- The original picked text is always written as the `UnicodeText` plain fallback.

Outside the TUI (RPC, JSON, and print modes), omitting `N` copies the newest user or assistant text message without showing a picker. Passing `N` always copies that message directly, even in the TUI; ordinals count user and assistant messages with non-empty text newest-first.

## Requirements

- Oh My Pi 19.8.2 (the picker uses `@oh-my-pi/pi-tui` 19.8.2 and Oh My Pi's built-in `omp.copy` look).
- Windows or WSL2 with Windows PowerShell (`powershell.exe` or `pwsh.exe`) reachable on `PATH` or at its standard install location.
- A runtime providing `Bun.markdown.html`.

## Install

In an agentic session, install this extension into the active Oh My Pi profile with `omp install github:oainger-lg/omp-copy-rendered-md#v0.3.0`. Restart Oh My Pi after installation so the `copy-rendered-md` command is available.

For the work profile:

```sh
omp --profile work install github:oainger-lg/omp-copy-rendered-md#v0.3.0
```

## Verification

```sh
bun install
bun test
bun run check
```
