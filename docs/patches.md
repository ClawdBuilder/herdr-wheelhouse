# Patches to third-party mods

Wheelhouse changes three mods it does not own. Each change is marked `Local patch` in the code, and
`patches/` holds it as a unified diff against the upstream file. Updating a mod replaces its files and
drops the change. The reasons behind each change are in [decisions.md](decisions.md).

| Patch | Mod | Upstream |
|---|---|---|
| `better-sidebar.diff`, `better-sidebar-close.svg` | Better Sidebar | munza/herdr-mods |
| `better-tabs.diff` | Better Tabs | munza/herdr-mods |
| `sandglass.diff` | Sandglass | Delemangi/sandglass |

`patches/upstream.json` pins each patch to the upstream commit, folder and files it was made against;
`npm run check` fetches those files and applies every patch to them.

What each one does:

- **Better Sidebar:** + and × on each space row; the header + opens `new-menu`; a fixed A-Z sort
  icon. A press on + or × is not a drag, and a press whose release never reached the list is dropped
  on the next move with no button held (otherwise a green drop line stays on screen). In the lists
  view, each agent and terminal has a line beneath it with its own checkout's branch and PR
  (`checkoutLine` in `spaces.js`, placed by `lists.js`), and the space row leaves them out. Git
  and PR lookups run for each terminal's folder (`panePlaces`), not only the space's first. The
  line's PR shows its most important fact (`prFacts`); a click on the number opens GitHub, a click
  on the line focuses the agent and shows the panel named by the block's `prPanel` prop
  (`openPRPanel`). Branches come from Git's own read first, then Herdr's: Herdr's report of a
  terminal's branch can stay old for as long as an agent holds the terminal.
- **Better Tabs:** `props.windowButtons: false` stops it drawing the window controls, so a later
  block can draw them last.
- **Sandglass:** the OpenCode Go helper also reads the key Hermes keeps (`OPENCODE_GO_API_KEY` in
  `%LOCALAPPDATA%\hermes\.env`, `$HERMES_HOME` or `~/.hermes`) and the one dsh keeps
  (`refs.OPENCODE_GO_API_KEY` in `~/.dsh/.credentials.yaml` or `$DSH_HOME`). On Windows it also looks
  in the home folders of WSL distros already running (`wsl.exe -l -q --running`, then
  `\\wsl.localhost`), and never starts one. It prints
  `{accounts: [{label, reply}]}`, one entry per key, and Sandglass shows a card per account,
  "OpenCode Go · <where the key was found>". OpenCode Go is asked when either `opencode` or `hermes`
  is installed, and the old single card is dropped once per-account cards arrive.

## Re-apply after an update

1. From the updated mod's folder: `git apply --check -p1 <wheelhouse>/patches/<patch>.diff`, then the
   same without `--check`. For Better Sidebar, also copy `patches/better-sidebar-close.svg` to
   `icons/close.svg`.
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
