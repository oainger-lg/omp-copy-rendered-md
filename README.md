# OMP Copy Rendered Markdown

Oh My Pi extension adding `/copy-rendered-md [N]`, which copies a user or assistant message to the Windows clipboard as rich HTML (CF_HTML) for Microsoft Teams, with the original Markdown as the plain-text fallback.

The command renders Markdown with `Bun.markdown.html` (GFM tables, strikethrough, and task lists enabled) and writes both `HTML Format` and `UnicodeText` through Windows PowerShell. It supports WSL2 and native Windows.

## Usage

```text
/copy-rendered-md      # TUI: pick a message interactively; non-TUI: copy the newest text message
/copy-rendered-md 2    # copy the second-most-recent text message
```

In TUI mode, `/copy-rendered-md` without arguments opens a picker listing every user and assistant message with non-empty text in chronological order (oldest first), with the newest message selected initially. Each row shows its recency ordinal and a one-line preview, so picking `#N` is equivalent to `/copy-rendered-md N`. Press Enter to copy the selected message or Esc to cancel without copying.

Outside the TUI (RPC, JSON, and print modes), omitting `N` copies the newest text message without showing a picker. Passing `N` always copies that message directly, even in the TUI.

Only user and assistant messages with non-empty text are selectable. Thinking, tool-call, and image blocks are ignored.

## Requirements

- Oh My Pi on Windows or WSL2 with Windows PowerShell (`powershell.exe` or `pwsh.exe`) reachable on `PATH` or at its standard install location.
- A runtime providing `Bun.markdown.html`.

## Install

In an agentic session, install this extension into the active Oh My Pi profile with `omp install github:oainger-lg/omp-copy-rendered-md#v0.2.0`. Restart Oh My Pi after installation so the `copy-rendered-md` command is available.

For the work profile:

```sh
omp --profile work install github:oainger-lg/omp-copy-rendered-md#v0.2.0
```

## Verification

```sh
bun install
bun test
bun run check
```
