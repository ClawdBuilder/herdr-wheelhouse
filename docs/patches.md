# Patches to third-party mods

Wheelhouse changes four mods it does not own. Each change is marked `Local patch` in the code, and
`patches/` holds it as a unified diff against the upstream file. Updating a mod replaces its files and
drops the change. The reasons behind each change are in [decisions.md](decisions.md).

| Patch | Mod | Upstream |
|---|---|---|
| `better-sidebar.diff`, `better-sidebar-close.svg` | Better Sidebar | munza/herdr-mods |
| `better-tabs.diff` | Better Tabs | munza/herdr-mods |
| `better-files.diff` | Better Files | munza/herdr-mods |
| `sandglass.diff`, `sandglass-claude-usage-tap.js` | Sandglass | Delemangi/sandglass |

`patches/upstream.json` pins each patch to the upstream commit, folder and files it was made against;
`npm run check` fetches those files and applies every patch to them.

What each one does:

- **Better Sidebar:** + and × on each space row, and in the lists view a chevron that collapses the
  space's tabs and agents (`foldSpaceButton`, remembered); the header + opens `new-menu`; a fixed A-Z sort
  icon. A press on + or × is not a drag, and a press whose release never reached the list is dropped
  on the next move with no button held (otherwise a green drop line stays on screen). In the lists
  view, `lists.js` places one `checkoutLine` per worktree. A shared line shows the number of rows
  using it. `git/checkouts.js` keeps Git's top-level folder and machine so subfolders can share
  one PR lookup. `panePlaces` follows each terminal's folder. Herdr branch changes trigger one
  Git read, even when a stale terminal keeps reporting the previous branch. Watched local repos
  have a one-minute fallback and the sidebar pauses polling when minimized. The
  line's PR shows its most important fact (`prFacts`); a click on the number opens GitHub, a click
  on the line focuses the agent and shows the panel named by the block's `prPanel` prop
  (`openPRPanel`). Branches come from Git's own read first, then Herdr's: Herdr's report of a
  terminal's branch can stay old for as long as an agent holds the terminal. The panel toggle takes
  `props.top` (px): its button sits that far from the top of the block instead of centred, so it
  stays on the tab bar's first line when the tabs wrap and the row grows.
- **Better Tabs:** `props.windowButtons: false` stops it drawing the window controls, so a later
  block can draw them last. `props.buttonLabels: false` shows each toolbar button that has an icon as
  the icon alone, its label in the tooltip; the ⋮ menu keeps the labels.
- **Better Files** adds Ctrl+click to the Windows file tree and filtered results. The preview
  offers **Open in → Default app** even when no code editor is installed. Both actions reuse
  the existing local-file command from the right-click menu.
- **Sandglass:** the OpenCode Go helper also reads the key Hermes keeps (`OPENCODE_GO_API_KEY` in
  `%LOCALAPPDATA%\hermes\.env`, `$HERMES_HOME` or `~/.hermes`) and the one dsh keeps
  (`refs.OPENCODE_GO_API_KEY` in `~/.dsh/.credentials.yaml` or `$DSH_HOME`). On Windows it also looks
  in the home folders of WSL distros already running (`wsl.exe -l -q --running`, then
  `\\wsl.localhost`), and never starts one. It prints
  `{accounts: [{label, reply}]}`, one entry per key, and Sandglass shows a card per account,
  "OpenCode Go · <where the key was found>". OpenCode Go is asked when either `opencode` or `hermes`
  is installed, and the old single card is dropped once per-account cards arrive. A provider that
  answers 429 again and again waits 10, 20, then 30 min before the next read (`context.js`; a good
  reading resets it), its card says when, and it keeps its last reading for 2 h (`state.js`). The
  Claude card reads Claude Code's own numbers first: `claude-usage-tap.js`, run as Claude Code's
  [status line](install.md#optional-claude-usage-setup), saves the `rate_limits` each session receives to
  `sandglass-claude-usage.json` in Herdr's home, per account, keeping the later window and the higher
  percent within one. A reading under 10 min old stands in for the usage endpoint; an older one shows
  when the endpoint fails (`providers/claude.js`, "From Claude Code").
  `props.frame: true` draws the panel in the rounded, bordered frame Files, Changes and PRs use, in
  place of a flat `chrome` fill.

## Re-apply after an update

1. From the updated mod's folder: `git apply --check -p1 <wheelhouse>/patches/<patch>.diff`, then the
   same without `--check`. For Better Sidebar, also copy `patches/better-sidebar-close.svg` to
   `icons/close.svg`; for Sandglass, `patches/sandglass-claude-usage-tap.js` to `claude-usage-tap.js`.
2. Where a hunk no longer applies, make the change by hand from the diff, keeping its `Local patch`
   comments, then regenerate the diff against the new upstream file (below).
3. `herdr-app check <mod folder>`, then `herdr-app status`.

Done when every `Local patch` in the diff is in the installed file, the check passes and
`"errors": []`. If you regenerated the diff, move its pin in `patches/upstream.json` to the new
upstream commit.

## Change a patch

1. Edit the installed file and mark new code with a `Local patch` comment saying what it does.
2. Fetch the untouched upstream file at the commit pinned in `patches/upstream.json`.
3. Regenerate, one block per file, concatenated for a patch that spans files:

   ```sh
   diff -u --label a/<path> --label b/<path> <upstream file> <installed file> >> patches/<patch>.diff
   ```

4. Verify: `npm run check` applies the diff to upstream. Then apply it to a copy of the upstream
   files and `cmp` each result with the installed file.

Done when `npm run check` passes and the patched upstream files are byte-identical to the installed ones.

Use `diff -u`: on Windows, `git diff --no-index` writes its "LF will be replaced by CRLF" warnings
into the output, and the diff then starts with lines that are not part of it. A diff must end with a
newline, or `git apply` reports it corrupt.
