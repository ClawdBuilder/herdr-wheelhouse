# Install Wheelhouse on Windows

This guide adds a layout to Herdr Desktop. The home folder is `~/.config/herdr-app` unless
you set `HERDR_APP_HOME`. Read [what the mods access](#what-the-mods-reach) first. The
live checks used Windows 11 and Herdr 0.1.21.

## Before you start

Install [Herdr](https://herdr.dev), [Git for Windows](https://gitforwindows.org/),
[Node.js 24](https://nodejs.org/) and [GitHub CLI](https://cli.github.com/). In PowerShell,
check that the commands are available and that GitHub CLI has the right account.

```powershell
herdr-app --version
git --version
node --version
gh auth status
```

Herdr shares its mods across layouts. If you already use any of the folders below,
back them up outside Herdr's home before replacing them. Keep your own settings.

## Prepare the files

Start with an extracted copy of Wheelhouse. Download and extract these pinned ZIPs
outside Herdr's home. Use the folder inside each ZIP as the source.

| Source | Copy from that source |
| --- | --- |
| [Herdr Mods](https://github.com/munza/herdr-mods/archive/35425e69d48523e8d90cfb7611524b0af8827e24.zip) | The inner `<name>/mods/<name>/` folder for `better-sidebar`, `better-tabs`, `better-files`, `better-changes` and `better-config` |
| [Sandglass](https://github.com/Delemangi/sandglass/archive/ac84dd9e8dc2b1dbb36079d66c84c51a2e98d4a7.zip) | `mods/sandglass/` |
| This repository | `themes/wheelhouse.json`, `layouts/wheelhouse.json` and the three folders in `mods/` (`wheelhouse-controls`, `wheelhouse-git`, `wheelhouse-prs`) |

Collect the folders in a temporary directory with three subfolders named `themes`,
`mods` and `layouts`. Each mod should have a path like `mods/better-files/mod.json`.
The theme and toolbar controls come with Wheelhouse. No additional layout or key bindings
are required.

Apply the [four patches](patches.md#re-apply-after-an-update) to the temporary copies.
Include the extra SVG for Better Sidebar and the usage script for Sandglass. The
[patch manifest](../patches/upstream.json) lists their exact destinations.

## Load the layout

1. With Herdr open, run `herdr-app do layout.switch --name main`. Better Changes and
   Sandglass dock into the visible layout when Herdr discovers them. Keeping the shipped
   layout on screen during installation protects your custom layout.
2. Copy the theme into Herdr's `themes/` folder. Add each complete mod folder to `mods/`
   in one move so Herdr sees its manifest on the first read. Copy `wheelhouse.json` into
   `layouts/` last. The layout picker has no preview picture yet.
3. Check the installed copies and switch layouts. Run this from the Wheelhouse project
   folder in PowerShell.

```powershell
$herdrHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { "$HOME/.config/herdr-app" }
$mods = 'better-sidebar', 'better-tabs', 'better-files', 'better-changes', 'better-config',
        'sandglass', 'wheelhouse-controls', 'wheelhouse-git', 'wheelhouse-prs'
foreach ($mod in $mods) {
    herdr-app check "$herdrHome/mods/$mod" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Check failed for $mod" }
}
herdr-app do layout.switch --name wheelhouse
herdr-app status
```

Look for `"layout": "wheelhouse"` and `"errors": []`. Open a project and try Files,
Changes, PRs and Usage. To switch back, use `herdr-app do layout.switch --name main`.

## Optional Claude usage setup

The Sandglass patch can read the usage data already sent to Claude Code. If you use
Claude Code, merge this entry into `~/.claude/settings.json`, replacing `<Herdr home>`
with the absolute path using forward slashes. Keep any existing status line unless you
intend to replace it.

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"<Herdr home>/mods/sandglass/claude-usage-tap.js\""
  }
}
```

For Claude Code running in WSL, use its own settings file and the Windows copy's
`/mnt/c/Users/<you>/...` path. The script saves usage numbers and prints nothing.
Without it, Sandglass queries the provider's usage endpoint, which can rate-limit requests.

## What the mods reach

Herdr asks that a person hear this before adding a layout:

- **Sandglass** reads the logins the agent CLIs keep (Claude, Codex, Antigravity, OpenCode, and with
  the patch Hermes and dsh), calls each provider's own usage endpoint with that login, and runs
  `node`, `agy`, `gh` and, on Windows, PowerShell; with the patch, also `wsl.exe` to list the WSL
  distros already running, whose home folders it then reads, and `sandglass-claude-usage.json` in
  Herdr's home, which its status line script writes from Claude Code's sessions.
- **Better Sidebar** uses `hc` for machines and `git rev-parse` for worktree grouping.
  Wheelhouse disables the sidebar's GitHub lookups.
- **Better Changes** runs `git` and writes: stage, commit, amend.
- **Better Files** runs `git` and `hc`. On Windows it uses PowerShell to list and search files
  and to open a local path with the app registered for its file type.
- **Better Config** writes other mods' `mod.json` and `keys.json`.
- **wheelhouse-controls** runs a local PowerShell helper while a Windows power request is
  active. It writes a short-lived request and an acknowledgement under Herdr's home. Closing
  the layout releases the request. Windows power plan settings stay unchanged.
- **wheelhouse-prs** runs `git` (reads), `gh` (reads only, including `gh api graphql` queries) and, on
  other machines such as WSL, a POSIX `sh` script that finds the repositories in a folder. On Windows it
  finds them with Herdr's file reads instead, and falls back to Git for Windows' own `bin/sh.exe` for a
  folder outside the home folder.
- **wheelhouse-git** runs `git` (reads, and the writes you click: stage, unstage, discard, commit,
  branch, fetch, pull, push) and, on other machines such as WSL, a POSIX `sh` script that reads every
  checkout in a folder. On Windows it reads with Herdr's file reads and plain `git`; fetch, pull and
  push run through Git for Windows' own `bin/sh.exe`, which keeps their no-prompt and timeout guards.
