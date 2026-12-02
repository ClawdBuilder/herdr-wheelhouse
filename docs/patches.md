# Patches to third-party mods

Wheelhouse changes three mods it does not own. Each change is marked `Local patch` in the code, and
`patches/` holds it as a unified diff against the upstream file. Updating a mod replaces its files and
drops the change. The reasons behind each change are in [decisions.md](decisions.md).

| Patch | Mod and upstream version | Files |
|---|---|---|
| `better-sidebar.diff`, `better-sidebar-close.svg` | Better Sidebar 3.10.0, munza/herdr-mods | `views/spaces.js`, `icons/close.svg` (new) |
| `better-tabs.diff` | Better Tabs 3.3.0, munza/herdr-mods | `views/tab-bar.js` |
| `sandglass.diff` | Sandglass, Delemangi/sandglass at `ac84dd9` | `opencode-usage.js`, `providers/index.js`, `providers/opencode.js`, `state.js` |

What each one does:

- **Better Sidebar:** + and × on each space row; the header + opens `new-menu`; a fixed A-Z sort
  icon. A press on + or × is not a drag, and a press whose release never reached the list is dropped
  on the next move with no button held (otherwise a green drop line stays on screen).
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
`"errors": []`. Update the version in the table above.

## Change a patch

1. Edit the installed file and mark new code with a `Local patch` comment saying what it does.
2. Fetch the untouched upstream file at the version in the table.
3. Regenerate, one block per file, concatenated for a patch that spans files:

   ```sh
   diff -u --label a/<path> --label b/<path> <upstream file> <installed file> >> patches/<patch>.diff
   ```

4. Verify: copy the upstream files into an empty folder at their paths, `git apply -p1` the diff
   there, and `cmp` each result with the installed file.

Done when the diff applies cleanly to upstream and the result is byte-identical to the installed file.

Use `diff -u`: on Windows, `git diff --no-index` writes its "LF will be replaced by CRLF" warnings
into the output, and the diff then starts with lines that are not part of it. A diff must end with a
newline, or `git apply` reports it corrupt.
