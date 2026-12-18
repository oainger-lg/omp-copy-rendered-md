# OMP Copy Rendered Markdown

Oh My Pi extension adding `/copy-rendered-md [N]`, which copies an assistant reply to the Windows clipboard as rich HTML (CF_HTML) for Microsoft Teams, with the original Markdown as the plain-text fallback.

The command renders Markdown with `Bun.markdown.html` (GFM tables, strikethrough, and task lists enabled) and writes both `HTML Format` and `UnicodeText` through Windows PowerShell. It supports WSL2 and native Windows.

## Usage

```text
/copy-rendered-md      # copy the latest assistant reply with text
/copy-rendered-md 2    # copy the second-most-recent assistant reply
```

Only assistant messages with non-empty text are counted. Thinking and tool-call blocks are ignored.

## Requirements

- Oh My Pi on Windows or WSL2 with Windows PowerShell (`powershell.exe` or `pwsh.exe`) reachable on `PATH` or at its standard install location.
- A runtime providing `Bun.markdown.html`.

## Install

In an agentic session, install this extension into the active Oh My Pi profile with `omp install github:oainger-lg/omp-copy-rendered-md#v0.1.0`. Restart Oh My Pi after installation so the `copy-rendered-md` command is available.

For the work profile:

```sh
omp --profile work install github:oainger-lg/omp-copy-rendered-md#v0.1.0
```

## Verification

```sh
bun install
bun test
bun run check
```
