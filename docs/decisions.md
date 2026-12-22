# Decisions

What Wheelhouse shows, which mods show it, and why. Read before changing either; a choice here was
made by the owner, so change it only with their yes, and record the new choice and its reason here.

The owner's setup the choices fit: Windows 11, Herdr 0.1.18. Agents run on Windows (Claude Code,
Antigravity `agy`, Codex, Hermes) and in WSL (dsh, OpenCode, Pi).

## Decided

**Goal.** See which agent is doing what. Herdr's default right panel did not show it clearly.

**Left sidebar: Better Sidebar** (munza/herdr-mods, `view: lists`): spaces, each with its tabs and
agents beneath it; the footer's Mod settings opens Better Config. The owner finds it fine as it is.
Patched:

- Each space row has + (Herdr's `new-menu`: a terminal or agent in that space) and × (`space.close`,
  which asks first), shown on hover and always on the selected space. Before, all three + buttons made
  spaces, so nothing added a terminal to an existing space.
- The header + opens `new-menu` too (terminal, agents, new space, worktree), as Herdr's own + does.
- The sort button shows a fixed A-Z icon: the Manual sort's grip icon was taken for a ⋮ menu.
- Show each checkout once. A branch belongs to a Git worktree, and repeating its PR under every
  agent suggested separate ownership. When all rows in a space share one checkout, its branch and
  PR sit above them with a ×N count. In a mixed space each checkout appears under its first row.
  Match by machine and worktree root so subfolders group together and separate worktrees stay
  distinct. A single agent keeps its own line. The selected space also shows ↑↓. Omit main,
  master and the space's own name. To work on different branches, give agents distinct worktrees.
- The checkout uses the same elbow as a sub-agent row. Its PR number opens GitHub, and the line
  itself opens the PRs panel for the row. A shared space line keeps the focused member when
  possible. Beside the number is the most important fact (✗ failed checks, conflicts, changes asked, ● checks running, behind,
  draft, ✓ ready, ✓ approved, ✓ checks passed); its tooltip lists them all. One fact, not all, so the
  branch name keeps room in a 268px sidebar. Chosen from Branch PR's stats line; right-click actions
  and sending a failure to the agent were offered and left out for now.

**Right panel PRs: wheelhouse-prs** (PR & CI), between Changes and Usage. It follows the focused
terminal, so the sidebar's line opens it on that agent's checkout. Read-only: `gh` reads and `git`
reads. It started as jig-herdr's jig-prs; jig-herdr is no longer maintained, so Wheelhouse keeps its
own copy. Inside one repository its tabs read **Repo** (this branch's PR first, then the repo's open
PRs) and **Mine** (only yours). On a folder of many repositories, **Workspace** shows each repository on a
feature branch with its PR and checks. **Mine** searches up to 1,000 open PRs by the signed-in user
and filters the search metadata by the folder's GitHub remotes, ignoring case, before reading checks,
displaying or caching the rows. In one repository, Mine reads up to 100 PRs in a single CLI call.
An explicit Herdr PR binding wins. Otherwise the panel looks for an open PR from a known head
repository before falling back to a historical match. Missing or partial CI data stays unconfirmed.
Many repositories hold many PRs, so it lists them **by repository** with one band per GitHub
repository (its checkouts and worktrees together), bands with a failing check, asked changes or a
conflict first, then those waiting on checks, then the green ones folded with a ✕/●/✓ tally in their
head, each group in alphabetical order (a band does not jump when one of its PRs changes). Repositories with no open PR (merged, default branch, not on GitHub) fold into one line. Each PR
is one line (state, number, title, age); a click shows its facts, the checks that need attention, and
Open and Copy. A band shows 6 lines until asked for all. Inside one repository it is one band with
This branch (or its CI runs), then Open or Mine.

**Right panel Changes: wheelhouse-git**, in place of Better Changes, which follows only one repository:
the Changes panel lists every checkout under the focused terminal's folder, as VS Code does for a folder
of many repositories. Each checkout is a band with its branch (a click opens the branch picker),
ahead/behind, line counts and change count; open, it shows Merge Changes (conflicts, which can only be
marked resolved), Staged and Changes with stage, unstage and discard on each file, a commit box, and
fetch, pull and push (push asks first). Discard all touches only the Changes rows currently listed
after filtering and folding. Show all expands the list up to 200 files. A single discard and a bulk
discard both preserve staged work, including staged additions with later edits. Clean checkouts fold
into one line. Once the folder holds linked worktrees, a **Repos | Worktrees** switch appears: Repos is
one band per repository, its worktrees listed inside it (a click opens one in Worktrees); Worktrees is
one band per linked worktree, where agents work, with the agents working in it. A click on a file opens it in Better
Changes' diff tab, so Better Changes stays installed for that tab and the pane header. It started as
jig-herdr's jig-git, restyled after the herdr.dev git panels (git-workbench's repo bands, the
Staged/Changes sections of VS Code-like panels). On Windows it reads without `sh`: Herdr's file reads
find the checkouts and plain `git` reads them, 8 at a time; on other machines one `sh` script reads
them all.

**One design for both git panels.** Changes and PR & CI draw with the same kit, `panel-kit.js`, and
the same header, `panel-header.js`: bands with a rounded border, a segmented switch under the filter
and the follow button, section headers in capitals, fold lines. Each mod keeps a copy (a mod loads only
its own folder), and `npm run check` fails when the copies differ. The Terminal/Space choice is one for
both, kept in Herdr's shared state (`wheelhouse.follow`), so the two panels always show the same folder.
Only the visible panel starts automatic reads. When it opens it follows the latest folder, skipping
intermediate switches. Both mods use the same refresh helper and Windows path comparison.

It is built for speed, measured on 16 feature branches and 28 open PRs:

- **GitHub reads go in batches.** Each branch still gets its own lookup, but up to 8 travel in one
  `gh api graphql` request (one alias per repository and branch), and batches run side by side:
  Workspace took 2–3 s instead of 5 s. Mine searches once, then reads the checks of every PR, 7 per
  request (3 s for all 28, where jig-prs took 5.5 s for the first 15). Small batches beat one big
  request: GitHub answers a big batch of check rollups slower.
- **Mine's search starts beside the repo search**, since it does not depend on the folder.
- **On Windows it finds repositories without `sh`**: Herdr's file reads and `git` run directly, two
  `git` calls per repository. Git for Windows' `sh` took 1.4 s for one repository and 10 s for the
  home folder; this takes 0.1–0.25 s. It passes over AppData and the home folder's old junctions
  ("My Documents" and the like), which only repeated folders. Other machines (WSL) keep the `sh`
  script, which is fast there; so does a Windows folder outside the home folder, which Herdr's file
  reads cannot list.
- **`gh` runs directly** with Herdr's timeout: no shell around each read.

**Top bar**, left to right: tabs that wrap so every tab stays visible (Better Tabs), the Files,
Changes, PRs and Usage buttons, the keep-awake sun, the right-panel toggle, the window controls. The
window controls come last, close at the far right. Better Tabs draws its own controls before any
later block, so the layout turns them off (`windowButtons: false`, patched) and keep-awake-button
draws them. The panel buttons show icons only (`buttonLabels: false`, patched), names in the tooltip, so
the tabs wrap later. When they do wrap, the row grows; the sun, panel toggle and window controls sit
`top: 8` px down (patched in the panel toggle) rather than centred, level with the first line of tabs.

**Keep-awake sun** beside the right-panel toggle: a click turns keep-awake on or off, a right-click
opens jig-keep-awake's menu. The sun only records the wish; the `jig-keep-awake` worker, a 0px block
in the sidebar, holds the request.

**Right panel:** Files (Better Files), Changes (wheelhouse-git), PRs (wheelhouse-prs), Usage
(Sandglass), one at a time, each in the same frame: 10 px rounded corners, a 1 px `border` line, the
`background` fill. Sandglass draws it only when asked (`frame: true`, patched).

**Files on Windows.** Click to preview and double-click to keep the tab. Ctrl+click a local
file in the tree or search results to open it in the Windows default app. For common programs,
scripts and shortcuts this brings up the file menu first, since Windows may run them. You can
also right-click and choose **Open in default app** or use **Open in → Default app** in the
preview. The shortcut calls Better Files' existing command on demand, with no extra background
process. Files on a remote machine stay in Herdr.

**Usage: Sandglass** (Delemangi/sandglass): the only usage mod found that runs on Windows and covers
all the owner's plans (Claude, Antigravity, OpenCode Go, Codex). nozikov/herdr-usage-limits supports
macOS and Linux only; most others run `sh` or `python3`, which Herdr on Windows lacks. Patched to
show one OpenCode Go card per account: Hermes and dsh use two different accounts, and neither keeps
its key where OpenCode does. Patched to back off on rate limits: Anthropic's usage endpoint asks for
about 6 min between reads (`Retry-After: 380`), more than Sandglass's 5 min cooldown, and Herdr's
`fetch` does not show that header. Retrying every 5 min kept the Claude card on "Rate limited" with no
numbers, so repeated 429s wait 10, 20, then 30 min, and the last reading stays on the card for 2 h.
Better still, the Claude card uses what Claude Code already fetched: every API reply carries the plan's
5-hour and weekly usage, and Claude Code hands it to its status line as `rate_limits` (the only
documented way out; it keeps no usage file). A status line script that prints nothing saves it for
Sandglass, so while any Claude Code session is working the endpoint is not asked at all. Windows and
WSL share one account and one file.

**Theme `jig-lime`** (black and lime), from the owner's jig-herdr package, on every layout.

**Left out:** munza's Branch PR and Branch Issue helpers. They need Go, which is not installed.

**Home:** its own public repo, ClawdBuilder/herdr-wheelhouse, MIT, with jig-herdr's repository
settings, branch rules and checks.

## Open

- **Right panel.** Files, Changes, PRs and Usage are in the current build. The final set
  for the Herdr gallery is still open.
- **Listing on herdr.dev:** later, once the right panel is decided. See [publishing.md](publishing.md).
- **keep-awake-button:** fold it into jig-keep-awake as a view (proposed), which would remove the
  separate 0px worker block.
- **The patches:** offer them upstream, or publish forks. See [patches.md](patches.md).
