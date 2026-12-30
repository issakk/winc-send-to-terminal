# Send to Terminal

[简体中文](README.md)

A Winc code plugin that pastes the selected code into the current terminal **without pressing Enter**, so it lands in the input draft of Pi or another coding agent running there. Edit it, then submit it yourself.

Unlike Winc's built-in “Terminal: Run Selected Code”, which sends and executes, this plugin only pastes.

## Features

- **Send Selected Code to Terminal (No Enter)** — `Ctrl+Alt+T` (`⌥⌘T` on macOS), or the editor/selection context menu. With no selection it sends the current line; multiple selections are sent together.
- **Send File Reference to Terminal** — `Ctrl+Alt+R` (`⌥⌘R` on macOS), or the context menu. Pastes a relative reference such as `@src/main.rs#L42-L45` followed by a space, ready for your prompt.
- **Send Current File Path to Terminal** — `Ctrl+Alt+Shift+T` (`⌥⌘⇧T` on macOS), or the context menu. Pastes a path-only reference with no line numbers, such as `@.gitlab-ci.yml ` (trailing space included), following the reference-format setting.
- Switches focus to the terminal after sending (can be turned off).
- Never touches the system clipboard.
- Uses the terminal's own paste semantics (bracketed paste). Winc refuses multi-line pastes into programs without bracketed paste, so code can never run line by line by accident in a plain shell.

## Settings

Under Settings → Plugins → Send to Terminal:

- **Code format**: raw code / Markdown code block / file reference + code block.
- **Reference format**: `@path#Lstart-Lend` / `path:start-end`.
- **Target terminal**: currently selected tab (default) / prefer the terminal running Pi / ask every time.
- **Switch to the terminal after sending**: on by default.

Shortcuts can be rebound under Settings → Shortcuts.

## Requirements

- Winc 0.4.0 or later (code plugins, `winc/listTerminals`, `winc/pasteTerminalText`).
- Node.js on `PATH` (the main process is `main.js`; machines that run Pi usually have it).
- On first enable, approve the permissions: running `node main.js`, seeing/pasting into terminals (`terminals`), and file access. Winc gates reading the current document (`winc/getEditor`) behind the file permission; without it the request is denied. The scope is all files so documents outside the workspace and unsaved buffers work too, but the plugin only reads the current document when you trigger an action and never writes files.

## Install

- **Plugin marketplace** (recommended): search for “Send to Terminal” in the Winc plugin marketplace (community code plugins need a Winc version later than 0.4.0).
- **Git**: Settings → Plugins → Add Plugin, enter `https://github.com/issakk/winc-send-to-terminal` and select the `plugins/send-to-terminal` directory.
- **ZIP**: Settings → Plugins → Add Plugin → choose a release ZIP archive.
- **Development folder**: unzip, then Settings → Plugins → Add Plugin → Load Development Plugin, and pick this folder. Edits apply live.

## Limits

- 64 KiB per paste (Winc API limit); larger selections are refused with a hint to send a reference instead.
- A terminal must already be open in the window; the plugin never opens one itself, so code cannot land in the wrong session.
- Unsaved documents have no path, so references are unavailable for them (sending the code still works).

## Data

The plugin reads the current document's selection, lists the window's terminals, and pastes into the chosen one, only when you trigger an action. It stores nothing, makes no network requests, and sends nothing to other services.
