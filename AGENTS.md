# Wheelhouse: notes for agents

Wheelhouse is the owner's own Herdr desktop layout, to be published. It was built in a Claude Code
session that started in `C:\Users\hp` (2026-12-01 to 2026-12-03); this file carries what that
session decided. Before changing anything, read `~/.config/herdr-app/AGENTS.md` (Herdr's own guide:
layouts, mods, commands) and `~/.config/herdr-app/AGENTS.local.md` (this machine's setup notes).

## Where things live

- This folder is the source for publishing. Nothing here is installed by itself yet.
- The working copy Herdr runs is installed under `~/.config/herdr-app`:
  - layout `layouts/jig-helm.json` (this project's old name; `layouts/wheelhouse.json` here is the same
    layout with its preview renamed),
  - mods `keep-awake-button` (own), `better-*` (munza/herdr-mods), `sandglass` (Delemangi/sandglass).
- Edit the installed copy to try a change live (`herdr-app check <mod folder>`, `herdr-app shot`,
  `herdr-app status`), then bring it back here. Keep both in step.

## Decided

- Left sidebar: Better Sidebar, spaces with their tabs and agents beneath. Fine as it is.
- Keep-awake sun beside the right-panel toggle; window controls last (close at the far right).
- Keep Better Config ("Mod settings").
- Theme `jig-lime` (black + lime) on every layout. It comes from the owner's jig-herdr package
  (WSL `~/dev/jig/jig-herdr`).
- Usage panel: Sandglass, the only usage mod found that supports Windows and all the owner's plans
  (Claude, Antigravity/agy, OpenCode Go, Codex). nozikov/herdr-usage-limits is macOS/Linux only; most
  others need `sh` or `python3`.
- The owner's agents run on Windows (claude, agy, codex, hermes) and in WSL (dsh, opencode, pi).
  Hermes and dsh use two different OpenCode Go accounts.

## Still open

- The right panel: the owner chooses slowly. It holds Files, Changes and Usage for now.
- Publish as its own repo (`herdr-wheelhouse`?) or inside jig-herdr. If standalone, `jig-lime` must
  ship with it or be a stated dependency.
- The patches in `patches/`: offer them upstream (munza/herdr-mods, Delemangi/sandglass) or publish
  forks. Published layouts should point to the third-party mods, not copy them.
- `keep-awake-button` depends on the `jig-keep-awake` worker (a 0px block in the layout) from jig-herdr.
  Folding it into jig-keep-awake as a view was proposed.
- Go is not installed, so munza's Branch PR / Branch Issue helpers were left out.

## Patches to third-party mods

Each is marked "Local patch" in the code. Updating the mod drops it; re-apply from `patches/`.

- `better-sidebar.diff` (`views/spaces.js`): + and × on each space row (hover, and always on the
  selected space); the header + opens Herdr's `new-menu` instead of a bare New space; the sort button
  shows a fixed A-Z icon. Needs `patches/better-sidebar-close.svg` copied to `icons/close.svg`.
- `better-tabs.diff` (`views/tab-bar.js`): `props.windowButtons: false` leaves the window controls to
  a later block, so they can come last.
- `sandglass.diff`: one OpenCode Go card per account; reads the key Hermes keeps
  (`OPENCODE_GO_API_KEY` in `%LOCALAPPDATA%\hermes\.env`) and dsh keeps (`refs.OPENCODE_GO_API_KEY`
  in `~/.dsh/.credentials.yaml`, also inside running WSL distros); asks OpenCode Go when opencode or
  hermes is installed. Never print or log a key.

## Rules

- Confirm with the owner before any push, release or public post. Check which GitHub account `gh`
  is logged in as first.
- Never write to Herdr's shipped layouts or mods; clone them.
- Installing a mod whose `mod.json` has `place` other than `none` docks it into the layout on screen.
  Switch to the shipped `main` layout first.
