# Install Wheelhouse

Puts Wheelhouse into Herdr's home, `~/.config/herdr-app` (or `$HERDR_APP_HOME`). Tried on
Windows 11 with Herdr 0.1.18 only.

1. **jig-herdr** (ClawdBuilder/jig-herdr, no longer maintained) brings the `jig-lime` theme and the
   `jig-keep-awake` worker: from its checkout, `node scripts/install.ts`.
2. **Show the shipped layout:** `herdr-app do layout.switch --name main`. Sandglass sets
   `place: right`, and Herdr docks such a mod into the layout on screen when it first sees it.
3. **Third-party mods** into `mods/`, folder names unchanged:
   - from munza/herdr-mods: `better-sidebar`, `better-tabs`, `better-files`, `better-changes`,
     `better-config` (Better Sidebar's Mod settings button opens it);
   - from Delemangi/sandglass: `mods/sandglass`.
4. **Patches:** apply each one ([patches.md](patches.md), "Re-apply after an update").
5. **Wheelhouse's own files:** `mods/keep-awake-button/` and `mods/wheelhouse-prs/` into `mods/`, `layouts/wheelhouse.json`
   into `layouts/`. Its preview picture comes with publishing; until then the layout picker shows
   none.
6. **Check:** `herdr-app check <folder>` for each mod above, then
   `herdr-app do layout.switch --name wheelhouse` and `herdr-app status`.

Done when `herdr-app status` shows `"layout": "wheelhouse"` and `"errors": []`, the window controls
sit at the far right after the sun and the panel toggle, and the Usage panel shows a card for each
plan you are signed in to.

## What the mods reach

Herdr asks that a person hear this before adding a layout:

- **Sandglass** reads the logins the agent CLIs keep (Claude, Codex, Antigravity, OpenCode, and with
  the patch Hermes and dsh), calls each provider's own usage endpoint with that login, and runs
  `node`, `agy`, `gh` and, on Windows, PowerShell; with the patch, also `wsl.exe` to list the WSL
  distros already running, whose home folders it then reads.
- **Better Sidebar** runs `git`, `gh` and `hc`; with the patch, `git` and `gh` for each
  terminal's folder, not only each space's.
- **Better Changes** runs `git` and writes: stage, commit, amend.
- **Better Files** runs `git` and `hc`.
- **Better Config** writes other mods' `mod.json` and `keys.json`.
- **keep-awake-button** runs nothing; jig-keep-awake runs the platform's sleep tool.
- **wheelhouse-prs** runs `git` (reads), `gh` (reads only, including `gh api graphql` queries) and, on
  other machines such as WSL, a POSIX `sh` script that finds the repositories in a folder. On Windows it
  finds them with Herdr's file reads instead, and falls back to Git for Windows' own `bin/sh.exe` for a
  folder outside the home folder.
